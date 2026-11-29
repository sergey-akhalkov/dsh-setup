import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { decodeOverview, decodeSizes } from '../src/client/panel.ts'
import { readRepository, removeCheckout, resolveRepositoryIdentity } from '../src/host/git.ts'
import {
  createWorktreeHost,
  type WorktreeHost,
  type WorktreeHostOptions,
} from '../src/host/index.ts'
import {
  createWorktreeRoutes,
  type FetchRoute,
  type ListPayload,
  type OverviewPayload,
  WORKTREE_OVERVIEW_ROUTE,
  WORKTREE_REPORTS_ROUTE,
  WORKTREE_SIZES_ROUTE,
  WORKTREE_SWEEP_ROUTE,
  WORKTREES_ROUTE,
} from '../src/host/routes.ts'
import { measureCheckout } from '../src/host/sizes.ts'

const temporary: string[] = []

afterAll(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((directory) =>
        rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).catch(
          () => undefined,
        ),
      ),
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
  git(root, ['config', 'user.name', 'overview test'])
  await writeFile(join(root, 'README.md'), '# fixture\n', 'utf8')
  git(root, ['add', '.'])
  git(root, ['commit', '-qm', 'fixture'])
}

interface Fixture {
  readonly container: string
  readonly root: string
  readonly lane: string
}

async function fixture(): Promise<Fixture> {
  const container = await mkdtemp(join(tmpdir(), 'worktrees-overview-'))
  temporary.push(container)
  const root = join(container, 'repo')
  await initRepo(root)
  const lane = join(container, 'lane-merged')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-merged', lane])
  await writeFile(join(lane, 'lane.txt'), 'a'.repeat(300), 'utf8')
  git(lane, ['add', '.'])
  git(lane, ['commit', '-qm', 'lane work'])
  git(root, ['merge', '-q', '--ff-only', 'lane-merged'])
  return { container, root, lane }
}

function hostFor(
  fixturePaths: { readonly root: string },
  options: Partial<WorktreeHostOptions> = {},
): WorktreeHost {
  return createWorktreeHost({
    config: { staleDays: 7, sweepAt: '04:00', autoRemove: 'managed', minIdleMinutes: 0 },
    workspaceOf: (sessionId) => {
      if (sessionId === 's1') return fixturePaths.root
      if (sessionId === 's2') return join(fixturePaths.root, 'packages', 'nested')
      return undefined
    },
    readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
    readRepository: (workspace) => readRepository(workspace),
    liveAgentCount: async () => 0,
    liveAgentCountNow: () => 0,
    remove: (primary, path, force, signal) => removeCheckout(primary, path, force, {}, signal),
    reportRoot: join(fixturePaths.root, '..', basename(fixturePaths.root) + '-reports'),
    startSchedules: false,
    ...options,
  })
}

/** Compare two fixture paths through their canonical form (short 8.3 vs long). */
function sameCanonicalPath(left: string, right: string): boolean {
  const canonical = (value: string): string => {
    let current = resolve(value)
    const missing: string[] = []
    for (;;) {
      try {
        const real = realpathSync.native(current)
        const whole = missing.length === 0 ? real : join(real, ...missing.reverse())
        return process.platform === 'win32' ? whole.toLowerCase() : whole
      } catch {
        const parent = dirname(current)
        if (parent === current) {
          const lexical = resolve(value)
          return process.platform === 'win32' ? lexical.toLowerCase() : lexical
        }
        missing.push(basename(current))
        current = parent
      }
    }
  }
  return canonical(left) === canonical(right)
}

function routeOf(routes: readonly FetchRoute[], path: string): FetchRoute {
  const route = routes.find((entry) => entry.path === path)
  if (route === undefined) throw new Error(`no route ${path}`)
  return route
}

async function get(
  routes: readonly FetchRoute[],
  path: string,
  params: Record<string, string> = {},
): Promise<Response> {
  const query = new URLSearchParams(params).toString()
  return routeOf(routes, path).fetch(new Request(`http://host${path}?${query}`))
}

