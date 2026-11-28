# Tasks

Work-level constraint: the host behavior and its tests live in one package; the docs and the
integration gate follow in one serial tail. No worker lane is needed.

## 1. Progress-aware reset budget — `packages/plugin-loop-guard/src/host/index.ts`, `packages/plugin-loop-guard/test/loop-guard.test.ts`

- [ ] 1.1 Mark progress when a `tool-call` block ends in the guarded stream and when a `tool/result` settles for the root agent; clear only `resets` when the configured reset limit is positive and keep the per-turn `interventions` budget; verify a turn-62 replay (5 tool calls after reset 2, then a repetition) ends with `loop-guard:reset:`, not `loop-guard:final:`.
- [ ] 1.2 Resolve the pending final-versus-reset decision and its reason at `step/end` from the current reset budget instead of freezing them at detection; verify a repetition detected during an open tool call with both budgets spent and a result that settles before `step/end` ends with `loop-guard:reset:` and one follow-up.
- [ ] 1.3 Verify the two progress signals independently with a spent positive reset budget and exhausted notices: a completed stream block with `finishStep(..., false)` resets the turn; a stream without a completed block with `finishStep(..., true)` resets the turn; each starts exactly one follow-up.
- [ ] 1.4 Preserve `maxResetsPerSession: 0`: with a completed tool call and exhausted notices, the final stop names that turn resets are disabled and starts no follow-up; verify the zero-limit test.
- [ ] 1.5 Update the reset notice and the final reason: inspect the follow-up text (not the steer notice) for the count restarting at 1 and the three requested bullets, and assert the no-tool final reason names the absence of a completed tool call and the zero-limit reason names disabled resets; verify the notice and final-reason tests.
- [ ] 1.6 Keep the read-only boundary and make the two completion observations idempotent: a block end and the later result are one budget restoration, and the notice budget is never refilled mid-turn; verify the subagent test, the tool-data test, and a block-end → detection → result → no-tool detection case.
- [ ] 1.7 Split the test fixtures: the every-step-call case expects `loop-guard:reset:`; the final-stop test emits neither a completed tool-call block nor a `tool/result`; verify both tests and the existing reset-boundary/privacy suite.

## 2. Docs — `docs/loop-guard.md` (and `docs/plugins.md` if it repeats the final wording)

- [ ] 2.1 Update the behavior, the `maxResetsPerSession` table row including the zero value, the final-fallback section, and the Known limits entry for a model alternating distinct tool calls; verify every documented command and path in the page.

## 3. Integration gate

- [ ] 3.1 Run `pnpm build`, `pnpm gen`, `pnpm check`, `pnpm validate:repo`, and `pnpm gen:check`; verify the loop-guard tests pass and the built `lib/**` plus the vendored setup copy are committed with no drift.
- [ ] 3.2 Run `openspec validate fix-loop-guard-progress-budget --strict`; verify it exits zero with the delta spec present.

## Workflow follow-up

- Run the task-review and spec-review gates for every checked task before archiving; the archive gate requires the committed PASS records.
- Archive the change after the review requirements are satisfied.
