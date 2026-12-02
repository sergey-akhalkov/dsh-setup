import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Definition, Step } from '../src/host/definitions.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import { apply } from '../src/host/index.ts'
import { involvementPath, readInvolvement } from '../src/host/involvement.ts'
import { type ReviewRecord, reviewUnitKey } from '../src/host/review.ts'
import {
  publishedReviewRunId,
  resumeCandidateFor,
  reviewKeyOfContext,
} from '../src/host/review-restart.ts'
import * as reviewSnapshot from '../src/host/review-snapshot.ts'
import { reviewSnapshotName } from '../src/host/review-snapshot.ts'
import {
  boundContext,
  createRun,
  listAuthenticatedRuns,
  MAX_CONTEXT_BYTES,
  readAuthenticatedRun,
  setRunStatus,
  type WorkflowRun,
  writeRun,
} from '../src/host/runs.ts'
import { sectionRecordId, taskIdOf, taskSections } from '../src/host/tasks.ts'

/**
 * The resume contracts frozen before the two lanes: the captured review key is
 * a top-level run field, so a full section context keeps the existing 4096-byte
 * bound and the key never competes with it for space.
 */

const TASK_ID = 'aaaaaaaaaaaaaaaa'
const SESSION = 'session-1'
const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

function step(phase = 'spec'): Step {
  return {
    id: 'review',
    executor: 'review',
    review: { scope: 'whole', phase },
  } as unknown as Step
}

function definition(version = 1, phase = 'spec'): Definition {
  return {
    id: 'spec-review',
    name: 'Spec review',
    version,
    settings: { gate: 'review' },
    steps: [step(phase), { id: 'done', executor: 'gate' }],
  } as unknown as Definition
}

function interrupted(
  context: Readonly<Record<string, unknown>>,
  options: {
    session?: string
    definitionId?: string
    version?: number
    reviewKey?: string
    createdAt?: number
  } = {},
): WorkflowRun {
  const run = createRun({
    definition: {
      id: options.definitionId ?? 'spec-review',
      name: 'Spec review',
      version: options.version ?? 1,
    },
    trigger: 'turn.stopping',
    session: options.session ?? SESSION,
    workspace: '/workspace',
    context,
    steps: ['review', 'done'],
    now: options.createdAt ?? 1_000,
    ...(options.reviewKey === undefined ? {} : { reviewKey: options.reviewKey }),
  })
  return setRunStatus(run, 'interrupted', 2_000, 'restart')
}

function candidateOf(
  runs: readonly WorkflowRun[],
  overrides: Partial<{
    definition: Definition
    definitionVersion: number
    session: string
    reviewKey: string
    publishedRunId: string
  }> = {},
): WorkflowRun | undefined {
  const definitionValue = overrides.definition ?? definition()
  return resumeCandidateFor({
    runs,
    definition: definitionValue,
    definitionVersion: overrides.definitionVersion ?? 1,
    session: overrides.session ?? SESSION,
    step: step(),
    reviewKey: overrides.reviewKey ?? 'review:auth:whole:spec',
    ...(overrides.publishedRunId === undefined ? {} : { publishedRunId: overrides.publishedRunId }),
  })
}

describe('resume contract', () => {
  it('keeps a full section context and the captured key within the context bound', () => {
    const change = 'auth'
    const covered = Array.from({ length: 16 }, (_, index) => taskIdOf(`Task ${String(index)}`))
    const recordId = sectionRecordId('1. Resume')
    const context = {
      name: change,
      taskId: recordId,
      section: '1. Resume',
      sectionTitle: 'Resume',
      taskIds: covered,
    }
    const key = reviewUnitKey({ change, scope: 'task', section: { key: '1. Resume' } })
    expect(boundContext(context)).toEqual(context)
    expect(
      Buffer.byteLength(JSON.stringify({ ...context, taskKeys: [key] }), 'utf8'),
    ).toBeLessThanOrEqual(MAX_CONTEXT_BYTES)
    // The key is a signed top-level run field, not part of the bounded context.
    expect(key).toBe('review:auth:section:1. Resume')
  })

  it('computes the stable key from a run context for every review unit shape', () => {
    const whole = step()
    const task = {
      id: 'review',
      executor: 'review',
      review: { scope: 'task' },
    } as unknown as Step
    expect(reviewKeyOfContext(whole, { name: 'auth' })).toBe('review:auth:whole:spec')
    expect(reviewKeyOfContext(task, { name: 'auth', taskId: TASK_ID })).toBe(
      `review:auth:task:${TASK_ID}`,
    )
    expect(
      reviewKeyOfContext(task, {
        name: 'auth',
        taskId: sectionRecordId('3'),
        section: '3',
        taskIds: [TASK_ID],
      }),
    ).toBe('review:auth:section:3')
    expect(reviewKeyOfContext(whole, {})).toBeUndefined()
  })
})

