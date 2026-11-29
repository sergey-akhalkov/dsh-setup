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
- A cleanup-first panel that shows each worktree's disk size, creation, merge state, and changed files,
  with bounded diffs available before a decision.
- A vertical workspaces overview with per-workspace sizes and cleanup, replacing horizontal scope tabs.
- A deliberate force-delete path for uncommitted or unmerged work, with the loss named and the branch
  preserved, while an in-use worktree stays locked.
- The change carries its target mockups and treats them as the visual acceptance contract.

**Non-Goals:**

- Deleting a branch, editing files from the diff, or force-deleting a worktree while an agent is
  running a turn in its workspace.
- Notifications, a settings page, or a replacement for DSH's `.agents/worktrees` archive cleanup and
  the lane steer.
- Following symlinks or junctions outside a checkout when measuring sizes or rendering diffs.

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
workflow review snapshots (detached ones included), a candidate whose canonical directory contains
any other registered worktree or any Git checkout of another repository, protected or not, including
one under an ignored directory, and a worktree in a workspace where a live agent is running a turn in
this Host; a containment check that cannot finish keeps the candidate. A turn that starts after a
confirmation is issued also refuses the removal. Advisory protections block automatic removal but
leave the explicit manual path with its confirmation: the `minIdleMinutes` window, a detached
checkout, and the `managed` scope for manual worktrees.

### In-use protection

A lane worker is registered in the parent workspace while it works in a freshly created sibling
checkout, and a tagged worker start records lane ownership only in Host memory, so no run record is a
reliable in-use signal. The protection is therefore the running agent itself: a live agent (an agent
executing a turn in the workspace) makes every lane checkout of that workspace permanently protected,
while a cataloged but idle session does not. The signal is the sweeping Host's own `agents` service, so
a turn in a different Host process is invisible and two Hosts sharing a repository do not coordinate
removal (see Risks). A workspace becomes a sweep target when a live agent first identifies it and
stays a target for the Host lifetime after that agent ends; an on-demand sweep for a workspace no
live agent has identified runs once without enrolling it in the schedule. The live-agent check runs
again after any asynchronous lookup and immediately before a direct remove; a turn that begins after
the confirmation is issued refuses the removal. Further advisory protections: a checkout younger
than `minIdleMinutes`, and, outside the automatic path, the manual confirmation.

### Detached checkouts are kept by sweeps

Git lists detached worktrees, and this repository creates them (`worktree add --detach` for review
snapshots). A detached checkout has no branch that preserves its commits after `worktree remove`, so
the inventory reports it as `detached` with its commits. A sweep never removes it; a manual delete
requires the unsafe confirmation, except for a workflow review snapshot, which is permanently
protected.

### Report store

Each sweep attempts one report write to
`~/.dsh-setup/worktree-reports/<stable repository id>/<YYYYMMDDTHHMMSSmmmZ>.json` with `at`, `trigger`,
`base`, and the `removed`, `kept`, and `failed` arrays. The stable id derives from the enrolled Git
common directory's canonical path and filesystem identity, so session registration order cannot move
the history and two repositories never share a store. The store is machine-local Host state: the Host
writes no report files into a checkout, so no checkout path, junction, or replacement can redirect
publication, pruning, or History reads. Before writing or pruning, the Host re-proves the enrolled
identity and refuses when it cannot be established. Pruning removes only regular files it recognizes
as reports (the timestamp pattern) inside the Host-owned directory. A report write failure never
changes a removal decision: it is logged, the sweep result is still returned to a panel that asked,
and the Host keeps the latest failure in memory per repository for the Host lifetime and exposes it
through the `reports` route, so a background sweep's failure reaches History. The full timestamp is
kept in `at`, so the filename stays valid on Windows. A repository whose identity is unavailable
writes and prunes nothing and surfaces the failure through the existing in-memory path.

### Route and panel shape

