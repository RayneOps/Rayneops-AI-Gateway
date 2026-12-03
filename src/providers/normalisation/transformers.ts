import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionStreamChunk,
  ChatMessage,
} from "../interfaces/types.js";

/**
 * Normalization utilities for provider request/response transformation.
 * Ensures consistent behavior across different provider APIs.
 */

export function normalizeRequest(request: ChatCompletionRequest): ChatCompletionRequest {
  return {
    model: request.model,
    messages: request.messages.map(normalizeMessage),
    temperature: clampTemperature(request.temperature),
    topP: clampTopP(request.topP),
    maxTokens: request.maxTokens,
    stream: request.stream ?? false,
    stop: normalizeStop(request.stop),
    systemPrompt: request.systemPrompt,
  };
}

function normalizeMessage(msg: ChatMessage): ChatMessage {
  if (typeof msg.content === "string") {
    return { ...msg, content: msg.content.trim() };
  }

  return {
    ...msg,
    content: msg.content.map((part) => {
      if (part.type === "text" && part.text) {
        return { ...part, text: part.text.trim() };
      }
      return part;
    }),
  };
}

function clampTemperature(temp?: number): number | undefined {
  if (temp === undefined) return undefined;
  return Math.max(0, Math.min(2, temp));
}

function clampTopP(topP?: number): number | undefined {
  if (topP === undefined) return undefined;
  return Math.max(0, Math.min(1, topP));
}

function normalizeStop(stop?: string | string[]): string[] | undefined {
  if (!stop) return undefined;
  const stops = Array.isArray(stop) ? stop : [stop];
  return stops.slice(0, 4).map((s) => s.trim()).filter(Boolean);
}

export function normalizeResponse(
  response: ChatCompletionResponse,
  providerId: string,
): ChatCompletionResponse {
  return {
    ...response,
    id: response.id || `${providerId}-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`,
    object: "chat.completion",
    choices: response.choices.map((choice, idx) => ({
      ...choice,
      index: idx,
      message: {
        role: choice.message.role || "assistant",
        content: choice.message.content || "",
        toolCalls: choice.message.toolCalls,
      },
      finishReason: choice.finishReason || "stop",
    })),
  };
}

export function normalizeStreamChunk(
  chunk: ChatCompletionStreamChunk,
  providerId: string,
): ChatCompletionStreamChunk {
  return {
    ...chunk,
    id: chunk.id || `${providerId}-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`,
    object: "chat.completion.chunk",
    choices: chunk.choices.map((choice, idx) => ({
      ...choice,
      index: idx,
      delta: {
        role: choice.delta.role,
        content: choice.delta.content || "",
        toolCalls: choice.delta.toolCalls,
      },
      finishReason: choice.finishReason,
    })),
  };
}

export function mergeStreamChunks(
  chunks: ChatCompletionStreamChunk[],
): ChatCompletionResponse | null {
  if (chunks.length === 0) return null;

  const first = chunks[0];
  if (!first) return null;

  const mergedContent = new Map<number, string>();
  const mergedToolCalls = new Map<number, ChatCompletionStreamChunk["choices"][0]["delta"]["toolCalls"]>();
  let finishReason: ChatCompletionResponse["choices"][0]["finishReason"] = "stop";

  for (const chunk of chunks) {
    for (const choice of chunk.choices) {
      if (choice.delta.content) {
        mergedContent.set(choice.index, (mergedContent.get(choice.index) || "") + choice.delta.content);
      }
      if (choice.delta.toolCalls) {
        const existing = mergedToolCalls.get(choice.index) || [];
        mergedToolCalls.set(choice.index, [...existing, ...choice.delta.toolCalls]);
      }
      if (choice.finishReason) {
        finishReason = choice.finishReason;
      }
    }
  }

  return {
    id: first.id,
    object: "chat.completion",
    created: first.created,
    model: first.model,
    choices: Array.from(mergedContent.entries()).map(([index, content]) => ({
      index,
      message: {
        role: "assistant",
        content,
        toolCalls: mergedToolCalls.get(index),
      },
      finishReason,
    })),
  };
}