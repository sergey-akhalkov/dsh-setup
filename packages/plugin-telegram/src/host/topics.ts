/**
 * One forum topic per root session: the single name formatter, create with a
 * durable in-progress state, the recorded one-shot automatic retry, explicit
 * panel retry, quiet state renames, archive markers, and one missing-thread
 * replacement.
 */
import type { Outbox } from './outbox.js'
import { OUTCOME } from './outcome.js'
import type { StateStore, TopicRecord } from './state.js'
import type { TelegramError } from './telegram-client.js'
import { displayTitle, isFallbackTitle } from './title.js'

/** A permanent topic-creation failure for an otherwise eligible session. */
export class TopicCreationFailedError extends Error {
  override readonly name = 'TopicCreationFailedError'
}

/** The session has no Telegram destination by policy (child or archived). */
export class TopicExcludedError extends Error {
  override readonly name = 'TopicExcludedError'
}

/** Telegram's topic-name limit. */
export const TOPIC_NAME_LIMIT = 128

/** The three topic states shown by the name marker. */
export type TopicState = 'working' | 'idle' | 'archived'

const STATE_ICONS: Readonly<Record<TopicState, string>> = {
  working: '⏳',
  idle: '💤',
  archived: '📦',
}

/** One formatter owns every topic name: room for the state icon, then the title. */
export function topicName(title: string, state: TopicState, sessionId?: string): string {
  const icon = STATE_ICONS[state]
  // A legacy stored title (old Session fragment) renders as Untitled everywhere.
  const characters = [...displayTitle(title, sessionId)]
  const room = TOPIC_NAME_LIMIT - [...icon].length - 1
  return `${icon} ${characters.slice(0, room).join('')}`
}

/** The subset of the client a topic needs. */
export interface TopicClient {
  createForumTopic(
    chatId: number,
    name: string,
  ): Promise<{ readonly message_thread_id: number; readonly name: string }>
}

/** Topic manager seams. */
export interface TopicManagerOptions {
  readonly state: StateStore
  readonly client: TopicClient
  readonly outbox: Outbox
  /** The bound group, or undefined before binding. */
  readonly chatId: () => number | undefined
  readonly titleFor: (sessionId: string) => string | undefined
  readonly now?: () => number
  readonly warn?: (message: string) => void
  /** Whether topic edits and creation are allowed right now (audience gate). */
  readonly canAct?: () => boolean
  /** Root-session predicate: a subagent or fork child never gets a topic. */
  readonly isRoot?: (sessionId: string) => boolean | undefined
  /** Called once a creation links a thread, including a retry or a replacement. */
  readonly onActive?: (sessionId: string, threadId: number) => void
  /** A classified 403 from a topic call means the group rights were lost. */
  readonly onForbidden?: () => void
  /** The configured notice cap for failure messages. */
  readonly maxChars?: number
  /** Whether the workspace registry says the session was archived. */
  readonly isArchived?: (sessionId: string) => boolean
}

/** The topic manager. */
export class TopicManager {
  private readonly now: () => number
  private readonly creating = new Map<string, Promise<TopicRecord | undefined>>()
  /** Title updates not yet confirmed by Telegram, so a gated edit retries. */
  private readonly pendingTitles = new Map<string, { title: string; state: 'working' | 'idle' }>()

  constructor(private readonly options: TopicManagerOptions) {
    this.now = options.now ?? Date.now
  }

  /** The stored mapping for one session. */
  record(sessionId: string): TopicRecord | undefined {
    return this.options.state.state.topics[sessionId]
  }

  /** Every stored mapping. */
  records(): readonly TopicRecord[] {
    return Object.values(this.options.state.state.topics)
  }

  /** Whether the session is known archived, from its record or the workspace registry. */
  isArchived(sessionId: string): boolean {
    return (
      this.record(sessionId)?.archived === true || this.options.isArchived?.(sessionId) === true
    )
  }

