/**
 * Worktrees panel data: document-relative Host routes, the additive wire
 * shapes the routes return, defensive decoders, status tones, and the requests
 * the right-sidebar tab makes. No React here.
 */

import type { TagTone } from '@deepseek-ai/dsh-client-ui-primitives'

/** Document-relative list route; relative so the Web and desktop shells agree. */
export const LIST_PATH = 'api/plugins/dsh-studio-worktrees/list'
export const DETAIL_PATH = 'api/plugins/dsh-studio-worktrees/detail'
export const REPORTS_PATH = 'api/plugins/dsh-studio-worktrees/reports'
export const SWEEP_PATH = 'api/plugins/dsh-studio-worktrees/sweep'
export const REMOVE_PATH = 'api/plugins/dsh-studio-worktrees/remove'
export const OVERVIEW_PATH = 'api/plugins/dsh-studio-worktrees/overview'
export const SIZES_PATH = 'api/plugins/dsh-studio-worktrees/sizes'
export const DIFF_PATH = 'api/plugins/dsh-studio-worktrees/diff'

/** A request's subject: the current live session, a retained workspace id, or both. */
export interface RequestTarget {
  readonly session?: string
  readonly workspace?: string
}

/** One measured size as the Host returns it. */
export interface SizeMeasurement {
  /** null when no complete measurement exists and the latest scan failed. */
  readonly bytes: number | null
  readonly measuredAt: string
  readonly partial: boolean
  readonly reason?: string
}

/** Tab-type registry identity; also the body slot key. */
export const WORKTREES_ID = '@dsh-studio/plugin-worktrees/panel'
/** Tab kind the panel claims. */
export const WORKTREES_KIND = 'worktrees'
/** The Start card opens this page address. */
export const ROOT_ADDRESS = 'sidebar://worktrees'

/** One worktree row as the Host returns it. */
export interface WorktreeRow {
  readonly path: string
  readonly branch: string | null
  readonly head: string
  /** The repository's primary checkout, identified by the Host, never removable. */
  readonly primary: boolean
  readonly status: string
  readonly reason: string
  readonly permanent: boolean
  readonly safe: boolean
  readonly eligible: boolean
  readonly detached: boolean
  readonly created: string | null
  readonly lastActivity: string | null
  /** Tri-state ancestry: null when it could not be determined. */
  readonly merged: boolean | null
  readonly changedFiles: number
  readonly unmergedCommits: number
  /** The Host can issue a review-bound force confirmation for this row. */
  readonly confirmable: boolean
  /** The last measured disk usage; null until a scan ran. */
  readonly size: SizeMeasurement | null
}

/** The repository header facts. */
export interface RepoFacts {
  readonly primary: string
  readonly base: string | null
  readonly scope: string
  readonly sweepAt: string
  readonly staleDays: number
  readonly minIdleMinutes: number
  /** Agents running a turn in this workspace right now. */
  readonly liveAgents: number
}

export interface ListResponse {
  readonly repo: RepoFacts
  readonly worktrees: readonly WorktreeRow[]
}

/** One cleanup category's count and measured size. */
export interface CategoryFacts {
  readonly count: number
  readonly size: SizeMeasurement | null
}

/** One workspace row of the vertical overview. */
export interface WorkspaceRow {
  readonly id: string
  readonly name: string
  readonly primary: string
  readonly base: string | null
  readonly current: boolean
  readonly linked: number
  readonly liveAgents: number
  readonly safe: CategoryFacts
  readonly review: CategoryFacts
  readonly inUse: CategoryFacts
  readonly total: SizeMeasurement | null
}

export interface OverviewResponse {
  readonly current: string | null
  readonly workspaces: readonly WorkspaceRow[]
}

export interface SizesResponse {
  readonly sizes: readonly { readonly path: string; readonly size: SizeMeasurement | null }[]
}

