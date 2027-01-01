import { MockAdapter } from "./mock.js";
import type { AppConfig } from "../config/env.js";
import type { ProviderRegistry } from "./interfaces/types.js";
import {
  ProviderRegistryImpl,
  initializeProviders,
  shutdownAllProviders,
} from "./registry/provider-registry.js";
import { OpenRouterAdapter } from "./openrouter/openrouter-adapter.js";
import { NvidiaAdapter } from "./nvidia/nvidia-adapter.js";
import { GeminiAdapter } from "./gemini/gemini-adapter.js";
import type { ModelView } from "../services/models.js";

/**
 * Initialize all provider adapters from configuration.
 * Called once at application startup.
 */
export async function initializeProviderAdapters(
  config: AppConfig,
  registry: ProviderRegistry,
): Promise<void> {
  if (config.NODE_ENV !== "production") registry.register(new MockAdapter());
  for (const [url, allowed] of [
    [config.GEMINI_BASE_URL, "https://generativelanguage.googleapis.com/v1beta"],
    [config.NVIDIA_BASE_URL, "https://integrate.api.nvidia.com/v1"],
    [config.OPENROUTER_BASE_URL, "https://openrouter.ai/api/v1"],
  ])
    if (url && url !== allowed) throw new Error("Untrusted provider URL");
  const timeoutMs = config.PROVIDER_TIMEOUT_MS;
  const maxRetries = config.PROVIDER_MAX_RETRIES;

  // OpenRouter
  if (config.OPENROUTER_API_KEY) {
    const adapter = new OpenRouterAdapter();
    await adapter.initialize({
      apiKey: config.OPENROUTER_API_KEY,
      baseUrl: config.OPENROUTER_BASE_URL,
      timeoutMs,
      maxRetries,
    });
    registry.register(adapter);
  }

  // NVIDIA
  if (config.NVIDIA_API_KEY) {
    const adapter = new NvidiaAdapter();
    await adapter.initialize({
      apiKey: config.NVIDIA_API_KEY,
      baseUrl: config.NVIDIA_BASE_URL,
      timeoutMs,
      maxRetries,
    });
    registry.register(adapter);
  }

  // Gemini
  if (config.GEMINI_API_KEY) {
    const adapter = new GeminiAdapter();
    await adapter.initialize({
      apiKey: config.GEMINI_API_KEY,
      baseUrl: config.GEMINI_BASE_URL,
      timeoutMs,
      maxRetries,
    });
    registry.register(adapter);
  }
}

/**
 * Update the provider registry's model map.
 * Called when models are loaded from the database.
 */
export function updateProviderModelMap(registry: ProviderRegistryImpl, models: ModelView[]): void {
  initializeProviders(registry, models);
}

/**
 * Shutdown all provider adapters.
 * Called on application shutdown.
 */
export async function shutdownProviderAdapters(registry: ProviderRegistry): Promise<void> {
  await shutdownAllProviders(registry as ProviderRegistryImpl);
}

/**
 * Get health status of all providers.
 */
export async function getProvidersHealth(registry: ProviderRegistry): Promise<
  Array<{
    providerId: string;
    providerName: string;
    configured: boolean;
    available: boolean;
    latencyMs?: number;
    error?: string;
  }>
> {
  const results = [];
  for (const adapter of registry.getAll()) {
    const health = await adapter.healthCheck();
    results.push({
      providerId: adapter.providerId,
      providerName: adapter.providerName,
      configured: adapter.isConfigured(),
      available: health.available,
      latencyMs: health.latencyMs,
      error: health.error?.message,
    });
  }
  return results;
}
