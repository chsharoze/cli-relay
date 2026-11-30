export const USAGE_FIELDS = Object.freeze([
  'input_tokens', 'output_tokens', 'cached_input_tokens', 'total_tokens', 'cost_usd',
]);

export function normalizeUsage(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = USAGE_FIELDS.filter((key) => typeof value[key] === 'number' && Number.isFinite(value[key]))
    .map((key) => [key, value[key]]);
  return entries.length ? Object.fromEntries(entries) : null;
}

export function recordUsage(session, value) {
  const usage = normalizeUsage(value);
  session.last_usage = usage;
  if (!usage) return;
  const total = { ...normalizeUsage(session.usage_total) };
  for (const [key, count] of Object.entries(usage)) total[key] = (total[key] ?? 0) + count;
  session.usage_total = total;
}
