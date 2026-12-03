# Spec Delta

## Purpose

Delivers DSH session notifications and remote control through one private Telegram forum group
with a topic per session.

## ADDED Requirements

### Requirement: Owner, group binding, and audience

The bridge SHALL serve only the configured owner in the configured group and MUST compare the
persisted binding with the configured chat id before polling, replaying, or sending; a mismatch
SHALL suspend delivery until the owner sends `/start` in the configured group. The binding SHALL
be persisted before any session content, and the owner's `/start` before binding SHALL be the only
accepted pre-binding update. A different chat MUST NOT rebind.

#### Scenario: First start binds the group

- **WHEN** the owner sends `/start` in the configured group before any binding exists
- **THEN** the group is persisted and the bridge starts routing

#### Scenario: Ineligible chat cannot bind

- **WHEN** the owner sends `/start` in another chat
- **THEN** the binding is refused and nothing is served

#### Scenario: Changed chat id suspends delivery

- **WHEN** the configured chat id differs from the persisted binding
- **THEN** neither group receives session content until the owner rebinds in the configured group

#### Scenario: Rebind attempt is refused

- **WHEN** an authorized `/start` arrives in another group after the binding exists
- **THEN** the existing binding is kept

#### Scenario: Unconfigured bridge is inert

- **WHEN** the plugin starts without a token, owner id, or chat id
- **THEN** no polling starts and one informational line is logged

### Requirement: Owner-only audience

The served group SHALL contain only the owner and the bot. Before delivery is enabled after
startup, a rebind, or a suspension lift, the bridge SHALL verify the member count is two, that the
configured owner is a member, and that the bot is an administrator; any failed check keeps delivery
suspended. The verification SHALL expire when membership monitoring is interrupted beyond Telegram's
update-retention window, and delivery SHALL stay gated until fresh checks pass.

#### Scenario: Removal resumes delivery

- **WHEN** the extra member leaves and the count returns to two
- **THEN** delivery resumes after the audience checks pass

#### Scenario: Restart with a missed join stays suspended

- **WHEN** a join happened while the host was offline and the checks fail at startup
- **THEN** delivery stays suspended

#### Scenario: A missed join during an outage is caught

- **WHEN** polling was interrupted past the retention window without a restart
- **THEN** the outbox stays gated until fresh checks pass

### Requirement: Membership monitoring

The bridge SHALL subscribe to membership changes and to `my_chat_member`, and an additional member
MUST suspend delivery with a notice until removed. Losing administrator status MUST suspend the
outbox, because Telegram stops delivering membership updates after a demotion, and resuming SHALL
require fresh audience checks.

#### Scenario: A second member suspends delivery

- **WHEN** a human member other than the owner joins the bound group
- **THEN** delivery stops and the group is told to remove the member

#### Scenario: Demotion suspends delivery

- **WHEN** the bot loses administrator status while polling and posting still succeed
- **THEN** the outbox is suspended and stays so until fresh audience checks pass

### Requirement: Binding scope

Routing records, pending questions, queued sends, and journal entries SHALL be scoped to the bound
group. An authorized rebind SHALL retire the old group's records and settle its journal entries from
their durable receipts — admitted-and-flushed as delivered, never-admitted as skipped — before the
new outbox starts. A binding mismatch SHALL enter a binding-only polling state that accepts only
`/start` in the configured chat and passes old-group updates without replay.

#### Scenario: Rebind retires the old routes

- **WHEN** the owner binds a new group after a chat id change
- **THEN** the old group's topics, pending questions, and journal are settled before delivery resumes

#### Scenario: Thread ids do not cross groups

- **WHEN** the new group has a topic with the same numeric thread id
- **THEN** no old routing record sends to it

#### Scenario: Start behind a full old page still rebinds

- **WHEN** the stored offset sits behind a full page of old-group updates and `/start` arrives in the new group
- **THEN** the binding-only poll reaches it and the rebind completes

#### Scenario: Rebind reports a delivered prompt as delivered

- **WHEN** an old-group entry was admitted and flushed before the crash
- **THEN** the rebind reports it as delivered, not skipped

