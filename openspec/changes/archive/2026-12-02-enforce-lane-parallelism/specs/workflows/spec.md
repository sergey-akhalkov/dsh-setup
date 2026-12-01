# Spec Delta

## MODIFIED Requirements

### Requirement: Owned lane-assignment gate

The engine SHALL own the plan-level lane-assignment gate: a plan with at least one non-serial lane and
an unassigned lane with owned paths and an unchecked task SHALL require, per reported lane, a tagged
worker start naming the lane with its one plan tag, or a serial tail. The gate MUST NOT print a
`blockedBy` remedy it cannot observe; the checkpoint gate owns ordered overlap. The gate SHALL select at
most one current lead lane: a running lead-owned checkpoint lane with the same scope wins over the
turn's ticks, otherwise the most recent tick in the turn selects the one current lane; a progress note
naming the lane counts while its matching checkpoint lane is lead-owned. A ticked lane that is not
selected is still current work and requires its own tagged worker. It SHALL suppress a heading matched to a
running checkpoint lane with an unmet dependency or an explicit `blocked` state. A `serial` tail is
excluded only under the tail rule. The gate SHALL fail open on an unreadable `tasks.md`, a plan without level-2 headings, and a
lane without owned paths.

#### Scenario: Gate fires on an implementation turn

- **WHEN** a turn ticks a task or changes implementation files and leaves an unassigned non-serial lane with owned paths
- **THEN** the gate reports that lane with its owned paths and the exact worker or serial-tail call

#### Scenario: Lane is reported

- **WHEN** the turn ticks the last task of lane A and lane B is the only remaining unchecked lane
- **THEN** the gate reports lane B with its owned paths and the exact worker or serial-tail call

#### Scenario: Conflicting tick keeps the running lead lane current

- **WHEN** the turn ticks a task in lane B while lane A runs as the lead-owned checkpoint lane
- **THEN** lane A is the one current lane and lane B is still reported with its exact worker or serial-tail call

#### Scenario: Tagged worker assigns the lane

- **WHEN** a successful start carries exactly one `lane-tag: <change>#<n>` for that lane in its name or description, the worker is live, and the fingerprint matches
- **THEN** that lane is assigned for this session and is not reported again

#### Scenario: Owner rule is checkpoint-only

- **WHEN** the plan-level gate reads a lane heading with no owner field
- **THEN** it makes no ownership refusal and the checkpoint gate enforces the one-lead limit

#### Scenario: A lead lane before its first tick is current

- **WHEN** the lead edits its one lane and a running checkpoint lane with the same scope is lead-owned, but no task is ticked
- **THEN** the plan gate does not force a worker for that lane, while a second independent lane still requires one

#### Scenario: A worker-owned note does not make it current

- **WHEN** a progress note names a worker-owned lane while the lead lane is current
- **THEN** the worker-owned lane still requires its tagged worker

#### Scenario: A blocked checkpoint lane is not dispatched

- **WHEN** the current checkpoint lane matching a heading has an unmet `blockedBy`
- **THEN** the plan gate suppresses the worker call until the blocking lane completes

#### Scenario: One worker does not assign a sibling lane

- **WHEN** a tagged worker assigns lane A and lane B remains unassigned
- **THEN** the gate reports lane B with its own tagged worker call

#### Scenario: Serial note assigns the lane

- **WHEN** a `note` action with a serial reason names a `resource:` entry shared with another currently runnable lane
- **THEN** that lane is serial for this session and leaves the other resource-independent lanes gated

#### Scenario: Plain serial note does not assign

- **WHEN** a `note` action names a serial reason without a shared `resource:` entry
- **THEN** the gate does not treat the lane as serial

#### Scenario: Path overlap offers only an observable remedy

- **WHEN** two plan headings overlap in owned paths, including a recursive `src/**` scope covering `src/file.ts`
- **THEN** the gate asks to merge them into one heading; the checkpoint gate is the only place that offers `blockedBy`, a shared `resource:` does not resolve overlapping writes, and `src/**` vs `src2/file.ts` is disjoint

#### Scenario: Code lane checkout is named

- **WHEN** the gate reports a runnable `mode: write` lane
- **THEN** the call it prints carries a `cwd` that resolves to a distinct worktree root outside the lead's tree

### Requirement: Task lanes and the serial tail

