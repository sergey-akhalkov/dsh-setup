/**
 * Telegram bridge plugin entry: inert without a token, owner id, and group id;
 * otherwise it wires the Host surfaces, the durable state, the outbound queue,
 * the Telegram client, and starts outbound long polling.
 */
import type { Context } from '@deepseek-ai/cordis'
import { ApprovalBroker } from './approvals.js'
import { Bridge } from './bridge.js'
import { type Config, defaultStatePath, resolveConfig } from './config.js'
import { isAbsentSessionError, Journal } from './journal.js'
import { Outbox } from './outbox.js'
import { QuestionBroker } from './questions.js'
import { SessionObserver } from './session-observer.js'
import { StateStore } from './state.js'
import type {
  AgentLike,
  AgentsLike,
  ApprovalOutcomeLike,
  ApprovalRequestLike,
  AskUserQuestionAnswerLike,
  AskUserQuestionRequestLike,
  BridgeLogger,
  SessionControllerLike,
  SessionEventLike,
  SessionLike,
  SessionQueryLike,
  SessionsLike,
  SessionTitleLike,
  TypertGatewayLike,
  UserQuestionsLike,
  WorkspaceRegistryLike,
} from './surfaces.js'
import {
  isRootSession,
  questionContinuedInLog,
  questionSettledInLog,
  questionStateFrom,
} from './surfaces.js'
import { TelegramClient } from './telegram-client.js'
import { TopicCreationFailedError, TopicExcludedError, TopicManager } from './topics.js'

/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-telegram'

/** Host services the bridge composes on; the row stays disabled until configured. */
export const inject = [
  'sessions',
  'agents',
  'sessionController',
  'userQuestions',
  'approval',
  'sessionTitle',
  'typertGateway',
  'workspaceRegistry',
  'sessionQuery',
]

/** Register one Host event without importing the DSH event catalogs into this package. */
function listen<A extends unknown[], R>(
  ctx: Context,
  name: string,
  listener: (...args: A) => R,
  options?: { readonly prepend?: boolean },
): void {
  const host = ctx as unknown as {
    on(name: string, listener: (...args: A) => R, options?: { readonly prepend?: boolean }): unknown
  }
  host.on(name, listener, options)
}

/** The surfaces a late question answer needs. */
export interface AnswerLateDeps {
  readonly controller: SessionControllerLike
  readonly sessions: SessionsLike
  readonly userQuestions: UserQuestionsLike
  readonly sessionQuery?: SessionQueryLike | undefined
}

/** Build the durable late-answer bridge used by the question broker. */
export function createAnswerLate(
  deps: AnswerLateDeps,
): (
  sessionId: string,
  callId: string,
  answer: AskUserQuestionAnswerLike,
) => Promise<'answered' | 'closed' | 'error'> {
  /**
   * Read the durable user-questions projection for one exact call. The exact
   * service projection wins; a cold session is inspected from its stored log
   * (never the cached list row), and only positive continued evidence lets a
   * late answer resume the session.
   */
  const readQuestionState = async (
    sessionId: string,
    callId: string,
  ): Promise<'open' | 'continued' | 'closed' | 'indeterminate'> => {
    let projection: unknown = deps.userQuestions.pending?.(sessionId, callId)
    let cachedAt: number | undefined
    if (projection !== undefined) {
      projection = { ...(projection as Record<string, unknown>), callId }
    } else {
      // The optional per-call lookup can be absent after a restart; the controller
      // list projection is affirmative continuation evidence too.
      try {
        const listed = await deps.controller.list({})
        const row = listed.items.find((item) => item.sessionId === sessionId)
        projection = row?.projections?.values?.userQuestions
        cachedAt = row?.updatedAt
      } catch {
        projection = undefined
      }
    }
    // A cache miss falls back to the exact call as recorded in the session log;
    // a stale cached "closed" must not outlive a newer stored event.
    const derive = (
      events: readonly SessionEventLike[],
    ): 'open' | 'continued' | 'closed' | 'indeterminate' => {
      const state = questionStateFrom(projection, events, callId)
      if (state === 'unknown') {
        return questionContinuedInLog(events, callId) ? 'continued' : 'indeterminate'
      }
      if (
        state === 'closed' &&
        cachedAt !== undefined &&
        !questionSettledInLog(events, callId) &&
        events.some((event) => event.time > cachedAt)
      ) {
        return 'indeterminate'
      }
      return state
    }
    const live = deps.sessions.get(sessionId)
    if (live !== undefined) return derive(live.snapshotEvents())
    const query = deps.sessionQuery
    if (query !== undefined) {
      try {
        return await query.inspectSession(sessionId, (session) => derive(session.snapshotEvents()))
      } catch (error) {
        // A definitively missing stored session is terminal; a read failure is not.
        return isMissingStoredSession(error) ? 'closed' : 'indeterminate'
      }
    }
    return derive([])
  }
  return async (sessionId, callId, answer) => {
    // Positive evidence from the durable projection before an agent is resolved:
    // a closed or concurrently settled call must not wake the session; an
    // unreadable lookup is retryable instead of closing.
    const before = await readQuestionState(sessionId, callId)
    if (before === 'closed') return 'closed'
    // Only a continued call can accept a late answer; a foreground open call or an
    // unreadable projection must never be closed by this path.
    if (before !== 'continued') return 'error'
    let found: Awaited<ReturnType<SessionControllerLike['resolveAgent']>>
    try {
      found = await deps.controller.resolveAgent(sessionId)
    } catch {
      return 'error'
    }
    if (!('agent' in found)) {
      // Recoverable attachment/writer errors stay retryable; only a confirmed
      // missing session closes the call.
      return isAbsentSessionError(found.error) ? 'closed' : 'error'
    }
    const after = await readQuestionState(sessionId, callId)
    if (after === 'closed') return 'closed'
    if (after !== 'continued') return 'error'
    try {
      return deps.userQuestions.answer(found.agent, callId, answer) ? 'answered' : 'closed'
    } catch {
      return 'error'
    }
  }
}

