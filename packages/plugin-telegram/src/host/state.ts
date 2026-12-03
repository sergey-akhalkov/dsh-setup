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

/** One archive rename waiting for a successful quiet edit, kept apart from its mapping. */
export interface ArchiveRenameRecord {
  readonly threadId: number
  readonly title: string
  updatedAt: number
}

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
  /** One response-lost recovery was already granted for this mapping. */
  unknownObserved?: boolean
  /** The last creation outcome that was a definite refusal, not a lost response. */
  lastAttempt?: 'rate-limited' | 'unknown'
  /** The marker a cold selection asked for, kept across a recorded retry. */
  desiredState?: 'working' | 'idle'
  /** A topic created for one `/new` operation: its automatic creation retry is suppressed. */
  newOperation?: boolean
}

/** One journaled update action. Prompts carry the exact text and target. */
export interface InboxEntry {
  /** The Telegram update stream; a quiet-week id reset starts a new one. */
  readonly stream: number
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
  /** The chat the update came from; a rebind retires another group's actions. */
  sourceChatId?: number
  /** A staged command already passed the bot addressee check in this version. */
  addresseeValidated?: boolean
  args?: Readonly<Record<string, string | number>>
  outcome?: 'delivered' | 'skipped' | 'invalid' | 'failed'
  notice?: string
}

/**
 * Whether a staged entry already carries an admitted idea that must be reconciled
 * like a prompt: a `/new` command counts once its returned session id and the
 * idea's request identity are recorded.
 */
export function isPromptBearing(entry: InboxEntry): boolean {
  return (
    entry.kind === 'prompt' ||
    (entry.kind === 'command' &&
      entry.command === 'new' &&
      entry.sessionId !== undefined &&
      entry.requestId !== undefined)
  )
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
  /** Every message carrying this copy's marker (multipart forms); absent in legacy records. */
  messageIds?: number[]
  /** A timely answer is staged and must be retried until terminal. */
  replyPending?: boolean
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
  /** The configured instance this binding belongs to; absent in pre-instance files. */
  instanceId?: string
  boundChatId?: number
  boundAt?: number
  /** The current Telegram update stream; a quiet-week id reset increments it. */
  stream: number
  /** Committed offset of the current stream: the next update id to consume. */
  offset: number
  /** Highest offset of a staged, not yet committed current-stream page. */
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
  /**
   * Archive renames whose mapping was retired by the archived-mapping cap; the
   * quiet edit still retries without keeping routing data.
   */
  archiveRenames: Record<string, ArchiveRenameRecord>
  /** Recent question callback ids, persisted with their selection change. */
  callbackReceipts: string[]
  /** Archived prompt settlements already reported by archive reconciliation. */
  archiveReported: string[]
  /** Highest direct owner-message sequence claimed per session, for the echo. */
  ownerEcho: Record<string, number>
  deliverySuspended: boolean
  suspensionReason?: string
}

/**
 * The binding exactly as stored on disk, captured before any identity write.
 * An absent field was not stored: it never becomes a match by later filling.
 */
export interface BindingSnapshot {
  readonly botId?: number
  readonly ownerId?: number
  readonly instanceId?: string
  readonly boundChatId?: number
}

/** The configured identity the one-time instance migration compares against. */
export interface BindingIdentity {
  readonly botId: number
  readonly ownerId: number
  readonly chatId: number
  readonly instanceId: string
}

/** One owner notice waiting for delivery to reopen. */
export interface PendingNotice {
  readonly id: string
  /** The group this notice must be delivered in; a legacy unscoped notice is retired. */
  readonly chatId: number
  readonly threadId?: number
  readonly text: string
  readonly createdAt: number
}

