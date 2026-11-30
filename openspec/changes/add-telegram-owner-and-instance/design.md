# Design

## Context

`add-telegram-bridge` archives first and `add-telegram-assistant-stream` second, so this change's
delta MODIFIES the combined `telegram-bridge` spec and archives third. The bridge already listens to
`session/event` for `assistant/message` and `turn/end` and to `agent/error`; it does not read
`user/message` at all (`packages/plugin-telegram/src/host/session-observer.ts:87-106`). Inbound
prompts are journaled with a request id before admission
(`packages/plugin-telegram/src/host/bridge.ts:1040-1054`), and the journal records that id so a
replay re-admits the same request (`packages/plugin-telegram/src/host/journal.ts`). DSH writes the
prompt's request id into the durable user message as `source.rpcId`, and the bridge already reads
that field for durable admission evidence
(`packages/plugin-telegram/src/host/surfaces.ts:323-347`).

The bridge also has no session-creation path: its structural controller surface exposes only
`list`, `prompt`, `cancel`, and `resolveAgent`
(`packages/plugin-telegram/src/host/surfaces.ts:60-75`). The binding is a single `boundChatId` plus
bot and owner ids (`packages/plugin-telegram/src/host/state.ts:91-126,535-579,627-641`), so the
configured `chatId` alone selects the group.

## Goals / Non-Goals

**Goals:** every direct GUI prompt appears once as a visually distinct quoted message in its topic;
`/new <idea>` starts a root session and links its topic on a host that exposes the creation API; the
bridge requires an `instanceId`, keys its binding by instance id, group id, and owner id, migrates a
pre-instance state once, and never serves two groups or instances from one routing record.

**Non-Goals:** editing or deleting an already-echoed message; media echo; a `/panel` new-session
button; multiple owners; session deletion; automatic bot or group provisioning; shared-token or
single-bridge multi-host routing.

## API finding: session creation in DSH 0.2.2-rc.5

The running Host is DSH **0.2.2-rc.5**. The live Host Service directory (via `cordis_inspect_query`,
provider `Service`, method `listService`) lists the `sessionController` service with:

```ts
create(request: SessionCreateRequest): Promise<SessionCreateValue>
```

and the session-controller package inside the app bundle confirms the exact contract
(`dsh/node_modules/@deepseek-ai/dsh-api-session-controller/src/index.ts`,
`src/types.ts`, `src/commands.ts`):

```ts
export interface SessionCreateRequest {
  readonly workspaceId?: WorkspaceId
  readonly cwd?: string
  readonly sessionId?: SessionId
  readonly agentPreset?: string
}

export interface SessionCreateValue {
  readonly sessionId: SessionId
  readonly agentPreset?: string
}
```

- `src/index.ts` implements `@Remote('create') create(request): Promise<SessionCreateValue>` by
  delegating to `SessionCommandController.create`.
- `src/commands.ts` resolves the directory as `workspace.path ?? request.cwd ?? process.cwd()`,
  rejects `workspaceId` together with `cwd`, reuses a named blank session while it is reusable,
  otherwise creates a new session, and attaches the session to a named workspace.
- `src/index.ts` `prompt` writes `source: { kind: 'user', rpcId: request.requestId }`;
  `src/types.ts` augments `MessageSourceMap` with the `user-rpc`/`retry-rpc` sources carrying
  `rpcId`, and `src/client/contract/snapshot.ts` states that the durable `user/message` source
  echoes the prompt RPC identity as `rpcId`.
- `src/agent.ts` `createSession` reuses a named session only while it is blank and reusable; a named
  session that has started a turn, belongs to another directory, or is otherwise ineligible stays
  untouched and a new session is created instead.

The bridge already injects and resolves `sessionController`
(`packages/plugin-telegram/src/host/index.ts:41-51,78`), so this is the intended public path. The
condition in the request ("if 0.2.2-rc.5 exposes no session-creation API") is **false**: the API
exists, so no refusal-only behavior is planned for this host and no repository issue task is created.
The implementation still feature-detects `create` and replies with the honest refusal naming
`sessionController.create` when an older supported host does not expose it.

