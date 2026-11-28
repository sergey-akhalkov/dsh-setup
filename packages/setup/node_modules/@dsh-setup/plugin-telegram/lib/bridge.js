/**
 * The bridge orchestrator: identity, binding and audience gate, archive
 * reconciliation, durable page staging and drain, command/callback execution,
 * topic lifecycle, membership monitoring, and the polling lifecycle.
 */
import { isValidPromptText } from './journal.js';
import { OUTCOME } from './outcome.js';
import { PollLoop } from './poll.js';
import { classifyCallback, classifyMessage, renderPanel } from './router.js';
import { openTurnOf } from './surfaces.js';
/** One bridge instance owns one bot and one private group. */
export class Bridge {
    options;
    stats = { foreignSenders: 0, foreignChats: 0, ignored: 0 };
    now;
    poll;
    botId;
    started = false;
    stopped = false;
    mode = 'inactive';
    hadTransient = false;
    lastSuspensionNotice;
    constructor(options) {
        this.options = options;
        this.now = options.now ?? Date.now;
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
        try {
            const me = await this.options.client.getMe();
            this.botId = me.id;
            const identity = this.options.state.confirmIdentity(me.id, this.options.config.ownerId);
            if (identity.reset) {
                this.options.logger.info(`telegram bridge: ${identity.reason ?? 'identity changed'}; routing reset`);
            }
        }
        catch (error) {
            this.options.logger.warn(`telegram bridge: bot identity check failed; no polling (${messageOf(error)})`);
            return;
        }
        this.options.questions.reconcileExpiry();
        const bound = this.options.state.state.boundChatId;
        if (bound === this.options.config.chatId) {
            this.outboxGroup(bound);
            this.mode = 'active';
            const verified = await this.verifyAudience();
            if (verified) {
                await this.reconcileArchives();
                await this.options.topics.runRecordedRetries();
                await this.drain();
            }
        }
        else {
            this.mode = 'binding-only';
            if (bound !== undefined)
                this.outboxGroup(bound);
            this.options.state.setAudience(false, bound === undefined ? 'not bound' : 'configured chat id changed; rebind required');
        }
        if (this.options.startPolling !== false)
            this.startPolling();
    }
    /** Cancel the in-flight poll on unload. */
    stop() {
        this.stopped = true;
        this.mode = 'stopped';
        this.poll?.stop();
        this.poll = undefined;
    }
    /**
     * Stage every update of one fetched page durably, then drain the contiguous
     * prefix. Staging happens before the first side effect of the page.
     */
    async handleUpdates(updates) {
        if (this.stopped || updates.length === 0)
            return;
        const entries = [];
        for (const update of updates)
            entries.push(this.stage(update));
        this.options.state.stage(entries);
        await this.drain();
    }
    /** Drain the journal and staged commands in order; a retryable prompt stops the prefix. */
    async drain() {
        for (;;) {
            const state = this.options.state.state;
            const entry = state.inbox.find((item) => item.updateId === state.offset);
            if (entry === undefined) {
                const before = state.offset;
                this.options.state.advance();
                if (this.options.state.state.offset === before)
                    return;
                continue;
            }
            if (entry.status === 'settled') {
                this.options.state.advance();
                continue;
            }
            if (entry.kind === 'prompt') {
                if (!this.options.state.isDeliveryEnabled()) {
                    this.options.state.settle(entry.updateId, 'skipped', 'delivery suspended');
                    await this.notice(entry.threadId, OUTCOME.deliverySuspended);
                    this.options.state.advance();
                    continue;
                }
                const result = await this.options.journal.admit(entry);
                if (result.kind === 'delivered') {
                    this.options.state.settle(entry.updateId, 'delivered');
                    this.options.state.advance();
                    continue;
                }
                if (result.kind === 'terminal') {
                    this.options.state.settle(entry.updateId, 'skipped', result.notice);
                    await this.notice(entry.threadId, result.notice);
                    this.options.state.advance();
                    continue;
                }
                this.options.logger.debug(result.notice);
                return;
            }
            try {
                await this.execute(entry);
                this.options.state.settle(entry.updateId, 'delivered');
                this.options.state.advance();
                // A rebind may clear the inbox; still acknowledge the action itself.
                if (this.options.state.state.offset <= entry.updateId) {
                    this.options.state.save((state) => {
                        state.offset = entry.offset;
                        state.uncommittedOffset = Math.max(state.uncommittedOffset, entry.offset);
                    });
                }
            }
            catch (error) {
                this.options.logger.warn(`staged action deferred: ${messageOf(error)}`);
                return;
            }
        }
    }
    /** Verify the owner-and-bot-only audience before delivery. */
    async verifyAudience() {
        const bound = this.options.state.state.boundChatId;
        if (bound === undefined || this.botId === undefined) {
            this.options.state.setAudience(false, 'not bound');
            return false;
        }
        try {
            const count = await this.options.client.getChatMemberCount(bound);
            const owner = await this.options.client.getChatMember(bound, this.options.config.ownerId);
            const bot = await this.options.client.getChatMember(bound, this.botId);
            const ownerPresent = ['member', 'restricted', 'administrator', 'creator'].includes(owner.status);
            const botAdmin = ['administrator', 'creator'].includes(bot.status);
            if (count === 2 && ownerPresent && botAdmin) {
                const wasSuspended = this.options.state.state.deliverySuspended;
                this.options.state.setAudience(true);
                this.lastSuspensionNotice = undefined;
                if (wasSuspended)
                    await this.notice(undefined, OUTCOME.audienceRestored);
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
                this.hadTransient = true;
                this.options.logger.warn(`telegram bridge: poll failed: ${messageOf(error)}`);
            },
            onGap: () => {
                this.options.state.setAudience(false, 'audience verification expired after a poll gap');
                void this.verifyAudience();
            },
            onSuccess: () => {
                if (!this.hadTransient)
                    return;
                this.hadTransient = false;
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
                return { kind: 'command', command: 'start' };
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
                    requestId: `telegram-${String(updateId)}`,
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
    stageMembership(update, kind) {
        const base = {
            updateId: 0,
            offset: 0,
            status: 'staged',
            createdAt: this.now(),
        };
        // The caller stamps the real update id; membership carries no content.
        if (update.chat.id !== this.options.state.state.boundChatId) {
            this.stats.foreignChats += 1;
            return { ...base, kind: 'ignore' };
        }
        return {
            ...base,
            kind: 'command',
            command: 'membership',
            args: {
                membership: kind,
                status: update.new_chat_member.status,
                userId: update.new_chat_member.user.id,
            },
        };
    }
    stopArgs(sessionId) {
        const observed = this.options.observer.openTurn(sessionId);
        if (observed !== undefined)
            return { turn: observed };
        const session = this.options.sessions?.get(sessionId);
        const current = session === undefined ? undefined : openTurnOf(session.snapshotEvents());
        return current === undefined ? {} : { turn: current };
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
                return await this.bindOrResume();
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
    async bindOrResume() {
        const configured = this.options.config.chatId;
        const bound = this.options.state.state.boundChatId;
        if (bound === undefined) {
            this.options.state.bind(configured);
            this.outboxGroup(configured);
            this.mode = 'active';
            await this.verifyAudience();
            return;
        }
        if (bound !== configured) {
            const report = this.options.state.settleForRebind();
            this.outboxGroup(configured);
            this.options.state.bind(configured);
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
        const session = this.options.sessions?.get(sessionId);
        const live = this.options.agents?.get(sessionId);
        const observed = this.options.observer.openTurn(sessionId);
        const current = observed ?? (session === undefined ? undefined : openTurnOf(session.snapshotEvents()));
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
    async executeMembership(entry) {
        const kind = entry.args?.membership;
        const status = entry.args?.status;
        const userId = entry.args?.userId;
        if (typeof status !== 'string' || typeof userId !== 'number')
            return;
        const active = ['member', 'restricted', 'administrator', 'creator'].includes(status);
        if (kind === 'my_chat_member') {
            if (active && status !== 'administrator' && status !== 'creator') {
                await this.suspend(OUTCOME.demoted);
            }
            else if (status === 'administrator' || status === 'creator') {
                await this.verifyAudience();
            }
            return;
        }
        if (typeof this.botId === 'number' && userId === this.botId) {
            if (status === 'administrator' || status === 'creator')
                await this.verifyAudience();
            else
                await this.suspend(OUTCOME.demoted);
            return;
        }
        if (userId === this.options.config.ownerId) {
            if (!active)
                await this.suspend(OUTCOME.ownerMissing);
            else
                await this.verifyAudience();
            return;
        }
        if (active)
            await this.suspend(OUTCOME.extraMember);
        else
            await this.verifyAudience();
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
        return listed.items
            .filter((item) => item.origin !== 'subagent')
            .map((item) => {
            const topic = this.options.topics.record(item.sessionId);
            const live = this.options.sessions?.get(item.sessionId);
            const title = (live === undefined ? undefined : this.options.sessionTitle?.get(live)?.title?.trim()) ??
                topic?.title ??
                `Session ${item.sessionId.slice(0, 8)}`;
            return {
                sessionId: item.sessionId,
                title,
                archived: archived.has(item.sessionId) || topic?.archived === true,
                running: item.running === true,
                needsTopicRetry: topic?.status === 'failed',
            };
        });
    }
    /** Reconcile stored topics and journal receipts against the archive registry. */
    async reconcileArchives() {
        const archivedIds = this.options.workspaceRegistry?.archivedSessionIds ?? [];
        if (archivedIds.length === 0)
            return;
        const archived = new Set(archivedIds);
        this.options.observer.reconcileArchived(archivedIds);
        let delivered = 0;
        let skipped = 0;
        for (const entry of [...this.options.state.state.inbox]) {
            if (entry.kind !== 'prompt' || entry.sessionId === undefined)
                continue;
            if (!archived.has(entry.sessionId) || entry.status === 'settled')
                continue;
            this.options.state.settle(entry.updateId, 'skipped', 'session archived before admission');
            await this.notice(entry.threadId, 'This session was archived; its queued prompt was skipped.');
            skipped += 1;
        }
        this.options.state.advance();
        for (const receipt of this.options.state.state.receipts) {
            if (receipt.kind !== 'prompt' || receipt.sessionId === undefined)
                continue;
            if (!archived.has(receipt.sessionId))
                continue;
            if (receipt.outcome === 'delivered')
                delivered += 1;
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
