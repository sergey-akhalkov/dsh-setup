# goal-continuity Specification

## Purpose

Keeps an existing DSH goal alive across recoverable harness stops while leaving real blockers and explicit user intent untouched.

## Requirements

### Requirement: Continuity supervision boundary

The continuity supervisor SHALL supervise only a root agent's current goal and SHALL use only the
DSH goal service plus non-waking agent delivery. It MAY create, disarm, resume, extend the round cap,
block an active goal with a terminal reason, and inject a notice. It MAY observe the session's own
log and the workspace's local checkpoint records as evidence for a continuation decision; such an
observation MUST NOT start, continue, or cancel a turn. The continuity supervisor MUST NOT call the
model, start or cancel a turn, spawn a session, or use a waking delivery. The recovery capability is
a separate responsibility of the same plugin: it MAY request one bounded compaction, and it MUST NOT
change a goal except through the supervisor's disarm, resume, or block rules. The block-review gate is
a separate responsibility of the same plugin: for one proposed `blocked` update it MAY start one
bounded, read-only subagent and deny or allow that tool call, and it MUST NOT start, continue, or
cancel a turn or change the goal. The same gate also reviews a root agent's `ask_user_question` call
in an open goal round of an active goal: it MAY start one bounded, read-only subagent and deny or
allow that tool call, and it MUST NOT start, continue, or cancel a turn, and MUST NOT block, pause,
resume, or complete the goal. The work-checkpoint capability is a separate responsibility of the same
plugin: it MAY steer one checkpoint request and record the checkpoint, and it MUST NOT start an idle
agent, continue a goal, revive a stopped turn, or change it. The duplicate decision guard is a
separate responsibility of the same plugin: it MAY deny one `ask_user_question` for a decision
already pending, and it MUST NOT start, continue, or cancel a turn or change the goal.

#### Scenario: Root agent is supervised

- **WHEN** a root agent has a current goal
- **THEN** the supervisor may act on that goal under the requirements below

#### Scenario: Fork and subagent are excluded

- **WHEN** a forked or subagent session has a current goal
- **THEN** the supervisor acts on nothing and delivers no notice for that session

#### Scenario: Notice delivery never starts a turn

- **WHEN** the supervisor delivers a notice to an idle agent
- **THEN** the agent remains idle and no model turn starts

#### Scenario: Goal creation is a goal-service call

- **WHEN** the supervisor adopts a goal
- **THEN** it calls the goal service and starts no model turn or session

#### Scenario: Evidence read is not continuation

- **WHEN** the supervisor reads the session log or a checkpoint record to decide a continuation
- **THEN** the read starts no turn, calls no model, and changes no goal phase or activation

#### Scenario: Block review is not continuation

- **WHEN** a root agent proposes a block and the block-review gate reviews it
- **THEN** the gate starts at most one review subagent and returns a tool-call decision, and no model
  turn or goal continuation starts from the review

#### Scenario: Question review is not continuation

- **WHEN** a root agent asks a question in an open goal round and the gate reviews it
- **THEN** the gate starts at most one review subagent and returns a tool-call decision, and no model
  turn, goal phase, or goal continuation starts from the review

#### Scenario: Speed review is not continuation

- **WHEN** a profile carries the removed `speedReview` configuration
- **THEN** no review child starts and no root model turn or goal continuation starts from that
  configuration

#### Scenario: Checkpoint is not continuation

- **WHEN** a substantial turn close is checkpointed
- **THEN** the plugin does not start an idle agent and does not change the goal, and the goal driver
  may continue only after the turn closes

#### Scenario: Mid-turn request is not continuity

- **WHEN** the work-checkpoint capability steers a periodic checkpoint request
- **THEN** the supervisor does not start, continue, cancel, or change a goal

#### Scenario: Duplicate guard is not continuation

- **WHEN** the duplicate decision guard denies a second ask
- **THEN** no turn starts or changes and the goal is unchanged

### Requirement: Active disarmed goal reconciliation

When the row is enabled and a root agent is settled with a current goal in phase `active` and activation `disarmed`, the supervisor SHALL resume it, unless a suppression, a restart policy, an exhausted budget, the checkpoint-evidenced continuation rule, the no-effect round rule, or a pending retry delay applies. A stale goal reference MUST NOT fail the session; the supervisor re-reads the current goal.

#### Scenario: Non-goal turn aborted by a recoverable cause

- **WHEN** a non-goal turn is aborted by a recoverable hook cause and the turn settles with the goal active and disarmed and no withholding rule applies
- **THEN** the supervisor resumes the goal and records one notice

#### Scenario: Evidence withholds the resume

- **WHEN** a settled turn leaves the goal active and disarmed and the recorded evidence withholds continuation
- **THEN** the supervisor does not resume the goal, records one notice naming that evidence, and leaves the goal active and disarmed

#### Scenario: Stale goal reference

- **WHEN** the goal revision changed between the read and the resume
- **THEN** the supervisor reads the current goal again and does not throw

### Requirement: Restart policy

The supervisor SHALL treat the first observation of an agent after process start as a restart.
`resumeAfterRestart: false` MUST NOT resume an active disarmed goal. `true` SHALL resume it once only
when no marker, withholding, or missing state is present. `unattended` SHALL resume it once under the
same condition and applies to an adopted or manually created goal; origin does not affect the
decision. A disarm observed later SHALL follow the reconciliation requirement.

#### Scenario: Restart does not revive work by default

- **WHEN** the process starts with an active disarmed goal and `resumeAfterRestart` is false
- **THEN** the supervisor leaves the goal disarmed until a later in-process event or a user action

#### Scenario: Opt-in restart resume

- **WHEN** the process starts with an active disarmed goal, `resumeAfterRestart` is true, and no marker, withholding, or missing state is present
- **THEN** the supervisor resumes the goal once and records one notice

#### Scenario: Unattended restart resumes

- **WHEN** the process starts with an active disarmed goal, `resumeAfterRestart` is `unattended`, and no marker, withholding, or missing state is present
- **THEN** the supervisor resumes the goal once and records one notice

#### Scenario: A user stop blocks the restart rearm

- **WHEN** the process starts and a durable user-stop marker is newer than the last direct message
- **THEN** the supervisor resumes nothing for false, true, or unattended

#### Scenario: Withholding blocks the restart rearm

- **WHEN** the process starts and a done, unresolved, or pending-decision withholding is present
- **THEN** the supervisor resumes nothing and the withholding stays

#### Scenario: Missing state withholds

- **WHEN** the process starts and neither record exists or the records are unreadable
- **THEN** the supervisor resumes nothing

#### Scenario: Manual goal follows the same table

- **WHEN** the goal was created by the user rather than adopted
- **THEN** `false`, `true`, and `unattended` apply exactly as they do to an adopted goal

### Requirement: Goal-round hook abort pause prevention

When a goal-round `turn/end` carries a hook cause, the supervisor SHALL disarm the goal before the driver's idle settlement, so the driver does not record a pause for the cancelled goal round. The rule covers `loop-guard:reset:`, `loop-guard:final:`, and an unrecognized hook cause. It MUST NOT change the phase of a goal that is already `paused`, and it MUST NOT disarm for a user abort.

#### Scenario: Reset does not become a pause

- **WHEN** a goal round ends with a reset cause
- **THEN** the supervisor disarms the goal before the idle settlement and the driver records no pause

#### Scenario: Final stop does not become a pause

- **WHEN** a goal round ends with a final cause
- **THEN** the supervisor disarms the goal before the idle settlement and the driver records no pause

#### Scenario: Unrecognized hook cause does not become a pause

- **WHEN** a goal round ends with an unrecognized hook cause
- **THEN** the supervisor disarms the goal before the idle settlement and the driver records no pause

#### Scenario: User pause is untouched

- **WHEN** the goal is already paused by the user
- **THEN** the supervisor changes no phase

#### Scenario: User abort keeps its pause

- **WHEN** the user aborts a goal round rather than a hook cause
- **THEN** the supervisor does not disarm the goal and the driver's pause remains the user's stop

### Requirement: Reset at the round cap

When an active disarmed goal has `roundsStarted` at or above `maxGoalRounds` and no continuation rule stops it — for example after a direct user message cleared a reset stop — the supervisor SHALL extend `maxGoalRounds` by the configured extension under the per-goal extension budget before resuming. At the reset itself the reset stop is a continuation rule, so no extension happens and the notice names the cap as the prerequisite for `/goal resume`. When no continuation rule stops it and the extension budget or the hard total cap is exhausted, it MUST NOT resume and SHALL block the goal with `continuity-stopped` and a bounded reason.

#### Scenario: Reset on the last permitted round

- **WHEN** a direct user message cleared a reset stop and the capped active disarmed goal is reconciled with extension budget available
- **THEN** the supervisor extends the cap, resumes the goal, and records one notice

#### Scenario: Withheld reset extends no cap

- **WHEN** a reset leaves an active disarmed goal at or above its round cap
- **THEN** the supervisor extends no cap, resumes nothing, leaves the phase active, and records one notice naming the reset

#### Scenario: No extension capacity at the cap

- **WHEN** a capped unsuppressed active disarmed goal has no extension budget or no hard-cap room left
- **THEN** the supervisor resumes nothing and blocks the goal with `continuity-stopped` and the reason

### Requirement: Bounded round-cap extension

When the current goal is `blocked` with `blockedReason.code` exactly `round-limit`, the supervisor SHALL raise `maxGoalRounds` by the configured extension and resume the goal, within the per-goal extension budget and the hard total cap. On exhaustion it MUST keep the goal blocked and inject one non-waking notice. It MUST NOT change a block whose code is `model-reported`.

#### Scenario: Round limit is extended

- **WHEN** the goal is blocked with code `round-limit` and the extension budget is available
- **THEN** the supervisor raises the cap by the configured amount, resumes the goal, and records one notice

