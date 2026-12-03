# Design

## Context

`add-telegram-bridge` archives before this change, so its `telegram-bridge` spec is the base and this
delta MODIFIES its "Completion and error notifications" and "Rate-limited delivery" requirements.
The bridge observes `session/event` and reacts to `turn/start`, `step/start`, and `turn/end`; the
turn-end path reads the last assistant text from `session.snapshotEvents()` and sends one completion.
DSH emits one `assistant/message` event per completed assistant message with `{ turn, step, message:
{ id, content } }`, and the content blocks include text, reasoning, and tool calls. Events are
live-only: restoring a stored session does not replay `session/event`.

## Goals / Non-Goals

**Goals:** each assistant text message reaches its topic exactly once, in order; tool and command
payloads stay out; a completion never repeats a message this turn already delivered or refused;
assistant text renders as the supported Telegram HTML subset; the topic title tracks the live host
title with an `Untitled` fallback; existing gates, topic eligibility, and limits keep applying.

**Non-Goals:** token-by-token streaming, a new Telegram message for reasoning blocks, new
configuration, and durable replay of messages dropped during suspension or after a reload.

## Risk posture

- **Trusted:** the Host process and the private group, as in `add-telegram-bridge`.
- **Exposure:** only assistant text blocks are forwarded. Tool-call arguments, tool results, and
  command payloads stay local; that is why the observer parses content blocks instead of forwarding
  the event. A text block whose `text` is not a string is skipped.
- **Data loss:** a text message refused while delivery is suspended, refused with a 403, or left with
  an uncertain transport outcome (network or ambiguous 5xx) is dropped with a warning and is never
  replayed, including by the turn-end completion for that identity. No durable replay exists; an
  uncertain outcome prefers a lost message over a duplicate.
- **Reload limit:** the handled-identity state lives in memory for one observer lifetime, so after a
  mid-turn reload the turn-end completion may repeat the final text once — including text delivered,
  refused, or left uncertain before the reload. The inbound journal and topic mappings are durable;
  the outbound queue and handled identities are not.
- **Rate budget:** each streamed assistant message, and each part of a message split over the cap, is
  one message against the group budget (about twenty per minute); forwarding starts at the assistant
  event and delivery is ordered as group slots allow, so a short turn can end while its text still
  waits. No extra throttle is added. A gate close or an inactive mapping between parts keeps the
  delivered parts and cancels the rest, so a split is never replayed from its first part.
- **Mis-delivery:** topic resolution at dispatch requires an active, unarchived mapping, so a queued
  message or retry is cancelled instead of reaching an archived thread or the group's General topic.
  The audience gate is unchanged.
- **Markup:** Telegram's HTML parser is the formatting trust boundary. Every plain character is
  escaped before any supported marker becomes an entity, unsupported Markdown and literal HTML stay
  literal, and an entity rejection falls back once to stripped plain text. Actionable messages never
  carry `parse_mode`.
- **Titles:** a later real host title replaces a stored fallback or an earlier real title; a missing,
  empty, or legacy `Session ...` title never overwrites a real one, and an archived topic is never
  renamed.

## Decisions

### 1. Parse text blocks from the assistant message event

`assistant/message` carries the complete assistant message, not chunks. The observer extracts the
text blocks whose `text` is a string, joins them in block order, and ignores every other block type.
A message with no usable text (a pure tool call, or object-valued text) sends nothing. `surfaces.ts`
owns the parse, the turn-end read reuses it, and both identity namespaces are prefixed (`id:` for a
message id, `seq:` for the event fallback) so an explicit `seq:7` id cannot collide with an ID-less
event at sequence 7.

### 2. Deduplicate and refuse by identity, per session turn

