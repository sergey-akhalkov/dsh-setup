import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { TelegramClient, TelegramError } from '../src/host/telegram-client.js'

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
  const parsed: unknown = JSON.parse(text)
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

const servers: FakeServer[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()))
})

describe('Telegram client over a local fake server', () => {
  it('confirms identity, resumes the stored offset, and disables link previews', async () => {
    const server = await startServer((method, _body, response) => {
      if (method === 'getMe') {
        reply(response, 200, { ok: true, result: { id: 900, is_bot: true } })
        return
      }
      if (method === 'getUpdates') {
        reply(response, 200, {
          ok: true,
          result: [
            {
              update_id: 10,
              message: { message_id: 1, chat: { id: -100 }, text: 'hello' },
            },
          ],
        })
        return
      }
      reply(response, 200, {
        ok: true,
        result: { message_id: 5, chat: { id: -100 } },
      })
    })
    servers.push(server)
    const client = new TelegramClient({ token: 'test-token', baseUrl: server.url })
    await expect(client.getMe()).resolves.toEqual({ id: 900, is_bot: true })
    const updates = await client.getUpdates(10, 30)
    expect(updates[0]?.update_id).toBe(10)
    const poll = server.calls.find((call) => call.method === 'getUpdates')
    expect(poll?.body.offset).toBe(10)
    expect(poll?.body.timeout).toBe(30)
    expect(poll?.body.allowed_updates).toEqual([
      'message',
      'callback_query',
      'chat_member',
      'my_chat_member',
    ])

    await client.sendMessage(-100, 'a URL https://example.com', { threadId: 7 })
    const send = server.calls.find((call) => call.method === 'sendMessage')
    expect(send?.body.message_thread_id).toBe(7)
    expect(send?.body.link_preview_options).toEqual({ is_disabled: true })

    await client.editMessageText(-100, 5, 'edited URL https://example.com', { replyMarkup: null })
    const edit = server.calls.find((call) => call.method === 'editMessageText')
    expect(edit?.body.link_preview_options).toEqual({ is_disabled: true })
    expect(edit?.body.reply_markup).toEqual({ inline_keyboard: [] })
  })

  it('classifies the documented failures without carrying the token', async () => {
    const server = await startServer((method, body, response) => {
      if (method === 'createForumTopic') {
        reply(response, 500, { ok: false, error_code: 500, description: 'Internal Server Error' })
        return
      }
      switch (body.chat_id) {
        case -401:
          reply(response, 401, { ok: false, error_code: 401, description: 'Unauthorized' })
          return
        case -403:
          reply(response, 403, { ok: false, error_code: 403, description: 'Forbidden' })
          return
        case -409:
          reply(response, 409, { ok: false, error_code: 409, description: 'Conflict' })
          return
        case -429:
          reply(response, 429, {
            ok: false,
            error_code: 429,
            description: 'Too Many Requests: retry after 7',
            parameters: { retry_after: 7 },
          })
          return
        case -400:
          reply(response, 400, {
            ok: false,
            error_code: 400,
            description: 'Bad Request: message thread not found',
          })
          return
        case -402:
          reply(response, 400, {
            ok: false,
            error_code: 400,
            description: 'Bad Request: chat not found',
          })
          return
        default:
          reply(response, 200, { ok: true, result: true })
      }
    })
    servers.push(server)
    const client = new TelegramClient({ token: 'secret-token', baseUrl: server.url })
    const errorFor = async (chatId: number): Promise<TelegramError> => {
      try {
        await client.sendChatAction(chatId)
        throw new Error('expected a failure')
      } catch (error) {
        if (error instanceof TelegramError) return error
        throw error
      }
    }
    expect((await errorFor(-401)).code).toBe('unauthorized')
    expect((await errorFor(-403)).code).toBe('forbidden')
    expect((await errorFor(-409)).code).toBe('conflict')
    const limited = await errorFor(-429)
    expect(limited.code).toBe('rate-limited')
    expect(limited.retryAfterMs).toBe(7000)
    expect((await errorFor(-400)).code).toBe('thread-not-found')
    const other = await errorFor(-402)
    expect(other.code).toBe('bad-request')
    await expect(client.createForumTopic(-100, 'x')).rejects.toMatchObject({
      code: 'unknown-creation',
    })
    for (const error of [limited, other]) {
      expect(error.message).not.toContain('secret-token')
    }
  })

  it('reports a network loss while creating a topic as an unknown outcome', async () => {
    const server = await startServer((_method, _body, response) =>
      reply(response, 200, { ok: true }),
    )
    servers.push(server)
    await server.close()
    const client = new TelegramClient({ token: 'token', baseUrl: server.url })
    await expect(client.createForumTopic(-100, 'x')).rejects.toMatchObject({
      code: 'unknown-creation',
    })
    await expect(client.getMe()).rejects.toMatchObject({ code: 'network' })
  })

  it('rejects malformed getMe, update, and membership results at the boundary', async () => {
    const server = await startServer((method, _body, response) => {
      if (method === 'getMe') {
        reply(response, 200, { ok: true, result: { id: '900', is_bot: true } })
        return
      }
      if (method === 'getUpdates') {
        reply(response, 200, { ok: true, result: {} })
        return
      }
      if (method === 'getChatMember') {
        reply(response, 200, { ok: true, result: null })
        return
      }
      reply(response, 200, { ok: true, result: true })
    })
    servers.push(server)
    const client = new TelegramClient({ token: 'token', baseUrl: server.url })
    await expect(client.getMe()).rejects.toMatchObject({ code: 'bad-request' })
    await expect(client.getUpdates(undefined, 1)).rejects.toMatchObject({ code: 'bad-request' })
    await expect(client.getChatMember(-100, 42)).rejects.toMatchObject({ code: 'bad-request' })
  })

  it('redacts the bot token from an upstream description', async () => {
    const server = await startServer((_method, _body, response) =>
      reply(response, 400, {
        ok: false,
        error_code: 400,
        description: 'Bad Request: /botsecret-token/getChatMember was rejected',
      }),
    )
    servers.push(server)
    const client = new TelegramClient({ token: 'secret-token', baseUrl: server.url })
    await expect(client.getChatMember(-100, 42)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof TelegramError &&
        error.message.includes('<redacted>') &&
        !error.message.includes('secret-token'),
    )
  })

  it('treats a null sendMessage receipt as an unknown outcome', async () => {
    const server = await startServer((_method, _body, response) =>
      reply(response, 200, { ok: true, result: null }),
    )
    servers.push(server)
    const client = new TelegramClient({ token: 'token', baseUrl: server.url })
    await expect(client.sendMessage(-100, 'text')).rejects.toMatchObject({
      code: 'network',
      message: 'sendMessage: no valid receipt',
    })
  })

  it('drops a malformed membership update but keeps its id for the cursor', async () => {
    const server = await startServer((_method, _body, response) =>
      reply(response, 200, {
        ok: true,
        result: [
          {
            update_id: 7,
            chat_member: {
              chat: { id: -100 },
              from: { id: 42 },
              date: 0,
              old_chat_member: { status: 'member', user: { id: 42 } },
              new_chat_member: { status: 'left' },
            },
          },
          {
            update_id: 8,
            my_chat_member: {
              chat: { id: -100 },
              from: { id: 42 },
              date: 0,
              old_chat_member: { status: 'administrator', user: { id: 900 } },
              new_chat_member: { status: 'administrator', user: { id: 900 } },
            },
          },
        ],
      }),
    )
    servers.push(server)
    const client = new TelegramClient({ token: 'token', baseUrl: server.url })
    const updates = await client.getUpdates(undefined, 1)
    expect(updates[0]).toEqual({ update_id: 7, malformed_membership: true })
    expect(updates[1]?.my_chat_member?.new_chat_member.user.id).toBe(900)
  })

  it('deletes messages through the local fake server', async () => {
    const server = await startServer((_method, _body, response) =>
      reply(response, 200, { ok: true, result: true }),
    )
    servers.push(server)
    const client = new TelegramClient({ token: 'token', baseUrl: server.url })
    await expect(client.deleteMessage(-100, 77)).resolves.toBe(true)
    expect(server.calls.at(-1)).toMatchObject({
      method: 'deleteMessage',
      body: { chat_id: -100, message_id: 77 },
    })
  })
})