### Requirement: Outbound-only polling lifecycle

The bridge SHALL page updates through outbound HTTPS long polling with the stored offset while that
offset's update sequence is still valid, and MUST omit it once the sequence may have expired. It MUST
NOT open an inbound listener or a public URL. A `409 Conflict` MUST back off, a 429 MUST honor
`retry_after`, and unload MUST cancel the in-flight poll.

#### Scenario: Resume from a valid stored offset

- **WHEN** the host restarts with a stored offset whose update sequence is still valid
- **THEN** polling continues from it

#### Scenario: A stale offset is omitted

- **WHEN** the host restarts after a quiet period longer than Telegram's update retention and its next update id is lower than the stored offset
- **THEN** the first poll omits the offset and the lower-id command is delivered exactly once

#### Scenario: Second consumer backs off

- **WHEN** Telegram reports another consumer
- **THEN** the bridge backs off and consumes nothing

#### Scenario: Unload stops polling

- **WHEN** the plugin unloads
- **THEN** the in-flight poll is cancelled

### Requirement: One topic per root session

The bridge SHALL own exactly one authoritative forum topic per root session, persisted as `creating`
before the call and `active` with the thread id after it. A topic SHALL be created lazily, at the
start of the session's first root turn, immediately before its first content send, or when the owner
selects the session in `/sessions`; observing a session start, a title, or `step/start` MUST NOT
create one. Live mappings MUST NOT be evicted, and a subagent session or fork child MUST get no topic.

#### Scenario: A lost creation response leaves the stored thread authoritative

- **WHEN** the first creation created a topic but its response was lost and the recorded retry succeeds
- **THEN** the stored thread stays the only routing destination and the duplicate is never used

#### Scenario: A root session gets one topic on its first message

- **WHEN** a root session without a live topic delivers its first assistant message
- **THEN** exactly one topic is created immediately before that send and its thread id is stored

#### Scenario: A turn start creates the working topic

- **WHEN** a root session starts a turn before any assistant message
- **THEN** exactly one topic is created with the working marker and no empty message is sent

#### Scenario: Session start and step start create no topic

- **WHEN** a root session emits a title or `step/start` before any turn start or assistant message
- **THEN** no topic is created and no empty topic is left in the group

#### Scenario: An existing topic is reused

- **WHEN** a root session with an active topic delivers a message
- **THEN** that topic receives the message and no second topic is created

#### Scenario: Live mapping is never evicted

- **WHEN** the state cap is reached while sessions still route
- **THEN** live mappings are kept

#### Scenario: Subagent stays silent

- **WHEN** a subagent session completes a turn
- **THEN** no topic is created and no message is sent

### Requirement: Topic naming

The topic name SHALL be produced by one formatter that reserves room for the state marker and
truncates the session title to Telegram's 128-character limit.

#### Scenario: Long title is truncated

- **WHEN** the session title does not fit with the state marker
- **THEN** the name is truncated and creation succeeds

### Requirement: Unknown topic creation

The automatic retry SHALL be recorded as consumed before it is issued and SHALL run at the next
start or after connectivity recovers in the same host; a second unknown outcome SHALL mark the
session failed and leave an explicit retry in the panel instead of an automatic loop.

#### Scenario: Second unknown creation asks the owner

- **WHEN** two creation attempts have unknown outcomes
- **THEN** the session is marked failed and the panel offers an explicit retry

#### Scenario: Recovery without a restart retries once

- **WHEN** the creation response was lost and connectivity recovers while the host keeps running
- **THEN** the recorded retry runs once in the same process

#### Scenario: Crash during the retry does not create a third attempt

- **WHEN** the host exits after the automatic retry was issued and before its response was recorded
- **THEN** the next start offers the panel recovery instead of another automatic attempt

### Requirement: Archive reconciliation

The bridge SHALL subscribe to the workspace archive notification and reconcile stored topics with
the archive registry at startup before replaying the journal or admitting text. An archived topic
SHALL be renamed with a marker and stop routing. A journaled prompt whose target was archived before
admission SHALL be terminal and reported; an entry whose admission and flush already succeeded
SHALL be reported as delivered, not skipped.

