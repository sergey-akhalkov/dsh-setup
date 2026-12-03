import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { readRepository, removeCheckout, resolveRepositoryIdentity } from '../src/host/git.ts'
import { apply, createWorktreeHost } from '../src/host/index.ts'
import {
  createWorktreeRoutes,
  type DetailPayload,
  type FetchRoute,
  type ListPayload,
  type ReportsPayload,
  WORKTREE_DETAIL_ROUTE,
  WORKTREE_REMOVE_ROUTE,
  WORKTREE_REPORTS_ROUTE,
  WORKTREE_SWEEP_ROUTE,
  WORKTREES_ROUTE,
} from '../src/host/routes.ts'

/**
 * Acceptance for the worktree cleanup change, run in a throwaway DSH_HOME with
 * the real Host wiring, real Git repositories, the real discovery path through
 * `apply`, and the built vendored Client.
 *
 * The durable record is written to `openspec/changes/add-worktree-cleanup/
 * acceptance.json` only when `DSH_ACCEPTANCE_RECORD=1` (so a plain `pnpm test`
 * never rewrites a tracked file); otherwise it goes to `.dsh/design/`.
 */

const repoRoot = join(import.meta.dirname, '..', '..', '..')
const temporary: string[] = []
let actualReports: ReportsPayload | undefined
let actualContainer = ''

interface KeptRow {
  path: string
  status: string
  reason: string
  error?: string
}

interface ScenarioRecord {
  scenario: string
  status: 'pass' | 'fail'
  reports?: string[]
  removed?: string[]
  kept?: KeptRow[]
  before?: string[]
  after?: string[]
  branchesBefore?: string[]
  branchesAfter?: string[]
  note?: string
}

const record: { change: string; gate: Record<string, string>; scenarios: ScenarioRecord[] } = {
  change: 'add-worktree-cleanup',
  gate: {
    environment: 'throwaway DSH_HOME; real Git repositories; built Host and Client',
    command:
      'DSH_ACCEPTANCE_RECORD=1 pnpm exec vitest run packages/plugin-worktrees/test/acceptance.test.ts',
  },
  scenarios: [],
}

/**
 * The recorder owns `change`, `gate`, and `scenarios`; every other section
 * (the live acceptance and parity evidence) belongs to its own writer and is
 * preserved across a rerun.
 */
export function mergeAcceptanceRecord(
  existing: unknown,
  owned: typeof record,
): Record<string, unknown> {
  const previous =
    existing !== null && typeof existing === 'object' ? (existing as Record<string, unknown>) : {}
  return { ...previous, ...owned }
}

it('preserves acceptance sections owned by other writers', () => {
  const merged = mergeAcceptanceRecord(
    { task93: { result: 'pass' }, change: 'old', scenarios: ['old'] },
    record,
  )
  expect(merged.task93).toEqual({ result: 'pass' })
  expect(merged.change).toBe('add-worktree-cleanup')
  expect(merged.scenarios).toEqual([])
})

afterAll(async () => {
  const target =
    process.env.DSH_ACCEPTANCE_RECORD === '1'
      ? join(repoRoot, 'openspec', 'changes', 'add-worktree-cleanup', 'acceptance.json')
      : join(repoRoot, '.dsh', 'design', 'acceptance-worktree-cleanup.json')
  await mkdir(join(target, '..'), { recursive: true })
  let existing: unknown
  try {
    existing = JSON.parse(await readFile(target, 'utf8')) as unknown
  } catch {
    existing = undefined
  }
  await writeFile(
    target,
    `${JSON.stringify(mergeAcceptanceRecord(existing, record), null, 2)}\n`,
    'utf8',
  )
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

async function initRepo(root: string, branch = 'main'): Promise<void> {
  await mkdir(root, { recursive: true })
  git(root, ['init', '-q', '-b', branch])
  git(root, ['config', 'user.email', 'test@example.invalid'])
  git(root, ['config', 'user.name', 'worktree acceptance'])
  git(root, ['config', 'commit.gpgsign', 'false'])
  await writeFile(join(root, 'README.md'), '# fixture\n', 'utf8')
  await writeFile(join(root, '.gitignore'), '.dsh/\n', 'utf8')
  git(root, ['add', '.'])
  git(root, ['commit', '-qm', 'fixture'])
}

function worktreePaths(root: string): string[] {
  return git(root, ['worktree', 'list', '--porcelain'])
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length))
}

