/**
 * Outbound-only long polling: one consumer per bot, the stored offset, drain
 * before poll, 409/429/network backoff, a stop on 401, and cancellation of the
 * in-flight request on unload.
 */
import type { TelegramUpdate } from './telegram-client.js';
import { TelegramError } from './telegram-client.js';
/** Telegram retains updates for at most 24 hours. */
export declare const UPDATE_RETENTION_MS: number;
/** Backoff bounds for a conflict or a transient failure. */
export declare const CONFLICT_BACKOFF_MS = 5000;
export declare const MAX_BACKOFF_MS = 60000;
/** The bridge actions polling needs. */
export interface PollLoopOptions {
    readonly getUpdates: (offset: number | undefined, timeoutSec: number, signal: AbortSignal) => Promise<TelegramUpdate[]>;
    readonly currentOffset: () => number;
    /** The durable staging cursor for fetches; defaults to the committed offset. */
    readonly stagingOffset?: () => number;
    /** True when Telegram may have reset update ids after a quiet interval. */
    readonly shouldResetCursor?: () => boolean;
    /** Stage the page durably and run the drain before the next poll. */
    readonly handlePage: (updates: readonly TelegramUpdate[]) => Promise<void>;
    /** Run the journal drain before polling. */
    readonly drain: () => Promise<void>;
    readonly pollTimeoutSec: number;
    readonly onUnauthorized: (error: TelegramError) => void;
    readonly onConflict?: (attempt: number) => void;
    readonly onRateLimited?: (retryAfterMs: number) => void;
    readonly onTransient?: (error: unknown) => void;
    readonly onGap?: () => void;
    /** Called with the actual successful fetch time, after the page is handled. */
    readonly onSuccess?: (fetchedAt: number) => void;
    readonly retentionMs?: number;
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly random?: () => number;
    readonly warn?: (message: string) => void;
}
/** The polling lifecycle. */
export declare class PollLoop {
    private readonly options;
    private controller;
    private running;
    private stopped;
    private conflictAttempt;
    private stalledAttempts;
    private lastSuccessAt;
    private readonly now;
    private readonly sleep;
    private readonly random;
    constructor(options: PollLoopOptions);
    /** Start polling; a second start while running is ignored. */
    start(): void;
    /** Cancel the in-flight poll and stop the loop. */
    stop(): void;
    /** Whether the loop is polling. */
    get active(): boolean;
    /** One poll iteration, exposed for tests and diagnostics. */
    runOnce(): Promise<void>;
    private run;
    /** Detect a poll gap longer than Telegram's update-retention window. */
    private gapDetected;
    /** Exponential backoff with jitter, bounded. */
    private backoff;
}
