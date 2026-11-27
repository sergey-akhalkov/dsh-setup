import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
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
  commitsOutsideBase,
  contentDigest,
  type RepositoryFacts,
  readIndexLines,
  samePath,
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
export const WORKTREES_ROUTE = '/api/plugins/dsh-setup-worktrees/list'

/** The detail route: one worktree's commits outside the base and uncommitted files. */
export const WORKTREE_DETAIL_ROUTE = '/api/plugins/dsh-setup-worktrees/detail'

/** The reports route: the stored sweeps and the latest in-memory write failure. */
export const WORKTREE_REPORTS_ROUTE = '/api/plugins/dsh-setup-worktrees/reports'

/** The sweep route: `Sweep now`. */
export const WORKTREE_SWEEP_ROUTE = '/api/plugins/dsh-setup-worktrees/sweep'

/** The remove route: a safe delete or a fingerprint-bound confirmed delete. */
export const WORKTREE_REMOVE_ROUTE = '/api/plugins/dsh-setup-worktrees/remove'

/** The overview route: every workspace known to the Host. */
export const WORKTREE_OVERVIEW_ROUTE = '/api/plugins/dsh-setup-worktrees/overview'

/** The sizes route: measure (or rescan) one workspace's linked checkouts. */
export const WORKTREE_SIZES_ROUTE = '/api/plugins/dsh-setup-worktrees/sizes'

/** The diff route: the bounded read-only review of one worktree. */
export const WORKTREE_DIFF_ROUTE = '/api/plugins/dsh-setup-worktrees/diff'

/** One exact Fetch route of the Host Connection service. */
export interface FetchRoute {
  readonly path: string
  readonly methods: readonly string[]
  readonly requestBody: 'buffered'
  fetch(request: Request): Promise<Response>
}

/** One measured size as the panel receives it. */
export interface WireSize {
  readonly bytes: number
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
  /** The workspace path for a retained identifier, or undefined when unknown. */
  workspaceById(id: string): string | undefined
  /** Every retained workspace with its cached sizes and category counts. */
  overview(currentWorkspace: string | undefined): Promise<OverviewPayload>
  /** Measure one workspace's checkouts; a rescan bypasses a fresh cache. */
  measure(workspace: string, rescan: boolean): Promise<Map<string, WireSize>>
  /** The cached sizes of the given paths; never scans. */
  cachedSizes(paths: readonly string[]): ReadonlyMap<string, WireSize>
}

