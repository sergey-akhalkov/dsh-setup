/**
 * The bridge orchestrator: identity, binding and audience gate, archive
 * reconciliation, durable page staging and drain, command/callback execution,
 * topic lifecycle, membership monitoring, and the polling lifecycle.
 */
import { isValidPromptText } from './journal.js';
import { OUTCOME } from './outcome.js';
import { PollLoop, UPDATE_RETENTION_MS } from './poll.js';
import { QuestionAnswerDeferredError } from './questions.js';
import { classifyCallback, classifyMessage, parseCallbackCallRef, renderPanel } from './router.js';
import { entryKey, isPromptBearing, UPDATE_CURSOR_RESET_MS, } from './state.js';
import { isRootSession, openTurnOf, requestInEvents } from './surfaces.js';
import { TelegramError, UPDATE_PAGE_LIMIT, } from './telegram-client.js';
import { displayTitle } from './title.js';
/** One bridge instance owns one bot and one private group. */
export class Bridge {
    options;
    stats = { foreignSenders: 0, foreignChats: 0, ignored: 0 };
    now;
    sleep;
    poll;
    botId;
    botUsername;
    started = false;
    stopped = false;
    mode = 'inactive';
    draining = false;
    drainAgain = false;
    lastSuspensionNotice;
    /** Offset of the previous stalled full page, to detect repeated re-reads. */
    stalledFullPageOffset;
    /** Invalidates audience checks that started before a restrictive event. */
    audienceEpoch = 0;
    audienceRetryStarted = false;
    /** Orders concurrent audience results; a newer result wins. */
    audienceCheckSeq = 0;
    audienceAppliedSeq = 0;
    audienceRetryAfterAt = 0;
    prepassRunning = false;
    reportSending = false;
    noticeSeq = 0;
    /** One shared reconciliation pass; complete only after its writes and report. */
    archiveReconcile;
    archiveReconciled = false;
    /** One serialized pending-notice dispatch. */
    noticeFlush;
    /** Binding-mismatch prompts deferred for durable reconciliation this drain. */
    deferredThisDrain = new Set();
    /** Actions already handled in this drain; a blocked prefix must not loop them. */
    processedThisDrain = new Set();
    constructor(options) {
        this.options = options;
        this.now = options.now ?? Date.now;
        this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    }
    /** `active` once bound and verified, `binding-only` while waiting to bind. */
    get stateMode() {
        return this.mode;
    }
    /** Content-free counters, safe to log or assert in tests. */
    get counters() {
        return { ...this.stats };
    }
    /** Report a 403 from an outbound call: group rights were lost. */
    onForbidden() {
        this.invalidateAudienceChecks();
        void this.suspend(OUTCOME.lostGroupRights);
    }
    /** Confirm identity, reconcile archives, gate delivery, and start polling. */
    async start() {
        if (this.started)
            return;
        this.started = true;
        let botId;
        for (let attempt = 1;; attempt += 1) {
            try {
                const me = await this.options.client.getMe();
                if (this.stopped)
                    return;
                botId = me.id;
                this.botUsername = me.username;
                break;
            }
            catch (error) {
                if (this.stopped)
                    return;
                // Invalid credentials stay terminal; a transient identity failure retries.
                if (error instanceof TelegramError && error.code === 'unauthorized') {
                    this.options.logger.warn(`telegram bridge: bot identity rejected; no polling (${messageOf(error)})`);
                    return;
                }
                // A rate-limited identity check honors Telegram's own retry deadline.
                const wait = error instanceof TelegramError && error.code === 'rate-limited'
                    ? (error.retryAfterMs ?? 1000)
                    : Math.min(60_000, 5000 * 2 ** Math.max(0, attempt - 1));
                this.options.logger.warn(`telegram bridge: bot identity check failed (attempt ${String(attempt)}); retrying (${messageOf(error)})`);
                await this.sleep(wait);
                if (this.stopped)
                    return;
            }
        }
        if (botId === undefined || this.stopped)
            return;
        this.botId = botId;
        // Capture the stored binding before confirmIdentity can fill a missing bot
        // or owner id; the migration must compare only what was actually stored.
        const storedBinding = this.options.state.bindingSnapshot();
        try {
            // A legacy or foreign binding settles and retires here, before the bot or
            // owner reset below can erase its journal evidence. Per-entry admission
            // keeps a genuinely flushed prompt reported as delivered, not skipped.
            await this.options.state.migrateBinding(storedBinding, {
                botId,
                ownerId: this.options.config.ownerId,
                chatId: this.options.config.chatId,
                instanceId: this.options.config.instanceId,
            }, async (entry) => {
                const admission = await this.verifyDurableAdmission(entry);
                // A prompt with no readable receipt stays staged for `/start` to verify.
                if (admission === 'unverified')
                    return undefined;
                return admission === 'delivered' ? 'delivered' : 'skipped';
            });
        }
        catch (error) {
            this.options.logger.warn(`telegram bridge: instance migration failed; no polling (${messageOf(error)})`);
            return;
        }
        try {
            const identity = this.options.state.confirmIdentity(botId, this.options.config.ownerId);
            if (identity.reset) {
                this.options.logger.info(`telegram bridge: ${identity.reason ?? 'identity changed'}; routing reset`);
            }
        }
        catch (error) {
            this.options.logger.warn(`telegram bridge: identity state write failed; no polling (${messageOf(error)})`);
            return;
        }
        if (this.stopped)
            return;
        this.options.questions.reconcileExpiry();
        const bound = this.options.state.state.boundChatId;
        if (bound === this.options.config.chatId &&
            this.options.state.state.instanceId === this.options.config.instanceId) {
            this.outboxGroup(bound);
            this.mode = 'active';
            // Apply restored restrictions with delivery closed before the fresh check.
            await this.applyMembershipPrepass();
            const verified = await this.verifyAudience();
            if (this.stopped)
                return;
            if (verified) {
                if (this.stopped)
                    return;
                this.options.topics.retryPendingArchiveRenames();
                this.options.topics.retryPendingTitles();
                await this.options.topics.runRecordedRetries();
                if (this.stopped)
                    return;
                await this.drain();
            }
        }
        else {
            this.mode = 'binding-only';
            if (bound !== undefined)
                this.outboxGroup(bound);
            this.options.state.setAudience(false, this.bindingSuspensionReason(bound));
        }
        if (this.stopped)
            return;
        if (this.options.startPolling !== false)
            this.startPolling();
    }
    /** Cancel the in-flight poll on unload. */
    stop() {
        this.stopped = true;
        this.mode = 'stopped';
        this.audienceEpoch += 1;
        this.poll?.stop();
        this.poll = undefined;
        this.options.observer.stop();
        this.options.outbox.stopAllTyping();
        // Retire live answerers while the store can still record their outcome; a
        // later GUI settlement must not meet a revoked store with a removed waiter.
        this.options.questions.stop();
        this.options.approvals.stop();
        // Close the retiring instance's outbound gate; a reload may already own the
        // new group while this instance still has queued sends or retries.
        this.options.outbox.dispose();
        this.options.journal.stop();
        // A retiring instance must not overwrite a completed rebind with late writes.
        this.options.state.revoke();
    }
    /**
     * Stage every update of one fetched page durably, apply any restrictive
     * membership change immediately, then drain in Telegram order.
     */
    async handleUpdates(updates) {
        if (this.stopped || updates.length === 0)
            return;
        const now = this.now();
        const firstUpdateId = updates[0]?.update_id;
        const previousUpdateAt = this.options.state.state.lastUpdateAt;
        // Telegram may abandon its update-id sequence after a long quiet period. A
        // page that steps backwards after that window opens a new stream; the old
        // stream's staged actions stay durable and are replayed by the drain.
        // Telegram may deliver an update up to its retention window late, so the
        // local quiet span can undercount the server's. Use the delay-adjusted edge;
        // a reused or higher id is not proof against a reset either.
        const reset = firstUpdateId !== undefined &&
            this.options.state.state.offset > 0 &&
            previousUpdateAt !== undefined &&
            now - previousUpdateAt > UPDATE_CURSOR_RESET_MS - UPDATE_RETENTION_MS;
        if (reset && firstUpdateId !== undefined) {
            this.options.state.startStream(firstUpdateId, now);
            this.options.state.closeGate('update cursor reset after a quiet week');
        }
        const offsetBefore = this.options.state.state.offset;
        const stream = this.options.state.state.stream;
        const entries = [];
        for (const update of updates)
            entries.push(this.stage(update, stream));
        // Close the in-memory gate immediately upon recognizing a restriction; a
        // failed staging write must not leave delivery open.
        this.closeGateForRestrictivePage(entries);
        this.options.state.stage(entries);
        this.options.state.save((state) => {
            state.lastUpdateAt = now;
        });
        await this.applyMembershipPrepass();
        // Verify only after the page and its restrictions are durable.
        if (reset)
            await this.verifyAudience(false);
        await this.drain();
        if (this.stopped)
            return;
        // A full page that makes no committed progress is re-read forever; membership
        // changes behind it are unseen, so repeated re-reads become a monitoring gap.
        const stalled = updates.length >= UPDATE_PAGE_LIMIT && this.options.state.state.offset === offsetBefore;
        if (!stalled) {
            this.stalledFullPageOffset = undefined;
            return;
        }
        if (this.stalledFullPageOffset !== offsetBefore) {
            this.stalledFullPageOffset = offsetBefore;
            return;
        }
        this.stalledFullPageOffset = undefined;
        this.options.logger.warn('telegram bridge: a full page is stalled; membership monitoring is rechecked quietly');
        await this.refreshStalledMonitoring();
    }
    /** Drain staged actions in update-id order; a retryable prompt stops the drain. */
    async drain() {
        if (this.draining) {
            this.drainAgain = true;
            return;
        }
        this.draining = true;
        this.deferredThisDrain.clear();
        this.processedThisDrain.clear();
        try {
            do {
                this.drainAgain = false;
                await this.drainOnce();
            } while (this.drainAgain && !this.stopped);
        }
        finally {
            this.draining = false;
        }
    }
    async drainOnce() {
        for (;;) {
            if (this.stopped)
                return;
            const state = this.options.state.state;
            // A deferred action stays durable but independent later calls still run;
            // the committed cursor only advances across a settled prefix.
            const first = state.inbox.find((entry) => !this.deferredThisDrain.has(entryKey(entry.stream, entry.updateId)) &&
                !this.processedThisDrain.has(entryKey(entry.stream, entry.updateId)));
            if (first === undefined)
                return;
            this.processedThisDrain.add(entryKey(first.stream, first.updateId));
            if (first.stream === state.stream && first.updateId < state.offset) {
                // A restored current-stream action below the committed cursor already ran.
                this.options.state.save((current) => {
                    current.inbox = current.inbox.filter((entry) => entry.stream !== current.stream || entry.updateId >= current.offset);
                });
                continue;
            }
            if (first.status === 'settled') {
                this.options.state.advance();
                continue;
            }
            if (first.kind === 'prompt') {
                if (!(await this.admitPrompt(first)))
                    return;
                continue;
            }
            // `/new` owns its create/topic/admission/confirmation phases and settles
            // skipped or delivered itself; the execute path always means delivered.
            if (first.kind === 'command' && first.command === 'new') {
                if (!(await this.runStagedNew(first)))
                    return;
                continue;
            }
            if (this.bindingOnlyBlocks(first)) {
                await this.acknowledgeCallback(first);
                this.options.state.settle(first, 'skipped', 'binding changed');
                this.options.state.advance();
                continue;
            }
            if (first.kind !== 'ignore' && this.stagedEntryArchived(first)) {
                await this.acknowledgeCallback(first);
                this.options.state.settle(first, 'skipped', 'session archived');
                this.options.state.advance();
                continue;
            }
            try {
                await this.execute(first);
                const present = this.options.state.state.inbox.some((entry) => entry.stream === first.stream && entry.updateId === first.updateId);
                if (present) {
                    this.options.state.settle(first, 'delivered');
                    this.options.state.advance();
                }
                else if (first.stream === state.stream &&
                    this.options.state.state.offset <= first.updateId) {
                    // A rebind cleared the inbox; still acknowledge the action's own offset.
                    this.options.state.save((state) => {
                        state.offset = Math.max(state.offset, first.offset);
                        state.uncommittedOffset = Math.max(state.uncommittedOffset, first.offset);
                    });
                }
            }
            catch (error) {
                if (error instanceof QuestionAnswerDeferredError) {
                    // Keep the timely reply staged, but do not stall unrelated actions.
                    this.deferredThisDrain.add(entryKey(first.stream, first.updateId));
                    this.options.logger.warn(`staged action deferred: ${messageOf(error)}`);
                    continue;
                }
                this.options.logger.warn(`staged action deferred: ${messageOf(error)}`);
                return;
            }
        }
    }
    /** Try one staged prompt; `false` stops the drain without settling anything. */
    async admitPrompt(entry) {
        if (this.isArchived(entry.sessionId)) {
            return await this.settleArchivedPrompt(entry);
        }
        if (!this.options.state.isDeliveryEnabled()) {
            const bound = this.options.state.state.boundChatId;
            // A retired or replaced binding resolves its prompts from durable evidence;
            // a settled receipt is never admitted again, and `/start` behind a
            // still-unreadable one must not be blocked.
            if (this.mode === 'binding-only' ||
                (bound !== undefined && bound !== this.options.config.chatId)) {
                const admission = await this.verifyDurableAdmission(entry);
                if (admission === 'unverified') {
                    this.deferPrompt(entry);
                    return true;
                }
                if (admission === 'delivered') {
                    this.options.state.settle(entry, 'delivered');
                }
                else {
                    this.options.state.settle(entry, 'skipped', 'delivery suspended');
                }
                this.options.state.advance();
                return true;
            }
            // Verification pending or unavailable: keep the prompt retryable.
            this.options.state.advance();
            return false;
        }
        const result = await this.options.journal.admit(entry);
        if (result.kind === 'archived') {
            // The archive landed during the admission lookup: resolve the durable
            // request identity before retiring the entry.
            return await this.settleArchivedPrompt(entry);
        }
        if (result.kind === 'delivered') {
            this.options.state.settle(entry, 'delivered');
            this.options.state.advance();
            return true;
        }
        if (result.kind === 'terminal') {
            this.options.state.settle(entry, 'skipped', result.notice);
            await this.notice(entry.threadId, result.notice);
            this.options.state.advance();
            return true;
        }
        this.options.logger.debug(result.notice);
        this.options.state.advance();
        return false;
    }
    /** Keep one unverified prompt staged but behind later actions this drain. */
    deferPrompt(entry) {
        this.deferredThisDrain.add(entryKey(entry.stream, entry.updateId));
        this.options.state.save((state) => {
            const index = state.inbox.findIndex((item) => item.stream === entry.stream && item.updateId === entry.updateId);
            if (index < 0)
                return;
            const [deferred] = state.inbox.splice(index, 1);
            if (deferred !== undefined)
                state.inbox.push(deferred);
        });
    }
    /**
     * Retire an archived prompt from durable evidence: delivered when the request
     * was flushed, skipped when it was never admitted or the session is gone, and
     * still retryable when the evidence cannot be read.
     */
    async settleArchivedPrompt(entry) {
        const admission = await this.verifyDurableAdmission(entry);
        if (admission === 'unverified') {
            this.options.state.advance();
            return false;
        }
        if (admission === 'delivered') {
            this.options.state.settle(entry, 'delivered');
            // A recovered flush still owes the owner one visible outcome.
            await this.deliverNotice(entry.threadId, 'This prompt was already delivered before the session was archived; no duplicate was sent.');
        }
        else if (admission === 'missing') {
            this.options.state.settle(entry, 'skipped', 'session missing');
            await this.deliverNotice(entry.threadId, 'The session no longer exists; its queued prompt was skipped.');
        }
        else {
            this.options.state.settle(entry, 'skipped', 'session archived before admission');
            await this.deliverNotice(entry.threadId, 'This session was archived; its queued prompt was skipped.');
        }
        this.options.state.advance();
        return true;
    }
    /**
     * Run one staged `/new` command. It settles skipped or delivered itself (the
     * command path would always record delivered); `false` stops the drain.
     */
    async runStagedNew(entry) {
        if (this.isArchived(entry.sessionId)) {
            // A prompt-bearing command verifies its flush before the archive retires it.
            return await this.settleArchivedPrompt(entry);
        }
        if (this.bindingOnlyBlocks(entry)) {
            if (!isPromptBearing(entry)) {
                this.options.state.settle(entry, 'skipped', 'binding changed');
                this.options.state.advance();
                return true;
            }
            // Never re-admit an idea across a changed binding: settle from its receipt.
            const admission = await this.verifyDurableAdmission(entry);
            if (admission === 'unverified') {
                this.deferPrompt(entry);
                return true;
            }
            if (admission === 'delivered')
                this.options.state.settle(entry, 'delivered');
            else
                this.options.state.settle(entry, 'skipped', 'binding changed');
            this.options.state.advance();
            return true;
        }
        if (!this.options.state.isDeliveryEnabled()) {
            // The binding still matches but the audience is not verified: keep it staged.
            this.options.state.advance();
            return false;
        }
        try {
            const result = await this.executeNew(entry);
            this.options.state.settle(entry, result.outcome, result.notice);
            this.options.state.advance();
            return true;
        }
        catch (error) {
            this.options.logger.debug(`staged /new deferred: ${messageOf(error)}`);
            return false;
        }
    }
    /** The create, topic, admission, and confirmation phases of one `/new`. */
    async executeNew(entry) {
        let staged = this.readNewEntry(entry);
        if (staged === undefined)
            return { outcome: 'skipped', notice: 'the staged /new entry is gone' };
        if (staged.text === undefined || staged.text.trim() === '') {
            await this.notifyNewOnce(staged, OUTCOME.newUsage);
            return { outcome: 'skipped', notice: 'empty idea' };
        }
        if (staged.sessionId === undefined) {
            const created = await this.createNewSession(staged);
            if (created !== undefined)
                return created;
            staged = this.readNewEntry(entry);
            if (staged?.sessionId === undefined) {
                return { outcome: 'skipped', notice: 'session identity missing' };
            }
        }
        const topic = await this.createNewTopic(staged);
        if (topic !== undefined)
            return topic;
        staged = this.readNewEntry(entry);
        if (staged === undefined)
            return { outcome: 'skipped', notice: 'the staged /new entry is gone' };
        const admitted = await this.admitNewIdea(staged);
        if (admitted !== undefined)
            return admitted;
        staged = this.readNewEntry(entry);
        if (staged === undefined)
            return { outcome: 'skipped', notice: 'the staged /new entry is gone' };
        return await this.confirmNew(staged);
    }
    readNewEntry(entry) {
        return this.options.state.entry(entry.stream, entry.updateId);
    }
    /** Replace one staged entry's stored fields atomically; the writer rolls back on failure. */
    updateNewEntry(entry, update) {
        this.options.state.save((state) => {
            const index = state.inbox.findIndex((item) => item.stream === entry.stream && item.updateId === entry.updateId);
            const current = index < 0 ? undefined : state.inbox[index];
            if (current === undefined)
                return;
            state.inbox[index] = update(current);
        });
    }
    setNewArgs(entry, patch) {
        this.updateNewEntry(entry, (current) => ({
            ...current,
            args: { ...current.args, ...patch },
        }));
    }
    clearNewArg(entry, key) {
        this.updateNewEntry(entry, (current) => {
            if (current.args === undefined)
                return current;
            const args = { ...current.args };
            delete args[key];
            return { ...current, args };
        });
    }
    /**
     * Phase 1: create the session with no requested id and record the returned
     * identity before any topic or prompt. An attempted create with no recorded
     * response is terminal recovery, never a second create.
     */
    async createNewSession(entry) {
        const creation = entry.args?.creation;
        if (creation === 'attempted' || creation === 'ambiguous') {
            if (creation === 'attempted')
                this.setNewArgs(entry, { creation: 'ambiguous' });
            this.options.logger.warn('telegram bridge: /new create outcome unknown; not retried');
            await this.notifyNewOnce(entry, OUTCOME.newCreateRecovery);
            return { outcome: 'skipped', notice: 'session creation ambiguous' };
        }
        if (creation === 'failed') {
            await this.notifyNewOnce(entry, OUTCOME.newCreateFailed);
            return { outcome: 'skipped', notice: 'session creation failed' };
        }
        const controller = this.options.controller;
        const create = controller?.create;
        if (controller === undefined || create === undefined) {
            this.setNewArgs(entry, { creation: 'failed' });
            this.options.logger.info('telegram bridge: /new refused; sessionController.create is absent');
            await this.notifyNewOnce(entry, OUTCOME.newUnsupported);
            return { outcome: 'skipped', notice: 'sessionController.create unavailable' };
        }
        if (!this.options.state.isDeliveryEnabled()) {
            // Creating a session is irreversible; it waits for a verified audience.
            throw new Error('delivery is not verified');
        }
        // Persist the attempt before the request so a crash is known to be ambiguous.
        this.setNewArgs(entry, { creation: 'attempted' });
        this.options.logger.info('telegram bridge: /new session creation requested');
        let created;
        try {
            created = await create.call(controller, {});
        }
        catch (error) {
            if (isCreateOutcomeUnknown(error)) {
                this.setNewArgs(entry, { creation: 'ambiguous' });
                this.options.logger.warn(`telegram bridge: /new create outcome unknown: ${messageOf(error)}`);
                await this.notifyNewOnce(entry, OUTCOME.newCreateRecovery);
                return { outcome: 'skipped', notice: 'session creation ambiguous' };
            }
            this.setNewArgs(entry, { creation: 'failed' });
            this.options.logger.info(`telegram bridge: /new create rejected: ${messageOf(error)}`);
            await this.notifyNewOnce(entry, OUTCOME.newCreateFailed);
            return { outcome: 'skipped', notice: 'session creation failed' };
        }
        const sessionId = typeof created?.sessionId === 'string' && created.sessionId !== ''
            ? created.sessionId
            : undefined;
        if (sessionId === undefined) {
            this.setNewArgs(entry, { creation: 'ambiguous' });
            await this.notifyNewOnce(entry, OUTCOME.newCreateRecovery);
            return { outcome: 'skipped', notice: 'session creation ambiguous' };
        }
        const requestId = `telegram-new-${String(this.botId ?? 0)}-${String(entry.stream)}-${String(entry.updateId)}`;
        try {
            this.updateNewEntry(entry, (current) => ({
                ...current,
                sessionId,
                requestId,
                args: { ...current.args, creation: 'created' },
            }));
        }
        catch (error) {
            // The session may exist although its identity could not be recorded:
            // never create again, never touch a topic, never admit the idea.
            this.options.logger.warn(`telegram bridge: /new returned session id was not persisted: ${messageOf(error)}`);
            await this.notifyNewOnce(entry, OUTCOME.newCreateRecovery);
            return { outcome: 'skipped', notice: 'session creation ambiguous' };
        }
        this.options.logger.info(`telegram bridge: /new session ${sessionId.slice(0, 8)} created`);
        return undefined;
    }
    /**
     * Phase 2: create and link the topic. The operation and its answered/unknown
     * state are durable before the call; an unknown outcome is owner recovery.
     */
    async createNewTopic(entry) {
        const sessionId = entry.sessionId;
        if (sessionId === undefined)
            return { outcome: 'skipped', notice: 'session identity missing' };
        const topic = this.options.topics.record(sessionId);
        if (topic?.status === 'active' && topic.threadId !== null)
            return undefined;
        const topicState = entry.args?.topic;
        const unknown = topicState === 'unknown' ||
            topicState === 'attempted' ||
            topic?.lastAttempt === 'unknown' ||
            topic?.status === 'creating';
        if (unknown) {
            this.setNewArgs(entry, { topic: 'unknown' });
            this.options.logger.warn('telegram bridge: /new topic outcome unknown; owner recovery only');
            await this.notifyNewOnce(entry, OUTCOME.newTopicRecovery);
            return { outcome: 'skipped', notice: 'topic creation outcome unknown' };
        }
        if (topicState === 'failed' || topic?.status === 'failed') {
            // The definite failure already sent its one generic notice.
            return { outcome: 'skipped', notice: 'topic creation failed' };
        }
        this.setNewArgs(entry, { topic: 'attempted' });
        const outcome = await this.options.topics.ensureNew(sessionId);
        if (outcome === 'retry') {
            // Nothing reached Telegram: clear the marker so the operation may retry.
            this.clearNewArg(entry, 'topic');
            throw new Error('/new topic creation deferred');
        }
        if (outcome === 'unknown') {
            this.setNewArgs(entry, { topic: 'unknown' });
            this.options.logger.warn('telegram bridge: /new topic outcome unknown; owner recovery only');
            await this.notifyNewOnce(entry, OUTCOME.newTopicRecovery);
            return { outcome: 'skipped', notice: 'topic creation outcome unknown' };
        }
        if (outcome === 'failed') {
            this.setNewArgs(entry, { topic: 'failed' });
            return { outcome: 'skipped', notice: 'topic creation failed' };
        }
        return undefined;
    }
    /** Phase 3: verify durable admission before ever prompting the idea again. */
    async admitNewIdea(entry) {
        if (entry.args?.admission === 'delivered')
            return undefined;
        const admission = await this.verifyDurableAdmission(entry);
        if (admission === 'unverified') {
            // Keep the entry staged without prompting again; a later drain re-verifies.
            throw new Error('the /new idea admission receipt is unreadable');
        }
        if (admission === 'missing') {
            await this.notifyNewOnce(entry, OUTCOME.newMissing);
            return { outcome: 'skipped', notice: 'session missing' };
        }
        if (admission === 'not-admitted') {
            if (!this.options.state.isDeliveryEnabled())
                throw new Error('delivery is not verified');
            const result = await this.options.journal.admit(entry);
            if (result.kind === 'retryable')
                throw new Error(result.notice);
            if (result.kind === 'terminal') {
                await this.notifyNewOnce(entry, result.notice);
                return { outcome: 'skipped', notice: result.notice };
            }
            if (result.kind === 'archived') {
                await this.notifyNewOnce(entry, OUTCOME.sessionArchived);
                return { outcome: 'skipped', notice: 'session archived before admission' };
            }
        }
        // The true flush before the confirmation claim is the durable admitted mark.
        this.setNewArgs(entry, { admission: 'delivered' });
        return undefined;
    }
    /**
     * Phase 4: the confirmation is tracked apart from admission. The claim is
     * durable before the send; a claim without an outcome is never resent.
     */
    async confirmNew(entry) {
        const confirmation = entry.args?.confirmation;
        if (confirmation === 'sent' || confirmation === 'unknown')
            return { outcome: 'delivered' };
        if (confirmation === 'claimed') {
            this.setNewArgs(entry, { confirmation: 'unknown' });
            this.options.logger.warn('telegram bridge: /new confirmation outcome unknown; not resent');
            return { outcome: 'delivered', notice: 'confirmation unknown' };
        }
        const sessionId = entry.sessionId;
        if (sessionId === undefined)
            return { outcome: 'skipped', notice: 'session identity missing' };
        this.setNewArgs(entry, { confirmation: 'claimed' });
        try {
            const sent = await this.options.outbox.sendResolved(() => this.options.topics.currentThreadId(sessionId), OUTCOME.newConfirmed, { maxChars: this.options.config.maxTextChars });
            if (sent === 0) {
                // The mapping vanished after admission: a 0 is not sent, so deliver the
                // one confirmation in General instead of claiming an unproven send.
                await this.options.outbox.send(undefined, OUTCOME.newConfirmed, {
                    maxChars: this.options.config.maxTextChars,
                });
            }
        }
        catch (error) {
            if (isSendOutcomeUnknown(error)) {
                this.setNewArgs(entry, { confirmation: 'unknown' });
                this.options.logger.warn(`telegram bridge: /new confirmation outcome unknown: ${messageOf(error)}`);
                return { outcome: 'delivered', notice: 'confirmation unknown' };
            }
            // A definite rejection proves the confirmation was not sent: retry later.
            this.clearNewArg(entry, 'confirmation');
            throw error;
        }
        this.setNewArgs(entry, { confirmation: 'sent' });
        return { outcome: 'delivered', notice: 'confirmed' };
    }
    /** Queue one durable terminal `/new` notice; a replay never queues a second. */
    async notifyNewOnce(entry, text) {
        const current = this.readNewEntry(entry);
        if (current === undefined)
            return;
        if (current.args?.notice !== 1) {
            const chatId = this.options.state.state.boundChatId;
            if (chatId === undefined)
                throw new Error('the /new notice has no bound group');
            this.noticeSeq += 1;
            const id = `${String(this.now())}-new-${String(this.noticeSeq)}`;
            this.options.state.save((state) => {
                const index = state.inbox.findIndex((item) => item.stream === entry.stream && item.updateId === entry.updateId);
                const target = index < 0 ? undefined : state.inbox[index];
                if (target === undefined)
                    return;
                state.inbox[index] = { ...target, args: { ...target.args, notice: 1 } };
                state.pendingNotices.push({ id, chatId, text, createdAt: this.now() });
            });
        }
        // A crash between the claim and the send re-runs this flush on replay.
        await this.flushPendingNotices();
    }
    /**
     * Durable admission evidence for one journal entry. A live session with the
     * request in its log must also flush; a cold stored log read by the session
     * query service is already durable.
     */
    async verifyDurableAdmission(entry) {
        if (entry.sessionId === undefined || entry.requestId === undefined)
            return 'not-admitted';
        const sessionId = entry.sessionId;
        const requestId = entry.requestId;
        const live = this.options.sessions?.get(sessionId);
        if (live !== undefined) {
            if (!requestInEvents(live.snapshotEvents(), requestId))
                return 'not-admitted';
            if (this.options.sessions === undefined)
                return 'unverified';
            try {
                return (await this.options.sessions.flush(live)) === true ? 'delivered' : 'unverified';
            }
            catch {
                return 'unverified';
            }
        }
        const query = this.options.sessionQuery;
        if (query === undefined)
            return 'unverified';
        let found;
        try {
            found = await query.inspectSession(sessionId, (session) => requestInEvents(session.snapshotEvents(), requestId));
        }
        catch (error) {
            // A definitively missing stored session is terminal absence, not a retry.
            return isMissingStoredSession(error) ? 'missing' : 'unverified';
        }
        // A cold read can attach a live session mid-lookup; that copy needs a flush.
        const attached = this.options.sessions?.get(sessionId);
        if (attached !== undefined) {
            if (!requestInEvents(attached.snapshotEvents(), requestId))
                return 'unverified';
            try {
                return (await this.options.sessions?.flush(attached)) === true ? 'delivered' : 'unverified';
            }
            catch {
                return 'unverified';
            }
        }
        return found ? 'delivered' : 'not-admitted';
    }
    /** A staged action from the old binding must not dispatch in binding-only mode. */
    bindingOnlyBlocks(entry) {
        const state = this.options.state.state;
        const bound = state.boundChatId;
        const instanceChanged = state.instanceId !== undefined && state.instanceId !== this.options.config.instanceId;
        if (bound === this.options.config.chatId && !instanceChanged)
            return false;
        // A pre-instance `/start` carries no instance id and cannot prove this
        // instance's binding was adopted; only a current-version command naming the
        // configured instance may bind. The chat id stays the security check.
        const stagedInstance = entry.args?.instanceId;
        const instanceMatches = stagedInstance === undefined
            ? bound !== undefined && state.instanceId === this.options.config.instanceId
            : stagedInstance === this.options.config.instanceId;
        return !(entry.kind === 'command' &&
            entry.command === 'start' &&
            entry.args?.chatId === this.options.config.chatId &&
            instanceMatches);
    }
    /** The session an actionable entry targets, including legacy entries without one. */
    targetSessionId(entry) {
        if (entry.sessionId !== undefined)
            return entry.sessionId;
        const callRef = typeof entry.args?.callRef === 'string'
            ? entry.args.callRef
            : parseCallbackCallRef(entry.callbackData);
        if (callRef === undefined)
            return undefined;
        return (this.options.state.state.questions[callRef]?.sessionId ??
            this.options.approvals.sessionIdFor(callRef));
    }
    /** Whether the source topic or target session is archived right before dispatch. */
    stagedEntryArchived(entry) {
        if (entry.threadId !== undefined) {
            const topic = Object.values(this.options.state.state.topics).find((record) => record.threadId === entry.threadId);
            if (topic?.archived === true)
                return true;
        }
        return this.isArchived(this.targetSessionId(entry));
    }
    async acknowledgeCallback(entry) {
        const callbackQueryId = typeof entry.args?.callbackQueryId === 'string' ? entry.args.callbackQueryId : undefined;
        if (entry.kind !== 'callback' || callbackQueryId === undefined)
            return;
        await this.options.client.answerCallbackQuery(callbackQueryId).catch(() => false);
    }
    isArchived(sessionId) {
        if (sessionId === undefined)
            return false;
        if (this.options.state.state.topics[sessionId]?.archived === true)
            return true;
        return this.options.workspaceRegistry?.archivedSessionIds.includes(sessionId) === true;
    }
    /**
     * Apply membership gate changes as soon as their page is durable, even when an
     * earlier retryable prompt keeps the ordered drain blocked. Suspensions and
     * fresh audience checks both run here; the committed offset still waits for the
     * earlier prompt to settle.
     */
    async applyMembershipPrepass() {
        if (this.prepassRunning || this.stopped)
            return;
        this.prepassRunning = true;
        try {
            await this.runMembershipPrepass();
        }
        finally {
            this.prepassRunning = false;
        }
    }
    async runMembershipPrepass() {
        for (const entry of [...this.options.state.state.inbox]) {
            if (entry.status !== 'staged' || entry.kind !== 'command' || entry.command !== 'membership') {
                continue;
            }
            const decision = this.membershipDecision(entry);
            if (decision.suspension !== undefined) {
                this.invalidateAudienceChecks();
                await this.suspend(decision.suspension);
                this.options.state.settle(entry, 'delivered');
                continue;
            }
            if (decision.verify === true) {
                const result = await this.checkAudience();
                // A transient check keeps the restoring entry retryable.
                if (result === 'transient') {
                    this.scheduleAudienceRetry();
                    continue;
                }
                this.options.state.settle(entry, 'delivered');
            }
        }
    }
    /** Close the gate synchronously when this page carries a restriction. */
    closeGateForRestrictivePage(entries) {
        for (const entry of entries) {
            if (entry.kind !== 'command' || entry.command !== 'membership')
                continue;
            // A replayed, already-processed membership update must not re-close the gate.
            const known = this.options.state.entry(entry.stream, entry.updateId) !== undefined ||
                this.options.state.state.receipts.some((item) => item.stream === entry.stream && item.updateId === entry.updateId);
            if (known)
                continue;
            const decision = this.membershipDecision(entry);
            if (decision.suspension === undefined)
                continue;
            // An older check that started before this page must not reopen delivery.
            this.invalidateAudienceChecks();
            this.options.state.closeGate(decision.suspension);
            return;
        }
    }
    invalidateAudienceChecks() {
        this.audienceEpoch += 1;
        this.audienceRetryStarted = false;
    }
    stagedRestrictionReason() {
        for (const entry of this.options.state.state.inbox) {
            if (entry.status !== 'staged' || entry.kind !== 'command' || entry.command !== 'membership') {
                continue;
            }
            const reason = this.membershipDecision(entry).suspension;
            if (reason !== undefined)
                return reason;
        }
        return undefined;
    }
    /**
     * Verify the owner-and-bot-only audience before delivery. `resume` retries
     * prompts that were retained while verification was pending.
     */
    async verifyAudience(resume = false) {
        const result = await this.checkAudience();
        if (result === 'verified') {
            if (resume)
                this.requestDrain();
            return true;
        }
        if (result === 'transient')
            this.scheduleAudienceRetry();
        return false;
    }
    /**
     * Why the restored binding may not serve: the conversation never shows a
     * stored instance other than the configured one as the configured binding.
     */
    bindingSuspensionReason(bound) {
        if (bound === undefined)
            return 'not bound';
        return bound !== this.options.config.chatId
            ? 'configured chat id changed; rebind required'
            : 'configured instance id changed; rebind required';
    }
    /** One fresh audience read; distinguishes transient failure from a real result. */
    async checkAudience(quiet = false) {
        const bound = this.options.state.state.boundChatId;
        if (bound === undefined || this.botId === undefined) {
            this.options.state.setAudience(false, 'not bound');
            return 'restricted';
        }
        if (bound !== this.options.config.chatId ||
            this.options.state.state.instanceId !== this.options.config.instanceId) {
            this.options.state.setAudience(false, this.bindingSuspensionReason(bound));
            return 'restricted';
        }
        // Telegram's retry_after applies to every new audience check.
        if (this.now() < this.audienceRetryAfterAt)
            return 'transient';
        const epoch = this.audienceEpoch;
        const seq = ++this.audienceCheckSeq;
        let count;
        let owner;
        let bot;
        try {
            count = await this.options.client.getChatMemberCount(bound);
            if (this.stopped)
                return 'transient';
            if (epoch !== this.audienceEpoch || seq < this.audienceAppliedSeq)
                return 'transient';
            // The count alone proves an ineligible audience: close the gate now instead
            // of leaving delivery open through the two membership lookups.
            if (count !== 2) {
                this.audienceAppliedSeq = seq;
                this.invalidateAudienceChecks();
                await this.suspend(OUTCOME.extraMember);
                return 'restricted';
            }
            owner = await this.options.client.getChatMember(bound, this.options.config.ownerId);
            bot = await this.options.client.getChatMember(bound, this.botId);
        }
        catch (error) {
            // Telegram's deadline applies to the next check even when this result is
            // discarded as stale, so record it before the staleness returns.
            const retryAfter = error.retryAfterMs;
            if (typeof retryAfter === 'number' && Number.isFinite(retryAfter)) {
                this.audienceRetryAfterAt = Math.max(this.audienceRetryAfterAt, this.now() + retryAfter);
            }
            if (this.stopped)
                return 'transient';
            if (epoch !== this.audienceEpoch)
                return 'transient';
            if (seq < this.audienceAppliedSeq)
                return 'transient';
            // A failed check is an applied closed result; an older success must not
            // reopen delivery after it.
            this.audienceAppliedSeq = seq;
            this.options.logger.warn(`audience check failed: ${messageOf(error)}`);
            await this.suspend(OUTCOME.audienceFailed);
            return 'transient';
        }
        if (this.stopped)
            return 'transient';
        // A restrictive membership event landed while this check was in flight, or
        // a newer check has already applied its result.
        if (epoch !== this.audienceEpoch || seq < this.audienceAppliedSeq)
            return 'transient';
        // The status string is only meaningful for the member that was asked for.
        if (owner.user?.id !== this.options.config.ownerId || bot.user?.id !== this.botId) {
            if (seq < this.audienceAppliedSeq)
                return 'transient';
            this.audienceAppliedSeq = seq;
            this.options.logger.warn('audience check returned a different member than requested');
            // A mismatched response is a hard failure: retrying the same check cannot
            // fix it, so delivery stays closed until a fresh verification succeeds.
            await this.suspend(OUTCOME.audienceFailed);
            return 'restricted';
        }
        // A staged restriction that has not been applied yet must not be reopened.
        const stagedRestriction = this.stagedRestrictionReason();
        if (stagedRestriction !== undefined) {
            this.options.state.setAudience(false, stagedRestriction);
            return 'restricted';
        }
        const ownerPresent = isMemberActive(owner.status, owner.is_member === true);
        const botAdmin = ['administrator', 'creator'].includes(bot.status);
        if (count === 2 && ownerPresent && botAdmin) {
            if (seq < this.audienceAppliedSeq)
                return 'transient';
            this.audienceAppliedSeq = seq;
            const wasSuspended = this.options.state.state.deliverySuspended;
            this.options.state.setAudience(true);
            this.lastSuspensionNotice = undefined;
            this.stalledFullPageOffset = undefined;
            if (wasSuspended && !quiet)
                await this.notice(undefined, OUTCOME.audienceRestored);
            // Archive renames and deferred notices that waited for the gate go out now.
            try {
                await this.reconcileArchives();
            }
            catch (error) {
                // A failed archive write must not release journal replay: keep delivery
                // closed and retry the whole pass on the next verification.
                this.options.logger.warn(`archive reconciliation failed: ${messageOf(error)}`);
                this.options.state.closeGate('archive reconciliation failed');
                return 'transient';
            }
            this.options.topics.retryPendingArchiveRenames();
            this.options.topics.retryPendingTitles();
            await this.flushPendingNotices();
            // Completions retained while the topic was inactive may now flush too.
            this.options.observer.flushCompletions();
            const report = this.options.state.state.pendingRebindReport;
            if (report !== undefined && !this.reportSending) {
                this.reportSending = true;
                try {
                    const text = `${OUTCOME.rebindReport} Delivered: ${String(report.delivered)}, skipped: ${String(report.skipped)}.`;
                    if (await this.sendNotice(undefined, text))
                        this.options.state.clearRebindReport();
                }
                finally {
                    this.reportSending = false;
                }
            }
            return 'verified';
        }
        if (seq < this.audienceAppliedSeq)
            return 'transient';
        this.audienceAppliedSeq = seq;
        const reason = !ownerPresent ? OUTCOME.ownerMissing : OUTCOME.demoted;
        // A newer restriction invalidates any older check still in flight.
        this.invalidateAudienceChecks();
        await this.suspend(reason);
        return 'restricted';
    }
    /** Retry a transient audience failure with bounded backoff, independent of updates. */
    scheduleAudienceRetry() {
        if (this.stopped || this.audienceRetryStarted)
            return;
        this.audienceRetryStarted = true;
        const epoch = this.audienceEpoch;
        void (async () => {
            try {
                let attempt = 1;
                while (!this.stopped && epoch === this.audienceEpoch) {
                    const backoff = Math.min(60_000, 1000 * 2 ** Math.min(6, attempt - 1));
                    const wait = Math.max(backoff, this.audienceRetryAfterAt - this.now());
                    await this.sleep(wait);
                    attempt += 1;
                    if (this.stopped || epoch !== this.audienceEpoch)
                        return;
                    const result = await this.checkAudience();
                    if (result === 'transient')
                        continue;
                    if (result === 'verified') {
                        this.settleRestorationEntries();
                        try {
                            await this.reconcileArchives();
                        }
                        catch (error) {
                            this.options.logger.warn(`archive reconciliation failed: ${messageOf(error)}`);
                            this.options.state.closeGate('archive reconciliation failed');
                            return;
                        }
                        this.options.topics.retryPendingArchiveRenames();
                        this.options.topics.retryPendingTitles();
                        this.startRecordedTopicRetries();
                        this.requestDrain();
                    }
                    return;
                }
            }
            catch (error) {
                // A background persistence failure must not escape the poller.
                this.options.logger.warn(`audience retry failed: ${messageOf(error)}`);
                this.options.state.closeGate('audience retry failed');
            }
            finally {
                if (epoch === this.audienceEpoch)
                    this.audienceRetryStarted = false;
            }
            if (!this.stopped && epoch === this.audienceEpoch)
                this.scheduleAudienceRetry();
        })();
    }
    /** Mark staged restoration checks settled after an independent retry succeeds. */
    settleRestorationEntries() {
        for (const entry of [...this.options.state.state.inbox]) {
            if (entry.status !== 'staged' || entry.kind !== 'command' || entry.command !== 'membership') {
                continue;
            }
            if (this.membershipDecision(entry).verify === true) {
                this.options.state.settle(entry, 'delivered');
            }
        }
    }
    /** Quiet membership recheck for a stalled full page; no toggle, no false notice. */
    async refreshStalledMonitoring() {
        // A stalled page can hide a membership change; stop session content while
        // the fresh check runs, then reopen quietly if membership is unchanged.
        this.options.state.closeGate('audience monitoring stalled on a full page');
        const result = await this.checkAudience(true);
        if (result === 'transient')
            this.scheduleAudienceRetry();
    }
    /** Deliver notices deferred while delivery was gated; retire only after an ack. */
    flushPendingNotices() {
        // One serialized pass: concurrent verifications must not send duplicates.
        if (this.noticeFlush !== undefined)
            return this.noticeFlush;
        const pass = this.runPendingNotices().finally(() => {
            if (this.noticeFlush === pass)
                this.noticeFlush = undefined;
        });
        this.noticeFlush = pass;
        return pass;
    }
    async runPendingNotices() {
        const chatId = this.options.state.state.boundChatId;
        if (chatId === undefined)
            return;
        for (const notice of [...this.options.state.state.pendingNotices]) {
            if (notice.chatId !== chatId) {
                // Old-group notices never cross a rebind.
                this.options.state.save((state) => {
                    state.pendingNotices = state.pendingNotices.filter((item) => item.id !== notice.id);
                });
                continue;
            }
            if (!(await this.sendNotice(notice.threadId, notice.text))) {
                // A confirmed-missing archived thread still owes its report in General.
                if (notice.threadId === undefined || !(await this.sendNotice(undefined, notice.text))) {
                    return;
                }
            }
            this.options.state.save((state) => {
                state.pendingNotices = state.pendingNotices.filter((item) => item.id !== notice.id);
            });
        }
    }
    /** Send a notice now, or retain it durably until verification reopens delivery. */
    async deliverNotice(threadId, text) {
        if (this.options.state.isDeliveryEnabled() && (await this.sendNotice(threadId, text))) {
            return;
        }
        const chatId = this.options.state.state.boundChatId;
        // An unbound notice has no provable destination; never queue an unscoped one.
        if (chatId === undefined)
            return;
        this.noticeSeq += 1;
        this.options.state.save((state) => {
            state.pendingNotices.push({
                id: `${String(this.now())}-${String(this.noticeSeq)}`,
                chatId,
                ...(threadId === undefined ? {} : { threadId }),
                text,
                createdAt: this.now(),
            });
        });
    }
    requestDrain() {
        if (this.draining) {
            this.drainAgain = true;
            return;
        }
        void this.drain();
    }
    /** Run the recorded topic retries without leaving an unhandled rejection. */
    startRecordedTopicRetries() {
        void this.options.topics.runRecordedRetries().catch((error) => {
            this.options.logger.warn(`recorded topic retry failed: ${messageOf(error)}`);
        });
    }
    async suspend(reason) {
        this.options.state.setAudience(false, reason);
        if (this.lastSuspensionNotice === reason)
            return;
        this.lastSuspensionNotice = reason;
        await this.notice(undefined, reason, true);
    }
    startPolling() {
        this.poll = new PollLoop({
            getUpdates: (offset, timeoutSec, signal) => this.options.client.getUpdates(offset, timeoutSec, signal),
            currentOffset: () => this.options.state.state.offset,
            // A durable staging cursor advances past actions that are already journaled,
            // so a blocked prefix cannot pin polling below a later /start.
            stagingOffset: () => this.mode === 'binding-only'
                ? Math.max(this.options.state.state.offset, this.options.state.state.uncommittedOffset)
                : this.options.state.state.offset,
            shouldResetCursor: () => {
                const state = this.options.state.state;
                return (state.offset > 0 &&
                    state.lastUpdateAt !== undefined &&
                    this.now() - state.lastUpdateAt > UPDATE_CURSOR_RESET_MS - UPDATE_RETENTION_MS);
            },
            handlePage: async (updates) => {
                await this.handleUpdates(updates);
            },
            drain: async () => {
                await this.drain();
            },
            pollTimeoutSec: this.options.config.pollTimeoutSec,
            onUnauthorized: (error) => {
                this.options.logger.warn(`telegram bridge: polling stopped: ${error.message}`);
                // Authorization failure is terminal for this instance; a retry must not
                // reopen delivery while the poller is stopped.
                this.stop();
            },
            onConflict: (attempt) => {
                this.options.logger.warn(`telegram bridge: another consumer polled this bot (attempt ${String(attempt)}); backing off`);
            },
            onRateLimited: (wait) => {
                this.options.logger.warn(`telegram bridge: rate limited; waiting ${String(Math.ceil(wait / 1000))}s`);
            },
            onTransient: (error) => {
                this.options.logger.warn(`telegram bridge: poll failed: ${messageOf(error)}`);
            },
            onGap: () => {
                this.stalledFullPageOffset = undefined;
                this.options.state.setAudience(false, 'audience verification expired after a poll gap');
                void this.verifyAudience(true);
            },
            onSuccess: (fetchedAt) => {
                // The audience window is measured from verification to the successful
                // fetch; a slow drain or first poll past the deadline requires a recheck.
                const deadline = this.options.state.state.audienceExpiresAt;
                if (deadline !== undefined && fetchedAt > deadline) {
                    this.options.state.setAudience(false, 'audience verification expired before the poll');
                    void this.verifyAudience(true);
                    this.startRecordedTopicRetries();
                    return;
                }
                this.options.state.refreshAudienceDeadline(fetchedAt);
                // Empty polls still apply restored membership changes.
                void this.applyMembershipPrepass().catch((error) => {
                    this.options.logger.warn(`membership prepass failed: ${messageOf(error)}`);
                    this.options.state.closeGate('membership prepass failed');
                });
                this.startRecordedTopicRetries();
            },
            ...(this.options.now === undefined ? {} : { now: this.options.now }),
            ...(this.options.sleep === undefined ? {} : { sleep: this.options.sleep }),
        });
        this.poll.start();
    }
    stage(update, stream) {
        // Provenance survives a replay: a later-stream action from another chat must
        // not be replayed into the newly bound group.
        const sourceChatId = update.message?.chat.id ??
            update.callback_query?.message?.chat.id ??
            update.chat_member?.chat.id ??
            update.my_chat_member?.chat.id;
        const base = {
            stream,
            updateId: update.update_id,
            offset: update.update_id + 1,
            status: 'staged',
            createdAt: this.now(),
            ...(sourceChatId === undefined ? {} : { sourceChatId }),
        };
        if (update.malformed_membership === true) {
            return {
                ...base,
                kind: 'command',
                command: 'membership',
                args: { malformed: 1 },
            };
        }
        if (update.message !== undefined)
            return { ...base, ...this.stageMessage(update.message, update.update_id, stream) };
        if (update.callback_query !== undefined) {
            const query = update.callback_query;
            const bound = this.options.state.state.boundChatId;
            if (query.from.id !== this.options.config.ownerId ||
                query.message === undefined ||
                query.message.chat.id !== bound) {
                this.stats.foreignSenders += 1;
                return { ...base, kind: 'ignore' };
            }
            const threadId = query.message.message_thread_id;
            const topic = threadId === undefined
                ? undefined
                : Object.values(this.options.state.state.topics).find((record) => record.threadId === threadId);
            if (topic?.archived === true) {
                return {
                    ...base,
                    kind: 'ignore',
                    ...(threadId === undefined ? {} : { threadId }),
                    notice: OUTCOME.sessionArchived,
                };
            }
            const callRef = parseCallbackCallRef(query.data);
            const sessionId = (callRef === undefined
                ? undefined
                : this.options.state.state.questions[callRef]?.sessionId) ??
                (callRef === undefined ? undefined : this.options.approvals.sessionIdFor(callRef));
            return {
                ...base,
                kind: 'callback',
                ...(threadId === undefined ? {} : { threadId }),
                ...(sessionId === undefined ? {} : { sessionId }),
                ...(query.data === undefined ? {} : { callbackData: query.data }),
                args: { callbackQueryId: query.id, messageId: query.message.message_id },
            };
        }
        if (update.chat_member !== undefined) {
            return {
                ...base,
                ...this.stageMembership(update.chat_member, 'chat_member'),
            };
        }
        if (update.my_chat_member !== undefined) {
            return {
                ...base,
                ...this.stageMembership(update.my_chat_member, 'my_chat_member'),
            };
        }
        this.stats.ignored += 1;
        return { ...base, kind: 'ignore' };
    }
    stageMessage(message, updateId, stream) {
        if (message.from === undefined) {
            this.stats.ignored += 1;
            return { kind: 'ignore' };
        }
        if (message.from.id !== this.options.config.ownerId) {
            this.stats.foreignSenders += 1;
            return { kind: 'ignore' };
        }
        if (message.chat.id !== this.options.config.chatId) {
            this.stats.foreignChats += 1;
            return { kind: 'ignore' };
        }
        const context = {
            ownerId: this.options.config.ownerId,
            chatId: this.options.config.chatId,
            boundChatId: this.options.state.state.boundChatId,
            ...(this.botId === undefined ? {} : { botId: this.botId }),
            ...(this.botUsername === undefined ? {} : { botUsername: this.botUsername }),
            topics: Object.values(this.options.state.state.topics),
        };
        const action = classifyMessage(message, context);
        switch (action.kind) {
            case 'start':
                // The originating chat and instance are journaled so a config change or
                // another instance's queued /start cannot rebind this one.
                return {
                    kind: 'command',
                    command: 'start',
                    addresseeValidated: true,
                    args: { chatId: message.chat.id, instanceId: this.options.config.instanceId },
                };
            case 'sessions':
                return {
                    kind: 'command',
                    command: 'sessions',
                    addresseeValidated: true,
                    ...(message.message_thread_id === undefined
                        ? {}
                        : { threadId: message.message_thread_id }),
                };
            case 'panel':
                return { kind: 'command', command: 'panel', addresseeValidated: true };
            case 'new':
                // The exact idea text is journaled; the returned identity and the idea
                // request id are added atomically before any topic or prompt.
                return {
                    kind: 'command',
                    command: 'new',
                    addresseeValidated: true,
                    text: action.text,
                };
            case 'stop':
                return {
                    kind: 'command',
                    command: 'stop',
                    addresseeValidated: true,
                    sessionId: action.sessionId,
                    threadId: action.threadId,
                    args: this.stopArgs(action.sessionId),
                };
            case 'reply': {
                const record = this.options.state.state.questions[action.marker.callRef];
                // The quoted marker must belong to the recorded copy's thread when a record
                // exists. A superseded copy or a retired record routes to the broker so it
                // can send the stale/closed notice instead of silently consuming the reply.
                if (record !== undefined && record.threadId !== action.threadId) {
                    return { kind: 'ignore' };
                }
                return {
                    kind: 'command',
                    command: 'reply',
                    threadId: action.threadId,
                    ...(record === undefined ? {} : { sessionId: record.sessionId }),
                    args: {
                        callRef: action.marker.callRef,
                        copyId: action.marker.copyId,
                        text: action.text,
                        quotedMessageId: action.quotedMessageId,
                    },
                };
            }
            case 'prompt':
                if (!isValidPromptText(action.text)) {
                    return { kind: 'ignore', threadId: action.threadId, notice: OUTCOME.promptInvalid };
                }
                return {
                    kind: 'prompt',
                    text: action.text,
                    sessionId: action.sessionId,
                    threadId: action.threadId,
                    // The verified bot id and stream keep a reused update id distinct across
                    // a replacement bot or a quiet-week id reset.
                    requestId: `telegram-${this.botId === undefined ? 'unknown' : String(this.botId)}-${String(stream)}-${String(updateId)}`,
                };
            case 'ignore':
                return {
                    kind: 'ignore',
                    ...(message.message_thread_id === undefined
                        ? {}
                        : { threadId: message.message_thread_id }),
                    ...(action.notice === undefined ? {} : { notice: action.notice }),
                };
        }
    }
    /** Membership carries only its action payload; the enclosing update supplies id/offset. */
    stageMembership(update, kind) {
        if (update.chat.id !== this.options.state.state.boundChatId) {
            this.stats.foreignChats += 1;
            return { kind: 'ignore' };
        }
        const userId = update.new_chat_member?.user?.id;
        const status = update.new_chat_member?.status;
        if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId <= 0) {
            // An unreadable membership update is a monitoring failure: close delivery
            // and require a fresh audience check instead of acknowledging it as ignored.
            return { kind: 'command', command: 'membership', args: { malformed: 1 } };
        }
        if (typeof status !== 'string') {
            return { kind: 'command', command: 'membership', args: { malformed: 1 } };
        }
        return {
            kind: 'command',
            command: 'membership',
            args: {
                membership: kind,
                status,
                userId,
                isMember: update.new_chat_member.is_member === true
                    ? 1
                    : update.new_chat_member.is_member === false
                        ? 0
                        : -1,
            },
        };
    }
    stopArgs(sessionId) {
        const session = this.options.sessions?.get(sessionId);
        if (session !== undefined) {
            const current = openTurnOf(session.snapshotEvents());
            if (current !== undefined)
                return { turn: current };
        }
        const observed = this.options.observer.openTurn(sessionId);
        return observed === undefined ? {} : { turn: observed };
    }
    async execute(entry) {
        if (entry.kind === 'ignore') {
            if (entry.notice !== undefined)
                await this.notice(entry.threadId, entry.notice);
            return;
        }
        if (entry.kind === 'callback')
            return await this.executeCallback(entry);
        if (entry.kind !== 'command')
            return;
        // A command staged before addressee validation cannot prove it was addressed
        // to this bot; only a fresh owner command may bind or cancel.
        if ((entry.command === 'start' || entry.command === 'stop') &&
            entry.addresseeValidated !== true) {
            await this.notice(entry.threadId, OUTCOME.legacyCommand);
            return;
        }
        switch (entry.command) {
            case 'start':
                return await this.bindOrResume(entry);
            case 'sessions':
            case 'panel':
                if (!this.options.state.isDeliveryEnabled()) {
                    await this.notice(entry.threadId, OUTCOME.audienceFailed);
                    return;
                }
                return await this.sendPanel(entry.threadId);
            case 'stop':
                return await this.executeStop(entry);
            case 'reply': {
                const callRef = entry.args?.callRef;
                const copyId = entry.args?.copyId;
                const text = entry.args?.text;
                if (typeof callRef !== 'string' || typeof copyId !== 'string' || typeof text !== 'string') {
                    return;
                }
                // A replay must revalidate the staged source thread and the quoted message:
                // a repaired copy lives in its real thread, while a lost send response has
                // no recorded message id and keeps marker-only recognition.
                const record = this.options.state.state.questions[callRef];
                if (record !== undefined) {
                    if (entry.threadId !== undefined && record.threadId !== entry.threadId) {
                        await this.notice(entry.threadId, OUTCOME.questionSuperseded);
                        return;
                    }
                    const quoted = typeof entry.args?.quotedMessageId === 'number' ? entry.args.quotedMessageId : undefined;
                    if (record.messageId !== null) {
                        const ids = (record.messageIds?.length ?? 0) > 0 ? (record.messageIds ?? []) : [record.messageId];
                        // A staged reply without provenance cannot prove it quotes this copy;
                        // a verified quote must name one of the current copy's messages.
                        if (quoted === undefined || !ids.includes(quoted)) {
                            await this.notice(entry.threadId, OUTCOME.questionSuperseded);
                            return;
                        }
                    }
                }
                if (this.options.approvals.decisionOf(callRef) !== undefined) {
                    await this.notice(entry.threadId, OUTCOME.approvalRefused);
                    return;
                }
                await this.options.questions.handleReply(callRef, copyId, text, typeof entry.args?.quotedMessageId === 'number' ? entry.args.quotedMessageId : undefined);
                return;
            }
            case 'membership':
                return await this.executeMembership(entry);
            default:
                return;
        }
    }
    async executeCallback(entry) {
        const callbackQueryId = typeof entry.args?.callbackQueryId === 'string' ? entry.args.callbackQueryId : undefined;
        const action = classifyCallback(entry.callbackData);
        if (callbackQueryId === undefined)
            return;
        const sourceMessageId = typeof entry.args?.messageId === 'number' ? entry.args.messageId : undefined;
        switch (action.kind) {
            case 'question':
                await this.options.questions.handleCallback(callbackQueryId, action.callRef, action.copyId, action.questionIndex, action.optionIndex, sourceMessageId);
                return;
            case 'question-done':
                await this.options.questions.handleDone(callbackQueryId, action.callRef, action.copyId, sourceMessageId);
                return;
            case 'approval':
                await this.options.approvals.handleCallback(callbackQueryId, action.callRef, action.copyId, action.decision, sourceMessageId);
                return;
            case 'retry-topic': {
                await this.options.client.answerCallbackQuery(callbackQueryId).catch(() => false);
                const topic = await this.options.topics.explicitRetry(action.sessionId);
                await this.notice(entry.threadId, topic === undefined
                    ? 'Topic retry failed; retry again from /sessions.'
                    : 'Topic created.');
                return;
            }
            case 'select': {
                await this.options.client.answerCallbackQuery(callbackQueryId).catch(() => false);
                await this.selectSession(action.sessionId, entry.threadId);
                return;
            }
            case 'panel':
                await this.options.client.answerCallbackQuery(callbackQueryId).catch(() => false);
                await this.sendPanel(entry.threadId, action.offset);
                return;
            case 'unknown':
                await this.options.client.answerCallbackQuery(callbackQueryId).catch(() => false);
                return;
        }
    }
    async bindOrResume(entry) {
        const configured = this.options.config.chatId;
        const instanceId = this.options.config.instanceId;
        // A /start journaled for another chat never authorizes the current configuration.
        if (entry.args?.chatId !== configured) {
            this.options.logger.warn('telegram bridge: a staged /start belongs to another chat; ignored');
            return;
        }
        // A pre-instance staged /start carries no instance id; `bindingOnlyBlocks`
        // only lets one through when the stored binding already names this instance.
        const stagedInstance = entry.args?.instanceId;
        if (stagedInstance !== undefined && stagedInstance !== instanceId) {
            this.options.logger.warn('telegram bridge: a staged /start belongs to another instance; ignored');
            return;
        }
        const bound = this.options.state.state.boundChatId;
        const storedInstance = this.options.state.state.instanceId;
        if (bound === undefined) {
            this.options.state.bind(configured, instanceId);
            // The outbox switches only after the binding write succeeded.
            this.outboxGroup(configured);
            this.mode = 'active';
            await this.verifyAudience();
            return;
        }
        if (bound !== configured || (storedInstance !== undefined && storedInstance !== instanceId)) {
            // Resolve every staged old-group prompt from its durable request identity
            // before the one atomic rebind write retires the old routing records.
            const outcomes = new Map();
            for (const staged of [...this.options.state.state.inbox]) {
                if (!isPromptBearing(staged) || staged.status === 'settled')
                    continue;
                const admission = await this.verifyDurableAdmission(staged);
                if (admission === 'unverified') {
                    // Never drop a prompt whose durable receipt cannot be read; retry later.
                    throw new Error('rebind deferred: admission receipt unavailable');
                }
                outcomes.set(entryKey(staged.stream, staged.updateId), admission === 'delivered' ? 'delivered' : 'skipped');
            }
            this.options.state.rebind(configured, instanceId, entry, outcomes);
            console.error('REBOUND');
            this.outboxGroup(configured);
            this.mode = 'active';
            await this.verifyAudience();
            console.error('REBOUND VERIFIED');
            return;
        }
        await this.verifyAudience();
    }
    async executeStop(entry) {
        const sessionId = entry.sessionId;
        if (sessionId === undefined || this.options.controller === undefined)
            return;
        const recorded = typeof entry.args?.turn === 'number' ? entry.args.turn : undefined;
        // The live agent's own log is authoritative; the observer can lag behind it.
        const live = this.options.agents?.get(sessionId);
        const session = live?.session ?? this.options.sessions?.get(sessionId);
        const current = session === undefined ? undefined : openTurnOf(session.snapshotEvents());
        if (recorded === undefined || current === undefined || recorded !== current) {
            await this.notice(entry.threadId, OUTCOME.stopStale);
            return;
        }
        if (live === undefined) {
            await this.notice(entry.threadId, OUTCOME.stopNoTurn);
            return;
        }
        // No await between the live re-read above and this cancellation.
        this.options.controller.cancel({ sessionId });
        await this.notice(entry.threadId, OUTCOME.stopRequested);
    }
    /** One membership action's gate decision, shared by the drain and the early apply. */
    membershipDecision(entry) {
        if (entry.args?.malformed === 1) {
            // The page proved membership monitoring is unreliable; a fresh check is due.
            return { suspension: OUTCOME.audienceFailed };
        }
        const kind = entry.args?.membership;
        const status = entry.args?.status;
        const userId = entry.args?.userId;
        if (typeof status !== 'string' || typeof userId !== 'number')
            return {};
        // Only an explicit true flag proves a restricted member is present.
        const active = isMemberActive(status, entry.args?.isMember === 1);
        if (kind === 'my_chat_member') {
            // Telegram stops chat_member delivery once the bot is no longer an administrator.
            return status === 'administrator' || status === 'creator'
                ? { verify: true }
                : { suspension: OUTCOME.demoted };
        }
        if (typeof this.botId === 'number' && userId === this.botId) {
            return status === 'administrator' || status === 'creator'
                ? { verify: true }
                : { suspension: OUTCOME.demoted };
        }
        if (userId === this.options.config.ownerId) {
            return active ? { verify: true } : { suspension: OUTCOME.ownerMissing };
        }
        return active ? { suspension: OUTCOME.extraMember } : { verify: true };
    }
    async executeMembership(entry) {
        const decision = this.membershipDecision(entry);
        if (decision.suspension !== undefined) {
            this.invalidateAudienceChecks();
            await this.suspend(decision.suspension);
            return;
        }
        if (decision.verify === true) {
            const result = await this.checkAudience();
            if (result === 'transient') {
                this.scheduleAudienceRetry();
                // Keep the restoring entry staged; a later retry settles it.
                throw new Error('audience check deferred');
            }
        }
    }
    async selectSession(sessionId, threadId) {
        if (!this.options.state.isDeliveryEnabled()) {
            await this.notice(threadId, OUTCOME.audienceFailed);
            return;
        }
        const rows = await this.rootSessions();
        const row = rows.find((item) => item.sessionId === sessionId);
        if (row === undefined) {
            await this.notice(threadId, OUTCOME.sessionNotFound);
            return;
        }
        if (row.archived) {
            await this.notice(threadId, OUTCOME.selectionArchived);
            return;
        }
        // The cold header read may have raced an archive; recheck right before create.
        if (this.isArchived(sessionId)) {
            await this.notice(threadId, OUTCOME.selectionArchived);
            return;
        }
        const topic = await this.options.topics.ensure(sessionId, row.title, row.running ? 'working' : 'idle');
        if (topic === undefined || topic.threadId === null) {
            await this.notice(threadId, 'This session has no live topic yet; retry from /sessions.');
            return;
        }
        // Resolve the active unarchived mapping at dispatch: an archive while the
        // confirmation waits must cancel it instead of targeting a dead thread.
        const sent = await this.options.outbox
            .sendResolved(() => this.options.topics.currentThreadId(sessionId), OUTCOME.selectionLinked, {
            maxChars: this.options.config.maxTextChars,
        })
            .catch(() => 0);
        if (sent === 0)
            await this.notice(threadId, OUTCOME.selectionArchived);
    }
    async sendPanel(threadId, offset = 0) {
        if (this.options.controller === undefined) {
            await this.notice(threadId, 'The session service is unavailable.');
            return;
        }
        const rows = await this.rootSessions();
        const panel = renderPanel(rows, offset);
        await this.options.outbox.send(threadId, panel.text, {
            replyMarkup: panel.keyboard,
            maxChars: this.options.config.maxTextChars,
        });
    }
    async rootSessions() {
        if (this.options.controller === undefined)
            return [];
        const listed = await this.options.controller.list({});
        const archived = new Set(this.options.workspaceRegistry?.archivedSessionIds ?? []);
        const rows = [];
        for (const item of listed.items) {
            if (item.origin === 'subagent' || item.parentSessionId !== undefined)
                continue;
            const live = this.options.sessions?.get(item.sessionId);
            if (live !== undefined && !isRootSession(live))
                continue;
            // A cold summary may lack the fork marker and the title; read the stored
            // header and the session-title service through the cold inspection.
            let coldTitle;
            if (live === undefined && this.options.sessionQuery !== undefined) {
                let cold;
                try {
                    cold = await this.options.sessionQuery.inspectSession(item.sessionId, (session) => {
                        const title = this.options.sessionTitle?.get(session)?.title;
                        return { root: isRootSession(session), ...(title === undefined ? {} : { title }) };
                    });
                }
                catch {
                    // No positive root evidence: do not create a topic for a cold fork.
                    continue;
                }
                if (!cold.root)
                    continue;
                coldTitle = cold.title;
            }
            const topic = this.options.topics.record(item.sessionId);
            const title = displayTitle((live === undefined ? coldTitle : this.options.sessionTitle?.get(live)?.title) ??
                topic?.title, item.sessionId);
            rows.push({
                sessionId: item.sessionId,
                title,
                archived: archived.has(item.sessionId) || topic?.archived === true,
                running: item.running === true,
                needsTopicRetry: topic?.status === 'failed',
            });
        }
        return rows;
    }
    /**
     * Share one archive reconciliation pass and mark it complete only after it
     * succeeds; a failed pass stays retryable on the next verification.
     */
    reconcileArchives() {
        if (this.archiveReconciled)
            return Promise.resolve();
        if (this.archiveReconcile !== undefined)
            return this.archiveReconcile;
        // The failure reaches the caller, which keeps delivery closed and retries.
        const pass = this.runArchiveReconcile().then(() => {
            this.archiveReconciled = true;
        });
        this.archiveReconcile = pass;
        return pass.finally(() => {
            if (this.archiveReconcile === pass)
                this.archiveReconcile = undefined;
        });
    }
    /** Reconcile stored topics and journal receipts against the archive registry. */
    async runArchiveReconcile() {
        const archivedIds = this.options.workspaceRegistry?.archivedSessionIds ?? [];
        if (archivedIds.length === 0)
            return;
        const archived = new Set(archivedIds);
        this.options.observer.reconcileArchived(archivedIds);
        for (const entry of [...this.options.state.state.inbox]) {
            if (!isPromptBearing(entry) || entry.sessionId === undefined)
                continue;
            if (!archived.has(entry.sessionId) || entry.status === 'settled')
                continue;
            const admission = await this.verifyDurableAdmission(entry);
            if (admission === 'unverified')
                continue;
            if (admission === 'delivered') {
                // The flush committed before the crash: report it, never admit it twice.
                this.options.state.settle(entry, 'delivered');
                continue;
            }
            if (admission === 'missing') {
                this.options.state.settle(entry, 'skipped', 'session missing');
                await this.deliverNotice(entry.threadId, 'The session no longer exists; its queued prompt was skipped.');
                continue;
            }
            this.options.state.settle(entry, 'skipped', 'session archived before admission');
            await this.deliverNotice(entry.threadId, 'This session was archived; its queued prompt was skipped.');
        }
        // Count each recovered outcome once and BEFORE advance() evicts receipts; the
        // report and its settlement land in one write.
        const reported = new Set(this.options.state.state.archiveReported);
        const fresh = [];
        let delivered = 0;
        let skipped = 0;
        for (const entry of [...this.options.state.state.inbox, ...this.options.state.state.receipts]) {
            if (!isPromptBearing(entry) || entry.sessionId === undefined)
                continue;
            if (!archived.has(entry.sessionId))
                continue;
            if (entry.outcome !== 'delivered' && entry.outcome !== 'skipped')
                continue;
            const key = entryKey(entry.stream, entry.updateId);
            if (reported.has(key) || fresh.includes(key))
                continue;
            fresh.push(key);
            if (entry.outcome === 'delivered')
                delivered += 1;
            else
                skipped += 1;
        }
        if (fresh.length > 0) {
            const chatId = this.options.state.state.boundChatId;
            this.noticeSeq += 1;
            const id = `${String(this.now())}-archive-${String(this.noticeSeq)}`;
            const text = `Archive reconcile: ${String(delivered)} delivered, ${String(skipped)} skipped.`;
            this.options.state.save((state) => {
                // Retire the report only after confirmed delivery: the pending notice and
                // its reported keys are durable together.
                state.archiveReported.push(...fresh);
                if (chatId !== undefined) {
                    state.pendingNotices.push({ id, chatId, text, createdAt: this.now() });
                }
            });
            await this.flushPendingNotices();
        }
        this.options.state.advance();
    }
    outboxGroup(chatId) {
        this.options.outbox.setChatId(chatId);
    }
    async notice(threadId, text, force = false) {
        await this.sendNotice(threadId, text, force);
    }
    async sendNotice(threadId, text, force = false) {
        const bound = this.options.state.state.boundChatId;
        // During a binding-only phase neither group receives bridge notices.
        if (bound === undefined || bound !== this.options.config.chatId)
            return false;
        try {
            await this.options.outbox.send(threadId, text, {
                maxChars: this.options.config.maxTextChars,
                force,
            });
            return true;
        }
        catch (error) {
            this.options.logger.warn(`telegram notice failed: ${messageOf(error)}`);
            return false;
        }
    }
}
function messageOf(error) {
    return error instanceof Error ? error.message : 'unknown error';
}
/**
 * Whether a rejected `sessionController.create` may have reached the Host
 * without an answer. A structured, non-transport error is a definite refusal.
 */
function isCreateOutcomeUnknown(error) {
    if (typeof error !== 'object' || error === null)
        return true;
    const code = error.code;
    if (typeof code !== 'string')
        return false;
    return /^(network|server|aborted|timeout|conflict|gateway\/)/.test(code);
}
/** Whether a failed send may have reached Telegram; only such outcomes are unknown. */
function isSendOutcomeUnknown(error) {
    if (error instanceof TelegramError) {
        return ['network', 'server', 'aborted', 'suspended', 'unknown-creation'].includes(error.code);
    }
    return true;
}
/** The session-query service reports a missing stored session with this code. */
function isMissingStoredSession(error) {
    if (typeof error !== 'object' || error === null)
        return false;
    const code = error.code;
    if (code === 'SESSION_QUERY_SESSION_NOT_FOUND')
        return true;
    const message = error.message;
    return typeof message === 'string' && message.includes('SESSION_QUERY_SESSION_NOT_FOUND');
}
/** Telegram reports restricted members with `is_member`; false means they left. */
function isMemberActive(status, isMember) {
    if (status === 'member' || status === 'administrator' || status === 'creator')
        return true;
    return status === 'restricted' && isMember;
}
