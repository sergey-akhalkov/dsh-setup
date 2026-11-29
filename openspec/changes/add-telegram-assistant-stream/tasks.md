# Tasks

Lane plan: one serial lane over `packages/plugin-telegram/**`, `docs/telegram.md`,
`docs/plugins.md`, root `README.md`, and the generated setup output. The change adds no config or
state field, so no shared contract is serialized before the lane starts.

## 1. Stream assistant text — `packages/plugin-telegram/src/host/surfaces.ts`, `packages/plugin-telegram/src/host/session-observer.ts`

- [x] 1.1 Parse an `assistant/message` event into its turn, message identity, and joined text blocks: require a string `text` field, skip tool, reasoning, and non-string blocks, and prefix the message-id and event-sequence identity namespaces so an explicit `seq:7` id cannot collide with an ID-less event at sequence 7.
- [x] 1.2 Forward each parsed message once per identity through `outbox.sendResolved`, checking delivery eligibility when the event arrives, refusing and warning (even without a topic) when suspended, and keeping tool blocks, tool results, commands, subagent sessions, archived topics, and refused identities out of the send path.
- [x] 1.3 Suppress the turn-end completion when the final assistant message identity was delivered or refused this turn, keep the no-text fallback and the error path unchanged, and clear the per-turn identity state at turn end.

## 2. Delivery safety — `packages/plugin-telegram/src/host/outbox.ts`, `packages/plugin-telegram/src/host/topics.ts`

- [x] 2.1 Resolve only an active, unarchived topic mapping at dispatch and before each retry; cancel the send when the mapping is ineligible instead of falling back to the General topic.
- [x] 2.2 Record the identity of a send the outbox refuses at dispatch, and record the identity refused at arrival, so the completion suppresses both and a suspended message is never replayed.

## 3. Tests — `packages/plugin-telegram/test/topics-observer.test.ts`, `packages/plugin-telegram/test/outbox.test.ts`, `packages/plugin-telegram/test/support/fakes.ts`

- [x] 3.1 Test arrival-time suspension with no topic, resume immediately before turn end, and dispatch-time suspension: each produces a warning and no replayed completion.
- [x] 3.2 Test that a queued message is cancelled when its topic is archived before dispatch, and that a resolved send is cancelled when its mapping is ineligible at dispatch or during a retry.
- [x] 3.3 Test that a repeated identity not adjacent to the final text (A, B, A) is not re-sent at turn end, and that an explicit `seq:`-like id and an ID-less event at the same sequence are distinct.
- [x] 3.4 Test that joined text blocks keep their order and skip tool, reasoning, and object-valued text blocks, and keep the existing forwarding, fallback, trim, and archive tests passing.

## 4. Documentation and verification — `docs/telegram.md`, `docs/plugins.md`, `packages/plugin-telegram/README.md`, `packages/plugin-telegram/package.json`, `README.md`, `packages/plugin-telegram/lib/**`, `packages/setup/**`

- [x] 4.1 Document the streamed, once-per-message behavior, the suspension refusal and no-replay rule, the archived-topic dispatch cancellation, the one-message rate-budget cost, and the mid-turn reload suppression limit.
- [x] 4.2 Run `pnpm build`, `pnpm gen`, `pnpm exec vitest run packages/plugin-telegram/test`, `pnpm typecheck`, and `pnpm lint`; commit the generated output with its sources.
- [ ] 4.3 Run the final `pnpm check` handoff gate and `pnpm gen:check` on a quiet machine and record the outcome; the touched-scope commands above passed, while unrelated workflow and worktree suites timed out in the implementation environment.

## 5. Integration-review fixes — `packages/plugin-telegram/src/host/session-observer.ts`, `packages/plugin-telegram/test/topics-observer.test.ts`, `packages/plugin-telegram/test/support/fakes.ts`, `openspec/changes/add-telegram-assistant-stream/specs/telegram-bridge/spec.md`, `docs/telegram.md`

- [x] 5.1 Key every turn's delivered/refused/uncertain identities by session and turn, delete only the completed turn's entry, and test two consecutive turns while the first send is held.
- [x] 5.2 Record a refusal with a warning when the gate closes between arrival and the first topic lookup, and test that no completion replays the text after resume.
- [x] 5.3 Record an uncertain identity on a network send failure, warn, and suppress duplicate-event and completion resends; test a transport that may have accepted the message before timing out.
- [x] 5.4 Record a forbidden send as refused so the completion does not replay it after rights return, and test 403 → rights restored → turn end.
- [x] 5.5 Retain the formatting choice with a retained completion and flush error notices as plain text; test a Markdown-shaped error retained before topic activation.

## 6. Turn-boundary hardening — `packages/plugin-telegram/src/host/session-observer.ts`, `packages/plugin-telegram/src/host/topics.ts`, `packages/plugin-telegram/test/topics-observer.test.ts`, `packages/plugin-telegram/test/support/fakes.ts`

- [x] 6.1 Key handled identities by session and turn, ignore events for closed turns behind a per-session watermark, and never resend from a repeated turn end or a late duplicate.
- [x] 6.2 Read delivery eligibility before the first topic lookup so a gate closed at the lookup and reopened before resume still records the refusal with a warning.
- [x] 6.3 Queue no-thread text through the live resolver, consult the workspace archive registry before creation or replacement, and send agent errors through the live resolver instead of a captured thread.
- [x] 6.4 Capture delivery eligibility at turn-end arrival, refuse a suspended completion with its cleanup, and treat an ambiguous 5xx like a network outcome for suppression.
- [x] 6.5 Test closed-turn duplicates, fast resume, topic recovery before the FIFO slot, suspended turn-end completions, 5xx uncertainty, archived-session creation, live-thread agent errors, reload scope for refused and uncertain text, and a short turn ending during a slot wait.

## 7. Title adoption and legacy normalization — `packages/plugin-telegram/src/host/topics.ts`, `packages/plugin-telegram/test/topics-observer.test.ts`, `openspec/changes/add-telegram-assistant-stream/specs/telegram-bridge/spec.md`

- [x] 7.1 Normalize legacy stored titles through `displayTitle` in every topic name, adopt the live title while keeping the marker, retry a gated or failed edit on the next eligible event, and update the stored title only after Telegram accepts it.
- [x] 7.2 Test suspended-title retry, idle rename with the adopted title, legacy stored title rename, and the no-rename archived rule.

## 8. Formatter and cap — `packages/plugin-telegram/src/host/format.ts`, `packages/plugin-telegram/src/host/outbox.ts`, `packages/plugin-telegram/test/format.test.ts`, `packages/plugin-telegram/test/outbox.test.ts`

- [x] 8.1 Convert only matched, word-bounded emphasis, keep images and mismatched markers literal, render code-labeled links, and allow balanced parentheses in HTTP(S) URLs.
- [x] 8.2 Apply `maxTextChars` to the rendered visible text so a short label with a long URL survives, trim oversized rendered text with whole entities and closed tags, reserve a group slot for the plain fallback, and recheck a moved shared deadline after each wake.
- [x] 8.3 Test the supported and literal formatter pairs, images and code-labeled links, balanced URLs, short-label-long-URL, oversized rendered trimming, fallback slot use, and deadline recheck.
