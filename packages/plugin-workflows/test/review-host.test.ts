import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type FetchRoute, LIVE_REVIEWS_ROUTE } from '../src/host/api.ts'
import { validateDefinition } from '../src/host/definitions.ts'
import { currentSpecDigest, reviewDigest } from '../src/host/evidence.ts'
import { SOFT_SETTLEMENT } from '../src/host/gates.ts'
import { defaultGit } from '../src/host/git.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import { apply } from '../src/host/index.ts'
import { issueAdoptionReceipt, readReceipt } from '../src/host/receipts.ts'
import { definitionsRegistry } from '../src/host/registry.ts'
import { currentReviewUnitDigests } from '../src/host/review.ts'
import { ReviewScheduler } from '../src/host/review-scheduler.ts'
import { reviewInputTree, scopedReviewTree } from '../src/host/review-snapshot.ts'
import {
  createRun,
  listAuthenticatedRuns,
  readAuthenticatedRun,
  setRunStatus,
  settleStep,
  writeRun,
} from '../src/host/runs.ts'
import { reviewOwnedPaths, sectionRecordId, sectionSelector, taskIdOf } from '../src/host/tasks.ts'

/**
 * Host-level regression for the native review executor: a frozen task snapshot
 * whose copied tasks.md no longer carries the selected task checked starts no
 * reviewer and releases the snapshot and its lease.
 */

type Listener = (...args: unknown[]) => unknown

const KEY = 'a'.repeat(64)
const SNAPSHOTS = join('.dsh', 'workflows', 'snapshots')
const TASK_ID = taskIdOf('Task')

const TEMP_DIRECTORIES: string[] = []
/** Plugin effects registered through the inline fake contexts, disposed per test. */
const EFFECT_CLEANUPS: Array<() => void> = []
/** Per-test custom definitions; a runner timeout must not leave them installed. */
const DEFINITION_CLEANUPS: Array<() => void> = []

function registerTestDefinition(
  contribution: Parameters<typeof definitionsRegistry.register>[0],
): () => void {
  const unregister = definitionsRegistry.register(contribution)
  DEFINITION_CLEANUPS.push(unregister)
  return unregister
}

/** Run an effect's callback and keep its cleanup for the afterEach pass. */
function collectEffect(callback: () => () => void): () => void {
  const cleanup = callback()
  if (typeof cleanup === 'function') EFFECT_CLEANUPS.push(cleanup)
  return () => {}
}

/** A Windows temp directory can still hold a just-finished child's handle. */
function isWindowsBusy(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'EBUSY' || code === 'ENOTEMPTY' || code === 'EPERM'
}

afterEach(async () => {
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  for (const cleanup of DEFINITION_CLEANUPS.splice(0)) cleanup()
  for (let index = EFFECT_CLEANUPS.length - 1; index >= 0; index -= 1) {
    try {
      EFFECT_CLEANUPS[index]?.()
    } catch {
      // The case is over; a cleanup error must not fail it.
    }
  }
  EFFECT_CLEANUPS.length = 0
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      try {
        await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
      } catch (error) {
        // A just-finished child can hold a handle on Windows; a leaked temp
        // directory must not turn a passing case into a suite failure.
        if (!isWindowsBusy(error)) throw error
      }
    }),
  )
})

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-review-host-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

function reviewDefinition(): ReturnType<typeof validateDefinition> {
  return validateDefinition({
    v: 1,
    id: 'native-task-review',
    name: 'Native task review',
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
      gate: 'review',
      gateIdentity: 'native-task-review',
    },
    steps: [
      {
        id: 'review',
        title: 'Review the checked task',
        executor: 'review',
        review: { target: 'codex', instruction: 'review-task', scope: 'task' },
        evidence: {
          kind: 'record',
          rule: 'native-task-review',
          change: '{name}',
          scope: 'task',
          task: '{taskId}',
          verdicts: ['PASS', 'ERROR'],
          path: '.dsh/workflows/records/native-task-review/{name}/tasks/{taskId}.json',
        },
        next: 'end',
        blockTurnClose: true,
      },
    ],
  })
}

/** A whole-scope review definition that settles a stored FINDINGS/PASS round. */
// The review phase names the stable unit key, so a harness test picks a phase
// no shipped definition uses instead of sharing the built-in spec-review unit.
function settlementDefinition(phase = 'spec'): ReturnType<typeof validateDefinition> {
  return validateDefinition({
    v: 1,
    id: 'settle-spec-review',
    name: 'Settle spec review',
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
      gate: 'review',
      gateIdentity: 'settle-spec-review',
    },
    steps: [
      {
        id: 'review',
        title: 'Review the whole change spec',
        executor: 'review',
        review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase },
        evidence: {
          kind: 'record',
          rule: 'settle-spec-review',
          change: '{name}',
          phase,
          scope: 'whole',
          verdicts: ['PASS', 'ERROR'],
          digest: 'current',
          path: `.dsh/workflows/records/settle-spec-review/{name}/${phase}.json`,
        },
        next: 'end',
        blockTurnClose: true,
      },
    ],
  })
}

/** A git-backed change whose only task is present but unchecked in the snapshot. */
async function gitWorkspace(): Promise<string> {
  const workspace = await tempWorkspace()
  await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
  const changeDir = join(workspace, 'openspec', 'changes', 'auth')
  await mkdir(changeDir, { recursive: true })
  await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
  await writeFile(join(changeDir, 'tasks.md'), '- [ ] 1.1 Task\n', 'utf8')
  await mkdir(join(changeDir, 'specs', 'auth'), { recursive: true })
  await writeFile(join(changeDir, 'specs', 'auth', 'spec.md'), '# Spec\n', 'utf8')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'review-host')
  git('config', 'user.email', 'review-host@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  return workspace
}

interface DelayedReviewHost {
  readonly ctx: Record<string, unknown>
  readonly agent: Record<string, unknown>
  /** The digest echoed by each started reviewer's prompt. */
  readonly digests: string[]
  /** Release one pending reviewer activation. */
  readonly releases: Array<() => void>
  /** The steer texts the host sent to the session-1 agent. */
  readonly steers: string[]
  /** The model tool definitions the host registered (the `workflows` tool). */
  readonly toolDefinitions: Array<Record<string, unknown>>
  /** The Fetch routes the host registered (the live review feed included). */
  readonly routes: FetchRoute[]
  /** The directory watches the change watcher attached, so a test can fire one. */
  readonly watchTriggers: Array<{
    readonly target: string
    readonly changed: (error?: Error) => void
  }>
  /** Resolves when a released activation is disposed, i.e. teardown is confirmed. */
  readonly disposed: Promise<void>
  emit(name: string, ...args: unknown[]): Promise<unknown>
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 30_000): Promise<void> {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('the host did not settle in time')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** A fake host whose reviewer activations stay pending until each is released. */
function delayedReviewHost(
  workspace: string,
  verdict: 'PASS' | 'FINDINGS',
  findings: ReadonlyArray<Record<string, unknown>> = verdict === 'FINDINGS'
    ? [
        {
          severity: 'P0',
          class: 'state-persistence',
          title: 'late verdict',
          evidence: 'the review ran after the settlement',
          fix: 'fence the queued reviewer',
        },
      ]
    : [],
  options: {
    /**
     * Shipped definitions another test asserts on directly stay delayed; the
     * regression tests below settle them inline so their releases and digests
     * count only the unit under test.
     */
    readonly autoPassLabels?: readonly string[]
  } = {},
): DelayedReviewHost {
  const listeners = new Map<string, Listener[]>()
  const digests: string[] = []
  const releases: Array<() => void> = []
  const steers: string[] = []
  const toolDefinitions: Array<Record<string, unknown>> = []
  const routes: FetchRoute[] = []
  const watchTriggers: Array<{ target: string; changed: (error?: Error) => void }> = []
  let confirmDispose: (() => void) | undefined
  const disposed = new Promise<void>((resolve) => {
    confirmDispose = resolve
  })
  const agent = {
    id: 'session-1',
    session: { id: 'session-1', header: { origin: 'root' } },
    ctx: { on: () => () => {} },
    steer: (message: unknown) => {
      const content = (message as { content?: Array<{ text?: string }> }).content
      steers.push(content?.map((block) => block.text ?? '').join('') ?? '')
    },
    inject: () => {},
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') return { get: () => agent, list: () => [agent] }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async (target: { targetKey?: string }, changed: (error?: Error) => void) => {
            watchTriggers.push({ target: target.targetKey ?? '', changed })
            return async () => {}
          },
        }
      }
      if (name === 'connection') {
        return {
          fetch: {
            register: (route: FetchRoute) => {
              routes.push(route)
              return () => {}
            },
          },
        }
      }
      if (name === 'userQuestions') {
        return {
          ask: async (request: { questions: ReadonlyArray<{ id: string }> }) => ({
            answers: request.questions.map((question) => ({
              id: question.id,
              selected: ['yes'],
            })),
          }),
        }
      }
      if (name === 'subagents') {
        return {
          getProvider: (provider: string) => (provider === 'codex-subagent' ? {} : undefined),
          startActivation: async (spec: { prompt: { text: string }[]; label?: string }) => {
            const instruction = spec.prompt.map((block) => block.text).join('\n')
            const digest = /- Digest: ([a-f0-9]{64})/u.exec(instruction)?.[1] ?? ''
            if (options.autoPassLabels?.includes(String(spec.label)) === true) {
              // An unrelated shipped review unit settles inline: it must not
              // add a release or digest to this test's own settlement counts.
              return {
                childId: 'child-auto',
                result: Promise.resolve({
                  output: [
                    {
                      type: 'text',
                      text: `\`\`\`json\n${JSON.stringify({ digest, verdict: 'PASS', findings: [] })}\n\`\`\``,
                    },
                  ],
                  stopReason: 'completed',
                }),
                dispose: async () => undefined,
              }
            }
            digests.push(digest)
            const pending = new Promise<void>((resolve) => {
              releases.push(resolve)
            })
            return {
              childId: `child-${digests.length}`,
              result: pending.then(() => ({
                output: [
                  {
                    type: 'text',
                    text: `\`\`\`json\n${JSON.stringify({ digest, verdict, findings })}\n\`\`\``,
                  },
                ],
                stopReason: 'completed',
              })),
              dispose: async () => {
                confirmDispose?.()
              },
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
    on(name: string, listener: Listener): () => void {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {}
    },
    effect: collectEffect,
  }
  const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
    let result: unknown
    for (const listener of listeners.get(name) ?? []) result = await listener(...args)
    return result
  }
  return {
    ctx,
    agent,
    digests,
    releases,
    steers,
    toolDefinitions,
    routes,
    watchTriggers,
    disposed,
    emit,
  }
}

/**
 * The close only evaluates a run whose change is recorded for the session, so a fixture that
 * writes the run directly must record that involvement too; otherwise no refusal is delivered.
 */
async function recordInvolvement(
  workspace: string,
  session: string,
  change: string,
): Promise<void> {
  const directory = join(workspace, '.dsh', 'workflows', 'involvement')
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, `${session}.json`),
    `${JSON.stringify({ changes: [change], at: Date.now() }, null, 2)}\n`,
    'utf8',
  )
}

/** A complete change whose one lane owns `src/**`, with a tracked code file. */
async function ownedWorkspace(): Promise<string> {
  const workspace = await gitWorkspace()
  await writeFile(
    join(workspace, 'openspec/changes/auth/tasks.md'),
    '# Tasks\n\n## 1. Engine (lane 1, owns `src/**`)\n\n- [x] 1.1 Task\n',
    'utf8',
  )
  await mkdir(join(workspace, 'src'), { recursive: true })
  await writeFile(join(workspace, 'src', 'engine.ts'), 'export const engine = 1\n', 'utf8')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
  }
  git('add', '-A')
  git('commit', '-m', 'owned lane')
  return workspace
}

