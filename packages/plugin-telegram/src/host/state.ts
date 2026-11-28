/**
 * Durable bridge state: atomic read/write, identity and binding, routing records,
 * the journaled inbox, pending questions, and the caps that only retire archived
 * or settled records. The file is derived routing data: a missing or unparsable
 * file starts from defaults.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Current state schema version; any other value starts from defaults. */
export const STATE_VERSION = 1

/** Archived topic mappings kept before the oldest are retired. */
export const MAX_ARCHIVED_TOPICS = 50
/** Settled journal receipts kept for archive reconciliation reports. */
export const MAX_SETTLED_RECEIPTS = 100
/** Pending or settled question records kept. */
export const MAX_QUESTIONS = 50
/** Staged inbox actions kept; staged actions are never evicted. */
export const MAX_INBOX = 500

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
  deliverySuspended: boolean
  suspensionReason?: string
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

/** Validate a topic record read from disk. */
function readTopic(value: unknown): TopicRecord | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.sessionId !== 'string') return undefined
  if (typeof value.title !== 'string') return undefined
  if (value.status !== 'creating' && value.status !== 'active' && value.status !== 'failed') {
    return undefined
  }
  const rawThreadId = value.threadId
  const threadId =
    typeof rawThreadId === 'number' && Number.isSafeInteger(rawThreadId) ? rawThreadId : null
  return {
    sessionId: value.sessionId,
    threadId,
    title: value.title,
    status: value.status,
    retryConsumed: value.retryConsumed === true,
    replacements: isFiniteNumber(value.replacements) ? value.replacements : 0,
    archived: value.archived === true,
    messageId: isFiniteNumber(value.messageId) ? value.messageId : null,
    createdAt: isFiniteNumber(value.createdAt) ? value.createdAt : 0,
    updatedAt: isFiniteNumber(value.updatedAt) ? value.updatedAt : 0,
    ...(typeof value.lastError === 'string' ? { lastError: value.lastError } : {}),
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

/** Validate an inbox or receipt entry read from disk. */
export function readInboxEntry(value: unknown): InboxEntry | undefined {
  if (!isRecord(value)) return undefined
  const updateId = value.updateId
  const offset = value.offset
  if (typeof updateId !== 'number' || !Number.isSafeInteger(updateId)) return undefined
  if (typeof offset !== 'number') return undefined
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
      .sort((left, right) => left.updateId - right.updateId)
  }
  if (Array.isArray(raw.receipts)) {
    state.receipts = raw.receipts.flatMap((entry) => {
      const parsed = readInboxEntry(entry)
      return parsed === undefined ? [] : [parsed]
    })
  }
  if (isFiniteNumber(raw.audienceVerifiedAt)) state.audienceVerifiedAt = raw.audienceVerifiedAt
  state.deliverySuspended = raw.deliverySuspended !== false
  if (typeof raw.suspensionReason === 'string') state.suspensionReason = raw.suspensionReason
  if (raw.deliverySuspended === false) delete state.suspensionReason
  return state
}

/** Atomic, durable state file access. */
export class StateStore {
  private current: BridgeState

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

  /** Replace the in-memory state, apply caps, and write it atomically. */
  save(mutator?: (state: BridgeState) => void): BridgeState {
    if (mutator !== undefined) mutator(this.current)
    this.applyCaps()
    this.write()
    return this.current
  }

