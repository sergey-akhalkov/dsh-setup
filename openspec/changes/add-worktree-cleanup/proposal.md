# Proposal

## Why

The current Worktrees panel is a flat, noisy list: it hides how much disk each checkout uses, has no
per-workspace view, cannot show what remains in an unmerged or dirty worktree, and mixes the sweep
log into the main surface as a peer `Report` tab. The base cleanup plugin is implemented; the target
panel and the data needed to review before deleting do not exist yet.

## What Changes

- **Per-worktree and per-workspace space.** Measure each linked checkout's disk usage, remember when
  it was measured, aggregate the sizes per workspace, and add a rescan action. A partial or failed
  scan is shown as partial/unknown, never as zero.
- **Workspaces overview instead of horizontal tabs.** The panel defaults to the current workspace and
  exposes `All workspaces` as a vertical overview: every workspace known to the Host with its linked
  size, linked count, and safe/review/in-use counts; current first; search when the list grows. The
  overview offers per-workspace `Clean up…` and a global `Review all…`.
- **Redesigned Worktrees view.** The current workspace opens on the cleanup-first screen: a size
  summary with a safe/review/in-use bar, selectable rows, a bulk bar, and `View changes` on rows with
  commits outside the base branch or changed files. The primary checkout is shown and never removed.
- **Change review with bounded diffs.** A review dialog separates unmerged commits from working-tree
  changes, lists files and hunk diffs, marks truncated output, and never writes to the checkout.
- **Explicit force delete.** From the review, or from a cleanup preview that selects review rows, an
  owner can force-remove a worktree with uncommitted changes or commits outside the base branch. The
  confirmation names the loss and what remains, requires an explicit acknowledgement, keeps the
  branch, and the Host re-reads its fingerprint before `--force`. In-use worktrees stay locked until
  the agent turn ends.
- **History, not a peer tab.** The sweep log moves behind `History` in the header and keeps the
  `Sweep now` action. No report data is removed.
- **Target mockups included.** The change carries the selected C screens in `mockups/` as the
  implementation target and visual acceptance contract.
- **BREAKING (planning):** the old panel and `Report` segment are replaced; the checked panel and
  acceptance tasks of this change no longer describe the target. Their reviews and acceptance are
  superseded and must be re-run.

## Capabilities

### New Capabilities

- `worktree-cleanup`: the workspace worktree maintenance behavior — Git-derived inventory and sizes,
  the safe sweep and its configuration, the persistent sweep log, the workspaces overview, the
  cleanup-first panel, bounded change review, and safe or explicitly forced removal.

### Modified Capabilities

- None. The capability is introduced by this change; its delta is updated in place.

## Impact

- Host: `packages/plugin-worktrees/src/host/**` gains size measurement, workspace aggregation, the
  overview route, and a bounded diff route; the existing remove route keeps its fingerprint contract.
- Client: `packages/plugin-worktrees/src/client/**` replaces the segments/table with the C panel, the
  vertical workspaces overview, the review dialog, the force-delete confirmation, and History.
- Tests: `packages/plugin-worktrees/test/**` gains size/aggregation/diff/bulk/force coverage and
  panel render tests; the live acceptance and mockup parity are re-run.
- Docs and setup: `docs/**`, `README.md`, `packages/setup` composition and vendored output, and the
  locale dictionary are regenerated after the client lands.
- Mockups: `openspec/changes/add-worktree-cleanup/mockups/**` is the visual target; sample names and
  paths are generic.
- Existing review records: the plan changes, so the checked tasks' reviews and the old panel
  acceptance become stale; the change reopens review before archiving.