The engine SHALL read lanes from `tasks.md`: a lane MUST be the numbered tasks under the nearest
preceding level-2 heading, a task before the first heading MUST belong to an untitled lane, and a
lane's owned paths MUST be the backticked path-like segments of its heading; `mode:` and `resource:`
entries are metadata, not owned paths. A `serial` heading is the plan tail
only when it is the last level-2 heading and names a `resource:` entry; it is excluded while any
earlier non-serial lane still has unchecked tasks, including one whose child exited unfinished. The
tail's exclusion is positional and independent of a resource note: an earlier lane that drops the
resource but remains unfinished still holds the tail. Once every predecessor is complete, the
unchecked tail is eligible and the session's tick makes it current. A resource-based note on a middle
lane is revalidated against its current peers and is a separate rule. A `serial` heading in the middle
or without a resource remains gated.

#### Scenario: Serial tail excluded

- **WHEN** the last heading names `serial` and a `resource:` entry, and an earlier non-serial lane still has unchecked tasks
- **THEN** the trigger reports nothing for the tail

#### Scenario: Tail becomes eligible

- **WHEN** every earlier non-serial lane is complete and the tail still has unchecked tasks
- **THEN** the unchecked tail is eligible and is current once the session ticks it

#### Scenario: Bare serial heading is gated

- **WHEN** two independent writable lanes in the middle contain `serial` but name no shared `resource:` entry
- **THEN** both remain gated and a worker is required

#### Scenario: Change without lane headings

- **WHEN** the change's `tasks.md` has no level-2 headings
- **THEN** the trigger reports nothing

### Requirement: Lane-assignment fan-out gate

For a change attributed to the current session with at least one non-serial lane in the plan, the gate
SHALL report unassigned non-serial lanes with unchecked tasks that are not current, assigned, serial,
or complete. A lane is satisfied by a tagged worker start for that lane or by a matching serial
resource tail. A change with exactly one non-serial lane SHALL report it, and the gate MUST fail open
on an unreadable plan.

#### Scenario: Unassigned lane on an implementation turn

- **WHEN** a turn that ticked a task or changed implementation files leaves a non-serial lane with unchecked tasks unassigned and outside the current lanes
- **THEN** the gate reports the lane with the exact calls

#### Scenario: Completing one lane leaves another

- **WHEN** the turn ticks the last task of lane A and lane B is the only remaining unchecked lane
- **THEN** the gate reports lane B

#### Scenario: A single non-serial lane is reported

- **WHEN** the plan has exactly one non-serial lane and it is unassigned with an unchecked task
- **THEN** the gate reports that lane instead of reporting nothing

#### Scenario: Another session owns the work

- **WHEN** a different session completed, assigned, or serialized a lane
- **THEN** that evidence does not settle this session's gate

### Requirement: Lane assignment state

The engine SHALL keep a session-scoped assignment for each lane: `assigned` after a start with a live
handle, the exact tag, the matching fingerprint, and a distinct root for a `mode: write` lane; `serial`
after a matching serial resource tail; and current for the turn's most recent tick, a lead-owned
checkpoint lane with the same scope, or a progress note naming a lead-owned lane; at most one lead lane
is current under the owned lane-assignment gate. A serial assignment SHALL be
revalidated against current peers. A write start for an exited worker, a renamed heading, a
subdirectory, or a reused write root MUST NOT assign; two read lanes may share the lead root. The
first valid write start retains its root; a later or concurrent write start on that root is reported.
The lane key and fingerprint are captured before dispatch and carried with the start-call identity, so
a heading renamed while the call is pending leaves the replacement unassigned.

#### Scenario: Tagged worker assigns one lane

- **WHEN** a successful start contains one exact plan tag for a lane, the worker is live, and the fingerprint matches
- **THEN** only that lane becomes assigned

#### Scenario: Serial note is revalidated

- **WHEN** a middle-lane serial note named `resource:stand` and the only peer naming the stand completes or drops it while the noted lane remains unchecked
- **THEN** the note no longer serializes that middle lane and the gate reports it

#### Scenario: Subdirectory cwd does not assign

- **WHEN** a write lane's tagged start uses a `cwd` that is a subdirectory of the lead's tree
- **THEN** the lane stays unassigned and the gate reports it

#### Scenario: Shared sibling cwd does not assign

- **WHEN** lane A is assigned a write root and a later write start for lane B reuses that root
- **THEN** lane B is not assigned, lane A keeps its assignment, and lane B is reported

#### Scenario: Two read lanes share the lead root

- **WHEN** two read lanes are both tagged and started on the lead's root
- **THEN** both remain assigned and neither is reported for the shared root

#### Scenario: Concurrent root collision

- **WHEN** two starts for two lanes race for one root
- **THEN** the first recorded start keeps its lane and the second lane is reported

#### Scenario: Exited worker does not stay assigned