  /** Read or create the topic for one session; an archived or failed one is not recreated. */
  async ensure(
    sessionId: string,
    title?: string,
    /** The marker for a freshly created topic (a cold selected idle session). */
    state: 'working' | 'idle' = 'working',
  ): Promise<TopicRecord | undefined> {
    if (this.options.isRoot?.(sessionId) === false) return undefined
    // An evicted mapping must not recreate a topic for a workspace-archived session.
    if (this.isArchived(sessionId)) return undefined
    const existing = this.record(sessionId)
    if (existing !== undefined) {
      if (existing.status === 'active' && !existing.archived) return existing
      if (existing.archived) return undefined
      if (existing.status === 'creating') {
        const pending = this.creating.get(sessionId)
        if (pending !== undefined) return await pending
        if (existing.retryConsumed) {
          await this.markFailed(sessionId, 'topic creation retry crashed')
        }
        return undefined
      }
      return undefined
    }
    // Never create while the audience gate is closed.
    if (this.options.canAct?.() === false) return undefined
    const chatId = this.options.chatId()
    if (chatId === undefined) return undefined
    const resolvedTitle = this.resolveTitle(sessionId, title)
    this.rememberCreating(sessionId, resolvedTitle)
    return await this.startCreating(sessionId, chatId, false, state)
  }

  /** Run the one recorded automatic retry at startup or after connectivity recovers. */
  async runRecordedRetries(): Promise<void> {
    if (this.options.canAct?.() === false) return
    const chatId = this.options.chatId()
    if (chatId === undefined) return
    for (const topic of this.records()) {
      if (topic.status !== 'creating' || topic.archived) continue
      if (this.isArchived(topic.sessionId)) continue
      // A creation already in flight must not consume the recorded retry.
      if (this.creating.has(topic.sessionId)) continue
      // A gated run neither creates nor consumes the retry.
      if (this.options.canAct?.() === false || this.options.chatId() !== chatId) return
      if (topic.retryConsumed) {
        await this.markFailed(topic.sessionId, 'topic creation retry outcome unknown')
        continue
      }
      try {
        this.options.state.save((state) => {
          const record = state.topics[topic.sessionId]
          if (record === undefined) return
          record.retryConsumed = true
          record.updatedAt = this.now()
        })
      } catch (error) {
        // The retry was not recorded, so it stays retryable on the next pass.
        this.options.warn?.(`topic retry not recorded: ${messageOf(error)}`)
        continue
      }
      try {
        await this.startCreating(topic.sessionId, chatId, true, 'working')
      } catch (error) {
        // A create that failed to persist keeps the record for a later pass.
        this.options.warn?.(`topic retry failed: ${messageOf(error)}`)
      }
    }
  }

  /**
   * An explicit owner retry from the panel. It is allowed only for a currently
   * failed, unarchived mapping; a pending or recovered mapping is returned as is
   * so a live thread id is never overwritten.
   */
  async explicitRetry(sessionId: string): Promise<TopicRecord | undefined> {
    if (this.options.canAct?.() === false) return undefined
    if (this.options.isRoot?.(sessionId) === false) return undefined
    if (this.isArchived(sessionId)) return undefined
    const chatId = this.options.chatId()
    if (chatId === undefined) return undefined
    const topic = this.record(sessionId)
    if (topic === undefined) return undefined
    // Only a currently failed, unarchived mapping may restart creation.
    if (topic.archived || topic.status !== 'failed') return topic
    this.options.state.save((state) => {
      const existing = state.topics[sessionId]
      if (existing === undefined) return
      existing.status = 'creating'
      existing.retryConsumed = true
      existing.lastError = undefined
      existing.updatedAt = this.now()
    })
    return await this.startCreating(sessionId, chatId, true, 'working')
  }

  /**
   * Adopt a later host title on an existing active topic. A real host title may
   * replace a stored fallback or an earlier real title; a missing/fallback title
   * never overwrites a stored one. The stored title is updated only after Telegram
   * accepts the edit, so a gated or failed edit retries on the next eligible event.
   */
  syncTitle(sessionId: string, title: string | undefined, state: 'working' | 'idle'): void {
    if (this.isArchived(sessionId)) return
    const pending = this.pendingTitles.get(sessionId)
    if (isFallbackTitle(title, sessionId)) {
      // An adopted title still retries when the next event carries no fresh title,
      // with that event's marker so a stale working state cannot be restored.
      if (pending !== undefined) {
        pending.state = state
        this.queueTitleEdit(sessionId, pending.title, state)
      }
      return
    }
    const next = displayTitle(title, sessionId)
    const topic = this.record(sessionId)
    if (topic === undefined || topic.archived || topic.threadId === null) return
    if (topic.status !== 'active') return
    if (pending === undefined && topic.title === next) return
    if (pending !== undefined && pending.title === next && pending.state === state) {
      // A retry of the same pending edit after a gated skip.
      this.queueTitleEdit(sessionId, next, state)
      return
    }
    this.pendingTitles.set(sessionId, { title: next, state })
    this.queueTitleEdit(sessionId, next, state)
  }