/** One reviewed file with its bounded diff. */
export interface DiffFile {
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

export interface DiffCommit {
  readonly hash: string
  readonly subject: string
  readonly at: string | null
}

export interface DiffResponse {
  readonly worktree: WorktreeRow
  readonly base: string | null
  readonly detached: boolean
  readonly commits: readonly DiffCommit[]
  readonly commitsComplete: boolean
  readonly commitFiles: readonly DiffFile[]
  readonly workingFiles: readonly DiffFile[]
  readonly truncated: boolean
  readonly truncatedReason?: string
  /** The exact loss the force confirmation carries; absent when unverifiable. */
  readonly confirmation?: Confirmation
  /** Why force delete is unavailable; the review is still readable. */
  readonly refusal?: string
}

export interface WireFile {
  readonly path: string
  readonly code: string
  readonly untracked: boolean
}

export interface Confirmation {
  readonly fingerprint: string
  readonly reason: string
  readonly commits: readonly string[]
  readonly commitsComplete: boolean
  readonly files: readonly WireFile[]
  readonly filesComplete: boolean
}

export interface DetailResponse {
  readonly worktree: WorktreeRow
  readonly commits: readonly string[]
  readonly commitsComplete: boolean
  readonly files: readonly WireFile[]
  readonly filesComplete: boolean
  readonly confirmation?: Confirmation
  readonly refusal?: string
}

export interface ReportRow {
  readonly path: string
  readonly branch?: string
  readonly status: string
  readonly reason: string
  readonly error?: string
}

export interface SweepReport {
  readonly at: string
  readonly trigger: string
  /** The base branch, or null when no base resolved for that sweep. */
  readonly base?: string | null
  readonly removed: readonly ReportRow[]
  readonly kept: readonly ReportRow[]
  readonly failed: readonly ReportRow[]
  readonly error?: string
}

export interface ReportFailure {
  readonly at: string
  readonly message: string
}

export interface ReportsResponse {
  readonly reports: readonly SweepReport[]
  readonly failure?: ReportFailure
}

export interface SweepResponse {
  readonly report: SweepReport
  readonly reportError?: string
}

export interface RemoveResponse {
  readonly ok: true
  readonly path: string
  readonly forced: boolean
}

/** The tone for one derived status; the same status always gets the same tone. */
export function statusTone(status: string): TagTone {
  switch (status) {
    case 'merged':
      return 'success'
    case 'unmerged':
    case 'modified':
    case 'stalled':
      return 'warning'
    case 'in use':
      return 'info'
    case 'unknown-base':
      return 'danger'
    case 'locked':
    case 'dsh-owned':
    case 'snapshot':
    case 'detached':
    case 'primary':
    case 'manual':
      return 'quiet'
    default:
      return 'neutral'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function nullableText(value: unknown): string | null | undefined {
  if (value === null) return null
  return text(value)
}

function flag(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function decodeSize(value: unknown): SizeMeasurement | undefined {
  if (value === null) return undefined
  if (!isRecord(value)) return undefined
  const bytes = value.bytes === null ? null : count(value.bytes)
  const measuredAt = text(value.measuredAt)
  const partial = flag(value.partial)
  const reason = value.reason === undefined ? undefined : text(value.reason)
  if (
    (value.bytes !== null && bytes === undefined) ||
    measuredAt === undefined ||
    partial === undefined
  ) {
    return undefined
  }
  if (value.reason !== undefined && reason === undefined) return undefined
  return {
    bytes: bytes ?? null,
    measuredAt,
    partial,
    ...(reason === undefined ? {} : { reason }),
  }
}

function decodeRow(value: unknown): WorktreeRow | undefined {
  if (!isRecord(value)) return undefined
  const path = text(value.path)
  const head = text(value.head)
  const status = text(value.status)
  const reason = text(value.reason)
  const branch = nullableText(value.branch)
  const created = nullableText(value.created)
  const lastActivity = nullableText(value.lastActivity)
  const permanent = flag(value.permanent)
  const safe = flag(value.safe)
  const eligible = flag(value.eligible)
  const detached = flag(value.detached)
  const primary = flag(value.primary) ?? status === 'primary'
  const changedFiles = countOf(value.changedFiles)
  const unmergedCommits = countOf(value.unmergedCommits)
  const confirmable = flag(value.confirmable) ?? false
  const merged = value.merged === undefined || value.merged === null ? null : flag(value.merged)
  const size = value.size === undefined ? null : value.size === null ? null : decodeSize(value.size)
  if (
    path === undefined ||
    head === undefined ||
    status === undefined ||
    reason === undefined ||
    branch === undefined ||
    created === undefined ||
    lastActivity === undefined ||
    permanent === undefined ||
    safe === undefined ||
    eligible === undefined ||
    detached === undefined ||
    changedFiles === undefined ||
    unmergedCommits === undefined ||
    (value.merged !== undefined && value.merged !== null && merged === undefined) ||
    (value.size !== undefined && value.size !== null && size === undefined)
  ) {
    return undefined
  }
  return {
    path,
    branch,
    head,
    primary,
    status,
    reason,
    permanent,
    safe,
    eligible,
    detached,
    created,
    lastActivity,
    merged: merged ?? null,
    changedFiles,
    unmergedCommits,
    confirmable,
    size: size ?? null,
  }
}

function decodeRepo(value: unknown): RepoFacts | undefined {
  if (!isRecord(value)) return undefined
  const primary = text(value.primary)
  const base = nullableText(value.base)
  const scope = text(value.scope)
  const sweepAt = text(value.sweepAt)
  const staleDays = count(value.staleDays)
  const minIdleMinutes = count(value.minIdleMinutes)
  const liveAgents = countOf(value.liveAgents) ?? 0
  if (
    primary === undefined ||
    base === undefined ||
    scope === undefined ||
    sweepAt === undefined ||
    staleDays === undefined ||
    minIdleMinutes === undefined
  ) {
    return undefined
  }
  return { primary, base, scope, sweepAt, staleDays, minIdleMinutes, liveAgents }
}

function decodeFile(value: unknown): WireFile | undefined {
  if (!isRecord(value)) return undefined
  const path = text(value.path)
  const code = text(value.code)
  const untracked = flag(value.untracked)
  if (path === undefined || code === undefined || untracked === undefined) return undefined
  return { path, code, untracked }
}

function decodeFiles(value: unknown): WireFile[] | undefined {
  if (!Array.isArray(value)) return undefined
  const files: WireFile[] = []
  for (const entry of value) {
    const file = decodeFile(entry)
    if (file === undefined) return undefined
    files.push(file)
  }
  return files
}

function decodeStrings(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const strings: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') return undefined
    strings.push(entry)
  }
  return strings
}

function decodeConfirmation(value: unknown): Confirmation | undefined {
  if (!isRecord(value)) return undefined
  const fingerprint = text(value.fingerprint)
  const reason = text(value.reason)
  const commits = decodeStrings(value.commits)
  const commitsComplete = flag(value.commitsComplete)
  const files = decodeFiles(value.files)
  const filesComplete = flag(value.filesComplete) ?? true
  if (
    fingerprint === undefined ||
    reason === undefined ||
    commits === undefined ||
    commitsComplete === undefined ||
    files === undefined
  ) {
    return undefined
  }
  return { fingerprint, reason, commits, commitsComplete, files, filesComplete }
}

function decodeDetail(value: unknown): DetailResponse | undefined {
  if (!isRecord(value)) return undefined
  const worktree = decodeRow(value.worktree)
  const commits = decodeStrings(value.commits)
  const commitsComplete = flag(value.commitsComplete)
  const files = decodeFiles(value.files)
  const filesComplete = flag(value.filesComplete) ?? true
  if (
    worktree === undefined ||
    commits === undefined ||
    commitsComplete === undefined ||
    files === undefined
  ) {
    return undefined
  }
  const confirmation =
    value.confirmation === undefined ? undefined : decodeConfirmation(value.confirmation)
  if (value.confirmation !== undefined && confirmation === undefined) return undefined
  const refusal = value.refusal === undefined ? undefined : text(value.refusal)
  if (value.refusal !== undefined && refusal === undefined) return undefined
  return {
    worktree,
    commits,
    commitsComplete,
    files,
    filesComplete,
    ...(confirmation === undefined ? {} : { confirmation }),
    ...(refusal === undefined ? {} : { refusal }),
  }
}

function decodeReportRow(value: unknown): ReportRow | undefined {
  if (!isRecord(value)) return undefined
  const path = text(value.path)
  const status = text(value.status)
  const reason = text(value.reason)
  const branch = value.branch === undefined ? undefined : text(value.branch)
  const error = value.error === undefined ? undefined : text(value.error)
  if (path === undefined || status === undefined || reason === undefined) return undefined
  if (value.branch !== undefined && branch === undefined) return undefined
  if (value.error !== undefined && error === undefined) return undefined
  return {
    path,
    status,
    reason,
    ...(branch === undefined ? {} : { branch }),
    ...(error === undefined ? {} : { error }),
  }
}

function decodeReportRows(value: unknown): ReportRow[] | undefined {
  if (!Array.isArray(value)) return undefined
  const rows: ReportRow[] = []
  for (const entry of value) {
    const row = decodeReportRow(entry)
    if (row === undefined) return undefined
    rows.push(row)
  }
  return rows
}

function decodeReport(value: unknown): SweepReport | undefined {
  if (!isRecord(value)) return undefined
  const at = text(value.at)
  const trigger = text(value.trigger)
  const removed = decodeReportRows(value.removed)
  const kept = decodeReportRows(value.kept)
  const failed = decodeReportRows(value.failed)
  const base = value.base === undefined ? undefined : value.base === null ? null : text(value.base)
  const error = value.error === undefined ? undefined : text(value.error)
  if (at === undefined || trigger === undefined) return undefined
  if (removed === undefined || kept === undefined || failed === undefined) return undefined
  if (value.base !== undefined && base === undefined) return undefined
  if (value.error !== undefined && error === undefined) return undefined
  return {
    at,
    trigger,
    removed,
    kept,
    failed,
    ...(base === undefined ? {} : { base }),
    ...(error === undefined ? {} : { error }),
  }
}

/** Decode the list response. */
export function decodeList(body: unknown): ListResponse | undefined {
  if (!isRecord(body)) return undefined
  const repo = decodeRepo(body.repo)
  if (repo === undefined || !Array.isArray(body.worktrees)) return undefined
  const worktrees: WorktreeRow[] = []
  for (const entry of body.worktrees) {
    const row = decodeRow(entry)
    if (row === undefined) return undefined
    worktrees.push(row)
  }
  return { repo, worktrees }
}

/** Decode one detail response. */
export function decodeDetailBody(body: unknown): DetailResponse | undefined {
  return decodeDetail(body)
}

/** Decode the reports response. */
export function decodeReports(body: unknown): ReportsResponse | undefined {
  if (!isRecord(body) || !Array.isArray(body.reports)) return undefined
  const reports: SweepReport[] = []
  for (const entry of body.reports) {
    const report = decodeReport(entry)
    if (report === undefined) return undefined
    reports.push(report)
  }
  if (body.failure === undefined) return { reports }
  if (!isRecord(body.failure)) return undefined
  const at = text(body.failure.at)
  const message = text(body.failure.message)
  if (at === undefined || message === undefined) return undefined
  return { reports, failure: { at, message } }
}

/** Decode one sweep response. */
export function decodeSweep(body: unknown): SweepResponse | undefined {
  if (!isRecord(body)) return undefined
  const report = decodeReport(body.report)
  if (report === undefined) return undefined
  const reportError = body.reportError === undefined ? undefined : text(body.reportError)
  if (body.reportError !== undefined && reportError === undefined) return undefined
  return { report, ...(reportError === undefined ? {} : { reportError }) }
}

/** A Host refusal that carries the refreshed confirmation for an unsafe delete. */
export class Refused extends Error {
  readonly confirmation: Confirmation | undefined

  constructor(message: string, confirmation: Confirmation | undefined) {
    super(message)
    this.name = 'Refused'
    this.confirmation = confirmation
  }
}

/**
 * One row's detail requests. A newer selection or a collapse invalidates every
 * earlier request, so a slow response for row A can never populate row B.
 */
export class DetailLoader {
  private sequence = 0

  constructor(
    private readonly target: RequestTarget,
    private readonly fetchDetail: (
      target: RequestTarget,
      path: string,
    ) => Promise<DetailResponse> = requestDetail,
  ) {}

  /** Load one row; undefined means a newer selection superseded this request. */
  async load(path: string): Promise<DetailResponse | undefined> {
    this.sequence += 1
    const token = this.sequence
    try {
      const payload = await this.fetchDetail(this.target, path)
      return this.sequence === token ? payload : undefined
    } catch (error) {
      if (this.sequence !== token) return undefined
      throw error
    }
  }

  /** Invalidate every in-flight request. */
  cancel(): void {
    this.sequence += 1
  }
}

async function readJson(response: Response): Promise<Record<string, unknown> | undefined> {
  const body: unknown = await response.json().catch(() => undefined)
  return isRecord(body) ? body : undefined
}

/** One read failure with the Host's message when it sent one. */
async function failureOf(response: Response, fallback: string): Promise<Error> {
  const body = await readJson(response)
  const error = body === undefined ? undefined : text(body.error)
  return new Error(error ?? `${fallback} (${String(response.status)}).`)
}

function decodeCategory(value: unknown): CategoryFacts | undefined {
  if (!isRecord(value)) return undefined
  const count = countOf(value.count)
  const size = value.size === null ? null : decodeSize(value.size)
  if (count === undefined || (value.size !== null && size === undefined)) return undefined
  return { count, size: size ?? null }
}

function decodeWorkspaceRow(value: unknown): WorkspaceRow | undefined {
  if (!isRecord(value)) return undefined
  const id = text(value.id)
  const name = text(value.name)
  const primary = text(value.primary)
  const base = nullableText(value.base)
  const current = flag(value.current)
  const linked = countOf(value.linked)
  const liveAgents = countOf(value.liveAgents) ?? 0
  const safe = decodeCategory(value.safe)
  const review = decodeCategory(value.review)
  const inUse = decodeCategory(value.inUse)
  const total = value.total === null ? null : decodeSize(value.total)
  if (
    id === undefined ||
    name === undefined ||
    primary === undefined ||
    base === undefined ||
    current === undefined ||
    linked === undefined ||
    safe === undefined ||
    review === undefined ||
    inUse === undefined ||
    (value.total !== null && total === undefined)
  ) {
    return undefined
  }
  return {
    id,
    name,
    primary,
    base,
    current,
    linked,
    liveAgents,
    safe,
    review,
    inUse,
    total: total ?? null,
  }
}

/** Decode the vertical overview. */
export function decodeOverview(body: unknown): OverviewResponse | undefined {
  if (!isRecord(body) || !Array.isArray(body.workspaces)) return undefined
  const current = body.current === null ? null : text(body.current)
  if (body.current !== null && current === undefined) return undefined
  const workspaces: WorkspaceRow[] = []
  for (const entry of body.workspaces) {
    const row = decodeWorkspaceRow(entry)
    if (row === undefined) return undefined
    workspaces.push(row)
  }
  return { current: current ?? null, workspaces }
}

/** Decode one sizes rescan response. */
export function decodeSizes(body: unknown): SizesResponse | undefined {
  if (!isRecord(body) || !Array.isArray(body.sizes)) return undefined
  const sizes: { path: string; size: SizeMeasurement | null }[] = []
  for (const entry of body.sizes) {
    if (!isRecord(entry)) return undefined
    const path = text(entry.path)
    const size = entry.size === null ? null : decodeSize(entry.size)
    if (path === undefined || (entry.size !== null && size === undefined)) return undefined
    sizes.push({ path, size: size ?? null })
  }
  return { sizes }
}

function decodeDiffFile(value: unknown): DiffFile | undefined {
  if (!isRecord(value)) return undefined
  const path = text(value.path)
  const code = text(value.code)
  const untracked = flag(value.untracked)
  const binary = flag(value.binary)
  const diff = text(value.diff)
  const truncated = flag(value.truncated)
  const additions = value.additions === null ? null : countOf(value.additions)
  const deletions = value.deletions === null ? null : countOf(value.deletions)
  const notReviewable = value.notReviewable === undefined ? undefined : text(value.notReviewable)
  if (
    path === undefined ||
    code === undefined ||
    untracked === undefined ||
    binary === undefined ||
    diff === undefined ||
    truncated === undefined ||
    (value.additions !== null && additions === undefined) ||
    (value.deletions !== null && deletions === undefined) ||
    (value.notReviewable !== undefined && notReviewable === undefined)
  ) {
    return undefined
  }
  return {
    path,
    code,
    untracked,
    additions: additions ?? null,
    deletions: deletions ?? null,
    binary,
    diff,
    truncated,
    ...(notReviewable === undefined ? {} : { notReviewable }),
  }
}

function decodeDiffFiles(value: unknown): DiffFile[] | undefined {
  if (!Array.isArray(value)) return undefined
  const files: DiffFile[] = []
  for (const entry of value) {
    const file = decodeDiffFile(entry)
    if (file === undefined) return undefined
    files.push(file)
  }
  return files
}

function decodeDiffCommit(value: unknown): DiffCommit | undefined {
  if (!isRecord(value)) return undefined
  const hash = text(value.hash)
  const subject = text(value.subject)
  const at = value.at === null ? null : text(value.at)
  if (hash === undefined || subject === undefined || (value.at !== null && at === undefined)) {
    return undefined
  }
  return { hash, subject, at: at ?? null }
}

/** Decode the bounded review of one worktree. */
export function decodeDiff(body: unknown): DiffResponse | undefined {
  if (!isRecord(body)) return undefined
  const worktree = decodeRow(body.worktree)
  const base = nullableText(body.base)
  const detached = flag(body.detached)
  const commitsComplete = flag(body.commitsComplete)
  const commitFiles = decodeDiffFiles(body.commitFiles)
  const workingFiles = decodeDiffFiles(body.workingFiles)
  const truncated = flag(body.truncated)
  if (
    worktree === undefined ||
    base === undefined ||
    detached === undefined ||
    commitsComplete === undefined ||
    commitFiles === undefined ||
    workingFiles === undefined ||
    truncated === undefined ||
    !Array.isArray(body.commits)
  ) {
    return undefined
  }
  const commits: DiffCommit[] = []
  for (const entry of body.commits) {
    const commit = decodeDiffCommit(entry)
    if (commit === undefined) return undefined
    commits.push(commit)
  }
  const confirmation =
    body.confirmation === undefined ? undefined : decodeConfirmation(body.confirmation)
  if (body.confirmation !== undefined && confirmation === undefined) return undefined
  const refusal = body.refusal === undefined ? undefined : text(body.refusal)
  if (body.refusal !== undefined && refusal === undefined) return undefined
  const truncatedReason =
    body.truncatedReason === undefined ? undefined : text(body.truncatedReason)
  if (body.truncatedReason !== undefined && truncatedReason === undefined) return undefined
  return {
    worktree,
    base,
    detached,
    commits,
    commitsComplete,
    commitFiles,
    workingFiles,
    truncated,
    ...(truncatedReason === undefined ? {} : { truncatedReason }),
    ...(confirmation === undefined ? {} : { confirmation }),
    ...(refusal === undefined ? {} : { refusal }),
  }
}

function targetQuery(target: RequestTarget): string {
  const params = new URLSearchParams()
  if (target.session !== undefined) params.set('session', target.session)
  if (target.workspace !== undefined) params.set('workspace', target.workspace)
  return params.toString()
}

function targetBody(target: RequestTarget): Record<string, string> {
  return {
    ...(target.session === undefined ? {} : { session: target.session }),
    ...(target.workspace === undefined ? {} : { workspace: target.workspace }),
  }
}

/** Read the workspace's worktree inventory. */
export async function requestList(target: RequestTarget): Promise<ListResponse> {
  const response = await fetch(`${LIST_PATH}?${targetQuery(target)}`, {
    headers: { accept: 'application/json' },
    credentials: 'same-origin',
  })
  if (!response.ok) throw await failureOf(response, 'The worktree list request failed')
  const payload = decodeList(await response.json())
  if (payload === undefined) throw new Error('The worktree list response was not understood.')
  return payload
}

/** Read one worktree's commits and files, plus its confirmation when unsafe. */
export async function requestDetail(target: RequestTarget, path: string): Promise<DetailResponse> {
  const response = await fetch(
    `${DETAIL_PATH}?${targetQuery(target)}&path=${encodeURIComponent(path)}`,
    { headers: { accept: 'application/json' }, credentials: 'same-origin' },
  )
  if (!response.ok) throw await failureOf(response, 'The worktree detail request failed')
  const payload = decodeDetailBody(await response.json())
  if (payload === undefined) throw new Error('The worktree detail response was not understood.')
  return payload
}

/** Read one worktree's bounded change review. */
export async function requestDiff(target: RequestTarget, path: string): Promise<DiffResponse> {
  const response = await fetch(
    `${DIFF_PATH}?${targetQuery(target)}&path=${encodeURIComponent(path)}`,
    { headers: { accept: 'application/json' }, credentials: 'same-origin' },
  )
  if (!response.ok) throw await failureOf(response, 'The change review request failed')
  const payload = decodeDiff(await response.json())
  if (payload === undefined) throw new Error('The change review response was not understood.')
  return payload
}

/** Read the recent sweeps and the latest report-write failure. */
export async function requestReports(target: RequestTarget): Promise<ReportsResponse> {
  const response = await fetch(`${REPORTS_PATH}?${targetQuery(target)}`, {
    headers: { accept: 'application/json' },
    credentials: 'same-origin',
  })
  if (!response.ok) throw await failureOf(response, 'The sweep report request failed')
  const payload = decodeReports(await response.json())
  if (payload === undefined) throw new Error('The sweep report response was not understood.')
  return payload
}

/** Read every workspace known to the Host. */
export async function requestOverview(target: RequestTarget): Promise<OverviewResponse> {
  const response = await fetch(`${OVERVIEW_PATH}?${targetQuery(target)}`, {
    headers: { accept: 'application/json' },
    credentials: 'same-origin',
  })
  if (!response.ok) throw await failureOf(response, 'The workspace overview request failed')
  const payload = decodeOverview(await response.json())
  if (payload === undefined) throw new Error('The workspace overview response was not understood.')
  return payload
}

/** Measure (or rescan) one workspace's linked checkouts. */
export async function requestSizes(target: RequestTarget, rescan: boolean): Promise<SizesResponse> {
  const response = await fetch(SIZES_PATH, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ ...targetBody(target), rescan }),
  })
  if (!response.ok) throw await failureOf(response, 'The size scan request failed')
  const payload = decodeSizes(await response.json())
  if (payload === undefined) throw new Error('The size scan response was not understood.')
  return payload
}

