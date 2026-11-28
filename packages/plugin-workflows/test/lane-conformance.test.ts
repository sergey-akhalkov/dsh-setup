import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../src/host/index.ts'
import { linkedWorktreeRoot } from '../src/host/lane-roots.ts'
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
  await mkdir(join(parent, 'wt-write-a', 'src'), { recursive: true })
  return { repo, sibling: join(parent, 'LaneTests', 'wt-write-a') }
}

/**
 * The minimal host the lane root guard needs: the agent's workspace, the
 * session directory, and the event bus. The workflows definition engine is
 * inert without its optional services.
 */
function readerGuardHost(repo: string) {
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const effects: Array<() => void> = []
  const agent = {
    id: 'session-1',
    session: { id: 'session-1', header: { origin: 'root' as const, cwd: repo } },
    status: 'idle',
    ctx: { on: () => () => undefined },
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
  return {
    agent,
    async preExecute(description: string, callId: string): Promise<unknown> {
      let result: unknown
      for (const listener of listeners.get('tools/pre-execute') ?? []) {
        result = await listener(
          { agent, callId, name: 'subagent', arguments: { description, cwd: '.' } },
          async () => ({ kind: 'continue' }),
        )
      }
      return result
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
    for (const lane of lanes) {
      const decision = await host.preExecute(
        `checkpoint-lane: ${checkpoint}/${lane.id}. Take ${lane.id}.`,
        `call-${lane.id}`,
      )
      expect(
        (decision as { kind?: string }).kind,
        `${lane.id} must be admitted on the shared lead root`,
      ).toBe('continue')
    }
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
})
