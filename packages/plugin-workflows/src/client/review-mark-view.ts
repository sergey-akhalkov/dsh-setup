import type { LiveReviewEntry, ReviewEntry } from './review-store.ts'

/**
 * The session-row review mark's pure part: the entry comparison that keeps a
 * polling row from re-rendering, and the wording of the mark's accessible name
 * and tooltip. No React here, so it is unit-testable without the client runtime.
 */

/** Entry identity for the hook: an unchanged batch must not re-render the row. */
export function sameEntries(left: readonly ReviewEntry[], right: readonly ReviewEntry[]): boolean {
  if (left.length !== right.length) return false
  return left.every((entry, index) => sameEntry(entry, right[index]))
}

/** One entry's compared fields; a due unit carries no run or attempt. */
function sameEntry(entry: ReviewEntry, other: ReviewEntry | undefined): boolean {
  if (other === undefined || entry.state !== other.state) return false
  if (entry.state === 'due') {
    return (
      other.state === 'due' &&
      entry.session === other.session &&
      entry.change === other.change &&
      entry.definition === other.definition &&
      entry.unit === other.unit &&
      entry.label === other.label &&
      entry.title === other.title &&
      entry.command === other.command &&
      entry.since === other.since
    )
  }
  const leftPrompt = 'prompt' in entry ? entry.prompt : undefined
  const rightPrompt = 'prompt' in other ? other.prompt : undefined
  return (
    entry.session === other.session &&
    ('runId' in entry ? entry.runId : undefined) === ('runId' in other ? other.runId : undefined) &&
    entry.change === other.change &&
    entry.definition === other.definition &&
    entry.unit === other.unit &&
    entry.label === other.label &&
    entry.state === other.state &&
    entry.attempt === other.attempt &&
    entry.since === other.since &&
    entry.title === other.title &&
    leftPrompt === rightPrompt &&
    (entry.state !== 'settled' ||
      (other.state === 'settled' &&
        entry.verdict === other.verdict &&
        entry.findings === other.findings &&
        entry.settledAt === other.settledAt &&
        entry.classes.length === other.classes.length &&
        entry.classes.every(
          (row, rowIndex) =>
            row.class === other.classes[rowIndex]?.class &&
            row.count === other.classes[rowIndex]?.count,
        )))
  )
}

/** One hook state: the batch and the session it was read for. */
export interface LiveReviewState {
  readonly session: string
  readonly entries: readonly ReviewEntry[]
}

const NO_ENTRIES: readonly ReviewEntry[] = []

/**
 * The entries the mounted session actually owns. A session switch returns the
 * new session's batch or nothing, never the previous session's retained batch.
 */
export function sessionEntries(
  state: LiveReviewState | undefined,
  sessionId: string | undefined,
): readonly ReviewEntry[] {
  return state !== undefined && sessionId !== undefined && state.session === sessionId
    ? state.entries
    : NO_ENTRIES
}

/** The sidebar/header-spinner view: settled reviews and due units are not activity. */
export function openReviewEntries(entries: readonly ReviewEntry[]): readonly LiveReviewEntry[] {
  return entries.filter(
    (entry): entry is LiveReviewEntry =>
      entry.state === 'starting' || entry.state === 'live' || entry.state === 'waiting',
  )
}

/**
 * The one review the session-row mark may show: a starting or running review.
 * A waiting review has no work in this session, so an idle row shows no mark.
 */
export function markEntry(entries: readonly LiveReviewEntry[]): LiveReviewEntry | undefined {
  return entries.find((entry) => entry.state !== 'waiting')
}

export interface ReviewMarkView {
  /** The accessible name: `Review running: <unit>` or `Waiting for review: <unit>`. */
  readonly label: string
  readonly tooltip: string
  readonly waiting: boolean
}

/** The mark's wording for one entry; the first entry is the freshest open review. */
export function reviewMarkView(entry: LiveReviewEntry, t: (key: string) => string): ReviewMarkView {
  if (entry.state === 'waiting') {
    return {
      label: `${t('mark.waiting')}: ${entry.unit}`,
      tooltip: t('mark.waitingTooltip'),
      waiting: true,
    }
  }
  return {
    label: `${t('mark.live')}: ${entry.unit}`,
    tooltip: `${entry.definition} ${t('mark.running')} - ${t('mark.attempt')} ${String(entry.attempt)}`,
    waiting: false,
  }
}
