# Spec Delta

## ADDED Requirements

### Requirement: Progress-aware reset budget

A completed tool call after a reset SHALL restore the session reset budget when the configured reset
limit is positive. The per-turn intervention budget is not restored mid-turn; the follow-up turn starts
with a fresh one. A clean turn SHALL clear both. Only consecutive resets without a completed tool call
MUST count toward the final stop.

#### Scenario: A completed tool call restores the budget

- **WHEN** the model completes a tool call after a reset, the configured reset limit is positive, and
  the model then repeats the line while the turn's notice limit is spent
- **THEN** the guard resets the turn instead of reaching the final stop

#### Scenario: A same-step tool call restores the budget

- **WHEN** a repetition follows a completed tool-call block in the same step, the configured reset
  limit is positive, the reset budget is spent, and the notice limit is spent
- **THEN** the guard resets the turn instead of final-stopping it

#### Scenario: A result that settles before the step end

- **WHEN** a repetition is detected during an open tool call with both budgets spent, the configured
  reset limit is positive, and the call's result settles before `step/end`
- **THEN** the step-end decision is a reset with one follow-up, not a final stop

#### Scenario: A clean turn still clears the budget

- **WHEN** a turn ends with no detection
- **THEN** the next turn starts with the full intervention and reset budgets

## MODIFIED Requirements

### Requirement: Bounded escalation and automatic turn reset

The guard SHALL bound interventions per turn. After the configured number, it SHALL reset the turn
without user action at the step-end boundary, after the step's tool calls and results settle: cancel
with a hook cause and start a follow-up turn whose reset notice restates the state and asks for the
next concrete action. It MUST stop resetting after the configured budget of resets without a completed
tool call and leave a clear stop reason.

#### Scenario: Intervention limit resets the turn

- **WHEN** a turn reaches the configured intervention limit without recovery
- **THEN** the guard waits for the step-end boundary, cancels the turn, and a follow-up turn starts
  with the reset notice

#### Scenario: A completed tool call survives the reset

- **WHEN** the intervention limit is reached after a tool call completed and its result was committed
- **THEN** the reset does not discard that call or result, and the follow-up turn starts from the
  settled history

#### Scenario: Reset limit stops the retries

- **WHEN** the configured number of resets without a completed tool call is reached and the loop
  persists
- **THEN** the guard stops the turn with a reason that names the repeated line, the limits, and the
  absence of a completed tool call

#### Scenario: Zero reset limit stops the turn

- **WHEN** `maxResetsPerSession` is 0, the notice limit is spent, and a repetition follows a completed
  tool call
- **THEN** the guard final-stops the turn with a reason that says turn resets are disabled and starts
  no follow-up

#### Scenario: Recovery ends the escalation

- **WHEN** the model takes a constructive step after a cut and does not repeat the line
- **THEN** the guard does not escalate for that turn

### Requirement: Reset boundary preserves user input

The guard MUST reset only at the step-end boundary, after the step's tool calls and results settle.
It MUST NOT cancel from `agent/pre-step`. At that boundary it cancels with `keepInbox`, then defers
its inbox writes (its own notice removal and the follow-up) until the step-end session-event
publication unwinds; it MUST NOT mutate an inbox inside that callback. User messages MUST be delivered
exactly once.

#### Scenario: Queued user steering survives

- **WHEN** user steering is pending alongside the guard's recovery notice and the intervention limit
  is reached
- **THEN** the guard removes only its own notice, keeps the user message, and the follow-up turn
  delivers it exactly once

#### Scenario: Every step has a completed tool call

- **WHEN** every response contains a completed non-concluding tool call before repeated reasoning and
  the configured reset limit is positive
- **THEN** the step-end boundary still triggers the reset, and the completed tool call restores the
  reset budget so the unproductive final-stop limit is not reached

#### Scenario: Follow-up starts after publication

- **WHEN** the reset fires at the step-end event
- **THEN** the follow-up insertion happens after the session-event publication unwinds and starts
  exactly once

#### Scenario: No pre-step cancellation

- **WHEN** the intervention limit is reached before a step
- **THEN** the guard lets the step run and does not cancel before its messages are admitted

### Requirement: No tool or prompt side effects

The guard MUST NOT modify tool arguments or results, register a system-prompt section, or ship a
Client interface. It MAY observe that a tool call completed through the session event, but MUST NOT
read, persist, or modify the tool's arguments or result. Otherwise it acts only on model output and
the agent steering, cancellation, and follow-up APIs.

#### Scenario: Tool data is untouched

- **WHEN** the guard runs during a turn with tool calls
- **THEN** every tool call argument and result is byte-identical to the model's and tool's own value

#### Scenario: Completion is observed, not read

- **WHEN** a tool result settles for the guarded session
- **THEN** the guard records only that a call completed and reads no argument or result content

#### Scenario: No prompt or Client contribution

- **WHEN** the guard is installed
- **THEN** it adds no system-prompt text, no Client bundle, and no UI registration