function branchRefs(root: string): string[] {
  return git(root, ['for-each-ref', '--format=%(refname)', 'refs/heads'])
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

function normalize(value: string): string {
  // The OS can report a temp path in its short (8.3) form while Git reports the
  // long form; compare both through their canonical path. A removed checkout
  // resolves through its nearest existing ancestor.
  let current = resolve(value)
  const missing: string[] = []
  for (;;) {
    try {
      const real = realpathSync.native(current)
      const whole = missing.length === 0 ? real : join(real, ...missing.reverse())
      return whole.replaceAll('\\', '/').toLowerCase()
    } catch {
      const parent = dirname(current)
      if (parent === current) return resolve(value).replaceAll('\\', '/').toLowerCase()
      missing.push(basename(current))
      current = parent
    }
  }
}

/** A path relative to the fixture container, with `<fixture>` standing in. */
function relative(container: string, absolute: string): string {
  const root = normalize(container)
  return normalize(absolute).replace(root, '<fixture>')
}

function inventory(container: string, paths: readonly string[]): string[] {
  return paths.map((path) => relative(container, path)).sort()
}

function suffixUnder(container: string, path: string): string {
  return relative(container, path).replace('<fixture>', '')
}

function containsPath(list: readonly string[], wanted: string): boolean {
  return list.some((entry) => normalize(entry) === normalize(wanted))
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function reportFiles(root: string): Promise<string[]> {
  const stateRoot = join(root, '..', basename(root) + '-reports')
  try {
    const names: string[] = []
    for (const entry of await readdir(stateRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      names.push(
        ...(await readdir(join(stateRoot, entry.name))).map((name) => `${entry.name}/${name}`),
      )
    }
    return names.sort()
  } catch {
    return []
  }
}

/** The catch-up delay plus a full repository read under a loaded runner. */
const REPORT_WAIT_MS = 120_000

function reportRows(
  rows: readonly { path: string; status: string; reason: string; error?: string }[],
  container: string,
): KeptRow[] {
  const sanitize = (text: string): string =>
    text.replaceAll(container, '<fixture>').replaceAll(container.replaceAll('\\', '/'), '<fixture>')
  return rows.map((row) => ({
    path: relative(container, row.path),
    status: row.status,
    reason: sanitize(row.reason),
    ...(row.error === undefined ? {} : { error: sanitize(row.error) }),
  }))
}

function routeOf(routes: readonly FetchRoute[], path: string): FetchRoute {
  const route = routes.find((entry) => entry.path === path)
  if (route === undefined) throw new Error(`no route ${path}`)
  return route
}

async function call(
  routes: readonly FetchRoute[],
  path: string,
  body: Record<string, unknown> | undefined,
  query: Record<string, string> = {},
): Promise<Response> {
  const url = `http://host${path}?${new URLSearchParams(query).toString()}`
  return routeOf(routes, path).fetch(
    new Request(url, {
      method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    }),
  )
}

/** Wait for the startup report through the reports route (loaded runners are slow). */
async function waitForReports(
  routes: readonly FetchRoute[],
  session: string,
): Promise<ReportsPayload> {
  const started = Date.now()
  for (;;) {
    const response = await call(routes, WORKTREE_REPORTS_ROUTE, undefined, { session })
    const payload = (await response.json()) as ReportsPayload
    if (payload.reports.length > 0 || Date.now() - started > REPORT_WAIT_MS) return payload
    await sleep(500)
  }
}

interface Fixture {
  readonly container: string
  readonly root: string
  readonly merged: string
  readonly unmerged: string
  readonly modified: string
  readonly locked: string
  readonly detached: string
  readonly parent: string
  readonly snapshotLane: string
  readonly nestedSnapshot: string
}

/** A repository with every kept class, a nested snapshot lane, and one eligible lane. */
async function createFixture(prefix = 'worktrees-acceptance-'): Promise<Fixture> {
  const container = await mkdtemp(join(tmpdir(), prefix))
  temporary.push(container)
  const root = join(container, 'repo')
  await initRepo(root)
  const lane = (name: string): string => join(container, name)

  const merged = lane('lane-merged')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-merged', merged])
  await writeFile(join(merged, 'merged.txt'), 'merged\n', 'utf8')
  git(merged, ['add', '.'])
  git(merged, ['commit', '-qm', 'lane work'])
  git(root, ['merge', '-q', '--ff-only', 'lane-merged'])

  const unmerged = lane('lane-unmerged')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-unmerged', unmerged])
  await writeFile(join(unmerged, 'unmerged.txt'), 'unmerged\n', 'utf8')
  git(unmerged, ['add', '.'])
  git(unmerged, ['commit', '-qm', 'unmerged work'])

  const modified = lane('lane-modified')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-modified', modified])
  await writeFile(join(modified, 'README.md'), 'edited\n', 'utf8')

  const locked = lane('lane-locked')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-locked', locked])
  git(root, ['worktree', 'lock', locked])

  const detached = lane('wt-detached')
  git(root, ['worktree', 'add', '-q', '--detach', detached, 'HEAD'])

  const parent = lane('lane-parent')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-parent', parent])
  await writeFile(join(parent, 'parent.txt'), 'parent\n', 'utf8')
  git(parent, ['add', '.'])
  git(parent, ['commit', '-qm', 'parent work'])
  git(root, ['merge', '-q', '--ff-only', 'lane-parent'])
  await mkdir(join(parent, '.dsh'), { recursive: true })
  git(parent, ['worktree', 'add', '-q', '--detach', join(parent, '.dsh', 'child'), 'HEAD'])

  const snapshotLane = lane('lane-snapshot')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-snapshot', snapshotLane])
  await writeFile(join(snapshotLane, 'snapshot-lane.txt'), 'snapshot lane\n', 'utf8')
  git(snapshotLane, ['add', '.'])
  git(snapshotLane, ['commit', '-qm', 'snapshot lane work'])
  git(root, ['merge', '-q', '--ff-only', 'lane-snapshot'])
  await mkdir(join(snapshotLane, '.dsh', 'workflows', 'snapshots'), { recursive: true })
  const nestedSnapshot = join(snapshotLane, '.dsh', 'workflows', 'snapshots', 's-1')
  git(snapshotLane, ['worktree', 'add', '-q', '--detach', nestedSnapshot, 'HEAD'])

  return {
    container,
    root,
    merged,
    unmerged,
    modified,
    locked,
    detached,
    parent,
    snapshotLane,
    nestedSnapshot,
  }
}

interface Harness {
  readonly routes: FetchRoute[]
  readonly live: { running: boolean }
  dispose(): void
}

/** A Host with the real seams and the schedule disabled (dedicated tests use apply). */
function harnessFor(
  root: string,
  options: { autoRemove?: 'managed' | 'all' | 'off' } = {},
): Harness {
  const live = { running: false }
  const host = createWorktreeHost({
    config: {
      staleDays: 7,
      sweepAt: '04:00',
      autoRemove: options.autoRemove ?? 'managed',
      minIdleMinutes: 0,
    },
    workspaceOf: (sessionId) => (sessionId === 'session-1' ? root : undefined),
    readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
    readRepository: (workspace) => readRepository(workspace),
    liveAgentCount: async () => (live.running ? 1 : 0),
    remove: (primary, path, force, signal) => removeCheckout(primary, path, force, {}, signal),
    reportRoot: join(root, '..', basename(root) + '-reports'),
    startSchedules: false,
  })
  return {
    routes: createWorktreeRoutes(host.routes),
    live,
    dispose: () => host.dispose(),
  }
}

interface ApplyHarness extends Harness {
  /** Emit `agent/created` for a new session directory after mount. */
  emitAgent(sessionId: string, cwd: string): void
}

/** The real plugin entry with fake Host services: discovery runs through `apply`. */
async function applyHarness(root: string): Promise<ApplyHarness> {
  const routes: FetchRoute[] = []
  const disposers: Array<() => void> = []
  const live = { running: true }
  const agentsById = new Map<string, { readonly cwd: string }>([['session-1', { cwd: root }]])
  const listeners = new Map<string, (payload: { agent?: { session: { id: string } } }) => void>()
  const statusOf = (id: string): string =>
    id === 'session-1' && !live.running ? 'idle' : 'running'
  const toAgent = (id: string) => ({ session: { id }, status: statusOf(id) })
  const agents = {
    list: () => [...agentsById.keys()].map(toAgent),
    get: (id: string) => (agentsById.has(id) ? toAgent(id) : undefined),
  }
  const workingDirectory = {
    get: (session: { id: string }) => {
      const entry = agentsById.get(session.id)
      if (entry === undefined) throw new Error('the session is not known')
      return entry.cwd
    },
  }
  const connection = {
    fetch: {
      register: (route: FetchRoute) => {
        routes.push(route)
        return () => undefined
      },
    },
  }
  const ctx = {
    get: (name: string) =>
      name === 'agents'
        ? agents
        : name === 'workingDirectory'
          ? workingDirectory
          : name === 'connection'
            ? connection
            : undefined,
    effect: (callback: () => () => void) => {
      disposers.push(callback())
      return () => undefined
    },
    on: (event: string, callback: (payload: { agent?: { session: { id: string } } }) => void) => {
      listeners.set(event, callback)
    },
    inject: (_deps: readonly string[], callback: (ctx: unknown) => void) => {
      callback(ctx)
      return () => undefined
    },
  }
  const previousHome = process.env.DSH_HOME
  const previousReportRoot = process.env.DSH_SETUP_WORKTREE_REPORT_ROOT
  const home = await mkdtemp(join(tmpdir(), 'worktrees-acceptance-home-'))
  temporary.push(home)
  process.env.DSH_HOME = home
  process.env.DSH_SETUP_WORKTREE_REPORT_ROOT = join(root, '..', basename(root) + '-reports')
  try {
    apply(ctx as never, {
      staleDays: 7,
      sweepAt: '04:00',
      autoRemove: 'managed',
      minIdleMinutes: 0,
    })
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    if (previousReportRoot === undefined) delete process.env.DSH_SETUP_WORKTREE_REPORT_ROOT
    else process.env.DSH_SETUP_WORKTREE_REPORT_ROOT = previousReportRoot
  }
  return {
    routes,
    live,
    emitAgent(sessionId, cwd) {
      agentsById.set(sessionId, { cwd })
      listeners.get('agent/created')?.({ agent: { session: { id: sessionId } } })
    },
    dispose: () => {
      for (const dispose of disposers) dispose()
    },
  }
}

describe('acceptance: worktree cleanup', { retry: 0 }, () => {
  it('discovers the workspace through a live agent, keeps the lane, then removes only it on the retained target', {
    timeout: 180_000,
  }, async () => {
    const fixture = await createFixture()
    actualContainer = fixture.container
    const harness = await applyHarness(fixture.root)
    const routes = harness.routes
    try {
      expect(routes.map((route) => route.path)).toContain(WORKTREES_ROUTE)
      const before = worktreePaths(fixture.root)
      const branchesBefore = branchRefs(fixture.root)

      // Discovery runs through apply; its catch-up sweep must keep the lane.
      const startup = await waitForReports(routes, 'session-1')
      expect(startup.reports.length).toBeGreaterThanOrEqual(1)
      const startupReport = startup.reports[startup.reports.length - 1]
      expect(startupReport?.trigger).toBe('startup')
      const keptByAgent = startupReport?.kept.find(
        (row) => normalize(row.path) === normalize(fixture.merged),
      )
      expect(keptByAgent?.status).toBe('in use')
      expect(keptByAgent?.reason).toContain('running a turn')
      expect(containsPath(worktreePaths(fixture.root), fixture.merged)).toBe(true)

      // The agent's turn ends; the retained target sweeps again.
      harness.live.running = false
      const sweepResponse = await call(routes, WORKTREE_SWEEP_ROUTE, { session: 'session-1' })
      expect(sweepResponse.status).toBe(200)
      const swept = (await sweepResponse.json()) as {
        report: {
          trigger: string
          removed: Array<{ path: string; status: string; reason: string }>
          kept: Array<{ path: string; status: string; reason: string }>
        }
      }
      expect(swept.report.trigger).toBe('manual')
      expect(swept.report.removed.map((row) => normalize(row.path))).toEqual([
        normalize(fixture.merged),
      ])

      const after = worktreePaths(fixture.root)
      const removed = inventory(fixture.container, before).filter(
        (path) => !inventory(fixture.container, after).includes(path),
      )
      expect(removed).toEqual([relative(fixture.container, fixture.merged)])
      const branchesAfter = branchRefs(fixture.root)
      expect(branchesAfter).toEqual(branchesBefore)

      const expectedKept: Array<[string, string, string?]> = [
        ['/repo', 'primary'],
        ['/lane-unmerged', 'unmerged'],
        ['/lane-modified', 'modified'],
        ['/lane-locked', 'locked'],
        ['/wt-detached', 'detached'],
        ['/lane-parent', 'in use', 'contains the registered worktree'],
        ['/lane-parent/.dsh/child', 'detached'],
        ['/lane-snapshot', 'in use', 'contains the registered worktree'],
        ['/lane-snapshot/.dsh/workflows/snapshots/s-1', 'snapshot', 'workflow review snapshot'],
      ]
      for (const [suffix, status, reason] of expectedKept) {
        const row = swept.report.kept.find(
          (entry) => suffixUnder(fixture.container, entry.path) === suffix,
        )
        expect(row, `kept ${suffix}`).toBeDefined()
        expect(row?.status, suffix).toBe(status)
        expect(row?.reason, suffix).toBeTruthy()
        if (reason !== undefined) expect(row?.reason, suffix).toContain(reason)
      }
      expect(swept.report.kept).toHaveLength(expectedKept.length)

      const reportsResponse = await call(routes, WORKTREE_REPORTS_ROUTE, undefined, {
        session: 'session-1',
      })
      const reports = (await reportsResponse.json()) as ReportsPayload
      expect(reports.reports.length).toBeGreaterThanOrEqual(2)
      expect(reports.failure).toBeUndefined()
      actualReports = {
        ...reports,
        reports: reports.reports.map((report) => ({
          ...report,
          removed: reportRows(report.removed, fixture.container),
          kept: reportRows(report.kept, fixture.container),
          failed: reportRows(report.failed, fixture.container),
        })),
      }
      record.scenarios.push({
        scenario:
          'live agent discovery keeps the lane; its ended turn removes only that lane on the retained target',
        status: 'pass',
        reports: await reportFiles(fixture.root),
        removed: [relative(fixture.container, fixture.merged)],
        kept: reportRows(swept.report.kept, fixture.container),
        before: inventory(fixture.container, before),
        after: inventory(fixture.container, after),
        branchesBefore,
        branchesAfter,
      })
    } finally {
      harness.dispose()
    }
  })

  it('schedules a sweep for a workspace an agent identifies after mount', {
    timeout: 180_000,
  }, async () => {
    const first = await createFixture('worktrees-acceptance-mount-')
    const harness = await applyHarness(first.root)
    const container = await mkdtemp(join(tmpdir(), 'worktrees-acceptance-late-'))
    temporary.push(container)
    const lateRoot = join(container, 'repo')
    await initRepo(lateRoot)
    try {
      // The harness pins one report root for the whole mount, so the late sweep writes there.
      const reportsRoot = join(first.root, '..', basename(first.root) + '-reports')
      const seen = await reportFiles(first.root)
      // No route is called for the late workspace: only agent/created identifies it.
      const before = worktreePaths(lateRoot)
      harness.emitAgent('session-2', lateRoot)
      const started = Date.now()
      let reports: string[] = []
      for (;;) {
        reports = (await reportFiles(first.root)).filter((name) => !seen.includes(name))
        if (reports.length > 0 || Date.now() - started > REPORT_WAIT_MS) break
        await sleep(500)
      }
      expect(reports.length).toBeGreaterThanOrEqual(1)
      const payload = JSON.parse(
        await readFile(join(reportsRoot, reports[0] as string), 'utf8'),
      ) as { trigger?: string }
      expect(payload.trigger).toBe('startup')
      const after = worktreePaths(lateRoot)
      record.scenarios.push({
        scenario: 'a workspace identified after mount gets its own scheduled catch-up',
        status: 'pass',
        reports,
        before: inventory(container, before),
        after: inventory(container, after),
      })
    } finally {
      harness.dispose()
    }
  })

  it('keeps an eligible lane under autoRemove: off and names the disabled scope', {
    timeout: 120_000,
  }, async () => {
    const fixture = await createFixture('worktrees-acceptance-off-')
    const harness = harnessFor(fixture.root, { autoRemove: 'off' })
    try {
      const before = worktreePaths(fixture.root)
      const response = await call(harness.routes, WORKTREE_SWEEP_ROUTE, { session: 'session-1' })
      const payload = (await response.json()) as {
        report: {
          removed: unknown[]
          kept: Array<{ path: string; status: string; reason: string }>
        }
      }
      expect(payload.report.removed).toEqual([])
      const lane = payload.report.kept.find(
        (row) => normalize(row.path) === normalize(fixture.merged),
      )
      expect(lane?.reason).toContain('autoRemove: off')
      const after = worktreePaths(fixture.root)
      record.scenarios.push({
        scenario: 'autoRemove: off keeps the eligible lane',
        status: 'pass',
        reports: await reportFiles(fixture.root),
        removed: [],
        kept: reportRows(payload.report.kept, fixture.container),
        before: inventory(fixture.container, before),
        after: inventory(fixture.container, after),
      })
    } finally {
      harness.dispose()
    }
  })

  it('reports unknown-base and refuses ancestry deletion for a detached primary without main', {
    timeout: 120_000,
  }, async () => {
    const container = await mkdtemp(join(tmpdir(), 'worktrees-acceptance-detached-'))
    temporary.push(container)
    const root = join(container, 'repo')
    await initRepo(root, 'trunk')
    const lane = join(container, 'lane-trunk')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-trunk', lane])
    git(root, ['checkout', '-q', '--detach', 'HEAD'])
    const harness = harnessFor(root)
    try {
      const list = await call(harness.routes, WORKTREES_ROUTE, undefined, { session: 'session-1' })
      const payload = (await list.json()) as ListPayload
      expect(payload.repo.base).toBeNull()
      expect(payload.worktrees.find((row) => normalize(row.path) === normalize(lane))?.status).toBe(
        'unknown-base',
      )
      const detail = await call(harness.routes, WORKTREE_DETAIL_ROUTE, undefined, {
        session: 'session-1',
        path: lane,
      })
      const detailPayload = (await detail.json()) as DetailPayload
      expect(detailPayload.confirmation).toBeUndefined()
      expect(detailPayload.refusal).toContain('ancestry')
      const before = worktreePaths(root)
      const refused = await call(harness.routes, WORKTREE_REMOVE_ROUTE, {
        session: 'session-1',
        path: lane,
        confirm: true,
        fingerprint: 'c'.repeat(64),
      })
      expect(refused.status).toBe(409)
      expect(containsPath(worktreePaths(root), lane)).toBe(true)
      const after = worktreePaths(root)
      record.scenarios.push({
        scenario: 'detached primary without main is unknown-base and refuses ancestry deletion',
        status: 'pass',
        reports: await reportFiles(root),
        before: inventory(container, before),
        after: inventory(container, after),
      })
    } finally {
      harness.dispose()
    }
  })

  it('keeps an untracked file hidden by status.showUntrackedFiles=no', {
    timeout: 120_000,
  }, async () => {
    const container = await mkdtemp(join(tmpdir(), 'worktrees-acceptance-hidden-'))
    temporary.push(container)
    const root = join(container, 'repo')
    await initRepo(root)
    const lane = join(container, 'lane-hidden')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-hidden', lane])
    git(root, ['config', 'status.showUntrackedFiles', 'no'])
    await writeFile(join(lane, 'hidden.txt'), 'keep me\n', 'utf8')
    const harness = harnessFor(root)
    try {
      const before = worktreePaths(root)
      const response = await call(harness.routes, WORKTREE_SWEEP_ROUTE, { session: 'session-1' })
      const payload = (await response.json()) as {
        report: { kept: Array<{ path: string; status: string; reason: string }> }
      }
      const kept = payload.report.kept.find((row) => normalize(row.path) === normalize(lane))
      expect(kept?.reason).toContain('uncommitted or untracked')
      expect(await readFile(join(lane, 'hidden.txt'), 'utf8')).toBe('keep me\n')
      record.scenarios.push({
        scenario: 'hidden untracked file keeps the worktree',
        status: 'pass',
        reports: await reportFiles(root),
        kept: reportRows(payload.report.kept, container),
        removed: [],
        before: inventory(container, before),
        after: inventory(container, worktreePaths(root)),
      })
    } finally {
      harness.dispose()
    }
  })

  it('keeps a populated submodule and refuses its forced deletion', {
    timeout: 120_000,
  }, async () => {
    const container = await mkdtemp(join(tmpdir(), 'worktrees-acceptance-sub-'))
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
    const harness = harnessFor(root)
    try {
      const before = worktreePaths(root)
      const sweep = await call(harness.routes, WORKTREE_SWEEP_ROUTE, { session: 'session-1' })
      const payload = (await sweep.json()) as {
        report: { kept: Array<{ path: string; status: string; reason: string }> }
      }
      const kept = payload.report.kept.find((row) => normalize(row.path) === normalize(lane))
      expect(kept?.reason).toContain('populated submodule')
      const refused = await call(harness.routes, WORKTREE_REMOVE_ROUTE, {
        session: 'session-1',
        path: lane,
        confirm: true,
        fingerprint: 'd'.repeat(64),
      })
      expect(refused.status).toBe(409)
      expect(containsPath(worktreePaths(root), lane)).toBe(true)
      record.scenarios.push({
        scenario: 'populated submodule is kept and its forced deletion is refused',
        status: 'pass',
        reports: await reportFiles(root),
        kept: reportRows(payload.report.kept, container),
        removed: [],
        before: inventory(container, before),
        after: inventory(container, worktreePaths(root)),
      })
    } finally {
      harness.dispose()
    }
  })

  it('loads the built vendored Host and Client, registers the panel, and shows the real sweep', async () => {
    const vendored = join(
      repoRoot,
      'packages',
      'setup',
      'node_modules',
      '@dsh-studio',
      'plugin-worktrees',
    )
    const host = (await import(pathToFileURL(join(vendored, 'lib', 'index.js')).href)) as {
      name?: string
      apply?: unknown
    }
    expect(host.name).toBe('@dsh-studio/plugin-worktrees')
    expect(host.apply).toBeTypeOf('function')

    const client = await loadBuiltClient(join(vendored, 'lib', 'client.js'))
    expect(client.inject).toEqual(['sidebarRightTabs', 'slots', 'locale'])
    const tabs: Array<Record<string, unknown>> = []
    const slots: Array<Record<string, unknown>> = []
    const clientCtx = {
      get: (name: string) =>
        name === 'sidebarRightTabs'
          ? {
              register: (definition: Record<string, unknown>) => {
                tabs.push(definition)
                return () => undefined
              },
            }
          : name === 'slots'
            ? {
                inject: (_key: string, callback: () => () => void) => callback(),
                register: (options: Record<string, unknown>) => {
                  slots.push(options)
                  return () => undefined
                },
              }
            : name === 'locale'
              ? { register: () => () => undefined, bind: () => (key: string) => key }
              : undefined,
      effect: (callback: () => () => void) => {
        callback()
        return () => undefined
      },
      inject: (_deps: readonly string[], callback: (ctx: unknown) => void) => callback(clientCtx),
    }
    ;(client.apply as (ctx: unknown) => void)(clientCtx)
    expect(tabs[0]?.id).toBe('@dsh-studio/plugin-worktrees/panel')
    expect(slots[0]?.name).toBe('sidebar.right.pane.tab')
    expect(actualReports).toBeDefined()
    const text = textOf(
      (client.HistoryView as (props: unknown) => unknown)({
        value: actualReports,
        t: (key: string) => key,
        busy: false,
        now: new Date('2026-11-26T00:00:00.000Z'),
        onBack: () => undefined,
        onSweep: () => undefined,
      }),
    )
    expect(text).toContain('<fixture>/lane-merged')
    expect(text).toContain('contains the registered worktree')
    expect(text).toContain('history.removed')
    expect(text).toContain('history.kept')
    record.scenarios.push({
      scenario: 'built vendored Client registers the panel and renders the real sweep in History',
      status: 'pass',
      note: `rendered reports for fixture ${basename(actualContainer)}; live browser walkthrough not run`,
    })
  })
})

/** Load the generated browser bundle with a fake module loader and a mock module table. */
async function loadBuiltClient(
  file: string,
): Promise<Record<string, unknown> & { apply: unknown; inject: unknown; HistoryView: unknown }> {
  const code = await readFile(file, 'utf8')
  const element = (type: unknown, props: unknown) => ({ type, props: props ?? {} })
  const component = (name: string) => (props: Record<string, unknown>) => ({
    type: name,
    props: props ?? {},
  })
  const modules: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => [initial, () => undefined],
      useEffect: () => undefined,
      useRef: (value: unknown) => ({ current: value }),
    },
    'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: Symbol('Fragment') },
    'react/jsx-dev-runtime': { jsxDEV: element, Fragment: Symbol('Fragment') },
    '@deepseek-ai/dsh-client-ui-primitives': {
      Button: component('Button'),
      Tag: component('Tag'),
      StateDot: component('StateDot'),
      TextShimmer: component('TextShimmer'),
      IconBranchOutlineRegular: component('IconBranchOutlineRegular'),
      relativeTime: () => ({ unit: 'now', n: 0 }),
    },
  }
  let exported: Record<string, unknown> | undefined
  const window = {
    __ModuleLoader__: {
      load: (entry: { factory: (require: (name: string) => unknown) => unknown }) => {
        exported = entry.factory((name) => modules[name]) as Record<string, unknown>
      },
    },
  }
  new Function('window', code)(window)
  if (exported === undefined) throw new Error('the built client registered no module')
  return exported as Record<string, unknown> & {
    apply: unknown
    inject: unknown
    HistoryView: unknown
  }
}

function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((entry) => textOf(entry)).join(' ')
  if (typeof node === 'object') {
    const element = node as { type?: unknown; props?: Record<string, unknown> }
    if (typeof element.type === 'function') {
      return textOf((element.type as (props: unknown) => unknown)(element.props))
    }
    return textOf(element.props?.children)
  }
  return ''
}
