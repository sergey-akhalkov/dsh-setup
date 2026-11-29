import { assistantTextMessageOf, assistantTextOfTurn, errorMessageOf, isRootSession, turnEndOf, } from './surfaces.js';
/** Observes root sessions only; subagent and fork children stay silent. */
export class SessionObserver {
    options;
    openTurns = new Map();
    notifiedErrorTurns = new Map();
    streamed = new Map();
    tail = Promise.resolve();
    stopped = false;
    constructor(options) {
        this.options = options;
    }
    /** Invalidate pending observer work on unload; no side effect may start after. */
    stop() {
        this.stopped = true;
    }
    /** The last turn still open for one session, if any. */
    openTurn(sessionId) {
        return this.openTurns.get(sessionId);
    }
    /** Observe one session event; handlers stay ordered and errors stay contained. */
    observe(session, event) {
        if (this.stopped || !isRootSession(session))
            return;
        this.tail = this.tail
            .then(() => this.handle(session, event))
            .catch((error) => {
            this.options.warn?.(`session event handling failed: ${errorMessageOf(error)}`);
        });
    }
    /** Observe an `agent/error` outside the turn-end path. */
    observeAgentError(agent, turn, error) {
        if (this.stopped || !isRootSession(agent.session))
            return;
        this.tail = this.tail
            .then(async () => {
            if (this.stopped)
                return;
            if (this.notifiedErrorTurns.get(agent.session.id) === turn)
                return;
            this.notifiedErrorTurns.set(agent.session.id, turn);
            const title = this.options.titleFor(agent.session.id);
            const topic = await this.options.topics.ensure(agent.session.id, title);
            if (this.stopped)
                return;
            if (topic?.threadId === undefined || topic.threadId === null)
                return;
            await this.options.outbox.send(topic.threadId, `❌ Session error (${sessionName(agent.session.id, title)}): ${errorMessageOf(error)}`, { maxChars: this.options.maxTextChars });
        })
            .catch((error) => {
            this.options.warn?.(`agent error handling failed: ${errorMessageOf(error)}`);
        });
    }
    /** Archive one topic quietly; called by the workspace notification and startup reconcile. */
    archive(sessionId) {
        this.options.topics.archive(sessionId);
    }
    /** Reconcile every stored topic against the archive registry before the journal drain. */
    reconcileArchived(archivedSessionIds) {
        const archived = new Set(archivedSessionIds);
        for (const topic of this.options.topics.records()) {
            if (topic.archived || !archived.has(topic.sessionId))
                continue;
            this.archive(topic.sessionId);
        }
    }
    /** Wait until containment-queued handlers settle (tests and shutdown). */
    async idle() {
        await this.tail;
    }
    async handle(session, event) {
        if (this.stopped)
            return;
        const sessionId = session.id;
        const title = this.options.titleFor(sessionId);
        // Ensure the topic on the session's first observed event, even before turn/start.
        const topic = await this.options.topics.ensure(sessionId, title);
        // The unload may have happened while a cold topic lookup was in flight.
        if (this.stopped)
            return;
        const threadId = topic?.threadId ?? undefined;
        if (event.type === 'turn/start') {
            const turn = readTurn(event);
            if (turn !== undefined)
                this.openTurns.set(sessionId, turn);
            if (threadId !== undefined) {
                this.options.topics.rename(sessionId, 'working');
                this.options.outbox.startTyping(threadId, sessionId);
            }
            return;
        }
        if (event.type === 'step/start') {
            if (threadId !== undefined)
                this.options.outbox.startTyping(threadId, sessionId);
            return;
        }
        const message = assistantTextMessageOf(event);
        if (message !== undefined) {
            await this.forwardAssistantText(sessionId, threadId, message);
            return;
        }
        const end = turnEndOf(event);
        if (end === undefined)
            return;
        this.openTurns.delete(sessionId);
        this.options.outbox.stopTyping(threadId, sessionId);
        this.options.topics.rename(sessionId, 'idle');
        const streamed = this.streamed.get(sessionId);
        this.streamed.delete(sessionId);
        if (threadId === undefined)
            return;
        // Resolve the topic when the queued message actually sends: a quiet edit may
        // have replaced the thread while this message waited in the queue.
        const resolveThread = () => this.options.topics.currentThreadId(sessionId) ?? threadId;
        if (end.kind === 'completed') {
            const text = assistantTextOfTurn(session.snapshotEvents(), end.turn) ??
                '(the turn completed without assistant text)';
            // The turn's last assistant text already reached its topic as its own message.
            if (streamed?.turn === end.turn && streamed.lastText === text)
                return;
            await this.options.outbox.sendResolved(resolveThread, text, {
                maxChars: this.options.maxTextChars,
            });
            return;
        }
        if (end.kind !== 'error')
            return;
        // A paired `agent/error` and turn-end error produce exactly one message.
        if (this.notifiedErrorTurns.get(sessionId) === end.turn)
            return;
        this.notifiedErrorTurns.set(sessionId, end.turn);
        const reason = end.errorText === undefined ? '' : `: ${end.errorText}`;
        await this.options.outbox.sendResolved(resolveThread, `❌ Session error (${sessionName(sessionId, title)})${reason}`, { maxChars: this.options.maxTextChars });
    }
    /** Forward one assistant text message, at most once per message identity. */
    async forwardAssistantText(sessionId, threadId, message) {
        if (threadId === undefined)
            return;
        const current = this.streamed.get(sessionId);
        const streamed = current !== undefined && current.turn === message.turn
            ? current
            : { turn: message.turn, forwarded: new Set() };
        this.streamed.set(sessionId, streamed);
        if (streamed.forwarded.has(message.messageId))
            return;
        streamed.forwarded.add(message.messageId);
        await this.options.outbox.sendResolved(() => this.options.topics.currentThreadId(sessionId) ?? threadId, message.text, { maxChars: this.options.maxTextChars });
        streamed.lastText = message.text;
    }
}
function readTurn(event) {
    if (!isRecord(event.data) || typeof event.data.turn !== 'number')
        return undefined;
    return event.data.turn;
}
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Name a session in an error notice by its title or short id. */
function sessionName(sessionId, title) {
    const trimmed = title?.trim();
    return trimmed === undefined || trimmed === '' ? `Session ${sessionId.slice(0, 8)}` : trimmed;
}
