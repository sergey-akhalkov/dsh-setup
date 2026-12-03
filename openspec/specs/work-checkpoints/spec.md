# work-checkpoints Specification

## Purpose
Defines a substantial-pause work checkpoint that requires a verified, parallel-or-serial decision before an agent's working turn can close.

## Requirements

### Requirement: Substantial-pause trigger

The plugin SHALL require one work checkpoint when a root agent's turn closes after at least
`minToolCalls` tool calls (default 4) and, when `requireWrite` is true (the default), at least one
successful `edit`/`write` or worker start. It MUST NOT trigger for a subagent turn, an aborted turn,
a turn whose last tool call is `ask_user_question`, or a turn whose latest checkpoint is younger
than `stepInterval` steps. A turn MUST trigger at most one checkpoint per `stepInterval`.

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

- **WHEN** the last tool call of the turn is `ask_user_question`
- **THEN** no checkpoint is required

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

### Requirement: Checkpoint request

The plugin SHALL inject one bounded checkpoint request before the close and when the step interval
is reached. The request SHALL name the tool-call count, the step count and interval, up to a bounded
number of written paths, the last shell command and its exit state, the last failed tool result,
each lane whose state did not change for `laneStaleCheckpoints` checkpoints, the age of the current
bottleneck, worker starts, the steps since the last successful worker start, and the distinct
first-path-component groups of the written paths, when observed. It SHALL ask for the lane plan, the
bottleneck and its remedy, and the next action, and SHALL include the advisory sentence defined by
**Mid-turn serial suggestion** when that requirement's conditions hold. It MUST be attributed to
`goal-continuity` and stay within `maxMessageChars`.

#### Scenario: Evidence is named

- **WHEN** a substantial turn closes
- **THEN** the request names the tool-call count, the written paths, and any worker start

#### Scenario: Shell result is named

- **WHEN** a shell command ran during the turn
- **THEN** the request names that command and its exit state

#### Scenario: Failed result is named

- **WHEN** a tool result failed during the turn
- **THEN** the request names the failed tool without its full output

#### Scenario: Interval request names the step count

- **WHEN** the request is steered at the step interval
- **THEN** it names the step count and the interval

#### Scenario: Lane plan is asked

- **WHEN** the request is injected
- **THEN** it asks for the lanes, their owners and scopes, and their states

#### Scenario: Bottleneck is asked

- **WHEN** the request is injected
- **THEN** it asks for the current bottleneck, its owner, its blocking lanes, and the action that
  removes it

#### Scenario: Stale lane is named

- **WHEN** a lane's state did not change for `laneStaleCheckpoints` checkpoints
- **THEN** the request names that lane and its age

#### Scenario: Bottleneck age is named

- **WHEN** the current bottleneck persists across checkpoints
- **THEN** the request names its age

#### Scenario: Worker signal is named

- **WHEN** a successful worker start was observed in the turn
- **THEN** the request names the steps since that start and the worker starts

#### Scenario: Written groups are named

- **WHEN** the turn wrote paths under at least two distinct first path components
- **THEN** the request names the groups, bounded to three

#### Scenario: Redaction

- **WHEN** the observed evidence contains a machine path or an obvious credential
- **THEN** the request redacts it before injection

#### Scenario: Message bound

- **WHEN** the observed evidence is longer than `maxMessageChars`
- **THEN** the request is truncated to the bound

#### Scenario: Attribution

- **WHEN** the request is injected
- **THEN** its source is `goal-continuity` so the shipped row counts it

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

### Requirement: Record write failure

A checkpoint call SHALL count as a successful checkpoint for the close gate when the local record cannot be written. The tool SHALL return the decision with a bounded warning naming the record failure and MUST NOT claim a record exists.

#### Scenario: Record cannot be written

- **WHEN** the local record cannot be written
- **THEN** the call succeeds with a warning and the close gate counts the checkpoint

### Requirement: Close gate

After a substantial pause the plugin SHALL refuse the turn close until a successful checkpoint
younger than `stepInterval` steps exists for the turn, steering the request on each refusal. It
SHALL also refuse a close whose checkpoint names a bottleneck whose remedy is not executed or whose
bottleneck reached `bottleneckAge`. It SHALL allow at most `maxBlocks` refusals per turn and then
allow the close with a visible UNCHECKED notice that is not a pass. It MUST fail open on an internal
state error and MUST NOT evaluate a subagent turn. When `checkpoint.automation` is false, this close
gate MUST report nothing and MUST NOT steer or refuse a close; the `retro` workflow definition owns
the checkpoint request.

