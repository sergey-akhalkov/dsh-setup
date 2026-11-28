import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { GitRunner, RepositoryFacts, WorktreeFacts } from '../src/host/git.ts'
import { removeCheckout } from '../src/host/git.ts'
import type { PolicyConfig } from '../src/host/policy.ts'
import { type CandidateRefresh, WorkspaceSweeper } from '../src/host/sweep.ts'

const NOW = Date.UTC(2026, 10, 26, 0, 30, 0)
const DAY = 86_400_000
const PRIMARY = '/repo/main'
const CONFIG: PolicyConfig = { staleDays: 7, minIdleMinutes: 15, autoRemove: 'managed' }
const temporary: string[] = []

afterAll(async () => {
  await Promise.all(
    temporary.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }),
  )
})

async function waitUntil(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitUntil timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function facts(
  path: string,
  overrides: Partial<Omit<WorktreeFacts, 'checkout'>> & {
    branch?: string
    detached?: boolean
    locked?: string
  } = {},
): WorktreeFacts {
  const { branch, detached, locked, ...rest } = overrides
  return {
    checkout: {
      path,
      head: 'a'.repeat(40),
      branch: branch ?? 'lane-test',
      detached: detached === true,
      bare: false,
      ...(locked === undefined ? {} : { locked }),
    },
    createdMs: NOW - DAY,
    createdComplete: true,
    lastActivityMs: NOW - DAY,
    activityComplete: true,
    changed: [],
    statusComplete: true,
    merged: true,
    unmerged: [],
    unmergedComplete: true,
    flagged: [],
    flaggedComplete: true,
    submodulePopulated: false,
    contains: [],
    nestedCheckouts: [],
    submoduleCheckouts: [],
    nestedComplete: true,
    ...rest,
  }
}

function repository(
  worktrees: readonly WorktreeFacts[],
  base: string | null = 'main',
): RepositoryFacts {
  return {
    primary: PRIMARY,
    commonDir: '/repo/main/.git',
    ...(base === null ? {} : { base }),
    ...(base === null ? {} : { baseCommit: 'b'.repeat(40) }),
    worktrees,
  }
}

interface Calls {
  removed: string[]
  reports: number
  liveAgentCount: number
  refreshed: number
}

function candidateOf(
  repository: RepositoryFacts,
  path: string,
): { primary: string; base?: string; facts: WorktreeFacts } | undefined {
  const facts = repository.worktrees.find((entry) => entry.checkout.path === path)
  if (facts === undefined) return undefined
  return {
    primary: repository.primary,
    ...(repository.base === undefined ? {} : { base: repository.base }),
    facts,
  }
}

async function sweeper(options: {
  reads: readonly RepositoryFacts[] | (() => Promise<RepositoryFacts>)
  refreshes?: readonly RepositoryFacts[]
  refresh?: (path: string, signal?: AbortSignal) => Promise<CandidateRefresh | undefined>
  config?: PolicyConfig
  liveAgents?: () => number | Promise<number>
  liveAgentsNow?: () => number
  omitLiveAgentNow?: boolean
  remove?: (primary: string, path: string, signal?: AbortSignal) => Promise<void>
  writeReport?: () => Promise<boolean>
  candidateTimeoutMs?: number
}): Promise<{ sweeper: WorkspaceSweeper; calls: Calls }> {
  const calls: Calls = { removed: [], reports: 0, liveAgentCount: 0, refreshed: 0 }
  let index = 0
  let refreshIndex = 0
  let latest: RepositoryFacts | undefined
  const reads = options.reads
  const read =
    typeof reads === 'function'
      ? reads
      : async () => {
          const current = reads[Math.min(index, reads.length - 1)] as RepositoryFacts
          index += 1
          latest = current
          return current
        }
  const instance = new WorkspaceSweeper({
    config: options.config ?? CONFIG,
    now: () => NOW,
    readRepository: read,
    liveAgentCount: async () => {
      calls.liveAgentCount += 1
      return options.liveAgents?.() ?? 0
    },
    ...(options.omitLiveAgentNow === true
      ? {}
      : {
          liveAgentCountNow: () => {
            if (options.liveAgentsNow !== undefined) return options.liveAgentsNow()
            const value = options.liveAgents?.()
            return typeof value === 'number' ? value : 0
          },
        }),
    refreshCandidate: async (path, signal) => {
      calls.refreshed += 1
      if (options.refresh !== undefined) return options.refresh(path, signal)
      const source =
        options.refreshes === undefined
          ? latest
          : (options.refreshes[
              Math.min(refreshIndex, options.refreshes.length - 1)
            ] as RepositoryFacts)
      if (options.refreshes !== undefined) refreshIndex += 1
      return source === undefined ? undefined : candidateOf(source, path)
    },
    remove:
      options.remove ??
      (async (_primary, path) => {
        calls.removed.push(path)
      }),
    writeReport: async () => {
      calls.reports += 1
      return options.writeReport === undefined ? true : await options.writeReport()
    },
    ...(options.candidateTimeoutMs === undefined
      ? {}
      : { candidateTimeoutMs: options.candidateTimeoutMs }),
  })
  return { sweeper: instance, calls }
}

describe('sweep execution', () => {
  it('removes the eligible lane without --force and keeps every other row', async () => {
    const lane = facts('/repo/main/../wt-1')
    const { sweeper: run, calls } = await sweeper({
      reads: [repository([facts(PRIMARY), lane])],
    })
    const outcome = await run.sweep('schedule')
    expect(outcome.status).toBe('ran')
    if (outcome.status !== 'ran') return
    expect(calls.removed).toEqual([lane.checkout.path])
    expect(outcome.report.removed.map((row) => row.path)).toEqual([lane.checkout.path])
    expect(outcome.report.kept.map((row) => row.status)).toContain('primary')
    expect(outcome.report.base).toBe('main')
    expect(calls.reports).toBe(1)
  })

  it('keeps a candidate whose base branch changed during the refresh', async () => {
    const clean = repository([facts('/repo/main/../wt-1')])
    const moved = repository([facts('/repo/main/../wt-1')], 'develop')
    const { sweeper: run, calls } = await sweeper({ reads: [clean], refreshes: [moved] })
    const outcome = await run.sweep('schedule')
    expect(calls.removed).toEqual([])
    if (outcome.status !== 'ran') return
    expect(outcome.report.kept[0]?.reason).toContain('base branch changed')
    expect(outcome.report.removed).toEqual([])
  })

  it('keeps a clean lane when the Host cannot provide a current agent count', async () => {
    const lane = facts('/repo/main/../wt-1')
    const { sweeper: run, calls } = await sweeper({
      reads: [repository([lane])],
      omitLiveAgentNow: true,
    })
    const outcome = await run.sweep('schedule')
    expect(calls.removed).toEqual([])
    if (outcome.status !== 'ran') return
    expect(outcome.report.kept[0]?.status).toBe('in use')
    expect(outcome.report.kept[0]?.reason).toContain('could not be verified')
  })

  it('keeps a worktree made dirty between plan and removal', async () => {
    const clean = repository([facts('/repo/main/../wt-1')])
    const dirty = repository([
      facts('/repo/main/../wt-1', {
        changed: [{ path: 'new.txt', code: '??', untracked: true }],
      }),
    ])
    const { sweeper: run, calls } = await sweeper({ reads: [clean], refreshes: [dirty] })
    const outcome = await run.sweep('schedule')
    expect(calls.removed).toEqual([])
    if (outcome.status !== 'ran') return
    expect(outcome.report.kept[0]?.status).toBe('modified')
  })

  it('re-reads the candidate after resolving an unrelated agent', {
    timeout: 10_000,
  }, async () => {
    const lane = facts('/repo/main/../wt-1')
    const flagged = facts('/repo/main/../wt-1', {
      flagged: [{ path: 'f.txt', tag: 'h', differs: true }],
    })
    let edited = false
    let lookupStarted = false
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let lookups = 0
    const { sweeper: run, calls } = await sweeper({
      reads: [repository([lane])],
      // The focused read follows the agent lookup: it must observe the edit.
      refresh: async () => candidateOf(repository([edited ? flagged : lane]), lane.checkout.path),
      liveAgents: () => {
        lookups += 1
        if (lookups === 2) {
          lookupStarted = true
          // The unrelated lookup is still pending when the file changes.
          return gate.then(() => 0)
        }
        return 0
      },
    })
    const sweeping = run.sweep('schedule')
    await waitUntil(() => lookupStarted)
    edited = true
    release()
    const outcome = await sweeping
    expect(calls.removed).toEqual([])
    if (outcome.status !== 'ran') return
    expect(outcome.report.kept[0]?.reason).toContain('differs from the index')
  })

  it('skips removal when an agent starts a turn after planning', async () => {
    let running = 0
    const { sweeper: run, calls } = await sweeper({
      reads: [repository([facts('/repo/main/../wt-1')])],
      liveAgents: () => {
        running += 1
        return running === 1 ? 0 : 1
      },
    })
    const outcome = await run.sweep('schedule')
    expect(calls.removed).toEqual([])
    if (outcome.status !== 'ran') return
    expect(outcome.report.kept[0]?.status).toBe('in use')
  })

  it('keeps every lane checkout while an agent runs', async () => {
    const { sweeper: run, calls } = await sweeper({
      reads: [
        repository([
          facts('/repo/main/../wt-1'),
          facts('/repo/main/../wt-2', { branch: 'lane-two' }),
        ]),
      ],
      liveAgents: () => 1,
    })
    const outcome = await run.sweep('startup')
    expect(calls.removed).toEqual([])
    if (outcome.status !== 'ran') return
    expect(outcome.report.removed).toEqual([])
    expect(outcome.report.kept).toHaveLength(2)
  })

  it('refuses a populated submodule', async () => {
    const { sweeper: run, calls } = await sweeper({
      reads: [repository([facts('/repo/main/../wt-1', { submodulePopulated: true })])],
    })
    await run.sweep('schedule')
    expect(calls.removed).toEqual([])
  })

  it('refuses an edited flagged file', async () => {
    const { sweeper: run, calls } = await sweeper({
      reads: [
        repository([
          facts('/repo/main/../wt-1', { flagged: [{ path: 'f', tag: 'h', differs: true }] }),
        ]),
      ],
    })
    await run.sweep('schedule')
    expect(calls.removed).toEqual([])
  })

  it('refuses a checkout containing a nested independent repository', async () => {
    const { sweeper: run, calls } = await sweeper({
      reads: [repository([facts('/repo/main/../wt-1', { nestedCheckouts: ['vendor/other'] })])],
    })
    await run.sweep('schedule')
    expect(calls.removed).toEqual([])
  })

  it('refuses ancestry decisions when no base resolves', async () => {
    const { sweeper: run, calls } = await sweeper({
      reads: [repository([facts('/repo/main/../wt-1', { merged: undefined })], null)],
    })
    const outcome = await run.sweep('schedule')
    expect(calls.removed).toEqual([])
    if (outcome.status !== 'ran') return
    expect(outcome.report.base).toBeNull()
    expect(outcome.report.kept[0]?.status).toBe('unknown-base')
  })

  it('keeps a merged clean parent containing an ordinary dirty child and leaves the child file intact', async () => {
    const root = await mkdtemp(join(tmpdir(), 'worktrees-sweep-'))
    temporary.push(root)
    const parent = join(root, 'parent')
    const child = join(parent, '.dsh', 'child')
    await mkdir(child, { recursive: true })
    await writeFile(join(child, 'edited.txt'), 'keep me\n', 'utf8')
    const { sweeper: run, calls } = await sweeper({
      reads: [
        repository([
          facts(parent, { contains: [child] }),
          facts(child, {
            changed: [{ path: 'edited.txt', code: ' M', untracked: false }],
          }),
        ]),
      ],
      config: { ...CONFIG, autoRemove: 'all' },
      remove: async (_primary, path) => {
        calls.removed.push(path)
        await rm(path, { recursive: true, force: true })
      },
    })
    await run.sweep('schedule')
    expect(calls.removed).toEqual([])
    expect(await readFile(join(child, 'edited.txt'), 'utf8')).toBe('keep me\n')
  })

  it('records a Git refusal as failed and leaves the checkout unchanged', async () => {
    const root = await mkdtemp(join(tmpdir(), 'worktrees-sweep-'))
    temporary.push(root)
    const lane = join(root, 'lane')
    await mkdir(lane, { recursive: true })
    await writeFile(join(lane, 'file.txt'), 'still here\n', 'utf8')
    const { sweeper: run } = await sweeper({
      reads: [repository([facts(lane)])],
      remove: async () => {
        throw new Error('fatal: working tree is dirty')
      },
    })
    const outcome = await run.sweep('manual')
    if (outcome.status !== 'ran') throw new Error('expected a sweep')
    expect(outcome.report.removed).toEqual([])
    expect(outcome.report.failed).toHaveLength(1)
    expect(outcome.report.failed[0]?.error).toContain('working tree is dirty')
    expect(await readFile(join(lane, 'file.txt'), 'utf8')).toBe('still here\n')
  })

  it('still removes and reports when the report write fails, without retrying', async () => {
    const lane = facts('/repo/main/../wt-1')
    const { sweeper: run, calls } = await sweeper({
      reads: [repository([lane])],
      writeReport: async () => {
        throw new Error('disk full')
      },
    })
    const outcome = await run.sweep('schedule')
    expect(calls.removed).toEqual([lane.checkout.path])
    expect(calls.reports).toBe(1)
    if (outcome.status !== 'ran') return
    expect(outcome.reportError).toContain('disk full')
  })

  it('serializes sweeps and reports a repeated trigger as already running', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let first = true
    const { sweeper: run } = await sweeper({
      reads: async () => {
        if (first) {
          first = false
          await gate
        }
        return repository([facts('/repo/main/../wt-1')])
      },
      remove: async () => undefined,
    })
    const running = run.sweep('schedule')
    await new Promise((resolve) => setTimeout(resolve, 10))
    const repeated = await run.sweep('manual')
    expect(repeated.status).toBe('already-running')
    release?.()
    expect((await running).status).toBe('ran')
    expect(run.active).toBe(false)
  })

  it('keeps a candidate whose flagged file becomes edited during the refresh', async () => {
    const clean = repository([facts('/repo/main/../wt-1')])
    const flagged = repository([
      facts('/repo/main/../wt-1', {
        flagged: [{ path: 'f.txt', tag: 'h', differs: true }],
      }),
    ])
    const { sweeper: run, calls } = await sweeper({
      reads: [clean],
      refreshes: [flagged],
    })
    const outcome = await run.sweep('schedule')
    expect(calls.removed).toEqual([])
    if (outcome.status !== 'ran') return
    expect(outcome.report.kept[0]?.reason).toContain('differs from the index')
  })

  it('times out one candidate and still processes the next', async () => {
    const first = facts('/repo/main/../wt-1')
    const second = facts('/repo/main/../wt-2', { branch: 'lane-two' })
    const { sweeper: run, calls } = await sweeper({
      reads: [repository([first, second])],
      candidateTimeoutMs: 30,
      refresh: async (path, signal) =>
        path === first.checkout.path
          ? new Promise((_, reject) => {
              signal?.addEventListener('abort', () => reject(new Error('aborted')), {
                once: true,
              })
            })
          : candidateOf(repository([second]), path),
    })
    const outcome = await run.sweep('schedule')
    expect(outcome.status).toBe('ran')
    if (outcome.status !== 'ran') return
    expect(calls.removed).toEqual([second.checkout.path])
    expect(outcome.report.failed[0]?.error).toContain('timed out')
  })

  it('abandons a stuck live-agent recheck and still processes the next candidate', {
    timeout: 10_000,
  }, async () => {
    const first = facts('/repo/main/../wt-1')
    const second = facts('/repo/main/../wt-2', { branch: 'lane-two' })
    let lookups = 0
    const { sweeper: run, calls } = await sweeper({
      reads: [repository([first, second])],
      candidateTimeoutMs: 40,
      liveAgents: () => {
        lookups += 1
        // The planning count settles; the first candidate's recheck never does.
        return lookups === 2 ? new Promise<number>(() => undefined) : 0
      },
    })
    const outcome = await run.sweep('schedule')
    expect(outcome.status).toBe('ran')
    if (outcome.status !== 'ran') return
    expect(calls.removed).toEqual([second.checkout.path])
    expect(outcome.report.failed[0]?.error).toContain('timed out')
  })

  it('reports a candidate refresh failure instead of a vanished worktree', async () => {
    const lane = facts('/repo/main/../wt-1')
    const { sweeper: run } = await sweeper({
      reads: [repository([lane])],
      refresh: async () => {
        throw new Error('fatal: the inventory read was refused')
      },
    })
    const outcome = await run.sweep('manual')
    if (outcome.status !== 'ran') throw new Error('expected a sweep')
    expect(outcome.report.kept).toEqual([])
    expect(outcome.report.failed).toHaveLength(1)
    expect(outcome.report.failed[0]?.error).toContain('inventory read was refused')
  })

  it('serializes base as null for an inventory-error report', async () => {
    const { sweeper: run } = await sweeper({
      reads: async () => {
        throw new Error('the inventory was refused')
      },
    })
    const outcome = await run.sweep('manual')
    if (outcome.status !== 'ran') throw new Error('expected a sweep')
    expect(outcome.report.error).toContain('inventory was refused')
    expect(JSON.parse(JSON.stringify(outcome.report))).toHaveProperty('base', null)
  })

  it('starts no removal when disposed during the initial inventory', async () => {
    const lane = facts('/repo/main/../wt-1')
    let inventoryStarted = false
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { sweeper: run, calls } = await sweeper({
      reads: async () => {
        inventoryStarted = true
        await gate
        return repository([lane])
      },
    })
    const sweeping = run.sweep('manual')
    await waitUntil(() => inventoryStarted)
    run.dispose()
    release()
    const outcome = await sweeping
    expect(calls.removed).toEqual([])
    if (outcome.status !== 'ran') return
    expect(outcome.report.kept).toHaveLength(1)
  })

  it('starts no removal when disposed during the candidate refresh', async () => {
    const lane = facts('/repo/main/../wt-1')
    let refreshStarted = false
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { sweeper: run, calls } = await sweeper({
      reads: [repository([lane])],
      refresh: async () => {
        refreshStarted = true
        await gate
        return candidateOf(repository([lane]), lane.checkout.path)
      },
    })
    const sweeping = run.sweep('schedule')
    await waitUntil(() => refreshStarted)
    run.dispose()
    release()
    const outcome = await sweeping
    expect(calls.removed).toEqual([])
    if (outcome.status !== 'ran') return
    expect(outcome.report.failed[0]?.error).toContain('disposed')
  })

  it('passes --force only when the caller explicitly asks for it', async () => {
    const calls: string[][] = []
    const run: GitRunner = async (args) => {
      calls.push([...args])
      return { stdout: Buffer.alloc(0), truncated: false }
    }
    await removeCheckout('/repo', '/repo/wt', false, { run })
    await removeCheckout('/repo', '/repo/wt', true, { run })
    expect(calls).toEqual([
      ['worktree', 'remove', '/repo/wt'],
      ['worktree', 'remove', '--force', '/repo/wt'],
    ])
  })
})
