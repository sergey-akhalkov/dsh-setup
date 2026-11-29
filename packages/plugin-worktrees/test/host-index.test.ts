import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { RepositoryFacts, RepositoryIdentity, WorktreeFacts } from '../src/host/git.ts'
import {
  defaultGitRunner,
  type GitRunner,
  readRepository,
  resolveRepositoryIdentity,
} from '../src/host/git.ts'
import * as entry from '../src/host/index.ts'
import { createWorktreeHost, type WorktreeHost } from '../src/host/index.ts'
import { workspaceId } from '../src/host/overview.ts'
import type { SweepReport } from '../src/host/report.ts'
import {
  createWorktreeRoutes,
  type FetchRoute,
  type ReportsPayload,
  WORKTREE_REPORTS_ROUTE,
  WORKTREE_SWEEP_ROUTE,
  WORKTREES_ROUTE,
} from '../src/host/routes.ts'
import type { ScheduleClock } from '../src/host/schedule.ts'

/**
 * Host-entry behavior: the published Config schema, manual-sweep enrollment,
 * bare report roots, refresh failures, disposal, and target retention across a
 * provider replacement.
 */

const temporary: string[] = []

afterAll(async () => {
  await Promise.all(
    temporary.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }),
  )
})

interface Timer {
  readonly id: number
  readonly at: number
  readonly callback: () => void
}

class FakeClock implements ScheduleClock {
  time: number
  readonly timers: Timer[] = []
  private nextId = 0

  constructor(time: number) {
    this.time = time
  }

  now(): number {
    return this.time
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    this.nextId += 1
    const timer: Timer = { id: this.nextId, at: this.time + delayMs, callback }
    this.timers.push(timer)
    return timer.id
  }

  clearTimeout(handle: unknown): void {
    const index = this.timers.findIndex((timer) => timer.id === handle)
    if (index !== -1) this.timers.splice(index, 1)
  }

  async advance(ms: number): Promise<void> {
    const target = this.time + ms
    for (;;) {
      const due = [...this.timers]
        .filter((timer) => timer.at <= target)
        .sort((left, right) => left.at - right.at)[0]
      if (due === undefined) break
      this.clearTimeout(due.id)
      this.time = due.at
      due.callback()
      await flush()
    }
    this.time = Math.max(this.time, target)
  }
}

async function flush(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve()
}

async function waitFor(check: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > 20_000) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

async function newDirectory(prefix = 'worktrees-host-index-'): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  temporary.push(directory)
  return directory
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

/** Git's print form of a fixture path, resolving a short 8.3 temp name first. */
function gitPath(path: string): string {
  let current = resolve(path)
  const missing: string[] = []
  for (;;) {
    try {
      const real = realpathSync.native(current)
      const whole = missing.length === 0 ? real : join(real, ...missing.reverse())
      return whole.replaceAll('\\', '/')
    } catch {
      const parent = dirname(current)
      if (parent === current) return resolve(path).replaceAll('\\', '/')
      missing.push(basename(current))
      current = parent
    }
  }
}

/** A repository with a merged-and-clean lane worktree checkout. */
async function newRepositoryWithLane(): Promise<{ root: string; lane: string }> {
  const container = await newDirectory()
  const root = join(container, 'repo')
  await mkdir(root, { recursive: true })
  git(root, ['init', '-q', '-b', 'main'])
  git(root, ['config', 'user.email', 'test@example.invalid'])
  git(root, ['config', 'user.name', 'worktree host index'])
  execFileSync('git', ['commit', '-qm', 'fixture', '--allow-empty'], {
    cwd: root,
    stdio: 'ignore',
  })
  const lane = join(container, 'lane-one')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-one', lane])
  return { root, lane }
}

interface MockAgentServices {
  readonly agents: {
    list(): ReadonlyArray<{ readonly session: unknown; readonly status: string }>
    get(id: string): { readonly session: unknown; readonly status: string } | undefined
  }
  readonly workingDirectory: { get(session: unknown): string }
}