A user stop SHALL win over the close gate: when the turn's abort signal is set, the plugin MUST NOT
submit a checkpoint request, and a request it already submitted SHALL be removed from the agent inbox
when that signal aborts, so a queued gate message never resumes a stopped turn.

#### Scenario: Missing checkpoint

- **WHEN** the turn closes after a substantial pause with no successful checkpoint
- **THEN** the close is refused and the checkpoint request is steered

#### Scenario: Checkpoint satisfies

- **WHEN** a successful checkpoint younger than `stepInterval` steps exists for the turn
- **THEN** the close is allowed

#### Scenario: Stale checkpoint

- **WHEN** the latest checkpoint in the turn is `stepInterval` or more steps old and the turn closes
- **THEN** the close is refused and a new checkpoint request is steered

#### Scenario: Two-step checkpoint

- **WHEN** a checkpoint was recorded 2 steps before the close and `stepInterval` is 40
- **THEN** the close is allowed without another request

#### Scenario: Remedy outstanding

- **WHEN** the checkpoint names a remedy that no later call executed
- **THEN** the close is refused and the steer names the missing evidence

#### Scenario: Aged bottleneck

- **WHEN** the checkpoint's bottleneck reached `bottleneckAge` and no escape applies
- **THEN** the close is refused and the steer requires a route change

#### Scenario: Cap reached

- **WHEN** the turn has reached `maxBlocks` refusals
- **THEN** the close is allowed with a visible UNCHECKED notice and no checkpoint is claimed

#### Scenario: Fail open

- **WHEN** the plugin cannot read its own state
- **THEN** the close is allowed and no verification or checkpoint is claimed

#### Scenario: Subagent turn

- **WHEN** the turn belongs to a subagent
- **THEN** the close gate does not evaluate it

#### Scenario: Automation off is silent

- **WHEN** `automation` is false and the turn closes after a substantial pause with no checkpoint
- **THEN** the checkpoint provider does not refuse or steer the close

#### Scenario: A stopped turn is never steered

- **WHEN** the turn's abort signal is set before the close gate submits its request
- **THEN** no checkpoint request is submitted and the stopped turn is not resumed

#### Scenario: A submitted checkpoint request does not survive a stop

- **WHEN** the close gate submitted its request and the turn's abort signal aborts before the request is claimed
- **THEN** the request is removed from the inbox and no new turn starts from it

### Requirement: Parallel gate refusal and cap

The plugin SHALL steer on each unsatisfied parallel-gate close with the checkpoint id and every
unassigned lane id, share the `maxBlocks` budget with the close gate, and after the cap allow the
close with a visible UNCHECKED notice. When the full ids do not fit the message bound, the steer SHALL
name every missing lane by its position in the named checkpoint. When no worker-start tool is
registered, `enforceParallel` is false, or the checkpoint outcome is `done`, the gate SHALL report
nothing. When `checkpoint.automation` is false, the gate SHALL report nothing.

#### Scenario: Missing worker

- **WHEN** the turn closes after a computed parallel plan with a runnable lane that has no tagged
  worker start and no plan amendment
- **THEN** the gate steers with the checkpoint id and that lane id and the turn does not close for
  this gate

#### Scenario: Repeated close

- **WHEN** the turn closes again after an unsatisfied parallel gate and remains below the cap
- **THEN** the gate steers again and does not close for this gate

#### Scenario: Cap reached

- **WHEN** the parallel gate reaches `maxBlocks`
- **THEN** the close is allowed with a visible UNCHECKED notice and no worker start is claimed

#### Scenario: Overflow names lanes by position

- **WHEN** eight missing lane ids exceed the message bound
- **THEN** the steer names each missing lane by its position in the named checkpoint and still includes the checkpoint id

#### Scenario: No worker tool

- **WHEN** no worker-start tool is registered
- **THEN** the gate reports nothing and the turn may close

#### Scenario: Gate disabled

- **WHEN** `enforceParallel` is false
- **THEN** the gate reports nothing and the turn may close

