import { mkdtempSync, readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse as parseYaml } from 'yaml'
import {
  event,
  FakeController,
  FakeGateway,
  FakeSession,
  FakeSessionQuery,
  FakeSessions,
  FakeTitles,
  FakeUserQuestions,
  FakeWorkspace,
  turnEnd,
  turnStart,
} from './support/fakes.js'

interface Recorded {
  readonly method: string
  readonly body: Record<string, unknown>
}

interface FakeServer {
  readonly url: string
  readonly calls: Recorded[]
  close(): Promise<void>
}

function reply(response: ServerResponse, body: unknown): void {
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  const text = Buffer.concat(chunks).toString('utf8')
  const parsed: unknown = JSON.parse(text === '' ? '{}' : text)
  return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
}

/** Local fake Telegram; `getUpdates` holds open after the first page. */
async function startTelegram(): Promise<FakeServer> {
  const calls: Recorded[] = []
  const pending: ServerResponse[] = []
  const sockets = new Set<import('node:net').Socket>()
  let updatesServed = false
  const startUpdate = {
    update_id: 1,
    message: {
      message_id: 1,
      chat: { id: -100, type: 'supergroup', is_forum: true },
      from: { id: 42, first_name: 'Owner' },
      text: '/start',
    },
  }
  const server: Server = createServer((request, response) => {
    sockets.add(request.socket)
    request.socket.on('close', () => sockets.delete(request.socket))
    void readBody(request).then((body) => {
      const method = request.url?.split('/').at(-1) ?? ''
      calls.push({ method, body })
      if (method === 'getMe') {
        reply(response, { ok: true, result: { id: 900, is_bot: true } })
        return
      }
      if (method === 'getChatMemberCount') {
        reply(response, { ok: true, result: 2 })
        return
      }
      if (method === 'getChatMember') {
        reply(response, {
          ok: true,
          result: { status: body.user_id === 42 ? 'member' : 'administrator' },
        })
        return
      }
      if (method === 'getUpdates') {
        if (!updatesServed) {
          updatesServed = true
          reply(response, { ok: true, result: [startUpdate] })
          return
        }
        // Hold the long poll open until teardown destroys the socket.
        pending.push(response)
        return
      }
      if (method === 'createForumTopic') {
        reply(response, { ok: true, result: { message_thread_id: 10, name: 'topic' } })
        return
      }
      if (method === 'sendMessage') {
        reply(response, { ok: true, result: { message_id: 100, chat: { id: -100 } } })
        return
      }
      reply(response, { ok: true, result: true })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    calls,
    close: async () => {
      for (const response of pending.splice(0)) response.destroy()
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
    },
  }
}

async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

interface AcceptanceHost {
  readonly ctx: Context
  readonly info: string[]
  readonly warn: string[]
  readonly listeners: Map<string, ((...args: never[]) => unknown)[]>
  readonly disposers: (() => void)[]
}

function acceptanceHost(session: FakeSession, controller: FakeController): AcceptanceHost {
  const info: string[] = []
  const warn: string[] = []
  const listeners = new Map<string, ((...args: never[]) => unknown)[]>()
  const disposers: (() => void)[] = []
  const sessions = new FakeSessions()
  sessions.add(session)
  const titles = new FakeTitles()
  titles.titles.set(session.id, 'Acceptance session')
  const services: Record<string, unknown> = {
    sessions,
    agents: { get: () => undefined },
    sessionController: controller,
    userQuestions: new FakeUserQuestions(),
    sessionTitle: titles,
    typertGateway: new FakeGateway(),
    workspaceRegistry: new FakeWorkspace(),
    sessionQuery: new FakeSessionQuery(),
  }
  const ctx = {
    logger: () => ({
      info: (message: string) => info.push(message),
      warn: (message: string) => warn.push(message),
      debug: () => undefined,
      error: (message: string) => warn.push(message),
    }),
    get: (name: string) => services[name],
    on: (name: string, listener: (...args: never[]) => unknown) => {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
    },
    effect: (execute: () => (() => void) | void) => {
      const disposer = execute()
      if (typeof disposer === 'function') disposers.push(disposer)
    },
  } as unknown as Context
  return { ctx, info, warn, listeners, disposers }
}

function dispatch(host: AcceptanceHost, name: string, ...args: unknown[]): void {
  for (const listener of host.listeners.get(name) ?? []) {
    ;(listener as unknown as (...values: unknown[]) => void)(...args)
  }
}

const previousHome = process.env.DSH_HOME

afterEach(() => {
  vi.unstubAllGlobals()
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
})

/** Find one generated setup row by id at any patch depth. */
function setupRow(value: unknown, id: string): Record<string, unknown> | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = setupRow(item, id)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (record.id === id) return record
  for (const item of Object.values(record)) {
    const found = setupRow(item, id)
    if (found !== undefined) return found
  }
  return undefined
}

describe('packaged-host acceptance', () => {
  it('routes the packaged plugin to a local fake Telegram server', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-telegram-acceptance-'))
    process.env.DSH_HOME = home
    const server = await startTelegram()
    const realFetch = globalThis.fetch
    // The throwaway Host routes api.telegram.org to the local fake server.
    vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
      const source =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      return realFetch(source.replace('https://api.telegram.org', server.url), init)
    })
    const session = new FakeSession('session-a')
    const controller = new FakeController()
    controller.items = [{ sessionId: 'session-a' }]
    const host = acceptanceHost(session, controller)
    // Load the generated setup row, not the vendored entry directly: the row
    // contributes its name and configuration, and the profile override supplies
    // the synthetic credentials and the disabled:false selection.
    const setupDir = fileURLToPath(new URL('../../setup/', import.meta.url))
    const patch = parseYaml(readFileSync(join(setupDir, 'cordis.patch.yml'), 'utf8')) as unknown
    const row = setupRow(patch, 'dsh-setup-telegram')
    expect(row).toBeDefined()
    expect(row?.disabled).toBe(true)
    const rowConfig =
      typeof row?.config === 'object' && row.config !== null
        ? (row.config as Record<string, unknown>)
        : {}
    const entry = join(setupDir, 'node_modules', String(row?.name), 'lib', 'index.js')
    const packaged = (await import(pathToFileURL(entry).href)) as {
      apply: (ctx: Context, config?: Record<string, unknown>) => void
    }
    try {
      packaged.apply(host.ctx, {
        ...rowConfig,
        enabled: true,
        token: 'synthetic-token',
        ownerId: 42,
        chatId: -100,
      })
      const statePath = join(home, '.dsh-setup-telegram.json')
      const readState = (): Record<string, unknown> => {
        try {
          return JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>
        } catch {
          return {}
        }
      }
      await waitFor(() => readState().boundChatId === -100)
      await waitFor(() => readState().deliverySuspended === false)

      session.push(turnStart(1))
      dispatch(host, 'session/event', session, turnStart(1))
      await waitFor(() => {
        const topics = readState().topics as Record<string, { status?: string }> | undefined
        return topics?.['session-a']?.status === 'active'
      })

      session.push(assistantMessage('packaged completion'))
      dispatch(host, 'session/event', session, assistantMessage('packaged completion'))
      session.push(turnEnd(1))
      dispatch(host, 'session/event', session, turnEnd(1))
      // The shipped outbox paces the group at one message per three seconds, and
      // typing/rename jobs share that queue ahead of the completion.
      await waitFor(
        () =>
          server.calls.some(
            (call) =>
              call.method === 'sendMessage' &&
              typeof call.body.text === 'string' &&
              call.body.text.includes('packaged completion'),
          ),
        20_000,
      )
      const sent = server.calls.find(
        (call) =>
          call.method === 'sendMessage' &&
          typeof call.body.text === 'string' &&
          call.body.text.includes('packaged completion'),
      )
      expect(sent?.body.chat_id).toBe(-100)
      expect(sent?.body.message_thread_id).toBe(10)
      expect(sent?.body.link_preview_options).toEqual({ is_disabled: true })
      expect(host.warn).toEqual([])
      const topics = server.calls.filter((call) => call.method === 'createForumTopic')
      expect(topics).toHaveLength(1)
      expect(topics[0]?.body.chat_id).toBe(-100)
    } finally {
      for (const disposer of host.disposers) disposer()
      await server.close()
    }
  })
})

/** One assistant completion event for the acceptance run. */
function assistantMessage(text: string) {
  return event('assistant/message', {
    turn: 1,
    step: 1,
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  })
}
