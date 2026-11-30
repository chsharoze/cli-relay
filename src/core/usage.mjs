export const USAGE_FIELDS = Object.freeze([
  'input_tokens', 'output_tokens', 'cached_input_tokens', 'total_tokens', 'cost_usd',
  'cache_write_input_tokens', 'reasoning_output_tokens',
]);

export function normalizeUsage(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = USAGE_FIELDS.filter((key) => typeof value[key] === 'number' && Number.isFinite(value[key]))
    .map((key) => [key, value[key]]);
  return entries.length ? Object.fromEntries(entries) : null;
}

// `cumulative` is for a backend that reports running totals for its native session on every
// turn (codex: confirmed on a real resume, 2026-12-01). The reported value is then the total
// and the turn's own use is the difference from the previous total. A field that went down
// means the backend started counting again, so the reported number is taken as the turn's use.
export function recordUsage(session, value, { cumulative = false } = {}) {
  const usage = normalizeUsage(value);
  if (!usage) {
    session.last_usage = null;
    return;
  }
  const previous = normalizeUsage(session.usage_total) ?? {};
  if (cumulative) {
    const turn = {};
    for (const [key, count] of Object.entries(usage)) {
      const delta = count - (previous[key] ?? 0);
      turn[key] = delta >= 0 ? delta : count;
    }
    session.last_usage = turn;
    session.usage_total = usage;
    return;
  }
  session.last_usage = usage;
  const total = { ...previous };
  for (const [key, count] of Object.entries(usage)) total[key] = (total[key] ?? 0) + count;
  session.usage_total = total;
}
