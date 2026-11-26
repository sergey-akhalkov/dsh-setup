/**
 * Worktrees panel: a right-sidebar tab with a `Worktrees` segment (the linked
 * checkouts, their status, and the delete action) and a `Report` segment (the
 * recent sweeps). It registers one tab type with a Start-page guide entry and
 * the `sidebar.right.pane.tab` body, gated on the right-sidebar services.
 */

import {
  Button,
  IconBranchOutlineRegular,
  StateDot,
  Tag,
  TextShimmer,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import {
  type Confirmation,
  type DeleteOutcome,
  DetailLoader,
  type DetailResponse,
  deleteWorktree,
  type ListResponse,
  type RepoFacts,
  type ReportFailure,
  type ReportRow,
  type ReportsResponse,
  ROOT_ADDRESS,
  requestList,
  requestReports,
  requestSweep,
  type SweepReport,
  statusTone,
  WORKTREES_ID,
  WORKTREES_KIND,
  type WorktreeRow,
} from './panel.ts'

/** Panel copy, registered into the Client locale registry. */
const NS = 'dsh-setup-worktrees-panel'

const EN: Record<string, string> = {
  title: 'Worktrees',
  'guide.title': 'Worktrees',
  'guide.description': 'Review and reclaim finished Git worktrees',
  'segment.label': 'Worktrees view',
  'segment.worktrees': 'Worktrees',
  'segment.report': 'Report',
  'actions.sweep': 'Sweep now',
  'actions.refresh': 'Refresh',
  'actions.delete': 'Delete',
  'actions.confirmDelete': 'Delete anyway',
  'actions.cancel': 'Cancel',
  'state.loading': 'Loading…',
  'state.refreshing': 'Updating…',
  'state.retry': 'Retry',
  'repo.base': 'base',
  'repo.scope': 'scope',
  'repo.sweepAt': 'sweep',
  'repo.primary': 'repository',
  'empty.title': 'No linked worktrees',
  'empty.body': 'Create one with git worktree add to see it here.',
  'report.emptyTitle': 'No sweeps yet',
  'report.emptyBody': 'A sweep runs at the configured time and on Sweep now.',
  'report.removed': 'Removed',
  'report.kept': 'Kept',
  'report.failed': 'Failed',
  'report.failure': 'The last report could not be written',
  'report.trigger': 'trigger',
  'row.created': 'created',
  'row.lastActivity': 'active',
  'row.branch': 'branch',
  'row.detached': 'detached',
  'row.reason': 'reason',
  'detail.commits': 'Commits outside the base branch',
  'detail.files': 'Uncommitted and untracked files',
  'detail.noCommits': 'No commits outside the base branch.',
  'detail.commitsIncomplete': 'The commits outside the base branch could not be listed.',
  'detail.noFiles': 'No uncommitted or untracked files.',
  'detail.filesIncomplete': 'The uncommitted files could not be listed.',
  'detail.truncated': 'The list is truncated.',
  'detail.refusal': 'Cannot be deleted',
  'confirm.title': 'This worktree is not safely removable',
  'confirm.body': 'Review the commits and files below; they are not preserved by the branch.',
  'notice.sweepRunning': 'Sweeping…',
  'notice.sweepDone': 'Sweep finished. The report shows every decision.',
  'notice.sweepFailed': 'The sweep failed',
  'notice.alreadyRunning': 'A sweep is already running.',
  'notice.deleted': 'Worktree removed; its branch remains.',
  'status.primary': 'primary',
  'status.snapshot': 'snapshot',
  'status.locked': 'locked',
  'status.dsh-owned': 'dsh-owned',
  'status.detached': 'detached',
  'status.unknown-base': 'unknown base',
  'status.in use': 'in use',
  'status.stalled': 'stalled',
  'status.unmerged': 'unmerged',
  'status.modified': 'modified',
  'status.manual': 'manual',
  'status.merged': 'merged',
  'status.failed': 'failed',
}

type Translate = (key: string) => string

const fallbackTranslate: Translate = (key) => EN[key] ?? key

/** One open tab occurrence, as the shipped hook reports it. */
export interface TabFace {
  readonly visible: boolean
  readonly navigation: { readonly address: string }
  readonly actions: { bindCommands(commands: { readonly refresh?: () => void }): () => void }
}

/** The framework's session selector hook; absent hosts read immediately. */
export type UseSession = <T>(select: (snapshot: { readonly openState: string }) => T) => T

const alwaysOpenSession: UseSession = (select) => select({ openState: 'open' })

/** Framework props a session-scoped tab body receives. */
export interface TabBodyProps {
  readonly useTabInfo: () => { readonly tab: TabFace }
  readonly sessionId: string
  readonly t?: Translate
  readonly useSession?: UseSession
}

interface GuideEntry {
  readonly id: string
  readonly commandId: string
  readonly order: number
  readonly title: () => string
  readonly description?: () => string
  readonly icon?: unknown
}

interface TabDefinition {
  readonly id: string
  readonly kind: string
  readonly patterns: readonly string[]
  readonly priority: string
  readonly canOpen: (address: string) => boolean
  readonly title: () => string
  readonly guide: readonly GuideEntry[]
}

interface TabsFace {
  register(definition: TabDefinition): () => void
}

interface SlotsFace {
  inject(key: string, callback: () => () => void): () => void
  register(
    options: { readonly name: string; readonly key: string; readonly locale: string },
    component: (props: TabBodyProps) => ReactNode,
  ): () => void
}

interface LocaleFace {
  register(namespace: string, locale: string, dictionary: Record<string, string>): () => void
  bind(namespace: string): Translate
}

interface ClientContext {
  get(name: string): unknown
  effect(callback: () => () => void): () => void
  inject(deps: readonly string[], callback: (ctx: ClientContext) => void): () => void
}

/** Client services the panel needs; a host without them stays inert. */
export const inject = ['sidebarRightTabs', 'slots', 'locale']

/** Register the panel when its services exist. */
export function apply(ctx: ClientContext): void {
  const probe = (candidate: ClientContext): boolean =>
    candidate.get('sidebarRightTabs') !== undefined &&
    candidate.get('slots') !== undefined &&
    candidate.get('locale') !== undefined
  if (probe(ctx)) {
    registerPanel(ctx)
    return
  }
  if (typeof ctx.inject !== 'function') return
  ctx.inject(inject, (panelCtx) => registerPanel(panelCtx))
}

/** Register the locale dictionary, tab type, Start card, and body. */
export function registerPanel(ctx: ClientContext): void {
  const tabs = ctx.get('sidebarRightTabs') as TabsFace | undefined
  const slots = ctx.get('slots') as SlotsFace | undefined
  const locale = ctx.get('locale') as LocaleFace | undefined
  if (tabs === undefined || slots === undefined || locale === undefined) return
  ctx.effect(() => locale.register(NS, 'en', EN))
  const t = locale.bind(NS)
  ctx.effect(() =>
    tabs.register({
      id: WORKTREES_ID,
      kind: WORKTREES_KIND,
      patterns: [ROOT_ADDRESS],
      priority: 'extension',
      canOpen: (address) => address === ROOT_ADDRESS,
      title: () => t('title'),
      guide: [
        {
          id: 'open',
          commandId: 'worktrees.panel',
          order: 10,
          icon: IconBranchOutlineRegular,
          title: () => t('guide.title'),
          description: () => t('guide.description'),
        },
      ],
    }),
  )
  ctx.effect(() =>
    slots.inject('sidebar.right.pane.tab', () =>
      slots.register({ name: 'sidebar.right.pane.tab', key: WORKTREES_ID, locale: NS }, (props) => (
        <WorktreesTab {...props} />
      )),
    ),
  )
}

type ReadState<T> =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly value: T }
  | { readonly phase: 'error'; readonly message: string }

