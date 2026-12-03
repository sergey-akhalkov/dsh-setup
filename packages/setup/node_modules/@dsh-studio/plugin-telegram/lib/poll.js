/**
 * Outbound-only long polling: one consumer per bot, the stored offset, drain
 * before poll, 409/429/network backoff, a stop on 401, and cancellation of the
 * in-flight request on unload.
 */
import { TelegramError } from './telegram-client.js';
/** Telegram retains updates for at most 24 hours. */
export const UPDATE_RETENTION_MS = 24 * 60 * 60 * 1000;
/** Backoff bounds for a conflict or a transient failure. */
export const CONFLICT_BACKOFF_MS = 5000;
export const MAX_BACKOFF_MS = 60_000;
/** The polling lifecycle. */
export class PollLoop {
    options;
    controller;
    running = false;
    stopped = false;
    conflictAttempt = 0;
    stalledAttempts = 0;
    lastSuccessAt;
    now;
    sleep;
    random;
    constructor(options) {
        this.options = options;
        this.now = options.now ?? Date.now;
        this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
        this.random = options.random ?? Math.random;
    }
    /** Start polling; a second start while running is ignored. */
    start() {
        if (this.running)
            return;
        this.running = true;
        this.stopped = false;
        void this.run();
    }
    /** Cancel the in-flight poll and stop the loop. */
    stop() {
        this.stopped = true;
        this.running = false;
        this.controller?.abort();
        this.controller = undefined;
    }
    /** Whether the loop is polling. */
    get active() {
        return this.running;
    }
    /** One poll iteration, exposed for tests and diagnostics. */
    async runOnce() {
        const controller = new AbortController();
        this.controller = controller;
        try {
            await this.options.drain();
            if (this.stopped)
                return;
            let gapReported = false;
            if (this.gapDetected()) {
                gapReported = true;
                this.options.onGap?.();
            }
            const offset = this.options.currentOffset();
            const staging = this.options.stagingOffset?.() ?? offset;
            const reset = this.options.shouldResetCursor?.() === true;
            const updates = await this.options.getUpdates(reset ? undefined : staging === 0 ? undefined : staging, this.options.pollTimeoutSec, controller.signal);
            const fetchedAt = this.now();
            const previousSuccess = this.lastSuccessAt;
            this.lastSuccessAt = fetchedAt;
            this.conflictAttempt = 0;
            if (this.stopped)
                return;
            // A fetch that crosses the retention window proves monitoring was interrupted.
            const retention = this.options.retentionMs ?? UPDATE_RETENTION_MS;
            if (!gapReported &&
                previousSuccess !== undefined &&
                fetchedAt - previousSuccess > retention) {
                this.options.onGap?.();
            }
            if (updates.length > 0)
                await this.options.handlePage(updates);
            // Repeated nonempty pages that make no committed progress back off, no
            // matter the page size; a committed advance clears the delay.
            if (updates.length > 0 && this.options.currentOffset() === offset) {
                this.stalledAttempts += 1;
                if (this.stalledAttempts >= 2) {
                    await this.sleep(Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(4, this.stalledAttempts - 2)));
                }
            }
            else {
                this.stalledAttempts = 0;
            }
            // The audience deadline extends from the fetch time, not the drain completion.
            this.options.onSuccess?.(fetchedAt);
        }
        catch (error) {
            if (this.stopped)
                return;
            if (error instanceof TelegramError) {
                if (error.code === 'aborted')
                    return;
                if (error.code === 'unauthorized') {
                    this.stop();
                    this.options.onUnauthorized(error);
                    return;
                }
                if (error.code === 'conflict') {
                    this.conflictAttempt += 1;
                    this.options.onConflict?.(this.conflictAttempt);
                    await this.sleep(this.backoff(this.conflictAttempt));
                    return;
                }
                if (error.code === 'rate-limited') {
                    const wait = error.retryAfterMs ?? 1000;
                    this.options.onRateLimited?.(wait);
                    await this.sleep(wait);
                    return;
                }
            }
            this.options.onTransient?.(error);
            await this.sleep(this.backoff(1));
        }
        finally {
            if (this.controller === controller)
                this.controller = undefined;
        }
    }
    async run() {
        while (!this.stopped) {
            await this.runOnce();
            if (this.stopped)
                break;
        }
        this.running = false;
    }
    /** Detect a poll gap longer than Telegram's update-retention window. */
    gapDetected() {
        if (this.lastSuccessAt === undefined) {
            this.lastSuccessAt = this.now();
            return false;
        }
        const retention = this.options.retentionMs ?? UPDATE_RETENTION_MS;
        return this.now() - this.lastSuccessAt > retention;
    }
    /** Exponential backoff with jitter, bounded. */
    backoff(attempt) {
        const raw = Math.min(MAX_BACKOFF_MS, CONFLICT_BACKOFF_MS * 2 ** Math.max(0, attempt - 1));
        return Math.round(raw * (0.5 + this.random() / 2));
    }
}
