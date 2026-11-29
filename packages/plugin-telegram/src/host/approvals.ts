/**
 * Actionable approvals: Allow and Reject over inline buttons, the bounded
 * fail-closed wait, first-substantive-answer settlement, GUI-win reconciliation,
 * inert late clicks, unknown-send retry on its own timer, and outage liveness.
 */

import type { Outbox } from './outbox.js'
import { OUTCOME } from './outcome.js'
import { actionableBudgetFits, actionMarker, fitSettlementText } from './router.js'
import type { ApprovalOutcomeLike, ApprovalRequestLike, BridgeLogger } from './surfaces.js'
import type { InlineKeyboard } from './telegram-client.js'
import { TelegramError } from './telegram-client.js'
import { TopicCreationFailedError } from './topics.js'

/** The client subset the approval broker needs. */
export interface ApprovalClient {
  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean>
}

/** One approval offer. */
interface ApprovalOffer {
  readonly callRef: string
  copyId: string
  messageId: number | null
  /** The part that actually carried the Allow/Reject keyboard. */
  keyboardMessageId: number | null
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
  /** The first substantive decision claims the call for every observer. */
  claim?: (outcome: ApprovalOutcomeLike) => boolean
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
  private readonly sessionIds = new Map<string, string>()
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

  /** The session an approval call belonged to, for archive-safe dispatch. */
  sessionIdFor(callRef: string): string | undefined {
    return this.pending.get(callRef)?.sessionId ?? this.sessionIds.get(callRef)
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
    // Observe the GUI immediately; a substantive result can claim the call while
    // topic lookup or a held Telegram send is still pending.
    let downstreamSettled:
      | { readonly kind: 'value'; readonly outcome: ApprovalOutcomeLike }
      | { readonly kind: 'error'; readonly error: unknown }
      | undefined
    const gui = downstream.then(
      (outcome) => {
        const result = { kind: 'value' as const, outcome }
        downstreamSettled ??= result
        // A substantive GUI result claims immediately, even during topic lookup.
        if (outcome !== 'unavailable') claim(outcome)
        return result
      },
      (error: unknown) => {
        const result = { kind: 'error' as const, error }
        downstreamSettled ??= result
        return result
      },
    )
    let offer: ApprovalOffer | undefined
    let expired = false
    let aborted = false
    // One claim per call: the first substantive GUI or Telegram decision wins,
    // and it releases the caller before any Telegram I/O settles.
    let claimed: ApprovalOutcomeLike | undefined
    let releaseClaim: (() => void) | undefined
    const claimWait = new Promise<void>((resolve) => {
      releaseClaim = resolve
    })
    const claim = (outcome: ApprovalOutcomeLike): boolean => {
      if (claimed !== undefined) return false
      claimed = outcome
      if (outcome !== 'unavailable') expired = false
      if (offer !== undefined && offer.state === 'open') {
        offer.state = outcome === 'cancelled' ? 'expired' : 'settled'
        offer.decision = outcome
        this.pending.delete(offer.callRef)
        this.settled.set(offer.callRef, outcome)
        offer.resolve(outcome)
        void this.editNotice(offer, DECISION_TEXT[outcome]).catch(() => undefined)
      }
      releaseClaim?.()
      return true
    }
    // The bounded wait starts at admission, before topic lookup, delivery, and
    // the GUI wait; the same deadline settles the caller and recorded decision.
    const timer = setTimeout(() => {
      expired = true
      claim('unavailable')
    }, this.options.approvalWaitMs)
    const cleanup = (): void => clearTimeout(timer)
    const onAbort = (): void => {
      aborted = true
      // Cancellation claims even before an offer exists; a later GUI grant cannot
      // override it.
      claim('cancelled')
    }
    request.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      // Checked after the claim initialization so an already-resolved downstream
      // cannot observe an uninitialized claim.
      if (request.signal?.aborted) {
        claim('cancelled')
        return Promise.reject(request.signal.reason)
      }
      if (!this.options.isEligible() || this.options.chatId() === undefined) return downstream
      const topicLookup = this.options.ensureTopic(request.agent.session.id).then(
        (topic) => ({ kind: 'topic' as const, topic }),
        (error: unknown) => ({ kind: 'error' as const, error }),
      )
      const first = await Promise.race([
        topicLookup,
        claimWait.then(() => ({ kind: 'claimed' as const })),
      ])
      if (first.kind === 'claimed' && claimed !== undefined) return claimed
      if (aborted) return Promise.reject(request.signal?.reason)
      if (downstreamSettled?.kind === 'value' && downstreamSettled.outcome !== 'unavailable') {
        return downstreamSettled.outcome
      }
      if (expired) return 'unavailable'
      let topic: { readonly threadId: number | null } | undefined
      if (first.kind === 'topic') {
        topic = first.topic
      } else if (first.kind === 'error') {
        if (first.error instanceof TopicCreationFailedError) {
          return await this.settleWithoutMessage(
            downstream,
            downstreamSettled,
            'unavailable',
            claimWait,
            claim,
            () => claimed,
          )
        }
        return downstream
      }
      if (topic === undefined || topic.threadId === null) {
        // An excluded/archived destination keeps the GUI/provider result; only a
        // thrown creation failure below is an outage.
        return downstream
      }
      const callRef = this.generateId(8)
      const copyId = this.generateId(6)
      if (!actionableBudgetFits(actionMarker(callRef, copyId), this.options.maxTextChars)) {
        // No usable Telegram copy: still bound by the admission deadline.
        return await this.settleWithoutMessage(
          downstream,
          downstreamSettled,
          'unavailable',
          claimWait,
          claim,
          () => claimed,
        )
      }
      let resolvePromise: ((outcome: ApprovalOutcomeLike) => void) | undefined
      let rejectPromise: ((error: unknown) => void) | undefined
      const offered = new Promise<ApprovalOutcomeLike>((resolve, reject) => {
        resolvePromise = resolve
        rejectPromise = reject
      })
      offer = {
        callRef,
        copyId,
        messageId: null,
        keyboardMessageId: null,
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
      offer.claim = claim
      this.pending.set(callRef, offer)
      this.sessionIds.set(callRef, offer.sessionId)
      if (claimed !== undefined) {
        this.pending.delete(callRef)
        return claimed
      }
      if (expired) {
        this.pending.delete(callRef)
        return 'unavailable'
      }
      const delivery = this.deliver(offer)
      void delivery.catch(() => undefined)
      let deliveryDone = false
      for (;;) {
        if (claimed !== undefined) return claimed
        if (offer.state === 'settled' && offer.decision !== undefined) {
          this.settled.set(callRef, offer.decision)
          return offer.decision
        }
        // The GUI may have decided during topic lookup, before delivery started.
        if (downstreamSettled?.kind === 'value' && downstreamSettled.outcome !== 'unavailable') {
          this.pending.delete(callRef)
          offer.state = 'settled'
          offer.decision = downstreamSettled.outcome
          this.settled.set(callRef, downstreamSettled.outcome)
          await this.editNotice(offer, DECISION_TEXT[downstreamSettled.outcome])
          return downstreamSettled.outcome
        }
        const racers: Promise<
          | { kind: 'outcome'; outcome: ApprovalOutcomeLike }
          | {
              kind: 'gui'
              result:
                | { kind: 'value'; outcome: ApprovalOutcomeLike }
                | { kind: 'error'; error: unknown }
            }
          | { kind: 'delivery'; delivered: boolean }
        >[] = [offered.then((outcome) => ({ kind: 'outcome' as const, outcome }))]
        if (downstreamSettled === undefined) {
          racers.push(gui.then((result) => ({ kind: 'gui' as const, result })))
        }
        if (!deliveryDone) {
          racers.push(delivery.then((delivered) => ({ kind: 'delivery' as const, delivered })))
        }
        const first = await Promise.race(racers)
        if (first.kind === 'outcome') {
          this.settled.set(callRef, first.outcome)
          return first.outcome
        }
        if (first.kind === 'gui') {
          if (first.result.kind === 'error') continue
          // A fulfilled `unavailable` is not an answer: Telegram stays open.
          if (first.result.outcome === 'unavailable') continue
          if (offer.state === 'settled' && offer.decision !== undefined) {
            return offer.decision
          }
          this.pending.delete(callRef)
          offer.state = 'settled'
          offer.decision = first.result.outcome
          this.settled.set(callRef, first.result.outcome)
          await this.editNotice(offer, DECISION_TEXT[first.result.outcome])
          return first.result.outcome
        }
        deliveryDone = true
        if (first.delivered) continue
        // A press on the current retry copy may already have claimed the call.
        if (claimed !== undefined) return claimed
        offer.delivery = 'failed'
        offer.state = 'expired'
        this.pending.delete(callRef)
        return await this.settleWithoutMessage(
          downstream,
          downstreamSettled,
          'unavailable',
          claimWait,
          claim,
          () => claimed,
        )
      }
    } finally {
      cleanup()
      request.signal?.removeEventListener('abort', onAbort)
    }
  }

