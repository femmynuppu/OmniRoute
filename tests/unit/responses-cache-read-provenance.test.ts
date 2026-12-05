import assert from "node:assert/strict";
import { test } from "node:test";
import { openaiResponsesToOpenAIResponse } from "../../open-sse/translator/response/openai-responses.ts";
import { translateNonStreamingResponse } from "../../open-sse/handlers/responseTranslator.ts";
import { extractUsageFromResponse } from "../../open-sse/handlers/usageExtractor.ts";
import { deriveUsageEvidence } from "../../open-sse/utils/usageEvidence.ts";
import { FORMATS } from "../../open-sse/translator/formats.ts";

type Usage = { prompt_tokens_details?: { cached_tokens?: number } } & Record<string, unknown>;
type ResponseUsage = Record<string, unknown>;

// The test runner's `isolateDataDir.ts` preload already gives this process a
// private DATA_DIR; these modules are imported dynamically only so the DB is
// resolved after that isolation is installed.
const { getDbInstance, resetDbInstance } = await import("../../src/lib/db/core.ts");
const { saveRequestUsage } = await import("../../src/lib/usage/usageHistory.ts");
test.after(() => {
  resetDbInstance();
});

function responsesUsage(cache: ResponseUsage): ResponseUsage {
  return { input_tokens: 6882, output_tokens: 14, ...cache };
}

function streamUsage(cache: ResponseUsage): Usage {
  const state: { toolCalls: Map<unknown, unknown>; usage?: Usage } = { toolCalls: new Map() };
  openaiResponsesToOpenAIResponse(
    {
      type: "response.completed",
      response: { usage: responsesUsage(cache), output: [] },
    },
    state
  );
  return state.usage as Usage;
}

function nonStreamUsage(cache: ResponseUsage): Usage {
  const body = {
    id: "resp_cache_read",
    object: "response",
    model: "gpt-6.2-sol",
    status: "completed",
    output: [
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "hi" }] },
    ],
    usage: responsesUsage(cache),
  };
  return (
    translateNonStreamingResponse(body, FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI) as {
      usage: Usage;
    }
  ).usage;
}

function assertWire(cache: ResponseUsage, expected: number | undefined) {
  for (const u of [streamUsage(cache), nonStreamUsage(cache)]) {
    assert.equal(u.prompt_tokens_details?.cached_tokens, expected);
    assert.equal(
      deriveUsageEvidence(u).cacheRead.source,
      expected === undefined ? "unknown" : "reported"
    );
  }
}

test("nested positive cached_tokens is reported on both translators", () => {
  assertWire({ input_tokens_details: { cached_tokens: 6656 } }, 6656);
});

test("nested explicit zero cached_tokens stays a reported miss", () => {
  assertWire({ input_tokens_details: { cached_tokens: 0 } }, 0);
});

test("flat-only usage.cached_tokens is forwarded on both translators", () => {
  assertWire({ cached_tokens: 100 }, 100);
});

test("nested explicit zero wins over a flat positive alias", () => {
  assertWire({ input_tokens_details: { cached_tokens: 0 }, cached_tokens: 100 }, 0);
});

test("cache_read_input_tokens keeps priority over nested zero", () => {
  assertWire(
    { cache_read_input_tokens: 42, input_tokens_details: { cached_tokens: 0 }, cached_tokens: 100 },
    42
  );
});

test("omitted cache counter stays absent and unknown on both translators", () => {
  assertWire({}, undefined);
});

test("buffered provider extractor carries reported cache evidence", () => {
  const usage = extractUsageFromResponse(
    { object: "response", usage: responsesUsage({ cached_tokens: 100 }) },
    "codex"
  );
  assert.equal(usage.cached_tokens, 100);
  assert.equal(deriveUsageEvidence(usage).cacheRead.source, "reported");
});

test("buffered provider extractor keeps nested zero over flat positive", () => {
  const usage = extractUsageFromResponse(
    {
      object: "response",
      usage: responsesUsage({ input_tokens_details: { cached_tokens: 0 }, cached_tokens: 100 }),
    },
    "codex"
  );
  assert.equal(usage.cached_tokens, 0);
  assert.equal(deriveUsageEvidence(usage).cacheRead.source, "reported");
});

test("buffered provider extractor marks an omitted counter unknown", () => {
  const usage = extractUsageFromResponse(
    { object: "response", usage: responsesUsage({}) },
    "codex"
  );
  assert.equal(usage.cached_tokens, undefined);
  assert.equal(usage.cache_read_input_tokens, undefined);
  assert.equal(deriveUsageEvidence(usage).cacheRead.source, "unknown");
});

test("saveRequestUsage stores the resolved count and receipt evidence", async () => {
  const usage = extractUsageFromResponse(
    { object: "response", usage: responsesUsage({ cached_tokens: 100 }) },
    "codex"
  );
  await saveRequestUsage({
    provider: "codex",
    model: "gpt-6.2-sol",
    timestamp: new Date().toISOString(),
    tokens: usage,
  });
  const row = getDbInstance()
    .prepare(
      "SELECT tokens_cache_read AS cacheRead, usage_evidence AS evidence FROM usage_history WHERE provider = 'codex'"
    )
    .get() as { cacheRead: number; evidence: string };
  assert.equal(row.cacheRead, 100);
  const evidence = JSON.parse(row.evidence);
  assert.equal(evidence.cacheRead.source, "reported");
});

test("saveRequestUsage stores NULL and unknown evidence for an omitted counter", async () => {
  const usage = extractUsageFromResponse(
    { object: "response", usage: responsesUsage({}) },
    "codex"
  );
  await saveRequestUsage({
    provider: "codex",
    model: "gpt-6.2-sol-omitted",
    timestamp: new Date().toISOString(),
    tokens: usage,
  });
  const row = getDbInstance()
    .prepare(
      "SELECT tokens_cache_read AS cacheRead, usage_evidence AS evidence FROM usage_history WHERE model = 'gpt-6.2-sol-omitted'"
    )
    .get() as { cacheRead: number | null; evidence: string | null };
  assert.equal(row.cacheRead, null);
  assert.equal(JSON.parse(row.evidence as string).cacheRead.source, "unknown");
});
