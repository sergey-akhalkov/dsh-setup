# Proposal

## Why

In session `1950ab52` the lead started only 12 direct workers in 44 h 45 min, while its checkpoints
declared 5-7 runnable lanes owned by `lead`. The parallel gate defines parallel work as two runnable
lanes with **different owners** and disjoint scopes, so an all-lead plan is "serial" and one tagged
worker satisfies any number of lanes. The contract also calls a single owner the serial form. The
result was a 2 h 47 min turn, 15 blocking `job_output` waits totalling 118 minutes, and code lanes
sharing one working tree. The gate exists but grants a plan-level exemption the agent can take every
time.

## What Changes

- **One lead lane, unconditionally**: a `continue` plan MAY have at most one runnable lane owned by
  `lead`, even when two lead lanes share a resource. The second lane MUST be reassigned or ordered by
  `blockedBy`; the one-lead limit is applied before any resource grouping.
- **One plan tag for both gates**: a plan-bound lane is identified by exactly
  `lane-tag: <change>#<n>` in a worker start's `name` or `description`. Both the plan-level and the
  checkpoint gate accept it, so one start satisfies both whether the checkpoint is recorded before or
  after the start. The `checkpoint-lane: <checkpointId>/<laneId>` tag is only for an ad-hoc lane with
  no `tasks.md` heading; a call carrying two tags or only a prompt mention assigns nothing.
- **Two gate scopes**: the checkpoint gate enforces the one-lead ownership, resource, `mode`, and
  `blockedBy` rules because it sees those fields. The plan-level gate sees only `tasks.md` headings, so
  it reports any unassigned non-serial lane (including exactly one), requires the single plan tag, and
  offers only remedies it can observe — merge overlapping headings or name a shared `resource:`. It
  MUST NOT print a `blockedBy` remedy; the checkpoint gate owns that.
- **Serial tail**: a `serial` heading is the plan tail only when it is the last level-2 heading and
  names a `resource:` entry; it is excluded while any earlier non-serial lane still has unchecked
  tasks, including one whose child exited unfinished, and becomes eligible when those lanes complete.
  A middle `serial` heading, or one without a resource, stays gated. A stored serial note is
  revalidated against current peers.
- **Worktree per writer**: a checkpoint lane carries `mode: read | write` (default write); a
  `tasks.md` heading is write-scoped unless it names `mode: read`. A write lane, including one whose
  only output is a new file, gets a distinct worktree root; a read lane may share the lead's root. The
  first valid start retains the root; a later or concurrent start reusing it is unassigned and the
  running lane keeps its assignment.
- **Live worker and fingerprint**: a start is bound to the child handle and the lane fingerprint
  (title, owned paths, change key); an exited worker or a renamed heading at the same position is
  unassigned. An earlier live start satisfies the lane assignment only; the accepted `worker_start`
  remedy still requires its own start after the checkpoint.
- **Current lane evidence**: the gate selects at most one current lead lane. A running lead-owned
  checkpoint lane with the same scope wins over the turn's ticks; otherwise the most recent tick in
  the turn selects the one current lane. A progress note names the current lane only while its
  matching checkpoint lane is lead-owned, and never makes a worker-owned lane current. A mid-task
  close before the first tick does not force the lead to dispatch its own lane.
- **Explicitly not included**: the engine starting a worker by itself, a new gate tool, a runtime
  dependency between the two plugins, a behavior change to review lanes or the stand runbook, and a
  worktree for a `mode: read` lane.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflows`: the plan-level owned lane gate, the task-lane serial tail, the one-lane fan-out
  trigger, the lane assignment state with liveness and fingerprint, the steer payload, the
  worker-assigned checkpoint lane binding, and the gate card text.
- `work-checkpoints`: the lane plan `mode`, the one-lead ownership rule, the per-lane plan/adhoc tag,
  the worktree root check, and the earlier-start remedy.
- `session-guidance`: the work-checkpoint and work-stream clauses that name a single owner or a shared
  path as the serial form.

## Impact

- `packages/plugin-workflows/src/host/**` (`tasks.ts`, `engine-gates.ts`, `index.ts`, `parity.ts`),
  `packages/plugin-workflows/src/client/locale.ts`, and its tests.
- `packages/plugin-goal-continuity/src/host/**` (checkpoint lane plan, parallel-action gate, remedy)
  and its tests.
- A shared JSON conformance fixture in both test suites; no package dependency and no runtime import
  between the plugins.
- `packages/plugin-working-principles/assets/working-principles/contract.md` and its budget test.
- `docs/workflows.md`, and the generated `lib/**` plus `cordis.patch.yml` through `pnpm build` and
  `pnpm gen`.
- No public tool shape beyond the optional lane `mode`, no stored-run format change, no DSH API change,
  and no dependency change.
