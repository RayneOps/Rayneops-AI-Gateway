import { z } from "zod";
import { GatewayError } from "../../lib/errors.js";

const count = z.int().nonnegative().max(2147483647);
const meter = z.object({ prompt_tokens: count, completion_tokens: count, total_tokens: count });
const envelope = z.object({
  id: z.string().min(1),
  created: count,
  object: z.literal("chat.completion"),
  model: z.string().min(1),
  choices: z
    .array(
      z.object({
        index: z.literal(0),
        finish_reason: z.enum(["length", "content_filter", "stop", "error"]),
        message: z.object({ role: z.literal("assistant"), content: z.string().nullable() }),
      }),
    )
    .length(1),
  usage: meter.optional(),
});
export class ObjectFailure extends GatewayError {
  constructor(
    code: string,
    readonly measured?: z.infer<typeof meter>,
  ) {
    super(502, "upstream_error", code, "NVIDIA object completion rejected.");
  }
}
export async function readObject(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new ObjectFailure("empty_response");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 131072) {
      await reader.cancel();
      throw new ObjectFailure("oversized_response");
    }
    chunks.push(value);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new ObjectFailure(bytes ? "malformed_envelope" : "empty_response");
  }
  const usage = meter
    .refine((v) => v.total_tokens >= v.prompt_tokens + v.completion_tokens)
    .safeParse((raw as { usage?: unknown } | null)?.usage).data;
  const result = envelope.safeParse(raw);
  if (!result.success || (result.data.usage && !usage)) throw new ObjectFailure("unexpected_envelope", usage);
  const choice = result.data.choices[0]!;
  if (choice.finish_reason !== "stop") throw new ObjectFailure("finish_" + choice.finish_reason, usage);
  const content = choice.message.content;
  if (!content?.trim()) throw new ObjectFailure("empty_content", usage);
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new ObjectFailure("malformed_content", usage);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new ObjectFailure("non_object", usage);
  return result.data;
}
