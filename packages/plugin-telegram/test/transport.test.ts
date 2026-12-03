import { mkdtempSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ApprovalBroker } from '../src/host/approvals.js'
import { Bridge } from '../src/host/bridge.js'
import { Journal } from '../src/host/journal.js'
import { Outbox } from '../src/host/outbox.js'
import { PollLoop } from '../src/host/poll.js'
import { QuestionBroker } from '../src/host/questions.js'
import { parseActionMarker } from '../src/host/router.js'
import { SessionObserver } from '../src/host/session-observer.js'
import { StateStore } from '../src/host/state.js'
import { TelegramClient } from '../src/host/telegram-client.js'
import { TopicManager } from '../src/host/topics.js'
import {
  FakeController,
  FakeGateway,
  FakeSession,
  FakeSessions,
  memberUpdate,
  quietLogger,
} from './support/fakes.js'

interface Recorded {
  readonly method: string
  readonly body: Record<string, unknown>
  readonly at: number
}

interface FakeServer {
  readonly url: string
  readonly calls: Recorded[]
  close(): Promise<void>
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  const text = Buffer.concat(chunks).toString('utf8')
  const parsed: unknown = JSON.parse(text === '' ? '{}' : text)
  return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
}

async function startServer(
  handler: (method: string, body: Record<string, unknown>, response: ServerResponse) => void,
  now: () => number = () => 0,
): Promise<FakeServer> {
  const calls: Recorded[] = []
  const server: Server = createServer((request, response) => {
    void readBody(request).then((body) => {
      const method = request.url?.split('/').at(-1) ?? ''
      calls.push({ method, body, at: now() })
      handler(method, body, response)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    calls,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
    },
  }
}

function ok(response: ServerResponse, result: unknown = true): void {
  reply(response, 200, { ok: true, result })
}

const servers: FakeServer[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
})

function statePath(): string {
  return join(mkdtempSync(join(tmpdir(), 'dsh-telegram-transport-')), 'state.json')
}

describe('production poller and outbox against a local Telegram server', () => {
  it('resumes the stored offset and recovers from 409 and 429', async () => {
    let polls = 0
    const server = await startServer((method, _body, response) => {
      if (method !== 'getUpdates') return ok(response)
      polls += 1
      if (polls === 1) {
        reply(response, 409, { ok: false, error_code: 409, description: 'Conflict' })
        return
      }
      if (polls === 2) {
        reply(response, 429, {
          ok: false,
          error_code: 429,
          description: 'Too Many Requests: retry after 1',
          parameters: { retry_after: 1 },
        })
        return
      }
      ok(response, [])
    })
    servers.push(server)
    // Reopen the durable state before polling; the offset must come from the file.
    const persistedPath = statePath()
    new StateStore(persistedPath).save((state) => {
      state.offset = 42
      state.uncommittedOffset = 42
    })
    const reopened = new StateStore(persistedPath)
    const client = new TelegramClient({ token: 'token', baseUrl: server.url })
    const sleeps: number[] = []
    const limited: number[] = []
    let conflicts = 0
    const loop = new PollLoop({
      getUpdates: (offset, timeoutSec, signal) => client.getUpdates(offset, timeoutSec, signal),
      currentOffset: () => reopened.state.offset,
      handlePage: () => Promise.resolve(),
      drain: () => Promise.resolve(),
      pollTimeoutSec: 1,
      onUnauthorized: () => undefined,
      onConflict: () => {
        conflicts += 1
      },
      onRateLimited: (wait) => limited.push(wait),
      sleep: (ms) => {
        sleeps.push(ms)
        return Promise.resolve()
      },
      random: () => 0.5,
    })
    await loop.runOnce()
    await loop.runOnce()
    await loop.runOnce()
    const offsets = server.calls
      .filter((call) => call.method === 'getUpdates')
      .map((call) => call.body.offset)
    expect(offsets).toEqual([42, 42, 42])
    expect(conflicts).toBe(1)
    expect(limited).toEqual([1000])
    expect(sleeps).toHaveLength(2)
  })

  it('suspends the production outbox on a demotion delivered by getUpdates', async () => {
    const server = await startServer((method, _body, response) => {
      if (method === 'getUpdates') {
        reply(response, 200, {
          ok: true,
          result: [memberUpdate(1, { kind: 'my_chat_member', userId: 900, status: 'member' })],
        })
        return
      }
      ok(response)
    })
    servers.push(server)
    const client = new TelegramClient({ token: 'token', baseUrl: server.url })
    const state = new StateStore(statePath())
    state.bind(-100, 'instance-a')
    state.setAudience(true)
    const outbox = new Outbox({
      client,
      chatId: -100,
      minIntervalMs: 0,
      isEnabled: () => state.isDeliveryEnabled(),
    })
    const topics = new TopicManager({
      state,
      client,
      outbox,
      chatId: () => state.state.boundChatId,
      titleFor: () => undefined,
      canAct: () => state.isDeliveryEnabled(),
    })
    const sessions = new FakeSessions()
    const controller = new FakeController()
    const bridge = new Bridge({
      config: {
        ownerId: 42,
        chatId: -100,
        instanceId: 'instance-a',
        pollTimeoutSec: 1,
        maxTextChars: 4096,
      },
      state,
      client,
      outbox,
      topics,
      observer: new SessionObserver({
        topics,
        outbox,
        state,
        maxTextChars: 4096,
        titleFor: () => undefined,
      }),
      questions: new QuestionBroker({
        state,
        client,
        outbox,
        chatId: () => state.state.boundChatId,
        isEligible: () => state.isDeliveryEnabled(),
        hasLiveClient: () => false,
        ensureTopic: async () => undefined,
        answerLate: async () => 'closed',
        questionTtlMs: 1000,
        maxTextChars: 4096,
      }),
      approvals: new ApprovalBroker({
        state,
        client,
        outbox,
        chatId: () => state.state.boundChatId,
        isEligible: () => state.isDeliveryEnabled(),
        hasLiveClient: () => false,
        ensureTopic: async () => undefined,
        approvalWaitMs: 1000,
        maxTextChars: 4096,
      }),
      journal: new Journal({
        controller,
        sessions,
        sessionExists: async () => true,
      }),
      controller,
      sessions,
      agents: undefined,
      sessionTitle: undefined,
      typertGateway: new FakeGateway(),
      workspaceRegistry: undefined,
      logger: quietLogger,
      startPolling: false,
    })
    const loop = new PollLoop({
      getUpdates: (offset, timeoutSec, signal) => client.getUpdates(offset, timeoutSec, signal),
      currentOffset: () => state.state.offset,
      handlePage: (updates) => bridge.handleUpdates(updates),
      drain: () => Promise.resolve(),
      pollTimeoutSec: 1,
      onUnauthorized: () => undefined,
    })
    await loop.runOnce()
    expect(state.state.deliverySuspended).toBe(true)
    await expect(outbox.send(undefined, 'session text')).rejects.toMatchObject({
      code: 'suspended',
    })
    expect(server.calls.some((call) => call.body.text === 'session text')).toBe(false)
  })

  it('retries one lost topic creation and replaces a missing thread once', async () => {
    const created: number[] = []
    const threadSends: number[] = []
    const server = await startServer((method, body, response) => {
      if (method === 'createForumTopic') {
        created.push(1)
        if (created.length === 1) {
          reply(response, 500, { ok: false, error_code: 500, description: 'Internal' })
          return
        }
        ok(response, { message_thread_id: 9 + created.length, name: body.name })
        return
      }
      if (method === 'sendMessage') {
        threadSends.push(Number(body.message_thread_id))
        if (threadSends.length === 1) {
          reply(response, 400, {
            ok: false,
            error_code: 400,
            description: 'Bad Request: message thread not found',
          })
          return
        }
        ok(response, { message_id: threadSends.length, chat: { id: -100 } })
        return
      }
      ok(response)
    })
    servers.push(server)
    const client = new TelegramClient({ token: 'token', baseUrl: server.url })
    const state = new StateStore(statePath())
    state.bind(-100, 'instance-a')
    state.setAudience(true)
    let topicsRef: TopicManager | undefined
    const outbox = new Outbox({
      client,
      chatId: -100,
      minIntervalMs: 0,
      isEnabled: () => state.isDeliveryEnabled(),
      onThreadMissing: async (threadId) => {
        const record = topicsRef?.records().find((item) => item.threadId === threadId)
        if (record === undefined || topicsRef === undefined) return undefined
        return (await topicsRef.replaceMissingThread(record.sessionId))?.threadId ?? undefined
      },
    })
    const topics = new TopicManager({
      state,
      client,
      outbox,
      chatId: () => state.state.boundChatId,
      titleFor: () => 'Transport topic',
      canAct: () => state.isDeliveryEnabled(),
    })
    topicsRef = topics

    expect((await topics.ensure('session-a')) ?? state.state.topics['session-a']?.status).toBe(
      'creating',
    )
    expect(created).toHaveLength(1)
    await topics.runRecordedRetries()
    expect(created).toHaveLength(2)
    const active = state.state.topics['session-a']
    expect(active?.status).toBe('active')
    const firstThread = active?.threadId ?? 0
    expect(firstThread).toBeGreaterThan(0)

    await outbox.send(firstThread, 'after replacement')
    const repaired = state.state.topics['session-a']
    expect(repaired?.replacements).toBe(1)
    expect(repaired?.threadId).not.toBe(firstThread)
    expect(threadSends).toHaveLength(2)
    expect(threadSends[1]).toBe(repaired?.threadId)
  })

  it('paces a >20 send burst at production spacing, trims, and disables previews', async () => {
    let now = 0
    const server = await startServer(
      (method, _body, response) => {
        if (method === 'sendMessage') {
          ok(response, { message_id: 1, chat: { id: -100 } })
          return
        }
        ok(response)
      },
      () => now,
    )
    servers.push(server)
    const client = new TelegramClient({ token: 'token', baseUrl: server.url })
    // The shipped pacing defaults apply; only the clock is virtual.
    const outbox = new Outbox({
      client,
      chatId: -100,
      now: () => now,
      sleep: (ms) => {
        now += ms
        return Promise.resolve()
      },
    })
    for (let index = 0; index < 21; index += 1) {
      void outbox.send(index % 2, `completion ${String(index)}`)
    }
    await outbox.idle()
    const sends = server.calls.filter((call) => call.method === 'sendMessage')
    expect(sends).toHaveLength(21)
    for (let index = 1; index < sends.length; index += 1) {
      expect((sends[index]?.at ?? 0) - (sends[index - 1]?.at ?? 0)).toBeGreaterThanOrEqual(3000)
    }

    await outbox.send(1, 'z'.repeat(5000), { maxChars: 100 })
    const trimmed = [...server.calls].reverse().find((call) => call.method === 'sendMessage')
    if (trimmed === undefined) throw new Error('the trimmed send is missing')
    expect([...(trimmed.body.text as string)].length).toBe(100)
    expect(trimmed.body.link_preview_options).toEqual({ is_disabled: true })
  })

  it('settles a URL-bearing actionable request through the production edit path', async () => {
    const server = await startServer((method, _body, response) => {
      if (method === 'sendMessage') {
        ok(response, { message_id: 55, chat: { id: -100 } })
        return
      }
      if (method === 'editMessageText') {
        ok(response, true)
        return
      }
      ok(response)
    })
    servers.push(server)
    const client = new TelegramClient({ token: 'token', baseUrl: server.url })
    const state = new StateStore(statePath())
    state.bind(-100, 'instance-a')
    state.setAudience(true)
    const outbox = new Outbox({
      client,
      chatId: -100,
      minIntervalMs: 0,
      isEnabled: () => state.isDeliveryEnabled(),
    })
    const questions = new QuestionBroker({
      state,
      client,
      outbox,
      chatId: () => state.state.boundChatId,
      isEligible: () => state.isDeliveryEnabled(),
      hasLiveClient: () => false,
      ensureTopic: async () => ({ threadId: 1 }),
      answerLate: async () => 'closed',
      questionTtlMs: 60_000,
      maxTextChars: 4096,
    })
    const pending = questions.onRequest(
      {
        agent: { id: 'session-a', session: new FakeSession('session-a') },
        questions: [
          {
            id: 'q1',
            question: 'Open https://example.com and continue?',
            options: [{ label: 'Yes' }],
          },
        ],
      },
      () => new Promise(() => undefined),
    )
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (server.calls.some((call) => call.method === 'sendMessage')) {
          clearInterval(timer)
          resolve()
        }
      }, 5)
    })
    const sent = server.calls.find((call) => call.method === 'sendMessage')
    const marker = parseActionMarker(sent?.body.text as string)
    expect(marker).toBeDefined()
    await questions.handleCallback('cb', marker?.callRef ?? '', marker?.copyId ?? '', 0, 0)
    await pending
    // The settlement edit is queued after the answer; wait for the server copy.
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (server.calls.some((call) => call.method === 'editMessageText')) {
          clearInterval(timer)
          resolve()
        }
      }, 5)
    })
    const edited = server.calls.find((call) => call.method === 'editMessageText')
    expect(edited?.body.link_preview_options).toEqual({ is_disabled: true })
    expect(edited?.body.text).toContain('https://example.com')
    expect(edited?.body.text).toContain('Answered')
  })
})
