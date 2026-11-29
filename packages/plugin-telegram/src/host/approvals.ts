/**
 * Actionable approvals: Allow and Reject over inline buttons, the bounded
 * fail-closed wait, first-substantive-answer settlement, GUI-win reconciliation,
 * inert late clicks, unknown-send retry on its own timer, and outage liveness.
 */

import type { Outbox } from './outbox.js'
import { OUTCOME } from './outcome.js'
import { actionMarker, fitActionableText } from './router.js'
import type { ApprovalOutcomeLike, ApprovalRequestLike, BridgeLogger } from './surfaces.js'
import type { InlineKeyboard } from './telegram-client.js'
import { TelegramError } from './telegram-client.js'

/** The client subset the approval broker needs. */
export interface ApprovalClient {
  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean>
}

/** One approval offer. */
interface ApprovalOffer {
  readonly callRef: string
  copyId: string
  messageId: number | null
  readonly sessionId: string
  readonly threadId: number
  readonly toolName: string
  readonly reason?: string
  state: 'open' | 'settled' | 'expired'
  decision?: ApprovalOutcomeLike
  delivery: 'offered' | 'failed'
  readonly createdAt: number
  resolve(outcome: ApprovalOutcomeLike): void
  reject(error: unknown): void
}

/** Approval broker seams. */
export interface ApprovalBrokerOptions {
  readonly state: { isDeliveryEnabled(): boolean }
  readonly client: ApprovalClient
  readonly outbox: Outbox
  readonly chatId: () => number | undefined
  readonly isEligible: () => boolean
  readonly hasLiveClient: () => boolean
  readonly ensureTopic: (
    sessionId: string,
  ) => Promise<{ readonly threadId: number | null } | undefined>
  readonly approvalWaitMs: number
  readonly maxTextChars: number
  readonly actionableRetryMs?: number
  readonly livenessPollMs?: number
  readonly sleep?: (ms: number) => Promise<void>
  readonly now?: () => number
  readonly newId?: (length: number) => string
  readonly logger?: BridgeLogger
}

const DECISION_TEXT: Readonly<Record<ApprovalOutcomeLike, string>> = {
  'allowed-once': '✅ Allowed once',
  rejected: '⛔ Rejected',
  cancelled: 'The approval request was cancelled.',
  unavailable: 'The approval expired without an answerer; it failed closed.',
}

/** Approval answerer and pending-message manager. */
export class ApprovalBroker {
  private readonly pending = new Map<string, ApprovalOffer>()
  private readonly settled = new Map<string, ApprovalOutcomeLike>()
  private readonly sleep: (ms: number) => Promise<void>
  private readonly generateId: (length: number) => string

  constructor(private readonly options: ApprovalBrokerOptions) {
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.generateId =
      options.newId ??
      ((length) => {
        const alphabet = '0123456789abcdef'
        let value = ''
        for (let index = 0; index < length; index += 1) {
          value += alphabet[Math.floor(Math.random() * alphabet.length)]
        }
        return value
      })
  }

  /** The recorded decision for a call, including a settled one. */
  decisionOf(callRef: string): ApprovalOutcomeLike | undefined {
    return this.pending.get(callRef)?.decision ?? this.settled.get(callRef)
  }

