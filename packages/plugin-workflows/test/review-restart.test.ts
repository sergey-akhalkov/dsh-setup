import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Definition } from '../src/host/definitions.ts'
import { localReviewRecordPath } from '../src/host/review.ts'
import {
  RESTART_SUPERSEDE_REASON,
  type RestartSupersedeDeps,
  readUnitReviewRecord,
  supersedeInterruptedReviews,
  unitReviewRecordState,
} from '../src/host/review-restart.ts'
import { createRun, setRunStatus, settleStep, type WorkflowRun } from '../src/host/runs.ts'
import { sectionRecordId } from '../src/host/tasks.ts'

/**
 * The restart cleanup's ordering: candidates are captured first, the run lock is
 * taken second, and the run is revalidated inside it. A resume that commits
 * between the capture and the lock must survive; an unchanged interrupted run is
 * settled cancelled with the restart reason and no record.
 */

const TASK_ID = 'aaaaaaaaaaaaaaaa'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

async function tempWorkspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'workflows-restart-'))
  roots.push(root)
  return root
}

function recordPath(): string {
  return localReviewRecordPath({
    definition: 'task-review',
    change: 'auth',
    scope: 'task',
    taskId: TASK_ID,
  })
}

function validRecord(): Record<string, unknown> {
  return {
    definition: 'task-review',
    rule: 'task-review',
    store: 'task-review',
    change: 'auth',
    phase: 'task',
    scope: 'task',
    taskId: TASK_ID,
    digest: 'a'.repeat(64),
    verdict: 'PASS',
    findings: [],
    target: { provider: 'codex-subagent' },
    time: '2026-11-28T00:00:00.000Z',
  }
}

function definition(gate: string): Definition {
  return {
    id: 'task-review',
    name: 'Task review',
    version: 1,
    settings: { gate },
    steps: [
      { id: 'review', executor: 'review', review: { scope: 'task', phase: 'task' } },
      { id: 'complete-review', executor: 'gate' },
    ],
  } as unknown as Definition
}

function interrupted(): WorkflowRun {
  return setRunStatus(
    createRun({
      definition: 'task-review',
      definitionVersion: 1,
      trigger: 'turn.stopping',
      session: 'session-2',
      workspace: '/workspace',
      context: { name: 'auth', taskId: TASK_ID },
      steps: ['review', 'complete-review'],
      now: 1_000,
      reviewKey: `review:auth:task:${TASK_ID}`,
    }),
    'interrupted',
    2_000,
    'the Host restarted while this run was unfinished',
  )
}

function sectionInterrupted(): WorkflowRun {
  const oldTask = 'bbbbbbbbbbbbbbbb'
  return setRunStatus(
    createRun({
      definition: 'task-review',
      definitionVersion: 1,
      trigger: 'turn.stopping',
      session: 'session-foreign',
      workspace: '/workspace',
      context: {
        name: 'auth',
        taskId: sectionRecordId('3'),
        section: '3',
        sectionTitle: '3. Contract',
        taskIds: [oldTask],
      },
      steps: ['review', 'complete-review'],
      now: 1_000,
      reviewKey: 'review:auth:section:3',
    }),
    'interrupted',
    2_000,
    'the Host restarted while this run was unfinished',
  )
}

interface Harness {
  readonly deps: RestartSupersedeDeps
  readonly writes: WorkflowRun[]
  current: WorkflowRun
}

function harness(
  run: WorkflowRun,
  gate = 'review',
  resume = false,
  definitions?: Definition[],
): Harness {
  const state: Harness = {
    current: run,
    writes: [],
    deps: {
      definitions: definitions ?? [definition(gate)],
      listRuns: async () => [state.current],
      readRun: async () => state.current,
      withRunLock: async (_runId, action) => {
        // The concurrent resume commits after candidate capture and before the
        // cleanup's lock body, which is exactly the ordering under test.
        if (resume) state.current = setRunStatus(state.current, 'running', 2_500)
        return action()
      },
      writeRun: async (settled) => {
        state.writes.push(settled)
      },
      now: () => 3_000,
    },
  }
  return state
}

/** A second task-scope review rule sharing the section key space. */
function foreignDefinition(): Definition {
  return {
    id: 'foreign-review',
    name: 'Foreign task review',
    version: 1,
    settings: { gate: 'review' },
    steps: [{ id: 'review', executor: 'review', review: { scope: 'task' } }],
  } as unknown as Definition
}