#### Scenario: Idle archive stops routing

- **WHEN** an idle session with a topic is archived
- **THEN** its topic is renamed and later text there is not admitted

#### Scenario: Archived before replay is skipped

- **WHEN** a prompt was journaled and never admitted before its session was archived
- **THEN** the delivery is reported as skipped and the offset advances

#### Scenario: Archived after flush is reported delivered

- **WHEN** a prompt was admitted and flushed before the crash and the session was archived before restart
- **THEN** the entry is reported as delivered and never re-sent

### Requirement: Completion and error notifications

A completed root-session turn SHALL send one new message in its topic with the final assistant text,
bounded to the configured cap and marked when trimmed. An error SHALL send one message naming the
session, and a paired `agent/error` and turn-end error MUST produce one message.

#### Scenario: Completion notifies once

- **WHEN** a root session completes a turn
- **THEN** one message carries that text in its topic

#### Scenario: Oversized text is trimmed

- **WHEN** the final text exceeds the configured cap
- **THEN** it is trimmed and marked

#### Scenario: Paired failure is one message

- **WHEN** `agent/error` and a turn-end error report the same turn
- **THEN** one error message is sent

### Requirement: Link previews

Every send and edit that carries session-derived text SHALL disable link previews.

#### Scenario: Completion with a URL disables previews

- **WHEN** a completion message contains a URL
- **THEN** the request disables link previews and Telegram fetches nothing from that URL

#### Scenario: Actionable edit with a URL disables previews

- **WHEN** a question or approval message containing a URL is edited
- **THEN** the edit also disables link previews

### Requirement: Answering questions from Telegram

A call with exactly one single-select question SHALL resolve on the button press. A custom reply
SHALL resolve a single-question call; in a multi-question call a bare reply MUST NOT be taken as an
answer and the numbered form is required. A question whose intent is an approval SHALL show its
required scope detail before any action button and MUST refuse free text. The first substantive
answer from Telegram or the GUI MUST win.

#### Scenario: Option button answers

- **WHEN** the owner presses an option on a single-select question
- **THEN** the question resolves and the message records it

#### Scenario: Custom reply resolves one question

- **WHEN** the owner replies to a single-question message with text
- **THEN** the question resolves with that text

#### Scenario: Approval-intent question refuses text

- **WHEN** the owner replies with text to a question whose intent is an approval
- **THEN** no answer is delivered and the scope detail with its declared actions is offered

#### Scenario: Approval detail precedes grant

- **WHEN** an approval-intent question carries a scope detail
- **THEN** the detail is shown before any grant button is active

#### Scenario: Bare reply is refused in a multi-question call

- **WHEN** the owner replies to a two-question message with bare text
- **THEN** no answer is delivered and the numbered form is requested

### Requirement: Completing multi-question answers

A multi-select question or a call with several questions SHALL record presses and resolve only on a
complete batch naming each question exactly once; an incomplete batch MUST NOT be submitted. A set
that exceeds the inline keyboard budget SHALL use a numbered form, split across bounded messages
with stable numbers and one call identity when it also exceeds the text cap.

#### Scenario: Multi-select needs a submission

- **WHEN** the owner selects options and presses Готово
- **THEN** the call resolves with all selected labels

#### Scenario: Incomplete batch is refused

- **WHEN** the owner submits with one question unanswered
- **THEN** no answer is delivered and the missing question is requested

#### Scenario: Oversized form is split

- **WHEN** the form exceeds both budgets
- **THEN** numbers stay stable and one reply submits the complete batch

### Requirement: Continuing an unanswered question

A question that already returned pending SHALL be answerable later only after a passive log check
that the call is still open; then the live root agent is resolved and the answer delivered as a
continued answer. A closed call MUST leave the session asleep.

#### Scenario: Late answer is delivered after a restart

- **WHEN** the owner answers after a restart and the call is still open
- **THEN** the live root agent is resolved and the answer delivered

#### Scenario: Closed call does not resume the session

