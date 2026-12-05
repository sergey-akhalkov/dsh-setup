import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type Definition, validateDefinition } from '../src/host/definitions.ts'
import { currentSpecDigest } from '../src/host/evidence.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import { apply } from '../src/host/index.ts'
import { definitionsRegistry } from '../src/host/registry.ts'
import { recoverRuns } from '../src/host/resume.ts'
import {
  createRun,
  readAuthenticatedRun,
  setRunStatus,
  settleStep,
  type WorkflowRun,
  writeRun,
} from '../src/host/runs.ts'
import { sectionRecordId, taskIdOf } from '../src/host/tasks.ts'

/**
 * Startup recovery regression: the shipped task-review's completion step settles
 * from its portable coverage check when the owner session is gone and the review
 * step was already done before the crash, so the run becomes completed.
 */

type Listener = (...args: unknown[]) => unknown

const KEY = 'a'.repeat(64)
const TASK_TEXT = 'Only task'
const TASK_ID = taskIdOf(TASK_TEXT)
const CRASHED_SESSION = 'session-crashed'
const TEMP_DIRECTORIES: string[] = []
/** Every fake host keeps real plugin effects alive; dispose them per test. */
const HOSTS: Array<{ dispose(): void }> = []
/** Per-test custom definitions; a runner timeout must not leave them installed. */
const DEFINITION_CLEANUPS: Array<() => void> = []

/** Register a test definition whose cleanup survives a timed-out test body. */
function registerTestDefinition(
  contribution: Parameters<typeof definitionsRegistry.register>[0],
): () => void {
  const unregister = definitionsRegistry.register(contribution)
  DEFINITION_CLEANUPS.push(unregister)
  return unregister
}

afterEach(async () => {
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const cleanup of DEFINITION_CLEANUPS.splice(0)) cleanup()
  for (const host of HOSTS.splice(0)) host.dispose()
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    }),
  )
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-completion-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

/** A git workspace whose one checked task already has a portable PASS. */
async function approvedWorkspace(): Promise<string> {
  const workspace = await tempWorkspace()
  await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
  const changeDir = join(workspace, 'openspec', 'changes', 'auth')
  await mkdir(join(changeDir, 'specs', 'auth'), { recursive: true })
  await mkdir(join(changeDir, 'reviews'), { recursive: true })
  await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
  await writeFile(join(changeDir, 'design.md'), '# Design\n', 'utf8')
  await writeFile(
    join(changeDir, 'tasks.md'),
    '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Only task\n',
    'utf8',
  )
  await writeFile(join(changeDir, 'specs', 'auth', 'spec.md'), '# Spec\n', 'utf8')
  // The committed subset `portableApprovalOf` writes; coverage never compares
  // the digest, so a fixed 64-hex value satisfies the portable schema.
  await writeFile(
    join(changeDir, 'reviews', `${TASK_ID}.json`),
    `${JSON.stringify({
      rule: 'task-review',
      change: 'auth',
      scope: 'task',
      taskId: TASK_ID,
      digest: 'a'.repeat(64),
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent' },
      time: '2026-11-19T09:00:00.000Z',
    })}\n`,
    'utf8',
  )
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'recovery')
  git('config', 'user.email', 'recovery@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  return workspace
}

/** The run a crash left behind: the review done, the completion step open. */
async function crashedRun(workspace: string): Promise<string> {
  const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
  const run = createRun({
    definition: 'task-review',
    trigger: 'fs.change',
    session: CRASHED_SESSION,
    workspace,
    context: {
      name: 'auth',
      taskId: TASK_ID,
      section: '1',
      sectionTitle: '1. Engine',
      taskIds: [TASK_ID],
    },
    steps: ['review', 'complete-review'],
    now: 1_000,
  })
  await writeRun(workspace, run, auth)
  await writeRun(workspace, settleStep(run, 'review', 'done', { at: 1_100 }), auth)
  return run.id
}

function fakeHost(
  workspace: string,
  services: Record<string, unknown> = {},
): {
  readonly ctx: Record<string, unknown>
  readonly agent: Record<string, unknown>
  readonly emit: (name: string, payload: unknown) => Promise<void>
  dispose(): void
} {
  const listeners = new Map<string, Listener[]>()
  const disposers: Array<() => void> = []
  const provided = new Map<string, unknown>(Object.entries(services))
  const agent = {
    id: 'session-1',
    session: { id: 'session-1', header: { origin: 'root' as const } },
    ctx: { on: () => () => {} },
    steer: () => {},
    inbox: { remove: () => true },
    inject: () => {},
  }
  const tools: Record<string, unknown> = {
    get: (name: string) =>
      ['delegate', 'task_progress', 'delegation_status', 'work_checkpoint'].includes(name)
        ? { name }
        : undefined,
    register: () => () => {},
  }
  const ctx: Record<string, unknown> = {
    systemPrompt: { context: () => () => {} },
    get(name: string): unknown {
      if (name === 'agents') return { get: () => agent, list: () => [agent] }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: unknown) => ({ targetKey: String(path) }),
          watch: async () => async () => {},
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => {} } }
      if (name === 'tools') return tools
      if (name === 'delegationRulesStatus') {
        return { workflowOwned: false, specReview: true, taskProgress: true, laneFanout: true }
      }
      if (name === 'goalContinuityStatus') return { automation: false }
      if (name === 'verificationGateStatus') return { steering: false }
      if (name === 'commands') return { register: () => () => {} }
      if (provided.has(name)) return provided.get(name)
      return undefined
    },
    provide(name: string, value: unknown): void {
      provided.set(name, value)
    },
    on(name: string, listener: Listener): () => void {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {}
    },
    effect(callback: () => () => void): () => void {
      const disposer = callback()
      if (typeof disposer === 'function') disposers.push(disposer)
      return () => {}
    },
  }
  const host = {
    ctx,
    agent,
    emit: async (name: string, payload: unknown): Promise<void> => {
      for (const listener of listeners.get(name) ?? []) await listener(payload)
    },
    dispose(): void {
      for (let index = disposers.length - 1; index >= 0; index -= 1) {
        try {
          disposers[index]?.()
        } catch {
          // The case is over; a cleanup error must not fail it.
        }
      }
      disposers.length = 0
      listeners.clear()
    },
  }
  HOSTS.push(host)
  return host
}

