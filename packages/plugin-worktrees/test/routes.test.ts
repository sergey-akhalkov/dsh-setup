import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { WorktreesConfig } from '../src/host/config.ts'
import {
  defaultGitRunner,
  type GitRunner,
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
  WORKTREE_REMOVE_ROUTE,
  WORKTREE_REPORTS_ROUTE,
  WORKTREE_SWEEP_ROUTE,
  WORKTREES_ROUTE,
} from '../src/host/routes.ts'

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

const CONFIG: WorktreesConfig = {
  staleDays: 7,
  sweepAt: '04:00',
  autoRemove: 'managed',
  minIdleMinutes: 0,
}

function hostFor(
  paths: FixturePaths,
  config: WorktreesConfig = CONFIG,
  runGit?: GitRunner,
): WorktreeHost {
  return createWorktreeHost({
    config,
    workspaceOf: (sessionId) => {
      if (sessionId === 's1') return paths.root
      if (sessionId === 's2') return join(paths.root, 'packages', 'nested')
      return undefined
    },
    readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
    readRepository: (workspace) => readRepository(workspace),
    liveAgentCount: async () => 0,
    remove: (primary, path, force, signal) =>
      removeCheckout(primary, path, force, runGit === undefined ? {} : { run: runGit }, signal),
    ...(runGit === undefined ? {} : { runGit }),
    startSchedules: false,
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
  const normalize = (value: string): string =>
    process.platform === 'win32' ? value.replaceAll('\\', '/').toLowerCase() : value
  return list.some((entry) => normalize(entry) === normalize(wanted))
}

function expectPaths(list: readonly string[], wanted: string): void {
  expect(samePathList(list, wanted)).toBe(true)
}

function expectNoPath(list: readonly string[], wanted: string): void {
  expect(samePathList(list, wanted)).toBe(false)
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

  it('registers the five routes', () => {
    expect(routes.map((route) => route.path)).toEqual([
      WORKTREES_ROUTE,
      WORKTREE_DETAIL_ROUTE,
      WORKTREE_REPORTS_ROUTE,
      WORKTREE_SWEEP_ROUTE,
      WORKTREE_REMOVE_ROUTE,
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
    expect(registered).toHaveLength(5)
    expect(listeners.has('agent/created')).toBe(true)
    // The provider disappears: Cordis disposes the injected context's effects.
    for (const dispose of disposers.splice(0)) dispose()
    expect(registered).toHaveLength(0)
    // It comes back: the same callback must register the five routes again.
    injected[0]?.callback(ctx)
    expect(registered).toHaveLength(5)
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
    timeout: 120_000,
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
    timeout: 120_000,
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
    const recordingHost = hostFor(paths, CONFIG, recording)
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

  it('refuses a confirmation after an index-only staged change', { timeout: 120_000 }, async () => {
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

  it('makes a fingerprint unusable when the flagged file is no longer verifiable', {
    timeout: 120_000,
  }, async () => {
    const detail = await get(routes, WORKTREE_DETAIL_ROUTE, { session: 's1', path: paths.flagged })
    const payload = (await detail.json()) as DetailPayload
    expect(payload.confirmation).toBeDefined()
    expect(payload.worktree.status).toBe('unmerged')
    // The assume-unchanged file disappears: its content can no longer be verified.
    await rm(join(paths.flagged, 'flagged.txt'), { force: true })
    const stale = await post(routes, WORKTREE_REMOVE_ROUTE, {
      session: 's1',
      path: paths.flagged,
      confirm: true,
      fingerprint: payload.confirmation?.fingerprint,
    })
    expect(stale.status).toBe(409)
    const body = (await stale.json()) as { error?: string }
    expect(body.error).toContain('flagged file')
    expectPaths(worktreePaths(paths.root), paths.flagged)
  })

  it('creates one schedule for two directories of one common directory', async () => {
    const scheduled = createWorktreeHost({
      config: CONFIG,
      workspaceOf: (sessionId) => (sessionId === 's1' ? paths.root : undefined),
      readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
      readRepository: (workspace) => readRepository(workspace),
      liveAgentCount: async () => 0,
      remove: (primary, path, force, signal) => removeCheckout(primary, path, force, {}, signal),
      startSchedules: true,
      catchUpDelayMs: 1_000,
    })
    try {
      await scheduled.identify(paths.root)
      await scheduled.identify(join(paths.root, 'packages', 'nested'))
      expect(scheduled.targetCount()).toBe(1)
      expect(scheduled.scheduleCount()).toBe(1)
    } finally {
      scheduled.dispose()
    }
  })

  it('sweeps one repository once for two session directories and reports it', async () => {
    const before = await get(routes, WORKTREE_REPORTS_ROUTE, { session: 's2' })
    expect(((await before.json()) as ReportsPayload).reports).toEqual([])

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
    const after = await get(routes, WORKTREE_REPORTS_ROUTE, { session: 's2' })
    const payload = (await after.json()) as ReportsPayload
    expect(payload.reports).toHaveLength(1)
    expect(
      samePathList(payload.reports[0]?.removed.map((row) => row.path) ?? [], paths.merged),
    ).toBe(true)
    expect(payload.reports[0]?.kept.map((row) => row.status)).toContain('unmerged')
    expect(payload.reports[0]?.kept.map((row) => row.status)).toContain('detached')
    expect(payload.reports[0]?.kept.map((row) => row.status)).toContain('snapshot')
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

  it('runs the production sweep removal without --force', { timeout: 120_000 }, async () => {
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
      remove: (primary, path, force, signal) =>
        removeCheckout(primary, path, force, { run: recording }, signal),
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
    timeout: 120_000,
  }, async () => {
    const container = await mkdtemp(join(tmpdir(), 'worktrees-report-fail-'))
    temporary.push(container)
    const root = join(container, 'repo')
    await initRepo(root)
    const lane = join(container, 'lane-report')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-report', lane])
    await mkdir(join(root, '.dsh', 'worktrees'), { recursive: true })
    await writeFile(join(root, '.dsh', 'worktrees', 'reports'), 'not a directory\n', 'utf8')
    const failingHost = createWorktreeHost({
      config: CONFIG,
      workspaceOf: (sessionId) => (sessionId === 's1' ? root : undefined),
      readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
      readRepository: (workspace) => readRepository(workspace),
      liveAgentCount: async () => 0,
      remove: (primary, path, force, signal) => removeCheckout(primary, path, force, {}, signal),
      startSchedules: false,
    })
    try {
      const failingRoutes = createWorktreeRoutes(failingHost.routes)
      const sweep = await post(failingRoutes, WORKTREE_SWEEP_ROUTE, { session: 's1' })
      const swept = (await sweep.json()) as {
        report: { removed: Array<{ path: string }> }
        reportError?: string
      }
      // The removal decision is independent of the failed write.
      expect(swept.report.removed).toHaveLength(1)
      expect(swept.reportError).toBeTruthy()
      expectNoPath(worktreePaths(root), lane)
      const reports = await get(failingRoutes, WORKTREE_REPORTS_ROUTE, { session: 's1' })
      const payload = (await reports.json()) as ReportsPayload
      expect(payload.reports).toEqual([])
      expect(payload.failure?.message).toBeTruthy()
    } finally {
      failingHost.dispose()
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
