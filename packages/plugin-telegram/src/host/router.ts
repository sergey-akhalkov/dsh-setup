/**
 * Inbound routing: authorize by owner and bound group, classify actionable
 * replies before commands and prompts, parse commands and numbered batch
 * replies, and render the General-topic session picker.
 */

import { TELEGRAM_TEXT_LIMIT } from './format.js'
import { TRIM_MARKER } from './outbox.js'
import { OUTCOME } from './outcome.js'
import type { TopicRecord } from './state.js'
import type { InlineKeyboard, TelegramCallbackQuery, TelegramMessage } from './telegram-client.js'

/** One actionable message marker: call identity plus the current copy identity. */
export interface ActionMarker {
  readonly callRef: string
  readonly copyId: string
}

const MARKER = /\[#([0-9a-f]{8})\.([0-9a-f]{6})\]/g

/** Build the marker appended to every actionable message. */
export function actionMarker(callRef: string, copyId: string): string {
  return `[#${callRef}.${copyId}]`
}

/** Read the last marker in a message, or undefined for ordinary text. */
export function parseActionMarker(text: string | undefined): ActionMarker | undefined {
  if (text === undefined) return undefined
  let found: ActionMarker | undefined
  for (const match of text.matchAll(MARKER)) {
    const callRef = match[1]
    const copyId = match[2]
    if (callRef !== undefined && copyId !== undefined) found = { callRef, copyId }
  }
  return found
}

/** Minimum body and settlement-outcome room beside the markers. */
const ACTIONABLE_BODY_MIN = 4
const SETTLEMENT_OUTCOME_RESERVE = 24

/**
 * Whether a cap can carry a usable actionable message plus its full marker and
 * a visible settlement outcome later. Smaller caps decline the offer entirely.
 */
export function actionableBudgetFits(marker: string, maxChars: number): boolean {
  const fixed = `${TRIM_MARKER}\n${marker}`
  return (
    maxChars >= [...fixed].length + SETTLEMENT_OUTCOME_RESERVE + ACTIONABLE_BODY_MIN &&
    fixed.length + SETTLEMENT_OUTCOME_RESERVE + ACTIONABLE_BODY_MIN <= TELEGRAM_TEXT_LIMIT
  )
}

/** Fit a body to one code-point and one UTF-16 unit budget, keeping surrogates whole. */
function fitBody(body: string, charRoom: number, unitRoom: number): string {
  const kept: string[] = []
  let units = 0
  for (const character of [...body]) {
    if (kept.length >= charRoom || units + character.length > unitRoom) break
    kept.push(character)
    units += character.length
  }
  return kept.join('')
}

function bodyWithoutMarker(text: string, marker: string): string {
  return text.endsWith(marker) ? text.slice(0, text.length - marker.length) : text
}

/**
 * Trim an actionable body while reserving room for the trim notice and the full
 * call marker. Returns undefined when the cap cannot carry a usable message; the
 * caller must then decline the Telegram offer instead of sending a markerless one.
 */
export function fitActionableText(
  text: string,
  marker: string,
  maxChars: number,
): string | undefined {
  if ([...text].length <= maxChars && text.length <= TELEGRAM_TEXT_LIMIT) return text
  if (!actionableBudgetFits(marker, maxChars)) return undefined
  const body = bodyWithoutMarker(text, marker)
  const suffix = `${TRIM_MARKER}\n${marker}`
  // Reserve the complete marker under both limits; a UTF-16 cut must not strip it.
  const charRoom = Math.max(0, maxChars - [...suffix].length)
  const unitRoom = Math.max(0, TELEGRAM_TEXT_LIMIT - suffix.length)
  return `${fitBody(body.trimEnd(), charRoom, unitRoom)}${suffix}`
}

/**
 * Compose a settlement edit that reserves room for the outcome and the marker
 * first, so a near-cap original request can never trim away the decision.
 */
export function fitSettlementText(
  original: string,
  outcome: string,
  marker: string,
  maxChars: number,
): string | undefined {
  const body = bodyWithoutMarker(original, marker)
  const markerTail = `\n${marker}`
  // Reserve room for a recognizable outcome and the marker first; a long answer
  // may be truncated, but the terminal edit must always remove its keyboard.
  const outcomeRoom = maxChars - [...TRIM_MARKER].length - [...markerTail].length - 2
  if (outcomeRoom < 8) return undefined
  const boundedOutcome = truncateText(outcome.trim(), Math.max(8, outcomeRoom))
  const tail = `${boundedOutcome}${markerTail}`
  if ([...body].length + 2 + [...tail].length <= maxChars) return `${body}\n\n${tail}`
  const suffix = `${TRIM_MARKER}\n\n${tail}`
  if ([...suffix].length > maxChars) return undefined
  const room = maxChars - [...suffix].length
  return `${[...body.trimEnd()].slice(0, room).join('')}${suffix}`
}

/** Bound one line of text by code points, with a visible clip mark. */
function truncateText(text: string, limit: number): string {
  const characters = [...text]
  if (characters.length <= limit) return text
  return `${characters.slice(0, Math.max(1, limit - 1)).join('')}…`
}

/** One parsed slash command. */
export interface ParsedCommand {
  readonly command: string
  readonly args: readonly string[]
  /** The `@username` addressee, kept so a command for another bot stays inert. */
  readonly addressee?: string
}

/** Parse `/command args`; undefined for ordinary text. */
export function parseCommand(text: string): ParsedCommand | undefined {
  const match = /^\/([A-Za-z][A-Za-z0-9_-]*)(?:@([A-Za-z0-9_]+))?(?:\s+(.*))?$/.exec(text.trim())
  if (match === null || match[1] === undefined) return undefined
  const rest = match[3]?.trim() ?? ''
  return {
    command: match[1].toLowerCase(),
    args: rest === '' ? [] : rest.split(/\s+/),
    ...(match[2] === undefined ? {} : { addressee: match[2] }),
  }
}

/** Whether one `@addressee` names this bot (an absent addressee is universal). */
function addresseeMatches(addressee: string | undefined, botUsername: string | undefined): boolean {
  if (addressee === undefined) return true
  if (botUsername === undefined) return false
  return addressee.toLowerCase() === botUsername.toLowerCase()
}

/** Whether one command is addressed to this bot (an absent addressee is universal). */
function addressedToBot(command: ParsedCommand, botUsername: string | undefined): boolean {
  return addresseeMatches(command.addressee, botUsername)
}

/** One parsed `/new <idea>`; the idea keeps its inner newlines and is trimmed only at the ends. */
export interface ParsedNewIdea {
  readonly idea: string
  readonly addressee?: string
}

/**
 * Parse `/new <idea>` separately from `parseCommand`: that parser is single-line
 * and whitespace-splits its arguments, so a multi-line idea would otherwise be
 * lost. Only the command token and its one separator are consumed.
 */
export function parseNewIdea(text: string): ParsedNewIdea | undefined {
  const match = /^\/new(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (match === null) return undefined
  return {
    idea: (match[2] ?? '').trim(),
    ...(match[1] === undefined ? {} : { addressee: match[1] }),
  }
}

/** One numbered line of a multi-question reply. */
export interface NumberedAnswer {
  readonly index: number
  readonly value: string
}

/** Parse the numbered batch form: one line per question, stable 1-based numbers. */
export function parseNumberedReply(
  text: string,
  questionCount: number,
): NumberedAnswer[] | undefined {
  const found = new Map<number, string>()
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue
    const match = /^\s*(\d+)\s*[.)]\s*(.*)$/.exec(line)
    if (match === null || match[1] === undefined || match[2] === undefined) return undefined
    const index = Number(match[1])
    if (!Number.isSafeInteger(index) || index < 1 || index > questionCount) return undefined
    const value = match[2].trim()
    if (value === '') return undefined
    if (found.has(index)) return undefined
    found.set(index, value)
  }
  if (found.size !== questionCount) return undefined
  return [...found.entries()]
    .sort(([left], [right]) => left - right)
    .map(([index, value]) => ({ index, value }))
}

