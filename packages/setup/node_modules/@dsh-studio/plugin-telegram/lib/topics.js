import { OUTCOME } from './outcome.js';
import { displayTitle, isFallbackTitle } from './title.js';
/** A permanent topic-creation failure for an otherwise eligible session. */
export class TopicCreationFailedError extends Error {
    name = 'TopicCreationFailedError';
}
/** The session has no Telegram destination by policy (child or archived). */
export class TopicExcludedError extends Error {
    name = 'TopicExcludedError';
}
/** Telegram's topic-name limit. */
export const TOPIC_NAME_LIMIT = 128;
const STATE_ICONS = {
    working: '⏳',
    idle: '💤',
    archived: '📦',
};
/** One formatter owns every topic name: room for the state icon, then the title. */
export function topicName(title, state, sessionId) {
    const icon = STATE_ICONS[state];
    // A legacy stored title (old Session fragment) renders as Untitled everywhere.
    const characters = [...displayTitle(title, sessionId)];
    const room = TOPIC_NAME_LIMIT - [...icon].length - 1;
    return `${icon} ${characters.slice(0, room).join('')}`;
}
/** The topic manager. */
export class TopicManager {
    options;
    now;
    creating = new Map();
    /** Title updates not yet confirmed by Telegram, so a gated edit retries. */
    pendingTitles = new Map();
    /** A title edit already queued for this session; verification must not duplicate it. */
    inflightTitles = new Set();
    constructor(options) {
        this.options = options;
        this.now = options.now ?? Date.now;
    }
    /** The stored mapping for one session. */
    record(sessionId) {
        return this.options.state.state.topics[sessionId];
    }
    /** Every stored mapping. */
    records() {
        return Object.values(this.options.state.state.topics);
    }
    /** Whether the session is known archived, from its record or the workspace registry. */
    isArchived(sessionId) {
        return (this.record(sessionId)?.archived === true || this.options.isArchived?.(sessionId) === true);
    }
    /** Read or create the topic for one session; an archived or failed one is not recreated. */
    async ensure(sessionId, title, 
    /** The marker for a freshly created topic (a cold selected idle session). */
    state = 'working') {
        if (this.options.isRoot?.(sessionId) === false)
            return undefined;
        // An evicted mapping must not recreate a topic for a workspace-archived session.
        if (this.isArchived(sessionId))
            return undefined;
        const existing = this.record(sessionId);
        if (existing !== undefined) {
            if (existing.status === 'active' && !existing.archived)
                return existing;
            if (existing.archived)
                return undefined;
            if (existing.status === 'creating') {
                const pending = this.creating.get(sessionId);
                if (pending !== undefined)
                    return await pending;
                if (existing.retryConsumed) {
                    await this.markFailed(sessionId, 'topic creation retry crashed');
                }
                return undefined;
            }
            return undefined;
        }
        // Never create while the audience gate is closed.
        if (this.options.canAct?.() === false)
            return undefined;
        const chatId = this.options.chatId();
        if (chatId === undefined)
            return undefined;
        const resolvedTitle = this.resolveTitle(sessionId, title);
        this.rememberCreating(sessionId, resolvedTitle, state);
        return await this.startCreating(sessionId, chatId, false);
    }
    /**
     * Create the topic of one `/new` session. The operation identity is persisted
     * before the call and its automatic creation retry is suppressed: an unknown
     * outcome marks the mapping owner-recovery-only instead of retrying, and a
     * definite failure keeps the predecessor's one generic notice.
     */
    async ensureNew(sessionId) {
        if (this.options.isRoot?.(sessionId) === false)
            return 'failed';
        if (this.isArchived(sessionId))
            return 'failed';
        const existing = this.record(sessionId);
        if (existing !== undefined) {
            if (existing.status === 'active' && existing.threadId !== null)
                return 'active';
            if (existing.archived)
                return 'failed';
            if (existing.status === 'creating') {
                // The request may have reached Telegram before the previous host exited.
                this.failDedicated(sessionId, 'dedicated topic creation outcome unknown');
                return 'unknown';
            }
            return existing.lastAttempt === 'unknown' ? 'unknown' : 'failed';
        }
        if (this.options.canAct?.() === false)
            return 'retry';
        const chatId = this.options.chatId();
        if (chatId === undefined)
            return 'retry';
        this.rememberCreating(sessionId, this.resolveTitle(sessionId), 'working', true);
        await this.startCreating(sessionId, chatId, false);
        const current = this.record(sessionId);
        // A blocked attempt (gate, 403, 429) discards its record so a later pass may
        // try again: nothing reached Telegram, so this is not a second topic.
        if (current === undefined)
            return 'retry';
        if (current.status === 'active' && current.threadId !== null)
            return 'active';
        if (current.lastAttempt === 'unknown' || current.status === 'creating')
            return 'unknown';
        return 'failed';
    }
    /** Run the one recorded automatic retry at startup or after connectivity recovers. */
    async runRecordedRetries() {
        if (this.options.canAct?.() === false)
            return;
        const chatId = this.options.chatId();
        if (chatId === undefined)
            return;
        for (const topic of this.records()) {
            if (topic.status !== 'creating' || topic.archived)
                continue;
            if (this.isArchived(topic.sessionId))
                continue;
            // The recorded retry must obey the same root-session policy as a new topic.
            if (this.options.isRoot?.(topic.sessionId) === false) {
                this.retireIneligible(topic.sessionId);
                continue;
            }
            // A `/new` topic is exempt from the automatic retry: its operation decides.
            if (topic.newOperation === true) {
                this.failDedicated(topic.sessionId, 'dedicated topic creation outcome unknown');
                continue;
            }
            // A creation already in flight must not consume the recorded retry.
            if (this.creating.has(topic.sessionId))
                continue;
            // A gated run neither creates nor consumes the retry.
            if (this.options.canAct?.() === false || this.options.chatId() !== chatId)
                return;
            if (topic.retryConsumed && topic.unknownObserved !== true) {
                await this.markFailed(topic.sessionId, 'topic creation retry outcome unknown');
                continue;
            }
            try {
                await this.startCreating(topic.sessionId, chatId, true);
            }
            catch (error) {
                // A create that failed to persist keeps the record for a later pass.
                this.options.warn?.(`topic retry failed: ${messageOf(error)}`);
            }
        }
    }
    /** Retire a pending creation that policy (child session) forbids. */
    retireIneligible(sessionId) {
        try {
            this.options.state.save((state) => {
                const record = state.topics[sessionId];
                if (record === undefined)
                    return;
                record.status = 'failed';
                record.lastError = 'the session is not a root session';
                record.retryConsumed = true;
                record.updatedAt = this.now();
            });
        }
        catch {
            // A failed write keeps the record pending for the next pass.
        }
    }
    /**
     * An explicit owner retry from the panel. It is allowed only for a currently
     * failed, unarchived mapping; a pending or recovered mapping is returned as is
     * so a live thread id is never overwritten.
     */
    async explicitRetry(sessionId) {
        if (this.options.canAct?.() === false)
            return undefined;
        if (this.options.isRoot?.(sessionId) === false)
            return undefined;
        if (this.isArchived(sessionId))
            return undefined;
        const chatId = this.options.chatId();
        if (chatId === undefined)
            return undefined;
        const topic = this.record(sessionId);
        if (topic === undefined)
            return undefined;
        // Only a currently failed, unarchived mapping may restart creation.
        if (topic.archived || topic.status !== 'failed')
            return topic;
        this.options.state.save((state) => {
            const existing = state.topics[sessionId];
            if (existing === undefined)
                return;
            existing.status = 'creating';
            existing.lastError = undefined;
            existing.updatedAt = this.now();
        });
        return await this.startCreating(sessionId, chatId, true);
    }
    /**
     * Adopt a later host title on an existing active topic. A real host title may
     * replace a stored fallback or an earlier real title; a missing/fallback title
     * never overwrites a stored one. The stored title is updated only after Telegram
     * accepts the edit, so a gated or failed edit retries on the next eligible event.
     */
    syncTitle(sessionId, title, state) {
        if (this.isArchived(sessionId))
            return;
        const pending = this.pendingTitles.get(sessionId);
        if (isFallbackTitle(title, sessionId)) {
            // An adopted title still retries when the next event carries no fresh title,
            // with that event's marker so a stale working state cannot be restored.
            if (pending !== undefined) {
                pending.state = state;
                this.queueTitleEdit(sessionId, pending.title, state);
            }
            return;
        }
        const next = displayTitle(title, sessionId);
        const topic = this.record(sessionId);
        if (topic === undefined || topic.archived || topic.threadId === null)
            return;
        if (topic.status !== 'active')
            return;
        if (pending === undefined && topic.title === next)
            return;
        if (pending !== undefined && pending.title === next && pending.state === state) {
            // A retry of the same pending edit after a gated skip.
            this.queueTitleEdit(sessionId, next, state);
            return;
        }
        this.pendingTitles.set(sessionId, { title: next, state });
        this.queueTitleEdit(sessionId, next, state);
    }
    /** Queue one quiet title edit and persist the title only when Telegram accepts it. */
    queueTitleEdit(sessionId, title, state) {
        const threadId = this.record(sessionId)?.threadId;
        if (threadId === null || threadId === undefined)
            return;
        this.inflightTitles.add(sessionId);
        this.options.outbox.editTopicName(threadId, topicName(title, state, sessionId), {
            onSuccess: () => {
                this.inflightTitles.delete(sessionId);
                const record = this.record(sessionId);
                const pending = this.pendingTitles.get(sessionId);
                if (record === undefined) {
                    // No mapping remains to confirm this title.
                    if (pending?.title === title && pending.state === state) {
                        this.pendingTitles.delete(sessionId);
                    }
                    return;
                }
                if (record.threadId !== threadId) {
                    // The acknowledgement belongs to a replaced thread; the title is still
                    // pending for the active replacement and the stored title stays its own.
                    if (pending?.title === title && pending.state === state) {
                        this.queueTitleEdit(sessionId, pending.title, pending.state);
                    }
                    return;
                }
                // An accepted title is stored for this mapping even while a newer one is
                // pending; a stale marker never clears a newer title or marker decision.
                this.options.state.save((current) => {
                    const target = current.topics[sessionId];
                    if (target === undefined || target.archived)
                        return;
                    target.title = title;
                    target.updatedAt = this.now();
                });
                if (pending?.title === title && pending.state === state) {
                    this.pendingTitles.delete(sessionId);
                }
                else if (pending !== undefined) {
                    // Keep the newer decision in flight; a working ack must not restore it.
                    this.queueTitleEdit(sessionId, pending.title, pending.state);
                }
            },
            onFailure: () => this.inflightTitles.delete(sessionId),
            shouldRun: () => !this.isArchived(sessionId),
        });
    }
    /** Rename an active topic with the state icon on a quiet edit. */
    rename(sessionId, state) {
        if (this.options.canAct?.() === false) {
            // A marker decided while delivery is closed must survive until verification.
            const topic = this.record(sessionId);
            if (topic !== undefined &&
                topic.status === 'active' &&
                !topic.archived &&
                topic.threadId !== null) {
                const pending = this.pendingTitles.get(sessionId);
                this.pendingTitles.set(sessionId, { title: pending?.title ?? topic.title, state });
            }
            return;
        }
        if (this.isArchived(sessionId))
            return;
        const topic = this.record(sessionId);
        if (topic === undefined || topic.archived || topic.threadId === null)
            return;
        // An adopted title not yet confirmed still owns the next quiet rename, and
        // its confirmation callback must survive the outbox's name coalescing.
        const pending = this.pendingTitles.get(sessionId);
        if (pending !== undefined) {
            pending.state = state;
            this.queueTitleEdit(sessionId, pending.title, state);
            return;
        }
        this.options.outbox.editTopicName(topic.threadId, topicName(topic.title, state, sessionId), {
            shouldRun: () => !this.isArchived(sessionId),
        });
    }
    /** Mark one session archived: persist the marker even while delivery is gated. */
    archive(sessionId) {
        this.pendingTitles.delete(sessionId);
        this.inflightTitles.delete(sessionId);
        const topic = this.options.state.archiveTopic(sessionId);
        if (topic === undefined)
            return undefined;
        this.options.outbox.stopTypingSession(sessionId);
        if (topic.threadId !== null && this.options.canAct?.() !== false) {
            this.renameArchived(sessionId, topic.threadId, topic.title);
        }
        return topic;
    }
    /** Apply markers deferred while delivery was closed. */
    retryPendingTitles() {
        if (this.options.canAct?.() === false)
            return;
        for (const [sessionId, pending] of [...this.pendingTitles]) {
            if (this.inflightTitles.has(sessionId))
                continue;
            const topic = this.record(sessionId);
            if (topic === undefined || topic.archived) {
                this.pendingTitles.delete(sessionId);
                continue;
            }
            if (topic.status === 'creating' || topic.threadId === null) {
                // The marker waits for the replacement/creation to activate.
                try {
                    this.options.state.save((state) => {
                        const record = state.topics[sessionId];
                        if (record === undefined)
                            return;
                        record.desiredState = pending.state;
                        record.updatedAt = this.now();
                    });
                }
                catch {
                    // Retried after the next verification.
                }
                continue;
            }
            this.queueTitleEdit(sessionId, pending.title, pending.state);
        }
    }
    /** Retry every archive rename that has not reached Telegram yet. */
    retryPendingArchiveRenames() {
        if (this.options.canAct?.() === false)
            return;
        for (const topic of this.records()) {
            if (!topic.archived || topic.threadId === null)
                continue;
            if (topic.archiveRenamePending !== true)
                continue;
            this.renameArchived(topic.sessionId, topic.threadId, topic.title);
        }
        // A rename whose mapping the archived cap retired still retries from its
        // separate record.
        for (const [sessionId, rename] of Object.entries(this.options.state.state.archiveRenames)) {
            this.renameArchived(sessionId, rename.threadId, rename.title);
        }
    }
    /** The thread id for a notification send, resolved at dispatch: an active mapping only. */
    currentThreadId(sessionId) {
        if (this.isArchived(sessionId))
            return undefined;
        const topic = this.record(sessionId);
        if (topic === undefined || topic.status !== 'active')
            return undefined;
        return topic.threadId ?? undefined;
    }
    renameArchived(sessionId, threadId, title) {
        this.options.outbox.editTopicName(threadId, topicName(title, 'archived', sessionId), {
            onSuccess: () => {
                this.options.state.save((state) => {
                    const record = state.topics[sessionId];
                    if (record !== undefined) {
                        delete record.archiveRenamePending;
                        record.updatedAt = this.now();
                    }
                    delete state.archiveRenames[sessionId];
                });
            },
        });
    }
    /** Refresh the raw session title used by later names. */
    setTitle(sessionId, title) {
        const topic = this.record(sessionId);
        if (topic === undefined || topic.archived)
            return;
        topic.title = title;
        this.options.state.save();
    }
    /**
     * Replace a thread Telegram reports as missing, at most once per mapping.
     * A second missing thread marks the topic failed instead of looping.
     */
    async replaceMissingThread(sessionId) {
        if (this.options.canAct?.() === false)
            return undefined;
        if (this.options.isRoot?.(sessionId) === false)
            return undefined;
        if (this.isArchived(sessionId))
            return undefined;
        const topic = this.record(sessionId);
        if (topic === undefined || topic.archived)
            return undefined;
        if (topic.replacements >= 1) {
            await this.markFailed(sessionId, 'replacement thread is missing too');
            return undefined;
        }
        const chatId = this.options.chatId();
        if (chatId === undefined)
            return undefined;
        this.options.state.save((state) => {
            const record = state.topics[sessionId];
            if (record === undefined)
                return;
            // The consumption is durable before the request leaves; a crash cannot
            // silently issue a third physical topic.
            record.replacements += 1;
            record.status = 'creating';
            record.threadId = null;
            record.retryConsumed = false;
            record.unknownObserved = false;
            record.lastAttempt = undefined;
            record.updatedAt = this.now();
        });
        const replacement = await this.startCreating(sessionId, chatId, false, true);
        const current = this.record(sessionId);
        if (current?.status === 'creating' && current.lastAttempt === 'unknown') {
            // A replacement whose response was lost must not issue a third topic; the
            // explicit panel retry owns the next attempt.
            await this.markFailed(sessionId, 'replacement creation outcome unknown; retry from /sessions');
            return undefined;
        }
        if (replacement?.threadId !== null && replacement?.threadId !== undefined) {
            // A running turn keeps showing typing on the new thread.
            this.options.outbox.retargetTyping(sessionId, replacement.threadId);
        }
        return replacement;
    }
    async startCreating(sessionId, chatId, 
    /** Whether this attempt is the mapping's one recorded automatic retry. */
    recordedRetry, repair = false) {
        const pending = this.creating.get(sessionId);
        if (pending !== undefined)
            return await pending;
        const promise = this.create(sessionId, chatId, recordedRetry, repair);
        this.creating.set(sessionId, promise);
        try {
            return await promise;
        }
        finally {
            if (this.creating.get(sessionId) === promise)
                this.creating.delete(sessionId);
        }
    }
    async create(sessionId, chatId, recordedRetry, repair) {
        const record = this.record(sessionId);
        if (record === undefined)
            return undefined;
        // A `/new` topic is exempt from the recorded one-retry rule: an unknown
        // outcome is owner recovery, and a blocked attempt never reached Telegram.
        const dedicated = record.newOperation === true;
        // The binding generation captures a bind, rebind, gate, or owner transition.
        const generation = this.options.state.deliveryEpoch();
        let updated;
        try {
            // Topic creation spends the same group budget as every other send; an
            // ordinary creation waits its FIFO turn, a repair reserves in place.
            if (repair)
                await this.options.outbox.reserveRepairSlot();
            else
                await this.options.outbox.reserveSlot();
            // Re-check the live gate, archive registry, binding, and generation after
            // the slot wait, immediately before the API call.
            if (this.isArchived(sessionId) ||
                this.options.canAct?.() === false ||
                this.options.chatId() !== chatId ||
                this.options.state.deliveryEpoch() !== generation) {
                // Nothing reached Telegram: the one recorded retry stays available.
                if (dedicated)
                    this.discardDedicated(sessionId);
                else if (recordedRetry)
                    this.restoreRetryAllowance(sessionId);
                return undefined;
            }
            const desiredState = this.record(sessionId)?.desiredState ?? 'working';
            // The unissued retry is consumed only immediately before the request.
            if (recordedRetry) {
                this.options.state.save((targetState) => {
                    const target = targetState.topics[sessionId];
                    if (target === undefined)
                        return;
                    target.retryConsumed = true;
                    target.updatedAt = this.now();
                });
            }
            const created = await this.options.client.createForumTopic(chatId, topicName(record.title, desiredState, sessionId));
            this.options.state.save((targetState) => {
                const target = targetState.topics[sessionId];
                if (target === undefined)
                    return;
                target.threadId = created.message_thread_id;
                target.status = 'active';
                target.lastError = undefined;
                target.lastAttempt = undefined;
                target.unknownObserved = false;
                // A record archived while its creation was in flight still needs the marker.
                if (target.archived)
                    target.archiveRenamePending = true;
                target.updatedAt = this.now();
                updated = target;
            });
        }
        catch (error) {
            const code = error.code;
            if (code === 'suspended') {
                // A closed gate during the slot wait is retryable, never an outage.
                if (dedicated)
                    this.discardDedicated(sessionId);
                else if (recordedRetry)
                    this.restoreRetryAllowance(sessionId);
                return undefined;
            }
            if (code === 'forbidden') {
                this.options.onForbidden?.();
                this.options.warn?.(`topic creation forbidden for session ${sessionId.slice(0, 8)}`);
                if (dedicated)
                    this.discardDedicated(sessionId);
                return undefined;
            }
            if (code === 'rate-limited') {
                // A definite 429 is not an unknown outcome: keep the cooldown shared and
                // restore the retry allowance the attempt had consumed.
                this.options.outbox.deferGroup(error.retryAfterMs ?? 1000);
                this.recordAttempt(sessionId, 'rate-limited');
                if (dedicated)
                    this.discardDedicated(sessionId);
                else if (recordedRetry)
                    this.restoreRetryAllowance(sessionId);
                return undefined;
            }
            if (code === 'unknown-creation') {
                this.recordAttempt(sessionId, 'unknown');
                if (dedicated) {
                    // The operation, not the automatic retry, owns an unknown `/new` topic.
                    this.failDedicated(sessionId, 'dedicated topic creation outcome unknown');
                    return undefined;
                }
                // One genuinely lost response may be recovered once; a second unknown
                // outcome (or a retry after a crash) fails closed for panel recovery.
                const current = this.record(sessionId);
                if (current?.unknownObserved !== true) {
                    this.options.state.save((targetState) => {
                        const target = targetState.topics[sessionId];
                        if (target === undefined)
                            return;
                        target.unknownObserved = true;
                        target.retryConsumed = false;
                        target.updatedAt = this.now();
                    });
                    return undefined;
                }
                await this.markFailed(sessionId, 'creation outcome unknown again');
                return undefined;
            }
            await this.markFailed(sessionId, 'creation failed');
            return undefined;
        }
        const linked = updated;
        const threadId = linked?.threadId;
        if (linked !== undefined && threadId !== null && threadId !== undefined) {
            if (linked.archived) {
                // Dispatch the pending archive marker through the one retryable path.
                this.renameArchived(sessionId, threadId, linked.title);
            }
            else {
                // A title held for the replaced thread still needs its edit on this one.
                const pending = this.pendingTitles.get(sessionId);
                if (pending !== undefined)
                    this.queueTitleEdit(sessionId, pending.title, pending.state);
            }
            // The mapping is durable and active: a completion retained while it was not
            // active can be delivered now.
            this.options.onActive?.(sessionId, threadId);
        }
        return updated;
    }
    rememberCreating(sessionId, title, state = 'working', dedicated = false) {
        this.options.state.save((targetState) => {
            targetState.topics[sessionId] = {
                sessionId,
                threadId: null,
                title,
                status: 'creating',
                retryConsumed: false,
                replacements: 0,
                archived: false,
                messageId: null,
                desiredState: state,
                ...(dedicated ? { newOperation: true } : {}),
                createdAt: this.now(),
                updatedAt: this.now(),
            };
        });
    }
    /** Mark a `/new` mapping owner-recovery-only without the generic failure notice. */
    failDedicated(sessionId, reason) {
        try {
            this.options.state.save((state) => {
                const record = state.topics[sessionId];
                if (record === undefined)
                    return;
                record.status = 'failed';
                record.lastAttempt = 'unknown';
                record.lastError = reason;
                record.updatedAt = this.now();
            });
            this.options.warn?.(`session ${sessionId.slice(0, 8)}: ${reason}; owner recovery required`);
        }
        catch {
            // The record stays `creating`; a later replay resolves it as owner recovery.
        }
    }
    /**
     * Drop a `/new` mapping whose creation call never left this host (closed gate,
     * 403, or 429). A failed write keeps the record, which a replay treats as an
     * unknown outcome instead of silently creating a second topic.
     */
    discardDedicated(sessionId) {
        try {
            this.options.state.save((state) => {
                delete state.topics[sessionId];
            });
        }
        catch {
            // Conservative: the restored `creating` record becomes owner recovery.
        }
    }
    /** Persist the last definite creation outcome (never the unknown budget itself). */
    recordAttempt(sessionId, attempt) {
        try {
            this.options.state.save((state) => {
                const record = state.topics[sessionId];
                if (record === undefined)
                    return;
                record.lastAttempt = attempt;
                record.updatedAt = this.now();
            });
        }
        catch {
            // The next pass re-reads the durable record.
        }
    }
    /** Give a blocked attempt's one-shot retry back; a failed write keeps it consumed. */
    restoreRetryAllowance(sessionId) {
        try {
            this.options.state.save((state) => {
                const record = state.topics[sessionId];
                if (record === undefined || record.status !== 'creating')
                    return;
                record.retryConsumed = false;
                record.updatedAt = this.now();
            });
        }
        catch {
            // The record stays `creating`; the next recorded attempt resolves it.
        }
    }
    async markFailed(sessionId, reason) {
        this.options.state.save((state) => {
            const record = state.topics[sessionId];
            if (record === undefined)
                return;
            record.status = 'failed';
            record.lastError = reason;
            record.updatedAt = this.now();
        });
        this.options.warn?.(`session ${sessionId.slice(0, 8)}: ${reason}`);
        const label = displayTitle(this.record(sessionId)?.title, sessionId);
        // Fire-and-forget: a missing thread can be detected inside an outbox job,
        // and awaiting a notice here would deadlock that same queue.
        void this.options.outbox
            .send(undefined, `${OUTCOME.topicFailed} Topic creation for “${label}” failed: ${reason}. Retry it from /sessions.`, {
            maxChars: this.options.maxChars ?? 3500,
            replyMarkup: [
                [
                    {
                        text: 'Retry topic',
                        callback_data: `retry:${sessionId}`,
                    },
                ],
            ],
        })
            .catch(() => undefined);
    }
    resolveTitle(sessionId, title) {
        return displayTitle(title ?? this.options.titleFor(sessionId), sessionId);
    }
}
function messageOf(error) {
    return error instanceof Error ? error.message : 'unknown error';
}