/** Mount the published entry over fake Host services, as Cordis inject would. */
function mountPlugin(services: MockAgentServices): {
  readonly routes: FetchRoute[]
  dispose(): void
} {
  const rootDisposers: Array<() => void> = []
  let injected: ((ctx: unknown) => void) | undefined
  const root = {
    get: () => undefined,
    effect: (callback: () => () => void) => {
      rootDisposers.push(callback())
      return () => undefined
    },
    inject: (_deps: readonly string[], callback: (ctx: unknown) => void) => {
      injected = callback
      return () => undefined
    },
  }
  entry.apply(root as never, {
    staleDays: 7,
    sweepAt: '04:00',
    autoRemove: 'managed',
    minIdleMinutes: 0,
  })
  if (injected === undefined) throw new Error('the plugin did not inject')
  const routes: FetchRoute[] = []
  const childDisposers: Array<() => void> = []
  const child = {
    get: (name: string) =>
      name === 'agents'
        ? services.agents
        : name === 'workingDirectory'
          ? services.workingDirectory
          : name === 'connection'
            ? {
                fetch: {
                  register: (route: FetchRoute) => {
                    routes.push(route)
                    return () => {
                      const index = routes.indexOf(route)
                      if (index !== -1) routes.splice(index, 1)
                    }
                  },
                },
              }
            : undefined,
    effect: (callback: () => () => void) => {
      const disposer = callback()
      childDisposers.push(disposer)
      return disposer
    },
    on: () => undefined,
  }
  injected(child)
  return {
    routes,
    dispose: () => {
      for (const disposer of childDisposers.splice(0)) disposer()
      for (const disposer of rootDisposers.splice(0)) disposer()
    },
  }
}

async function reports(primary: string): Promise<SweepReport[]> {
  const root = join(primary, '..', basename(primary) + '-reports')
  try {
    const parsed: SweepReport[] = []
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const directory = join(root, entry.name)
      for (const name of (await readdir(directory)).sort()) {
        parsed.push(JSON.parse(await readFile(join(directory, name), 'utf8')) as SweepReport)
      }
    }
    return parsed.sort((left, right) => left.at.localeCompare(right.at))
  } catch {
    return []
  }
}

function routeOf(routes: readonly FetchRoute[], path: string): FetchRoute {
  const route = routes.find((entry) => entry.path === path)
  if (route === undefined) throw new Error(`no route ${path}`)
  return route
}

function checkout(path: string): WorktreeFacts['checkout'] {
  return {
    path,
    head: 'a'.repeat(40),
    branch: 'lane-test',
    detached: false,
    bare: false,
  }
}

function worktree(path: string): WorktreeFacts {
  return {
    checkout: checkout(path),
    createdMs: Date.now() - 86_400_000,
    createdComplete: true,
    lastActivityMs: Date.now() - 86_400_000,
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
  }
}

function repository(
  primary: string,
  commonDir: string,
  worktrees: readonly WorktreeFacts[],
): RepositoryFacts {
  const stats = statSync(commonDir, { bigint: true })
  return {
    primary,
    commonDir,
    ...(stats.ino === 0n ? {} : { commonId: `${String(stats.dev)}:${String(stats.ino)}` }),
    base: 'main',
    baseCommit: 'b'.repeat(40),
    worktrees,
  }
}

function identityOf(primary: string, bare = false): RepositoryIdentity {
  const commonDir = bare ? primary : join(primary, '.git')
  mkdirSync(commonDir, { recursive: true })
  return { primary, commonDir, bare }
}

function repositoryHost(
  identity: RepositoryIdentity,
  facts: RepositoryFacts,
  extra: Partial<Parameters<typeof createWorktreeHost>[0]> = {},
): WorktreeHost {
  return createWorktreeHost({
    config: { staleDays: 7, sweepAt: '04:00', autoRemove: 'managed', minIdleMinutes: 0 },
    workspaceOf: () => identity.primary,
    readIdentity: async () => identity,
    readRepository: async () => facts,
    readCheckouts: async () => facts.worktrees.map((worktree) => worktree.checkout.path),
    liveAgentCount: async () => 0,
    remove: async () => undefined,
    reportRoot: join(identity.primary, '..', basename(identity.primary) + '-reports'),
    startSchedules: false,
    ...extra,
  })
}

