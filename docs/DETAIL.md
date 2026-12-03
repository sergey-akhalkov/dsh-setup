# Worktree cleanup details

The reference for `@dsh-studio/plugin-worktrees`. The short version is in
[plugins.md](plugins.md#worktrees-panel); this page holds the exact configuration, the protection
matrix, the size and review limits, the report format, and the delete contract.

## Configuration

Owner defaults live in `packages/setup/defaults.yml`; a profile patch replaces the whole `config`
object, so it restates every key.

| Key              | Default   | Accepted values         | Meaning                                                               |
| ---------------- | --------- | ----------------------- | --------------------------------------------------------------------- |
| `staleDays`      | `7`       | non-negative number     | Days without activity after which unfinished work is `stalled`        |
| `sweepAt`        | `"04:00"` | local `HH:MM`           | Wall-clock time of the daily sweep; recomputed after every sweep      |
| `autoRemove`     | `managed` | `managed`, `all`, `off` | Lane-only automatic removal, every merged-and-clean checkout, or none |
| `minIdleMinutes` | `15`      | non-negative number     | Advisory window after the checkout's creation or last activity        |

An unknown `autoRemove` value is refused at mount (`resolveConfig` in
`src/host/config.ts`) so a typo cannot silently disable or widen automatic removal.

## Derived status

Every read recomputes the row from Git; nothing but sweep reports is persisted.

| Status         | Meaning                                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `merged`       | The automatic path would remove it now (merged, clean, advisory gates passed)                              |
| `unmerged`     | The branch has commits outside the base branch                                                             |
| `modified`     | A complete read shows uncommitted or untracked files, or the read is unsafe                                |
| `stalled`      | Not safely removable and no activity for `staleDays`; kept, never auto-removed                             |
| `in use`       | An agent runs a turn in the workspace, the idle window is open, or it contains another registered worktree |
| `locked`       | Git-locked                                                                                                 |
| `dsh-owned`    | Under the primary checkout's `.agents/worktrees/`                                                          |
| `snapshot`     | Under `.dsh/workflows/snapshots/` (detached snapshots included)                                            |
| `detached`     | No branch keeps its commits after removal                                                                  |
| `unknown-base` | Neither `main` nor the primary checkout's branch resolves, or ancestry failed                              |
| `manual`       | Outside the managed scope, or automatic removal is off                                                     |
| `primary`      | The primary checkout                                                                                       |

## Protection matrix

Permanent protections refuse every removal, including a confirmed manual delete. Advisory ones block
only the automatic sweep and leave the explicit manual path.

| Protection                                                                                                                       | Class     |
| -------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Primary checkout                                                                                                                 | permanent |
| Checkout under `.agents/worktrees/`                                                                                              | permanent |
| Git-locked worktree                                                                                                              | permanent |
| Workflow review snapshot under `.dsh/workflows/snapshots/`                                                                       | permanent |
| A checkout whose directory contains another registered worktree or an independent Git checkout (an incomplete scan also refuses) | permanent |
| A workspace where an agent is executing a turn in this Host (a turn that starts after the confirmation also refuses)             | permanent |
| A checkout inside the `minIdleMinutes` window                                                                                    | advisory  |
| A detached checkout                                                                                                              | advisory  |
| A non-`lane-` branch under `autoRemove: managed`                                                                                 | advisory  |

## Disk usage and the overview

The `sizes` route measures each checkout of one Host-issued workspace scope. The walk does not follow
symlinks or junctions; it stops descending into another registered checkout root (that subtree belongs
to its own workspace) and continues with the remaining files, and it stops at 20,000 files, 5 seconds,
or an unreadable directory. A limit or read failure marks the measurement `partial` with the reason
instead of reporting zero; a nested ownership boundary alone does not. Measurements are cached for
two minutes; `Rescan sizes` bypasses a fresh cache, rescans every workspace listed in the overview (not
only ones with an unknown total), and keeps the previous values on screen until the new ones replace
them. The `list` and `overview` routes read the cache and never scan, so a workspace with no
measurement shows `null` rather than `0`.

The `overview` route accepts only the current live session or a Host-issued workspace identifier, never
a path. It maps each retained workspace to its primary checkout, dedupes by Git common directory, and
returns its linked count, safe/review/in-use counts and measured sizes; the primary checkout is
excluded from every linked total. A workspace retained after its last session stays addressable by its
identifier for `detail`, `diff`, `reports`, `sweep`, and `remove`.

## Bounded change review

The `diff` route is read-only and runs fixed Git arguments against a path re-resolved from a fresh
inventory. It returns the commits outside the base branch and the working-tree changes (staged and
unstaged kept apart), with file statuses, line stats, and a unified diff. Output is capped at 256 KiB,
2000 lines, and 50 files across the response; a capped response sets `truncated` and
`truncatedReason`. Files are read only through a path that canonicalizes inside the checkout, so an
intermediate symlink or junction that escapes it is refused and named as not reviewable. Binary files
are readable and have no text diff, but their content is still fingerprinted, so a binary within the
input budget can be force-deleted after confirmation. Submodules, opaque directories, an unknown base,
and unverifiable flagged files remain readable but issue no fingerprint; force delete is then
unavailable. When the loss set is verifiable, the route returns the same fingerprint the `remove` route
recomputes. Fingerprinting enforces a 16 MiB input budget before hashing any whole file, so a changed
file whose complete content exceeds the budget disables force delete; the Host names that file in the
refusal.

The panel opens on the current workspace: a measured linked size and a safe/review/in-use bar, a
protected primary strip, selectable rows, and a sticky bulk bar. Safe rows are preselected; review
rows need an explicit click; in-use and permanently protected rows are disabled. `View changes` opens
the review tabs and the acknowledgement-gated force delete; `All workspaces` opens the vertical
overview with `Open` and `Clean up…` per row and a global `Review all…`; `History` holds the sweep log
and `Sweep now`. There is no `Report` segment and no horizontal workspace tab strip.

## Safe automatic removal

A sweep removes a checkout only when every commit of its branch is reachable from the base branch and
a complete read proves the checkout clean. The read requests `--untracked-files=all` (so
`status.showUntrackedFiles=no` cannot hide a file), is byte-bounded with an explicit cap that never
silently trims, and has a per-command timeout. A timeout, a cap hit, a truncated output, a populated
submodule, or an `assume-unchanged`/`skip-worktree` file whose content does not match the index makes
the worktree unsafe. Immediately before each `git worktree remove` the sweep re-reads every condition
and re-plans with the live-agent count visible to this Host; it never passes `--force` and leaves the branch and
its commits. A Git refusal is recorded as `failed` with Git's message and is not retried.

## Report format

Every sweep attempts one write to:

```
~/.dsh-setup/worktree-reports/<stable repository id>/<YYYYMMDDTHHMMSSmmmZ>.json
```

The stable id combines the enrolled Git common directory's canonical path and filesystem identity.
The Host writes no report files inside a checkout, so no checkout path or junction can redirect
publication, pruning, or History. The full timestamp is in `at`, so the filename is valid on Windows. The JSON carries `at`,
`trigger` (`startup` | `schedule` | `manual`), `base`, and the `removed`, `kept`, and `failed` rows,
each with `path`, `branch`, `status`, `reason`, and (for a failure) `error`. The last 14 recognized
regular files are retained across restarts. The Host writes and prunes only when the canonical report
directory resolves outside every checkout, so a junction or symlink that escapes it writes
nothing (legacy checkout-local reports stay read-only); pruning never follows a symlink or removes a non-report file. A failed write is logged, kept
in memory for the Host lifetime, exposed through the `reports` route, and never changes a removal
decision.

## Delete contract

- **Safe row** (`safe`: merged, clean, complete read, and outside every advisory protection): the
  cleanup preview preselects it and its final Remove action calls `git worktree remove` without
  `--force`.
- **Review and force delete**: any other removable row is selected in the cleanup preview; its review
  loss loads, and the owner acknowledges the named loss (commits outside the base branch,
  uncommitted/untracked files, and the ignored-files warning; a detached checkout states that no
  branch keeps its commits) before the force action enables. A clean advisory row with no changed
  files has no `View changes` control and uses the same preview acknowledgement. The request carries
  the review's fingerprint; without one — unknown base, an over-budget or unverifiable loss set —
  force delete is unavailable. A live turn is a Host-side refusal even when the row's displayed status
  is `modified`, `unmerged`, `detached`, or `manual`.
- **Advisory-protected row** (the idle window, a detached checkout, the manual scope, or
  `autoRemove: off`): the explicit manual path. A row whose contents the Host can verify gets the
  fingerprint-bound confirmation below; a populated submodule, an unknown base, or an incomplete
  verification is refused instead.
- **Unsafe row**: the Host issues a confirmation naming the commits outside the base branch and the
  uncommitted files, bound to a fingerprint of the head, the branch or detached state, those commits,
  the sha256 content digest of every changed file (a symlink by its raw target bytes), and the index
  entries (mode, blob id, stage) for those paths. The confirmed request carries `confirm: true` and
  the fingerprint; the Host recomputes it and refuses a mismatch with the refreshed payload. A
  confirmation presented for a row that has since become safe is refused as stale. Only a matching
  confirmation passes `--force`, and the branch remains.
- **Bulk cleanup**: the preview preselects safe rows, leaves review rows explicit, disables in-use and
  permanently protected rows, and removes each selected row through its own re-validation. Selecting a
  review row loads its confirmation and shows the exact loss before a force run; the force action stays
  disabled until every selected confirmation is loaded and the owner acknowledges them, and it submits
  those stored fingerprints rather than a fresh one. A refused fingerprint closes that row to a new
  review, and the UI reports per-row removed, failed, skipped, and protected outcomes, so one refusal
  does not roll back the others.
- **Ignored files**: they are not part of the status read, do not appear in the confirmation and are
  not fingerprinted; an automatic sweep keeps a checkout containing one. Removing it requires an
  explicitly acknowledged force delete in either automatic scope.
- **Permanent protection**: applied before any confirmation and refused even with a matching one.
- An unknown path or workspace identifier, a path outside the freshly read inventory, an opaque
  directory, a populated submodule, an unverifiable flagged file, an incomplete
  status/activity/flagged read, an incomplete commit list, and an ancestry-dependent row whose base is
  unavailable are refused and remove nothing.

## Routes

| Route                                        | Method | Purpose                                               |
| -------------------------------------------- | ------ | ----------------------------------------------------- |
| `/api/plugins/dsh-studio-worktrees/list`     | GET    | Inventory and plan for the session workspace          |
| `/api/plugins/dsh-studio-worktrees/detail`   | GET    | Commits, files, and confirmation for one row          |
| `/api/plugins/dsh-studio-worktrees/overview` | GET    | Every retained workspace with cached sizes and counts |
| `/api/plugins/dsh-studio-worktrees/sizes`    | POST   | Measure (or rescan) one workspace's checkouts         |
| `/api/plugins/dsh-studio-worktrees/diff`     | GET    | Bounded read-only commits and working-tree review     |
| `/api/plugins/dsh-studio-worktrees/reports`  | GET    | Stored sweeps and the latest write failure            |
| `/api/plugins/dsh-studio-worktrees/sweep`    | POST   | Run one sweep (`Sweep now`)                           |
| `/api/plugins/dsh-studio-worktrees/remove`   | POST   | Safe or confirmed delete                              |

Every route accepts the current live session id; `detail`, `diff`, `reports`, `sweep`, `remove`, and
the three new routes also accept a Host-issued workspace identifier for a retained workspace. A path
supplied by the Client is matched against a freshly read inventory before any Git command runs.
