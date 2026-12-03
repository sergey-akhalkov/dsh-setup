import { mkdirSync, rmdirSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { stripTelegramHtml } from '../src/host/format.js'
import { Outbox, TRIM_MARKER } from '../src/host/outbox.js'
import { renderPanel } from '../src/host/router.js'
import { SessionObserver } from '../src/host/session-observer.js'
import { ownerPromptMessageOf } from '../src/host/surfaces.js'
import { TelegramClient, TelegramError } from '../src/host/telegram-client.js'
import { displayTitle } from '../src/host/title.js'
import { TOPIC_NAME_LIMIT, topicName } from '../src/host/topics.js'
import {
  assistant,
  createHarness,
  event,
  type FakeClock,
  FakeSession,
  type Harness,
  networkError,
  questionReply,
  threadMissingError,
  turnEnd,
  turnStart,
  userPrompt,
} from './support/fakes.js'

describe('topic naming', () => {
  it('reserves room for the state marker and truncates at the Telegram limit', () => {
    const long = topicName('x'.repeat(500), 'working')
    expect([...long].length).toBe(TOPIC_NAME_LIMIT)
    expect(long.startsWith('⏳ ')).toBe(true)
    const above = topicName('y'.repeat(TOPIC_NAME_LIMIT), 'archived')
    expect([...above].length).toBe(TOPIC_NAME_LIMIT)
    expect(above.startsWith('📦 ')).toBe(true)
    expect(topicName('   ', 'idle')).toBe('💤 Untitled')
    expect(topicName('Session abc12345', 'idle')).toBe('💤 Untitled')
  })
})

describe('session titles', () => {
  it('never exposes a raw session-id fragment as the title', () => {
    expect(displayTitle(undefined)).toBe('Untitled')
    expect(displayTitle('')).toBe('Untitled')
    expect(displayTitle('   ')).toBe('Untitled')
    expect(displayTitle('Session ')).toBe('Untitled')
    expect(displayTitle('Session abc12345')).toBe('Untitled')
    expect(displayTitle('Session timeout investigation')).toBe('Session timeout investigation')
    expect(displayTitle('Release notes')).toBe('Release notes')
  })

  it('renders an untitled panel row without the id fragment', () => {
    const panel = renderPanel([
      {
        sessionId: 'session-abcdef12',
        title: 'Untitled',
        archived: false,
        running: false,
        needsTopicRetry: false,
      },
    ])
    expect(panel.text).toContain('Untitled')
    expect(panel.text).not.toContain('abcdef12')
  })

  it('keeps ordinary two-word Session titles and matches the identity fragment', () => {
    expect(displayTitle('Session timeout')).toBe('Session timeout')
    expect(displayTitle('Session management')).toBe('Session management')
    expect(displayTitle('Session timeout investigation')).toBe('Session timeout investigation')
    const sessionId = 'abc12345-1111-2222-3333-444455556666'
    expect(displayTitle('Session abc12345', sessionId)).toBe('Untitled')
    expect(displayTitle('Session timeout', sessionId)).toBe('Session timeout')
  })

  it('creates and renames a topic with an ordinary two-word Session title', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Session timeout')
    session.push(turnStart(1), assistant(1, 'first answer'))
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topics[0]?.name).toBe('⏳ Session timeout')
    expect(harness.state.state.topics['session-a']?.title).toBe('Session timeout')
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('💤 Session timeout')
  })

  it('renames an untitled topic when the host supplies a title on the next event', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    const first = assistant(1, 'first content')
    session.push(turnStart(1), first)
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, first)
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topics[0]?.name).toBe('⏳ Untitled')
    harness.titles.titles.set('session-a', 'Real title')
    harness.observer.observe(session, event('step/start', { turn: 1 }))
    await harness.observer.idle()
    expect(harness.state.state.topics['session-a']?.title).toBe('Real title')
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('⏳ Real title')
  })

  it('renames a working topic when the title changes, and never an archived one', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'First title')
    const first = assistant(1, 'first content')
    session.push(turnStart(1), first)
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, first)
    await harness.observer.idle()
    await harness.outbox.idle()
    harness.titles.titles.set('session-a', 'Second title')
    harness.observer.observe(session, event('step/start', { turn: 1 }))
    await harness.observer.idle()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('⏳ Second title')

    harness.observer.archive('session-a')
    await harness.observer.idle()
    await harness.outbox.idle()
    harness.titles.titles.set('session-a', 'After archive')
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.state.state.topics['session-a']?.title).not.toBe('After archive')
    expect(harness.telegram.topicEdits.some((edit) => edit.name.includes('After archive'))).toBe(
      false,
    )
  })

  it('uses Untitled in the error label for an untitled session', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.observer.observeAgentError({ session }, 1, new Error('boom'))
    await harness.observer.idle()
    await waitFor(() => harness.telegram.sent.length === 1)
    expect(harness.telegram.sent.at(-1)?.text).toContain('Session error (Untitled)')
    expect(harness.telegram.sent.at(-1)?.text).not.toContain('session-')
  })
})