/** What one inbound message means for the bridge. */
export type MessageAction =
  | { readonly kind: 'start' }
  | { readonly kind: 'sessions' }
  | { readonly kind: 'stop'; readonly sessionId: string; readonly threadId: number }
  | {
      readonly kind: 'reply'
      readonly marker: ActionMarker
      readonly text: string
      readonly threadId: number
      /** The quoted bot message id, persisted so a replay can verify the copy. */
      readonly quotedMessageId: number
    }
  | {
      readonly kind: 'prompt'
      readonly sessionId: string
      readonly threadId: number
      readonly text: string
    }
  | { readonly kind: 'new'; readonly text: string }
  | { readonly kind: 'panel' }
  | { readonly kind: 'ignore'; readonly notice?: string }

/** Routing context for one message. */
export interface RoutingContext {
  readonly ownerId: number
  readonly chatId: number
  readonly boundChatId: number | undefined
  /** The verified bot user id; a quoted marker must come from this bot. */
  readonly botId?: number
  /** The verified bot username; a command for another bot is inert. */
  readonly botUsername?: string
  readonly topics: readonly TopicRecord[]
}

/** The call reference encoded in one actionable callback payload. */
export function parseCallbackCallRef(data: string | undefined): string | undefined {
  if (data === undefined) return undefined
  const question = /^q:([0-9a-f]{8}):/.exec(data)
  if (question?.[1] !== undefined) return question[1]
  const approval = /^a:([0-9a-f]{8}):/.exec(data)
  if (approval?.[1] !== undefined) return approval[1]
  const done = /^d:([0-9a-f]{8}):/.exec(data)
  return done?.[1]
}

