# Spec Delta

## ADDED Requirements

### Requirement: Early lane-assignment steer

The engine SHALL evaluate the owned lane-assignment gate at the first task tick of a root implementation turn that a successful `write`/`edit` observation attributes to the turn and the host retains beyond its bounded buffer, before the turn close, and SHALL steer at most once for that turn. A task checked only through a shell command retains no such tick, so it is not this trigger and the close gate keeps its existing evidence. The turn-close evaluation SHALL remain unchanged. The early evaluation SHALL reuse the close gate's evidence, payload, and session assignments but MUST NOT prune lane decisions or the persisted note, SHALL NOT run for a subagent turn, and SHALL NOT hold or block the turn.

#### Scenario: Early steer before the close

- **WHEN** the owned lane-assignment gate refuses at a root turn's first checked task
- **THEN** the engine steers with that gate's payload at the next pre-step, before the close, and the turn continues running

#### Scenario: One early steer per turn

- **WHEN** the early steer has already been sent for a turn
- **THEN** later ticks in the same turn send no second early steer, and the close gate still evaluates

#### Scenario: Retained tick survives observation eviction

- **WHEN** the turn's tick is older than the bounded observation buffer by the time the next pre-step runs
- **THEN** the retained tick still triggers the early evaluation, and a steer is sent only if the owned gate still refuses

#### Scenario: Early evaluation preserves close evidence

- **WHEN** the early evaluation runs while a current note covers a completed lane
- **THEN** the early evaluation does not prune the lane decision or delete the note, and the close-time progress gate still allows the turn

#### Scenario: Mixed ownership stays silent

- **WHEN** the unassigned lanes include one without owned paths
- **THEN** the owned gate fails open, no early steer is sent, and the turn continues

#### Scenario: No tick, no early steer

- **WHEN** a turn changes implementation files but checks no task
- **THEN** the early steer is not sent, and the close gate keeps its existing evidence

#### Scenario: A shell-only tick stays silent

- **WHEN** a root turn checks a task only through a shell command, so the turn retains no `write`/`edit` tick
- **THEN** no early steer is sent, and the close gate keeps its existing evidence

#### Scenario: Subagent turn is silent

- **WHEN** a subagent turn checks a task or changes implementation files
- **THEN** no early steer is sent

#### Scenario: A stopped turn sends nothing

- **WHEN** the turn aborts before the steered message is claimed
- **THEN** the engine removes the message from the inbox and sends no further early steer for that turn

#### Scenario: Fail open on an unreadable plan

- **WHEN** the plan is unreadable, the parity report is uncertified, or the evaluation throws
- **THEN** no early steer is sent and the turn continues

#### Scenario: A rejected evaluation continues the turn

- **WHEN** the early evaluation rejects
- **THEN** the listener records the error, sends no steer, and the pre-step continues exactly once