const LOADING: ReadState<never> = { phase: 'loading' }

/** A panel read that keeps its last value on screen during a refresh. */
function useRead<T>(read: () => Promise<T>): {
  state: ReadState<T>
  refreshing: boolean
  reload: () => void
  /** Replace the loaded value in place, invalidating no in-flight read. */
  update: (mutate: (value: T) => T) => void
} {
  const [state, setState] = useState<ReadState<T>>(LOADING)
  const [refreshing, setRefreshing] = useState(false)
  const sequence = useRef(0)
  const reload = (): void => {
    const current = sequence.current + 1
    sequence.current = current
    if (state.phase === 'ready') setRefreshing(true)
    else setState(LOADING)
    read().then(
      (value) => {
        if (sequence.current !== current) return
        setState({ phase: 'ready', value })
        setRefreshing(false)
      },
      (error: unknown) => {
        if (sequence.current !== current) return
        setState({
          phase: 'error',
          message: error instanceof Error ? error.message : String(error),
        })
        setRefreshing(false)
      },
    )
  }
  const update = (mutate: (value: T) => T): void => {
    setState((previous) =>
      previous.phase === 'ready' ? { phase: 'ready', value: mutate(previous.value) } : previous,
    )
  }
  return { state, refreshing, reload, update }
}

