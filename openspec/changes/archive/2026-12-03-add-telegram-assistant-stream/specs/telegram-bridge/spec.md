# Spec Delta

## Purpose

Delivers DSH session notifications and remote control through one private Telegram forum group
with a topic per session.

## ADDED Requirements

### Requirement: Assistant text streaming

For a root session, every `assistant/message` event with string text blocks SHALL forward their
joined text in the session's topic while the turn runs, as one or more ordered messages when it
exceeds the per-part budget. Each assistant message MUST be forwarded at most once, identified by its
message identity; an ID-less event uses its sequence in a distinct namespace. Tool-call, tool-result,
command, and reasoning content MUST NOT be forwarded.

#### Scenario: Each assistant message is forwarded once

- **WHEN** a turn produces two assistant text messages that each fit one part and then ends
- **THEN** the topic receives exactly those two messages in event order

#### Scenario: Duplicate event is ignored

- **WHEN** the same assistant message event is observed twice
- **THEN** its ordered message(s) are sent once for that identity

#### Scenario: Repeated identity before turn end is not re-sent

- **WHEN** a turn observes message A, message B, and message A again before it ends
- **THEN** the topic receives A and B once each and the completion sends no third message

#### Scenario: Tool and reasoning payloads stay private

- **WHEN** an assistant message contains text, a tool call, reasoning, and more text
- **THEN** the two text blocks arrive in order and no tool or reasoning payload is sent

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

#### Scenario: Overlapping turns stay independent

- **WHEN** turn one and turn two are both open, turn two ends first, and turn one then ends
- **THEN** turn two's activity is cleared on its own end, and turn one's completion is still sent
  exactly once below the watermark

#### Scenario: Older turn end syncs a title

- **WHEN** an older turn ends while a newer turn is still open and the host supplied a new title
- **THEN** the title edit uses the newer turn's working marker

### Requirement: Streaming delivery limits

A streamed message SHALL use the audience gate and SHALL consume one rate-budget slot per ordered
part. Forwarding SHALL start when the assistant event arrives, not when the turn ends, and SHALL be
delivered as group slots allow. A parse-entities plain-text fallback SHALL reserve its own group slot.
A send and each retry MUST resolve an active, unarchived mapping; an ineligible mapping cancels the
send instead of falling back to the General topic.

#### Scenario: Every streamed message costs one rate-budget slot

- **WHEN** a turn streams several assistant messages, or one message over the cap
- **THEN** each message and each split part occupies one slot of the shared group queue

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

#### Scenario: Registry-archived dispatch is rejected

- **WHEN** the workspace registry says the session is archived as a send dispatches
- **THEN** the resolver returns no thread and the send is cancelled

#### Scenario: Known-archived session consumes no slot

- **WHEN** a session is already known archived and emits assistant text
- **THEN** nothing is sent and no group slot is reserved before the resolver cancels

#### Scenario: Failed mapping cancels a queued retry

- **WHEN** a retry waits and the mapping becomes failed while keeping its numeric thread id
- **THEN** `currentThreadId` resolves nothing, the send resolves cancelled, and exactly one attempt
  reached Telegram

### Requirement: Formatted delivery

Assistant-streamed text and turn completions SHALL be sent with Telegram `parse_mode: HTML`. Plain
`&`, `<`, and `>` SHALL be escaped, and only the supported Markdown markers (emphasis, inline code,
fences, strike, HTTP links, and ATX headings) become entities; every other construct SHALL remain
literal. Approval, question, and notice messages MUST NOT be formatted, including an error notice
retained until its topic activates.

#### Scenario: Assistant Markdown becomes entities

- **WHEN** an assistant message contains bold, inline code, a fence, italic, strike, and an HTTP link
- **THEN** the Telegram send carries the corresponding HTML entities and `parse_mode: HTML`

#### Scenario: Literal HTML stays literal

- **WHEN** assistant text contains a literal `<b>` tag or an ampersand
- **THEN** the message displays the escaped characters rather than parsing them as entities

#### Scenario: Actionable messages stay unformatted

- **WHEN** the bridge sends an approval, question, or notice
- **THEN** that send has no `parse_mode`

### Requirement: Markdown headings

ATX headings (`#` through `######`) at the start of a line SHALL render as bold text. The marker run
and an optional closing hash run are removed, inline emphasis and links inside the heading stay
formatted, and the line break is preserved. A `#` that is not followed by a space or tab (such as
`#hashtag`) is not a heading. A heading marker inside a code fence, inline code, an image, or a link
destination SHALL stay literal.

#### Scenario: Heading becomes bold

- **WHEN** assistant text contains `## What to check`
- **THEN** the message carries `<b>What to check</b>` on its own line

#### Scenario: Deep heading becomes bold