Eight Host routes back the panel: `list`, `overview`, `sizes`, `detail`, `diff`, `reports`, `sweep`,
and `remove`. The current-workspace `list` resolves from a live session id. `overview` returns every
workspace known to the Host with a Host-issued workspace identifier, its primary checkout, linked
worktrees, aggregate sizes, and protection counts; it accepts no arbitrary workspace path. `sizes`
starts a measurement for a Host-issued workspace scope. `detail`, `diff`, `reports`, `sweep`, and
`remove` accept the current session or that identifier, so a retained workspace stays addressable
after its last session ends; `Sweep now` is scoped to the selected identifier, and an unknown
identifier is refused. The `diff` response carries the review fingerprint that `remove` consumes when
the complete loss set is verified. A path received from the Client is matched against a freshly read
inventory before any worktree command runs; the Client never supplies a path that is used directly.
Registration is deferred through `ctx.inject`, so a Web host that provides `connection`, `agents`, or
`workingDirectory` after the row mounts still registers the routes once.

The panel registers one tab type with a guide entry. It opens on the current workspace's Worktrees
view by default and exposes `All workspaces` and `History` in the header. It has no `Report` segment
and no horizontal workspace tabs. The target screens are in `mockups/`: `worktrees-c-cleanup.png`
(current workspace), `worktrees-c-workspaces.png` (overview), `worktrees-d-diff.png` (review and
force), and `worktrees-review-sheet.png` (cleanup preview). The HTML and shared CSS in the same
folder are the source of those images.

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
the status read or the fingerprint: they are removed with the checkout. The `managed` scope limits
only automatic sweeps; a manual or force confirmation can remove a manual worktree, and its copy
states that ignored files are omitted from the list and will also be deleted.

### Disk usage

The Host measures a linked checkout by walking it without following symlinks or junctions, summing
file sizes with the scan stopping at a bounded file count, elapsed time, the first protected path it
cannot read, or another registered checkout root. The last stop gives every file one owner: a parent
does not count a nested checkout's files, and the linked total counts each file once. A stopped or
failed scan reports the size as partial with the measured time and a reason; it never reports zero.
Sizes are cached per Host and repository for a short interval, the overview and list read the cache,
and the `sizes` route starts a new measurement for a Host-issued workspace scope while the last values
stay visible. Per-workspace totals sum linked checkouts only; the primary checkout has its own size
and is never part of a reclaimable total.

Alternatives: scan on every request (too slow for 30+ worktrees), use Git's object count (not disk
usage), or show only `du` output (no partial state). The bounded cached scan is the chosen trade-off.

### Workspaces overview

The Host discovers workspaces from its `agents` and `workingDirectory` services, maps each to its
primary checkout, and dedupes by Git common directory. The `overview` route returns only those
registered workspaces with a Host-issued identifier; it accepts no caller-supplied path. The current
workspace is first, the rest sort by linked size, and a filter appears when the overview holds more
than eight workspaces. The overview owns per-workspace `Clean up…` and the global `Review all…`;
opening, reviewing, or cleaning a row uses its identifier, so a workspace retained after its last
session ends remains addressable and an unknown identifier is refused.

Alternatives: horizontal scope tabs (truncate and scroll badly at many workspaces), a dropdown
(compact but hides per-workspace sizes), and a two-pane rail (too narrow in the sidebar). The vertical
overview is the chosen shape.

### Cleanup-first panel

The current workspace opens on a hero with the linked size and a safe/review/in-use bar, then
selectable worktree rows and a sticky bulk bar. Selection follows Host removal eligibility: safe rows
are selected by default; review rows are selected only by explicit action; in-use, permanently
protected, and unverifiable rows are locked and cannot be selected. A row with commits outside the
base branch or changed files offers `View changes`; clean merged rows do not. The primary checkout is
a separate protected strip. `History` and `All workspaces` are header links, not segments.

The bulk confirmation lists every selected worktree with its commits/files impact and skips in-use
rows. The Host re-validates each row; the UI reports partial outcomes instead of treating a batch as
all-or-nothing.

### Bounded change review

