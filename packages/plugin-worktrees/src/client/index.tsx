/**
 * Worktrees panel: a cleanup-first right-sidebar tab. The current workspace
 * opens on a measured-size hero, selectable rows, and a bulk bar; `All
 * workspaces` is a vertical overview; `History` holds the sweep log and
 * `Sweep now`; `View changes` opens a bounded read-only review whose
 * acknowledgement enables a fingerprint-bound force delete.
 */

import { IconBranchOutlineRegular, TextShimmer } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import {
  type Confirmation,
  type DeleteOutcome,
  type DiffFile,
  type DiffResponse,
  deleteWorktree,
  type ListResponse,
  type OverviewResponse,
  Refused,
  type RepoFacts,
  type ReportFailure,
  type ReportRow,
  type ReportsResponse,
  type RequestTarget,
  ROOT_ADDRESS,
  requestDiff,
  requestList,
  requestOverview,
  requestRemove,
  requestReports,
  requestSizes,
  requestSweep,
  type SizeMeasurement,
  type SizesResponse,
  type SweepReport,
  WORKTREES_ID,
  WORKTREES_KIND,
  type WorkspaceRow,
  type WorktreeRow,
} from './panel.ts'

/** Panel copy, registered into the Client locale registry. */
const NS = 'dsh-studio-worktrees-panel'

const EN: Record<string, string> = {
  title: 'Worktrees',
  'guide.title': 'Worktrees',
  'guide.description': 'Review and reclaim finished Git worktrees',
  'nav.workspaces': 'All workspaces',
  'nav.history': 'History',
  'actions.refresh': 'Refresh',
  'actions.back': 'Back to the current workspace',
  'actions.sweep': 'Sweep now',
  'actions.clearSelection': 'Clear selection',
  'actions.viewChanges': 'View changes',
  'actions.rescan': 'Rescan sizes',
  'actions.open': 'Open',
  'actions.cleanup': 'Clean up…',
  'actions.reviewAll': 'Review all…',
  'actions.cancel': 'Cancel',
  'actions.close': 'Close',
  'actions.remove': 'Remove',
  'actions.forceDelete': 'Force delete',
  'state.loading': 'Loading…',
  'state.refreshing': 'Updating…',
  'state.retry': 'Retry',
  'hero.linkedSpace': 'linked space',
  'hero.linked': 'linked worktrees',
  'hero.safe': 'safe',
  'hero.review': 'review',
  'hero.inUse': 'in use',
  'hero.primaryExcluded': 'Primary checkout excluded',
  'hero.notMeasured': 'Sizes not measured yet',
  'label.worktrees': 'Worktrees',
  'label.primary': 'Primary checkout',
  'label.primaryReason': 'never removed',
  'label.created': 'created',
  'label.active': 'active',
  'label.size': 'size',
  'label.partial': 'partial scan',
  'row.commitsNotMerged': 'commits not merged',
  'row.commitNotMerged': 'commit not merged',
  'row.changedFiles': 'changed files',
  'row.changedFile': 'changed file',
  'row.mergedInto': 'merged into',
  'row.clean': 'clean',
  'row.inUse': 'in use',
  'row.detached': 'detached',
  'row.stalled': 'stalled',
  'row.primary': 'primary checkout',
  'row.primaryReason': 'never removed',
  'row.activityUnknown': 'activity unknown',
  'row.unverifiable': 'cannot be verified for force delete',
  'row.reason': 'reason',
  'empty.title': 'No linked worktrees',
  'empty.body': 'Create one with git worktree add to see it here.',
  'bulk.selected': 'selected',
  'bulk.warning': 'Includes unmerged commits and changed files · branches stay',
  'bulk.locked': 'In-use rows are locked until the agent turn ends',
  'sizes.at': 'sizes',
  'sizes.never': 'sizes not measured',
  'workspaces.title': 'Workspaces',
  'workspaces.back': 'Back to the current workspace',
  'workspaces.summary': 'All workspaces',
  'workspaces.count': 'workspaces',
  'workspaces.linked': 'linked worktrees',
  'workspaces.filter': 'Find workspace',
  'workspaces.current': 'current',
  'workspaces.emptyTitle': 'No workspaces yet',
  'workspaces.emptyBody': 'A workspace appears here once a live session identifies it.',
  'workspaces.reviewAll': 'Review all…',
  'workspaces.open': 'Open',
  'workspaces.cleanup': 'Clean up…',
  'workspaces.sort': 'Current first · sorted by size',
  'workspaces.ready': 'ready',
  'history.title': 'History',
  'history.emptyTitle': 'No sweeps yet',
  'history.emptyBody': 'A sweep runs at the configured time and on Sweep now.',
  'history.failure': 'The last report could not be written',
  'history.trigger': 'trigger',
  'history.removed': 'Removed',
  'history.kept': 'Kept',
  'history.failed': 'Failed',
  'review.title': 'Review changes',
  'review.commits': 'Unmerged commits',
  'review.working': 'Working tree',
  'review.noCommits': 'No commits outside the base branch.',
  'review.commitsIncomplete': 'The commits outside the base branch could not be listed.',
  'review.noFiles': 'No uncommitted or untracked files.',
  'review.binary': 'Binary file; no text diff.',
  'review.truncated': 'The review is truncated.',
  'review.notReviewable': 'Not reviewable',
  'review.otherView': 'The other view holds changes; switch tabs to review them.',
  'review.forceTitle': 'Force delete this worktree?',
  'review.lossCommits': 'commit(s) not merged stay on the branch',
  'review.lossFiles': 'changed file(s) are not in any commit and will be deleted forever',
  'review.branchStays': 'The branch stays.',
  'review.detachedWarning': 'No branch preserves these commits; they are lost.',
  'review.ignored': 'Ignored files are not listed by Git status and will also be deleted.',
  'review.acknowledge': 'I understand the uncommitted file will be lost',
  'review.acknowledgeDetached': 'I understand the detached commits will be lost',
  'review.force': 'Force delete worktree',
  'review.unavailable': 'Force delete is unavailable',
  'review.fullLoss': 'Complete loss inventory from the Host',
  'review.commit': 'commit',
  'review.commitPlural': 'commits',
  'review.file': 'file',
  'review.files': 'files',
  'review.commitNoBranch': 'has no branch and is lost forever.',
  'review.commitsNoBranch': 'have no branch and are lost forever.',
  'review.fileLost': 'is also lost forever.',
  'review.filesLost': 'are also lost forever.',
  'review.lossCommit': 'not merged; the branch keeps it.',
  'review.lossCommitPlural': 'not merged; the branch keeps them.',
  'review.lossFile': 'is not in any commit and will be deleted forever.',
  'review.lossFilePlural': 'are not in any commit and will be deleted forever.',
  'review.detachedLoss':
    'This detached checkout has no branch; its commits and changed files are lost forever.',
  'review.branch': 'branch',
  'review.created': 'created',
  'review.stats': 'stats',
  'review.noSelection': 'Select a file to see its diff.',
  'cleanup.title': 'Clean up',
  'cleanup.reviewAllTitle': 'Clean up all workspaces',
  'cleanup.sub':
    'The primary checkout and every branch stay. Files in removed worktrees are deleted.',
  'cleanup.safe': 'Safe to remove',
  'cleanup.review': 'Needs review',
  'cleanup.inUse': 'In use — cannot remove',
  'cleanup.noteReview':
    'The branch keeps its commits, but changed files are not in any commit and are removed. Use “View changes” on the row to inspect the diff before selecting.',
  'cleanup.selected': 'selected',
  'cleanup.selectAll': 'Select all removable',
  'cleanup.remove': 'Remove worktree',
  'cleanup.removeMany': 'Remove worktrees',
  'cleanup.force': 'Force delete',
  'cleanup.forceMany': 'Force delete worktrees',
  'cleanup.loss': 'Selected review rows include changed files that are not in any commit.',
  'cleanup.lossInventory': 'Loss covered by the selected reviews',
  'cleanup.reviewLoading': 'Loading the loss set…',
  'cleanup.reviewRequired':
    'A review confirmation is required before force deletion; retry the review.',
  'cleanup.acknowledge': 'I understand the selected review rows lose their uncommitted files',
  'cleanup.ignored': 'Ignored files are not listed and are deleted with the checkout.',
  'cleanup.primaryExcluded': 'primary excluded',
  'cleanup.linked': 'linked',
  'cleanup.empty': 'No removable worktrees in this selection.',
  'cleanup.removed': 'removed',
  'cleanup.kept': 'kept',
  'cleanup.failed': 'failed',
  'cleanup.skipped': 'skipped',
  'cleanup.outcomes': 'Outcomes',
  'notice.deleted': 'Worktree removed; its branch remains.',
  'notice.sweepRunning': 'Sweeping…',
  'notice.sweepDone': 'Sweep finished. The report shows every decision.',
  'notice.alreadyRunning': 'A sweep is already running.',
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
  update: (mutate: (value: T) => T) => void
} {
  const [state, setState] = useState<ReadState<T>>(LOADING)
  const [refreshing, setRefreshing] = useState(false)
  const sequence = useRef(0)
  // A response can land after the tab body is gone; React ignores that update,
  // and the guard keeps the same no-op semantics for the test runtime.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const reload = (): void => {
    const current = sequence.current + 1
    sequence.current = current
    if (state.phase === 'ready') setRefreshing(true)
    else setState(LOADING)
    read().then(
      (value) => {
        if (!mounted.current || sequence.current !== current) return
        setState({ phase: 'ready', value })
        setRefreshing(false)
      },
      (error: unknown) => {
        if (!mounted.current || sequence.current !== current) return
        setState({
          phase: 'error',
          message: error instanceof Error ? error.message : String(error),
        })
        setRefreshing(false)
      },
    )
  }
  const update = (mutate: (value: T) => T): void => {
    if (!mounted.current) return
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// ---------------------------------------------------------------------------
// Pure formatting and classification helpers
// ---------------------------------------------------------------------------

/** Format a byte count for the hero, rows, and the bulk bar. */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1
  return `${value.toFixed(digits)} ${units[unit] ?? 'B'}`
}

/** A measured size, or null when no scan ran. */
export function sizeLabel(size: SizeMeasurement | null | undefined): string | null {
  return size === null || size === undefined || size.bytes === null ? null : formatBytes(size.bytes)
}

