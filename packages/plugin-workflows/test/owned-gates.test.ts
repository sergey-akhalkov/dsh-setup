import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Definition } from '../src/host/definitions.ts'
import {
  adHocLaneFingerprint,
  codeChangedThisTurn,
  evaluateOwnedLaneGate,
  evaluateOwnedProgressGate,
  goalCompletionRefusal,
  type LaneAssignment,
  laneFingerprint,
  pruneLaneDecisions,
  type ReviewUnit,
  reviewRunSteer,
  reviewUnitSummary,
  reviewUnits,
  reviewUnitText,
  sectionCommandFits,
  sectionUnitIdentity,
  taskReviewEvidence,
  workerStartTag,
} from '../src/host/engine-gates.ts'
import type { GitRunner } from '../src/host/git.ts'
import { notePathFor, readProgressNote, writeProgressNote } from '../src/host/notes.ts'
import { type ReviewUnitSettlement, taskReviewCompletion } from '../src/host/parity.ts'
import { sectionRecordId, sectionSelector, taskIdOf, taskLanes } from '../src/host/tasks.ts'

/**
 * The engine-owned gate evidence surface: the note action writes the persisted
 * evidence, the active review owner's record store supplies a reviewed tick,
 * and the shared parity tables decide. Task 4.5's mixed-ownership coverage
 * calls `writeProgressNote` plus the gate evaluators directly.
 */

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

const PLAN = `# Tasks

## 1. Engine (lane 1, owns \`packages/engine/**\`)

- [ ] 1.1 Engine task

## 2. Docs (lane 2, owns \`docs/**\`)

- [ ] 2.1 Doc task
`
const IMPLEMENTATION_STATUS = ' M packages/engine/src/engine.ts\0'

/** A git seam whose status the test can change between a note and a close. */
function fakeGit(status: () => string, root: string): GitRunner {
  return async (args) => {
    const [command, sub] = args
    if (command === 'rev-parse' && sub === '--show-toplevel') {
      return Buffer.from(`${root}\n`)
    }
    if (command === 'rev-parse') return Buffer.from('a'.repeat(40))
    if (command === 'status') return Buffer.from(status())
    if (command === 'diff') return Buffer.from('')
    return Buffer.from('')
  }
}

async function workspace(plan = PLAN): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'workflows-gates-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const change = join(root, 'openspec', 'changes', 'change-a')
  await mkdir(change, { recursive: true })
  await writeFile(join(change, 'tasks.md'), plan, 'utf8')
  return root
}

/** The native task-review record the unit selection reads, with its verdict. */
async function writeTaskRecord(
  root: string,
  taskId: string,
  verdict: 'PASS' | 'ERROR',
): Promise<void> {
  const record = join(root, '.dsh', 'workflows', 'records', 'task-review', 'change-a', 'tasks')
  await mkdir(record, { recursive: true })
  await writeFile(
    join(record, `${taskId}.json`),
    JSON.stringify({
      definition: 'task-review',
      rule: 'task-review',
      change: 'change-a',
      phase: 'task',
      scope: 'task',
      taskId,
      digest: 'a'.repeat(64),
      verdict,
      findings: [],
      target: { provider: 'codex-subagent' },
      time: '2026-11-14T10:00:00.000Z',
    }),
    'utf8',
  )
}

/** The native task-review PASS the progress gate reads for a checked task. */
async function writeTaskPass(root: string, taskId: string): Promise<void> {
  await writeTaskRecord(root, taskId, 'PASS')
}

/** The committed portable approval the completion coverage reads. */
async function writePortablePass(root: string, taskId: string): Promise<void> {
  const reviews = join(root, 'openspec', 'changes', 'change-a', 'reviews')
  await mkdir(reviews, { recursive: true })
  await writeFile(
    join(reviews, `${taskId}.json`),
    JSON.stringify({
      rule: 'task-review',
      change: 'change-a',
      scope: 'task',
      taskId,
      digest: 'a'.repeat(64),
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent' },
      time: '2026-11-14T10:00:00.000Z',
    }),
    'utf8',
  )
}

/** The single-task plan the reopened/removed close regressions use. */
const FIRST_PLAN = '# Tasks\n\n- [ ] 1.1 First task\n'
const FIRST_CHECKED = '# Tasks\n\n- [x] 1.1 First task\n'

describe('the note action', () => {
  it('persists a digest-bound note that names its lane and writing session', async () => {
    const root = await workspace()
    const written = await writeProgressNote(
      root,
      {
        change: 'change-a',
        task: '2.1 Doc task',
        status: 'in-progress',
        reason: 'docs stay serial',
      },
      {
        runGit: fakeGit(() => IMPLEMENTATION_STATUS, root),
        now: 1_000,
        session: 'session-1',
      },
    )
    expect(written.lane).toBe('2. Docs (lane 2, owns `docs/**`)')
    expect(written.text).toContain(notePathFor('change-a'))
    const note = await readProgressNote(root, 'change-a')
    expect(note?.taskId).toBe(taskIdOf('Doc task'))
    expect(note?.session).toBe('session-1')
    expect(note?.worktreeDigest).toMatch(/^[0-9a-f]{64}$/u)
    expect(JSON.parse(await readFile(join(root, notePathFor('change-a')), 'utf8'))).toMatchObject({
      lane: '2. Docs (lane 2, owns `docs/**`)',
      session: 'session-1',
    })
  })

  it('accepts a checked task in a serial note and refuses an unknown change', async () => {
    const root = await workspace(PLAN.replace('- [ ] 2.1', '- [x] 2.1'))
    // A fully checked plan still needs the serial-lane note: the checked state
    // itself is not a refusal, only its missing task-review PASS is.
    await writeProgressNote(
      root,
      { change: 'change-a', task: '2.1 Doc task', status: 'blocked' },
      { runGit: fakeGit(() => IMPLEMENTATION_STATUS, root) },
    )
    await expect(
      writeProgressNote(
        root,
        { change: 'missing', task: '2.1 Doc task', status: 'blocked' },
        { runGit: fakeGit(() => IMPLEMENTATION_STATUS, root) },
      ),
    ).rejects.toThrow(/no readable tasks\.md/u)
  })
})

describe('the goal-complete guard', () => {
  const taskReview = { id: 'task-review' } as unknown as Definition

  it('refuses an unnumbered checked task that the task parser cannot match', async () => {
    const root = await workspace('# Tasks\n\n- [x] Implement feature\n')
    const refusal = await goalCompletionRefusal({
      workspace: root,
      definitions: [taskReview],
      exec: { name: 'update_goal', arguments: { action: 'complete' } },
    })
    expect(refusal).toContain('goal completion refused')
    expect(refusal).toContain('is not a numbered task')
  })
})