async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 120_000,
): Promise<void> {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('the host did not settle in time')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** A workspace with one checked task but no portable approvals. */
async function plainWorkspace(): Promise<string> {
  const workspace = await tempWorkspace()
  await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
  const changeDir = join(workspace, 'openspec', 'changes', 'auth')
  await mkdir(join(changeDir, 'specs', 'auth'), { recursive: true })
  await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
  await writeFile(join(changeDir, 'design.md'), '# Design\n', 'utf8')
  await writeFile(join(changeDir, 'specs', 'auth', 'spec.md'), '# Spec\n', 'utf8')
  await writeFile(
    join(changeDir, 'tasks.md'),
    '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Only task\n',
    'utf8',
  )
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'recovery')
  git('config', 'user.email', 'recovery@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  return workspace
}

/**
 * The crash window: the local record names the running run but the run file was
 * never settled. `record` is what recovery must classify.
 */
async function crashedReview(
  workspace: string,
  record: {
    verdict: 'PASS' | 'FINDINGS' | 'ERROR'
    findings?: Array<Record<string, string>>
    failureClass?: string
    error?: string
  },
): Promise<WorkflowRun> {
  const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
  const run = createRun({
    definition: 'task-review',
    trigger: 'fs.change',
    session: CRASHED_SESSION,
    workspace,
    context: {
      name: 'auth',
      taskId: sectionRecordId('1'),
      section: '1',
      sectionTitle: '1. Engine',
      taskIds: [TASK_ID],
    },
    steps: ['review', 'complete-review'],
    now: 1_000,
  })
  await writeRun(workspace, run, auth)
  const path = join(
    workspace,
    '.dsh',
    'workflows',
    'records',
    'task-review',
    'auth',
    'tasks',
    `${sectionRecordId('1')}.json`,
  )
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(
    path,
    `${JSON.stringify({
      definition: 'task-review',
      rule: 'task-review',
      change: 'auth',
      phase: 'task',
      scope: 'task',
      taskId: sectionRecordId('1'),
      taskIds: [TASK_ID],
      digest: 'a'.repeat(64),
      verdict: record.verdict,
      findings: record.findings ?? [],
      target: { provider: 'codex-subagent' },
      reviewer: 'codex',
      runId: run.id,
      time: '2026-11-28T00:00:00.000Z',
      ...(record.failureClass === undefined ? {} : { failureClass: record.failureClass }),
      ...(record.error === undefined ? {} : { error: record.error }),
    })}\n`,
    'utf8',
  )
  return run
}

async function waitForRun(
  workspace: string,
  runId: string,
  check: (run: WorkflowRun) => boolean,
): Promise<WorkflowRun> {
  const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
  let current = await readAuthenticatedRun(workspace, runId, auth)
  await waitFor(async () => {
    current = await readAuthenticatedRun(workspace, runId, auth)
    return current !== undefined && check(current)
  })
  if (current === undefined) throw new Error('the run disappeared')
  return current
}

describe('review recovery classes', { timeout: 300_000 }, () => {
  it('settles an accepted PASS review step and waits for the remaining coverage', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await plainWorkspace()
    const run = await crashedReview(workspace, { verdict: 'PASS' })
    const activations: string[] = []
    apply(
      fakeHost(workspace, {
        subagents: {
          getProvider: () => ({ capabilities: { agentOptions: false } }),
          startActivation: async () => {
            activations.push('started')
            throw new Error('recovery must not start a reviewer')
          },
        },
      }).ctx as never,
      { reviewers: { codex: { provider: 'codex-subagent' } } },
    )
    const settled = await waitForRun(
      workspace,
      run.id,
      (current) => current.steps.find((step) => step.id === 'review')?.state === 'done',
    )
    expect(settled.status).toBe('running')
    expect(settled.steps.find((step) => step.id === 'complete-review')?.state).toBe('open')
    expect(activations).toEqual([])
  })

  it('blocks FINDINGS at the crash window without approval and starts no reviewer', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await plainWorkspace()
    const run = await crashedReview(workspace, {
      verdict: 'FINDINGS',
      findings: [
        {
          severity: 'P0',
          class: 'state-persistence',
          title: 'a finding',
          evidence: 'the record proves it',
          fix: 'repair it',
        },
        {
          severity: 'P1',
          class: 'state-persistence',
          title: 'a second finding',
          evidence: 'the record proves it twice',
          fix: 'repair both',
        },
      ],
    })
    const activations: string[] = []
    const host = fakeHost(workspace, {
      subagents: {
        getProvider: () => ({ capabilities: { agentOptions: false } }),
        startActivation: async () => {
          activations.push('started')
          throw new Error('a blocked FINDINGS must not start a reviewer')
        },
      },
    })
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    const settled = await waitForRun(workspace, run.id, (current) => current.status === 'blocked')
    const review = settled.steps.find((step) => step.id === 'review')
    expect(review).toMatchObject({ state: 'blocked', evidence: { kind: 'record' } })
    expect(review?.reason).toContain('FINDINGS')
    // The structured settlement is persisted by the initial recovery, so the
    // first unchanged close reuses it instead of demoting the step to failed.
    expect(review?.settlement?.verdict).toBe('FINDINGS')
    expect(settled.reason).toContain(`section: "id:${sectionRecordId('1')}"`)
    expect(settled.reason).toContain('state-persistence (2)')
    expect(settled.reason).toContain('fix the findings so the reviewed digest moves')
    // The run belongs to the crashed session; its owning-session close must
    // exercise the ordinary advance branch, not a foreign-session refusal.
    const ownerAgent = {
      ...host.agent,
      session: { ...(host.agent.session as Record<string, unknown>), id: CRASHED_SESSION },
    }
    await host.emit('agent/turn-stopping', { agent: ownerAgent as never, turn: 1 })
    const again = await readAuthenticatedRun(
      workspace,
      run.id,
      HostAuth.fromKey(Buffer.from(KEY, 'hex')),
    )
    expect(again?.status).toBe('blocked')
    expect(again?.steps.find((step) => step.id === 'review')?.state).toBe('blocked')
    expect(activations).toEqual([])
    // A second host restart re-runs startup reconciliation: the classified
    // blocked record must stay blocked instead of becoming interrupted.
    const restartedActivations: string[] = []
    const restarted = fakeHost(workspace, {
      subagents: {
        getProvider: () => ({ capabilities: { agentOptions: false } }),
        startActivation: async () => {
          restartedActivations.push('started')
          throw new Error('a settled non-PASS must not start a reviewer')
        },
      },
    })
    apply(restarted.ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    // The close awaits recovery first: no fixed sleep decides the read.
    await restarted.emit('agent/turn-stopping', {
      agent: {
        ...restarted.agent,
        session: { ...(restarted.agent.session as Record<string, unknown>), id: CRASHED_SESSION },
      } as never,
      turn: 2,
    })
    const afterRestart = await readAuthenticatedRun(
      workspace,
      run.id,
      HostAuth.fromKey(Buffer.from(KEY, 'hex')),
    )
    expect(afterRestart?.status).toBe('blocked')
    expect(afterRestart?.steps.find((step) => step.id === 'review')).toMatchObject({
      state: 'blocked',
      evidence: { kind: 'record' },
    })
    expect(restartedActivations).toEqual([])
  })

  it('keeps a recovered terminal ERROR blocked on the next unchanged close', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await plainWorkspace()
    const run = await crashedReview(workspace, {
      verdict: 'ERROR',
      failureClass: 'invalid-output',
      error: 'the reviewer returned prose only',
      findings: [
        {
          severity: 'P0',
          class: 'state-persistence',
          title: 'first persistence finding',
          evidence: 'first evidence',
          fix: 'first fix',
        },
        {
          severity: 'P1',
          class: 'state-persistence',
          title: 'second persistence finding',
          evidence: 'second evidence',
          fix: 'second fix',
        },
      ],
    })
    const activations: string[] = []
    const host = fakeHost(workspace, {
      subagents: {
        getProvider: () => ({ capabilities: { agentOptions: false } }),
        startActivation: async () => {
          activations.push('started')
          throw new Error('a terminal ERROR must not start a reviewer')
        },
      },
    })
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    const settled = await waitForRun(workspace, run.id, (current) => current.status === 'blocked')
    expect(settled.steps.find((step) => step.id === 'review')).toMatchObject({
      state: 'blocked',
      evidence: { kind: 'record' },
    })
    expect(settled.reason).toContain('invalid-output')
    expect(settled.reason).toContain('state-persistence (2)')
    expect(settled.reason).toContain('fix the findings so the reviewed digest moves')
    // The first recovery persists the ERROR settlement; the next unchanged
    // close must not demote it to a recordless failed state.
    expect(settled.steps.find((step) => step.id === 'review')?.settlement?.verdict).toBe('ERROR')
    // The fresh-round remedy names the recovered section, not a bare change.
    expect(settled.reason).toContain(`section: "id:${sectionRecordId('1')}"`)
    // The run belongs to the crashed session; its owning-session close must
    // exercise the ordinary advance branch, not a foreign-session refusal.
    const ownerAgent = {
      ...host.agent,
      session: { ...(host.agent.session as Record<string, unknown>), id: CRASHED_SESSION },
    }
    await host.emit('agent/turn-stopping', { agent: ownerAgent as never, turn: 1 })
    const again = await readAuthenticatedRun(
      workspace,
      run.id,
      HostAuth.fromKey(Buffer.from(KEY, 'hex')),
    )
    expect(again?.status).toBe('blocked')
    expect(again?.steps.find((step) => step.id === 'review')?.state).toBe('blocked')
    expect(activations).toEqual([])
    // A second host restart re-runs startup reconciliation: the classified
    // blocked record must stay blocked instead of becoming interrupted.
    const restartedActivations: string[] = []
    const restarted = fakeHost(workspace, {
      subagents: {
        getProvider: () => ({ capabilities: { agentOptions: false } }),
        startActivation: async () => {
          restartedActivations.push('started')
          throw new Error('a settled non-PASS must not start a reviewer')
        },
      },
    })
    apply(restarted.ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    // The close awaits recovery first: no fixed sleep decides the read.
    await restarted.emit('agent/turn-stopping', {
      agent: {
        ...restarted.agent,
        session: { ...(restarted.agent.session as Record<string, unknown>), id: CRASHED_SESSION },
      } as never,
      turn: 2,
    })
    const afterRestart = await readAuthenticatedRun(
      workspace,
      run.id,
      HostAuth.fromKey(Buffer.from(KEY, 'hex')),
    )
    expect(afterRestart?.status).toBe('blocked')
    expect(afterRestart?.steps.find((step) => step.id === 'review')).toMatchObject({
      state: 'blocked',
      evidence: { kind: 'record' },
    })
    expect(restartedActivations).toEqual([])
  })

  it('derives a missing blocked settlement from the current record and keeps it stable', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await plainWorkspace()
    const run = await crashedReview(workspace, {
      verdict: 'FINDINGS',
      findings: [
        {
          severity: 'P1',
          class: 'state-persistence',
          title: 'first persistence finding',
          evidence: 'first evidence',
          fix: 'first fix',
        },
        {
          severity: 'P1',
          class: 'state-persistence',
          title: 'second persistence finding',
          evidence: 'second evidence',
          fix: 'second fix',
        },
      ],
    })
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const recordPath = `.dsh/workflows/records/task-review/auth/tasks/${sectionRecordId('1')}.json`
    // An older build classified this record without the structured settlement
    // and left a reason naming a different class line.
    const stale = setRunStatus(
      settleStep(run, 'review', 'blocked', {
        at: 1_500,
        reason: `the review settled on FINDINGS (2 P0/P1) at digest ${'a'.repeat(64)} (record ${recordPath}); concentrated classes: api-contract (2)`,
        evidence: { kind: 'record', path: recordPath, digest: 'a'.repeat(64) },
      }),
      'blocked',
      1_500,
    )
    await writeRun(workspace, stale, auth)
    apply(fakeHost(workspace).ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    const settled = await waitForRun(
      workspace,
      run.id,
      (current) => current.steps.find((step) => step.id === 'review')?.settlement !== undefined,
    )
    const review = settled.steps.find((step) => step.id === 'review')
    // The reason and the signature describe the same current publication.
    expect(review?.reason).toContain('state-persistence (2)')
    expect(review?.reason).not.toContain('api-contract (2)')
    expect(review?.reason).toContain(`section: "id:${sectionRecordId('1')}"`)
    expect(review?.settlement).toMatchObject({ verdict: 'FINDINGS', findings: 2 })
    expect(review?.at).toBeGreaterThan(1_500)
    const firstReason = review?.reason
    const firstAt = review?.at
    // A restart recomputes the same signature: nothing is rewritten, so the
    // reason and timestamp stay exactly as the first recovery wrote them.
    const restarted = fakeHost(workspace)
    apply(restarted.ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    await restarted.emit('agent/turn-stopping', {
      agent: {
        ...restarted.agent,
        session: { ...(restarted.agent.session as Record<string, unknown>), id: CRASHED_SESSION },
      } as never,
      turn: 2,
    })
    const again = await readAuthenticatedRun(workspace, run.id, auth)
    const againReview = again?.steps.find((step) => step.id === 'review')
    expect(againReview?.reason).toBe(firstReason)
    expect(againReview?.at).toBe(firstAt)
  })

  it('settles a large published FINDINGS record instead of its older portable PASS', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await approvedWorkspace()
    const findings = Array.from({ length: 60 }, (_, index) => ({
      severity: 'P1',
      class: 'state-persistence',
      title: `finding ${String(index)} ${'t'.repeat(1_900)}`,
      evidence: 'e'.repeat(2_000),
      fix: 'f'.repeat(2_000),
    }))
    const run = await crashedReview(workspace, { verdict: 'FINDINGS', findings })
    const activations: string[] = []
    apply(
      fakeHost(workspace, {
        subagents: {
          getProvider: () => ({ capabilities: { agentOptions: false } }),
          startActivation: async () => {
            activations.push('started')
            throw new Error('a settled FINDINGS must not start a reviewer')
          },
        },
      }).ctx as never,
      { reviewers: { codex: { provider: 'codex-subagent' } } },
    )
    // The published record is above the ordinary 256 KiB evidence bound; it is
    // still the unit's publication and must outrank the older portable PASS.
    const settled = await waitForRun(workspace, run.id, (current) => current.status === 'blocked')
    const review = settled.steps.find((step) => step.id === 'review')
    expect(review?.state).toBe('blocked')
    expect(review?.reason).toContain('FINDINGS')
    expect(activations).toEqual([])
  })

  it('does not settle a portable PASS over a present but unreadable local publication', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await approvedWorkspace()
    const run = await crashedReview(workspace, { verdict: 'FINDINGS' })
    const recordPath = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      'task-review',
      'auth',
      'tasks',
      `${sectionRecordId('1')}.json`,
    )
    // Above the publisher's own bound: the record cannot be read, but it exists.
    // Recovery must treat that as a publication, never as absence.
    await writeFile(
      recordPath,
      `${JSON.stringify({
        definition: 'task-review',
        rule: 'task-review',
        change: 'auth',
        phase: 'task',
        scope: 'task',
        taskId: sectionRecordId('1'),
        taskIds: [TASK_ID],
        digest: 'a'.repeat(64),
        verdict: 'FINDINGS',
        findings: [],
        target: { provider: 'codex-subagent' },
        reviewer: 'codex',
        runId: run.id,
        time: '2026-11-28T00:00:00.000Z',
        pad: 'x'.repeat(5 * 1024 * 1024),
      })}\n`,
      'utf8',
    )
    apply(fakeHost(workspace).ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    // The boot recovery is asynchronous; drive it directly so the classification
    // of this over-bound publication is what the test measures, not host timing.
    await recoverRuns(workspace, HostAuth.fromKey(Buffer.from(KEY, 'hex')))
    const settled = await waitForRun(workspace, run.id, (current) => current.status !== 'running')
    expect(settled.status).toBe('interrupted')
    expect(settled.steps.find((step) => step.id === 'review')?.state).toBe('open')
  })

  it('does not settle a portable PASS over an unreadable local record', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await approvedWorkspace()
    const run = await crashedReview(workspace, { verdict: 'FINDINGS' })
    const recordPath = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      'task-review',
      'auth',
      'tasks',
      `${sectionRecordId('1')}.json`,
    )
    // A present but non-file entry is not confirmed absence: recovery must not
    // fall back to the older portable PASS and mark the task done.
    await rm(recordPath)
    await mkdir(recordPath)
    apply(fakeHost(workspace).ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    const settled = await waitForRun(workspace, run.id, (current) => current.status !== 'running')
    expect(settled.status).toBe('interrupted')
    expect(settled.steps.find((step) => step.id === 'review')?.state).toBe('open')
  })

  it('does not settle a portable PASS over a dangling local record link', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await approvedWorkspace()
    const run = await crashedReview(workspace, { verdict: 'FINDINGS' })
    const recordPath = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      'task-review',
      'auth',
      'tasks',
      `${sectionRecordId('1')}.json`,
    )
    await rm(recordPath)
    try {
      await symlink(join(workspace, 'missing-target.json'), recordPath, 'file')
    } catch (error) {
      // A file symlink needs developer mode on Windows; skip only that host.
      if (['EPERM', 'EACCES', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        return
      }
      throw error
    }
    apply(fakeHost(workspace).ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    const settled = await waitForRun(workspace, run.id, (current) => current.status !== 'running')
    // A dangling link is a present local publication, not confirmed absence.
    expect(settled.status).toBe('interrupted')
    expect(settled.steps.find((step) => step.id === 'review')?.state).toBe('open')
  })

  it('recovers from a portable approval when a contained directory link holds no record', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await approvedWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const run = createRun({
      definition: 'task-review',
      trigger: 'fs.change',
      session: CRASHED_SESSION,
      workspace,
      context: {
        name: 'auth',
        taskId: TASK_ID,
        section: '1',
        sectionTitle: '1. Engine',
        taskIds: [TASK_ID],
      },
      steps: ['review', 'complete-review'],
      now: 1_000,
    })
    await writeRun(workspace, run, auth)
    const parent = join(workspace, '.dsh', 'workflows', 'records', 'task-review', 'auth')
    const contained = join(parent, 'contained-tasks')
    await mkdir(contained, { recursive: true })
    await symlink(contained, join(parent, 'tasks'), 'junction')
    apply(fakeHost(workspace).ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    const settled = await waitForRun(workspace, run.id, (current) => current.status !== 'running')
    // The link's target is inside the workspace and holds no record: the
    // publication is genuinely absent, so the portable approval recovers it.
    expect(settled.status).toBe('completed')
    expect(settled.steps.find((step) => step.id === 'review')?.evidence).toMatchObject({
      kind: 'record',
      path: `openspec/changes/auth/reviews/${TASK_ID}.json`,
    })
  })

  it('keeps a retryable start ERROR retry-eligible instead of blocking it', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await plainWorkspace()
    const run = await crashedReview(workspace, {
      verdict: 'ERROR',
      failureClass: 'provider-not-started',
      error: 'the provider did not start',
    })
    apply(fakeHost(workspace).ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    const settled = await waitForRun(workspace, run.id, (current) => current.status !== 'running')
    // A start/transport ERROR proves no outcome: recovery marks the run
    // interrupted, keeping the unit eligible for the next close.
    expect(settled.status).toBe('interrupted')
    expect(settled.steps.find((step) => step.id === 'review')?.state).toBe('open')
  })

  it('does not reuse a stored blocked step for a discarded-input ERROR', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await plainWorkspace()
    const run = await crashedReview(workspace, {
      verdict: 'ERROR',
      failureClass: 'reviewed-inputs-changed',
      error: 'the reviewed inputs changed during the review',
    })
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const recordPath = `.dsh/workflows/records/task-review/auth/tasks/${sectionRecordId('1')}.json`
    // This crashed run was already classified blocked from a matching record by
    // an older recovery. A discarded-input ERROR proves no verdict, so recovery
    // must interrupt it again instead of reusing the blocked settlement.
    const blocked = setRunStatus(
      settleStep(run, 'review', 'blocked', {
        at: 1_500,
        evidence: { kind: 'record', path: recordPath, digest: 'a'.repeat(64) },
      }),
      'blocked',
      1_500,
    )
    await writeRun(workspace, blocked, auth)
    apply(fakeHost(workspace).ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    const settled = await waitForRun(workspace, run.id, (current) => current.status !== 'blocked')
    expect(settled.status).toBe('interrupted')
  })

  it('keeps a PASS recovery incomplete while a required sibling is failed', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await plainWorkspace()
    const run = await crashedReview(workspace, { verdict: 'PASS' })
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    // A required step failed before the crash; a recovering PASS completes only
    // its own review step, never the run that still owes the failed sibling.
    const withFailure = settleStep(run, 'complete-review', 'failed', {
      at: 1_500,
      reason: 'the portable coverage check failed before the crash',
    })
    await writeRun(workspace, withFailure, auth)
    apply(fakeHost(workspace).ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    const settled = await waitForRun(
      workspace,
      run.id,
      (current) => current.steps.find((step) => step.id === 'review')?.state === 'done',
    )
    expect(settled.status).toBe('running')
    expect(settled.steps.find((step) => step.id === 'complete-review')).toMatchObject({
      state: 'failed',
      reason: 'the portable coverage check failed before the crash',
    })
  })
})

