import { describe, expect, it } from 'vitest'
import { parseActionMarker } from '../src/host/router.js'
import type {
  AskUserQuestionAnswerLike,
  AskUserQuestionRequestLike,
  QuestionLike,
} from '../src/host/surfaces.js'
import { settledQuestionCallOf } from '../src/host/surfaces.js'
import {
  createHarness,
  FakeSession,
  type Harness,
  networkError,
  questionReply,
} from './support/fakes.js'

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function questionRequest(harness: Harness, questions: QuestionLike[]): AskUserQuestionRequestLike {
  const session = harness.sessions.add(new FakeSession('session-a'))
  harness.titles.titles.set('session-a', 'Question session')
  return { agent: { id: 'session-a', session }, questions }
}

function firstMarker(harness: Harness): {
  callRef: string
  copyId: string
  text: string
  messageId: number
} {
  const sent = harness.telegram.sent.at(-1)
  expect(sent).toBeDefined()
  const marker = parseActionMarker(sent?.text)
  expect(marker).toBeDefined()
  return {
    callRef: marker?.callRef ?? '',
    copyId: marker?.copyId ?? '',
    text: sent?.text ?? '',
    messageId: sent?.messageId ?? 0,
  }
}

describe('questions from Telegram', () => {
  it('resolves a single single-select question on the option press', async () => {
    const harness = createHarness()
    const request = questionRequest(harness, [
      { id: 'q1', question: 'Deploy now?', options: [{ label: 'Yes' }, { label: 'No' }] },
    ])
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const pending = harness.questions.onRequest(request, () => downstream.promise)
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    await harness.questions.handleCallback('cb', marker.callRef, marker.copyId, 0, 1)
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: ['No'] }],
    })
    expect(harness.telegram.edited.at(-1)?.text).toContain('Answered: No')
    expect(harness.telegram.edited.at(-1)?.keyboard).toEqual(null)
    expect(downstream.promise).toBeDefined()
  })

  it('resolves a single-question call with a custom reply', async () => {
    const harness = createHarness()
    const request = questionRequest(harness, [
      { id: 'q1', question: 'Name it', options: [{ label: 'A' }] },
    ])
    const pending = harness.questions.onRequest(request, () => new Promise(() => undefined))
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    await harness.questions.handleReply(marker.callRef, marker.copyId, 'my custom answer')
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: [], custom: 'my custom answer' }],
    })
  })

  it('records multi-select presses and resolves only on a complete Done batch', async () => {
    const harness = createHarness()
    const request = questionRequest(harness, [
      {
        id: 'q1',
        question: 'Pick any',
        options: [{ label: 'A' }, { label: 'B' }],
        multiSelect: true,
      },
    ])
    const pending = harness.questions.onRequest(request, () => new Promise(() => undefined))
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    await harness.questions.handleCallback('cb1', marker.callRef, marker.copyId, 0, 0)
    await harness.questions.handleCallback('cb2', marker.callRef, marker.copyId, 0, 1)
    await harness.questions.handleDone('cb3', marker.callRef, marker.copyId)
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: ['A', 'B'] }],
    })
  })

  it('refuses an incomplete batch and names the missing question', async () => {
    const harness = createHarness()
    const request = questionRequest(harness, [
      { id: 'q1', question: 'First', options: [{ label: 'A' }] },
      { id: 'q2', question: 'Second', options: [{ label: 'B' }] },
    ])
    const pending = harness.questions.onRequest(request, () => new Promise(() => undefined))
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    await harness.questions.handleCallback('cb1', marker.callRef, marker.copyId, 0, 0)
    await harness.questions.handleDone('cb2', marker.callRef, marker.copyId)
    await waitFor(() =>
      harness.telegram.sent.some((message) => message.text.includes('Missing question 2')),
    )
    await harness.questions.handleCallback('cb3', marker.callRef, marker.copyId, 1, 0)
    await harness.questions.handleDone('cb4', marker.callRef, marker.copyId)
    await expect(pending).resolves.toEqual({
      answers: [
        { id: 'q1', selected: ['A'] },
        { id: 'q2', selected: ['B'] },
      ],
    })
  })

  it('refuses a bare reply in a multi-question call and requires the numbered form', async () => {
    const harness = createHarness()
    const request = questionRequest(harness, [
      { id: 'q1', question: 'First', options: [{ label: 'A' }, { label: 'B' }] },
      { id: 'q2', question: 'Second', options: [{ label: 'C' }, { label: 'D' }] },
    ])
    const pending = harness.questions.onRequest(request, () => new Promise(() => undefined))
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    await harness.questions.handleReply(marker.callRef, marker.copyId, 'just one answer')
    await waitFor(() =>
      harness.telegram.sent.some((message) => message.text.includes('numbered form')),
    )
    await harness.questions.handleReply(marker.callRef, marker.copyId, '1. B\n2. D')
    await expect(pending).resolves.toEqual({
      answers: [
        { id: 'q1', selected: ['B'] },
        { id: 'q2', selected: ['D'] },
      ],
    })
  })

  it('splits an oversized form into bounded numbered parts with one call identity', async () => {
    const harness = createHarness()
    const options = Array.from({ length: 40 }, (_value, index) => ({
      label: `option ${String(index)} ${'x'.repeat(160)}`,
    }))
    const request = questionRequest(harness, [{ id: 'q1', question: 'Huge', options }])
    const pending = harness.questions.onRequest(request, () => new Promise(() => undefined))
    await waitFor(() => harness.telegram.sent.length > 1)
    const parts = harness.telegram.sent.filter((message) => message.text.includes('[#'))
    expect(parts.length).toBeGreaterThan(1)
    const markers = parts.map((part) => parseActionMarker(part.text))
    expect(new Set(markers.map((marker) => marker?.callRef))).toHaveProperty('size', 1)
    for (const part of parts) {
      expect([...part.text].length).toBeLessThanOrEqual(3600)
      expect(part.keyboard).toBeUndefined()
    }
    const marker = firstMarker(harness)
    await harness.questions.handleReply(
      marker.callRef,
      marker.copyId,
      `1. ${options[0]?.label ?? ''}`,
    )
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: [options[0]?.label] }],
    })
  })

  it('shows approval-intent scope detail before actions and refuses free text', async () => {
    const harness = createHarness()
    const request = questionRequest(harness, [
      {
        id: 'q1',
        question: 'Allow the command?',
        detail: 'scope: run the deployment command',
        options: [{ label: 'Approve' }, { label: 'Reject' }],
        intent: { kind: 'approval', approve: 'Approve', reject: 'Reject' },
      },
    ])
    const pending = harness.questions.onRequest(request, () => new Promise(() => undefined))
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    expect(marker.text.indexOf('scope: run the deployment command')).toBeLessThan(
      marker.text.indexOf('Approve'),
    )
    await harness.questions.handleReply(marker.callRef, marker.copyId, 'yes go ahead')
    await waitFor(() =>
      harness.telegram.sent.some((message) => message.text.includes('free text is refused')),
    )
    await harness.questions.handleCallback('cb', marker.callRef, marker.copyId, 0, 0)
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: ['Approve'] }],
    })
  })

  it('accepts custom text for every question in a numbered batch', async () => {
    const harness = createHarness()
    const request = questionRequest(harness, [
      { id: 'q1', question: 'First', options: [{ label: 'A' }] },
      { id: 'q2', question: 'Second', options: [{ label: 'B' }] },
    ])
    const pending = harness.questions.onRequest(request, () => new Promise(() => undefined))
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    await harness.questions.handleReply(
      marker.callRef,
      marker.copyId,
      '1. first custom\n2. second custom',
    )
    await expect(pending).resolves.toEqual({
      answers: [
        { id: 'q1', selected: [], custom: 'first custom' },
        { id: 'q2', selected: [], custom: 'second custom' },
      ],
    })
  })

  it('keeps an approval-intent question and an ordinary question separate', async () => {
    const harness = createHarness()
    const approval = questionRequest(harness, [
      {
        id: 'approval-question',
        question: 'Allow it?',
        detail: 'scope: one deployment',
        options: [{ label: 'Approve' }, { label: 'Reject' }],
        intent: { kind: 'approval', approve: 'Approve', reject: 'Reject' },
      },
    ])
    const first = harness.questions.onRequest(approval, () => new Promise(() => undefined))
    await waitFor(() => harness.telegram.sent.length > 0)
    const approvalMarker = firstMarker(harness)
    await harness.questions.handleReply(
      approvalMarker.callRef,
      approvalMarker.copyId,
      'let me think',
    )
    expect(
      harness.telegram.sent.some((message) => message.text.includes('free text is refused')),
    ).toBe(true)
    await harness.questions.handleCallback(
      'cb',
      approvalMarker.callRef,
      approvalMarker.copyId,
      0,
      1,
    )
    await expect(first).resolves.toEqual({
      answers: [{ id: 'approval-question', selected: ['Reject'] }],
    })

    const ordinary = questionRequest(harness, [
      { id: 'ordinary', question: 'Anything else?', options: [{ label: 'No' }] },
    ])
    const sentBefore = harness.telegram.sent.length
    const second = harness.questions.onRequest(ordinary, () => new Promise(() => undefined))
    await waitFor(() => harness.telegram.sent.length > sentBefore)
    const ordinaryMarker = firstMarker(harness)
    await harness.questions.handleReply(
      ordinaryMarker.callRef,
      ordinaryMarker.copyId,
      'just a note',
    )
    await expect(second).resolves.toEqual({
      answers: [{ id: 'ordinary', selected: [], custom: 'just a note' }],
    })
  })

  it('settles with the Web GUI when it answers first and ignores a later press', async () => {
    const harness = createHarness()
    const request = questionRequest(harness, [
      { id: 'q1', question: 'Pick', options: [{ label: 'A' }, { label: 'B' }] },
    ])
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const pending = harness.questions.onRequest(request, () => downstream.promise)
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    downstream.resolve({ answers: [{ id: 'q1', selected: ['B'] }] })
    await expect(pending).resolves.toEqual({ answers: [{ id: 'q1', selected: ['B'] }] })
    await waitFor(() => harness.telegram.edited.some((edit) => edit.text.includes('Web GUI')))
    await harness.questions.handleCallback('late', marker.callRef, marker.copyId, 0, 0)
    expect(harness.telegram.sent.some((message) => message.text.includes('no longer open'))).toBe(
      true,
    )
    expect(harness.state.state.questions[marker.callRef]?.state).not.toBe('open')
  })

  it('expires a pending question and turns its replies into notices, never prompts', async () => {
    const harness = createHarness({ questionTtlMs: 20 })
    const request = questionRequest(harness, [
      { id: 'q1', question: 'Quick', options: [{ label: 'A' }] },
    ])
    void harness.questions.onRequest(request, () => new Promise(() => undefined))
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(harness.state.state.questions[marker.callRef]?.state).toBe('expired')
    await harness.questions.handleReply(marker.callRef, marker.copyId, 'late text')
    expect(harness.telegram.sent.some((message) => message.text.includes('no longer open'))).toBe(
      true,
    )
    expect(harness.controller.prompts).toHaveLength(0)
  })

  it('answers a continued question after a restart and leaves a closed call asleep', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    const agent = { id: 'session-a', session }
    harness.controller.agents.set('session-a', agent)
    harness.lateAnswer = async (sessionId, callId, answer) => {
      const live = harness.sessions.get(sessionId)
      if (
        live !== undefined &&
        live.events.some((event) => settledQuestionCallOf(event) === callId)
      ) {
        return 'closed'
      }
      if (harness.controller.agents.get(sessionId) === undefined) return 'closed'
      return harness.userQuestions.answer(agent, callId, answer) ? 'answered' : 'closed'
    }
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
    await harness.questions.handleCallback('cb', 'ref12345', 'copy12', 0, 0)
    expect(harness.userQuestions.answers).toHaveLength(1)
    expect(harness.state.state.questions['ref12345']?.state).toBe('settled')

    harness.sessions.get('session-a')?.push(questionReply('call-open'))
    await harness.questions.handleReply('ref12345', 'copy12', 'late after close')
    expect(harness.userQuestions.answers).toHaveLength(1)
    expect(harness.state.state.questions['ref12345']?.state).not.toBe('open')
  })
})

