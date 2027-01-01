import type {
  ProviderAdapter,
  ProviderConfig,
  ProviderCapabilities,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionStreamChunk,
  HealthCheckResult,
} from "./types.js";
import { ProviderError } from "./errors.js";

/**
 * Base provider adapter with common functionality.
 * Providers should extend this class and implement the abstract methods.
 */
export abstract class BaseProviderAdapter implements ProviderAdapter {
  protected config: ProviderConfig | null = null;
  protected initialized = false;

  abstract readonly providerId: string;
  abstract readonly providerName: string;
  abstract readonly capabilities: ProviderCapabilities;
  abstract readonly supportedModels: string[];

  protected abstract readonly defaultBaseUrl: string;
  protected abstract readonly defaultTimeoutMs: number;
  protected abstract readonly defaultMaxRetries: number;

  initialize(config: ProviderConfig): Promise<void> {
    this.config = {
      baseUrl: this.defaultBaseUrl,
      timeoutMs: this.defaultTimeoutMs,
      maxRetries: this.defaultMaxRetries,
      ...config,
    };
    this.initialized = true;
    return Promise.resolve();
  }

  isConfigured(): boolean {
    return this.initialized && !!this.config?.apiKey;
  }

  abstract chatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionResponse>;

  abstract chatCompletionStream(request: ChatCompletionRequest): AsyncIterable<ChatCompletionStreamChunk>;

  async healthCheck(): Promise<HealthCheckResult> {
    if (!this.isConfigured()) {
      return {
        available: false,
        error: ProviderError.configurationError(this.providerId),
        checkedAt: new Date(),
      };
    }

    const start = Date.now();
    try {
      const result = await this.performHealthCheck();
      return {
        available: result,
        latencyMs: Date.now() - start,
        checkedAt: new Date(),
      };
    } catch (error) {
      return {
        available: false,
        latencyMs: Date.now() - start,
        error: error instanceof ProviderError ? error : ProviderError.unavailable(this.providerId),
        checkedAt: new Date(),
      };
    }
  }

  protected abstract performHealthCheck(): Promise<boolean>;

  async shutdown(): Promise<void> {
    this.config = null;
    this.initialized = false;
  }

  protected getHeaders(): Record<string, string> {
    if (!this.config?.apiKey) {
      throw ProviderError.configurationError(this.providerId);
    }
    return {
      Authorization: `Bearer ${this.config.apiKey}`,
      "Content-Type": "application/json",
      "User-Agent": "RayneOps-AI-Gateway/1.0",
    };
  }

  protected getBaseUrl(): string {
    return this.config?.baseUrl || this.defaultBaseUrl;
  }

  protected getTimeout(): number {
    return this.config?.timeoutMs || this.defaultTimeoutMs;
  }

  protected async fetchJson<T>(url: string, options: RequestInit) {
    const response = await this.fetchStream(url, options);
    return { data: (await response.json()) as T, response };
  }
  protected async fetchStream(url: string, options: RequestInit) {
    const timeout = AbortSignal.timeout(this.getTimeout());
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    let response: Response;
    try {
      response = await fetch(url, { ...options, redirect: "error", signal, headers: this.getHeaders() });
    } catch {
      throw signal.aborted ? ProviderError.timeout() : ProviderError.unavailable(this.providerId);
    }
    if (!response.ok) {
      await response.body?.cancel();
      const error = ProviderError.fromResponse(
        this.providerId,
        response.status,
        null,
        response.headers.get("x-request-id") ?? undefined,
      );
      const after = response.headers.get("retry-after");
      if (after)
        error.retryAfterMs = Math.max(
          0,
          (Number.isFinite(Number(after)) ? Number(after) * 1000 : Date.parse(after) - Date.now()) || 0,
        );
      throw error;
    }
    return response;
  }
}
