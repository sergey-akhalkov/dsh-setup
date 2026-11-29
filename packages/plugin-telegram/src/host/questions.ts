/**
 * Actionable questions: the `prepend` answerer that races the GUI, ordinary and
 * multi-select button forms, the numbered batch reply, durable pending metadata,
 * late answers after a restart, and a copy identity that makes late or
 * superseded replies inert.
 */

import type { Outbox } from './outbox.js'
import { OUTCOME } from './outcome.js'
import { actionMarker, parseNumberedReply } from './router.js'
import type { QuestionRecord, QuestionRecordItem, StateStore } from './state.js'
import type {
  AskUserQuestionAnswerLike,
  AskUserQuestionRequestLike,
  BridgeLogger,
  QuestionLike,
} from './surfaces.js'
import type { InlineKeyboard, InlineKeyboardButton } from './telegram-client.js'
import { TelegramError } from './telegram-client.js'

/** The client subset the question broker needs. */
export interface QuestionClient {
  sendMessage(
    chatId: number,
    text: string,
    options?: { threadId?: number; replyMarkup?: InlineKeyboard | null },
  ): Promise<{ message_id: number }>
  editMessageText(
    chatId: number,
    messageId: number,
    text: string,
    options?: { replyMarkup?: InlineKeyboard | null },
  ): Promise<boolean>
  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean>
}

/** Question broker seams. */
export interface QuestionBrokerOptions {
  readonly state: StateStore
  readonly client: QuestionClient
  readonly outbox: Outbox
  readonly chatId: () => number | undefined
  readonly isEligible: () => boolean
  readonly hasLiveClient: () => boolean
  readonly ensureTopic: (
    sessionId: string,
  ) => Promise<{ readonly threadId: number | null } | undefined>
  readonly answerLate: (
    sessionId: string,
    callId: string,
    answer: AskUserQuestionAnswerLike,
  ) => Promise<'answered' | 'closed' | 'error'>
  readonly questionTtlMs: number
  readonly maxTextChars: number
  readonly actionableRetryMs?: number
  readonly sleep?: (ms: number) => Promise<void>
  readonly now?: () => number
  readonly newId?: (length: number) => string
  readonly logger?: BridgeLogger
}

/** One rendered actionable part. */
export interface QuestionPart {
  readonly text: string
  readonly keyboard?: InlineKeyboard
}

/** A question call being offered to Telegram right now. */
interface PendingOffer {
  readonly record: QuestionRecord
  resolve(answer: AskUserQuestionAnswerLike): void
  reject(error: unknown): void
  timer?: ReturnType<typeof setTimeout>
}

const MAX_FORM_CHARS = 3600
const MAX_FORM_OPTIONS = 30

/** Serialize one model question for persistence and rendering. */
export function serializeQuestion(question: QuestionLike): QuestionRecordItem {
  const intent = question.intent
  const detail =
    question.detail ?? (intent?.kind === 'approval' ? intent.display?.detail?.en : undefined)
  return {
    id: question.id,
    question: question.question,
    ...(detail === undefined ? {} : { detail }),
    ...(question.header === undefined ? {} : { header: question.header }),
    options: (question.options ?? []).map((option) => ({
      label: option.label,
      ...(option.description === undefined ? {} : { description: option.description }),
    })),
    multiSelect: question.multiSelect === true,
    ...(intent === undefined ? {} : { intentKind: intent.kind }),
  }
}

function formCharCount(record: QuestionRecord): number {
  return record.questions.reduce(
    (total, question) =>
      total +
      question.question.length +
      (question.detail?.length ?? 0) +
      question.options.reduce((sum, option) => sum + option.label.length, 0),
    0,
  )
}

function optionCount(record: QuestionRecord): number {
  return record.questions.reduce((total, question) => total + question.options.length, 0)
}

/** Whether the form must use the numbered reply instead of inline buttons. */
export function formNeedsSplit(record: QuestionRecord): boolean {
  return formCharCount(record) > MAX_FORM_CHARS || optionCount(record) > MAX_FORM_OPTIONS
}

function markerLine(record: QuestionRecord): string {
  return actionMarker(record.callRef, record.copyId)
}

/** Render the actionable form: buttons normally, stable numbered parts when oversized. */
export function renderQuestionParts(record: QuestionRecord): QuestionPart[] {
  if (formNeedsSplit(record)) return renderNumberedParts(record)
  return [renderButtonForm(record)]
}