/** Publish the tab's refresh command. */
function useTabRefresh(tab: TabFace, reload: () => void): void {
  const latest = useRef(reload)
  latest.current = reload
  useEffect(() => tab.actions.bindCommands({ refresh: () => latest.current() }), [tab.actions])
}

/** Dispatch the tab body; owns the one style block. */
export function WorktreesTab(props: TabBodyProps): ReactNode {
  const { tab } = props.useTabInfo()
  const t = props.t ?? fallbackTranslate
  const sessionOpen = (props.useSession ?? alwaysOpenSession)(
    (snapshot) => snapshot.openState === 'open',
  )
  if (!sessionOpen) {
    return (
      <>
        <style>{PANEL_CSS}</style>
        <div className="dsh-worktrees-panel">
          <div className="dsh-worktrees-scroll">{loadingLine(t)}</div>
        </div>
      </>
    )
  }
  return (
    <>
      <style>{PANEL_CSS}</style>
      <RootBody tab={tab} sessionId={props.sessionId} t={t} />
    </>
  )
}

type Segment = 'worktrees' | 'report'

interface RootBodyProps {
  readonly tab: TabFace
  readonly sessionId: string
  readonly t: Translate
}

/** Root container: one list read and one reports read. */
export function RootBody(props: RootBodyProps): ReactNode {
  const { tab, sessionId, t } = props
  const [segment, setSegment] = useState<Segment>('worktrees')
  const [expanded, setExpanded] = useState<string | undefined>(undefined)
  const [detail, setDetail] = useState<DetailResponse | undefined>(undefined)
  const [detailError, setDetailError] = useState<string | undefined>(undefined)
  const [confirmation, setConfirmation] = useState<Confirmation | undefined>(undefined)
  const [confirming, setConfirming] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [manualReport, setManualReport] = useState<SweepReport | undefined>(undefined)
  const list = useRead<ListResponse>(() => requestList(sessionId))
  const reports = useRead<ReportsResponse>(() => requestReports(sessionId))
  const detailLoader = useRef<DetailLoader | undefined>(undefined)
  if (detailLoader.current === undefined) detailLoader.current = new DetailLoader(sessionId)
  // A sweep completion reads the path that is current when it completes, not
  // the one that was open when the sweep began.
  const expandedRef = useRef<string | undefined>(expanded)
  expandedRef.current = expanded
  const loadDetail = (path: string): void => {
    detailLoader.current?.load(path).then(
      (payload) => {
        if (payload === undefined) return
        setDetail(payload)
        setDetailError(undefined)
      },
      (error: unknown) => {
        setDetailError(error instanceof Error ? error.message : String(error))
      },
    )
  }
  const load = (): void => {
    list.reload()
    reports.reload()
    // Refresh keeps an expanded row's files in step with the reloaded list.
    const current = expandedRef.current
    if (current !== undefined) loadDetail(current)
  }
  useEffect(() => {
    list.reload()
    reports.reload()
    // The session id and tab are fixed for the body's lifetime.
  }, [])
  useTabRefresh(tab, load)

  const toggle = (path: string): void => {
    if (expanded === path) {
      detailLoader.current?.cancel()
      setExpanded(undefined)
      setDetail(undefined)
      setConfirmation(undefined)
      setConfirming(undefined)
      return
    }
    setExpanded(path)
    setDetail(undefined)
    setDetailError(undefined)
    setConfirmation(undefined)
    setConfirming(undefined)
    loadDetail(path)
  }

  const startDelete = (row: WorktreeRow): void => {
    if (row.safe) {
      setBusy(true)
      setNotice(undefined)
      deleteWorktree(sessionId, row.path).then(
        (outcome) => {
          setBusy(false)
          finishDelete(outcome, row.path)
        },
        (error: unknown) => {
          setBusy(false)
          setNotice(error instanceof Error ? error.message : String(error))
        },
      )
      return
    }
    // An unsafe row shows the Host confirmation payload before any request.
    setExpanded(row.path)
    setNotice(undefined)
    setDetailError(undefined)
    setDetail(undefined)
    setConfirmation(undefined)
    setConfirming(row.path)
    const loader = detailLoader.current
    loader?.cancel()
    loader?.load(row.path).then(
      (payload) => {
        if (payload === undefined) return
        setDetail(payload)
        setConfirmation(payload.confirmation)
        // The Host may report the row safe now: reconcile the stale row so the
        // next Delete click takes the one-click safe path.
        if (payload.worktree.safe) {
          list.update((value) => ({
            ...value,
            worktrees: value.worktrees.map((entry) =>
              entry.path === payload.worktree.path ? payload.worktree : entry,
            ),
          }))
        }
        if (payload.refusal !== undefined) setNotice(payload.refusal)
      },
      (error: unknown) => {
        setConfirming(undefined)
        setDetailError(error instanceof Error ? error.message : String(error))
      },
    )
  }

  const finishDelete = (outcome: DeleteOutcome, path: string): void => {
    if (outcome.status === 'removed') {
      setNotice(t('notice.deleted'))
      setExpanded(undefined)
      setDetail(undefined)
      setConfirmation(undefined)
      setConfirming(undefined)
      load()
      return
    }
    setNotice(outcome.reason)
    if (outcome.confirmation !== undefined) {
      // A changed fingerprint refreshes the confirmation and keeps it open,
      // expanding the row it belongs to even when the click started collapsed.
      setExpanded(path)
      // load() must read the refused path, not the previously expanded one.
      expandedRef.current = path
      setConfirmation(outcome.confirmation)
      setConfirming(path)
    } else {
      setConfirmation(undefined)
      setConfirming(undefined)
    }
    load()
  }

  const confirmDelete = (): void => {
    if (busy || confirming === undefined || confirmation === undefined) return
    setBusy(true)
    deleteWorktree(sessionId, confirming, confirmation).then(
      (outcome) => {
        setBusy(false)
        finishDelete(outcome, confirming)
      },
      (error: unknown) => {
        setBusy(false)
        setNotice(error instanceof Error ? error.message : String(error))
      },
    )
  }

  const sweep = (): void => {
    setBusy(true)
    setNotice(t('notice.sweepRunning'))
    requestSweep(sessionId).then(
      (swept) => {
        setBusy(false)
        setNotice(swept.reportError === undefined ? t('notice.sweepDone') : swept.reportError)
        setManualReport(swept.report)
        setSegment('report')
        load()
      },
      (error: unknown) => {
        setBusy(false)
        setNotice(error instanceof Error ? error.message : String(error))
      },
    )
  }

  const repo = list.state.phase === 'ready' ? list.state.value.repo : undefined
  return (
    <div className="dsh-worktrees-panel">
      <PanelHeader repo={repo} t={t} busy={busy} onSweep={sweep} onRefresh={load} />
      <SegmentedControl
        segment={segment}
        t={t}
        onSegment={setSegment}
        counts={{
          worktrees:
            list.state.phase === 'ready'
              ? list.state.value.worktrees.filter((row) => !row.primary).length
              : undefined,
          report: reports.state.phase === 'ready' ? reports.state.value.reports.length : undefined,
        }}
      />
      {notice === undefined ? null : (
        <p className="dsh-worktrees-notice" role="status">
          {notice}
        </p>
      )}
      <div className="dsh-worktrees-scroll">
        {segment === 'worktrees'
          ? listContent(
              list.state,
              list.refreshing,
              t,
              () => list.reload(),
              (value) => (
                <WorktreesView
                  list={value}
                  t={t}
                  expanded={expanded}
                  detail={detail}
                  detailError={detailError}
                  confirmation={confirmation}
                  confirming={confirming}
                  busy={busy}
                  onToggle={toggle}
                  onDelete={startDelete}
                  onConfirmDelete={confirmDelete}
                  onCancelDelete={() => {
                    setConfirming(undefined)
                    setConfirmation(undefined)
                  }}
                />
              ),
            )
          : reportContent(
              reports.state,
              reports.refreshing,
              t,
              () => reports.reload(),
              (value) => (
                <ReportView
                  value={value}
                  t={t}
                  {...(manualReport === undefined ? {} : { extra: manualReport })}
                />
              ),
            )}
      </div>
    </div>
  )
}

