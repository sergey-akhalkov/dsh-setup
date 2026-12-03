# Design

## Context

`add-telegram-bridge` archives first and `add-telegram-assistant-stream` second, so this change's
delta MODIFIES the combined `telegram-bridge` spec and archives third. The bridge already listens to
`session/event` for `assistant/message` and `turn/end` and to `agent/error`; it does not read
`user/message` at all (`packages/plugin-telegram/src/host/session-observer.ts:90-107`). Inbound
prompts are journaled with a request id before admission
(`packages/plugin-telegram/src/host/bridge.ts:1040-1054`), and the journal records that id so a
replay re-admits the same request (`packages/plugin-telegram/src/host/journal.ts`). DSH writes the
prompt's request id into the durable user message as `source.rpcId`, and the bridge already reads
that field for durable admission evidence
(`packages/plugin-telegram/src/host/surfaces.ts:329-347`, `bridge.ts:463-501`).

The bridge also has no session-creation path: its structural controller surface exposes only
`list`, `prompt`, `cancel`, and `resolveAgent`
(`packages/plugin-telegram/src/host/surfaces.ts:60-75`). The binding is a single `boundChatId` plus
bot and owner ids (`packages/plugin-telegram/src/host/state.ts:95-98,339-345,537-579`), so the
configured `chatId` alone selects the group.

## Goals / Non-Goals

**Goals:** every direct GUI prompt appears once as a visually distinct quoted message in its topic,
and is never repeated after an observer reload; `/new <idea>` starts a root session and links its
topic, stops honestly when creation is ambiguous, and never admits an idea twice; the bridge
requires an `instanceId`, keys its binding by instance id, group id, and owner id, migrates a
pre-instance binding only on a complete identity match, and never serves two groups or instances
from one routing record.

**Non-Goals:** editing or deleting an already-echoed message; media echo; a `/panel` new-session
button; multiple owners; session deletion; automatic bot or group provisioning; shared-token or
single-bridge multi-host routing.

## Risk posture

- **Trusted:** the Host process, the machine-local profile, the bot token, and the private group. A
  compromise of any of them is outside the bridge's threat model.
- **Deployment:** one instance is exactly one bot token, one private group, one instance id, and one
  owner. A bot token MUST NOT be shared; each machine gets its own bot and its own group. A shared
  token is a deployment error the bridge cannot prove or exclude: Telegram presents it as one bot
  and one owner, so the audience check can pass on both hosts. The only observable is Telegram's
  409 backoff on the second `getUpdates` consumer; the bridge does not close the other host's outbox
  and documentation states the rule.
- **Exposure:** direct owner prompts, assistant text, questions, approvals, and the `/new` idea leave
  the machine to Telegram; the owner chooses Telegram as the transport. Owner text is escaped into a
  blockquote, only direct prompts are echoed, and tool calls, tool results, reasoning, media, and
  non-owner content never leave through this path.
- **Trust boundary:** only the configured owner in the configured group is served. `/new` authorizes
  remote session creation in the Host's default project directory with the default agent preset; the
  private group, the owner check, and the bot's administrator role are the boundary. The group must
  stay invite-only; a member who joins can read existing history, and the bridge reports and
  suspends rather than claiming retroactive confidentiality.
- **Mis-delivery to a wrong binding:** the binding key is instance id, bot id, owner id, and group id,
  compared before polling, replaying, or sending. A legacy binding is adopted only when its stored
  bot, owner, and chat ids are all present and match; a foreign or incomplete state is not served.
  A rebind settles the old binding before the new outbox starts. Thread ids are chat-scoped. A
  shared bot token is the one deployment misconfiguration the audience check cannot detect; its
  mitigation is documentation plus the 409 backoff.
- **Loss or duplication of admitted work:** an ambiguous `/new` create is terminal: it sends one
  recovery notice and never re-creates or admits the idea. A returned session id is recorded before
  admission; a replay verifies durable admission instead of trusting a live log entry; a `/new`
  topic whose creation outcome is unknown suppresses automatic recreation and asks the owner to
  resolve a possible unlinked topic; admission and confirmation are tracked separately, with an
  at-most-once confirmation. An owner echo is claimed in durable state before its send, so it is
  at-most-once across a reload and a claimed-but-unsent echo can be lost. Admitted work is never
  silently re-created or re-admitted.
