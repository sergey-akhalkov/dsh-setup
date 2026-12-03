# Spec Delta

## MODIFIED Requirements

### Requirement: Substantial-pause trigger

The plugin SHALL require one work checkpoint when a root agent's turn closes after at least
`minToolCalls` tool calls (default 4) and, when `requireWrite` is true (the default), at least one
successful `edit`/`write` or worker start. It MUST NOT trigger for a subagent turn, an aborted turn,
a turn whose last tool call is a **pending** `ask_user_question`, or a turn whose latest checkpoint is
younger than `stepInterval` steps. A final **answered** ask SHALL trigger when the turn is otherwise
substantial, because the answer still needs its amended checkpoint. A turn MUST trigger at most one
checkpoint per `stepInterval`, except that an answered ask newer than the latest checkpoint requires
one amendment checkpoint even within `stepInterval`.

#### Scenario: Working turn

- **WHEN** a root agent's turn closes with four tool calls and one successful write
- **THEN** the plugin requires one checkpoint

#### Scenario: Read-only turn

- **WHEN** a turn closes with four read-only calls and no write or worker start
- **THEN** no checkpoint is required

#### Scenario: Read-only turn when writes are not required

- **WHEN** `requireWrite` is false and a turn closes with four read-only calls
- **THEN** one checkpoint is required

#### Scenario: Trivial turn

- **WHEN** a turn closes with two tool calls and one successful write
- **THEN** no checkpoint is required

#### Scenario: Awaiting user answer

- **WHEN** the last tool call of the turn is `ask_user_question` and it returned `pending`
- **THEN** no checkpoint is required

#### Scenario: Final answered ask triggers

- **WHEN** the turn is otherwise substantial, the last tool call returned an answer newer than the latest checkpoint, and no amended checkpoint recorded it
- **THEN** one amendment checkpoint is required before the close, even within `stepInterval`

#### Scenario: Subagent turn

- **WHEN** a subagent turn closes after substantial work
- **THEN** no checkpoint is required

#### Scenario: Aborted turn

- **WHEN** a turn is aborted before its close
- **THEN** no checkpoint is required

#### Scenario: One checkpoint per turn

- **WHEN** a turn already contains a checkpoint younger than `stepInterval` steps
- **THEN** no further checkpoint is required for that turn

#### Scenario: Stale checkpoint

- **WHEN** the latest checkpoint in the turn is `stepInterval` or more steps old and the turn closes
- **THEN** one new checkpoint is required

### Requirement: Checkpoint tool and record

The plugin SHALL register a `work_checkpoint` tool that accepts the outcome `done` or `continue`,
verified facts, the lane plan, the bottleneck and its remedy, the next action, and an optional
`decisions` array. Each decision SHALL carry a non-empty id, the dispatched `askCallId`, and a `kind`
of `answered` or `assumed`; `answered` SHALL carry the actual answer form (the selected option, the
custom text, or the multi-selection), and `assumed` SHALL carry the declared default option and
`reversible: true`. A duplicate id, an empty id, a missing `askCallId`, an empty answer, a missing
declared default, or `reversible: false` on an `assumed` decision MUST be rejected. The tool SHALL authenticate every decision at write time against the session's events: an
`answered` decision must match the actual result or late reply for its `askCallId`, and an `assumed`
decision must match a still-pending timed ask, the declared default option, and the question review's
recorded classification that the choice is operational. The operational classification, declared
default, and reversibility checks apply only to `assumed`; an authenticated human answer to a
user-only question is accepted. The tool SHALL return a write-time digest of the persisted record; the
verifier binds the latest host-observed call id and that digest. A decision that is missing,
unrelated, contradicted by the actual reply, or offered a different option MUST be rejected. A successful call SHALL write one atomic, bounded, redacted local record under
`.dsh/work-checkpoints/<session>/<turn>.json`, return a short summary, and be reused for the same
turn; a later call in the same turn replaces the record. The record MUST NOT be tracked.

#### Scenario: Continue with a lane plan and remedy

- **WHEN** the outcome is `continue` and the call carries a valid lane plan, a bottleneck with a
  remedy, and a next action
- **THEN** the call succeeds and the record is written

#### Scenario: Assumed default is recorded

- **WHEN** a `continue` call carries an `assumed` decision for `stand-mode-context` with its askCallId,
  the declared default, and `reversible: true`
- **THEN** the tool authenticates the ask at write time and the record stores the assumption

#### Scenario: Other offered option is rejected

- **WHEN** an `assumed` decision names an option the ask offered but not as its declared default
- **THEN** the call is rejected with a field diagnostic

#### Scenario: Answered decision is recorded

- **WHEN** a `continue` call carries an `answered` decision with the selected option, custom text, or multi-selection and its askCallId
- **THEN** the tool authenticates it against the actual result or late reply and the record stores the actual answer form

#### Scenario: Contradicted answer is rejected

- **WHEN** an `answered` decision claims a selection the call's actual result or late reply does not contain
- **THEN** the call is rejected with a field diagnostic

#### Scenario: Invalid decision is rejected

