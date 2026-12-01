# Tasks

The checkpoint gate and the plan-level gate are separately installable packages; the shared verdict
fixture is the only cross-package artifact. The integration group is the last heading with a shared
`resource:merge-gate`.

## 1. Shared conformance fixture — `packages/plugin-workflows/test/**`, `packages/plugin-goal-continuity/test/**`

- [x] 1.1 Add one JSON fixture of valid checkpoint lanes (owners, resources, modes, roots, expected verdicts) imported by both suites; verify a drift in either predicate fails at least one suite in the combined run.
- [x] 1.2 Keep malformed checkpoint rejection in the checkpoint tool tests and plan fail-open in the `tasks.md` gate tests; verify the fixture never mixes the two, and a normal checkpoint cannot produce an empty-scope passing input.

## 2. Checkpoint gate — `packages/plugin-goal-continuity/src/host/**`

- [x] 2.1 Enforce at most one runnable lead-owned lane unconditionally, including two lead lanes that share `resource:stand`, implement recursive `src/**` overlap containment, and reject a self-dependency or `blockedBy` cycle; verify the shared-resource refusal, `src/**` vs `src2/file.ts` disjoint, a two-lane cycle, and a one-way dependency.
- [x] 2.2 Accept one `lane-tag: <change>#<n>` for a plan-bound lane and one `checkpoint-lane:` tag only for an ad-hoc lane; verify one start satisfies both gates with the checkpoint before or after it, and two tags assign nothing.
- [x] 2.3 Bind a start to the child handle and the lane fingerprint (plan: title/paths/change key; ad-hoc: id/scope/mode/owner), and verify the worker is live through the delegating parent's scoped lifecycle events; verify an exited worker, a renamed heading at the same position, an unchanged ad-hoc lane, and an ad-hoc scope change under the same id.
- [x] 2.4 Add `mode: read | write` (default write), inherit the heading mode when a plan-bound checkpoint omits it and reject an explicit mismatch, and require a distinct worktree root for a write lane, including a new file at the repository root; reserve the canonical root before the tagged start for a write launch, allow two read lanes to share the lead root, and deny a different write start on an occupied root in this plugin and in a workflows-only installation, sharing the reservation record; verify a read pair shares, a root-level filename is a write lane, a subdirectory is rejected, the first reservation keeps the root, and the reservation releases on failure or exit.
- [x] 2.5 Trigger on any runnable non-lead lane (including one), name every unassigned lane id or its position when the ids exceed the message bound, and keep the `maxBlocks`/UNCHECKED close; verify the one-lane, eight-lane-at-minimum-budget, and cap cases.

## 3. Plan-level gate — `packages/plugin-workflows/src/host/**`

- [x] 3.1 Report any unassigned non-serial lane, including exactly one, make no owner or `blockedBy` refusal, treat at most one current lead lane from a tick, a lead-owned checkpoint lane with the same scope, or a progress note naming a lead-owned lane, and implement the merge-only `/**` overlap refusal; when a tick names B while the running lead lane is A, A is current and B still needs its worker; do not let a note for a worker-owned lane suppress it, and suppress a heading whose checkpoint lane has an unmet dependency or an explicit `blocked` state; verify a mid-task close, a conflicting tick, a worker-owned note, an overlap pair, and a blocked-then-running lane.
- [x] 3.2 Recognize a serial tail only as the last heading with a `resource:` entry; a middle or bare `serial` heading stays gated, the tail's exclusion is positional and independent of a resource note, a middle resource note is revalidated, and the tail is eligible after its peers complete; verify the reachable excluded and eligible scenarios, including an assigned peer that drops the resource.
- [x] 3.3 Parse exactly one plan tag from the start's name or description, capture the lane fingerprint before dispatch and carry it with the call identity (plan: title/paths/change key; ad-hoc: id/scope/mode/owner), observe the delegating parent's scoped `subagent/start`/`end` events, register the root-reservation guard for a workflows-only installation, record assignment only for a live matching child and a distinct worktree root for a write lane, accept root-level filenames as owned paths, and accept a first-tick start at the later checkpoint; verify a prompt mention, two tags, a subdirectory, a shared sibling, an exited child, a rename while pending, an ad-hoc scope change, a root-level filename, a workflows-only collision, and the first-tick handoff.
- [x] 3.4 Render one payload in execution order: checkpoint commit, lead's sibling checkout creation, then the exact worker call with a `cwd` that exists when the call executes; give a read lane the lead root without a checkout, keep the tail note naming the `resource:` entry; verify the clean-repository sequence and the one-steer rule.
- [x] 3.5 Update the shipped owned `retro` close in `packages/plugin-workflows/src/host/parity.ts` to check each runnable checkpoint lane, not one Boolean plan; verify two independent ad-hoc lanes with one live tagged worker are refused and the other lane is named.

## 4. Contract, documentation, and gate card — `packages/plugin-working-principles/assets/working-principles/contract.md`, `docs/workflows.md`, `packages/plugin-workflows/src/client/locale.ts`

- [x] 4.1 Rewrite the work-checkpoint and work-stream clauses to the one-lead, one-tag, mode/worktree, and serial-tail form within the 1,575-token budget; verify the budget test and `pnpm validate:repo`.
- [x] 4.2 Update `docs/workflows.md` and the gate card locale: one-lane trigger, both tag forms and their applicability, the worktree reservation and serial-resource rules; verify the displayed example matches the gate.

## 5. Integration and release gate (serial) — `packages/setup/**`, `scripts/**` — `resource:merge-gate`

- [x] 5.1 Add the session-1950ab52 replay: five lead-owned lanes are refused, one plan tag assigns only its lane, `resource:stand` makes the stand lanes serial, a subdirectory and a shared sibling are rejected, two read lanes share the lead root, an earlier live start is accepted for the lane but not the remedy, a two-tag call assigns nothing, a worker-owned note still gets its worker call while a dependency-blocked lane gets none, a `src/**` overlap is refused, a dependency cycle is refused, eight missing lanes fit by position, and a legacy prompt-only start expires; verify the integration test.
- [x] 5.2 Run `pnpm build` and `pnpm gen`, then verify `pnpm gen:check`, `pnpm check`, and `pnpm validate:repo` pass.

Workflow follow-up (untracked):

- Run the task-review and spec-review gates for every checked task before archiving.
- Archive the change after the review requirements are satisfied.

## Review rounds owed

Prose notes, not tracked tasks: the supported risk envelope is declared in `design.md`; the
task-reviews of sections 2-5 and the whole-spec scope are running; then `spec-review`, then
`integration-review`, then the owner's adoption receipt before the change can be archived. The
resolved review rounds are recorded in `issues.md` as each fix lands, so the reviewed digest moves
with the evidence instead of the code commit alone.