The observer keys each turn's identity state by session and turn, so a second turn cannot overwrite a
first turn whose send is still pending. Each entry keeps three sets: delivered messages, messages
refused while delivery was closed (including a 403 and a first topic lookup that runs gated), and
messages whose send outcome is unknown after a network failure or an ambiguous 5xx. Delivery
eligibility is checked when the assistant event arrives and again before the handler awaits the first
topic lookup, so a message observed while suspended is refused with a warning even when the session
has no topic; the refusal is recorded and the message is never queued. A send that the outbox refuses
at dispatch (suspension begins after arrival) is recorded the same way, and a network or 5xx failure
records the identity as uncertain with a warning instead of throwing. A per-session watermark of the
highest closed turn ignores repeated turn ends and late duplicates for that turn. Only the completed
turn's entry is deleted at its end; nothing is persisted.

### 3. The completion stays, minus any handled identity

On a completed turn the observer reads the final assistant text message (identity and text) and the
existing fallback. If that message identity was delivered, refused, or left uncertain this turn, the
completion is suppressed, even when a repeated identity is not the last text forwarded (A, B, A).
Otherwise exactly one completion sends, and a turn without assistant text keeps the fallback message.
Delivery eligibility is captured when the turn-end event arrives: a suspended arrival refuses the
completion with a warning and keeps the cleanup. A missing topic while delivery is enabled retains the
completion, with its formatting, until the topic activates and then flushes it once. The error path
keeps its single paired message.

### 4. Dispatch and retry require an active mapping

`outbox.sendResolved` resolves the topic at dispatch and before each retry. The resolver returns a
thread only for an active, unarchived mapping; an undefined resolution cancels the send and resolves
the call to `false`, so session text never falls back to the General topic. Without a thread at
arrival the text is still queued through that live resolver, so a topic that activates before the FIFO
slot is not lost; a gated arrival is refused before the lookup instead, and a known-archived session
is skipped before enqueue so its cancelled send reserves no group slot. A mapping that becomes failed
during a retry keeps its numeric thread id but resolves no current thread, so the retry cancels after
its one attempt. The workspace archive registry is consulted before any creation or replacement, so an
evicted mapping never recreates an archived topic. Streamed text goes through the same outbox gate,
group rate budget, and formatting cap as a completion, and a missing-thread replacement is still
honored.

### 5. Ordering

The observer's per-session event queue and the outbox FIFO both preserve order: the turn's working
rename and typing precede the assistant messages, and the idle rename is queued after the last
assistant message of the turn. A test asserts the message order and that the idle rename lands after
them.

### 6. Formatted delivery

Assistant text and turn completions are rendered through one formatter (`format.ts`): plain text is
escaped first and only matched, word-bounded markers become Telegram entities, so literal HTML,
images, intraword underscores, and mismatched delimiters stay literal. ATX headings at a line start
are scanned in the same source-order pass and become `<b>` lines. Links allow balanced parentheses and
a code label renders its label. The visible budget is applied after parsing: a short label with a long
URL survives, and genuinely oversized rendered text is split at paragraph, line, or hard character
boundaries, with open tags closed and reopened per part; each part is one outbox send and one group
slot. The trim marker remains only for single-message sends that cannot be split. A parse-entities
rejection resends the stripped visible text of that part once through the normal group gate, reserving
its own slot. Approval, question, and notice sends pass no format and remain plain: a completion
retained while its topic activates keeps its formatting choice with its text, so an error notice is
flushed plain while a completed-turn text is flushed as HTML.

### 7. Title adoption

Every observed event resolves the current host title and calls `TopicManager.syncTitle`, which updates
an existing active topic through the quiet rename path and keeps its working/idle marker; a missing,
empty, or legacy `Session ...` title never overwrites a real stored title. One helper (`title.ts`)
renders those fallbacks as `Untitled` for creation, retries, renames, notices, and error labels, so a
raw session-id fragment never reaches the group. A queued title edit stays pending until Telegram
accepts it, so an edit skipped while delivery is suspended is retried on the next eligible event and
an idle rename carries the adopted title.

### 8. Reload scope

Handled identities, the outbound queue, and pending title edits are memory only. A mid-turn reload can
therefore repeat the final assistant text once at turn end, including text that was delivered, refused,
or left uncertain before the reload; the inbound journal, offset, and topic mappings stay durable.
This is accepted rather than adding a durable outbound cursor.
