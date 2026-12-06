import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveCacheReadCounter } from "../../open-sse/utils/reportedCounter.ts";

// Precedence table (identical to the wire-level table in
// responses-cache-read-provenance.test.ts): detail aliases win, including an
// explicit nested zero; a top-level placeholder zero never hides a detail
// positive; an explicit all-zero receipt is a reported miss, not unknown.
const table: Array<[string, Record<string, unknown>, number | undefined]> = [
  [
    "flat placeholder zeros do not hide a prompt detail positive",
    { prompt_tokens_details: { cached_tokens: 3584 }, cache_read_input_tokens: 0, cached_tokens: 0 },
    3584,
  ],
  ["input detail zero beats a flat positive", { input_tokens_details: { cached_tokens: 0 }, cached_tokens: 100 }, 0],
  ["sole input detail positive", { input_tokens_details: { cached_tokens: 6656 } }, 6656],
  ["all-zero receipt reports a miss", { cache_read_input_tokens: 0, cached_tokens: 0 }, 0],
  ["no counter is unknown", {}, undefined],
  ["first positive flat alias wins", { cache_read_input_tokens: 24, cached_tokens: 48 }, 24],
  [
    "prompt detail zero outranks the lower input detail positive",
    { prompt_tokens_details: { cached_tokens: 0 }, input_tokens_details: { cached_tokens: 6656 } },
    0,
  ],
];

for (const [name, usage, expected] of table) {
  test(`resolveCacheReadCounter: ${name}`, () => {
    assert.equal(resolveCacheReadCounter(usage), expected);
  });
}

test("resolveCacheReadCounter: non-finite and non-numeric values are not counters", () => {
  assert.equal(resolveCacheReadCounter({ input_tokens_details: { cached_tokens: Number.NaN } }), undefined);
  assert.equal(resolveCacheReadCounter({ input_tokens_details: { cached_tokens: -1 } }), undefined);
  assert.equal(resolveCacheReadCounter({ cache_read_input_tokens: "42", cached_tokens: null }), undefined);
  assert.equal(resolveCacheReadCounter(null), undefined);
  assert.equal(resolveCacheReadCounter(undefined), undefined);
  assert.equal(resolveCacheReadCounter("usage"), undefined);
});

test("resolveCacheReadCounter: a later flat zero still reports when no alias is positive", () => {
  assert.equal(resolveCacheReadCounter({ cache_read_input_tokens: Number.NaN, cached_tokens: 0 }), 0);
});

test("resolveCacheReadCounter: detail alias ignores non-finite and falls through to prompt detail", () => {
  assert.equal(
    resolveCacheReadCounter({
      input_tokens_details: { cached_tokens: -5 },
      prompt_tokens_details: { cached_tokens: 12 },
    }),
    12
  );
});

// `prompt_cache_hit_tokens` (DeepSeek/Moonshot) sits between the two older flat
// aliases: after `cache_read_input_tokens`, before `cached_tokens`.
test("resolveCacheReadCounter: prompt_cache_hit_tokens is a flat alias after cache_read_input_tokens", () => {
  assert.equal(resolveCacheReadCounter({ prompt_cache_hit_tokens: 3584 }), 3584);
  assert.equal(
    resolveCacheReadCounter({ cache_read_input_tokens: 24, prompt_cache_hit_tokens: 96, cached_tokens: 48 }),
    24
  );
  assert.equal(
    resolveCacheReadCounter({ cache_read_input_tokens: 0, prompt_cache_hit_tokens: 96, cached_tokens: 48 }),
    96
  );
  assert.equal(
    resolveCacheReadCounter({ prompt_cache_hit_tokens: 96, cached_tokens: 48 }),
    96
  );
  assert.equal(resolveCacheReadCounter({ prompt_cache_hit_tokens: 0, cached_tokens: 48 }), 48);
  assert.equal(resolveCacheReadCounter({ prompt_cache_hit_tokens: 0 }), 0);
});

test("resolveCacheReadCounter: a detail alias still outranks prompt_cache_hit_tokens", () => {
  assert.equal(
    resolveCacheReadCounter({ prompt_tokens_details: { cached_tokens: 0 }, prompt_cache_hit_tokens: 3584 }),
    0
  );
});
