/**
 * One FIFO outbound queue per group: about twenty messages per minute, the
 * short-term per-chat spacing, `retry_after`, coalesced topic-name edits,
 * typing actions, and text trimming.
 */
import type { InlineKeyboard, TelegramMessage } from './telegram-client.js';
import { TelegramError } from './telegram-client.js';
/** The client subset the outbox needs. */
export interface OutboxClient {
    sendMessage(chatId: number, text: string, options?: {
        threadId?: number;
        replyMarkup?: InlineKeyboard | null;
        replyToMessageId?: number;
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
}
/** The marker appended when a message is trimmed to the configured cap. */
export declare const TRIM_MARKER = "\n\n[\u2026 trimmed]";
/** Trim text to a character budget, marking the cut. */
export declare function trimText(text: string, maxChars: number): string;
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
    private chatId;
    private generation;
    private queue;
    private running;
    private waiters;
    private nextAllowedAt;
    private readonly pendingEdits;
    private readonly scheduledEdits;
    private readonly lastTypingAt;
    private readonly typingTimers;
    constructor(options: OutboxOptions);
    /** Switch groups; jobs enqueued for the old group are dropped. */
    setChatId(chatId: number): void;
    /** The group currently served. */
    get groupId(): number;
    /** Send one new message, trimming it to the configured cap. */
    send(threadId: number | undefined, text: string, options?: {
        readonly replyMarkup?: InlineKeyboard | null;
        readonly maxChars?: number;
        readonly force?: boolean;
    }): Promise<void>;
    /** Send one new message and return Telegram's message identity. */
    sendMessage(threadId: number | undefined, text: string, options?: {
        readonly replyMarkup?: InlineKeyboard | null;
        readonly maxChars?: number;
        readonly force?: boolean;
    }): Promise<TelegramMessage>;
    /** Edit one message through the same gate, group budget, and trimming rule. */
    editMessage(messageId: number, text: string, options?: {
        readonly replyMarkup?: InlineKeyboard | null;
        readonly maxChars?: number;
        readonly force?: boolean;
    }): Promise<boolean>;
    /** Queue a quiet topic-name edit; only the latest name per topic is sent. */
    editTopicName(threadId: number, name: string): void;
    /** Show typing once, throttled per topic. */
    typing(threadId: number | undefined): void;
    /** Keep the typing indicator alive for as long as a turn keeps running. */
    startTyping(threadId: number | undefined): void;
    /** Stop refreshing typing and forget its throttle record. */
    stopTyping(threadId: number): void;
    /** Stop every typing refresher (turn end, unload, group switch). */
    stopAllTyping(): void;
    /** Wait until every queued and running job has settled. */
    idle(): Promise<void>;
    private enqueue;
    private pump;
    /** Reserve one send slot for the group budget. */
    private gate;
    /** Apply `retry_after` to the shared group deadline. */
    private applyFailurePolicy;
    private sendWithRetry;
    private report;
}