#### Scenario: Extension budget exhausted

- **WHEN** the goal reaches `round-limit` after the per-goal extension budget is spent
- **THEN** the supervisor keeps the goal's native `round-limit` block as the visible record and injects one non-waking notice

#### Scenario: Model block is untouched

- **WHEN** the goal is blocked with code `model-reported`
- **THEN** the supervisor changes nothing and does not resume

### Requirement: User abort policy

A user abort of a goal round MUST suppress automatic resumes until the next direct user message. Under the default `resumeAfterUserStop` policy `never`, a user abort of a turn that is not a goal round MUST also suppress automatic resumes until the next direct user message, MUST disarm an armed goal so it cannot continue on its own, and SHALL record one notice. With `resumeAfterUserStop` set to `non-goal`, the supervisor MAY re-arm the goal once that turn settles, and it MUST apply the checkpoint-evidenced continuation rule and the no-effect round rule first. A user abort MUST NOT be read as evidence that the goal is incomplete or that work remains.

#### Scenario: Stop during a goal round is respected

- **WHEN** the user aborts a goal round
- **THEN** the supervisor suppresses resumes until the next direct user message

#### Scenario: Stop on a non-goal turn does not kill the goal

- **WHEN** the user aborts a turn that is not a goal round
- **THEN** the goal keeps its phase under either policy and is never paused, blocked, or completed, so a later direct user message or an explicit resume still applies, and no resume follows from the abort alone

#### Scenario: Strict stop policy

- **WHEN** the user aborts a turn that is not a goal round and `resumeAfterUserStop` is `never`
- **THEN** the supervisor suppresses resumes until the next direct user message, resumes nothing, records one notice, and this is the shipped default

#### Scenario: Opt-in non-goal Stop is evidenced

- **WHEN** the user aborts a turn that is not a goal round, `resumeAfterUserStop` is `non-goal`, and the recorded evidence withholds continuation
- **THEN** the supervisor does not resume the goal and records one notice naming that evidence

#### Scenario: Stop is not evidence of remaining work

- **WHEN** the user aborts any turn
- **THEN** the plugin does not treat the abort itself as proof that the objective has unfinished work

### Requirement: Terminal hook and infrastructure stop suppression

The supervisor MUST NOT block an active goal for an agent-only cause when recovery is enabled. A
`loop-guard:final:`, unrecognized hook cause, `max-tokens` end, or agent error SHALL enter the
compaction recovery. A `loop-guard:reset` is owned by loop-guard's automatic follow-up and MUST NOT
enter the ladder or be resumed by the supervisor. A user pause or Stop keeps its own policy and
marker. When `recovery.enabled` is false, an agent-only stop SHALL block with `continuity-stopped`.

#### Scenario: Final hook stop on a goal round

- **WHEN** a goal round ends with a final cause and the pause was prevented
- **THEN** the supervisor attempts the compaction recovery and does not block before it

#### Scenario: Final hook stop on a non-goal turn

- **WHEN** a non-goal turn ends with a final or unrecognized hook cause and the goal is active and disarmed
- **THEN** the supervisor attempts the compaction recovery

#### Scenario: Infrastructure stop

- **WHEN** a turn ends with `max-tokens` or the agent reports an error
- **THEN** the supervisor attempts the compaction recovery

#### Scenario: User pause is preserved

- **WHEN** the goal is already paused by the user
- **THEN** the supervisor leaves the phase and reason unchanged

#### Scenario: Recovery disabled blocks

- **WHEN** `recovery.enabled` is false and a final or agent error occurs
- **THEN** the goal blocks with `continuity-stopped` and the watchdog resumes nothing

#### Scenario: Recovery failure retries with a changed route

- **WHEN** the compaction recovery is vetoed by a retryable failure and the retry count is below the bound
- **THEN** the supervisor records the cause, disarms the goal without a withholding, and resumes it with
  a changed-route directive naming the next action

#### Scenario: No-effect rounds do not veto the ladder

- **WHEN** the second consecutive terminal round makes no write, worker start, or checkpoint while the
  retry count is below the bound
- **THEN** the retry counter governs, the no-effect rule does not withhold, and the next retry runs

#### Scenario: Ordinary compaction error enters the ladder

- **WHEN** the compactor throws an ordinary error or returns no safe range
- **THEN** the supervisor enters the retry ladder instead of blocking

#### Scenario: Busy or disposal does not count

- **WHEN** the compactor reports busy or agent disposal rejects it
- **THEN** the claim is preserved without a resume and the retry count does not increment

#### Scenario: User cancellation releases the claim

- **WHEN** a user Stop cancels the compaction
- **THEN** the Stop marker stays, the claim is released, and no resume or retry increment follows

#### Scenario: Retry count spans resumes and revisions

- **WHEN** three consecutive retry attempts settle on distinct turns and the goal revision advances
- **THEN** the count still reaches `recovery.maxContinuityStops` and duplicate settlement events for one
  attempt count once

#### Scenario: Effective round resets the retry count

- **WHEN** a retried round makes a successful write, worker start, or checkpoint
- **THEN** the retry count resets and the next terminal stop starts the ladder again

#### Scenario: Watchdog disabled still retries

- **WHEN** `watchdogSeconds` is 0 and a retryable terminal stop occurs
- **THEN** the terminal-stop handler performs the single resume and the watchdog performs none

#### Scenario: Retry bound asks a wall question

- **WHEN** the retry count reaches `recovery.maxContinuityStops`
- **THEN** the supervisor steers one wall-question requirement and starts no block before its answer

#### Scenario: Successful wall question resumes

- **WHEN** the wall question is dispatched, returns `pending`, and the declared default is assumed
- **THEN** the next round takes the confirmed recommended route with no duplicate ask and no manual
  resume

#### Scenario: Failed wall-question dispatch blocks

- **WHEN** the steered turn settles without a dispatched `ask_user_question` because of an agent error or
  a review denial
- **THEN** the goal blocks with `continuity-stopped` naming the failed steer and the steer is not reissued

#### Scenario: Recurring stop after the wall question blocks

- **WHEN** a terminal stop recurs after a dispatched wall question without an effective round
- **THEN** the goal blocks with `continuity-stopped` and a bounded reason naming the options and the
  recommendation

#### Scenario: Done plan is not retried

- **WHEN** the latest plan declares `outcome: done`
- **THEN** the retry ladder does not re-arm the goal and the done withholding applies

### Requirement: Explicit user and model stop preservation

The supervisor MUST NOT resume a goal after a user pause, clear or complete, or a `model-reported` block, and MUST NOT change those states. It SHALL suppress automatic resumes until the next direct user message.

#### Scenario: User pause stays paused

- **WHEN** the user pauses the goal
- **THEN** the supervisor never resumes it automatically

#### Scenario: Model block is preserved

- **WHEN** the goal is blocked with code `model-reported`
- **THEN** the supervisor leaves the phase and reason unchanged

### Requirement: Visible bounded notices

Every automatic resume or cap extension SHALL deliver one bounded non-waking notice through the agent inbox; it MUST NOT start a turn. Every terminal refusal SHALL leave a visible record: a `continuity-stopped` block on the active goal, or the native `round-limit` block when the goal is already blocked for that reason. It SHALL inject one bounded non-waking notice naming the cause, the remaining budget, and the next action. A resume notice SHALL name the next action itself, and a notice that names no next action MUST NOT be delivered. A withheld resume SHALL inject one bounded non-waking notice naming the evidence it read and the user action that clears the suppression.

#### Scenario: Automatic action is explained

- **WHEN** the supervisor resumes a goal after a recoverable abort
- **THEN** one bounded notice names the cause, the retry count, and the next action, and an idle agent stays idle

#### Scenario: Resume notice carries the next action

- **WHEN** the supervisor resumes from a plan whose next action is readable
- **THEN** the notice carries that next action instead of a generic instruction to continue the objective

#### Scenario: Stopped continuation is visible

- **WHEN** the supervisor stops automatic continuation
- **THEN** one bounded non-waking notice names the evidence and the user action, and no model turn starts

#### Scenario: Terminal refusal is visible without a turn

- **WHEN** a terminal stop or an exhausted budget ends automatic continuation
- **THEN** the goal carries a `continuity-stopped` or native `round-limit` visible record with the reason, and no model turn starts

### Requirement: Bounded automatic continuation

The supervisor SHALL enforce a per-session resume budget, a per-goal round-extension budget, and a hard total round cap. A completed goal round MUST NOT refill the resume budget. When any budget is exhausted the supervisor MUST stop automatic continuation and report instead of retrying.

#### Scenario: Resume budget is exhausted

- **WHEN** the per-session resume budget is spent and another recoverable abort arrives
- **THEN** the supervisor does not resume and records the exhausted budget

#### Scenario: Hard total cap is enforced

- **WHEN** a round-cap extension would exceed the hard total cap
- **THEN** the supervisor leaves the goal blocked and records the cap

### Requirement: Composition and off switch

The capability SHALL be delivered as a Host-only composition row and a read-only reviewer preset
declaration in the same bundle fragment. The preset SHALL expose only read-only tools; the gate
SHALL apply the reviewer-scoped allowlist through the reviewer child's own scope. The preset SHALL
be selected only by the block review. A disabled row or `enabled: false` MUST restore stock DSH
behavior with no adoption, watchdog, recovery, disarm, resume, cap extension, block, suppression,
notice, block review, question review, or work checkpoint, including its periodic request, from the
plugin; the preset declaration remains installed but is selected only by the reviews. The shipped
defaults SHALL be enabled, `resumeAfterRestart: unattended`, `resumeAfterUserStop: never`,
`autoGoal: substantial`, `autoGoalMinToolCalls: 20`, `watchdogSeconds: 30`,
`watchdogGraceSeconds: 60`, `defaultOnPending: true`, `recovery.enabled: true`,
`blockReview.enabled: true`, `blockReview.reviewQuestions: true`, `checkpoint.enabled: true`, and
`checkpoint.periodic: true`; a profile MAY override them. A legacy `speedReview` object MUST be
accepted and ignored with a warning.