  /** Handle an Allow or Reject press; only the current copy can decide once. */
  async handleCallback(
    callbackQueryId: string,
    callRef: string,
    copyId: string,
    decision: 'allow' | 'reject',
    sourceMessageId?: number,
  ): Promise<void> {
    const acknowledge = (): Promise<void> =>
      this.options.client
        .answerCallbackQuery(callbackQueryId)
        .then(() => undefined)
        .catch(() => undefined)
    const offer = this.pending.get(callRef)
    if (offer === undefined) {
      await acknowledge()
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
      await acknowledge()
      await this.options.outbox
        .send(offer.threadId, OUTCOME.approvalDecided, { maxChars: this.options.maxTextChars })
        .catch(() => undefined)
      return
    }
    if (offer.state !== 'open') {
      await acknowledge()
      await this.options.outbox
        .send(offer.threadId, OUTCOME.approvalExpired, { maxChars: this.options.maxTextChars })
        .catch(() => undefined)
      return
    }
    // A press can quote the delivered copy even when its send response was lost.
    if (offer.keyboardMessageId === null && sourceMessageId !== undefined) {
      // The keyboard send response was lost; the verified press identifies it.
      offer.keyboardMessageId = sourceMessageId
      if (offer.messageId === null) offer.messageId = sourceMessageId
    }
    // Claim the decision before the acknowledgement can be held open.
    this.finish(offer, decision === 'allow' ? 'allowed-once' : 'rejected')
    await acknowledge()
  }