describe('the owned work-progress gate', () => {
  it('accepts a current note and refuses it after the worktree moves', async () => {
    const root = await workspace()
    let status = IMPLEMENTATION_STATUS
    const runGit = fakeGit(() => status, root)
    const calls = [
      {
        callId: 'write-1',
        name: 'write',
        arguments: { file_path: 'packages/engine/src/engine.ts' },
        ok: true,
        at: 1_000,
        turn: 1,
      },
    ]
    expect(codeChangedThisTurn(calls, root, 1)).toBe(true)
    await writeProgressNote(
      root,
      { change: 'change-a', task: '1.1 Engine task', status: 'in-progress', reason: 'spanning' },
      { runGit, now: 1_000 },
    )
    const current = await evaluateOwnedProgressGate({
      workspace: root,
      change: 'change-a',
      calls,
      turn: 1,
      codeChanged: true,
      runGit,
    })
    expect(current.decision).toBe('allow')

    status = ' M packages/engine/src/engine.ts\n M packages/engine/src/other.ts\0'
    const stale = await evaluateOwnedProgressGate({
      workspace: root,
      change: 'change-a',
      calls,
      turn: 1,
      codeChanged: true,
      runGit,
    })
    expect(stale.decision).toBe('refuse')
    expect(stale.reason).toContain('without a reviewed tick or a current note')
    expect(stale.steer).toContain('stale')
    expect(stale.steer).toContain('workflows { action: "note"')
  })

  it('offers only the note remedy, naming a checked task, when every task is checked', async () => {
    const root = await workspace('# Tasks\n\n- [x] 1.1 First task\n')
    const decision = await evaluateOwnedProgressGate({
      workspace: root,
      change: 'change-a',
      calls: [],
      turn: 1,
      codeChanged: true,
      runGit: fakeGit(() => IMPLEMENTATION_STATUS, root),
    })
    expect(decision.decision).toBe('refuse')
    // There is no task left to tick: the note names a checked task by its id.
    expect(decision.steer).toContain(taskIdOf('First task'))
    expect(decision.steer).toContain('workflows { action: "note"')
    expect(decision.steer).not.toContain('Tick the task')
    expect(decision.steer).not.toContain('definitionId:')
  })

  it('keeps the tick plus start remedy while an unchecked task exists', async () => {
    const root = await workspace()
    const decision = await evaluateOwnedProgressGate({
      workspace: root,
      change: 'change-a',
      calls: [],
      turn: 1,
      codeChanged: true,
      runGit: fakeGit(() => IMPLEMENTATION_STATUS, root),
    })
    expect(decision.decision).toBe('refuse')
    expect(decision.steer).toContain('Tick the task and run workflows(action: "start"')
    expect(decision.steer).toContain(`task: "${taskIdOf('Engine task')}"`)
  })

  it('reports a missing note as a missing note, never as an unavailable digest', async () => {
    const root = await workspace()
    const decision = await evaluateOwnedProgressGate({
      workspace: root,
      change: 'change-a',
      calls: [],
      turn: 1,
      codeChanged: true,
      runGit: fakeGit(() => IMPLEMENTATION_STATUS, root),
    })
    expect(decision.decision).toBe('refuse')
    expect(decision.steer).toContain('no progress note for this change')
    expect(decision.steer).not.toContain('(unavailable)')
    expect(decision.steer).not.toContain('the current worktree digest is')
    expect(decision.steer).not.toContain('stale')
  })

  it('names an unreadable digest as the cause when a note exists', async () => {
    const root = await workspace()
    const runGit = fakeGit(() => IMPLEMENTATION_STATUS, root)
    await writeProgressNote(
      root,
      { change: 'change-a', task: '1.1 Engine task', status: 'in-progress', reason: 'spanning' },
      { runGit, now: 1_000 },
    )
    const failing: GitRunner = async (args) => {
      const [command, sub] = args
      if (command === 'rev-parse' && sub === '--show-toplevel') return Buffer.from(`${root}\n`)
      if (command === 'rev-parse') return Buffer.from('a'.repeat(40))
      throw new Error('git failed')
    }
    const decision = await evaluateOwnedProgressGate({
      workspace: root,
      change: 'change-a',
      calls: [],
      turn: 1,
      codeChanged: true,
      runGit: failing,
    })
    expect(decision.decision).toBe('refuse')
    expect(decision.steer).toContain('worktree digest could not be read')
    expect(decision.steer).toContain('retry the close after the git state is readable')
  })

  it('reads no worktree digest when no note exists', async () => {
    const root = await workspace()
    let calls = 0
    const base = fakeGit(() => IMPLEMENTATION_STATUS, root)
    const counting: GitRunner = async (...parameters) => {
      calls += 1
      return await base(...parameters)
    }
    const decision = await evaluateOwnedProgressGate({
      workspace: root,
      change: 'change-a',
      calls: [],
      turn: 1,
      codeChanged: true,
      runGit: counting,
    })
    expect(decision.decision).toBe('refuse')
    expect(calls).toBe(0)
  })

  it('matches the marker-bound taskRule in the record store', async () => {
    const root = await workspace(FIRST_PLAN)
    const taskId = taskIdOf('First task')
    const directory = join(
      root,
      '.dsh',
      'workflows',
      'records',
      'focused-rereview',
      'change-a',
      'tasks',
    )
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, `${taskId}.json`),
      JSON.stringify({
        rule: 'focused-rereview',
        change: 'change-a',
        phase: 'task',
        scope: 'task',
        taskId,
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-11-08T00:00:00.000Z',
      }),
      'utf8',
    )
    await writeFile(
      join(root, 'openspec', 'review-approval.json'),
      JSON.stringify({ version: 1, archiveGate: true, taskRule: 'focused-rereview' }),
      'utf8',
    )
    expect(await taskReviewEvidence(root, 'change-a', taskId)).toBe(true)
  })

  it('refuses task records supplied through a linked record store', async () => {
    const root = await workspace(FIRST_CHECKED)
    const taskId = taskIdOf('First task')
    const outside = await mkdtemp(join(tmpdir(), 'workflows-gates-outside-'))
    cleanups.push(async () => {
      await rm(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    })
    await writeFile(
      join(outside, `${taskId}.json`),
      JSON.stringify({
        rule: 'task-review',
        change: 'change-a',
        phase: 'task',
        scope: 'task',
        taskId,
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-11-08T00:00:00.000Z',
      }),
      'utf8',
    )
    const store = join(root, '.dsh', 'workflows', 'records', 'task-review', 'change-a')
    await mkdir(store, { recursive: true })
    await symlink(outside, join(store, 'tasks'), 'junction')
    expect(await taskReviewEvidence(root, 'change-a', taskId)).toBe(false)
    const units = await reviewUnits(root, 'change-a')
    expect(units?.some((unit) => unit.missing.some((task) => task.id === taskId))).toBe(true)
  })

  it('reads a native PASS for a newly checked task from the workflows store', async () => {
    const root = await workspace(FIRST_PLAN)
    const taskId = taskIdOf('First task')
    await writeTaskPass(root, taskId)
    expect(await taskReviewEvidence(root, 'change-a', taskId)).toBe(true)
    await writeFile(
      join(root, 'openspec', 'changes', 'change-a', 'tasks.md'),
      FIRST_CHECKED,
      'utf8',
    )
    const calls = [
      {
        callId: 'tick-1',
        name: 'write',
        arguments: { file_path: 'openspec/changes/change-a/tasks.md' },
        ok: true,
        turn: 1,
        before: FIRST_PLAN,
        after: FIRST_CHECKED,
      },
    ]
    const decision = await evaluateOwnedProgressGate({
      workspace: root,
      change: 'change-a',
      calls,
      turn: 1,
      codeChanged: true,
      runGit: fakeGit(() => IMPLEMENTATION_STATUS, root),
    })
    expect(decision.decision).toBe('allow')
  })

  it('refuses a reviewed tick whose task was reopened before the close', async () => {
    const root = await workspace(FIRST_PLAN)
    const taskId = taskIdOf('First task')
    await writeTaskPass(root, taskId)
    const calls = [
      {
        callId: 'tick-1',
        name: 'write',
        arguments: { file_path: 'openspec/changes/change-a/tasks.md' },
        ok: true,
        turn: 1,
        before: FIRST_PLAN,
        after: FIRST_CHECKED,
      },
      {
        callId: 'reopen-1',
        name: 'write',
        arguments: { file_path: 'openspec/changes/change-a/tasks.md' },
        ok: true,
        turn: 1,
        before: FIRST_CHECKED,
        after: FIRST_PLAN,
      },
    ]
    const decision = await evaluateOwnedProgressGate({
      workspace: root,
      change: 'change-a',
      calls,
      turn: 1,
      codeChanged: true,
      runGit: fakeGit(() => IMPLEMENTATION_STATUS, root),
    })
    expect(decision.decision).toBe('refuse')
    expect(decision.reason).toContain('without a reviewed tick or a current note')
  })

  it('refuses a reviewed tick whose task was removed before the close', async () => {
    const root = await workspace(FIRST_PLAN)
    const taskId = taskIdOf('First task')
    await writeTaskPass(root, taskId)
    const removed = '# Tasks\n'
    await writeFile(join(root, 'openspec', 'changes', 'change-a', 'tasks.md'), removed, 'utf8')
    const calls = [
      {
        callId: 'tick-1',
        name: 'write',
        arguments: { file_path: 'openspec/changes/change-a/tasks.md' },
        ok: true,
        turn: 1,
        before: FIRST_PLAN,
        after: FIRST_CHECKED,
      },
      {
        callId: 'remove-1',
        name: 'write',
        arguments: { file_path: 'openspec/changes/change-a/tasks.md' },
        ok: true,
        turn: 1,
        before: FIRST_CHECKED,
        after: removed,
      },
    ]
    const decision = await evaluateOwnedProgressGate({
      workspace: root,
      change: 'change-a',
      calls,
      turn: 1,
      codeChanged: true,
      runGit: fakeGit(() => IMPLEMENTATION_STATUS, root),
    })
    expect(decision.decision).toBe('refuse')
    expect(decision.reason).toContain('without a reviewed tick or a current note')
  })
})

