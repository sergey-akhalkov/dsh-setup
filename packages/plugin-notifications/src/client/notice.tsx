/**
 * The frame-wide notice stack. Waiting entries are sticky and one per session;
 * finished and summary entries expire. A single-session entry opens its
 * session, a summary only fronts the window, and Escape dismisses everything
 * except a waiting interaction.
 */

import type { ReactNode } from 'react'
import { interactionLabel, type Translate } from './i18n.ts'
import type { NoticeEntry, NoticeState } from './notices.ts'

/** The style block the overlay carries; it renders once inside the stack. */
export const NOTICE_CSS = `
.dsh-notifications-stack {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 60;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: min(360px, calc(100vw - 32px));
  color: var(--dsw-alias-label-primary, #111827);
}
.dsh-notifications-notice {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 10px 14px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.14));
  border-left: 3px solid var(--dsw-alias-label-secondary, #6b7280);
  border-radius: 10px;
  background: var(--dsw-alias-bg-base, #fff);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.dsh-notifications-notice:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, #4d6bfe);
  outline-offset: 2px;
}
.dsh-notifications-notice.is-waiting {
  border-left-color: var(--dsw-alias-state-warning, #d97706);
}
.dsh-notifications-notice.is-finished,
.dsh-notifications-notice.is-summary {
  border-left-color: var(--dsw-alias-state-success, #16a34a);
}
.dsh-notifications-title {
  font-size: 13px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.dsh-notifications-detail {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, #4b5563);
}
`

/** What the overlay needs from the runtime. */
export interface NoticesHostProps {
  readonly useNotices: <T>(selector: (state: NoticeState) => T) => T
  readonly t: Translate
  readonly open: (sessionId: string) => void
  readonly focus: () => void
  readonly dismiss: (id: string) => void
}

function detailOf(entry: NoticeEntry, t: Translate): string | undefined {
  if (entry.kind === 'waiting') return t(interactionLabel(entry.interactionKind))
  if (entry.kind === 'finished') return t('notice.finished')
  return undefined
}

function activate(entry: NoticeEntry, props: NoticesHostProps): void {
  if (entry.kind === 'summary') {
    props.focus()
    props.dismiss(entry.id)
    return
  }
  if (entry.sessionId !== undefined) props.open(entry.sessionId)
  if (entry.kind !== 'waiting') props.dismiss(entry.id)
}

/** Render the notice stack. */
export function NoticesHost(props: NoticesHostProps): ReactNode {
  const state = props.useNotices((value) => value)
  if (state.entries.length === 0) return null
  return (
    <section
      className="dsh-notifications-stack"
      aria-label={props.t('notice.region')}
      aria-live="polite"
    >
      <style>{NOTICE_CSS}</style>
      {state.entries.map((entry) => {
        const detail = detailOf(entry, props.t)
        return (
          <button
            type="button"
            key={entry.id}
            className={`dsh-notifications-notice is-${entry.kind}`}
            onClick={() => activate(entry, props)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || entry.kind === 'waiting') return
              event.stopPropagation()
              props.dismiss(entry.id)
            }}
          >
            <span className="dsh-notifications-title">
              {entry.kind === 'summary'
                ? props.t('notice.summary', { count: entry.count ?? 0 })
                : entry.title}
            </span>
            {detail === undefined ? null : (
              <span className="dsh-notifications-detail">{detail}</span>
            )}
          </button>
        )
      })}
    </section>
  )
}
