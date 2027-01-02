import { setTimeout as wait } from "node:timers/promises";
import { GatewayError } from "../lib/errors.js";
import { ProviderError } from "../providers/interfaces/errors.js";
import type { ProviderAdapter } from "../providers/interfaces/types.js";
import { assertModelPermitted, type ModelView } from "../services/models.js";
import type { Services } from "../services/index.js";
import { controls, policy } from "../services/policy.js";
import type { z } from "zod";
export const health = new Map<string, { until: number; error?: string; success?: number }>();
export function unavailable() {
  return new GatewayError(
    503,
    "service_unavailable_error",
    "unavailable",
    "No authorized provider is available for this capability.",
  );
}
export function features(m: ModelView, a: ProviderAdapter) {
  const c = m.capabilities;
  const mock = m.provider === "mock";
  const chat = mock ? ["echo", "outage", "denied"].includes(m.providerModelId) : c.chat === true;
  return {
    chat,
    stream: chat && a.capabilities.streaming && (mock || c.stream === true),
    vision: chat && a.capabilities.vision && c.vision === true,
    json:
      chat && (mock || (c.json === true && (m.provider !== "nvidia" || a.capabilities.jsonObject === true))),
    embedding: mock && m.providerModelId === "embedding",
    rerank: mock && m.providerModelId === "rerank",
    image: false,
  };
}
export async function route<T>(
  s: Services,
  app: string,
  primary: ModelView,
  limits: z.infer<typeof policy>,
  required: (keyof ReturnType<typeof features>)[],
  signal: AbortSignal,
  execute: (a: ProviderAdapter, m: ModelView, n: number) => Promise<T>,
) {
  const fallback =
    required.includes("json") && primary.provider === "nvidia" ? undefined : primary.capabilities.fallback;
  const aliases = [
    primary.alias,
    ...(typeof fallback === "string" && required.includes("chat") && !required.includes("stream")
      ? fallback.split(",")
      : []),
  ].slice(0, 6);
  let attempts = 0,
    last: ProviderError | undefined;
  for (const alias of new Set(aliases)) {
    const m = await assertModelPermitted(s.db, app, alias);
    const a = s.providerRegistry.get(m.provider);
    const state = await controls(s.db);
    if (
      state.paused ||
      state.disabled.includes(m.provider) ||
      !a?.isConfigured() ||
      required.some((k) => !features(m, a)[k])
    )
      throw unavailable();
    if (
      (primary.provider === "mock") !== (m.provider === "mock") ||
      limits.environment !== (s.secureCookies ? "production" : "development")
    )
      throw unavailable();
    if (
      m.provider !== "mock" &&
      (!limits.external ||
        !s.live?.includes(m.provider + "/" + m.providerModelId) ||
        m.capabilities.free !== true ||
        m.capabilities.environment !== limits.environment ||
        !/^[-a-zA-Z0-9_./:]+$/.test(m.providerModelId) ||
        m.providerModelId.includes(".."))
    )
      throw unavailable();
    const key = m.provider === "mock" ? m.providerModelId : m.provider;
    if ((health.get(key)?.until ?? 0) > Date.now()) continue;
    if (attempts > (s.retries ?? 2)) break;
    if (attempts) await wait(100 * 2 ** attempts + Math.random() * 100, undefined, { signal });
    signal.throwIfAborted();
    try {
      const result = await execute(a, m, attempts++);
      health.set(key, { until: 0, success: Date.now() });
      return result;
    } catch (e) {
      if (!(e instanceof ProviderError) || !e.retryable || ![429, 500, 502, 503, 504].includes(e.statusCode))
        throw e;
      last = e;
      health.set(key, {
        until: Date.now() + Math.max(5000, e.retryAfterMs),
        error: e.category,
        success: health.get(key)?.success,
      });
    }
  }
  throw last ?? unavailable();
}