- **Accepted P1 budget:** a claimed owner echo lost on a crash; an unknown confirmation outcome not
  resent; a remotely created topic left unlinked after an unknown `createForumTopic` response; a
  possibly created session from an ambiguous `/new` that exists untracked until the owner finds it;
  the shared-token detection gap; a queued echo delayed by the group rate budget. No P0 defect is
  accepted.
- **Availability:** a Telegram outage leaves the bridge idle until it recovers; a failed state write
  stops polling rather than serving a binding whose evidence could not be persisted.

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
  untouched and a new session is created instead. The returned `sessionId` is therefore the only
  proof of which session was actually created.

The bridge already injects and resolves `sessionController`
(`packages/plugin-telegram/src/host/index.ts:41-51,78`), so this is the intended public path. The
condition in the request ("if 0.2.2-rc.5 exposes no session-creation API") is **false**: the API
exists, so no refusal-only path is planned for this host and no repository issue task is created.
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
- A caller-supplied session id is rejected as the `/new` recovery identity: the host may leave the
  named session untouched and create a different one, so a lost response cannot distinguish the
  requested id from the actually created session. The bridge sends no requested id, records the
  returned id, and treats an ambiguous create as terminal recovery.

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

### 2. Echo identity, eligibility, and the reload guarantee

Eligibility follows the streamed-assistant rules: checked when the event arrives and again before
the handler's first awaited topic lookup, through the delivery generation; the topic is ensured
lazily, and a suspended, archived, inactive, or failed mapping sends nothing. A refused echo is
recorded, warned about once, and never queued, retained, or replayed after resume. An echo that is
enqueued but refused at outbox dispatch records the same refusal.

The prompt-origin check is the request-id namespace, not a new journal field. Every prompt the bridge
admits carries a request id starting with `telegram-` (`telegram-<botId>-<updateId>`, and
`telegram-new-<botId>-<updateId>` for `/new`). A direct user message whose `source.rpcId` starts with
that reserved prefix is a bridge-origin prompt and is skipped. Bridge commands never produce a direct
user prompt; the `/new` idea does, and its prefix suppresses it. This keeps the exact request id
already journaled and needs no per-prompt durable journal entry.

The reload guarantee is durable and per session: `BridgeState.ownerEcho` maps a session id to the
highest direct owner-message sequence that was claimed. `observe` first asks the state for the
watermark and skips a prompt at or below it; otherwise it claims the sequence with a state write
before any send. The claim covers both delivered and refused outcomes, so a replacement observer
cannot repeat either after a reload. The claim is at-most-once: a failed claim write refuses the
echo with a warning, and a host that exits after the claim but before the send loses that echo
rather than sending it twice. The watermark is one number per live session and is pruned when the
session's topic mapping is retired.

A new prompt with a higher sequence still echoes after reload; only a re-observed claimed prompt is
suppressed. The echo identities are not a second in-memory set; the durable watermark is the single
source of truth across observer lifetimes.

### 3. `/new` records the actual session identity and stops on ambiguity

`/new` is accepted only in the General topic (a session topic answers with a "use the General topic"
notice), and the raw remainder after the command is the idea so newlines survive. No idea is a usage
notice and creates nothing.

The bridge sends **no** `sessionId` to `sessionController.create`: it calls `create({})` and uses the
returned `sessionId` as the actual identity. Before the call, it persists `creation: 'attempted'` in
the staged entry, so a host that exits after sending the request but before recording a response is
known to be ambiguous rather than silently re-created. The returned id is written atomically into
the staged entry before the topic is ensured or the idea is admitted; the idea request id is derived
from the update id and recorded with it. A definite rejection records `failed`, sends one notice, and
settles the command. A failure to persist the returned id is treated as
terminal recovery too: the bridge sends one notice, does not touch the topic or admit the idea, and
does not call `create` again, because the session it just created may exist even though the bridge
could not record it.

