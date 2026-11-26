# Design

## Context

See `proposal.md` for motivation. The relevant current state:

- The lane steer creates sibling checkouts with raw Git (`git worktree add ../wt-<change>-<n> -b
  lane-<change>-<n>`) and never registers them with a host service.
- DSH's `worktrees` service reclaims only its own `.agents/worktrees/**` checkouts, only on Session
  archive, and keeps the branch.
- The OpenSpec panel proves the right-sidebar pattern: a tab type registered through
  `sidebarRightTabs`, a body in `sidebar.right.pane.tab`, a guide entry on the Start page, and
  workspace resolution from a live session id on Host Fetch routes.
- `.dsh/` is gitignored, so a per-workspace report store needs no storage service.

## Goals / Non-Goals

**Goals:**

- One place that owns the lifecycle of every linked worktree of a workspace, regardless of who created
  it, with Git as the source of truth.
- Automatic removal that is safe by construction: merged, clean, no `--force`, branch preserved.
- A visible, persistent record of every sweep decision, and a manual delete path for unfinished work.
- A panel that fits the existing right-sidebar surface and needs no DSH core change.

**Non-Goals:**

- Worktree sizes, branch deletion, notifications, a settings page, or a per-worktree diff viewer.
- Replacing DSH's `.agents/worktrees` archive cleanup or the lane steer.
- Cross-repository management; the panel always works on the session workspace's repository.

## Decisions

### One new bundle

`@dsh-setup/plugin-worktrees` ships a Host half and a Client half. Alternatives: extend
`plugin-workflows` (couples a process engine to maintenance and makes the panel unavailable without a
workflow run), extend `plugin-openspec` (unrelated capability), or an OS scheduler plus a script (no
DSH report, OS-specific state). A separate bundle keeps install, disable, and rollback independent and
matches the repository's plugin-per-feature shape.

### Git is the inventory

The Host reads `git worktree list --porcelain` plus per-worktree status, merge-base, and log. No
plugin-owned registry is authoritative: lane creation bypasses the host, and existing checkouts
predate the plugin. A registry could exist only as a cache and would add invalidation risk for no
benefit.

The status read is `git status --porcelain=v1 --untracked-files=all` with bounded output, because a
repository setting such as `status.showUntrackedFiles=no` otherwise hides untracked files from both
the removal decision and the confirmation fingerprint. A timeout or a truncated read makes the
worktree unsafe: it is kept and reported, never removed. The inventory also lists detached checkouts.

### Derived status, not stored state

Every read recomputes `merged`, `clean`, `unmergedCommits`, `uncommittedFiles`, `lastActivity`, and
the derived status. Nothing but sweep reports is persisted, so a worktree changed outside DSH is
reflected on the next read. The statuses are `merged`, `unmerged`, `modified`, `stalled`, `in use`,
`locked`, `dsh-owned`, `detached`, `unknown-base`, and `manual`; `merged` means the auto path would
remove it now. Last activity is the newest of the branch's last commit time and the modification times
of the checkout's changed paths; the panel and `staleDays` read that value. The `minIdleMinutes`
window compares that value with the checkout's creation time, so a freshly created checkout at an old
commit stays protected for the window.

### Default scope is lane worktrees

Automatic removal defaults to `autoRemove: managed` (branch prefix `lane-`). A manual worktree can
contain ignored local files (`.env`, a local database) that `git worktree remove` deletes silently,
while a lane worktree is agent-created, reproducible, and fully represented by its branch. `all` is a
one-line opt-in for owners who want every merged and clean checkout reclaimed.

### Stalled work is escalated, never deleted automatically

A worktree that is not safely removable becomes `stalled` after `staleDays` of inactivity. The sweep
keeps it and the panel offers an explicit delete with a confirmation that lists the commits and files.
No configuration makes an automatic sweep remove an unmerged or dirty worktree; the only path to that
deletion is an owner action through the panel.

### Protection is permanent or advisory

Protections split into two classes. Permanent protections refuse every removal, including a confirmed
manual delete: the primary checkout, DSH-owned `.agents/worktrees/**` checkouts, Git-locked worktrees,
workflow review snapshots (detached ones included), and a candidate whose canonical directory contains
any other registered worktree or any Git checkout of another repository, protected or not, including
one under an ignored directory; a containment check that cannot finish keeps the candidate. Advisory
protections block automatic removal but leave the explicit manual path with its confirmation: an agent
executing a turn in this Host, the `minIdleMinutes` window, a detached checkout, and the `managed`
scope for manual worktrees.

