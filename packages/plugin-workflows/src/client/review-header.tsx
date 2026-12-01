import {
  Button,
  IconChecklistOutlineRegular,
  IconChevronDownOutlineRegular,
  IconCloseOutlineRegular,
  MenuSurface,
  StateDot,
  Tooltip,
  useDismissOnOutsidePointer,
} from '@deepseek-ai/dsh-client-ui-primitives'
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import {
  dismissedFromStorageEvent,
  migrateDismissed,
  publishDismissed,
  readDismissed,
  subscribeDismissed,
} from './review-dismissed.ts'
import { useReviewFeed } from './review-mark.tsx'
import {
  orderReviews,
  reviewFocusIndex,
  reviewRowView,
  reviewSignature,
  reviewTabIndex,
  reviewTriggerView,
  visibleReviews,
} from './review-panel-view.ts'
import { cancelReview, type ReviewEntry } from './review-store.ts'

/**
 * The session header's review panel, patterned on the shell's subagent count
 * and background-job list: one 28px text-only trigger (the shell's ongoing
 * spinner while a review runs, otherwise a static review glyph) opens a
 * fixed-position panel. Rows are newest-first and two lines tall, a status chip names the
 * running/waiting state or the settled verdict, the chevron expands the verdict
 * summary or the running input prompt, and the owner can dismiss one row or
 * clear the finished tail. Dismissals are remembered by run id plus status, so
 * a review that settles again after being cleared reappears.
 */

/** The `conversation.session.header.actions` occupant. */
export function ReviewHeader(props: {
  readonly sessionId?: string
  readonly t: (key: string) => string
}): ReactNode {
  // The header marks its session active, so the shared bounded read reserves
  // its place even when a sidebar row already subscribed the same session.
  const entries = useReviewFeed(props.sessionId, { active: true })
  return <ReviewsControl entries={entries} t={props.t} />
}

