import type { Definition, Step } from './definitions.js'
import { reviewIdentityOf, reviewStoreOf } from './definitions.js'
import { MAX_REVIEW_RECORD_BYTES, readWorkspaceFile, workspaceFilePresence } from './evidence.js'
import { localRecordError } from './projection.js'
import { pendingStep } from './resume.js'
import { localReviewRecordPath, reviewPhase, reviewUnitKey } from './review.js'
import { setRunStatus, settleStep, type WorkflowRun } from './runs.js'

/**
 * The restart cleanup: a fresh review round supersedes the interrupted runs of
 * its own unit. Recovery already marked them interrupted; this write settles
 * them cancelled with a bounded reason and publishes no review record. The
 * module takes its store and lock through deps so the capture-then-lock ordering
 * is testable without the host.
 */ /** The bounded reason a fresh round records when it supersedes a restart. */
export const RESTART_SUPERSEDE_REASON = 'superseded by a fresh review round after a host restart'

/** A workflow whose only purpose is a review gate; a gated flow is preserved. */
function isReviewDefinition(definition: Definition): boolean {
  return definition.settings.gate === 'review'
}

function reviewStepOf(definition: Definition): Step | undefined {
  return definition.steps.find((step) => step.executor === 'review')
}

/**
 * The stable review key a start selection names. A section run's context
 * carries its section key; a per-task run carries its task id; a whole-scope
 * run only its phase. Every resume decision compares this one key.
 */
export function reviewKeyOfContext(
  step: Step,
  context: Readonly<Record<string, unknown>>,
): string | undefined {
  const spec = step.review
  const change = context.name
  if (spec === undefined || typeof change !== 'string' || change === '') return undefined
  if (spec.scope !== 'task') return reviewUnitKey({ change, scope: 'whole', phase: spec.phase })
  if (typeof context.section === 'string' && context.section !== '') {
    return reviewUnitKey({ change, scope: 'task', section: { key: context.section } })
  }
  if (typeof context.taskId === 'string' && context.taskId !== '') {
    return reviewUnitKey({ change, scope: 'task', task: { id: context.taskId } })
  }
  return undefined
}

/**
 * The key a stored run actually used: the captured top-level key when present,
 * else a recomputation allowed only while its recorded definition version is
 * the loaded one. A version change makes an uncaptured key unverifiable.
 */
function reviewKeyOfRun(run: WorkflowRun, step: Step, loadedVersion: number): string | undefined {
  if (run.reviewKey !== undefined) return run.reviewKey
  if (run.definition.version !== loadedVersion) return undefined
  return reviewKeyOfContext(step, run.context)
}

/**
 * The review rule and store a run recorded at start: the signed top-level
 * fields, or the earlier build's values inside the signed context. Undefined
 * means the identity is unverifiable and is never guessed.
 */
export function recordedReviewIdentity(run: WorkflowRun): {
  readonly rule?: string
  readonly store?: string
} {
  const rule =
    run.reviewRule ??
    (typeof run.context.reviewRule === 'string' ? run.context.reviewRule : undefined)
  const store =
    run.reviewStore ??
    (typeof run.context.reviewStore === 'string' ? run.context.reviewStore : undefined)
  return {
    ...(rule === undefined ? {} : { rule }),
    ...(store === undefined ? {} : { store }),
  }
}

/**
 * Whether the run's recorded rule/store accept the selected step. A run that
 * recorded only one of the two is checked on that one; an unrecorded identity
 * is unverifiable and is left to the captured-key and version guards.
 */
function reviewIdentityMatches(run: WorkflowRun, definition: Definition, step: Step): boolean {
  const recorded = recordedReviewIdentity(run)
  if (recorded.rule !== undefined && recorded.rule !== reviewIdentityOf(definition, step)) {
    return false
  }
  if (recorded.store !== undefined && recorded.store !== reviewStoreOf(definition, step)) {
    return false
  }
  return true
}