/** Fresh defaults for a machine with no usable state file. */
export function defaultState(): BridgeState {
  return {
    version: STATE_VERSION,
    stream: 0,
    offset: 0,
    uncommittedOffset: 0,
    topics: {},
    questions: {},
    inbox: [],
    receipts: [],
    pendingNotices: [],
    deliveredSinceBind: 0,
    skippedSinceBind: 0,
    archiveRenames: {},
    callbackReceipts: [],
    archiveReported: [],
    ownerEcho: {},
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

/** A thread, message, or user id: a positive safe integer. */
function isPositiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** A stream number: a non-negative safe integer. */
function isStream(value: unknown): value is number {
  return isSafeId(value)
}

/** Stable journal key for one update; a reset can reuse the numeric id. */
export function entryKey(stream: number, updateId: number): string {
  return `${String(stream)}:${String(updateId)}`
}

/** One persisted archive rename, validated for a retryable quiet edit. */
function readArchiveRename(value: unknown): ArchiveRenameRecord | undefined {
  if (!isRecord(value)) return undefined
  if (!isPositiveId(value.threadId)) return undefined
  return {
    threadId: value.threadId,
    title: typeof value.title === 'string' ? value.title : UNTITLED,
    updatedAt: isFiniteNumber(value.updatedAt) ? value.updatedAt : 0,
  }
}

/** Validate a topic record read from disk. */
function readTopic(value: unknown): TopicRecord | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.sessionId !== 'string') return undefined
  if (value.status !== 'creating' && value.status !== 'active' && value.status !== 'failed') {
    return undefined
  }
  const rawThreadId = value.threadId
  const threadId = rawThreadId === null ? null : isPositiveId(rawThreadId) ? rawThreadId : undefined
  if (threadId === undefined) return undefined
  // An active mapping with no thread cannot route; restore it as a retryable failure.
  const status = value.status === 'active' && threadId === null ? 'failed' : value.status
  const lastError =
    typeof value.lastError === 'string'
      ? value.lastError
      : status === 'failed' && value.status === 'active'
        ? 'the restored mapping has no thread'
        : undefined
  return {
    sessionId: value.sessionId,
    threadId,
    // A missing title must not drop a live mapping; the formatter renders it Untitled.
    title: typeof value.title === 'string' ? value.title : UNTITLED,
    status,
    retryConsumed: value.retryConsumed === true,
    replacements: isFiniteNumber(value.replacements) ? value.replacements : 0,
    archived: value.archived === true,
    messageId: isFiniteNumber(value.messageId) ? value.messageId : null,
    createdAt: isFiniteNumber(value.createdAt) ? value.createdAt : 0,
    updatedAt: isFiniteNumber(value.updatedAt) ? value.updatedAt : 0,
    ...(lastError === undefined ? {} : { lastError }),
    ...(value.archiveRenamePending === true ? { archiveRenamePending: true } : {}),
    ...(value.unknownObserved === true ? { unknownObserved: true } : {}),
    ...(value.lastAttempt === 'rate-limited' || value.lastAttempt === 'unknown'
      ? { lastAttempt: value.lastAttempt }
      : {}),
    ...(value.desiredState === 'working' || value.desiredState === 'idle'
      ? { desiredState: value.desiredState }
      : {}),
    ...(value.newOperation === true ? { newOperation: true } : {}),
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
  'new',
])
const OUTCOMES = new Set(['delivered', 'skipped', 'invalid', 'failed'])

/**
 * Validate an inbox or receipt entry read from disk. The next offset must be
 * exactly `updateId + 1`; a corrupt offset could otherwise retire valid ids.
 */
