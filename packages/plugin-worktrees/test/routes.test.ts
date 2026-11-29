import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { WorktreesConfig } from '../src/host/config.ts'
import {
  defaultGitRunner,
  type GitRunner,
  type RepositoryFacts,
  readRepository,
  removeCheckout,
  resolveRepositoryIdentity,
} from '../src/host/git.ts'
import { apply, createWorktreeHost, type WorktreeHost } from '../src/host/index.ts'
import type { ReportsPayload } from '../src/host/routes.ts'
import {
  createWorktreeRoutes,
  type DetailPayload,
  type FetchRoute,
  type ListPayload,
  WORKTREE_DETAIL_ROUTE,
  WORKTREE_DIFF_ROUTE,
  WORKTREE_OVERVIEW_ROUTE,
  WORKTREE_REMOVE_ROUTE,
  WORKTREE_REPORTS_ROUTE,
  WORKTREE_SIZES_ROUTE,
  WORKTREE_SWEEP_ROUTE,
  WORKTREES_ROUTE,
} from '../src/host/routes.ts'
import type { ScheduleClock } from '../src/host/schedule.ts'

const temporary: string[] = []

afterAll(async () => {
  await Promise.all(
    temporary.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }),
  )
})

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

async function initRepo(root: string): Promise<void> {
  await mkdir(root, { recursive: true })
  git(root, ['init', '-q', '-b', 'main'])
  git(root, ['config', 'user.email', 'test@example.invalid'])
  git(root, ['config', 'user.name', 'worktree test'])
  git(root, ['config', 'commit.gpgsign', 'false'])
  await writeFile(join(root, 'README.md'), '# fixture\n', 'utf8')
  await writeFile(join(root, '.gitignore'), '.dsh/\n', 'utf8')
  git(root, ['add', '.'])
  git(root, ['commit', '-qm', 'fixture'])
}

interface FixturePaths {
  readonly root: string
  readonly merged: string
  readonly safe: string
  readonly staged: string
  readonly flagged: string
  readonly parent: string
  readonly child: string
  readonly unmerged: string
  readonly modified: string
  readonly manual: string
  readonly detached: string
  readonly snapshot: string
  readonly locked: string
}

async function fixture(): Promise<FixturePaths> {
  const container = await mkdtemp(join(tmpdir(), 'worktrees-routes-'))
  temporary.push(container)
  const root = join(container, 'repo')
  await initRepo(root)
  const lane = (name: string): string => join(container, name)
  const paths = {
    root,
    merged: lane('lane-merged'),
    safe: lane('lane-safe'),
    staged: lane('lane-staged'),
    flagged: lane('lane-flagged'),
    parent: lane('lane-parent'),
    child: join(lane('lane-parent'), '.dsh', 'child'),
    unmerged: lane('lane-unmerged'),
    modified: lane('lane-modified'),
    manual: lane('wt-manual'),
    detached: lane('wt-detached'),
    snapshot: join(root, '.dsh', 'workflows', 'snapshots', 's-1'),
    locked: lane('lane-locked'),
  }

  git(root, ['worktree', 'add', '-q', '-b', 'lane-merged', paths.merged])
  await writeFile(join(paths.merged, 'merged.txt'), 'merged\n', 'utf8')
  git(paths.merged, ['add', '.'])
  git(paths.merged, ['commit', '-qm', 'lane work'])
  git(root, ['merge', '-q', '--ff-only', 'lane-merged'])

  git(root, ['worktree', 'add', '-q', '-b', 'lane-safe', paths.safe])
  git(root, ['worktree', 'add', '-q', '-b', 'lane-staged', paths.staged])
  await writeFile(join(paths.staged, 'README.md'), 'staged A\n', 'utf8')
  git(paths.staged, ['add', 'README.md'])
  await writeFile(join(paths.staged, 'README.md'), 'staged B\n', 'utf8')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-flagged', paths.flagged])
  await writeFile(join(paths.flagged, 'flagged.txt'), 'flagged\n', 'utf8')
  git(paths.flagged, ['add', 'flagged.txt'])
  git(paths.flagged, ['commit', '-qm', 'flagged file'])
  git(paths.flagged, ['update-index', '--assume-unchanged', 'flagged.txt'])

  git(root, ['worktree', 'add', '-q', '-b', 'lane-parent', paths.parent])
  await writeFile(join(paths.parent, 'parent.txt'), 'parent\n', 'utf8')
  git(paths.parent, ['add', '.'])
  git(paths.parent, ['commit', '-qm', 'parent work'])
  git(root, ['merge', '-q', '--ff-only', 'lane-parent'])
  await mkdir(join(paths.parent, '.dsh'), { recursive: true })
  git(paths.parent, ['worktree', 'add', '-q', '--detach', paths.child, 'HEAD'])
  await writeFile(join(paths.child, 'edited.txt'), 'keep me\n', 'utf8')

  git(root, ['worktree', 'add', '-q', '-b', 'lane-unmerged', paths.unmerged])
  await writeFile(join(paths.unmerged, 'unmerged.txt'), 'unmerged\n', 'utf8')
  git(paths.unmerged, ['add', '.'])
  git(paths.unmerged, ['commit', '-qm', 'unmerged work'])

  git(root, ['worktree', 'add', '-q', '-b', 'lane-modified', paths.modified])
  await writeFile(join(paths.modified, 'README.md'), 'edited\n', 'utf8')

  git(root, ['worktree', 'add', '-q', '-b', 'feature/manual', paths.manual])
  git(root, ['worktree', 'add', '-q', '--detach', paths.detached, 'HEAD'])
  await mkdir(join(root, '.dsh', 'workflows', 'snapshots'), { recursive: true })
  git(root, ['worktree', 'add', '-q', '--detach', paths.snapshot, 'HEAD'])
  git(root, ['worktree', 'add', '-q', '-b', 'lane-locked', paths.locked])
  git(root, ['worktree', 'lock', paths.locked])

  await mkdir(join(root, 'packages', 'nested'), { recursive: true })
  return paths
}

/** One isolated repository with a lane whose modified file earns a confirmation. */
async function confirmableLane(prefix: string): Promise<{ root: string; lane: string }> {
  const container = await mkdtemp(join(tmpdir(), prefix))
  temporary.push(container)
  const root = join(container, 'repo')
  await initRepo(root)
  const lane = join(container, 'lane')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-confirm', lane])
  await writeFile(join(lane, 'README.md'), 'edited\n', 'utf8')
  return { root, lane }
}

const CONFIG: WorktreesConfig = {
  staleDays: 7,
  sweepAt: '04:00',
  autoRemove: 'managed',
  minIdleMinutes: 0,
}

interface HostForOptions {
  readonly runGit?: GitRunner
  readonly routeGit?: GitRunner
  readonly readRepository?: (workspace: string) => Promise<RepositoryFacts>
  readonly liveAgentCount?: () => Promise<number>
  readonly liveAgentCountNow?: () => number
  readonly omitLiveAgentNow?: boolean
  readonly startSchedules?: boolean
  readonly catchUpDelayMs?: number
  readonly clock?: ScheduleClock
  readonly now?: () => number
}

function hostFor(
  paths: { readonly root: string },
  config: WorktreesConfig = CONFIG,
  options: HostForOptions = {},
): WorktreeHost {
  return createWorktreeHost({
    config,
    workspaceOf: (sessionId) => {
      if (sessionId === 's1') return paths.root
      if (sessionId === 's2') return join(paths.root, 'packages', 'nested')
      return undefined
    },
    readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
    readRepository: options.readRepository ?? ((workspace) => readRepository(workspace)),
    liveAgentCount: options.liveAgentCount ?? (async () => 0),
    ...(options.omitLiveAgentNow === true
      ? {}
      : { liveAgentCountNow: options.liveAgentCountNow ?? (() => 0) }),
    remove: (primary, path, force, signal) =>
      removeCheckout(
        primary,
        path,
        force,
        options.runGit === undefined ? {} : { run: options.runGit },
        signal,
      ),
    reportRoot: join(paths.root, '..', basename(paths.root) + '-reports'),
    ...(options.runGit === undefined && options.routeGit === undefined
      ? {}
      : { runGit: options.runGit ?? options.routeGit }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.catchUpDelayMs === undefined ? {} : { catchUpDelayMs: options.catchUpDelayMs }),
    startSchedules: options.startSchedules ?? false,
  })
}