describe('gated flow and single-step recovery', { timeout: 300_000 }, () => {
  function intakeRecoveryDefinition(): Definition {
    return validateDefinition({
      v: 1,
      id: 'intake-recovery-test',
      name: 'Intake recovery test',
      version: 1,
      trigger: { kind: 'tool.pre-execute', match: {}, mode: 'active', dedupe: 'none' },
      settings: {
        allowModelStart: false,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
        gate: 'intake',
      },
      steps: [
        {
          id: 'requirements',
          title: 'Requirements',
          executor: 'main',
          prompt: 'Collect the requirements.',
          evidence: { kind: 'file', path: '.dsh/workflows/drafts/{name}/requirements.md' },
          next: 'review',
        },
        {
          id: 'review',
          title: 'Review the spec',
          executor: 'review',
          review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase: 'spec' },
          evidence: {
            kind: 'record',
            rule: 'intake-recovery-test',
            change: '{name}',
            scope: 'whole',
            phase: 'spec',
            verdicts: ['PASS', 'ERROR'],
            digest: 'current',
            path: '.dsh/workflows/records/intake-recovery-test/{name}/spec.json',
          },
          next: 'approval',
          blockTurnClose: true,
        },
        {
          id: 'approval',
          title: 'Owner approval',
          executor: 'main',
          prompt: 'Ask the owner.',
          evidence: { kind: 'file', path: '.dsh/workflows/drafts/{name}/approval.md' },
          next: 'end',
          blockTurnClose: true,
        },
      ],
    })
  }

  async function writeWholeRecord(
    workspace: string,
    runId: string | undefined,
    rule: string,
    store: string,
  ): Promise<void> {
    const digest = await currentSpecDigest(workspace, 'auth')
    if (digest === undefined) throw new Error('the change digest is missing')
    const directory = join(workspace, '.dsh', 'workflows', 'records', store, 'auth')
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, 'spec.json'),
      `${JSON.stringify({
        definition: store,
        rule,
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest,
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-11-28T00:00:00.000Z',
        ...(runId === undefined ? {} : { runId }),
      })}\n`,
      'utf8',
    )
  }

  it('completes a single-step review whose record names the run', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await plainWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const run = createRun({
      definition: 'spec-review',
      trigger: 'turn.stopping',
      session: CRASHED_SESSION,
      workspace,
      context: { name: 'auth' },
      steps: ['review'],
      now: 1_000,
    })
    await writeRun(workspace, run, auth)
    await writeWholeRecord(workspace, run.id, 'spec-review', 'spec-review')
    const activations: string[] = []
    apply(
      fakeHost(workspace, {
        subagents: {
          getProvider: () => ({ capabilities: { agentOptions: false } }),
          startActivation: async () => {
            activations.push('started')
            throw new Error('recovery must not start a reviewer')
          },
        },
      }).ctx as never,
      { reviewers: { codex: { provider: 'codex-subagent' } } },
    )
    const settled = await waitForRun(workspace, run.id, (current) => current.status === 'completed')
    expect(settled.status).toBe('completed')
    expect(settled.steps.find((step) => step.id === 'review')?.state).toBe('done')
    expect(activations).toEqual([])
  })

  it('recovers a gated intake review published before the crash', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await plainWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const definition = intakeRecoveryDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-recovery-test',
      definitions: [definition],
    })
    try {
      let run = createRun({
        definition: definition.id,
        trigger: 'tool.pre-execute',
        session: CRASHED_SESSION,
        workspace,
        context: { name: 'auth' },
        steps: definition.steps.map((step) => step.id),
        now: 1_000,
      })
      run = settleStep(run, 'requirements', 'done', { at: 1_100 })
      await writeRun(workspace, run, auth)
      await writeWholeRecord(workspace, run.id, 'intake-recovery-test', 'intake-recovery-test')
      apply(fakeHost(workspace).ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
      })
      const settled = await waitForRun(
        workspace,
        run.id,
        (current) => current.steps.find((step) => step.id === 'review')?.state === 'done',
      )
      expect(settled.status).toBe('running')
      expect(settled.steps.find((step) => step.id === 'approval')?.state).toBe('open')
    } finally {
      unregister()
    }
  })

  it('does not settle a gated intake review from an unattributed PASS', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await plainWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const definition = intakeRecoveryDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-recovery-test',
      definitions: [definition],
    })
    try {
      let run = createRun({
        definition: definition.id,
        trigger: 'tool.pre-execute',
        session: CRASHED_SESSION,
        workspace,
        context: { name: 'auth' },
        steps: definition.steps.map((step) => step.id),
        now: 1_000,
      })
      run = settleStep(run, 'requirements', 'done', { at: 1_100 })
      await writeRun(workspace, run, auth)
      // An older PASS for the same change and digest without a publisher cannot
      // advance an intake that crashed before publishing its own review.
      await writeWholeRecord(workspace, undefined, 'intake-recovery-test', 'intake-recovery-test')
      apply(fakeHost(workspace).ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
      })
      const settled = await waitForRun(
        workspace,
        run.id,
        (current) => current.status === 'interrupted',
      )
      expect(settled.status).toBe('interrupted')
      expect(settled.steps.find((step) => step.id === 'review')?.state).toBe('open')
      expect(settled.steps.find((step) => step.id === 'approval')?.state).toBe('open')
    } finally {
      unregister()
    }
  })

  it('keeps a gated flow completed when every required step is done through a restart', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await plainWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const definition = intakeRecoveryDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-recovery-test',
      definitions: [definition],
    })
    try {
      let run = createRun({
        definition: definition.id,
        trigger: 'tool.pre-execute',
        session: CRASHED_SESSION,
        workspace,
        context: { name: 'auth' },
        steps: definition.steps.map((step) => step.id),
        now: 1_000,
      })
      run = settleStep(run, 'requirements', 'done', { at: 1_100 })
      // The owner approval landed before the crash; only the published review
      // record is left for recovery to attach.
      await mkdir(join(workspace, '.dsh', 'workflows', 'drafts', 'auth'), { recursive: true })
      await writeFile(
        join(workspace, '.dsh', 'workflows', 'drafts', 'auth', 'approval.md'),
        'approved\n',
        'utf8',
      )
      run = settleStep(run, 'approval', 'done', { at: 1_200 })
      await writeRun(workspace, run, auth)
      await writeWholeRecord(workspace, run.id, 'intake-recovery-test', 'intake-recovery-test')
      apply(fakeHost(workspace).ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
      })
      const settled = await waitForRun(
        workspace,
        run.id,
        (current) => current.status === 'completed',
      )
      expect(settled.status).toBe('completed')
      // A second host restart must not reopen or interrupt the completed flow.
      const restarted = fakeHost(workspace)
      apply(restarted.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
      })
      await restarted.emit('agent/turn-stopping', {
        agent: {
          ...restarted.agent,
          session: { ...(restarted.agent.session as Record<string, unknown>), id: CRASHED_SESSION },
        } as never,
        turn: 2,
      })
      const afterRestart = await readAuthenticatedRun(workspace, run.id, auth)
      expect(afterRestart?.status).toBe('completed')
      expect(afterRestart?.steps.find((step) => step.id === 'review')?.state).toBe('done')
    } finally {
      unregister()
    }
  })

  it('keeps an intake interrupted before its review', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await plainWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const definition = intakeRecoveryDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-recovery-test',
      definitions: [definition],
    })
    try {
      const run = createRun({
        definition: definition.id,
        trigger: 'tool.pre-execute',
        session: CRASHED_SESSION,
        workspace,
        context: { name: 'auth' },
        steps: definition.steps.map((step) => step.id),
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      apply(fakeHost(workspace).ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
      })
      const settled = await waitForRun(
        workspace,
        run.id,
        (current) => current.status === 'interrupted',
      )
      expect(settled.status).toBe('interrupted')
      expect(settled.steps.find((step) => step.id === 'requirements')?.state).toBe('open')
      expect(settled.steps.find((step) => step.id === 'review')?.state).toBe('open')
    } finally {
      unregister()
    }
  })
})