/** Relative age wording, e.g. `2h ago`; null when the instant is missing. */
export function ageLabel(iso: string | null, now: Date): string | null {
  if (iso === null) return null
  const at = new Date(iso).getTime()
  if (Number.isNaN(at)) return null
  const minutes = Math.max(0, Math.round((now.getTime() - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${String(minutes)}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${String(hours)}h ago`
  const days = Math.round(hours / 24)
  if (days < 30) return `${String(days)}d ago`
  return `${String(Math.round(days / 30))}mo ago`
}

/** The newest measurement time among the rows, for the sizes note. */
export function newestMeasuredAt(rows: readonly WorktreeRow[]): string | null {
  let newest: string | null = null
  for (const row of rows) {
    if (row.size === null) continue
    if (newest === null || Date.parse(row.size.measuredAt) > Date.parse(newest)) {
      newest = row.size.measuredAt
    }
  }
  return newest
}

/** Why a measured total is partial, or undefined when it is complete. */
export function partialReason(rows: readonly WorktreeRow[]): string | null {
  const reasons: string[] = []
  for (const row of rows) {
    if (row.size?.partial === true) reasons.push(row.size.reason ?? 'a scan stopped early')
  }
  return reasons.length === 0 ? null : reasons.join('; ')
}

export type CleanupBucket = 'safe' | 'review' | 'inUse'

/**
 * Client classification mirrors the Host: a live turn, a permanent protection,
 * or a row the Host cannot verify locks the row and selects nothing. A row
 * without ancestry or without a Host-issued confirmation is unselectable.
 */
export function cleanupBucket(row: WorktreeRow, liveAgents: number): CleanupBucket {
  if (
    liveAgents > 0 ||
    row.permanent ||
    row.status === 'unknown-base' ||
    (!row.safe && !row.confirmable)
  ) {
    return 'inUse'
  }
  if (row.safe) return 'safe'
  return 'review'
}

/** Whether a row can be selected for removal at all. */
export function rowLocked(row: WorktreeRow, liveAgents: number): boolean {
  return cleanupBucket(row, liveAgents) === 'inUse'
}

/** Whether a row has something to review. */
export function rowHasChanges(row: WorktreeRow): boolean {
  return row.changedFiles > 0 || row.unmergedCommits > 0
}

/** The linked rows of a workspace; the primary checkout is never one of them. */
export function linkedRows(worktrees: readonly WorktreeRow[]): WorktreeRow[] {
  return worktrees.filter((row) => !row.primary)
}

/** Sum the measured sizes of a row set; missing measurements are not zero. */
export function measuredTotal(rows: readonly WorktreeRow[]): {
  bytes: number
  measured: boolean
  partial: boolean
  reason?: string
} {
  let bytes = 0
  let measured = false
  let partial = false
  const reasons: string[] = []
  for (const row of rows) {
    if (row.size === null || row.size.bytes === null) {
      if (rows.length > 0) partial = true
      if (row.size?.reason !== undefined) reasons.push(row.size.reason)
      continue
    }
    measured = true
    bytes += row.size.bytes
    if (row.size.partial) {
      partial = true
      if (row.size.reason !== undefined) reasons.push(row.size.reason)
    }
  }
  return {
    bytes,
    measured,
    partial,
    ...(reasons.length === 0 ? {} : { reason: reasons.join('; ') }),
  }
}

/** The category facts of the current workspace's linked rows. */
export function categorize(
  rows: readonly WorktreeRow[],
  liveAgents: number,
): Record<
  CleanupBucket,
  { rows: WorktreeRow[]; bytes: number; partial: boolean; reason?: string }
> {
  const buckets: Record<
    CleanupBucket,
    { rows: WorktreeRow[]; bytes: number; partial: boolean; reason?: string }
  > = {
    safe: { rows: [], bytes: 0, partial: false },
    review: { rows: [], bytes: 0, partial: false },
    inUse: { rows: [], bytes: 0, partial: false },
  }
  for (const row of rows) {
    const bucket = buckets[cleanupBucket(row, liveAgents)]
    bucket.rows.push(row)
    if (row.size === null || row.size.bytes === null) {
      bucket.partial = true
      if (row.size?.reason !== undefined) bucket.reason = row.size.reason
      continue
    }
    bucket.bytes += row.size.bytes
    if (row.size.partial) {
      bucket.partial = true
      if (row.size.reason !== undefined) bucket.reason = row.size.reason
    }
  }
  return buckets
}

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`
}

function scopeLabel(scope: string, t: Translate): string {
  return scope === 'managed' ? 'lane only' : scope === 'all' ? 'all worktrees' : t('status.manual')
}

/** One source of cleanup rows: a workspace target and its inventory. */
export interface CleanupSource {
  readonly target: RequestTarget
  readonly list: ListResponse
}

/** The display name of a workspace's primary checkout. */
export function sourceName(list: ListResponse): string {
  return list.repo.primary.split(/[\\/]/u).pop() ?? list.repo.primary
}

/** One cleanup row with the identity the preview selects it by. */
export interface CleanupItem {
  readonly key: string
  readonly target: RequestTarget
  readonly list: ListResponse
  readonly row: WorktreeRow
  readonly workspaceName: string
}

/** The manual sweep report, only for the workspace that produced it. */
export function manualReportFor(
  entry: { readonly scope: string; readonly report: SweepReport } | undefined,
  target: RequestTarget,
): SweepReport | undefined {
  return entry !== undefined && entry.scope === targetKey(target) ? entry.report : undefined
}

/** A stable key for a request target, so two workspaces cannot collide. */
export function targetKey(target: RequestTarget): string {
  return target.workspace !== undefined ? `w:${target.workspace}` : `s:${target.session ?? ''}`
}

/** A stable selection key for one cleanup row. */
export function cleanupKey(target: RequestTarget, path: string): string {
  return `${targetKey(target)}|${path}`
}

/** Every non-primary row of every cleanup source, in display order. */
export function cleanupItems(sources: readonly CleanupSource[]): CleanupItem[] {
  const items: CleanupItem[] = []
  for (const source of sources) {
    const workspaceName = sourceName(source.list)
    for (const row of source.list.worktrees) {
      if (row.primary) continue
      items.push({
        key: cleanupKey(source.target, row.path),
        target: source.target,
        list: source.list,
        row,
        workspaceName,
      })
    }
  }
  return items
}

/** The clearable keys of a set of cleanup sources. */
export function removableKeys(sources: readonly CleanupSource[]): string[] {
  return cleanupItems(sources)
    .filter((item) => !rowLocked(item.row, item.list.repo.liveAgents))
    .map((item) => item.key)
}

/** The safe keys that are selected by default. */
export function safeKeys(sources: readonly CleanupSource[]): string[] {
  return cleanupItems(sources)
    .filter((item) => cleanupBucket(item.row, item.list.repo.liveAgents) === 'safe')
    .map((item) => item.key)
}

/** The exact selected keys and confirmation fingerprints an acknowledgement covers. */
export function cleanupSelectionSignature(
  items: readonly CleanupItem[],
  selected: readonly string[],
  reviews: Readonly<Record<string, CleanupReview>>,
): string {
  return items
    .filter((item) => selected.includes(item.key))
    .map((item) => {
      const state = reviews[item.key]
      const fingerprint = item.row.safe
        ? 'safe'
        : (state?.confirmation?.fingerprint ?? state?.refusal ?? 'pending')
      return `${item.key}:${fingerprint}`
    })
    .sort()
    .join('|')
}

/** One cleanup outcome, shown per row after a partial bulk removal. */
export interface CleanupOutcome {
  readonly key: string
  readonly label: string
  readonly workspaceName: string
  readonly status: 'removed' | 'kept' | 'failed' | 'skipped'
  readonly reason?: string
}

/**
 * Run one preview batch sequentially. Every selected row is attempted, so a
 * failure never hides a later outcome. A review row uses the confirmation that
 * was loaded when its loss was presented; the handler never refetches a fresh
 * fingerprint on click. A Host refusal marks that key stale, so the next
 * attempt requires a new review.
 */
export async function runCleanupBatch(
  items: readonly CleanupItem[],
  reviews: Readonly<Record<string, CleanupReview>>,
  remove: (target: RequestTarget, path: string, confirmation?: Confirmation) => Promise<void>,
): Promise<{ readonly outcomes: CleanupOutcome[]; readonly stale: string[] }> {
  const outcomes: CleanupOutcome[] = []
  const stale: string[] = []
  for (const item of items) {
    const base = {
      key: item.key,
      label: reviews[item.key]?.branch ?? item.row.branch ?? item.row.path,
      workspaceName: item.workspaceName,
    }
    if (rowLocked(item.row, item.list.repo.liveAgents)) {
      outcomes.push({ ...base, status: 'skipped', reason: item.row.reason })
      continue
    }
    try {
      if (item.row.safe) {
        await remove(item.target, item.row.path)
        outcomes.push({ ...base, status: 'removed' })
        continue
      }
      const confirmation = reviews[item.key]?.confirmation
      if (confirmation === undefined) {
        outcomes.push({
          ...base,
          status: 'failed',
          reason: reviews[item.key]?.refusal ?? 'the review did not produce a confirmation',
        })
        continue
      }
      await remove(item.target, item.row.path, confirmation)
      outcomes.push({ ...base, status: 'removed' })
    } catch (error) {
      if (error instanceof Refused) stale.push(item.key)
      outcomes.push({ ...base, status: 'failed', reason: messageOf(error) })
    }
  }
  return { outcomes, stale }
}

// ---------------------------------------------------------------------------
// Tab shell
// ---------------------------------------------------------------------------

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

type View = 'current' | 'workspaces' | 'history'

interface RootBodyProps {
  readonly tab: TabFace
  readonly sessionId: string
  readonly t: Translate
}

/** One selected review row's preloaded loss set for the cleanup preview. */
export interface CleanupReview {
  readonly confirmation?: Confirmation
  readonly commits?: readonly string[]
  readonly files?: readonly { readonly path: string; readonly code: string }[]
  readonly branch?: string | null
  readonly detached?: boolean
  readonly refusal?: string
  readonly loading?: boolean
}

/** Root container: the list and reports read, and every panel action. */
export function RootBody(props: RootBodyProps): ReactNode {
  const { tab, sessionId, t } = props
  const [choice, setChoice] = useState<RequestTarget>({ session: sessionId })
  const [view, setView] = useState<View>('current')
  const [selection, setSelection] = useState<string[] | undefined>(undefined)
  const [explicitSelection, setExplicitSelection] = useState<string[]>([])
  const [filter, setFilter] = useState('')
  const [review, setReview] = useState<{ readonly data: DiffResponse } | undefined>(undefined)
  const [reviewRetry, setReviewRetry] = useState<
    { readonly path: string; readonly label: string } | undefined
  >(undefined)
  const [reviewTab, setReviewTab] = useState<'commits' | 'working'>('commits')
  const [reviewFile, setReviewFile] = useState<string | undefined>(undefined)
  const [acknowledged, setAcknowledged] = useState(false)
  const [cleanup, setCleanup] = useState<CleanupSource[] | undefined>(undefined)
  const [cleanupSelected, setCleanupSelected] = useState<string[]>([])
  const [cleanupReviews, setCleanupReviews] = useState<Record<string, CleanupReview>>({})
  const [cleanupAck, setCleanupAck] = useState<string | undefined>(undefined)
  const cleanupGeneration = useRef(0)
  const [cleanupFailures, setCleanupFailures] = useState<
    readonly { readonly name: string; readonly error: string }[]
  >([])
  const [outcomes, setOutcomes] = useState<CleanupOutcome[] | undefined>(undefined)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [sizesBusy, setSizesBusy] = useState(false)
  const [manualReport, setManualReport] = useState<
    { readonly scope: string; readonly report: SweepReport } | undefined
  >(undefined)

  const list = useRead<ListResponse>(() => requestList(choice))
  const reports = useRead<ReportsResponse>(() => requestReports(choice))
  const overview = useRead<OverviewResponse>(() => requestOverview(choice))
  const sized = useRef(new Set<string>())
  const choiceKey = `${choice.workspace ?? ''}|${choice.session ?? ''}`
  const choiceRef = useRef(choice)
  choiceRef.current = choice

  const applySizes = (payload: SizesResponse): void => {
    list.update((value) => ({
      ...value,
      worktrees: value.worktrees.map((row) => {
        const match = payload.sizes.find((entry) => entry.path === row.path)
        return match === undefined ? row : { ...row, size: match.size }
      }),
    }))
  }

  const runSizes = (rescan: boolean): void => {
    setSizesBusy(true)
    requestSizes(choice, rescan).then(
      (payload) => {
        applySizes(payload)
        setSizesBusy(false)
      },
      (error: unknown) => {
        setSizesBusy(false)
        setNotice(messageOf(error))
      },
    )
  }

  const refresh = (): void => {
    list.reload()
    reports.reload()
    if (view === 'workspaces') overview.reload()
    if (view === 'current') runSizes(false)
  }

  useEffect(() => {
    list.reload()
    reports.reload()
    setSelection(undefined)
    runSizes(false)
    // A new target starts a fresh read; the session id is fixed for the body.
  }, [choiceKey])

  useEffect(() => {
    if (view !== 'workspaces') return
    overview.reload()
  }, [view, choiceKey])

  // A workspace row without a measurement gets one when the overview opens;
  // the last value stays visible until the scan replaces it.
  useEffect(() => {
    if (view !== 'workspaces' || overview.state.phase !== 'ready') return
    const pending = overview.state.value.workspaces.filter(
      (row) => (row.total === null || row.total.bytes === null) && !sized.current.has(row.id),
    )
    if (pending.length === 0) return
    for (const row of pending) sized.current.add(row.id)
    void Promise.all(
      pending.map((row) => requestSizes({ workspace: row.id }, false).catch(() => undefined)),
    ).then(() => overview.reload())
  }, [view, overview.state])

  // Safe rows are selected automatically; an explicit review selection is
  // tracked separately so a refresh that makes a safe row dirty drops it back
  // to review instead of confirming it silently.
  useEffect(() => {
    if (list.state.phase !== 'ready') return
    const value = list.state.value
    const rows = linkedRows(value.worktrees)
    const explicit = new Set(explicitSelection)
    setSelection((previous) => {
      if (previous === undefined) {
        return rows
          .filter((row) => cleanupBucket(row, value.repo.liveAgents) === 'safe')
          .map((row) => row.path)
      }
      return rows
        .filter((row) => !rowLocked(row, value.repo.liveAgents))
        .filter(
          (row) =>
            explicit.has(row.path) ||
            (cleanupBucket(row, value.repo.liveAgents) === 'safe' && previous.includes(row.path)),
        )
        .map((row) => row.path)
    })
  }, [list.state])

  // Load the loss set for every selected review row before the preview can
  // enable a force action. The confirmation is stored, not refetched on click.
  useEffect(() => {
    if (cleanup === undefined) return
    const needed = cleanupItems(cleanup).filter(
      (item) =>
        cleanupSelected.includes(item.key) &&
        cleanupBucket(item.row, item.list.repo.liveAgents) === 'review' &&
        cleanupReviews[item.key] === undefined,
    )
    if (needed.length === 0) return
    const generation = cleanupGeneration.current
    setCleanupReviews((previous) => ({
      ...previous,
      ...Object.fromEntries(needed.map((item) => [item.key, { loading: true }])),
    }))
    for (const item of needed) {
      requestDiff(item.target, item.row.path).then(
        (data) => {
          if (generation !== cleanupGeneration.current) return
          setCleanupReviews((previous) => ({
            ...previous,
            [item.key]:
              data.confirmation === undefined
                ? { refusal: data.refusal ?? t('review.unavailable') }
                : {
                    confirmation: data.confirmation,
                    commits: data.confirmation.commits,
                    files: data.confirmation.files,
                    branch: data.worktree.branch,
                    detached: data.worktree.detached,
                  },
          }))
          if (data.confirmation === undefined) {
            setCleanupSelected((previous) => previous.filter((key) => key !== item.key))
            setNotice(data.refusal ?? t('review.unavailable'))
          }
        },
        (error: unknown) => {
          if (generation !== cleanupGeneration.current) return
          setCleanupReviews((previous) => ({
            ...previous,
            [item.key]: { refusal: messageOf(error) },
          }))
        },
      )
    }
  }, [cleanup, cleanupSelected, cleanupReviews, t])

  useTabRefresh(tab, refresh)

  const switchTarget = (target: RequestTarget): void => {
    setChoice(target)
    setView('current')
    setReview(undefined)
    setReviewRetry(undefined)
    setCleanup(undefined)
    setCleanupSelected([])
    setCleanupReviews({})
    setCleanupAck(undefined)
    setCleanupFailures([])
    setOutcomes(undefined)
    setExplicitSelection([])
  }

  const openReviewPath = (path: string): void => {
    const value = list.state.phase === 'ready' ? list.state.value : undefined
    const row = value?.worktrees.find((entry) => entry.path === path)
    setReviewRetry(undefined)
    setBusy(true)
    setNotice(undefined)
    requestDiff(choice, path).then(
      (data) => {
        setBusy(false)
        setReview({ data })
        setReviewTab(data.commits.length > 0 ? 'commits' : 'working')
        setReviewFile(undefined)
        setAcknowledged(false)
      },
      (error: unknown) => {
        setBusy(false)
        setReviewRetry({ path, label: row?.branch ?? path })
        setNotice(messageOf(error))
      },
    )
  }

  const forceDelete = (): void => {
    if (review === undefined || review.data.confirmation === undefined || !acknowledged) return
    setBusy(true)
    setNotice(undefined)
    const path = review.data.worktree.path
    const label = review.data.worktree.branch ?? path
    deleteWorktree(choice, path, review.data.confirmation).then(
      (outcome: DeleteOutcome) => {
        setBusy(false)
        if (outcome.status === 'removed') {
          setReview(undefined)
          setNotice(t('notice.deleted'))
          refresh()
          return
        }
        // The acknowledgement is bound to exactly one diff+fingerprint pair.
        // A refusal never installs the refreshed fingerprint into the old
        // content: close the review and require a fresh one.
        setReview(undefined)
        setAcknowledged(false)
        setReviewRetry({ path, label })
        setNotice(outcome.reason)
      },
      (error: unknown) => {
        setBusy(false)
        setReview(undefined)
        setAcknowledged(false)
        setReviewRetry({ path, label })
        setNotice(messageOf(error))
      },
    )
  }

  const beginCleanup = (sources: CleanupSource[], selected: string[]): void => {
    cleanupGeneration.current += 1
    setCleanup(sources)
    setCleanupSelected(selected)
    setCleanupReviews({})
    setCleanupAck(undefined)
    setCleanupFailures([])
    setOutcomes(undefined)
  }

  const openCurrentCleanup = (): void => {
    if (list.state.phase !== 'ready') return
    const value = list.state.value
    const sources = [{ target: choice, list: value }]
    const selected =
      selection === undefined
        ? safeKeys(sources)
        : selection
            .filter((path) => {
              const row = value.worktrees.find((entry) => entry.path === path)
              return row !== undefined && !rowLocked(row, value.repo.liveAgents)
            })
            .map((path) => cleanupKey(choice, path))
    beginCleanup(sources, selected)
  }

  const openWorkspaceCleanup = (id: string): void => {
    setBusy(true)
    const target: RequestTarget = { workspace: id }
    requestList(target).then(
      (value) => {
        setBusy(false)
        const sources = [{ target, list: value }]
        beginCleanup(sources, safeKeys(sources))
      },
      (error: unknown) => {
        setBusy(false)
        setNotice(messageOf(error))
      },
    )
  }

  const reviewAll = (): void => {
    if (overview.state.phase !== 'ready') return
    setBusy(true)
    const rows = overview.state.value.workspaces
    const current = overview.state.value.current
    interface Loaded {
      readonly source?: CleanupSource
      readonly failure?: { readonly name: string; readonly error: string }
    }
    void Promise.all(
      rows.map(async (row): Promise<Loaded> => {
        if (row.id === current && list.state.phase === 'ready') {
          return { source: { target: choice, list: list.state.value } }
        }
        try {
          const value = await requestList({ workspace: row.id })
          return { source: { target: { workspace: row.id }, list: value } }
        } catch (error) {
          return { failure: { name: row.name, error: messageOf(error) } }
        }
      }),
    ).then((loaded) => {
      setBusy(false)
      const failures = loaded
        .map((entry) => entry.failure)
        .filter((entry): entry is { name: string; error: string } => entry !== undefined)
      const sources = loaded
        .map((entry) => entry.source)
        .filter((entry): entry is CleanupSource => entry !== undefined)
      if (failures.length > 0) {
        setCleanupFailures(failures)
        setNotice(
          `Some workspaces could not be loaded: ${failures
            .map((failure) => `${failure.name} (${failure.error})`)
            .join(', ')}`,
        )
        return
      }
      if (sources.length === 0) return
      beginCleanup(sources, safeKeys(sources))
    })
  }

  const removeSelected = (): void => {
    if (cleanup === undefined) return
    const items = cleanupItems(cleanup).filter((item) => cleanupSelected.includes(item.key))
    if (items.length === 0) return
    setBusy(true)
    setNotice(undefined)
    void runCleanupBatch(items, cleanupReviews, (target, path, confirmation) =>
      requestRemove(target, path, confirmation).then(() => undefined),
    ).then((batch) => {
      setBusy(false)
      const protectedOutcomes = cleanupItems(cleanup)
        .filter(
          (item) =>
            !cleanupSelected.includes(item.key) && rowLocked(item.row, item.list.repo.liveAgents),
        )
        .map((item) => ({
          key: item.key,
          label: item.row.branch ?? item.row.path,
          workspaceName: item.workspaceName,
          status: 'skipped' as const,
          ...(item.row.reason === undefined ? {} : { reason: item.row.reason }),
        }))
      setOutcomes([...batch.outcomes, ...protectedOutcomes])
      if (batch.stale.length > 0) {
        setCleanupReviews((previous) => {
          const next = { ...previous }
          for (const key of batch.stale) delete next[key]
          return next
        })
        setCleanupAck(undefined)
      }
      refresh()
    })
  }

  const sweep = (): void => {
    const requestedScope = targetKey(choice)
    setBusy(true)
    setNotice(t('notice.sweepRunning'))
    requestSweep(choice).then(
      (swept) => {
        setBusy(false)
        setNotice(swept.reportError === undefined ? t('notice.sweepDone') : swept.reportError)
        if (targetKey(choiceRef.current) !== requestedScope) return
        setManualReport({ scope: requestedScope, report: swept.report })
        reports.reload()
        list.reload()
      },
      (error: unknown) => {
        setBusy(false)
        setNotice(messageOf(error))
      },
    )
  }

  const repo = list.state.phase === 'ready' ? list.state.value.repo : undefined
  const manualForCurrent = manualReportFor(manualReport, choice)
  const reportsCount =
    reports.state.phase === 'ready'
      ? reports.state.value.reports.length +
        (manualForCurrent !== undefined &&
        !reports.state.value.reports.some((report) => report.at === manualForCurrent.at)
          ? 1
          : 0)
      : undefined
  const selected = selection ?? []
  const cleanupSignature =
    cleanup === undefined
      ? ''
      : cleanupSelectionSignature(cleanupItems(cleanup), cleanupSelected, cleanupReviews)
  const cleanupAcknowledged =
    cleanupAck !== undefined && cleanupSignature !== '' && cleanupAck === cleanupSignature
  const body =
    view === 'workspaces'
      ? workspacesContent()
      : view === 'history'
        ? historyContent()
        : currentContent()

  function currentContent(): ReactNode {
    return listContent(
      list.state,
      list.refreshing,
      t,
      () => list.reload(),
      (value) => (
        <CurrentView
          list={value}
          t={t}
          selection={selected}
          busy={busy}
          sizesBusy={sizesBusy}
          onToggle={(path) => {
            const row = value.worktrees.find((entry) => entry.path === path)
            if (row === undefined || rowLocked(row, value.repo.liveAgents)) return
            const currentlySelected = (selection ?? []).includes(path)
            setSelection((previous) =>
              (previous ?? []).includes(path)
                ? (previous ?? []).filter((entry) => entry !== path)
                : [...(previous ?? []), path],
            )
            setExplicitSelection((previous) => {
              if (currentlySelected) return previous.filter((entry) => entry !== path)
              return cleanupBucket(row, value.repo.liveAgents) === 'review'
                ? [...previous, path]
                : previous
            })
          }}
          onClear={() => {
            setSelection([])
            setExplicitSelection([])
          }}
          onReview={(row) => openReviewPath(row.path)}
          onOpenCleanup={openCurrentCleanup}
          onRescan={() => runSizes(true)}
        />
      ),
    )
  }

  function workspacesContent(): ReactNode {
    return listContent(
      overview.state,
      overview.refreshing,
      t,
      () => overview.reload(),
      (value) => (
        <WorkspacesView
          overview={value}
          t={t}
          filter={filter}
          busy={busy}
          sizesBusy={sizesBusy}
          onFilter={setFilter}
          onOpen={(id) => switchTarget({ workspace: id })}
          onCleanUp={openWorkspaceCleanup}
          onReviewAll={reviewAll}
          onRescan={rescanOverview}
        />
      ),
    )
  }

  function rescanOverview(): void {
    const value = overview.state.phase === 'ready' ? overview.state.value : undefined
    const targets = value?.workspaces ?? []
    if (targets.length === 0) return
    setSizesBusy(true)
    const failed: string[] = []
    // An explicit rescan measures every workspace in scope with rescan=true;
    // the previous values stay on screen until the overview reloads.
    void Promise.all(
      targets.map((workspace) =>
        requestSizes({ workspace: workspace.id }, true).catch(() => {
          failed.push(workspace.name)
          return undefined
        }),
      ),
    ).then(() => {
      sized.current.clear()
      setSizesBusy(false)
      if (failed.length > 0) {
        setNotice(`The rescan failed for ${failed.join(', ')}; the last values stay visible.`)
      }
      overview.reload()
    })
  }

  function historyContent(): ReactNode {
    return reportContent(
      reports.state,
      reports.refreshing,
      t,
      () => reports.reload(),
      (value) => (
        <HistoryView
          value={value}
          t={t}
          busy={busy}
          {...(manualForCurrent === undefined ? {} : { extra: manualForCurrent })}
          onBack={() => setView('current')}
          onSweep={sweep}
        />
      ),
    )
  }

  return (
    <div className="dsh-worktrees-panel">
      <PanelHeader
        t={t}
        view={view}
        {...(repo === undefined ? {} : { repo })}
        {...(reportsCount === undefined ? {} : { reportsCount })}
        busy={busy}
        onNavigate={(next) => setView(next)}
        onRefresh={refresh}
      />
      {notice === undefined ? null : (
        <p className="dsh-worktrees-notice" role="status">
          {notice}
          {reviewRetry === undefined ? null : (
            <button
              type="button"
              className="dsh-worktrees-text-action"
              onClick={() => openReviewPath(reviewRetry.path)}
            >
              {t('state.retry')}
            </button>
          )}
          {cleanupFailures.length === 0 ? null : (
            <button type="button" className="dsh-worktrees-text-action" onClick={reviewAll}>
              {t('state.retry')}
            </button>
          )}
        </p>
      )}
      <div className="dsh-worktrees-scroll">{body}</div>
      {review === undefined ? null : (
        <ReviewDialog
          data={review.data}
          t={t}
          tab={reviewTab}
          activeFile={
            reviewFile ??
            (reviewTab === 'commits'
              ? review.data.commitFiles[0]?.path
              : review.data.workingFiles[0]?.path)
          }
          acknowledged={acknowledged}
          busy={busy}
          onTab={(next) => {
            setReviewTab(next)
            setReviewFile(undefined)
          }}
          onFile={setReviewFile}
          onAcknowledge={setAcknowledged}
          onForce={forceDelete}
          onCancel={() => {
            setReview(undefined)
            setAcknowledged(false)
          }}
        />
      )}
      {cleanup === undefined ? null : (
        <CleanupDialog
          sources={cleanup}
          t={t}
          selected={cleanupSelected}
          busy={busy}
          reviews={cleanupReviews}
          acknowledged={cleanupAcknowledged}
          {...(outcomes === undefined ? {} : { outcomes })}
          onToggle={(key) => {
            setCleanupAck(undefined)
            setCleanupSelected((previous) =>
              previous.includes(key)
                ? previous.filter((entry) => entry !== key)
                : [...previous, key],
            )
          }}
          onAcknowledge={(value) => setCleanupAck(value ? cleanupSignature : undefined)}
          onSelectAll={() => {
            setCleanupAck(undefined)
            setCleanupSelected(removableKeys(cleanup))
          }}
          onRemove={removeSelected}
          onCancel={() => {
            setCleanup(undefined)
            setCleanupReviews({})
            setCleanupAck(undefined)
            setOutcomes(undefined)
          }}
        />
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

export interface PanelHeaderProps {
  readonly t: Translate
  readonly view: View
  readonly repo?: RepoFacts
  readonly reportsCount?: number
  readonly busy: boolean
  onNavigate(view: View): void
  onRefresh(): void
}

/** The panel header: title, `All workspaces`, `History N`, and refresh. */
export function PanelHeader(props: PanelHeaderProps): ReactNode {
  const { t } = props
  const title =
    props.view === 'workspaces'
      ? t('workspaces.title')
      : props.view === 'history'
        ? t('history.title')
        : t('title')
  return (
    <header className="dsh-worktrees-header">
      {props.view === 'current' ? null : (
        <button
          type="button"
          className="dsh-worktrees-icon-action"
          aria-label={t('actions.back')}
          title={t('actions.back')}
          onClick={() => props.onNavigate('current')}
        >
          ←
        </button>
      )}
      <span className="dsh-worktrees-title">
        <IconBranchOutlineRegular size={14} />
        <span>{title}</span>
      </span>
      <span className="dsh-worktrees-head-actions">
        <button
          type="button"
          className="dsh-worktrees-nav"
          aria-current={props.view === 'workspaces' ? 'page' : undefined}
          onClick={() => props.onNavigate('workspaces')}
        >
          {t('nav.workspaces')}
        </button>
        <button
          type="button"
          className="dsh-worktrees-nav"
          aria-current={props.view === 'history' ? 'page' : undefined}
          onClick={() => props.onNavigate('history')}
        >
          {t('nav.history')}
          {props.reportsCount === undefined ? null : (
            <span className="dsh-worktrees-count">{props.reportsCount}</span>
          )}
        </button>
        <button
          type="button"
          className="dsh-worktrees-icon-action"
          aria-label={t('actions.refresh')}
          title={t('actions.refresh')}
          disabled={props.busy}
          onClick={props.onRefresh}
        >
          ⟳
        </button>
      </span>
    </header>
  )
}

// ---------------------------------------------------------------------------
// Current workspace
// ---------------------------------------------------------------------------

export interface CurrentViewProps {
  readonly list: ListResponse
  readonly t: Translate
  readonly now?: Date
  readonly selection: readonly string[]
  readonly busy?: boolean
  readonly sizesBusy?: boolean
  onToggle(path: string): void
  onClear(): void
  onReview(row: WorktreeRow): void
  onOpenCleanup(): void
  onRescan(): void
}

/** The cleanup-first current workspace: hero, primary strip, rows, bulk bar. */
export function CurrentView(props: CurrentViewProps): ReactNode {
  const { list, t } = props
  const now = props.now ?? new Date()
  const rows = linkedRows(list.worktrees)
  const live = list.repo.liveAgents
  const buckets = categorize(rows, live)
  const total = measuredTotal(rows)
  const primary = list.worktrees.find((row) => row.primary)
  const workspaceName = list.repo.primary.split(/[\\/]/u).pop() ?? t('title')
  const selectedRows = rows.filter((row) => props.selection.includes(row.path))
  const selectedSize = measuredTotal(selectedRows)
  const selectedReview = selectedRows.some((row) => cleanupBucket(row, live) === 'review')
  const measuredAt = newestMeasuredAt(rows)
  const partial = partialReason(rows)
  return (
    <div className="dsh-worktrees-view">
      <WorkspaceSubline list={list} t={t} />
      <Hero
        t={t}
        name={workspaceName}
        linked={rows.length}
        total={total}
        measuredAt={measuredAt}
        partial={partial}
        now={now}
        buckets={buckets}
      />
      <div className="dsh-worktrees-pick-head">
        <span className="dsh-worktrees-group-label">{t('label.worktrees')}</span>
        <span className="dsh-worktrees-push" />
        {selectedRows.length === 0 ? null : (
          <button type="button" className="dsh-worktrees-text-action" onClick={props.onClear}>
            {t('actions.clearSelection')}
          </button>
        )}
      </div>
      {primary === undefined ? null : <PrimaryStrip row={primary} t={t} now={now} />}
      {rows.length === 0 ? (
        <div className="dsh-worktrees-empty">
          <p className="dsh-worktrees-empty-title">{t('empty.title')}</p>
          <p className="dsh-worktrees-meta">{t('empty.body')}</p>
        </div>
      ) : (
        <div className="dsh-worktrees-rows">
          {rows.map((row) => (
            <WorktreeRowView
              key={row.path}
              row={row}
              t={t}
              now={now}
              liveAgents={live}
              base={list.repo.base}
              checked={props.selection.includes(row.path)}
              busy={props.busy === true}
              onToggle={() => props.onToggle(row.path)}
              onReview={() => props.onReview(row)}
            />
          ))}
        </div>
      )}
      {selectedRows.length === 0 ? null : (
        <section className="dsh-worktrees-bulk" aria-label={t('bulk.selected')}>
          <span className="dsh-worktrees-bulk-info">
            <b>
              {selectedRows.length} {t('bulk.selected')}
            </b>
            {selectedSize.measured ? ` · ${formatBytes(selectedSize.bytes)}` : ''}
            {selectedSize.partial ? ` · ${t('label.partial')}` : ''}
            {selectedSize.reason === undefined ? null : (
              <span className="dsh-worktrees-meta"> · {selectedSize.reason}</span>
            )}
          </span>
          {selectedReview ? (
            <span className="dsh-worktrees-bulk-warn">{t('bulk.warning')}</span>
          ) : (
            <span className="dsh-worktrees-push" />
          )}
          <button
            type="button"
            className="dsh-worktrees-btn dsh-worktrees-btn-danger"
            disabled={props.busy === true}
            onClick={props.onOpenCleanup}
          >
            {`${t('actions.remove')} ${String(selectedRows.length)}…`}
          </button>
        </section>
      )}
      <div className="dsh-worktrees-foot">
        <span className="dsh-worktrees-meta">{t('bulk.locked')}</span>
        <button
          type="button"
          className="dsh-worktrees-text-action"
          title={t('actions.rescan')}
          disabled={props.sizesBusy === true}
          onClick={props.onRescan}
        >
          {t('actions.rescan')}
        </button>
      </div>
    </div>
  )
}

function WorkspaceSubline(props: {
  readonly list: ListResponse
  readonly t: Translate
}): ReactNode {
  const { repo } = props.list
  return (
    <p className="dsh-worktrees-subline">
      <span className="dsh-worktrees-repo">{repo.primary.split(/[\\/]/u).pop()}</span>
      <span className="dsh-worktrees-sep">·</span>
      <span>
        {props.t('review.branch')} <b>{repo.base ?? '—'}</b>
      </span>
      <span className="dsh-worktrees-sep">·</span>
      <span title={props.t('bulk.locked')}>
        auto-clean {repo.sweepAt} · {scopeLabel(repo.scope, props.t)}
      </span>
    </p>
  )
}

interface HeroProps {
  readonly t: Translate
  readonly name: string
  readonly linked: number
  readonly total: { bytes: number; measured: boolean; partial: boolean }
  readonly measuredAt: string | null
  readonly partial: string | null
  readonly now: Date
  readonly buckets: ReturnType<typeof categorize>
}

function Hero(props: HeroProps): ReactNode {
  const { t } = props
  const size = props.total.measured ? formatBytes(props.total.bytes) : null
  const measured = props.measuredAt === null ? null : ageLabel(props.measuredAt, props.now)
  const counts = (
    bucket: keyof typeof props.buckets,
  ): { count: number; bytes: string | null; bytesValue: number } => {
    const value = props.buckets[bucket]
    const measuredBytes = value.rows.some((row) => row.size !== null && row.size.bytes !== null)
    return {
      count: value.rows.length,
      bytes: measuredBytes ? formatBytes(value.bytes) : null,
      bytesValue: measuredBytes ? value.bytes : 0,
    }
  }
  const facts = (['safe', 'review', 'inUse'] as const).map((bucket) => ({
    bucket,
    ...counts(bucket),
  }))
  const totalCounts = facts.reduce((sum, fact) => sum + fact.count, 0)
  const totalBytes = facts.reduce((sum, fact) => sum + fact.bytesValue, 0)
  const useBytes = totalBytes > 0
  const width = (count: number, bytes: number): string => {
    const share = useBytes ? bytes / totalBytes : totalCounts === 0 ? 0 : count / totalCounts
    return `${String(Math.round(share * 1000) / 10)}%`
  }
  return (
    <section className="dsh-worktrees-hero" aria-label={t('hero.linkedSpace')}>
      <div className="dsh-worktrees-hero-num">
        <span className="dsh-worktrees-hero-size">{size ?? '—'}</span>
        <span className="dsh-worktrees-meta">{t('hero.linkedSpace')}</span>
      </div>
      <div className="dsh-worktrees-hero-main">
        <div className="dsh-worktrees-hero-top">
          <b>{props.name}</b>
          <span className="dsh-worktrees-meta">
            {props.linked} {t('hero.linked')}
          </span>
        </div>
        <div className="dsh-worktrees-hero-facts">
          {facts.map((fact) => (
            <span key={fact.bucket} className={`dsh-worktrees-fact is-${fact.bucket}`}>
              <i className={`dsh-worktrees-dot is-${fact.bucket}`} />
              <b>{fact.count}</b> {t(`hero.${fact.bucket}`)}
              {fact.bytes === null ? '' : ` · ${fact.bytes}`}
            </span>
          ))}
        </div>
        <div className="dsh-worktrees-bar" aria-hidden="true">
          <i
            className="is-safe"
            style={{ width: width(facts[0]?.count ?? 0, facts[0]?.bytesValue ?? 0) }}
          />
          <i
            className="is-review"
            style={{ width: width(facts[1]?.count ?? 0, facts[1]?.bytesValue ?? 0) }}
          />
          <i
            className="is-inUse"
            style={{ width: width(facts[2]?.count ?? 0, facts[2]?.bytesValue ?? 0) }}
          />
        </div>
        <div className="dsh-worktrees-meta dsh-worktrees-hero-note">
          {t('hero.primaryExcluded')} ·{' '}
          {measured === null ? t('sizes.never') : `${t('sizes.at')} ${measured}`}
          {props.partial === null ? '' : ` · ${t('label.partial')}: ${props.partial}`}
        </div>
      </div>
    </section>
  )
}

function PrimaryStrip(props: {
  readonly row: WorktreeRow
  readonly t: Translate
  readonly now: Date
}): ReactNode {
  const { row, t } = props
  const size = sizeLabel(row.size)
  return (
    <div className="dsh-worktrees-primary" title={row.reason}>
      <span className="dsh-worktrees-lock" aria-hidden="true">
        ⌂
      </span>
      <span className="dsh-worktrees-primary-main">
        <span className="dsh-worktrees-row-top">
          <b>{row.branch ?? t('row.primary')}</b>
          <span className="dsh-worktrees-chip">{t('row.primaryReason')}</span>
          <span className="dsh-worktrees-meta">
            {t('label.active')} {ageLabel(row.lastActivity, props.now) ?? '—'}
          </span>
        </span>
        <span className="dsh-worktrees-meta dsh-worktrees-path">{row.path}</span>
      </span>
      <span className="dsh-worktrees-row-size">{size ?? ''}</span>
    </div>
  )
}

export interface WorktreeRowViewProps {
  readonly row: WorktreeRow
  readonly t: Translate
  readonly now: Date
  readonly liveAgents: number
  readonly base?: string | null
  readonly checked: boolean
  readonly busy: boolean
  onToggle(): void
  onReview(): void
}

/** One linked row: selectable unless locked, facts, and `View changes`. */
export function WorktreeRowView(props: WorktreeRowViewProps): ReactNode {
  const { row, t } = props
  const locked = rowLocked(row, props.liveAgents)
  const inUseByTurn = props.liveAgents > 0
  const age = ageLabel(row.created, props.now)
  const size = sizeLabel(row.size)
  const facts: ReactNode[] = []
  if (row.unmergedCommits > 0) {
    facts.push(
      <span key="commits" className="dsh-worktrees-fact is-review">
        <i className="dsh-worktrees-dot is-review" />
        {plural(row.unmergedCommits, t('row.commitNotMerged'), t('row.commitsNotMerged'))}
      </span>,
    )
  }
  if (row.merged === true) {
    facts.push(
      <span key="merged" className="dsh-worktrees-fact is-safe">
        <i className="dsh-worktrees-dot is-safe" />
        {`${t('row.mergedInto')} ${props.base ?? t('review.branch')}`}
      </span>,
    )
  }
  if (row.changedFiles > 0) {
    facts.push(
      <span key="files" className="dsh-worktrees-fact is-review">
        <i className="dsh-worktrees-dot is-review" />
        {plural(row.changedFiles, t('row.changedFile'), t('row.changedFiles'))}
      </span>,
    )
  } else if (row.merged === true && row.unmergedCommits === 0) {
    facts.push(
      <span key="clean" className="dsh-worktrees-fact is-safe">
        <i className="dsh-worktrees-dot is-safe" />
        {t('row.clean')}
      </span>,
    )
  }
  if (row.status === 'stalled') {
    const idle = ageLabel(row.lastActivity, props.now)
    facts.push(
      <span key="stalled" className="dsh-worktrees-fact is-review">
        <i className="dsh-worktrees-dot is-review" />
        {idle === null ? t('row.stalled') : `${t('row.stalled')} · ${idle} idle`}
      </span>,
    )
  }
  if (row.detached) {
    facts.push(
      <span key="detached" className="dsh-worktrees-fact">
        <i className="dsh-worktrees-dot" />
        {t('row.detached')}
      </span>,
    )
  }
  const activity = ageLabel(row.lastActivity, props.now)
  facts.push(
    <span key="activity" className="dsh-worktrees-fact">
      <i className="dsh-worktrees-dot" />
      {activity === null ? t('row.activityUnknown') : `${t('label.active')} ${activity}`}
    </span>,
  )
  if (!row.safe && !row.confirmable && !row.permanent) {
    facts.push(
      <span key="unverifiable" className="dsh-worktrees-fact is-inUse">
        <i className="dsh-worktrees-dot is-inUse" />
        {t('row.unverifiable')}
      </span>,
    )
  }
  if (locked) {
    facts.push(
      <span key="inuse" className="dsh-worktrees-fact is-inUse">
        <i className="dsh-worktrees-dot is-inUse" />
        {t(`status.${row.status}`)}
      </span>,
    )
  }
  return (
    <div
      className={`dsh-worktrees-row${locked ? ' is-blocked' : ''}${props.checked ? ' is-selected' : ''}`}
      title={row.reason}
    >
      {locked ? (
        <span
          className="dsh-worktrees-lock"
          role="img"
          aria-label={t('row.inUse')}
          title={t('row.inUse')}
        >
          🔒
        </span>
      ) : (
        <input
          type="checkbox"
          checked={props.checked}
          aria-label={row.branch ?? row.path}
          disabled={props.busy}
          onChange={props.onToggle}
        />
      )}
      <span className="dsh-worktrees-row-main">
        <span className="dsh-worktrees-row-top">
          <b className="dsh-worktrees-row-name">{row.branch ?? row.path}</b>
          {inUseByTurn ? (
            <span className="dsh-worktrees-chip is-inUse">{t('row.inUse')}</span>
          ) : null}
          <span
            className="dsh-worktrees-meta"
            title={`${t('label.created')} ${row.created ?? '—'}`}
          >
            {t('label.created')} {age ?? '—'}
          </span>
        </span>
        <span className="dsh-worktrees-facts">
          {facts.length === 0 ? <span className="dsh-worktrees-meta">{row.reason}</span> : facts}
          {rowHasChanges(row) ? (
            <button
              type="button"
              className="dsh-worktrees-row-link"
              disabled={props.busy}
              onClick={props.onReview}
            >
              {t('actions.viewChanges')}
            </button>
          ) : null}
        </span>
        <span className="dsh-worktrees-meta dsh-worktrees-path">{row.path}</span>
      </span>
      <span className="dsh-worktrees-row-size">{size ?? '—'}</span>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Workspaces overview
// ---------------------------------------------------------------------------

export interface WorkspacesViewProps {
  readonly overview: OverviewResponse
  readonly t: Translate
  readonly now?: Date
  readonly filter: string
  readonly busy?: boolean
  readonly sizesBusy?: boolean
  onFilter(value: string): void
  onOpen(id: string): void
  onCleanUp(id: string): void
  onReviewAll(): void
  onRescan(): void
}

/** Filter rows by name; the current workspace always stays visible and first. */
export function filterWorkspaces(rows: readonly WorkspaceRow[], query: string): WorkspaceRow[] {
  const trimmed = query.trim().toLowerCase()
  if (trimmed === '') return [...rows]
  return rows.filter(
    (row) =>
      row.current ||
      row.name.toLowerCase().includes(trimmed) ||
      row.primary.toLowerCase().includes(trimmed),
  )
}

/** The vertical workspaces overview with per-workspace sizes and cleanup. */
export function WorkspacesView(props: WorkspacesViewProps): ReactNode {
  const { t, overview } = props
  const now = props.now ?? new Date()
  const rows = filterWorkspaces(overview.workspaces, props.filter)
  const linked = overview.workspaces.reduce((sum, row) => sum + row.linked, 0)
  const safe = overview.workspaces.reduce((sum, row) => sum + row.safe.count, 0)
  const review = overview.workspaces.reduce((sum, row) => sum + row.review.count, 0)
  const inUse = overview.workspaces.reduce((sum, row) => sum + row.inUse.count, 0)
  const measured = overview.workspaces.filter(
    (row) => row.total !== null && row.total.bytes !== null,
  )
  const totalBytes = measured.reduce((sum, row) => sum + (row.total?.bytes ?? 0), 0)
  const categoryBytes = (key: 'safe' | 'review' | 'inUse'): number =>
    overview.workspaces.reduce((sum, row) => sum + (row[key].size?.bytes ?? 0), 0)
  const categoryMeasured = (key: 'safe' | 'review' | 'inUse'): boolean =>
    overview.workspaces.some((row) => row[key].size !== null && row[key].size.bytes !== null)
  const safeBytes = categoryBytes('safe')
  const reviewBytes = categoryBytes('review')
  const inUseBytes = categoryBytes('inUse')
  const partial = measured.some((row) => row.total?.partial === true)
  const newest = measured.reduce<string | null>((latest, row) => {
    const at = row.total?.measuredAt ?? null
    return at !== null && (latest === null || Date.parse(at) > Date.parse(latest)) ? at : latest
  }, null)
  const counts = [safe, review, inUse]
  const bytes = [safeBytes, reviewBytes, inUseBytes]
  const useBytes =
    categoryMeasured('safe') || categoryMeasured('review') || categoryMeasured('inUse')
  const totalCategoryBytes = safeBytes + reviewBytes + inUseBytes
  const width = (count: number, value: number): string => {
    const share = useBytes
      ? totalCategoryBytes === 0
        ? 0
        : value / totalCategoryBytes
      : safe + review + inUse === 0
        ? 0
        : count / (safe + review + inUse)
    return `${String(Math.round(share * 1000) / 10)}%`
  }
  return (
    <div className="dsh-worktrees-view">
      <div className="dsh-worktrees-subline">
        <span>{t('workspaces.summary')}</span>
        <span className="dsh-worktrees-sep">·</span>
        <span>
          {overview.workspaces.length} {t('workspaces.count')}
        </span>
        <span className="dsh-worktrees-sep">·</span>
        <span>
          {newest === null ? t('sizes.never') : `${t('sizes.at')} ${ageLabel(newest, now)}`}
        </span>
      </div>
      <section className="dsh-worktrees-hero" aria-label={t('workspaces.summary')}>
        <div className="dsh-worktrees-hero-num">
          <span className="dsh-worktrees-hero-size">
            {measured.length === 0 ? '—' : formatBytes(totalBytes)}
          </span>
          <span className="dsh-worktrees-meta">{t('hero.linkedSpace')}</span>
        </div>
        <div className="dsh-worktrees-hero-main">
          <div className="dsh-worktrees-hero-top">
            <b>{t('workspaces.summary')}</b>
            <span className="dsh-worktrees-meta">
              {linked} {t('workspaces.linked')}
            </span>
          </div>
          <div className="dsh-worktrees-hero-facts">
            <span className="dsh-worktrees-fact is-safe">
              <i className="dsh-worktrees-dot is-safe" />
              <b>{safe}</b> {t('hero.safe')}
              {categoryMeasured('safe') ? ` · ${formatBytes(safeBytes)}` : ''}
            </span>
            <span className="dsh-worktrees-fact is-review">
              <i className="dsh-worktrees-dot is-review" />
              <b>{review}</b> {t('hero.review')}
              {categoryMeasured('review') ? ` · ${formatBytes(reviewBytes)}` : ''}
            </span>
            <span className="dsh-worktrees-fact is-inUse">
              <i className="dsh-worktrees-dot is-inUse" />
              <b>{inUse}</b> {t('hero.inUse')}
              {categoryMeasured('inUse') ? ` · ${formatBytes(inUseBytes)}` : ''}
            </span>
          </div>
          <div className="dsh-worktrees-bar" aria-hidden="true">
            <i className="is-safe" style={{ width: width(counts[0] ?? 0, bytes[0] ?? 0) }} />
            <i className="is-review" style={{ width: width(counts[1] ?? 0, bytes[1] ?? 0) }} />
            <i className="is-inUse" style={{ width: width(counts[2] ?? 0, bytes[2] ?? 0) }} />
          </div>
          <div className="dsh-worktrees-meta dsh-worktrees-hero-note">
            {t('hero.primaryExcluded')} · {t('workspaces.sort')}
            {partial ? ` · ${t('label.partial')}` : ''}
          </div>
        </div>
      </section>
      <div className="dsh-worktrees-list-bar">
        <span className="dsh-worktrees-meta">
          <b>{overview.workspaces.length}</b> {t('workspaces.count')} · <b>{safe}</b>{' '}
          {t('hero.safe')} ·{' '}
          <b>
            {safe === 0
              ? formatBytes(0)
              : categoryMeasured('safe')
                ? formatBytes(safeBytes)
                : t('sizes.never')}
          </b>{' '}
          {t('workspaces.ready')}
        </span>
        <button
          type="button"
          className="dsh-worktrees-text-action is-primary"
          disabled={props.busy === true}
          title={t('actions.reviewAll')}
          onClick={props.onReviewAll}
        >
          {t('actions.reviewAll')}
        </button>
      </div>
      {overview.workspaces.length > 8 ? (
        <div className="dsh-worktrees-ws-tools">
          <input
            type="search"
            className="dsh-worktrees-search"
            placeholder={t('workspaces.filter')}
            aria-label={t('workspaces.filter')}
            value={props.filter}
            onChange={(event) => props.onFilter(event.target.value)}
          />
          <span className="dsh-worktrees-meta">{t('workspaces.sort')}</span>
        </div>
      ) : null}
      {rows.length === 0 ? (
        <div className="dsh-worktrees-empty">
          <p className="dsh-worktrees-empty-title">{t('workspaces.emptyTitle')}</p>
          <p className="dsh-worktrees-meta">{t('workspaces.emptyBody')}</p>
        </div>
      ) : (
        <div className="dsh-worktrees-ws-list">
          {rows.map((row) => (
            <WorkspaceCard
              key={row.id}
              row={row}
              t={t}
              now={now}
              busy={props.busy === true}
              onOpen={() => props.onOpen(row.id)}
              onCleanUp={() => props.onCleanUp(row.id)}
            />
          ))}
        </div>
      )}
      <div className="dsh-worktrees-foot">
        <span className="dsh-worktrees-meta">{t('hero.primaryExcluded')}</span>
        <button
          type="button"
          className="dsh-worktrees-text-action"
          disabled={props.sizesBusy === true}
          onClick={props.onRescan}
        >
          {t('actions.rescan')}
        </button>
      </div>
    </div>
  )
}

function WorkspaceCard(props: {
  readonly row: WorkspaceRow
  readonly t: Translate
  readonly now: Date
  readonly busy: boolean
  onOpen(): void
  onCleanUp(): void
}): ReactNode {
  const { row, t } = props
  const total = row.safe.count + row.review.count + row.inUse.count
  const safeBytes = row.safe.size?.bytes ?? 0
  const reviewBytes = row.review.size?.bytes ?? 0
  const inUseBytes = row.inUse.size?.bytes ?? 0
  const useBytes =
    (row.safe.size !== null && row.safe.size.bytes !== null) ||
    (row.review.size !== null && row.review.size.bytes !== null) ||
    (row.inUse.size !== null && row.inUse.size.bytes !== null)
  const totalBytes = safeBytes + reviewBytes + inUseBytes
  const width = (count: number, value: number): string => {
    const share = useBytes
      ? totalBytes === 0
        ? 0
        : value / totalBytes
      : total === 0
        ? 0
        : count / total
    return `${String(Math.round(share * 1000) / 10)}%`
  }
  return (
    <div className={`dsh-worktrees-ws-card${row.current ? ' is-current' : ''}`}>
      <div className="dsh-worktrees-ws-main">
        <div className="dsh-worktrees-ws-top">
          <span className="dsh-worktrees-row-name">{row.name}</span>
          {row.current ? (
            <span className="dsh-worktrees-chip">{t('workspaces.current')}</span>
          ) : null}
          {row.liveAgents > 0 ? (
            <span className="dsh-worktrees-chip is-inUse">{t('row.inUse')}</span>
          ) : null}
        </div>
        <div className="dsh-worktrees-meta">
          {row.linked} linked · {row.safe.count} {t('hero.safe')} · {row.review.count}{' '}
          {t('hero.review')} · {row.inUse.count} {t('hero.inUse')}
        </div>
        <div className="dsh-worktrees-bar is-small" aria-hidden="true">
          <i className="is-safe" style={{ width: width(row.safe.count, safeBytes) }} />
          <i className="is-review" style={{ width: width(row.review.count, reviewBytes) }} />
          <i className="is-inUse" style={{ width: width(row.inUse.count, inUseBytes) }} />
        </div>
      </div>
      <div className="dsh-worktrees-ws-side">
        <span className="dsh-worktrees-row-size">{sizeLabel(row.total) ?? t('sizes.never')}</span>
        <span className="dsh-worktrees-ws-actions">
          <button type="button" className="dsh-worktrees-text-action" onClick={props.onOpen}>
            {t('workspaces.open')}
          </button>
          <button
            type="button"
            className="dsh-worktrees-text-action is-primary"
            disabled={props.busy}
            onClick={props.onCleanUp}
          >
            {t('workspaces.cleanup')}
          </button>
        </span>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export interface HistoryViewProps {
  readonly value: ReportsResponse
  readonly t: Translate
  readonly now?: Date
  readonly busy?: boolean
  readonly extra?: SweepReport
  onBack(): void
  onSweep(): void
}

/** The sweep log behind the header's History link, with `Sweep now`. */
export function HistoryView(props: HistoryViewProps): ReactNode {
  const { t, value } = props
  const extra = props.extra
  const reports =
    extra === undefined || value.reports.some((report) => report.at === extra.at)
      ? value.reports
      : [...value.reports, extra].sort((left, right) => Date.parse(right.at) - Date.parse(left.at))
  return (
    <div className="dsh-worktrees-view">
      <div className="dsh-worktrees-subline">
        <span>{t('history.title')}</span>
        <span className="dsh-worktrees-sep">·</span>
        <span>{reports.length} recent</span>
      </div>
      <div className="dsh-worktrees-list-bar">
        <span className="dsh-worktrees-meta">{t('history.emptyBody')}</span>
        <button
          type="button"
          className="dsh-worktrees-btn"
          disabled={props.busy === true}
          onClick={props.onSweep}
        >
          {t('actions.sweep')}
        </button>
      </div>
      {value.failure === undefined ? null : <FailureLine failure={value.failure} t={t} />}
      {reports.length === 0 ? (
        <div className="dsh-worktrees-empty">
          <p className="dsh-worktrees-empty-title">{t('history.emptyTitle')}</p>
          <p className="dsh-worktrees-meta">{t('history.emptyBody')}</p>
        </div>
      ) : (
        <div className="dsh-worktrees-history">
          {reports.map((report) => (
            <ReportCard key={report.at} report={report} t={t} now={props.now ?? new Date()} />
          ))}
        </div>
      )}
      <div className="dsh-worktrees-foot">
        <button type="button" className="dsh-worktrees-text-action" onClick={props.onBack}>
          ← {t('title')}
        </button>
        <span className="dsh-worktrees-meta">{t('history.title')}</span>
      </div>
    </div>
  )
}

function FailureLine(props: { readonly failure: ReportFailure; readonly t: Translate }): ReactNode {
  return (
    <p className="dsh-worktrees-error-text" role="alert">
      {props.t('history.failure')}: {props.failure.message}
    </p>
  )
}

function ReportCard(props: {
  readonly report: SweepReport
  readonly t: Translate
  readonly now: Date
}): ReactNode {
  const { t, report } = props
  const at = ageLabel(report.at, props.now) ?? report.at
  return (
    <section className="dsh-worktrees-history-card">
      <header className="dsh-worktrees-row-top">
        <b>{at}</b>
        <span className="dsh-worktrees-meta">
          {t('history.trigger')} {report.trigger}
          {report.base === undefined || report.base === null
            ? ''
            : ` · ${t('review.branch')} ${report.base}`}
        </span>
      </header>
      {report.error === undefined ? null : (
        <p className="dsh-worktrees-error-text">{report.error}</p>
      )}
      {reportSection(t('history.removed'), report.removed, 'is-safe')}
      {reportSection(t('history.kept'), report.kept, 'is-review')}
      {reportSection(t('history.failed'), report.failed, 'is-inUse')}
    </section>
  )
}

function reportSection(label: string, rows: readonly ReportRow[], tone: string): ReactNode {
  if (rows.length === 0) return null
  return (
    <div className="dsh-worktrees-report-section">
      <span className="dsh-worktrees-group-label">
        {label} {rows.length}
      </span>
      <ul className="dsh-worktrees-report-list">
        {rows.map((row) => (
          <li key={`${row.path}-${row.status}`} className="dsh-worktrees-report-row">
            <i className={`dsh-worktrees-dot ${tone}`} />
            <span className="dsh-worktrees-row-name">{row.branch ?? row.path}</span>
            <span className="dsh-worktrees-meta">{row.error ?? row.reason}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Review dialog
// ---------------------------------------------------------------------------

export interface ReviewDialogProps {
  readonly data: DiffResponse
  readonly t: Translate
  readonly now?: Date
  readonly tab: 'commits' | 'working'
  readonly activeFile?: string
  readonly acknowledged: boolean
  readonly busy?: boolean
  onTab(tab: 'commits' | 'working'): void
  onFile(path: string): void
  onAcknowledge(value: boolean): void
  onForce(): void
  onCancel(): void
}

/** The read-only bounded review with the acknowledgement-gated force delete. */
export function ReviewDialog(props: ReviewDialogProps): ReactNode {
  const { data, t } = props
  const now = props.now ?? new Date()
  const row = data.worktree
  const files = props.tab === 'commits' ? data.commitFiles : data.workingFiles
  const active = files.find((file) => file.path === props.activeFile) ?? files[0]
  const confirmation = data.confirmation
  // The Host issues a confirmation only for a verifiable loss set and omits it
  // while a turn is live; that response is the availability authority.
  const forceAvailable = confirmation !== undefined && data.refusal === undefined
  return (
    <>
      <div className="dsh-worktrees-scrim" aria-hidden="true" />
      <section
        className="dsh-worktrees-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={t('review.title')}
      >
        <header className="dsh-worktrees-sheet-head">
          <div>
            <h2 className="dsh-worktrees-sheet-title">{t('review.title')}</h2>
            <p className="dsh-worktrees-meta">
              {row.branch ?? row.path} · {sizeLabel(row.size) ?? t('sizes.never')} ·{' '}
              {t('label.created')} {ageLabel(row.created, now) ?? '—'}
            </p>
          </div>
          <button
            type="button"
            className="dsh-worktrees-icon-action"
            aria-label={t('actions.close')}
            onClick={props.onCancel}
          >
            ✕
          </button>
        </header>
        <div className="dsh-worktrees-review-summary">
          <span className="dsh-worktrees-fact is-review">
            <i className="dsh-worktrees-dot is-review" />
            <b>{row.unmergedCommits}</b> {t('row.commitsNotMerged')}
          </span>
          <span className="dsh-worktrees-fact is-review">
            <i className="dsh-worktrees-dot is-review" />
            <b>{row.changedFiles}</b> {t('row.changedFiles')}
          </span>
          {row.detached ? (
            <span className="dsh-worktrees-chip is-review">{t('review.detachedWarning')}</span>
          ) : (
            <span className="dsh-worktrees-meta">{t('review.branchStays')}</span>
          )}
        </div>
        <div className="dsh-worktrees-tabs" role="tablist" aria-label={t('review.title')}>
          {(['commits', 'working'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={props.tab === tab}
              className={`dsh-worktrees-tab${props.tab === tab ? ' is-active' : ''}`}
              onClick={() => props.onTab(tab)}
            >
              {t(tab === 'commits' ? 'review.commits' : 'review.working')}{' '}
              <span className="dsh-worktrees-count">
                {tab === 'commits' ? data.commits.length : data.workingFiles.length}
              </span>
            </button>
          ))}
        </div>
        {props.tab === 'commits' ? (
          data.commits.length === 0 ? (
            <p className="dsh-worktrees-meta">
              {data.commitsComplete ? t('review.noCommits') : t('review.commitsIncomplete')}
            </p>
          ) : (
            <ul className="dsh-worktrees-commit-list">
              {data.commits.map((commit) => (
                <li key={commit.hash} className="dsh-worktrees-commit">
                  <code>{commit.hash.slice(0, 7)}</code>
                  <b>{commit.subject}</b>
                  <span className="dsh-worktrees-meta">
                    {commit.at === null ? '' : (ageLabel(commit.at, now) ?? '')}
                  </span>
                </li>
              ))}
            </ul>
          )
        ) : null}
        {files.length === 0 ? (
          <p className="dsh-worktrees-meta">{t('review.noFiles')}</p>
        ) : (
          <div className="dsh-worktrees-diff">
            <ul className="dsh-worktrees-diff-files">
              {files.map((file) => (
                <li key={file.path}>
                  <button
                    type="button"
                    className={`dsh-worktrees-diff-file${active?.path === file.path ? ' is-selected' : ''}`}
                    onClick={() => props.onFile(file.path)}
                  >
                    <span className="dsh-worktrees-status-code">{file.code}</span>
                    <span className="dsh-worktrees-path">{file.path}</span>
                    <span className="dsh-worktrees-stats">
                      {file.binary ? (
                        <span className="dsh-worktrees-meta">{t('review.binary')}</span>
                      ) : file.additions === null ? null : (
                        <>
                          <span className="is-add">{`+${String(file.additions)}`}</span>
                          <span className="is-del">{`−${String(file.deletions ?? 0)}`}</span>
                        </>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <DiffBlock file={active} t={t} />
          </div>
        )}
        {data.truncated ? (
          <p className="dsh-worktrees-error-text">
            {t('review.truncated')} {data.truncatedReason ?? ''}
          </p>
        ) : null}
        {data.truncated && data.confirmation !== undefined ? (
          <div className="dsh-worktrees-loss">
            <div className="dsh-worktrees-group-label">{t('review.fullLoss')}</div>
            {data.confirmation.commits.length === 0 ? null : (
              <ul className="dsh-worktrees-report-list">
                {data.confirmation.commits.map((commit) => (
                  <li key={commit} className="dsh-worktrees-commit">
                    {commit}
                  </li>
                ))}
              </ul>
            )}
            {data.confirmation.files.length === 0 ? null : (
              <p className="dsh-worktrees-meta">
                {data.confirmation.files.map((file) => file.path).join(', ')}
              </p>
            )}
          </div>
        ) : null}
        {forceAvailable ? (
          <div className="dsh-worktrees-force">
            <div className="dsh-worktrees-group-label">{t('review.forceTitle')}</div>
            <p className="dsh-worktrees-loss">
              {row.detached ? (
                <>
                  <b>{plural(row.unmergedCommits, t('review.commit'), t('review.commitPlural'))}</b>{' '}
                  {row.unmergedCommits === 1
                    ? t('review.commitNoBranch')
                    : t('review.commitsNoBranch')}{' '}
                  <b>{plural(row.changedFiles, t('review.file'), t('review.files'))}</b>{' '}
                  {row.changedFiles === 1 ? t('review.fileLost') : t('review.filesLost')}{' '}
                  {t('review.ignored')}
                </>
              ) : (
                <>
                  <b>{plural(row.unmergedCommits, t('review.commit'), t('review.commitPlural'))}</b>{' '}
                  {row.unmergedCommits === 1
                    ? t('review.lossCommit')
                    : t('review.lossCommitPlural')}{' '}
                  {t('review.branchStays')}{' '}
                  <b>{plural(row.changedFiles, t('review.file'), t('review.files'))}</b>{' '}
                  {row.changedFiles === 1 ? t('review.lossFile') : t('review.lossFilePlural')}{' '}
                  {t('review.ignored')}
                </>
              )}
            </p>
            <label className="dsh-worktrees-ack">
              <input
                type="checkbox"
                aria-label={t('review.force')}
                checked={props.acknowledged}
                onChange={(event) => props.onAcknowledge(event.target.checked)}
              />
              {row.detached ? t('review.acknowledgeDetached') : t('review.acknowledge')}
            </label>
            <div className="dsh-worktrees-sheet-actions">
              <button type="button" className="dsh-worktrees-btn" onClick={props.onCancel}>
                {t('actions.cancel')}
              </button>
              <button
                type="button"
                className="dsh-worktrees-btn is-danger"
                disabled={!props.acknowledged || props.busy === true}
                onClick={props.onForce}
              >
                {t('review.force')}
              </button>
            </div>
          </div>
        ) : (
          <p className="dsh-worktrees-error-text">
            {t('review.unavailable')}: {data.refusal ?? data.worktree.reason}
          </p>
        )}
      </section>
    </>
  )
}

function DiffBlock(props: {
  readonly file: DiffFile | undefined
  readonly t: Translate
}): ReactNode {
  const { file, t } = props
  if (file === undefined) return <p className="dsh-worktrees-meta">{t('review.noSelection')}</p>
  if (file.notReviewable !== undefined) {
    return (
      <p className="dsh-worktrees-error-text">
        {t('review.notReviewable')}: {file.notReviewable}
      </p>
    )
  }
  if (file.binary) return <p className="dsh-worktrees-meta">{t('review.binary')}</p>
  return (
    <pre className="dsh-worktrees-diff-block">
      {file.diff === '' ? t('review.noSelection') : renderDiffLines(file.diff)}
    </pre>
  )
}

/** One diff line with the add/remove sign and a distance from the file. */
export function renderDiffLines(text: string): ReactNode {
  return text.split('\n').map((line, index) => {
    const sign = line.startsWith('+')
      ? 'is-add'
      : line.startsWith('-')
        ? 'is-del'
        : line.startsWith('@@')
          ? 'is-hunk'
          : ''
    return (
      <span
        key={`${String(index)}:${line.slice(0, 24)}`}
        className={`dsh-worktrees-diff-line ${sign}`}
      >
        {line}
      </span>
    )
  })
}

// ---------------------------------------------------------------------------
// Cleanup preview
// ---------------------------------------------------------------------------

export interface CleanupDialogProps {
  readonly sources: readonly CleanupSource[]
  readonly t: Translate
  readonly selected: readonly string[]
  readonly busy?: boolean
  readonly reviews: Readonly<Record<string, CleanupReview>>
  readonly acknowledged: boolean
  readonly outcomes?: readonly CleanupOutcome[]
  onToggle(key: string): void
  onAcknowledge(value: boolean): void
  onSelectAll(): void
  onRemove(): void
  onCancel(): void
}

/** The cleanup preview: safe selected, review explicit, in-use disabled. */
export function CleanupDialog(props: CleanupDialogProps): ReactNode {
  const { t } = props
  const items = cleanupItems(props.sources)
  const selected = items.filter((item) => props.selected.includes(item.key))
  const removable = items.filter((item) => !rowLocked(item.row, item.list.repo.liveAgents))
  const selectedReview = selected.filter(
    (item) => cleanupBucket(item.row, item.list.repo.liveAgents) === 'review',
  )
  const selectedTotals = measuredTotal(selected.map((item) => item.row))
  const selectedBytes = selectedTotals.bytes
  const selectedPartial = selectedTotals.partial
  const includesReview = selectedReview.length > 0
  const includesDetached = selectedReview.some(
    (item) => props.reviews[item.key]?.detached ?? item.row.detached,
  )
  const reviewStates = selectedReview.map((item) => props.reviews[item.key])
  const reviewsLoading = reviewStates.some((state) => state === undefined || state.loading === true)
  const reviewsRefused = reviewStates.some((state) => state?.refusal !== undefined)
  const reviewsReady =
    !reviewsLoading &&
    !reviewsRefused &&
    reviewStates.every((state) => state?.confirmation !== undefined)
  const forceBlocked = includesReview && (!props.acknowledged || !reviewsReady)
  const groups = (['safe', 'review', 'inUse'] as const).map((bucket) => ({
    bucket,
    items: items.filter((item) => cleanupBucket(item.row, item.list.repo.liveAgents) === bucket),
  }))
  const multiple = props.sources.length > 1
  const firstSource = props.sources[0]
  const title = multiple
    ? t('cleanup.reviewAllTitle')
    : `${t('cleanup.title')} ${firstSource === undefined ? '' : sourceName(firstSource.list)}`.trim()
  return (
    <>
      <div className="dsh-worktrees-scrim" aria-hidden="true" />
      <section className="dsh-worktrees-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <header className="dsh-worktrees-sheet-head">
          <div>
            <h2 className="dsh-worktrees-sheet-title">{title}</h2>
            <p className="dsh-worktrees-meta">{t('cleanup.sub')}</p>
          </div>
          <button
            type="button"
            className="dsh-worktrees-icon-action"
            aria-label={t('actions.close')}
            onClick={props.onCancel}
          >
            ✕
          </button>
        </header>
        <div className="dsh-worktrees-review-summary">
          <span>
            <b>{items.length}</b> {t('cleanup.linked')}
          </span>
          {(['safe', 'review', 'inUse'] as const).map((bucket) => {
            const group = groups.find((entry) => entry.bucket === bucket)
            return (
              <span key={bucket} className={`dsh-worktrees-fact is-${bucket}`}>
                <i className={`dsh-worktrees-dot is-${bucket}`} />
                <b>{group?.items.length ?? 0}</b>{' '}
                {t(bucket === 'inUse' ? 'hero.inUse' : `hero.${bucket}`)}
              </span>
            )
          })}
          <span className="dsh-worktrees-meta">{t('cleanup.primaryExcluded')}</span>
        </div>
        <div className="dsh-worktrees-sheet-body">
          {groups.map((group) =>
            group.items.length === 0 ? null : (
              <div key={group.bucket} className="dsh-worktrees-sheet-group">
                <div className="dsh-worktrees-group-label">
                  {t(`cleanup.${group.bucket}`)}
                  <span className="dsh-worktrees-push" />
                  {group.items.length}
                </div>
                {group.items.map((item) => {
                  const locked = rowLocked(item.row, item.list.repo.liveAgents)
                  const reviewed = props.reviews[item.key]
                  const reviewedBranch = reviewed?.branch ?? item.row.branch
                  const reviewedDetached = reviewed?.detached ?? item.row.detached
                  return (
                    <div
                      key={item.key}
                      className={`dsh-worktrees-sheet-row${locked ? ' is-blocked' : ''}`}
                      title={item.row.reason}
                    >
                      {locked ? (
                        <span
                          className="dsh-worktrees-lock"
                          role="img"
                          aria-label={t(`status.${item.row.status}`)}
                        >
                          🔒
                        </span>
                      ) : (
                        <input
                          type="checkbox"
                          checked={props.selected.includes(item.key)}
                          aria-label={reviewedBranch ?? item.row.path}
                          disabled={props.busy === true}
                          onChange={() => props.onToggle(item.key)}
                        />
                      )}
                      <span className="dsh-worktrees-row-main">
                        <span className="dsh-worktrees-row-top">
                          <b>
                            {multiple ? `${item.workspaceName} · ` : ''}
                            {reviewedBranch ?? item.row.path}
                          </b>
                          <span className="dsh-worktrees-meta">
                            {t('label.created')} {ageLabel(item.row.created, new Date()) ?? '—'}
                          </span>
                          {reviewedDetached ? (
                            <span className="dsh-worktrees-chip is-review">
                              {t('row.detached')}
                            </span>
                          ) : null}
                        </span>
                        <span className="dsh-worktrees-facts">
                          {item.row.unmergedCommits > 0 ? (
                            <span className="dsh-worktrees-fact is-review">
                              <i className="dsh-worktrees-dot is-review" />
                              {plural(
                                item.row.unmergedCommits,
                                t('row.commitNotMerged'),
                                t('row.commitsNotMerged'),
                              )}
                            </span>
                          ) : null}
                          {item.row.changedFiles > 0 ? (
                            <span className="dsh-worktrees-fact is-review">
                              <i className="dsh-worktrees-dot is-review" />
                              {plural(
                                item.row.changedFiles,
                                t('row.changedFile'),
                                t('row.changedFiles'),
                              )}
                            </span>
                          ) : null}
                          {item.row.merged === true && item.row.changedFiles === 0 ? (
                            <span className="dsh-worktrees-fact is-safe">
                              <i className="dsh-worktrees-dot is-safe" />
                              {t('row.clean')}
                            </span>
                          ) : null}
                          {locked ? (
                            <span className="dsh-worktrees-fact is-inUse">
                              <i className="dsh-worktrees-dot is-inUse" />
                              {t(`status.${item.row.status}`)}
                            </span>
                          ) : null}
                        </span>
                      </span>
                      <span className="dsh-worktrees-row-size">
                        {sizeLabel(item.row.size) ?? '—'}
                      </span>
                    </div>
                  )
                })}
                {group.bucket === 'review' ? (
                  <p className="dsh-worktrees-meta">{t('cleanup.noteReview')}</p>
                ) : null}
              </div>
            ),
          )}
          {items.length === 0 ? <p className="dsh-worktrees-meta">{t('cleanup.empty')}</p> : null}
          {selectedReview.length === 0 ? null : (
            <div className="dsh-worktrees-sheet-group">
              <div className="dsh-worktrees-group-label">{t('cleanup.lossInventory')}</div>
              {selectedReview.map((item) => {
                const state = props.reviews[item.key]
                const reviewedBranch = state?.branch ?? item.row.branch
                const reviewedDetached = state?.detached ?? item.row.detached
                return (
                  <div key={item.key} className="dsh-worktrees-loss-item">
                    <b>{`${item.workspaceName} · ${reviewedDetached ? t('row.detached') : (reviewedBranch ?? item.row.path)}`}</b>
                    {state === undefined || state.loading === true ? (
                      <p className="dsh-worktrees-meta">{t('cleanup.reviewLoading')}</p>
                    ) : state.refusal !== undefined ? (
                      <p className="dsh-worktrees-error-text">{state.refusal}</p>
                    ) : (
                      <>
                        {state.commits === undefined || state.commits.length === 0 ? null : (
                          <ul className="dsh-worktrees-report-list">
                            {state.commits.map((commit) => (
                              <li key={commit} className="dsh-worktrees-commit">
                                {commit}
                              </li>
                            ))}
                          </ul>
                        )}
                        {state.files === undefined || state.files.length === 0 ? null : (
                          <p className="dsh-worktrees-meta">
                            {state.files.map((file) => file.path).join(', ')}
                          </p>
                        )}
                        {reviewedDetached ? (
                          <p className="dsh-worktrees-error-text">{t('review.detachedWarning')}</p>
                        ) : (
                          <p className="dsh-worktrees-meta">{t('review.branchStays')}</p>
                        )}
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {props.outcomes === undefined ? null : (
            <div className="dsh-worktrees-outcomes">
              <div className="dsh-worktrees-group-label">{t('cleanup.outcomes')}</div>
              <ul className="dsh-worktrees-report-list">
                {props.outcomes.map((outcome) => (
                  <li key={`${outcome.key}-${outcome.status}`} className="dsh-worktrees-report-row">
                    <i
                      className={`dsh-worktrees-dot is-${outcome.status === 'removed' ? 'safe' : 'review'}`}
                    />
                    <span className="dsh-worktrees-row-name">
                      {multiple ? `${outcome.workspaceName} · ` : ''}
                      {outcome.label}
                    </span>
                    <span className="dsh-worktrees-meta">
                      {t(`cleanup.${outcome.status}`)}
                      {outcome.reason === undefined ? '' : `: ${outcome.reason}`}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        {includesReview ? (
          <>
            <p className="dsh-worktrees-loss">{t('cleanup.loss')}</p>
            {reviewsRefused ? (
              <p className="dsh-worktrees-error-text">{t('cleanup.reviewRequired')}</p>
            ) : null}
            <label className="dsh-worktrees-ack">
              <input
                type="checkbox"
                aria-label={t('cleanup.force')}
                checked={props.acknowledged}
                disabled={props.busy === true || reviewsLoading || reviewsRefused}
                onChange={(event) => props.onAcknowledge(event.target.checked)}
              />
              {includesDetached ? t('review.acknowledgeDetached') : t('cleanup.acknowledge')}
            </label>
          </>
        ) : null}
        <p className="dsh-worktrees-meta dsh-worktrees-sheet-hint">{t('cleanup.ignored')}</p>
        <div className="dsh-worktrees-sheet-foot">
          <span className="dsh-worktrees-bulk-info">
            <b>{selected.length}</b> {t('cleanup.selected')}
            {selectedTotals.measured ? ` · ${formatBytes(selectedBytes)}` : ''}
            {selectedPartial ? ` · ${t('label.partial')}` : ''}
            {selectedTotals.reason === undefined ? null : (
              <span className="dsh-worktrees-meta"> · {selectedTotals.reason}</span>
            )}
          </span>
          <button
            type="button"
            className="dsh-worktrees-text-action"
            disabled={
              props.busy === true || removable.length === 0 || selected.length === removable.length
            }
            onClick={props.onSelectAll}
          >
            {t('cleanup.selectAll')} ({removable.length})
          </button>
          <span className="dsh-worktrees-push" />
          <button type="button" className="dsh-worktrees-btn" onClick={props.onCancel}>
            {t('actions.cancel')}
          </button>
          <button
            type="button"
            className={`dsh-worktrees-btn${includesReview ? ' is-danger' : ' is-primary'}`}
            disabled={props.busy === true || selected.length === 0 || forceBlocked}
            onClick={props.onRemove}
          >
            {includesReview
              ? `${selected.length === 1 ? t('cleanup.force') : t('cleanup.forceMany')} ${String(selected.length)}`
              : `${selected.length === 1 ? t('cleanup.remove') : t('cleanup.removeMany')} ${String(selected.length)}`}
          </button>
        </div>
      </section>
    </>
  )
}
// ---------------------------------------------------------------------------
// Shared content states
// ---------------------------------------------------------------------------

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
      <button type="button" className="dsh-worktrees-btn" onClick={retry}>
        {t('state.retry')}
      </button>
    </div>
  )
}

/** The panel's one style block. */
export const PANEL_CSS = `
.dsh-worktrees-panel {
  container-type: inline-size;
  container-name: worktrees;
  position: relative;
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
  gap: 6px;
  padding: 8px 12px 0;
}
.dsh-worktrees-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
}
.dsh-worktrees-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
}
.dsh-worktrees-nav {
  border: 0;
  background: transparent;
  color: var(--dsw-alias-text-secondary, #4b5563);
  cursor: pointer;
  font: inherit;
  padding: 2px 4px;
  border-radius: 4px;
}
.dsh-worktrees-nav:hover { text-decoration: underline; }
.dsh-worktrees-nav[aria-current='page'] {
  color: var(--dsw-alias-text-primary, #111827);
  font-weight: 600;
}
.dsh-worktrees-count {
  display: inline-block;
  min-width: 14px;
  padding: 0 4px;
  margin-left: 3px;
  border-radius: 8px;
  background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.16));
  font-size: 10px;
  text-align: center;
}
.dsh-worktrees-icon-action {
  border: 0;
  background: transparent;
  color: var(--dsw-alias-text-secondary, #4b5563);
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 3px 5px;
  border-radius: 4px;
}
.dsh-worktrees-scroll {
  min-height: 0;
  overflow: auto;
  padding: 4px 12px 16px;
}
.dsh-worktrees-subline {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin: 2px 0 8px;
  color: var(--dsw-alias-text-tertiary, #6b7280);
  font-size: 11px;
}
.dsh-worktrees-sep { opacity: 0.5; }
.dsh-worktrees-repo { font-weight: 600; }
.dsh-worktrees-meta {
  color: var(--dsw-alias-text-tertiary, #6b7280);
  font-size: 11px;
}
.dsh-worktrees-hero {
  display: flex;
  gap: 10px;
  padding: 10px;
  border: 1px solid var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.24));
  border-radius: 8px;
  background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.06));
}
.dsh-worktrees-hero-num {
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-width: 74px;
}
.dsh-worktrees-hero-size { font-size: 20px; font-weight: 700; letter-spacing: -0.02em; }
.dsh-worktrees-hero-main { flex: 1; min-width: 0; }
.dsh-worktrees-hero-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}
.dsh-worktrees-hero-facts { display: flex; flex-wrap: wrap; gap: 8px; margin: 4px 0; }
.dsh-worktrees-fact { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.dsh-worktrees-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-text-tertiary, #9ca3af);
}
.dsh-worktrees-dot.is-safe { background: #22a06b; }
.dsh-worktrees-dot.is-review { background: #d97706; }
.dsh-worktrees-dot.is-inUse { background: #2563eb; }
.dsh-worktrees-bar {
  display: flex;
  height: 5px;
  overflow: hidden;
  border-radius: 3px;
  background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.16));
}
.dsh-worktrees-bar.is-small { height: 4px; margin-top: 4px; }
.dsh-worktrees-bar > i { display: block; height: 100%; }
.dsh-worktrees-bar > i.is-safe { background: #22a06b; }
.dsh-worktrees-bar > i.is-review { background: #d97706; }
.dsh-worktrees-bar > i.is-inUse { background: #2563eb; }
.dsh-worktrees-hero-note { margin-top: 4px; }
.dsh-worktrees-pick-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 10px 0 4px;
}
.dsh-worktrees-group-label { font-weight: 600; }
.dsh-worktrees-push { flex: 1; }
.dsh-worktrees-text-action {
  border: 0;
  background: transparent;
  color: var(--dsw-alias-text-secondary, #4b5563);
  cursor: pointer;
  font: inherit;
  padding: 2px 4px;
  border-radius: 4px;
}
.dsh-worktrees-text-action:hover { text-decoration: underline; }
.dsh-worktrees-text-action.is-primary { color: var(--dsw-alias-text-accent, #2563eb); }
.dsh-worktrees-primary {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 6px 8px;
  border: 1px dashed var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.32));
  border-radius: 6px;
  margin-bottom: 6px;
}
.dsh-worktrees-primary-main { flex: 1; min-width: 0; }
.dsh-worktrees-lock { opacity: 0.7; width: 14px; text-align: center; }
.dsh-worktrees-chip {
  display: inline-block;
  padding: 0 5px;
  border-radius: 8px;
  background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.16));
  font-size: 10px;
}
.dsh-worktrees-chip.is-inUse { background: rgba(37, 99, 235, 0.16); color: #1d4ed8; }
.dsh-worktrees-chip.is-review { background: rgba(217, 119, 6, 0.16); color: #92400e; }
.dsh-worktrees-row, .dsh-worktrees-ws-card, .dsh-worktrees-history-card, .dsh-worktrees-sheet-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 8px;
  border: 1px solid var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.24));
  border-radius: 6px;
}
.dsh-worktrees-rows, .dsh-worktrees-ws-list, .dsh-worktrees-history {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dsh-worktrees-row.is-selected {
  border-color: var(--dsw-alias-border-strong, rgba(127, 127, 127, 0.5));
  background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.08));
}
.dsh-worktrees-row.is-blocked { background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.05)); }
.dsh-worktrees-row-main { display: flex; flex-direction: column; gap: 3px; flex: 1; min-width: 0; }
.dsh-worktrees-row-top { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; }
.dsh-worktrees-row-name { overflow-wrap: anywhere; }
.dsh-worktrees-facts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.dsh-worktrees-row-size { font-weight: 600; white-space: nowrap; }
.dsh-worktrees-path { overflow-wrap: anywhere; font-family: var(--dsw-alias-font-mono, monospace); font-size: 10px; }
.dsh-worktrees-row-link {
  border: 0;
  background: transparent;
  color: var(--dsw-alias-text-accent, #2563eb);
  cursor: pointer;
  font: inherit;
  padding: 0;
  text-decoration: underline;
}
.dsh-worktrees-row-link:disabled { opacity: 0.5; cursor: default; }
.dsh-worktrees-bulk {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  padding: 8px;
  border: 1px solid var(--dsw-alias-border-strong, rgba(127, 127, 127, 0.4));
  border-radius: 8px;
  position: sticky;
  bottom: 0;
  background: var(--dsw-alias-surface-primary, #ffffff);
}
.dsh-worktrees-bulk-info { font-weight: 600; }
.dsh-worktrees-bulk-warn { color: #92400e; font-size: 11px; }
.dsh-worktrees-btn {
  border: 1px solid var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.32));
  border-radius: 6px;
  background: var(--dsw-alias-surface-primary, #ffffff);
  color: inherit;
  cursor: pointer;
  font: inherit;
  padding: 4px 10px;
}
.dsh-worktrees-btn.is-primary,
.dsh-worktrees-btn-danger {
  border-color: transparent;
  background: var(--dsw-alias-surface-accent, #2563eb);
  color: #ffffff;
}
.dsh-worktrees-btn-danger { background: #b91c1c; }
.dsh-worktrees-btn.is-danger,
.dsh-worktrees-btn.is-danger:disabled {
  border-color: transparent;
  background: #b91c1c;
  color: #ffffff;
}
.dsh-worktrees-btn:disabled { opacity: 0.55; cursor: default; }
.dsh-worktrees-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
}
.dsh-worktrees-empty { padding: 10px 0; }
.dsh-worktrees-empty-title { margin: 0 0 4px; font-weight: 600; }
.dsh-worktrees-error-text { color: var(--dsw-alias-text-danger, #b91c1c); margin: 6px 0; }
.dsh-worktrees-state, .dsh-worktrees-refreshing, .dsh-worktrees-error { padding: 8px 0; }
.dsh-worktrees-list-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 8px 0;
}
.dsh-worktrees-ws-tools { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.dsh-worktrees-search {
  flex: 1;
  min-width: 0;
  font: inherit;
  padding: 3px 6px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.32));
  background: transparent;
  color: inherit;
}
.dsh-worktrees-ws-card { align-items: center; }
.dsh-worktrees-ws-card.is-current { border-color: var(--dsw-alias-border-strong, rgba(127, 127, 127, 0.48)); }
.dsh-worktrees-ws-main { flex: 1; min-width: 0; }
.dsh-worktrees-ws-side { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
.dsh-worktrees-ws-actions { display: flex; gap: 2px; }
.dsh-worktrees-history-card { flex-direction: column; }
.dsh-worktrees-report-section { margin-top: 4px; }
.dsh-worktrees-report-list { list-style: none; margin: 0; padding: 0; }
.dsh-worktrees-report-row { display: flex; align-items: baseline; gap: 6px; padding: 1px 0; }
.dsh-worktrees-notice {
  margin: 6px 12px 0;
  padding: 5px 8px;
  border-radius: 6px;
  background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.12));
}
.dsh-worktrees-scrim {
  position: absolute;
  top: 34px;
  right: 0;
  bottom: 0;
  left: 0;
  background: rgba(17, 24, 39, 0.28);
  z-index: 2;
}
.dsh-worktrees-sheet {
  position: absolute;
  top: 34px;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 3;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: auto;
  padding: 10px 12px 12px;
  background: var(--dsw-alias-surface-primary, #ffffff);
}
.dsh-worktrees-sheet-head { display: flex; align-items: flex-start; gap: 8px; }
.dsh-worktrees-sheet-title { margin: 0 0 2px; font-size: 14px; }
.dsh-worktrees-sheet-head .dsh-worktrees-icon-action { margin-left: auto; }
.dsh-worktrees-review-summary { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; }
.dsh-worktrees-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.24)); margin-bottom: 8px; }
.dsh-worktrees-tab {
  border: 0;
  background: transparent;
  color: var(--dsw-alias-text-secondary, #4b5563);
  cursor: pointer;
  font: inherit;
  padding: 5px 6px;
  border-bottom: 2px solid transparent;
}
.dsh-worktrees-tab.is-active { border-bottom-color: var(--dsw-alias-text-accent, #2563eb); color: var(--dsw-alias-text-primary, #111827); font-weight: 600; }
.dsh-worktrees-commit-list { list-style: none; margin: 0 0 8px; padding: 0; }
.dsh-worktrees-commit { display: flex; gap: 6px; padding: 2px 0; }
.dsh-worktrees-commit code { color: var(--dsw-alias-text-tertiary, #6b7280); }
.dsh-worktrees-diff-files { list-style: none; margin: 0 0 6px; padding: 0; }
.dsh-worktrees-diff-file {
  display: flex;
  align-items: baseline;
  gap: 6px;
  width: 100%;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font: inherit;
  padding: 3px 4px;
  border-radius: 4px;
  text-align: left;
}
.dsh-worktrees-diff-file.is-selected { background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.12)); }
.dsh-worktrees-diff-file .dsh-worktrees-path { flex: 1; }
.dsh-worktrees-status-code { font-family: var(--dsw-alias-font-mono, monospace); font-weight: 600; }
.dsh-worktrees-stats { display: inline-flex; gap: 5px; }
.dsh-worktrees-stats .is-add { color: #15803d; }
.dsh-worktrees-stats .is-del { color: #b91c1c; }
.dsh-worktrees-diff-block {
  margin: 0;
  max-height: 260px;
  overflow: auto;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--dsw-alias-surface-secondary, rgba(127, 127, 127, 0.08));
  font-family: var(--dsw-alias-font-mono, monospace);
  font-size: 10px;
  line-height: 1.45;
}
.dsh-worktrees-diff-line { display: block; white-space: pre; }
.dsh-worktrees-diff-line.is-add { color: #15803d; background: rgba(21, 128, 61, 0.08); }
.dsh-worktrees-diff-line.is-del { color: #b91c1c; background: rgba(185, 28, 28, 0.08); }
.dsh-worktrees-diff-line.is-hunk { color: #1d4ed8; }
.dsh-worktrees-force {
  border: 1px solid var(--dsw-alias-border-warning, #b45309);
  border-radius: 8px;
  margin-top: 10px;
  padding: 8px;
}
.dsh-worktrees-loss { color: #92400e; font-size: 11px; }
.dsh-worktrees-ack { display: flex; align-items: center; gap: 6px; margin: 6px 0; }
.dsh-worktrees-sheet-actions { display: flex; justify-content: flex-end; gap: 6px; }
.dsh-worktrees-sheet-body { display: flex; flex-direction: column; gap: 8px; }
.dsh-worktrees-sheet-group { display: flex; flex-direction: column; gap: 4px; }
.dsh-worktrees-sheet-group .dsh-worktrees-group-label { display: flex; align-items: center; gap: 6px; }
.dsh-worktrees-sheet-row { align-items: center; }
.dsh-worktrees-sheet-row.is-blocked { opacity: 0.7; }
.dsh-worktrees-sheet-hint { margin: 6px 0; }
.dsh-worktrees-sheet-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.24));
}
.dsh-worktrees-outcomes { border-top: 1px dashed var(--dsw-alias-border-subtle, rgba(127, 127, 127, 0.24)); padding-top: 6px; }
@container worktrees (max-width: 520px) {
  .dsh-worktrees-hero { flex-direction: column; }
  .dsh-worktrees-hero-num { flex-direction: row; align-items: baseline; gap: 6px; }
  .dsh-worktrees-ws-card { flex-wrap: wrap; }
  .dsh-worktrees-ws-side { flex-direction: row; align-items: center; justify-content: space-between; width: 100%; }
  .dsh-worktrees-bulk { align-items: flex-start; }
  .dsh-worktrees-bulk-warn { flex-basis: 100%; }
}
`
