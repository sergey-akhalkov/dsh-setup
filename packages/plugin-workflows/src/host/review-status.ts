import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { CHANGE_NAME } from './command-parse.js'
import { DEFINITION_ID, type Definition, reviewStoreOf, type Step } from './definitions.js'
import { currentSpecDigest, MAX_REVIEW_RECORD_BYTES, readWorkspaceFile } from './evidence.js'
import { isInside } from './fs-change.js'
import { SESSION_ID } from './involvement.js'
import {
  checkedTaskLines,
  portableTaskReview,
  type ReviewApprovalBinding,
  reviewerBinding,
  type TaskLine,
} from './parity.js'
import { localRecordError } from './projection.js'
import { concentratedFindingClasses, sanitizeReviewText, workspacePattern } from './review.js'
import { RUN_ID, type WorkflowRun } from './runs.js'
import { sectionRecordId, taskOf } from './tasks.js'
import type { ReviewLiveness } from './tools.js'

/**
 * The review read model the change card and the session rows render: the static
 * whole-spec verdict at its digest with the portable task-review coverage the
 * archive gate counts, and the live projection of the reviews the scheduler is
 * running. One definition of "reviewed" — the gate's — so the card can never
 * disagree with an archive decision; liveness stays the executor's #7 rule and
 * is never re-derived here.
 */

export interface ChangeReviewSummary {
  /** The last local whole-spec record, or null when no local record exists. */
  readonly spec: {
    readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR'
    /** The record digest equals the current change-artifact digest. */
    readonly current: boolean
    /** ISO timestamp of the record. */
    readonly at: string
    readonly findings: number
    readonly reviewer: string
    readonly model?: string
  } | null
  /** Checked-task coverage, or null when tasks.md is missing/unreadable. */
  readonly tasks: {
    readonly checked: number
    readonly passed: number
    /** The missing checked tasks' numbers, bounded to 20 entries. */
    readonly missing: readonly string[]
    /** Newest matching approval time, when there is at least one. */
    readonly at?: string
  } | null
}

/** One live or waiting review the card and the session rows render. */
export interface ReviewLiveEntry {
  readonly session: string
  /** The durable run id: one review instance, stable across polls. */
  readonly runId: string
  readonly change: string
  readonly definition: string
  /** The record store the review publishes to; a gated producer writes it. */
  readonly store?: string
  /** `spec` for a whole spec phase, `tasks` for task scope, `integration` for integration. */
  readonly unit: 'spec' | 'tasks' | 'integration'
  /** Stable unit identity (`task:<id>` or `section:<key>`); labels are display only. */
  readonly unitKey?: string
  /** Bounded unit detail: a section title, a task number, or a phase. */
  readonly label?: string
  readonly state: 'starting' | 'live' | 'waiting'
  readonly attempt: number
  /** ISO timestamp of when the current attempt started (or began waiting). */
  readonly since: string
  /** The checked task ids this review covers, when the run records them. */
  readonly covered?: readonly string[]
  /** The reviewed-inputs digest the run bound, when it recorded one. */
  readonly digest?: string
  /** The scoped digest of the change's owned surface, for whole-scope coverage. */
  readonly scopeDigest?: string
  /** The engine's failure class on an ERROR settlement. */
  readonly failureClass?: string
  /** The installed definition's display name, when the workspace has it. */
  readonly title?: string
  /** The bounded, path-redacted assignment preview of the running attempt. */
  readonly prompt?: string
}

/** One repeated finding class and its count on a settled record. */
export interface ReviewFindingClassCount {
  readonly class: string
  readonly count: number
}

/** One settled review the header panel keeps until the owner clears it. */
export interface ReviewSettledEntry extends Omit<ReviewLiveEntry, 'state' | 'prompt'> {
  readonly state: 'settled'
  /** The installed definition's display name; the definition id when unknown. */
  readonly title: string
  /** The record store the settlement was published to; a gated producer writes it. */
  readonly store?: string
  readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR'
  /** The verdict record's finding count. */
  readonly findings: number
  /** The bounded repeated finding classes, highest count first. */
  readonly classes: readonly ReviewFindingClassCount[]
  /**
   * Severity and title of earlier FINDINGS for the same change and unit, newest
   * first, bounded. Never carries evidence text, a prompt, or a workspace path.
   */
  readonly history?: readonly ReviewHistoryFinding[]
  /** ISO timestamp of the settlement. */
  readonly settledAt: string
}

/** One earlier finding kept for the panel's history list; no evidence text. */
export interface ReviewHistoryFinding {
  readonly severity: 'P0' | 'P1'
  readonly title: string
}

/**
 * One due review unit with no run: no run id and no verdict, so the panel can
 * never mistake it for a live or settled review. `command` is the exact
 * explicit start the owner runs; the feed only reports the obligation.
 */
export interface ReviewDueEntry {
  readonly session: string
  readonly change: string
  readonly definition: string
  readonly unit: 'spec' | 'tasks' | 'integration'
  /** Stable unit identity (`task:<id>` or `section:<key>`); labels are display only. */
  readonly unitKey?: string
  /** Bounded unit detail: a section title, a task number, or a phase. */
  readonly label?: string
  /** The installed definition's display name, when the workspace has it. */
  readonly title?: string
  /** The exact explicit start, e.g. `workflows(action: "start", ...)`. */
  readonly command: string
  /** Every session that observed this obligation; `session` stays the first. */
  readonly sessions?: readonly string[]
  /** The checked task ids this obligation covers; the identity for a task unit. */
  readonly covered?: readonly string[]
  /** The reviewed-inputs digest the obligation is due at; the identity for whole scope. */
  readonly digest?: string
  /**
   * ISO time this due observation was made. A retained settlement older than
   * this observation is history: the current worktree may have invalidated it.
   */
  readonly since?: string
}

/**
 * The review-liveness route's arrays: open reviews, retained settlements, and
 * the due units no run has picked up.
 */
