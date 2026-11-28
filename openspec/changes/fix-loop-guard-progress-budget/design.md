# Design

## Context

`@dsh-setup/plugin-loop-guard` wraps the guarded agent's model stream in `llm/stream`, cuts a repeated
line, and steers a recovery notice. At the step-end boundary (`session/event` `step/end`) it cancels
with `keepInbox` and starts one follow-up turn. `AgentState` holds the per-turn notice count, the
session reset count, the last detection, and the detector; `syncTurn` clears the reset count after a
turn that detected nothing. `handleDetection` currently freezes `final` and its reason into the pending
action at detection time. The final branch cancels with `loop-guard:final:` and starts no follow-up.
`goal-continuity` treats `loop-guard:reset:` as a guard-owned follow-up and a final as a terminal cause
for its compaction ladder.

Session 1950ab52 shows the reset ritual works and the final branch is a false positive (see
`proposal.md` — Why). Compaction is not the missing repair: the turn-56 compaction predates the later
loops at turns 60-61. The test harness in `packages/plugin-loop-guard/test/loop-guard.test.ts` already
appends `tool/result` and `step/end`, so the new signals are testable without a new harness.

## Goals / Non-Goals

**Goals:**

- Make the session reset budget count consecutive resets without a completed tool call.
- Resolve the final-versus-reset decision at the step-end boundary from all progress in that step.
- Keep the final stop as the bound for a model that repeats with no completed tool call.
- Preserve the supported `maxResetsPerSession: 0` first-reset stop and its reason.
- Keep the guard's privacy, tool-safety, and subagent contracts unchanged.
- Leave goal-continuity and its compaction ladder untouched.

**Non-Goals:**

- A compaction before the final, a recovery subagent, or a new config field.
- A hard total-reset cap for a model that alternates distinct tool calls; this is the accepted limit of
  the chosen progress-aware budget, documented in the risks and the docs.
- A change to detection thresholds, the cross-block window, the preview, the text scope, or the
  subagent scope.
- A change to the goal block or recovery behavior for a true final.

## Decisions

### D1. A completed tool call is the progress signal

The guard marks progress when a `tool-call` block ends in the guarded stream and when a `tool/result`
session event settles for the same root agent. Both mean the model dispatched a concrete action. The
guard does not read the call name, arguments, or result.

The stream signal covers a detection in the same step as the call; the session event is the durable
confirmation. The two observations of one call are idempotent because progress only sets the reset
budget to zero. The test harness already appends `tool/result`; no new harness is needed.

### D2. Progress restores the reset budget, not the notice budget

On progress, `resets` becomes zero when the configured reset limit is positive. `interventions` is not
restored mid-turn: the turn already spent its notices, and the reset is the response to a further
repetition. The follow-up turn starts with a fresh notice budget through `syncTurn`. A clean turn still
clears both counters.

`maxResetsPerSession: 0` stays the documented first-reset stop: no reset is allowed, progress cannot
buy one, and the final reason says turn resets are disabled. A positive limit is the precondition for
progress to permit another reset; a zero-limit detection is a final even after a completed call.

This is the review-corrected form of the earlier "clear both" idea: clearing `interventions` would send
recovery notice 1 on the next detection and return before scheduling the required reset, so the
same-step scenario could not produce a reset. Restoring only `resets` keeps the escalation decision
where it was and makes the next detection a reset instead of a final stop.

### D3. The step-end boundary resolves final versus reset

`handleDetection` no longer freezes `final` and its reason. The pending action stores the detection,
the turn, the signal, and the notice id. At `step/end`, after the step's tool calls and results have
settled, the listener computes `final = resets >= maxResetsPerSession` from the current counters and
builds the reset or final reason there. A `tool/result` that settles between detection and step end
therefore turns a pending final into a reset.

The reason text is built at the same moment, so the durable turn-end reason and the follow-up notice
agree with the budget actually spent. The existing step-end and inbox guarantees (one cancel, one
follow-up, `keepInbox`, deferred inbox writes) are unchanged.

### D4. The guard keeps ownership; the supervisor stays out

The guard owns the reset notice and the follow-up; `goal-continuity` keeps the goal active and does not
resume on a reset (the `add-autonomy-loop` reset handoff). The new change does not touch that code or
its delta spec. The compaction ladder remains only for a true final, where the guard has no working
recovery. This also keeps the guard usable without a goal.

### D5. The notice and the final reason name the condition

The reset notice says "This is reset N of M without a completed tool call" and keeps the three bullets;
the count is the one since the last progress, so a productive turn restarts it at 1. The final reason
says "the streamed reasoning kept repeating after N recovery notices and M turn resets with no completed
tool call between them" when the configured limit is positive, and "turn resets are disabled" when
`maxResetsPerSession` is 0. The prefixes stay. The preview stays capped by `previewChars`; no new
reasoning text is persisted.

### D6. No new configuration; the generated output is rebuilt and vendored

`maxResetsPerSession` keeps its default and gains the clearer meaning: consecutive resets without a
completed tool call. The composition fragment, generated patch, setup defaults, and
`validate:composition` need no change. The implementation still runs `pnpm build` to refresh the
plugin's `lib/**`, then `pnpm gen` to vendor that output into
`packages/setup/node_modules/@dsh-setup/plugin-loop-guard/**` before `pnpm gen:check`.

## Risks / Trade-offs

- **A model alternating distinct read calls is not bounded by the guard.** The goal-continuity
  no-effect rule increments only for a settled goal round, and `repeat-tool-reminder` covers identical
  calls; a chain of follow-up turns that each completes a different read call can keep resetting. Under
  the chosen progress-aware policy the guard's final is not reachable while a call completes; the guard
  still cuts each repeated response. This is the accepted limit of the owner's choice; a hard total cap
  or a recovery child is a follow-up decision. Document it in `docs/loop-guard.md` Known limits.
- **A failed tool result still counts as progress.** The guard is not a workflow validator; the same
  outer limits apply.
- **The same call is observed twice.** The block end and the result each set the reset budget to zero;
  the operation is idempotent, and the notice budget is never refilled, so one call cannot buy two
  notices.
- **A subagent tool result is in another session.** The guard's root-only filter keeps it out unless
  `subagents` is enabled.
- **A same-step detection can precede the result.** D3 resolves the decision at step end from the
  current counters, so the late result still turns the final into a reset.

## Migration Plan

No data, schema, or config migration. Existing sessions keep their composition; a new session composes
the new guard. The implementation runs `pnpm build`, then `pnpm gen`, and commits the built `lib/**` and
the vendored setup copy. Rollback is the previous package version. The `add-autonomy-loop` compaction
ladder is unchanged and still handles a true final.

## Open Questions

None. A hard total-reset cap for the alternating-call case is explicitly out of scope for this change;
it is the owner's follow-up decision if that pattern appears.