/** The panel's pure-ish shell: explicit entries keep it testable without a poll. */
export function ReviewsControl(props: {
  readonly entries: readonly ReviewEntry[]
  readonly t: (key: string) => string
}): ReactNode {
  const { t } = props
  const [open, setOpen] = useState(false)
  const [expandedKey, setExpandedKey] = useState<string | undefined>(undefined)
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set(readDismissed()))
  const [copiedKey, setCopiedKey] = useState<string | undefined>(undefined)
  const [placement, setPlacement] = useState<
    { top: number; left: number; width: number; maxHeight: number } | undefined
  >(undefined)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  /** Where focus goes when the seat itself disappears with its last row. */
  const pendingFocusRef = useRef<HTMLElement | null>(null)
  /** The latest entries for the once-mounted dismissal sync. */
  const entriesRef = useRef<readonly ReviewEntry[]>(props.entries)
  entriesRef.current = props.entries
  const activityId = useId()
  const panelId = `${activityId}-panel`

  const view = reviewTriggerView(props.entries, dismissed, t)
  // One header per group, like the background-jobs panel: live, due, finished.
  const rank = (entry: (typeof props.entries)[number]): number =>
    entry.state === 'settled' ? 2 : entry.state === 'due' ? 1 : 0
  const rows = [...orderReviews(visibleReviews(props.entries, dismissed))].sort(
    (a, b) => rank(a) - rank(b),
  )
  const finished = rows.filter((entry) => entry.state === 'settled')
  // Every settled row the feed carries: their old dismissals must survive the cap.
  const settledSignatures = new Set(
    props.entries
      .filter((entry) => entry.state === 'settled')
      .map((entry) => reviewSignature(entry)),
  )

  const changeOpen = useCallback((next: boolean): void => {
    if (!next) {
      hoverOpenedRef.current = false
      focusOnOpenRef.current = false
    }
    setOpen(next)
    if (!next) setExpandedKey(undefined)
  }, [])

  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /** The pointer opened the panel, so the click that follows must not close it. */
  const hoverOpenedRef = useRef(false)
  /** A keyboard open moves focus to the first control; a pointer open keeps the dialog. */
  const focusOnOpenRef = useRef(false)
  const hoverOpen = (): void => {
    clearTimeout(closeTimerRef.current)
    if (!open) {
      hoverOpenedRef.current = true
      changeOpen(true)
    }
  }
  const hoverClose = (): void => {
    clearTimeout(closeTimerRef.current)
    closeTimerRef.current = setTimeout(() => {
      const menu = menuRef.current
      const active = typeof document === 'undefined' ? null : document.activeElement
      if (menu !== null && active !== null && menu.contains(active)) return
      changeOpen(false)
    }, 200)
  }
  const groupOf = (entry: (typeof rows)[number]): 'live' | 'due' | 'finished' =>
    entry.state === 'settled' ? 'finished' : entry.state === 'due' ? 'due' : 'live'
  const liveCount = rows.filter((entry) => groupOf(entry) === 'live').length
  const dueCount = rows.filter((entry) => groupOf(entry) === 'due').length
  const finishedCount = rows.filter((entry) => groupOf(entry) === 'finished').length
  const [foldedFinished, setFoldedFinished] = useState(false)

  // Another mounted header control (or another tab) applies the same merged set.
  useEffect(() => {
    const apply = (next: readonly string[]): void => {
      const set = new Set(next)
      // A synchronized dismissal that removes the last visible row unmounts the
      // panel and its trigger under the keyboard: capture a survivor first.
      const menu = menuRef.current
      const active = typeof document === 'undefined' ? null : document.activeElement
      if (
        menu !== null &&
        active !== null &&
        menu.contains(active) &&
        visibleReviews(entriesRef.current, set).length === 0
      ) {
        pendingFocusRef.current = survivingHeaderControl(triggerRef.current, menu) ?? null
      }
      setDismissed(set)
    }
    const unsubscribe = subscribeDismissed(apply)
    const onStorage = (event: StorageEvent): void => {
      const next = dismissedFromStorageEvent(event)
      if (next !== undefined) apply(next)
    }
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)
    return () => {
      unsubscribe()
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
    }
  }, [])

  // A legacy unitless settled dismissal identifies one unit only while this run
  // has a single settlement of that verdict; persist that unit before a second
  // phase arrives, so the next poll cannot resurrect the dismissed row.
  useEffect(() => {
    for (const entry of props.entries) {
      if (entry.state !== 'settled') continue
      const legacy = `${entry.runId ?? ''}|settled|${entry.verdict}`
      if (!dismissed.has(legacy)) continue
      const same = props.entries.filter(
        (other) =>
          other.state === 'settled' &&
          other.runId === entry.runId &&
          other.verdict === entry.verdict,
      )
      if (same.length === 1) migrateDismissed(legacy, reviewSignature(entry))
    }
  }, [dismissed, props.entries])

  useDismissOnOutsidePointer(rootRef, open, changeOpen, menuRef)

  /** Explicit viewport placement: the host header cannot rely on CSS anchors. */
  const measure = useCallback((): void => {
    if (typeof document === 'undefined') return
    const trigger = triggerRef.current
    if (trigger === null) return
    const rect = trigger.getBoundingClientRect()
    const root = document.documentElement
    const viewportWidth = root?.clientWidth ?? 1024
    const viewportHeight = root?.clientHeight ?? 768
    const margin = 8
    const width = Math.min(460, Math.max(240, viewportWidth - margin * 2))
    const left = Math.min(
      Math.max(margin, rect.right - width),
      Math.max(margin, viewportWidth - width - margin),
    )
    const below = rect.bottom + 5
    const above = rect.top - 5
    const roomBelow = viewportHeight - below - margin
    const roomAbove = above - margin
    const menuHeight = Math.min(480, viewportHeight - margin * 2)
    const preferBelow = roomBelow >= Math.min(240, roomAbove) || roomAbove < 160
    // A preferred side with no room opens a zero-height (or 2px) panel on a
    // short viewport: take the side that actually fits, or the roomier one.
    const placeBelow =
      roomBelow >= 160
        ? preferBelow || roomAbove < 160
        : roomAbove >= 160
          ? false
          : roomBelow >= roomAbove
    const maxHeight = Math.max(0, Math.min(menuHeight, placeBelow ? roomBelow : roomAbove))
    const top = Math.max(
      margin,
      Math.min(placeBelow ? below : above - maxHeight, viewportHeight - margin - maxHeight),
    )
    setPlacement({ top, left, width, maxHeight })
  }, [])

  useEffect(() => {
    if (!open) return
    measure()
  }, [open, measure])

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined
    const update = (): void => measure()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, measure])

  // Opening and every row-set change keep focus inside the panel; the dialog
  // itself takes it so a fresh open never paints a row focus ring.
  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const menu = menuRef.current
    if (menu === null) return
    if (!focusOnOpenRef.current) return
    const active = document.activeElement
    if (active !== null && menu.contains(active)) return
    const first = focusableButtons(menu)[0]
    ;(first ?? menu).focus()
  }, [open, rows.length, placement])

  // Escape works from the whole page (a click-opened panel keeps focus in the
  // header) and returns focus to the trigger; the panel's Tab cycle stays inside.
  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      changeOpen(false)
      queueMicrotask(() => triggerRef.current?.focus())
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, changeOpen])

  // An expanded row that left the list (dismissed or cleared) folds its detail.
  useEffect(() => {
    if (expandedKey !== undefined && !rows.some((entry) => entryKey(entry) === expandedKey)) {
      setExpandedKey(undefined)
    }
  }, [rows, expandedKey])

  // The seat hides with its last visible review; a stale open state must not
  // pop the panel back when a new review arrives.
  useEffect(() => {
    if (view.count === 0 && open) changeOpen(false)
  }, [view.count, open, changeOpen])

  // Clearing the last row removes the seat and its dialog; focus moves to the
  // nearest control the session header still renders.
  useEffect(() => {
    if (view.count !== 0) {
      pendingFocusRef.current = null
      return
    }
    const target = pendingFocusRef.current
    pendingFocusRef.current = null
    target?.focus()
  }, [view.count])

  const dismiss = (entry: ReviewEntry): void => {
    const next = new Set(dismissed)
    next.add(reviewSignature(entry))
    if (rows.length === 1 && rows[0] === entry) {
      pendingFocusRef.current = survivingHeaderControl(triggerRef.current, menuRef.current) ?? null
    }
    publishDismissed(next, settledSignatures)
  }

  const clearFinished = (): void => {
    const next = new Set(dismissed)
    for (const entry of finished) next.add(reviewSignature(entry))
    if (finished.length === rows.length) {
      pendingFocusRef.current = survivingHeaderControl(triggerRef.current, menuRef.current) ?? null
    }
    publishDismissed(next, settledSignatures)
  }

  const copyPrompt = (text: string, key: string): void => {
    try {
      const clipboard =
        typeof navigator === 'undefined'
          ? undefined
          : (navigator.clipboard as Clipboard | undefined)
      if (clipboard === undefined) return
      void clipboard.writeText(text).then(
        () => setCopiedKey(key),
        () => undefined,
      )
    } catch {
      // The copy action is optional; the prompt stays readable and selectable.
    }
  }

  /** Buttons that can actually take focus: hidden detail controls are excluded. */
  const focusableButtons = (menu: HTMLElement): HTMLElement[] =>
    [...menu.querySelectorAll<HTMLElement>('button:not(:disabled)')].filter(isFocusable)

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      changeOpen(false)
      triggerRef.current?.focus()
      return
    }
    const menu = menuRef.current
    if (menu === null || typeof document === 'undefined') return
    const focusables = focusableButtons(menu)
    if (event.key === 'Tab') {
      if (focusables.length === 0) {
        event.preventDefault()
        menu.focus()
        return
      }
      const current = focusables.indexOf(document.activeElement as HTMLElement)
      const next = reviewTabIndex(event.shiftKey, current, focusables.length)
      if (next !== undefined) {
        event.preventDefault()
        focusables[next]?.focus()
      }
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const rowButtons = [...menu.querySelectorAll<HTMLElement>('[data-review-row]')]
    const current = rowButtons.indexOf(document.activeElement as HTMLElement)
    const next = reviewFocusIndex(event.key, current, rowButtons.length)
    if (next === undefined) return
    event.preventDefault()
    rowButtons[next]?.focus()
  }

  const statusDot = (entry: ReviewEntry): ReactNode => {
    const row = reviewRowView(entry, t)
    return <span className="dsh-wf-reviews-dot" data-status={row.status} aria-hidden="true" />
  }

  return view.count === 0 ? null : (
    <div
      className="dsh-wf-reviews"
      ref={rootRef}
      onPointerEnter={hoverOpen}
      onPointerLeave={hoverClose}
    >
      <style>{PANEL_CSS}</style>
      <Tooltip label={view.label} disabled={open} delayMs={500} portal side="bottom">
        <Button
          ref={triggerRef}
          type="button"
          className="dsh-wf-reviews-trigger"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          aria-label={view.label}
          aria-describedby={view.spinner ? activityId : undefined}
          onClick={() => {
            focusOnOpenRef.current = true
            if (open && hoverOpenedRef.current) {
              // A click confirms the hover-opened panel: move focus into it now,
              // since the opening effect's dependencies do not change.
              hoverOpenedRef.current = false
              focusOnOpenRef.current = true
              const menu = menuRef.current
              if (menu !== null) (focusableButtons(menu)[0] ?? menu).focus()
              return
            }
            changeOpen(!open)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              // Keyboard activation is handled here so the panel is guaranteed
              // to open instead of relying on the synthesized click.
              event.preventDefault()
              focusOnOpenRef.current = true
              changeOpen(!open)
              return
            }
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              // The opening effect focuses the first visible enabled control, so
              // ArrowDown routes through it rather than jumping to a row.
              focusOnOpenRef.current = true
              changeOpen(true)
              return
            }
            if (event.key !== 'Tab' || !open) return
            const menu = menuRef.current
            if (menu === null) return
            const focusables = focusableButtons(menu)
            event.preventDefault()
            if (focusables.length === 0) {
              menu.focus()
              return
            }
            const target = event.shiftKey ? focusables[focusables.length - 1] : focusables[0]
            target?.focus()
          }}
        >
          <span className="dsh-wf-reviews-activity" aria-hidden="true">
            <IconChecklistOutlineRegular
              size={14}
              className={view.spinner ? 'dsh-wf-reviews-compact-icon' : undefined}
            />
            {view.spinner ? <StateDot state="ongoing" className="dsh-wf-reviews-live-dot" /> : null}
          </span>
          <span className="dsh-wf-reviews-count">{view.text}</span>
        </Button>
      </Tooltip>
      {view.spinner ? (
        <span id={activityId} hidden>
          {view.starting > 0 ? t('panel.status.starting') : t('panel.status.running')}
        </span>
      ) : null}
      {open && placement !== undefined && typeof document !== 'undefined'
        ? createPortal(
            <MenuSurface
              ref={menuRef}
              className="dsh-wf-reviews-menu"
              style={{
                top: placement.top,
                left: placement.left,
                width: placement.width,
                maxHeight: placement.maxHeight,
              }}
              role="dialog"
              tabIndex={-1}
              aria-label={t('panel.aria')}
              onKeyDown={onMenuKeyDown}
              onPointerEnter={() => {
                hoverOpenedRef.current = false
                hoverOpen()
              }}
              onPointerLeave={hoverClose}
              data-workflows-reviews-panel=""
            >
              <ul id={panelId} className="dsh-wf-reviews-body" aria-label={t('panel.listAria')}>
                {rows.length === 0 ? (
                  <li className="dsh-wf-reviews-empty">{t('panel.empty')}</li>
                ) : (
                  rows.flatMap((entry, index) => {
                    const key = entryKey(entry)
                    const row = reviewRowView(entry, t)
                    const expanded = expandedKey === key
                    const detailId = `${panelId}-${String(index)}`
                    const previous = index === 0 ? undefined : rows[index - 1]
                    const group =
                      previous === undefined || groupOf(previous) !== groupOf(entry)
                        ? groupOf(entry)
                        : undefined
                    return [
                      group === undefined ? null : (
                        <li className="dsh-wf-reviews-group" key={`${key}-group`}>
                          {group === 'finished' ? (
                            <Button
                              type="button"
                              className="dsh-wf-reviews-fold"
                              aria-expanded={!foldedFinished}
                              aria-label={t('panel.group.finished')}
                              onClick={() => setFoldedFinished(!foldedFinished)}
                            >
                              <IconChevronDownOutlineRegular
                                size={12}
                                className={
                                  foldedFinished
                                    ? 'dsh-wf-reviews-chevron'
                                    : 'dsh-wf-reviews-chevron dsh-wf-reviews-chevron-open'
                                }
                              />
                            </Button>
                          ) : null}
                          <span>
                            {group === 'live'
                              ? t('panel.group.live')
                              : group === 'due'
                                ? t('panel.group.due')
                                : t('panel.group.finished')}
                          </span>
                          <span className="dsh-wf-reviews-group-count">
                            {group === 'live'
                              ? liveCount
                              : group === 'due'
                                ? dueCount
                                : finishedCount}
                          </span>
                          {group === 'finished' ? (
                            <Button
                              type="button"
                              className="dsh-wf-reviews-clear"
                              onClick={clearFinished}
                            >
                              {t('panel.clear')}
                            </Button>
                          ) : null}
                        </li>
                      ),
                      ...(foldedFinished && groupOf(entry) === 'finished'
                        ? []
                        : [
                            <li className="dsh-wf-reviews-item" key={key}>
                              <div className="dsh-wf-reviews-row-line">
                                <Button
                                  type="button"
                                  className="dsh-wf-reviews-row"
                                  data-review-row=""
                                  aria-expanded={expanded}
                                  aria-controls={detailId}
                                  onClick={() => {
                                    hoverOpenedRef.current = false
                                    const next = expanded ? undefined : key
                                    setExpandedKey(next)
                                    // Move focus into the opened detail so the row
                                    // keeps no focus ring while it is expanded.
                                    if (next !== undefined) {
                                      queueMicrotask(() => {
                                        const menu = menuRef.current
                                        if (menu === null) return
                                        for (const detail of menu.querySelectorAll<HTMLElement>(
                                          '.dsh-wf-reviews-detail',
                                        )) {
                                          if (detail.hasAttribute('hidden')) continue
                                          detail.focus()
                                          return
                                        }
                                      })
                                    }
                                  }}
                                >
                                  {statusDot(entry)}
                                  <span className="dsh-wf-reviews-main">
                                    <span className="dsh-wf-reviews-title" title={row.title}>
                                      {row.title}
                                    </span>
                                    <span
                                      className="dsh-wf-reviews-secondary"
                                      title={row.secondary}
                                    >
                                      {row.secondary}
                                    </span>
                                  </span>
                                  <IconChevronDownOutlineRegular
                                    size={12}
                                    className={
                                      expanded
                                        ? 'dsh-wf-reviews-chevron dsh-wf-reviews-chevron-open'
                                        : 'dsh-wf-reviews-chevron'
                                    }
                                  />
                                </Button>
                                {entry.state === 'settled' || entry.state === 'due' ? null : (
                                  <Button
                                    type="button"
                                    className="dsh-wf-reviews-stop"
                                    aria-label={`${t('panel.stop')}: ${row.title}`}
                                    title={t('panel.stop')}
                                    onClick={() => {
                                      const runId = entry.runId
                                      if (runId === undefined) return
                                      const session =
                                        typeof entry.session === 'string'
                                          ? entry.session
                                          : undefined
                                      void cancelReview(runId, session).catch(() => undefined)
                                    }}
                                  >
                                    <span className="dsh-wf-reviews-stop-icon" aria-hidden="true" />
                                  </Button>
                                )}
                                <Button
                                  type="button"
                                  className="dsh-wf-reviews-dismiss"
                                  aria-label={`${t('panel.dismiss')}: ${row.title}`}
                                  title={t('panel.dismiss')}
                                  onClick={() => dismiss(entry)}
                                >
                                  <IconCloseOutlineRegular size={12} />
                                </Button>
                              </div>
                              <section
                                id={detailId}
                                className="dsh-wf-reviews-detail"
                                aria-label={row.title}
                                hidden={!expanded}
                                tabIndex={-1}
                              >
                                {row.summary === undefined ? null : (
                                  <p className="dsh-wf-reviews-summary">{row.summary}</p>
                                )}
                                {row.classes === undefined ? null : (
                                  <p className="dsh-wf-reviews-classes">{row.classes}</p>
                                )}
                                {entry.state === 'settled' ? null : entry.state === 'due' ? (
                                  <>
                                    <div className="dsh-wf-reviews-prompt-head">
                                      <span>{t('panel.startCommand')}</span>
                                      <Button
                                        type="button"
                                        className="dsh-wf-reviews-copy"
                                        onClick={() => copyPrompt(row.command ?? '', key)}
                                      >
                                        {copiedKey === key ? t('panel.copied') : t('panel.copy')}
                                      </Button>
                                    </div>
                                    <pre className="dsh-wf-reviews-prompt">{row.command}</pre>
                                  </>
                                ) : (
                                  <>
                                    <div className="dsh-wf-reviews-prompt-head">
                                      <span>{t('panel.prompt')}</span>
                                      {row.prompt === undefined ? null : (
                                        <Button
                                          type="button"
                                          className="dsh-wf-reviews-copy"
                                          onClick={() => copyPrompt(row.prompt ?? '', key)}
                                        >
                                          {copiedKey === key ? t('panel.copied') : t('panel.copy')}
                                        </Button>
                                      )}
                                    </div>
                                    <pre className="dsh-wf-reviews-prompt">
                                      {row.prompt ?? t('panel.promptPending')}
                                    </pre>
                                  </>
                                )}
                              </section>
                            </li>,
                          ]),
                    ]
                  })
                )}
              </ul>
            </MenuSurface>,
            document.body,
          )
        : null}
    </div>
  )
}

