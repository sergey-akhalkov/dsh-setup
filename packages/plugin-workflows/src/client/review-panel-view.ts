import type { ReviewEntry, ReviewFindingClassCount, SettledReviewEntry } from './review-store.ts'

/**
 * The review panel's pure part: the trigger count, the newest-first order, the
 * two-line row and detail wording, dismissal identity, and the keyboard index
 * maths. No React and no storage here, so the client tests can drive it without
 * a DOM.
 */

/** The singular/plural trigger text: `1 review`, `4 reviews`. */
export function reviewTriggerText(count: number, t: (key: string) => string): string {
  return `${String(count)} ${t(count === 1 ? 'panel.review' : 'panel.reviews')}`
}

/** The trigger and its accessible name; only a live review animates. */
export interface ReviewTriggerView {
  readonly text: string
  readonly label: string
  readonly spinner: boolean
  /** The seat's count: live and waiting when any exist, else retained settlements. */
  readonly count: number
  readonly starting: number
  readonly running: number
  readonly waiting: number
  /** The visible retained settlements; they keep the seat until dismissed. */
  readonly retained: number
}

/** The newest-first order; a new review is always the first row. */
export function orderReviews(entries: readonly ReviewEntry[]): ReviewEntry[] {
  const time = (entry: ReviewEntry): number => {
    const parsed = Date.parse(entry.since ?? '')
    return Number.isFinite(parsed) ? parsed : 0
  }
  return [...entries].sort((left, right) => {
    const delta = time(right) - time(left)
    if (delta !== 0) return delta
    const leftRun = 'runId' in left ? (left.runId ?? '') : ''
    const rightRun = 'runId' in right ? (right.runId ?? '') : ''
    return leftRun.localeCompare(rightRun)
  })
}

/**
 * Dismissal is bound to the row's status, so a settled successor reappears. A
 * settled row uses run id plus verdict, the identity its in-memory and durable
 * forms share, so a restart never changes a dismissed row's signature. A due
 * unit has no run id: its unit identity is the stable signature.
 */
export function reviewSignature(entry: ReviewEntry): string {
  if (entry.state === 'due') {
    // The obligation is distinct by what it covers and by its continuous
    // observation id: an unchanged evaluation keeps the id (so a dismissal
    // survives), a re-created one renews it, and the observing session never
    // changes the signature another session sees.
    const covered = [...(entry.covered ?? [])].sort().join(',')
    return `due|${entry.change}|${entry.definition}|${entry.unit}|${entry.unitKey ?? entry.label ?? ''}|${covered}|${entry.digest ?? ''}|${entry.since ?? ''}`
  }
  return entry.state === 'settled'
    ? `${entry.runId ?? ''}|${entry.unit}|settled|${entry.verdict}`
    : `${entry.runId ?? ''}|${entry.unit}|${entry.state}`
}

/** Most dismissed signatures remembered; older ones fall off the front. */
export const MAX_DISMISSED = 200

/** Parse the persisted dismissal list; a malformed or blocked value reads empty. */
export function parseDismissed(raw: string | null | undefined): string[] {
  if (raw === null || raw === undefined) return []
  try {
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value)) return []
    const dismissed: string[] = []
    for (const item of value.slice(0, MAX_DISMISSED)) {
      if (typeof item === 'string' && item !== '') dismissed.push(item)
    }
    return dismissed
  } catch {
    return []
  }
}

/** The persisted form of a dismissal set, bounded newest-first. */
export function serializeDismissed(dismissed: ReadonlySet<string>): string {
  return JSON.stringify([...dismissed].slice(-MAX_DISMISSED))
}

/** The visible rows: dismissed status signatures stay hidden. */
export function visibleReviews(
  entries: readonly ReviewEntry[],
  dismissed: ReadonlySet<string>,
): ReviewEntry[] {
  return entries.filter((entry) => {
    if (dismissed.has(reviewSignature(entry))) return false
    if (entry.state !== 'settled') return true
    // A legacy unitless settled key migrates only when this run has one
    // settlement of that verdict; two phases of it are ambiguous and visible.
    const legacy = `${entry.runId ?? ''}|settled|${entry.verdict}`
    if (!dismissed.has(legacy)) return true
    return (
      entries.filter(
        (other) =>
          other.state === 'settled' &&
          other.runId === entry.runId &&
          other.verdict === entry.verdict,
      ).length !== 1
    )
  })
}

