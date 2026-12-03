/** Shared fakes for the Telegram bridge tests: no network, no real DSH process. */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApprovalBroker } from '../../src/host/approvals.js'
import { Bridge } from '../../src/host/bridge.js'
import { Journal } from '../../src/host/journal.js'
import { Outbox } from '../../src/host/outbox.js'
import { QuestionBroker } from '../../src/host/questions.js'
import { SessionObserver } from '../../src/host/session-observer.js'
import { StateStore } from '../../src/host/state.js'
import type {
  AgentLike,
  AskUserQuestionAnswerLike,
  BridgeLogger,
  SessionControllerLike,
  SessionEventLike,
  SessionLike,
  SessionQueryLike,
  SessionSummaryLike,
  SessionsLike,
  SessionTitleLike,
  TypertGatewayLike,
  UserQuestionsLike,
  WorkspaceRegistryLike,
} from '../../src/host/surfaces.js'
import { isRootSession, questionStateFrom } from '../../src/host/surfaces.js'
import type {
  InlineKeyboard,
  TelegramCallbackQuery,
  TelegramChatMemberUpdated,
  TelegramMessage,
  TelegramUpdate,
} from '../../src/host/telegram-client.js'
import { TelegramError } from '../../src/host/telegram-client.js'
import {
  TopicCreationFailedError,
  TopicExcludedError,
  TopicManager,
} from '../../src/host/topics.js'

/** Auto-advancing clock used by the queue and poll tests. */
export class FakeClock {
  time = 0
  now = (): number => this.time
  sleep = async (ms: number): Promise<void> => {
    this.time += ms
  }
}

/** One captured outgoing message. */
export interface SentMessage {
  readonly chatId: number
  readonly text: string
  readonly threadId?: number
  readonly keyboard?: InlineKeyboard
  readonly parseMode?: 'HTML'
  readonly messageId: number
  readonly at: number
}

/** One captured message edit. */
export interface EditedMessage {
  readonly chatId: number
  readonly messageId: number
  readonly text: string
  readonly keyboard?: InlineKeyboard | null
}

/** One ordered observable Telegram operation for shared ordering assertions. */
export interface TraceEntry {
  readonly kind: 'send' | 'edit' | 'topic-edit' | 'action' | 'create'
  readonly text?: string
  readonly name?: string
  readonly threadId?: number
  readonly at: number
}

/** In-memory Telegram API with injectable failures. */
export class FakeTelegram {
  botId = 900
  botUsername = 'test_bot'
  memberCount = 2
  readonly members = new Map<number, string>()
  /** `is_member=false` models a restricted member who is not in the chat. */
  readonly memberFlags = new Map<number, boolean>()
  readonly sent: SentMessage[] = []
  readonly edited: EditedMessage[] = []
  readonly actions: { chatId: number; threadId?: number }[] = []
  readonly answered: string[] = []
  readonly topics: { chatId: number; threadId: number; name: string }[] = []
  readonly topicEdits: { chatId: number; threadId: number; name: string }[] = []
  /** Every send/edit/create in call order, for ordering assertions. */
  readonly trace: TraceEntry[] = []
  sendErrors: Error[] = []
  editErrors: Error[] = []
  editTopicErrors: Error[] = []
  createErrors: Error[] = []
  /** A topic Telegram creates but whose response is lost: create, then reject. */
  createLostResponseErrors: Error[] = []
  createAttempts = 0
  sendAttempts = 0
  pollAttempts = 0
  getMeError: Error | undefined
  memberCountError: Error | undefined
  updates: TelegramUpdate[] = []
  lastPollOffset: number | undefined
  now: () => number = () => 0
  private nextMessageId = 100
  private nextThreadId = 10

  constructor() {
    this.members.set(42, 'member')
    this.members.set(900, 'administrator')
  }

  getMe(): Promise<{ readonly id: number; readonly username: string }> {
    if (this.getMeError !== undefined) return Promise.reject(this.getMeError)
    return Promise.resolve({ id: this.botId, username: this.botUsername })
  }

  getChatMemberCount(): Promise<number> {
    if (this.memberCountError !== undefined) return Promise.reject(this.memberCountError)
    return Promise.resolve(this.memberCount)
  }