function entryKey(entry: ReviewEntry): string {
  if (entry.state === 'due') {
    return `due:${entry.session}:${entry.change}:${entry.definition}:${entry.unit}:${entry.unitKey ?? entry.label ?? ''}`
  }
  return entry.runId === undefined
    ? `${entry.session}:${entry.change}:${entry.definition}:${String(entry.attempt)}`
    : `${entry.runId}:${entry.unit}`
}

/** A control can take focus when it has a layout box and is not hidden by style. */
function isFocusable(control: HTMLElement): boolean {
  if (control.offsetParent === null && control.getClientRects().length === 0) return false
  try {
    return getComputedStyle(control).visibility !== 'hidden'
  } catch {
    return true
  }
}

/**
 * The closest control the session header still renders when the seat unmounts:
 * the next control after the seat, else the previous one, skipping the open
 * panel whose controls go away with the seat.
 */
function survivingHeaderControl(
  trigger: HTMLElement | null,
  menu: HTMLElement | null,
): HTMLElement | undefined {
  let container = trigger?.parentElement ?? null
  while (container !== null) {
    const controls = [...container.querySelectorAll<HTMLElement>('button:not(:disabled)')]
    const usable = new Set(
      controls.filter(
        (control) =>
          control !== trigger && menu?.contains(control) !== true && isFocusable(control),
      ),
    )
    const index = trigger === null ? -1 : controls.indexOf(trigger)
    if (index >= 0) {
      for (let at = index + 1; at < controls.length; at += 1) {
        const control = controls[at]
        if (control !== undefined && usable.has(control)) return control
      }
      for (let at = index - 1; at >= 0; at -= 1) {
        const control = controls[at]
        if (control !== undefined && usable.has(control)) return control
      }
    } else {
      for (const control of controls) if (usable.has(control)) return control
    }
    container = container.parentElement
  }
  return undefined
}

