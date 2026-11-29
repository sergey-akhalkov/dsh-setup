# Design

## Context

Two gates decide whether remaining work is parallel: the workflow's plan-level owned lane gate
(`evaluateOwnedLaneGate`, reading `tasks.md` headings with owned paths and a serial flag) and the
checkpoint gate (`computesParallel` in goal-continuity and `parallelPlan` in the workflow close,
reading checkpoint lanes with owners, scopes, states, and `blockedBy`). The plan-level gate has no
owner, dependency, or liveness field; the checkpoint gate has no task text. The contract repeats the
plan-level rule: a shared scope or a single owner is the serial form. In session `1950ab52` the lead
owned 5-7 of the lanes in every checkpoint, so the plan never computed parallel work; one tagged
worker satisfied the whole plan. Code lanes shared the working tree. See `proposal.md` — Why.

A worker start is one call. The workflow gate recognizes `lane-tag: <change>#<n>`; the checkpoint gate
recognized `checkpoint-lane:`; requiring either alone leaves the other gate open, and requiring both
invalidates the one-tag rule. The plan-level gate can run before a checkpoint exists and cannot see a
dependency. `tasks.md` headings have no owner, no `blockedBy`, and no mode.

## Goals / Non-Goals

**Goals:**

- One tag per worker start that both gates accept for a plan-bound lane, in either dispatch order.
- One owner for the next turn and one worktree root per running writer.
- A serial tail the plan-level gate can recognize without inventing owners or dependencies.
- A current-lane rule for the lead before its first tick.
- No runtime dependency between the two plugins.

**Non-Goals:**

- The engine starting workers itself; the lead still starts them.
- A new tool or gate.
- Changing review lanes, the stand runbook, or the release gate.
- Enforcing worktree isolation for a lane that declares `mode: read`.

## Decisions

### D1. One plan tag, two gate scopes

A plan-bound lane has exactly one worker tag: `lane-tag: <change>#<n>`. Both gates parse it; the
checkpoint lane id for a plan-bound lane is the same string. The `checkpoint-lane:
<checkpointId>/<laneId>` tag is only for an ad-hoc checkpoint lane that has no `tasks.md` heading. A
worker start carries exactly one tag in its `name` or `description`; a call carrying two tags or only
a prompt mention assigns nothing. One start therefore satisfies both gates whether the checkpoint is
recorded before or after it; the checkpoint gate scans the session log and accepts an earlier start
while the worker is live.

Alternatives rejected: two tags on one call (invalid under the one-tag rule); a plan tag for one gate
and a checkpoint tag for the other (the finding); a prompt search (prefix and sibling mentions).

### D2. The plan-level gate owns the tail, the checkpoint gate owns `blockedBy`

The plan-level gate has no owner or dependency field. Its path-overlap remedy is "merge the two
headings into one lane"; a shared `resource:` is only for otherwise compatible, disjoint paths and
does not resolve overlap. It MUST NOT print a `blockedBy` remedy it cannot observe. The checkpoint
gate, which sees lane state and `blockedBy`, owns the ordered-overlap remedy. The plan gate SHALL
suppress a heading matched to a running checkpoint lane with an unmet dependency **or** an explicit
`blocked` state, so a checkpoint-blocked lane receives no worker call. A progress note makes a lane
current only when the matching running checkpoint lane is owned by `lead`; a note for a worker-owned
lane does not suppress it.

A `serial` heading is the plan tail only when it is the **last** level-2 heading and names a
`resource:` entry. The tail's exclusion is positional and independent of a resource note: it is
excluded while any earlier non-serial lane still has unchecked tasks, including one whose child
exited unfinished, even if that peer drops the resource; only when every predecessor is complete is
the unchecked tail eligible and the session's tick makes it current. A resource-based serial note on
a middle lane is revalidated against its current peers and is a separate rule. A `serial` heading in
the middle, without a resource, or without the tail position stays gated.

Alternatives rejected: excluding every heading that contains `serial` (two middle headings exempt
themselves); requiring a peer for the plan tail (the unreachable acceptance scenario); a `blockedBy`
remedy from the plan gate (not observable).

### D3. A start is bound to a live worker and a lane fingerprint

Every successful start is recorded with the child handle (the subagent name or session id), the lane
key, and the lane fingerprint: title plus owned paths plus the change key for a plan lane, and lane id
plus scope, mode, and owner for an ad-hoc lane. The gate verifies the handle is still live and the
fingerprint matches; a started-then-exited worker, or a renamed heading that keeps the same position,
is unassigned. Each standalone plugin subscribes to `subagent/start` and `subagent/end` through the
delegating parent agent's scoped context, attributes the run to that parent, and correlates the tagged
call with the child run handle; neither plugin reads the other's in-memory state. The lane key and
fingerprint are captured before dispatch and carried with the start-call identity, so a heading
renamed while the call is pending leaves the replacement unassigned. The original checkpoint tag
validates the initial assignment; a later checkpoint in the same session retains it by live handle and
unchanged ad-hoc fingerprint even when the new checkpoint id differs. An earlier start
assigns the lane, but it does not satisfy the accepted `worker_start` remedy, which still requires a
later start carrying the checkpoint and bottleneck ids.

Alternatives rejected: "the call succeeded" as liveness (a start remains successful after exit); a
positional `<change>#<n>` key alone (a renamed heading reuses it).

### D4. Worktree assignment: mode, first writer, and collisions

