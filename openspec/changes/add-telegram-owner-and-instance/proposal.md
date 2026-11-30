# Proposal

## Why

The Telegram bridge mirrors assistant output, but not the owner's own input: text typed in the Web GUI
never reaches the topic, so a session reads as one-sided answers and the owner cannot tell from
Telegram which request produced the reply. Starting a session still requires the desk, because the
bot has no way to begin one. And the documented "one bot per machine" rule is only prose: two hosts
configured with the same bot token and owner id compete for one `getUpdates` stream, and a binding
keyed only by chat id cannot prove which instance a persisted group belongs to. The owner asked for
all three behaviors.

## What Changes

- Forward each direct owner prompt, typed in the DSH GUI, into that session's topic as one **quoted**
  new message: Telegram HTML `<blockquote>` with a short `You:` label, owner text escaped so its
  Markdown and literal HTML stay literal. Root sessions only, once per prompt, in event order, one
  group-queue slot, the configured text cap, and the existing plain-text fallback. Skip prompts the
  bridge itself admitted from Telegram (its reserved request-id namespace), bridge commands, retried
  prompts, question replies, subagent and fork sessions, and anything observed while delivery is
  suspended or the topic is archived; a skipped echo is never queued or replayed.
- Add `/new <idea>` in the General topic: create a new ordinary root session through the live Host's
  session-creation API, create and link its forum topic, and admit the idea to it. The command is
  journaled like every other staged action; it reuses its own created session on a replay and admits
  the idea at most once. Empty input gets a usage notice, a create/topic/prompt failure gets one
  notice, and a host without the creation method gets an honest refusal naming
  `sessionController.create`. A `/panel` button is optional in the request and is not part of this
  change.
- Make the binding per instance: a required machine-local `instanceId` joins the bot id, owner id,
  and chat id in the persisted binding; routing records, questions, queued sends, and the journal are
  scoped to that binding. One instance owns one bot token and one private group, so each machine has
  its own bot and group. A pre-existing single-`chatId` state is adopted once at startup only when
  its bot id, owner id, and group id all match; a foreign-instance or changed binding suspends
  delivery until the owner sends `/start` in the configured group. The shared-token and single-bridge
  routing alternatives are rejected: Telegram allows one `getUpdates` consumer per bot, and a single
  polling process would make each machine depend on the other's host.
- Update `docs/telegram.md` (owner echo, `/new`, multiple machines, `instanceId`, and migration),
  the package README, and `docs/plugins.md`; add focused tests beside each module. No DSH core,
  session-format, or dependency change.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `telegram-bridge`: owner GUI prompts are echoed as quoted messages, `/new` can start a root
  session, and the binding is keyed by instance id, group id, and owner id with a one-time migration
  from the current `chatId` binding. This change archives third, after `add-telegram-bridge` first
  and `add-telegram-assistant-stream` second.

## Impact

- `packages/plugin-telegram/src/host/config.ts`, `state.ts`, `bridge.ts`, `surfaces.ts`,
  `session-observer.ts`, `router.ts`, `format.ts`, `outbox.ts`, and `index.ts`, with their tests.
- `docs/telegram.md`, `docs/plugins.md`, and `packages/plugin-telegram/README.md`; the setup
  defaults comment that names the required machine-local values.
- The generated `packages/plugin-telegram/cordis.patch.yml`, `lib/**`, and the vendored setup output
  after the implementation build; no generated file is part of this proposal commit.
- Machine-local configuration gains `instanceId`; the token, owner id, chat id, and instance id stay
  out of the repository, logs, and fixtures. No new dependency.
- Explicitly out of scope: the optional `/panel` new-session button, media, multiple owners, session
  deletion, automatic provisioning of a bot token or group, and a shared-token or single-bridge
  multi-host deployment.
