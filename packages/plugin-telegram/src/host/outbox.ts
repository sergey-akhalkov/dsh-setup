/**
 * One FIFO outbound queue per group: about twenty messages per minute, the
 * short-term per-chat spacing, `retry_after`, coalesced topic-name edits,
 * typing actions, and session-text splitting.
 */
import {
  formatTelegramHtml,
  isParseEntitiesError,
  splitFormattedHtml,
  splitPlainText,
  stripTelegramHtml,
  trimFormattedHtml,
} from './format.js'
import type { InlineKeyboard, TelegramMessage } from './telegram-client.js'
import { TelegramError } from './telegram-client.js'

/** The client subset the outbox needs. */
export interface OutboxClient {
  sendMessage(
    chatId: number,
    text: string,
    options?: {
      threadId?: number
      replyMarkup?: InlineKeyboard | null
      replyToMessageId?: number
      parseMode?: 'HTML'
    },
  ): Promise<TelegramMessage>
  editMessageText(
    chatId: number,
    messageId: number,
    text: string,
    options?: { replyMarkup?: InlineKeyboard | null },
  ): Promise<boolean>
  editForumTopic(chatId: number, threadId: number, name: string): Promise<boolean>
  sendChatAction(chatId: number, threadId?: number): Promise<boolean>
}

/** Clock and sleep seams keep the rate test fast and deterministic. */
export interface OutboxOptions {
  readonly client: OutboxClient
  chatId: number
  readonly minIntervalMs?: number
  readonly typingIntervalMs?: number
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
  readonly onForbidden?: (error: TelegramError) => void
  readonly onWarning?: (message: string) => void
  /** Resolve one missing thread to a replacement, at most once per mapping. */
  readonly onThreadMissing?: (threadId: number) => Promise<number | undefined>
  /** Delivery gate; when false, queued content is refused until the audience passes. */
  readonly isEnabled?: () => boolean
}

/** The marker appended when a message is trimmed to the configured cap. */
export const TRIM_MARKER = '\n\n[… trimmed]'

/** Trim text to a character budget, marking the cut. */
export function trimText(text: string, maxChars: number): string {
  const characters = [...text]
  if (characters.length <= maxChars) return text
  if (maxChars <= 0) return ''
  const marker = maxChars < [...TRIM_MARKER].length ? '…' : TRIM_MARKER
  const room = Math.max(0, maxChars - [...marker].length)
  return `${characters.slice(0, room).join('')}${marker}`
}

interface Job {
  readonly generation: number
  readonly force: boolean
  readonly resolve: (value: unknown) => void
  readonly reject: (error: unknown) => void
  readonly run: () => Promise<unknown>
}

const DEFAULT_MIN_INTERVAL_MS = 3000
const DEFAULT_TYPING_INTERVAL_MS = 5000

/** Per-group outbound queue. */
export class Outbox {
  private readonly client: OutboxClient
  private readonly minIntervalMs: number
  private readonly typingIntervalMs: number
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly onForbidden: ((error: TelegramError) => void) | undefined
  private readonly onWarning: ((message: string) => void) | undefined
  private readonly onThreadMissing: ((threadId: number) => Promise<number | undefined>) | undefined
  private readonly isEnabled: () => boolean

  private chatId: number
  private generation = 0
  private closed = false
  private queue: Job[] = []
  private running = false
  private waiters: (() => void)[] = []
  private nextAllowedAt = 0
  private editToken = 0
  private readonly editJobs = new Map<number, number>()
  private readonly pendingEdits = new Map<
    number,
    { readonly name: string; readonly onSuccess?: () => void; readonly shouldRun?: () => boolean }
  >()
  private readonly scheduledEdits = new Set<number>()
  private readonly lastTypingAt = new Map<number, number>()
  private typingToken = 0
  /** Active typing turns keyed by session (one refresher per turn). */
  private readonly typingTurns = new Map<
    string,
    { threadId: number; timer?: ReturnType<typeof setInterval> }
  >()
  /** At most one queued typing action per turn key (value is its job token). */
  private readonly typingPending = new Map<string, number>()
  private typingEpoch = 0

