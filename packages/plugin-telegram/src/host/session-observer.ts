/**
 * Root-session observation: topic lifecycle, completion and error
 * notifications, turn tracking for /stop, and archive reconciliation input.
 */
import type { Outbox } from './outbox.js'
import {
  type AssistantTextMessage,
  assistantTextMessageOf,
  assistantTextMessageOfTurn,
  errorMessageOf,
  isRootSession,
  type SessionEventLike,
  type SessionLike,
  turnEndOf,
} from './surfaces.js'
import { TelegramError } from './telegram-client.js'
import { displayTitle } from './title.js'
import type { TopicManager } from './topics.js'

/** Observer seams. */
export interface SessionObserverOptions {
  readonly topics: TopicManager
  readonly outbox: Outbox
  readonly maxTextChars: number
  readonly titleFor: (sessionId: string) => string | undefined
  readonly warn?: (message: string) => void
}

/** The current turn's handled assistant messages, keyed by session. */
interface StreamedTurn {
  readonly turn: number
  /** Identities that reached Telegram. */
  readonly delivered: Set<string>
  /** Identities refused while delivery was suspended; they are never replayed. */
  readonly refused: Set<string>
}

/** Observes root sessions only; subagent and fork children stay silent. */
export class SessionObserver {
  private readonly openTurns = new Map<string, number>()
  private readonly notifiedErrorTurns = new Map<string, number>()
  // shortcut: handled identities live for one live turn; a mid-turn reload can
  // repeat the final text at turn end, upgrade to a durable cursor if that matters.
  private readonly streamed = new Map<string, StreamedTurn>()
  /** One ordered chain per session: a stalled session never blocks another. */
  private readonly queues = new Map<string, Promise<void>>()
  /** The latest completion retained while the session's topic is not active. */
  private readonly pendingCompletions = new Map<string, string>()
  private stopped = false

  constructor(private readonly options: SessionObserverOptions) {}

  /** Invalidate pending observer work on unload; no side effect may start after. */
  stop(): void {
    this.stopped = true
    this.pendingCompletions.clear()
  }

  /** The last turn still open for one session, if any. */
  openTurn(sessionId: string): number | undefined {
    return this.openTurns.get(sessionId)
  }

  /** Observe one session event; handlers stay ordered per session and errors stay contained. */
  observe(session: SessionLike, event: SessionEventLike): void {
    if (this.stopped || !isRootSession(session)) return
    // Arrival-time gate: refusing before the per-session queue keeps a message
    // observed while delivery was closed from sending after the gate reopens.
    const message = assistantTextMessageOf(event)
    if (message !== undefined && this.refuseSuspended(session.id, message)) return
    this.enqueue(
      session.id,
      () => this.handle(session, event),
      `session event handling failed for ${session.id}`,
    )
  }

  /** Observe an `agent/error` outside the turn-end path. */
  observeAgentError(agent: { readonly session: SessionLike }, turn: number, error: unknown): void {
    if (this.stopped || !isRootSession(agent.session)) return
    const sessionId = agent.session.id
    this.enqueue(
      sessionId,
      async () => {
        if (this.stopped) return
        // The marker claims the turn: the notice is sent now or retained once.
        if (this.notifiedErrorTurns.get(sessionId) === turn) return
        this.notifiedErrorTurns.set(sessionId, turn)
        const title = this.options.titleFor(sessionId)
        const text = `❌ Session error (${sessionName(title)}): ${errorMessageOf(error)}`
        this.options.topics.syncTitle(
          sessionId,
          title,
          this.openTurns.has(sessionId) ? 'working' : 'idle',
        )
        const threadId = this.threadFor(sessionId)
        if (threadId === undefined) {
          this.retainCompletion(sessionId, text, title)
          return
        }
        await this.options.outbox.send(threadId, text, { maxChars: this.options.maxTextChars })
      },
      `agent error handling failed for ${sessionId}`,
    )
  }

  /** Archive one topic quietly; called by the workspace notification and startup reconcile. */
  archive(sessionId: string): void {
    this.pendingCompletions.delete(sessionId)
    this.options.topics.archive(sessionId)
  }