describe('the owned lane-assignment gate', () => {
  const implementation = [
    {
      callId: 'write-1',
      name: 'write',
      arguments: { file_path: 'packages/engine/src/engine.ts' },
      ok: true,
      turn: 1,
    },
  ]

  /** One lane's live assignment with the fingerprint the current plan computes. */
  function assignmentFor(
    root: string,
    title: string,
    options: { readonly fingerprint?: string; readonly mode?: 'read' | 'write' } = {},
  ): LaneAssignment {
    const lane = taskLanes(
      readFileSync(join(root, 'openspec', 'changes', 'change-a', 'tasks.md'), 'utf8'),
    ).find((entry) => entry.title === title)
    if (lane === undefined) throw new Error(`no lane "${title}"`)
    return {
      laneKey: title,
      fingerprint: options.fingerprint ?? laneFingerprint('change-a', lane),
      handle: 'child-1',
      callId: 'worker-1',
      mode: options.mode ?? lane.mode,
      ...(options.mode === 'read' ? {} : { root: '/tmp/wt-x' }),
    }
  }

  /** One checkpoint record the plan gate reads for current/blocked evidence. */
  async function writeCheckpoint(
    root: string,
    lanes: readonly Record<string, unknown>[],
    options: { readonly session?: string; readonly turn?: number } = {},
  ): Promise<void> {
    const session = options.session ?? 'session-1'
    const directory = join(
      root,
      '.dsh',
      'work-checkpoints',
      createHash('sha256').update(session).digest('hex').slice(0, 16),
    )
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, `${String(options.turn ?? 1)}.json`),
      JSON.stringify({ checkpoint: `checkpoint-1-aaaaaaaa`, lanes }),
      'utf8',
    )
  }

  it('reports one unassigned non-serial lane with owned paths and a write checkout', async () => {
    const root = await workspace()
    const decision = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
    })
    expect(decision.decision).toBe('refuse')
    expect(decision.lanes?.map((lane) => lane.title)).toEqual([
      '1. Engine (lane 1, owns `packages/engine/**`)',
      '2. Docs (lane 2, owns `docs/**`)',
    ])
    const steer = decision.steer ?? ''
    expect(steer).toContain('git add -A :/; git add -f ":(top)openspec/changes/change-a"')
    expect(steer).toContain('git commit --allow-empty -m "lane checkpoint before fan-out"')
    // Execution order: commit, the sibling checkout, then the exact worker call.
    expect(steer.indexOf('lane checkpoint before fan-out')).toBeLessThan(
      steer.indexOf('git worktree add ../wt-change-a-1 -b lane-change-a-1'),
    )
    expect(steer.indexOf('git worktree add ../wt-change-a-1')).toBeLessThan(
      steer.indexOf('subagent('),
    )
    expect(steer).toContain('description: "lane-tag: change-a#1.')
    expect(steer).toContain('cwd: "../wt-change-a-1"')
    expect(steer).toContain('Do not tick tasks.md')
    expect(steer).toContain('Work only inside packages/engine/**')
    // A lone independent lane gets its worker call alone: no serial note.
    expect(steer).not.toContain('workflows { action: "note"')

    // A second lane with a shared resource gets the per-lane serial note.
    const shared = await workspace(`# Tasks

## 1. Engine (lane 1, owns \`packages/engine/**\`, \`resource:stand\`)

- [ ] 1.1 Engine task

## 2. Docs (lane 2, owns \`docs/**\`, \`resource:stand\`)

- [ ] 2.1 Doc task
`)
    const sharedDecision = await evaluateOwnedLaneGate({
      workspace: shared,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
    })
    expect(sharedDecision.steer).toContain('reason: "serial on resource:stand"')
  })

  it('leaves the lane assigned only while its live fingerprint matches', async () => {
    const root = await workspace()
    const decision = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
      assignments: [assignmentFor(root, '1. Engine (lane 1, owns `packages/engine/**`)')],
    })
    expect(decision.decision).toBe('refuse')
    expect(decision.lanes?.map((lane) => lane.n)).toEqual([2])

    const renamed = await workspace(PLAN.replace('1. Engine', '1. Runtime'))
    const stale = await evaluateOwnedLaneGate({
      workspace: renamed,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
      assignments: [
        assignmentFor(root, '1. Engine (lane 1, owns `packages/engine/**`)', {
          fingerprint: '0'.repeat(16),
        }),
      ],
    })
    expect(stale.lanes?.map((lane) => lane.n)).toEqual([1, 2])
  })

  it('fails open on an unreadable plan, no headings, and a lane without owned paths', async () => {
    const missing = await workspace()
    await rm(join(missing, 'openspec', 'changes', 'change-a', 'tasks.md'))
    expect(
      (
        await evaluateOwnedLaneGate({
          workspace: missing,
          change: 'change-a',
          calls: implementation,
          turn: 1,
          codeChanged: true,
          session: 'session-1',
        })
      ).decision,
    ).toBe('allow')
    const bare = await workspace('# Tasks\n\n- [ ] 1.1 An untracked task\n')
    expect(
      (
        await evaluateOwnedLaneGate({
          workspace: bare,
          change: 'change-a',
          calls: implementation,
          turn: 1,
          codeChanged: true,
          session: 'session-1',
        })
      ).decision,
    ).toBe('allow')
    const noPaths = await workspace('# Tasks\n\n## 1. Only (no paths)\n\n- [ ] 1.1 Task\n')
    expect(
      (
        await evaluateOwnedLaneGate({
          workspace: noPaths,
          change: 'change-a',
          calls: implementation,
          turn: 1,
          codeChanged: true,
          session: 'session-1',
        })
      ).decision,
    ).toBe('allow')
  })

  it('reports exactly one remaining lane', async () => {
    const root = await workspace(
      `# Tasks

## 1. Engine (lane 1, owns \`packages/engine/**\`)

- [x] 1.1 Engine task

## 2. Docs (lane 2, owns \`docs/**\`)

- [ ] 2.1 Doc task
`,
    )
    const decision = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
    })
    expect(decision.decision).toBe('refuse')
    expect(decision.lanes?.map((lane) => lane.n)).toEqual([2])
  })

  it('selects at most one current lane from the tick when no checkpoint exists', async () => {
    const root = await workspace()
    const decision = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
      retainedTicks: [taskIdOf('Doc task')],
    })
    expect(decision.lanes?.map((lane) => lane.n)).toEqual([1])
  })

  it('keeps a lead-owned checkpoint lane current against a conflicting tick', async () => {
    const root = await workspace()
    await writeCheckpoint(root, [
      {
        id: 'change-a#1',
        owner: 'lead',
        scope: ['packages/engine/**'],
        state: 'running',
        blockedBy: [],
      },
    ])
    // The tick names lane 2, but the running lead lane A is current and B still
    // needs its worker.
    const decision = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
      retainedTicks: [taskIdOf('Doc task')],
    })
    expect(decision.decision).toBe('refuse')
    expect(decision.lanes?.map((lane) => lane.n)).toEqual([2])
  })

  it('does not let a note for a worker-owned lane suppress its worker', async () => {
    const root = await workspace()
    await writeCheckpoint(root, [
      {
        id: 'change-a#1',
        owner: 'lane-one',
        scope: ['packages/engine/**'],
        state: 'running',
        blockedBy: [],
      },
    ])
    await writeProgressNote(
      root,
      { change: 'change-a', task: '1.1 Engine task', status: 'in-progress', reason: 'worker lane' },
      { runGit: fakeGit(() => IMPLEMENTATION_STATUS, root), session: 'session-1' },
    )
    const decision = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
    })
    expect(decision.lanes?.map((lane) => lane.n)).toEqual([1, 2])
  })

  it('suppresses a heading whose checkpoint lane is blocked or has an unmet dependency', async () => {
    const root = await workspace()
    await writeCheckpoint(root, [
      {
        id: 'change-a#1',
        owner: 'lane-one',
        scope: ['packages/engine/**'],
        state: 'running',
        blockedBy: [],
      },
      {
        id: 'change-a#2',
        owner: 'lane-two',
        scope: ['docs/**'],
        state: 'running',
        blockedBy: ['change-a#1'],
      },
    ])
    const decision = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
      assignments: [assignmentFor(root, '1. Engine (lane 1, owns `packages/engine/**`)')],
    })
    // Lane 2 is dependency-blocked, so no worker call is printed for it.
    expect(decision.decision).toBe('allow')
  })

  it('refuses overlapping headings with only the merge remedy', async () => {
    const root = await workspace(
      `# Tasks

## 1. Engine (owns \`src/**\`)

- [ ] 1.1 Engine task

## 2. Runtime (owns \`src/file.ts\`)

- [ ] 2.1 Runtime task
`,
    )
    const decision = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
    })
    expect(decision.decision).toBe('refuse')
    expect(decision.steer).toContain('overlap in change "change-a"')
    expect(decision.steer).toContain('Merge them into one heading')
    expect(decision.steer).not.toContain('blockedBy')
  })

  it('keeps src/** disjoint from src2/file.ts', async () => {
    const root = await workspace(
      `# Tasks

## 1. Engine (owns \`src/**\`)

- [ ] 1.1 Engine task

## 2. Runtime (owns \`src2/file.ts\`)

- [ ] 2.1 Runtime task
`,
    )
    const decision = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
    })
    expect(decision.lanes?.map((lane) => lane.n)).toEqual([1, 2])
  })

  it('treats a root-level filename as an owned path and a write lane', async () => {
    const root = await workspace(
      '# Tasks\n\n## 1. Notes (owns `CHANGELOG.md`)\n\n- [ ] 1.1 Add the entry\n',
    )
    const decision = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
    })
    expect(decision.lanes?.map((lane) => lane.title)).toEqual(['1. Notes (owns `CHANGELOG.md`)'])
    expect(decision.steer).toContain('git worktree add ../wt-change-a-1 -b lane-change-a-1')
    expect(decision.steer).toContain('cwd: "../wt-change-a-1"')
  })

  it('gives a read lane the lead root without a checkout', async () => {
    const root = await workspace(
      '# Tasks\n\n## 1. Read (owns `docs/**`, `mode: read`)\n\n- [ ] 1.1 Read it\n',
    )
    const decision = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
    })
    expect(decision.steer).toContain('cwd: "."')
    expect(decision.steer).not.toContain('git worktree add')
  })

  it('excludes the serial tail while an earlier lane is unfinished and makes it eligible after', async () => {
    const TAIL = `# Tasks

## 1. Engine (owns \`src/**\`)

- [ ] 1.1 Engine task

## 2. Docs (owns \`docs/**\`)

- [ ] 2.1 Doc task

## 3. Merge (serial, \`resource:merge-gate\`)

- [ ] 3.1 Integrate
`
    const root = await workspace(TAIL)
    const held = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
    })
    expect(held.lanes?.map((lane) => lane.n)).toEqual([1, 2])
    // The tail becomes eligible once every earlier non-serial lane is complete.
    const complete = await workspace(
      TAIL.replace('- [ ] 1.1', '- [x] 1.1').replace('- [ ] 2.1', '- [x] 2.1'),
    )
    const eligible = await evaluateOwnedLaneGate({
      workspace: complete,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
    })
    expect(eligible.decision).toBe('allow')
    // Once the session ticks it, the unchecked tail is current.
    const ticked = await evaluateOwnedLaneGate({
      workspace: complete,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
      retainedTicks: [taskIdOf('Integrate')],
    })
    expect(ticked.decision).toBe('allow')
    // A middle `serial` heading without a shared resource stays gated.
    const middle = await workspace(
      `# Tasks

## 1. Serial cleanup (owns \`docs/**\`)

- [ ] 1.1 Clean up

## 2. Docs (owns \`notes/**\`)

- [ ] 2.1 Document
`,
    )
    const gated = await evaluateOwnedLaneGate({
      workspace: middle,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
    })
    expect(gated.lanes?.map((lane) => lane.n)).toEqual([1, 2])
    // A final `serial` heading without a resource is gated work, not the tail.
    const bare = await workspace(
      `# Tasks

## 1. Engine (owns \`src/**\`)

- [ ] 1.1 Engine task

## 2. Wrap-up (serial, owns \`notes/**\`)

- [ ] 2.1 Wrap up
`,
    )
    const bareEnd = await evaluateOwnedLaneGate({
      workspace: bare,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
      retainedTicks: [taskIdOf('Engine task')],
    })
    expect(bareEnd.lanes?.map((lane) => lane.n)).toEqual([2])
  })

  it('never serializes a lane from a longer resource name', async () => {
    const root = await workspace(
      `# Tasks

## 1. Engine (owns \`src/**\`, \`resource:ci\`)

- [ ] 1.1 Engine task

## 2. Docs (owns \`docs/**\`, \`resource:ci\`)

- [ ] 2.1 Doc task
`,
    )
    const runGit = fakeGit(() => IMPLEMENTATION_STATUS, root)
    await writeProgressNote(
      root,
      {
        change: 'change-a',
        task: '1.1 Engine task',
        status: 'in-progress',
        reason: 'serial on resource:ci-linux',
      },
      { runGit, session: 'session-1' },
    )
    const noted = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
      runGit,
    })
    // The note names ci-linux; neither heading declared it, so both stay gated.
    expect(noted.lanes?.map((lane) => lane.n)).toEqual([1, 2])
  })

  it('keeps one serial decision per lane when a peer writes its own note', async () => {
    const plan = `# Tasks

## 1. Engine (owns \`src/**\`, \`resource:stand\`)

- [ ] 1.1 Engine task

## 2. Docs (owns \`docs/**\`, \`resource:stand\`)

- [ ] 2.1 Doc task

## 3. Notes (owns \`notes/**\`, \`resource:stand\`)

- [ ] 3.1 Note task
`
    const root = await workspace(plan)
    const runGit = fakeGit(() => IMPLEMENTATION_STATUS, root)
    const note = (task: string) =>
      writeProgressNote(
        root,
        { change: 'change-a', task, status: 'in-progress', reason: 'serial on resource:stand' },
        { runGit, session: 'session-1' },
      )
    const lanes = async (): Promise<number[] | undefined> =>
      (
        await evaluateOwnedLaneGate({
          workspace: root,
          change: 'change-a',
          calls: implementation,
          turn: 1,
          codeChanged: true,
          session: 'session-1',
          runGit,
        })
      ).lanes?.map((lane) => lane.n)
    // One note file would forget the first lane; each keeps its own decision.
    await note('2.1 Doc task')
    await note('3.1 Note task')
    expect(await lanes()).toEqual([1])
    // Lane 2 completes: its decision expires, so reopening it needs a new note.
    const tasks = join(root, 'openspec', 'changes', 'change-a', 'tasks.md')
    await writeFile(tasks, plan.replace('- [ ] 2.1', '- [x] 2.1'), 'utf8')
    await pruneLaneDecisions(root, 'change-a', new Map(), { session: 'session-1' })
    await writeFile(tasks, plan.replace('- [ ] 2.1', '- [x] 2.1\n- [ ] 2.2 Doc follow-up'), 'utf8')
    expect(await lanes()).toEqual([1, 2])

    // No runnable peer shares the resource: lane 3's stored decision stops
    // serializing once both other lanes complete.
    await writeFile(
      tasks,
      plan.replace('- [ ] 1.1', '- [x] 1.1').replace('- [ ] 2.1', '- [x] 2.1'),
      'utf8',
    )
    expect(await lanes()).toEqual([3])
  })

  it('revalidates a middle-lane serial note against its current peers', async () => {
    const root = await workspace(
      `# Tasks

## 1. Engine (owns \`src/**\`, \`resource:stand\`)

- [ ] 1.1 Engine task

## 2. Docs (owns \`docs/**\`, \`resource:stand\`)

- [ ] 2.1 Doc task
`,
    )
    const runGit = fakeGit(() => IMPLEMENTATION_STATUS, root)
    await writeProgressNote(
      root,
      {
        change: 'change-a',
        task: '1.1 Engine task',
        status: 'in-progress',
        reason: 'serial on resource:stand',
      },
      { runGit, session: 'session-1' },
    )
    const noted = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
      runGit,
    })
    expect(noted.lanes?.map((lane) => lane.n)).toEqual([2])
    // The only peer naming the resource completes, so the note no longer
    // serializes its lane.
    const completed = await workspace(
      `# Tasks

## 1. Engine (owns \`src/**\`, \`resource:stand\`)

- [ ] 1.1 Engine task

## 2. Docs (owns \`docs/**\`, \`resource:stand\`)

- [x] 2.1 Doc task
`,
    )
    await writeProgressNote(
      completed,
      {
        change: 'change-a',
        task: '1.1 Engine task',
        status: 'in-progress',
        reason: 'serial on resource:stand',
      },
      { runGit: fakeGit(() => IMPLEMENTATION_STATUS, completed), session: 'session-1' },
    )
    const reopened = await evaluateOwnedLaneGate({
      workspace: completed,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
      runGit,
    })
    expect(reopened.lanes?.map((lane) => lane.n)).toEqual([1])
  })

  it('ends a serial decision when its unfinished peer drops the shared resource', async () => {
    const plan = `# Tasks

## 1. Engine (owns \`src/**\`, \`resource:stand\`)

- [ ] 1.1 Engine task

## 2. Docs (owns \`docs/**\`, \`resource:stand\`)

- [ ] 2.1 Doc task
`
    const root = await workspace(plan)
    const runGit = fakeGit(() => IMPLEMENTATION_STATUS, root)
    await writeProgressNote(
      root,
      {
        change: 'change-a',
        task: '1.1 Engine task',
        status: 'in-progress',
        reason: 'serial on resource:stand',
      },
      { runGit, session: 'session-1' },
    )
    const lanes = async (): Promise<number[] | undefined> =>
      (
        await evaluateOwnedLaneGate({
          workspace: root,
          change: 'change-a',
          calls: implementation,
          turn: 1,
          codeChanged: true,
          session: 'session-1',
          runGit,
        })
      ).lanes?.map((lane) => lane.n)
    // The note serializes lane 1 only while lane 2 names the resource.
    expect(await lanes()).toEqual([2])
    // The unfinished peer drops the resource: the note decides nothing.
    await writeFile(
      join(root, 'openspec', 'changes', 'change-a', 'tasks.md'),
      plan.replace('`docs/**`, `resource:stand`', '`docs/**`'),
      'utf8',
    )
    expect(await lanes()).toEqual([1, 2])
  })

  it('does not treat a serial note without a shared resource as serial', async () => {
    const root = await workspace()
    await writeProgressNote(
      root,
      { change: 'change-a', task: '1.1 Engine task', status: 'in-progress', reason: 'serial' },
      { runGit: fakeGit(() => IMPLEMENTATION_STATUS, root), session: 'session-1' },
    )
    const decision = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
    })
    expect(decision.lanes?.map((lane) => lane.n)).toEqual([1, 2])
  })

  it('changes an ad-hoc lane fingerprint when its scope, mode, or owner changes', () => {
    const lane = { id: 'docs', owner: 'lane-docs', scope: ['docs'], mode: 'write' }
    const base = adHocLaneFingerprint(lane)
    expect(adHocLaneFingerprint({ ...lane })).toBe(base)
    expect(adHocLaneFingerprint({ ...lane, scope: ['notes'] })).not.toBe(base)
    expect(adHocLaneFingerprint({ ...lane, mode: 'read' })).not.toBe(base)
    expect(adHocLaneFingerprint({ ...lane, owner: 'lead' })).not.toBe(base)
  })
})

