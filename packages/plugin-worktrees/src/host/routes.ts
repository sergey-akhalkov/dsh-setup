import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import type { WorktreesConfig } from './config.js'
import {
  type DiffReview,
  FINGERPRINT_MAX_INPUT_BYTES,
  type ReviewedFile,
  readDiffReview,
} from './diff.js'
import {
  type CandidateRead,
  type ChangedFile,
  canonicalPath,
  commitsOutsideBase,
  containedLeaf,
  DigestBudget,
  digestInside,
  type GitOptions,
  mapLimit,
  matchPathIndex,
  type RepositoryFacts,
  readIndexLines,
  type WorktreeFacts,
} from './git.js'
import {
  type PlannedWorktree,
  planRepository,
  planWorktree,
  type RepositoryPlan,
  type WorktreeStatus,
} from './policy.js'
import type { ReportFailure, SweepReport } from './report.js'
import type { SweepOutcome, SweepTrigger } from './sweep.js'

/**
 * The five Host routes behind the Worktrees panel. Every request carries a live
 * session id and, at most, a worktree path the Host matches against a freshly
 * read inventory; the Client never supplies a path that is used directly. A
 * delete re-applies every permanent protection before it looks at a
 * confirmation, and a confirmed unsafe delete is bound to the Host-computed
 * fingerprint of the exact content the owner was shown.
 */

/** The list route: the session workspace's worktree inventory and plan. */
export const WORKTREES_ROUTE = '/api/plugins/dsh-studio-worktrees/list'

/** The detail route: one worktree's commits outside the base and uncommitted files. */
export const WORKTREE_DETAIL_ROUTE = '/api/plugins/dsh-studio-worktrees/detail'

/** The reports route: the stored sweeps and the latest in-memory write failure. */
export const WORKTREE_REPORTS_ROUTE = '/api/plugins/dsh-studio-worktrees/reports'

/** The sweep route: `Sweep now`. */
export const WORKTREE_SWEEP_ROUTE = '/api/plugins/dsh-studio-worktrees/sweep'

/** The remove route: a safe delete or a fingerprint-bound confirmed delete. */
export const WORKTREE_REMOVE_ROUTE = '/api/plugins/dsh-studio-worktrees/remove'

/** The overview route: every workspace known to the Host. */
export const WORKTREE_OVERVIEW_ROUTE = '/api/plugins/dsh-studio-worktrees/overview'

/** The sizes route: measure (or rescan) one workspace's linked checkouts. */
export const WORKTREE_SIZES_ROUTE = '/api/plugins/dsh-studio-worktrees/sizes'

/** The diff route: the bounded read-only review of one worktree. */
export const WORKTREE_DIFF_ROUTE = '/api/plugins/dsh-studio-worktrees/diff'

/** One exact Fetch route of the Host Connection service. */
export interface FetchRoute {
  readonly path: string
  readonly methods: readonly string[]
  readonly requestBody: 'buffered'
  fetch(request: Request): Promise<Response>
}

/** One measured size as the panel receives it. */
export interface WireSize {
  /** null when no complete measurement exists and the latest scan failed. */
  readonly bytes: number | null
  /** ISO instant of the scan that produced the value. */
  readonly measuredAt: string
  /** The scan stopped before the checkout was fully measured. */
  readonly partial: boolean
  readonly reason?: string
}

/** One worktree row as the panel receives it. */
export interface WireWorktree {
  readonly path: string
  readonly branch: string | null
  readonly head: string
  readonly primary: boolean
  readonly status: WorktreeStatus
  readonly reason: string
  readonly permanent: boolean
  readonly safe: boolean
  readonly eligible: boolean
  readonly detached: boolean
  readonly created: string | null
  readonly lastActivity: string | null
  readonly merged: boolean | null
  readonly changedFiles: number
  readonly unmergedCommits: number
  /** The Host can issue a review-bound force confirmation for this row. */
  readonly confirmable: boolean
  /** The last measured disk usage; null until a scan ran. */
  readonly size: WireSize | null
}

/** The list response. */
export interface ListPayload {
  readonly repo: {
    readonly primary: string
    readonly base: string | null
    readonly scope: WorktreesConfig['autoRemove']
    readonly sweepAt: string
    readonly staleDays: number
    readonly minIdleMinutes: number
    /** Agents running a turn in this workspace right now. */
    readonly liveAgents: number
  }
  readonly worktrees: readonly WireWorktree[]
}

/** One uncommitted or untracked file as the panel receives it. */
export interface WireFile {
  readonly path: string
  readonly code: string
  readonly untracked: boolean
}

/** The fingerprint-bound confirmation payload for an unsafe delete. */
export interface ConfirmationPayload {
  readonly fingerprint: string
  readonly reason: string
  readonly commits: readonly string[]
  readonly commitsComplete: boolean
  readonly files: readonly WireFile[]
  readonly filesComplete: boolean
}

/** The detail response. */
export interface DetailPayload {
  readonly worktree: WireWorktree
  readonly commits: readonly string[]
  readonly commitsComplete: boolean
  readonly files: readonly WireFile[]
  readonly filesComplete: boolean
  readonly confirmation?: ConfirmationPayload
  /** Why no confirmation can be issued; the delete is refused. */
  readonly refusal?: string
}

/** The reports response. */
export interface ReportsPayload {
  readonly reports: readonly SweepReport[]
  readonly failure?: ReportFailure
}

/** The sweep response. */
export interface SweepPayload {
  readonly report: SweepReport
  readonly reportError?: string
}

/** The remove response. */
export interface RemovePayload {
  readonly ok: true
  readonly path: string
  readonly forced: boolean
}

/** One cleanup category's linked count and measured size. */
export interface WireCategory {
  readonly count: number
  readonly size: WireSize | null
}

/** One workspace row of the vertical overview. */
export interface WireWorkspace {
  /** The Host-issued identifier, never a caller-supplied path. */
  readonly id: string
  readonly name: string
  readonly primary: string
  readonly base: string | null
  readonly current: boolean
  readonly linked: number
  readonly liveAgents: number
  readonly safe: WireCategory
  readonly review: WireCategory
  readonly inUse: WireCategory
  /** Every linked row's measured size; the primary checkout is excluded. */
  readonly total: WireSize | null
}

/** The overview response. */
export interface OverviewPayload {
  readonly current: string | null
  readonly workspaces: readonly WireWorkspace[]
}

/** One checkout's measurement in a sizes response. */
export interface WireSizedPath {
  readonly path: string
  readonly size: WireSize | null
}

/** The sizes response: every checkout of the requested workspace. */
export interface SizesPayload {
  readonly sizes: readonly WireSizedPath[]
}

