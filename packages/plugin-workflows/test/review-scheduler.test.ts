import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Definition, validateDefinition } from '../src/host/definitions.ts'
import { currentSpecDigest } from '../src/host/evidence.ts'
import type { SubagentRunner } from '../src/host/executors.ts'
import { defaultGit } from '../src/host/git.ts'
import {
  portableApprovalPath,
  type ReviewRecord,
  type ReviewRunInput,
  type ReviewRunResult,
  readSettledReviewRound,
  resolveReviewers,
  reviewDigest,
  type SectionReview,
  sectionReviewDigest,
  settleStoredReviewRound,
  writeLocalReviewRecord,
  writePortableApproval,
} from '../src/host/review.ts'
import type { QueueLimits } from '../src/host/review-queue.ts'
import { ReviewScheduler, type ReviewSettlementStatus } from '../src/host/review-scheduler.ts'
import {
  createReviewSnapshot,
  discardReviewSnapshot,
  startSnapshotLease,
} from '../src/host/review-snapshot.ts'
import {
  createSettledReviewCache,
  discardSettledReview,
  mergeSettledReviews,
  type ReviewSettledEntry,
  settled,
  settledFromRecords,
} from '../src/host/review-status.ts'
import { createRun, type WorkflowRun } from '../src/host/runs.ts'
import { sectionRecordId } from '../src/host/tasks.ts'

/** A test-only OS-lock fault on one approval path; `undefined` passes through. */
const fsFaults = vi.hoisted(() => ({
  lockedApproval: undefined as { readonly suffix: string; readonly until: number } | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: (async (...args: Parameters<typeof actual.readFile>) => {
      const locked = fsFaults.lockedApproval
      const target = String(args[0]).replaceAll('\\', '/')
      if (locked !== undefined && target.endsWith(locked.suffix) && Date.now() < locked.until) {
        throw Object.assign(new Error('simulated approval lock'), { code: 'EBUSY' })
      }
      return actual.readFile(...args)
    }) as typeof actual.readFile,
  }
})

const roots: string[] = []

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'workflows-scheduler-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  fsFaults.lockedApproval = undefined
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

function definition(): Definition {
  return validateDefinition({
    v: 1,
    id: 'spec-review',
    name: 'Spec review',
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'active', dedupe: 'turn' },
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
      gate: 'review',
      gateIdentity: 'spec-review',
      legacy: { plugin: 'delegation-rules', signal: 'spec-review' },
    },
    steps: [
      {
        id: 'review',
        title: 'Review the whole spec',
        executor: 'review',
        review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase: 'spec' },
        evidence: {
          kind: 'record',
          rule: 'spec-review',
          change: '{name}',
          scope: 'whole',
          phase: 'spec',
          verdicts: ['PASS', 'ERROR'],
          digest: 'current',
          path: '.dsh/workflows/records/spec-review/{name}/spec.json',
        },
        next: 'end',
        blockTurnClose: true,
      },
    ],
  })
}

function reviewers() {
  const map = resolveReviewers({ codex: { provider: 'codex-subagent' } })
  const found = map.codex
  if (found === undefined) throw new Error('test reviewer missing')
  return { id: 'codex', ...found }
}

function fencedPASS(digest: string): string {
  return `Review.\n\n\`\`\`json\n${JSON.stringify({ digest, verdict: 'PASS', findings: [] })}\n\`\`\``
}

/** A workspace with one change, plus its current whole-spec digest. */
async function reviewWorkspace(): Promise<{ root: string; digest: string }> {
  const root = await workspace()
  const changeDir = join(root, 'openspec', 'changes', 'auth')
  await mkdir(changeDir, { recursive: true })
  await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
  const digest = await currentSpecDigest(root, 'auth')
  if (digest === undefined) throw new Error('test change digest missing')
  return { root, digest }
}

function runFor(def: Definition): WorkflowRun {
  return createRun({
    definition: def.id,
    trigger: 'turn.stopping',
    session: 'session-1',
    workspace: '/workspace',
    context: { name: 'auth' },
    steps: ['review'],
    now: 1_000,
  })
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition did not settle in time')
}

