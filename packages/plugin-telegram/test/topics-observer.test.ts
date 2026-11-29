import { describe, expect, it, vi } from 'vitest'
import { renderPanel } from '../src/host/router.js'
import { SessionObserver } from '../src/host/session-observer.js'
import { TelegramError } from '../src/host/telegram-client.js'
import { displayTitle } from '../src/host/title.js'
import { TOPIC_NAME_LIMIT, topicName } from '../src/host/topics.js'
import {
  assistant,
  createHarness,
  event,
  FakeSession,
  networkError,
  questionReply,
  threadMissingError,
  turnEnd,
  turnStart,
} from './support/fakes.js'

describe('topic naming', () => {
  it('reserves room for the state marker and truncates at the Telegram limit', () => {
    const long = topicName('x'.repeat(500), 'working')
    expect([...long].length).toBe(TOPIC_NAME_LIMIT)
    expect(long.startsWith('⏳ ')).toBe(true)
    const above = topicName('y'.repeat(TOPIC_NAME_LIMIT), 'archived')
    expect([...above].length).toBe(TOPIC_NAME_LIMIT)
    expect(above.startsWith('📦 ')).toBe(true)
    expect(topicName('   ', 'idle')).toBe('💤 Session')
  })
})

describe('session titles', () => {
  it('never exposes a raw session-id fragment as the title', () => {
    expect(displayTitle(undefined)).toBe('Untitled')
    expect(displayTitle('')).toBe('Untitled')
    expect(displayTitle('   ')).toBe('Untitled')
    expect(displayTitle('Session ')).toBe('Untitled')
    expect(displayTitle('Session abc12345')).toBe('Untitled')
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

  it('renames an untitled topic when the host supplies a title on the next event', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.observer.observe(session, event('user/message', { role: 'user' }))
    await harness.observer.idle()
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
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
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
    harness.observer.observe(root, turnStart(1))
    harness.observer.observe(child, turnStart(1))
    await harness.observer.idle()
    expect(harness.telegram.topics).toHaveLength(1)
    expect(harness.telegram.topics[0]?.name).toBe('⏳ Fix the parser')
    expect(harness.state.state.topics['session-a']?.status).toBe('active')
    expect(harness.state.state.topics['session-child']).toBeUndefined()
  })

  it('sends one trimmed completion message and renames the topic quietly', async () => {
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
    const sent = harness.telegram.lastTo(harness.telegram.topics[0]?.threadId)
    expect(sent?.text).toContain('[… trimmed]')
    expect([...(sent?.text ?? '')].length).toBeLessThanOrEqual(100)
    expect(harness.telegram.sent).toHaveLength(1)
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
    expect(harness.telegram.sent).toHaveLength(1)
    expect(harness.telegram.sent[0]?.text).toContain('paired boom')
    expect(harness.telegram.sent[0]?.text).toContain('Named session')

    harness.observer.observeAgentError(agent, 2, new Error('standalone'))
    await harness.observer.idle()
    expect(harness.telegram.sent).toHaveLength(2)
    expect(harness.telegram.sent[1]?.text).toContain('standalone')
    expect(harness.telegram.sent[1]?.text).toContain('Named session')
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
    expect(harness.telegram.sent).toHaveLength(1)
    expect(harness.telegram.sent[0]?.text).toContain('turn-end only')
    expect(harness.telegram.sent[0]?.text).toContain('Solo error')
  })

  it('creates the topic on the first observed event, before turn/start', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Early topic')
    harness.observer.observe(session, event('user/message', { role: 'user' }))
    await harness.observer.idle()
    expect(harness.state.state.topics['session-a']?.status).toBe('active')
    expect(harness.telegram.topics).toHaveLength(1)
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
    expect(attempts).toHaveLength(1)
    await harness.topics.runRecordedRetries()
    expect(harness.state.state.topics['session-a']?.retryConsumed).toBe(false)

    attempts[0]?.reject(new TelegramError('unknown-creation', 'unknown'))
    await ensuring
    expect(harness.state.state.topics['session-a']?.status).toBe('creating')

    const retry = harness.topics.runRecordedRetries()
    expect(attempts).toHaveLength(2)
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

  it('sends the completion to the replacement thread after a quiet edit repairs it', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Repair completion')
    const first = await harness.topics.ensure('session-a', 'Repair completion')
    const firstThread = first?.threadId ?? 0
    harness.telegram.editTopicErrors.push(threadMissingError())
    session.push(turnStart(1), assistant(1, 'repaired completion'), turnEnd(1))
    for (const event of session.events) harness.observer.observe(session, event)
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
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    const firstThread = harness.state.state.topics['session-a']?.threadId ?? 0
    // The mid-turn reload lost the in-flight creation: the stored mapping is
    // `creating` with no thread and no promise this process can await.
    harness.state.save((state) => {
      const record = state.topics['session-a']
      if (record === undefined) return
      record.status = 'creating'
      record.threadId = null
      record.retryConsumed = false
    })
    const stopTyping = vi.spyOn(harness.outbox, 'stopTyping')
    session.push(assistant(1, 'reload completion'), turnEnd(1))
    harness.observer.observe(session, assistant(1, 'reload completion'))
    harness.observer.observe(session, turnEnd(1))
    await harness.observer.idle()
    // The turn end is handled without a live thread: typing stops and the text waits.
    expect(stopTyping.mock.calls.some(([, key]) => key === 'session-a')).toBe(true)
    expect(harness.telegram.sent).toHaveLength(0)
    // The recorded retry links a fresh topic; the retained completion flushes once.
    await harness.topics.runRecordedRetries()
    await harness.outbox.idle()
    const completions = harness.telegram.sent.filter(
      (message) => message.text === 'reload completion',
    )
    const record = harness.state.state.topics['session-a']
    expect(record?.status).toBe('active')
    expect(record?.threadId).not.toBe(firstThread)
    expect(completions).toHaveLength(1)
    expect(completions[0]?.threadId).toBe(record?.threadId)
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

  it('keeps one stalled topic lookup from blocking another session turn end', async () => {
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
    harness.observer.observe(stuck, turnStart(1))
    harness.observer.observe(live, turnStart(2))
    live.push(assistant(2, 'second session completion'), turnEnd(2))
    harness.observer.observe(live, assistant(2, 'second session completion'))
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
    expect(harness.telegram.topicEdits.at(-1)?.name).toBe('💤 Streaming')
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

  it('stops streaming after the session is archived', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Archived stream')
    harness.observer.observe(session, turnStart(1))
    await harness.observer.idle()
    harness.observer.archive('session-a')
    const late = assistant(1, 'after archive', 25)
    session.push(late)
    harness.observer.observe(session, late)
    await harness.observer.idle()
    expect(harness.telegram.sent).toEqual([])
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
    harness.observer.observe(session, turnEnd(1))
    harness.observer.observe(session, turnEnd(2))
    harness.state.setAudience(true)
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
})
/** Poll a condition with real time; the observer queues are microtask-driven. */
async function waitFor(check: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