  getChatMember(
    _chatId: number,
    userId: number,
  ): Promise<{ readonly status: string; readonly is_member?: boolean; user: { id: number } }> {
    const status = this.members.get(userId) ?? 'left'
    const isMember = this.memberFlags.get(userId)
    return Promise.resolve({
      status,
      user: { id: userId },
      ...(isMember === undefined ? {} : { is_member: isMember }),
    })
  }

  getUpdates(offset: number | undefined): Promise<TelegramUpdate[]> {
    this.pollAttempts += 1
    this.lastPollOffset = offset
    const updates = this.updates
    this.updates = []
    return Promise.resolve(updates)
  }

  sendMessage(
    chatId: number,
    text: string,
    options: { threadId?: number; replyMarkup?: InlineKeyboard | null; parseMode?: 'HTML' },
  ): Promise<TelegramMessage> {
    this.sendAttempts += 1
    const error = this.sendErrors.shift()
    if (error !== undefined) return Promise.reject(error)
    const message: SentMessage = {
      chatId,
      text,
      ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
      ...(options.parseMode === undefined ? {} : { parseMode: options.parseMode }),
      ...(options.replyMarkup === undefined || options.replyMarkup === null
        ? {}
        : { keyboard: options.replyMarkup }),
      messageId: this.nextMessageId++,
      at: this.now(),
    }
    this.sent.push(message)
    this.trace.push({
      kind: 'send',
      text,
      at: this.now(),
      ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
    })
    return Promise.resolve({
      message_id: message.messageId,
      chat: { id: chatId },
      text,
      ...(options.threadId === undefined ? {} : { message_thread_id: options.threadId }),
    })
  }

  editMessageText(
    chatId: number,
    messageId: number,
    text: string,
    options: { replyMarkup?: InlineKeyboard | null } = {},
  ): Promise<boolean> {
    const error = this.editErrors.shift()
    if (error !== undefined) return Promise.reject(error)
    this.edited.push({
      chatId,
      messageId,
      text,
      ...(options.replyMarkup === undefined ? {} : { keyboard: options.replyMarkup }),
    })
    this.trace.push({ kind: 'edit', text, at: this.now() })
    return Promise.resolve(true)
  }

  answerCallbackQuery(id: string): Promise<boolean> {
    this.answered.push(id)
    return Promise.resolve(true)
  }

  actionErrors: Error[] = []

  sendChatAction(chatId: number, threadId?: number): Promise<boolean> {
    const error = this.actionErrors.shift()
    if (error !== undefined) return Promise.reject(error)
    this.actions.push({ chatId, ...(threadId === undefined ? {} : { threadId }) })
    this.trace.push({
      kind: 'action',
      at: this.now(),
      ...(threadId === undefined ? {} : { threadId }),
    })
    return Promise.resolve(true)
  }

  createForumTopic(
    chatId: number,
    name: string,
  ): Promise<{ message_thread_id: number; name: string }> {
    this.createAttempts += 1
    const lost = this.createLostResponseErrors.shift()
    if (lost !== undefined) {
      // The remote created the topic; only the answer to this host was lost.
      const threadId = this.nextThreadId++
      this.topics.push({ chatId, threadId, name })
      this.trace.push({ kind: 'create', name, threadId, at: this.now() })
      return Promise.reject(lost)
    }
    const error = this.createErrors.shift()
    if (error !== undefined) return Promise.reject(error)
    const threadId = this.nextThreadId++
    this.topics.push({ chatId, threadId, name })
    this.trace.push({ kind: 'create', name, threadId, at: this.now() })
    return Promise.resolve({ message_thread_id: threadId, name })
  }

  editForumTopic(chatId: number, threadId: number, name: string): Promise<boolean> {
    const error = this.editTopicErrors.shift()
    if (error !== undefined) return Promise.reject(error)
    this.topicEdits.push({ chatId, threadId, name })
    this.trace.push({ kind: 'topic-edit', name, threadId, at: this.now() })
    return Promise.resolve(true)
  }

  /** The last message sent to one topic. */
  lastTo(threadId: number | undefined): SentMessage | undefined {
    return [...this.sent].reverse().find((message) => message.threadId === threadId)
  }
}

/** A session log with the event helpers the observer reads. */
export class FakeSession implements SessionLike {
  readonly events: SessionEventLike[] = []
  header: { origin?: 'subagent'; isSeeded?: boolean; parentSession?: string }