/**
 * The unit's authoritative record as a tri-state read. A missing file is
 * absent; an unreadable, oversized, or malformed file is unreadable, never
 * absent, so a temporarily locked verdict cannot make its publisher look
 * verdict-less. A valid record of another rule or unit is foreign. The store
 * defaults to the selected step's; a caller reconciling an attempt passes the
 * store the run recorded so a record published before a store move is seen.
 */
export type UnitReviewRecordState =
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'foreign'; readonly record: Record<string, unknown> }
  | { readonly kind: 'record'; readonly record: Record<string, unknown> }

export async function unitReviewRecordState(
  workspace: string,
  definition: Definition,
  step: Step,
  change: string,
  recordId?: string,
  store?: string,
): Promise<UnitReviewRecordState> {
  const spec = step.review
  if (spec === undefined) return { kind: 'absent' }
  let path: string
  try {
    path = localReviewRecordPath({
      definition: store ?? reviewStoreOf(definition, step),
      change,
      scope: spec.scope,
      ...(spec.phase === undefined ? {} : { phase: spec.phase }),
      ...(recordId === undefined ? {} : { taskId: recordId }),
    })
  } catch {
    return { kind: 'unreadable' }
  }
  let read: Awaited<ReturnType<typeof readWorkspaceFile>>
  try {
    // The publisher's own bound: a record it accepted, however large, is still
    // publication proof for recovery and resume.
    read = await readWorkspaceFile(workspace, path, MAX_REVIEW_RECORD_BYTES)
  } catch {
    return { kind: 'unreadable' }
  }
  if (read === undefined) {
    // readWorkspaceFile folds a read error into undefined. Only a confirmed
    // absent path is absence; a present or inaccessible record must defer.
    const presence = await workspaceFilePresence(workspace, path)
    return presence === 'absent' ? { kind: 'absent' } : { kind: 'unreadable' }
  }
  try {
    const raw = JSON.parse(read.text) as unknown
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { kind: 'unreadable' }
    }
    const record = raw as Record<string, unknown>
    // A malformed file is not publication proof; a valid record of another
    // rule or unit is foreign rather than unreadable.
    if (localRecordError(record) !== undefined) return { kind: 'unreadable' }
    if (
      record.rule !== reviewIdentityOf(definition, step) ||
      record.change !== change ||
      record.scope !== spec.scope ||
      record.phase !== reviewPhase(spec.scope, spec.phase) ||
      (spec.scope === 'task' && record.taskId !== recordId)
    ) {
      return { kind: 'foreign', record }
    }
    return { kind: 'record', record }
  } catch {
    return { kind: 'unreadable' }
  }
}

/** The unit's authoritative local record, read tolerantly; absent or malformed is undefined. */
export async function readUnitReviewRecord(
  workspace: string,
  definition: Definition,
  step: Step,
  change: string,
  recordId?: string,
  store?: string,
): Promise<Record<string, unknown> | undefined> {
  const state = await unitReviewRecordState(workspace, definition, step, change, recordId, store)
  return state.kind === 'record' ? state.record : undefined
}

/** The publication state: the publisher's run id, or an unreadable record to defer on. */
export async function publishedReviewState(
  workspace: string,
  definition: Definition,
  step: Step,
  change: string,
  recordId?: string,
  store?: string,
): Promise<{ readonly runId?: string; readonly unreadable: boolean }> {
  const state = await unitReviewRecordState(workspace, definition, step, change, recordId, store)
  if (state.kind === 'unreadable') return { unreadable: true }
  // A foreign record is not this unit's publisher, but it may still name a run
  // that must not resume: a fresh start proceeds while that publisher is excluded.
  if (state.kind === 'foreign') {
    return {
      unreadable: false,
      ...(typeof state.record.runId === 'string' ? { runId: state.record.runId } : {}),
    }
  }
  if (state.kind !== 'record') return { unreadable: false }
  return {
    unreadable: false,
    ...(typeof state.record.runId === 'string' ? { runId: state.record.runId } : {}),
  }
}