describe('published Host entry', () => {
  it('projects the Config schema with defaults and rejects an unknown autoRemove', () => {
    const plain = (value: Record<string, unknown>): Record<string, unknown> =>
      Object.fromEntries(
        Object.entries(value).map(([key, field]) => [
          key,
          typeof field === 'object' && field !== null && 'get' in field
            ? (field as { get(): unknown }).get()
            : field,
        ]),
      )
    expect(plain(entry.Config({}))).toEqual(entry.DEFAULT_CONFIG)
    expect(plain(entry.Config({ staleDays: 3, autoRemove: 'all' }))).toEqual({
      staleDays: 3,
      sweepAt: '04:00',
      autoRemove: 'all',
      minIdleMinutes: 15,
    })
    expect(() => entry.Config({ autoRemove: 'sometimes' } as never)).toThrow(/autoRemove/u)
  })
})

describe('manual sweep enrollment', () => {
  it('uses the shared sweeper without arming a schedule until a live agent identifies', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      now: () => clock.now(),
      clock,
      catchUpDelayMs: 1_000,
      startSchedules: true,
    })
    try {
      const outcome = await host.routes.sweep(primary, 'manual')
      expect(outcome.status).toBe('ran')
      // The repository's shared sweeper is retained, but it is not a target for
      // automatic cleanup until an agent identifies it.
      expect(host.targetCount()).toBe(1)
      expect(host.scheduleCount()).toBe(0)
      expect(await reports(primary)).toHaveLength(1)
      await clock.advance(60_000)
      expect(await reports(primary)).toHaveLength(1)

      await host.identify(primary)
      expect(host.scheduleCount()).toBe(1)
      await clock.advance(1_000)
      await waitFor(async () => (await reports(primary)).length === 2, 'the catch-up report')
      expect((await reports(primary))[1]?.trigger).toBe('startup')
    } finally {
      host.dispose()
    }
  })

  it('runs one manual sweep per repository while it is in flight', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let first = true
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      readRepository: async () => {
        if (first) {
          first = false
          await gate
        }
        return repository(primary, identity.commonDir, [])
      },
    })
    try {
      const running = host.routes.sweep(primary, 'manual')
      await waitFor(() => !first, 'the first manual sweep to start')
      const repeated = await host.routes.sweep(primary, 'manual')
      expect(repeated.status).toBe('already-running')
      release()
      expect((await running).status).toBe('ran')
    } finally {
      host.dispose()
    }
  })
})

describe('report root', () => {
  it('includes the repository filesystem identity in the workspace id', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []))
    try {
      await host.identify(primary)
      const overview = await host.routes.views.overview(primary)
      const id = overview.workspaces[0]?.id
      if (id === undefined) throw new Error('the workspace is not enrolled')
      // A replacement repository at the same pathname must not inherit the id.
      expect(id).not.toBe(workspaceId(identity.commonDir))
    } finally {
      host.dispose()
    }
  })

  it('stores a bare repository report in the machine-local state root', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary, true)
    const host = repositoryHost(identity, {
      primary,
      commonDir: primary,
      worktrees: [],
    })
    try {
      const outcome = await host.routes.sweep(primary, 'manual')
      expect(outcome.status).toBe('ran')
      if (outcome.status === 'ran') expect(outcome.reportError).toBeUndefined()
      expect(await reports(primary)).toHaveLength(1)
      const payload = await host.routes.reports(primary)
      expect(payload.reports).toHaveLength(1)
      expect(payload.failure).toBeUndefined()
    } finally {
      host.dispose()
    }
  })

  it('returns the retained write failure when the repository identity is unreadable', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const facts = repository(primary, identity.commonDir, [])
    // A regular file where the store root must be makes the write fail.
    await writeFile(
      join(primary, '..', basename(primary) + '-reports'),
      'not a directory\n',
      'utf8',
    )
    let identityReadable = true
    const host = repositoryHost(identity, facts, {
      readIdentity: async () => {
        if (!identityReadable) throw new Error('the repository is unreadable')
        return identity
      },
    })
    try {
      const sweep = await host.routes.sweep(primary, 'manual')
      expect(sweep.status).toBe('ran')
      if (sweep.status === 'ran') expect(sweep.reportError).toBeDefined()
      const overview = await host.routes.views.overview(primary)
      const id = overview.workspaces[0]?.id
      if (id === undefined) throw new Error('the workspace is not enrolled')
      identityReadable = false
      const route = createWorktreeRoutes(host.routes).find(
        (candidate) => candidate.path === WORKTREE_REPORTS_ROUTE,
      )
      if (route === undefined) throw new Error('no reports route')
      const response = await route.fetch(
        new Request(`http://host${WORKTREE_REPORTS_ROUTE}?workspace=${id}`),
      )
      expect(response.status).toBe(200)
      const payload = (await response.json()) as ReportsPayload
      expect(payload.reports).toEqual([])
      expect(payload.failure?.message).toContain('report')
    } finally {
      host.dispose()
    }
  })
})

