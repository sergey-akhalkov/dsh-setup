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

#### Scenario: Closed turn stays closed

- **WHEN** a turn's end was handled and a late duplicate message or a repeated end arrives
- **THEN** no message and no completion is sent again for that turn

#### Scenario: Older turn end keeps newer activity

- **WHEN** turn two starts while turn one's send is held and turn one then ends
- **THEN** turn two's open state, typing, and working marker remain until turn two ends

### Requirement: Streaming delivery limits

A streamed message SHALL use the audience gate and SHALL consume one message from the group rate
budget. Forwarding SHALL start when the assistant event arrives, not when the turn ends, and SHALL be
delivered as group slots allow. A parse-entities plain-text fallback SHALL reserve its own group slot.
A send and each retry MUST resolve an active, unarchived mapping; an ineligible mapping cancels the
send instead of falling back to the General topic.

#### Scenario: Every streamed message costs one rate-budget slot

- **WHEN** a turn streams several assistant messages
- **THEN** each message occupies one slot of the shared group queue

#### Scenario: A short turn ends while its text waits for a slot

- **WHEN** a turn ends while its streamed text is still queued for a group slot
- **THEN** the text is delivered once and the completion is suppressed behind it

#### Scenario: Plain fallback reserves a slot

- **WHEN** Telegram rejects the formatted message with a parse-entities error
- **THEN** the one plain-text retry waits for its own group slot

#### Scenario: Topic replacement is honored

- **WHEN** the topic's thread was replaced before the queued assistant message is dispatched
- **THEN** the message is sent to the replacement thread

#### Scenario: Recovering topic receives queued text

- **WHEN** no thread exists at arrival but the topic activates before the outbox slot dispatches
- **THEN** the queued text is sent to the newly active thread

#### Scenario: Archived while queued is cancelled

- **WHEN** a queued assistant message's topic is archived before dispatch
- **THEN** the message is not sent to the archived thread

#### Scenario: Archived during a retry is cancelled

- **WHEN** a retry waits and the topic mapping stops being active
- **THEN** the retry is cancelled and no message is sent

#### Scenario: Known-archived session consumes no slot

- **WHEN** a session is already known archived and emits assistant text
- **THEN** nothing is sent and no group slot is reserved before the resolver cancels

#### Scenario: Failed mapping cancels a queued retry

- **WHEN** a retry waits and the mapping becomes failed while keeping its numeric thread id
- **THEN** `currentThreadId` resolves nothing, the send resolves cancelled, and exactly one attempt
  reached Telegram

### Requirement: Formatted delivery

Assistant-streamed text and turn completions SHALL be sent with Telegram `parse_mode: HTML`. Plain
`&`, `<`, and `>` SHALL be escaped, and only the supported Markdown markers become entities; every
other construct SHALL remain literal. Approval, question, and notice messages MUST NOT be formatted,
including an error notice retained until its topic activates.

#### Scenario: Assistant Markdown becomes entities

- **WHEN** an assistant message contains bold, inline code, a fence, italic, strike, and an HTTP link
- **THEN** the Telegram send carries the corresponding HTML entities and `parse_mode: HTML`

#### Scenario: Literal HTML stays literal

- **WHEN** assistant text contains a literal `<b>` tag or an ampersand
- **THEN** the message displays the escaped characters rather than parsing them as entities

#### Scenario: Actionable messages stay unformatted

- **WHEN** the bridge sends an approval, question, or notice
- **THEN** that send has no `parse_mode`

### Requirement: Formatter boundaries

Emphasis SHALL use complete, equal-width delimiter runs with Unicode word boundaries, so identifiers
such as `MAX_TEXT_CHARS`, `**alpha__`, `**alpha*`, and `слово_раз_два` stay literal. Images SHALL stay
literal as a whole span; a code-labeled link SHALL render one anchor with no nested entity; crossed
emphasis MUST NOT emit a crossed entity.

#### Scenario: Mismatched and intraword markers stay literal

- **WHEN** text contains `**alpha__`, `**alpha*`, `*alpha**`, `snake_case_name`, or `MAX_TEXT_CHARS`
- **THEN** those markers are emitted as plain text

#### Scenario: Unicode identifiers stay whole

- **WHEN** text contains `слово_раз_два`
- **THEN** no italic entity splits the identifier

#### Scenario: Images stay literal

- **WHEN** an image span contains emphasis markers in its alt text or URL
- **THEN** the whole image span is emitted literally

#### Scenario: Code-labeled link

