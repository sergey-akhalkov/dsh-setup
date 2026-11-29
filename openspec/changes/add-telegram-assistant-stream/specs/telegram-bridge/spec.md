# Spec Delta

## Purpose

Delivers DSH session notifications and remote control through one private Telegram forum group
with a topic per session.

## ADDED Requirements

### Requirement: Assistant text streaming

For a root session, every `assistant/message` event that carries assistant text SHALL forward the
text blocks, joined in order, as one new message in the session's topic while the turn runs. Each
assistant message MUST be forwarded at most once, identified by its message identity. Tool-call
blocks, tool results, and command events MUST NOT be forwarded.

#### Scenario: Each assistant message is forwarded once

- **WHEN** a turn produces two assistant text messages and then ends
- **THEN** the topic receives exactly those two messages in event order

#### Scenario: Duplicate event is ignored

- **WHEN** the same assistant message event is observed twice
- **THEN** one Telegram message is sent for that message

#### Scenario: Tool payloads stay private

- **WHEN** a turn emits an assistant message with only a tool-call block, then a tool result and a
  command event, then an assistant text message
- **THEN** no Telegram message carries the tool or command payload and only the text message is
  forwarded

#### Scenario: Archived session stops streaming

- **WHEN** a session's topic is archived and the session later emits assistant text
- **THEN** no message is sent for it

### Requirement: Streaming delivery limits

A streamed assistant message SHALL use the same topic resolution, audience gate, group rate budget,
and `maxTextChars` trimming as a completion.

#### Scenario: Oversized assistant message is trimmed

- **WHEN** one assistant text message exceeds the configured cap
- **THEN** its forwarded message is trimmed and marked like a completion

#### Scenario: Topic replacement is honored

- **WHEN** the topic's thread was replaced before the queued assistant message is dispatched
- **THEN** the message is sent to the replacement thread

### Requirement: Streamed completion suppression

A completed turn MUST NOT send a completion message that repeats the last assistant text already
forwarded during the turn. A turn whose final assistant text is absent SHALL keep the established
fallback completion.

#### Scenario: Completion does not repeat streamed text

- **WHEN** a root session streams its final assistant text and then completes the turn
- **THEN** no additional completion message repeats that text

#### Scenario: Turn without text still notifies

- **WHEN** a root session completes a turn without assistant text
- **THEN** one fallback completion message marks the turn in its topic

### Requirement: Streaming under suspension

When delivery is suspended, the outbox MUST refuse a streamed assistant message and the observer
SHALL warn. Refused text MUST NOT be replayed after delivery resumes.

#### Scenario: Suspension is explicit, not silent

- **WHEN** delivery is suspended while an assistant text message arrives
- **THEN** the message is not sent, a warning is recorded, and the bridge does not replay it after
  delivery resumes