export interface PanelHeaderProps {
  readonly repo?: RepoFacts
  readonly t: Translate
  readonly busy: boolean
  onSweep(): void
  onRefresh(): void
}

/** The panel header: repository facts and the two actions (pure, testable). */
export function PanelHeader(props: PanelHeaderProps): ReactNode {
  const { repo, t } = props
  return (
    <header className="dsh-worktrees-header">
      <span className="dsh-worktrees-title">
        <IconBranchOutlineRegular size={14} />
        <span>{t('title')}</span>
      </span>
      {repo === undefined ? null : repoLine(repo, t)}
      <span className="dsh-worktrees-actions">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={props.busy}
          onClick={props.onSweep}
        >
          {t('actions.sweep')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.busy}
          onClick={props.onRefresh}
        >
          {t('actions.refresh')}
        </Button>
      </span>
    </header>
  )
}

function repoLine(repo: RepoFacts, t: Translate): ReactNode {
  return (
    <span className="dsh-worktrees-meta">
      <span title={repo.primary}>{basename(repo.primary)}</span>
      <span>
        {t('repo.base')} {repo.base ?? '—'}
      </span>
      <span>
        {t('repo.sweepAt')} {repo.sweepAt}
      </span>
      <span>
        {t('repo.scope')} {repo.scope}
      </span>
    </span>
  )
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/u).filter((part) => part !== '')
  return parts[parts.length - 1] ?? path
}

