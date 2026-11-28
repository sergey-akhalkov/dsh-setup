import { describe, expect, it } from 'vitest'
import {
  callbackUpdate,
  createHarness,
  FakeSession,
  type Harness,
  memberUpdate,
  messageUpdate,
  turnEnd,
  turnStart,
} from './support/fakes.js'

async function readyTopic(
  harness: Harness,
  sessionId = 'session-a',
  title = 'Session A',
): Promise<number> {
  harness.sessions.add(new FakeSession(sessionId))
  harness.titles.titles.set(sessionId, title)
  harness.controller.items.push({ sessionId })
  await harness.topics.ensure(sessionId, title)
  return harness.state.state.topics[sessionId]?.threadId ?? 0
}

function promptFailure(code: string): { code: string; message: string } {
  return { code, message: `admission rejected: ${code}` }
}

describe('binding and audience', () => {
  it('binds on the first /start, refuses another chat, and keeps an existing binding', async () => {
    const harness = createHarness({ bind: false })
    await harness.bridge.start()
    expect(harness.bridge.stateMode).toBe('binding-only')
    await harness.bridge.handleUpdates([messageUpdate(1, { text: '/start', chatId: -200 })])
    expect(harness.state.state.boundChatId).toBeUndefined()
    await harness.bridge.handleUpdates([
      messageUpdate(2, { text: '/start', chatId: harness.chatId }),
    ])
    expect(harness.state.state.boundChatId).toBe(harness.chatId)
    expect(harness.state.isDeliveryEnabled()).toBe(true)
    await harness.bridge.handleUpdates([messageUpdate(3, { text: '/start', chatId: -200 })])
    expect(harness.state.state.boundChatId).toBe(harness.chatId)
  })

  it('suspends both groups when the configured chat id differs from the binding', async () => {
    const harness = createHarness({ chatId: -200, boundChatId: -100 })
    await harness.bridge.start()
    expect(harness.bridge.stateMode).toBe('binding-only')
    expect(harness.state.state.boundChatId).toBe(-100)
    expect(harness.state.isDeliveryEnabled()).toBe(false)
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/sessions', chatId: -100 }),
      messageUpdate(2, { text: '/sessions', chatId: -200 }),
    ])
    expect(harness.telegram.sent).toEqual([])
    expect(harness.controller.prompts).toEqual([])
  })

  it('rebinds with delivered and skipped old entries and never sends through an old thread', async () => {
    const harness = createHarness({ chatId: -200, boundChatId: -100 })
    await harness.bridge.start()
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: 10,
        title: 'Old',
        status: 'active',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
      state.receipts.push({
        updateId: 10,
        offset: 11,
        kind: 'prompt',
        status: 'settled',
        outcome: 'delivered',
        sessionId: 'delivered-session',
        createdAt: 0,
      })
      state.inbox.push({
        updateId: 11,
        offset: 12,
        kind: 'prompt',
        status: 'staged',
        sessionId: 'skipped-session',
        createdAt: 0,
      })
    })
    await harness.bridge.handleUpdates([messageUpdate(12, { text: '/start', chatId: -200 })])
    expect(harness.state.state.boundChatId).toBe(-200)
    expect(harness.state.state.topics).toEqual({})
    const report = harness.telegram.sent.find((message) =>
      message.text.includes('Delivered: 1, skipped: 1'),
    )
    expect(report?.chatId).toBe(-200)
    expect(harness.telegram.sent.every((message) => message.chatId === -200)).toBe(true)
  })

  it('reaches /start behind a full page of old-group updates', async () => {
    const harness = createHarness({ chatId: -200, boundChatId: -100 })
    await harness.bridge.start()
    harness.state.save((state) => {
      state.offset = 100
    })
    await harness.bridge.handleUpdates([
      messageUpdate(100, { text: 'old one', chatId: -100 }),
      messageUpdate(101, { text: 'old two', chatId: -100 }),
      messageUpdate(102, { text: '/start', chatId: -200 }),
    ])
    expect(harness.state.state.boundChatId).toBe(-200)
    expect(harness.state.state.offset).toBe(103)
  })

  it('stays suspended after a join missed while the host was offline', async () => {
    const harness = createHarness()
    harness.telegram.memberCount = 3
    await harness.bridge.start()
    expect(harness.state.state.deliverySuspended).toBe(true)
    expect(harness.telegram.sent.some((message) => message.text.includes('extra member'))).toBe(
      true,
    )
  })

  it('stays suspended for a two-member group whose human is not the owner', async () => {
    const harness = createHarness()
    harness.telegram.members.delete(harness.ownerId)
    harness.telegram.members.set(777, 'member')
    await harness.bridge.start()
    expect(harness.state.state.deliverySuspended).toBe(true)
    expect(harness.telegram.sent.some((message) => message.text.includes('not a member'))).toBe(
      true,
    )
  })

  it('suspends on a demotion, resumes after fresh checks, then suspends and resumes on a join', async () => {
    const harness = createHarness()
    harness.telegram.members.set(harness.botId, 'member')
    await harness.bridge.start()
    expect(harness.state.state.deliverySuspended).toBe(true)
    harness.telegram.members.set(harness.botId, 'administrator')
    await harness.bridge.handleUpdates([
      memberUpdate(1, {
        kind: 'my_chat_member',
        userId: harness.botId,
        status: 'administrator',
      }),
    ])
    expect(harness.state.isDeliveryEnabled()).toBe(true)
    await harness.bridge.handleUpdates([memberUpdate(2, { userId: 555, status: 'member' })])
    expect(harness.state.state.deliverySuspended).toBe(true)
    harness.telegram.memberCount = 2
    await harness.bridge.handleUpdates([memberUpdate(3, { userId: 555, status: 'left' })])
    expect(harness.state.isDeliveryEnabled()).toBe(true)
  })

  it('keeps the outbox gated when a missed join expires the audience verification', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    harness.state.setAudience(false, 'audience verification expired after a poll gap')
    harness.telegram.memberCount = 3
    await expect(harness.bridge.verifyAudience()).resolves.toBe(false)
    expect(harness.state.isDeliveryEnabled()).toBe(false)
  })
})