/** One reviewed file as the panel receives it. */
export interface WireDiffFile {
  readonly path: string
  readonly code: string
  readonly untracked: boolean
  readonly additions: number | null
  readonly deletions: number | null
  readonly binary: boolean
  readonly diff: string
  readonly truncated: boolean
  readonly notReviewable?: string
}

/** One reviewed commit as the panel receives it. */
export interface WireDiffCommit {
  readonly hash: string
  readonly subject: string
  readonly at: string | null
}

/** The bounded change review of one linked worktree. */
export interface DiffPayload {
  readonly worktree: WireWorktree
  readonly base: string | null
  readonly detached: boolean
  readonly commits: readonly WireDiffCommit[]
  readonly commitsComplete: boolean
  readonly commitFiles: readonly WireDiffFile[]
  readonly workingFiles: readonly WireDiffFile[]
  readonly truncated: boolean
  readonly truncatedReason?: string
  /** The exact loss the force confirmation carries; absent when unverifiable. */
  readonly confirmation?: ConfirmationPayload
  /** Why force delete is unavailable; the review is still readable. */
  readonly refusal?: string
}

/**
 * The Host-side workspace registry the overview, sizes, and retained-workspace
 * addressing read. Every identifier is issued here, so a request never names a
 * path the Host has not resolved itself.
 */
export interface WorktreeViews {
  /**
   * The retained workspace and the Git common directory it was enrolled with.
   * The Host verifies the path still resolves to that repository; undefined
   * means the identifier is unknown or the path now holds another repository.
   */
  workspaceById(
    id: string,
  ): Promise<{ workspace: string; commonDir: string; commonId: string } | undefined>
  /** Every retained workspace with its cached sizes and category counts. */
  overview(currentWorkspace: string | undefined): Promise<OverviewPayload>
  /** Measure one workspace's checkouts; a rescan bypasses a fresh cache. */
  measure(
    workspace: string,
    rescan: boolean,
    expectedCommonDir?: string,
  ): Promise<Map<string, WireSize>>
  /** The cached sizes of the given paths; never scans. */
  cachedSizes(paths: readonly string[]): ReadonlyMap<string, WireSize>
  /**
   * The recorded report-write failure of a Host-issued id, readable without a
   * fresh repository lookup so an unverifiable identity cannot hide it.
   */
  retainedFailure?(id: string): ReportFailure | undefined
}

/** What the routes need from the Host wiring. */
export interface WorktreeRoutesHost {
  readonly config: WorktreesConfig
  now(): number
  /** The workspace of a live session, or undefined when the session is not live. */
  workspaceOf(sessionId: string): string | undefined
  readRepository(workspace: string): Promise<RepositoryFacts>
  /** A focused re-read of one candidate, used immediately before a removal. */
  readCandidate(
    workspace: string,
    path: string,
    expectedCommonDir?: string,
    expectedCommonId?: string,
  ): Promise<CandidateRead | undefined>
  /** One bounded status-only inventory at a checkout path. */
  readonly readStatus?: (path: string) => Promise<{
    readonly changed: readonly ChangedFile[]
    readonly complete: boolean
    readonly issue?: string
  }>
  /** Agents executing a turn in this workspace right now. */
  liveAgentCount(workspace: string): Promise<number>
  /**
   * The live set again, synchronously: a turn that started during a read is
   * counted without another await before a removal.
   */
  liveAgentCountNow?(workspace: string): number
  /** Run (or refuse as already running) one sweep for the workspace's repository. */
  sweep(
    workspace: string,
    trigger: SweepTrigger,
    expectedCommonDir?: string,
    expectedCommonId?: string,
  ): Promise<SweepOutcome>
  /** The stored reports and the latest in-memory report-write failure. */
  reports(
    workspace: string,
    expectedCommonDir?: string,
    expectedCommonId?: string,
  ): Promise<ReportsPayload>
  /** Remove one checkout; the caller has already applied the delete policy. */
  remove(primary: string, path: string, force: boolean): Promise<void>
  /** The Host's Git seam for review reads; tests inject a recording runner. */
  readonly git?: GitOptions
  /** The workspace registry; tests and hosts without it register the base routes only. */
  readonly views?: WorktreeViews
}

function jsonResponse(status: number, body: unknown): Response {
  return Response.json(body, { status })
}

