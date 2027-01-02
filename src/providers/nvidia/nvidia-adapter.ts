import { BaseProviderAdapter } from "../interfaces/base-adapter.js";
import type {
  ProviderCapabilities,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionStreamChunk,
} from "../interfaces/types.js";
import { ProviderError } from "../interfaces/errors.js";

import { ObjectFailure, readObject } from "./object.js";
interface NvidiaChatRequest {
  response_format?: { type: "json_object" };
  model: string;
  messages: Array<{
    role: "system" | "user" | "assistant";
    content: string;
  }>;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  stream?: boolean;
  stop?: string | string[];
}

interface NvidiaChatResponse {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: {
      role: "assistant";
      content: string;
    };
    finish_reason: "stop" | "length" | "content_filter" | "error";
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

interface NvidiaStreamChunk {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: Array<{
    index: number;
    delta: {
      role?: "assistant";
      content?: string;
    };
    finish_reason: "stop" | "length" | "content_filter" | "error" | null;
  }>;
}

export class NvidiaAdapter extends BaseProviderAdapter {
  readonly providerId = "nvidia";
  readonly providerName = "NVIDIA";
  readonly capabilities: ProviderCapabilities = {
    chatCompletion: true,
    jsonObject: true,
    streaming: true,
    systemPrompt: true,
    conversationHistory: true,
    vision: false,
    audio: false,
    functionCalling: false,
  };
  readonly supportedModels: string[] = [];

  protected readonly defaultBaseUrl = "https://integrate.api.nvidia.com/v1";
  protected readonly defaultTimeoutMs = 120000;
  protected readonly defaultMaxRetries = 2;

  async chatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionResponse> {
    if (!this.isConfigured()) {
      throw ProviderError.configurationError(this.providerId);
    }

    const nvidiaRequest = this.transformRequest(request);
    const url = `${this.getBaseUrl()}/chat/completions`;

    if (request.json) {
      const response = await this.fetchStream(url, {
        method: "POST",
        signal: request.signal,
        body: JSON.stringify(nvidiaRequest),
      });
      const data = await readObject(response);
      if (data.model !== request.model) throw new ObjectFailure("unexpected_model", data.usage);
      return this.transformResponse(
        data as NvidiaChatResponse,
        response.headers.get("x-request-id") || undefined,
      );
    }
    const { data, response } = await this.fetchJson<NvidiaChatResponse>(url, {
      method: "POST",
      signal: request.signal,
      body: JSON.stringify(nvidiaRequest),
    });

    return this.transformResponse(data, response.headers.get("x-request-id") || undefined);
  }

  async *chatCompletionStream(request: ChatCompletionRequest): AsyncIterable<ChatCompletionStreamChunk> {
    if (!this.isConfigured()) {
      throw ProviderError.configurationError(this.providerId);
    }

    const nvidiaRequest = this.transformRequest(request, true);
    const url = `${this.getBaseUrl()}/chat/completions`;

    const response = await this.fetchStream(url, {
      method: "POST",
      signal: request.signal,
      body: JSON.stringify(nvidiaRequest),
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
            const chunk = JSON.parse(trimmed.slice(6)) as NvidiaStreamChunk;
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

  private transformRequest(request: ChatCompletionRequest, isStream = false): NvidiaChatRequest {
    if (
      request.json &&
      (isStream ||
        request.stream ||
        request.messages.some((m) => m.role === "tool" || typeof m.content !== "string"))
    )
      throw new ObjectFailure("unsupported_object_input");
    const messages = request.messages
      .filter((msg) => msg.role !== "tool")
      .map((msg) => this.transformMessage(msg));

    return {
      model: request.model,
      response_format: request.json ? { type: "json_object" } : undefined,
      messages,
      temperature: request.temperature ?? 0.7,
      top_p: request.topP ?? 1.0,
      max_tokens: request.maxTokens,
      stream: isStream || (request.stream ?? false),
      stop: request.stop,
    };
  }

  private transformMessage(msg: ChatCompletionRequest["messages"][0]): NvidiaChatRequest["messages"][0] {
    let content: string;

    if (typeof msg.content === "string") {
      content = msg.content;
    } else {
      content = msg.content
        .filter((part) => part.type === "text")
        .map((part) => part.text || "")
        .join("\n");
    }

    const role = msg.role === "tool" ? "user" : msg.role;
    return {
      role: role as "system" | "user" | "assistant",
      content,
    };
  }

  private transformResponse(data: NvidiaChatResponse, providerRequestId?: string): ChatCompletionResponse {
    return {
      id: data.id,
      object: "chat.completion",
      created: data.created,
      model: data.model,
      choices: data.choices.map((choice) => ({
        index: choice.index,
        message: {
          role: choice.message.role,
          content: choice.message.content,
        },
        finishReason: choice.finish_reason,
      })),
      usage: data.usage
        ? {
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
            totalTokens: data.usage.total_tokens,
          }
        : undefined,
      providerRequestId,
    };
  }

  private transformStreamChunk(chunk: NvidiaStreamChunk): ChatCompletionStreamChunk {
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
        },
        finishReason: choice.finish_reason,
      })),
    };
  }
}
function readUsage(chunk: unknown) {
  const u = (chunk as { usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number } })
    .usage;
  return u
    ? { promptTokens: u.prompt_tokens, completionTokens: u.completion_tokens, totalTokens: u.total_tokens }
    : undefined;
}