Rejected alternatives:

- `sessions.create(id?, options?)` is the in-memory session store; its service description says
  persistence is intentionally not implemented there, it does not publish an ordinary agent, and it
  is owned by the calling fiber. It is not a new-conversation API.
- `agents.create(options: CreateAgentOptions)` is the agent registry's factory entry; it requires a
  caller-minted `sessionId` in `CreateAgentOptions`, carries setup/teardown ownership, and does not
  provide the ordinary-session list/workspace behavior. It is a lower-level primitive, not the
  Host's new-conversation path.
- `agentLoop.create(id, options, meta)` is the concrete factory behind that primitive and needs the
  loop's own `Context`; it is not the public Session contract.

## Decisions

### 1. Owner echo is one quoted message per direct GUI prompt

`user/message` carries a `UserMessage` in `data` with `id`, `content`, and `source`. The observer
joins the string text blocks, skips an empty result, and derives one identity from the message id
(`id:` namespace) or the event sequence (`seq:` fallback), the same identity discipline as assistant
streaming. Only `source.kind === 'user'` is a direct prompt; `retry`, `user-question-reply`, tool, and
subagent sources are not echoed. Root sessions only, via the existing `isRootSession` filter.

The message is one new send through `Outbox.sendResolved` with a `format: 'quote'` variant. The
formatter HTML-escapes the owner text first and wraps the whole body in exactly one
`<blockquote>You: …</blockquote>`; owner Markdown and literal HTML stay literal, newlines stay. The
existing visible-character cap and `TRIM_MARKER` apply, and `trimFormattedHtml` gains `blockquote` as
a closeable tag so a trimmed quote is always closed. A Telegram parse-entities rejection falls back
once to the stripped visible text (`You: …`) through the normal group queue. The echo is a new
message, never an edit, so it notifies like an assistant message.

### 2. Echo eligibility and suppression

Eligibility follows the streamed-assistant rules: checked when the event arrives and again before
the handler's first awaited topic lookup, through the delivery generation; the topic is ensured
lazily, and a suspended, archived, inactive, or failed mapping sends nothing. A refused echo is
recorded for the session, warned about once, and never queued, retained, or replayed after resume.
An echo that is enqueued but refused at outbox dispatch records the same refusal.

The prompt-origin check is the request-id namespace, not a new journal field. Every prompt the bridge
admits carries a request id starting with `telegram-` (`telegram-<botId>-<updateId>`, and
`telegram-new-<botId>-<updateId>` for `/new`). A direct user message whose `source.rpcId` starts with
that reserved prefix is a bridge-origin prompt and is skipped. Bridge commands never produce a direct
user prompt; the `/new` idea does, and its prefix suppresses it. This keeps the exact request id
already journaled, survives a restart, and needs no durable echo state.

Echo identities are in memory for one observer lifetime, like streamed assistant identities. A
duplicate event or a replaced surface event for an already-seen prompt sends nothing. A mid-run
reload can therefore echo a pre-reload prompt once after the reload only if DSH re-observes the
event; the inbound journal and topic mappings stay durable.

### 3. `/new` creates through `sessionController.create`, then links and prompts

`/new` is accepted only in the General topic (a session topic answers with a "use the General topic"
notice), and the raw remainder after the command is the idea so newlines survive. No idea is a usage
notice and creates nothing.

Execution order: check delivery and the feature-detected `create`; call
`sessionController.create({ sessionId: deterministicId })`; persist the returned session id in the
staged entry before any prompt; ensure/link the session's topic through the existing topic manager;
admit the idea with `sessionController.prompt` (`mode: 'queue'`, one text block, request id
`telegram-new-<botId>-<updateId>`); require a `true` session flush; then settle the command. A success
notice goes to the new topic. If the topic cannot be created after the session exists, the session
stays listed and the notice goes to the originating General topic; the owner can link it later from
`/sessions`.