  /** Queue one quiet title edit and persist the title only when Telegram accepts it. */
  private queueTitleEdit(sessionId: string, title: string, state: 'working' | 'idle'): void {
    const threadId = this.record(sessionId)?.threadId
    if (threadId === null || threadId === undefined) return
    this.options.outbox.editTopicName(threadId, topicName(title, state, sessionId), {
      onSuccess: () => {
        const record = this.record(sessionId)
        const pending = this.pendingTitles.get(sessionId)
        if (record === undefined) {
          // No mapping remains to confirm this title.
          if (pending?.title === title) this.pendingTitles.delete(sessionId)
          return
        }
        if (record.threadId !== threadId) {
          // The acknowledgement belongs to a replaced thread; the title is still
          // pending for the active replacement and the stored title stays its own.
          if (pending?.title === title) this.queueTitleEdit(sessionId, pending.title, pending.state)
          return
        }
        // An accepted title is stored for this mapping even while a newer one is
        // pending; only the acknowledgement that matches the pending title clears it.
        this.options.state.save((current) => {
          const target = current.topics[sessionId]
          if (target === undefined || target.archived) return
          target.title = title
          target.updatedAt = this.now()
        })
        if (pending?.title === title) this.pendingTitles.delete(sessionId)
      },
      shouldRun: () => !this.isArchived(sessionId),
    })
  }

  /** Rename an active topic with the state icon on a quiet edit. */
  rename(sessionId: string, state: 'working' | 'idle'): void {
    if (this.options.canAct?.() === false) {
      // A marker decided while delivery is closed must survive until verification.
      const topic = this.record(sessionId)
      if (
        topic !== undefined &&
        topic.status === 'active' &&
        !topic.archived &&
        topic.threadId !== null
      ) {
        const pending = this.pendingTitles.get(sessionId)
        this.pendingTitles.set(sessionId, { title: pending?.title ?? topic.title, state })
      }
      return
    }
    if (this.isArchived(sessionId)) return
    const topic = this.record(sessionId)
    if (topic === undefined || topic.archived || topic.threadId === null) return
    // An adopted title not yet confirmed still owns the next quiet rename, and
    // its confirmation callback must survive the outbox's name coalescing.
    const pending = this.pendingTitles.get(sessionId)
    if (pending !== undefined) {
      pending.state = state
      this.queueTitleEdit(sessionId, pending.title, state)
      return
    }
    this.options.outbox.editTopicName(topic.threadId, topicName(topic.title, state, sessionId), {
      shouldRun: () => !this.isArchived(sessionId),
    })
  }

  /** Mark one session archived: persist the marker even while delivery is gated. */
  archive(sessionId: string): TopicRecord | undefined {
    this.pendingTitles.delete(sessionId)
    const topic = this.options.state.archiveTopic(sessionId)
    if (topic === undefined) return undefined
    this.options.outbox.stopTypingSession(sessionId)
    if (topic.threadId !== null && this.options.canAct?.() !== false) {
      this.renameArchived(sessionId, topic.threadId, topic.title)
    }
    return topic
  }

  /** Apply markers deferred while delivery was closed. */
  retryPendingTitles(): void {
    if (this.options.canAct?.() === false) return
    for (const [sessionId, pending] of [...this.pendingTitles]) {
      const topic = this.record(sessionId)
      if (
        topic === undefined ||
        topic.archived ||
        topic.threadId === null ||
        topic.status !== 'active'
      ) {
        this.pendingTitles.delete(sessionId)
        continue
      }
      this.queueTitleEdit(sessionId, pending.title, pending.state)
    }
  }

