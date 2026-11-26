import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { WorktreesConfig } from './config.js'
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

/** One exact Fetch route of the Host Connection service. */
export interface FetchRoute {
  readonly path: string
  readonly methods: readonly string[]
  readonly requestBody: 'buffered'
  fetch(request: Request): Promise<Response>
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
  /** Run (or refuse as already running) one sweep for the workspace's repository. */
  sweep(workspace: string, trigger: SweepTrigger): Promise<SweepOutcome>
  /** The stored reports and the latest in-memory report-write failure. */
  reports(workspace: string): Promise<ReportsPayload>
  /** Remove one checkout; the caller has already applied the delete policy. */
  remove(primary: string, path: string, force: boolean): Promise<void>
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

function wireRow(row: PlannedWorktree): WireWorktree {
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

function listPayload(plan: RepositoryPlan, config: WorktreesConfig): ListPayload {
  return {
    repo: {
      primary: plan.primary,
      base: plan.base ?? null,
      scope: config.autoRemove,
      sweepAt: config.sweepAt,
      staleDays: config.staleDays,
      minIdleMinutes: config.minIdleMinutes,
    },
    worktrees: plan.worktrees.map(wireRow),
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
  const files = await Promise.all(
    paths.map(async (path) => {
      const file = facts.changed.find((entry) => entry.path === path) as ChangedFile
      return {
        path,
        code: file.code,
        digest: await contentDigest(join(facts.checkout.path, path)),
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
): Promise<DetailPayload> {
  const payload: DetailPayload = {
    worktree: wireRow(row),
    commits: facts.unmerged,
    // Without ancestry no commit list is meaningful, so it is not "empty".
    commitsComplete: facts.merged === undefined ? false : facts.unmergedComplete,
    files: detailFiles(facts),
    filesComplete: facts.statusComplete,
  }
  if (row.safe) return payload
  const refusal = confirmationRefusal(row, facts, baseCommit)
  if (refusal !== undefined) return { ...payload, refusal }
  if (baseCommit === undefined) return payload
  return { ...payload, confirmation: await confirmationOf(row, facts, baseCommit) }
}

function sessionOf(request: Request): string {
  return new URL(request.url).searchParams.get('session') ?? ''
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

function workspaceFor(
  host: WorktreeRoutesHost,
  sessionId: string,
): { workspace: string } | { response: Response } {
  if (sessionId === '') {
    return { response: errorResponse(400, 'A session id is required.') }
  }
  const workspace = host.workspaceOf(sessionId)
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
        const resolved = workspaceFor(host, sessionOf(request))
        if ('response' in resolved) return resolved.response
        try {
          const { plan } = await planWorkspace(host, resolved.workspace)
          return jsonResponse(200, listPayload(plan, host.config))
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
        const resolved = workspaceFor(host, sessionOf(request))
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
          return jsonResponse(200, await detailOf(row, worktree, facts.baseCommit))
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
        const resolved = workspaceFor(host, sessionOf(request))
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
        const sessionId = typeof body?.session === 'string' ? body.session : ''
        const resolved = workspaceFor(host, sessionId)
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
        const sessionId = typeof body?.session === 'string' ? body.session : ''
        const wanted = typeof body?.path === 'string' ? body.path : ''
        const confirm = body?.confirm === true
        const fingerprint = typeof body?.fingerprint === 'string' ? body.fingerprint : ''
        if (wanted === '') return errorResponse(400, 'A worktree path is required.')
        const resolved = workspaceFor(host, sessionId)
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
          const row = planWorktree(
            fresh.facts,
            {
              primary: fresh.identity.primary,
              ...(fresh.identity.base === undefined ? {} : { base: fresh.identity.base }),
            },
            host.config,
            host.now(),
            liveAgents,
          )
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
                { detail: await detailOf(row, worktree, fresh.identity.baseCommit) },
              )
            }
            try {
              await host.remove(fresh.identity.primary, row.path, false)
            } catch (error) {
              return errorResponse(409, errorText(error))
            }
            return jsonResponse(200, {
              ok: true,
              path: row.path,
              forced: false,
            } satisfies RemovePayload)
          }
          const refusal = confirmationRefusal(row, worktree, fresh.identity.baseCommit)
          if (refusal !== undefined) return errorResponse(409, refusal)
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
          const latestRow = planWorktree(
            latest.facts,
            {
              primary: latest.identity.primary,
              ...(latest.identity.base === undefined ? {} : { base: latest.identity.base }),
            },
            host.config,
            host.now(),
            liveAgents,
          )
          const latestConfirmation =
            latest.identity.base === fresh.identity.base &&
            latest.identity.baseCommit !== undefined &&
            latest.identity.baseCommit === fresh.identity.baseCommit &&
            !latestRow.permanent &&
            !latestRow.safe
              ? await confirmationOf(latestRow, latest.facts, latest.identity.baseCommit)
              : undefined
          if (latestConfirmation?.fingerprint !== confirmation.fingerprint) {
            return errorResponse(
              409,
              'The worktree changed after the confirmation; review the refreshed details.',
              { detail: await detailOf(latestRow, latest.facts, latest.identity.baseCommit) },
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
  ]
}
