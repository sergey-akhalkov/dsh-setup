# Design

## Context

See `proposal.md` — Why. The bridge is a Host plugin in the owner's DSH process, using the same
public surfaces as any interactive plugin: `session/event`, `agent/error`, the
`workspace/session-archived` notification, the `user-questions/request` and `approval/request`
waterfalls (registered with `prepend`), `sessionController` (`list`, `state`, `prompt`, `cancel`,
`resolveAgent`), `sessions.flush`, `userQuestions.answer` with a live root agent,
`sessionTitle.get`, and `typertGateway.hasLiveClient()`.

Telegram facts that shape this design: one `getUpdates` consumer per bot; a bot that is a group
administrator receives ordinary group messages, so privacy mode need not be disabled; forum topics
require the bot administrator right to manage topics; `createForumTopic` has no caller-supplied
idempotency key and no topic listing endpoint; text is capped at 4096 characters; edits never
notify; the documented group limit is about twenty messages per minute; `message_thread_id`
identifies the topic in both directions.

## Goals / Non-Goals

**Goals:** a topic per root session; actionable question and approval messages; remote prompt and
stop; one bot per machine; no inbound exposure; inert without configuration.

**Non-Goals:** webhook, media, multiple owners, any change to DSH core.

## Risk posture

- **Trusted:** the Host process, the private group, and the bot token. A compromise is out of scope.
- **Exposure:** session text leaves the machine to Telegram; the owner accepts Telegram as the
  transport. The bridge adds no second disclosure path.
- **Mis-delivery:** guarded by owner-and-group authorization, the bound group id, topic routing, and
  a fresh audience verification before delivery. Content delivered to an unbound chat or a non-owner
  is P0. A forum group's history is readable by a member who joins, and Telegram cannot retroactively
  hide it in forum mode, so the setup makes "owner and bot only" a deployment condition and reports a
  join; the bridge does not claim confidentiality after a join.
- **Data loss:** bridge state is derived routing data; a corrupt or foreign file resets.
- **Accepted P1 budget:** a GUI card left visible after Telegram decided, a lost informational
  message after an unknown send outcome, a duplicate topic after an unknown creation outcome, and a
  brief duplicate of an actionable message.
- **Availability:** a Telegram outage leaves the bridge idle until it recovers.

## Decisions

### 1. Private forum group with one topic per session

A topic is the session's home: its name carries the title and state, notifications land there, and
`message_thread_id` routes a reply to exactly that session. Topics give per-session mute and
separate history. A topic is created lazily — at the start of the session's first root turn, on the
owner's selection of a cold session in the panel, or immediately before the first outbound content
when the session has no live topic — so a session that never runs a turn and never sends content
leaves no
empty topic in the group. Observing a session start, a title, or a `step/start` updates only an
existing topic.

### 2. Long polling with a contiguous offset

`getUpdates` with `timeout=30` and the stored offset. Before the first side effect of a fetched page,
every authorized action on that page — prompt text and target, command, callback — is staged
durably, so Telegram's 24-hour update retention cannot lose a command after a longer outage. The
offset advances only across a contiguous prefix of settled updates, and the journal drain runs before
polling.

Telegram can restart its update numbering after a long quiet period, so the state records the update
stream that produced each staged entry, receipt, cursor, and request identity. A reset opens a new
stream at the first returned id; pending entries from every stream are restored and replayed, and the
polling cursor advances only from the settled prefix of the current stream. The last received update
time survives binding and rebinding, so a quiet week after `/start` is still detected as a reset.

### 3. Notifications are new messages; status edits are quiet

A completed turn sends one new message with the final text (trimmed to the configured cap); errors
send one message. Every other state change edits the topic name with a state icon instead of
sending. Every send and edit that carries session-derived text disables link previews
(`link_preview_options: { is_disabled: true }`), so a URL in a session result never triggers a
Telegram-side fetch. The first live spike verifies that `editForumTopic` is quiet for a group
member.

### 4. Topics are created with a durable in-progress state

