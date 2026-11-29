/**
 * Inbound routing: authorize by owner and bound group, classify actionable
 * replies before prompts, parse commands and numbered batch replies, and render
 * the General-topic session picker.
 */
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
/** Parse `/command args`; undefined for ordinary text. */
export function parseCommand(text) {
    const match = /^\/([A-Za-z][A-Za-z0-9_-]*)(?:@[A-Za-z0-9_]+)?(?:\s+(.*))?$/.exec(text.trim());
    if (match === null || match[1] === undefined)
        return undefined;
    const rest = match[2]?.trim() ?? '';
    return {
        command: match[1].toLowerCase(),
        args: rest === '' ? [] : rest.split(/\s+/),
    };
}
/** Parse the numbered batch form: one line per question, stable 1-based numbers. */
export function parseNumberedReply(text, questionCount) {
    const found = new Map();
    for (const line of text.split(/\r?\n/)) {
        if (line.trim() === '')
            continue;
        const match = /^\s*(\d+)\s*[.)]\s*(.+?)\s*$/.exec(line);
        if (match === null || match[1] === undefined || match[2] === undefined)
            return undefined;
        const index = Number(match[1]);
        if (!Number.isSafeInteger(index) || index < 1 || index > questionCount)
            return undefined;
        if (found.has(index))
            return undefined;
        found.set(index, match[2]);
    }
    if (found.size !== questionCount)
        return undefined;
    return [...found.entries()]
        .sort(([left], [right]) => left - right)
        .map(([index, value]) => ({ index, value }));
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
    if (command?.command === 'start')
        return { kind: 'start' };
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
    if (command?.command === 'sessions')
        return { kind: 'sessions' };
    if (command?.command === 'stop') {
        if (threadId === undefined)
            return { kind: 'ignore', notice: 'This topic is not linked to a session.' };
        const target = topic ?? findArchived(context.topics, threadId);
        if (target === undefined)
            return { kind: 'ignore', notice: 'This topic is not linked to a session.' };
        return { kind: 'stop', sessionId: target.sessionId, threadId };
    }
    const marker = parseActionMarker(message.reply_to_message?.text);
    if (marker !== undefined) {
        if (threadId === undefined)
            return { kind: 'ignore' };
        return { kind: 'reply', marker, text: text.trim(), threadId };
    }
    if (topic === undefined) {
        if (threadId === undefined)
            return { kind: 'panel' };
        return { kind: 'ignore', notice: 'This topic is not linked to a session.' };
    }
    if (threadId === undefined)
        return { kind: 'panel' };
    return { kind: 'prompt', sessionId: topic.sessionId, threadId, text: text.trim() };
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
function findArchived(topics, threadId) {
    return topics.find((item) => item.threadId === threadId && item.archived);
}
/** Render the picker text and its inline keyboard. */
export function renderPanel(rows) {
    const shown = rows.slice(0, 10);
    if (shown.length === 0) {
        return { text: 'No root sessions yet.', keyboard: [] };
    }
    const lines = shown.map((row) => {
        const icon = row.archived ? '📦' : row.running ? '▶️' : '💬';
        return `${icon} ${row.title} · ${row.sessionId.slice(0, 8)}`;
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
    return { text: `Sessions:\n${lines.join('\n')}\n\nSend /sessions for this picker.`, keyboard };
}
