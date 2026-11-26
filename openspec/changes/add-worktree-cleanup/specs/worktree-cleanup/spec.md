# Spec Delta

## Purpose

Reclaims disk space from finished Git worktrees safely and gives the owner one place in DSH to see
which worktrees exist, what is not merged, and what each sweep removed or kept.

## ADDED Requirements

### Requirement: Worktree inventory

The Host SHALL list every linked Git worktree of the session workspace with its branch, creation
time, last activity, merge state into the base branch, uncommitted file count, derived status, and the
reason for that status. A detached checkout SHALL be listed with the `detached` status and its
commits. When neither `main` nor a branch of the primary checkout resolves, every worktree SHALL be
listed as `unknown-base` with ancestry unavailable. The primary checkout SHALL NOT be offered as a
removable worktree.

#### Scenario: Inventory names every linked worktree

- **WHEN** the panel opens for a workspace with linked worktrees
- **THEN** each linked worktree appears once with branch, creation time, last activity, and status,
  and the primary checkout is not offered for removal

#### Scenario: No base branch resolves

- **WHEN** the primary checkout is detached and the repository has no `main` branch
- **THEN** the inventory lists every worktree as `unknown-base`, and ancestry-dependent removals are
  refused with that reason

### Requirement: Safe automatic removal

A sweep SHALL remove a linked worktree only when every commit of its branch is reachable from the base
branch and the checkout has no uncommitted or untracked files. The cleanliness read SHALL request
every untracked path explicitly, so a repository setting such as `status.showUntrackedFiles=no`
cannot hide one, and a timed-out or truncated read SHALL make the worktree unsafe. A populated
submodule SHALL be treated as unsafe, because the top-level status does not expose its contents. A
tracked file marked `assume-unchanged` or `skip-worktree` SHALL be verified against the index before
the read counts as complete; when its content cannot be verified, the worktree is unsafe. The sweep
SHALL re-check every condition immediately before each removal, MUST NOT pass `--force`, and MUST
leave the branch and its commits in place.

#### Scenario: Merged and clean

- **WHEN** a lane worktree is merged into the base branch and `git status` reports nothing
- **THEN** the scheduled sweep removes the checkout and the branch remains

#### Scenario: Unmerged or dirty

- **WHEN** a worktree has commits outside the base branch or any uncommitted file
- **THEN** the sweep keeps it and records the reason in the report

#### Scenario: Repository setting hides untracked files

- **WHEN** the repository sets `status.showUntrackedFiles=no` and the checkout holds an untracked file
- **THEN** the sweep still sees the file, keeps the worktree, and the confirmation names it

#### Scenario: Incomplete status read

- **WHEN** the status command times out or its output is truncated
- **THEN** the worktree is kept and the report names the incomplete read

#### Scenario: Populated submodule

- **WHEN** a merged and clean checkout contains a populated submodule
- **THEN** the sweep keeps it, and a forced delete is refused unless the submodule's files are
  recursively inventoried and fingerprinted

#### Scenario: Flagged tracked file edited

- **WHEN** a tracked file marked `assume-unchanged` differs from the index and its content cannot be
  verified
- **THEN** the worktree is kept and a forced delete is refused

### Requirement: Bounded automatic scope

Automatic removal SHALL be limited to lane worktrees, identified by the `lane-` branch prefix, by
default. The configuration SHALL accept `managed`, `all`, and `off`: `all` also permits manual
worktrees, and `off` disables automatic removal.

#### Scenario: Manual worktree kept by default

- **WHEN** a user-created worktree is merged and clean under the default `managed` scope
- **THEN** the sweep keeps it and the panel offers manual deletion instead

#### Scenario: Owner widens the scope

- **WHEN** the configuration sets `autoRemove` to `all`
- **THEN** any merged and clean linked worktree becomes eligible for automatic removal

#### Scenario: Owner disables automatic removal

- **WHEN** the configuration sets `autoRemove` to `off` and a merged and clean lane worktree exists
- **THEN** the startup and scheduled sweeps keep it, the report names the disabled scope, and no
  `git worktree remove` runs

### Requirement: Idle escalation

The Host SHALL derive last activity from the newest of the branch's last commit and the modification
times of the worktree's changed paths. A worktree that is not safely removable and has no activity for
`staleDays` days SHALL be marked stalled. A sweep MUST NOT remove a stalled worktree; only an explicit
owner action through the panel may delete it. The `minIdleMinutes` window compares the checkout's
creation time with last activity, so a freshly created checkout at an old commit stays advisory-
protected for the window.

#### Scenario: Stalled worktree is reported