- **WHEN** the recorded call is already resolved or gone
- **THEN** no agent is attached and the message says so

### Requirement: Answering approvals from Telegram

An approval SHALL offer Allow and Reject and return allowed-once or rejected; the first substantive
answer wins. A permanent Telegram failure with no live GUI client or after a declined GUI SHALL
settle with the no-answer outcome, and the bounded wait MUST fail closed. A late GUI click MUST have
no effect.

#### Scenario: Allow approves once

- **WHEN** the owner presses Allow
- **THEN** the outcome is allowed-once

#### Scenario: Reject denies

- **WHEN** the owner presses Reject
- **THEN** the outcome is rejected

#### Scenario: Late GUI click is inert

- **WHEN** the GUI clicks after Telegram decided
- **THEN** the outcome is unchanged

### Requirement: Question and approval liveness

When Telegram is permanently unavailable, the request SHALL settle with the GUI's no-answer outcome
when the downstream already declined or no GUI client is live. Losing the last client while the
request waits MUST settle it the same way, and a live answerer MUST be preserved. When no eligible
Telegram destination exists, the downstream outcome SHALL pass through, including `NO_PROVIDER`.

#### Scenario: Declined client does not hold the request

- **WHEN** a connected GUI client already declined and Telegram then fails
- **THEN** the request settles with that outcome

#### Scenario: Last client disconnects during an outage

- **WHEN** the last GUI client disconnects while Telegram is unavailable
- **THEN** the request settles

#### Scenario: Unbound question does not hang

- **WHEN** a request arrives before binding or while delivery is suspended
- **THEN** the downstream no-answer outcome passes through

### Requirement: Actionable-message delivery

Every actionable copy SHALL carry a call marker and its own copy identifier in its text before
sending; only the current copy SHALL answer, and a reply to a superseded copy MUST be consumed with
a notice. An unknown send outcome SHALL be retried on its own bounded timer without waiting for a
session event, and only one decision may settle the call.

#### Scenario: Lost message is retried

- **WHEN** an actionable send outcome is unknown and no session event follows
- **THEN** the bridge retries on its timer and the message reaches the owner

#### Scenario: Reply is recognized from the marker

- **WHEN** the owner replies to a copy whose send response was lost
- **THEN** the router recognizes its marker and treats it as an answer, not a prompt

#### Scenario: Superseded copy is consumed

- **WHEN** the owner replies to an older copy while a newer copy is current
- **THEN** the reply is consumed with a notice and only the current copy can settle the call

### Requirement: Remote input

Before routing text as a prompt, the bridge SHALL classify a reply by the actionable marker. A reply
to an open question SHALL be an answer; a reply to a settled, expired, or replaced message MUST be
consumed with a notice and MUST NOT become a prompt or resume the session. Other topic text SHALL
be a queued prompt for that session. The General topic SHALL offer the panel and MUST NOT admit bare
text; selecting a session without a topic SHALL create it.

#### Scenario: Topic text reaches its session

- **WHEN** the owner writes text in a session's topic
- **THEN** the text is admitted to that session

#### Scenario: Reply to a settled question is consumed

- **WHEN** the owner replies to a question message already answered in the GUI
- **THEN** no prompt is admitted, the session is not resumed, and a notice is sent

#### Scenario: General topic routes nothing

- **WHEN** the owner writes bare text in the General topic
- **THEN** no prompt is admitted and the panel is offered

#### Scenario: Selecting a cold session creates its topic

- **WHEN** the owner picks a session without a topic
- **THEN** its topic is created and linked

### Requirement: Stop command

A stop SHALL record the open turn before cancelling, then synchronously re-read the live agent and
the same turn immediately before `sessionController.cancel`. A replay MUST cancel only while that
recorded turn is current.

#### Scenario: Stop cancels the current turn

- **WHEN** the owner stops a current turn
- **THEN** its cancellation is requested

#### Scenario: Stop does not cancel a later turn

- **WHEN** the recorded turn already ended
- **THEN** the new turn keeps running

### Requirement: Journaled admission