describe('task review completion recovery', { timeout: 300_000 }, () => {
  it('settles complete-review from portable coverage after a crash with the owner session gone', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await approvedWorkspace()
    const runId = await crashedRun(workspace)
    const activations: string[] = []
    apply(
      fakeHost(workspace, {
        subagents: {
          getProvider: () => ({ capabilities: { agentOptions: false } }),
          startActivation: async () => {
            activations.push('started')
            throw new Error('recovery must not start a reviewer')
          },
        },
      }).ctx as never,
      { reviewers: { codex: { provider: 'codex-subagent' } } },
    )
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const current = async (): Promise<string | undefined> =>
      (await readAuthenticatedRun(workspace, runId, auth))?.status
    // Startup recovery settles the run from the evidence; no event or live owner
    // session of the crashed run fires here.
    await waitFor(async () => {
      const status = await current()
      return status !== undefined && status !== 'running'
    })
    const settled = await readAuthenticatedRun(workspace, runId, auth)
    expect(settled?.status).toBe('completed')
    expect(settled?.session).toBe(CRASHED_SESSION)
    expect(settled?.steps.map((step) => step.state)).toEqual(['done', 'done'])
    const completion = settled?.steps.find((step) => step.id === 'complete-review')
    expect(completion?.evidence).toMatchObject({ kind: 'check', callId: 'task-review-coverage' })
    expect(activations).toEqual([])
  })

  it('recovers the review step from the portable approval when the record was never written', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await approvedWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    // The crash fell between the portable approval write and the local record
    // write: the approval exists, the record does not, and the review step is
    // still open.
    const run = createRun({
      definition: 'task-review',
      trigger: 'fs.change',
      session: CRASHED_SESSION,
      workspace,
      context: {
        name: 'auth',
        taskId: TASK_ID,
        section: '1',
        sectionTitle: '1. Engine',
        taskIds: [TASK_ID],
      },
      steps: ['review', 'complete-review'],
      now: 1_000,
    })
    await writeRun(workspace, run, auth)
    apply(fakeHost(workspace).ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    await waitFor(async () => {
      const status = (await readAuthenticatedRun(workspace, run.id, auth))?.status
      return status !== undefined && status !== 'running'
    })
    const settled = await readAuthenticatedRun(workspace, run.id, auth)
    expect(settled?.status).toBe('completed')
    expect(settled?.steps.map((step) => step.state)).toEqual(['done', 'done'])
    expect(settled?.steps.find((step) => step.id === 'review')?.evidence).toMatchObject({
      kind: 'record',
      path: `openspec/changes/auth/reviews/${TASK_ID}.json`,
    })
  })

  it('recovers a section review from the approvals of every covered task', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const changeDir = join(workspace, 'openspec', 'changes', 'auth')
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
    await mkdir(join(changeDir, 'specs', 'auth'), { recursive: true })
    await mkdir(join(changeDir, 'reviews'), { recursive: true })
    await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
    await writeFile(join(changeDir, 'design.md'), '# Design\n', 'utf8')
    await writeFile(
      join(changeDir, 'tasks.md'),
      '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 First task\n- [x] 1.2 Second task\n',
      'utf8',
    )
    await writeFile(join(changeDir, 'specs', 'auth', 'spec.md'), '# Spec\n', 'utf8')
    const covered = [taskIdOf('First task'), taskIdOf('Second task')]
    for (const [index, id] of covered.entries()) {
      await writeFile(
        join(changeDir, 'reviews', `${id}.json`),
        `${JSON.stringify({
          rule: 'task-review',
          change: 'auth',
          scope: 'task',
          taskId: id,
          digest: 'a'.repeat(64),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: `2026-11-19T09:0${index}:00.000Z`,
        })}\n`,
        'utf8',
      )
    }
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
    }
    git('init')
    git('config', 'user.name', 'recovery')
    git('config', 'user.email', 'recovery@example.test')
    git('add', '-A')
    git('commit', '-m', 'init')
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const run = createRun({
      definition: 'task-review',
      trigger: 'fs.change',
      session: CRASHED_SESSION,
      workspace,
      context: {
        name: 'auth',
        taskId: sectionRecordId('1'),
        section: '1',
        sectionTitle: '1. Engine',
        taskIds: covered,
      },
      steps: ['review', 'complete-review'],
      now: 1_000,
    })
    await writeRun(workspace, run, auth)
    apply(fakeHost(workspace).ctx as never, {
      reviewers: { codex: { provider: 'codex-subagent' } },
    })
    await waitFor(async () => {
      const status = (await readAuthenticatedRun(workspace, run.id, auth))?.status
      return status !== undefined && status !== 'running'
    })
    const settled = await readAuthenticatedRun(workspace, run.id, auth)
    expect(settled?.status).toBe('completed')
    expect(settled?.steps.map((step) => step.state)).toEqual(['done', 'done'])
  })

  it('reclaims a recovered run when a later session supplies the missing approval', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const changeDir = join(workspace, 'openspec', 'changes', 'auth')
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
    await mkdir(join(changeDir, 'specs', 'auth'), { recursive: true })
    await mkdir(join(changeDir, 'reviews'), { recursive: true })
    await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
    await writeFile(join(changeDir, 'design.md'), '# Design\n', 'utf8')
    await writeFile(
      join(changeDir, 'tasks.md'),
      '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Lane A task\n\n## 2. Surface\n\n- [x] 2.1 Lane B task\n',
      'utf8',
    )
    await writeFile(join(changeDir, 'specs', 'auth', 'spec.md'), '# Spec\n', 'utf8')
    const laneA = taskIdOf('Lane A task')
    const laneB = taskIdOf('Lane B task')
    const approval = (id: string, minute: string): string =>
      `${JSON.stringify({
        rule: 'task-review',
        change: 'auth',
        scope: 'task',
        taskId: id,
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: `2026-11-19T09:${minute}:00.000Z`,
      })}\n`
    // Only lane A's approval exists at the crash; lane B arrives later.
    await writeFile(join(changeDir, 'reviews', `${laneA}.json`), approval(laneA, '01'), 'utf8')
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
    }
    git('init')
    git('config', 'user.name', 'recovery')
    git('config', 'user.email', 'recovery@example.test')
    git('add', '-A')
    git('commit', '-m', 'init')
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const run = createRun({
      definition: 'task-review',
      trigger: 'fs.change',
      session: CRASHED_SESSION,
      workspace,
      context: {
        name: 'auth',
        taskId: sectionRecordId('1'),
        section: '1',
        sectionTitle: '1. Engine',
        taskIds: [laneA],
      },
      steps: ['review', 'complete-review'],
      now: 1_000,
    })
    await writeRun(workspace, run, auth)
    const activations: string[] = []
    const host = fakeHost(workspace, {
      subagents: {
        getProvider: () => ({ capabilities: { agentOptions: false } }),
        startActivation: async () => {
          activations.push('started')
          throw new Error('reclaim must not start a reviewer')
        },
      },
    })
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    // The review step settles from lane A's approval; lane B's missing approval
    // keeps the completion step open, so the recovered run is running.
    await waitFor(async () => {
      const current = await readAuthenticatedRun(workspace, run.id, auth)
      return (
        current?.status === 'running' &&
        current.steps.find((step) => step.id === 'review')?.state === 'done'
      )
    })
    await writeFile(join(changeDir, 'reviews', `${laneB}.json`), approval(laneB, '02'), 'utf8')
    const closing = {
      ...host.agent,
      id: 'session-2',
      session: { id: 'session-2', header: { origin: 'root' } },
    }
    await host.emit('agent/turn-stopping', { agent: closing, turn: 1 })
    const settled = await readAuthenticatedRun(workspace, run.id, auth)
    expect(settled?.status).toBe('completed')
    expect(settled?.steps.map((step) => step.state)).toEqual(['done', 'done'])
    expect(settled?.session).toBe(CRASHED_SESSION)
    expect(activations).toEqual([])
  })

  it('reclaims an interrupted run whose review was done before the crash', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await tempWorkspace()
    const changeDir = join(workspace, 'openspec', 'changes', 'auth')
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
    await mkdir(join(changeDir, 'specs', 'auth'), { recursive: true })
    await mkdir(join(changeDir, 'reviews'), { recursive: true })
    await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
    await writeFile(join(changeDir, 'design.md'), '# Design\n', 'utf8')
    await writeFile(
      join(changeDir, 'tasks.md'),
      '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 Lane A task\n\n## 2. Surface\n\n- [x] 2.1 Lane B task\n',
      'utf8',
    )
    await writeFile(join(changeDir, 'specs', 'auth', 'spec.md'), '# Spec\n', 'utf8')
    const laneA = taskIdOf('Lane A task')
    const laneB = taskIdOf('Lane B task')
    const approval = (id: string, minute: string): string =>
      `${JSON.stringify({
        rule: 'task-review',
        change: 'auth',
        scope: 'task',
        taskId: id,
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: `2026-11-19T09:${minute}:00.000Z`,
      })}\n`
    await writeFile(join(changeDir, 'reviews', `${laneA}.json`), approval(laneA, '01'), 'utf8')
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
    }
    git('init')
    git('config', 'user.name', 'recovery')
    git('config', 'user.email', 'recovery@example.test')
    git('add', '-A')
    git('commit', '-m', 'init')
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const run = createRun({
      definition: 'task-review',
      trigger: 'fs.change',
      session: CRASHED_SESSION,
      workspace,
      context: {
        name: 'auth',
        taskId: sectionRecordId('1'),
        section: '1',
        sectionTitle: '1. Engine',
        taskIds: [laneA],
      },
      steps: ['review', 'complete-review'],
      now: 1_000,
    })
    // The review finished before the crash; only completion stayed pending.
    await writeRun(workspace, settleStep(run, 'review', 'done', { at: 1_100 }), auth)
    const host = fakeHost(workspace, {
      subagents: {
        getProvider: () => ({ capabilities: { agentOptions: false } }),
        startActivation: async () => {
          throw new Error('reclaim must not start a reviewer')
        },
      },
    })
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    await waitFor(async () => {
      const status = (await readAuthenticatedRun(workspace, run.id, auth))?.status
      return status === 'interrupted'
    })
    await writeFile(join(changeDir, 'reviews', `${laneB}.json`), approval(laneB, '02'), 'utf8')
    // The original session continues; an interrupted run is skipped by normal
    // advancement, so only the evidence-based reclaim can settle it. A reclaim
    // that loses a transient write fails open, and the next close retries it.
    let settled = await readAuthenticatedRun(workspace, run.id, auth)
    for (let attempt = 0; attempt < 3 && settled?.status !== 'completed'; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 25))
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      settled = await readAuthenticatedRun(workspace, run.id, auth)
    }
    expect(settled?.status).toBe('completed')
    expect(settled?.steps.map((step) => step.state)).toEqual(['done', 'done'])
    expect(settled?.session).toBe(CRASHED_SESSION)
  })
})

describe('startup recovery retry', { timeout: 300_000 }, () => {
  it('touches only the runs whose write failed', async () => {
    const workspace = await tempWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const make = (session: string): WorkflowRun =>
      createRun({
        definition: 'task-review',
        trigger: 'fs.change',
        session,
        workspace,
        context: {
          name: 'auth',
          taskId: TASK_ID,
          section: '1',
          sectionTitle: '1. Engine',
          taskIds: [TASK_ID],
        },
        steps: ['review', 'complete-review'],
        now: 1_000,
      })
    const failedRun = make('session-a')
    const resumedRun = make('session-b')
    await writeRun(workspace, failedRun, auth)
    await writeRun(workspace, resumedRun, auth)
    // The retry pass names only the failed id: the run that resumed since must
    // never be re-interrupted by a workspace-wide scan.
    const result = await recoverRuns(workspace, auth, 2_000, undefined, new Set([failedRun.id]))
    expect(result.recovered).toContain(failedRun.id)
    expect(result.skipped).toContain(resumedRun.id)
    expect((await readAuthenticatedRun(workspace, failedRun.id, auth))?.status).toBe('interrupted')
    expect((await readAuthenticatedRun(workspace, resumedRun.id, auth))?.status).toBe('running')
  })
})
