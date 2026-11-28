# Spec Delta

## MODIFIED Requirements

### Requirement: Owned checkpoint gate

When `retro` is `own`, the workflow SHALL request `work_checkpoint` at a substantial turn close, SHALL
verify the lane plan, including the tagged worker start for independent lanes, the bottleneck remedy,
and the age rule, and SHALL refuse the close until the evidence is present. For a `user_decision`
bottleneck the workflow SHALL accept an `answered` decision, or an `assumed` decision the checkpoint
tool authenticated at write time against the session's ask, declared default, `reversible: true`, and
`defaultOnPending`; the verifier checks the persisted write-time digest and does not re-read the
resource policy, because an inadmissible entry is rejected at write time. The workflow SHALL receive
the current epoch through `checkpointOptions`; an assumed decision whose recorded goal epoch is stale
MUST NOT satisfy the remedy, and the close refuses until an amended checkpoint. A pending ask without
an outcome MUST NOT satisfy the remedy. The age rule SHALL escape only on an answer or an authenticated
assumption, never on a pending question. The `work_checkpoint` tool and record MUST remain available,
and the legacy checkpoint automation MUST be off.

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

- **WHEN** a checkpoint names `user_decision` and a pending ask has no recorded outcome and no
  authenticated host assumption
- **THEN** the workflow refuses the close and names the missing outcome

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

#### Scenario: Stale record does not authorize

- **WHEN** the record file is an older revision that a failed overwrite left behind, or the file changed after write-time validation
- **THEN** the verifier reads the latest host-observed checkpoint call and its digest and does not accept the obsolete decision

#### Scenario: Aged bottleneck

- **WHEN** the same bottleneck survives the configured age
- **THEN** the workflow refuses the close until the owner, the blocking lane, or the user decision changes

#### Scenario: Tool remains

- **WHEN** the checkpoint automation is off
- **THEN** the `work_checkpoint` tool still writes its record and the workflow reads it as evidence
