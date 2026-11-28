/** Prompt text validation used before journaling and again before admission. */
export function isValidPromptText(text) {
    return text !== undefined && text.trim() !== '' && text.length <= 4096;
}
/** Whether an admission rejection means the persisted session is gone. */
export function isAbsentSessionError(error) {
    if (typeof error !== 'object' || error === null)
        return false;
    const record = error;
    if (record.code === 'session/not-found')
        return true;
    return (typeof record.message === 'string' &&
        /session .*not found|no such session|does not exist/i.test(record.message));
}
/** Prompt admission for the durable journal. */
export class Journal {
    options;
    constructor(options) {
        this.options = options;
    }
    /** Try one staged prompt. It never mutates state; the caller settles the entry. */
    async admit(entry) {
        if (entry.kind !== 'prompt' ||
            entry.sessionId === undefined ||
            entry.requestId === undefined ||
            !isValidPromptText(entry.text)) {
            return { kind: 'terminal', notice: 'The queued prompt is invalid and was skipped.' };
        }
        const controller = this.options.controller;
        const sessions = this.options.sessions;
        if (controller === undefined || sessions === undefined) {
            return {
                kind: 'retryable',
                notice: 'The session service is not ready; the prompt stays queued.',
            };
        }
        let exists;
        try {
            exists = await this.options.sessionExists(entry.sessionId);
        }
        catch (error) {
            this.options.warn?.(`session existence check failed: ${messageOf(error)}`);
            return {
                kind: 'retryable',
                notice: 'The session could not be checked; the prompt stays queued.',
            };
        }
        if (!exists) {
            return {
                kind: 'terminal',
                notice: `Session ${entry.sessionId.slice(0, 8)} no longer exists; the prompt was skipped.`,
            };
        }
        try {
            await controller.prompt({
                requestId: entry.requestId,
                sessionId: entry.sessionId,
                mode: 'queue',
                content: [{ type: 'text', text: entry.text }],
            });
        }
        catch (error) {
            if (isAbsentSessionError(error)) {
                return {
                    kind: 'terminal',
                    notice: `Session ${entry.sessionId.slice(0, 8)} is absent; the prompt was skipped.`,
                };
            }
            this.options.warn?.(`prompt admission deferred: ${messageOf(error)}`);
            return {
                kind: 'retryable',
                notice: 'The session is not ready; the prompt stays queued and will be retried.',
            };
        }
        const session = sessions.get(entry.sessionId);
        if (session === undefined) {
            return {
                kind: 'retryable',
                notice: 'The admitted session detached before its flush; the prompt stays queued.',
            };
        }
        let flushed;
        try {
            flushed = await sessions.flush(session);
        }
        catch (error) {
            this.options.warn?.(`session flush deferred: ${messageOf(error)}`);
            return { kind: 'retryable', notice: 'The session flush failed; the prompt stays queued.' };
        }
        if (!flushed) {
            return {
                kind: 'retryable',
                notice: 'The session flush did not commit; the prompt stays queued.',
            };
        }
        return { kind: 'delivered' };
    }
}
function messageOf(error) {
    return error instanceof Error ? error.message : 'unknown error';
}
