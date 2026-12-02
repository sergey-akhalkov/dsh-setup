/**
 * The Dependencies settings page: one purpose line, rows grouped by decision,
 * each row's name and id with a fixed status column and a quiet reason line, an
 * expandable detail per row, and a sticky footer with one secondary and one
 * primary action. The confirmation uses the house modal and writes the plan as
 * a composer draft; no colour carries a state and no control is hidden from the
 * keyboard.
 */

import { Button, Checkbox, Modal, Pill } from '@deepseek-ai/dsh-client-ui-primitives'
import { type ReactNode, useRef, useState } from 'react'
import type { PresenceFact } from '../host/check.ts'
import { validHttpsUrl } from '../host/version.ts'
import type { ComposerHandoff, DraftToken, HandoffAvailability } from './handoff.ts'
import {
  announcedCount,
  decisionDraft,
  defaultSelection,
  followUpsFor,
  GROUP_LABEL,
  groupedRows,
  isSelectable,
  primaryLabel,
  refreshCommand,
  refreshStep,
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
  const current = row.shape === 'presence' ? null : row.current
  return (
    <li
      className="dsh-deps-row"
      data-state={row.state}
      data-shape={row.shape}
      data-selected={props.selected}
    >
      <div className="dsh-deps-rowselect">
        {selectable ? (
          <Checkbox
            checked={props.selected}
            className="dsh-deps-check"
            label={t('row.select', { name: row.name })}
            onChange={props.onSelect}
          />
        ) : null}
      </div>
      <button
        type="button"
        className="dsh-deps-rowmain"
        aria-expanded={props.expanded}
        aria-controls={detailsId}
        onClick={props.onExpand}
      >
        <span className="dsh-deps-rowtext">
          <span className="dsh-deps-nameline">
            <span className="dsh-deps-name" title={row.name}>
              {row.name}
            </span>
            <code className="dsh-deps-id" title={row.id}>
              {row.id}
            </code>
          </span>
          <span className="dsh-deps-subline">
            {row.shape === 'presence' ? null : (
              <span className="dsh-deps-versions">
                {current === null ? null : (
                  <>
                    <span className="dsh-deps-version-label">
                      {row.shape === 'range' ? t('row.running') : t('row.pinned')}
                    </span>
                    <code title={current}>{current}</code>
                    {row.shape === 'range' || row.target === null ? null : (
                      <>
                        <span className="dsh-deps-arrow" aria-hidden="true">
                          →
                        </span>
                        <span className="dsh-deps-sr">{t('row.targetLabel')}</span>
                        <code title={row.target}>{row.target}</code>
                      </>
                    )}
                  </>
                )}
                {row.latest === null ? (
                  <span className="dsh-deps-latest dsh-deps-latest-missing">
                    {t('row.latestUnavailable')}
                  </span>
                ) : row.latest !== current && row.latest !== row.target ? (
                  <span className="dsh-deps-latest">
                    <span className="dsh-deps-version-label">{t('row.latest')}</span>
                    <code title={row.latest}>{row.latest}</code>
                  </span>
                ) : null}
              </span>
            )}
            {row.presence === null ? null : (
              <span className="dsh-deps-presence">
                {t('row.presence')}: {presenceText(row.presence, t)}
              </span>
            )}
            {selectable ? null : (
              <span className="dsh-deps-reason">
                {t('row.notSelectable')}: {nonSelectableReason(row, t)}
              </span>
            )}
          </span>
        </span>
        <span className="dsh-deps-statuscol">
          <Pill className={`dsh-deps-chip dsh-deps-chip-${row.state}`}>
            {t(STATE_LABEL[row.state])}
          </Pill>
        </span>
      </button>
      {props.expanded ? (
        <section className="dsh-deps-expanded" id={detailsId} aria-label={row.name}>
          <dl>
            <dt>{t('detail.result')}</dt>
            <dd>{row.detail}</dd>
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
            {followUpsFor(row).length === 0 ? null : (
              <>
                <dt>{t('detail.followUp')}</dt>
                <dd>
                  <ul>
                    {followUpsFor(row).map((step) => (
                      <li key={step}>{refreshStep(row, step)}</li>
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
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!props.availability.available}
                onClick={(event) => {
                  props.onAssess(event.currentTarget)
                }}
              >
                {t('row.assess')}
              </Button>
              {props.availability.available ? null : (
                <p role="status">{props.availability.reason}</p>
              )}
            </div>
          ) : null}
        </section>
      ) : null}
    </li>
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

/** The one confirmation step in the house modal; Escape and its close button cancel. */
function Confirmation(props: ConfirmationProps): ReactNode {
  const occupied = props.existingDraft !== ''
  return (
    <Modal
      open
      onClose={props.onCancel}
      title={props.title}
      closeLabel={props.t('confirm.cancel')}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={props.onCancel}>
            {props.t('confirm.cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            className="dsh-deps-primary"
            disabled={!props.availability.available}
            onClick={props.onConfirm}
          >
            {props.writeLabel}
          </Button>
        </>
      }
    >
      <pre className="dsh-deps-plan">{props.planText}</pre>
      <p>{occupied ? props.t('confirm.occupied') : props.t('confirm.empty')}</p>
      <p>{props.t('confirm.effects')}</p>
      {props.availability.available ? null : <p role="status">{props.availability.reason}</p>}
    </Modal>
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
  const unchecked = rows.filter((row) => row.state === 'could-not-check').length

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
        <p className="dsh-deps-state-title">{t('state.loading')}</p>
        <p className="dsh-deps-state-hint">{t('state.loadingNext')}</p>
      </div>
    )
  } else if (snapshot.data === null) {
    body = (
      <div className="dsh-deps-state" role="alert">
        <p className="dsh-deps-state-title">{t('state.error')}</p>
        {snapshot.error === null ? null : <p className="dsh-deps-state-hint">{snapshot.error}</p>}
        <Button type="button" variant="outline" size="sm" onClick={props.onCheck}>
          {t('action.retry')}
        </Button>
      </div>
    )
  } else if (rows.length === 0) {
    body = (
      <div className="dsh-deps-state" role="status">
        <p className="dsh-deps-state-title">{t('state.empty')}</p>
        <p className="dsh-deps-state-hint">{t('state.emptyNext')}</p>
      </div>
    )
  } else {
    body = groupedRows(rows).map((group) => (
      <section
        className="dsh-deps-group"
        key={group.group}
        aria-labelledby={`dsh-deps-group-${group.group}`}
      >
        <h3 id={`dsh-deps-group-${group.group}`} className="dsh-deps-grouphead">
          <span>{t(GROUP_LABEL[group.group])}</span>
          <span className="dsh-deps-count">{group.rows.length}</span>
        </h3>
        <ul className="dsh-deps-rows">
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
        </ul>
      </section>
    ))
  }

  const footerReason = !props.availability.available
    ? props.availability.reason
    : snapshot.data === null
      ? t(snapshot.checking ? 'reason.checking' : 'reason.noCheck')
      : count === 0
        ? t('reason.noSelection')
        : ''

  return (
    <div className="dsh-deps">
      <style>{PAGE_CSS}</style>
      <header className="dsh-deps-head">
        <div className="dsh-deps-heading">
          <h2>{t('title')}</h2>
          <p className="dsh-deps-purpose">{t('purpose')}</p>
          <p className="dsh-deps-meta" role="status">
            {meta}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          ref={checkButton}
          onClick={props.onCheck}
          disabled={checkDisabled}
        >
          {snapshot.checking ? t('action.checking') : t('action.check')}
        </Button>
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
      {snapshot.checking && snapshot.data !== null ? (
        <p className="dsh-deps-banner dsh-deps-banner-quiet" role="status">
          {t('state.rechecking')}
        </p>
      ) : null}
      {snapshot.data?.degraded === true ? (
        <div className="dsh-deps-banner dsh-deps-banner-alert" role="status">
          <p>{t('state.degraded')}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={props.onCheck}
            disabled={checkDisabled}
          >
            {t('action.retry')}
          </Button>
        </div>
      ) : null}
      {unchecked > 0 && snapshot.data !== null && snapshot.data.degraded === false ? (
        <p className="dsh-deps-banner dsh-deps-banner-quiet" role="status">
          {t(unchecked === 1 ? 'state.partialOne' : 'state.partial', { count: unchecked })}
        </p>
      ) : null}
      {snapshot.error !== null && snapshot.data !== null ? (
        <p className="dsh-deps-banner dsh-deps-banner-alert" role="alert">
          {snapshot.error}
        </p>
      ) : null}
      <div className="dsh-deps-scroll">{body}</div>
      {preview === null ? null : (
        <section className="dsh-deps-preview" aria-label={t('plan.preview')}>
          <div className="dsh-deps-preview-head">
            <h3>{t('plan.preview')}</h3>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                copyPlan(preview.text)
              }}
            >
              {t('plan.copy')}
            </Button>
          </div>
          <pre className="dsh-deps-plan">{preview.text}</pre>
        </section>
      )}
      <footer className="dsh-deps-footer">
        <div className="dsh-deps-footer-meta">
          <p className="dsh-deps-footer-count" role="status">
            {t('footer.selected', { count })}
          </p>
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
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={eligible === 0}
            onClick={() => {
              setSelectionState(selectAll(rows))
            }}
          >
            {t('action.selectAll')}
          </Button>
          <Button
            type="button"
            variant="primary"
            className="dsh-deps-primary"
            ref={primary}
            disabled={count === 0 || !props.availability.available || snapshot.data === null}
            onClick={openConfirmation}
          >
            {primaryLabel(count)}
          </Button>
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
.dsh-deps {
  --dsh-deps-status-width: 148px;
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 880px;
  margin: 0 auto;
  padding: 4px 0 16px;
  min-height: 100%;
  position: relative;
  container-type: inline-size;
  color: var(--dsw-alias-label-primary);
}
.dsh-deps :is(button, a, input):focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dsh-deps-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 4px 0 12px; }
.dsh-deps-heading { min-width: 0; }
.dsh-deps-head h2 { margin: 0; font-size: 18px; line-height: 26px; }
.dsh-deps-purpose { margin: 4px 0 0; max-width: 72ch; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 19px; }
.dsh-deps-meta { margin: 6px 0 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.dsh-deps-scroll { flex: 1 1 auto; overflow: auto; padding-right: 4px; }
.dsh-deps-group { margin: 0 0 20px; }
.dsh-deps-grouphead { display: flex; align-items: baseline; gap: 8px; margin: 0 0 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
.dsh-deps-count { display: inline-flex; align-items: center; justify-content: center; min-width: 20px; height: 18px; padding: 0 5px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 11px; font-weight: 500; letter-spacing: 0; }
.dsh-deps-rows { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; }
.dsh-deps-row { display: grid; grid-template-columns: 44px minmax(0, 1fr); align-items: stretch; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-bg-layer-1); }
.dsh-deps-row[data-selected="true"] { border-color: var(--dsw-alias-brand-primary); }
.dsh-deps-rowselect { grid-column: 1; grid-row: 1; display: flex; align-items: center; justify-content: center; min-height: 44px; }
.dsh-deps-check { min-width: 44px; min-height: 44px; justify-content: center; }
.dsh-deps-check span { position: absolute; width: 1px; height: 1px; overflow: hidden; white-space: nowrap; clip-path: inset(50%); }
.dsh-deps-rowmain { grid-column: 2; grid-row: 1; display: grid; grid-template-columns: minmax(0, 1fr) var(--dsh-deps-status-width); align-items: center; gap: 12px; min-height: 44px; padding: 9px 12px 9px 0; border: 0; border-radius: var(--dsw-radius-lg); background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.dsh-deps-rowmain:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dsh-deps-rowtext { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dsh-deps-nameline { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.dsh-deps-name { flex: 0 1 auto; min-width: 0; overflow: hidden; font-size: 14px; font-weight: 600; line-height: 20px; text-overflow: ellipsis; white-space: nowrap; }
.dsh-deps-id { flex: 0 1 auto; min-width: 0; overflow: hidden; color: var(--dsw-alias-label-tertiary); font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Consolas, monospace); font-size: 12px; line-height: 18px; text-overflow: ellipsis; white-space: nowrap; }
.dsh-deps-subline { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; min-width: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.dsh-deps-versions { display: inline-flex; align-items: baseline; gap: 4px; min-width: 0; color: var(--dsw-alias-label-secondary); }
.dsh-deps-versions code { max-width: 22ch; overflow: hidden; font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Consolas, monospace); text-overflow: ellipsis; white-space: nowrap; }
.dsh-deps-version-label { color: var(--dsw-alias-label-tertiary); font-size: 11px; font-weight: 500; letter-spacing: 0.02em; }
.dsh-deps-arrow { margin-left: 2px; color: var(--dsw-alias-label-tertiary); }
.dsh-deps-latest { display: inline-flex; align-items: baseline; gap: 4px; min-width: 0; }
.dsh-deps-latest-missing { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.dsh-deps-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; white-space: nowrap; clip-path: inset(50%); }
.dsh-deps-presence { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-deps-reason { min-width: 0; color: var(--dsw-alias-label-tertiary); font-weight: 400; }
.dsh-deps-statuscol { display: flex; align-items: center; justify-content: flex-end; min-width: 0; }
.dsh-deps-chip { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsh-deps-chip-update { color: var(--dsw-alias-brand-primary); }
.dsh-deps-chip-current, .dsh-deps-chip-installed { color: var(--dsw-alias-label-secondary); }
.dsh-deps-chip-decision, .dsh-deps-chip-needs-attention, .dsh-deps-chip-unpinned, .dsh-deps-chip-not-installed { background: var(--dsw-alias-state-warn-tertiary); color: var(--dsw-alias-state-warn-label); }
.dsh-deps-chip-could-not-check { color: var(--dsw-alias-label-tertiary); }
.dsh-deps-expanded { grid-column: 1 / -1; grid-row: 2; margin: 0 12px 10px; padding-top: 10px; border-top: 1px solid var(--dsw-alias-border-l2); font-size: 12px; line-height: 18px; }
.dsh-deps-expanded dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 14px; margin: 0; }
.dsh-deps-expanded dt { color: var(--dsw-alias-label-tertiary); }
.dsh-deps-expanded dd { margin: 0; min-width: 0; }
.dsh-deps-expanded code { overflow-wrap: anywhere; font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Consolas, monospace); }
.dsh-deps-expanded ul { margin: 0; padding-left: 18px; }
.dsh-deps-expanded a { color: var(--dsw-alias-link); overflow-wrap: anywhere; }
.dsh-deps-assess { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 10px; }
.dsh-deps-assess p { margin: 0; color: var(--dsw-alias-label-tertiary); }
.dsh-deps-state { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 32px 0; }
.dsh-deps-state p { margin: 0; }
.dsh-deps-state-title { font-size: 14px; font-weight: 600; }
.dsh-deps-state-hint { color: var(--dsw-alias-label-secondary); font-size: 13px; }
.dsh-deps-banner { margin: 0 0 10px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dsh-deps-banner p { margin: 0 0 6px; }
.dsh-deps-banner-quiet { color: var(--dsw-alias-label-tertiary); }
.dsh-deps-banner-alert { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-label); }
.dsh-deps-preview { margin: 8px 0 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-bg-layer-1); padding: 8px 10px; }
.dsh-deps-preview-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dsh-deps-preview-head h3 { margin: 0; font-size: 13px; }
.dsh-deps-plan { margin: 8px 0 0; padding: 10px; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Consolas, monospace); font-size: 12px; line-height: 18px; overflow: auto; white-space: pre-wrap; }
.dsh-deps-footer { position: sticky; bottom: 0; z-index: 1; display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; margin-top: 8px; padding: 10px 12px; border-top: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md) var(--dsw-radius-md) 0 0; background: var(--dsw-alias-bg-layer-1); }
.dsh-deps-footer-meta { min-width: 0; }
.dsh-deps-footer-meta p { margin: 0; }
.dsh-deps-footer-count { font-size: 13px; font-weight: 600; line-height: 20px; }
.dsh-deps-footer-reason, .dsh-deps-notice { margin-top: 2px; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.dsh-deps-handoff { margin-top: 2px; color: var(--dsw-alias-state-success-primary); font-size: 12px; line-height: 18px; }
.dsh-deps-footer-actions { display: flex; align-items: center; gap: 8px; flex: none; }
@container (width <= 560px) {
  .dsh-deps-head { flex-direction: column; }
  .dsh-deps-rowmain { grid-template-columns: minmax(0, 1fr); }
  .dsh-deps-statuscol { grid-column: 1; grid-row: 2; justify-content: flex-start; padding-bottom: 9px; }
  .dsh-deps-id { display: none; }
  .dsh-deps-footer { flex-direction: column; align-items: stretch; }
  .dsh-deps-footer-actions { justify-content: flex-end; }
}
@media (max-width: 560px) {
  .dsh-deps-head { flex-direction: column; }
  .dsh-deps-rowmain { grid-template-columns: minmax(0, 1fr); }
  .dsh-deps-statuscol { grid-column: 1; grid-row: 2; justify-content: flex-start; padding-bottom: 9px; }
  .dsh-deps-id { display: none; }
  .dsh-deps-footer { flex-direction: column; align-items: stretch; }
  .dsh-deps-footer-actions { justify-content: flex-end; }
}
`