export interface ReviewFeed {
  readonly live: readonly ReviewLiveEntry[]
  readonly settled: readonly ReviewSettledEntry[]
  /** Absent when the host has no due unit to report. */
  readonly due?: readonly ReviewDueEntry[]
}

/**
 * The explicit start one due unit names, in the close gate's `reviewUnitText`
 * action format so the panel and the refusal steer agree. `selector` is a
 * section or task selector; a whole-scope unit carries none.
 */
export function reviewStartCommand(change: string, definition: string, selector?: string): string {
  const target = `definitionId: "${definition}", change: "${change}"`
  return `workflows(action: "start", ${target}${selector === undefined ? '' : `, ${selector}`})`
}

/** One due unit's stable identity; labels only separate untagged units. */
export function dueReviewKey(
  entry: Pick<ReviewDueEntry, 'change' | 'definition' | 'unit' | 'unitKey' | 'label'>,
): string {
  return [entry.change, entry.definition, entry.unit, entry.unitKey ?? entry.label ?? ''].join(
    '\u0000',
  )
}

/** The obligation identity behind one due row: what the row is due *for*. */
function obligationIdentity(entry: Pick<ReviewDueEntry, 'covered' | 'digest'>): string {
  return `${[...(entry.covered ?? [])].sort().join(',')}\u0000${entry.digest ?? ''}`
}

/** Replace one unit's due row: the last evaluation wins, the obligation stamp stays. */
export function retainDueReview(
  previous: readonly ReviewDueEntry[],
  entry: ReviewDueEntry,
): ReviewDueEntry[] {
  const key = dueReviewKey(entry)
  const prior = previous.find((row) => dueReviewKey(row) === key)
  if (prior === undefined) {
    return [{ ...entry, sessions: entry.sessions ?? [entry.session] }, ...previous]
  }
  // A continuously due unit keeps its first observation and every session that
  // observed it, so a dismissal and a second session's row survive an unchanged
  // close; a changed obligation identity is observed anew.
  const same = obligationIdentity(prior) === obligationIdentity(entry)
  const kept: ReviewDueEntry = {
    ...entry,
    ...(same && prior.since !== undefined ? { since: prior.since } : {}),
    // A replacement is the observing session's alone: earlier observers never
    // saw it, and the list route is session-attributed.
    sessions: same
      ? [
          ...new Set([
            ...(prior.sessions ?? [prior.session]),
            ...(entry.sessions ?? [entry.session]),
          ]),
        ]
      : [...new Set(entry.sessions ?? [entry.session])],
  }
  return [kept, ...previous.filter((row) => dueReviewKey(row) !== key)]
}

/**
 * Replace one change's rows of one definition and unit kind with a completed
 * evaluation's rows: a unit the evaluation no longer reports is dropped, and a
 * row it still reports keeps its observation and sessions.
 */
export function reconcileDueReviews(
  previous: readonly ReviewDueEntry[],
  change: string,
  definition: string,
  unit: ReviewDueEntry['unit'],
  rows: readonly ReviewDueEntry[],
  now = '',
): ReviewDueEntry[] {
  const inScope = (row: ReviewDueEntry): boolean =>
    row.change === change && row.definition === definition && row.unit === unit
  const stale = new Set(previous.filter(inScope).map((row) => dueReviewKey(row)))
  let next = previous
  for (const row of rows) {
    // A re-created obligation is observed now; a continuing one keeps its first
    // observation (and the owner's dismissal) through `retainDueReview`.
    const observed = row.since === undefined && now !== '' ? { ...row, since: now } : row
    next = retainDueReview(next, observed)
    stale.delete(dueReviewKey(observed))
  }
  return next.filter((row) => !(inScope(row) && stale.has(dueReviewKey(row))))
}

/** Drop one change's due rows of one unit kind before that kind is re-evaluated. */
export function forgetDueReviews(
  previous: readonly ReviewDueEntry[],
  change: string,
  unit: ReviewDueEntry['unit'],
): ReviewDueEntry[] {
  return previous.filter((entry) => entry.change !== change || entry.unit !== unit)
}

/**
 * Whether one live review covers one due row: the same unit, and for a task unit
 * every due checked task inside its coverage. A live review of the earlier tasks
 * never hides a section that grew.
 */
export function liveReviewCovers(entry: ReviewLiveEntry, row: ReviewDueEntry): boolean {
  if (entry.change !== row.change) return false
  // A due row names the definition its start command runs, which is the record
  // store for a gated producer (change-intake writes spec-review): either matches.
  if (entry.definition !== row.definition && entry.store !== row.definition) return false
  if (entry.unit !== row.unit) return false
  // A whole-scope row is covered only by a review of the same reviewed inputs;
  // a missing digest is not identity. A scoped worktree review carries its
  // binding in `scopeDigest`, the identity its gate compares.
  if (row.unit !== 'tasks') {
    return (
      row.digest !== undefined && (entry.digest === row.digest || entry.scopeDigest === row.digest)
    )
  }
  // A section row is covered only at its current checked set: a run of A and B
  // no longer covers the section after B is unchecked. An individual task row
  // stays covered by any live coverage that contains it.
  const covered = row.covered ?? []
  if (covered.length === 0 || entry.covered === undefined) return false
  const live = new Set(entry.covered)
  const due = new Set(covered)
  if (row.unitKey?.startsWith('section:') === true) {
    // Distinct ids on both sides: repeated task text cannot inflate the count.
    return live.size === due.size && [...due].every((id) => live.has(id))
  }
  return [...due].every((id) => live.has(id))
}

/**
 * Whether one settlement covers one due row at its obligation identity: the same
 * checked-task set for a task unit (a grown or shrunk section is a new obligation)
 * and the same reviewed-inputs digest for a whole-scope unit. A verdict-less or
 * non-terminal ERROR record never covers, and time never decides.
 */
