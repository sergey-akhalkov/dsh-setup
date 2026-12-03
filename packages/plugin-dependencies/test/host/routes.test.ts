import { describe, expect, it } from 'vitest'
import { decodeSnapshot } from '../../src/client/wire.ts'
import type { CheckOutcome } from '../../src/host/check.ts'
import { apply } from '../../src/host/index.ts'
import type { InventoryRow } from '../../src/host/inventory.ts'
import {
  createDependenciesRoute,
  DEPENDENCIES_ROUTE,
  type FetchRoute,
} from '../../src/host/routes.ts'
import { failingFetch, fakeFetch, inventory, presenceEnvironment, row } from './fixture.ts'

const NOW = new Date('2026-11-28T12:00:00.000Z')
const GITHUB_RELEASES = 'https://api.github.com/repos/o/r/releases?per_page=100'
const NODE_INDEX = 'https://nodejs.org/dist/index.json'

function library(): InventoryRow {
  return row({
    id: 'library',
    shape: 'release',
    pinned: '1.15.0',
    source: { kind: 'github', repository: 'o/r' },
  })
}

function degradedOutcome(checkedAt: string): CheckOutcome {
  return {
    checkedAt,
    degraded: true,
    complete: false,
    rows: [
      {
        id: 'library',
        state: 'could-not-check',
        current: '1.15.0',
        target: null,
        latest: null,
        detail: 'Could not check.',
        releaseAvailable: false,
        releaseUrl: null,
        presence: null,
      },
    ],
  }
}

function outcome(checkedAt: string): CheckOutcome {
  return {
    checkedAt,
    degraded: false,
    complete: true,
    rows: [
      {
        id: 'library',
        state: 'update',
        current: '1.15.0',
        target: '1.16.0',
        latest: '1.16.0',
        detail: 'Update.',
        releaseAvailable: true,
        releaseUrl: 'https://github.com/o/r/releases/tag/v1.16.0',
        presence: null,
      },
    ],
  }
}

function releaseResponses(): Record<string, unknown> {
  return {
    [GITHUB_RELEASES]: [
      { tag_name: 'v1.16.0', html_url: 'https://github.com/o/r/releases/tag/v1.16.0' },
    ],
  }
}

