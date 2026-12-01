import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  releaseLaneRoot as goalReleaseLaneRoot,
  reserveLaneRoot as goalReserveLaneRoot,
} from '../../packages/plugin-goal-continuity/lib/lane-roots.js'
import { CheckpointHarness } from '../../packages/plugin-goal-continuity/test/checkpoint-harness.ts'
import { noticeText } from '../../packages/plugin-goal-continuity/test/harness.ts'
import {
  evaluateOwnedLaneGate,
  laneFingerprint,
  workerStartTag,
} from '../../packages/plugin-workflows/src/host/engine-gates.ts'
import {
  linkedWorktreeRoot as wfLinkedWorktreeRoot,
  releaseLaneRoot as wfReleaseLaneRoot,
  reserveLaneRoot as wfReserveLaneRoot,
} from '../../packages/plugin-workflows/src/host/lane-roots.ts'
import { taskLanes } from '../../packages/plugin-workflows/src/host/tasks.ts'

/**
 * The session-1950ab52 replay: the lead declared five lead-owned lanes, one
 * tagged worker satisfied a plan of several lanes, and code lanes shared one
 * tree. This integration test drives the two separately installed gates through
 * one scenario per rule, with the shared verdict fixture as the only cross-
 * package contract.
 */

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(async (cleanup) => cleanup()))
})

interface Goal {
  readonly harness: CheckpointHarness
}

async function goal(options: Parameters<typeof CheckpointHarness.create>[0] = {}): Promise<Goal> {
  const created = await CheckpointHarness.create({
    availableTools: ['subagent'],
    ...options,
  })
  cleanups.push(created.cleanup)
  return { harness: created.harness }
}

function plan(
  lanes: readonly Record<string, unknown>[],
  bottleneck: Record<string, unknown> = {
    id: 'next',
    owner: 'lead',
    action: 'lead_action',
    targets: ['src/a.ts'],
  },
): Record<string, unknown> {
  return { outcome: 'continue', lanes, bottleneck, next: 'continue the work' }
}

function lane(
  id: string,
  owner: string,
  scope: readonly string[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { id, owner, scope, state: 'running', ...extra }
}

/** Execute a lead_action remedy so the remedy gate does not mask the lane gate. */
function remedy(harness: CheckpointHarness): void {
  const call = harness.toolCall('edit', { file_path: 'src/a.ts' })
  harness.toolResult(call, 'ok')
}

function text(harness: CheckpointHarness): string {
  return harness.steers.map((message) => noticeText(message as never)).join('\n')
}

/** A real lane plan for the workflows plan gate. */
async function laneWorkspace(markdown: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lane-parallelism-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const change = join(root, 'openspec', 'changes', 'replay')
  await mkdir(change, { recursive: true })
  await writeFile(join(change, 'tasks.md'), markdown, 'utf8')
  return root
}

/** The one checkpoint record the plan gate reads for current/blocked evidence. */
async function checkpointRecord(
  root: string,
  lanes: readonly Record<string, unknown>[],
): Promise<void> {
  const { createHash } = await import('node:crypto')
  const directory = join(
    root,
    '.dsh',
    'work-checkpoints',
    createHash('sha256').update('session-1').digest('hex').slice(0, 16),
  )
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, '1.json'),
    JSON.stringify({ checkpoint: 'checkpoint-1-replay', lanes }),
    'utf8',
  )
}