describe('approvals from Telegram', () => {
  function approvalRequest(harness: Harness) {
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Approval session')
    return {
      agent: { id: 'session-a', session },
      toolName: 'pwsh',
      reason: 'run the deployment command',
    }
  }

  it('grants allowed-once on Allow and leaves a late click inert', async () => {
    const harness = createHarness()
    const pending = harness.approvals.onRequest(
      approvalRequest(harness),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 0)
    const sent = harness.telegram.sent.at(-1)
    const marker = parseActionMarker(sent?.text)
    expect(marker).toBeDefined()
    expect(sent?.text).toContain('pwsh')
    expect(sent?.text).toContain('run the deployment command')
    await harness.approvals.handleCallback(
      'cb',
      marker?.callRef ?? '',
      marker?.copyId ?? '',
      'allow',
    )
    await expect(pending).resolves.toBe('allowed-once')
    await waitFor(() => harness.telegram.edited.at(-1)?.text.includes('Allowed once') === true)
    expect(harness.telegram.edited.at(-1)?.keyboard).toEqual(null)
    await harness.approvals.handleCallback(
      'late',
      marker?.callRef ?? '',
      marker?.copyId ?? '',
      'reject',
    )
    expect(harness.approvals.decisionOf(marker?.callRef ?? '')).toBe('allowed-once')
  })

  it('rejects on Reject and records the decision', async () => {
    const harness = createHarness()
    const pending = harness.approvals.onRequest(
      approvalRequest(harness),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = parseActionMarker(harness.telegram.sent.at(-1)?.text)
    await harness.approvals.handleCallback(
      'cb',
      marker?.callRef ?? '',
      marker?.copyId ?? '',
      'reject',
    )
    await expect(pending).resolves.toBe('rejected')
    expect(harness.approvals.decisionOf(marker?.callRef ?? '')).toBe('rejected')
  })

  it('lets the Web GUI win, edits the Telegram message, and keeps the late press inert', async () => {
    const harness = createHarness()
    const downstream = deferred<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>()
    const pending = harness.approvals.onRequest(approvalRequest(harness), () => downstream.promise)
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = parseActionMarker(harness.telegram.sent.at(-1)?.text)
    downstream.resolve('rejected')
    await expect(pending).resolves.toBe('rejected')
    await waitFor(() => harness.telegram.edited.some((edit) => edit.text.includes('Rejected')))
    await harness.approvals.handleCallback(
      'late',
      marker?.callRef ?? '',
      marker?.copyId ?? '',
      'allow',
    )
    expect(harness.approvals.decisionOf(marker?.callRef ?? '')).toBe('rejected')
  })

  it('settles with a declined GUI outcome when Telegram is permanently unavailable', async () => {
    const harness = createHarness()
    harness.telegram.sendErrors.push(networkError(), networkError())
    harness.gateway.live = false
    const downstream = deferred<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>()
    downstream.resolve('rejected')
    const pending = harness.approvals.onRequest(approvalRequest(harness), () => downstream.promise)
    await expect(pending).resolves.toBe('rejected')
  })

  it('fails closed when the last GUI client disconnects during an outage', async () => {
    const harness = createHarness({ approvalWaitMs: 5000 })
    harness.telegram.sendErrors.push(networkError(), networkError())
    harness.gateway.live = true
    const pending = harness.approvals.onRequest(
      approvalRequest(harness),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length === 0)
    harness.gateway.live = false
    await expect(pending).resolves.toBe('unavailable')
  })

  it('expires the bounded wait with the fail-closed outcome when nobody can answer', async () => {
    const harness = createHarness({ approvalWaitMs: 20 })
    harness.gateway.live = false
    const pending = harness.approvals.onRequest(
      approvalRequest(harness),
      () => new Promise(() => undefined),
    )
    await expect(pending).resolves.toBe('unavailable')
    await waitFor(() => harness.telegram.edited.some((edit) => edit.text.includes('failed closed')))
  })

  it('retries a lost actionable send on its own timer and accepts the new copy', async () => {
    const harness = createHarness()
    harness.telegram.sendErrors.push(networkError())
    const pending = harness.approvals.onRequest(
      approvalRequest(harness),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = parseActionMarker(harness.telegram.sent.at(-1)?.text)
    await harness.approvals.handleCallback(
      'cb',
      marker?.callRef ?? '',
      marker?.copyId ?? '',
      'allow',
    )
    await expect(pending).resolves.toBe('allowed-once')
  })
})

describe('actionable marker discipline', () => {
  it('retries a lost question send with a new current copy and accepts its reply', async () => {
    const harness = createHarness()
    harness.telegram.sendErrors.push(networkError())
    const request = questionRequest(harness, [
      { id: 'q1', question: 'Retry?', options: [{ label: 'Yes' }] },
    ])
    const pending = harness.questions.onRequest(request, () => new Promise(() => undefined))
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    await harness.questions.handleReply(marker.callRef, marker.copyId, 'yes')
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: [], custom: 'yes' }],
    })
  })

  it('never answers from a superseded copy', async () => {
    const harness = createHarness()
    harness.telegram.sendErrors.push(networkError())
    const request = questionRequest(harness, [
      { id: 'q1', question: 'Copy?', options: [{ label: 'A' }, { label: 'B' }] },
    ])
    const pending = harness.questions.onRequest(request, () => new Promise(() => undefined))
    await waitFor(() => harness.telegram.sent.length > 0)
    const current = firstMarker(harness)
    await harness.questions.handleReply('refdead', current.copyId, 'old')
    expect(harness.telegram.sent.some((message) => message.text.includes('no longer open'))).toBe(
      true,
    )
    await harness.questions.handleCallback('cb', current.callRef, 'deadbe', 0, 0)
    await waitFor(() =>
      harness.telegram.sent.some((message) => message.text.includes('superseded')),
    )
    void pending
  })
})
