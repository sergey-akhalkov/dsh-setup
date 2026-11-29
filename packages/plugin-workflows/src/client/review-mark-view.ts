import type { LiveReviewEntry } from './review-store.ts'

/**
 * The session-row review mark's pure part: the entry comparison that keeps a
 * polling row from re-rendering, and the wording of the mark's accessible name
 * and tooltip. No React here, so it is unit-testable without the client runtime.
 */

/** Entry identity for the hook: an unchanged batch must not re-render the row. */
export function sameEntries(
  left: readonly LiveReviewEntry[],
  right: readonly LiveReviewEntry[],
): boolean {
  if (left.length !== right.length) return false
  return left.every((entry, index) => {
    const other = right[index]
    return (
      other !== undefined &&
      entry.session === other.session &&
      entry.change === other.change &&
      entry.definition === other.definition &&
      entry.unit === other.unit &&
      entry.label === other.label &&
      entry.state === other.state &&
      entry.attempt === other.attempt &&
      entry.since === other.since
    )
  })
}

/** One hook state: the batch and the session it was read for. */
export interface LiveReviewState {
  readonly session: string
  readonly entries: readonly LiveReviewEntry[]
}

const NO_ENTRIES: readonly LiveReviewEntry[] = []

/**
 * The entries the mounted session actually owns. A session switch returns the
 * new session's batch or nothing, never the previous session's retained batch.
 */
export function sessionEntries(
  state: LiveReviewState | undefined,
  sessionId: string | undefined,
): readonly LiveReviewEntry[] {
  return state !== undefined && sessionId !== undefined && state.session === sessionId
    ? state.entries
    : NO_ENTRIES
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

export interface ReviewHeaderView {
  /** The visible `Reviews · N`. */
  readonly text: string
  /** The accessible name: count plus the ongoing and waiting states. */
  readonly label: string
  /** One line per live review, for the seat's tooltip. */
  readonly tooltip: string
}

/**
 * The header status seat's wording: `Reviews · N`, an accessible name naming
 * the count and both states, and a tooltip listing every live review.
 */
export function reviewHeaderView(
  entries: readonly LiveReviewEntry[],
  t: (key: string) => string,
): ReviewHeaderView {
  const waiting = entries.filter((entry) => entry.state === 'waiting').length
  const ongoing = entries.length - waiting
  const text = `${t('header.reviews')} · ${String(entries.length)}`
  return {
    text,
    label: `${text}; ${String(ongoing)} ${t('header.ongoing')}, ${String(waiting)} ${t('header.waiting')}`,
    tooltip: entries
      .map((entry) => {
        const detail = entry.label === undefined ? entry.unit : `${entry.unit} · ${entry.label}`
        return `${entry.definition} · ${detail} · ${t('mark.attempt')} ${String(entry.attempt)}`
      })
      .join('\n'),
  }
}
