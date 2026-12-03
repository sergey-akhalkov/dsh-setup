import { mkdirSync, readFileSync, rmdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createAnswerLate } from '../src/host/index.js'
import {
  isAbsentSessionError,
  isInvalidRequestError,
  isValidPromptText,
  Journal,
} from '../src/host/journal.js'
import { OUTCOME } from '../src/host/outcome.js'
import { UPDATE_RETENTION_MS } from '../src/host/poll.js'
import { parseNewIdea, renderPanel } from '../src/host/router.js'
import { type InboxEntry, StateStore, UPDATE_CURSOR_RESET_MS } from '../src/host/state.js'
import { questionStateFrom, requestInEvents } from '../src/host/surfaces.js'
import { TelegramError } from '../src/host/telegram-client.js'
import {
  assistant,
  callbackUpdate,
  createHarness,
  event,
  FakeController,
  FakeSession,
  FakeSessions,
  type Harness,
  memberUpdate,
  messageUpdate,
  networkError,
  questionReply,
  turnEnd,
  turnStart,
  userPrompt,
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

async function waitForCondition(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition not reached')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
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
        stream: 0,
        updateId: 10,
        offset: 11,
        kind: 'prompt',
        status: 'settled',
        outcome: 'delivered',
        sessionId: 'delivered-session',
        createdAt: 0,
      })
      state.inbox.push({
        stream: 0,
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

describe('instance binding migration', () => {
  function legacyState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      version: 1,
      botId: 900,
      ownerId: 42,
      boundChatId: -100,
      boundAt: 1,
      offset: 7,
      uncommittedOffset: 7,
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
      deliverySuspended: true,
      ...overrides,
    }
  }

  const queuedPrompt = {
    stream: 0,
    updateId: 1,
    offset: 2,
    kind: 'prompt',
    status: 'staged',
    createdAt: 0,
    text: 'queued',
    sessionId: 'session-a',
    requestId: 'telegram-900-0-1',
  }

  it('adopts a complete legacy binding once and keeps its routing', async () => {
    const harness = createHarness({ rawState: legacyState() })
    await harness.bridge.start()
    expect(harness.bridge.stateMode).toBe('active')
    expect(harness.state.isDeliveryEnabled()).toBe(true)
    expect(harness.state.state.boundChatId).toBe(-100)
    expect(harness.state.state.instanceId).toBe('instance-a')
    expect(harness.state.state.topics['session-a']?.threadId).toBe(10)
    expect(new StateStore(harness.path).state.instanceId).toBe('instance-a')
  })

  it('does not adopt a legacy binding with a missing bot or owner id', async () => {
    for (const overrides of [{ botId: undefined }, { ownerId: undefined }]) {
      const harness = createHarness({
        rawState: legacyState({
          ...overrides,
          inbox: [{ ...queuedPrompt, updateId: 8, offset: 9 }],
        }),
      })
      await harness.bridge.start()
      expect(harness.bridge.stateMode).toBe('binding-only')
      expect(harness.state.isDeliveryEnabled()).toBe(false)
      expect(harness.state.state.boundChatId).toBeUndefined()
      expect(harness.state.state.topics).toEqual({})
      // The old journal settled instead of staying replayable after `/start`.
      expect(harness.state.state.inbox).toEqual([])
      // The raw bound chat was not mistaken for a fresh unbound file.
      expect(harness.state.state.instanceId).toBeUndefined()
      const reopened = new StateStore(harness.path)
      expect(reopened.state.boundChatId).toBeUndefined()
      expect(reopened.state.topics).toEqual({})
      expect(reopened.state.inbox).toEqual([])
      expect(reopened.state.instanceId).toBeUndefined()
    }
  })

  it('never adopts a legacy binding whose bot or owner does not match', async () => {
    for (const overrides of [{ botId: 901 }, { ownerId: 43 }]) {
      const harness = createHarness({
        rawState: legacyState({
          ...overrides,
          inbox: [{ ...queuedPrompt, updateId: 8, offset: 9 }],
        }),
      })
      await harness.bridge.start()
      expect(harness.bridge.stateMode).toBe('binding-only')
      expect(harness.state.isDeliveryEnabled()).toBe(false)
      expect(harness.state.state.boundChatId).toBeUndefined()
      expect(harness.state.state.topics).toEqual({})
      expect(harness.state.state.inbox).toEqual([])
      expect(harness.state.state.instanceId).toBeUndefined()
      const reopened = new StateStore(harness.path)
      expect(reopened.state.boundChatId).toBeUndefined()
      expect(reopened.state.topics).toEqual({})
      expect(reopened.state.inbox).toEqual([])
      expect(reopened.state.instanceId).toBeUndefined()
    }
  })

  it('keeps a mismatched chat binding-only without rewriting it', async () => {
    const harness = createHarness({
      rawState: legacyState({ boundChatId: -200, inbox: [queuedPrompt] }),
    })
    await harness.bridge.start()
    expect(harness.bridge.stateMode).toBe('binding-only')
    expect(harness.state.isDeliveryEnabled()).toBe(false)
    expect(harness.state.state.boundChatId).toBe(-200)
    expect(harness.state.state.instanceId).toBeUndefined()
    // Neither the old routes nor its journal survive to a later `/start`.
    expect(harness.state.state.topics).toEqual({})
    expect(harness.state.state.inbox).toEqual([])
  })

  it('keeps a bound foreign instance binding-only and never overwrites it', async () => {
    const harness = createHarness({
      rawState: legacyState({ instanceId: 'instance-b', inbox: [queuedPrompt] }),
    })
    await harness.bridge.start()
    expect(harness.bridge.stateMode).toBe('binding-only')
    expect(harness.state.isDeliveryEnabled()).toBe(false)
    expect(harness.state.state.boundChatId).toBe(-100)
    expect(harness.state.state.instanceId).toBe('instance-b')
    expect(harness.state.state.topics).toEqual({})
    expect(harness.state.state.inbox).toEqual([])
  })

  it('serves a binding that already names the configured instance', async () => {
    const harness = createHarness({ rawState: legacyState({ instanceId: 'instance-a' }) })
    await harness.bridge.start()
    expect(harness.bridge.stateMode).toBe('active')
    expect(harness.state.state.topics['session-a']?.threadId).toBe(10)
  })

  it('stamps the configured instance on an unbound state and stays binding-only', async () => {
    const harness = createHarness({ rawState: { version: 1 } })
    await harness.bridge.start()
    expect(harness.bridge.stateMode).toBe('binding-only')
    expect(harness.state.state.boundChatId).toBeUndefined()
    expect(harness.state.state.instanceId).toBe('instance-a')
    expect(new StateStore(harness.path).state.instanceId).toBe('instance-a')
  })

  it('replaces a foreign instance on an unbound state', async () => {
    const harness = createHarness({
      rawState: legacyState({
        boundChatId: undefined,
        instanceId: 'instance-b',
        inbox: [queuedPrompt],
      }),
    })
    await harness.bridge.start()
    expect(harness.bridge.stateMode).toBe('binding-only')
    expect(harness.state.state.instanceId).toBe('instance-a')
    expect(harness.state.state.topics).toEqual({})
    expect(harness.state.state.inbox).toEqual([])
    expect(new StateStore(harness.path).state.instanceId).toBe('instance-a')
  })

  it('settles a retired journal from durable admission instead of skipping every prompt', async () => {
    const flushed = { ...queuedPrompt, updateId: 8, offset: 9, requestId: 'telegram-900-0-8' }
    const never = { ...queuedPrompt, updateId: 9, offset: 10, requestId: 'telegram-900-0-9' }
    const harness = createHarness({
      rawState: legacyState({
        boundChatId: -200,
        offset: 7,
        uncommittedOffset: 10,
        inbox: [flushed, never],
      }),
    })
    harness.sessions.add(new FakeSession('session-a')).push(
      event('user/message', {
        role: 'user',
        source: { kind: 'user', rpcId: flushed.requestId },
        content: [{ type: 'text', text: 'flushed' }],
      }),
    )
    await harness.bridge.start()
    expect(harness.bridge.stateMode).toBe('binding-only')
    expect(harness.state.state.boundChatId).toBe(-200)
    expect(harness.state.state.topics).toEqual({})
    expect(harness.state.state.inbox).toEqual([])
    // The flushed prompt reports delivered; the never-admitted one skipped.
    expect(harness.state.state.pendingRebindReport).toEqual({ delivered: 1, skipped: 1 })
    // The receipt classified the retired entry; it was never admitted again.
    expect(harness.controller.prompts).toEqual([])
    expect(new StateStore(harness.path).state.pendingRebindReport).toEqual({
      delivered: 1,
      skipped: 1,
    })
  })

  it('leaves an unverified legacy prompt staged until its flush proves delivery', async () => {
    const prompt = { ...queuedPrompt, updateId: 8, offset: 9, requestId: 'telegram-900-0-8' }
    const harness = createHarness({
      rawState: legacyState({
        boundChatId: -200,
        offset: 7,
        uncommittedOffset: 9,
        inbox: [prompt],
      }),
    })
    harness.sessions.add(new FakeSession('session-a')).push(
      event('user/message', {
        role: 'user',
        source: { kind: 'user', rpcId: prompt.requestId },
        content: [{ type: 'text', text: 'unproven' }],
      }),
    )
    harness.sessions.flushResult = false
    await harness.bridge.start()
    // Routing is retired, but a prompt without a readable receipt is not dropped.
    expect(harness.state.state.topics).toEqual({})
    expect(harness.state.state.inbox.map((entry) => entry.updateId)).toEqual([8])
    expect(harness.state.state.pendingRebindReport).toEqual({ delivered: 0, skipped: 0 })
    // The later successful flush proves delivery; /start reports it exactly once.
    harness.sessions.flushResult = true
    await harness.bridge.handleUpdates([
      messageUpdate(9, { text: '/start', chatId: harness.chatId }),
    ])
    expect(harness.state.state.boundChatId).toBe(harness.chatId)
    const reports = harness.telegram.sent.filter((message) => message.text.includes('Rebound'))
    expect(reports).toHaveLength(1)
    expect(reports[0]?.text).toContain('Delivered: 1, skipped: 0')
  })

  it('keeps a same-instance chat mismatch until /start settles it from receipts', async () => {
    const flushed = { ...queuedPrompt, updateId: 8, offset: 9, requestId: 'telegram-900-0-8' }
    const harness = createHarness({
      rawState: legacyState({
        instanceId: 'instance-a',
        boundChatId: -200,
        offset: 7,
        uncommittedOffset: 9,
        inbox: [flushed],
      }),
    })
    harness.sessionQuery.add(new FakeSession('session-a')).push(
      event('user/message', {
        role: 'user',
        source: { kind: 'user', rpcId: flushed.requestId },
        content: [],
      }),
    )
    await harness.bridge.start()
    // A matching instance is not adoptable across a chat change: nothing is
    // settled or overwritten until `/start` retires the old binding.
    expect(harness.bridge.stateMode).toBe('binding-only')
    expect(harness.state.state.boundChatId).toBe(-200)
    expect(harness.state.state.topics['session-a']?.threadId).toBe(10)
    expect(harness.state.state.inbox.map((entry) => entry.updateId)).toEqual([8])
    await harness.bridge.handleUpdates([
      messageUpdate(9, { text: '/start', chatId: harness.chatId }),
    ])
    expect(harness.state.state.boundChatId).toBe(harness.chatId)
    expect(harness.state.state.instanceId).toBe('instance-a')
    expect(harness.state.state.topics).toEqual({})
    expect(harness.state.state.inbox).toEqual([])
    // The flushed old-group prompt is reported delivered once, with no duplicate.
    const reports = harness.telegram.sent.filter((message) => message.text.includes('Rebound'))
    expect(reports).toHaveLength(1)
    expect(reports[0]?.text).toContain('Delivered: 1, skipped: 0')
  })

  it('carries the retirement counts into one /start report instead of 0/0', async () => {
    const retired = { ...queuedPrompt, updateId: 8, offset: 9, requestId: 'telegram-900-0-8' }
    const harness = createHarness({
      rawState: legacyState({
        boundChatId: -200,
        offset: 7,
        uncommittedOffset: 9,
        inbox: [retired],
      }),
    })
    await harness.bridge.start()
    expect(harness.state.state.pendingRebindReport).toEqual({ delivered: 0, skipped: 1 })
    await harness.bridge.handleUpdates([
      messageUpdate(9, { text: '/start', chatId: harness.chatId }),
    ])
    expect(harness.state.state.boundChatId).toBe(harness.chatId)
    const reports = harness.telegram.sent.filter((message) => message.text.includes('Rebound'))
    expect(reports).toHaveLength(1)
    expect(reports[0]?.text).toContain('Delivered: 0, skipped: 1')
  })

  it('reports a retired unbound journal once after the first /start', async () => {
    const retired = { ...queuedPrompt, updateId: 8, offset: 9, requestId: 'telegram-900-0-8' }
    const harness = createHarness({
      rawState: legacyState({
        ownerId: undefined,
        offset: 7,
        uncommittedOffset: 9,
        inbox: [retired],
      }),
    })
    await harness.bridge.start()
    expect(harness.bridge.stateMode).toBe('binding-only')
    expect(harness.state.state.pendingRebindReport).toEqual({ delivered: 0, skipped: 1 })
    await harness.bridge.handleUpdates([
      messageUpdate(9, { text: '/start', chatId: harness.chatId }),
    ])
    expect(harness.state.state.boundChatId).toBe(harness.chatId)
    const reports = harness.telegram.sent.filter((message) => message.text.includes('Rebound'))
    expect(reports).toHaveLength(1)
    expect(reports[0]?.text).toContain('Delivered: 0, skipped: 1')
  })

  it('refuses a pre-instance staged /start on a never-bound state', async () => {
    const harness = createHarness({
      rawState: {
        version: 1,
        botId: 900,
        ownerId: 42,
        inbox: [
          {
            stream: 0,
            updateId: 1,
            offset: 2,
            kind: 'command',
            command: 'start',
            addresseeValidated: true,
            status: 'staged',
            createdAt: 0,
            sourceChatId: -100,
            args: { chatId: -100 },
          },
        ],
      },
    })
    await harness.bridge.start()
    expect(harness.bridge.stateMode).toBe('binding-only')
    await harness.bridge.drain()
    // The never-bound legacy file adopted no binding, so its journaled /start is
    // not an authorization for this instance and must not bind the group.
    expect(harness.state.state.boundChatId).toBeUndefined()
    expect(harness.state.state.instanceId).toBe('instance-a')
    expect(harness.state.state.inbox).toEqual([])
    expect(harness.state.state.receipts[0]?.outcome).toBe('skipped')
    expect(harness.bridge.stateMode).toBe('binding-only')
    expect(harness.telegram.sent).toEqual([])
    // Only a fresh owner /start that names the configured instance binds.
    await harness.bridge.handleUpdates([
      messageUpdate(2, { text: '/start', chatId: harness.chatId }),
    ])
    expect(harness.state.state.boundChatId).toBe(harness.chatId)
    expect(harness.bridge.stateMode).toBe('active')
  })

  it('accepts a pre-instance staged /start after an adopted binding', async () => {
    const harness = createHarness({
      rawState: legacyState({
        inbox: [
          {
            stream: 0,
            updateId: 8,
            offset: 9,
            kind: 'command',
            command: 'start',
            addresseeValidated: true,
            status: 'staged',
            createdAt: 0,
            sourceChatId: -100,
            args: { chatId: -100 },
          },
        ],
      }),
    })
    await harness.bridge.start()
    // The complete legacy binding was adopted; its journaled /start is a resume.
    expect(harness.bridge.stateMode).toBe('active')
    expect(harness.state.state.boundChatId).toBe(-100)
    expect(harness.state.state.boundAt).toBe(1)
    expect(harness.state.state.instanceId).toBe('instance-a')
    expect(harness.state.state.inbox).toEqual([])
    expect(harness.state.state.pendingRebindReport).toBeUndefined()
    await harness.bridge.drain()
    expect(harness.bridge.stateMode).toBe('active')
    expect(harness.state.state.boundChatId).toBe(-100)
    expect(harness.state.isDeliveryEnabled()).toBe(true)
    expect(harness.telegram.sent.some((message) => message.text.includes('Rebound'))).toBe(false)
  })

  it('retires a foreign instance routing record before a colliding thread id', async () => {
    const harness = createHarness({
      rawState: legacyState({
        instanceId: 'instance-b',
        inbox: [
          {
            stream: 0,
            updateId: 8,
            offset: 9,
            kind: 'command',
            command: 'stop',
            addresseeValidated: true,
            status: 'staged',
            createdAt: 0,
            sessionId: 'session-a',
            threadId: 10,
            sourceChatId: -100,
            args: { turn: 1 },
          },
        ],
        questions: {
          abcdef12: {
            callRef: 'abcdef12',
            callId: 'call-1',
            sessionId: 'session-a',
            threadId: 10,
            copyId: 'abcdef',
            messageId: 5,
            questions: [
              { id: 'q1', question: 'Pick', options: [{ label: 'A' }], multiSelect: false },
            ],
            selections: [[]],
            state: 'open',
            createdAt: 0,
            updatedAt: 0,
          },
        },
        pendingNotices: [{ id: 'stale', chatId: -100, text: 'stale', createdAt: 0 }],
        archiveRenames: { 'session-a': { threadId: 10, title: 'Old', updatedAt: 1 } },
      }),
    })
    await harness.bridge.start()
    // The foreign instance's routes, questions, notices, and commands are retired.
    expect(harness.bridge.stateMode).toBe('binding-only')
    expect(harness.state.state.topics).toEqual({})
    expect(harness.state.state.questions).toEqual({})
    expect(harness.state.state.pendingNotices).toEqual([])
    expect(harness.state.state.archiveRenames).toEqual({})
    await harness.bridge.drain()
    expect(harness.controller.cancelled).toEqual([])
    await harness.bridge.handleUpdates([
      messageUpdate(9, { text: '/start', chatId: harness.chatId }),
    ])
    expect(harness.bridge.stateMode).toBe('active')
    expect(harness.state.state.instanceId).toBe('instance-a')
    // The fake reuses numeric thread id 10 for the new topic; only session-b owns it.
    const threadId = await readyTopic(harness, 'session-b', 'New session')
    expect(threadId).toBe(10)
    expect(Object.keys(harness.state.state.topics)).toEqual(['session-b'])
    const session = harness.sessions.get('session-b') as FakeSession
    const message = assistant(1, 'new content')
    session.push(message)
    harness.observer.observe(session, message)
    await harness.observer.idle()
    await harness.outbox.idle()
    const completion = harness.telegram.lastTo(10)
    expect(completion?.chatId).toBe(-100)
    expect(completion?.text).toContain('new content')
    expect(completion?.text).not.toContain('Old')
  })

  it('rebinds a retired legacy binding only from /start in the configured group', async () => {
    const harness = createHarness({ rawState: legacyState({ boundChatId: -200 }) })
    await harness.bridge.start()
    expect(harness.bridge.stateMode).toBe('binding-only')
    await harness.bridge.handleUpdates([messageUpdate(8, { text: '/start', chatId: -200 })])
    expect(harness.state.state.boundChatId).toBe(-200)
    expect(harness.bridge.counters.foreignChats).toBe(1)
    await harness.bridge.handleUpdates([
      messageUpdate(9, { text: '/start', chatId: harness.chatId }),
    ])
    expect(harness.state.state.boundChatId).toBe(harness.chatId)
    expect(harness.state.state.instanceId).toBe('instance-a')
    expect(harness.bridge.stateMode).toBe('active')
  })

  it('keeps a retired foreign instance binding until /start names the configured instance', async () => {
    const harness = createHarness({
      rawState: legacyState({ instanceId: 'instance-b' }),
    })
    await harness.bridge.start()
    expect(harness.bridge.stateMode).toBe('binding-only')
    expect(harness.state.state.instanceId).toBe('instance-b')
    const session = harness.sessions.add(new FakeSession('session-a').push(turnStart(1)))
    harness.controller.agents.set('session-a', { id: 'session-a', session })
    harness.state.stage([
      {
        stream: 0,
        updateId: 8,
        offset: 9,
        kind: 'command',
        command: 'stop',
        addresseeValidated: true,
        status: 'staged',
        createdAt: 0,
        sessionId: 'session-a',
        threadId: 10,
        sourceChatId: -100,
        args: { turn: 1 },
      },
      {
        stream: 0,
        updateId: 9,
        offset: 10,
        kind: 'command',
        command: 'start',
        addresseeValidated: true,
        status: 'staged',
        createdAt: 0,
        sourceChatId: -100,
        args: { chatId: -100, instanceId: 'instance-b' },
      },
    ])
    await harness.bridge.drain()
    // A staged action or `/start` for another instance never reaches a session.
    expect(harness.controller.cancelled).toEqual([])
    expect(harness.state.state.boundChatId).toBe(-100)
    expect(harness.state.state.instanceId).toBe('instance-b')
    expect(harness.state.state.inbox).toEqual([])
    expect(harness.state.isDeliveryEnabled()).toBe(false)
    await harness.bridge.handleUpdates([
      messageUpdate(10, { text: '/start', chatId: harness.chatId }),
    ])
    expect(harness.state.state.instanceId).toBe('instance-a')
    expect(harness.state.state.boundChatId).toBe(harness.chatId)
    expect(harness.bridge.stateMode).toBe('active')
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
      { requestId: 'telegram-900-0-1', sessionId: 'session-a', text: 'hello session' },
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
        stream: 0,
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
        stream: 0,
        updateId: 20,
        offset: 21,
        kind: 'command',
        command: 'stop',
        addresseeValidated: true,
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

describe('startup delivery gate and durable page handling', () => {
  it('sends nothing from a session event while getMe is pending or after it fails', async () => {
    const pending = createHarness()
    // A restored host starts closed until a fresh verification passes.
    pending.state.setAudience(false, 'startup verification pending')
    const session = pending.sessions.add(new FakeSession('session-a'))
    pending.titles.titles.set('session-a', 'Pending identity')
    pending.observer.observe(session, turnStart(1))
    await pending.observer.idle()
    expect(pending.telegram.topics).toEqual([])
    expect(pending.telegram.sent).toEqual([])

    let release: ((value: { readonly id: number; readonly username: string }) => void) | undefined
    pending.telegram.getMe = () =>
      new Promise((resolve) => {
        release = resolve
      })
    const starting = pending.bridge.start()
    pending.observer.observe(session, turnStart(2))
    await pending.observer.idle()
    expect(pending.telegram.topics).toEqual([])
    release?.({ id: pending.botId, username: pending.telegram.botUsername })
    await starting
    expect(pending.bridge.stateMode).toBe('active')

    const failed = createHarness()
    failed.state.setAudience(false, 'startup verification pending')
    // Invalid credentials stay terminal; only transient failures retry.
    failed.telegram.getMeError = new TelegramError('unauthorized', 'invalid token')
    await failed.bridge.start()
    const failedSession = failed.sessions.add(new FakeSession('session-a'))
    failed.titles.titles.set('session-a', 'Failed identity')
    failed.observer.observe(failedSession, turnStart(1))
    await failed.observer.idle()
    expect(failed.telegram.topics).toEqual([])
    expect(failed.telegram.sent).toEqual([])
    expect(failed.state.isDeliveryEnabled()).toBe(false)
  })

  it('does not start a poll when the bridge is unloaded during identity verification', async () => {
    const harness = createHarness({ startPolling: true })
    let release: ((value: { readonly id: number; readonly username: string }) => void) | undefined
    harness.telegram.getMe = () =>
      new Promise((resolve) => {
        release = resolve
      })
    const starting = harness.bridge.start()
    harness.bridge.stop()
    release?.({ id: harness.botId, username: harness.telegram.botUsername })
    await starting
    expect(harness.telegram.pollAttempts).toBe(0)
    expect(harness.bridge.stateMode).toBe('stopped')
  })

  it('keeps a staged page out of the drain when its write never commits', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    mkdirSync(`${harness.path}.tmp`)
    try {
      await expect(
        harness.bridge.handleUpdates([
          messageUpdate(1, { text: 'lost write', threadId, chatId: harness.chatId }),
        ]),
      ).rejects.toBeInstanceOf(Error)
    } finally {
      rmdirSync(`${harness.path}.tmp`)
    }
    expect(harness.state.state.inbox).toEqual([])
    expect(harness.controller.prompts).toEqual([])
    expect(harness.state.state.offset).toBe(0)

    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: 'retried', threadId, chatId: harness.chatId }),
    ])
    expect(harness.controller.prompts).toEqual([
      { requestId: 'telegram-900-0-1', sessionId: 'session-a', text: 'retried' },
    ])
  })

  it('drains a page whose first update id is above the committed offset', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.state.save((state) => {
      state.offset = 11
      state.uncommittedOffset = 11
    })
    await harness.bridge.handleUpdates([
      messageUpdate(20, { text: 'first after the gap', threadId, chatId: harness.chatId }),
      messageUpdate(21, { text: 'second after the gap', threadId, chatId: harness.chatId }),
    ])
    expect(harness.controller.prompts.map((prompt) => prompt.requestId)).toEqual([
      'telegram-900-0-20',
      'telegram-900-0-21',
    ])
    expect(harness.state.state.offset).toBe(22)
  })

  it('journals the exact prompt text, including indentation and a trailing newline', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    const exact = '  indented line\nsecond line\n\n'
    await harness.bridge.handleUpdates([
      messageUpdate(7, { text: exact, threadId, chatId: harness.chatId }),
    ])
    expect(harness.controller.prompts[0]?.text).toBe(exact)
    const reopened = new StateStore(harness.path)
    expect(reopened.state.receipts.find((entry) => entry.updateId === 7)?.text).toBe(exact)
  })

  it('applies a demotion from the same page even when an earlier flush is false', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.sessions.flushResult = false
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: 'stays queued', threadId, chatId: harness.chatId }),
      memberUpdate(2, {
        kind: 'my_chat_member',
        userId: harness.botId,
        status: 'member',
      }),
    ])
    expect(harness.state.state.deliverySuspended).toBe(true)
    expect(harness.state.state.inbox.some((entry) => entry.updateId === 1)).toBe(true)
    expect(harness.state.state.offset).toBe(1)
  })

  it('keeps the membership update id and offset from its fetched page', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    harness.state.save((state) => {
      state.offset = 10
      state.uncommittedOffset = 10
    })
    await harness.bridge.handleUpdates([
      memberUpdate(10, { kind: 'my_chat_member', userId: harness.botId, status: 'member' }),
    ])
    expect(harness.state.state.deliverySuspended).toBe(true)
    expect(harness.state.state.offset).toBe(11)
    expect(harness.state.state.inbox).toEqual([])
  })

  it('retains a prompt across a temporary suspension and admits it after verification', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.state.setAudience(false, 'audience check unavailable')
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: 'resume me', threadId, chatId: harness.chatId }),
    ])
    expect(harness.controller.prompts).toEqual([])
    expect(harness.state.state.inbox.some((entry) => entry.updateId === 1)).toBe(true)

    await expect(harness.bridge.verifyAudience(true)).resolves.toBe(true)
    await harness.bridge.drain()
    expect(harness.controller.prompts).toEqual([
      { requestId: 'telegram-900-0-1', sessionId: 'session-a', text: 'resume me' },
    ])
    expect(harness.state.state.offset).toBe(2)
  })

  it('refuses a staged /start journaled for another chat and binds the configured one', async () => {
    const harness = createHarness({ bind: false })
    harness.state.stage([
      {
        stream: 0,
        updateId: 1,
        offset: 2,
        kind: 'command',
        command: 'start',
        addresseeValidated: true,
        status: 'staged',
        createdAt: 0,
        args: { chatId: -999, instanceId: 'instance-a' },
      },
    ])
    await harness.bridge.drain()
    expect(harness.state.state.boundChatId).toBeUndefined()

    harness.state.stage([
      {
        stream: 0,
        updateId: 2,
        offset: 3,
        kind: 'command',
        command: 'start',
        addresseeValidated: true,
        status: 'staged',
        createdAt: 0,
        args: { chatId: harness.chatId, instanceId: 'instance-a' },
      },
    ])
    await harness.bridge.drain()
    expect(harness.state.state.boundChatId).toBe(harness.chatId)
  })

  it('refuses a staged /start carrying another instance id', async () => {
    const harness = createHarness({ bind: false })
    harness.state.stage([
      {
        stream: 0,
        updateId: 1,
        offset: 2,
        kind: 'command',
        command: 'start',
        addresseeValidated: true,
        status: 'staged',
        createdAt: 0,
        args: { chatId: harness.chatId, instanceId: 'instance-b' },
      },
    ])
    await harness.bridge.drain()
    expect(harness.state.state.boundChatId).toBeUndefined()
    expect(harness.state.state.instanceId).toBeUndefined()
  })

  it('rebinds the configured instance when only the stored instance differs', async () => {
    const harness = createHarness({
      rawState: {
        version: 1,
        botId: 900,
        ownerId: 42,
        boundChatId: -100,
        instanceId: 'instance-b',
      },
    })
    await harness.bridge.start()
    expect(harness.bridge.stateMode).toBe('binding-only')
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/start', chatId: harness.chatId }),
    ])
    expect(harness.state.state.boundChatId).toBe(harness.chatId)
    expect(harness.state.state.instanceId).toBe('instance-a')
  })

  it('uses the live agent turn for /stop, not a lagging observer value', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Live stop')
    const threadId = await readyTopic(harness)
    const session = harness.sessions.get('session-a') as FakeSession
    harness.controller.agents.set('session-a', { id: 'session-a', session })
    // The observer still believes turn 3 is open; the live log has moved to turn 4.
    harness.observer.observe(session, turnStart(3))
    await harness.observer.idle()
    session.push(turnStart(4))
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/stop', threadId, chatId: harness.chatId }),
    ])
    expect(harness.controller.cancelled).toEqual(['session-a'])
  })

  it('refuses archived-topic commands and actionable replies before dispatch', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.controller.agents.set('session-a', { id: 'session-a', session })
    harness.titles.titles.set('session-a', 'Archived')
    await harness.topics.ensure('session-a', 'Archived')
    const threadId = harness.state.state.topics['session-a']?.threadId ?? 0
    harness.observer.archive('session-a')
    await harness.outbox.idle()

    harness.state.save((state) => {
      state.questions['abcdef12'] = {
        callRef: 'abcdef12',
        callId: 'call-1',
        sessionId: 'session-a',
        threadId,
        copyId: 'abcdef',
        messageId: 5,
        messageIds: [5],
        questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }], multiSelect: false }],
        selections: [[]],
        state: 'open',
        createdAt: 0,
        updatedAt: 0,
      }
    })
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/stop', threadId, chatId: harness.chatId }),
      messageUpdate(2, {
        text: '/stop',
        threadId,
        chatId: harness.chatId,
        replyTo: { text: 'Pick [#abcdef12.abcdef]', messageId: 5 },
      }),
    ])
    expect(harness.controller.cancelled).toEqual([])
    expect(harness.userQuestions.answers).toEqual([])
    expect(
      harness.telegram.sent.filter((message) => message.text.includes('archived')).length,
    ).toBeGreaterThanOrEqual(1)
  })

  it('keeps fork and subagent children out of the picker and off topics', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    harness.controller.items = [
      { sessionId: 'root-session' },
      { sessionId: 'fork-session', parentSessionId: 'root-session' },
      { sessionId: 'child-session', origin: 'subagent' },
    ]
    await harness.bridge.handleUpdates([callbackUpdate(1, 'sel:fork-session')])
    expect(harness.state.state.topics['fork-session']).toBeUndefined()
    expect(harness.telegram.sent.some((message) => message.text.includes('not found'))).toBe(true)
    expect(
      harness.telegram.sent.some(
        (message) => message.text.includes('fork-session') && message.text.includes('Sessions:'),
      ),
    ).toBe(false)
  })

  it('reopens the journal at the pre- and post-admission crash boundaries', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.state.stage([
      {
        stream: 0,
        updateId: 500,
        offset: 501,
        kind: 'prompt',
        status: 'staged',
        createdAt: 0,
        text: 'before admission',
        sessionId: 'session-a',
        threadId,
        requestId: 'telegram-500',
      },
    ])
    expect(new StateStore(harness.path).state.inbox).toHaveLength(1)
    await harness.bridge.drain()
    expect(harness.controller.prompts).toHaveLength(1)

    const entry = {
      stream: 0,
      updateId: 600,
      offset: 601,
      kind: 'prompt' as const,
      status: 'staged' as const,
      createdAt: 0,
      text: 'after flush',
      sessionId: 'session-a',
      threadId,
      requestId: 'telegram-600',
    }

    harness.state.stage([entry])
    await expect(harness.journal.admit(entry)).resolves.toEqual({ kind: 'delivered' })
    // Crash after the flush, before the settle: the entry is still staged on disk.
    expect(new StateStore(harness.path).state.inbox.some((item) => item.updateId === 600)).toBe(
      true,
    )
    harness.controller.dedupePrompts = true
    await harness.bridge.drain()
    expect(
      harness.controller.prompts.filter((prompt) => prompt.requestId === 'telegram-600'),
    ).toHaveLength(1)
    expect(harness.state.state.offset).toBe(601)
  })

  it('keeps a prompt retryable when the flush rejects, then admits it once', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.sessions.flushError = new Error('flush rejected')
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: 'flush later', threadId, chatId: harness.chatId }),
    ])
    expect(harness.state.state.inbox).toHaveLength(1)
    expect(harness.controller.prompts).toHaveLength(1)
    harness.sessions.flushError = undefined
    await harness.bridge.drain()
    expect(
      harness.state.state.receipts.filter((entry) => entry.outcome === 'delivered'),
    ).toHaveLength(1)
    expect(harness.controller.promptSignals.at(-1)).toBeInstanceOf(AbortSignal)
  })
})

