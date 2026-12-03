# Telegram bridge

`@dsh-studio/plugin-telegram` (row `dsh-studio-telegram`) mirrors DeepSeek Harness sessions into one
private Telegram forum group: one topic per root session, assistant text messages and error notices
in it (a message over the cap is split into ordered parts), inline keyboards for questions and
approvals, each direct GUI prompt echoed as a quoted message, `/new <idea>` starting a root session
from Telegram, and text typed in a topic going back to that session. It is Host-only and
outbound-only — the bridge long-polls `getUpdates` over HTTPS and never opens a port or a public URL.

The setup bundle ships the row **disabled**. It stays inert until the profile patch supplies the bot
token, owner id, group id, and machine-local `instanceId` and enables it.

## Security model

- The served group contains **only the owner and the bot**. Before delivery is enabled after startup,
  a rebind, or a suspension lift, the bridge checks that the member count is two, that the configured
  owner is a member, and that the bot is an administrator. Any failed check keeps delivery suspended.
- The group must stay invite-only. Session text leaves the machine to Telegram; this is the transport
  the owner chooses. A member who joins a forum group can read existing history, and Telegram cannot
  retroactively hide it in forum mode. The bridge reports an extra member and suspends delivery, but
  it cannot revoke history that was already read.
- The bot token, owner id, and group id are machine-local secrets: never committed, logged, or
  written into fixtures. The instance id is a non-secret machine-local name, persisted in the state
  file. Only the owner inside the bound group is served; other senders and other chats are counted
  without their content.
- One instance is one bot, one private group, and one `instanceId`. Telegram allows one `getUpdates`
  consumer per bot: never share a token between machines. A second host on the same token warns,
  backs off, and keeps polling, and can lose updates, while the audience check cannot detect it —
  Telegram presents one bot and one owner, so both hosts can pass with two members. Two distinct
  bots in one group instead make the member count three, which the audience check refuses until one
  bot is removed. Each machine gets its own bot, its own group, and its own instance id.

## Setup