describe('resume matcher', () => {
  const KEY = 'review:auth:whole:spec'

  it('returns the newest interrupted run of the same session, definition, and key', () => {
    const older = interrupted({ name: 'auth' }, { reviewKey: KEY, createdAt: 1_000 })
    const newer = interrupted({ name: 'auth' }, { reviewKey: KEY, createdAt: 2_000 })
    expect(candidateOf([older, newer])?.id).toBe(newer.id)
  })

  it('rejects another session, another definition, and a published publisher', () => {
    const otherSession = interrupted({ name: 'auth' }, { reviewKey: KEY, session: 'session-2' })
    const otherDefinition = interrupted(
      { name: 'auth' },
      { reviewKey: KEY, definitionId: 'other-review' },
    )
    const published = interrupted({ name: 'auth' }, { reviewKey: KEY })
    expect(candidateOf([otherSession])).toBeUndefined()
    expect(candidateOf([otherDefinition])).toBeUndefined()
    expect(candidateOf([published], { publishedRunId: published.id })).toBeUndefined()
  })

  it('rejects a candidate whose pending step is earlier than the review step', () => {
    const run = interrupted({ name: 'auth' }, { reviewKey: KEY })
    const earlier = setRunStatus({ ...run, branchPath: ['done'] }, 'interrupted', 2_000, 'restart')
    expect(candidateOf([earlier])).toBeUndefined()
  })

  it('rejects a review step that still carries its own verdict evidence', () => {
    const run = interrupted({ name: 'auth' }, { reviewKey: KEY })
    const carried = setRunStatus(
      {
        ...run,
        steps: run.steps.map((entry) =>
          entry.id === 'review'
            ? {
                ...entry,
                state: 'blocked',
                evidence: { kind: 'record', path: 'record.json', digest: 'a'.repeat(64) },
              }
            : entry,
        ),
      },
      'interrupted',
      2_000,
      'restart',
    )
    expect(candidateOf([carried])).toBeUndefined()
  })

  it('uses the captured key, not a recomputation, across definition versions', () => {
    const captured = interrupted({ name: 'auth' }, { reviewKey: 'review:auth:whole:integration' })
    expect(candidateOf([captured])).toBeUndefined()
    // A new version that changed the whole-review phase does not match the old
    // unit even though the ids and step id are unchanged.
    const sameIds = interrupted({ name: 'auth' }, { reviewKey: undefined, version: 1 })
    expect(
      candidateOf([sameIds], { definition: definition(2, 'integration'), definitionVersion: 2 }),
    ).toBeUndefined()
  })

  it('recomputes a missing captured key only at the recorded definition version', () => {
    const legacy = interrupted({ name: 'auth' })
    expect(candidateOf([legacy])?.id).toBe(legacy.id)
    expect(
      candidateOf([legacy], { definition: definition(2), definitionVersion: 2 }),
    ).toBeUndefined()
  })

  it('rejects a candidate whose recorded rule or store differs from the selected step', () => {
    const run = interrupted({ name: 'auth' }, { reviewKey: KEY })
    const recorded = { ...run, reviewRule: 'spec-review', reviewStore: 'spec-review' }
    expect(candidateOf([recorded])?.id).toBe(run.id)
    // A run created under another rule/store must not be resumed for this unit.
    expect(candidateOf([{ ...recorded, reviewRule: 'other-review' }])).toBeUndefined()
    expect(candidateOf([{ ...recorded, reviewStore: 'other-store' }])).toBeUndefined()
    // The earlier build wrote the same identity inside the signed context.
    const { reviewRule: _rule, ...withoutRule } = recorded
    expect(
      candidateOf([{ ...withoutRule, context: { ...run.context, reviewRule: 'other' } }]),
    ).toBeUndefined()
    // An unrecorded identity is unverifiable and stays with the captured key.
    expect(candidateOf([run])?.id).toBe(run.id)
    // The recorded identity is compared across a definition version too.
    expect(
      candidateOf([{ ...recorded, reviewStore: 'other-store' }], {
        definition: definition(2),
        definitionVersion: 2,
      }),
    ).toBeUndefined()
    expect(candidateOf([recorded], { definition: definition(2), definitionVersion: 2 })?.id).toBe(
      run.id,
    )
  })

  it('matches a section unit by its stable section key', () => {
    const sectionStep = {
      id: 'review',
      executor: 'review',
      review: { scope: 'task' },
    } as unknown as Step
    const run = interrupted({
      name: 'auth',
      taskId: sectionRecordId('3'),
      section: '3',
      sectionTitle: '3. Contract',
      taskIds: [TASK_ID],
    })
    expect(
      resumeCandidateFor({
        runs: [run],
        definition: {
          ...definition(),
          steps: [sectionStep, { id: 'done', executor: 'gate' }],
        } as Definition,
        definitionVersion: 1,
        session: SESSION,
        step: sectionStep,
        reviewKey: 'review:auth:section:3',
      })?.id,
    ).toBe(run.id)
  })

  it('reads the authoritative publisher from the unit record and tolerates a missing one', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'workflows-resume-'))
    roots.push(workspace)
    const target = join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth')
    await mkdir(target, { recursive: true })
    const definitionValue = definition()
    const stepValue = definitionValue.steps[0] as Step
    expect(
      await publishedReviewRunId(workspace, definitionValue, stepValue, 'auth'),
    ).toBeUndefined()
    await writeFile(
      join(target, 'spec.json'),
      JSON.stringify({
        definition: 'spec-review',
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-11-28T00:00:00.000Z',
        runId: 'run-publisher',
      }),
      'utf8',
    )
    expect(await publishedReviewRunId(workspace, definitionValue, stepValue, 'auth')).toBe(
      'run-publisher',
    )
    // A malformed or wrong-unit object is not publication proof.
    await writeFile(
      join(target, 'spec.json'),
      JSON.stringify({ runId: 'run-publisher', verdict: 'PASS' }),
      'utf8',
    )
    expect(
      await publishedReviewRunId(workspace, definitionValue, stepValue, 'auth'),
    ).toBeUndefined()
    await writeFile(
      join(target, 'spec.json'),
      JSON.stringify({
        definition: 'spec-review',
        rule: 'another-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-11-28T00:00:00.000Z',
        runId: 'run-publisher',
      }),
      'utf8',
    )
    // A validated record of a previous rule still names a run that must not
    // resume, even though the current rule may start its own fresh round.
    expect(await publishedReviewRunId(workspace, definitionValue, stepValue, 'auth')).toBe(
      'run-publisher',
    )
    await writeFile(join(target, 'spec.json'), '{not json', 'utf8')
    expect(
      await publishedReviewRunId(workspace, definitionValue, stepValue, 'auth'),
    ).toBeUndefined()
  })

  it('reads a publication at the store the attempt recorded', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'workflows-resume-origin-'))
    roots.push(workspace)
    const target = join(workspace, '.dsh', 'workflows', 'records', 'previous-store', 'auth')
    await mkdir(target, { recursive: true })
    const definitionValue = definition()
    const stepValue = definitionValue.steps[0] as Step
    await writeFile(
      join(target, 'spec.json'),
      JSON.stringify({
        definition: 'spec-review',
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest: 'a'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-11-28T00:00:00.000Z',
        runId: 'run-original-store',
      }),
      'utf8',
    )
    // The selected step's store has no record, but the store the run recorded
    // does: the resume reconciles it instead of treating the round as unstarted.
    expect(
      await publishedReviewRunId(workspace, definitionValue, stepValue, 'auth'),
    ).toBeUndefined()
    expect(
      await publishedReviewRunId(
        workspace,
        definitionValue,
        stepValue,
        'auth',
        undefined,
        'previous-store',
      ),
    ).toBe('run-original-store')
  })
})

