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

### Requirement: Formatted delivery

Assistant-streamed text and turn completions SHALL be sent with Telegram `parse_mode: HTML`. The
bridge SHALL escape `&`, `<`, and `>` in plain text and convert only `**bold**`/`__bold__` to `<b>`,
`*italic*`/`_italic_` to `<i>`, backtick spans to `<code>`, fenced blocks to `<pre>`, `~~strike~~` to
`<s>`, and `[label](url)` to an anchor when the URL is HTTP(S). Every other construct SHALL remain
literal. Approval, question, and notice messages MUST NOT be formatted. The configured
`maxTextChars` SHALL limit the visible text, not the added HTML tags. If Telegram rejects the entity
markup, the message SHALL be retried once as plain text with the tags stripped.

#### Scenario: Assistant Markdown becomes entities

- **WHEN** an assistant message contains bold, inline code, a fence, italic, strike, and an HTTP link
- **THEN** the Telegram send carries the corresponding HTML entities and `parse_mode: HTML`

#### Scenario: Literal HTML stays literal

- **WHEN** assistant text contains a literal `<b>` tag or an ampersand
- **THEN** the message displays the escaped characters rather than parsing them as entities

#### Scenario: Entity rejection falls back once

- **WHEN** Telegram rejects the formatted message with a parse-entities error
- **THEN** one plain-text retry carries the visible text with the tags stripped

#### Scenario: Actionable messages stay unformatted

- **WHEN** the bridge sends an approval, question, or notice
- **THEN** that send has no `parse_mode`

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