describe('session-1950ab52 replay', () => {
  it('refuses five lead-owned lanes at the checkpoint', async () => {
    const { harness } = await goal()
    harness.turnStart()
    const lanes = ['one', 'two', 'three', 'four', 'five'].map((id) =>
      lane(id, 'lead', [`src/${id}`]),
    )
    await expect(harness.checkpoint(plan(lanes))).rejects.toThrow(
      /runnable lead-owned lanes.*positions 1, 2, 3, 4, 5/u,
    )
    expect(harness.steers).toHaveLength(0)
  })

  it('assigns only the lane a single plan tag names', async () => {
    const root = await laneWorkspace(`# Tasks

## 1. Engine (owns \`src/engine/**\`)

- [ ] 1.1 Engine task

## 2. Docs (owns \`docs/**\`)

- [ ] 2.1 Doc task
`)
    const lanes = taskLanes(
      await readFile(join(root, 'openspec', 'changes', 'replay', 'tasks.md'), 'utf8'),
    )
    const engine = lanes[0]
    if (engine === undefined) throw new Error('the plan lost its first lane')
    const decision = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'replay',
      calls: [],
      turn: 1,
      codeChanged: true,
      session: 'session-1',
      assignments: [
        {
          laneKey: engine.title,
          fingerprint: laneFingerprint('replay', engine),
          handle: 'child-engine',
          callId: 'call-engine',
          mode: engine.mode,
          root: '/tmp/wt-engine',
        },
      ],
    })
    expect(decision.lanes?.map((entry) => entry.n)).toEqual([2])
  })

  it('makes resource:stand a serial group, not a worker trigger', async () => {
    const { harness } = await goal()
    harness.turnStart()
    await harness.checkpoint(
      plan([
        lane('stand-a', 'lane-a', ['src/a.ts', 'resource:stand']),
        lane('stand-b', 'lane-b', ['src/b.ts', 'resource:stand']),
      ]),
    )
    expect((await harness.readRecord()).parallelComputed).toBe(false)
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('rejects a subdirectory and a shared sibling write root', async () => {
    const { harness } = await goal()
    harness.turnStart()
    await harness.checkpoint(
      plan([lane('one', 'lane-one', ['src/a.ts']), lane('two', 'lane-two', ['src/b.ts'])]),
    )
    const id = String((await harness.readRecord()).checkpoint)
    const subdirectory = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/one. Take lane one.`,
      cwd: 'src',
    })
    expect((subdirectory.decision as { kind?: string }).kind).toBe('deny')
    const first = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/one. Take lane one.`,
      cwd: '../wt-shared',
    })
    expect((first.decision as { kind?: string }).kind).toBe('continue')
    const second = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/two. Take lane two.`,
      cwd: '../wt-shared',
    })
    expect((second.decision as { kind?: string }).kind).toBe('deny')
    expect((second.decision as { reason?: string }).reason).toContain('already reserved')
  })

  it('lets two read lanes share the lead root', async () => {
    const { harness } = await goal()
    harness.turnStart()
    await harness.checkpoint(
      plan([
        lane('one', 'lane-one', ['src/a.ts'], { mode: 'read' }),
        lane('two', 'lane-two', ['src/b.ts'], { mode: 'read' }),
      ]),
    )
    const id = String((await harness.readRecord()).checkpoint)
    await harness.workerStart('subagent', { description: `checkpoint-lane: ${id}/one. Read one.` })
    await harness.workerStart('subagent', { description: `checkpoint-lane: ${id}/two. Read two.` })
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('accepts a lane start whose remedy call predates the amended checkpoint', async () => {
    const { harness } = await goal({ config: { checkpoint: { bottleneckAge: 100 } } })
    const change = join(harness.workspace, 'openspec', 'changes', 'demo')
    await mkdir(change, { recursive: true })
    await writeFile(
      join(change, 'tasks.md'),
      '# Tasks\n\n## 1. Engine (owns `src/**`)\n\n- [ ] 1.1 Engine task\n',
      'utf8',
    )
    harness.turnStart()
    await harness.checkpoint(
      plan([lane('demo#1', 'lane-demo', ['src/**'])], {
        id: 'dispatch',
        owner: 'lead',
        action: 'worker_start',
        blockingLanes: ['demo#1'],
      }),
    )
    const id = String((await harness.readRecord()).checkpoint)
    // Both successful calls carry the same ids; only the amendment moves the
    // checkpoint behind the first one.
    await harness.workerStart('subagent', {
      description: 'lane-tag: demo#1. Take lane one.',
      cwd: '../wt-demo-early',
      prompt: `checkpoint ${id} dispatch`,
    })
    await harness.checkpoint(
      plan([lane('demo#1', 'lane-demo', ['src/**'])], {
        id: 'dispatch',
        owner: 'lead',
        action: 'worker_start',
        blockingLanes: ['demo#1'],
      }),
    )
    expect(String((await harness.readRecord()).checkpoint)).toBe(id)
    await harness.turnStopping()
    // The lane is assigned by the earlier live start; the remedy remains
    // outstanding because its call predates the amendment.
    expect(text(harness)).not.toContain('Unassigned')
    expect(text(harness)).toContain('dispatch')
    expect(text(harness)).toContain('worker_start')
    await harness.workerStart('subagent', {
      description: 'lane-tag: demo#1. Take lane one.',
      cwd: '../wt-demo-late',
      prompt: `checkpoint ${id} dispatch`,
    })
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
  })

  it('assigns nothing when a call carries two tags', () => {
    expect(
      workerStartTag('subagent', true, {
        description: 'lane-tag: replay#1. lane-tag: replay#2.',
      }),
    ).toBeUndefined()
    expect(
      workerStartTag('subagent', true, { description: 'lane-tag: replay#1. Implement it.' }),
    ).toMatchObject({ kind: 'plan', change: 'replay', n: 1 })
  })

  it('still reports a worker-owned noted lane and suppresses a dependency-blocked one', async () => {
    const root = await laneWorkspace(`# Tasks

## 1. Engine (owns \`src/engine/**\`)

- [ ] 1.1 Engine task

## 2. Docs (owns \`docs/**\`)

- [ ] 2.1 Doc task
`)
    await checkpointRecord(root, [
      { id: 'replay#1', owner: 'lane-engine', scope: ['src/engine/**'], state: 'running' },
      {
        id: 'replay#2',
        owner: 'lane-docs',
        scope: ['docs/**'],
        state: 'running',
        blockedBy: ['replay#1'],
      },
    ])
    const notes = join(root, '.dsh', 'workflows', 'notes')
    await mkdir(notes, { recursive: true })
    await writeFile(
      join(notes, 'replay.json'),
      JSON.stringify({
        taskId: 'a'.repeat(16),
        status: 'in-progress',
        reason: 'worker-owned lane',
        worktreeDigest: 'b'.repeat(64),
        time: '2026-11-27T00:00:00.000Z',
        lane: '1. Engine (owns `src/engine/**`)',
        session: 'session-1',
      }),
      'utf8',
    )
    const decision = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'replay',
      calls: [],
      turn: 1,
      codeChanged: true,
      session: 'session-1',
    })
    expect(decision.decision).toBe('refuse')
    expect(decision.lanes?.map((entry) => entry.n)).toEqual([1])
    const steer = decision.steer ?? ''
    expect(steer).toContain('lane-tag: replay#1')
    expect(steer).not.toContain('lane-tag: replay#2')
    expect(steer.match(/subagent\(/gu)).toHaveLength(1)
  })

  it('refuses a src/** overlap and a dependency cycle', async () => {
    const overlap = await goal()
    overlap.harness.turnStart()
    await overlap.harness.checkpoint(
      plan([lane('one', 'lane-one', ['src/**']), lane('two', 'lane-two', ['src/file.ts'])]),
    )
    remedy(overlap.harness)
    await overlap.harness.turnStopping()
    expect(text(overlap.harness)).toContain('overlapping path scopes')

    const cycle = await goal()
    cycle.harness.turnStart()
    await expect(
      cycle.harness.checkpoint(
        plan([
          lane('one', 'lane-one', ['src/a.ts'], { blockedBy: ['two'] }),
          lane('two', 'lane-two', ['src/b.ts'], { blockedBy: ['one'] }),
        ]),
      ),
    ).rejects.toThrow(/blockedBy cycle/u)
  })

  it('fits eight missing lanes by position at the minimum budget', async () => {
    const { harness } = await goal({ config: { checkpoint: { maxMessageChars: 200 } } })
    harness.turnStart()
    const lanes = Array.from({ length: 8 }, (_value, index) =>
      lane(`lane-${String(index + 1)}`, `worker-${String(index + 1)}`, [
        `src/${String(index + 1)}`,
      ]),
    )
    await harness.checkpoint(plan(lanes))
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    const message = text(harness)
    expect(message).toContain('positions 1, 2, 3, 4, 5, 6, 7, 8')
    expect(message).toContain(String((await harness.readRecord()).checkpoint))
    expect(message.length).toBeLessThanOrEqual(200)
  })

  it('arbitrates a concurrent reservation across both guards', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-atomic-'))
    cleanups.push(async () => {
      await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
    })
    const input = { root: '/tmp/atomic-root', laneKey: 'a', session: 's' }
    const [one, two] = await Promise.all([
      goalReserveLaneRoot(root, { ...input, callId: 'goal-call' }),
      wfReserveLaneRoot(root, { ...input, callId: 'workflow-call' }),
    ])
    expect([one.ok, two.ok].filter((ok) => ok)).toHaveLength(1)
    await goalReleaseLaneRoot(root, 'goal-call')
    await wfReleaseLaneRoot(root, 'workflow-call')
  })

  it('retains aged live and pending reservations until confirmed termination', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-aged-'))
    cleanups.push(async () => {
      await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
    })
    await mkdir(join(root, '.dsh'), { recursive: true })
    await writeFile(
      join(root, '.dsh', 'lane-roots.json'),
      JSON.stringify({
        version: 1,
        reservations: [
          {
            root: '/tmp/aged-live',
            callId: 'old-live-call',
            laneKey: 'a',
            session: 's',
            status: 'live',
            child: 'child-a',
            at: 1,
            updatedAt: 1,
          },
          {
            root: '/tmp/aged-pending',
            callId: 'old-pending-call',
            laneKey: 'b',
            session: 's',
            status: 'pending',
            at: 1,
            updatedAt: Date.now() - 600_001,
          },
        ],
      }),
      'utf8',
    )
    const live = await wfReserveLaneRoot(root, {
      root: '/tmp/aged-live',
      callId: 'new-live-call',
      laneKey: 'c',
      session: 's',
    })
    const pending = await goalReserveLaneRoot(root, {
      root: '/tmp/aged-pending',
      callId: 'new-pending-call',
      laneKey: 'd',
      session: 's',
    })
    const pendingWf = await wfReserveLaneRoot(root, {
      root: '/tmp/aged-pending',
      callId: 'wf-new-pending',
      laneKey: 'd',
      session: 's',
    })
    expect(live.ok).toBe(false)
    expect(pending.ok).toBe(false)
    expect(pendingWf.ok).toBe(false)
    // A confirmed failure/cancellation releases the pending reservation.
    await goalReleaseLaneRoot(root, 'old-pending-call')
    const retried = await wfReserveLaneRoot(root, {
      root: '/tmp/aged-pending',
      callId: 'retry-call',
      laneKey: 'e',
      session: 's',
    })
    expect(retried.ok).toBe(true)
    await wfReleaseLaneRoot(root, 'retry-call')
  })

  it('prints a checkpoint commit that succeeds in a clean repository', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'lane-clean-'))
    cleanups.push(async () => {
      await rm(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
    })
    const root = join(parent, 'repo')
    await mkdir(join(root, 'openspec', 'changes', 'replay'), { recursive: true })
    await writeFile(
      join(root, 'openspec', 'changes', 'replay', 'tasks.md'),
      '# Tasks\n\n## 1. Engine (owns `src/**`)\n\n- [ ] 1.1 Engine task\n',
      'utf8',
    )
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: root, stdio: 'ignore' })
    }
    git('init')
    git('config', 'user.name', 'lane-clean')
    git('config', 'user.email', 'lane-clean@example.test')
    git('add', '-A')
    git('commit', '-m', 'init')
    const decision = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'replay',
      calls: [],
      turn: 1,
      codeChanged: true,
      session: 'session-1',
    })
    expect(decision.steer).toContain('git commit --allow-empty')
    // The steer names the checkout for the HEAD the printed commit extends, so
    // that path is created from the post-commit HEAD and is the worker's cwd.
    const checkout = /git worktree add (\S+) -b (\S+)/u.exec(decision.steer ?? '')
    expect(checkout?.[1]).toMatch(/^\.\.\/wt-replay-1-[0-9a-f]{8}$/u)
    const path = checkout?.[1]
    const branch = checkout?.[2]
    if (path === undefined || branch === undefined) {
      throw new Error('the steer has no checkout command')
    }
    git('add', '-A', ':/')
    git('add', '-f', ':(top)openspec/changes/replay')
    git('commit', '--allow-empty', '-m', 'lane checkpoint before fan-out')
    git('worktree', 'add', path, '-b', branch)
    expect(existsSync(join(root, path))).toBe(true)
    expect(decision.steer).toContain(`cwd: "${path}"`)
    // A second dispatch must give the replacement worker the revised plan.
    const tasksPath = join(root, 'openspec', 'changes', 'replay', 'tasks.md')
    await writeFile(
      tasksPath,
      '# Tasks\n\n## 1. Engine (owns `src/**`)\n\n- [ ] 1.2 Revised task\n',
      'utf8',
    )
    const second = await evaluateOwnedLaneGate({
      workspace: root,
      change: 'replay',
      calls: [],
      turn: 2,
      codeChanged: true,
      session: 'session-1',
    })
    const checkout2 = /git worktree add (\S+) -b (\S+)/u.exec(second.steer ?? '')
    const path2 = checkout2?.[1]
    const branch2 = checkout2?.[2]
    if (path2 === undefined || branch2 === undefined) {
      throw new Error('the second steer has no checkout command')
    }
    git('add', '-A', ':/')
    git('add', '-f', ':(top)openspec/changes/replay')
    git('commit', '--allow-empty', '-m', 'lane checkpoint before fan-out')
    git('worktree', 'add', path2, '-b', branch2)
    expect(
      await readFile(join(root, path2, 'openspec', 'changes', 'replay', 'tasks.md'), 'utf8'),
    ).toContain('1.2 Revised task')
    // The first sibling and branch keep the old plan.
    expect(
      await readFile(join(root, path, 'openspec', 'changes', 'replay', 'tasks.md'), 'utf8'),
    ).not.toContain('1.2 Revised task')
  })

  it('restores a matching prompt-only start without assigning the lane', async () => {
    const original = await goal()
    original.harness.turnStart()
    await original.harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'])]))
    const id = String((await original.harness.readRecord()).checkpoint)
    // The prompt-only call is stored history, not a live call. Seed it before
    // the restored engine starts so a regression that replays history cannot
    // pass by matching the call after startup.
    const call = original.harness.toolCall('subagent', {
      prompt: `checkpoint-lane: ${id}/docs. Take it.`,
    })
    original.harness.toolResult(call, 'started')
    remedy(original.harness)
    const restored = await goal({
      workspace: original.harness.workspace,
      sessionId: original.harness.sessionId,
      history: [...original.harness.events],
    })
    const harness = restored.harness
    harness.turnStart()
    await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'])]))
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    expect(text(harness)).toContain('Unassigned lane positions: 1')
    expect(text(harness)).toContain('"docs"')
  })
})

it('does not reclaim a live lock just because it is old', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lane-lock-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  })
  const lock = join(root, '.dsh', 'lane-roots.lock')
  await mkdir(lock, { recursive: true })
  await writeFile(
    join(lock, 'owner.json'),
    JSON.stringify({ token: 'other', pid: process.pid }),
    'utf8',
  )
  const old = new Date(Date.now() - 60_000)
  await utimes(lock, old, old)
  await expect(
    wfReserveLaneRoot(root, {
      root: '/tmp/locked-root',
      callId: 'waiting-call',
      laneKey: 'a',
      session: 's',
    }),
  ).rejects.toThrow(/lock/u)
})

it('denies a reservation whose timestamp cannot be verified', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lane-stamp-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  })
  await mkdir(join(root, '.dsh'), { recursive: true })
  await writeFile(
    join(root, '.dsh', 'lane-roots.json'),
    JSON.stringify({
      version: 1,
      reservations: [
        { root: '/tmp/stamp-root', callId: 'old', laneKey: 'a', session: 's', status: 'pending' },
      ],
    }),
    'utf8',
  )
  await expect(
    wfReserveLaneRoot(root, {
      root: '/tmp/stamp-root',
      callId: 'new',
      laneKey: 'b',
      session: 's',
    }),
  ).rejects.toThrow(/verifiable timestamp/u)
})

it('rejects a linked checkout nested inside the lead tree', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lane-nested-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  })
  const repo = join(root, 'repo')
  await mkdir(repo, { recursive: true })
  await writeFile(join(repo, '.gitignore'), '.agents/\n', 'utf8')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'lane-nested')
  git('config', 'user.email', 'lane-nested@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  git('worktree', 'add', '.agents/nested', '-b', 'nested')
  git('worktree', 'add', '../sibling', '-b', 'sibling')
  expect(await wfLinkedWorktreeRoot(repo, '.agents/nested')).toHaveProperty('reason')
  const sibling = await wfLinkedWorktreeRoot(repo, '../sibling')
  expect(sibling).toHaveProperty('root')
})

it('recovers a lock interrupted before its owner was published', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lane-interrupted-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  })
  const lock = join(root, '.dsh', 'lane-roots.lock')
  await mkdir(lock, { recursive: true })
  const old = new Date(Date.now() - 60_000)
  await utimes(lock, old, old)
  const result = await wfReserveLaneRoot(root, {
    root: '/tmp/interrupted-root',
    callId: 'after-crash',
    laneKey: 'a',
    session: 's',
  })
  expect(result.ok).toBe(true)
  await wfReleaseLaneRoot(root, 'after-crash')
})

it('accepts a version-1 reservation and releases it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lane-v1-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  })
  await mkdir(join(root, '.dsh'), { recursive: true })
  await writeFile(
    join(root, '.dsh', 'lane-roots.json'),
    JSON.stringify({
      version: 1,
      reservations: [
        {
          root: '/tmp/v1-root',
          callId: 'legacy-call',
          laneKey: 'a',
          session: 's',
          status: 'live',
          at: Date.now() - 1_000,
        },
      ],
    }),
    'utf8',
  )
  const other = await wfReserveLaneRoot(root, {
    root: '/tmp/v1-other',
    callId: 'new-call',
    laneKey: 'b',
    session: 's',
  })
  expect(other.ok).toBe(true)
  await wfReleaseLaneRoot(root, 'legacy-call')
  const stored = JSON.parse(await readFile(join(root, '.dsh', 'lane-roots.json'), 'utf8')) as {
    reservations: Array<{ callId: string }>
  }
  expect(stored.reservations.some((entry) => entry.callId === 'legacy-call')).toBe(false)
})

it('serializes two stale-lock reclaimers into one reservation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lane-reclaim-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  })
  const lock = join(root, '.dsh', 'lane-roots.lock')
  await mkdir(lock, { recursive: true })
  await writeFile(join(lock, 'owner.json'), JSON.stringify({ token: 'dead', pid: 999_999 }), 'utf8')
  const old = new Date(Date.now() - 60_000)
  await utimes(lock, old, old)
  const outcomes = await Promise.all([
    wfReserveLaneRoot(root, {
      root: '/tmp/reclaim-same',
      callId: 'one',
      laneKey: 'a',
      session: 's',
    }),
    goalReserveLaneRoot(root, {
      root: '/tmp/reclaim-same',
      callId: 'two',
      laneKey: 'b',
      session: 's',
    }),
  ])
  expect(outcomes.filter((entry) => entry.ok)).toHaveLength(1)
})

it('scopes reservation ownership by session and call id', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lane-session-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  })
  const first = await wfReserveLaneRoot(root, {
    root: '/tmp/session-root',
    callId: 'same-call',
    laneKey: 'a',
    session: 'session-a',
  })
  const repeat = await wfReserveLaneRoot(root, {
    root: '/tmp/session-root',
    callId: 'same-call',
    laneKey: 'a',
    session: 'session-a',
  })
  expect(first.ok).toBe(true)
  expect(repeat.ok).toBe(true)
  const collision = await goalReserveLaneRoot(root, {
    root: '/tmp/session-root',
    callId: 'same-call',
    laneKey: 'b',
    session: 'session-b',
  })
  expect(collision.ok).toBe(false)
  await wfReleaseLaneRoot(root, 'same-call', 'session-b')
  const stored = JSON.parse(await readFile(join(root, '.dsh', 'lane-roots.json'), 'utf8')) as {
    reservations: Array<{ session: string }>
  }
  expect(stored.reservations.some((entry) => entry.session === 'session-a')).toBe(true)
  await wfReleaseLaneRoot(root, 'same-call', 'session-a')
})

it('arbitrates one canonical root across separate lead checkouts', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'lane-shared-root-'))
  cleanups.push(async () => {
    await rm(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  })
  const repo = join(parent, 'repo')
  await mkdir(repo, { recursive: true })
  await writeFile(join(repo, '.gitignore'), '.dsh/\n', 'utf8')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'lane-shared')
  git('config', 'user.email', 'lane-shared@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  git('worktree', 'add', '../lead-a', '-b', 'lead-a')
  git('worktree', 'add', '../lead-b', '-b', 'lead-b')
  const first = await wfReserveLaneRoot(join(parent, 'lead-a'), {
    root: '/tmp/shared-worker',
    callId: 'call-a',
    laneKey: 'a',
    session: 'session-a',
  })
  const second = await goalReserveLaneRoot(join(parent, 'lead-b'), {
    root: '/tmp/shared-worker',
    callId: 'call-b',
    laneKey: 'b',
    session: 'session-b',
  })
  expect(first.ok).toBe(true)
  expect(second.ok).toBe(false)
})
it('removes a lock whose owner could not be published and retries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lane-owner-write-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  })
  const input = {
    root: '/tmp/owner-write-root',
    callId: 'owner-write-call',
    laneKey: 'a',
    session: 's',
  }
  await expect(
    wfReserveLaneRoot(root, input, {
      ownerWriter: async () => {
        throw new Error('disk full')
      },
    }),
  ).rejects.toThrow(/owner could not be written/)
  const retry = await wfReserveLaneRoot(root, input)
  expect(retry.ok).toBe(true)
  await wfReleaseLaneRoot(root, input.callId, input.session)
})
it('migrates a live workspace reservation into the shared store', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'lane-migrate-'))
  cleanups.push(async () => {
    await rm(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  })
  const repo = join(parent, 'repo')
  await mkdir(repo, { recursive: true })
  await writeFile(join(repo, '.gitignore'), '.dsh/\n', 'utf8')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'lane-migrate')
  git('config', 'user.email', 'lane-migrate@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  git('worktree', 'add', '../lead-a', '-b', 'lead-a')
  git('worktree', 'add', '../lead-b', '-b', 'lead-b')
  const leadA = join(parent, 'lead-a')
  await mkdir(join(leadA, '.dsh'), { recursive: true })
  await writeFile(
    join(leadA, '.dsh', 'lane-roots.json'),
    JSON.stringify({
      version: 1,
      reservations: [
        {
          root: '/tmp/migrated-root',
          callId: 'old-call',
          laneKey: 'old',
          session: 'old-session',
          status: 'live',
          at: Date.now() - 1_000,
          updatedAt: Date.now() - 1_000,
        },
      ],
    }),
    'utf8',
  )
  const denied = await goalReserveLaneRoot(join(parent, 'lead-b'), {
    root: '/tmp/migrated-root',
    callId: 'new-call',
    laneKey: 'new',
    session: 'new-session',
  })
  expect(denied.ok).toBe(false)
})

it('recovers from an abandoned reclaim claim', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lane-reclaim-claim-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  })
  const lock = join(root, '.dsh', 'lane-roots.lock')
  await mkdir(lock, { recursive: true })
  await writeFile(join(lock, 'owner.json'), JSON.stringify({ token: 'dead', pid: 999_999 }))
  const claim = `${lock}.reclaim`
  await mkdir(claim, { recursive: true })
  const old = new Date(Date.now() - 60_000)
  await utimes(lock, old, old)
  await utimes(claim, old, old)
  const result = await wfReserveLaneRoot(root, {
    root: '/tmp/reclaim-claim-root',
    callId: 'after-claim',
    laneKey: 'a',
    session: 's',
  })
  expect(result.ok).toBe(true)
})
it('does not release another session root when a call id is reused', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lane-session-release-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  })
  await wfReserveLaneRoot(root, {
    root: '/tmp/session-release-root',
    callId: 'shared-call',
    laneKey: 'a',
    session: 'session-a',
  })
  await wfReleaseLaneRoot(root, 'shared-call', 'session-b')
  const stored = JSON.parse(await readFile(join(root, '.dsh', 'lane-roots.json'), 'utf8')) as {
    reservations: Array<{ session: string }>
  }
  expect(stored.reservations.some((entry) => entry.session === 'session-a')).toBe(true)
  await wfReleaseLaneRoot(root, 'shared-call', 'session-a')
})
it('does not steal a live lock whose directory is older than the stale interval', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lane-live-lock-'))
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
  })
  const lock = join(root, '.dsh', 'lane-roots.lock')
  await mkdir(lock, { recursive: true })
  await writeFile(
    join(lock, 'owner.json'),
    JSON.stringify({ token: 'live', pid: process.pid }),
    'utf8',
  )
  const old = new Date(Date.now() - 60_000)
  await utimes(lock, old, old)
  await expect(
    wfReserveLaneRoot(root, {
      root: '/tmp/live-lock-root',
      callId: 'live-lock-call',
      laneKey: 'a',
      session: 's',
    }),
  ).rejects.toThrow(/held by another reservation/)
  await rm(lock, { recursive: true, force: true })
})