/** Run one sweep for the selected workspace. */
export async function requestSweep(target: RequestTarget): Promise<SweepResponse> {
  const response = await fetch(SWEEP_PATH, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(targetBody(target)),
  })
  if (!response.ok) throw await failureOf(response, 'The sweep request failed')
  const payload = decodeSweep(await response.json())
  if (payload === undefined) throw new Error('The sweep response was not understood.')
  return payload
}

/**
 * Delete one checkout. Without a confirmation this is the one-click safe path;
 * with one it carries `confirm: true` and the Host fingerprint, and the Host
 * refuses a mismatch with the refreshed confirmation.
 */
export async function requestRemove(
  target: RequestTarget,
  path: string,
  confirmation?: Confirmation,
): Promise<RemoveResponse> {
  const body: Record<string, unknown> = { ...targetBody(target), path }
  if (confirmation !== undefined) {
    body.confirm = true
    body.fingerprint = confirmation.fingerprint
  }
  const response = await fetch(REMOVE_PATH, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const payload = await readJson(response)
    const message = payload === undefined ? undefined : text(payload.error)
    // A changed-candidate refusal carries the refreshed inventory under
    // `detail`; its confirmation is the one the owner must review again.
    const detail = payload?.detail === undefined ? undefined : decodeDetailBody(payload.detail)
    const confirmation =
      payload === undefined
        ? undefined
        : payload.confirmation === undefined
          ? detail?.confirmation
          : decodeConfirmation(payload.confirmation)
    throw new Refused(
      message ?? `The delete request failed (${String(response.status)}).`,
      confirmation,
    )
  }
  const payload = (await response.json().catch(() => undefined)) as RemoveResponse | undefined
  if (payload === undefined || payload.ok !== true) {
    throw new Error('The delete response was not understood.')
  }
  return payload
}

/** What one delete decided on the panel side. */
export type DeleteOutcome =
  | { readonly status: 'removed' }
  | { readonly status: 'refused'; readonly reason: string; readonly confirmation?: Confirmation }

/** Delete one worktree; a refusal carrying a refreshed confirmation reopens it. */
export async function deleteWorktree(
  target: RequestTarget,
  path: string,
  confirmation?: Confirmation,
): Promise<DeleteOutcome> {
  try {
    await requestRemove(target, path, confirmation)
    return { status: 'removed' }
  } catch (error) {
    if (error instanceof Refused) {
      return {
        status: 'refused',
        reason: error.message,
        ...(error.confirmation === undefined ? {} : { confirmation: error.confirmation }),
      }
    }
    throw error
  }
}

/** The `count` helper under a name the newer decoders use without shadowing. */
function countOf(value: unknown): number | undefined {
  return count(value)
}