describe('the kept lane decisions', () => {
  it('prunes a completed or removed lane', async () => {
    const root = await workspace()
    const decisions = new Map<string, 'assigned' | 'serial'>([
      ['1. Engine (lane 1, owns `packages/engine/**`)', 'assigned'],
      ['2. Docs (lane 2, owns `docs/**`)', 'serial'],
      ['3. Gone (owns `src/**`)', 'assigned'],
    ])
    await pruneLaneDecisions(root, 'change-a', decisions, {
      session: 'session-1',
    })
    expect([...decisions.keys()]).toEqual([
      '1. Engine (lane 1, owns `packages/engine/**`)',
      '2. Docs (lane 2, owns `docs/**`)',
    ])
    // A completed lane is pruned even while its heading stays in the plan.
    const completed = await workspace(PLAN.replace('- [ ] 1.1', '- [x] 1.1'))
    const kept = new Map<string, 'assigned' | 'serial'>([
      ['1. Engine (lane 1, owns `packages/engine/**`)', 'assigned'],
    ])
    await pruneLaneDecisions(completed, 'change-a', kept, {
      session: 'session-1',
    })
    expect(kept.size).toBe(0)
  })

  it('drops its own serial note when the lane completes and keeps another session note', async () => {
    const root = await workspace()
    const runGit = fakeGit(() => IMPLEMENTATION_STATUS, root)
    const tasks = join(root, 'openspec', 'changes', 'change-a', 'tasks.md')
    const noteInput = {
      change: 'change-a',
      task: '2.1 Doc task',
      status: 'in-progress',
      reason: 'serial',
    } as const
    // Another session's note is that session's evidence.
    await writeProgressNote(root, noteInput, { runGit, session: 'session-2' })
    await writeFile(tasks, PLAN.replace('- [ ] 2.1', '- [x] 2.1'), 'utf8')
    await pruneLaneDecisions(root, 'change-a', new Map(), { session: 'session-1' })
    expect(await readProgressNote(root, 'change-a')).toBeDefined()
    await pruneLaneDecisions(root, 'change-a', new Map(), { session: 'session-2' })
    expect(await readProgressNote(root, 'change-a')).toBeUndefined()
  })
})

/** A section whose checked tasks can be partly approved, plus an off-section lane. */
const SECTIONED_PLAN = `# Tasks

## 1. Engine (lane 1, owns \`packages/engine/**\`)

- [x] 1.1 Engine task
- [x] 1.2 Engine follow-up
- [x] 1.3 Engine cleanup
- [ ] 1.4 Pending engine task

## 2. Docs (lane 2, owns \`docs/**\`)

- [x] 2.1 Doc task
`

/** The same plan with every task checked, for the completion steer. */
const DONE_PLAN = `# Tasks

## 1. Engine (lane 1, owns \`packages/engine/**\`)

- [x] 1.1 Engine task
- [x] 1.2 Engine follow-up

## 2. Docs (lane 2, owns \`docs/**\`)

- [x] 2.1 Doc task
`

/** The first selected unit; selection produced none when this throws. */
async function firstUnit(root: string): Promise<ReviewUnit> {
  const unit = (await reviewUnits(root, 'change-a'))?.[0]
  if (unit === undefined) throw new Error('no review unit was selected')
  return unit
}

describe('the lane-first review units', () => {
  it('selects one section unit covering every checked task for two missing records', async () => {
    const root = await workspace(SECTIONED_PLAN)
    await writeTaskPass(root, taskIdOf('Doc task'))
    const units = await reviewUnits(root, 'change-a')
    expect(units).toHaveLength(1)
    expect(units?.[0]?.section).toEqual({
      key: '1',
      title: '1. Engine (lane 1, owns `packages/engine/**`)',
    })
    expect(units?.[0]?.covered.map((task) => task.number)).toEqual(['1.1', '1.2', '1.3'])
    expect(units?.[0]?.missing.map((task) => task.number)).toEqual(['1.1', '1.2', '1.3'])
  })

  it('groups a tab-separated section heading through the shared section parser', async () => {
    const root = await workspace(
      '# Tasks\n\n##\t1. Engine\n\n- [x] 1.1 First task\n- [x] 1.2 Second task\n- [ ] 1.3 Pending\n',
    )
    const units = await reviewUnits(root, 'change-a')
    expect(units).toHaveLength(1)
    expect(units?.[0]?.section).toEqual({ key: '1', title: '1. Engine' })
    expect(units?.[0]?.covered.map((task) => task.number)).toEqual(['1.1', '1.2'])
  })

  it('keeps per-task units when two headings share one section key', async () => {
    const root = await workspace(
      '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 First task\n- [x] 1.2 Second task\n\n## 1. Docs\n\n- [x] 1.3 Third task\n',
    )
    const units = await reviewUnits(root, 'change-a')
    expect(units?.every((unit) => unit.section === undefined)).toBe(true)
    expect(units?.map((unit) => unit.missing.map((task) => task.number))).toEqual([
      ['1.1'],
      ['1.2'],
      ['1.3'],
    ])
  })

  it('keeps the per-task unit for a section the resolver cannot select', async () => {
    // "Setup" matches the bare title of "1. Setup" case-insensitively, so the
    // resolver rejects the bare key; a section unit must not name it.
    const root = await workspace(
      '# Tasks\n\n## 1. Setup\n\n- [x] 1.1 First task\n\n## Setup\n\n- [x] 1.2 Second task\n- [x] 1.3 Third task\n',
    )
    const units = await reviewUnits(root, 'change-a')
    expect(units?.[0]?.section).toEqual({ key: '1', title: '1. Setup' })
    expect(units?.slice(1).every((unit) => unit.section === undefined)).toBe(true)
    expect(units?.map((unit) => unit.missing.map((task) => task.number))).toEqual([
      ['1.1'],
      ['1.2'],
      ['1.3'],
    ])
  })

  it('keeps the lane unit for a single missing task', async () => {
    const root = await workspace(SECTIONED_PLAN)
    await writeTaskPass(root, taskIdOf('Engine task'))
    await writeTaskPass(root, taskIdOf('Engine follow-up'))
    await writeTaskPass(root, taskIdOf('Doc task'))
    const units = await reviewUnits(root, 'change-a')
    expect(units).toHaveLength(1)
    expect(units?.[0]?.section).toEqual({
      key: '1',
      title: '1. Engine (lane 1, owns `packages/engine/**`)',
    })
    expect(units?.[0]?.covered.map((task) => task.number)).toEqual(['1.1', '1.2', '1.3'])
    expect(units?.[0]?.missing.map((task) => task.number)).toEqual(['1.3'])
  })

  it('selects nothing when every checked task has a matching record', async () => {
    const root = await workspace(SECTIONED_PLAN)
    for (const text of ['Engine task', 'Engine follow-up', 'Engine cleanup', 'Doc task']) {
      await writeTaskPass(root, taskIdOf(text))
    }
    expect(await reviewUnits(root, 'change-a')).toEqual([])
  })

  it('keeps the per-task unit for a task outside any section', async () => {
    const root = await workspace(
      '# Tasks\n\n- [x] 0.1 Unsectioned task\n\n## 1. Engine\n\n- [x] 1.1 Engine task\n',
    )
    const units = await reviewUnits(root, 'change-a')
    expect(units?.[0]?.section).toEqual({ key: '1', title: '1. Engine' })
    expect(units?.[0]?.missing.map((task) => task.number)).toEqual(['1.1'])
    expect(units?.[1]?.section).toBeUndefined()
    expect(units?.[1]?.missing.map((task) => task.number)).toEqual(['0.1'])
  })

  it('keeps an unreadable plan without a unit instead of failing', async () => {
    const root = await workspace()
    expect(await reviewUnits(root, 'missing-change')).toBeUndefined()
  })

  it('keeps a unit due while its latest record is ERROR', async () => {
    const root = await workspace(SECTIONED_PLAN)
    const engine = taskIdOf('Engine task')
    await writeTaskPass(root, taskIdOf('Engine follow-up'))
    await writeTaskPass(root, taskIdOf('Doc task'))
    await writeTaskRecord(root, engine, 'ERROR')
    // The review step's own PASS|ERROR evidence contract is unchanged.
    expect(await taskReviewEvidence(root, 'change-a', engine)).toBe(true)
    const units = await reviewUnits(root, 'change-a')
    // Only a PASS clears the lane, so the ERROR-only task keeps the section due.
    expect(units).toHaveLength(1)
    expect(units?.[0]?.missing.map((task) => task.number)).toEqual(['1.1', '1.3'])
  })

  /** One newer section record covering several checked tasks of the lane. */
  async function writeSectionRecord(
    root: string,
    section: string,
    taskIds: readonly string[],
    verdict: 'PASS' | 'FINDINGS',
    time: string,
  ): Promise<void> {
    const record = join(root, '.dsh', 'workflows', 'records', 'task-review', 'change-a', 'tasks')
    await mkdir(record, { recursive: true })
    await writeFile(
      join(record, `${sectionRecordId(section)}.json`),
      JSON.stringify({
        rule: 'task-review',
        change: 'change-a',
        phase: 'task',
        scope: 'task',
        section,
        sectionTitle: `${section}. Engine`,
        taskIds,
        digest: 'b'.repeat(64),
        verdict,
        findings:
          verdict === 'FINDINGS'
            ? [{ severity: 'P1', title: 'blocked', evidence: 'e', fix: 'f' }]
            : [],
        target: { provider: 'codex-subagent' },
        time,
      }),
      'utf8',
    )
  }
  it('reopens a lane when a newer section FINDINGS covers an older per-task PASS', async () => {
    const root = await workspace(SECTIONED_PLAN)
    const engine = taskIdOf('Engine task')
    const followUp = taskIdOf('Engine follow-up')
    await writeTaskPass(root, engine)
    await writeTaskPass(root, followUp)
    await writeTaskPass(root, taskIdOf('Engine cleanup'))
    await writeTaskPass(root, taskIdOf('Doc task'))
    await writeSectionRecord(root, '1', [engine, followUp], 'FINDINGS', '2026-11-17T00:00:00.000Z')
    const units = await reviewUnits(root, 'change-a')
    expect(units).toHaveLength(1)
    expect(units?.[0]?.missing.map((task) => task.number)).toEqual(['1.1', '1.2'])
  })
  it('covers an approved task when a section mixes approvals and missing records', async () => {
    const root = await workspace(SECTIONED_PLAN)
    await writeTaskPass(root, taskIdOf('Engine follow-up'))
    await writeTaskPass(root, taskIdOf('Doc task'))
    const units = await reviewUnits(root, 'change-a')
    expect(units).toHaveLength(1)
    expect(units?.[0]?.covered.map((task) => task.number)).toEqual(['1.1', '1.2', '1.3'])
    expect(units?.[0]?.missing.map((task) => task.number)).toEqual(['1.1', '1.3'])
  })
})