function renderButtonForm(record: QuestionRecord): QuestionPart {
  const single = record.questions.length === 1
  const lines: string[] = []
  const keyboard: InlineKeyboard[number][] = []
  record.questions.forEach((question, questionIndex) => {
    const prefix = single ? '' : `${String(questionIndex + 1)}. `
    lines.push(`${prefix}${question.question}`)
    if (question.detail !== undefined) lines.push(question.detail)
    if (question.intentKind === 'approval') {
      lines.push(
        'This is an approval request. Review the scope detail above; free text is refused.',
      )
    }
    const row: InlineKeyboardButton[] = []
    question.options.forEach((option, optionIndex) => {
      lines.push(
        `${single ? String(optionIndex + 1) : `${String(questionIndex + 1)}.${String(optionIndex + 1)}`}. ${option.label}`,
      )
      const selected = record.selections[questionIndex]?.includes(option.label) === true
      row.push({
        text: `${selected ? '✅ ' : ''}${option.label}`.slice(0, 60),
        callback_data: `q:${record.callRef}:${record.copyId}:${String(questionIndex)}:${String(optionIndex)}`,
      })
    })
    if (row.length > 0) keyboard.push(row)
  })
  if (!single || record.questions[0]?.multiSelect === true) {
    keyboard.push([
      {
        text: 'Готово',
        callback_data: `d:${record.callRef}:${record.copyId}`,
      },
    ])
  }
  const intro = record.questions.length > 1 ? '❓ Questions\n\n' : '❓ '
  return { text: `${intro}${lines.join('\n')}\n\n${markerLine(record)}`, keyboard }
}

function renderNumberedParts(record: QuestionRecord): QuestionPart[] {
  const parts: QuestionPart[] = []
  let current: string[] = []
  const flush = (): void => {
    if (current.length === 0) return
    parts.push({ text: current.join('\n') })
    current = []
  }
  const push = (line: string): void => {
    if ([...current.join('\n'), line].join('\n').length > MAX_FORM_CHARS - 120) flush()
    current.push(line)
  }
  push('❓ Questions — reply with one numbered line per question')
  record.questions.forEach((question, questionIndex) => {
    push(`${String(questionIndex + 1)}. ${question.question}`)
    if (question.detail !== undefined) push(question.detail)
    question.options.forEach((option, optionIndex) => {
      push(`   ${String(questionIndex + 1)}.${String(optionIndex + 1)} ${option.label}`)
    })
    push(`Reply: ${String(questionIndex + 1)}. <option label or custom answer>`)
  })
  push('Reply with the numbered form only.')
  flush()
  const marker = markerLine(record)
  return parts.map((part, index) => ({
    text: `${
      parts.length > 1 ? `Part ${String(index + 1)}/${String(parts.length)}\n\n` : ''
    }${part.text}\n${marker}`,
  }))
}
/** Question answerer and pending-message manager. */
export class QuestionBroker {
  private readonly pending = new Map<string, PendingOffer>()
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private readonly generateId: (length: number) => string