describe('session observation and topics', () => {
  it('creates one topic for a root session and stays silent for a subagent', async () => {
    const harness = createHarness()
    const root = harness.sessions.add(new FakeSession('session-a'))
    const child = harness.sessions.add(new FakeSession('session-child', { origin: 'subagent' }))
    harness.titles.titles.set('session-a', 'Fix the parser')
    const message = assistant(1, 'working on it')
    root.push(turnStart(1), message)
    harness.observer.observe(root, turnStart(1))
    harness.observer.observe(root, message)
    harness.observer.observe(child, turnStart(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topics).toHaveLength(1)
    expect(harness.telegram.topics[0]?.name).toBe('⏳ Fix the parser')
    expect(harness.state.state.topics['session-a']?.status).toBe('active')
    expect(harness.state.state.topics['session-child']).toBeUndefined()
  })

  it('splits an oversized streamed message into ordered messages and renames the topic quietly', async () => {
    const harness = createHarness({ maxTextChars: 100 })
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Long task')
    session
      .push(turnStart(1))
      .push(assistant(1, 'r'.repeat(300)))
      .push(turnEnd(1))
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    await harness.outbox.idle()
    const sent = harness.telegram.sent
    expect(sent).toHaveLength(3)
    expect(sent.every((message) => message.parseMode === 'HTML')).toBe(true)
    expect(sent.some((message) => message.text.includes(TRIM_MARKER))).toBe(false)
    expect(sent.map((message) => stripTelegramHtml(message.text)).join('')).toBe('r'.repeat(300))
    expect(sent.every((message) => stripTelegramHtml(message.text).length <= 100)).toBe(true)
    expect(sent.every((message) => message.threadId === harness.telegram.topics[0]?.threadId)).toBe(
      true,
    )
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('💤 Long task')
  })

  it('formats streamed assistant text and turn completions as HTML', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Formatted')
    session.push(turnStart(1)).push(assistant(1, '**streamed**'))
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    expect(harness.telegram.sent.at(-1)?.parseMode).toBe('HTML')
    expect(harness.telegram.sent.at(-1)?.text).toBe('<b>streamed</b>')
  })

  it('correlates a paired agent error and turn-end error into one message', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Named session')
    const agent = { id: 'session-a', session }
    session.push(turnStart(1))
    harness.observer.observe(session, turnStart(1))
    harness.observer.observeAgentError(agent, 1, new Error('paired boom'))
    session.push(turnEnd(1, 'error', { message: 'paired boom' }))
    harness.observer.observe(session, turnEnd(1, 'error', { message: 'paired boom' }))
    await harness.observer.idle()
    await waitFor(() => harness.telegram.sent.length === 1)
    expect(harness.telegram.sent).toHaveLength(1)
    expect(harness.telegram.sent[0]?.text).toContain('paired boom')
    expect(harness.telegram.sent[0]?.text).toContain('Named session')

    harness.observer.observeAgentError(agent, 2, new Error('standalone'))
    await harness.observer.idle()
    expect(harness.telegram.sent).toHaveLength(2)
    expect(harness.telegram.sent[1]?.text).toContain('standalone')
    expect(harness.telegram.sent[1]?.text).toContain('Named session')

    // A paired notice whose dispatch finds an inactive mapping is retained as one
    // plain message and delivered once when the mapping recovers.
    const threadId = harness.state.state.topics['session-a']?.threadId ?? 0
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = harness.telegram.sendMessage.bind(harness.telegram)
    let attempts = 0
    harness.telegram.sendMessage = async (...args) => {
      attempts += 1
      if (attempts === 1) await gate
      return send(...args)
    }
    const blocker = harness.outbox.send(threadId, 'blocker')
    await waitFor(() => attempts === 1)
    const sendResolved = vi.spyOn(harness.outbox, 'sendResolved')
    harness.observer.observeAgentError(agent, 3, new Error('deferred boom'))
    await waitFor(() => sendResolved.mock.calls.length > 0)
    // The mapping stops being active while the notice waits for its slot.
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record !== undefined) record.status = 'failed'
    })
    session.push(turnEnd(3, 'error', { message: 'deferred boom' }))
    harness.observer.observe(session, turnEnd(3, 'error', { message: 'deferred boom' }))
    release?.()
    await blocker
    await harness.observer.idle()
    await harness.outbox.idle()
    // The paired turn end must not send a second notice while the first is retained.
    expect(harness.telegram.sent.filter((sent) => sent.text.includes('deferred boom'))).toEqual([])
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record === undefined) return
      record.status = 'active'
      record.threadId = threadId
    })
    harness.observer.flushCompletion('session-a', threadId)
    await harness.outbox.idle()
    const deferred = harness.telegram.sent.filter((sent) => sent.text.includes('deferred boom'))
    expect(deferred).toHaveLength(1)
    expect(deferred[0]?.parseMode).toBeUndefined()
    expect(deferred[0]?.threadId).toBe(threadId)
    sendResolved.mockRestore()
  })

  it('streams each assistant message and suppresses the duplicate completion', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Final text')
    session
      .push(turnStart(1))
      .push(assistant(1, 'first draft', 15))
      .push(assistant(1, 'final answer', 25))
      .push(turnEnd(1))
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    const drafts = harness.telegram.sent.filter((message) => message.text.includes('first draft'))
    const finals = harness.telegram.sent.filter((message) => message.text.includes('final answer'))
    expect(drafts).toHaveLength(1)
    expect(finals).toHaveLength(1)
  })

  it('sends an error notice for a turn-end error with no agent/error event', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Solo error')
    session.push(turnStart(1)).push(turnEnd(1, 'error', { message: 'turn-end only' }))
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    await waitFor(() => harness.telegram.sent.length === 1)
    expect(harness.telegram.sent).toHaveLength(1)
    expect(harness.telegram.sent[0]?.text).toContain('turn-end only')
    expect(harness.telegram.sent[0]?.text).toContain('Solo error')
  })

  it('trims an error notice into one message instead of splitting it', async () => {
    const harness = createHarness({ maxTextChars: 40 })
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Long error')
    session.push(turnStart(1), turnEnd(1, 'error', { message: 'x'.repeat(200) }))
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    await harness.outbox.idle()
    const notices = harness.telegram.sent.filter((sent) => sent.text.includes('Session error'))
    expect(notices).toHaveLength(1)
    expect(notices[0]?.text.endsWith(TRIM_MARKER)).toBe(true)
    expect([...(notices[0]?.text ?? '')].length).toBeLessThanOrEqual(40)
  })

  it('records an accepted prefix so the completion never resends it', async () => {
    const harness = createHarness({ maxTextChars: 20 })
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Prefix')
    await harness.topics.ensure('session-a', 'Prefix')
    const original = harness.telegram.sendMessage.bind(harness.telegram)
    let calls = 0
    harness.telegram.sendMessage = (...args) => {
      calls += 1
      return calls === 2 ? Promise.reject(networkError()) : original(...args)
    }
    const message = assistant(1, 'alpha '.repeat(10))
    session.push(turnStart(1), message)
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, message)
    await harness.observer.idle()
    await harness.outbox.idle()
    // The first part was accepted; the second part failed.
    expect(harness.telegram.sent).toHaveLength(1)
    expect(harness.warnings.some((line) => line.includes('accepted part'))).toBe(true)
    session.push(turnEnd(1))
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    // The completion must not repeat the accepted prefix.
    expect(harness.telegram.sent).toHaveLength(1)
  })

  it('stops typing at turn-end arrival and drops the queued typing action', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Typing end')
    const record = await harness.topics.ensure('session-a', 'Typing end')
    const threadId = record?.threadId ?? 0
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = harness.telegram.sendMessage.bind(harness.telegram)
    let attempts = 0
    harness.telegram.sendMessage = async (...args) => {
      attempts += 1
      if (attempts === 1) await gate
      return send(...args)
    }
    const message = assistant(1, 'held text')
    session.push(turnStart(1), message)
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, message)
    await waitFor(() => attempts === 1)
    // Queue one more typing action behind the held send.
    harness.outbox.startTyping(threadId, 'session-a')
    const actions = harness.telegram.actions.length
    session.push(turnEnd(1))
    harness.observer.observe(session, turnEnd(1))
    release?.()
    await harness.observer.idle()
    await harness.outbox.idle()
    // The pending typing job rechecked the ended turn and skipped.
    expect(harness.telegram.actions.length).toBe(actions)
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('💤 Typing end')
  })

  it('creates the topic on turn start but not on a session start, title, or step start', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Early topic')
    harness.observer.observe(session, event('user/message', { role: 'user' }))
    harness.observer.observe(session, event('step/start', { turn: 1 }))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topics).toEqual([])
    expect(harness.telegram.createAttempts).toBe(0)
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topics).toHaveLength(1)
    expect(harness.telegram.topics[0]?.name).toBe('⏳ Early topic')
    expect(harness.state.state.topics['session-a']?.status).toBe('active')
    // The working marker is a rename/typing only: the topic gets no empty message.
    expect(harness.telegram.sent).toEqual([])
  })

  it('starts no typing when the session is archived while turn-start creation is pending', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Archive race')
    let release: ((value: { message_thread_id: number; name: string }) => void) | undefined
    harness.telegram.createForumTopic = () =>
      new Promise((resolve) => {
        release = resolve
      })
    harness.observer.observe(session, turnStart(1))
    await waitFor(() => release !== undefined)
    harness.observer.archive('session-a')
    release?.({ message_thread_id: 7, name: 'late topic' })
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.actions).toEqual([])
    expect(harness.state.state.topics['session-a']?.archived).toBe(true)
  })

  it('refuses the first text when delivery closes while its creation is pending', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Suspended creation')
    let release: ((value: { message_thread_id: number; name: string }) => void) | undefined
    harness.telegram.createForumTopic = () =>
      new Promise((resolve) => {
        release = resolve
      })
    const sendResolved = vi.spyOn(harness.outbox, 'sendResolved')
    const message = assistant(1, 'arrived before the close')
    harness.observer.observe(session, message)
    await waitFor(() => release !== undefined)
    harness.state.setAudience(false, 'suspended')
    release?.({ message_thread_id: 7, name: 'late topic' })
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(sendResolved).not.toHaveBeenCalled()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.warnings.some((line) => line.includes('suspended'))).toBe(true)
  })

  it('sends nothing when the same text was refused during its creation', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Repeated refusal')
    let release: ((value: { message_thread_id: number; name: string }) => void) | undefined
    harness.telegram.createForumTopic = () =>
      new Promise((resolve) => {
        release = resolve
      })
    const sendResolved = vi.spyOn(harness.outbox, 'sendResolved')
    const message = assistant(1, 'refused twice', 15)
    harness.observer.observe(session, message)
    await waitFor(() => release !== undefined)
    harness.state.setAudience(false, 'suspended')
    harness.observer.observe(session, message)
    harness.state.setAudience(true)
    release?.({ message_thread_id: 7, name: 'late topic' })
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(sendResolved).not.toHaveBeenCalled()
    expect(harness.telegram.sent).toEqual([])
  })

  it('sends nothing when the session is archived while first-text creation is pending', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Archived mid-creation')
    let release: ((value: { message_thread_id: number; name: string }) => void) | undefined
    harness.telegram.createForumTopic = () =>
      new Promise((resolve) => {
        release = resolve
      })
    const sendResolved = vi.spyOn(harness.outbox, 'sendResolved')
    const message = assistant(1, 'archived while creating')
    harness.observer.observe(session, message)
    await waitFor(() => release !== undefined)
    harness.observer.archive('session-a')
    release?.({ message_thread_id: 7, name: 'late topic' })
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(sendResolved).not.toHaveBeenCalled()
    expect(harness.telegram.sent).toEqual([])
  })

  it('starts typing on first-text activation for a turn that started while suspended', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Suspended turn')
    harness.state.setAudience(false, 'suspended')
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    expect(harness.telegram.topics).toEqual([])
    harness.state.setAudience(true)
    const message = assistant(1, 'first text after resume')
    harness.observer.observe(session, message)
    await harness.observer.idle()
    await harness.outbox.idle()
    const record = harness.state.state.topics['session-a']
    expect(record?.status).toBe('active')
    expect(harness.telegram.actions.some((action) => action.threadId === record?.threadId)).toBe(
      true,
    )
  })

  it('creates exactly one topic and sends when the first assistant text arrives', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'First message')
    const message = assistant(1, 'the first content')
    // No turn start observed: the first content alone creates the topic.
    session.push(message)
    harness.observer.observe(session, message)
    await harness.observer.idle()
    await harness.outbox.idle()
    const record = harness.state.state.topics['session-a']
    expect(harness.telegram.topics).toHaveLength(1)
    expect(harness.telegram.topics[0]?.name).toBe('⏳ First message')
    expect(record?.status).toBe('active')
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['the first content'])
    expect(harness.telegram.sent[0]?.threadId).toBe(record?.threadId)
  })

  it('reuses an existing topic and never recreates it for its first message', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Reused')
    const record = await harness.topics.ensure('session-a', 'Reused')
    const attempts = harness.telegram.createAttempts
    const message = assistant(1, 'reused topic text')
    session.push(turnStart(1), message)
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, message)
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.createAttempts).toBe(attempts)
    expect(harness.telegram.topics).toHaveLength(1)
    expect(harness.telegram.sent.map((sent) => [sent.text, sent.threadId])).toEqual([
      ['reused topic text', record?.threadId],
    ])
  })

  it('archives a topic with a marker and stops routing in that topic', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Old task')
    await harness.topics.ensure('session-a', 'Old task')
    harness.observer.archive('session-a')
    await harness.outbox.idle()
    expect(harness.state.state.topics['session-a']?.archived).toBe(true)
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('📦 Old task')
    const threadId = harness.state.state.topics['session-a']?.threadId ?? 0
    await harness.bridge.handleUpdates([
      {
        update_id: 1,
        message: {
          message_id: 1,
          chat: { id: harness.chatId },
          from: { id: harness.ownerId },
          text: 'late prompt',
          message_thread_id: threadId,
        },
      },
    ])
    expect(harness.telegram.sent.some((message) => message.text === 'late prompt')).toBe(false)
    expect(harness.controller.prompts).toHaveLength(0)
  })

  it('retries an unknown creation once, then asks the owner and marks the topic failed', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Retry me')
    harness.telegram.createErrors.push(new TelegramError('unknown-creation', 'unknown'))
    await harness.topics.ensure('session-a', 'Retry me')
    expect(harness.state.state.topics['session-a']?.status).toBe('creating')
    expect(harness.telegram.createAttempts).toBe(1)
    harness.telegram.createErrors.push(new TelegramError('unknown-creation', 'unknown'))
    await harness.topics.runRecordedRetries()
    expect(harness.state.state.topics['session-a']?.status).toBe('failed')
    expect(harness.telegram.createAttempts).toBe(2)
    const notice = harness.telegram.sent.at(-1)
    expect(notice?.text).toContain('Retry it from /sessions')
    expect(notice?.keyboard?.[0]?.[0]?.callback_data).toBe('retry:session-a')
  })

  it('runs the recorded retry once in the same process after a lost response', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.telegram.createErrors.push(new TelegramError('unknown-creation', 'unknown'))
    await harness.topics.ensure('session-a', 'Recover')
    harness.telegram.createErrors.length = 0
    await harness.topics.runRecordedRetries()
    expect(harness.state.state.topics['session-a']?.status).toBe('active')
    expect(harness.telegram.createAttempts).toBe(2)
    // A second call cannot create another automatic attempt.
    await harness.topics.runRecordedRetries()
    expect(harness.telegram.createAttempts).toBe(2)
  })

  it('reserves the shared group slot for a recorded retry creation', async () => {
    const harness = createHarness({ minIntervalMs: 3000 })
    harness.sessions.add(new FakeSession('session-a'))
    harness.telegram.createErrors.push(new TelegramError('unknown-creation', 'unknown'))
    await harness.topics.ensure('session-a', 'Slot retry')
    expect(harness.telegram.createAttempts).toBe(1)
    harness.telegram.createErrors.length = 0
    await harness.topics.runRecordedRetries()
    const creates = harness.telegram.trace.filter((entry) => entry.kind === 'create')
    expect(creates).toHaveLength(1)
    // The retry waits for the group slot the first creation reserved.
    expect(creates[0]?.at).toBeGreaterThanOrEqual(3000)
  })

  it('sends an unknown replacement outcome to panel recovery without a third topic', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    await harness.topics.ensure('session-a', 'Replacement retry')
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record !== undefined) record.retryConsumed = true
    })
    harness.telegram.createErrors.push(new TelegramError('unknown-creation', 'unknown'))
    await harness.topics.replaceMissingThread('session-a')
    const record = harness.state.state.topics['session-a']
    expect(record?.replacements).toBe(1)
    expect(record?.status).toBe('failed')
    expect(harness.telegram.createAttempts).toBe(2)
    // Only the explicit panel retry may create a third topic.
    await harness.topics.runRecordedRetries()
    expect(harness.telegram.createAttempts).toBe(2)
    const retried = await harness.topics.explicitRetry('session-a')
    expect(retried?.status).toBe('active')
    expect(harness.telegram.createAttempts).toBe(3)
  })

  it('keeps a recorded retry retryable when the attempt write fails', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: null,
        title: 'Failed write',
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    mkdirSync(`${harness.path}.tmp`)
    try {
      await expect(harness.topics.runRecordedRetries()).resolves.toBeUndefined()
    } finally {
      rmdirSync(`${harness.path}.tmp`)
    }
    expect(harness.telegram.createAttempts).toBe(0)
    expect(harness.state.state.topics['session-a']?.retryConsumed).toBe(false)
    expect(harness.state.state.topics['session-a']?.status).toBe('creating')
    await harness.topics.runRecordedRetries()
    expect(harness.state.state.topics['session-a']?.status).toBe('active')
  })

  it('does not attempt a third creation after a crash during the retry', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: null,
        title: 'Crash',
        status: 'creating',
        retryConsumed: true,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    await harness.topics.runRecordedRetries()
    expect(harness.telegram.createAttempts).toBe(0)
    expect(harness.state.state.topics['session-a']?.status).toBe('failed')
    expect(
      harness.telegram.sent.some((message) => message.text.includes('Retry it from /sessions')),
    ).toBe(true)
  })

  it('replaces a missing thread once and then marks the session failed', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Missing thread')
    await harness.topics.ensure('session-a', 'Missing thread')
    const firstThread = harness.state.state.topics['session-a']?.threadId ?? 0
    harness.telegram.sendErrors.push(threadMissingError())
    session.push(turnStart(1), assistant(1, 'after replacement'), turnEnd(1))
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    await harness.outbox.idle()
    const record = harness.state.state.topics['session-a']
    expect(record?.replacements).toBe(1)
    expect(record?.status).toBe('active')
    expect(record?.threadId).not.toBe(firstThread)
    expect(harness.telegram.sent.at(-1)?.threadId).toBe(record?.threadId)

    harness.telegram.sendErrors.push(threadMissingError())
    session.push(turnStart(2), assistant(2, 'second failure'), turnEnd(2))
    harness.observer.observe(session, turnEnd(2))
    await harness.observer.idle()
    expect(harness.state.state.topics['session-a']?.status).toBe('failed')
    expect(harness.state.state.topics['session-a']?.replacements).toBe(1)
  })

  it('reconciles an archive before replaying a journaled prompt', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.workspace.archivedSessionIds = ['session-a']
    harness.state.stage([
      {
        stream: 0,
        updateId: 500,
        offset: 501,
        kind: 'prompt',
        status: 'staged',
        createdAt: 0,
        text: 'never admitted',
        sessionId: 'session-a',
        threadId: 3,
        requestId: 'telegram-500',
      },
    ])
    await harness.bridge.start()
    await harness.bridge.drain()
    const receipt = harness.state.state.receipts.find((entry) => entry.updateId === 500)
    expect(receipt?.outcome).toBe('skipped')
    expect(harness.controller.prompts).toEqual([])
    expect(harness.state.state.offset).toBe(501)
    expect(session.events).toEqual([])
  })

  it('reports an admitted-and-flushed prompt as delivered when its session is archived', async () => {
    const harness = createHarness()
    harness.workspace.archivedSessionIds = ['session-a']
    harness.state.save((state) => {
      state.receipts.push({
        stream: 0,
        updateId: 600,
        offset: 601,
        kind: 'prompt',
        status: 'settled',
        outcome: 'delivered',
        sessionId: 'session-a',
        createdAt: 0,
      })
    })
    await harness.bridge.start()
    expect(
      harness.telegram.sent.some((message) => message.text.includes('1 delivered, 0 skipped')),
    ).toBe(true)
  })

  it('keeps a late reply to a settled question out of the prompt path', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(
      new FakeSession('session-a', { events: [questionReply('call-1')] }),
    )
    harness.titles.titles.set('session-a', 'Answered')
    await harness.topics.ensure('session-a', 'Answered')
    const threadId = harness.state.state.topics['session-a']?.threadId ?? 0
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
      {
        update_id: 1,
        message: {
          message_id: 1,
          chat: { id: harness.chatId },
          from: { id: harness.ownerId },
          text: 'late',
          message_thread_id: threadId,
          reply_to_message: {
            from: { id: 900, is_bot: true },
            message_thread_id: threadId,
            message_id: 5,
            chat: { id: harness.chatId },
            text: 'Pick [#abcdef12.abcdef]',
          },
        },
      },
    ])
    expect(harness.controller.prompts).toHaveLength(0)
    expect(harness.telegram.sent.some((message) => message.text.includes('no longer open'))).toBe(
      true,
    )
    expect(session.events).toHaveLength(1)
  })

  it('never creates a topic for a subagent or a seeded fork child', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('child', { origin: 'subagent' }))
    harness.sessions.add(new FakeSession('fork', { isSeeded: true, parentSession: 'child' }))
    await expect(harness.topics.ensure('child', 'Child')).resolves.toBeUndefined()
    await expect(harness.topics.ensure('fork', 'Fork')).resolves.toBeUndefined()
    expect(harness.telegram.createAttempts).toBe(0)
    expect(harness.state.state.topics).toEqual({})
  })

  it('returns the live record while gated so a turn end can stop typing', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    await harness.topics.ensure('session-a', 'Gated lookup')
    harness.state.setAudience(false, 'suspended')
    const record = await harness.topics.ensure('session-a', 'Gated lookup')
    expect(record?.threadId).not.toBeNull()
    expect(record?.status).toBe('active')
  })

  it('cancels a queued typing action when the session is archived', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    const record = await harness.topics.ensure('session-a', 'Archive typing')
    harness.outbox.startTyping(record?.threadId ?? 0, 'session-a')
    harness.topics.archive('session-a')
    await harness.outbox.idle()
    expect(harness.telegram.actions).toHaveLength(0)
  })

  it('keeps a gated recorded retry pending without consuming it', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: null,
        title: 'Gated',
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    harness.state.setAudience(false, 'gated')
    await harness.topics.runRecordedRetries()
    expect(harness.telegram.createAttempts).toBe(0)
    expect(harness.state.state.topics['session-a']?.retryConsumed).toBe(false)
    expect(harness.state.state.topics['session-a']?.status).toBe('creating')

    harness.state.setAudience(true)
    await harness.topics.runRecordedRetries()
    expect(harness.telegram.createAttempts).toBe(1)
    expect(harness.state.state.topics['session-a']?.status).toBe('active')
    expect(harness.state.state.topics['session-a']?.retryConsumed).toBe(true)
  })

  it('allows an explicit retry only for a failed unarchived mapping', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    const active = await harness.topics.ensure('session-a', 'Recovered')
    const firstThread = active?.threadId
    const attempts = harness.telegram.createAttempts
    const recovered = await harness.topics.explicitRetry('session-a')
    expect(recovered?.threadId).toBe(firstThread)
    expect(harness.telegram.createAttempts).toBe(attempts)

    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record !== undefined) record.status = 'failed'
    })
    const retried = await harness.topics.explicitRetry('session-a')
    expect(harness.telegram.createAttempts).toBe(attempts + 1)
    expect(retried?.status).toBe('active')
    expect(retried?.threadId).not.toBe(firstThread)
    const after = harness.telegram.createAttempts
    await harness.topics.explicitRetry('session-a')
    expect(harness.telegram.createAttempts).toBe(after)
  })

  it('skips an in-flight creation before consuming the recorded retry', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    const attempts: {
      resolve: (value: { message_thread_id: number; name: string }) => void
      reject: (error: unknown) => void
    }[] = []
    harness.telegram.createForumTopic = () =>
      new Promise((resolve, reject) => {
        attempts.push({ resolve, reject })
      })
    const ensuring = harness.topics.ensure('session-a', 'Lost first response')
    await waitFor(() => attempts.length === 1)
    await harness.topics.runRecordedRetries()
    expect(harness.state.state.topics['session-a']?.retryConsumed).toBe(false)

    attempts[0]?.reject(new TelegramError('unknown-creation', 'unknown'))
    await ensuring
    expect(harness.state.state.topics['session-a']?.status).toBe('creating')

    const retry = harness.topics.runRecordedRetries()
    await waitFor(() => attempts.length === 2)
    expect(harness.state.state.topics['session-a']?.retryConsumed).toBe(true)
    attempts[1]?.resolve({ message_thread_id: 33, name: 'Lost first response' })
    await retry
    expect(harness.state.state.topics['session-a']?.status).toBe('active')
    expect(harness.state.state.topics['session-a']?.threadId).toBe(33)
  })

  it('creates nothing for an explicit retry of an absent mapping', async () => {
    const harness = createHarness()
    await expect(harness.topics.explicitRetry('missing-session')).resolves.toBeUndefined()
    expect(harness.telegram.createAttempts).toBe(0)
    expect(harness.state.state.topics).toEqual({})
  })

  it('retries an archive rename deferred while delivery was suspended', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Deferred archive')
    await harness.topics.ensure('session-a', 'Deferred archive')
    harness.state.setAudience(false, 'suspended')
    harness.observer.archive('session-a')
    await harness.outbox.idle()
    expect(harness.state.state.topics['session-a']?.archived).toBe(true)
    expect(harness.state.state.topics['session-a']?.archiveRenamePending).toBe(true)
    expect(harness.telegram.topicEdits).toEqual([])

    await harness.bridge.start()
    expect(harness.bridge.stateMode).toBe('active')
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('📦 Deferred archive')
    expect(harness.state.state.topics['session-a']?.archiveRenamePending).toBeUndefined()
  })

  it('persists and retries the archive marker for a thread linked after archive', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Archive race')
    const attempts: { resolve: (value: { message_thread_id: number; name: string }) => void }[] = []
    harness.telegram.createForumTopic = () =>
      new Promise((resolve) => {
        attempts.push({ resolve })
      })
    const ensuring = harness.topics.ensure('session-a', 'Archive race')
    await waitFor(() => attempts.length === 1)
    harness.state.setAudience(false, 'suspended')
    harness.observer.archive('session-a')
    expect(harness.state.state.topics['session-a']?.archived).toBe(true)
    attempts[0]?.resolve({ message_thread_id: 42, name: 'Archive race' })
    await ensuring
    await harness.outbox.idle()
    expect(harness.state.state.topics['session-a']?.threadId).toBe(42)
    expect(harness.state.state.topics['session-a']?.archiveRenamePending).toBe(true)
    expect(harness.telegram.topicEdits).toEqual([])

    harness.state.setAudience(true)
    harness.topics.retryPendingArchiveRenames()
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.at(-1)?.threadId).toBe(42)
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('📦 Archive race')
    expect(harness.state.state.topics['session-a']?.archiveRenamePending).toBeUndefined()
  })

  it('sends the completion to the replacement thread after a quiet edit repairs it', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Repair completion')
    const first = await harness.topics.ensure('session-a', 'Repair completion')
    const firstThread = first?.threadId ?? 0
    harness.telegram.editTopicErrors.push(threadMissingError())
    // A long-enough turn: the working rename is queued before the completion so
    // its missing-thread repair owns the new destination.
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    session.push(turnStart(1), assistant(1, 'repaired completion'), turnEnd(1))
    harness.observer.observe(session, assistant(1, 'repaired completion'))
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    const record = harness.state.state.topics['session-a']
    expect(record?.replacements).toBe(1)
    expect(record?.threadId).not.toBe(firstThread)
    const completions = harness.telegram.sent.filter(
      (message) => message.text === 'repaired completion',
    )
    expect(completions).toHaveLength(1)
    expect(completions[0]?.threadId).toBe(record?.threadId)
  })

  it('routes a missing thread found by a quiet rename through the one replacement', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Quiet repair')
    const record = await harness.topics.ensure('session-a', 'Quiet repair')
    const firstThread = record?.threadId ?? 0
    harness.telegram.editTopicErrors.push(threadMissingError())
    harness.outbox.editTopicName(firstThread, '💤 Quiet repair')
    await harness.outbox.idle()
    const repaired = harness.state.state.topics['session-a']
    expect(repaired?.replacements).toBe(1)
    expect(repaired?.status).toBe('active')
    expect(repaired?.threadId).not.toBe(firstThread)
    expect(harness.telegram.topicEdits.at(-1)?.threadId).toBe(repaired?.threadId)
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('💤 Quiet repair')
  })

  it('retains a completion left pending by a reloaded creation and sends it on activation', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Reloaded create')
    // The mid-turn reload lost the in-flight creation: the stored mapping is
    // `creating` with no thread and no promise this process can await.
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: null,
        title: 'Reloaded create',
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    const stopTyping = vi.spyOn(harness.outbox, 'stopTyping')
    session.push(assistant(1, '**reload completion**'), turnEnd(1))
    harness.observer.observe(session, assistant(1, '**reload completion**'))
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    // The turn end is handled without a live thread: typing stops and the text waits.
    expect(stopTyping.mock.calls.some(([, key]) => key === 'session-a')).toBe(true)
    expect(harness.telegram.sent).toHaveLength(0)
    // The recorded retry links a fresh topic; the retained completion flushes once
    // with the formatting choice retained alongside its text.
    await harness.topics.runRecordedRetries()
    await harness.outbox.idle()
    const completions = harness.telegram.sent.filter(
      (message) => message.text === '<b>reload completion</b>',
    )
    const record = harness.state.state.topics['session-a']
    expect(record?.status).toBe('active')
    expect(record?.threadId).not.toBeNull()
    expect(completions).toHaveLength(1)
    expect(completions[0]?.threadId).toBe(record?.threadId)
    expect(completions[0]?.parseMode).toBe('HTML')
  })

  it('does not wait for an in-flight creation and flushes its completion exactly once', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'In flight')
    let created: ((topic: { message_thread_id: number; name: string }) => void) | undefined
    harness.telegram.createForumTopic = () =>
      new Promise((resolve) => {
        created = resolve
      })
    const creating = harness.topics.ensure('session-a', 'In flight')
    session.push(assistant(1, 'arrived mid-creation'), turnEnd(1))
    harness.observer.observe(session, turnEnd(1))
    // The turn end must settle while the creation is still pending.
    await harness.observer.idle()
    expect(harness.telegram.sent).toHaveLength(0)
    created?.({ message_thread_id: 77, name: 'In flight' })
    await creating
    await harness.outbox.idle()
    const completions = harness.telegram.sent.filter(
      (message) => message.text === 'arrived mid-creation',
    )
    expect(completions).toHaveLength(1)
    expect(completions[0]?.threadId).toBe(77)
  }, 3000)

  it('keeps one stalled topic creation from blocking another session message', async () => {
    const harness = createHarness()
    const stuck = harness.sessions.add(new FakeSession('session-a'))
    const live = harness.sessions.add(new FakeSession('session-b'))
    harness.titles.titles.set('session-a', 'Stuck session')
    harness.titles.titles.set('session-b', 'Live session')
    const create = harness.telegram.createForumTopic.bind(harness.telegram)
    harness.telegram.createForumTopic = (chatId, name) =>
      name.includes('Stuck')
        ? new Promise<{ message_thread_id: number; name: string }>(() => {})
        : create(chatId, name)
    const stuckMessage = assistant(1, 'stalled text')
    stuck.push(turnStart(1), stuckMessage)
    harness.observer.observe(stuck, turnStart(1))
    harness.observer.observe(stuck, stuckMessage)
    const liveMessage = assistant(2, 'second session completion')
    live.push(turnStart(2), liveMessage, turnEnd(2))
    harness.observer.observe(live, turnStart(2))
    harness.observer.observe(live, liveMessage)
    harness.observer.observe(live, turnEnd(2))
    await waitFor(() =>
      harness.telegram.sent.some((message) => message.text === 'second session completion'),
    )
    const completions = harness.telegram.sent.filter(
      (message) => message.text === 'second session completion',
    )
    expect(completions).toHaveLength(1)
    expect(completions[0]?.threadId).toBe(harness.state.state.topics['session-b']?.threadId)
  }, 3000)
})

