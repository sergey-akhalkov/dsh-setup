import { createHash } from 'node:crypto'
import { readdir, readFile, realpath, unlink } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { CHANGE_NAME } from './command-parse.js'
import type { Definition } from './definitions.js'
import {
  lastCodeWriteAt,
  MAX_REVIEW_RECORD_BYTES,
  readWorkspaceFile,
  type ToolCallObservation,
} from './evidence.js'
import { isInside } from './fs-change.js'
import { evaluateLaneParity, evaluateProgressParity, type LaneParityLane } from './gates.js'
import { defaultGit, type GitRunner, worktreeDigest } from './git.js'
import {
  notePathFor,
  type ProgressNote,
  readProgressNote,
  readSerialDecisions,
  serialDecisionPath,
} from './notes.js'
import {
  bindingAcceptsProvider,
  type ReviewUnit,
  type ReviewUnitRun,
  type ReviewUnitSettlement,
  type ReviewUnitTextOptions,
  reviewerBinding,
  taskReviewCoverage,
} from './parity.js'
import { concentratedClassText } from './review.js'
import { reviewContextWithinBound } from './runs.js'
import {
  checkedTaskIds,
  heldSerialTail,
  type NumberedTaskLine,
  numberedTasks,
  sectionRecordId,
  sectionSelectable,
  sectionSelector,
  type TaskLaneView,
  taskLanes,
  taskSections,
  unfinishedPreambleTasks,
} from './tasks.js'
import { normalizedWorkspacePath } from './write-attribution.js'

export type { ReviewUnit }

/** Resolve one due unit's stored non-PASS verdict, or undefined when none is settled. */
export type ReviewUnitSettlementResolver = (
  change: string,
  unit: ReviewUnit,
) => Promise<ReviewUnitSettlement | undefined>

/**
 * The engine-owned gates: work progress, lane assignment, and goal completion.
 * Their decisions are the parity tables (`evaluateProgressParity`,
 * `evaluateLaneParity`), shared with the tracked parity report; this module only
 * gathers the evidence each decision needs. The host owns these gates; only the
 * checkpoint and verification definitions keep a legacy source.
 */

export interface GateEvidence {
  readonly workspace: string
  readonly change: string
  /** The session's observed tool calls, bounded by the host. */
  readonly calls: readonly ToolCallObservation[]
  readonly turn?: number
  readonly runGit?: GitRunner
  /** The turn's newly checked task ids the host retained beyond its bounded buffer. */
  readonly retainedTicks?: readonly string[]
}

export interface GateDecision {
  readonly decision: 'allow' | 'refuse'
  /** One line naming the refusal cause. */
  readonly reason: string
  /** The ready-to-paste remedy a steer prints; present on a refusal. */
  readonly steer?: string
}

/** The plan markdown of one change, or undefined when it is unreadable. */
async function readPlan(workspace: string, change: string): Promise<string | undefined> {
  try {
    return await readFile(join(workspace, 'openspec', 'changes', change, 'tasks.md'), 'utf8')
  } catch {
    return undefined
  }
}

/** The current worktree digest the note was bound to. */
async function noteDigest(input: GateEvidence): Promise<string | undefined> {
  return await worktreeDigest(input.workspace, input.runGit ?? defaultGit)
}

/** The active change names; the archive collection is not an active change. */
export async function activeChangeNames(workspace: string): Promise<Set<string>> {
  let names: string[]
  try {
    names = await readdir(join(workspace, 'openspec', 'changes'))
  } catch {
    return new Set()
  }
  return new Set(names.filter((name) => CHANGE_NAME.test(name) && name !== 'archive'))
}

/** The archived change names. `openspec archive` writes `<date>-<name>`, a supported manual move `<name>`. */
export async function archivedChangeNames(workspace: string): Promise<Set<string>> {
  let names: string[]
  try {
    names = await readdir(join(workspace, 'openspec', 'changes', 'archive'))
  } catch {
    return new Set()
  }
  const archived = new Set<string>()
  for (const entry of names) {
    // One reading per entry: a date-prefixed entry is the dated layout. A
    // change whose own name starts with a date and was moved manually is not
    // guessed at, so a genuinely missing change keeps its refusal.
    const name = /^\d{4}-\d{2}-\d{2}-(.+)$/u.exec(entry)?.[1] ?? entry
    if (CHANGE_NAME.test(name)) archived.add(name)
  }
  return archived
}

/** Whether the turn wrote a non-documentation file. */
export function codeChangedThisTurn(
  calls: readonly ToolCallObservation[],
  workspace: string,
  turn: number | undefined,
): boolean {
  const current = calls.filter(
    (call) => turn === undefined || call.turn === undefined || call.turn === turn,
  )
  return lastCodeWriteAt(current, workspace) !== undefined
}

/**
 * The checked task ids one successful canonical `tasks.md` write newly ticks,
 * attributed to its change.
 */
export function taskTicksOf(
  workspace: string,
  call: ToolCallObservation,
): { readonly change: string; readonly taskIds: string[] } | undefined {
  if (call.name !== 'write' && call.name !== 'edit') return undefined
  if (call.ok === false || call.after === undefined) return undefined
  const raw = call.arguments.file_path ?? call.arguments.path
  if (typeof raw !== 'string') return undefined
  const rel = normalizedWorkspacePath(workspace, raw)
  const change = /^openspec\/changes\/([^/]+)\/tasks\.md$/u.exec(rel ?? '')?.[1]
  if (change === undefined) return undefined
  const before = new Set(checkedTaskIds(call.before ?? ''))
  return { change, taskIds: checkedTaskIds(call.after).filter((id) => !before.has(id)) }
}

