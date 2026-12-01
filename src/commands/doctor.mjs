import { spawn } from 'node:child_process';
import { EXPECTED_BACKENDS } from '../adapter-loader.mjs';
import { agyEffortModel } from '../adapters/agy.mjs';
import { BACKEND_DEFAULTS } from '../config.mjs';
import { loadMap } from '../core/map-store.mjs';
import { eligibleThreads } from '../core/archive-store.mjs';
import { modelFamily, newestSibling } from '../core/model-family.mjs';
import { discoverModelCatalog } from '../core/model-listing.mjs';

const REQUIRED_BACKEND_SET = new Set(EXPECTED_BACKENDS);

export function realWhichCheck(binary) {
  return new Promise((resolve) => {
    const command = process.platform === 'win32' ? 'where' : 'which';
    const child = spawn(command, [binary], { stdio: 'ignore' });
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
  });
}

export async function resolveBinaryName(candidates, isAvailable = realWhichCheck) {
  for (const candidate of candidates) {
    if (await isAvailable(candidate)) return candidate;
  }
  return null;
}

function binaryCandidates(adapter) {
  if (adapter.binaryCandidates) return adapter.binaryCandidates;
  const generated = adapter.fresh('');
  return generated.length > 0 ? [generated[0]] : [];
}

async function defaultModelNotice(adapter, binary, isAvailable) {
  const { name } = adapter;
  const { model, effort } = BACKEND_DEFAULTS[name] ?? {};
  if (model === undefined || !modelFamily(model)) return null;

  // Models uses the adapter name as its fallback, while doctor's binary check
  // uses the executable from fresh() when an adapter has no binaryCandidates.
  let resolvedBinary = adapter.binaryCandidates || binary === name ? binary : null;
  const listingBinary = () => {
    resolvedBinary ??= resolveBinaryName([name], isAvailable);
    return resolvedBinary;
  };
  const { ids } = await discoverModelCatalog(name, adapter, listingBinary, {
    warn: false,
    includeEfforts: false,
  });
  if (!Array.isArray(ids) || ids.length === 0) return null;

  const resolved = name === 'agy' && effort !== undefined
    ? agyEffortModel(model, effort, ids, 'config').model
    : model;
  const resolvedId = resolved.toLowerCase();
  if (!ids.some((id) => id.toLowerCase() === resolvedId)) {
    return `default: ${name} ${model} is not in the backend's catalog (cli-relay models ${name})`;
  }
  const newer = newestSibling(resolved, ids);
  return newer ? `default: ${name} ${model} has a newer sibling ${newer}` : null;
}

export async function cmdDoctor(adapters, isAvailable = realWhichCheck, { checkDefaults = true } = {}) {
  const checks = Object.values(adapters).map((adapter) => ({
    adapter,
    candidates: binaryCandidates(adapter),
    attempted: [],
  }));
  const results = await Promise.allSettled(checks.map(async (check) => {
    const resolved = await resolveBinaryName(check.candidates, async (candidate) => {
      check.attempted.push(candidate);
      return isAvailable(candidate);
    });
    return resolved;
  }));

  let requiredAvailable = 0;
  const notices = [];
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    const check = checks[index];
    const isRequired = REQUIRED_BACKEND_SET.has(check.adapter.name);
    const tried = check.attempted.join(', ') || 'none';
    if (result.status === 'rejected') {
      console.log(
        `${check.adapter.name}: unavailable (check failed; tried: ${tried}; ` +
        `reason: ${result.reason?.message ?? String(result.reason)})`,
      );
      continue;
    }
    const resolved = result.value;
    if (resolved) {
      console.log(
        `${check.adapter.name}: available (found; tried: ${tried}; resolved: ${resolved})`,
      );
      if (isRequired) requiredAvailable += 1;
      if (checkDefaults) notices.push(defaultModelNotice(check.adapter, resolved, isAvailable));
    } else {
      const hint = check.adapter.installHint ? ` — install: ${check.adapter.installHint}` : '';
      console.log(`${check.adapter.name}: unavailable (not found; tried: ${tried})${hint}`);
    }
  }

  // doctor doubles as a machine-setup gate: the caller (main) exits 1 only when NO backend
  // at all is usable — a genuinely broken install with nothing working. A partial install
  // (1-3 of the four built-in backends present) is the documented normal setup (README,
  // Prerequisites: "you don't need all four") and passes the gate. Custom user adapters are
  // reported in the output above but never affect it — they're optional by definition.
  try {
    const count = eligibleThreads(loadMap().sessions).length;
    if (count > 0) console.log(`archive: ${count} eligible thread(s) (cli-relay archive)`);
  } catch {
    // A broken map must not take down the existing backend diagnostic gate.
  }
  for (const notice of await Promise.allSettled(notices)) {
    if (notice.status === 'fulfilled' && notice.value) console.log(notice.value);
  }
  return requiredAvailable > 0;
}