An **ambiguous create** is terminal. When the create request may have reached the Host but no
response is available (network loss, timeout, an ambiguous 5xx, a lost response), the bridge cannot
know whether a session exists or which id it has. It persists `creation: 'ambiguous'`, sends one
recovery notice in the General topic ("A new session may have been created; check /sessions or the
GUI. The idea was not admitted and no retry was made."), and settles the command. It MUST NOT call
`create` again, create a topic, or admit the idea, including after a restart. A replay that finds
`creation: 'attempted'` with no returned id follows the same recovery path, because the Host may
have created the session before the crash. The owner resolves a possibly created session from
`/sessions` or the GUI. No duplicate and no misrouted idea is preferred over a lost creation; the
request's own requirement forbids a duplicate session.

A replay after the returned id is recorded verifies durable admission through the existing
`verifyDurableAdmission` path (`bridge.ts:463-501`) with the recorded session id and idea request id:

- `delivered` → proceed to the confirmation phase, never prompt again;
- `not-admitted` → admit the idea to the recorded session with the same request id;
- `missing` → terminal notice; no new session is created;
- `unverified` → keep the staged entry and do not prompt again; a later drain retries the same
  verification. A live session log that merely shows the request id is **not** durable evidence: a
  false or rejected flush returns `unverified`, so the idea remains queued until a later flush
  resolves `true`.

### 4. `/new` topic creation and confirmation

The ordinary topic manager keeps the predecessor's one-shot automatic creation retry. A topic created
for `/new` is an exception: before the `createForumTopic` call, the bridge persists the operation
identity and suppresses the automatic retry for that topic (a `retryConsumed`-style marker plus the
`/new` operation identity in the durable topic record). If Telegram returns an unknown creation
outcome, the bridge persists the uncertainty, marks the mapping failed for owner recovery, and sends
one recovery notice in the General topic; the generic topic-failure notice is suppressed for this
operation. It does not call `createForumTopic` again automatically, so a response lost after a remote
success cannot produce a second topic. The session stays listed; the owner can inspect `/sessions`,
delete an unlinked duplicate, or use the panel's explicit retry, which is owner-driven rather than
automatic. This is the `/new` exception recorded in the delta's MODIFIED "Unknown topic creation"
requirement; every other topic keeps the existing recorded retry.

Admission and confirmation are separate phases. After a true flush, the entry is durably marked
`admitted`; the one "session created and idea queued" notice is its confirmation. Before sending the
confirmation, the bridge persists `confirmation: 'claimed'`; a success records `sent`, a definite
failure keeps it retryable, and an unknown send outcome records `unknown`, warns, and settles without
resending. A crash after the flush but before the confirmation claim is recovered by the replay path:
durable admission returns `delivered`, the confirmation is sent once, and the command settles. A
crash after the confirmation claim never resends it; the outcome is treated as unknown at-most-once.
The command settles only after a confirmed confirmation or a recorded unknown outcome, so the
confirmation is never silently skipped.

The new session uses the host's default project directory (`process.cwd()` in the session-controller
command path) and the host's configured default agent preset, because the bridge has no workspace
context and this change adds no config. The session is an ordinary root session: it appears in
`/sessions`, the GUI, and the title/topic lifecycle. The optional `/panel` new-session button is not
implemented; it would need a multi-step "create then wait for the next message" conversation state,
which `/new <idea>` already removes.

### 5. Per-instance binding and migration

`instanceId` is a required, machine-local, non-secret string (1–64 characters of letters, digits,
`.`, `_`, `-`). A missing or invalid value keeps the bridge inert with one informational line, like a
missing token today (`packages/plugin-telegram/src/host/config.ts:79-107`). The persisted binding
carries `{ instanceId, botId, ownerId, boundChatId }`. The state file stays
`.dsh-setup-telegram.json` and `STATE_VERSION` stays 1: the new fields are optional on read, so a
pre-existing file remains readable instead of falling back to defaults.

Startup captures the **original stored values** with a `bindingSnapshot()` before any write, and the
migration decision compares those values before `confirmIdentity` can fill a missing bot or owner
id. The cases are mutually exclusive:

1. No bound chat and no stored instance id → write the configured instance id; the state stays
   unbound.
2. No bound chat and the same stored instance id → the state stays unbound with that instance.
3. No bound chat and a different stored instance id → do not adopt; retire the foreign routing
   records, write the configured instance id, and stay unbound.
