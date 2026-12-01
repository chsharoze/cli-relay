import { EXPECTED_BACKENDS } from '../adapter-loader.mjs';
import { runListing } from '../core/discovery.mjs';
import { RelayError } from '../core/errors.mjs';
import { discoverModelCatalog, parseModelListing } from '../core/model-listing.mjs';
import { realWhichCheck, resolveBinaryName } from './doctor.mjs';

// The spawn and the listing parser live in core/ so adapters can use them.
// Both are re-exported here because existing callers import them from this module.
export { parseModelListing, runListing };

// Runs a backend's own listing command. Returns a discriminated result so callers can
// format it (cmdModels) or turn it into candidates (pick) without re-implementing binary
// resolution or the spawn. `kind` is one of:
//   'no-listing'  — backend accepts any model name and exposes no listing command
//   'unavailable' — the backend's binary could not be resolved or failed to spawn
//   'listing'     — raw stdout/stderr and exit code from the listing command
export async function listBackendModels(name, adapter, isAvailable = realWhichCheck) {
  if (!adapter.listModels) return { kind: 'no-listing' };
  const binary = await resolveBinaryName(adapter.binaryCandidates ?? [name], isAvailable);
  if (!binary) return { kind: 'unavailable', reason: 'binary not found' };
  const result = await runListing(binary, adapter.listModels());
  if (result.error) return { kind: 'unavailable', reason: result.error.message };
  return { kind: 'listing', out: result.out, err: result.err, code: result.code };
}

function unknownBackend(name, adapters) {
  return new RelayError(
    'BACKEND_NOT_FOUND',
    `unknown backend "${name}" — choose one of: ${Object.keys(adapters).join(', ')}`,
    { exitCode: 2 },
  );
}

// Builds one backend's menu entry from its catalog and effort metadata.
export async function describeBackend(name, adapter, isAvailable = realWhichCheck) {
  let binaryPromise = null;
  const binary = () => {
    binaryPromise ??= resolveBinaryName(adapter.binaryCandidates ?? [name], isAvailable);
    return binaryPromise;
  };
  const { ids, status, reason, source, efforts, perModel } =
    await discoverModelCatalog(name, adapter, binary);
  const modelEntry = (id) => ({
    id,
    efforts: perModel?.[id]?.levels ?? null,
    defaultEffort: perModel?.[id]?.defaultEffort ?? null,
  });
  return { status, reason, source, efforts, models: ids ? ids.map(modelEntry) : null };
}

function formatEfforts(entry) {
  if (entry.efforts) {
    return `efforts: ${entry.efforts.join(', ')}${entry.source ? ` (${entry.source})` : ''}`;
  }
  if (entry.models?.some((model) => model.efforts)) {
    return `efforts: per model${entry.source ? ` (${entry.source})` : ''}`;
  }
  return `efforts: ${entry.source ?? 'unknown — passed through to the backend'}`;
}

function formatBackend(name, entry) {
  const lines = [];
  if (entry.status === 'pass-through') {
    lines.push(
      `${name}: pass-through — any model name accepted by the backend (no listing command)`,
    );
  } else if (entry.status === 'unavailable') {
    lines.push(`${name}: unavailable (${entry.reason})`);
  } else {
    lines.push(`${name}:`);
  }
  lines.push(`  ${formatEfforts(entry)}`);
  for (const model of entry.models ?? []) {
    const details = [];
    if (model.efforts) details.push(`efforts: ${model.efforts.join(', ')}`);
    if (model.defaultEffort) details.push(`default: ${model.defaultEffort}`);
    lines.push(`  ${model.id}${details.length > 0 ? `  (${details.join('; ')})` : ''}`);
  }
  return lines.join('\n');
}

export async function cmdModels(adapters, args = [], isAvailable = realWhichCheck) {
  const list = Array.isArray(args) ? args : [args].filter(Boolean);
  const json = list.includes('--json');
  const positional = list.filter((arg) => arg !== '--json');
  if (positional.length > 1 || positional.some((arg) => arg.startsWith('-'))) {
    throw new RelayError('USAGE', 'usage: cli-relay models [backend] [--json]', { exitCode: 2 });
  }
  const names = positional.length === 1 ? positional : EXPECTED_BACKENDS;
  for (const name of names) {
    if (!adapters[name]) throw unknownBackend(name, adapters);
  }
  const entries = await Promise.all(
    names.map((name) => describeBackend(name, adapters[name], isAvailable)),
  );
  if (json) {
    const menu = {};
    names.forEach((name, index) => { menu[name] = entries[index]; });
    console.log(JSON.stringify(menu, null, 2));
    return;
  }
  names.forEach((name, index) => console.log(formatBackend(name, entries[index])));
}