/** A whole-scope review definition whose phase and version name one generation. */
function wholeDefinition(phase: string, version: number): Definition {
  return {
    id: 'spec-review',
    name: 'Spec review',
    version,
    settings: { gate: 'review' },
    steps: [{ id: 'review', executor: 'review', review: { scope: 'whole', phase } }],
  } as unknown as Definition
}

function wholeInterrupted(reviewKey: string | undefined, phase: string): WorkflowRun {
  return setRunStatus(
    createRun({
      definition: 'spec-review',
      definitionVersion: 1,
      trigger: 'turn.stopping',
      session: 'session-2',
      workspace: '/workspace',
      context: { name: 'auth' },
      steps: ['review'],
      now: 1_000,
      ...(reviewKey === undefined ? {} : { reviewKey }),
    }),
    'interrupted',
    2_000,
    `the Host restarted while this ${phase} run was unfinished`,
  )
}

const INPUT = {
  change: 'auth',
  scope: 'task' as const,
  rule: 'task-review',
  store: 'task-review',
  definitionId: 'task-review',
  definitionVersion: 1,
  unitKey: `review:auth:task:${TASK_ID}`,
  taskIds: [TASK_ID],
  freshRunId: 'run-fresh',
}

describe('restart supersede', () => {
  it('keeps a run a resume claimed after the candidate capture', async () => {
    const run = interrupted()
    const state = harness(run, 'review', true)
    await supersedeInterruptedReviews(state.deps, INPUT)
    expect(state.writes).toEqual([])
    expect(state.current.status).toBe('running')
  })

  it('settles an unchanged interrupted run cancelled with the restart reason', async () => {
    const run = interrupted()
    const state = harness(run)
    await supersedeInterruptedReviews(state.deps, INPUT)
    expect(state.writes).toHaveLength(1)
    const settled = state.writes[0]
    expect(settled?.status).toBe('cancelled')
    expect(settled?.reason).toBe(RESTART_SUPERSEDE_REASON)
    expect(settled?.steps.find((step) => step.id === 'review')).toMatchObject({
      state: 'cancelled',
      reason: RESTART_SUPERSEDE_REASON,
    })
    // The settlement is pure: it carries no record evidence.
    expect(settled?.steps.find((step) => step.id === 'review')?.evidence).toBeUndefined()
  })

  it('settles a same-section predecessor whose covered tasks were entirely replaced', async () => {
    const state = harness(sectionInterrupted())
    // The fresh selection targets a task the predecessor never covered, but the
    // stable section key still names the same unit.
    await supersedeInterruptedReviews(state.deps, {
      ...INPUT,
      scope: 'task',
      unitKey: 'review:auth:section:3',
      taskIds: ['cccccccccccccccc'],
    })
    expect(state.writes).toHaveLength(1)
    expect(state.writes[0]?.status).toBe('cancelled')
    expect(state.writes[0]?.reason).toBe(RESTART_SUPERSEDE_REASON)
  })

  it('preserves a gated workflow that only shares the review identity', async () => {
    const run = interrupted()
    const state = harness(run, 'intake')
    await supersedeInterruptedReviews(state.deps, INPUT)
    expect(state.writes).toEqual([])
    expect(state.current.status).toBe('interrupted')
  })

  it('cancels an interrupted predecessor whose discarded-input step stayed blocked', async () => {
    // Recovery proves no verdict for a discarded-input ERROR and marks the run
    // interrupted, but the step can still carry its blocked classification. The
    // fresh-round cleanup must supersede that state instead of skipping it.
    const predecessor = settleStep(interrupted(), 'review', 'blocked', {
      at: 1_500,
      evidence: {
        kind: 'record',
        path: '.dsh/workflows/records/task-review/auth/tasks/bbbbbbbbbbbbbbbb.json',
        digest: 'a'.repeat(64),
      },
    })
    const state = harness(predecessor)
    await supersedeInterruptedReviews(state.deps, INPUT)
    expect(state.writes).toHaveLength(1)
    expect(state.writes[0]?.status).toBe('cancelled')
    expect(state.writes[0]?.reason).toBe(RESTART_SUPERSEDE_REASON)
  })

  it('cancels a same-rule predecessor across a definition version bump', async () => {
    const base = interrupted()
    // The predecessor stays at version 1; only the loaded definition and the
    // fresh round are version 2, so the cross-version branch is exercised.
    const recorded = {
      ...base,
      reviewKey: INPUT.unitKey,
      reviewRule: 'task-review',
      reviewStore: 'task-review',
    }
    const state = harness(recorded)
    await supersedeInterruptedReviews(state.deps, { ...INPUT, definitionVersion: 2 })
    expect(state.writes).toHaveLength(1)
    expect(state.writes[0]?.status).toBe('cancelled')
    // A recorded rule change is unverifiable across versions: preserve the run.
    const changed = harness({ ...recorded, reviewRule: 'other-review' })
    await supersedeInterruptedReviews(changed.deps, { ...INPUT, definitionVersion: 2 })
    expect(changed.writes).toEqual([])
    // A changed store alone is unverifiable too.
    const stored = harness({ ...recorded, reviewStore: 'release-review' })
    await supersedeInterruptedReviews(stored.deps, { ...INPUT, definitionVersion: 2 })
    expect(stored.writes).toEqual([])
    // The earlier build wrote the same identity inside the signed context: an
    // upgraded host still recognizes the predecessor.
    const priorFormat = harness({
      ...interrupted(),
      reviewKey: INPUT.unitKey,
      context: { ...base.context, reviewRule: 'task-review', reviewStore: 'task-review' },
    })
    await supersedeInterruptedReviews(priorFormat.deps, { ...INPUT, definitionVersion: 2 })
    expect(priorFormat.writes).toHaveLength(1)
  })

  it('keeps a predecessor of another definition version resumable', async () => {
    const run = interrupted()
    const state = harness(run)
    // A changed definition version may have carried another rule identity:
    // destructive cleanup is limited to the same version.
    await supersedeInterruptedReviews(state.deps, { ...INPUT, definitionVersion: 2 })
    expect(state.writes).toEqual([])
    expect(state.current.status).toBe('interrupted')
  })

  it('keeps a predecessor interrupted when the fresh round is stopped', async () => {
    const state = harness(interrupted())
    await supersedeInterruptedReviews(state.deps, { ...INPUT, cancelled: () => true })
    expect(state.writes).toEqual([])
    expect(state.current.status).toBe('interrupted')
  })

  it("keeps another rule's interrupted run resumable", async () => {
    const foreign = foreignDefinition()
    const run = setRunStatus(
      createRun({
        definition: 'foreign-review',
        definitionVersion: 1,
        trigger: 'turn.stopping',
        session: 'session-foreign',
        workspace: '/workspace',
        context: { name: 'auth', taskId: sectionRecordId('3'), section: '3', taskIds: [TASK_ID] },
        steps: ['review'],
        now: 1_000,
      }),
      'interrupted',
      2_000,
      'the Host restarted while this run was unfinished',
    )
    const state = harness(run, 'review', false, [definition('review'), foreign])
    await supersedeInterruptedReviews(state.deps, {
      ...INPUT,
      unitKey: 'review:auth:section:3',
      taskIds: [TASK_ID],
    })
    // The shared section key would cancel it, but another rule's verdict cannot
    // settle this unit, so its run stays resumable.
    expect(state.writes).toEqual([])
    expect(state.current.status).toBe('interrupted')
  })

  it('keeps an interrupted whole review of another phase', async () => {
    const state = harness(wholeInterrupted('review:auth:whole:spec', 'spec'), 'review', false, [
      wholeDefinition('integration', 2),
    ])
    await supersedeInterruptedReviews(state.deps, {
      change: 'auth',
      scope: 'whole',
      rule: 'spec-review',
      store: 'spec-review',
      definitionId: 'spec-review',
      definitionVersion: 2,
      unitKey: 'review:auth:whole:integration',
      taskIds: [],
      freshRunId: 'run-fresh',
    })
    // The captured key, not the loaded definition's phase, identifies the unit.
    expect(state.writes).toEqual([])
    expect(state.current.status).toBe('interrupted')
  })

  it('refuses to recompute an uncaptured whole key across a definition version', async () => {
    const state = harness(wholeInterrupted(undefined, 'spec'), 'review', false, [
      wholeDefinition('integration', 2),
    ])
    await supersedeInterruptedReviews(state.deps, {
      change: 'auth',
      scope: 'whole',
      rule: 'spec-review',
      store: 'spec-review',
      definitionId: 'spec-review',
      definitionVersion: 2,
      unitKey: 'review:auth:whole:integration',
      taskIds: [],
      freshRunId: 'run-fresh',
    })
    expect(state.writes).toEqual([])
    expect(state.current.status).toBe('interrupted')
  })

  it('keeps the old section run when one of its tasks moved to another section', async () => {
    // The predecessor's captured key names section 3; the fresh round is
    // section 4 and only overlaps by one moved task. The verifiable key is
    // final, so section 3's run must stay resumable for its remaining task.
    const state = harness(sectionInterrupted())
    await supersedeInterruptedReviews(state.deps, {
      ...INPUT,
      unitKey: 'review:auth:section:4',
      taskIds: ['bbbbbbbbbbbbbbbb'],
    })
    expect(state.writes).toEqual([])
    expect(state.current.status).toBe('interrupted')
  })

  it('cancels a same-version whole predecessor', async () => {
    const state = harness(wholeInterrupted('review:auth:whole:spec', 'spec'), 'review', false, [
      wholeDefinition('spec', 1),
    ])
    await supersedeInterruptedReviews(state.deps, {
      change: 'auth',
      scope: 'whole',
      rule: 'spec-review',
      store: 'spec-review',
      definitionId: 'spec-review',
      definitionVersion: 1,
      unitKey: 'review:auth:whole:spec',
      taskIds: [],
      freshRunId: 'run-fresh',
    })
    expect(state.writes).toHaveLength(1)
    expect(state.writes[0]?.status).toBe('cancelled')
  })
})