#### Scenario: Default composition

- **WHEN** a default profile mounts the row
- **THEN** recoverable in-session stops are translated, an idle goal is re-armed, an unattended
  restart resumes, a user Stop suppresses continuation, a proposed block is reviewed, a goal-round
  question is reviewed, a substantial pause is checkpointed, a mid-turn request is steered at the
  configured interval, and the gate selects the `goal-reviewer` preset

#### Scenario: Shipped periodic default

- **WHEN** the setup is installed
- **THEN** the goal-continuity row has `checkpoint.periodic: true` and `checkpoint.automation: false`

#### Scenario: Default Stop policy

- **WHEN** a profile mounts the row without setting `resumeAfterUserStop`
- **THEN** the effective policy is `never` and the generated patch records that value

#### Scenario: Default autonomy policy

- **WHEN** a profile mounts the row without setting the autonomy fields
- **THEN** the effective `autoGoal` is `substantial`, the watchdog is 30 seconds, an eligible pending default is allowed, and `resumeAfterRestart` is `unattended`

#### Scenario: Shipped assumption policy

- **WHEN** the setup bundle is installed
- **THEN** the generated row carries `assumptionPolicy: reversible` and a standalone plugin install defaults to `operational`

#### Scenario: Auto-goal off

- **WHEN** the profile sets `autoGoal: off`
- **THEN** no goal is adopted and a goal the user creates is still supervised

#### Scenario: Composition validator

- **WHEN** the setup defaults change
- **THEN** `scripts/validate-composition.ts` asserts the effective autonomy defaults and `pnpm validate:composition` passes

#### Scenario: Preset declaration is installed

- **WHEN** the setup is installed
- **THEN** the composed profile contains the `preset-goal-reviewer` declaration, the preset exposes
  only read-only tools, and the reviews apply the reviewer-scoped allowlist to the child

#### Scenario: Disabled row restores stock behavior

- **WHEN** the row is disabled or `enabled` is false
- **THEN** the plugin performs no adoption, watchdog, recovery, disarm, resume, extension, block,
  suppression, notice, block review, question review, or checkpoint request, and the unused preset
  changes nothing

#### Scenario: Legacy speed review configuration

- **WHEN** a profile still sets a `speedReview` object
- **THEN** the plugin loads, reports one warning, and runs no speed review

### Requirement: Block review gate

The plugin SHALL register a pre-execute gate for a root agent's `update_goal` call with `action: "blocked"` on an active goal. The gate SHALL deny the call when an independent review finds an authorized non-user route, and SHALL allow it only when the review confirms a user-only blocker or a configured policy explicitly allows an unverified block. The gate MUST NOT review a subagent call, a non-block action, or a stale revision.

#### Scenario: Authorized code route

- **WHEN** the block reason names a library, sibling-repository, test, or testability change that the agent is authorized to make
- **THEN** the gate denies the call with that route as the next action and the goal stays active

#### Scenario: User-only blocker

- **WHEN** the review confirms an action or knowledge that only the user has
- **THEN** the gate allows the block and the exact user-only action becomes visible to the user

#### Scenario: Unverified policy allow

- **WHEN** the configured unavailable or exhausted policy allows an unverified block
- **THEN** the gate allows the call, marks the record unverified, and injects a visible notice

#### Scenario: Non-block update

- **WHEN** a root agent updates a goal with an action other than `blocked`
- **THEN** the gate does not review the call

#### Scenario: Subagent update

- **WHEN** a subagent calls `update_goal` with `action: "blocked"`
- **THEN** the gate does not review the call

#### Scenario: Stale goal reference

- **WHEN** the call's goal id or revision is not the current goal
- **THEN** the gate does not review it and the goal tool's own validation applies

### Requirement: Block review eligibility

The gate SHALL skip a call below the effective `blockedAfterConsecutiveRounds` threshold only when the call is a goal-round call. A direct user message that does not explicitly request the block SHALL be reviewed regardless of the threshold. An explicit block request in the open turn SHALL bypass the review.

#### Scenario: Premature goal-round call

- **WHEN** a goal-round call proposes a block below the effective threshold
- **THEN** the gate starts no review, charges no review budget, and the goal tool's own rejection applies

#### Scenario: Direct-human continue

- **WHEN** a direct user message asks to continue and the goal is below the threshold, and the model proposes a block
- **THEN** the gate reviews the block instead of applying the threshold bypass

#### Scenario: Explicit block request

- **WHEN** the user explicitly asks for the block in the open turn
- **THEN** the gate does not review the call

### Requirement: Read-only review execution

The gate SHALL apply a reviewer-scoped tool allowlist through the reviewer child's own scope after the preset is mounted and before its first execution, when the preset tools are inherited and restrictable. The allowlist admits only read-only tools and filters inherited global mutation tools. A preset-scope restriction fails because it sees its own tools as current registrations. The gate MUST NOT rely on the session sandbox; a failed restriction makes the review unavailable.

#### Scenario: Allowlist is applied

- **WHEN** the reviewer starts
- **THEN** its effective tool surface is the read-only allowlist and `mcp_call`, `delegate`, `edit`, `write`, `pwsh`, and the goal tools are inaccessible

#### Scenario: Preset-only tools remain valid

- **WHEN** `read`, `grep`, and `glob` are registered only in the preset and not globally
- **THEN** the child-scope allowlist accepts them, keeps them, and does not throw

#### Scenario: Mutation attempt is denied

- **WHEN** the reviewer attempts a mutation route
- **THEN** the tool is unknown or denied, and the review continues

#### Scenario: Sandbox independence

- **WHEN** the parent has an explicit `danger-full-access` override
- **THEN** the reviewer's effective tool surface is still the read-only allowlist, because the allowlist and not the sandbox is the enforcement

#### Scenario: Restriction fails

- **WHEN** the child-scope restriction cannot be applied or does not produce the allowlist
- **THEN** the gate treats the review as unavailable and follows the unavailable policy

### Requirement: Independent blocker review

The gate SHALL run one fresh-context subagent with the goal objective, the block reason, the last three goal rounds' tool calls and results, the user messages and standing grants, the runtime permission policy, and the workspace. The review MUST default to `not-blocker` when a non-user route exists and MUST NOT treat the block reason's conclusion as evidence.

#### Scenario: Sibling-repository incident

- **WHEN** the block asks for approval to edit a sibling repository while the runtime grants full file access
- **THEN** the review returns `not-blocker` with that edit as the next action

#### Scenario: Restart incident

- **WHEN** the block requires restarting the application or harness
- **THEN** the review returns `blocker` with the restart as the user-only action

#### Scenario: Changed obstacle

- **WHEN** the last three rounds show different obstacles rather than the same checkable condition
- **THEN** the review returns `not-blocker`

#### Scenario: Testability route

- **WHEN** the block needs a test-only activation, accessibility hook, or instrumentation change
- **THEN** the review returns `not-blocker` with that change as the next action

### Requirement: Block review verdict

The review SHALL return exactly one strict verdict: `blocker` with the exact user-only action, or `not-blocker` with one concrete next action. A verdict that is missing, ambiguous, or lacks its required field SHALL be treated as a review error, not as a blocker.

#### Scenario: Not-blocker verdict

- **WHEN** the review finds a non-user route
- **THEN** the verdict is `not-blocker` and names the next action

#### Scenario: Blocker verdict

- **WHEN** the review can prove no non-user route exists
- **THEN** the verdict is `blocker` and names the user-only action

#### Scenario: Malformed verdict

- **WHEN** the target returns prose, several verdicts, or a verdict without the required field
- **THEN** the gate treats it as a review error and follows the error policy

### Requirement: Block review record and reuse

The gate SHALL write an atomic, digest-bound record of each review with the goal id and revision, verdict, next action or user action, evidence summary, target identity, time, session, and whether the verdict is verified or an unverified policy allow. It SHALL reuse a matching verdict for the same digest and keep the record under the workspace's local state rather than a tracked file.

#### Scenario: Matching verdict is reused

- **WHEN** the same goal, block reason, and evidence digest are proposed again
- **THEN** the gate reuses the recorded verdict without a second subagent run

#### Scenario: Record is written

- **WHEN** a review completes
- **THEN** the local record names the verdict, target identity, goal revision, time, and verification state

#### Scenario: Unverified record

- **WHEN** a configured policy allows an unverified block
- **THEN** the record marks it unverified and the notice names the policy

### Requirement: Block review exhaustion

When the per-goal review bound is reached, the gate SHALL apply the configured exhausted policy. `deny` (default) SHALL leave the goal active and deny every further block proposal for that goal with a visible reason; `allow` SHALL allow the unverified block with a visible notice and an unverified record. A new proposal with different evidence SHALL NOT reset the bound; only raising `maxReviewsPerGoal` permits another review.

#### Scenario: Deny on exhaustion

- **WHEN** the goal reaches the review bound with the default `deny` policy
- **THEN** the gate denies further proposals, leaves the goal active, and names the exhausted budget

#### Scenario: Allow on exhaustion

- **WHEN** the goal reaches the review bound with the `allow` policy
- **THEN** the gate allows the unverified block with a visible notice and an unverified record

#### Scenario: New evidence does not reset the bound

- **WHEN** a new block proposal carries different evidence after the bound
- **THEN** the gate does not start another review and applies the exhausted policy

### Requirement: Standing grant recognition

The review SHALL include the workspace `AGENTS.md` and the machine-local standing-grant record in its evidence. A dated grant that covers the proposed action SHALL be treated as authorization, and the gate SHALL deny a permission block for a covered action. A grant SHALL NOT authorize a new product requirement, a destructive action, a credential, or a publication unless it names it.