interface SegmentedControlProps {
  readonly segment: Segment
  readonly t: Translate
  readonly counts: { readonly worktrees?: number; readonly report?: number }
  onSegment(segment: Segment): void
}

function SegmentedControl(props: SegmentedControlProps): ReactNode {
  const { t } = props
  return (
    <div className="dsh-worktrees-segments" role="tablist" aria-label={t('segment.label')}>
      {(['worktrees', 'report'] as const).map((segment) => {
        const label = t(`segment.${segment}`)
        const total = props.counts[segment]
        return (
          <button
            key={segment}
            type="button"
            role="tab"
            aria-selected={props.segment === segment}
            className={`dsh-worktrees-segment${props.segment === segment ? ' dsh-worktrees-segment-active' : ''}`}
            onClick={() => props.onSegment(segment)}
          >
            {total === undefined ? label : `${label} ${String(total)}`}
          </button>
        )
      })}
    </div>
  )
}

function listContent<T>(
  state: ReadState<T>,
  refreshing: boolean,
  t: Translate,
  retry: () => void,
  ready: (value: T) => ReactNode,
): ReactNode {
  if (state.phase === 'loading') return loadingLine(t)
  if (state.phase === 'error') return errorState(state.message, t, retry)
  return (
    <>
      {refreshing ? refreshingLine(t) : null}
      {ready(state.value)}
    </>
  )
}

/** The same shape for the reports read. */
function reportContent<T>(
  state: ReadState<T>,
  refreshing: boolean,
  t: Translate,
  retry: () => void,
  ready: (value: T) => ReactNode,
): ReactNode {
  return listContent(state, refreshing, t, retry, ready)
}

function loadingLine(t: Translate): ReactNode {
  return (
    <p className="dsh-worktrees-state" role="status">
      <TextShimmer active>{t('state.loading')}</TextShimmer>
    </p>
  )
}

function refreshingLine(t: Translate): ReactNode {
  return (
    <p className="dsh-worktrees-refreshing" role="status">
      {t('state.refreshing')}
    </p>
  )
}

function errorState(message: string, t: Translate, retry: () => void): ReactNode {
  return (
    <div className="dsh-worktrees-error">
      <p role="alert">{message}</p>
      <Button type="button" variant="outline" size="sm" onClick={retry}>
        {t('state.retry')}
      </Button>
    </div>
  )
}

export interface WorktreesViewProps {
  readonly list: ListResponse
  readonly t: Translate
  readonly now?: Date
  readonly expanded?: string
  readonly detail?: DetailResponse
  readonly detailError?: string
  readonly confirmation?: Confirmation
  readonly confirming?: string
  readonly busy?: boolean
  onToggle(path: string): void
  onDelete(row: WorktreeRow): void
  onConfirmDelete(): void
  onCancelDelete(): void
}