describe('the review unit steer', () => {
  it('names the section key, its covered and missing tasks, and the start action', async () => {
    const root = await workspace(SECTIONED_PLAN)
    const text = reviewUnitText('change-a', await firstUnit(root))
    expect(text).toContain('section "1" (1. Engine')
    expect(text).toContain('covered checked tasks 1.1, 1.2, 1.3')
    expect(text).toContain('missing a task-review PASS: 1.1, 1.2, 1.3')
    expect(text).toContain(
      `workflows(action: "start", definitionId: "task-review", change: "change-a", section: "id:${sectionRecordId('1')}")`,
    )
  })

  it('uses a bounded record id as the selector for a quoted heading', () => {
    const task = { id: '0123456789abcdef', number: '1.1', text: 'Task', checked: true }
    const key = '1. "Quoted" lane'
    const text = reviewUnitText('change-a', {
      section: { key, title: 'Quoted' },
      covered: [task],
      missing: [task],
    })
    expect(text).toContain(`section: ${JSON.stringify(sectionSelector(key))}`)
    // The user-authored heading never enters the command the owner executes.
    expect(text).not.toContain(JSON.stringify(key))
  })

  it('keeps a settled verdict, digest, and action when the task text is long', () => {
    const long = 'x'.repeat(315)
    const task = { id: '0123456789abcdef', number: '1.1', text: long, checked: true }
    const unit: ReviewUnit = {
      covered: [task],
      missing: [task],
      settled: {
        verdict: 'FINDINGS',
        digest: 'd'.repeat(64),
        recordPath: '.dsh/workflows/records/task-review/change-a/tasks/0123456789abcdef.json',
      },
    }
    const text = reviewUnitText('change-a', unit)
    expect(text).toContain('settled on FINDINGS')
    expect(text).toContain('digest dddddddddddd…')
    expect(text).toContain(
      'record .dsh/workflows/records/task-review/change-a/tasks/0123456789abcdef.json',
    )
    expect(text).toContain('start a fresh round')
    expect(text.length).toBeLessThanOrEqual(900)
  })

  it('keeps a settled section verdict and a bounded selector intact', () => {
    const long = 'Section '.repeat(90).trim()
    const task = { id: '0123456789abcdef', number: '1.1', text: 'Task', checked: true }
    const unit: ReviewUnit = {
      section: { key: long, title: long },
      covered: [task],
      missing: [task],
      settled: {
        verdict: 'FINDINGS',
        digest: 'd'.repeat(64),
        recordPath: '.dsh/workflows/records/task-review/change-a/tasks/0123456789abcdef.json',
      },
    }
    const text = reviewUnitText('change-a', unit)
    expect(text).toContain('settled on FINDINGS')
    expect(text).toContain('digest dddddddddddd…')
    expect(text).toContain(
      'record .dsh/workflows/records/task-review/change-a/tasks/0123456789abcdef.json',
    )
    // A heading of any length narrows to its record id in the action.
    expect(text).toContain(`section: "id:${sectionRecordId(long)}"`)
    expect(text).not.toContain(JSON.stringify(long))
    expect(text.length).toBeLessThanOrEqual(5000)
  })

  it('names a settled ERROR class in the lane diagnostic', () => {
    const task = { id: '0123456789abcdef', number: '1.1', text: 'Task', checked: true }
    const unit: ReviewUnit = {
      covered: [task],
      missing: [task],
      settled: {
        verdict: 'ERROR',
        digest: 'd'.repeat(64),
        recordPath: '.dsh/workflows/records/task-review/change-a/tasks/0123456789abcdef.json',
        failureClass: 'invalid-output',
      },
    }
    const text = reviewUnitText('change-a', unit)
    expect(text).toContain('settled on ERROR (invalid-output)')
    expect(text).toContain('digest dddddddddddd…')
    expect(text).toContain('start a fresh round')
  })

  it('names a concentrated class with both next actions in a task and a section refusal', () => {
    const task = { id: '0123456789abcdef', number: '1.1', text: 'Task', checked: true }
    const recordPath = '.dsh/workflows/records/task-review/change-a/tasks/0123456789abcdef.json'
    const settled: ReviewUnitSettlement = {
      verdict: 'FINDINGS',
      digest: 'd'.repeat(64),
      recordPath,
      classes: {
        classes: [
          { class: 'path-boundary', count: 3 },
          { class: 'missing-test', count: 2 },
        ],
        remainder: 0,
      },
    }
    const taskUnit: ReviewUnit = { covered: [task], missing: [task], settled }
    const sectionUnit: ReviewUnit = {
      section: { key: '1', title: '1. Engine' },
      covered: [task],
      missing: [task],
      settled,
    }
    for (const text of [
      reviewUnitText('change-a', taskUnit),
      reviewUnitText('change-a', sectionUnit),
    ]) {
      expect(text).toContain('concentrated classes: path-boundary (3), missing-test (2)')
      expect(text).toContain('design change')
      expect(text).toContain('owner decision')
      expect(text).toContain('filed issue')
    }
  })

  it('adds no class line to a settled unit whose classes do not repeat', () => {
    const task = { id: '0123456789abcdef', number: '1.1', text: 'Task', checked: true }
    const unit: ReviewUnit = {
      covered: [task],
      missing: [task],
      settled: {
        verdict: 'FINDINGS',
        digest: 'd'.repeat(64),
        recordPath: '.dsh/workflows/records/task-review/change-a/tasks/0123456789abcdef.json',
      },
    }
    expect(reviewUnitText('change-a', unit)).not.toContain('concentrated classes')
  })

  it('keeps the compact status text byte-identical to the pre-class-line form', () => {
    const task = { id: '0123456789abcdef', number: '1.1', text: 'Task', checked: true }
    const recordPath = '.dsh/workflows/records/task-review/change-a/tasks/0123456789abcdef.json'
    const unit: ReviewUnit = {
      covered: [task],
      missing: [task],
      settled: {
        verdict: 'FINDINGS',
        digest: 'd'.repeat(64),
        recordPath,
        classes: { classes: [{ class: 'path-boundary', count: 2 }], remainder: 0 },
      },
    }
    expect(reviewUnitSummary('change-a', unit)).toBe(
      `change "change-a" task "1.1 Task" (0123456789abcdef): settled on FINDINGS at digest ${'d'.repeat(12)}… (record ${recordPath}); start a fresh round explicitly only after fixing it`,
    )
  })

  it('points the status line at a live section run instead of a new start', async () => {
    const root = await workspace(SECTIONED_PLAN)
    const unit = await firstUnit(root)
    const text = reviewUnitText('change-a', unit, {
      openRuns: [
        {
          id: 'run-1',
          change: 'change-a',
          context: {
            name: 'change-a',
            taskId: sectionRecordId('1'),
            section: '1',
            sectionTitle: '1. Engine (lane 1, owns `packages/engine/**`)',
            taskIds: unit.covered.map((task) => task.id),
          },
        },
      ],
    })
    expect(text).toContain('the live review run "run-1" covers it')
    expect(text).not.toContain('workflows(action: "start"')
  })

  it('keeps the per-task form for a task outside any section', async () => {
    const root = await workspace('# Tasks\n\n- [x] 0.1 Engine task\n')
    const unit = await firstUnit(root)
    expect(unit.section).toBeUndefined()
    const text = reviewUnitText('change-a', unit)
    expect(text).toContain('task "0.1 Engine task"')
    expect(text).toContain(
      `workflows(action: "start", definitionId: "task-review", change: "change-a", task: "${taskIdOf('Engine task')}")`,
    )
  })

  it('points a per-task unit at a live run that covers it', async () => {
    const root = await workspace('# Tasks\n\n- [x] 0.1 Engine task\n')
    const unit = await firstUnit(root)
    const text = reviewUnitText('change-a', unit, {
      openRuns: [
        {
          id: 'run-2',
          change: 'change-a',
          context: { name: 'change-a', taskId: taskIdOf('Engine task') },
        },
      ],
    })
    expect(text).toContain('the live review run "run-2" covers it')
    expect(text).not.toContain('workflows(action: "start"')
  })

  it('names the run unit while unchecked tasks defer the completion coverage', async () => {
    const root = await workspace(SECTIONED_PLAN)
    await writeTaskPass(root, taskIdOf('Doc task'))
    const text = await reviewRunSteer(root, 'change-a', {
      name: 'change-a',
      taskId: sectionRecordId('1'),
      section: '1',
      sectionTitle: '1. Engine (lane 1, owns `packages/engine/**`)',
      taskIds: [taskIdOf('Engine task'), taskIdOf('Engine follow-up')],
    })
    expect(text).toContain('section "1" (1. Engine')
    expect(text).toContain('covered checked tasks 1.1, 1.2, 1.3')
    expect(text).toContain('missing a task-review PASS: 1.1, 1.2, 1.3')
    expect(text).toContain(
      `workflows(action: "start", definitionId: "task-review", change: "change-a", section: "id:${sectionRecordId('1')}")`,
    )
  })

  it("names an oversized section task's settlement instead of a rejected section start", async () => {
    // The heading fits automatic dispatch but the explicit-start bound reserves
    // extra context fields, so only the per-task start fits the explicit start.
    const title = `1. ${'T'.repeat(3940)}`
    const root = await workspace(`# Tasks\n\n## ${title}\n\n- [x] 1.1 Engine task\n`)
    const unit = await firstUnit(root)
    expect(sectionUnitIdentity('change-a', unit)).toBeDefined()
    expect(sectionCommandFits('change-a', unit)).toBe(false)
    const taskId = taskIdOf('Engine task')
    const recordPath = `.dsh/workflows/records/task-review/change-a/tasks/${taskId}.json`
    const text = await reviewRunSteer(
      root,
      'change-a',
      { name: 'change-a', taskId },
      {
        settledOf: async () => ({
          verdict: 'FINDINGS',
          digest: 'd'.repeat(64),
          recordPath,
        }),
      },
    )
    expect(text).toContain('settled on FINDINGS')
    expect(text).toContain(`record ${recordPath}`)
    expect(text).toContain(`task: "${taskId}"`)
    expect(text).not.toContain('section: "id:')
  })

  it('points the completion steer at a pending section run instead of a new start', async () => {
    const root = await workspace(DONE_PLAN)
    await writePortablePass(root, taskIdOf('Doc task'))
    const completion = taskReviewCompletion(root, 'change-a', {
      openRuns: [
        {
          id: 'run-1',
          change: 'change-a',
          context: {
            name: 'change-a',
            taskId: sectionRecordId('1'),
            section: '1',
            sectionTitle: '1. Engine (lane 1, owns `packages/engine/**`)',
            taskIds: [taskIdOf('Engine task'), taskIdOf('Engine follow-up')],
          },
        },
      ],
    })
    expect(completion?.ok).toBe(false)
    expect(completion?.text).toContain('the open review run "run-1" covers it')
    expect(completion?.text).not.toContain('workflows(action: "start"')
  })

  it('points a single-task completion gap at the pending run that covers it', async () => {
    const root = await workspace('# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Engine task\n')
    const completion = taskReviewCompletion(root, 'change-a', {
      openRuns: [
        {
          id: 'run-1',
          change: 'change-a',
          context: { name: 'change-a', taskId: taskIdOf('Engine task') },
        },
      ],
    })
    expect(completion?.ok).toBe(false)
    expect(completion?.text).toContain('the open review run "run-1" covers it')
    expect(completion?.text).not.toContain('workflows(action: "start"')
  })

  it('points an expanded section at the pending runs that cover its tasks', async () => {
    const root = await workspace(
      '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Engine task\n- [x] 1.2 Engine follow-up\n- [x] 1.3 Engine cleanup\n\n## 2. Docs\n\n- [x] 2.1 Doc task\n',
    )
    await writePortablePass(root, taskIdOf('Doc task'))
    const completion = taskReviewCompletion(root, 'change-a', {
      openRuns: [
        {
          id: 'run-1',
          change: 'change-a',
          context: {
            name: 'change-a',
            taskId: sectionRecordId('1'),
            section: '1',
            sectionTitle: '1. Engine',
            taskIds: [taskIdOf('Engine task'), taskIdOf('Engine follow-up')],
          },
        },
        {
          id: 'run-2',
          change: 'change-a',
          context: { name: 'change-a', taskId: taskIdOf('Engine cleanup') },
        },
      ],
    })
    expect(completion?.ok).toBe(false)
    expect(completion?.text).toContain('the open review runs "run-1", "run-2" cover it')
    expect(completion?.text).not.toContain('workflows(action: "start"')
  })

  it('keeps the start action inside the bounded steer for a large section', async () => {
    const tasks = Array.from(
      { length: 40 },
      (_, index) => `- [x] 1.${String(index + 1)} Task number ${String(index + 1)}`,
    ).join('\n')
    const root = await workspace(`# Tasks\n\n## 1. Engine\n\n${tasks}\n`)
    const units = await reviewUnits(root, 'change-a')
    const first = units?.[0]
    if (first === undefined) throw new Error('no review unit was selected')
    const text = reviewUnitText('change-a', first)
    expect(text).toContain(
      `workflows(action: "start", definitionId: "task-review", change: "change-a", section: "id:${sectionRecordId('1')}")`,
    )
    expect(text).toContain('and 20 more')
    expect(text.length).toBeLessThan(600)
  })

  it('keeps the lane start action inside the bounded text for a long heading', async () => {
    const root = await workspace(
      '# Tasks\n\n## 2. Focused re-review (lane 1, owns `packages/plugin-workflows/src/host/review.ts`, `review-scheduler.ts`, `review-snapshot.ts`, `evidence.ts`, `projection.ts`, `parity.ts`)\n\n- [x] 2.1 First task\n- [x] 2.2 Second task\n',
    )
    const unit = await firstUnit(root)
    const text = reviewUnitText('change-a', unit)
    expect(text).toContain('section "2" (2. Focused re-review')
    expect(text).toContain(
      `workflows(action: "start", definitionId: "task-review", change: "change-a", section: "id:${sectionRecordId('2')}")`,
    )
    // The turn-close steer and the status both deliver the line; the action
    // must survive the 470-character head bound.
    expect(text.length).toBeLessThanOrEqual(600)
  })

  it('keeps the delivered completion note inside the steer budget for a long heading', async () => {
    const root = await workspace(
      '# Tasks\n\n## 2. Focused re-review (lane 1, owns `packages/plugin-workflows/src/host/review.ts`, `review-scheduler.ts`, `review-snapshot.ts`, `evidence.ts`, `projection.ts`, `parity.ts`)\n\n- [x] 2.1 First task\n- [x] 2.2 Second task\n- [x] 2.3 Third task\n- [x] 2.4 Fourth task\n',
    )
    const completion = taskReviewCompletion(root, 'change-a')
    expect(completion?.ok).toBe(false)
    expect(completion?.text).toContain('2.1, 2.2, 2.3, 2.4')
    expect(completion?.text).toContain(
      `workflows(action: "start", definitionId: "task-review", change: "change-a", section: "id:${sectionRecordId('2')}")`,
    )
    // The gate bounds the delivered note to 600 characters; the action must survive.
    expect(completion?.text?.length ?? 0).toBeLessThanOrEqual(600)
  })

  it('accepts a section PASS record as evidence for each covered task', async () => {
    const root = await workspace(SECTIONED_PLAN)
    const directory = join(root, '.dsh', 'workflows', 'records', 'task-review', 'change-a', 'tasks')
    await mkdir(directory, { recursive: true })
    const sectionId = sectionRecordId('1')
    await writeFile(
      join(directory, `${sectionId}.json`),
      JSON.stringify({
        definition: 'task-review',
        rule: 'task-review',
        change: 'change-a',
        phase: 'task',
        scope: 'task',
        taskId: sectionId,
        section: '1',
        sectionTitle: '1. Engine (lane 1, owns `packages/engine/**`)',
        taskIds: ['Engine task', 'Engine follow-up', 'Engine cleanup'].map(taskIdOf),
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-11-14T10:00:00.000Z',
      }),
      'utf8',
    )
    expect(await taskReviewEvidence(root, 'change-a', taskIdOf('Engine task'))).toBe(true)
    expect(await taskReviewEvidence(root, 'change-a', taskIdOf('Doc task'))).toBe(false)
    // The selection sees the covered section tasks as reviewed.
    const units = await reviewUnits(root, 'change-a')
    expect(units?.some((unit) => unit.missing.some((task) => task.text === 'Engine task'))).toBe(
      false,
    )
  })

  it('carries the section unit into the completion steer', async () => {
    const root = await workspace(DONE_PLAN)
    await writeTaskPass(root, taskIdOf('Doc task'))
    const completion = taskReviewCompletion(root, 'change-a')
    expect(completion?.ok).toBe(false)
    expect(completion?.text).toContain('section "1" (1. Engine')
    expect(completion?.text).toContain('missing a task-review PASS/ERROR record: 1.1, 1.2')
    expect(completion?.text).toContain(
      `workflows(action: "start", definitionId: "task-review", change: "change-a", section: "id:${sectionRecordId('1')}")`,
    )
  })
})