describe('recovery record reader', () => {
  const reviewDefinition = definition('review')
  const step = reviewDefinition.steps[0]
  if (step === undefined) throw new Error('test step missing')

  it('distinguishes an absent record from an unreadable one', async () => {
    const workspace = await tempWorkspace()
    const path = join(workspace, recordPath())
    await mkdir(join(path, '..'), { recursive: true })
    expect(
      (await unitReviewRecordState(workspace, reviewDefinition, step, 'auth', TASK_ID)).kind,
    ).toBe('absent')
    // A malformed file is not proof of an absent publisher: it must defer.
    await writeFile(path, '{ not json', 'utf8')
    expect(
      (await unitReviewRecordState(workspace, reviewDefinition, step, 'auth', TASK_ID)).kind,
    ).toBe('unreadable')
    // A present but non-file path is unreadable, not absent: only a confirmed
    // missing path is absence.
    await rm(path, { force: true })
    await mkdir(path)
    expect(
      (await unitReviewRecordState(workspace, reviewDefinition, step, 'auth', TASK_ID)).kind,
    ).toBe('unreadable')
    await rm(path, { recursive: true, force: true })
    // A valid record of another rule is foreign, not unreadable: a fresh start
    // for this rule may proceed.
    await writeFile(path, JSON.stringify({ ...validRecord(), rule: 'other-review' }), 'utf8')
    expect(
      (await unitReviewRecordState(workspace, reviewDefinition, step, 'auth', TASK_ID)).kind,
    ).toBe('foreign')
  })

  it('reads a record up to the shared publisher bound and rejects one above it', async () => {
    const workspace = await tempWorkspace()
    const path = join(workspace, recordPath())
    await mkdir(join(path, '..'), { recursive: true })
    // A 300 KiB record is below the publisher's own 4 MiB bound: recovery must
    // accept it as publication proof.
    await writeFile(path, `${JSON.stringify(validRecord())}${' '.repeat(300 * 1024)}`, 'utf8')
    expect(
      await readUnitReviewRecord(workspace, reviewDefinition, step, 'auth', TASK_ID),
    ).toBeDefined()
    // Above that bound the publisher cannot have accepted it.
    await writeFile(path, `${JSON.stringify(validRecord())}${' '.repeat(5 * 1024 * 1024)}`, 'utf8')
    expect(
      await readUnitReviewRecord(workspace, reviewDefinition, step, 'auth', TASK_ID),
    ).toBeUndefined()
  })

  it('rejects a record linked outside the workspace', async () => {
    const workspace = await tempWorkspace()
    const outside = await mkdtemp(join(tmpdir(), 'workflows-restart-outside-'))
    roots.push(outside)
    const outsideTasks = join(outside, 'tasks')
    await mkdir(outsideTasks, { recursive: true })
    await writeFile(join(outsideTasks, `${TASK_ID}.json`), JSON.stringify(validRecord()), 'utf8')
    const linked = join(workspace, '.dsh', 'workflows', 'records', 'task-review', 'auth', 'tasks')
    await mkdir(join(linked, '..'), { recursive: true })
    await symlink(outsideTasks, linked, process.platform === 'win32' ? 'junction' : 'dir')
    // The direct read this replaces followed the junction and returned the
    // record; the bounded reader keeps it outside the workspace.
    expect(
      await readUnitReviewRecord(workspace, reviewDefinition, step, 'auth', TASK_ID),
    ).toBeUndefined()
  })
})
