# @dsh-studio/plugin-telegram

Telegram bridge for DeepSeek Harness: one private forum group with a topic per root session,
streamed assistant messages and error notices, a quoted echo of each direct GUI prompt, questions and
approvals with inline keyboards, remote prompts, `/stop`, `/sessions`, `/new <idea>` to start a root
session from Telegram, and durable journaled admission.

Host-only and outbound-only. The bridge long-polls the Bot API over HTTPS and never opens a port or a
public URL. The row ships **disabled** in the setup bundle and is inert until a machine-local profile
patch supplies a token, owner id, group id, and instance id.

## Requirements

- A bot from [@BotFather](https://t.me/BotFather) and its token.
- One **private** forum group whose only human member is the owner, with the bot added as an
  administrator that has the **Manage Topics** right. No privacy-mode change is needed for an
  administrator bot.
- The owner's numeric user id and the group's numeric chat id (negative for a supergroup).
- A machine-local `instanceId`: 1–64 letters, digits, `.`, `_`, or `-`. One instance is exactly one
  bot token, one private group, and one instance id. Never share a bot token between hosts: Telegram
  allows one `getUpdates` consumer per bot, so a second host warns, backs off, and keeps polling, and
  can lose updates, while the audience check cannot detect the shared token — it sees one bot and
  one owner and can pass on both hosts. Two distinct bots in one group instead make the member count
  three, so the audience check suspends delivery until one bot is removed. One polling bridge
  serving two machines' groups is not a supported deployment.

The served group must stay invite-only. Session text leaves the machine to Telegram; a member who
joins a forum group can read existing history, and Telegram cannot retroactively hide it in forum
mode. The bridge reports an extra member and suspends delivery, but it cannot revoke history already
read. The token, owner id, and chat id are machine-local secrets and must never be committed or
logged; the instance id is a non-secret name persisted in the state file.

## Enable

Put the values in the profile's `cordis.patch.yml`, enabling the row:

```yaml
- id: dsh-studio-telegram
  disabled: false
  config:
    token: "<bot token from @BotFather>"
    ownerId: 123456789
    chatId: -1001234567890
    instanceId: "desk"
```

A configuration patch replaces the whole config object, so restate any option you change. Then send
`/start` in the group to bind it. A different chat or instance cannot rebind. Changing `chatId` or
`instanceId` suspends delivery to the stored and the configured binding until `/start` arrives in the
newly configured group and instance. Changing the token (a new bot) or the owner resets routing and
also requires `/start`. An existing pre-instance installation adds `instanceId` and keeps its current
bot, owner, and group: the stored binding is adopted once only when its bot id, owner id, and group
id are all present and match; a missing or mismatched legacy binding is not adopted, its journal
entries settle from durable receipts, and `/start` is required. Never copy the token or the
`.dsh-setup-telegram.json` state file between machines.

## Configuration

| Key              | Default  | Meaning                                                                                                                   |
| ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------- |
| `enabled`        | omitted  | Optional mirror switch; omit it. The setup ships the row `disabled: true`, and an explicit `false` keeps the bridge inert |
| `token`          | —        | Bot token from @BotFather; machine-local                                                                                  |
| `ownerId`        | —        | Numeric Telegram user id of the only human member                                                                         |
| `chatId`         | —        | Numeric private forum group id (negative)                                                                                 |
| `instanceId`     | —        | Machine-local instance name; one bot and group per instance                                                               |
| `pollTimeoutSec` | `30`     | `getUpdates` long-poll timeout, capped at 60                                                                              |
| `debounceMs`     | `400`    | Reserved; currently unused — typed text is admitted immediately                                                           |
| `maxTextChars`   | `3500`   | Per-part assistant-message/completion budget; longer text is split, capped at 4096                                        |
| `approvalWaitMs` | `120000` | Bounded approval wait before the fail-closed outcome; clamped to 2147483647 ms                                            |
| `questionTtlMs`  | `900000` | How long an actionable question message stays answerable; clamped to 2147483647 ms                                        |

Without an instance id, token, owner id, or chat id the bridge logs one informational line and makes
no Telegram request. Durable routing state lives in `.dsh-setup-telegram.json` in the Harness home; a
missing or unparsable file starts from defaults.

## Behavior

One topic per root session (subagents and fork children get none), truncated to Telegram's
128-character limit and renamed with a state icon (Telegram documents no notification for an edit;
the member-side observation is still unverified). Each assistant text message is forwarded as its own
new message while the turn runs, once per assistant message, and only string text blocks are
forwarded, so tool calls, tool results, command payloads, and reasoning stay local. A completed turn
does not repeat a message it already delivered or refused while suspended; the identity state lives
in memory for the running observer, so a mid-turn reload can repeat the final text once. A turn
without assistant text still sends the fallback, and an error sends one message (a paired
`agent/error` and turn-end error produce one). Questions and approvals offer inline
keyboards, the first substantive answer from Telegram or the Web GUI wins, and late or superseded
presses are inert. Topic text is admitted through `sessionController.prompt` and journaled before
admission; `/stop` cancels only the recorded current turn; `/sessions` opens the root-session picker.

Each direct owner prompt typed in the GUI is echoed once into its root session's topic as one new
Telegram HTML message, `<blockquote>You: <escaped text></blockquote>`, with the `You:` label added by
the bridge and owner Markdown or literal HTML kept literal. The echo takes one group-queue slot and
arrives before the assistant reply it produced. Telegram-admitted prompts (including a `/new` idea),
commands, retries, question replies, tool results, subagent and fork sessions, suspended delivery,
and archived topics are never echoed; a skipped echo is warned about once and never replayed. A
durable per-session watermark is claimed before the send and covers delivered and refused echoes, so
a reload never repeats one; an echo claimed just before a crash may be lost and is never repeated.
An oversized echo is trimmed to the cap with its blockquote closed.

`/new <idea>` is accepted only in the General topic and uses the raw remainder as the idea; it calls
`sessionController.create({})` with no requested session id, records the returned identity, and links
a topic before admitting the idea. The idea is not echoed, and the confirmation is sent only after
durable admission is verified. An ambiguous create sends one recovery notice and never re-creates the
session or admits the idea, before or after a restart; a definite topic failure keeps the session
listed and creates no second topic; a `/new` topic with an unknown creation response is
owner-recovery-only, sends one General recovery notice, and is never retried automatically. A replay
reuses the recorded session and verifies durable admission, and the confirmation is claimed before
its send so a crash or unknown outcome never resends it. The session uses the Host's default
directory and agent preset, and there is no `/panel` new-session button.

Assistant-message, completion, notice, and owner-echo sends, keyboard edits, and their retries share
one group queue at about twenty messages per minute, honor `retry_after`, and disable link previews
for session text. Assistant text over the configured cap is split into ordered parts instead of
trimmed, so a message of N parts costs N slots; single-message actionable and notice text keeps the
bounded trim, and each echo or `/new` notice takes one slot with no merging. Each streamed assistant
message and each split part consumes one slot of that budget, so a busy turn can delay its own
completion and error notices behind the queue. A failed approval edit can leave the previous keyboard
visible until a later edit succeeds. The security model, profile override, limits, shared-token
`409` backoff, migration, and the still-pending live transport spike are documented in the
repository's `docs/telegram.md`.
