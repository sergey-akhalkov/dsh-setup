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
      trigger: 'turn.stopping',
      session: 'session-2',
      workspace: '/workspace',
      context: { name: 'auth', taskId: TASK_ID },
      steps: ['review', 'complete-review'],
      now: 1_000,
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

function harness(run: WorkflowRun, gate = 'review', resume = false): Harness {
  const state: Harness = {
    current: run,
    writes: [],
    deps: {
      definitions: [definition(gate)],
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

const INPUT = {
  change: 'auth',
  scope: 'task' as const,
  phase: 'task',
  rule: 'task-review',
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
})

describe('recovery record reader', () => {
  const reviewDefinition = definition('review')
  const step = reviewDefinition.steps[0]
  if (step === undefined) throw new Error('test step missing')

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
