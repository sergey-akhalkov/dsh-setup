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
  openTurnOf,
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
  /** Delivery-gate generation; a change between arrival and lookup means suspension. */
  readonly suspension?: () => number
}

/** The handled assistant messages of one turn, keyed by session and turn. */
interface StreamedTurn {
  readonly turn: number
  /** Identities that reached Telegram. */
  readonly delivered: Set<string>
  /** Identities refused while delivery was closed; they are never replayed. */
  readonly refused: Set<string>
  /** Identities whose send outcome is unknown; they are never resent automatically. */
  readonly uncertain: Set<string>
}

/** One completion retained while the topic is not active, with its formatting. */
interface RetainedCompletion {
  readonly turn: number
  readonly text: string
  readonly format: boolean
}

/** Observes root sessions only; subagent and fork children stay silent. */
export class SessionObserver {
  private readonly openTurns = new Map<string, number>()
  private readonly notifiedErrorTurns = new Map<string, number>()
  // shortcut: handled identities live for one live turn; a mid-turn reload can
  // repeat the final text at turn end, upgrade to a durable cursor if that matters.
  private readonly streamed = new Map<string, StreamedTurn>()
  /** Highest turn whose end was handled per session; stale events never reopen it. */
  private readonly closedTurns = new Map<string, number>()
  /** One ordered chain per session: a stalled session never blocks another. */
  private readonly queues = new Map<string, Promise<void>>()
  /** The latest completion retained while the session's topic is not active. */
  private readonly pendingCompletions = new Map<string, RetainedCompletion[]>()
  /** Sessions whose retained queue is currently draining. */
  private readonly flushing = new Set<string>()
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
    const message = assistantTextMessageOf(event)
    if (message !== undefined) {
      if (this.isClosedTurn(session.id, message.turn)) return
      // Arrival-time gate: refusing before the per-session queue keeps a message
      // observed while delivery was closed from sending after the gate reopens.
      if (this.refuseSuspended(session.id, message)) return
    }
    const end = turnEndOf(event)
    if (end !== undefined && this.isClosedTurn(session.id, end.turn)) return
    // Delivery state at turn-end arrival decides whether the completion may send.
    const suspensionAtArrival = this.options.suspension?.()
    const closedAtArrival = end !== undefined && !this.options.outbox.deliveryEnabled
    this.enqueue(
      session.id,
      () => this.handle(session, event, closedAtArrival, suspensionAtArrival),
      `session event handling failed for ${session.id}`,
    )
  }

  /** Observe an `agent/error` outside the turn-end path. */
  observeAgentError(agent: { readonly session: SessionLike }, turn: number, error: unknown): void {
    if (this.stopped || !isRootSession(agent.session)) return
    const sessionId = agent.session.id
    // A late agent error for a closed turn must not add a notice after a newer turn.
    if (this.isClosedTurn(sessionId, turn)) return
    const suspensionAtArrival = this.options.suspension?.()
    // Arrival eligibility: a suspended error notice is refused once and never retained.
    if (!this.options.outbox.deliveryEnabled) {
      this.refuseErrorNotice(sessionId, turn)
      return
    }
    this.enqueue(
      sessionId,
      async () => {
        if (this.stopped) return
        if (this.isClosedTurn(sessionId, turn)) return
        const suspensionChanged =
          suspensionAtArrival !== undefined && this.options.suspension?.() !== suspensionAtArrival
        if (!this.options.outbox.deliveryEnabled || suspensionChanged) {
          this.refuseErrorNotice(sessionId, turn)
          return
        }
        // The marker claims the turn: the notice is sent now or retained once.
        if (this.notifiedErrorTurns.get(sessionId) === turn) return
        this.notifiedErrorTurns.set(sessionId, turn)
        const title = this.options.titleFor(sessionId)
        if (this.options.topics.isArchived(sessionId)) return
        const text = `❌ Session error (${sessionName(title)}): ${errorMessageOf(error)}`
        this.options.topics.syncTitle(
          sessionId,
          title,
          this.openTurns.has(sessionId) ? 'working' : 'idle',
        )
        const threadId = this.threadFor(sessionId)
        if (threadId === undefined) {
          this.retainCompletion(sessionId, turn, text, title)
          return
        }
        await this.options.outbox.sendResolved(
          () => this.options.topics.currentThreadId(sessionId),
          text,
          { maxChars: this.options.maxTextChars },
        )
      },
      `agent error handling failed for ${sessionId}`,
    )
  }

  /** Claim and warn one refused agent-error notice, once per turn. */
  private refuseErrorNotice(sessionId: string, turn: number): void {
    if (this.notifiedErrorTurns.get(sessionId) === turn) return
    this.notifiedErrorTurns.set(sessionId, turn)
    this.options.warn?.(`error notice refused for ${sessionId}: delivery is suspended`)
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
   * Drain the completions retained while the session's topic was not active, in
   * turn order and exactly once. A suspended or still-missing topic keeps the
   * remaining queue for the next activation or delivery resume.
   */
  flushCompletion(sessionId: string, threadId?: number): void {
    if (this.stopped || this.flushing.has(sessionId)) return
    const queue = this.pendingCompletions.get(sessionId)
    if (queue === undefined || queue.length === 0) return
    const target = threadId ?? this.options.topics.currentThreadId(sessionId)
    if (target === undefined || !this.options.outbox.deliveryEnabled) return
    this.flushing.add(sessionId)
    // The retained turns have ended, so the freshly linked topic starts idle.
    this.options.topics.rename(sessionId, 'idle')
    void (async () => {
      while (queue.length > 0 && !this.stopped) {
        if (this.options.topics.isArchived(sessionId)) return
        if (!this.options.outbox.deliveryEnabled) return
        const retained = queue[0]
        if (retained === undefined) return
        let sent: boolean
        try {
          sent = await this.options.outbox.sendResolved(
            () => this.options.topics.currentThreadId(sessionId),
            retained.text,
            {
              maxChars: this.options.maxTextChars,
              ...(retained.format ? { format: 'html' as const } : {}),
            },
          )
        } catch (error) {
          if (error instanceof TelegramError && error.code === 'suspended') return
          // An unknown outcome is never retried automatically to avoid a duplicate.
          this.options.warn?.(`completion delivery failed: ${errorMessageOf(error)}`)
          queue.shift()
          continue
        }
        queue.shift()
        if (!sent) continue
      }
    })().finally(() => {
      this.flushing.delete(sessionId)
      const remaining = this.pendingCompletions.get(sessionId)
      if (remaining !== undefined && remaining.length === 0) {
        this.pendingCompletions.delete(sessionId)
      }
    })
  }

  /** Retry every retained completion, e.g. after delivery resumes. */
  flushCompletions(): void {
    for (const sessionId of [...this.pendingCompletions.keys()]) {
      this.flushCompletion(sessionId)
    }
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

  private async handle(
    session: SessionLike,
    event: SessionEventLike,
    closedAtArrival = false,
    suspensionAtArrival?: number,
  ): Promise<void> {
    if (this.stopped) return
    const sessionId = session.id
    const title = this.options.titleFor(sessionId)
    const suspensionChanged =
      suspensionAtArrival !== undefined && this.options.suspension?.() !== suspensionAtArrival
    const eventTurn = readTurn(event)
    if (eventTurn !== undefined && this.isClosedTurn(sessionId, eventTurn)) return
    const end = turnEndOf(event)
    if (end === undefined) {
      const message = assistantTextMessageOf(event)
      // Read the gate before the possibly cold topic lookup: a gate closed at that
      // lookup, or one that toggled since arrival, must refuse even if it reopens
      // before the await resumes.
      if (message !== undefined && (!this.options.outbox.deliveryEnabled || suspensionChanged)) {
        this.recordRefusal(
          sessionId,
          this.streamedTurn(sessionId, message.turn),
          message.messageId,
          'delivery is suspended',
        )
        return
      }
      // Ensure the topic on the session's first observed event, even before turn/start.
      const topic = await this.options.topics.ensure(sessionId, title)
      // The unload may have happened while a cold topic lookup was in flight.
      if (this.stopped) return
      // After a reload the local open-turn map is empty; recover the running turn
      // from the session history so a marker edit never reports idle mid-turn.
      const openTurn =
        this.openTurns.get(sessionId) ??
        (event.type === 'turn/start' ? undefined : openTurnOf(session.snapshotEvents()))
      if (openTurn !== undefined) this.openTurns.set(sessionId, openTurn)
      const marker =
        event.type === 'turn/start' ||
        event.type === 'step/start' ||
        message !== undefined ||
        openTurn !== undefined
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
      if (message !== undefined) await this.forwardAssistantText(sessionId, message)
      return
    }
    // A repeated end for a closed turn never re-runs the completion or cleanup.
    if (this.isClosedTurn(sessionId, end.turn)) {
      this.streamed.delete(this.streamedKey(sessionId, end.turn))
      return
    }
    // A later turn that started before this end arrives keeps its activity: only
    // the ending turn's own marker/typing/open state is cleared.
    const openTurn = this.openTurns.get(sessionId) ?? openTurnOf(session.snapshotEvents())
    const endsCurrent = openTurn === undefined || end.turn >= openTurn
    if (endsCurrent) {
      this.openTurns.delete(sessionId)
      this.options.outbox.stopTyping(this.threadFor(sessionId), sessionId)
      // A title change observed at turn end keeps the idle marker.
      this.options.topics.syncTitle(sessionId, title, 'idle')
      this.options.topics.rename(sessionId, 'idle')
    }
    const streamed = this.streamed.get(this.streamedKey(sessionId, end.turn))
    this.streamed.delete(this.streamedKey(sessionId, end.turn))
    // Close the turn before any send so a duplicate end cannot run it twice.
    const closed = this.closedTurns.get(sessionId) ?? -1
    this.closedTurns.set(sessionId, Math.max(closed, end.turn))
    const suspendedAtEnd = closedAtArrival || suspensionChanged
    if (end.kind === 'completed') {
      const final = assistantTextMessageOfTurn(session.snapshotEvents(), end.turn)
      const text = final?.text ?? '(the turn completed without assistant text)'
      // A message this turn already delivered, refused, or left uncertain is
      // never repeated by the completion.
      if (
        final !== undefined &&
        streamed?.turn === end.turn &&
        handled(streamed, final.messageId)
      ) {
        return
      }
      if (suspendedAtEnd) {
        this.options.warn?.(`completion refused for ${sessionId}: delivery is suspended`)
        return
      }
      await this.sendCompletion(sessionId, end.turn, text, title, true)
      return
    }
    if (end.kind !== 'error') return
    // A paired `agent/error` and turn-end error produce exactly one message.
    if (this.notifiedErrorTurns.get(sessionId) === end.turn) return
    this.notifiedErrorTurns.set(sessionId, end.turn)
    if (suspendedAtEnd) {
      this.options.warn?.(`completion refused for ${sessionId}: delivery is suspended`)
      return
    }
    const reason = end.errorText === undefined ? '' : `: ${end.errorText}`
    await this.sendCompletion(
      sessionId,
      end.turn,
      `❌ Session error (${sessionName(title)})${reason}`,
      title,
    )
  }

  /** Send to the live thread now, or retain one completion until the topic activates. */
  private async sendCompletion(
    sessionId: string,
    turn: number,
    text: string,
    title: string | undefined,
    format = false,
  ): Promise<void> {
    if (this.options.topics.isArchived(sessionId)) return
    const threadId = this.threadFor(sessionId)
    if (threadId === undefined) {
      this.retainCompletion(sessionId, turn, text, title, format)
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
    message: AssistantTextMessage,
  ): Promise<void> {
    // A known-archived session must not consume a group slot for a send the
    // resolver would immediately cancel; an archive after enqueue still cancels.
    if (this.options.topics.isArchived(sessionId)) return
    const streamed = this.streamedTurn(sessionId, message.turn)
    if (handled(streamed, message.messageId)) return
    if (!this.options.outbox.deliveryEnabled) {
      this.recordRefusal(sessionId, streamed, message.messageId, 'delivery is suspended')
      return
    }
    try {
      // Queue through the live resolver so a topic that activates before the FIFO
      // slot is not lost; an undefined resolution cancels instead of misrouting.
      const sent = await this.options.outbox.sendResolved(
        () => this.options.topics.currentThreadId(sessionId),
        message.text,
        { maxChars: this.options.maxTextChars, format: 'html' },
      )
      if (sent) streamed.delivered.add(message.messageId)
    } catch (error) {
      // The gate can close after arrival but before this queued send dispatches.
      if (
        error instanceof TelegramError &&
        (error.code === 'suspended' || error.code === 'forbidden')
      ) {
        this.recordRefusal(sessionId, streamed, message.messageId, errorMessageOf(error))
        return
      }
      // A timeout or ambiguous 5xx may hide an accepted send; never resend blindly.
      if (error instanceof TelegramError && (error.code === 'network' || error.code === 'server')) {
        streamed.uncertain.add(message.messageId)
        this.options.warn?.(
          `assistant message outcome uncertain for ${sessionId}: ${errorMessageOf(error)}`,
        )
        return
      }
      throw error
    }
  }

  /** Record a message observed while delivery is closed; true when it was refused. */
  private refuseSuspended(sessionId: string, message: AssistantTextMessage): boolean {
    if (this.options.outbox.deliveryEnabled) return false
    this.recordRefusal(
      sessionId,
      this.streamedTurn(sessionId, message.turn),
      message.messageId,
      'delivery is suspended',
    )
    return true
  }

  /** Record one refused identity for a turn, warning once per identity. */
  private recordRefusal(
    sessionId: string,
    streamed: StreamedTurn,
    messageId: string,
    reason: string,
  ): void {
    if (handled(streamed, messageId)) return
    streamed.refused.add(messageId)
    this.options.warn?.(`assistant message refused for ${sessionId}: ${reason}`)
  }

  /** The keyed handled-message state for one turn; another turn keeps its own. */
  private streamedTurn(sessionId: string, turn: number): StreamedTurn {
    const key = this.streamedKey(sessionId, turn)
    const current = this.streamed.get(key)
    if (current !== undefined) return current
    const next: StreamedTurn = {
      turn,
      delivered: new Set(),
      refused: new Set(),
      uncertain: new Set(),
    }
    this.streamed.set(key, next)
    return next
  }

  private streamedKey(sessionId: string, turn: number): string {
    return `${sessionId}\u0000${String(turn)}`
  }

  /** Whether a turn's end was already handled for this session. */
  private isClosedTurn(sessionId: string, turn: number): boolean {
    const closed = this.closedTurns.get(sessionId)
    return closed !== undefined && turn <= closed
  }

  /**
   * Keep the latest completion per turn and trigger the creation whose success
   * flushes it, so a mapping left `creating` by a reload or a failed retry still
   * delivers. The queue drains in turn order once the topic is active.
   */
  private retainCompletion(
    sessionId: string,
    turn: number,
    text: string,
    title: string | undefined,
    format = false,
  ): void {
    if (this.options.topics.isArchived(sessionId)) return
    const queue = this.pendingCompletions.get(sessionId) ?? []
    const existing = queue.findIndex((entry) => entry.turn === turn)
    if (existing >= 0) queue[existing] = { turn, text, format }
    else queue.push({ turn, text, format })
    queue.sort((left, right) => left.turn - right.turn)
    this.pendingCompletions.set(sessionId, queue)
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

/** Whether one message identity has no safe automatic resend left. */
function handled(streamed: StreamedTurn, messageId: string): boolean {
  return (
    streamed.delivered.has(messageId) ||
    streamed.refused.has(messageId) ||
    streamed.uncertain.has(messageId)
  )
}

/** Name a session in an error notice by its title or short id. */
function sessionName(title: string | undefined): string {
  return displayTitle(title)
}
