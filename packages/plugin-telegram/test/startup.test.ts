import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../src/host/index.js'
import {
  assistant,
  event,
  FakeController,
  FakeGateway,
  FakeSession,
  FakeSessions,
  FakeTitles,
  FakeUserQuestions,
  FakeWorkspace,
  turnStart,
} from './support/fakes.js'

interface FakeHost {
  readonly ctx: Context
  readonly info: string[]
  readonly warn: string[]
  readonly listeners: Map<string, ((...args: never[]) => unknown)[]>
  readonly disposers: (() => void)[]
  readonly services: Record<string, unknown>
}

function fakeHost(options: { readonly runEffects?: boolean } = {}): FakeHost {
  const info: string[] = []
  const warn: string[] = []
  const listeners = new Map<string, ((...args: never[]) => unknown)[]>()
  const disposers: (() => void)[] = []
  const sessions = new FakeSessions()
  const session = sessions.add(new FakeSession('session-a'))
  const titles = new FakeTitles()
  titles.titles.set('session-a', 'Wired session')
  const controller = new FakeController()
  controller.items = [{ sessionId: 'session-a' }]
  const gateway = new FakeGateway()
  const services: Record<string, unknown> = {
    sessions,
    agents: {
      get: (sessionId: string) =>
        sessionId === 'session-a' ? { id: sessionId, session } : undefined,
    },
    sessionController: controller,
    userQuestions: new FakeUserQuestions(),
    sessionTitle: titles,
    typertGateway: gateway,
    workspaceRegistry: new FakeWorkspace(),
  }
  const ctx = {
    logger: (name: string) => {
      void name
      return {
        info: (message: string) => info.push(message),
        warn: (message: string) => warn.push(message),
        debug: () => undefined,
        error: (message: string) => warn.push(message),
      }
    },
    get: (name: string) => services[name],
    on: (name: string, listener: (...args: never[]) => unknown) => {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
    },
    effect: (execute: () => (() => void) | void) => {
      if (options.runEffects === false) return
      const disposer = execute()
      if (typeof disposer === 'function') disposers.push(disposer)
    },
  } as unknown as Context
  return { ctx, info, warn, listeners, disposers, services }
}

