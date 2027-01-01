import { BaseProviderAdapter } from "../interfaces/base-adapter.js";
import type {
  ProviderCapabilities,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionStreamChunk,
} from "../interfaces/types.js";
import { ProviderError } from "../interfaces/errors.js";

interface GeminiChatRequest {
  contents: Array<{
    role: "user" | "model";
    parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>;
  }>;
  systemInstruction?: {
    parts: Array<{ text: string }>;
  };
  generationConfig?: {
    responseMimeType?: string;
    temperature?: number;
    topP?: number;
    maxOutputTokens?: number;
    stopSequences?: string[];
  };
  safetySettings?: Array<{
    category: string;
    threshold: string;
  }>;
}

interface GeminiChatResponse {
  candidates: Array<{
    content: {
      role: "model";
      parts: Array<{ text: string }>;
    };
    finishReason: "STOP" | "MAX_TOKENS" | "SAFETY" | "RECITATION" | "OTHER";
    index: number;
  }>;
  usageMetadata?: {
    promptTokenCount: number;
    candidatesTokenCount: number;
    totalTokenCount: number;
  };
}

interface GeminiStreamChunk {
  candidates: Array<{
    content: {
      role: "model";
      parts: Array<{ text: string }>;
    };
    finishReason: "STOP" | "MAX_TOKENS" | "SAFETY" | "RECITATION" | "OTHER" | null;
    index: number;
  }>;
  usageMetadata?: {
    promptTokenCount: number;
    candidatesTokenCount: number;
    totalTokenCount: number;
  };
}

export class GeminiAdapter extends BaseProviderAdapter {
  readonly providerId = "gemini";
  readonly providerName = "Google Gemini";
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

  protected readonly defaultBaseUrl = "https://generativelanguage.googleapis.com/v1beta";
  protected readonly defaultTimeoutMs = 120000;
  protected readonly defaultMaxRetries = 2;

  async chatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionResponse> {
    if (!this.isConfigured()) {
      throw ProviderError.configurationError(this.providerId);
    }

    const geminiRequest = this.transformRequest(request);
    const url = `${this.getBaseUrl()}/models/${request.model}:generateContent`;

    const { data } = await this.fetchJson<GeminiChatResponse>(url, {
      method: "POST",
      signal: request.signal,
      body: JSON.stringify(geminiRequest),
    });

    return this.transformResponse(data, request.model);
  }

  async *chatCompletionStream(request: ChatCompletionRequest): AsyncIterable<ChatCompletionStreamChunk> {
    if (!this.isConfigured()) {
      throw ProviderError.configurationError(this.providerId);
    }

    const geminiRequest = this.transformRequest(request);
    const url = `${this.getBaseUrl()}/models/${request.model}:streamGenerateContent?alt=sse`;

    const response = await this.fetchStream(url, {
      method: "POST",
      signal: request.signal,
      body: JSON.stringify(geminiRequest),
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
          if (!trimmed.startsWith("data:")) continue;

          try {
            const chunk = JSON.parse(trimmed.slice(5)) as GeminiStreamChunk;
            yield this.transformStreamChunk(chunk, request.model);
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

  protected override getHeaders(): Record<string, string> {
    return {
      "Content-Type": "application/json",
      "x-goog-api-key": this.config!.apiKey,
      "User-Agent": "RayneOps-AI-Gateway/1.0",
    };
  }

  private transformRequest(request: ChatCompletionRequest): GeminiChatRequest {
    const { systemPrompt, messages: filteredMessages } = this.extractSystemPrompt(request);
    const contents = filteredMessages
      .filter((msg) => msg.role !== "tool")
      .map((msg) => this.transformMessage(msg));

    return {
      contents,
      systemInstruction: systemPrompt ? { parts: [{ text: systemPrompt }] } : undefined,
      generationConfig: {
        responseMimeType: request.json ? "application/json" : undefined,
        temperature: request.temperature ?? 0.7,
        topP: request.topP ?? 1.0,
        maxOutputTokens: request.maxTokens,
        stopSequences: Array.isArray(request.stop) ? request.stop : request.stop ? [request.stop] : undefined,
      },
    };
  }

  private extractSystemPrompt(request: ChatCompletionRequest): {
    systemPrompt: string | undefined;
    messages: ChatCompletionRequest["messages"];
  } {
    const systemMessages = request.messages.filter((msg) => msg.role === "system");
    const systemPrompt = systemMessages
      .map((msg) => (typeof msg.content === "string" ? msg.content : ""))
      .join("\n")
      .trim();
    const messages = request.messages.filter((msg) => msg.role !== "system");
    return { systemPrompt: systemPrompt || undefined, messages };
  }

  private transformMessage(msg: ChatCompletionRequest["messages"][0]): GeminiChatRequest["contents"][0] {
    const role: "user" | "model" = msg.role === "assistant" ? "model" : "user";

    let parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>;

    if (typeof msg.content === "string") {
      parts = [{ text: msg.content }];
    } else {
      parts = msg.content.map((part) => {
        if (part.type === "text") {
          return { text: part.text || "" };
        }
        if (part.imageUrl?.url) {
          const url = part.imageUrl.url;
          if (url.startsWith("data:")) {
            const parts = url.split(",", 2);
            const header = parts[0] ?? "";
            const data = parts[1] ?? "";
            const mimeType = header.split(";")[0]?.slice(5) ?? "";
            return { inlineData: { mimeType, data } };
          }
          throw new Error("Invalid inline image");
        }
        return { text: "" };
      });
    }

    return { role, parts };
  }

  private transformResponse(data: GeminiChatResponse, model: string): ChatCompletionResponse {
    return {
      id: `gemini-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: data.candidates.map((c, idx) => ({
        index: idx,
        message: {
          role: "assistant",
          content: c.content.parts.map((p) => p.text).join(""),
        },
        finishReason: this.mapFinishReason(c.finishReason),
      })),
      usage: data.usageMetadata
        ? {
            promptTokens: data.usageMetadata.promptTokenCount,
            completionTokens: data.usageMetadata.candidatesTokenCount,
            totalTokens: data.usageMetadata.totalTokenCount,
          }
        : undefined,
      providerRequestId: undefined,
    };
  }

  private transformStreamChunk(chunk: GeminiStreamChunk, model: string): ChatCompletionStreamChunk {
    return {
      id: `gemini-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model,
      usage: chunk.usageMetadata
        ? {
            promptTokens: chunk.usageMetadata.promptTokenCount,
            completionTokens: chunk.usageMetadata.candidatesTokenCount,
            totalTokens: chunk.usageMetadata.totalTokenCount,
          }
        : undefined,
      choices: chunk.candidates.map((c) => ({
        index: c.index,
        delta: {
          role: "assistant",
          content: c.content.parts.map((p) => p.text).join(""),
        },
        finishReason: c.finishReason ? this.mapFinishReason(c.finishReason) : null,
      })),
    };
  }

  private mapFinishReason(reason: string): "stop" | "length" | "tool_calls" | "content_filter" | "error" {
    switch (reason) {
      case "STOP":
        return "stop";
      case "MAX_TOKENS":
        return "length";
      case "SAFETY":
      case "RECITATION":
        return "content_filter";
      default:
        return "error";
    }
  }
}