describe('review-round plan-gate regressions', () => {
  const implementation = [
    {
      callId: 'write-1',
      name: 'write',
      arguments: { file_path: 'packages/engine/src/engine.ts' },
      ok: true,
      turn: 1,
    },
  ]

  const gate = (root: string, extra: Record<string, unknown> = {}) =>
    evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
      ...extra,
    })

  it('redacts every absolute path in the rendered worker call', async () => {
    const decision = await gate(
      await workspace(
        `# Tasks

## 1. Inspect (owns \`src/build.ts\`)

- [ ] 1.1 Inspect task
`,
      ),
    )
    const steer = decision.steer ?? ''
    // The steer is a payload boundary: no absolute path may survive it.
    expect(steer).not.toMatch(/[A-Za-z]:[\\/]/u)
  })

  it('refuses an overlapping pair in either heading order', async () => {
    for (const plan of [
      `# Tasks

## 1. Engine (owns \`src/**\`)

- [ ] 1.1 Engine task

## 2. Runtime (owns \`src/file.ts\`)

- [ ] 2.1 Runtime task
`,
      `# Tasks

## 1. Runtime (owns \`src/file.ts\`)

- [ ] 1.1 Runtime task

## 2. Engine (owns \`src/**\`)

- [ ] 2.1 Engine task
`,
    ]) {
      const decision = await gate(await workspace(plan))
      expect(decision.steer).toContain('overlap in change "change-a"')
      expect(decision.steer).not.toContain('blockedBy')
    }
  })
  it('refuses an absolute glob that overlaps a nested relative file', async () => {
    const root = await workspace(
      `# Tasks

## 1. Absolute (owns \`${'{'}ABS{'}'}/src/**\`)

- [ ] 1.1 Engine task

## 2. Relative (owns \`src/pkg/file.ts\`)

- [ ] 2.1 Runtime task
`,
    )
    const plan = (
      await readFile(join(root, 'openspec', 'changes', 'change-a', 'tasks.md'), 'utf8')
    ).replace(`${'{'}ABS{'}'}/src/**`, join(root, 'src', '**').replaceAll('\\', '/'))
    await writeFile(join(root, 'openspec', 'changes', 'change-a', 'tasks.md'), plan, 'utf8')
    const decision = await gate(root)
    expect(decision.decision).toBe('refuse')
    expect(decision.reason).toContain('overlap in their owned paths')
    expect(decision.steer).toContain('Merge them into one heading')
    expect(decision.steer).not.toContain('subagent(')
  })

  it('prints both worker calls for two plain README paths with no overlap', async () => {
    const root = await workspace(
      `# Tasks

## 1. Absolute (owns \`${'{'}ABS{'}'}/docs/README.md\`)

- [ ] 1.1 Doc task

## 2. Relative (owns \`README.md\`)

- [ ] 2.1 Root task
`,
    )
    const plan = (
      await readFile(join(root, 'openspec', 'changes', 'change-a', 'tasks.md'), 'utf8')
    ).replace(
      `${'{'}ABS{'}'}/docs/README.md`,
      join(root, 'docs', 'README.md').replaceAll('\\', '/'),
    )
    await writeFile(join(root, 'openspec', 'changes', 'change-a', 'tasks.md'), plan, 'utf8')
    const decision = await gate(root)
    expect(decision.decision).toBe('refuse')
    expect(decision.reason).toContain('unassigned lanes')
    expect(decision.steer?.match(/subagent\(/gu)).toHaveLength(2)
    expect(decision.steer).not.toContain('overlap')
  })
  it('keeps a sibling file disjoint from an in-repository file', async () => {
    const root = await workspace(
      `# Tasks

## 1. Sibling (owns \`${'{'}ABS{'}'}/../shared/build.ts\`)

- [ ] 1.1 Sibling task

## 2. Repository (owns \`shared/build.ts\`)

- [ ] 2.1 Repo task
`,
    )
    const plan = (
      await readFile(join(root, 'openspec', 'changes', 'change-a', 'tasks.md'), 'utf8')
    ).replace(
      `${'{'}ABS{'}'}/../shared/build.ts`,
      join(root, '..', 'shared', 'build.ts').replaceAll('\\', '/'),
    )
    await writeFile(join(root, 'openspec', 'changes', 'change-a', 'tasks.md'), plan, 'utf8')
    const decision = await gate(root)
    expect(decision.decision).toBe('refuse')
    expect(decision.steer?.match(/subagent\(/gu)).toHaveLength(2)
    expect(decision.steer).not.toContain('overlap')
  })

  it('does not let a resource note hide overlapping writers', async () => {
    const root = await workspace(
      `# Tasks

## 1. Engine (owns \`src/**\`, \`resource:stand\`)

- [ ] 1.1 Engine task

## 2. Runtime (owns \`src/file.ts\`, \`resource:stand\`)

- [ ] 2.1 Runtime task
`,
    )
    await writeProgressNote(
      root,
      {
        change: 'change-a',
        task: '1.1 Engine task',
        status: 'in-progress',
        reason: 'serial on resource:stand',
      },
      { runGit: fakeGit(() => IMPLEMENTATION_STATUS, root), session: 'session-1' },
    )
    const decision = await gate(root)
    expect(decision.steer).toContain('overlap in change "change-a"')
  })

  it('does not refuse an overlap on a turn with no tick or implementation change', async () => {
    const root = await workspace(
      `# Tasks

## 1. Engine (owns \`src/**\`)

- [ ] 1.1 Engine task

## 2. Runtime (owns \`src/file.ts\`)

- [ ] 2.1 Runtime task
`,
    )
    const decision = await gate(root, { calls: [], codeChanged: false })
    expect(decision.decision).toBe('allow')
    // An idle turn never resolves checkout paths: a rejecting resolver would
    // otherwise abort the turn before the gate reports nothing.
    let resolved = 0
    const idle = await gate(root, {
      calls: [],
      codeChanged: false,
      resolvePaths: async () => {
        resolved += 1
        throw new Error('checkout resolution must not run on an idle turn')
      },
    })
    expect(idle.decision).toBe('allow')
    expect(resolved).toBe(0)
  })

  it('selects the current lane from the latest tick, not plan order', async () => {
    const root = await workspace(
      `# Tasks

## 1. Engine (owns \`packages/engine/**\`)

- [ ] 1.1 Engine task

## 2. Docs (owns \`docs/**\`)

- [ ] 2.1 Doc task
`,
    )
    const decision = await gate(root, {
      retainedTicks: [taskIdOf('Doc task'), taskIdOf('Engine task')],
    })
    expect(decision.lanes?.map((lane) => lane.n)).toEqual([2])
  })

  it('does not treat a checkpoint lane with a different scope as current', async () => {
    const root = await workspace()
    const directory = join(
      root,
      '.dsh',
      'work-checkpoints',
      createHash('sha256').update('session-1').digest('hex').slice(0, 16),
    )
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, '1.json'),
      JSON.stringify({
        checkpoint: 'checkpoint-1-aaaaaaaa',
        lanes: [
          {
            id: 'change-a#1',
            owner: 'lead',
            scope: ['docs/**'],
            state: 'running',
            blockedBy: [],
          },
        ],
      }),
      'utf8',
    )
    const decision = await gate(root, {
      retainedTicks: [taskIdOf('Doc task')],
    })
    // The mismatched lane is not current; the tick makes lane 2 current.
    expect(decision.lanes?.map((lane) => lane.n)).toEqual([1])
  })

  it('returns a blocked heading after its checkpoint lane turns running', async () => {
    const root = await workspace()
    const directory = join(
      root,
      '.dsh',
      'work-checkpoints',
      createHash('sha256').update('session-1').digest('hex').slice(0, 16),
    )
    await mkdir(directory, { recursive: true })
    const record = (state: string) =>
      JSON.stringify({
        checkpoint: 'checkpoint-1-aaaaaaaa',
        lanes: [
          {
            id: 'change-a#1',
            owner: 'lead',
            scope: ['packages/engine/**'],
            state: 'running',
            blockedBy: [],
          },
          {
            id: 'change-a#2',
            owner: 'lane-two',
            scope: ['docs/**'],
            state,
            blockedBy: [],
          },
        ],
      })
    await writeFile(join(directory, '1.json'), record('blocked'), 'utf8')
    const assigned = [
      {
        laneKey: '1. Engine (lane 1, owns `packages/engine/**`)',
        fingerprint: laneFingerprint(
          'change-a',
          taskLanes(
            await readFile(join(root, 'openspec', 'changes', 'change-a', 'tasks.md'), 'utf8'),
          )[0] as ReturnType<typeof taskLanes>[number],
        ),
        handle: 'child-1',
        callId: 'call-1',
        mode: 'write' as const,
        root: '/tmp/wt-engine',
      },
    ]
    const suppressed = await gate(root, { assignments: assigned })
    expect(suppressed.decision).toBe('allow')
    await writeFile(join(directory, '1.json'), record('running'), 'utf8')
    const restored = await gate(root, { assignments: assigned })
    expect(restored.lanes?.map((lane) => lane.n)).toEqual([2])
  })

  it('keeps a middle serial heading gated when the final heading is ordinary', async () => {
    const root = await workspace(
      `# Tasks

## 1. Engine (owns \`src/**\`)

- [ ] 1.1 Engine task

## 2. Stand (serial, \`resource:stand\`, owns \`stand/**\`)

- [ ] 2.1 Stand task

## 3. Docs (owns \`docs/**\`)

- [ ] 3.1 Doc task
`,
    )
    const decision = await gate(root)
    // The resource-bearing middle heading (2) is not the plan tail; only a
    // final serial heading may be exempted.
    expect(decision.lanes?.map((lane) => lane.n)).toEqual([1, 2, 3])
    expect(decision.lanes?.some((lane) => lane.n === 2)).toBe(true)
  })

  it('accepts a serial note only when a runnable peer owns the resource', async () => {
    const root = await workspace(
      `# Tasks

## 1. Engine (owns \`src/**\`, \`resource:stand\`)

- [ ] 1.1 Engine task

## 2. Docs (owns \`docs/**\`, \`resource:stand\`)

- [ ] 2.1 Doc task
`,
    )
    // The peer is blocked at the checkpoint, so the note does not serialize.
    const directory = join(
      root,
      '.dsh',
      'work-checkpoints',
      createHash('sha256').update('session-1').digest('hex').slice(0, 16),
    )
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, '1.json'),
      JSON.stringify({
        checkpoint: 'checkpoint-1-aaaaaaaa',
        lanes: [
          {
            id: 'change-a#2',
            owner: 'lane-docs',
            scope: ['docs/**'],
            state: 'blocked',
            blockedBy: [],
          },
        ],
      }),
      'utf8',
    )
    await writeProgressNote(
      root,
      {
        change: 'change-a',
        task: '1.1 Engine task',
        status: 'in-progress',
        reason: 'serial on resource:stand',
      },
      { runGit: fakeGit(() => IMPLEMENTATION_STATUS, root), session: 'session-1' },
    )
    const decision = await gate(root)
    expect(decision.lanes?.map((lane) => lane.n)).toEqual([1])
  })

  it('treats a root-level dotfile as an owned write path', async () => {
    const root = await workspace(
      '# Tasks\n\n## 1. Notes (owns `.gitignore`)\n\n- [ ] 1.1 Update it\n',
    )
    const decision = await gate(root)
    expect(decision.lanes?.map((lane) => lane.title)).toEqual(['1. Notes (owns `.gitignore`)'])
    expect(decision.steer).toContain('git worktree add ../wt-change-a-1')
  })

  it('renders nested-session paths relative to the session directory', async () => {
    const root = await workspace(
      '# Tasks\n\n## 1. Engine (owns `src/**`)\n\n- [ ] 1.1 Engine task\n',
    )
    const decision = await gate(root, {
      leadRoot: root,
      sessionCwd: join(root, 'packages', 'api'),
    })
    expect(decision.steer).toContain('git worktree add ../../../wt-change-a-1')
    expect(decision.steer).toContain('cwd: "../../../wt-change-a-1"')
  })

  it('counts repeated tag occurrences as two tags', () => {
    expect(
      workerStartTag('subagent', true, {
        description: 'lane-tag: change-a#1. lane-tag: change-a#1.',
      }),
    ).toBeUndefined()
  })
})