describe('assistant text streaming', () => {
  it('forwards each assistant text message once, in order, without a duplicate completion', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Streaming')
    session.push(
      turnStart(1),
      assistant(1, 'first message', 15, 'message-1'),
      assistant(1, 'first message', 16, 'message-1'),
      assistant(1, 'second message', 25, 'message-2'),
      turnEnd(1),
    )
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    await harness.outbox.idle()
    const threadId = harness.state.state.topics['session-a']?.threadId
    expect(harness.telegram.sent.map((message) => [message.text, message.threadId])).toEqual([
      ['first message', threadId],
      ['second message', threadId],
    ])
    // The shared trace keeps the idle rename after both forwarded messages.
    const trace = harness.telegram.trace
    expect(trace.filter((entry) => entry.kind === 'send').map((entry) => entry.text)).toEqual([
      'first message',
      'second message',
    ])
    const lastSend = trace.map((entry) => entry.kind === 'send').lastIndexOf(true)
    const idleRename = trace
      .map((entry) => entry.kind === 'topic-edit' && entry.name === '💤 Streaming')
      .lastIndexOf(true)
    expect(idleRename).toBeGreaterThan(lastSend)
  })

  it('never forwards tool payloads, tool results, or commands', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    const toolOnly = event(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: {
          id: 'message-tool',
          role: 'assistant',
          content: [
            { type: 'tool-call', id: 'call-1', name: 'pwsh', arguments: '{"command":"secret"}' },
          ],
        },
      },
      15,
    )
    session.push(
      turnStart(1),
      toolOnly,
      event(
        'tool/call',
        { turn: 1, step: 1, callId: 'call-1', name: 'pwsh', arguments: '{"command":"secret"}' },
        16,
      ),
      event(
        'tool/result',
        {
          turn: 1,
          step: 1,
          message: {
            role: 'tool',
            toolCallId: 'call-1',
            content: [{ type: 'text', text: 'secret output' }],
          },
        },
        17,
      ),
      event('command/run', { commandId: 'cmd-1', name: 'secret-command', source: 'owner' }, 18),
    )
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
    const text = assistant(1, 'visible text only', 19)
    session.push(text)
    harness.observer.observe(session, text)
    await harness.observer.idle()
    expect(harness.telegram.sent.map((message) => message.text)).toEqual(['visible text only'])
  })

  it('keeps the fallback completion for a turn without assistant text', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    session.push(turnStart(1), turnEnd(1))
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    await waitFor(() => harness.telegram.sent.length === 1)
    expect(harness.telegram.topics).toHaveLength(1)
    expect(harness.telegram.sent.map((message) => message.text)).toEqual([
      '(the turn completed without assistant text)',
    ])
  })

  it('warns instead of silently dropping assistant text while delivery is suspended', async () => {
    const harness = createHarness()
    const warnings: string[] = []
    const observer = new SessionObserver({
      topics: harness.topics,
      outbox: harness.outbox,
      state: harness.state,
      maxTextChars: 4096,
      titleFor: () => 'Suspended session',
      warn: (message) => warnings.push(message),
    })
    const session = harness.sessions.add(new FakeSession('session-a'))
    observer.observe(session, turnStart(1))
    await observer.idle()
    harness.state.setAudience(false, 'suspended')
    const dropped = assistant(1, 'dropped while suspended', 15)
    session.push(dropped)
    observer.observe(session, dropped)
    await observer.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(warnings.some((line) => line.includes('suspended'))).toBe(true)
    harness.state.setAudience(true)
    const later = assistant(1, 'after resume', 25)
    session.push(later)
    observer.observe(session, later)
    await observer.idle()
    expect(harness.telegram.sent.map((message) => message.text)).toEqual(['after resume'])
    observer.stop()
  })

  it('adopts a title first seen on a refused assistant event', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Old title')
    await harness.topics.ensure('session-a', 'Old title')
    await harness.outbox.idle()

    harness.state.setAudience(false, 'suspended')
    harness.titles.titles.set('session-a', 'New title')
    const refused = assistant(1, 'refused text', 15)
    session.push(refused)
    harness.observer.observe(session, refused)
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.state.state.topics['session-a']?.title).toBe('Old title')
    expect(harness.telegram.topicEdits).toEqual([])

    // The host title is gone by the next eligible event; the captured one retries.
    harness.titles.titles.delete('session-a')
    harness.state.setAudience(true)
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('💤 New title')
    expect(harness.state.state.topics['session-a']?.title).toBe('New title')
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual([])
  })

  it('stops streaming after the session is archived', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Archived stream')
    const first = assistant(1, 'before archive')
    session.push(turnStart(1), first)
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, first)
    await harness.observer.idle()
    await harness.outbox.idle()
    // The workspace notification archives the registry and the stored mapping.
    harness.workspace.archivedSessionIds = ['session-a']
    harness.observer.archive('session-a')
    await harness.outbox.idle()
    const late = assistant(1, 'after archive', 25)
    session.push(late)
    harness.observer.observe(session, late)
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['before archive'])
  })

  it('refuses text at arrival while suspended, even with no topic, and never replays it', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.state.setAudience(false, 'suspended')
    harness.observer.observe(session, turnStart(1))
    const refused = assistant(1, 'refused while suspended', 15)
    session.push(refused)
    harness.observer.observe(session, refused)
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.telegram.topics).toEqual([])
    expect(harness.warnings.some((line) => line.includes('suspended'))).toBe(true)
    harness.state.setAudience(true)
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
  })

  it('does not replay a message refused at dispatch after resume', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    const refused = assistant(1, 'refused at dispatch', 15)
    session.push(refused)
    // The arrival check sees the open gate; the queued send finds it closed.
    harness.observer.observe(session, refused)
    harness.state.setAudience(false, 'suspended')
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.warnings.some((line) => line.includes('suspended'))).toBe(true)
    harness.state.setAudience(true)
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
  })

  it('refuses a message observed while an earlier send holds the session queue', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Held queue')
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = harness.telegram.sendMessage.bind(harness.telegram)
    let attempts = 0
    harness.telegram.sendMessage = async (...args) => {
      attempts += 1
      if (attempts === 1) await gate
      return send(...args)
    }
    const first = assistant(1, 'first', 15, 'first-id')
    session.push(first)
    harness.observer.observe(session, first)
    await waitFor(() => attempts === 1)
    harness.state.setAudience(false, 'suspended')
    const second = assistant(1, 'second', 25, 'second-id')
    session.push(second)
    harness.observer.observe(session, second)
    // The arrival check refuses synchronously; the first send still holds the queue.
    expect(harness.warnings.some((line) => line.includes('suspended'))).toBe(true)
    harness.state.setAudience(true)
    harness.observer.observe(session, turnEnd(1))
    release?.()
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((message) => message.text)).toEqual(['first'])
  })

  it('does not repeat a delivered identity that returns before turn end', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    session.push(
      turnStart(1),
      assistant(1, 'alpha', 15, 'message-a'),
      assistant(1, 'beta', 25, 'message-b'),
      assistant(1, 'alpha', 35, 'message-a'),
      turnEnd(1),
    )
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    expect(harness.telegram.sent.map((message) => message.text)).toEqual(['alpha', 'beta'])
  })

  it('keeps an explicit seq-like id distinct from an event identity', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    const idless = event(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: { role: 'assistant', content: [{ type: 'text', text: 'id-less' }] },
      },
      7,
    )
    session.push(turnStart(1), idless, assistant(1, 'explicit', 15, 'seq:7'), turnEnd(1))
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    expect(harness.telegram.sent.map((message) => message.text)).toEqual(['id-less', 'explicit'])
  })

  it('joins ordered text blocks and skips tool, reasoning, and invalid blocks', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    const mixed = event(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        message: {
          id: 'mixed',
          role: 'assistant',
          content: [
            { type: 'text', text: 'first' },
            { type: 'tool-call', id: 'call-1', name: 'pwsh', arguments: '{"command":"secret"}' },
            { type: 'reasoning', text: 'hidden reasoning' },
            { type: 'text', text: { nested: 'object' } },
            { type: 'text', text: 'second' },
          ],
        },
      },
      15,
    )
    session.push(turnStart(1), mixed, turnEnd(1))
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    expect(harness.telegram.sent.map((message) => message.text)).toEqual(['first\nsecond'])
  })

  it('cancels a queued message when its topic is archived before dispatch', async () => {
    const harness = createHarness()
    const held = harness.sessions.add(new FakeSession('session-a'))
    const archived = harness.sessions.add(new FakeSession('session-b'))
    harness.observer.observe(held, turnStart(1))
    harness.observer.observe(archived, turnStart(2))
    await harness.observer.idle()
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = harness.telegram.sendMessage.bind(harness.telegram)
    let attempts = 0
    harness.telegram.sendMessage = async (...args) => {
      attempts += 1
      if (attempts === 1) await gate
      return send(...args)
    }
    const first = assistant(1, 'held message', 15)
    const second = assistant(2, 'archived while queued', 25)
    held.push(first)
    archived.push(second)
    harness.observer.observe(held, first)
    await waitFor(() => attempts === 1)
    harness.observer.observe(archived, second)
    await new Promise((resolve) => setTimeout(resolve, 0))
    harness.observer.archive('session-b')
    release?.()
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((message) => message.text)).toEqual(['held message'])
  })

  it('keeps each turn’s handled identities separate while an earlier send is held', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Two turns')
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = harness.telegram.sendMessage.bind(harness.telegram)
    let attempts = 0
    harness.telegram.sendMessage = async (...args) => {
      attempts += 1
      if (attempts === 1) await gate
      return send(...args)
    }
    const first = assistant(1, 'turn one text', 15, 'turn-one-message')
    session.push(first)
    harness.observer.observe(session, first)
    await waitFor(() => attempts === 1)
    harness.state.setAudience(false, 'suspended')
    const second = assistant(2, 'turn two text', 25, 'turn-two-message')
    session.push(turnStart(2), second)
    harness.observer.observe(session, turnStart(2))
    harness.observer.observe(session, second)
    // Resume after refusing turn two but before either end is observed; both
    // ends queue behind turn one's held send.
    harness.state.setAudience(true)
    harness.observer.observe(session, turnEnd(1))
    harness.observer.observe(session, turnEnd(2))
    release?.()
    await harness.observer.idle()
    await harness.outbox.idle()
    // Turn one contributes its streamed text; the refused turn two text and both
    // completions stay suppressed.
    expect(harness.telegram.sent.map((message) => message.text)).toEqual(['turn one text'])
    expect(harness.warnings.some((line) => line.includes('suspended'))).toBe(true)
  })

  it('records a refusal when the gate closes before the first topic lookup', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    const refused = assistant(1, 'arrived before the gate closed', 15)
    session.push(refused)
    // The arrival check sees an open gate; the handler's first lookup runs gated.
    harness.observer.observe(session, refused)
    harness.state.setAudience(false, 'suspended')
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.telegram.topics).toEqual([])
    expect(harness.warnings.some((line) => line.includes('suspended'))).toBe(true)
    harness.state.setAudience(true)
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
  })

  it('does not resend text whose transport outcome is uncertain', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    harness.telegram.sendErrors.push(networkError())
    const message = assistant(1, 'maybe accepted', 15, 'uncertain-message')
    session.push(message)
    harness.observer.observe(session, message)
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.warnings.some((line) => line.includes('uncertain'))).toBe(true)
    // Neither a duplicate event nor the turn-end completion resends it.
    harness.observer.observe(session, message)
    await harness.observer.idle()
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
  })

  it('records a forbidden send as refused and does not replay it after rights return', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    harness.telegram.sendErrors.push(
      new TelegramError('forbidden', 'forbidden: bot is not a member'),
    )
    const message = assistant(1, 'forbidden text', 15, 'forbidden-message')
    session.push(message)
    harness.observer.observe(session, message)
    await harness.observer.idle()
    // The 403 suspends the bridge; rights restored reopens the gate.
    expect(harness.state.isDeliveryEnabled()).toBe(false)
    harness.state.setAudience(true)
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent.filter((sent) => sent.text.includes('forbidden text'))).toEqual([])
  })

  it('flushes a retained error notice as plain text, not HTML', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Markdown error')
    harness.observer.observeAgentError({ session }, 1, new Error('failed **literal**'))
    await waitFor(() => harness.telegram.sent.some((message) => message.text.includes('failed')))
    await harness.outbox.idle()
    const notice = harness.telegram.sent.find((message) => message.text.includes('failed'))
    expect(notice?.text).toContain('failed **literal**')
    expect(notice?.text).not.toContain('<b>')
    expect(notice?.parseMode).toBeUndefined()
  })

  it('refuses a message when the gate closes before the first lookup and reopens before it resumes', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    const message = assistant(1, 'refused at lookup', 15)
    session.push(message)
    harness.observer.observe(session, message)
    harness.state.setAudience(false, 'suspended')
    // Let the handler start against the closed gate, then reopen before it resumes.
    await Promise.resolve()
    harness.state.setAudience(true)
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.warnings.some((line) => line.includes('suspended'))).toBe(true)
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
  })

  it('ignores a repeated turn end and a late duplicate for a closed turn', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Closed turn')
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    const message = assistant(1, 'only once', 15, 'closed-turn-message')
    session.push(message)
    harness.observer.observe(session, message)
    await harness.observer.idle()
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['only once'])
    // A late duplicate event and a repeated end must not reopen or resend the turn.
    harness.observer.observe(session, message)
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['only once'])
  })

  it('delivers a message whose topic recovers before the FIFO slot', async () => {
    const harness = createHarness()
    const holder = harness.sessions.add(new FakeSession('session-b'))
    const recovering = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-b', 'Holder')
    harness.titles.titles.set('session-a', 'Recovering')
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: null,
        title: 'Recovering',
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    harness.observer.observe(holder, turnStart(1))
    await harness.observer.idle()
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = harness.telegram.sendMessage.bind(harness.telegram)
    let attempts = 0
    harness.telegram.sendMessage = async (...args) => {
      attempts += 1
      if (attempts === 1) await gate
      return send(...args)
    }
    const held = assistant(1, 'holder text', 15)
    holder.push(held)
    harness.observer.observe(holder, held)
    await waitFor(() => attempts === 1)
    // The creation reservation is queued before the recovering message; the
    // message's dispatch-time resolver then sees the linked topic.
    const retrying = harness.topics.runRecordedRetries()
    const message = assistant(1, 'recovered later', 25)
    recovering.push(message)
    harness.observer.observe(recovering, message)
    await new Promise((resolve) => setTimeout(resolve, 0))
    release?.()
    await retrying
    await harness.observer.idle()
    await harness.outbox.idle()
    const record = harness.state.state.topics['session-a']
    const recovered = harness.telegram.sent.filter((sent) => sent.text === 'recovered later')
    expect(record?.status).toBe('active')
    expect(recovered).toHaveLength(1)
    expect(recovered[0]?.threadId).toBe(record?.threadId)
  })

  it('refuses a completion whose gate closed before the turn-end arrival', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Gated completion')
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    harness.state.setAudience(false, 'suspended')
    harness.observer.observe(session, turnEnd(1))
    // Reopen before the queued handler runs: the arrival decision still refuses.
    harness.state.setAudience(true)
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.warnings.some((line) => line.includes('completion refused'))).toBe(true)
    expect(harness.observer.openTurn('session-a')).toBeUndefined()
  })

  it('treats an ambiguous 5xx send as uncertain and sends exactly one attempt', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    harness.telegram.sendErrors.push(new TelegramError('server', 'sendMessage: Bad Gateway'))
    const message = assistant(1, 'maybe accepted 504', 15, 'uncertain-504')
    session.push(message)
    harness.observer.observe(session, message)
    await harness.observer.idle()
    expect(harness.telegram.sendAttempts).toBe(1)
    expect(harness.warnings.some((line) => line.includes('uncertain'))).toBe(true)
    harness.observer.observe(session, message)
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    expect(harness.telegram.sendAttempts).toBe(1)
    expect(harness.telegram.sent).toEqual([])
  })

  it('never creates a topic for a workspace-archived session', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.workspace.archivedSessionIds = ['session-a']
    harness.observer.observe(session, turnStart(1))
    const message = assistant(1, 'archived text', 15)
    session.push(message)
    harness.observer.observe(session, message)
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topics).toEqual([])
    expect(harness.telegram.sent).toEqual([])
  })

  it('sends an agent error to the thread live at dispatch', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Live thread')
    const record = await harness.topics.ensure('session-a', 'Live thread')
    const firstThread = record?.threadId ?? 0
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = harness.telegram.sendMessage.bind(harness.telegram)
    let attempts = 0
    harness.telegram.sendMessage = async (...args) => {
      attempts += 1
      if (attempts === 1) await gate
      return send(...args)
    }
    const blocker = harness.outbox.send(firstThread, 'blocker')
    await waitFor(() => attempts === 1)
    const spy = vi.spyOn(harness.outbox, 'sendResolved')
    harness.observer.observeAgentError({ session }, 1, new Error('late error'))
    // The error send must be queued against the original mapping before it moves.
    await waitFor(() => spy.mock.calls.length > 0)
    const replacement = await harness.topics.replaceMissingThread('session-a')
    release?.()
    await blocker
    await harness.observer.idle()
    await harness.outbox.idle()
    const notice = harness.telegram.sent.find((sent) => sent.text.includes('late error'))
    expect(notice?.threadId).toBe(replacement?.threadId)
  })

  it('retries a title edit skipped during suspension and keeps the adopted name on the idle rename', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'First title')
    const first = assistant(1, 'first content')
    session.push(turnStart(1), first)
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, first)
    await harness.observer.idle()
    await harness.outbox.idle()
    harness.state.setAudience(false, 'suspended')
    harness.titles.titles.set('session-a', 'Second title')
    harness.observer.observe(session, event('step/start', { turn: 1 }))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.state.state.topics['session-a']?.title).toBe('First title')
    expect(harness.telegram.topicEdits.some((edit) => edit.name.includes('Second title'))).toBe(
      false,
    )
    harness.state.setAudience(true)
    harness.observer.observe(session, event('step/start', { turn: 1 }))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('⏳ Second title')
    expect(harness.state.state.topics['session-a']?.title).toBe('Second title')
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('💤 Second title')
  })

  it('retries a pending title with the current marker after the turn ends', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'First title')
    const first = assistant(1, 'first content')
    session.push(turnStart(1), first)
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, first)
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.state.state.topics['session-a']?.title).toBe('First title')

    harness.state.setAudience(false, 'suspended')
    harness.titles.titles.set('session-a', 'Second title')
    harness.observer.observe(session, event('step/start', { turn: 1 }))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.state.state.topics['session-a']?.title).toBe('First title')

    // The turn ends before resume and its event carries no fresh host title.
    harness.titles.titles.delete('session-a')
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.some((edit) => edit.name.includes('Second title'))).toBe(
      false,
    )

    harness.state.setAudience(true)
    harness.observer.observe(session, event('user/message', { role: 'user' }))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('💤 Second title')
    expect(harness.state.state.topics['session-a']?.title).toBe('Second title')
  })

  it('normalizes a legacy stored title in a quiet rename', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: 10,
        title: 'Session session-',
        status: 'active',
        retryConsumed: true,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    harness.topics.rename('session-a', 'idle')
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('💤 Untitled')
  })

  it('may repeat a refused final text once after a reload', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    harness.state.setAudience(false, 'suspended')
    const message = assistant(1, 'refused before reload', 15)
    session.push(message)
    harness.observer.observe(session, message)
    await harness.observer.idle()
    harness.state.setAudience(true)
    // A reload loses the in-memory handled identities: the completion may repeat
    // the refused text once, the documented observer-lifetime exception.
    const reloaded = new SessionObserver({
      topics: harness.topics,
      outbox: harness.outbox,
      state: harness.state,
      maxTextChars: 4096,
      titleFor: () => 'Reloaded',
      warn: (line) => harness.warnings.push(line),
    })
    reloaded.observe(session, turnEnd(1))
    await reloaded.idle()
    await waitFor(() => harness.telegram.sent.length === 1)
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['refused before reload'])
  })

  it('may repeat an uncertain final text once after a reload', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    harness.telegram.sendErrors.push(networkError())
    const message = assistant(1, 'uncertain before reload', 15)
    session.push(message)
    harness.observer.observe(session, message)
    await harness.observer.idle()
    const reloaded = new SessionObserver({
      topics: harness.topics,
      outbox: harness.outbox,
      state: harness.state,
      maxTextChars: 4096,
      titleFor: () => 'Reloaded',
      warn: (line) => harness.warnings.push(line),
    })
    reloaded.observe(session, turnEnd(1))
    await reloaded.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['uncertain before reload'])
  })

  it('delivers a short turn in group-slot order while its end is already queued', async () => {
    let release: (() => void) | undefined
    let clock: FakeClock | undefined
    let blocked = false
    const sleep = async (ms: number): Promise<void> => {
      if (clock !== undefined) clock.time += ms
      if (blocked) return
      blocked = true
      await new Promise<void>((resolve) => {
        release = resolve
      })
    }
    const harness = createHarness({ minIntervalMs: 3000, sleep })
    clock = harness.clock
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Short turn')
    const record = await harness.topics.ensure('session-a', 'Short turn')
    const threadId = record?.threadId ?? 0
    // Creation reserved the first slot; the blocker takes the next one.
    harness.clock.time = 3000
    // Occupy the slot to make the turn's send wait for the next one.
    await harness.outbox.send(threadId, 'blocker')
    const message = assistant(1, 'short turn text', 15)
    session.push(message)
    harness.observer.observe(session, message)
    // The turn end is observed while the message still waits for its slot.
    await waitFor(() => release !== undefined)
    session.push(turnEnd(1))
    harness.observer.observe(session, turnEnd(1))
    release?.()
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['blocker', 'short turn text'])
    const trace = harness.telegram.trace
    const send = trace.find((entry) => entry.kind === 'send' && entry.text === 'short turn text')
    expect(send?.at).toBeGreaterThanOrEqual(3000)
    const lastSend = trace.map((entry) => entry.kind === 'send').lastIndexOf(true)
    const idleRename = trace
      .map((entry) => entry.kind === 'topic-edit' && entry.name === '💤 Short turn')
      .lastIndexOf(true)
    expect(idleRename).toBeGreaterThan(lastSend)
  })

  it('skips a known-archived session before it consumes a group slot', async () => {
    const harness = createHarness({ minIntervalMs: 3000 })
    const archived = harness.sessions.add(new FakeSession('session-a'))
    const active = harness.sessions.add(new FakeSession('session-b'))
    harness.titles.titles.set('session-b', 'Active')
    await harness.topics.ensure('session-b', 'Active')
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: 11,
        title: 'Archived',
        status: 'active',
        retryConsumed: true,
        replacements: 0,
        archived: true,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    const archivedMessage = assistant(1, 'archived text', 15)
    archived.push(archivedMessage)
    harness.observer.observe(archived, archivedMessage)
    const activeMessage = assistant(1, 'active text', 25)
    active.push(activeMessage)
    harness.observer.observe(active, activeMessage)
    await harness.observer.idle()
    await harness.outbox.idle()
    // Creating the topic spent one slot; the archived event must not spend another.
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['active text'])
    expect(harness.telegram.sent[0]?.at).toBe(3000)
  })

  it('cancels a retry through currentThreadId when the mapping fails during the wait', async () => {
    let release: (() => void) | undefined
    let clock: FakeClock | undefined
    const sleep = async (ms: number): Promise<void> => {
      if (clock !== undefined) clock.time += ms
      await new Promise<void>((resolve) => {
        release = resolve
      })
    }
    const harness = createHarness({ sleep })
    clock = harness.clock
    harness.titles.titles.set('session-a', 'Retry cancel')
    const record = await harness.topics.ensure('session-a', 'Retry cancel')
    const threadId = record?.threadId ?? 0
    harness.telegram.sendErrors.push(new TelegramError('rate-limited', 'limited', 5000))
    const pending = harness.outbox.sendResolved(
      () => harness.topics.currentThreadId('session-a'),
      'retry cancel',
    )
    await waitFor(() => release !== undefined)
    harness.state.save((state) => {
      const target = state.topics['session-a']
      if (target !== undefined) target.status = 'failed'
    })
    expect(harness.topics.currentThreadId('session-a')).toBeUndefined()
    release?.()
    await expect(pending).resolves.toBe(0)
    expect(harness.telegram.sendAttempts).toBe(1)
    expect(harness.state.state.topics['session-a']?.threadId).toBe(threadId)
    expect(harness.telegram.sent).toEqual([])
  })

  it('records a refusal when delivery closes after the message entered the outbox', async () => {
    const harness = createHarness()
    const target = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-b', 'Holder')
    harness.titles.titles.set('session-a', 'Target')
    await harness.topics.ensure('session-b', 'Holder')
    await harness.topics.ensure('session-a', 'Target')
    const holderThread = harness.topics.currentThreadId('session-b') ?? 0
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = harness.telegram.sendMessage.bind(harness.telegram)
    let attempts = 0
    harness.telegram.sendMessage = async (...args) => {
      attempts += 1
      if (attempts === 1) await gate
      return send(...args)
    }
    const blocker = harness.outbox.send(holderThread, 'blocker')
    await waitFor(() => attempts === 1)
    const spy = vi.spyOn(harness.outbox, 'sendResolved')
    const message = assistant(1, 'suspended dispatch', 15)
    target.push(message)
    harness.observer.observe(target, message)
    // The send is already in the outbox with delivery open when the gate closes.
    await waitFor(() => spy.mock.calls.length > 0)
    harness.state.setAudience(false, 'suspended')
    release?.()
    await blocker
    await harness.observer.idle()
    expect(harness.warnings.some((line) => line.includes('suspended'))).toBe(true)
    harness.state.setAudience(true)
    harness.observer.observe(target, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent.filter((sent) => sent.text === 'suspended dispatch')).toEqual([])
  })

  it('keeps the working marker after a reload for a turn recovered from history', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Old title')
    await harness.topics.ensure('session-a', 'Old title')
    session.push(turnStart(1))
    harness.titles.titles.set('session-a', 'New title')
    const reloaded = new SessionObserver({
      topics: harness.topics,
      outbox: harness.outbox,
      state: harness.state,
      maxTextChars: 4096,
      titleFor: () => 'New title',
      warn: (line) => harness.warnings.push(line),
      suspension: () => harness.state.deliveryEpoch(),
    })
    reloaded.observe(session, event('step/end', { turn: 1 }))
    await reloaded.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('⏳ New title')
  })

  it('never edits a title for a session archived in the workspace registry', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'First title')
    await harness.topics.ensure('session-a', 'First title')
    const before = harness.telegram.topicEdits.length
    harness.workspace.archivedSessionIds = ['session-a']
    harness.titles.titles.set('session-a', 'After archive')
    harness.observer.observe(session, event('step/end', { turn: 1 }))
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.slice(before)).toEqual([])
  })

  it('keeps the title confirmation when a marker rename coalesces the same title', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Old title')
    const record = await harness.topics.ensure('session-a', 'Old title')
    const threadId = record?.threadId ?? 0
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = harness.telegram.sendMessage.bind(harness.telegram)
    let attempts = 0
    harness.telegram.sendMessage = async (...args) => {
      attempts += 1
      if (attempts === 1) await gate
      return send(...args)
    }
    void harness.outbox.send(threadId, 'blocker')
    await waitFor(() => attempts === 1)
    harness.titles.titles.set('session-a', 'New title')
    harness.observer.observe(session, event('step/start', { turn: 1 }))
    // End the turn while the title edit still waits, then drain once.
    harness.observer.observe(session, turnEnd(1))
    release?.()
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('💤 New title')
    expect(harness.state.state.topics['session-a']?.title).toBe('New title')
  })

  it('keeps a held acknowledgement from confirming a replaced thread', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Work')
    const first = await harness.topics.ensure('session-a', 'Work')
    const firstThread = first?.threadId ?? 0

    const originalEdit = harness.telegram.editForumTopic.bind(harness.telegram)
    const patched: { threadId: number; name: string }[] = []
    const heldReleases: (() => void)[] = []
    let holdEdits = true
    harness.telegram.editForumTopic = (chatId, threadId, name) => {
      patched.push({ threadId, name })
      if (!holdEdits) return originalEdit(chatId, threadId, name)
      return new Promise<boolean>((resolve, reject) => {
        heldReleases.push(() => {
          void originalEdit(chatId, threadId, name).then(resolve, reject)
        })
      })
    }

    harness.topics.syncTitle('session-a', 'New title', 'working')
    await waitFor(() => patched.length === 1)
    const replacement = await harness.topics.replaceMissingThread('session-a')
    expect(replacement?.threadId).not.toBe(firstThread)

    // The old thread now acknowledges the edit after the replacement exists.
    heldReleases.shift()?.()
    await waitFor(() => harness.telegram.topicEdits.some((edit) => edit.threadId === firstThread))
    expect(harness.state.state.topics['session-a']?.title).toBe('Work')

    // The same title is still pending and is applied to the active replacement.
    await waitFor(() => heldReleases.length === 1)
    holdEdits = false
    heldReleases.shift()?.()
    await harness.outbox.idle()
    expect(harness.state.state.topics['session-a']?.title).toBe('New title')
    expect(patched.at(-1)?.threadId).toBe(replacement?.threadId)
    expect(patched.at(-1)?.name).toBe('⏳ New title')
  })

  it('persists an accepted title even while a newer title is pending', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Old title')
    await harness.topics.ensure('session-a', 'Old title')
    await harness.outbox.idle()

    const originalEdit = harness.telegram.editForumTopic.bind(harness.telegram)
    let releaseFirst: (() => void) | undefined
    const calls: string[] = []
    harness.telegram.editForumTopic = (chatId, threadId, name) => {
      calls.push(name)
      if (name === '⏳ First') {
        return new Promise<boolean>((resolve, reject) => {
          releaseFirst = () => {
            void originalEdit(chatId, threadId, name).then(resolve, reject)
          }
        })
      }
      if (name === '⏳ Later') return Promise.reject(new Error('rename rejected'))
      return originalEdit(chatId, threadId, name)
    }

    harness.topics.syncTitle('session-a', 'First', 'working')
    await waitFor(() => calls.length === 1)
    harness.topics.syncTitle('session-a', 'Later', 'working')
    releaseFirst?.()
    await waitFor(() => calls.length === 2)
    await harness.outbox.idle()
    expect(harness.state.state.topics['session-a']?.title).toBe('First')

    harness.topics.archive('session-a')
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('📦 First')
  })

  it('cancels a queued title edit archived before dispatch', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Original title')
    const record = await harness.topics.ensure('session-a', 'Original title')
    const threadId = record?.threadId ?? 0
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = harness.telegram.sendMessage.bind(harness.telegram)
    let attempts = 0
    harness.telegram.sendMessage = async (...args) => {
      attempts += 1
      if (attempts === 1) await gate
      return send(...args)
    }
    const blocker = harness.outbox.send(threadId, 'blocker')
    await waitFor(() => attempts === 1)

    harness.topics.syncTitle('session-a', 'New title', 'working')
    harness.workspace.archivedSessionIds = ['session-a']
    release?.()
    await blocker
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits).toEqual([])
    expect(harness.state.state.topics['session-a']?.title).toBe('Original title')
  })

  it('retains two turn completions and drains them in order on activation', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Queued turns')
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: null,
        title: 'Queued turns',
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    session.push(
      turnStart(1),
      assistant(1, 'turn one', 15, 'queued-one'),
      turnEnd(1),
      turnStart(2),
      assistant(2, 'turn two', 25, 'queued-two'),
      turnEnd(2),
    )
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    await harness.topics.runRecordedRetries()
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['turn one', 'turn two'])
  })

  it('defers a retained completion while suspended and flushes it on resume', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Deferred completion')
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: null,
        title: 'Deferred completion',
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    session.push(turnStart(1), assistant(1, 'deferred text', 15), turnEnd(1))
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    harness.state.setAudience(false, 'suspended')
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record === undefined) return
      record.status = 'active'
      record.threadId = 10
    })
    harness.observer.flushCompletion('session-a')
    await harness.outbox.idle()
    expect(harness.telegram.sent).toEqual([])
    harness.state.setAudience(true)
    harness.observer.flushCompletions()
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['deferred text'])
  })

  it('refuses when the gate toggled between arrival and the first lookup', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    const message = assistant(1, 'toggled gate', 15)
    session.push(message)
    // Arrival sees an open gate; a close and reopen land before the handler.
    harness.observer.observe(session, message)
    harness.state.setAudience(false, 'suspended')
    harness.state.setAudience(true)
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.warnings.some((line) => line.includes('suspended'))).toBe(true)
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
  })

  it('ignores a late agent error for a turn closed by a newer error', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Late error')
    harness.observer.observe(session, turnStart(1))
    harness.observer.observeAgentError({ session }, 1, new Error('first boom'))
    session.push(turnEnd(1, 'error', { message: 'first boom' }))
    harness.observer.observe(session, turnEnd(1, 'error', { message: 'first boom' }))
    await harness.observer.idle()
    await waitFor(() => harness.telegram.sent.length === 1)
    harness.observer.observe(session, turnStart(2))
    harness.observer.observeAgentError({ session }, 2, new Error('second boom'))
    session.push(turnEnd(2, 'error', { message: 'second boom' }))
    harness.observer.observe(session, turnEnd(2, 'error', { message: 'second boom' }))
    await harness.observer.idle()
    await harness.outbox.idle()
    const before = harness.telegram.sent.length
    expect(before).toBe(2)
    harness.observer.observeAgentError({ session }, 1, new Error('late first boom'))
    await harness.observer.idle()
    expect(harness.telegram.sent).toHaveLength(before)
  })

  it('refuses a paired agent error while suspended and never flushes it after resume', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Suspended error')
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    harness.state.setAudience(false, 'suspended')
    harness.observer.observeAgentError({ session }, 1, new Error('suspended boom'))
    session.push(turnEnd(1, 'error', { message: 'suspended boom' }))
    harness.observer.observe(session, turnEnd(1, 'error', { message: 'suspended boom' }))
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.warnings.filter((line) => line.includes('error notice refused'))).toHaveLength(1)
    harness.state.setAudience(true)
    harness.observer.flushCompletions()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toEqual([])
  })

  it('ending an older turn keeps a newer turn open', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Overlap')
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = harness.telegram.sendMessage.bind(harness.telegram)
    let attempts = 0
    harness.telegram.sendMessage = async (...args) => {
      attempts += 1
      if (attempts === 1) await gate
      return send(...args)
    }
    const first = assistant(1, 'turn one text', 15, 'overlap-one')
    session.push(first)
    harness.observer.observe(session, first)
    await waitFor(() => attempts === 1)
    // Turn two starts and turn one ends while turn one's send is still held.
    harness.observer.observe(session, turnStart(2))
    harness.observer.observe(session, turnEnd(1))
    release?.()
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.observer.openTurn('session-a')).toBe(2)
    expect(harness.telegram.topicEdits.at(-1)?.name.startsWith('⏳')).toBe(true)
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['turn one text'])
    const second = assistant(2, 'turn two text', 25, 'overlap-two')
    session.push(second, turnEnd(2))
    harness.observer.observe(session, second)
    harness.observer.observe(session, turnEnd(2))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.observer.openTurn('session-a')).toBeUndefined()
    expect(harness.telegram.topicEdits.at(-1)?.name.startsWith('💤')).toBe(true)
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual([
      'turn one text',
      'turn two text',
    ])
  })

  it('sends one fallback when the gate toggles before a no-text turn end handler', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Toggle fallback')
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    harness.observer.observe(session, turnEnd(1))
    // No identity was refused; only the arrival gate and the dispatch gate matter.
    harness.state.setAudience(false, 'suspended')
    harness.state.setAudience(true)
    await harness.observer.idle()
    await waitFor(() => harness.telegram.sent.length === 1)
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual([
      '(the turn completed without assistant text)',
    ])
  })

  it('flushes a retained Markdown error once as plain text after the replacement activates', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Retained error')
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: null,
        title: 'Retained error',
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    harness.observer.observeAgentError({ session }, 1, new Error('failed **literal**'))
    await harness.observer.idle()
    await harness.topics.runRecordedRetries()
    await harness.outbox.idle()
    const notices = harness.telegram.sent.filter((sent) => sent.text.includes('failed'))
    expect(notices).toHaveLength(1)
    expect(notices[0]?.text).toContain('failed **literal**')
    expect(notices[0]?.parseMode).toBeUndefined()
  })

  it('treats an accepted-then-504 send as uncertain with one attempt', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Gateway')
    await harness.topics.ensure('session-a', 'Gateway')
    const bodies: string[] = []
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = String(input).split('/').at(-1) ?? ''
      if (method !== 'sendMessage') {
        return new Response(JSON.stringify({ ok: true, result: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      const body = typeof init?.body === 'string' ? init.body : ''
      bodies.push(body)
      return new Response(
        JSON.stringify({ ok: false, error_code: 504, description: 'Bad Gateway' }),
        { status: 504, headers: { 'content-type': 'application/json' } },
      )
    }) as typeof fetch
    const client = new TelegramClient({ token: 'test-token', fetchImpl })
    const outbox = new Outbox({
      client,
      chatId: harness.chatId,
      minIntervalMs: 0,
      now: harness.clock.now,
      sleep: harness.clock.sleep,
    })
    const warnings: string[] = []
    const observer = new SessionObserver({
      topics: harness.topics,
      outbox,
      state: harness.state,
      maxTextChars: 4096,
      titleFor: () => 'Gateway',
      warn: (line) => warnings.push(line),
      suspension: () => harness.state.deliveryEpoch(),
    })
    observer.observe(session, turnStart(1))
    await observer.idle()
    const message = assistant(1, 'accepted then 504', 15, 'gateway-message')
    session.push(message)
    observer.observe(session, message)
    await observer.idle()
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toContain('accepted then 504')
    expect(warnings.some((line) => line.includes('uncertain'))).toBe(true)
    observer.observe(session, message)
    observer.observe(session, turnEnd(1))
    await observer.idle()
    await outbox.idle()
    expect(bodies).toHaveLength(1)
    observer.stop()
  })

  it('keeps two retained turns when a missing-thread repair closes delivery', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Repair queue')
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: null,
        title: 'Repair queue',
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    session.push(
      turnStart(1),
      assistant(1, 'repair one', 15, 'repair-one'),
      turnEnd(1),
      turnStart(2),
      assistant(2, 'repair two', 25, 'repair-two'),
      turnEnd(2),
    )
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record === undefined) return
      record.status = 'active'
      record.threadId = 10
    })
    harness.telegram.sendErrors.push(threadMissingError(), threadMissingError())
    const repair = vi.spyOn(harness.topics, 'replaceMissingThread').mockImplementation(async () => {
      harness.state.setAudience(false, 'repair closed the gate')
      return undefined
    })
    harness.observer.flushCompletion('session-a')
    await harness.outbox.idle()
    expect(harness.telegram.sent).toEqual([])
    repair.mockRestore()
    harness.state.setAudience(true)
    harness.observer.flushCompletion('session-a')
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['repair one', 'repair two'])
  })

  it('consumes a whitespace-only retained completion and drains the next turn', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Blank first')
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: null,
        title: 'Blank first',
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    session.push(
      turnStart(1),
      assistant(1, '` `', 15, 'blank'),
      turnEnd(1),
      turnStart(2),
      assistant(2, 'ready', 25, 'ready'),
      turnEnd(2),
    )
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record === undefined) return
      record.status = 'active'
      record.threadId = 10
    })
    harness.observer.flushCompletion('session-a')
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['ready'])
  })

  it('refuses the whole stream when delivery toggles before the first part', async () => {
    const harness = createHarness({ maxTextChars: 4 })
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Held first')
    const record = await harness.topics.ensure('session-a', 'Held first')
    expect(record?.threadId).toBeDefined()
    // Hold the queue with an unrelated send so the target captures its epoch
    // before the first part dispatches.
    const original = harness.telegram.sendMessage.bind(harness.telegram)
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let held = false
    harness.telegram.sendMessage = async (...args) => {
      if (!held) {
        held = true
        await gate
      }
      return original(...args)
    }
    void harness.outbox.send(record?.threadId ?? 0, 'blocker')
    const message = assistant(1, 'abcdefgh')
    session.push(turnStart(1), message)
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, message)
    harness.state.setAudience(false, 'closed during the first slot')
    harness.state.setAudience(true)
    release?.()
    await harness.observer.idle()
    await harness.outbox.idle()
    session.push(turnEnd(1))
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent.filter((sent) => sent.text === 'abcdefgh')).toHaveLength(0)
    expect(harness.warnings.some((line) => line.includes('suspended'))).toBe(true)
  })

  it('keeps a retained completion when dispatch is cancelled by an inactive mapping', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Cancelled dispatch')
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: null,
        title: 'Cancelled dispatch',
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    session.push(turnStart(1), assistant(1, 'cancelled dispatch', 15), turnEnd(1))
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    const resolver = vi.spyOn(harness.topics, 'currentThreadId').mockReturnValue(undefined)
    harness.observer.flushCompletion('session-a', 10)
    await harness.outbox.idle()
    expect(harness.telegram.sent).toEqual([])
    resolver.mockRestore()
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record === undefined) return
      record.status = 'active'
      record.threadId = 10
    })
    harness.observer.flushCompletion('session-a', 10)
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['cancelled dispatch'])
  })

  it('keeps the working marker when a retained completion flushes during a newer turn', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Newer turn')
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: null,
        title: 'Newer turn',
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    session.push(turnStart(1), assistant(1, 'retained while newer', 15), turnEnd(1))
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record === undefined) return
      record.status = 'active'
      record.threadId = 10
    })
    harness.observer.observe(session, turnStart(2))
    await harness.observer.idle()
    await harness.outbox.idle()
    harness.observer.flushCompletion('session-a')
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['retained while newer'])
    expect(harness.telegram.topicEdits.at(-1)?.name.startsWith('⏳')).toBe(true)
    expect(harness.observer.openTurn('session-a')).toBe(2)
  })

  it('flushes a deferred completion when the bridge verifies the audience', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Bridge flush')
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: null,
        title: 'Bridge flush',
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    session.push(turnStart(1), assistant(1, 'bridged completion', 15), turnEnd(1))
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record === undefined) return
      record.status = 'active'
      record.threadId = 10
    })
    harness.state.setAudience(false, 'suspended')
    await expect(harness.bridge.verifyAudience(true)).resolves.toBe(true)
    await harness.outbox.idle()
    expect(harness.telegram.sent.filter((sent) => sent.text === 'bridged completion')).toHaveLength(
      1,
    )
  })
  it('retains a direct completion when the gate closes during its rate wait', async () => {
    let release: (() => void) | undefined
    let clock: FakeClock | undefined
    let holding = true
    const sleep = async (ms: number): Promise<void> => {
      if (clock !== undefined) clock.time += ms
      if (!holding) return
      holding = false
      await new Promise<void>((resolve) => {
        release = resolve
      })
    }
    const harness = createHarness({ sleep })
    clock = harness.clock
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Direct deferral')
    const record = await harness.topics.ensure('session-a', 'Direct deferral')
    const threadId = record?.threadId ?? 0
    // Reserve the next group slot so the completion is queued behind the slot.
    harness.outbox.deferGroup(3000)
    harness.observer.observe(session, turnEnd(1))
    await waitFor(() => release !== undefined)
    // The completion is waiting for the slot when delivery closes.
    harness.state.setAudience(false, 'suspended')
    release?.()
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toEqual([])
    // Restoring delivery drains the retained completion exactly once.
    harness.state.setAudience(true)
    harness.observer.flushCompletions()
    await harness.outbox.idle()
    const completions = harness.telegram.sent.filter(
      (sent) => sent.text === '(the turn completed without assistant text)',
    )
    expect(completions).toHaveLength(1)
    expect(completions[0]?.threadId).toBe(threadId)
  })

  it('keeps an older turn’s error notice when a newer turn closes first', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Overlap error')
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, turnStart(2))
    await harness.observer.idle()
    harness.observer.observeAgentError({ session }, 1, new Error('turn one boom'))
    await harness.observer.idle()
    const notices = () =>
      harness.telegram.sent.filter((sent) => sent.text.includes('turn one boom'))
    await waitFor(() => notices().length === 1)
    expect(notices()).toHaveLength(1)
    // Closing the newer turn must not erase the older turn's sent decision.
    session.push(turnEnd(2))
    harness.observer.observe(session, turnEnd(2))
    await harness.observer.idle()
    expect(harness.observer.openTurn('session-a')).toBe(1)
    session.push(turnEnd(1, 'error', { message: 'turn one boom' }))
    harness.observer.observe(session, turnEnd(1, 'error', { message: 'turn one boom' }))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(notices()).toHaveLength(1)
  })

  it('restores every open turn after a reload so the older one still completes', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Overlap reload')
    await harness.topics.ensure('session-a', 'Overlap reload')
    session.push(
      turnStart(1),
      assistant(1, 'older completion', 15),
      turnStart(2),
      assistant(2, 'newer completion', 25),
    )
    const reloaded = new SessionObserver({
      topics: harness.topics,
      outbox: harness.outbox,
      state: harness.state,
      maxTextChars: 4096,
      titleFor: () => 'Overlap reload',
      warn: (line) => harness.warnings.push(line),
      suspension: () => harness.state.deliveryEpoch(),
    })
    const newerEnd = turnEnd(2)
    session.push(newerEnd)
    reloaded.observe(session, newerEnd)
    await reloaded.idle()
    await harness.outbox.idle()
    // Closing the newer turn leaves the older one open: no idle rename.
    expect(reloaded.openTurn('session-a')).toBe(1)
    expect(harness.telegram.topicEdits.some((edit) => edit.name.startsWith('💤'))).toBe(false)
    expect(harness.telegram.sent.filter((sent) => sent.text === 'newer completion')).toHaveLength(1)
    const olderEnd = turnEnd(1)
    session.push(olderEnd)
    reloaded.observe(session, olderEnd)
    await reloaded.idle()
    await harness.outbox.idle()
    expect(reloaded.openTurn('session-a')).toBeUndefined()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('💤 Overlap reload')
    expect(harness.telegram.sent.filter((sent) => sent.text === 'older completion')).toHaveLength(1)
  })

  it('cancels queued text when only the workspace registry reports the archive', async () => {
    const harness = createHarness()
    const holder = harness.sessions.add(new FakeSession('session-a'))
    const target = harness.sessions.add(new FakeSession('session-b'))
    harness.observer.observe(holder, turnStart(1))
    harness.observer.observe(target, turnStart(2))
    await harness.observer.idle()
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = harness.telegram.sendMessage.bind(harness.telegram)
    let attempts = 0
    harness.telegram.sendMessage = async (...args) => {
      attempts += 1
      if (attempts === 1) await gate
      return send(...args)
    }
    const held = assistant(1, 'held text', 15)
    const queued = assistant(2, 'registry-archived text', 25)
    holder.push(held)
    target.push(queued)
    harness.observer.observe(holder, held)
    await waitFor(() => attempts === 1)
    harness.observer.observe(target, queued)
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Only the workspace registry says archived; the stored mapping stays active.
    harness.workspace.archivedSessionIds = ['session-b']
    release?.()
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['held text'])
    expect(harness.state.state.topics['session-b']?.archived).toBe(false)
  })

  it('cancels a send whose repair finds the workspace archive in flight', async () => {
    const harness = createHarness()
    harness.titles.titles.set('session-a', 'Inflight archive')
    await harness.topics.ensure('session-a', 'Inflight archive')
    harness.telegram.sendMessage = async () => {
      // The workspace archive lands while the send request is in flight.
      harness.workspace.archivedSessionIds = ['session-a']
      throw threadMissingError()
    }
    await expect(
      harness.outbox.sendResolved(
        () => harness.topics.currentThreadId('session-a'),
        'archived in flight',
      ),
    ).resolves.toBe(0)
    await harness.outbox.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.state.state.topics['session-a']?.archived).toBe(false)
  })

  it('keeps a refused agent error for an older turn when a newer turn closes', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Refused overlap')
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, turnStart(2))
    await harness.observer.idle()
    harness.state.setAudience(false, 'suspended')
    harness.observer.observeAgentError({ session }, 1, new Error('refused boom'))
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.warnings.filter((line) => line.includes('error notice refused'))).toHaveLength(1)
    harness.state.setAudience(true)
    session.push(turnEnd(2))
    harness.observer.observe(session, turnEnd(2))
    await harness.observer.idle()
    expect(harness.observer.openTurn('session-a')).toBe(1)
    session.push(turnEnd(1, 'error', { message: 'refused boom' }))
    harness.observer.observe(session, turnEnd(1, 'error', { message: 'refused boom' }))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent.filter((sent) => sent.text.includes('refused boom'))).toEqual([])
  })

  it('drains a retained fallback when the topic reactivates during a cancelled send', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Reactivated drain')
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: null,
        title: 'Reactivated drain',
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    session.push(turnStart(1), turnEnd(1))
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record === undefined) return
      record.status = 'active'
      record.threadId = 10
    })
    const real = harness.outbox.sendResolved.bind(harness.outbox)
    let calls = 0
    let releaseCancelled: ((value: number) => void) | undefined
    const spy = vi
      .spyOn(harness.outbox, 'sendResolved')
      .mockImplementation((resolveThread, text, options) => {
        calls += 1
        if (calls === 1) {
          return new Promise<number>((resolve) => {
            releaseCancelled = resolve
          })
        }
        return real(resolveThread, text, options)
      })
    harness.observer.flushCompletion('session-a')
    await waitFor(() => releaseCancelled !== undefined)
    // The topic reactivates while the cancelled dispatch is still settling: no
    // separate flush may be needed after the drain releases its flag.
    harness.observer.flushCompletion('session-a')
    releaseCancelled?.(0)
    await waitFor(() => calls === 2)
    await harness.outbox.idle()
    expect(
      harness.telegram.sent.filter(
        (sent) => sent.text === '(the turn completed without assistant text)',
      ),
    ).toHaveLength(1)
    spy.mockRestore()
  })

  it('keeps each notice when an older fallback overtakes a retained newer error', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Reordered queue')
    harness.state.save((state) => {
      state.topics['session-a'] = {
        sessionId: 'session-a',
        threadId: null,
        title: 'Reordered queue',
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, turnStart(2))
    await harness.observer.idle()
    session.push(turnEnd(2, 'error', { message: 'newer error' }))
    harness.observer.observe(session, turnEnd(2, 'error', { message: 'newer error' }))
    await harness.observer.idle()
    // The newer error is retained while the topic is inactive.
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record === undefined) return
      record.status = 'active'
      record.threadId = 10
    })
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = harness.telegram.sendMessage.bind(harness.telegram)
    let attempts = 0
    harness.telegram.sendMessage = async (...args) => {
      attempts += 1
      if (attempts === 1) await gate
      return send(...args)
    }
    harness.observer.flushCompletion('session-a')
    await waitFor(() => attempts === 1)
    // The older fallback is retained while the newer error send is held; sorting
    // moves it in front of the entry the drain is currently attempting.
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record !== undefined) record.status = 'failed'
    })
    session.push(turnEnd(1))
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record !== undefined) {
        record.status = 'active'
        record.threadId = 10
      }
    })
    release?.()
    await waitFor(() => harness.telegram.sent.length === 2)
    await harness.outbox.idle()
    expect(harness.telegram.sent.filter((sent) => sent.text.includes('newer error'))).toHaveLength(
      1,
    )
    expect(
      harness.telegram.sent.filter(
        (sent) => sent.text === '(the turn completed without assistant text)',
      ),
    ).toHaveLength(1)
  })

  it('keeps the working marker for an agent error arriving first after a reload', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Old title')
    await harness.topics.ensure('session-a', 'Old title')
    session.push(turnStart(1))
    harness.titles.titles.set('session-a', 'New title')
    const reloaded = new SessionObserver({
      topics: harness.topics,
      outbox: harness.outbox,
      state: harness.state,
      maxTextChars: 4096,
      titleFor: () => 'New title',
      warn: (line) => harness.warnings.push(line),
      suspension: () => harness.state.deliveryEpoch(),
    })
    reloaded.observeAgentError({ session }, 1, new Error('after reload error'))
    await reloaded.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('⏳ New title')
    expect(harness.telegram.sent.at(-1)?.text).toContain('after reload error')
  })

  it('keeps a later turn open when an older turn ends first after a reload', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Old title')
    await harness.topics.ensure('session-a', 'Old title')
    session.push(turnStart(1), turnStart(2), assistant(1, 'older completion', 15))
    harness.titles.titles.set('session-a', 'Live title')
    const reloaded = new SessionObserver({
      topics: harness.topics,
      outbox: harness.outbox,
      state: harness.state,
      maxTextChars: 4096,
      titleFor: () => 'Live title',
      warn: (line) => harness.warnings.push(line),
      suspension: () => harness.state.deliveryEpoch(),
    })
    const olderEnd = turnEnd(1)
    session.push(olderEnd)
    reloaded.observe(session, olderEnd)
    await reloaded.idle()
    await harness.outbox.idle()
    expect(reloaded.openTurn('session-a')).toBe(2)
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('⏳ Live title')
    expect(harness.telegram.sent.filter((sent) => sent.text === 'older completion')).toHaveLength(1)
    const newerEnd = turnEnd(2)
    session.push(newerEnd)
    reloaded.observe(session, newerEnd)
    await reloaded.idle()
    await harness.outbox.idle()
    expect(reloaded.openTurn('session-a')).toBeUndefined()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('💤 Live title')
  })

  it('creates a topic on recovery for a completion retained before creation', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Recovered creation')
    session.push(turnEnd(1))
    // Arrival-eligible, but the gate closes before the handler can create the topic.
    harness.observer.observe(session, turnEnd(1))
    harness.state.setAudience(false, 'suspended')
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.createAttempts).toBe(0)
    expect(harness.state.state.topics['session-a']).toBeUndefined()
    await harness.bridge.verifyAudience(true)
    await waitFor(() =>
      harness.telegram.sent.some(
        (sent) => sent.text === '(the turn completed without assistant text)',
      ),
    )
    const completions = harness.telegram.sent.filter(
      (sent) => sent.text === '(the turn completed without assistant text)',
    )
    expect(completions).toHaveLength(1)
    expect(harness.telegram.createAttempts).toBe(1)
    expect(harness.state.state.topics['session-a']?.status).toBe('active')
  })

  it('defers a completion whose dispatch gate closes and delivers it on bridge recovery', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Dispatch deferral')
    const record = await harness.topics.ensure('session-a', 'Dispatch deferral')
    const threadId = record?.threadId ?? 0
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = harness.telegram.sendMessage.bind(harness.telegram)
    let attempts = 0
    harness.telegram.sendMessage = async (...args) => {
      attempts += 1
      if (attempts === 1) await gate
      return send(...args)
    }
    const blocker = harness.outbox.send(threadId, 'blocker')
    await waitFor(() => attempts === 1)
    const spy = vi.spyOn(harness.outbox, 'sendResolved')
    session.push(turnEnd(1))
    harness.observer.observe(session, turnEnd(1))
    // The completion is queued behind the held slot when the gate closes.
    await waitFor(() => spy.mock.calls.length > 0)
    harness.state.setAudience(false, 'suspended')
    release?.()
    await blocker
    await harness.observer.idle()
    await harness.outbox.idle()
    const before = harness.telegram.sent.filter(
      (sent) => sent.text === '(the turn completed without assistant text)',
    )
    expect(before).toEqual([])
    await harness.bridge.verifyAudience(true)
    await harness.outbox.idle()
    const completions = harness.telegram.sent.filter(
      (sent) => sent.text === '(the turn completed without assistant text)',
    )
    expect(completions).toHaveLength(1)
    expect(completions[0]?.threadId).toBe(threadId)
    spy.mockRestore()
  })
})

