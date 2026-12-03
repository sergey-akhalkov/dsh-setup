/**
 * Root-session observation: topic lifecycle, completion and error
 * notifications, turn tracking for /stop, and archive reconciliation input.
 */
import { formatTelegramHtml, stripTelegramHtml } from './format.js';
import { PartialSendError } from './outbox.js';
import { assistantTextMessageOf, assistantTextMessageOfTurn, BRIDGE_REQUEST_ID_PREFIX, errorMessageOf, isRootSession, openTurnsOf, ownerPromptMessageOf, turnEndOf, } from './surfaces.js';
import { TelegramError } from './telegram-client.js';
import { displayTitle } from './title.js';
/** Observes root sessions only; subagent and fork children stay silent. */
export class SessionObserver {
    options;
    openTurns = new Map();
    /** Turns that started and have not ended, per session (overlap-safe). */
    startedTurns = new Map();
    /** Per-turn error decisions so interleaved pairs share one notice. */
    errorDecisions = new Map();
    // shortcut: handled identities live for one live turn; a mid-turn reload can
    // repeat the final text at turn end, upgrade to a durable cursor if that matters.
    streamed = new Map();
    /** Highest turn whose end was handled per session; stale events never reopen it. */
    closedTurns = new Map();
    /** Turns whose end arrived before their queued handler ran. */
    endedAtArrival = new Set();
    /** One ordered chain per session: a stalled session never blocks another. */
    queues = new Map();
    /** The latest completion retained while the session's topic is not active. */
    pendingCompletions = new Map();
    /** Sessions whose retained queue is currently draining. */
    flushing = new Set();
    /** Sessions whose activation arrived during a drain; replayed after it settles. */
    drainRequested = new Set();
    stopped = false;
    constructor(options) {
        this.options = options;
    }
    /** Invalidate pending observer work on unload; no side effect may start after. */
    stop() {
        this.stopped = true;
        this.pendingCompletions.clear();
        this.drainRequested.clear();
    }
    /** The last turn still open for one session, if any. */
    openTurn(sessionId) {
        return this.openTurns.get(sessionId);
    }
    /** Observe one session event; handlers stay ordered per session and errors stay contained. */
    observe(session, event) {
        if (this.stopped || !isRootSession(session))
            return;
        // The durable watermark is the single source of truth: a re-observed or
        // already-claimed prompt never echoes again, even after an observer reload.
        const ownerPrompt = ownerPromptMessageOf(event, BRIDGE_REQUEST_ID_PREFIX);
        if (ownerPrompt !== undefined) {
            const watermark = this.options.state.ownerEchoWatermark(session.id);
            if (watermark !== undefined && ownerPrompt.seq <= watermark)
                return;
        }
        const message = assistantTextMessageOf(event);
        if (message !== undefined) {
            if (this.isStaleTurn(session.id, message.turn))
                return;
            // Arrival-time gate: refusing before the per-session queue keeps a message
            // observed while delivery was closed from sending after the gate reopens.
            if (this.refuseSuspended(session.id, message))
                return;
        }
        const end = turnEndOf(event);
        if (end !== undefined && this.isStaleTurn(session.id, end.turn))
            return;
        // A turn end stops typing at arrival, even while a text delivery still holds
        // this session's queue; the queued typing job rechecks the active turn.
        if (end !== undefined)
            this.recordTurnEndAtArrival(session.id, end.turn);
        // Delivery state at turn-end or echo arrival decides whether it may send.
        const suspensionAtArrival = this.options.suspension?.();
        const deliveryOpenAtArrival = this.options.outbox.deliveryEnabled;
        const closedAtArrival = end !== undefined && !deliveryOpenAtArrival;
        this.enqueue(session.id, () => this.handle(session, event, closedAtArrival, suspensionAtArrival, ownerPrompt, deliveryOpenAtArrival), `session event handling failed for ${session.id}`);
    }
    /** Observe an `agent/error` outside the turn-end path. */
    observeAgentError(agent, turn, error) {
        if (this.stopped || !isRootSession(agent.session))
            return;
        const sessionId = agent.session.id;
        // A late agent error for a closed turn must not add a notice after a newer turn.
        if (this.isStaleTurn(sessionId, turn))
            return;
        if (this.errorDecision(sessionId, turn) !== undefined)
            return;
        const suspensionAtArrival = this.options.suspension?.();
        // Arrival eligibility: a suspended error notice is refused once and never retained.
        if (!this.options.outbox.deliveryEnabled) {
            this.refuseErrorNotice(sessionId, turn);
            return;
        }
        this.enqueue(sessionId, async () => {
            if (this.stopped)
                return;
            if (this.isStaleTurn(sessionId, turn))
                return;
            if (this.errorDecision(sessionId, turn) !== undefined)
                return;
            const suspensionChanged = suspensionAtArrival !== undefined && this.options.suspension?.() !== suspensionAtArrival;
            if (!this.options.outbox.deliveryEnabled || suspensionChanged) {
                this.refuseErrorNotice(sessionId, turn);
                return;
            }
            // A reloaded observer has no local turn map; history supplies the marker.
            this.recoverOutstandingTurns(agent.session);
            const title = this.options.titleFor(sessionId);
            this.options.topics.syncTitle(sessionId, title, this.openTurns.get(sessionId) !== undefined ? 'working' : 'idle');
            if (this.options.topics.isArchived(sessionId)) {
                this.decideError(sessionId, turn, 'refused');
                return;
            }
            const text = `❌ Session error (${sessionName(title, sessionId)}): ${errorMessageOf(error)}`;
            const retain = () => {
                this.decideError(sessionId, turn, 'retained');
                // A retained error notice keeps the single-message trim contract.
                this.retainCompletion(sessionId, turn, text, title, false, true);
            };
            if (this.options.topics.currentThreadId(sessionId) === undefined) {
                retain();
                return;
            }
            let sent;
            try {
                sent = await this.options.outbox.sendResolved(() => this.options.topics.currentThreadId(sessionId), text, { maxChars: this.options.maxTextChars, single: true });
            }
            catch (failure) {
                if (failure instanceof TelegramError && failure.code === 'suspended') {
                    this.refuseErrorNotice(sessionId, turn);
                    return;
                }
                // Any other dispatch failure is terminal; the enqueue warning reports it
                // and the paired turn-end error must not replay the notice.
                this.decideError(sessionId, turn, 'refused');
                throw failure;
            }
            // Only Telegram acceptance counts as sent: an inactive mapping at dispatch
            // is recoverable, so the notice waits for its activation instead of vanishing.
            if (sent > 0) {
                this.decideError(sessionId, turn, 'sent');
                return;
            }
            if (this.options.topics.isArchived(sessionId)) {
                this.decideError(sessionId, turn, 'refused');
                return;
            }
            retain();
        }, `agent error handling failed for ${sessionId}`);
    }
    /** Claim and warn one refused agent-error notice, once per turn. */
    refuseErrorNotice(sessionId, turn) {
        if (!this.decideError(sessionId, turn, 'refused'))
            return;
        this.options.warn?.(`error notice refused for ${sessionId}: delivery is suspended`);
    }
    /**
     * Record an ended turn on arrival, update the open-turn marker, and stop its
     * typing refresher without waiting for the session queue. The queued handler
     * still owns the completion and clears this marker.
     */
    recordTurnEndAtArrival(sessionId, turn) {
        // Record the end even when no handler has created the local turn map yet; a
        // short turn observed in one batch must not start typing before its end runs.
        this.endedAtArrival.add(this.streamedKey(sessionId, turn));
        if (this.startedTurns.get(sessionId) === undefined)
            return;
        const remaining = this.highestOpenStarted(sessionId);
        if (remaining === undefined) {
            this.openTurns.delete(sessionId);
            this.options.outbox.stopTypingSession(sessionId);
            return;
        }
        this.openTurns.set(sessionId, remaining);
    }
    /** Whether a turn already reported its end before its handler ran. */
    endedBeforeHandler(sessionId, turn) {
        return this.endedAtArrival.has(this.streamedKey(sessionId, turn));
    }
    /** The highest started turn that has not reported its end yet. */
    highestOpenStarted(sessionId) {
        const started = this.startedTurns.get(sessionId);
        if (started === undefined)
            return undefined;
        let highest;
        for (const turn of started) {
            if (this.endedAtArrival.has(this.streamedKey(sessionId, turn)))
                continue;
            if (highest === undefined || turn > highest)
                highest = turn;
        }
        return highest;
    }
    /** Archive one topic quietly; called by the workspace notification and startup reconcile. */
    archive(sessionId) {
        this.pendingCompletions.delete(sessionId);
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
    /**
     * Drain the completions retained while the session's topic was not active, in
     * turn order and exactly once. A suspended or still-missing topic keeps the
     * remaining queue for the next activation or delivery resume.
     */
    flushCompletion(sessionId, threadId) {
        if (this.stopped)
            return;
        // An activation received while a drain is settling is replayed after it ends.
        if (this.flushing.has(sessionId)) {
            this.drainRequested.add(sessionId);
            return;
        }
        const queue = this.pendingCompletions.get(sessionId);
        if (queue === undefined || queue.length === 0) {
            // A topic activated after a suspended turn start with no retained text still
            // gets the working typing marker for that still-open turn.
            if (this.options.outbox.deliveryEnabled && this.openTurns.get(sessionId) !== undefined) {
                const current = this.options.topics.currentThreadId(sessionId);
                if (current !== undefined)
                    this.options.outbox.startTyping(current, sessionId);
            }
            return;
        }
        if (!this.options.outbox.deliveryEnabled)
            return;
        const target = threadId ?? this.options.topics.currentThreadId(sessionId);
        if (target === undefined) {
            // Suspension can retain a completion before its topic record exists, so a
            // recorded-retry pass never sees it; drive the normal creation path here.
            if (this.options.topics.record(sessionId) === undefined) {
                void this.options.topics
                    .ensure(sessionId, this.options.titleFor(sessionId))
                    .then((topic) => {
                    const created = topic?.threadId;
                    if (created !== undefined && created !== null)
                        this.flushCompletion(sessionId, created);
                })
                    .catch((error) => {
                    this.options.warn?.(`topic activation failed: ${errorMessageOf(error)}`);
                });
            }
            return;
        }
        this.flushing.add(sessionId);
        // A running newer turn keeps its working marker and typing on activation.
        const marker = this.openTurns.get(sessionId) !== undefined ? 'working' : 'idle';
        this.options.topics.rename(sessionId, marker);
        if (marker === 'working')
            this.options.outbox.startTyping(target, sessionId);
        void (async () => {
            while (queue.length > 0 && !this.stopped) {
                if (this.options.topics.isArchived(sessionId))
                    return;
                if (!this.options.outbox.deliveryEnabled)
                    return;
                const attempted = queue[0];
                if (attempted === undefined)
                    return;
                // A completion with no visible text is a formatting artifact, not a
                // message: consume it so it cannot block the following turns.
                const visible = attempted.format
                    ? stripTelegramHtml(formatTelegramHtml(attempted.text))
                    : attempted.text;
                if (visible.trim() === '') {
                    this.removeRetained(queue, attempted);
                    continue;
                }
                let sent;
                try {
                    sent = await this.options.outbox.sendResolved(() => this.options.topics.currentThreadId(sessionId), attempted.text, {
                        maxChars: this.options.maxTextChars,
                        ...(attempted.format ? { format: 'html' } : {}),
                        ...(attempted.single ? { single: true } : {}),
                    });
                }
                catch (error) {
                    if (error instanceof PartialSendError) {
                        // An accepted prefix is terminal: the outbox already warned with its
                        // accepted count, and the undelivered suffix is never retained or replayed.
                        this.removeRetained(queue, attempted);
                        continue;
                    }
                    // A suspension or a confirmed missing-thread shutdown keeps the head; the
                    // next activation drain retries it instead of dropping the turn.
                    if (error instanceof TelegramError &&
                        (error.code === 'suspended' || error.code === 'thread-not-found')) {
                        return;
                    }
                    // An unknown outcome is never retried automatically to avoid a duplicate.
                    this.options.warn?.(`completion delivery failed: ${errorMessageOf(error)}`);
                    this.removeRetained(queue, attempted);
                    continue;
                }
                if (sent === 0) {
                    // An inactive but recoverable mapping keeps the head for the next drain.
                    if (this.options.topics.isArchived(sessionId)) {
                        this.removeRetained(queue, attempted);
                        continue;
                    }
                    return;
                }
                // An accepted prefix is delivered; the remainder is never replayed.
                this.removeRetained(queue, attempted);
            }
        })().finally(() => {
            this.flushing.delete(sessionId);
            const remaining = this.pendingCompletions.get(sessionId);
            if (remaining !== undefined && remaining.length === 0) {
                this.pendingCompletions.delete(sessionId);
            }
            // A cancelled or suspended pass keeps its head for this pending activation.
            if (this.drainRequested.delete(sessionId))
                this.flushCompletion(sessionId);
        });
    }
    /** Remove the exact attempted entry, keeping a same-turn replacement queued. */
    removeRetained(queue, attempted) {
        const index = queue.indexOf(attempted);
        if (index >= 0)
            queue.splice(index, 1);
    }
    /** Retry every retained completion, e.g. after delivery resumes. */
    flushCompletions() {
        for (const sessionId of [...this.pendingCompletions.keys()]) {
            this.flushCompletion(sessionId);
        }
    }
    /** Wait until every per-session queue settles (tests and shutdown). */
    async idle() {
        await Promise.all([...this.queues.values()]);
    }
    /** Append one handler to its session's ordered chain and forget the chain when idle. */
    enqueue(sessionId, run, failure) {
        const next = (this.queues.get(sessionId) ?? Promise.resolve())
            .then(run)
            .catch((error) => {
            this.options.warn?.(`${failure}: ${errorMessageOf(error)}`);
        });
        this.queues.set(sessionId, next);
        void next.finally(() => {
            if (this.queues.get(sessionId) === next)
                this.queues.delete(sessionId);
        });
    }
    async handle(session, event, closedAtArrival = false, suspensionAtArrival, ownerPrompt, deliveryOpenAtArrival = true) {
        if (this.stopped)
            return;
        const sessionId = session.id;
        // Echo eligibility was captured at arrival; a refusal here is final and is
        // never queued, retained, or replayed after delivery resumes.
        if (ownerPrompt !== undefined) {
            await this.forwardOwnerEcho(sessionId, ownerPrompt, deliveryOpenAtArrival);
            return;
        }
        const title = this.options.titleFor(sessionId);
        // After a reload the local turn map is empty; restore every outstanding turn
        // from history before a turn end can advance the closed-turn watermark.
        this.recoverOutstandingTurns(session);
        const suspensionChanged = suspensionAtArrival !== undefined && this.options.suspension?.() !== suspensionAtArrival;
        const eventTurn = readTurn(event);
        if (eventTurn !== undefined && this.isStaleTurn(sessionId, eventTurn)) {
            this.endedAtArrival.delete(this.streamedKey(sessionId, eventTurn));
            return;
        }
        const end = turnEndOf(event);
        if (end === undefined) {
            const message = assistantTextMessageOf(event);
            // A gate closed at arrival, or one that toggled before this handler ran,
            // refuses the message before its lazy topic creation and send.
            if (message !== undefined && (!this.options.outbox.deliveryEnabled || suspensionChanged)) {
                // The title on a refused event is still adopted for the next eligible one.
                this.options.topics.syncTitle(sessionId, title, 'working');
                this.recordRefusal(sessionId, this.streamedTurn(sessionId, message.turn), message.messageId, 'delivery is suspended');
                return;
            }
            // A title or step event only updates an existing topic; the start of a root
            // turn creates it so an actively working session is visible immediately.
            const started = this.startedTurnsFor(sessionId);
            const openTurn = this.openTurns.get(sessionId);
            const marker = event.type === 'turn/start' ||
                event.type === 'step/start' ||
                message !== undefined ||
                openTurn !== undefined
                ? 'working'
                : 'idle';
            this.options.topics.syncTitle(sessionId, title, marker);
            let threadId = this.options.topics.currentThreadId(sessionId);
            if (event.type === 'turn/start') {
                const turn = readTurn(event);
                const endedEarly = turn !== undefined && this.endedBeforeHandler(sessionId, turn);
                if (turn !== undefined) {
                    started.add(turn);
                    if (!endedEarly)
                        this.openTurns.set(sessionId, this.highestStarted(sessionId) ?? turn);
                }
                if (threadId === undefined && this.options.outbox.deliveryEnabled) {
                    await this.options.topics.ensure(sessionId, title);
                    if (this.stopped)
                        return;
                    // Re-read the live mapping: an archive during creation must not get typing.
                    threadId = this.options.topics.currentThreadId(sessionId);
                }
                if (threadId !== undefined && !endedEarly) {
                    this.options.topics.rename(sessionId, 'working');
                    this.options.outbox.startTyping(threadId, sessionId);
                }
                return;
            }
            if (event.type === 'step/start' && threadId !== undefined) {
                // A step queued behind a turn end must not restart typing for a dead turn.
                const stepTurn = readTurn(event);
                if (stepTurn !== undefined &&
                    (this.endedAtArrival.has(this.streamedKey(sessionId, stepTurn)) ||
                        this.startedTurnsFor(sessionId).has(stepTurn) === false)) {
                    return;
                }
                this.options.outbox.startTyping(threadId, sessionId);
                return;
            }
            if (message !== undefined)
                await this.forwardAssistantText(sessionId, message);
            return;
        }
        // A repeated end for a stale turn never re-runs the completion or cleanup.
        if (this.isStaleTurn(sessionId, end.turn)) {
            this.streamed.delete(this.streamedKey(sessionId, end.turn));
            return;
        }
        // Remove only this turn; a newer (or older outstanding) turn keeps its state.
        const started = this.startedTurnsFor(sessionId);
        started.delete(end.turn);
        this.endedAtArrival.delete(this.streamedKey(sessionId, end.turn));
        const remaining = this.highestStarted(sessionId);
        if (remaining === undefined)
            this.openTurns.delete(sessionId);
        else
            this.openTurns.set(sessionId, remaining);
        // An older end still syncs an observed title, with the newer turn's marker.
        this.options.topics.syncTitle(sessionId, title, remaining === undefined ? 'idle' : 'working');
        if (remaining === undefined) {
            this.options.outbox.stopTyping(this.threadFor(sessionId), sessionId);
            this.options.topics.rename(sessionId, 'idle');
        }
        const streamed = this.streamed.get(this.streamedKey(sessionId, end.turn));
        this.streamed.delete(this.streamedKey(sessionId, end.turn));
        // Close the turn before any send so a duplicate end cannot run it twice.
        const closed = this.closedTurns.get(sessionId) ?? -1;
        this.closedTurns.set(sessionId, Math.max(closed, end.turn));
        // Retire this turn's claim only at its own close; an older overlapping turn
        // keeps its decision until its paired end arrives.
        try {
            // Only the turn-end arrival gate refuses the completion: a generation toggle
            // with no refused identity still leaves the outbox gate to decide at dispatch.
            const suspendedAtEnd = closedAtArrival;
            if (end.kind === 'completed') {
                const final = assistantTextMessageOfTurn(session.snapshotEvents(), end.turn);
                const text = final?.text ?? '(the turn completed without assistant text)';
                // A message this turn already delivered, refused, or left uncertain is
                // never repeated by the completion.
                if (final !== undefined &&
                    streamed?.turn === end.turn &&
                    handled(streamed, final.messageId)) {
                    return;
                }
                if (suspendedAtEnd) {
                    this.options.warn?.(`completion refused for ${sessionId}: delivery is suspended`);
                    return;
                }
                await this.sendCompletion(sessionId, end.turn, text, title, true);
                return;
            }
            if (end.kind !== 'error')
                return;
            // A paired `agent/error` and turn-end error produce exactly one message.
            if (this.errorDecision(sessionId, end.turn) !== undefined)
                return;
            if (suspendedAtEnd) {
                this.refuseErrorNotice(sessionId, end.turn);
                return;
            }
            const reason = end.errorText === undefined ? '' : `: ${end.errorText}`;
            const text = `❌ Session error (${sessionName(title, sessionId)})${reason}`;
            if (!this.options.outbox.deliveryEnabled ||
                this.options.topics.currentThreadId(sessionId) === undefined) {
                this.decideError(sessionId, end.turn, 'retained');
            }
            else {
                this.decideError(sessionId, end.turn, 'sent');
            }
            await this.sendCompletion(sessionId, end.turn, text, title, false, true);
        }
        finally {
            this.retireErrorDecision(sessionId, end.turn);
        }
    }
    /**
     * Claim and forward one direct owner prompt as one quoted message. The claim
     * is durable before any send and covers refused outcomes too; a refused echo
     * is warned about once and never queued, retained, or replayed.
     */
    async forwardOwnerEcho(sessionId, prompt, deliveryOpenAtArrival) {
        try {
            if (!this.options.state.claimOwnerEcho(sessionId, prompt.seq))
                return;
        }
        catch (error) {
            this.options.warn?.(`owner echo refused for ${sessionId}: the watermark could not be written: ${errorMessageOf(error)}`);
            return;
        }
        const refuse = (reason) => {
            this.options.warn?.(`owner echo refused for ${sessionId}: ${reason}`);
        };
        // Arrival-time eligibility decides: a gate that reopened in the meantime
        // must not send a prompt observed while delivery was closed.
        if (!deliveryOpenAtArrival)
            return refuse('delivery was suspended when the prompt arrived');
        if (!this.options.outbox.deliveryEnabled)
            return refuse('delivery is suspended');
        if (this.options.topics.isArchived(sessionId))
            return refuse('the topic is archived');
        const arrivalEpoch = this.options.suspension?.();
        try {
            if (this.options.topics.currentThreadId(sessionId) === undefined) {
                await this.options.topics.ensure(sessionId);
                if (this.stopped)
                    return;
                // Creation can outlive an archive or a delivery close: never send then.
                if (this.options.topics.isArchived(sessionId))
                    return refuse('the topic is archived');
                if (!this.options.outbox.deliveryEnabled)
                    return refuse('delivery is suspended');
                if (arrivalEpoch !== undefined && this.options.suspension?.() !== arrivalEpoch) {
                    return refuse('delivery was suspended during topic creation');
                }
                if (this.options.topics.currentThreadId(sessionId) === undefined) {
                    return refuse('the topic is inactive or failed');
                }
            }
            // The live resolver checks the mapping again at dispatch; a quote is one
            // message, trimmed to the configured cap with a closed blockquote.
            const sent = await this.options.outbox.sendResolved(() => this.options.topics.currentThreadId(sessionId), prompt.text, { maxChars: this.options.maxTextChars, format: 'quote', single: true });
            if (sent === 0)
                refuse('the topic is inactive or failed');
        }
        catch (error) {
            refuse(errorMessageOf(error));
        }
    }
    /** Send to the live thread now, or retain one completion until the topic activates. */
    async sendCompletion(sessionId, turn, text, title, format = false, single = false) {
        if (this.options.topics.isArchived(sessionId))
            return;
        // A later suspension defers an arrival-eligible completion; an inactive or
        // failed mapping is retained too and may recover before the next drain.
        if (!this.options.outbox.deliveryEnabled ||
            this.options.topics.currentThreadId(sessionId) === undefined) {
            this.retainCompletion(sessionId, turn, text, title, format, single);
            return;
        }
        try {
            const sent = await this.options.outbox.sendResolved(() => this.options.topics.currentThreadId(sessionId), text, {
                maxChars: this.options.maxTextChars,
                ...(format ? { format: 'html' } : {}),
                ...(single ? { single: true } : {}),
            });
            if (sent > 0)
                return;
        }
        catch (error) {
            // An accepted prefix is terminal: the outbox already warned with its
            // accepted count, and the undelivered suffix is never retained or replayed.
            if (error instanceof PartialSendError)
                return;
            // A suspension, or a missing thread whose repair closed delivery, defers
            // the text; an archived mapping and an unknown outcome are never retried.
            if (!(error instanceof TelegramError) ||
                (error.code !== 'suspended' && error.code !== 'thread-not-found')) {
                throw error;
            }
        }
        // A cancelled dispatch or a deferred send keeps the completion for the next
        // activation or delivery resume.
        if (this.stopped || this.options.topics.isArchived(sessionId))
            return;
        this.retainCompletion(sessionId, turn, text, title, format, single);
    }
    /** Forward one assistant text message, at most once per message identity. */
    async forwardAssistantText(sessionId, message) {
        // A known-archived session must not consume a group slot for a send the
        // resolver would immediately cancel; an archive after enqueue still cancels.
        if (this.options.topics.isArchived(sessionId))
            return;
        const streamed = this.streamedTurn(sessionId, message.turn);
        if (handled(streamed, message.messageId))
            return;
        if (!this.options.outbox.deliveryEnabled) {
            this.recordRefusal(sessionId, streamed, message.messageId, 'delivery is suspended');
            return;
        }
        try {
            // A close/reopen during topic creation still suspends this stream: capture
            // the arrival epoch before the creation await and compare after it.
            const arrivalEpoch = this.options.suspension?.();
            if (this.options.topics.currentThreadId(sessionId) === undefined) {
                // The first message is the first content: create the topic right before
                // this send. A creation that cannot link now stays queued, so a retry
                // that activates the topic before the FIFO slot still delivers the text.
                await this.options.topics.ensure(sessionId);
                if (this.stopped)
                    return;
                // Creation can outlive an archive or a delivery close: never send then.
                if (this.options.topics.isArchived(sessionId))
                    return;
                if (!this.options.outbox.deliveryEnabled) {
                    this.recordRefusal(sessionId, streamed, message.messageId, 'delivery is suspended');
                    return;
                }
                if (arrivalEpoch !== undefined && this.options.suspension?.() !== arrivalEpoch) {
                    this.recordRefusal(sessionId, streamed, message.messageId, 'delivery was suspended during topic creation');
                    return;
                }
            }
            // The creation awaited: the same identity may have been refused meanwhile.
            if (handled(streamed, message.messageId))
                return;
            // Queue through the live resolver so a topic that activates before the FIFO
            // slot is not lost; an undefined resolution cancels instead of misrouting.
            const sent = await this.options.outbox.sendResolved(() => this.options.topics.currentThreadId(sessionId), message.text, { maxChars: this.options.maxTextChars, format: 'html' });
            // An accepted prefix is delivered; a later completion must not resend it.
            if (sent > 0)
                streamed.delivered.add(message.messageId);
        }
        catch (error) {
            if (error instanceof PartialSendError) {
                // A part refused while delivery is closed is never replayed after resume.
                if (error.code === 'suspended' || error.code === 'forbidden') {
                    this.recordRefusal(sessionId, streamed, message.messageId, errorMessageOf(error));
                    return;
                }
                // The accepted prefix is terminal; the outbox warned with its accepted
                // count and the undelivered suffix is never retained or replayed.
                streamed.delivered.add(message.messageId);
                return;
            }
            // The gate can close after arrival but before this queued send dispatches.
            if (error instanceof TelegramError &&
                (error.code === 'suspended' || error.code === 'forbidden')) {
                this.recordRefusal(sessionId, streamed, message.messageId, errorMessageOf(error));
                return;
            }
            // A timeout or ambiguous 5xx may hide an accepted send; never resend blindly.
            if (error instanceof TelegramError && (error.code === 'network' || error.code === 'server')) {
                streamed.uncertain.add(message.messageId);
                this.options.warn?.(`assistant message outcome uncertain for ${sessionId}: ${errorMessageOf(error)}`);
                return;
            }
            throw error;
        }
    }
    /** Record a message observed while delivery is closed; true when it was refused. */
    refuseSuspended(sessionId, message) {
        if (this.options.outbox.deliveryEnabled)
            return false;
        // A title first visible on this refused event is still adopted for the retry.
        this.options.topics.syncTitle(sessionId, this.options.titleFor(sessionId), 'working');
        this.recordRefusal(sessionId, this.streamedTurn(sessionId, message.turn), message.messageId, 'delivery is suspended');
        return true;
    }
    /** Record one refused identity for a turn, warning once per identity. */
    recordRefusal(sessionId, streamed, messageId, reason) {
        if (handled(streamed, messageId))
            return;
        streamed.refused.add(messageId);
        this.options.warn?.(`assistant message refused for ${sessionId}: ${reason}`);
    }
    /** The keyed handled-message state for one turn; another turn keeps its own. */
    streamedTurn(sessionId, turn) {
        const key = this.streamedKey(sessionId, turn);
        const current = this.streamed.get(key);
        if (current !== undefined)
            return current;
        const next = {
            turn,
            delivered: new Set(),
            refused: new Set(),
            uncertain: new Set(),
        };
        this.streamed.set(key, next);
        return next;
    }
    streamedKey(sessionId, turn) {
        return `${sessionId}\u0000${String(turn)}`;
    }
    /** Seed the open-turn state from history once per observer lifetime (a reload). */
    recoverOutstandingTurns(session) {
        if (this.startedTurns.has(session.id))
            return;
        const started = this.startedTurnsFor(session.id);
        for (const turn of openTurnsOf(session.snapshotEvents()))
            started.add(turn);
        const highest = this.highestStarted(session.id);
        if (highest !== undefined)
            this.openTurns.set(session.id, highest);
    }
    /** The started-turn set for one session. */
    startedTurnsFor(sessionId) {
        const current = this.startedTurns.get(sessionId);
        if (current !== undefined)
            return current;
        const next = new Set();
        this.startedTurns.set(sessionId, next);
        return next;
    }
    /** The highest still-open turn for one session. */
    highestStarted(sessionId) {
        const started = this.startedTurns.get(sessionId);
        if (started === undefined || started.size === 0)
            return undefined;
        let highest;
        for (const turn of started) {
            if (highest === undefined || turn > highest)
                highest = turn;
        }
        return highest;
    }
    /** A turn is stale when it never started (or already ended) below the watermark. */
    isStaleTurn(sessionId, turn) {
        if (this.startedTurns.get(sessionId)?.has(turn) === true)
            return false;
        const closed = this.closedTurns.get(sessionId);
        return closed !== undefined && turn <= closed;
    }
    errorDecision(sessionId, turn) {
        return this.errorDecisions.get(sessionId)?.get(turn);
    }
    /** Claim one turn's error decision; false when it was already decided. */
    decideError(sessionId, turn, decision) {
        let decisions = this.errorDecisions.get(sessionId);
        if (decisions === undefined) {
            decisions = new Map();
            this.errorDecisions.set(sessionId, decisions);
        }
        if (decisions.has(turn))
            return false;
        decisions.set(turn, decision);
        return true;
    }
    /** Retire one turn's claim at its own close; older outstanding turns keep theirs. */
    retireErrorDecision(sessionId, turn) {
        const decisions = this.errorDecisions.get(sessionId);
        if (decisions === undefined)
            return;
        decisions.delete(turn);
        if (decisions.size === 0)
            this.errorDecisions.delete(sessionId);
    }
    /**
     * Keep the latest completion per turn and trigger the creation whose success
     * flushes it, so a mapping left `creating` by a reload or a failed retry still
     * delivers. The queue drains in turn order once the topic is active.
     */
    retainCompletion(sessionId, turn, text, title, format = false, single = false) {
        if (this.options.topics.isArchived(sessionId))
            return;
        const queue = this.pendingCompletions.get(sessionId) ?? [];
        const existing = queue.findIndex((entry) => entry.turn === turn);
        const entry = { turn, text, format, single };
        if (existing >= 0)
            queue[existing] = entry;
        else
            queue.push(entry);
        queue.sort((left, right) => left.turn - right.turn);
        this.pendingCompletions.set(sessionId, queue);
        void this.options.topics
            .ensure(sessionId, title)
            .then((topic) => {
            if (topic?.threadId !== undefined && topic.threadId !== null) {
                this.flushCompletion(sessionId, topic.threadId);
            }
        })
            .catch((error) => {
            this.options.warn?.(`topic activation failed: ${errorMessageOf(error)}`);
        });
    }
    /** The live thread of one session; an archived mapping accepts no text. */
    threadFor(sessionId) {
        const record = this.options.topics.record(sessionId);
        if (record === undefined || record.archived)
            return undefined;
        return record.threadId ?? undefined;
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
/** Whether one message identity has no safe automatic resend left. */
function handled(streamed, messageId) {
    return (streamed.delivered.has(messageId) ||
        streamed.refused.has(messageId) ||
        streamed.uncertain.has(messageId));
}
/** Name a session in an error notice by its title or short id. */
function sessionName(title, sessionId) {
    return displayTitle(title, sessionId);
}
