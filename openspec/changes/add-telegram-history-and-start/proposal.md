# Proposal

## Why

The bridge mirrors live assistant text, echoes new GUI prompts, and can start a session from
Telegram, but a chat has no Telegram presence until its first turn and its topic starts empty:
earlier owner prompts and assistant answers never appear. The owner cannot tell from Telegram that a
new chat exists, and cannot recover the conversation that happened before the topic was linked.

## What Changes

- Announce each new root session in the General topic with one notice and one inline **Open** action.
  The notice does not create a topic; the action routes through the existing session selection. A
  session the bridge itself creates for `/new` keeps its existing confirmation and is not announced
  twice. Subagent and fork sessions, archived sessions, sessions that already have a topic, and
  suspended delivery are skipped. The announcement is at-most-once in memory and is not replayed
  after a restart.
- When the owner selects a root session, create or link its topic and import the prior conversation:
  each direct owner prompt with string text becomes one quoted `You:` message and each assistant
  text message becomes one formatted Telegram HTML message, in event order. The import stops at the
  topic's recorded history cutoff (the events before the topic was created), so the live message that
  created a topic is never repeated. Tool calls, tool results, command payloads, reasoning, commands,
  bridge-origin prompts, and non-direct sources are skipped. The shared group rate budget applies,
  and durable per-session watermarks make the import idempotent across retries and reloads; a repeated
  selection imports only events above the watermark.
- Keep `/new` as the only session-creation path. This change adds no second creation API, no new
  session type, and no new command.
- The operator prerequisite stays machine-local: the dev profile needs its `instanceId`. Without it
  the bridge remains inert and none of this is observable.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `telegram-bridge`: add a session-start announcement with an Open action, add history import on
  session selection with a durable cutoff and import watermark, and extend the durable bridge state
  requirement with the history cutoff and import watermark.

## Impact

- `packages/plugin-telegram/src/host/index.ts`, `bridge.ts`, `session-observer.ts`, `topics.ts`,
  `state.ts`, `surfaces.ts`, and `router.ts` as needed, with their tests.
- `docs/telegram.md`, `packages/plugin-telegram/README.md`, and `docs/plugins.md`.
- The state file gains a per-topic history cutoff and a per-session history-import watermark. The
  change is additive to the existing state file and needs no version bump, dependency, or DSH core
  change.