- **WHEN** assistant text contains `### Section`
- **THEN** the message carries `<b>Section</b>`

#### Scenario: Hashtag stays literal

- **WHEN** a line starts with `#hashtag`
- **THEN** the line is emitted literally and is not turned into a heading

#### Scenario: Heading inside a fence stays literal

- **WHEN** a line starting with `#` is inside a triple-backtick code fence
- **THEN** the fence body keeps that line literal

#### Scenario: Heading with inline markup

- **WHEN** a heading contains emphasis or an HTTP link
- **THEN** the heading is bold and its emphasis or anchor renders inside it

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

#### Scenario: Nested emphasis works in both orders

- **WHEN** text contains `*outer **bold** tail*` or `**outer *italic* tail**`
- **THEN** each produces correctly nested entities

#### Scenario: Inline code keeps image syntax literal

- **WHEN** inline code contains `![x](https://example.com/i.png)`
- **THEN** the code entity carries that literal text with no placeholder leakage

#### Scenario: Image alt allows balanced brackets

- **WHEN** an image's alt text contains balanced `[` and `]`
- **THEN** the whole image span stays literal

#### Scenario: Malformed links stay literal

- **WHEN** a destination contains whitespace or a non-HTTP scheme
- **THEN** the link syntax stays literal

#### Scenario: Single-line fence keeps its body

- **WHEN** a triple-backtick fence starts and closes on one line
- **THEN** its body is emitted inside the pre entity

### Requirement: Formatted text cap

`maxTextChars` SHALL be the per-part visible-text budget for streamed assistant text and turn
completions, counted in visible Unicode code points. Each part separately SHALL allow up to 4096
visible UTF-16 units. Text over either budget SHALL NOT be trimmed: it SHALL be split into ordered
messages, at a paragraph boundary when one fits, otherwise at a line boundary, otherwise by a hard
split inside a long unbreakable line. A tag, an entity, or a surrogate pair MUST NOT be cut; every
tag open at a split SHALL be closed at the end of that part and reopened at the start of the next.
Every part SHALL use the same group queue, one rate-budget slot per part, and ordinary text MUST NOT
carry the trim marker. A single-message edit, approval, question, or notice that cannot be split keeps
the existing bounded behavior.

#### Scenario: Short label with a long URL survives

- **WHEN** a link's visible label fits the cap but its URL source is longer than the cap
- **THEN** the complete anchor is sent in one part

#### Scenario: Oversized formatted text is split

- **WHEN** the visible formatted text exceeds the cap
- **THEN** it is sent as several ordered messages with no trim marker, each part within the cap

#### Scenario: Split prefers a paragraph boundary

- **WHEN** an oversized text has a paragraph boundary within the cap
- **THEN** the first part ends at that boundary

#### Scenario: Long line is hard-split

- **WHEN** a line alone exceeds the cap
- **THEN** the line is split at a character boundary without cutting a tag, entity, or surrogate pair

#### Scenario: Tags stay balanced across parts

- **WHEN** a split falls inside bold text, a link, or a fence
- **THEN** each part closes the open entity and the next part reopens it

#### Scenario: Each part costs one rate-budget slot

- **WHEN** one assistant message is split into several parts
- **THEN** every part occupies one slot of the shared group queue

### Requirement: Multipart delivery outcomes

A split delivery SHALL report one of three outcomes. **Complete** means every part was accepted and
nothing is retained. **Partial** means a prefix was accepted and a later part failed: the accepted
prefix MUST NOT replay, and a terminal definitive rejection SHALL warn about the accepted count and
MUST NOT retain or replay the undelivered suffix; an unknown outcome MUST report the accepted prefix
only. **Zero** means no part was accepted; the completion MAY be retained once while the topic is not
active, and a suspension refusal MUST NOT retain or replay anything.

#### Scenario: Partial delivery is terminal

- **WHEN** part one is accepted and part two is definitively rejected
- **THEN** the undelivered suffix is not retained or replayed, one warning names the accepted count,
  and a later activation sends nothing more

#### Scenario: Unknown outcome reports the prefix only

- **WHEN** part one is accepted and part two returns a network error
- **THEN** only the accepted prefix is reported and the turn-end completion sends nothing more

#### Scenario: Suspension refuses the whole delivery once

- **WHEN** delivery is suspended before part one and resumes before turn end
- **THEN** the delivery is refused with a warning and the turn-end completion sends nothing

#### Scenario: Complete delivery retains nothing

- **WHEN** every part is accepted
- **THEN** no retained completion exists for that turn and recovery sends nothing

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
turn below the session's closed-turn watermark MUST be ignored. A per-turn decision SHALL let an
interleaved agent error and its turn-end error share one notice; a paired turn-end error MUST remain
one message.

