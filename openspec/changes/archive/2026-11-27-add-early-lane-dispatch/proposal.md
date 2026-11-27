# Proposal

## Why

The owned lane-assignment gate already asks a session to fan out independent lanes, but it is evaluated only at turn close. In the `add-worktree-cleanup` run the first implementation turn ran 112 steps: lanes 1-2 were implemented serially, no worker started, and the gate had no chance to steer until the turn ended. The plan itself expected parallel lanes. A turn-start reminder would fire before the lanes exist and would repeat the always-on contract; the actionable moment is the first ticked task of an implementation turn.

## What Changes

- Evaluate the owned lane-assignment gate at the first task tick of a root implementation turn that the turn's `write`/`edit` evidence retains, and steer once per turn, before the turn close. A task checked only through a shell retains no tick: it is close-time evidence, not this trigger. The turn-close evaluation stays as the backstop with its existing bound.
- Add repo-local `operations.apply.guidance` in `openspec/config.yaml`: freeze the shared contracts first, then start one tagged worker per unassigned, non-serial lane with owned paths and unchecked work whose input contract already exists (a serial note or an already-started worker settles its lane). Needing another lane's interface is not a dependency; only needing its implementation is.
- No new tool, gate, or always-on prompt section.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflows`: the owned lane-assignment gate is evaluated at the first checked task of an implementation turn, not only at turn close.

## Impact

- `packages/plugin-workflows/src/host/**` and its tests; generated `lib/**` and the vendored setup copy through `pnpm build` and `pnpm gen`.
- `openspec/config.yaml`, `docs/workflows.md`, and `docs/openspec-status.md`.
- No DSH API or profile change. The gate payload, tagged-worker evidence, and serial-note evidence are unchanged.
