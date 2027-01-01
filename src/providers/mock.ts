import type {
  ProviderAdapter,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionStreamChunk,
} from "./interfaces/types.js";
import { ProviderError } from "./interfaces/errors.js";
export class MockAdapter implements ProviderAdapter {
  readonly providerId = "mock";
  readonly providerName = "Local fixture";
  readonly supportedModels = ["echo", "embedding", "rerank", "outage", "denied"];
  readonly capabilities = {
    chatCompletion: true,
    streaming: true,
    systemPrompt: false,
    conversationHistory: false,
    vision: false,
    audio: false,
    functionCalling: false,
  };
  async initialize() {}
  async shutdown() {}
  isConfigured() {
    return true;
  }
  async healthCheck() {
    return { available: true, checkedAt: new Date() };
  }
  async chatCompletion(r: ChatCompletionRequest): Promise<ChatCompletionResponse> {
    if (r.model === "outage") throw ProviderError.unavailable("mock");
    if (r.model === "denied") throw ProviderError.fromResponse("mock", 403, null);
    const input = r.messages.at(-1)!.content;
    const value = typeof input === "string" ? input : input.map((p) => p.text).join(" ");
    const content = r.json ? JSON.stringify({ echo: value }) : value;
    const promptTokens = Buffer.byteLength(JSON.stringify(r.messages)),
      completionTokens = Buffer.byteLength(content);
    const limit = r.maxTokens ?? 512;
    return {
      id: "mock",
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: r.model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: Buffer.from(content).subarray(0, limit).toString() },
          finishReason: completionTokens > limit ? "length" : "stop",
        },
      ],
      usage: {
        promptTokens,
        completionTokens: Math.min(completionTokens, limit),
        totalTokens: promptTokens + Math.min(completionTokens, limit),
      },
    };
  }
  async *chatCompletionStream(r: ChatCompletionRequest): AsyncIterable<ChatCompletionStreamChunk> {
    const result = await this.chatCompletion(r);
    yield {
      ...result,
      object: "chat.completion.chunk",
      choices: result.choices.map((c) => ({
        index: c.index,
        delta: c.message,
        finishReason: c.finishReason,
      })),
    };
  }
}
export function vector(input: string) {
  const v = Array<number>(16).fill(0);
  for (const b of Buffer.from(input.toLowerCase())) v[b % 16] = v[b % 16]! + 1;
  const norm = Math.hypot(...v) || 1;
  return v.map((n) => n / norm);
}