#### Scenario: Covered action

- **WHEN** the user has granted a sibling-repository or testability change and the block asks for permission for that action
- **THEN** the gate denies the block as a permission blocker

#### Scenario: Scope limit

- **WHEN** the grant covers code changes but not a destructive action, credential, or publication
- **THEN** the out-of-scope action remains a user decision

#### Scenario: Runtime permission is independent

- **WHEN** no standing grant exists but the runtime grants full file access
- **THEN** a code edit is still not a permission blocker

### Requirement: Block review failure policy

By default a review that does not confirm a blocker leaves the goal active. The configured `allow` policy is an explicit exception: it SHALL allow the unverified block, mark the record unverified, and inject a visible notice. The default unavailable policy is `allow`; the default error and exhausted policies are `deny`. The gate MUST NOT fail the session.

#### Scenario: Target is unavailable with default allow

- **WHEN** no review provider is registered and the unavailable policy is the default
- **THEN** the gate allows the unverified block, marks the record unverified, and injects a visible notice

#### Scenario: Target is unavailable with deny

- **WHEN** the unavailable policy is `deny`
- **THEN** the gate leaves the goal active and records the reason

#### Scenario: Review error with default deny

- **WHEN** the target errors, times out, or returns an invalid verdict and the error policy is the default
- **THEN** the gate leaves the goal active and records the failure

#### Scenario: Review error with allow

- **WHEN** the error policy is `allow`
- **THEN** the gate allows the unverified block, marks the record unverified, and injects a visible notice

### Requirement: Block review configuration and off switch

The block review SHALL be enabled by default with a documented provider, model, reasoning effort, reviewer preset, effective `blockedAfterConsecutiveRounds`, question-review switch, timeout, per-goal review bound, error policy, unavailable policy, and exhausted policy. `blockReview.enabled: false` SHALL disable both review subjects and leave continuity supervision unchanged. `blockReview.reviewQuestions: false` SHALL disable only the question subject and leave block review unchanged. Disabling the plugin row or `enabled: false` SHALL remove both subjects and the work-checkpoint capability and restore stock behavior.

#### Scenario: Default configuration

- **WHEN** a profile mounts the row with default configuration
- **THEN** a proposed block is reviewed with the `goal-reviewer` preset before it takes effect, and a goal-round question is reviewed before it reaches the user

#### Scenario: Gate disabled

- **WHEN** `blockReview.enabled` is false
- **THEN** no block and no question is reviewed and continuity supervision still runs

#### Scenario: Question review disabled

- **WHEN** `blockReview.reviewQuestions` is false
- **THEN** a goal-round question reaches the user unreviewed and the block review still runs

#### Scenario: Non-default block threshold

- **WHEN** the profile sets the goal tool threshold to 5 and the block review's `blockedAfterConsecutiveRounds` to 5
- **THEN** a goal-round proposal at round 4 starts no review, and a goal-round proposal at round 5 is reviewed

#### Scenario: Invalid block review configuration

- **WHEN** a block review field, including `reviewQuestions`, is unknown, mistyped, or outside its range
- **THEN** plugin load fails with a field diagnostic

### Requirement: Question review gate

The plugin SHALL review a root agent's `ask_user_question` call through the pre-execute gate when the
current goal is active, the open turn is a goal round, and `blockReview.reviewQuestions` is true. It
SHALL allow and record an operational question that declares a reversible default, allow a user-only
answer, and deny a question whose only route is one the agent can take itself with no default. It MUST
NOT review a direct-human turn, a subagent call, or a call with no active goal, and MUST NOT change
the goal.

#### Scenario: Non-user route

- **WHEN** a goal-round question offers to narrow the scope, accept a partial result, defer work, or
  avoid difficulty with no reversible default while the agent can continue the objective itself
- **THEN** the gate denies the call with one concrete next action and the goal stays active

#### Scenario: Recommended option is not evidence

- **WHEN** the question marks one option `(Recommended)` that is a route the agent can take itself and
  declares no reversible operational default
- **THEN** the denial names that option as the next action and the question does not reach the user

#### Scenario: Operational default is allowed

- **WHEN** a goal-round question declares a reversible operational default and offers it as the
  recommended option
- **THEN** the gate allows the call, records the operational classification and default, and the timed
  pending result is eligible for an authenticated assumption

#### Scenario: User-only answer

- **WHEN** the answer requires knowledge or authority only the user has, such as a credential, a
  product decision, a publication, or an irreversible action
- **THEN** the gate allows the question to reach the user

#### Scenario: Direct-human turn

- **WHEN** the question is asked in a turn opened by a direct user message
- **THEN** the gate does not review it

#### Scenario: Notification-driven turn is reviewed

- **WHEN** the question is asked in a turn opened by a subagent settlement, a loop-guard notice, or a
  goal round of the active goal
- **THEN** the gate reviews it as an agent-initiated turn

#### Scenario: Subagent question

- **WHEN** a subagent calls `ask_user_question`
- **THEN** the gate does not review it

#### Scenario: Inactive goal

- **WHEN** there is no current goal, or its phase is not `active`
- **THEN** the gate does not review the question

### Requirement: Question review evidence and verdict

The review SHALL treat the call's JSON-normalized arguments as the question subject and SHALL include
it with the same bounded, redacted evidence the block review uses. The verdict SHALL be `not-blocker`
when the agent can answer or proceed itself, and `blocker` only when the answer needs knowledge or
authority only the user has. An operational classification SHALL carry the declared default,
`reversible: true`, and a `resource`: `workspace` for a reversible means inside the agent's own
workspace, or `granted` for a reversible restore-after change to a user-owned resource a dated
standing grant covers. A user-performed physical action, an irreversible environment change, a
product decision, a credential, and a publication are `user-only`. A denial SHALL name one concrete
next action the agent can take now.

#### Scenario: Bounded redacted subject

- **WHEN** the call carries several long questions and options
- **THEN** the subject is bounded and redacted before it leaves the process

#### Scenario: Discoverable answer

- **WHEN** the objective, the workspace instructions, a standing grant, or the recorded tool results already decide the question
- **THEN** the verdict is `not-blocker` and the next action is to act on that answer

#### Scenario: Scope-reduction question

- **WHEN** the question proposes to shrink the objective because the work is difficult, unstable, or slow
- **THEN** the verdict is `not-blocker` and the next action continues the full objective

#### Scenario: Workspace operational choice

- **WHEN** the question declares a reversible means inside the agent's workspace as its default
- **THEN** the classification is `operational` with `resource: workspace` and the default

#### Scenario: Grant-covered reversible fixture is operational

- **WHEN** the question declares a reversible restore-after fixture on a resource the standing grant
  covers and the user's answer is genuinely needed
- **THEN** the classification is `blocker` with `classification.kind: operational`, `resource: granted`,
  the declared default, and `reversible: true`

#### Scenario: User-performed physical action stays user-only

- **WHEN** the answer needs the user to restart an application, attach hardware, press a control, or
  make an irreversible environment change
- **THEN** the classification is `user-only` and no default is recorded

### Requirement: Question review record, reuse, and bound

Each question review SHALL write the shared digest-bound record marked with the subject `question`,
and SHALL reuse a matching verdict without a second subagent run, except after a restart when the
in-process trust is empty: the gate SHALL run one fresh review for the restored pending ask, charge it
to the per-goal bound, and never restore trust from the cached file alone. The trust key SHALL cover
the complete classification, including `resource`, and a cached verdict SHALL be promoted only when it
matches the trusted classification. Question and block reviews SHALL share the per-goal review bound
and the error, unavailable, and exhausted policies. When the bound is reached the gate SHALL apply the
exhausted policy to the question call.

#### Scenario: Record subject

- **WHEN** a question review completes
- **THEN** the local record names the subject `question`, the verdict, the target identity, the goal revision, the time, and the verification state

#### Scenario: Matching verdict is reused

- **WHEN** the same goal, question subject, and evidence digest are proposed again
- **THEN** the gate reuses the recorded verdict without a second subagent run

#### Scenario: Restart with a cache entry re-reviews

- **WHEN** the process restarts with a matching review record on disk and no in-process trust
- **THEN** the gate runs one fresh review for the restored ask, charges the bound, and the cached file
  alone restores nothing

#### Scenario: Resource-only change is not trusted

- **WHEN** a cached record changes only `resource` from `granted` to `workspace`
- **THEN** the trust key no longer matches and the cached verdict is not promoted

#### Scenario: Shared bound

- **WHEN** the per-goal review bound is spent
- **THEN** the gate applies the exhausted policy to the next question without starting a review, and the default policy denies the question and leaves the goal active

#### Scenario: Review failure

- **WHEN** the reviewer target is unavailable, errors, times out, or returns an invalid verdict
- **THEN** the configured policy applies to the question call, and a denying policy leaves the goal active and lets the turn continue without the question

### Requirement: Continuation evidence

Before deciding continuation, the supervisor SHALL read the latest successful `work_checkpoint` plan recorded after the most recent user signal and at or before the settled turn, counting a plan from that turn or the one before. A user signal is a direct message, an answered `ask_user_question`, or a timed `ask_user_question` that returned `pending`; only a direct message or an answer carries a decision, and a pending result settles the ask without deciding it. The decision runs at every settled turn of an active goal, whatever its activation. An older, stale, absent, or unreadable plan is no evidence, and reading it MUST NOT change the goal phase.

#### Scenario: Armed goal is decided too

- **WHEN** a goal round of an armed goal settles
- **THEN** the supervisor reads the continuation evidence for that turn before the driver can admit the next round

#### Scenario: A user answer invalidates the earlier plan

- **WHEN** the user sends a direct message and no new plan is recorded afterwards
- **THEN** a plan from before that message is not evidence for the next settled turn, and the unevidenced rule applies instead

#### Scenario: An answered question invalidates the plan that asked it