describe('candidate refresh', () => {
  it('reports a Git failure instead of a vanished worktree', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const lane = join(primary, '..', 'lane-one')
    const refusing: GitRunner = async () => {
      throw new Error('fatal: the inventory read was refused')
    }
    const host = repositoryHost(
      identity,
      repository(primary, identity.commonDir, [worktree(lane)]),
      { runGit: refusing },
    )
    try {
      const outcome = await host.routes.sweep(primary, 'manual')
      if (outcome.status !== 'ran') throw new Error('expected a sweep')
      expect(outcome.report.failed).toHaveLength(1)
      expect(outcome.report.failed[0]?.error).toContain('inventory read was refused')
      expect(outcome.report.kept).toEqual([])
    } finally {
      host.dispose()
    }
  })

  it('keeps a candidate whose registration changes during the read', {
    timeout: 120_000,
  }, async () => {
    const { root, lane } = await newRepositoryWithLane()
    // The planning read uses the default runner; the candidate read is the
    // recorded one: resolve, before, after. The final inventory is the 3rd.
    const finalList = 3
    let lists = 0
    let mutated = false
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'list') {
        lists += 1
        if (lists === finalList) {
          mutated = true
          execFileSync('git', ['commit', '-qm', 'changed during the read', '--allow-empty'], {
            cwd: lane,
            stdio: 'ignore',
          })
        }
      }
      return defaultGitRunner(args, cwd, options)
    }
    const host = createWorktreeHost({
      config: { staleDays: 7, sweepAt: '04:00', autoRemove: 'managed', minIdleMinutes: 0 },
      workspaceOf: () => root,
      readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
      readRepository: (workspace) => readRepository(workspace),
      liveAgentCount: async () => 0,
      remove: async () => {
        throw new Error('a changed registration must never be removed')
      },
      runGit: recording,
      reportRoot: join(root, '..', basename(root) + '-reports'),
      startSchedules: false,
    })
    try {
      const outcome = await host.routes.sweep(root, 'manual')
      expect(mutated).toBe(true)
      if (outcome.status !== 'ran') throw new Error('expected a sweep')
      expect(outcome.report.removed).toEqual([])
      expect(outcome.report.kept.some((row) => row.reason.includes('registration changed'))).toBe(
        true,
      )
    } finally {
      host.dispose()
    }
  })

  it('starts no removal when the host is disposed during the inventory', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const lane = join(primary, '..', 'lane-one')
    const removals: string[] = []
    let inventoryStarted = false
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      readRepository: async () => {
        inventoryStarted = true
        await gate
        return repository(primary, identity.commonDir, [worktree(lane)])
      },
      remove: async (_primary, path) => {
        removals.push(path)
      },
    })
    const sweeping = host.routes.sweep(primary, 'manual')
    await waitFor(() => inventoryStarted, 'the inventory read')
    host.dispose()
    release()
    const outcome = await sweeping
    expect(outcome.status).toBe('ran')
    expect(removals).toEqual([])
  })
})