  constructor(
    readonly id: string,
    options: {
      origin?: 'subagent'
      isSeeded?: boolean
      parentSession?: string
      events?: SessionEventLike[]
    } = {},
  ) {
    this.header = {
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      ...(options.isSeeded === undefined ? {} : { isSeeded: options.isSeeded }),
      ...(options.parentSession === undefined ? {} : { parentSession: options.parentSession }),
    }
    if (options.events !== undefined) this.events.push(...options.events)
  }

  snapshotEvents(): readonly SessionEventLike[] {
    return [...this.events]
  }

  push(...events: SessionEventLike[]): this {
    this.events.push(...events)
    return this
  }
}

/** Build one event. */
export function event(type: string, data: unknown, seq = 0): SessionEventLike {
  return { type, seq, time: seq, data }
}

/** `turn/start` for one turn. */
export function turnStart(turn: number, seq = turn * 10): SessionEventLike {
  return event('turn/start', { turn }, seq)
}

/** `turn/end` with a completed or error reason. */
export function turnEnd(
  turn: number,
  kind: 'completed' | 'error' = 'completed',
  error?: { message: string },
  seq = turn * 10 + 1,
): SessionEventLike {
  return event(
    'turn/end',
    { turn, reason: kind === 'error' ? { kind, error: error ?? { message: 'boom' } } : { kind } },
    seq,
  )
}

/** One assistant message with text. */
export function assistant(
  turn: number,
  text: string,
  seq = turn * 10 + 5,
  id = `assistant-${String(turn)}-${String(seq)}`,
): SessionEventLike {
  return event(
    'assistant/message',
    { turn, step: 1, message: { id, role: 'assistant', content: [{ type: 'text', text }] } },
    seq,
  )
}

/** One `user/message` as DSH records it; only the default kind is a direct prompt. */
export function userPrompt(
  text: string,
  seq = 90,
  options: {
    readonly id?: string
    readonly rpcId?: string
    readonly kind?: string
    readonly content?: readonly unknown[]
  } = {},
): SessionEventLike {
  return event(
    'user/message',
    {
      id: options.id ?? `user-${String(seq)}`,
      role: 'user',
      source: {
        kind: options.kind ?? 'user',
        ...(options.rpcId === undefined ? {} : { rpcId: options.rpcId }),
      },
      content: options.content ?? [{ type: 'text', text }],
    },
    seq,
  )
}

/** One question-reply user message that settles a call. */
export function questionReply(callId: string, seq = 99): SessionEventLike {
  return event(
    'user/message',
    {
      role: 'user',
      source: { kind: 'user-question-reply', callId, outcome: 'answered' },
      content: [{ type: 'text', text: 'answer' }],
    },
    seq,
  )
}

/** Sessions store with a configurable flush. */
export class FakeSessions implements SessionsLike {
  readonly map = new Map<string, FakeSession>()
  flushResult: boolean | ((session: SessionLike) => boolean) = true
  flushError: Error | undefined
  flushes = 0

  add(session: FakeSession): FakeSession {
    this.map.set(session.id, session)
    return session
  }

  get(id: string): FakeSession | undefined {
    return this.map.get(id)
  }

  flush(session: SessionLike): Promise<boolean> {
    this.flushes += 1
    if (this.flushError !== undefined) return Promise.reject(this.flushError)
    const result =
      typeof this.flushResult === 'function' ? this.flushResult(session) : this.flushResult
    return Promise.resolve(result)
  }
}

/** Controller double; prompts are recorded with their stable request id. */
export class FakeController implements SessionControllerLike {
  items: SessionSummaryLike[] = []
  readonly prompts: { requestId: string; sessionId: string; text: string }[] = []
  readonly promptSignals: AbortSignal[] = []
  promptErrors: unknown[] = []
  /** Model DSH's per-session request-id deduplication. */
  dedupePrompts = false
  readonly cancelled: string[] = []
  readonly agents = new Map<string, AgentLike>()
  /** Creation requests in order; removing the method models an older host. */
  create: SessionControllerLike['create'] = async (request) => {
    this.createRequests.push(request ?? {})
    const error = this.createErrors.shift()
    if (error !== undefined) throw error
    const sessionId = `created-${String(this.nextCreatedId)}`
    this.nextCreatedId += 1
    this.items.push({ sessionId })
    this.onCreate?.(sessionId)
    if (this.loseCreateResponse > 0) {
      // The Host created the session under an identity this bridge never saw.
      this.loseCreateResponse -= 1
      throw { code: 'network', message: 'session create response lost' }
    }
    return { sessionId }
  }
  readonly createRequests: NonNullable<
    Parameters<NonNullable<SessionControllerLike['create']>>[0]
  >[] = []
  createErrors: unknown[] = []
  /** Number of creations whose response is lost after remote success. */
  loseCreateResponse = 0
  nextCreatedId = 1
  onCreate: ((sessionId: string) => void) | undefined