- **WHEN** a plan names a `user_decision` bottleneck and the model asks through `ask_user_question` and receives an answer
- **THEN** that plan is not evidence for the next settled turn, so the decision the user supplied cannot replay as a stop

#### Scenario: A pending question invalidates the plan that asked it

- **WHEN** a plan names a `user_decision` bottleneck and the timed `ask_user_question` returns `pending`
- **THEN** that plan is not evidence for the next settled turn, so the unanswered decision cannot replay as a stop; the pending result is not an answer and is not permission

#### Scenario: Stale plan is no evidence

- **WHEN** the latest plan is older than the turn before the settled turn
- **THEN** the supervisor treats it as absent and uses it neither to withhold nor to justify a resume

#### Scenario: Unreadable plan is no evidence

- **WHEN** the latest record cannot be parsed or lacks a required field
- **THEN** the supervisor treats it as absent and does not fail the session

#### Scenario: Evidence read changes no goal

- **WHEN** the supervisor reads the evidence for a continuation decision
- **THEN** the goal keeps its phase and activation, so a later user message or an explicit resume still applies

### Requirement: Evidence stops automatic continuation

A fresh plan that declares `outcome: done` MUST stop and write a done withholding. A plan that names
a `user_decision` bottleneck MUST stop when the decision is unresolved or pending; an `answered` or
eligible `assumed` decision MUST continue. A pending ask with no outcome MUST write a pending-decision
withholding and start no round. A user-aborted goal round and a terminal end reason keep their own
record. The phase MUST NOT change.

#### Scenario: Terminal end reason keeps its own stop

- **WHEN** a turn with a stopping plan ends at the token limit, an agent error, or a final hook cause
- **THEN** the terminal policy delivers the single notice and record, no evidence notice is added, and the plan still counts as recorded evidence for the next settled round

#### Scenario: Done plan stops an armed goal

- **WHEN** a goal round leaves the goal active and armed and the latest fresh plan declares `outcome: done`
- **THEN** the supervisor disarms the goal, writes the done withholding, records one notice, and leaves the phase active

#### Scenario: Done plan withholds a disarmed resume

- **WHEN** the goal is active and disarmed and the latest fresh plan declares `outcome: done`
- **THEN** the supervisor does not resume the goal, writes the withholding, and records one notice naming the plan

#### Scenario: User-decision bottleneck stops continuation

- **WHEN** the latest fresh plan declares `outcome: continue`, names a `user_decision` bottleneck, and has no answered or eligible assumed outcome
- **THEN** the supervisor disarms an armed goal or resumes nothing, writes the withholding, and records one notice naming the bottleneck and the plan's next action

#### Scenario: Assumed default continues

- **WHEN** the latest fresh plan names a `user_decision` bottleneck and carries an eligible `assumed` decision authenticated by its ask call and declared default
- **THEN** the supervisor continues, the notice names the assumed option, and no second question is asked

#### Scenario: Host assumption continues without a plan entry

- **WHEN** a timed ask returned `pending` and an authenticated host assumption covers its declared default before any checkpoint carries it
- **THEN** the supervisor starts the next round, writes no pending-decision withholding, and the next checkpoint merges the assumption

#### Scenario: Pending ask without an assumption withholds the round

- **WHEN** a timed ask returned `pending`, its default is not assumption-eligible, and no outcome is recorded
- **THEN** the supervisor writes the pending-decision withholding and starts no next goal round

#### Scenario: Independent lane continues while the decision waits

- **WHEN** a pending decision blocks one lane and another lead-owned lane is runnable in the current turn
- **THEN** the current turn works the independent lane, its checkpoint marks the dependent lane `blocked`, and only the next autonomous round waits

#### Scenario: Independent work closes withheld

- **WHEN** the checkpoint names the unassumable `user_decision` and records the independent work
- **THEN** the close is refused with the visible UNCHECKED notice after the gate bound and no next goal
  round starts

#### Scenario: Persisted late answer is read

- **WHEN** a late answer is persisted into the checkpoint record without a model-supplied decision
- **THEN** the supervisor reads the persisted decision, releases the withholding, and starts the next round

#### Scenario: Pending ask withholds

- **WHEN** a timed ask returned `pending` and no outcome is recorded
- **THEN** the supervisor writes the pending-decision withholding and starts no next round

#### Scenario: Resumable plan stops nothing

- **WHEN** the latest fresh plan declares `outcome: continue` with a worker-start or lead-action bottleneck
- **THEN** the plan stops nothing, an armed goal keeps running, and a disarmed goal is resumed

### Requirement: Continue plan supplies the next action

A fresh plan that withholds nothing SHALL supply the resume notice's next action, taken from the plan's own `next` text.

#### Scenario: Continue plan resumes with its next action

- **WHEN** the latest fresh plan declares `outcome: continue` without a `user_decision` bottleneck
- **THEN** the supervisor resumes the goal and the notice carries the plan's next action

### Requirement: Unevidenced resume asks for a decision

A resume with no fresh plan SHALL deliver a notice that requires the next round to either make a concrete step or record a `work_checkpoint` plan. The notice MUST NOT instruct the agent to continue the objective without naming what to do.

#### Scenario: No-evidence resume requests a decision

- **WHEN** the supervisor resumes a goal with no fresh plan
- **THEN** the notice requires a concrete step or a recorded plan, and names both outcomes

#### Scenario: Generic continuation is not delivered

- **WHEN** the supervisor resumes a goal
- **THEN** the notice does not consist of an instruction to continue the current objective

### Requirement: No-effect round stop

A goal round is no-effect when it made no successful write, no worker start, and no successful `work_checkpoint`. Every settled round counts, whatever its end reason. Two consecutive no-effect rounds MUST stop continuation the same way on a recoverable end reason. A user-aborted goal round and a terminal end reason keep their own record. An effective round or a direct message resets the count, and the phase MUST NOT change.

#### Scenario: First no-effect round is tolerated

- **WHEN** a goal round is no-effect and no earlier consecutive no-effect round applies
- **THEN** the supervisor may continue normally under the other continuation rules

#### Scenario: Second consecutive no-effect round stops

- **WHEN** two consecutive goal rounds are no-effect
- **THEN** the supervisor disarms an armed goal or resumes nothing for a disarmed one, records one notice naming the no-effect rounds, and leaves the phase active

#### Scenario: Aborted no-effect rounds count

- **WHEN** two consecutive goal rounds end through an aborted turn and neither produced a write, a worker start, or a checkpoint
- **THEN** the supervisor stops automatic continuation as it does for two completed no-effect rounds

#### Scenario: Effective round resets the count

- **WHEN** any goal round makes a write, starts a worker, or records a checkpoint
- **THEN** the no-effect count is zero and a later no-effect round is tolerated again

#### Scenario: Direct message resets the count

- **WHEN** the user sends a direct message
- **THEN** the no-effect count is zero

### Requirement: User abort outranks a continuation stop

A user abort of a goal round ends that turn through the driver's pause, which is the durable record of the user's decision. A continuation stop MUST NOT disarm such a round and MUST NOT pre-empt that pause; the evidence and the count are still recorded and the stop applies to the next settled round. A user abort of any other turn follows the configured policy: `never` disarms an armed goal and suppresses, while `non-goal` applies the continuation evidence and may continue.

#### Scenario: User Stop on a no-effect goal round keeps its pause

- **WHEN** the second consecutive no-effect round is a goal round the user aborted
- **THEN** the supervisor disarms nothing, the driver records the pause, and the count and evidence are still recorded

#### Scenario: Strict policy Stop stops an armed goal

- **WHEN** the user aborts a turn that is not a goal round, `resumeAfterUserStop` is `never`, and the goal is armed
- **THEN** the supervisor disarms the goal and suppresses the resume, and the phase stays active

#### Scenario: Opt-in policy Stop follows the evidence

- **WHEN** the user aborts a turn that is not a goal round, `resumeAfterUserStop` is `non-goal`, and a fresh plan allows continuation
- **THEN** an armed goal keeps running and a disarmed goal is resumed, so the opt-in differs from `never`

### Requirement: Loop-guard reset stops continuation

A goal round that ends on a `loop-guard:reset` hook cause SHALL NOT be resumed by the supervisor. The
guard's automatic follow-up turn owns the reset recovery and starts it once. When the follow-up
settles with a resumable checkpoint and no user Stop, the supervisor SHALL clear the reset suppression
and apply the ordinary rules; a done plan or user Stop SHALL withhold. The goal stays `active`. At the
round cap the cap rule applies before any later resume.

#### Scenario: Guard reset is not continued

- **WHEN** a goal round is aborted by a `loop-guard:reset` hook cause and the guard will start its follow-up
- **THEN** the supervisor resumes nothing, records one notice naming the follow-up, and leaves the goal active

#### Scenario: Follow-up releases the suppression

- **WHEN** the guard's follow-up settles with a resumable checkpoint and no user Stop
- **THEN** the supervisor clears the reset suppression and the ordinary rules may resume

#### Scenario: Follow-up done withholds

- **WHEN** the follow-up settles with a done plan or a user Stop
- **THEN** no resume follows

#### Scenario: Reset at the cap extends nothing

- **WHEN** a reset leaves an active disarmed goal at its round cap
- **THEN** the supervisor extends no cap, resumes nothing, leaves the phase active, and its notice names the cap as the prerequisite for an explicit resume

#### Scenario: A user signal continues the goal

- **WHEN** the user sends a direct message after a reset stop
- **THEN** the suppression clears and the ordinary continuation rules apply

#### Scenario: Paused goal is never resumed

- **WHEN** the goal is paused
- **THEN** the supervisor does not resume it

### Requirement: An earlier stop keeps its own notice

When the continuation decision for a reset-aborted round already stopped it, the supervisor MUST keep that cause, its suppression, and its single notice, and MUST NOT add a reset notice or replace the cause.