/** The trigger's visible count and state summary. */
export function reviewTriggerView(
  entries: readonly ReviewEntry[],
  dismissed: ReadonlySet<string>,
  t: (key: string) => string,
): ReviewTriggerView {
  const visible = visibleReviews(entries, dismissed)
  const live = visible.filter((entry) => entry.state !== 'settled')
  const waiting = live.filter((entry) => entry.state === 'waiting').length
  // A due unit is open work but not running: it must not spin the seat.
  const starting = live.filter((entry) => entry.state === 'starting').length
  const running = live.filter((entry) => entry.state === 'live').length
  const due = live.filter((entry) => entry.state === 'due').length
  const retained = visible.length - live.length
  // Live work is what the seat counts while it exists; retained settlements
  // keep the finished tail reachable after the last review ends.
  const count = live.length > 0 ? live.length : retained
  const text = reviewTriggerText(count, t)
  return {
    text,
    label: [
      text,
      ...(starting > 0 ? [`${String(starting)} ${t('panel.status.starting')}`] : []),
      ...(running > 0 ? [`${String(running)} ${t('panel.status.running')}`] : []),
      ...(waiting > 0 ? [`${String(waiting)} ${t('panel.status.waiting')}`] : []),
      ...(due > 0 ? [`${String(due)} ${t('panel.status.due')}`] : []),
      ...(retained > 0 ? [`${String(retained)} ${t('panel.status.settled')}`] : []),
    ].join('; '),
    spinner: starting + running > 0,
    count,
    starting,
    running,
    waiting,
    retained,
  }
}

/** The status a row's chip shows: live state while open, the verdict once settled. */
export type ReviewRowStatus = 'running' | 'waiting' | 'due' | 'PASS' | 'FINDINGS' | 'ERROR'

/** One row's rendered text and expansion detail. */
export interface ReviewRowView {
  readonly title: string
  readonly secondary: string
  readonly status: ReviewRowStatus
  readonly statusLabel: string
  /** The chip renders the shell's ongoing spinner (running only). */
  readonly spinner: boolean
  /** The settled verdict summary: no findings, the count, or the failure. */
  readonly summary?: string
  /** The bounded repeated finding classes, `class count · class count`. */
  readonly classes?: string
  /** The input prompt the running attempt rendered. */
  readonly prompt?: string
  /** The explicit start a due unit names. */
  readonly command?: string
}

/** The change and the review type on a row's muted second line. */
function secondaryLine(entry: ReviewEntry): string {
  return `${entry.change} · ${entry.title ?? entry.definition}`
}

/** The bounded finding-class summary for a settled row. */
export function reviewClassText(classes: readonly ReviewFindingClassCount[]): string {
  return classes.map((row) => `${row.class} ${String(row.count)}`).join(' · ')
}

/** One settled row's verdict summary and class line. */
function settledDetail(
  entry: SettledReviewEntry,
  t: (key: string) => string,
): Pick<ReviewRowView, 'summary' | 'classes'> {
  const findings =
    entry.findings === 1
      ? `1 ${t('panel.finding')}`
      : `${String(entry.findings)} ${t('panel.findings')}`
  const summary =
    entry.verdict === 'PASS'
      ? entry.findings === 0
        ? t('panel.verdict.pass')
        : findings
      : entry.verdict === 'FINDINGS'
        ? findings
        : t('panel.verdict.error')
  const classes = reviewClassText(entry.classes)
  return { summary, ...(classes === '' ? {} : { classes }) }
}

/** One row: the unit or task under review, the change, the status chip, and the detail. */
export function reviewRowView(entry: ReviewEntry, t: (key: string) => string): ReviewRowView {
  const title = entry.label ?? entry.title ?? entry.definition
  const secondary = secondaryLine(entry)
  if (entry.state === 'due') {
    return {
      title,
      secondary,
      status: 'due',
      statusLabel: t('panel.status.due'),
      spinner: false,
      command: entry.command,
    }
  }
  if (entry.state === 'settled') {
    return {
      title,
      secondary,
      status: entry.verdict,
      statusLabel: entry.verdict,
      spinner: false,
      ...settledDetail(entry, t),
    }
  }
  const waiting = entry.state === 'waiting'
  return {
    title,
    secondary,
    status: waiting ? 'waiting' : 'running',
    statusLabel: waiting ? t('panel.status.waiting') : t('panel.status.running'),
    spinner: !waiting,
    ...(entry.prompt === undefined || waiting ? {} : { prompt: entry.prompt }),
  }
}

/** Arrow and Home/End movement over the row buttons; undefined keeps focus. */
export function reviewFocusIndex(key: string, current: number, length: number): number | undefined {
  if (length === 0) return undefined
  if (key === 'ArrowDown') return current < 0 ? 0 : (current + 1) % length
  if (key === 'ArrowUp') return current <= 0 ? length - 1 : current - 1
  if (key === 'Home') return 0
  if (key === 'End') return length - 1
  return undefined
}

/** The focus-trap wrap: the index to jump to at either end, or undefined. */
export function reviewTabIndex(
  shiftKey: boolean,
  current: number,
  length: number,
): number | undefined {
  if (length === 0) return undefined
  if (shiftKey) return current <= 0 ? length - 1 : undefined
  return current < 0 || current >= length - 1 ? 0 : undefined
}