export function settledReviewCovers(entry: ReviewSettledEntry, row: ReviewDueEntry): boolean {
  if (entry.change !== row.change) return false
  // A due row names the definition its start command runs, which is the record
  // store for a gated producer (change-intake writes spec-review): either matches.
  if (entry.definition !== row.definition && entry.store !== row.definition) return false
  if (entry.unit !== row.unit) return false
  // A transport failure that delivered no verdict is not a settlement.
  if (entry.verdict === 'ERROR' && entry.failureClass !== 'invalid-output') return false
  if (row.unit !== 'tasks') {
    return (
      row.digest !== undefined && (entry.digest === row.digest || entry.scopeDigest === row.digest)
    )
  }
  if (row.digest !== undefined) {
    return entry.digest === row.digest || entry.scopeDigest === row.digest
  }
  if (entry.covered !== undefined && row.covered !== undefined) {
    const covered = new Set(entry.covered)
    const due = new Set(row.covered)
    return covered.size === due.size && [...due].every((id) => covered.has(id))
  }
  return false
}

/**
 * The due rows no live or waiting review and no settlement already covers: a
 * unit that was started explicitly leaves the due list as its live row arrives,
 * and a settled verdict never lingers as `due, not started`.
 */
export function uncoveredDueReviews(
  due: readonly ReviewDueEntry[],
  live: readonly ReviewLiveEntry[],
  settled: readonly ReviewSettledEntry[],
): ReviewDueEntry[] {
  return due.filter(
    (row) =>
      !live.some((entry) => liveReviewCovers(entry, row)) &&
      !settled.some((entry) => settledReviewCovers(entry, row)),
  )
}

/** The settlement facts the scheduler hands the host for the retained panel. */
export interface ReviewSettlementFacts {
  readonly run: WorkflowRun
  readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR'
  readonly findings: number
  readonly classes: readonly ReviewFindingClassCount[]
  readonly attempt: number
  /** The executing review step, when the scheduler observed it. */
  readonly stepId?: string
  /** The reviewed-inputs digest the settled attempt bound, when known. */
  readonly digest?: string
  /** The scoped worktree digest the attempt bound, when its record carries one. */
  readonly scopeDigest?: string
  /** The engine's failure class on an ERROR settlement. */
  readonly failureClass?: string
  /** Epoch milliseconds when the settlement was observed. */
  readonly settledAt: number
}

/** One pending review the host's #7 liveness projection still reports. */
export interface ReviewLiveCandidate {
  readonly run: WorkflowRun
  readonly liveness: ReviewLiveness
  /** This advance's admission is in flight, before the scheduler holds it. */
  readonly starting: boolean
}

/** The host-owned facts `live()` shapes; liveness itself is never re-derived here. */
export interface ReviewLiveSource {
  /** The pending review runs the host already tracks in memory. */
  candidatesFor(workspace: string): readonly ReviewLiveCandidate[]
  /** The installed definitions of one workspace, for the review step's scope. */
  definitionsFor(workspace: string): readonly Definition[]
  /** The current attempt's bounded assignment preview for a running review. */
  previewFor?(runId: string): string | undefined
  /** The reviewed-inputs digest the current attempt bound, for coverage identity. */
  digestFor?(runId: string): string | undefined
  /** The scoped worktree digest the current attempt bound, for whole-scope identity. */
  scopeDigestFor?(runId: string): string | undefined
}

/** The host service a feature plugin reads as `workflowsReviewStatus`. */
export interface WorkflowsReviewStatusService {
  summaries(
    workspace: string,
    changes: readonly string[],
  ): Promise<Record<string, ChangeReviewSummary>>
  /** Live entries for one workspace; an orphaned run is not returned. */
  live(workspace: string): Promise<readonly ReviewLiveEntry[]>
}

/** Most missing checked tasks one summary names; the card's tooltip stays bounded. */
const MAX_MISSING = 20

/** Longest raw checked line a task summary repeats. */
const MAX_UNPARSED = 40

/** Longest unit label kept; the card's one review line stays one line. */
const MAX_LABEL = 80

/** Most finding classes the retained settled entry names. */
const MAX_CLASSES = 3

/** The documented bound on retained settlements in the review feed. */
export const MAX_RETAINED_REVIEWS = 200

/** Most discarded run ids remembered so a cached scan cannot resurrect one. */
const MAX_DISCARDED_REVIEWS = 500

/** Longest disk-derived identity a review feed row may carry. */
const MAX_IDENTITY = 255

/**
 * A disk-derived `runId`, `session`, or `definition` is one bounded token with no
 * path or control character: a malformed record must never carry the workspace
 * path into the feed.
 */
export function validReviewIdentity(value: string): boolean {
  if (value.length === 0 || value.length > MAX_IDENTITY) return false
  if (value.includes('/') || value.includes('\\')) return false
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) return false
  }
  return true
}

/** Bounds on the durable record scan behind the retained feed. */
const MAX_RECORD_FILES = 1_000
/** Files stat-ed before the read budget selects the newest 1,000 by modification time. */
const MAX_RECORD_SCANNED = 10_000
const MAX_RECORD_DEPTH = 6

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** A producer timestamp is canonical only when Date.parse round-trips to the same text. */
function canonicalTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? value : undefined
}

type SpecState = NonNullable<ChangeReviewSummary['spec']>

/**
 * The local whole-spec record when it is a readable whole-scope spec record.
 * The record's digest is the artifact digest a current PASS must still match.
 */