/** The full reviewed tree digest a whole-worktree review at the current tree would record. */
async function currentFullWholeDigest(workspace: string): Promise<string> {
  const specDigest = await currentSpecDigest(workspace, 'auth')
  if (specDigest === undefined) throw new Error('the change digest is missing')
  const tree = await reviewInputTree(
    workspace,
    { dir: join(workspace, 'openspec', 'changes', 'auth') },
    defaultGit,
    AbortSignal.timeout(30_000),
  )
  return reviewDigest({ scope: 'whole', specDigest, tree })
}

/** The gate's scoped worktree digest: the identity an integration row binds. */
async function currentScopedWholeDigest(workspace: string): Promise<string> {
  const specDigest = await currentSpecDigest(workspace, 'auth')
  if (specDigest === undefined) throw new Error('the change digest is missing')
  const changeDir = join(workspace, 'openspec', 'changes', 'auth')
  const plan = await readFile(join(changeDir, 'tasks.md'), 'utf8')
  const owned = reviewOwnedPaths(plan, {})
  const tree = await scopedReviewTree(
    workspace,
    changeDir,
    owned,
    defaultGit,
    AbortSignal.timeout(30_000),
  )
  if (tree === undefined) throw new Error('the scoped review tree is missing')
  return reviewDigest({ scope: 'whole', specDigest, tree })
}

/** A current whole-scope PASS record at the given bindings. */
async function seedWholePass(
  workspace: string,
  definition: 'spec-review' | 'integration-review',
  phase: 'spec' | 'integration',
  digest: string,
  scopeDigest?: string,
): Promise<void> {
  const directory = join(workspace, '.dsh', 'workflows', 'records', definition, 'auth')
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, `${phase}.json`),
    `${JSON.stringify({
      definition,
      rule: definition,
      change: 'auth',
      phase,
      scope: 'whole',
      digest,
      ...(scopeDigest === undefined ? {} : { scopeDigest }),
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent' },
      time: '2026-01-01T00:00:00.000Z',
    })}\n`,
    'utf8',
  )
}