### In-use protection

A lane worker is registered in the parent workspace while it works in a freshly created sibling
checkout, and a tagged worker start records lane ownership only in Host memory, so no run record is a
reliable in-use signal. The protection is therefore the running agent itself: a live agent (an agent
executing a turn in the workspace) keeps every lane checkout of that workspace, while a cataloged but
idle session does not. The signal is the sweeping Host's own `agents` service, so a turn in a
different Host process is invisible and two Hosts sharing a repository do not coordinate automatic
removal (see Risks). A workspace becomes a sweep target when a live agent first identifies it and
stays a target for the Host lifetime after that agent ends; an on-demand sweep for a workspace no
live agent has identified runs once without enrolling it in the schedule. Further advisory
protections: a checkout younger than `minIdleMinutes`, and, outside the automatic path, the manual
confirmation.

### Detached checkouts are kept by sweeps

Git lists detached worktrees, and this repository creates them (`worktree add --detach` for review
snapshots). A detached checkout has no branch that preserves its commits after `worktree remove`, so
the inventory reports it as `detached` with its commits. A sweep never removes it; a manual delete
requires the unsafe confirmation, except for a workflow review snapshot, which is permanently
protected.

### Report store

Each sweep attempts one report write to `.dsh/worktrees/reports/<YYYYMMDDTHHMMSSmmmZ>.json` with `at`,
`trigger`, `base`, and the `removed`, `kept`, and `failed` arrays. One report root per Git common
directory is `<primary checkout>/.dsh/worktrees/reports/`, directly under the canonical primary
checkout, so no OpenSpec ancestor is required and two independent repositories below one OpenSpec
project never share a report root. It is independent of session registration order, so a restart
cannot move the history. Before writing or pruning, the Host resolves the canonical report directory
and refuses to touch it unless it stays inside that primary checkout; a junction or symlink that
escapes it is not followed. Pruning removes only regular files it recognizes as reports (the
timestamp pattern) inside that canonical directory. A report write failure never changes a removal
decision: it is logged, the sweep result is still returned to a panel that asked, and the Host keeps
the latest failure in memory per repository for the Host lifetime and exposes it through the
`reports` route, so a background sweep's failure reaches the Report segment. The full timestamp is
kept in `at`, so the filename stays valid on Windows. When the repository has no checkout-backed
primary checkout (a linked worktree of a bare repository), the store writes and prunes nothing and
surfaces the write failure through the existing in-memory path.

### Route and panel shape

Five Host routes resolve the workspace from a live session id exactly as the OpenSpec routes do:
`list`, `detail`, `reports`, `sweep`, and `remove`. A path received from the Client is matched against
a freshly read inventory before any worktree command runs; the Client never supplies a path that is
used directly. Registration is deferred through `ctx.inject`, so a Web host that provides
`connection`, `agents`, or `workingDirectory` after the row mounts still registers the routes once.
The panel registers one tab type with a guide entry and two segments; it follows the OpenSpec panel's
locale, slot, and primitive-component pattern.

### Triggers

After every sweep the plugin recomputes the next local calendar occurrence of `sweepAt` and schedules
one timer for it, rather than using a fixed 24-hour interval, so a daylight-saving change does not
move the sweep off the configured local time. A nonexistent local time moves to the first valid local
minute after it that day, and a repeated local time uses its first occurrence. A startup catch-up
sweep runs shortly after mount; `Sweep now` calls the same
sweep, and for a workspace no live agent has identified it runs once without enrolling the workspace
in the schedule. A per-workspace in-flight guard makes concurrent triggers return "already running"
instead of overlapping. Discovery has no global registry: at mount the plugin enumerates the live agents through
`agents` and `workingDirectory`, and later agents are watched through the same services. Session
directories that share a Git common directory are one sweep with a durable report root (see Report
store); a workspace stays a target for the Host lifetime after its last agent ends. A workspace never
identified by a live agent is not swept. A turn-end trigger was considered and deferred: it makes
removal timing less predictable, and the daily sweep plus the manual action cover merges within a day.