  constructor(options: OutboxOptions) {
    this.client = options.client
    this.chatId = options.chatId
    this.minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS
    this.typingIntervalMs = options.typingIntervalMs ?? DEFAULT_TYPING_INTERVAL_MS
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.onForbidden = options.onForbidden
    this.onWarning = options.onWarning
    this.onThreadMissing = options.onThreadMissing
    this.isEnabled = options.isEnabled ?? (() => true)
  }

  /** Switch groups; jobs enqueued for the old group are dropped. */
  setChatId(chatId: number): void {
    this.chatId = chatId
    this.generation += 1
    this.pendingEdits.clear()
    this.scheduledEdits.clear()
    this.stopAllTyping()
  }

  /**
   * Retire this instance: close the gate, drop queued jobs, and invalidate every
   * retry so no send can reach the old group after a profile reload.
   */
  dispose(): void {
    if (this.closed) return
    this.closed = true
    this.generation += 1
    this.pendingEdits.clear()
    this.scheduledEdits.clear()
    this.editJobs.clear()
    this.stopAllTyping()
    const queued = this.queue.splice(0)
    for (const job of queued) job.reject(new TelegramError('suspended', 'bridge disposed'))
    if (!this.running && this.waiters.length > 0) {
      const waiters = this.waiters
      this.waiters = []
      for (const resolve of waiters) resolve()
    }
  }

  /** The group currently served. */
  get groupId(): number {
    return this.chatId
  }

  /** Whether the delivery gate is open; a message refused here must not be queued. */
  get deliveryEnabled(): boolean {
    return !this.closed && this.isEnabled()
  }

  /** Publish a Telegram retry_after deadline to the shared group queue. */
  deferGroup(retryAfterMs: number): void {
    this.nextAllowedAt = Math.max(this.nextAllowedAt, this.now() + retryAfterMs)
  }

  /** Reserve one group slot for a caller outside the queue (topic creation). */
  async reserveSlot(): Promise<void> {
    await this.gate()
  }

  /** Send one new message, trimming it to the configured cap. */
  send(
    threadId: number | undefined,
    text: string,
    options: {
      readonly replyMarkup?: InlineKeyboard | null
      readonly maxChars?: number
      readonly force?: boolean
      readonly format?: 'html'
    } = {},
  ): Promise<void> {
    return this.sendMessage(threadId, text, options).then(() => undefined)
  }

  /** Send one new message and return Telegram's message identity. */
  sendMessage(
    threadId: number | undefined,
    text: string,
    options: {
      readonly replyMarkup?: InlineKeyboard | null
      readonly maxChars?: number
      readonly force?: boolean
      readonly format?: 'html'
    } = {},
  ): Promise<TelegramMessage> {
    const parseHtml = options.format === 'html'
    const prepared = this.prepare(text, options.maxChars ?? 3500, parseHtml)
    const generation = this.generation
    const force = options.force === true
    return this.enqueue(async () => {
      const sent = await this.sendWithRetry(
        threadId,
        prepared,
        options.replyMarkup,
        generation,
        force,
        parseHtml,
      )
      if (sent === undefined) {
        throw new TelegramError(
          'suspended',
          'the topic is no longer eligible; the send was cancelled',
        )
      }
      return sent
    }, force)
  }

