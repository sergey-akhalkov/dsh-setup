/**
 * Durable bridge state: atomic read/write, identity and binding, routing records,
 * the journaled inbox, pending questions, and the caps that only retire archived
 * or settled records. The file is derived routing data: a missing or unparsable
 * file starts from defaults.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { UPDATE_RETENTION_MS } from './poll.js'
import { UNTITLED } from './title.js'

/** Current state schema version; any other value starts from defaults. */
export const STATE_VERSION = 1

/** Archived topic mappings kept before the oldest are retired. */
export const MAX_ARCHIVED_TOPICS = 50
/** Settled journal receipts kept for archive reconciliation reports. */
export const MAX_SETTLED_RECEIPTS = 100
/** Pending or settled question records kept. */
export const MAX_QUESTIONS = 50
/** Question callback ids kept for replay deduplication. */
export const MAX_CALLBACK_RECEIPTS = 200
/** Telegram may abandon sequential update ids after a week without updates. */
export const UPDATE_CURSOR_RESET_MS = 7 * 24 * 60 * 60 * 1000

/** One forum topic mapped to one root session. */
export interface TopicRecord {
  readonly sessionId: string
  threadId: number | null
  title: string
  status: 'creating' | 'active' | 'failed'
  /** The one automatic retry recorded before it is issued. */
  retryConsumed: boolean
  /** Automatic replacement creations issued for a missing thread. */
  replacements: number
  archived: boolean
  messageId: number | null
  createdAt: number
  updatedAt: number
  lastError?: string
  /** A quiet archive rename still awaits a successful edit. */
  archiveRenamePending?: boolean
}

/** One journaled update action. Prompts carry the exact text and target. */
export interface InboxEntry {
  readonly updateId: number
  /** The next Telegram offset once this update settles. */
  readonly offset: number
  readonly kind: 'prompt' | 'command' | 'callback' | 'ignore'
  status: 'staged' | 'settled'
  createdAt: number
  text?: string
  sessionId?: string
  threadId?: number
  requestId?: string
  command?: string
  callbackData?: string
  args?: Readonly<Record<string, string | number>>
  outcome?: 'delivered' | 'skipped' | 'invalid' | 'failed'
  notice?: string
}

/** One serialized question of a pending call. */
export interface QuestionRecordItem {
  readonly id: string
  readonly question: string
  readonly detail?: string
  readonly header?: string
  readonly options: readonly { readonly label: string; readonly description?: string }[]
  readonly multiSelect: boolean
  readonly intentKind?: 'approval' | 'plan-review'
}

/** One actionable question message and its answer progress. */
export interface QuestionRecord {
  readonly callRef: string
  readonly callId: string
  readonly sessionId: string
  threadId: number
  /** Only the current copy may answer; a retry writes a new copy id. */
  copyId: string
  messageId: number | null
  readonly questions: readonly QuestionRecordItem[]
  /** Selected labels per question, parallel to `questions`. */
  selections: string[][]
  state: 'open' | 'settled' | 'expired'
  createdAt: number
  updatedAt: number
}

/** Everything the bridge persists. */
export interface BridgeState {
  version: 1
  botId?: number
  ownerId?: number
  boundChatId?: number
  boundAt?: number
  /** Committed `getUpdates` offset: the next update id to consume. */
  offset: number
  /** Highest offset of a staged, not yet committed page. */
  uncommittedOffset: number
  topics: Record<string, TopicRecord>
  questions: Record<string, QuestionRecord>
  inbox: InboxEntry[]
  receipts: InboxEntry[]
  audienceVerifiedAt?: number
  /** End of the window in which membership monitoring is current. */
  audienceExpiresAt?: number
  /** Notices deferred while delivery was gated, flushed after verification. */
  pendingNotices: PendingNotice[]
  /** Prompt outcomes since the current binding, independent of receipt retention. */
  deliveredSinceBind: number
  skippedSinceBind: number
  /** A completed rebind report awaiting acknowledgement in the verified group. */
  pendingRebindReport?: { readonly delivered: number; readonly skipped: number }
  /** When a non-empty update page last arrived (Telegram cursor reset detection). */
  lastUpdateAt?: number
  /** Telegram read cursor after a quiet-week id reset; offset stays journal order. */
  telegramCursor?: number
  /** Lowest staged update id that predates a cursor reset and must still drain. */
  resetFloor?: number
  /** Recent question callback ids, persisted with their selection change. */
  callbackReceipts: string[]
  deliverySuspended: boolean
  suspensionReason?: string
}