### Deletion re-check

The sweep plans from a snapshot but re-evaluates every eligibility condition immediately before each
`git worktree remove`: merge state, a complete status read (including `assume-unchanged` and
`skip-worktree` verification), the live agent, the `minIdleMinutes` window, lock state, the protected
paths, detached checkouts, base availability, and containment (a candidate whose canonical directory
contains any other registered worktree, protected or not, is kept). A worktree that changed in any of
those dimensions between planning and removal fails safe. When neither `main` nor a branch of the primary checkout
resolves (a detached primary), ancestry is unavailable: the inventory stays visible with
`unknown-base`, and every ancestry-dependent removal is refused. A populated submodule is opaque to
the top-level status, so an automatic removal refuses it and a forced manual delete is refused unless
the submodule's files are recursively inventoried and fingerprinted. A tracked file marked
`assume-unchanged` or `skip-worktree` can also differ from the index without appearing in
`git status`; the reader checks `git ls-files -v`, and when such a path's content cannot be verified
against the index the worktree is kept and a forced delete is refused.

A Client delete always re-lists, re-derives the status, and applies the permanent protections before
it looks at any confirmation: the main checkout, DSH-owned paths, locked worktrees, workflow review
snapshots (detached ones included), and a worktree containing any other registered worktree are
refused outright. A confirmed unsafe delete carries a Host-computed fingerprint of the head, the
branch or detached state, the commits outside the base branch, and the content digests of every
changed, staged, and untracked file; a new path, new content, another commit, a changed head, or a
detach invalidates it. The Host recomputes the fingerprint and refuses a mismatched confirmation with
the fresh payload instead of force-deleting content the owner never saw. Ignored files are not part of
the status read or the fingerprint: they are removed with the checkout, which the default `managed`
scope limits to lane worktrees.

## Risks / Trade-offs

- A cold (non-live) Session whose old working directory is a lane worktree loses that directory after
  removal. → Accepted for lane worktrees: commits are in the base branch, the branch remains, and the
  report records the removal. A live agent keeps every lane checkout of its workspace.
- Automatic lane removal waits until no agent is running a turn in the workspace, so a machine that
  keeps a long worker busy may delay a lane sweep. → Accepted: the worker keeps its lanes, its branch
  and commits survive either way, and the manual delete path stays available.
- A lane worker between turns is protected only by the `minIdleMinutes` window. → The branch and its
  commits remain; the report names the removal.
- A populated submodule is never removed automatically and refuses a forced manual delete until it is
  recursively inventoried. → Accepted: the top-level status cannot prove the submodule's contents.
- A report write failure leaves no record of a removal that still happened. → The Host keeps the
  latest failure in memory for the Host lifetime, and the panel shows it; a restart has no report for
  that sweep.
- A squash or rebase merge makes a branch look unmerged. → It becomes `stalled`, not deleted; the
  owner can delete it manually.
- Windows can refuse removal while a process holds a file. → Recorded as `failed` with Git's message;
  no retry loop.
- A turn running in a second Host process is invisible to the sweeping Host's `agents` service, so an
  automatic sweep can remove an otherwise eligible lane while another Host works in it. → Accepted:
  the live-agent view is Host-local; run one Host per repository or use the manual path.
- Ignored files are removed with the checkout. → The default scope limits this to agent-created lane
  worktrees; the confirmation lists the uncommitted files, while ignored files are not part of the
  status read and are not listed.
- A missed scheduled sweep while the Host is closed. → The startup catch-up runs one sweep and the
  report shows the actual trigger.
- Multiple registered workspaces sweep independently; the same repository registered twice is deduped
  by its Git common directory.

## Migration Plan

1. Land the package, fragment, defaults, docs, generated setup tree, and tests; `pnpm gen` and `pnpm
   build` produce the committed artifacts.
2. Install the setup; the plugin row mounts with `autoRemove: managed`. The first startup sweep
   reclaims whatever merged and clean lane worktrees the owner's workspace holds at install time; the
   required acceptance (task 6.2) runs against a seeded temporary repository, not that live inventory.
3. Rollback: disable or remove the plugin row; it owns no checkout and writes only its reports under
   `.dsh/worktrees`, which remain readable.