  /**
   * Send one new message whose topic is resolved when the job actually runs, so
   * a quiet rename that repaired a missing thread is visible to the completion.
   * Text over the cap is sent as ordered parts, each its own group slot, unless
   * `single` trims it to one marked message. An undefined resolution cancels
   * instead of misrouting.
   * @returns how many parts Telegram accepted; a failure after an accepted
   * prefix reports the count instead of replaying it.
   */
  sendResolved(
    resolveThread: () => number | undefined,
    text: string,
    options: {
      readonly replyMarkup?: InlineKeyboard | null
      readonly maxChars?: number
      readonly force?: boolean
      readonly format?: 'html'
      readonly single?: boolean
    } = {},
  ): Promise<number> {
    const parseHtml = options.format === 'html'
    const maxChars = options.maxChars ?? 3500
    let prepared: string[]
    if (options.single === true) {
      const one = this.prepare(text, maxChars, parseHtml)
      prepared = one === '' ? [] : [one]
    } else {
      prepared = this.prepareParts(text, maxChars, parseHtml)
    }
    const generation = this.generation
    const force = options.force === true
    return this.enqueue(async () => {
      if (prepared.length === 0) return 0
      const threadId = resolveThread()
      if (threadId === undefined) return 0
      let delivered = 0
      for (const [index, part] of prepared.entries()) {
        // The pump reserves the first slot; every later part reserves its own.
        if (index > 0) await this.gate()
        const last = index === prepared.length - 1
        let sent: TelegramMessage | undefined
        try {
          sent = await this.sendWithRetry(
            threadId,
            part,
            last ? options.replyMarkup : undefined,
            generation,
            force,
            parseHtml,
            resolveThread,
          )
        } catch (error) {
          // An accepted prefix stands: never resend it from a later recovery.
          if (delivered > 0) {
            this.onWarning?.(
              `message delivery stopped after ${String(delivered)} accepted part(s): ${
                error instanceof Error ? error.message : String(error)
              }`,
            )
            return delivered
          }
          throw error
        }
        if (sent === undefined) return delivered
        delivered += 1
      }
      return delivered
    }, force)
  }

  /** Edit one message through the same gate, group budget, and trimming rule. */
  editMessage(
    messageId: number,
    text: string,
    options: {
      readonly replyMarkup?: InlineKeyboard | null
      readonly maxChars?: number
      readonly force?: boolean
      /** Rechecked at dispatch so a queued render cannot follow a terminal edit. */
      readonly shouldRun?: () => boolean
    } = {},
  ): Promise<boolean> {
    const trimmed = trimText(text, options.maxChars ?? 3500)
    const generation = this.generation
    const force = options.force === true
    return this.enqueue(async () => {
      if (this.closed || generation !== this.generation) return false
      if (options.shouldRun !== undefined && !options.shouldRun()) return false
      if (!force && !this.isEnabled()) {
        throw new TelegramError('suspended', 'delivery is suspended')
      }
      try {
        return await this.client.editMessageText(this.chatId, messageId, trimmed, {
          ...(options.replyMarkup === undefined ? {} : { replyMarkup: options.replyMarkup }),
        })
      } catch (error) {
        this.applyFailurePolicy(error)
        throw error
      }
    }, force)
  }

  /**
   * Queue a quiet topic-name edit; only the latest name per topic is sent.
   * `onSuccess` runs for each name that actually reached Telegram.
   */
  editTopicName(
    threadId: number,
    name: string,
    options: {
      readonly onSuccess?: () => void
      /** Rechecked at dispatch, so an archived session receives no ordinary rename. */
      readonly shouldRun?: () => boolean
    } = {},
  ): void {
    if (this.closed || !this.isEnabled()) return
    this.pendingEdits.set(threadId, {
      name,
      ...(options.onSuccess === undefined ? {} : { onSuccess: options.onSuccess }),
      ...(options.shouldRun === undefined ? {} : { shouldRun: options.shouldRun }),
    })
    if (this.scheduledEdits.has(threadId)) return
    this.scheduledEdits.add(threadId)
    const token = ++this.editToken
    this.editJobs.set(threadId, token)
    const generation = this.generation
    void this.enqueue(async () => {
      let target = threadId
      try {
        let next = this.pendingEdits.get(target)
        while (next !== undefined) {
          this.pendingEdits.delete(target)
          // Eligibility is rechecked immediately before each ordinary rename.
          if (next.shouldRun !== undefined && !next.shouldRun()) return
          await this.gate()
          // A newer name may have arrived while this job waited for its slot.
          const latest = this.pendingEdits.get(target)
          if (latest !== undefined) {
            this.pendingEdits.delete(target)
            next = latest
          }
          if (next.shouldRun !== undefined && !next.shouldRun()) return
          if (this.closed || generation !== this.generation) return
          if (!this.isEnabled()) return
          try {
            await this.client.editForumTopic(this.chatId, target, next.name)
            // The callback belongs to the name that actually reached Telegram.
            next.onSuccess?.()
          } catch (error) {
            if (
              error instanceof TelegramError &&
              error.code === 'thread-not-found' &&
              this.onThreadMissing !== undefined
            ) {
              const replacement = await this.onThreadMissing(target)
              if (replacement === undefined) {
                this.report(error, 'topic rename')
              } else {
                // Carry the newest queued name to the replacement thread.
                const carried = this.pendingEdits.get(target) ?? next
                this.pendingEdits.delete(target)
                target = replacement
                this.pendingEdits.set(target, carried)
              }
            } else if (error instanceof TelegramError && error.code === 'rate-limited') {
              // Keep the latest pending rename and honor retry_after on the next turn;
              // never overwrite a newer name that arrived while this attempt waited.
              this.applyFailurePolicy(error)
              if (!this.pendingEdits.has(target)) this.pendingEdits.set(target, next)
            } else {
              this.report(error, 'topic rename')
            }
          }
          next = this.pendingEdits.get(target)
        }
      } finally {
        this.finishEditJob(threadId, target, token)
      }
    })
      .catch(() => undefined)
      .finally(() => {
        // A job rejected before it ran never reached the inner finally.
        this.finishEditJob(threadId, threadId, token)
      })
  }