/** One owner notice waiting for delivery to reopen. */
export interface PendingNotice {
  readonly id: string
  /** The group this notice must be delivered in; never crosses a rebind. */
  readonly chatId?: number
  readonly threadId?: number
  readonly text: string
  readonly createdAt: number
}

/** Fresh defaults for a machine with no usable state file. */
export function defaultState(): BridgeState {
  return {
    version: STATE_VERSION,
    offset: 0,
    uncommittedOffset: 0,
    topics: {},
    questions: {},
    inbox: [],
    receipts: [],
    pendingNotices: [],
    deliveredSinceBind: 0,
    skippedSinceBind: 0,
    callbackReceipts: [],
    deliverySuspended: true,
    suspensionReason: 'not bound',
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isSafeId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** Validate a topic record read from disk. */
function readTopic(value: unknown): TopicRecord | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.sessionId !== 'string') return undefined
  if (value.status !== 'creating' && value.status !== 'active' && value.status !== 'failed') {
    return undefined
  }
  const rawThreadId = value.threadId
  const threadId =
    typeof rawThreadId === 'number' && Number.isSafeInteger(rawThreadId) ? rawThreadId : null
  return {
    sessionId: value.sessionId,
    threadId,
    // A missing title must not drop a live mapping; the formatter renders it Untitled.
    title: typeof value.title === 'string' ? value.title : UNTITLED,
    status: value.status,
    retryConsumed: value.retryConsumed === true,
    replacements: isFiniteNumber(value.replacements) ? value.replacements : 0,
    archived: value.archived === true,
    messageId: isFiniteNumber(value.messageId) ? value.messageId : null,
    createdAt: isFiniteNumber(value.createdAt) ? value.createdAt : 0,
    updatedAt: isFiniteNumber(value.updatedAt) ? value.updatedAt : 0,
    ...(typeof value.lastError === 'string' ? { lastError: value.lastError } : {}),
    ...(value.archiveRenamePending === true ? { archiveRenamePending: true } : {}),
  }
}

const COMMANDS = new Set([
  'start',
  'stop',
  'sessions',
  'panel',
  'membership',
  'select',
  'retry',
  'reply',
])
const OUTCOMES = new Set(['delivered', 'skipped', 'invalid', 'failed'])

/**
 * Validate an inbox or receipt entry read from disk. The next offset must be
 * exactly `updateId + 1`; a corrupt offset could otherwise retire valid ids.
 */
export function readInboxEntry(value: unknown): InboxEntry | undefined {
  if (!isRecord(value)) return undefined
  const updateId = value.updateId
  const offset = value.offset
  if (!isSafeId(updateId) || !isSafeId(offset)) return undefined
  if (offset !== updateId + 1) return undefined
  if (value.kind !== 'prompt' && value.kind !== 'command' && value.kind !== 'callback') {
    if (value.kind !== 'ignore') return undefined
  }
  if (value.status !== 'staged' && value.status !== 'settled') return undefined
  if (
    value.kind === 'prompt' &&
    (typeof value.text !== 'string' ||
      typeof value.sessionId !== 'string' ||
      typeof value.requestId !== 'string')
  ) {
    return undefined
  }
  if (
    value.command !== undefined &&
    (typeof value.command !== 'string' || !COMMANDS.has(value.command))
  ) {
    return undefined
  }
  const outcome = value.outcome
  if (outcome !== undefined && (typeof outcome !== 'string' || !OUTCOMES.has(outcome))) {
    return undefined
  }
  return {
    updateId,
    offset,
    kind: value.kind,
    status: value.status,
    createdAt: isFiniteNumber(value.createdAt) ? value.createdAt : 0,
    ...(typeof value.text === 'string' ? { text: value.text } : {}),
    ...(typeof value.sessionId === 'string' ? { sessionId: value.sessionId } : {}),
    ...(isFiniteNumber(value.threadId) ? { threadId: value.threadId } : {}),
    ...(typeof value.requestId === 'string' ? { requestId: value.requestId } : {}),
    ...(typeof value.command === 'string' ? { command: value.command } : {}),
    ...(typeof value.callbackData === 'string' ? { callbackData: value.callbackData } : {}),
    ...(isRecord(value.args)
      ? {
          args: Object.fromEntries(
            Object.entries(value.args).filter(
              (entry): entry is [string, string | number] =>
                typeof entry[1] === 'string' || isFiniteNumber(entry[1]),
            ),
          ),
        }
      : {}),
    ...(typeof outcome === 'string' ? { outcome: outcome as InboxEntry['outcome'] } : {}),
    ...(typeof value.notice === 'string' ? { notice: value.notice } : {}),
  }
}