A checkpoint lane carries `mode: read | write`, default write. A write lane, including a lane whose
only output is a new file, gets a distinct Git worktree root; a read lane may share the lead's root.
A `tasks.md` heading is write-scoped unless it names `mode: read`, and a root-level filename such as
`CHANGELOG.md` counts as an owned path; `mode:` and `resource:` annotations are metadata, not paths.
For a plan-bound lane the checkpoint's omitted mode inherits the heading's mode; an explicit mismatch
is rejected. The lead creates an explicit **sibling** checkout after the checkpoint commit and before
dispatch; the DSH-owned `<primary>/.agents/worktrees/` is inside the lead tree and is rejected, so the
worker's `cwd` is the sibling the lead created. The reservation is keyed by canonical root and
start-call identity: both installed guards accept the same call, a different call is denied while the
reservation is pending or live, and the losing call launches no writer. The reservation releases on
failure or exit; the first valid reservation keeps the root. A subdirectory of the lead's tree is
never accepted. The worker commits on its branch.

Alternatives rejected: a string inequality check (a subdirectory passes); two lanes sharing one
sibling (both differ from the lead); a read/write inference from the prompt (unobservable); no mode
(the new-file bypass).

### D5. The two gates share a verdict fixture, not a runtime helper

`computesParallel` (goal-continuity) and `parallelPlan` (workflows) are separate private functions
in separately installable packages. The change keeps both implementations and adds one JSON
conformance fixture of **valid** checkpoint lanes (owners, resource entries, modes, worktree roots,
expected verdicts) imported by both test suites. A predicate drift fails at least one suite in the
combined run. Malformed checkpoint rejection is tested through the tool's own validation, and the
plan-level fail-open is tested through the `tasks.md` gate; the fixture does not mix those. No new
package, runtime import, or dependency is introduced.

### D6. The current lane has evidence beyond a tick

A lane is current when the session ticked a task in it, a running checkpoint lane with the same scope
is owned by `lead`, or a progress note names the heading and the matching checkpoint lane is
lead-owned. When a tick names lane B while the running lead-owned checkpoint lane is A, A is current
and B still needs its worker; with no checkpoint, the most recent tick selects the one current lane.
The gate selects at most one current lead lane: a note for a worker-owned lane never makes it current
and never suppresses its worker requirement. A mid-task close before the first tick therefore does
not force the lead to dispatch its own lane, while a second independent lane still requires a worker.
The checkpoint gate applies the one-lead limit; the plan-level gate reports only lanes that are not
current, assigned, serial, or complete, and suppresses a lane whose matching checkpoint lane is
blocked by state or an unmet dependency.

### D7. The contract and the gate card state the same rules

The two always-on clauses name one lead lane, one tag, a shared `resource:` tail, the `mode: read`
exception, and the worktree root. The Workflows gate card in
`packages/plugin-workflows/src/client/locale.ts` states the same trigger (one lane, not two), the
same accepted tag field (name or description, never the prompt alone), and the worktree and
serial-resource rules. The contract stays within 1,575 estimated tokens.

## Risks / Trade-offs

- **One tag for both gates** → the plan-bound lane key is the canonical string; an ad-hoc checkpoint
  lane uses the other tag. A start carrying both is rejected; the steer prints one.
- **The plan tail** → the last heading with a resource is the integration lane; a middle `serial`
  heading cannot exempt itself; the lead still owns the tail and is not forced to dispatch it.
- **A renamed heading at the same position** → the fingerprint mismatch leaves the lane unassigned;
  the old assignment is ignored.
- **A later checkout collision** → the first valid start keeps the root; the conflicting start is
  reported, not a replacement for the running worker.
- **A new-file lane** → default write gets a worktree; a read-only lane declares `mode: read`.
- **Two implementations of the predicate** → the valid-record fixture fails the combined run on
  drift.
- **The gate card drifts from the spec** → the locale file is in the documentation task and the
  rendered example is tested.

## Migration Plan

1. Land the one-tag parser, fingerprint/liveness, mode and worktree checks, the tail rule, the
   current-lane evidence, and the tests; build and generate.
2. Update the contract, `docs/workflows.md`, and `packages/plugin-workflows/src/client/locale.ts`;
   run the budget test and `pnpm validate:repo`.
3. Rollout: new sessions; rollback is the previous package version. A stored record without `mode` is
   read as write; a stored prompt-only start lacks the required tag field and the fingerprint and
   expires instead of being replayed as an assignment; a `checkpoint-lane` start remains valid for an
   ad-hoc lane.

## Open Questions

None.

## Risk posture

Supported deployment: one machine, one user, one repository, and sibling checkouts on one local
filesystem. The lead, its workers, and the git checkout they share are inside the trust
boundary. The reservation store is machine-local state under the Git common directory, not a
tracked artifact and not an exported message, so its absolute paths are outside the exposure
criteria below.

Data loss: two writers active in one checkout, or a reservation released while its child can
still write. Exposure: an absolute machine path or a credential-shaped value in a tracked file,
in a worker steer, in a refusal, or in a design or spec document.

Reservation lifetime: release when the child exits, when dispatch fails, and on restart only
when durable evidence proves the dispensing call can no longer launch and no child survives.
A missing child handle alone is not that evidence: the handle is written after the child is
observed, so a pending reservation may simply be mid-dispatch and must be kept.

Defect budget: an in-posture P0 blocks the release; an in-posture P1 may ship with a filed
issue that names the remedy.