export function readInboxEntry(value: unknown): InboxEntry | undefined {
  if (!isRecord(value)) return undefined
  const stream = value.stream === undefined ? 0 : value.stream
  const updateId = value.updateId
  const offset = value.offset
  if (!isStream(stream) || !isSafeId(updateId) || !isSafeId(offset)) return undefined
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
  // A thread is chat-scoped and always a positive id; a staged prompt without a
  // usable one cannot be routed and is dropped at load.
  if (value.kind === 'prompt' && value.threadId !== undefined && !isPositiveId(value.threadId)) {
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
    stream,
    updateId,
    offset,
    kind: value.kind,
    status: value.status,
    createdAt: isFiniteNumber(value.createdAt) ? value.createdAt : 0,
    ...(typeof value.text === 'string' ? { text: value.text } : {}),
    ...(typeof value.sessionId === 'string' ? { sessionId: value.sessionId } : {}),
    ...(isPositiveId(value.threadId) ? { threadId: value.threadId } : {}),
    ...(typeof value.requestId === 'string' ? { requestId: value.requestId } : {}),
    ...(typeof value.command === 'string' ? { command: value.command } : {}),
    ...(typeof value.callbackData === 'string' ? { callbackData: value.callbackData } : {}),
    ...(typeof value.sourceChatId === 'number' && Number.isSafeInteger(value.sourceChatId)
      ? { sourceChatId: value.sourceChatId }
      : {}),
    ...(value.addresseeValidated === true ? { addresseeValidated: true } : {}),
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

/** A receipt suppresses a redelivery only when it is a settled terminal outcome. */
function readReceipt(value: unknown): InboxEntry | undefined {
  const entry = readInboxEntry(value)
  if (entry === undefined) return undefined
  if (entry.status !== 'settled' || entry.outcome === undefined) return undefined
  return entry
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
  if (!isPositiveId(threadId)) return undefined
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
    messageIds: Array.isArray(value.messageIds) ? value.messageIds.filter(isPositiveId) : [],
    ...(value.replyPending === true ? { replyPending: true } : {}),
    questions,
    selections,
    state: value.state,
    createdAt: isFiniteNumber(value.createdAt) ? value.createdAt : 0,
    updatedAt: isFiniteNumber(value.updatedAt) ? value.updatedAt : 0,
  }
}

/**
 * The raw binding values before `parseState` can drop a bound chat whose bot or
 * owner is missing. A corrupt or foreign document has no legacy binding.
 */
function bindingSnapshotOf(raw: unknown): BindingSnapshot {
  if (!isRecord(raw) || raw.version !== STATE_VERSION) return {}
  return {
    ...(isPositiveId(raw.botId) ? { botId: raw.botId } : {}),
    ...(isPositiveId(raw.ownerId) ? { ownerId: raw.ownerId } : {}),
    ...(typeof raw.instanceId === 'string' && raw.instanceId !== ''
      ? { instanceId: raw.instanceId }
      : {}),
    ...(typeof raw.boundChatId === 'number' &&
    Number.isSafeInteger(raw.boundChatId) &&
    raw.boundChatId !== 0
      ? { boundChatId: raw.boundChatId }
      : {}),
  }
}

/** Parse one state document; any unreadable or foreign shape falls back to defaults. */
export function parseState(raw: unknown): BridgeState {
  if (!isRecord(raw) || raw.version !== STATE_VERSION) return defaultState()
  const state = defaultState()
  if (isPositiveId(raw.botId)) state.botId = raw.botId
  if (isPositiveId(raw.ownerId)) state.ownerId = raw.ownerId
  // A pre-instance file has no instance id and stays adoptable by the migration.
  if (typeof raw.instanceId === 'string' && raw.instanceId !== '') {
    state.instanceId = raw.instanceId
  }
  if (isFiniteNumber(raw.boundAt)) state.boundAt = raw.boundAt
  const boundChatId =
    typeof raw.boundChatId === 'number' && Number.isSafeInteger(raw.boundChatId)
      ? raw.boundChatId
      : undefined
  // A binding is usable only with the identity that authorized it; an incomplete
  // pair requires a fresh /start instead of inheriting another bot's group.
  if (
    boundChatId !== undefined &&
    boundChatId !== 0 &&
    state.botId !== undefined &&
    state.ownerId !== undefined
  ) {
    state.boundChatId = boundChatId
  } else {
    delete state.boundAt
  }
  // A file that names a group but cannot restore its authorizing identity must
  // not keep that group's thread routes.
  const incompleteBinding =
    boundChatId !== undefined && boundChatId !== 0 && state.boundChatId === undefined
  if (isStream(raw.stream)) state.stream = raw.stream
  if (isSafeId(raw.offset)) state.offset = raw.offset
  if (isSafeId(raw.uncommittedOffset)) {
    state.uncommittedOffset = Math.max(state.offset, raw.uncommittedOffset)
  } else {
    state.uncommittedOffset = state.offset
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
      // An entry above the current stream is foreign, and an entry below the
      // current stream's committed prefix already ran. Older streams are always
      // restored: a reset must never drop a pending action.
      .filter(
        (entry) =>
          entry.stream <= state.stream &&
          (entry.stream < state.stream || entry.updateId >= state.offset),
      )
      .sort((left, right) => left.stream - right.stream || left.updateId - right.updateId)
  }
  if (Array.isArray(raw.pendingNotices)) {
    // A legacy notice without a provable group binding must not be delivered to a
    // later group; only a scoped notice is restorable.
    state.pendingNotices = raw.pendingNotices.flatMap((value, index) => {
      if (!isRecord(value) || typeof value.text !== 'string') return []
      if (!Number.isSafeInteger(value.chatId) || value.chatId === 0) return []
      return [
        {
          id: typeof value.id === 'string' ? value.id : `notice-${String(index)}`,
          chatId: value.chatId as number,
          ...(isPositiveId(value.threadId) ? { threadId: value.threadId } : {}),
          text: value.text,
          createdAt: isFiniteNumber(value.createdAt) ? value.createdAt : 0,
        },
      ]
    })
  }
  if (isSafeId(raw.deliveredSinceBind)) state.deliveredSinceBind = raw.deliveredSinceBind
  if (isSafeId(raw.skippedSinceBind)) state.skippedSinceBind = raw.skippedSinceBind
  if (
    isRecord(raw.pendingRebindReport) &&
    isSafeId(raw.pendingRebindReport.delivered) &&
    isSafeId(raw.pendingRebindReport.skipped)
  ) {
    state.pendingRebindReport = {
      delivered: raw.pendingRebindReport.delivered,
      skipped: raw.pendingRebindReport.skipped,
    }
  }
  if (isFiniteNumber(raw.lastUpdateAt)) state.lastUpdateAt = raw.lastUpdateAt
  if (isRecord(raw.archiveRenames)) {
    for (const [sessionId, value] of Object.entries(raw.archiveRenames)) {
      const rename = readArchiveRename(value)
      if (rename !== undefined) state.archiveRenames[sessionId] = rename
    }
  }
  if (Array.isArray(raw.callbackReceipts)) {
    state.callbackReceipts = raw.callbackReceipts
      .filter((value): value is string => typeof value === 'string')
      .slice(-MAX_CALLBACK_RECEIPTS)
  }
  if (Array.isArray(raw.archiveReported)) {
    // Reported identities outlive the capped receipts they describe.
    state.archiveReported = raw.archiveReported.filter(
      (value): value is string => typeof value === 'string',
    )
  }
  if (isRecord(raw.ownerEcho)) {
    // Live watermarks are exempt from the caps: the echo guarantee outlives restarts.
    for (const [sessionId, value] of Object.entries(raw.ownerEcho)) {
      if (sessionId !== '' && isSafeId(value)) state.ownerEcho[sessionId] = value
    }
  }
  if (Array.isArray(raw.receipts)) {
    state.receipts = raw.receipts.flatMap((entry) => {
      const parsed = readReceipt(entry)
      return parsed === undefined ? [] : [parsed]
    })
  }
  // Totals cover evicted receipts; a file written before the counters (or a
  // settlement whose receipt is about to be capped) still counts what survives.
  let delivered = 0
  let skipped = 0
  for (const entry of [...state.receipts, ...state.inbox]) {
    if (!isPromptBearing(entry) || entry.status !== 'settled') continue
    if (entry.outcome === 'delivered') delivered += 1
    else if (entry.outcome === 'skipped') skipped += 1
  }
  state.deliveredSinceBind = Math.max(state.deliveredSinceBind, delivered)
  state.skippedSinceBind = Math.max(state.skippedSinceBind, skipped)
  if (incompleteBinding) {
    state.topics = {}
    state.questions = {}
    state.pendingNotices = []
    state.archiveRenames = {}
    state.callbackReceipts = []
    // The mapping that gave the watermark meaning is gone; a later binding starts fresh.
    state.ownerEcho = {}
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
  /** A read failure other than a missing or unparsable file; writes stay blocked. */
  private loadFailure: unknown
  /**
   * In-process delivery gate: a restored file is routing data, never proof that
   * this host verified the audience. Only a fresh `setAudience(true)` opens it.
   */
  private audienceActive = false
  /** Bumped on every delivery-gate transition; observers detect a closed window. */
  private deliveryGeneration = 0
  /** A retiring plugin instance may no longer write bridge state. */
  private revoked = false
  /** The binding as stored when this store opened, before any identity write. */
  private storedBinding: BindingSnapshot | undefined

  constructor(
    readonly path: string,
    private readonly now: () => number = Date.now,
  ) {
    this.current = this.load()
  }

  /** The binding exactly as stored before any identity write. */
  bindingSnapshot(): BindingSnapshot {
    return this.storedBinding ?? {}
  }

  /**
   * Apply the one-time instance migration against the binding as stored before
   * any identity write. An unbound state only takes the configured instance; a
   * complete pre-instance binding is adopted by writing it in place. A legacy
   * or foreign binding is never adopted or overwritten: its journal settles
   * first, its chat-scoped routing is retired, and only `/start` can rebind it.
   * `admission` resolves each staged old-binding prompt from its durable receipt
   * before settlement; a prompt with no readable receipt stays staged for `/start`.
   */
  async migrateBinding(
    stored: BindingSnapshot,
    configured: BindingIdentity,
    admission?: (entry: InboxEntry) => Promise<'delivered' | 'skipped' | undefined>,
  ): Promise<void> {
    if (stored.boundChatId === undefined) {
      // Stale records must not reach a later `/start`, which would serve them.
      if (stored.instanceId !== undefined && stored.instanceId !== configured.instanceId) {
        this.settleForRebind(await this.retirementOutcomes(admission))
      }
      if (this.current.instanceId !== configured.instanceId) {
        this.save((state) => {
          state.instanceId = configured.instanceId
        })
      }
      return
    }
    const completeLegacyMatch =
      stored.botId === configured.botId &&
      stored.ownerId === configured.ownerId &&
      stored.boundChatId === configured.chatId
    if (stored.instanceId === undefined && completeLegacyMatch) {
      this.save((state) => {
        state.instanceId = configured.instanceId
      })
      return
    }
    // A bound foreign instance or an incomplete/mismatched legacy binding is
    // never adopted. Settle before the identity write can reset the journal.
    if (stored.instanceId === undefined || stored.instanceId !== configured.instanceId) {
      this.settleForRebind(await this.retirementOutcomes(admission))
    }
  }

  /** One durable outcome per staged prompt of the journal about to be retired. */
  private async retirementOutcomes(
    admission?: (entry: InboxEntry) => Promise<'delivered' | 'skipped' | undefined>,
  ): Promise<ReadonlyMap<string, 'delivered' | 'skipped'>> {
    const outcomes = new Map<string, 'delivered' | 'skipped'>()
    for (const entry of this.current.inbox) {
      if (!isPromptBearing(entry) || entry.status === 'settled') continue
      // Without a reader, the caller still settles every prompt as skipped.
      const outcome = admission === undefined ? 'skipped' : await admission(entry)
      if (outcome !== undefined) outcomes.set(entryKey(entry.stream, entry.updateId), outcome)
    }
    return outcomes
  }

  /** The current in-memory state. Mutate through the store only. */
  get state(): BridgeState {
    return this.current
  }

  /**
   * Read and validate the file. Only a missing or unparsable file starts from
   * defaults; any other read failure is remembered so `save` cannot clobber a
   * file this host could not read.
   */
  private load(): BridgeState {
    let text: string
    try {
      text = readFileSync(this.path, 'utf8')
    } catch (error) {
      const code = (error as { readonly code?: unknown }).code
      this.loadFailure = code === 'ENOENT' ? undefined : error
      return defaultState()
    }
    try {
      const parsed: unknown = JSON.parse(text)
      // Capture the binding here, before parseState normalizes it and before any
      // identity write can fill a missing bot or owner id.
      this.storedBinding ??= bindingSnapshotOf(parsed)
      this.loadFailure = undefined
      return parseState(parsed)
    } catch {
      // A corrupt or foreign document is derived routing data: reset it.
      this.loadFailure = undefined
      return defaultState()
    }
  }

  /**
   * Apply one transition, write it atomically, and roll the in-memory state back
   * to the last durable snapshot when the write fails. An action that was never
   * persisted therefore never becomes replay-eligible in this process.
   */
  save(mutator?: (state: BridgeState) => void): BridgeState {
    // A file this host could not read must not be replaced by defaults.
    if (this.loadFailure !== undefined) throw this.loadFailure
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

  /** Bound archived mappings, archive renames, settled receipts, and questions. */
  private applyCaps(state: BridgeState): void {
    const archived = Object.values(state.topics)
      .filter((topic) => topic.archived)
      .sort((left, right) => left.updatedAt - right.updatedAt)
    for (const topic of archived.slice(0, Math.max(0, archived.length - MAX_ARCHIVED_TOPICS))) {
      // A pending quiet rename outlives its routing mapping: the thread id and
      // name move to the separate rename record before the mapping is retired.
      if (topic.archiveRenamePending === true && topic.threadId !== null) {
        state.archiveRenames[topic.sessionId] ??= {
          threadId: topic.threadId,
          title: topic.title,
          updatedAt: topic.updatedAt,
        }
      }
      delete state.topics[topic.sessionId]
      // A retired session mapping takes its owner-echo watermark with it.
      delete state.ownerEcho[topic.sessionId]
    }
    // Deferred archive edits are not routing data: keep them until a successful
    // edit or rebind retires them, even beyond the mapping cap.
    if (state.receipts.length > MAX_SETTLED_RECEIPTS) {
      state.receipts = state.receipts.slice(-MAX_SETTLED_RECEIPTS)
    }
    if (state.callbackReceipts.length > MAX_CALLBACK_RECEIPTS) {
      state.callbackReceipts = state.callbackReceipts.slice(-MAX_CALLBACK_RECEIPTS)
    }
    // Reported identities must outlive the receipts they describe, or an evicted
    // receipt is reported a second time.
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
    if (this.loadFailure !== undefined) throw this.loadFailure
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
      // The instance id belongs to the machine and survives a bot reset.
      next.instanceId = state.instanceId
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
        // Archive renames carry a thread id from the previous group; retire them.
        state.archiveRenames = {}
        state.archiveReported = []
        // Session topics were dropped; their echo watermarks no longer bind anything.
        state.ownerEcho = {}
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

  /**
   * Start a new Telegram update stream after a quiet-week id reset. Staged
   * actions from every earlier stream stay in the inbox; only the read cursor
   * moves, and the next page's persistence makes the new stream durable.
   */
  startStream(firstUpdateId: number, now: number): void {
    if (this.revoked) return
    this.current.stream += 1
    this.current.offset = firstUpdateId
    this.current.uncommittedOffset = firstUpdateId
    this.current.lastUpdateAt = now
  }

  /** Retire old-group totals on rebind or identity change. */
  private clearTransitionState(state: BridgeState): void {
    state.deliveredSinceBind = 0
    state.skippedSinceBind = 0
    // `lastUpdateAt` intentionally survives: the quiet-week cursor detection must
    // span a bind or rebind, or a reset after `/start` would go unnoticed.
  }

  /** Persist the binding before any session content is served. */
  bind(chatId: number, instanceId: string): void {
    this.audienceActive = false
    this.deliveryGeneration += 1
    this.save((state) => {
      state.instanceId = instanceId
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

  /**
   * Whether the stored binding differs from the configured group or instance. A
   * pre-instance binding has no stored instance and is left to the migration.
   */
  bindingMismatch(chatId: number, instanceId: string): boolean {
    const state = this.current
    if (state.boundChatId === undefined) return false
    return (
      state.boundChatId !== chatId ||
      (state.instanceId !== undefined && state.instanceId !== instanceId)
    )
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
      // Dedupe by (stream, update id): a reset may reuse the numeric ids.
      const known = new Set([
        ...state.inbox.map((entry) => entryKey(entry.stream, entry.updateId)),
        ...state.receipts.map((entry) => entryKey(entry.stream, entry.updateId)),
      ])
      for (const incoming of entries) {
        // Direct callers in old files may omit the stream; treat it as current.
        const stream = typeof incoming.stream === 'number' ? incoming.stream : state.stream
        if (stream > state.stream) continue
        // A redelivered current-stream update below the committed cursor already ran.
        if (stream === state.stream && incoming.updateId < state.offset) continue
        const key = entryKey(stream, incoming.updateId)
        if (!known.has(key)) {
          state.inbox.push(stream === incoming.stream ? incoming : { ...incoming, stream })
          known.add(key)
        }
      }
      state.inbox.sort(
        (left, right) => left.stream - right.stream || left.updateId - right.updateId,
      )
      state.uncommittedOffset = Math.max(
        state.offset,
        ...state.inbox
          .filter((entry) => entry.stream === state.stream)
          .map((entry) => entry.offset),
      )
    })
  }

  /** Find one staged action by stream and update id. */
  entry(stream: number, updateId: number): InboxEntry | undefined {
    return this.current.inbox.find(
      (entry) => entry.stream === stream && entry.updateId === updateId,
    )
  }

  /** Mark one staged action settled with its outcome. */
  settle(
    entry: Pick<InboxEntry, 'stream' | 'updateId'>,
    outcome: InboxEntry['outcome'],
    notice?: string,
  ): void {
    this.save((state) => {
      const target = state.inbox.find(
        (item) => item.stream === entry.stream && item.updateId === entry.updateId,
      )
      if (target === undefined) return
      const firstSettlement = target.status !== 'settled'
      target.status = 'settled'
      target.outcome = outcome
      if (notice !== undefined) target.notice = notice
      // Transition totals survive the rolling receipt history; a prompt-bearing
      // `/new` idea counts exactly like a prompt.
      if (firstSettlement && isPromptBearing(target)) {
        if (outcome === 'delivered') state.deliveredSinceBind += 1
        else if (outcome === 'skipped') state.skippedSinceBind += 1
      }
    })
  }

  /**
   * Retire settled actions into the bounded receipt list. The committed offset
   * advances only across the settled prefix of the current stream; an older
   * stream's settlement never moves it. An unsettled action is never dropped, and
   * the drain processes actions in Telegram order even above the committed cursor.
   * @returns the committed offset after the advance.
   */
  advance(): number {
    if (this.current.inbox.length === 0) return this.current.offset
    this.save((state) => {
      state.inbox.sort(
        (left, right) => left.stream - right.stream || left.updateId - right.updateId,
      )
      const first = state.inbox.find((entry) => entry.stream === state.stream)
      // Anchor the cursor at the first observed update of a fresh journal.
      if (state.offset === 0 && first !== undefined) state.offset = first.updateId
      const remaining: InboxEntry[] = []
      let prefixBlocked = false
      for (const entry of state.inbox) {
        if (entry.stream < state.stream) {
          if (entry.status === 'settled') state.receipts.push(entry)
          else remaining.push(entry)
          continue
        }
        if (prefixBlocked || entry.status !== 'settled') {
          prefixBlocked = true
          remaining.push(entry)
          continue
        }
        state.receipts.push(entry)
        // `readInboxEntry` guarantees this equals updateId + 1 on reload.
        state.offset = Math.max(state.offset, entry.offset)
      }
      state.inbox = remaining
      state.uncommittedOffset = Math.max(
        state.offset,
        ...remaining.filter((entry) => entry.stream === state.stream).map((entry) => entry.offset),
      )
      if (state.receipts.length > MAX_SETTLED_RECEIPTS) {
        state.receipts = state.receipts.slice(-MAX_SETTLED_RECEIPTS)
      }
    })
    return this.current.offset
  }

  /** The highest direct owner-message sequence already claimed for one session. */
  ownerEchoWatermark(sessionId: string): number | undefined {
    return this.current.ownerEcho[sessionId]
  }

  /**
   * Claim one direct owner prompt before its echo is attempted. One atomic
   * write covers a delivered and a refused echo; false means the sequence was
   * already claimed, and a failed write throws so the echo is never sent.
   */
  claimOwnerEcho(sessionId: string, seq: number): boolean {
    if (this.revoked) throw new Error('the bridge state is retired')
    if (!isSafeId(seq)) return false
    const claimed = this.current.ownerEcho[sessionId]
    if (claimed !== undefined && seq <= claimed) return false
    this.save((state) => {
      state.ownerEcho[sessionId] = seq
    })
    return true
  }

  /** Read the durable receipt for one session, newest first. */
  receiptFor(sessionId: string): InboxEntry | undefined {
    return [...this.current.receipts].reverse().find((entry) => entry.sessionId === sessionId)
  }

  /**
   * Settle the old binding's records for a rebind: admitted-and-flushed entries
   * report delivered, never-admitted entries report skipped, and routing records
   * and thread mappings are dropped because thread ids are chat-scoped. A prompt
   * whose receipt could not be read stays staged for the `/start` rebind.
   * @param outcomes the durable outcome of every staged old-binding prompt.
   * @returns delivered and skipped journal counts.
   */
  settleForRebind(outcomes: ReadonlyMap<string, 'delivered' | 'skipped'>): {
    readonly delivered: number
    readonly skipped: number
  } {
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
      let delivered = Math.max(state.deliveredSinceBind, receiptDelivered)
      let skipped = Math.max(state.skippedSinceBind, receiptSkipped)
      // A restart before `/start` settles the same journal again: keep the counts
      // the earlier retirement already reported instead of replacing them with 0.
      delivered += state.pendingRebindReport?.delivered ?? 0
      skipped += state.pendingRebindReport?.skipped ?? 0
      const kept: InboxEntry[] = []
      for (const entry of state.inbox) {
        if (!isPromptBearing(entry) || entry.status === 'settled') continue
        const outcome = outcomes.get(entryKey(entry.stream, entry.updateId))
        // Never drop a prompt whose durable receipt cannot be read.
        if (outcome === undefined) {
          kept.push(entry)
          continue
        }
        if (outcome === 'delivered') delivered += 1
        else skipped += 1
      }
      state.inbox = kept
      state.receipts = []
      state.topics = {}
      state.questions = {}
      state.pendingNotices = []
      state.audienceVerifiedAt = undefined
      state.audienceExpiresAt = undefined
      state.deliverySuspended = true
      state.suspensionReason = 'audience not verified'
      // Deferred archive renames are chat-scoped: retire them with the old binding.
      state.archiveRenames = {}
      state.archiveReported = []
      // The old topic mappings are retired, so their echo watermarks go too.
      state.ownerEcho = {}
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
   * cannot erase the staged `/start` while keeping the old binding. Entries the
   * same page staged for the new group after the authorizing command survive.
   */
  rebind(
    chatId: number,
    instanceId: string,
    authorizing: Pick<InboxEntry, 'stream' | 'updateId' | 'offset'>,
    outcomes: ReadonlyMap<string, InboxEntry['outcome']> = new Map(),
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
      // A startup migration already reported its settled journal; keep those
      // counts instead of overwriting them with this rebind's 0/0.
      delivered += state.pendingRebindReport?.delivered ?? 0
      skipped += state.pendingRebindReport?.skipped ?? 0
      const kept: InboxEntry[] = []
      for (const entry of state.inbox) {
        // Same-page later commands survive; a later-stream action survives only
        // when its staged source chat is the new group (legacy entries without
        // provenance are retired rather than replayed into another group).
        const samePageCommand =
          entry.stream === authorizing.stream &&
          entry.updateId > authorizing.updateId &&
          entry.kind === 'command' &&
          entry.command !== 'membership' &&
          (entry.sourceChatId === undefined || entry.sourceChatId === chatId)
        const laterNewGroup = entry.stream > authorizing.stream && entry.sourceChatId === chatId
        if (samePageCommand || laterNewGroup) {
          kept.push(entry)
          continue
        }
        if (!isPromptBearing(entry) || entry.status === 'settled') continue
        const outcome = outcomes.get(entryKey(entry.stream, entry.updateId))
        if (outcome === 'delivered') delivered += 1
        else skipped += 1
      }
      state.inbox = kept
      state.receipts = []
      state.topics = {}
      state.questions = {}
      state.pendingNotices = []
      state.ownerEcho = {}
      state.audienceVerifiedAt = undefined
      state.audienceExpiresAt = undefined
      state.deliverySuspended = true
      state.suspensionReason = 'audience not verified'
      state.instanceId = instanceId
      state.boundChatId = chatId
      state.boundAt = this.now()
      state.stream = Math.max(state.stream, authorizing.stream)
      // An /start from an older stream must not move the current stream's cursor.
      if (authorizing.stream === state.stream) {
        state.offset = Math.max(state.offset, authorizing.offset)
      }
      state.archiveRenames = {}
      state.archiveReported = []
      state.uncommittedOffset = Math.max(
        state.offset,
        ...kept.filter((entry) => entry.stream === state.stream).map((entry) => entry.offset),
      )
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
