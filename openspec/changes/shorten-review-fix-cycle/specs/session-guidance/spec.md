# Spec Delta

## ADDED Requirements

### Requirement: Verification cost per round

The always-on working contract SHALL state that an intermediate commit runs a narrow check, a handoff
runs one gate covering that handoff's revision (the full repository gate for a shared-code handoff,
the narrow scoped check for a plugin-only handoff), a longer check is launched once and observed on the
same handle, and a configured verification command outranks this cadence.

#### Scenario: Narrow check per intermediate commit

- **WHEN** a turn commits an intermediate fix inside one lane
- **THEN** the contract directs the check for that lane's touched paths, not the full repository gate

#### Scenario: Handoff gate matches the handoff

- **WHEN** a lane is handed to review or integration
- **THEN** the contract directs the full repository gate for a shared-code handoff and the narrow
  scoped check for a plugin-only handoff, and does not repeat it per commit

#### Scenario: The gate covers its revision

- **WHEN** a lane changes code or a shipped asset after its full gate passed
- **THEN** the next handoff runs the gate again, and a verdict-only round that changes neither runs nothing

#### Scenario: Configured command wins

- **WHEN** a profile requires a specific verification command to complete in the foreground after a code write
- **THEN** the contract directs that command as written and does not substitute a narrow check or a background run for it

#### Scenario: Long check is launched once

- **WHEN** a check is expected to outlast the interactive tool timeout
- **THEN** the contract directs launching it once as a background job and observing that job handle, not a blocking call that times out and is then relaunched

#### Scenario: Background check still running

- **WHEN** the awaited check has not finished at an observation timeout
- **THEN** the contract allows another observation of the same handle and MUST NOT direct a second launch of that check

#### Scenario: A timed-out check is not a failure

- **WHEN** a blocking check reaches the tool timeout and moves to a background job
- **THEN** the contract treats the move as an in-progress check rather than a failed verification

#### Scenario: A configured command moves to the background

- **WHEN** a configured verification command starts in the foreground and the executor moves it to a background job at the tool timeout
- **THEN** the agent observes that job to completion, keeps the gate unsatisfied by the background result, and allows one foreground retry with a sufficient timeout, or reports the gate unmet when no foreground run can complete

## MODIFIED Requirements

### Requirement: Bounded prompt cost

Each always-on contribution SHALL NOT exceed the estimated-token budget documented for it: the working-principles contract is bounded at 1575 estimated tokens, the RTK rule at 300, and the Serena rule at 200. One estimated token is one quarter of the packaged text's UTF-8 byte count. Repository validation MUST fail when a contribution exceeds its budget, reporting the owning plugin and the measured size, so a later edit cannot silently raise the cost of every session.

#### Scenario: Within budget

- **WHEN** repository validation reads each packaged always-on contribution
- **THEN** it passes, and the plugin documentation states the measured size of each contribution

#### Scenario: Over budget

- **WHEN** an edit grows an always-on contribution past its documented budget
- **THEN** validation fails and reports the owning plugin and the measured size

### Requirement: Goal guidance stays in the bounded contract

The goal guidance SHALL be part of the existing working-principles always-on section, not a second
section, and the contract MUST remain within its documented 1575 estimated-token budget.

#### Scenario: Single bounded section

- **WHEN** the contract is assembled and repository validation measures it
- **THEN** the goal guidance appears in the working-principles section and the measured size stays within the documented budget