  /**
   * Waterfall listener: `next()` starts immediately and independently of the
   * Telegram offer; the first substantive answer settles the call.
   */
  async onRequest(
    request: ApprovalRequestLike,
    next: () => Promise<ApprovalOutcomeLike>,
  ): Promise<ApprovalOutcomeLike> {
    const downstream = next()
    if (!this.options.isEligible() || this.options.chatId() === undefined) return downstream
    const topic = await this.options.ensureTopic(request.agent.session.id)
    if (topic === undefined || topic.threadId === null) return downstream
    const callRef = this.generateId(8)
    let resolvePromise: ((outcome: ApprovalOutcomeLike) => void) | undefined
    let rejectPromise: ((error: unknown) => void) | undefined
    const offered = new Promise<ApprovalOutcomeLike>((resolve, reject) => {
      resolvePromise = resolve
      rejectPromise = reject
    })
    const offer: ApprovalOffer = {
      callRef,
      copyId: this.generateId(6),
      messageId: null,
      sessionId: request.agent.session.id,
      threadId: topic.threadId,
      toolName: request.toolName,
      reason: request.reason ?? request.displayReason?.en,
      state: 'open',
      delivery: 'offered',
      createdAt: this.options.now?.() ?? Date.now(),
      resolve: (outcome) => resolvePromise?.(outcome),
      reject: (error) => rejectPromise?.(error),
    }
    this.pending.set(callRef, offer)
    let downstreamSettled:
      | { readonly kind: 'value'; readonly outcome: ApprovalOutcomeLike }
      | { readonly kind: 'error'; readonly error: unknown }
      | undefined
    const downstreamTracked = downstream.then(
      (outcome) => {
        downstreamSettled = { kind: 'value', outcome }
        return outcome
      },
      (error: unknown) => {
        downstreamSettled = { kind: 'error', error }
        throw error
      },
    )
    // Avoid an unhandled rejection while the Telegram offer is still open.
    void downstreamTracked.catch(() => undefined)
    // The bounded wait starts at admission, not after the first successful send.
    const timer = setTimeout(() => {
      if (offer.state !== 'open') return
      if (this.options.hasLiveClient()) {
        // A live GUI may still answer; Telegram stops answering this copy.
        offer.state = 'expired'
        void this.editNotice(offer, OUTCOME.approvalExpired)
        return
      }
      this.finish(offer, 'unavailable')
    }, this.options.approvalWaitMs)
    const cleanup = (): void => {
      clearTimeout(timer)
    }
    const delivered = await this.deliver(offer)
    if (offer.state === 'settled') {
      // A cancel/expiry already settled the call while the copy was sending.
      cleanup()
      return await this.settleWithoutMessage(downstreamTracked, downstreamSettled, 'unavailable')
    }
    if (!delivered) {
      cleanup()
      offer.delivery = 'failed'
      offer.state = 'expired'
      this.pending.delete(callRef)
      return await this.settleWithoutMessage(downstreamTracked, downstreamSettled, 'unavailable')
    }
    const gui = downstream.then(
      (outcome) => ({ kind: 'value' as const, outcome }),
      (error: unknown) => ({ kind: 'error' as const, error }),
    )
    if (request.signal !== undefined) {
      request.signal.addEventListener('abort', () => this.finish(offer, 'cancelled'), {
        once: true,
      })
    }
    try {
      const first = await Promise.race([
        offered.then((outcome) => ({ kind: 'outcome' as const, outcome })),
        gui,
      ])
      if (first.kind === 'outcome') {
        this.settled.set(callRef, first.outcome)
        return first.outcome
      }
      if (first.kind === 'error') {
        // A downstream provider failure never closes the Telegram offer; the
        // owner can still Allow or Reject until cancellation or expiry.
        if (request.signal?.aborted) {
          this.finish(offer, 'cancelled')
          return Promise.reject(first.error)
        }
        if (!this.options.hasLiveClient() && offer.state === 'open') {
          this.finish(offer, 'unavailable')
        }
        return await offered
      }
      // The Web GUI decided first: record it, strip the keyboard, keep the outcome.
      this.pending.delete(callRef)
      cleanup()
      offer.state = 'settled'
      offer.decision = first.outcome
      this.settled.set(callRef, first.outcome)
      await this.editNotice(offer, DECISION_TEXT[first.outcome])
      return first.outcome
    } finally {
      cleanup()
    }
  }

  /** Handle an Allow or Reject press; only the current copy can decide once. */
  async handleCallback(
    callbackQueryId: string,
    callRef: string,
    copyId: string,
    decision: 'allow' | 'reject',
  ): Promise<void> {
    await this.options.client.answerCallbackQuery(callbackQueryId).catch(() => false)
    const offer = this.pending.get(callRef)
    if (offer === undefined) {
      const known = this.settled.has(callRef)
      const chatId = this.options.chatId()
      if (chatId !== undefined) {
        await this.options.outbox
          .send(undefined, known ? OUTCOME.approvalDecided : OUTCOME.approvalExpired, {
            maxChars: this.options.maxTextChars,
          })
          .catch(() => undefined)
      }
      return
    }
    if (offer.copyId !== copyId) {
      await this.options.outbox
        .send(offer.threadId, OUTCOME.approvalDecided, { maxChars: this.options.maxTextChars })
        .catch(() => undefined)
      return
    }
    if (offer.state !== 'open') {
      await this.options.outbox
        .send(offer.threadId, OUTCOME.approvalExpired, { maxChars: this.options.maxTextChars })
        .catch(() => undefined)
      return
    }
    this.finish(offer, decision === 'allow' ? 'allowed-once' : 'rejected')
  }

