# Spec Delta

## ADDED Requirements

### Requirement: Verification cost per round

The always-on working contract SHALL state that an intermediate commit runs a narrow check, a lane
handoff runs one full gate covering that handoff's revision, a longer check is launched once and observed
on the same handle, and a configured verification command outranks this cadence.

#### Scenario: Narrow check per intermediate commit

- **WHEN** a turn commits an intermediate fix inside one lane
- **THEN** the contract directs the check for that lane's touched paths, not the full repository gate

#### Scenario: Full gate per handoff

- **WHEN** a lane is handed to review or integration
- **THEN** the contract directs one full repository gate for that handoff and does not repeat it per commit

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