`createForumTopic` is called only from the topic manager, and only for the first root `turn/start`, a
first content send, a retained completion, an explicit retry, or a panel selection. The manager
writes `creating` before
the call and `active` with the returned thread id after it. The name is formatted from the title with room
for the state marker and truncated to Telegram's 128-character limit. An unknown outcome (network
loss, host exit) is retried at most once, at the next start or after connectivity recovers in the
same host, and the retry is recorded as consumed before it is issued, so a crash during the retry
cannot produce a third automatic attempt; a second unknown outcome marks the session failed and the
panel offers an explicit retry, so no automatic loop runs. Because Telegram offers no listing or
idempotency key, a duplicate is possible. The guarantee is one authoritative routing destination per
root session, not one physical topic: the state records the authoritative thread, and the
documentation tells the owner to delete the duplicate. A subagent session or fork child never gets a
topic.
Live mappings are never evicted; only archived mappings may be retired at the cap. A missing thread
(`400 message thread not found`) creates one replacement.

### 5. Archive is reconciled from the workspace registry

`session/event` does not fire for an idle archive. The bridge subscribes to
`workspace/session-archived`, checks the archive registry at startup, and checks an inbound topic's
archive status before admitting text. Reconciliation runs before the journal drain and consults the
durable request receipt: an entry that was admitted and flushed is reported as delivered, while one
that was never admitted is terminal, reported as skipped, and lets the offset advance. An archived
topic is renamed with a marker and stops routing; history stays.

### 6. Actionable requests use the waterfall race

`prepend` listeners start `next()` and offer the request in the session's topic independently. Only
a substantive answer, the request's cancellation, the bounded approval wait, or a permanent Telegram
failure with no live GUI client or after a declined client settles it. A connected client that
already declined cannot hold the request. When no eligible Telegram destination exists — the group
is unbound or delivery is suspended — the listener passes the downstream outcome through, including
`NO_PROVIDER`, so a question cannot hang without an answerer.

### 7. Questions resolve in a complete batch

Exactly one single-select question resolves on the press. A custom reply resolves a single-question
call; in a multi-question call a bare reply is refused and the numbered form (one line per question)
is required. A question whose `intent` is an approval presents its required scope detail before any
action button and refuses free text. Multi-select and multi-question calls resolve on a complete
batch. A form that exceeds
both the keyboard and one message's text budget is split across messages with stable numbers and one
call identity. When such a split form contains an approval-intent question, the approval keeps its
button on the last part and the ordinary questions keep the numbered lines; the button decision and
the numbered answers form one complete batch, and a numbered reply that leaves the approval unanswered
is refused. A pending question is answered later only after a passive log check and
`sessionController.resolveAgent`; a closed call leaves the session asleep.

### 8. Inbound routing classifies actionable replies first

Before any prompt admission, a reply to a bridge actionable message is classified: an open question
takes the answer; a settled, expired, or replaced message is consumed with a short notice and never
becomes a prompt, so a late reply cannot resume a session. Every actionable copy carries a call
marker plus its own copy identifier, and only the current copy answers; a reply to a superseded copy
is consumed with a notice, so a lost send response can neither duplicate nor misroute an answer.
Other topic text is a queued prompt for that topic. The General topic is a panel; bare text there sends the picker. Selecting a session
without a topic creates it and links it.

### 9. Journaled admission

Every authorized prompt is journaled with its exact text, resolved DSH session id, target thread,
request id, and the page's next offset as uncommitted. Content is validated before journaling: a
permanently invalid request is consumed once and never blocks the offset. After admission the bridge
flushes the target session; the flush must resolve `true`, and only then does the contiguous offset
prefix advance and the entry retire. A rejection or a `false` result keeps the entry retryable; an
admission refused because the persisted session is absent is terminal and reported, while a refusal
during a transient agent detach keeps the entry because the session still exists. A replay re-admits
the recorded text and id, which DSH deduplicates per session.

### 10. One outbound queue per group

A FIFO per group keeps Telegram's documented limit of about twenty messages per minute, the
short-term per-chat spacing, and `retry_after`; topic-name edits coalesce. New-message notifications
are not merged, because each completion is the content.

