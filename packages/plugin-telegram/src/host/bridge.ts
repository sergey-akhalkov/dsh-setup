/**
 * The bridge orchestrator: identity, binding and audience gate, archive
 * reconciliation, durable page staging and drain, command/callback execution,
 * topic lifecycle, membership monitoring, and the polling lifecycle.
 */

import type { ApprovalBroker } from './approvals.js'
import { isValidPromptText, type Journal } from './journal.js'
import type { Outbox } from './outbox.js'
import { OUTCOME } from './outcome.js'
import { PollLoop } from './poll.js'
import type { QuestionBroker } from './questions.js'
import type { PanelRow } from './router.js'
import { classifyCallback, classifyMessage, renderPanel } from './router.js'
import type { SessionObserver } from './session-observer.js'
import type { InboxEntry, StateStore } from './state.js'
import type {
  AgentsLike,
  BridgeLogger,
  SessionControllerLike,
  SessionsLike,
  SessionTitleLike,
  TypertGatewayLike,
  WorkspaceRegistryLike,
} from './surfaces.js'
import { openTurnOf } from './surfaces.js'
import type {
  TelegramChatMemberUpdated,
  TelegramMessage,
  TelegramUpdate,
} from './telegram-client.js'
import type { TopicManager } from './topics.js'

/** The client surface the bridge itself uses. */
export interface BridgeClient {
  getMe(): Promise<{ readonly id: number }>
  getChatMemberCount(chatId: number): Promise<number>
  getChatMember(chatId: number, userId: number): Promise<{ readonly status: string }>
  getUpdates(
    offset: number | undefined,
    timeoutSec: number,
    signal: AbortSignal,
  ): Promise<TelegramUpdate[]>
  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean>
}

/** Aggregated operational counters; no content is kept. */
export interface BridgeStats {
  foreignSenders: number
  foreignChats: number
  ignored: number
}

/** The bridge seams. */
export interface BridgeOptions {
  readonly config: {
    readonly ownerId: number
    readonly chatId: number
    readonly pollTimeoutSec: number
    readonly maxTextChars: number
  }
  readonly state: StateStore
  readonly client: BridgeClient
  readonly outbox: Outbox
  readonly topics: TopicManager
  readonly observer: SessionObserver
  readonly questions: QuestionBroker
  readonly approvals: ApprovalBroker
  readonly journal: Journal
  readonly controller: SessionControllerLike | undefined
  readonly sessions: SessionsLike | undefined
  readonly agents: AgentsLike | undefined
  readonly sessionTitle: SessionTitleLike | undefined
  readonly typertGateway: TypertGatewayLike | undefined
  readonly workspaceRegistry: WorkspaceRegistryLike | undefined
  readonly logger: BridgeLogger
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
  /** Start the long-poll loop from `start()` (default true; tests drive updates directly). */
  readonly startPolling?: boolean
}

/** One bridge instance owns one bot and one private group. */
export class Bridge {
  private readonly stats: BridgeStats = { foreignSenders: 0, foreignChats: 0, ignored: 0 }
  private readonly now: () => number
  private poll: PollLoop | undefined
  private botId: number | undefined
  private started = false
  private stopped = false
  private mode: 'inactive' | 'active' | 'binding-only' | 'stopped' = 'inactive'
  private hadTransient = false
  private lastSuspensionNotice: string | undefined

  constructor(private readonly options: BridgeOptions) {
    this.now = options.now ?? Date.now
  }

  /** `active` once bound and verified, `binding-only` while waiting to bind. */
  get stateMode(): string {
    return this.mode
  }

  /** Content-free counters, safe to log or assert in tests. */
  get counters(): Readonly<BridgeStats> {
    return { ...this.stats }
  }

  /** Report a 403 from an outbound call: group rights were lost. */
  onForbidden(): void {
    void this.suspend(OUTCOME.lostGroupRights)
  }

