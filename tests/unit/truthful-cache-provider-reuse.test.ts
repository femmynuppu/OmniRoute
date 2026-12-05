import assert from "node:assert/strict";
import { test } from "node:test";
import { getDbInstance, resetDbInstance } from "../../src/lib/db/core.ts";
import { getCacheMetrics } from "../../src/lib/db/settings/cacheMetrics.ts";

test.after(() => {
  resetDbInstance();
});

function seed(provider: string, input: number, cacheRead: number, cacheWrite: number | null) {
  getDbInstance()
    .prepare(
      `INSERT INTO usage_history
        (provider, model, tokens_input, tokens_output, tokens_cache_read, tokens_cache_creation, timestamp)
       VALUES (?, 'fixture', ?, 1, ?, ?, ?)`
    )
    .run(provider, input, cacheRead, cacheWrite, new Date().toISOString());
}

test("per-provider reuse denominator sums every eligible input, including misses", async () => {
  seed("denominator", 100, 100, 0);
  seed("denominator", 900, 0, 0);

  const metrics = await getCacheMetrics();
  const provider = metrics.byProvider.denominator;
  assert.equal(provider.inputTokens, 1000);
  assert.equal(provider.cachedTokens, 100);
  assert.equal(provider.cachedTokensComplete, true);
  assert.equal(provider.cachedRequests, 1);
  assert.equal(provider.totalRequests, 2);
  // 100/1000 tokens and 1/2 cache-active requests (writes are known zero).
  assert.equal((provider.cachedTokens / provider.inputTokens) * 100, 10);
  assert.equal((provider.cachedRequests / provider.totalRequests) * 100, 50);
});

test("with cache writes unknown the reuse ratio stays available while the activity rate is N/A", async () => {
  seed("unknown-write", 100, 100, null);
  seed("unknown-write", 900, 0, null);

  const metrics = await getCacheMetrics();
  const provider = metrics.byProvider["unknown-write"];
  assert.equal(provider.inputTokens, 1000);
  assert.equal(provider.cachedTokens, 100);
  assert.equal(provider.cachedTokensComplete, true);
  assert.equal(provider.cacheCreationTokensComplete, false);
});
