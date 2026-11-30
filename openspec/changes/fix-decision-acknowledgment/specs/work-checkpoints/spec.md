## ADDED Requirements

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
