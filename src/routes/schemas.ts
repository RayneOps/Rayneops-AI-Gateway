import { z } from "zod";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "../security/passwords.js";
import { APPLICATION_STATUSES } from "../services/applications.js";
import { PROVIDERS } from "../services/models.js";

/**
 * Request body schemas. Every object is strict: unknown fields are rejected, not ignored,
 * so a client cannot smuggle in fields such as application_id or status where they are not expected.
 */

const slug = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters, digits and single hyphens");

const isoDate = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

export const loginBody = z
  .object({
    email: z.email().max(254),
    password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  })
  .strict();

export const changePasswordBody = z
  .object({
    currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
    newPassword: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
  })
  .strict();

export const createApplicationBody = z
  .object({
    name: z.string().trim().min(1).max(120),
    slug,
    description: z.string().max(1000).default(""),
  })
  .strict();

export const updateApplicationBody = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(1000).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "at least one field is required" });

export const statusFilter = z.enum(APPLICATION_STATUSES);

export const issueKeyBody = z
  .object({
    name: z.string().trim().min(1).max(120),
    expiresAt: isoDate.nullable().optional(),
  })
  .strict();

// "rotated" is set only by the rotation operation, so the API accepts just the two operator reasons.
export const revokeKeyBody = z
  .object({
    reason: z.enum(["manual", "compromised"]).default("manual"),
  })
  .strict();

export const rotateKeyBody = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    expiresAt: isoDate.nullable().optional(),
  })
  .strict();

const capabilityValue = z.union([z.boolean(), z.number(), z.string().max(200)]);

export const createModelBody = z
  .object({
    alias: slug,
    provider: z.enum(PROVIDERS),
    providerModelId: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9._/:-]+$/, "letters, digits and . _ / : -"),
    displayName: z.string().trim().min(1).max(120),
    description: z.string().max(1000).default(""),
    capabilities: z
      .record(z.string().max(64), capabilityValue)
      .refine((v) => Object.keys(v).length <= 20, {
        message: "at most 20 capability flags",
      })
      .default({}),
    enabled: z.boolean().default(false),
  })
  .strict();

export const updateModelBody = z
  .object({
    displayName: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(1000).optional(),
    capabilities: z.record(z.string().max(64), capabilityValue).optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "at least one field is required" });

export const emptyBody = z.object({}).strict();

const text = z.string().min(1).max(100000);
const image = z.strictObject({
  url: z.string().regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/),
});
const part = z.union([
  z.strictObject({ type: z.literal("text"), text }),
  z
    .strictObject({ type: z.literal("image_url"), image_url: image })
    .transform((p) => ({ type: p.type, imageUrl: p.image_url })),
  z.strictObject({ type: z.literal("image_url"), imageUrl: image }),
]);
const max = z.int().min(1).max(100000),
  top = z.number().min(0).max(1),
  format = z.strictObject({ type: z.literal("json_object") });
export const chatCompletionBody = z
  .strictObject({
    model: slug,
    messages: z
      .array(
        z.union([
          z.strictObject({ role: z.enum(["system", "assistant"]), content: text }),
          z.strictObject({ role: z.literal("user"), content: z.union([text, z.array(part).min(1).max(32)]) }),
        ]),
      )
      .min(1)
      .max(100),
    temperature: z.number().min(0).max(2).optional(),
    top_p: top.optional(),
    topP: top.optional(),
    max_tokens: max.optional(),
    maxTokens: max.optional(),
    response_format: format.optional(),
    responseFormat: format.optional(),
    stream: z.boolean().default(false),
    stop: z.union([text, z.array(text).min(1).max(4)]).optional(),
  })
  .refine(
    (v) =>
      !(
        (v.maxTokens && v.max_tokens) ||
        (v.topP !== undefined && v.top_p !== undefined) ||
        (v.responseFormat && v.response_format) ||
        (v.stream && (v.responseFormat || v.response_format))
      ),
  )
  .transform((v) => ({
    ...v,
    maxTokens: v.max_tokens ?? v.maxTokens ?? 512,
    topP: v.top_p ?? v.topP,
    json: !!(v.response_format ?? v.responseFormat),
  }));
export const embeddingBody = z.strictObject({
  model: slug,
  input: z.union([text, z.array(text).min(1).max(64)]),
});
export const rankBody = z.strictObject({
  model: slug,
  query: text,
  documents: z.array(text).min(1).max(100),
  top_n: z.int().positive().max(100).optional(),
});
