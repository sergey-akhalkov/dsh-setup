/**
 * Inbound routing: authorize by owner and bound group, classify actionable
 * replies before commands and prompts, parse commands and numbered batch
 * replies, and render the General-topic session picker.
 */
import { TELEGRAM_TEXT_LIMIT } from './format.js';
import { TRIM_MARKER } from './outbox.js';
import { OUTCOME } from './outcome.js';
const MARKER = /\[#([0-9a-f]{8})\.([0-9a-f]{6})\]/g;
/** Build the marker appended to every actionable message. */
export function actionMarker(callRef, copyId) {
    return `[#${callRef}.${copyId}]`;
}
/** Read the last marker in a message, or undefined for ordinary text. */
export function parseActionMarker(text) {
    if (text === undefined)
        return undefined;
    let found;
    for (const match of text.matchAll(MARKER)) {
        const callRef = match[1];
        const copyId = match[2];
        if (callRef !== undefined && copyId !== undefined)
            found = { callRef, copyId };
    }
    return found;
}
/** Minimum body and settlement-outcome room beside the markers. */
const ACTIONABLE_BODY_MIN = 4;
const SETTLEMENT_OUTCOME_RESERVE = 24;
/**
 * Whether a cap can carry a usable actionable message plus its full marker and
 * a visible settlement outcome later. Smaller caps decline the offer entirely.
 */
export function actionableBudgetFits(marker, maxChars) {
    const fixed = `${TRIM_MARKER}\n${marker}`;
    return (maxChars >= [...fixed].length + SETTLEMENT_OUTCOME_RESERVE + ACTIONABLE_BODY_MIN &&
        fixed.length + SETTLEMENT_OUTCOME_RESERVE + ACTIONABLE_BODY_MIN <= TELEGRAM_TEXT_LIMIT);
}
/** Fit a body to one code-point and one UTF-16 unit budget, keeping surrogates whole. */
function fitBody(body, charRoom, unitRoom) {
    const kept = [];
    let units = 0;
    for (const character of [...body]) {
        if (kept.length >= charRoom || units + character.length > unitRoom)
            break;
        kept.push(character);
        units += character.length;
    }
    return kept.join('');
}
function bodyWithoutMarker(text, marker) {
    return text.endsWith(marker) ? text.slice(0, text.length - marker.length) : text;
}
/**
 * Trim an actionable body while reserving room for the trim notice and the full
 * call marker. Returns undefined when the cap cannot carry a usable message; the
 * caller must then decline the Telegram offer instead of sending a markerless one.
 */
export function fitActionableText(text, marker, maxChars) {
    if ([...text].length <= maxChars && text.length <= TELEGRAM_TEXT_LIMIT)
        return text;
    if (!actionableBudgetFits(marker, maxChars))
        return undefined;
    const body = bodyWithoutMarker(text, marker);
    const suffix = `${TRIM_MARKER}\n${marker}`;
    // Reserve the complete marker under both limits; a UTF-16 cut must not strip it.
    const charRoom = Math.max(0, maxChars - [...suffix].length);
    const unitRoom = Math.max(0, TELEGRAM_TEXT_LIMIT - suffix.length);
    return `${fitBody(body.trimEnd(), charRoom, unitRoom)}${suffix}`;
}
/**
 * Compose a settlement edit that reserves room for the outcome and the marker
 * first, so a near-cap original request can never trim away the decision.
 */
export function fitSettlementText(original, outcome, marker, maxChars) {
    const body = bodyWithoutMarker(original, marker);
    const markerTail = `\n${marker}`;
    // Reserve room for a recognizable outcome and the marker first; a long answer
    // may be truncated, but the terminal edit must always remove its keyboard.
    const outcomeRoom = maxChars - [...TRIM_MARKER].length - [...markerTail].length - 2;
    if (outcomeRoom < 8)
        return undefined;
    const boundedOutcome = truncateText(outcome.trim(), Math.max(8, outcomeRoom));
    const tail = `${boundedOutcome}${markerTail}`;
    if ([...body].length + 2 + [...tail].length <= maxChars)
        return `${body}\n\n${tail}`;
    const suffix = `${TRIM_MARKER}\n\n${tail}`;
    if ([...suffix].length > maxChars)
        return undefined;
    const room = maxChars - [...suffix].length;
    return `${[...body.trimEnd()].slice(0, room).join('')}${suffix}`;
}
/** Bound one line of text by code points, with a visible clip mark. */
function truncateText(text, limit) {
    const characters = [...text];
    if (characters.length <= limit)
        return text;
    return `${characters.slice(0, Math.max(1, limit - 1)).join('')}…`;
}
/** Parse `/command args`; undefined for ordinary text. */
export function parseCommand(text) {
    const match = /^\/([A-Za-z][A-Za-z0-9_-]*)(?:@([A-Za-z0-9_]+))?(?:\s+(.*))?$/.exec(text.trim());
    if (match === null || match[1] === undefined)
        return undefined;
    const rest = match[3]?.trim() ?? '';
    return {
        command: match[1].toLowerCase(),
        args: rest === '' ? [] : rest.split(/\s+/),
        ...(match[2] === undefined ? {} : { addressee: match[2] }),
    };
}
/** Whether one `@addressee` names this bot (an absent addressee is universal). */
function addresseeMatches(addressee, botUsername) {
    if (addressee === undefined)
        return true;
    if (botUsername === undefined)
        return false;
    return addressee.toLowerCase() === botUsername.toLowerCase();
}
/** Whether one command is addressed to this bot (an absent addressee is universal). */
function addressedToBot(command, botUsername) {
    return addresseeMatches(command.addressee, botUsername);
}
/**
 * Parse `/new <idea>` separately from `parseCommand`: that parser is single-line
 * and whitespace-splits its arguments, so a multi-line idea would otherwise be
 * lost. Only the command token and its one separator are consumed.
 */
export function parseNewIdea(text) {
    const match = /^\/new(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/.exec(text.trim());
    if (match === null)
        return undefined;
    return {
        idea: (match[2] ?? '').trim(),
        ...(match[1] === undefined ? {} : { addressee: match[1] }),
    };
}
/** Parse the numbered batch form: one line per question, stable 1-based numbers. */
export function parseNumberedReply(text, questionCount) {
    const found = new Map();
    for (const line of text.split(/\r?\n/)) {
        if (line.trim() === '')
            continue;
        const match = /^\s*(\d+)\s*[.)]\s*(.*)$/.exec(line);
        if (match === null || match[1] === undefined || match[2] === undefined)
            return undefined;
        const index = Number(match[1]);
        if (!Number.isSafeInteger(index) || index < 1 || index > questionCount)
            return undefined;
        const value = match[2].trim();
        if (value === '')
            return undefined;
        if (found.has(index))
            return undefined;
        found.set(index, value);
    }
    if (found.size !== questionCount)
        return undefined;
    return [...found.entries()]
        .sort(([left], [right]) => left - right)
        .map(([index, value]) => ({ index, value }));
}
/** The call reference encoded in one actionable callback payload. */
export function parseCallbackCallRef(data) {
    if (data === undefined)
        return undefined;
    const question = /^q:([0-9a-f]{8}):/.exec(data);
    if (question?.[1] !== undefined)
        return question[1];
    const approval = /^a:([0-9a-f]{8}):/.exec(data);
    if (approval?.[1] !== undefined)
        return approval[1];
    const done = /^d:([0-9a-f]{8}):/.exec(data);
    return done?.[1];
}
/** Classify one message; unauthorized senders and foreign chats are never content-routed. */
export function classifyMessage(message, context) {
    if (message.from === undefined || message.from.id !== context.ownerId)
        return { kind: 'ignore' };
    if (message.chat.id !== context.chatId)
        return { kind: 'ignore' };
    const text = message.text;
    if (text === undefined)
        return { kind: 'ignore' };
    const command = parseCommand(text);
    // An addressee check waits until after actionable-quote classification: a
    // command-shaped text quoted at this bot may still be an answer.
    const addresseeOk = command === undefined || addressedToBot(command, context.botUsername);
    const activeBinding = context.boundChatId !== undefined && context.boundChatId === context.chatId;
    // The pre-binding exception: the owner's /start in the configured group binds it.
    if (command?.command === 'start' && !activeBinding) {
        return addresseeOk ? { kind: 'start' } : { kind: 'ignore' };
    }
    // A changed chat id keeps the old binding: only /start in the configured chat is served.
    if (context.boundChatId !== undefined && context.boundChatId !== context.chatId) {
        return { kind: 'ignore' };
    }
    if (context.boundChatId === undefined)
        return { kind: 'ignore' };
    const threadId = message.message_thread_id;
    const topic = threadId === undefined
        ? undefined
        : context.topics.find((item) => item.threadId === threadId && !item.archived);
    const archivedTopic = threadId === undefined
        ? undefined
        : context.topics.find((item) => item.threadId === threadId && item.archived);
    // An archived topic stops routing commands and actionable replies alike.
    if (archivedTopic !== undefined)
        return { kind: 'ignore', notice: OUTCOME.sessionArchived };
    // A reply to an actionable copy is classified before any command dispatch. Only
    // this bot's quotation in this chat and thread can redirect an answer.
    const quoted = message.reply_to_message;
    const quotedFromBot = quoted?.from !== undefined &&
        (context.botId !== undefined
            ? quoted.from.id === context.botId
            : quoted.from.id !== context.ownerId);
    const marker = quoted !== undefined &&
        quotedFromBot &&
        quoted.chat?.id === message.chat.id &&
        (quoted.message_thread_id ?? undefined) === threadId
        ? parseActionMarker(quoted.text)
        : undefined;
    if (marker !== undefined) {
        if (threadId === undefined || quoted === undefined)
            return { kind: 'ignore' };
        return {
            kind: 'reply',
            marker,
            text: text.trim(),
            threadId,
            quotedMessageId: quoted.message_id,
        };
    }
    // A command for another bot is inert after the actionable-quote path.
    if (!addresseeOk)
        return { kind: 'ignore' };
    if (command?.command === 'start')
        return { kind: 'start' };
    if (command?.command === 'sessions')
        return { kind: 'sessions' };
    if (command?.command === 'stop') {
        if (threadId === undefined || topic === undefined) {
            return { kind: 'ignore', notice: 'This topic is not linked to a session.' };
        }
        return { kind: 'stop', sessionId: topic.sessionId, threadId };
    }
    const newIdea = parseNewIdea(text);
    if (newIdea !== undefined) {
        if (!addresseeMatches(newIdea.addressee, context.botUsername))
            return { kind: 'ignore' };
        // The General topic (no message_thread_id) is the only place `/new` is accepted.
        if (threadId !== undefined)
            return { kind: 'ignore', notice: OUTCOME.newGeneralOnly };
        if (newIdea.idea === '')
            return { kind: 'ignore', notice: OUTCOME.newUsage };
        return { kind: 'new', text: newIdea.idea };
    }
    if (topic === undefined) {
        if (threadId === undefined)
            return { kind: 'panel' };
        return { kind: 'ignore', notice: 'This topic is not linked to a session.' };
    }
    if (threadId === undefined)
        return { kind: 'panel' };
    // Journal the original text; trimming is only for blank-input detection.
    return { kind: 'prompt', sessionId: topic.sessionId, threadId, text };
}
/** Classify callback data; unknown payloads stay inert. */
export function classifyCallback(data) {
    if (data === undefined)
        return { kind: 'unknown' };
    const parts = data.split(':');
    const tag = parts[0];
    if (tag === 'q' && parts.length === 5) {
        const callRef = parts[1];
        const copyId = parts[2];
        const questionIndex = Number(parts[3]);
        const optionIndex = Number(parts[4]);
        if (callRef === undefined || copyId === undefined)
            return { kind: 'unknown' };
        if (!Number.isSafeInteger(questionIndex) || !Number.isSafeInteger(optionIndex)) {
            return { kind: 'unknown' };
        }
        return { kind: 'question', callRef, copyId, questionIndex, optionIndex };
    }
    if (tag === 'd' && parts.length === 3) {
        const callRef = parts[1];
        const copyId = parts[2];
        if (callRef === undefined || copyId === undefined)
            return { kind: 'unknown' };
        return { kind: 'question-done', callRef, copyId };
    }
    if (tag === 'a' && parts.length === 4) {
        const callRef = parts[1];
        const copyId = parts[2];
        const decision = parts[3];
        if (callRef === undefined || copyId === undefined)
            return { kind: 'unknown' };
        if (decision !== 'allow' && decision !== 'reject')
            return { kind: 'unknown' };
        return { kind: 'approval', callRef, copyId, decision };
    }
    if (tag === 'retry' && parts.length === 2 && parts[1] !== undefined) {
        return { kind: 'retry-topic', sessionId: parts[1] };
    }
    if (tag === 'sel' && parts.length === 2 && parts[1] !== undefined) {
        return { kind: 'select', sessionId: parts[1] };
    }
    if (tag === 'panel' && parts.length === 1)
        return { kind: 'panel' };
    if (tag === 'panel' && parts.length === 2) {
        const offset = Number(parts[1]);
        return Number.isSafeInteger(offset) && offset >= 0
            ? { kind: 'panel', offset }
            : { kind: 'unknown' };
    }
    return { kind: 'unknown' };
}
/** Authorize one callback press: owner-only inside the bound group. */
export function classifyCallbackQuery(query, context) {
    if (query.from.id !== context.ownerId)
        return { kind: 'unknown' };
    if (query.message === undefined || query.message.chat.id !== context.boundChatId) {
        return { kind: 'unknown' };
    }
    return classifyCallback(query.data);
}
/** Render one page of the picker; navigation makes every root reachable. */
export function renderPanel(rows, offset = 0) {
    const start = Math.max(0, Math.min(offset, Math.max(0, rows.length - 1)));
    const shown = rows.slice(start, start + 10);
    if (shown.length === 0) {
        return { text: 'No root sessions yet.', keyboard: [] };
    }
    const lines = shown.map((row) => {
        const icon = row.archived ? '📦' : row.running ? '▶️' : '💬';
        return `${icon} ${row.title}`;
    });
    const keyboard = shown.map((row) => [
        {
            text: `${row.archived ? '📦' : row.running ? '▶️' : '💬'} ${row.title}`.slice(0, 60),
            callback_data: `sel:${row.sessionId}`,
        },
    ]);
    for (const row of shown) {
        if (!row.needsTopicRetry)
            continue;
        keyboard.push([
            {
                text: `Retry topic: ${row.title}`.slice(0, 60),
                callback_data: `retry:${row.sessionId}`,
            },
        ]);
    }
    const nav = [];
    if (start > 0) {
        nav.push({ text: '⬅️ Previous', callback_data: `panel:${String(Math.max(0, start - 10))}` });
    }
    if (start + shown.length < rows.length) {
        nav.push({ text: 'Next ➡️', callback_data: `panel:${String(start + 10)}` });
    }
    if (nav.length > 0)
        keyboard.push(nav);
    const page = rows.length > 10
        ? ` (${String(start + 1)}–${String(start + shown.length)} of ${String(rows.length)})`
        : '';
    return {
        text: `Sessions${page}:\n${lines.join('\n')}\n\nSend /sessions for this picker.`,
        keyboard,
    };
}