const PANEL_CSS = `
.dsh-wf-reviews { position: relative; display: inline-flex; align-items: center; }
.dsh-wf-reviews-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  box-sizing: border-box;
  height: 28px;
  min-height: 28px;
  padding: 3px 2px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.dsh-wf-reviews-trigger:focus-visible { color: var(--dsw-alias-label-secondary); background: transparent; }
@media (hover: hover) {
  .dsh-wf-reviews-trigger:hover { color: var(--dsw-alias-label-secondary); background: transparent; }
}
.dsh-wf-reviews-activity {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
}
.dsh-wf-reviews-trigger .dsh-wf-reviews-compact-icon { display: none; }
.dsh-wf-reviews-count { font-variant-numeric: tabular-nums; white-space: nowrap; }
@container (max-width: 460px) {
  /* The count stays visible at every width; the trigger sizes to its contents. */
  .dsh-wf-reviews-trigger {
    box-sizing: border-box;
    width: auto;
    min-width: 28px;
    height: 28px;
    justify-content: center;
    color: var(--dsw-alias-label-secondary);
  }
  .dsh-wf-reviews-trigger .dsh-wf-reviews-activity,
  .dsh-wf-reviews-trigger .dsh-wf-reviews-activity > svg { width: 15px; height: 15px; }
  .dsh-wf-reviews-trigger:active { background: var(--dsw-alias-interactive-bg-active); }
  @media (hover: hover) {
    .dsh-wf-reviews-trigger:hover {
      color: var(--dsw-alias-label-secondary);
      background: var(--dsw-alias-interactive-bg-hover);
    }
  }
}
.dsh-wf-reviews-menu {
  position: fixed;
  z-index: 1000;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  max-width: calc(100vw - 16px);
  overflow: hidden;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  box-shadow: var(--dsw-elevation-prominent);
  min-height: 0;
  margin: 0;
}
.dsh-wf-reviews-body {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-height: 0;
  margin: 0;
  padding: 4px;
  overflow-y: auto;
  overflow-x: hidden;
  list-style: none;
}
.dsh-wf-reviews-empty { padding: 16px 10px; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.dsh-wf-reviews-item { display: flex; flex-direction: column; }
.dsh-wf-reviews-row-line { display: flex; align-items: stretch; gap: 2px; }
.dsh-wf-reviews-row {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 8px;
  box-sizing: border-box;
  width: 100%;
  min-height: 40px;
  padding: 4px 8px 4px 12px;
  border: 0;
  border-radius: var(--dsw-radius-md);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 17px;
  text-align: left;
  cursor: pointer;
}
.dsh-wf-reviews-row:focus-visible { background: var(--dsw-alias-fill-l1); }
@media (hover: hover) { .dsh-wf-reviews-row:hover { background: var(--dsw-alias-fill-l1); } }
.dsh-wf-reviews-main { display: flex; flex: 1; flex-direction: column; gap: 1px; min-width: 0; }
.dsh-wf-reviews-title {
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  font-weight: 400;
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-wf-reviews-secondary {
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 15px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-wf-reviews-chip {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-fill-l2);
  color: var(--dsw-alias-label-secondary);
  font-size: 10px;
  line-height: 16px;
  white-space: nowrap;
}
 .dsh-wf-reviews-dot {
  width: 6px;
  height: 6px;
  flex: none;
  margin: 0 7px;
  border-radius: 999px;
  background: currentColor;
  color: var(--dsw-alias-state-success-primary);
}
 .dsh-wf-reviews-dot[data-status='running'],
.dsh-wf-reviews-dot[data-status='starting'] {
  color: var(--dsw-alias-state-business-primary);
}
.dsh-wf-reviews-dot[data-status='waiting'] {
  background: transparent;
  box-shadow: inset 0 0 0 1.5px currentColor;
  color: var(--dsw-alias-label-tertiary);
}
.dsh-wf-reviews-dot[data-status='due'] { color: var(--dsw-alias-state-warn-primary); }
.dsh-wf-reviews-dot[data-status='FINDINGS'] { color: var(--dsw-alias-state-warn-primary); }
.dsh-wf-reviews-dot[data-status='ERROR'] { color: var(--dsw-alias-state-error-primary); }

.dsh-wf-reviews-group {
  display: flex;
  align-items: center;
  gap: 8px;
  box-sizing: border-box;
  padding: 8px 8px 3px 12px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 16px;
}
.dsh-wf-reviews-group-count { color: var(--dsw-alias-label-tertiary); }
.dsh-wf-reviews-group .dsh-wf-reviews-clear { margin-left: auto; }
.dsh-wf-reviews-fold {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}
.dsh-wf-reviews-stop {
  display: inline-flex;
  flex: none;
  align-items: center;
  align-self: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}
.dsh-wf-reviews-stop-icon {
  width: 9px;
  height: 9px;
  border-radius: 2px;
  background: currentColor;
}
.dsh-wf-reviews-stop:focus-visible { background: var(--dsw-alias-fill-l1); color: var(--dsw-alias-label-primary); }
@media (hover: hover) { .dsh-wf-reviews-stop:hover { background: var(--dsw-alias-fill-l1); color: var(--dsw-alias-label-primary); } }
.dsh-wf-reviews-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  transform: rotate(-90deg);
  transition: transform 120ms ease;
}
.dsh-wf-reviews-chevron-open { transform: none; }
.dsh-wf-reviews-dismiss {
  display: inline-flex;
  flex: none;
  align-items: center;
  align-self: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}
.dsh-wf-reviews-dismiss:focus-visible { background: var(--dsw-alias-fill-l1); color: var(--dsw-alias-label-primary); }
@media (hover: hover) { .dsh-wf-reviews-dismiss:hover { background: var(--dsw-alias-fill-l1); color: var(--dsw-alias-label-primary); } }
.dsh-wf-reviews-detail { margin: 0 8px 8px; padding-left: 40px; box-sizing: border-box; }
.dsh-wf-reviews-summary { margin: 0 0 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dsh-wf-reviews-classes { margin: 0 0 4px; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
.dsh-wf-reviews-prompt-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
}
.dsh-wf-reviews-copy {
  padding: 2px 5px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
  cursor: pointer;
}
.dsh-wf-reviews-copy:focus-visible { background: var(--dsw-alias-fill-l1); color: var(--dsw-alias-label-secondary); }
@media (hover: hover) { .dsh-wf-reviews-copy:hover { background: var(--dsw-alias-fill-l1); color: var(--dsw-alias-label-secondary); } }
.dsh-wf-reviews-prompt {
  max-height: 200px;
  margin: 0;
  padding: 8px;
  overflow: auto;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-fill-l1);
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsw-font-mono);
  font-size: 11px;
  line-height: 16px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.dsh-wf-reviews-footer {
  display: flex;
  justify-content: flex-end;
  padding: 4px 6px 2px;
  border-top: 0.5px solid var(--dsw-alias-border-l1);
}
.dsh-wf-reviews-clear {
  display: inline-flex;
  align-items: center;
  padding: 2px 4px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
  cursor: pointer;
}
.dsh-wf-reviews-clear:focus-visible { background: var(--dsw-alias-fill-l1); color: var(--dsw-alias-label-secondary); }
@media (hover: hover) { .dsh-wf-reviews-clear:hover { background: var(--dsw-alias-fill-l1); color: var(--dsw-alias-label-secondary); } }
@media (prefers-reduced-motion: reduce) {
  .dsh-wf-reviews-chevron { transition: none; }
}
`