describe('review scheduler', () => {
  it('admits a review, settles the run in the background, and writes the record', async () => {
    const { root, digest } = await reviewWorkspace()
    await mkdir(join(root, '.dsh'), { recursive: true })
    const def = definition()
    const persisted: WorkflowRun[] = []
    const recorded: ReviewRunResult[] = []
    const scheduler = new ReviewScheduler(
      {
        enabled: true,
        concurrency: 1,
        maxQueued: 2,
        maxAttempts: 1,
        baseDelayMs: 0,
        maxDelayMs: 0,
        waitTimeoutMs: 10_000,
      },
      {
        persistRun: async (_workspace, run) => {
          persisted.push(run)
          return run
        },
        discardSnapshot: async () => undefined,
        onRecordedReview: (_workspace, result) => recorded.push(result),
      },
    )
    const runner: SubagentRunner = {
      run: async () => ({ childId: 'child-1', completed: true, text: fencedPASS(digest) }),
    }
    const run = runFor(def)
    const request = {
      run,
      definition: def,
      step: def.steps[0] as Definition['steps'][number],
      reviewer: reviewers(),
      runner,
      context: { workspace: root, values: { name: 'auth' } },
      change: 'auth',
      prepared: { specDigest: digest },
      timeoutMs: 5_000,
      session: 'session-1',
    }
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    await waitFor(async () => persisted.length === 1)
    expect(persisted[0]?.steps[0]?.state).toBe('done')
    const record = JSON.parse(
      await readFile(join(root, '.dsh/workflows/records/spec-review/auth/spec.json'), 'utf8'),
    ) as ReviewRecord
    expect(record.verdict).toBe('PASS')
    // The terminal record is exposed to the retained feed before queue
    // settlement bookkeeping, so a panel reader cannot miss it.
    expect(recorded).toHaveLength(1)
    expect(recorded[0]?.record?.verdict).toBe('PASS')
    scheduler.dispose()
  })

  it('reports the running assignment preview and the settled facts for the review panel', async () => {
    const { root, digest } = await reviewWorkspace()
    await mkdir(join(root, '.dsh'), { recursive: true })
    const def = definition()
    const statuses: ReviewSettlementStatus[] = []
    const scheduler = new ReviewScheduler(
      {
        enabled: true,
        concurrency: 1,
        maxQueued: 2,
        maxAttempts: 1,
        baseDelayMs: 0,
        maxDelayMs: 0,
        waitTimeoutMs: 10_000,
      },
      {
        persistRun: async (_workspace, run) => run,
        discardSnapshot: async () => undefined,
        onSettled: (status) => statuses.push(status),
      },
    )
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const runner: SubagentRunner = {
      run: async () => {
        await gate
        return { childId: 'child-1', completed: true, text: fencedPASS(digest) }
      },
    }
    const run = runFor(def)
    const request = {
      run,
      definition: def,
      step: def.steps[0] as Definition['steps'][number],
      reviewer: reviewers(),
      runner,
      context: { workspace: root, values: { name: 'auth' } },
      change: 'auth',
      prepared: { specDigest: digest },
      timeoutMs: 5_000,
      session: 'session-1',
      renderPrompt: () => 'THE FULL PROMPT',
    }
    await scheduler.enqueue({
      workspace: root,
      run,
      request,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    // The panel reads the assignment preview, not the full rendered instruction.
    await waitFor(async () => scheduler.previewFor(run.id)?.includes('Change: auth') === true)
    expect(scheduler.previewFor(run.id)).toContain('Rule: spec-review')
    expect(scheduler.previewFor(run.id)).toContain('Scope: whole')
    expect(scheduler.previewFor(run.id)).toContain('Attempt: 1')
    expect(scheduler.previewFor(run.id)).not.toContain('THE FULL PROMPT')
    release?.()
    await waitFor(async () => statuses.length === 1)
    expect(statuses[0]).toMatchObject({
      workspace: root,
      state: 'completed',
      verdict: 'PASS',
      findings: 0,
      classes: [],
      attempt: 1,
    })
    expect(statuses[0]?.run.id).toBe(run.id)
    expect(statuses[0]?.stepId).toBe('review')
    expect(typeof statuses[0]?.settledAt).toBe('number')
    // The preview window closes with the review.
    expect(statuses[0]).not.toHaveProperty('prompt')
    expect(scheduler.previewFor(run.id)).toBeUndefined()
    scheduler.dispose()
  })

  it('settles a PASS as discarded when fenced during the final queue write', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const statuses: ReviewSettlementStatus[] = []
    let releaseRunner: (() => void) | undefined
    const runnerGate = new Promise<void>((resolve) => {
      releaseRunner = resolve
    })
    let releasePersist: (() => void) | undefined
    const persistGate = new Promise<void>((resolve) => {
      releasePersist = resolve
    })
    let persistEntered: (() => void) | undefined
    const entered = new Promise<void>((resolve) => {
      persistEntered = resolve
    })
    let pause = false
    const scheduler = new ReviewScheduler(
      {
        enabled: true,
        concurrency: 1,
        maxQueued: 2,
        maxAttempts: 1,
        baseDelayMs: 0,
        maxDelayMs: 0,
        waitTimeoutMs: 10_000,
      },
      {
        persistRun: async (_workspace, run) => run,
        discardSnapshot: async () => undefined,
        // Arm the gate only once the PASS is published: the next queue write is
        // the final persistence, not the earlier running-state write.
        onRecordedReview: (_workspace, result) => {
          if (result.record?.verdict === 'PASS') pause = true
        },
        persistReviewAttempts: async () => {
          if (!pause) return
          pause = false
          persistEntered?.()
          await persistGate
        },
        onSettled: (status) => statuses.push(status),
      },
    )
    const runner: SubagentRunner = {
      run: async () => {
        releaseRunner?.()
        await runnerGate
        return { childId: 'child-1', completed: true, text: fencedPASS(digest) }
      },
    }
    const run = runFor(def)
    const request = {
      run,
      definition: def,
      step: def.steps[0] as Definition['steps'][number],
      reviewer: reviewers(),
      runner,
      context: { workspace: root, values: { name: 'auth' } },
      change: 'auth',
      prepared: { specDigest: digest },
      timeoutMs: 5_000,
      session: 'session-1',
      renderPrompt: () => 'THE FULL PROMPT',
    }
    await scheduler.enqueue({
      workspace: root,
      run,
      request,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    await entered
    scheduler.fence(run.id)
    releasePersist?.()
    await waitFor(async () => statuses.length === 1, 5_000)
    expect(statuses[0]).toMatchObject({ state: 'discarded', attempt: 1 })
    expect(statuses[0]).not.toHaveProperty('verdict')
    expect(statuses[0]).not.toHaveProperty('recordPath')
    scheduler.dispose()
  })

  it('dedupes a live identity while distinct identities start immediately', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let calls = 0
    const scheduler = new ReviewScheduler(
      // The retired limits are accepted and ignored: three distinct identities
      // start together despite concurrency 1 and maxQueued 1.
      {
        enabled: true,
        concurrency: 1,
        maxQueued: 1,
        maxAttempts: 1,
        baseDelayMs: 0,
        maxDelayMs: 0,
        waitTimeoutMs: 10_000,
      },
      {
        persistRun: async (_workspace, run) => run,
        discardSnapshot: async () => undefined,
      },
    )
    const runner: SubagentRunner = {
      run: async () => {
        calls += 1
        await gate
        return { childId: 'child-1', completed: true, text: fencedPASS(digest) }
      },
    }
    const run = runFor(def)
    const request = {
      run,
      definition: def,
      step: def.steps[0] as Definition['steps'][number],
      reviewer: reviewers(),
      runner,
      context: { workspace: root, values: { name: 'auth' } },
      change: 'auth',
      prepared: { specDigest: digest },
      timeoutMs: 5_000,
      session: 'session-1',
    }
    const first = await scheduler.enqueue({
      workspace: root,
      run,
      request,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(first.kind).toBe('accepted')
    const duplicate = await scheduler.enqueue({
      workspace: root,
      run,
      request,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(duplicate.kind).toBe('duplicate')
    for (const [index, change] of ['other', 'third'].entries()) {
      const otherRun = createRun({
        definition: def.id,
        trigger: 'turn.stopping',
        session: `session-${String(index + 2)}`,
        workspace: '/workspace',
        context: { name: change },
        steps: ['review'],
        now: 1_000,
      })
      const admission = await scheduler.enqueue({
        workspace: root,
        run: otherRun,
        request: {
          ...request,
          run: otherRun,
          context: { workspace: root, values: { name: change } },
          change,
        },
        rule: 'spec-review',
        change,
        digest,
      })
      expect(admission).toEqual({ kind: 'accepted', phase: 'running' })
    }
    // Every distinct identity started; no admission was queued or refused.
    expect(calls).toBe(3)
    expect(scheduler.summary()).toMatchObject({ active: 3 })
    release?.()
    await waitFor(async () => scheduler.summary().active === 0)
    scheduler.dispose()
  })

  it('reports a live section run as covering each of its recorded tasks', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = focusedTaskDefinition()
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const scheduler = new ReviewScheduler(
      {
        enabled: true,
        concurrency: 1,
        maxQueued: 2,
        maxAttempts: 1,
        baseDelayMs: 0,
        maxDelayMs: 0,
        waitTimeoutMs: 10_000,
      },
      {
        persistRun: async (_workspace, run) => run,
        discardSnapshot: async () => undefined,
      },
    )
    const section: SectionReview = {
      key: '1',
      title: '1. Engine',
      recordId: sectionRecordId('1'),
      covered: [
        { id: 'a'.repeat(16), number: '1.1', text: 'First task' },
        { id: 'b'.repeat(16), number: '1.2', text: 'Second task' },
      ],
      unchecked: [],
    }
    const run = createRun({
      definition: def.id,
      trigger: 'fs.change',
      session: 'session-1',
      workspace: root,
      context: {
        name: 'auth',
        taskId: section.recordId,
        section: section.key,
        sectionTitle: section.title,
        taskIds: section.covered.map((task) => task.id),
      },
      steps: ['review'],
      now: 1_000,
    })
    const digestOf = sectionReviewDigest(section, digest)
    const request: ReviewRunInput = {
      run,
      definition: def,
      step: def.steps[0] as Definition['steps'][number],
      reviewer: reviewers(),
      runner: {
        run: async () => {
          await gate
          return { childId: 'child-1', completed: true, text: fencedPASS(digestOf) }
        },
      },
      context: { workspace: root, values: { name: 'auth' } },
      change: 'auth',
      prepared: { specDigest: digest, section },
      timeoutMs: 5_000,
      session: 'session-1',
    }
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request,
      rule: 'task-review',
      change: 'auth',
      taskId: section.recordId,
      digest: digestOf,
    })
    expect(admission.kind).toBe('accepted')
    // A per-task request for a covered task is not a new review identity, but
    // the coverage check sees the section run already reviewing it.
    expect(scheduler.liveCovering(root, 'auth', [section.covered[0]?.id as string])?.id).toBe(
      run.id,
    )
    expect(scheduler.liveCovering(root, 'auth', ['f'.repeat(16)])).toBeUndefined()
    expect(
      scheduler.liveCovering(root, 'other', [section.covered[0]?.id as string]),
    ).toBeUndefined()
    release?.()
    await waitFor(async () => scheduler.summary().active === 0)
    scheduler.dispose()
  })

  it('prefers a same-definition admission over a foreign intersecting one', async () => {
    const { root, digest } = await reviewWorkspace()
    const definition = focusedTaskDefinition()
    const foreign = { ...definition, id: 'foreign-review' } as Definition
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const scheduler = new ReviewScheduler(
      {
        enabled: true,
        concurrency: 2,
        maxQueued: 2,
        maxAttempts: 1,
        baseDelayMs: 0,
        maxDelayMs: 0,
        waitTimeoutMs: 10_000,
      },
      {
        persistRun: async (_workspace, run) => run,
        discardSnapshot: async () => undefined,
      },
    )
    const taskA = 'a'.repeat(16)
    const taskB = 'b'.repeat(16)
    const enqueueFor = async (
      entryDefinition: Definition,
      taskId: string,
      order: number,
    ): Promise<string> => {
      const run = createRun({
        definition: entryDefinition.id,
        trigger: 'fs.change',
        session: 'session-1',
        workspace: root,
        context: { name: 'auth', taskId },
        steps: ['review'],
        now: 1_000 + order,
      })
      const request: ReviewRunInput = {
        run,
        definition: entryDefinition,
        step: entryDefinition.steps[0] as Definition['steps'][number],
        reviewer: reviewers(),
        runner: {
          run: async () => {
            await gate
            return { childId: `child-${String(order)}`, completed: true, text: fencedPASS(digest) }
          },
        },
        context: { workspace: root, values: { name: 'auth' } },
        change: 'auth',
        task: { id: taskId, text: 'Task' },
        prepared: { specDigest: digest },
        timeoutMs: 5_000,
        session: 'session-1',
      }
      const admission = await scheduler.enqueue({
        workspace: root,
        run,
        request,
        rule: 'task-review',
        change: 'auth',
        taskId,
        digest,
      })
      expect(admission.kind).toBe('accepted')
      return run.id
    }
    // The foreign reviewer is admitted first; a same-definition reviewer on the
    // other task must still be found for the refreshed section's overlap check.
    const foreignId = await enqueueFor(foreign, taskA, 1)
    const ownId = await enqueueFor(definition, taskB, 2)
    expect(scheduler.liveCovering(root, 'auth', [taskA, taskB])?.id).toBe(foreignId)
    expect(scheduler.liveCovering(root, 'auth', [taskA, taskB], definition.id)?.id).toBe(ownId)
    release?.()
    await waitFor(async () => scheduler.summary().active === 0)
    scheduler.dispose()
  })

  it('refuses a task review covered by an already-admitted section review', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = focusedTaskDefinition()
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const discards: Array<{ key: string; owner?: string }> = []
    const scheduler = new ReviewScheduler(
      {
        enabled: true,
        concurrency: 2,
        maxQueued: 2,
        maxAttempts: 1,
        baseDelayMs: 0,
        maxDelayMs: 0,
        waitTimeoutMs: 10_000,
      },
      {
        persistRun: async (_workspace, run) => run,
        // The real cleanup: an owner-bearing lease is removed only by a discard
        // that names the lease's own run.
        discardSnapshot: async (workspace, key, owner) => {
          discards.push({ key, owner })
          await discardReviewSnapshot(workspace, key, defaultGit, undefined, owner)
        },
      },
    )
    const [firstTask, secondTask] = ['a'.repeat(16), 'b'.repeat(16)]
    const section: SectionReview = {
      key: '1',
      title: '1. Engine',
      recordId: sectionRecordId('1'),
      covered: [
        { id: firstTask, number: '1.1', text: 'First task' },
        { id: secondTask, number: '1.2', text: 'Second task' },
      ],
      unchecked: [],
    }
    const sectionRun = createRun({
      definition: def.id,
      trigger: 'fs.change',
      session: 'session-1',
      workspace: root,
      context: {
        name: 'auth',
        taskId: section.recordId,
        section: section.key,
        sectionTitle: section.title,
        taskIds: section.covered.map((task) => task.id),
      },
      steps: ['review'],
      now: 1_000,
    })
    const snapshotsDir = join(root, '.dsh', 'workflows', 'snapshots')
    const sectionCheckout = join(snapshotsDir, sectionRun.id)
    await mkdir(sectionCheckout, { recursive: true })
    await writeFile(join(sectionCheckout, 'section.txt'), 'section\n', 'utf8')
    await startSnapshotLease(root, sectionRun.id, 10, sectionRun.id)
    const sectionDigest = sectionReviewDigest(section, digest)
    const sectionAdmission = await scheduler.enqueue({
      workspace: root,
      run: sectionRun,
      request: {
        run: sectionRun,
        definition: def,
        step: def.steps[0] as Definition['steps'][number],
        reviewer: reviewers(),
        runner: {
          run: async () => {
            await gate
            return { childId: 'child-1', completed: true, text: fencedPASS(sectionDigest) }
          },
        },
        context: { workspace: root, values: { name: 'auth' } },
        change: 'auth',
        prepared: { specDigest: digest, section },
        timeoutMs: 5_000,
        session: 'session-1',
      },
      rule: 'task-review',
      change: 'auth',
      taskId: section.recordId,
      digest: sectionDigest,
    })
    expect(sectionAdmission.kind).toBe('accepted')
    // The section already reviews the first task; a per-task admission for it
    // must not start a second reviewer.
    const taskRun = createRun({
      definition: def.id,
      trigger: 'fs.change',
      session: 'session-2',
      workspace: root,
      context: { name: 'auth', taskId: firstTask },
      steps: ['review'],
      now: 1_100,
    })
    // The rejected admission prepared its own checkout and owner-bearing lease
    // at its own stable path; the incumbent's checkout is a different path.
    const rejectedCheckout = join(snapshotsDir, taskRun.id)
    await mkdir(rejectedCheckout, { recursive: true })
    await writeFile(join(rejectedCheckout, 'task.txt'), 'task\n', 'utf8')
    await startSnapshotLease(root, taskRun.id, 10, taskRun.id)
    const duplicate = await scheduler.enqueue({
      workspace: root,
      run: taskRun,
      request: {
        run: taskRun,
        definition: def,
        step: def.steps[0] as Definition['steps'][number],
        reviewer: reviewers(),
        runner: {
          run: async () => {
            await gate
            return {
              childId: 'child-2',
              completed: true,
              text: fencedPASS(reviewDigest({ scope: 'task', specDigest: digest })),
            }
          },
        },
        context: { workspace: root, values: { name: 'auth', taskId: firstTask } },
        change: 'auth',
        task: { id: firstTask, number: '1.1', text: 'First task' },
        prepared: { specDigest: digest },
        timeoutMs: 5_000,
        session: 'session-1',
      },
      rule: 'task-review',
      change: 'auth',
      taskId: firstTask,
      digest: reviewDigest({ scope: 'task', specDigest: digest }),
    })
    expect(duplicate).toEqual({ kind: 'duplicate', runId: sectionRun.id })
    // The rejected admission's own checkout and lease are removed by a discard
    // that names the rejected run, and its renewal stops.
    await waitFor(
      async () => !existsSync(rejectedCheckout) && !existsSync(`${rejectedCheckout}.lease`),
    )
    expect(discards).toContainEqual({ key: taskRun.id, owner: taskRun.id })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(existsSync(`${rejectedCheckout}.lease`)).toBe(false)
    // The incumbent's checkout stays intact.
    expect(await readFile(join(sectionCheckout, 'section.txt'), 'utf8')).toBe('section\n')
    expect(existsSync(`${sectionCheckout}.lease`)).toBe(true)
    expect(scheduler.summary().active).toBe(1)
    release?.()
    await waitFor(async () => scheduler.summary().active === 0)
    scheduler.dispose()
  })

  it('cancels a queued review when its run is fenced before it starts', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const persisted: WorkflowRun[] = []
    let releaseActive: (() => void) | undefined
    const activeGate = new Promise<void>((resolve) => {
      releaseActive = resolve
    })
    let activeRunCalls = 0
    const fencedRunCalls: string[] = []
    const scheduler = new ReviewScheduler(
      {
        enabled: true,
        concurrency: 1,
        maxQueued: 2,
        maxAttempts: 1,
        baseDelayMs: 0,
        maxDelayMs: 0,
        waitTimeoutMs: 10_000,
      },
      {
        persistRun: async (_workspace, run) => {
          persisted.push(run)
          return run
        },
        discardSnapshot: async () => undefined,
      },
    )
    const activeRunner: SubagentRunner = {
      run: async () => {
        activeRunCalls += 1
        await activeGate
        return { childId: 'child-1', completed: true, text: fencedPASS(digest) }
      },
    }
    const activeRun = runFor(def)
    const request = {
      run: activeRun,
      definition: def,
      step: def.steps[0] as Definition['steps'][number],
      reviewer: reviewers(),
      runner: activeRunner,
      context: { workspace: root, values: { name: 'auth' } },
      change: 'auth',
      prepared: { specDigest: digest },
      timeoutMs: 5_000,
      session: 'session-1',
    }
    const active = await scheduler.enqueue({
      workspace: root,
      run: activeRun,
      request,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(active.kind).toBe('accepted')
    const fencedRun = createRun({
      definition: def.id,
      trigger: 'turn.stopping',
      session: 'session-2',
      workspace: '/workspace',
      context: { name: 'auth' },
      steps: ['review'],
      now: 2_000,
    })
    const fencedDigest = 'b'.repeat(64)
    const queued = await scheduler.enqueue({
      workspace: root,
      run: fencedRun,
      request: {
        ...request,
        run: fencedRun,
        runner: {
          run: async () => {
            fencedRunCalls.push('started')
            return { childId: 'child-2', completed: true, text: fencedPASS(fencedDigest) }
          },
        },
        prepared: { specDigest: fencedDigest },
        session: 'session-2',
      },
      rule: 'spec-review',
      change: 'auth',
      digest: fencedDigest,
    })
    expect(queued).toEqual({ kind: 'accepted', phase: 'queued' })
    scheduler.fence(fencedRun.id)
    await waitFor(async () => scheduler.liveRunById(fencedRun.id) === undefined)
    expect(fencedRunCalls).toEqual([])
    expect(persisted.some((run) => run.id === fencedRun.id)).toBe(false)
    releaseActive?.()
    await waitFor(async () => persisted.length === 1)
    expect(persisted[0]?.id).toBe(activeRun.id)
    expect(activeRunCalls).toBe(1)
    scheduler.dispose()
  })
})

it('retries a transient review start before settling', async () => {
  const { root, digest } = await reviewWorkspace()
  const def = definition()
  let calls = 0
  const persisted: WorkflowRun[] = []
  const attemptsSeen: Array<[number, string | undefined]> = []
  const scheduler = new ReviewScheduler(
    {
      enabled: true,
      concurrency: 1,
      maxQueued: 2,
      maxAttempts: 2,
      baseDelayMs: 0,
      maxDelayMs: 0,
      waitTimeoutMs: 10_000,
    },
    {
      persistRun: async (_workspace, run) => {
        persisted.push(run)
        return run
      },
      discardSnapshot: async () => undefined,
      persistReviewAttempts: async (_workspace, _runId, _stepId, attempts, failureClass) => {
        attemptsSeen.push([attempts, failureClass])
      },
    },
  )
  const runner: SubagentRunner = {
    run: async () => {
      calls += 1
      if (calls === 1) throw new Error('active child limit reached')
      return { childId: 'child-1', completed: true, text: fencedPASS(digest) }
    },
  }
  const run = runFor(def)
  const request = {
    run,
    definition: def,
    step: def.steps[0] as Definition['steps'][number],
    reviewer: reviewers(),
    runner,
    context: { workspace: root, values: { name: 'auth' } },
    change: 'auth',
    prepared: { specDigest: digest },
    timeoutMs: 5_000,
    session: 'session-1',
  }
  await scheduler.enqueue({
    workspace: root,
    run,
    request,
    rule: 'spec-review',
    change: 'auth',
    digest,
  })
  await waitFor(async () => persisted.length === 1)
  expect(calls).toBe(2)
  expect(persisted[0]?.steps[0]?.state).toBe('done')
  // The retry's attempt facts reach the host while it is active, and the settled
  // record carries the final attempt count.
  expect(attemptsSeen.some(([count]) => count === 1)).toBe(true)
  expect(attemptsSeen.some(([, failureClass]) => failureClass === 'child-limit')).toBe(true)
  expect(attemptsSeen.at(-1)?.[0]).toBe(2)
  const record = JSON.parse(
    await readFile(
      join(root, '.dsh', 'workflows', 'records', 'spec-review', 'auth', 'spec.json'),
      'utf8',
    ),
  ) as Record<string, unknown>
  expect(record.attempts).toBe(2)
  scheduler.dispose()
})

it('reads the live timeout when a retry attempt starts', async () => {
  const { root, digest } = await reviewWorkspace()
  let calls = 0
  let reads = 0
  const persisted: WorkflowRun[] = []
  const scheduler = new ReviewScheduler(
    limitsFor({ maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 20 }),
    {
      // The first attempt uses the admitted timeout; the retry must re-read it.
      readTimeoutMs: () => {
        reads += 1
        return reads === 1 ? 5_000 : 25
      },
      persistRun: async (_workspace, run) => {
        persisted.push(run)
        return run
      },
      discardSnapshot: async () => undefined,
    },
  )
  const runner: SubagentRunner = {
    run: async () => {
      calls += 1
      if (calls === 1) throw new Error('active child limit reached')
      return new Promise<never>(() => undefined)
    },
  }
  const request = requestFor(root, digest, { runner })
  await scheduler.enqueue({
    workspace: root,
    run: request.run,
    request,
    rule: 'spec-review',
    change: 'auth',
    digest,
  })
  await waitFor(async () => persisted.length === 1, 1_500)
  const record = JSON.parse(await readFile(recordPath(root), 'utf8')) as ReviewRecord
  expect(record.attempts).toBe(2)
  expect(record.error).toMatch(/timed out/u)
  expect(reads).toBe(2)
  scheduler.dispose()
})

it('settles the latest attempt failure after the budget drops in retry-wait', async () => {
  const { root, digest } = await reviewWorkspace()
  let calls = 0
  const attemptsSeen: Array<[number, string | undefined]> = []
  const limits = limitsFor({ maxAttempts: 3, baseDelayMs: 120, maxDelayMs: 120 })
  const scheduler = new ReviewScheduler(limits, {
    persistRun: async (_workspace, run) => run,
    discardSnapshot: async () => undefined,
    persistReviewAttempts: async (_workspace, _runId, _stepId, attempts, failureClass) => {
      attemptsSeen.push([attempts, failureClass])
    },
  })
  const runner: SubagentRunner = {
    run: async () => {
      calls += 1
      throw new Error(
        calls === 1
          ? 'active child limit reached'
          : 'the review timed out after the configured review timeout',
      )
    },
  }
  const request = requestFor(root, digest, { runner })
  await scheduler.enqueue({
    workspace: root,
    run: request.run,
    request,
    rule: 'spec-review',
    change: 'auth',
    digest,
  })
  // Two different failures: a transient start failure, then an in-run timeout.
  await waitFor(
    async () => attemptsSeen.some(([count, kind]) => count === 2 && kind === 'timeout'),
    5_000,
  )
  limits.maxAttempts = 2
  await waitFor(
    async () => (await readFile(recordPath(root), 'utf8').catch(() => '')) !== '',
    5_000,
  )
  const record = JSON.parse(await readFile(recordPath(root), 'utf8')) as ReviewRecord
  expect(record.attempts).toBe(2)
  expect(record.failureClass).toBe('timeout')
  expect(String(record.error)).toMatch(/timed out/u)
  expect(String(record.error)).not.toMatch(/child limit/u)
  scheduler.dispose()
})

it('reports the live run before a snapshot and clears it after settle', async () => {
  const { root, digest } = await reviewWorkspace()
  const def = definition()
  const persisted: WorkflowRun[] = []
  const scheduler = new ReviewScheduler(
    {
      enabled: true,
      concurrency: 1,
      maxQueued: 2,
      maxAttempts: 2,
      baseDelayMs: 0,
      maxDelayMs: 0,
      waitTimeoutMs: 10_000,
    },
    {
      persistRun: async (_workspace, run) => {
        persisted.push(run)
        return run
      },
      discardSnapshot: async () => undefined,
    },
  )
  const runner: SubagentRunner = {
    run: async () => ({ childId: 'child-1', completed: true, text: fencedPASS(digest) }),
  }
  const run = runFor(def)
  const request = {
    run,
    definition: def,
    step: def.steps[0] as Definition['steps'][number],
    reviewer: reviewers(),
    runner,
    context: { workspace: root, values: { name: 'auth' } },
    change: 'auth',
    prepared: { specDigest: digest },
    timeoutMs: 5_000,
    session: 'session-1',
  }
  await scheduler.enqueue({
    workspace: root,
    run,
    request,
    rule: 'spec-review',
    change: 'auth',
    digest,
  })
  const identity = { workspace: root, rule: 'spec-review', change: 'auth' }
  expect(scheduler.liveRun(identity)?.id).toBe(run.id)
  await waitFor(async () => persisted.length === 1)
  expect(scheduler.liveRun(identity)).toBeUndefined()
  scheduler.dispose()
})

it('stops transient retries at maxAttempts', async () => {
  const { root, digest } = await reviewWorkspace()
  const def = definition()
  let calls = 0
  const persisted: WorkflowRun[] = []
  const scheduler = new ReviewScheduler(
    {
      enabled: true,
      concurrency: 1,
      maxQueued: 2,
      maxAttempts: 1,
      baseDelayMs: 0,
      maxDelayMs: 0,
      waitTimeoutMs: 10_000,
    },
    {
      persistRun: async (_workspace, run) => {
        persisted.push(run)
        return run
      },
      discardSnapshot: async () => undefined,
    },
  )
  const runner: SubagentRunner = {
    run: async () => {
      calls += 1
      throw new Error('active child limit reached')
    },
  }
  const run = runFor(def)
  const request = {
    run,
    definition: def,
    step: def.steps[0] as Definition['steps'][number],
    reviewer: reviewers(),
    runner,
    context: { workspace: root, values: { name: 'auth' } },
    change: 'auth',
    prepared: { specDigest: digest },
    timeoutMs: 5_000,
    session: 'session-1',
  }
  await scheduler.enqueue({
    workspace: root,
    run,
    request,
    rule: 'spec-review',
    change: 'auth',
    digest,
  })
  await waitFor(async () => persisted.length === 1)
  expect(calls).toBe(1)
  scheduler.dispose()
})

it('rechecks the live guard after teardown and refuses a PASS', async () => {
  const { root, digest } = await reviewWorkspace()
  const def = definition()
  let changed = false
  const persisted: WorkflowRun[] = []
  const scheduler = new ReviewScheduler(
    {
      enabled: true,
      concurrency: 1,
      maxQueued: 2,
      maxAttempts: 1,
      baseDelayMs: 0,
      maxDelayMs: 0,
      waitTimeoutMs: 10_000,
    },
    {
      persistRun: async (_workspace, run) => {
        persisted.push(run)
        return run
      },
      discardSnapshot: async () => undefined,
    },
  )
  const runner: SubagentRunner = {
    run: async () => ({ childId: 'child-1', completed: true, text: fencedPASS(digest) }),
    waitForTeardown: async () => {
      changed = true
    },
  }
  const run = runFor(def)
  const request = {
    run,
    definition: def,
    step: def.steps[0] as Definition['steps'][number],
    reviewer: reviewers(),
    runner,
    context: { workspace: root, values: { name: 'auth' } },
    change: 'auth',
    prepared: {
      specDigest: digest,
      liveGuard: async () => (changed ? 'changed: src/engine.ts' : undefined),
    },
    timeoutMs: 5_000,
    session: 'session-1',
  }
  await scheduler.enqueue({
    workspace: root,
    run,
    request,
    rule: 'spec-review',
    change: 'auth',
    digest,
  })
  await waitFor(async () => persisted.length === 1)
  const record = JSON.parse(
    await readFile(join(root, '.dsh/workflows/records/spec-review/auth/spec.json'), 'utf8'),
  ) as ReviewRecord
  expect(record.verdict).toBe('ERROR')
  scheduler.dispose()
})

it('admits distinct whole-scope phases separately', async () => {
  const { root, digest } = await reviewWorkspace()
  const def = definition()
  const persisted: WorkflowRun[] = []
  const scheduler = new ReviewScheduler(
    {
      enabled: true,
      concurrency: 2,
      maxQueued: 2,
      maxAttempts: 1,
      baseDelayMs: 0,
      maxDelayMs: 0,
      waitTimeoutMs: 10_000,
    },
    {
      persistRun: async (_workspace, run) => {
        persisted.push(run)
        return run
      },
      discardSnapshot: async () => undefined,
    },
  )
  const runner: SubagentRunner = {
    run: async () => ({ childId: 'child-1', completed: true, text: fencedPASS(digest) }),
  }
  const requestFor = (run: WorkflowRun) => ({
    run,
    definition: def,
    step: def.steps[0] as Definition['steps'][number],
    reviewer: reviewers(),
    runner,
    context: { workspace: root, values: { name: 'auth' } },
    change: 'auth',
    prepared: { specDigest: digest },
    timeoutMs: 5_000,
    session: 'session-1',
  })
  const specRun = runFor(def)
  const integrationRun = runFor(def)
  await scheduler.enqueue({
    workspace: root,
    run: specRun,
    request: requestFor(specRun),
    rule: 'spec-review',
    change: 'auth',
    phase: 'spec',
    digest,
  })
  await scheduler.enqueue({
    workspace: root,
    run: integrationRun,
    request: requestFor(integrationRun),
    rule: 'spec-review',
    change: 'auth',
    phase: 'integration',
    digest,
  })
  await waitFor(async () => persisted.length === 2)
  expect(persisted.length).toBe(2)
  scheduler.dispose()
})
describe('review snapshot', () => {
  it('builds a frozen checkout, copies the change, and discards it', async () => {
    const root = await workspace()
    await writeFile(join(root, '.gitignore'), '.dsh/\n', 'utf8')
    await mkdir(join(root, 'openspec', 'changes', 'auth'), { recursive: true })
    await writeFile(
      join(root, 'openspec', 'changes', 'auth', 'proposal.md'),
      '# Proposal\n',
      'utf8',
    )
    await defaultGit(['init'], root)
    await defaultGit(['config', 'user.name', 'test'], root)
    await defaultGit(['config', 'user.email', 'test@localhost'], root)
    await defaultGit(['add', '-A'], root)
    await defaultGit(['commit', '-m', 'init'], root)
    const snapshot = await createReviewSnapshot(
      root,
      { dir: join(root, 'openspec', 'changes', 'auth') },
      'run-1',
      defaultGit,
      new AbortController().signal,
    )
    expect(snapshot).toBeDefined()
    if (snapshot === undefined) return
    expect(existsSync(join(snapshot.worktree, 'openspec', 'changes', 'auth', 'proposal.md'))).toBe(
      true,
    )
    expect(snapshot.specDigest).toHaveLength(64)
    await discardReviewSnapshot(root, 'run-1', defaultGit)
    expect(existsSync(snapshot.worktree)).toBe(false)
  })
})

function limitsFor(overrides: Partial<QueueLimits> = {}): QueueLimits {
  return {
    enabled: true,
    concurrency: 1,
    maxQueued: 2,
    maxAttempts: 1,
    baseDelayMs: 0,
    maxDelayMs: 0,
    waitTimeoutMs: 10_000,
    ...overrides,
  }
}

function requestFor(
  root: string,
  digest: string,
  overrides: Partial<ReviewRunInput> = {},
): ReviewRunInput {
  const def = definition()
  const base: ReviewRunInput = {
    run: runFor(def),
    definition: def,
    step: def.steps[0] as Definition['steps'][number],
    reviewer: reviewers(),
    runner: {
      run: async () => ({ childId: 'child-1', completed: true, text: fencedPASS(digest) }),
    },
    context: { workspace: root, values: { name: 'auth' } },
    change: 'auth',
    prepared: { specDigest: digest },
    timeoutMs: 5_000,
    session: 'session-1',
  }
  return { ...base, ...overrides }
}

function recordPath(root: string, change = 'auth'): string {
  return join(root, '.dsh/workflows/records/spec-review', change, 'spec.json')
}

describe('review scheduler retries and publication', () => {
  it('publishes nothing on an intermediate retry and only the settled verdict', async () => {
    const { root, digest } = await reviewWorkspace()
    await mkdir(join(root, '.dsh'), { recursive: true })
    const persisted: WorkflowRun[] = []
    let calls = 0
    const scheduler = new ReviewScheduler(
      limitsFor({ maxAttempts: 2, baseDelayMs: 150, maxDelayMs: 150 }),
      {
        persistRun: async (_workspace, run) => {
          persisted.push(run)
          return run
        },
        discardSnapshot: async () => undefined,
      },
    )
    const runner: SubagentRunner = {
      run: async () => {
        calls += 1
        if (calls === 1) throw new Error('active child limit reached')
        return { childId: 'child-1', completed: true, text: fencedPASS(digest) }
      },
    }
    const request = requestFor(root, digest, { runner })
    const admission = await scheduler.enqueue({
      workspace: root,
      run: request.run,
      request,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    await waitFor(async () => calls === 1)
    await new Promise((resolve) => setTimeout(resolve, 60))
    // The retrying attempt publishes neither an ERROR nor a verdict.
    expect(existsSync(recordPath(root))).toBe(false)
    expect(persisted).toEqual([])
    await waitFor(async () => persisted.length === 1)
    expect(calls).toBe(2)
    const record = JSON.parse(await readFile(recordPath(root), 'utf8')) as ReviewRecord
    expect(record.verdict).toBe('PASS')
    expect(persisted[0]?.steps[0]?.state).toBe('done')
    scheduler.dispose()
  })

  it('settles a queued retry from a PASS published during backoff without activating the provider', async () => {
    const { root, digest } = await reviewWorkspace()
    const statuses: ReviewSettlementStatus[] = []
    const persisted: WorkflowRun[] = []
    let calls = 0
    const scheduler = new ReviewScheduler(
      limitsFor({ maxAttempts: 2, baseDelayMs: 200, maxDelayMs: 200 }),
      {
        persistRun: async (_workspace, run) => {
          persisted.push(run)
          return run
        },
        discardSnapshot: async () => undefined,
        onSettled: (status) => statuses.push(status),
      },
    )
    const runner: SubagentRunner = {
      run: async () => {
        calls += 1
        throw new Error('active child limit reached')
      },
    }
    const request = requestFor(root, digest, { runner })
    await scheduler.enqueue({
      workspace: root,
      run: request.run,
      request,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    await waitFor(async () => calls === 1)
    // A concurrent reviewer publishes the matching PASS while this entry sits
    // in retry backoff: the retry must settle from the shared stored round and
    // never activate the provider again.
    const written = await writeLocalReviewRecord(root, {
      definition: 'spec-review',
      rule: 'spec-review',
      change: 'auth',
      phase: 'spec',
      scope: 'whole',
      digest: reviewDigest({ scope: 'whole', specDigest: digest }),
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent' },
      reviewer: 'codex',
      time: new Date().toISOString(),
    })
    expect(written.ok).toBe(true)
    await waitFor(async () => persisted.length === 1, 5_000)
    expect(calls).toBe(1)
    expect(persisted[0]?.steps[0]?.state).toBe('done')
    expect(statuses[0]).toMatchObject({ state: 'completed', verdict: 'PASS' })
    scheduler.dispose()
  })

  it('settles a queued task retry on FINDINGS with the unit selector and a reusable settlement', async () => {
    const { root } = await reviewWorkspace()
    const specDigest = 'a'.repeat(64)
    const taskDigest = reviewDigest({ scope: 'task', specDigest })
    const persisted: WorkflowRun[] = []
    let calls = 0
    const scheduler = new ReviewScheduler(
      limitsFor({ maxAttempts: 2, baseDelayMs: 250, maxDelayMs: 250 }),
      {
        persistRun: async (_workspace, run) => {
          persisted.push(run)
          return run
        },
        discardSnapshot: async () => undefined,
      },
    )
    const request = taskRequestFor(root, specDigest, {
      runner: {
        run: async () => {
          calls += 1
          throw new Error('active child limit reached')
        },
      },
    })
    await scheduler.enqueue({
      workspace: root,
      run: request.run,
      request,
      rule: 'task-review',
      change: 'auth',
      taskId: TASK_ID,
      digest: taskDigest,
    })
    await waitFor(async () => calls === 1)
    // The current round publishes FINDINGS during the backoff; the queued retry
    // must settle from it, name this task in the remedy, and persist the
    // structured settlement the next close compares.
    const written = await writeLocalReviewRecord(root, {
      definition: 'task-review',
      rule: 'task-review',
      change: 'auth',
      phase: 'task',
      scope: 'task',
      taskId: TASK_ID,
      digest: taskDigest,
      verdict: 'FINDINGS',
      findings: [
        {
          severity: 'P1',
          class: 'missing-test',
          title: 'No test',
          evidence: 'the change has no test',
          fix: 'add the test',
        },
      ],
      target: { provider: 'codex-subagent' },
      reviewer: 'codex',
      time: new Date().toISOString(),
    })
    expect(written.ok).toBe(true)
    await waitFor(async () => persisted.length === 1, 5_000)
    expect(calls).toBe(1)
    const run = persisted[0]
    if (run === undefined) throw new Error('the queued settlement was not persisted')
    expect(run.status).toBe('blocked')
    const step = run.steps.find((entry) => entry.id === 'review')
    expect(step?.state).toBe('blocked')
    expect(step?.reason).toContain(`task: "${TASK_ID}"`)
    expect(step?.settlement).toMatchObject({ verdict: 'FINDINGS', findings: 1 })
    // Re-advancing the identical record keeps the reason and timestamp.
    const settled = await readSettledReviewRound({
      workspace: root,
      definition: request.definition,
      step: request.step,
      change: 'auth',
      recordId: TASK_ID,
    })
    if (settled === undefined) throw new Error('the settled record is unreadable')
    expect(
      await settleStoredReviewRound({
        run,
        definition: request.definition,
        step: request.step,
        context: request.context,
        settled,
        now: 9_999,
      }),
    ).toBe(run)
    scheduler.dispose()
  })

  it('settles an explicit queued retry from a PASS published during backoff and consumes it', async () => {
    const { root, digest } = await reviewWorkspace()
    const statuses: ReviewSettlementStatus[] = []
    const persisted: WorkflowRun[] = []
    let calls = 0
    const scheduler = new ReviewScheduler(
      limitsFor({ maxAttempts: 2, baseDelayMs: 200, maxDelayMs: 200 }),
      {
        persistRun: async (_workspace, run) => {
          persisted.push(run)
          return run
        },
        discardSnapshot: async () => undefined,
        onSettled: (status) => statuses.push(status),
      },
    )
    const base = requestFor(root, digest, {
      runner: {
        run: async () => {
          calls += 1
          throw new Error('active child limit reached')
        },
      },
    })
    const request = {
      ...base,
      run: { ...base.run, context: { ...base.run.context, explicitReview: true } },
    }
    await scheduler.enqueue({
      workspace: root,
      run: request.run,
      request,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    await waitFor(async () => calls === 1)
    const written = await writeLocalReviewRecord(root, {
      definition: 'spec-review',
      rule: 'spec-review',
      change: 'auth',
      phase: 'spec',
      scope: 'whole',
      digest: reviewDigest({ scope: 'whole', specDigest: digest }),
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent' },
      reviewer: 'codex',
      time: new Date().toISOString(),
    })
    expect(written.ok).toBe(true)
    await waitFor(async () => persisted.length === 1, 5_000)
    // The matching PASS settles the explicit retry before the provider starts,
    // and the explicit bypass is consumed with the settled round.
    expect(calls).toBe(1)
    expect(persisted[0]?.steps[0]?.state).toBe('done')
    expect(persisted[0]?.context.explicitReviewConsumed).toBe(true)
    expect(statuses[0]).toMatchObject({ state: 'completed', verdict: 'PASS' })
    scheduler.dispose()
  })

  it('does not report PASS when the step contract rejects the stored record', async () => {
    const { root } = await reviewWorkspace()
    const specDigest = 'a'.repeat(64)
    const section: SectionReview = {
      key: '1',
      title: '1. Engine',
      recordId: sectionRecordId('1'),
      covered: [{ id: TASK_ID, number: '1.1', text: 'Task' }],
      unchecked: [],
    }
    const digest = sectionReviewDigest(section, specDigest, undefined)
    const statuses: ReviewSettlementStatus[] = []
    const persisted: WorkflowRun[] = []
    let calls = 0
    const scheduler = new ReviewScheduler(
      limitsFor({ maxAttempts: 2, baseDelayMs: 250, maxDelayMs: 250 }),
      {
        persistRun: async (_workspace, run) => {
          persisted.push(run)
          return run
        },
        discardSnapshot: async () => undefined,
        onSettled: (status) => statuses.push(status),
      },
    )
    // The run's context omits `taskIds`, so the section record's coverage cannot
    // satisfy the step contract even though the record itself is a PASS.
    const request = taskRequestFor(root, specDigest, {
      context: { workspace: root, values: { name: 'auth', taskId: section.recordId } },
      prepared: { specDigest, section },
      runner: {
        run: async () => {
          calls += 1
          throw new Error('active child limit reached')
        },
      },
    })
    await scheduler.enqueue({
      workspace: root,
      run: request.run,
      request,
      rule: 'task-review',
      change: 'auth',
      taskId: section.recordId,
      digest,
    })
    await waitFor(async () => calls === 1)
    const written = await writeLocalReviewRecord(root, {
      definition: 'task-review',
      rule: 'task-review',
      change: 'auth',
      phase: 'task',
      scope: 'task',
      taskId: section.recordId,
      section: section.key,
      sectionTitle: section.title,
      taskIds: [TASK_ID],
      digest,
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent' },
      reviewer: 'codex',
      time: new Date().toISOString(),
    })
    expect(written.ok).toBe(true)
    await waitFor(async () => persisted.length === 1, 5_000)
    expect(calls).toBe(1)
    expect(persisted[0]?.steps[0]?.state).toBe('blocked')
    // Verification refused the PASS, so the panel must not report one.
    expect(statuses[0]?.state).toBe('failed')
    expect(statuses[0]?.verdict).toBeUndefined()
    scheduler.dispose()
  })

  it('keeps a published ERROR observable when a fence lands in the final queue write', async () => {
    const { root } = await reviewWorkspace()
    const specDigest = 'a'.repeat(64)
    const firstTaskId = TASK_ID
    const secondTaskId = 'abcdef0123456789'
    const section: SectionReview = {
      key: '1',
      title: '1. Engine',
      recordId: sectionRecordId('1'),
      covered: [
        { id: firstTaskId, number: '1.1', text: 'First task' },
        { id: secondTaskId, number: '1.2', text: 'Second task' },
      ],
      unchecked: [],
    }
    const digest = sectionReviewDigest(section, specDigest, undefined)
    const definition = focusedTaskDefinition()
    const statuses: ReviewSettlementStatus[] = []
    const retained: ReviewSettledEntry[] = []
    let releasePersist: (() => void) | undefined
    const persistGate = new Promise<void>((resolve) => {
      releasePersist = resolve
    })
    let persistEntered: (() => void) | undefined
    const entered = new Promise<void>((resolve) => {
      persistEntered = resolve
    })
    let pause = false
    let portableWrites = 0
    const scheduler = new ReviewScheduler(limitsFor({ maxAttempts: 1 }), {
      persistRun: async (_workspace, run) => run,
      discardSnapshot: async () => undefined,
      // The published ERROR reaches the retained feed before the queue write; the
      // fence is armed from there so it lands inside the final persistence.
      onRecordedReview: (workspace, result, stepId) => {
        const record = result.record
        if (
          result.discarded === true ||
          result.recordPath === undefined ||
          record?.verdict !== 'ERROR'
        ) {
          return
        }
        const entry = settled(
          workspace,
          {
            run: result.run,
            verdict: 'ERROR',
            findings: 0,
            classes: [],
            attempt: record.attempts ?? 1,
            ...(stepId === undefined ? {} : { stepId }),
            ...(record.failureClass === undefined ? {} : { failureClass: record.failureClass }),
            settledAt: Date.parse(record.settledAt ?? record.time),
          },
          [definition],
        )
        if (entry !== undefined) retained.push(entry)
        pause = true
      },
      persistReviewAttempts: async () => {
        if (!pause) return
        pause = false
        persistEntered?.()
        await persistGate
      },
      onSettled: (status) => {
        statuses.push(status)
        // The production host's discard filter: a fenced PASS disappears, a
        // published terminal ERROR stays observable.
        if (status.state !== 'discarded') return
        retained.splice(0, retained.length, ...discardSettledReview(retained, status.run.id))
      },
    })
    const request = taskRequestFor(root, specDigest, {
      context: { workspace: root, values: { name: 'auth', taskId: section.recordId } },
      prepared: { specDigest, section },
      runner: {
        run: async () => ({ childId: 'child-1', completed: true, text: fencedPASS(digest) }),
      },
      writePortable: async (workspace, record) => {
        portableWrites += 1
        // The first covered task commits its approval; the second fails, which
        // publishes a terminal ERROR after the first approval was written.
        if (portableWrites === 1) return writePortableApproval(workspace, record)
        return { ok: false, error: 'the committed approval store is unavailable' }
      },
    })
    await scheduler.enqueue({
      workspace: root,
      run: request.run,
      request,
      rule: 'task-review',
      change: 'auth',
      taskId: section.recordId,
      digest,
    })
    await entered
    scheduler.fence(request.run.id)
    releasePersist?.()
    await waitFor(async () => statuses.length === 1)
    const status = statuses[0]
    // The fence is authoritative: the panel receives no verdict and no path.
    expect(status).toMatchObject({ state: 'discarded', attempt: 1 })
    expect(status).not.toHaveProperty('verdict')
    expect(status).not.toHaveProperty('recordPath')
    // The one approval written before the failure was rolled back.
    expect(portableWrites).toBe(2)
    expect(existsSync(join(root, portableApprovalPath('auth', firstTaskId)))).toBe(false)
    expect(existsSync(join(root, portableApprovalPath('auth', secondTaskId)))).toBe(false)
    // The published ERROR record is terminal evidence and survives the fence.
    const recordPath = join(
      root,
      '.dsh/workflows/records/task-review/auth/tasks',
      `${section.recordId}.json`,
    )
    expect(existsSync(recordPath)).toBe(true)
    const errorRecord = JSON.parse(await readFile(recordPath, 'utf8')) as ReviewRecord
    expect(errorRecord.verdict).toBe('ERROR')
    expect(errorRecord.error).toContain('could not be written')
    expect(errorRecord.taskIds).toEqual([firstTaskId, secondTaskId])
    // The live feed keeps the published ERROR exactly once after the discard,
    // through the production filter and feed merge (the durable source empty).
    const liveRows = mergeSettledReviews(
      retained.filter((row) => row.runId === request.run.id),
      [],
    )
    expect(liveRows).toHaveLength(1)
    expect(liveRows[0]).toMatchObject({
      runId: request.run.id,
      state: 'settled',
      unit: 'tasks',
      verdict: 'ERROR',
      change: 'auth',
    })
    // The durable feed keeps it through a warm cache, an in-flight scan, and a
    // fresh scan after the cache expires.
    const definitions = [definition]
    const expectOneError = (entries: readonly ReviewSettledEntry[]): void => {
      const rows = entries.filter((entry) => entry.runId === request.run.id)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.verdict).toBe('ERROR')
    }
    let clock = 1_000
    const cache = createSettledReviewCache({
      read: settledFromRecords,
      ttlMs: 1_000,
      now: () => clock,
    })
    expectOneError(await cache.entriesFor(root, definitions))
    cache.discard(request.run.id)
    expectOneError(await cache.entriesFor(root, definitions))
    const inflight = createSettledReviewCache({
      read: settledFromRecords,
      ttlMs: 1_000,
      now: () => clock,
    })
    const pending = inflight.entriesFor(root, definitions)
    inflight.discard(request.run.id)
    expectOneError(await pending)
    clock += 5_000
    expectOneError(await cache.entriesFor(root, definitions))
    scheduler.dispose()
  })

  /** A section whose second approval write fails; a prior approval is optional. */
  async function heldRestoreFixture(seedPrior = true): Promise<{
    readonly root: string
    readonly section: SectionReview
    readonly digest: string
    readonly prior: string
  }> {
    const { root } = await reviewWorkspace()
    const specDigest = 'a'.repeat(64)
    const covered = [
      { id: TASK_ID, number: '1.1', text: 'First task' },
      { id: 'abcdef0123456789', number: '1.2', text: 'Second task' },
    ]
    const section: SectionReview = {
      key: '1',
      title: '1. Engine',
      recordId: sectionRecordId('1'),
      covered,
      unchecked: [],
    }
    const priorOf = (taskId: string): string =>
      `${JSON.stringify(
        {
          // A prior rule's approval: the publisher replaces it, then a failed
          // section restores these exact bytes.
          rule: 'legacy-task-review',
          change: 'auth',
          scope: 'task',
          taskId,
          digest: 'b'.repeat(64),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-01-01T00:00:00.000Z',
        },
        null,
        2,
      )}\n`
    if (seedPrior) {
      await mkdir(join(root, 'openspec/changes/auth/reviews'), { recursive: true })
      for (const task of covered) {
        await writeFile(join(root, portableApprovalPath('auth', task.id)), priorOf(task.id), 'utf8')
      }
    }
    return {
      root,
      section,
      digest: sectionReviewDigest(section, specDigest, undefined),
      prior: priorOf(TASK_ID),
    }
  }

  /** The section publication whose first approval lands and whose second fails. */
  function heldRestoreRequest(
    root: string,
    section: SectionReview,
    digest: string,
    lockForMs: number,
    onReplaced: (path: string) => void,
  ): ReviewRunInput {
    let portableWrites = 0
    return taskRequestFor(root, 'a'.repeat(64), {
      context: { workspace: root, values: { name: 'auth', taskId: section.recordId } },
      prepared: { specDigest: 'a'.repeat(64), section },
      runner: {
        run: async () => ({ childId: 'child-1', completed: true, text: fencedPASS(digest) }),
      },
      writePortable: async (workspace, record) => {
        portableWrites += 1
        // The first covered task commits its approval; the second fails, which
        // publishes a terminal ERROR after the first approval was replaced.
        if (portableWrites > 1) {
          return { ok: false, error: 'the committed approval store is unavailable' }
        }
        const written = await writePortableApproval(workspace, record)
        const first = portableApprovalPath('auth', record.taskId ?? '')
        // Lock the replaced approval, past the first timed retry.
        fsFaults.lockedApproval = { suffix: first, until: Date.now() + lockForMs }
        onReplaced(first)
        return written
      },
    })
  }

  const stagedCopies = async (root: string): Promise<string[]> =>
    (await readdir(join(root, 'openspec/changes/auth/reviews'))).filter((name) =>
      name.endsWith('.orig'),
    )

  it('holds a replaced section approval until a locked destination is readable', async () => {
    const { root, section, digest, prior } = await heldRestoreFixture()
    let firstApproval = ''
    let replacedNow: (path: string) => void = () => undefined
    const replaced = new Promise<void>((resolve) => {
      replacedNow = (path) => {
        firstApproval = path
        resolve()
      }
    })
    const request = heldRestoreRequest(root, section, digest, 700, replacedNow)
    const scheduler = new ReviewScheduler(limitsFor({ maxAttempts: 1 }), {
      persistRun: async (_workspace, run) => run,
      discardSnapshot: async () => undefined,
    })
    try {
      await scheduler.enqueue({
        workspace: root,
        run: request.run,
        request,
        rule: 'task-review',
        change: 'auth',
        taskId: section.recordId,
        digest,
      })
      await replaced
      // The publication replaced the prior approval; the rollback is locked out.
      await expect(readFile(join(root, firstApproval), 'utf8')).rejects.toMatchObject({
        code: 'EBUSY',
      })
      expect(readFileSync(join(root, firstApproval), 'utf8')).not.toBe(prior)
      // The held rollback retries across the first lock, then restores the bytes.
      await waitFor(
        async () =>
          (await readFile(join(root, firstApproval), 'utf8').catch(() => undefined)) === prior,
        10_000,
      )
      // The staged copy is released only after the restore is confirmed.
      await waitFor(async () => (await stagedCopies(root)).length === 0, 10_000)
    } finally {
      fsFaults.lockedApproval = undefined
      scheduler.dispose()
    }
  })

  it('holds a newly created section approval until a read lock clears', async () => {
    const { root, section, digest } = await heldRestoreFixture(false)
    const approval = join(root, portableApprovalPath('auth', TASK_ID))
    expect(existsSync(approval)).toBe(false)
    let writtenNow: () => void = () => undefined
    const written = new Promise<void>((resolve) => {
      writtenNow = resolve
    })
    // The lock outlives both ownership reads: the initial one and its 20ms retry.
    const request = heldRestoreRequest(root, section, digest, 60_000, () => writtenNow())
    const registry = join(root, '.dsh', 'workflows', 'pending-restores.json')
    const scheduler = new ReviewScheduler(limitsFor({ maxAttempts: 1 }), {
      persistRun: async (_workspace, run) => run,
      discardSnapshot: async () => undefined,
    })
    try {
      await scheduler.enqueue({
        workspace: root,
        run: request.run,
        request,
        rule: 'task-review',
        change: 'auth',
        taskId: section.recordId,
        digest,
      })
      await written
      // The attempt created its own approval; both ownership reads are locked.
      expect(readFileSync(approval, 'utf8')).not.toBe('')
      await waitFor(async () => {
        const raw = await readFile(registry, 'utf8').catch(() => undefined)
        if (raw === undefined) return false
        try {
          const parsed = JSON.parse(raw) as { restores?: Array<Record<string, unknown>> }
          return (
            parsed.restores?.some((entry) => entry.remove === true && entry.content === '') === true
          )
        } catch {
          return false
        }
      }, 10_000)
      // Releasing the lock lets the held deletion confirm ownership and remove it.
      fsFaults.lockedApproval = undefined
      await waitFor(async () => !existsSync(approval), 10_000)
      expect(existsSync(approval)).toBe(false)
    } finally {
      fsFaults.lockedApproval = undefined
      scheduler.dispose()
    }
  })

  it('keeps a successor approval when a held rollback retries', async () => {
    const { root, section, digest, prior } = await heldRestoreFixture()
    let firstApproval = ''
    let replacedNow: (path: string) => void = () => undefined
    const replaced = new Promise<void>((resolve) => {
      replacedNow = (path) => {
        firstApproval = path
        resolve()
      }
    })
    const request = heldRestoreRequest(root, section, digest, 200, replacedNow)
    let settleNow: () => void = () => undefined
    const queueSettled = new Promise<void>((resolve) => {
      settleNow = resolve
    })
    const scheduler = new ReviewScheduler(limitsFor({ maxAttempts: 1 }), {
      persistRun: async (_workspace, run) => run,
      discardSnapshot: async () => undefined,
      onSettled: () => settleNow(),
    })
    try {
      await scheduler.enqueue({
        workspace: root,
        run: request.run,
        request,
        rule: 'task-review',
        change: 'auth',
        taskId: section.recordId,
        digest,
      })
      await replaced
      // The failed cleanup held its rollback; a successor now owns the path
      // with newer bytes and a later approval time.
      await queueSettled
      const successor = `${JSON.stringify(
        {
          rule: 'task-review',
          change: 'auth',
          scope: 'task',
          taskId: TASK_ID,
          digest: 'c'.repeat(64),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2030-01-01T00:00:00.000Z',
        },
        null,
        2,
      )}\n`
      await writeFile(join(root, firstApproval), successor, 'utf8')
      // The retry confirms the successor's ownership and never overwrites it.
      await waitFor(async () => (await stagedCopies(root)).length === 0, 10_000)
      expect(await readFile(join(root, firstApproval), 'utf8')).toBe(successor)
      expect(await readFile(join(root, firstApproval), 'utf8')).not.toBe(prior)
    } finally {
      fsFaults.lockedApproval = undefined
      scheduler.dispose()
    }
  })

  it('resumes a held rollback after a reload replaces the scheduler', async () => {
    const { root, section, digest, prior } = await heldRestoreFixture()
    let firstApproval = ''
    let replacedNow: (path: string) => void = () => undefined
    const replaced = new Promise<void>((resolve) => {
      replacedNow = (path) => {
        firstApproval = path
        resolve()
      }
    })
    const request = heldRestoreRequest(root, section, digest, 60_000, replacedNow)
    const registry = join(root, '.dsh', 'workflows', 'pending-restores.json')
    const host = {
      persistRun: async (_workspace: string, run: WorkflowRun) => run,
      discardSnapshot: async () => undefined,
    }
    const enqueueRequest = (scheduler: ReviewScheduler): Promise<unknown> =>
      scheduler.enqueue({
        workspace: root,
        run: request.run,
        request,
        rule: 'task-review',
        change: 'auth',
        taskId: section.recordId,
        digest,
      })
    const first = new ReviewScheduler(limitsFor({ maxAttempts: 1 }), host)
    let second: ReviewScheduler | undefined
    try {
      await enqueueRequest(first)
      await replaced
      // The lock outlives this instance: the held rollback is on disk with the
      // bytes, approval time, and staged backup a replacement scheduler needs.
      await waitFor(async () => {
        const raw = await readFile(registry, 'utf8').catch(() => undefined)
        if (raw === undefined) return false
        try {
          return (JSON.parse(raw) as { restores?: unknown[] }).restores?.length === 1
        } catch {
          return false
        }
      })
      const persisted = JSON.parse(await readFile(registry, 'utf8')) as {
        v: number
        restores: Array<Record<string, unknown>>
      }
      expect(persisted.v).toBe(1)
      expect(persisted.restores[0]).toMatchObject({
        workspace: root,
        path: firstApproval,
        content: prior,
      })
      expect(persisted.restores[0]?.approvalTime).toEqual(expect.any(String))
      expect(String(persisted.restores[0]?.staged)).toMatch(/\.orig$/u)
      expect(persisted.restores[0]?.attempts).toEqual(expect.any(Number))
      first.dispose()
      // Disposal leaves the registry intact; the lock clears during the gap.
      expect(existsSync(registry)).toBe(true)
      fsFaults.lockedApproval = undefined
      second = new ReviewScheduler(limitsFor({ maxAttempts: 1 }), host)
      // First use of the workspace reloads the registry and retries the restore.
      await enqueueRequest(second)
      await waitFor(
        async () =>
          (await readFile(join(root, firstApproval), 'utf8').catch(() => undefined)) === prior,
        10_000,
      )
      // The staged copy and its registry entry are released once restored.
      await waitFor(async () => (await stagedCopies(root)).length === 0, 10_000)
      await waitFor(
        async () => (await readFile(registry, 'utf8').catch(() => undefined)) === undefined,
        10_000,
      )
    } finally {
      fsFaults.lockedApproval = undefined
      second?.dispose()
      first.dispose()
    }
  })

  it('dispatches an explicit retry whose stored PASS the step contract rejects', async () => {
    const { root } = await reviewWorkspace()
    const specDigest = 'a'.repeat(64)
    const section: SectionReview = {
      key: '1',
      title: '1. Engine',
      recordId: sectionRecordId('1'),
      covered: [{ id: TASK_ID, number: '1.1', text: 'Task' }],
      unchecked: [],
    }
    const digest = sectionReviewDigest(section, specDigest, undefined)
    const persisted: WorkflowRun[] = []
    let calls = 0
    const scheduler = new ReviewScheduler(
      limitsFor({ maxAttempts: 2, baseDelayMs: 250, maxDelayMs: 250 }),
      {
        persistRun: async (_workspace, run) => {
          persisted.push(run)
          return run
        },
        discardSnapshot: async () => undefined,
      },
    )
    const request = taskRequestFor(root, specDigest, {
      context: { workspace: root, values: { name: 'auth', taskId: section.recordId } },
      prepared: { specDigest, section },
      runner: {
        run: async () => {
          calls += 1
          throw new Error(
            calls === 1
              ? 'active child limit reached'
              : 'permission denied: reviewer is not authorized for this workspace',
          )
        },
      },
    })
    const explicit = {
      ...request,
      run: { ...request.run, context: { ...request.run.context, explicitReview: true } },
    }
    await scheduler.enqueue({
      workspace: root,
      run: explicit.run,
      request: explicit,
      rule: 'task-review',
      change: 'auth',
      taskId: section.recordId,
      digest,
    })
    await waitFor(async () => calls === 1)
    const written = await writeLocalReviewRecord(root, {
      definition: 'task-review',
      rule: 'task-review',
      change: 'auth',
      phase: 'task',
      scope: 'task',
      taskId: section.recordId,
      section: section.key,
      sectionTitle: section.title,
      taskIds: [TASK_ID],
      digest,
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent' },
      reviewer: 'codex',
      time: new Date().toISOString(),
    })
    expect(written.ok).toBe(true)
    // The rejected stored PASS publishes no round, so the explicit retry runs
    // its own attempt instead of consuming the request.
    await waitFor(async () => calls === 2, 10_000)
    await waitFor(async () => persisted.length > 0, 10_000)
    expect(calls).toBe(2)
    const last = persisted.at(-1)
    expect(last?.context.explicitReviewConsumed).not.toBe(true)
    expect(last?.steps[0]?.state).not.toBe('done')
    scheduler.dispose()
  })

  it('settles a permanent permission failure without retrying and keeps its diagnostic', async () => {
    const { root, digest } = await reviewWorkspace()
    await mkdir(join(root, '.dsh'), { recursive: true })
    const persisted: WorkflowRun[] = []
    let calls = 0
    const scheduler = new ReviewScheduler(
      limitsFor({ maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0 }),
      {
        persistRun: async (_workspace, run) => {
          persisted.push(run)
          return run
        },
        discardSnapshot: async () => undefined,
      },
    )
    const runner: SubagentRunner = {
      run: async () => {
        calls += 1
        throw new Error('permission denied: reviewer is not authorized for this workspace')
      },
    }
    const request = requestFor(root, digest, { runner })
    await scheduler.enqueue({
      workspace: root,
      run: request.run,
      request,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    await waitFor(async () => persisted.length === 1)
    expect(calls).toBe(1)
    const record = JSON.parse(await readFile(recordPath(root), 'utf8')) as ReviewRecord
    expect(record.verdict).toBe('ERROR')
    expect(record.failureClass).toBe('permission')
    expect(record.error).toContain('permission denied')
    scheduler.dispose()
  })
})

describe('review scheduler admission', () => {
  it('keeps a shared-key follower waiting past the retired wait timeout', async () => {
    const { root, digest } = await reviewWorkspace()
    const persisted: WorkflowRun[] = []
    let releaseFirst: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const scheduler = new ReviewScheduler(
      // A profile may still carry the retired wait limit; it must not settle
      // the follower while the shared unit thread is busy.
      limitsFor({
        maxAttempts: 1,
        baseDelayMs: 1_000,
        maxDelayMs: 1_000,
        waitTimeoutMs: 20,
        concurrency: 1,
        maxQueued: 1,
      }),
      {
        persistRun: async (_workspace, run) => {
          persisted.push(run)
          return run
        },
        discardSnapshot: async () => undefined,
      },
    )
    const first = requestFor(root, digest, {
      runner: {
        run: async () => {
          await gate
          return { childId: 'child-1', completed: true, text: fencedPASS(digest) }
        },
      },
    })
    await scheduler.enqueue({
      workspace: root,
      run: first.run,
      request: first,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    const secondDigest = 'b'.repeat(64)
    const second = requestFor(root, secondDigest)
    const admission = await scheduler.enqueue({
      workspace: root,
      run: second.run,
      request: second,
      rule: 'spec-review',
      change: 'auth',
      digest: secondDigest,
    })
    expect(admission).toEqual({ kind: 'accepted', phase: 'queued' })
    await new Promise((resolve) => setTimeout(resolve, 60))
    // No admission timeout: the follower still waits and nothing settled.
    expect(persisted).toEqual([])
    releaseFirst?.()
    await waitFor(async () => persisted.length === 2, 5_000)
    expect(persisted.map((run) => run.id)).toEqual([first.run.id, second.run.id])
    scheduler.dispose()
  })
})

describe('review scheduler quarantine', () => {
  it('retains the key, live identity, and snapshot until teardown is confirmed', async () => {
    const { root, digest } = await reviewWorkspace()
    const persisted: WorkflowRun[] = []
    const discarded: string[] = []
    const settled: string[] = []
    let teardownConfirmed = false
    let teardownCalls = 0
    let secondCalls = 0
    let releaseSecond: (() => void) | undefined
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve
    })
    const scheduler = new ReviewScheduler(
      limitsFor({ maxAttempts: 1, baseDelayMs: 10, maxDelayMs: 20 }),
      {
        persistRun: async (_workspace, run) => {
          persisted.push(run)
          return run
        },
        discardSnapshot: async (_workspace, runId) => {
          discarded.push(runId)
        },
        onSettled: (status) => {
          settled.push(`${status.run.id}:${status.state}`)
        },
      },
    )
    const hanging = (): Promise<{ childId: string; completed: boolean }> =>
      new Promise(() => undefined)
    const runner: SubagentRunner = {
      run: hanging,
      waitForTeardown: async () => {
        teardownCalls += 1
        if (!teardownConfirmed) throw new Error('teardown unconfirmed')
      },
    }
    const first = requestFor(root, digest, { runner, timeoutMs: 25 })
    await scheduler.enqueue({
      workspace: root,
      run: first.run,
      request: first,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    await waitFor(async () => persisted.length === 1 && settled.length === 1, 5_000)
    const record = JSON.parse(await readFile(recordPath(root), 'utf8')) as ReviewRecord
    expect(record.verdict).toBe('ERROR')
    expect(record.error).toContain('could not be confirmed cancelled')
    expect(settled).toEqual([`${first.run.id}:failed`])
    // The quarantined run keeps its live key and both snapshots.
    expect(
      scheduler.liveRun({
        workspace: root,
        rule: 'spec-review',
        change: 'auth',
        digest,
        reviewer: 'codex',
      })?.id,
    ).toBe(first.run.id)
    expect(discarded).toEqual([])
    // A same-thread demand waits behind the quarantined key instead of starting.
    const secondDigest = 'b'.repeat(64)
    const second = requestFor(root, secondDigest, {
      runner: {
        run: async () => {
          secondCalls += 1
          await secondGate
          return { childId: 'child-2', completed: true, text: fencedPASS(secondDigest) }
        },
      },
    })
    const secondRun = createRun({
      definition: 'spec-review',
      trigger: 'turn.stopping',
      session: 'session-2',
      workspace: '/workspace',
      context: { name: 'auth' },
      steps: ['review'],
      now: 1_000,
    })
    const admission = await scheduler.enqueue({
      workspace: root,
      run: secondRun,
      request: { ...second, run: secondRun },
      rule: 'spec-review',
      change: 'auth',
      digest: secondDigest,
    })
    expect(admission.kind).toBe('accepted')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(secondCalls).toBe(0)
    teardownConfirmed = true
    await waitFor(async () => discarded.includes(first.run.id), 5_000)
    await waitFor(async () => secondCalls === 1, 5_000)
    expect(teardownCalls).toBeGreaterThan(1)
    expect(
      scheduler.liveRun({
        workspace: root,
        rule: 'spec-review',
        change: 'auth',
        digest,
        reviewer: 'codex',
      }),
    ).toBeUndefined()
    releaseSecond?.()
    await waitFor(async () => persisted.some((run) => run.id === secondRun.id))
    scheduler.dispose()
  })
})

describe('review scheduler live identity', () => {
  it('does not conflate a different digest or reviewer with a live run', async () => {
    const { root, digest } = await reviewWorkspace()
    const map = resolveReviewers({
      codex: { provider: 'codex-subagent' },
      other: { provider: 'codex-subagent' },
    })
    const other = map.other
    if (other === undefined) throw new Error('test reviewer missing')
    const scheduler = new ReviewScheduler(limitsFor({ concurrency: 2, maxAttempts: 1 }), {
      persistRun: async (_workspace, run) => run,
      discardSnapshot: async () => undefined,
    })
    const pending = (): Promise<{ childId: string; completed: boolean }> =>
      new Promise(() => undefined)
    const first = requestFor(root, digest, { runner: { run: pending } })
    await scheduler.enqueue({
      workspace: root,
      run: first.run,
      request: first,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    const sameIdentity = {
      workspace: root,
      rule: 'spec-review',
      change: 'auth',
      digest,
      reviewer: 'codex',
    }
    expect(scheduler.liveRun(sameIdentity)?.id).toBe(first.run.id)
    expect(scheduler.liveRun({ ...sameIdentity, digest: 'b'.repeat(64) })).toBeUndefined()
    expect(scheduler.liveRun({ ...sameIdentity, reviewer: 'other' })).toBeUndefined()
    const second = requestFor(root, digest, { runner: { run: pending } })
    const otherRun = createRun({
      definition: 'spec-review',
      trigger: 'turn.stopping',
      session: 'session-2',
      workspace: '/workspace',
      context: { name: 'auth' },
      steps: ['review'],
      now: 1_000,
    })
    const accepted = await scheduler.enqueue({
      workspace: root,
      run: otherRun,
      request: { ...second, run: otherRun, reviewer: { id: 'other', ...other } },
      rule: 'spec-review',
      change: 'auth',
      digest: 'b'.repeat(64),
    })
    expect(accepted.kind).toBe('accepted')
    scheduler.dispose()
  })
})

describe('review scheduler queued re-preparation', () => {
  it('re-checks a queued entry and starts on the replaced identity', async () => {
    const { root, digest } = await reviewWorkspace()
    const persisted: WorkflowRun[] = []
    let releaseFirst: (() => void) | undefined
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const prompts: string[] = []
    const preserved: Array<{ cwd?: string; sequence?: number }> = []
    const scheduler = new ReviewScheduler(limitsFor({ maxAttempts: 1, waitTimeoutMs: 10_000 }), {
      persistRun: async (_workspace, run) => {
        persisted.push(run)
        return run
      },
      discardSnapshot: async () => undefined,
      preserveThreads: async (_workspace, _key, cwd, sequence) => {
        preserved.push({ cwd, sequence })
      },
    })
    const first = requestFor(root, digest, {
      runner: {
        run: async () => {
          await firstGate
          return { childId: 'child-1', completed: true, text: fencedPASS(digest) }
        },
      },
    })
    await scheduler.enqueue({
      workspace: root,
      run: first.run,
      request: first,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    const queuedRun = createRun({
      definition: 'spec-review',
      trigger: 'turn.stopping',
      session: 'session-2',
      workspace: '/workspace',
      context: { name: 'auth' },
      steps: ['review'],
      now: 1_000,
    })
    const queuedDigest = 'b'.repeat(64)
    const replacedDigest = 'c'.repeat(64)
    const originalDir = join(root, 'original-live')
    const replacedDir = join(root, 'replaced-live')
    const queued = requestFor(root, queuedDigest, {
      run: queuedRun,
      prepared: { specDigest: queuedDigest, reviewCwd: originalDir, threadSequence: 4 },
      renderPrompt: (prompt) => prompt.digest,
      runner: {
        run: async (request) => {
          prompts.push(request.prompt)
          return { childId: 'child-2', completed: true, text: fencedPASS(replacedDigest) }
        },
      },
    })
    const preparings: boolean[] = []
    const admission = await scheduler.enqueue({
      workspace: root,
      run: queuedRun,
      request: queued,
      rule: 'spec-review',
      change: 'auth',
      digest: queuedDigest,
      reprepare: async (already) => {
        preparings.push(already)
        return {
          kind: 'replaced',
          prepared: { specDigest: replacedDigest, reviewCwd: replacedDir, threadSequence: 9 },
          digest: replacedDigest,
          liveDigest: replacedDigest,
        }
      },
    })
    expect(admission.kind).toBe('accepted')
    releaseFirst?.()
    await waitFor(async () => prompts.length === 1)
    expect(preparings).toEqual([false])
    expect(prompts[0]).toBe(replacedDigest)
    await waitFor(async () => persisted.length === 2)
    const record = JSON.parse(await readFile(recordPath(root), 'utf8')) as ReviewRecord
    expect(record.digest).toBe(replacedDigest)
    // Preservation after the run uses the replacement request's live cwd and
    // preparation sequence, not the queued request's original pair.
    expect(preserved).toContainEqual({ cwd: replacedDir, sequence: 9 })
    scheduler.dispose()
  })

  it('skips the durable thread merge when the preparation baseline is unknown', async () => {
    const { root, digest } = await reviewWorkspace()
    const preserved: unknown[] = []
    const scheduler = new ReviewScheduler(limitsFor({ maxAttempts: 1 }), {
      persistRun: async (_workspace, run) => run,
      discardSnapshot: async () => undefined,
      preserveThreads: async (...args) => {
        preserved.push(args)
      },
    })
    const request = requestFor(root, digest)
    expect(request.prepared.threadSequence).toBeUndefined()
    const admission = await scheduler.enqueue({
      workspace: root,
      run: request.run,
      request,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    await waitFor(async () => {
      try {
        const record = JSON.parse(await readFile(recordPath(root), 'utf8')) as ReviewRecord
        return record.digest === digest
      } catch {
        return false
      }
    })
    // The verdict publishes; the unprovable baseline skipped the merge instead
    // of writing a zero over a newer durable thread.
    expect(preserved).toEqual([])
    scheduler.dispose()
  })

  it('settles a second change after the one re-preparation as a permanent failure', async () => {
    const { root, digest } = await reviewWorkspace()
    const persisted: WorkflowRun[] = []
    let releaseFirst: (() => void) | undefined
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const scheduler = new ReviewScheduler(limitsFor({ maxAttempts: 2 }), {
      persistRun: async (_workspace, run) => {
        persisted.push(run)
        return run
      },
      discardSnapshot: async () => undefined,
    })
    const first = requestFor(root, digest, {
      runner: {
        run: async () => {
          await firstGate
          return { childId: 'child-1', completed: true, text: fencedPASS(digest) }
        },
      },
    })
    await scheduler.enqueue({
      workspace: root,
      run: first.run,
      request: first,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    const queuedRun = createRun({
      definition: 'spec-review',
      trigger: 'turn.stopping',
      session: 'session-2',
      workspace: '/workspace',
      context: { name: 'auth' },
      steps: ['review'],
      now: 1_000,
    })
    const queuedDigest = 'b'.repeat(64)
    let attempts = 0
    const queued = requestFor(root, queuedDigest, {
      run: queuedRun,
      runner: {
        run: async () => {
          attempts += 1
          throw new Error('active child limit reached')
        },
      },
    })
    const preparings: boolean[] = []
    await scheduler.enqueue({
      workspace: root,
      run: queuedRun,
      request: queued,
      rule: 'spec-review',
      change: 'auth',
      digest: queuedDigest,
      reprepare: async (already) => {
        preparings.push(already)
        if (already) {
          throw new Error(
            'reviewed inputs changed again while the review waited in the queue; a review re-prepares only once',
          )
        }
        return {
          kind: 'replaced',
          prepared: { specDigest: 'c'.repeat(64) },
          digest: 'c'.repeat(64),
          liveDigest: 'c'.repeat(64),
        }
      },
    })
    releaseFirst?.()
    await waitFor(async () => persisted.length === 2, 5_000)
    expect(attempts).toBe(1)
    expect(preparings).toEqual([false, true])
    const record = JSON.parse(await readFile(recordPath(root), 'utf8')) as ReviewRecord
    expect(record.verdict).toBe('ERROR')
    expect(record.failureClass).toBe('reviewed-inputs-changed')
    expect(record.error).toContain('re-prepares only once')
    scheduler.dispose()
  })
})

const TASK_ID = '0123456789abcdef'

/** A task-scope definition, so a PASS also writes the portable approval. */
function focusedTaskDefinition(): Definition {
  return validateDefinition({
    v: 1,
    id: 'task-review',
    name: 'Task review',
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'active', dedupe: 'turn' },
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
      gate: 'review',
      gateIdentity: 'task-review',
      legacy: { plugin: 'delegation-rules', signal: 'task-review' },
    },
    steps: [
      {
        id: 'review',
        title: 'Review the checked task',
        executor: 'review',
        review: { target: 'codex', instruction: 'review-task', scope: 'task' },
        evidence: {
          kind: 'record',
          rule: 'task-review',
          change: '{name}',
          scope: 'task',
          task: '{taskId}',
          verdicts: ['PASS', 'ERROR'],
          path: `.dsh/workflows/records/task-review/{name}/tasks/{taskId}.json`,
        },
        next: 'end',
        blockTurnClose: true,
      },
    ],
  })
}

function taskRequestFor(
  root: string,
  specDigest: string,
  overrides: Partial<ReviewRunInput> = {},
): ReviewRunInput {
  const def = focusedTaskDefinition()
  const digest = reviewDigest({ scope: 'task', specDigest })
  const base: ReviewRunInput = {
    run: runFor(def),
    definition: def,
    step: def.steps[0] as Definition['steps'][number],
    reviewer: reviewers(),
    runner: {
      run: async () => ({ childId: 'child-1', completed: true, text: fencedPASS(digest) }),
    },
    context: { workspace: root, values: { name: 'auth', taskId: TASK_ID } },
    change: 'auth',
    task: { id: TASK_ID, number: '1.1', text: 'Task' },
    prepared: { specDigest },
    timeoutMs: 5_000,
    session: 'session-1',
  }
  return { ...base, ...overrides }
}

function taskRecordPath(root: string): string {
  return join(root, '.dsh/workflows/records/task-review/auth/tasks', `${TASK_ID}.json`)
}

describe('review scheduler disposal', () => {
  it('removes queued snapshots and releases an active snapshot after teardown', async () => {
    const { root, digest } = await reviewWorkspace()
    const persisted: WorkflowRun[] = []
    let releaseFirst: (() => void) | undefined
    let firstStarted = false
    let teardownConfirmed = false
    let teardownCalls = 0
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const scheduler = new ReviewScheduler(limitsFor({ maxAttempts: 1 }), {
      persistRun: async (_workspace, run) => {
        persisted.push(run)
        return run
      },
      discardSnapshot: async (targetWorkspace, runId) =>
        discardReviewSnapshot(targetWorkspace, runId, defaultGit),
    })
    const first = requestFor(root, digest)
    const firstSnapshot = join(root, '.dsh', 'workflows', 'snapshots', first.run.id)
    await mkdir(firstSnapshot, { recursive: true })
    await writeFile(join(firstSnapshot, 'a.txt'), 'a\n', 'utf8')
    await startSnapshotLease(root, first.run.id, 10)
    const firstRequest: ReviewRunInput = {
      ...first,
      runner: {
        run: async () => {
          firstStarted = true
          await gate
          return { childId: 'child-a', completed: true, text: fencedPASS(digest) }
        },
        waitForTeardown: async () => {
          teardownCalls += 1
          if (!teardownConfirmed) throw new Error('the reviewer child is still alive')
        },
      },
    }
    await scheduler.enqueue({
      workspace: root,
      run: firstRequest.run,
      request: firstRequest,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    await waitFor(async () => firstStarted)
    const second = requestFor(root, 'b'.repeat(64))
    const secondSnapshot = join(root, '.dsh', 'workflows', 'snapshots', second.run.id)
    await mkdir(secondSnapshot, { recursive: true })
    await writeFile(join(secondSnapshot, 'b.txt'), 'b\n', 'utf8')
    await startSnapshotLease(root, second.run.id, 10)
    const secondRequest: ReviewRunInput = {
      ...second,
      prepared: { specDigest: 'b'.repeat(64), reviewCwd: secondSnapshot },
    }
    await scheduler.enqueue({
      workspace: root,
      run: second.run,
      request: secondRequest,
      rule: 'spec-review',
      change: 'auth',
      digest: 'b'.repeat(64),
    })
    await waitFor(async () => existsSync(`${secondSnapshot}.lease`))
    scheduler.dispose()
    // A queued entry never started a reviewer, so its checkout goes at once.
    await waitFor(async () => !existsSync(secondSnapshot) && !existsSync(`${secondSnapshot}.lease`))
    // The active reviewer may still be reading its checkout: keep it leased.
    expect(existsSync(firstSnapshot)).toBe(true)
    expect(existsSync(`${firstSnapshot}.lease`)).toBe(true)
    expect(
      scheduler.liveRun({ workspace: root, rule: 'spec-review', change: 'auth', digest }),
    ).toBeUndefined()
    releaseFirst?.()
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(persisted).toEqual([])
    expect(existsSync(recordPath(root))).toBe(false)
    expect(existsSync(firstSnapshot)).toBe(true)
    teardownConfirmed = true
    await waitFor(
      async () => !existsSync(firstSnapshot) && !existsSync(`${firstSnapshot}.lease`),
      5_000,
    )
    expect(teardownCalls).toBeGreaterThan(1)
    await new Promise((resolve) => setTimeout(resolve, 40))
    // The stopped lease is not re-created by its refresh interval.
    expect(existsSync(`${firstSnapshot}.lease`)).toBe(false)
  })
})

describe('review scheduler queued identity collision', () => {
  it('persists a failed non-advancing step without replacing the incumbent record', async () => {
    const { root, digest } = await reviewWorkspace()
    const persisted: WorkflowRun[] = []
    let releaseFirst: (() => void) | undefined
    let firstStarted = false
    let collisionStarts = 0
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const scheduler = new ReviewScheduler(limitsFor({ maxAttempts: 1, maxQueued: 3 }), {
      persistRun: async (_workspace, run) => {
        persisted.push(run)
        return run
      },
      discardSnapshot: async () => undefined,
    })
    const first = requestFor(root, digest, {
      runner: {
        run: async () => {
          firstStarted = true
          await gate
          return { childId: 'child-a', completed: true, text: fencedPASS(digest) }
        },
      },
    })
    await scheduler.enqueue({
      workspace: root,
      run: first.run,
      request: first,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    await waitFor(async () => firstStarted)
    const queued = requestFor(root, 'b'.repeat(64), {
      runner: {
        run: async () => {
          collisionStarts += 1
          throw new Error('the discarded entry must not start a reviewer')
        },
      },
    })
    const collisionDigest = 'c'.repeat(64)
    let reprepareCalls = 0
    await scheduler.enqueue({
      workspace: root,
      run: queued.run,
      request: queued,
      rule: 'spec-review',
      change: 'auth',
      digest: 'b'.repeat(64),
      reprepare: async () => {
        reprepareCalls += 1
        return {
          kind: 'replaced',
          prepared: { specDigest: collisionDigest },
          digest: collisionDigest,
          liveDigest: collisionDigest,
        }
      },
    })
    // The incumbent holding the replacement identity waits in the queue.
    let releaseIncumbent: (() => void) | undefined
    const incumbentGate = new Promise<void>((resolve) => {
      releaseIncumbent = resolve
    })
    const incumbent = requestFor(root, collisionDigest, {
      runner: {
        run: async () => {
          await incumbentGate
          return { childId: 'child-c', completed: true, text: fencedPASS(collisionDigest) }
        },
      },
    })
    await scheduler.enqueue({
      workspace: root,
      run: incumbent.run,
      request: incumbent,
      rule: 'spec-review',
      change: 'auth',
      digest: collisionDigest,
    })
    releaseFirst?.()
    await waitFor(async () => persisted.some((run) => run.id === queued.run.id))
    const settledQueued = persisted.find((run) => run.id === queued.run.id)
    expect(settledQueued?.steps[0]?.state).toBe('failed')
    expect(settledQueued?.steps[0]?.reason).toContain(
      'live successor already holds this review identity',
    )
    expect(reprepareCalls).toBe(1)
    expect(collisionStarts).toBe(0)
    // The incumbent's PASS record is unchanged by the discarded entry.
    const record = JSON.parse(await readFile(recordPath(root), 'utf8')) as ReviewRecord
    expect(record.runId).toBe(first.run.id)
    expect(record.verdict).toBe('PASS')
    releaseIncumbent?.()
    await waitFor(async () => persisted.some((run) => run.id === incumbent.run.id))
    scheduler.dispose()
  })
})

/** Write a prior FINDINGS record so the next attempt takes the focused path. */
async function priorTaskFindings(root: string, digest: string): Promise<string> {
  const path = taskRecordPath(root)
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(
    path,
    `${JSON.stringify(
      {
        definition: 'task-review',
        rule: 'task-review',
        change: 'auth',
        phase: 'task',
        scope: 'task',
        taskId: TASK_ID,
        digest,
        verdict: 'FINDINGS',
        findings: [{ severity: 'P1', class: 'missing-test', title: 't', evidence: 'e', fix: 'f' }],
        reviewedTree: 'a'.repeat(40),
        target: { provider: 'codex-subagent' },
        time: '2026-11-14T00:00:00.000Z',
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  return path
}

/** A gated git seam: preparation reaches it and waits until released. */
function gatedGit(): {
  entered: Promise<void>
  release: () => void
  runGit: (args: readonly string[]) => Promise<Buffer>
} {
  let enter!: () => void
  let release!: () => void
  const entered = new Promise<void>((resolve) => {
    enter = resolve
  })
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  return {
    entered,
    release: () => release(),
    runGit: async (args) => {
      if (args[0] === 'diff') {
        enter()
        await gate
      }
      return Buffer.from('')
    },
  }
}

describe('review scheduler disposal during preparation', () => {
  it('starts no reviewer and discards the snapshot when disposal lands in preparation', async () => {
    const root = await workspace()
    const specDigest = 'a'.repeat(64)
    const priorDigest = reviewDigest({ scope: 'task', specDigest, tree: 'c'.repeat(40) })
    const recordPath = await priorTaskFindings(root, priorDigest)
    const git = gatedGit()
    let runnerCalls = 0
    const discarded: string[] = []
    const scheduler = new ReviewScheduler(limitsFor({ maxAttempts: 1, waitTimeoutMs: 10_000 }), {
      persistRun: async (_workspace, run) => run,
      discardSnapshot: async (_workspace, runId) => {
        discarded.push(runId)
      },
    })
    const runner: SubagentRunner = {
      run: async () => {
        runnerCalls += 1
        return { childId: 'child-1', completed: true, text: fencedPASS(priorDigest) }
      },
      waitForTeardown: async () => undefined,
    }
    const request = taskRequestFor(root, specDigest, {
      prepared: { specDigest, tree: 'b'.repeat(40) },
      runGit: git.runGit,
      runner,
    })
    const run = request.run
    const pending = scheduler.enqueue({
      workspace: root,
      run,
      request,
      rule: 'task-review',
      change: 'auth',
      taskId: TASK_ID,
      digest: priorDigest,
    })
    await git.entered
    scheduler.dispose()
    git.release()
    const admission = await pending
    expect(admission.kind).toBe('accepted')
    await waitFor(async () => discarded.includes(run.id))
    expect(runnerCalls).toBe(0)
    const record = JSON.parse(await readFile(recordPath, 'utf8')) as ReviewRecord
    expect(record.verdict).toBe('FINDINGS')
  })

  it('starts no reviewer when the run is fenced during preparation', async () => {
    const root = await workspace()
    const specDigest = 'a'.repeat(64)
    const priorDigest = reviewDigest({ scope: 'task', specDigest, tree: 'c'.repeat(40) })
    const recordPath = await priorTaskFindings(root, priorDigest)
    const git = gatedGit()
    let runnerCalls = 0
    const scheduler = new ReviewScheduler(limitsFor({ maxAttempts: 1, waitTimeoutMs: 10_000 }), {
      persistRun: async (_workspace, run) => run,
      discardSnapshot: async () => undefined,
    })
    const runner: SubagentRunner = {
      run: async () => {
        runnerCalls += 1
        return { childId: 'child-1', completed: true, text: fencedPASS(priorDigest) }
      },
    }
    const request = taskRequestFor(root, specDigest, {
      prepared: { specDigest, tree: 'b'.repeat(40) },
      runGit: git.runGit,
      runner,
    })
    const run = request.run
    const pending = scheduler.enqueue({
      workspace: root,
      run,
      request,
      rule: 'task-review',
      change: 'auth',
      taskId: TASK_ID,
      digest: priorDigest,
    })
    await git.entered
    scheduler.fence(run.id)
    git.release()
    const admission = await pending
    expect(admission.kind).toBe('accepted')
    await waitFor(async () => scheduler.liveRunById(run.id) === undefined, 5_000)
    expect(runnerCalls).toBe(0)
    const record = JSON.parse(await readFile(recordPath, 'utf8')) as ReviewRecord
    expect(record.verdict).toBe('FINDINGS')
    scheduler.dispose()
  })
})

describe('review scheduler unit ownership', () => {
  it('owns a unit across review rules because they share its snapshot path', async () => {
    const { root, digest } = await reviewWorkspace()
    const scheduler = new ReviewScheduler(limitsFor({ maxAttempts: 1 }), {
      persistRun: async (_workspace, run) => run,
      discardSnapshot: async () => undefined,
    })
    const pending = (): Promise<{ childId: string; completed: boolean }> =>
      new Promise(() => undefined)
    const first = requestFor(root, digest, { runner: { run: pending } })
    await scheduler.enqueue({
      workspace: root,
      run: first.run,
      request: first,
      rule: 'task-review',
      change: 'auth',
      taskId: 'a'.repeat(16),
      phase: 'task',
      digest,
    })
    // A second rule names the same change, task, and phase, so it shares the
    // unit's snapshot path and must see the live checkout as owned.
    expect(
      scheduler.liveUnit({
        workspace: root,
        rule: 'focused-rereview',
        change: 'auth',
        taskId: 'a'.repeat(16),
        phase: 'task',
      })?.id,
    ).toBe(first.run.id)
    expect(
      scheduler.liveUnit({
        workspace: root,
        rule: 'focused-rereview',
        change: 'auth',
        taskId: 'b'.repeat(16),
        phase: 'task',
      }),
    ).toBeUndefined()
    scheduler.dispose()
  })
})
