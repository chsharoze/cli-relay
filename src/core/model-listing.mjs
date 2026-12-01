import { discover, discoverText } from './discovery.mjs';

// Model names are extracted one per non-empty line: strip common list markers and an
// optional description column, drop section headers (trailing ":"), and de-duplicate.
// Listing formats are backend-owned, so this is a permissive best-effort parse.
export function parseModelListing(text) {
  const names = [];
  const seen = new Set();
  for (const rawLine of text.split('\n')) {
    let line = rawLine.trim();
    if (!line || line.endsWith(':')) continue;
    line = line.replace(/^[-*•]\s+/, '');
    const token = line.split(/\s+/)[0];
    if (!token || !/[A-Za-z]/.test(token) || seen.has(token)) continue;
    seen.add(token);
    names.push(token);
  }
  return names;
}

async function discoverModelListing(adapter, binary, warn) {
  if (!adapter.listModels) return null;
  const resolved = await binary();
  if (!resolved) return { reason: 'binary not found' };
  const result = await discover(resolved, adapter.listModels(), { warn });
  if (result.text == null) return { reason: result.reason };
  return { ids: (adapter.parseModels ?? parseModelListing)(result.text) };
}

async function discoverEfforts(name, adapter, binary, warn) {
  if (typeof adapter.efforts !== 'function') return null;
  const help = async () => {
    const resolved = await binary();
    return resolved ? discoverText(resolved, ['--help'], { includeStderr: true, warn }) : null;
  };
  try {
    return await adapter.efforts({ help });
  } catch (error) {
    if (warn) console.error(`warning: ${name} effort discovery failed (${error.message})`);
    return null;
  }
}

export async function discoverModelCatalog(name, adapter, binary, {
  warn = true,
  includeEfforts = true,
} = {}) {
  const [listed, effortInfo] = await Promise.all([
    discoverModelListing(adapter, binary, warn),
    // For a backend without a listing command, the effort source can supply the
    // catalog itself, as with the Codex cache.
    includeEfforts || !adapter.listModels ? discoverEfforts(name, adapter, binary, warn) : null,
  ]);
  const perModel = effortInfo?.perModel ?? null;
  const ids = listed ? listed.ids : (perModel && Object.keys(perModel));
  return {
    ids,
    status: ids ? 'listing' : listed ? 'unavailable' : 'pass-through',
    reason: listed && !ids ? listed.reason : null,
    source: effortInfo?.source ?? null,
    efforts: effortInfo?.levels ?? null,
    perModel,
  };
}
