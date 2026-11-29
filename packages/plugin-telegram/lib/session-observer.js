import { assistantTextOfTurn, errorMessageOf, isRootSession, turnEndOf, } from './surfaces.js';
/** Observes root sessions only; subagent and fork children stay silent. */
export class SessionObserver {
    options;
    openTurns = new Map();
    notifiedErrorTurns = new Map();
    tail = Promise.resolve();
    constructor(options) {
        this.options = options;
    }
    /** The last turn still open for one session, if any. */
    openTurn(sessionId) {
        return this.openTurns.get(sessionId);
    }
    /** Observe one session event; handlers stay ordered and errors stay contained. */
    observe(session, event) {
        if (!isRootSession(session))
            return;
        this.tail = this.tail
            .then(() => this.handle(session, event))
            .catch((error) => {
            this.options.warn?.(`session event handling failed: ${errorMessageOf(error)}`);
        });
    }
    /** Observe an `agent/error` outside the turn-end path. */
    observeAgentError(agent, turn, error) {
        if (!isRootSession(agent.session))
            return;
        this.tail = this.tail
            .then(async () => {
            if (this.notifiedErrorTurns.get(agent.session.id) === turn)
                return;
            this.notifiedErrorTurns.set(agent.session.id, turn);
            const topic = await this.options.topics.ensure(agent.session.id, this.options.titleFor(agent.session.id));
            if (topic?.threadId === undefined || topic.threadId === null)
                return;
            await this.options.outbox.send(topic.threadId, `❌ Session error: ${errorMessageOf(error)}`, { maxChars: this.options.maxTextChars });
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
        const sessionId = session.id;
        const title = this.options.titleFor(sessionId);
        if (event.type === 'turn/start') {
            const turn = readTurn(event);
            if (turn !== undefined)
                this.openTurns.set(sessionId, turn);
            const topic = await this.options.topics.ensure(sessionId, title);
            if (topic?.threadId !== undefined && topic.threadId !== null) {
                this.options.topics.rename(sessionId, 'working');
                this.options.outbox.typing(topic.threadId);
            }
            return;
        }
        if (event.type === 'step/start') {
            const topic = this.options.topics.record(sessionId);
            if (topic?.threadId !== undefined && topic.threadId !== null) {
                this.options.outbox.typing(topic.threadId);
            }
            return;
        }
        const end = turnEndOf(event);
        if (end === undefined)
            return;
        this.openTurns.delete(sessionId);
        const topic = await this.options.topics.ensure(sessionId, title);
        this.options.topics.rename(sessionId, 'idle');
        if (topic?.threadId === undefined || topic.threadId === null)
            return;
        if (end.kind === 'completed') {
            const text = assistantTextOfTurn(session.snapshotEvents(), end.turn) ??
                '(the turn completed without assistant text)';
            await this.options.outbox.send(topic.threadId, text, { maxChars: this.options.maxTextChars });
            return;
        }
        if (end.kind !== 'error')
            return;
        // A paired `agent/error` and turn-end error produce exactly one message.
        if (this.notifiedErrorTurns.get(sessionId) === end.turn)
            return;
        this.notifiedErrorTurns.set(sessionId, end.turn);
        const reason = end.errorText === undefined ? '' : `: ${end.errorText}`;
        await this.options.outbox.send(topic.threadId, `❌ Session error${reason}`, {
            maxChars: this.options.maxTextChars,
        });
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