- **WHEN** an unmerged worktree has no activity for the configured stale period
- **THEN** it is listed as stalled, the scheduled sweep keeps it, and the report names the stalled
  reason

#### Scenario: Stalled worktree is never deleted automatically

- **WHEN** a scheduled sweep runs while a stalled worktree exists
- **THEN** the worktree remains and the panel offers manual deletion only

### Requirement: Unsafe deletion confirmation

Deleting a worktree that is not safely removable SHALL require explicit confirmation bound to a
Host-computed fingerprint of its head, its branch or detached state, its commits outside the base
branch, and content digests of every changed, staged, and untracked file, computed from a complete
status read. The confirmation SHALL name those commits and files. A confirmed request with a stale
fingerprint SHALL be refused with refreshed details, and only a confirmed unsafe deletion MAY pass
`--force` while the branch MUST remain.

#### Scenario: Unconfirmed unsafe delete refused

- **WHEN** a delete request for an unmerged or dirty worktree has no confirmation
- **THEN** nothing is removed and the refusal names the commits and files that would be lost

#### Scenario: Worktree changed after the confirmation

- **WHEN** a confirmed deletion arrives after the worktree gained another uncommitted file
- **THEN** the Host refuses it, refreshes the confirmation payload, and removes nothing

#### Scenario: Existing file edited after the confirmation

- **WHEN** a confirmed deletion arrives after a file already listed as modified changed content again
  without a new path or commit
- **THEN** the Host refuses it, refreshes the confirmation payload with the new content digest, and
  removes nothing

#### Scenario: Detached after the confirmation

- **WHEN** a confirmed deletion arrives after the checkout detached at the same commit and its branch
  was removed
- **THEN** the Host refuses it, refreshes the confirmation payload, and removes nothing

### Requirement: Persistent sweep report

Every sweep SHALL attempt one report write under `.dsh/worktrees/reports/` recording its trigger,
time, and the removed, kept, and failed worktrees with the reason for each, using a Windows-safe
timestamp filename. One report root per Git common directory SHALL be
`<primary checkout>/.dsh/worktrees/reports/`, independent of session order and without requiring an
OpenSpec ancestor. The Host SHALL write and prune only when the canonical report directory resolves
inside that primary checkout, SHALL prune only recognized regular files, and SHALL retain the last 14
reports across restarts. When the repository has no checkout-backed primary checkout (a linked
worktree of a bare repository), the Host SHALL write and prune nothing and SHALL expose the
report-write failure. A failed write SHALL be logged, SHALL NOT change a removal decision, and the
Host SHALL keep the latest failure in memory for the Host lifetime and expose it through the
`reports` route.

#### Scenario: Report survives a restart

- **WHEN** the Host restarts after a sweep removed a worktree
- **THEN** the Report segment still shows that sweep and its reason

#### Scenario: Report directory escapes the workspace

- **WHEN** `.dsh/worktrees/reports/` resolves outside the workspace through a junction or symlink
- **THEN** the Host writes nothing, prunes nothing, and the panel shows the refusal

#### Scenario: Bare repository has no report root

- **WHEN** the session workspace is a linked worktree of a bare repository with no primary checkout
- **THEN** the Host writes and prunes no report and surfaces the report-write failure

#### Scenario: Report write fails

- **WHEN** a background sweep's report write fails and an eligible worktree exists
- **THEN** the removal still happens, the failure is logged, and opening the panel later shows the
  failure through the in-memory record

### Requirement: Protected worktrees

Permanent protections MUST refuse every removal, including a confirmed manual delete: the primary
checkout, a checkout under `.agents/worktrees/`, a Git-locked worktree, a workflow review snapshot
under `.dsh/workflows/snapshots/` (detached ones included), and a worktree whose canonical directory
contains any other registered worktree or any Git checkout of another repository, protected or not,
including one under an ignored directory. A containment check that cannot finish SHALL keep the
worktree. Advisory protections SHALL block automatic removal only, leaving the explicit manual path
with its confirmation: an agent running a turn in the workspace in this Host, a checkout inside the
`minIdleMinutes` window, and a detached checkout. The sweep SHALL re-evaluate every protection
immediately before each removal. The live-agent signal is the sweeping Host's own view; a turn that
runs in a different Host process is not visible, so a multi-Host setup does not coordinate automatic
removal.

#### Scenario: Live agent protects its workspace

- **WHEN** an agent is running a turn in the workspace and a lane worktree is merged and clean
- **THEN** the sweep keeps it and names the live agent as the reason

#### Scenario: Session starts using a planned worktree

- **WHEN** a session starts using a planned worktree after the sweep planned its removal
- **THEN** the removal is skipped and the report names the live session

#### Scenario: Snapshot nested inside a lane worktree