function readQuestionItem(value: unknown): QuestionRecordItem | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.question !== 'string') {
    return undefined
  }
  const options = Array.isArray(value.options)
    ? value.options.flatMap((option) => {
        if (!isRecord(option) || typeof option.label !== 'string') return []
        return [
          {
            label: option.label,
            ...(typeof option.description === 'string' ? { description: option.description } : {}),
          },
        ]
      })
    : []
  const intentKind =
    value.intentKind === 'approval' || value.intentKind === 'plan-review'
      ? value.intentKind
      : undefined
  return {
    id: value.id,
    question: value.question,
    ...(typeof value.detail === 'string' ? { detail: value.detail } : {}),
    ...(typeof value.header === 'string' ? { header: value.header } : {}),
    options,
    multiSelect: value.multiSelect === true,
    ...(intentKind === undefined ? {} : { intentKind }),
  }
}

/** Validate a pending question record read from disk. */
function readQuestion(value: unknown): QuestionRecord | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.callRef !== 'string' || typeof value.callId !== 'string') return undefined
  if (typeof value.sessionId !== 'string' || typeof value.copyId !== 'string') return undefined
  const threadId = value.threadId
  if (typeof threadId !== 'number' || !Number.isSafeInteger(threadId)) return undefined
  if (value.state !== 'open' && value.state !== 'settled' && value.state !== 'expired') {
    return undefined
  }
  if (!Array.isArray(value.questions)) return undefined
  const questions = value.questions.flatMap((item) => {
    const parsed = readQuestionItem(item)
    return parsed === undefined ? [] : [parsed]
  })
  if (questions.length !== value.questions.length || questions.length === 0) return undefined
  const selections = Array.isArray(value.selections)
    ? questions.map((_question, index) => {
        const raw = value.selections
        const row = Array.isArray(raw) ? raw[index] : undefined
        return Array.isArray(row)
          ? row.filter((label): label is string => typeof label === 'string')
          : []
      })
    : questions.map(() => [])
  return {
    callRef: value.callRef,
    callId: value.callId,
    sessionId: value.sessionId,
    threadId,
    copyId: value.copyId,
    messageId: isFiniteNumber(value.messageId) ? value.messageId : null,
    questions,
    selections,
    state: value.state,
    createdAt: isFiniteNumber(value.createdAt) ? value.createdAt : 0,
    updatedAt: isFiniteNumber(value.updatedAt) ? value.updatedAt : 0,
  }
}