`sessionId` is supplied by the bridge so a replay addresses the same session. A lost create response
is recovered by the blank-session reuse rule: the next attempt with that id reuses the still-blank
session instead of creating another. On replay, if the requested id or the recorded returned id
already exists, creation is skipped; if the idea's request id is already in the session log, the
command settles without another prompt; otherwise the same request id is admitted. A host without
`create` replies "This host version cannot create sessions; it needs `sessionController.create`",
logs one line, and creates no topic or session. A permanent create/topic/prompt rejection sends one
notice and settles the command; a transient failure throws to the drain so the staged entry retries.

The new session uses the host's default project directory (`process.cwd()` in the session-controller
command path) and the host's configured default agent preset, because the bridge has no workspace
context and this change adds no config. The session is an ordinary root session: it appears in
`/sessions`, the GUI, and the title/topic lifecycle.

The optional `/panel` new-session button is not implemented. It would need a multi-step
"create then wait for the next message" conversation state, which `/new <idea>` already removes.

### 4. Per-instance binding and migration

`instanceId` is a required, machine-local, non-secret string (1–64 characters of letters, digits,
`.`, `_`, `-`). A missing or invalid value keeps the bridge inert with one informational line, like a
missing token today (`packages/plugin-telegram/src/host/config.ts:79-107`). The persisted binding
carries `{ instanceId, botId, ownerId, boundChatId }`. The state file stays
`.dsh-setup-telegram.json` and `STATE_VERSION` stays 1: the new field is optional on read, so a
pre-existing file remains readable instead of falling back to defaults.

Startup confirms the instance before using stored state:

- state has no `instanceId`, no bound chat, or is already unbound → write the configured instance id;
- state has no `instanceId` but a bound chat → adopt the binding once and write the instance id only
  when the stored bot id, owner id, and bound chat id all equal the configuration;
- state has a different `instanceId` → do not adopt or overwrite; enter binding-only mode and
  suspend delivery until the owner sends `/start` in the configured group;
- bot or owner change still resets routing as today
  (`packages/plugin-telegram/src/host/state.ts:535-579`).

`/start` is the only pre-binding update and the only rebind. Its staged entry carries the configured
`chatId` and `instanceId`; execution refuses an entry from another chat or instance. Changing the
instance id or chat id suspends delivery to both groups, settles the old binding's journal entries
from their durable receipts (admitted-and-flushed = delivered, never-admitted = skipped), drops
thread mappings, questions, pending notices, and queued sends, and starts the new outbox only after
the rebind write. A pre-migration staged `/start` without an instance id is accepted only when the
stored binding was adopted for this instance; the chat id remains the security check. Thread ids stay
chat-scoped and never cross a group or instance.

One bot and one private group per instance is the deployment model. The same bot token on a PC and a
laptop is rejected: Telegram permits one `getUpdates` consumer per token, so the second host's poll
returns 409 and either host can lose updates; a single bridge process serving both groups would make
each machine's sessions depend on the other machine's host, add a cross-host routing hop, and break
the two-member audience check once two bots are present. Each instance therefore gets its own bot
(fresh @BotFather token), its own group, and its own `instanceId`. A group serves exactly one
instance; two bots in one group fail the member-count check and delivery stays suspended. Deriving
`instanceId` from the hostname or the bot id is also rejected: hostnames can collide and the bot id
makes a token change look like a new group binding, while the explicit id states the intent.

## Failure modes

- Missing or invalid `instanceId` → bridge inert, one line, no Telegram request.
- Foreign or copied state binding → no adoption, delivery suspended, `/start` rebinds in the
  configured group; old records settle from receipts first.
- Bot, owner, or instance mismatch → reset or binding-only as above; content is never served from the
  old binding.