  async list(): Promise<{ readonly items: readonly SessionSummaryLike[] }> {
    return { items: this.items }
  }

  async prompt(
    request: {
      requestId: string
      sessionId: string
      content: readonly { type: 'text'; text: string }[]
    },
    signal: AbortSignal,
  ): Promise<{ readonly accepted: true }> {
    this.promptSignals.push(signal)
    const error = this.promptErrors.shift()
    if (error !== undefined) throw error
    if (
      this.dedupePrompts &&
      this.prompts.some(
        (entry) => entry.requestId === request.requestId && entry.sessionId === request.sessionId,
      )
    ) {
      return { accepted: true }
    }
    this.prompts.push({
      requestId: request.requestId,
      sessionId: request.sessionId,
      text: request.content.map((part) => part.text).join('\n'),
    })
    return { accepted: true }
  }

  cancel(request: { sessionId: string }): { readonly accepted: true } {
    this.cancelled.push(request.sessionId)
    return { accepted: true }
  }

  async resolveAgent(sessionId: string): Promise<{ agent: AgentLike } | { error: unknown }> {
    const agent = this.agents.get(sessionId)
    return agent === undefined ? { error: { code: 'session/not-found' } } : { agent }
  }
}

/** One user-questions service double. */
export class FakeUserQuestions implements UserQuestionsLike {
  readonly answers: { callId: string; answer: AskUserQuestionAnswerLike }[] = []
  /** Durable projection overrides keyed by callId; absent means "read the log". */
  readonly pendingCalls = new Map<string, boolean>()
  result = true
  error: Error | undefined

  answer(_agent: AgentLike, callId: string, answer: AskUserQuestionAnswerLike): boolean {
    if (this.error !== undefined) throw this.error
    this.answers.push({ callId, answer })
    return this.result
  }

  pending(_sessionId: string, callId: string): { readonly pending?: boolean } | undefined {
    const pending = this.pendingCalls.get(callId)
    return pending === undefined ? undefined : { pending }
  }
}

/** Reads a cold stored session log; a missing entry reads as an empty session. */
export class FakeSessionQuery implements SessionQueryLike {
  readonly cold = new Map<string, FakeSession>()
  /** Sessions reported as definitively missing instead of empty. */
  readonly missing = new Set<string>()

  add(session: FakeSession): FakeSession {
    this.cold.set(session.id, session)
    return session
  }

  async inspectSession<T>(
    sessionId: string,
    read: (session: SessionLike) => T,
    _signal?: AbortSignal,
  ): Promise<T> {
    if (this.missing.has(sessionId)) {
      throw { code: 'SESSION_QUERY_SESSION_NOT_FOUND', message: 'not found' }
    }
    return read(this.cold.get(sessionId) ?? new FakeSession(sessionId))
  }
}

/** Gateway double with a settable live-client flag. */
export class FakeGateway implements TypertGatewayLike {
  live = false

  hasLiveClient(): boolean {
    return this.live
  }
}

/** Workspace archive registry double. */
export class FakeWorkspace implements WorkspaceRegistryLike {
  archivedSessionIds: string[] = []
}

/** Title service double. */
export class FakeTitles implements SessionTitleLike {
  readonly titles = new Map<string, string>()

  get(session: SessionLike): { title: string } | undefined {
    const title = this.titles.get(session.id)
    return title === undefined ? undefined : { title }
  }
}

/** Logger that keeps content-free test output quiet. */
export const quietLogger: BridgeLogger = {
  info: () => undefined,
  warn: () => undefined,
  debug: () => undefined,
  error: () => undefined,
}

