# Spec Delta

## Purpose

Delivers DSH session notifications and remote control through one private Telegram forum group
with a topic per session.

## ADDED Requirements

### Requirement: Owner-message echo

For a root session, the bridge SHALL forward each direct owner `user/message` with string text
exactly once, subject to the reload guarantee, as one new message in that session's topic, formatted
as Telegram HTML inside one `<blockquote>` with a short `You:` label and escaped owner text. The
bridge MUST skip a bridge-origin request identity, a command, a non-direct source, suspended
delivery, and an archived topic; a skipped echo is never replayed.

#### Scenario: A GUI prompt is quoted once

- **WHEN** the owner sends a prompt from the Web GUI into a root session
- **THEN** the session's topic receives one new message whose HTML body is
  `<blockquote>You: <escaped prompt></blockquote>` with `parse_mode: HTML`

#### Scenario: An echo costs one group-queue slot

- **WHEN** a direct GUI prompt is forwarded
- **THEN** it occupies one slot of the shared group queue

#### Scenario: Owner text stays literal

- **WHEN** a GUI prompt contains `<b>`, `&`, or `**markers**`
- **THEN** those characters are displayed literally inside the quote and never become entities or
  formatting from the owner text

#### Scenario: A Telegram-admitted prompt is not echoed

- **WHEN** the bridge admits a topic prompt from Telegram and DSH records the user message
- **THEN** no `You:` echo is sent for that prompt, because its request identity is in the bridge's
  reserved namespace

#### Scenario: A bridge command is not echoed

- **WHEN** the owner sends `/start`, `/stop`, `/sessions`, or `/new`, including the idea prompt a
  `/new` handler admits
- **THEN** no echo is sent for the command or for the handler's prompt

#### Scenario: A non-direct user message is not echoed

- **WHEN** a user message is a retry, a question reply, or a tool result
- **THEN** no echo is sent

#### Scenario: Subagent and fork sessions stay silent

- **WHEN** a subagent or fork child records a user message
- **THEN** no topic and no echo are produced

#### Scenario: A suspended echo is refused

- **WHEN** a direct GUI prompt is observed while delivery is suspended
- **THEN** no message is sent, one warning is recorded, the prompt is marked refused, and a later
  resume sends nothing for it

#### Scenario: An archived topic receives no echo

- **WHEN** a direct GUI prompt is observed for a session whose topic is archived
- **THEN** no message is sent and the archive remains unchanged

#### Scenario: A duplicate event produces one echo

- **WHEN** the same direct user message is observed twice
- **THEN** exactly one quoted message is sent

#### Scenario: Echo order is preserved

- **WHEN** one turn produces the owner prompt and an assistant message
- **THEN** the quote is delivered before the assistant text

#### Scenario: An oversized echo is trimmed with a closed quote

- **WHEN** the visible owner text exceeds the configured cap
- **THEN** the message is trimmed and marked, and the `<blockquote>` is closed

#### Scenario: Rejected HTML falls back to plain text

- **WHEN** Telegram rejects the quoted message's entities
- **THEN** one plain `You: <text>` message is retried through the normal group queue without the
  quote tags

### Requirement: Owner-echo reload guarantee

The bridge SHALL persist a per-session owner-echo watermark before sending an echo, covering every
direct owner prompt that was delivered or refused, and SHALL consult it before forwarding a
re-observed prompt after an observer replacement. A delivered or refused echo MUST NOT be sent
again after a reload; an echo claimed before a crash MAY be lost and MUST NOT be repeated. A prompt
above the watermark SHALL still echo.

#### Scenario: A delivered echo is not repeated after reload

- **WHEN** an echo was delivered, the observer is replaced, and the same user message is observed
  again
- **THEN** no second quoted message is sent

#### Scenario: A refused echo is not replayed after reload

- **WHEN** an echo was refused while delivery was suspended, the observer is replaced, and delivery
  then resumes
