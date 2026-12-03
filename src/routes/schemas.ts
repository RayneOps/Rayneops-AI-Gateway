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

// Chat completion request (OpenAI-compatible)
const chatMessageContent = z.union([
  z.string(),
  z.array(
    z.object({
      type: z.enum(["text", "image_url"]),
      text: z.string().optional(),
      image_url: z.object({ url: z.string().url(), detail: z.enum(["low", "high", "auto"]).optional() }).optional(),
    }),
  ),
]);

const chatMessage = z
  .object({
    role: z.enum(["system", "user", "assistant", "tool"]),
    content: chatMessageContent,
    name: z.string().max(64).optional(),
    tool_calls: z
      .array(
        z.object({
          id: z.string(),
          type: z.literal("function"),
          function: z.object({ name: z.string(), arguments: z.string() }),
        }),
      )
      .optional(),
    tool_call_id: z.string().optional(),
  })
  .strict();

export const chatCompletionBody = z
  .object({
    model: z.string().min(1).max(128),
    messages: z.array(chatMessage).min(1).max(100),
    temperature: z.number().min(0).max(2).optional(),
    top_p: z.number().min(0).max(1).optional(),
    max_tokens: z.number().int().min(1).max(100000).optional(),
    stream: z.boolean().default(false),
    stop: z.union([z.string(), z.array(z.string()).max(4)]).optional(),
  })
  .strict();
