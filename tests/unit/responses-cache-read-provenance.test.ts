import assert from "node:assert/strict";
import { test } from "node:test";
import { openaiResponsesToOpenAIResponse } from "../../open-sse/translator/response/openai-responses.ts";
import { translateNonStreamingResponse } from "../../open-sse/handlers/responseTranslator.ts";
import { extractUsageFromResponse } from "../../open-sse/handlers/usageExtractor.ts";
import { extractUsage } from "../../open-sse/utils/usageTracking.ts";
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

test("a prompt detail positive outranks a flat cache_read_input_tokens", () => {
  assertWire(
    { cache_read_input_tokens: 42, input_tokens_details: { cached_tokens: 0 }, cached_tokens: 100 },
    0
  );
  assertWire(
    { cache_read_input_tokens: 42, prompt_tokens_details: { cached_tokens: 7 }, cached_tokens: 100 },
    7
  );
});

test("omitted cache counter stays absent and unknown on both translators", () => {
  assertWire({}, undefined);
});

// Precedence table shared with the resolver's own unit test. Detail aliases win
// (an explicit nested zero is a reported miss); a top-level placeholder zero
// never hides a detail positive.
const precedenceCases: Array<[string, ResponseUsage, number | undefined]> = [
  [
    "placeholder flat zeros do not hide a nested prompt detail positive",
    { prompt_tokens_details: { cached_tokens: 3584 }, cache_read_input_tokens: 0, cached_tokens: 0 },
    3584,
  ],
  ["nested input detail zero beats a flat positive", { input_tokens_details: { cached_tokens: 0 }, cached_tokens: 100 }, 0],
  ["sole nested input detail positive", { input_tokens_details: { cached_tokens: 6656 } }, 6656],
  ["explicit all-zero receipt is a reported miss", { cache_read_input_tokens: 0, cached_tokens: 0 }, 0],
  ["no counter at all stays unknown", {}, undefined],
  ["first positive flat alias wins", { cache_read_input_tokens: 24, cached_tokens: 48 }, 24],
  [
    "prompt detail zero outranks the lower input detail positive",
    { prompt_tokens_details: { cached_tokens: 0 }, input_tokens_details: { cached_tokens: 6656 } },
    0,
  ],
];

for (const [name, cache, expected] of precedenceCases) {
  test(`cache-read precedence: ${name}`, () => {
    assertWire(cache, expected);
  });
}

// The two accounting paths store the counter rather than emit it: the buffered
// extractor (which also mirrors it into `cache_read_input_tokens`) and the
// streaming `response.completed` tracker. They must reconcile exactly like the
// translators, or a receipt emits one count and records another.
type StoredUsage = {
  cached_tokens?: number;
  cache_read_input_tokens?: number;
} & Record<string, unknown>;

function storedUsages(cache: ResponseUsage): [StoredUsage, StoredUsage] {
  const extracted = extractUsageFromResponse(
    { object: "response", usage: responsesUsage(cache) },
    "codex"
  ) as StoredUsage | null;
  const streamed = extractUsage({
    type: "response.completed",
    response: { usage: responsesUsage(cache) },
  }) as StoredUsage | null;
  assert.ok(extracted, "the buffered extractor must store a Responses receipt");
  assert.ok(streamed, "the streaming tracker must store a response.completed receipt");
  return [extracted, streamed];
}

function assertStored(cache: ResponseUsage, expected: number | undefined) {
  const [extracted, streamed] = storedUsages(cache);
  assert.equal(extracted.cached_tokens, expected);
  assert.equal(extracted.cache_read_input_tokens, expected);
  assert.equal(streamed.cached_tokens, expected);
  for (const usage of [extracted, streamed]) {
    assert.equal(
      deriveUsageEvidence(usage).cacheRead.source,
      expected === undefined ? "unknown" : "reported"
    );
  }
}

for (const [name, cache, expected] of precedenceCases) {
  test(`cache-read precedence is stored by the accounting paths: ${name}`, () => {
    assertStored(cache, expected);
  });
}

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
