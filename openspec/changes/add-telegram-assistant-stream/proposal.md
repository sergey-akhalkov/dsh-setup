# Proposal

## Why

The Telegram bridge currently forwards a root session's final assistant text only when the turn ends.
During a long turn the session topic shows nothing but the typing indicator, and an intermediate
assistant message — a progress note or the reasoning before a tool call — stays invisible until the
turn completes. The owner asked to see each assistant text message as it happens.

## What Changes

- Forward every `assistant/message` session event of a root session that carries assistant text as
  its own new message in that session's topic, in event order, while the turn runs. Only text blocks
  are forwarded; tool-call blocks, tool results, and command events never reach the group.
- Deduplicate by assistant message identity: one message produces one Telegram message even when the
  same event is observed twice.
- Keep the turn-end completion for text that was not streamed (the no-text fallback), and suppress
  the completion when it would repeat the last streamed text.
- Send streamed text through the existing topic resolution, outbox queue, audience gate, group rate
  budget, `maxTextChars` trimming, suspension, and archive behavior. No new configuration or state.
- Update the user documentation for the new behavior.

## Capabilities

### Modified Capabilities

- `telegram-bridge`: assistant text now arrives as one message per assistant message during the turn,
  and the completion no longer repeats text that was already streamed.

## Impact

- `packages/plugin-telegram/src/host/session-observer.ts` and `surfaces.ts`, with their tests.
- `docs/telegram.md`, `docs/plugins.md`, the plugin README and package description, and the root
  README row.
- A new delta spec under `openspec/changes/add-telegram-assistant-stream/specs/telegram-bridge/`.
- Stacked on the open `add-telegram-bridge` change: the `telegram-bridge` capability is not yet in
  the main specs, so this change's delta contains only ADDED requirements. Archive order is
  `add-telegram-bridge` first; the added "Streamed completion suppression" requirement then
  supersedes the completion-repeat clause in that change's "Completion and error notifications".
- Message volume per turn grows; delivery stays within the existing group rate budget. No DSH core,
  session format, or Telegram API change.
