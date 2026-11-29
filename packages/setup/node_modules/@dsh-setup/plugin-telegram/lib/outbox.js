import { TelegramError } from './telegram-client.js';
/** The marker appended when a message is trimmed to the configured cap. */
export const TRIM_MARKER = '\n\n[… trimmed]';
/** Trim text to a character budget, marking the cut. */
export function trimText(text, maxChars) {
    const characters = [...text];
    if (characters.length <= maxChars)
        return text;
    if (maxChars <= 0)
        return '';
    const marker = maxChars < [...TRIM_MARKER].length ? '…' : TRIM_MARKER;
    const room = Math.max(0, maxChars - [...marker].length);
    return `${characters.slice(0, room).join('')}${marker}`;
}
const DEFAULT_MIN_INTERVAL_MS = 3000;
const DEFAULT_TYPING_INTERVAL_MS = 5000;
/** Per-group outbound queue. */
export class Outbox {
    client;
    minIntervalMs;
    typingIntervalMs;
    now;
    sleep;
    onForbidden;
    onWarning;
    onThreadMissing;
    isEnabled;
    chatId;
    generation = 0;
    queue = [];
    running = false;
    waiters = [];
    nextAllowedAt = 0;
    pendingEdits = new Map();
    scheduledEdits = new Set();
    lastTypingAt = new Map();
    typingTimers = new Map();
    constructor(options) {
        this.client = options.client;
        this.chatId = options.chatId;
        this.minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
        this.typingIntervalMs = options.typingIntervalMs ?? DEFAULT_TYPING_INTERVAL_MS;
        this.now = options.now ?? Date.now;
        this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
        this.onForbidden = options.onForbidden;
        this.onWarning = options.onWarning;
        this.onThreadMissing = options.onThreadMissing;
        this.isEnabled = options.isEnabled ?? (() => true);
    }
    /** Switch groups; jobs enqueued for the old group are dropped. */
    setChatId(chatId) {
        this.chatId = chatId;
        this.generation += 1;
        this.pendingEdits.clear();
        this.scheduledEdits.clear();
        this.stopAllTyping();
    }
    /** The group currently served. */
    get groupId() {
        return this.chatId;
    }
    /** Send one new message, trimming it to the configured cap. */
    send(threadId, text, options = {}) {
        return this.sendMessage(threadId, text, options).then(() => undefined);
    }
    /** Send one new message and return Telegram's message identity. */
    sendMessage(threadId, text, options = {}) {
        const trimmed = trimText(text, options.maxChars ?? 3500);
        const generation = this.generation;
        const force = options.force === true;
        return this.enqueue(async () => await this.sendWithRetry(threadId, trimmed, options.replyMarkup, generation, force), force);
    }
    /** Edit one message through the same gate, group budget, and trimming rule. */
    editMessage(messageId, text, options = {}) {
        const trimmed = trimText(text, options.maxChars ?? 3500);
        const generation = this.generation;
        const force = options.force === true;
        return this.enqueue(async () => {
            if (generation !== this.generation)
                return false;
            if (!force && !this.isEnabled()) {
                throw new TelegramError('suspended', 'delivery is suspended');
            }
            try {
                return await this.client.editMessageText(this.chatId, messageId, trimmed, {
                    ...(options.replyMarkup === undefined ? {} : { replyMarkup: options.replyMarkup }),
                });
            }
            catch (error) {
                this.applyFailurePolicy(error);
                throw error;
            }
        }, force);
    }
    /** Queue a quiet topic-name edit; only the latest name per topic is sent. */
    editTopicName(threadId, name) {
        if (!this.isEnabled())
            return;
        this.pendingEdits.set(threadId, name);
        if (this.scheduledEdits.has(threadId))
            return;
        this.scheduledEdits.add(threadId);
        const generation = this.generation;
        void this.enqueue(async () => {
            let target = threadId;
            try {
                let next = this.pendingEdits.get(target);
                while (next !== undefined) {
                    this.pendingEdits.delete(target);
                    await this.gate();
                    if (generation !== this.generation)
                        return;
                    if (!this.isEnabled())
                        return;
                    try {
                        await this.client.editForumTopic(this.chatId, target, next);
                    }
                    catch (error) {
                        if (error instanceof TelegramError &&
                            error.code === 'thread-not-found' &&
                            this.onThreadMissing !== undefined) {
                            const replacement = await this.onThreadMissing(target);
                            if (replacement === undefined) {
                                this.report(error, 'topic rename');
                            }
                            else {
                                target = replacement;
                                this.pendingEdits.set(target, next);
                            }
                        }
                        else if (error instanceof TelegramError && error.code === 'rate-limited') {
                            // Keep the latest pending rename and honor retry_after on the next turn.
                            this.applyFailurePolicy(error);
                            this.pendingEdits.set(target, next);
                        }
                        else {
                            this.report(error, 'topic rename');
                        }
                    }
                    next = this.pendingEdits.get(target);
                }
            }
            finally {
                this.scheduledEdits.delete(threadId);
                this.scheduledEdits.delete(target);
                // An edit that arrived after the last loop check still has to go out.
                const pending = this.pendingEdits.get(target);
                if (pending !== undefined)
                    this.editTopicName(target, pending);
            }
        }).catch(() => undefined);
    }
    /** Show typing once, throttled per topic. */
    typing(threadId) {
        if (threadId === undefined || !this.isEnabled())
            return;
        const now = this.now();
        const previous = this.lastTypingAt.get(threadId);
        if (previous !== undefined && now - previous < this.typingIntervalMs)
            return;
        this.lastTypingAt.set(threadId, now);
        void this.enqueue(async () => {
            try {
                await this.client.sendChatAction(this.chatId, threadId);
            }
            catch (error) {
                this.report(error, 'typing action');
            }
        }).catch(() => undefined);
    }
    /** Keep the typing indicator alive for as long as a turn keeps running. */
    startTyping(threadId) {
        if (threadId === undefined || !this.isEnabled())
            return;
        this.stopTyping(threadId);
        this.typing(threadId);
        // Never schedule at zero when the throttle seam is disabled in tests.
        const interval = this.typingIntervalMs > 0 ? this.typingIntervalMs : 1000;
        const timer = setInterval(() => this.typing(threadId), interval);
        if (typeof timer === 'object' && 'unref' in timer)
            timer.unref?.();
        this.typingTimers.set(threadId, timer);
    }
    /** Stop refreshing typing and forget its throttle record. */
    stopTyping(threadId) {
        const timer = this.typingTimers.get(threadId);
        if (timer !== undefined)
            clearInterval(timer);
        this.typingTimers.delete(threadId);
        this.lastTypingAt.delete(threadId);
    }
    /** Stop every typing refresher (turn end, unload, group switch). */
    stopAllTyping() {
        for (const timer of this.typingTimers.values())
            clearInterval(timer);
        this.typingTimers.clear();
        this.lastTypingAt.clear();
    }
    /** Wait until every queued and running job has settled. */
    async idle() {
        if (!this.running && this.queue.length === 0)
            return;
        await new Promise((resolve) => {
            this.waiters.push(resolve);
        });
    }
    enqueue(run, force = false) {
        return new Promise((resolve, reject) => {
            this.queue.push({
                generation: this.generation,
                force,
                resolve: (value) => resolve(value),
                reject,
                run,
            });
            void this.pump();
        });
    }
    async pump() {
        if (this.running)
            return;
        this.running = true;
        try {
            while (this.queue.length > 0) {
                const job = this.queue.shift();
                if (job === undefined)
                    break;
                if (job.generation !== this.generation) {
                    job.resolve(undefined);
                    continue;
                }
                if (!job.force && !this.isEnabled()) {
                    job.reject(new TelegramError('suspended', 'delivery is suspended'));
                    continue;
                }
                await this.gate();
                if (job.generation !== this.generation) {
                    job.resolve(undefined);
                    continue;
                }
                // Suspension can begin while this job waited for its slot.
                if (!job.force && !this.isEnabled()) {
                    job.reject(new TelegramError('suspended', 'delivery is suspended'));
                    continue;
                }
                try {
                    const value = await job.run();
                    job.resolve(value);
                }
                catch (error) {
                    job.reject(error);
                }
            }
        }
        finally {
            this.running = false;
            if (this.queue.length === 0) {
                const waiters = this.waiters;
                this.waiters = [];
                for (const resolve of waiters)
                    resolve();
            }
        }
    }
    /** Reserve one send slot for the group budget. */
    async gate() {
        const wait = this.nextAllowedAt - this.now();
        if (wait > 0)
            await this.sleep(wait);
        this.nextAllowedAt = this.now() + this.minIntervalMs;
    }
    /** Apply `retry_after` to the shared group deadline. */
    applyFailurePolicy(error) {
        if (!(error instanceof TelegramError))
            return;
        if (error.code === 'rate-limited') {
            this.nextAllowedAt = Math.max(this.nextAllowedAt, this.now() + (error.retryAfterMs ?? 1000));
            return;
        }
        if (error.code === 'forbidden')
            this.onForbidden?.(error);
    }
    async sendWithRetry(requestedThreadId, text, markup, generation, force) {
        let threadId = requestedThreadId;
        let replaced = false;
        let attempts = 0;
        for (;;) {
            if (attempts > 0)
                await this.gate();
            attempts += 1;
            if (generation !== this.generation) {
                throw new TelegramError('suspended', 'the group binding changed; the send was dropped');
            }
            if (!force && !this.isEnabled()) {
                throw new TelegramError('suspended', 'delivery is suspended');
            }
            try {
                return await this.client.sendMessage(this.chatId, text, {
                    ...(threadId === undefined ? {} : { threadId }),
                    ...(markup === undefined ? {} : { replyMarkup: markup }),
                });
            }
            catch (error) {
                if (error instanceof TelegramError && error.code === 'rate-limited') {
                    this.applyFailurePolicy(error);
                    continue;
                }
                if (error instanceof TelegramError &&
                    error.code === 'thread-not-found' &&
                    !replaced &&
                    threadId !== undefined &&
                    this.onThreadMissing !== undefined) {
                    replaced = true;
                    const replacement = await this.onThreadMissing(threadId);
                    if (replacement !== undefined) {
                        threadId = replacement;
                        continue;
                    }
                }
                this.applyFailurePolicy(error);
                throw error;
            }
        }
    }
    report(error, action) {
        if (error instanceof TelegramError && error.code === 'forbidden') {
            this.onForbidden?.(error);
            return;
        }
        this.onWarning?.(`${action} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
}
