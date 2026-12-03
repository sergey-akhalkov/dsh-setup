# Proposal

## Why

The Telegram bridge currently forwards a root session's final assistant text only when the turn ends.
During a long turn the session topic shows nothing but the typing indicator, and an intermediate
assistant message — a progress note or the reasoning before a tool call — stays invisible until the
turn completes. The owner asked to see each assistant text message as it happens.

## What Changes

- Forward every `assistant/message` session event of a root session that carries assistant text as
  its own new Telegram message in that session's topic — or several ordered messages when it exceeds
  the per-part budget — in event order, while the turn runs. Only string text blocks are forwarded;
  tool-call blocks, tool results, command events, reasoning blocks, and non-string text never reach
  the group.
- Deduplicate by assistant message identity: each message identity produces its ordered Telegram
  message(s) even when the same event is observed twice, and an ID-less event never collides with an
  explicit `seq:`-shaped id.
- Check delivery eligibility when the assistant event arrives; a message observed while delivery is
  suspended is refused with a warning (even without a topic) and is never queued or replayed.
- Require an active, unarchived topic mapping at dispatch and before each retry; a queued message or
  retry is cancelled instead of reaching an archived thread or the General topic.
- Keep the turn-end completion for text that was not streamed (including the no-text fallback), and
  suppress the completion when this turn already delivered or refused that message identity.
- Send streamed text through the existing outbox queue, audience gate, group rate budget, and
  `maxTextChars` per-part splitting. No new configuration or durable state.
- Render streamed and completed assistant text as Telegram HTML through one formatter: only the
  supported Markdown subset becomes entities, every other character stays literal, and a rejected
  entity parse is retried once as stripped plain text. Approval, question, and notice sends stay
  unformatted.
- Adopt the live host title on an existing active topic without losing its working/idle marker, and
  render missing, empty, and legacy `Session ...` titles as `Untitled`.
- Update the user documentation, including the mid-turn reload limit and the rate-budget cost.

## Capabilities

### Modified Capabilities

- `telegram-bridge`: assistant text now arrives during the turn as one or more ordered messages per
  assistant message, a suspended message is refused once and never replayed, an archived mapping
  accepts no queued text, and the completion no longer repeats a message this turn already handled.

## Impact

- `packages/plugin-telegram/src/host/session-observer.ts`, `surfaces.ts`, `outbox.ts`, and
  `topics.ts`, with their tests.
- `docs/telegram.md`, `docs/plugins.md`, the plugin README and package description, and the root
  README row.
- The delta spec under `openspec/changes/add-telegram-assistant-stream/specs/telegram-bridge/` now
  MODIFIES the parent's "Completion and error notifications" and "Rate-limited delivery"
  requirements, so `add-telegram-bridge` archives first and this change second.
- Message volume per turn grows; every streamed message and each split part consumes one slot of the
  existing group rate budget. No DSH core, session format, or Telegram API change.