#### Scenario: Evidence keeps its own notice

- **WHEN** a goal round is aborted by a reset and the preceding continuation decision already stopped it with a plan or no-effect notice
- **THEN** the existing suppression and its single notice stay, and no reset notice is added

### Requirement: Explicit resume acknowledges an answered decision

When continuation is withheld for an answered ask with no amended checkpoint, a successful explicit
owner `/goal resume` SHALL write a replayable acknowledgment scoped to the goal, the ask named by
the persisted hold, and that ask's observed answer event, covering that ask only, and SHALL persist
it in every case. If another wait remains, the goal finishes disarmed with zero new rounds; if this
was the last wait, the resume releases the hold and the resumed round runs. An automatic or stale
resume, a newer answer, another ask or goal, and a remaining wait MUST NOT release.

#### Scenario: The resumed round settles without re-holding

- **WHEN** the owner resumes after an answered ask and the resumed round settles with no amendment
- **THEN** the acknowledgment covers that ask and the next close does not recreate the hold

#### Scenario: An automatic resume does not release

- **WHEN** the supervisor resumes the goal without an explicit owner resume
- **THEN** the answered-ask hold remains and no acknowledgment is written

#### Scenario: A still-pending second ask keeps the hold

- **WHEN** one answered ask is acknowledged but another ask in the session is still pending
- **THEN** the acknowledgment of the answered ask is persisted while continuation stays withheld until
  that second ask resolves, and settling the second ask does not recreate the first hold

#### Scenario: A pending second ask admits no round

- **WHEN** the goal is withheld for an answered ask and a second ask is still pending, and the owner
  runs an explicit `/goal resume`
- **THEN** the acknowledged ask is covered, the driver admits zero new rounds for that command, and
  the goal arms only after the second ask resolves

#### Scenario: Replay covers only the ask the hold names

- **WHEN** the persisted hold names ask A, ask B answers afterwards, and the owner then runs one
  genuine explicit resume
- **THEN** only A receives coverage, B stays outstanding, and the command admits no round while B
  remains

### Requirement: Compaction-only recovery

A `loop-guard` final, `max-tokens`, agent error, or exhausted transport SHALL claim recovery for the
goal id, revision, and settled turn before one compaction and resume. A `done` plan, an outstanding
decision without an authenticated outcome (any classification, including `granted` under `operational`
or a failed assumption write), a user Stop, a spent budget, or a recovery-disabled row SHALL veto the
resume and follow its own block, withholding, or marker; a pending ask covered by an authenticated
host assumption SHALL NOT veto it. When compaction is unavailable or the resume fails, the supervisor
SHALL enter the retry ladder of **Terminal hook and infrastructure stop suppression** instead of
blocking immediately, unless a veto applies. When the retry resume itself fails because the goal
service rejects the mutation, the supervisor SHALL release the claim and the retry reservation and
block with `continuity-stopped`, so a failed retry has a visible final state instead of waiting for a
settlement that cannot come. Every resume path SHALL honor the claim and the retry counter, and
exactly one resume MUST result per attempt.

#### Scenario: Final stop recovers

- **WHEN** a goal round ends on a `loop-guard:final` cause, compaction is available, and the resume succeeds
- **THEN** the supervisor resumes the goal once and records the attempt

#### Scenario: Infrastructure failure recovers

- **WHEN** a turn ends at the token limit, with an agent error, or with an exhausted transport
- **THEN** the supervisor attempts the compaction resume

#### Scenario: Compaction is unavailable retries

- **WHEN** compaction cannot run and no veto applies
- **THEN** the supervisor enters the retry ladder and does not re-arm the unchanged context

#### Scenario: Resume fails retries

- **WHEN** the compaction succeeds but the resume fails and no veto applies
- **THEN** the supervisor enters the retry ladder and records the reason

#### Scenario: Terminal evidence vetoes the resume

- **WHEN** the settled turn left a `done` plan, an outstanding decision without an authenticated
  outcome, or a user Stop
- **THEN** no recovery resume follows and the plan's own block, withholding, or marker applies

#### Scenario: Outstanding granted fixture vetoes every resume

- **WHEN** a terminal stop settles with a pending `granted` fixture under the `operational` policy or a
  failed assumption write
- **THEN** the recovery resume is vetoed and the pending withholding stays

#### Scenario: Retry resume failure blocks visibly

- **WHEN** the handler's retry resume fails because the goal service rejects the mutation
- **THEN** the supervisor releases the claim and reservation and blocks with `continuity-stopped` and the
  reason

#### Scenario: Authenticated assumption does not veto

- **WHEN** the settled turn left a pending ask covered by an authenticated host assumption
- **THEN** the recovery resume may proceed

#### Scenario: Recovery claim precedes compaction

- **WHEN** the supervisor starts compaction
- **THEN** the claim is already recorded and the watchdog and reconciliation resume nothing

#### Scenario: Interrupted claim blocks visibly

- **WHEN** a restart finds an open recovery claim whose compaction cannot be verified
- **THEN** the goal blocks with `continuity-stopped` and does not resume

#### Scenario: A reset still uses the guard follow-up

- **WHEN** `recovery.enabled` is false and the stop is a `loop-guard:reset`
- **THEN** the reset keeps its active goal and the guard's follow-up; only final/error causes block

#### Scenario: Budget exhaustion blocks

- **WHEN** the session budget or hard cap is spent
- **THEN** the existing cap rule blocks and no pass-through resume follows

#### Scenario: Recovery disabled blocks

- **WHEN** `recovery.enabled` is false and an agent-only stop occurs
- **THEN** the goal blocks with `continuity-stopped` and the watchdog skips it

#### Scenario: User stop wins

- **WHEN** the user stops or pauses during recovery
- **THEN** the marker wins and no resume follows

### Requirement: Duplicate decision ask guard

The plugin SHALL record the provisional decision when an agent-initiated turn question is dispatched,
keyed by the normalized question subject plus the current bottleneck id, before any outcome exists.
It SHALL deny a second ask for the same subject, including a new round, a notification-driven turn,
or a restart, and allow a different subject. A review-denied question records no assumption and names
the next action. A direct turn is not gated. An ask made before any goal exists is outside the guard
until the first adoption; the replay records that limit.

#### Scenario: Second ask after timeout is denied

- **WHEN** the first ask for decision `stand-mode-context` returned `pending` and no outcome is recorded
- **THEN** a second ask for that decision is denied

#### Scenario: New goal round is still gated

- **WHEN** the next goal round starts before a checkpoint and repeats the decision
- **THEN** the ask is denied

#### Scenario: Notification-driven turn is gated

- **WHEN** a subagent settlement or a loop-guard notice starts a turn that repeats the decision
- **THEN** the ask is denied

#### Scenario: Pre-goal ask is unguarded

- **WHEN** the question is asked before any goal was adopted
- **THEN** the guard records no reservation and the replay asserts this documented limit

#### Scenario: Restart keeps the pending decision

- **WHEN** the process restarts before the outcome is recorded
- **THEN** the pending decision survives and the duplicate is denied

#### Scenario: A different decision is allowed

- **WHEN** the current decision differs from the one already asked
- **THEN** the new question is allowed

#### Scenario: Review-denied question records no assumption

- **WHEN** the question review denies an operational question and no timed ask ran
- **THEN** the reservation is released, no assumption is recorded, and the denial names the next action

#### Scenario: Two call ids for one subject are denied

- **WHEN** the same normalized question is asked twice with different call ids
- **THEN** the second ask is denied

#### Scenario: Direct turn is not gated

- **WHEN** the turn has no checkpoint and no current decision
- **THEN** the guard does not deny the call

#### Scenario: A refused or failed ask releases the reservation

- **WHEN** the question review denies the call, or the timed ask is cancelled or fails before dispatch
- **THEN** the provisional reservation is released and a later legitimate ask is allowed

### Requirement: Assumption policy

The plugin SHALL support `assumptionPolicy: operational | reversible` with one eligibility rule used
by every consumer: `resource: workspace` is admissible under either policy, `resource: granted` only
under `reversible` with a covering grant, and `user-only` never. An invalid value MUST fail plugin
load; with `defaultOnPending: false` no assumption is recorded. The setup SHALL ship `reversible`; the
plugin default SHALL be `operational`.

#### Scenario: Workspace default under both policies

- **WHEN** the review records `operational` with `resource: workspace`, `reversible: true`, and a
  declared default
- **THEN** the pending result is assumption-eligible under both `operational` and `reversible`

#### Scenario: Granted default only under reversible

- **WHEN** the review records `operational` with `resource: granted` and a covering standing grant
- **THEN** the pending result is assumption-eligible under `reversible` and not under `operational`

#### Scenario: The policies differ observably

- **WHEN** the identical grant-backed question is asked under `operational` and under `reversible`
- **THEN** the first keeps the pending withholding and the second records the assumption

#### Scenario: Irreversible classes never take a default

- **WHEN** the default action is destructive, irreversible, a credential, a publication, a product
  decision, or a user-performed physical action
- **THEN** no assumption record is written under either policy

#### Scenario: Master switch is off

- **WHEN** `defaultOnPending` is false
- **THEN** no assumption is recorded and the contract renders the `timeout: -1` route

#### Scenario: Invalid policy fails load

- **WHEN** `assumptionPolicy` is unknown or mistyped
- **THEN** plugin load fails with a field diagnostic

### Requirement: Recommended-default assumption eligibility

When a goal-scoped, agent-initiated timed ask returns `pending`, the supervisor SHALL write one
assumption record when the question declares one `(Recommended)` default and the review's
`operational` classification, `resource` value, and the effective `assumptionPolicy` admit it. Only a
single-question call is eligible. It MUST NOT write a record for a `user-only` or no-default question,
an inadmissible `resource`, or with `defaultOnPending: false`.

#### Scenario: Multi-question ask is not partially assumed