/** The run id the unit's authoritative record names as publisher, if readable. */
export async function publishedReviewRunId(
  workspace: string,
  definition: Definition,
  step: Step,
  change: string,
  recordId?: string,
  store?: string,
): Promise<string | undefined> {
  return (await publishedReviewState(workspace, definition, step, change, recordId, store)).runId
}

/**
 * The one resume predicate used by discovery and by the authenticated read
 * under the run lock. A legacy run without a captured key is checked only when
 * its recorded definition version matches the loaded one.
 */
export function resumeCandidateMatches(input: {
  readonly run: WorkflowRun
  readonly definition: Definition
  readonly definitionVersion: number
  readonly session: string
  readonly step: Step
  readonly reviewKey: string
  readonly publishedRunId?: string
}): boolean {
  const run = input.run
  if (run.status !== 'interrupted') return false
  if (run.session !== input.session) return false
  if (run.definition.id !== input.definition.id) return false
  if (!reviewIdentityMatches(run, input.definition, input.step)) return false
  if (run.id === input.publishedRunId) return false
  const stored = run.steps.find((step) => step.id === input.step.id)
  if (stored === undefined || stored.evidence !== undefined) return false
  if (pendingStep(run) !== input.step.id) return false
  return reviewKeyOfRun(run, input.step, input.definitionVersion) === input.reviewKey
}

/**
 * The newest interrupted run of one review unit a start may resume in place,
 * optionally pinned to one explicit retry's id. The same predicate is used for
 * a pinned target as for discovery, so the signed key and the definition
 * version guard are never bypassed.
 */
export function resumeCandidateFor(input: {
  readonly runs: readonly WorkflowRun[]
  readonly definition: Definition
  readonly definitionVersion: number
  readonly session: string
  readonly step: Step
  readonly reviewKey: string
  readonly publishedRunId?: string
  readonly targetId?: string
}): WorkflowRun | undefined {
  const newestFirst = [...input.runs].sort(
    (left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id),
  )
  return newestFirst.find(
    (run) =>
      (input.targetId === undefined || run.id === input.targetId) &&
      resumeCandidateMatches({
        run,
        definition: input.definition,
        definitionVersion: input.definitionVersion,
        session: input.session,
        step: input.step,
        reviewKey: input.reviewKey,
        ...(input.publishedRunId === undefined ? {} : { publishedRunId: input.publishedRunId }),
      }),
  )
}

export interface RestartSupersedeDeps {
  readonly definitions: readonly Definition[]
  readonly listRuns: () => Promise<readonly WorkflowRun[]>
  readonly readRun: (runId: string) => Promise<WorkflowRun | undefined>
  readonly withRunLock: <T>(runId: string, action: () => Promise<T>) => Promise<T>
  readonly writeRun: (run: WorkflowRun, prior: WorkflowRun) => Promise<void>
  readonly now: () => number
}

export interface RestartSupersedeInput {
  readonly change: string
  readonly scope: 'whole' | 'task'
  readonly rule: string
  /** The record store this unit writes; the rule and the store are separate facts. */
  readonly store: string
  /** The loaded definition whose fresh round supersedes: the same store and rule. */
  readonly definitionId: string
  readonly definitionVersion: number
  /** The stable unit key of the fresh round; a same-section predecessor still matches. */
  readonly unitKey: string
  readonly taskIds: readonly string[]
  readonly freshRunId: string
  /** The originating turn's cancellation: a stop during the lock wait writes nothing. */
  readonly cancelled?: () => boolean
}