  constructor(private readonly options: QuestionBrokerOptions) {
    this.now = options.now ?? Date.now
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

  /**
   * Waterfall listener: start the downstream answerer independently, offer the
   * call in the session topic, and settle with whichever substantive answer
   * arrives first.
   */
  onRequest(
    request: AskUserQuestionRequestLike,
    next: () => Promise<AskUserQuestionAnswerLike>,
  ): Promise<AskUserQuestionAnswerLike> {
    const downstream = next()
    if (!this.options.isEligible() || request.agent === undefined) return downstream
    return this.offer(request, downstream)
  }

  /** Mark persisted open questions expired once their TTL has passed at startup. */
  reconcileExpiry(): void {
    const now = this.now()
    for (const record of Object.values(this.options.state.state.questions)) {
      if (record.state !== 'open') continue
      if (now - record.createdAt <= this.options.questionTtlMs) continue
      this.expire(record.callRef)
    }
  }

  /** Handle one option press; only the current copy answers. */
  async handleCallback(
    callbackQueryId: string,
    callRef: string,
    copyId: string,
    questionIndex: number,
    optionIndex: number,
  ): Promise<void> {
    await this.options.client.answerCallbackQuery(callbackQueryId).catch(() => false)
    const record = this.options.state.state.questions[callRef]
    if (record === undefined) {
      await this.noticeById(callRef, OUTCOME.questionClosed)
      return
    }
    if (record.copyId !== copyId) {
      await this.notice(record.threadId, OUTCOME.questionSuperseded)
      return
    }
    if (record.state !== 'open') {
      await this.notice(record.threadId, OUTCOME.questionClosed)
      return
    }
    const question = record.questions[questionIndex]
    const option = question?.options[optionIndex]
    if (question === undefined || option === undefined) {
      await this.notice(record.threadId, 'That option is not part of this question.')
      return
    }
    const single = record.questions.length === 1
    if (question.intentKind === 'approval') {
      await this.resolve(record, selectedBatch(record.questions, questionIndex, option.label))
      return
    }
    if (single && question.multiSelect !== true) {
      await this.resolve(record, selectedBatch(record.questions, questionIndex, option.label))
      return
    }
    record.selections[questionIndex] =
      question.multiSelect === true
        ? toggle(record.selections[questionIndex] ?? [], option.label)
        : [option.label]
    record.updatedAt = this.now()
    this.options.state.save()
    await this.editForm(record)
  }

  /** Handle the Done press for a multi-select or multi-question batch. */
  async handleDone(callbackQueryId: string, callRef: string, copyId: string): Promise<void> {
    await this.options.client.answerCallbackQuery(callbackQueryId).catch(() => false)
    const record = this.options.state.state.questions[callRef]
    if (record === undefined) {
      await this.noticeById(callRef, OUTCOME.questionClosed)
      return
    }
    if (record.copyId !== copyId) {
      await this.notice(record.threadId, OUTCOME.questionSuperseded)
      return
    }
    if (record.state !== 'open') {
      await this.notice(record.threadId, OUTCOME.questionClosed)
      return
    }
    const missing = record.questions
      .map((_question, index) => ((record.selections[index]?.length ?? 0) === 0 ? index + 1 : 0))
      .filter((index) => index > 0)
    if (missing.length > 0) {
      await this.notice(
        record.threadId,
        `${OUTCOME.batchIncomplete} Missing question ${missing.join(', ')}.`,
      )
      return
    }
    await this.resolve(record, {
      answers: record.questions.map((question, index) => ({
        id: question.id,
        selected: record.selections[index] ?? [],
      })),
    })
  }

  /** Handle a text reply to an actionable message; never returns an ordinary prompt. */
  async handleReply(callRef: string, copyId: string, text: string): Promise<void> {
    const record = this.options.state.state.questions[callRef]
    if (record === undefined) {
      await this.noticeById(callRef, OUTCOME.questionClosed)
      return
    }
    if (record.copyId !== copyId) {
      await this.notice(record.threadId, OUTCOME.questionSuperseded)
      return
    }
    if (record.state !== 'open') {
      await this.notice(record.threadId, OUTCOME.questionClosed)
      return
    }
    if (record.questions.some((question) => question.intentKind === 'approval')) {
      await this.notice(record.threadId, OUTCOME.refusalNeedsDetail)
      return
    }
    if (record.questions.length === 1 && !formNeedsSplit(record)) {
      const question = record.questions[0]
      if (question === undefined) return
      await this.resolve(record, {
        answers: [{ id: question.id, selected: [], custom: text.trim() }],
      })
      return
    }
    const numbered = parseNumberedReply(text, record.questions.length)
    if (numbered === undefined) {
      await this.notice(record.threadId, `${OUTCOME.numberedForm} ${OUTCOME.numberedFormMissing}`)
      return
    }
    const answers = numbered.map((entry) => {
      const question = record.questions[entry.index - 1]
      if (question === undefined) return { id: String(entry.index), selected: [] as string[] }
      const option = question.options.find(
        (item) => item.label.toLowerCase() === entry.value.toLowerCase(),
      )
      if (option !== undefined) {
        return { id: question.id, selected: [option.label] }
      }
      const customParts = entry.value
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== '')
      const matched = customParts.every((part) =>
        question.options.some((item) => item.label.toLowerCase() === part.toLowerCase()),
      )
      if (customParts.length > 1 && matched) {
        return {
          id: question.id,
          selected: question.options
            .filter((item) =>
              customParts.some((part) => part.toLowerCase() === item.label.toLowerCase()),
            )
            .map((item) => item.label),
        }
      }
      return { id: question.id, selected: [], custom: entry.value }
    })
    await this.resolve(record, { answers })
  }

