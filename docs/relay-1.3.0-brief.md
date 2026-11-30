# cli-relay 1.3.0 build brief: owner link, JSON listing, liveness, steps, usage, archive

Risk tier: High for the archive command (it moves session records), Medium for the rest.
Read `review.md` first. The reviewer is not the builder.

## Goal

Let a tool that drives cli-relay (first consumer: a Claude Code side pane) find the threads
it owns, see whether a run is alive, stop it, show its progress and its token use, without
parsing shell command text or the private shape of `sessions.json`.

## Hard rules

- With no new flag, env var or config key, stdout, stderr and exit codes stay byte-identical
  to 1.2.3. New fields inside `sessions.json` records are allowed.
- `MAP_VERSION` stays 1. Old records with none of the new fields keep working everywhere.
- Do not change the ledger schema or its hash chain. Do not write owner data to the ledger.
- No new dependencies. Node built-ins only.
- Tests never call a real backend. Follow `tests/smoke.sh` hermeticity (throwaway HOME, stubs).
- Every new option has a test that fails without the change.
- Never invent a field of a backend's output. If you cannot confirm a usage field from a
  fixture in this repo or from the backend's own `--help`/docs on this machine, leave usage
  null for that backend and list it under "Not verified" in your final report.
- Work only in this worktree. Commit on `feat/1.3.0-owner-interop`, one commit per item.
  Do not push, tag, publish or bump the version.

## Item 1: owner and last driver

Resolve a driver identity once per invocation, first match wins:

1. `--owner <id>` flag (kind `flag`)
2. `CLI_RELAY_OWNER` env var (kind `env`)
3. `CLAUDE_CODE_SESSION_ID` env var (kind `claude-code`)
4. none: no identity

An id is a non-empty string of at most 200 characters with no control characters; a bad
`--owner` value is a usage error (exit 2); a bad env value is ignored silently.

In critical section 1:

- `fresh`: set `session.owner = { kind, id, cwd, set_iso }`, or delete `session.owner` when
  there is no identity (a fresh run replaces the previous owner).
- `fresh` and `resume`: set `session.last_driver = { kind, id, cwd, at_iso }`, or delete it
  when there is no identity.

`--owner` is a valued dispatch flag: it goes before `fresh|resume` like `--model`. Add it to
help and README.

## Item 2: `cli-relay list --json`

Plain `cli-relay list` is unchanged. New flags on `list`:

- `--json`: print one JSON object, `{ "contract": 1, "threads": [ ... ] }`, nothing else on stdout.
- `--owner <id>`: keep threads whose `owner.id` or `last_driver.id` equals the id. The literal
  `me` resolves through the Item 1 chain; with no identity, `me` matches nothing.
- `--status <status>`: keep threads with that status.
- `--archived`: also include archived threads (Item 6), each with `"archived": true`.

The filters also apply to the plain table. Each thread object has exactly these keys, null
when unknown: `thread, backend, status, confirmed, native_session_id, turn_count, created_iso,
last_run_iso, run_started_iso, last_exit_code, last_signal, last_timed_out,
consecutive_resume_failures, last_model, last_effort, cwd, owner, last_driver, run,
last_usage, usage_total, archived`. `cwd` comes from `binding.cwd`. Document the contract in
the README and state that keys are only ever added within contract 1.

## Item 3: run liveness and `cancel`

- After the backend process is spawned, record under the lock
  `session.run = { pid, wrapper_pid, started_iso }`. Remove `session.run` in every path that
  ends a run (success, failure, timeout, cancel, interrupt).
- In `list --json`, `run` is null unless status is `running`; when present it adds
  `alive: true|false`, computed at read time with a signal-0 probe of `wrapper_pid`.
- `cli-relay cancel <thread>`: if the thread is not running, say so and exit 0. If the wrapper
  is alive, signal the wrapper (SIGTERM) so its existing handler stops the backend and records
  the cancellation; wait up to 10 s for status to leave `running`. If the wrapper is dead,
  kill the backend process tree with the existing `killProcessTree`, then under the lock set
  status `ready`, `last_cancelled_by_wrapper: false`, `last_signal: "SIGTERM"`, remove `run`.
- Pid reuse guard: before signalling, check with `ps -o command= -p <pid>` that the process
  looks like cli-relay (wrapper) or was recorded for this thread within its `started_iso`;
  when unsure, refuse and exit 1 unless `--force` is given.

## Item 4: step lines (opt in)

Enabled by `--steps`, by `CLI_RELAY_STEPS=1`, or by `"steps": true` in `config.json`.
Off by default. When on, write to stderr, each on its own line:

```
STEPS dispatch,backend,record
STEP dispatch start
STEP dispatch done <model> <effort>
STEP backend start
STEP backend done            (or: STEP backend fail exit <n> | timeout | cancelled)
STEP record done             (or: STEP record fail <short reason>)
```

A refused call (run in flight, cwd mismatch, unconfirmed resume) emits `STEP dispatch fail <reason>`.

## Item 5: usage capture

An adapter's `parse` may return a third field, `usage`: an object with any of
`input_tokens, output_tokens, cached_input_tokens, total_tokens, cost_usd` (numbers), or null.
`parseJsonResult` gets an optional extractor for it. After a run, store `session.last_usage`
(that turn) and `session.usage_total` (sum of numeric fields across turns, reset on `fresh`).
A turn with null usage leaves `usage_total` unchanged and sets `last_usage` to null.
See the hard rule on unverified fields.

## Item 6: `cli-relay archive` and `unarchive`

- `cli-relay archive [--older-than <days>] [--apply]`, default 30 days. A thread is eligible
  when its status is not `running`, its `created_iso` is older than the limit, and its newest
  of `created_iso`, `last_run_iso`, `run_started_iso` is older than the limit. A record with
  no usable date is never eligible.
- Without `--apply`: print the eligible threads (thread, backend, last activity) and a count.
  Change nothing.
- With `--apply`, under the lock: write the records to `~/.cli-relay/archive.json`
  (`{ "version": 1, "sessions": { ... } }`, atomic write, mode 0600), each with an added
  `archived_iso`; only after that write succeeds, remove them from the live map and save it.
  A crash between the two writes must leave a duplicate, never a loss. If the archive already
  holds that thread name, store the older entry under `<thread>@<its archived_iso>` first.
- The whole record moves, including `pinned_facts`. Governance and loop files are not touched.
- `cli-relay unarchive <thread>`: move the record back and drop `archived_iso`. Refuse when a
  live thread has that name.
- `resume` on an archived name fails with one line naming `cli-relay unarchive <thread>`.
  `fresh` on an archived name proceeds as for any new thread.
- There is no automatic archiving. `cli-relay doctor` gains one line with the eligible count
  only when the count is above zero.

## Deliverables

Code, tests (new `tests/*.mjs` files plus sections in `tests/smoke.sh`), README and `help`
updates. Final report, printed at the end: per item what was built, the test names, the
commands you ran with their pass counts, a "Not verified" list, and anything in this brief
you judged wrong or ambiguous and how you resolved it.
