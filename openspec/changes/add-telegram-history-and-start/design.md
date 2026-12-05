# Design

## Context

See `proposal.md` — Why. The bridge observes root sessions through `session/event`, creates one forum
topic lazily, and sends every outbound message through one shared group queue. `TopicManager` persists
a `TopicRecord`; `StateStore` writes the whole state atomically; `SessionObserver` serializes
per-session events through a private queue; `Bridge.selectSession` links a topic when the owner picks
a session. The Host exposes `session/created` for new root and child sessions, `sessions.get` for a
live session, and `sessionQuery.inspectSession` for a cold stored log. Existing topics have no
history cutoff, so the new fields need an additive migration.

## Goals / Non-Goals

**Goals:**

- One General-topic notice per new root session with an Open action; no topic at start.
- Import the eligible prior conversation on selection, idempotently, on the shared queue.
- Keep the lazy-topic rule and the existing at-most-once outbound behavior.

**Non-Goals:**

- No automatic import when the first live content creates a topic; the live reply stays first.
- No `/history` command, no media, no tool calls, results, reasoning, or commands in the import.
- No backfill for topics created before this change.
- No new session-creation path; `/new` stays the only one.

## Decisions

### 1. The start notice uses `session/created`

`index.ts` subscribes to `session/created` and calls a new `Bridge.sessionStarted(session)`. The
handler filters `isRootSession`, an active bridge with delivery enabled, the workspace archive set, and
a missing `topics.record`. It sends one notice in the General topic with the title (or `Untitled`) and
one inline button whose callback data is `sel:<sessionId>`, the existing selection action. The
callback path needs no new kind. An in-memory set deduplicates the normal single emission; the notice
is not replayed after a restart, consistent with the other memory-only outbound notices.

`/new` is the one bridge-created session: `createNewSession` sets a `creatingNewSession` flag before
`sessionController.create` and clears it in `finally`; `sessionStarted` skips while the flag is set so
the command confirmation stays the only new-session message. A session created by another client in
that short window stays unnotified; it is rare and loses no data.

The notice is sent with `outbox.send(undefined, …)` so it lands in General, and the button goes
through `classifyCallback` to `selectSession`. The title may still be `Untitled` at creation; the
topic is named when it is created, and the quiet rename path updates it later.

### 2. Cutoff, watermark, and source

- Add `historyCutoffSeq` to `TopicRecord` as an exclusive bound: the import sends events with
  `seq < historyCutoffSeq`. `TopicManager.ensure` and `ensureNew` accept it and persist it only when
  the record is created; an existing record keeps its stored cutoff.
- Add `historyImportedSeq` to the bridge state per session, with a claim method that advances it
  before a send. The watermark is per session, not per topic: a recreated topic must not re-import
  messages already delivered, and a deleted old topic is not backfilled again.
- Cutoff values: a selection uses the latest event sequence plus one (import everything through now);
  a live trigger (owner echo, `turn/start`, or the first assistant message) uses the trigger event
  sequence (import only what precedes the live message, which the live path owns); `/new` uses `0`
  (the idea is live and the history is empty). A topic created before this change has no cutoff and
  defaults to `0`, so it never duplicates messages that are already in it.
- If the record exists, `selectSession` uses the record's cutoff, not the newly computed one; a
  selection after a live-created topic therefore imports only the pre-trigger history.
- Resolve the events from `sessions.get(sessionId)?.snapshotEvents()` when the session is live, else
  from `sessionQuery.inspectSession(sessionId, (session) => session.snapshotEvents())`. A missing
  query or a read failure warns once and leaves the confirmed topic in place; the next selection
  retries above the watermark.

### 3. Import content, order, and durability

The import reuses the live parsers and formatters: `ownerPromptMessageOf` for direct owner prompts
with string text (bridge-origin identities are skipped) and `assistantTextMessageOf` for assistant
text. Each owner prompt becomes one `<blockquote>You: …</blockquote>` message; each assistant text
message uses the existing HTML formatting and split rules. Tool calls, results, command payloads,
reasoning, commands, question replies, and non-direct sources are skipped. The import sends no
completion, error, or fallback notices.

`Bridge.selectSession` creates or links the topic, computes the cutoff, sends the `Session linked`
confirmation, then enqueues the import on the session's `SessionObserver` queue so live events for
that session wait behind it. The import loop advances `historyImportedSeq` before each send, then
sends; a crash may skip the remaining events but never repeats a delivered one. An owner prompt also
claims the owner-echo watermark with its sequence, so a later duplicate observation is not echoed
again. Skipped events advance the watermark without a send, so a retry does not rescan them. The
shared group budget applies to every imported message.

Live-created topics record the cutoff from the trigger event and do **not** import. A later
selection through the start notice or `/sessions` imports the prior history only, because the live
messages are above the cutoff. This keeps the first live reply immediate and avoids a duplicate of the
trigger.

### 4. State migration and retirement

The new fields are additive and need no state-version bump. The loader accepts a non-negative integer
cutoff on a topic and a non-negative integer import watermark per session, and ignores invalid
values. A retired session mapping removes its import watermark together with the owner-echo watermark;
a binding reset clears both. The archived-topic cap keeps the cutoff with its record. Old topics load
with no cutoff and behave as cutoff `0`; old sessions load with no import watermark and behave as `0`.

## Risks / Trade-offs

- A long import occupies the shared group budget and delays other topics → the import is explicit
  (selection only), the confirmation is sent first, and the rate limit is the same one every send
  uses. A cap is deliberately not added because the request is the full conversation; the owner can
  wait or select later.
- Imported messages appear at the bottom of the topic, after newer live messages → inherent to
  Telegram; no in-place insertion is possible. The import is a continuation copy, not a replay in
  place.
- A `/new` session can race the suppression flag → a GUI session created during that window is not
  announced. It loses no message and the next selection still works.
- Existing topics get no backfill → avoids duplicating messages that are already in them. Backfill
  starts with topics created after the change.
- A failed cold-session history read leaves the topic linked but empty of history → one warning; the
  next selection retries from the durable watermark, and the stored log remains the source of truth.
- The start notice is memory-only → a restart may miss one, like the other outbound notices; no
  durable queue is added.

## Migration Plan

1. Deploy the plugin change; the state file gains the two fields on the first write after a selection.
2. Restart or reload the host; old state loads with cutoff `0`, and existing topics are unchanged.
3. New sessions send the General notice; a selection imports history for topics created after the
   change.
4. Rollback is a version downgrade; older code ignores the additive fields and the previously
   linked topics keep routing.
5. The machine-local `instanceId` remains a prerequisite: while it is missing the bridge is inert and
   none of this is observable.

## Open Questions

- Whether a `/history` command is needed for topics created before this change is deferred. The
  selection path covers every new topic; the old topics stay without backfill by design.
