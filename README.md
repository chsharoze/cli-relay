# cli-relay — persistent CLI router

Built by [RevOpsDev](https://revopsdev.com).

Resume-by-reference delegation across codex, agy, claude-code (command-code: fresh-only).
Built 2026-08-16/17, inspired by DeepSeek Harness's subagent architecture but deliberately
smaller — see design history below before re-deriving any of this from scratch.

## Built for your agent to drive, not just for you to type

cli-relay is designed to be called *by your own coding agent* as a tool, not only typed by
hand. Every `fresh`/`resume` call returns one structured JSON object on stdout — a native
session id, the model's answer, exit code, timing/signal info — specifically so an agent can
parse the result and decide what to do next without guessing at free-form text. Exit codes are
deliberate and stable (0 success, 1 general error — including `doctor` when no backend at
all is usable, 2 usage error, 3 "ran but produced no usable answer" — see Exit
codes below) so an agent's own control flow can branch on them directly.

In practice that means: point your daily-driver agent (Claude Code, Codex, whatever you're
already using) at this README and ask it to use `cli-relay` to delegate a task to a different
backend, or to resume a thread from three days ago — it has everything it needs in this file
and in `cli-relay doctor`'s output to do that itself, without you hand-holding it through the
CLI's own flags. Nothing about this requires an agent, though — every command works exactly the
same typed directly into a terminal by hand.

## Thread ownership

`--owner <id>` (also `--owner=<id>`) is a valued dispatch flag before
`fresh|resume`, like `--model`. Identity is resolved once: the flag wins, then
`CLI_RELAY_OWNER`, then `CLAUDE_CODE_SESSION_ID`. IDs are non-empty, at most 200
Unicode characters, and contain no control characters. Invalid flags exit 2;
invalid environment values are silently skipped.

Fresh records `owner: { kind, id, cwd, set_iso }` and replaces the previous owner.
Fresh and resume record `last_driver: { kind, id, cwd, at_iso }`. With no identity,
fresh clears owner and both modes clear last_driver. Resume preserves the original
owner. These fields live only in the session map, never in the governance ledger.

## Machine-readable thread listing

`cli-relay list --json [--owner <id|me>] [--status <status>] [--archived]`
prints just `{ "contract": 1, "threads": [...] }`. Each thread has these keys,
with `null` for unknown values:

```
thread, backend, status, confirmed, native_session_id, turn_count, created_iso,
last_run_iso, run_started_iso, last_exit_code, last_signal, last_timed_out,
consecutive_resume_failures, last_model, last_effort, cwd, owner, last_driver,
run, last_usage, usage_total, archived
```

Within contract 1 keys are only ever added. `cwd` is `binding.cwd`; `archived` is
false for live records and true for archived records. Owner filtering matches either
`owner.id` or `last_driver.id`. `me` uses the invocation's environment identity chain
and matches nothing without an identity. Status matches exactly. Filters also apply
to the plain table; plain `list` retains its existing output. JSON lists session
records; approval-only threads remain in the unfiltered plain table.

## Run liveness and cancellation

After spawn the map records `run: { pid, wrapper_pid, started_iso, wrapper_started_iso }`; it is removed
when the run ends, including errors, timeout, cancellation and interrupts.
`list --json` returns `run: null` unless running; a recorded run adds `alive`, a
signal-0 probe of the wrapper at read time, with zombie wrappers treated as dead.

`cli-relay cancel <thread> [--force]` signals a live wrapper with SIGTERM and waits
up to 10 seconds for its bookkeeping. An orphaned backend is stopped with the
existing process-tree cleanup and the record is marked ready with
`last_cancelled_by_wrapper: false` and `last_signal: "SIGTERM"`. A non-running
thread exits 0. Before signalling, `ps -o command= -p <pid>` must identify the
wrapper as a Node cli-relay dispatch for this thread, and its `ps -o lstart=`
must match `wrapper_started_iso` within two seconds. An unverifiable, reused or
zombie wrapper is never signalled; cancellation falls back to its backend.
For the backend, `ps -o lstart=` must match the recorded spawn within two seconds
(ps timestamps have second precision). `--force` overrides only this backend check.
Missing run metadata can be cleared with `--force`, without signalling any process;
invalid PID records remain refused.

POSIX termination snapshots `ps -ax -o pid=,ppid=,pgid=`, walks the backend's
parent chain, and signals each distinct descendant group. Captured groups are
retained through the grace period and SIGKILL escalation, including after the
leader exits. Descendants are unreachable once their parent chain is gone before
the snapshot. The orphan grace period does not hold the session-map lock; the
record is checked again under the lock before changing its status.

A second interrupt kills the tracked tree immediately and gives best-effort map
cleanup a 250 ms lock deadline. On successful cleanup it marks the thread ready
and removes `run`, a change from 1.2.3's stale-running record after forced exit.
If cleanup cannot acquire the lock or read/write the map, the signal exit code
is preserved (130 for SIGINT, 143 for SIGTERM); stale metadata can remain.

## Step progress (opt in)

`--steps` before `fresh|resume`, `CLI_RELAY_STEPS=1`, or `"steps": true` in
config.json enables progress on stderr. It is off by default; stdout stays the
same. The lines are:

```
STEPS dispatch,backend,record
STEP dispatch start
STEP dispatch done <model> <effort>
STEP backend start
STEP backend done
STEP record done
```

Unknown model/effort prints `null`. Refusals emit `STEP dispatch fail <reason>`.
Backend failures emit `STEP backend fail exit <n>`, `STEP backend fail timeout`, or
`STEP backend fail cancelled`. Recording errors emit `STEP record fail <short reason>`.
A dry run emits only the dispatch steps because it spawns no run and records no outcome.

## Usage capture

Adapters may return `{ id, answer, usage }`. `usage` is null or an object of numeric
`input_tokens`, `output_tokens`, `cached_input_tokens`, `cache_write_input_tokens`,
`reasoning_output_tokens`, `total_tokens`, `cost_usd`.
The JSON-result helper accepts an optional third argument, `extractUsage(value)`;
unknown fields and non-finite or non-number values are discarded. No totals are
inferred from token components. Each recorded turn stores `last_usage` and adds
its numeric fields to `usage_total`; null usage clears last_usage and leaves the
total unchanged. Fresh resets the total. Usage is stored even on failed turns
when the adapter provides it. Both fields are available through `list --json`.

Codex usage fields are verified from the captured `turn.completed` line in
`tests/fixtures/codex-turn-completed.jsonl`. Its adapter takes the last such event,
keeps cache-read, cache-write and reasoning counts, and never synthesizes
`total_tokens`. Codex reports running totals for its native session on every turn
(checked on a real fresh then resume), so the adapter sets `usageCumulative: true`:
`usage_total` is the reported value and `last_usage` is the difference from the
previous total. An adapter without that flag is treated as per-turn and summed.
The claude-code, agy and command-code usage fields remain unverified and null.
Custom adapters may supply their own verified usage.

## Archive and restore

`cli-relay archive [--older-than <days>] [--apply]` defaults to 30 days. Without
`--apply` it prints eligible threads, backends, last activity and a count, changing
nothing. Days must be finite non-negative whole days written with digits only.
A record must be non-running, have a usable `created_iso` older than the cutoff,
and have its newest usable creation, last-run or run-start date older than that
cutoff. Missing or invalid creation dates are never eligible. There is no automatic
archiving. Doctor adds an eligible count only when it is positive. This doctor
line is the one stated exception to byte-identical default command output,
apart from the explicitly required help/usage updates.

With `--apply`, a map lock protects the entire move. Whole records, including pins,
are written atomically to `~/.cli-relay/archive.json` (version 1, mode 0600) before
removal from the live map. An interruption between writes leaves a duplicate,
never a lost record. Governance and loop files are untouched. When an archived
name already exists, its older record moves to `<thread>@<its archived_iso>`;
if that alias also exists, an additional `@1`, `@2`, etc. preserves every distinct
copy. Retrying a move with identical contents (ignoring `archived_iso`) keeps the
original archive entry without creating a duplicate alias.

`cli-relay unarchive <thread>` restores the exact stored name, drops `archived_iso`,
and refuses to overwrite a live name. Restore also writes its destination first.
An archived name cannot resume until restored; its error names the unarchive
command. Fresh on that name creates a new live record and leaves the archive alone.
`list --archived` includes both live and archived records (and labels archived rows
in the plain table); owner and status filters apply to both. If an interrupted move
leaves duplicates, both are visible. Resolve a live-name conflict before restoring.

## Installation

Requires Node.js 18.17 or newer.

```sh
npm install --global cli-relay
```

The package has no runtime dependencies. Installation exposes the `cli-relay` command.

## Prerequisites

cli-relay routes between AI coding-agent CLIs — it doesn't include or replace them. Install
whichever of these you actually use (you don't need all four; `cli-relay doctor` after
installing any of them confirms cli-relay can see it):

- **codex** — `npm install -g @openai/codex`, then `codex login`
- **claude-code** — `npm install -g @anthropic-ai/claude-code`, then run `claude` once to
  authenticate
- **agy** (Google's Antigravity CLI) — macOS: `brew install --cask antigravity-cli`; other
  platforms: see [antigravity.google/product/antigravity-cli](https://antigravity.google/product/antigravity-cli)
- **command-code** — `npm install -g command-code`, then `command-code login`

## Usage

```
cli-relay [--dry-run|--print-command] [--tier <1-4|name>] [--model <name>] [--effort <level>] \
  [--mode <name>] [--confirm] <backend> <thread> <fresh|resume> <prompt...>
cli-relay help | --help | -h
cli-relay list
cli-relay doctor
cli-relay models [backend] [--json]
cli-relay pick '<task>'
cli-relay audit verify
cli-relay reset <thread>
cli-relay pin <thread> "<fact>"
cli-relay unpin <thread> <index>
cli-relay pins <thread>
cli-relay loop record <thread> --plan <path> --repo <path> --reviewer <backend> \
  --verdict <APPROVED|REVISE|BLOCKED> --summary "<text>" [--model <model>] \
  [--files <path,path>] [--quiet] [...]
cli-relay loop record <thread> --plan <path> --repo <path> --reviewer <backend> \
  --verdict-file <path> [--model <model>] [--files <path,path>] [--quiet]
cli-relay loop check <thread> [--plan <path>] [--repo <path>] [--quiet]
```

Backends: `codex`, `agy`, `claude-code`, `command-code` (command-code is fresh-only —
its resume showed a reproducible seed-turn bug live, see file header).

Dispatch flags (`--tier`, `--model`, `--effort`, `--mode`, `--confirm`, `--dry-run`, and
`--print-command`) must
appear before, or interspersed among, the three routing arguments `<backend> <thread>
<fresh|resume>`. The mode argument ends flag parsing: every token after `fresh` or
`resume` is literal prompt text, even if it looks like a flag. For example:

```sh
cli-relay --tier=irreversible --confirm agy deploy fresh deploy the approved change
cli-relay agy --tier=irreversible deploy --confirm fresh deploy the approved change
cli-relay agy discuss fresh explain --confirm and --tier=irreversible
```

`--model <name>` (or `--model=<name>`) selects the backend's model for that call. There is
no cli-relay-side model table — the name is passed through verbatim, so a backend that
doesn't recognize it fails the call as it normally would; `cli-relay models` shows each
backend's available names where the backend exposes them (agy and command-code through
their listing commands, codex through its local model cache), and reports "pass-through"
for a backend that accepts any name but can list none (claude-code, and codex without a
cache). When `--model` is omitted the model comes from the backend's config default (see
Configuration below), else each adapter keeps its own default. Because the model is a
routing flag, a prompt containing the literal token `--model` cannot change it.

`--effort <level>` (or `--effort=<level>`) selects the reasoning effort for that call, under
the same rules as `--model`: before the mode argument only, at most once, and with a value.
The level must be lowercase letters (`^[a-z]+$`) or the call is a usage error (exit 2)
before anything spawns. There is no cli-relay-side table of levels either; each adapter
turns the level into its backend's own argument:

| backend | argv | levels known from |
|---|---|---|
| codex | `-c model_reasoning_effort=<level>` (fresh and resume) | codex's local model cache, per model |
| agy | `--effort <level>`, or an effort-suffixed model id (below) | `agy --help` |
| claude-code | `--effort <level>` | `claude --help` |
| command-code | `--effort <level>` | not exposed (model-dependent): always passed through |

Validation at dispatch is deliberately cheap. codex checks the level against the resolved
model's levels in `~/.codex/models_cache.json` (`$CODEX_HOME` when set) and exits 2 naming
the allowed values when it is not listed; a model missing from the cache, or a missing or
unreadable cache, passes the level through. agy and claude-code validate effort themselves
and fail loudly, so cli-relay never runs their help at dispatch. Without `--effort` (and
without a configured effort) no effort argument is passed and every backend's argv is
exactly what it was before the flag existed.

**agy and effort-suffixed model ids.** agy model ids carry an effort suffix
(`gemini-3.8-flash-medium`, `gemini-4-argon-low`, `claude-sonnet-5-5-high`) and agy also
accepts `--effort`, but it rejects a suffixed id combined with a different `--effort`. So
cli-relay never sends a suffixed id together with `--effort`. When an effort is given for
agy, it looks at the model the call would use, including the built-in default:
- an id whose suffix already equals the requested level is kept as is, with no `--effort`
  and no listing spawn;
- otherwise a suffixed id (`-low`, `-medium`, `-high`, `-xhigh`, `-max`) triggers a live
  `agy models` listing, and if the same id with the suffix swapped for the requested level is
  listed, that id is used with no `--effort` (`gemini-3.8-flash-medium` with `--effort high`
  becomes `gemini-3.8-flash-high`, on fresh and resume alike);
- if the swapped id is not listed, an `--effort` flag is a usage error (exit 2, before
  anything is dispatched) naming the levels that model family does list; an effort from the
  `backends` config is dropped with one `warning:` line and the id is kept, the same
  source-aware handling as codex;
- if the listing is unavailable (error or timeout), the suffix is swapped without checking,
  with one `warning:` line in addition to the discovery warning;
- an id without an effort suffix just gets `--effort <level>`.

The rule lives in one exported function, `agyEffortModel` in `src/adapters/agy.mjs`.

**Discovery.** Every discovery spawn (the agy listing above, and the listings and help reads
in `cli-relay models`) runs with the same scrubbed environment as the listing commands and
a 15 s timeout. A timeout or error produces one `warning:` line and an unknown value; it
never fails the command.

`cli-relay models [backend] [--json]` is the live capability menu. For each backend (run
concurrently) it reports its status (`listing`, `pass-through` or `unavailable`), the effort
levels it accepts and where they came from, and for each model its levels and default effort
where known — all discovered from the backend at run time, never from a table in cli-relay.
codex's models and per-model levels come from its model cache (codex has no listing
command); agy's and claude-code's levels come from the `--effort` line of their `--help`
text; command-code's are reported as model-dependent and its help is not parsed. `--json`
prints exactly this shape:

