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
import { SessionObserver } from '../src/host/session-observer.js'
import { StateStore } from '../src/host/state.js'
import { TelegramClient } from '../src/host/telegram-client.js'
import { TopicManager } from '../src/host/topics.js'
import {
  FakeController,
  FakeGateway,
  FakeSessions,
  memberUpdate,
  quietLogger,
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
): Promise<FakeServer> {
  const calls: Recorded[] = []
  const server: Server = createServer((request, response) => {
    void readBody(request).then((body) => {
      const method = request.url?.split('/').at(-1) ?? ''
      calls.push({ method, body })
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
    const client = new TelegramClient({ token: 'token', baseUrl: server.url })
    const sleeps: number[] = []
    const limited: number[] = []
    let conflicts = 0
    const loop = new PollLoop({
      getUpdates: (offset, timeoutSec, signal) => client.getUpdates(offset, timeoutSec, signal),
      currentOffset: () => 42,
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

  it('suspends the production outbox on a demotion delivered by the page handler', async () => {
    const server = await startServer((_method, _body, response) => ok(response))
    servers.push(server)
    const client = new TelegramClient({ token: 'token', baseUrl: server.url })
    const state = new StateStore(statePath())
    state.bind(-100)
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
      config: { ownerId: 42, chatId: -100, pollTimeoutSec: 1, maxTextChars: 4096 },
      state,
      client,
      outbox,
      topics,
      observer: new SessionObserver({
        topics,
        outbox,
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
    await bridge.handleUpdates([
      memberUpdate(1, { kind: 'my_chat_member', userId: 900, status: 'member' }),
    ])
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
    state.bind(-100)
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

  it('spreads a >20 send burst across topics, trims, and disables previews on sends and edits', async () => {
    const server = await startServer((method, _body, response) => {
      if (method === 'sendMessage') {
        ok(response, { message_id: 1, chat: { id: -100 } })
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
    const outbox = new Outbox({ client, chatId: -100, minIntervalMs: 0 })
    for (let index = 0; index < 21; index += 1) {
      void outbox.send(index % 2, `completion ${String(index)}`)
    }
    await outbox.idle()
    expect(server.calls.filter((call) => call.method === 'sendMessage')).toHaveLength(21)

    await outbox.send(1, 'z'.repeat(5000), { maxChars: 100 })
    const trimmed = [...server.calls].reverse().find((call) => call.method === 'sendMessage')
    if (trimmed === undefined) throw new Error('the trimmed send is missing')
    expect([...(trimmed.body.text as string)].length).toBe(100)
    expect(trimmed.body.link_preview_options).toEqual({ is_disabled: true })

    await outbox.editMessage(55, 'a URL https://example.com', {
      maxChars: 100,
    })
    const edited = [...server.calls].reverse().find((call) => call.method === 'editMessageText')
    expect(edited?.body.link_preview_options).toEqual({ is_disabled: true })
  })
})
