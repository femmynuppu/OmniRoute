import test from "node:test";
import assert from "node:assert/strict";

// The cloud/bootstrap path builds :memory: from SCHEMA_SQL + ensureUsageEvidenceSchema and runs
// no migration files. Every reader in usageEvidenceAggregates filters on pre_dispatch_rejection
// unconditionally, so the bootstrap must declare it too. A file-backed DB hides a removal behind
// migration 20261205123010; this test exercises the bootstrap on a bare in-memory database.
// The dynamic imports follow the repo's DB tests: the modules resolve DATA_DIR at load time.
const { tryOpenSync } = await import("../../../src/lib/db/adapters/driverFactory.ts");
const { ensureUsageEvidenceSchema } = await import("../../../src/lib/db/usageEvidenceSchema.ts");
const { CACHE_ELIGIBLE_USAGE_SQL } = await import("../../../src/lib/db/usageEvidenceAggregates.ts");

// core.ts keeps SCHEMA_SQL private; these are its call_logs and usage_history statements
// reduced to the columns the evidence pass touches.
const BASE_DDL = `
  CREATE TABLE call_logs (id TEXT PRIMARY KEY, timestamp TEXT NOT NULL);
  CREATE TABLE usage_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT,
    model TEXT,
    tokens_input INTEGER DEFAULT 0,
    tokens_output INTEGER DEFAULT 0,
    tokens_cache_read INTEGER DEFAULT 0,
    tokens_cache_creation INTEGER DEFAULT 0,
    tokens_reasoning INTEGER DEFAULT 0,
    success INTEGER DEFAULT 1,
    timestamp TEXT NOT NULL
  );`;

test("bootstrap schema declares pre_dispatch_rejection", () => {
  const db = tryOpenSync(":memory:");
  assert.ok(db, "a synchronous SQLite driver must be available");
  try {
    db.exec(BASE_DDL);
    ensureUsageEvidenceSchema(db);
    ensureUsageEvidenceSchema(db); // idempotent: a second pass never re-adds the column

    const columns = db
      .prepare<{ name: string }>("PRAGMA table_info(usage_history)")
      .all()
      .map((column) => column.name);
    assert.ok(columns.includes("pre_dispatch_rejection"), columns.join(","));

    // The readers' predicate must run, not merely parse, against this schema.
    db.prepare(
      "INSERT INTO usage_history(provider, model, tokens_input, tokens_cache_read, timestamp) VALUES ('bootstrap', 'fixture', 100, 0, '2026-12-05')"
    ).run();
    const { eligible } = db
      .prepare(`SELECT COUNT(*) AS eligible FROM usage_history WHERE ${CACHE_ELIGIBLE_USAGE_SQL}`)
      .get() as { eligible: number };
    assert.equal(eligible, 1);
  } finally {
    db.close();
  }
});