export async function supersedeInterruptedReviews(
  deps: RestartSupersedeDeps,
  input: RestartSupersedeInput,
): Promise<void> {
  const coveredOf = (run: WorkflowRun): string[] => {
    if (Array.isArray(run.context.taskIds)) {
      return run.context.taskIds.filter((entry): entry is string => typeof entry === 'string')
    }
    return typeof run.context.taskId === 'string' ? [run.context.taskId] : []
  }
  /**
   * The predecessor must belong to the same review store and rule, and match
   * the fresh unit's captured key (or, for a legacy task run without a
   * recomputable key, its coverage). A shared section key alone is not enough:
   * another rule's verdict cannot settle this unit, so its run stays resumable.
   */
  const sameUnit = (run: WorkflowRun, definition: Definition, step: Step): boolean => {
    if (run.definition.id !== input.definitionId) return false
    // The signed recorded identity is authoritative; an unrecorded one is
    // compared only while its definition version is the loaded one. A version
    // bump that leaves the identity unverifiable preserves the run.
    const recorded = recordedReviewIdentity(run)
    const sameVersion = run.definition.version === input.definitionVersion
    const rule = recorded.rule ?? (sameVersion ? reviewIdentityOf(definition, step) : undefined)
    const store = recorded.store ?? (sameVersion ? reviewStoreOf(definition, step) : undefined)
    if (rule !== input.rule || store !== input.store) return false
    const key = reviewKeyOfRun(run, step, input.definitionVersion)
    // A verifiable key is the final decision: a task that moved to another unit
    // must not let that unit's round cancel the run its old unit still needs.
    if (key !== undefined) return key === input.unitKey
    if (input.scope === 'whole') return false
    // Coverage intersection remains the fallback for a run whose key cannot be
    // recomputed (a legacy run recorded by another definition version).
    return coveredOf(run).some((id) => input.taskIds.includes(id))
  }
  const candidates = (await deps.listRuns()).filter((run) => {
    if (run.id === input.freshRunId || run.status !== 'interrupted') return false
    if (typeof run.context.name !== 'string' || run.context.name !== input.change) return false
    const definition = deps.definitions.find((entry) => entry.id === run.definition.id)
    const step = definition === undefined ? undefined : reviewStepOf(definition)
    // Only a standalone review workflow is superseded whole: a gated workflow
    // that merely shares the review identity (the intake) keeps its run so it
    // can resume and consume the shared record before its own steps complete.
    if (definition === undefined || step === undefined || !isReviewDefinition(definition)) {
      return false
    }
    const stored = run.steps.find((entry) => entry.id === step.id)
    if (stored === undefined || (stored.state !== 'open' && stored.state !== 'blocked')) {
      return false
    }
    if ((step.review?.scope ?? 'whole') !== input.scope) return false
    return sameUnit(run, definition, step)
  })
  for (const candidate of candidates) {
    const at = deps.now()
    // Revalidate inside the lock: a resume can commit between the candidate
    // read and this write, and a run that moved on must never be cancelled
    // from the stale snapshot.
    await deps
      .withRunLock(candidate.id, async () => {
        // A stop during the lock wait must not cancel a predecessor.
        if (input.cancelled?.() === true) return
        const current = await deps.readRun(candidate.id)
        if (current === undefined || current.status !== 'interrupted') return
        const definition = deps.definitions.find((entry) => entry.id === current.definition.id)
        const step = definition === undefined ? undefined : reviewStepOf(definition)
        if (definition === undefined || step === undefined || !isReviewDefinition(definition))
          return
        const stored = current.steps.find((entry) => entry.id === step.id)
        if (stored === undefined || (stored.state !== 'open' && stored.state !== 'blocked')) return
        if ((step.review?.scope ?? 'whole') !== input.scope) return
        if (!sameUnit(current, definition, step)) return
        const settled = setRunStatus(
          settleStep(current, step.id, 'cancelled', { at, reason: RESTART_SUPERSEDE_REASON }),
          'cancelled',
          at,
          RESTART_SUPERSEDE_REASON,
        )
        await deps.writeRun(settled, current)
      })
      .catch(() => undefined)
  }
}