  /** Confirm identity, reconcile archives, gate delivery, and start polling. */
  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    try {
      const me = await this.options.client.getMe()
      this.botId = me.id
      const identity = this.options.state.confirmIdentity(me.id, this.options.config.ownerId)
      if (identity.reset) {
        this.options.logger.info(
          `telegram bridge: ${identity.reason ?? 'identity changed'}; routing reset`,
        )
      }
    } catch (error) {
      this.options.logger.warn(
        `telegram bridge: bot identity check failed; no polling (${messageOf(error)})`,
      )
      return
    }
    this.options.questions.reconcileExpiry()
    const bound = this.options.state.state.boundChatId
    if (bound === this.options.config.chatId) {
      this.outboxGroup(bound)
      this.mode = 'active'
      const verified = await this.verifyAudience()
      if (verified) {
        await this.reconcileArchives()
        await this.options.topics.runRecordedRetries()
        await this.drain()
      }
    } else {
      this.mode = 'binding-only'
      if (bound !== undefined) this.outboxGroup(bound)
      this.options.state.setAudience(
        false,
        bound === undefined ? 'not bound' : 'configured chat id changed; rebind required',
      )
    }
    if (this.options.startPolling !== false) this.startPolling()
  }

  /** Cancel the in-flight poll on unload. */
  stop(): void {
    this.stopped = true
    this.mode = 'stopped'
    this.poll?.stop()
    this.poll = undefined
  }

  /**
   * Stage every update of one fetched page durably, then drain the contiguous
   * prefix. Staging happens before the first side effect of the page.
   */
  async handleUpdates(updates: readonly TelegramUpdate[]): Promise<void> {
    if (this.stopped || updates.length === 0) return
    const entries: InboxEntry[] = []
    for (const update of updates) entries.push(this.stage(update))
    this.options.state.stage(entries)
    await this.drain()
  }

  /** Drain the journal and staged commands in order; a retryable prompt stops the prefix. */
  async drain(): Promise<void> {
    for (;;) {
      const state = this.options.state.state
      const entry = state.inbox.find((item) => item.updateId === state.offset)
      if (entry === undefined) {
        const before = state.offset
        this.options.state.advance()
        if (this.options.state.state.offset === before) return
        continue
      }
      if (entry.status === 'settled') {
        this.options.state.advance()
        continue
      }
      if (entry.kind === 'prompt') {
        if (!this.options.state.isDeliveryEnabled()) {
          this.options.state.settle(entry.updateId, 'skipped', 'delivery suspended')
          await this.notice(entry.threadId, OUTCOME.deliverySuspended)
          this.options.state.advance()
          continue
        }
        const result = await this.options.journal.admit(entry)
        if (result.kind === 'delivered') {
          this.options.state.settle(entry.updateId, 'delivered')
          this.options.state.advance()
          continue
        }
        if (result.kind === 'terminal') {
          this.options.state.settle(entry.updateId, 'skipped', result.notice)
          await this.notice(entry.threadId, result.notice)
          this.options.state.advance()
          continue
        }
        this.options.logger.debug(result.notice)
        return
      }
      try {
        await this.execute(entry)
        this.options.state.settle(entry.updateId, 'delivered')
        this.options.state.advance()
        // A rebind may clear the inbox; still acknowledge the action itself.
        if (this.options.state.state.offset <= entry.updateId) {
          this.options.state.save((state) => {
            state.offset = entry.offset
            state.uncommittedOffset = Math.max(state.uncommittedOffset, entry.offset)
          })
        }
      } catch (error) {
        this.options.logger.warn(`staged action deferred: ${messageOf(error)}`)
        return
      }
    }
  }

  /** Verify the owner-and-bot-only audience before delivery. */
  async verifyAudience(): Promise<boolean> {
    const bound = this.options.state.state.boundChatId
    if (bound === undefined || this.botId === undefined) {
      this.options.state.setAudience(false, 'not bound')
      return false
    }
    try {
      const count = await this.options.client.getChatMemberCount(bound)
      const owner = await this.options.client.getChatMember(bound, this.options.config.ownerId)
      const bot = await this.options.client.getChatMember(bound, this.botId)
      const ownerPresent = ['member', 'restricted', 'administrator', 'creator'].includes(
        owner.status,
      )
      const botAdmin = ['administrator', 'creator'].includes(bot.status)
      if (count === 2 && ownerPresent && botAdmin) {
        const wasSuspended = this.options.state.state.deliverySuspended
        this.options.state.setAudience(true)
        this.lastSuspensionNotice = undefined
        if (wasSuspended) await this.notice(undefined, OUTCOME.audienceRestored)
        return true
      }
      const reason =
        count !== 2 ? OUTCOME.extraMember : !ownerPresent ? OUTCOME.ownerMissing : OUTCOME.demoted
      await this.suspend(reason)
      return false
    } catch (error) {
      this.options.logger.warn(`audience check failed: ${messageOf(error)}`)
      await this.suspend(OUTCOME.audienceFailed)
      return false
    }
  }

  private async suspend(reason: string): Promise<void> {
    this.options.state.setAudience(false, reason)
    if (this.lastSuspensionNotice === reason) return
    this.lastSuspensionNotice = reason
    await this.notice(undefined, reason, true)
  }

  private startPolling(): void {
    this.poll = new PollLoop({
      getUpdates: (offset, timeoutSec, signal) =>
        this.options.client.getUpdates(offset, timeoutSec, signal),
      currentOffset: () => this.options.state.state.offset,
      handlePage: async (updates) => {
        await this.handleUpdates(updates)
      },
      drain: async () => {
        await this.drain()
      },
      pollTimeoutSec: this.options.config.pollTimeoutSec,
      onUnauthorized: (error) => {
        this.options.logger.warn(`telegram bridge: polling stopped: ${error.message}`)
        this.options.state.setAudience(false, 'unauthorized')
      },
      onConflict: (attempt) => {
        this.options.logger.warn(
          `telegram bridge: another consumer polled this bot (attempt ${String(attempt)}); backing off`,
        )
      },
      onRateLimited: (wait) => {
        this.options.logger.warn(
          `telegram bridge: rate limited; waiting ${String(Math.ceil(wait / 1000))}s`,
        )
      },
      onTransient: (error) => {
        this.hadTransient = true
        this.options.logger.warn(`telegram bridge: poll failed: ${messageOf(error)}`)
      },
      onGap: () => {
        this.options.state.setAudience(false, 'audience verification expired after a poll gap')
        void this.verifyAudience()
      },
      onSuccess: () => {
        if (!this.hadTransient) return
        this.hadTransient = false
        void this.options.topics.runRecordedRetries()
      },
      ...(this.options.now === undefined ? {} : { now: this.options.now }),
      ...(this.options.sleep === undefined ? {} : { sleep: this.options.sleep }),
    })
    this.poll.start()
  }

  private stage(update: TelegramUpdate): InboxEntry {
    const base = {
      updateId: update.update_id,
      offset: update.update_id + 1,
      status: 'staged' as const,
      createdAt: this.now(),
    }
    if (update.message !== undefined)
      return { ...base, ...this.stageMessage(update.message, update.update_id) }
    if (update.callback_query !== undefined) {
      const query = update.callback_query
      const bound = this.options.state.state.boundChatId
      if (
        query.from.id !== this.options.config.ownerId ||
        query.message === undefined ||
        query.message.chat.id !== bound
      ) {
        this.stats.foreignSenders += 1
        return { ...base, kind: 'ignore' }
      }
      const threadId = query.message.message_thread_id
      return {
        ...base,
        kind: 'callback',
        ...(threadId === undefined ? {} : { threadId }),
        ...(query.data === undefined ? {} : { callbackData: query.data }),
        args: { callbackQueryId: query.id },
      }
    }
    if (update.chat_member !== undefined) {
      return {
        ...base,
        ...this.stageMembership(update.chat_member, 'chat_member'),
      }
    }
    if (update.my_chat_member !== undefined) {
      return {
        ...base,
        ...this.stageMembership(update.my_chat_member, 'my_chat_member'),
      }
    }
    this.stats.ignored += 1
    return { ...base, kind: 'ignore' }
  }

  private stageMessage(
    message: TelegramMessage,
    updateId: number,
  ): Omit<InboxEntry, 'updateId' | 'offset' | 'status' | 'createdAt'> {
    if (message.from === undefined) {
      this.stats.ignored += 1
      return { kind: 'ignore' }
    }
    if (message.from.id !== this.options.config.ownerId) {
      this.stats.foreignSenders += 1
      return { kind: 'ignore' }
    }
    if (message.chat.id !== this.options.config.chatId) {
      this.stats.foreignChats += 1
      return { kind: 'ignore' }
    }
    const context = {
      ownerId: this.options.config.ownerId,
      chatId: this.options.config.chatId,
      boundChatId: this.options.state.state.boundChatId,
      topics: Object.values(this.options.state.state.topics),
    }
    const action = classifyMessage(message, context)
    switch (action.kind) {
      case 'start':
        return { kind: 'command', command: 'start' }
      case 'sessions':
        return {
          kind: 'command',
          command: 'sessions',
          ...(message.message_thread_id === undefined
            ? {}
            : { threadId: message.message_thread_id }),
        }
      case 'panel':
        return { kind: 'command', command: 'panel' }
      case 'stop':
        return {
          kind: 'command',
          command: 'stop',
          sessionId: action.sessionId,
          threadId: action.threadId,
          args: this.stopArgs(action.sessionId),
        }
      case 'reply':
        return {
          kind: 'command',
          command: 'reply',
          threadId: action.threadId,
          args: {
            callRef: action.marker.callRef,
            copyId: action.marker.copyId,
            text: action.text,
          },
        }
      case 'prompt':
        if (!isValidPromptText(action.text)) {
          return { kind: 'ignore', threadId: action.threadId, notice: OUTCOME.promptInvalid }
        }
        return {
          kind: 'prompt',
          text: action.text,
          sessionId: action.sessionId,
          threadId: action.threadId,
          requestId: `telegram-${String(updateId)}`,
        }
      case 'ignore':
        return {
          kind: 'ignore',
          ...(message.message_thread_id === undefined
            ? {}
            : { threadId: message.message_thread_id }),
          ...(action.notice === undefined ? {} : { notice: action.notice }),
        }
    }
  }

  private stageMembership(
    update: TelegramChatMemberUpdated,
    kind: 'chat_member' | 'my_chat_member',
  ): InboxEntry {
    const base = {
      updateId: 0,
      offset: 0,
      status: 'staged' as const,
      createdAt: this.now(),
    }
    // The caller stamps the real update id; membership carries no content.
    if (update.chat.id !== this.options.state.state.boundChatId) {
      this.stats.foreignChats += 1
      return { ...base, kind: 'ignore' }
    }
    return {
      ...base,
      kind: 'command',
      command: 'membership',
      args: {
        membership: kind,
        status: update.new_chat_member.status,
        userId: update.new_chat_member.user.id,
      },
    }
  }

  private stopArgs(sessionId: string): Readonly<Record<string, string | number>> {
    const observed = this.options.observer.openTurn(sessionId)
    if (observed !== undefined) return { turn: observed }
    const session = this.options.sessions?.get(sessionId)
    const current = session === undefined ? undefined : openTurnOf(session.snapshotEvents())
    return current === undefined ? {} : { turn: current }
  }

  private async execute(entry: InboxEntry): Promise<void> {
    if (entry.kind === 'ignore') {
      if (entry.notice !== undefined) await this.notice(entry.threadId, entry.notice)
      return
    }
    if (entry.kind === 'callback') return await this.executeCallback(entry)
    if (entry.kind !== 'command') return
    switch (entry.command) {
      case 'start':
        return await this.bindOrResume()
      case 'sessions':
      case 'panel':
        if (!this.options.state.isDeliveryEnabled()) {
          await this.notice(entry.threadId, OUTCOME.audienceFailed)
          return
        }
        return await this.sendPanel(entry.threadId)
      case 'stop':
        return await this.executeStop(entry)
      case 'reply': {
        const callRef = entry.args?.callRef
        const copyId = entry.args?.copyId
        const text = entry.args?.text
        if (typeof callRef !== 'string' || typeof copyId !== 'string' || typeof text !== 'string') {
          return
        }
        if (this.options.approvals.decisionOf(callRef) !== undefined) {
          await this.notice(entry.threadId, OUTCOME.approvalRefused)
          return
        }
        await this.options.questions.handleReply(callRef, copyId, text)
        return
      }
      case 'membership':
        return await this.executeMembership(entry)
      default:
        return
    }
  }

  private async executeCallback(entry: InboxEntry): Promise<void> {
    const callbackQueryId =
      typeof entry.args?.callbackQueryId === 'string' ? entry.args.callbackQueryId : undefined
    const action = classifyCallback(entry.callbackData)
    if (callbackQueryId === undefined) return
    switch (action.kind) {
      case 'question':
        await this.options.questions.handleCallback(
          callbackQueryId,
          action.callRef,
          action.copyId,
          action.questionIndex,
          action.optionIndex,
        )
        return
      case 'question-done':
        await this.options.questions.handleDone(callbackQueryId, action.callRef, action.copyId)
        return
      case 'approval':
        await this.options.approvals.handleCallback(
          callbackQueryId,
          action.callRef,
          action.copyId,
          action.decision,
        )
        return
      case 'retry-topic': {
        await this.options.client.answerCallbackQuery(callbackQueryId).catch(() => false)
        const topic = await this.options.topics.explicitRetry(action.sessionId)
        await this.notice(
          entry.threadId,
          topic === undefined
            ? 'Topic retry failed; retry again from /sessions.'
            : 'Topic created.',
        )
        return
      }
      case 'select': {
        await this.options.client.answerCallbackQuery(callbackQueryId).catch(() => false)
        await this.selectSession(action.sessionId, entry.threadId)
        return
      }
      case 'panel':
        await this.options.client.answerCallbackQuery(callbackQueryId).catch(() => false)
        await this.sendPanel(entry.threadId)
        return
      case 'unknown':
        await this.options.client.answerCallbackQuery(callbackQueryId).catch(() => false)
        return
    }
  }

  private async bindOrResume(): Promise<void> {
    const configured = this.options.config.chatId
    const bound = this.options.state.state.boundChatId
    if (bound === undefined) {
      this.options.state.bind(configured)
      this.outboxGroup(configured)
      this.mode = 'active'
      await this.verifyAudience()
      return
    }
    if (bound !== configured) {
      const report = this.options.state.settleForRebind()
      this.outboxGroup(configured)
      this.options.state.bind(configured)
      this.mode = 'active'
      await this.verifyAudience()
      await this.notice(
        undefined,
        `${OUTCOME.rebindReport} Delivered: ${String(report.delivered)}, skipped: ${String(report.skipped)}.`,
      )
      return
    }
    await this.verifyAudience()
  }

  private async executeStop(entry: InboxEntry): Promise<void> {
    const sessionId = entry.sessionId
    if (sessionId === undefined || this.options.controller === undefined) return
    const recorded = typeof entry.args?.turn === 'number' ? entry.args.turn : undefined
    const session = this.options.sessions?.get(sessionId)
    const live = this.options.agents?.get(sessionId)
    const observed = this.options.observer.openTurn(sessionId)
    const current =
      observed ?? (session === undefined ? undefined : openTurnOf(session.snapshotEvents()))
    if (recorded === undefined || current === undefined || recorded !== current) {
      await this.notice(entry.threadId, OUTCOME.stopStale)
      return
    }
    if (live === undefined) {
      await this.notice(entry.threadId, OUTCOME.stopNoTurn)
      return
    }
    // No await between the live re-read above and this cancellation.
    this.options.controller.cancel({ sessionId })
    await this.notice(entry.threadId, OUTCOME.stopRequested)
  }

  private async executeMembership(entry: InboxEntry): Promise<void> {
    const kind = entry.args?.membership
    const status = entry.args?.status
    const userId = entry.args?.userId
    if (typeof status !== 'string' || typeof userId !== 'number') return
    const active = ['member', 'restricted', 'administrator', 'creator'].includes(status)
    if (kind === 'my_chat_member') {
      if (active && status !== 'administrator' && status !== 'creator') {
        await this.suspend(OUTCOME.demoted)
      } else if (status === 'administrator' || status === 'creator') {
        await this.verifyAudience()
      }
      return
    }
    if (typeof this.botId === 'number' && userId === this.botId) {
      if (status === 'administrator' || status === 'creator') await this.verifyAudience()
      else await this.suspend(OUTCOME.demoted)
      return
    }
    if (userId === this.options.config.ownerId) {
      if (!active) await this.suspend(OUTCOME.ownerMissing)
      else await this.verifyAudience()
      return
    }
    if (active) await this.suspend(OUTCOME.extraMember)
    else await this.verifyAudience()
  }

  private async selectSession(sessionId: string, threadId: number | undefined): Promise<void> {
    if (!this.options.state.isDeliveryEnabled()) {
      await this.notice(threadId, OUTCOME.audienceFailed)
      return
    }
    const rows = await this.rootSessions()
    const row = rows.find((item) => item.sessionId === sessionId)
    if (row === undefined) {
      await this.notice(threadId, OUTCOME.sessionNotFound)
      return
    }
    if (row.archived) {
      await this.notice(threadId, OUTCOME.selectionArchived)
      return
    }
    const topic = await this.options.topics.ensure(sessionId, row.title)
    if (topic === undefined || topic.threadId === null) {
      await this.notice(threadId, 'This session has no live topic yet; retry from /sessions.')
      return
    }
    await this.notice(topic.threadId, OUTCOME.selectionLinked)
  }

  private async sendPanel(threadId: number | undefined): Promise<void> {
    if (this.options.controller === undefined) {
      await this.notice(threadId, 'The session service is unavailable.')
      return
    }
    const rows = await this.rootSessions()
    const panel = renderPanel(rows)
    await this.options.outbox.send(threadId, panel.text, {
      replyMarkup: panel.keyboard,
      maxChars: this.options.config.maxTextChars,
    })
  }

  private async rootSessions(): Promise<PanelRow[]> {
    if (this.options.controller === undefined) return []
    const listed = await this.options.controller.list({})
    const archived = new Set(this.options.workspaceRegistry?.archivedSessionIds ?? [])
    return listed.items
      .filter((item) => item.origin !== 'subagent')
      .map((item) => {
        const topic = this.options.topics.record(item.sessionId)
        const live = this.options.sessions?.get(item.sessionId)
        const title =
          (live === undefined ? undefined : this.options.sessionTitle?.get(live)?.title?.trim()) ??
          topic?.title ??
          `Session ${item.sessionId.slice(0, 8)}`
        return {
          sessionId: item.sessionId,
          title,
          archived: archived.has(item.sessionId) || topic?.archived === true,
          running: item.running === true,
          needsTopicRetry: topic?.status === 'failed',
        }
      })
  }

  /** Reconcile stored topics and journal receipts against the archive registry. */
  private async reconcileArchives(): Promise<void> {
    const archivedIds = this.options.workspaceRegistry?.archivedSessionIds ?? []
    if (archivedIds.length === 0) return
    const archived = new Set(archivedIds)
    this.options.observer.reconcileArchived(archivedIds)
    let delivered = 0
    let skipped = 0
    for (const entry of [...this.options.state.state.inbox]) {
      if (entry.kind !== 'prompt' || entry.sessionId === undefined) continue
      if (!archived.has(entry.sessionId) || entry.status === 'settled') continue
      this.options.state.settle(entry.updateId, 'skipped', 'session archived before admission')
      await this.notice(entry.threadId, 'This session was archived; its queued prompt was skipped.')
      skipped += 1
    }
    this.options.state.advance()
    for (const receipt of this.options.state.state.receipts) {
      if (receipt.kind !== 'prompt' || receipt.sessionId === undefined) continue
      if (!archived.has(receipt.sessionId)) continue
      if (receipt.outcome === 'delivered') delivered += 1
    }
    if (delivered + skipped > 0) {
      await this.notice(
        undefined,
        `Archive reconcile: ${String(delivered)} delivered, ${String(skipped)} skipped.`,
      )
    }
  }

  private outboxGroup(chatId: number): void {
    this.options.outbox.setChatId(chatId)
  }

  private async notice(threadId: number | undefined, text: string, force = false): Promise<void> {
    const bound = this.options.state.state.boundChatId
    // During a binding-only phase neither group receives bridge notices.
    if (bound === undefined || bound !== this.options.config.chatId) return
    try {
      await this.options.outbox.send(threadId, text, {
        maxChars: this.options.config.maxTextChars,
        force,
      })
    } catch (error) {
      this.options.logger.warn(`telegram notice failed: ${messageOf(error)}`)
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error'
}
