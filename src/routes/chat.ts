import type { FastifyInstance, FastifyReply } from "fastify";
import { GatewayError } from "../lib/errors.js";
import { requireApplicationKey } from "../auth/application-auth.js";
import { assertModelPermitted } from "../services/models.js";
import { insertUsageEvent } from "../services/usage.js";
import type { Services } from "../services/index.js";
import type { ModelResolutionResult } from "../providers/interfaces/types.js";
import type { ChatCompletionStreamChunk, ChatCompletionRequest } from "../providers/interfaces/types.js";
import type { ModelView } from "../services/models.js";
import { normalizeRequest, normalizeResponse, normalizeStreamChunk } from "../providers/normalisation/transformers.js";

/**
 * Chat completion routes, mounted at /v1.
 * Implements OpenAI-compatible /chat/completions endpoint.
 */
export async function registerChatRoutes(app: FastifyInstance, services: Services): Promise<void> {
  await app.register(async (scope) => {
    scope.addHook("onRequest", requireApplicationKey(services));

    // POST /v1/chat/completions
    scope.post("/chat/completions", async (request, reply) => {
      const context = request.gateway;
      if (!context) {
        throw new GatewayError(
          401,
          "authentication_error",
          "missing_credentials",
          "Authentication required.",
        );
      }

      const startTime = Date.now();
      const requestId = request.id;
      const { model: modelAlias, messages, ...params } = request.body as {
        model: string;
        messages: Array<{ role: string; content: string | unknown[] }>;
        temperature?: number;
        top_p?: number;
        max_tokens?: number;
        stream?: boolean;
        stop?: string | string[];
      };

      let model: ModelResolutionResult | null = null;
      let providerRequestId: string | undefined;
      let status: "success" | "error" | "rejected" = "success";
      let errorCategory: string | undefined;

      try {
        // Check model permissions
        await assertModelPermitted(services.db, context.application.id, modelAlias);
        
        // Resolve model to provider adapter
        model = services.providerRegistry.resolveModel(modelAlias);
        if (!model) {
          throw new GatewayError(
            404,
            "not_found_error",
            "model_not_found",
            `Model "${modelAlias}" not found or not available.`,
          );
        }
        const providerAdapter = model.providerAdapter;

        // Build normalized request
        const normalizedRequest = normalizeRequest({
          model: model.model.providerModelId,
          messages: messages as Array<{ role: "system" | "user" | "assistant" | "tool"; content: string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } }> }>,
          ...params,
        });

        // Execute request
        if (params.stream) {
          return await handleStreamingRequest(
            reply,
            providerAdapter,
            normalizedRequest,
            context,
            model.model,
            requestId,
            startTime,
            services,
          );
        } else {
          const response = await providerAdapter.chatCompletion(normalizedRequest);
          providerRequestId = response.providerRequestId;
          const usage = {
            inputTokens: response.usage?.promptTokens,
            outputTokens: response.usage?.completionTokens,
            totalTokens: response.usage?.totalTokens,
          };

          const normalizedResponse = normalizeResponse(response, model.model.provider);

          await recordUsageEvent(services, {
            requestId,
            applicationId: context.application.id,
            apiKeyId: context.key.id,
            provider: model.model.provider,
            modelId: model.model.id,
            modelAlias: model.model.alias,
            status: "success",
            latencyMs: Date.now() - startTime,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            totalTokens: usage.totalTokens,
            providerRequestId,
          });

          return normalizedResponse;
        }
      } catch (error) {
        status = "error";
        errorCategory = error instanceof GatewayError ? error.code : "unknown_error";

        if (error instanceof GatewayError) {
          // Provider errors are already normalized
          throw error;
        }

        throw new GatewayError(
          502,
          "upstream_error",
          "provider_error",
          "The AI provider returned an error.",
        );
      } finally {
        if (status === "error" && model) {
          await recordUsageEvent(services, {
            requestId,
            applicationId: context.application.id,
            apiKeyId: context.key.id,
            provider: model.model.provider,
            modelId: model.model.id,
            modelAlias: model.model.alias,
            status: "error",
            errorCategory,
            latencyMs: Date.now() - startTime,
            providerRequestId,
          });
        }
      }
    });

    // GET /v1/models - already exists in v1.ts, but we can enhance it
  });
}

