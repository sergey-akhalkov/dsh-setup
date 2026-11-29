/**
 * One FIFO outbound queue per group: about twenty messages per minute, the
 * short-term per-chat spacing, `retry_after`, coalesced topic-name edits,
 * typing actions, and text trimming.
 */
import type { InlineKeyboard, TelegramMessage } from './telegram-client.js'
import { TelegramError } from './telegram-client.js'

/** The client subset the outbox needs. */
export interface OutboxClient {
  sendMessage(
    chatId: number,
    text: string,
    options?: { threadId?: number; replyMarkup?: InlineKeyboard | null; replyToMessageId?: number },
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
  private queue: Job[] = []
  private running = false
  private waiters: (() => void)[] = []
  private nextAllowedAt = 0
  private readonly pendingEdits = new Map<number, string>()
  private readonly scheduledEdits = new Set<number>()
  private readonly lastTypingAt = new Map<number, number>()
  private readonly typingTimers = new Map<number, ReturnType<typeof setInterval>>()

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

  /** The group currently served. */
  get groupId(): number {
    return this.chatId
  }

  /** Send one new message, trimming it to the configured cap. */
  send(
    threadId: number | undefined,
    text: string,
    options: {
      readonly replyMarkup?: InlineKeyboard | null
      readonly maxChars?: number
      readonly force?: boolean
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
    } = {},
  ): Promise<TelegramMessage> {
    const trimmed = trimText(text, options.maxChars ?? 3500)
    const generation = this.generation
    const force = options.force === true
    return this.enqueue(
      async () =>
        await this.sendWithRetry(threadId, trimmed, options.replyMarkup, generation, force),
      force,
    )
  }

  /** Edit one message through the same gate, group budget, and trimming rule. */
  editMessage(
    messageId: number,
    text: string,
    options: {
      readonly replyMarkup?: InlineKeyboard | null
      readonly maxChars?: number
      readonly force?: boolean
    } = {},
  ): Promise<boolean> {
    const trimmed = trimText(text, options.maxChars ?? 3500)
    const generation = this.generation
    const force = options.force === true
    return this.enqueue(async () => {
      if (generation !== this.generation) return false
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

  /** Queue a quiet topic-name edit; only the latest name per topic is sent. */
  editTopicName(threadId: number, name: string): void {
    if (!this.isEnabled()) return
    this.pendingEdits.set(threadId, name)
    if (this.scheduledEdits.has(threadId)) return
    this.scheduledEdits.add(threadId)
    const generation = this.generation
    void this.enqueue(async () => {
      let target = threadId
      try {
        let next = this.pendingEdits.get(target)
        while (next !== undefined) {
          this.pendingEdits.delete(target)
          await this.gate()
          if (generation !== this.generation) return
          if (!this.isEnabled()) return
          try {
            await this.client.editForumTopic(this.chatId, target, next)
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
                target = replacement
                this.pendingEdits.set(target, next)
              }
            } else if (error instanceof TelegramError && error.code === 'rate-limited') {
              // Keep the latest pending rename and honor retry_after on the next turn.
              this.applyFailurePolicy(error)
              this.pendingEdits.set(target, next)
            } else {
              this.report(error, 'topic rename')
            }
          }
          next = this.pendingEdits.get(target)
        }
      } finally {
        this.scheduledEdits.delete(threadId)
        this.scheduledEdits.delete(target)
        // An edit that arrived after the last loop check still has to go out.
        const pending = this.pendingEdits.get(target)
        if (pending !== undefined) this.editTopicName(target, pending)
      }
    }).catch(() => undefined)
  }

  /** Show typing once, throttled per topic. */
  typing(threadId: number | undefined): void {
    if (threadId === undefined || !this.isEnabled()) return
    const now = this.now()
    const previous = this.lastTypingAt.get(threadId)
    if (previous !== undefined && now - previous < this.typingIntervalMs) return
    this.lastTypingAt.set(threadId, now)
    void this.enqueue(async () => {
      try {
        await this.client.sendChatAction(this.chatId, threadId)
      } catch (error) {
        this.report(error, 'typing action')
      }
    }).catch(() => undefined)
  }

  /** Keep the typing indicator alive for as long as a turn keeps running. */
  startTyping(threadId: number | undefined): void {
    if (threadId === undefined || !this.isEnabled()) return
    this.stopTyping(threadId)
    this.typing(threadId)
    // Never schedule at zero when the throttle seam is disabled in tests.
    const interval = this.typingIntervalMs > 0 ? this.typingIntervalMs : 1000
    const timer = setInterval(() => this.typing(threadId), interval)
    if (typeof timer === 'object' && 'unref' in timer) timer.unref?.()
    this.typingTimers.set(threadId, timer)
  }

  /** Stop refreshing typing and forget its throttle record. */
  stopTyping(threadId: number): void {
    const timer = this.typingTimers.get(threadId)
    if (timer !== undefined) clearInterval(timer)
    this.typingTimers.delete(threadId)
    this.lastTypingAt.delete(threadId)
  }

  /** Stop every typing refresher (turn end, unload, group switch). */
  stopAllTyping(): void {
    for (const timer of this.typingTimers.values()) clearInterval(timer)
    this.typingTimers.clear()
    this.lastTypingAt.clear()
  }

  /** Wait until every queued and running job has settled. */
  async idle(): Promise<void> {
    if (!this.running && this.queue.length === 0) return
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve)
    })
  }

  private enqueue<T>(run: () => Promise<T>, force = false): Promise<T> {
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

  /** Reserve one send slot for the group budget. */
  private async gate(): Promise<void> {
    const wait = this.nextAllowedAt - this.now()
    if (wait > 0) await this.sleep(wait)
    this.nextAllowedAt = this.now() + this.minIntervalMs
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
  ): Promise<TelegramMessage> {
    let threadId = requestedThreadId
    let replaced = false
    let attempts = 0
    for (;;) {
      if (attempts > 0) await this.gate()
      attempts += 1
      if (generation !== this.generation) {
        throw new TelegramError('suspended', 'the group binding changed; the send was dropped')
      }
      if (!force && !this.isEnabled()) {
        throw new TelegramError('suspended', 'delivery is suspended')
      }
      try {
        return await this.client.sendMessage(this.chatId, text, {
          ...(threadId === undefined ? {} : { threadId }),
          ...(markup === undefined ? {} : { replyMarkup: markup }),
        })
      } catch (error) {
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
        }
        this.applyFailurePolicy(error)
        throw error
      }
    }
  }

  private report(error: unknown, action: string): void {
    if (error instanceof TelegramError && error.code === 'forbidden') {
      this.onForbidden?.(error)
      return
    }
    this.onWarning?.(`${action} failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}