```json
{ "<backend>": { "status": "listing" | "pass-through" | "unavailable", "reason": "string or null", "source": "string or null", "efforts": ["..."], "models": [ { "id": "...", "efforts": ["..."], "defaultEffort": "..." } ] } }
```

with `efforts`/`defaultEffort` null where unknown and `models` null for pass-through.

`cli-relay help` (also `--help` or `-h` as the only argument) prints to stdout: the usage
lines, one line per dispatch flag, the model and effort a call with no `--model`/`--effort`
would use on each backend and where each comes from (env, config, or built-in), the effective
stdout limit per backend, and this
guide for choosing an effort. It spawns no backend; `cli-relay models` is the live menu.

```
Choosing an effort (--effort <level>). A starting point, not a rule.
  low     lookups, mechanical edits of any size, answering from text you pass in
  medium  reviews of a known diff, builds against a clear spec that you will review
  high    debugging without a known cause, concurrency, architecture, any change
          whose correctness you cannot check by reading the output, and builds
          nobody will review before they ship
  xhigh+  only after a high run came back shallow or wrong
Higher levels cost time (and money on metered backends); defaults differ per
backend, see the table above. A precise prompt at low beats a vague one at max.
Levels vary by backend and model (`cli-relay models`); if a backend rejects a
level, retry without --effort.
```