- **WHEN** a merged and clean lane worktree contains a review snapshot under its ignored `.dsh/` tree
- **THEN** the sweep keeps the lane worktree and the report names the contained protected checkout

#### Scenario: Ordinary dirty checkout nested inside a parent

- **WHEN** a merged and clean parent contains an older dirty ordinary linked checkout under an ignored
  directory and `autoRemove` is `all`
- **THEN** the sweep keeps the parent, the child's edited file survives, and a confirmed delete of the
  parent is refused

#### Scenario: Another repository nested under an ignored directory

- **WHEN** a merged and clean parent contains an independent repository's dirty working tree under an
  ignored directory
- **THEN** the sweep keeps the parent, the child's edited file survives, and a confirmed delete of the
  parent is refused

#### Scenario: Confirmation cannot override a permanent protection

- **WHEN** a confirmed delete names a workflow review snapshot, including a detached one
- **THEN** the Host refuses it even with a matching confirmation and removes nothing

#### Scenario: Detached checkout

- **WHEN** a detached checkout has no branch that preserves its commits
- **THEN** a sweep keeps it, and a manual delete requires the unsafe confirmation

### Requirement: Worktrees panel

The plugin SHALL register a right-sidebar tab type with a Start-page guide entry. The tab SHALL provide
a `Worktrees` segment listing the inventory and a `Report` segment listing recent sweeps. Opening a
worktree row SHALL show its commits outside the base branch and its uncommitted files.

#### Scenario: Open a worktree row

- **WHEN** the owner opens a row for an unmerged worktree
- **THEN** the panel lists the commits not in the base branch and the uncommitted files

### Requirement: Delete re-validation

A delete request SHALL be checked against a freshly read inventory. The Host MUST apply every
permanent protection before it evaluates any confirmation, MUST refuse an unknown path, a permanently
protected worktree, an ancestry-dependent worktree whose base is unavailable, and an unsafe worktree
without explicit confirmation, and MUST NOT remove any path that is not a linked worktree in that
fresh inventory.

#### Scenario: Unknown path refused

- **WHEN** a delete request names a path that is not a linked worktree in the current inventory
- **THEN** the Host refuses it and removes nothing

#### Scenario: Base unavailable refuses ancestry deletion

- **WHEN** the primary checkout is detached, no base resolves, and a delete needs the commits outside
  the base branch
- **THEN** the Host refuses it and explains that ancestry is unavailable

### Requirement: Configurable sweep schedule

The plugin SHALL register its routes and schedule when the required Host services become available,
not only when the row mounts, and SHALL enumerate the live agents once at mount. A workspace becomes a
sweep target when a live agent first identifies it and SHALL stay a target for the Host lifetime after
that agent ends; a workspace never identified is not swept, and an on-demand sweep for such a
workspace SHALL run once without enrolling it in the automatic schedule. It SHALL sweep at the configured local
time (default 04:00), once shortly after a workspace becomes a target, and on demand from the panel.
Session directories that share a Git common directory SHALL be one sweep with one report root per Git
common directory: `<primary checkout>/.dsh/worktrees/reports/`, independent of session order. After
each sweep it SHALL recompute the next local calendar occurrence of `sweepAt`, not use a fixed
interval. A
nonexistent local time SHALL move to the first valid local minute after it that day; a repeated local
time SHALL use its first occurrence. Configuration: `staleDays` (default 7), `sweepAt` (default
04:00), `autoRemove` (default `managed`), `minIdleMinutes` (default 15).

#### Scenario: Startup catch-up

- **WHEN** the Host starts after the scheduled time has passed
- **THEN** one sweep runs and its report records the startup trigger

#### Scenario: Startup without a live agent

- **WHEN** the Host starts and a workspace has never been identified by a live agent
- **THEN** no sweep runs for it, and its catch-up runs when the first agent identifies it

#### Scenario: Target persists after the agent ends

- **WHEN** the last agent in a workspace ends and the scheduled time arrives
- **THEN** the sweep still runs for that workspace, so a merged and clean lane can be removed

#### Scenario: Services arrive after mount

- **WHEN** a Web host provides `connection`, `agents`, or `workingDirectory` after the plugin row mounts
- **THEN** the routes and the schedule register once, and the first-session catch-up runs exactly once

#### Scenario: Nonexistent local time

- **WHEN** the local timezone skips the `sweepAt` hour on the next local day
- **THEN** the sweep runs at the first valid local minute after `sweepAt` on that day

#### Scenario: Repeated local time

- **WHEN** the local timezone repeats the `sweepAt` hour on the next local day
- **THEN** the sweep runs at the first occurrence and the following sweep still starts at `sweepAt`
