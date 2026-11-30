/**
 * Actionable approvals: Allow and Reject over inline buttons, the bounded
 * fail-closed wait, first-substantive-answer settlement, GUI-win reconciliation,
 * inert late clicks, unknown-send retry on its own timer, and outage liveness.
 */

import { TELEGRAM_TEXT_LIMIT } from './format.js'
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

/** The bridge unloaded while a live GUI answerer still owns the call. */
const APPROVAL_STOPPED = new Error('approval bridge stopped')

/** One approval offer. */
interface ApprovalOffer {
  readonly callRef: string
  copyId: string
  messageId: number | null
  /** The part that actually carried the Allow/Reject keyboard. */
  keyboardMessageId: number | null
  readonly sessionId: string
  threadId: number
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
  /** The live active unarchived thread; absent means no Telegram copy may land. */
  readonly activeThread?: (sessionId: string) => number | undefined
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
    let downstream: Promise<ApprovalOutcomeLike>
    try {
      downstream = next()
    } catch (error) {
      // A synchronous downstream throw is still an observed rejection; the
      // Telegram offer must be started instead of failing this listener.
      downstream = Promise.reject(error)
    }
    void downstream.catch(() => undefined)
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
    let admitted: string | undefined
    let expired = false
    let aborted = false
    // One claim per call: the first substantive GUI or Telegram decision wins,
    // and it releases the caller before any Telegram I/O settles.
    let claimed: ApprovalOutcomeLike | undefined
    let releaseClaim: (() => void) | undefined
    const deadline = (this.options.now?.() ?? Date.now()) + this.options.approvalWaitMs
    const claimWait = new Promise<void>((resolve) => {
      releaseClaim = resolve
    })
    const claim = (outcome: ApprovalOutcomeLike): boolean => {
      if (claimed !== undefined) return false
      // A delayed event loop must not grant a substantive decision after the
      // admission deadline; GUI and Telegram share this handler.
      if (
        outcome !== 'unavailable' &&
        outcome !== 'cancelled' &&
        (this.options.now?.() ?? Date.now()) >= deadline
      ) {
        outcome = 'unavailable'
      }
      claimed = outcome
      if (outcome !== 'unavailable') expired = false
      // Every admitted call records its terminal decision, even after the
      // Telegram copy was retired or expired.
      if (admitted !== undefined) this.settled.set(admitted, outcome)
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
      admitted = callRef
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
          | { kind: 'stopped'; error: unknown }
        >[] = [
          offered.then(
            (outcome) => ({ kind: 'outcome' as const, outcome }),
            (error: unknown) => ({ kind: 'stopped' as const, error }),
          ),
        ]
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
        if (first.kind === 'stopped') {
          // The bridge retired its copy; a live GUI keeps the caller attached to
          // the downstream result with the deadline/liveness wait.
          if (first.error === APPROVAL_STOPPED) {
            return await this.settleWithoutMessage(
              downstream,
              downstreamSettled,
              'unavailable',
              claimWait,
              claim,
              () => claimed,
            )
          }
          throw first.error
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
    if (settled?.kind === 'value') {
      claim(settled.outcome)
      return claimedOutcome() ?? settled.outcome
    }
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
    let replacementRestarts = 0
    for (let attempt = 0; attempt < 2; ) {
      if (offer.state !== 'open') return true
      // The active unarchived mapping owns delivery; an archive cancels the rest.
      const active = this.options.activeThread?.(offer.sessionId)
      if (this.options.activeThread !== undefined) {
        if (active === undefined) return false
        if (active !== offer.threadId) {
          // The topic was replaced or moved: restart the complete form in the
          // active thread with a fresh copy before any button can exist.
          offer.threadId = active
          offer.copyId = this.generateId(6)
          offer.messageId = null
          offer.keyboardMessageId = null
          resumeIndex = 0
        }
      }
      const marker = actionMarker(offer.callRef, offer.copyId)
      const text = renderApprovalText(offer)
      // Every part carries the call marker, so a reply to any scope part stays
      // actionable; the keyboard is enabled only after the whole scope landed.
      const parts =
        [...text].length <= this.options.maxTextChars && text.length <= TELEGRAM_TEXT_LIMIT
          ? [text]
          : splitApprovalParts(text, marker, this.options.maxTextChars)
      const startIndex = Math.min(resumeIndex, parts.length - 1)
      let accepted = 0
      let lastSentId: number | null = null
      let replacement = false
      try {
        for (let index = startIndex; index < parts.length; index += 1) {
          if (offer.state !== 'open') break
          const message = await this.options.outbox.sendMessage(
            offer.threadId,
            parts[index] ?? '',
            {
              maxChars: this.options.maxTextChars,
              shouldRun: () => offer.state === 'open' && this.pending.get(offer.callRef) === offer,
              onRepairedThread: (threadId) => {
                offer.threadId = threadId
              },
            },
          )
          const redirected = message.message_thread_id
          if (typeof redirected === 'number' && redirected !== offer.threadId) {
            // The outbox followed a thread replacement. The redirected part has
            // no scope here: restart the complete form with a fresh copy before
            // any grant button exists.
            if (replacementRestarts >= 2) return false
            replacementRestarts += 1
            // The repaired thread must still be the active, unarchived mapping.
            const repaired = this.options.activeThread?.(offer.sessionId)
            if (this.options.activeThread !== undefined && repaired === undefined) return false
            offer.threadId = repaired ?? redirected
            offer.copyId = this.generateId(6)
            offer.messageId = null
            offer.keyboardMessageId = null
            resumeIndex = 0
            replacement = true
            break
          }
          accepted += 1
          offer.messageId = message.message_id
          if (index === parts.length - 1) lastSentId = message.message_id
        }
        if (replacement) continue
        if (offer.state !== 'open') {
          // A decision landed during delivery; show it on the part that exists.
          await this.reconcileLateCopy(offer)
          return true
        }
        // All scope parts reached the same thread: only now enable the buttons,
        // and only while that thread is still the active unarchived mapping.
        if (lastSentId !== null) {
          const current = this.options.activeThread?.(offer.sessionId)
          if (this.options.activeThread !== undefined) {
            if (current === undefined) return false
            if (current !== offer.threadId) return false
          }
          const enabled = await this.enableKeyboard(
            offer,
            lastSentId,
            parts[parts.length - 1] ?? '',
          )
          if (!enabled) return false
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
          attempt += 1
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

  /** Attach the grant buttons after the complete scope is visible in one thread. */
  private async enableKeyboard(
    offer: ApprovalOffer,
    messageId: number,
    text: string,
  ): Promise<boolean> {
    let unknownRetried = false
    for (;;) {
      // A delayed activation retry must never restore buttons after a decision.
      if (offer.state !== 'open') return true
      try {
        const edited = await this.options.outbox.editMessage(messageId, text, {
          maxChars: this.options.maxTextChars,
          replyMarkup: approvalKeyboard(offer),
          shouldRun: () => offer.state === 'open' && this.pending.get(offer.callRef) === offer,
        })
        if (edited === true) {
          offer.keyboardMessageId = messageId
          return true
        }
        // A dispatch-time cancellation is a settlement race, not a failure.
        if (offer.state !== 'open') return true
        this.options.logger?.warn('approval keyboard activation was cancelled')
        return false
      } catch (error) {
        if (error instanceof TelegramError && error.code === 'rate-limited') {
          await this.sleep(error.retryAfterMs ?? 1000)
          continue
        }
        if (
          !unknownRetried &&
          error instanceof TelegramError &&
          (error.code === 'network' || error.code === 'server')
        ) {
          // An unknown activation outcome is retried once on the same call.
          unknownRetried = true
          await this.sleep(this.options.actionableRetryMs ?? 5000)
          continue
        }
        if (offer.state !== 'open') {
          await this.reconcileLateCopy(offer)
          return true
        }
        this.options.logger?.warn(
          `approval keyboard not enabled: ${error instanceof Error ? error.message : 'unknown error'}`,
        )
        return false
      }
    }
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
    for (;;) {
      try {
        await this.options.outbox.editMessage(target, edited, {
          maxChars: this.options.maxTextChars,
          replyMarkup: null,
        })
        return
      } catch (error) {
        // The recorded decision is authoritative; successive 429s keep it pending.
        if (error instanceof TelegramError && error.code === 'rate-limited') {
          await this.sleep(error.retryAfterMs ?? 1000)
          continue
        }
        return
      }
    }
  }

  /** Retire Telegram copies and hand a live GUI's call back before the store closes. */
  stop(): void {
    for (const offer of [...this.pending.values()]) {
      if (offer.claim?.('unavailable') === true) continue
      this.pending.delete(offer.callRef)
      // Retire the Telegram copy even while the GUI answerer keeps the call.
      void this.editNotice(offer, OUTCOME.approvalExpired).catch(() => undefined)
      if (this.options.hasLiveClient()) {
        this.settled.set(offer.callRef, 'unavailable')
        offer.state = 'expired'
        offer.decision = 'unavailable'
        offer.reject(APPROVAL_STOPPED)
        continue
      }
      this.settled.set(offer.callRef, 'unavailable')
      offer.state = 'expired'
      offer.decision = 'unavailable'
      offer.resolve('unavailable')
    }
  }
}

/** Split an oversize approval text so the final condition precedes its buttons. */
function splitApprovalParts(text: string, marker: string, maxChars: number): string[] {
  const body = text.endsWith(marker) ? text.slice(0, text.length - marker.length).trimEnd() : text
  const tail = `\n${marker}`
  // Every part reserves the complete marker under both the configured code-point
  // cap and Telegram's UTF-16 ceiling, so a trim can never drop the condition.
  const charBudget = Math.max(1, maxChars - [...tail].length)
  const unitBudget = Math.max(1, TELEGRAM_TEXT_LIMIT - tail.length)
  const chunks: string[] = []
  let current: string[] = []
  let chars = 0
  let units = 0
  for (const character of [...body]) {
    const width = character.length
    if (current.length > 0 && (chars + 1 > charBudget || units + width > unitBudget)) {
      chunks.push(current.join(''))
      current = []
      chars = 0
      units = 0
    }
    current.push(character)
    chars += 1
    units += width
  }
  if (current.length > 0) chunks.push(current.join(''))
  // Every scope part carries the marker so a reply to any of them stays
  // actionable instead of falling through to the session-prompt path.
  return chunks.map((part) => `${part}${tail}`)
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