  /** Retry every archive rename that has not reached Telegram yet. */
  retryPendingArchiveRenames(): void {
    if (this.options.canAct?.() === false) return
    for (const topic of this.records()) {
      if (!topic.archived || topic.threadId === null) continue
      if (topic.archiveRenamePending !== true) continue
      this.renameArchived(topic.sessionId, topic.threadId, topic.title)
    }
    // A rename whose mapping the archived cap retired still retries from its
    // separate record.
    for (const [sessionId, rename] of Object.entries(this.options.state.state.archiveRenames)) {
      this.renameArchived(sessionId, rename.threadId, rename.title)
    }
  }

  /** The thread id for a notification send, resolved at dispatch: an active mapping only. */
  currentThreadId(sessionId: string): number | undefined {
    if (this.isArchived(sessionId)) return undefined
    const topic = this.record(sessionId)
    if (topic === undefined || topic.status !== 'active') return undefined
    return topic.threadId ?? undefined
  }

  private renameArchived(sessionId: string, threadId: number, title: string): void {
    this.options.outbox.editTopicName(threadId, topicName(title, 'archived', sessionId), {
      onSuccess: () => {
        this.options.state.save((state) => {
          const record = state.topics[sessionId]
          if (record !== undefined) {
            delete record.archiveRenamePending
            record.updatedAt = this.now()
          }
          delete state.archiveRenames[sessionId]
        })
      },
    })
  }

  /** Refresh the raw session title used by later names. */
  setTitle(sessionId: string, title: string): void {
    const topic = this.record(sessionId)
    if (topic === undefined || topic.archived) return
    topic.title = title
    this.options.state.save()
  }

  /**
   * Replace a thread Telegram reports as missing, at most once per mapping.
   * A second missing thread marks the topic failed instead of looping.
   */
  async replaceMissingThread(sessionId: string): Promise<TopicRecord | undefined> {
    if (this.options.canAct?.() === false) return undefined
    if (this.options.isRoot?.(sessionId) === false) return undefined
    if (this.isArchived(sessionId)) return undefined
    const topic = this.record(sessionId)
    if (topic === undefined || topic.archived) return undefined
    if (topic.replacements >= 1) {
      await this.markFailed(sessionId, 'replacement thread is missing too')
      return undefined
    }
    const chatId = this.options.chatId()
    if (chatId === undefined) return undefined
    this.options.state.save((state) => {
      const record = state.topics[sessionId]
      if (record === undefined) return
      record.replacements += 1
      record.status = 'creating'
      record.threadId = null
      // A replacement is a fresh creation: it owns its own one-shot retry.
      record.retryConsumed = false
      record.updatedAt = this.now()
    })
    // The replacement's first unknown outcome stays retryable like an original.
    const replacement = await this.startCreating(sessionId, chatId, false, 'working')
    if (replacement?.threadId !== null && replacement?.threadId !== undefined) {
      // A running turn keeps showing typing on the new thread.
      this.options.outbox.retargetTyping(sessionId, replacement.threadId)
    }
    return replacement
  }

  private async startCreating(
    sessionId: string,
    chatId: number,
    /** This attempt already spent the mapping's one recorded retry. */
    retryConsumed: boolean,
    state: 'working' | 'idle',
  ): Promise<TopicRecord | undefined> {
    const pending = this.creating.get(sessionId)
    if (pending !== undefined) return await pending
    const promise = this.create(sessionId, chatId, retryConsumed, state)
    this.creating.set(sessionId, promise)
    try {
      return await promise
    } finally {
      if (this.creating.get(sessionId) === promise) this.creating.delete(sessionId)
    }
  }