describe('audience and admission recovery', () => {
  it('retries a transient audience failure and then admits the blocked prompt', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    let checks = 0
    const original = harness.telegram.getChatMemberCount.bind(harness.telegram)
    harness.telegram.getChatMemberCount = () => {
      checks += 1
      if (checks === 1) return Promise.reject(new TelegramError('network', 'count failed'))
      return original()
    }
    await harness.bridge.handleUpdates([
      messageUpdate(30, { text: 'after retry', threadId, chatId: harness.chatId }),
      memberUpdate(31, { userId: 555, status: 'left' }),
    ])
    expect(harness.controller.prompts).toEqual([])
    expect(harness.state.state.inbox.some((entry) => entry.updateId === 30)).toBe(true)
    await waitForCondition(() => harness.controller.prompts.length === 1)
    expect(harness.controller.prompts[0]?.text).toBe('after retry')
    expect(checks).toBeGreaterThanOrEqual(2)
  })

  it('an older audience check cannot reopen delivery after a restrictive page', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    let release: ((value: number) => void) | undefined
    harness.telegram.getChatMemberCount = () =>
      new Promise<number>((resolve) => {
        release = resolve
      })
    const older = harness.bridge.verifyAudience()
    await harness.bridge.handleUpdates([memberUpdate(2, { userId: 555, status: 'member' })])
    release?.(2)
    await expect(older).resolves.toBe(false)
    expect(harness.state.state.deliverySuspended).toBe(true)
    expect(harness.telegram.sent.some((message) => message.text.includes('delivery resumed'))).toBe(
      false,
    )
  })

  it('closes the gate synchronously before an earlier verification can send', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    let release: ((value: number) => void) | undefined
    const original = harness.telegram.getChatMemberCount.bind(harness.telegram)
    harness.telegram.getChatMemberCount = () =>
      new Promise<number>((resolve) => {
        release = (value) => {
          harness.telegram.getChatMemberCount = original
          resolve(value)
        }
      })
    const handling = harness.bridge.handleUpdates([
      memberUpdate(1, { userId: harness.ownerId, status: 'member' }),
      memberUpdate(2, { userId: 555, status: 'member' }),
    ])
    await waitForCondition(() => release !== undefined)
    await expect(
      harness.outbox.send(threadId, 'session text during verification'),
    ).rejects.toMatchObject({ code: 'suspended' })
    release?.(3)
    await handling
    expect(harness.state.state.deliverySuspended).toBe(true)
    expect(
      harness.telegram.sent.some((message) => message.text === 'session text during verification'),
    ).toBe(false)
  })

  it('does not emit a restore notice for a repeated stalled full page', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    const baseline = harness.telegram.sent.filter((message) =>
      message.text.includes('delivery resumed'),
    ).length
    harness.sessions.flushResult = false
    harness.state.save((state) => {
      state.offset = 30
      state.uncommittedOffset = 30
    })
    const page = Array.from({ length: 100 }, (_value, index) =>
      messageUpdate(30 + index, {
        text: index === 0 ? 'blocked' : undefined,
        threadId: index === 0 ? threadId : undefined,
        chatId: harness.chatId,
      }),
    )
    await harness.bridge.handleUpdates(page)
    await harness.bridge.handleUpdates(page)
    await harness.bridge.handleUpdates(page)
    expect(
      harness.telegram.sent.filter((message) => message.text.includes('delivery resumed')).length,
    ).toBe(baseline)
    expect(harness.state.isDeliveryEnabled()).toBe(true)
  })

  it('requires a flush when a cold lookup attaches a live session', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    harness.workspace.archivedSessionIds = ['session-a']
    harness.sessionQuery.inspectSession = async (sessionId, read) => {
      const attached = harness.sessions.add(
        new FakeSession(sessionId, {
          events: [
            event('user/message', {
              role: 'user',
              source: { kind: 'user', rpcId: 'telegram-900-600' },
            }),
          ],
        }),
      )
      return read(attached)
    }
    harness.sessions.flushResult = false
    harness.state.stage([
      {
        stream: 0,
        updateId: 600,
        offset: 601,
        kind: 'prompt',
        status: 'staged',
        createdAt: 0,
        text: 'attached during lookup',
        sessionId: 'session-a',
        threadId: 10,
        requestId: 'telegram-900-600',
      },
    ])
    await harness.bridge.drain()
    expect(
      harness.state.state.receipts.some(
        (entry) => entry.updateId === 600 && entry.outcome === 'delivered',
      ),
    ).toBe(false)
    harness.sessions.flushResult = true
    await harness.bridge.drain()
    expect(
      harness.state.state.receipts.some(
        (entry) => entry.updateId === 600 && entry.outcome === 'delivered',
      ),
    ).toBe(true)
  })

  it('treats a missing stored session as terminal and runs the next action', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    harness.workspace.archivedSessionIds = ['missing-session']
    harness.sessionQuery.inspectSession = () =>
      Promise.reject({ code: 'SESSION_QUERY_SESSION_NOT_FOUND', message: 'not found' })
    harness.state.stage([
      {
        stream: 0,
        updateId: 5,
        offset: 6,
        kind: 'prompt',
        status: 'staged',
        createdAt: 0,
        text: 'gone',
        sessionId: 'missing-session',
        threadId: 10,
        requestId: 'telegram-900-5',
      },
      {
        stream: 0,
        updateId: 6,
        offset: 7,
        kind: 'ignore',
        status: 'staged',
        createdAt: 0,
        notice: 'after the missing target',
      },
    ])
    await harness.bridge.drain()
    expect(harness.state.state.receipts[0]?.outcome).toBe('skipped')
    expect(harness.state.state.receipts[0]?.notice).toBe('session missing')
    expect(harness.state.state.offset).toBe(7)
    expect(
      harness.telegram.sent.some((message) => message.text.includes('after the missing target')),
    ).toBe(true)
  })

  it('resolves an archive that lands during the existence lookup durably', async () => {
    let release: ((value: boolean) => void) | undefined
    const harness = createHarness({
      sessionExists: () =>
        new Promise<boolean>((resolve) => {
          release = resolve
        }),
    })
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    const session = harness.sessions.get('session-a') as FakeSession
    session.push(
      event('user/message', {
        role: 'user',
        source: { kind: 'user', rpcId: 'telegram-900-0-5' },
      }),
    )
    harness.sessions.flushResult = true
    const handling = harness.bridge.handleUpdates([
      messageUpdate(5, { text: 'already flushed', threadId, chatId: harness.chatId }),
    ])
    await waitForCondition(() => release !== undefined)
    harness.workspace.archivedSessionIds = ['session-a']
    release?.(true)
    await handling
    expect(
      harness.state.state.receipts.some(
        (entry) => entry.updateId === 5 && entry.outcome === 'delivered',
      ),
    ).toBe(true)
    expect(harness.controller.prompts).toHaveLength(0)
  })

  it('defers a rebind whose old admission receipt cannot be read', async () => {
    const harness = createHarness({ chatId: -200, boundChatId: -100 })
    await harness.bridge.start()
    let failing = true
    harness.sessionQuery.inspectSession = (() => {
      if (failing) return Promise.reject(new Error('storage unavailable'))
      return Promise.resolve(false)
    }) as typeof harness.sessionQuery.inspectSession
    harness.state.stage([
      {
        stream: 0,
        updateId: 1,
        offset: 2,
        kind: 'command',
        command: 'start',
        addresseeValidated: true,
        status: 'staged',
        createdAt: 0,
        args: { chatId: -200 },
      },
      {
        stream: 0,
        updateId: 2,
        offset: 3,
        kind: 'prompt',
        status: 'staged',
        createdAt: 0,
        text: 'old prompt',
        sessionId: 'missing-session',
        threadId: 10,
        requestId: 'telegram-900-2',
      },
    ])
    await harness.bridge.drain()
    expect(harness.state.state.boundChatId).toBe(-100)
    expect(harness.state.state.inbox.some((entry) => entry.updateId === 2)).toBe(true)
    failing = false
    await harness.bridge.drain()
    expect(harness.state.state.boundChatId).toBe(-200)
  })

  it('settles a deferred archive notice after verification reopens delivery', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.state.setAudience(false, 'suspended')
    harness.workspace.archivedSessionIds = ['session-a']
    harness.state.stage([
      {
        stream: 0,
        updateId: 5,
        offset: 6,
        kind: 'prompt',
        status: 'staged',
        createdAt: 0,
        text: 'archived while suspended',
        sessionId: 'session-a',
        threadId,
        requestId: 'telegram-900-5',
      },
    ])
    await harness.bridge.drain()
    expect(harness.state.state.pendingNotices).toHaveLength(1)
    await harness.bridge.verifyAudience(true)
    await harness.bridge.drain()
    expect(harness.telegram.sent.some((message) => message.text.includes('was archived'))).toBe(
      true,
    )
  })

  it('honors a rate-limited identity retry deadline', async () => {
    const harness = createHarness()
    let attempts = 0
    const original = harness.telegram.getMe.bind(harness.telegram)
    harness.telegram.getMe = () => {
      attempts += 1
      if (attempts === 1) {
        return Promise.reject(new TelegramError('rate-limited', 'slow down', 12_000))
      }
      return original()
    }
    await harness.bridge.start()
    expect(attempts).toBe(2)
    expect(harness.clock.time).toBeGreaterThanOrEqual(12_000)
  })

  it('rechecks the audience when the first successful poll crosses its deadline', async () => {
    let release: (() => void) | undefined
    const harness = createHarness({ startPolling: true })
    const original = harness.telegram.getChatMemberCount.bind(harness.telegram)
    let checks = 0
    harness.telegram.getChatMemberCount = () => {
      checks += 1
      return original()
    }
    harness.telegram.getUpdates = () =>
      new Promise((resolve) => {
        release = () => resolve([])
      })
    await harness.bridge.start()
    const before = checks
    harness.state.save((state) => {
      state.audienceExpiresAt = -1
    })
    await waitForCondition(() => release !== undefined)
    release?.()
    await waitForCondition(() => checks > before)
    expect(harness.state.isDeliveryEnabled()).toBe(true)
  })

  it('starts no typing or send when the topic creation settles after unload', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Late create')
    let release: (() => void) | undefined
    const original = harness.topics.ensure.bind(harness.topics)
    harness.topics.ensure = (sessionId, title) =>
      new Promise((resolve) => {
        release = () => resolve(original(sessionId, title))
      })
    const session = harness.sessions.get('session-a') as FakeSession
    const message = assistant(1, 'after unload')
    session.push(message)
    harness.observer.observe(session, message)
    await waitForCondition(() => release !== undefined)
    harness.bridge.stop()
    release?.()
    await harness.observer.idle()
    expect(harness.telegram.actions).toHaveLength(0)
    expect(harness.telegram.sent).toEqual([])
  })

  it('does not execute an action restored below the committed offset', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    harness.state.save((state) => {
      state.offset = 102
      state.inbox.push({
        stream: 0,
        updateId: 1,
        offset: 2,
        kind: 'ignore',
        status: 'staged',
        createdAt: 0,
        notice: 'stale action ran',
      })
    })
    await harness.bridge.drain()
    expect(harness.telegram.sent.some((message) => message.text === 'stale action ran')).toBe(false)
    expect(harness.state.state.inbox).toEqual([])
  })

  it('creates no topic when a cold root header cannot be read', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    harness.controller.items = [{ sessionId: 'cold-fork' }]
    harness.sessionQuery.inspectSession = () => Promise.reject(new Error('storage unavailable'))
    await harness.bridge.handleUpdates([callbackUpdate(1, 'sel:cold-fork')])
    expect(harness.state.state.topics['cold-fork']).toBeUndefined()
    expect(harness.telegram.sent.some((message) => message.text.includes('not found'))).toBe(true)
  })

  it('rechecks the archive after a slow cold header read before creating a topic', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    harness.controller.items = [{ sessionId: 'cold-race' }]
    let release: (() => void) | undefined
    harness.sessionQuery.inspectSession = <T>(
      sessionId: string,
      read: (session: import('../src/host/surfaces.js').SessionLike) => T,
    ) =>
      new Promise<T>((resolve) => {
        release = () => resolve(read(new FakeSession(sessionId)))
      })
    const handling = harness.bridge.handleUpdates([callbackUpdate(2, 'sel:cold-race')])
    await waitForCondition(() => release !== undefined)
    harness.workspace.archivedSessionIds = ['cold-race']
    release?.()
    await handling
    expect(harness.state.state.topics['cold-race']).toBeUndefined()
    expect(harness.telegram.sent.some((message) => message.text.includes('archived'))).toBe(true)
  })

  it('drops a staged legacy reply when its target session was archived', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.controller.agents.set('session-a', {
      id: 'session-a',
      session: harness.sessions.get('session-a') as FakeSession,
    })
    harness.state.save((state) => {
      state.questions['ref12345'] = {
        callRef: 'ref12345',
        callId: 'call-open',
        sessionId: 'session-a',
        threadId,
        copyId: 'copy12',
        messageId: 77,
        questions: [
          { id: 'q1', question: 'Continue?', options: [{ label: 'Yes' }], multiSelect: false },
        ],
        selections: [[]],
        state: 'open',
        createdAt: 0,
        updatedAt: 0,
      }
      state.inbox.push({
        stream: 0,
        updateId: 5,
        offset: 6,
        kind: 'command',
        command: 'reply',
        status: 'staged',
        createdAt: 0,
        threadId,
        args: { callRef: 'ref12345', copyId: 'copy12', text: 'late answer' },
      })
    })
    harness.workspace.archivedSessionIds = ['session-a']
    await harness.bridge.drain()
    expect(harness.userQuestions.answers).toHaveLength(0)
    expect(harness.state.state.receipts[0]?.outcome).toBe('skipped')
  })

  it('reaches /start when an unreadable old prompt precedes it', async () => {
    const harness = createHarness({ chatId: -200, boundChatId: -100 })
    await harness.bridge.start()
    let readable = false
    harness.sessionQuery.inspectSession = (() => {
      if (!readable) return Promise.reject(new Error('storage unavailable'))
      return Promise.resolve(false)
    }) as typeof harness.sessionQuery.inspectSession
    harness.state.stage([
      {
        stream: 0,
        updateId: 1,
        offset: 2,
        kind: 'prompt',
        status: 'staged',
        createdAt: 0,
        text: 'old prompt',
        sessionId: 'old-session',
        threadId: 10,
        requestId: 'telegram-900-1',
      },
      {
        stream: 0,
        updateId: 2,
        offset: 3,
        kind: 'command',
        command: 'start',
        addresseeValidated: true,
        status: 'staged',
        createdAt: 0,
        args: { chatId: -200 },
      },
    ])
    await harness.bridge.drain()
    expect(harness.state.state.boundChatId).toBe(-100)
    readable = true
    await harness.bridge.drain()
    expect(harness.state.state.boundChatId).toBe(-200)
  })

  it('re-establishes the cursor after a quiet week', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    harness.state.save((state) => {
      state.offset = 500
      state.uncommittedOffset = 500
      state.lastUpdateAt = -UPDATE_CURSOR_RESET_MS - 1
    })
    await harness.bridge.handleUpdates([
      messageUpdate(5, { text: '/sessions', chatId: harness.chatId }),
    ])
    expect(harness.telegram.sent.some((message) => message.text.includes('root sessions'))).toBe(
      true,
    )
  })

  it('detects a reset after a /start binding and a week of empty polls', async () => {
    const harness = createHarness({ bind: false })
    await harness.bridge.start()
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/start', chatId: harness.chatId }),
    ])
    expect(harness.state.state.boundChatId).toBe(harness.chatId)
    // The bind must not clear the last received update time.
    expect(harness.state.state.lastUpdateAt).toBe(0)
    harness.state.save((state) => {
      state.offset = 40
      state.uncommittedOffset = 40
    })
    harness.clock.time = UPDATE_CURSOR_RESET_MS + 10
    await harness.bridge.handleUpdates([
      messageUpdate(2, { text: '/sessions', chatId: harness.chatId }),
    ])
    expect(harness.state.state.stream).toBe(1)
    expect(harness.state.state.offset).toBe(3)
    expect(harness.telegram.sent.some((message) => message.text.includes('No root sessions'))).toBe(
      true,
    )
  })

  it('keeps a staged action from before a quiet-week cursor reset', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    harness.state.stage([
      {
        stream: 0,
        updateId: 10,
        offset: 11,
        kind: 'ignore',
        status: 'staged',
        createdAt: 0,
        notice: 'old action',
      },
    ])
    harness.state.save((state) => {
      state.offset = 10
      state.uncommittedOffset = 11
      state.lastUpdateAt = -UPDATE_CURSOR_RESET_MS - 1
    })
    // The new ids step back, so Telegram reset its update stream.
    await harness.bridge.handleUpdates([messageUpdate(5, { text: 'new', chatId: harness.chatId })])
    const texts = harness.telegram.sent.map((message) => message.text)
    expect(texts).toContain('old action')
    expect(harness.state.state.stream).toBe(1)
    expect(harness.state.state.offset).toBe(6)
    expect(harness.state.state.inbox).toEqual([])
  })

  it('dedupes a reused update id as a different stream after a reset', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    harness.state.stage([
      {
        stream: 0,
        updateId: 5,
        offset: 6,
        kind: 'ignore',
        status: 'staged',
        createdAt: 0,
        notice: 'old stream action',
      },
    ])
    harness.state.save((state) => {
      state.offset = 50
      state.uncommittedOffset = 50
      state.lastUpdateAt = -UPDATE_CURSOR_RESET_MS - 1
    })
    await harness.bridge.handleUpdates([
      messageUpdate(5, { text: 'new stream', chatId: harness.chatId }),
    ])
    const texts = harness.telegram.sent.map((message) => message.text)
    expect(texts).toContain('old stream action')
    expect(harness.state.state.stream).toBe(1)
    expect(harness.state.state.offset).toBe(6)
    expect(harness.state.state.inbox).toEqual([])
  })

  it('keeps a later command staged on the rebinding page for the new group', async () => {
    const harness = createHarness({ chatId: -200, boundChatId: -100 })
    await harness.bridge.start()
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/start', chatId: -200 }),
      messageUpdate(2, { text: '/start', chatId: -200 }),
    ])
    expect(harness.state.state.boundChatId).toBe(-200)
    // The first /start rebinds; the later command on the same page survives and runs.
    expect(harness.state.state.offset).toBe(3)
    expect(harness.state.state.inbox).toEqual([])
  })

  it('requires an explicit true flag for a restricted owner', async () => {
    const harness = createHarness()
    harness.telegram.members.set(harness.ownerId, 'restricted')
    harness.telegram.memberFlags.delete(harness.ownerId)
    await harness.bridge.start()
    expect(harness.state.state.deliverySuspended).toBe(true)
  })

  it('rejects an audience response that names a different member', async () => {
    const harness = createHarness()
    harness.telegram.getChatMember = async (_chatId, userId) => ({
      status: userId === harness.ownerId ? 'member' : 'administrator',
      user: { id: userId === harness.ownerId ? 777 : userId },
    })
    await harness.bridge.start()
    expect(harness.state.state.deliverySuspended).toBe(true)
    expect(harness.state.isDeliveryEnabled()).toBe(false)
  })

  it('records a stale audience retry_after before the next request', async () => {
    const harness = createHarness({ sleep: () => new Promise<void>(() => undefined) })
    await harness.bridge.start()
    let rejectFirst: ((error: unknown) => void) | undefined
    let countCalls = 0
    const original = harness.telegram.getChatMemberCount.bind(harness.telegram)
    harness.telegram.getChatMemberCount = () => {
      countCalls += 1
      if (countCalls === 1) {
        return new Promise((_resolve, reject) => {
          rejectFirst = reject
        })
      }
      return original()
    }
    const pending = harness.bridge.verifyAudience()
    await waitForCondition(() => rejectFirst !== undefined)
    // A newer restrictive page invalidates the in-flight check.
    harness.telegram.memberCount = 3
    await harness.bridge.handleUpdates([memberUpdate(1, { userId: 555, status: 'member' })])
    rejectFirst?.(new TelegramError('rate-limited', 'slow down', 5000))
    await pending
    const before = countCalls
    harness.clock.time = 1000
    // Before the recorded deadline the next check issues no request.
    await expect(harness.bridge.verifyAudience()).resolves.toBe(false)
    expect(countCalls).toBe(before)
    harness.clock.time = 6000
    await expect(harness.bridge.verifyAudience()).resolves.toBe(false)
    expect(countCalls).toBeGreaterThan(before)
  })

  it('renders every root session through the picker pages', () => {
    const rows = Array.from({ length: 12 }, (_value, index) => ({
      sessionId: `session-${String(index)}`,
      title: `Session ${String(index)}`,
      archived: false,
      running: false,
      needsTopicRetry: false,
    }))
    const first = renderPanel(rows, 0)
    expect(first.keyboard.flat().some((button) => button.callback_data === 'panel:10')).toBe(true)
    const second = renderPanel(rows, 10)
    expect(second.keyboard.flat().some((button) => button.callback_data === 'sel:session-11')).toBe(
      true,
    )
  })

  it('accepts a prompt at the Unicode code-point limit', () => {
    expect(isValidPromptText('😀'.repeat(4096))).toBe(true)
    expect(isValidPromptText('😀'.repeat(4097))).toBe(false)
  })

  it('counts a recovered archived delivery behind a blocked prefix', async () => {
    const harness = createHarness()
    harness.workspace.archivedSessionIds = ['session-a']
    harness.sessionQuery.inspectSession = async (sessionId, read) => {
      if (sessionId !== 'session-a') return read(new FakeSession(sessionId))
      return read(
        new FakeSession('session-a', {
          events: [
            event('user/message', {
              role: 'user',
              source: { kind: 'user', rpcId: 'telegram-900-6' },
            }),
          ],
        }),
      )
    }
    harness.state.stage([
      {
        stream: 0,
        updateId: 5,
        offset: 6,
        kind: 'prompt',
        status: 'staged',
        createdAt: 0,
        text: 'blocked prefix',
        sessionId: 'session-b',
        threadId: 9,
        requestId: 'telegram-900-5',
      },
      {
        stream: 0,
        updateId: 6,
        offset: 7,
        kind: 'prompt',
        status: 'staged',
        createdAt: 0,
        text: 'recovered',
        sessionId: 'session-a',
        threadId: 10,
        requestId: 'telegram-900-6',
      },
    ])
    await harness.bridge.start()
    expect(
      harness.telegram.sent.some((message) =>
        message.text.includes('Archive reconcile: 1 delivered, 0 skipped'),
      ),
    ).toBe(true)
  })
})