describe('review-round plan coverage regressions', () => {
  const implementation = [
    {
      callId: 'write-1',
      name: 'write',
      arguments: { file_path: 'src/engine.ts' },
      ok: true,
      turn: 1,
    },
  ]

  const gate = (root: string, extra: Record<string, unknown> = {}) =>
    evaluateOwnedLaneGate({
      workspace: root,
      change: 'change-a',
      calls: implementation,
      turn: 1,
      codeChanged: true,
      session: 'session-1',
      ...extra,
    })

  it('requires scope coverage, not overlap, for a current checkpoint lane', async () => {
    const root = await workspace(
      `# Tasks

## 1. Engine (owns \`src/**\`)

- [ ] 1.1 Engine task

## 2. Docs (owns \`docs/**\`)

- [ ] 2.1 Doc task
`,
    )
    const directory = join(
      root,
      '.dsh',
      'work-checkpoints',
      createHash('sha256').update('session-1').digest('hex').slice(0, 16),
    )
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, '1.json'),
      JSON.stringify({
        checkpoint: 'checkpoint-1-aaaaaaaa',
        lanes: [
          {
            id: 'change-a#1',
            owner: 'lead',
            scope: ['src/one.ts'],
            state: 'running',
            blockedBy: [],
          },
        ],
      }),
      'utf8',
    )
    const decision = await gate(root, { retainedTicks: [taskIdOf('Doc task')] })
    expect(decision.lanes?.map((lane) => lane.n)).toEqual([1])
  })

  it('keeps a serializer filename from becoming the serial tail', async () => {
    const root = await workspace(
      `# Tasks

## 1. Engine (owns \`src/**\`)

- [ ] 1.1 Engine task

## 2. Serializer (owns \`docs/serializer.ts\`, \`resource:stand\`)

- [ ] 2.1 Serializer task
`,
    )
    const decision = await gate(root)
    expect(decision.lanes?.map((lane) => lane.n)).toContain(2)
  })

  it('recognizes arbitrary bare filenames in an explicit ownership declaration', async () => {
    const root = await workspace(
      '# Tasks\n\n## 1. Build (owns `VERSION`, `Jenkinsfile`, `Procfile`, `Makefile`)\n\n- [ ] 1.1 Add the target\n',
    )
    const decision = await gate(root)
    expect(decision.lanes?.map((lane) => lane.title)).toEqual([
      '1. Build (owns `VERSION`, `Jenkinsfile`, `Procfile`, `Makefile`)',
    ])
  })

  it('renders a worker call with exactly one plan tag even when the heading names one', async () => {
    const root = await workspace(
      '# Tasks\n\n## 1. Engine (lane-tag: other#2, owns `src/**`)\n\n- [ ] 1.1 Engine task\n',
    )
    const decision = await gate(root)
    const description = /subagent\(description: "([^"]*)"/u.exec(decision.steer ?? '')?.[1] ?? ''
    expect(workerStartTag('subagent', true, { description })).toMatchObject({
      kind: 'plan',
      change: 'change-a',
      n: 1,
    })
  })

  it('holds and then releases the owned plan tail', async () => {
    const root = await workspace(
      `# Tasks

## 1. Engine (owns \`src/**\`)

- [ ] 1.1 Engine task

## 2. Merge (serial, \`resource:merge-gate\`, owns \`merge/**\`)

- [ ] 2.1 Merge task
`,
    )
    const held = await gate(root)
    expect(held.lanes?.map((lane) => lane.n)).toEqual([1])
    const planPath = join(root, 'openspec', 'changes', 'change-a', 'tasks.md')
    await writeFile(
      planPath,
      (await readFile(planPath, 'utf8')).replace('- [ ] 1.1 Engine task', '- [x] 1.1 Engine task'),
      'utf8',
    )
    const directory = join(
      root,
      '.dsh',
      'work-checkpoints',
      createHash('sha256').update('session-1').digest('hex').slice(0, 16),
    )
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, '1.json'),
      JSON.stringify({
        checkpoint: 'checkpoint-1-aaaaaaaa',
        lanes: [
          {
            id: 'change-a#1',
            owner: 'lead',
            scope: ['src/**'],
            state: 'done',
            blockedBy: [],
          },
        ],
      }),
      'utf8',
    )
    const eligible = await gate(root, { retainedTicks: [taskIdOf('Merge task')] })
    expect(eligible.decision).toBe('allow')
  })
})

