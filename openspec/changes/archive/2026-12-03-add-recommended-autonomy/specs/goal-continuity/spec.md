# Spec Delta

## MODIFIED Requirements

### Requirement: Terminal hook and infrastructure stop suppression

The supervisor MUST NOT block an active goal for an agent-only cause when recovery is enabled. A
`loop-guard:final:`, unrecognized hook cause, `max-tokens` end, or agent error SHALL enter the
compaction recovery. When compaction is unavailable or the resume fails, the supervisor SHALL retry
with a changed-route directive up to `recovery.maxContinuityStops` (0-10, default 3; 0 blocks as
today) unless an outstanding decision without an authenticated outcome (any classification), a `done`
plan, a user Stop, a spent session budget, or the hard round cap applies; those keep their own block,
withholding, or marker. When the retry resume itself fails, the supervisor SHALL release the claim and
the reservation and block with `continuity-stopped` and the reason. An ordinary compaction error or
empty safe range enters the ladder; a busy compactor keeps the claim and waits. Agent disposal
preserves the interrupted claim without a resume or increment. A user cancellation is a user Stop: it
retains the Stop marker, releases the claim, and skips the resume and increment. An unverifiable open
claim keeps its own block. A terminal round already in the retry ladder SHALL be governed by the
retry count; the two-round no-effect rule applies to rounds outside the ladder and MUST NOT veto the
next retry. The retry count SHALL
be keyed by goal id and persist across resumes and goal revisions, with the revision and settled turn
used only to deduplicate one attempt; an effective round resets it. The terminal-stop handler SHALL
own the retry and resume once after the turn settles, and the watchdog SHALL be a fallback, so exactly
one resume results when the watchdog is disabled too. At the bound the supervisor SHALL steer one
wall-question requirement; if the steered turn settles without a dispatched ask, it SHALL block with
`continuity-stopped` naming the failed steer and MUST NOT reissue it. A terminal stop that recurs
after a dispatched wall question without progress SHALL block, naming the options and the
recommendation. A dispatched wall question that returns `pending` SHALL continue on the confirmed
assumption, and the next round takes the recommended route. A `loop-guard:reset` is owned by loop-guard's automatic follow-up and MUST NOT enter
the ladder or be resumed by the supervisor. A user pause or Stop keeps its own policy and marker. When
`recovery.enabled` is false, an agent-only stop SHALL block with `continuity-stopped`.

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


### Requirement: Evidence stops automatic continuation

A fresh plan that declares `outcome: done` MUST stop and write a done withholding. A plan that names
a `user_decision` bottleneck MUST stop when no authenticated answer or eligible assumption exists; an
`answered` decision or a host-recorded `assumed` decision for that bottleneck MUST continue. A timed
ask that returned `pending` and is covered by an authenticated host assumption MUST NOT write a
pending-decision withholding and MUST NOT stop the next goal round; a pending ask with no assumption
MUST write the withholding and start no next goal round, while the current turn continues independent
work and its checkpoint marks the dependent lane `blocked` with the blocking id. That turn closes as a
withheld close: the close is refused while the checkpoint names the unresolved `user_decision`, and
after the gate's bounded refusals it ends with the visible UNCHECKED notice; the independent work is
preserved. The supervisor SHALL
read the authenticated decisions persisted by the successful checkpoint record, not only the model's
call arguments, when deciding coverage and releasing a withholding. A user-aborted goal round and a
terminal end reason keep their own record. The phase MUST NOT change.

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

#### Scenario: Resumable plan stops nothing

- **WHEN** the latest fresh plan declares `outcome: continue` with a worker-start or lead-action bottleneck
- **THEN** the plan stops nothing, an armed goal keeps running, and a disarmed goal is resumed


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
`watchdogGraceSeconds: 60`, `defaultOnPending: true`, `assumptionPolicy: reversible` in the setup
bundle, `recovery.enabled: true`, `recovery.maxContinuityStops: 3`, `blockReview.enabled: true`,
`blockReview.reviewQuestions: true`, `checkpoint.enabled: true`, and `checkpoint.periodic: true`; the
plugin's standalone `assumptionPolicy` default SHALL be `operational`, and a profile MAY override
either value. A legacy `speedReview` object MUST be accepted and ignored with a warning.

#### Scenario: Default composition

- **WHEN** a default profile mounts the row
- **THEN** recoverable in-session stops are translated, an idle goal is re-armed, an unattended
  restart resumes, a user Stop suppresses continuation, a proposed block is reviewed, an
  agent-initiated question is reviewed, a substantial pause is checkpointed, a mid-turn request is
  steered at the configured interval, and the gate selects the `goal-reviewer` preset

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


### Requirement: Question review gate

The plugin SHALL review a root agent's `ask_user_question` call through the pre-execute gate when the
current goal is active, the open turn was not opened by a direct user message, and
`blockReview.reviewQuestions` is true. It SHALL allow and record an operational question that declares
a reversible default, allow a user-only answer, and deny a question whose only route is one the agent
can take itself with no default. It MUST NOT review a direct-human turn, a subagent call, or a call
with no active goal, and MUST NOT change the goal.

#### Scenario: Non-user route

- **WHEN** an agent-initiated question offers to narrow the scope, accept a partial result, defer work, or
  avoid difficulty with no reversible default while the agent can continue the objective itself
- **THEN** the gate denies the call with one concrete next action and the goal stays active

#### Scenario: Recommended option is not evidence

- **WHEN** the question marks one option `(Recommended)` that is a route the agent can take itself and
  declares no reversible operational default
- **THEN** the denial names that option as the next action and the question does not reach the user

#### Scenario: Operational default is allowed

- **WHEN** an agent-initiated question declares a reversible operational default and offers it as the
  recommended option
- **THEN** the gate allows the call, records the operational classification and default, and the timed
  pending result is eligible for an authenticated assumption when the policy admits its `resource`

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


## ADDED Requirements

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