4. A bound chat and no stored instance id → adopt only when the stored bot id, owner id, and bound
   chat id are **all present** and equal the verified bot id, configured owner id, and configured
   chat id; write the instance id and keep the existing routing.
5. A bound chat and no stored instance id with any missing or mismatched identifier → do not adopt.
   A bot or owner mismatch resets routing as today; a chat mismatch enters binding-only mode. An
   unadoptable legacy binding never serves its old routing; its journal entries settle from durable
   receipts as on a rebind, and `/start` is required.
6. A bound chat and the same instance id → proceed only after the bot/owner match; a mismatch resets
   routing.
7. A bound chat and a different instance id → do not adopt or overwrite; enter binding-only mode and
   suspend delivery until `/start` rebinds the configured instance.

`/start` is the only pre-binding update and the only rebind. Its staged entry carries the configured
`chatId` and `instanceId`; execution refuses an entry from another chat or instance. Changing the
instance id or chat id suspends delivery to both groups, settles the old binding's journal entries
from their durable receipts (admitted-and-flushed = delivered, never-admitted = skipped), drops
thread mappings, questions, pending notices, and queued sends, and starts the new outbox only after
the rebind write. A pre-migration staged `/start` without an instance id is accepted only when the
stored binding was adopted for this instance; the chat id remains the security check. Thread ids stay
chat-scoped and never cross a group or instance.

A staged `/new` that has recorded its returned session id and idea request identity is prompt-bearing:
it SHALL take part in the same durable-admission verification, delivery/skipped settlement, and
rebind accounting as a prompt. The binding-only path and the old-binding reconciliation MUST NOT skip
it as a plain command. An idea whose durable admission is confirmed is reported delivered exactly
once and is never re-admitted after the rebind.

### 6. Per-instance deployment and the shared-token limit

One bot and one private group per instance is the deployment model. The same bot token on a PC and a
laptop is rejected: Telegram permits one `getUpdates` consumer per token, so the second host's poll
returns 409 and either host can lose updates; a single bridge process serving both groups would make
each machine's sessions depend on the other machine's host, add a cross-host routing hop, and break
the two-member audience check once two distinct bots are present. Each instance therefore gets its
own bot (fresh @BotFather token), its own group, and its own `instanceId`.

The audience check detects a second **distinct bot** in the group: the member count is then three and
delivery stays suspended. It cannot detect two hosts sharing one token: Telegram presents one bot and
one owner, the count is two, and both hosts can pass. The only observable is the 409 backoff on the
second consumer, which stops or backs off polling but does not close the other host's outbox. The
design accepts that limit, documents it, and does not claim automatic exclusion; a hostname- or
bot-id-derived instance id is also rejected because hostnames can collide and a token change would
look like a new binding.

## Failure modes

- Missing or invalid `instanceId` → bridge inert, one line, no Telegram request.
- Legacy binding missing or mismatching bot/owner/chat → not adopted; old records settle from
  receipts, delivery stays suspended, `/start` is required.
- Foreign or copied instance state → no adoption; old routing retired; `/start` binds the configured
  instance.
- Bot, owner, or instance mismatch → reset or binding-only as above; content is never served from the
  old binding.
- Shared bot token → second consumer gets 409 and backs off; the audience check may pass on both
  hosts; docs state one bot per instance.
- `/new` on a host without `sessionController.create` → one honest refusal naming the method; no
  session, topic, or automatic retry.
- `/new` definite create rejection → one notice; nothing else is created; the command settles.
- `/new` returned-id write failure → one recovery notice; no topic, idea admission, or second create;
  the created session may exist for the owner to resolve.
- `/new` ambiguous create → one recovery notice in General; no re-create, topic, or idea admission,
  before or after a restart; a possibly created session stays for the owner to resolve.
- `/new` topic unknown outcome → no automatic second topic; uncertainty persisted; one recovery
  notice in General; the owner resolves a possible unlinked topic.
- `/new` prompt rejection → the recorded session stays listed; a permanent rejection is a terminal
  notice; a transient one stays staged; a visible live request id with a false flush is not settled.
- `/new` confirmation → a crash after flush but before the claim sends it once on replay; a crash
  after the claim or an unknown send outcome is not resent.
