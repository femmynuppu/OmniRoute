/**
 * A row is eligible for cache coverage / provenance checks unless the server
 * proved it was rejected before any upstream dispatch. NULL (every historical
 * row and every ambiguous failure) stays eligible; traffic counts never filter.
 */
export const CACHE_ELIGIBLE_USAGE_SQL = "(pre_dispatch_rejection IS NULL OR pre_dispatch_rejection = 0)";

// The legacy marker is conservative; field evidence also covers mixed receipts.
export const ESTIMATED_USAGE_SQL = `CASE WHEN ${CACHE_ELIGIBLE_USAGE_SQL} AND (usage_provenance = 'estimated' OR
  EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(usage_evidence) THEN usage_evidence ELSE '{}' END)
    WHERE json_extract(value, '$.source') = 'estimated')) THEN 1 ELSE 0 END`;
export const UNKNOWN_USAGE_SQL = `CASE WHEN ${CACHE_ELIGIBLE_USAGE_SQL} AND usage_evidence IS NULL THEN 1 ELSE 0 END`;
/** A missing counter on a proven pre-dispatch reject never makes coverage incomplete. */
export const CACHE_READ_UNKNOWN_SQL = `CASE WHEN ${CACHE_ELIGIBLE_USAGE_SQL} AND tokens_cache_read IS NULL THEN 1 ELSE 0 END`;