#### Scenario: Done outcome

- **WHEN** the checkpoint outcome is `done`
- **THEN** the gate reports nothing

#### Scenario: Automation off parallel refusal is silent

- **WHEN** `automation` is false and the turn closes after a computed parallel plan with no tagged worker start
- **THEN** the gate reports nothing and the turn may close

### Requirement: Goal rounds

The trigger SHALL apply to a goal round's turn close through the same path. The checkpoint MUST NOT change the goal, block the goal's continuation after the turn closes, or replace the block review. The next goal round SHALL see the checkpoint through the session log.

#### Scenario: Goal round close

- **WHEN** a goal round ends after substantial work
- **THEN** the checkpoint is required before the turn closes

#### Scenario: Continuation

- **WHEN** the checkpoint is recorded and the turn closes
- **THEN** the goal driver may continue the goal

#### Scenario: Block review

- **WHEN** the same turn proposes a block
- **THEN** the block review still runs independently

#### Scenario: No separate trigger

- **WHEN** a goal round ends
- **THEN** no second goal-round-specific checkpoint is required

### Requirement: Configuration and off switch

The checkpoint SHALL be enabled by default with `minToolCalls`, `requireWrite`, `maxBlocks`,
`enforceParallel`, `maxMessageChars`, `stepInterval` (default 40), `bottleneckAge` (default 2),
`laneStaleCheckpoints` (default 2), and `periodic` (default false), validated fail-loud; unknown or
out-of-range fields SHALL fail plugin load with a field diagnostic. `checkpoint.enabled: false`
SHALL disable only the checkpoint; disabling the plugin row or `enabled: false` SHALL disable it
with the rest of the bundle.

#### Scenario: Default configuration

- **WHEN** a profile mounts the row with default configuration
- **THEN** the checkpoint is enabled with the documented defaults, including `stepInterval: 40`,
  `bottleneckAge: 2`, `laneStaleCheckpoints: 2`, and `periodic: false`

#### Scenario: Configurable interval

- **WHEN** the profile sets `stepInterval` to 25
- **THEN** the mid-turn trigger uses 25 steps

#### Scenario: Configurable thresholds

- **WHEN** the profile sets `bottleneckAge` to 3 and `laneStaleCheckpoints` to 1
- **THEN** the age refusal and the stale-lane evidence use those values

#### Scenario: Invalid step interval

- **WHEN** `stepInterval` is zero, negative, or not an integer
- **THEN** plugin load fails with a field diagnostic

#### Scenario: Invalid threshold

- **WHEN** `bottleneckAge` or `laneStaleCheckpoints` is zero, negative, or not an integer
- **THEN** plugin load fails with a field diagnostic

#### Scenario: Invalid periodic switch

- **WHEN** `periodic` is not a boolean
- **THEN** plugin load fails with a field diagnostic

#### Scenario: Section disabled

- **WHEN** `checkpoint.enabled` is false
- **THEN** no checkpoint runs and continuity supervision and the block review still run

#### Scenario: Row disabled

- **WHEN** the plugin row is disabled or `enabled` is false
- **THEN** continuity supervision, the block review, and the checkpoint do not run

#### Scenario: Invalid field

- **WHEN** a checkpoint field is unknown, mistyped, or outside its range
- **THEN** plugin load fails with a field diagnostic

### Requirement: Observable attribution

The checkpoint request, the checkpoint tool call, and the close notice SHALL be attributable to the goal-continuity observability row through the existing `goal-continuity` source kind and a `work_checkpoint` tool match. The plugin MUST NOT add a separate log, storage surface, or persisted telemetry.

#### Scenario: Request attributed

- **WHEN** the checkpoint request is injected
- **THEN** the shipped goal-continuity row can attribute it to the checkpoint request

#### Scenario: Tool counted

- **WHEN** the `work_checkpoint` tool runs
- **THEN** the shipped goal-continuity row can count it by tool name

#### Scenario: No separate log

- **WHEN** the checkpoint is recorded
- **THEN** only the local record and the session log are written, with no new log or storage surface

### Requirement: Periodic mid-turn checkpoint

