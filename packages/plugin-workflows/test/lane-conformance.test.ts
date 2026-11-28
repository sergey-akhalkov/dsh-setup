import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { linkedWorktreeRoot } from '../src/host/lane-roots.ts'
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
  const repo = join(parent, 'repo')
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
  return { repo, sibling: join(parent, 'wt-write-a') }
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

  it('exercises the reader, writer, and rejected-root decisions on real worktrees', async () => {
    const { repo, sibling } = await worktreeFixture()
    for (const entry of rootCases) {
      for (const lane of entry.lanes) {
        const expected = entry.expected[lane.id]
        if (lane.mode === 'read') {
          // A read lane may share the lead root, so it is exempt from the
          // linked-worktree check; the helper must reject the lead root anyway.
          expect(await linkedWorktreeRoot(repo, lane.cwd)).toHaveProperty('reason')
          expect(expected).toBe('share')
          continue
        }
        const checked = await linkedWorktreeRoot(repo, lane.cwd)
        if (expected === 'distinct') {
          expect(checked, `${entry.name}/${lane.id}`).toHaveProperty('root')
          if ('root' in checked)
            expect(checked.root).toContain(sibling.replaceAll('\\', '/').toLowerCase())
        } else {
          expect(checked, `${entry.name}/${lane.id}`).toHaveProperty('reason')
        }
      }
    }
  })
})
