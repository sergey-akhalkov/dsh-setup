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
- [ ] 4.3 Run the final `pnpm check` handoff gate and `pnpm gen:check` and record the outcome on 16b942e: typecheck, lint, build, and every `plugin-telegram` suite (including the packaged acceptance) passed; `pnpm gen:check` matches 837 files; the run was stopped during the unrelated `plugin-workflows/review-host` suite after six timing-sensitive tests failed, so the full gate is not green in this environment and must be rerun on a quiet machine.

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
- [x] 6.6 Skip a known-archived session before enqueue, cancel a failed-mapping retry through `currentThreadId` while keeping its numeric thread id, and test the post-enqueue suspension, the held-send turn isolation, and the zero-slot archived path.
- [x] 6.7 Capture the delivery generation at arrival and refuse when it changed before the first lookup; test a close and reopen that both land before the handler.
- [x] 6.8 Check the closed-turn watermark inside the queued agent-error handler and at arrival, refuse a suspended agent error once without retaining it, and test a late paired error and a suspended pair through resume.
- [x] 6.9 Keep a newer turn's open state, typing, working marker, and /stop target when an older turn ends, and test the overlap before turn two ends.
- [x] 6.10 Restore the standalone-error guarantee and its scenario in the completed completion requirement.
- [x] 6.11 Apply the generation-change refusal only to streamed assistant text; a no-text turn end keeps arrival eligibility plus the outbox dispatch gate, and test an open-close-open toggle that still sends exactly one fallback.

## 7. Title adoption and legacy normalization — `packages/plugin-telegram/src/host/topics.ts`, `packages/plugin-telegram/test/topics-observer.test.ts`, `openspec/changes/add-telegram-assistant-stream/specs/telegram-bridge/spec.md`

- [x] 7.1 Normalize legacy stored titles through `displayTitle` in every topic name, adopt the live title while keeping the marker, retry a gated or failed edit on the next eligible event, and update the stored title only after Telegram accepts it.
- [x] 7.2 Test suspended-title retry, idle rename with the adopted title, legacy stored title rename, and the no-rename archived rule.
- [x] 7.3 Recover a mid-turn reload's running turn from session history, block title and marker edits when the workspace registry says archived, and preserve the confirmation callback when a marker rename coalesces the same title.
- [x] 7.4 Test the reloaded working marker, the registry-archived zero-edit case, the held-edit idle name and stored title, and align the archived scenario to the last confirmed title.

## 8. Formatter and cap — `packages/plugin-telegram/src/host/format.ts`, `packages/plugin-telegram/src/host/outbox.ts`, `packages/plugin-telegram/test/format.test.ts`, `packages/plugin-telegram/test/outbox.test.ts`

- [x] 8.1 Convert only matched, word-bounded emphasis, keep images and mismatched markers literal, render code-labeled links, and allow balanced parentheses in HTTP(S) URLs.
- [x] 8.2 Apply `maxTextChars` to the rendered visible text so a short label with a long URL survives, trim oversized rendered text with whole entities and closed tags, reserve a group slot for the plain fallback, and recheck a moved shared deadline after each wake.
- [x] 8.3 Test the supported and literal formatter pairs, images and code-labeled links, balanced URLs, short-label-long-URL, oversized rendered trimming, fallback slot use, and deadline recheck.
- [x] 8.4 Handle complete equal-width runs, Unicode word boundaries, whole image spans, crossed emphasis, a stray link opener, a single-entity code-labeled link, and a source-colliding placeholder; test each.
- [x] 8.5 Recompute the shared deadline after an early wake and reserve only when it has passed; test a second wake before an extended deadline.

## 9. Retained completion queue — `packages/plugin-telegram/src/host/session-observer.ts`, `packages/plugin-telegram/src/host/bridge.ts`, `packages/plugin-telegram/test/topics-observer.test.ts`

- [x] 9.1 Retain completions per session and turn with their formatting, drain them in turn order exactly once on activation, and defer rather than delete them when delivery closes before or during a drain.
- [x] 9.2 Flush deferred completions when delivery resumes and test two retained turns draining in order plus a suspension between retention and activation.

## 10. Review pass on the merged branch — `packages/plugin-telegram/src/host/{session-observer,topics,outbox,surfaces,title,format}.ts`, `packages/plugin-telegram/test/{topics-observer,format}.test.ts`