/** Parse one state document; any unreadable or foreign shape falls back to defaults. */
export function parseState(raw: unknown): BridgeState {
  if (!isRecord(raw) || raw.version !== STATE_VERSION) return defaultState()
  const state = defaultState()
  if (isFiniteNumber(raw.botId)) state.botId = raw.botId
  if (isFiniteNumber(raw.ownerId)) state.ownerId = raw.ownerId
  if (isFiniteNumber(raw.boundChatId)) state.boundChatId = raw.boundChatId
  if (isFiniteNumber(raw.boundAt)) state.boundAt = raw.boundAt
  if (isFiniteNumber(raw.offset) && raw.offset >= 0) state.offset = raw.offset
  if (isFiniteNumber(raw.uncommittedOffset) && raw.uncommittedOffset >= 0) {
    state.uncommittedOffset = raw.uncommittedOffset
  }
  if (isRecord(raw.topics)) {
    for (const value of Object.values(raw.topics)) {
      const topic = readTopic(value)
      if (topic !== undefined) state.topics[topic.sessionId] = topic
    }
  }
  if (isRecord(raw.questions)) {
    for (const value of Object.values(raw.questions)) {
      const question = readQuestion(value)
      if (question !== undefined) state.questions[question.callRef] = question
    }
  }
  if (Array.isArray(raw.inbox)) {
    state.inbox = raw.inbox
      .flatMap((entry) => {
        const parsed = readInboxEntry(entry)
        return parsed === undefined ? [] : [parsed]
      })
      // A restored action below the committed cursor already ran.
      .filter((entry) => entry.updateId >= state.offset)
      .sort((left, right) => left.updateId - right.updateId)
  }
  if (Array.isArray(raw.pendingNotices)) {
    state.pendingNotices = raw.pendingNotices.flatMap((value, index) => {
      if (!isRecord(value) || typeof value.text !== 'string') return []
      return [
        {
          id: typeof value.id === 'string' ? value.id : `notice-${String(index)}`,
          ...(isFiniteNumber(value.chatId) ? { chatId: value.chatId } : {}),
          ...(isFiniteNumber(value.threadId) ? { threadId: value.threadId } : {}),
          text: value.text,
          createdAt: isFiniteNumber(value.createdAt) ? value.createdAt : 0,
        },
      ]
    })
  }
  if (isFiniteNumber(raw.deliveredSinceBind) && raw.deliveredSinceBind >= 0) {
    state.deliveredSinceBind = raw.deliveredSinceBind
  }
  if (isFiniteNumber(raw.skippedSinceBind) && raw.skippedSinceBind >= 0) {
    state.skippedSinceBind = raw.skippedSinceBind
  }
  if (
    isRecord(raw.pendingRebindReport) &&
    isFiniteNumber(raw.pendingRebindReport.delivered) &&
    isFiniteNumber(raw.pendingRebindReport.skipped)
  ) {
    state.pendingRebindReport = {
      delivered: raw.pendingRebindReport.delivered,
      skipped: raw.pendingRebindReport.skipped,
    }
  }
  if (isFiniteNumber(raw.lastUpdateAt)) state.lastUpdateAt = raw.lastUpdateAt
  if (isFiniteNumber(raw.telegramCursor) && raw.telegramCursor >= 0) {
    state.telegramCursor = raw.telegramCursor
  }
  if (isFiniteNumber(raw.resetFloor) && raw.resetFloor >= 0) state.resetFloor = raw.resetFloor
  if (Array.isArray(raw.callbackReceipts)) {
    state.callbackReceipts = raw.callbackReceipts
      .filter((value): value is string => typeof value === 'string')
      .slice(-MAX_CALLBACK_RECEIPTS)
  }
  if (Array.isArray(raw.receipts)) {
    state.receipts = raw.receipts.flatMap((entry) => {
      const parsed = readInboxEntry(entry)
      return parsed === undefined ? [] : [parsed]
    })
  }
  if (isFiniteNumber(raw.audienceVerifiedAt)) state.audienceVerifiedAt = raw.audienceVerifiedAt
  if (isFiniteNumber(raw.audienceExpiresAt)) state.audienceExpiresAt = raw.audienceExpiresAt
  state.deliverySuspended = raw.deliverySuspended !== false
  if (typeof raw.suspensionReason === 'string') state.suspensionReason = raw.suspensionReason
  if (raw.deliverySuspended === false) delete state.suspensionReason
  return state
}

/** Atomic, durable state file access. */
export class StateStore {
  private current: BridgeState
  /**
   * In-process delivery gate: a restored file is routing data, never proof that
   * this host verified the audience. Only a fresh `setAudience(true)` opens it.
   */
  private audienceActive = false
  /** Bumped on every delivery-gate transition; observers detect a closed window. */
  private deliveryGeneration = 0
  /** A retiring plugin instance may no longer write bridge state. */
  private revoked = false

  constructor(
    readonly path: string,
    private readonly now: () => number = Date.now,
  ) {
    this.current = this.load()
  }

