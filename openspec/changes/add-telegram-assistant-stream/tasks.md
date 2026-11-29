# Tasks

Lane plan: one serial lane over `packages/plugin-telegram/**`, `docs/telegram.md`,
`docs/plugins.md`, root `README.md`, and the generated setup output. The change adds no config or
state field, so no shared contract is serialized before the lane starts.

## 1. Stream assistant text

Owned: `packages/plugin-telegram/src/host/surfaces.ts`,
`packages/plugin-telegram/src/host/session-observer.ts`.

- [x] 1.1 Add one parser that reads an `assistant/message` event into its turn, message identity, and joined text blocks (undefined without text), and reuse it from the turn-end assistant-text read.
- [x] 1.2 Forward each parsed message once per identity through `outbox.sendResolved` with the live topic lookup and `maxTextChars`; keep tool blocks, tool results, commands, subagent sessions, archived topics, and suspended delivery out of the send path.
- [x] 1.3 Suppress the turn-end completion when its text equals the last forwarded text for the turn, keep the no-text fallback and the error path unchanged, and clear the per-turn identity state at turn end.

## 2. Tests

Owned: `packages/plugin-telegram/test/topics-observer.test.ts`,
`packages/plugin-telegram/test/support/fakes.ts`.

- [x] 2.1 Test that each assistant text message is forwarded once in order, that a duplicate event and the completion produce no second message, and that an oversized assistant message is trimmed to the cap.
- [x] 2.2 Test that tool-call blocks, tool results, and command events are never forwarded, and that a turn without assistant text still sends the fallback completion.
- [x] 2.3 Test that suspension sends nothing, records a warning, and does not replay the dropped text after resume, and that an archived topic stops streaming.
- [x] 2.4 Keep the existing turn-end tests aligned with the new ordering (the idle rename follows the last forwarded message).

## 3. Documentation and verification

Owned: `docs/telegram.md`, `docs/plugins.md`, `packages/plugin-telegram/README.md`,
`packages/plugin-telegram/package.json`, `README.md`, generated `packages/plugin-telegram/lib/**`
and `packages/setup/**`.

- [x] 3.1 Update the user documentation: assistant text streams per message, tool payloads stay local, the completion does not repeat streamed text, and the existing cap and rate budget apply.
- [x] 3.2 Run `pnpm build`, `pnpm gen`, `pnpm exec vitest run packages/plugin-telegram/test`, `pnpm typecheck`, `pnpm lint`, and `pnpm gen:check`; commit the generated output.
