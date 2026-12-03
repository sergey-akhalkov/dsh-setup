# Proposal

## Why

A DSH session exists only while its host process runs, and the Web GUI answers only on the local
machine. Away from the desk the owner cannot see that a turn finished or failed, and a pending
question or tool approval stalls the agent with nobody to answer it. A Telegram bot is issued by
@BotFather immediately, needs no verification, and a private forum group gives every session its
own topic.

## What Changes

- New Host-only bundle `@dsh-setup/plugin-telegram` mounted as row `dsh-setup-telegram`, with no
  Client half; the private forum group is the whole interface. It long-polls Telegram updates over
  outbound HTTPS and never opens a port or a public URL.
- One private forum group per machine, bound by the owner's `/start` in the configured group; the
  binding is persisted before any session content and a different chat cannot rebind it. The bot is
  its administrator with the topic-management right, so it receives ordinary group messages without
  a privacy-mode change; the group stays invite-only.
- One topic per root session, created lazily and named from the session title with a state icon
  (working, idle, archived). Subagent sessions and fork children get no topic. Archiving renames
  the topic and stops routing; the history stays.
- A completed turn sends one new message in its topic with the final text (bounded and trimmed);
  an error sends one message. Telegram never notifies on an edit, so no notification relies on
  editing; state changes edit the topic name quietly.
- Questions and approvals arrive as topic messages with inline keyboards. A single-select single
  question resolves on the press; multi-select and multi-question calls resolve on a complete
  batch. A custom answer is a reply to the question message. The first substantive answer from
  Telegram or the Web GUI wins; the losing GUI card is accepted P1 and a late click is inert.
- Text typed in a topic is admitted to that session through `sessionController.prompt`, resuming a
  cold one; `/stop` cancels it; the General topic is a panel with `/sessions` and never routes bare
  text.
- Every authorized prompt is journaled with its exact text, target topic, and stable request id
  before admission, together with the next update offset as uncommitted. The offset advances and
  the entry retires only after the target session's persistence flush succeeds; a vanished target
  is terminal and reported; a first-page crash replays from the journal.
- One bot per machine with its own token: Telegram allows one `getUpdates` consumer per bot, and
  separate bots keep machines independent.
- The bot token, the owner id, and the configured group id are machine-local profile values. Without
  a token or owner id the plugin is inert.
- Setup integration: the setup bundle inserts the row disabled by default and ships the generated
  patch; the owner activates it with the documented profile override (`disabled: false`, token,
  owner id, chat id). A documentation page covers the group, the bot rights, the binding, and the
  token.
- Explicitly out of scope: webhook transport, media, and multiple owners.

## Capabilities

### New Capabilities

- `telegram-bridge`: one private forum group with a topic per root session, notifications,
  questions and approvals, remote prompt and stop, and durable bridge state.

### Modified Capabilities

None: no existing capability's requirements change. The added row is covered by the generic
setup-composition requirements.

## Impact

- New package `packages/plugin-telegram/**` (manifest, fragment, locale, icon, README, tests), its
  generated `cordis.patch.yml`, and a new entry in the root `tsconfig.json` project references.
- `packages/setup/defaults.yml` plus the regenerated setup patch and vendored tree;
  `docs/plugins.md`, root `README.md`, and a new `docs/telegram.md`.
- New spec `telegram-bridge` after sync.
- Machine-local configuration only: the token, the owner id, and the group id live in the profile
  patch, never in the repository, logs, or test fixtures.
- No change to DSH core, the session format, or existing plugins.
