import { BaseProviderAdapter } from "../interfaces/base-adapter.js";
import type {
  ProviderCapabilities,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionStreamChunk,
} from "../interfaces/types.js";
import { ProviderError } from "../interfaces/errors.js";

interface OpenRouterChatRequest {
  model: string;
  messages: Array<{
    role: "system" | "user" | "assistant" | "tool";
    content:
      | string
      | Array<
          { type: "text"; text: string } | { type: "image_url"; image_url: { url: string; detail?: string } }
        >;
    name?: string;
    tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
    tool_call_id?: string;
  }>;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  stream?: boolean;
  stop?: string | string[];
}

interface OpenRouterChatResponse {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: {
      role: "assistant";
      content: string | null;
      tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
    };
    finish_reason: "stop" | "length" | "tool_calls" | "content_filter" | "error";
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    cost?: number;
    total_tokens: number;
  };
}

interface OpenRouterStreamChunk {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: Array<{
    index: number;
    delta: {
      role?: "assistant";
      content?: string;
      tool_calls?: Array<{
        index: number;
        id?: string;
        type: "function";
        function: { name?: string; arguments?: string };
      }>;
    };
    finish_reason: "stop" | "length" | "tool_calls" | "content_filter" | "error" | null;
  }>;
}

export class OpenRouterAdapter extends BaseProviderAdapter {
  readonly providerId = "openrouter";
  readonly providerName = "OpenRouter";
  readonly capabilities: ProviderCapabilities = {
    chatCompletion: true,
    streaming: true,
    systemPrompt: true,
    conversationHistory: true,
    vision: true,
    audio: false,
    functionCalling: false,
  };
  readonly supportedModels: string[] = [];

  protected readonly defaultBaseUrl = "https://openrouter.ai/api/v1";
  protected readonly defaultTimeoutMs = 120000;
  protected readonly defaultMaxRetries = 2;

  async chatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionResponse> {
    if (!this.isConfigured()) {
      throw ProviderError.configurationError(this.providerId);
    }

    const openRouterRequest = this.transformRequest(request);
    const url = `${this.getBaseUrl()}/chat/completions`;

    const { data, response } = await this.fetchJson<OpenRouterChatResponse>(url, {
      method: "POST",
      signal: request.signal,
      body: JSON.stringify(openRouterRequest),
    });

    return this.transformResponse(data, response.headers.get("x-request-id") || undefined);
  }

  async *chatCompletionStream(request: ChatCompletionRequest): AsyncIterable<ChatCompletionStreamChunk> {
    if (!this.isConfigured()) {
      throw ProviderError.configurationError(this.providerId);
    }

    const openRouterRequest = this.transformRequest(request, true);
    const url = `${this.getBaseUrl()}/chat/completions`;

    const response = await this.fetchStream(url, {
      method: "POST",
      signal: request.signal,
      body: JSON.stringify(openRouterRequest),
    });

    const reader = response.body?.getReader();
    if (!reader) {
      throw ProviderError.unavailable(this.providerId);
    }

    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed === "data: [DONE]") continue;
          if (!trimmed.startsWith("data: ")) continue;

          try {
            const chunk = JSON.parse(trimmed.slice(6)) as OpenRouterStreamChunk;
            yield this.transformStreamChunk(chunk);
          } catch {
            throw new Error("Invalid SSE");
          }
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  protected async performHealthCheck(): Promise<boolean> {
    const url = `${this.getBaseUrl()}/models`;
    const response = await fetch(url, {
      method: "GET",
      redirect: "error",
      headers: this.getHeaders(),
      signal: AbortSignal.timeout(10000),
    });
    return response.ok;
  }

  private transformRequest(request: ChatCompletionRequest, isStream = false): OpenRouterChatRequest {
    const messages = request.messages.map((msg) => this.transformMessage(msg));

    return {
      model: request.model,
      ...(request.json ? { response_format: { type: "json_object" } } : {}),
      ...{ provider: { allow_fallbacks: false, max_price: { prompt: 0, completion: 0 } } },
      messages,
      temperature: request.temperature ?? 0.7,
      top_p: request.topP ?? 1.0,
      max_tokens: request.maxTokens,
      stream: isStream || (request.stream ?? false),
      stop: request.stop,
    };
  }

  private transformMessage(msg: ChatCompletionRequest["messages"][0]): OpenRouterChatRequest["messages"][0] {
    if (typeof msg.content === "string") {
      return { role: msg.role, content: msg.content, name: msg.name };
    }

    return {
      role: msg.role,
      content: msg.content.map((part) => {
        if (part.type === "text") {
          return { type: "text", text: part.text || "" };
        }
        return {
          type: "image_url",
          image_url: { url: part.imageUrl?.url || "", detail: part.imageUrl?.detail },
        };
      }),
      name: msg.name,
      tool_calls: msg.toolCalls,
      tool_call_id: msg.toolCallId,
    };
  }

  private transformResponse(
    data: OpenRouterChatResponse,
    providerRequestId?: string,
  ): ChatCompletionResponse {
    return {
      id: data.id,
      object: "chat.completion",
      created: data.created,
      model: data.model,
      choices: data.choices.map((choice) => ({
        index: choice.index,
        message: {
          role: choice.message.role,
          content: choice.message.content || "",
          toolCalls: choice.message.tool_calls,
        },
        finishReason: choice.finish_reason,
      })),
      usage: data.usage
        ? {
            cost: data.usage.cost,
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
            totalTokens: data.usage.total_tokens,
          }
        : undefined,
      providerRequestId,
    };
  }

  private transformStreamChunk(chunk: OpenRouterStreamChunk): ChatCompletionStreamChunk {
    return {
      id: chunk.id,
      object: "chat.completion.chunk",
      created: chunk.created,
      model: chunk.model,
      usage: readUsage(chunk),
      choices: chunk.choices.map((choice) => ({
        index: choice.index,
        delta: {
          role: choice.delta.role,
          content: choice.delta.content,
          toolCalls: choice.delta.tool_calls?.map((tc) => ({
            id: tc.id || "",
            type: "function",
            function: { name: tc.function.name || "", arguments: tc.function.arguments || "" },
          })),
        },
        finishReason: choice.finish_reason,
      })),
    };
  }
}
function readUsage(chunk: unknown) {
  const u = (
    chunk as {
      usage?: { cost?: number; prompt_tokens: number; completion_tokens: number; total_tokens: number };
    }
  ).usage;
  return u
    ? {
        cost: u.cost,
        promptTokens: u.prompt_tokens,
        completionTokens: u.completion_tokens,
        totalTokens: u.total_tokens,
      }
    : undefined;
}