  /** Edit the actionable message with a settlement notice and strip its keyboard. */
  private async settleMessage(record: QuestionRecord, text: string): Promise<void> {
    record.state = 'settled'
    record.updatedAt = this.now()
    this.options.state.save()
    const chatId = this.options.chatId()
    if (chatId === undefined || record.messageId === null) return
    try {
      const original = renderQuestionParts(record)[0]?.text
      await this.options.client.editMessageText(
        chatId,
        record.messageId,
        `${original ?? 'Question'}\n\n${text}`,
        { replyMarkup: null },
      )
    } catch {
      // The record is settled even when the edit cannot be delivered.
    }
  }

  private async editForm(record: QuestionRecord): Promise<void> {
    const chatId = this.options.chatId()
    if (chatId === undefined || record.messageId === null) return
    const part = renderQuestionParts(record)[0]
    if (part === undefined || part.keyboard === undefined) return
    try {
      await this.options.client.editMessageText(chatId, record.messageId, part.text, {
        replyMarkup: part.keyboard,
      })
    } catch {
      // The authoritative selections stay in state; a later press re-renders.
    }
  }

  private async resolve(record: QuestionRecord, answer: AskUserQuestionAnswerLike): Promise<void> {
    const pending = this.pending.get(record.callRef)
    if (pending !== undefined) {
      this.pending.delete(record.callRef)
      if (pending.timer !== undefined) clearTimeout(pending.timer)
      await this.settleMessage(record, `Answered: ${describeAnswer(answer)}`)
      pending.resolve(answer)
      return
    }
    const outcome = await this.options.answerLate(record.sessionId, record.callId, answer)
    if (outcome === 'answered') {
      await this.settleMessage(record, `Answered: ${describeAnswer(answer)}`)
      return
    }
    if (outcome === 'closed') {
      record.state = 'expired'
      record.updatedAt = this.now()
      this.options.state.save()
      await this.settleMessage(record, OUTCOME.questionClosed)
      await this.notice(record.threadId, OUTCOME.questionClosed)
      return
    }
    await this.notice(record.threadId, OUTCOME.promptDeferred)
  }

  private async offer(
    request: AskUserQuestionRequestLike,
    downstream: Promise<AskUserQuestionAnswerLike>,
  ): Promise<AskUserQuestionAnswerLike> {
    const agent = request.agent
    if (agent === undefined) return downstream
    const topic = await this.options.ensureTopic(agent.session.id)
    if (topic === undefined || topic.threadId === null) return downstream
    const callRef = this.generateId(8)
    const copyId = this.generateId(6)
    const record: QuestionRecord = {
      callRef,
      callId: this.callIdOf(request) ?? `telegram-question-${callRef}`,
      sessionId: agent.session.id,
      threadId: topic.threadId,
      copyId,
      messageId: null,
      questions: request.questions.map(serializeQuestion),
      selections: request.questions.map(() => []),
      state: 'open',
      createdAt: this.now(),
      updatedAt: this.now(),
    }
    this.options.state.save((state) => {
      state.questions[callRef] = record
    })
    const chatId = this.options.chatId()
    if (chatId === undefined) {
      this.options.state.save((state) => {
        delete state.questions[callRef]
      })
      return downstream
    }
    const delivered = await this.deliver(record)
    if (!delivered) {
      return downstream
    }
    const promise = new Promise<AskUserQuestionAnswerLike>((resolve, reject) => {
      const offer: PendingOffer = { record, resolve, reject }
      offer.timer = setTimeout(() => {
        this.expire(record.callRef)
      }, this.options.questionTtlMs)
      if (typeof offer.timer === 'object' && 'unref' in offer.timer) offer.timer.unref?.()
      this.pending.set(callRef, offer)
    })
    const gui = downstream.then(
      (value) => ({ kind: 'value' as const, value }),
      (error: unknown) => ({ kind: 'error' as const, error }),
    )
    if (request.signal !== undefined) {
      request.signal.addEventListener(
        'abort',
        () => {
          const pending = this.pending.get(callRef)
          if (pending === undefined) return
          this.pending.delete(callRef)
          if (pending.timer !== undefined) clearTimeout(pending.timer)
          void this.settleMessage(record, 'The question was cancelled.')
          pending.reject(request.signal?.reason)
        },
        { once: true },
      )
    }
    const first = await Promise.race([
      promise.then((value) => ({ kind: 'answer' as const, value })),
      gui,
    ])
    if (first.kind === 'answer') return first.value
    if (first.kind === 'error') {
      // A cancellation settles the call; other downstream failures leave Telegram
      // as the only remaining answerer.
      if (request.signal?.aborted) return Promise.reject(first.error)
      return await promise
    }
    // The Web GUI answered first: record it, strip the keyboard, and stay inert on press.
    const pendingOffer = this.pending.get(callRef)
    this.pending.delete(callRef)
    if (pendingOffer?.timer !== undefined) clearTimeout(pendingOffer.timer)
    await this.settleMessage(record, `Answered in the Web GUI: ${describeAnswer(first.value)}`)
    return first.value
  }