describe('live-agent revalidation', () => {
  it('keeps a lane when a turn starts during an unrelated workspace lookup', async () => {
    const { root, lane } = await newRepositoryWithLane()
    const unrelated = (await newRepositoryWithLane()).root
    let lists = 0
    const services: MockAgentServices = {
      agents: {
        list: () => {
          lists += 1
          // Call 1 is discovery at mount and call 2 is the sweep's planning read.
          if (lists <= 2) return []
          const unrelatedAgent = { session: { id: 'unrelated' }, status: 'running' }
          if (lists === 3) return [unrelatedAgent]
          return [unrelatedAgent, { session: { id: 'local' }, status: 'running' }]
        },
        get: (id) => (id === 's1' ? { session: { id: 's1' }, status: 'idle' } : undefined),
      },
      workingDirectory: {
        get: (session) => {
          const id = (session as { id?: string }).id
          if (id === 's1' || id === 'local') return root
          if (id === 'unrelated') return unrelated
          throw new Error('the session is not known')
        },
      },
    }
    const plugin = mountPlugin(services)
    try {
      const route = plugin.routes.find((candidate) => candidate.path === WORKTREE_SWEEP_ROUTE)
      if (route === undefined) throw new Error('the sweep route is missing')
      const response = await route.fetch(
        new Request('http://host/sweep', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ session: 's1' }),
        }),
      )
      expect(response.status).toBe(200)
      const payload = (await response.json()) as { report: SweepReport }
      expect(payload.report.removed).toEqual([])
      expect(payload.report.kept.some((row) => row.status === 'in use')).toBe(true)
      expect(git(root, ['worktree', 'list', '--porcelain'])).toContain(gitPath(lane))
    } finally {
      plugin.dispose()
    }
  })

  it('keeps a lane for a session that appears after the live-agent snapshot', async () => {
    const { root, lane } = await newRepositoryWithLane()
    const unrelated = (await newRepositoryWithLane()).root
    let lists = 0
    const services: MockAgentServices = {
      agents: {
        list: () => {
          lists += 1
          if (lists <= 2) return []
          const unrelatedAgent = { session: { id: 'unrelated' }, status: 'running' }
          if (lists === 3) return [unrelatedAgent]
          // A turn starts after the membership snapshot was taken. The final
          // synchronous check must count it although it has no membership yet.
          return [unrelatedAgent, { session: { id: 'probe' }, status: 'running' }]
        },
        get: (id) => (id === 's1' ? { session: { id: 's1' }, status: 'idle' } : undefined),
      },
      workingDirectory: {
        get: (session) => {
          const id = (session as { id?: string }).id
          if (id === 's1') return root
          if (id === 'unrelated' || id === 'probe') return unrelated
          throw new Error('the session is not known')
        },
      },
    }
    const plugin = mountPlugin(services)
    try {
      const route = plugin.routes.find((candidate) => candidate.path === WORKTREE_SWEEP_ROUTE)
      if (route === undefined) throw new Error('the sweep route is missing')
      const response = await route.fetch(
        new Request('http://host/sweep', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ session: 's1' }),
        }),
      )
      expect(response.status).toBe(200)
      const payload = (await response.json()) as { report: SweepReport }
      expect(payload.report.removed).toEqual([])
      expect(payload.report.kept.some((row) => row.status === 'in use')).toBe(true)
      expect(git(root, ['worktree', 'list', '--porcelain'])).toContain(gitPath(lane))
    } finally {
      plugin.dispose()
    }
  })
})