describe('native review host admission', () => {
  it('starts no reviewer for an unchecked frozen task and removes its snapshot lease', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const listeners = new Map<string, Listener[]>()
    let activationCalls = 0
    const agent = {
      id: 'session-1',
      session: { id: 'session-1', header: { origin: 'root' } },
      ctx: { on: () => () => {} },
      steer: () => {},
      inject: () => {},
    }
    const add = (name: string, listener: Listener): void => {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
    }
    const ctx = {
      get(name: string): unknown {
        if (name === 'agents') return { get: () => agent, list: () => [agent] }
        if (name === 'workingDirectory') return { get: () => workspace }
        if (name === 'fs') {
          return {
            resolve: async (path: string) => ({ targetKey: path }),
            watch: async () => async () => {},
          }
        }
        if (name === 'connection') {
          return {
            fetch: {
              register: () => () => {},
            },
          }
        }
        if (name === 'subagents') {
          return {
            getProvider: (provider: string) => (provider === 'codex-subagent' ? {} : undefined),
            startActivation: async () => {
              activationCalls += 1
              throw new Error('an unchecked frozen task must not start a reviewer')
            },
          }
        }
        if (name === 'systemPrompt') return { context: () => () => {} }
        return undefined
      },
      provide: () => {},
      on(name: string, listener: Listener): () => void {
        add(name, listener)
        return () => {}
      },
      effect: collectEffect,
    }
    const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
      let result: unknown
      for (const listener of listeners.get(name) ?? []) result = await listener(...args)
      return result
    }
    try {
      apply(ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth', taskId: TASK_ID },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await emit('agent/turn-stopping', { agent, turn: 1 })
      const settled = await readAuthenticatedRun(workspace, run.id, auth)
      expect(settled?.steps[0]?.state).toBe('failed')
      expect(settled?.steps[0]?.reason).toContain('changed or became unchecked')
      // The rejected frozen task starts no reviewer.
      expect(activationCalls).toBe(0)
      // Its checkout and lease are gone, not left renewing.
      const snapshots = await readdir(join(workspace, SNAPSHOTS)).catch(() => [] as string[])
      expect(snapshots).toEqual([])
    } finally {
      unregister()
    }
  })

  it('retains an unavailable reviewer ERROR once in both feed forms', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await writeFile(join(workspace, 'openspec/changes/auth/tasks.md'), '- [x] 1.1 Task\n', 'utf8')
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const listeners = new Map<string, Listener[]>()
    const routes: FetchRoute[] = []
    const agent = {
      id: 'session-1',
      session: { id: 'session-1', header: { origin: 'root' } },
      ctx: { on: () => () => {} },
      steer: () => {},
      inject: () => {},
    }
    const add = (name: string, listener: Listener): void => {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
    }
    const ctx = {
      get(name: string): unknown {
        if (name === 'agents') return { get: () => agent, list: () => [agent] }
        if (name === 'workingDirectory') return { get: () => workspace }
        if (name === 'fs') {
          return {
            resolve: async (path: string) => ({ targetKey: path }),
            watch: async () => async () => {},
          }
        }
        if (name === 'connection') {
          return {
            fetch: {
              register: (route: FetchRoute) => {
                routes.push(route)
                return () => {}
              },
            },
          }
        }
        if (name === 'subagents') {
          return {
            getProvider: () => undefined,
            startActivation: async () => {
              throw new Error('an unavailable target must not start a reviewer')
            },
          }
        }
        if (name === 'systemPrompt') return { context: () => () => {} }
        return undefined
      },
      provide: () => {},
      on(name: string, listener: Listener): () => void {
        add(name, listener)
        return () => {}
      },
      effect: collectEffect,
    }
    const emit = async (name: string, ...args: unknown[]): Promise<unknown> => {
      let result: unknown
      for (const listener of listeners.get(name) ?? []) result = await listener(...args)
      return result
    }
    try {
      apply(ctx as never, { reviewers: { codex: { provider: 'missing-provider' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth', taskId: TASK_ID },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await emit('agent/turn-stopping', { agent, turn: 1 })
      const settledRun = await readAuthenticatedRun(workspace, run.id, auth)
      expect(settledRun?.steps[0]?.state).toBe('failed')
      const route = routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      for (const query of ['session=session-1', 'sessions=session-1']) {
        const response = await route.fetch(
          new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?${query}`),
        )
        const body = (await response.json()) as {
          settled: Array<{
            runId?: string
            verdict?: string
            title?: string
            prompt?: string
          }>
        }
        expect(body.settled).toHaveLength(1)
        expect(body.settled[0]).toMatchObject({
          runId: run.id,
          verdict: 'ERROR',
          title: 'Native task review',
        })
        expect(body.settled[0]).not.toHaveProperty('prompt')
      }
    } finally {
      unregister()
    }
  }, 120_000)

  it('admits whole-scope phases separately through the host', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const definitions = ['spec', 'integration'].map((phase) =>
      validateDefinition({
        v: 1,
        id: `phase-${phase}`,
        name: `Phase ${phase}`,
        version: 1,
        trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
        settings: {
          allowModelStart: true,
          risk: 'low',
          gateOwnership: 'own',
          maxBlocks: 3,
          allowIntent: false,
          gate: 'review',
          gateIdentity: 'phase-review',
        },
        steps: [
          {
            id: 'review',
            title: 'Whole review',
            executor: 'review',
            review: {
              target: 'codex',
              instruction: phase === 'spec' ? 'review-spec' : 'review-integration',
              scope: 'whole',
              phase,
            },
            evidence: {
              kind: 'record',
              rule: 'phase-review',
              change: '{name}',
              scope: 'whole',
              verdicts: ['PASS', 'ERROR'],
              digest: 'current',
              path: `.dsh/workflows/records/phase-${phase}/{name}/${phase}.json`,
            },
            next: 'end',
            blockTurnClose: true,
          },
        ],
      }),
    )
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions,
    })
    const host = delayedReviewHost(workspace, 'PASS')
    const { emit, agent } = host
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      for (const definition of definitions) {
        const run = createRun({
          definition: definition.id,
          trigger: 'turn.stopping',
          session: 'session-1',
          workspace,
          context: { name: 'auth' },
          steps: ['review'],
          now: 1_000,
        })
        await writeRun(workspace, run, auth)
      }
      await emit('agent/turn-stopping', { agent, turn: 1 })
      // Both admissions must start before either result arrives; with the host
      // phase omitted the second dedupes and only one activation starts.
      await waitFor(() => host.releases.length >= 2)
      expect(host.releases).toHaveLength(2)
      for (const release of host.releases) release()
      const records = await Promise.all(
        definitions.map(async (definition) => {
          const path = join(
            workspace,
            '.dsh/workflows/records',
            definition.id,
            'auth',
            `${definition.steps[0]?.review?.phase ?? ''}.json`,
          )
          for (let attempt = 0; attempt < 250; attempt += 1) {
            const text = await readFile(path, 'utf8').catch(() => undefined)
            if (text !== undefined) return JSON.parse(text) as { verdict: string }
            await new Promise((resolve) => setTimeout(resolve, 20))
          }
          throw new Error(`no record for ${definition.id}`)
        }),
      )
      expect(records.map((record) => record.verdict)).toEqual(['PASS', 'PASS'])
    } finally {
      unregister()
    }
  })

  it('publishes the frozen whole-spec verdict while the live artifacts change', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const definition = validateDefinition({
      v: 1,
      id: 'native-spec-review',
      name: 'Native spec review',
      version: 1,
      trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
      settings: {
        allowModelStart: true,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
        gate: 'review',
        gateIdentity: 'native-spec-review',
      },
      steps: [
        {
          id: 'review',
          title: 'Review the whole change spec',
          executor: 'review',
          review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase: 'spec' },
          evidence: {
            kind: 'record',
            rule: 'native-spec-review',
            change: '{name}',
            phase: 'spec',
            scope: 'whole',
            verdicts: ['PASS', 'ERROR'],
            digest: 'current',
            path: '.dsh/workflows/records/native-spec-review/{name}/spec.json',
          },
          next: 'end',
          blockTurnClose: true,
        },
      ],
    })
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      const frozenDigest = await currentSpecDigest(workspace, 'auth')
      if (frozenDigest === undefined) throw new Error('the change digest is missing')
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await waitFor(() => host.releases.length >= 1)
      // Edit a reviewed plan artifact while the snapshot review runs: the frozen
      // verdict still publishes, with no input-change ERROR, and its record is
      // stale against the edited artifacts.
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', 'design.md'),
        '# Design\n\nAn edited decision.\n',
        'utf8',
      )
      host.releases[0]?.()
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'native-spec-review',
        'auth',
        'spec.json',
      )
      await waitFor(async () => (await readFile(recordPath, 'utf8').catch(() => '')) !== '')
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>
      expect(record.verdict).toBe('PASS')
      expect(record.error).toBeUndefined()
      expect(record.digest).toBe(reviewDigest({ scope: 'whole', specDigest: frozenDigest }))
      const liveDigest = await currentSpecDigest(workspace, 'auth')
      expect(liveDigest).not.toBe(frozenDigest)
      expect(record.digest).not.toBe(
        reviewDigest({ scope: 'whole', specDigest: liveDigest as string }),
      )
      // The step is not done from a stale record: the unit is due again.
      const settled = await readAuthenticatedRun(workspace, run.id, auth)
      expect(settled?.steps[0]?.state).not.toBe('done')
      // Wait for the settlement cleanup so the next close reads a stable store.
      await waitFor(
        async () => (await readdir(join(workspace, SNAPSHOTS)).catch(() => [])).length === 0,
      )
      // The next close starts the next round on the same unit key and, while it
      // is live, is the silent waiting close.
      const steered = host.steers.length
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      await waitFor(() => host.releases.length >= 2)
      expect(host.steers).toHaveLength(steered)
      host.releases[1]?.()
      await waitFor(async () => {
        const settledAgain = await readAuthenticatedRun(workspace, run.id, auth)
        return settledAgain?.steps[0]?.state === 'done'
      })
    } finally {
      unregister()
    }
  })

  it('discards a live-fallback whole-spec verdict when a reviewed artifact changes', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    // The project's own negation keeps `.dsh` unignored even after the automatic
    // exclude rule: the snapshot is refused and the review falls back to the
    // live artifacts under the mutation guard.
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n!.dsh/\n', 'utf8')
    const definition = validateDefinition({
      v: 1,
      id: 'fallback-spec-review',
      name: 'Fallback spec review',
      version: 1,
      trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
      settings: {
        allowModelStart: true,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
        gate: 'review',
        gateIdentity: 'fallback-spec-review',
      },
      steps: [
        {
          id: 'review',
          title: 'Review the whole change spec',
          executor: 'review',
          review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase: 'spec' },
          evidence: {
            kind: 'record',
            rule: 'fallback-spec-review',
            change: '{name}',
            phase: 'spec',
            scope: 'whole',
            verdicts: ['PASS', 'ERROR'],
            digest: 'current',
            path: '.dsh/workflows/records/fallback-spec-review/{name}/spec.json',
          },
          next: 'end',
          blockTurnClose: true,
        },
      ],
    })
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await waitFor(() => host.releases.length >= 1)
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', 'proposal.md'),
        '# Proposal\n\nAn edit-read-restore cannot pass this guard.\n',
        'utf8',
      )
      host.releases[0]?.()
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'fallback-spec-review',
        'auth',
        'spec.json',
      )
      await waitFor(async () => (await readFile(recordPath, 'utf8').catch(() => '')) !== '')
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>
      expect(record.verdict).toBe('ERROR')
      expect(record.failureClass).toBe('reviewed-inputs-changed')
    } finally {
      unregister()
    }
  })

  it.each([
    { name: 'changes the skip_specs marker', restore: false },
    { name: 'changes and restores the skip_specs marker', restore: true },
  ])('discards a live-fallback whole-spec verdict when the run $name', async ({ restore }) => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    // A spec-less change: the marker is the reviewed eligibility state.
    await rm(join(workspace, 'openspec', 'changes', 'auth', 'specs'), {
      recursive: true,
      force: true,
    })
    const markerPath = join(workspace, 'openspec', 'changes', 'auth', '.openspec.yaml')
    const original = 'schema: spec-driven\nskip_specs: true\n'
    await writeFile(markerPath, original, 'utf8')
    // The project's own negation keeps `.dsh` unignored: the snapshot is refused
    // and the review falls back to the live artifacts under the mutation guard.
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n!.dsh/\n', 'utf8')
    const definition = validateDefinition({
      v: 1,
      id: 'fallback-marker-review',
      name: 'Fallback marker review',
      version: 1,
      trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
      settings: {
        allowModelStart: true,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
        gate: 'review',
        gateIdentity: 'fallback-marker-review',
      },
      steps: [
        {
          id: 'review',
          title: 'Review the whole change spec',
          executor: 'review',
          review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase: 'spec' },
          evidence: {
            kind: 'record',
            rule: 'fallback-marker-review',
            change: '{name}',
            phase: 'spec',
            scope: 'whole',
            verdicts: ['PASS', 'ERROR'],
            digest: 'current',
            path: '.dsh/workflows/records/fallback-marker-review/{name}/spec.json',
          },
          next: 'end',
          blockTurnClose: true,
        },
      ],
    })
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await waitFor(() => host.releases.length >= 1)
      await writeFile(markerPath, 'schema: spec-driven\nskip_specs: false\n', 'utf8')
      if (restore) await writeFile(markerPath, original, 'utf8')
      host.releases[0]?.()
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'fallback-marker-review',
        'auth',
        'spec.json',
      )
      await waitFor(async () => (await readFile(recordPath, 'utf8').catch(() => '')) !== '')
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as Record<string, unknown>
      expect(record.verdict).toBe('ERROR')
      expect(record.failureClass).toBe('reviewed-inputs-changed')
      expect(String(record.error)).toContain('.openspec.yaml')
    } finally {
      unregister()
    }
  })

  it('normalizes task ticks and approvals out of the change artifact digest', async () => {
    const workspace = await gitWorkspace()
    const before = await currentSpecDigest(workspace, 'auth')
    if (before === undefined) throw new Error('the change digest is missing')
    const changeDir = join(workspace, 'openspec', 'changes', 'auth')
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n', 'utf8')
    expect(await currentSpecDigest(workspace, 'auth')).toBe(before)
    // A portable approval is not a reviewed plan artifact.
    await mkdir(join(changeDir, 'reviews'), { recursive: true })
    await writeFile(join(changeDir, 'reviews', '0123456789abcdef.json'), '{}\n', 'utf8')
    expect(await currentSpecDigest(workspace, 'auth')).toBe(before)
    // A reviewed plan artifact does move the digest.
    await writeFile(join(changeDir, 'design.md'), '# Design\n\nA new decision.\n', 'utf8')
    expect(await currentSpecDigest(workspace, 'auth')).not.toBe(before)
  })

  it('accepts the creation spec PASS after later task ticks without refreshing it', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const creationDigest = await currentSpecDigest(workspace, 'auth')
    if (creationDigest === undefined) throw new Error('the creation digest is missing')
    // The whole-spec review passed while the task was unchecked, and the owner
    // adoption receipt was issued at that creation digest.
    const specRecordDir = join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth')
    await mkdir(specRecordDir, { recursive: true })
    await writeFile(
      join(specRecordDir, 'spec.json'),
      `${JSON.stringify({ rule: 'spec-review', change: 'auth', phase: 'spec', scope: 'whole', verdict: 'PASS', digest: creationDigest, findings: [], time: '2026-11-17T00:00:00.000Z', target: { provider: 'codex-subagent' } })}\n`,
      'utf8',
    )
    await issueAdoptionReceipt(workspace, 'auth', creationDigest, auth, 3_000)
    // Later work ticks the task and writes its portable approval.
    const changeDir = join(workspace, 'openspec', 'changes', 'auth')
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n', 'utf8')
    expect(await currentSpecDigest(workspace, 'auth')).toBe(creationDigest)
    const taskId = taskIdOf('Task')
    await mkdir(join(changeDir, 'reviews'), { recursive: true })
    await writeFile(
      join(changeDir, 'reviews', `${taskId}.json`),
      `${JSON.stringify({ rule: 'task-review', change: 'auth', scope: 'task', taskId, digest: 'a'.repeat(64), verdict: 'PASS', findings: [], target: { provider: 'codex-subagent' }, time: '2026-11-17T00:01:00.000Z' })}\n`,
      'utf8',
    )
    // A current integration PASS over the ticked worktree binds the content tree.
    const tree = await reviewInputTree(
      workspace,
      { dir: changeDir },
      defaultGit,
      AbortSignal.timeout(10_000),
    )
    const integrationRecordDir = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      'integration-review',
      'auth',
    )
    await mkdir(integrationRecordDir, { recursive: true })
    await writeFile(
      join(integrationRecordDir, 'integration.json'),
      `${JSON.stringify({ rule: 'integration-review', change: 'auth', phase: 'integration', scope: 'whole', verdict: 'PASS', digest: reviewDigest({ scope: 'whole', specDigest: creationDigest, tree }), findings: [], time: '2026-11-17T00:02:00.000Z', target: { provider: 'codex-subagent' } })}\n`,
      'utf8',
    )
    // The archive accepts the creation PASS: no spec re-review, no new receipt.
    const host = delayedReviewHost(workspace, 'PASS')
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    const decision = (await host.emit(
      'tools/pre-execute',
      {
        agent: host.agent,
        callId: 'archive-after-ticks',
        name: 'pwsh',
        arguments: { command: 'openspec archive auth' },
      },
      async () => ({ kind: 'continue' }),
    )) as { kind?: string; reason?: string } | undefined
    if (decision?.kind === 'deny') {
      throw new Error(`the creation PASS was not durable: ${decision.reason ?? ''}`)
    }
    expect(decision?.kind).not.toBe('deny')
    expect(await readReceipt(workspace, 'auth', auth)).toMatchObject({ kind: 'adoption' })
  })

  it('does not complete a shipped review step from an ERROR record', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const digest = await currentSpecDigest(workspace, 'auth')
    if (digest === undefined) throw new Error('the change digest is missing')
    const recordDir = join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth')
    await mkdir(recordDir, { recursive: true })
    await writeFile(
      join(recordDir, 'spec.json'),
      `${JSON.stringify({ rule: 'spec-review', change: 'auth', phase: 'spec', scope: 'whole', verdict: 'ERROR', digest: reviewDigest({ scope: 'whole', specDigest: digest }), findings: [], failureClass: 'invalid-output', error: 'the reviewer returned prose only', time: '2026-11-17T00:00:00.000Z', target: { provider: 'codex-subagent' } })}\n`,
      'utf8',
    )
    const host = delayedReviewHost(workspace, 'PASS')
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    const run = createRun({
      definition: 'spec-review',
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace,
      context: { name: 'auth' },
      steps: ['review'],
      now: 1_000,
    })
    await writeRun(workspace, run, auth)
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
    const settled = await readAuthenticatedRun(workspace, run.id, auth)
    // A stored terminal ERROR at the current digest settles the step failed: no
    // new reviewer starts for the same snapshot, and the reason names the verdict.
    expect(settled?.steps[0]?.state).toBe('failed')
    expect(settled?.steps[0]?.reason).toContain('settled on ERROR (invalid-output)')
    // Give a stray reviewer publication the chance to appear before asserting none did.
    await new Promise((resolve) => setTimeout(resolve, 200))
    const record = JSON.parse(await readFile(join(recordDir, 'spec.json'), 'utf8')) as {
      verdict: string
    }
    expect(record.verdict).toBe('ERROR')
  })

  it.each(['FINDINGS', 'PASS'] as const)(
    'keeps a nonCritical review required past the old soft budget and publishes the late %s verdict',
    async (verdict) => {
      process.env.DSH_WORKFLOWS_HOST_KEY = KEY
      const workspace = await gitWorkspace()
      const definition = validateDefinition({
        v: 1,
        id: 'native-integration-review',
        name: 'Native integration review',
        version: 1,
        trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
        settings: {
          allowModelStart: true,
          risk: 'low',
          gateOwnership: 'own',
          maxBlocks: 1,
          allowIntent: false,
          gate: 'review',
          gateIdentity: 'native-integration-review',
        },
        steps: [
          {
            id: 'review',
            title: 'Review the worktree',
            executor: 'review',
            review: {
              target: 'codex',
              instruction: 'review-integration',
              scope: 'whole',
              phase: 'integration',
            },
            evidence: {
              kind: 'record',
              rule: 'native-integration-review',
              change: '{name}',
              scope: 'whole',
              phase: 'integration',
              verdicts: ['PASS', 'ERROR'],
              digest: 'current-worktree',
              path: '.dsh/workflows/records/native-integration-review/{name}/integration.json',
            },
            next: 'end',
            blockTurnClose: true,
            nonCritical: true,
          },
        ],
      })
      const unregister = registerTestDefinition({
        source: 'workflows-test',
        definitions: [definition],
      })
      const host = delayedReviewHost(workspace, verdict)
      try {
        apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
        const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
        const run = createRun({
          definition: definition.id,
          trigger: 'turn.stopping',
          session: 'session-1',
          workspace,
          context: { name: 'auth' },
          steps: ['review'],
          now: 1_000,
        })
        await writeRun(workspace, run, auth)
        // The first close refuses once and starts the delayed reviewer.
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
        await waitFor(() => host.digests.length === 1)
        // The second close is the waiting close: the old soft settlement is
        // gone, so the run stays open and records no violation.
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
        const waiting = await readAuthenticatedRun(workspace, run.id, auth)
        expect(['running', 'blocked']).toContain(waiting?.status)
        expect(waiting?.reason).not.toBe(SOFT_SETTLEMENT)
        expect(waiting?.violations).toHaveLength(0)
        expect(waiting?.steps[0]?.state).not.toBe('cancelled')
        // The delayed verdict publishes and settles the step.
        host.releases[0]?.()
        await host.disposed
        const recordPath = join(
          workspace,
          '.dsh/workflows/records/native-integration-review/auth/integration.json',
        )
        await waitFor(
          async () => (await readFile(recordPath, 'utf8').catch(() => undefined)) !== undefined,
        )
        const record = JSON.parse(await readFile(recordPath, 'utf8')) as { verdict: string }
        expect(record.verdict).toBe(verdict)
        await waitFor(async () => {
          const current = await readAuthenticatedRun(workspace, run.id, auth)
          return current?.steps[0]?.state === (verdict === 'PASS' ? 'done' : 'blocked')
        })
        if (verdict === 'PASS') {
          // The next close advances the settled run to completion.
          await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
          const completed = await readAuthenticatedRun(workspace, run.id, auth)
          expect(completed?.status).toBe('completed')
          expect(completed?.violations).toHaveLength(0)
        } else {
          const after = await readAuthenticatedRun(workspace, run.id, auth)
          expect(after?.status).not.toBe('completed')
          expect(after?.steps[0]?.state).toBe('blocked')
          expect(after?.violations).toHaveLength(0)
        }
      } finally {
        unregister()
      }
    },
  )
})

/** The OpenSpec plugin's contributed intake, as the real profile registers it. */
function contributedIntake(): ReturnType<typeof validateDefinition> {
  return validateDefinition(
    JSON.parse(
      readFileSync(
        join(
          fileURLToPath(new URL('.', import.meta.url)),
          '..',
          '..',
          'plugin-openspec',
          'assets',
          'workflows',
          'change-intake.json',
        ),
        'utf8',
      ),
    ),
  )
}

describe('shared whole-spec review admission', () => {
  it('keeps the intake run when the built-in review of the shared identity is live', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const intake = contributedIntake()
    const unregister = registerTestDefinition({
      source: '@dsh-studio/plugin-openspec',
      definitions: [intake],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      // Session 2's built-in whole-spec review is running while session 1
      // advances its intake: both steps share the canonical spec-review
      // identity, its queue admission, and its record.
      const builtin = createRun({
        definition: 'spec-review',
        trigger: 'turn.stopping',
        session: 'session-2',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, builtin, auth)
      let intakeRun = createRun({
        definition: 'change-intake',
        trigger: 'tool.pre-execute',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: intake.steps.map((step) => step.id),
        now: 2_000,
      })
      for (const step of ['requirements', 'architecture', 'interface', 'create-change', 'spec']) {
        intakeRun = settleStep(intakeRun, step, 'done', { at: 2_100 })
      }
      await writeRun(workspace, intakeRun, auth)
      const steersTwo: string[] = []
      const agentTwo = {
        ...host.agent,
        id: 'session-2',
        session: { id: 'session-2', header: { origin: 'root' as const } },
        steer: (message: unknown) => {
          const content = (message as { content?: Array<{ text?: string }> }).content
          steersTwo.push(content?.map((block) => block.text ?? '').join('') ?? '')
        },
      }
      // Session 2 starts the shared review and leaves it live.
      await host.emit('agent/turn-stopping', { agent: agentTwo, turn: 1 })
      await waitFor(() => host.digests.length === 1)
      const beforeIntake = host.steers.length
      // Session 1 must keep its own run and stay pending instead of adopting
      // the live built-in run, whose steps would replace the intake's.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      const admitted = await readAuthenticatedRun(workspace, intakeRun.id, auth)
      expect(admitted?.definition.id).toBe('change-intake')
      expect(admitted?.steps.map((step) => step.id)).toEqual(intake.steps.map((step) => step.id))
      expect(admitted?.steps.find((step) => step.id === 'spec-review')?.state).toBe('open')
      // A live review of the shared identity covers the intake step too: the
      // close waits silently instead of steering the same unit.
      expect(host.steers).toHaveLength(beforeIntake)
      // The shared identity ran one reviewer, not two.
      expect(host.digests).toHaveLength(1)
      // A waiting run publishes no record while it waits: the shared record
      // belongs to the live attempt and does not exist yet.
      const sharedRecordPath = join(workspace, '.dsh/workflows/records/spec-review/auth/spec.json')
      expect(await readFile(sharedRecordPath, 'utf8').catch(() => undefined)).toBeUndefined()
      expect(admitted?.steps.find((step) => step.id === 'spec-review')?.evidence).toBeUndefined()
      // A waiting close submits no steer: session 2's own close ends silently
      // while its review is live (design D3).
      expect(steersTwo).toHaveLength(0)
      // The shared PASS record satisfies the intake step, so its close passes
      // and the completed intake issues its receipt.
      const release = host.releases[0]
      if (release === undefined) throw new Error('the shared review never started')
      release()
      const recordPath = sharedRecordPath
      await waitFor(
        async () => (await readFile(recordPath, 'utf8').catch(() => undefined)) !== undefined,
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      const completed = await readAuthenticatedRun(workspace, intakeRun.id, auth)
      expect(completed?.status).toBe('completed')
      expect(completed?.steps.every((step) => step.state === 'done')).toBe(true)
      expect(await readReceipt(workspace, 'auth', auth)).toMatchObject({
        kind: 'intake',
        change: 'auth',
      })
    } finally {
      unregister()
    }
  })
})

const SECTION = { key: '1', title: '1. Section' }
const SECTION_TASKS = ['First task', 'Second task', 'Third task']
const SECTION_IDS = SECTION_TASKS.map((text) => taskIdOf(text))

/** A git-backed change whose section 1 has every task checked. */
async function sectionWorkspace(): Promise<string> {
  const workspace = await tempWorkspace()
  await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
  const changeDir = join(workspace, 'openspec', 'changes', 'auth')
  await mkdir(join(changeDir, 'reviews'), { recursive: true })
  await writeFile(
    join(changeDir, 'tasks.md'),
    `# Tasks\n\n## ${SECTION.title}\n\n${SECTION_TASKS.map((text, index) => `- [x] 1.${String(index + 1)} ${text}`).join('\n')}\n`,
    'utf8',
  )
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'review-host')
  git('config', 'user.email', 'review-host@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  return workspace
}

/** One section run whose context names the whole checked coverage. */
async function startSectionRun(
  workspace: string,
  definition: ReturnType<typeof reviewDefinition>,
): Promise<{ readonly runId: string; readonly recordPath: string }> {
  const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
  const run = createRun({
    definition: definition.id,
    trigger: 'turn.stopping',
    session: 'session-1',
    workspace,
    context: {
      name: 'auth',
      taskId: sectionRecordId(SECTION.key),
      section: SECTION.key,
      sectionTitle: SECTION.title,
      taskIds: SECTION_IDS,
    },
    steps: ['review'],
    now: 1_000,
  })
  await writeRun(workspace, run, auth)
  return {
    runId: run.id,
    recordPath: join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      definition.id,
      'auth',
      'tasks',
      `${sectionRecordId(SECTION.key)}.json`,
    ),
  }
}

describe('section review publication through the host', () => {
  it('preserves a matching approval and publishes only the missing section approvals', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const changeDir = join(workspace, 'openspec', 'changes', 'auth')
      // The first task already carries a matching approval in a formatting the
      // publisher must leave byte-identical; its digest is a prior review's.
      const preserved = `${JSON.stringify(
        {
          rule: definition.id,
          change: 'auth',
          scope: 'task',
          taskId: SECTION_IDS[0],
          digest: 'b'.repeat(64),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-01-01T00:00:00.000Z',
        },
        null,
        2,
      )}\n`
      const preservedPath = join(changeDir, 'reviews', `${SECTION_IDS[0]}.json`)
      await writeFile(preservedPath, preserved, 'utf8')
      const { runId, recordPath } = await startSectionRun(workspace, definition)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await waitFor(() => host.digests.length === 1)
      host.releases[0]?.()
      await waitFor(
        async () => (await readFile(recordPath, 'utf8').catch(() => undefined)) !== undefined,
      )
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as {
        readonly verdict: string
        readonly digest: string
        readonly section: string
        readonly taskId: string
        readonly taskIds: string[]
      }
      expect(record).toMatchObject({
        scope: 'task',
        section: SECTION.key,
        taskId: sectionRecordId(SECTION.key),
        taskIds: SECTION_IDS,
        verdict: 'PASS',
      })
      // The matching approval stays byte-identical; the missing covered tasks
      // each get the section verdict's own approval.
      expect(await readFile(preservedPath, 'utf8')).toBe(preserved)
      for (const taskId of SECTION_IDS.slice(1)) {
        const approval = JSON.parse(
          await readFile(join(changeDir, 'reviews', `${taskId}.json`), 'utf8'),
        ) as Record<string, unknown>
        expect(approval).toMatchObject({
          rule: definition.id,
          change: 'auth',
          taskId,
          digest: record.digest,
          verdict: 'PASS',
        })
      }
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const stepState = async (): Promise<string | undefined> =>
        (await readAuthenticatedRun(workspace, runId, auth))?.steps[0]?.state
      await waitFor(async () => (await stepState()) !== 'open')
      expect(
        (await readAuthenticatedRun(workspace, runId, auth))?.steps[0]?.state,
        (await readAuthenticatedRun(workspace, runId, auth))?.steps[0]?.reason,
      ).toBe('done')
    } finally {
      unregister()
    }
  })

  it('replaces a malformed approval instead of preserving it', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const changeDir = join(workspace, 'openspec', 'changes', 'auth')
      // A malformed approval that matches the reviewer identity but not the
      // portable schema: completion coverage rejects it, so the section PASS
      // must replace it rather than preserve its bytes.
      const malformed = `${JSON.stringify(
        {
          rule: definition.id,
          change: 'auth',
          scope: 'whole',
          taskId: SECTION_IDS[0],
          digest: 'not-a-digest',
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-01-01T00:00:00.000Z',
        },
        null,
        2,
      )}\n`
      const path = join(changeDir, 'reviews', `${SECTION_IDS[0]}.json`)
      await writeFile(path, malformed, 'utf8')
      const { recordPath } = await startSectionRun(workspace, definition)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await waitFor(() => host.digests.length === 1)
      host.releases[0]?.()
      await waitFor(
        async () => (await readFile(recordPath, 'utf8').catch(() => undefined)) !== undefined,
      )
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as { digest: string }
      const replaced = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
      expect(replaced).toMatchObject({
        rule: definition.id,
        change: 'auth',
        scope: 'task',
        taskId: SECTION_IDS[0],
        digest: record.digest,
        verdict: 'PASS',
      })
      expect(replaced.digest).toMatch(/^[0-9a-f]{64}$/u)
    } finally {
      unregister()
    }
  })

  it('keeps an existing approval byte-identical when a section FINDINGS names it', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'FINDINGS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const changeDir = join(workspace, 'openspec', 'changes', 'auth')
      // A review already approved the first task. Design D4 reopens the review
      // obligation on a section FINDINGS; it never deletes that approval.
      const approval = `${JSON.stringify(
        {
          rule: definition.id,
          change: 'auth',
          scope: 'task',
          taskId: SECTION_IDS[0],
          digest: 'c'.repeat(64),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-01-01T00:00:00.000Z',
        },
        null,
        2,
      )}\n`
      const path = join(changeDir, 'reviews', `${SECTION_IDS[0]}.json`)
      await writeFile(path, approval, 'utf8')
      const { runId, recordPath } = await startSectionRun(workspace, definition)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await waitFor(() => host.digests.length === 1)
      host.releases[0]?.()
      await waitFor(
        async () => (await readFile(recordPath, 'utf8').catch(() => undefined)) !== undefined,
      )
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as { verdict: string }
      expect(record.verdict).toBe('FINDINGS')
      expect(await readFile(path, 'utf8')).toBe(approval)
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      await waitFor(
        async () =>
          (await readAuthenticatedRun(workspace, runId, auth))?.steps[0]?.state === 'blocked',
      )
      const steersBefore = host.steers.length
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      expect(host.steers.length).toBeGreaterThan(steersBefore)
    } finally {
      unregister()
    }
  })

  it('reopens the covered section tasks on a section FINDINGS', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'FINDINGS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const changeDir = join(workspace, 'openspec', 'changes', 'auth')
      const { runId, recordPath } = await startSectionRun(workspace, definition)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await waitFor(() => host.digests.length === 1)
      host.releases[0]?.()
      await waitFor(
        async () => (await readFile(recordPath, 'utf8').catch(() => undefined)) !== undefined,
      )
      const record = JSON.parse(await readFile(recordPath, 'utf8')) as {
        readonly verdict: string
        readonly section: string
        readonly taskIds: string[]
      }
      expect(record).toMatchObject({ scope: 'task', section: SECTION.key, taskIds: SECTION_IDS })
      expect(record.verdict).toBe('FINDINGS')
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const stepState = async (): Promise<string | undefined> =>
        (await readAuthenticatedRun(workspace, runId, auth))?.steps[0]?.state
      await waitFor(async () => (await stepState()) === 'blocked')
      const blocked = await readAuthenticatedRun(workspace, runId, auth)
      expect(blocked?.steps[0]?.state).toBe('blocked')
      expect(blocked?.steps[0]?.reason).toContain('FINDINGS')
      expect(blocked?.status).not.toBe('completed')
      // No covered task is approved, so every one of them still needs a review.
      for (const taskId of SECTION_IDS) {
        expect(
          await readFile(join(changeDir, 'reviews', `${taskId}.json`), 'utf8').catch(
            () => undefined,
          ),
        ).toBeUndefined()
      }
      // The next close keeps the section obligation open instead of passing it.
      const steersBefore = host.steers.length
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      expect(host.steers.length).toBeGreaterThan(steersBefore)
      expect((await readAuthenticatedRun(workspace, runId, auth))?.status).not.toBe('completed')
    } finally {
      unregister()
    }
  })
})