  private async create(
    sessionId: string,
    chatId: number,
    retryConsumed: boolean,
    state: 'working' | 'idle',
  ): Promise<TopicRecord | undefined> {
    const record = this.record(sessionId)
    if (record === undefined) return undefined
    // The binding generation captures a bind, rebind, gate, or owner transition.
    const generation = this.options.state.deliveryEpoch()
    let updated: TopicRecord | undefined
    try {
      // Topic creation spends the same group budget as every other send; an
      // ordinary creation waits its FIFO turn, a repair reserves in place.
      await this.options.outbox.reserveSlot()
      // Re-check the live gate, archive registry, binding, and generation after
      // the slot wait, immediately before the API call.
      if (
        this.isArchived(sessionId) ||
        this.options.canAct?.() === false ||
        this.options.chatId() !== chatId ||
        this.options.state.deliveryEpoch() !== generation
      ) {
        // Nothing reached Telegram: the one recorded retry stays available.
        if (retryConsumed) this.restoreRetryAllowance(sessionId)
        return undefined
      }
      const created = await this.options.client.createForumTopic(
        chatId,
        topicName(record.title, state, sessionId),
      )
      this.options.state.save((targetState) => {
        const target = targetState.topics[sessionId]
        if (target === undefined) return
        target.threadId = created.message_thread_id
        target.status = 'active'
        target.lastError = undefined
        // A record archived while its creation was in flight still needs the marker.
        if (target.archived) target.archiveRenamePending = true
        target.updatedAt = this.now()
        updated = target
      })
    } catch (error) {
      const code = (error as TelegramError).code
      if (code === 'suspended') {
        // A closed gate during the slot wait is retryable, never an outage.
        if (retryConsumed) this.restoreRetryAllowance(sessionId)
        return undefined
      }
      if (code === 'forbidden') {
        this.options.onForbidden?.()
        this.options.warn?.(`topic creation forbidden for session ${sessionId.slice(0, 8)}`)
        return undefined
      }
      if (code === 'rate-limited') {
        // A definite 429 is not an unknown outcome: keep the cooldown shared and
        // restore the retry allowance the attempt had consumed.
        this.options.outbox.deferGroup((error as TelegramError).retryAfterMs ?? 1000)
        if (retryConsumed) this.restoreRetryAllowance(sessionId)
        return undefined
      }
      if (code === 'unknown-creation' && !retryConsumed) {
        // Leave `creating`; the recorded retry runs at the next start or recovery.
        return undefined
      }
      const reason =
        code === 'unknown-creation' ? 'creation outcome unknown again' : 'creation failed'
      await this.markFailed(sessionId, reason)
      return undefined
    }
    const linked = updated
    const threadId = linked?.threadId
    if (linked !== undefined && threadId !== null && threadId !== undefined) {
      if (linked.archived) {
        // Dispatch the pending archive marker through the one retryable path.
        this.renameArchived(sessionId, threadId, linked.title)
      } else {
        // A title held for the replaced thread still needs its edit on this one.
        const pending = this.pendingTitles.get(sessionId)
        if (pending !== undefined) this.queueTitleEdit(sessionId, pending.title, pending.state)
      }
      // The mapping is durable and active: a completion retained while it was not
      // active can be delivered now.
      this.options.onActive?.(sessionId, threadId)
    }
    return updated
  }

  private rememberCreating(sessionId: string, title: string): void {
    this.options.state.save((state) => {
      state.topics[sessionId] = {
        sessionId,
        threadId: null,
        title,
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: this.now(),
        updatedAt: this.now(),
      }
    })
  }

  /** Give a blocked attempt's one-shot retry back; a failed write keeps it consumed. */
  private restoreRetryAllowance(sessionId: string): void {
    try {
      this.options.state.save((state) => {
        const record = state.topics[sessionId]
        if (record === undefined || record.status !== 'creating') return
        record.retryConsumed = false
        record.updatedAt = this.now()
      })
    } catch {
      // The record stays `creating`; the next recorded attempt resolves it.
    }
  }

  private async markFailed(sessionId: string, reason: string): Promise<void> {
    this.options.state.save((state) => {
      const record = state.topics[sessionId]
      if (record === undefined) return
      record.status = 'failed'
      record.lastError = reason
      record.updatedAt = this.now()
    })
    this.options.warn?.(`session ${sessionId.slice(0, 8)}: ${reason}`)
    const label = displayTitle(this.record(sessionId)?.title, sessionId)
    // Fire-and-forget: a missing thread can be detected inside an outbox job,
    // and awaiting a notice here would deadlock that same queue.
    void this.options.outbox
      .send(
        undefined,
        `${OUTCOME.topicFailed} Topic creation for “${label}” failed: ${reason}. Retry it from /sessions.`,
        {
          maxChars: this.options.maxChars ?? 3500,
          replyMarkup: [
            [
              {
                text: 'Retry topic',
                callback_data: `retry:${sessionId}`,
              },
            ],
          ],
        },
      )
      .catch(() => undefined)
  }

  private resolveTitle(sessionId: string, title?: string): string {
    return displayTitle(title ?? this.options.titleFor(sessionId), sessionId)
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error'
}