async function post(
  routes: readonly FetchRoute[],
  path: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return routeOf(routes, path).fetch(
    new Request(`http://host${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

describe('workspaces overview', { timeout: 120_000 }, () => {
  it('returns an empty overview for a host with no registered workspace', async () => {
    const host = hostFor({ root: join(tmpdir(), 'unused-overview-root') })
    try {
      const routes = createWorktreeRoutes(host.routes)
      const response = await get(routes, WORKTREE_OVERVIEW_ROUTE)
      expect(response.status).toBe(200)
      const payload = (await response.json()) as OverviewPayload
      expect(payload.current).toBeNull()
      expect(payload.workspaces).toEqual([])
    } finally {
      host.dispose()
    }
  })

  it('resolves the primary checkout and base branch of the current workspace', async () => {
    const paths = await fixture()
    const host = hostFor(paths)
    try {
      await host.identify(paths.root)
      const routes = createWorktreeRoutes(host.routes)
      const response = await get(routes, WORKTREE_OVERVIEW_ROUTE, { session: 's1' })
      expect(response.status).toBe(200)
      const payload = (await response.json()) as OverviewPayload
      // The Client decoder accepts the exact Host wire shape.
      expect(decodeOverview(payload)).toEqual(payload)
      expect(payload.workspaces).toHaveLength(1)
      const row = payload.workspaces[0]
      expect(row?.name).toBe(basename(paths.root))
      expect(sameCanonicalPath(row?.primary ?? '', paths.root)).toBe(true)
      expect(row?.base).toBe('main')
      expect(row?.current).toBe(true)
      expect(row?.linked).toBe(1)
      expect(row?.liveAgents).toBe(0)
      expect(row?.safe.count).toBe(1)
      expect(row?.review.count).toBe(0)
      expect(row?.inUse.count).toBe(0)
      expect(payload.current).toBe(row?.id)
    } finally {
      host.dispose()
    }
  })

  it('counts a row without an issuable confirmation as in use, like the cleanup sheet', async () => {
    const paths = await fixture()
    const flagged = join(paths.container, 'lane-flagged')
    git(paths.root, ['worktree', 'add', '-q', '-b', 'lane-flagged', flagged])
    await writeFile(join(flagged, 'flag.txt'), 'committed\n', 'utf8')
    git(flagged, ['add', 'flag.txt'])
    git(flagged, ['commit', '-qm', 'flagged work'])
    git(flagged, ['update-index', '--assume-unchanged', 'flag.txt'])
    await writeFile(join(flagged, 'flag.txt'), 'edited\n', 'utf8')
    const host = hostFor(paths)
    try {
      await host.identify(paths.root)
      const payload = (await (
        await get(createWorktreeRoutes(host.routes), WORKTREE_OVERVIEW_ROUTE, { session: 's1' })
      ).json()) as OverviewPayload
      const row = payload.workspaces[0]
      expect(row?.linked).toBe(2)
      expect(row?.safe.count).toBe(1)
      // The flagged edit cannot receive a force confirmation, so it is locked
      // in the same bucket as the cleanup sheet instead of counted as review.
      expect(row?.review.count).toBe(0)
      expect(row?.inUse.count).toBe(1)
    } finally {
      host.dispose()
    }
  })

  it('dedupes two session directories of one Git common directory into one row', async () => {
    const paths = await fixture()
    await mkdir(join(paths.root, 'packages', 'nested'), { recursive: true })
    const host = hostFor(paths)
    try {
      await host.identify(paths.root)
      await host.identify(join(paths.root, 'packages', 'nested'))
      expect(host.targetCount()).toBe(1)
      const routes = createWorktreeRoutes(host.routes)
      const payload = (await (
        await get(routes, WORKTREE_OVERVIEW_ROUTE, { session: 's2' })
      ).json()) as OverviewPayload
      expect(payload.workspaces).toHaveLength(1)
      expect(payload.workspaces[0]?.current).toBe(true)
    } finally {
      host.dispose()
    }
  })

  it('waits for a delayed catalog enrollment before listing workspaces', async () => {
    const first = await fixture()
    const second = await fixture()
    const host = hostFor(first, {
      readIdentity: async (workspace) => {
        // Delay only the second catalog discovery, as a slow identity read does.
        if (workspace === second.root) {
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return resolveRepositoryIdentity(workspace)
      },
    })
    try {
      const one = host.enroll(first.root)
      const two = host.enroll(second.root)
      const response = get(createWorktreeRoutes(host.routes), WORKTREE_OVERVIEW_ROUTE)
      const payload = (await (await response).json()) as OverviewPayload
      await Promise.all([one, two])
      expect(payload.workspaces).toHaveLength(2)
      // An idle catalog enrollment must not arm a sweep schedule.
      expect(host.scheduleCount()).toBe(0)
    } finally {
      host.dispose()
    }
  })

  it('accepts no caller-supplied path and refuses an unknown workspace id', async () => {
    const paths = await fixture()
    const host = hostFor(paths)
    try {
      await host.identify(paths.root)
      const routes = createWorktreeRoutes(host.routes)
      const unknown = await get(routes, WORKTREE_OVERVIEW_ROUTE, {
        workspace: '0000000000000000',
      })
      expect(unknown.status).toBe(400)
      // A `path` parameter is not a workspace selector.
      const injected = await get(routes, WORKTREE_OVERVIEW_ROUTE, {
        session: 's1',
        path: join(paths.container, 'somewhere-else'),
      })
      expect(injected.status).toBe(200)
      const payload = (await injected.json()) as OverviewPayload
      expect(payload.workspaces).toHaveLength(1)
      expect(payload.workspaces[0]?.primary).not.toContain('somewhere-else')
    } finally {
      host.dispose()
    }
  })

  it('excludes a nested checkout enrolled after the parent was measured', async () => {
    const container = await mkdtemp(join(tmpdir(), 'worktrees-nested-order-'))
    temporary.push(container)
    const parentRoot = join(container, 'parent')
    await initRepo(parentRoot)
    await writeFile(join(parentRoot, 'own.txt'), 'a'.repeat(100), 'utf8')
    git(parentRoot, ['add', 'own.txt'])
    git(parentRoot, ['commit', '-qm', 'own work'])
    const childRoot = join(container, 'child')
    await initRepo(childRoot)
    const nested = join(parentRoot, 'checkouts', 'nested')
    await mkdir(join(parentRoot, 'checkouts'), { recursive: true })
    git(childRoot, ['worktree', 'add', '-q', '-b', 'lane-nested', nested])
    await writeFile(join(nested, 'nested.txt'), 'b'.repeat(700), 'utf8')
    const host = hostFor({ root: parentRoot })
    try {
      const routes = createWorktreeRoutes(host.routes)
      const measuredFirst = (await (
        await post(routes, WORKTREE_SIZES_ROUTE, { session: 's1', rescan: true })
      ).json()) as { sizes: { path: string; size: { bytes: number } | null }[] }
      const parentFirst = measuredFirst.sizes.find((entry) =>
        sameCanonicalPath(entry.path, parentRoot),
      )?.size?.bytes
      // The child workspace is enrolled only after the parent scan: the next
      // scan must treat its checkout as an ownership boundary.
      await host.enroll(childRoot)
      const measuredSecond = (await (
        await post(routes, WORKTREE_SIZES_ROUTE, { session: 's1', rescan: true })
      ).json()) as { sizes: { path: string; size: { bytes: number } | null }[] }
      const parentSecond = measuredSecond.sizes.find((entry) =>
        sameCanonicalPath(entry.path, parentRoot),
      )?.size?.bytes
      const wanted = await measureCheckout({ root: parentRoot, excludeRoots: [nested] })
      expect(parentSecond).toBe(wanted.bytes)
      expect(parentFirst).toBeGreaterThan(parentSecond ?? 0)
      // The nested checkout itself belongs to the child workspace's scan.
      const overview = (await (
        await get(routes, WORKTREE_OVERVIEW_ROUTE, { session: 's1' })
      ).json()) as OverviewPayload
      const childRow = overview.workspaces.find((row) => sameCanonicalPath(row.primary, childRoot))
      expect(childRow).toBeDefined()
      const childSizes = (await (
        await post(routes, WORKTREE_SIZES_ROUTE, { workspace: childRow?.id ?? '', rescan: true })
      ).json()) as { sizes: { path: string; size: { bytes: number } | null }[] }
      const nestedSize = childSizes.sizes.find((entry) => sameCanonicalPath(entry.path, nested))
      expect(nestedSize?.size?.bytes).toBe((await measureCheckout({ root: nested })).bytes)
    } finally {
      host.dispose()
    }
  })

  it('measures the linked total, keeps the primary out of it, and rescan retains the cache', async () => {
    const paths = await fixture()
    const host = hostFor(paths)
    try {
      await host.identify(paths.root)
      const routes = createWorktreeRoutes(host.routes)
      const wanted = await measureCheckout({ root: paths.lane })
      const measured = await post(routes, WORKTREE_SIZES_ROUTE, {
        session: 's1',
        rescan: true,
      })
      expect(measured.status).toBe(200)
      const sizes = (await measured.json()) as {
        sizes: { path: string; size: { bytes: number } | null }[]
      }
      expect(decodeSizes(sizes)).toEqual(sizes)
      const laneSize = sizes.sizes.find((entry) => sameCanonicalPath(entry.path, paths.lane))
      expect(laneSize?.size?.bytes).toBeGreaterThanOrEqual(300)
      expect(laneSize?.size?.bytes).toBe(wanted.bytes)

      const overview = (await (
        await get(routes, WORKTREE_OVERVIEW_ROUTE, { session: 's1' })
      ).json()) as OverviewPayload
      const row = overview.workspaces[0]
      expect(row?.total?.bytes).toBe(wanted.bytes)
      expect(row?.primary).not.toBe(paths.lane)
      const list = (await (
        await get(routes, WORKTREES_ROUTE, { session: 's1' })
      ).json()) as ListPayload
      const primaryRow = list.worktrees.find((entry) => entry.primary)
      const laneRow = list.worktrees.find((entry) => sameCanonicalPath(entry.path, paths.lane))
      expect(laneRow?.size?.bytes).toBe(wanted.bytes)
      // The primary checkout carries its own size but is not part of the linked total.
      expect(primaryRow?.size?.bytes).toBeGreaterThan(0)
      expect(row?.total?.bytes).toBe(wanted.bytes)
    } finally {
      host.dispose()
    }
  })

  it('sums the safe, review, and in-use sizes to the linked total', async () => {
    const paths = await fixture()
    const review = join(paths.container, 'wt-manual')
    git(paths.root, ['worktree', 'add', '-q', '-b', 'feature/manual', review])
    const locked = join(paths.container, 'lane-locked')
    git(paths.root, ['worktree', 'add', '-q', '-b', 'lane-locked', locked])
    git(paths.root, ['worktree', 'lock', locked])
    const host = hostFor(paths)
    try {
      await host.identify(paths.root)
      const routes = createWorktreeRoutes(host.routes)
      expect(
        (await post(routes, WORKTREE_SIZES_ROUTE, { session: 's1', rescan: true })).status,
      ).toBe(200)
      const payload = (await (
        await get(routes, WORKTREE_OVERVIEW_ROUTE, { session: 's1' })
      ).json()) as OverviewPayload
      const row = payload.workspaces[0]
      expect(row?.safe.count).toBe(1)
      expect(row?.review.count).toBe(1)
      expect(row?.inUse.count).toBe(1)
      const sum =
        (row?.safe.size?.bytes ?? 0) +
        (row?.review.size?.bytes ?? 0) +
        (row?.inUse.size?.bytes ?? 0)
      // The categories partition the linked rows, so the bar and the total
      // describe the same bytes before any display rounding.
      expect(row?.total?.bytes).toBe(sum)
      expect(row?.total?.partial).toBe(false)
    } finally {
      host.dispose()
    }
  })

  it('refuses a retained identifier after its primary path is reused', async () => {
    const paths = await fixture()
    const host = hostFor(paths)
    try {
      await host.identify(paths.root)
      const routes = createWorktreeRoutes(host.routes)
      const overview = (await (
        await get(routes, WORKTREE_OVERVIEW_ROUTE, { session: 's1' })
      ).json()) as OverviewPayload
      const id = overview.workspaces[0]?.id
      expect(id).toBeDefined()

      // Reuse the enrolled primary path as a linked checkout of another
      // repository: its common directory differs from the enrolled one.
      await rename(paths.root, `${paths.root}-old`)
      const other = join(paths.container, 'repo-b')
      await initRepo(other)
      git(other, ['worktree', 'add', '-q', '-b', 'lane-replacement', paths.root])
      await writeFile(join(paths.root, 'replacement.txt'), 'replacement\n', 'utf8')
      git(paths.root, ['add', '.'])
      git(paths.root, ['commit', '-qm', 'replacement work'])

      for (const route of [WORKTREES_ROUTE, WORKTREE_REPORTS_ROUTE]) {
        const response = await get(routes, route, { workspace: id ?? '' })
        expect(response.status).toBe(400)
      }
      const swept = await post(routes, WORKTREE_SWEEP_ROUTE, { workspace: id ?? '' })
      expect(swept.status).toBe(400)
      // The replacement repository is untouched and still has its lane.
      const listed = git(other, ['worktree', 'list', '--porcelain'])
        .split('\n')
        .filter((line) => line.startsWith('worktree '))
        .map((line) => line.slice('worktree '.length))
      expect(listed.some((entry) => sameCanonicalPath(entry, paths.root))).toBe(true)
    } finally {
      host.dispose()
    }
  })
  it('keeps a retained workspace addressable by its Host-issued id after its session ends', async () => {
    const paths = await fixture()
    let live = true
    const host = hostFor(paths, {
      workspaceOf: (sessionId) => (live && sessionId === 's1' ? paths.root : undefined),
    })
    try {
      await host.identify(paths.root)
      const routes = createWorktreeRoutes(host.routes)
      const overview = (await (
        await get(routes, WORKTREE_OVERVIEW_ROUTE, { session: 's1' })
      ).json()) as OverviewPayload
      const id = overview.workspaces[0]?.id
      expect(id).toBeDefined()
      live = false
      expect((await get(routes, WORKTREE_OVERVIEW_ROUTE, { session: 's1' })).status).toBe(400)
      const retained = await get(routes, WORKTREES_ROUTE, { workspace: id ?? '' })
      expect(retained.status).toBe(200)
      const list = (await retained.json()) as ListPayload
      expect(sameCanonicalPath(list.repo.primary, paths.root)).toBe(true)
      expect((await get(routes, WORKTREES_ROUTE, { workspace: 'nope' })).status).toBe(400)
    } finally {
      host.dispose()
    }
  })
})