- [x] 10.1 Resolve every dispatch and retry through the active, unarchived mapping including the workspace archive registry; recheck ordinary title/marker eligibility at dispatch while keeping the archive-marker edit eligible.
- [x] 10.2 Track outstanding turns by identity so overlapping starts and an older end below a newer watermark each settle once; an older end still syncs a supplied title with the newer turn's marker.
- [x] 10.3 Decide error notices per session and turn so interleaved pairs share one sent/retained/refused decision and never replay after resume.
- [x] 10.4 Keep a retained queue head on a suspended send, a missing-thread repair that closes delivery, or a cancelled dispatch; remove only the attempted identity after a settle; choose retain-vs-send with the active resolver; derive the activation marker and typing from the open turn; test bridge-driven recovery.
- [x] 10.5 Match only bare or legacy-id `Session` titles as fallbacks, preserve real titles such as `Session timeout investigation`, and retry a pending adopted title even when the next event has no fresh title.
- [x] 10.6 Protect inline code from image syntax leakage, allow balanced brackets in image alt text, validate link destinations fully, keep single-line fence bodies, and support nested emphasis in both orders.
- [x] 10.7 Test the 504 accepted-then-uncertain path through the real `TelegramClient` with a fake fetch, plus the bridge recovery flush and the two-retained-turn repair path.

## 11. Review findings remediation — `packages/plugin-telegram/src/host/session-observer.ts`, `packages/plugin-telegram/src/host/surfaces.ts`, `packages/plugin-telegram/src/host/outbox.ts`, `packages/plugin-telegram/test/topics-observer.test.ts`

- [x] 11.1 Retain a direct completion that the outbox defers with a suspension or a cancelled dispatch during its first send slot, keep archived and unknown outcomes terminal, and test "retains a direct completion when the gate closes during its rate wait".
- [x] 11.2 Retire each turn's error decision at its own close so closing a newer overlapping turn cannot erase an older turn's claim, and test "keeps an older turn’s error notice when a newer turn closes first".
- [x] 11.3 Restore every outstanding turn identity from session history on the first post-reload event before the closed-turn watermark so an older open turn stays working and completes, and test "restores every open turn after a reload so the older one still completes".
- [x] 11.4 Test that a queued assistant text is cancelled when only the workspace registry reports the session archived while the stored mapping stays active, and that the mapping is still active afterwards ("cancels queued text when only the workspace registry reports the archive").
- [x] 11.5 Recheck the live resolver after an unsuccessful missing-thread repair, cancel when it is no longer eligible, keep the failure when it still is, and test an archive that lands while the send request is in flight ("cancels a send whose repair finds the workspace archive in flight").
- [x] 11.6 Keep a refused agent-error decision until its own turn ends; test a suspended turn-one error, resume, the close of turn two, then turn one's paired end with no notice ("keeps a refused agent error for an older turn when a newer turn closes").
- [x] 11.7 Remember an activation received while a retained drain is settling, drain again after clearing the flushing flag when entries remain and delivery is eligible, and test reactivation during a cancelled send ("drains a retained fallback when the topic reactivates during a cancelled send").
- [x] 11.8 Test that a retained newer error and an older fallback that overtakes it while its send is held each arrive exactly once ("keeps each notice when an older fallback overtakes a retained newer error").
- [x] 11.9 Recover the open turn from session history before selecting the agent-error marker, and test an agent error arriving first after a reload sends the working marker with the new title ("keeps the working marker for an agent error arriving first after a reload").
- [x] 11.10 Test that an older turn ending first after a reload adopts the new title with the working marker and leaves the later turn open ("keeps a later turn open when an older turn ends first after a reload").
- [x] 11.11 Drive the normal topic-creation path from `flushCompletion` when a retained completion has no topic record after suspension, and test bridge recovery creates the topic and delivers the fallback exactly once ("creates a topic on recovery for a completion retained before creation").
- [x] 11.12 Test the documented deferred-dispatch path through bridge recovery: a held outbox slot, the gate closing before dispatch, then recovery delivering the fallback exactly once ("defers a completion whose dispatch gate closes and delivers it on bridge recovery").
- [ ] 11.13 Run the final full handoff gate on the merged revision: `pnpm check` and `pnpm gen:check`.

## 12. Headings and split delivery — `packages/plugin-telegram/src/host/format.ts`, `packages/plugin-telegram/src/host/outbox.ts`, `packages/plugin-telegram/test/format.test.ts`, `packages/plugin-telegram/test/outbox.test.ts`, `packages/plugin-telegram/test/topics-observer.test.ts`, `openspec/changes/add-telegram-assistant-stream/specs/telegram-bridge/spec.md`, `openspec/changes/add-telegram-assistant-stream/design.md`, `docs/telegram.md`, `docs/plugins.md`, `packages/plugin-telegram/README.md`

