import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../src/host/index.ts'
import {
  linkedWorktreeRoot,
  markLaneRootLive,
  releaseLaneRoot,
  reserveLaneRoot,
} from '../src/host/lane-roots.ts'
import { adHocLaneFingerprint } from '../src/host/lanes.ts'
import { missingWorkerLanes, parallelPlan } from '../src/host/parity.ts'
import fixture from './fixtures/lane-conformance.json' with { type: 'json' }

/**
 * The shared valid-lane fixture. This suite asks the workflows checkpoint
 * predicate and the shipped per-lane worker check; the goal-continuity suite
 * asks `computesParallel` about the same document, so a drift in either
 * predicate fails at least one suite in the combined run. The fixture holds
 * only valid checkpoint lanes: malformed input rejection belongs to the
 * checkpoint tool suite and the plan-level fail-open belongs to the `tasks.md`
 * gate suite.
 */

interface FixtureLane {
  readonly id: string
  readonly owner: string
  readonly scope: readonly string[]
  readonly state: string
  readonly blockedBy?: readonly string[]
  readonly mode?: 'read' | 'write'
}

interface FixtureCase {
  readonly name: string
  readonly lanes: readonly FixtureLane[]
  readonly parallel: boolean
}

interface RootCase {
  readonly name: string
  readonly lanes: readonly {
    readonly id: string
    readonly mode: 'read' | 'write'
    readonly cwd: string
  }[]
  readonly expected: Readonly<Record<string, 'share' | 'distinct' | 'reject'>>
}

const cases = (fixture as { readonly cases: readonly FixtureCase[] }).cases
const rootCases = (fixture as unknown as { readonly roots: readonly RootCase[] }).roots
const workspace = (fixture as { readonly workspace: string }).workspace

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(async (cleanup) => cleanup()))
})

/** A real repository with one sibling linked worktree for the root cases. */
async function worktreeFixture(): Promise<{ repo: string; sibling: string }> {
  const parent = await mkdtemp(join(tmpdir(), 'lane-roots-'))
  cleanups.push(async () => {
    await rm(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  const repo = join(parent, 'LaneTests', 'repo')
  await mkdir(repo, { recursive: true })
  await writeFile(join(repo, '.gitignore'), '.dsh/\n', 'utf8')
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'lane-fixture')
  git('config', 'user.email', 'lane-fixture@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  git('worktree', 'add', '../wt-write-a', '-b', 'wt-write-a')
  await mkdir(join(parent, 'LaneTests', 'wt-write-a', 'src'), { recursive: true })
  return { repo, sibling: join(parent, 'LaneTests', 'wt-write-a') }
}

/**
 * The minimal host the lane root guard needs: the agent's workspace, the
 * session directory, and both event buses. The workflows definition engine is
 * inert without its optional services.
 */
function readerGuardHost(repo: string) {
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const agentListeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const effects: Array<() => void> = []
  const register = (
    target: Map<string, Array<(...args: unknown[]) => unknown>>,
    name: string,
    listener: (...args: unknown[]) => unknown,
  ): (() => void) => {
    const list = target.get(name) ?? []
    list.push(listener)
    target.set(name, list)
    return () => undefined
  }
  const agent = {
    id: 'session-1',
    session: { id: 'session-1', header: { origin: 'root' as const, cwd: repo } },
    status: 'idle',
    ctx: {
      on: (name: string, listener: (...args: unknown[]) => unknown) =>
        register(agentListeners, name, listener),
    },
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') return { get: () => agent, list: () => [agent] }
      if (name === 'workingDirectory') return { get: () => repo }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => undefined,
        }
      }
      if (name === 'connection') {
        return { fetch: { register: () => () => undefined } }
      }
      return undefined
    },
    on(name: string, listener: (...args: unknown[]) => unknown): () => void {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => undefined
    },
    effect(callback: () => (() => void) | void): () => void {
      const cleanup = callback()
      if (typeof cleanup === 'function') effects.push(cleanup)
      return () => undefined
    },
  }
  apply(ctx as never)
  cleanups.push(async () => {
    for (const cleanup of effects.splice(0)) {
      try {
        cleanup()
      } catch {
        // A cleanup failure must not mask the assertion.
      }
    }
  })
  const emitAgent = async (name: string, info: Record<string, unknown>): Promise<void> => {
    for (const listener of agentListeners.get(name) ?? []) await listener(info)
  }
  const preExecuteArgs = async (
    args: Record<string, unknown>,
    callId: string,
  ): Promise<unknown> => {
    let result: unknown
    for (const listener of listeners.get('tools/pre-execute') ?? []) {
      result = await listener({ agent, callId, name: 'subagent', arguments: args }, async () => ({
        kind: 'continue',
      }))
    }
    return result
  }
  const preExecute = async (description: string, callId: string, cwd = '.'): Promise<unknown> =>
    preExecuteArgs({ description, cwd }, callId)
  return {
    agent,
    preExecute,
    preExecuteArgs,
    async start(description: string, callId: string, cwd = '.'): Promise<unknown> {
      const decision = await preExecute(description, callId, cwd)
      await emitAgent('subagent/start', {
        runId: `run-${callId}`,
        provider: 'spawn',
        id: `child-${callId}`,
        local: true,
      })
      return decision
    },
  }
}