  /** The current in-memory state. Mutate through the store only. */
  get state(): BridgeState {
    return this.current
  }

  /** Read and validate the file; a missing or unparsable file starts from defaults. */
  private load(): BridgeState {
    try {
      return parseState(JSON.parse(readFileSync(this.path, 'utf8')))
    } catch {
      return defaultState()
    }
  }

  /**
   * Apply one transition, write it atomically, and roll the in-memory state back
   * to the last durable snapshot when the write fails. An action that was never
   * persisted therefore never becomes replay-eligible in this process.
   */
  save(mutator?: (state: BridgeState) => void): BridgeState {
    // A retired instance's asynchronous completion must not resurrect old routing.
    if (this.revoked) return this.current
    if (mutator !== undefined) mutator(this.current)
    this.applyCaps(this.current)
    try {
      this.writeTo(this.current)
    } catch (error) {
      this.current = this.load()
      throw error
    }
    return this.current
  }

  private writeTo(state: BridgeState): void {
    const target = this.path
    const temporary = `${target}.tmp`
    try {
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`)
      renameSync(temporary, target)
    } catch (error) {
      try {
        rmSync(temporary, { force: true })
      } catch {
        // Nothing left to clean up.
      }
      throw error
    }
  }

  /** Bound archived mappings, settled receipts, and questions. Live records stay. */
  private applyCaps(state: BridgeState): void {
    const archived = Object.values(state.topics).filter((topic) => topic.archived)
    // A pending archive rename still needs its thread/name; keep it until the
    // edit succeeds, even when the routing map exceeds its retention bound.
    const pendingRenames = archived.filter((topic) => topic.archiveRenamePending === true)
    const retireable = archived
      .filter((topic) => topic.archiveRenamePending !== true)
      .sort((left, right) => left.updatedAt - right.updatedAt)
    const room = Math.max(0, MAX_ARCHIVED_TOPICS - pendingRenames.length)
    for (const topic of retireable.slice(0, Math.max(0, retireable.length - room))) {
      delete state.topics[topic.sessionId]
    }
    if (state.receipts.length > MAX_SETTLED_RECEIPTS) {
      state.receipts = state.receipts.slice(-MAX_SETTLED_RECEIPTS)
    }
    if (state.callbackReceipts.length > MAX_CALLBACK_RECEIPTS) {
      state.callbackReceipts = state.callbackReceipts.slice(-MAX_CALLBACK_RECEIPTS)
    }
    const questions = Object.values(state.questions)
    if (questions.length > MAX_QUESTIONS) {
      const settled = questions
        .filter((question) => question.state !== 'open')
        .sort((left, right) => left.updatedAt - right.updatedAt)
      for (const question of settled.slice(0, questions.length - MAX_QUESTIONS)) {
        delete state.questions[question.callRef]
      }
      const remaining = Object.values(state.questions)
      if (remaining.length > MAX_QUESTIONS) {
        const oldest = remaining
          .filter((question) => question.state === 'open')
          .sort((left, right) => left.updatedAt - right.updatedAt)
        for (const question of oldest.slice(0, remaining.length - MAX_QUESTIONS)) {
          delete state.questions[question.callRef]
        }
      }
    }
    // Staged actions are never evicted: dropping one would lose a retryable prompt.
  }

  /** Set the bot/owner identity, resetting routing on a change. */
  confirmIdentity(
    botId: number,
    ownerId: number,
  ): { readonly reset: boolean; readonly reason?: string } {
    const state = this.current
    const botChanged = state.botId !== undefined && state.botId !== botId
    const ownerChanged = state.ownerId !== undefined && state.ownerId !== ownerId
    if (!botChanged && !ownerChanged) {
      this.save((state) => {
        state.botId = botId
        state.ownerId = ownerId
      })
      return { reset: false }
    }
    // A different bot owns a different update stream: drop the offset too.
    if (botChanged) {
      const next = defaultState()
      next.botId = botId
      next.ownerId = ownerId
      this.writeTo(next)
      this.current = next
      this.audienceActive = false
    } else {
      this.save((state) => {
        state.botId = botId
        state.ownerId = ownerId
        state.boundChatId = undefined
        delete state.boundAt
        state.topics = {}
        state.questions = {}
        state.inbox = []
        state.receipts = []
        state.audienceVerifiedAt = undefined
        state.audienceExpiresAt = undefined
        state.deliverySuspended = true
        state.suspensionReason = 'owner changed'
        state.pendingNotices = []
        this.clearTransitionState(state)
        state.pendingRebindReport = undefined
      })
      this.audienceActive = false
    }
    return { reset: true, reason: botChanged ? 'bot identity changed' : 'owner changed' }
  }

  /** Revoke this instance's authority to persist bridge state. */
  revoke(): void {
    this.revoked = true
    this.audienceActive = false
    this.deliveryGeneration += 1
  }

  /** Whether this instance has been retired (writes are no longer durable). */
  isRevoked(): boolean {
    return this.revoked
  }

  /** The current delivery-gate generation; a change means the gate transitioned. */
  deliveryEpoch(): number {
    return this.deliveryGeneration
  }

  /** Close the in-memory delivery gate without requiring a disk write. */
  closeGate(reason: string): void {
    this.audienceActive = false
    this.current.deliverySuspended = true
    this.current.suspensionReason = reason
    this.deliveryGeneration += 1
  }

  /** Re-establish the Telegram read cursor without discarding staged actions. */
  resetUpdateCursor(firstUpdateId: number, now: number): void {
    if (this.revoked) return
    const staged = this.current.inbox
      .filter((entry) => entry.status === 'staged')
      .map((entry) => entry.updateId)
    this.current.telegramCursor = firstUpdateId
    this.current.resetFloor = Math.min(firstUpdateId, ...staged)
    this.current.offset = firstUpdateId
    this.current.uncommittedOffset = firstUpdateId
    this.current.lastUpdateAt = now
  }

  /** Retire old-group notices on rebind or identity change. */
  private clearTransitionState(state: BridgeState): void {
    state.deliveredSinceBind = 0
    state.skippedSinceBind = 0
    state.pendingRebindReport = undefined
    state.lastUpdateAt = undefined
  }

  /** Persist the binding before any session content is served. */
  bind(chatId: number): void {
    this.audienceActive = false
    this.deliveryGeneration += 1
    this.save((state) => {
      state.boundChatId = chatId
      state.boundAt = this.now()
      state.deliverySuspended = true
      state.suspensionReason = 'audience not verified'
      state.audienceVerifiedAt = undefined
      state.audienceExpiresAt = undefined
      state.pendingNotices = []
      this.clearTransitionState(state)
    })
  }

  /** Persist the audience verification result and delivery gate. */
  setAudience(verified: boolean, reason?: string): void {
    const wasEnabled = this.isDeliveryEnabled()
    if (verified) {
      const now = this.now()
      this.save((state) => {
        state.audienceVerifiedAt = now
        state.audienceExpiresAt = now + UPDATE_RETENTION_MS
        state.deliverySuspended = false
        delete state.suspensionReason
      })
      this.audienceActive = true
    } else {
      this.audienceActive = false
      this.save((state) => {
        state.audienceVerifiedAt = undefined
        state.audienceExpiresAt = undefined
        state.deliverySuspended = true
        state.suspensionReason = reason ?? 'audience not verified'
      })
    }
    if (wasEnabled !== this.isDeliveryEnabled()) this.deliveryGeneration += 1
  }

  /**
   * Extend the monitoring deadline from the successful fetch time, never from a
   * later drain completion, and never revive an expired verification.
   */
  refreshAudienceDeadline(fetchedAt: number = this.now()): void {
    if (!this.audienceActive || this.current.deliverySuspended) return
    const deadline = this.current.audienceExpiresAt
    if (deadline === undefined || fetchedAt > deadline) return
    // A fresh verification completed after this fetch already owns the deadline.
    if ((this.current.audienceVerifiedAt ?? 0) > fetchedAt) return
    this.save((state) => {
      state.audienceExpiresAt = fetchedAt + UPDATE_RETENTION_MS
    })
  }

  /** Whether the stored group id differs from the configured one. */
  bindingMismatch(chatId: number): boolean {
    return this.current.boundChatId !== undefined && this.current.boundChatId !== chatId
  }

  /** True when a page action is authorized for delivery right now. */
  isDeliveryEnabled(): boolean {
    return (
      this.audienceActive &&
      this.current.boundChatId !== undefined &&
      !this.current.deliverySuspended &&
      this.current.audienceVerifiedAt !== undefined &&
      this.current.audienceExpiresAt !== undefined &&
      this.now() <= this.current.audienceExpiresAt
    )
  }

  /** Append the staged actions of one fetched page. */
  stage(entries: readonly InboxEntry[]): void {
    if (entries.length === 0) return
    this.save((state) => {
      // A re-delivered update whose receipt was already retired is a stale copy.
      const known = new Set([
        ...state.inbox.map((entry) => entry.updateId),
        ...state.receipts.map((entry) => entry.updateId),
      ])
      for (const entry of entries) {
        // A redelivered update below the committed cursor was already consumed,
        // unless it predates a quiet-week cursor reset and still needs draining.
        if (
          entry.updateId < state.offset &&
          (state.resetFloor === undefined || entry.updateId < state.resetFloor)
        ) {
          continue
        }
        if (!known.has(entry.updateId)) {
          state.inbox.push(entry)
          known.add(entry.updateId)
        }
      }
      state.inbox.sort((left, right) => left.updateId - right.updateId)
      state.uncommittedOffset = Math.max(state.offset, ...state.inbox.map((entry) => entry.offset))
      if (state.telegramCursor !== undefined) {
        state.telegramCursor = Math.max(
          state.telegramCursor,
          ...entries.map((entry) => entry.offset),
        )
      }
    })
  }

  /** Find one staged action by update id. */
  entry(updateId: number): InboxEntry | undefined {
    return this.current.inbox.find((entry) => entry.updateId === updateId)
  }

  /** Mark one staged action settled with its outcome. */
  settle(updateId: number, outcome: InboxEntry['outcome'], notice?: string): void {
    this.save((state) => {
      const entry = state.inbox.find((item) => item.updateId === updateId)
      if (entry === undefined) return
      const firstSettlement = entry.status !== 'settled'
      entry.status = 'settled'
      entry.outcome = outcome
      if (notice !== undefined) entry.notice = notice
      // Transition totals survive the rolling receipt history.
      if (firstSettlement && entry.kind === 'prompt') {
        if (outcome === 'delivered') state.deliveredSinceBind += 1
        else if (outcome === 'skipped') state.skippedSinceBind += 1
      }
    })
  }

  /**
   * Retire the settled prefix into the bounded receipt list and advance the
   * committed offset across absent server-pruned ids. An unsettled received
   * action is never dropped; the drain processes it in Telegram order even when
   * its id is above the committed offset.
   * @returns the committed offset after the advance.
   */
  advance(): number {
    if (this.current.inbox.length === 0) return this.current.offset
    this.save((state) => {
      state.inbox.sort((left, right) => left.updateId - right.updateId)
      const first = state.inbox[0]
      if (first === undefined) return
      if (state.offset === 0) state.offset = first.updateId
      for (;;) {
        const entry = state.inbox[0]
        if (entry === undefined || entry.status !== 'settled') break
        state.inbox.shift()
        state.receipts.push(entry)
        // `readInboxEntry` guarantees this equals updateId + 1 on reload.
        state.offset = Math.max(state.offset, entry.offset)
      }
      if (state.inbox.length === 0) delete state.resetFloor
      if (state.telegramCursor !== undefined) {
        state.telegramCursor = Math.max(state.telegramCursor, state.offset)
      }
      if (state.receipts.length > MAX_SETTLED_RECEIPTS) {
        state.receipts = state.receipts.slice(-MAX_SETTLED_RECEIPTS)
      }
    })
    return this.current.offset
  }

  /** Read the durable receipt for one session, newest first. */
  receiptFor(sessionId: string): InboxEntry | undefined {
    return [...this.current.receipts].reverse().find((entry) => entry.sessionId === sessionId)
  }

  /**
   * Settle the old binding's records for a rebind: admitted-and-flushed entries
   * report delivered, never-admitted entries report skipped, and routing records
   * and thread mappings are dropped because thread ids are chat-scoped.
   * @returns delivered and skipped journal counts.
   */
  settleForRebind(): { readonly delivered: number; readonly skipped: number } {
    let report = { delivered: 0, skipped: 0 }
    this.audienceActive = false
    this.deliveryGeneration += 1
    this.save((state) => {
      let receiptDelivered = 0
      let receiptSkipped = 0
      for (const receipt of state.receipts) {
        if (receipt.kind !== 'prompt') continue
        if (receipt.outcome === 'delivered') receiptDelivered += 1
        else if (receipt.outcome === 'skipped') receiptSkipped += 1
      }
      // Totals cover evicted receipts; receipts cover files written before them.
      const delivered = Math.max(state.deliveredSinceBind, receiptDelivered)
      let skipped = Math.max(state.skippedSinceBind, receiptSkipped)
      for (const entry of state.inbox) {
        if (entry.kind !== 'prompt') continue
        if (entry.status === 'settled') continue
        skipped += 1
      }
      state.inbox = []
      state.receipts = []
      state.topics = {}
      state.questions = {}
      state.pendingNotices = []
      state.audienceVerifiedAt = undefined
      state.audienceExpiresAt = undefined
      state.deliverySuspended = true
      state.suspensionReason = 'audience not verified'
      this.clearTransitionState(state)
      state.pendingRebindReport = { delivered, skipped }
      report = { delivered, skipped }
    })
    return report
  }

  /**
   * Rebind and retire the old group's records in one atomic write: the new chat
   * id, the delivered/skipped outcomes resolved by the caller, and the
   * authorizing command's committed offset land together. A crash therefore
   * cannot erase the staged `/start` while keeping the old binding.
   */
  rebind(
    chatId: number,
    authorizingOffset: number,
    outcomes: ReadonlyMap<number, InboxEntry['outcome']> = new Map(),
  ): { readonly delivered: number; readonly skipped: number } {
    let report = { delivered: 0, skipped: 0 }
    this.audienceActive = false
    this.deliveryGeneration += 1
    this.save((state) => {
      let receiptDelivered = 0
      let receiptSkipped = 0
      for (const receipt of state.receipts) {
        if (receipt.kind !== 'prompt') continue
        if (receipt.outcome === 'delivered') receiptDelivered += 1
        else if (receipt.outcome === 'skipped') receiptSkipped += 1
      }
      let delivered = Math.max(state.deliveredSinceBind, receiptDelivered)
      let skipped = Math.max(state.skippedSinceBind, receiptSkipped)
      for (const entry of state.inbox) {
        if (entry.kind !== 'prompt') continue
        if (entry.status === 'settled') continue
        const outcome = outcomes.get(entry.updateId)
        if (outcome === 'delivered') delivered += 1
        else skipped += 1
      }
      state.inbox = []
      state.receipts = []
      state.topics = {}
      state.questions = {}
      state.pendingNotices = []
      state.audienceVerifiedAt = undefined
      state.audienceExpiresAt = undefined
      state.deliverySuspended = true
      state.suspensionReason = 'audience not verified'
      state.boundChatId = chatId
      state.boundAt = this.now()
      state.offset = Math.max(state.offset, authorizingOffset)
      state.uncommittedOffset = Math.max(state.uncommittedOffset, authorizingOffset)
      this.clearTransitionState(state)
      state.pendingRebindReport = { delivered, skipped }
      report = { delivered, skipped }
    })
    return report
  }

  /** Clear a completed rebind report after its notice is acknowledged. */
  clearRebindReport(): void {
    this.save((state) => {
      state.pendingRebindReport = undefined
    })
  }

  /** Record the explicit archive marker for one session and return its mapping. */
  archiveTopic(sessionId: string): TopicRecord | undefined {
    const topic = this.current.topics[sessionId]
    if (topic === undefined) return undefined
    topic.archived = true
    // The quiet rename stays pending until an edit actually succeeds.
    if (topic.threadId !== null) topic.archiveRenamePending = true
    topic.updatedAt = this.now()
    this.save()
    return topic
  }
}
