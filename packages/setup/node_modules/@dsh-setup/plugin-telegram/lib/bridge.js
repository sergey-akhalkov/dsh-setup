/**
 * The bridge orchestrator: identity, binding and audience gate, archive
 * reconciliation, durable page staging and drain, command/callback execution,
 * topic lifecycle, membership monitoring, and the polling lifecycle.
 */
import { isValidPromptText } from './journal.js';
import { OUTCOME } from './outcome.js';
import { PollLoop } from './poll.js';
import { classifyCallback, classifyMessage, renderPanel } from './router.js';
import { isRootSession, openTurnOf, requestInEvents } from './surfaces.js';
import { TelegramError, UPDATE_PAGE_LIMIT, } from './telegram-client.js';
/** One bridge instance owns one bot and one private group. */
export class Bridge {
    options;
    stats = { foreignSenders: 0, foreignChats: 0, ignored: 0 };
    now;
    sleep;
    poll;
    botId;
    started = false;
    stopped = false;
    mode = 'inactive';
    draining = false;
    drainAgain = false;
    lastSuspensionNotice;
    /** Offset of the previous stalled full page, to detect repeated re-reads. */
    stalledFullPageOffset;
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
                const wait = Math.min(60_000, 5000 * 2 ** Math.max(0, attempt - 1));
                this.options.logger.warn(`telegram bridge: bot identity check failed (attempt ${String(attempt)}); retrying (${messageOf(error)})`);
                await this.sleep(wait);
                if (this.stopped)
                    return;
            }
        }
        if (botId === undefined || this.stopped)
            return;
        this.botId = botId;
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
        if (bound === this.options.config.chatId) {
            this.outboxGroup(bound);
            this.mode = 'active';
            const verified = await this.verifyAudience();
            if (this.stopped)
                return;
            if (verified) {
                await this.reconcileArchives();
                if (this.stopped)
                    return;
                this.options.topics.retryPendingArchiveRenames();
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
            this.options.state.setAudience(false, bound === undefined ? 'not bound' : 'configured chat id changed; rebind required');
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
        this.poll?.stop();
        this.poll = undefined;
        this.options.outbox.stopAllTyping();
        this.options.journal.stop();
    }
    /**
     * Stage every update of one fetched page durably, apply any restrictive
     * membership change immediately, then drain in Telegram order.
     */
    async handleUpdates(updates) {
        if (this.stopped || updates.length === 0)
            return;
        const offsetBefore = this.options.state.state.offset;
        const entries = [];
        for (const update of updates)
            entries.push(this.stage(update));
        this.options.state.stage(entries);
        await this.applyMembershipPrepass();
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
        this.options.logger.warn('telegram bridge: a full page is stalled; audience monitoring is treated as interrupted');
        this.options.state.setAudience(false, 'audience monitoring stalled on a full page');
        await this.verifyAudience(true);
    }
    /** Drain staged actions in update-id order; a retryable prompt stops the drain. */
    async drain() {
        if (this.draining) {
            this.drainAgain = true;
            return;
        }
        this.draining = true;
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
            const first = state.inbox[0];
            if (first === undefined)
                return;
            if (first.status === 'settled') {
                this.options.state.advance();
                continue;
            }
            if (first.kind === 'prompt') {
                if (!(await this.admitPrompt(first)))
                    return;
                continue;
            }
            if (this.bindingOnlyBlocks(first)) {
                await this.acknowledgeCallback(first);
                this.options.state.settle(first.updateId, 'skipped', 'binding changed');
                this.options.state.advance();
                continue;
            }
            if (first.kind !== 'ignore' && this.stagedEntryArchived(first)) {
                await this.acknowledgeCallback(first);
                this.options.state.settle(first.updateId, 'skipped', 'session archived');
                this.options.state.advance();
                continue;
            }
            try {
                await this.execute(first);
                const present = this.options.state.state.inbox.some((entry) => entry.updateId === first.updateId);
                if (present) {
                    this.options.state.settle(first.updateId, 'delivered');
                    this.options.state.advance();
                }
                else if (this.options.state.state.offset <= first.updateId) {
                    // A rebind cleared the inbox; still acknowledge the action's own offset.
                    this.options.state.save((state) => {
                        state.offset = Math.max(state.offset, first.offset);
                        state.uncommittedOffset = Math.max(state.uncommittedOffset, first.offset);
                    });
                }
            }
            catch (error) {
                this.options.logger.warn(`staged action deferred: ${messageOf(error)}`);
                return;
            }
        }
    }
    /** Try one staged prompt; `false` stops the drain without settling anything. */
    async admitPrompt(entry) {
        if (this.isArchived(entry.sessionId)) {
            // Resolve from durable admission evidence even while delivery is gated; an
            // unverified flush keeps the prompt retryable instead of retiring it.
            const admission = await this.verifyDurableAdmission(entry);
            if (admission === 'unverified') {
                this.options.state.advance();
                return false;
            }
            if (admission === 'delivered') {
                this.options.state.settle(entry.updateId, 'delivered');
            }
            else {
                this.options.state.settle(entry.updateId, 'skipped', 'session archived before admission');
                if (this.options.state.isDeliveryEnabled()) {
                    await this.notice(entry.threadId, 'This session was archived; its queued prompt was skipped.');
                }
            }
            this.options.state.advance();
            return true;
        }
        if (!this.options.state.isDeliveryEnabled()) {
            const bound = this.options.state.state.boundChatId;
            if (bound !== undefined && bound !== this.options.config.chatId) {
                // The configured group changed: resolve the old prompt from durable
                // evidence and retire it, so a full old page cannot deadlock /start.
                const admission = await this.verifyDurableAdmission(entry);
                if (admission === 'delivered') {
                    this.options.state.settle(entry.updateId, 'delivered');
                }
                else {
                    this.options.state.settle(entry.updateId, 'skipped', 'delivery suspended');
                }
                this.options.state.advance();
                return true;
            }
            // Verification pending or unavailable: keep the prompt retryable.
            this.options.state.advance();
            return false;
        }
        const result = await this.options.journal.admit(entry);
        if (result.kind === 'delivered') {
            this.options.state.settle(entry.updateId, 'delivered');
            this.options.state.advance();
            return true;
        }
        if (result.kind === 'terminal') {
            this.options.state.settle(entry.updateId, 'skipped', result.notice);
            await this.notice(entry.threadId, result.notice);
            this.options.state.advance();
            return true;
        }
        this.options.logger.debug(result.notice);
        this.options.state.advance();
        return false;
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
        try {
            const found = await query.inspectSession(sessionId, (session) => requestInEvents(session.snapshotEvents(), requestId));
            return found ? 'delivered' : 'not-admitted';
        }
        catch {
            return 'unverified';
        }
    }
    /** A staged action from the old binding must not dispatch in binding-only mode. */
    bindingOnlyBlocks(entry) {
        const bound = this.options.state.state.boundChatId;
        if (bound === undefined || bound === this.options.config.chatId)
            return false;
        return !(entry.kind === 'command' &&
            entry.command === 'start' &&
            entry.args?.chatId === this.options.config.chatId);
    }
    /** Whether the source topic or target session is archived right before dispatch. */
    stagedEntryArchived(entry) {
        if (entry.threadId !== undefined) {
            const topic = Object.values(this.options.state.state.topics).find((record) => record.threadId === entry.threadId);
            if (topic?.archived === true)
                return true;
        }
        return entry.sessionId !== undefined && this.isArchived(entry.sessionId);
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
        for (const entry of [...this.options.state.state.inbox]) {
            if (entry.status !== 'staged' || entry.kind !== 'command' || entry.command !== 'membership') {
                continue;
            }
            const decision = this.membershipDecision(entry);
            if (decision.suspension !== undefined) {
                await this.suspend(decision.suspension);
                this.options.state.settle(entry.updateId, 'delivered');
                continue;
            }
            if (decision.verify === true) {
                await this.verifyAudience(false);
                this.options.state.settle(entry.updateId, 'delivered');
            }
        }
    }
    /**
     * Verify the owner-and-bot-only audience before delivery. `resume` retries
     * prompts that were retained while verification was pending.
     */
    async verifyAudience(resume = false) {
        const bound = this.options.state.state.boundChatId;
        if (bound === undefined || this.botId === undefined) {
            this.options.state.setAudience(false, 'not bound');
            return false;
        }
        if (bound !== this.options.config.chatId) {
            this.options.state.setAudience(false, 'configured chat id changed; rebind required');
            return false;
        }
        try {
            const count = await this.options.client.getChatMemberCount(bound);
            const owner = await this.options.client.getChatMember(bound, this.options.config.ownerId);
            const bot = await this.options.client.getChatMember(bound, this.botId);
            const ownerPresent = isMemberActive(owner.status, owner.is_member !== false);
            const botAdmin = ['administrator', 'creator'].includes(bot.status);
            if (count === 2 && ownerPresent && botAdmin) {
                const wasSuspended = this.options.state.state.deliverySuspended;
                this.options.state.setAudience(true);
                this.lastSuspensionNotice = undefined;
                this.stalledFullPageOffset = undefined;
                if (wasSuspended)
                    await this.notice(undefined, OUTCOME.audienceRestored);
                // Archive renames deferred while delivery was gated can go out now.
                this.options.topics.retryPendingArchiveRenames();
                if (resume)
                    this.requestDrain();
                return true;
            }
            const reason = count !== 2 ? OUTCOME.extraMember : !ownerPresent ? OUTCOME.ownerMissing : OUTCOME.demoted;
            await this.suspend(reason);
            return false;
        }
        catch (error) {
            this.options.logger.warn(`audience check failed: ${messageOf(error)}`);
            await this.suspend(OUTCOME.audienceFailed);
            return false;
        }
    }
    requestDrain() {
        if (this.draining) {
            this.drainAgain = true;
            return;
        }
        void this.drain();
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
            handlePage: async (updates) => {
                await this.handleUpdates(updates);
            },
            drain: async () => {
                await this.drain();
            },
            pollTimeoutSec: this.options.config.pollTimeoutSec,
            onUnauthorized: (error) => {
                this.options.logger.warn(`telegram bridge: polling stopped: ${error.message}`);
                this.options.state.setAudience(false, 'unauthorized');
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
                // The deadline comes from the successful fetch, never from the later drain.
                this.options.state.refreshAudienceDeadline(fetchedAt);
                void this.options.topics.runRecordedRetries();
            },
            ...(this.options.now === undefined ? {} : { now: this.options.now }),
            ...(this.options.sleep === undefined ? {} : { sleep: this.options.sleep }),
        });
        this.poll.start();
    }
    stage(update) {
        const base = {
            updateId: update.update_id,
            offset: update.update_id + 1,
            status: 'staged',
            createdAt: this.now(),
        };
        if (update.message !== undefined)
            return { ...base, ...this.stageMessage(update.message, update.update_id) };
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
            return {
                ...base,
                kind: 'callback',
                ...(threadId === undefined ? {} : { threadId }),
                ...(query.data === undefined ? {} : { callbackData: query.data }),
                args: { callbackQueryId: query.id },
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
    stageMessage(message, updateId) {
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
            topics: Object.values(this.options.state.state.topics),
        };
        const action = classifyMessage(message, context);
        switch (action.kind) {
            case 'start':
                // The originating chat is journaled so a config change cannot rebind another group.
                return {
                    kind: 'command',
                    command: 'start',
                    args: { chatId: message.chat.id },
                };
            case 'sessions':
                return {
                    kind: 'command',
                    command: 'sessions',
                    ...(message.message_thread_id === undefined
                        ? {}
                        : { threadId: message.message_thread_id }),
                };
            case 'panel':
                return { kind: 'command', command: 'panel' };
            case 'stop':
                return {
                    kind: 'command',
                    command: 'stop',
                    sessionId: action.sessionId,
                    threadId: action.threadId,
                    args: this.stopArgs(action.sessionId),
                };
            case 'reply':
                return {
                    kind: 'command',
                    command: 'reply',
                    threadId: action.threadId,
                    args: {
                        callRef: action.marker.callRef,
                        copyId: action.marker.copyId,
                        text: action.text,
                    },
                };
            case 'prompt':
                if (!isValidPromptText(action.text)) {
                    return { kind: 'ignore', threadId: action.threadId, notice: OUTCOME.promptInvalid };
                }
                return {
                    kind: 'prompt',
                    text: action.text,
                    sessionId: action.sessionId,
                    threadId: action.threadId,
                    // The verified bot id keeps a replacement bot's reused update id distinct.
                    requestId: this.botId === undefined
                        ? `telegram-${String(updateId)}`
                        : `telegram-${String(this.botId)}-${String(updateId)}`,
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
        return {
            kind: 'command',
            command: 'membership',
            args: {
                membership: kind,
                status: update.new_chat_member.status,
                userId: update.new_chat_member.user.id,
                isMember: update.new_chat_member.is_member === false ? 0 : 1,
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
                if (this.options.approvals.decisionOf(callRef) !== undefined) {
                    await this.notice(entry.threadId, OUTCOME.approvalRefused);
                    return;
                }
                await this.options.questions.handleReply(callRef, copyId, text);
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
        switch (action.kind) {
            case 'question':
                await this.options.questions.handleCallback(callbackQueryId, action.callRef, action.copyId, action.questionIndex, action.optionIndex);
                return;
            case 'question-done':
                await this.options.questions.handleDone(callbackQueryId, action.callRef, action.copyId);
                return;
            case 'approval':
                await this.options.approvals.handleCallback(callbackQueryId, action.callRef, action.copyId, action.decision);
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
                await this.sendPanel(entry.threadId);
                return;
            case 'unknown':
                await this.options.client.answerCallbackQuery(callbackQueryId).catch(() => false);
                return;
        }
    }
    async bindOrResume(entry) {
        const configured = this.options.config.chatId;
        // A /start journaled for another chat never authorizes the current configuration.
        if (entry.args?.chatId !== configured) {
            this.options.logger.warn('telegram bridge: a staged /start belongs to another chat; ignored');
            return;
        }
        const bound = this.options.state.state.boundChatId;
        if (bound === undefined) {
            this.options.state.bind(configured);
            // The outbox switches only after the binding write succeeded.
            this.outboxGroup(configured);
            this.mode = 'active';
            await this.verifyAudience();
            return;
        }
        if (bound !== configured) {
            // Resolve every staged old-group prompt from its durable request identity
            // before the one atomic rebind write retires the old routing records.
            const outcomes = new Map();
            for (const staged of [...this.options.state.state.inbox]) {
                if (staged.kind !== 'prompt' || staged.status === 'settled')
                    continue;
                const admission = await this.verifyDurableAdmission(staged);
                outcomes.set(staged.updateId, admission === 'delivered' ? 'delivered' : 'skipped');
            }
            const report = this.options.state.rebind(configured, entry.offset, outcomes);
            this.outboxGroup(configured);
            this.mode = 'active';
            await this.verifyAudience();
            await this.notice(undefined, `${OUTCOME.rebindReport} Delivered: ${String(report.delivered)}, skipped: ${String(report.skipped)}.`);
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
        const kind = entry.args?.membership;
        const status = entry.args?.status;
        const userId = entry.args?.userId;
        if (typeof status !== 'string' || typeof userId !== 'number')
            return {};
        const active = isMemberActive(status, entry.args?.isMember !== 0);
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
            await this.suspend(decision.suspension);
            return;
        }
        if (decision.verify === true)
            await this.verifyAudience(true);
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
        const topic = await this.options.topics.ensure(sessionId, row.title);
        if (topic === undefined || topic.threadId === null) {
            await this.notice(threadId, 'This session has no live topic yet; retry from /sessions.');
            return;
        }
        await this.notice(topic.threadId, OUTCOME.selectionLinked);
    }
    async sendPanel(threadId) {
        if (this.options.controller === undefined) {
            await this.notice(threadId, 'The session service is unavailable.');
            return;
        }
        const rows = await this.rootSessions();
        const panel = renderPanel(rows);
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
            // A cold summary may lack the fork marker; read the stored header instead.
            if (live === undefined && this.options.sessionQuery !== undefined) {
                let root = true;
                try {
                    root = await this.options.sessionQuery.inspectSession(item.sessionId, (session) => isRootSession(session));
                }
                catch {
                    root = true;
                }
                if (!root)
                    continue;
            }
            const topic = this.options.topics.record(item.sessionId);
            const title = (live === undefined ? undefined : this.options.sessionTitle?.get(live)?.title?.trim()) ??
                topic?.title ??
                `Session ${item.sessionId.slice(0, 8)}`;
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
    /** Reconcile stored topics and journal receipts against the archive registry. */
    async reconcileArchives() {
        const archivedIds = this.options.workspaceRegistry?.archivedSessionIds ?? [];
        if (archivedIds.length === 0)
            return;
        const archived = new Set(archivedIds);
        this.options.observer.reconcileArchived(archivedIds);
        for (const entry of [...this.options.state.state.inbox]) {
            if (entry.kind !== 'prompt' || entry.sessionId === undefined)
                continue;
            if (!archived.has(entry.sessionId) || entry.status === 'settled')
                continue;
            const admission = await this.verifyDurableAdmission(entry);
            if (admission === 'unverified')
                continue;
            if (admission === 'delivered') {
                // The flush committed before the crash: report it, never admit it twice.
                this.options.state.settle(entry.updateId, 'delivered');
                continue;
            }
            this.options.state.settle(entry.updateId, 'skipped', 'session archived before admission');
            if (this.options.state.isDeliveryEnabled()) {
                await this.notice(entry.threadId, 'This session was archived; its queued prompt was skipped.');
            }
        }
        this.options.state.advance();
        // Count each retired update once, whether recovered just now or earlier.
        const seen = new Set();
        let delivered = 0;
        let skipped = 0;
        for (const receipt of this.options.state.state.receipts) {
            if (receipt.kind !== 'prompt' || receipt.sessionId === undefined)
                continue;
            if (!archived.has(receipt.sessionId))
                continue;
            if (seen.has(receipt.updateId))
                continue;
            seen.add(receipt.updateId);
            if (receipt.outcome === 'delivered')
                delivered += 1;
            else if (receipt.outcome === 'skipped')
                skipped += 1;
        }
        if (delivered + skipped > 0) {
            await this.notice(undefined, `Archive reconcile: ${String(delivered)} delivered, ${String(skipped)} skipped.`);
        }
    }
    outboxGroup(chatId) {
        this.options.outbox.setChatId(chatId);
    }
    async notice(threadId, text, force = false) {
        const bound = this.options.state.state.boundChatId;
        // During a binding-only phase neither group receives bridge notices.
        if (bound === undefined || bound !== this.options.config.chatId)
            return;
        try {
            await this.options.outbox.send(threadId, text, {
                maxChars: this.options.config.maxTextChars,
                force,
            });
        }
        catch (error) {
            this.options.logger.warn(`telegram notice failed: ${messageOf(error)}`);
        }
    }
}
function messageOf(error) {
    return error instanceof Error ? error.message : 'unknown error';
}
/** Telegram reports restricted members with `is_member`; false means they left. */
function isMemberActive(status, isMember) {
    if (status === 'member' || status === 'administrator' || status === 'creator')
        return true;
    return status === 'restricted' && isMember;
}
