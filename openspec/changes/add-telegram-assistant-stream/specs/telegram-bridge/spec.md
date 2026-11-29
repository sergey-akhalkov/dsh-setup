# Spec Delta

## Purpose

Delivers DSH session notifications and remote control through one private Telegram forum group
with a topic per session.

## ADDED Requirements

### Requirement: Assistant text streaming

For a root session, every `assistant/message` event with string text blocks SHALL forward their
joined, trimmed text as one new message in the session's topic while the turn runs. Each assistant
message MUST be forwarded at most once, identified by its message identity; an ID-less event uses its
sequence in a distinct namespace. Tool-call, tool-result, command, and reasoning content MUST NOT be
forwarded.

#### Scenario: Each assistant message is forwarded once

- **WHEN** a turn produces two assistant text messages and then ends
- **THEN** the topic receives exactly those two messages in event order

#### Scenario: Duplicate event is ignored

- **WHEN** the same assistant message event is observed twice
- **THEN** one Telegram message is sent for that message

#### Scenario: Repeated identity before turn end is not re-sent

- **WHEN** a turn observes message A, message B, and message A again before it ends
- **THEN** the topic receives A and B once each and the completion sends no third message

#### Scenario: Tool and reasoning payloads stay private

- **WHEN** an assistant message contains text, a tool call, reasoning, and more text
- **THEN** one message carries the two text blocks in order and no tool or reasoning payload

#### Scenario: Identity namespaces do not collide

- **WHEN** an ID-less event at sequence 7 and a message with the explicit id `seq:7` are observed
- **THEN** both are forwarded as distinct messages

#### Scenario: Archived session stops streaming

- **WHEN** a session's topic is archived and the session later emits assistant text
- **THEN** no message is sent for it

### Requirement: Streaming delivery limits

A streamed message SHALL use the same `maxTextChars` trimming and audience gate as a completion, and
SHALL consume one message from the group rate budget. A send and each retry MUST resolve an active,
unarchived topic mapping; an ineligible mapping cancels the send instead of falling back to the
General topic.

#### Scenario: Oversized assistant message is trimmed

- **WHEN** one assistant text message exceeds the configured cap
- **THEN** its forwarded message is trimmed and marked like a completion

#### Scenario: Every streamed message costs one rate-budget slot

- **WHEN** a turn streams several assistant messages
- **THEN** each message occupies one slot of the shared group queue

#### Scenario: Topic replacement is honored

- **WHEN** the topic's thread was replaced before the queued assistant message is dispatched
- **THEN** the message is sent to the replacement thread

#### Scenario: Archived while queued is cancelled

- **WHEN** a queued assistant message's topic is archived before dispatch
- **THEN** the message is not sent to the archived thread

#### Scenario: Archived during a retry is cancelled

- **WHEN** a retry waits and the topic mapping stops being active
- **THEN** the retry is cancelled and no message is sent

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

### Requirement: Streaming under suspension

Delivery eligibility SHALL be checked when the assistant event arrives. A message observed while
delivery is suspended MUST be refused immediately, recorded for its turn, and warned about even when
the session has no topic; it MUST NOT be queued. A send refused at dispatch, or when the first topic
lookup returns no thread, SHALL be recorded the same way. Refused text MUST NOT be replayed after
delivery resumes.

#### Scenario: Suspension at arrival is explicit

- **WHEN** an assistant text message arrives while delivery is suspended and the session has no topic
- **THEN** it is not sent, one warning is recorded, and it is not replayed after resume

#### Scenario: Suspension at dispatch is recorded

- **WHEN** the gate closes after arrival but before the queued send dispatches
- **THEN** the refused send is recorded and the turn-end completion does not replay it

#### Scenario: Gate closes before the first topic lookup

- **WHEN** the gate closes between arrival and the handler's first topic lookup, so no thread returns
- **THEN** the message is recorded as refused with a warning and is not replayed after resume

#### Scenario: Resume immediately before turn end sends nothing

- **WHEN** a message is refused while suspended and the turn ends right after resume
- **THEN** the completion sends no message for that refused identity

### Requirement: Ambiguous send outcomes

A send that fails with a forbidden error or whose transport outcome is unknown after a network timeout
SHALL be recorded for its turn as refused or uncertain respectively, and warned about. Neither a
duplicate event nor the turn-end completion MUST resend such an identity.

#### Scenario: Forbidden send is refused

- **WHEN** a send fails with a 403 and the group rights return before the turn ends
- **THEN** the completion sends no message for that refused identity

#### Scenario: Unknown transport outcome is not resent

- **WHEN** a send fails with a network timeout that may have reached Telegram
- **THEN** the identity is recorded as uncertain with a warning, and neither a duplicate event nor the
  completion resends it

## MODIFIED Requirements

### Requirement: Completion and error notifications

A completed root-session turn MUST NOT send a completion message whose final assistant message
identity was already delivered, refused, or left with an uncertain transport outcome during the turn.
Otherwise it SHALL send at most one new message in its topic with the final assistant text, bounded to
the configured cap and marked when trimmed, and SHALL keep the established fallback when the turn has
no assistant text. An error SHALL send one message naming the session, and a paired `agent/error` and
turn-end error MUST produce one message.

#### Scenario: Delivered final text is not repeated

- **WHEN** a root session streams its final assistant text and then completes the turn
- **THEN** no additional completion message repeats that message

#### Scenario: Refused final text is not replayed

- **WHEN** the final assistant message was refused while delivery was suspended and the turn completes
- **THEN** no completion message sends that text after resume

#### Scenario: Uncertain final text is not resent

- **WHEN** the final assistant message had an unknown transport outcome and the turn completes
- **THEN** no completion message resends that text

#### Scenario: Turn without text still notifies

- **WHEN** a root session completes a turn without assistant text
- **THEN** one fallback completion message marks the turn in its topic

#### Scenario: Oversized completion is trimmed

- **WHEN** the final text exceeds the configured cap
- **THEN** it is trimmed and marked

#### Scenario: Paired failure is one message

- **WHEN** `agent/error` and a turn-end error report the same turn
- **THEN** one error message is sent