The plugin SHALL steer one bounded checkpoint request when a root turn reaches `stepInterval` steps
(default 40) since the turn start or the latest checkpoint, provided the turn has at least one
successful write or worker start (or `requireWrite` is false) and the last tool call is not
`ask_user_question`. It MUST NOT steer within `stepInterval` steps of a successful checkpoint and
MUST NOT start an idle agent. The pre-step listener SHALL receive the turn's abort signal, MUST NOT
submit a request after that signal is set, and SHALL remove a request it submitted when the turn
aborts. When `checkpoint.automation` and `checkpoint.periodic` are both false, the plugin MUST NOT
steer a periodic request.

#### Scenario: Interval reached

- **WHEN** a root turn with a successful write reaches `stepInterval` steps since the turn start or
  the latest checkpoint
- **THEN** the plugin steers one bounded checkpoint request

#### Scenario: Recent checkpoint

- **WHEN** the latest checkpoint was recorded 2 steps before the next interval boundary
- **THEN** no new request is steered

#### Scenario: No write

- **WHEN** the turn has no successful write or worker start and `requireWrite` is true
- **THEN** no request is steered

#### Scenario: Awaiting user answer

- **WHEN** the last tool call of the turn is `ask_user_question`
- **THEN** no request is steered

#### Scenario: Subagent turn

- **WHEN** the turn belongs to a subagent
- **THEN** no request is steered

#### Scenario: Goal round

- **WHEN** a goal round's turn reaches the interval
- **THEN** the request is steered and the goal is unchanged

#### Scenario: No idle start

- **WHEN** no agent is running
- **THEN** the request is not injected

#### Scenario: Stopped before the interval

- **WHEN** the turn's abort signal is set before the interval boundary is evaluated
- **THEN** no periodic request is submitted

#### Scenario: Queued request is removed on stop

- **WHEN** a periodic request was submitted and the turn's abort signal aborts before the request is claimed
- **THEN** the request is removed from the agent inbox and no new turn starts from it

#### Scenario: Automation off sends no request

- **WHEN** `automation` is false, `periodic` is false, and a root turn reaches the interval boundary
- **THEN** the plugin steers no checkpoint request

#### Scenario: Periodic notice with the gate retired

- **WHEN** `automation` is false, `periodic` is true, and a root turn reaches the interval boundary
- **THEN** the plugin steers the request and no close, parallel, remedy, or age gate is enabled

### Requirement: Lane plan

The work checkpoint SHALL carry the current work as lanes, each with an id, an owner, at least one
scope entry, a state of `running`, `blocked`, or `done`, and optional `blockedBy` lane ids. The
plugin MUST derive the remaining work from lanes that are not `done` and MUST reject duplicate ids,
an unknown `blockedBy`, an empty scope, or more than a bounded number of lanes.

#### Scenario: Lane plan recorded

- **WHEN** a `continue` checkpoint carries two lanes with owners, scopes, and states
- **THEN** the record stores both lanes and the derived remaining work

#### Scenario: Remaining derived

- **WHEN** one lane is `done` and another is `running`
- **THEN** the derived remaining work lists only the running lane

#### Scenario: Unknown blockedBy

- **WHEN** a lane is blocked by an id no lane defines
- **THEN** the call is rejected with a field diagnostic

#### Scenario: Duplicate lane id

- **WHEN** two lanes share one id
- **THEN** the call is rejected with a field diagnostic

#### Scenario: Empty scope

- **WHEN** a lane carries no scope entry
- **THEN** the call is rejected with a field diagnostic

#### Scenario: Lane bound

- **WHEN** the plan carries more lanes than the configured bound
- **THEN** the call is rejected with a field diagnostic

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

### Requirement: Bottleneck remedy evidence

A remedy match SHALL require a completed successful result and, for `lead_action`, a destination path
equal to a declared target or beneath a declared directory target by path component. A failed or
pending call, a textual mention in written content or a shell command, and a textual sibling such as
`src2/file.ts` for `src` MUST NOT match.

#### Scenario: Lead action remedy

- **WHEN** the checkpoint names `lead_action` and a later `edit` or `write` completes successfully
  with a destination path equal to or beneath a declared target
- **THEN** the gate passes

#### Scenario: Wrong target

- **WHEN** the checkpoint names `lead_action` with a declared target and the later calls touch only
  other paths
- **THEN** the gate does not pass

#### Scenario: Sibling prefix does not pass