### 11. State and binding

`.dsh-setup-telegram.json` holds the bot id (`getMe`), owner id, bound group id, offset,
uncommitted offset, topics (with `creating` and `active` state), pending questions, and the journal.
The group is bound by the owner's `/start` in the configured `chatId` and persisted before any
session content; a different chat cannot rebind it. Startup compares the persisted binding with the
configured `chatId` and suspends delivery before polling, replaying, or sending on a mismatch.
Before delivery is enabled after startup, a rebind, or a suspension lift, the bridge verifies that
the member count is two, that the configured owner is a member, and that the bot is an
administrator; any failed check keeps delivery suspended. On an authorized rebind the old group's
topic mappings, pending questions, queued sends, and journal entries are settled from their durable
receipts — admitted-and-flushed as delivered, never-admitted as skipped — before the new outbox
starts, because thread ids are chat-scoped. A `chat_member` subscription suspends delivery when
anyone else joins, and a `my_chat_member` subscription suspends the outbox when the bot loses
administrator status, because Telegram then stops delivering `chat_member` updates even though
polling and posting may continue; resuming requires fresh audience checks. Membership monitoring has a continuity bound: a poll gap longer than Telegram's
update-retention window invalidates the audience verification, and the outbox stays gated until a
fresh member-count, owner-membership, and bot-administrator check passes. On a binding mismatch the
bridge enters a binding-only polling state: it polls with the stored offset but accepts only the
owner's `/start` in the configured chat, settles old-group journal entries from their receipts, and
passes their offset, so a full old page cannot deadlock the rebind. Live topic mappings are exempt
from the state bounds; only archived mappings, pending questions, and settled journal entries are
bounded. Startup confirms the bot identity before using the stored state and resets routing on a bot
or owner mismatch.

### 12. Security and failure reporting

Only the owner inside the bound group is served; other chats and senders are counted without
content. The bot is an administrator, so Telegram delivers ordinary group messages without a
privacy-mode change; the group must stay invite-only because members can read session content. The
token never appears in logs or fixtures. 401 stops polling once, 403 reports lost group rights, 409
backs off, 429 honors `retry_after`, and network/5xx back off with jitter.

## Risks / Trade-offs

- **Duplicate topic after an unknown creation outcome** → retried once with the retry recorded; a
  second unknown outcome marks the session failed and asks the owner through the panel; a duplicate
  is deleted by the owner while the stored topic stays authoritative.
- **A second member joins the private group** → the `chat_member` subscription suspends delivery
  until the member leaves.
- **Long session titles** → one formatter truncates to Telegram's 128-character limit with room for
  the state marker.
- **Group rate limit** → one group-wide queue at about twenty messages per minute with `retry_after`.
- **Archive of an idle session** → workspace notification, startup reconcile, and an inbound check.
- **Transient agent detach** → retried because the persisted session still exists.
- **4096-character cap** → trim with a marker; oversized forms are split.
- **One consumer per bot** → 409 backs off; one bot per machine is documented.
- **Group membership** → invite-only is documented as a security requirement.
- **Stale audience after a long poll gap** → the verification expires past the retention window and
  delivery stays gated until fresh checks pass.
- **Bot demotion silently stops membership updates** → `my_chat_member` suspends the outbox and
  fresh audience checks gate the resume.
- **Link previews could disclose a session URL** → previews are disabled on every send and edit.

## Migration Plan

The row ships disabled. The owner creates the bot with @BotFather, creates a private forum group
whose only human member is the owner, adds the bot as an administrator with the topic right, and
applies the profile override with `disabled: false`, `token`, `ownerId`, and `chatId`. No
privacy-mode change is needed for an administrator. The owner sends `/start` in the group to bind
it; each machine repeats this with its own bot. A changed `chatId` suspends delivery until the owner
binds the new group. Rollback is disabling the row; the state file is inert.

## Open Questions

None that affect the specs or tasks. The three Telegram behaviors — topic creation, thread sends,
and the quiet topic rename — are verified by the first transport task.
