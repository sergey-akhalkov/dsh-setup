import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createWorkflowRoutes,
  DEFINITIONS_ROUTE,
  EVENTS_ROUTE,
  EVIDENCE_ROUTE,
  type FetchRoute,
  HEALTH_ROUTE,
  LIVE_REVIEWS_ROUTE,
  MAX_LIVE_SESSIONS,
  RECEIPTS_ROUTE,
  REVIEW_CANCEL_ROUTE,
  RUNS_ROUTE,
  registerWorkflowRoutes,
  TEMPLATES_ROUTE,
  TRIGGERS_ROUTE,
  type WorkflowApiServices,
} from '../src/host/api.ts'
import { validateDefinition } from '../src/host/definitions.ts'
import { WorkflowHealth } from '../src/host/health.ts'
import { Journal, type JournalInput } from '../src/host/journal.ts'
import { hashSession } from '../src/host/projection.ts'
import type { InstalledDefinition } from '../src/host/registry.ts'
import type {
  ReviewDueEntry,
  ReviewFeed,
  ReviewLiveEntry,
  ReviewSettledEntry,
} from '../src/host/review-status.ts'
import { loadCatalog } from '../src/host/triggers.ts'

interface Setup {
  readonly routes: FetchRoute[]
  readonly services: WorkflowApiServices
  readonly journal: Journal
  readonly health: WorkflowHealth
  readonly workspaceOne: string
  readonly workspaceTwo: string
}

const TEMP_DIRECTORIES: string[] = []

afterEach(async () => {
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true })
    }),
  )
})

async function setup(
  options: {
    definitions?: readonly unknown[]
    installed?: readonly InstalledDefinition[]
    feed?: (workspace: string) => Promise<ReviewFeed>
    entries?: readonly {
      readonly id: string
      readonly name: string
      readonly version: number
      readonly source: 'shipped' | 'plugin' | 'local'
      readonly plugin?: string
      readonly revision: string | null
    }[]
  } = {},
): Promise<Setup> {
  const root = await mkdtemp(join(tmpdir(), 'workflows-api-'))
  TEMP_DIRECTORIES.push(root)
  const workspaceOne = join(root, 'one')
  const workspaceTwo = join(root, 'two')
  const sessions = new Map<string, { session: { id: string }; workspace: string }>([
    ['s1', { session: { id: 's1' }, workspace: workspaceOne }],
    ['s2', { session: { id: 's2' }, workspace: workspaceOne }],
    ['s3', { session: { id: 's3' }, workspace: workspaceTwo }],
  ])
  const journal = new Journal()
  const health = new WorkflowHealth({
    root: join(workspaceOne, '.dsh', 'workflows'),
    triggerCount: 9,
    probe: async () => true,
    write: async () => {},
  })
  health.setListenerCount(5)
  const healthTwo = new WorkflowHealth({
    root: join(workspaceTwo, '.dsh', 'workflows'),
    triggerCount: 3,
    probe: async () => true,
    write: async () => {},
  })
  healthTwo.setListenerCount(5)
  const lastEvents = new Map([
    ['s1', 1_111],
    ['s3', 3_333],
  ])
  const services: WorkflowApiServices = {
    agents: {
      get: (id) => {
        const entry = sessions.get(id)
        return entry === undefined ? undefined : { session: entry.session }
      },
    },
    workingDirectory: {
      get: (session) => {
        for (const entry of sessions.values()) if (entry.session === session) return entry.workspace
        return workspaceOne
      },
    },
    journal,
    healthFor: (workspace) => (workspace === workspaceTwo ? healthTwo : health),
    lastEventAtFor: (session) => lastEvents.get(session),
    triggers: loadCatalog(),
    ...(options.definitions === undefined
      ? {}
      : { definitionsFor: () => options.definitions as never }),
    ...(options.installed === undefined
      ? {}
      : { installedDefinitionsFor: () => options.installed as never }),
    ...(options.entries === undefined
      ? {}
      : { definitionEntriesFor: async () => ({ definitions: options.entries as never }) }),
    ...(options.feed === undefined ? {} : { reviewFeedFor: options.feed }),
  }
  return {
    routes: createWorkflowRoutes(services),
    services,
    journal,
    health,
    workspaceOne,
    workspaceTwo,
  }
}

function contributedDefinition(): InstalledDefinition['definition'] {
  return validateDefinition({
    v: 1,
    id: 'acme-deploy',
    name: 'Acme deploy',
    version: 1,
    trigger: {
      kind: 'tool.pre-execute',
      match: { tool: 'shell', command: 'acme deploy {name}' },
      mode: 'shadow',
      dedupe: 'name',
    },
    settings: {
      allowModelStart: false,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
    },
    steps: [
      {
        id: 'only',
        title: 'Only',
        executor: 'main',
        prompt: 'Do.',
        evidence: { kind: 'file', path: 'out.md' },
        next: 'end',
      },
    ],
  })
}

function input(overrides: Partial<JournalInput> = {}): JournalInput {
  return {
    at: 1_762_500_000_000,
    session: 's1',
    kind: 'tools/result',
    subject: 'read',
    summary: 'read ok; output omitted',
    bytes: 5,
    truncated: false,
    ...overrides,
  }
}

async function request(
  setupValue: Setup,
  path: string,
  options: { session?: string; query?: string; method?: string } = {},
): Promise<{ status: number; body: unknown }> {
  const route = setupValue.routes.find((candidate) => candidate.path === path)
  if (route === undefined) throw new Error(`no route for ${path}`)
  const search = new URLSearchParams()
  if (options.session !== undefined) search.set('session', options.session)
  const query = options.query === undefined ? '' : `&${options.query}`
  const response = await route.fetch(
    new Request(`http://localhost${path}?${search.toString()}${query}`, {
      method: options.method ?? 'GET',
    }),
  )
  return { status: response.status, body: await response.json() }
}