- **WHEN** the declared target is `src` and the destination is `src2/file.ts`
- **THEN** the gate does not pass

#### Scenario: Failed write does not pass

- **WHEN** the matching `edit` or `write` returns an error result
- **THEN** the gate does not pass

#### Scenario: Pending write does not pass

- **WHEN** the matching `edit` or `write` has no completed result before the close
- **THEN** the gate does not pass

#### Scenario: Content mention does not pass

- **WHEN** a write's destination is another path and its content only mentions a declared target
- **THEN** the gate does not pass

#### Scenario: Shell mention does not pass

- **WHEN** a shell command only contains a declared target in its text
- **THEN** the gate does not pass

### Requirement: Bottleneck age

The plugin SHALL read the previous checkpoint record of the same session and count consecutive
checkpoints whose bottleneck names the same owner and the same set of blocking lane ids. At
`bottleneckAge` such checkpoints (default 2) it MUST refuse the close until the owner changes, a
blocking lane changes state, or a `user_decision` question was asked. It MUST NOT count a record
from another session or one without a bottleneck. When `checkpoint.automation` is false, no age refusal applies.

#### Scenario: Age reached

- **WHEN** the second consecutive checkpoint names the same owner and blocking lanes, and no escape
  applies
- **THEN** the close is refused and the steer requires a route change

#### Scenario: Owner change

- **WHEN** the new checkpoint moves the bottleneck to a different owner
- **THEN** the age count resets and the close may pass

#### Scenario: Blocking lane resolved

- **WHEN** a blocking lane moves from `blocked` to `running` or `done`
- **THEN** that lane no longer counts as blocking and the age count resets

#### Scenario: User decision escape

- **WHEN** the aged checkpoint records `user_decision` and the question was asked
- **THEN** the close may pass and the decision stays in the record

#### Scenario: Legacy record

- **WHEN** the previous record predates the bottleneck object
- **THEN** no age is computed and the record is not an error

#### Scenario: Other session

- **WHEN** another session recorded a checkpoint with the same owner and blocking lanes
- **THEN** it does not count toward this session's age

#### Scenario: Automation off does not age

- **WHEN** `automation` is false and consecutive checkpoints name the same bottleneck
- **THEN** the plugin does not refuse the close for bottleneck age

### Requirement: Gate-only retirement switch

The checkpoint provider SHALL support `automation: false`, which keeps the `work_checkpoint` tool,
its local record, and the lane schema, while disabling the close gate, the parallel gate, the
remedy gate, and the bottleneck-age gate. The periodic request SHALL follow `checkpoint.periodic`
independently, so a notice may still be steered while every gate is retired. When automation is
false, the `retro` workflow definition SHALL be the enforcing path and MUST be `own`; a `defer`
definition beside the disabled automation MUST be refused because no enabled legacy source remains.

#### Scenario: Tool remains available

- **WHEN** `automation` is false
- **THEN** `work_checkpoint` still accepts a call, writes its record, and returns the decision summary

#### Scenario: Gates are silent

- **WHEN** `automation` is false and a turn stops without a checkpoint
- **THEN** the checkpoint provider does not steer or refuse the close

#### Scenario: Workflow owns the close

- **WHEN** `automation` is false and the `retro` definition is `own`
- **THEN** the workflow requests the checkpoint and refuses the close until a fresh record exists

#### Scenario: Notice with the gate retired

- **WHEN** `automation` is false and `periodic` is true and the step interval is reached
- **THEN** the request is steered and no close gate is enabled

#### Scenario: Defer is refused without automation

- **WHEN** `automation` is false and the `retro` definition is `defer`
- **THEN** the definition is refused and neither owner is silently left without an enforcing checkpoint

#### Scenario: Rollback

- **WHEN** `automation` is true again
- **THEN** the checkpoint provider's gates steer again and the `retro` definition MUST return to `defer`

### Requirement: Mid-turn serial suggestion

The plugin SHALL add at most one advisory sentence to the periodic checkpoint request when no
successful worker start occurred since the previous checkpoint or turn start and at least two
distinct first-path-component groups were written. The sentence SHALL name the first two groups and
offer a worker for one only "if they are independent"; it MUST say to keep the plan serial
otherwise. A worker start, fewer than two groups, or no write MUST NOT receive a suggestion.

