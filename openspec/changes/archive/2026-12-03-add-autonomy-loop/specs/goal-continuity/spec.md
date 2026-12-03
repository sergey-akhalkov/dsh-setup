# Spec Delta

## ADDED Requirements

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

## MODIFIED Requirements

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