- **WHEN** a call carries one reversible question and one user-only question
- **THEN** no assumption record is written and the batch stays pending

#### Scenario: Operational default is recorded

- **WHEN** a goal-scoped ask declares a `(Recommended)` operational default, returns `pending`, and the
  review recorded `operational` with `reversible: true` and an admissible `resource`
- **THEN** the supervisor writes the assumption record and releases the pending withholding

#### Scenario: Granted default is recorded under reversible

- **WHEN** the policy is `reversible`, the review recorded `operational` with `resource: granted`, and
  the ask returned `pending`
- **THEN** the supervisor writes the assumption record with the grant as its basis

#### Scenario: Inadmissible default is not recorded

- **WHEN** the question declares no reversible default, the review classified it user-only, the
  resource needs `reversible`, or the policy is disabled
- **THEN** no record is written and the pending withholding stays

#### Scenario: A second ask reuses the outcome

- **WHEN** the same decision is asked again after an assumption was recorded
- **THEN** the guard denies it and the recorded option is the outcome

#### Scenario: Disabled policy records nothing

- **WHEN** `defaultOnPending` is false
- **THEN** no assumption record is written for the pending ask

### Requirement: Assumption record contents

The record SHALL be atomic, bounded, redacted, and untracked under
`.dsh/goal-continuity/<session>/assumptions/<askCallId>.json`, and SHALL carry the ask call id,
decision id, question digest, bounded option labels, assumed option, policy basis, review
classification and digest, goal id and revision, and time. A failed write MUST leave the pending
withholding, and the assumption MUST NOT be presented as a human answer.

#### Scenario: Record names its basis

- **WHEN** an assumption is recorded
- **THEN** the record names the ask call, the assumed option, the policy basis, the classification, the
  goal revision, and the time, and stores no unbounded question text

#### Scenario: Failed record write withholds

- **WHEN** the assumption record cannot be written
- **THEN** the pending withholding stays and the dependent work is withheld

#### Scenario: Visible and reversible

- **WHEN** an assumption is recorded
- **THEN** one status line and one notice name the question, the assumed option, and that the question
  stays answerable, and no user answer is fabricated

### Requirement: Assumption trust

Only an assumption the supervisor authenticated in this process MAY release dependent work; the
record file alone MUST NOT. The trust SHALL be keyed by the goal id and a decision digest covering
the ask, question, declared default, and the complete classification including `resource`. A
model-supplied `assumed` entry SHALL require the same trust; a human `answered` entry is admissible
on its own. A forged or modified record MUST be rejected.

#### Scenario: Forged record does not release work

- **WHEN** a file claims to cover a pending ask but no matching authenticated assumption exists in this
  process
- **THEN** the pending withholding stays and no dependent work starts

#### Scenario: Resource-only change does not authorize

- **WHEN** a persisted review record changes only its `resource` from `granted` to `workspace`
- **THEN** the trust digest no longer matches and no assumption is authorized

#### Scenario: Model restatement after a failed write withholds

- **WHEN** the host assumption write failed and the model supplies an `assumed` decision with the
  matching default
- **THEN** the entry is rejected and the dependent work stays withheld

#### Scenario: Human answer is admissible alone

- **WHEN** the user answers the pending ask and the checkpoint records the `answered` decision
- **THEN** it is accepted without a host assumption

### Requirement: Assumption trust across resume and restart

The trust SHALL survive an ordinary resume or round increment and SHALL be invalidated by a goal
edit, pause, clear, completion, or objective-changing direct message. After a restart the gate SHALL
re-review the restored ask once, charge the per-goal bound, and restore trust only on success; the
cached file alone MUST NOT. A failed or unavailable review keeps the withholding.

#### Scenario: Ordinary resume preserves trust

- **WHEN** an assumption is recorded on a disarmed goal and a normal resume advances the revision
- **THEN** the final checkpoint merges the assumption without a new question

#### Scenario: Material change invalidates trust

- **WHEN** the goal is edited, paused, cleared, completed, or a direct message changes the objective
- **THEN** the assumption no longer releases dependent work

#### Scenario: Restart re-establishes trust

- **WHEN** the process restarts after an assumption write and before the first checkpoint merge
- **THEN** the gate runs one fresh review for the restored ask, charges the bound, and does not
  redispatch the question

#### Scenario: Restart review unavailable withholds

- **WHEN** the restart re-review is unavailable or denies
- **THEN** the pending withholding stays and the dependent work waits

### Requirement: Armed restart hold

When the restart finds an armed goal with an unresolved goal-scoped ask, with or without a durable
assumption, the supervisor SHALL disarm it before writing the pending-decision withholding, keep it
disarmed during the fresh review, and re-arm it only after that review succeeds and the ordinary
continuation checks permit. The armed-restart branch MUST check the session's pending ask before
returning. Writing the withholding alone MUST NOT be relied on to stop an armed driver.

#### Scenario: Armed restart is held

- **WHEN** the process restarts with an armed goal and a pending ask, with or without a durable
  assumption
- **THEN** the supervisor disarms the goal, writes the withholding, and re-arms it only after the fresh
  review succeeds

#### Scenario: Armed restart without an assumption file is held

- **WHEN** the process stops after the session records `pending` but before the assumption write, and
  the restart finds the armed goal
- **THEN** the supervisor checks the pending ask, disarms the goal, and writes the withholding even
  though no assumption file exists

### Requirement: Direct-user restart ask

A restored pending ask whose original turn was opened by a direct user message SHALL stay withheld:
no fresh review is charged and no assumption is created. The restart hold still disarms the goal
until the user answers.

#### Scenario: Direct-user ask consumes no review

- **WHEN** the direct-user ask is restored with an active goal
- **THEN** the restart hold applies, the review budget is unchanged, and no assumption is written

#### Scenario: Failed armed-restart review stays disarmed

- **WHEN** the fresh review is unavailable or denies after an armed restart
- **THEN** the goal stays disarmed and the withholding stays

### Requirement: Assumption merge into the checkpoint

The `work_checkpoint` tool SHALL merge a host assumption for a pending ask into `decisions` as an
`assumed` entry when the model supplied none, after the same check. A model-supplied `assumed` entry
SHALL require the same trusted host assumption; a human `answered` entry is accepted alone. The
supervisor and the close gate SHALL read the authenticated decisions persisted by the successful
checkpoint record, not only the call arguments.

#### Scenario: Model-supplied assumed needs host trust

- **WHEN** the model supplies an `assumed` entry and no matching trusted host assumption exists
- **THEN** the entry is rejected and the dependent work stays withheld

#### Scenario: Contradictory answer changes the next route

- **WHEN** the user selects another option after the default was assumed and the fixture already restored
- **THEN** the next round applies the selected route as a new action, not a repeat, and the checkpoint
  records both the answered decision and the correction

#### Scenario: Host assumption is merged

- **WHEN** a checkpoint names a `user_decision` bottleneck whose pending ask has an authenticated host
  assumption and the model supplied no decision for it
- **THEN** the record stores the assumption as an `assumed` decision and the digest covers it

#### Scenario: Model entry wins

- **WHEN** the model supplies an authenticated `assumed` or `answered` decision for the same ask
- **THEN** the tool keeps the model's entry and the host record does not override it

#### Scenario: Persisted decision is read without a model entry

- **WHEN** the host persists a merged `assumed` or `answered` decision and the model supplied none
- **THEN** the supervisor and the close gate read the persisted decision and do not withhold

#### Scenario: Late answer supersedes

- **WHEN** the user answers a pending ask after its default was assumed
- **THEN** the next checkpoint records the actual answer form, the assumption is marked superseded, and
  it never appears as a human answer

#### Scenario: Contradictory answer reverses the reversible part

- **WHEN** the late answer selects another option
- **THEN** the next round reverses the reversible part and records the answered decision

#### Scenario: Inadmissible ask is not merged

- **WHEN** the pending ask has no reversible default, an inadmissible resource, or no authenticated host
  assumption
- **THEN** the checkpoint carries no merged decision and the pending withholding stays

### Requirement: Assumption grant revalidation

Before confirming a `resource: granted` assumption, the supervisor SHALL re-read the standing grant(s)
and confirm the same dated grant still covers the action. A grant withdrawn or changed during the
timed wait keeps the withholding, even when the review digest still matches.

#### Scenario: Grant withdrawn during the wait

- **WHEN** the owner withdraws the grant after the review and before the ask returns `pending`
- **THEN** no assumption is confirmed and the pending withholding stays

#### Scenario: Grant scope changed during the wait

- **WHEN** the grant no longer names the resource or action at confirmation time
- **THEN** no assumption is confirmed and a fresh review is required

#### Scenario: Unchanged grant confirms

- **WHEN** the same dated grant still covers the action at confirmation time
- **THEN** the assumption is confirmed

### Requirement: Assumption epoch binding

The ask and its question review SHALL be bound to the goal epoch (goal id, objective digest, and a
material-change counter that advances on every objective edit, including a revert). Before confirming
a default, the supervisor SHALL compare the current epoch; any advance keeps the withholding and
requires a fresh review. An ordinary resume, round increment, or round-cap extension does not change
the epoch.

#### Scenario: Objective edit during the wait withholds

- **WHEN** the goal objective is edited after the review and before the ask returns `pending`
- **THEN** no assumption is confirmed and a fresh review is required

#### Scenario: Edit and revert during the wait withholds

- **WHEN** the objective changes from A to B and back to A before the ask returns `pending`
- **THEN** the advanced material counter keeps the withholding and a fresh review is required

#### Scenario: Ordinary resume during the wait confirms

- **WHEN** the goal is resumed or its round cap is extended during the wait without an objective change
- **THEN** the epoch still matches and the assumption is confirmed

### Requirement: Checkpoint goal epoch

