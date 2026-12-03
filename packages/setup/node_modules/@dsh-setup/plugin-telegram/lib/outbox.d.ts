import type { InlineKeyboard, TelegramMessage } from './telegram-client.js';
import { TelegramError } from './telegram-client.js';
/** The client subset the outbox needs. */
export interface OutboxClient {
    sendMessage(chatId: number, text: string, options?: {
        threadId?: number;
        replyMarkup?: InlineKeyboard | null;
        replyToMessageId?: number;
        parseMode?: 'HTML';
    }): Promise<TelegramMessage>;
    editMessageText(chatId: number, messageId: number, text: string, options?: {
        replyMarkup?: InlineKeyboard | null;
    }): Promise<boolean>;
    editForumTopic(chatId: number, threadId: number, name: string): Promise<boolean>;
    sendChatAction(chatId: number, threadId?: number): Promise<boolean>;
}
/** Clock and sleep seams keep the rate test fast and deterministic. */
export interface OutboxOptions {
    readonly client: OutboxClient;
    chatId: number;
    readonly minIntervalMs?: number;
    readonly typingIntervalMs?: number;
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly onForbidden?: (error: TelegramError) => void;
    readonly onWarning?: (message: string) => void;
    /** Resolve one missing thread to a replacement, at most once per mapping. */
    readonly onThreadMissing?: (threadId: number) => Promise<number | undefined>;
    /** Delivery gate; when false, queued content is refused until the audience passes. */
    readonly isEnabled?: () => boolean;
    /**
     * The delivery suspension epoch: a change between parts stops the multipart
     * operation even when the gate reopened before the next part.
     */
    readonly deliveryEpoch?: () => number;
}
/** The marker appended when a message is trimmed to the configured cap. */
export declare const TRIM_MARKER = "\n\n[\u2026 trimmed]";
/** Trim text to a character and UTF-16 budget, marking the cut and keeping surrogates whole. */
export declare function trimText(text: string, maxChars: number): string;
/** A definitive send failure after an accepted prefix; the undelivered suffix is carried. */
export declare class PartialSendError extends TelegramError {
    readonly delivered: number;
    readonly remaining: readonly string[];
    readonly name = "PartialSendError";
    constructor(error: TelegramError, delivered: number, remaining: readonly string[]);
}
/** Per-group outbound queue. */
export declare class Outbox {
    private readonly client;
    private readonly minIntervalMs;
    private readonly typingIntervalMs;
    private readonly now;
    private readonly sleep;
    private readonly onForbidden;
    private readonly onWarning;
    private readonly onThreadMissing;
    private readonly isEnabled;
    private readonly deliveryEpoch;
    private chatId;
    private generation;
    private closed;
    private queue;
    private running;
    /** One while a queued job is executing, so a repair reserves in place. */
    private inJob;
    private waiters;
    private nextAllowedAt;
    private editToken;
    private editSeq;
    private readonly editJobs;
    private readonly pendingEdits;
    private readonly scheduledEdits;
    private readonly lastTypingAt;
    private typingToken;
    /** Active typing turns keyed by session (one refresher per turn). */
    private readonly typingTurns;
    /** At most one queued typing action per turn key (value is its job token). */
    private readonly typingPending;
    private typingEpoch;
    constructor(options: OutboxOptions);
    /** Switch groups; jobs enqueued for the old group are dropped. */
    setChatId(chatId: number): void;
    /**
     * Retire this instance: close the gate, drop queued jobs, and invalidate every
     * retry so no send can reach the old group after a profile reload.
     */
    dispose(): void;
    /** The group currently served. */
    get groupId(): number;
    /** Whether the delivery gate is open; a message refused here must not be queued. */
    get deliveryEnabled(): boolean;
    /** Publish a Telegram retry_after deadline to the shared group queue. */
    deferGroup(retryAfterMs: number): void;
    /**
     * Reserve one group slot for topic creation. An ordinary creation waits its
     * FIFO turn so it never overtakes queued sends; a repair already running in a
     * job reserves its next slot in place instead of enqueueing behind itself.
     */
    reserveSlot(): Promise<void>;
    /** A missing-thread repair may reserve its next slot in place, not behind itself. */
    reserveRepairSlot(): Promise<void>;
    /** Send one new message, trimming it to the configured cap. */
    send(threadId: number | undefined, text: string, options?: {
        readonly replyMarkup?: InlineKeyboard | null;
        readonly maxChars?: number;
        readonly force?: boolean;
        /** `html` renders assistant Markdown; `quote` escapes owner text into one quote. */
        readonly format?: 'html' | 'quote';
    }): Promise<void>;
    /** Send one new message and return Telegram's message identity. */
    sendMessage(threadId: number | undefined, text: string, options?: {
        readonly replyMarkup?: InlineKeyboard | null;
        readonly maxChars?: number;
        readonly force?: boolean;
        /** `html` renders assistant Markdown; `quote` escapes owner text into one quote. */
        readonly format?: 'html' | 'quote';
        /** Rechecked at dispatch: a decided/retired copy must not receive the send. */
        readonly shouldRun?: () => boolean;
        /** Persist a repaired destination before the redirected send dispatches. */
        readonly onRepairedThread?: (threadId: number) => void;
    }): Promise<TelegramMessage>;
    /**
     * Send one new message whose topic is resolved when the job actually runs, so
     * a quiet rename that repaired a missing thread is visible to the completion.
     * Text over the cap is sent as ordered parts, each its own group slot, unless
     * `single` trims it to one marked message. An undefined resolution cancels
     * instead of misrouting.
     * @returns how many parts Telegram accepted; a failure after an accepted
     * prefix reports the count instead of replaying it.
     */
    sendResolved(resolveThread: () => number | undefined, text: string, options?: {
        readonly replyMarkup?: InlineKeyboard | null;
        readonly maxChars?: number;
        readonly force?: boolean;
        /** `html` renders assistant Markdown; `quote` escapes owner text into one quote. */
        readonly format?: 'html' | 'quote';
        readonly single?: boolean;
        readonly shouldRun?: () => boolean;
        readonly onRepairedThread?: (threadId: number) => void;
    }): Promise<number>;
    /** Edit one message through the same gate, group budget, and trimming rule. */
    editMessage(messageId: number, text: string, options?: {
        readonly replyMarkup?: InlineKeyboard | null;
        readonly maxChars?: number;
        readonly force?: boolean;
        /** Rechecked at dispatch so a queued render cannot follow a terminal edit. */
        readonly shouldRun?: () => boolean;
    }): Promise<boolean>;
    /**
     * Queue a quiet topic-name edit; only the latest name per topic is sent.
     * `onSuccess` runs for each name that actually reached Telegram.
     */
    editTopicName(threadId: number, name: string, options?: {
        readonly onSuccess?: () => void;
        readonly onFailure?: () => void;
        /** Rechecked at dispatch, so an archived session receives no ordinary rename. */
        readonly shouldRun?: () => boolean;
    }): void;
    /** Release one edit job's scheduling slot; a rejected job must not block recovery. */
    private finishEditJob;
    /** Show typing once, throttled per topic (direct calls outside a tracked turn). */
    typing(threadId: number | undefined): void;
    /**
     * Keep the typing indicator alive for as long as a turn keeps running. The
     * session key owns one refresher and at most one queued action.
     */
    startTyping(threadId: number | undefined, sessionKey?: string): void;
    /** Stop refreshing typing for one thread (optionally scoped to a session key). */
    stopTyping(threadId: number | undefined, sessionKey?: string): void;
    /** Stop one tracked turn's refresher; its pending queued action is dropped at dispatch. */
    stopTypingSession(sessionKey: string): void;
    /** Move an open turn's typing refresher to a replacement thread. */
    retargetTyping(sessionKey: string, threadId: number): void;
    /** Stop every typing refresher (unload or group switch). */
    stopAllTyping(): void;
    private refreshTyping;
    /** Enqueue at most one typing action per turn key, checked again at dispatch. */
    private queueTyping;
    /** Wait until every queued and running job has settled. */
    idle(): Promise<void>;
    private enqueue;
    private pump;
    /** Reserve one send slot for the group budget, rechecking after every wake. */
    private gate;
    /** Trim the visible text for a single-message send, rendering markup before the cap. */
    private prepare;
    /** Split session text into cap-sized parts; each part is one Telegram send. */
    private prepareParts;
    /** Apply `retry_after` to the shared group deadline. */
    private applyFailurePolicy;
    private sendWithRetry;
    private report;
}