/** Classify one message; unauthorized senders and foreign chats are never content-routed. */
export function classifyMessage(message: TelegramMessage, context: RoutingContext): MessageAction {
  if (message.from === undefined || message.from.id !== context.ownerId) return { kind: 'ignore' }
  if (message.chat.id !== context.chatId) return { kind: 'ignore' }
  const text = message.text
  if (text === undefined) return { kind: 'ignore' }
  const command = parseCommand(text)
  // An addressee check waits until after actionable-quote classification: a
  // command-shaped text quoted at this bot may still be an answer.
  const addresseeOk = command === undefined || addressedToBot(command, context.botUsername)
  const activeBinding = context.boundChatId !== undefined && context.boundChatId === context.chatId
  // The pre-binding exception: the owner's /start in the configured group binds it.
  if (command?.command === 'start' && !activeBinding) {
    return addresseeOk ? { kind: 'start' } : { kind: 'ignore' }
  }
  // A changed chat id keeps the old binding: only /start in the configured chat is served.
  if (context.boundChatId !== undefined && context.boundChatId !== context.chatId) {
    return { kind: 'ignore' }
  }
  if (context.boundChatId === undefined) return { kind: 'ignore' }
  const threadId = message.message_thread_id
  const topic =
    threadId === undefined
      ? undefined
      : context.topics.find((item) => item.threadId === threadId && !item.archived)
  const archivedTopic =
    threadId === undefined
      ? undefined
      : context.topics.find((item) => item.threadId === threadId && item.archived)
  // An archived topic stops routing commands and actionable replies alike.
  if (archivedTopic !== undefined) return { kind: 'ignore', notice: OUTCOME.sessionArchived }
  // A reply to an actionable copy is classified before any command dispatch. Only
  // this bot's quotation in this chat and thread can redirect an answer.
  const quoted = message.reply_to_message
  const quotedFromBot =
    quoted?.from !== undefined &&
    (context.botId !== undefined
      ? quoted.from.id === context.botId
      : quoted.from.id !== context.ownerId)
  const marker =
    quoted !== undefined &&
    quotedFromBot &&
    quoted.chat?.id === message.chat.id &&
    (quoted.message_thread_id ?? undefined) === threadId
      ? parseActionMarker(quoted.text)
      : undefined
  if (marker !== undefined) {
    if (threadId === undefined || quoted === undefined) return { kind: 'ignore' }
    return {
      kind: 'reply',
      marker,
      text: text.trim(),
      threadId,
      quotedMessageId: quoted.message_id,
    }
  }
  // A command for another bot is inert after the actionable-quote path.
  if (!addresseeOk) return { kind: 'ignore' }
  if (command?.command === 'start') return { kind: 'start' }
  if (command?.command === 'sessions') return { kind: 'sessions' }
  if (command?.command === 'stop') {
    if (threadId === undefined || topic === undefined) {
      return { kind: 'ignore', notice: 'This topic is not linked to a session.' }
    }
    return { kind: 'stop', sessionId: topic.sessionId, threadId }
  }
  const newIdea = parseNewIdea(text)
  if (newIdea !== undefined) {
    if (!addresseeMatches(newIdea.addressee, context.botUsername)) return { kind: 'ignore' }
    // The General topic (no message_thread_id) is the only place `/new` is accepted.
    if (threadId !== undefined) return { kind: 'ignore', notice: OUTCOME.newGeneralOnly }
    if (newIdea.idea === '') return { kind: 'ignore', notice: OUTCOME.newUsage }
    return { kind: 'new', text: newIdea.idea }
  }
  if (topic === undefined) {
    if (threadId === undefined) return { kind: 'panel' }
    return { kind: 'ignore', notice: 'This topic is not linked to a session.' }
  }
  if (threadId === undefined) return { kind: 'panel' }
  // Journal the original text; trimming is only for blank-input detection.
  return { kind: 'prompt', sessionId: topic.sessionId, threadId, text }
}

/** What one callback press means for the bridge. */
export type CallbackAction =
  | {
      readonly kind: 'question'
      readonly callRef: string
      readonly copyId: string
      readonly questionIndex: number
      readonly optionIndex: number
    }
  | { readonly kind: 'question-done'; readonly callRef: string; readonly copyId: string }
  | {
      readonly kind: 'approval'
      readonly callRef: string
      readonly copyId: string
      readonly decision: 'allow' | 'reject'
    }
  | { readonly kind: 'retry-topic'; readonly sessionId: string }
  | { readonly kind: 'select'; readonly sessionId: string }
  | { readonly kind: 'panel'; readonly offset?: number }
  | { readonly kind: 'unknown' }