("The table above" is the per-backend defaults table `cli-relay help` prints just before it.)

The first two examples above declare and confirm tier 4. The third remains at the default
tier 1 and passes `explain --confirm and --tier=irreversible` to the backend unchanged. In
particular, prompt text cannot supply confirmation, override a declared tier, select a
model, or activate a preview.

`cli-relay doctor` checks that each backend's binary is actually resolvable on PATH —
useful after a fresh machine setup or when a backend call fails and you're not sure whether
it's cli-relay or the backend itself. It exits 1 only when *no* backend at all is usable
(zero of the built-in codex/agy/claude-code/command-code binaries resolve) — a genuinely
broken install with nothing working. A partial install (1-3 of the four present) is the
documented normal setup (see Prerequisites: "you don't need all four") and exits 0, so the
gate catches "nothing works here" without punishing "not everything installed". Custom user
adapters are reported in its output but don't affect the exit code (they're optional by
definition). `--dry-run` /
`--print-command` prints the exact argv
that would be spawned (prompt fully assembled, pins injected, model and effort resolved)
without dispatching anything or touching the session map at all. It runs the same discovery
as a real call so the printed argv is the real one, which means a dry run may run a backend's
listing or help command (today only `agy models`, for the agy effort rule) — never a
dispatch — and still writes no state. It enforces the same refusals a real run would (e.g. won't
preview a `resume` on an unconfirmed thread, won't preview against a thread with a run
already in flight), so what it shows is genuinely what would happen, not a best-effort guess.

### Default model check

Doctor checks models set in `config.json` for available backends with a model catalog.
The Codex catalog comes from the CLI's local model cache and is as fresh as the last time
the Codex CLI refreshed it. Doctor skips aliases and prints at most one line per backend.

```text
default: <backend> <model> is not in the backend's catalog (cli-relay models <backend>)
default: <backend> <model> has a newer sibling <newer-id>
```

The configured default must match the ID printed by `cli-relay models`, including any
provider prefix, with capitalization ignored.
Sibling IDs differ only in their version, and the check skips size-style tokens such as
`20b` when identifying that version. Hyphenated versions such as `5-5` are skipped.
Run `cli-relay doctor --no-default-check` to skip the check. Doctor's exit code still
depends on backend availability.

`cli-relay pick '<task description>'` is an **advisory** model recommendation. It builds
candidates from the same live listings `cli-relay models` uses (agy and command-code; a
backend with no listing command is skipped), caps the total at 12, then asks the Jev model
(`command-code -m typesafe/jev`, non-interactive, stdin from `/dev/null`) how well each
candidate fits the task. Each answer is a probability `p` that the candidate is a good fit;
the table is ranked by `p` and each row gets a verdict from `confidence = max(p, 1-p)`:
`recommended` when `p >= 0.9`, `not recommended` when `p <= 0.1`, otherwise
`uncertain, re-evaluate`. A failing or unparseable candidate is reported and skipped; the
command exits 1 only when no candidate got an answer. It never applies anything — no config,
session, default, or ledger change is ever made (the last line always says
`advisory only, nothing was applied`), and the task text is passed as a spawn argument, never
through a shell.

Dispatches default to tier 1 (`read-only`). `--tier` also accepts `local` (2),
`reversible-remote` (3), and `irreversible` (4), using either `--tier <value>` or
`--tier=<value>`. Tiers 3 and 4 require `--confirm`; otherwise cli-relay refuses before
spawning the backend. `--dry-run` enforces the same gate but remains a state-free preview.

Every real dispatch attempt is recorded in a SHA-256 hash-chained JSON Lines ledger. An
attempt that passes the tier gate also records the `model` and `effort` it used (null when
none); the session entry keeps the same values as `last_model` and `last_effort`. Older
entries without these fields still verify. Run
`cli-relay audit verify` to check it on demand; the command exits 0 for an intact chain and
1 with the exact first broken entry for a corrupt chain. Verification is deliberately never
performed while appending, so old corruption cannot block a new backend call or the diagnostic
command itself.

Not named `route` — that collides with the pre-existing BSD `/sbin/route` network tool,
found the hard way (see Known gaps history below).