async function handleStreamingRequest(
  reply: FastifyReply,
  providerAdapter: { chatCompletionStream: (req: ChatCompletionRequest) => AsyncIterable<ChatCompletionStreamChunk> },
  request: ChatCompletionRequest,
  context: { application: { id: string }; key: { id: string } },
  model: ModelView,
  requestId: string,
  startTime: number,
  services: Services,
): Promise<void> {
  const encoder = new TextEncoder();

  reply.raw.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });

  let usage: { inputTokens?: number; outputTokens?: number; totalTokens?: number } = {};
  let providerRequestId: string | undefined;
  let errorCategory: string | undefined;

  try {
    for await (const chunk of providerAdapter.chatCompletionStream(request)) {
      providerRequestId = chunk.id;
      const normalizedChunk = normalizeStreamChunk(chunk, model.provider);

      // Extract usage from last chunk if present
      const chunkAny = chunk as { usage?: { promptTokens: number; completionTokens: number; totalTokens: number } };
      if (chunk.choices[0]?.finishReason && chunkAny.usage) {
        usage = {
          inputTokens: chunkAny.usage.promptTokens,
          outputTokens: chunkAny.usage.completionTokens,
          totalTokens: chunkAny.usage.totalTokens,
        };
      }

      const data = `data: ${JSON.stringify(normalizedChunk)}\n\n`;
      reply.raw.write(encoder.encode(data));
    }

    // Send final [DONE] marker
    reply.raw.write(encoder.encode("data: [DONE]\n\n"));

    await recordUsageEvent(services, {
      requestId,
      applicationId: context.application.id,
      apiKeyId: context.key.id,
      provider: model.provider,
      modelId: model.id,
      modelAlias: model.alias,
      status: "success",
      latencyMs: Date.now() - startTime,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      providerRequestId,
    });
  } catch (error) {
    errorCategory = error instanceof GatewayError ? error.code : "unknown_error";

    const errorChunk = {
      error: {
        message: error instanceof Error ? error.message : "Streaming error",
        type: error instanceof GatewayError ? error.type : "provider_error",
        code: error instanceof GatewayError ? error.code : "streaming_error",
      },
    };
    reply.raw.write(encoder.encode(`data: ${JSON.stringify(errorChunk)}\n\n`));

    await recordUsageEvent(services, {
      requestId,
      applicationId: context.application.id,
      apiKeyId: context.key.id,
      provider: model.provider,
      modelId: model.id,
      modelAlias: model.alias,
      status: "error",
      errorCategory,
      latencyMs: Date.now() - startTime,
      providerRequestId,
    });
  } finally {
    reply.raw.end();
  }
}

async function recordUsageEvent(
  services: Services,
  data: {
    requestId: string;
    applicationId: string;
    apiKeyId: string;
    provider: string;
    modelId: string;
    modelAlias: string;
    status: "success" | "error" | "rejected";
    errorCategory?: string;
    latencyMs: number;
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    providerRequestId?: string;
  },
): Promise<void> {
  await insertUsageEvent(services.db, {
    requestId: data.requestId,
    applicationId: data.applicationId,
    apiKeyId: data.apiKeyId,
    provider: data.provider,
    modelId: data.modelId,
    modelAlias: data.modelAlias,
    status: data.status,
    errorCategory: data.errorCategory,
    latencyMs: data.latencyMs,
    inputTokens: data.inputTokens,
    outputTokens: data.outputTokens,
    totalTokens: data.totalTokens,
    providerRequestId: data.providerRequestId,
  });
}