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
/** Read the assistant text of one turn, last message first. */
export function assistantTextOfTurn(events, turn) {
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event === undefined || event.type !== 'assistant/message' || !isRecord(event.data))
            continue;
        if (event.data.turn !== turn || !isRecord(event.data.message))
            continue;
        const content = event.data.message.content;
        if (!Array.isArray(content))
            continue;
        const text = content
            .filter((block) => isRecord(block) && block.type === 'text')
            .map((block) => block.text)
            .join('\n')
            .trim();
        if (text !== '')
            return text;
    }
    return undefined;
}
/** The last open turn recorded in a session log, or undefined when closed. */
export function openTurnOf(events) {
    let open;
    for (const event of events) {
        if (!isRecord(event.data) || typeof event.data.turn !== 'number')
            continue;
        if (event.type === 'turn/start')
            open = event.data.turn;
        else if (event.type === 'turn/end')
            open = undefined;
    }
    return open;
}
/** Whether a session is a root session (not a subagent child or fork child). */
export function isRootSession(session) {
    return session.header.origin !== 'subagent' && session.header.isSeeded !== true;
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
/** Positive evidence that one question call was recorded in the persisted log. */
export function questionCallInLog(events, callId) {
    return events.some((event) => {
        const data = event.data;
        if (!isRecord(data))
            return false;
        if (data.callId === callId)
            return true;
        if (isRecord(data.source) && data.source.callId === callId)
            return true;
        if (isRecord(data.message)) {
            const message = data.message;
            if (message.toolCallId === callId || message.id === callId)
                return true;
        }
        return false;
    });
}
