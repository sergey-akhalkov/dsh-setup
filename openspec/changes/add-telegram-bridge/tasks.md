# Tasks

Lane plan: one serial lane over `packages/plugin-telegram/**`, `packages/setup/**`, `docs/**`,
`pnpm-lock.yaml`, and the root `tsconfig.json`. The serial gate is the single generated
`packages/setup` patch and vendored tree produced by one `pnpm gen`, together with the shared root
TypeScript project list and lockfile: every phase edits the same new package, its tests, or that
shared output, so the phases below are ordered work in one lane and are never dispatched in
parallel. Tests live beside the module they cover in the same phase.

## 1. Package, config, and state

Owned: `packages/plugin-telegram/package.json`, `packages/plugin-telegram/tsconfig.json`,
`packages/plugin-telegram/cordis.fragment.yml`, `packages/plugin-telegram/src/host/config.ts`,
`packages/plugin-telegram/src/host/state.ts`, `packages/setup/defaults.yml`, `pnpm-lock.yaml`, root
`tsconfig.json`.

- [x] 1.1 Scaffold `packages/plugin-telegram` from the Host-only shape of `packages/plugin-rust`: manifest with the repository `engines.dsh`, exports for the patch, fragment, locale, and icon, the `dsh-setup-telegram` fragment row, `locale/en.json`, `icon.svg`, and `README.md`; add no install-time scripts, and record the new workspace importer in `pnpm-lock.yaml` so `pnpm install --frozen-lockfile` passes.
- [x] 1.2 Define `Config` (`enabled`, `token`, `ownerId`, `chatId`, `pollTimeoutSec`, `debounceMs`, `maxTextChars`, `approvalWaitMs`, `questionTtlMs`) with documented defaults and the inert startup path that logs one line and makes no Telegram request when the token, owner id, or chat id is missing.
- [ ] 1.3 Implement the state module: atomic read/write of `.dsh-setup-telegram.json`, `getMe` identity confirmation and a persisted-binding comparison with `chatId` before any poll, replay, or send, a binding written before any session content, binding-scoped routing records, bot and owner mismatch reset, topics with `creating`, `active`, and `failed` states plus a retry-consumed flag written before the retry is issued, live mappings exempt from every cap, bounded archived mappings, `pending`, staged page actions, an audience-verification timestamp that expires past Telegram's retention window, and settled journal entries, journal entries carrying exact text, resolved DSH session id, target thread, request id, and the uncommitted offset, and defaults on a missing or unparsable file.
- [x] 1.4 Register `packages/plugin-telegram` in the root `tsconfig.json` project references, build it, then add the `dsh-setup-telegram` row to `packages/setup/defaults.yml` disabled and run `pnpm gen`; commit the generated setup patch, vendored tree, and lockfile.
- [x] 1.5 Test the state module: identity change resets routing, a changed chat id suspends delivery, a corrupt file falls back, a `creating` topic survives a restart, live mappings are never evicted, and the journal keeps a resolved DSH session id.

## 2. Telegram client and polling

Owned: `packages/plugin-telegram/src/host/telegram-client.ts`,
`packages/plugin-telegram/src/host/poll.ts`, `packages/plugin-telegram/src/host/outbox.ts`, and
their tests.

- [ ] 2.1 Run the live spike first and record it in `docs/telegram.md`: `createForumTopic` with a title at and above the 128-character limit, `sendMessage` with `message_thread_id`, a quiet `editForumTopic` observed by a member, a topic reply carrying `message_thread_id` and `reply_to_message`, ordinary group messages arriving with privacy mode enabled for an administrator, and `getChatMemberCount` and `chat_member` updates for a two-member group. (Blocked: no bot token, private forum group, or owner chat id is available in this environment; the transport seam and fake-server tests are implemented, and docs/telegram.md records the unrun spike.)
- [x] 2.2 Implement the client over `fetch`: `getMe`, `getChatMemberCount`, `getChatMember`, `getUpdates` with `allowed_updates` including `chat_member` and `my_chat_member`, `sendMessage`, `editMessageText`, `deleteMessage`, `answerCallbackQuery`, `sendChatAction`, `createForumTopic`, and `editForumTopic`; disable link previews on every send and edit carrying session text; classify 401, 403, 400 thread-not-found, 409, 429 with `retry_after`, network, 5xx, and an unknown topic-creation outcome.
- [ ] 2.3 Implement the long-poll loop with `timeout` and the stored offset; stage every authorized action of a fetched page durably before its first side effect; advance the offset only across a contiguous prefix of settled updates; cancel the in-flight poll on unload; stop after a 401 and back off on 409.
- [x] 2.4 Implement one outbound queue per group: the documented group limit of about twenty messages per minute, the short-term per-chat spacing, `retry_after`, coalesced topic-name edits, typing while a turn runs, and trimming to `maxTextChars`.
- [x] 2.5 Test against a local fake Telegram server: identity, offset resume, 409, 429 with `retry_after`, thread-not-found replacement, an unknown topic-creation outcome retried once, a sustained burst across several topics within the group budget, member-count and membership updates including a demotion, `link_preview_options.is_disabled` on a completion send and on an actionable edit containing a URL, and trimming.