`View changes` opens a read-only review with two views: commits outside the base branch and working
tree changes. The commit view lists the commits and a unified diff per file; the working-tree view
lists changed and untracked files with their diff, separating staged from unstaged content when they
differ. The Host runs Git read-only with a fixed argument list, resolves the path against the fresh
inventory, and caps output at 256 KiB, 2000 diff lines, and 50 files, setting a truncation flag rather
than silently cutting. Every filesystem read used for the review or fingerprint is confined to the
checkout, including intermediate path components; an escaping symlink or junction is refused. Binary
files, submodules, and unavailable ancestry are named as not diffable; a detached checkout shows its
commits with a warning that no branch preserves them. When the complete loss set is verifiable, the
review returns the fingerprint of the displayed commits and file contents; the force confirmation
must carry that exact fingerprint, and a same-path edit after the review invalidates it. When the
loss set is not verifiable (unknown base, over-limit set, or an unverifiable file), the review still
returns bounded content but issues no fingerprint and marks force delete unavailable. Fingerprinting
enforces an input budget before whole-file allocation, or streams hashes with bounded concurrency; when
the budget is exceeded, the review stays readable and force delete is unavailable. The review never
writes to the checkout.

### Force delete

The existing `remove` route already accepts `confirm: true` plus a Host-computed fingerprint and uses
`--force` only then. The new UI requires the owner to open the review, read the loss, and tick an
acknowledgement before the force button enables. The copy names the commits outside the base branch
and the uncommitted/untracked files that will be lost; it states that the branch remains, or for a
detached checkout that the commits have no branch. The request carries the fingerprint returned by
the review when one was issued; a review that could not verify the complete loss set offers no force
action. The confirmation also states that ignored files are not listed by Git status and will be
deleted with the checkout; the `managed` scope limits automatic removal only, not a manual force
confirmation. The Host re-reads the inventory and that fingerprint before removal, and a checkout
changed since the review is refused with the refreshed payload. A live agent is a permanent Host-side
refusal, not only a Client lock: a turn that begins after the confirmation is issued makes the
remove route refuse and the checkout survives. Bulk removal repeats this per selected row.

### History

The sweep log stays in the same persistent report store and route. The UI exposes it as `History 14`
in the panel header, keeps `Sweep now` inside it, and shows removed/kept/failed rows with reasons and
the latest report-write failure. History and `Sweep now` carry the selected workspace's Host-issued
identifier into `reports` and `sweep`, so a retained workspace is the subject after its last session
ends; an unknown identifier is refused. The Worktrees surface no longer has a peer `Report` segment.
When `autoRemove` is off and no reports exist, History shows its empty state; the data is not deleted.

### Visual contract

The selected mockups are copied into `mockups/` with generic sample names and paths:

- `mockups/worktrees-c-cleanup.png` — current workspace: header links, hero, rows, `View changes`,
  bulk bar.
- `mockups/worktrees-c-workspaces.png` — vertical Workspaces overview with sizes and filter.
- `mockups/worktrees-d-diff.png` — bounded diff review and the force-delete confirmation.
- `mockups/worktrees-review-sheet.png` — safe/review/in-use cleanup preview.

The HTML files and `worktrees-mock.css` are the editable source of those images. The design hierarchy,
labels, states, and copy are the target; the specs remain authoritative when behavior and mockup text
differ.

### Mockup parity

The parity check renders the built Client bundle (not a reimplementation) through a small DOM shim at
718 px and 360 px, then screenshots it with headless Chrome; the render pages and PNGs are in
`acceptance-evidence/parity/`. The current-workspace screen, the workspaces overview, the review
sheet, and the cleanup preview keep the mockups' hierarchy, labels, states, and spacing: header links,
size hero with a size-weighted safe/review/in-use bar, protected primary strip, selectable rows with
facts and `View changes`, bulk bar, per-workspace cards with mini bars and `Open`/`Clean up…`, the
review tabs with files/stats/diff and the acknowledgement-gated force panel, and the three cleanup
groups with `Select all removable`. The narrow render wraps the hero, cards, and bulk bar as intended.

Intentional deviations, each backed by a requirement in this change:

- The workspace filter appears only above eight workspaces (the overview requirement); the mockup
  shows it with three. The spec is authoritative.
- The primary checkout is rendered as a protected strip with its own size; the cleanup mockup only
  notes its exclusion in the hero, while the worktrees-panel requirement says it SHALL be shown as
  permanently protected.
- Rows keep the Host's inventory order instead of the mockup's illustrative risk-first order; the
  spec fixes no row order.
- Locked rows use a text lock glyph rather than the mockup's inline SVG; it is the same state and
  action.