/** Classify callback data; unknown payloads stay inert. */
export function classifyCallback(data: string | undefined): CallbackAction {
  if (data === undefined) return { kind: 'unknown' }
  const parts = data.split(':')
  const tag = parts[0]
  if (tag === 'q' && parts.length === 5) {
    const callRef = parts[1]
    const copyId = parts[2]
    const questionIndex = Number(parts[3])
    const optionIndex = Number(parts[4])
    if (callRef === undefined || copyId === undefined) return { kind: 'unknown' }
    if (!Number.isSafeInteger(questionIndex) || !Number.isSafeInteger(optionIndex)) {
      return { kind: 'unknown' }
    }
    return { kind: 'question', callRef, copyId, questionIndex, optionIndex }
  }
  if (tag === 'd' && parts.length === 3) {
    const callRef = parts[1]
    const copyId = parts[2]
    if (callRef === undefined || copyId === undefined) return { kind: 'unknown' }
    return { kind: 'question-done', callRef, copyId }
  }
  if (tag === 'a' && parts.length === 4) {
    const callRef = parts[1]
    const copyId = parts[2]
    const decision = parts[3]
    if (callRef === undefined || copyId === undefined) return { kind: 'unknown' }
    if (decision !== 'allow' && decision !== 'reject') return { kind: 'unknown' }
    return { kind: 'approval', callRef, copyId, decision }
  }
  if (tag === 'retry' && parts.length === 2 && parts[1] !== undefined) {
    return { kind: 'retry-topic', sessionId: parts[1] }
  }
  if (tag === 'sel' && parts.length === 2 && parts[1] !== undefined) {
    return { kind: 'select', sessionId: parts[1] }
  }
  if (tag === 'panel' && parts.length === 1) return { kind: 'panel' }
  if (tag === 'panel' && parts.length === 2) {
    const offset = Number(parts[1])
    return Number.isSafeInteger(offset) && offset >= 0
      ? { kind: 'panel', offset }
      : { kind: 'unknown' }
  }
  return { kind: 'unknown' }
}

/** Authorize one callback press: owner-only inside the bound group. */
export function classifyCallbackQuery(
  query: TelegramCallbackQuery,
  context: RoutingContext,
): CallbackAction {
  if (query.from.id !== context.ownerId) return { kind: 'unknown' }
  if (query.message === undefined || query.message.chat.id !== context.boundChatId) {
    return { kind: 'unknown' }
  }
  return classifyCallback(query.data)
}

/** One root-session row shown by the General-topic picker. */
export interface PanelRow {
  readonly sessionId: string
  readonly title: string
  readonly archived: boolean
  readonly running: boolean
  readonly needsTopicRetry: boolean
}

/** Render one page of the picker; navigation makes every root reachable. */
export function renderPanel(
  rows: readonly PanelRow[],
  offset = 0,
): {
  readonly text: string
  readonly keyboard: InlineKeyboard
} {
  const start = Math.max(0, Math.min(offset, Math.max(0, rows.length - 1)))
  const shown = rows.slice(start, start + 10)
  if (shown.length === 0) {
    return { text: 'No root sessions yet.', keyboard: [] }
  }
  const lines = shown.map((row) => {
    const icon = row.archived ? '📦' : row.running ? '▶️' : '💬'
    return `${icon} ${row.title}`
  })
  const keyboard: InlineKeyboard[number][] = shown.map((row) => [
    {
      text: `${row.archived ? '📦' : row.running ? '▶️' : '💬'} ${row.title}`.slice(0, 60),
      callback_data: `sel:${row.sessionId}`,
    },
  ])
  for (const row of shown) {
    if (!row.needsTopicRetry) continue
    keyboard.push([
      {
        text: `Retry topic: ${row.title}`.slice(0, 60),
        callback_data: `retry:${row.sessionId}`,
      },
    ])
  }
  const nav: { text: string; callback_data: string }[] = []
  if (start > 0) {
    nav.push({ text: '⬅️ Previous', callback_data: `panel:${String(Math.max(0, start - 10))}` })
  }
  if (start + shown.length < rows.length) {
    nav.push({ text: 'Next ➡️', callback_data: `panel:${String(start + 10)}` })
  }
  if (nav.length > 0) keyboard.push(nav)
  const page =
    rows.length > 10
      ? ` (${String(start + 1)}–${String(start + shown.length)} of ${String(rows.length)})`
      : ''
  return {
    text: `Sessions${page}:\n${lines.join('\n')}\n\nSend /sessions for this picker.`,
    keyboard,
  }
}
