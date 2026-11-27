# Spec Delta

## ADDED Requirements

### Requirement: Lane ownership and serial resources

A `continue` plan SHALL have at most one runnable lane owned by `lead`, even when two lead lanes share
a resource. Every other runnable lane with a disjoint path scope SHALL have a non-lead owner, and a
lane is serial only when its scope and another runnable lane's scope share a `resource:` entry.
Overlapping path scopes are merged or ordered by `blockedBy`, not serialized; `src/**` contains
`src/file.ts`, while `src/**` and `src2/file.ts` are disjoint.

#### Scenario: One lead lane

- **WHEN** a `continue` plan has one lead-owned lane and the other runnable lanes have non-lead owners
- **THEN** the plan is accepted

#### Scenario: Second lead lane is refused

- **WHEN** two runnable lanes with disjoint path scopes are owned by `lead`
- **THEN** the plan is refused and the steer asks for a non-lead owner or a `blockedBy` order

#### Scenario: Second lead lane with a shared resource is still refused

- **WHEN** two runnable lead-owned lanes have disjoint path scopes but both carry `resource:stand`
- **THEN** the plan is refused because the one-lead limit applies before the resource grouping

#### Scenario: Shared resource is serial

- **WHEN** two runnable non-lead lanes both carry `resource:stand`
- **THEN** the two lanes form a serial group and need no worker for that group

#### Scenario: Path overlap is not serial

- **WHEN** two runnable lanes write the same path, one scope contains the other, or a recursive `src/**` scope covers the other's `src/file.ts`
- **THEN** the plan is refused and the steer asks for a merge or a `blockedBy` order; `src/**` and `src2/file.ts` remain disjoint

### Requirement: Lane mode and worktree root

A checkpoint lane SHALL carry `mode: read | write`, default write. For a plan-bound lane an omitted
checkpoint mode inherits the heading mode; an explicit mismatch is rejected; an ad-hoc lane uses
write. A write lane, including a new-file lane, uses a distinct Git worktree root; a read lane may
share. The first valid **write** reservation retains the root; a later or concurrent write start
reusing it MUST NOT assign; two read lanes may share the lead's root.

#### Scenario: Code lane gets its own checkout

- **WHEN** a runnable non-lead lane has `mode: write`
- **THEN** its worker start carries a `cwd` that resolves to a distinct Git worktree root, not a subdirectory of the lead's tree and not a root assigned to another lane

#### Scenario: New-file lane is write

- **WHEN** a lane's only scope entry is a new file path, including a root-level filename, and no mode is declared
- **THEN** the lane is write-scoped and needs its own worktree root

#### Scenario: Omitted checkpoint mode inherits the heading

- **WHEN** a plan heading declares `mode: read` and the matching checkpoint lane omits mode
- **THEN** the checkpoint lane is read and may share the root; an explicit `write` mismatch is rejected

#### Scenario: Read lane may share the root

- **WHEN** a runnable lane declares `mode: read`
- **THEN** its worker may use the lead's working directory, and two read lanes may share it

#### Scenario: First writer retains the root

- **WHEN** lane A is assigned a root and a later start for lane B reuses that root
- **THEN** lane B is not assigned and lane A keeps its assignment

#### Scenario: Reservation precedes launch

- **WHEN** a write lane's tagged start targets a root already reserved by a live lane
- **THEN** a pre-execute guard denies the start and no losing writer launches in that root; the reservation releases on failure or exit

#### Scenario: Concurrent collision

- **WHEN** two starts for two lanes race for the same root
- **THEN** the first recorded start keeps the lane and the second is reported as unassigned

### Requirement: Acyclic lane order

A `continue` plan SHALL reject a self-dependency and a cycle in `blockedBy`; a one-way dependency
SHALL leave its predecessor runnable and its dependent lane blocked until the predecessor is done.

#### Scenario: Two-lane cycle is refused

- **WHEN** lane A is blocked by B and lane B is blocked by A
- **THEN** the plan is refused with a dependency-cycle diagnostic

#### Scenario: One-way dependency is runnable first

- **WHEN** lane B is blocked by A and A is running
- **THEN** A is runnable and B stays blocked until A is done

### Requirement: Per-lane parallel action gate

The plugin SHALL require one tagged start for every runnable non-lead lane that is not
resource-serial. A plan lane uses exactly one `lane-tag: <change>#<n>`; an ad-hoc lane uses
`checkpoint-lane: <checkpointId>/<laneId>`. Two tags or a prompt-only mention assign nothing. A start
before the checkpoint assigns the lane while the child is live and its fingerprint matches; a child
that exits assigns nothing.