/** Everything one bridge test can drive. */
export interface Harness {
  readonly ownerId: number
  readonly botId: number
  readonly chatId: number
  readonly path: string
  readonly clock: FakeClock
  readonly state: StateStore
  readonly telegram: FakeTelegram
  readonly outbox: Outbox
  readonly topics: TopicManager
  readonly observer: SessionObserver
  readonly questions: QuestionBroker
  readonly approvals: ApprovalBroker
  readonly journal: Journal
  readonly bridge: Bridge
  readonly sessions: FakeSessions
  readonly controller: FakeController
  readonly userQuestions: FakeUserQuestions
  readonly gateway: FakeGateway
  readonly workspace: FakeWorkspace
  readonly titles: FakeTitles
  readonly sessionQuery: FakeSessionQuery
  readonly warnings: string[]
  lateAnswer: (
    sessionId: string,
    callId: string,
    answer: AskUserQuestionAnswerLike,
  ) => Promise<'answered' | 'closed' | 'error'>
}

/** Build a fully bound harness; pass `bind: false` for first-binding tests. */
export function createHarness(
  options: {
    readonly ownerId?: number
    readonly chatId?: number
    readonly instanceId?: string
    readonly boundChatId?: number
    readonly botId?: number
    readonly bind?: boolean
    /** A raw state file written before the store opens; the bridge does the identity write. */
    readonly rawState?: Record<string, unknown>
    readonly questionTtlMs?: number
    readonly approvalWaitMs?: number
    readonly maxTextChars?: number
    readonly minIntervalMs?: number
    readonly startPolling?: boolean
    readonly sleep?: (ms: number) => Promise<void>
    readonly sessionExists?: (sessionId: string) => Promise<boolean>
  } = {},
): Harness {
  const ownerId = options.ownerId ?? 42
  const botId = options.botId ?? 900
  const chatId = options.chatId ?? -100
  const instanceId = options.instanceId ?? 'instance-a'
  const boundChatId = options.boundChatId ?? chatId
  const maxTextChars = options.maxTextChars ?? 4096
  const clock = new FakeClock()
  const path = join(mkdtempSync(join(tmpdir(), 'dsh-telegram-')), 'state.json')
  if (options.rawState !== undefined) {
    writeFileSync(path, JSON.stringify(options.rawState))
  }
  const state = new StateStore(path, clock.now)
  const telegram = new FakeTelegram()
  telegram.now = clock.now
  telegram.botId = botId
  telegram.members.clear()
  telegram.members.set(ownerId, 'member')
  telegram.members.set(botId, 'administrator')
  // The production bridge confirms identity before a binding can exist. A raw
  // pre-instance file must reach that path untouched, so the harness seeds only
  // when the test did not provide one.
  if (options.rawState === undefined) {
    state.confirmIdentity(botId, ownerId)
    if (options.bind !== false) {
      state.bind(boundChatId, instanceId)
      state.setAudience(true)
    }
  }
  let topicsRef: TopicManager | undefined
  let observerRef: SessionObserver | undefined
  let bridgeRef: Bridge | undefined
  const outbox = new Outbox({
    client: telegram,
    chatId,
    minIntervalMs: options.minIntervalMs ?? 0,
    typingIntervalMs: 0,
    now: clock.now,
    sleep: options.sleep ?? clock.sleep,
    isEnabled: () => state.isDeliveryEnabled(),
    deliveryEpoch: () => state.deliveryEpoch(),
    onForbidden: () => bridgeRef?.onForbidden(),
    onWarning: (message) => warnings.push(message),
    onThreadMissing: async (threadId) => {
      const record = topicsRef?.records().find((item) => item.threadId === threadId)
      if (record === undefined || topicsRef === undefined) return undefined
      const replacement = await topicsRef.replaceMissingThread(record.sessionId)
      return replacement?.threadId ?? undefined
    },
  })
  const sessions = new FakeSessions()
  const controller = new FakeController()
  // A created session is immediately live and flushable, as the real store is.
  controller.onCreate = (sessionId) => {
    sessions.add(new FakeSession(sessionId))
  }
  const userQuestions = new FakeUserQuestions()
  const gateway = new FakeGateway()
  const workspace = new FakeWorkspace()
  const titles = new FakeTitles()
  const sessionQuery = new FakeSessionQuery()
  const warnings: string[] = []
  const titleFor = (sessionId: string): string | undefined => {
    const session = sessions.get(sessionId)
    return session === undefined ? undefined : titles.titles.get(session.id)
  }
  const topics = new TopicManager({
    state,
    client: telegram,
    outbox,
    chatId: () => state.state.boundChatId,
    titleFor,
    now: clock.now,
    canAct: () => state.isDeliveryEnabled(),
    isRoot: (sessionId) => {
      const session = sessions.get(sessionId)
      return session === undefined ? undefined : isRootSession(session)
    },
    isArchived: (sessionId) => workspace.archivedSessionIds.includes(sessionId),
    onActive: (sessionId) => observerRef?.flushCompletion(sessionId),
  })
  topicsRef = topics
  const observer = new SessionObserver({
    topics,
    outbox,
    state,
    maxTextChars,
    titleFor,
    warn: (message) => warnings.push(message),
    suspension: () => state.deliveryEpoch(),
  })
  observerRef = observer
  const harness = {
    ownerId,
    botId,
    chatId,
    path,
    clock,
    state,
    telegram,
    outbox,
    topics,
    observer,
    sessions,
    controller,
    userQuestions,
    gateway,
    workspace,
    titles,
    sessionQuery,
    warnings,
  } as Omit<Harness, 'questions' | 'approvals' | 'journal' | 'bridge' | 'lateAnswer'> & {
    questions: QuestionBroker
    approvals: ApprovalBroker
    journal: Journal
    bridge: Bridge
    lateAnswer: Harness['lateAnswer']
  }
  const questionState = (sessionId: string, callId: string): string => {
    const row = controller.items.find((item) => item.sessionId === sessionId)
    const live = sessions.get(sessionId)
    return questionStateFrom(
      row?.projections?.values?.userQuestions,
      live?.snapshotEvents() ?? [],
      callId,
    )
  }
  harness.lateAnswer = async (sessionId, callId, answer) => {
    const before = questionState(sessionId, callId)
    if (before === 'closed') return 'closed'
    if (before !== 'continued') return 'error'
    const agent = controller.agents.get(sessionId)
    if (agent === undefined) return 'closed'
    const after = questionState(sessionId, callId)
    if (after === 'closed') return 'closed'
    if (after !== 'continued') return 'error'
    return userQuestions.answer(agent, callId, answer) ? 'answered' : 'closed'
  }
  const eligible = (): boolean => state.isDeliveryEnabled() && state.state.boundChatId === chatId
  // Mirror the production ensureTopic: an excluded session is a distinct class and
  // an eligible root without a destination is an outage.
  const ensureTopic = async (sessionId: string) => {
    let topic: Awaited<ReturnType<TopicManager['ensure']>>
    try {
      topic = await topics.ensure(sessionId, titleFor(sessionId))
    } catch {
      throw new TopicCreationFailedError(`topic creation failed for ${sessionId}`)
    }
    if (topic !== undefined) return topic
    const session = sessions.get(sessionId)
    const excluded =
      (session !== undefined && !isRootSession(session)) ||
      topics.isArchived(sessionId) ||
      workspace.archivedSessionIds.includes(sessionId)
    if (excluded) throw new TopicExcludedError(`no Telegram destination for ${sessionId}`)
    throw new TopicCreationFailedError(`topic creation failed for ${sessionId}`)
  }
  const activeThread = (sessionId: string): number | undefined => topics.currentThreadId(sessionId)
  harness.questions = new QuestionBroker({
    state,
    client: telegram,
    outbox,
    chatId: () => state.state.boundChatId,
    isEligible: eligible,
    hasLiveClient: () => gateway.live,
    ensureTopic,
    activeThread,
    answerLate: (sessionId, callId, answer) => harness.lateAnswer(sessionId, callId, answer),
    questionTtlMs: options.questionTtlMs ?? 60_000,
    maxTextChars,
    actionableRetryMs: 0,
    livenessPollMs: 5,
    sleep: clock.sleep,
    now: clock.now,
    logger: quietLogger,
  })
  harness.approvals = new ApprovalBroker({
    state,
    client: telegram,
    outbox,
    chatId: () => state.state.boundChatId,
    isEligible: eligible,
    hasLiveClient: () => gateway.live,
    ensureTopic,
    activeThread,
    approvalWaitMs: options.approvalWaitMs ?? 60_000,
    maxTextChars,
    actionableRetryMs: 0,
    livenessPollMs: 5,
    sleep: clock.sleep,
    now: clock.now,
    logger: quietLogger,
  })
  harness.journal = new Journal({
    controller,
    sessions,
    sessionExists:
      options.sessionExists ??
      (async (sessionId) =>
        sessions.get(sessionId) !== undefined ||
        controller.items.some((item) => item.sessionId === sessionId)),
    isArchived: (sessionId) =>
      state.state.topics[sessionId]?.archived === true ||
      workspace.archivedSessionIds.includes(sessionId),
  })
  harness.bridge = new Bridge({
    config: {
      ownerId,
      chatId,
      instanceId,
      pollTimeoutSec: 1,
      maxTextChars,
    },
    state,
    client: telegram,
    outbox,
    topics,
    observer,
    questions: harness.questions,
    approvals: harness.approvals,
    journal: harness.journal,
    controller,
    sessions,
    agents: { get: (id: string) => controller.agents.get(id) },
    sessionTitle: titles,
    typertGateway: gateway,
    workspaceRegistry: workspace,
    sessionQuery,
    logger: quietLogger,
    now: clock.now,
    ...(options.sleep === undefined ? { sleep: clock.sleep } : { sleep: options.sleep }),
    startPolling: options.startPolling ?? false,
  })
  bridgeRef = harness.bridge
  return harness as Harness
}