- Rebind after the idea flushed but before `/new` settled → the prompt-bearing command is reconciled
  like a prompt and reported delivered, never re-admitted.
- GUI prompt observed while suspended or its topic archived → claimed, dropped with one warning,
  never replayed after reload.
- Duplicate user event or a re-observed prompt → the durable watermark suppresses it; no edit.
- Blockquote parse rejection → one plain-text fallback; a second failure warns and the echo is lost.
- Rate budget → each echo and each `/new` notice consumes a group-queue slot; no merging.

## Data and state changes

- `Config` / `ResolvedConfig`: new `instanceId`; active mode requires it with token, ownerId, chatId.
- `BridgeState`: new optional `instanceId`; new `ownerEcho: Record<string, number>` watermark; new
  `/new` operation state on the staged command (returned session id, `creation`, `admission`,
  `confirmation`, topic uncertainty). The binding is `{ instanceId, botId, ownerId, boundChatId }`;
  no state-version bump; a binding snapshot is read before any identity write.
- `TopicRecord`: a marker that a `/new`-created topic suppresses the automatic creation retry (and
  keeps its operation identity); ordinary topics keep the existing one-retry behavior.
- `InboxEntry`/`COMMANDS`: `new` is a staged command carrying the idea in `text` and the returned
  session id, idea request id, creation/admission/confirmation state in `args`; a prompt-bearing
  predicate treats it as a prompt once the session id and request id are recorded.
- `StateStore`: instance migration/snapshot, instance-aware bind/rebind/mismatch, prompt-bearing
  accounting in `rebind`/`settleForRebind`, owner-echo watermark read/claim/prune.
- `SessionControllerLike`: add `create(request): Promise<{ sessionId; agentPreset? }>`; the bridge
  feature-detects it at runtime.
- No new production file, no new dependency; the topic map still clears on rebind.

## Migration plan

The setup row stays disabled by default. Existing single-machine config adds `instanceId` and keeps
its bot, owner id, and group; the first start with the field adopts the existing binding only when
the stored bot id, owner id, and group id are all present and match. A missing or mismatched legacy
field is not adopted: the old records settle and `/start` is required. A second machine gets a fresh
bot from @BotFather, its own private group with the owner as the only human member and the bot as
administrator with the topic right, and its own `instanceId`. Changing `instanceId` or `chatId` later
suspends delivery until `/start`; changing the token (new bot) or the owner resets routing.
Documentation carries the complete profile override with all four values and the shared-token limit.

## Risks / Trade-offs

- **Owner text reaches Telegram.** This is the chosen transport; only direct owner prompts are
  echoed, the content is escaped, and link previews stay disabled by the existing send path.
- **`/new` can start work in the host's default directory.** The private group and owner checks are
  the trust boundary; no path or preset comes from Telegram.
- **An ambiguous `/new` create is terminal.** The session may exist untracked, but the idea is not
  re-created or admitted; the owner resolves it from `/sessions` or the GUI.
- **A `/new` topic unknown outcome can leave an unlinked topic.** The bridge does not retry
  automatically; the owner resolves a possible duplicate from `/sessions`.
- **Echo is at-most-once across reload.** A claimed-but-unsent echo can be lost; it is never
  repeated. The inbound journal and topic mappings remain durable.
- **Instance adoption rewrites a pre-existing binding once.** The match requires all three stored
  identifiers; an incomplete or mismatched state is not adopted.
- **Rate budget grows by one message per GUI prompt.** The shared group queue paces it; no extra
  throttle is added.
- **A shared token is not auto-detected.** The audience check covers two distinct bots, not two hosts
  on one token; the 409 backoff is the only signal, and documentation states the rule.

## Documentation

`docs/telegram.md` gains the owner-echo format and reload guarantee, `/new` with its General-only,
ambiguous-create, topic-recovery, and confirmation rules, the per-instance `instanceId`
configuration, the separate bot/group deployment, the shared-token 409 and detection limit, and the
one-time migration. `docs/plugins.md` and the package README restate the same facts; the setup
defaults comment names `instanceId` with the other required machine-local values.

## Open Questions

None that affect the specs or tasks. `/new` is General-only, the `/panel` button is not included, and
the new session uses the host's default directory and preset; all three are deliberate and
documented above.