A checkpoint containing an assumed decision SHALL carry the goal epoch (goal id, objective digest,
and the material-change counter). Any objective edit after the write, including a revert, SHALL make
the decision stale and the close MUST refuse until an amended checkpoint; an ordinary resume, round
increment, or round-cap extension preserves the epoch. The workflows verifier SHALL receive the
current epoch through `checkpointOptions`.

#### Scenario: Goal edit after the merge refuses the close

- **WHEN** a checkpoint with an assumed decision is written and the objective is edited before the close
- **THEN** the close refuses the stale decision and requires an amended checkpoint

#### Scenario: Edit and revert before close refuses

- **WHEN** the objective changes from A to B and back to A before the close
- **THEN** the advanced material counter makes the checkpoint stale and the close requires an amended
  checkpoint

#### Scenario: Ordinary resume preserves the epoch

- **WHEN** the goal is resumed, its round count increments, or its round cap is extended
- **THEN** the checkpoint's epoch still matches and the decision authorizes the close

#### Scenario: Amended checkpoint passes

- **WHEN** a new checkpoint is written after the objective edit
- **THEN** it carries the new epoch and its decision can authorize the close

#### Scenario: Goal-less adoption needs no epoch

- **WHEN** a continue checkpoint is written before any goal exists to enable adoption
- **THEN** it carries no epoch and is still a successful adoption checkpoint

#### Scenario: Assumed decision without an epoch is rejected

- **WHEN** a checkpoint carries an assumed decision but no goal epoch
- **THEN** the tool rejects it at write time

### Requirement: Eligible goal adoption

The supervisor SHALL create a goal for a root agent that has none only when the turn is eligible: no
user abort, no `done` checkpoint, no withholding, no user-stop marker (including one left by a
cleared goal), and either a `continue` checkpoint or at least `autoGoalMinToolCalls` calls **and**
writes under two path groups. A worker start alone MUST NOT qualify. A completed one-line fix, an
aborted turn, or a `done` checkpoint MUST NOT create a goal.

#### Scenario: Continue checkpoint adopts a goal

- **WHEN** a root turn records a successful `continue` checkpoint and no goal is current
- **THEN** the supervisor creates a goal with the latest direct user message as the objective

#### Scenario: Substantial turn adopts a goal

- **WHEN** an eligible root turn closes with no goal, at least the threshold, writes under two path groups, and a `continue` checkpoint or an open todo
- **THEN** the supervisor creates a goal and the driver may start the next round

#### Scenario: Fresh session initializes known-clear

- **WHEN** a fresh agent is created in-process with no state directory
- **THEN** the host initializes the known-clear record so the first adoption is eligible

#### Scenario: Restored missing state withholds

- **WHEN** a restored agent has no readable marker, withholding, or known-clear record
- **THEN** no adoption or restart resume follows

#### Scenario: Completed two-group turn creates none

- **WHEN** a completed turn wrote two path groups but recorded no `continue` checkpoint and no open todo
- **THEN** no goal is created

#### Scenario: Read-only investigation creates none

- **WHEN** a completed turn made the threshold calls and a worker start but wrote nothing under two path groups
- **THEN** no goal is created

#### Scenario: Cleared goal does not re-adopt

- **WHEN** the user clears the current goal during a turn and a later `continue` checkpoint arrives
- **THEN** the user-stop marker blocks adoption and no new goal is created

#### Scenario: Completed one-line fix creates none

- **WHEN** a one-line fix closes with one written path and no worker start
- **THEN** no goal is created

#### Scenario: User stop creates none

- **WHEN** the user aborts a goal-less turn after a write
- **THEN** no goal is created and no stop marker is required

#### Scenario: Objective is not a slash command

- **WHEN** the latest direct user message is a slash command
- **THEN** the objective is the command's task text or the checkpoint's next action

### Requirement: Idle goal watchdog

The supervisor SHALL run a timer every `watchdogSeconds` over each supervised root agent. It SHALL
resume only a known-clear goal that is active and disarmed, with an idle agent, no suppression,
marker, withholding, or recovery claim, and a last round older than the grace period. The watchdog
MUST NOT start a turn, call the model, or resurrect a paused, blocked, or withheld goal.

#### Scenario: Idle goal is re-armed

- **WHEN** an active disarmed goal has an idle agent, no suppression, marker, or withholding past the grace period
- **THEN** the watchdog resumes the goal and the driver admits the next round

#### Scenario: Suppression is respected

- **WHEN** a continuation suppression is in force
- **THEN** the watchdog resumes nothing and records no notice

#### Scenario: Withholding is respected

- **WHEN** the last stop was done, an unresolved decision, a pending decision, no-effect, a spent budget, or a fault
- **THEN** the watchdog resumes nothing

#### Scenario: Paused or blocked goal is untouched

- **WHEN** the goal phase is `paused`, `blocked`, or `complete`
- **THEN** the watchdog changes nothing

#### Scenario: A running turn is not disturbed

- **WHEN** the root agent is running a turn
- **THEN** the watchdog resumes nothing

#### Scenario: Restart is covered by the restart policy

- **WHEN** the process starts with an active disarmed goal
- **THEN** the restart policy, not the idle timer, decides the rearm

#### Scenario: A recovery claim blocks the watchdog

- **WHEN** a recovery claim is open for the goal revision and settled turn
- **THEN** the watchdog resumes nothing until the claim settles or is released

### Requirement: Durable user-stop marker and withholding

A user Stop, pause, or clear of a current goal SHALL write a local marker with the goal id, revision,
and last sequence; a goal-less Stop writes nothing. A done plan, unresolved or pending decision,
no-effect stop, spent budget, or fault SHALL write a local withholding. The marker is cleared only by
a later direct user message; a stale checkpoint completion MUST NOT clear it. Missing state and
consumed resumes follow the scenarios.

#### Scenario: Stop survives a restart

- **WHEN** the user stops a goal and the process restarts before a later direct message
- **THEN** the goal is not re-armed

#### Scenario: A late checkpoint does not clear the Stop

- **WHEN** a checkpoint completion lands after the user Stop but before a later direct message
- **THEN** the marker stays and the goal is not re-armed

#### Scenario: Withholding survives a restart

- **WHEN** a done or unresolved decision wrote the withholding and the process restarts
- **THEN** the goal is not re-armed

#### Scenario: Missing state withholds

- **WHEN** a session starts with no marker and no withholding record, including a pre-upgrade stopped session
- **THEN** the restart withholds instead of resuming

#### Scenario: A later message clears the marker

- **WHEN** a direct user message arrives after the marker
- **THEN** the marker is cleared and the ordinary continuation rules apply

#### Scenario: A resumable checkpoint clears the withholding

- **WHEN** a new checkpoint has a resumable plan and the withholding is `no-effect` or `fault`
- **THEN** the withholding is cleared and the ordinary rules apply

#### Scenario: A checkpoint does not clear done or a pending decision

- **WHEN** a resumable checkpoint arrives while the withholding is `done` or `pending-decision`
- **THEN** the withholding stays and only its own release event clears it

#### Scenario: Non-goal opt-in writes no marker

- **WHEN** `resumeAfterUserStop` is `non-goal` and the user stops a non-goal turn
- **THEN** no durable marker is written and the accepted opt-in evidence may resume the goal

#### Scenario: A failed marker write withholds

- **WHEN** the Stop marker cannot be written over a known-clear record
- **THEN** the clear record is invalidated or a fault is written and restart withholds

#### Scenario: Restart false keeps the watchdog out

- **WHEN** `resumeAfterRestart` is false and the restored goal stays disarmed
- **THEN** later watchdog ticks do not resume it until a qualifying user event

#### Scenario: Consumed resumes survive a restart

- **WHEN** the process restarts after one recovery resume was spent
- **THEN** the restored goal has exactly one fewer resume and does not refill the budget

#### Scenario: A budget increase releases only the budget

- **WHEN** the user raises the resume budget while a `pending-decision` or `done` withholding is current
- **THEN** only the budget withholding is released and the decision or done wait stays

#### Scenario: A status inquiry preserves the withholding

- **WHEN** a direct message asks why an unresolved decision is still open without answering, withdrawing, or superseding it
- **THEN** the withholding stays and the watchdog resumes nothing

#### Scenario: An explicit resolution releases only that decision

- **WHEN** a direct message answers or supersedes the identified decision
- **THEN** that withholding is released and unrelated pending decisions stay

#### Scenario: A healthy goal has known-clear state

- **WHEN** a goal is created or adopted and has never stopped
- **THEN** the host writes a versioned known-clear record so a pre-upgrade unknown session is distinguishable

#### Scenario: A crash mid-charge does not refund

- **WHEN** the process exits after the durable reservation but before the goal mutation or counter write
- **THEN** restart neither refunds nor double-charges the resume or extension

#### Scenario: Paused goal is never auto-resumed

- **WHEN** the goal phase is `paused`
- **THEN** the watchdog resumes nothing

### Requirement: Autonomy status record

Every adoption, resume, recovery step, assumption, pending decision, and stop SHALL append one
bounded line to the session's local status record and deliver one non-waking notice naming the cause
and the next action. The record MUST NOT be tracked and MUST NOT replace the goal phase or the block
review. The effective `defaultOnPending` SHALL be exposed as a system-prompt variable.

#### Scenario: Stop is visible

- **WHEN** automatic continuation stops
- **THEN** the status record names the cause and the next action

#### Scenario: Adoption is visible

- **WHEN** the supervisor adopts a goal
- **THEN** the status record names the objective and the trigger

#### Scenario: Assumption is visible

- **WHEN** a pending question takes its declared default
- **THEN** the status record names the decision id, the assumed option, and the ask call

#### Scenario: Pending decision is visible

- **WHEN** a pending ask has no recorded outcome
- **THEN** the status record names the pending decision and the withheld work

#### Scenario: No tracked file

- **WHEN** the status record is written
- **THEN** it is under the local state directory and is not a tracked file
