import { z } from "zod";
import type { TokenUsage, ChatCompletionResponse, ChatCompletionStreamChunk } from "../interfaces/types.js";
const count = z.int().nonnegative().max(2147483647);
const meter = z
  .object({ promptTokens: count, completionTokens: count, totalTokens: count })
  .refine((v) => v.totalTokens >= v.promptTokens + v.completionTokens);
export function usage(value?: TokenUsage) {
  const v = meter.safeParse(value).data;
  if (v)
    return {
      prompt_tokens: v.promptTokens,
      completion_tokens: v.completionTokens,
      total_tokens: v.totalTokens,
    };
}
const finish = z.enum(["stop", "length", "content_filter"]);
export function normalizeResponse(r: ChatCompletionResponse, model: string, json: boolean) {
  if (!r.choices.length) throw new Error("No candidates");
  return {
    id: r.id,
    object: r.object,
    created: r.created,
    model,
    usage: usage(r.usage),
    choices: r.choices.map((c, index) => {
      const content = z.string().parse(c.message.content);
      if (json) z.record(z.string(), z.unknown()).parse(JSON.parse(content));
      return { index, message: { role: "assistant", content }, finish_reason: finish.parse(c.finishReason) };
    }),
  };
}
export function normalizeStreamChunk(r: ChatCompletionStreamChunk, model: string, id: string) {
  return {
    id,
    object: r.object,
    created: r.created,
    model,
    usage: usage(r.usage),
    choices: r.choices.map((c, index) => ({
      index: c.index ?? index,
      delta: { role: c.delta.role, content: z.string().optional().parse(c.delta.content) },
      finish_reason: finish.nullish().parse(c.finishReason) ?? null,
    })),
  };
}