/** The task ids one turn's canonical `tasks.md` writes newly checked. */
export function newlyCheckedTaskIds(
  calls: readonly ToolCallObservation[],
  workspace: string,
  change: string,
  turn: number | undefined,
): string[] {
  const ids = new Set<string>()
  for (const call of calls) {
    if (turn !== undefined && call.turn !== undefined && call.turn !== turn) continue
    const ticks = taskTicksOf(workspace, call)
    if (ticks === undefined || ticks.change !== change) continue
    for (const id of ticks.taskIds) ids.add(id)
  }
  return [...ids]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Whether one parsed record satisfies the task-review contract for a task. A
 * record with the wrong reviewed inputs, the wrong rule, or an internal failure
 * never counts.
 */
function recordApprovesTask(
  value: unknown,
  change: string,
  rule: string,
  verdicts: readonly string[],
): boolean {
  if (!isRecord(value)) return false
  if (
    value.rule !== rule ||
    value.change !== change ||
    value.scope !== 'task' ||
    (value.verdict !== 'PASS' && value.verdict !== 'ERROR' && value.verdict !== 'FINDINGS') ||
    !verdicts.includes(value.verdict) ||
    typeof value.digest !== 'string' ||
    !/^[0-9a-f]{64}$/u.test(value.digest) ||
    !Array.isArray(value.findings) ||
    !isRecord(value.target) ||
    typeof value.target.provider !== 'string' ||
    typeof value.time !== 'string'
  ) {
    return false
  }
  return value.phase === 'task'
}

/** Whether one record names this task: its own id, or a section it covers. */
function recordNamesTask(value: unknown, taskId: string): boolean {
  if (!isRecord(value)) return false
  if (value.taskId === taskId) return true
  return Array.isArray(value.taskIds) && value.taskIds.includes(taskId)
}

/**
 * Whether one task has a matching task-review record with one of the requested
 * verdicts in the workflow store. The native record is a superset of the legacy
 * one, so one predicate covers both. A section record covers every checked task
 * it names, the same way its publication writes one approval each.
 */
async function taskReviewRecord(
  workspace: string,
  change: string,
  taskId: string,
  verdicts: readonly string[],
): Promise<boolean> {
  const binding = reviewerBinding(workspace)
  if (binding?.invalid !== undefined) return false
  const rule = binding?.taskRule ?? 'task-review'
  const directory = `.dsh/workflows/records/${rule}/${change}/tasks`
  let root: string
  let resolved: string
  let entries: string[]
  try {
    root = await realpath(workspace)
    // Containment before enumeration: a linked record directory must never
    // supply an external PASS.
    resolved = await realpath(join(workspace, directory))
    if (!isInside(root, resolved)) return false
    entries = await readdir(resolved)
  } catch {
    return false
  }
  // Every well-formed record naming the task competes; the newest verdict is
  // authoritative, so a fresh section FINDINGS reopens a task an older
  // per-task PASS used to cover. On an equal timestamp a PASS wins to keep
  // historical fixtures stable.
  const matches: Array<{
    time: string
    verdict: string
    findings: number
    /** A PASS whose only findings are P1 observations. */
    p1Only: boolean
    failureClass?: string
  }> = []
  for (const name of entries.filter((entry) => entry.endsWith('.json'))) {
    const read = await readWorkspaceFile(
      workspace,
      `${directory}/${name}`,
      MAX_REVIEW_RECORD_BYTES,
    ).catch(() => undefined)
    if (read === undefined) continue
    let value: unknown
    try {
      value = JSON.parse(read.text)
    } catch {
      continue
    }
    if (!recordNamesTask(value, taskId)) continue
    if (!recordApprovesTask(value, change, rule, ['PASS', 'FINDINGS', 'ERROR'])) continue
    const record = value as {
      time: string
      verdict: string
      findings: unknown[]
      failureClass?: string
      target: { provider: string; model?: string }
    }
    if (!bindingAcceptsProvider(binding, record.target.provider)) continue
    if (binding?.model !== undefined && record.target.model !== binding.model) continue
    matches.push({
      time: record.time,
      verdict: record.verdict,
      findings: record.findings.length,
      p1Only: record.findings.every((finding) => {
        if (typeof finding !== 'object' || finding === null) return false
        const entry = finding as { severity?: unknown }
        return entry.severity === 'P1'
      }),
      ...(record.failureClass === undefined ? {} : { failureClass: record.failureClass }),
    })
  }
  if (matches.length === 0) return false
  matches.sort((left, right) => {
    if (left.time !== right.time) return left.time < right.time ? 1 : -1
    return (left.verdict === 'PASS' ? 0 : 1) - (right.verdict === 'PASS' ? 0 : 1)
  })
  const current = matches[0] as (typeof matches)[number]
  if (!verdicts.includes(current.verdict)) return false
  if (current.verdict === 'PASS' && current.findings !== 0 && !current.p1Only) return false
  if (
    current.verdict === 'ERROR' &&
    (current.failureClass === 'reviewed-inputs-changed' ||
      current.failureClass === 'queue-internal-error')
  ) {
    return false
  }
  return true
}

/**
 * Whether one task has a matching task-review PASS/ERROR record in the
 * workflow store. The review step's own evidence accepts either verdict; only
 * the review units below require a PASS.
 */
export async function taskReviewEvidence(
  workspace: string,
  change: string,
  taskId: string,
): Promise<boolean> {
  return taskReviewRecord(workspace, change, taskId, ['PASS', 'ERROR'])
}

/** Whether one task has a current PASS: a FINDINGS or ERROR record keeps it due. */
async function taskReviewPass(workspace: string, change: string, taskId: string): Promise<boolean> {
  return taskReviewRecord(workspace, change, taskId, ['PASS'])
}

/**
 * The lane-first review units of one change: every checked task in a resolvable
 * level-2 section without a current PASS is one unit covering every checked task
 * of that section. A task outside any section, or in a section the start path
 * cannot resolve, keeps its per-task unit. Only `PASS` is coverage, so a
 * `FINDINGS` or `ERROR` record keeps the unit due. Undefined when the plan is
 * unreadable.
 */
export async function reviewUnits(
  workspace: string,
  change: string,
  settledOf?: ReviewUnitSettlementResolver,
): Promise<ReviewUnit[] | undefined> {
  const plan = await readPlan(workspace, change)
  if (plan === undefined) return undefined
  const checked = numberedTasks(plan).filter((task) => task.checked)
  const missing = new Set<string>()
  for (const task of checked) {
    if (!(await taskReviewPass(workspace, change, task.id))) missing.add(task.id)
  }
  const units: ReviewUnit[] = []
  const sectioned = new Set<string>()
  // The section parser is the one `resolveTaskSection` and the start path use;
  // `taskLanes` reads only `## ` headings and would miss a tab-separated one.
  const sections = taskSections(plan)
  for (const section of sections) {
    // Tasks before the first heading are outside every section: per-task units.
    if (section.title === '') continue
    // The key must resolve to this one section through the resolver the review
    // start uses, or the unit's selector would be rejected there.
    if (!sectionSelectable(plan, section.key)) continue
    for (const task of section.covered) sectioned.add(task.id)
    const absent = section.covered.filter((task) => missing.has(task.id))
    if (absent.length === 0) continue
    const unit: ReviewUnit = {
      section: { key: section.key, title: section.title },
      covered: section.covered,
      missing: absent,
    }
    const settled = settledOf === undefined ? undefined : await settledOf(change, unit)
    units.push(settled === undefined ? unit : { ...unit, settled })
  }
  for (const task of checked) {
    if (!missing.has(task.id) || sectioned.has(task.id)) continue
    const unit: ReviewUnit = { covered: [task], missing: [task] }
    const settled = settledOf === undefined ? undefined : await settledOf(change, unit)
    units.push(settled === undefined ? unit : { ...unit, settled })
  }
  return units
}

/**
 * The recorded identity of a unit that dispatches as one section run, or
 * undefined for a per-task unit and for an oversized section that falls back to
 * its per-task starts. Shared by the dispatch and every refusal so all agree.
 */
export function sectionUnitIdentity(
  change: string,
  unit: ReviewUnit,
): Readonly<Record<string, unknown>> | undefined {
  const section = unit.section
  if (section === undefined) return undefined
  const identity = {
    name: change,
    taskId: sectionRecordId(section.key),
    section: section.key,
    sectionTitle: section.title,
    taskIds: unit.covered.map((task) => task.id),
  }
  // Automatic dispatch is sized by the fields the run stores: a section that
  // fits the automatic bound stays one run even when only its per-task starts
  // fit the explicit-start bound.
  return reviewContextWithinBound(identity) ? identity : undefined
}

/**
 * Whether a section's one-run identity also fits the explicit-start bound, so a
 * panel command can name the section instead of its per-task starts.
 */
export function sectionCommandFits(change: string, unit: ReviewUnit): boolean {
  const section = unit.section
  if (section === undefined) return false
  return reviewContextWithinBound({
    name: change,
    taskId: sectionRecordId(section.key),
    section: section.key,
    sectionTitle: section.title,
    taskIds: unit.covered.map((task) => task.id),
    explicitReview: true,
  })
}

/** The most task numbers one unit line names before it summarizes the rest. */
const MAX_UNIT_NUMBERS = 20
/** The unit-text bound: the steer note and the status both deliver it. */
const MAX_UNIT_TEXT = 470
/** A settled unit's refusal also names its verdict, digest, and record; the
 * full section selector in the action is supported up to the 4096-byte run
 * context, so the bound only guards against an impossible total. */
const MAX_SETTLED_UNIT_TEXT = 5_000

function boundedNumbers(tasks: readonly NumberedTaskLine[]): string {
  const shown = tasks
    .slice(0, MAX_UNIT_NUMBERS)
    .map((task) => task.number)
    .join(', ')
  return tasks.length <= MAX_UNIT_NUMBERS
    ? shown
    : `${shown}, and ${String(tasks.length - MAX_UNIT_NUMBERS)} more`
}

/** Bound a free-text field (a section key or title) without losing its start. */
function clipped(text: string, maximum: number): string {
  return text.length <= maximum ? text : `${text.slice(0, maximum - 1)}…`
}

/** Keep the action whole: the head may lose its tail, the remedy never does. */
function clampUnitText(head: string, action: string): string {
  const room = MAX_UNIT_TEXT - action.length
  return head.length <= room
    ? `${head}${action}`
    : `${head.slice(0, Math.max(0, room - 1))}…${action}`
}

/** Keep the settlement diagnostics and the whole action under their own bound. */
function clampSettledUnitText(head: string, action: string): string {
  const room = MAX_SETTLED_UNIT_TEXT - action.length
  return head.length <= room
    ? `${head}${action}`
    : `${head.slice(0, Math.max(0, room - 1))}…${action}`
}

/** The task ids one open run's recorded identity covers. */
function runCoveredIds(run: ReviewUnitRun): string[] {
  const context = run.context
  const covered = Array.isArray(context.taskIds)
    ? context.taskIds.filter((entry): entry is string => typeof entry === 'string')
    : []
  // A section run names the section by record id in taskId; only an individual
  // task run's taskId is covered work.
  if (Array.isArray(context.taskIds)) return covered
  if (typeof context.taskId === 'string' && !covered.includes(context.taskId)) {
    covered.push(context.taskId)
  }
  return covered
}

/** Whether one open run covers every checked task of the unit as it is now. */
function coversUnit(run: ReviewUnitRun, unit: ReviewUnit): boolean {
  const ids = new Set(runCoveredIds(run))
  // A section unit is covered only at its exact checked set (distinct ids, so
  // repeated task text cannot inflate the count); a per-task unit stays contained.
  if (unit.section !== undefined) {
    const wanted = new Set(unit.covered.map((task) => task.id))
    return ids.size === wanted.size && [...wanted].every((id) => ids.has(id))
  }
  return unit.covered.every((task) => ids.has(task.id))
}

/**
 * The one-line lane unit: the section key with its covered and missing task
 * numbers (or the single task), the live runs that already cover it, and the
 * start action that covers the rest. Lane-first: only a PASS clears a unit, so
 * the text names a PASS where the review step's own evidence accepts ERROR too.
 * A settled non-PASS unit names its verdict, digest, and record instead of a
 * missing PASS, and its remedy is the explicit fresh round.
 * The completion coverage keeps its portable-approval formatter in parity.ts.
 */
export function reviewUnitText(
  change: string,
  unit: ReviewUnit,
  options: ReviewUnitTextOptions = {},
): string {
  const rule = options.rule ?? 'task-review'
  const settled = unit.settled
  // Only a run covering the unit as it is now is pending; a run created before a
  // newly checked task does not cover the expanded lane.
  const pending = (options.openRuns ?? []).filter(
    (run) => run.change === change && coversUnit(run, unit),
  )
  const names = pending.map((run) => `"${run.id}"`).join(', ')
  const action = (selector: string): string =>
    settled !== undefined
      ? `; fix the findings so the reviewed digest moves, or start a fresh round with workflows(action: "start", definitionId: "${rule}", change: "${change}", ${selector})`
      : pending.length === 0
        ? `; start it with workflows(action: "start", definitionId: "${rule}", change: "${change}", ${selector})`
        : `; the live review run${pending.length === 1 ? '' : 's'} ${names} cover${pending.length === 1 ? 's' : ''} it, so continue ${pending.length === 1 ? 'that run' : 'those runs'} instead of a new start`
  const section = unit.section
  const settledNote =
    settled === undefined
      ? undefined
      : `is settled on ${settled.verdict}${settled.failureClass === undefined ? '' : ` (${settled.failureClass})`} at digest ${settled.digest.slice(0, 12)}… (record ${settled.recordPath})`
  const classLine =
    settled?.classes === undefined ? undefined : concentratedClassText(settled.classes)
  const classSuffix = classLine === undefined ? '' : `; ${classLine}`
  if (section === undefined) {
    const task = unit.missing[0]
    if (task === undefined) return `change "${change}" has no outstanding review unit`
    // The settlement note leads the head: a long task text is what clampUnitText
    // truncates, never the verdict, digest, record, or class line the refusal
    // must name.
    const head =
      settledNote === undefined
        ? `task "${task.number} ${task.text}" (${task.id}) has no ${rule} PASS`
        : `task (${task.id}) ${settledNote}${classSuffix}; "${clipped(task.text, 80)}"`
    const selector = `task: ${JSON.stringify(task.id)}`
    return settled === undefined
      ? clampUnitText(head, action(selector))
      : clampSettledUnitText(head, action(selector))
  }
  const head =
    settledNote === undefined
      ? `section "${clipped(section.key, 40)}" (${clipped(section.title, 60)}) is one lane unit; covered checked tasks ${boundedNumbers(unit.covered)}; missing a ${rule} PASS: ${boundedNumbers(unit.missing)}`
      : `section "${clipped(section.key, 40)}" ${settledNote}${classSuffix}; "${clipped(section.title, 60)}"; covered checked tasks ${boundedNumbers(unit.covered)}`
  const selector = `section: ${JSON.stringify(sectionSelector(section.key))}`
  return settled === undefined
    ? clampUnitText(head, action(selector))
    : clampSettledUnitText(head, action(selector))
}

/**
 * The compact status form of one due unit: every due lane fits the delivered
 * status budget, so the title is omitted and the covered/missing task numbers
 * stay. Built from the same coverage as `reviewUnitText`.
 */
export function reviewUnitSummary(
  change: string,
  unit: ReviewUnit,
  options: ReviewUnitTextOptions = {},
): string {
  const rule = options.rule ?? 'task-review'
  const pending = (options.openRuns ?? []).filter(
    (run) => run.change === change && coversUnit(run, unit),
  )
  const live =
    pending.length === 0
      ? ''
      : `; live run${pending.length === 1 ? '' : 's'} ${pending.map((run) => `"${run.id}"`).join(', ')} cover${pending.length === 1 ? 's' : ''} it`
  const section = unit.section
  const settled = unit.settled
  const settledNote =
    settled === undefined
      ? undefined
      : `settled on ${settled.verdict} at digest ${settled.digest.slice(0, 12)}… (record ${settled.recordPath}); start a fresh round explicitly only after fixing it`
  if (section === undefined) {
    const task = unit.missing[0]
    if (task === undefined) return `change "${change}" has no outstanding review unit`
    if (settledNote !== undefined) {
      return `change "${change}" task "${clipped(`${task.number} ${task.text}`, 40)}" (${task.id}): ${settledNote}`
    }
    return `change "${change}" task "${clipped(`${task.number} ${task.text}`, 40)}" (${task.id}): no ${rule} PASS${live}`
  }
  if (settledNote !== undefined) {
    return `change "${change}" section "${clipped(section.key, 40)}": covered ${boundedNumbers(unit.covered)}; ${settledNote}`
  }
  return `change "${change}" section "${clipped(section.key, 40)}": covered ${boundedNumbers(unit.covered)}; missing a ${rule} PASS: ${boundedNumbers(unit.missing)}${live}`
}

/**
 * The selected unit of one task-review run, rendered for an intermediate close:
 * a run whose review step is still open names its section and missing tasks
 * even while unchecked tasks remain (the completion coverage only speaks once
 * every task is checked).
 */
export async function reviewRunSteer(
  workspace: string,
  change: string,
  context: Readonly<Record<string, unknown>>,
  options: ReviewUnitTextOptions = {},
): Promise<string | undefined> {
  const units = await reviewUnits(workspace, change)
  if (units === undefined) return undefined
  const sectionKey = typeof context.section === 'string' ? context.section : undefined
  const taskId = typeof context.taskId === 'string' ? context.taskId : undefined
  const unit =
    sectionKey === undefined
      ? units.find((entry) => entry.missing.some((task) => task.id === taskId))
      : units.find((entry) => entry.section?.key === sectionKey)
  if (unit === undefined) return undefined
  // An oversized section has no explicit-start command: the active run's refusal
  // expands to the per-task starts that do fit, and a per-task run names its own
  // task's settlement instead of the section's aggregate.
  if (unit.section !== undefined && !sectionCommandFits(change, unit)) {
    const tasks =
      sectionKey === undefined ? unit.missing.filter((task) => task.id === taskId) : unit.missing
    const texts: string[] = []
    for (const task of tasks) {
      const perTask: ReviewUnit = { covered: unit.covered, missing: [task] }
      const settled = await options.settledOf?.(change, perTask)
      texts.push(
        reviewUnitText(change, settled === undefined ? perTask : { ...perTask, settled }, options),
      )
    }
    if (texts.length > 0) return texts.join('; ')
  }
  return reviewUnitText(change, unit, options)
}

export interface ProgressGateInput extends GateEvidence {
  readonly codeChanged: boolean
}

/**
 * The owned work-progress gate: a code-changing turn needs a newly checked and
 * reviewed task that is still checked, or a note whose digest matches the
 * current worktree. A stale note, a note for a completed task, and a note from
 * another path refuse.
 */
export async function evaluateOwnedProgressGate(input: ProgressGateInput): Promise<GateDecision> {
  const plan = await readPlan(input.workspace, input.change)
  const tasks = plan === undefined ? [] : numberedTasks(plan)
  // A tick is evidence only while its task is still checked: a task reopened or
  // removed before the close no longer earns its review record.
  const checked = new Set(tasks.filter((task) => task.checked).map((task) => task.id))
  const ticked = [
    ...newlyCheckedTaskIds(input.calls, input.workspace, input.change, input.turn),
    ...(input.retainedTicks ?? []),
  ].filter((taskId) => checked.has(taskId))
  let tickedReviewed = false
  for (const taskId of ticked) {
    if (await taskReviewEvidence(input.workspace, input.change, taskId)) {
      tickedReviewed = true
      break
    }
  }
  let note: { digest?: string; currentDigest?: string } | undefined
  let stale: string | undefined
  if (input.codeChanged && !tickedReviewed) {
    const saved = await readProgressNote(input.workspace, input.change)
    if (saved !== undefined) {
      const current = tasks.find((task) => task.id === saved.taskId)
      if (current !== undefined) {
        const digest = await noteDigest(input)
        note = { digest: saved.worktreeDigest, currentDigest: digest }
        if (digest !== undefined && digest !== saved.worktreeDigest) {
          stale = ` The last note is stale: it names worktree digest ${saved.worktreeDigest.slice(0, 12)}, current ${digest.slice(0, 12)}.`
        }
      }
    }
  }
  const decision = evaluateProgressParity({
    codeChanged: input.codeChanged,
    tickedReviewed,
    ...(note === undefined ? {} : { note }),
  })
  if (decision.decision === 'allow') return decision
  // The remedy the plan allows: with every task checked there is no task left to
  // tick, so the note is the only executable evidence and it names a checked task
  // by its id.
  const task = tasks.find((entry) => !entry.checked)
  const checkedTask = tasks.filter((entry) => entry.checked).at(-1)
  const noteTarget =
    task === undefined ? (checkedTask?.id ?? '<task text>') : `${task.number} ${task.text}`
  const noteCall = `workflows { action: "note", change: "${input.change}", task: "${noteTarget}", status: "in-progress", reason: "..." }`
  // Report the observed state: a missing note is not an unavailable digest, and
  // the digest is printed only for a note it was compared with.
  const state =
    note === undefined
      ? 'no progress note for this change exists, so there is nothing to compare with the current worktree'
      : note.currentDigest === undefined
        ? "the progress note's worktree digest could not be read, so it cannot be compared with the current worktree; retry the close after the git state is readable"
        : `the current worktree digest is ${note.currentDigest.slice(0, 12)}`
  const remedy =
    task === undefined
      ? `Record ${noteCall}.`
      : `Tick the task and run workflows(action: "start", definitionId: "${reviewerBinding(input.workspace)?.taskRule ?? 'task-review'}", change: "${input.change}", task: "${task.id}"), or record ${noteCall}.`
  return {
    decision: 'refuse',
    reason: decision.reason,
    steer: `rule "task-progress": this turn changed implementation files in change "${input.change}" without a newly checked-and-reviewed task; ${state}.${stale ?? ''} ${remedy} Only a matching record or a note whose worktree digest matches the current worktree satisfies this gate; a text claim does not.`,
  }
}

/** One worker-start tag: a plan lane key or an ad-hoc checkpoint lane key. */
import { type LaneAssignment, laneFingerprint, PLAN_LANE_ID, planLaneTag } from './lanes.js'

export {
  adHocLaneFingerprint,
  checkpointLaneTag,
  isCheckpointId,
  LANE_ID,
  type LaneAssignment,
  type LaneStartTag,
  laneFingerprint,
  laneIdentityOf,
  PLAN_LANE_ID,
  planHeadingFingerprint,
  planLaneTag,
  startTagsOf,
  tagNamesLane,
  workerStartTag,
} from './lanes.js'

/** The canonical absolute root of one `cwd` value, or undefined when absent. */
export function canonicalLaneRoot(workspace: string, cwd: unknown): string | undefined {
  if (typeof cwd !== 'string' || cwd.trim() === '') return undefined
  const trimmed = cwd.trim()
  const absolute =
    isAbsolute(trimmed) || /^[A-Za-z]:[\\/]/u.test(trimmed)
      ? resolve(trimmed)
      : resolve(workspace, trimmed)
  const folded = absolute.replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? folded.toLowerCase() : folded
}

/** Whether one canonical path is the other or lies beneath it. */
function rootContains(outer: string, inner: string): boolean {
  return outer === inner || inner.startsWith(`${outer}/`)
}

/**
 * Why a write lane's `cwd` is not a distinct checkout: it is the lead root or a
 * subdirectory of it. A different root from another live lane is checked by the
 * caller against the reservation record.
 */
export function writeRootIssue(workspace: string, root: string): string | undefined {
  const lead = canonicalLaneRoot(workspace, workspace)
  if (lead === undefined) return undefined
  if (rootContains(lead, root)) {
    return root === lead
      ? 'it is the lead root; a write lane needs its own sibling checkout'
      : 'it is a subdirectory of the lead tree; a write lane needs a sibling checkout'
  }
  return undefined
}

/** An argument value safe to print inside a double-quoted suggested call. */
function quotedArg(text: string): string {
  return text.replace(/"/gu, "'")
}

/**
 * The short HEAD of the session checkout when the lane's sibling predates it: a
 * worker that exited before the lead committed a new checkpoint leaves a branch
 * tip without that commit, so retrying its checkout would hand the replacement
 * the previous tasks.md. Undefined when there is no sibling or its history is
 * unreadable; the printed add line covers both.
 */
async function checkpointSuffix(leadRoot: string, runGit: GitRunner): Promise<string | undefined> {
  try {
    const head = (await runGit(['rev-parse', 'HEAD'], leadRoot)).toString('utf8').trim()
    return head === '' ? undefined : head.slice(0, 8)
  } catch {
    return undefined
  }
}

/** A steer never prints an absolute machine path: it becomes `[path]`. */
function redactLanePaths(text: string): string {
  return (
    text
      // A backticked path with spaces must vanish whole, not leave its tail.
      .replace(/`[^`]*`/gu, (span) =>
        /^[A-Za-z]:[\\/]|^[/\\]/u.test(span.slice(1, -1).trim()) ? '[path]' : span,
      )
      .replace(/\\\\[^\s'`)]+/gu, '[path]')
      .replace(/[A-Za-z]:[\\/][^\s'`)]+/gu, '[path]')
      .replace(/(^|[\s`'"(=])\/[^\s'`)]+/gu, '$1[path]')
  )
}

/**
 * One ready-to-paste worker call for a lane. It carries exactly one plan tag in
 * its description, a `cwd` that exists once the printed checkout ran, a sibling
 * worktree for a write lane, and the lead worktree root for a read lane. The
 * prompt does not carry the tag. Paths are relative to the session's own
 * directory, so a session nested under the repository still names a checkout
 * outside the lead tree.
 */
async function laneWorkerCall(
  change: string,
  lane: LaneParityLane,
  sharedResources: readonly string[],
  options: { readonly leadRoot: string; readonly sessionCwd: string; readonly runGit: GitRunner },
): Promise<{ checkout?: string; call: string; note?: string }> {
  const leadParent = options.leadRoot.replace(/[\\/]+$/u, '')
  // The printed sequence commits before the checkout exists, so the suffix is the
  // HEAD that commit extends: the add starts from the post-commit HEAD, and no
  // earlier sibling or branch is ever reused.
  const fresh =
    lane.mode === 'write' ? await checkpointSuffix(options.leadRoot, options.runGit) : undefined
  const suffix = fresh === undefined ? '' : `-${fresh}`
  const worktree = `wt-${change}-${lane.n}${suffix}`
  const branch = `lane-${change}-${lane.n}${suffix}`
  // The steer is a payload boundary: a workspace-owned absolute path becomes
  // relative, any other absolute path is redacted before it can be printed.
  const ownedPath = (path: string): string => {
    const absolute = /^[A-Za-z]:[\\/]|^[/\\]/u.test(path)
    // A relative scope that climbs out (`../demo/src/a.ts`) resolves against the
    // lead root, so the worker reads it inside its own checkout.
    if (!absolute && !path.includes('..')) return path
    const full = absolute ? path : resolve(options.leadRoot, path)
    const rel = relative(options.leadRoot, full).replaceAll('\\', '/')
    // `path.relative` returns an absolute path across Windows drives.
    return rel === '' || rel.startsWith('..') || /^[A-Za-z]:[\\/]|^\//u.test(rel) ? '[path]' : rel
  }
  const headingTitle = redactLanePaths(lane.title)
  const owned =
    lane.owned.length === 0 ? 'the heading' : redactLanePaths(lane.owned.map(ownedPath).join(', '))
  const sibling = `${leadParent}/../${worktree}`
  const relativeCheckout = relative(options.sessionCwd, sibling).replaceAll('\\', '/')
  const leadRelative = relative(options.sessionCwd, options.leadRoot).replaceAll('\\', '/') || '.'
  const cwd = lane.mode === 'write' ? relativeCheckout : leadRelative
  const isolation =
    lane.mode === 'write'
      ? `Work in your own sibling worktree at ${cwd} and branch ${branch}; never inside the lead tree. `
      : `You share the lead root; work only inside ${owned}. `
  const prompt =
    `Implement the unchecked tasks under the heading '${headingTitle}' in openspec/changes/${change}/tasks.md. ` +
    `Read that change's proposal.md, design.md, and spec deltas first. ` +
    isolation +
    `Work only inside ${owned}. ` +
    `Do not tick tasks.md; report the branch, the files changed, and the commands you ran.`
  return {
    ...(lane.mode === 'write'
      ? {
          // The add follows the printed commit, so only a checkout made from the
          // post-commit HEAD carries tasks.md; an occupied path is reused only when
          // it proves that ancestry, never re-added on an older branch.
          checkout: `git worktree add ${relativeCheckout} -b ${branch} || (git -C ${relativeCheckout} rev-parse --show-toplevel && test "$(git -C ${relativeCheckout} rev-parse --abbrev-ref HEAD)" = "${branch}" && git -C ${relativeCheckout} merge-base --is-ancestor "$(git -C ${leadRelative} rev-parse HEAD)" HEAD)`,
        }
      : {}),
    call: `subagent(description: "${quotedArg(`${planLaneTag(change, lane)}. Take lane ${String(lane.n)}.`.slice(0, 160))}", cwd: "${cwd}", prompt: "${quotedArg(prompt)}")`,
    ...(sharedResources.length === 0 ? {} : { note: `resource:${sharedResources[0] ?? ''}` }),
  }
}

/** How one lane was satisfied for the session: a tagged worker or a serial note. */
export type LaneDecision = 'assigned' | 'serial'

/**
 * Forget decisions for lanes that disappeared, lost their tasks, or completed.
 * A completed or removed lane also drops its own session's persisted serial
 * note, even when the decision map is empty as it is after a host reload, so
 * reopening the lane needs fresh evidence instead of the old note. A renamed
 * lane is a new title and therefore a new, unassigned lane. An unreadable plan
 * keeps the decisions: the gate already fails open there.
 */
export async function pruneLaneDecisions(
  workspace: string,
  change: string,
  decisions: Map<string, LaneDecision>,
  note: { readonly session: string },
): Promise<void> {
  const plan = await readPlan(workspace, change)
  if (plan === undefined) return
  const lanes = taskLanes(plan)
  // A heading with no tasks yet is not stale: the parity table skips it too.
  const stale = (title: string): boolean => {
    const lane = lanes.find((entry) => entry.title === title)
    return (
      lane === undefined ||
      (lane.checked.length + lane.unchecked.length > 0 && lane.unchecked.length === 0)
    )
  }
  for (const title of [...decisions.keys()]) if (stale(title)) decisions.delete(title)
  // Another session's note is that session's evidence and stays untouched.
  const saved = await readProgressNote(workspace, change)
  if (saved?.lane !== undefined && saved.session === note.session && stale(saved.lane)) {
    await unlink(join(workspace, notePathFor(change))).catch(() => undefined)
  }
  // The note file holds only the newest lane, so each lane's decision expires
  // on its own: a completed or removed lane leaves no serial evidence behind.
  for (const decision of await readSerialDecisions(workspace, change, note.session)) {
    if (!stale(decision.lane)) continue
    await unlink(join(workspace, serialDecisionPath(change, note.session, decision.lane))).catch(
      () => undefined,
    )
  }
}

export interface LaneGateInput extends GateEvidence {
  readonly codeChanged: boolean
  /** The calling session; its own live assignments and session-bound notes decide. */
  readonly session: string
  /**
   * The session's live lane assignments, kept beyond the bounded tool buffer.
   * The host records one only for a live matching child and a distinct write
   * root; a renamed heading or an exited worker leaves the lane unassigned.
   */
  readonly assignments?: readonly LaneAssignment[]
  /** The effective session directory holding the goal checkpoint records. */
  readonly checkpointRoot?: string
  /** The lead worktree root and the session directory the printed paths resolve from. */
  readonly leadRoot?: string
  readonly sessionCwd?: string
  /** Resolve the two paths lazily, only when a refusal actually renders. */
  readonly resolvePaths?: () => Promise<{
    readonly leadRoot: string
    readonly sessionCwd: string
  }>
}

export interface LaneGateDecision extends GateDecision {
  readonly lanes?: readonly LaneParityLane[]
}

/** One checkpoint lane as the plan-level gate reads it. */
interface CheckpointLaneView {
  readonly id: string
  readonly owner: string
  readonly scope: readonly string[]
  readonly state: string
  readonly blockedBy: readonly string[]
}

/** The current from a running lead-owned checkpoint lane or a lead-owned note. */
export interface LanePlanEvidence {
  readonly current: readonly string[]
  readonly blocked: readonly string[]
  readonly serial: readonly string[]
}

function isResourceEntry(entry: string): boolean {
  return entry.trim().startsWith('resource:')
}

function scopeCovers(outer: string, inner: string): boolean {
  const fold = (value: string): string =>
    (process.platform === 'win32' ? value.toLowerCase() : value).replaceAll('\\', '/')
  const parts = (value: string): string[] =>
    fold(value)
      .split('/')
      .filter((part) => part !== '' && part !== '.')
  const one = parts(outer)
  const other = parts(inner)
  for (let index = 0; index < one.length; index += 1) {
    if (one[index] === '**') return true
    if (index >= other.length || one[index] !== other[index]) return false
  }
  return true
}

/** The plan heading one checkpoint lane covers: its plan id, or its scope. */
/**
 * A stored scope may mark the session directory as `[workspace]/…`; rebase it
 * onto the plan root so it compares with plan-relative heading paths. A marker
 * from an unrelated root yields `../…`, which matches no heading.
 */
function workspaceRelative(path: string, workspace: string, checkpointRoot: string): string {
  const tail = path.replace(/^\[workspace\][\\\\/]/u, '')
  if (tail === path) return path
  return relative(resolve(workspace), resolve(checkpointRoot, tail)).replaceAll('\\\\', '/')
}

function headingForLane(
  lane: CheckpointLaneView,
  change: string,
  headings: readonly TaskLaneView[],
): TaskLaneView | undefined {
  const plan = PLAN_LANE_ID.exec(lane.id)
  if (plan !== null) {
    // A plan-bound lane is current only in its own change and while its path
    // scope still matches the heading. A replaced heading is not current.
    if (plan[1] !== change) return undefined
    const heading = headings.find((entry) => String(entry.n) === plan[2])
    if (heading === undefined) return undefined
    // Both sides may name one file differently ([workspace]/src/a.ts, an
    // absolute path, or src/old/../a.ts): normalize before comparing.
    const collapse = (value: string): string => {
      const parts: string[] = []
      for (const part of value
        .replace(/^\[workspace\][\\/]?/u, '')
        .replaceAll('\\\\', '/')
        .split('/')) {
        if (part === '' || part === '.') continue
        if (part === '..') {
          parts.pop()
          continue
        }
        parts.push(part)
      }
      return parts.join('/')
    }
    const scopes = lane.scope.filter((entry) => !isResourceEntry(entry)).map(collapse)
    const ownedPaths = heading.owned.map(collapse)
    if (scopes.length === 0 || ownedPaths.length === 0) return undefined
    const normalize = (scope: string): string => scope.replace(/\/\*\*$/u, '').replace(/\/+$/u, '')
    const equivalent = (scope: string, owned: string): boolean =>
      normalize(scope) === normalize(owned)
    // Coverage, not mere overlap: a one-file checkpoint lane must not make a
    // broader heading current, while a directory and its recursive form match.
    const headingCovered = ownedPaths.every((owned) =>
      scopes.some((scope) => scopeCovers(scope, owned) || equivalent(scope, owned)),
    )
    const scopesCovered = scopes.every((scope) =>
      ownedPaths.some((owned) => scopeCovers(owned, scope) || equivalent(scope, owned)),
    )
    return headingCovered && scopesCovered ? heading : undefined
  }
  // An ad-hoc checkpoint lane has no plan position; its scope names the heading.
  const scopes = lane.scope.filter((entry) => !isResourceEntry(entry))
  return headings.find(
    (heading) =>
      heading.owned.length > 0 &&
      heading.owned.every((owned) => scopes.some((scope) => scopeCovers(scope, owned))) &&
      scopes.every((scope) => heading.owned.some((owned) => scopeCovers(owned, scope))),
  )
}

function laneRunnableView(
  lane: CheckpointLaneView,
  byId: ReadonlyMap<string, CheckpointLaneView>,
): boolean {
  if (lane.state !== 'running') return false
  return lane.blockedBy.every((id) => byId.get(id)?.state === 'done')
}

/** The checkpoint lane views of the session's newest record up to `turn`. */
async function readCheckpointLaneViews(
  workspace: string,
  session: string,
  turn: number | undefined,
  checkpointRoot: string = workspace,
): Promise<{ readonly id: string; readonly lanes: readonly CheckpointLaneView[] } | undefined> {
  const directory = join(
    checkpointRoot,
    '.dsh',
    'work-checkpoints',
    createHash('sha256').update(session).digest('hex').slice(0, 16),
  )
  let names: string[]
  try {
    names = await readdir(directory)
  } catch {
    return undefined
  }
  const turns = names
    .map((name) => Number(/^(\d+)\.json$/u.exec(name)?.[1] ?? Number.NaN))
    .filter((value) => Number.isSafeInteger(value) && (turn === undefined || value <= turn))
    .sort((left, right) => right - left)
  const candidate = turns[0]
  if (candidate === undefined) return undefined
  try {
    const raw: unknown = JSON.parse(
      await readFile(join(directory, `${String(candidate)}.json`), 'utf8'),
    )
    if (!isRecord(raw) || !Array.isArray(raw.lanes)) return undefined
    const lanes: CheckpointLaneView[] = []
    for (const entry of raw.lanes) {
      if (!isRecord(entry)) continue
      if (typeof entry.id !== 'string' || entry.id === '') continue
      if (typeof entry.owner !== 'string' || entry.owner === '') continue
      const scope = Array.isArray(entry.scope)
        ? entry.scope.filter((item): item is string => typeof item === 'string')
        : typeof entry.scope === 'string'
          ? [entry.scope]
          : []
      const blockedBy = Array.isArray(entry.blockedBy)
        ? entry.blockedBy.filter((item): item is string => typeof item === 'string')
        : []
      lanes.push({
        id: entry.id,
        owner: entry.owner,
        scope: scope.map((item) => workspaceRelative(item, workspace, checkpointRoot)),
        state: typeof entry.state === 'string' ? entry.state : 'running',
        blockedBy,
      })
    }
    return { id: typeof raw.checkpoint === 'string' ? raw.checkpoint : '', lanes }
  } catch {
    return undefined
  }
}

/** The `resource:` entry a note's reason names, when it names one. */
function noteResource(reason: string, resources: readonly string[]): string | undefined {
  const marker = /(?:^|[^A-Za-z0-9_])resource:\s*/u.exec(reason)
  if (marker === null) return undefined
  const tail = reason.slice((marker.index ?? 0) + marker[0].length)
  return (
    resources
      .map((entry) => entry.slice('resource:'.length))
      // A declared resource matches only as a complete name: `resource:ci` never
      // matches a note naming `resource:ci-linux` or `resource:ci/linux`.
      .filter(
        (name) =>
          name !== '' &&
          tail.startsWith(name) &&
          (tail.length === name.length || !/[A-Za-z0-9_.\-/]/u.test(tail.charAt(name.length))),
      )
      .sort((left, right) => right.length - left.length)[0]
  )
}

/**
 * The current, blocked, and serial lane evidence for one close. The newest
 * checkpoint up to the turn supplies the lead lane and the blocked headings; a
 * note decides serial only when another runnable lane names the same resource.
 */
export async function lanePlanEvidence(
  workspace: string,
  change: string,
  session: string,
  turn: number | undefined,
  note: ProgressNote | undefined,
  checkpointRoot: string = workspace,
): Promise<LanePlanEvidence> {
  const plan = await readPlan(workspace, change)
  if (plan === undefined) return { current: [], blocked: [], serial: [] }
  const headings = taskLanes(plan)
  const record = await readCheckpointLaneViews(workspace, session, turn, checkpointRoot)
  const blocked = new Set<string>()
  const current = new Set<string>()
  if (record !== undefined) {
    const byId = new Map(record.lanes.map((lane) => [lane.id, lane]))
    const lead = record.lanes.find((lane) => {
      if (lane.owner !== 'lead' || !laneRunnableView(lane, byId)) return false
      return headingForLane(lane, change, headings) !== undefined
    })
    for (const lane of record.lanes) {
      const heading = headingForLane(lane, change, headings)
      if (heading === undefined) continue
      if (!laneRunnableView(lane, byId) && lane.state !== 'done') blocked.add(heading.title)
    }
    const leadHeading = lead === undefined ? undefined : headingForLane(lead, change, headings)
    if (leadHeading !== undefined) current.add(leadHeading.title)
  }
  // A note makes a lane current only when a running lead-owned checkpoint lane
  // covers it; a note for a worker-owned lane never suppresses its worker.
  if (note !== undefined && note.session === session && note.lane !== undefined) {
    const heading = headings.find((entry) => entry.title === note.lane)
    if (heading !== undefined && record !== undefined) {
      const byId = new Map(record.lanes.map((lane) => [lane.id, lane]))
      const lead = record.lanes.find(
        (lane) =>
          lane.owner === 'lead' &&
          laneRunnableView(lane, byId) &&
          headingForLane(lane, change, headings)?.title === heading.title,
      )
      if (lead !== undefined && current.size === 0) current.add(heading.title)
    }
  }
  const serial = new Set<string>()
  const candidates = [...new Set(headings.flatMap((lane) => lane.resources))]
  const heldTail = heldSerialTail(headings, unfinishedPreambleTasks(plan))
  /** One lane's decision, revalidated against the current plan. */
  const decide = (laneTitle: string, reason: string): void => {
    const resource = noteResource(reason, candidates)
    const resourceEntry = resource === undefined ? undefined : `resource:${resource}`
    if (resourceEntry === undefined) return
    const heading = headings.find((entry) => entry.title === laneTitle)
    // A completed lane's decision expires: reopening it needs fresh evidence.
    if (heading === undefined || heading.unchecked.length === 0) return
    if (!heading.resources.includes(resourceEntry)) return
    // The decision holds only while another *runnable* peer owns the same
    // resource: a blocked peer or the held tail is not a serial group.
    const peer = headings.some(
      (lane) =>
        lane.title !== heading.title &&
        lane.unchecked.length > 0 &&
        lane.resources.includes(resourceEntry) &&
        !blocked.has(lane.title) &&
        lane.title !== heldTail?.title,
    )
    if (peer) serial.add(heading.title)
  }
  // Every current decision is evidence for its own lane; the single note file
  // would forget an earlier lane as soon as a peer writes its note.
  for (const decision of await readSerialDecisions(workspace, change, session)) {
    decide(decision.lane, decision.reason)
  }
  // A note written before the decision store existed still decides its lane.
  if (note !== undefined && note.session === session && note.lane !== undefined) {
    decide(note.lane, note.reason)
  }
  return { current: [...current], blocked: [...blocked], serial: [...serial] }
}

/** The lane-assignment steer body: one commit, the checkouts, then the calls. */
async function laneAssignmentSteer(
  change: string,
  decision: {
    readonly lanes?: readonly LaneParityLane[]
    readonly overlap?: { readonly left: LaneParityLane; readonly right: LaneParityLane }
  },
  headings: readonly TaskLaneView[],
  tasks: readonly NumberedTaskLine[],
  options: {
    readonly blocked: readonly string[]
    readonly heldTail: string | undefined
    readonly leadRoot: string
    readonly sessionCwd: string
    readonly runGit: GitRunner
  },
): Promise<string> {
  const overlap = decision.overlap
  if (overlap !== undefined) {
    // Workspace-owned paths render relative so the lead can tell the scopes
    // apart; anything outside the workspace stays redacted.
    const leadRelative = (path: string): string => {
      const root = resolve(options.leadRoot)
      const full = isAbsolute(path) ? resolve(path) : resolve(root, path)
      const rel = relative(root, full).replaceAll('\\', '/')
      const folded = process.platform === 'win32' ? rel.toLowerCase() : rel
      // A scope outside the lead root is never printed: it could expose a
      // sibling directory or a machine path.
      if (rel === '') return '.'
      if (folded.startsWith('..') || /^[A-Za-z]:/u.test(rel)) return '[path]'
      return rel
    }
    const left = overlap.left.owned.map(leadRelative).join(', ')
    const right = overlap.right.owned.map(leadRelative).join(', ')
    return redactLanePaths(
      `rule "lane-assignment": the headings "${overlap.left.title}" and "${overlap.right.title}" overlap in change "${change}" (${left} vs ${right}); overlapping writes are not parallel work. Merge them into one heading (a shared resource: does not resolve overlapping writes) before dispatching a worker.`,
    )
  }
  const lines = [
    `rule "lane-assignment": lane assignment is missing in change "${change}": ${String(decision.lanes?.length ?? 0)} unassigned non-serial lane(s) with owned paths and unchecked tasks; this turn ticked a task or changed implementation files, and no live tagged worker covers them.`,
    'commit the current worktree first, because a new checkout only sees commits; the :/ and :(top) pathspecs keep both commands anchored to the repository root:',
    `  git add -A :/; git add -f ":(top)openspec/changes/${change}"; git commit --allow-empty -m "lane checkpoint before fan-out"`,
  ]
  const blocked = new Set(options.blocked)
  const actionable = (decision.lanes ?? []).map((lane) => {
    const heading = headings.find((entry) => entry.title === lane.title)
    return { lane, heading }
  })
  for (const { lane, heading } of actionable) {
    const shared =
      heading === undefined
        ? []
        : heading.resources
            .map((entry) => entry.replace(/^resource:/u, ''))
            .filter((resource) =>
              headings.some(
                (peer) =>
                  peer.n !== heading.n &&
                  peer.unchecked.length > 0 &&
                  peer.resources.includes(`resource:${resource}`) &&
                  !blocked.has(peer.title) &&
                  peer.title !== options.heldTail,
              ),
            )
    const rendered = await laneWorkerCall(change, lane, shared, options)
    if (rendered.checkout !== undefined) lines.push(`  ${rendered.checkout}`)
    lines.push(`  ${rendered.call}`)
    if (rendered.note !== undefined && heading !== undefined) {
      const nextNumber = heading.unchecked.at(0)
      const task = tasks.find((entry) => entry.number === nextNumber)
      if (task !== undefined) {
        lines.push(
          // The stable task id, not the task text: the steer never echoes an
          // absolute path a task line might carry.
          `  workflows { action: "note", change: "${change}", task: "${task.id}", status: "in-progress", reason: "serial on ${rendered.note}" }`,
        )
      }
    }
  }
  return lines.join('\n')
}

/**
 * The owned lane-assignment gate. An assignment is a live tagged worker whose
 * fingerprint still matches the heading; a serial note decides a lane only when
 * another runnable lane names the same `resource:` entry. The gate fails open on
 * an unreadable plan, a plan without level-2 headings, and a lane without owned
 * paths, and reports exactly one remaining lane.
 */
export async function evaluateOwnedLaneGate(input: LaneGateInput): Promise<LaneGateDecision> {
  const plan = await readPlan(input.workspace, input.change)
  if (plan === undefined) {
    return {
      decision: 'allow',
      reason: 'the tasks.md plan is unreadable and the lane gate fails open',
    }
  }
  const lanes = taskLanes(plan)
  if (lanes.length === 0) {
    return { decision: 'allow', reason: 'the plan has no level-2 lane headings' }
  }
  const tasks = numberedTasks(plan)
  // Tick order, not plan order, selects the current lane: a later tick wins.
  const tickIds: string[] = []
  for (const id of [
    ...newlyCheckedTaskIds(input.calls, input.workspace, input.change, input.turn),
    ...(input.retainedTicks ?? []),
  ]) {
    const existing = tickIds.indexOf(id)
    if (existing >= 0) tickIds.splice(existing, 1)
    tickIds.push(id)
  }
  const ticked = tickIds
    .map((taskId) => tasks.find((task) => task.id === taskId)?.number)
    .filter((number): number is string => number !== undefined)
  const assigned = new Set<string>()
  for (const assignment of input.assignments ?? []) {
    if (assignment.change !== undefined && assignment.change !== input.change) continue
    const lane = lanes.find((entry) => entry.title === assignment.laneKey)
    if (lane === undefined || lane.unchecked.length === 0) continue
    if (laneFingerprint(input.change, lane) !== assignment.fingerprint) continue
    // A heading that moved in the plan has a new positional tag: its old
    // worker must not satisfy the lane at the new position.
    if (
      assignment.planTag !== undefined &&
      assignment.planTag !== `${input.change}#${String(lane.n)}`
    ) {
      continue
    }
    assigned.add(lane.title)
  }
  const note = await readProgressNote(input.workspace, input.change)
  const evidence = await lanePlanEvidence(
    input.workspace,
    input.change,
    input.session,
    input.turn,
    note,
    input.checkpointRoot ?? input.workspace,
  )
  // An idle turn owns no dispatch: decide it before resolving checkout paths.
  if (ticked.length === 0 && !input.codeChanged) {
    return {
      decision: 'allow',
      reason: 'the turn ticked no task and changed no implementation file',
    }
  }
  // The root is needed before the overlap check so mixed absolute and relative
  // spellings of one file compare as the same scope.
  const resolved =
    input.leadRoot !== undefined && input.sessionCwd !== undefined
      ? { leadRoot: input.leadRoot, sessionCwd: input.sessionCwd }
      : input.resolvePaths === undefined
        ? { leadRoot: input.workspace, sessionCwd: input.workspace }
        : await input.resolvePaths()
  const decision = evaluateLaneParity({
    plan,
    ticked,
    assigned: [...assigned],
    implementationChanged: input.codeChanged,
    current: evidence.current,
    blocked: evidence.blocked,
    serial: evidence.serial,
    workspace: resolved.leadRoot,
  })
  if (decision.decision === 'allow') return decision
  return {
    decision: 'refuse',
    reason: decision.reason,
    steer: await laneAssignmentSteer(input.change, decision, lanes, tasks, {
      blocked: evidence.blocked,
      heldTail: heldSerialTail(lanes)?.title,
      leadRoot: resolved.leadRoot,
      sessionCwd: resolved.sessionCwd,
      runGit: input.runGit ?? defaultGit,
    }),
    ...(decision.lanes === undefined ? {} : { lanes: decision.lanes }),
  }
}

export interface GoalGuardInput {
  readonly workspace: string
  readonly definitions: readonly Definition[]
  readonly exec: { readonly name: string; readonly arguments?: unknown }
}

/**
 * The goal-complete guard: completing a goal is refused while an active change
 * has a checked task without a portable task-review PASS. The check is the same
 * portable-approval coverage the archive gate uses.
 */
export async function goalCompletionRefusal(input: GoalGuardInput): Promise<string | undefined> {
  if (input.exec.name !== 'update_goal') return undefined
  if (!isRecord(input.exec.arguments) || input.exec.arguments.action !== 'complete') {
    return undefined
  }
  if (!input.definitions.some((definition) => definition.id === 'task-review')) return undefined
  let names: string[]
  try {
    names = await readdir(join(input.workspace, 'openspec', 'changes'))
  } catch {
    return undefined
  }
  const gaps: string[] = []
  for (const name of names) {
    if (!/^[a-z0-9][a-z0-9-]*$/u.test(name) || name === 'archive') continue
    let markdown: string
    try {
      markdown = await readFile(
        join(input.workspace, 'openspec', 'changes', name, 'tasks.md'),
        'utf8',
      )
    } catch {
      return `goal completion refused: change "${name}" has no readable tasks.md; repair it or archive the change. The goal stays active.`
    }
    // A checked line the task parser cannot read is still an unapproved checked
    // task; the coverage below reports it instead of skipping the change.
    if (!/^\s*[-*+]\s*\[[xX]\]/mu.test(markdown)) continue
    const coverage = taskReviewCoverage(input.workspace, name)
    if (coverage.ok) continue
    gaps.push(
      `goal completion refused: change "${name}" is not approval-complete:`,
      ...coverage.gaps.map((gap) => `  ${gap}`),
    )
  }
  if (gaps.length === 0) return undefined
  gaps.push(
    'The goal stays active. Run the workflows review calls above and complete the goal again; to close the work instead, archive the change.',
  )
  return gaps.join('\n')
}
