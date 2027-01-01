import type { ProviderAdapter, ProviderRegistry, ModelResolutionResult } from "../interfaces/types.js";
import type { ModelView } from "../../services/models.js";

/**
 * Provider registry implementation.
 * Manages all provider adapters and resolves models to their providers.
 */
export class ProviderRegistryImpl implements ProviderRegistry {
  private adapters = new Map<string, ProviderAdapter>();
  private modelMap = new Map<string, { model: ModelView; adapter: ProviderAdapter }>();

  register(adapter: ProviderAdapter): void {
    this.adapters.set(adapter.providerId, adapter);
  }

  get(providerId: string): ProviderAdapter | undefined {
    return this.adapters.get(providerId);
  }

  getAll(): ProviderAdapter[] {
    return Array.from(this.adapters.values());
  }

  getEnabled(): ProviderAdapter[] {
    return Array.from(this.adapters.values()).filter((a) => a.isConfigured());
  }

  setModelMap(models: ModelView[]): void {
    this.modelMap.clear();
    for (const model of models) {
      const adapter = this.adapters.get(model.provider);
      if (model.enabled && adapter && adapter.isConfigured()) {
        this.modelMap.set(model.alias, { model, adapter });
      }
    }
  }

  resolveModel(alias: string): ModelResolutionResult | null {
    const entry = this.modelMap.get(alias);
    if (!entry) return null;
    return { model: entry.model, providerAdapter: entry.adapter };
  }
}

let registryInstance: ProviderRegistryImpl | null = null;

export function getProviderRegistry(): ProviderRegistryImpl {
  if (!registryInstance) {
    registryInstance = new ProviderRegistryImpl();
  }
  return registryInstance;
}

export function initializeProviders(registry: ProviderRegistryImpl, models: ModelView[]): void {
  registry.setModelMap(models);
}

export async function checkProvidersHealth(
  registry: ProviderRegistryImpl,
): Promise<Map<string, { available: boolean; latencyMs?: number; error?: string }>> {
  const results = new Map<string, { available: boolean; latencyMs?: number; error?: string }>();

  for (const adapter of registry.getAll()) {
    try {
      const health = await adapter.healthCheck();
      results.set(adapter.providerId, {
        available: health.available,
        latencyMs: health.latencyMs,
        error: health.error?.message,
      });
    } catch (error) {
      results.set(adapter.providerId, {
        available: false,
        error: error instanceof Error ? error.message : "Health check failed",
      });
    }
  }

  return results;
}

export async function shutdownAllProviders(registry: ProviderRegistryImpl): Promise<void> {
  await Promise.all(registry.getAll().map((a) => a.shutdown()));
}
