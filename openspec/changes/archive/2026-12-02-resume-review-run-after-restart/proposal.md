# Proposal

## Why

A host restart kills the in-flight review executor. Recovery marks the run `interrupted`, but the
next review start creates a new run and the restart cleanup cancels the predecessor, so the round's
run identity and its pending step are discarded. The reviewer conversation already survives: measured
on 2026-11-28, 78% of review runs carry a verdict, the same thread id is reused across restart waves,
and a warm thread republishes a verdict in 20-32 seconds. The remaining loss is the run and a round
trip: the start cannot continue the interrupted run, the snapshot is rebuilt into a new run, and
nothing in durable state proves which thread the attempt used. Resuming the verdict-less interrupted
run in place preserves the run, the pending step, and the evidence, at the cost of one branch in front
of the existing create path.

## What Changes

- Every review start path (the model's `workflows start`, the close's due-unit dispatch, and the
  watcher/trigger start) SHALL resume a resumable interrupted run of the same session, definition,
  stable review key, and pending review step, dispatch its review, and return that run's id, instead
  of creating a second run. An unconsumed explicit retry is resumed before an older verdict
  suppresses the unit; a competing start returns the live winner. The resumed section or task
  selection is rebound to the current checked coverage, and the trigger start is awaited before its
  outcome and dedupe key are recorded.
- On the first eligible event tied to a live turn of the run's owning session, and while the run is
  still resumable, the host SHALL adopt each resumable, verdict-less `interrupted` review run of its
  workspace: it re-dispatches the run through the same resume seam (same run id, same lock, the resume
  selection and live-coverage checks), so a host reload or restart no longer strands the round until
  the next user start. The bound is at most one adoption attempt per run per load (the queue's own
  retry/backoff applies); an explicit round keeps its explicit semantics so `reviewAutostart: false`
  does not suppress it, and a run the user stopped (`cancelled`) is never touched.
- The existing fallback SHALL remain: when no run is resumable, the start creates a fresh run and
  the restart cleanup settles the non-resumable predecessor `cancelled` with the bounded reason and
  publishes no record. A round whose authoritative record names the run as publisher is not
  verdict-less and is never resumed, including the crash window where the record was written before
  the run file: recovery classifies it — a `PASS` approves its covered unit while the run still waits
  for the owner approval or completion coverage, a settling non-`PASS` (`FINDINGS` or a terminal
  `ERROR`) settles the run `blocked` with the record and no approval, and a start/transport/
  discarded-input `ERROR` keeps retry eligibility. A same-section predecessor is still cleaned up
  when its covered checked tasks and the fresh selection are disjoint.
- The thread evidence is validated centrally (`projection.ts`) and forwarded through the host adapter
  when the activation exposes it; a runtime without the metadata stays `inferred` or omits the
  fields. The portable approval schema, its key set, and the record path/digest are unchanged.
- The unit's thread entry SHALL be merged into `.dsh/workflows/review-threads.json` when an attempt
  settles, before the snapshot is discarded, not only during discard/rebuild.
- The local verdict record MAY carry optional `threadId` and `threadReuse` fields. `resumed` and
  `created` require attempt-specific provider evidence; a best-effort map comparison is marked
  `inferred` or omitted. The portable approval schema, its key set, and the record path/digest are
  unchanged.
- No new tool action, definition, config field, or environment variable. The PASS gate, the
  one-verdict-per-unit rule, the no-round-cap rule, `maxBlocks`, and the archive gate are unchanged.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `workflows`: restart reconciliation and live review coverage for starts now resume a resumable
  interrupted run instead of always creating a fresh one; review round restart eligibility names the
  resume path; review unit thread continuity adds durable thread evidence at settlement.

## Impact

- `packages/plugin-workflows/src/host/index.ts` (review start seam, close dispatch, recovery,
  scheduler host hook), `review-restart.ts` (resume-candidate matching and same-section cleanup),
  `triggers.ts` (awaited start callback), `review-snapshot.ts` (thread merge/read), `review.ts`
  (optional record fields), `projection.ts` (shared record validation), `subagent-adapter.ts`
  (forwarded thread metadata), `review-scheduler.ts` (settlement-time merge).
- `packages/plugin-workflows/test/**` for the resume, fallback, session, unit-key, and thread tests.
- `docs/workflows.md` (restart paragraph) and `docs/codex-subagent.md` (thread evidence).
- Generated output: `packages/plugin-workflows/lib/**` via `pnpm build`, and the vendored
  `packages/setup/node_modules/@dsh-setup/plugin-workflows/**` via `pnpm gen`.
- No public tool-shape change; no change to the review record path, digest, or the portable approval
  document.
