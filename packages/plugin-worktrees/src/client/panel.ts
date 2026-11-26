/**
 * Worktrees panel data: document-relative Host routes, the additive wire
 * shapes the routes return, defensive decoders, relative-time wording, status
 * tones, and the requests the right-sidebar tab makes. No React here.
 */

import type { RelativeTimeUnit, TagTone } from '@deepseek-ai/dsh-client-ui-primitives'
import { relativeTime } from '@deepseek-ai/dsh-client-ui-primitives'

/** Document-relative list route; relative so the Web and desktop shells agree. */
export const LIST_PATH = 'api/plugins/dsh-setup-worktrees/list'
export const DETAIL_PATH = 'api/plugins/dsh-setup-worktrees/detail'
export const REPORTS_PATH = 'api/plugins/dsh-setup-worktrees/reports'
export const SWEEP_PATH = 'api/plugins/dsh-setup-worktrees/sweep'
export const REMOVE_PATH = 'api/plugins/dsh-setup-worktrees/remove'

/** Tab-type registry identity; also the body slot key. */
export const WORKTREES_ID = '@dsh-setup/plugin-worktrees/panel'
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
  readonly changedFiles: number
  readonly unmergedCommits: number
}

/** The repository header facts. */
export interface RepoFacts {
  readonly primary: string
  readonly base: string | null
  readonly scope: string
  readonly sweepAt: string
  readonly staleDays: number
  readonly minIdleMinutes: number
}

export interface ListResponse {
  readonly repo: RepoFacts
  readonly worktrees: readonly WorktreeRow[]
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

/** Relative-time wording of a stored instant, e.g. `2h ago`. */
export function relativeLabel(iso: string | null, now: Date = new Date()): string | null {
  if (iso === null) return null
  const at = new Date(iso).getTime()
  if (Number.isNaN(at)) return null
  const { unit, n } = relativeTime(at, now.getTime())
  if (unit === 'now') return 'just now'
  const suffix: Record<Exclude<RelativeTimeUnit, 'now'>, string> = {
    minutes: 'm',
    hours: 'h',
    days: 'd',
    months: 'mo',
    years: 'y',
  }
  return `${String(n)}${suffix[unit]} ago`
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
  const changedFiles = count(value.changedFiles)
  const unmergedCommits = count(value.unmergedCommits)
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
    unmergedCommits === undefined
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
    changedFiles,
    unmergedCommits,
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
  return { primary, base, scope, sweepAt, staleDays, minIdleMinutes }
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
    private readonly sessionId: string,
    private readonly fetchDetail: (
      sessionId: string,
      path: string,
    ) => Promise<DetailResponse> = requestDetail,
  ) {}

  /** Load one row; undefined means a newer selection superseded this request. */
  async load(path: string): Promise<DetailResponse | undefined> {
    this.sequence += 1
    const token = this.sequence
    try {
      const payload = await this.fetchDetail(this.sessionId, path)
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

function sessionQuery(sessionId: string): string {
  return `session=${encodeURIComponent(sessionId)}`
}

/** Read the workspace's worktree inventory. */
export async function requestList(sessionId: string): Promise<ListResponse> {
  const response = await fetch(`${LIST_PATH}?${sessionQuery(sessionId)}`, {
    headers: { accept: 'application/json' },
    credentials: 'same-origin',
  })
  if (!response.ok) throw await failureOf(response, 'The worktree list request failed')
  const payload = decodeList(await response.json())
  if (payload === undefined) throw new Error('The worktree list response was not understood.')
  return payload
}

/** Read one worktree's commits and files, plus its confirmation when unsafe. */
export async function requestDetail(sessionId: string, path: string): Promise<DetailResponse> {
  const response = await fetch(
    `${DETAIL_PATH}?${sessionQuery(sessionId)}&path=${encodeURIComponent(path)}`,
    { headers: { accept: 'application/json' }, credentials: 'same-origin' },
  )
  if (!response.ok) throw await failureOf(response, 'The worktree detail request failed')
  const payload = decodeDetailBody(await response.json())
  if (payload === undefined) throw new Error('The worktree detail response was not understood.')
  return payload
}

/** Read the recent sweeps and the latest report-write failure. */
export async function requestReports(sessionId: string): Promise<ReportsResponse> {
  const response = await fetch(`${REPORTS_PATH}?${sessionQuery(sessionId)}`, {
    headers: { accept: 'application/json' },
    credentials: 'same-origin',
  })
  if (!response.ok) throw await failureOf(response, 'The sweep report request failed')
  const payload = decodeReports(await response.json())
  if (payload === undefined) throw new Error('The sweep report response was not understood.')
  return payload
}

/** Run one sweep for the session workspace. */
export async function requestSweep(sessionId: string): Promise<SweepResponse> {
  const response = await fetch(SWEEP_PATH, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ session: sessionId }),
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
  sessionId: string,
  path: string,
  confirmation?: Confirmation,
): Promise<RemoveResponse> {
  const body: Record<string, unknown> = { session: sessionId, path }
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
    const confirmation =
      payload === undefined ? undefined : decodeConfirmation(payload.confirmation)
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

/** What one delete click decided on the panel side. */
export type DeleteOutcome =
  | { readonly status: 'removed' }
  | { readonly status: 'refused'; readonly reason: string; readonly confirmation?: Confirmation }

/** Delete one worktree; a refusal carrying a refreshed confirmation reopens it. */
export async function deleteWorktree(
  sessionId: string,
  path: string,
  confirmation?: Confirmation,
): Promise<DeleteOutcome> {
  try {
    await requestRemove(sessionId, path, confirmation)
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