- **WHEN** the child that carried the tag has exited before the close
- **THEN** the lane is unassigned and reported

#### Scenario: Two tags assign nothing

- **WHEN** a start's name or description carries two tags
- **THEN** no lane becomes assigned

#### Scenario: Untagged worker does not count

- **WHEN** a successful worker starts without the lane tag
- **THEN** no lane becomes assigned and the gate still reports unassigned lanes

#### Scenario: Renamed lane

- **WHEN** a lane title changes and the fingerprint differs, even at the same position
- **THEN** the old assignment is ignored and the renamed lane is unassigned

#### Scenario: Read lane shares the root

- **WHEN** a lane declares `mode: read`
- **THEN** its worker may use the lead's root

#### Scenario: New-file lane is write

- **WHEN** a heading owns only a new file path, including a root-level filename such as `CHANGELOG.md`, and names no mode
- **THEN** it is write-scoped and its worker needs a distinct root

### Requirement: Lane-assignment steer payload

The gate MUST steer with each unassigned lane's title, owned paths, one ready worker call carrying
`lane-tag: <change>#<n>` in its name or description, a distinct worktree `cwd` for a write lane, and,
only when another runnable lane names the same resource, a per-lane note call for a serial decision;
a lone independent lane gets its worker call alone. The calls follow a root-anchored checkpoint
commit. For a write lane the worker call MUST require its own sibling worktree and branch; a read
lane uses the lead's root and requires no checkout. The call MUST forbid ticking `tasks.md`, and the
payload MUST NOT contain a machine path.

#### Scenario: Only unassigned lanes are listed

- **WHEN** the gate steers while some lanes are already assigned, serial, current, or complete
- **THEN** the payload lists only the unassigned lanes

#### Scenario: Checkpoint precedes workers

- **WHEN** the gate renders the payload
- **THEN** a commit command appears before the worker calls

#### Scenario: Ignored change directory

- **WHEN** the change directory matches a Git ignore rule
- **THEN** the checkpoint command force-adds that directory before committing

#### Scenario: Worktree cwd is printed

- **WHEN** the gate renders a worker call for a `mode: write` lane
- **THEN** the call carries a `cwd` outside the lead's tree

#### Scenario: Exact tag is printed

- **WHEN** the gate renders a worker call
- **THEN** its name or description carries exactly one plan tag for that lane

### Requirement: Worker-assigned checkpoint lanes

When a task lane is assigned to a tagged worker, a `continue` checkpoint lane covering that work MUST
name an owner other than `lead`, and a bottleneck whose targets fall inside that lane MUST use
`worker_start` or `user_decision`. A start recorded before the checkpoint SHALL satisfy the lane's
per-lane evidence while the worker is live and the lane key matches; it MUST NOT satisfy the accepted
`worker_start` remedy, which requires a later start carrying the checkpoint and bottleneck ids, so a
checkpoint that relies on the earlier start uses a later `worker_start` carrying both ids or an
applicable `user_decision`; `lead_action` is allowed only for a distinct lead-owned bottleneck whose
targets are outside the worker lane. The gate SHALL steer when the checkpoint lane is missing or
`lead`-owned, or when such a target uses `lead_action`. An unreadable checkpoint or lane plan fails
open.

#### Scenario: Worker lane is bound

- **WHEN** a task lane was assigned to a tagged worker and the matching checkpoint lane is owned by a worker
- **THEN** the checkpoint lane passes and the bottleneck owner rule applies to its owner

#### Scenario: Missing assigned lane is refused

- **WHEN** a task lane was assigned to a tagged worker and no checkpoint lane covers it
- **THEN** the turn close is refused and the steer names the missing lane

#### Scenario: Lead action inside a worker lane is refused

- **WHEN** a `continue` bottleneck target falls inside a worker-assigned lane and the action is `lead_action`
- **THEN** the turn close is refused and the steer names `worker_start` or `user_decision`

#### Scenario: Earlier start satisfies the lane assignment

- **WHEN** the tagged worker started before the checkpoint, is still live, and the lane key and fingerprint match
- **THEN** the checkpoint close accepts it as the lane's assignment and does not demand a second worker for the lane

#### Scenario: Earlier start does not satisfy a worker remedy

- **WHEN** the checkpoint names a `worker_start` bottleneck on the lane assigned by an earlier live start
- **THEN** the accepted remedy still requires a start after the checkpoint carrying both ids, and the steer names only that start

#### Scenario: Key mismatch does not satisfy

- **WHEN** the checkpoint lane id differs from the worker's exact plan tag
- **THEN** the start does not satisfy the close and the steer names the key