describe('topic creation and marker regressions', () => {
  it('rechecks the archive after the group-slot wait and stays retryable', async () => {
    const harness = createHarness({ minIntervalMs: 3000 })
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Late archive')
    await harness.outbox.send(undefined, 'warm the slot')
    const creating = harness.topics.ensure('session-a', 'Late archive')
    harness.workspace.archivedSessionIds.push('session-a')
    await creating
    expect(harness.telegram.createAttempts).toBe(0)
    expect(harness.state.state.topics['session-a']?.status).toBe('creating')
    expect(harness.state.state.topics['session-a']?.retryConsumed).toBe(false)
    harness.workspace.archivedSessionIds = []
    await harness.topics.runRecordedRetries()
    expect(harness.state.state.topics['session-a']?.status).toBe('active')
    expect(harness.telegram.createAttempts).toBe(1)
  })

  it('restores the recorded retry allowance after a definite 429', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.telegram.createErrors.push(new TelegramError('unknown-creation', 'unknown'))
    await harness.topics.ensure('session-a', 'Rate limited')
    harness.telegram.createErrors.length = 0
    harness.telegram.createErrors.push(new TelegramError('rate-limited', 'limited', 5000))
    await harness.topics.runRecordedRetries()
    expect(harness.telegram.createAttempts).toBe(2)
    expect(harness.state.state.topics['session-a']?.status).toBe('creating')
    expect(harness.state.state.topics['session-a']?.retryConsumed).toBe(false)
    await harness.topics.runRecordedRetries()
    expect(harness.state.state.topics['session-a']?.status).toBe('active')
    expect(harness.telegram.createAttempts).toBe(3)
  })

  it('keeps a rate-limited replacement pending instead of spending its retry', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    await harness.topics.ensure('session-a', 'Replacement limited')
    harness.telegram.createErrors.push(new TelegramError('rate-limited', 'limited', 5000))
    const replacement = await harness.topics.replaceMissingThread('session-a')
    expect(replacement).toBeUndefined()
    const record = harness.state.state.topics['session-a']
    expect(record?.replacements).toBe(1)
    expect(record?.status).toBe('creating')
    expect(record?.retryConsumed).toBe(false)
    await harness.topics.runRecordedRetries()
    expect(harness.state.state.topics['session-a']?.status).toBe('active')
  })

  it('queues an ordinary creation behind a held send instead of overtaking it', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'After the send')
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const send = harness.telegram.sendMessage.bind(harness.telegram)
    harness.telegram.sendMessage = async (...args) => {
      await gate
      return send(...args)
    }
    const blocker = harness.outbox.send(undefined, 'held send')
    const creating = harness.topics.ensure('session-a', 'After the send')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(harness.telegram.createAttempts).toBe(0)
    release?.()
    await blocker
    await creating
    expect(harness.telegram.createAttempts).toBe(1)
  })

  it('retains an idle marker decided during suspension and applies it after verification', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Idle Marker')
    await harness.topics.ensure('session-a', 'Idle Marker')
    session.push(turnStart(1))
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    harness.state.setAudience(false, 'test suspension')
    session.push(turnEnd(1))
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    harness.state.setAudience(true)
    harness.topics.retryPendingTitles()
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('💤 Idle Marker')
  })

  it('does not restart typing from a step queued after its turn ended', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Step after end')
    await harness.topics.ensure('session-a', 'Step after end')
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const action = harness.telegram.sendChatAction.bind(harness.telegram)
    harness.telegram.sendChatAction = async (...args) => {
      await gate
      return action(...args)
    }
    // Hold the pump so every queued typing action dispatches after the turn end.
    harness.outbox.typing(1)
    session.push(turnStart(1), turnEnd(1), event('step/start', { turn: 1 }, 20))
    for (const sessionEvent of session.events) harness.observer.observe(session, sessionEvent)
    // The turn-end handler has stopped typing and is only waiting on its completion
    // send; release the pump now so the queued typing action can dispatch.
    await waitFor(() => harness.observer.openTurn('session-a') === undefined)
    release?.()
    await harness.observer.idle()
    await new Promise((resolve) => setTimeout(resolve, 10))
    await harness.outbox.idle()
    // Only the direct blocker action reached Telegram; the ended turn's queued
    // typing action stays dropped even after the late step.
    expect(harness.telegram.actions).toHaveLength(1)
  })

  it('never creates a topic for a child session identified by header.parentSession', async () => {
    const harness = createHarness()
    const child = harness.sessions.add(new FakeSession('child', { parentSession: 'parent' }))
    harness.titles.titles.set('child', 'Child')
    child.push(turnStart(1), assistant(1, 'child text'), turnEnd(1))
    for (const sessionEvent of child.events) harness.observer.observe(child, sessionEvent)
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topics).toEqual([])
    expect(harness.telegram.sent).toEqual([])
  })

  it('retires a recorded retry for a child session without creating a topic', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('child', { parentSession: 'parent' }))
    harness.state.save((state) => {
      state.topics.child = {
        sessionId: 'child',
        threadId: null,
        title: 'Child',
        status: 'creating',
        retryConsumed: false,
        replacements: 0,
        archived: false,
        messageId: null,
        createdAt: 0,
        updatedAt: 0,
      }
    })
    await harness.topics.runRecordedRetries()
    expect(harness.telegram.createAttempts).toBe(0)
    expect(harness.state.state.topics.child?.status).toBe('failed')
  })

  it('keeps a cold selection idle marker across a 429 and its recovery', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.telegram.createErrors.push(new TelegramError('rate-limited', 'limited', 5000))
    const first = await harness.topics.ensure('session-a', 'Cold Idle', 'idle')
    expect(first).toBeUndefined()
    await harness.topics.runRecordedRetries()
    expect(harness.telegram.topics.at(-1)?.name).toBe('💤 Cold Idle')
  })

  it('charges two 429s as no unknown outcome and retries one lost response once', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.telegram.createErrors.push(
      new TelegramError('rate-limited', 'limited', 1000),
      new TelegramError('rate-limited', 'limited', 1000),
      new TelegramError('unknown-creation', 'unknown'),
    )
    await harness.topics.ensure('session-a', 'Lost twice')
    await harness.topics.runRecordedRetries()
    await harness.topics.runRecordedRetries()
    expect(harness.state.state.topics['session-a']?.status).toBe('creating')
    expect(harness.state.state.topics['session-a']?.retryConsumed).toBe(false)
    await harness.topics.runRecordedRetries()
    expect(harness.state.state.topics['session-a']?.status).toBe('active')
    expect(harness.telegram.createAttempts).toBe(4)
  })

  it('keeps a late working acknowledgement from clearing a newer idle decision', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Marker race')
    await harness.topics.ensure('session-a', 'Marker race')
    const captured: { name: string; success?: () => void }[] = []
    harness.outbox.editTopicName = (_threadId, name, options = {}) => {
      captured.push({
        name,
        ...(options.onSuccess === undefined ? {} : { success: options.onSuccess }),
      })
    }
    harness.topics.syncTitle('session-a', 'Adopted marker', 'working')
    harness.topics.syncTitle('session-a', 'Adopted marker', 'idle')
    const working = captured.find((edit) => edit.name.startsWith('⏳'))
    working?.success?.()
    // The stale working ack requeues the newer idle marker instead of clearing it.
    expect(captured.at(-1)?.name).toBe('💤 Adopted marker')
    captured.at(-1)?.success?.()
    expect(harness.state.state.topics['session-a']?.title).toBe('Adopted marker')
  })

  it('keeps a pending title while the mapping is creating and applies it on activation', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Old name')
    await harness.topics.ensure('session-a', 'Old name')
    harness.state.setAudience(false, 'suspended')
    harness.topics.syncTitle('session-a', 'New name', 'idle')
    harness.state.setAudience(true)
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record === undefined) return
      record.status = 'creating'
      record.threadId = null
    })
    harness.topics.retryPendingTitles()
    await harness.topics.runRecordedRetries()
    await harness.outbox.idle()
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('💤 New name')
    expect(harness.state.state.topics['session-a']?.status).toBe('active')
  })

  it('does not duplicate a title rename that is already in flight', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'One rename')
    await harness.topics.ensure('session-a', 'One rename')
    harness.state.setAudience(false, 'suspended')
    harness.topics.rename('session-a', 'idle')
    harness.state.setAudience(true)
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const original = harness.telegram.editForumTopic.bind(harness.telegram)
    let edits = 0
    harness.telegram.editForumTopic = async (...args) => {
      edits += 1
      await gate
      return original(...args)
    }
    harness.topics.retryPendingTitles()
    harness.topics.retryPendingTitles()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(edits).toBe(1)
    release?.()
    await harness.outbox.idle()
    expect(edits).toBe(1)
  })

  it('treats a streamed second-part rejection as terminal through turn end and recovery', async () => {
    const harness = createHarness({ maxTextChars: 5 })
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Streamed suffix')
    await harness.topics.ensure('session-a', 'Streamed suffix')
    const original = harness.telegram.sendMessage.bind(harness.telegram)
    let sends = 0
    harness.telegram.sendMessage = (...args) => {
      sends += 1
      return sends === 2
        ? Promise.reject(new TelegramError('bad-request', 'Bad Request: rejected'))
        : original(...args)
    }
    const message = assistant(1, 's'.repeat(12))
    session.push(turnStart(1), message)
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, message)
    await harness.observer.idle()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['sssss'])
    expect(harness.warnings.some((line) => line.includes('1 accepted part'))).toBe(true)
    // The turn ends after the accepted prefix; the handled identity suppresses the completion.
    session.push(turnEnd(1))
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toHaveLength(1)
    // A later recovery drain must not replay the suffix the definitive rejection carried.
    harness.observer.flushCompletion('session-a')
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toHaveLength(1)
    // No third attempt: the two calls were the accepted part and its rejection.
    expect(sends).toBe(2)
  })

  it('treats a streamed suspension between parts as terminal through turn end and recovery', async () => {
    const harness = createHarness({ maxTextChars: 5 })
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Suspended streamed suffix')
    await harness.topics.ensure('session-a', 'Suspended streamed suffix')
    const original = harness.telegram.sendMessage.bind(harness.telegram)
    let sends = 0
    harness.telegram.sendMessage = async (...args) => {
      sends += 1
      const sent = await original(...args)
      if (sends === 1) {
        // The gate closes and reopens while part two waits for its slot.
        harness.state.setAudience(false, 'suspended between parts')
        harness.state.setAudience(true)
      }
      return sent
    }
    const message = assistant(1, 'q'.repeat(12))
    session.push(turnStart(1), message)
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, message)
    await harness.observer.idle()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['qqqqq'])
    expect(harness.warnings.some((line) => line.includes('1 accepted part'))).toBe(true)
    expect(harness.telegram.sendAttempts).toBe(1)
    // The turn ends after delivery resumed; the accepted prefix suppresses the
    // completion, and a recovery drain replays no suffix.
    session.push(turnEnd(1))
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    harness.observer.flushCompletion('session-a')
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toHaveLength(1)
    expect(harness.telegram.sendAttempts).toBe(1)
  })

  it('treats a direct partial completion as terminal without replaying its suffix', async () => {
    const harness = createHarness({ maxTextChars: 5 })
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Direct suffix')
    await harness.topics.ensure('session-a', 'Direct suffix')
    const original = harness.telegram.sendMessage.bind(harness.telegram)
    let sends = 0
    harness.telegram.sendMessage = (...args) => {
      sends += 1
      return sends === 2
        ? Promise.reject(new TelegramError('bad-request', 'Bad Request: rejected'))
        : original(...args)
    }
    session.push(turnStart(1), assistant(1, 'd'.repeat(12)), turnEnd(1))
    // Observe only the end: the final text is completed, not streamed.
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['ddddd'])
    expect(harness.warnings.some((line) => line.includes('1 accepted part'))).toBe(true)
    harness.observer.flushCompletion('session-a')
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toHaveLength(1)
  })

  it('treats a retained partial completion as terminal when its drain stops', async () => {
    const harness = createHarness({ maxTextChars: 5 })
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Retained suffix')
    const original = harness.telegram.sendMessage.bind(harness.telegram)
    let sends = 0
    harness.telegram.sendMessage = (...args) => {
      sends += 1
      return sends === 2
        ? Promise.reject(new TelegramError('bad-request', 'Bad Request: rejected'))
        : original(...args)
    }
    session.push(turnStart(1), assistant(1, 'r'.repeat(12)), turnEnd(1))
    // No topic exists yet: the completion is retained, then drained after creation.
    harness.observer.observe(session, turnEnd(1))
    await waitFor(() => harness.warnings.some((line) => line.includes('1 accepted part')))
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual(['rrrrr'])
    // The retained drain must not replay the undelivered suffix on reactivation.
    harness.observer.flushCompletion('session-a')
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toHaveLength(1)
  })

  it('marks a second missing replacement failed instead of creating a third topic', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Two repairs')
    await harness.topics.ensure('session-a', 'Two repairs')
    const replacement = await harness.topics.replaceMissingThread('session-a')
    expect(replacement?.threadId).toBeDefined()
    const failed = await harness.topics.replaceMissingThread('session-a')
    expect(failed).toBeUndefined()
    expect(harness.state.state.topics['session-a']?.status).toBe('failed')
    expect(harness.telegram.createAttempts).toBe(2)
  })

  it('starts no typing when a short turn ends before its first handler', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Short turn')
    await harness.topics.ensure('session-a', 'Short turn')
    session.push(turnStart(1), turnEnd(1))
    harness.observer.observe(session, turnStart(1))
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.actions).toEqual([])
  })

  it('delivers a retained agent error as one trimmed message', async () => {
    const harness = createHarness({ maxTextChars: 100 })
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.observer.observeAgentError({ session }, 1, new Error('x'.repeat(500)))
    await waitFor(() => harness.telegram.sent.length > 0)
    await harness.outbox.idle()
    const sent = harness.telegram.sent.filter((message) => message.text.includes('Session error'))
    expect(sent).toHaveLength(1)
    expect([...(sent[0]?.text ?? '')].length).toBeLessThanOrEqual(100)
    expect(sent[0]?.text.endsWith(TRIM_MARKER)).toBe(true)
  })
})