  private async deliver(record: QuestionRecord): Promise<boolean> {
    const chatId = this.options.chatId()
    if (chatId === undefined) return false
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const parts = renderQuestionParts(record)
      let messageId: number | null = null
      let failed: unknown
      for (const part of parts) {
        try {
          const message = await this.options.outbox.sendMessage(record.threadId, part.text, {
            ...(part.keyboard === undefined ? {} : { replyMarkup: part.keyboard }),
            maxChars: this.options.maxTextChars,
          })
          if (messageId === null) messageId = message.message_id
        } catch (error) {
          failed = error
          break
        }
      }
      if (failed === undefined) {
        record.messageId = messageId
        record.updatedAt = this.now()
        this.options.state.save()
        return true
      }
      if (
        failed instanceof TelegramError &&
        (failed.code === 'network' || failed.code === 'server') &&
        attempt === 0
      ) {
        // A lost send response gets its own timer; a new copy supersedes the old one.
        await this.sleep(this.options.actionableRetryMs ?? 5000)
        record.copyId = this.generateId(6)
        record.updatedAt = this.now()
        this.options.state.save()
        continue
      }
      this.options.logger?.warn(
        `question delivery failed: ${failed instanceof Error ? failed.message : 'unknown error'}`,
      )
      return false
    }
    return false
  }

  private expire(callRef: string): void {
    const record = this.options.state.state.questions[callRef]
    if (record === undefined || record.state !== 'open') return
    record.state = 'expired'
    record.updatedAt = this.now()
    this.options.state.save()
    const pending = this.pending.get(callRef)
    if (pending !== undefined) {
      if (pending.timer !== undefined) clearTimeout(pending.timer)
      this.pending.delete(callRef)
    }
    const chatId = this.options.chatId()
    if (chatId !== undefined && record.messageId !== null) {
      void this.options.client
        .editMessageText(
          chatId,
          record.messageId,
          `${renderQuestionParts(record)[0]?.text ?? 'Question'}\n\n${OUTCOME.questionExpired}`,
          { replyMarkup: null },
        )
        .catch(() => false)
    }
  }

  private async notice(threadId: number, text: string): Promise<void> {
    await this.options.outbox.send(threadId, text, { maxChars: this.options.maxTextChars })
  }

  private async noticeById(callRef: string, text: string): Promise<void> {
    const record = this.options.state.state.questions[callRef]
    if (record === undefined) {
      const chatId = this.options.chatId()
      if (chatId !== undefined)
        await this.options.outbox.send(undefined, text, { maxChars: this.options.maxTextChars })
      return
    }
    await this.notice(record.threadId, text)
  }

  private callIdOf(request: AskUserQuestionRequestLike): string | undefined {
    const wait = request.wait
    if (typeof wait !== 'object' || wait === null || !('callId' in wait)) return undefined
    const callId = (wait as { callId?: unknown }).callId
    return typeof callId === 'string' ? callId : undefined
  }
}

function selectedBatch(
  questions: readonly QuestionRecordItem[],
  index: number,
  label: string,
): AskUserQuestionAnswerLike {
  return {
    answers: questions.map((question, questionIndex) => ({
      id: question.id,
      selected: questionIndex === index ? [label] : [],
    })),
  }
}

function toggle(labels: readonly string[], label: string): string[] {
  return labels.includes(label) ? labels.filter((item) => item !== label) : [...labels, label]
}

function describeAnswer(answer: AskUserQuestionAnswerLike): string {
  const parts = answer.answers.map((item) => {
    const selected = item.selected.join(', ')
    if (selected !== '') return selected
    return item.custom ?? '(no selection)'
  })
  return parts.join('; ')
}
