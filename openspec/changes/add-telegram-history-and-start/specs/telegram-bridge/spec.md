# Spec Delta

## ADDED Requirements

### Requirement: Session-start notice

The bridge SHALL observe the Host `session/created` event and send exactly one notice in the General topic for a new root session, carrying the session title and one inline action that selects the session. The notice MUST NOT create a topic. It MUST skip a session the bridge itself creates for `/new`, a subagent or fork child, an archived session, a session with a live topic, and suspended delivery. The notice is at-most-once in memory and MUST NOT be replayed after a restart.

#### Scenario: A new root session is announced

- **WHEN** a root session is created while delivery is enabled and no live topic exists
- **THEN** exactly one General-topic notice names the session and offers the Open action

#### Scenario: The Open action links the topic

- **WHEN** the owner presses Open on a start notice
- **THEN** the bridge selects that session and creates or links its topic without creating a second topic

#### Scenario: A `/new` session gets only its confirmation

- **WHEN** the bridge creates a session for `/new`
- **THEN** no start notice is sent for that session and the command's confirmation remains the only new-session message

#### Scenario: Subagent and fork sessions are silent

- **WHEN** a subagent or fork child is created
- **THEN** no start notice is sent

#### Scenario: Suspended delivery announces nothing

- **WHEN** a root session is created while delivery is suspended
- **THEN** no notice is sent, nothing is queued, and a later resume does not replay it

#### Scenario: A restart does not replay an announcement

- **WHEN** the host restarts after a start notice was sent
- **THEN** no notice is sent again for that session

#### Scenario: An existing topic suppresses the notice

- **WHEN** the created session already has a live topic
- **THEN** no start notice is sent

#### Scenario: An archived session is not announced

- **WHEN** the created session is already in the archive registry
- **THEN** no start notice is sent

### Requirement: History import on selection

When the owner selects a root session, the bridge SHALL create or link its topic and import the session's prior conversation into it, in event order and up to the topic's recorded history cutoff. Each direct owner prompt with string text SHALL be one quoted `You:` message; each assistant text message SHALL use the established formatted delivery. Imported sends SHALL use the shared group rate budget.

#### Scenario: A selection imports the prior conversation

- **WHEN** the owner selects a root session whose topic does not exist
- **THEN** its topic is created and the prior owner prompts and assistant text messages arrive in event order

#### Scenario: A live-created topic imports only its earlier history

- **WHEN** a topic was created by a live assistant message and the owner later selects that session
- **THEN** only the messages before that live trigger are imported and the trigger is not repeated

#### Scenario: No eligible history sends nothing

- **WHEN** the selected session has no owner prompt or assistant text before its history cutoff
- **THEN** only the selection confirmation is sent

#### Scenario: Oversized assistant text is split

- **WHEN** an imported assistant message exceeds the configured visible-text cap
- **THEN** it is sent as ordered cap-bounded parts under the established split rules

#### Scenario: The import shares the group queue

- **WHEN** a history import runs while other topics have queued sends
- **THEN** every imported message occupies one slot of the same group budget

### Requirement: History import boundaries

The import MUST skip bridge-origin prompts, commands, non-direct sources, tool calls and results, reasoning, and an archived or suspended destination. A durable per-session watermark SHALL advance before each imported send; a repeated selection MUST import only events above it and MUST NOT duplicate a delivered message. Imported owner prompts SHALL claim the owner-echo watermark so a later observation is not echoed again.

#### Scenario: A bridge-origin prompt is skipped

- **WHEN** the session history contains an owner message admitted from Telegram
- **THEN** the import sends no second copy of that prompt

#### Scenario: A repeated selection imports nothing

- **WHEN** the owner selects the same session again after a completed import
- **THEN** no imported message is sent twice

#### Scenario: A failed import resumes above the watermark

- **WHEN** the host restarts during an import after some messages were sent
- **THEN** the next selection imports the remaining events and repeats no delivered message

#### Scenario: An imported prompt is not echoed again

- **WHEN** an imported owner prompt is observed again after the import
- **THEN** the bridge sends no live echo for it

#### Scenario: Tool and reasoning events are skipped

- **WHEN** the session history contains tool calls, tool results, command payloads, or reasoning
- **THEN** none of them appears in the topic

#### Scenario: An archived session imports nothing

- **WHEN** the selected session is archived
- **THEN** no history is imported and the archived notice is sent instead

## MODIFIED Requirements

### Requirement: Durable bridge state

The bridge SHALL persist the instance id, bot id, owner id, bound group id, offset, uncommitted
offset, topics, pending questions, the journal, the per-session owner-echo watermark, the per-topic
history cutoff, the per-session history-import watermark, and the `/new` operation state (returned
session id, creation, admission, topic uncertainty, and confirmation) with an atomic write. Only
archived mappings, pending questions, settled journal entries, and retired watermarks SHALL be
bounded; live topic mappings and live watermarks are exempt. Startup SHALL
capture the stored binding before any identity write and confirm the bot identity and configured
instance id before using stored state. A binding written before the instance id existed SHALL be
adopted once only when its stored bot id, owner id, and bound group id are all present and match the
configuration. A legacy binding with a missing or mismatched identifier MUST NOT be adopted; its
journal SHALL settle from durable receipts and delivery SHALL stay suspended until `/start`. A bot or
owner mismatch MUST reset routing state, and a foreign instance binding MUST NOT be adopted.

#### Scenario: Restart keeps routing

- **WHEN** the host restarts with a matching identity and instance binding
- **THEN** the offset, live topics, pending questions, owner-echo watermark, and journal are
  restored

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

#### Scenario: A history import survives a reload

- **WHEN** the host restarts after a selection imported part of the session history
- **THEN** the history cutoff and the import watermark are restored and the next selection imports only
  the remaining events

#### Scenario: A `/new` operation survives a reload

- **WHEN** the host restarts between the create response and the command settlement
- **THEN** the returned session id, admission, topic, and confirmation state are restored and the
  replay follows the recovery rules

#### Scenario: Corrupt state falls back

- **WHEN** the state file cannot be parsed
- **THEN** the bridge starts from defaults