  private finish(offer: ApprovalOffer, outcome: ApprovalOutcomeLike): void {
    if (offer.claim !== undefined) {
      offer.claim(outcome)
      return
    }
    if (offer.state === 'settled') return
    offer.state = outcome === 'cancelled' ? 'expired' : 'settled'
    offer.decision = outcome
    this.pending.delete(offer.callRef)
    this.settled.set(offer.callRef, outcome)
    void this.editNotice(offer, DECISION_TEXT[outcome])
    offer.resolve(outcome)
  }

  private async settleWithoutMessage(
    _downstream: Promise<ApprovalOutcomeLike>,
    settled:
      | { readonly kind: 'value'; readonly outcome: ApprovalOutcomeLike }
      | { readonly kind: 'error'; readonly error: unknown }
      | undefined,
    failClosed: ApprovalOutcomeLike,
    claimWait: Promise<void>,
    claim: (outcome: ApprovalOutcomeLike) => boolean,
    claimedOutcome: () => ApprovalOutcomeLike | undefined,
  ): Promise<ApprovalOutcomeLike> {
    // No message reached Telegram. An already-decided GUI wins; otherwise the
    // request fails closed when no GUI client is live, and losing the last
    // client or reaching the admission deadline settles it the same way.
    if (settled?.kind === 'value') return settled.outcome
    if (settled?.kind === 'error') return Promise.reject(settled.error)
    if (!this.options.hasLiveClient()) {
      claim(failClosed)
      return failClosed
    }
    let interval: ReturnType<typeof setInterval> | undefined
    const disconnected = new Promise<'closed'>((resolve) => {
      interval = setInterval(() => {
        if (this.options.hasLiveClient()) return
        resolve('closed')
      }, this.options.livenessPollMs ?? 1000)
    })
    try {
      const downstreamResult = _downstream.then(
        (outcome) => {
          claim(outcome)
          return 'claimed' as const
        },
        () => {
          claim(failClosed)
          return 'claimed' as const
        },
      )
      const first = await Promise.race([
        claimWait.then(() => 'claimed' as const),
        disconnected,
        downstreamResult,
      ])
      if (first === 'closed') {
        claim(failClosed)
        return failClosed
      }
      return claimedOutcome() ?? failClosed
    } finally {
      if (interval !== undefined) clearInterval(interval)
    }
  }

