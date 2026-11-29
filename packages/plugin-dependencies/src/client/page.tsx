/**
 * The Dependencies settings page: grouped rows with one state in words and a
 * separate machine-presence fact, an expandable detail per row, a sticky footer
 * with the one primary action, and one confirmation step that writes the plan
 * as a composer draft. No colour carries a state and no control is hidden from
 * the keyboard.
 */

import { type ReactNode, useRef, useState } from 'react'
import type { PresenceFact } from '../host/check.ts'
import { validHttpsUrl } from '../host/version.ts'
import type { ComposerHandoff, DraftToken, HandoffAvailability } from './handoff.ts'
import {
  announcedCount,
  decisionDraft,
  defaultSelection,
  GROUP_LABEL,
  groupedRows,
  isSelectable,
  primaryLabel,
  refreshCommand,
  STATE_LABEL,
  selectAll,
  toggleSelection,
  updatePlan,
} from './plan.ts'
import type { StoreState } from './store.ts'
import { timestampText, type WireRow } from './wire.ts'

/** Translation function shape shared with the dialog and row views. */
export type Translate = (key: string, params?: Readonly<Record<string, unknown>>) => string

/** Props the connected page receives from the slot registration. */
export interface DependenciesPageProps {
  readonly t: Translate
  readonly close?: () => void
  readonly handoff: ComposerHandoff
  readonly check: () => void
  readonly useSnapshot: <T>(selector: (state: StoreState) => T) => T
  readonly useHandoffAvailability: <T>(selector: (availability: HandoffAvailability) => T) => T
}

/** Props of the pure page body; the render tests drive this directly. */
export interface DependenciesViewProps {
  readonly t: Translate
  readonly snapshot: StoreState
  readonly availability: HandoffAvailability
  readonly handoff: ComposerHandoff
  readonly onCheck: () => void
}