/** Build a message update for the routing tests. */
export function messageUpdate(
  updateId: number,
  options: {
    readonly text?: string
    readonly threadId?: number
    readonly fromId?: number
    readonly chatId?: number
    readonly replyTo?: {
      text: string
      threadId?: number
      fromId?: number
      messageId?: number
    }
  },
): TelegramUpdate {
  const chatId = options.chatId ?? -100
  const fromId = options.fromId ?? 42
  const message: TelegramMessage = {
    message_id: updateId,
    chat: { id: chatId, type: 'supergroup', is_forum: true },
    from: { id: fromId, first_name: 'Owner' },
    ...(options.text === undefined ? {} : { text: options.text }),
    ...(options.threadId === undefined ? {} : { message_thread_id: options.threadId }),
    ...(options.replyTo === undefined
      ? {}
      : {
          reply_to_message: {
            message_id: options.replyTo.messageId ?? 1,
            chat: { id: chatId },
            from: { id: options.replyTo.fromId ?? 900, is_bot: true },
            ...((options.replyTo.threadId ?? options.threadId) === undefined
              ? {}
              : { message_thread_id: options.replyTo.threadId ?? options.threadId }),
            text: options.replyTo.text,
          },
        }),
  }
  return { update_id: updateId, message }
}

/** Build a callback query update. */
export function callbackUpdate(
  updateId: number,
  data: string,
  options: { readonly threadId?: number; readonly fromId?: number; readonly chatId?: number } = {},
): TelegramUpdate {
  const chatId = options.chatId ?? -100
  const query: TelegramCallbackQuery = {
    id: `cb-${String(updateId)}`,
    from: { id: options.fromId ?? 42, first_name: 'Owner' },
    message: {
      message_id: 1,
      chat: { id: chatId },
      ...(options.threadId === undefined ? {} : { message_thread_id: options.threadId }),
    },
    data,
  }
  return { update_id: updateId, callback_query: query }
}

/** Build a membership update. */
export function memberUpdate(
  updateId: number,
  options: {
    readonly kind?: 'chat_member' | 'my_chat_member'
    readonly userId: number
    readonly status: string
    readonly chatId?: number
    readonly isMember?: boolean
  },
): TelegramUpdate {
  const chatId = options.chatId ?? -100
  const update: TelegramChatMemberUpdated = {
    chat: { id: chatId, type: 'supergroup', is_forum: true },
    from: { id: options.userId },
    date: 0,
    old_chat_member: { status: 'member', user: { id: options.userId } },
    new_chat_member: {
      status: options.status,
      user: { id: options.userId },
      ...(options.isMember === undefined ? {} : { is_member: options.isMember }),
    },
  }
  return options.kind === 'my_chat_member'
    ? { update_id: updateId, my_chat_member: update }
    : { update_id: updateId, chat_member: update }
}

/** A network error for retry tests. */
export function networkError(): TelegramError {
  return new TelegramError('network', 'sendMessage: request failed')
}

/** A Telegram failure for a thread that no longer exists. */
export function threadMissingError(): TelegramError {
  return new TelegramError('thread-not-found', 'sendMessage: message thread not found')
}