- Shared bot token → second consumer gets 409 and backs off; no automatic routing handover; docs tell
  the owner to use one bot per instance.
- `/new` on a host without `sessionController.create` → one honest refusal naming the method; no
  session, topic, or automatic retry.
- `/new` create rejection → one notice; nothing else is created; the staged command settles unless
  the failure is transient, in which case it retries.
- Session created but topic creation or prompt admission fails → the session stays listed, one
  notice, no orphan topic; a retry reuses the recorded session and does not create a second.
- Crash between create and its returned-id write → the deterministic requested id reuses the blank
  session on replay; an archived or otherwise ineligible named session can still produce one
  duplicate, which is accepted P1 because DSH exposes no delete-session API and the owner can archive
  it.
- GUI prompt observed while suspended or its topic archived → dropped with one warning, never queued
  or replayed.
- Duplicate user event or a re-observed prompt → one echo at most; no edit.
- Blockquote parse rejection → one plain-text fallback; a second failure warns and the echo is lost.
- Rate budget → each echo and each `/new` notice consumes a group-queue slot; no merging.

## Data and state changes

- `Config` / `ResolvedConfig`: new `instanceId`; active mode requires it with token, ownerId, chatId.
- `BridgeState`: new optional `instanceId`; the binding is `{ instanceId, botId, ownerId,
  boundChatId }`; no state-version bump; `confirmIdentity` still handles bot/owner, a new
  instance-confirmation path handles adoption/mismatch, `bind`/`rebind` write the instance id.
- `InboxEntry`/`COMMANDS`: `new` is a staged command carrying the idea in `text` and the requested
  session id/instance id in `args`; a pre-migration `/start` entry without an instance id remains
  readable.
- `SessionControllerLike`: add `create(request): Promise<{ sessionId; agentPreset? }>`; the bridge
  feature-detects it at runtime.
- No new production file, no new dependency, no change to `TopicRecord`; rebind still clears the
  topic map.

## Migration plan

The setup row stays disabled by default. Existing single-machine config adds `instanceId` and keeps
its bot, owner id, and group; the first start with the field adopts the existing binding once when
bot id, owner id, and group id match. If the state is foreign or the group changed, `/start` in the
configured group is required. A second machine gets a fresh bot from @BotFather, its own private
group with the owner as the only human member and the bot as administrator with the topic right, and
its own `instanceId`. Changing `instanceId` or `chatId` later suspends delivery until `/start`;
changing the token (new bot) or the owner resets routing. Documentation carries the complete profile
override with all four values.

## Risks / Trade-offs

- **Owner text reaches Telegram.** This is the chosen transport; only direct owner prompts are
  echoed, the content is escaped, and link previews stay disabled by the existing send path.
- **`/new` can start work in the host's default directory.** The private group and owner checks are
  the trust boundary; no path or preset comes from Telegram.
- **A duplicate session is possible on an unrecoverable create replay.** Accepted P1; no delete API;
  the duplicate is listed and the owner archives it.
- **Echo is informational and replayless.** A mid-run reload or an uncertain send can lose one echo;
  the inbound journal and topic mappings remain durable.
- **Instance adoption rewrites a pre-existing binding once.** The match requires bot, owner, and chat
  ids together; a state file that does not match stays unbound rather than being silently adopted.
- **Rate budget grows by one message per GUI prompt.** The shared group queue paces it; no extra
  throttle is added.

## Documentation

`docs/telegram.md` gains the owner-echo format and suppression rules, `/new` with its General-only
and no-panel facts, the per-instance `instanceId` configuration, the separate bot/group deployment,
the shared-token 409 consequence, and the one-time migration. `docs/plugins.md` and the package
README restate the same facts; the setup defaults comment names `instanceId` with the other required
machine-local values.

## Open Questions

None that affect the specs or tasks. `/new` is General-only, the `/panel` button is not included, and
the new session uses the host's default directory and preset; all three are deliberate and
documented above.