describe('dependencies list route', () => {
  it('runs one check for two plain reads and shares its snapshot', async () => {
    let checks = 0
    const host = createDependenciesRoute({
      inventory: inventory([library()]),
      now: () => NOW.getTime(),
      evaluate: async () => {
        checks += 1
        return outcome('2026-11-28T00:00:00.000Z')
      },
    })
    const [first, second] = await Promise.all([host.read(), host.read()])
    expect(checks).toBe(1)
    expect(first.checkedAt).toBe('2026-11-28T00:00:00.000Z')
    expect(second.checkedAt).toBe(first.checkedAt)
    expect(first.rows).toHaveLength(1)
  })

  it('starts exactly one new check for an explicit refresh and returns its result', async () => {
    let checks = 0
    const host = createDependenciesRoute({
      inventory: inventory([library()]),
      now: () => NOW.getTime(),
      evaluate: async () => {
        checks += 1
        return outcome(`2026-11-28T00:00:0${String(checks)}.000Z`)
      },
    })
    await host.read()
    const refreshed = await host.refresh()
    expect(checks).toBe(2)
    expect(refreshed.checkedAt).toBe('2026-11-28T00:00:02.000Z')
    await host.read()
    expect(checks).toBe(2)
  })

  it('returns one state per row', async () => {
    const { fetcher } = fakeFetch(releaseResponses())
    const host = createDependenciesRoute({
      inventory: inventory(
        [library(), library(), library()].map((entry, index) => ({
          ...entry,
          id: `library-${String(index)}`,
        })),
      ),
      fetcher,
      now: () => NOW.getTime(),
    })
    const payload = await host.read()
    expect(payload.rows.map((entry) => entry.id)).toEqual(['library-0', 'library-1', 'library-2'])
    expect(new Set(payload.rows.map((entry) => entry.state))).toEqual(new Set(['update']))
  })

  it('never yields current from a state-determining source failure', async () => {
    const network = failingFetch()
    const host = createDependenciesRoute({
      inventory: inventory([library()]),
      fetcher: network.fetcher,
      now: () => NOW.getTime(),
    })
    const payload = await host.read()
    expect(payload.rows[0]?.state).toBe('could-not-check')
    expect(payload.degraded).toBe(true)
  })

  it('keeps a supported Node runtime current when its release source redirects', async () => {
    const nodeRow = row({
      id: 'node',
      shape: 'range',
      runtime: 'node',
      range: '>=24.18.0 <25',
      source: { kind: 'nodejs' },
    })
    const network = fakeFetch({
      [NODE_INDEX]: new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example/index.json' },
      }),
    })
    const host = createDependenciesRoute({
      inventory: inventory([nodeRow]),
      fetcher: network.fetcher,
      nodeVersion: '24.18.0',
      now: () => NOW.getTime(),
    })
    const payload = await host.read()
    expect(payload.rows[0]?.state).toBe('current')
    expect(payload.rows[0]?.releaseAvailable).toBe(false)
    expect(network.calls.map((call) => call.url)).toEqual([NODE_INDEX])
    expect(network.calls.some((call) => call.url.includes('evil.example'))).toBe(false)
    expect(network.calls.every((call) => call.init.redirect === 'manual')).toBe(true)
  })

  it('keeps machine presence separate from the versioned row state', async () => {
    const cli = row({
      id: 'openspec-cli',
      shape: 'release',
      pinned: '1.15.0',
      source: { kind: 'npm', package: '@fission-ai/openspec' },
      presence: { command: 'openspec', locations: ['path'] },
    })
    const command = row({
      id: 'uv',
      shape: 'presence',
      source: { kind: 'github', repository: 'astral-sh/uv' },
      presence: { command: 'uv', locations: ['path'] },
    })
    const network = fakeFetch({
      'https://registry.npmjs.org/@fission-ai%2Fopenspec': {
        versions: { '1.15.0': {}, '1.16.0': {} },
      },
    })
    const host = createDependenciesRoute({
      inventory: inventory([cli, command]),
      fetcher: network.fetcher,
      presence: presenceEnvironment({ files: ['bin\\openspec.exe', 'bin\\uv.exe'] }),
      now: () => NOW.getTime(),
    })
    const payload = await host.read()
    const cliRow = payload.rows.find((entry) => entry.id === 'openspec-cli')
    expect(cliRow?.state).toBe('update')
    expect(cliRow?.presence?.state).toBe('installed')
    expect(payload.rows.find((entry) => entry.id === 'uv')?.state).toBe('installed')
  })

  it('keeps the previous successful snapshot while exposing fresh rows when presence turns indeterminate', async () => {
    let now = Date.parse('2026-11-28T00:00:00.000Z')
    let denied = false
    const libraryRow = row({
      id: 'library',
      shape: 'release',
      pinned: '1.0.0',
      source: { kind: 'npm', package: 'library' },
    })
    const uv = row({
      id: 'uv',
      shape: 'presence',
      source: { kind: 'github', repository: 'o/uv' },
      presence: { command: 'uv', locations: ['path'] },
    })
    const network = fakeFetch({
      'https://registry.npmjs.org/library': { versions: { '1.0.0': {}, '1.1.0': {} } },
    })
    const host = createDependenciesRoute({
      inventory: inventory([libraryRow, uv]),
      fetcher: network.fetcher,
      now: () => now,
      presence: {
        platform: 'win32',
        env: { PATH: 'bin', PATHEXT: '.EXE' },
        home: 'home',
        async stat() {
          if (denied) {
            const error = new Error('access denied') as NodeJS.ErrnoException
            error.code = 'EACCES'
            throw error
          }
          return { isFile: () => true }
        },
      },
    })
    const first = await host.read()
    expect(first.rows.find((entry) => entry.id === 'uv')?.state).toBe('installed')
    expect(first.previous).toBeNull()

    denied = true
    now += 60_000
    const second = await host.refresh()
    expect(second.checkedAt).toBe(new Date(now).toISOString())
    expect(second.lastAttemptFailed).toBe(true)
    expect(second.rows.find((entry) => entry.id === 'uv')?.state).toBe('could-not-check')
    expect(second.rows.find((entry) => entry.id === 'library')?.state).toBe('update')
    expect(second.previous?.checkedAt).toBe(first.checkedAt)
    expect(second.previous?.rows.find((entry) => entry.id === 'uv')?.state).toBe('installed')
  })

  it('sanitizes an over-long upstream latest value at the row instead of rejecting the snapshot', async () => {
    const long = `2.0.0-${'a'.repeat(120)}`
    const longRow = row({
      id: 'long',
      shape: 'release',
      pinned: '1.0.0',
      source: { kind: 'npm', package: 'long' },
    })
    const healthy = row({
      id: 'healthy',
      shape: 'release',
      pinned: '1.0.0',
      source: { kind: 'npm', package: 'healthy' },
    })
    const host = createDependenciesRoute({
      inventory: inventory([longRow, healthy]),
      fetcher: fakeFetch({
        'https://registry.npmjs.org/long': { versions: { '1.0.0': {}, [long]: {} } },
        'https://registry.npmjs.org/healthy': { versions: { '1.0.0': {}, '1.1.0': {} } },
      }).fetcher,
      now: () => NOW.getTime(),
    })
    const payload = await host.read()
    const longWire = payload.rows.find((entry) => entry.id === 'long')
    expect(longWire?.state).toBe('decision')
    expect(longWire?.target).toBeNull()
    expect(longWire?.latest).toBeNull()
    expect(payload.rows.find((entry) => entry.id === 'healthy')?.latest).toBe('1.1.0')
    const decoded = decodeSnapshot({
      checkedAt: payload.checkedAt,
      lastAttemptAt: payload.lastAttemptAt,
      lastAttemptFailed: payload.lastAttemptFailed,
      degraded: payload.degraded,
      rows: payload.rows,
      previous: payload.previous,
    })
    expect(decoded?.rows).toHaveLength(2)
    expect(decoded?.rows.find((entry) => entry.id === 'healthy')?.state).toBe('update')
  })

  it('registers the literal GET route and serves read and refresh through the registry', async () => {
    const registered: FetchRoute[] = []
    let checks = 0
    const ctx = {
      get(name: string): unknown {
        if (name !== 'connection') return undefined
        return {
          fetch: {
            register(route: FetchRoute) {
              registered.push(route)
              return () => {}
            },
          },
        }
      },
      effect(callback: () => () => void) {
        callback()
        return () => {}
      },
    }
    apply(ctx as never, {
      inventory: inventory([library()]),
      now: () => NOW.getTime(),
      evaluate: async () => {
        checks += 1
        return checks === 1
          ? outcome('2026-11-28T00:00:00.000Z')
          : outcome('2026-11-28T00:01:00.000Z')
      },
    })
    expect(registered).toHaveLength(1)
    const route = registered[0] as FetchRoute
    expect(route.path).toBe('/api/plugins/dsh-studio-dependencies/list')
    expect(route.path).toBe(DEPENDENCIES_ROUTE)
    expect(route.methods).toEqual(['GET'])

    const first = await route.fetch(new Request(`http://local.test${route.path}`))
    expect(first.status).toBe(200)
    expect(((await first.json()) as { checkedAt: string }).checkedAt).toBe(
      '2026-11-28T00:00:00.000Z',
    )
    const refreshed = await route.fetch(new Request(`http://local.test${route.path}?refresh=1`))
    expect(((await refreshed.json()) as { checkedAt: string }).checkedAt).toBe(
      '2026-11-28T00:01:00.000Z',
    )
    expect(checks).toBe(2)
    const post = await route.fetch(
      new Request(`http://local.test${route.path}`, { method: 'POST' }),
    )
    expect(post.status).toBe(405)
  })

  it('keeps the previous snapshot when a later check fails', async () => {
    let checks = 0
    const host = createDependenciesRoute({
      inventory: inventory([library()]),
      now: () => NOW.getTime(),
      evaluate: async () => {
        checks += 1
        if (checks === 2) throw new Error('the check failed before evaluating any row')
        return outcome('2026-11-28T00:00:00.000Z')
      },
    })
    const first = await host.read()
    const second = await host.refresh()
    expect(second.checkedAt).toBe(first.checkedAt)
    expect(second.lastAttemptFailed).toBe(true)
    expect(second.rows).toEqual(first.rows)
  })

  it('keeps the previous successful snapshot available through a source outage', async () => {
    let checks = 0
    const host = createDependenciesRoute({
      inventory: inventory([library()]),
      now: () => NOW.getTime(),
      evaluate: async () => {
        checks += 1
        return checks === 1
          ? outcome('2026-11-28T00:00:00.000Z')
          : degradedOutcome('2026-11-28T00:01:00.000Z')
      },
    })
    const first = await host.read()
    const second = await host.refresh()
    expect(second.checkedAt).toBe('2026-11-28T00:01:00.000Z')
    expect(second.rows[0]?.state).toBe('could-not-check')
    expect(second.previous?.checkedAt).toBe(first.checkedAt)
    expect(second.previous?.rows).toEqual(first.rows)
    expect(second.lastAttemptFailed).toBe(true)
  })

  it('keeps healthy rows of a partial check and the previous successful snapshot', async () => {
    const other = row({ id: 'other', shape: 'release', pinned: '1.0.0' })
    let checks = 0
    const partial = {
      checkedAt: '2026-11-28T00:01:00.000Z',
      degraded: false,
      complete: false,
      rows: [
        {
          id: 'library',
          state: 'current' as const,
          current: '1.15.0',
          target: null,
          latest: '1.15.0',
          detail: 'Current.',
          releaseAvailable: true,
          releaseUrl: null,
          presence: null,
        },
        {
          id: 'other',
          state: 'could-not-check' as const,
          current: '1.0.0',
          target: null,
          latest: null,
          detail: 'Could not check.',
          releaseAvailable: false,
          releaseUrl: null,
          presence: null,
        },
      ],
    }
    const host = createDependenciesRoute({
      inventory: inventory([library(), other]),
      now: () => NOW.getTime(),
      evaluate: async () => {
        checks += 1
        return checks === 1 ? outcome('2026-11-28T00:00:00.000Z') : partial
      },
    })
    const first = await host.read()
    const second = await host.refresh()
    expect(second.rows.find((entry) => entry.id === 'library')?.state).toBe('current')
    expect(second.rows.find((entry) => entry.id === 'other')?.state).toBe('could-not-check')
    expect(second.previous?.checkedAt).toBe(first.checkedAt)
    expect(second.previous?.rows).toEqual(first.rows)
  })

  it('shows a fresh runtime fact after two offline checks even when it changes', async () => {
    const dsh = row({
      id: 'dsh',
      shape: 'range',
      runtime: 'dsh',
      range: '>=0.2.2-rc.2 <0.3.0',
      includePrerelease: true,
      source: { kind: 'github', repository: 'o/dsh' },
    })
    const host = createDependenciesRoute({
      inventory: inventory([dsh]),
      fetcher: failingFetch().fetcher,
      now: () => NOW.getTime(),
    })
    const first = await host.read({ dsh: '0.3.0' })
    expect(first.rows[0]).toMatchObject({ state: 'needs-attention', current: '0.3.0' })
    const second = await host.refresh({ dsh: '0.2.2-rc.3' })
    expect(second.rows[0]).toMatchObject({ state: 'current', current: '0.2.2-rc.3' })
    expect(second.previous).toBeNull()
  })

  it('shares a failed first attempt across plain reads and retries only on refresh', async () => {
    let checks = 0
    const host = createDependenciesRoute({
      inventory: inventory([library()]),
      now: () => NOW.getTime(),
      evaluate: async () => {
        checks += 1
        throw new Error('the check failed')
      },
    })
    const first = await host.read()
    const second = await host.read()
    expect(checks).toBe(1)
    expect(first.lastAttemptFailed).toBe(true)
    expect(second.lastAttemptFailed).toBe(true)
    await host.refresh()
    expect(checks).toBe(2)
  })

  it('reports every source-backed row as unknown when all sources fail', async () => {
    const cli = row({
      id: 'openspec-cli',
      shape: 'release',
      pinned: '1.15.0',
      source: { kind: 'npm', package: '@fission-ai/openspec' },
    })
    const presenceRow = row({
      id: 'uv',
      shape: 'presence',
      source: { kind: 'github', repository: 'astral-sh/uv' },
      presence: { command: 'uv', locations: ['path'] },
    })
    const host = createDependenciesRoute({
      inventory: inventory([cli, presenceRow]),
      fetcher: failingFetch().fetcher,
      presence: presenceEnvironment({ files: ['bin\\uv.exe'] }),
      now: () => NOW.getTime(),
    })
    const payload = await host.read()
    expect(payload.degraded).toBe(true)
    expect(payload.rows.find((entry) => entry.id === 'openspec-cli')?.state).toBe('could-not-check')
    expect(payload.rows.find((entry) => entry.id === 'uv')?.state).toBe('installed')
  })

  it('serves the route with a GET and rejects a refresh flag it does not understand as a plain read', async () => {
    const { fetcher } = fakeFetch(releaseResponses())
    const host = createDependenciesRoute({
      inventory: inventory([library()]),
      fetcher,
      now: () => NOW.getTime(),
    })
    const response = await host.route.fetch(
      new Request(`http://local.test${DEPENDENCIES_ROUTE}?refresh=0`),
    )
    expect(response.status).toBe(200)
    const body = (await response.json()) as { checkedAt: string | null }
    expect(body.checkedAt).not.toBeNull()
  })

  it('runs the refresh operation through the public HTTP route', async () => {
    let checks = 0
    const host = createDependenciesRoute({
      inventory: inventory([library()]),
      now: () => NOW.getTime(),
      evaluate: async () => {
        checks += 1
        return outcome(`2026-11-28T00:00:0${String(checks)}.000Z`)
      },
    })
    const first = await host.route.fetch(new Request(`http://local.test${DEPENDENCIES_ROUTE}`))
    const second = await host.route.fetch(new Request(`http://local.test${DEPENDENCIES_ROUTE}`))
    expect(checks).toBe(1)
    expect(((await second.json()) as { checkedAt: string }).checkedAt).toBe(
      ((await first.json()) as { checkedAt: string }).checkedAt,
    )
    const refreshed = await host.route.fetch(
      new Request(`http://local.test${DEPENDENCIES_ROUTE}?refresh=1`),
    )
    expect(checks).toBe(2)
    expect(((await refreshed.json()) as { checkedAt: string }).checkedAt).toBe(
      '2026-11-28T00:00:02.000Z',
    )
  })

  it('starts one new check for a refresh even while a plain read is in flight', async () => {
    let checks = 0
    let release: (() => void) | undefined
    const first = new Promise<void>((resolve) => {
      release = resolve
    })
    const host = createDependenciesRoute({
      inventory: inventory([library()]),
      now: () => NOW.getTime(),
      evaluate: async () => {
        checks += 1
        if (checks === 1) await first
        return outcome(`2026-11-28T00:00:0${String(checks)}.000Z`)
      },
    })
    const read = host.read()
    const refreshed = host.refresh()
    release?.()
    await read
    const payload = await refreshed
    expect(checks).toBe(2)
    expect(payload.checkedAt).toBe('2026-11-28T00:00:02.000Z')
  })

  it('queues one evaluation per refresh issued while the initial read is pending', async () => {
    let checks = 0
    let release: (() => void) | undefined
    const first = new Promise<void>((resolve) => {
      release = resolve
    })
    const host = createDependenciesRoute({
      inventory: inventory([library()]),
      now: () => NOW.getTime(),
      evaluate: async () => {
        checks += 1
        if (checks === 1) await first
        return outcome(`2026-11-28T00:00:0${String(checks)}.000Z`)
      },
    })
    const read = host.read()
    const one = host.refresh()
    const two = host.refresh()
    release?.()
    await read
    const [firstRefresh, secondRefresh] = await Promise.all([one, two])
    expect(checks).toBe(3)
    expect(firstRefresh.checkedAt).toBe('2026-11-28T00:00:02.000Z')
    expect(secondRefresh.checkedAt).toBe('2026-11-28T00:00:03.000Z')
  })
})
