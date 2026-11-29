# Design

## Context

The `telegram-bridge` capability is still carried by the open `add-telegram-bridge` change, not by the
main specs. This change stacks on it and can be archived only after it (its delta is ADDED-only); the
two deltas then read together.

See `proposal.md` — Why. The bridge observes `session/event` and today reacts to `turn/start`,
`step/start`, and `turn/end`; the turn-end path reads the last assistant text from
`session.snapshotEvents()` and sends one completion. DSH emits one `assistant/message` event per
completed assistant message with `{ turn, step, message: { id, content } }`, and the content blocks
include text, reasoning, and tool calls. Events are live-only: restoring a stored session does not
replay `session/event`.

## Goals / Non-Goals

**Goals:** each assistant text message reaches its topic exactly once, in order; tool and command
payloads stay out; the completion no longer duplicates what was already said; existing gates and
limits keep applying.

**Non-Goals:** token-by-token streaming, a new Telegram message for reasoning blocks, new
configuration, and durable replay of messages dropped during suspension.

## Risk posture

- **Trusted:** the Host process and the private group, as in `add-telegram-bridge`.
- **Exposure:** only assistant text blocks are forwarded. Tool-call arguments, tool results, and
  command payloads stay local; that is the reason to parse content blocks instead of forwarding the
  event.
- **Data loss:** a text message dropped while delivery is suspended is not replayed, matching the
  existing completion behavior; the observer logs a warning instead of dropping it silently.
- **Rate budget:** one message per assistant message is more volume than one per turn. The shared
  outbox queue already paces the group and honors `retry_after`; no extra throttle is added.
- **Mis-delivery:** unchanged topic resolution and audience gate.

## Decisions

### 1. Parse text blocks from the assistant message event

`assistant/message` carries the complete assistant message, not chunks. The observer extracts the
joined text blocks from `event.data.message.content` and ignores every other block type. A message
with no text blocks (a pure tool call) sends nothing. This is the only place that inspects event
content; `surfaces.ts` owns the parse and the turn-end read reuses it.

### 2. Deduplicate by message identity, per session turn

The event's `message.id` is the identity (the event sequence is the fallback when an identity is
missing). The observer keeps the identities of the current turn's forwarded messages and clears them
when that turn ends, so a repeated event cannot produce a second message and memory stays bounded by
one turn per session. Identity is not persisted: session events are live-only, so a restart cannot
replay an already-forwarded message.

### 3. The completion stays, minus the duplicate

On a completed turn the observer still computes the final assistant text and the existing
"(the turn completed without assistant text)" fallback. If that text equals the last text forwarded
for the turn, the completion is suppressed; otherwise it sends as before. This keeps the completion
signal for a turn that produced no text and preserves the error path unchanged.

### 4. Same outbox and topic resolution as a completion

The streamed text goes through `outbox.sendResolved` with the live topic lookup at dispatch, so a
missing-thread replacement is honored, the audience gate and group rate budget apply, and trimming
uses `maxTextChars`. The observer warns when the outbox refuses a send during suspension; it never
bypasses the gate. The topic is ensured on every observed event, so an archived session yields no
thread and no streamed send.

### 5. Ordering

The observer's event tail and the outbox FIFO both preserve order: the turn's working rename and
typing precede the assistant messages, and the idle rename is queued after the last assistant
message of the turn. A test asserts the message order and that the idle rename lands after them.