async function readSpecState(
  workspace: string,
  change: string,
  currentDigest: string | undefined,
): Promise<SpecState | null> {
  // The gate's own reader: a linked record is not evidence, and a published
  // record stays readable at the publisher's own bound.
  const record = await readWorkspaceFile(
    workspace,
    `.dsh/workflows/records/spec-review/${change}/spec.json`,
    MAX_REVIEW_RECORD_BYTES,
  )
  if (record === undefined) {
    // A fresh clone has no local record; absence is not a failed review.
    return null
  }
  let raw: unknown
  try {
    raw = JSON.parse(record.text)
  } catch {
    return null
  }
  if (!isRecord(raw) || localRecordError(raw) !== undefined) return null
  if (raw.rule !== 'spec-review' || raw.change !== change || raw.phase !== 'spec') return null
  if (raw.scope !== 'whole') return null
  const target = isRecord(raw.target) ? raw.target : {}
  const model = nonEmpty(target.model)
  return {
    verdict: raw.verdict as SpecState['verdict'],
    current: currentDigest !== undefined && raw.digest === currentDigest,
    at: String(raw.time),
    findings: Array.isArray(raw.findings) ? raw.findings.length : 0,
    reviewer: nonEmpty(raw.reviewer) ?? nonEmpty(target.provider) ?? 'reviewer',
    ...(model === undefined ? {} : { model }),
  }
}

/** Checked-task coverage by the archive gate's portable approval match. */
function taskCoverage(
  workspace: string,
  change: string,
  markdown: string,
  binding: ReviewApprovalBinding | undefined,
): NonNullable<ChangeReviewSummary['tasks']> {
  const rule = binding?.taskRule ?? 'task-review'
  const tasks: TaskLine[] = checkedTaskLines(markdown)
  const missing: string[] = []
  let checked = 0
  let passed = 0
  let at: string | undefined
  for (const task of tasks) {
    checked += 1
    const match =
      binding?.invalid === undefined
        ? portableTaskReview(workspace, change, task, rule, binding)
        : { mismatch: [binding.invalid] }
    if (match.mismatch.length === 0) {
      passed += 1
      if (
        match.time !== undefined &&
        (at === undefined || Date.parse(match.time) > Date.parse(at))
      ) {
        at = match.time
      }
    } else if (missing.length < MAX_MISSING) {
      missing.push(task.number)
    }
  }
  // A checked line the task parser cannot read is an unapproved checked task,
  // exactly as the completion coverage treats it: it counts and is named raw.
  for (const line of markdown.split('\n')) {
    if (!/^\s*[-*+]\s*\[[xX]\]/u.test(line)) continue
    if (/^\s*-\s*\[[xX]\]\s+\d+(?:\.\d+)*\s+\S/u.test(line)) continue
    checked += 1
    if (missing.length < MAX_MISSING) missing.push(line.trim().slice(0, MAX_UNPARSED))
  }
  return { checked, passed, missing, ...(at === undefined ? {} : { at }) }
}

/** One change's static review state; an unknown or unreadable change is undefined. */
export async function reviewSummary(
  workspace: string,
  change: string,
  /** Test seam for the artifact digest read; production uses `currentSpecDigest`. */
  digestOf: (workspace: string, change: string) => Promise<string | undefined> = currentSpecDigest,
): Promise<ChangeReviewSummary | undefined> {
  if (!CHANGE_NAME.test(change)) return undefined
  // A change directory that resolves outside the workspace is never a row: a
  // junction there would otherwise expose another tree's tasks to the card.
  const root = await realpath(workspace).catch(() => undefined)
  const changeDirectory = await realpath(join(workspace, 'openspec', 'changes', change)).catch(
    () => undefined,
  )
  if (root === undefined || changeDirectory === undefined || !isInside(root, changeDirectory)) {
    return undefined
  }
  const info = await stat(changeDirectory).catch(() => undefined)
  // A missing change directory is an unknown row, not an unreviewed one.
  if (info?.isDirectory() !== true) return undefined
  const binding = reviewerBinding(workspace)
  // A failed digest read does not hide the change: it only makes `current` false.
  const currentDigest = await digestOf(workspace, change).catch(() => undefined)
  const spec = await readSpecState(workspace, change, currentDigest)
  let tasks: ChangeReviewSummary['tasks'] = null
  try {
    const markdown = await readFile(
      join(workspace, 'openspec', 'changes', change, 'tasks.md'),
      'utf8',
    )
    tasks = taskCoverage(workspace, change, markdown, binding)
  } catch {
    // An unreadable tasks file omits the task unit instead of claiming coverage.
    tasks = null
  }
  return { spec, tasks }
}

/** Per-change summaries; an unknown or unreadable row is omitted, never thrown. */
export async function summaries(
  workspace: string,
  changes: readonly string[],
): Promise<Record<string, ChangeReviewSummary>> {
  const result: Record<string, ChangeReviewSummary> = {}
  for (const change of changes) {
    try {
      const summary = await reviewSummary(workspace, change)
      if (summary !== undefined) result[change] = summary
    } catch {
      // One unreadable change never fails the list request.
    }
  }
  return result
}

/** The unit one review step produces; a custom whole-scope phase reads as spec. */
function unitOf(step: Step): ReviewLiveEntry['unit'] {
  if (step.review?.scope === 'task') return 'tasks'
  return step.review?.phase === 'integration' ? 'integration' : 'spec'
}

/**
 * The bounded label the live route may return. User text never carries a machine
 * path off the host: the requesting workspace is the path the route knows, and a
 * drive or UNC path is hidden wherever it appears.
 */
