# Spec Delta

## MODIFIED Requirements

### Requirement: Owned checkpoint gate

When `retro` is `own`, the workflow SHALL request `work_checkpoint` at a substantial turn close, SHALL
verify the lane plan, the bottleneck remedy, and the age rule, and SHALL refuse the close until the
evidence is present. For a `user_decision` bottleneck the workflow SHALL accept an `answered`
decision or an `assumed` decision that the checkpoint tool authenticated at write time against the
session's ask and declared default, with `reversible: true` and `defaultOnPending` enabled; a pending
ask without an outcome MUST NOT satisfy the remedy. The age rule SHALL escape only on an answer or an
authenticated assumption, never on a pending question. The `work_checkpoint` tool and record MUST
remain available, and the legacy checkpoint automation MUST be off.

#### Scenario: Checkpoint is requested

- **WHEN** a substantial turn stops with `retro` in `own` mode
- **THEN** the workflow steers the checkpoint request and the turn does not close without a fresh record

#### Scenario: Remedy is verified

- **WHEN** a checkpoint names a bottleneck remedy
- **THEN** the workflow verifies the remedy evidence before the close

#### Scenario: Assumed decision is verified

- **WHEN** a checkpoint carries an `assumed` decision the tool authenticated with its ask call and declared default
- **THEN** the workflow passes the remedy and does not request a second question

#### Scenario: Answered decision is verified

- **WHEN** a checkpoint carries an `answered` decision with the actual answer form
- **THEN** the workflow accepts it and the age rule sees the outcome

#### Scenario: Pending answer does not pass

- **WHEN** a checkpoint names `user_decision` and a pending ask has no recorded outcome
- **THEN** the workflow refuses the close and names the missing outcome

#### Scenario: Pending ask as the last tool withholds

- **WHEN** the timed ask is the final tool result and no outcome checkpoint exists
- **THEN** the supervisor writes the pending-decision withholding and the turn closes as a withheld close; the workflow verifier is not required to steer a second question

#### Scenario: Stale record does not authorize

- **WHEN** the record file is an older revision that a failed overwrite left behind, or the file changed after write-time validation
- **THEN** the verifier reads the latest host-observed checkpoint call and its digest and does not accept the obsolete decision

#### Scenario: Aged bottleneck

- **WHEN** the same bottleneck survives the configured age
- **THEN** the workflow refuses the close until the owner, the blocking lane, or the user decision changes

#### Scenario: Tool remains

- **WHEN** the checkpoint automation is off
- **THEN** the `work_checkpoint` tool still writes its record and the workflow reads it as evidence

#### Scenario: Final pending ask with a trusted assumption is not withheld

- **WHEN** the timed ask is the final tool result and the supervisor holds a trusted assumption
- **THEN** the supervisor writes no pending-decision withholding and no retro run is created for that
  turn

#### Scenario: Final pending ask without an assumption withholds

- **WHEN** the timed ask is the final tool result and no outcome or trusted host assumption exists
- **THEN** the supervisor writes the pending-decision withholding and the turn closes as a withheld close

#### Scenario: Goal-less adoption checkpoint passes

- **WHEN** a continue checkpoint is written before any goal exists to enable adoption
- **THEN** it carries no assumed decision and no epoch, and the close verifies it normally

#### Scenario: Stale goal epoch refuses the close

- **WHEN** the checkpoint's recorded goal epoch no longer matches after a material goal change
- **THEN** the assumed decision does not pass and the close requires an amended checkpoint

#### Scenario: Merged assumption is verified at the next close

- **WHEN** the next applicable checkpoint carries the host-merged `assumed` decision
- **THEN** the workflow accepts the persisted write-time digest and passes the remedy

#### Scenario: Independent work does not satisfy the remedy

- **WHEN** the checkpoint names `user_decision`, records independent work, and has no answer or
  authenticated assumption
- **THEN** the close is refused and ends with the visible UNCHECKED notice; no next goal round starts

### Requirement: Retro applicability

The `retro` trigger SHALL apply the workflow row's `checkpointApplicability` (`minToolCalls` default 4,
`requireWrite` default true) before creating a run; the operator MUST mirror the goal-continuity row.
A turn below `minToolCalls`, ending in a **pending** `ask_user_question`, or, when `requireWrite` is
set, with no writes or workers SHALL record `not-applicable` and create no run. A turn that is
otherwise substantial and whose final ask returned an **answer** is applicable: the answer still
needs its amended checkpoint, and the run refuses the close until it exists. A below-threshold turn,
or a turn with neither a successful write nor a worker start when `requireWrite` is true, with a final
answer creates no run and leaves the supervisor's withholding in charge. A retro run that later
evaluates non-applicable SHALL be completed and pruned.

#### Scenario: Short turn creates no retro run

- **WHEN** a turn stops below the configured `minToolCalls`, even with a final answer
- **THEN** the evaluation records `not-applicable` and no retro run is created

#### Scenario: Question-ending turn creates no retro run

- **WHEN** a turn's last tool is `ask_user_question` and it returned `pending`
- **THEN** no retro run is created

#### Scenario: Final answered ask is applicable

- **WHEN** a substantial turn's final ask returned an answer and no amended checkpoint records it
- **THEN** the retro run is created and refuses the close until the amendment

#### Scenario: Read-only turn creates no retro run

- **WHEN** `requireWrite` is set and the turn has no writes or workers, even with a final answer
- **THEN** no retro run is created

#### Scenario: Writes optional read-only final answer is applicable

- **WHEN** `requireWrite` is false, the turn meets the threshold, and the final ask returned an answer without an amended checkpoint
- **THEN** the retro run is created and refuses the close until the amendment

#### Scenario: Mirrored config applies

- **WHEN** the workflow row sets `checkpointApplicability.minToolCalls` to a value different from goal-continuity's default
- **THEN** retro applicability uses the workflow row's value and the docs state that the goal-continuity row must mirror it

#### Scenario: Repeated non-applicable turns consume no capacity

- **WHEN** repeated short, read-only, or pending-question-ending turns stop
- **THEN** no blocked retro runs accumulate and no run-capacity slot is consumed

#### Scenario: Non-applicable run is terminal

- **WHEN** an existing retro run later evaluates as non-applicable
- **THEN** it is marked `completed` with reason `not-applicable` and is prunable