/** Wire the bridge into one Harness host. */
export function apply(ctx: Context, config: Config = {}): void {
  const logger = ctx.logger('dsh-studio-telegram')
  const resolved = resolveConfig(config)
  if (resolved.kind === 'inert') {
    logger.info(`telegram bridge is inert: ${resolved.reason}`)
    return
  }
  const resolvedConfig = resolved.config
  const state = new StateStore(defaultStatePath())
  const sessions = ctx.get('sessions') as SessionsLike | undefined
  const agents = ctx.get('agents') as AgentsLike | undefined
  const controller = ctx.get('sessionController') as SessionControllerLike | undefined
  const userQuestions = ctx.get('userQuestions') as UserQuestionsLike | undefined
  const sessionTitle = ctx.get('sessionTitle') as SessionTitleLike | undefined
  const typertGateway = ctx.get('typertGateway') as TypertGatewayLike | undefined
  const workspaceRegistry = ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined
  const sessionQuery = ctx.get('sessionQuery') as SessionQueryLike | undefined
  if (
    sessions === undefined ||
    controller === undefined ||
    userQuestions === undefined ||
    sessionTitle === undefined
  ) {
    logger.warn('telegram bridge: required Host services are unavailable; the bridge is inert')
    return
  }
  const titleFor = (sessionId: string): string | undefined => {
    const session = sessions.get(sessionId)
    return session === undefined ? undefined : sessionTitle.get(session)?.title
  }
  const client = new TelegramClient({ token: resolvedConfig.token })
  let bridge: Bridge | undefined
  let topicsRef: TopicManager | undefined
  let observerRef: SessionObserver | undefined
  // A binding serves only its own group and instance; a copied or stale file
  // must never queue a send into the configured group under another instance.
  const boundToConfigured = (): boolean =>
    state.state.boundChatId === resolvedConfig.chatId &&
    state.state.instanceId === resolvedConfig.instanceId
  const outbox = new Outbox({
    client,
    chatId: resolvedConfig.chatId,
    minIntervalMs: 3000,
    onForbidden: () => bridge?.onForbidden(),
    onWarning: (message) => logger.warn(message),
    isEnabled: () => state.isDeliveryEnabled() && boundToConfigured(),
    deliveryEpoch: () => state.deliveryEpoch(),
    onThreadMissing: async (threadId) => {
      const record = topicsRef?.records().find((item) => item.threadId === threadId)
      if (record === undefined || topicsRef === undefined) return undefined
      const replacement = await topicsRef.replaceMissingThread(record.sessionId)
      return replacement?.threadId ?? undefined
    },
  })
  const topics = new TopicManager({
    state,
    client,
    outbox,
    chatId: () => state.state.boundChatId,
    titleFor,
    warn: (message) => logger.warn(message),
    canAct: () => state.isDeliveryEnabled() && boundToConfigured(),
    isRoot: (sessionId) => {
      const session = sessions.get(sessionId)
      return session === undefined ? undefined : isRootSession(session)
    },
    isArchived: (sessionId) => workspaceRegistry?.archivedSessionIds.includes(sessionId) === true,
    onActive: (sessionId) => observerRef?.flushCompletion(sessionId),
    onForbidden: () => bridge?.onForbidden(),
    maxChars: resolvedConfig.maxTextChars,
  })
  topicsRef = topics
  const observer = new SessionObserver({
    topics,
    outbox,
    state,
    maxTextChars: resolvedConfig.maxTextChars,
    titleFor,
    warn: (message) => logger.warn(message),
    suspension: () => state.deliveryEpoch(),
  })
  observerRef = observer
  const eligible = (): boolean => state.isDeliveryEnabled() && boundToConfigured()
  const ensureTopic = async (sessionId: string) => {
    let topic: Awaited<ReturnType<TopicManager['ensure']>>
    try {
      topic = await topics.ensure(sessionId, titleFor(sessionId))
    } catch {
      // A storage failure while creating an eligible topic is an outage, not an
      // excluded destination.
      throw new TopicCreationFailedError(`topic creation failed for ${sessionId}`)
    }
    if (topic !== undefined) return topic
    // An excluded session (child or archived) has no Telegram destination; an
    // eligible root whose creation failed or was refused (403/429/unknown) is an
    // outage and must stay under the caller's deadline/liveness handling.
    const session = sessions.get(sessionId)
    const excluded =
      (session !== undefined && !isRootSession(session)) ||
      topics.isArchived(sessionId) ||
      workspaceRegistry?.archivedSessionIds.includes(sessionId) === true
    if (excluded) {
      // The brokers pass the downstream answer through unchanged for this class.
      throw new TopicExcludedError(`the session ${sessionId} has no Telegram destination`)
    }
    throw new TopicCreationFailedError(`topic creation failed for ${sessionId}`)
  }
  const activeThread = (sessionId: string): number | undefined => topics.currentThreadId(sessionId)
  const answerLate = createAnswerLate({
    controller,
    sessions,
    userQuestions,
    sessionQuery,
  })
  const questions = new QuestionBroker({
    state,
    client,
    outbox,
    chatId: () => state.state.boundChatId,
    isEligible: eligible,
    hasLiveClient: () => typertGateway?.hasLiveClient() ?? false,
    ensureTopic,
    activeThread,
    answerLate,
    questionTtlMs: resolvedConfig.questionTtlMs,
    maxTextChars: resolvedConfig.maxTextChars,
    logger: logger as BridgeLogger,
  })
  const approvals = new ApprovalBroker({
    state,
    client,
    outbox,
    chatId: () => state.state.boundChatId,
    isEligible: eligible,
    hasLiveClient: () => typertGateway?.hasLiveClient() ?? false,
    ensureTopic,
    activeThread,
    approvalWaitMs: resolvedConfig.approvalWaitMs,
    maxTextChars: resolvedConfig.maxTextChars,
    logger: logger as BridgeLogger,
  })
  const journal = new Journal({
    controller,
    sessions,
    sessionExists: async (sessionId) => {
      if (sessions.get(sessionId) !== undefined) return true
      const listed = await controller.list({})
      return listed.items.some((item) => item.sessionId === sessionId)
    },
    isArchived: (sessionId) =>
      topics.record(sessionId)?.archived === true ||
      workspaceRegistry?.archivedSessionIds.includes(sessionId) === true,
    warn: (message) => logger.warn(message),
  })
  bridge = new Bridge({
    config: {
      ownerId: resolvedConfig.ownerId,
      chatId: resolvedConfig.chatId,
      instanceId: resolvedConfig.instanceId,
      pollTimeoutSec: resolvedConfig.pollTimeoutSec,
      maxTextChars: resolvedConfig.maxTextChars,
    },
    state,
    client,
    outbox,
    topics,
    observer,
    questions,
    approvals,
    journal,
    controller,
    sessions,
    agents,
    sessionTitle,
    typertGateway,
    workspaceRegistry,
    sessionQuery,
    logger: logger as BridgeLogger,
  })
  listen(ctx, 'session/event', (session: SessionLike, event: SessionEventLike) =>
    observer.observe(session, event),
  )
  listen(ctx, 'agent/error', (payload: { agent: AgentLike; turn: number; error: unknown }) =>
    observer.observeAgentError(payload.agent, payload.turn, payload.error),
  )
  listen(ctx, 'workspace/session-archived', ({ sessionId }: { sessionId: string }) =>
    observer.archive(sessionId),
  )
  listen(
    ctx,
    'user-questions/request',
    (request: AskUserQuestionRequestLike, next: () => Promise<AskUserQuestionAnswerLike>) =>
      questions.onRequest(request, next),
    { prepend: true },
  )
  listen(
    ctx,
    'approval/request',
    (request: ApprovalRequestLike, next: () => Promise<ApprovalOutcomeLike>) =>
      approvals.onRequest(request, next),
    { prepend: true },
  )
  ctx.effect(() => {
    void bridge?.start()
    return () => {
      bridge?.stop()
    }
  }, 'telegram bridge lifecycle')
}

/** The session-query service reports a missing stored session with this code. */
function isMissingStoredSession(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const code = (error as { readonly code?: unknown }).code
  if (code === 'SESSION_QUERY_SESSION_NOT_FOUND') return true
  const message = (error as { readonly message?: unknown }).message
  return typeof message === 'string' && message.includes('SESSION_QUERY_SESSION_NOT_FOUND')
}
