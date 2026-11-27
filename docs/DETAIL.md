# Worktree cleanup details

The reference for `@dsh-setup/plugin-worktrees`. The short version is in
[plugins.md](plugins.md#worktrees-panel); this page holds the exact configuration, the protection
matrix, the report format, and the delete contract.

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
| An agent executing a turn in the workspace in this Host                                                                          | advisory  |
| A checkout inside the `minIdleMinutes` window                                                                                    | advisory  |
| A detached checkout                                                                                                              | advisory  |
| A non-`lane-` branch under `autoRemove: managed`                                                                                 | advisory  |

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
<primary checkout>/.dsh/worktrees/reports/<YYYYMMDDTHHMMSSmmmZ>.json
```

The full timestamp is in `at`, so the filename is valid on Windows. The JSON carries `at`,
`trigger` (`startup` | `schedule` | `manual`), `base`, and the `removed`, `kept`, and `failed` rows,
each with `path`, `branch`, `status`, `reason`, and (for a failure) `error`. The last 14 recognized
regular files are retained across restarts. The Host writes and prunes only when the canonical report
directory resolves inside the primary checkout, so a junction or symlink that escapes it writes
nothing; pruning never follows a symlink or removes a non-report file. A failed write is logged, kept
in memory for the Host lifetime, exposed through the `reports` route, and never changes a removal
decision.

## Delete contract

- **Safe row** (`safe`: merged, clean, complete read, and outside every advisory protection): one
  click, `git worktree remove` without `--force`.
- **Advisory-protected row** (an agent's turn visible to this Host, the idle window, a detached
  checkout, the manual scope, or `autoRemove: off`): the explicit manual path. A row whose contents
  the Host can verify gets the fingerprint-bound confirmation below; a populated submodule, an unknown
  base, or an incomplete verification is refused instead.
- **Unsafe row**: the Host issues a confirmation naming the commits outside the base branch and the
  uncommitted files, bound to a fingerprint of the head, the branch or detached state, those commits,
  the sha256 content digest of every changed file (a symlink by its raw target bytes), and the index
  entries (mode, blob id, stage) for those paths. The confirmed request carries `confirm: true` and
  the fingerprint; the Host recomputes it and refuses a mismatch with the refreshed payload. A
  confirmation presented for a row that has since become safe is refused as stale. Only a matching
  confirmation passes `--force`, and the branch remains.
- **Ignored files**: they are not part of the status read, do not appear in the confirmation and are
  not fingerprinted; they are removed together with an eligible checkout. The default `managed` scope
  keeps that exposure to agent-created lane worktrees, while `autoRemove: all` extends it to manual
  worktrees.
- **Permanent protection**: applied before any confirmation and refused even with a matching one.
- An unknown path, a path outside the freshly read inventory, an opaque directory, a populated
  submodule, an unverifiable flagged file, an incomplete status/activity/flagged read, an incomplete
  commit list, and an ancestry-dependent row whose base is unavailable are refused and remove
  nothing.

## Routes

| Route                                      | Method | Purpose                                      |
| ------------------------------------------ | ------ | -------------------------------------------- |
| `/api/plugins/dsh-setup-worktrees/list`    | GET    | Inventory and plan for the session workspace |
| `/api/plugins/dsh-setup-worktrees/detail`  | GET    | Commits, files, and confirmation for one row |
| `/api/plugins/dsh-setup-worktrees/reports` | GET    | Stored sweeps and the latest write failure   |
| `/api/plugins/dsh-setup-worktrees/sweep`   | POST   | Run one sweep (`Sweep now`)                  |
| `/api/plugins/dsh-setup-worktrees/remove`  | POST   | Safe or confirmed delete                     |