#### Scenario: Two groups without a worker

- **WHEN** no worker started in the interval and two distinct written groups exist
- **THEN** the request names both groups and carries one advisory split sentence

#### Scenario: Worker already started

- **WHEN** a successful worker start occurred in the interval
- **THEN** the request carries no split suggestion

#### Scenario: One group

- **WHEN** every written path in the turn shares one first path component
- **THEN** the request carries no split suggestion and makes no serial claim

#### Scenario: No write

- **WHEN** the turn has no observed write
- **THEN** the request carries no split suggestion

### Requirement: Suggestion is advisory and bounded

The suggestion MUST NOT claim that the groups are independent and MUST NOT require a tool call or
refuse a close. Under `maxMessageChars` pressure it SHALL be dropped before the evidence body, and
the questions tail SHALL survive.

#### Scenario: Advice is not an obligation

- **WHEN** the suggestion is injected and the agent keeps the plan serial
- **THEN** the close is not refused for that choice and the existing lane and remedy rules decide

#### Scenario: Budget pressure

- **WHEN** the request with the suggestion would exceed `maxMessageChars`
- **THEN** the suggestion is dropped first and the evidence and the questions tail fit the bound

### Requirement: Lane ownership and serial resources

A `continue` plan SHALL have at most one runnable lane owned by `lead`, even when two lead lanes share
a resource. Every other runnable lane with a disjoint path scope SHALL have a non-lead owner, and a
lane is serial only when its scope and another runnable lane's scope share a `resource:` entry.
Overlapping path scopes are merged or ordered by `blockedBy`, not serialized; `src/**` contains
`src/file.ts`, while `src/**` and `src2/file.ts` are disjoint.

#### Scenario: One lead lane

- **WHEN** a `continue` plan has one lead-owned lane and the other runnable lanes have non-lead owners
- **THEN** the plan is accepted

#### Scenario: Second lead lane is refused

- **WHEN** two runnable lanes with disjoint path scopes are owned by `lead`
- **THEN** the plan is refused and the steer asks for a non-lead owner or a `blockedBy` order

#### Scenario: Second lead lane with a shared resource is still refused

- **WHEN** two runnable lead-owned lanes have disjoint path scopes but both carry `resource:stand`
- **THEN** the plan is refused because the one-lead limit applies before the resource grouping

#### Scenario: Shared resource is serial

- **WHEN** two runnable non-lead lanes both carry `resource:stand`
- **THEN** the two lanes form a serial group and need no worker for that group

#### Scenario: Path overlap is not serial

- **WHEN** two runnable lanes write the same path, one scope contains the other, or a recursive `src/**` scope covers the other's `src/file.ts`
- **THEN** the plan is refused and the steer asks for a merge or a `blockedBy` order; `src/**` and `src2/file.ts` remain disjoint

### Requirement: Lane mode and worktree root

A checkpoint lane SHALL carry `mode: read | write`, default write. For a plan-bound lane an omitted
checkpoint mode inherits the heading mode; an explicit mismatch is rejected; an ad-hoc lane uses
write. A write lane, including a new-file lane, uses a distinct Git worktree root; a read lane may
share. The first valid **write** reservation retains the root; a later or concurrent write start
reusing it MUST NOT assign; two read lanes may share the lead's root.

#### Scenario: Code lane gets its own checkout

- **WHEN** a runnable non-lead lane has `mode: write`
- **THEN** its worker start carries a `cwd` that resolves to a distinct Git worktree root, not a subdirectory of the lead's tree and not a root assigned to another lane

#### Scenario: New-file lane is write

- **WHEN** a lane's only scope entry is a new file path, including a root-level filename, and no mode is declared
- **THEN** the lane is write-scoped and needs its own worktree root

#### Scenario: Omitted checkpoint mode inherits the heading

- **WHEN** a plan heading declares `mode: read` and the matching checkpoint lane omits mode
- **THEN** the checkpoint lane is read and may share the root; an explicit `write` mismatch is rejected

#### Scenario: Read lane may share the root

- **WHEN** a runnable lane declares `mode: read`
- **THEN** its worker may use the lead's working directory, and two read lanes may share it

#### Scenario: First writer retains the root