function routeOf(routes: readonly FetchRoute[], path: string): FetchRoute {
  const route = routes.find((entry) => entry.path === path)
  if (route === undefined) throw new Error(`no route ${path}`)
  return route
}

async function get(routes: readonly FetchRoute[], path: string, params: Record<string, string>) {
  const query = new URLSearchParams(params).toString()
  return routeOf(routes, path).fetch(new Request(`http://host${path}?${query}`))
}

async function post(routes: readonly FetchRoute[], path: string, body: Record<string, unknown>) {
  return routeOf(routes, path).fetch(
    new Request(`http://host${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

function worktreePaths(root: string): string[] {
  return git(root, ['worktree', 'list', '--porcelain'])
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length))
}

/** Git prints forward-slash paths; the fixture holds native Windows paths. */
function samePathList(list: readonly string[], wanted: string): boolean {
  // A temp path can be reported in its short (8.3) form by the OS and in its
  // long form by Git; compare the canonical form of both. A removed fixture
  // path resolves through its nearest existing ancestor.
  const canonical = (value: string): string => {
    let current = resolve(value)
    const missing: string[] = []
    for (;;) {
      try {
        const real = realpathSync.native(current)
        return missing.length === 0 ? real : join(real, ...missing.reverse())
      } catch {
        const parent = dirname(current)
        if (parent === current) return resolve(value)
        missing.push(basename(current))
        current = parent
      }
    }
  }
  const normalize = (value: string): string => {
    const real = canonical(value).replaceAll('\\', '/')
    return process.platform === 'win32' ? real.toLowerCase() : real
  }
  return list.some((entry) => normalize(entry) === normalize(wanted))
}

function expectPaths(list: readonly string[], wanted: string): void {
  expect(samePathList(list, wanted)).toBe(true)
}

function expectNoPath(list: readonly string[], wanted: string): void {
  expect(samePathList(list, wanted)).toBe(false)
}

interface FakeTimer {
  readonly callback: () => void
  readonly at: number
}

/** A Host clock whose timers fire only when the test calls them. */
class FakeClock implements ScheduleClock {
  private readonly instant: number
  readonly timers: FakeTimer[] = []

  constructor(instant: number = Date.now()) {
    this.instant = instant
  }

  now(): number {
    return this.instant
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    const timer: FakeTimer = { callback, at: this.instant + delayMs }
    this.timers.push(timer)
    return timer
  }

  clearTimeout(handle: unknown): void {
    const index = this.timers.indexOf(handle as FakeTimer)
    if (index !== -1) this.timers.splice(index, 1)
  }
}

async function waitFor(check: () => boolean, label: string, timeoutMs = 20_000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

/** Fire the one-time catch-up; resolves once the schedule arms its next timer. */
async function runCatchUp(clock: FakeClock): Promise<void> {
  const timer = clock.timers.shift()
  if (timer === undefined) throw new Error('the catch-up timer was not armed')
  timer.callback()
  await waitFor(() => clock.timers.length > 0, 'the catch-up sweep to finish')
}

describe('worktree routes', { retry: 0 }, () => {
  let paths: FixturePaths
  let host: WorktreeHost
  let routes: FetchRoute[]

  beforeAll(async () => {
    paths = await fixture()
    host = hostFor(paths)
    routes = createWorktreeRoutes(host.routes)
  })

  it('registers the eight routes', () => {
    expect(routes.map((route) => route.path)).toEqual([
      WORKTREES_ROUTE,
      WORKTREE_DETAIL_ROUTE,
      WORKTREE_REPORTS_ROUTE,
      WORKTREE_SWEEP_ROUTE,
      WORKTREE_REMOVE_ROUTE,
      WORKTREE_OVERVIEW_ROUTE,
      WORKTREE_SIZES_ROUTE,
      WORKTREE_DIFF_ROUTE,
    ])
  })

  it('re-registers after the provider is lost and restored', () => {
    const registered: FetchRoute[] = []
    const disposers: Array<() => void> = []
    const services = {
      agents: { list: () => [], get: () => undefined },
      workingDirectory: { get: () => '' },
      connection: {
        fetch: {
          register: (route: FetchRoute) => {
            registered.push(route)
            return () => {
              const index = registered.indexOf(route)
              if (index !== -1) registered.splice(index, 1)
            }
          },
        },
      },
    }
    const listeners = new Map<string, (payload: unknown) => void>()
    const injected: Array<{ deps: readonly string[]; callback: (ctx: unknown) => void }> = []
    let available = false
    const ctx = {
      get: (name: keyof typeof services) => (available ? services[name] : undefined),
      effect: (callback: () => () => void) => {
        const disposer = callback()
        disposers.push(disposer)
        return disposer
      },
      on: (event: string, callback: (payload: unknown) => void) => {
        listeners.set(event, callback)
      },
      inject: (deps: readonly string[], callback: (ctx: unknown) => void) => {
        injected.push({ deps, callback })
      },
    }
    apply(ctx as never)
    expect(injected).toHaveLength(1)
    expect(injected[0]?.deps).toEqual(['connection', 'agents', 'workingDirectory'])
    available = true
    injected[0]?.callback(ctx)
    expect(registered).toHaveLength(8)
    expect(listeners.has('agent/created')).toBe(true)
    // The provider disappears: Cordis disposes the injected context's effects.
    for (const dispose of disposers.splice(0)) dispose()
    expect(registered).toHaveLength(0)
    // It comes back: the same callback must register the eight routes again.
    injected[0]?.callback(ctx)
    expect(registered).toHaveLength(8)
    for (const dispose of disposers.splice(0)) dispose()
  })

  it('does not create a target for a workspace no live agent identified', () => {
    const quiet = hostFor(paths)
    expect(quiet.targetCount()).toBe(0)
    expect(quiet.scheduleCount()).toBe(0)
    quiet.dispose()
  })

  it('reads reports without enrolling a workspace', async () => {
    const quiet = hostFor(paths)
    const quietRoutes = createWorktreeRoutes(quiet.routes)
    try {
      const response = await get(quietRoutes, WORKTREE_REPORTS_ROUTE, { session: 's1' })
      expect(response.status).toBe(200)
      expect(quiet.targetCount()).toBe(0)
      expect(quiet.scheduleCount()).toBe(0)
    } finally {
      quiet.dispose()
    }
  })

  it('refuses a request without a live session', async () => {
    expect((await get(routes, WORKTREES_ROUTE, {})).status).toBe(400)
    expect((await get(routes, WORKTREE_DETAIL_ROUTE, { path: 'x' })).status).toBe(400)
    expect((await get(routes, WORKTREE_REPORTS_ROUTE, {})).status).toBe(400)
    expect((await post(routes, WORKTREE_SWEEP_ROUTE, {})).status).toBe(400)
    expect((await post(routes, WORKTREE_REMOVE_ROUTE, { path: 'x' })).status).toBe(400)
    expect((await get(routes, WORKTREES_ROUTE, { session: 'unknown' })).status).toBe(400)
  })

  it('lists every worktree with its derived status and protections', async () => {
    const response = await get(routes, WORKTREES_ROUTE, { session: 's1' })
    expect(response.status).toBe(200)
    const payload = (await response.json()) as ListPayload
    expect(payload.repo.base).toBe('main')
    expect(payload.repo.scope).toBe('managed')
    expect(payload.repo.sweepAt).toBe('04:00')
    const byPath = new Map(payload.worktrees.map((row) => [basename(row.path), row]))
    expect(byPath.get('lane-merged')?.status).toBe('merged')
    expect(byPath.get('lane-merged')?.eligible).toBe(true)
    expect(byPath.get('lane-merged')?.safe).toBe(true)
    expect(byPath.get('lane-merged')?.primary).toBe(false)
    expect(byPath.get('lane-modified')?.status).toBe('modified')
    expect(byPath.get('lane-modified')?.safe).toBe(false)
    expect(byPath.get('lane-safe')?.status).toBe('merged')
    expect(byPath.get('lane-safe')?.safe).toBe(true)
    expect(byPath.get('lane-staged')?.status).toBe('modified')
    expect(byPath.get('lane-flagged')?.status).toBe('unmerged')
    expect(byPath.get('lane-unmerged')?.status).toBe('unmerged')
    expect(byPath.get('lane-parent')?.status).toBe('in use')
    expect(byPath.get('lane-parent')?.permanent).toBe(true)
    expect(byPath.get('lane-locked')?.status).toBe('locked')
    expect(byPath.get('lane-locked')?.permanent).toBe(true)
    expect(byPath.get('s-1')?.status).toBe('snapshot')
    expect(byPath.get('s-1')?.permanent).toBe(true)
    expect(byPath.get('wt-detached')?.status).toBe('detached')
    expect(byPath.get('wt-manual')?.status).toBe('manual')
    expect(byPath.get('wt-manual')?.safe).toBe(false)
    expect(byPath.get('repo')?.status).toBe('primary')
    expect(byPath.get('repo')?.primary).toBe(true)
    expect(byPath.get('repo')?.permanent).toBe(true)
  })

  it('refuses an unknown path and every permanent protection with its reason', {
    timeout: 240_000,
  }, async () => {
    expect(
      (await get(routes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: join(paths.root, 'nope') }))
        .status,
    ).toBe(400)
    expect(
      (await post(routes, WORKTREE_REMOVE_ROUTE, { session: 's1', path: join(paths.root, 'nope') }))
        .status,
    ).toBe(400)
    const protectedReasons = new Map([
      [paths.root, 'primary checkout'],
      [paths.snapshot, 'workflow review snapshot'],
      [paths.locked, 'locked'],
      [paths.parent, 'contains the registered worktree'],
    ])
    for (const [path, reason] of protectedReasons) {
      const response = await post(routes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path,
        confirm: true,
        fingerprint: 'f'.repeat(64),
      })
      expect(response.status, reason).toBe(409)
      const body = (await response.json()) as { error?: string }
      expect(body.error, reason).toContain(reason)
    }
    expectPaths(worktreePaths(paths.root), paths.parent)
    expectPaths(worktreePaths(paths.root), paths.snapshot)
    // The ordinary dirty child nested inside the parent survives.
    expect(await readFile(join(paths.child, 'edited.txt'), 'utf8')).toBe('keep me\n')
  })

  it('requires a confirmation for an unsafe delete and binds it to the fingerprint', {
    timeout: 240_000,
  }, async () => {
    const detail = await get(routes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: paths.modified })
    expect(detail.status).toBe(200)
    const payload = (await detail.json()) as DetailPayload
    expect(payload.worktree.status).toBe('modified')
    expect(payload.confirmation).toBeDefined()
    expect(payload.confirmation?.files.map((file) => file.path)).toContain('README.md')

    const unconfirmed = await post(routes, WORKTREE_REMOVE_ROUTE, {
      session: 's1',
      path: paths.modified,
    })
    expect(unconfirmed.status).toBe(409)
    expectPaths(worktreePaths(paths.root), paths.modified)

    // Change the content of a file that was already listed, with the same path and head.
    await writeFile(join(paths.modified, 'README.md'), 'edited again\n', 'utf8')
    const stale = await post(routes, WORKTREE_REMOVE_ROUTE, {
      session: 's1',
      path: paths.modified,
      confirm: true,
      fingerprint: payload.confirmation?.fingerprint,
    })
    expect(stale.status).toBe(409)
    expectPaths(worktreePaths(paths.root), paths.modified)
    const refreshed = (await stale.json()) as { confirmation?: { fingerprint: string } }
    expect(refreshed.confirmation?.fingerprint).toBeDefined()
    expect(refreshed.confirmation?.fingerprint).not.toBe(payload.confirmation?.fingerprint)

    const confirmed = await post(routes, WORKTREE_REMOVE_ROUTE, {
      session: 's1',
      path: paths.modified,
      confirm: true,
      fingerprint: refreshed.confirmation?.fingerprint,
    })
    expect(confirmed.status).toBe(200)
    expectNoPath(worktreePaths(paths.root), paths.modified)
    expect(() =>
      git(paths.root, ['rev-parse', '--verify', 'refs/heads/lane-modified']),
    ).not.toThrow()
  })

  it('deletes a safe row in one click without --force and keeps its branch', async () => {
    const calls: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') calls.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const recordingHost = hostFor(paths, CONFIG, { runGit: recording })
    const recordingRoutes = createWorktreeRoutes(recordingHost.routes)
    try {
      const response = await post(recordingRoutes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: paths.safe,
      })
      expect(response.status).toBe(200)
      expect(calls).toHaveLength(1)
      expect(calls[0]?.slice(0, 2)).toEqual(['worktree', 'remove'])
      expect(calls[0]).not.toContain('--force')
      expect(samePathList([calls[0]?.[2] ?? ''], paths.safe)).toBe(true)
      expectNoPath(worktreePaths(paths.root), paths.safe)
      expect(() => git(paths.root, ['rev-parse', '--verify', 'refs/heads/lane-safe'])).not.toThrow()
    } finally {
      recordingHost.dispose()
    }
  })

  it('refuses a direct removal when the repository identity is unavailable', {
    timeout: 120_000,
  }, async () => {
    const container = await mkdtemp(join(tmpdir(), 'worktrees-no-identity-'))
    temporary.push(container)
    const root = join(container, 'repo')
    await initRepo(root)
    const lane = join(container, 'lane-no-identity')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-no-identity', lane])
    // The identity read is deliberately unprovable: the inventory still lists
    // the checkout, but no destructive path may run without the file ID.
    const host = hostFor({ root }, CONFIG, {
      readRepository: async (workspace) => {
        const facts = await readRepository(workspace)
        return { ...facts, commonId: undefined }
      },
    })
    try {
      const routes = createWorktreeRoutes(host.routes)
      const listed = await get(routes, WORKTREES_ROUTE, { session: 's1' })
      expect(listed.status).toBe(200)
      const response = await post(routes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
      })
      expect(response.status).toBe(409)
      expect(await response.text()).toContain('identity could not be established')
      expectPaths(worktreePaths(root), lane)
    } finally {
      host.dispose()
    }
  })

  it('refuses a one-click delete when an agent starts during the focused read', {
    timeout: 240_000,
  }, async () => {
    const container = await mkdtemp(join(tmpdir(), 'worktrees-agent-race-'))
    temporary.push(container)
    const root = join(container, 'repo')
    await initRepo(root)
    const lane = join(container, 'lane-agent-race')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-agent-race', lane])
    const calls: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') calls.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const raceHost = hostFor({ root }, CONFIG, {
      runGit: recording,
      // The reads before the focused scan see no agent; the synchronous final
      // check sees the turn that has started since.
      liveAgentCount: async () => 0,
      liveAgentCountNow: () => 1,
    })
    try {
      const raceRoutes = createWorktreeRoutes(raceHost.routes)
      const response = await post(raceRoutes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
      })
      expect(response.status).toBe(409)
      const body = (await response.json()) as {
        readonly error?: string
        readonly confirmation?: { readonly reason: string; readonly fingerprint: string }
      }
      expect(body.error).toContain('running a turn')
      expect(body.confirmation).toBeUndefined()
      expect(calls).toHaveLength(0)
      expectPaths(worktreePaths(root), lane)
    } finally {
      raceHost.dispose()
    }
  })

  it('refuses with the reader reason when a registration changed during its read', {
    timeout: 240_000,
  }, async () => {
    const { root, lane } = await confirmableLane('worktrees-changed-registration-')
    const calls: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') calls.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const baseHost = hostFor({ root }, CONFIG, { runGit: recording })
    const reason = 'the worktree registration changed while it was read: HEAD changed'
    let reads = 0
    let changeOn = 1
    const wrappedRoutes = createWorktreeRoutes({
      ...baseHost.routes,
      readCandidate: async (workspace: string, path: string) => {
        const read = await baseHost.routes.readCandidate(workspace, path)
        reads += 1
        return reads === changeOn && read !== undefined ? { ...read, changedReason: reason } : read
      },
    })
    try {
      const detail = await get(wrappedRoutes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
      const payload = (await detail.json()) as DetailPayload
      expect(payload.confirmation?.fingerprint).toBeDefined()
      const first = await post(wrappedRoutes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: payload.confirmation?.fingerprint,
      })
      expect(first.status).toBe(409)
      expect(((await first.json()) as { error?: string }).error).toBe(reason)
      // The third read is the pre-removal recheck: a registration change there
      // must be refused with the reader's reason too, not removed.
      reads = 0
      changeOn = 3
      const last = await post(wrappedRoutes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: payload.confirmation?.fingerprint,
      })
      expect(last.status).toBe(409)
      expect(((await last.json()) as { error?: string }).error).toBe(reason)
      expect(calls).toHaveLength(0)
      expect(await readFile(join(lane, 'README.md'), 'utf8')).toBe('edited\n')
      expectPaths(worktreePaths(root), lane)
    } finally {
      baseHost.dispose()
    }
  })

  it.skipIf(process.platform !== 'win32')(
    'refuses a confirmed delete of a parent holding a case-variant nested checkout',
    { timeout: 240_000 },
    async () => {
      const container = await mkdtemp(join(tmpdir(), 'worktrees-nested-case-'))
      temporary.push(container)
      const root = join(container, 'repo')
      await initRepo(root)
      await writeFile(join(root, '.gitignore'), '.dsh/\nignored/\n', 'utf8')
      git(root, ['add', '.gitignore'])
      git(root, ['commit', '-qm', 'ignore nested checkouts'])
      const lane = join(container, 'lane-nested-case')
      git(root, ['worktree', 'add', '-q', '-b', 'lane-nested-case', lane])
      // A Windows volume resolves `.GIT` to `.git`, so this hidden nested
      // checkout must still make the parent permanently protected.
      const marker = join(lane, 'ignored', 'nested', '.GIT')
      await mkdir(marker, { recursive: true })
      await writeFile(join(marker, 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
      await writeFile(join(lane, 'ignored', 'nested', 'dirty.txt'), 'keep me\n', 'utf8')
      const nestedHost = hostFor({ root })
      try {
        const nestedRoutes = createWorktreeRoutes(nestedHost.routes)
        const response = await post(nestedRoutes, WORKTREE_REMOVE_ROUTE, {
          session: 's1',
          path: lane,
          confirm: true,
          fingerprint: 'd'.repeat(64),
        })
        expect(response.status).toBe(409)
        const body = (await response.json()) as { error?: string }
        expect(body.error).toContain('nested Git checkout')
        expect(await readFile(join(lane, 'ignored', 'nested', 'dirty.txt'), 'utf8')).toBe(
          'keep me\n',
        )
        expectPaths(worktreePaths(root), lane)
      } finally {
        nestedHost.dispose()
      }
    },
  )

  it('refuses a confirmation after an index-only staged change', { timeout: 240_000 }, async () => {
    const detail = await get(routes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: paths.staged })
    const payload = (await detail.json()) as DetailPayload
    expect(payload.confirmation).toBeDefined()
    // The file is already partially staged (`MM`): replace only the staged blob
    // with another one, leaving the worktree bytes, head, path and status code
    // unchanged, so only the index entry can invalidate the fingerprint.
    const stagedBlob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: paths.staged,
      input: 'index-only staged content\n',
      encoding: 'utf8',
    }).trim()
    git(paths.staged, ['update-index', '--cacheinfo', `100644,${stagedBlob},README.md`])
    const status = git(paths.staged, ['status', '--porcelain=v1', 'README.md']).trim()
    expect(status.startsWith('MM')).toBe(true)
    const stale = await post(routes, WORKTREE_REMOVE_ROUTE, {
      session: 's1',
      path: paths.staged,
      confirm: true,
      fingerprint: payload.confirmation?.fingerprint,
    })
    expect(stale.status).toBe(409)
    expectPaths(worktreePaths(paths.root), paths.staged)
    const refreshed = (await stale.json()) as { confirmation?: { fingerprint: string } }
    expect(refreshed.confirmation?.fingerprint).not.toBe(payload.confirmation?.fingerprint)
    const confirmed = await post(routes, WORKTREE_REMOVE_ROUTE, {
      session: 's1',
      path: paths.staged,
      confirm: true,
      fingerprint: refreshed.confirmation?.fingerprint,
    })
    expect(confirmed.status).toBe(200)
    expectNoPath(worktreePaths(paths.root), paths.staged)
  })

  it('refuses a confirmation when a file appears during the agent lookup', {
    timeout: 240_000,
  }, async () => {
    const { root, lane } = await confirmableLane('worktrees-late-lookup-')
    const calls: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') calls.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    let lookups = 0
    const lateHost = hostFor({ root }, CONFIG, {
      runGit: recording,
      liveAgentCount: async () => {
        lookups += 1
        // The detail route used the first lookup, the removal's repository scan
        // the second; the third is the one the removal decision reads.
        if (lookups === 3) await writeFile(join(lane, 'late.txt'), 'late\n', 'utf8')
        return 0
      },
    })
    try {
      const lateRoutes = createWorktreeRoutes(lateHost.routes)
      const detail = await get(lateRoutes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
      const payload = (await detail.json()) as DetailPayload
      expect(payload.confirmation?.fingerprint).toBeDefined()
      const stale = await post(lateRoutes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: payload.confirmation?.fingerprint,
      })
      expect(stale.status).toBe(409)
      const refreshed = (await stale.json()) as {
        readonly error?: string
        readonly confirmation?: { readonly fingerprint: string }
      }
      expect(refreshed.error).toContain('changed after the confirmation')
      expect(refreshed.confirmation?.fingerprint).not.toBe(payload.confirmation?.fingerprint)
      expect(calls).toHaveLength(0)
      expect(await readFile(join(lane, 'late.txt'), 'utf8')).toBe('late\n')
      expectPaths(worktreePaths(root), lane)
    } finally {
      lateHost.dispose()
    }
  })

  it('refuses a confirmation when a file appears after the candidate was read', {
    timeout: 240_000,
  }, async () => {
    const { root, lane } = await confirmableLane('worktrees-late-reread-')
    const calls: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') calls.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const baseHost = hostFor({ root }, CONFIG, { runGit: recording })
    let reads = 0
    const lateRoutes = createWorktreeRoutes({
      ...baseHost.routes,
      readCandidate: async (workspace: string, path: string) => {
        const read = await baseHost.routes.readCandidate(workspace, path)
        reads += 1
        // The file appears only after the first focused read, so only the
        // pre-removal re-read can see it.
        if (reads === 1) await writeFile(join(lane, 'late.txt'), 'late\n', 'utf8')
        return read
      },
    })
    try {
      const detail = await get(lateRoutes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
      const payload = (await detail.json()) as DetailPayload
      expect(payload.confirmation?.fingerprint).toBeDefined()
      const stale = await post(lateRoutes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: payload.confirmation?.fingerprint,
      })
      expect(stale.status).toBe(409)
      const refreshed = (await stale.json()) as {
        readonly error?: string
        readonly confirmation?: { readonly fingerprint: string }
        readonly detail?: { readonly confirmation?: { readonly fingerprint: string } }
      }
      expect(refreshed.error).toContain('changed after the confirmation')
      expect(refreshed.confirmation?.fingerprint).toBeDefined()
      expect(refreshed.confirmation?.fingerprint).not.toBe(payload.confirmation?.fingerprint)
      // The client replaces its dialog only from the top-level field.
      expect(refreshed.detail?.confirmation?.fingerprint).toBe(refreshed.confirmation?.fingerprint)
      expect(calls).toHaveLength(0)
      expect(await readFile(join(lane, 'late.txt'), 'utf8')).toBe('late\n')
      expectPaths(worktreePaths(root), lane)
    } finally {
      baseHost.dispose()
    }
  })

  it('refuses a confirmation when a file appears during the final fingerprint', {
    timeout: 240_000,
  }, async () => {
    const { root, lane } = await confirmableLane('worktrees-late-final-')
    const calls: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') calls.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const baseHost = hostFor({ root }, CONFIG, { runGit: recording })
    let reads = 0
    const lateRoutes = createWorktreeRoutes({
      ...baseHost.routes,
      readCandidate: async (workspace: string, path: string) => {
        const read = await baseHost.routes.readCandidate(workspace, path)
        reads += 1
        // The file appears after the final-verification read, while the
        // fingerprint taken from that read is being hashed.
        if (reads === 2) await writeFile(join(lane, 'late-final.txt'), 'late\n', 'utf8')
        return read
      },
    })
    try {
      const detail = await get(lateRoutes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
      const payload = (await detail.json()) as DetailPayload
      expect(payload.confirmation?.fingerprint).toBeDefined()
      const stale = await post(lateRoutes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: payload.confirmation?.fingerprint,
      })
      expect(stale.status).toBe(409)
      const refreshed = (await stale.json()) as {
        readonly error?: string
        readonly confirmation?: { readonly fingerprint: string }
        readonly detail?: { readonly confirmation?: { readonly fingerprint: string } }
      }
      expect(refreshed.error).toContain('changed after the confirmation')
      expect(refreshed.confirmation?.fingerprint).toBeDefined()
      expect(refreshed.confirmation?.fingerprint).not.toBe(payload.confirmation?.fingerprint)
      expect(refreshed.detail?.confirmation?.fingerprint).toBe(refreshed.confirmation?.fingerprint)
      expect(calls).toHaveLength(0)
      expect(await readFile(join(lane, 'late-final.txt'), 'utf8')).toBe('late\n')
      expectPaths(worktreePaths(root), lane)
    } finally {
      baseHost.dispose()
    }
  })

  it('refuses a confirmation when a flagged file changes after the candidate was read', {
    timeout: 240_000,
  }, async () => {
    const container = await mkdtemp(join(tmpdir(), 'worktrees-late-flagged-'))
    temporary.push(container)
    const root = join(container, 'repo')
    await initRepo(root)
    const lane = join(container, 'lane')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-late-flagged', lane])
    await writeFile(join(lane, 'flagged.txt'), 'original\n', 'utf8')
    git(lane, ['add', 'flagged.txt'])
    git(lane, ['commit', '-qm', 'flagged file'])
    git(lane, ['update-index', '--assume-unchanged', 'flagged.txt'])
    // The ordinary change earns the confirmation; the flagged edit stays hidden.
    await writeFile(join(lane, 'README.md'), 'edited\n', 'utf8')
    const calls: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') calls.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const baseHost = hostFor({ root }, CONFIG, { runGit: recording })
    let reads = 0
    const lateRoutes = createWorktreeRoutes({
      ...baseHost.routes,
      readCandidate: async (workspace: string, path: string) => {
        const read = await baseHost.routes.readCandidate(workspace, path)
        reads += 1
        // The flagged edit appears after the first focused read, so only the
        // final re-read can see it.
        if (reads === 1) {
          await writeFile(join(lane, 'flagged.txt'), 'edited between reads\n', 'utf8')
        }
        return read
      },
    })
    try {
      const detail = await get(lateRoutes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
      const payload = (await detail.json()) as DetailPayload
      expect(payload.confirmation?.fingerprint).toBeDefined()
      const stale = await post(lateRoutes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: payload.confirmation?.fingerprint,
      })
      expect(stale.status).toBe(409)
      const body = (await stale.json()) as { readonly error?: string }
      expect(body.error).toContain('changed after the confirmation')
      expect(calls).toHaveLength(0)
      expect(await readFile(join(lane, 'flagged.txt'), 'utf8')).toBe('edited between reads\n')
      expect(await readFile(join(lane, 'README.md'), 'utf8')).toBe('edited\n')
      expectPaths(worktreePaths(root), lane)
    } finally {
      baseHost.dispose()
    }
  })

  it('refuses a confirmation after the checkout is detached from its branch', {
    timeout: 240_000,
  }, async () => {
    const { root, lane } = await confirmableLane('worktrees-detached-confirm-')
    const calls: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') calls.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const detachedHost = hostFor({ root }, CONFIG, { runGit: recording })
    try {
      const detachedRoutes = createWorktreeRoutes(detachedHost.routes)
      const detail = await get(detachedRoutes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
      const payload = (await detail.json()) as DetailPayload
      expect(payload.confirmation?.fingerprint).toBeDefined()
      // Same head and file content; only the branch ref disappears.
      git(lane, ['checkout', '-q', '--detach'])
      git(root, ['branch', '-D', 'lane-confirm'])
      const stale = await post(detachedRoutes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: payload.confirmation?.fingerprint,
      })
      expect(stale.status).toBe(409)
      const refreshed = (await stale.json()) as {
        readonly error?: string
        readonly confirmation?: { readonly fingerprint: string }
      }
      expect(refreshed.error).toContain('changed after the confirmation')
      expect(refreshed.confirmation?.fingerprint).not.toBe(payload.confirmation?.fingerprint)
      expect(calls).toHaveLength(0)
      expect(await readFile(join(lane, 'README.md'), 'utf8')).toBe('edited\n')
      expectPaths(worktreePaths(root), lane)
    } finally {
      detachedHost.dispose()
    }
  })

  it('makes a fingerprint unusable when the flagged file is no longer verifiable', {
    timeout: 240_000,
  }, async () => {
    const detail = await get(routes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: paths.flagged })
    const payload = (await detail.json()) as DetailPayload
    expect(payload.confirmation).toBeDefined()
    expect(payload.worktree.status).toBe('unmerged')
    const calls: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') calls.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const recordingHost = hostFor(paths, CONFIG, { runGit: recording })
    try {
      const recordingRoutes = createWorktreeRoutes(recordingHost.routes)
      // The assume-unchanged file disappears: its content can no longer be verified.
      await rm(join(paths.flagged, 'flagged.txt'), { force: true })
      const stale = await post(recordingRoutes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: paths.flagged,
        confirm: true,
        fingerprint: payload.confirmation?.fingerprint,
      })
      expect(stale.status).toBe(409)
      const body = (await stale.json()) as { error?: string }
      expect(body.error).toContain('flagged file')
      expect(calls).toHaveLength(0)
      expectPaths(worktreePaths(paths.root), paths.flagged)
    } finally {
      recordingHost.dispose()
    }
  })

  it('lists a verified differing flagged file in the detail', {
    timeout: 240_000,
  }, async () => {
    const container = await mkdtemp(join(tmpdir(), 'worktrees-flagged-detail-'))
    temporary.push(container)
    const root = join(container, 'repo')
    await initRepo(root)
    const lane = join(container, 'lane-hidden')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-hidden', lane])
    await writeFile(join(lane, 'hidden.txt'), 'committed\n', 'utf8')
    git(lane, ['add', 'hidden.txt'])
    git(lane, ['commit', '-qm', 'hidden file'])
    git(lane, ['update-index', '--assume-unchanged', 'hidden.txt'])
    // The edit is invisible to Git status, so only the flagged check sees it.
    await writeFile(join(lane, 'hidden.txt'), 'edited while hidden\n', 'utf8')
    const hiddenHost = hostFor({ root })
    try {
      const hiddenRoutes = createWorktreeRoutes(hiddenHost.routes)
      const detail = await get(hiddenRoutes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
      const payload = (await detail.json()) as DetailPayload
      expect(payload.worktree.status).toBe('modified')
      expect(payload.files.map((file) => file.path)).toEqual(['hidden.txt'])
      expect(payload.files[0]?.untracked).toBe(false)
      expect(payload.confirmation).toBeUndefined()
      expect(payload.refusal).toContain('flagged file')
      const refused = await post(hiddenRoutes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: 'c'.repeat(64),
      })
      expect(refused.status).toBe(409)
      const body = (await refused.json()) as { error?: string }
      expect(body.error).toContain('flagged file')
      expectPaths(worktreePaths(root), lane)
    } finally {
      hiddenHost.dispose()
    }
  })

  it('creates one schedule for two directories of one common directory', async () => {
    // A fake clock keeps the real 1 s catch-up from firing into the shared
    // fixture and racing the next test's manual sweep.
    const clock = new FakeClock()
    const scheduled = createWorktreeHost({
      config: CONFIG,
      workspaceOf: (sessionId) => (sessionId === 's1' ? paths.root : undefined),
      readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
      readRepository: (workspace) => readRepository(workspace),
      liveAgentCount: async () => 0,
      remove: (primary, path, force, signal) => removeCheckout(primary, path, force, {}, signal),
      reportRoot: join(paths.root, '..', basename(paths.root) + '-reports'),
      startSchedules: true,
      catchUpDelayMs: 1_000,
      clock,
      now: () => clock.now(),
    })
    try {
      await scheduled.identify(paths.root)
      await scheduled.identify(join(paths.root, 'packages', 'nested'))
      expect(scheduled.targetCount()).toBe(1)
      expect(scheduled.scheduleCount()).toBe(1)
      expect(clock.timers).toHaveLength(1)
    } finally {
      scheduled.dispose()
    }
  })

  it('sweeps one repository once for two session directories and reports it', async () => {
    const before = await get(routes, WORKTREE_REPORTS_ROUTE, { session: 's2' })
    expect(
      ((await before.json()) as ReportsPayload).reports.filter(
        (report) => report.trigger === 'manual',
      ),
    ).toEqual([])

    const response = await post(routes, WORKTREE_SWEEP_ROUTE, { session: 's1' })
    expect(response.status).toBe(200)
    const swept = (await response.json()) as { report: { removed: Array<{ path: string }> } }
    expect(
      samePathList(
        swept.report.removed.map((row) => row.path),
        paths.merged,
      ),
    ).toBe(true)
    expectNoPath(worktreePaths(paths.root), paths.merged)
    expect(() => git(paths.root, ['rev-parse', '--verify', 'refs/heads/lane-merged'])).not.toThrow()

    expect(host.targetCount()).toBe(1)
    // Exactly one manual sweep report for the repository. A startup catch-up
    // from another Host that discovered the same fixture may also be present;
    // it belongs to that target and is asserted by the startup-retention tests.
    const after = await get(routes, WORKTREE_REPORTS_ROUTE, { session: 's2' })
    const payload = (await after.json()) as ReportsPayload
    const manualReports = payload.reports.filter((report) => report.trigger === 'manual')
    expect(manualReports).toHaveLength(1)
    const manualReport = manualReports[0]
    expect(samePathList(manualReport?.removed.map((row) => row.path) ?? [], paths.merged)).toBe(
      true,
    )
    expect(manualReport?.kept.map((row) => row.status)).toContain('unmerged')
    expect(manualReport?.kept.map((row) => row.status)).toContain('detached')
    expect(manualReport?.kept.map((row) => row.status)).toContain('snapshot')
  })

  it('refuses a mismatched confirmation and removes nothing', async () => {
    const response = await post(routes, WORKTREE_REMOVE_ROUTE, {
      session: 's1',
      path: paths.detached,
      confirm: true,
      fingerprint: 'a'.repeat(64),
    })
    expect(response.status).toBe(409)
    expectPaths(worktreePaths(paths.root), paths.detached)
  })

  it('runs the production sweep removal without --force', { timeout: 240_000 }, async () => {
    const container = await mkdtemp(join(tmpdir(), 'worktrees-sweep-force-'))
    temporary.push(container)
    const root = join(container, 'repo')
    await initRepo(root)
    const lane = join(container, 'lane-force')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-force', lane])
    const calls: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') calls.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const forceHost = createWorktreeHost({
      config: CONFIG,
      workspaceOf: (sessionId) => (sessionId === 's1' ? root : undefined),
      readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
      readRepository: (workspace) => readRepository(workspace),
      liveAgentCount: async () => 0,
      liveAgentCountNow: () => 0,
      remove: (primary, path, force, signal) =>
        removeCheckout(primary, path, force, { run: recording }, signal),
      reportRoot: join(root, '..', basename(root) + '-reports'),
      startSchedules: false,
    })
    try {
      const forceRoutes = createWorktreeRoutes(forceHost.routes)
      const response = await post(forceRoutes, WORKTREE_SWEEP_ROUTE, { session: 's1' })
      expect(response.status).toBe(200)
      expect(calls).toHaveLength(1)
      expect(calls[0]?.slice(0, 2)).toEqual(['worktree', 'remove'])
      expect(calls[0]).not.toContain('--force')
      expectNoPath(worktreePaths(root), lane)
      expect(() => git(root, ['rev-parse', '--verify', 'refs/heads/lane-force'])).not.toThrow()
    } finally {
      forceHost.dispose()
    }
  })

  it('surfaces a failed background report write through the reports route', {
    timeout: 240_000,
  }, async () => {
    const container = await mkdtemp(join(tmpdir(), 'worktrees-report-fail-'))
    temporary.push(container)
    const root = join(container, 'repo')
    await initRepo(root)
    const lane = join(container, 'lane-report')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-report', lane])
    await writeFile(join(root, '..', basename(root) + '-reports'), 'not a directory\n', 'utf8')
    // Start after the fixture exists so the fake policy clock sees a settled checkout.
    const base = new Date(Date.now() + 5 * 60_000)
    const clock = new FakeClock(base.getTime())
    const failingHost = hostFor({ root }, CONFIG, {
      startSchedules: true,
      catchUpDelayMs: 1_000,
      clock,
      now: () => clock.now(),
    })
    try {
      await failingHost.identify(root)
      // Only the discovery catch-up runs; no sweep route is called.
      await runCatchUp(clock)
      expectNoPath(worktreePaths(root), lane)
      const failingRoutes = createWorktreeRoutes(failingHost.routes)
      const reports = await get(failingRoutes, WORKTREE_REPORTS_ROUTE, { session: 's1' })
      const payload = (await reports.json()) as ReportsPayload
      expect(payload.reports).toEqual([])
      expect(payload.failure?.message).toBeTruthy()
    } finally {
      failingHost.dispose()
    }
  })

  it('shares one in-flight sweep between the timer and another session', {
    timeout: 240_000,
  }, async () => {
    const container = await mkdtemp(join(tmpdir(), 'worktrees-shared-sweep-'))
    temporary.push(container)
    const root = join(container, 'repo')
    await initRepo(root)
    const lane = join(container, 'lane-shared')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-shared', lane])
    await mkdir(join(root, 'packages', 'nested'), { recursive: true })
    const base = new Date(Date.now() + 5 * 60_000)
    const clock = new FakeClock(base.getTime())
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let caughtUp = false
    let gateHit = false
    const sharedHost = hostFor({ root }, CONFIG, {
      startSchedules: true,
      catchUpDelayMs: 1_000,
      clock,
      now: () => clock.now(),
      liveAgentCount: async () => {
        // Hold only the catch-up sweep, so the timer counts as in flight.
        if (!caughtUp) {
          caughtUp = true
          gateHit = true
          await held
        }
        return 0
      },
    })
    try {
      await sharedHost.identify(root)
      await sharedHost.identify(join(root, 'packages', 'nested'))
      expect(sharedHost.targetCount()).toBe(1)
      expect(sharedHost.scheduleCount()).toBe(1)
      const catchUp = clock.timers.shift()
      if (catchUp === undefined) throw new Error('the catch-up timer was not armed')
      catchUp.callback()
      await waitFor(() => gateHit, 'the catch-up sweep to start')
      const sharedRoutes = createWorktreeRoutes(sharedHost.routes)
      const manual = await post(sharedRoutes, WORKTREE_SWEEP_ROUTE, { session: 's2' })
      expect(manual.status).toBe(409)
      const body = (await manual.json()) as { error?: string }
      expect(body.error).toContain('already running')
      release()
      await waitFor(() => clock.timers.length > 0, 'the catch-up sweep to finish')
      const reports = await get(sharedRoutes, WORKTREE_REPORTS_ROUTE, { session: 's2' })
      const payload = (await reports.json()) as ReportsPayload
      expect(payload.reports).toHaveLength(1)
      expect(payload.reports[0]?.trigger).toBe('startup')
      expect(samePathList(payload.reports[0]?.removed.map((row) => row.path) ?? [], lane)).toBe(
        true,
      )
      expect(await readdir(join(root, '..', basename(root) + '-reports'))).not.toHaveLength(0)
      expectNoPath(worktreePaths(root), lane)
    } finally {
      sharedHost.dispose()
    }
  })
})

describe('submodule refusal', () => {
  it('refuses a confirmed delete of a checkout with a populated submodule', async () => {
    const container = await mkdtemp(join(tmpdir(), 'worktrees-routes-sub-'))
    temporary.push(container)
    const sub = join(container, 'sub')
    await initRepo(sub)
    const root = join(container, 'repo')
    await initRepo(root)
    git(root, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'libs/sub'])
    git(root, ['commit', '-qm', 'submodule'])
    const lane = join(container, 'lane-sub')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-sub', lane])
    git(lane, [
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'update',
      '-q',
      '--init',
      '--recursive',
    ])
    const subPaths: FixturePaths = {
      root,
      merged: lane,
      safe: lane,
      staged: lane,
      flagged: lane,
      parent: lane,
      child: lane,
      unmerged: lane,
      modified: lane,
      manual: lane,
      detached: lane,
      snapshot: lane,
      locked: lane,
    }
    const host = hostFor(subPaths)
    const routes = createWorktreeRoutes(host.routes)
    const detail = await get(routes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
    const payload = (await detail.json()) as DetailPayload
    expect(payload.worktree.status).toBe('modified')
    expect(payload.confirmation).toBeUndefined()
    expect(payload.worktree.confirmable).toBe(false)
    expect(payload.refusal).toContain('submodule')
    const refused = await post(routes, WORKTREE_REMOVE_ROUTE, {
      session: 's1',
      path: lane,
      confirm: true,
      fingerprint: 'b'.repeat(64),
    })
    expect(refused.status).toBe(409)
    expectPaths(worktreePaths(root), lane)
  })
})

/** One isolated repository with a merged and clean lane. */
async function mergedLane(prefix: string): Promise<{ root: string; lane: string }> {
  const container = await mkdtemp(join(tmpdir(), prefix))
  temporary.push(container)
  const root = join(container, 'repo')
  await initRepo(root)
  const lane = join(container, 'lane')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-idle', lane])
  await writeFile(join(lane, 'lane.txt'), 'lane work\n', 'utf8')
  git(lane, ['add', '.'])
  git(lane, ['commit', '-qm', 'lane work'])
  git(root, ['merge', '-q', '--ff-only', 'lane-idle'])
  return { root, lane }
}

describe('live turn is a permanent removal refusal', { timeout: 240_000 }, () => {
  it('refuses a dirty worktree when a turn starts after the confirmation', async () => {
    const { root, lane } = await confirmableLane('worktrees-turn-after-confirm-')
    let live = 0
    const removals: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') removals.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const host = hostFor({ root }, CONFIG, {
      runGit: recording,
      liveAgentCount: async () => live,
      liveAgentCountNow: () => live,
    })
    try {
      const routes = createWorktreeRoutes(host.routes)
      const detail = await get(routes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
      const shown = (await detail.json()) as DetailPayload
      expect(shown.worktree.status).toBe('modified')
      expect(shown.confirmation).toBeDefined()

      // The owner acknowledges; a turn starts in the workspace before the request.
      live = 1
      const refused = await post(routes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: shown.confirmation?.fingerprint,
      })
      expect(refused.status).toBe(409)
      const body = (await refused.json()) as { error?: string; confirmation?: unknown }
      expect(body.error).toContain('running a turn')
      expect(body.confirmation).toBeUndefined()
      expect(removals).toHaveLength(0)
      expectPaths(worktreePaths(root), lane)
    } finally {
      host.dispose()
    }
  })

  it('refuses a confirmed dirty delete when the turn starts during the request', async () => {
    const { root, lane } = await confirmableLane('worktrees-turn-during-confirm-')
    let currentCalls = 0
    const removals: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') removals.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const host = hostFor({ root }, CONFIG, {
      runGit: recording,
      liveAgentCount: async () => 0,
      // The first synchronous recheck sees no turn; the final one sees it.
      liveAgentCountNow: () => {
        currentCalls += 1
        return currentCalls >= 2 ? 1 : 0
      },
    })
    try {
      const routes = createWorktreeRoutes(host.routes)
      const detail = await get(routes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
      const shown = (await detail.json()) as DetailPayload
      expect(shown.confirmation).toBeDefined()
      const refused = await post(routes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: shown.confirmation?.fingerprint,
      })
      expect(refused.status).toBe(409)
      expect(((await refused.json()) as { error?: string }).error).toContain('removal is refused')
      expect(removals).toHaveLength(0)
      expectPaths(worktreePaths(root), lane)
    } finally {
      host.dispose()
    }
  })

  it('refuses a dirty row before classification while a turn is running', async () => {
    const { root, lane } = await confirmableLane('worktrees-turn-detail-')
    const host = hostFor({ root }, CONFIG, {
      liveAgentCount: async () => 1,
      liveAgentCountNow: () => 1,
    })
    try {
      const routes = createWorktreeRoutes(host.routes)
      const detail = await get(routes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
      const shown = (await detail.json()) as DetailPayload
      expect(shown.worktree.status).toBe('in use')
      expect(shown.worktree.permanent).toBe(true)
      expect(shown.confirmation).toBeUndefined()
      expect(shown.refusal).toContain('running a turn')
    } finally {
      host.dispose()
    }
  })

  it('still issues the idle-window confirmation with zero agents', async () => {
    const { root, lane } = await mergedLane('worktrees-idle-window-')
    const idleConfig: WorktreesConfig = { ...CONFIG, minIdleMinutes: 60 }
    const host = hostFor({ root }, idleConfig, {
      liveAgentCount: async () => 0,
      liveAgentCountNow: () => 0,
    })
    try {
      const routes = createWorktreeRoutes(host.routes)
      const detail = await get(routes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
      const shown = (await detail.json()) as DetailPayload
      expect(shown.worktree.status).toBe('in use')
      expect(shown.worktree.reason).toContain('activity within the last 60 minutes')
      expect(shown.confirmation).toBeDefined()
      const removed = await post(routes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: shown.confirmation?.fingerprint,
      })
      expect(removed.status).toBe(200)
      expect(((await removed.json()) as { forced?: boolean }).forced).toBe(true)
      expectNoPath(worktreePaths(root), lane)
      expect(() => git(root, ['rev-parse', '--verify', 'refs/heads/lane-idle'])).not.toThrow()
    } finally {
      host.dispose()
    }
  })
})

describe('review and removal binding', { timeout: 240_000 }, () => {
  it('refuses a file that appears during the final hash', async () => {
    const { root, lane } = await confirmableLane('worktrees-post-hash-')
    const removals: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') removals.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const host = hostFor({ root }, CONFIG, { runGit: recording })
    try {
      const baseRoutes = createWorktreeRoutes(host.routes)
      const detail = await get(baseRoutes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
      const shown = (await detail.json()) as DetailPayload
      expect(shown.confirmation).toBeDefined()
      let injected = false
      const routes = createWorktreeRoutes({
        ...host.routes,
        readStatus: async (path) => {
          if (!injected && path === shown.worktree.path) {
            injected = true
            await writeFile(join(shown.worktree.path, 'late.txt'), 'late\n', 'utf8')
            return {
              changed: [
                ...shown.files.map((file) => ({ ...file })),
                { path: 'late.txt', code: '??', untracked: true },
              ],
              complete: true,
            }
          }
          return { changed: [...shown.files], complete: true }
        },
      })
      const refused = await post(routes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: shown.confirmation?.fingerprint,
      })
      expect(refused.status).toBe(409)
      expect(injected).toBe(true)
      const body = (await refused.json()) as {
        detail?: { files?: Array<{ path: string }> }
      }
      expect(body.detail?.files?.some((file) => file.path === 'late.txt')).toBe(true)
      expect(removals).toHaveLength(0)
      expectPaths(worktreePaths(root), lane)
    } finally {
      host.dispose()
    }
  })

  it('refuses a direct removal when no synchronous agent count exists', async () => {
    const { root, lane } = await confirmableLane('worktrees-no-sync-')
    const removals: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') removals.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const host = hostFor({ root }, CONFIG, { runGit: recording, omitLiveAgentNow: true })
    try {
      const routes = createWorktreeRoutes(host.routes)
      const detail = await get(routes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
      const shown = (await detail.json()) as DetailPayload
      expect(shown.confirmation).toBeDefined()
      const denied = await post(routes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: shown.confirmation?.fingerprint,
      })
      expect(denied.status).toBe(409)
      const body = (await denied.json()) as { error?: string }
      expect(body.error).toContain('cannot establish')
      expect(removals).toHaveLength(0)
      expectPaths(worktreePaths(root), lane)
    } finally {
      host.dispose()
    }
  })

  it('withholds a confirmation when content moves while the diff is rendered', async () => {
    const { root, lane } = await confirmableLane('worktrees-diff-race-')
    let mutated = false
    const racing: GitRunner = async (args, cwd, options) => {
      const isReadmeDiff =
        args.includes('diff') && args.includes('--') && args[args.length - 1] === 'README.md'
      if (!mutated && isReadmeDiff) {
        mutated = true
        await writeFile(join(lane, 'README.md'), 'edited while the diff was rendered\n', 'utf8')
      }
      return defaultGitRunner(args, cwd, options)
    }
    const host = hostFor({ root }, CONFIG, { routeGit: racing })
    try {
      const routes = createWorktreeRoutes(host.routes)
      const response = await get(routes, WORKTREE_DIFF_ROUTE, {
        session: 's1',
        path: lane,
      })
      expect(response.status).toBe(200)
      const payload = (await response.json()) as {
        confirmation?: unknown
        refusal?: string
      }
      expect(mutated).toBe(true)
      expect(payload.confirmation).toBeUndefined()
      expect(payload.refusal).toContain('moved')
    } finally {
      host.dispose()
    }
  })

  it.skipIf(process.platform !== 'win32')(
    'refuses to fingerprint a changed path through an intermediate junction',
    async () => {
      const { root, lane } = await confirmableLane('worktrees-fingerprint-link-')
      const container = dirname(lane)
      const outside = join(container, 'outside')
      await mkdir(outside, { recursive: true })
      await writeFile(join(outside, 'secret.txt'), 'secret\n', 'utf8')
      await symlink(outside, join(lane, 'linked'), 'junction')
      const host = hostFor({ root })
      try {
        const routes = createWorktreeRoutes(host.routes)
        const detail = await get(routes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
        const shown = (await detail.json()) as DetailPayload
        expect(shown.files.some((file) => file.path.startsWith('linked'))).toBe(true)
        expect(shown.confirmation).toBeUndefined()
        expect(shown.refusal).toContain('outside')
        // Even a direct confirm request cannot fingerprint the external file.
        const denied = await post(routes, WORKTREE_REMOVE_ROUTE, {
          session: 's1',
          path: lane,
          confirm: true,
          fingerprint: 'f'.repeat(64),
        })
        expect(denied.status).toBe(409)
        expectPaths(worktreePaths(root), lane)
        expect(await readFile(join(outside, 'secret.txt'), 'utf8')).toBe('secret\n')
      } finally {
        host.dispose()
      }
    },
  )

  it('returns the fresh inventory when a confirmation budget is exceeded', async () => {
    const { root, lane } = await confirmableLane('worktrees-budget-detail-')
    await writeFile(join(lane, 'small.txt'), 'small\n', 'utf8')
    const host = hostFor({ root })
    try {
      const routes = createWorktreeRoutes(host.routes)
      const detail = await get(routes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
      const shown = (await detail.json()) as DetailPayload
      expect(shown.confirmation).toBeDefined()
      // Grow a changed file past the 16 MiB fingerprint input budget.
      await writeFile(join(lane, 'huge.bin'), Buffer.alloc(17 * 1024 * 1024, 1))
      const refused = await post(routes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: shown.confirmation?.fingerprint,
      })
      expect(refused.status).toBe(409)
      const body = (await refused.json()) as {
        confirmation?: unknown
        detail?: { files?: Array<{ path: string }>; confirmation?: unknown }
      }
      expect(body.confirmation).toBeUndefined()
      expect(body.detail?.confirmation).toBeUndefined()
      expect(body.detail?.files?.some((file) => file.path === 'huge.bin')).toBe(true)
      expectPaths(worktreePaths(root), lane)
    } finally {
      host.dispose()
    }
  })

  it('refuses an unconfirmed removal of a clean lane holding an ignored document', async () => {
    const { root, lane } = await mergedLane('worktrees-ignored-doc-')
    const notes = join(lane, '.dsh', 'notes.txt')
    await mkdir(join(lane, '.dsh'), { recursive: true })
    await writeFile(notes, 'owner notes\n', 'utf8')
    const removals: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') removals.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const host = hostFor({ root }, CONFIG, { runGit: recording })
    try {
      const routes = createWorktreeRoutes(host.routes)
      const refused = await post(routes, WORKTREE_REMOVE_ROUTE, { session: 's1', path: lane })
      expect(refused.status).toBe(409)
      expect(removals).toHaveLength(0)
      expect(await readFile(notes, 'utf8')).toBe('owner notes\n')
      expectPaths(worktreePaths(root), lane)
    } finally {
      host.dispose()
    }
  })

  it('binds a session removal to the enrolled repository identity', async () => {
    const { root, lane } = await mergedLane('worktrees-identity-bound-')
    const host = hostFor({ root })
    const seen: Array<string | undefined> = []
    try {
      const routes = createWorktreeRoutes({
        ...host.routes,
        readCandidate: (workspace, path, expectedDir, expectedId) => {
          seen.push(expectedId)
          return host.routes.readCandidate(workspace, path, expectedDir, expectedId)
        },
      })
      const detail = await get(routes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: lane })
      const shown = (await detail.json()) as DetailPayload
      // A merged and clean checkout with an open idle window is safe.
      if (shown.confirmation === undefined) {
        const removed = await post(routes, WORKTREE_REMOVE_ROUTE, { session: 's1', path: lane })
        expect(removed.status).toBe(200)
      } else {
        const removed = await post(routes, WORKTREE_REMOVE_ROUTE, {
          session: 's1',
          path: lane,
          confirm: true,
          fingerprint: shown.confirmation.fingerprint,
        })
        expect(removed.status).toBe(200)
      }
      expect(seen.length).toBeGreaterThan(0)
      for (const id of seen) expect(id === undefined ? '' : id).toMatch(/^\d+:\d+$/u)
    } finally {
      host.dispose()
    }
  })

  it('refuses a same-commit detach made before the final guard read', async () => {
    const { root, lane } = await confirmableLane('worktrees-detach-guard-')
    const removals: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') removals.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const base = hostFor({ root }, CONFIG, { runGit: recording })
    let calls = 0
    try {
      const shown = (await (
        await get(createWorktreeRoutes(base.routes), WORKTREE_DETAIL_ROUTE, {
          session: 's1',
          path: lane,
        })
      ).json()) as DetailPayload
      expect(shown.confirmation).toBeDefined()
      const routes = createWorktreeRoutes({
        ...base.routes,
        readCandidate: (workspace, path, expectedDir, expectedId) => {
          calls += 1
          // The fifth candidate read is the final guard, after the settled
          // fingerprint; detach at the same commit before it runs.
          if (calls === 5) {
            execFileSync('git', ['checkout', '-q', '--detach', 'HEAD'], {
              cwd: lane,
              stdio: 'ignore',
            })
          }
          return base.routes.readCandidate(workspace, path, expectedDir, expectedId)
        },
      })
      const refused = await post(routes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: shown.confirmation?.fingerprint,
      })
      expect(refused.status).toBe(409)
      expect(removals).toHaveLength(0)
      expectPaths(worktreePaths(root), lane)
    } finally {
      base.dispose()
    }
  })

  it('refuses when a turn starts after the final fingerprint', async () => {
    const { root, lane } = await confirmableLane('worktrees-final-live-')
    const removals: Array<readonly string[]> = []
    const recording: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args[1] === 'remove') removals.push([...args])
      return defaultGitRunner(args, cwd, options)
    }
    const base = hostFor({ root }, CONFIG, { runGit: recording })
    let liveCalls = 0
    try {
      const shown = (await (
        await get(createWorktreeRoutes(base.routes), WORKTREE_DETAIL_ROUTE, {
          session: 's1',
          path: lane,
        })
      ).json()) as DetailPayload
      expect(shown.confirmation).toBeDefined()
      const routes = createWorktreeRoutes({
        ...base.routes,
        liveAgentCountNow: () => {
          liveCalls += 1
          // The count is sampled before the reads and again immediately before
          // the removal; only the final sample sees the turn.
          return liveCalls >= 3 ? 1 : 0
        },
      })
      const refused = await post(routes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: shown.confirmation?.fingerprint,
      })
      expect(refused.status).toBe(409)
      expect(((await refused.json()) as { error?: string }).error).toContain('running a turn')
      expect(removals).toHaveLength(0)
      expectPaths(worktreePaths(root), lane)
    } finally {
      base.dispose()
    }
  })

  it('withholds a refreshed confirmation when a turn starts during the refusal', async () => {
    const { root, lane } = await confirmableLane('worktrees-refresh-live-')
    const base = hostFor({ root })
    let liveCalls = 0
    try {
      const shown = (await (
        await get(createWorktreeRoutes(base.routes), WORKTREE_DETAIL_ROUTE, {
          session: 's1',
          path: lane,
        })
      ).json()) as DetailPayload
      expect(shown.confirmation).toBeDefined()
      const routes = createWorktreeRoutes({
        ...base.routes,
        liveAgentCountNow: () => {
          liveCalls += 1
          return liveCalls >= 2 ? 1 : 0
        },
        readCandidate: async (workspace, path, expectedDir, expectedId) => {
          const candidate = await base.routes.readCandidate(
            workspace,
            path,
            expectedDir,
            expectedId,
          )
          return candidate === undefined
            ? undefined
            : { ...candidate, changedReason: 'the checkout changed during verification' }
        },
      })
      const refused = await post(routes, WORKTREE_REMOVE_ROUTE, {
        session: 's1',
        path: lane,
        confirm: true,
        fingerprint: shown.confirmation?.fingerprint,
      })
      expect(refused.status).toBe(409)
      const body = (await refused.json()) as {
        confirmation?: unknown
        detail?: { confirmation?: unknown; refusal?: string }
      }
      expect(body.confirmation).toBeUndefined()
      expect(body.detail?.confirmation).toBeUndefined()
      expect(body.detail?.refusal).toContain('running a turn')
    } finally {
      base.dispose()
    }
  })
})
