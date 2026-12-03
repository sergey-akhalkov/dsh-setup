# Tasks

Work-level constraint: the supervisor, checkpoint tool, and state records live in one Host file, so
groups 1-4 are one serial implementation lane; the integration group is the last heading with a
shared `resource:merge-gate`.

## 1. State and configuration — `packages/plugin-goal-continuity/src/host/index.ts`, `packages/plugin-goal-continuity/test/config.test.ts`

- [x] 1.1 Add `autoGoal`, `autoGoalMinToolCalls`, `watchdogSeconds`, `watchdogGraceSeconds`, `defaultOnPending`, `recovery.enabled`, and the `resumeAfterRestart` values `false`, `true`, `unattended`, with fail-loud validation; verify `config.test.ts` covers every default, each invalid value, and the restart values.
- [x] 1.2 Add the local status, user-stop marker, withholding, and consumed-resume records with atomic bounded writes and no tracked file; verify a test reads each record, covers a failed write, and asserts the files are untracked.

## 2. Adoption, watchdog, and restart — `packages/plugin-goal-continuity/src/host/index.ts`, `packages/plugin-goal-continuity/test/`

- [x] 2.1 Adopt from a successful `continue` checkpoint only when the turn was not user-aborted, has no done checkpoint, and no withholding is current; verify a supervisor test asserts adoption and no adoption for a stopped or done turn.
- [x] 2.2 Adopt at turn close only with at least `autoGoalMinToolCalls` calls, writes under two path groups, and a `continue` checkpoint or an open todo (a worker start alone does not qualify); verify a one-line fix, a completed read-only investigation, a completed two-group turn with no open todo, a two-group turn with an open todo, a cleared-goal marker, and `autoGoal: off`.
- [x] 2.3 Add the watchdog that resumes an active disarmed idle goal only when the state is known-clear and no suppression, marker, withholding, or recovery claim applies; verify fake-timer tests cover the rearm, done, pending decision, paused, running-turn, and recovery-claim cases.
- [x] 2.4 Initialize the versioned known-clear record on a fresh in-process agent and on create/adopt, withhold on restored missing state, implement the restart table with marker/withholding/known-clear precedence, origin independence, per-reason release, a failed marker write, `resumeAfterRestart: false` staying ineligible for the watchdog, and consumed reservations; verify adopted/manual, marked/unmarked, pre-upgrade, partly spent budget, a failed marker write, and a crash between reservation and mutation.
- [x] 2.5 Add the loop-guard reset handoff: the guard's follow-up owns the turn, and the supervisor clears the reset suppression when the follow-up settles with a resumable checkpoint; verify a done follow-up and a user Stop withhold.

## 3. Decisions and verification — `packages/plugin-goal-continuity/src/host/index.ts`, `packages/plugin-workflows/src/host/parity.ts`, `packages/plugin-working-principles/assets/working-principles/contract.md`, `packages/plugin-goal-continuity/test/`, `packages/plugin-workflows/test/`

- [x] 3.1 Extend the checkpoint record with `decisions` (`id`, `askCallId`, `kind: answered | assumed`, declared default, custom/selected answer) and authenticate both kinds at write: an answer matches the actual result or late reply, an assumption matches a still-pending ask, the declared default, the review's operational classification, and the policy; produce and parse that classification through the question review, persist it, and reuse it from the cache with the complete decision digest; verify a valid answer, a custom answer, a contradicted answer, another offered option, a user-only classification, an allowed but unverified review (`onReviewError: allow`) whose pending ask cannot become an assumption, an unrelated ask, `reversible: false`, a fresh review, and a cached review.
- [x] 3.2 Read the decision outcome into continuation: an authenticated `answered` or `assumed` decision continues, an unresolved or pending decision withholds, and a pending ask without an outcome writes the pending-decision withholding; verify all branches and the notice text.
- [x] 3.3 Bind the ask by `askCallId`, wait for the amended authenticated checkpoint after an answer, and accept an ask that precedes the latest checkpoint; verify the ordered checkpoint → ask → amended checkpoint closes with exactly one question and the answer alone does not pass.
- [x] 3.4 Reserve the provisional decision at pre-execute by a digest of the complete canonical decision fields plus bottleneck, promote it only after a successful timed ask, release it on denial/cancel/failure, record no assumption on a review denial, and deny a repeat across goal rounds; verify a denied ask, a cancelled ask, two call ids for one subject, a second ask after timeout, a different decision, and a restart just before dispatch (retry allowed) and just after (original answerable, retry denied).
- [x] 3.5 Rewrite the pending policy and adoption clause in the contract within the 1,500-token budget, render the effective `defaultOnPending` through the working-principles prompt registration (false when the review or checkpoint tool is unavailable, including without goal-continuity), and update `docs/autonomy.md`; verify the assembled prompt for both switch values and each disabled prerequisite, the budget test, and `pnpm validate:repo`.
- [x] 3.6 Update the workflows `retro` verifier in `parity.ts` and its host wiring: pass the final ask outcome to applicability, the ordered reply identity and latest checkpoint call/digest to verification, and read the authenticated decision; verify an owned close through an answer, an assumption, a pending final ask, a short final-answer turn, a worker-only final-answer turn, a read-only final-answer turn with `requireWrite` both true and false, a contrary late reply, a stale record, and an aged case.

