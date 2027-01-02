import type { FastifyInstance } from "fastify";
import { eq, desc, sql } from "drizzle-orm";
import { applications, appMeta, usageEvents } from "../../db/schema.js";
import { controls, policy, settings } from "../../services/policy.js";
import { health } from "../../routing/router.js";
import { recordAudit } from "../../services/audit.js";
import { parseInput, parseUuid } from "../../lib/validate.js";
import type { Services } from "../../services/index.js";
import { PROVIDERS } from "../../services/models.js";
export function registerOperations(scope: FastifyInstance, s: Services) {
  const db = s.db;
  scope.get("/operations", async () => ({
    settings: await controls(db),
    engineerAllowed: !!s.live?.includes("nvidia/nvidia/nemotron-3-ultra-550b-a55b"),
    timeoutMs: s.timeout,
    environment: s.secureCookies ? "production" : "development",
    providers: PROVIDERS.map((id) => ({
      id,
      configured: !!s.providerRegistry.get(id)?.isConfigured(),
      ...health.get(id),
    })),
    totals: (
      await db.execute(
        sql`select count(*) requests, sum(total_tokens) tokens,sum(cost_micros) micros,count(*) filter(where status='error') errors, round(avg(latency_ms)) avg_ms,percentile_cont(.95) within group(order by latency_ms) p95_ms,sum(retries) retries from usage_events`,
      )
    )[0],
    trends: await db.execute(
      sql`select date_trunc('day',occurred_at) as usage_day,count(*) requests,sum(total_tokens) tokens from usage_events group by 1 order by 1 desc limit 30`,
    ),
    events: await db.select().from(usageEvents).orderBy(desc(usageEvents.occurredAt)).limit(500),
  }));
  scope.get("/applications/:id/policy", async (r) => {
    const [row] = await db
      .select()
      .from(applications)
      .where(eq(applications.id, parseUuid((r.params as { id: string }).id)));
    return policy.parse(row?.policy ?? {});
  });
  scope.patch("/applications/:id/policy", async (r) => {
    const id = parseUuid((r.params as { id: string }).id),
      value = parseInput(policy, r.body);
    return db.transaction(async (tx) => {
      await tx.update(applications).set({ policy: value }).where(eq(applications.id, id));
      await recordAudit(tx, {
        actor: { type: "owner", id: r.admin!.userId },
        action: "policy.updated",
        requestId: r.id,
        targetId: id,
        targetType: "application",
        metadata: value,
      });
      return value;
    });
  });
  scope.patch("/settings", async (r) => {
    const settingsValue = parseInput(settings, r.body),
      value = JSON.stringify(settingsValue);
    return db.transaction(async (tx) => {
      await tx
        .insert(appMeta)
        .values({ key: "controls", value })
        .onConflictDoUpdate({ target: appMeta.key, set: { value, updatedAt: new Date() } });
      await recordAudit(tx, {
        actor: { type: "owner", id: r.admin!.userId },
        action: "policy.updated",
        requestId: r.id,
        targetType: "gateway",
        metadata: settingsValue,
      });
      return settingsValue;
    });
  });
}