  /** Release one edit job's scheduling slot; a rejected job must not block recovery. */
  private finishEditJob(threadId: number, target: number, token: number): void {
    if (this.editJobs.get(threadId) !== token) return
    this.editJobs.delete(threadId)
    this.scheduledEdits.delete(threadId)
    this.scheduledEdits.delete(target)
    const pending = this.pendingEdits.get(target) ?? this.pendingEdits.get(threadId)
    if (pending === undefined) return
    const key = this.pendingEdits.has(target) ? target : threadId
    this.editTopicName(key, pending.name, {
      ...(pending.onSuccess === undefined ? {} : { onSuccess: pending.onSuccess }),
      ...(pending.shouldRun === undefined ? {} : { shouldRun: pending.shouldRun }),
    })
  }

  /** Show typing once, throttled per topic (direct calls outside a tracked turn). */
  typing(threadId: number | undefined): void {
    if (threadId === undefined) return
    this.queueTyping(
      `direct:${String(threadId)}`,
      threadId,
      () => this.isEnabled(),
      () => threadId,
    )
  }

  /**
   * Keep the typing indicator alive for as long as a turn keeps running. The
   * session key owns one refresher and at most one queued action.
   */
  startTyping(threadId: number | undefined, sessionKey = `thread:${String(threadId)}`): void {
    if (threadId === undefined || !this.isEnabled()) return
    this.stopTypingSession(sessionKey)
    const turn = { threadId } as { threadId: number; timer?: ReturnType<typeof setInterval> }
    // Never schedule at zero when the throttle seam is disabled in tests.
    const interval = this.typingIntervalMs > 0 ? this.typingIntervalMs : 1000
    turn.timer = setInterval(() => this.refreshTyping(sessionKey), interval)
    if (typeof turn.timer === 'object' && 'unref' in turn.timer) turn.timer.unref?.()
    this.typingTurns.set(sessionKey, turn)
    this.refreshTyping(sessionKey)
  }

  /** Stop refreshing typing for one thread (optionally scoped to a session key). */
  stopTyping(threadId: number | undefined, sessionKey?: string): void {
    if (sessionKey !== undefined) {
      this.stopTypingSession(sessionKey)
    } else if (threadId !== undefined) {
      for (const [key, turn] of [...this.typingTurns]) {
        if (turn.threadId === threadId) this.stopTypingSession(key)
      }
    }
    if (threadId !== undefined) this.lastTypingAt.delete(threadId)
  }

  /** Stop one tracked turn's refresher; its pending queued action is dropped at dispatch. */
  stopTypingSession(sessionKey: string): void {
    const turn = this.typingTurns.get(sessionKey)
    if (turn?.timer !== undefined) clearInterval(turn.timer)
    this.typingTurns.delete(sessionKey)
    if (turn !== undefined) this.lastTypingAt.delete(turn.threadId)
  }