Ctrl-C mid-run terminates the child cleanly and exits 130 — safe to interrupt, the map never
gets left in a stuck `status: "running"` state from a live interrupt (only from a hard crash,
which self-heals via the lock's own staleness check on the next call).

## Design

Never replays transcripts. Stores only `{backend, native_session_id, confirmed, status,
consecutive_resume_failures, ...}` per named thread in `~/.cli-relay/sessions.json`, and asks
each backend to resume *itself* via its own native flag (`codex exec resume`, `agy
--conversation`, `claude -r`). All four backends' id/answer extraction is via real
structured JSON (`--json` / `--output-format json`), live-verified against each real CLI —
no regex stdout-scraping.

Full rationale, the "persistence-by-reference not persistence-by-replay" framing, and why
Harness's own subagent adapters are one-shot by deliberate design (not oversight) — three
independent deep-dives (Codex, GLM-5.2 via Command Code, a design critique from Fable)
converged on this shape. Session content isn't preserved past this repo; the key
conclusions are captured in this file's own comments and the header.

### Configuration and adapters

Runtime settings come from built-in defaults merged with optional overrides in
`~/.cli-relay/config.json`. Keys may use the exported uppercase names or camelCase, for
example `SPAWN_TIMEOUT_MS` or `spawnTimeoutMs`. Available settings are defined in
`src/config.mjs`; derived values such as the lock path and stale-lock window always follow
their configured base values. The session map and governance ledger paths are independently
configurable as `MAP_PATH` and `LEDGER_PATH`.

An optional `backends` object sets each backend's default model and effort, so you can pick
your own defaults without editing an adapter:

```json
{ "backends": { "codex": { "model": "gpt-6.1-sol", "effort": "low" }, "command-code": { "model": "deepseek/deepseek-v4.1-flash" } } }
```

Each entry maps a backend name to `{ "model"?: non-empty string, "effort"?: ^[a-z]+$ }`.
Resolution, highest first — model: `--model`, then the adapter's model environment variable
when set and non-empty (command-code: `CLI_RELAY_COMMAND_CODE_MODEL`), then
`backends.<name>.model`, then the adapter's built-in default; effort: `--effort`, then
`backends.<name>.effort`, then none (no effort argument). A configured codex effort that the
model cache rules out is dropped with a warning rather than failing the call. Unknown backend
names, unknown keys and malformed values are reported once each as `warning:` lines (by
dispatch and `cli-relay help`) and ignored; one bad entry never fails a command. With no
`backends` key nothing changes. `cli-relay help` shows the effective defaults.

**Stdout limit.** A call's backend stdout is buffered for parsing up to 64 MiB by default.
Past the limit the output is still drained and only its tail is kept, and the call is refused
rather than parsed from truncated text. On `fresh` this exits 1: the session is not confirmed
and its status returns to `ready`. On `resume` the stored session id is left unchanged and the
failure counts as a failed resume (the counter rises, and the thread is un-confirmed only once
it reaches the consecutive-failure threshold). The exit code is 3 when the backend itself
exited 0, otherwise the backend's own exit code (1 if it has none). Either way a diagnostic
naming the limit goes to stderr. Raise or lower it, highest first: `--max-stdout-mb <n>` (whole
MiB, 1 to 256, before `<fresh|resume>`), then the `CLI_RELAY_MAX_STDOUT_MB` environment
variable, then `maxStdoutMb` under `backends.<name>`, then `maxStdoutMb` at the top of
`config.json`, then the default. An empty or whitespace-only environment value and a `null`
config value count as unset. Any other value outside 1..256 or not a whole number is a usage
error (exit 2) from whichever source supplied it; it is never skipped for a lower one. The cap
is 256 MiB because output is held as one string. The limit does not bound peak memory: the
output is held in memory and decoding and copying can use several times the stdout size, so a
higher limit costs correspondingly more. If appending output fails for any reason, the call is
treated exactly like a limit breach. `cli-relay help` shows the effective limit per backend.

Ledger writers share a lock derived from the ledger's canonical path, independently
of their session-map paths. Symlink aliases are supported; hard-linked ledger files
are rejected with a scoped warning because they have no unique canonical pathname.
The ledger lock does not reclaim a live writer solely by age, so a paused writer
cannot later append a stale link. A waiter still times out with a warning; backend
dispatch and read-only verification remain available. Session-map lock defaults are
unchanged.

Append recovery reads at most 1 MiB from the ledger tail. A missing delimiter beyond
that window produces a warned discontinuity instead of an unbounded read. Newly
written JSON records are limited to 1,048,574 UTF-8 bytes (excluding the newline), so
every supported record fits the recovery window. Oversized records warn and are not
written; they never fail the backend dispatch. An existing oversized tail is not
silently repaired or certified. There is still no retention cap on the ledger itself.

Ordinary dispatch ledger appends are deliberately **non-strict**: an unreadable or
oversized tail does not block the append — it continues with a discontinuity that
`cli-relay audit verify` (`verifyLedger`) reports, so a damaged ledger can never wedge a
backend call. Approval recording is the one strict writer: it fails closed on an
unreadable or oversized tail rather than anchoring an approval onto an unknown
predecessor. The hash chain detects edits to any entry and a break in the middle of the
chain, but a fully rewritten chain that recomputes a self-consistent `previous_hash`/`hash`
sequence from genesis is not detected by the chain alone — that requires an external
anchor (a published checkpoint or signature) the ledger does not currently keep.

The tier gate has an isolated optional config at
`~/.cli-relay/governance/tier-gate.json`. The supported override is a version-1 object with
`confirmationRequiredTiers` set to `[3, 4]`. A missing file uses the built-in policy silently.
A malformed file emits a scoped warning and falls back to that same safe policy; it does not
affect housekeeping, adapters, ledger verification, or other future governance modules.

Built-in adapters live in `src/adapters/` and are discovered at runtime. Additional `.mjs`,
`.js`, or `.cjs` adapters can be placed in `~/.cli-relay/adapters/`; an adapter with the same
`name` as a built-in replaces it. Note that `.js` files load as CommonJS unless a
`~/.cli-relay/package.json` sets `"type": "module"` — write ESM adapters as `.mjs` (an
ESM-syntax `.js` file fails to load and is skipped with a warning). Each adapter provides
`fresh(prompt, model, mode, effort)`, optional `resume(id, prompt, model, mode, effort)`,
`env`, `parse`, optional `checkCompaction`, and optional `binaryCandidates` (an ordered list of
binary names `doctor` tries — most adapters only need one, but a backend that ships under
more than one binary name can list several). Optional menu and effort hooks: `listModels`
and `parseModels` (listing command and its parser), `efforts()` (levels for
`cli-relay models`), `prepareEffort()` (dispatch-time effort check or rewrite),
`defaultModel` (display and recording only), `modelEffort` (the effort a model id embeds,
for display) and `modelEnvVar`. `effort` is undefined unless a
flag or config sets it, and must then produce no argument. Housekeeping commands are dispatched before
adapter discovery, so they remain available if an adapter cannot be loaded. A malformed
adapter file no longer takes down the whole load either way: a broken file matching one of
the four required backend names (`codex`/`agy`/`claude-code`/`command-code`) is recorded and
reported by the startup completeness assertion (see below); a broken file under any other,
custom name is skipped with a `warning:` line to stderr, since it was never required in the
first place.

### Architecture

`cli-relay.mjs` itself is orchestration only (arg parsing, process spawn/lifecycle, signal
handling, the two critical sections that read-modify-write the session map). Everything else
lives under `src/`:

- `src/config.mjs` — settings (see above).
- `src/core/lock.mjs` — the POSIX `mkdir`-based lock. Load-bearing and deliberately
  conservative; see the Review history entry below before touching it — it took four rounds
  of adversarial review to get the reclaim logic actually race-free.
- `src/core/map-store.mjs` — atomic read/write of `~/.cli-relay/sessions.json`.
- `src/core/pins.mjs`, `src/core/thread-lookup.mjs` — pinned-facts validation/injection, and
  the "did you mean?" suggestion helper used by every command that looks up a thread by name
  (case-insensitive substring match, either direction, up to 3 candidates — not a fuzzy-
  distance algorithm, and it only fires when the thread doesn't exist at all, never when it
  exists but is merely unconfirmed).
- `src/core/discovery.mjs`, `src/core/effort.mjs`, `src/core/model-listing.mjs`,
  `src/core/dispatch-settings.mjs` — bounded discovery spawns, the `--effort` help-text
  parser, the shared listing parser, and model/effort resolution (flag, env, config) for a
  dispatch.
- `src/core/errors.mjs` — `RelayError`, a minimal typed error (`code`, `exitCode`, `cause`)
  used at the hot-path throw sites, handled once in `main().catch()`. Preserves the exact
  original exit codes and message text for every pre-existing error path — including the
  asymmetry where a usage error (exit 2) prints with no `cli-relay error:` prefix while
  everything else (exit 1) does; that split existed before `RelayError` did and is
  intentional, not something to "fix" into consistency.
- `src/commands/` — `list`/`reset`/`pin`/`unpin`/`pins`/`doctor`/`audit`/`models`/`help`/
  `pick`/`loop`, one file each.
- `src/governance/ledger.mjs` — best-effort append-only dispatch ledger plus explicit,
  read-time integrity verification. There is no automatic retention cap; verification already
  recognizes explicit checkpoint records as valid new anchors so a future retention policy
  cannot silently slice away chain history.
- `src/governance/tier-gate.mjs` — independently loaded escalation-tier policy.
- `src/governance/approval.mjs` — `cli-relay loop`'s plan-bound review approval: verdict
  schema validation, repo-tree fingerprinting, and approval record/recheck. See
  "cli-relay loop" above.
- `src/adapter-loader.mjs` — discovery, validation, and the `assertAdapterRegistry`
  completeness check described above.
- `src/adapters/` — one file per backend.

Six of these pieces (the registry completeness assertion, `doctor`, the `RelayError` model,
`--dry-run`, did-you-mean, and an audit of thread-identity ambiguity that concluded no change
was needed) were adapted from patterns found in a much larger sibling project,
[cli-continues](https://github.com/yigitkonur/cli-continues) — full brief in
`docs/cli-continues-cherrypick-brief.md`. cli-relay deliberately did not adopt that project's
actual approach (parsing and replaying each backend's transcript format) — see Design above
for why.

## Testing

`tests/smoke.sh` — real end-to-end regression check against real backends (not mocks).
Backs up and restores your actual `~/.cli-relay/sessions.json` around the run, safe to run any
time. Covers: list/reset, fresh→resume context retention (agy), the circuit breaker's actual
3-strikes trip (live-fired against codex with a bad id, not just traced), SIGINT mid-run
cleanup, and SIGINT while genuinely pre-spawn (lock held elsewhere — must abort immediately
without spawning). 67/67 passing as of the last run. Since the 2026-09-02 GLM-5.3 fixes the
tail sections also cover, hermetically (a fake `agy` shimmed onto PATH, direct lock-module
harnesses, and PATH-stubbed binaries — no live backend needed): the reset-then-recreate
refusal, the cancelled-resume circuit-breaker behavior, lock release ownership /
exclusive holder write / pid reuse / stale reclaim, and `doctor`'s exit-code gate. Since the
2026-09-07 gpt-6-astra fixes, further hermetic sections cover: atomic lock-holder publication
under concurrency, stdout draining before exit on large responses, streaming UTF-8 decoding
across split chunks, and bounded stdout/stderr collection under heavy chatter. Does not
exercise `claude-code` (each call uses real Claude usage) or `command-code` resume (disabled);
`--dry-run` is still verified manually against the real backends whenever it changes (see
the 2026-09-01 Review history entries below for what that's caught), not by an automated
case in this file yet.

`tests/process-tree.mjs` checks platform-specific termination with mocked process
and subprocess calls, including exact POSIX signal arguments, Windows
`taskkill /T /F /PID <pid>` arguments, and visible failure warnings. The smoke suite
also executes the real POSIX timeout, interrupt, and descendant-cleanup cases.
Windows process-tree termination still requires a separate live Windows check;
the mocked branch tests do not substitute for that platform validation.

`tests/stdout-limit.mjs` covers the stdout limit hermetically (a fake backend binary, temporary
HOME): the 64 MiB default, the flag, environment variable and config sources, their precedence,
output just under and over a limit, byte-based counting across multibyte characters, overflow
on `resume`, forced append failures, and invalid, empty and `null` values.

`tests/effort.mjs` covers `--effort`, the agy rule, the discovery timeout, `cli-relay models`,
`cli-relay help`, the `backends` config defaults and model/effort recording, hermetically
(fake backend binaries, temporary HOME). It compares every adapter's flag-free argv against
`tests/fixtures/argv-snapshot.json`, generated from `main` before effort support existed by
`tests/fixtures/gen-argv-snapshot.mjs`. The smoke suite runs it as one section. Live backends
are not exercised: the help-text and model-cache shapes are taken from observed output.

```
bash tests/smoke.sh
node tests/effort.mjs
node tests/stdout-limit.mjs
```

## Review history

Built, then put through three Fable review passes plus a production-hardening pass:
- Pass 1: stale-lock-wedges-forever on crash, untracked SIGKILL timer, silent resume-failure
  looked like success (no fail-loud exit code), fresh-on-confirmed-thread silent clobber,
  concurrent-same-thread race, inconsistent JSON parse robustness across adapters.
- Pass 2 (post-fix verification): caught a regression in the pass-1 fix itself — the unified
  JSON parser stopped at the first *syntactically valid* JSON line rather than the first line
  with the actual expected fields, a new silent-wrong-answer path. Fixed.
- Pass 3: implemented `cli-relay list` / `cli-relay reset`, plus the 3-consecutive-failures
  circuit breaker (see Design). Verified end to end except the exact 3-strikes trip at the time (agy
  hung on a garbage id instead of failing fast — verified by code trace instead).
- Production-hardening pass: added SIGINT/SIGTERM handling (previously a Ctrl-C mid-run
  orphaned the child and left the map stuck), found and fixed two early-exit branches that
  bypassed the interrupt exit code in favor of their own failure code. Live-fired the circuit
  breaker's actual trip point against codex (fails fast on a bad id, unlike agy) instead of
  relying on the trace. Wrote `tests/smoke.sh`. Fixed a naming collision (`route` vs
  `/sbin/route`) and moved the repo out of `~/bin` (executables only) into
  `~/Projects/cli-relay` with a clean symlink.
- Final Fable pass on the signal-handling code itself: caught a real race — the "no active
  child" branch of the signal handler couldn't distinguish "nothing spawned yet" from "child
  just exited, main() is still committing the outcome," and force-exiting in the latter case
  could silently drop a just-earned successful result (e.g. a fresh run's `confirmed: true`
  never gets persisted). Fixed with a `childHasFinished` flag paired atomically with the
  existing `activeChildPgid` tracking, splitting the old two-way branch into three. Also
  threaded a signal-aware exit code (`128 + signal number`, SIGINT vs SIGTERM distinguishable)
  through all three of `main()`'s exit points, and fixed `runChild`'s error handler to fold
  `userInterrupted` into `cancelled` like its exit handler already did. One documented,
  accepted asymmetry remains: `reset`'s own critical section isn't covered by this tracking
  (low risk — `saveMap` is atomic regardless, see the comment at `cmdReset`).

**Modularization (2026-08-31).** The single 968-line `cli-relay.mjs` was split into
`src/{config,core,commands,adapters}/` (see Architecture above). Rather than pick one
implementation on trust, three independent models built the same refactor from the same
brief in isolated branches: Codex (gpt-5.6-sol), Command Code on `minimax-m3-free`, and
Command Code on GLM-5.2. All three independently found and fixed the same 4 real bugs in an
earlier attempt (a compaction-detection substring check that lost its JSON-quote delimiters
and risked false positives; a `LOCK_STALE_MS` that wasn't actually derived from
`SPAWN_TIMEOUT_MS`, so overriding one silently desynced the other; adapter loading that ran
before housekeeping-command dispatch, so one broken adapter could block `list`/`reset`/`pin`;
and hardcoded `~/.cli-relay/sessions.json` strings in user-facing messages despite the path being
configurable) — strong convergent signal those were genuine, not nitpicks. All three passed
the live smoke suite 32/32. Codex's was merged for being the leanest (395-line `cli-relay.mjs`,
946 lines total vs. the other two's 1,219/1,336) with materially identical behavior; the
other two are preserved on their own branches for the record, not deleted.

**Lock hardening (2026-08-31), same day.** A GLM-5.2 second-opinion audit of the merged
result found two real race conditions: a concurrent `reset` mid-run could crash critical
section 2 and silently drop a just-confirmed session id (fixed: CS2 now detects a
mid-run-deleted thread and warns instead of resurrecting it or crashing), and the lock could
wedge permanently if its holder died in the exact window between `mkdir` and writing
`holder.json` (fixed: the lock's own directory age, not any single waiter's elapsed wait
time, decides reclaim eligibility). The fix for the second bug took **four rounds** of
adversarial codex review before it actually closed — each earlier attempt introduced a
narrower TOCTOU race in the reclaim logic itself (using a waiter's own deadline instead of
the lock generation's actual age; a path-based `rmSync` that wasn't atomic against a
concurrent reclaimer). The final design: atomic `renameSync`-based reclaim, re-verified by
content after the rename, restoring what it captured if it turns out not to be the same dead
instance originally judged. Two narrower, more theoretical races remain deliberately
unfixed — both require a process crash *and* multiple genuinely concurrent invocations
racing inside a multi-microsecond filesystem operation; closing them fully would mean
replacing the whole hand-rolled `mkdir`/`rename` scheme with real OS-level advisory locking
(`flock`/`fcntl`), judged disproportionate for a single-user tool. Documented, not hidden, in
`src/core/lock.mjs`'s own comments.

**cli-continues cherry-pick + hardening (2026-09-01).** A much larger sibling project,
[cli-continues](https://github.com/yigitkonur/cli-continues) (41k lines, resumes sessions
across 16 tools by parsing and replaying each one's transcript format), was deep-dive
audited by two independent models for patterns worth adapting — not its actual
transcript-replay approach, which cli-relay deliberately avoids. Both converged on the same
six items (see Architecture above); prior art research (agy, cross-checked via independent
web search) found no existing tool combining native resume-by-id, a dynamic per-backend
adapter registry, and zero-dependency `mkdir` locking the way cli-relay does — the closest
relative solves the same problem by transcript replay instead. Codex and GLM-5.2 each
implemented all six from the same brief in isolated branches; GLM's had three real gaps
codex's didn't (a one-directional did-you-mean substring match that missed typos in one
direction; a `--dry-run` that fabricated a misleading preview instead of refusing on an
unconfirmed thread the way a real run would; `doctor`'s binary checks using `spawnSync`
inside an `async` wrapper, silently serializing what was supposed to be concurrent via
`Promise.allSettled`) — codex's branch was carried forward. A **fresh** GLM-5.2 session (no
context on how the branch was built) then adversarially audited it: found the same
`--dry-run`-bypasses-a-real-refusal class of bug in a different spot (skipped the
"run-already-in-flight" check, not just the confirmation check) and a broken *custom*-named
external adapter crashing the entire load — including `doctor`, the one command meant to
diagnose exactly that. Both fixed and verified live. The audit's one headline finding (a
claimed exit-code regression in the new `RelayError` paths) was checked directly against
`main`'s actual pre-refactor source and found to be a false positive — the audit had
correctly flagged its own uncertainty (its sandbox blocked `git` access) rather than
asserting it, which is why it was checked rather than trusted or dismissed outright. Full
brief in `docs/cli-continues-cherrypick-brief.md`.

**GLM-5.3 adversarial audit fixes (2026-09-02).** A fresh GLM-5.3 session audited the
merged result against `main` at 1.0.2 (full brief in `docs/glm53-fix-brief.md`); every
finding was re-verified against the actual source before fixing, in this project's
usual audit → fix → adversarial re-check rhythm. Three must-fix races: (1)
`reset`-then-recreate mid-run corrupted the session map — if thread A was mid-run and
someone ran `cli-relay reset t` then a quick recreate that completed first, A's critical
section 2 would find the *replacement* session and unconditionally overwrite its
`native_session_id`, cross-wiring a codex id onto an agy-backend thread (or vice versa),
or silently discarding the newer id for an older one — CS2 and the fresh-failure branch
now verify the map entry is still the *same session instance* CS1 snapshotted (backend +
pre-run native id + CS1's run-start timestamp) and warn-and-refuse on mismatch, the same
pattern the thread-deleted race already used; (2) lock release never verified the
releaser still owned the lock — a holder suspended past `LOCK_STALE_MS` (laptop sleep,
VM pause) could wake and `rm` its *successor's* lock directory, admitting a third
entrant — release now mirrors `reclaim()`'s rename-verify-restore pattern; (3) the
`mkdir` → `holder.json` write gap wasn't safely closed — a suspension longer than
`LOCK_TIMEOUT_MS` between the two calls let the original holder's plain write clobber
the successor's `holder.json`, producing two holders — the write is now an exclusive
(`'wx'`) create whose EEXIST falls back to the waiter path, with the mkdir-EEXIST and
write-EEXIST error paths split. Lower severity: a Ctrl-C'd (or timeout-killed) resume no
longer counts toward the 3-strikes circuit breaker — a cancelled run is neither success
nor failure, so the counter is left untouched (three interrupted resumes on a healthy
thread previously auto-unconfirmed it); a stale holder record bearing the *next
invocation's own reused pid* is now reclaimed instead of being waited on until the lock
times out (pid reuse by an unrelated process still self-heals via the timestamp path);
`tests/smoke.sh`'s `rm -f` on the lock directory — a silent no-op on directories — is
now `rm -rf`; `doctor` exits 1 only when no backend at all is usable (a partial install —
the README-documented normal setup — still exits 0) so it works as a CI gate; and pin
text containing the literal `[END PINNED FACTS]` or a carriage return is rejected, so a
pin can no longer forge the pinned-block boundary.
At the time, the `--dry-run` token-stripping limitation was deliberately left as-is
because fixing it changes flag-position CLI parsing behavior. The governance confirmation
bypass later made that contract change necessary: dispatch flags now stop at the mode
argument, as documented under Usage. Other decisions retained from this review: `.js`
user adapters still load, now
explicitly documented as CommonJS unless a `~/.cli-relay/package.json` says otherwise
(chosen over dropping `.js` support — less disruptive for existing working CommonJS
adapters); and the Windows process-group-kill gap is now a documented known gap rather
than a guess-fix. The smoke suite grew hermetic fake-backend, lock-module, and doctor
harness sections alongside the live-backend cases.

**gpt-6-astra live-execution review fixes (2026-09-07), on `dev`.** A fresh `codex exec -m
gpt-6-astra` session live-executed the real code (crafted args/env/PATH, real concurrent
subprocesses, real temp `HOME`s) rather than reading it statically, specifically hunting for
what the GLM-5.3 round and existing tests didn't already cover. Ten findings came back, ranked;
the top six were fixed and verified in this pass, the remaining four (lower severity — proto-key
pin collisions, `which`-dependent `doctor` false negatives, stderr-only diagnostics discarded on
resume, uncaught startup stacks on a broken config) are deliberately left for a separate round.
Two High-severity bugs, both genuinely new: (1) the lock's exclusive `holder.json` write
published an *empty* file before its content landed, so a waiter could reclaim that
still-empty-but-not-yet-written file and enter the critical section alongside the original
holder — live-reproduced as real, silent write loss (40 concurrent `pin` calls all exit 0, only
39 persist) — fixed by staging the holder's full content in a temp file and hard-linking it into
place, so the file is never visible half-written; (2) `console.log()` queues output and
`process.exit()` can terminate before it drains, silently truncating large successful JSON
responses (confirmed at exactly 65,536 bytes on a 10M-character answer) — fixed by replacing
every `process.exit()` with `process.exitCode` so Node drains stdout/stderr naturally before the
process actually exits. Four Medium fixes alongside: a descendant process in its own group that
ignores SIGTERM could outlive the wrapper past the configured grace period (tightened the
escalation lifecycle to keep tracking the group past the immediate child's own exit); multi-byte
UTF-8 characters split across `Buffer` chunks were corrupted because each chunk was decoded
independently (switched to `node:string_decoder`'s `StringDecoder`, which is designed for
exactly this); stdout/stderr accumulation had no upper bound, risking heap exhaustion under
heavy backend chatter (capped collection with a bounded retained tail, not just bounded display);
and a malformed native session id (an embedded null byte, or a non-string value) could be
persisted as `status: "running"` and then strand the thread until the staleness window elapsed,
because nothing validated the id at the point it was first accepted from a backend's output
(now rejected there, before it's saved). Eleven new regression tests added to
`tests/smoke.sh` (hermetic, fake-backend-on-PATH pattern already established) — full suite
67/67 green, independently re-run after applying. Landed on `dev` only, `main`/the published
npm package untouched pending a deliberate promote-and-publish decision.

## Cherry-picked hardening from paperclip (2026-10-03)

A comparison against paperclip (a much larger multi-tenant agent-management platform with a
more rigorous resume-by-reference implementation) surfaced one real gap: cli-relay resumed any
confirmed `native_session_id` with no check that the invocation's context still matched the one
the session was created in. Ported the idea, not the implementation — paperclip's
company/agent/issue/workspace/tool-schema equality check and SHA-256 tool-contract fingerprint
don't map onto a CLI router that owns no tool schema and is single-tenant by design. What
actually transferred:

- Each session now records a `binding: { cwd }` at fresh-creation (`cli-relay.mjs`, the `fresh`
  branch of critical section 1). `resumeBindingMismatch()` (`src/core/map-store.mjs`) compares
  it against the current invocation's `realpath`'d cwd before a resume is allowed to proceed,
  called from `sessionForInvocation`'s resume branch — the single function both `--dry-run` and
  the real dispatch go through, so both paths refuse the same mismatched resume.
- Backend is deliberately not re-checked in the new function — `THREAD_OWNERSHIP_MISMATCH`
  already guarantees it earlier in the same function, so re-checking it would be dead logic.
- Model was deliberately left out of the binding entirely, not just unchecked: codex rotates
  models across turns by design, agy hardcodes one, command-code's resume is disabled — there's
  no consistent per-backend pinning behavior to compare against, so a model mismatch check would
  be noise, not signal.
- Paperclip's tool-contract SHA-256 fingerprint does not transfer at all — it exists because
  paperclip injects a fixed, versioned set of MCP tool definitions into a provider; cli-relay
  shells out to CLIs and owns no such schema to hash. Confirmed by reading paperclip's real
  source rather than assumed from its docs.
- A session with no `binding` field (anything created before this change) is grandfathered —
  `resumeBindingMismatch` returns no mismatch rather than refusing resume, so upgrading
  cli-relay doesn't break every thread that already existed. Verified live: a pre-existing
  no-binding session resumes cleanly from any directory; a post-upgrade session refuses to
  resume from a directory other than the one it was created in, with a clear
  `RESUME_BINDING_MISMATCH` error naming which field mismatched.

Two further paperclip ideas were deliberately not ported, to keep this a pointed fix rather than
scope creep: its bootstrap-admission invariant (a session id may only rotate before it has a
live process) is already enforced by cli-relay's own `isSameSessionInstance`/reset-recreate
guards, just under different names; its delta-only continuation (send only the new turn on
resume, not full replay) is already how every adapter's `resume()` works here — cli-relay never
replayed transcripts to begin with, per its own design section above.

## Field notes from real use

First real-world use (2026-08-17, an audit task run across all three model lanes in
parallel) surfaced two things design review and smoke tests couldn't have caught, plus
confirmed the core value prop actually landed:

**Worked as designed:** resumed a thread twice — once for a full re-audit, once for a
fix — without restating the brief; codex picked up full context both times, including
correctly remembering it was mid-audit after an unrelated manual `&`/`wait` mistake had
SIGTERM'd the first run at 120s. That SIGTERM'd run still left a `confirmed: true` thread
with its `native_session_id` intact — resumable, not lost — exactly the point of storing
native ids rather than transcripts. `cli-relay list` and the raw map gave enough visibility
(`last_signal: SIGTERM`, `cancelled_by_wrapper: true`) to diagnose exactly what had happened
without guessing. Running three model lanes in parallel (Command Code/GLM, codex, agy) was
cheap specifically because they share one invocation shape instead of three different CLI
syntaxes — worth doing again for anything where cross-model corroboration matters, each
lane found genuinely different things in that test.

**Bug found and fixed:** `codex exec resume` has no `--sandbox` flag at all — passing one is
a hard CLI error — so a resumed thread silently got LESS filesystem access than the fresh
call that created it, and couldn't apply a fix it had just identified. The `resume` adapter
now passes `--dangerously-bypass-approvals-and-sandbox` instead; reasonable given `fresh`
already grants codex write access to whatever cwd it's pointed at, so resume defaulting to
less access than fresh granted the same thread was an inconsistency, not a real safety
boundary. Verified live: a resumed thread can now create a file it couldn't before.

**Gap found, mitigated but not solved:** `agy` didn't respect an in-prompt instruction to
work in a scratch copy — it read from the canonical source-of-truth path instead (no harm
that time: read-only, and the canonical repo was verified to stay clean, but a real
instruction-following gap). Not strictly a `cli-relay` bug — it's `agy`'s own behavior — but
`cli-relay` wasn't doing anything to scope it either. Now passes `--add-dir <cwd>` (agy's own
explicit workspace-scoping flag) on every agy call as a stronger signal than prose. This is
defense in depth, not an enforced guarantee — don't rely on it for anything where a
canonical/production path must not be touched; verify after, the way this first real use did.

**Bug found and fixed (2026-08-20), while live-testing the compaction-detection work below:**
Command Code returned a genuine `sessionId` inside an *error* response body (`"insufficient
credits"`, an account billing issue, not a cli-relay bug) with `finalText: ""` — the old
fresh-mode check only required an id to mark a thread `confirmed: true`, so a real API error
was silently getting recorded as a clean successful thread. Fixed: fresh mode now requires
BOTH a real id and a non-empty answer, the same standard resume mode's exit-3 check already
held it to. Found by accident (an unrelated credits exhaustion), not by design — worth
remembering that live testing against real backends keeps finding real gaps neither review
nor synthetic tests reach, same pattern as every other bug in this file.

## Compaction risk (2026-08-20)

Long-running resumed threads carry a real risk: the *backend's own* internal context
compaction can silently reorder or lose fidelity on which fact is current — an early,
now-superseded statement can outweigh a later correction once summarized, with no signal to
either side that it happened. This is not a cli-relay bug, it's a property of every backend's
own memory management, but resume-by-reference actively increases exposure to it (that's the
whole point of resuming — restating context, which forces the backend to re-derive/re-compact
its own history, less often).

**Detected, not prevented, and only where proven — not guessed:**
- `codex`: a real `context_compacted` event was directly observed in a live codex session's
  detailed rollout log (`~/.codex/sessions/**/rollout-*.jsonl`) — NOT visible in the simplified
  `--json` stdout stream this router otherwise parses, so detection means reading that file
  separately by thread id after each call.
- `command-code`: the installed CLI's own compiled source contains `compaction_start`/
  `compaction_done` events using the same `.emit()` pattern already confirmed to reach the
  external NDJSON stream for other event types — strong evidence, not yet live-observed
  (would need a genuinely huge context to force for real).
- `agy`: explicitly NOT checked. Its compiled binary confirms a compaction concept exists
  (`"Conversation compacted"`, boundary-marker strings) but the only structured trace of it
  lives in agy's *render* package, not its data model — `stream-json` output showed no
  compaction-shaped event. Building detection on a render-layer artifact would be guessing.
- `claude-code`: skipped by explicit choice, not tested. `--autocompact` exists and is at
  least configurable if this becomes worth revisiting.

When detected, the thread's `compaction_detected` flag is set (sticky — once true, stays
true) and surfaced loudly in `cli-relay list` and every subsequent call's output.

**Also added: a turn-count advisory.** `RESUME_WARNING_THRESHOLD = 10` — not derived from any
verified per-model context-window size (that kind of number goes stale, the same trap the
Nemotron/GLM catalog rotation already burned this project on once). Purely a crude, model-
agnostic proxy, purely advisory, never blocks — warns past 10 resumes on one thread, visible
in `cli-relay list`'s `turns` column.

**This detection alone is reactive, not a real fix** — it tells you something risky already
happened, it doesn't stop it. The proactive counterpart, shipped 2026-08-24 (full design in
`docs/pinned-facts-design.md`): a per-thread **pinned-facts ledger**. `cli-relay pin <thread>
"<fact>"` stores a fact that cli-relay itself re-injects into every future `fresh` **and**
`resume` prompt on that thread, external to and independent of whatever the backend's own
compaction does to its internal memory — a correction's survival no longer depends on the
backend remembering it correctly through a compaction event at all. Pins deliberately persist
across a `fresh` restart (unlike turn count/compaction flag, which reset) — the recommended
recovery from a compaction-risky thread (pin the load-bearing facts, then restart fresh) now
carries them forward automatically instead of requiring manual re-typing. Verified live:
resuming a thread correctly answered a fact that was never in the visible prompt, and a
genuinely new native session after a `fresh` restart still knew it. Deliberately NOT
auto-detecting "this looks like a correction" from prompt text to auto-pin it — that's
guessing at intent, the same trap this whole project has avoided everywhere else.

## cli-relay loop — plan-bound review approval

Added 2026-09-22, ported (deliberately, not wholesale) from an independent read-only source
review of [claudex-loop](https://github.com/chaseai-yt/claudex-loop). Named `loop` because that's what it governs: a
plan → review → build loop where a review verdict must still hold by the time anything acts
on it. It lives inside cli-relay, not as a separate tool, because the thing being bound
(a verdict) is produced by exactly the kind of dispatch cli-relay already routes and
hash-chains — the reviewer is one of your four backends, picked per call, same as any other
`cli-relay` dispatch.

```
cli-relay loop record <thread> --plan <path> --repo <path> --reviewer <backend> \
  --verdict <APPROVED|REVISE|BLOCKED> --summary "<text>" [--model <model>] \
  [--files <path,path>] [--coverage "<text>"] [--limitations "<text>"] \
  [--findings <json-or-@file>] [--quiet]
cli-relay loop record <thread> --plan <path> --repo <path> --reviewer <backend> \
  --verdict-file <path> [--model <model>] [--files <path,path>] [--quiet]
cli-relay loop check <thread> [--plan <path>] [--repo <path>] [--quiet]
```

`--verdict-file <path>` reads the verdict as JSON from a file instead of building it from
flags. It is mutually exclusive with `--verdict`/`--summary`/`--findings`/`--coverage`/
`--limitations` (exit 2 if combined). A missing file or unparseable JSON is exit 2; a file
that parses but fails the verdict schema is exit 1 with the validation errors joined by
`'; '`. `--files a,b,c` restricts the tree fingerprint to the comma-separated repo-relative
paths (whole-tree when omitted); every record on one thread must share one scope, and
`loop check` denies if a thread's records disagree. `--quiet` prints a single line —
`recorded <VERDICT> for <thread>` on record, or `approved` / `denied: <reason>` on check —
instead of the full JSON object.

An approval recorded before 1.2.0 predates both `--files` scoping and the current
anchoring rules; it must be re-recorded with `cli-relay loop record` rather than trusted
as-is.

**Who picks the reviewer and model:** `--reviewer` names the cli-relay backend that produced
the verdict (`codex`, `claude-code`, `agy`, `command-code`) and `--model` optionally records
which model within it, purely as an audit field on the recorded approval — it does not itself
dispatch anything. You (or the agent orchestrating the loop) run the actual review however you
already do — `cli-relay <reviewer> <thread> fresh "<review prompt>"`, or a real codex/claude
CLI call with read-only flags — read its structured verdict back, then
call `loop record` with the exact backend/model that produced it. This keeps model choice a
per-call decision (yours, or the agent's, made explicit in the command) rather than a fixed
config value that goes stale the way the `agy` model catalog already has once (see Known gaps).
A future pass could add `loop review` to auto-dispatch to `--reviewer`/`--model` and parse its
JSON verdict directly; today `loop record` takes an already-produced verdict as input.

**What gets bound, and why the recheck matters.** `loop record` hashes the plan file's exact
bytes (SHA-256) and fingerprints the entire repo tree (every file's content hash, every
symlink's literal target, combined into one canonical-JSON manifest and hashed — see
`src/governance/approval.mjs`), then stores both alongside the exact resolved `--plan`/`--repo`
paths and the verdict. `loop check` recomputes both from what's on disk right now and refuses
unless everything still matches — the plan hasn't changed, the repo hasn't changed, the paths
are the exact ones reviewed, and the recorded verdict is `APPROVED`. This is what stops a
`REVISE`/`BLOCKED` verdict — or an `APPROVED` one issued against an earlier revision — from
being treated as current. `loop check` returns exit 0 only when every one of those holds; on
a tree mismatch it also reports which files changed/were added/removed, same idea as
claudex-loop's before/after recheck.

**Verdict schema** (`validateVerdict` in `src/governance/approval.mjs`) rejects a
self-contradictory result before it's ever recorded: exact key set, `verdict` one of
`APPROVED`/`REVISE`/`BLOCKED`, non-empty `summary`, findings with unique ids and a
`low`/`medium`/`high` severity, `coverage` required unless `BLOCKED`, `REVISE` must carry at
least one finding, `BLOCKED` must carry `limitations` — and, the rule that actually matters,
**`APPROVED` cannot carry a medium/high finding**. An invalid verdict is refused by
`loop record` with exit 1 and never reaches disk as a recorded approval.

Every `loop record` also appends a best-effort entry to the same hash-chained governance
ledger (`cli-relay audit verify`) that real dispatches use — no ledger schema change was
needed; the plan hash, snapshot fingerprint, reviewer, model, and finding count ride along as
extra canonically-hashed fields. A recorded approval is tamper-evident the same way a backend
dispatch already is.

**What this is not.** It makes no confinement claim — recording a verdict from a given
`--reviewer`/`--model` is not a guarantee that backend was actually sandboxed while producing
it; that's on you when you choose the reviewer call (read-only flags, no write tools). It also enforces no round caps, no client/confidentiality gate, and no
"the builder wrote into a worktree, not the source tree" rule — those stay manual discipline,
same as everywhere else in this project's workflow (draft the command, don't run it against
source-of-truth files).

Hermetic tests: `tests/loop-governance.mjs` (schema rules, snapshot fingerprinting +
symlink-as-text + diff, and the full record/check binding lifecycle including plan-mutation,
repo-mutation, wrong-path, and non-APPROVED-verdict rejection).

## Known gaps (not blocking, worth knowing)

- `command-code` resume stays disabled until its seed-turn-drop bug is root-caused.
- **`command-code`'s adapter was spawning with `--trust`, which does not grant real file
  access (found 2026-09-11).** `--trust` only skips command-code's initial "trust this
  project" prompt — it does not bypass per-tool-call permission checks in headless `-p` mode,
  so every file read/write silently returned `permission_denied` while the process still
  exited 0, looking like a clean run that did almost nothing. Fixed in `src/adapters/
  command-code.mjs` by switching to `--yolo`. The model is overridable per call via
  `CLI_RELAY_COMMAND_CODE_MODEL` (falls back to the prior hardcoded `zai-org/glm-5.2` when
  unset) — command-code routes 68 models and different threads legitimately want different
  ones. As of the `--model` dispatch flag, a per-call `--model <name>` takes precedence over
  that env override, which in turn takes precedence over a `backends` config default and
  then the built-in default; `--effort <level>` is passed through to command-code unchecked,
  since its accepted levels depend on the routed model.
- `cli-relay pick` still spawns its model listings through the original, unbounded
  `listBackendModels` path, without the 15 s discovery timeout that `cli-relay models` and
  dispatch-time discovery use — deliberately left unchanged when `--effort` was added, so a
  hanging listing can still hang `pick`.
- `claude-code` calls consume real Claude usage: with `CLAUDE_CODE_OAUTH_TOKEN` they count
  against your Claude plan's usage limits, and with an API key they bill per token (a short test
  call was ~$0.07-0.13 in API terms). Not free for testing the way codex/agy effectively are.
- POSIX descendant cleanup crosses process groups while the parent chain is visible.
  Descendants that lose their parent chain before the termination snapshot are unreachable.
- **`SPAWN_TIMEOUT_MS` bumped 10m → 20m (2026-08-24).** Observed live 2026-08-20: at least 3
  real threads doing genuine audit-scale work hit `last_timed_out: true`, not stuck processes.
  20m is still a
  guess, not a verified figure — watch `cli-relay list` for more timeouts before assuming
  it's the right number either.
- **`agy`'s model catalog rotates without notice (found 2026-08-31).** The hardcoded
  `gemini-3.5-flash-medium` in `src/adapters/agy.mjs` was silently removed from agy's own
  model list, breaking every `cli-relay agy` call until caught and bumped to
  `gemini-3.8-flash-medium`. No detection for this beyond the call itself failing loud (which
  it does correctly) — if agy calls start failing with "invalid model selection," check
  `agy models` for a renamed/retired model before assuming cli-relay itself is broken.
- **Windows process-tree cleanup: implemented, live validation pending.** Timeout
  and Ctrl-C use one shell-free `taskkill /T /F /PID <pid>` call on Windows, with a
  positive PID and visible errors. POSIX retains its SIGTERM/grace/SIGKILL sequence;
  ESRCH remains benign, while other signal failures warn. Windows invocation and
  asynchronous cleanup are mock-tested here, not yet exercised on a Windows host.
  In particular, mocks do not establish descendant cleanup after the root PID has
  already exited; that needs separate Windows validation.
- `doctor`'s `which`/`where` child processes aren't tracked by the SIGINT handler — a Ctrl-C
  during `doctor` reports "nothing spawned yet" even though those children are briefly alive.
  Low severity (`which` exits in milliseconds).
- A signal during the default model check prints the 1.3.0 message, "nothing spawned yet",
  while a short-lived catalog listing process may be running.