export function redactReviewLabel(text: string, workspace: string): string | undefined {
  // Windows paths match case-insensitively with either slash at each separator.
  const pattern = workspace === '' ? undefined : workspacePattern(workspace)
  let safe = text
  if (pattern !== undefined) safe = safe.replace(pattern, '[path]')
  safe = safe
    .replace(/\b[A-Za-z]:[\\/][^\s"'<>|]*/gu, '[path]')
    .replace(/\\\\[^\s"'<>|]+/gu, '[path]')
  // The cap applies after redaction: a quoted credential cut mid-value would no
  // longer match the sanitizer and would leak its prefix.
  const bounded = sanitizeReviewText(safe.trim(), MAX_LABEL)
  return bounded === '' ? undefined : bounded
}

/**
 * Workspace-aware, credential-aware redaction with a separate length cap: the
 * exact workspace is replaced first (so a path adjacent to punctuation still
 * matches), then the shared sanitizer redacts credentials and drive/UNC paths
 * before the length bound is applied.
 */
export function sanitizeReviewTextForWorkspace(
  text: string,
  workspace: string,
  maximum = 2_000,
): string {
  // Windows paths match case-insensitively with either slash at each separator.
  const pattern = workspace === '' ? undefined : workspacePattern(workspace)
  let safe = text
  if (pattern !== undefined) safe = safe.replace(pattern, '[path]')
  return sanitizeReviewText(safe, maximum)
}

/** The stable unit key a run's context names: a section hash or one task id. */
function unitKeyOf(context: Readonly<Record<string, unknown>>): string | undefined {
  const section = context.section
  if (typeof section === 'string' && section !== '') {
    // The public row carries only the synthetic record id, never headline text
    // that a display sanitizer has not seen.
    return `section:${sectionRecordId(section)}`
  }
  const taskId = context.taskId
  if (typeof taskId === 'string' && taskId !== '') return `task:${taskId}`
  return undefined
}

/** The checked task ids one run's context records as its coverage. */
function coveredIdsOf(context: Readonly<Record<string, unknown>>): string[] {
  const ids = Array.isArray(context.taskIds)
    ? context.taskIds.filter((entry): entry is string => typeof entry === 'string')
    : []
  // A section run names the section by its record id in taskId; only an
  // individual task run's taskId is covered work.
  if (Array.isArray(context.taskIds)) return ids
  if (typeof context.taskId === 'string' && !ids.includes(context.taskId)) ids.push(context.taskId)
  return ids
}

/** The bounded unit label: a section title, or a task number and text for one task. */
function labelOf(
  workspace: string,
  change: string,
  context: Readonly<Record<string, unknown>>,
): string | undefined {
  const title = context.sectionTitle
  if (typeof title === 'string' && title.trim() !== '') return redactReviewLabel(title, workspace)
  // An individual task run records only its id; resolve the task so the card
  // can name it instead of showing a bare task unit.
  const taskId = context.taskId
  if (typeof taskId !== 'string') return undefined
  const task = taskOf(workspace, change, taskId)
  return task === undefined
    ? undefined
    : redactReviewLabel(`${task.number} ${task.text}`, workspace)
}

/**
 * One entry per live or waiting review in the workspace. The #7 projection
 * decides the state and the host's admission set decides `starting`; an
 * orphaned run with no executor is never reported.
 */
export function live(workspace: string, source: ReviewLiveSource): ReviewLiveEntry[] {
  const definitions = source.definitionsFor(workspace)
  const running: ReviewLiveEntry[] = []
  const waiting: ReviewLiveEntry[] = []
  for (const { run, liveness, starting } of source.candidatesFor(workspace)) {
    if (liveness.state === 'orphaned') continue
    const change = typeof run.context.name === 'string' ? run.context.name : ''
    if (!CHANGE_NAME.test(change)) continue
    const definition = definitions.find((entry) => entry.id === run.definition.id)
    const reviewSteps = definition?.steps.filter((entry) => entry.executor === 'review') ?? []
    // The running phase owns the live row: the first review step may be closed.
    const step =
      reviewSteps.find((entry) => {
        const row = run.steps.find((candidate) => candidate.id === entry.id)
        return row !== undefined && (row.state === 'open' || row.state === 'blocked')
      }) ?? reviewSteps[0]
    const stored = step === undefined ? undefined : run.steps.find((entry) => entry.id === step.id)
    if (definition === undefined || step === undefined || stored === undefined) continue
    const label = labelOf(workspace, change, run.context)
    const unitKey = unitKeyOf(run.context)
    const covered = coveredIdsOf(run.context)
    const preview = source.previewFor?.(run.id)
    const entry: ReviewLiveEntry = {
      session: run.session,
      runId: run.id,
      change,
      definition: run.definition.id,
      store: reviewStoreOf(definition, step),
      unit: unitOf(step),
      ...(unitKey === undefined ? {} : { unitKey }),
      ...(label === undefined ? {} : { label }),
      title: definition.name,
      ...(covered.length === 0 ? {} : { covered }),
      ...(() => {
        const digest = source.digestFor?.(run.id)
        return digest === undefined ? {} : { digest }
      })(),
      ...(() => {
        const scopeDigest = source.scopeDigestFor?.(run.id)
        return scopeDigest === undefined ? {} : { scopeDigest }
      })(),
      ...(preview === undefined ? {} : { prompt: sanitizeReviewText(preview) }),
      state: starting ? 'starting' : liveness.state,
      attempt: stored.attempts ?? liveness.attempt ?? 1,
      since: new Date(run.createdAt).toISOString(),
    }
    // A unit can be both running and waited on; the first entry a client picks
    // for that unit must be the running one, never its waiter.
    if (liveness.state === 'waiting') waiting.push(entry)
    else running.push(entry)
  }
  return [...running, ...waiting]
}

/**
 * One settled review for the retained header panel. A run without its definition
 * or review step builds no entry, and a settlement never retains the live prompt
 * preview: that window closes with the review.
 */
export function settled(
  workspace: string,
  facts: ReviewSettlementFacts,
  definitions: readonly Definition[],
): ReviewSettledEntry | undefined {
  const run = facts.run
  const change = typeof run.context.name === 'string' ? run.context.name : ''
  if (!CHANGE_NAME.test(change)) return undefined
  const definition = definitions.find((entry) => entry.id === run.definition.id)
  const reviewSteps = definition?.steps.filter((entry) => entry.executor === 'review') ?? []
  // The scheduler names the executing step; two review phases of one run must
  // not collapse onto the first one.
  const step =
    (facts.stepId === undefined
      ? undefined
      : reviewSteps.find((entry) => entry.id === facts.stepId)) ?? reviewSteps[0]
  if (definition === undefined || step === undefined) return undefined
  const label = labelOf(workspace, change, run.context)
  const unitKey = unitKeyOf(run.context)
  const covered = coveredIdsOf(run.context)
  return {
    session: run.session,
    runId: run.id,
    change,
    definition: run.definition.id,
    store: reviewStoreOf(definition, step),
    unit: unitOf(step),
    ...(unitKey === undefined ? {} : { unitKey }),
    ...(label === undefined ? {} : { label }),
    title: definition.name,
    ...(covered.length === 0 ? {} : { covered }),
    ...(facts.digest === undefined ? {} : { digest: facts.digest }),
    ...(facts.scopeDigest === undefined ? {} : { scopeDigest: facts.scopeDigest }),
    ...(facts.failureClass === undefined ? {} : { failureClass: facts.failureClass }),
    state: 'settled',
    attempt: Math.max(1, facts.attempt),
    since: new Date(run.createdAt).toISOString(),
    verdict: facts.verdict,
    findings: Math.max(0, facts.findings),
    classes: facts.classes.slice(0, MAX_CLASSES),
    settledAt: new Date(facts.settledAt).toISOString(),
  }
}

/**
 * The record files the scan reads: the 1,000 most recently modified of up to
 * 10,000 candidates, so a workspace whose newest settlement sits beyond the
 * first 1,000 traversal entries still reports it.
 */
async function recordFiles(root: string): Promise<string[]> {
  const candidates: Array<{ readonly path: string; readonly at: number }> = []
  const walk = async (directory: string, depth: number): Promise<void> => {
    if (depth > MAX_RECORD_DEPTH || candidates.length >= MAX_RECORD_SCANNED) return
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (candidates.length >= MAX_RECORD_SCANNED) return
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        await walk(path, depth + 1)
        continue
      }
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const info = await stat(path).catch(() => undefined)
      if (info === undefined) continue
      candidates.push({ path, at: info.mtimeMs })
    }
  }
  await walk(root, 0)
  return candidates
    .sort((left, right) => right.at - left.at)
    .slice(0, MAX_RECORD_FILES)
    .map((candidate) => candidate.path)
}

function recordDefinition(
  definitions: readonly Definition[],
  record: Readonly<Record<string, unknown>>,
): Definition | undefined {
  const names = [nonEmpty(record.definition), nonEmpty(record.rule)].filter(
    (value): value is string => value !== undefined,
  )
  return definitions.find(
    (entry) =>
      names.includes(entry.id) ||
      (entry.settings.gateIdentity !== undefined && names.includes(entry.settings.gateIdentity)),
  )
}

/** Merge the in-memory tail with the durable records: one row per run and unit, newest settlement first. */
export function mergeSettledReviews(
  memory: readonly ReviewSettledEntry[],
  durable: readonly ReviewSettledEntry[],
  cap = MAX_RETAINED_REVIEWS,
): ReviewSettledEntry[] {
  const byUnit = new Map<string, ReviewSettledEntry>()
  const keyOf = (entry: ReviewSettledEntry): string => `${entry.runId}\u0000${entry.unit}`
  for (const entry of [...memory, ...durable]) {
    const prior = byUnit.get(keyOf(entry))
    if (prior === undefined) {
      byUnit.set(keyOf(entry), entry)
      continue
    }
    // The in-memory row wins, but identity fields the durable record knows and
    // the memory copy omitted are preserved: coverage must not lose the digest.
    byUnit.set(keyOf(entry), {
      ...prior,
      ...(prior.digest === undefined && entry.digest !== undefined ? { digest: entry.digest } : {}),
      ...(prior.scopeDigest === undefined && entry.scopeDigest !== undefined
        ? { scopeDigest: entry.scopeDigest }
        : {}),
      ...(prior.failureClass === undefined && entry.failureClass !== undefined
        ? { failureClass: entry.failureClass }
        : {}),
    })
  }
  return [...byUnit.values()]
    .sort((left, right) => Date.parse(right.settledAt) - Date.parse(left.settledAt))
    .slice(0, cap)
}

/**
 * Retain one settlement in the bounded tail: one row per run id, selected by
 * settlement time, so a review that started early and settled last stays.
 */
export function retainSettledReview(
  previous: readonly ReviewSettledEntry[],
  entry: ReviewSettledEntry,
  cap = MAX_RETAINED_REVIEWS,
): ReviewSettledEntry[] {
  return [
    entry,
    ...previous.filter((row) => !(row.runId === entry.runId && row.unit === entry.unit)),
  ]
    .sort((left, right) => Date.parse(right.settledAt) - Date.parse(left.settledAt))
    .slice(0, cap)
}

/**
 * The host's discard of one run: a fenced or discarded review keeps no stale
 * PASS, while an already published terminal ERROR stays observable.
 */
export function discardSettledReview(
  previous: readonly ReviewSettledEntry[],
  runId: string,
): ReviewSettledEntry[] {
  return previous.filter((row) => row.runId !== runId || row.verdict === 'ERROR')
}

/** The disk read a settled-review cache wraps; it may throw and cache nothing. */
export interface SettledReviewCacheOptions {
  readonly read: (
    workspace: string,
    definitions: readonly Definition[],
  ) => Promise<readonly ReviewSettledEntry[]>
  readonly ttlMs?: number
  readonly now?: () => number
}

/** A briefly cached durable tail that can hide a run as soon as it is discarded. */
export interface SettledReviewCache {
  entriesFor(
    workspace: string,
    definitions: readonly Definition[],
  ): Promise<readonly ReviewSettledEntry[]>
  discard(runId: string): void
}

/**
 * Cache the disk-backed tail for a few seconds, but never serve a run a fence or
 * discard removed: the suppression set is applied to cached rows, a warm cache,
 * and a scan already in flight when the discard lands.
 */
export function createSettledReviewCache(options: SettledReviewCacheOptions): SettledReviewCache {
  const ttlMs = options.ttlMs ?? 5_000
  const now = options.now ?? Date.now
  const cache = new Map<
    string,
    { readonly at: number; readonly entries: readonly ReviewSettledEntry[] }
  >()
  const discarded = new Set<string>()
  const hide = (entries: readonly ReviewSettledEntry[]): readonly ReviewSettledEntry[] =>
    // A published terminal ERROR stays observable even when its run is discarded;
    // only a fenced PASS is suppressed from the feed.
    entries.filter((entry) => !discarded.has(entry.runId) || entry.verdict === 'ERROR')
  return {
    async entriesFor(workspace, definitions) {
      const cached = cache.get(workspace)
      const at = now()
      if (cached !== undefined && at - cached.at < ttlMs) return hide(cached.entries)
      const entries = hide(await options.read(workspace, definitions))
      cache.set(workspace, { at, entries })
      return entries
    },
    discard(runId) {
      discarded.add(runId)
      if (discarded.size > MAX_DISCARDED_REVIEWS) {
        const oldest = discarded.values().next().value
        if (oldest !== undefined) discarded.delete(oldest)
      }
      for (const [workspace, cached] of cache) {
        const entries = cached.entries.filter(
          (entry) => entry.runId !== runId || entry.verdict === 'ERROR',
        )
        if (entries.length !== cached.entries.length)
          cache.set(workspace, { at: cached.at, entries })
      }
    },
  }
}

/**
 * The durable settled tail: terminal review records under
 * `.dsh/workflows/records/**`, selected by settlement time, deduplicated by run
 * id plus unit and bounded to MAX_RETAINED_REVIEWS. The read is tolerant and stays inside
 * the workspace; a malformed, linked, or above-the-publisher-bound record is
 * skipped, and a disk-derived identity that looks like a path is never returned.
 */
export async function settledFromRecords(
  workspace: string,
  definitions: readonly Definition[],
): Promise<ReviewSettledEntry[]> {
  const files = await recordFiles(join(workspace, '.dsh', 'workflows', 'records'))
  // The record's `time` is the attempt start, but the panel's order is the run
  // start and a record written before `settledAt` existed ranks by the run's
  // latest step event. Both come from the durable, contained run metadata.
  interface RunMeta {
    readonly createdAt?: string
    readonly stepAt?: ReadonlyMap<string, string>
    readonly definitionId?: string
    /** A completed-soft run: its late PASS never becomes history. */
    readonly fenced?: boolean
  }
  const runs = new Map<string, RunMeta | undefined>()
  const loadRun = async (runId: string): Promise<RunMeta | undefined> => {
    if (runs.has(runId)) return runs.get(runId)
    let meta: RunMeta | undefined
    try {
      const read = await readWorkspaceFile(
        workspace,
        `.dsh/workflows/runs/${runId}.json`,
        MAX_REVIEW_RECORD_BYTES,
      )
      if (read !== undefined) {
        const parsed: unknown = JSON.parse(read.text)
        const createdAt =
          isRecord(parsed) &&
          typeof parsed.createdAt === 'number' &&
          Number.isFinite(parsed.createdAt)
            ? new Date(parsed.createdAt).toISOString()
            : undefined
        let latestStepAt: string | undefined
        const stepAt = new Map<string, string>()
        const steps = isRecord(parsed) && Array.isArray(parsed.steps) ? parsed.steps : []
        for (const step of steps) {
          if (!isRecord(step)) continue
          // settleStep stores epoch milliseconds; accept an ISO string too.
          const rawAt = step.at
          const at = canonicalTimestamp(
            typeof rawAt === 'number' && Number.isFinite(rawAt)
              ? new Date(rawAt).toISOString()
              : rawAt,
          )
          if (at === undefined) continue
          const stepId = nonEmpty(step.id)
          if (stepId !== undefined) stepAt.set(stepId, at)
          if (latestStepAt === undefined || at > latestStepAt) latestStepAt = at
        }
        const definitionId =
          isRecord(parsed) && isRecord(parsed.definition)
            ? nonEmpty(parsed.definition.id)
            : undefined
        const fenced =
          isRecord(parsed) && parsed.status === 'completed' && parsed.reason === 'completed-soft'
        if (createdAt !== undefined || latestStepAt !== undefined || fenced) {
          meta = {
            ...(createdAt === undefined ? {} : { createdAt }),
            ...(latestStepAt === undefined ? {} : { latestStepAt }),
            ...(stepAt.size === 0 ? {} : { stepAt }),
            ...(definitionId === undefined ? {} : { definitionId }),
            ...(fenced ? { fenced: true } : {}),
          }
        }
      }
    } catch {
      // A missing or refused run file keeps the record's own timestamp.
    }
    runs.set(runId, meta)
    return meta
  }
  const entries: ReviewSettledEntry[] = []
  for (const file of files) {
    // One malformed record never fails the scan or hides the valid history.
    try {
      const read = await readWorkspaceFile(
        workspace,
        relative(workspace, file).replaceAll('\\', '/'),
        MAX_REVIEW_RECORD_BYTES,
      )
      if (read === undefined) continue
      const raw: unknown = JSON.parse(read.text)
      if (!isRecord(raw)) continue
      const verdict = raw.verdict
      if (verdict !== 'PASS' && verdict !== 'FINDINGS' && verdict !== 'ERROR') continue
      const change = nonEmpty(raw.change)
      // A supplied settledAt must itself be canonical; the attempt start is only
      // a fallback when the field is absent.
      if (raw.settledAt !== undefined && canonicalTimestamp(raw.settledAt) === undefined) {
        continue
      }
      const settledAt = canonicalTimestamp(raw.settledAt) ?? canonicalTimestamp(raw.time)
      // Only the producer's canonical ISO timestamp is an identity: Date.parse
      // also accepts dates with arbitrary parenthesized text, which could carry
      // a workspace path into the response.
      if (change === undefined || !CHANGE_NAME.test(change) || settledAt === undefined) {
        continue
      }
      // A supplied definition must be a producer id; the legacy rule fallback
      // applies only when the field is absent.
      if (
        raw.definition !== undefined &&
        (typeof raw.definition !== 'string' || raw.definition.trim() === '')
      ) {
        continue
      }
      const key = nonEmpty(raw.definition) ?? nonEmpty(raw.rule) ?? 'review'
      if (!DEFINITION_ID.test(key)) continue
      if (
        raw.session !== undefined &&
        (typeof raw.session !== 'string' || raw.session.trim() === '')
      ) {
        continue
      }
      const session = nonEmpty(raw.session) ?? ''
      if (session !== '' && !SESSION_ID.test(session)) continue
      const scope = raw.scope === 'task' ? 'task' : 'whole'
      // A supplied task id is an identity: only the producer's 16-hex hash is
      // valid, and a supplied malformed value is never omitted like an absent one.
      const suppliedTaskId = raw.taskId
      if (
        suppliedTaskId !== undefined &&
        (typeof suppliedTaskId !== 'string' || !/^[0-9a-f]{16}$/u.test(suppliedTaskId))
      ) {
        continue
      }
      const taskId =
        typeof suppliedTaskId === 'string' && /^[0-9a-f]{16}$/u.test(suppliedTaskId)
          ? suppliedTaskId
          : undefined
      const section = nonEmpty(raw.section)
      const phase = nonEmpty(raw.phase)
      if (raw.runId !== undefined && typeof raw.runId !== 'string') continue
      // An explicitly supplied blank id is invalid, not an omitted field: the
      // synthetic fallback applies only when the record has no runId.
      if (raw.runId !== undefined && nonEmpty(raw.runId) === undefined) continue
      const suppliedRunId = nonEmpty(raw.runId)
      // A supplied run id must be the producer's own format; the synthetic
      // fallback exists only when the record omits the field.
      if (suppliedRunId !== undefined && !RUN_ID.test(suppliedRunId)) continue
      const meta = suppliedRunId === undefined ? undefined : await loadRun(suppliedRunId)
      // A completed-soft run's late PASS never becomes history, even after
      // restart when the in-memory discard filter is gone.
      if (meta?.fenced === true && verdict === 'PASS') continue
      const runId =
        suppliedRunId ?? `record:${key}:${change}:${phase ?? ''}:${taskId ?? section ?? ''}`
      if (!validReviewIdentity(runId)) continue
      const definition = recordDefinition(definitions, raw)
      const unit = scope === 'task' ? 'tasks' : phase === 'integration' ? 'integration' : 'spec'
      // A legacy record ranks by its own review step's completion, not the run's
      // latest step: a later phase must not advance an earlier settlement. The
      // producing workflow may differ from the record's store (change-intake
      // writes the spec-review store), so prefer the run's own definition.
      const producer = definitions.find((entry) => entry.id === meta?.definitionId)
      const reviewStep =
        (producer ?? definition)?.steps
          .filter((entry) => entry.executor === 'review')
          .find((entry) => unitOf(entry) === unit) ?? undefined
      const stepAt = reviewStep === undefined ? undefined : meta?.stepAt?.get(reviewStep.id)
      const settledAtFinal = canonicalTimestamp(raw.settledAt) ?? stepAt ?? settledAt
      const label = nonEmpty(raw.sectionTitle) ?? taskId
      const unitKey =
        section !== undefined
          ? `section:${sectionRecordId(section)}`
          : taskId !== undefined
            ? `task:${taskId}`
            : undefined
      const findings = Array.isArray(raw.findings) ? raw.findings : []
      // A finding that is not an object would throw the class summary; the
      // whole record is malformed rather than a partial row.
      if (!findings.every(isRecord)) continue
      const attempt = typeof raw.attempts === 'number' && raw.attempts >= 1 ? raw.attempts : 1
      // Identity fields are disk-derived: only the published task-id and digest
      // shapes reach the feed, so a malformed record cannot leak other text.
      const coveredIds = coveredIdsOf(raw).filter((id) => /^[0-9a-f]{16}$/u.test(id))
      const digestText = nonEmpty(raw.digest)
      const digest =
        digestText !== undefined && /^[0-9a-f]{64}$/u.test(digestText) ? digestText : undefined
      const scopeText = nonEmpty(raw.scopeDigest)
      const scopeDigest =
        scopeText !== undefined && /^[0-9a-f]{64}$/u.test(scopeText) ? scopeText : undefined
      // Only published failure classes cross the wire: a malformed record must
      // not smuggle an arbitrary string (a path, for example) into the feed.
      const publishedFailureClasses = new Set([
        'child-limit',
        'config',
        'discarded-input',
        'invalid-output',
        'permission',
        'provider-not-started',
        'queue-full',
        'queue-internal-error',
        'queue-timeout',
        'reviewed-inputs-changed',
        'timeout',
        'unknown',
      ])
      const failureText = nonEmpty(raw.failureClass)
      const failureClass =
        failureText !== undefined && publishedFailureClasses.has(failureText)
          ? failureText
          : undefined
      entries.push({
        session,
        runId,
        change,
        definition: producer?.id ?? key,
        store: key,
        unit,
        ...(unitKey === undefined ? {} : { unitKey }),
        ...(label === undefined ? {} : { label }),
        ...(coveredIds.length === 0 ? {} : { covered: coveredIds }),
        ...(digest === undefined ? {} : { digest }),
        ...(scopeDigest === undefined ? {} : { scopeDigest }),
        ...(failureClass === undefined ? {} : { failureClass }),
        title: producer?.name ?? definition?.name ?? key,
        state: 'settled',
        attempt,
        since: meta?.createdAt ?? settledAtFinal,
        verdict,
        findings: findings.length,
        classes: concentratedFindingClasses(findings as readonly { class?: unknown }[]).classes,
        settledAt: settledAtFinal,
      })
    } catch {}
  }
  const seen = new Set<string>()
  return entries
    .sort((left, right) => Date.parse(right.settledAt) - Date.parse(left.settledAt))
    .filter((entry) => {
      const key = `${entry.runId}\u0000${entry.unit}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, MAX_RETAINED_REVIEWS)
}
