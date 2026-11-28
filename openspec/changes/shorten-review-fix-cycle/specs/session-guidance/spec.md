# Spec Delta

## ADDED Requirements

### Requirement: Agent wait bound

The always-on working contract SHALL state that a wait on another agent uses the shortest timeout that
covers the expected event, MUST NOT repeat an identical wait while the same work is pending, and SHALL
be followed by independent work or a round end after a timeout instead of another long wait.

#### Scenario: Shortest covering timeout

- **WHEN** the agent waits for another agent's event that normally arrives within minutes
- **THEN** the assembled contract names the shortest timeout that covers that event, not a fixed long default

#### Scenario: Identical repeat rejected

- **WHEN** a wait on another agent times out while that agent's work is still pending
- **THEN** the contract rejects the same wait with identical arguments and directs independent work or a round end

#### Scenario: Timed-out wait is not progress

- **WHEN** a wait returns no input before its timeout
- **THEN** the contract does not count the round as progressed and the next step performs work rather than waiting again

### Requirement: Verification cost per round

The always-on working contract SHALL state that an intermediate commit runs a narrow check for the
touched scope, that the full repository gate runs once per lane before handoff, and that a check
expected to outlast the interactive tool timeout starts as a background job and is awaited once.

#### Scenario: Narrow check per intermediate commit

- **WHEN** a turn commits an intermediate fix inside one lane
- **THEN** the contract directs the check for that lane's touched paths, not the full repository gate

#### Scenario: Full gate once per lane

- **WHEN** a lane is handed to review or integration
- **THEN** the contract directs one full repository gate for that lane and does not repeat it per commit

#### Scenario: Long check is backgrounded

- **WHEN** a check is expected to outlast the interactive tool timeout
- **THEN** the contract directs starting it as a background job and awaiting it once, not a blocking call that times out and is then awaited again

#### Scenario: A timed-out check is not a failure

- **WHEN** a blocking check reaches the tool timeout and moves to a background job
- **THEN** the contract treats the move as an in-progress check and awaits that same job handle instead of rerunning it