  private finish(offer: ApprovalOffer, outcome: ApprovalOutcomeLike): void {
    if (offer.state === 'settled') return
    offer.state = outcome === 'cancelled' ? 'expired' : 'settled'
    offer.decision = outcome
    this.pending.delete(offer.callRef)
    this.settled.set(offer.callRef, outcome)
    void this.editNotice(offer, DECISION_TEXT[outcome])
    offer.resolve(outcome)
  }

  private async settleWithoutMessage(
    downstream: Promise<ApprovalOutcomeLike>,
    settled:
      | { readonly kind: 'value'; readonly outcome: ApprovalOutcomeLike }
      | { readonly kind: 'error'; readonly error: unknown }
      | undefined,
    failClosed: ApprovalOutcomeLike,
  ): Promise<ApprovalOutcomeLike> {
    // No message reached Telegram. An already-decided GUI wins; otherwise the
    // request fails closed when no GUI client is live, and losing the last
    // client during the wait settles it the same way.
    if (settled?.kind === 'value') return settled.outcome
    if (settled?.kind === 'error') return Promise.reject(settled.error)
    if (!this.options.hasLiveClient()) return failClosed
    const gui = downstream.then(
      (outcome) => ({ kind: 'value' as const, outcome }),
      (error: unknown) => ({ kind: 'error' as const, error }),
    )
    let interval: ReturnType<typeof setInterval> | undefined
    const disconnected = new Promise<{ kind: 'closed' }>((resolve) => {
      interval = setInterval(() => {
        if (this.options.hasLiveClient()) return
        resolve({ kind: 'closed' })
      }, this.options.livenessPollMs ?? 1000)
    })
    try {
      const first = await Promise.race([gui, disconnected])
      if (first.kind === 'closed') return failClosed
      if (first.kind === 'error') return Promise.reject(first.error)
      return first.outcome
    } finally {
      if (interval !== undefined) clearInterval(interval)
    }
  }

  private async deliver(offer: ApprovalOffer): Promise<boolean> {
    const chatId = this.options.chatId()
    if (chatId === undefined) return false
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (offer.state !== 'open') return true
      const marker = actionMarker(offer.callRef, offer.copyId)
      const text = fitActionableText(renderApprovalText(offer), marker, this.options.maxTextChars)
      try {
        const message = await this.options.outbox.sendMessage(offer.threadId, text, {
          replyMarkup: approvalKeyboard(offer),
          maxChars: this.options.maxTextChars,
        })
        offer.messageId = message.message_id
        if (offer.state !== 'open') {
          // A copy that lands after expiry/cancellation is disabled immediately.
          await this.editNotice(offer, OUTCOME.approvalExpired)
        }
        return true
      } catch (error) {
        if (
          error instanceof TelegramError &&
          (error.code === 'network' || error.code === 'server') &&
          attempt === 0
        ) {
          // A lost send response is retried on its own timer with a new copy id.
          await this.sleep(this.options.actionableRetryMs ?? 5000)
          if (offer.state !== 'open') return true
          offer.copyId = this.generateId(6)
          continue
        }
        this.options.logger?.warn(
          `approval delivery failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        )
        return false
      }
    }
    return false
  }

  private async editNotice(offer: ApprovalOffer, notice: string): Promise<void> {
    if (offer.messageId === null) return
    const marker = actionMarker(offer.callRef, offer.copyId)
    const base = renderApprovalText(offer)
    const body = base.endsWith(marker) ? base.slice(0, -marker.length) : base
    const edited = fitActionableText(
      `${body.trimEnd()}\n\n${notice}\n${marker}`,
      marker,
      this.options.maxTextChars,
    )
    try {
      await this.options.outbox.editMessage(offer.messageId, edited, {
        maxChars: this.options.maxTextChars,
        replyMarkup: null,
      })
    } catch {
      // The recorded decision is authoritative even when the edit is suppressed.
    }
  }
}

/** Render the approval text with its call marker. */
export function renderApprovalText(offer: {
  readonly toolName: string
  readonly reason?: string
  readonly callRef: string
  readonly copyId: string
}): string {
  const lines = ['🔐 Approval required', `Tool: ${offer.toolName}`]
  if (offer.reason !== undefined && offer.reason.trim() !== '') lines.push(offer.reason.trim())
  lines.push('', actionMarker(offer.callRef, offer.copyId))
  return lines.join('\n')
}

function approvalKeyboard(offer: ApprovalOffer): InlineKeyboard {
  return [
    [
      { text: 'Allow', callback_data: `a:${offer.callRef}:${offer.copyId}:allow` },
      { text: 'Reject', callback_data: `a:${offer.callRef}:${offer.copyId}:reject` },
    ],
  ]
}