describe('additional security regressions', () => {
  it('does not count a restricted former owner as present', async () => {
    const harness = createHarness()
    harness.telegram.members.set(harness.ownerId, 'restricted')
    harness.telegram.memberFlags.set(harness.ownerId, false)
    await expect(harness.bridge.verifyAudience()).resolves.toBe(false)
    expect(harness.state.state.deliverySuspended).toBe(true)
  })

  it('retries an admission whose not-found error leaves the persisted session present', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.controller.promptErrors.push({
      code: 'session/not-found',
      message: 'session not found while the agent was disposed',
    })
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: 'retry the agent', threadId, chatId: harness.chatId }),
    ])
    expect(harness.state.state.inbox).toHaveLength(1)
    expect(harness.state.state.receipts).toEqual([])
    await harness.bridge.drain()
    expect(harness.controller.prompts).toHaveLength(1)
  })

  it('consumes a permanent request-validation error once', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.controller.promptErrors.push({
      code: 'request/invalid',
      message: 'invalid request content',
    })
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: 'bad request', threadId, chatId: harness.chatId }),
    ])
    expect(harness.state.state.inbox).toEqual([])
    expect(harness.state.state.receipts[0]?.outcome).toBe('skipped')
    expect(harness.state.state.offset).toBe(2)
  })

  it('answers a /stop reply to an open question instead of cancelling a turn', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.controller.agents.set('session-a', { id: 'session-a', session })
    harness.controller.items = [
      {
        sessionId: 'session-a',
        projections: {
          values: { userQuestions: { active: [{ callId: 'call-1', state: 'continued' }] } },
        },
      },
    ]
    harness.titles.titles.set('session-a', 'Reply wins')
    const threadId = await readyTopic(harness)
    harness.state.save((state) => {
      state.questions['abcdef12'] = {
        callRef: 'abcdef12',
        callId: 'call-1',
        sessionId: 'session-a',
        threadId,
        copyId: 'abcdef',
        messageId: 5,
        questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }], multiSelect: false }],
        selections: [[]],
        state: 'open',
        createdAt: 0,
        updatedAt: 0,
      }
    })
    await harness.bridge.handleUpdates([
      messageUpdate(1, {
        text: '/stop',
        threadId,
        chatId: harness.chatId,
        replyTo: { text: 'Pick [#abcdef12.abcdef]', messageId: 5 },
      }),
    ])
    expect(harness.controller.cancelled).toEqual([])
    expect(harness.userQuestions.answers).toHaveLength(1)
  })

  it('delivers a new-group topic with the same numeric thread id to the new chat', async () => {
    const harness = createHarness({ chatId: -200, boundChatId: -100 })
    await harness.bridge.start()
    harness.state.save((state) => {
      state.topics['old-session'] = {
        sessionId: 'old-session',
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
    })
    await harness.bridge.handleUpdates([messageUpdate(1, { text: '/start', chatId: -200 })])
    expect(harness.state.state.boundChatId).toBe(-200)
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'New group')
    const session = harness.sessions.get('session-a') as FakeSession
    const message = assistant(1, 'new group message')
    session.push(message)
    harness.observer.observe(session, message)
    await harness.observer.idle()
    await harness.outbox.idle()
    const record = harness.state.state.topics['session-a']
    expect(record?.threadId).toBe(10)
    const completion = harness.telegram.lastTo(10)
    expect(completion?.chatId).toBe(-200)
    expect(completion?.text).toBe('new group message')
    expect(harness.telegram.sent.every((message) => message.chatId === -200)).toBe(true)
  })

  it('reaches /start on a separate later page after a full old-group page', async () => {
    const harness = createHarness({ chatId: -200, boundChatId: -100 })
    await harness.bridge.start()
    harness.state.save((state) => {
      state.offset = 100
      state.uncommittedOffset = 100
    })
    await harness.bridge.handleUpdates([
      messageUpdate(100, { text: 'old one', chatId: -100 }),
      messageUpdate(101, { text: 'old two', chatId: -100 }),
    ])
    expect(harness.state.state.offset).toBe(102)
    await harness.bridge.handleUpdates([messageUpdate(102, { text: '/start', chatId: -200 })])
    expect(harness.state.state.boundChatId).toBe(-200)
    expect(harness.state.state.offset).toBe(103)
  })

  it('settles an archived prompt before the delivery gate and defers its notice', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.state.setAudience(false, 'suspended')
    harness.workspace.archivedSessionIds = ['session-a']
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: 'archived while suspended', threadId, chatId: harness.chatId }),
    ])
    expect(harness.state.state.inbox).toEqual([])
    expect(harness.state.state.receipts[0]?.outcome).toBe('skipped')
    expect(harness.state.state.offset).toBe(2)
    expect(harness.telegram.sent.some((message) => message.text.includes('was archived'))).toBe(
      false,
    )
  })

  it('reports a flushed old-group prompt as delivered on rebind', async () => {
    const harness = createHarness({ chatId: -200, boundChatId: -100 })
    await harness.bridge.start()
    const session = harness.sessions.add(new FakeSession('session-a'))
    session.push(
      event('user/message', {
        role: 'user',
        source: { kind: 'user', rpcId: 'telegram-900-5' },
      }),
    )
    harness.state.stage([
      {
        stream: 0,
        updateId: 5,
        offset: 6,
        kind: 'prompt',
        status: 'staged',
        createdAt: 0,
        text: 'flushed before rebind',
        sessionId: 'session-a',
        threadId: 10,
        requestId: 'telegram-900-5',
      },
    ])
    await harness.bridge.handleUpdates([messageUpdate(6, { text: '/start', chatId: -200 })])
    expect(harness.state.state.boundChatId).toBe(-200)
    expect(
      harness.telegram.sent.some((message) => message.text.includes('Delivered: 1, skipped: 0')),
    ).toBe(true)
  })

  it('processes a promotion behind a blocked prompt and then admits it in order', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    await harness.bridge.handleUpdates([
      messageUpdate(30, { text: 'after recovery', threadId, chatId: harness.chatId }),
      memberUpdate(31, { userId: 555, status: 'member' }),
      memberUpdate(32, { userId: 555, status: 'left' }),
    ])
    expect(harness.controller.prompts).toEqual([
      { requestId: 'telegram-900-0-30', sessionId: 'session-a', text: 'after recovery' },
    ])
    expect(harness.state.isDeliveryEnabled()).toBe(true)
    expect(harness.state.state.offset).toBe(33)
  })

  it('applies an archive between staging and dispatch before a stop or answer runs', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.controller.agents.set('session-a', { id: 'session-a', session })
    harness.titles.titles.set('session-a', 'Archived before dispatch')
    const threadId = await readyTopic(harness)
    harness.state.save((state) => {
      state.questions['abcdef12'] = {
        callRef: 'abcdef12',
        callId: 'call-1',
        sessionId: 'session-a',
        threadId,
        copyId: 'abcdef',
        messageId: 5,
        questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }], multiSelect: false }],
        selections: [[]],
        state: 'open',
        createdAt: 0,
        updatedAt: 0,
      }
      state.inbox.push(
        {
          stream: 0,
          updateId: 1,
          offset: 2,
          kind: 'command',
          command: 'stop',
          status: 'staged',
          createdAt: 0,
          sessionId: 'session-a',
          threadId,
          args: { turn: 4 },
        },
        {
          stream: 0,
          updateId: 2,
          offset: 3,
          kind: 'command',
          command: 'reply',
          status: 'staged',
          createdAt: 0,
          threadId,
          args: { callRef: 'abcdef12', copyId: 'abcdef', text: 'late answer' },
        },
      )
    })
    harness.observer.archive('session-a')
    await harness.bridge.drain()
    expect(harness.controller.cancelled).toEqual([])
    expect(harness.userQuestions.answers).toEqual([])
    expect(harness.state.state.receipts.map((entry) => entry.outcome)).toEqual([
      'skipped',
      'skipped',
    ])
  })

  it('treats repeated reads of a stalled full page as a monitoring gap', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.sessions.flushResult = false
    harness.state.save((state) => {
      state.offset = 30
      state.uncommittedOffset = 30
    })
    const page = Array.from({ length: 100 }, (_value, index) =>
      messageUpdate(30 + index, {
        text: index === 0 ? 'blocked' : undefined,
        threadId: index === 0 ? threadId : undefined,
        chatId: harness.chatId,
      }),
    )
    await harness.bridge.handleUpdates(page)
    expect(harness.state.state.deliverySuspended).toBe(false)
    harness.telegram.memberCount = 3
    await harness.bridge.handleUpdates(page)
    expect(harness.state.state.deliverySuspended).toBe(true)
    expect(harness.state.state.offset).toBe(30)
  })

  it('does not dispatch an old staged command while the configured group changed', async () => {
    const harness = createHarness({ chatId: -200, boundChatId: -100 })
    await harness.bridge.start()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.controller.agents.set('session-a', { id: 'session-a', session })
    harness.titles.titles.set('session-a', 'Old stop')
    harness.state.stage([
      {
        stream: 0,
        updateId: 1,
        offset: 2,
        kind: 'command',
        command: 'stop',
        addresseeValidated: true,
        status: 'staged',
        createdAt: 0,
        sessionId: 'session-a',
        threadId: 10,
        args: { turn: 4 },
      },
    ])
    await harness.bridge.drain()
    expect(harness.controller.cancelled).toEqual([])
    expect(harness.state.state.receipts[0]?.outcome).toBe('skipped')
    expect(harness.state.state.receipts[0]?.notice).toBe('binding changed')
  })

  it('includes the verified bot id in newly journaled request ids', async () => {
    const first = createHarness()
    await first.bridge.start()
    const firstThread = await readyTopic(first)
    await first.bridge.handleUpdates([
      messageUpdate(1, { text: 'first bot', threadId: firstThread, chatId: first.chatId }),
    ])
    expect(first.controller.prompts[0]?.requestId).toBe('telegram-900-0-1')

    const second = createHarness({ botId: 901 })
    await second.bridge.start()
    const secondThread = await readyTopic(second)
    await second.bridge.handleUpdates([
      messageUpdate(1, { text: 'second bot', threadId: secondThread, chatId: second.chatId }),
    ])
    expect(second.controller.prompts[0]?.requestId).toBe('telegram-901-0-1')
  })

  it('retries a transient identity failure in one host and keeps delivery closed', async () => {
    const harness = createHarness()
    harness.state.setAudience(false, 'startup verification pending')
    let attempts = 0
    harness.telegram.getMe = () => {
      attempts += 1
      return attempts === 1
        ? Promise.reject(new TelegramError('network', 'identity down'))
        : Promise.resolve({ id: harness.botId, username: harness.telegram.botUsername })
    }
    await harness.bridge.start()
    expect(attempts).toBe(2)
    expect(harness.bridge.stateMode).toBe('active')
    expect(harness.state.isDeliveryEnabled()).toBe(true)
    expect(harness.clock.time).toBeGreaterThanOrEqual(5000)
  })

  it('rechecks the archive after the session-existence lookup before admission', async () => {
    const controller = new FakeController()
    const sessions = new FakeSessions()
    sessions.add(new FakeSession('session-a'))
    let archived = false
    let release: ((value: boolean) => void) | undefined
    const journal = new Journal({
      controller,
      sessions,
      sessionExists: () =>
        new Promise<boolean>((resolve) => {
          release = resolve
        }),
      isArchived: () => archived,
    })
    const admitting = journal.admit({
      updateId: 1,
      stream: 0,
      offset: 2,
      kind: 'prompt',
      status: 'staged',
      createdAt: 0,
      text: 'archive race',
      sessionId: 'session-a',
      requestId: 'telegram-900-1',
    })
    archived = true
    release?.(true)
    await expect(admitting).resolves.toMatchObject({ kind: 'archived' })
    expect(controller.prompts).toEqual([])
  })

  it('recovers a flushed prompt from a cold stored log and reports it once', async () => {
    const harness = createHarness()
    harness.workspace.archivedSessionIds = ['session-a']
    harness.sessionQuery.add(
      new FakeSession('session-a', {
        events: [
          event('user/message', {
            role: 'user',
            source: { kind: 'user', rpcId: 'telegram-900-600' },
          }),
        ],
      }),
    )
    harness.state.stage([
      {
        stream: 0,
        updateId: 600,
        offset: 601,
        kind: 'prompt',
        status: 'staged',
        createdAt: 0,
        text: 'flushed before crash',
        sessionId: 'session-a',
        threadId: 10,
        requestId: 'telegram-900-600',
      },
    ])
    await harness.bridge.start()
    const report = harness.telegram.sent.find((message) =>
      message.text.includes('Archive reconcile'),
    )
    expect(report?.text).toContain('1 delivered, 0 skipped')
    expect(harness.controller.prompts).toEqual([])
    expect(
      harness.state.state.receipts.filter((entry) => entry.outcome === 'delivered'),
    ).toHaveLength(1)
  })

  it('keeps an unverified flush retryable instead of reporting it delivered', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    const session = harness.sessions.get('session-a') as FakeSession
    session.push(
      event('user/message', {
        role: 'user',
        source: { kind: 'user', rpcId: 'telegram-900-0-5' },
      }),
    )
    harness.sessions.flushResult = false
    harness.workspace.archivedSessionIds = ['session-a']
    await harness.bridge.handleUpdates([
      messageUpdate(5, { text: 'unflushed', threadId, chatId: harness.chatId }),
    ])
    await harness.bridge.drain()
    expect(harness.state.state.inbox.some((entry) => entry.updateId === 5)).toBe(true)
    expect(
      harness.state.state.receipts.some(
        (entry) => entry.updateId === 5 && entry.outcome === 'delivered',
      ),
    ).toBe(false)
    harness.sessions.flushResult = true
    await harness.bridge.drain()
    expect(
      harness.state.state.receipts.some(
        (entry) => entry.updateId === 5 && entry.outcome === 'delivered',
      ),
    ).toBe(true)
  })

  it('retires a staged /start atomically on rebind and survives a failed write', async () => {
    const harness = createHarness({ chatId: -200, boundChatId: -100 })
    await harness.bridge.start()
    harness.state.stage([
      {
        stream: 0,
        updateId: 1,
        offset: 2,
        kind: 'command',
        command: 'start',
        addresseeValidated: true,
        status: 'staged',
        createdAt: 0,
        args: { chatId: -200 },
      },
    ])
    mkdirSync(`${harness.path}.tmp`)
    try {
      await harness.bridge.drain()
    } finally {
      rmdirSync(`${harness.path}.tmp`)
    }
    expect(harness.state.state.boundChatId).toBe(-100)
    expect(harness.state.state.inbox.some((entry) => entry.updateId === 1)).toBe(true)

    await harness.bridge.drain()
    expect(harness.state.state.boundChatId).toBe(-200)
    expect(harness.state.state.inbox).toEqual([])
    expect(harness.state.state.offset).toBe(2)
  })

  it('ignores an update redelivered below the committed offset', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.state.save((state) => {
      state.offset = 102
      state.uncommittedOffset = 102
    })
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: 'stale redelivery', threadId, chatId: harness.chatId }),
    ])
    expect(harness.controller.prompts).toEqual([])
    expect(harness.state.state.offset).toBe(102)
  })

  it('requires positive question evidence and reads rpc ids from queued messages', () => {
    expect(
      requestInEvents(
        [
          event('user/message', {
            role: 'user',
            source: { kind: 'user', rpcId: 'rpc-1' },
          }),
        ],
        'rpc-1',
      ),
    ).toBe(true)
    expect(
      requestInEvents(
        [
          event('agent/inbox/spliced', {
            inserted: [{ source: { kind: 'user', rpcId: 'rpc-2' } }],
          }),
        ],
        'rpc-2',
      ),
    ).toBe(true)
    expect(questionStateFrom(undefined, [], 'call-1')).toBe('unknown')
    expect(questionStateFrom(undefined, [event('tool/call', { callId: 'call-1' })], 'call-1')).toBe(
      'unknown',
    )
    expect(
      questionStateFrom(
        { active: [{ callId: 'call-1', state: 'open' }], settled: [] },
        [],
        'call-1',
      ),
    ).toBe('open')
    expect(questionStateFrom({ pending: true }, [], 'call-1')).toBe('continued')
    expect(questionStateFrom({ settled: [{ callId: 'call-1' }] }, [], 'call-1')).toBe('closed')
  })

  it('keeps a cold seeded fork out of the picker via its stored header', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    harness.controller.items = [{ sessionId: 'cold-fork' }]
    harness.sessionQuery.add(
      new FakeSession('cold-fork', { isSeeded: true, parentSession: 'root-session' }),
    )
    await harness.bridge.handleUpdates([callbackUpdate(1, 'sel:cold-fork')])
    expect(harness.state.state.topics['cold-fork']).toBeUndefined()
    expect(harness.telegram.sent.some((message) => message.text.includes('not found'))).toBe(true)
  })

  it('retries a lost topic creation after the next healthy poll without a restart', async () => {
    const harness = createHarness({ startPolling: true })
    let releasePoll: ((updates: never[]) => void) | undefined
    harness.telegram.getUpdates = () =>
      new Promise((resolve) => {
        releasePoll = resolve as (updates: never[]) => void
      })
    await harness.bridge.start()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Lost response')
    harness.telegram.createErrors.push(new TelegramError('unknown-creation', 'unknown'))
    await harness.topics.ensure('session-a', 'Lost response')
    expect(harness.telegram.createAttempts).toBe(1)
    expect(harness.state.state.topics['session-a']?.status).toBe('creating')
    releasePoll?.([])
    const start = Date.now()
    while (harness.telegram.createAttempts < 2 && Date.now() - start < 1000) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(harness.telegram.createAttempts).toBe(2)
    expect(harness.state.state.topics['session-a']?.status).toBe('active')
    harness.bridge.stop()
  })

  it('binds a quoted question marker to the recorded copy thread and bot', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.controller.agents.set('session-a', { id: 'session-a', session })
    harness.controller.items = [
      {
        sessionId: 'session-a',
        projections: {
          values: { userQuestions: { active: [{ callId: 'call-open', state: 'continued' }] } },
        },
      },
    ]
    const threadId = await readyTopic(harness)
    harness.state.save((state) => {
      state.questions['abcdef12'] = {
        callRef: 'abcdef12',
        callId: 'call-open',
        sessionId: 'session-a',
        threadId,
        copyId: 'abcdef',
        messageId: 5,
        questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }], multiSelect: false }],
        selections: [[]],
        state: 'open',
        createdAt: 0,
        updatedAt: 0,
      }
    })
    // A marker quoted in another thread is consumed without resolving a call.
    await harness.bridge.handleUpdates([
      messageUpdate(1, {
        text: 'answer in the wrong place',
        threadId: threadId + 1,
        chatId: harness.chatId,
        replyTo: { text: 'Pick [#abcdef12.abcdef]', threadId: threadId + 1 },
      }),
    ])
    expect(harness.userQuestions.answers).toHaveLength(0)
    expect(harness.state.state.questions['abcdef12']?.state).toBe('open')
    expect(harness.state.state.offset).toBe(2)

    // A marker quoted from a user rather than the verified bot is inert too.
    await harness.bridge.handleUpdates([
      messageUpdate(2, {
        text: 'answer from a forged quote',
        threadId,
        chatId: harness.chatId,
        replyTo: { text: 'Pick [#abcdef12.abcdef]', threadId, fromId: 901 },
      }),
    ])
    expect(harness.userQuestions.answers).toHaveLength(0)
    expect(harness.state.state.questions['abcdef12']?.state).toBe('open')

    // The genuine copy still resolves.
    await harness.bridge.handleUpdates([
      messageUpdate(3, {
        text: 'the real answer',
        threadId,
        chatId: harness.chatId,
        replyTo: { text: 'Pick [#abcdef12.abcdef]', threadId, messageId: 5 },
      }),
    ])
    expect(harness.userQuestions.answers).toHaveLength(1)
    expect(harness.state.state.questions['abcdef12']?.state).toBe('settled')
  })

  it('carries the verified callback message id into a question settlement', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.controller.agents.set('session-a', { id: 'session-a', session })
    harness.controller.items = [
      {
        sessionId: 'session-a',
        projections: {
          values: { userQuestions: { active: [{ callId: 'call-open', state: 'continued' }] } },
        },
      },
    ]
    const threadId = await readyTopic(harness)
    harness.state.save((state) => {
      state.questions['abcdef12'] = {
        callRef: 'abcdef12',
        callId: 'call-open',
        sessionId: 'session-a',
        threadId,
        copyId: 'abcdef',
        messageId: null,
        questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }], multiSelect: false }],
        selections: [[]],
        state: 'open',
        createdAt: 0,
        updatedAt: 0,
      }
    })
    await harness.bridge.handleUpdates([callbackUpdate(1, 'q:abcdef12:abcdef:0:0', { threadId })])
    expect(harness.userQuestions.answers).toHaveLength(1)
    const settlement = harness.telegram.edited.find((edit) => edit.keyboard === null)
    expect(settlement?.messageId).toBe(1)
  })

  it('inspects the exact cold session instead of a cached list row', async () => {
    const harness = createHarness()
    let inspections = 0
    const cold = new FakeSession('session-a', { events: [questionReply('call-open')] })
    harness.sessionQuery.inspectSession = async (sessionId, read) => {
      inspections += 1
      void sessionId
      return read(cold)
    }
    harness.controller.items = []
    harness.state.save((state) => {
      state.questions['ref12345'] = {
        callRef: 'ref12345',
        callId: 'call-open',
        sessionId: 'session-a',
        threadId: 3,
        copyId: 'copy12',
        messageId: 77,
        questions: [
          { id: 'q1', question: 'Continue?', options: [{ label: 'Yes' }], multiSelect: false },
        ],
        selections: [[]],
        state: 'open',
        createdAt: 0,
        updatedAt: 0,
      }
    })
    const answerLate = createAnswerLate({
      controller: harness.controller,
      sessions: harness.sessions,
      userQuestions: harness.userQuestions,
      sessionQuery: harness.sessionQuery,
    })
    // The cached list has no row; the stored log proves the call is closed.
    await expect(
      answerLate('session-a', 'call-open', { answers: [{ id: 'q1', selected: ['Yes'] }] }),
    ).resolves.toBe('closed')
    expect(inspections).toBeGreaterThan(0)
    expect(harness.userQuestions.answers).toHaveLength(0)
  })

  it('rechecks the cold session for a closure during attachment', async () => {
    const harness = createHarness()
    let inspections = 0
    harness.userQuestions.pendingCalls.set('call-open', true)
    const open = new FakeSession('session-a')
    const closed = new FakeSession('session-a', { events: [questionReply('call-open')] })
    harness.sessionQuery.inspectSession = async (_sessionId, read) => {
      inspections += 1
      return read(inspections === 1 ? open : closed)
    }
    const attached = { id: 'session-a', session: new FakeSession('session-a') }
    harness.controller.agents.set('session-a', attached)
    const answerLate = createAnswerLate({
      controller: harness.controller,
      sessions: harness.sessions,
      userQuestions: harness.userQuestions,
      sessionQuery: harness.sessionQuery,
    })
    await expect(
      answerLate('session-a', 'call-open', { answers: [{ id: 'q1', selected: ['Yes'] }] }),
    ).resolves.toBe('closed')
    expect(inspections).toBe(2)
    expect(harness.userQuestions.answers).toHaveLength(0)
  })

  it('keeps structured internal resume errors retryable', () => {
    // A structured code is authoritative; wrapped text must not reclassify it.
    expect(
      isAbsentSessionError({ code: 'gateway/internal', message: 'session preset not found' }),
    ).toBe(false)
    expect(isInvalidRequestError({ code: 'gateway/internal', message: 'Bad Request' })).toBe(false)
    expect(isAbsentSessionError({ code: 'session/not-found', message: 'session not found' })).toBe(
      true,
    )
    expect(isAbsentSessionError({ message: 'session abc was not found' })).toBe(true)
    expect(isInvalidRequestError({ code: 'request/invalid', message: 'bad' })).toBe(true)
  })

  it('closes the gate from the member count before the next lookup completes', async () => {
    const harness = createHarness()
    harness.telegram.memberCount = 3
    let lookups = 0
    harness.telegram.getChatMember = async () => {
      lookups += 1
      throw new Error('the membership lookup must not run')
    }
    await expect(harness.bridge.verifyAudience()).resolves.toBe(false)
    expect(lookups).toBe(0)
    expect(harness.state.state.deliverySuspended).toBe(true)
    await expect(harness.outbox.send(undefined, 'not sent')).rejects.toMatchObject({
      code: 'suspended',
    })
    expect(harness.telegram.sent.some((message) => message.text === 'not sent')).toBe(false)
  })

  it('answers a cold continued call from the controller projection without a pending lookup', async () => {
    const harness = createHarness()
    const cold = harness.sessionQuery.add(new FakeSession('cold-session'))
    harness.controller.items = [
      {
        sessionId: 'cold-session',
        projections: {
          values: { userQuestions: { active: [{ callId: 'call-cold', state: 'continued' }] } },
        },
      },
    ]
    harness.controller.agents.set('cold-session', { id: 'cold-session', session: cold })
    const answers: string[] = []
    const answerLate = createAnswerLate({
      controller: harness.controller,
      sessions: new FakeSessions(),
      userQuestions: {
        answer: (_agent, callId) => {
          answers.push(callId)
          return true
        },
      },
      sessionQuery: harness.sessionQuery,
    })
    const answer = { answers: [{ id: 'q1', selected: ['Yes'] }] }
    await expect(answerLate('cold-session', 'call-cold', answer)).resolves.toBe('answered')
    expect(answers).toEqual(['call-cold'])
    // An exact recorded answer in the cold log closes the call before attachment.
    cold.push(questionReply('call-cold'))
    await expect(answerLate('cold-session', 'call-cold', answer)).resolves.toBe('closed')
  })

  it('re-resolves a cold session title and running state for a selection', async () => {
    const harness = createHarness()
    harness.controller.items = [{ sessionId: 'cold-session', running: false }]
    harness.sessionQuery.add(new FakeSession('cold-session'))
    harness.titles.titles.set('cold-session', 'Cold Idle')
    await harness.bridge.handleUpdates([callbackUpdate(1, 'sel:cold-session')])
    expect(harness.telegram.topics[0]?.name).toBe('💤 Cold Idle')
    expect(harness.telegram.sent.some((message) => message.text.includes('now follows'))).toBe(true)
  })

  it('does not confirm a selection whose mapping was archived during creation', async () => {
    const harness = createHarness()
    harness.controller.items = [{ sessionId: 'cold-session' }]
    harness.sessionQuery.add(new FakeSession('cold-session'))
    harness.titles.titles.set('cold-session', 'Cold Archived')
    const original = harness.topics.ensure.bind(harness.topics)
    harness.topics.ensure = async (...args) => {
      const topic = await original(...args)
      harness.topics.archive(args[0])
      return topic
    }
    await harness.bridge.handleUpdates([callbackUpdate(1, 'sel:cold-session')])
    const texts = harness.telegram.sent.map((message) => message.text)
    expect(texts.some((text) => text.includes('now follows'))).toBe(false)
    expect(texts.some((text) => text.includes('archived'))).toBe(true)
  })

  it('opens a new stream after a quiet week even when the reused id is not lower', async () => {
    const harness = createHarness()
    harness.state.save((state) => {
      state.offset = 10
      state.lastUpdateAt = harness.clock.time - UPDATE_CURSOR_RESET_MS - 1
    })
    await harness.bridge.handleUpdates([messageUpdate(12, { fromId: 999 })])
    expect(harness.state.state.stream).toBe(1)
    expect(harness.state.state.offset).toBe(13)
  })

  it('counts every recovered outcome before receipts are evicted at the cap', async () => {
    const harness = createHarness()
    const total = 105
    const ids = Array.from({ length: total }, (_value, index) => `s-${String(index)}`)
    harness.workspace.archivedSessionIds = ids
    harness.sessionQuery.inspectSession = async (sessionId, read) =>
      read(
        new FakeSession(sessionId, {
          events: [
            event('user/message', {
              role: 'user',
              source: { kind: 'user', rpcId: `req-${sessionId}` },
            }),
          ],
        }),
      )
    harness.state.stage(
      ids.map((sessionId, index) => ({
        stream: 0,
        updateId: index + 1,
        offset: index + 2,
        kind: 'prompt' as const,
        status: 'staged' as const,
        createdAt: 0,
        text: 'recovered',
        sessionId,
        threadId: 10 + index,
        requestId: `req-${sessionId}`,
      })),
    )
    await harness.bridge.start()
    const report = harness.telegram.sent.find((message) =>
      message.text.includes('Archive reconcile'),
    )
    expect(report?.text).toContain(`${String(total)} delivered`)
  })

  it('consumes a legacy staged reply without provenance with a superseded notice', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.state.save((state) => {
      state.questions['abcdef12'] = {
        callRef: 'abcdef12',
        callId: 'call-1',
        sessionId: 'session-a',
        threadId,
        copyId: 'abcdef',
        messageId: 5,
        messageIds: [5],
        questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }], multiSelect: false }],
        selections: [[]],
        state: 'open',
        createdAt: 0,
        updatedAt: 0,
      }
      state.inbox.push({
        stream: 0,
        updateId: 1,
        offset: 2,
        kind: 'command',
        command: 'reply',
        status: 'staged',
        createdAt: 0,
        threadId,
        sessionId: 'session-a',
        args: { callRef: 'abcdef12', copyId: 'abcdef', text: 'late answer' },
      })
    })
    await harness.bridge.drain()
    expect(harness.userQuestions.answers).toHaveLength(0)
    expect(harness.telegram.sent.some((message) => message.text.includes('superseded'))).toBe(true)
  })

  it('refuses a legacy staged /start that predates addressee validation', async () => {
    const harness = createHarness({ chatId: -200, boundChatId: -100 })
    harness.state.stage([
      {
        stream: 0,
        updateId: 1,
        offset: 2,
        kind: 'command',
        command: 'start',
        status: 'staged',
        createdAt: 0,
        args: { chatId: -200 },
      },
    ])
    await harness.bridge.drain()
    expect(harness.state.state.boundChatId).toBe(-100)
    expect(harness.state.state.inbox).toEqual([])
    expect(harness.telegram.topics).toEqual([])
  })

  it('classifies a command-shaped actionable quote before the bot addressee', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const threadId = await readyTopic(harness)
    harness.state.save((state) => {
      state.questions['abcdef12'] = {
        callRef: 'abcdef12',
        callId: 'call-1',
        sessionId: 'session-a',
        threadId,
        copyId: 'ffffff',
        messageId: 5,
        messageIds: [5],
        questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }], multiSelect: false }],
        selections: [[]],
        state: 'open',
        createdAt: 0,
        updatedAt: 0,
      }
    })
    await harness.bridge.handleUpdates([
      messageUpdate(1, {
        text: '/stop@other_bot',
        threadId,
        chatId: harness.chatId,
        replyTo: { text: 'Pick [#abcdef12.abcdef]', threadId, messageId: 5 },
      }),
    ])
    expect(harness.telegram.sent.some((message) => message.text.includes('superseded'))).toBe(true)
  })

  it('derives a cold continued call from its stored question event', async () => {
    const harness = createHarness()
    const cold = harness.sessionQuery.add(
      new FakeSession('cold-session', {
        events: [event('tool/result', { result: { pending: true, callId: 'call-cold' } }, 1)],
      }),
    )
    harness.controller.agents.set('cold-session', { id: 'cold-session', session: cold })
    const answerLate = createAnswerLate({
      controller: harness.controller,
      sessions: new FakeSessions(),
      userQuestions: {
        answer: () => true,
      },
      sessionQuery: harness.sessionQuery,
    })
    await expect(
      answerLate('cold-session', 'call-cold', { answers: [{ id: 'q1', selected: ['Yes'] }] }),
    ).resolves.toBe('answered')
  })

  it('keeps a reply retryable when the cached closure predates the stored ask', async () => {
    const harness = createHarness()
    harness.controller.items = [
      {
        sessionId: 'cold-session',
        updatedAt: 100,
        projections: {
          values: { userQuestions: { active: [], settled: [{ callId: 'call-cold' }] } },
        },
      },
    ]
    const cold = harness.sessionQuery.add(
      new FakeSession('cold-session', {
        events: [event('tool/result', { result: { pending: true, callId: 'call-cold' } }, 200)],
      }),
    )
    harness.controller.agents.set('cold-session', { id: 'cold-session', session: cold })
    const answerLate = createAnswerLate({
      controller: harness.controller,
      sessions: new FakeSessions(),
      userQuestions: {
        answer: () => true,
      },
      sessionQuery: harness.sessionQuery,
    })
    await expect(
      answerLate('cold-session', 'call-cold', { answers: [{ id: 'q1', selected: ['Yes'] }] }),
    ).resolves.toBe('error')
  })

  it('keeps a failed archive reconciliation from releasing journal replay', async () => {
    const harness = createHarness()
    const threadId = await readyTopic(harness)
    harness.state.stage([
      {
        stream: 0,
        updateId: 1,
        offset: 2,
        kind: 'prompt',
        status: 'staged',
        createdAt: 0,
        text: 'gated prompt',
        sessionId: 'session-a',
        threadId,
        requestId: 'telegram-900-0-1',
      },
    ])
    let fail = true
    Object.defineProperty(harness.workspace, 'archivedSessionIds', {
      configurable: true,
      get() {
        if (fail) throw new Error('registry unavailable')
        return []
      },
    })
    await harness.bridge.start()
    expect(harness.state.state.deliverySuspended).toBe(true)
    expect(harness.state.state.inbox).toHaveLength(1)
    fail = false
    await waitForCondition(() => harness.state.isDeliveryEnabled(), 3000)
    await harness.bridge.drain()
    await waitForCondition(() => harness.controller.prompts.length === 1)
    expect(harness.state.state.inbox).toEqual([])
  })

  it('closes delivery on an unreadable membership update and advances its id', async () => {
    const harness = createHarness()
    await harness.bridge.handleUpdates([{ update_id: 1, malformed_membership: true }])
    expect(harness.state.state.deliverySuspended).toBe(true)
    expect(harness.state.state.offset).toBe(2)
  })

  it('polls from the committed cursor when active and the staging cursor when binding-only', async () => {
    const active = createHarness({ startPolling: true })
    let activeOffset: number | undefined
    active.telegram.getUpdates = (offset) => {
      activeOffset = offset
      return new Promise(() => undefined)
    }
    active.state.save((state) => {
      state.offset = 40
      state.uncommittedOffset = 90
      state.lastUpdateAt = active.clock.time
    })
    void active.bridge.start()
    await waitForCondition(() => activeOffset !== undefined)
    expect(activeOffset).toBe(40)
    active.bridge.stop()

    const bindingOnly = createHarness({
      chatId: -100,
      boundChatId: -200,
      startPolling: true,
    })
    let bindingOffset: number | undefined
    bindingOnly.telegram.getUpdates = (offset) => {
      bindingOffset = offset
      return new Promise(() => undefined)
    }
    bindingOnly.state.save((state) => {
      state.offset = 40
      state.uncommittedOffset = 90
      state.lastUpdateAt = bindingOnly.clock.time
    })
    void bindingOnly.bridge.start()
    await waitForCondition(() => bindingOffset !== undefined)
    expect(bindingOffset).toBe(90)
    bindingOnly.bridge.stop()
  })

  it('treats a lower membership id after a delivery delay as a cursor reset', async () => {
    const harness = createHarness()
    harness.state.save((state) => {
      state.offset = 500
      state.lastUpdateAt = -(UPDATE_CURSOR_RESET_MS - UPDATE_RETENTION_MS) - 1
    })
    await harness.bridge.handleUpdates([
      memberUpdate(499, {
        kind: 'chat_member',
        userId: 77,
        status: 'member',
        chatId: harness.chatId,
      }),
    ])
    expect(harness.state.state.stream).toBe(1)
    expect(harness.state.state.deliverySuspended).toBe(true)
  })

  it('routes a superseded copy and a retired record to their notices', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.controller.agents.set('session-a', { id: 'session-a', session })
    harness.titles.titles.set('session-a', 'Stale replies')
    const threadId = await readyTopic(harness, 'session-a', 'Stale replies')
    harness.state.save((state) => {
      state.questions['abcdef12'] = {
        callRef: 'abcdef12',
        callId: 'call-1',
        sessionId: 'session-a',
        threadId,
        copyId: 'ffffff',
        messageId: 5,
        questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }], multiSelect: false }],
        selections: [[]],
        state: 'open',
        createdAt: 0,
        updatedAt: 0,
      }
    })
    // The quoted copy is superseded by the recorded copy id.
    await harness.bridge.handleUpdates([
      messageUpdate(1, {
        text: 'answer to the old copy',
        threadId,
        chatId: harness.chatId,
        replyTo: { text: 'Pick [#abcdef12.abcdef]', threadId, messageId: 5 },
      }),
    ])
    expect(harness.telegram.sent.some((message) => message.text.includes('superseded'))).toBe(true)
    expect(harness.userQuestions.answers).toHaveLength(0)
    // A verified quote of the wrong message identity is stale too.
    await harness.bridge.handleUpdates([
      messageUpdate(2, {
        text: 'answer the wrong message',
        threadId,
        chatId: harness.chatId,
        replyTo: { text: 'Pick [#abcdef12.ffffff]', threadId, messageId: 4 },
      }),
    ])
    expect(harness.userQuestions.answers).toHaveLength(0)
    expect(
      harness.telegram.sent.filter((message) => message.text.includes('superseded')),
    ).toHaveLength(2)
    // A retired record still earns its closed notice instead of silence.
    harness.state.save((state) => {
      delete state.questions['abcdef12']
    })
    await harness.bridge.handleUpdates([
      messageUpdate(3, {
        text: 'late answer',
        threadId,
        chatId: harness.chatId,
        replyTo: { text: 'Pick [#abcdef12.ffffff]', threadId, messageId: 5 },
      }),
    ])
    expect(harness.telegram.sent.some((message) => message.text.includes('no longer open'))).toBe(
      true,
    )
    expect(harness.userQuestions.answers).toHaveLength(0)
  })
})