- [x] 12.1 Render ATX `#`..`######` headings at line start as bold in the source-order scanner, leaving hashtags and headings inside fences, inline code, images, and link destinations literal and formatting inline emphasis and links inside the heading.
- [x] 12.2 Split rendered assistant HTML and plain session text over `maxTextChars` into ordered parts at paragraph/line boundaries with a hard split for an unbreakable line, closing and reopening open tags per part and never cutting a tag, entity, or surrogate pair.
- [x] 12.3 Send every part through the existing outbox slot (N parts cost N sends), keep delivered parts on a mid-split suspension or archive instead of replaying them, and test headings, paragraph/line/hard splits, balanced parts, UTF-16 limits, and the rate budget.
- [x] 12.4 Update the delta spec, design rationale, and docs for headings and split delivery; run the Telegram suite, `pnpm typecheck`, `pnpm build`, `pnpm gen`, and `pnpm gen:check`.

## 13. Split-delivery review remediation — `packages/plugin-telegram/src/host/{format,outbox,session-observer}.ts`, `packages/plugin-telegram/test/{format,outbox,topics-observer}.test.ts`, `openspec/changes/add-telegram-assistant-stream/{specs/telegram-bridge/spec.md,proposal.md,design.md}`, `docs/telegram.md`

- [x] 13.1 Modify the parent "Rate-limited delivery" requirement in the delta so one assistant identity is one or more ordered messages, one rate slot per part; align proposal/design and the per-message language.
- [x] 13.2 Give error notices an explicit single-message mode (bounded trim, live topic resolution) instead of splitting; test an oversized direct and retained error.
- [x] 13.3 Define zero/partial/complete multipart outcomes: retain an eligible completion only before the first part lands, record and warn on terminal partial delivery so its prefix cannot replay; test suspension and a definitive send error on part two through turn end and recovery.
- [x] 13.4 Carry the suspension epoch into multipart delivery and recheck it before every part/retry; test a gate close and reopen during the held second slot sends only the first part.
- [x] 13.5 Never issue a whitespace-only part: consume separators at a boundary without a send; test plain and formatted full-part-then-blank-line inputs.
- [x] 13.6 Resolve emphasis within the heading line before wrapping it in bold, preventing crossed tags; test an unmatched opener in a heading and a matching marker on the next line.
- [x] 13.7 Define the configured budget in Unicode code points and the 4096 limit as a separate UTF-16 transport ceiling; test emoji at caps 1, 2, and the ceiling.
- [ ] 13.8 Run the Telegram suite, typecheck/build/gen:check, and fresh task/spec reviews for this section before the archive gate.
  - Status: the suite (468/468), typecheck, build, and gen:check are green on the section tip; the task and spec reviews are the remaining step.
  - Review round: the section task review is live; the spec review starts after it settles.

Section-13 review follow-up: the heading escaping P0 and the suspension-epoch P0 are fixed with regressions (009c9b7); the remaining findings are P1 hardening for the next round.
Open P1s: terminal partial prefix (streamed and retained), topic-loss warning after an accepted part, whitespace-only inline-code part, entity-spelled UTF-16 budget, and the delta's one-message wording.
P1 lane: the tagged worker telegram-p1 fixes them on its own branch; the section review restarts after the merge.
P1 lane merged (lane-telegram-p1, 5bc1a64): terminal partial prefix, topic-loss warning, decoded whitespace check, visible UTF-16 budget, and the delta's ordered-part wording; the suite is 475/475 with seven new regressions.
Review round: the section-13 task and spec reviews run on the merged tree; the outcome decides the finalization step.
Gate evidence: on the merged tree gen:check matches 844 files and the Telegram suite is 475/475; a lane run of the full check was red only on load flakes (nine tests, each green in isolation, with Zone-allocation and fork failures).
Review fixes: the pre-first-part suspension now refuses the whole delivery with a warning and no turn-end replay, and a whitespace-only retained completion is consumed instead of blocking the next turn (13c604b, suite 478/478).
Remaining P1s: a held second-slot regression, streamed turn-end/recovery tests for both second-part failures, the parent cancelled-notice ordering, and the two documentation units.
P1 lane merged (lane-telegram-p1b, 583f5e2): held-slot regression, both streamed turn-end/recovery tests, retained cancelled notice, and the documentation units; the delivery-arrival epoch across topic creation is fixed too; suite 480/480.
Review round: the final task and spec reviews run on the merged tree; their PASS closes 13.8.
Final fixes: a repair-time suspension refuses the stream, a rejected complete link keeps its literal path, and the parent rate requirement stays single-message (8ae050b, suite 481/481).
Live runs: the section task review (run-mx72tnmr) and the spec review (run-mx72tpoe) are on the current tree.
Retry epoch: a rate-limited retry now checks the suspension epoch before the mapping resolves, so a repaired/inactive topic cannot mask a suspension (2012803, suite 482/482).
