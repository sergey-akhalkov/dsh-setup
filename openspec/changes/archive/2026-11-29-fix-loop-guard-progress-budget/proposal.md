# Proposal

## Why

Session `1950ab52` proves the loop guard's recovery works and its terminal bound does not. The guard
ended 17 turns with `loop-guard:reset`; each reset follow-up answered the requested three-bullet state
and continued the work (17/17). It also ended 5 turns with `loop-guard:final`; every one of those turns
had completed 4-12 tool calls before the repeated line (5, 4, 12, 11, 7). The final blocked the goal 4
times and needed a manual resume, after the owner had already asked why the session kept pausing. The
compaction at turn 56 did not prevent later loops; the reset is the working medicine.

The reset budget is cleared only by a clean turn, so a late repetition in a productive turn spends it,
and the next repetition final-stops a turn that is still doing real work. The final exists to bound an
endless cut/reset cycle, but it measures "a repetition happened", not "the recovery failed". The guard
should keep returning the model to a concrete next step while it makes progress, and stop only when it
repeats with no completed tool call across the full budget.

## What Changes

- **Progress-aware reset budget**: a completed tool call (a settled `tool/result` or a completed
  `tool-call` block) after a reset restores the session reset budget, not the per-turn notice budget. A
  later repetition resets the turn again instead of final-stopping it; the follow-up starts with a
  fresh notice budget.
- **Final only for unproductive loops**: the reset budget counts consecutive resets without a completed
  tool call; the step-end boundary resolves final versus reset from the current budget, so a result
  that settles before the close still resets. The final stop fires only after the configured budget
  with no such call, and its reason names that condition. A zero `maxResetsPerSession` keeps the
  documented first-reset stop and its reason says turn resets are disabled. A clean turn still clears
  the budgets.
- **Observable, not tool-reading**: the guard observes only that a tool call completed; it does not
  read, persist, or modify arguments or results. No new config field, prompt section, Client half, or
  cause prefix.
- **Tests and docs**: a replay of the turn-62 pattern (5 tool calls after reset 2, then a repetition)
  resets again; the every-step-call case resets; a result settling before the step end turns a pending
  final into a reset; the block-only and result-only signals are tested independently; the zero reset
  limit stops with a "resets are disabled" reason; the follow-up reset notice restarts its count at 1
  and keeps the three bullets; the no-tool loop final-stops with a reason that names the absence of a
  completed call; the loop-guard spec, docs, and tests describe the new budget meaning and the known
  limit.
- **Explicitly not included**: a compaction before the final, a recovery subagent, a hard total-reset
  cap for a model alternating distinct tool calls, a new configuration field, changes to detection
  thresholds, the cross-block window, the preview, the text or subagent scope, or any `goal-continuity`
  code change. The true-final compaction ladder from `add-autonomy-loop` remains.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `loop-guard`: the reset budget becomes progress-aware; a completed tool call restores it, and the
  final stop is reachable only after the configured budget without a completed tool call.

## Impact

- `packages/plugin-loop-guard/src/host/index.ts`, its tests, and the built
  `packages/plugin-loop-guard/lib/**`.
- The generated `packages/setup/node_modules/@dsh-setup/plugin-loop-guard/**` copy, regenerated with
  `pnpm gen` after the build.
- `openspec/specs/loop-guard/spec.md` and `docs/loop-guard.md`.
- No new dependency, no configuration or generated-patch change, and no `goal-continuity` code change.
  Existing sessions keep their composition; a new session composes the new guard.
