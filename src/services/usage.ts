import { usageEvents } from "../db/schema.js";
import type { DbHandle } from "./types.js";

export interface UsageEventInput {
  requestId: string;
  applicationId: string;
  apiKeyId: string;
  provider: string;
  modelId: string;
  modelAlias: string;
  status: "success" | "error" | "rejected";
  errorCategory?: string;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  providerRequestId?: string;
}

/**
 * Insert a usage event record.
 * Called after each provider request completes (success or error).
 */
export async function insertUsageEvent(db: DbHandle, input: UsageEventInput): Promise<void> {
  await db.insert(usageEvents).values({
    requestId: input.requestId,
    applicationId: input.applicationId,
    apiKeyId: input.apiKeyId,
    provider: input.provider,
    modelId: input.modelId,
    modelAlias: input.modelAlias,
    status: input.status,
    errorCategory: input.errorCategory,
    latencyMs: input.latencyMs,
    inputTokens: input.inputTokens ?? null,
    outputTokens: input.outputTokens ?? null,
    totalTokens: input.totalTokens ?? null,
    providerRequestId: input.providerRequestId ?? null,
  });
}

/**
 * Get usage events for an application.
 */
export async function getUsageEvents(
  db: DbHandle,
  applicationId: string,
  options?: { limit?: number; offset?: number; since?: Date; until?: Date },
): Promise<
  Array<{
    id: string;
    requestId: string;
    provider: string | null;
    modelAlias: string | null;
    status: string;
    errorCategory: string | null;
    latencyMs: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
    providerRequestId: string | null;
    occurredAt: Date;
  }>
> {
  const { and, eq, gte, lte, desc } = await import("drizzle-orm");
  const conditions = [eq(usageEvents.applicationId, applicationId)];

  if (options?.since) conditions.push(gte(usageEvents.occurredAt, options.since));
  if (options?.until) conditions.push(lte(usageEvents.occurredAt, options.until));

  return db
    .select()
    .from(usageEvents)
    .where(and(...conditions))
    .orderBy(desc(usageEvents.occurredAt))
    .limit(options?.limit ?? 100)
    .offset(options?.offset ?? 0);
}

/**
 * Get aggregated usage stats for an application.
 */
export async function getUsageStats(
  db: DbHandle,
  applicationId: string,
  since: Date,
): Promise<{
  totalRequests: number;
  successfulRequests: number;
  errorRequests: number;
  rejectedRequests: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  avgLatencyMs: number;
}> {
  const { and, eq, gte, sum, count, avg, sql } = await import("drizzle-orm");

  const rows = await db
    .select({
      total: count(),
      success: sum(
        sql`case when ${usageEvents.status} = 'success' and ${usageEvents.applicationId} = ${applicationId} then 1 else 0 end`,
      ),
      error: sum(
        sql`case when ${usageEvents.status} = 'error' and ${usageEvents.applicationId} = ${applicationId} then 1 else 0 end`,
      ),
      rejected: sum(
        sql`case when ${usageEvents.status} = 'rejected' and ${usageEvents.applicationId} = ${applicationId} then 1 else 0 end`,
      ),
      inputTokens: sum(
        sql`case when ${usageEvents.occurredAt} >= ${since.toISOString()} and ${usageEvents.applicationId} = ${applicationId} then ${usageEvents.inputTokens} else 0 end`,
      ),
      outputTokens: sum(
        sql`case when ${usageEvents.occurredAt} >= ${since.toISOString()} and ${usageEvents.applicationId} = ${applicationId} then ${usageEvents.outputTokens} else 0 end`,
      ),
      totalTokens: sum(
        sql`case when ${usageEvents.occurredAt} >= ${since.toISOString()} and ${usageEvents.applicationId} = ${applicationId} then ${usageEvents.totalTokens} else 0 end`,
      ),
      avgLatency: avg(
        sql`case when ${usageEvents.occurredAt} >= ${since.toISOString()} and ${usageEvents.applicationId} = ${applicationId} then ${usageEvents.latencyMs} end`,
      ),
    })
    .from(usageEvents)
    .where(and(gte(usageEvents.occurredAt, since), eq(usageEvents.applicationId, applicationId)));

  const row = rows[0];
  return {
    totalRequests: Number(row?.total ?? 0),
    successfulRequests: Number(row?.success ?? 0),
    errorRequests: Number(row?.error ?? 0),
    rejectedRequests: Number(row?.rejected ?? 0),
    totalInputTokens: Number(row?.inputTokens ?? 0),
    totalOutputTokens: Number(row?.outputTokens ?? 0),
    totalTokens: Number(row?.totalTokens ?? 0),
    avgLatencyMs: Number(row?.avgLatency ?? 0),
  };
}