- **WHEN** a decision has an empty id, a duplicate id, a missing askCallId, an empty answer, no declared default, or `reversible: false` on an `assumed` decision
- **THEN** the call is rejected with a field diagnostic

#### Scenario: Missing lane plan

- **WHEN** the outcome is `continue` and `lanes` is empty or absent
- **THEN** the call is rejected with a field diagnostic

#### Scenario: Missing bottleneck

- **WHEN** the outcome is `continue` and the bottleneck or its action is empty or absent
- **THEN** the call is rejected with a field diagnostic

#### Scenario: Continue with a serial reason

- **WHEN** a `continue` call carries `parallel: false`, a serial reason, and no lane plan
- **THEN** the call is rejected with a field diagnostic naming the removed fields and the missing
  lane plan

#### Scenario: Missing serial reason

- **WHEN** a `continue` call omits both the lane plan and a serial reason
- **THEN** the call is rejected with a field diagnostic naming `lanes` as required

#### Scenario: Parallel declaration

- **WHEN** a `continue` call carries `parallel: true` and a bottleneck but no lane plan
- **THEN** the call is rejected with a field diagnostic naming `parallel` as removed

#### Scenario: Done without a plan

- **WHEN** the outcome is `done` and the call omits `lanes` and the bottleneck
- **THEN** the call succeeds and the record states completion

#### Scenario: Invalid field

- **WHEN** the call carries an unknown field, an unknown outcome, or a missing next action
- **THEN** the call is rejected with a field diagnostic

#### Scenario: Record is local

- **WHEN** the record is written
- **THEN** it is under `.dsh/work-checkpoints/`, bounded, redacted, and not a tracked file

#### Scenario: Record reuse

- **WHEN** the same turn calls `work_checkpoint` more than once
- **THEN** the latest call replaces the record and no duplicate record is created

#### Scenario: Latest decision wins

- **WHEN** the turn closes after more than one checkpoint
- **THEN** the close gate reads the latest decision

#### Scenario: Summary returned

- **WHEN** the call succeeds
- **THEN** the result contains the record path and a bounded summary of the decision

#### Scenario: Host assumption is merged

- **WHEN** the model supplies no `assumed` decision for a pending ask whose host assumption record
  exists and the bottleneck names that decision
- **THEN** the record stores the merged `assumed` decision and the digest covers it

#### Scenario: Model-supplied assumed without host trust is rejected

- **WHEN** the model supplies an `assumed` entry whose ask has no matching trusted host assumption,
  including after a failed host write
- **THEN** the entry is rejected and no record is written

#### Scenario: Batched ask is not merged

- **WHEN** a pending call carries several questions and one of them has a host assumption
- **THEN** no partial assumption is merged and the batch stays pending

#### Scenario: Write-time rejection of an inadmissible resource

- **WHEN** the classification is `resource: granted` under the `operational` policy
- **THEN** the tool rejects the `assumed` entry at write time and the close gate never sees it

#### Scenario: Model decision wins over the host record

- **WHEN** the model supplies an authenticated `answered` decision, or an `assumed` one backed by the
  same trusted host assumption
- **THEN** the tool keeps the model's entry and does not duplicate it

#### Scenario: Epoch is recorded for an assumed decision

- **WHEN** the checkpoint carries an assumed decision
- **THEN** the record carries the goal id and objective digest the decision was authenticated against

#### Scenario: Goal-less adoption checkpoint has no epoch

- **WHEN** a continue checkpoint is written before any goal exists to enable adoption
- **THEN** the record carries no assumed decision and no epoch, and the call succeeds

#### Scenario: Assumed decision without an epoch is rejected

- **WHEN** a checkpoint carries an assumed decision but no goal epoch
- **THEN** the tool rejects it at write time

### Requirement: Executed bottleneck remedy

A `continue` checkpoint SHALL carry a bottleneck with an id, an owner, an action of
`worker_start`, `lead_action`, or `user_decision`, the blocking lane ids, and, for `lead_action`,
the target paths. The plugin MUST refuse the close until the evidence matches: a successful worker
start carrying the checkpoint id and the bottleneck id, a successful edit or write at a declared
target for a lead-owned bottleneck, or a decision outcome for `user_decision`. A `user_decision` is
satisfied only by an `answered` decision or an `assumed` decision authenticated at checkpoint write
with the declared default, `reversible: true`, and `defaultOnPending` enabled; the ask may precede
the latest checkpoint when the decision names its `askCallId`. A pending ask without an outcome MUST NOT
satisfy the remedy. When the owner is not `lead`, the action MUST be `worker_start` or
`user_decision`; `lead_action` MUST be refused. When no worker-start tool is visible, the owner rule
MUST fail open and accept a `lead_action` with targets. When `checkpoint.automation` is false, the
remedy MUST NOT refuse the close.

#### Scenario: Worker start remedy

- **WHEN** the checkpoint names `worker_start` and a later worker start carries both the checkpoint id and the bottleneck id
- **THEN** the gate passes

#### Scenario: Lead-owned lead action

- **WHEN** the checkpoint names `lead_action` with owner `lead` and a later write completes at a declared target
- **THEN** the gate passes

