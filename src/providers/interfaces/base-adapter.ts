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

  protected getMaxRetries(): number {
    return this.config?.maxRetries || this.defaultMaxRetries;
  }

  protected async fetchWithRetry<T>(
    url: string,
    options: RequestInit,
    attempt = 0,
  ): Promise<{ data: T; response: Response }> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.getTimeout());

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
        headers: {
          ...this.getHeaders(),
          ...options.headers,
        },
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw ProviderError.fromResponse(this.providerId, response.status, body, response.headers.get("x-request-id") || undefined);
      }

      const data = await response.json() as T;
      return { data, response };
    } catch (error) {
      clearTimeout(timeoutId);

      if (error instanceof ProviderError) {
        if (error.retryable && attempt < this.getMaxRetries()) {
          await this.delay(this.calculateBackoff(attempt));
          return this.fetchWithRetry<T>(url, options, attempt + 1);
        }
        throw error;
      }

      if (error instanceof DOMException && error.name === "AbortError") {
        throw ProviderError.timeout();
      }

      throw ProviderError.unavailable(this.providerId);
    }
  }

  protected async fetchStream(
    url: string,
    options: RequestInit,
  ): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.getTimeout());

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
        headers: {
          ...this.getHeaders(),
          ...options.headers,
        },
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw ProviderError.fromResponse(this.providerId, response.status, body, response.headers.get("x-request-id") || undefined);
      }

      return response;
    } catch (error) {
      clearTimeout(timeoutId);

      if (error instanceof ProviderError) {
        throw error;
      }

      if (error instanceof DOMException && error.name === "AbortError") {
        throw ProviderError.timeout();
      }

      throw ProviderError.unavailable(this.providerId);
    }
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private calculateBackoff(attempt: number): number {
    const base = 1000;
    const max = 30000;
    const jitter = Math.random() * 1000;
    return Math.min(base * Math.pow(2, attempt) + jitter, max);
  }
}