/** The market-page icon shown in the settings navigation row. */
export function DependenciesIcon(props: { readonly size: number }): ReactNode {
  return (
    <svg
      width={props.size}
      height={props.size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M9 8v5.5M23 8v5.5M9 18.5V24M23 18.5V24M9 13.5h6.5a2 2 0 0 1 2 2v5a2 2 0 0 0 2 2H23"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <circle cx="9" cy="7.5" r="2" fill="currentColor" />
      <circle cx="23" cy="7.5" r="2" fill="currentColor" />
      <circle cx="9" cy="24.5" r="2" fill="currentColor" />
      <circle cx="23" cy="24.5" r="2" fill="currentColor" />
    </svg>
  )
}

function presenceText(presence: PresenceFact, t: Translate): string {
  if (presence.state === 'installed') {
    return presence.path === undefined
      ? t('presence.installed')
      : t('presence.installedAt', { path: presence.path })
  }
  if (presence.state === 'not-installed') return t('presence.notInstalled')
  return t('presence.unknown')
}

function nonSelectableReason(row: WireRow, t: Translate): string {
  if (row.shape === 'range') return t('reason.range')
  if (row.shape === 'presence') return t('reason.presence')
  switch (row.state) {
    case 'current':
      return t('reason.current')
    case 'decision':
      return t('reason.decision')
    case 'could-not-check':
      return t('reason.unknown')
    case 'unpinned':
      return t('reason.unpinned')
    case 'not-installed':
      return t('reason.notInstalled')
    case 'needs-attention':
      return t('reason.needsAttention')
    default:
      return t('reason.notSelectable')
  }
}

interface RowViewProps {
  readonly row: WireRow
  readonly selected: boolean
  readonly expanded: boolean
  readonly availability: HandoffAvailability
  readonly t: Translate
  readonly onSelect: (checked: boolean) => void
  readonly onExpand: () => void
  readonly onAssess: (opener: HTMLButtonElement) => void
}

function RowView(props: RowViewProps): ReactNode {
  const { row, t } = props
  const selectable = isSelectable(row)
  const command = refreshCommand(row)
  const detailsId = `dsh-deps-expand-${row.id}`
  const reasonId = `dsh-deps-reason-${row.id}`
  return (
    <div className="dsh-deps-row" data-state={row.state} data-shape={row.shape}>
      <div className="dsh-deps-rowhead">
        <input
          type="checkbox"
          className="dsh-deps-check"
          checked={props.selected}
          disabled={!selectable}
          aria-label={t('row.select', { name: row.name })}
          {...(selectable ? {} : { 'aria-describedby': reasonId })}
          onChange={(event) => {
            props.onSelect(event.currentTarget.checked)
          }}
        />
        <button
          type="button"
          className="dsh-deps-disclosure"
          aria-expanded={props.expanded}
          aria-controls={detailsId}
          onClick={props.onExpand}
        >
          <span className="dsh-deps-name">{row.name}</span>
          <span className="dsh-deps-state" data-state={row.state}>
            {t(STATE_LABEL[row.state])}
          </span>
          <span className="dsh-deps-summary">
            {row.current === null ? t('row.unpinned') : row.current}
            {row.target === null ? '' : ` → ${row.target}`}
          </span>
        </button>
      </div>
      <p className="dsh-deps-detail">{row.detail}</p>
      {row.presence !== null ? (
        <p className="dsh-deps-presence">
          {t('row.presence')}: {presenceText(row.presence, t)}
        </p>
      ) : null}
      {selectable ? null : (
        <p className="dsh-deps-reason" id={reasonId}>
          {t('row.notSelectable')}: {nonSelectableReason(row, t)}
        </p>
      )}
      {props.expanded ? (
        <section className="dsh-deps-expanded" id={detailsId} aria-label={row.name}>
          <dl>
            <dt>{t('detail.owner')}</dt>
            <dd>
              <code>{row.owner.document}</code>
              {row.owner.field === undefined ? null : ` — ${row.owner.field}`}
            </dd>
            <dt>{t('detail.refresh')}</dt>
            <dd>
              {command === undefined ? (
                <span>{t('detail.refreshUnavailable')}</span>
              ) : (
                <code>{command}</code>
              )}
              <span className="dsh-deps-updateclass"> ({t(`class.${row.update.class}`)})</span>
            </dd>
            {row.update.followUp.length === 0 ? null : (
              <>
                <dt>{t('detail.followUp')}</dt>
                <dd>
                  <ul>
                    {row.update.followUp.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ul>
                </dd>
              </>
            )}
            {row.releaseUrl !== null && validHttpsUrl(row.releaseUrl) ? (
              <>
                <dt>{t('detail.release')}</dt>
                <dd>
                  <a href={row.releaseUrl} target="_blank" rel="noreferrer noopener">
                    {row.releaseUrl}
                  </a>
                </dd>
              </>
            ) : null}
            <dt>{t('detail.risk')}</dt>
            <dd>{row.risk}</dd>
          </dl>
          {row.state === 'decision' && row.shape === 'release' ? (
            <div className="dsh-deps-assess">
              <button
                type="button"
                disabled={!props.availability.available}
                onClick={(event) => {
                  props.onAssess(event.currentTarget)
                }}
              >
                {t('row.assess')}
              </button>
              {props.availability.available ? null : (
                <p role="status">{props.availability.reason}</p>
              )}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}

interface ConfirmationProps {
  readonly t: Translate
  readonly title: string
  readonly writeLabel: string
  readonly planText: string
  readonly existingDraft: string
  readonly availability: HandoffAvailability
  readonly onConfirm: () => void
  readonly onCancel: () => void
}

function Confirmation(props: ConfirmationProps): ReactNode {
  const occupied = props.existingDraft !== ''
  return (
    <div
      className="dsh-deps-dialog"
      role="dialog"
      aria-modal="false"
      aria-labelledby="dsh-deps-confirm-title"
    >
      <h3 id="dsh-deps-confirm-title">{props.title}</h3>
      <pre className="dsh-deps-plan">{props.planText}</pre>
      <p>{occupied ? props.t('confirm.occupied') : props.t('confirm.empty')}</p>
      <p>{props.t('confirm.effects')}</p>
      <div className="dsh-deps-dialog-actions">
        <button type="button" onClick={props.onCancel}>
          {props.t('confirm.cancel')}
        </button>
        <button
          type="button"
          className="dsh-deps-primary"
          disabled={!props.availability.available}
          onClick={props.onConfirm}
        >
          {props.writeLabel}
        </button>
      </div>
      {props.availability.available ? null : <p role="status">{props.availability.reason}</p>}
    </div>
  )
}

/**
 * Pure page body. All state-changing controls are native buttons or inputs, so
 * Enter/Space works everywhere a mouse does; every state also appears as text.
 */
export function DependenciesView(props: DependenciesViewProps): ReactNode {
  const { t, snapshot } = props
  const rows = snapshot.data?.rows ?? []
  const [selectionState, setSelectionState] = useState<ReadonlySet<string> | null>(null)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [confirmation, setConfirmation] = useState<null | {
    readonly kind: 'plan' | 'assess'
    readonly planText: string
    readonly existingDraft: string
    readonly token: DraftToken
    readonly count: number
  }>(null)
  const [handedOff, setHandedOff] = useState<number | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const primary = useRef<HTMLButtonElement | null>(null)
  const checkButton = useRef<HTMLButtonElement | null>(null)
  const opener = useRef<HTMLButtonElement | null>(null)

  const chosen = selectionState ?? defaultSelection(rows)
  const selected = new Set(
    [...chosen].filter((id) => rows.some((row) => row.id === id && isSelectable(row))),
  )
  const count = announcedCount(selected)
  const eligible = rows.filter(isSelectable).length

  // Return focus to an enabled control: the opener when it survived, then the
  // primary action, then the always-present check action.
  const returnFocus = (): void => {
    const target = opener.current
    opener.current = null
    if (target !== null && target.isConnected !== false && !target.disabled) {
      target.focus()
      return
    }
    if (primary.current !== null && !primary.current.disabled) {
      primary.current.focus()
      return
    }
    checkButton.current?.focus()
  }

  const changeSelection = (id: string, checked: boolean): void => {
    setSelectionState((previous) =>
      toggleSelection(rows, previous ?? defaultSelection(rows), id, checked),
    )
  }

  const openConfirmation = (): void => {
    if (count === 0) {
      setNotice(t('notice.noSelection'))
      return
    }
    if (!props.availability.available) {
      setNotice(props.availability.reason)
      return
    }
    const begun = props.handoff.begin()
    if (!begun.ok) {
      setNotice(begun.reason)
      return
    }
    const plan = updatePlan(rows, selected)
    opener.current = primary.current
    setNotice(null)
    setConfirmation({
      kind: 'plan',
      planText: plan.text,
      existingDraft: begun.existingDraft,
      token: begun.token,
      count: plan.count,
    })
  }

  const confirm = (): void => {
    if (confirmation === null) return
    if (!props.availability.available) {
      setNotice(props.availability.reason)
      return
    }
    const result = props.handoff.write(confirmation.planText, confirmation.token)
    if (!result.ok) {
      setNotice(result.reason)
      return
    }
    if (confirmation.kind === 'plan') setHandedOff(confirmation.count)
    else setNotice(t('notice.assessWritten'))
    setConfirmation(null)
    returnFocus()
  }

  const cancel = (): void => {
    if (confirmation !== null) props.handoff.cancel(confirmation.token)
    setConfirmation(null)
    returnFocus()
  }

  const assess = (row: WireRow, assessButton: HTMLButtonElement): void => {
    const text = decisionDraft(row)
    if (text === undefined) {
      setNotice(t('notice.assessUnavailable'))
      return
    }
    if (!props.availability.available) {
      setNotice(props.availability.reason)
      return
    }
    const begun = props.handoff.begin()
    if (!begun.ok) {
      setNotice(begun.reason)
      return
    }
    opener.current = assessButton
    setNotice(null)
    setConfirmation({
      kind: 'assess',
      planText: text,
      existingDraft: begun.existingDraft,
      token: begun.token,
      count: 0,
    })
  }

  const preview = count === 0 ? null : updatePlan(rows, selected)
  const copyPlan = (text: string): void => {
    const clipboard = globalThis.navigator?.clipboard
    if (clipboard === undefined) {
      setNotice(t('notice.copyUnavailable'))
      return
    }
    void clipboard
      .writeText(text)
      .then(() => {
        setNotice(t('notice.copied'))
      })
      .catch(() => {
        setNotice(t('notice.copyUnavailable'))
      })
  }

  const checkDisabled = snapshot.checking
  const meta =
    snapshot.data?.checkedAt === null || snapshot.data === null
      ? t('meta.noCheck')
      : t('meta.checkedAt', { time: timestampText(snapshot.data.checkedAt) })

  let body: ReactNode
  if (snapshot.phase === 'loading' && snapshot.data === null) {
    body = (
      <div className="dsh-deps-state" role="status">
        <p>{t('state.loading')}</p>
        <p>{t('state.loadingNext')}</p>
      </div>
    )
  } else if (snapshot.data === null) {
    body = (
      <div className="dsh-deps-state" role="alert">
        <p>{t('state.error')}</p>
        {snapshot.error === null ? null : <p>{snapshot.error}</p>}
        <button type="button" onClick={props.onCheck}>
          {t('action.retry')}
        </button>
      </div>
    )
  } else if (rows.length === 0) {
    body = (
      <div className="dsh-deps-state" role="status">
        <p>{t('state.empty')}</p>
        <p>{t('state.emptyNext')}</p>
      </div>
    )
  } else {
    body = groupedRows(rows).map((group) => (
      <section
        className="dsh-deps-group"
        key={group.group}
        aria-labelledby={`dsh-deps-group-${group.group}`}
      >
        <h3 id={`dsh-deps-group-${group.group}`}>{t(GROUP_LABEL[group.group])}</h3>
        <div className="dsh-deps-rows">
          {group.rows.map((row) => (
            <RowView
              key={row.id}
              row={row}
              selected={selected.has(row.id)}
              expanded={expanded.has(row.id)}
              availability={props.availability}
              t={t}
              onSelect={(checked) => {
                changeSelection(row.id, checked)
              }}
              onExpand={() => {
                setExpanded((previous) => {
                  const next = new Set(previous)
                  if (next.has(row.id)) next.delete(row.id)
                  else next.add(row.id)
                  return next
                })
              }}
              onAssess={(assessButton) => {
                assess(row, assessButton)
              }}
            />
          ))}
        </div>
      </section>
    ))
  }

  const footerReason = !props.availability.available
    ? props.availability.reason
    : snapshot.data === null
      ? t('reason.noCheck')
      : count === 0
        ? t('reason.noSelection')
        : ''

  return (
    <div className="dsh-deps">
      <style>{PAGE_CSS}</style>
      <header className="dsh-deps-head">
        <div>
          <h2>{t('title')}</h2>
          <p className="dsh-deps-meta" role="status">
            {meta}
          </p>
        </div>
        <button type="button" ref={checkButton} onClick={props.onCheck} disabled={checkDisabled}>
          {snapshot.checking ? t('action.checking') : t('action.check')}
        </button>
      </header>
      {snapshot.data?.lastAttemptFailed === true ? (
        <p className="dsh-deps-banner" role="status">
          {t('state.attemptFailed')}
        </p>
      ) : null}
      {snapshot.data?.previous === null || snapshot.data?.previous === undefined ? null : (
        <p className="dsh-deps-meta" role="status">
          {t('meta.previous', { time: timestampText(snapshot.data.previous.checkedAt) })}
        </p>
      )}
      {snapshot.data?.degraded === true ? (
        <div className="dsh-deps-banner" role="status">
          <p>{t('state.degraded')}</p>
          <button type="button" onClick={props.onCheck} disabled={checkDisabled}>
            {t('action.retry')}
          </button>
        </div>
      ) : null}
      {snapshot.error !== null && snapshot.data !== null ? (
        <p className="dsh-deps-banner" role="alert">
          {snapshot.error}
        </p>
      ) : null}
      <div className="dsh-deps-scroll">{body}</div>
      {preview === null ? null : (
        <section className="dsh-deps-preview" aria-label={t('plan.preview')}>
          <div className="dsh-deps-preview-head">
            <h3>{t('plan.preview')}</h3>
            <button
              type="button"
              onClick={() => {
                copyPlan(preview.text)
              }}
            >
              {t('plan.copy')}
            </button>
          </div>
          <pre className="dsh-deps-plan">{preview.text}</pre>
        </section>
      )}
      <footer className="dsh-deps-footer">
        <div className="dsh-deps-footer-meta">
          <p>{t('footer.selected', { count })}</p>
          {footerReason === '' ? null : (
            <p role="status" className="dsh-deps-footer-reason">
              {footerReason}
            </p>
          )}
          {handedOff === null ? null : (
            <p role="status" className="dsh-deps-handoff">
              {t('handoff.done', { count: handedOff })}
            </p>
          )}
          {notice === null ? null : (
            <p role="status" className="dsh-deps-notice">
              {notice}
            </p>
          )}
        </div>
        <div className="dsh-deps-footer-actions">
          <button
            type="button"
            disabled={eligible === 0}
            onClick={() => {
              setSelectionState(selectAll(rows))
            }}
          >
            {t('action.selectAll')}
          </button>
          <button
            type="button"
            className="dsh-deps-primary"
            ref={primary}
            disabled={count === 0 || !props.availability.available || snapshot.data === null}
            onClick={openConfirmation}
          >
            {primaryLabel(count)}
          </button>
        </div>
      </footer>
      {confirmation === null ? null : (
        <Confirmation
          t={t}
          title={confirmation.kind === 'plan' ? t('confirm.title') : t('confirm.assessTitle')}
          writeLabel={confirmation.kind === 'plan' ? t('confirm.write') : t('confirm.assessWrite')}
          planText={confirmation.planText}
          existingDraft={confirmation.existingDraft}
          availability={props.availability}
          onConfirm={confirm}
          onCancel={cancel}
        />
      )}
    </div>
  )
}

/** The connected page: the slot machinery provides the two hook props. */
export function DependenciesPage(props: DependenciesPageProps): ReactNode {
  const snapshot = props.useSnapshot((state) => state)
  const availability = props.useHandoffAvailability((value) => value)
  return (
    <DependenciesView
      t={props.t}
      snapshot={snapshot}
      availability={availability}
      handoff={props.handoff}
      onCheck={props.check}
    />
  )
}

/** Styles are page-owned so the settings shell keeps its own layout. */
export const PAGE_CSS = `
.dsh-deps { display: flex; flex-direction: column; min-height: 100%; position: relative; color: var(--dsh-text-primary, #e5e7eb); }
.dsh-deps-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 4px 0 12px; }
.dsh-deps-head h2 { margin: 0; font-size: 16px; }
.dsh-deps-meta { margin: 4px 0 0; color: var(--dsh-text-secondary, #94a3b8); font-size: 12px; }
.dsh-deps button { font: inherit; color: inherit; background: transparent; border: 1px solid var(--dsh-border, #334155); border-radius: 6px; padding: 4px 10px; cursor: pointer; }
.dsh-deps button:disabled { opacity: 0.55; cursor: not-allowed; }
.dsh-deps button:focus-visible, .dsh-deps input:focus-visible, .dsh-deps a:focus-visible { outline: 2px solid var(--dsh-focus, #7dd3fc); outline-offset: 2px; }
.dsh-deps-scroll { flex: 1 1 auto; overflow: auto; padding-right: 4px; }
.dsh-deps-group { margin: 0 0 18px; }
.dsh-deps-group h3 { margin: 0 0 8px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--dsh-text-secondary, #94a3b8); }
.dsh-deps-rows { display: flex; flex-direction: column; gap: 8px; }
.dsh-deps-row { border: 1px solid var(--dsh-border, #334155); border-radius: 8px; padding: 8px 10px; background: var(--dsh-surface, #0b1220); }
.dsh-deps-rowhead { display: grid; grid-template-columns: auto 1fr; gap: 8px; align-items: start; }
.dsh-deps-check { margin-top: 6px; width: 16px; height: 16px; }
.dsh-deps-disclosure { display: flex; flex-wrap: wrap; gap: 8px; align-items: baseline; text-align: left; border: 0; padding: 2px; }
.dsh-deps-name { font-weight: 600; }
.dsh-deps-state { font-size: 12px; padding: 0 6px; border: 1px solid var(--dsh-border, #334155); border-radius: 999px; }
.dsh-deps-state[data-state="update"] { border-style: dashed; }
.dsh-deps-summary { color: var(--dsh-text-secondary, #94a3b8); font-size: 12px; }
.dsh-deps-detail { margin: 6px 0 0; color: var(--dsh-text-secondary, #cbd5e1); font-size: 12px; }
.dsh-deps-presence, .dsh-deps-reason { margin: 4px 0 0; font-size: 12px; color: var(--dsh-text-secondary, #94a3b8); }
.dsh-deps-expanded { margin-top: 8px; border-top: 1px solid var(--dsh-border, #334155); padding-top: 8px; }
.dsh-deps-expanded dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; margin: 0; font-size: 12px; }
.dsh-deps-expanded dt { color: var(--dsh-text-secondary, #94a3b8); }
.dsh-deps-expanded dd { margin: 0; }
.dsh-deps-expanded code { overflow-wrap: anywhere; }
.dsh-deps-expanded ul { margin: 0; padding-left: 18px; }
.dsh-deps-assess { margin-top: 8px; }
.dsh-deps-footer { position: sticky; bottom: 0; display: flex; justify-content: space-between; gap: 12px; align-items: flex-end; padding: 10px 0 4px; background: var(--dsh-bg, #0f172a); border-top: 1px solid var(--dsh-border, #334155); }
.dsh-deps-footer-meta p { margin: 0; font-size: 12px; }
.dsh-deps-footer-reason, .dsh-deps-notice { color: var(--dsh-text-secondary, #94a3b8); }
.dsh-deps-handoff { color: var(--dsh-success, #86efac); }
.dsh-deps-footer-actions { display: flex; gap: 8px; }
.dsh-deps-primary { border-color: var(--dsh-accent, #38bdf8); }
.dsh-deps-banner { margin: 0 0 10px; padding: 8px 10px; border: 1px dashed var(--dsh-warning, #fbbf24); border-radius: 6px; font-size: 12px; }
.dsh-deps-banner p { margin: 0 0 6px; }
.dsh-deps-dialog { position: fixed; inset: auto 10% 8% 10%; z-index: 20; max-height: 70vh; overflow: auto; background: var(--dsh-surface, #0b1220); border: 1px solid var(--dsh-border, #475569); border-radius: 10px; padding: 14px 16px; box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5); }
.dsh-deps-dialog h3 { margin: 0 0 8px; font-size: 14px; }
.dsh-deps-plan { white-space: pre-wrap; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; background: var(--dsh-bg, #0f172a); padding: 10px; border-radius: 6px; overflow: auto; }
.dsh-deps-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; }
.dsh-deps-preview { margin: 8px 0; border: 1px solid var(--dsh-border, #334155); border-radius: 8px; padding: 8px 10px; }
.dsh-deps-preview-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dsh-deps-preview-head h3 { margin: 0; font-size: 13px; }
.dsh-deps-state { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; padding: 12px 0; }
.dsh-deps-state p { margin: 0; }
`