- **WHEN** text contains ``[`code`](https://example.com)``
- **THEN** one anchor carries the visible `code` label and the full URL, with no nested code entity

#### Scenario: Balanced parentheses in a URL

- **WHEN** a link target is `https://en.wikipedia.org/wiki/Foo_(bar)`
- **THEN** the anchor carries the complete URL

#### Scenario: Crossed emphasis stays valid

- **WHEN** text contains `**one _two** three_`
- **THEN** the output has balanced entities and no crossed span

### Requirement: Formatted text cap

`maxTextChars` SHALL limit the visible text after markup parsing, so a short label with a long URL
survives. Genuinely oversized formatted text SHALL be trimmed with whole entities preserved and tags
closed in stack order, and marked when trimmed.

#### Scenario: Short label with a long URL survives

- **WHEN** a link's visible label fits the cap but its URL source is longer than the cap
- **THEN** the complete anchor is sent

#### Scenario: Oversized formatted text is trimmed

- **WHEN** the visible formatted text exceeds the cap
- **THEN** it is trimmed, marked, and every opened entity is closed in stack order

### Requirement: Streaming under suspension

Delivery eligibility SHALL be checked at arrival and again before the handler awaits the first topic
lookup; a delivery-generation change between them counts as suspension. A message observed while
delivery is suspended MUST be refused, recorded for its turn, and warned about even without a topic; it
MUST NOT be queued or replayed after resume. A send refused at dispatch or lookup SHALL be recorded the
same way.

#### Scenario: Suspension at arrival is explicit

- **WHEN** an assistant text message arrives while delivery is suspended and the session has no topic
- **THEN** it is not sent, one warning is recorded, and it is not replayed after resume

#### Scenario: Gate closes before the first lookup and reopens before resume

- **WHEN** the gate closes before the handler's first topic lookup and reopens before the handler runs
- **THEN** the message is recorded as refused with a warning and the turn-end completion sends nothing

#### Scenario: Gate toggles between arrival and the handler

- **WHEN** the gate closes and reopens between arrival and the handler's first lookup
- **THEN** the generation change refuses the message with a warning and the completion sends nothing

#### Scenario: Gate closes after the message entered the outbox

- **WHEN** a queued send was enqueued with delivery open and the gate closes before it dispatches
- **THEN** the send is refused with a warning, and reopening before turn end sends nothing for it

#### Scenario: Turns stay isolated while an earlier send is held

- **WHEN** turn one's send is held, turn two's message is refused, delivery resumes, and both ends queue
- **THEN** Telegram receives only turn one's text and no completion replays either turn

#### Scenario: Suspension at dispatch is recorded

- **WHEN** the gate closes after arrival but before the queued send dispatches
- **THEN** the refused send is recorded and the turn-end completion does not replay it

#### Scenario: Resume immediately before turn end sends nothing

- **WHEN** a message is refused while suspended and the turn ends right after resume
- **THEN** the completion sends no message for that refused identity

### Requirement: Ambiguous send outcomes

A send that fails with a forbidden error, a network failure, or an ambiguous HTTP 5xx SHALL be recorded
for its turn as refused or uncertain respectively, and warned about. Neither a duplicate event nor the
turn-end completion MUST resend such an identity.

#### Scenario: Forbidden send is refused

- **WHEN** a send fails with a 403 and the group rights return before the turn ends
- **THEN** the completion sends no message for that refused identity

#### Scenario: Unknown transport outcome is not resent

- **WHEN** a send fails with a network timeout or a 504 that may have reached Telegram
- **THEN** the identity is recorded as uncertain with a warning, a duplicate event makes no second
  attempt, and the completion resends nothing

### Requirement: Error notice eligibility

An agent-error notice SHALL check delivery eligibility at arrival and again before sending; a
suspended notice MUST be refused with one warning and MUST NOT be retained. A late agent error for a
turn below the session's closed-turn watermark MUST be ignored. A paired turn-end error MUST remain
one message.

#### Scenario: Suspended agent error is not flushed later

- **WHEN** an agent error arrives while delivery is suspended and its paired turn end follows
- **THEN** one warning is recorded, nothing is sent or retained, and a later resume sends nothing

#### Scenario: Late agent error is ignored

- **WHEN** an agent error for turn one arrives after turns one and two have closed
- **THEN** no additional notice is sent

### Requirement: Title adoption

Every observed root-session event SHALL adopt the current host title on an existing active topic
through the quiet rename path, keeping its working/idle marker; after a reload the running turn SHALL
be recovered from the session history so an unmatched step never reports idle. A missing or fallback
title MUST NOT overwrite a stored real title, and an archived session MUST NOT receive a title or
marker edit.

#### Scenario: Untitled topic is promoted

- **WHEN** a session's topic was created untitled and the host later supplies a title
- **THEN** the next event renames the topic to the live title with its current marker

#### Scenario: Adoption keeps the idle marker

- **WHEN** a title is adopted and the turn ends before the edit is confirmed
- **THEN** the idle rename carries the adopted title, not the old one

#### Scenario: Reloaded observer keeps the working marker

- **WHEN** a reloaded observer sees a step end for a turn that its session history still shows open
- **THEN** the title edit keeps the working marker

#### Scenario: Workspace archive blocks title edits

- **WHEN** the workspace registry says a session is archived while its stored record is still active
- **THEN** no title or marker edit is sent

#### Scenario: Archived topic is never renamed

- **WHEN** a title change arrives after the topic was archived
- **THEN** the last confirmed title remains stored and no rename is sent

### Requirement: Title normalization and retry

Topic creation, the recorded retry, and every rename SHALL render a missing, empty, or legacy stored
`Session ...` title as `Untitled`. A title edit skipped or failed while delivery was closed SHALL be
retried on the next eligible event, and the stored title SHALL update only after Telegram accepts it.

#### Scenario: Legacy stored title is renamed as Untitled

- **WHEN** a stored topic title is a bare `Session abc12345` fragment
- **THEN** its next quiet rename uses `Untitled`

#### Scenario: Suspended title edit is retried

- **WHEN** a title change is observed while delivery is suspended
- **THEN** the next eligible event applies the edit and only then updates the stored title

### Requirement: Reload scope

Handled-identity suppression SHALL be scoped to one observer lifetime. After a mid-turn reload, a
turn-end completion MAY resend the final assistant text once, including text delivered, refused, or
left uncertain before the reload. Inbound journal entries and topic mappings are durable; the
outbound queue and handled identities are memory only.

#### Scenario: Refused and uncertain text may repeat once after reload

- **WHEN** the observer is replaced mid-turn and the turn then ends
- **THEN** the completion may carry the final text once, including a pre-reload refused or uncertain
  message

### Requirement: Completion delivery eligibility

A completion observed while delivery is suspended at turn-end arrival MUST be refused with a warning
and MUST NOT be retained. A completion whose topic is missing while delivery is enabled SHALL be
retained per session and turn, with its formatting, and drained in turn order exactly once when the
topic activates. A suspension between retention and drain SHALL defer the queue, not drop it; a drain
after delivery resumes SHALL flush it once.

#### Scenario: Suspended turn-end completion is refused

- **WHEN** the gate is closed when the turn-end event arrives and delivery resumes before the handler
- **THEN** no completion is sent or retained

#### Scenario: Missing topic completion is retained

- **WHEN** the turn ends while delivery is enabled and the session's topic is not yet active
- **THEN** the completion is retained and flushed once the topic activates

#### Scenario: Two retained turns drain in order

- **WHEN** two turns end while the topic is inactive and the topic then activates
- **THEN** their completions are sent once each in turn order

#### Scenario: Suspension between retention and drain defers

- **WHEN** delivery is suspended after a completion is retained and before the topic drains it
- **THEN** nothing is sent, and a resume flush sends it once

## MODIFIED Requirements

### Requirement: Completion and error notifications

A completed root-session turn with an eligible, unhandled final assistant message SHALL send exactly
one completion message in its topic with that final text, bounded to the configured cap and marked
when trimmed. It MUST NOT send when that identity was already delivered, refused, or left uncertain by
this observer. A turn without assistant text SHALL keep the established fallback. An error SHALL send
exactly one message naming the session, and a paired `agent/error` and turn-end error MUST produce one
message.

#### Scenario: Completion notifies once

- **WHEN** a root session completes a turn with an eligible final assistant message that this
  observer has not handled
- **THEN** exactly one completion message carries that text in its topic

#### Scenario: Oversized text is trimmed

- **WHEN** the final text exceeds the configured cap
- **THEN** it is trimmed and marked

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

#### Scenario: Paired failure is one message

- **WHEN** `agent/error` and a turn-end error report the same turn
- **THEN** one error message is sent

#### Scenario: Standalone error is one named message

- **WHEN** a turn-end error has no paired `agent/error`
- **THEN** exactly one error message names the session and carries the error
