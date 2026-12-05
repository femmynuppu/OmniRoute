import assert from "node:assert/strict";
import { test } from "node:test";
import { recordQuotaParkedSkip } from "../../src/sse/handlers/quotaParkedSkipUsage.ts";
import { getDbInstance, resetDbInstance } from "../../src/lib/db/core.ts";
import { getCacheMetrics } from "../../src/lib/db/settings/cacheMetrics.ts";
import { getUsageStats } from "../../src/lib/usage/usageStats.ts";

test.beforeEach(() => {
  getDbInstance().exec("DELETE FROM usage_history; DELETE FROM call_logs");
});
test.after(() => {
  resetDbInstance();
});

const scope = {
  body: { model: "quota-model" },
  modelStr: "quota-model",
  apiKeyInfo: { id: "key-1", name: "key" },
  runtimeOptions: {},
  telemetry: { startTime: Date.now() - 10 },
};

const parked = {
  credentials: { allRateLimited: true, lastError: "quota parked", lastErrorCode: 429 },
  lastError: "quota parked",
  lastStatus: 429,
  provider: "quota-provider",
  model: "quota-model",
};

function rows(provider: string) {
  return getDbInstance()
    .prepare(
      `SELECT success, tokens_input, tokens_cache_read, usage_evidence,
              pre_dispatch_rejection
       FROM usage_history WHERE provider = ?`
    )
    .all(provider) as Array<Record<string, unknown>>;
}

test("proven pre-dispatch quota parking is marked and excluded from cache/provenance coverage", async () => {
  await recordQuotaParkedSkip({ ...parked, neverDispatched: true }, scope);

  const [row] = rows("quota-provider");
  assert.equal(row.success, 0);
  assert.equal(row.pre_dispatch_rejection, 1);
  assert.equal(row.tokens_cache_read, null);

  // Traffic still counts; cache coverage and the provenance banner do not see it.
  const metrics = await getCacheMetrics();
  assert.equal(metrics.totalRequests, 1);
  assert.equal(metrics.totalCachedTokensComplete, true);
  assert.equal(metrics.totalCacheCreationTokensComplete, true);
  const stats = await getUsageStats();
  assert.equal(stats.totalRequests, 1);
  assert.equal(stats.unknownEvidence, false);
  assert.equal(stats.totalCachedInputTokensComplete, true);
});

test("quota parking after a dispatched upstream 429 stays eligible and ambiguous", async () => {
  await recordQuotaParkedSkip({ ...parked, neverDispatched: false }, scope);

  const [row] = rows("quota-provider");
  assert.equal(row.success, 0);
  assert.equal(row.pre_dispatch_rejection, null);
  assert.equal(row.tokens_cache_read, null);

  const metrics = await getCacheMetrics();
  assert.equal(metrics.totalRequests, 1);
  assert.equal(metrics.totalCachedTokensComplete, false);
  const stats = await getUsageStats();
  assert.equal(stats.totalRequests, 1);
  assert.equal(stats.unknownEvidence, true);
  assert.equal(stats.totalCachedInputTokensComplete, false);
});