#### Scenario: One plan tag satisfies both gates

- **WHEN** a plan-bound lane's worker start carries the one `lane-tag` in its name or description, with the checkpoint recorded before or after the start
- **THEN** both the plan-level and the checkpoint gate accept that start for the lane

#### Scenario: Ad-hoc lane uses the checkpoint tag

- **WHEN** a checkpoint lane has no `tasks.md` heading
- **THEN** its start carries exactly one `checkpoint-lane: <checkpointId>/<laneId>` tag

#### Scenario: Two tags assign nothing

- **WHEN** a call's name or description carries two tags
- **THEN** the call assigns no lane and the gate reports the unassigned lanes

#### Scenario: Prompt mention does not assign

- **WHEN** a worker prompt mentions a lane tag but the call's name and description carry no exact tag
- **THEN** no lane is assigned

#### Scenario: Earlier start assigns at the close

- **WHEN** the tagged worker started before the checkpoint, is still live, and the lane fingerprint matches
- **THEN** the checkpoint accepts it as the lane assignment; an outstanding `worker_start` remedy still requires its own start

#### Scenario: Exited worker does not assign

- **WHEN** the worker that carried the tag has exited before the close
- **THEN** the lane is unassigned and the gate reports it

#### Scenario: Ad-hoc fingerprint

- **WHEN** an ad-hoc lane's scope or mode changes under the same lane id while its worker is live
- **THEN** the fingerprint no longer matches and the lane is unassigned; an unchanged ad-hoc lane keeps its worker

#### Scenario: Renamed heading does not reuse a start

- **WHEN** a heading is renamed or replaced at the same position and the fingerprint differs
- **THEN** the old start assigns no lane and the new heading is unassigned

#### Scenario: Single remaining lane still needs its worker

- **WHEN** exactly one runnable non-lead lane remains and it has no tagged worker
- **THEN** the gate reports it, because the trigger is the lane, not a pair

## REMOVED Requirements

### Requirement: Parallel-action gate

**Reason**: The definition made two lanes parallel only when their owners differed and treated a
single owner as serial, so an all-lead plan escaped the gate; one tagged worker satisfied every lane.

**Migration**: Use **Lane ownership and serial resources**, **Lane mode and worktree root**, and
**Per-lane parallel action gate**; a `resource:` scope entry is the only serial form, and one plan tag
satisfies both gates.

## MODIFIED Requirements

### Requirement: Parallel gate refusal and cap

The plugin SHALL steer on each unsatisfied parallel-gate close with the checkpoint id and every
unassigned lane id, share the `maxBlocks` budget with the close gate, and after the cap allow the
close with a visible UNCHECKED notice. When the full ids do not fit the message bound, the steer SHALL
name every missing lane by its position in the named checkpoint. When no worker-start tool is
registered, `enforceParallel` is false, or the checkpoint outcome is `done`, the gate SHALL report
nothing. When `checkpoint.automation` is false, the gate SHALL report nothing.

#### Scenario: Missing worker

- **WHEN** the turn closes after a computed parallel plan with a runnable lane that has no tagged
  worker start and no plan amendment
- **THEN** the gate steers with the checkpoint id and that lane id and the turn does not close for
  this gate

#### Scenario: Repeated close

- **WHEN** the turn closes again after an unsatisfied parallel gate and remains below the cap
- **THEN** the gate steers again and does not close for this gate

#### Scenario: Cap reached

- **WHEN** the parallel gate reaches `maxBlocks`
- **THEN** the close is allowed with a visible UNCHECKED notice and no worker start is claimed

#### Scenario: Overflow names lanes by position

- **WHEN** eight missing lane ids exceed the message bound
- **THEN** the steer names each missing lane by its position in the named checkpoint and still includes the checkpoint id

#### Scenario: No worker tool

- **WHEN** no worker-start tool is registered
- **THEN** the gate reports nothing and the turn may close

#### Scenario: Gate disabled

- **WHEN** `enforceParallel` is false
- **THEN** the gate reports nothing and the turn may close

#### Scenario: Done outcome

- **WHEN** the checkpoint outcome is `done`
- **THEN** the gate reports nothing

#### Scenario: Automation off parallel refusal is silent

- **WHEN** `automation` is false and the turn closes after a computed parallel plan with no tagged worker start
- **THEN** the gate reports nothing and the turn may close