- **THEN** the refused prompt is never sent

#### Scenario: A claimed echo may be lost

- **WHEN** the echo watermark is claimed and the host exits before the send
- **THEN** the echo is not sent on replay, and no duplicate is produced

#### Scenario: A new prompt after reload still echoes

- **WHEN** the observer is replaced and a new direct owner prompt with a higher sequence arrives
- **THEN** the new prompt is echoed once

#### Scenario: A failed claim refuses the echo

- **WHEN** the durable watermark cannot be written
- **THEN** the echo is not sent, one warning is recorded, and it is never sent later

### Requirement: New session from Telegram

The bridge SHALL accept `/new <idea>` only in the General topic, create an ordinary root session
through `sessionController.create`, create and link its topic, and admit the raw idea to it. It MUST
record the session id the Host returns before admitting the idea; an ambiguous creation SHALL send
one recovery notice and MUST NOT create again or admit the idea. A replay MUST reuse the recorded id
and verify durable admission before settling. The idea prompt MUST NOT be echoed.

#### Scenario: A new session is created and linked

- **WHEN** the owner sends `/new Build the parser` in the General topic
- **THEN** one root session is created, its topic is created and linked, the idea is admitted to it,
  and one confirmation notice is sent in the new topic

#### Scenario: An empty idea is a usage notice

- **WHEN** the owner sends `/new` without an idea
- **THEN** one usage notice is sent and no session or topic is created

#### Scenario: A command outside the General topic is refused

- **WHEN** the owner sends `/new Build the parser` inside a session topic
- **THEN** one notice asks for the General topic and no session is created

#### Scenario: An unsupported host refuses honestly

- **WHEN** the host does not expose `sessionController.create`
- **THEN** the reply names that API, and no session, topic, or retry is created

#### Scenario: A definite create failure sends one notice

- **WHEN** `sessionController.create` rejects the request with a definite failure
- **THEN** one notice is sent, no topic is created, and no second session exists

#### Scenario: An ambiguous create stops without recreating

- **WHEN** the create request may have reached the Host but its response is lost or the host restarts
  before recording it
- **THEN** one recovery notice is sent in the General topic, the command settles, no second session
  or topic is created, and the idea is not admitted

#### Scenario: The returned identity is used verbatim

- **WHEN** the Host returns a session id different from the idea request identity the bridge derived
- **THEN** that returned id is recorded and its topic is created and linked

#### Scenario: A definite topic failure keeps the session

- **WHEN** the session is created but `createForumTopic` fails definitively
- **THEN** one notice is sent, the session stays listed, and no second topic is created

#### Scenario: The idea is not echoed

- **WHEN** `/new` admits the idea to the created session
- **THEN** no `You:` echo is sent for that idea, because its request identity is in the bridge's
  reserved namespace

#### Scenario: The created session uses the host defaults

- **WHEN** a session is created from `/new`
- **THEN** it uses the host's default project directory and agent preset

#### Scenario: A replay reuses the recorded session

- **WHEN** the host restarts after the returned session id was recorded and the idea was admitted
- **THEN** the recorded session is verified, the idea is not admitted again, and no second session is
  created

#### Scenario: A visible request id with a false flush does not settle

- **WHEN** the idea's request id is visible in the live session log but the flush resolves false
- **THEN** the command stays staged, the idea is not admitted again, and a later successful flush
  settles it as delivered

#### Scenario: The created session is an ordinary root session

- **WHEN** the new session is created
- **THEN** it appears in `/sessions` and the GUI, and its topic follows the normal title and archive
  lifecycle

### Requirement: New-session confirmation

The bridge SHALL track the `/new` confirmation separately from the idea's admission. After the idea
is durably admitted, a replay before the confirmation is claimed SHALL send the missing confirmation
once and MUST NOT admit the idea again; an unknown confirmation send outcome MUST NOT be resent
automatically. The command SHALL settle only after a confirmed confirmation or a recorded unknown
outcome.

