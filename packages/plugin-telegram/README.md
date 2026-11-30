# @dsh-setup/plugin-telegram

Telegram bridge for DeepSeek Harness: one private forum group with a topic per root session,
streamed assistant messages and error notices, questions and approvals with inline keyboards, remote
prompts, `/stop`, `/sessions`, and durable journaled admission.

Host-only and outbound-only. The bridge long-polls the Bot API over HTTPS and never opens a port or a
public URL. The row ships **disabled** in the setup bundle and is inert until a machine-local profile
patch supplies a token, owner id, and group id.

## Requirements

- A bot from [@BotFather](https://t.me/BotFather) and its token.
- One **private** forum group whose only human member is the owner, with the bot added as an
  administrator that has the **Manage Topics** right. No privacy-mode change is needed for an
  administrator bot.
- The owner's numeric user id and the group's numeric chat id (negative for a supergroup).
- One bot per machine. Telegram allows one `getUpdates` consumer per bot, so never share a token
  between hosts: two machines polling the same bot compete for one update stream.

The served group must stay invite-only. Session text leaves the machine to Telegram; a member who
joins a forum group can read existing history, and Telegram cannot retroactively hide it in forum
mode. The bridge reports an extra member and suspends delivery, but it cannot revoke history already
read. The token, owner id, and chat id are machine-local values and must never be committed, logged,
or placed in examples.

## Enable

Put the values in the profile's `cordis.patch.yml`, enabling the row:

```yaml
- id: dsh-setup-telegram
  disabled: false
  config:
    token: "<bot token from @BotFather>"
    ownerId: 123456789
    chatId: -1001234567890
```

A configuration patch replaces the whole config object. Then send `/start` in the group to bind it.
A different chat cannot rebind. Changing `chatId` suspends delivery to both groups until `/start`
arrives in the newly configured group.

## Configuration

| Key              | Default  | Meaning                                                                                                                   |
| ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------- |
| `enabled`        | omitted  | Optional mirror switch; omit it. The setup ships the row `disabled: true`, and an explicit `false` keeps the bridge inert |
| `token`          | —        | Bot token from @BotFather; machine-local                                                                                  |
| `ownerId`        | —        | Numeric Telegram user id of the only human member                                                                         |
| `chatId`         | —        | Numeric private forum group id (negative)                                                                                 |
| `pollTimeoutSec` | `30`     | `getUpdates` long-poll timeout, capped at 60                                                                              |
| `debounceMs`     | `400`    | Reserved; currently unused — typed text is admitted immediately                                                           |
| `maxTextChars`   | `3500`   | Per-part assistant-message/completion budget; longer text is split, capped at 4096                                        |
| `approvalWaitMs` | `120000` | Bounded approval wait before the fail-closed outcome; clamped to 2147483647 ms                                            |
| `questionTtlMs`  | `900000` | How long an actionable question message stays answerable; clamped to 2147483647 ms                                        |

Without a token, owner id, or chat id the bridge logs one informational line and makes no Telegram
request. Durable routing state lives in `.dsh-setup-telegram.json` in the Harness home; a missing or
unparsable file starts from defaults.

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

Assistant-message, completion, and notice sends, keyboard edits, and their retries share one group
queue at about twenty messages per minute, honor `retry_after`, and disable link previews for session
text. Assistant text over the configured cap is split into ordered parts instead of trimmed, so a
message of N parts costs N slots; single-message actionable and notice text keeps the bounded trim.
Each streamed assistant message and each split part consumes one slot of that budget, so a busy turn
can delay its own completion and error notices behind the queue. A failed approval edit can leave the
previous keyboard visible until a later edit succeeds. The security model, profile override, limits,
and the still-pending live transport spike are documented in the repository's `docs/telegram.md`.