it('reads a nested session checkpoint from the effective session directory', async () => {
  const root = await workspace(
    `# Tasks

## 1. Engine (owns \`packages/engine/**\`)

- [ ] 1.1 Engine task

## 2. Docs (owns \`docs/**\`)

- [ ] 2.1 Doc task
`,
  )
  const nested = join(root, 'packages', 'api')
  await mkdir(nested, { recursive: true })
  const directory = join(
    nested,
    '.dsh',
    'work-checkpoints',
    createHash('sha256').update('session-1').digest('hex').slice(0, 16),
  )
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, '1.json'),
    JSON.stringify({
      checkpoint: 'checkpoint-1-aaaaaaaa',
      lanes: [
        {
          id: 'change-a#2',
          owner: 'lane-docs',
          scope: ['docs/**'],
          state: 'blocked',
          blockedBy: [],
        },
      ],
    }),
    'utf8',
  )
  const decision = await evaluateOwnedLaneGate({
    workspace: root,
    change: 'change-a',
    calls: [
      {
        callId: 'write-1',
        name: 'write',
        arguments: { file_path: 'packages/engine/src/engine.ts' },
        ok: true,
        turn: 1,
      },
    ],
    turn: 1,
    codeChanged: true,
    session: 'session-1',
    sessionCwd: nested,
    checkpointRoot: nested,
  })
  expect(decision.lanes?.map((lane) => lane.n)).toEqual([1])
})

it('does not let a one-file ad-hoc lead lane make a broader heading current', async () => {
  const root = await workspace(
    `# Tasks

## 1. Engine (owns \`src/**\`)

- [ ] 1.1 Engine task

## 2. Docs (owns \`docs/**\`)

- [ ] 2.1 Doc task
`,
  )
  const directory = join(
    root,
    '.dsh',
    'work-checkpoints',
    createHash('sha256').update('session-1').digest('hex').slice(0, 16),
  )
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, '1.json'),
    JSON.stringify({
      checkpoint: 'checkpoint-1-aaaaaaaa',
      lanes: [
        {
          id: 'adhoc',
          owner: 'lead',
          scope: ['src/one.ts'],
          state: 'running',
          blockedBy: [],
        },
      ],
    }),
    'utf8',
  )
  const decision = await evaluateOwnedLaneGate({
    workspace: root,
    change: 'change-a',
    calls: [
      {
        callId: 'write-1',
        name: 'write',
        arguments: { file_path: 'src/engine.ts' },
        ok: true,
        turn: 1,
      },
    ],
    turn: 1,
    codeChanged: true,
    session: 'session-1',
    retainedTicks: [taskIdOf('Doc task')],
  })
  expect(decision.lanes?.map((lane) => lane.n)).toEqual([1])
})
describe('review-round remaining plan regressions', () => {
  const assess = (root: string, change = 'change-a') =>
    evaluateOwnedLaneGate({
      workspace: root,
      change,
      calls: [
        {
          callId: 'write-1',
          name: 'write',
          arguments: { file_path: 'src/engine.ts' },
          ok: true,
          turn: 1,
        },
      ],
      turn: 1,
      codeChanged: true,
      session: 'session-1',
    })

  it('normalizes parent-directory segments before overlap comparison', async () => {
    const root = await workspace(
      `# Tasks

## 1. Lib (owns \`lib/**\`)

- [ ] 1.1 Lib task

## 2. Other (owns \`src/../lib/file.ts\`)

- [ ] 2.1 Other task
`,
    )
    const decision = await assess(root)
    expect(decision.steer).toContain('overlap in change "change-a"')
  })

  it('holds the tail for an unfinished task before the first heading', async () => {
    const root = await workspace(
      `# Tasks

- [ ] 0.1 Setup task

## 1. Engine (owns \`src/**\`)

- [ ] 1.1 Engine task

## 2. Merge (serial, \`resource:merge-gate\`, owns \`merge/**\`)

- [ ] 2.1 Merge task
`,
    )
    const decision = await assess(root)
    expect(decision.lanes?.map((lane) => lane.n)).not.toContain(2)
    expect(decision.lanes?.map((lane) => lane.n)).toContain(1)
  })

  it('round-trips a resource name containing a slash through the note', async () => {
    const root = await workspace(
      `# Tasks

## 1. Engine (owns \`src/**\`, \`resource:ci linux\`)

- [ ] 1.1 Engine task

## 2. Docs (owns \`docs/**\`, \`resource:ci linux\`)

- [ ] 2.1 Doc task
`,
    )
    await writeProgressNote(
      root,
      {
        change: 'change-a',
        task: '1.1 Engine task',
        status: 'in-progress',
        reason: 'serial on resource:ci linux until calibration finishes',
      },
      { runGit: fakeGit(() => IMPLEMENTATION_STATUS, root), session: 'session-1' },
    )
    const decision = await assess(root)
    expect(decision.steer).not.toContain('1. Engine (owns `src/**`, `resource:ci linux`)')
    expect(decision.steer).toContain('2. Docs (owns `docs/**`, `resource:ci linux`)')
  })

  it('renders a checkout that can retry an existing branch', async () => {
    const root = await workspace(
      '# Tasks\n\n## 1. Engine (owns `src/**`)\n\n- [ ] 1.1 Engine task\n',
    )
    const decision = await assess(root)
    expect(decision.steer).toContain(
      'git worktree add ../wt-change-a-1 -b lane-change-a-1 || (git -C ../wt-change-a-1 rev-parse --show-toplevel',
    )
  })

  it('reuses an existing sibling checkout instead of adding it again', async () => {
    const root = await workspace(
      '# Tasks\n\n## 1. Engine (owns `src/**`)\n\n- [ ] 1.1 Engine task\n',
    )
    await mkdir(join(root, '..', 'wt-change-a-1'), { recursive: true })
    await writeFile(join(root, '..', 'wt-change-a-1', '.git'), 'gitdir: x', 'utf8')
    const decision = await assess(root)
    expect(decision.steer).toContain('git -C ../wt-change-a-1 rev-parse --show-toplevel')
    expect(decision.steer).toContain('rev-parse --abbrev-ref HEAD')
    // The re-add fallback is gone: a stale checkout must fail loudly instead of
    // dispatching a replacement into its occupied path.
    expect(decision.steer).toContain('merge-base --is-ancestor')
    expect(decision.steer).not.toContain('|| git worktree add')
  })
})