Before the first side effect of a fetched page, every authorized action on that page SHALL be staged
durably. Every authorized prompt SHALL be journaled with exact text, resolved DSH session id, target
thread, request identity, and the update stream that produced it before admission, together with the
next offset as uncommitted.

#### Scenario: Crash yields one prompt

- **WHEN** the host exits between the journal write and admission or before the offset commit
- **THEN** replay admits exactly one prompt

#### Scenario: Later command survives a long outage

- **WHEN** the second update on a page expired from Telegram after the first settled
- **THEN** the staged action still runs after restart

### Requirement: Offset settlement

The offset SHALL advance only across a contiguous prefix of settled updates in the current update
stream; an entry staged under an earlier stream SHALL be restored and replayed without moving the
current stream's cursor. An entry SHALL
retire only after the target session's flush resolves true. A permanently invalid request SHALL be
consumed once without blocking the offset.

#### Scenario: Invalid input does not block the offset

- **WHEN** a journaled prompt is permanently invalid
- **THEN** it is consumed once, reported, and the next valid update proceeds

#### Scenario: False flush keeps the entry

- **WHEN** the flush resolves false
- **THEN** the offset does not pass the update and the entry stays retryable

### Requirement: Failed admission

An admission refused because the persisted session is absent SHALL be terminal and reported. A
refusal during a transient agent detach MUST stay retryable, and a permanently invalid request MUST
be consumed once.

#### Scenario: Absent session does not block the page

- **WHEN** a page carries an entry for an absent session and a command for another
- **THEN** the failure is reported and the other command proceeds

#### Scenario: Detached agent stays retryable

- **WHEN** admission fails while the persisted session exists
- **THEN** the entry is retained

### Requirement: Rate-limited delivery

Every send and edit SHALL share a group-wide budget that respects Telegram's group limit of about
twenty messages per minute and its short-term per-chat spacing, honoring `retry_after`. One
assistant identity over the configured cap SHALL be delivered as one or more ordered messages, one
rate-budget slot per part, and ordinary text MUST NOT carry the trim marker; only a single-message
edit, approval, question, or notice that cannot be split keeps the bounded trim behavior.

#### Scenario: Sustained burst stays within the group limit

- **WHEN** many completions arrive across topics in one minute
- **THEN** the queue spreads them within the group budget

#### Scenario: 429 is honored

- **WHEN** Telegram answers with a retry delay
- **THEN** the queue waits before the next send

### Requirement: Durable bridge state

The bridge SHALL persist the bot id, owner id, bound group id, offset, uncommitted offset, topics,
pending questions, and the journal with an atomic write. Only archived mappings, pending questions,
and settled journal entries SHALL be bounded; live topic mappings are exempt. Startup SHALL confirm
the bot identity before using stored state, and a bot or owner mismatch MUST reset routing state.

#### Scenario: Restart keeps routing

- **WHEN** the host restarts with a matching identity
- **THEN** the offset, live topics, pending questions, and journal are restored

#### Scenario: Identity change resets routing

- **WHEN** the token now names a different bot or owner
- **THEN** content is served only after a new binding

#### Scenario: Corrupt state falls back

- **WHEN** the state file cannot be parsed
- **THEN** the bridge starts from defaults

### Requirement: Per-machine isolation

Each instance SHALL own exactly one bot token and one private group; one bot per machine is the
deployment model. A token MUST NOT be shared, and a second consumer MUST back off.

#### Scenario: Machines run independently

- **WHEN** two machines run the bridge with different bots
- **THEN** each serves its own group

#### Scenario: A stopped machine is isolated

- **WHEN** one machine stops
- **THEN** its group receives nothing and the others keep working

### Requirement: Secret and content handling

The bot token MUST be read only from machine-local configuration and MUST NOT appear in the
repository, logs, or fixtures. Content from a non-owner sender or another chat MUST NOT be logged.

#### Scenario: Token never logged

- **WHEN** an authorization failure is logged
- **THEN** the token is absent

#### Scenario: Foreign content is not recorded

- **WHEN** a non-owner message is rejected
- **THEN** only the sender id and time are recorded
