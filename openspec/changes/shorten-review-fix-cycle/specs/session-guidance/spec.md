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
touched scope, that the full repository gate runs once per lane handoff, and that a check expected to
outlast the interactive tool timeout is launched once as a background job and observed on that same
handle until it exits.

#### Scenario: Narrow check per intermediate commit

- **WHEN** a turn commits an intermediate fix inside one lane
- **THEN** the contract directs the check for that lane's touched paths, not the full repository gate

#### Scenario: Full gate once per lane handoff

- **WHEN** a lane is handed to review or integration on an unchanged revision
- **THEN** the contract directs one full repository gate for that lane and does not repeat it per commit

#### Scenario: Long check is backgrounded

- **WHEN** a check is expected to outlast the interactive tool timeout
- **THEN** the contract directs starting it as a background job and observing it once, not a blocking call that times out and is then relaunched

#### Scenario: A timed-out check is not a failure

- **WHEN** a blocking check reaches the tool timeout and moves to a background job
- **THEN** the contract treats the move as an in-progress check and observes that same job handle instead of rerunning it

#### Scenario: Background check still running

- **WHEN** the awaited check has not finished at an observation timeout
- **THEN** the contract allows another observation of the same handle and MUST NOT direct a second launch of that check

### Requirement: Configured verification precedence

When the profile or the repository configures an explicit verification command for a turn, that command
SHALL take precedence over the default narrow and background cadence, and the contract MUST NOT direct a
substitute when the configured command must complete in the foreground.

#### Scenario: Profile requires a foreground gate

- **WHEN** a profile requires a specific verification command to complete in the foreground after a code write
- **THEN** the contract directs that command as written and does not substitute a narrow check or a background run for it

#### Scenario: Background run satisfies no foreground requirement

- **WHEN** a configured verification command requires a foreground result
- **THEN** a successful background run of that command does not count as its evidence

### Requirement: Full gate lifetime

A full repository gate result SHALL cover only the revision it ran on. A lane that changes code after its
gate passed MUST run the gate again before integration, and a round that changes no code MUST NOT require
a repeated full gate.

#### Scenario: Fix after the gate

- **WHEN** a lane fixes review findings after its full gate passed
- **THEN** the next handoff runs the gate again on the changed revision

#### Scenario: Verdict-only round

- **WHEN** a review round returns a verdict without changing code
- **THEN** no additional full gate is required for that lane