const KEY = 'a'.repeat(64)
const ONLY_TASK = taskIdOf('Only task')

async function gitWorkspace(): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), 'workflows-resume-host-'))
  roots.push(workspace)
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
  git('config', 'user.name', 'resume-test')
  git('config', 'user.email', 'resume@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  await mkdir(join(workspace, '.dsh', 'workflows', 'involvement'), { recursive: true })
  await writeFile(
    join(workspace, '.dsh', 'workflows', 'involvement', 'session-1.json'),
    JSON.stringify({ changes: ['auth'] }),
    'utf8',
  )
  return workspace
}

interface ResumeHost {
  readonly ctx: Record<string, unknown>
  readonly agent: Record<string, unknown>
  readonly activations: Array<{ prompt: string; digest: string }>
  readonly releases: Array<() => void>
  readonly toolDefinitions: Array<Record<string, unknown>>
}

function resumeHost(
  workspace: string,
  options: {
    delayed?: boolean
    threadId?: string
    threadReuse?: 'created' | 'resumed'
    liveCwd?: string
    verdict?: 'PASS' | 'FINDINGS'
    onActivation?: (cwd: string | undefined) => Promise<void> | void
  } = {},
): ResumeHost {
  const activations: Array<{ prompt: string; digest: string }> = []
  const releases: Array<() => void> = []
  const toolDefinitions: Array<Record<string, unknown>> = []
  const agent = {
    id: 'session-1',
    session: {
      id: 'session-1',
      header: { origin: 'root' as const },
      snapshotEvents: () => [],
    },
    ctx: { on: () => () => {} },
    steer: () => {},
    inject: () => {},
    inbox: { remove: () => true },
  }
  const payloadFor = (digest: string) => ({
    output: [
      {
        type: 'text',
        text: `\`\`\`json\n${JSON.stringify({
          digest,
          verdict: options.verdict ?? 'PASS',
          findings:
            options.verdict === 'FINDINGS'
              ? [
                  {
                    severity: 'P0',
                    class: 'state-persistence',
                    title: 'a finding',
                    evidence: 'the resumed round found it',
                    fix: 'repair it',
                  },
                ]
              : [],
        })}\n\`\`\``,
      },
    ],
    stopReason: 'completed',
    ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
    ...(options.threadReuse === undefined ? {} : { threadReuse: options.threadReuse }),
  })
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') return { get: () => agent, list: () => [agent] }
      if (name === 'workingDirectory') return { get: () => options.liveCwd ?? workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => {},
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => {} } }
      if (name === 'subagents') {
        return {
          getProvider: (provider: string) => (provider === 'codex-subagent' ? {} : undefined),
          startActivation: async (spec: { prompt: Array<{ text: string }>; cwd?: string }) => {
            const prompt = spec.prompt.map((block) => block.text).join('\n')
            const digest = /- Digest: ([a-f0-9]{64})/u.exec(prompt)?.[1] ?? ''
            activations.push({ prompt, digest })
            await options.onActivation?.(spec.cwd)
            const payload = payloadFor(digest)
            const result = options.delayed
              ? new Promise((resolve) => releases.push(() => resolve(payload)))
              : Promise.resolve(payload)
            return {
              childId: `child-${String(activations.length)}`,
              result,
              dispose: async () => undefined,
            }
          },
        }
      }
      if (name === 'systemPrompt') return { context: () => () => {} }
      if (name === 'tools') {
        return {
          get: () => undefined,
          register: (definition: unknown) => {
            toolDefinitions.push(definition as Record<string, unknown>)
            return () => {}
          },
        }
      }
      return undefined
    },
    provide: () => {},
    on: () => () => {},
    effect(callback: () => () => void): () => void {
      callback()
      return () => {}
    },
  }
  return { ctx, agent, activations, releases, toolDefinitions }
}