describe('the shared lane conformance fixture', () => {
  it('holds only valid checkpoint lanes and never a malformed or plan-level case', () => {
    expect(cases.length).toBeGreaterThan(0)
    for (const entry of cases) {
      expect(entry.lanes.length).toBeGreaterThan(0)
      for (const lane of entry.lanes) {
        expect(lane.id).not.toBe('')
        expect(lane.owner).not.toBe('')
        expect(lane.scope.length).toBeGreaterThan(0)
        expect(lane.scope.every((scope) => scope.trim() !== '')).toBe(true)
        expect(['running', 'blocked', 'done']).toContain(lane.state)
        if (lane.mode !== undefined) expect(['read', 'write']).toContain(lane.mode)
      }
    }
  })

  it('agrees with the workflows checkpoint predicate and per-lane worker check on every case', () => {
    for (const entry of cases) {
      const record = { outcome: 'continue', lanes: entry.lanes }
      expect(parallelPlan(record, workspace), `${entry.name}: parallelPlan`).toBe(entry.parallel)
      if (entry.parallel) {
        expect(
          missingWorkerLanes(record, workspace, [], 'checkpoint-1-aaaaaaaa').length,
          `${entry.name}: missingWorkerLanes`,
        ).toBeGreaterThan(0)
      } else {
        expect(
          missingWorkerLanes(record, workspace, [], 'checkpoint-1-aaaaaaaa'),
          `${entry.name}: missingWorkerLanes`,
        ).toEqual([])
      }
    }
  })

  it('admits both fixture readers on the shared lead root through the worker guard', async () => {
    const { repo } = await worktreeFixture()
    const readers = rootCases.find((entry) =>
      entry.lanes.every((lane) => lane.mode === 'read' && entry.expected[lane.id] === 'share'),
    )
    expect(readers?.lanes).toHaveLength(2)
    const checkpoint = 'checkpoint-1-aaaaaaaa'
    const session = 'session-1'
    const lanes = (readers?.lanes ?? []).map((lane) => ({
      id: lane.id,
      owner: `owner-${lane.id}`,
      scope: [`docs/${lane.id}.md`],
      state: 'running',
      mode: 'read' as const,
    }))
    const directory = join(
      repo,
      '.dsh',
      'work-checkpoints',
      createHash('sha256').update(session).digest('hex').slice(0, 16),
    )
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, '1.json'),
      JSON.stringify({
        checkpoint,
        lanes,
        laneFingerprints: lanes.map((lane) => ({
          id: lane.id,
          fingerprint: adHocLaneFingerprint({
            id: lane.id,
            owner: lane.owner,
            scope: lane.scope,
            mode: lane.mode,
          }),
        })),
      }),
      'utf8',
    )
    const host = readerGuardHost(repo)
    const [first, second] = lanes
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    const firstDecision = await host.start(
      `checkpoint-lane: ${checkpoint}/${first?.id ?? ''}. Take ${first?.id ?? ''}.`,
      `call-${first?.id ?? ''}`,
      readers?.lanes[0]?.cwd ?? '.',
    )
    expect(
      (firstDecision as { kind?: string }).kind,
      `${first?.id ?? ''} must be admitted on the shared lead root`,
    ).toBe('continue')
    // The first reader is now live; the second must still be admitted.
    const secondDecision = await host.preExecute(
      `checkpoint-lane: ${checkpoint}/${second?.id ?? ''}. Take ${second?.id ?? ''}.`,
      `call-${second?.id ?? ''}`,
      readers?.lanes[1]?.cwd ?? '.',
    )
    expect(
      (secondDecision as { kind?: string }).kind,
      `${second?.id ?? ''} must be admitted beside a live reader`,
    ).toBe('continue')
  })

  it('exercises the writer and rejected-root decisions on real worktrees', async () => {
    const { repo, sibling } = await worktreeFixture()
    const canonicalSibling = (await realpath(sibling)).replaceAll('\\', '/')
    const expectedRoot =
      process.platform === 'win32' ? canonicalSibling.toLowerCase() : canonicalSibling
    for (const entry of rootCases) {
      for (const lane of entry.lanes) {
        if (lane.mode === 'read') continue
        const expected = entry.expected[lane.id]
        const checked = await linkedWorktreeRoot(repo, lane.cwd)
        if (expected === 'distinct') {
          expect(checked, `${entry.name}/${lane.id}`).toHaveProperty('root')
          if ('root' in checked) expect(checked.root).toBe(expectedRoot)
        } else {
          expect(checked, `${entry.name}/${lane.id}`).toHaveProperty('reason')
        }
      }
    }
  })

  it('denies a tagged write start that supplies only workdir', async () => {
    const { repo, sibling } = await worktreeFixture()
    const change = join(repo, 'openspec', 'changes', 'demo')
    await mkdir(change, { recursive: true })
    await writeFile(
      join(change, 'tasks.md'),
      '# Tasks\n\n## 1. Write the file `src/a.ts`\n\n- [ ] 1.1 Do it\n',
      'utf8',
    )
    const host = readerGuardHost(repo)
    // The installed subagent tool forwards only cwd. A workdir-only call would
    // reserve the sibling while the child inherits the lead checkout.
    const decision = await host.preExecuteArgs(
      { description: 'lane-tag: demo#1. Take the write lane.', workdir: sibling },
      'call-workdir-only',
    )
    expect((decision as { kind?: string }).kind).toBe('deny')
    expect((decision as { reason?: string }).reason).toContain('needs a cwd')
  })

  it('denies a duplicate lane tag on the lead root before dispatch', async () => {
    const { repo } = await worktreeFixture()
    const change = join(repo, 'openspec', 'changes', 'demo')
    await mkdir(change, { recursive: true })
    await writeFile(
      join(change, 'tasks.md'),
      '# Tasks\n\n## 1. Write the file `src/a.ts`\n\n- [ ] 1.1 Do it\n',
      'utf8',
    )
    const host = readerGuardHost(repo)
    const decision = await host.preExecute(
      'lane-tag: demo#1. lane-tag: demo#1. Take the write lane.',
      'call-duplicate-tag',
      '.',
    )
    expect((decision as { kind?: string }).kind).toBe('deny')
    expect((decision as { reason?: string }).reason).toContain(
      'may carry exactly one lane tag',
    )
  })

  it('marks only the matching session live and keeps the other reservation pending', async () => {
    const { repo } = await worktreeFixture()
    const rootA = join(repo, '..', 'reserved-a')
    const rootB = join(repo, '..', 'reserved-b')
    expect(
      (
        await reserveLaneRoot(repo, {
          root: rootA,
          callId: 'shared-call',
          laneKey: 'lane-a',
          session: 'session-1',
        })
      ).ok,
    ).toBe(true)
    expect(
      (
        await reserveLaneRoot(repo, {
          root: rootB,
          callId: 'shared-call',
          laneKey: 'lane-b',
          session: 'session-2',
        })
      ).ok,
    ).toBe(true)
    await markLaneRootLive(repo, 'shared-call', 'child-1', 'session-1')
    const store = JSON.parse(
      await readFile(join(repo, '.git', '.dsh', 'lane-roots.json'), 'utf8'),
    ) as {
      reservations: Array<{
        session: string
        status: string
        child?: string
        root: string
      }>
    }
    const first = store.reservations.find((entry) => entry.session === 'session-1')
    const second = store.reservations.find((entry) => entry.session === 'session-2')
    expect(first).toMatchObject({ status: 'live', child: 'child-1' })
    // The same call id in another session must keep its own root and pending
    // state instead of borrowing the first session's child.
    expect(second).toMatchObject({ status: 'pending', root: rootB })
    expect(second?.child).toBeUndefined()
  })

  it('retires a migrated legacy store so a release is not re-imported', async () => {
    const { repo, sibling } = await worktreeFixture()
    const legacyPath = join(sibling, '.dsh', 'lane-roots.json')
    await mkdir(join(sibling, '.dsh'), { recursive: true })
    await writeFile(
      legacyPath,
      JSON.stringify({
        version: 1,
        reservations: [
          {
            root: join(repo, '..', 'legacy-root'),
            callId: 'legacy-call',
            laneKey: 'legacy-lane',
            session: 'legacy-session',
            status: 'pending',
            at: 1,
            updatedAt: 1,
          },
        ],
      }),
      'utf8',
    )
    // The first transaction imports the legacy row and retires its file.
    expect(
      (
        await reserveLaneRoot(repo, {
          root: join(repo, '..', 'new-root'),
          callId: 'new-call',
          laneKey: 'new-lane',
          session: 'new-session',
        })
      ).ok,
    ).toBe(true)
    await expect(readFile(legacyPath)).rejects.toThrow()
    // A release in a later transaction cannot be undone by a stale legacy copy.
    await releaseLaneRoot(repo, 'legacy-call', 'legacy-session')
    expect(
      (
        await reserveLaneRoot(repo, {
          root: join(repo, '..', 'legacy-root'),
          callId: 'reuse-call',
          laneKey: 'reuse-lane',
          session: 'reuse-session',
        })
      ).ok,
    ).toBe(true)
  })
})