describe('review round settlement', () => {
  it('settles an explicit start on FINDINGS and starts no reviewer on later closes', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const definition = settlementDefinition('settle')
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(
      workspace,
      'FINDINGS',
      [
        {
          severity: 'P1',
          class: 'state-persistence',
          title: 'Lost write',
          evidence: 'the first write is lost',
          fix: 'persist the write',
        },
        {
          severity: 'P1',
          class: 'state-persistence',
          title: 'Lost second write',
          evidence: 'the second write is lost',
          fix: 'persist the write',
        },
      ],
      { autoPassLabels: ['delegation:spec-review'] },
    )
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth', explicitReview: true },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await recordInvolvement(workspace, run.session, 'auth')
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'settle-spec-review',
        'auth',
        'settle.json',
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await waitFor(() => host.digests.length === 1)
      host.releases[0]?.()
      await waitFor(
        async () =>
          (JSON.parse(await readFile(recordPath, 'utf8').catch(() => '{}')) as { verdict?: string })
            .verdict === 'FINDINGS',
      )
      const stepState = async (): Promise<string | undefined> =>
        (await readAuthenticatedRun(workspace, run.id, auth))?.steps[0]?.state
      await waitFor(async () => (await stepState()) === 'blocked')
      // The first publish itself names the concentrated class before any reuse.
      const published = await readAuthenticatedRun(workspace, run.id, auth)
      const publishedReason = published?.steps[0]?.reason
      if (publishedReason === undefined) throw new Error('the first publish wrote no reason')
      expect(publishedReason).toContain('concentrated classes: state-persistence (2)')
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      // The explicit round's verdict settles every later automatic close: the
      // close is refused with the verdict and starts no second reviewer.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      const steers = host.steers.join('\n')
      expect(steers).toContain('settled on FINDINGS')
      expect(steers).toContain('start a fresh round')
      expect(steers).toContain('concentrated classes: state-persistence (2)')
      expect(await stepState()).toBe('blocked')
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 3 })
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(host.releases).toHaveLength(1)
      expect(host.digests).toHaveLength(1)
      // Once the publishing run's review is orphaned, its per-run status echoes
      // the persisted settlement reason (bounded to 200 characters) and never
      // renders a second class line of its own.
      let status: { text?: string } | undefined
      await waitFor(async () => {
        status = await tool?.execute({ action: 'status', runId: run.id }, { agent: host.agent })
        return (status?.text ?? '').includes('review orphaned')
      }, 10_000)
      const statusText = status?.text ?? ''
      expect(statusText).toContain(publishedReason.slice(0, 200))
      expect(statusText.split('concentrated classes').length).toBe(2)
      expect(statusText).toContain('FINDINGS')
      // A resumed run keeps its interruption reason at the run level; the
      // persisted settlement still outranks it for the orphaned step.
      const blocked = await readAuthenticatedRun(workspace, run.id, auth)
      if (blocked === undefined) throw new Error('the published run disappeared')
      await writeRun(
        workspace,
        setRunStatus(
          blocked,
          blocked.status,
          blocked.updatedAt + 1,
          'the host process ended while this run was unfinished',
        ),
        auth,
      )
      status = undefined
      await waitFor(async () => {
        status = await tool?.execute({ action: 'status', runId: run.id }, { agent: host.agent })
        return (status?.text ?? '').includes('review orphaned')
      }, 10_000)
      expect((status as { text?: string } | undefined)?.text ?? '').toContain(
        publishedReason.slice(0, 200),
      )
      expect((status as { text?: string } | undefined)?.text ?? '').not.toContain(
        'the host process ended',
      )
      // An explicit start for the settled unit dispatches exactly one reviewer.
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', 'design.md'),
        '# Design\n\nA changed decision.\n',
        'utf8',
      )
      const firstRecordDigest = (
        JSON.parse(await readFile(recordPath, 'utf8')) as {
          readonly digest: string
        }
      ).digest
      const started = await tool?.execute(
        { action: 'start', definitionId: definition.id, change: 'auth' },
        { agent: host.agent, signal: new AbortController().signal },
      )
      expect(started?.text).toContain('started')
      await waitFor(() => host.releases.length === 2)
      expect(host.digests).toHaveLength(2)
      // The second explicit round publishes at the new digest; the older
      // explicit run must not re-arm its bypass against the replaced record.
      host.releases[1]?.()
      await waitFor(async () => {
        const record = JSON.parse(await readFile(recordPath, 'utf8')) as {
          readonly digest: string
        }
        return record.digest !== firstRecordDigest
      })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 4 })
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(host.releases).toHaveLength(2)
      expect(host.digests).toHaveLength(2)
      const settled = await readAuthenticatedRun(workspace, run.id, auth)
      expect(settled?.steps[0]?.state).toBe('blocked')
    } finally {
      unregister()
    }
  })

  it('reuses a stored section PASS through its covered approvals without a reviewer', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const recordId = sectionRecordId(SECTION.key)
      const digest = 'c'.repeat(64)
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        definition.id,
        'auth',
        'tasks',
        `${recordId}.json`,
      )
      await mkdir(join(recordPath, '..'), { recursive: true })
      await writeFile(
        recordPath,
        `${JSON.stringify({
          definition: definition.id,
          rule: definition.id,
          change: 'auth',
          phase: 'task',
          scope: 'task',
          taskId: recordId,
          section: SECTION.key,
          sectionTitle: SECTION.title,
          taskIds: SECTION_IDS,
          digest,
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          reviewer: 'codex',
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
      for (const taskId of SECTION_IDS) {
        await writeFile(
          join(workspace, 'openspec', 'changes', 'auth', 'reviews', `${taskId}.json`),
          `${JSON.stringify({
            rule: definition.id,
            change: 'auth',
            scope: 'task',
            taskId,
            digest,
            verdict: 'PASS',
            findings: [],
            target: { provider: 'codex-subagent' },
            time: '2026-01-01T00:00:00.000Z',
          })}\n`,
          'utf8',
        )
      }
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: {
          name: 'auth',
          taskId: recordId,
          section: SECTION.key,
          sectionTitle: SECTION.title,
          taskIds: SECTION_IDS,
          explicitReview: true,
        },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await new Promise((resolve) => setTimeout(resolve, 200))
      // The old check looked for an approval keyed by the synthetic section id
      // and blocked this reuse; the covered approvals now settle the step.
      expect(host.digests).toHaveLength(0)
      const settled = await readAuthenticatedRun(workspace, run.id, auth)
      expect(settled?.steps[0]?.state).toBe('done')
    } finally {
      unregister()
    }
  })

  it.each(['FINDINGS', 'PASS'] as const)(
    'settles a section %s record published from the live fallback',
    async (verdict) => {
      process.env.DSH_WORKFLOWS_HOST_KEY = KEY
      const workspace = await sectionWorkspace()
      // The project's own negation keeps `.dsh` unignored after the automatic
      // exclude rule, so the snapshot is refused and the review uses the live
      // worktree under the mutation guard.
      await writeFile(join(workspace, '.gitignore'), '.dsh/\n!.dsh/\n', 'utf8')
      const definition = reviewDefinition()
      const unregister = registerTestDefinition({
        source: 'workflows-test',
        definitions: [definition],
      })
      const host = delayedReviewHost(workspace, verdict)
      try {
        apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
        const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
        const { runId, recordPath } = await startSectionRun(workspace, definition)
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
        await waitFor(() => host.digests.length === 1)
        host.releases[0]?.()
        await waitFor(
          async () => (await readFile(recordPath, 'utf8').catch(() => undefined)) !== undefined,
        )
        const record = JSON.parse(await readFile(recordPath, 'utf8')) as {
          readonly verdict: string
          readonly worktreeDigest?: string
        }
        expect(record.verdict).toBe(verdict)
        // No snapshot could be built: the record binds the live worktree digest.
        expect(record.worktreeDigest).toBeDefined()
        const stepState = async (): Promise<string | undefined> =>
          (await readAuthenticatedRun(workspace, runId, auth))?.steps[0]?.state
        await waitFor(async () => (await stepState()) !== 'open')
        await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(host.digests).toHaveLength(1)
      } finally {
        unregister()
      }
    },
  )

  it('settles a stored fallback PASS without a reviewer', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    await writeFile(join(workspace, '.gitignore'), '.dsh/\n!.dsh/\n', 'utf8')
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const recordId = sectionRecordId(SECTION.key)
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        definition.id,
        'auth',
        'tasks',
        `${recordId}.json`,
      )
      await mkdir(join(recordPath, '..'), { recursive: true })
      await writeFile(
        recordPath,
        `${JSON.stringify({
          definition: definition.id,
          rule: definition.id,
          change: 'auth',
          phase: 'task',
          scope: 'task',
          taskId: recordId,
          section: SECTION.key,
          sectionTitle: SECTION.title,
          taskIds: SECTION_IDS,
          digest: 'e'.repeat(64),
          worktreeDigest: 'f'.repeat(64),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          reviewer: 'codex',
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: {
          name: 'auth',
          taskId: recordId,
          section: SECTION.key,
          sectionTitle: SECTION.title,
          taskIds: SECTION_IDS,
        },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await new Promise((resolve) => setTimeout(resolve, 200))
      // The fallback PASS record settles the unit without a second reviewer.
      expect(host.digests).toHaveLength(0)
      const settled = await readAuthenticatedRun(workspace, run.id, auth)
      expect(settled?.steps[0]?.state).toBe('done')
    } finally {
      unregister()
    }
  })

  it('starts exactly one whole-scope round after the reviewed digest moves', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const definition = settlementDefinition('settle')
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS', [], {
      autoPassLabels: ['delegation:spec-review'],
    })
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const specDigest = await currentSpecDigest(workspace, 'auth')
      if (specDigest === undefined) throw new Error('the change digest is missing')
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'settle-spec-review',
        'auth',
        'settle.json',
      )
      await mkdir(join(recordPath, '..'), { recursive: true })
      await writeFile(
        recordPath,
        `${JSON.stringify({
          definition: definition.id,
          rule: definition.id,
          change: 'auth',
          phase: 'settle',
          scope: 'whole',
          digest: reviewDigest({ scope: 'whole', specDigest }),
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
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await recordInvolvement(workspace, run.session, 'auth')
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      expect(host.steers.join('\n')).toContain('settled on FINDINGS')
      expect(host.digests).toHaveLength(0)
      // The reviewed artifacts move: exactly one round becomes eligible.
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', 'design.md'),
        '# Design\n\nA changed decision.\n',
        'utf8',
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      await waitFor(() => host.digests.length === 1)
      // A live round is the waiting close and starts no second reviewer.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 3 })
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(host.digests).toHaveLength(1)
      host.releases[0]?.()
      await waitFor(async () => {
        const stored = await readAuthenticatedRun(workspace, run.id, auth)
        return stored?.steps[0]?.state !== 'open'
      })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 4 })
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(host.digests).toHaveLength(1)
    } finally {
      unregister()
    }
  })

  it('supersedes a verdict-less interrupted round with one fresh reviewer', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      // The predecessor is another session's run, so it is not resumable here:
      // the fresh round supersedes it instead of resuming it.
      const predecessor = createRun({
        definition: 'spec-review',
        definitionVersion: 1,
        trigger: 'turn.stopping',
        session: 'session-2',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        id: 'run-interrupted-predecessor',
        now: 1_000,
      })
      await writeRun(
        workspace,
        { ...predecessor, status: 'interrupted', reason: 'interrupted by a host restart' },
        auth,
      )
      // Attribute the change to this session so the trigger evaluates it.
      await host.emit(
        'tools/result',
        {
          agent: host.agent,
          callId: 'call-attributed-write',
          name: 'write',
          arguments: { file_path: 'openspec/changes/auth/design.md' },
        },
        { isError: false, content: [{ type: 'text', text: 'ok' }] },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await waitFor(() => host.digests.length === 1)
      const runs = await listAuthenticatedRuns(workspace, auth)
      const reviewRuns = runs.filter((entry) => entry.definition.id === 'spec-review')
      expect(reviewRuns).toHaveLength(2)
      const storedPredecessor = reviewRuns.find((entry) => entry.id === predecessor.id)
      expect(storedPredecessor?.status).toBe('cancelled')
      expect(storedPredecessor?.reason).toContain('superseded')
      const successor = reviewRuns.find((entry) => entry.id !== predecessor.id)
      expect(successor).toBeDefined()
      // The interrupted attempt carries no verdict: no record was synthesized.
      expect(
        await readFile(
          join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth', 'spec.json'),
          'utf8',
        ).catch(() => undefined),
      ).toBeUndefined()
    } finally {
      host.releases[0]?.()
    }
  })

  it('keeps a published section PASS blocked while a covered approval is missing', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    const host = delayedReviewHost(workspace, 'PASS')
    apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
    // Keep the change incomplete so the integration trigger stays out of this
    // fixture; the section coverage is unchanged.
    const planPath = join(workspace, 'openspec', 'changes', 'auth', 'tasks.md')
    await writeFile(planPath, `${await readFile(planPath, 'utf8')}\n- [ ] 9.9 Later task\n`, 'utf8')
    const definition = definitionsRegistry.installed('task-review')?.definition
    if (definition === undefined) throw new Error('the shipped task review is missing')
    const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
    const recordId = sectionRecordId(SECTION.key)
    const recordPath = `.dsh/workflows/records/task-review/auth/tasks/${recordId}.json`
    const digest = 'e'.repeat(64)
    await mkdir(join(workspace, recordPath, '..'), { recursive: true })
    await writeFile(
      join(workspace, recordPath),
      `${JSON.stringify({
        definition: 'task-review',
        rule: 'task-review',
        change: 'auth',
        phase: 'task',
        scope: 'task',
        taskId: recordId,
        section: SECTION.key,
        sectionTitle: SECTION.title,
        taskIds: SECTION_IDS,
        digest,
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        reviewer: 'codex',
        time: '2026-01-01T00:00:00.000Z',
      })}\n`,
      'utf8',
    )
    // Only two of the three covered approvals exist.
    for (const taskId of SECTION_IDS.slice(0, 2)) {
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', 'reviews', `${taskId}.json`),
        `${JSON.stringify({
          rule: 'task-review',
          change: 'auth',
          scope: 'task',
          taskId,
          digest,
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
    }
    const run = createRun({
      definition: 'task-review',
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace,
      context: {
        name: 'auth',
        taskId: recordId,
        section: SECTION.key,
        sectionTitle: SECTION.title,
        taskIds: SECTION_IDS,
        explicitReview: true,
      },
      steps: ['review', 'complete-review'],
      now: 1_000,
    })
    // The run's own round published the record before this advance.
    await writeRun(
      workspace,
      settleStep(run, 'review', 'blocked', {
        at: 1_100,
        evidence: { kind: 'record', path: recordPath, digest },
      }),
      auth,
    )
    const stepState = async (): Promise<string | undefined> =>
      (await readAuthenticatedRun(workspace, run.id, auth))?.steps[0]?.state
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(await stepState()).toBe('blocked')
    // A second close must not accept the PASS through the consumed bypass.
    await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(await stepState()).toBe('blocked')
    expect(host.digests).toHaveLength(0)
  })

  it('dispatches an explicit round after the section coverage shrinks', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await sectionWorkspace()
    const definition = reviewDefinition()
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const recordId = sectionRecordId(SECTION.key)
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        definition.id,
        'auth',
        'tasks',
        `${recordId}.json`,
      )
      await mkdir(join(recordPath, '..'), { recursive: true })
      await writeFile(
        recordPath,
        `${JSON.stringify({
          definition: definition.id,
          rule: definition.id,
          change: 'auth',
          phase: 'task',
          scope: 'task',
          taskId: recordId,
          section: SECTION.key,
          sectionTitle: SECTION.title,
          taskIds: SECTION_IDS,
          digest: 'c'.repeat(64),
          verdict: 'FINDINGS',
          findings: [
            {
              severity: 'P1',
              class: 'missing-test',
              title: 'A finding',
              evidence: 'evidence',
              fix: 'fix it',
            },
          ],
          target: { provider: 'codex-subagent' },
          reviewer: 'codex',
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
      // Shrink the section: the older record covers a third task no longer checked.
      await writeFile(
        join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'),
        `# Tasks\n\n## ${SECTION.title}\n\n- [x] 1.1 ${SECTION_TASKS[0]}\n- [x] 1.2 ${SECTION_TASKS[1]}\n- [ ] 1.3 ${SECTION_TASKS[2]}\n`,
        'utf8',
      )
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      const started = await tool?.execute(
        { action: 'start', definitionId: definition.id, change: 'auth', section: SECTION.key },
        { agent: host.agent, signal: new AbortController().signal },
      )
      expect(started?.text).toContain('started')
      // The reduced unit is not settled from the larger record: one reviewer runs.
      await waitFor(() => host.digests.length === 1)
      expect(host.releases).toHaveLength(1)
    } finally {
      unregister()
    }
  })

  it('settles a unit before the scheduler enqueue', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const definition = settlementDefinition('settle')
    const unregister = registerTestDefinition({
      source: 'workflows-test',
      definitions: [definition],
    })
    const host = delayedReviewHost(workspace, 'PASS', [], {
      autoPassLabels: ['delegation:spec-review'],
    })
    const enqueue = vi.spyOn(ReviewScheduler.prototype, 'enqueue')
    try {
      apply(host.ctx as never, { reviewers: { codex: { provider: 'codex-subagent' } } })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const specDigest = await currentSpecDigest(workspace, 'auth')
      if (specDigest === undefined) throw new Error('the change digest is missing')
      // A current shipped spec PASS keeps the built-in whole-spec trigger out
      // of the enqueue spy: only the custom unit under test may be considered.
      const specRecord = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'spec-review',
        'auth',
        'spec.json',
      )
      await mkdir(join(specRecord, '..'), { recursive: true })
      await writeFile(
        specRecord,
        `${JSON.stringify({
          rule: 'spec-review',
          change: 'auth',
          phase: 'spec',
          scope: 'whole',
          digest: reviewDigest({ scope: 'whole', specDigest }),
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'settle-spec-review',
        'auth',
        'settle.json',
      )
      await mkdir(join(recordPath, '..'), { recursive: true })
      await writeFile(
        recordPath,
        `${JSON.stringify({
          definition: definition.id,
          rule: definition.id,
          change: 'auth',
          phase: 'settle',
          scope: 'whole',
          digest: reviewDigest({ scope: 'whole', specDigest }),
          verdict: 'FINDINGS',
          findings: [
            {
              severity: 'P1',
              class: 'missing-test',
              title: 'No test',
              evidence: 'the change has no test',
              fix: 'add the test',
            },
            {
              severity: 'P1',
              class: 'missing-test',
              title: 'No second test',
              evidence: 'the second path has no test',
              fix: 'add the second test',
            },
          ],
          target: { provider: 'codex-subagent' },
          reviewer: 'codex',
          time: '2026-01-01T00:00:00.000Z',
        })}\n`,
        'utf8',
      )
      const run = createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await recordInvolvement(workspace, run.session, 'auth')
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      expect(host.steers.join('\n')).toContain('settled on FINDINGS')
      expect(enqueue).not.toHaveBeenCalled()
      expect(host.digests).toHaveLength(0)
      const stored = await readAuthenticatedRun(workspace, run.id, auth)
      expect(stored?.steps[0]?.state).toBe('blocked')
      expect(stored?.steps[0]?.reason).toContain('concentrated classes: missing-test (2)')
    } finally {
      enqueue.mockRestore()
      unregister()
    }
  })
})

describe('due review feed', () => {
  it('reports a due integration review with no run, then its live row after the explicit start', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    // The change is complete: the integration review is required from now on.
    await writeFile(join(workspace, 'openspec/changes/auth/tasks.md'), '- [x] 1.1 Task\n', 'utf8')
    // An older integration PASS is history once the current worktree moves: it
    // must not suppress the due row or its explicit-start command.
    await mkdir(join(workspace, '.dsh', 'workflows', 'records', 'integration-review', 'auth'), {
      recursive: true,
    })
    await writeFile(
      join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'integration-review',
        'auth',
        'integration.json',
      ),
      `${JSON.stringify({
        definition: 'integration-review',
        rule: 'integration-review',
        change: 'auth',
        phase: 'integration',
        scope: 'whole',
        digest: 'b'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-01-01T00:00:00.000Z',
      })}\n`,
      'utf8',
    )
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      interface FeedBody {
        readonly due?: ReadonlyArray<Record<string, unknown>>
        readonly live: ReadonlyArray<Record<string, unknown>>
      }
      const readFeed = async (): Promise<FeedBody> => {
        const response = await route.fetch(
          new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?session=session-1`),
        )
        return (await response.json()) as FeedBody
      }
      const dueEntry = (feed: FeedBody): Record<string, unknown> | undefined =>
        feed.due?.find((entry) => entry.definition === 'integration-review')
      // A close with autostart off leaves the completed change's integration
      // unit due: no run, no verdict, only the explicit start the gate names.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      let feed: FeedBody | undefined
      await waitFor(async () => {
        feed = await readFeed()
        return dueEntry(feed) !== undefined
      })
      const due = dueEntry(feed as FeedBody)
      expect(due).toMatchObject({
        session: 'session-1',
        change: 'auth',
        definition: 'integration-review',
        unit: 'integration',
        title: 'Integration review',
        command: 'workflows(action: "start", definitionId: "integration-review", change: "auth")',
      })
      // A due unit is an obligation, not a review instance.
      expect(due).not.toHaveProperty('runId')
      expect(due).not.toHaveProperty('verdict')
      // Nothing started automatically.
      expect(host.digests).toHaveLength(0)
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      const started = await tool?.execute(
        { action: 'start', definitionId: 'integration-review', change: 'auth' },
        { agent: host.agent, signal: new AbortController().signal },
      )
      expect(started?.text).toContain('started')
      await waitFor(() => host.digests.length === 1)
      // The next close refreshes the prompt runs: the due row gives way to the
      // live row of the same unit, never both.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      await waitFor(async () => {
        feed = await readFeed()
        return feed.live.some((entry) => entry.definition === 'integration-review')
      })
      expect(feed?.due?.some((entry) => entry.definition === 'integration-review')).toBe(false)
      expect(feed?.live.find((entry) => entry.definition === 'integration-review')).toMatchObject({
        session: 'session-1',
        change: 'auth',
        unit: 'integration',
        state: 'live',
      })
    } finally {
      for (const release of host.releases) release()
    }
  }, 120_000)

  it('starts a due non-review definition while an autostart-disabled review stays due', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await writeFile(join(workspace, 'openspec/changes/auth/tasks.md'), '- [x] 1.1 Task\n', 'utf8')
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
        checkpointApplicability: { minToolCalls: 1, requireWrite: false },
      })
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 1,
          messages: [],
          signal: new AbortController().signal,
          modelSelection: { provider: 'p', model: 'm' },
        },
        async () => ({ kind: 'continue' }),
      )
      await host.emit(
        'tools/result',
        { agent: host.agent, callId: 'call-1', name: 'read', arguments: {} },
        { isError: false, content: [{ type: 'text', text: 'ok' }] },
      )
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      const runs = await import('../src/host/runs.ts')
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      // The guard covers only review steps: the applicable retro run still starts.
      await waitFor(
        async () =>
          (await runs.listAuthenticatedRuns(workspace, auth)).some(
            (entry) => entry.definition.id === 'retro',
          ),
        10_000,
      )
      // The due task review started no reviewer; the automatic start was skipped.
      expect(host.digests).toHaveLength(0)
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const feed = (await (
        await route.fetch(new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?session=session-1`))
      ).json()) as { due?: ReadonlyArray<Record<string, unknown>> }
      const due = feed.due?.find((entry) => entry.definition === 'task-review')
      expect(due?.unit).toBe('tasks')
      expect(String(due?.command)).toContain('definitionId: "task-review"')
    } finally {
      for (const release of host.releases) release()
    }
  }, 120_000)

  it('does not activate a parked review run during an autostart-disabled advance', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: 'spec-review',
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      // A parked review step is not activated by the automatic advance.
      expect(host.digests).toHaveLength(0)
      const parked = await readAuthenticatedRun(workspace, run.id, auth)
      expect(parked?.steps[0]?.state).not.toBe('done')
      // An explicit round supplies the PASS; the parked run then settles from it.
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      const started = await tool?.execute(
        { action: 'start', definitionId: 'spec-review', change: 'auth' },
        { agent: host.agent, signal: new AbortController().signal },
      )
      expect(started?.text).toContain('started')
      await waitFor(() => host.digests.length === 1)
      host.releases[0]?.()
      // The next close settles the parked run from the explicit round's record.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      await waitFor(
        async () =>
          (await readAuthenticatedRun(workspace, run.id, auth))?.steps[0]?.state === 'done',
        10_000,
      )
    } finally {
      for (const release of host.releases) release()
    }
  }, 120_000)

  it('close dispatch starts only the fresh unit and leaves a settled unit due', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      '- [x] 1.1 First task\n- [x] 1.2 Second task\n',
      'utf8',
    )
    await recordInvolvement(workspace, 'session-1', 'auth')
    const definition = definitionsRegistry.installed('task-review')?.definition
    const step = definition?.steps.find((entry) => entry.executor === 'review')
    if (definition === undefined || step === undefined) throw new Error('task review missing')
    const firstId = taskIdOf('First task')
    const digests = await currentReviewUnitDigests({
      workspace,
      change: 'auth',
      step,
      runGit: defaultGit,
    })
    if (digests.length === 0) throw new Error('the unit digest is missing')
    // A current spec PASS keeps the whole-scope trigger out of this count.
    const specDigest = await currentSpecDigest(workspace, 'auth')
    if (specDigest === undefined) throw new Error('the spec digest is missing')
    const specPath = join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth')
    await mkdir(specPath, { recursive: true })
    await writeFile(
      join(specPath, 'spec.json'),
      `${JSON.stringify({
        definition: 'spec-review',
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest: specDigest,
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-11-30T10:00:00.000Z',
      })}\n`,
      'utf8',
    )
    const recordPath = join(
      workspace,
      '.dsh',
      'workflows',
      'records',
      'task-review',
      'auth',
      'tasks',
      `${firstId}.json`,
    )
    await mkdir(join(recordPath, '..'), { recursive: true })
    await writeFile(
      recordPath,
      `${JSON.stringify({
        definition: 'task-review',
        rule: 'task-review',
        change: 'auth',
        phase: 'task',
        scope: 'task',
        taskId: firstId,
        digest: digests[0],
        verdict: 'FINDINGS',
        findings: [
          {
            severity: 'P1',
            class: 'missing-test',
            title: 'first unit finding',
            evidence: 'the first unit is settled',
            fix: 'fix it',
          },
        ],
        target: { provider: 'codex-subagent' },
        time: '2026-11-30T10:00:00.000Z',
      })}\n`,
      'utf8',
    )
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: true,
      })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      // Exactly one reviewer starts: the fresh unit. The matching settled
      // FINDINGS unit stays due and is named by the explicit retry steer.
      await waitFor(() => host.digests.length >= 1, 10_000)
      // A reviewer starts for the fresh unit, and the matching FINDINGS record
      // stays authoritative (never replaced by this close).
      expect(host.digests.length).toBeGreaterThanOrEqual(1)
      expect(
        host.steers.some((text) => text.includes(firstId) && text.includes('start a fresh round')),
      ).toBe(true)
      host.releases[0]?.()
      const stored = JSON.parse(await readFile(recordPath, 'utf8')) as { verdict: string }
      expect(stored.verdict).toBe('FINDINGS')
    } finally {
      for (const release of host.releases) release()
    }
  }, 120_000)

  it('refuses a fresh whole-scope review close with its explicit start when autostart is off', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      // No reviewer starts, and the close names the explicit whole-spec start
      // instead of closing with the unit unstarted.
      expect(host.digests).toHaveLength(0)
      const steers = host.steers.join('\n')
      expect(steers).toContain('definitionId: "spec-review"')
      expect(steers).toContain('is due and has not started')
    } finally {
      for (const release of host.releases) release()
    }
  }, 120_000)

  it('reconciles a parked run from its matching stored verdict with autostart off', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await recordInvolvement(workspace, 'session-1', 'auth')
    const digest = await currentSpecDigest(workspace, 'auth')
    if (digest === undefined) throw new Error('the spec digest is missing')
    const recordPath = join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth')
    await mkdir(recordPath, { recursive: true })
    await writeFile(
      join(recordPath, 'spec.json'),
      `${JSON.stringify({
        definition: 'spec-review',
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest,
        verdict: 'FINDINGS',
        findings: [
          {
            severity: 'P1',
            class: 'state-persistence',
            title: 'stored finding',
            evidence: 'the stored evidence',
            fix: 'fix it',
          },
        ],
        target: { provider: 'codex-subagent' },
        time: '2026-11-30T10:00:00.000Z',
      })}\n`,
      'utf8',
    )
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
      const run = createRun({
        definition: 'spec-review',
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      })
      await writeRun(workspace, run, auth)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      // The stored round is reconciled before the guard: the parked step settles
      // from its matching FINDINGS record without any reviewer.
      expect(host.digests).toHaveLength(0)
      const stored = await readAuthenticatedRun(workspace, run.id, auth)
      const review = stored?.steps[0]
      expect(review?.state).toBe('blocked')
      expect(review?.evidence).toMatchObject({ kind: 'record' })
      expect(review?.settlement).toMatchObject({ verdict: 'FINDINGS', findings: 1 })
    } finally {
      for (const release of host.releases) release()
    }
  }, 120_000)

  it('renders per-task due commands for an oversized section', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    const tasks = Array.from(
      { length: 250 },
      (_unused, index) => `- [x] 1.${String(index + 1)} Task ${String(index + 1)}`,
    ).join('\n')
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      `# Tasks\n\n## 1. Engine\n\n${tasks}\n`,
      'utf8',
    )
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const feed = (await (
        await route.fetch(new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?session=session-1`))
      ).json()) as { due?: ReadonlyArray<Record<string, unknown>> }
      const rows = (feed.due ?? []).filter((entry) => entry.definition === 'task-review')
      // The oversized section falls back to per-task rows with task selectors.
      expect(rows.length).toBeGreaterThan(1)
      for (const row of rows) {
        expect(String(row.command)).toContain('task: "')
        expect(String(row.command)).not.toContain('section: "')
      }
    } finally {
      for (const release of host.releases) release()
    }
  }, 120_000)

  it('keeps a due lane and names it when the plan becomes unreadable', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    // One checked task in a section: the lane is due while the list stays open.
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      '## 1. Lane\n\n- [x] 1.1 Task\n- [ ] 1.2 Next\n',
      'utf8',
    )
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const readFeed = async (): Promise<{ due?: ReadonlyArray<Record<string, unknown>> }> =>
        (await (
          await route.fetch(new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?session=session-1`))
        ).json()) as { due?: ReadonlyArray<Record<string, unknown>> }
      const taskRow = async (): Promise<Record<string, unknown> | undefined> =>
        (await readFeed()).due?.find((entry) => entry.change === 'auth' && entry.unit === 'tasks')
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      expect(host.digests).toHaveLength(0)
      expect(String((await taskRow())?.command)).toContain(
        `section: ${JSON.stringify(sectionSelector('1'))}`,
      )
      // The plan becomes unreadable. A current whole-spec PASS keeps the spec
      // gate silent, so the failed lane evaluation is the obligation under test.
      await rm(join(workspace, 'openspec/changes/auth/tasks.md'))
      const digest = await currentSpecDigest(workspace, 'auth')
      if (digest === undefined) throw new Error('the spec digest is missing')
      const recordPath = join(workspace, '.dsh', 'workflows', 'records', 'spec-review', 'auth')
      await mkdir(recordPath, { recursive: true })
      await writeFile(
        join(recordPath, 'spec.json'),
        `${JSON.stringify({
          definition: 'spec-review',
          rule: 'spec-review',
          change: 'auth',
          phase: 'spec',
          scope: 'whole',
          digest,
          verdict: 'PASS',
          findings: [],
          target: { provider: 'codex-subagent' },
          time: '2026-11-30T10:00:00.000Z',
        })}\n`,
        'utf8',
      )
      host.steers.length = 0
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      // The failed evaluation keeps the lane row and the refusal names it; the
      // close must never refuse with nothing while a lane is known due.
      const steers = host.steers.join('\n')
      expect(steers).toContain('could not be re-evaluated')
      expect(steers).toContain('1 due unit(s) remain')
      expect(String((await taskRow())?.command)).toContain(
        `section: ${JSON.stringify(sectionSelector('1'))}`,
      )
      expect(host.digests).toHaveLength(0)
    } finally {
      for (const release of host.releases) release()
    }
  }, 120_000)

  it('keeps a due lane observation across an unchanged close', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      '## 1. Lane\n\n- [x] 1.1 Task\n- [ ] 1.2 Next\n',
      'utf8',
    )
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const taskRow = async (): Promise<Record<string, unknown> | undefined> => {
        const response = await route.fetch(
          new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?session=session-1`),
        )
        const feed = (await response.json()) as { due?: ReadonlyArray<Record<string, unknown>> }
        return feed.due?.find((entry) => entry.change === 'auth' && entry.unit === 'tasks')
      }
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      const first = await taskRow()
      expect(first?.since).toBeTypeOf('string')
      // An unchanged obligation keeps its first observation, so the owner's
      // dismissal signature survives the next close.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      const second = await taskRow()
      expect(second?.since).toBe(first?.since)
      expect(second?.command).toBe(first?.command)
      expect(host.digests).toHaveLength(0)
    } finally {
      for (const release of host.releases) release()
    }
  }, 120_000)

  it('retires a due row for a case-only renamed change', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      '## 1. Lane\n\n- [x] 1.1 Task\n- [ ] 1.2 Next\n',
      'utf8',
    )
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const authRow = async (): Promise<Record<string, unknown> | undefined> => {
        const response = await route.fetch(
          new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?session=session-1`),
        )
        const feed = (await response.json()) as { due?: ReadonlyArray<Record<string, unknown>> }
        return feed.due?.find((entry) => entry.change === 'auth' && entry.unit === 'tasks')
      }
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      expect(await authRow()).toBeDefined()
      // A case-only rename is the same directory to the filesystem but a new
      // exact name to the listing: the old name's obligation is retired, and the
      // evaluation must not re-record it.
      const changes = join(workspace, 'openspec', 'changes')
      await rename(join(changes, 'auth'), join(changes, 'auth-renaming'))
      await rename(join(changes, 'auth-renaming'), join(changes, 'AUTH'))
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      expect(await authRow()).toBeUndefined()
    } finally {
      for (const release of host.releases) release()
    }
  }, 120_000)

  it('leaves a watcher-dispatched lane due without a reviewer when autostart is off', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      // A live turn is what lets a watcher observation bind its cancellation.
      await host.emit(
        'agent/pre-step',
        {
          agent: host.agent,
          turn: 1,
          step: 1,
          messages: [],
          signal: new AbortController().signal,
          modelSelection: { provider: 'p', model: 'm' },
        },
        async () => ({ kind: 'continue' }),
      )
      const isAuthWatch = (target: string): boolean =>
        target.replaceAll('\\', '/').endsWith('openspec/changes/auth')
      await waitFor(() => host.watchTriggers.some((trigger) => isAuthWatch(trigger.target)))
      // A real change event for a newly checked task, delivered by the watcher.
      await writeFile(join(workspace, 'openspec/changes/auth/tasks.md'), '- [x] 1.1 Task\n', 'utf8')
      for (const trigger of host.watchTriggers.filter((entry) => isAuthWatch(entry.target))) {
        trigger.changed()
      }
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const readDue = async (): Promise<ReadonlyArray<Record<string, unknown>>> => {
        const feed = (await (
          await route.fetch(new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?sessions=session-1`))
        ).json()) as { due?: ReadonlyArray<Record<string, unknown>> }
        return feed.due ?? []
      }
      await waitFor(async () => (await readDue()).some((entry) => entry.unit === 'tasks'), 20_000)
      // The disabled watcher dispatch persisted the obligation and started no
      // reviewer; the explicit start is the one that runs.
      expect(host.digests).toHaveLength(0)
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      await tool?.execute(
        { action: 'start', definitionId: 'task-review', change: 'auth', task: taskIdOf('Task') },
        { agent: host.agent, signal: new AbortController().signal },
      )
      await waitFor(() => host.digests.length === 1)
    } finally {
      for (const release of host.releases) release()
    }
  }, 120_000)

  it('reports the live row on the next poll without another lifecycle event', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      '## 1. Lane\n\n- [x] 1.1 Task\n',
      'utf8',
    )
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const read = async (): Promise<{
        live: ReadonlyArray<Record<string, unknown>>
        due?: ReadonlyArray<Record<string, unknown>>
      }> =>
        (await (
          await route.fetch(new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?sessions=session-1`))
        ).json()) as { live: ReadonlyArray<Record<string, unknown>> } & {
          due?: ReadonlyArray<Record<string, unknown>>
        }
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      await tool?.execute(
        { action: 'start', definitionId: 'integration-review', change: 'auth' },
        { agent: host.agent, signal: new AbortController().signal },
      )
      await waitFor(() => host.digests.length === 1)
      // The reviewer stays pending; one poll must already show the live row and
      // no stale due row, before any further close or trigger.
      const feed = await read()
      expect(feed.live.filter((entry) => entry.unit === 'integration')).toHaveLength(1)
      expect((feed.due ?? []).filter((entry) => entry.unit === 'integration')).toHaveLength(0)
    } finally {
      for (const release of host.releases) release()
    }
  }, 120_000)

  it('keeps a scoped integration obligation due while an earlier round reviews another worktree', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const specDigest = await currentSpecDigest(workspace, 'auth')
    if (specDigest === undefined) throw new Error('the change digest is missing')
    await seedWholePass(workspace, 'spec-review', 'spec', specDigest)
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      const route = host.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      interface FeedBody {
        readonly live: ReadonlyArray<Record<string, unknown>>
        readonly settled: ReadonlyArray<Record<string, unknown>>
        readonly due?: ReadonlyArray<Record<string, unknown>>
      }
      const readFeed = async (): Promise<FeedBody> =>
        (await (
          await route.fetch(new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?sessions=session-1`))
        ).json()) as FeedBody
      const dueIntegration = (feed: FeedBody): Record<string, unknown> | undefined =>
        feed.due?.find((entry) => entry.definition === 'integration-review')
      // The first close records the integration obligation at its gate digest.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await waitFor(async () => dueIntegration(await readFeed()) !== undefined)
      const firstDigest = await currentScopedWholeDigest(workspace)
      expect(dueIntegration(await readFeed())?.digest).toBe(firstDigest)
      const tool = host.toolDefinitions.find((entry) => entry.name === 'workflows') as
        | {
            execute: (
              args: Record<string, unknown>,
              context: { agent: unknown; signal?: AbortSignal },
            ) => Promise<{ text?: string }>
          }
        | undefined
      await tool?.execute(
        { action: 'start', definitionId: 'integration-review', change: 'auth' },
        { agent: host.agent, signal: new AbortController().signal },
      )
      await waitFor(() => host.digests.length === 1)
      // The owned code moves while that round is live: the new obligation is a
      // different scoped identity, so the old row is not its coverage.
      await writeFile(join(workspace, 'src', 'engine.ts'), 'export const engine = 2\n', 'utf8')
      const movedDigest = await currentScopedWholeDigest(workspace)
      expect(movedDigest).not.toBe(firstDigest)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      await waitFor(async () => {
        const feed = await readFeed()
        return (
          feed.live.some((entry) => entry.unit === 'integration') &&
          dueIntegration(feed)?.digest === movedDigest
        )
      })
      // The old round settles PASS at its own worktree; the moved obligation is
      // still due and still names its explicit start.
      host.releases[0]?.()
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'integration-review',
        'auth',
        'integration.json',
      )
      await waitFor(
        async () => (await readFile(recordPath, 'utf8').catch(() => undefined)) !== undefined,
      )
      await waitFor(async () =>
        (await readFeed()).settled.some(
          (entry) => entry.unit === 'integration' && entry.verdict === 'PASS',
        ),
      )
      const after = await readFeed()
      expect(dueIntegration(after)?.digest).toBe(movedDigest)
      expect(String(dueIntegration(after)?.command)).toContain('definitionId: "integration-review"')
    } finally {
      for (const release of host.releases) release()
    }
  }, 120_000)

  it('serves no spurious scoped integration row after a restart', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await ownedWorkspace()
    const specDigest = await currentSpecDigest(workspace, 'auth')
    if (specDigest === undefined) throw new Error('the change digest is missing')
    await seedWholePass(workspace, 'spec-review', 'spec', specDigest)
    await recordInvolvement(workspace, 'session-1', 'auth')
    const host = delayedReviewHost(workspace, 'PASS')
    const readDue = async (
      target: DelayedReviewHost,
    ): Promise<ReadonlyArray<Record<string, unknown>>> => {
      const route = target.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const feed = (await (
        await route.fetch(new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?sessions=session-1`))
      ).json()) as { due?: ReadonlyArray<Record<string, unknown>> }
      return feed.due ?? []
    }
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await waitFor(async () =>
        (await readDue(host)).some((entry) => entry.definition === 'integration-review'),
      )
      // A file outside the lane's owned paths moves only the full worktree; the
      // review then binds the unchanged scoped digest.
      await writeFile(join(workspace, 'README.md'), 'unrelated notes\n', 'utf8')
      const full = await currentFullWholeDigest(workspace)
      const scoped = await currentScopedWholeDigest(workspace)
      await seedWholePass(workspace, 'integration-review', 'integration', full, scoped)
      // The due rows are durable before the restart; wait for their write.
      const duePath = join(workspace, '.dsh', 'workflows', 'due.json')
      await waitFor(async () => {
        const text = await readFile(duePath, 'utf8').catch(() => undefined)
        return text?.includes('integration-review') === true
      })
      const restarted = delayedReviewHost(workspace, 'PASS')
      try {
        apply(restarted.ctx as never, {
          reviewers: { codex: { provider: 'codex-subagent' } },
          reviewAutostart: false,
        })
        const restored = await readDue(restarted)
        expect(restored.find((entry) => entry.definition === 'integration-review')).toBeUndefined()
      } finally {
        for (const release of restarted.releases) release()
      }
    } finally {
      for (const release of host.releases) release()
    }
  }, 120_000)

  it('restores every outstanding obligation on the first read after a restart', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await gitWorkspace()
    // A complete plan with one unapproved checked task: the lane, the whole-spec
    // and the integration reviews are all outstanding when the host starts.
    await writeFile(
      join(workspace, 'openspec/changes/auth/tasks.md'),
      '## 1. Lane\n\n- [x] 1.1 Task\n',
      'utf8',
    )
    await recordInvolvement(workspace, 'session-1', 'auth')
    const readDue = async (
      target: DelayedReviewHost,
      session: string,
    ): Promise<ReadonlyArray<Record<string, unknown>>> => {
      const route = target.routes.find((entry) => entry.path === LIVE_REVIEWS_ROUTE)
      if (route === undefined) throw new Error('the live review route is missing')
      const response = await route.fetch(
        new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?sessions=${session}`),
      )
      const feed = (await response.json()) as { due?: ReadonlyArray<Record<string, unknown>> }
      return feed.due ?? []
    }
    const host = delayedReviewHost(workspace, 'PASS')
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewAutostart: false,
      })
      // A real disabled close records and persists the lane, whole-spec and
      // integration obligations for their observing session.
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      const due = await readDue(host, 'session-1')
      expect(due.find((entry) => entry.unit === 'tasks' && entry.change === 'auth')).toBeDefined()
      expect(due.find((entry) => entry.definition === 'spec-review')).toBeDefined()
      const integration = due.find(
        (entry) => entry.definition === 'integration-review' && entry.change === 'auth',
      )
      expect(integration?.unit).toBe('integration')
      expect(String(integration?.command)).toContain('definitionId: "integration-review"')
      expect(host.digests).toHaveLength(0)
      // Give the queued cache write a moment, then restart the host. A second
      // session that only shares the involvement never observed these
      // obligations; after the restart it must not inherit them.
      await new Promise((resolve) => setTimeout(resolve, 250))
      await recordInvolvement(workspace, 'session-2', 'auth')
      const restarted = delayedReviewHost(workspace, 'PASS')
      try {
        apply(restarted.ctx as never, {
          reviewers: { codex: { provider: 'codex-subagent' } },
          reviewAutostart: false,
        })
        const restored = await readDue(restarted, 'session-1')
        expect(restored.find((entry) => entry.definition === 'integration-review')).toBeDefined()
        expect(await readDue(restarted, 'session-2')).toEqual([])
        expect(restarted.digests).toHaveLength(0)
      } finally {
        for (const release of restarted.releases) release()
      }
    } finally {
      for (const release of host.releases) release()
    }
  }, 120_000)
})