#### Scenario: Worker-owned lead action is refused

- **WHEN** the checkpoint names `lead_action` with an owner other than `lead`
- **THEN** the close is refused and the steer names `worker_start` or `user_decision`

#### Scenario: Worker start without the bottleneck id

- **WHEN** the checkpoint names `worker_start` and the later start carries only the checkpoint id
- **THEN** the gate does not pass

#### Scenario: No worker tool

- **WHEN** no worker-start tool is visible and the checkpoint names `lead_action` with a target
- **THEN** the owner rule does not block the targeted write

#### Scenario: User decision remedy

- **WHEN** a later ask returned an answer and an amended checkpoint records the authenticated `answered` decision
- **THEN** the gate passes and the question review still applies; the answer alone does not pass before the amendment

#### Scenario: Record digest is returned

- **WHEN** the tool writes a record
- **THEN** its result carries the record digest and the call identity the verifier compares

#### Scenario: Assumed decision with a binding ask

- **WHEN** the decision is `assumed`, authenticated at write, with the declared default, `reversible: true`, and the policy enabled
- **THEN** the gate passes and no second question is required

#### Scenario: Pending decision without an outcome

- **WHEN** the checkpoint names `user_decision`, a question returned `pending`, and no answer or assumption is recorded
- **THEN** the close is refused and the steer asks for the outcome, not another question

#### Scenario: Ineligible assumed decision

- **WHEN** the assumption names another offered option, is not authentic, is classified user-only, `reversible` is false, or `defaultOnPending` is disabled
- **THEN** the gate does not pass and the steer names the ineligible evidence

#### Scenario: Missing remedy

- **WHEN** the turn closes after a `continue` checkpoint with no matching call
- **THEN** the close is refused and the steer names the action, the bottleneck id, and the missing evidence

#### Scenario: Non-start tool does not pass

- **WHEN** the checkpoint names `worker_start` and the only later call is `send_message` or `todo_write`
- **THEN** the gate does not pass

#### Scenario: Cached delegate does not pass

- **WHEN** a later `delegate` reuses an existing record instead of starting a run
- **THEN** the gate does not pass

#### Scenario: Unrelated worker

- **WHEN** a worker starts without both the checkpoint id and the bottleneck id
- **THEN** the gate does not pass

#### Scenario: Done outcome

- **WHEN** the checkpoint outcome is `done`
- **THEN** the remedy gate reports nothing

#### Scenario: Automation off does not refuse the remedy

- **WHEN** `automation` is false and the checkpoint names a remedy that was not executed
- **THEN** the plugin does not refuse the close and the record still names the remedy

#### Scenario: Host-assumed remedy

- **WHEN** the checkpoint names `user_decision` and the record carries a merged `assumed` decision for
  the still-pending ask with an admissible `resource`
- **THEN** the gate passes and no second question is required

#### Scenario: Inadmissible resource does not pass

- **WHEN** an `assumed` decision would carry `resource: granted` under the `operational` policy
- **THEN** the checkpoint tool rejects it at write time and the close gate has no such decision to pass

#### Scenario: Stale epoch does not pass

- **WHEN** the goal changed materially after the checkpoint write and the record epoch no longer matches
- **THEN** the `assumed` decision does not satisfy the remedy and an amended checkpoint is required

### Requirement: Bottleneck age

The plugin SHALL read the previous checkpoint record of the same session and count consecutive
checkpoints whose bottleneck names the same owner and blocking lane ids. At `bottleneckAge` such
checkpoints (default 2) it MUST refuse the close until the owner changes, a blocking lane changes
state, or the decision is `answered` or an authenticated `assumed` decision. A pending question MUST
NOT escape the age rule. It MUST NOT count a record from another session or one without a bottleneck.

#### Scenario: Age reached

- **WHEN** the second consecutive checkpoint names the same owner and blocking lanes, and no escape applies
- **THEN** the close is refused and the steer requires a route change

#### Scenario: Owner change

- **WHEN** the new checkpoint moves the bottleneck to a different owner
- **THEN** the age count resets and the close may pass

#### Scenario: Blocking lane resolved

- **WHEN** a blocking lane moves from `blocked` to `running` or `done`
- **THEN** that lane no longer counts as blocking and the age count resets

#### Scenario: User decision escape

- **WHEN** the aged checkpoint records `user_decision` and the decision is answered or an authenticated assumed decision is recorded
- **THEN** the close may pass and the decision stays in the record

#### Scenario: Pending question does not escape

- **WHEN** the aged checkpoint records `user_decision` and only a pending question exists
- **THEN** the age refusal stands and the steer asks for the outcome or a route change

#### Scenario: Legacy record

- **WHEN** the previous record predates the bottleneck object
- **THEN** no age is computed and the record is not an error

#### Scenario: Other session

- **WHEN** another session recorded a checkpoint with the same owner and blocking lanes
- **THEN** it does not count toward this session's age

#### Scenario: Automation off does not age

- **WHEN** `automation` is false and consecutive checkpoints name the same bottleneck
- **THEN** the plugin does not refuse the close for bottleneck age