describe('retained target', () => {
  it('verifies the primary identity before resuming a schedule', async () => {
    const primary = await newDirectory()
    let identity = identityOf(primary)
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      readIdentity: async () => identity,
      now: () => clock.now(),
      clock,
      catchUpDelayMs: 1_000,
      startSchedules: true,
    })
    try {
      await host.identify(primary)
      expect(host.scheduleCount()).toBe(1)
      host.pause()
      identity = { ...identityOf(primary), commonDir: join(primary, '.other') }
      await host.resume()
      expect(host.targetCount()).toBe(0)
      expect(host.scheduleCount()).toBe(0)
      await clock.advance(2_000)
      expect(await reports(primary)).toEqual([])
    } finally {
      host.dispose()
    }
  })

  it('keeps a target and its catch-up state when the identifying checkout is gone', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const sessionDirectory = join(primary, '..', 'lane-one')
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    let sessionResolvable = true
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      readIdentity: async (workspace) => {
        if (!sessionResolvable && workspace !== primary) {
          throw new Error('the session checkout is gone')
        }
        return identity
      },
      now: () => clock.now(),
      clock,
      catchUpDelayMs: 1_000,
      startSchedules: true,
    })
    try {
      await host.identify(sessionDirectory)
      expect(host.targetCount()).toBe(1)
      await clock.advance(1_000)
      await waitFor(async () => (await reports(primary)).length === 1, 'the startup report')
      expect((await reports(primary))[0]?.trigger).toBe('startup')
      // The provider replacement cannot resolve the original session path.
      sessionResolvable = false
      host.pause()
      expect(clock.timers).toEqual([])
      await host.resume()
      expect(host.targetCount()).toBe(1)
      expect(host.scheduleCount()).toBe(1)
      expect(clock.timers).toHaveLength(1)
      // The completed catch-up is not repeated; only the daily timer is armed.
      await clock.advance(2_000)
      expect(await reports(primary)).toHaveLength(1)
    } finally {
      host.dispose()
    }
  })

  it('retains a discovery that finishes after its provider disappears', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      readIdentity: async () => {
        await gate
        return identity
      },
      now: () => clock.now(),
      clock,
      catchUpDelayMs: 1_000,
      startSchedules: true,
    })
    try {
      const discovering = host.identify(primary)
      // The provider disappears while the identity lookup is still pending.
      host.pause()
      release()
      await discovering
      expect(host.targetCount()).toBe(1)
      expect(host.scheduleCount()).toBe(0)
      expect(clock.timers).toEqual([])
      // A replacement verifies the retained identity, then arms the catch-up.
      await host.resume()
      expect(host.scheduleCount()).toBe(1)
      expect(clock.timers).toHaveLength(1)
      await clock.advance(1_000)
      await waitFor(async () => (await reports(primary)).length === 1, 'the startup report')
      expect((await reports(primary))[0]?.trigger).toBe('startup')
    } finally {
      host.dispose()
    }
  })

  it('refuses an inventory-error report when the primary path holds another repository', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    let current = identity
    let inventoryFails = false
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      readIdentity: async () => current,
      readRepository: async () => {
        if (inventoryFails) throw new Error('the inventory was refused')
        return repository(primary, identity.commonDir, [])
      },
      now: () => clock.now(),
      clock,
      catchUpDelayMs: 1_000,
      startSchedules: true,
    })
    try {
      await host.identify(primary)
      expect(host.scheduleCount()).toBe(1)
      // Another repository now occupies the same primary pathname.
      current = { ...identity, commonDir: join(primary, '..', 'other.git') }
      inventoryFails = true
      const catchUp = clock.timers.shift()
      if (catchUp === undefined) throw new Error('the catch-up timer was not armed')
      catchUp.callback()
      await waitFor(() => clock.timers.length === 1, 'the failed sweep to settle')
      // The retained store refused the inventory-error report.
      expect(await reports(primary)).toEqual([])
    } finally {
      host.dispose()
    }
  })

  it('keeps one target and one timer for two concurrent identifications', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const nested = join(primary, 'packages', 'nested')
    await mkdir(nested, { recursive: true })
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    const host = repositoryHost(identity, repository(primary, identity.commonDir, []), {
      now: () => clock.now(),
      clock,
      catchUpDelayMs: 1_000,
      startSchedules: true,
    })
    try {
      // Both discoveries resolve the same common directory while the other is
      // still enrolling: the target and its one catch-up timer must not double.
      await Promise.all([host.identify(primary), host.identify(nested)])
      expect(host.targetCount()).toBe(1)
      expect(host.scheduleCount()).toBe(1)
      expect(clock.timers).toHaveLength(1)
      host.pause()
      expect(clock.timers).toEqual([])
    } finally {
      host.dispose()
    }
  })

  it('never removes when a repository identity is unprovable', async () => {
    const primary = await newDirectory()
    const identity = identityOf(primary)
    const lane = join(primary, '..', 'lane-one')
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0))
    const removed: string[] = []
    const host = repositoryHost(
      identity,
      repository(primary, identity.commonDir, [worktree(lane)]),
      {
        readIdentity: async () => identity,
        filesystemId: async () => undefined,
        remove: async (_primary, path) => {
          removed.push(path)
        },
        now: () => clock.now(),
        clock,
        catchUpDelayMs: 1_000,
        startSchedules: true,
      },
    )
    try {
      await host.identify(primary)
      expect(host.targetCount()).toBe(1)
      // The scheduled catch-up cannot prove the repository identity, so it
      // reports a failed read and never reaches the remover.
      await clock.advance(1_000)
      await waitFor(() => clock.timers.length === 1, 'the unprovable sweep to settle')
      expect(removed).toEqual([])
      const routes = createWorktreeRoutes(host.routes)
      const listed = await routeOf(routes, WORKTREES_ROUTE).fetch(
        new Request(`http://host${WORKTREES_ROUTE}?session=s1`),
      )
      expect(listed.status).toBe(200)
      const swept = await routeOf(routes, WORKTREE_SWEEP_ROUTE).fetch(
        new Request(`http://host${WORKTREE_SWEEP_ROUTE}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ session: 's1' }),
        }),
      )
      expect(swept.status).toBe(500)
      expect(removed).toEqual([])
    } finally {
      host.dispose()
    }
  })
})
