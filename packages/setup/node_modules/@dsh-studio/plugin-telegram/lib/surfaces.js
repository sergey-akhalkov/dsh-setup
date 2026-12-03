/**
 * The narrow DSH surfaces the bridge uses, declared structurally so the plugin
 * depends only on `@deepseek-ai/cordis` at type-check time. The event and
 * service shapes mirror DSH 0.2.2 (`dsh-session`, `dsh-user-questions`,
 * `dsh-user-approval`, `dsh-workspace`, `dsh-api-session-controller`,
 * `dsh-typert-protocol`, `dsh-session-title`) and are faked in tests.
 */
/** Narrow an unknown to a plain record. */
export function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Read a `turn/end` event, or undefined for any other event. */
export function turnEndOf(event) {
    if (event.type !== 'turn/end' || !isRecord(event.data))
        return undefined;
    const turn = event.data.turn;
    const reason = event.data.reason;
    if (typeof turn !== 'number' || !isRecord(reason) || typeof reason.kind !== 'string') {
        return undefined;
    }
    if (reason.kind !== 'error' || !isRecord(reason.error)) {
        return { turn, kind: reason.kind };
    }
    const message = reason.error.message;
    const code = reason.error.code;
    return {
        turn,
        kind: reason.kind,
        errorText: typeof message === 'string' ? message : undefined,
        errorCode: typeof code === 'string' ? code : undefined,
    };
}
/** Whether a content block is text with a string body; object bodies are ignored. */
function isTextBlock(block) {
    return isRecord(block) && block.type === 'text' && typeof block.text === 'string';
}
/** Read one `assistant/message` event's text, or undefined when it carries none. */
export function assistantTextMessageOf(event) {
    if (event.type !== 'assistant/message' || !isRecord(event.data))
        return undefined;
    const turn = event.data.turn;
    const message = event.data.message;
    if (typeof turn !== 'number' || !isRecord(message))
        return undefined;
    if (!Array.isArray(message.content))
        return undefined;
    const text = message.content
        .filter(isTextBlock)
        .map((block) => block.text)
        .join('\n')
        .trim();
    if (text === '')
        return undefined;
    const id = message.id;
    // Distinct namespaces: an explicit id "seq:7" can never collide with a fallback.
    const messageId = typeof id === 'string' && id !== '' ? `id:${id}` : `seq:${String(event.seq)}`;
    return { turn, messageId, text };
}
/** Read the last assistant text message of one turn, or undefined when it has none. */
export function assistantTextMessageOfTurn(events, turn) {
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event === undefined)
            continue;
        const message = assistantTextMessageOf(event);
        if (message?.turn === turn)
            return message;
    }
    return undefined;
}
/** The bridge's reserved prompt request-id namespace: its own admitted prompts never echo. */
export const BRIDGE_REQUEST_ID_PREFIX = 'telegram-';
/**
 * Read one direct owner prompt: only a `user/message` whose source kind is
 * `user`, whose string text blocks join to non-empty text, and whose request
 * identity is outside the bridge's reserved namespace.
 */
export function ownerPromptMessageOf(event, reservedRequestPrefix = BRIDGE_REQUEST_ID_PREFIX) {
    if (event.type !== 'user/message' || !isRecord(event.data))
        return undefined;
    const data = event.data;
    const source = data.source;
    if (!isRecord(source) || source.kind !== 'user')
        return undefined;
    const requestId = messageSourceRequestId(data);
    if (requestId?.startsWith(reservedRequestPrefix))
        return undefined;
    if (!Array.isArray(data.content))
        return undefined;
    const text = data.content
        .filter(isTextBlock)
        .map((block) => block.text)
        .join('\n')
        .trim();
    if (text === '')
        return undefined;
    const id = data.id;
    // Distinct namespaces: an explicit id "seq:7" can never collide with a fallback.
    const messageId = typeof id === 'string' && id !== '' ? `id:${id}` : `seq:${String(event.seq)}`;
    return { messageId, seq: event.seq, text };
}
/** Read the assistant text of one turn, last message first. */
export function assistantTextOfTurn(events, turn) {
    return assistantTextMessageOfTurn(events, turn)?.text;
}
/** Every turn that started and has not ended in a session log. */
export function openTurnsOf(events) {
    const open = new Set();
    for (const event of events) {
        if (!isRecord(event.data) || typeof event.data.turn !== 'number')
            continue;
        if (event.type === 'turn/start')
            open.add(event.data.turn);
        else if (event.type === 'turn/end')
            open.delete(event.data.turn);
    }
    return [...open];
}
/** The highest turn that started and has not ended in a session log. */
export function openTurnOf(events) {
    let highest;
    for (const turn of openTurnsOf(events)) {
        if (highest === undefined || turn > highest)
            highest = turn;
    }
    return highest;
}
/** Whether a session is a root session (not a subagent child or fork child). */
export function isRootSession(session) {
    return (session.header.origin !== 'subagent' &&
        session.header.isSeeded !== true &&
        session.header.parentSession === undefined);
}
/** The tool-call id a session event settles, for late-question checks. */
export function settledQuestionCallOf(event) {
    if (event.type === 'user/message' && isRecord(event.data) && isRecord(event.data.source)) {
        const source = event.data.source;
        return source.kind === 'user-question-reply' && typeof source.callId === 'string'
            ? source.callId
            : undefined;
    }
    if (event.type === 'tool/result' && isRecord(event.data) && isRecord(event.data.message)) {
        const callId = event.data.message.toolCallId;
        return typeof callId === 'string' ? callId : undefined;
    }
    return undefined;
}
/** Extract an error message without ever printing the request that produced it. */
export function errorMessageOf(error) {
    if (error instanceof Error)
        return error.message;
    if (isRecord(error) && typeof error.message === 'string')
        return error.message;
    return 'unknown error';
}
/** The RPC/request identity one session message carries (DSH writes `source.rpcId`). */
function messageSourceRequestId(message) {
    if (!isRecord(message))
        return undefined;
    const source = message.source;
    if (!isRecord(source))
        return undefined;
    const id = source.rpcId ?? source.requestId;
    return typeof id === 'string' ? id : undefined;
}
/** Whether a session log holds durable admission evidence for one request id. */
export function requestInEvents(events, requestId) {
    for (const event of events) {
        const data = event.data;
        if (!isRecord(data))
            continue;
        if (event.type === 'user/message' && messageSourceRequestId(data) === requestId)
            return true;
        if (event.type === 'agent/inbox/spliced') {
            const inserted = data.inserted;
            if (Array.isArray(inserted)) {
                if (inserted.some((message) => messageSourceRequestId(message) === requestId))
                    return true;
            }
        }
        if (data.requestId === requestId)
            return true;
    }
    return false;
}
/**
 * Read the durable user-questions projection for one exact call. Accepts the
 * list projection `{active, settled}` and the single-call `{pending}` shape;
 * unrelated tool calls with the same id are never evidence.
 */