function dispatch(host: FakeHost, name: string, ...args: unknown[]): void {
  for (const listener of host.listeners.get(name) ?? []) {
    ;(listener as unknown as (...values: unknown[]) => void)(...args)
  }
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function reply(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

/** Fake Telegram API for the startup migration tests; the long poll stays open. */
function migrationFetch(
  calls: string[],
  inFlight: Promise<Response>,
): (url: string | URL | Request, init?: RequestInit) => Promise<Response> {
  return async (url, init) => {
    const method = String(url).split('/').at(-1) ?? ''
    calls.push(method)
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
      user_id?: number
    }
    if (method === 'getMe') return reply({ ok: true, result: { id: 900, is_bot: true } })
    if (method === 'getChatMemberCount') return reply({ ok: true, result: 2 })
    if (method === 'getChatMember') {
      return reply({
        ok: true,
        result: {
          status: body.user_id === 42 ? 'member' : 'administrator',
          user: { id: body.user_id },
        },
      })
    }
    if (method === 'getUpdates') return inFlight
    return reply({ ok: true, result: true })
  }
}

function readState(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
}

const previousHome = process.env.DSH_HOME

afterEach(() => {
  vi.unstubAllGlobals()
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
})

describe('telegram plugin entry point', () => {
  it('logs exactly one informational line and makes no request when a setting is absent', () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const configs = [
      {},
      { instanceId: 'instance-a' },
      { instanceId: 'instance-a', token: 'secret' },
      { instanceId: 'instance-a', token: 'secret', ownerId: 42 },
      { token: 'secret', ownerId: 42, chatId: -100 },
      { instanceId: '  ', token: 'secret', ownerId: 42, chatId: -100 },
      { instanceId: 'bad id', token: 'secret', ownerId: 42, chatId: -100 },
      { instanceId: 'x'.repeat(65), token: 'secret', ownerId: 42, chatId: -100 },
      {
        enabled: false,
        token: 'secret',
        ownerId: 42,
        chatId: -100,
        instanceId: 'instance-a',
      },
    ]
    for (const config of configs) {
      const host = fakeHost()
      apply(host.ctx, config)
      expect(host.info).toHaveLength(1)
      expect(host.info[0]).toContain('inert')
      expect(host.warn).toEqual([])
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('drives the real Host event registrations through the plugin entry point', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-telegram-home-'))
    process.env.DSH_HOME = home
    writeFileSync(
      join(home, '.dsh-setup-telegram.json'),
      JSON.stringify({
        version: 1,
        botId: 900,
        ownerId: 42,
        boundChatId: -100,
        boundAt: 0,
        offset: 0,
        uncommittedOffset: 0,
        topics: {},
        questions: {},
        inbox: [],
        receipts: [],
        deliverySuspended: false,
      }),
    )
    const calls: string[] = []
    const sentTexts: string[] = []
    const inFlight = new Promise<Response>(() => undefined)
    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      const method = String(url).split('/').at(-1) ?? ''
      calls.push(method)
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        user_id?: number
        text?: string
      }
      if (method === 'sendMessage' && typeof body.text === 'string') sentTexts.push(body.text)
      if (method === 'getMe') return reply({ ok: true, result: { id: 900, is_bot: true } })
      if (method === 'getChatMemberCount') return reply({ ok: true, result: 2 })
      if (method === 'getChatMember') {
        return reply({
          ok: true,
          result: {
            status: body.user_id === 42 ? 'member' : 'administrator',
            user: { id: body.user_id },
          },
        })
      }
      if (method === 'createForumTopic')
        return reply({ ok: true, result: { message_thread_id: 10, name: 'topic' } })
      if (method === 'editForumTopic') return reply({ ok: true, result: true })
      if (method === 'sendMessage')
        return reply({ ok: true, result: { message_id: 100, chat: { id: -100 } } })
      if (method === 'getUpdates') return inFlight
      return reply({ ok: true, result: true })
    })

    const host = fakeHost()
    apply(host.ctx, { token: 'secret', ownerId: 42, chatId: -100, instanceId: 'instance-a' })
    await waitFor(() => calls.includes('getChatMember'))
    await waitFor(() => calls.includes('getUpdates'))
    const statePath = join(home, '.dsh-setup-telegram.json')
    const readState = (): Record<string, unknown> =>
      JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>

    const session = new FakeSession('session-a')
    const message = assistant(1, 'startup message')
    session.push(turnStart(1), message)
    dispatch(host, 'session/event', session, turnStart(1))
    dispatch(host, 'session/event', session, message)
    await waitFor(() => {
      const topics = readState().topics as Record<string, { status?: string }> | undefined
      return topics?.['session-a']?.status === 'active'
    })
    expect(calls).toContain('createForumTopic')

    dispatch(host, 'workspace/session-archived', { sessionId: 'session-a' })
    await waitFor(() => {
      const topics = readState().topics as Record<string, { archived?: boolean }> | undefined
      return topics?.['session-a']?.archived === true
    })

    // The production agent/error subscription, not the observer helper.
    const errored = new FakeSession('session-b')
    dispatch(host, 'agent/error', {
      agent: { session: errored },
      turn: 3,
      error: new Error('boom'),
    })
    // The shipped outbox paces the group at one job per three seconds: the turn
    // start adds a typing action, and archive/creation add renames ahead of this one.
    // Topic creation now reserves its own slot too.
    await waitFor(() => sentTexts.some((text) => text.includes('boom')), 30_000)
    const errors = sentTexts.filter((text) => text.includes('boom'))
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('Untitled')

    for (const disposer of host.disposers) disposer()
  })

  it('keeps an approval under the admission deadline when topic creation is refused', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-telegram-home-'))
    process.env.DSH_HOME = home
    writeFileSync(
      join(home, '.dsh-setup-telegram.json'),
      JSON.stringify({
        version: 1,
        botId: 900,
        ownerId: 42,
        boundChatId: -100,
        boundAt: 0,
        offset: 0,
        uncommittedOffset: 0,
        topics: {},
        questions: {},
        inbox: [],
        receipts: [],
        deliverySuspended: false,
      }),
    )
    const calls: string[] = []
    const inFlight = new Promise<Response>(() => undefined)
    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      const method = String(url).split('/').at(-1) ?? ''
      calls.push(method)
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        user_id?: number
      }
      if (method === 'getMe') return reply({ ok: true, result: { id: 900, is_bot: true } })
      if (method === 'getChatMemberCount') return reply({ ok: true, result: 2 })
      if (method === 'getChatMember') {
        return reply({
          ok: true,
          result: {
            status: body.user_id === 42 ? 'member' : 'administrator',
            user: { id: body.user_id },
          },
        })
      }
      if (method === 'createForumTopic') {
        return reply({ ok: false, error_code: 403, description: 'Forbidden: not enough rights' })
      }
      if (method === 'sendMessage')
        return reply({ ok: true, result: { message_id: 100, chat: { id: -100 } } })
      if (method === 'getUpdates') return inFlight
      return reply({ ok: true, result: true })
    })
    const host = fakeHost()
    const gateway = host.services.typertGateway as FakeGateway
    gateway.live = true
    const sessions = host.services.sessions as FakeSessions
    apply(host.ctx, {
      token: 'secret',
      ownerId: 42,
      chatId: -100,
      instanceId: 'instance-a',
      approvalWaitMs: 40,
    })
    await waitFor(() => calls.includes('getUpdates'))
    const listener = host.listeners.get('approval/request')?.[0] as
      | ((request: unknown, next: () => Promise<never>) => Promise<string>)
      | undefined
    expect(listener).toBeDefined()
    const pending = listener?.(
      {
        agent: { id: 'session-a', session: sessions.get('session-a') },
        toolName: 'pwsh',
        reason: 'scope',
      },
      () => new Promise<never>(() => undefined),
    )
    // An eligible root whose creation is refused is an outage: the admission
    // deadline still settles it instead of leaving the caller pending.
    await expect(pending).resolves.toBe('unavailable')
    expect(calls).toContain('createForumTopic')
    for (const disposer of host.disposers) disposer()
  })

  it('adopts a complete pre-instance binding once across two starts', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-telegram-adopt-'))
    process.env.DSH_HOME = home
    const statePath = join(home, '.dsh-setup-telegram.json')
    writeFileSync(
      statePath,
      JSON.stringify({
        version: 1,
        botId: 900,
        ownerId: 42,
        boundChatId: -100,
        boundAt: 123,
        offset: 0,
        uncommittedOffset: 0,
        topics: {},
        questions: {},
        inbox: [],
        receipts: [],
        deliverySuspended: false,
      }),
    )
    const calls: string[] = []
    const inFlight = new Promise<Response>(() => undefined)
    vi.stubGlobal('fetch', migrationFetch(calls, inFlight))
    const config = {
      token: 'secret',
      ownerId: 42,
      chatId: -100,
      instanceId: 'instance-a',
    }

    const first = fakeHost()
    try {
      apply(first.ctx, config)
      await waitFor(() => calls.includes('getUpdates'))
      const adopted = readState(statePath)
      expect(adopted.instanceId).toBe('instance-a')
      expect(adopted.boundChatId).toBe(-100)
      expect(adopted.boundAt).toBe(123)
      expect(adopted.deliverySuspended).toBe(false)
      expect(adopted.pendingRebindReport).toBeUndefined()
      expect(first.warn).toEqual([])
    } finally {
      for (const disposer of first.disposers) disposer()
    }

    // A second start must see the stored instance and adopt nothing again.
    const second = fakeHost()
    try {
      apply(second.ctx, config)
      await waitFor(() => calls.filter((method) => method === 'getUpdates').length >= 2)
      const restarted = readState(statePath)
      expect(restarted.instanceId).toBe('instance-a')
      expect(restarted.boundChatId).toBe(-100)
      expect(restarted.boundAt).toBe(123)
      expect(restarted.pendingRebindReport).toBeUndefined()
      expect(second.warn).toEqual([])
    } finally {
      for (const disposer of second.disposers) disposer()
    }
  })

  it('keeps a bound foreign instance binding-only across restarts without overwriting it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-telegram-foreign-'))
    process.env.DSH_HOME = home
    const statePath = join(home, '.dsh-setup-telegram.json')
    writeFileSync(
      statePath,
      JSON.stringify({
        version: 1,
        botId: 900,
        ownerId: 42,
        instanceId: 'instance-b',
        boundChatId: -100,
        boundAt: 1,
        offset: 0,
        uncommittedOffset: 0,
        topics: {},
        questions: {},
        inbox: [],
        receipts: [],
        deliverySuspended: false,
      }),
    )
    const calls: string[] = []
    const inFlight = new Promise<Response>(() => undefined)
    vi.stubGlobal('fetch', migrationFetch(calls, inFlight))
    for (let start = 1; start <= 2; start += 1) {
      const host = fakeHost()
      try {
        apply(host.ctx, {
          token: 'secret',
          ownerId: 42,
          chatId: -100,
          instanceId: 'instance-a',
        })
        // The positive barrier: binding-only still starts polling, but never
        // reaches the audience check that would open delivery.
        await waitFor(() => calls.filter((method) => method === 'getUpdates').length >= start)
        const state = readState(statePath)
        expect(state.instanceId).toBe('instance-b')
        expect(state.boundChatId).toBe(-100)
        expect(state.deliverySuspended).toBe(true)
        expect(host.warn).toEqual([])
      } finally {
        for (const disposer of host.disposers) disposer()
      }
    }
    expect(calls).not.toContain('getChatMemberCount')
  })

  it('retires an unadoptable legacy binding from durable receipts and stays suspended', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-telegram-retire-'))
    process.env.DSH_HOME = home
    const statePath = join(home, '.dsh-setup-telegram.json')
    const flushedRequest = 'telegram-900-0-8'
    writeFileSync(
      statePath,
      JSON.stringify({
        version: 1,
        botId: 900,
        ownerId: 42,
        boundChatId: -200,
        boundAt: 1,
        offset: 7,
        uncommittedOffset: 10,
        topics: {
          'session-a': {
            sessionId: 'session-a',
            threadId: 10,
            title: 'Legacy',
            status: 'active',
            retryConsumed: false,
            replacements: 0,
            archived: false,
            messageId: null,
            createdAt: 1,
            updatedAt: 1,
          },
        },
        pendingNotices: [{ id: 'stale', chatId: -200, text: 'stale', createdAt: 0 }],
        inbox: [
          {
            stream: 0,
            updateId: 8,
            offset: 9,
            kind: 'prompt',
            status: 'staged',
            createdAt: 0,
            text: 'flushed',
            sessionId: 'session-a',
            requestId: flushedRequest,
          },
          {
            stream: 0,
            updateId: 9,
            offset: 10,
            kind: 'prompt',
            status: 'staged',
            createdAt: 0,
            text: 'never admitted',
            sessionId: 'session-a',
            requestId: 'telegram-900-0-9',
          },
        ],
        receipts: [],
        deliverySuspended: false,
      }),
    )
    const calls: string[] = []
    const inFlight = new Promise<Response>(() => undefined)
    vi.stubGlobal('fetch', migrationFetch(calls, inFlight))
    const host = fakeHost()
    const sessions = host.services.sessions as FakeSessions
    sessions.get('session-a')?.push(
      event('user/message', {
        role: 'user',
        source: { kind: 'user', rpcId: flushedRequest },
        content: [{ type: 'text', text: 'flushed' }],
      }),
    )
    try {
      apply(host.ctx, {
        token: 'secret',
        ownerId: 42,
        chatId: -100,
        instanceId: 'instance-a',
      })
      await waitFor(() => calls.includes('getUpdates'))
      const state = readState(statePath)
      // The configured group differs, so the stored binding is kept, not adopted.
      expect(state.boundChatId).toBe(-200)
      expect(state.instanceId).toBeUndefined()
      expect(state.deliverySuspended).toBe(true)
      expect(state.topics).toEqual({})
      expect(state.inbox).toEqual([])
      expect(state.pendingNotices).toEqual([])
      // A flushed legacy prompt reports delivered; the never-admitted one skipped.
      expect(state.pendingRebindReport).toEqual({ delivered: 1, skipped: 1 })
      // Binding-only never verifies the audience or serves content.
      expect(calls).not.toContain('getChatMemberCount')
      expect(calls).not.toContain('sendMessage')
      expect(host.warn).toEqual([])
    } finally {
      for (const disposer of host.disposers) disposer()
    }
  })

  it('keeps a missing-identity legacy binding retired across starts without a duplicate report', async () => {
    for (const overrides of [{ botId: undefined }, { ownerId: undefined }]) {
      const home = mkdtempSync(join(tmpdir(), 'dsh-telegram-missing-'))
      process.env.DSH_HOME = home
      const statePath = join(home, '.dsh-setup-telegram.json')
      writeFileSync(
        statePath,
        JSON.stringify({
          version: 1,
          botId: 900,
          ownerId: 42,
          boundChatId: -100,
          boundAt: 1,
          offset: 7,
          uncommittedOffset: 9,
          topics: {
            'session-a': {
              sessionId: 'session-a',
              threadId: 10,
              title: 'Legacy',
              status: 'active',
              retryConsumed: false,
              replacements: 0,
              archived: false,
              messageId: null,
              createdAt: 1,
              updatedAt: 1,
            },
          },
          inbox: [
            {
              stream: 0,
              updateId: 8,
              offset: 9,
              kind: 'prompt',
              status: 'staged',
              createdAt: 0,
              text: 'never admitted',
              sessionId: 'session-a',
              requestId: 'telegram-900-0-8',
            },
          ],
          receipts: [],
          deliverySuspended: false,
          ...overrides,
        }),
      )
      const calls: string[] = []
      const inFlight = new Promise<Response>(() => undefined)
      vi.stubGlobal('fetch', migrationFetch(calls, inFlight))
      const config = { token: 'secret', ownerId: 42, chatId: -100, instanceId: 'instance-a' }
      for (let start = 1; start <= 2; start += 1) {
        const host = fakeHost()
        try {
          apply(host.ctx, config)
          await waitFor(() => calls.filter((method) => method === 'getUpdates').length >= start)
          const state = readState(statePath)
          // The incomplete binding is never adoptable; only `/start` may bind.
          expect(state.boundChatId).toBeUndefined()
          expect(state.deliverySuspended).toBe(true)
          expect(state.topics).toEqual({})
          expect(state.inbox).toEqual([])
          // A restart settles the retired journal again without doubling its report.
          expect(state.pendingRebindReport).toEqual({ delivered: 0, skipped: 1 })
          expect(host.warn).toEqual([])
        } finally {
          for (const disposer of host.disposers) disposer()
        }
      }
      expect(calls).not.toContain('getChatMemberCount')
      expect(calls).not.toContain('sendMessage')
    }
  })

  it('stamps the configured instance on a fresh start and warns nothing', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-telegram-fresh-'))
    process.env.DSH_HOME = home
    const calls: string[] = []
    const inFlight = new Promise<Response>(() => undefined)
    vi.stubGlobal('fetch', migrationFetch(calls, inFlight))
    const host = fakeHost()
    try {
      apply(host.ctx, {
        token: 'secret',
        ownerId: 42,
        chatId: -100,
        instanceId: 'instance-a',
      })
      await waitFor(() => calls.includes('getUpdates'))
      const state = readState(join(home, '.dsh-setup-telegram.json'))
      expect(state.instanceId).toBe('instance-a')
      expect(state.boundChatId).toBeUndefined()
      expect(state.deliverySuspended).toBe(true)
      expect(host.warn).toEqual([])
    } finally {
      for (const disposer of host.disposers) disposer()
    }
  })
})
