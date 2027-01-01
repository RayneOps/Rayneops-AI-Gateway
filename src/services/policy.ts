import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { applications, appMeta, usageEvents } from "../db/schema.js";
import type { DbHandle } from "./types.js";
import { GatewayError } from "../lib/errors.js";
import { PROVIDERS } from "./models.js";
const limit = z.int().min(0).max(2000000000);
export const policy = z.strictObject({
  environment: z.enum(["development", "production"]).default("development"),
  rpm: limit.default(60),
  rpd: limit.default(5000),
  tpm: limit.default(200000),
  tpd: limit.default(2000000),
  monthly: limit.default(10000000),
  maxOutput: limit.default(4096),
  concurrency: limit.default(4),
  external: z.boolean().default(false),
});
export const settings = z.strictObject({
  paused: z.boolean().default(false),
  disabled: z.array(z.enum(PROVIDERS)).default([]),
});
export async function controls(db: DbHandle) {
  const [row] = await db.select().from(appMeta).where(eq(appMeta.key, "controls"));
  return settings.parse(JSON.parse(row?.value ?? "{}"));
}
export async function reserve(db: DbHandle, event: typeof usageEvents.$inferInsert, output: number) {
  return db.transaction(async (tx) => {
    const id = event.applicationId;
    const [app] = await tx.select().from(applications).where(eq(applications.id, id)).for("update");
    if (!app || app.status !== "active")
      throw new GatewayError(403, "permission_error", "disabled", "Application disabled.");
    const limits = policy.parse(app.policy);
    const [row] = await tx.execute(sql`select
 count(*) filter(where occurred_at>now()-interval '1 minute') rpm,
 count(*) filter(where occurred_at>now()-interval '24 hours') rpd,
 count(*) filter(where pending and occurred_at>now()-interval '6 minutes') active,
 sum(coalesce(total_tokens,reserved)) filter(where occurred_at>now()-interval '1 minute') tpm,
 sum(coalesce(total_tokens,reserved)) filter(where occurred_at>now()-interval '24 hours') tpd,
 sum(coalesce(total_tokens,reserved)) monthly
 from usage_events where application_id=${id} and status<>'rejected' and occurred_at>now()-interval '30 days'`);
    if (
      Number(row!.rpm) >= limits.rpm ||
      Number(row!.rpd) >= limits.rpd ||
      Number(row!.active) >= limits.concurrency ||
      output > limits.maxOutput ||
      (["tpm", "tpd", "monthly"] as const).some((k) => Number(row![k]) + event.reserved! > limits[k])
    )
      throw new GatewayError(429, "rate_limit_error", "quota_exceeded", "Application quota exceeded.");
    const [entry] = await tx
      .insert(usageEvents)
      .values({ ...event, status: "error", pending: true })
      .returning();
    return { id: entry!.id, limits };
  });
}
