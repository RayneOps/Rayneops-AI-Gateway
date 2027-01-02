import type { FastifyInstance } from "fastify";
import { once } from "node:events";
import { eq } from "drizzle-orm";
import { requireApplicationKey } from "../auth/application-auth.js";
import { parseInput } from "../lib/validate.js";
import { ObjectFailure } from "../providers/nvidia/object.js";
import { GatewayError } from "../lib/errors.js";
import { chatCompletionBody, embeddingBody, rankBody } from "./schemas.js";
import { assertModelPermitted, listPermittedModels } from "../services/models.js";
import { features, route, unavailable } from "../routing/router.js";
import { reserve } from "../services/policy.js";
import { getUsageStats } from "../services/usage.js";
import { usageEvents } from "../db/schema.js";
import type { Services } from "../services/index.js";
import { normalizeResponse, normalizeStreamChunk, usage } from "../providers/normalisation/transformers.js";
import { vector } from "../providers/mock.js";

function charge(cost?: number) {
  if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0 && cost <= 2147)
    return Math.round(cost * 1e6);
  return null;
}
export async function registerChatRoutes(app: FastifyInstance, s: Services) {
  await app.register(async (scope) => {
    scope.addHook("onRequest", requireApplicationKey(s));
    scope.get("/usage", (r) =>
      getUsageStats(s.db, r.gateway!.application.id, new Date(Date.now() - 30 * 86400000)),
    );
    scope.get("/capabilities", async (r) => ({
      data: (await listPermittedModels(s.db, r.gateway!.application.id)).map((m) => {
        const a = s.providerRegistry.get(m.provider);
        return { model: m.alias, features: a ? features(m, a) : null };
      }),
    }));
    scope.post("/images/generations", async (r) => {
      await s.db.insert(usageEvents).values({
        requestId: r.id,
        applicationId: r.gateway!.application.id,
        apiKeyId: r.gateway!.key.id,
        status: "rejected",
        errorCategory: "unavailable",
      });
      throw unavailable();
    });
    for (const path of ["/chat/completions", "/embeddings", "/rerank"])
      scope.post(path, async (r, reply) => {
        const start = Date.now(),
          applicationId = r.gateway!.application.id;
        const disconnected = new AbortController();
        reply.raw.once("close", () => disconnected.abort());
        const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(s.timeout ?? 120000)]);
        const event: typeof usageEvents.$inferInsert = {
          applicationId,
          apiKeyId: r.gateway!.key.id,
          requestId: r.id,
          status: "rejected",
        };
        let reservation: string | undefined;
        let measured: ReturnType<typeof usage>;
        try {
          const body =
            path === "/embeddings"
              ? parseInput(embeddingBody, r.body)
              : path === "/rerank"
                ? parseInput(rankBody, r.body)
                : parseInput(chatCompletionBody, r.body);
          event.modelAlias = body.model;
          const primary = await assertModelPermitted(s.db, applicationId, body.model);
          const output = "messages" in body ? body.maxTokens : 0;
          event.reserved =
            Buffer.byteLength(JSON.stringify(body)) +
            output +
            ("messages" in body ? body.messages.length * 16 : 0);
          const held = await reserve(s.db, event, output);
          reservation = held.id;
          const required: (keyof ReturnType<typeof features>)[] =
            "input" in body ? ["embedding"] : "query" in body ? ["rerank"] : ["chat"];
          if ("messages" in body) {
            if (body.json) required.push("json");
            if (body.stream) required.push("stream");
            if (
              body.messages.some(
                (m) => Array.isArray(m.content) && m.content.some((p) => p.type === "image_url"),
              )
            )
              required.push("vision");
          }
          const result = await route(
            s,
            applicationId,
            primary,
            held.limits,
            required,
            signal,
            async (a, m, n) => {
              const c = m.capabilities;
              if (output > Number(c.maxOutput ?? 4096) || event.reserved! > Number(c.context ?? 128000))
                throw new GatewayError(
                  400,
                  "invalid_request_error",
                  "context_limit",
                  "Model limit exceeded.",
                );
              Object.assign(event, {
                status: "error",
                provider: m.provider,
                actualModel: m.providerModelId,
                modelId: m.id,
                retries: n,
              });
              const model = body.model;
              if ("input" in body || "documents" in body) {
                const docs = "input" in body ? [body.input].flat() : body.documents;
                const bytes =
                  docs.reduce((sum, d) => sum + Buffer.byteLength(d), 0) +
                  ("query" in body ? Buffer.byteLength(body.query) : 0);
                measured = { prompt_tokens: bytes, completion_tokens: 0, total_tokens: bytes };
                if ("input" in body)
                  return {
                    model,
                    object: "list",
                    usage: measured,
                    data: docs.map((d, index) => ({ index, object: "embedding", embedding: vector(d) })),
                  };
                const q = vector(body.query);
                return {
                  model,
                  usage: measured,
                  results: docs
                    .map((d, index) => ({
                      index,
                      relevance_score: vector(d).reduce((sum, v, i) => sum + v * q[i]!, 0),
                    }))
                    .sort((a, b) => b.relevance_score - a.relevance_score)
                    .slice(0, body.top_n ?? docs.length),
                };
              }
              const input = { ...body, signal, model: m.providerModelId };
              if (!body.stream) {
                const response = await a.chatCompletion(input);
                event.providerRequestId = response.providerRequestId;
                event.costMicros = charge(response.usage?.cost);
                measured = usage(response.usage);
                return normalizeResponse(response, model, body.json);
              }
              let finished = false;
              for await (const chunk of a.chatCompletionStream(input)) {
                const data = normalizeStreamChunk(chunk, model, "chatcmpl-" + r.id);
                measured = data.usage ?? measured;
                event.costMicros = charge(chunk.usage?.cost) ?? event.costMicros;
                if (data.choices.some((c) => c.finish_reason)) finished = true;
                if (!reply.raw.headersSent) {
                  reply.hijack();
                  reply.raw.writeHead(200, {
                    "Content-Type": "text/event-stream",
                    "Cache-Control": "no-store",
                    "X-Request-Id": r.id,
                    "X-Accel-Buffering": "no",
                  });
                }
                if (reply.raw.destroyed) throw new Error("Disconnected");
                if (!reply.raw.write("data: " + JSON.stringify(data) + "\n\n"))
                  await once(reply.raw, "drain", { signal });
              }
              if (!finished) throw new Error("Interrupted");
              reply.raw.end("data: [DONE]\n\n");
            },
          );
          event.status = "success";
          if (event.provider === "mock") event.costMicros = 0;
          return result;
        } catch (e) {
          if(e instanceof ObjectFailure) measured=e.measured;
          const error =
            e instanceof GatewayError
              ? e
              : new GatewayError(502, "upstream_error", "inference_failed", "Inference failed.");
          event.errorCategory = error.code;
          if (reply.raw.headersSent) {
            reply.raw.end('data: {"error":{"code":"stream_interrupted"}}\n\n');
            return;
          }
          throw error;
        } finally {
          Object.assign(event, {
            latencyMs: Date.now() - start,
            pending: false,
            inputTokens: measured?.prompt_tokens,
            outputTokens: measured?.completion_tokens,
            totalTokens: measured?.total_tokens,
          });
          if (reservation) await s.db.update(usageEvents).set(event).where(eq(usageEvents.id, reservation));
          else await s.db.insert(usageEvents).values(event);
        }
      });
  });
}