describe('new session from Telegram', () => {
  async function started(): Promise<Harness> {
    const harness = createHarness()
    await harness.bridge.start()
    return harness
  }

  /** One General-topic message containing the fragment (no thread is General). */
  function generalNotice(harness: Harness, fragment: string): { threadId?: number } | undefined {
    return harness.telegram.sent.find(
      (message) => message.threadId === undefined && message.text.includes(fragment),
    )
  }

  function topicThreadId(harness: Harness, sessionId: string): number {
    const threadId = harness.state.state.topics[sessionId]?.threadId
    if (threadId === null || threadId === undefined) throw new Error('topic is not linked')
    return threadId
  }

  function stagedNew(updateId: number, overrides: Partial<InboxEntry> = {}): InboxEntry {
    return {
      stream: 0,
      updateId,
      offset: updateId + 1,
      kind: 'command',
      command: 'new',
      addresseeValidated: true,
      status: 'staged',
      createdAt: 0,
      text: 'Build the parser',
      ...overrides,
    }
  }

  it('parses /new and keeps a multi-line idea raw', () => {
    expect(parseNewIdea('/new Build\nwith tests')?.idea).toBe('Build\nwith tests')
    expect(parseNewIdea('/new@test_bot idea')?.idea).toBe('idea')
    expect(parseNewIdea('/new@other_bot idea')?.addressee).toBe('other_bot')
    expect(parseNewIdea('/new')).toEqual({ idea: '' })
    expect(parseNewIdea('/newer idea')).toBeUndefined()
    expect(parseNewIdea('/sessions')).toBeUndefined()
  })

  it('creates, links, admits, confirms, lists, and never echoes the idea', async () => {
    const harness = await started()
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/new Build the parser\nwith tests', chatId: harness.chatId }),
    ])
    // No requested id: the create request is the bare default request.
    expect(harness.controller.createRequests).toEqual([{}])
    const created = harness.state.state.receipts.find((entry) => entry.updateId === 1)
    expect(created?.sessionId).toBe('created-1')
    expect(created?.requestId).toBe('telegram-new-900-0-1')
    expect(created?.outcome).toBe('delivered')
    expect(harness.controller.prompts).toEqual([
      {
        requestId: 'telegram-new-900-0-1',
        sessionId: 'created-1',
        text: 'Build the parser\nwith tests',
      },
    ])
    const threadId = topicThreadId(harness, 'created-1')
    // The returned identity is used verbatim for the topic's session.
    expect(harness.telegram.topics).toHaveLength(1)
    const confirmation = harness.telegram.sent.find(
      (message) => message.text === OUTCOME.newConfirmed,
    )
    expect(confirmation?.threadId).toBe(threadId)
    // The created session is an ordinary root session in the picker.
    await harness.bridge.handleUpdates([
      messageUpdate(2, { text: '/sessions', chatId: harness.chatId }),
    ])
    const panel = harness.telegram.sent.find((message) => message.keyboard !== undefined)
    expect(
      panel?.keyboard?.some((row) =>
        row.some((button) => button.callback_data === 'sel:created-1'),
      ),
    ).toBe(true)
    // A direct user message carrying the bridge's request id is the idea: no echo.
    const session = harness.sessions.get('created-1')
    session?.push(userPrompt('Build the parser', 5, { rpcId: 'telegram-new-900-0-1' }))
    const ideaEvent = session?.snapshotEvents().at(-1)
    if (session !== undefined && ideaEvent !== undefined)
      harness.observer.observe(session, ideaEvent)
    expect(harness.telegram.sent.some((message) => message.text.includes('You:'))).toBe(false)
  })

  it('answers an empty /new with one usage notice and creates nothing', async () => {
    const harness = await started()
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/new   ', chatId: harness.chatId }),
    ])
    expect(harness.controller.createRequests).toEqual([])
    expect(generalNotice(harness, OUTCOME.newUsage)).toBeDefined()
    expect(harness.telegram.topics).toEqual([])
  })

  it('refuses /new inside a session topic and points at the General topic', async () => {
    const harness = await started()
    const threadId = await readyTopic(harness)
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/new Build the parser', threadId, chatId: harness.chatId }),
    ])
    expect(harness.controller.createRequests).toEqual([])
    expect(harness.telegram.lastTo(threadId)?.text).toBe(OUTCOME.newGeneralOnly)
    expect(harness.controller.prompts).toEqual([])
  })

  it('refuses honestly when the host has no sessionController.create', async () => {
    const harness = await started()
    harness.controller.create = undefined
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/new Build the parser', chatId: harness.chatId }),
    ])
    expect(harness.telegram.topics).toEqual([])
    expect(generalNotice(harness, 'sessionController.create')).toBeDefined()
    expect(harness.controller.prompts).toEqual([])
  })

  it('records a definite create rejection as failed and settles with one notice', async () => {
    const harness = await started()
    harness.controller.createErrors.push(new Error('invalid request'))
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/new Build the parser', chatId: harness.chatId }),
    ])
    expect(harness.controller.createRequests).toHaveLength(1)
    expect(generalNotice(harness, OUTCOME.newCreateFailed)).toBeDefined()
    expect(harness.telegram.topics).toEqual([])
    expect(harness.controller.prompts).toEqual([])
    expect(harness.state.state.receipts.find((entry) => entry.updateId === 1)?.outcome).toBe(
      'skipped',
    )
  })

  it('treats a create whose response was lost after remote success as terminal', async () => {
    const harness = await started()
    harness.controller.loseCreateResponse = 1
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/new Build the parser', chatId: harness.chatId }),
    ])
    // The Host created a session the bridge never saw; nothing else happened.
    expect(harness.controller.createRequests).toHaveLength(1)
    expect(harness.sessions.get('created-1')).toBeDefined()
    expect(harness.telegram.topics).toEqual([])
    expect(harness.controller.prompts).toEqual([])
    expect(generalNotice(harness, OUTCOME.newCreateRecovery)).toBeDefined()
    await harness.bridge.drain()
    await harness.topics.runRecordedRetries()
    expect(harness.controller.createRequests).toHaveLength(1)
  })

  it('treats a restored attempted create as terminal without a second create', async () => {
    const first = createHarness()
    await first.bridge.start()
    first.state.stage([stagedNew(5, { args: { creation: 'attempted' } })])
    first.bridge.stop()
    const raw = JSON.parse(readFileSync(first.path, 'utf8')) as Record<string, unknown>
    const second = createHarness({ rawState: raw })
    await second.bridge.start()
    expect(second.controller.createRequests).toEqual([])
    expect(second.telegram.topics).toEqual([])
    expect(generalNotice(second, OUTCOME.newCreateRecovery)).toBeDefined()
    expect(second.state.state.inbox).toEqual([])
    // The terminal state is durable: another restart still creates nothing.
    const third = createHarness({ rawState: JSON.parse(readFileSync(second.path, 'utf8')) })
    await third.bridge.start()
    expect(third.controller.createRequests).toEqual([])
  })

  it('stops before topic and prompt when the returned identity cannot persist', async () => {
    const harness = await started()
    harness.controller.onCreate = () => {
      mkdirSync(`${harness.path}.tmp`)
    }
    try {
      await harness.bridge.handleUpdates([
        messageUpdate(1, { text: '/new Build the parser', chatId: harness.chatId }),
      ])
    } finally {
      rmdirSync(`${harness.path}.tmp`)
    }
    expect(harness.controller.createRequests).toHaveLength(1)
    expect(harness.telegram.topics).toEqual([])
    expect(harness.controller.prompts).toEqual([])
    // The retry cannot know the returned id: it becomes terminal recovery.
    await harness.bridge.drain()
    expect(harness.controller.createRequests).toHaveLength(1)
    expect(harness.telegram.topics).toEqual([])
    expect(harness.controller.prompts).toEqual([])
    expect(generalNotice(harness, OUTCOME.newCreateRecovery)).toBeDefined()
  })

  it('keeps the created session when the topic fails definitely', async () => {
    const harness = await started()
    harness.telegram.createErrors.push(new TelegramError('bad-request', 'topic rejected'))
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/new Build the parser', chatId: harness.chatId }),
    ])
    expect(harness.controller.createRequests).toHaveLength(1)
    expect(harness.controller.prompts).toEqual([])
    expect(harness.state.state.topics['created-1']?.status).toBe('failed')
    await waitForCondition(() =>
      harness.telegram.sent.some((message) => message.text.includes('Topic creation for')),
    )
    const notice = harness.telegram.sent.find((message) =>
      message.text.includes('Topic creation for'),
    )
    expect(notice?.threadId).toBeUndefined()
    expect(harness.telegram.sent.some((message) => message.text === OUTCOME.newConfirmed)).toBe(
      false,
    )
    await harness.topics.runRecordedRetries()
    expect(harness.telegram.createAttempts).toBe(1)
  })

  it('never retries a /new topic whose response was lost after remote success', async () => {
    const harness = await started()
    harness.telegram.createLostResponseErrors.push(
      new TelegramError('unknown-creation', 'response lost'),
    )
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/new Build the parser', chatId: harness.chatId }),
    ])
    expect(harness.telegram.createAttempts).toBe(1)
    // Telegram holds the topic the bridge never linked.
    expect(harness.telegram.topics).toHaveLength(1)
    expect(harness.state.state.topics['created-1']?.status).toBe('failed')
    expect(harness.state.state.topics['created-1']?.lastAttempt).toBe('unknown')
    expect(harness.controller.prompts).toEqual([])
    expect(generalNotice(harness, OUTCOME.newTopicRecovery)).toBeDefined()
    expect(
      harness.telegram.sent.some((message) => message.text.includes('Topic creation for')),
    ).toBe(false)
    await harness.bridge.drain()
    await harness.topics.runRecordedRetries()
    expect(harness.telegram.createAttempts).toBe(1)
  })

  it('replays a recorded /new identity and admits the idea once', async () => {
    const harness = await started()
    harness.sessions.add(new FakeSession('created-7'))
    harness.controller.items.push({ sessionId: 'created-7' })
    harness.state.stage([
      stagedNew(7, {
        sessionId: 'created-7',
        requestId: 'telegram-new-900-0-7',
        args: { creation: 'created' },
      }),
    ])
    await harness.bridge.drain()
    expect(harness.controller.createRequests).toEqual([])
    expect(harness.controller.prompts).toEqual([
      { requestId: 'telegram-new-900-0-7', sessionId: 'created-7', text: 'Build the parser' },
    ])
    const threadId = topicThreadId(harness, 'created-7')
    expect(
      harness.telegram.sent.filter(
        (message) => message.text === OUTCOME.newConfirmed && message.threadId === threadId,
      ),
    ).toHaveLength(1)
    expect(harness.state.state.inbox).toEqual([])
  })

  it('treats a recorded /new whose stored session is missing as terminal', async () => {
    const harness = await started()
    harness.sessionQuery.missing.add('ghost-session')
    harness.state.stage([
      stagedNew(7, {
        sessionId: 'ghost-session',
        requestId: 'telegram-new-900-0-7',
        args: { creation: 'created' },
      }),
    ])
    await harness.bridge.drain()
    expect(harness.controller.prompts).toEqual([])
    expect(generalNotice(harness, OUTCOME.newMissing)).toBeDefined()
    expect(harness.state.state.receipts.find((entry) => entry.updateId === 7)?.outcome).toBe(
      'skipped',
    )
  })

  it('replays after admission without prompting again and sends the confirmation once', async () => {
    const harness = await started()
    harness.sessions.add(
      new FakeSession('created-7', {
        events: [userPrompt('Build the parser', 5, { rpcId: 'telegram-new-900-0-7' })],
      }),
    )
    harness.controller.items.push({ sessionId: 'created-7' })
    await harness.topics.ensure('created-7', 'Created')
    const threadId = topicThreadId(harness, 'created-7')
    harness.state.stage([
      stagedNew(7, {
        sessionId: 'created-7',
        requestId: 'telegram-new-900-0-7',
        args: { creation: 'created' },
      }),
    ])
    await harness.bridge.drain()
    expect(harness.controller.prompts).toEqual([])
    expect(
      harness.telegram.sent.filter(
        (message) => message.text === OUTCOME.newConfirmed && message.threadId === threadId,
      ),
    ).toHaveLength(1)
    expect(harness.state.state.inbox).toEqual([])
  })

  it('does not settle a visible request id whose flush resolves false', async () => {
    const harness = await started()
    harness.sessions.add(
      new FakeSession('created-7', {
        events: [userPrompt('Build the parser', 5, { rpcId: 'telegram-new-900-0-7' })],
      }),
    )
    harness.controller.items.push({ sessionId: 'created-7' })
    await harness.topics.ensure('created-7', 'Created')
    harness.state.stage([
      stagedNew(7, {
        sessionId: 'created-7',
        requestId: 'telegram-new-900-0-7',
        args: { creation: 'created' },
      }),
    ])
    harness.sessions.flushResult = false
    await harness.bridge.drain()
    expect(harness.state.state.inbox.some((entry) => entry.updateId === 7)).toBe(true)
    expect(harness.controller.prompts).toEqual([])
    expect(harness.telegram.sent.some((message) => message.text === OUTCOME.newConfirmed)).toBe(
      false,
    )
    harness.sessions.flushResult = true
    await harness.bridge.drain()
    expect(harness.state.state.inbox).toEqual([])
    expect(
      harness.telegram.sent.filter((message) => message.text === OUTCOME.newConfirmed),
    ).toHaveLength(1)
  })

  it('sends the missing confirmation once after a crash before the claim', async () => {
    const harness = await started()
    harness.sessions.add(
      new FakeSession('created-7', {
        events: [userPrompt('Build the parser', 5, { rpcId: 'telegram-new-900-0-7' })],
      }),
    )
    harness.controller.items.push({ sessionId: 'created-7' })
    await harness.topics.ensure('created-7', 'Created')
    harness.state.stage([
      stagedNew(7, {
        sessionId: 'created-7',
        requestId: 'telegram-new-900-0-7',
        args: { creation: 'created', admission: 'delivered' },
      }),
    ])
    await harness.bridge.drain()
    expect(harness.controller.prompts).toEqual([])
    expect(
      harness.telegram.sent.filter((message) => message.text === OUTCOME.newConfirmed),
    ).toHaveLength(1)
    expect(harness.state.state.inbox).toEqual([])
    await harness.bridge.drain()
    expect(
      harness.telegram.sent.filter((message) => message.text === OUTCOME.newConfirmed),
    ).toHaveLength(1)
  })

  it('never resends a confirmation that was claimed before a crash', async () => {
    const harness = await started()
    harness.sessions.add(new FakeSession('created-7'))
    harness.controller.items.push({ sessionId: 'created-7' })
    await harness.topics.ensure('created-7', 'Created')
    harness.state.stage([
      stagedNew(7, {
        sessionId: 'created-7',
        requestId: 'telegram-new-900-0-7',
        args: { creation: 'created', admission: 'delivered', confirmation: 'claimed' },
      }),
    ])
    await harness.bridge.drain()
    expect(harness.telegram.sent.some((message) => message.text === OUTCOME.newConfirmed)).toBe(
      false,
    )
    const receipt = harness.state.state.receipts.find((entry) => entry.updateId === 7)
    expect(receipt?.outcome).toBe('delivered')
    expect(receipt?.args?.confirmation).toBe('unknown')
    expect(harness.state.state.inbox).toEqual([])
  })

  it('falls back to General when the new topic mapping disappears before the confirmation', async () => {
    const harness = await started()
    harness.sessions.add(new FakeSession('created-7'))
    harness.controller.items.push({ sessionId: 'created-7' })
    await harness.topics.ensure('created-7', 'Created')
    const threadId = topicThreadId(harness, 'created-7')
    harness.state.stage([
      stagedNew(7, {
        sessionId: 'created-7',
        requestId: 'telegram-new-900-0-7',
        args: { creation: 'created' },
      }),
    ])
    const flush = harness.sessions.flush.bind(harness.sessions)
    harness.sessions.flush = async (session) => {
      const result = await flush(session)
      // The mapping vanishes after the idea flush but before the confirmation.
      harness.workspace.archivedSessionIds = ['created-7']
      return result
    }
    await harness.bridge.drain()
    expect(
      harness.telegram.sent.some(
        (message) => message.text === OUTCOME.newConfirmed && message.threadId === undefined,
      ),
    ).toBe(true)
    expect(
      harness.telegram.sent.some(
        (message) => message.text === OUTCOME.newConfirmed && message.threadId === threadId,
      ),
    ).toBe(false)
    expect(harness.state.state.inbox).toEqual([])
  })

  it('records an unknown confirmation outcome and never resends it', async () => {
    const harness = await started()
    harness.telegram.sendErrors.push(networkError())
    await harness.bridge.handleUpdates([
      messageUpdate(1, { text: '/new Build the parser', chatId: harness.chatId }),
    ])
    expect(harness.controller.prompts).toHaveLength(1)
    const receipt = harness.state.state.receipts.find((entry) => entry.updateId === 1)
    expect(receipt?.outcome).toBe('delivered')
    expect(receipt?.args?.confirmation).toBe('unknown')
    expect(harness.state.state.inbox).toEqual([])
    await harness.bridge.drain()
    expect(harness.telegram.sent.some((message) => message.text === OUTCOME.newConfirmed)).toBe(
      false,
    )
  })

  it('reports a flushed /new idea as delivered across a group change, never re-admitting', async () => {
    const harness = createHarness({ chatId: -200, boundChatId: -100 })
    harness.sessions.add(
      new FakeSession('old-session', {
        events: [userPrompt('old idea', 5, { rpcId: 'telegram-new-900-0-7' })],
      }),
    )
    harness.controller.items.push({ sessionId: 'old-session' })
    await harness.bridge.start()
    harness.state.stage([
      stagedNew(7, {
        sessionId: 'old-session',
        requestId: 'telegram-new-900-0-7',
        args: { creation: 'created', admission: 'delivered' },
      }),
    ])
    await harness.bridge.handleUpdates([
      messageUpdate(8, { text: '/start', chatId: harness.chatId }),
    ])
    expect(harness.state.state.boundChatId).toBe(-200)
    expect(harness.controller.prompts).toEqual([])
    expect(
      harness.telegram.sent.some((message) => message.text.includes('Delivered: 1, skipped: 0')),
    ).toBe(true)
    expect(harness.state.state.inbox).toEqual([])
  })

  it('settles a flushed /new idea from its receipt when the instance changes', async () => {
    const raw = {
      version: 1,
      botId: 900,
      ownerId: 42,
      instanceId: 'instance-b',
      boundChatId: -100,
      boundAt: 1,
      stream: 0,
      offset: 5,
      uncommittedOffset: 8,
      topics: {},
      questions: {},
      receipts: [],
      inbox: [
        stagedNew(7, {
          sessionId: 'old-session',
          requestId: 'telegram-new-900-0-7',
          args: { creation: 'created', admission: 'delivered' },
        }),
      ],
      deliverySuspended: false,
    }
    const harness = createHarness({ rawState: raw })
    harness.sessions.add(
      new FakeSession('old-session', {
        events: [userPrompt('old idea', 5, { rpcId: 'telegram-new-900-0-7' })],
      }),
    )
    harness.controller.items.push({ sessionId: 'old-session' })
    await harness.bridge.start()
    expect(harness.state.state.inbox).toEqual([])
    expect(harness.state.state.pendingRebindReport).toEqual({ delivered: 1, skipped: 0 })
    expect(harness.controller.prompts).toEqual([])
    // `/start` names the configured instance and reports the settled outcome once.
    await harness.bridge.handleUpdates([
      messageUpdate(9, { text: '/start', chatId: harness.chatId }),
    ])
    expect(harness.state.state.instanceId).toBe('instance-a')
    expect(
      harness.telegram.sent.some((message) => message.text.includes('Delivered: 1, skipped: 0')),
    ).toBe(true)
    expect(harness.controller.prompts).toEqual([])
  })

  it('reconciles an archived prompt-bearing /new from its durable receipt', async () => {
    const harness = await started()
    harness.workspace.archivedSessionIds = ['created-7']
    harness.sessions.add(
      new FakeSession('created-7', {
        events: [userPrompt('Build the parser', 5, { rpcId: 'telegram-new-900-0-7' })],
      }),
    )
    harness.controller.items.push({ sessionId: 'created-7' })
    harness.state.stage([
      stagedNew(7, {
        sessionId: 'created-7',
        requestId: 'telegram-new-900-0-7',
        args: { creation: 'created', admission: 'delivered' },
      }),
    ])
    await harness.bridge.drain()
    const receipt = harness.state.state.receipts.find((entry) => entry.updateId === 7)
    expect(receipt?.outcome).toBe('delivered')
    expect(harness.controller.prompts).toEqual([])
  })
})
