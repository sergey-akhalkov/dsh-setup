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
  const room = Math.max(0, maxChars - [...TRIM_MARKER].length)
  return `${characters.slice(0, room).join('')}${TRIM_MARKER}`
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
    this.lastTypingAt.clear()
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
    return this.enqueue(async () => {
      return await this.sendWithRetry(threadId, trimmed, options.replyMarkup)
    }, options.force === true)
  }

  /** Queue a quiet topic-name edit; only the latest name per topic is sent. */
  editTopicName(threadId: number, name: string): void {
    if (!this.isEnabled()) return
    this.pendingEdits.set(threadId, name)
    if (this.scheduledEdits.has(threadId)) return
    this.scheduledEdits.add(threadId)
    void this.enqueue(async () => {
      try {
        let next = this.pendingEdits.get(threadId)
        while (next !== undefined) {
          this.pendingEdits.delete(threadId)
          try {
            await this.gate()
            await this.client.editForumTopic(this.chatId, threadId, next)
          } catch (error) {
            this.report(error, 'topic rename')
          }
          next = this.pendingEdits.get(threadId)
        }
      } finally {
        this.scheduledEdits.delete(threadId)
        // An edit that arrived after the last loop check still has to go out.
        const pending = this.pendingEdits.get(threadId)
        if (pending !== undefined) this.editTopicName(threadId, pending)
      }
    }).catch(() => undefined)
  }

  /** Show typing while a turn runs, throttled per topic. */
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

  private async sendWithRetry(
    requestedThreadId: number | undefined,
    text: string,
    markup: InlineKeyboard | null | undefined,
  ): Promise<TelegramMessage> {
    let threadId = requestedThreadId
    let replaced = false
    for (;;) {
      try {
        return await this.client.sendMessage(this.chatId, text, {
          ...(threadId === undefined ? {} : { threadId }),
          ...(markup === undefined ? {} : { replyMarkup: markup }),
        })
      } catch (error) {
        if (error instanceof TelegramError && error.code === 'rate-limited') {
          this.nextAllowedAt = Math.max(
            this.nextAllowedAt,
            this.now() + (error.retryAfterMs ?? 1000),
          )
          const wait = this.nextAllowedAt - this.now()
          if (wait > 0) await this.sleep(wait)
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
        if (error instanceof TelegramError && error.code === 'forbidden') {
          this.onForbidden?.(error)
        }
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