- **WHEN** lane A is assigned a root and a later start for lane B reuses that root
- **THEN** lane B is not assigned and lane A keeps its assignment

#### Scenario: Reservation precedes launch

- **WHEN** a write lane's tagged start targets a root already reserved by a live lane
- **THEN** a pre-execute guard denies the start and no losing writer launches in that root; the reservation releases on failure or exit

#### Scenario: Concurrent collision

- **WHEN** two starts for two lanes race for the same root
- **THEN** the first recorded start keeps the lane and the second is reported as unassigned

### Requirement: Acyclic lane order

A `continue` plan SHALL reject a self-dependency and a cycle in `blockedBy`; a one-way dependency
SHALL leave its predecessor runnable and its dependent lane blocked until the predecessor is done.

#### Scenario: Two-lane cycle is refused

- **WHEN** lane A is blocked by B and lane B is blocked by A
- **THEN** the plan is refused with a dependency-cycle diagnostic

#### Scenario: One-way dependency is runnable first

- **WHEN** lane B is blocked by A and A is running
- **THEN** A is runnable and B stays blocked until A is done

### Requirement: Per-lane parallel action gate

The plugin SHALL require one tagged start for every runnable non-lead lane that is not
resource-serial. A plan lane uses exactly one `lane-tag: <change>#<n>`; an ad-hoc lane uses
`checkpoint-lane: <checkpointId>/<laneId>`. Two tags or a prompt-only mention assign nothing. A start
before the checkpoint assigns the lane while the child is live and its fingerprint matches; a child
that exits assigns nothing.

#### Scenario: One plan tag satisfies both gates

- **WHEN** a plan-bound lane's worker start carries the one `lane-tag` in its name or description, with the checkpoint recorded before or after the start
- **THEN** both the plan-level and the checkpoint gate accept that start for the lane

#### Scenario: Ad-hoc lane uses the checkpoint tag

- **WHEN** a checkpoint lane has no `tasks.md` heading
- **THEN** its start carries exactly one `checkpoint-lane: <checkpointId>/<laneId>` tag

#### Scenario: Two tags assign nothing

- **WHEN** a call's name or description carries two tags
- **THEN** the call assigns no lane and the gate reports the unassigned lanes

#### Scenario: Prompt mention does not assign

- **WHEN** a worker prompt mentions a lane tag but the call's name and description carry no exact tag
- **THEN** no lane is assigned

#### Scenario: Earlier start assigns at the close

- **WHEN** the tagged worker started before the checkpoint, is still live, and the lane fingerprint matches
- **THEN** the checkpoint accepts it as the lane assignment; an outstanding `worker_start` remedy still requires its own start

#### Scenario: Exited worker does not assign

- **WHEN** the worker that carried the tag has exited before the close
- **THEN** the lane is unassigned and the gate reports it

#### Scenario: Ad-hoc fingerprint

- **WHEN** an ad-hoc lane's scope or mode changes under the same lane id while its worker is live
- **THEN** the fingerprint no longer matches and the lane is unassigned; an unchanged ad-hoc lane keeps its worker

#### Scenario: Renamed heading does not reuse a start

- **WHEN** a heading is renamed or replaced at the same position and the fingerprint differs
- **THEN** the old start assigns no lane and the new heading is unassigned

#### Scenario: Single remaining lane still needs its worker

- **WHEN** exactly one runnable non-lead lane remains and it has no tagged worker
- **THEN** the gate reports it, because the trigger is the lane, not a pair

### Requirement: Checkpoint decision identifier

An authenticated checkpoint decision SHALL name the dispatched `ask_user_question` call, or the
public question id that call asked. When only the question id is supplied, the plugin SHALL resolve
it to the latest dispatched ask that asked that id within the active goal's lifetime (from the goal's
creation), validate its answer, and record that call id as canonical for the stored decision, the
withholding subject, the notice, and the standalone close. With no active goal the alias is refused.

#### Scenario: Decision names the public question id

- **WHEN** a decision names the question id that the latest dispatched ask asked, with the answer
  that call returned
- **THEN** the checkpoint succeeds and records the resolved ask call id

#### Scenario: Question id is unknown or unanswered

- **WHEN** a decision names a question id that no dispatched ask asked, or one whose ask is still
  pending
- **THEN** the checkpoint is refused with the existing diagnostic