describe('workflows read API', () => {
  it('registers the buffered Fetch routes with a GET guard through the carrier', async () => {
    const value = await setup()
    const paths = value.routes.map((route) => route.path)
    expect(paths).toEqual([
      EVIDENCE_ROUTE,
      EVENTS_ROUTE,
      RUNS_ROUTE,
      TRIGGERS_ROUTE,
      DEFINITIONS_ROUTE,
      TEMPLATES_ROUTE,
      RECEIPTS_ROUTE,
      HEALTH_ROUTE,
      REVIEW_CANCEL_ROUTE,
      LIVE_REVIEWS_ROUTE,
    ])
    for (const route of value.routes) {
      expect(route.methods).toEqual(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
      expect(route.requestBody).toBe('buffered')
    }
    const registered: FetchRoute[] = []
    const ctx = {
      get: (name: string) =>
        name === 'connection'
          ? {
              fetch: {
                register: (route: FetchRoute) => {
                  registered.push(route)
                  return () => {}
                },
              },
            }
          : undefined,
      effect: (callback: () => () => void) => {
        callback()
        return () => {}
      },
    }
    expect(registerWorkflowRoutes(ctx, value.services)).toBe(true)
    expect(registered.map((route) => route.path)).toEqual(paths)
    expect(
      registerWorkflowRoutes({ get: () => undefined, effect: () => () => {} }, value.services),
    ).toBe(false)
  })

  it('admits owner requests and refuses unauthenticated, forbidden, and non-GET requests', async () => {
    const value = await setup()
    const target = value.routes.find((route) => route.path === EVENTS_ROUTE)
    if (target === undefined) throw new Error('the events route is missing')
    const original = target.fetch.bind(target)
    const handler = vi.fn(original)
    target.fetch = handler
    const dispatch = async (
      kind: 'owner' | 'unauthenticated' | 'forbidden',
      method = 'GET',
    ): Promise<Response> => {
      if (kind === 'unauthenticated')
        return new Response('{"error":"unauthorized"}', { status: 401 })
      if (kind === 'forbidden') return new Response('{"error":"forbidden"}', { status: 403 })
      if (!target.methods.includes(method)) return new Response('not found', { status: 404 })
      return target.fetch(new Request(`http://localhost${EVENTS_ROUTE}?session=s1`, { method }))
    }
    for (const carrier of ['desktop', 'browser']) {
      expect(carrier).toBeTruthy()
      handler.mockClear()
      const admitted = await dispatch('owner')
      expect(admitted.status).toBe(200)
      expect(handler).toHaveBeenCalledTimes(1)
      expect((await dispatch('unauthenticated')).status).toBe(401)
      expect((await dispatch('forbidden')).status).toBe(403)
      expect(handler).toHaveBeenCalledTimes(1)
      const refused = await dispatch('owner', 'POST')
      expect(refused.status).toBe(405)
      expect(refused.headers.get('allow')).toBe('GET')
      expect(handler).toHaveBeenCalledTimes(2)
    }
  })

  it('serves the response matrix over the browser HTTP and desktop in-process transports', async () => {
    const value = await setup()
    const dispatch = async (request: Request): Promise<Response> => {
      if (request.headers.get('origin') === 'http://evil.example') {
        return new Response('{"error":"forbidden"}', { status: 403 })
      }
      if (request.headers.get('authorization') !== 'Bearer owner') {
        return new Response('{"error":"unauthorized"}', { status: 401 })
      }
      const route = value.routes.find(
        (candidate) => candidate.path === new URL(request.url).pathname,
      )
      if (route === undefined || !route.methods.includes(request.method)) {
        return new Response('{"error":"not found"}', { status: 404 })
      }
      return route.fetch(request)
    }
    const url = `http://127.0.0.1${EVENTS_ROUTE}?session=s1`
    const server = createServer(async (incoming, outgoing) => {
      const response = await dispatch(
        new Request(new URL(incoming.url ?? '/', 'http://127.0.0.1'), {
          method: incoming.method,
          headers: incoming.headers as Record<string, string>,
        }),
      )
      outgoing.statusCode = response.status
      for (const [name, header] of response.headers) outgoing.setHeader(name, header)
      outgoing.end(Buffer.from(await response.arrayBuffer()))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('no server address')
    try {
      const browser = (method: string, headers: Record<string, string>): Promise<Response> =>
        fetch(`http://127.0.0.1:${String(address.port)}${EVENTS_ROUTE}?session=s1`, {
          method,
          headers,
        })
      const desktop = (method: string, headers: Record<string, string>): Promise<Response> =>
        dispatch(new Request(url, { method, headers }))
      for (const transport of ['desktop', 'browser'] as const) {
        const call = transport === 'desktop' ? desktop : browser
        expect((await call('GET', { authorization: 'Bearer owner' })).status).toBe(200)
        expect((await call('GET', {})).status).toBe(401)
        expect(
          (await call('GET', { authorization: 'Bearer owner', origin: 'http://evil.example' }))
            .status,
        ).toBe(403)
        const refused = await call('POST', { authorization: 'Bearer owner' })
        expect(refused.status).toBe(405)
        expect(refused.headers.get('allow')).toBe('GET')
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
    const throwing = createWorkflowRoutes({
      ...value.services,
      healthFor: () => {
        throw new Error('x'.repeat(1000))
      },
    }).find((route) => route.path === HEALTH_ROUTE)
    if (throwing === undefined) throw new Error('the health route is missing')
    const bounded = await throwing.fetch(
      new Request(`http://localhost${HEALTH_ROUTE}?session=s1`, {
        headers: { authorization: 'Bearer owner' },
      }),
    )
    expect(bounded.status).toBe(500)
    const body = (await bounded.json()) as { error: string }
    expect(body.error.length).toBeLessThanOrEqual(330)
  })

  it('clamps an oversized limit to 200 and returns the remainder by cursor', async () => {
    const value = await setup()
    for (let index = 0; index < 250; index += 1) {
      const { record } = value.journal.record(input({ at: index, turn: index }))
      await value.journal.append(value.workspaceOne, record)
    }
    const first = await request(value, EVENTS_ROUTE, { session: 's1', query: 'limit=500' })
    expect(first.status).toBe(200)
    const firstBody = first.body as { events: unknown[]; next?: string }
    expect(firstBody.events).toHaveLength(200)
    expect(firstBody.next).toBe('200')
    const second = await request(value, EVENTS_ROUTE, {
      session: 's1',
      query: 'cursor=200&limit=500',
    })
    expect(second.status).toBe(200)
    const secondBody = second.body as { events: unknown[]; next?: string }
    expect(secondBody.events).toHaveLength(50)
    expect(secondBody.next).toBeUndefined()
  })

  it('pages runs with the default size and a cursor', async () => {
    const value = await setup()
    const checkpointDirectory = join(
      value.workspaceOne,
      '.dsh',
      'work-checkpoints',
      hashSession('s1'),
    )
    await mkdir(checkpointDirectory, { recursive: true })
    for (let index = 0; index < 60; index += 1) {
      const turn = index + 1
      await writeFile(
        join(checkpointDirectory, `${turn}.json`),
        JSON.stringify({
          version: 1,
          turn,
          session: 's1',
          time: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
          outcome: 'done',
          lanes: [],
          next: 'done',
        }),
        'utf8',
      )
    }
    const first = await request(value, RUNS_ROUTE, { session: 's1' })
    expect(first.status).toBe(200)
    const firstBody = first.body as { runs: unknown[]; next?: string }
    expect(firstBody.runs).toHaveLength(50)
    expect(firstBody.next).toBe('50')
    const second = await request(value, RUNS_ROUTE, { session: 's1', query: 'cursor=50' })
    const secondBody = second.body as { runs: unknown[]; next?: string }
    expect(secondBody.runs).toHaveLength(10)
    expect(secondBody.next).toBeUndefined()
  })

  it('pages a long session with a clamped limit and a next cursor', async () => {
    const value = await setup()
    for (let index = 0; index < 120; index += 1) {
      const { record } = value.journal.record(input({ at: index, turn: index }))
      await value.journal.append(value.workspaceOne, record)
    }
    const first = await request(value, EVENTS_ROUTE, { session: 's1' })
    expect(first.status).toBe(200)
    const firstBody = first.body as { events: unknown[]; next?: string }
    expect(firstBody.events).toHaveLength(50)
    expect(firstBody.next).toBe('50')
    const second = await request(value, EVENTS_ROUTE, {
      session: 's1',
      query: `limit=500&cursor=${firstBody.next ?? ''}`,
    })
    const secondBody = second.body as { events: unknown[] }
    expect(secondBody.events).toHaveLength(70)
    const clamped = await request(value, EVENTS_ROUTE, { session: 's1', query: 'limit=500' })
    expect((clamped.body as { events: unknown[] }).events).toHaveLength(120)
    expect(
      (await request(value, EVENTS_ROUTE, { session: 's1', query: 'cursor=abc' })).status,
    ).toBe(400)
    expect((await request(value, EVENTS_ROUTE, { session: 's1', query: 'limit=0' })).status).toBe(
      400,
    )
  })

  it('serves a contributed definition with its plugin source in the API and templates', async () => {
    const definition = contributedDefinition()
    const value = await setup({
      definitions: [definition],
      installed: [{ definition, source: 'plugin', plugin: '@acme/plugin' }],
    })
    const listed = await request(value, DEFINITIONS_ROUTE, { session: 's1' })
    expect(listed.status).toBe(200)
    const listedBody = listed.body as { definitions?: Array<Record<string, unknown>> }
    const row = (listedBody.definitions ?? []).find((entry) => entry.id === 'acme-deploy')
    expect(row).toMatchObject({ source: 'plugin', plugin: '@acme/plugin' })
    const templates = await request(value, TEMPLATES_ROUTE, { session: 's1' })
    expect(
      ((templates.body as { templates?: Array<Record<string, unknown>> }).templates ?? []).find(
        (entry) => entry.id === 'acme-deploy',
      ),
    ).toMatchObject({ source: 'plugin', plugin: '@acme/plugin' })
    // A disposed contribution is no longer installed; its stale runtime row is
    // not listed even while definitionsFor still carries it.
    const disposed = await setup({ definitions: [definition], installed: [] })
    const after = await request(disposed, DEFINITIONS_ROUTE, { session: 's1' })
    expect(
      ((after.body as { definitions?: Array<Record<string, unknown>> }).definitions ?? []).some(
        (entry) => entry.id === 'acme-deploy',
      ),
    ).toBe(false)
    const afterTriggers = await request(disposed, TRIGGERS_ROUTE, { session: 's1' })
    expect(
      ((afterTriggers.body as { triggers?: Array<Record<string, unknown>> }).triggers ?? []).some(
        (entry) => entry.id === 'definition:acme-deploy',
      ),
    ).toBe(false)

    // A re-registered id at a newer version is served from the registry, not
    // the stale cached runtime definition.
    const upgraded = {
      ...definition,
      version: 2,
      trigger: {
        ...definition.trigger,
        match: { ...definition.trigger.match, command: 'acme deploy2 {name}' },
      },
    }
    const replaced = await setup({
      definitions: [definition],
      installed: [{ definition: upgraded, source: 'plugin', plugin: '@acme/plugin' }],
    })
    const upgradedList = await request(replaced, DEFINITIONS_ROUTE, { session: 's1' })
    expect(
      (
        (upgradedList.body as { definitions?: Array<Record<string, unknown>> }).definitions ?? []
      ).find((entry) => entry.id === 'acme-deploy'),
    ).toMatchObject({ version: 2 })
    const upgradedTriggers = await request(replaced, TRIGGERS_ROUTE, { session: 's1' })
    expect(
      (
        (upgradedTriggers.body as { triggers?: Array<Record<string, unknown>> }).triggers ?? []
      ).find((entry) => entry.id === 'definition:acme-deploy'),
    ).toMatchObject({ filter: expect.objectContaining({ command: 'acme deploy2 {name}' }) })
  })

  it('serves an approved local override trigger instead of the installed one', async () => {
    const installed = {
      ...contributedDefinition(),
      trigger: { ...contributedDefinition().trigger, mode: 'shadow' as const },
    }
    const local = {
      ...contributedDefinition(),
      name: 'Local deploy',
      trigger: {
        ...contributedDefinition().trigger,
        mode: 'active' as const,
        match: { tool: 'shell', command: 'acme release {name}' },
      },
    }
    const value = await setup({
      definitions: [local],
      installed: [{ definition: installed, source: 'plugin', plugin: '@acme/plugin' }],
      entries: [
        {
          id: 'acme-deploy',
          name: 'Local deploy',
          version: 1,
          source: 'local',
          revision: 'rev-1',
        },
      ],
    })
    const triggers = await request(value, TRIGGERS_ROUTE, { session: 's1' })
    expect(
      ((triggers.body as { triggers?: Array<Record<string, unknown>> }).triggers ?? []).find(
        (entry) => entry.id === 'definition:acme-deploy',
      ),
    ).toMatchObject({ mode: 'active', filter: { tool: 'shell', command: 'acme release {name}' } })
    const definitions = await request(value, DEFINITIONS_ROUTE, { session: 's1' })
    expect(
      (
        (definitions.body as { definitions?: Array<Record<string, unknown>> }).definitions ?? []
      ).find((entry) => entry.id === 'acme-deploy'),
    ).toMatchObject({ source: 'local' })
  })

  it('serves runs, triggers, and health with the session selector', async () => {
    const value = await setup()
    const runs = await request(value, RUNS_ROUTE, { session: 's1' })
    expect(runs.status).toBe(200)
    expect((runs.body as { runs: unknown[] }).runs).toEqual([])
    const triggers = await request(value, TRIGGERS_ROUTE, { session: 's1' })
    expect(triggers.status).toBe(200)
    expect((triggers.body as { triggers: unknown[] }).triggers).toHaveLength(4)
    const health = await request(value, HEALTH_ROUTE, { session: 's1' })
    expect(health.status).toBe(200)
    expect(health.body).toMatchObject({ state: 'waiting', session: 's1', listenerCount: 5 })
    expect((await request(value, TRIGGERS_ROUTE, {})).status).toBe(400)
    expect((await request(value, HEALTH_ROUTE, {})).status).toBe(400)
  })

  it('serves the last trigger evaluation from the session journal', async () => {
    const value = await setup()
    const { record } = value.journal.record(
      input({
        at: 10,
        triggers: [
          { id: 'agent-turn-start', matched: true, reason: 'would-fire' },
          {
            id: 'worker-start',
            matched: false,
            reason: 'filter-mismatch',
            path: 'read',
            filter: 'subagent',
          },
        ],
      }),
    )
    await value.journal.append(value.workspaceOne, record)
    const result = await request(value, TRIGGERS_ROUTE, { session: 's1' })
    const body = result.body as {
      triggers: Array<{ id: string; last?: { at: number; matched: boolean; reason: string } }>
    }
    expect(body.triggers.find((trigger) => trigger.id === 'agent-turn-start')?.last).toEqual({
      at: 10,
      matched: true,
      reason: 'would-fire',
    })
    expect(body.triggers.find((trigger) => trigger.id === 'worker-start')?.last?.reason).toBe(
      'filter-mismatch',
    )
  })

  it('scopes events, runs, and health to the requesting session and workspace', async () => {
    const value = await setup()
    for (const session of ['s1', 's2']) {
      const { record } = value.journal.record(input({ session, turn: 1 }))
      await value.journal.append(value.workspaceOne, record)
    }
    const other = value.journal.record(input({ session: 's3' }))
    await value.journal.append(value.workspaceTwo, other.record)
    const one = await request(value, EVENTS_ROUTE, { session: 's1' })
    const two = await request(value, EVENTS_ROUTE, { session: 's2' })
    const three = await request(value, EVENTS_ROUTE, { session: 's3' })
    expect((one.body as { events: unknown[] }).events).toHaveLength(1)
    expect((two.body as { events: unknown[] }).events).toHaveLength(1)
    expect((three.body as { events: unknown[] }).events).toHaveLength(1)
    expect((await request(value, EVENTS_ROUTE, { session: 'unknown' })).status).toBe(400)
    expect((await request(value, EVENTS_ROUTE, { session: '../../etc' })).status).toBe(400)

    await mkdir(join(value.workspaceOne, '.dsh', 'delegation', 'runs'), { recursive: true })
    for (const [session, reason] of [
      ['s1', 'would-fire'],
      ['s2', 'event-mismatch'],
    ] as const) {
      const record = value.journal.record(
        input({
          session,
          summary: `read ${session}`,
          triggers: [{ id: 'agent-turn-start', matched: reason === 'would-fire', reason }],
        }),
      )
      await value.journal.append(value.workspaceOne, record.record)
      const checkpointDirectory = join(
        value.workspaceOne,
        '.dsh',
        'work-checkpoints',
        hashSession(session),
      )
      await mkdir(checkpointDirectory, { recursive: true })
      await writeFile(
        join(checkpointDirectory, '1.json'),
        JSON.stringify({
          version: 1,
          turn: 1,
          session,
          time: '2026-11-07T10:00:00.000Z',
          outcome: 'done',
          lanes: [],
          next: 'done',
        }),
        'utf8',
      )
    }
    const triggersOne = await request(value, TRIGGERS_ROUTE, { session: 's1' })
    const triggersTwo = await request(value, TRIGGERS_ROUTE, { session: 's2' })
    const lastOf = (body: unknown): unknown =>
      (body as { triggers: Array<{ id: string; last?: { reason: string } }> }).triggers.find(
        (trigger) => trigger.id === 'agent-turn-start',
      )?.last?.reason
    expect(lastOf(triggersOne.body)).toBe('would-fire')
    expect(lastOf(triggersTwo.body)).toBe('event-mismatch')
    const runsOne = await request(value, RUNS_ROUTE, { session: 's1' })
    const runsTwo = await request(value, RUNS_ROUTE, { session: 's2' })
    expect((runsOne.body as { runs: Array<{ id: string }> }).runs.map((run) => run.id)).toEqual([
      'checkpoint:1',
    ])
    expect((runsTwo.body as { runs: Array<{ id: string }> }).runs.map((run) => run.id)).toEqual([
      'checkpoint:1',
    ])
    value.health.markEvent(1_111)
    value.services.healthFor(value.workspaceTwo).markEvent(3_333)
    const healthOne = await request(value, HEALTH_ROUTE, { session: 's1' })
    const healthTwo = await request(value, HEALTH_ROUTE, { session: 's2' })
    const healthThree = await request(value, HEALTH_ROUTE, { session: 's3' })
    expect((healthOne.body as { lastEventAt: number }).lastEventAt).toBe(1_111)
    expect((healthTwo.body as { lastEventAt?: number }).lastEventAt).toBeUndefined()
    expect((healthThree.body as { triggerCount: number }).triggerCount).toBe(3)
  })

  it('serves settled evidence text only from the requesting workspace', async () => {
    const value = await setup()
    const record = '.dsh/workflows/runs/run-mw6abcde-1234abcd.json'
    await mkdir(join(value.workspaceOne, '.dsh', 'workflows', 'runs'), {
      recursive: true,
    })
    await writeFile(join(value.workspaceOne, record), 'review evidence', 'utf8')
    await writeFile(join(value.workspaceOne, 'package.json'), '{}', 'utf8')
    const evidenceRoute = value.routes.find((route) => route.path === EVIDENCE_ROUTE)
    if (evidenceRoute === undefined) throw new Error('the evidence route is missing')
    const secretRecord = '.dsh/workflows/runs/secret.json'
    await writeFile(
      join(value.workspaceOne, secretRecord),
      '{"detail":"Authorization: Bearer synthetic-review-credential"}',
      'utf8',
    )
    const secretResponse = await evidenceRoute.fetch(
      new Request(
        `http://localhost${EVIDENCE_ROUTE}?session=s1&path=${encodeURIComponent(secretRecord)}`,
      ),
    )
    expect(await secretResponse.text()).not.toContain('synthetic-review-credential')

    const structured = '.dsh/workflows/runs/structured.json'
    await writeFile(
      join(value.workspaceOne, structured),
      JSON.stringify(
        {
          verdict: 'PASS',
          detail: 'Authorization: Bearer synthetic-review-credential',
          findings: [],
        },
        null,
        2,
      ),
      'utf8',
    )
    const structuredResponse = await evidenceRoute.fetch(
      new Request(
        `http://localhost${EVIDENCE_ROUTE}?session=s1&path=${encodeURIComponent(structured)}`,
      ),
    )
    const structuredBody = await structuredResponse.text()
    expect(structuredBody).toContain('"verdict": "PASS"')
    expect(structuredBody).not.toContain('synthetic-review-credential')
    const served = await evidenceRoute.fetch(
      new Request(
        `http://localhost${EVIDENCE_ROUTE}?session=s1&path=${encodeURIComponent(record)}`,
      ),
    )
    expect(served.status).toBe(200)
    expect(await served.text()).toBe('review evidence')
    // A canonical local review record keeps the publisher's larger bound, while
    // every other evidence kind keeps the ordinary 256 KiB limit.
    const reviewRecord = '.dsh/workflows/records/task-review/auth/tasks/0123456789abcdef.json'
    await mkdir(
      join(value.workspaceOne, '.dsh', 'workflows', 'records', 'task-review', 'auth', 'tasks'),
      {
        recursive: true,
      },
    )
    await writeFile(
      join(value.workspaceOne, reviewRecord),
      JSON.stringify({ verdict: 'FINDINGS', findings: [], pad: 'x'.repeat(300 * 1024) }),
      'utf8',
    )
    const bigReview = await evidenceRoute.fetch(
      new Request(
        `http://localhost${EVIDENCE_ROUTE}?session=s1&path=${encodeURIComponent(reviewRecord)}`,
      ),
    )
    expect(bigReview.status).toBe(200)
    const checkpoint = '.dsh/work-checkpoints/session/pad.json'
    await mkdir(join(value.workspaceOne, '.dsh', 'work-checkpoints', 'session'), {
      recursive: true,
    })
    await writeFile(join(value.workspaceOne, checkpoint), 'x'.repeat(300 * 1024), 'utf8')
    const bigCheckpoint = await evidenceRoute.fetch(
      new Request(
        `http://localhost${EVIDENCE_ROUTE}?session=s1&path=${encodeURIComponent(checkpoint)}`,
      ),
    )
    expect(bigCheckpoint.status).toBe(404)
    const outside = await request(value, EVIDENCE_ROUTE, {
      session: 's1',
      query: 'path=../secret.txt',
    })
    expect(outside.status).toBe(400)
    const traversal = await request(value, EVIDENCE_ROUTE, {
      session: 's1',
      query: 'path=.dsh%2Fworkflows%2F..%2F..%2Fpackage.json',
    })
    expect(traversal.status).toBe(400)
    const direct = await request(value, EVIDENCE_ROUTE, {
      session: 's1',
      query: 'path=package.json',
    })
    expect(direct.status).toBe(400)
    const missing = await request(value, EVIDENCE_ROUTE, {
      session: 's1',
      query: 'path=.dsh/workflows/runs/none.json',
    })
    expect(missing.status).toBe(404)
    const empty = await request(value, EVIDENCE_ROUTE, { session: 's1' })
    expect(empty.status).toBe(400)
  })

  it('rejects a non-GET and bounds an internal error body', async () => {
    const value = await setup()
    const post = await request(value, EVENTS_ROUTE, { session: 's1', method: 'POST' })
    expect(post.status).toBe(405)
    const throwing = createWorkflowRoutes({
      ...value.services,
      journal: {
        read: async () => {
          throw new Error('x'.repeat(1000))
        },
      } as unknown as Journal,
    })
    const route = throwing.find((candidate) => candidate.path === EVENTS_ROUTE)
    const response = await route?.fetch(new Request(`http://localhost${EVENTS_ROUTE}?session=s1`))
    expect(response?.status).toBe(500)
    const text = JSON.stringify(await response?.json())
    expect(text.length).toBeLessThan(400)
  })
})

describe('workflow statistics', () => {
  async function recordRun(
    workspace: string,
    id: string,
    status: string,
    definition = 'retro',
  ): Promise<void> {
    const directory = join(workspace, '.dsh', 'workflows', 'runs')
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, `${id}.json`),
      JSON.stringify({
        v: 1,
        id,
        definition: { id: definition, name: definition, version: 1 },
        status,
        session: 's1',
        steps: [],
        createdAt: 1_762_500_000_000,
      }),
      'utf8',
    )
  }

  it('counts each trigger evaluation and reports zero for an unevaluated trigger', async () => {
    const value = await setup()
    const records = [
      [{ id: 'agent-turn-stop', matched: true, reason: 'run-created' }],
      [{ id: 'agent-turn-stop', matched: false, reason: 'filter-mismatch' }],
      [{ id: 'definition:retro', matched: true, reason: 'run-created' }],
    ]
    for (const [index, triggers] of records.entries()) {
      const { record } = value.journal.record(input({ at: 1000 + index, triggers }))
      await value.journal.append(value.workspaceOne, record)
    }
    const response = await request(value, TRIGGERS_ROUTE, { session: 's1' })
    const body = response.body as {
      triggers: Array<{
        id: string
        counts: { matched: number; total: number }
        last?: { matched: boolean; reason: string }
      }>
    }
    const fired = body.triggers.find((entry) => entry.id === 'agent-turn-stop')
    expect(fired?.counts).toEqual({ matched: 1, total: 2 })
    expect(fired?.last).toMatchObject({ matched: false, reason: 'filter-mismatch' })
    const untouched = body.triggers.find(
      (entry) => entry.id !== 'agent-turn-stop' && entry.id !== 'definition:retro',
    )
    expect(untouched?.counts).toEqual({ matched: 0, total: 0 })
  })

  it('aggregates per-definition run counts by the stored lifecycle', async () => {
    const value = await setup()
    for (const status of [
      'completed',
      'failed',
      'cancelled',
      'interrupted',
      'running',
      'blocked',
    ]) {
      await recordRun(value.workspaceOne, `run-${status}`, status)
    }
    const stats = await request(value, RUNS_ROUTE, { session: 's1', query: 'stats=1' })
    expect(stats.status).toBe(200)
    const definitions = (
      stats.body as { stats: { definitions: Record<string, Record<string, number>> } }
    ).stats.definitions
    expect(definitions.retro).toMatchObject({
      completed: 1,
      failed: 1,
      cancelled: 1,
      interrupted: 1,
      running: 1,
      blocked: 1,
      total: 6,
    })
    const paged = await request(value, RUNS_ROUTE, { session: 's1' })
    const runs = (paged.body as { runs: Array<{ status: string; lifecycle?: string }> }).runs
    const pairs: Record<string, string> = {
      completed: 'done',
      failed: 'failed',
      cancelled: 'failed',
      interrupted: 'running',
      running: 'running',
      blocked: 'running',
    }
    for (const [lifecycle, status] of Object.entries(pairs)) {
      expect(runs.find((run) => run.lifecycle === lifecycle)?.status).toBe(status)
    }
  })

  it('groups buckets per definition and ignores paging parameters', async () => {
    const value = await setup()
    await recordRun(value.workspaceOne, 'run-a1', 'completed', 'flow-a')
    await recordRun(value.workspaceOne, 'run-a2', 'failed', 'flow-a')
    await recordRun(value.workspaceOne, 'run-b1', 'completed', 'flow-b')
    await recordRun(value.workspaceOne, 'run-b2', 'running', 'flow-b')
    await recordRun(value.workspaceOne, 'run-b3', 'blocked', 'flow-b')
    await recordRun(value.workspaceOne, 'run-b4', 'unknown', 'flow-b')
    const stats = await request(value, RUNS_ROUTE, {
      session: 's1',
      query: 'stats=1&limit=1&cursor=5',
    })
    const definitions = (
      stats.body as { stats: { definitions: Record<string, Record<string, number>> } }
    ).stats.definitions
    expect(definitions['flow-a']).toMatchObject({ completed: 1, failed: 1, total: 2 })
    expect(definitions['flow-b']).toMatchObject({
      completed: 1,
      running: 1,
      blocked: 1,
      total: 3,
    })
    const empty = await request(value, RUNS_ROUTE, { session: 's2', query: 'stats=1' })
    expect(
      (empty.body as { stats: { definitions: Record<string, unknown> } }).stats.definitions,
    ).toEqual({})
  })

  it('keeps a definition named constructor as its own bucket', async () => {
    const value = await setup()
    await recordRun(value.workspaceOne, 'run-ctor', 'completed', 'constructor')
    const stats = await request(value, RUNS_ROUTE, { session: 's1', query: 'stats=1' })
    const definitions = (
      stats.body as { stats: { definitions: Record<string, Record<string, number>> } }
    ).stats.definitions
    expect(definitions.constructor).toMatchObject({ completed: 1, total: 1 })
    expect(Object.hasOwn(definitions, 'constructor')).toBe(true)
  })

  it('counts each definition entry independently for a shared trigger kind', async () => {
    const definitions = [
      {
        id: 'flow-a',
        name: 'Flow A',
        version: 1,
        trigger: { kind: 'fs.change', mode: 'shadow', dedupe: 'session' },
        settings: {},
        steps: [],
      },
      {
        id: 'flow-b',
        name: 'Flow B',
        version: 1,
        trigger: { kind: 'fs.change', mode: 'active', dedupe: 'session' },
        settings: {},
        steps: [],
      },
    ]
    const value = await setup({ definitions })
    const records = [
      [{ id: 'definition:flow-a', matched: true, reason: 'run-created' }],
      [{ id: 'definition:flow-a', matched: true, reason: 'run-created' }],
      [{ id: 'definition:flow-a', matched: false, reason: 'filter-mismatch' }],
      [{ id: 'definition:flow-b', matched: true, reason: 'run-created' }],
    ]
    for (const [index, triggers] of records.entries()) {
      const { record } = value.journal.record(input({ at: 2000 + index, triggers }))
      await value.journal.append(value.workspaceOne, record)
    }
    const response = await request(value, TRIGGERS_ROUTE, { session: 's1' })
    const triggers = (
      response.body as {
        triggers: Array<{
          id: string
          source?: string
          event: string
          counts: { matched: number; total: number }
        }>
      }
    ).triggers
    const definitionEntries = triggers.filter((entry) => entry.source === 'workflow-definition')
    expect(definitionEntries.map((entry) => entry.id)).toEqual([
      'definition:flow-a',
      'definition:flow-b',
    ])
    expect(definitionEntries.every((entry) => entry.event === 'fs.change')).toBe(true)
    expect(definitionEntries.find((entry) => entry.id === 'definition:flow-a')?.counts).toEqual({
      matched: 2,
      total: 3,
    })
    expect(definitionEntries.find((entry) => entry.id === 'definition:flow-b')?.counts).toEqual({
      matched: 1,
      total: 1,
    })
    const empty = await request(value, TRIGGERS_ROUTE, { session: 's2' })
    expect(
      (
        empty.body as { triggers: Array<{ counts: { matched: number; total: number } }> }
      ).triggers.every((entry) => entry.counts.matched === 0 && entry.counts.total === 0),
    ).toBe(true)
    expect((await request(value, TRIGGERS_ROUTE, { session: 'nope' })).status).toBe(400)
  })

  it('derives the lifecycle for checkpoint rows', async () => {
    const value = await setup()
    const checkpointDirectory = join(
      value.workspaceOne,
      '.dsh',
      'work-checkpoints',
      hashSession('s1'),
    )
    await mkdir(checkpointDirectory, { recursive: true })
    await writeFile(
      join(checkpointDirectory, '1.json'),
      JSON.stringify({
        version: 1,
        turn: 1,
        session: 's1',
        time: new Date(1_762_500_000_000).toISOString(),
        outcome: 'done',
        lanes: [],
        next: 'done',
      }),
      'utf8',
    )
    const paged = await request(value, RUNS_ROUTE, { session: 's1' })
    const runs = (
      paged.body as { runs: Array<{ source: string; status: string; lifecycle?: string }> }
    ).runs
    expect(runs.find((run) => run.source === 'checkpoint')?.lifecycle).toBe('completed')
  })
})

describe('live review route', () => {
  function entry(session: string, overrides: Partial<ReviewLiveEntry> = {}): ReviewLiveEntry {
    return {
      session,
      runId: `run-${session}`,
      change: 'show-review-status',
      definition: 'spec-review',
      unit: 'spec',
      state: 'live',
      attempt: 1,
      since: '2026-11-18T20:55:00.000Z',
      ...overrides,
    }
  }

  function settledEntry(
    session: string,
    overrides: Partial<ReviewSettledEntry> = {},
  ): ReviewSettledEntry {
    return {
      session,
      runId: `settled-${session}`,
      change: 'show-review-status',
      definition: 'spec-review',
      unit: 'spec',
      state: 'settled',
      attempt: 1,
      since: '2026-11-18T20:55:00.000Z',
      title: 'Whole-spec review',
      verdict: 'PASS',
      findings: 0,
      classes: [],
      settledAt: '2026-11-18T20:56:00.000Z',
      ...overrides,
    }
  }

  /** A route setup whose review feed is served from a workspace-keyed map. */
  async function liveSetup(): Promise<{
    value: Setup
    feeds: Map<string, ReviewFeed>
    calls: string[]
  }> {
    const feeds = new Map<string, ReviewFeed>()
    const calls: string[] = []
    const value = await setup({
      feed: async (workspace) => {
        calls.push(workspace)
        return feeds.get(workspace) ?? { live: [], settled: [] }
      },
    })
    return { value, feeds, calls }
  }

  it('forwards due rows to their session and redacts the start command', async () => {
    const { value, feeds } = await liveSetup()
    const due = (session: string, command: string): ReviewDueEntry => ({
      session,
      change: 'show-review-status',
      definition: 'integration-review',
      unit: 'integration',
      title: 'Integration review',
      command,
    })
    feeds.set(value.workspaceOne, {
      live: [entry('s1')],
      settled: [],
      due: [
        due(
          's1',
          'workflows(action: "start", definitionId: "integration-review", change: "show-review-status")',
        ),
        due(
          's2',
          'workflows(action: "start", definitionId: "spec-review", change: "show-review-status")',
        ),
        // A malformed identity never leaves the host.
        { ...due('s1', 'workflows(action: "start")'), change: '../escape' },
        due('s1', `workflows(action: "start", change: "${value.workspaceOne}/x")`),
      ],
    })
    // The list form stays session-attributed, exactly like the live rows.
    const list = await request(value, LIVE_REVIEWS_ROUTE, { query: 'sessions=s1' })
    expect(list.status).toBe(200)
    const listBody = list.body as ReviewFeed
    expect(listBody.due?.map((row) => row.session)).toEqual(['s1', 's1'])
    // The start command is user-facing text: the workspace path is redacted.
    expect(listBody.due?.[1]?.command).toContain('[path]')
    expect(JSON.stringify(list.body)).not.toContain(value.workspaceOne)
    // The workspace form reports every due unit; an empty feed still sends the array.
    const workspaceForm = await request(value, LIVE_REVIEWS_ROUTE, { query: 'session=s1' })
    expect((workspaceForm.body as ReviewFeed).due?.map((row) => row.session)).toEqual([
      's1',
      's2',
      's1',
    ])
    feeds.set(value.workspaceOne, { live: [], settled: [] })
    const empty = await request(value, LIVE_REVIEWS_ROUTE, { query: 'session=s1' })
    expect((empty.body as ReviewFeed).due).toEqual([])
  })

  it('serves the workspace form across sessions and the session-attributed list form', async () => {
    const { value, feeds, calls } = await liveSetup()
    feeds.set(value.workspaceOne, {
      live: [entry('s1'), entry('s2', { change: 'another-change', unit: 'tasks', label: '1.2' })],
      settled: [settledEntry('s2')],
    })
    feeds.set(value.workspaceTwo, { live: [entry('s3')], settled: [] })

    // An idle session A reads session B's live review in the same workspace.
    const workspaceForm = await request(value, LIVE_REVIEWS_ROUTE, { query: 'session=s1' })
    expect(workspaceForm.status).toBe(200)
    const workspaceBody = workspaceForm.body as ReviewFeed
    expect(workspaceBody.live.map((row) => row.session)).toEqual(['s1', 's2'])
    expect(workspaceBody.settled.map((row) => row.session)).toEqual(['s2'])
    expect(workspaceBody.live[1]).toEqual({
      session: 's2',
      runId: 'run-s2',
      change: 'another-change',
      definition: 'spec-review',
      unit: 'tasks',
      label: '1.2',
      state: 'live',
      attempt: 1,
      since: '2026-11-18T20:55:00.000Z',
    })
    // Only the review fields leave the host; no prompt, finding, run, or path.
    expect(Object.keys(workspaceBody.live[0] ?? {}).sort()).toEqual([
      'attempt',
      'change',
      'definition',
      'runId',
      'session',
      'since',
      'state',
      'unit',
    ])
    expect(workspaceBody.settled[0]).toMatchObject({
      title: 'Whole-spec review',
      verdict: 'PASS',
      findings: 0,
      classes: [],
      settledAt: '2026-11-18T20:56:00.000Z',
    })
    expect(JSON.stringify(workspaceForm.body)).not.toContain(value.workspaceOne)
    expect(calls).toEqual([value.workspaceOne])

    // The list form stays session-attributed: A never sees B's entry.
    calls.length = 0
    const listForm = await request(value, LIVE_REVIEWS_ROUTE, { query: 'sessions=s1,s1' })
    expect(listForm.status).toBe(200)
    const listBody = listForm.body as ReviewFeed
    expect(listBody.live.map((row) => row.session)).toEqual(['s1'])
    expect(listBody.settled).toEqual([])
    expect(calls).toEqual([value.workspaceOne])

    // One read per distinct workspace, in request order.
    calls.length = 0
    const twoWorkspaces = await request(value, LIVE_REVIEWS_ROUTE, {
      query: 'sessions=s1,s2,s3',
    })
    expect((twoWorkspaces.body as ReviewFeed).live.map((row) => row.session)).toEqual([
      's1',
      's2',
      's3',
    ])
    expect(calls).toEqual([value.workspaceOne, value.workspaceTwo])

    // An unknown or closed id is skipped, not an error.
    calls.length = 0
    const skipped = await request(value, LIVE_REVIEWS_ROUTE, { query: 'sessions=s1,ghost' })
    expect(skipped.status).toBe(200)
    expect((skipped.body as ReviewFeed).live.map((row) => row.session)).toEqual(['s1'])
    const unknown = await request(value, LIVE_REVIEWS_ROUTE, { query: 'session=ghost' })
    expect(unknown).toEqual({ status: 200, body: { live: [], settled: [], due: [] } })
  })

  it('omits a settled row whose identity contains the workspace path', async () => {
    const { value, feeds } = await liveSetup()
    const workspacePath = value.workspaceOne
    feeds.set(value.workspaceOne, {
      live: [],
      settled: [
        settledEntry('s1', { runId: workspacePath }),
        settledEntry('s1', { runId: 'run-path-session', session: workspacePath }),
        settledEntry('s1', { runId: 'run-path-definition', definition: workspacePath }),
        settledEntry('s1', { runId: 'run-ok' }),
      ],
    })
    const response = await request(value, LIVE_REVIEWS_ROUTE, { query: 'session=s1' })
    expect(response.status).toBe(200)
    expect((response.body as ReviewFeed).settled.map((row) => row.runId)).toEqual(['run-ok'])
    expect(JSON.stringify(response.body)).not.toContain(workspacePath)
  })

  it('refuses an ambiguous request, the session cap, and a non-GET method', async () => {
    const { value, calls } = await liveSetup()
    const refuse = (query: string): Promise<{ status: number; body: unknown }> =>
      request(value, LIVE_REVIEWS_ROUTE, { query })
    expect(await refuse('')).toEqual({ status: 400, body: { error: 'a session id is required' } })
    expect(await refuse('session=')).toEqual({
      status: 400,
      body: { error: 'a session id is required' },
    })
    expect(await refuse('sessions=')).toEqual({
      status: 400,
      body: { error: 'a session id is required' },
    })
    expect(await refuse('session=s1&sessions=s2')).toEqual({
      status: 400,
      body: { error: 'send either session or sessions, not both' },
    })
    const ids = (count: number): string =>
      Array.from({ length: count }, (_, index) => `s${String(index)}`).join(',')
    expect(await refuse(`sessions=${ids(MAX_LIVE_SESSIONS + 1)}`)).toEqual({
      status: 400,
      body: { error: 'at most 100 sessions' },
    })
    // Exactly the cap is allowed; the three live setup ids resolve normally.
    expect(await refuse(`sessions=${ids(MAX_LIVE_SESSIONS)}`)).toEqual({
      status: 200,
      body: { live: [], settled: [], due: [] },
    })
    expect(calls).toEqual([value.workspaceOne, value.workspaceTwo])
    const beforePost = calls.length
    const routeDefinition = value.routes.find((route) => route.path === LIVE_REVIEWS_ROUTE)
    if (routeDefinition === undefined) throw new Error('the live reviews route is missing')
    const refused = await routeDefinition.fetch(
      new Request(`http://localhost${LIVE_REVIEWS_ROUTE}?session=s1`, { method: 'POST' }),
    )
    expect(refused.status).toBe(405)
    expect(refused.headers.get('allow')).toBe('GET')
    expect(calls).toHaveLength(beforePost)
  })

  it('redacts workspace paths from a label, title, and live prompt at the route boundary', async () => {
    const { value, feeds } = await liveSetup()
    const prompt = `Review (${value.workspaceOne}\\openspec) token=abcdef123456 at (${value.workspaceOne})`
    const liveTitle = `(${value.workspaceOne}\\Native) authorization: secret`
    const settledTitle = `(${value.workspaceOne}\\Whole) token=abcdef123456`
    const settledWithPreview = {
      ...settledEntry('s1', { title: settledTitle }),
      prompt,
    } as ReviewSettledEntry
    feeds.set(value.workspaceOne, {
      live: [
        entry('s1', {
          label: `2. (${value.workspaceOne}) section`,
          title: liveTitle,
          prompt,
        }),
      ],
      // A producer that still carries a preview on a settlement must not leak
      // it past the live window.
      settled: [settledWithPreview],
    })
    for (const query of ['session=s1', 'sessions=s1']) {
      const response = await request(value, LIVE_REVIEWS_ROUTE, { query })
      expect(response.status).toBe(200)
      const body = response.body as ReviewFeed
      expect(body.live[0]?.label).toContain('[path]')
      expect(body.live[0]?.label).not.toContain(value.workspaceOne)
      expect(body.live[0]?.title).toContain('[path]')
      expect(body.live[0]?.title).not.toContain(value.workspaceOne)
      expect(body.live[0]?.title).toContain('[secret]')
      expect(body.live[0]?.title?.length).toBeLessThanOrEqual(80)
      expect(body.live[0]?.prompt).toContain('[path]')
      expect(body.live[0]?.prompt).toContain('[secret]')
      expect(body.live[0]?.prompt?.length).toBeLessThanOrEqual(2_000)
      expect(body.settled[0]?.title).toContain('[path]')
      expect(body.settled[0]?.title).not.toContain(value.workspaceOne)
      expect(body.settled[0]?.title).toContain('[secret]')
      expect(body.settled[0]?.title?.length).toBeLessThanOrEqual(80)
      // The retained tail is live-preview-free in both request forms.
      expect(body.settled[0]).not.toHaveProperty('prompt')
      expect(JSON.stringify(response.body)).not.toContain(value.workspaceOne)
      expect(JSON.stringify(response.body)).not.toContain(prompt)
    }
  })

  it('keeps one row when a run is both live and settled during a poll', async () => {
    const { value, feeds } = await liveSetup()
    feeds.set(value.workspaceOne, {
      live: [entry('s1')],
      settled: [settledEntry('s1', { runId: 'run-s1' })],
    })
    const response = await request(value, LIVE_REVIEWS_ROUTE, { query: 'session=s1' })
    const body = response.body as ReviewFeed
    expect(body.live).toHaveLength(1)
    expect(body.settled).toEqual([])
  })

  it('returns empty lists when nothing is live or settled', async () => {
    const value = await setup()
    expect(await request(value, LIVE_REVIEWS_ROUTE, { query: 'session=s1' })).toEqual({
      status: 200,
      body: { live: [], settled: [], due: [] },
    })
  })
})