  /** Move an open turn's typing refresher to a replacement thread. */
  retargetTyping(sessionKey: string, threadId: number): void {
    const turn = this.typingTurns.get(sessionKey)
    if (turn === undefined) return
    const previous = turn.threadId
    turn.threadId = threadId
    this.lastTypingAt.delete(previous)
    this.lastTypingAt.delete(threadId)
    this.refreshTyping(sessionKey)
  }

  /** Stop every typing refresher (unload or group switch). */
  stopAllTyping(): void {
    for (const turn of this.typingTurns.values()) {
      if (turn.timer !== undefined) clearInterval(turn.timer)
    }
    this.typingTurns.clear()
    this.typingPending.clear()
    this.lastTypingAt.clear()
    this.typingEpoch += 1
  }

  private refreshTyping(sessionKey: string): void {
    const turn = this.typingTurns.get(sessionKey)
    if (turn === undefined) return
    this.queueTyping(
      sessionKey,
      turn.threadId,
      () => {
        const active = this.typingTurns.get(sessionKey)
        return active !== undefined && this.isEnabled()
      },
      () => this.typingTurns.get(sessionKey)?.threadId,
    )
  }

  /** Enqueue at most one typing action per turn key, checked again at dispatch. */
  private queueTyping(
    key: string,
    threadId: number,
    isActive: () => boolean,
    resolveThread: () => number | undefined,
  ): void {
    if (this.closed || !this.isEnabled()) return
    const now = this.now()
    const previous = this.lastTypingAt.get(threadId)
    if (previous !== undefined && now - previous < this.typingIntervalMs) return
    if (this.typingPending.has(key)) return
    this.lastTypingAt.set(threadId, now)
    const token = ++this.typingToken
    this.typingPending.set(key, token)
    const epoch = this.typingEpoch
    const release = (): void => {
      // Only this job may clear its own slot; a newer turn keeps its pending one.
      if (this.typingPending.get(key) === token) this.typingPending.delete(key)
    }
    void this.enqueue(async () => {
      try {
        // The turn may have ended, a replacement moved it, or the host unloaded.
        if (this.closed || epoch !== this.typingEpoch || !isActive()) return
        if (!this.isEnabled()) return
        const target = resolveThread()
        if (target === undefined) return
        await this.client.sendChatAction(this.chatId, target)
      } catch (error) {
        this.report(error, 'typing action')
      } finally {
        release()
      }
    })
      .catch(() => undefined)
      .finally(release)
  }