export function questionProjectionState(projection, callId) {
    if (!isRecord(projection))
        return undefined;
    if (Array.isArray(projection.active)) {
        const active = projection.active.find((entry) => isRecord(entry) && entry.callId === callId);
        if (isRecord(active)) {
            // DSH `answer` accepts only a call that has continued past its foreground ask.
            return active.state === 'continued' ? 'continued' : 'open';
        }
        // The projection lists every answerable call, so absence is terminal.
        return 'closed';
    }
    if (Array.isArray(projection.settled) &&
        projection.settled.some((entry) => isRecord(entry) && entry.callId === callId)) {
        return 'closed';
    }
    if (typeof projection.pending === 'boolean') {
        if (projection.callId !== undefined && projection.callId !== callId)
            return undefined;
        return projection.pending ? 'continued' : 'closed';
    }
    if (projection.callId === callId) {
        if (projection.state === 'continued')
            return 'continued';
        if (projection.state === 'open')
            return 'open';
        if (projection.state === 'settled' || projection.state === 'closed')
            return 'closed';
    }
    return undefined;
}
/**
 * Whether the stored log proves one exact call continued past its foreground ask.
 * The timed ask is journaled as `{pending:true, callId}`; a structural scan keeps
 * the proof independent of the list projection cache.
 */
export function questionContinuedInLog(events, callId) {
    const seen = (value, depth) => {
        if (depth > 8 || value === null || typeof value !== 'object')
            return false;
        if (Array.isArray(value))
            return value.some((item) => seen(item, depth + 1));
        const record = value;
        if (record.callId === callId && (record.pending === true || record.state === 'continued')) {
            return true;
        }
        return Object.values(record).some((item) => seen(item, depth + 1));
    };
    return events.some((event) => seen(event.data, 0));
}
/** A recorded question answer for the exact call (not an unrelated same-id tool). */
export function questionSettledInLog(events, callId) {
    return events.some((event) => {
        if (event.type !== 'user/message' || !isRecord(event.data))
            return false;
        const source = event.data.source;
        return isRecord(source) && source.kind === 'user-question-reply' && source.callId === callId;
    });
}
/**
 * Resolve one question's durable state: an exact answer closes, the projection
 * is authoritative, and no positive record means unknown (never open).
 */
export function questionStateFrom(projection, events, callId) {
    if (questionSettledInLog(events, callId))
        return 'closed';
    const state = questionProjectionState(projection, callId);
    if (state !== undefined)
        return state;
    return 'unknown';
}
/** DSH's terminal no-answerer sentinel for the question waterfall. */
export const NO_PROVIDER = Object.assign(new Error('no question answerer remains'), 
// DSH restores waterfall failures only when the name and code are both present.
{ name: 'UserQuestionError', code: 'NO_PROVIDER' });
/** Whether a waterfall abort reason is the foreground timeout, not a cancel. */
export function isAskTimedOut(reason) {
    if (reason === 'ASK_TIMED_OUT')
        return true;
    if (!isRecord(reason))
        return false;
    if (reason.code === 'ASK_TIMED_OUT' || reason.name === 'ASK_TIMED_OUT')
        return true;
    return typeof reason.message === 'string' && reason.message.includes('ASK_TIMED_OUT');
}