/** What the routes need from the Host wiring. */
export interface WorktreeRoutesHost {
  readonly config: WorktreesConfig
  now(): number
  /** The workspace of a live session, or undefined when the session is not live. */
  workspaceOf(sessionId: string): string | undefined
  readRepository(workspace: string): Promise<RepositoryFacts>
  /** A focused re-read of one candidate, used immediately before a removal. */
  readCandidate(workspace: string, path: string): Promise<CandidateRead | undefined>
  /** Agents executing a turn in this workspace right now. */
  liveAgentCount(workspace: string): Promise<number>
  /**
   * The live set again, synchronously: a turn that started during a read is
   * counted without another await before a removal.
   */
  liveAgentCountNow?(workspace: string): number
  /** Run (or refuse as already running) one sweep for the workspace's repository. */
  sweep(workspace: string, trigger: SweepTrigger): Promise<SweepOutcome>
  /** The stored reports and the latest in-memory report-write failure. */
  reports(workspace: string): Promise<ReportsPayload>
  /** Remove one checkout; the caller has already applied the delete policy. */
  remove(primary: string, path: string, force: boolean): Promise<void>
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

function wireRow(row: PlannedWorktree, size: WireSize | null = null): WireWorktree {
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

/** Whether two status reads listed the same paths in the same states. */
function sameInventory(left: readonly ChangedFile[], right: readonly ChangedFile[]): boolean {
  const key = (files: readonly ChangedFile[]): string =>
    files
      .map((file) => `${file.path}\u0000${file.code}\u0000${file.untracked ? 'u' : 't'}`)
      .sort()
      .join('\u0001')
  return key(left) === key(right)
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

function listPayload(
  plan: RepositoryPlan,
  config: WorktreesConfig,
  cached: ReadonlyMap<string, WireSize>,
): ListPayload {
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
    worktrees: plan.worktrees.map((row) => wireRow(row, cached.get(row.path) ?? null)),
  }
}

async function planWorkspace(
  host: WorktreeRoutesHost,
  workspace: string,
): Promise<{ facts: RepositoryFacts; plan: RepositoryPlan }> {
  const facts = await host.readRepository(workspace)
  return {
    facts,
    plan: planRepository(facts, host.config, host.now(), await host.liveAgentCount(workspace)),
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
): Promise<{ fingerprint: string; commits: readonly string[]; commitsComplete: boolean }> {
  const commits = await commitsOutsideBase(facts.checkout.path, baseCommit, facts.checkout.head)
  if (!commits.complete) {
    throw new Error('the commits outside the base branch are too many to review')
  }
  const paths = [...facts.changed].map((file) => file.path).sort()
  if (paths.some((path) => path.endsWith('/'))) {
    throw new Error('an opaque directory is part of the worktree')
  }
  // Enforce the input budget before any whole-file allocation. A small diff over
  // huge files still exceeds what a confirmation can safely cover.
  let inputBytes = 0
  for (const path of paths) {
    try {
      const stats = await lstat(join(facts.checkout.path, path))
      inputBytes += stats.isDirectory() ? FINGERPRINT_MAX_INPUT_BYTES + 1 : stats.size
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (inputBytes > FINGERPRINT_MAX_INPUT_BYTES) {
      throw new Error(
        `the changed files exceed the ${String(FINGERPRINT_MAX_INPUT_BYTES)}-byte fingerprint input budget, so force delete is unavailable`,
      )
    }
  }
  const files = await Promise.all(
    paths.map(async (path) => {
      const file = facts.changed.find((entry) => entry.path === path) as ChangedFile
      return {
        path,
        code: file.code,
        digest: await contentDigest(join(facts.checkout.path, path), FINGERPRINT_MAX_INPUT_BYTES),
      }
    }),
  )
  const indexLines = await readIndexLines(facts.checkout.path, paths)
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

async function confirmationOf(
  row: PlannedWorktree,
  facts: WorktreeFacts,
  baseCommit: string,
): Promise<ConfirmationPayload> {
  const fingerprint = await worktreeFingerprint(facts, baseCommit)
  return {
    fingerprint: fingerprint.fingerprint,
    reason: row.reason,
    commits: facts.unmerged,
    commitsComplete: facts.merged === undefined ? false : facts.unmergedComplete,
    files: facts.changed.map(wireFile),
    filesComplete: facts.statusComplete,
  }
}

async function detailOf(
  row: PlannedWorktree,
  facts: WorktreeFacts,
  baseCommit: string | undefined,
  size: WireSize | null = null,
  liveRefusal?: string,
): Promise<DetailPayload> {
  const payload: DetailPayload = {
    worktree: wireRow(row, size),
    commits: facts.unmerged,
    // Without ancestry no commit list is meaningful, so it is not "empty".
    commitsComplete: facts.merged === undefined ? false : facts.unmergedComplete,
    files: detailFiles(facts),
    filesComplete: facts.statusComplete,
  }
  // A live turn is a permanent refusal independent of the displayed status, so
  // a dirty, unmerged, detached, or manual row cannot be confirmed while it runs.
  if (liveRefusal !== undefined) return { ...payload, refusal: liveRefusal }
  if (row.safe) return payload
  const refusal = confirmationRefusal(row, facts, baseCommit)
  if (refusal !== undefined) return { ...payload, refusal }
  if (baseCommit === undefined) return payload
  return { ...payload, confirmation: await confirmationOf(row, facts, baseCommit) }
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
 * caller-supplied path is never resolved.
 */
function workspaceFor(
  host: WorktreeRoutesHost,
  target: RequestTarget,
): { workspace: string } | { response: Response } {
  if (target.workspace !== undefined) {
    const workspace = host.views?.workspaceById(target.workspace)
    if (workspace === undefined) {
      return { response: errorResponse(400, 'That workspace is not known in this host.') }
    }
    return { workspace }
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
        const resolved = workspaceFor(host, queryTarget(request))
        if ('response' in resolved) return resolved.response
        try {
          const { plan } = await planWorkspace(host, resolved.workspace)
          const cached = host.views?.cachedSizes(plan.worktrees.map((row) => row.path)) ?? new Map()
          return jsonResponse(200, listPayload(plan, host.config, cached))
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
        const resolved = workspaceFor(host, queryTarget(request))
        if ('response' in resolved) return resolved.response
        const wanted = new URL(request.url).searchParams.get('path') ?? ''
        if (wanted === '') return errorResponse(400, 'A worktree path is required.')
        try {
          const { facts, plan } = await planWorkspace(host, resolved.workspace)
          const row = plan.worktrees.find((entry) => samePath(entry.path, wanted))
          const worktree =
            row === undefined
              ? undefined
              : facts.worktrees.find((entry) => samePath(entry.checkout.path, row.path))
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
        const resolved = workspaceFor(host, queryTarget(request))
        if ('response' in resolved) return resolved.response
        try {
          return jsonResponse(200, await host.reports(resolved.workspace))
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
        const resolved = workspaceFor(host, bodyTarget(body))
        if ('response' in resolved) return resolved.response
        try {
          const outcome = await host.sweep(resolved.workspace, 'manual')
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
        const wanted = typeof body?.path === 'string' ? body.path : ''
        const confirm = body?.confirm === true
        const fingerprint = typeof body?.fingerprint === 'string' ? body.fingerprint : ''
        if (wanted === '') return errorResponse(400, 'A worktree path is required.')
        const resolved = workspaceFor(host, bodyTarget(body))
        if ('response' in resolved) return resolved.response
        try {
          const { plan } = await planWorkspace(host, resolved.workspace)
          const planned = plan.worktrees.find((entry) => samePath(entry.path, wanted))
          if (planned === undefined) {
            return errorResponse(400, 'That path is not a linked worktree in this workspace.')
          }
          // The scan only validates the path; the decision and the fingerprint
          // come from a focused read of this candidate alone.
          if (planned.permanent) return errorResponse(409, planned.reason)
          // Resolve the agent count before the focused read: an await after it
          // would let a file appear that the fingerprint never hashes.
          const liveAgents = await host.liveAgentCount(resolved.workspace)
          const fresh = await host.readCandidate(resolved.workspace, planned.path)
          if (fresh === undefined) {
            return errorResponse(409, 'That worktree is no longer registered.')
          }
          if (fresh.changedReason !== undefined) {
            return errorResponse(409, fresh.changedReason)
          }
          const row = planCandidate(fresh.facts, fresh.identity, host, liveAgents)
          const worktree = fresh.facts
          if (row.permanent) return errorResponse(409, row.reason)
          if (row.safe) {
            // A request that carries a confirmation was issued for an unsafe
            // snapshot. If the checkout is now safe, that confirmation is stale
            // and the owner must see the fresh state before deleting.
            if (confirm) {
              return errorResponse(
                409,
                'The worktree changed after the confirmation; review the refreshed details.',
                {
                  detail: await detailOf(
                    row,
                    worktree,
                    fresh.identity.baseCommit,
                    null,
                    liveTurnRefusal(liveAgents),
                  ),
                },
              )
            }
            // The count above was read before the focused scan. A turn that
            // began during it must not become a one-click deletion, so re-read
            // the agents and then the candidate: no state read before the
            // asynchronous lookup may authorize the removal.
            const liveNow = await host.liveAgentCount(resolved.workspace)
            const current = await host.readCandidate(resolved.workspace, planned.path)
            if (current === undefined) {
              return errorResponse(409, 'That worktree is no longer registered.')
            }
            if (current.changedReason !== undefined) {
              return errorResponse(409, current.changedReason)
            }
            // The synchronous count is the last word on the live set: no await
            // between it and the removal, so a turn that started during the
            // reads above still keeps the checkout.
            const currentAgents = host.liveAgentCountNow?.(resolved.workspace) ?? liveNow
            const currentLiveRefusal = liveTurnRefusal(currentAgents)
            if (currentLiveRefusal !== undefined) return errorResponse(409, currentLiveRefusal)
            const currentRow = planCandidate(current.facts, current.identity, host, currentAgents)
            if (currentRow.permanent) return errorResponse(409, currentRow.reason)
            if (!currentRow.safe) {
              const currentRefusal = confirmationRefusal(
                currentRow,
                current.facts,
                current.identity.baseCommit,
              )
              if (currentRefusal !== undefined) return errorResponse(409, currentRefusal)
              if (current.identity.baseCommit === undefined) {
                return errorResponse(409, 'ancestry against the base branch is unavailable')
              }
              return errorResponse(
                409,
                'This worktree is not safely removable; a confirmation is required.',
                {
                  confirmation: await confirmationOf(
                    currentRow,
                    current.facts,
                    current.identity.baseCommit,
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
          const refusal = confirmationRefusal(row, worktree, fresh.identity.baseCommit)
          if (refusal !== undefined) return errorResponse(409, refusal)
          // A live turn is a permanent removal refusal even when the row's
          // displayed status is modified, unmerged, detached, or manual.
          const initialLiveRefusal = liveTurnRefusal(liveAgents)
          if (initialLiveRefusal !== undefined) return errorResponse(409, initialLiveRefusal)
          if (fresh.identity.baseCommit === undefined) {
            return errorResponse(409, 'ancestry against the base branch is unavailable')
          }
          const confirmation = await confirmationOf(row, worktree, fresh.identity.baseCommit)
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
          // The fingerprint hashed a snapshot read above; a file created since
          // then would be force-removed unseen. Re-read the candidate and
          // require the reviewed state immediately before the removal.
          const latest = await host.readCandidate(resolved.workspace, planned.path)
          if (latest === undefined) {
            return errorResponse(409, 'That worktree is no longer registered.')
          }
          if (latest.changedReason !== undefined) {
            return errorResponse(409, latest.changedReason)
          }
          const latestRow = planCandidate(latest.facts, latest.identity, host, liveAgents)
          // The fingerprint hashes the ordinary status paths only, so an edit
          // hidden by a flagged file can leave it unchanged. The final read
          // must prove the same complete state as the first one.
          const latestRefusal = confirmationRefusal(
            latestRow,
            latest.facts,
            latest.identity.baseCommit,
          )
          if (latestRefusal !== undefined) {
            return errorResponse(409, latestRefusal)
          }
          const latestAgents = host.liveAgentCountNow?.(resolved.workspace) ?? liveAgents
          const latestLiveRefusal = liveTurnRefusal(latestAgents)
          if (latestLiveRefusal !== undefined) return errorResponse(409, latestLiveRefusal)
          const latestConfirmation =
            latest.identity.baseCommit !== undefined && !latestRow.permanent && !latestRow.safe
              ? await confirmationOf(latestRow, latest.facts, latest.identity.baseCommit)
              : undefined
          if (
            latest.identity.base !== fresh.identity.base ||
            latest.identity.baseCommit !== fresh.identity.baseCommit ||
            latestConfirmation?.fingerprint !== confirmation.fingerprint
          ) {
            return errorResponse(
              409,
              'The worktree changed after the confirmation; review the refreshed details.',
              {
                // The client replaces its dialog only from this top-level field.
                ...(latestConfirmation === undefined ? {} : { confirmation: latestConfirmation }),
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
          // The fingerprint above hashed the latest read's path inventory; a
          // file created during that hashing is not in it. Re-read the
          // candidate once more and require the reviewed inventory and state
          // immediately before the forced removal.
          const final = await host.readCandidate(resolved.workspace, planned.path)
          if (final === undefined) {
            return errorResponse(409, 'That worktree is no longer registered.')
          }
          if (final.changedReason !== undefined) {
            return errorResponse(409, final.changedReason)
          }
          // The synchronous count is the last word on the live set; nothing
          // awaits between it, the final plan, and the forced removal.
          const finalAgents = host.liveAgentCountNow?.(resolved.workspace) ?? liveAgents
          const finalLiveRefusal = liveTurnRefusal(finalAgents)
          if (finalLiveRefusal !== undefined) return errorResponse(409, finalLiveRefusal)
          const finalRow = planCandidate(final.facts, final.identity, host, finalAgents)
          const finalRefusal = confirmationRefusal(finalRow, final.facts, final.identity.baseCommit)
          if (finalRefusal !== undefined) return errorResponse(409, finalRefusal)
          if (
            final.identity.base !== fresh.identity.base ||
            final.identity.baseCommit !== fresh.identity.baseCommit ||
            final.facts.checkout.head !== latest.facts.checkout.head ||
            finalRow.safe ||
            !sameInventory(final.facts.changed, latest.facts.changed)
          ) {
            const finalConfirmation =
              final.identity.baseCommit !== undefined && !finalRow.safe
                ? await confirmationOf(finalRow, final.facts, final.identity.baseCommit)
                : undefined
            return errorResponse(
              409,
              'The worktree changed after the confirmation; review the refreshed details.',
              {
                ...(finalConfirmation === undefined ? {} : { confirmation: finalConfirmation }),
                detail: await detailOf(
                  finalRow,
                  final.facts,
                  final.identity.baseCommit,
                  null,
                  finalLiveRefusal,
                ),
              },
            )
          }
          await host.remove(fresh.identity.primary, row.path, true)
          return jsonResponse(200, {
            ok: true,
            path: row.path,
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
          currentWorkspace = host.views.workspaceById(target.workspace)
          if (currentWorkspace === undefined) {
            return errorResponse(400, 'That workspace is not known in this host.')
          }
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
        const resolved = workspaceFor(host, bodyTarget(body))
        if ('response' in resolved) return resolved.response
        if (host.views === undefined) {
          return errorResponse(501, 'Size measurement is not available in this host.')
        }
        try {
          const measured = await host.views.measure(resolved.workspace, body?.rescan === true)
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
        const resolved = workspaceFor(host, queryTarget(request))
        if ('response' in resolved) return resolved.response
        const wanted = new URL(request.url).searchParams.get('path') ?? ''
        if (wanted === '') return errorResponse(400, 'A worktree path is required.')
        try {
          const { facts, plan } = await planWorkspace(host, resolved.workspace)
          const row = plan.worktrees.find((entry) => samePath(entry.path, wanted))
          const worktree =
            row === undefined
              ? undefined
              : facts.worktrees.find((entry) => samePath(entry.checkout.path, row.path))
          if (row === undefined || worktree === undefined) {
            return errorResponse(400, 'That path is not a linked worktree in this workspace.')
          }
          const review: DiffReview = await readDiffReview(worktree, facts.baseCommit)
          let confirmation: ConfirmationPayload | undefined
          let refusal = liveTurnRefusal(plan.liveAgents)
          if (refusal === undefined && !row.safe) {
            const baseRefusal = confirmationRefusal(row, worktree, facts.baseCommit)
            if (baseRefusal !== undefined) {
              refusal = baseRefusal
            } else if (facts.baseCommit !== undefined) {
              try {
                confirmation = await confirmationOf(row, worktree, facts.baseCommit)
              } catch (error) {
                // A bounded loss set stays readable; force delete is unavailable.
                refusal = errorText(error)
              }
            }
          }
          const size = host.views?.cachedSizes([row.path]).get(row.path) ?? null
          const payload: DiffPayload = {
            worktree: wireRow(row, size),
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