  /** Wait until every queued and running job has settled. */
  async idle(): Promise<void> {
    if (!this.running && this.queue.length === 0) return
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve)
    })
  }

  private enqueue<T>(run: () => Promise<T>, force = false): Promise<T> {
    if (this.closed) return Promise.reject(new TelegramError('suspended', 'bridge disposed'))
    return new Promise<T>((resolve, reject) => {
      this.queue.push({
        generation: this.generation,
        force,
        resolve: (value) => resolve(value as T),
        reject,
        run,
      })
      void this.pump()
    })
  }

  private async pump(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      while (this.queue.length > 0) {
        const job = this.queue.shift()
        if (job === undefined) break
        if (this.closed) {
          job.reject(new TelegramError('suspended', 'bridge disposed'))
          continue
        }
        if (job.generation !== this.generation) {
          job.resolve(undefined)
          continue
        }
        if (!job.force && !this.isEnabled()) {
          job.reject(new TelegramError('suspended', 'delivery is suspended'))
          continue
        }
        await this.gate()
        if (job.generation !== this.generation) {
          job.resolve(undefined)
          continue
        }
        // Suspension can begin while this job waited for its slot.
        if (!job.force && !this.isEnabled()) {
          job.reject(new TelegramError('suspended', 'delivery is suspended'))
          continue
        }
        try {
          const value = await job.run()
          job.resolve(value)
        } catch (error) {
          job.reject(error)
        }
      }
    } finally {
      this.running = false
      if (this.queue.length === 0) {
        const waiters = this.waiters
        this.waiters = []
        for (const resolve of waiters) resolve()
      }
    }
  }

  /** Reserve one send slot for the group budget, rechecking after every wake. */
  private async gate(): Promise<void> {
    for (;;) {
      const wait = this.nextAllowedAt - this.now()
      if (wait <= 0) break
      // A sleep can wake early or a retry_after can move the deadline; recompute.
      await this.sleep(wait)
    }
    this.nextAllowedAt = this.now() + this.minIntervalMs
  }

  /** Trim the visible text for a single-message send, parsing markup first so tags never consume the cap. */
  private prepare(text: string, maxChars: number, parseHtml: boolean): string {
    if (!parseHtml) return trimText(text, maxChars)
    if (maxChars <= 0) return ''
    const marker = maxChars < [...TRIM_MARKER].length ? '…' : TRIM_MARKER
    return trimFormattedHtml(formatTelegramHtml(text), maxChars, marker)
  }

  /** Split session text into cap-sized parts; each part is one Telegram send. */
  private prepareParts(text: string, maxChars: number, parseHtml: boolean): string[] {
    if (maxChars <= 0) return []
    if (!parseHtml) return splitPlainText(text, maxChars)
    return splitFormattedHtml(formatTelegramHtml(text), maxChars)
  }

  /** Apply `retry_after` to the shared group deadline. */
  private applyFailurePolicy(error: unknown): void {
    if (!(error instanceof TelegramError)) return
    if (error.code === 'rate-limited') {
      this.nextAllowedAt = Math.max(this.nextAllowedAt, this.now() + (error.retryAfterMs ?? 1000))
      return
    }
    if (error.code === 'forbidden') this.onForbidden?.(error)
  }

  private async sendWithRetry(
    requestedThreadId: number | undefined,
    text: string,
    markup: InlineKeyboard | null | undefined,
    generation: number,
    force: boolean,
    parseHtml = false,
    revalidate?: () => number | undefined,
  ): Promise<TelegramMessage | undefined> {
    let threadId = requestedThreadId
    let replaced = false
    let attempts = 0
    let parseFallback = false
    for (;;) {
      if (attempts > 0) await this.gate()
      attempts += 1
      // The mapping can be archived or replaced while a retry waits.
      if (revalidate !== undefined) {
        const current = revalidate()
        if (current === undefined) return undefined
        threadId = current
      }
      if (this.closed || generation !== this.generation) {
        throw new TelegramError('suspended', 'the group binding changed; the send was dropped')
      }
      if (!force && !this.isEnabled()) {
        throw new TelegramError('suspended', 'delivery is suspended')
      }
      try {
        return await this.client.sendMessage(this.chatId, text, {
          ...(threadId === undefined ? {} : { threadId }),
          ...(markup === undefined ? {} : { replyMarkup: markup }),
          ...(parseHtml ? { parseMode: 'HTML' as const } : {}),
        })
      } catch (error) {
        if (parseHtml && !parseFallback && isParseEntitiesError(error)) {
          // Telegram rejected the entity markup: resend the visible text once,
          // through the normal group gate so the fallback reserves its own slot.
          parseHtml = false
          parseFallback = true
          text = stripTelegramHtml(text)
          continue
        }
        if (error instanceof TelegramError && error.code === 'rate-limited') {
          this.applyFailurePolicy(error)
          continue
        }
        if (
          error instanceof TelegramError &&
          error.code === 'thread-not-found' &&
          !replaced &&
          threadId !== undefined &&
          this.onThreadMissing !== undefined
        ) {
          replaced = true
          const replacement = await this.onThreadMissing(threadId)
          if (replacement !== undefined) {
            threadId = replacement
            continue
          }
          // A repair that closed delivery (the mapping was archived meanwhile)
          // cancels the send; a still-eligible mapping keeps the failure.
          if (revalidate !== undefined && revalidate() === undefined) return undefined
        }
        this.applyFailurePolicy(error)
        throw error
      }
    }
  }

  private report(error: unknown, action: string): void {
    if (error instanceof TelegramError) {
      // Even a discarded typing job or rename must pace every queued operation.
      if (error.code === 'rate-limited') this.applyFailurePolicy(error)
      if (error.code === 'forbidden') {
        this.onForbidden?.(error)
        return
      }
    }
    this.onWarning?.(`${action} failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}
