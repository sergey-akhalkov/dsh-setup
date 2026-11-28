# Spec Delta

## MODIFIED Requirements

### Requirement: Checkpoint tool and record

The plugin SHALL register a `work_checkpoint` tool that accepts the outcome `done` or `continue`,
verified facts, the lane plan, the bottleneck and its remedy, the next action, and an optional
`decisions` array. Each decision SHALL carry a non-empty id, the dispatched `askCallId`, and a `kind`
of `answered` or `assumed`; `answered` SHALL carry the actual answer form (the selected option, the
custom text, or the multi-selection), and `assumed` SHALL carry the declared default option and
`reversible: true`. A duplicate id, an empty id, a missing `askCallId`, an empty answer, a missing
declared default, or `reversible: false` on an `assumed` decision MUST be rejected. The tool SHALL authenticate every decision at write time against the session's events: an
`answered` decision must match the actual result or late reply for its `askCallId`, and an `assumed`
decision must match a still-pending timed ask, the declared default option, the question review's
recorded classification that the choice is operational with a `resource` the effective
`assumptionPolicy` admits (`workspace` under either policy, `granted` only under `reversible` with a
covering standing grant), **and a matching trusted host assumption for the ask**. A model-supplied
`assumed` entry without that trust MUST be rejected; an authenticated human answer is admissible
alone. When the model supplies no `assumed` decision
for a pending ask covered by a host assumption record, the tool SHALL merge that assumption as an
`assumed` decision before the digest, after the same authentication; the model's own entry wins only
when it is backed by the same trust. A call carrying several questions SHALL NOT merge a partial
assumption; the batch waits. Write-time rejection is authoritative for an inadmissible `resource`:
no record with that entry is written, so the close gate never sees it. The
operational classification, declared default, and reversibility checks apply only to `assumed`; an
authenticated human answer to a user-only question is accepted. A record containing an assumed decision SHALL carry the goal epoch (goal id, objective digest, and the
material-change counter); a record without one MAY omit it, so the goal-less adoption checkpoint still
writes. The persisted
record SHALL be the
authority for the supervisor and the close gate, so an authenticated decision the host merged is read
even when the model omitted it. The tool SHALL return a write-time digest of the persisted record; the
verifier binds the latest host-observed call id and that digest. A decision that is missing,
unrelated, contradicted by the actual reply, or offered a different option MUST be rejected. A successful call SHALL write one atomic, bounded, redacted local record under
`.dsh/work-checkpoints/<session>/<turn>.json`, return a short summary, and be reused for the same
turn; a later call in the same turn replaces the record. The record MUST NOT be tracked.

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

#### Scenario: Epoch is recorded for an assumed decision

- **WHEN** the checkpoint carries an assumed decision
- **THEN** the record carries the goal id and objective digest the decision was authenticated against

#### Scenario: Goal-less adoption checkpoint has no epoch

- **WHEN** a continue checkpoint is written before any goal exists to enable adoption
- **THEN** the record carries no assumed decision and no epoch, and the call succeeds

#### Scenario: Assumed decision without an epoch is rejected

- **WHEN** a checkpoint carries an assumed decision but no goal epoch
- **THEN** the tool rejects it at write time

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

### Requirement: Executed bottleneck remedy

A `continue` checkpoint SHALL carry a bottleneck with an id, an owner, an action of
`worker_start`, `lead_action`, or `user_decision`, the blocking lane ids, and, for `lead_action`,
the target paths. The plugin MUST refuse the close until the evidence matches: a successful worker
start carrying the checkpoint id and the bottleneck id, a successful edit or write at a declared
target for a lead-owned bottleneck, or a decision outcome for `user_decision`. A `user_decision` is
satisfied by an `answered` decision or an `assumed` decision authenticated at checkpoint write with
the declared default, `reversible: true`, `defaultOnPending` enabled, a matching trusted host
assumption, and a record epoch matching the current goal; a stale epoch does not satisfy the remedy.
An inadmissible resource is rejected at write time and never reaches this gate. The ask
may precede the latest checkpoint when the decision names its `askCallId`. A pending ask without an
outcome MUST NOT satisfy the remedy. When the
owner is not `lead`, the action MUST be `worker_start` or `user_decision`; `lead_action` MUST be
refused. When no worker-start tool is visible, the owner rule MUST fail open and accept a `lead_action`
with targets. When `checkpoint.automation` is false, the remedy MUST NOT refuse the close.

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

- **WHEN** the checkpoint names `user_decision`, a question returned `pending`, and no answer, assumption, or host assumption record exists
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
- **THEN** the remedy gate does not refuse the close and the record still carries the bottleneck