/** The Worktrees segment: one row per linked checkout, with its detail. */
export function WorktreesView(props: WorktreesViewProps): ReactNode {
  const { t } = props
  // The primary checkout is not a linked worktree: a primary-only repository
  // reaches the empty state instead of showing one unusable row.
  const linked = props.list.worktrees.filter((row) => !row.primary)
  if (linked.length === 0) {
    return (
      <div className="dsh-worktrees-empty">
        <p className="dsh-worktrees-empty-title">{t('empty.title')}</p>
        <p className="dsh-worktrees-meta">{t('empty.body')}</p>
      </div>
    )
  }
  return (
    <div className="dsh-worktrees-list">
      {props.list.worktrees.map((row) => (
        <WorktreeRowView
          key={row.path}
          row={row}
          t={t}
          {...(props.now === undefined ? {} : { now: props.now })}
          open={props.expanded === row.path}
          {...(props.expanded === row.path && props.detail !== undefined
            ? { detail: props.detail }
            : {})}
          {...(props.detailError === undefined ? {} : { detailError: props.detailError })}
          confirmation={props.confirming === row.path ? props.confirmation : undefined}
          busy={props.busy === true}
          onToggle={() => props.onToggle(row.path)}
          onDelete={() => props.onDelete(row)}
          onConfirmDelete={props.onConfirmDelete}
          onCancelDelete={props.onCancelDelete}
        />
      ))}
    </div>
  )
}

interface RowProps {
  readonly row: WorktreeRow
  readonly t: Translate
  readonly now?: Date
  readonly open: boolean
  readonly detail?: DetailResponse
  readonly detailError?: string
  readonly confirmation?: Confirmation
  readonly busy: boolean
  onToggle(): void
  onDelete(): void
  onConfirmDelete(): void
  onCancelDelete(): void
}

/** One worktree row: status, branch, times, reason, detail, and the delete action. */
export function WorktreeRowView(props: RowProps): ReactNode {
  const { row, t } = props
  const now = props.now ?? new Date()
  const created = relativeLabelOf(row.created, now)
  const activity = relativeLabelOf(row.lastActivity, now)
  // Two detached checkouts can share every fact but the path, so the row shows it.
  const label = row.branch ?? t('row.detached')
  return (
    <section
      className={`dsh-worktrees-row${props.open ? ' dsh-worktrees-row-open' : ''}`}
      aria-label={row.detached ? `${label} ${row.path}` : label}
    >
      <div className="dsh-worktrees-row-head">
        <button
          type="button"
          className="dsh-worktrees-row-toggle"
          aria-expanded={props.open}
          onClick={props.onToggle}
        >
          <StateDot
            state={
              row.status === 'merged'
                ? 'done'
                : row.status === 'unknown-base'
                  ? 'error'
                  : row.permanent
                    ? 'idle'
                    : 'warning'
            }
            size={10}
          />
          <Tag tone={statusTone(row.status)}>{t(`status.${row.status}`)}</Tag>
          <span className="dsh-worktrees-branch">{label}</span>
          {row.detached ? <span className="dsh-worktrees-meta">{row.path}</span> : null}
          <span className="dsh-worktrees-meta">
            {created === null ? null : `${t('row.created')} ${created}`}
            {activity === null ? null : ` · ${t('row.lastActivity')} ${activity}`}
          </span>
          <span className="dsh-worktrees-reason">{row.reason}</span>
        </button>
        {row.permanent ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={props.busy}
            onClick={props.onDelete}
          >
            {t('actions.delete')}
          </Button>
        )}
      </div>
      {props.open ? detailView(props) : null}
    </section>
  )
}