async function startWorkflows(host: ResumeHost, args: Record<string, unknown>): Promise<void> {
  const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
    | {
        execute: (
          input: Record<string, unknown>,
          context: { agent: unknown; signal?: AbortSignal },
        ) => Promise<unknown>
      }
    | undefined
  if (tool === undefined) throw new Error('the workflows tool was not registered')
  // The live pipeline always supplies a cancellation signal; ordinary starts
  // here exercise the bound-turn path, not the unbound deferral.
  await tool.execute(args, { agent: host.agent, signal: new AbortController().signal })
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('the host did not settle in time')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function interruptedReview(workspace: string, now = 1_000): WorkflowRun {
  return setRunStatus(
    createRun({
      definition: { id: 'task-review', name: 'Task review', version: 1 },
      trigger: 'fs.change',
      session: 'session-1',
      workspace,
      context: {
        name: 'auth',
        taskId: sectionRecordId('1'),
        section: '1',
        sectionTitle: '1. Engine',
        taskIds: [ONLY_TASK],
      },
      steps: ['review', 'complete-review'],
      now,
      reviewKey: 'review:auth:section:1',
    }),
    'interrupted',
    now + 1_000,
    'the host restarted',
  )
}

async function recordPathOf(workspace: string): Promise<string> {
  return join(
    workspace,
    '.dsh',
    'workflows',
    'records',
    'task-review',
    'auth',
    'tasks',
    `${sectionRecordId('1')}.json`,
  )
}

describe('resume start paths', () => {
  it('resumes an interrupted same-key run from the tool start instead of a second run', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace)
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = interruptedReview(workspace)
      await writeRun(workspace, run, auth)
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      const recordPath = await recordPathOf(workspace)
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        return text !== undefined
      })
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as { runId?: string }
      expect(record.runId).toBe(run.id)
      expect(host.activations).toHaveLength(1)
      const runs = await listAuthenticatedRuns(workspace, auth)
      expect(runs).toHaveLength(1)
      expect(runs[0]?.id).toBe(run.id)
      expect(runs[0]?.status).not.toBe('cancelled')
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('writes no record at resume time; only the reviewer publishes', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace, { delayed: true })
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = interruptedReview(workspace)
      await writeRun(workspace, run, auth)
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      await waitFor(() => host.activations.length === 1)
      const recordPath = await recordPathOf(workspace)
      expect(await readFile(recordPath, 'utf8').catch(() => undefined)).toBeUndefined()
      const current = await readAuthenticatedRun(workspace, run.id, auth)
      expect(current?.id).toBe(run.id)
      host.releases[0]?.()
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        return text !== undefined
      })
      expect(host.activations).toHaveLength(1)
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('starts a reviewer when a matching section PASS misses a portable approval', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace, { delayed: true })
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const base = interruptedReview(workspace)
      const run: WorkflowRun = {
        ...base,
        context: { ...base.context, explicitReview: true },
      }
      await writeRun(workspace, run, auth)
      const recordPath = await recordPathOf(workspace)
      await mkdir(dirname(recordPath), { recursive: true })
      await writeFile(
        recordPath,
        `${JSON.stringify({
          definition: 'task-review',
          rule: 'task-review',
          change: 'auth',
          phase: 'task',
          scope: 'task',
          taskId: sectionRecordId('1'),
          taskIds: [ONLY_TASK],
          digest: 'a'.repeat(64),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-11-28T00:00:00.000Z',
          runId: 'run-older',
        })}\n`,
        'utf8',
      )
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      await waitFor(() => host.activations.length === 1)
      // The shortcut was rejected (no portable approval), so the verdict-less
      // run resumed with its request unconsumed and a real reviewer running.
      const current = await readAuthenticatedRun(workspace, run.id, auth)
      expect(['running', 'blocked']).toContain(current?.status)
      expect(['open', 'blocked']).toContain(
        current?.steps.find((step) => step.id === 'review')?.state,
      )
      expect(current?.context.explicitReview).toBe(true)
      expect(current?.context.explicitReviewConsumed).toBeUndefined()
      host.releases[0]?.()
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        return text !== undefined && !text.includes('run-older')
      })
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('starts a fresh reviewer after a resumed FINDINGS settlement', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace, { verdict: 'FINDINGS' })
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const base = interruptedReview(workspace)
      const run: WorkflowRun = {
        ...base,
        context: { ...base.context, explicitReview: true },
      }
      await writeRun(workspace, run, auth)
      const recordPath = await recordPathOf(workspace)
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        if (text === undefined) return false
        return (JSON.parse(text) as { verdict?: string }).verdict === 'FINDINGS'
      })
      // The resumed executor has exited; its marker must not make the settled
      // run count as live coverage for the explicit retry. A fresh run (not the
      // old blocked handle) is the proof the retry was not suppressed.
      await new Promise((resolve) => setTimeout(resolve, 5_000))
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      await waitFor(async () => {
        const runs = await listAuthenticatedRuns(workspace, auth)
        return runs.some(
          (entry) =>
            entry.id !== run.id &&
            entry.definition.id === 'task-review' &&
            entry.context.name === 'auth',
        )
      })
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('bounds the complete explicit section context before creating the run', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace)
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const planFor = (count: number): string =>
        `## 1. Engine\n\n${Array.from(
          { length: count },
          (_, index) => `- [x] 1.${String(index + 1)} Task ${String(index + 1)}`,
        ).join('\n')}\n`
      const identityFor = (plan: string): Record<string, unknown> => {
        const section = taskSections(plan)[0]
        if (section === undefined) throw new Error('the fixture section is missing')
        return {
          name: 'auth',
          taskId: sectionRecordId(section.key),
          section: section.key,
          sectionTitle: section.title,
          taskIds: section.covered.map((task) => task.id),
        }
      }
      // The identity and the explicit flag fit, but the consumed flag a
      // publication appends pushes the signed context over the bound: only a
      // check on the complete final shape can reject it before admission.
      let count = 1
      let identity = identityFor(planFor(count))
      while (count < 500) {
        const plain = Buffer.byteLength(JSON.stringify(identity), 'utf8')
        const explicit = Buffer.byteLength(
          JSON.stringify({ ...identity, explicitReview: true }),
          'utf8',
        )
        const consumed = Buffer.byteLength(
          JSON.stringify({ ...identity, explicitReview: true, explicitReviewConsumed: true }),
          'utf8',
        )
        if (
          plain <= MAX_CONTEXT_BYTES &&
          explicit <= MAX_CONTEXT_BYTES &&
          consumed > MAX_CONTEXT_BYTES
        )
          break
        count += 1
        identity = identityFor(planFor(count))
      }
      expect(count).toBeLessThan(500)
      const plan = planFor(count)
      await writeFile(join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'), plan, 'utf8')
      // Drop the fixture's seeded involvement: the rejected request must not add
      // a new record before its admission bound is checked.
      await rm(involvementPath(workspace, 'session-1'), { force: true })
      let failure: unknown
      try {
        await startWorkflows(host, {
          action: 'start',
          definitionId: 'task-review',
          change: 'auth',
          section: '1',
        })
      } catch (error) {
        failure = error
      }
      expect(String(failure)).toContain('over the 4096-byte context limit')
      // The rejected start persists no run and activates no reviewer.
      expect(
        (await listAuthenticatedRuns(workspace, auth)).filter(
          (entry) => entry.definition.id === 'task-review',
        ),
      ).toHaveLength(0)
      expect(host.activations).toHaveLength(0)
      // The pre-admission bound rejects before the request records session
      // involvement; the later refresh would have persisted it first.
      expect(await readInvolvement(workspace, 'session-1')).toEqual([])
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('resumes the newest interrupted run without cancelling the other', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace)
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const older = interruptedReview(workspace, 1_000)
      const newer = interruptedReview(workspace, 2_000)
      await writeRun(workspace, older, auth)
      await writeRun(workspace, newer, auth)
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      const recordPath = await recordPathOf(workspace)
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        return text !== undefined
      })
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as { runId?: string }
      expect(record.runId).toBe(newer.id)
      const runs = await listAuthenticatedRuns(workspace, auth)
      expect(runs.find((entry) => entry.id === older.id)?.status).toBe('interrupted')
      expect(host.activations).toHaveLength(1)
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('keeps the nested live thread over a stale checkout when snapshot preparation fails', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const nested = join(workspace, 'nested')
    await mkdir(nested, { recursive: true })
    const unitKey = 'review:auth:section:1'
    const durable = join(workspace, '.dsh', 'workflows', 'review-threads.json')
    await mkdir(join(workspace, '.dsh', 'workflows'), { recursive: true })
    await writeFile(
      durable,
      JSON.stringify({
        version: 1,
        threads: [{ key: unitKey, threadId: 'thread-leftover', sequence: 2 }],
      }),
      'utf8',
    )
    // A stale checkout from an earlier attempt: its lease is at sequence 2 and
    // holds a different thread. It must survive preparation failure and then
    // fail cleanup because the live settlement advances the sequence first.
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const run = interruptedReview(workspace)
    await writeRun(workspace, run, auth)
    const stale = join(workspace, '.dsh', 'workflows', 'snapshots', reviewSnapshotName(unitKey))
    await mkdir(join(stale, '.dsh', 'delegation'), { recursive: true })
    await writeFile(
      join(stale, '.dsh', 'delegation', 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key: unitKey, threadId: 'thread-stale', cwd: stale, sandbox: 'read-only' }],
      }),
      'utf8',
    )
    await writeFile(
      `${stale}.lease`,
      JSON.stringify({
        key: unitKey,
        owner: run.id,
        sequence: 2,
        expiresAt: Date.now() + 3_600_000,
        worktree: stale,
      }),
      'utf8',
    )
    // Fail preparation before it can discard the stale checkout: .dsh is no
    // longer ignored and its exclude file cannot be written. The nested live
    // cwd stays a git-ignored output path so its provider map is not reviewed
    // input.
    await writeFile(join(workspace, '.gitignore'), 'nested/\n', 'utf8')
    await rm(join(workspace, '.git', 'info', 'exclude'), { force: true })
    await mkdir(join(workspace, '.git', 'info', 'exclude'), { recursive: true })
    let seenCwd: string | undefined
    const host = resumeHost(workspace, {
      liveCwd: nested,
      onActivation: async (cwd) => {
        seenCwd = cwd
        if (cwd === undefined) return
        await mkdir(join(cwd, '.dsh', 'delegation'), { recursive: true })
        await writeFile(
          join(cwd, '.dsh', 'delegation', 'codex-review-threads.json'),
          JSON.stringify({
            version: 1,
            threads: [{ key: unitKey, threadId: 'thread-live', cwd, sandbox: 'read-only' }],
          }),
          'utf8',
        )
      },
    })
    try {
      const mergeSpy = vi.spyOn(reviewSnapshot, 'mergeReviewThread')
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      const recordPath = await recordPathOf(workspace)
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        return text !== undefined
      })
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as ReviewRecord
      expect(record).toMatchObject({
        verdict: 'PASS',
        threadId: 'thread-live',
        threadReuse: 'inferred',
      })
      // The scheduler's own owner-checked cleanup removes the stale checkout
      // after the settlement; its lease sequence (2) must be below the durable
      // sequence (3), so the live thread survives.
      await waitFor(async () => (await stat(stale).catch(() => undefined)) === undefined)
      expect(mergeSpy).toHaveBeenCalledWith(workspace, unitKey, nested, 2, expect.any(String))
      mergeSpy.mockRestore()
      const map = JSON.parse(await readFile(durable, 'utf8')) as {
        threads: Array<{ key: string; threadId: string; sequence?: number }>
      }
      const entry = map.threads.find((candidate) => candidate.key === unitKey)
      expect(entry?.threadId).toBe('thread-live')
      expect(entry?.sequence).toBe(3)
      expect(seenCwd).toBe(nested)
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('creates a fresh run when the only candidate moved before the close', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace)
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const moved = setRunStatus(interruptedReview(workspace), 'cancelled', 2_500, 'user cancelled')
      await writeRun(workspace, moved, auth)
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      const recordPath = await recordPathOf(workspace)
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        return text !== undefined
      })
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as { runId?: string }
      expect(record.runId).not.toBe(moved.id)
      expect(host.activations).toHaveLength(1)
      const runs = await listAuthenticatedRuns(workspace, auth)
      expect(runs.map((entry) => entry.id)).toContain(moved.id)
      expect(runs.find((entry) => entry.id === record.runId)?.definition.id).toBe('task-review')
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)

  it('starts a fresh run when the interrupted candidate recorded another store', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = resumeHost(workspace)
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const foreignStore: WorkflowRun = {
        ...interruptedReview(workspace),
        reviewRule: 'other-review',
        reviewStore: 'other-review',
      }
      await writeRun(workspace, foreignStore, auth)
      await startWorkflows(host, {
        action: 'start',
        definitionId: 'task-review',
        change: 'auth',
        section: '1',
      })
      const recordPath = await recordPathOf(workspace)
      await waitFor(async () => {
        const text = await readFile(recordPath, 'utf8').catch(() => undefined)
        return text !== undefined
      })
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as { runId?: string }
      // The candidate belongs to another store: it is not resumed, and the
      // published verdict names the fresh run.
      expect(record.runId).not.toBe(foreignStore.id)
      const runs = await listAuthenticatedRuns(workspace, auth)
      expect(runs.find((entry) => entry.id === foreignStore.id)?.status).toBe('interrupted')
      expect(host.activations).toHaveLength(1)
    } finally {
      delete process.env.DSH_WORKFLOWS_HOST_KEY
    }
  }, 120_000)
})