  private async deliver(offer: ApprovalOffer): Promise<boolean> {
    const chatId = this.options.chatId()
    if (chatId === undefined) return false
    // On a lost keyboard response after accepted scope parts, resume from the
    // failed part with a fresh copy; the caller observes only one call id.
    let resumeIndex = 0
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (offer.state !== 'open') return true
      const marker = actionMarker(offer.callRef, offer.copyId)
      const text = renderApprovalText(offer)
      // Every part carries the call marker, so a reply to any scope part stays
      // actionable; only the final part carries the grant keyboard.
      const parts =
        [...text].length <= this.options.maxTextChars
          ? [text]
          : splitApprovalParts(text, marker, this.options.maxTextChars)
      const startIndex = Math.min(resumeIndex, parts.length - 1)
      let accepted = 0
      try {
        for (let index = startIndex; index < parts.length; index += 1) {
          if (offer.state !== 'open') return true
          const last = index === parts.length - 1
          const message = await this.options.outbox.sendMessage(
            offer.threadId,
            parts[index] ?? '',
            {
              ...(last ? { replyMarkup: approvalKeyboard(offer) } : {}),
              maxChars: this.options.maxTextChars,
            },
          )
          accepted += 1
          offer.messageId = message.message_id
          if (last) offer.keyboardMessageId = message.message_id
        }
        await this.reconcileLateCopy(offer)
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
          resumeIndex = startIndex + accepted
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

  /** A copy that lands after a decision/expiry shows the recorded outcome. */
  private async reconcileLateCopy(offer: ApprovalOffer): Promise<void> {
    if (offer.state === 'settled' && offer.decision !== undefined) {
      await this.editNotice(offer, DECISION_TEXT[offer.decision])
    } else if (offer.state === 'expired') {
      await this.editNotice(offer, OUTCOME.approvalExpired)
    }
  }

  private async editNotice(offer: ApprovalOffer, notice: string): Promise<void> {
    const target = offer.keyboardMessageId ?? offer.messageId
    if (target === null) return
    const marker = actionMarker(offer.callRef, offer.copyId)
    const edited = fitSettlementText(
      renderApprovalText(offer),
      notice,
      marker,
      this.options.maxTextChars,
    )
    if (edited === undefined) return
    try {
      await this.options.outbox.editMessage(target, edited, {
        maxChars: this.options.maxTextChars,
        replyMarkup: null,
      })
    } catch {
      // The recorded decision is authoritative even when the edit is suppressed.
    }
  }
}

/** Split an oversize approval text so the final condition precedes its buttons. */
function splitApprovalParts(text: string, marker: string, maxChars: number): string[] {
  const body = text.endsWith(marker) ? text.slice(0, text.length - marker.length).trimEnd() : text
  const tail = `\n${marker}`
  // Leave the final part room for the marker; every part stays within the cap.
  const chunkSize = Math.max(16, maxChars - [...tail].length - 1)
  const characters = [...body]
  const parts: string[] = []
  for (let offset = 0; offset < characters.length; offset += chunkSize) {
    parts.push(characters.slice(offset, offset + chunkSize).join(''))
  }
  // Every scope part carries the marker so a reply to any of them stays
  // actionable instead of falling through to the session-prompt path.
  return parts.map((part) => `${part}${tail}`)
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
