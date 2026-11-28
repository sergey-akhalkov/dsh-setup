/**
 * Outbound-only long polling: one consumer per bot, the stored offset, drain
 * before poll, 409/429/network backoff, a stop on 401, and cancellation of the
 * in-flight request on unload.
 */

import type { TelegramUpdate } from './telegram-client.js'
import { TelegramError } from './telegram-client.js'

/** Telegram retains updates for at most 24 hours. */
export const UPDATE_RETENTION_MS = 24 * 60 * 60 * 1000

/** Backoff bounds for a conflict or a transient failure. */
export const CONFLICT_BACKOFF_MS = 5000
export const MAX_BACKOFF_MS = 60_000

/** The bridge actions polling needs. */
export interface PollLoopOptions {
  readonly getUpdates: (
    offset: number | undefined,
    timeoutSec: number,
    signal: AbortSignal,
  ) => Promise<TelegramUpdate[]>
  readonly currentOffset: () => number
  /** Stage the page durably and run the drain before the next poll. */
  readonly handlePage: (updates: readonly TelegramUpdate[]) => Promise<void>
  /** Run the journal drain before polling. */
  readonly drain: () => Promise<void>
  readonly pollTimeoutSec: number
  readonly onUnauthorized: (error: TelegramError) => void
  readonly onConflict?: (attempt: number) => void
  readonly onRateLimited?: (retryAfterMs: number) => void
  readonly onTransient?: (error: unknown) => void
  readonly onGap?: () => void
  readonly onSuccess?: () => void
  readonly retentionMs?: number
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly random?: () => number
  readonly warn?: (message: string) => void
}

/** The polling lifecycle. */
export class PollLoop {
  private controller: AbortController | undefined
  private running = false
  private stopped = false
  private conflictAttempt = 0
  private lastSuccessAt: number | undefined
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly random: () => number

  constructor(private readonly options: PollLoopOptions) {
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.random = options.random ?? Math.random
  }

  /** Start polling; a second start while running is ignored. */
  start(): void {
    if (this.running) return
    this.running = true
    this.stopped = false
    void this.run()
  }

  /** Cancel the in-flight poll and stop the loop. */
  stop(): void {
    this.stopped = true
    this.running = false
    this.controller?.abort()
    this.controller = undefined
  }

  /** Whether the loop is polling. */
  get active(): boolean {
    return this.running
  }

  /** One poll iteration, exposed for tests and diagnostics. */
  async runOnce(): Promise<void> {
    const controller = new AbortController()
    this.controller = controller
    try {
      await this.options.drain()
      if (this.stopped) return
      if (this.gapDetected()) this.options.onGap?.()
      const offset = this.options.currentOffset()
      const updates = await this.options.getUpdates(
        offset === 0 ? undefined : offset,
        this.options.pollTimeoutSec,
        controller.signal,
      )
      this.lastSuccessAt = this.now()
      this.conflictAttempt = 0
      if (this.stopped) return
      if (updates.length > 0) await this.options.handlePage(updates)
      this.options.onSuccess?.()
    } catch (error) {
      if (this.stopped) return
      if (error instanceof TelegramError) {
        if (error.code === 'aborted') return
        if (error.code === 'unauthorized') {
          this.stop()
          this.options.onUnauthorized(error)
          return
        }
        if (error.code === 'conflict') {
          this.conflictAttempt += 1
          this.options.onConflict?.(this.conflictAttempt)
          await this.sleep(this.backoff(this.conflictAttempt))
          return
        }
        if (error.code === 'rate-limited') {
          const wait = error.retryAfterMs ?? 1000
          this.options.onRateLimited?.(wait)
          await this.sleep(wait)
          return
        }
      }
      this.options.onTransient?.(error)
      await this.sleep(this.backoff(1))
    } finally {
      if (this.controller === controller) this.controller = undefined
    }
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      await this.runOnce()
      if (this.stopped) break
    }
    this.running = false
  }

  /** Detect a poll gap longer than Telegram's update-retention window. */
  private gapDetected(): boolean {
    if (this.lastSuccessAt === undefined) {
      this.lastSuccessAt = this.now()
      return false
    }
    const retention = this.options.retentionMs ?? UPDATE_RETENTION_MS
    return this.now() - this.lastSuccessAt > retention
  }

  /** Exponential backoff with jitter, bounded. */
  private backoff(attempt: number): number {
    const raw = Math.min(MAX_BACKOFF_MS, CONFLICT_BACKOFF_MS * 2 ** Math.max(0, attempt - 1))
    return Math.round(raw * (0.5 + this.random() / 2))
  }
}