- [ ] 2.6 Persist the update stream on every journal entry, receipt, the poll cursor, and request identity; restore pending entries from every stream and advance the polling cursor only from the current stream's settled prefix. Test a restart before the drain in both id orders and delivery of the next page.
- [ ] 2.7 Preserve the bot-level last-update time across bind and rebind and distinguish a fresh update from a redelivery; omit a stored offset whose sequence may have expired. Test a lower-id command after a quiet binding and after a redelivered page.

## 3. Topics, archive, and notifications

Owned: `packages/plugin-telegram/src/host/session-observer.ts`,
`packages/plugin-telegram/src/host/topics.ts`, and their tests.

- [x] 3.1 Subscribe to `session/event`, `agent/error`, and `workspace/session-archived`; filter to root sessions; derive turn completion, turn error, agent error, and the last assistant text; correlate a paired `agent/error` and turn-end error into one failure.
- [x] 3.2 Create one topic per root session through the `creating`/`active`/`failed` state with one name formatter that reserves the state marker and truncates to the limit; the recorded retry runs at startup or after connectivity recovers in the same process; a second unknown creation marks the session failed and offers an explicit retry in the panel; create a topic on selection of a cold session; never evict a live mapping.
- [x] 3.3 Rename a topic with the state icon on a quiet edit, rename an archived session with a marker and stop routing, reconcile the archive registry before the journal drain and report an admitted-and-flushed entry as delivered rather than skipped, treat a never-admitted prompt as terminal, and replace a missing thread once.
- [x] 3.4 Test: a paired failure sends one message, a standalone agent error sends one, subagent stays silent, a completion sends one trimmed message, an idle archive stops routing, a restart reconciles an archive before replay, an archived-before-replay prompt is skipped, a title at and above the limit is truncated, a second unknown creation asks the owner, the cap retires only archived mappings, and a missing thread is replaced once.

## 4. Questions and approvals

Owned: `packages/plugin-telegram/src/host/questions.ts`,
`packages/plugin-telegram/src/host/approvals.ts`, and their tests.

- [x] 4.1 Register both waterfall listeners with `{ prepend: true }` ahead of GUI forwarding; start `next()` independently of Telegram delivery; track the downstream settlement and GUI liveness with `hasLiveClient()` so a permanent Telegram failure settles with the no-answer outcome when the downstream declined or no client is live.
- [ ] 4.2 Add the question listener: a single single-select question resolves on the press; a custom reply resolves a single-question call; an approval-intent question shows its required scope detail before any action button and refuses free text; in a multi-question call a bare reply is refused and the numbered form is required; multi-select and multi-question calls resolve on a complete batch; a form exceeding the keyboard and text budgets is split with stable numbers and one call identity. When a split form mixes an approval-intent question with ordinary ones, the approval keeps its button on the last part and the ordinary questions keep the numbered lines; the button decision plus the numbered answers complete as one batch, and a numbered reply that leaves the approval unanswered is refused.
- [x] 4.3 Persist pending question metadata and implement the late answer: verify from the session log that the call is still open before resolving the live root agent, recheck at delivery, and report a closed call without attaching an agent.
- [x] 4.4 Add the approval listener: tool name and reason with Allow and Reject, `allowed-once` and `rejected`, the bounded wait that fails closed, and the outage rules; give every actionable copy a call marker and its own copy identifier, answer only from the current copy, and retry an unknown send outcome on its own timer bound to the same call.
- [x] 4.5 Settle directionally: when the GUI wins, edit the Telegram message; when Telegram wins, record the decision, strip the keyboard, and verify a late GUI click cannot change it.
- [ ] 4.6 Test both race directions, the declined-client outage, the last-client disconnect, the expiry, the batch and split numbered forms, one oversized approval-and-ordinary call completing once with every question answered and free text unable to grant the approval, the custom reply for one and several questions, an approval-intent question beside an ordinary one, the late answer for an open and a closed call, the inert late click, and the actionable retry.

## 5. Inbound routing and stop

Owned: `packages/plugin-telegram/src/host/router.ts`,
`packages/plugin-telegram/src/host/journal.ts`, and their tests.