function relativeLabelOf(iso: string | null, now: Date): string | null {
  if (iso === null) return null
  const at = new Date(iso).getTime()
  if (Number.isNaN(at)) return null
  const minutes = Math.max(0, Math.round((now.getTime() - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${String(minutes)}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${String(hours)}h ago`
  return `${String(Math.round(hours / 24))}d ago`
}

function detailView(props: RowProps): ReactNode {
  const { t } = props
  if (props.detailError !== undefined) {
    return <p className="dsh-worktrees-error-text">{props.detailError}</p>
  }
  const detail = props.detail
  if (detail === undefined) return loadingLine(t)
  // The confirmation is bound to its own fingerprint; show exactly the
  // commits and files that fingerprint covers, never an older detail payload.
  const commits = props.confirmation?.commits ?? detail.commits
  const commitsComplete = props.confirmation?.commitsComplete ?? detail.commitsComplete
  const files = props.confirmation?.files ?? detail.files
  const filesComplete = props.confirmation?.filesComplete ?? detail.filesComplete
  return (
    <div className="dsh-worktrees-detail">
      <span className="dsh-worktrees-group-label">{t('detail.commits')}</span>
      {commits.length === 0 ? (
        <p className="dsh-worktrees-meta">
          {commitsComplete ? t('detail.noCommits') : t('detail.commitsIncomplete')}
        </p>
      ) : (
        <ul className="dsh-worktrees-file-list">
          {commits.map((commit) => (
            <li key={commit} className="dsh-worktrees-commit">
              {commit}
            </li>
          ))}
        </ul>
      )}
      {commitsComplete || commits.length === 0 ? null : (
        <p className="dsh-worktrees-meta">{t('detail.truncated')}</p>
      )}
      <span className="dsh-worktrees-group-label">{t('detail.files')}</span>
      {files.length === 0 ? (
        <p className="dsh-worktrees-meta">
          {filesComplete ? t('detail.noFiles') : t('detail.filesIncomplete')}
        </p>
      ) : (
        <ul className="dsh-worktrees-file-list">
          {files.map((file) => (
            <li key={file.path} className="dsh-worktrees-file">
              <code>{file.code}</code>
              <span>{file.path}</span>
            </li>
          ))}
        </ul>
      )}
      {filesComplete || files.length === 0 ? null : (
        <p className="dsh-worktrees-meta">{t('detail.filesIncomplete')}</p>
      )}
      {detail.refusal === undefined ? null : (
        <p className="dsh-worktrees-error-text">
          {t('detail.refusal')}: {detail.refusal}
        </p>
      )}
      {props.confirmation === undefined ? null : (
        <div className="dsh-worktrees-confirm" role="alertdialog" aria-label={t('confirm.title')}>
          <p className="dsh-worktrees-confirm-title">{t('confirm.title')}</p>
          {props.row.detached ? (
            <p className="dsh-worktrees-meta">
              {t('row.detached')} {props.row.path}
            </p>
          ) : null}
          <p className="dsh-worktrees-meta">{t('confirm.body')}</p>
          <p className="dsh-worktrees-meta">{props.confirmation.reason}</p>
          <span className="dsh-worktrees-actions">
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={props.busy}
              onClick={props.onConfirmDelete}
            >
              {t('actions.confirmDelete')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={props.onCancelDelete}>
              {t('actions.cancel')}
            </Button>
          </span>
        </div>
      )}
    </div>
  )
}

export interface ReportViewProps {
  readonly value: ReportsResponse
  readonly t: Translate
  readonly now?: Date
  /** The just-completed manual sweep, shown even when its write failed. */
  readonly extra?: SweepReport
}

/** The Report segment: the latest report-write failure and the recent sweeps. */
export function ReportView(props: ReportViewProps): ReactNode {
  const { t, value } = props
  const extra = props.extra
  // Merge by time: an unpersisted manual sweep can be older than a persisted one.
  const reports =
    extra === undefined || value.reports.some((report) => report.at === extra.at)
      ? value.reports
      : [...value.reports, extra].sort((left, right) => Date.parse(right.at) - Date.parse(left.at))
  const failure = value.failure
  if (reports.length === 0) {
    return (
      <div className="dsh-worktrees-empty">
        {failure === undefined ? null : failureLine(failure, t)}
        <p className="dsh-worktrees-empty-title">{t('report.emptyTitle')}</p>
        <p className="dsh-worktrees-meta">{t('report.emptyBody')}</p>
      </div>
    )
  }
  return (
    <div className="dsh-worktrees-report">
      {failure === undefined ? null : failureLine(failure, t)}
      {reports.map((report) => (
        <ReportCard
          key={report.at}
          report={report}
          t={t}
          {...(props.now === undefined ? {} : { now: props.now })}
        />
      ))}
    </div>
  )
}

function failureLine(failure: ReportFailure, t: Translate): ReactNode {
  return (
    <p className="dsh-worktrees-error-text" role="alert">
      {t('report.failure')}: {failure.message}
    </p>
  )
}

function ReportCard(props: {
  readonly report: SweepReport
  readonly t: Translate
  readonly now?: Date
}): ReactNode {
  const { t, report } = props
  const at = relativeLabelOf(report.at, props.now ?? new Date()) ?? report.at
  return (
    <section className="dsh-worktrees-report-card">
      <header className="dsh-worktrees-row-head">
        <span className="dsh-worktrees-group-label">{at}</span>
        <span className="dsh-worktrees-meta">
          {t('report.trigger')} {report.trigger}
          {report.base === undefined || report.base === null
            ? ''
            : ` · ${t('repo.base')} ${report.base}`}
        </span>
      </header>
      {report.error === undefined ? null : (
        <p className="dsh-worktrees-error-text">{report.error}</p>
      )}
      {reportSection(t('report.removed'), report.removed, t, 'done')}
      {reportSection(t('report.kept'), report.kept, t, 'idle')}
      {reportSection(t('report.failed'), report.failed, t, 'error')}
    </section>
  )
}

function reportSection(
  label: string,
  rows: readonly ReportRow[],
  t: Translate,
  dot: 'done' | 'idle' | 'error',
): ReactNode {
  if (rows.length === 0) return null
  return (
    <div className="dsh-worktrees-report-section">
      <span className="dsh-worktrees-group-label">
        {label} {rows.length}
      </span>
      <ul className="dsh-worktrees-file-list">
        {rows.map((row) => (
          <li key={`${row.path}-${row.status}`} className="dsh-worktrees-report-row">
            <StateDot state={dot} size={10} />
            <Tag tone={statusTone(row.status)}>{t(`status.${row.status}`)}</Tag>
            <span className="dsh-worktrees-branch">{row.branch ?? row.path}</span>
            <span className="dsh-worktrees-reason">{row.error ?? row.reason}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The panel's one style block. */
export const PANEL_CSS = `
.dsh-worktrees-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  font-size: 12px;
}
.dsh-worktrees-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 12px 0;
}
.dsh-worktrees-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
}
.dsh-worktrees-meta {
  color: var(--dsw-alias-text-tertiary, #6b7280);
  font-size: 11px;
}
.dsh-worktrees-actions {
  display: inline-flex;
  gap: 6px;
  margin-left: auto;
}
.dsh-worktrees-segments {
  display: flex;
  gap: 4px;
  padding: 8px 12px 0;
}
.dsh-worktrees-segment {
  border: 0;
  background: transparent;
  color: var(--dsw-alias-text-secondary, #4b5563);
  cursor: pointer;
  font: inherit;
  padding: 4px 8px;
  border-radius: 6px;
}
.dsh-worktrees-segment-active {
  background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.12));
  color: var(--dsw-alias-text-primary, #111827);
}
.dsh-worktrees-scroll {
  min-height: 0;
  overflow: auto;
  padding: 8px 12px 16px;
}
.dsh-worktrees-notice {
  margin: 8px 12px 0;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.12));
}
.dsh-worktrees-state,
.dsh-worktrees-refreshing,
.dsh-worktrees-error,
.dsh-worktrees-empty {
  padding: 8px 0;
}
.dsh-worktrees-error-text {
  color: var(--dsw-alias-text-danger, #b91c1c);
  margin: 6px 0;
}
.dsh-worktrees-empty-title {
  margin: 0 0 4px;
  font-weight: 600;
}
.dsh-worktrees-list,
.dsh-worktrees-report {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dsh-worktrees-row,
.dsh-worktrees-report-card {
  border: 1px solid var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.24));
  border-radius: 8px;
  padding: 6px 8px;
}
.dsh-worktrees-row-open {
  border-color: var(--dsw-alias-border-strong, rgba(127, 127, 127, 0.48));
}
.dsh-worktrees-row-head {
  display: flex;
  align-items: flex-start;
  gap: 6px;
}
.dsh-worktrees-row-toggle {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font: inherit;
  padding: 0;
  text-align: left;
}
.dsh-worktrees-branch {
  font-weight: 600;
}
.dsh-worktrees-reason {
  color: var(--dsw-alias-text-secondary, #4b5563);
  flex-basis: 100%;
}
.dsh-worktrees-detail {
  padding: 6px 0 0 16px;
}
.dsh-worktrees-group-label {
  display: block;
  font-weight: 600;
  margin: 6px 0 2px;
}
.dsh-worktrees-file-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.dsh-worktrees-commit,
.dsh-worktrees-file {
  font-family: var(--dsw-alias-font-mono, monospace);
  font-size: 11px;
  overflow-wrap: anywhere;
  padding: 1px 0;
}
.dsh-worktrees-file code {
  margin-right: 6px;
}
.dsh-worktrees-confirm {
  border: 1px solid var(--dsw-alias-border-warning, #b45309);
  border-radius: 8px;
  margin-top: 8px;
  padding: 8px;
}
.dsh-worktrees-confirm-title {
  font-weight: 600;
  margin: 0 0 4px;
}
.dsh-worktrees-report-section {
  margin-top: 4px;
}
.dsh-worktrees-report-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 2px 0;
}
`