## 4. Recovery — `packages/plugin-goal-continuity/src/host/index.ts`, `packages/plugin-goal-continuity/test/`

- [x] 4.1 Route a `loop-guard` final, unrecognized hook, `max-tokens`, agent error, and exhausted transport into one claimed compaction resume; verify each cause, a done/unresolved/pending decision veto, a user Stop during compaction, and a restart that finds an open claim and blocks visibly when compaction cannot be verified.
- [x] 4.2 Keep a `loop-guard` reset owned by the guard's follow-up: the supervisor resumes nothing and starts no second turn; verify a host test asserts the reset notice, the single follow-up, the suppression release on a resumable settlement, and a below-threshold follow-up with no checkpoint producing exactly one bounded resume or a visible stop.
- [x] 4.3 Block with `continuity-stopped` when unavailable compaction's changed-route retry is rejected, a refused resume retry fails, the session budget is spent, the hard cap is reached, or `recovery.enabled` is false; unavailable compaction first enters the retry ladder and an initial resume refusal also retries; verify each path, a disabled reset still uses the guard follow-up, and a watchdog tick does not resume.
- [x] 4.4 Reserve the resume or extension before the goal mutation and reconcile a crash between the two stores; verify one remaining resume after restart and no refund or double charge.

## 5. Composition and integration (serial) — `packages/setup/**`, `scripts/validate-composition.ts`, `docs/`, `packages/plugin-goal-continuity/test/` — `resource:merge-gate`

- [x] 5.1 Update the bundle defaults and generated patch, update `scripts/validate-composition.ts` for the new effective autonomy defaults, then run `pnpm gen` and `pnpm build`; verify `pnpm validate:composition`, `pnpm gen:check`, and `pnpm validate:repo` pass.
- [x] 5.2 Add the session-1950ab52 replay fixture: the first turn closes with no goal, the same decision is asked twice, a final stop arrives, and a reset follow-up settles; verify one adopted goal, one authenticated assumption, one recovery, one follow-up, and no manual resume.
- [x] 5.3 Update `docs/plugins.md`, the plugin README, and the composition docs with the new defaults and records; verify every documented command runs as written.
- [ ] 5.4 Run the full gate (pnpm check, pnpm validate:composition, pnpm gen:check, pnpm validate:repo) and fix the failures before the change is ready for review.
  - Prerequisite: the design pass in issues.md (issue 37) lands first; the gate alone does not close this task.

  Gate result (2026-12-03): typecheck, lint, build, gen:check (844), validate:composition (20 ok) and
  validate:repo (1886 files) are green; the current gate evidence is the lane-5 run at ad8a2bb: pnpm check followed by a retry of the failed step passed 265/265 test files with 5490 passed / 16 skipped (exit 0); two host-wiring real-timer flakes failed once under full load and passed in isolation and on retry; validate:composition, gen:check, and validate:repo are clean; the design pass in issue 37 stays the separate 5.4 prerequisite
  (265 files) in five runs. The two remaining failures are real-timer flakes in
  packages/plugin-workflows/test/host-wiring.test.ts owned by other in-flight changes; both pass in
  isolation and none touches this change. 5.4 stays unchecked until the shared suite is green.

Workflow follow-up (untracked):

- Run the task-review and spec-review gates for every checked task before archiving.
- Archive the change after the review requirements are satisfied.