#### Scenario: A crash after flush before the claim still confirms

- **WHEN** the idea was durably admitted and the host restarts before the confirmation was claimed
- **THEN** the replay sends the confirmation once and settles without admitting the idea again

#### Scenario: A claimed confirmation is not resent

- **WHEN** the host restarts after the confirmation was claimed but before its send completed
- **THEN** the confirmation is not resent and the command settles with the outcome recorded as
  unknown

#### Scenario: An unknown confirmation outcome is not retried

- **WHEN** the confirmation send outcome is unknown
- **THEN** one warning is recorded, the confirmation is not resent, and the command settles

#### Scenario: A confirmed confirmation settles once

- **WHEN** the confirmation reaches Telegram
- **THEN** exactly one confirmation is sent and the command settles

## MODIFIED Requirements

### Requirement: Owner, group binding, and audience

The bridge SHALL serve only the configured owner in the configured group of the configured instance.
The persisted binding SHALL carry the instance id, the bot id, the owner id, and the group id, and the
bridge MUST compare it with the configuration before polling, replaying, or sending; a mismatch in
the instance id, owner id, or chat id SHALL suspend delivery until the owner sends `/start` in the
configured group. The binding SHALL be persisted before any session content, and the owner's `/start`
in the configured group and instance SHALL be the only accepted pre-binding update and the only
rebind. A different chat or instance MUST NOT rebind. Without an instance id, token, owner id, or chat
id the bridge SHALL be inert and make no Telegram request.

#### Scenario: First start binds the group

- **WHEN** the owner sends `/start` in the configured group before any binding exists
- **THEN** the group and instance are persisted and the bridge starts routing

#### Scenario: Ineligible chat cannot bind

- **WHEN** the owner sends `/start` in another chat
- **THEN** the binding is refused and nothing is served

#### Scenario: Changed chat id suspends delivery

- **WHEN** the configured chat id differs from the persisted binding
- **THEN** neither group receives session content until the owner rebinds in the configured group

#### Scenario: Rebind attempt is refused

- **WHEN** an authorized `/start` arrives in another group after the binding exists
- **THEN** the existing binding is kept

#### Scenario: Instance mismatch suspends delivery

- **WHEN** the persisted binding names an instance other than the configured one
- **THEN** delivery is suspended and neither group receives session content until `/start` in the
  configured group binds the configured instance

#### Scenario: Another instance's start is refused

- **WHEN** a staged `/start` carries another instance id
- **THEN** the existing binding is kept and delivery stays suspended

#### Scenario: Unconfigured bridge is inert

- **WHEN** the plugin starts without an instance id, token, owner id, or chat id
- **THEN** no polling starts and one informational line is logged

### Requirement: Binding scope

Routing records, pending questions, queued sends, and journal entries SHALL be scoped to the
binding's instance id, group id, and owner id. An authorized rebind SHALL retire the old binding's
records and settle its journal entries from their durable receipts — admitted-and-flushed as
delivered, never-admitted as skipped — before the new outbox starts. A command that admits a prompt
SHALL be reconciled as a prompt: a `/new` idea whose returned session id and request identity are
recorded SHALL be reported delivered when its durable admission is confirmed and MUST NOT be
re-admitted. A binding mismatch SHALL enter a binding-only polling state that accepts only `/start`
in the configured group and instance and passes old-group updates without replay. Two groups or two
instances MUST NOT share a routing record.

#### Scenario: Rebind retires the old routes

- **WHEN** the owner binds a new group or instance after a configuration change
- **THEN** the old binding's topics, pending questions, and journal are settled before delivery
  resumes

#### Scenario: Thread ids do not cross groups

- **WHEN** the new group has a topic with the same numeric thread id as the old group
- **THEN** no old routing record sends to it

#### Scenario: Start behind a full old page still rebinds

- **WHEN** the stored offset sits behind a full page of old-group updates and `/start` arrives in the
  new group
