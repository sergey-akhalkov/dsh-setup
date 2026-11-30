# Spec Delta

## Purpose

Delivers DSH session notifications and remote control through one private Telegram forum group
with a topic per session.

## ADDED Requirements

### Requirement: Owner-message echo

For a root session, the bridge SHALL forward each direct owner `user/message` with string text
exactly once as one new message in that session's topic, formatted as Telegram HTML inside one
`<blockquote>` with a short `You:` label and escaped owner text. The normal group queue and the
configured cap SHALL apply. The bridge MUST skip a bridge-origin request identity, a command, a
non-direct source, suspended delivery, and an archived topic; a skipped echo is never replayed.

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
- **THEN** no message is sent, one warning is recorded, and a later resume sends nothing for it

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

### Requirement: New session from Telegram

The bridge SHALL accept `/new <idea>` in the General topic, create an ordinary root session through
`sessionController.create`, create and link its topic, and admit the raw idea text to it. It MUST NOT
be accepted in a session topic, and a replayed command MUST reuse its session and admit the idea at
most once. A create, topic, or prompt failure SHALL send one notice and MUST NOT leave a duplicate
session or second topic. The idea prompt MUST NOT be echoed.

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

#### Scenario: A create failure sends one notice

- **WHEN** `sessionController.create` rejects the request
- **THEN** one notice is sent, no topic is created, and no second session exists

#### Scenario: A prompt failure keeps the session

- **WHEN** the session and its topic are created but the idea admission fails
- **THEN** the session stays listed, one notice is sent, and no duplicate session is created

#### Scenario: A topic failure keeps the session

- **WHEN** the session is created but its topic creation fails
- **THEN** one notice is sent in the originating General topic, the session stays listed, and no
  second topic is created

#### Scenario: The idea is not echoed

- **WHEN** `/new` admits the idea to the created session
- **THEN** no `You:` echo is sent for that idea, because its request identity is in the bridge's
  reserved namespace

#### Scenario: The created session uses the host defaults

- **WHEN** a session is created from `/new`
- **THEN** it uses the host's default project directory and agent preset

#### Scenario: A replay does not duplicate

- **WHEN** the host restarts after creating the session but before `/new` settles
- **THEN** the same session is reused and the idea is admitted at most once

#### Scenario: The created session is an ordinary root session

- **WHEN** the new session is created
- **THEN** it appears in `/sessions` and the GUI, and its topic follows the normal title and archive
  lifecycle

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
delivered, never-admitted as skipped — before the new outbox starts. A binding mismatch SHALL enter a
binding-only polling state that accepts only `/start` in the configured group and instance and passes
old-group updates without replay. Two groups or two instances MUST NOT share a routing record.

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

### Requirement: Per-machine isolation

Each instance SHALL own exactly one bot token, one private group, and one instance id; one bot per
instance is the deployment model. A bot token MUST NOT be shared between instances, a group MUST
serve exactly one instance, and a second consumer of the same bot MUST back off. A shared token or a
single bridge process routing two instances' groups is not a supported deployment.

#### Scenario: Machines run independently

- **WHEN** two machines run the bridge with different bots and instance ids
- **THEN** each serves its own group

#### Scenario: A stopped machine is isolated

- **WHEN** one machine stops
- **THEN** its group receives nothing and the others keep working

#### Scenario: A shared token backs off

- **WHEN** two hosts poll the same bot token
- **THEN** one consumer receives a 409 conflict, backs off, and no routing moves to the other host

#### Scenario: A group serves one instance

- **WHEN** two instances are configured with the same group
- **THEN** the member-count audience check fails and delivery stays suspended until each instance has
  its own group

### Requirement: Durable bridge state

The bridge SHALL persist the instance id, bot id, owner id, bound group id, offset, uncommitted
offset, topics, pending questions, and the journal with an atomic write. Only archived mappings,
pending questions, and settled journal entries SHALL be bounded; live topic mappings are exempt.
Startup SHALL confirm the bot identity and the configured instance id before using stored state. A
binding written before the instance id existed SHALL be adopted once at startup only when its bot id,
owner id, and bound group id all match the configuration; otherwise it MUST start unbound and
delivery SHALL stay suspended. A bot or owner mismatch MUST reset routing state, and a foreign
instance binding MUST NOT be adopted.

#### Scenario: Restart keeps routing

- **WHEN** the host restarts with a matching identity and instance binding
- **THEN** the offset, live topics, pending questions, and journal are restored

#### Scenario: Identity change resets routing

- **WHEN** the token now names a different bot or owner
- **THEN** content is served only after a new binding

#### Scenario: A pre-instance binding is adopted once

- **WHEN** the state file has the matching bot id, owner id, and bound group id but no instance id
- **THEN** the configured instance id is written once and the existing routing is kept

#### Scenario: A foreign instance binding is not adopted

- **WHEN** the state file names another instance or its bot, owner, or group id does not match
- **THEN** the state stays unbound, delivery stays suspended, and `/start` is required

#### Scenario: Corrupt state falls back

- **WHEN** the state file cannot be parsed
- **THEN** the bridge starts from defaults