  /** Reconcile every stored topic against the archive registry before the journal drain. */
  reconcileArchived(archivedSessionIds: readonly string[]): void {
    const archived = new Set(archivedSessionIds)
    for (const topic of this.options.topics.records()) {
      if (topic.archived || !archived.has(topic.sessionId)) continue
      this.archive(topic.sessionId)
    }
  }

  /**
   * Send the completion retained while the session's topic was not active; the
   * topic manager calls this once a creation links a thread.
   */
  flushCompletion(sessionId: string, threadId?: number): void {
    if (this.stopped) return
    const text = this.pendingCompletions.get(sessionId)
    if (text === undefined) return
    const target = threadId ?? this.options.topics.currentThreadId(sessionId)
    if (target === undefined) return
    this.pendingCompletions.delete(sessionId)
    // The retained turn has ended, so the freshly linked topic starts idle.
    this.options.topics.rename(sessionId, 'idle')
    void this.options.outbox
      .sendResolved(() => this.options.topics.currentThreadId(sessionId), text, {
        maxChars: this.options.maxTextChars,
        format: 'html',
      })
      .catch((error: unknown) => {
        this.options.warn?.(`completion delivery failed: ${errorMessageOf(error)}`)
      })
  }

  /** Wait until every per-session queue settles (tests and shutdown). */
  async idle(): Promise<void> {
    await Promise.all([...this.queues.values()])
  }

  /** Append one handler to its session's ordered chain and forget the chain when idle. */
  private enqueue(sessionId: string, run: () => Promise<void>, failure: string): void {
    const next = (this.queues.get(sessionId) ?? Promise.resolve())
      .then(run)
      .catch((error: unknown) => {
        this.options.warn?.(`${failure}: ${errorMessageOf(error)}`)
      })
    this.queues.set(sessionId, next)
    void next.finally(() => {
      if (this.queues.get(sessionId) === next) this.queues.delete(sessionId)
    })
  }

  private async handle(session: SessionLike, event: SessionEventLike): Promise<void> {
    if (this.stopped) return
    const sessionId = session.id
    const title = this.options.titleFor(sessionId)
    const end = turnEndOf(event)
    if (end === undefined) {
      // Ensure the topic on the session's first observed event, even before turn/start.
      const topic = await this.options.topics.ensure(sessionId, title)
      // The unload may have happened while a cold topic lookup was in flight.
      if (this.stopped) return
      const marker =
        event.type === 'turn/start' ||
        event.type === 'step/start' ||
        assistantTextMessageOf(event) !== undefined ||
        this.openTurns.has(sessionId)
          ? 'working'
          : 'idle'
      this.options.topics.syncTitle(sessionId, title, marker)
      const threadId = topic?.threadId ?? undefined
      if (event.type === 'turn/start') {
        const turn = readTurn(event)
        if (turn !== undefined) this.openTurns.set(sessionId, turn)
        if (threadId !== undefined) {
          this.options.topics.rename(sessionId, 'working')
          this.options.outbox.startTyping(threadId, sessionId)
        }
        return
      }
      if (event.type === 'step/start' && threadId !== undefined) {
        this.options.outbox.startTyping(threadId, sessionId)
        return
      }
      const message = assistantTextMessageOf(event)
      if (message !== undefined) await this.forwardAssistantText(sessionId, threadId, message)
      return
    }
    // A turn end never waits for a creation: the thread is read synchronously, and
    // a completion retained while the mapping is not active flushes on activation.
    this.openTurns.delete(sessionId)
    this.options.outbox.stopTyping(this.threadFor(sessionId), sessionId)
    // A title change observed at turn end keeps the idle marker.
    this.options.topics.syncTitle(sessionId, title, 'idle')
    this.options.topics.rename(sessionId, 'idle')
    const streamed = this.streamed.get(sessionId)
    this.streamed.delete(sessionId)
    if (end.kind === 'completed') {
      const final = assistantTextMessageOfTurn(session.snapshotEvents(), end.turn)
      const text = final?.text ?? '(the turn completed without assistant text)'
      // A message this turn already delivered or refused is never repeated here.
      if (
        final !== undefined &&
        streamed?.turn === end.turn &&
        (streamed.delivered.has(final.messageId) || streamed.refused.has(final.messageId))
      ) {
        return
      }
      await this.sendCompletion(sessionId, text, title, true)
      return
    }
    if (end.kind !== 'error') return
    // A paired `agent/error` and turn-end error produce exactly one message.
    if (this.notifiedErrorTurns.get(sessionId) === end.turn) return
    this.notifiedErrorTurns.set(sessionId, end.turn)
    const reason = end.errorText === undefined ? '' : `: ${end.errorText}`
    await this.sendCompletion(sessionId, `❌ Session error (${sessionName(title)})${reason}`, title)
  }