- **THEN** the binding-only poll reaches it and the rebind completes

#### Scenario: Rebind reports a delivered prompt as delivered

- **WHEN** an old-binding entry was admitted and flushed before the crash
- **THEN** the rebind reports it as delivered, not skipped

#### Scenario: An instance change retires the old routes

- **WHEN** the configured instance id changes and the owner rebinds with `/start`
- **THEN** the old instance's records are settled and no old routing record survives into the new
  binding

#### Scenario: A `/new` idea counts in the rebind report

- **WHEN** the idea was admitted and flushed before a group or instance change but `/new` had not
  settled
- **THEN** the rebind reports one delivered outcome and does not admit the idea again

### Requirement: Per-machine isolation

Each instance SHALL own exactly one bot token, one private group, and one instance id; one bot per
instance is the deployment model. A bot token MUST NOT be shared between instances, and a second
consumer of the same bot MUST back off. The audience check SHALL detect a second distinct bot in the
group and keep delivery suspended. A shared token is a deployment error the bridge cannot prove:
Telegram presents it as one bot and one owner, so the bridge observes only the second consumer's 409
backoff and MUST NOT claim automatic exclusion.

#### Scenario: Machines run independently

- **WHEN** two machines run the bridge with different bots and instance ids
- **THEN** each serves its own group

#### Scenario: A stopped machine is isolated

- **WHEN** one machine stops
- **THEN** its group receives nothing and the others keep working

#### Scenario: A shared token only backs off

- **WHEN** two hosts poll the same bot token
- **THEN** one consumer receives a 409 conflict and backs off, and the bridge cannot detect or close
  the other host

#### Scenario: A shared token passes the audience check

- **WHEN** two hosts share one bot and one group with only the owner as the other member
- **THEN** the member count can be two and both hosts can pass; the only observable signal is the 409
  backoff

#### Scenario: Two distinct bots in one group are refused

- **WHEN** two distinct bots are present in one group with the owner
- **THEN** the member-count audience check fails and delivery stays suspended until one bot is removed

### Requirement: Durable bridge state

The bridge SHALL persist the instance id, bot id, owner id, bound group id, offset, uncommitted
offset, topics, pending questions, the journal, the per-session owner-echo watermark, and the `/new`
operation state (returned session id, creation, admission, topic uncertainty, and confirmation) with
an atomic write. Only archived mappings, pending questions, settled journal entries, and retired
watermarks SHALL be bounded; live topic mappings and live watermarks are exempt. Startup SHALL
capture the stored binding before any identity write and confirm the bot identity and configured
instance id before using stored state. A binding written before the instance id existed SHALL be
adopted once only when its stored bot id, owner id, and bound group id are all present and match the
configuration. A legacy binding with a missing or mismatched identifier MUST NOT be adopted; its
journal SHALL settle from durable receipts and delivery SHALL stay suspended until `/start`. A bot or
owner mismatch MUST reset routing state, and a foreign instance binding MUST NOT be adopted.

#### Scenario: Restart keeps routing

- **WHEN** the host restarts with a matching identity and instance binding
- **THEN** the offset, live topics, pending questions, owner-echo watermark, and journal are restored

#### Scenario: Identity change resets routing

- **WHEN** the token now names a different bot or owner
- **THEN** content is served only after a new binding

#### Scenario: A pre-instance binding is adopted once

- **WHEN** the state file has a present, matching bot id, owner id, and bound group id but no instance
  id
- **THEN** the configured instance id is written once and the existing routing is kept

#### Scenario: A legacy binding with a missing identity is not adopted

- **WHEN** the state file has a bound chat but a missing bot or owner id, and the host restarts before
  `/start`
- **THEN** the binding is not adopted, delivery stays suspended, and no old routing is served

#### Scenario: A legacy binding with a mismatched identity is not adopted