describe('inbound routing and journaled admission', () => {
  it('routes topic text to its session and never routes foreign senders, foreign chats, or General text', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    const archived = harness.sessions.add(new FakeSession('session-b'))
    harness.titles.titles.set('session-b', 'Archived')
    await harness.topics.ensure('session-b', 'Archived')
    const archivedThread = harness.state.state.topics['session-b']?.threadId ?? 0
    harness.observer.archive('session-b')
    void archived
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: 'hello session', threadId, chatId: harness.chatId }),
      messageUpdate(2, { text: 'foreign', threadId, fromId: 666, chatId: harness.chatId }),
      messageUpdate(3, { text: 'wrong chat', threadId, chatId: -200 }),
      messageUpdate(4, { text: 'unknown thread', threadId: 99, chatId: harness.chatId }),
      messageUpdate(5, { text: 'general text', chatId: harness.chatId }),
      messageUpdate(6, { text: 'archived text', threadId: archivedThread, chatId: harness.chatId }),
    ])
    expect(harness.controller.prompts).toEqual([
      { requestId: 'telegram-1', sessionId: 'session-a', text: 'hello session' },
    ])
    expect(harness.bridge.counters.foreignSenders).toBe(1)
    expect(harness.telegram.sent.some((message) => message.text.includes('Sessions:'))).toBe(true)
    expect(harness.telegram.sent.some((message) => message.text.includes('not linked'))).toBe(true)
  })

  it('consumes an invalid prompt once and advances the offset', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '   ', threadId, chatId: harness.chatId }),
    ])
    expect(
      harness.telegram.sent.some((message) => message.text.includes('cannot be admitted')),
    ).toBe(true)
    expect(harness.state.state.offset).toBe(2)
    expect(harness.controller.prompts).toEqual([])
  })

  it('admits a staged prompt exactly once across a replay', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.state.stage([
      {
        updateId: 5,
        offset: 6,
        kind: 'prompt',
        status: 'staged',
        createdAt: 0,
        text: 'first admission',
        sessionId: 'session-a',
        threadId,
        requestId: 'telegram-5',
      },
    ])
    await harness.bridge.drain()
    expect(harness.controller.prompts).toHaveLength(1)
    expect(harness.state.state.offset).toBe(6)
    await harness.bridge.handleUpdates([
      messageUpdate(5, { text: 'first admission', threadId, chatId: harness.chatId }),
    ])
    expect(harness.controller.prompts).toHaveLength(1)
  })

  it('keeps a rejected admission and a false flush retryable until they succeed', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.controller.promptErrors.push(promptFailure('session/agent-busy'))
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: 'retry me', threadId, chatId: harness.chatId }),
    ])
    expect(harness.controller.prompts).toEqual([])
    expect(harness.state.state.inbox).toHaveLength(1)
    expect(harness.state.state.offset).toBe(1)
    await harness.bridge.drain()
    expect(harness.controller.prompts).toHaveLength(1)

    const falseFlush = createHarness()
    await falseFlush.bridge.start()
    const flushThread = await readyTopic(falseFlush)
    falseFlush.sessions.flushResult = false
    await falseFlush.bridge.handleUpdates([
      messageUpdate(1, { text: 'flush me', threadId: flushThread, chatId: falseFlush.chatId }),
    ])
    expect(falseFlush.state.state.inbox).toHaveLength(1)
    falseFlush.sessions.flushResult = true
    await falseFlush.bridge.drain()
    expect(falseFlush.state.state.receipts.some((entry) => entry.outcome === 'delivered')).toBe(
      true,
    )
  })

  it('reports an absent session and still runs the next command on the page', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.sessions.map.delete('session-a')
    harness.controller.items = []
    await harness.bridge.handleUpdates([
      messageUpdate(10, { text: 'gone', threadId, chatId: harness.chatId }),
      messageUpdate(11, { text: '/sessions', chatId: harness.chatId }),
    ])
    expect(harness.controller.prompts).toEqual([])
    expect(harness.state.state.offset).toBe(12)
    expect(harness.telegram.sent.some((message) => message.text.includes('no longer exists'))).toBe(
      true,
    )
    expect(harness.telegram.sent.some((message) => message.text.includes('No root sessions'))).toBe(
      true,
    )
  })

  it('retries a transient detach while the persisted session exists', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.controller.promptErrors.push(new Error('agent detached'))
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: 'eventually', threadId, chatId: harness.chatId }),
    ])
    expect(harness.state.state.inbox).toHaveLength(1)
    await harness.bridge.drain()
    expect(harness.controller.prompts).toHaveLength(1)
  })

  it('cancels the current turn and refuses to cancel a stale one', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const session = harness.sessions.add(new FakeSession('session-a'))
    const agent = { id: 'session-a', session }
    harness.controller.agents.set('session-a', agent)
    harness.titles.titles.set('session-a', 'Stop test')
    const threadId = await readyTopic(harness)
    session.push(turnStart(3))
    harness.observer.observe(session, turnStart(3))
    await harness.observer.idle()
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/stop', threadId, chatId: harness.chatId }),
    ])
    expect(harness.controller.cancelled).toEqual(['session-a'])

    const stale = createHarness()
    await stale.bridge.start()
    const staleSession = stale.sessions.add(new FakeSession('session-a'))
    stale.controller.agents.set('session-a', { id: 'session-a', session: staleSession })
    stale.titles.titles.set('session-a', 'Stale stop')
    const staleThread = await readyTopic(stale)
    staleSession.push(turnStart(3), turnEnd(3))
    stale.observer.observe(staleSession, turnStart(3))
    stale.observer.observe(staleSession, turnEnd(3))
    await stale.observer.idle()
    await stale.bridge.handleUpdates([
      messageUpdate(1, { text: '/stop', threadId: staleThread, chatId: stale.chatId }),
    ])
    expect(stale.controller.cancelled).toEqual([])
    expect(stale.telegram.sent.some((message) => message.text.includes('already ended'))).toBe(true)
  })

  it('replays a recorded stop only while that turn is current', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.controller.agents.set('session-a', { id: 'session-a', session })
    harness.titles.titles.set('session-a', 'Replay stop')
    const threadId = await readyTopic(harness)
    harness.state.save((state) => {
      state.offset = 20
      state.inbox.push({
        updateId: 20,
        offset: 21,
        kind: 'command',
        command: 'stop',
        status: 'staged',
        createdAt: 0,
        sessionId: 'session-a',
        threadId,
        args: { turn: 3 },
      })
    })
    session.push(turnStart(4))
    harness.observer.observe(session, turnStart(4))
    await harness.observer.idle()
    await harness.bridge.drain()
    expect(harness.controller.cancelled).toEqual([])
    expect(harness.telegram.sent.some((message) => message.text.includes('already ended'))).toBe(
      true,
    )
  })

  it('creates a topic for a cold session selected from the panel', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    harness.controller.items = [{ sessionId: 'cold-session' }]
    await harness.bridge.handleUpdates([callbackUpdate(1, 'sel:cold-session')])
    const record = harness.state.state.topics['cold-session']
    expect(record?.status).toBe('active')
    expect(record?.threadId).not.toBeNull()
    expect(harness.telegram.sent.some((message) => message.text.includes('now follows'))).toBe(true)
  })

  it('passes a question through when no eligible Telegram destination exists', async () => {
    const harness = createHarness()
    harness.state.setAudience(false, 'suspended')
    const session = harness.sessions.add(new FakeSession('session-a'))
    const answer = { answers: [{ id: 'q1', selected: ['Yes'] }] }
    await expect(
      harness.questions.onRequest(
        {
          agent: { id: 'session-a', session },
          questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'Yes' }] }],
        },
        () => Promise.resolve(answer),
      ),
    ).resolves.toEqual(answer)
    expect(harness.telegram.sent).toEqual([])
  })
})
