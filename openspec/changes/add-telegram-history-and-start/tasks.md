# Tasks

## 1. State contract

- [ ] 1.1 Add `historyCutoffSeq` to the persisted `TopicRecord` in `state.ts`, load and validate it as a non-negative integer, and serialize it; verify a round-trip and an invalid value with `pnpm exec vitest run packages/plugin-telegram/test/config-state.test.ts`.
- [ ] 1.2 Add the per-session `historyImportedSeq` map and its claim method to `StateStore`, retire it with the owner-echo watermark and on a binding reset, and verify round-trip, caps, and retirement in `config-state.test.ts`.
- [ ] 1.3 Add the exclusive cutoff argument to `TopicManager.ensure` and `ensureNew`, persist it only when a record is created, and verify a new record stores it while an existing record keeps its stored value in `pnpm exec vitest run packages/plugin-telegram/test/topics-observer.test.ts`.

## 2. Session-start notice

- [ ] 2.1 Subscribe to the Host `session/created` event in `index.ts` and add `Bridge.sessionStarted` with the root, active-delivery, archive, existing-topic, and in-memory dedupe filters; verify each filter with a focused test in `pnpm exec vitest run packages/plugin-telegram/test/startup.test.ts`.
- [ ] 2.2 Render the General notice with the title or `Untitled` and the `sel:<sessionId>` Open button, and verify the text and callback reach `selectSession` in `startup.test.ts`.
- [ ] 2.3 Set a `creatingNewSession` flag around `sessionController.create` and verify a `/new` session produces no start notice while the command confirmation remains the only new-session message in `pnpm exec vitest run packages/plugin-telegram/test/bridge-journal.test.ts`.

## 3. History import

- [ ] 3.1 Add a history resolver over the live `sessions.get` snapshot and the cold `sessionQuery.inspectSession` log, returning only direct owner prompts and assistant text before the cutoff; verify live, cold, missing-query, bridge-origin, and tool/reasoning cases in `pnpm exec vitest run packages/plugin-telegram/test/history.test.ts`.
- [ ] 3.2 Add the observer-queue import loop that claims the durable watermark before each send, claims the owner-echo watermark for imported prompts, reuses the quote and formatted-split delivery, and skips non-text events; verify order, at-most-once on a simulated crash, oversized split, and no completion or error messages in `pnpm exec vitest run packages/plugin-telegram/test/topics-observer.test.ts`.
- [ ] 3.3 Extend `Bridge.selectSession` to compute a selection cutoff, use an existing record's stored cutoff, send the link confirmation, and enqueue the import; verify a new topic, a live-created topic that imports only pre-trigger history, a repeated selection that imports nothing, and an archived selection that imports nothing in `pnpm exec vitest run packages/plugin-telegram/test/bridge-journal.test.ts`.
- [ ] 3.4 Pass the trigger event sequence as the cutoff when the observer creates a topic from an owner echo, a `turn/start`, or a first assistant message; verify each path records the cutoff and sends no history before its live message in `topics-observer.test.ts`.

## 4. Documentation

- [ ] 4.1 Document the start notice, the Open action, the selection import, the cutoff and watermark behavior, the at-most-once and rate-limit limits, and the no-backfill rule for pre-change topics in `docs/telegram.md`, `packages/plugin-telegram/README.md`, and `docs/plugins.md`; verify by reading each changed section against the tests and run `pnpm exec biome check --write docs/telegram.md docs/plugins.md packages/plugin-telegram/README.md`.

## 5. Integration and generated output

- [ ] 5.1 Extend the packaged-host acceptance in `acceptance.test.ts` to bind a fake Telegram server, create a root session, assert the start notice and its Open callback, select the session, and assert the imported owner quote and assistant text; verify with `pnpm exec vitest run packages/plugin-telegram/test/acceptance.test.ts`.
- [ ] 5.2 Run `pnpm build`, `pnpm gen`, `pnpm gen:check`, and `git diff --exit-code` after committing the source, and verify the committed `lib/**`, plugin patch, and vendored setup output match their sources.
- [ ] 5.3 Run `pnpm check` and `openspec validate add-telegram-history-and-start --type change --strict`, and record both results in the change.

## Workflow follow-up

- Run a task review for every checked task and `pnpm reviews:check --change add-telegram-history-and-start` before archiving; archive through the CLI after the reviews and spec sync.
- The owner adds the machine-local `instanceId` and observes a live start notice and selection import; no token, owner id, chat id, or machine path enters a tracked file.
- Release only when the owner asks.