describe('owner echo', () => {
  /** A replacement observer over the same harness, as after a plugin reload. */
  function reloadObserver(harness: Harness): SessionObserver {
    return new SessionObserver({
      topics: harness.topics,
      outbox: harness.outbox,
      state: harness.state,
      maxTextChars: 4096,
      titleFor: (sessionId) => harness.titles.titles.get(sessionId),
      warn: (line) => harness.warnings.push(line),
      suspension: () => harness.state.deliveryEpoch(),
    })
  }

  it('quotes one direct GUI prompt into its lazily created topic', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Quoted prompt')
    harness.observer.observe(
      session,
      userPrompt('Fix the **parser** <b>now</b> & then\nsecond line', 15),
    )
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.topics).toHaveLength(1)
    const sent = harness.telegram.sent.at(-1)
    expect(sent?.threadId).toBe(harness.telegram.topics[0]?.threadId)
    expect(sent?.parseMode).toBe('HTML')
    expect(sent?.text).toBe(
      '<blockquote>You: Fix the **parser** &lt;b&gt;now&lt;/b&gt; &amp; then\nsecond line</blockquote>',
    )
    expect(harness.state.state.ownerEcho['session-a']).toBe(15)
  })

  it('does not echo a bridge-admitted prompt, a /new idea, or a command source', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.observer.observe(
      session,
      userPrompt('from telegram', 20, { rpcId: 'telegram-900-0-5' }),
    )
    harness.observer.observe(session, userPrompt('from /new', 21, { rpcId: 'telegram-new-900-6' }))
    harness.observer.observe(
      session,
      userPrompt('/start', 22, { kind: 'command', rpcId: 'command-1' }),
    )
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.telegram.createAttempts).toBe(0)
    expect(harness.state.state.ownerEcho).toEqual({})
  })

  it('does not echo a non-direct source or a subagent session', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    const child = harness.sessions.add(new FakeSession('session-child', { origin: 'subagent' }))
    harness.observer.observe(
      session,
      userPrompt('retried', 20, { kind: 'retry-rpc', rpcId: 'retry-1' }),
    )
    harness.observer.observe(session, questionReply('call-1', 21))
    harness.observer.observe(
      session,
      event('tool/result', { message: { toolCallId: 'call-1' } }, 22),
    )
    harness.observer.observe(child, userPrompt('child prompt', 23))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.telegram.topics).toEqual([])
    expect(harness.state.state.ownerEcho).toEqual({})
  })

  it('keeps the message identity and falls back to the event sequence', () => {
    expect(ownerPromptMessageOf(userPrompt('identified', 40, { id: 'message-1' }))?.messageId).toBe(
      'id:message-1',
    )
    expect(ownerPromptMessageOf(userPrompt('fallback', 41, { id: '' }))?.messageId).toBe('seq:41')
  })

  it('skips an empty direct prompt and joins multiline text blocks', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.observer.observe(session, userPrompt('', 14))
    harness.observer.observe(
      session,
      userPrompt('', 15, {
        content: [
          { type: 'text', text: 'first block' },
          { type: 'text', text: 'second block' },
        ],
      }),
    )
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual([
      '<blockquote>You: first block\nsecond block</blockquote>',
    ])
  })

  it('sends one echo for a duplicate event and keeps the durable watermark', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    const prompt = userPrompt('duplicate prompt', 15)
    harness.observer.observe(session, prompt)
    harness.observer.observe(session, prompt)
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toHaveLength(1)
    expect(harness.state.state.ownerEcho['session-a']).toBe(15)
  })

  it('delivers the quote before the turn assistant text', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Echo order')
    const prompt = userPrompt('asked once', 15)
    const answer = assistant(1, 'answered once', 16)
    session.push(turnStart(1), prompt, answer, turnEnd(1))
    for (const event of session.events) harness.observer.observe(session, event)
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual([
      '<blockquote>You: asked once</blockquote>',
      'answered once',
    ])
  })

  it('refuses a suspended echo once and never replays it after a reload and resume', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Suspended echo')
    harness.state.setAudience(false, 'suspended')
    const prompt = userPrompt('suspended prompt', 15)
    harness.observer.observe(session, prompt)
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.warnings.filter((line) => line.includes('owner echo refused'))).toHaveLength(1)
    expect(harness.state.state.ownerEcho['session-a']).toBe(15)

    harness.state.setAudience(true)
    const reloaded = reloadObserver(harness)
    reloaded.observe(session, prompt)
    await reloaded.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toEqual([])

    // A later prompt above the watermark still echoes after the refusal.
    reloaded.observe(session, userPrompt('after resume', 16))
    await reloaded.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual([
      '<blockquote>You: after resume</blockquote>',
    ])
  })

  it('refuses an archived echo without changing the archive', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Archived echo')
    await harness.topics.ensure('session-a', 'Archived echo')
    harness.observer.archive('session-a')
    await harness.outbox.idle()
    const before = harness.state.state.topics['session-a']?.archived
    harness.observer.observe(session, userPrompt('archived prompt', 30))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.warnings.some((line) => line.includes('the topic is archived'))).toBe(true)
    expect(harness.state.state.topics['session-a']?.archived).toBe(before)
    expect(harness.state.state.ownerEcho['session-a']).toBe(30)
  })

  it('refuses an echo for an inactive or failed topic mapping', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Failed echo')
    await harness.topics.ensure('session-a', 'Failed echo')
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record !== undefined) record.status = 'failed'
    })
    harness.observer.observe(session, userPrompt('failed prompt', 25))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.warnings.some((line) => line.includes('inactive or failed'))).toBe(true)
    expect(harness.state.state.ownerEcho['session-a']).toBe(25)
  })

  it('trims an oversized echo to one message with a closed quote', async () => {
    const harness = createHarness({ maxTextChars: 40 })
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.observer.observe(session, userPrompt('w'.repeat(200), 15))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toHaveLength(1)
    const sent = harness.telegram.sent[0]?.text ?? ''
    expect(sent.startsWith('<blockquote>You: ')).toBe(true)
    expect(sent.endsWith(`</blockquote>${TRIM_MARKER}`)).toBe(true)
    expect([...stripTelegramHtml(sent)].length).toBeLessThanOrEqual(40)
  })

  it('falls back once to plain visible text when Telegram rejects the quote entities', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.telegram.sendErrors.push(
      new TelegramError('bad-request', "Bad Request: can't parse entities: bad markup"),
    )
    harness.observer.observe(session, userPrompt('**bold** <b>x</b> & y', 15))
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toHaveLength(1)
    expect(harness.telegram.sent[0]?.parseMode).toBeUndefined()
    expect(harness.telegram.sent[0]?.text).toBe('You: **bold** <b>x</b> & y')
  })

  it('does not repeat a delivered echo after an observer replacement', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    const prompt = userPrompt('delivered once', 15)
    harness.observer.observe(session, prompt)
    await harness.observer.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toHaveLength(1)

    const reloaded = reloadObserver(harness)
    reloaded.observe(session, prompt)
    await reloaded.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toHaveLength(1)

    // Only a higher-sequence prompt is a new echo.
    reloaded.observe(session, userPrompt('next prompt', 16))
    await reloaded.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent.map((sent) => sent.text)).toEqual([
      '<blockquote>You: delivered once</blockquote>',
      '<blockquote>You: next prompt</blockquote>',
    ])
  })

  it('does not repeat an echo claimed before a crash and not sent', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    const prompt = userPrompt('claimed but lost', 25)
    expect(harness.state.claimOwnerEcho('session-a', 25)).toBe(true)

    const reloaded = reloadObserver(harness)
    reloaded.observe(session, prompt)
    await reloaded.idle()
    await harness.outbox.idle()
    expect(harness.telegram.sent).toEqual([])
    expect(harness.telegram.topics).toEqual([])
  })

  it('refuses the echo with one warning when the watermark cannot be written', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    const save = vi.spyOn(harness.state, 'save').mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    harness.observer.observe(session, userPrompt('never sent', 15))
    await harness.observer.idle()
    await harness.outbox.idle()
    save.mockRestore()
    expect(harness.telegram.sent).toEqual([])
    expect(
      harness.warnings.filter((line) => line.includes('the watermark could not be written')),
    ).toHaveLength(1)
    expect(harness.state.state.ownerEcho).toEqual({})
  })
})

