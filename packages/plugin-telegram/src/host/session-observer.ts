/**
 * Root-session observation: topic lifecycle, completion and error
 * notifications, turn tracking for /stop, and archive reconciliation input.
 */
import type { Outbox } from './outbox.js'
import {
  type AssistantTextMessage,
  assistantTextMessageOf,
  assistantTextOfTurn,
  errorMessageOf,
  isRootSession,
  type SessionEventLike,
  type SessionLike,
  turnEndOf,
} from './surfaces.js'
import type { TopicManager } from './topics.js'

/** Observer seams. */
export interface SessionObserverOptions {
  readonly topics: TopicManager
  readonly outbox: Outbox
  readonly maxTextChars: number
  readonly titleFor: (sessionId: string) => string | undefined
  readonly warn?: (message: string) => void
}

/** The current turn's forwarded assistant messages, keyed by session. */
interface StreamedTurn {
  readonly turn: number
  readonly forwarded: Set<string>
  lastText?: string
}

/** Observes root sessions only; subagent and fork children stay silent. */
export class SessionObserver {
  private readonly openTurns = new Map<string, number>()
  private readonly notifiedErrorTurns = new Map<string, number>()
<<<<<<< HEAD
  private readonly streamed = new Map<string, StreamedTurn>()
  private tail: Promise<void> = Promise.resolve()
=======
  /** One ordered chain per session: a stalled session never blocks another. */
  private readonly queues = new Map<string, Promise<void>>()
  /** The latest completion retained while the session's topic is not active. */
  private readonly pendingCompletions = new Map<string, string>()
>>>>>>> fix/telegram-outbound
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
        const text = `❌ Session error (${sessionName(sessionId, title)}): ${errorMessageOf(error)}`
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
      .sendResolved(() => this.options.topics.currentThreadId(sessionId) ?? target, text, {
        maxChars: this.options.maxTextChars,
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
      }
      return
    }
<<<<<<< HEAD
    if (event.type === 'step/start') {
      if (threadId !== undefined) this.options.outbox.startTyping(threadId, sessionId)
      return
    }
    const message = assistantTextMessageOf(event)
    if (message !== undefined) {
      await this.forwardAssistantText(sessionId, threadId, message)
      return
    }
    const end = turnEndOf(event)
    if (end === undefined) return
=======
    // A turn end never waits for a creation: the thread is read synchronously, and
    // a completion retained while the mapping is not active flushes on activation.
>>>>>>> fix/telegram-outbound
    this.openTurns.delete(sessionId)
    this.options.outbox.stopTyping(this.threadFor(sessionId), sessionId)
    this.options.topics.rename(sessionId, 'idle')
<<<<<<< HEAD
    const streamed = this.streamed.get(sessionId)
    this.streamed.delete(sessionId)
    if (threadId === undefined) return
    // Resolve the topic when the queued message actually sends: a quiet edit may
    // have replaced the thread while this message waited in the queue.
    const resolveThread = (): number | undefined =>
      this.options.topics.currentThreadId(sessionId) ?? threadId
=======
>>>>>>> fix/telegram-outbound
    if (end.kind === 'completed') {
      const text =
        assistantTextOfTurn(session.snapshotEvents(), end.turn) ??
        '(the turn completed without assistant text)'
<<<<<<< HEAD
      // The turn's last assistant text already reached its topic as its own message.
      if (streamed?.turn === end.turn && streamed.lastText === text) return
      await this.options.outbox.sendResolved(resolveThread, text, {
        maxChars: this.options.maxTextChars,
      })
=======
      await this.sendCompletion(sessionId, text, title)
>>>>>>> fix/telegram-outbound
      return
    }
    if (end.kind !== 'error') return
    // A paired `agent/error` and turn-end error produce exactly one message.
    if (this.notifiedErrorTurns.get(sessionId) === end.turn) return
    this.notifiedErrorTurns.set(sessionId, end.turn)
    const reason = end.errorText === undefined ? '' : `: ${end.errorText}`
    await this.sendCompletion(
      sessionId,
      `❌ Session error (${sessionName(sessionId, title)})${reason}`,
      title,
    )
  }

  /** Send to the live thread now, or retain one completion until the topic activates. */
  private async sendCompletion(
    sessionId: string,
    text: string,
    title: string | undefined,
  ): Promise<void> {
    const threadId = this.threadFor(sessionId)
    if (threadId === undefined) {
      this.retainCompletion(sessionId, text, title)
      return
    }
    await this.options.outbox.sendResolved(
      () => this.options.topics.currentThreadId(sessionId) ?? threadId,
      text,
      { maxChars: this.options.maxTextChars },
    )
  }

<<<<<<< HEAD
  /** Forward one assistant text message, at most once per message identity. */
  private async forwardAssistantText(
    sessionId: string,
    threadId: number | undefined,
    message: AssistantTextMessage,
  ): Promise<void> {
    if (threadId === undefined) return
    const current = this.streamed.get(sessionId)
    const streamed: StreamedTurn =
      current !== undefined && current.turn === message.turn
        ? current
        : { turn: message.turn, forwarded: new Set<string>() }
    this.streamed.set(sessionId, streamed)
    if (streamed.forwarded.has(message.messageId)) return
    streamed.forwarded.add(message.messageId)
    await this.options.outbox.sendResolved(
      () => this.options.topics.currentThreadId(sessionId) ?? threadId,
      message.text,
      { maxChars: this.options.maxTextChars },
    )
    streamed.lastText = message.text
=======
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
>>>>>>> fix/telegram-outbound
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
function sessionName(sessionId: string, title: string | undefined): string {
  const trimmed = title?.trim()
  return trimmed === undefined || trimmed === '' ? `Session ${sessionId.slice(0, 8)}` : trimmed
}