- The parity render uses the panel's CSS fallback palette (light) because the standalone harness has
  no DSH theme; the live panel inherits the host theme. No layout or state depends on the palette.
- The cleanup and review sheets fill the panel below the header instead of the mockup's inset frame;
  the full-width treatment keeps the dense row and loss inventory readable at 360 px. The backdrop
  remains behind the sheet and no state or action depends on the inset.

## Risks / Trade-offs

- A cold (non-live) Session whose old working directory is a lane worktree loses that directory after
  removal. → Accepted for lane worktrees: commits are in the base branch, the branch remains, and the
  report records the removal. A live agent keeps every lane checkout of its workspace.
- Automatic lane removal waits until no agent is running a turn in the workspace, so a machine that
  keeps a long worker busy may delay a lane sweep. → Accepted: the worker keeps its lanes; a live
  agent is also a hard refusal for direct and force removal, so the owner stops the turn first.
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
- A recursive size scan is expensive on 34+ checkouts. → The scan is bounded, cached, and reports
  partial/unknown instead of blocking the panel; `Rescan sizes` is explicit.
- A workspace can be registered by two session paths or contain nested worktrees; naive aggregation
  double-counts. → Dedupe by Git common directory; sum linked checkouts, keep the primary separate,
  and do not follow junctions/symlinks.
- A diff can be huge or binary. → Fixed caps on bytes, lines, and files, a truncation flag, and a
  read-only route; a changed fingerprint or a path outside the fresh inventory is refused.
- Force delete is irreversible for uncommitted/untracked/ignored files, and a detached checkout has no
  branch to keep its commits. → Explicit review, named loss, a required acknowledgement, the Host
  fingerprint, and a detached-specific warning; in-use checkouts are locked.
- Bulk removal can partially fail. → Per-row re-validation and per-row outcomes; no all-or-nothing
  claim and no retry loop.
- Folding the redesign into this change makes the checked panel tasks, their reviews, and the old
  acceptance stale. → Records stay as history; tasks 7–9 are the new target, and review/acceptance is
  re-run before archiving.
- The mockups are the visual target and can drift from the implementation. → A mockup-parity task in
  the serial lane compares the rendered panel and the overview at 718px and narrow width.

## Risk posture

- **Supported Host and filesystem assumptions:** local checkout-backed Git repositories whose
  worktree registrations live under the canonical common directory's `worktrees` directory; paths,
  file IDs, and identities are compared canonically. A filesystem that cannot prove identity or
  containment is treated as incomplete, never clean.
- **Intended destructive outcome:** only an owner-acknowledged, fingerprint-bound force delete may
  remove uncommitted, untracked, or ignored files. The named loss, the ignored-files warning, and the
  detached-branch warning are the intended consequence of that confirmation; permanent protections
  (primary, DSH-owned, locked, snapshots, containment, live turn) are never overridden.
- **Unintended loss or disclosure:** a review never writes the index, runs a configured textconv or
  external diff helper, or reads through an escaping link. A stale or unverifiable loss set is
  refused with refreshed details rather than deleted.
- **P1 defect budget:** residual P1 races (for example a change landing between the last status check
  and the remove call) are accepted only for bounded, reviewable read paths and are recorded as
  follow-ups; any P0 in a focused re-review blocks archive. The task record remains the authority for
  the current defect count.

## Migration Plan

1. Keep the existing Host safety, report store, and route registration. Add the size/overview/diff
   routes and replace the Client panel with the C flow; the old panel code is the starting point, not
   the target.
2. Copy the accepted mockups into `openspec/changes/add-worktree-cleanup/mockups/` (they ship with the
   change) and implement tasks 7–9 against them. Regenerate `packages/setup` and the vendored package
   after the Client lands.
3. Re-run the full gate, the live acceptance in a throwaway `DSH_HOME`, the cleanup/force scenarios,
   and the mockup parity. The old panel/acceptance records remain as history; the new records are the
   archive evidence.
4. Rollback: disable or remove the plugin row; it owns no checkout. It writes only its reports in the
   machine-local `~/.dsh-setup/worktree-reports/` store, and the former checkout-local `.dsh/worktrees`
   reports remain readable but are never written or pruned. No data migration is required.