describe('dedicated /new topic creation', () => {
  it('links the created topic and marks the mapping as a /new operation', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Created')
    await expect(harness.topics.ensureNew('session-a')).resolves.toBe('active')
    const record = harness.state.state.topics['session-a']
    expect(record?.threadId).toBe(10)
    expect(record?.newOperation).toBe(true)
    expect(harness.telegram.topics).toHaveLength(1)
  })

  it('marks an unknown outcome owner-recovery-only without a generic failure notice', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    harness.telegram.createErrors.push(new TelegramError('unknown-creation', 'lost response'))
    await expect(harness.topics.ensureNew('session-a')).resolves.toBe('unknown')
    const record = harness.state.state.topics['session-a']
    expect(record?.status).toBe('failed')
    expect(record?.lastAttempt).toBe('unknown')
    expect(record?.newOperation).toBe(true)
    expect(
      harness.telegram.sent.some((message) => message.text.includes('Topic creation for')),
    ).toBe(false)
    // No automatic retry at startup or after connectivity recovers.
    await harness.topics.runRecordedRetries()
    expect(harness.telegram.createAttempts).toBe(1)
  })

  it('never retries a restored creating record that belongs to /new', async () => {
    const harness = createHarness()
    harness.sessions.add(new FakeSession('session-a'))
    await harness.topics.ensure('session-a', 'Ordinary')
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record === undefined) return
      record.threadId = null
      record.status = 'creating'
      record.newOperation = true
      record.retryConsumed = false
      record.lastAttempt = undefined
    })
    await harness.topics.runRecordedRetries()
    expect(harness.telegram.createAttempts).toBe(1)
    expect(harness.state.state.topics['session-a']?.status).toBe('failed')
  })
})

/** Poll a condition with real time; the observer queues are microtask-driven. */
async function waitFor(check: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