#### Scenario: Suspended agent error is not flushed later

- **WHEN** an agent error arrives while delivery is suspended and its paired turn end follows
- **THEN** one warning is recorded, nothing is sent or retained, and a later resume sends nothing

#### Scenario: Late agent error is ignored

- **WHEN** an agent error for turn one arrives after turns one and two have closed
- **THEN** no additional notice is sent

#### Scenario: Interleaved pairs share one decision

- **WHEN** agent errors and turn ends interleave for two turns
- **THEN** each turn's pair produces exactly one notice and no later resume replays either

### Requirement: Title adoption

Every observed root-session event SHALL adopt the current host title on an existing active topic
through the quiet rename path, keeping its working/idle marker; after a reload the running turn SHALL
be recovered from history so an unmatched step never reports idle. A fallback title MUST NOT overwrite
a real one, and an archived session receives no title or marker edit.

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

#### Scenario: Real Session title is preserved

- **WHEN** the host title is `Session timeout investigation`
- **THEN** it is stored and displayed as given, not as `Untitled`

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

#### Scenario: Pending retry without a fresh title

- **WHEN** an adopted title is still unconfirmed and the next event carries no fresh host title
- **THEN** the pending edit is retried on that event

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
and not retained. Otherwise an unavailable topic or gate SHALL retain it per session and turn, with
formatting, drained in turn order exactly once. A later suspension defers an arrival-eligible
completion; a drain with no active resolver keeps its queue head. The activation marker and typing
follow the currently open turn.

#### Scenario: Suspended turn-end completion is refused

- **WHEN** the gate is closed when the turn-end event arrives and delivery resumes before the handler
- **THEN** no completion is sent or retained

#### Scenario: Later suspension defers an eligible completion

- **WHEN** the turn-end arrival was eligible but delivery closes before the handler
- **THEN** the completion is retained and sent once after delivery resumes

#### Scenario: Inactive mapping keeps the queue head

- **WHEN** a drain resolves no active thread for a recoverable mapping
- **THEN** the attempted completion stays at the queue head for a later activation

#### Scenario: Activation keeps a running turn working

- **WHEN** a retained completion flushes while a newer turn is open
- **THEN** the marker and typing remain working, not idle

#### Scenario: Missing topic completion is retained

- **WHEN** the turn ends while delivery is enabled and the session's topic is not yet active
- **THEN** the completion is retained and flushed once the topic activates

#### Scenario: Two retained turns drain in order

- **WHEN** two turns end while the topic is inactive and the topic then activates
- **THEN** their completions are sent once each in turn order

#### Scenario: Suspension between retention and drain defers

- **WHEN** delivery is suspended after a completion is retained and before the topic drains it
- **THEN** nothing is sent, and a resume flush sends it once

#### Scenario: Double 5xx is uncertain

- **WHEN** a send receives an HTTP 504 after the request may have been accepted
- **THEN** the identity is recorded uncertain with one warning, and a duplicate event and the turn-end
  completion resend nothing

## MODIFIED Requirements

### Requirement: Rate-limited delivery

Every send and edit SHALL share a group-wide budget that respects Telegram's group limit of about
twenty messages per minute and its short-term per-chat spacing, honoring `retry_after`. One
assistant identity over the configured cap SHALL be delivered as one or more ordered messages, one
rate-budget slot per part, and ordinary text MUST NOT carry the trim marker; only a single-message
edit, approval, question, or notice that cannot be split keeps the bounded trim behavior.

#### Scenario: Sustained burst stays within the group limit

- **WHEN** many completions and split parts arrive across topics in one minute
- **THEN** each message and each part occupies one rate-budget slot, spread within the group limit

#### Scenario: 429 is honored

- **WHEN** Telegram answers with a retry delay
- **THEN** the queue waits before the next send

### Requirement: Completion and error notifications

A completed root-session turn with an eligible, unhandled final assistant message SHALL send exactly
one completion in its topic with that final text, split into cap-bounded ordered parts when it
exceeds the budget. It MUST NOT send when that identity was already delivered, refused, or left
uncertain by this observer. A turn without assistant text SHALL keep the established fallback. An
error SHALL send exactly one message naming the session, and a paired `agent/error` and turn-end
error MUST produce one message.

#### Scenario: Completion notifies once

- **WHEN** a root session completes a turn with an eligible final assistant message that this
  observer has not handled
- **THEN** exactly one completion carries that text in its topic

#### Scenario: Oversized text is split

- **WHEN** the final text exceeds the configured cap
- **THEN** it is sent as ordered cap-bounded parts with no trim marker

#### Scenario: Oversized text is trimmed

- **WHEN** a single-message edit, approval, question, or notice exceeds the configured cap and cannot be split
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