- **WHEN** the state file has a bound chat and a bot, owner, or chat id that differs from the
  configuration, and the host restarts before `/start`
- **THEN** the binding is not adopted, its journal settles from durable receipts, and delivery stays
  suspended

#### Scenario: A foreign instance binding is not adopted

- **WHEN** the state file names another instance
- **THEN** the state stays unbound or binding-only, delivery stays suspended, and `/start` is required

#### Scenario: The owner-echo watermark survives a reload

- **WHEN** the host restarts after an echo was delivered or refused
- **THEN** the watermark is restored and the prompt is not echoed again

#### Scenario: A `/new` operation survives a reload

- **WHEN** the host restarts between the create response and the command settlement
- **THEN** the returned session id, admission, topic, and confirmation state are restored and the
  replay follows the recovery rules

#### Scenario: Corrupt state falls back

- **WHEN** the state file cannot be parsed
- **THEN** the bridge starts from defaults

### Requirement: Journaled admission

Before the first side effect of a fetched page, every authorized action on that page SHALL be staged
durably. Every authorized prompt SHALL be journaled with exact text, resolved DSH session id, target
thread, and request identity before admission, together with the next offset as uncommitted. A
`/new` command that admits an idea SHALL become prompt-bearing once its returned session id and idea
request identity are recorded; it SHALL be verified through durable admission evidence and settled
only when that evidence confirms delivery or reports a terminal absence. A visible live request id
with a false or rejected flush SHALL NOT settle the command.

#### Scenario: Crash yields one prompt

- **WHEN** the host exits between the journal write and admission or before the offset commit
- **THEN** replay admits exactly one prompt

#### Scenario: Later command survives a long outage

- **WHEN** the second update on a page expired from Telegram after the first settled
- **THEN** the staged action still runs after restart

#### Scenario: A `/new` idea is journaled before admission

- **WHEN** `/new` is about to admit the idea
- **THEN** its returned session id, request identity, and exact text are durable before the prompt is
  admitted

#### Scenario: A false flush does not settle a visible request id

- **WHEN** the idea's request id is in the live log but the flush resolves false
- **THEN** the command stays staged and is settled only after a later successful flush

#### Scenario: An unverified replay does not prompt again

- **WHEN** durable admission cannot be read on a `/new` replay
- **THEN** the command stays staged without a second prompt

### Requirement: Unknown topic creation

The automatic retry SHALL be recorded as consumed before it is issued and SHALL run at the next start
or after connectivity recovers in the same host; a second unknown outcome SHALL mark the session
failed and leave an explicit retry in the panel instead of an automatic loop. A topic created for
`/new` SHALL be exempt: its operation identity SHALL be persisted before the call and its automatic
retry MUST NOT be issued; an unknown outcome SHALL be persisted and SHALL mark the mapping
owner-recovery-only with one recovery notice in the General topic. The ordinary one-retry rule stays
for every other topic.

#### Scenario: Second unknown creation asks the owner

- **WHEN** two creation attempts have unknown outcomes
- **THEN** the session is marked failed and the panel offers an explicit retry

#### Scenario: Recovery without a restart retries once

- **WHEN** the creation response was lost and connectivity recovers while the host keeps running
- **THEN** the recorded retry runs once in the same process

#### Scenario: Crash during the retry does not create a third attempt

- **WHEN** the host exits after the automatic retry was issued and before its response was recorded
- **THEN** the next start offers the panel recovery instead of another automatic attempt

#### Scenario: A `/new` topic is not retried automatically

- **WHEN** `createForumTopic` for a `/new` session has an unknown outcome after Telegram may have
  created it
- **THEN** no automatic second create runs, one recovery notice is sent in the General topic, and the
  session stays listed

#### Scenario: A lost `/new` topic response creates no second topic

- **WHEN** Telegram accepted the topic but the response was lost
- **THEN** the bridge persists the uncertainty, suppresses automatic recreation, and asks the owner
  to resolve a possible unlinked topic
