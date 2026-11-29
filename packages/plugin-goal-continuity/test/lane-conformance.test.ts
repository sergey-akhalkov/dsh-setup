import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import fixture from '../../plugin-workflows/test/fixtures/lane-conformance.json' with {
  type: 'json',
}
import { computesParallel } from '../lib/index.js'
import { linkedWorktreeRoot } from '../lib/lane-roots.js'
import { CheckpointHarness } from './checkpoint-harness.js'

/**
 * The shared valid-lane fixture. This suite asks the goal-continuity checkpoint
 * predicate, runs every lane list through the real checkpoint tool (so the
 * fixture cannot admit a scope the tool rejects), and exercises the
 * linked-worktree root policy. The workflows suite asks `parallelPlan` and
 * `missingWorkerLanes` about the same document, so a drift in either predicate
 * fails at least one suite in the combined run.
 */

interface FixtureLane {
  readonly id: string
  readonly owner: string
  readonly scope: readonly string[]
  readonly state: 'running' | 'blocked' | 'done'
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

async function goalHarness(): Promise<CheckpointHarness> {
  const created = await CheckpointHarness.create({ availableTools: ['subagent'] })
  cleanups.push(created.cleanup)
  return created.harness
}

/** A real repository with one sibling linked worktree for the root cases. */
async function worktreeFixture(): Promise<{ repo: string; sibling: string }> {
  const parent = await mkdtemp(join(tmpdir(), 'goal-lane-roots-'))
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

describe('the shared lane conformance fixture', () => {
  it('agrees with the goal-continuity checkpoint predicate on every case', () => {
    const verdicts = cases.map((entry) => ({
      name: entry.name,
      expected: entry.parallel,
      actual: computesParallel(
        entry.lanes.map((lane) => ({
          id: lane.id,
          owner: lane.owner,
          scope: lane.scope,
          state: lane.state,
          blockedBy: lane.blockedBy ?? [],
          mode: lane.mode ?? 'write',
        })),
        workspace,
      ),
    }))
    expect(verdicts.filter((entry) => entry.actual !== entry.expected)).toEqual([])
  })

  it('accepts every fixture lane list through the real checkpoint tool', async () => {
    const harness = await goalHarness()
    for (const [index, entry] of cases.entries()) {
      harness.turnStart(index + 1)
      await expect(
        harness.checkpoint({
          outcome: 'continue',
          // The fixture's owners are illustrative; the real tool enforces at most one
          // runnable lead-owned lane, so the conformance pass gives every lane its own owner.
          lanes: entry.lanes.map((lane) => ({ ...lane, owner: `owner-${lane.id}` })),
          bottleneck: { id: 'next', owner: 'lead', action: 'user_decision' },
          next: 'continue',
        }),
        entry.name,
      ).resolves.toBeDefined()
    }
  })

  it('requires a non-empty lane scope before a checkpoint can pass', async () => {
    const harness = await goalHarness()
    harness.turnStart()
    await expect(
      harness.checkpoint({
        outcome: 'continue',
        lanes: [{ id: 'empty', owner: 'lane-a', scope: [], state: 'running' }],
        bottleneck: { id: 'b', owner: 'lead', action: 'user_decision' },
        next: 'continue',
      }),
    ).rejects.toThrow(/scope must list at least one owned path or resource/u)
  })

  it('admits both fixture readers on the shared lead root through the worker guard', async () => {
    const readers = rootCases.find((entry) =>
      entry.lanes.every((lane) => lane.mode === 'read' && entry.expected[lane.id] === 'share'),
    )
    expect(readers?.lanes).toHaveLength(2)
    const harness = await goalHarness()
    harness.turnStart()
    await harness.checkpoint({
      outcome: 'continue',
      lanes: (readers?.lanes ?? []).map((lane) => ({
        id: lane.id,
        owner: `owner-${lane.id}`,
        scope: [`docs/${lane.id}.md`],
        state: 'running' as const,
        mode: 'read' as const,
      })),
      bottleneck: { id: 'next', owner: 'lead', action: 'user_decision' },
      next: 'continue',
    })
    const id = String((await harness.readRecord()).checkpoint)
    for (const lane of readers?.lanes ?? []) {
      const started = await harness.workerStart('subagent', {
        description: `checkpoint-lane: ${id}/${lane.id}. Take ${lane.id}.`,
        cwd: '.',
      })
      expect(
        (started.decision as { kind?: string }).kind,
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