function errorResponse(
  status: number,
  message: string,
  extra: Record<string, unknown> = {},
): Response {
  return jsonResponse(status, { error: message, ...extra })
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function iso(ms: number): string | null {
  if (!Number.isFinite(ms) || ms <= 0) return null
  return new Date(ms).toISOString()
}

function wireRow(
  row: PlannedWorktree,
  size: WireSize | null = null,
  confirmable = false,
): WireWorktree {
  return {
    path: row.path,
    branch: row.branch ?? null,
    head: row.head,
    primary: row.primary,
    status: row.status,
    reason: row.reason,
    permanent: row.permanent,
    safe: row.safe,
    eligible: row.eligible,
    detached: row.detached,
    created: iso(row.createdMs),
    lastActivity: iso(row.lastActivityMs),
    merged: row.merged,
    changedFiles: row.changedFiles,
    unmergedCommits: row.unmergedCommits,
    confirmable,
    size,
  }
}

function wireFile(file: ChangedFile): WireFile {
  return { path: file.path, code: file.code, untracked: file.untracked }
}

/**
 * The displayed changed-file list. A verified differing flagged file is hidden
 * from Git status, so it is added after the ordinary entries; the refusal still
 * blocks its deletion.
 */
function detailFiles(facts: WorktreeFacts): WireFile[] {
  const files = facts.changed.map(wireFile)
  const listed = new Set(files.map((file) => file.path))
  for (const file of facts.flagged) {
    if (file.differs && !listed.has(file.path)) {
      files.push({ path: file.path, code: 'M', untracked: false })
      listed.add(file.path)
    }
  }
  return files
}

/** Plan one candidate against its own identity read. */
function planCandidate(
  facts: WorktreeFacts,
  identity: { readonly primary: string; readonly base?: string },
  host: WorktreeRoutesHost,
  liveAgents: number,
): PlannedWorktree {
  return planWorktree(
    facts,
    {
      primary: identity.primary,
      ...(identity.base === undefined ? {} : { base: identity.base }),
    },
    host.config,
    host.now(),
    liveAgents,
  )
}

/** A stable comparison of the bounded status inventory. */
function statusKey(changed: readonly ChangedFile[]): string {
  return changed
    .map((file) => `${file.path}\u0000${file.code}`)
    .sort()
    .join('\u0001')
}

/** Match a caller's path against the fresh inventory without folding distinct checkouts. */
function matchRow<T>(
  items: readonly T[],
  pathOf: (item: T) => string,
  wanted: string,
): T | undefined {
  const index = matchPathIndex(items.map(pathOf), wanted)
  return index === -1 ? undefined : items[index]
}

/** A changed candidate refusal that still names the refreshed inventory. */
async function changedCandidateResponse(
  candidate: CandidateRead,
  host: WorktreeRoutesHost,
  workspace: string,
): Promise<Response> {
  // The refreshed details are built after asynchronous reads; sample the
  // synchronous live set now. A Host without it is treated as live, so the
  // refusal never installs a confirmation the older count promised.
  const currentAgents = host.liveAgentCountNow?.(workspace) ?? Number.POSITIVE_INFINITY
  const row = planCandidate(candidate.facts, candidate.identity, host, currentAgents)
  return errorResponse(
    409,
    candidate.changedReason ?? 'The checkout changed during verification.',
    {
      detail: await detailOf(
        row,
        candidate.facts,
        candidate.identity.baseCommit,
        null,
        liveTurnRefusal(currentAgents),
      ),
    },
  )
}

/** The refreshed detail payload for a refusal that still has a current candidate read. */
async function refreshedDetail(
  candidate: CandidateRead,
  host: WorktreeRoutesHost,
  workspace: string,
): Promise<{ detail: DetailPayload }> {
  const agents = host.liveAgentCountNow?.(workspace) ?? Number.POSITIVE_INFINITY
  const row = planCandidate(candidate.facts, candidate.identity, host, agents)
  return {
    detail: await detailOf(
      row,
      candidate.facts,
      candidate.identity.baseCommit,
      null,
      liveTurnRefusal(agents),
    ),
  }
}

/** Whether the Host can review and confirm a force delete for this row. */
export function rowConfirmable(
  row: PlannedWorktree,
  facts: WorktreeFacts | undefined,
  baseCommit: string | undefined,
  liveAgents: number,
): boolean {
  if (
    facts === undefined ||
    row.permanent ||
    row.safe ||
    row.status === 'unknown-base' ||
    baseCommit === undefined ||
    liveAgents > 0
  ) {
    return false
  }
  return confirmationRefusal(row, facts, baseCommit) === undefined
}

function listPayload(
  plan: RepositoryPlan,
  facts: RepositoryFacts,
  config: WorktreesConfig,
  cached: ReadonlyMap<string, WireSize>,
): ListPayload {
  const worktrees = new Map(facts.worktrees.map((entry) => [entry.checkout.path, entry]))
  return {
    repo: {
      primary: plan.primary,
      base: plan.base ?? null,
      scope: config.autoRemove,
      sweepAt: config.sweepAt,
      staleDays: config.staleDays,
      minIdleMinutes: config.minIdleMinutes,
      liveAgents: plan.liveAgents,
    },
    worktrees: plan.worktrees.map((row) =>
      wireRow(
        row,
        cached.get(row.path) ?? null,
        rowConfirmable(row, worktrees.get(row.path), facts.baseCommit, plan.liveAgents),
      ),
    ),
  }
}

async function planWorkspace(
  host: WorktreeRoutesHost,
  workspace: string,
  expectedCommonDir?: string,
): Promise<{ facts: RepositoryFacts; plan: RepositoryPlan }> {
  const facts = await host.readRepository(workspace)
  if (expectedCommonDir !== undefined && facts.commonDir !== expectedCommonDir) {
    throw new Error('the workspace no longer resolves to its enrolled repository')
  }
  return {
    facts,
    plan: planRepository(facts, host.config, host.now(), await host.liveAgentCount(workspace)),
  }
}

/**
 * A cheap change indicator for one checkout-relative path: content digesting
 * cannot see an edit to a file hashed before it, so the caller compares these
 * signatures before and after the hash pass.
 */
async function fileSignature(root: string, relative: string): Promise<string> {
  const leaf = await containedLeaf(root, relative)
  if (leaf === undefined) {
    throw new Error(`"${relative}" resolves outside the checkout`)
  }
  try {
    const stats = await lstat(leaf.path, { bigint: true })
    return `${String(stats.dev)}:${String(stats.ino)}:${String(stats.size)}:${String(stats.mtimeNs)}:${String(stats.mode)}`
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'deleted'
    throw error
  }
}

/**
 * The sha256 of the exact head, its branch ref or detached state, the full
 * commits outside the base branch, the content of every changed file (a symlink
 * by its target bytes), and the index entries (mode, blob id, stage) for those
 * paths. A new path, new working content, an index-only change, another commit,
 * a changed head, or a detach/rebranch changes it.
 */
export async function worktreeFingerprint(
  facts: WorktreeFacts,
  baseCommit: string,
  git: GitOptions = {},
): Promise<{ fingerprint: string; commits: readonly string[]; commitsComplete: boolean }> {
  const commits = await commitsOutsideBase(
    facts.checkout.path,
    baseCommit,
    facts.checkout.head,
    git,
  )
  if (!commits.complete) {
    throw new Error('the commits outside the base branch are too many to review')
  }
  const paths = [...facts.changed].map((file) => file.path).sort()
  if (paths.some((path) => path.endsWith('/'))) {
    throw new Error('an opaque directory is part of the worktree')
  }
  // One shared byte budget charged by the bytes actually read; bounded
  // concurrency keeps thousands of tiny changes from exhausting file handles,
  // and a file growing after its stat still counts against the same limit. The
  // containment check inside digestInside refuses an intermediate link before
  // the external file is opened. Change indicators are taken before and after
  // the pass so an edit to an already-hashed file invalidates the fingerprint.
  const budget = new DigestBudget(FINGERPRINT_MAX_INPUT_BYTES)
  const before = await mapLimit(paths, 4, (path) => fileSignature(facts.checkout.path, path))
  const files = await mapLimit(paths, 4, async (path) => {
    const file = facts.changed.find((entry) => entry.path === path) as ChangedFile
    return {
      path,
      code: file.code,
      digest: await digestInside(facts.checkout.path, path, budget),
    }
  })
  const indexLines = await readIndexLines(facts.checkout.path, paths, git)
  // The index read is the last input; compare the indicators after it so an
  // edit to a file hashed earlier in this pass is still seen.
  const after = await mapLimit(paths, 4, (path) => fileSignature(facts.checkout.path, path))
  if (before.some((signature, index) => signature !== after[index])) {
    throw new Error('the worktree changed while its fingerprint was computed')
  }
  const canonical = JSON.stringify({
    path: facts.checkout.path,
    head: facts.checkout.head,
    branch: facts.checkout.branch ?? null,
    detached: facts.checkout.detached,
    commits: commits.commits,
    files,
    indexLines,
  })
  return {
    fingerprint: createHash('sha256').update(canonical).digest('hex'),
    commits: commits.commits,
    commitsComplete: true,
  }
}

/** Why a confirmation cannot be issued for an unsafe row, or undefined when it can. */
export function confirmationRefusal(
  row: PlannedWorktree,
  facts: WorktreeFacts,
  baseCommit: string | undefined,
): string | undefined {
  if (row.permanent) return row.reason
  if (row.status === 'unknown-base' || baseCommit === undefined) {
    return 'ancestry against the base branch is unavailable, so the deletion cannot be reviewed'
  }
  if (!facts.statusComplete) return facts.statusIssue ?? 'the status read is incomplete'
  if (!facts.activityComplete) return facts.activityIssue ?? 'the activity read is incomplete'
  if (!facts.unmergedComplete) {
    return 'the commits outside the base branch could not be fully listed'
  }
  if (!facts.flaggedComplete) return facts.flaggedIssue ?? 'the flagged-file state is incomplete'
  if (facts.flagged.some((file) => file.differs)) {
    return 'a flagged file differs from the index and its content cannot be verified'
  }
  if (facts.submodulePopulated) {
    return 'the checkout contains a populated submodule whose files cannot be inventoried'
  }
  return undefined
}

/** Why a live turn blocks removal independently of the displayed status. */
function liveTurnRefusal(liveAgents: number): string | undefined {
  return liveAgents > 0
    ? 'An agent is running a turn in this workspace; removal is refused until the turn ends'
    : undefined
}

/**
 * The synchronous live-set check every direct removal requires. A Host without
 * the callback cannot prove no turn started during the candidate reads, so it
 * refuses instead of reusing an older count.
 */
function currentLiveRefusal(host: WorktreeRoutesHost, workspace: string): string | undefined {
  if (host.liveAgentCountNow === undefined) {
    return 'The Host cannot establish a current live-agent count, so removal is refused'
  }
  return liveTurnRefusal(host.liveAgentCountNow(workspace))
}

async function confirmationOf(
  row: PlannedWorktree,
  facts: WorktreeFacts,
  baseCommit: string,
  git: GitOptions = {},
): Promise<ConfirmationPayload> {
  const fingerprint = await worktreeFingerprint(facts, baseCommit, git)
  return {
    fingerprint: fingerprint.fingerprint,
    reason: row.reason,
    commits: facts.unmerged,
    commitsComplete: facts.merged === undefined ? false : facts.unmergedComplete,
    files: facts.changed.map(wireFile),
    filesComplete: facts.statusComplete,
  }
}

interface ConfirmationAttempt {
  readonly confirmation?: ConfirmationPayload
  readonly refusal?: string
}

/** Build a confirmation, or the reason none can be issued (budget, boundary, base). */
async function confirmationAttempt(
  row: PlannedWorktree,
  facts: WorktreeFacts,
  baseCommit: string | undefined,
  git: GitOptions = {},
): Promise<ConfirmationAttempt> {
  if (row.safe) return {}
  const refusal = confirmationRefusal(row, facts, baseCommit)
  if (refusal !== undefined) return { refusal }
  if (baseCommit === undefined) {
    return {
      refusal:
        'ancestry against the base branch is unavailable, so the deletion cannot be reviewed',
    }
  }
  try {
    return { confirmation: await confirmationOf(row, facts, baseCommit, git) }
  } catch (error) {
    return { refusal: errorText(error) }
  }
}

async function detailOf(
  row: PlannedWorktree,
  facts: WorktreeFacts,
  baseCommit: string | undefined,
  size: WireSize | null = null,
  liveRefusal?: string,
): Promise<DetailPayload> {
  const payload = (confirmable: boolean): DetailPayload => ({
    worktree: wireRow(row, size, confirmable),
    commits: facts.unmerged,
    // Without ancestry no commit list is meaningful, so it is not "empty".
    commitsComplete: facts.merged === undefined ? false : facts.unmergedComplete,
    files: detailFiles(facts),
    filesComplete: facts.statusComplete,
  })
  // A live turn is a permanent refusal independent of the displayed status, so
  // a dirty, unmerged, detached, or manual row cannot be confirmed while it runs.
  if (liveRefusal !== undefined) return { ...payload(false), refusal: liveRefusal }
  if (row.safe) return payload(false)
  const attempt = await confirmationAttempt(row, facts, baseCommit)
  if (attempt.confirmation !== undefined) {
    return { ...payload(true), confirmation: attempt.confirmation }
  }
  return {
    ...payload(false),
    ...(attempt.refusal === undefined ? {} : { refusal: attempt.refusal }),
  }
}

function wireDiffFile(file: ReviewedFile): WireDiffFile {
  return {
    path: file.path,
    code: file.code,
    untracked: file.untracked,
    additions: file.additions,
    deletions: file.deletions,
    binary: file.binary,
    diff: file.diff,
    truncated: file.truncated,
    ...(file.notReviewable === undefined ? {} : { notReviewable: file.notReviewable }),
  }
}

/** One request's session or Host-issued workspace id. */
interface RequestTarget {
  readonly session?: string
  readonly workspace?: string
}

function queryTarget(request: Request): RequestTarget {
  const params = new URL(request.url).searchParams
  const session = params.get('session')
  const workspace = params.get('workspace')
  return {
    ...(session === null ? {} : { session }),
    ...(workspace === null ? {} : { workspace }),
  }
}

function bodyTarget(body: Record<string, unknown> | undefined): RequestTarget {
  const session = typeof body?.session === 'string' ? body.session : undefined
  const workspace = typeof body?.workspace === 'string' ? body.workspace : undefined
  return {
    ...(session === undefined ? {} : { session }),
    ...(workspace === undefined ? {} : { workspace }),
  }
}

async function bodyOf(request: Request): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed: unknown = await request.json()
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Resolve a request's target to a workspace: a live session directory, or a
 * Host-issued identifier for a workspace retained after its last session. A
 * caller-supplied path is never resolved, and a retained id is re-proved
 * against its enrolled Git common directory.
 */
interface ResolvedWorkspace {
  readonly workspace: string
  readonly commonDir?: string
  readonly commonId?: string
}

async function workspaceFor(
  host: WorktreeRoutesHost,
  target: RequestTarget,
): Promise<ResolvedWorkspace | { response: Response }> {
  if (target.workspace !== undefined) {
    const found = await host.views?.workspaceById(target.workspace)
    if (found === undefined) {
      return { response: errorResponse(400, 'That workspace is not known in this host.') }
    }
    return { workspace: found.workspace, commonDir: found.commonDir, commonId: found.commonId }
  }
  if (target.session === undefined || target.session === '') {
    return { response: errorResponse(400, 'A session id or workspace id is required.') }
  }
  const workspace = host.workspaceOf(target.session)
  if (workspace === undefined) {
    return { response: errorResponse(400, 'The session is not live in this host.') }
  }
  return { workspace }
}

/** Build the five Fetch routes over one Host wiring. */
export function createWorktreeRoutes(host: WorktreeRoutesHost): FetchRoute[] {
  return [
    {
      path: WORKTREES_ROUTE,
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch(request) {
        const resolved = await workspaceFor(host, queryTarget(request))
        if ('response' in resolved) return resolved.response
        try {
          const { plan, facts } = await planWorkspace(host, resolved.workspace, resolved.commonDir)
          const cached = host.views?.cachedSizes(plan.worktrees.map((row) => row.path)) ?? new Map()
          return jsonResponse(200, listPayload(plan, facts, host.config, cached))
        } catch (error) {
          return errorResponse(500, errorText(error))
        }
      },
    },
    {
      path: WORKTREE_DETAIL_ROUTE,
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch(request) {
        const resolved = await workspaceFor(host, queryTarget(request))
        if ('response' in resolved) return resolved.response
        const wantedRaw = new URL(request.url).searchParams.get('path') ?? ''
        if (wantedRaw === '') return errorResponse(400, 'A worktree path is required.')
        const wanted = await canonicalPath(wantedRaw)
        try {
          const { facts, plan } = await planWorkspace(host, resolved.workspace, resolved.commonDir)
          const row = matchRow(plan.worktrees, (entry) => entry.path, wanted)
          const worktree =
            row === undefined
              ? undefined
              : matchRow(facts.worktrees, (entry) => entry.checkout.path, row.path)
          if (row === undefined || worktree === undefined) {
            return errorResponse(400, 'That path is not a linked worktree in this workspace.')
          }
          const size = host.views?.cachedSizes([row.path]).get(row.path) ?? null
          return jsonResponse(
            200,
            await detailOf(row, worktree, facts.baseCommit, size, liveTurnRefusal(plan.liveAgents)),
          )
        } catch (error) {
          return errorResponse(500, errorText(error))
        }
      },
    },
    {
      path: WORKTREE_REPORTS_ROUTE,
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch(request) {
        const target = queryTarget(request)
        let resolved: ResolvedWorkspace
        if (target.workspace !== undefined) {
          const found = await host.views?.workspaceById(target.workspace)
          if (found === undefined) {
            // The retained id is still known even when the repository cannot be
            // re-proved; its recorded write failure is the only safe payload.
            const failure = host.views?.retainedFailure?.(target.workspace)
            if (failure !== undefined) return jsonResponse(200, { reports: [], failure })
            return errorResponse(400, 'That workspace is not known in this host.')
          }
          resolved = found
        } else {
          const viaSession = await workspaceFor(host, target)
          if ('response' in viaSession) return viaSession.response
          resolved = viaSession
        }
        try {
          return jsonResponse(
            200,
            await host.reports(resolved.workspace, resolved.commonDir, resolved.commonId),
          )
        } catch (error) {
          return errorResponse(500, errorText(error))
        }
      },
    },
    {
      path: WORKTREE_SWEEP_ROUTE,
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        const body = await bodyOf(request)
        const resolved = await workspaceFor(host, bodyTarget(body))
        if ('response' in resolved) return resolved.response
        try {
          const outcome = await host.sweep(
            resolved.workspace,
            'manual',
            resolved.commonDir,
            resolved.commonId,
          )
          if (outcome.status === 'already-running') {
            return errorResponse(409, 'A sweep is already running for this workspace.')
          }
          return jsonResponse(200, {
            report: outcome.report,
            ...(outcome.reportError === undefined ? {} : { reportError: outcome.reportError }),
          } satisfies SweepPayload)
        } catch (error) {
          return errorResponse(500, errorText(error))
        }
      },
    },
    {
      path: WORKTREE_REMOVE_ROUTE,
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        const body = await bodyOf(request)
        const wantedRaw = typeof body?.path === 'string' ? body.path : ''
        const confirm = body?.confirm === true
        const fingerprint = typeof body?.fingerprint === 'string' ? body.fingerprint : ''
        if (wantedRaw === '') return errorResponse(400, 'A worktree path is required.')
        const wanted = await canonicalPath(wantedRaw)
        const resolved = await workspaceFor(host, bodyTarget(body))
        if ('response' in resolved) return resolved.response
        const workspace = resolved.workspace
        try {
          // Bind the request to the repository the first inventory resolved:
          // every destructive read below re-proves that common directory and
          // its filesystem identity, so a replacement repository cannot take
          // over the request between listing and removal.
          const { plan, facts } = await planWorkspace(host, workspace, resolved.commonDir)
          const enrolledDir = resolved.commonDir ?? facts.commonDir
          const enrolledId = resolved.commonId ?? facts.commonId
          if (enrolledId === undefined) {
            return errorResponse(
              409,
              'The repository identity could not be established, so removal is refused',
            )
          }
          if (facts.commonDir !== enrolledDir) {
            return errorResponse(409, 'The workspace now resolves to another repository.')
          }
          const planned = matchRow(plan.worktrees, (entry) => entry.path, wanted)
          if (planned === undefined) {
            return errorResponse(400, 'That path is not a linked worktree in this workspace.')
          }
          if (planned.permanent) return errorResponse(409, planned.reason)
          // A live turn is a permanent refusal independent of the displayed
          // status, so evaluate the current synchronous count before the dirty,
          // unmerged, detached, or manual classification below.
          const initialLiveRefusal = currentLiveRefusal(host, workspace)
          if (initialLiveRefusal !== undefined) return errorResponse(409, initialLiveRefusal)
          const liveAgents = await host.liveAgentCount(workspace)
          const fresh = await host.readCandidate(workspace, planned.path, enrolledDir, enrolledId)
          if (fresh === undefined) {
            return errorResponse(409, 'That worktree is no longer registered.')
          }
          if (fresh.changedReason !== undefined) {
            return changedCandidateResponse(fresh, host, workspace)
          }
          const row = planCandidate(fresh.facts, fresh.identity, host, liveAgents)
          const worktree = fresh.facts
          if (row.permanent) return errorResponse(409, row.reason)
          if (row.safe) {
            if (confirm) {
              return errorResponse(
                409,
                'The worktree changed after the confirmation; review the refreshed details.',
                {
                  detail: await detailOf(row, worktree, fresh.identity.baseCommit),
                },
              )
            }
            // No state read before this asynchronous lookup may authorize the
            // removal: re-read the candidate, then take the synchronous live
            // count without another await.
            const current = await host.readCandidate(
              workspace,
              planned.path,
              enrolledDir,
              enrolledId,
            )
            if (current === undefined) {
              return errorResponse(409, 'That worktree is no longer registered.')
            }
            if (current.changedReason !== undefined) {
              return changedCandidateResponse(current, host, workspace)
            }
            const currentAgents = host.liveAgentCountNow?.(workspace)
            if (currentAgents === undefined) {
              return errorResponse(
                409,
                'The Host cannot establish a current live-agent count, so removal is refused',
              )
            }
            const currentLiveRefusal = liveTurnRefusal(currentAgents)
            if (currentLiveRefusal !== undefined) return errorResponse(409, currentLiveRefusal)
            const currentRow = planCandidate(current.facts, current.identity, host, currentAgents)
            if (currentRow.permanent) return errorResponse(409, currentRow.reason)
            if (!currentRow.safe) {
              const attempt = await confirmationAttempt(
                currentRow,
                current.facts,
                current.identity.baseCommit,
                host.git ?? {},
              )
              return errorResponse(
                409,
                attempt.refusal ??
                  'This worktree is not safely removable; a confirmation is required.',
                {
                  ...(attempt.confirmation === undefined
                    ? {}
                    : { confirmation: attempt.confirmation }),
                  detail: await detailOf(
                    currentRow,
                    current.facts,
                    current.identity.baseCommit,
                    null,
                    currentLiveRefusal,
                  ),
                },
              )
            }
            try {
              await host.remove(current.identity.primary, currentRow.path, false)
            } catch (error) {
              return errorResponse(409, errorText(error))
            }
            return jsonResponse(200, {
              ok: true,
              path: currentRow.path,
              forced: false,
            } satisfies RemovePayload)
          }
          const firstAttempt = await confirmationAttempt(
            row,
            worktree,
            fresh.identity.baseCommit,
            host.git ?? {},
          )
          if (firstAttempt.refusal !== undefined) {
            return errorResponse(409, firstAttempt.refusal, {
              detail: await detailOf(row, worktree, fresh.identity.baseCommit),
            })
          }
          const confirmation = firstAttempt.confirmation
          if (confirmation === undefined) {
            return errorResponse(
              409,
              'ancestry against the base branch is unavailable, so the deletion cannot be reviewed',
            )
          }
          if (!confirm) {
            return errorResponse(
              409,
              'This worktree is not safely removable; a confirmation is required.',
              { confirmation },
            )
          }
          if (fingerprint === '' || fingerprint !== confirmation.fingerprint) {
            return errorResponse(
              409,
              'The worktree changed after the confirmation; review the refreshed details.',
              { confirmation },
            )
          }
          const latest = await host.readCandidate(workspace, planned.path, enrolledDir, enrolledId)
          if (latest === undefined) {
            return errorResponse(409, 'That worktree is no longer registered.')
          }
          if (latest.changedReason !== undefined) {
            return changedCandidateResponse(latest, host, workspace)
          }
          const latestAgents = host.liveAgentCountNow?.(workspace)
          if (latestAgents === undefined) {
            return errorResponse(
              409,
              'The Host cannot establish a current live-agent count, so removal is refused',
            )
          }
          const latestLiveRefusal = liveTurnRefusal(latestAgents)
          if (latestLiveRefusal !== undefined) return errorResponse(409, latestLiveRefusal)
          const latestRow = planCandidate(latest.facts, latest.identity, host, latestAgents)
          const latestAttempt = await confirmationAttempt(
            latestRow,
            latest.facts,
            latest.identity.baseCommit,
            host.git ?? {},
          )
          if (
            latest.identity.base !== fresh.identity.base ||
            latest.identity.baseCommit !== fresh.identity.baseCommit ||
            latestAttempt.confirmation?.fingerprint !== confirmation.fingerprint
          ) {
            return errorResponse(
              409,
              'The worktree changed after the confirmation; review the refreshed details.',
              {
                ...(latestAttempt.confirmation === undefined
                  ? {}
                  : { confirmation: latestAttempt.confirmation }),
                detail: await detailOf(
                  latestRow,
                  latest.facts,
                  latest.identity.baseCommit,
                  null,
                  latestLiveRefusal,
                ),
              },
            )
          }
          // Hashing is the last long read. Re-read the candidate after it so a
          // same-path edit, a new path, or a new commit made during the hash is
          // judged against the submitted fingerprint.
          const recheck = await host.readCandidate(workspace, planned.path, enrolledDir, enrolledId)
          if (recheck === undefined) {
            return errorResponse(409, 'That worktree is no longer registered.')
          }
          if (recheck.changedReason !== undefined) {
            return changedCandidateResponse(recheck, host, workspace)
          }
          const recheckRow = planCandidate(recheck.facts, recheck.identity, host, 0)
          const recheckAttempt = await confirmationAttempt(
            recheckRow,
            recheck.facts,
            recheck.identity.baseCommit,
            host.git ?? {},
          )
          if (
            recheckAttempt.confirmation === undefined ||
            recheckAttempt.confirmation.fingerprint !== fingerprint ||
            recheck.identity.base !== fresh.identity.base ||
            recheck.identity.baseCommit !== fresh.identity.baseCommit
          ) {
            return errorResponse(
              409,
              'The worktree changed after the confirmation; review the refreshed details.',
              {
                ...(recheckAttempt.confirmation === undefined
                  ? {}
                  : { confirmation: recheckAttempt.confirmation }),
                detail: await detailOf(recheckRow, recheck.facts, recheck.identity.baseCommit),
              },
            )
          }
          // A bounded status inventory after the hash proves that no path
          // appeared during it. A Host without the read cannot prove that, so
          // the forced removal is refused instead of trusting the saved set.
          if (host.readStatus === undefined) {
            return errorResponse(
              409,
              'The Host cannot verify the final inventory, so removal is refused',
            )
          }
          const afterHash = await host.readStatus(recheck.facts.checkout.path)
          if (
            !afterHash.complete ||
            statusKey(afterHash.changed) !== statusKey(recheck.facts.changed)
          ) {
            const refreshed = await host.readCandidate(
              workspace,
              planned.path,
              enrolledDir,
              enrolledId,
            )
            return errorResponse(
              409,
              'The worktree changed after the confirmation; review the refreshed details.',
              {
                ...(refreshed === undefined
                  ? {}
                  : await refreshedDetail(refreshed, host, workspace)),
              },
            )
          }
          // The last full read is authoritative: an empty commit on a detached
          // HEAD, a same-path edit after its digest, or a staged-blob change
          // during the status read must invalidate the submitted confirmation.
          const settled = await host.readCandidate(workspace, planned.path, enrolledDir, enrolledId)
          if (settled === undefined) {
            return errorResponse(409, 'That worktree is no longer registered.')
          }
          if (settled.changedReason !== undefined) {
            return changedCandidateResponse(settled, host, workspace)
          }
          const settledRow = planCandidate(settled.facts, settled.identity, host, 0)
          const settledAttempt = await confirmationAttempt(
            settledRow,
            settled.facts,
            settled.identity.baseCommit,
            host.git ?? {},
          )
          if (
            settledAttempt.confirmation === undefined ||
            settledAttempt.confirmation.fingerprint !== fingerprint ||
            settled.identity.base !== fresh.identity.base ||
            settled.identity.baseCommit !== fresh.identity.baseCommit
          ) {
            return errorResponse(
              409,
              'The worktree changed after the confirmation; review the refreshed details.',
              {
                ...(settledAttempt.confirmation === undefined
                  ? {}
                  : { confirmation: settledAttempt.confirmation }),
                detail: await detailOf(settledRow, settled.facts, settled.identity.baseCommit),
              },
            )
          }
          // The fingerprint hashed the settled contents. A final full re-read
          // catches a path created during that hash and a registration change
          // made after it (a detach at the same commit included); its result is
          // the one the removal is bound to.
          const guard = await host.readCandidate(workspace, planned.path, enrolledDir, enrolledId)
          if (guard === undefined) {
            return errorResponse(409, 'That worktree is no longer registered.')
          }
          if (guard.changedReason !== undefined) {
            return changedCandidateResponse(guard, host, workspace)
          }
          if (
            guard.facts.checkout.head !== settled.facts.checkout.head ||
            (guard.facts.checkout.branch ?? '') !== (settled.facts.checkout.branch ?? '') ||
            (guard.facts.checkout.locked ?? '') !== (settled.facts.checkout.locked ?? '') ||
            statusKey(guard.facts.changed) !== statusKey(settled.facts.changed) ||
            guard.facts.flagged.length !== settled.facts.flagged.length ||
            guard.facts.flagged.some(
              (file, index) =>
                file.path !== settled.facts.flagged[index]?.path ||
                file.differs !== settled.facts.flagged[index]?.differs,
            )
          ) {
            return errorResponse(
              409,
              'The worktree changed after the confirmation; review the refreshed details.',
              await refreshedDetail(guard, host, workspace),
            )
          }
          // The final read is authoritative: the permanent protections and the
          // confirmation fingerprint are recomputed from it, so a nested
          // checkout, an unavailable base, or a changed staged blob discovered
          // only by this read refuses the removal.
          const guardRow = planCandidate(guard.facts, guard.identity, host, 0)
          const guardAttempt = await confirmationAttempt(
            guardRow,
            guard.facts,
            guard.identity.baseCommit,
            host.git ?? {},
          )
          if (
            guardAttempt.confirmation === undefined ||
            guardAttempt.confirmation.fingerprint !== fingerprint ||
            guard.identity.base !== fresh.identity.base ||
            guard.identity.baseCommit !== fresh.identity.baseCommit
          ) {
            return errorResponse(
              409,
              'The worktree changed after the confirmation; review the refreshed details.',
              {
                ...(guardAttempt.confirmation === undefined
                  ? {}
                  : { confirmation: guardAttempt.confirmation }),
                detail: await detailOf(guardRow, guard.facts, guard.identity.baseCommit),
              },
            )
          }
          // A path created while the final fingerprint was hashed is not in that
          // fingerprint: one more complete inventory that must match it closes
          // the window before the removal.
          const finalRead = await host.readCandidate(
            workspace,
            planned.path,
            enrolledDir,
            enrolledId,
          )
          if (
            finalRead === undefined ||
            finalRead.changedReason !== undefined ||
            finalRead.facts.checkout.head !== guard.facts.checkout.head ||
            (finalRead.facts.checkout.branch ?? '') !== (guard.facts.checkout.branch ?? '') ||
            (finalRead.facts.checkout.locked ?? '') !== (guard.facts.checkout.locked ?? '') ||
            statusKey(finalRead.facts.changed) !== statusKey(guard.facts.changed) ||
            finalRead.facts.flagged.length !== guard.facts.flagged.length ||
            finalRead.facts.flagged.some(
              (file, index) =>
                file.path !== guard.facts.flagged[index]?.path ||
                file.differs !== guard.facts.flagged[index]?.differs,
            )
          ) {
            return errorResponse(
              409,
              'The worktree changed after the confirmation; review the refreshed details.',
              finalRead === undefined ? {} : await refreshedDetail(finalRead, host, workspace),
            )
          }
          // The permanent protections apply to the authoritative final read too:
          // a contained checkout first reported there must refuse the removal.
          const finalRow = planCandidate(finalRead.facts, finalRead.identity, host, 0)
          const finalAttempt = await confirmationAttempt(
            finalRow,
            finalRead.facts,
            finalRead.identity.baseCommit,
            host.git ?? {},
          )
          if (
            finalAttempt.confirmation === undefined ||
            finalAttempt.confirmation.fingerprint !== fingerprint
          ) {
            return errorResponse(
              409,
              'The worktree changed after the confirmation; review the refreshed details.',
              {
                ...(finalAttempt.confirmation === undefined
                  ? {}
                  : { confirmation: finalAttempt.confirmation }),
                detail: await detailOf(finalRow, finalRead.facts, finalRead.identity.baseCommit),
              },
            )
          }
          // One final complete read after the fingerprint proves both the path
          // inventory and the containment set; a child checkout registered under
          // an ignored directory is invisible to a status-only read.
          const lastRead = await host.readCandidate(
            workspace,
            planned.path,
            enrolledDir,
            enrolledId,
          )
          if (
            lastRead === undefined ||
            lastRead.changedReason !== undefined ||
            !lastRead.facts.statusComplete ||
            statusKey(lastRead.facts.changed) !== statusKey(finalRead.facts.changed) ||
            lastRead.facts.checkout.head !== finalRead.facts.checkout.head ||
            (lastRead.facts.checkout.branch ?? '') !== (finalRead.facts.checkout.branch ?? '') ||
            (lastRead.facts.checkout.locked ?? '') !== (finalRead.facts.checkout.locked ?? '')
          ) {
            return errorResponse(
              409,
              'The worktree changed after the confirmation; review the refreshed details.',
              lastRead === undefined ? {} : await refreshedDetail(lastRead, host, workspace),
            )
          }
          const lastRow = planCandidate(lastRead.facts, lastRead.identity, host, 0)
          const lastAttempt = await confirmationAttempt(
            lastRow,
            lastRead.facts,
            lastRead.identity.baseCommit,
            host.git ?? {},
          )
          if (
            lastAttempt.confirmation === undefined ||
            lastAttempt.confirmation.fingerprint !== fingerprint
          ) {
            // A replacement confirmation must never be issued while a turn runs.
            const liveNow = host.liveAgentCountNow?.(workspace)
            const liveRefusal = liveNow === undefined ? undefined : liveTurnRefusal(liveNow)
            if (liveRefusal !== undefined) return errorResponse(409, liveRefusal)
            return errorResponse(
              409,
              'The worktree changed after the confirmation; review the refreshed details.',
              {
                ...(lastAttempt.confirmation === undefined
                  ? {}
                  : { confirmation: lastAttempt.confirmation }),
                detail: await detailOf(lastRow, lastRead.facts, lastRead.identity.baseCommit),
              },
            )
          }
          // No await may follow this synchronous live count before the removal.
          const afterHashAgents = host.liveAgentCountNow?.(workspace)
          if (afterHashAgents === undefined) {
            return errorResponse(
              409,
              'The Host cannot establish a current live-agent count, so removal is refused',
            )
          }
          const afterHashRefusal = liveTurnRefusal(afterHashAgents)
          if (afterHashRefusal !== undefined) return errorResponse(409, afterHashRefusal)
          await host.remove(guard.identity.primary, planned.path, true)
          return jsonResponse(200, {
            ok: true,
            path: planned.path,
            forced: true,
          } satisfies RemovePayload)
        } catch (error) {
          return errorResponse(409, errorText(error))
        }
      },
    },
    {
      path: WORKTREE_OVERVIEW_ROUTE,
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch(request) {
        if (host.views === undefined) {
          return errorResponse(501, 'The workspace overview is not available in this host.')
        }
        const target = queryTarget(request)
        let currentWorkspace: string | undefined
        if (target.workspace !== undefined) {
          const found = await host.views.workspaceById(target.workspace)
          if (found === undefined) {
            return errorResponse(400, 'That workspace is not known in this host.')
          }
          currentWorkspace = found.workspace
        } else if (target.session !== undefined && target.session !== '') {
          currentWorkspace = host.workspaceOf(target.session)
          if (currentWorkspace === undefined) {
            return errorResponse(400, 'The session is not live in this host.')
          }
        }
        try {
          return jsonResponse(200, await host.views.overview(currentWorkspace))
        } catch (error) {
          return errorResponse(500, errorText(error))
        }
      },
    },
    {
      path: WORKTREE_SIZES_ROUTE,
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        const body = await bodyOf(request)
        const resolved = await workspaceFor(host, bodyTarget(body))
        if ('response' in resolved) return resolved.response
        if (host.views === undefined) {
          return errorResponse(501, 'Size measurement is not available in this host.')
        }
        try {
          const measured = await host.views.measure(
            resolved.workspace,
            body?.rescan === true,
            resolved.commonDir,
          )
          const sizes = [...measured]
            .map(([path, size]) => ({ path, size }))
            .sort((left, right) => left.path.localeCompare(right.path))
          return jsonResponse(200, { sizes } satisfies SizesPayload)
        } catch (error) {
          return errorResponse(500, errorText(error))
        }
      },
    },
    {
      path: WORKTREE_DIFF_ROUTE,
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch(request) {
        const resolved = await workspaceFor(host, queryTarget(request))
        if ('response' in resolved) return resolved.response
        const wantedRaw = new URL(request.url).searchParams.get('path') ?? ''
        if (wantedRaw === '') return errorResponse(400, 'A worktree path is required.')
        const wanted = await canonicalPath(wantedRaw)
        try {
          const { facts, plan } = await planWorkspace(host, resolved.workspace, resolved.commonDir)
          const row = matchRow(plan.worktrees, (entry) => entry.path, wanted)
          const worktree =
            row === undefined
              ? undefined
              : matchRow(facts.worktrees, (entry) => entry.checkout.path, row.path)
          if (row === undefined || worktree === undefined) {
            return errorResponse(400, 'That path is not a linked worktree in this workspace.')
          }
          const liveRefusal = liveTurnRefusal(plan.liveAgents)
          // The review and the confirmation must describe the same content.
          // Fingerprint before and after rendering: a change during the read
          // invalidates the pair, so the owner never sees old bytes under a new
          // fingerprint.
          const fingerprintable = liveRefusal === undefined && !row.safe
          const before = fingerprintable
            ? await confirmationAttempt(row, worktree, facts.baseCommit, host.git ?? {})
            : {}
          const review: DiffReview = await readDiffReview(
            worktree,
            facts.baseCommit,
            host.git ?? {},
          )
          const after = fingerprintable
            ? await confirmationAttempt(row, worktree, facts.baseCommit, host.git ?? {})
            : {}
          let confirmation: ConfirmationPayload | undefined
          let refusal = liveRefusal
          if (refusal === undefined && fingerprintable) {
            if (before.refusal !== undefined) {
              refusal = before.refusal
            } else if (after.refusal !== undefined) {
              refusal = after.refusal
            } else if (
              before.confirmation !== undefined &&
              after.confirmation !== undefined &&
              before.confirmation.fingerprint === after.confirmation.fingerprint
            ) {
              confirmation = after.confirmation
            } else {
              refusal = 'the changes moved while the review was rendered; review again'
            }
          }
          const size = host.views?.cachedSizes([row.path]).get(row.path) ?? null
          const payload: DiffPayload = {
            worktree: wireRow(row, size, confirmation !== undefined),
            base: facts.base ?? null,
            detached: row.detached,
            commits: review.commits,
            commitsComplete: review.commitsComplete,
            commitFiles: review.commitFiles.map(wireDiffFile),
            workingFiles: review.workingFiles.map(wireDiffFile),
            truncated: review.truncated,
            ...(review.truncatedReason === undefined
              ? {}
              : { truncatedReason: review.truncatedReason }),
            ...(confirmation === undefined ? {} : { confirmation }),
            ...(refusal === undefined ? {} : { refusal }),
          }
          return jsonResponse(200, payload)
        } catch (error) {
          return errorResponse(500, errorText(error))
        }
      },
    },
  ]
}