1. Create a bot with [@BotFather](https://t.me/BotFather) and keep its token private.
2. Create a **private** group with topics enabled. The only human member is the owner. Add the bot
   and make it an administrator with the **Manage Topics** right. An administrator bot receives
   ordinary group messages, so no privacy-mode change is needed.
3. Put the token, the owner's numeric user id, the group's numeric chat id (negative for a
   supergroup), and a machine-local `instanceId` into the profile's `cordis.patch.yml`, enabling the
   row:

   ```yaml
   - id: dsh-studio-telegram
     disabled: false
     config:
       token: "<bot token from @BotFather>"
       ownerId: 123456789
       chatId: -1001234567890
       instanceId: "desk"
   ```

   A configuration patch replaces the whole config object, so restate any option you change. The
   placeholders above are not values: use the real machine-local numbers, and keep them out of Git.
   The instance id is a non-secret name: 1–64 letters, digits, `.`, `_`, or `-`. It scopes the
   persisted binding.
4. Start or reload the Harness host, then send `/start` in the group. On a fresh installation
   `/start` persists the binding before any session content; an existing single-instance state file
   can be adopted on this first start without `/start` (see Migrating an existing installation). A
   different chat or instance cannot rebind.

## Multiple machines

One machine is one instance: exactly one bot token, one private group, and one `instanceId`. Never
share a bot token between machines. Telegram allows one `getUpdates` consumer per bot, so the second
host warns, backs off, and keeps polling, and can lose updates; Telegram also presents one bot and
one owner, so the audience check can pass on both hosts and cannot detect the shared token. The
bridge does not detect or close the other host's outbox.

A single polling bridge serving both groups is rejected as well: each machine would depend on the
other machine's host, routing would cross hosts, and the audience check would fail as soon as a
second distinct bot joins the group. Two distinct bots in one group make the member count three, and
delivery stays suspended until one bot is removed.

Each instance supplies all four machine-local values in its own profile override; a patch replaces
the whole `config` object, so restate every value:

```yaml
- id: dsh-studio-telegram
  disabled: false
  config:
    token: "<that machine's bot token>"
    ownerId: 123456789
    chatId: -1001234567890
    instanceId: "laptop"
```

Never copy the token or the `.dsh-setup-telegram.json` state file between machines.

## Migrating an existing installation

An existing installation keeps its bot token, owner id, and group and adds an `instanceId`. The first
start adopts the stored binding once only when its bot id, owner id, and group id are all present and
match the configured values; the instance id is then written in place. A missing or mismatched
legacy identifier is not adopted: the old routing is retired, the journal entries settle from their
durable receipts (delivered or skipped), delivery stays suspended, and `/start` in the configured
group and instance is required. A stored binding that names a different instance is foreign and is
never adopted. A `/start` staged before this upgrade without an instance id is accepted only when the
stored binding was adopted for this instance; the chat id remains the security check.

Changing `instanceId` or `chatId` later suspends delivery to the stored and the configured binding
until `/start` rebinds the configured group and instance; the old binding's topic mappings, questions,
and journal settle before the new outbox starts. Thread ids are chat-scoped and never cross a group or
an instance. Changing the token (a new bot) or the owner resets routing and also requires `/start`.

## Behavior

- **Topics.** Every root session that runs a turn gets one forum topic, created lazily at the start of
  its first root turn, immediately before its first outbound content when no live topic exists yet,
  or when the owner selects it in `/sessions`; a session start, a title, or a `step/start` never
  creates one. The topic is renamed with a state icon (`⏳` working, `💤`
  idle, `📦` archived). Telegram documents no
  notification for an edit, but the member-side quiet-rename observation is still unverified; see
  Live verification. Subagent sessions and fork children get no topic. The name is truncated to Telegram's 128-character limit. Archive
  renames the topic and stops routing; a text send still queued or waiting for a retry is cancelled
  once its mapping is no longer active, and history stays. A topic Telegram reports missing is recreated
  once; a second failure is reported in `/sessions`. A topic created for `/new` is exempt from this
  automatic retry and is handled as described under New sessions. For an ordinary topic, if Telegram
  creates it but its response is lost, the automatic retry can create a duplicate; text sent to the
  unlinked copy is ignored. If that retry succeeds, select the session in `/sessions`, keep the topic
  that receives the confirmation, and delete the unlinked duplicate. If the retry outcome is unknown
  again, use **Retry topic** in `/sessions` first, then confirm the linked topic before deleting any
  duplicates. A session the bridge already knows is archived is skipped before it can reserve a group
  slot, and a failed mapping cancels a queued retry without losing its numeric thread id.
- **Titles.** Every observed event adopts the current host title on an existing active topic through
  the quiet rename path, keeping its `⏳`/`💤` marker; a missing, empty, or legacy stored
  `Session ...` fallback renders as `Untitled` in creation, retries, and renames, while a real title
  such as `Session timeout investigation` is preserved, never overwrites a real stored title, and is
  never renamed on an archived topic. After a reload the running turn is recovered from the session
  history, so an unmatched step never reports idle. A title edit skipped while delivery is suspended
  is retried on the next eligible event — even one with no fresh title — and the stored title updates
  only after Telegram accepts it. An older turn's end syncs a supplied title with the newer turn's
  working marker. Every ordinary title/marker edit rechecks the archive registry at dispatch; a
  session the workspace registry says archived gets none, and every dispatch/retry resolves only an
  active, unarchived mapping.
- **Notifications.** Each assistant text message is forwarded as one or more new messages in the
  session's topic as the event arrives, not batched at turn end, in order and once per assistant
  message; a message over `maxTextChars` is split into cap-bounded ordered parts. Only string text
  blocks are forwarded; tool calls, tool results, command payloads, and reasoning stay local. A
  completed turn sends exactly one completion when its final message is still unhandled; it does not
  repeat a message this turn already delivered, refused, or left with an uncertain transport outcome,
  and a turn that produced no assistant text still sends the fallback message once. Ending an
  outstanding older turn still sends its own fallback or error even below a newer closed-turn
  watermark, and an older end never clears a newer turn's open state, typing, or working marker; an
  older end still syncs a supplied title with the newer marker. A completion whose gate is closed at
  turn-end arrival is refused and not retained; one that was eligible at arrival but whose topic is
  missing or whose delivery closed before its handler is retained per turn, with its formatting, and
  drained once in turn order when the topic activates or delivery resumes, keeping the queue head
  while the mapping is inactive. An activation marker/typing follows the currently open turn. An
  error sends one message; a paired `agent/error` and turn-end error produce one, with a per-turn
  decision, while a suspended or late paired error is refused once (or ignored) and never retained.
  Status changes are renames; Telegram documents no notification for an edit, and the member-side
  quiet-rename observation is still unverified (see Live verification).
- **Formatted delivery.** Streamed assistant text and turn completions are sent as Telegram HTML:
  plain `&`, `<`, and `>` are escaped, and only complete, equal-width, word-bounded
  `**bold**`/`__bold__`, `*italic*`/`_italic_`, backtick code, triple-backtick fences, `~~strike~~`,
  HTTP(S) `[label](url)` links, and ATX `#`..`######` headings at a line start become entities. A
  heading renders as a bold line with its marker removed; `#hashtag`, an indented marker, and a
  marker inside a code fence, inline code, image, or link destination stay literal. Identifiers such
  as `MAX_TEXT_CHARS`, `**alpha__`, and `слово_раз_два` stay literal; crossed or unequal markers never
  produce a crossed entity; nested emphasis works in both orders; images stay literal as a whole span
  (balanced brackets allowed in alt text, and image syntax inside inline code stays code); a
  malformed destination (whitespace or a non-HTTP scheme) stays literal; a single-line triple-backtick
  fence keeps its body; a code-labeled link renders its visible code text as a single anchor entity
  with the full URL, and URLs may contain balanced parentheses. `maxTextChars` counts each part's
  visible text in Unicode code points, not the tags, and each part separately allows up to 4096
  visible UTF-16 units: a short label with a long URL survives, and genuinely oversized text is
  split into ordered parts at paragraph or line boundaries (with a hard split inside an unbreakable
  line), closing and reopening open entities per part. If Telegram rejects the entities, that part is
  retried once as plain text with the tags stripped, through the normal group queue. Approval,
  question, and notice messages are never formatted, including an error notice retained until its
  topic activates.
- **Owner echo.** Each direct prompt the owner types in the GUI is forwarded to its root session's
  topic as one new Telegram HTML message whose body is
  `<blockquote>You: <escaped owner text></blockquote>` with `parse_mode: HTML`. The `You:` label is
  added by the bridge; owner Markdown and literal HTML stay literal and display as typed. One echo is
  sent per direct prompt, in event order and before the assistant reply it produced, and it occupies
  one slot of the shared group queue. The bridge does not echo a prompt it admitted from Telegram
  itself (including a `/new` idea), a command, a retried prompt, a question reply, a tool result, a
  subagent or fork session, or anything observed while delivery is suspended or the topic is
  archived; a skipped echo is warned about once and never queued or replayed. A durable per-session
  watermark is claimed before the send and covers delivered and refused echoes, so an observer reload
  never repeats one; an echo claimed just before a crash may be lost and is never repeated. A
  Telegram parse rejection retries once as plain `You: <text>`, and an oversized echo is trimmed to
  the cap with the blockquote closed.
- **Questions and approvals.** A single single-select question resolves on the option press; a custom
  reply resolves a single-question call; a multi-select or multi-question call resolves on a complete
  batch. An approval-intent question shows its scope detail before any action and refuses free text.
  The first substantive answer from Telegram or the Web GUI wins; a late or superseded press is inert.
  An unanswered question expires after `questionTtlMs` and its replies become notices, never prompts.
  Approvals offer **Allow** and **Reject**, return `allowed-once` or `rejected`, fail closed after
  `approvalWaitMs` when no GUI client can answer, and lose their keyboard once decided.
- **Remote input and commands.** Text typed in a session's topic is admitted to that session through
  `sessionController.prompt` with `mode: 'queue'` and the turn's stable request id. `/stop` cancels
  the current turn only when the recorded turn is still current. `/sessions` opens the picker for
  root sessions; selecting a session without a topic creates and links it. Bare text in General
  never reaches a session — it opens the picker. `/new` is accepted only in the General topic and is
  described below. `/start` binds or re-verifies the group and instance.
- **New sessions.** `/new <idea>` is accepted only in the General topic; a session topic answers with
  "use the General topic" and creates nothing. The raw remainder after the command is the idea, so
  newlines survive, and an empty idea is a usage notice. The bridge calls the Host's
  `sessionController.create({})` with no requested session id, records the returned session id
  before creating the topic or admitting the idea, and links a forum topic for it. The idea is
  admitted with a `telegram-new-…` request id and is not echoed. The confirmation ("Session created
  and idea queued.") is sent in the new topic only after the idea's durable admission is verified;
  the new session is an ordinary root session in `/sessions`, the GUI, and the title/archive
  lifecycle. A host without the method answers with the honest refusal naming
  `sessionController.create`, and no session, topic, or retry is created. A definite create rejection
  sends one notice and creates nothing. An ambiguous create — a lost response, a timeout, or a restart
  after the request was journaled — sends one recovery notice in the General topic and settles: the
  bridge never creates the session again, never creates its topic, and never admits the idea, including
  after a restart; a possibly created session stays for the owner to resolve from `/sessions` or the
  GUI. A definite topic failure sends one notice, keeps the session listed, and creates no second
  topic. A `/new` topic whose creation outcome is unknown is persisted as owner-recovery-only: the
  bridge sends one recovery notice in the General topic, suppresses the automatic topic retry, and
  never creates a second topic automatically; the owner resolves a possible unlinked topic from
  `/sessions` or the panel's explicit retry. A replay verifies durable admission with the recorded
  session id and idea request id: `delivered` sends the confirmation without prompting again,
  `not-admitted` admits the idea with the same request id, `missing` is a terminal notice, and
  `unverified` stays staged without a second prompt. Admission and confirmation are separate phases:
  after a true flush the confirmation is claimed before its send; a crash after the flush but before
  the claim sends it once on replay, while a claimed confirmation or an unknown send outcome is never
  resent and settles with the outcome recorded unknown. The new session uses the Host's default
  project directory and default agent preset. The optional `/panel` new-session button is not
  included.
- **Durability.** Every authorized page action is staged durably before its first side effect, and
  every prompt is journaled with its exact text, resolved session id, target thread, request id, and
  the next uncommitted offset. The offset advances only across a contiguous prefix of settled updates
  and an entry retires only after the target session's flush resolves `true`. A vanished session or a
  permanently invalid request is consumed once and reported; a transient detach stays retryable. The
  inbound journal, offset, topic mappings, per-session owner-echo watermark, and `/new`
  creation/admission/topic/confirmation state are durable; the outbound queue of assistant messages,
  completions, and notices is memory only and is not replayed after a restart.
- **Rate limits and link previews.** Assistant-message, completion, notice, and owner-echo sends,
  keyboard edits, and their retries share one group queue at about twenty messages per minute with
  `retry_after`; a 429 delays subsequent operations, and text over the cap is split into cap-bounded
  ordered parts, so a message of N parts costs N sends. Forwarding starts at the assistant event and
  is delivered as group slots allow, so a short turn can end while its text still waits; each
  streamed message and each split part consumes one slot, a plain-text parse fallback reserves its
  own, and each echo or `/new` notice takes one slot with no merging. A busy turn can therefore
  delay its own completion and error notices behind the queue; a gate close or an inactive mapping
  between parts keeps the delivered parts and cancels the rest instead of replaying them. A failed
  approval edit can leave the previous keyboard visible until a later edit succeeds. Every send and
  edit carrying session text disables link previews, so a URL in a session result triggers no
  Telegram-side fetch.

## Configuration

| Key              | Default  | Meaning                                                                                                                                    |
| ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `enabled`        | omitted  | Optional mirror switch; omit it. The setup ships the row `disabled: true`, and an explicit `false` keeps the bridge inert                  |
| `token`          | —        | Bot token from @BotFather; machine-local, never committed                                                                                  |
| `ownerId`        | —        | Numeric Telegram user id of the only human member                                                                                          |
| `chatId`         | —        | Numeric private forum group id (negative)                                                                                                  |
| `instanceId`     | —        | Machine-local instance name, 1–64 letters, digits, `.`, `_`, or `-`; one bot and group per instance                                        |
| `pollTimeoutSec` | `30`     | `getUpdates` long-poll timeout, capped at 60                                                                                               |
| `debounceMs`     | `400`    | Reserved; currently unused — typed text is admitted immediately                                                                            |
| `maxTextChars`   | `3500`   | Per-part visible-text budget in Unicode code points; longer text is split, and each part separately allows up to 4096 visible UTF-16 units |
| `approvalWaitMs` | `120000` | Bounded approval wait before the fail-closed outcome; clamped to 2147483647 ms                                                             |
| `questionTtlMs`  | `900000` | How long an actionable question message stays answerable; clamped to 2147483647 ms                                                         |

Without an instance id, token, owner id, or chat id the bridge logs one informational line and makes
no Telegram request. The durable routing state is `.dsh-setup-telegram.json` in the Harness home; it
is derived data, and a missing or unparsable file starts from defaults.

## Limits and troubleshooting

- Telegram keeps updates for at most 24 hours. A longer poll gap invalidates the audience
  verification; the outbox stays gated until the member-count, owner-membership, and
  bot-administrator checks pass again. If someone joined while the host was offline, remove them.
- A demoted bot stops receiving membership updates even though polling may continue. The bridge
  suspends the outbox on `my_chat_member` and requires fresh checks before resume.
- While delivery is suspended — an extra member, a changed chat id or instance id, or a failed
  audience check — assistant messages, owner echoes, and completions already suspended at turn-end
  arrival, are refused rather than queued, with a logged warning. A completion eligible at arrival
  whose dispatch gate closes is deferred to the retained queue instead. A message refused at arrival,
  at the first topic lookup, or at dispatch is not replayed after the gate reopens; only later
  messages are delivered.
- A 403, a network failure, or an ambiguous HTTP 5xx counts as handled: the bridge warns, and that
  message is not resent by a later duplicate event or by the turn-end completion. An uncertain outcome
  trades a possible lost message for never posting it twice; a refused owner echo is likewise claimed
  and never replayed.
- An agent error that arrives while delivery is suspended is refused once and not retained; a late
  agent error for an already-closed turn is ignored; interleaved pairs share one per-turn decision. A
  retained completion queue waits through a suspension and drains once, in turn order, after delivery
  resumes or its topic activates; an inactive resolver keeps the attempted head queued.
- The completion's duplicate suppression is in memory for the running observer. A mid-turn host reload
  can therefore repeat once the final assistant text, including text that was delivered, refused, or
  left uncertain before the reload: the inbound journal, topic mappings, and owner-echo watermark are
  durable, but the outbound queue and handled-message identities are not.
- A `409 Conflict` means another consumer polls the same bot: this host warns, backs off
  exponentially with jitter, and keeps polling. Two machines sharing one token are the deployment
  error that produces it; the audience check cannot detect the shared token because Telegram
  presents one bot and one owner, so both hosts can pass. Give each instance its own bot. A `401`
  stops polling once; a `403` means the bot lost group rights. The token is never printed.
- Telegram caps each message's visible text at 4096 UTF-16 units and a topic name at 128; each part
  separately allows up to 4096 visible units, while `maxTextChars` counts visible Unicode code points.
  The bridge splits streamed assistant text and completions into cap-bounded parts without cutting a
  tag, entity, or surrogate pair; it trims and marks a topic name and single-message actionable/notice
  text, trims an oversized owner echo to the cap with its blockquote closed, and an oversized question
  form is split into bounded messages with stable numbers and one call identity.
- If the bridge is configured in the setup layer, a profile `cordis.patch.yml` value still wins. Do
  not install the setup bundle and an individual plugin bundle for the same plugin.

## Live verification (pending)

The live transport spike (task 2.1) needs a real bot token, a private forum group, and the owner's
chat id, none of which is available in the implementation environment. These checks are implemented
but **not yet observed against Telegram**:

1. `createForumTopic` with a title at and above the 128-character limit.
2. `sendMessage` with `message_thread_id` reaching the right topic.
3. A quiet `editForumTopic` observed by a group member (no notification).
4. A topic reply arriving with `message_thread_id` and `reply_to_message`.
5. Ordinary group messages arriving with privacy mode enabled for an administrator bot.
6. `getChatMemberCount` and `chat_member` updates for a two-member group.

Run them once with the owner's bot before relying on the bridge. Until then the implementation, the
fake-server tests, and this documentation are the evidence; the live calibration outcome is open.

A packaged-host acceptance runs in the suite (`packages/plugin-telegram/test/acceptance.test.ts`):
it loads the vendored setup plugin in a throwaway `DSH_HOME` with synthetic credentials, rewrites
`fetch` for `api.telegram.org` to a local fake Telegram server, binds by `/start`, creates one
topic, and checks one completion send. It exercises packaging and routing, not the real bot; the
itemized live checks above remain task 2.1.