  private write(): void {
    const target = this.path
    const temporary = `${target}.tmp`
    try {
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(temporary, `${JSON.stringify(this.current, null, 2)}\n`)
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

  /** Bound archived mappings, settled receipts, questions, and staged entries. */
  private applyCaps(): void {
    const state = this.current
    const archived = Object.values(state.topics)
      .filter((topic) => topic.archived)
      .sort((left, right) => left.updatedAt - right.updatedAt)
    for (const topic of archived.slice(0, Math.max(0, archived.length - MAX_ARCHIVED_TOPICS))) {
      delete state.topics[topic.sessionId]
    }
    if (state.receipts.length > MAX_SETTLED_RECEIPTS) {
      state.receipts = state.receipts.slice(-MAX_SETTLED_RECEIPTS)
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
    if (state.inbox.length > MAX_INBOX) {
      state.inbox = state.inbox
        .filter((entry) => entry.status === 'staged')
        .sort((left, right) => left.updateId - right.updateId)
        .slice(-MAX_INBOX)
    }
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
      state.botId = botId
      state.ownerId = ownerId
      return { reset: false }
    }
    // A different bot owns a different update stream: drop the offset too.
    if (botChanged) {
      this.current = defaultState()
      this.current.botId = botId
      this.current.ownerId = ownerId
    } else {
      state.botId = botId
      state.ownerId = ownerId
      state.boundChatId = undefined
      delete state.boundAt
      state.topics = {}
      state.questions = {}
      state.inbox = []
      state.receipts = []
      state.audienceVerifiedAt = undefined
      state.deliverySuspended = true
      state.suspensionReason = 'owner changed'
    }
    this.write()
    return { reset: true, reason: botChanged ? 'bot identity changed' : 'owner changed' }
  }

  /** Persist the binding before any session content is served. */
  bind(chatId: number): void {
    this.current.boundChatId = chatId
    this.current.boundAt = this.now()
    this.current.deliverySuspended = true
    this.current.suspensionReason = 'audience not verified'
    this.write()
  }

  /** Persist the audience verification result and delivery gate. */
  setAudience(verified: boolean, reason?: string): void {
    if (verified) {
      this.current.audienceVerifiedAt = this.now()
      this.current.deliverySuspended = false
      delete this.current.suspensionReason
    } else {
      this.current.audienceVerifiedAt = undefined
      this.current.deliverySuspended = true
      this.current.suspensionReason = reason ?? 'audience not verified'
    }
    this.write()
  }

  /** Whether the stored group id differs from the configured one. */
  bindingMismatch(chatId: number): boolean {
    return this.current.boundChatId !== undefined && this.current.boundChatId !== chatId
  }

  /** True when a page action is authorized for delivery. */
  isDeliveryEnabled(): boolean {
    return (
      this.current.boundChatId !== undefined &&
      !this.current.deliverySuspended &&
      this.current.audienceVerifiedAt !== undefined
    )
  }

  /** Append or replace the staged actions of one fetched page. */
  stage(entries: readonly InboxEntry[]): void {
    if (entries.length === 0) return
    const known = new Set(this.current.inbox.map((entry) => entry.updateId))
    for (const entry of entries) {
      if (!known.has(entry.updateId)) this.current.inbox.push(entry)
    }
    this.current.inbox.sort((left, right) => left.updateId - right.updateId)
    this.current.uncommittedOffset = Math.max(
      this.current.offset,
      ...this.current.inbox.map((entry) => entry.offset),
    )
    this.write()
  }

  /** Find one staged action by update id. */
  entry(updateId: number): InboxEntry | undefined {
    return this.current.inbox.find((entry) => entry.updateId === updateId)
  }

  /** Mark one staged action settled with its outcome. */
  settle(updateId: number, outcome: InboxEntry['outcome'], notice?: string): void {
    const entry = this.current.inbox.find((item) => item.updateId === updateId)
    if (entry === undefined) return
    entry.status = 'settled'
    entry.outcome = outcome
    if (notice !== undefined) entry.notice = notice
    this.write()
  }

  /**
   * Advance the committed offset across the contiguous prefix of settled
   * actions and retire them into the bounded receipt list.
   * @returns the committed offset after the advance.
   */
  advance(): number {
    const state = this.current
    if (state.inbox.length === 0) return state.offset
    if (state.offset === 0) {
      const first = state.inbox[0]
      if (first === undefined) return state.offset
      state.offset = first.updateId
    }
    for (;;) {
      const entry = state.inbox.find((item) => item.updateId === state.offset)
      if (entry === undefined || entry.status !== 'settled') break
      state.inbox = state.inbox.filter((item) => item !== entry)
      state.receipts.push(entry)
      state.offset = entry.offset
    }
    // Staged actions below the committed offset can only be stale copies.
    state.inbox = state.inbox.filter((entry) => entry.updateId >= state.offset)
    if (state.receipts.length > MAX_SETTLED_RECEIPTS) {
      state.receipts = state.receipts.slice(-MAX_SETTLED_RECEIPTS)
    }
    this.write()
    return state.offset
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
    let delivered = 0
    let skipped = 0
    for (const entry of this.current.inbox) {
      if (entry.kind !== 'prompt') continue
      if (entry.status === 'settled' && entry.outcome === 'delivered') delivered += 1
      else skipped += 1
    }
    for (const receipt of this.current.receipts) {
      if (receipt.kind !== 'prompt') continue
      if (receipt.outcome === 'delivered') delivered += 1
      else if (receipt.outcome === 'skipped') skipped += 1
    }
    this.current.inbox = []
    this.current.receipts = []
    this.current.topics = {}
    this.current.questions = {}
    this.current.audienceVerifiedAt = undefined
    this.current.deliverySuspended = true
    this.current.suspensionReason = 'audience not verified'
    return { delivered, skipped }
  }

  /** Record the explicit archive marker for one session and return its mapping. */
  archiveTopic(sessionId: string): TopicRecord | undefined {
    const topic = this.current.topics[sessionId]
    if (topic === undefined) return undefined
    topic.archived = true
    topic.updatedAt = this.now()
    this.write()
    return topic
  }
}
