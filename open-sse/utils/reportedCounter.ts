/**
 * Returns the first candidate that is a finite number >= 0 (so an explicit `0`
 * is kept), or `undefined` when no candidate carries a counter. Lets translators
 * tell "upstream reported 0" apart from "upstream sent nothing" (#20493).
 */
export function firstReportedCounter(...candidates: unknown[]): number | undefined {
  for (const value of candidates) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  }
  return undefined;
}

function readCounter(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Resolves the one cache-read counter a Responses/Anthropic usage receipt reports
 * (#20493, #17297). Callers use the single result for presence, the emitted
 * `cached_tokens` and the accounting sum, so mixed receipts never disaggregate.
 *
 * 1. Nested detail aliases win, including an explicit `0`: `prompt_tokens_details`
 *    (the OpenAI Chat Completions container) then `input_tokens_details` (the
 *    Responses/Codex container, the lower alias — same preference as
 *    `getPromptTokenDetails` in `src/lib/usage/tokenAccounting.ts`). A detail miss
 *    is a measured miss.
 * 2. Otherwise the flat aliases decide: `cache_read_input_tokens`, then
 *    `prompt_cache_hit_tokens` (the DeepSeek/Moonshot spelling), then
 *    `cached_tokens`; the first positive value wins, and when every flat alias is
 *    an explicit zero that zero is the reported miss.
 * 3. `undefined` when no alias carries a counter — never invented, and a
 *    compatibility placeholder `0` never masks a detail positive.
 */
export function resolveCacheReadCounter(usage: unknown): number | undefined {
  const record = readRecord(usage);
  if (!record) return undefined;

  const detail = (key: string) => readCounter(readRecord(record[key])?.cached_tokens);

  const promptDetail = detail("prompt_tokens_details");
  if (promptDetail !== undefined) return promptDetail;
  const inputDetail = detail("input_tokens_details");
  if (inputDetail !== undefined) return inputDetail;

  const flat = [
    readCounter(record.cache_read_input_tokens),
    readCounter(record.prompt_cache_hit_tokens),
    readCounter(record.cached_tokens),
  ].filter((value): value is number => value !== undefined);
  return flat.find((value) => value > 0) ?? flat[0];
}