- [x] 5.1 Classify a reply by the actionable call marker and copy identifier before any prompt: an open current copy takes the answer; a superseded, settled, or expired copy is consumed with a notice and never becomes a prompt, including when the original send response was lost; other topic text routes to its session; the General topic offers the panel and never admits bare text.
- [ ] 5.2 Validate prompt content before journaling; journal every authorized prompt with exact text, resolved DSH session id, target thread, and request id before admission; persist the next offset as uncommitted; admit through `sessionController.prompt` with `mode: 'queue'`, require a `true` session flush, then advance the contiguous offset prefix and retire the entry; an absent persisted session or a permanently invalid request is terminal and reported, while a transient detach keeps the entry retryable.
- [x] 5.3 Implement `/stop`: record the open turn, synchronously re-read the live agent and the same turn with no await before `sessionController.cancel`, and cancel on replay only while that turn is current.
- [x] 5.4 Implement `/sessions` and the picker over root sessions only; selecting a session without a topic creates it and links it.
- [x] 5.5 Enforce binding and audience: compare the persisted binding with `chatId` before polling, replay, or send; the owner's `/start` in the configured group is the only pre-binding exception and is persisted before content; a different chat cannot rebind; before delivery after startup, a rebind, or a suspension lift, verify the member count is two, that the configured owner is a member, and that the bot is an administrator; expire that verification when polling was interrupted past the retention window and keep the outbox gated until fresh checks pass; suspend the outbox when `my_chat_member` reports a demotion and require fresh checks to resume; on a binding mismatch enter a binding-only polling state that accepts only `/start` in the configured chat and settles old entries from their receipts; on an authorized rebind settle the old group's records as delivered or skipped before the new outbox starts; suspend delivery on an extra member until it leaves; count other senders without content.
- [x] 5.6 Test first binding, an ineligible chat, a rebind attempt, a changed chat id suspending both groups, a successful rebind with a colliding thread id and delivered-versus-skipped old entries, `/start` behind a full old-group page, a missed join during an outage without a restart, a missed join at startup, a demotion while polling and posting still succeed followed by a join, a two-member group whose human is not the owner, an extra member suspending and leaving resuming, the routing matrix, a reply to a settled question that becomes no prompt, a reply to a superseded copy and to a copy whose send response was lost, an invalid prompt consumed once, crash before and after admission, a later command surviving a long outage, a rejected and a `false` flush, an absent session beside a valid command, a transient detach retried, a prompt archived before admission and one archived after flush, the retry-consumed crash window, a same-process creation retry, a question with no eligible destination, the current and stale stop, the General panel, the picker creating a cold topic, foreign sender, and another chat.

## 6. Documentation

Owned: `docs/telegram.md`, `docs/plugins.md`, `packages/plugin-telegram/README.md`, root `README.md`.

- [x] 6.1 Write `docs/telegram.md`: the @BotFather bot, the private forum group whose only human member is the owner with the bot as an administrator with the topic right, the complete profile override with `disabled: false`, token, owner id, and chat id, binding by `/start`, a changed chat id suspending delivery, the owner-and-bot-only condition and the fact that a join exposes existing history and cannot be revoked in forum mode, no privacy-mode change needed for an administrator, one bot per machine, topic behavior, commands, and limits.
- [x] 6.2 Add the `docs/plugins.md` table row, the root `README.md` plugin table row, and the package README with the same facts.
- [x] 6.3 Confirm the description, icon, and locale entries the generated market and detail page need.

## 7. Verification

Owned: `packages/plugin-telegram/test/**` and the generated output.

- [ ] 7.1 Run `pnpm install --frozen-lockfile`, `pnpm build` before the final `pnpm gen`, then `pnpm check`, `pnpm validate:repo`, `pnpm validate:composition`, and `pnpm validate:installer`; commit the generated output. (Full `pnpm check` deferred to the lead per the concurrent-review instruction; `pnpm install --frozen-lockfile`, typecheck, lint, build, focused tests, and the three validators passed.)
- [ ] 7.2 Run the packaged-host acceptance in a throwaway DSH_HOME with synthetic credentials: apply the documented `disabled: false` profile override and let the Host load the generated row, rewrite `fetch` for `api.telegram.org` to a local fake Telegram server, bind by the owner's `/start`, create one topic, and assert a completion send with disabled link previews and no warnings. The real-bot live matrix stays task 2.1.
- [x] 7.3 Confirm `pnpm gen:check` passes and a fresh `pnpm build` leaves `git diff --exit-code` clean.
- [ ] 7.4 Run the two-machine isolation acceptance with two throwaway state homes, distinct synthetic bot identities, and distinct groups: assert each completion lands only in its own group, stop one bridge, and verify that the surviving bridge still delivers its next completion while the stopped group receives nothing.

## 8. Lazy topic creation

Owned: `packages/plugin-telegram/src/host/session-observer.ts`,
`packages/plugin-telegram/test/topics-observer.test.ts`,
`openspec/changes/add-telegram-bridge/specs/telegram-bridge/spec.md`, `docs/telegram.md`.

- [x] 8.1 Remove the eager topic creation on the first observed session event: a title and `step/start` only update an existing active topic (title, marker, typing), a root `turn/start` creates the topic with the working marker, and the first assistant text creates the topic lazily inside its send when no live thread exists; keep the completion/activation creation path for retained content and the explicit `/sessions` selection creation, with one topic per root session, `creating` persisted before the API call, the unknown-outcome retry, and every suspension and archive rule unchanged.
- [x] 8.2 Test that session start, a title, and `step/start` create no topic; a root `turn/start` creates exactly one topic with no empty message; in a fresh session with an empty mapping and no observed `turn/start`, the first assistant text creates exactly one topic and sends the original text in it; an existing topic is reused and never recreated; a completion without a topic follows the recovery creation; and update the tests that assumed eager creation to deliver the first message where the assertion is about an existing topic.
- [x] 8.3 Update the "One topic per root session" requirement and scenarios, the design rationale, and the `docs/telegram.md` Topics paragraph to lazy creation on a root turn start, the first delivered message, or explicit selection.