  /** Send to the live thread now, or retain one completion until the topic activates. */
  private async sendCompletion(
    sessionId: string,
    text: string,
    title: string | undefined,
    format = false,
  ): Promise<void> {
    const threadId = this.threadFor(sessionId)
    if (threadId === undefined) {
      this.retainCompletion(sessionId, text, title)
      return
    }
    await this.options.outbox.sendResolved(
      () => this.options.topics.currentThreadId(sessionId),
      text,
      { maxChars: this.options.maxTextChars, ...(format ? { format: 'html' as const } : {}) },
    )
  }

  /** Forward one assistant text message, at most once per message identity. */
  private async forwardAssistantText(
    sessionId: string,
    threadId: number | undefined,
    message: AssistantTextMessage,
  ): Promise<void> {
    const streamed = this.streamedTurn(sessionId, message.turn)
    if (streamed.delivered.has(message.messageId) || streamed.refused.has(message.messageId)) return
    if (threadId === undefined) return
    try {
      const sent = await this.options.outbox.sendResolved(
        () => this.options.topics.currentThreadId(sessionId),
        message.text,
        { maxChars: this.options.maxTextChars, format: 'html' },
      )
      if (sent) streamed.delivered.add(message.messageId)
    } catch (error) {
      // The gate can close after arrival but before this queued send dispatches.
      if (error instanceof TelegramError && error.code === 'suspended') {
        streamed.refused.add(message.messageId)
        this.options.warn?.(`assistant message refused for ${sessionId}: ${errorMessageOf(error)}`)
        return
      }
      throw error
    }
  }

  /** Record a message observed while delivery is closed; true when it was refused. */
  private refuseSuspended(sessionId: string, message: AssistantTextMessage): boolean {
    if (this.options.outbox.deliveryEnabled) return false
    const streamed = this.streamedTurn(sessionId, message.turn)
    const known =
      streamed.delivered.has(message.messageId) || streamed.refused.has(message.messageId)
    if (!known) {
      streamed.refused.add(message.messageId)
      this.options.warn?.(`assistant message refused for ${sessionId}: delivery is suspended`)
    }
    return true
  }

  /** The handled-message state for one turn; a new turn starts empty. */
  private streamedTurn(sessionId: string, turn: number): StreamedTurn {
    const current = this.streamed.get(sessionId)
    if (current !== undefined && current.turn === turn) return current
    const next: StreamedTurn = { turn, delivered: new Set(), refused: new Set() }
    this.streamed.set(sessionId, next)
    return next
  }

  /**
   * Keep the latest completion and trigger the creation whose success flushes it,
   * so a mapping left `creating` by a reload or a failed retry still delivers.
   * shortcut: only the latest turn is retained while a topic is inactive.
   */
  private retainCompletion(sessionId: string, text: string, title: string | undefined): void {
    if (this.options.topics.record(sessionId)?.archived === true) return
    this.pendingCompletions.set(sessionId, text)
    void this.options.topics
      .ensure(sessionId, title)
      .then((topic) => {
        if (topic?.threadId !== undefined && topic.threadId !== null) {
          this.flushCompletion(sessionId, topic.threadId)
        }
      })
      .catch((error: unknown) => {
        this.options.warn?.(`topic activation failed: ${errorMessageOf(error)}`)
      })
  }

  /** The live thread of one session; an archived mapping accepts no text. */
  private threadFor(sessionId: string): number | undefined {
    const record = this.options.topics.record(sessionId)
    if (record === undefined || record.archived) return undefined
    return record.threadId ?? undefined
  }
}

function readTurn(event: SessionEventLike): number | undefined {
  if (!isRecord(event.data) || typeof event.data.turn !== 'number') return undefined
  return event.data.turn
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Name a session in an error notice by its title or short id. */
function sessionName(title: string | undefined): string {
  return displayTitle(title)
}
