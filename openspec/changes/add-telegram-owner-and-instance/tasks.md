# Tasks

Lane plan: one serial lane over `packages/plugin-telegram/**`, `docs/telegram.md`,
`docs/plugins.md`, `packages/plugin-telegram/README.md`, the setup defaults comment, and the
generated setup output. All three behaviors share `config.ts`, `state.ts`, and the staged command
path in `bridge.ts`; phase 1 freezes that contract, and phases 2 and 3 consume it. Tests live beside
the module they cover and are committed in the same phase. No repository issue task is planned:
DSH 0.2.2-rc.5 exposes `sessionController.create` (see `design.md`), and the runtime guard covers an
older host that does not.

## 1. Instance binding and migration — `packages/plugin-telegram/src/host/{config,state,bridge,index}.ts`, `packages/plugin-telegram/test/{config-state,startup,bridge-journal}.test.ts`

- [ ] 1.1 Add a required `instanceId` to `Config`/`ResolvedConfig`: trim, accept 1–64 letters, digits, `.`, `_`, or `-`, and keep the bridge inert with one informational line when it is missing or invalid; add it to the bridge's resolved config object.
- [ ] 1.2 Add the optional `instanceId` to `BridgeState` without a state-version bump, persist it in the binding with the bot id, owner id, and group id, and extend `bind`, `rebind`, `bindingMismatch`, and the staged `/start` entry (chat id plus instance id) so a rebind writes the configured instance.
- [ ] 1.3 Implement startup instance confirmation: adopt a pre-instance binding once when bot id, owner id, and bound chat id all match; enter binding-only mode and suspend delivery on a foreign or changed instance; keep the bot/owner reset rules; accept a pre-migration `/start` entry without an instance id only when the stored binding was adopted.
- [ ] 1.4 Settle the old binding before an instance or group rebind: resolve staged prompts from their durable receipts, drop thread mappings, questions, pending notices, and queued sends, then start the new outbox; keep thread ids from crossing groups or instances.
- [ ] 1.5 Test a missing instance id, a one-time adoption with matching identities, a foreign instance, a changed instance requiring `/start`, a legacy `/start` entry, a rebind with a colliding thread id, and two groups/instances that never share a routing record.

## 2. Owner-message echo — `packages/plugin-telegram/src/host/{surfaces,session-observer,format,outbox}.ts`, `packages/plugin-telegram/test/{topics-observer,format,outbox}.test.ts`

- [ ] 2.1 Parse a direct `user/message` event: join string text blocks, skip empty text, keep the message identity or `seq:` fallback, accept only source kind `user`, and pass the bridge's reserved request-id namespace so a Telegram-admitted prompt is recognized.
- [ ] 2.2 Forward one echo per direct owner prompt, root sessions only, through the live topic resolver: check delivery eligibility at arrival and before the first topic lookup, ensure the topic lazily, drop with one warning when suspended, archived, inactive, or failed, and never queue, retain, or replay a refused echo; deduplicate a repeated event or replaced surface event.
- [ ] 2.3 Add the quote formatter: escape owner text first, wrap the whole body in `<blockquote>You: …</blockquote>`, keep Markdown and literal HTML literal, preserve newlines, apply the visible cap, close the blockquote when trimmed, and fall back once to stripped plain text when Telegram rejects the entities.
- [ ] 2.4 Add a `quote` format to the outbox send path (and the `stripTelegramHtml`/closeable-tag support it needs) without changing the assistant Markdown path or the group queue.
- [ ] 2.5 Test a quoted GUI prompt, literal `<b>`/`&`/Markdown, a Telegram prompt and a `/new` idea that are not echoed, a command that is not echoed, a retry/question-reply/subagent prompt, suspended and archived refusals, a duplicate event, echo-before-assistant order, trim with a closed quote, and the parse-entities fallback.

## 3. `/new` — `packages/plugin-telegram/src/host/{router,bridge,surfaces,state}.ts`, `packages/plugin-telegram/test/{bridge-journal,config-state,topics-observer}.test.ts`

- [ ] 3.1 Parse `/new <idea>` with the raw remainder (newlines preserved) and accept it only in the General topic; return a usage notice for empty text and a "use the General topic" notice inside a session topic; add `new` to the journal's accepted command set.
- [ ] 3.2 Add `create` to `SessionControllerLike` and feature-detect it; create with a deterministic requested session id, record the returned id in the staged entry, and reply with the honest refusal naming `sessionController.create` when the method is absent.
- [ ] 3.3 Create/ensure and link the new session's topic, admit the idea with its reserved request id through `sessionController.prompt` (`mode: 'queue'`), require a `true` flush, send one confirmation in the new topic, and settle the command.
- [ ] 3.4 Classify create/topic/prompt failures: one notice and a settled command for a permanent rejection, a retryable staged entry for a transient one, the session kept when only the prompt fails, and no orphan topic.
- [ ] 3.5 Make `/new` replay-safe: reuse the requested or recorded session on restart, skip creation when it exists, settle without a second prompt when the idea's request id is already in the log, and document the accepted duplicate-session window for an archived or ineligible named session.
- [ ] 3.6 Test create/link/admit, empty input, a session-topic refusal, an unsupported host, a create failure, a topic failure, a prompt failure, a replay before and after admission, no echo of the idea, the new session in `/sessions`, and the default location/preset.

## 4. Documentation — `docs/telegram.md`, `docs/plugins.md`, `packages/plugin-telegram/README.md`, `packages/setup/defaults.yml`

- [ ] 4.1 Document the owner echo: one quoted `<blockquote>` message per direct GUI prompt, the `You:` label, escaped literal text, one rate-budget slot, the Telegram-prompt/command/subagent/retry exclusions, and the suspended/archived/no-replay rules.
- [ ] 4.2 Document `/new`: General-only, raw idea text, create/topic/admit order, the honest unsupported-host refusal, the failure notices, replay behavior, the default location/preset, and that the `/panel` button is not included.
- [ ] 4.3 Document multiple machines: one bot token, one private group, and one `instanceId` per instance; the shared-token 409 consequence; the rejected single-bridge routing; the reason two groups or two bots in one group are refused; the full profile override with all four values.
- [ ] 4.4 Document migration: add `instanceId` and keep the current bot/group for the first machine; the one-time adoption when bot, owner, and chat ids match; a foreign or changed binding requires `/start`; changing the token resets routing; never copy the token or state file between machines.
- [ ] 4.5 Update `docs/plugins.md` and the package README with the same facts, and the setup defaults comment naming `instanceId` beside the token, owner id, and group id; run `pnpm exec biome check --write` on every touched Markdown file.

## 5. Verification and generated output — `packages/plugin-telegram/lib/**`, `packages/plugin-telegram/cordis.patch.yml`, `packages/setup/**`

- [ ] 5.1 Run `pnpm build` and `pnpm gen`, then run `pnpm exec vitest run packages/plugin-telegram/test`, `pnpm typecheck`, and `pnpm lint`; commit the generated plugin output and the vendored setup tree with their sources.
- [ ] 5.2 Run the full `pnpm check` handoff gate, `pnpm gen:check`, `pnpm validate:repo`, `pnpm validate:composition`, and `pnpm validate:installer` on the implementation revision; record the outcome before handing off.
