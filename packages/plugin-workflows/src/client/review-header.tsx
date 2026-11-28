import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ReactNode } from 'react'
import { useLiveReviews } from './review-mark.tsx'
import { reviewHeaderView } from './review-mark-view.ts'
import type { LiveReviewEntry } from './review-store.ts'

/**
 * The session header's read-only review status seat: the shell's ongoing dot
 * plus `Reviews · N` while at least one review this session owns is starting,
 * live, or waiting. It is not a button (the host exposes no command that opens
 * the Workflows view from the header) and it renders nothing without a live
 * entry, so it occupies no space.
 */

const HEADER_CSS = `
.dsh-wf-review-header { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.dsh-wf-review-header-count { font-variant-numeric: tabular-nums; }
`

/** The `conversation.session.header.actions` occupant. */
export function ReviewHeader(props: {
  readonly sessionId?: string
  readonly t: (key: string) => string
}): ReactNode {
  // The header marks its session active, so the shared bounded read reserves
  // its place even when a sidebar row already subscribed the same session.
  const entries = useLiveReviews(props.sessionId, { active: true })
  return <ReviewHeaderView entries={entries} t={props.t} />
}

/** The seat's pure presenter: no element and no space without a live entry. */
export function ReviewHeaderView(props: {
  readonly entries: readonly LiveReviewEntry[]
  readonly t: (key: string) => string
}): ReactNode {
  if (props.entries.length === 0) return null
  const view = reviewHeaderView(props.entries, props.t)
  return (
    <span
      className="dsh-wf-review-header"
      data-workflows-review-header=""
      role="status"
      aria-label={view.label}
      title={view.tooltip}
    >
      <style>{HEADER_CSS}</style>
      <StateDot state="ongoing" size={12} />
      <span className="dsh-wf-review-header-count">{view.text}</span>
    </span>
  )
}
