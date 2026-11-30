import { mkdirSync, rmdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { QuestionAnswerDeferredError } from '../src/host/questions.js'
import { parseActionMarker, parseNumberedReply } from '../src/host/router.js'
import { MAX_QUESTIONS, StateStore } from '../src/host/state.js'
import type {
  ApprovalOutcomeLike,
  AskUserQuestionAnswerLike,
  AskUserQuestionRequestLike,
  QuestionLike,
} from '../src/host/surfaces.js'
import { NO_PROVIDER } from '../src/host/surfaces.js'
import { TelegramError } from '../src/host/telegram-client.js'
import {
  createHarness,
  event,
  FakeSession,
  type Harness,
  messageUpdate,
  networkError,
  questionReply,
  threadMissingError,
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

/** Hold the first outbound send until the returned release is called. */
function gateSends(harness: Harness): { release(): void } {
  const original = harness.telegram.sendMessage.bind(harness.telegram)
  let release: (() => void) | undefined
  let gated = false
  harness.telegram.sendMessage = (chatId, text, options = {}) => {
    if (gated) return original(chatId, text, options)
    gated = true
    return new Promise((resolve, reject) => {
      release = () => {
        void original(chatId, text, options).then(resolve, reject)
      }
    })
  }
  return {
    release: () => release?.(),
  }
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
    void harness.questions
      .onRequest(request, () => new Promise(() => undefined))
      .catch(() => undefined)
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
    harness.controller.agents.set('session-a', { id: 'session-a', session })
    harness.controller.items = [
      {
        sessionId: 'session-a',
        projections: {
          values: {
            userQuestions: {
              active: [{ callId: 'call-open', state: 'continued' }],
              settled: [],
            },
          },
        },
      },
    ]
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

  it('preserves the action marker on every part under a small text cap', async () => {
    const harness = createHarness({ maxTextChars: 60 })
    const request = questionRequest(harness, [
      {
        id: 'q1',
        question: `Long question ${'q'.repeat(120)}`,
        options: [{ label: `A ${'a'.repeat(90)}` }, { label: 'B' }],
      },
    ])
    const pending = harness.questions.onRequest(request, () => new Promise(() => undefined))
    await waitFor(() => harness.telegram.sent.length > 0)
    for (const message of harness.telegram.sent) {
      expect(parseActionMarker(message.text)).toBeDefined()
      expect([...message.text].length).toBeLessThanOrEqual(60)
    }
    const last = harness.telegram.sent.at(-1)
    const marker = parseActionMarker(last?.text)
    await harness.questions.handleCallback('cb', marker?.callRef ?? '', marker?.copyId ?? '', 0, 1)
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: ['B'] }],
    })
  })

  it('enforces the persisted question deadline at an answer entry point', async () => {
    const harness = createHarness({ questionTtlMs: 100 })
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.controller.agents.set('session-a', { id: 'session-a', session })
    harness.state.save((state) => {
      state.questions['ref12345'] = {
        callRef: 'ref12345',
        callId: 'call-1',
        sessionId: 'session-a',
        threadId: 3,
        copyId: 'copy12',
        messageId: 5,
        questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }], multiSelect: false }],
        selections: [[]],
        state: 'open',
        createdAt: 0,
        updatedAt: 0,
      }
    })
    harness.clock.time = 200
    await harness.questions.handleCallback('cb', 'ref12345', 'copy12', 0, 0)
    expect(harness.state.state.questions['ref12345']?.state).toBe('expired')
    expect(harness.userQuestions.answers).toHaveLength(0)
  })

  it('accepts multiple labels in a numbered line only for a multi-select question', async () => {
    const harness = createHarness()
    const request = questionRequest(harness, [
      { id: 'q1', question: 'One', options: [{ label: 'A' }, { label: 'B' }] },
      { id: 'q2', question: 'Two', options: [{ label: 'C' }, { label: 'D' }], multiSelect: true },
    ])
    const pending = harness.questions.onRequest(request, () => new Promise(() => undefined))
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    await harness.questions.handleReply(marker.callRef, marker.copyId, '1. A, B\n2. C, D')
    await expect(pending).resolves.toEqual({
      answers: [
        { id: 'q1', selected: [], custom: 'A, B' },
        { id: 'q2', selected: ['C', 'D'] },
      ],
    })
  })

  it('keeps a bare custom reply for one oversized ordinary question', async () => {
    const harness = createHarness()
    const options = Array.from({ length: 40 }, (_value, index) => ({
      label: `option ${String(index)} ${'x'.repeat(70)}`,
    }))
    const request = questionRequest(harness, [{ id: 'q1', question: 'Huge', options }])
    const pending = harness.questions.onRequest(request, () => new Promise(() => undefined))
    await waitFor(() => harness.telegram.sent.length > 1)
    const marker = firstMarker(harness)
    await harness.questions.handleReply(marker.callRef, marker.copyId, 'my raw answer')
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: [], custom: 'my raw answer' }],
    })
  })

  it('registers the live offer before the first send', async () => {
    const harness = createHarness()
    const gate = gateSends(harness)
    const request = questionRequest(harness, [
      { id: 'q1', question: 'Answer during the send', options: [{ label: 'A' }] },
    ])
    const pending = harness.questions.onRequest(request, () => new Promise(() => undefined))
    await waitFor(() => Object.keys(harness.state.state.questions).length === 1)
    const record = Object.values(harness.state.state.questions)[0]
    expect(record).toBeDefined()
    await harness.questions.handleReply(record?.callRef ?? '', record?.copyId ?? '', 'early answer')
    gate.release()
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: [], custom: 'early answer' }],
    })
  })

  it('passes an expired question through when the first send is still pending', async () => {
    const harness = createHarness({ questionTtlMs: 20 })
    harness.gateway.live = true
    const gate = gateSends(harness)
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const pending = harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Slow send', options: [{ label: 'A' }] }]),
      () => downstream.promise,
    )
    await waitFor(() => Object.keys(harness.state.state.questions).length === 1)
    await new Promise((resolve) => setTimeout(resolve, 40))
    const guiAnswer = { answers: [{ id: 'q1', selected: ['A'] }] }
    downstream.resolve(guiAnswer)
    gate.release()
    await expect(pending).resolves.toEqual(guiAnswer)
    expect(Object.values(harness.state.state.questions)[0]?.state).toBe('settled')
  })

  it('writes the retried copy id into the persisted record after a reload', async () => {
    const harness = createHarness()
    const original = harness.telegram.sendMessage.bind(harness.telegram)
    let first = true
    let release: (() => void) | undefined
    harness.telegram.sendMessage = (chatId, text, options = {}) => {
      if (first) {
        first = false
        return new Promise((_resolve, reject) => {
          release = () => reject(networkError())
        })
      }
      return original(chatId, text, options)
    }
    const pending = harness.questions.onRequest(
      questionRequest(harness, [
        { id: 'q1', question: 'Reloaded copy', options: [{ label: 'A' }] },
      ]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => Object.keys(harness.state.state.questions).length === 1)
    // An unrelated failed write rolls the in-memory state back and detaches records.
    mkdirSync(`${harness.path}.tmp`)
    try {
      expect(() => harness.state.save()).toThrow()
    } finally {
      rmdirSync(`${harness.path}.tmp`)
    }
    release?.()
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = parseActionMarker(harness.telegram.sent.at(-1)?.text)
    expect(marker).toBeDefined()
    const persisted = new StateStore(harness.path).state.questions[marker?.callRef ?? '']
    expect(persisted?.copyId).toBe(marker?.copyId)
    await harness.questions.handleReply(
      marker?.callRef ?? '',
      marker?.copyId ?? '',
      'retried answer',
    )
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: [], custom: 'retried answer' }],
    })
  })

  it('passes an expired question through to the downstream answerer', async () => {
    const harness = createHarness({ questionTtlMs: 20 })
    harness.gateway.live = true
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const request = questionRequest(harness, [
      { id: 'q1', question: 'Expire me', options: [{ label: 'A' }] },
    ])
    const pending = harness.questions.onRequest(request, () => downstream.promise)
    await waitFor(() => Object.keys(harness.state.state.questions).length === 1)
    await new Promise((resolve) => setTimeout(resolve, 40))
    const guiAnswer = { answers: [{ id: 'q1', selected: ['A'] }] }
    downstream.resolve(guiAnswer)
    await expect(pending).resolves.toEqual(guiAnswer)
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
    // Observe the permanent delivery failure while the last GUI is still live.
    await waitFor(() => harness.telegram.sendAttempts >= 2)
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

  it('applies the admission deadline when the cap cannot carry the marker', async () => {
    const harness = createHarness({ maxTextChars: 25, approvalWaitMs: 15 })
    harness.gateway.live = true
    const session = harness.sessions.add(new FakeSession('session-a'))
    const pending = harness.approvals.onRequest(
      { agent: { id: 'session-a', session }, toolName: 'pwsh', reason: 'too long' },
      () => new Promise((resolve) => setTimeout(() => resolve('allowed-once'), 35)),
    )
    await expect(pending).resolves.toBe('unavailable')
  })

  it('keeps the whole approval scope under a small text cap', async () => {
    const harness = createHarness({ maxTextChars: 80 })
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Approval cap')
    const pending = harness.approvals.onRequest(
      {
        agent: { id: 'session-a', session },
        toolName: 'pwsh',
        reason: `Run ${'r'.repeat(300)}`,
      },
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 1)
    const parts = harness.telegram.sent
    for (const part of parts) expect([...(part.text ?? '')].length).toBeLessThanOrEqual(80)
    expect(parts.map((part) => part.text).join('')).toContain(`Run ${'r'.repeat(20)}`)
    // The buttons are enabled only after the whole scope reached the thread.
    await waitFor(() => harness.telegram.edited.some((edit) => edit.keyboard !== undefined))
    const enabled = harness.telegram.edited.filter((edit) => edit.keyboard !== undefined)
    expect(enabled).toHaveLength(1)
    expect(enabled[0]?.messageId).toBe(parts.at(-1)?.messageId)
    const marker = parseActionMarker(parts.at(-1)?.text)
    expect(marker).toBeDefined()
    await harness.approvals.handleCallback(
      'cb',
      marker?.callRef ?? '',
      marker?.copyId ?? '',
      'allow',
    )
    await expect(pending).resolves.toBe('allowed-once')
    await waitFor(() => harness.telegram.edited.length > 0)
    expect(harness.telegram.edited.at(-1)?.messageId).toBe(parts.at(-1)?.messageId)
  })

  it('starts the approval deadline at admission, before the send completes', async () => {
    const harness = createHarness({ approvalWaitMs: 100 })
    harness.gateway.live = false
    const gate = gateSends(harness)
    const pending = harness.approvals.onRequest(
      approvalRequest(harness),
      () => new Promise(() => undefined),
    )
    await new Promise((resolve) => setTimeout(resolve, 150))
    // The deadline settles the caller while the send is still blocked.
    await expect(pending).resolves.toBe('unavailable')
    gate.release()
  })

  it('offers an approval-intent question and an ordinary question concurrently', async () => {
    const harness = createHarness()
    const approval = harness.approvals.onRequest(
      approvalRequest(harness),
      () => new Promise(() => undefined),
    )
    const ordinary = harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Anything?', options: [{ label: 'No' }] }]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length >= 2)
    const approvalMessage = harness.telegram.sent.find((message) =>
      message.text.includes('Approval required'),
    )
    const questionMessage = harness.telegram.sent.find((message) =>
      message.text.includes('Anything?'),
    )
    const approvalMarker = parseActionMarker(approvalMessage?.text)
    const questionMarker = parseActionMarker(questionMessage?.text)
    await harness.approvals.handleCallback(
      'cb-approval',
      approvalMarker?.callRef ?? '',
      approvalMarker?.copyId ?? '',
      'allow',
    )
    await expect(approval).resolves.toBe('allowed-once')
    await harness.questions.handleReply(
      questionMarker?.callRef ?? '',
      questionMarker?.copyId ?? '',
      'no',
    )
    await expect(ordinary).resolves.toEqual({
      answers: [{ id: 'q1', selected: [], custom: 'no' }],
    })
  })

  it('keeps a delivered approval open when the GUI reports unavailable', async () => {
    const harness = createHarness()
    harness.gateway.live = true
    const downstream = deferred<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>()
    const pending = harness.approvals.onRequest(approvalRequest(harness), () => downstream.promise)
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = parseActionMarker(harness.telegram.sent.at(-1)?.text)
    downstream.resolve('unavailable')
    await new Promise((resolve) => setTimeout(resolve, 10))
    await harness.approvals.handleCallback(
      'cb',
      marker?.callRef ?? '',
      marker?.copyId ?? '',
      'allow',
    )
    await expect(pending).resolves.toBe('allowed-once')
  })

  it('returns a recorded decision when Allow lands before the send response', async () => {
    const harness = createHarness()
    const sends: { text: string; release(): void }[] = []
    harness.telegram.sendMessage = (chatId, text) =>
      new Promise((resolve) => {
        sends.push({
          text,
          release: () => resolve({ message_id: 90, chat: { id: chatId } }),
        })
      })
    const pending = harness.approvals.onRequest(
      approvalRequest(harness),
      () => new Promise(() => undefined),
    )
    await waitFor(() => sends.length > 0)
    const marker = parseActionMarker(sends[0]?.text)
    await harness.approvals.handleCallback(
      'cb',
      marker?.callRef ?? '',
      marker?.copyId ?? '',
      'allow',
    )
    await expect(pending).resolves.toBe('allowed-once')
    sends[0]?.release()
    await waitFor(() => harness.telegram.edited.some((edit) => edit.text.includes('Allowed once')))
  })

  it('claims a press before a held callback acknowledgement', async () => {
    const harness = createHarness()
    let releaseAck: ((value: boolean) => void) | undefined
    harness.telegram.answerCallbackQuery = () =>
      new Promise((resolve) => {
        releaseAck = resolve
      })
    const downstream = deferred<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>()
    const pending = harness.approvals.onRequest(approvalRequest(harness), () => downstream.promise)
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = parseActionMarker(harness.telegram.sent.at(-1)?.text)
    const press = harness.approvals.handleCallback(
      'cb',
      marker?.callRef ?? '',
      marker?.copyId ?? '',
      'allow',
    )
    downstream.resolve('rejected')
    releaseAck?.(true)
    await press
    await expect(pending).resolves.toBe('allowed-once')
  })

  it('keeps the decision visible when a settlement edit is near the cap', async () => {
    const harness = createHarness({ maxTextChars: 4000 })
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Long reason')
    const pending = harness.approvals.onRequest(
      {
        agent: { id: 'session-a', session },
        toolName: 'pwsh',
        reason: `Scope ${'r'.repeat(3900)}`,
      },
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
    await waitFor(() => harness.telegram.edited.some((edit) => edit.text.includes('Allowed once')))
    const edit = harness.telegram.edited.at(-1)
    expect(edit?.text).toContain('Allowed once')
    expect([...(edit?.text ?? '')].length).toBeLessThanOrEqual(4000)
    expect(parseActionMarker(edit?.text)).toBeDefined()
  })

  it('declines approval caps that cannot carry the full marker', async () => {
    for (const cap of [18, 19, 25, 30]) {
      const harness = createHarness({ maxTextChars: cap })
      const session = harness.sessions.add(new FakeSession('session-a'))
      harness.titles.titles.set('session-a', 'Tiny cap')
      await expect(
        harness.approvals.onRequest({ agent: { id: 'session-a', session }, toolName: 'pwsh' }, () =>
          Promise.resolve<'rejected'>('rejected'),
        ),
      ).resolves.toBe('rejected')
      expect(harness.telegram.sent).toEqual([])
    }
  })

  it('keeps the Telegram approval open when the downstream reports unavailable', async () => {
    const harness = createHarness()
    harness.gateway.live = true
    const downstream = deferred<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'>()
    const pending = harness.approvals.onRequest(approvalRequest(harness), () => downstream.promise)
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = parseActionMarker(harness.telegram.sent.at(-1)?.text)
    downstream.reject(new Error('unavailable'))
    await new Promise((resolve) => setTimeout(resolve, 10))
    await harness.approvals.handleCallback(
      'cb',
      marker?.callRef ?? '',
      marker?.copyId ?? '',
      'allow',
    )
    await expect(pending).resolves.toBe('allowed-once')
  })
})

describe('section 4 question contracts', () => {
  it('returns NO_PROVIDER when a permanent send failure leaves no answerer', async () => {
    const harness = createHarness()
    harness.telegram.sendErrors.push(networkError(), networkError())
    const pending = harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Nobody?', options: [{ label: 'A' }] }]),
      () => new Promise(() => undefined),
    )
    await expect(pending).rejects.toBe(NO_PROVIDER)
    expect(Object.values(harness.state.state.questions)[0]?.state).toBe('expired')
  })

  it('produces NO_PROVIDER when the last GUI disconnects after a permanent failure', async () => {
    const harness = createHarness()
    harness.gateway.live = true
    harness.telegram.sendErrors.push(networkError(), networkError())
    const pending = harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Outage?', options: [{ label: 'A' }] }]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sendAttempts >= 2)
    harness.gateway.live = false
    await expect(pending).rejects.toBe(NO_PROVIDER)
  })

  it('lets an earlier GUI answer win while a Telegram send is held open', async () => {
    const harness = createHarness()
    const gate = gateSends(harness)
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const pending = harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Race', options: [{ label: 'A' }] }]),
      () => downstream.promise,
    )
    await waitFor(() => Object.keys(harness.state.state.questions).length === 1)
    const record = Object.values(harness.state.state.questions)[0]
    const guiAnswer = { answers: [{ id: 'q1', selected: [], custom: 'GUI wins' }] }
    downstream.resolve(guiAnswer)
    await new Promise((resolve) => setTimeout(resolve, 10))
    // The late Telegram answer waits behind the held send; release it after the
    // GUI result has already claimed the call.
    const lateReply = harness.questions.handleReply(
      record?.callRef ?? '',
      record?.copyId ?? '',
      'Telegram loses',
    )
    gate.release()
    await expect(pending).resolves.toEqual(guiAnswer)
    await lateReply
    expect(harness.userQuestions.answers).toHaveLength(0)
    expect(harness.state.state.questions[record?.callRef ?? '']?.state).toBe('settled')
  })

  it('keeps the record open on a foreground ASK_TIMED_OUT and answers a later reply', async () => {
    const harness = createHarness()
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
    const signal = new AbortController()
    const pending = harness.questions.onRequest(
      {
        agent: { id: 'session-a', session },
        questions: [{ id: 'q1', question: 'Continue later?', options: [{ label: 'A' }] }],
        wait: { callId: 'call-1' },
        signal: signal.signal,
      },
      () => new Promise(() => undefined),
    )
    await waitFor(() => Object.keys(harness.state.state.questions).length === 1)
    const record = Object.values(harness.state.state.questions)[0]
    signal.abort({ code: 'ASK_TIMED_OUT' })
    await expect(pending).rejects.toMatchObject({ code: 'ASK_TIMED_OUT' })
    expect(harness.state.state.questions[record?.callRef ?? '']?.state).toBe('open')
    await harness.questions.handleReply(record?.callRef ?? '', record?.copyId ?? '', 'later reply')
    expect(harness.userQuestions.answers).toHaveLength(1)
    expect(harness.state.state.questions[record?.callRef ?? '']?.state).toBe('settled')
  })

  it('declines question caps that cannot carry the full marker', async () => {
    for (const cap of [18, 19, 25, 30]) {
      const harness = createHarness({ maxTextChars: cap })
      const answer = { answers: [{ id: 'q1', selected: [], custom: 'fallback' }] }
      await expect(
        harness.questions.onRequest(
          questionRequest(harness, [{ id: 'q1', question: 'Tiny', options: [{ label: 'A' }] }]),
          () => Promise.resolve(answer),
        ),
      ).resolves.toEqual(answer)
      expect(harness.telegram.sent).toEqual([])
    }
  })

  it('splits an oversized approval scope without dropping its final condition', async () => {
    const harness = createHarness()
    const detail = `${'scope line '.repeat(700)}FINAL CONDITION`
    const pending = harness.questions.onRequest(
      questionRequest(harness, [
        {
          id: 'q1',
          question: 'Approve the long scope?',
          detail,
          options: [{ label: 'Approve' }, { label: 'Reject' }],
          intent: { kind: 'approval', approve: 'Approve', reject: 'Reject' },
        },
      ]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 1)
    const parts = harness.telegram.sent.filter((message) => message.text.includes('[#'))
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.map((part) => part.text).join('\n')).toContain('FINAL CONDITION')
    const withKeyboard = parts.filter((part) => part.keyboard !== undefined)
    expect(withKeyboard).toHaveLength(1)
    expect(withKeyboard[0]).toBe(parts.at(-1))
    const marker = parseActionMarker(parts.at(-1)?.text)
    await harness.questions.handleCallback('cb', marker?.callRef ?? '', marker?.copyId ?? '', 0, 0)
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: ['Approve'] }],
    })
    await waitFor(() => harness.telegram.edited.length > 0)
    expect(harness.telegram.edited.at(-1)?.messageId).toBe(withKeyboard[0]?.messageId)
  })

  it('preserves a literal numbered prefix on an ordinary single question', async () => {
    const harness = createHarness()
    const pending = harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Anything?', options: [{ label: 'A' }] }]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    await harness.questions.handleReply(marker.callRef, marker.copyId, '1. Prepare slides')
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: [], custom: '1. Prepare slides' }],
    })
  })

  it('claims a press before a held callback acknowledgement', async () => {
    const harness = createHarness()
    let releaseAck: ((value: boolean) => void) | undefined
    harness.telegram.answerCallbackQuery = () =>
      new Promise((resolve) => {
        releaseAck = resolve
      })
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const pending = harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Claim first', options: [{ label: 'A' }] }]),
      () => downstream.promise,
    )
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    const press = harness.questions.handleCallback('cb', marker.callRef, marker.copyId, 0, 0)
    downstream.resolve({ answers: [{ id: 'q1', selected: [], custom: 'GUI later' }] })
    releaseAck?.(true)
    await press
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: ['A'] }],
    })
  })

  it('keeps the question answer visible when a settlement edit is near the cap', async () => {
    const harness = createHarness({ maxTextChars: 4000 })
    const pending = harness.questions.onRequest(
      questionRequest(harness, [
        { id: 'q1', question: `Huge question ${'q'.repeat(3800)}`, options: [{ label: 'A' }] },
      ]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    await harness.questions.handleReply(marker.callRef, marker.copyId, 'the answer')
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: [], custom: 'the answer' }],
    })
    await waitFor(() => harness.telegram.edited.some((edit) => edit.text.includes('Answered:')))
    const edit = harness.telegram.edited.at(-1)
    expect(edit?.text).toContain('the answer')
    expect([...(edit?.text ?? '')].length).toBeLessThanOrEqual(4000)
    expect(parseActionMarker(edit?.text)).toBeDefined()
  })

  it('produces or preserves NO_PROVIDER at expiry', async () => {
    const unanswered = createHarness({ questionTtlMs: 20 })
    const pending = unanswered.questions.onRequest(
      questionRequest(unanswered, [{ id: 'q1', question: 'Expire?', options: [{ label: 'A' }] }]),
      () => new Promise(() => undefined),
    )
    await expect(pending).rejects.toBe(NO_PROVIDER)

    const preserved = createHarness({ questionTtlMs: 20 })
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const second = preserved.questions.onRequest(
      questionRequest(preserved, [{ id: 'q1', question: 'Preserve?', options: [{ label: 'A' }] }]),
      () => downstream.promise,
    )
    downstream.reject(NO_PROVIDER)
    await expect(second).rejects.toBe(NO_PROVIDER)
  })

  it('runs an approval-intent and an ordinary question concurrently', async () => {
    const harness = createHarness()
    const approvalPending = harness.questions.onRequest(
      questionRequest(harness, [
        {
          id: 'approval-q',
          question: 'Approve the plan?',
          options: [{ label: 'Approve' }, { label: 'Reject' }],
          intent: { kind: 'approval', approve: 'Approve', reject: 'Reject' },
        },
      ]),
      () => new Promise(() => undefined),
    )
    const ordinaryPending = harness.questions.onRequest(
      questionRequest(harness, [
        { id: 'ordinary-q', question: 'Anything else?', options: [{ label: 'No' }] },
      ]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length >= 2)
    const approvalMessage = harness.telegram.sent.find((message) =>
      message.text.includes('Approve the plan?'),
    )
    const ordinaryMessage = harness.telegram.sent.find((message) =>
      message.text.includes('Anything else?'),
    )
    const approvalMarker = parseActionMarker(approvalMessage?.text)
    const ordinaryMarker = parseActionMarker(ordinaryMessage?.text)
    await harness.questions.handleReply(
      ordinaryMarker?.callRef ?? '',
      ordinaryMarker?.copyId ?? '',
      'just a note',
    )
    await expect(ordinaryPending).resolves.toEqual({
      answers: [{ id: 'ordinary-q', selected: [], custom: 'just a note' }],
    })
    await harness.questions.handleReply(
      approvalMarker?.callRef ?? '',
      approvalMarker?.copyId ?? '',
      'free text is not an approval',
    )
    expect(
      harness.telegram.sent.some((message) => message.text.includes('free text is refused')),
    ).toBe(true)
    await harness.questions.handleCallback(
      'cb',
      approvalMarker?.callRef ?? '',
      approvalMarker?.copyId ?? '',
      0,
      0,
    )
    await expect(approvalPending).resolves.toEqual({
      answers: [{ id: 'approval-q', selected: ['Approve'] }],
    })
  })

  it('answers a late reply only when the durable projection is open', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.controller.agents.set('session-a', { id: 'session-a', session })
    harness.controller.items = [
      {
        sessionId: 'session-a',
        projections: { values: { userQuestions: { pending: true } } },
      },
    ]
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
  })

  it('answers a cold session from its durable list projection', async () => {
    const harness = createHarness()
    const session = new FakeSession('session-a')
    harness.controller.agents.set('session-a', { id: 'session-a', session })
    harness.controller.items = [
      {
        sessionId: 'session-a',
        projections: {
          values: { userQuestions: { active: [{ callId: 'call-open', state: 'continued' }] } },
        },
      },
    ]
    // The session is not loaded; only the cached list projection is available.
    harness.sessions.map.delete('session-a')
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
  })

  it('does not wake a session for a missing call or an unrelated same-id tool', async () => {
    const missing = createHarness()
    const missingSession = missing.sessions.add(new FakeSession('session-a'))
    missing.controller.agents.set('session-a', { id: 'session-a', session: missingSession })
    missing.controller.items = [
      {
        sessionId: 'session-a',
        projections: { values: { userQuestions: { active: [], settled: [] } } },
      },
    ]
    missing.state.save((state) => {
      state.questions['ref12345'] = {
        callRef: 'ref12345',
        callId: 'call-missing',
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
    await missing.questions.handleCallback('cb', 'ref12345', 'copy12', 0, 0)
    expect(missing.userQuestions.answers).toHaveLength(0)
    expect(missing.state.state.questions['ref12345']?.state).toBe('expired')

    const unrelated = createHarness()
    const unrelatedSession = unrelated.sessions.add(
      new FakeSession('session-a', {
        events: [event('tool/call', { callId: 'call-open', name: 'Bash' })],
      }),
    )
    unrelated.controller.agents.set('session-a', {
      id: 'session-a',
      session: unrelatedSession,
    })
    unrelated.state.save((state) => {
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
    await expect(
      unrelated.questions.handleCallback('cb', 'ref12345', 'copy12', 0, 0),
    ).rejects.toBeInstanceOf(QuestionAnswerDeferredError)
    expect(unrelated.userQuestions.answers).toHaveLength(0)
  })

  it('does not retry a detached question after its current record expires', async () => {
    const harness = createHarness()
    let firstReject: (() => void) | undefined
    let attempts = 0
    const original = harness.telegram.sendMessage.bind(harness.telegram)
    harness.telegram.sendMessage = (chatId, text, options) => {
      attempts += 1
      if (attempts === 1) {
        return new Promise((_resolve, reject) => {
          firstReject = () => reject(networkError())
        })
      }
      return original(chatId, text, options)
    }
    const pending = harness.questions.onRequest(
      questionRequest(harness, [
        { id: 'q1', question: 'Keep going?', options: [{ label: 'Yes' }] },
      ]),
      () => new Promise(() => undefined),
    )
    void pending.catch(() => undefined)
    await waitFor(() => Object.keys(harness.state.state.questions).length === 1)
    const callRef = Object.keys(harness.state.state.questions)[0] ?? ''
    harness.state.save((state) => {
      state.questions[callRef]!.state = 'expired'
    })
    firstReject?.()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(attempts).toBe(1)
    expect(harness.state.state.questions[callRef]?.state).toBe('expired')
  })

  it('does not close an open question when the durable lookup is indeterminate', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(
      new FakeSession('session-a', {
        events: [event('tool/call', { callId: 'call-open', name: 'Bash' })],
      }),
    )
    harness.controller.agents.set('session-a', { id: 'session-a', session })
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
    await expect(
      harness.questions.handleCallback('cb', 'ref12345', 'copy12', 0, 0),
    ).rejects.toBeInstanceOf(QuestionAnswerDeferredError)
    expect(harness.userQuestions.answers).toHaveLength(0)
    expect(harness.state.state.questions['ref12345']?.state).toBe('open')
  })

  it('does not submit empty siblings when an approval press lands in a batch', async () => {
    const harness = createHarness()
    const pending = harness.questions.onRequest(
      questionRequest(harness, [
        {
          id: 'approve',
          question: 'Apply the change?',
          options: [{ label: 'Allow' }, { label: 'Deny' }],
          intent: { kind: 'approval', approve: 'Allow', reject: 'Deny' },
        },
        { id: 'extra', question: 'Anything else?', options: [{ label: 'Yes' }] },
      ]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    await harness.questions.handleCallback('cb', marker.callRef, marker.copyId, 0, 0)
    expect(harness.userQuestions.answers).toHaveLength(0)
    expect(harness.state.state.questions[marker.callRef]?.state).toBe('open')
    await harness.questions.handleCallback('cb2', marker.callRef, marker.copyId, 1, 0)
    await harness.questions.handleDone('cb3', marker.callRef, marker.copyId)
    await expect(pending).resolves.toEqual({
      answers: [
        { id: 'approve', selected: ['Allow'] },
        { id: 'extra', selected: ['Yes'] },
      ],
    })
  })

  it('sizes approval parts against a small configured cap', async () => {
    const harness = createHarness({ maxTextChars: 120 })
    const detail = `${'scope line '.repeat(70)}FINAL CONDITION`
    const pending = harness.questions.onRequest(
      questionRequest(harness, [
        {
          id: 'q1',
          question: 'Approve the long scope?',
          detail,
          options: [{ label: 'Approve' }, { label: 'Reject' }],
          intent: { kind: 'approval', approve: 'Approve', reject: 'Reject' },
        },
      ]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 1)
    const parts = harness.telegram.sent.filter((message) => message.text.includes('[#'))
    expect(parts.length).toBeGreaterThan(1)
    for (const part of parts) expect([...part.text].length).toBeLessThanOrEqual(120)
    expect(parts.map((part) => part.text).join('')).toContain('FINAL CONDITION')
    const withKeyboard = parts.filter((part) => part.keyboard !== undefined)
    expect(withKeyboard).toHaveLength(1)
    expect(withKeyboard[0]).toBe(parts.at(-1))
    const marker = parseActionMarker(parts.at(-1)?.text)
    await harness.questions.handleCallback('cb', marker?.callRef ?? '', marker?.copyId ?? '', 0, 0)
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: ['Approve'] }],
    })
  })

  it('keeps question and approval notices unformatted', async () => {
    const harness = createHarness()
    void harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }] }]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 0)
    expect(harness.telegram.sent[0]?.parseMode).toBeUndefined()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.approvals
      .onRequest(
        { agent: { id: 'session-a', session }, toolName: 'pwsh', reason: '**scope**' },
        () => new Promise(() => undefined),
      )
      .catch(() => undefined)
    await waitFor(() => harness.telegram.sent.length > 1)
    expect(harness.telegram.sent.at(-1)?.parseMode).toBeUndefined()
    expect(harness.telegram.sent.at(-1)?.text).toContain('**scope**')
  })

  it('keeps option buttons for a short question at a small cap', async () => {
    const harness = createHarness({ maxTextChars: 100 })
    const pending = harness.questions.onRequest(
      questionRequest(harness, [
        { id: 'q1', question: 'Choose', options: [{ label: 'A' }, { label: 'B' }] },
      ]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 0)
    const sent = harness.telegram.sent.at(-1)
    expect(sent?.keyboard).toBeDefined()
    expect(parseActionMarker(sent?.text)).toBeDefined()
    const marker = parseActionMarker(sent?.text)
    await harness.questions.handleCallback('cb', marker?.callRef ?? '', marker?.copyId ?? '', 0, 0)
    await expect(pending).resolves.toEqual({ answers: [{ id: 'q1', selected: ['A'] }] })
  })

  it('rejects a whitespace-only numbered answer', () => {
    expect(parseNumberedReply('1. \n2. B', 2)).toBeUndefined()
  })

  it('applies a replayed multi-select callback only once', async () => {
    const harness = createHarness()
    void harness.questions.onRequest(
      questionRequest(harness, [
        {
          id: 'q1',
          question: 'Pick many',
          options: [{ label: 'A' }, { label: 'B' }],
          multiSelect: true,
        },
      ]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    await harness.questions.handleCallback('same-cb', marker.callRef, marker.copyId, 0, 0)
    await harness.questions.handleCallback('same-cb', marker.callRef, marker.copyId, 0, 0)
    expect(harness.state.state.questions[marker.callRef]?.selections[0]).toEqual(['A'])
  })

  it('truncates a long custom answer but still removes the keyboard', async () => {
    const harness = createHarness({ maxTextChars: 200 })
    const pending = harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Why?', options: [{ label: 'A' }] }]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    await harness.questions.handleReply(marker.callRef, marker.copyId, 'x'.repeat(3500))
    await pending
    await waitFor(() => harness.telegram.edited.length > 0)
    const edited = harness.telegram.edited.at(-1)
    expect(edited?.text).toContain('Answered:')
    expect(parseActionMarker(edited?.text)).toBeDefined()
    expect([...(edited?.text ?? '')].length).toBeLessThanOrEqual(200)
  })

  it('declines a new offer before the question cap can evict a live waiter', async () => {
    const harness = createHarness()
    harness.state.save((state) => {
      for (let index = 0; index < MAX_QUESTIONS; index += 1) {
        state.questions[`ref${String(index).padStart(5, '0')}`] = {
          callRef: `ref${String(index).padStart(5, '0')}`,
          callId: `call-${String(index)}`,
          sessionId: 'session-a',
          threadId: 10,
          copyId: 'copy12',
          messageId: 5,
          questions: [{ id: 'q1', question: 'Old?', options: [], multiSelect: false }],
          selections: [[]],
          state: 'open',
          createdAt: 0,
          updatedAt: 0,
        }
      }
    })
    void harness.questions
      .onRequest(
        questionRequest(harness, [{ id: 'q1', question: 'New?', options: [{ label: 'A' }] }]),
        () => new Promise(() => undefined),
      )
      .catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(harness.telegram.sent).toHaveLength(0)
    expect(Object.keys(harness.state.state.questions)).toHaveLength(MAX_QUESTIONS)
  })

  it('applies the admission deadline even while waiting for a GUI after send failure', async () => {
    const harness = createHarness({ approvalWaitMs: 60 })
    harness.gateway.live = true
    harness.telegram.sendErrors.push(networkError())
    harness.telegram.sendErrors.push(networkError())
    const session = harness.sessions.add(new FakeSession('session-a'))
    const pending = harness.approvals.onRequest(
      { agent: { id: 'session-a', session }, toolName: 'pwsh', reason: 'deadline test' },
      () => new Promise((resolve) => setTimeout(() => resolve('allowed-once'), 200)),
    )
    await expect(pending).resolves.toBe('unavailable')
  })

  it('updates the durable record by callRef after rollback and a failed send', async () => {
    const harness = createHarness()
    harness.gateway.live = true
    const gate = gateSends(harness)
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const pending = harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Rollback', options: [{ label: 'A' }] }]),
      () => downstream.promise,
    )
    await waitFor(() => Object.keys(harness.state.state.questions).length === 1)
    const record = Object.values(harness.state.state.questions)[0]
    mkdirSync(`${harness.path}.tmp`)
    try {
      expect(() => harness.state.save()).toThrow()
    } finally {
      rmdirSync(`${harness.path}.tmp`)
    }
    harness.telegram.sendErrors.push(networkError(), networkError())
    gate.release()
    await waitFor(() => harness.telegram.sendAttempts >= 2)
    const guiAnswer = { answers: [{ id: 'q1', selected: [], custom: 'GUI answer' }] }
    downstream.resolve(guiAnswer)
    await expect(pending).resolves.toEqual(guiAnswer)
    const persisted = new StateStore(harness.path).state.questions[record?.callRef ?? '']
    expect(persisted?.state).toBe('settled')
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

describe('section 4 rework regressions', () => {
  function approvalRequest(harness: Harness, reason = 'run the deployment command') {
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Approval session')
    return { agent: { id: 'session-a', session }, toolName: 'pwsh', reason }
  }

  it('detaches an ASK_TIMED_OUT waiter during one topic lookup and keeps the durable call', async () => {
    const harness = createHarness()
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
    const originalEnsure = harness.topics.ensure.bind(harness.topics)
    let lookups = 0
    let release: (() => void) | undefined
    harness.topics.ensure = (sessionId, title) => {
      lookups += 1
      return new Promise((resolve) => {
        release = () => {
          void originalEnsure(sessionId, title).then(resolve)
        }
      })
    }
    const signal = new AbortController()
    const pending = harness.questions.onRequest(
      {
        agent: { id: 'session-a', session },
        questions: [{ id: 'q1', question: 'Continue later?', options: [{ label: 'A' }] }],
        wait: { callId: 'call-1' },
        signal: signal.signal,
      },
      () => new Promise(() => undefined),
    )
    await waitFor(() => lookups === 1)
    signal.abort({ code: 'ASK_TIMED_OUT' })
    await expect(pending).rejects.toMatchObject({ code: 'ASK_TIMED_OUT' })
    release?.()
    await waitFor(() => harness.telegram.sent.length > 0)
    expect(lookups).toBe(1)
    const marker = firstMarker(harness)
    const record = harness.state.state.questions[marker.callRef]
    expect(record?.state).toBe('open')
    expect(record?.callId).toBe('call-1')
    // The eventual reply goes through the durable answerLate path.
    await harness.questions.handleReply(marker.callRef, marker.copyId, 'later reply')
    expect(harness.userQuestions.answers).toHaveLength(1)
    expect(harness.state.state.questions[marker.callRef]?.state).toBe('settled')
  })

  it('restarts a split approval in a replacement thread before enabling its buttons', async () => {
    const harness = createHarness({ maxTextChars: 120 })
    const original = harness.telegram.sendMessage.bind(harness.telegram)
    let sends = 0
    harness.telegram.sendMessage = (chatId, text, options = {}) => {
      sends += 1
      if (sends === 2) return Promise.reject(threadMissingError())
      return original(chatId, text, options)
    }
    const pending = harness.approvals.onRequest(
      approvalRequest(harness, `${'scope line '.repeat(40)}FINAL CONDITION`),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.edited.some((edit) => edit.keyboard !== undefined))
    const replacement = harness.state.state.topics['session-a']?.threadId
    expect(replacement).toBeDefined()
    expect(replacement).not.toBe(10)
    const enabled = harness.telegram.edited.find((edit) => edit.keyboard !== undefined)
    expect(enabled).toBeDefined()
    const keyboardMarker = parseActionMarker(enabled?.text)
    expect(keyboardMarker).toBeDefined()
    const enabledSend = harness.telegram.sent.find(
      (message) => message.messageId === enabled?.messageId,
    )
    expect(enabledSend?.threadId).toBe(replacement)
    // The scope and the final part share the fresh copy in the replacement thread.
    const scoped = harness.telegram.sent.filter(
      (message) =>
        message.threadId === replacement &&
        parseActionMarker(message.text)?.copyId === keyboardMarker?.copyId,
    )
    expect(scoped.length).toBeGreaterThan(1)
    expect(scoped.map((message) => message.text).join('')).toContain('FINAL CONDITION')
    await harness.approvals.handleCallback(
      'cb',
      keyboardMarker?.callRef ?? '',
      keyboardMarker?.copyId ?? '',
      'allow',
    )
    await expect(pending).resolves.toBe('allowed-once')
  })

  it('keeps an outage wait alive past the Telegram TTL when no copy exists', async () => {
    const harness = createHarness({ questionTtlMs: 20, maxTextChars: 25 })
    harness.gateway.live = true
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const pending = harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Too small', options: [] }]),
      () => downstream.promise,
    )
    let settled = false
    void pending.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(settled).toBe(false)
    const answer = { answers: [{ id: 'q1', selected: [], custom: 'live GUI' }] }
    downstream.resolve(answer)
    await expect(pending).resolves.toEqual(answer)
  })

  it('cancels a no-copy outage wait through the request signal', async () => {
    const harness = createHarness({ maxTextChars: 25 })
    harness.gateway.live = true
    const signal = new AbortController()
    const pending = harness.questions.onRequest(
      {
        ...questionRequest(harness, [{ id: 'q1', question: 'Too small', options: [] }]),
        signal: signal.signal,
      },
      () => new Promise(() => undefined),
    )
    await new Promise((resolve) => setTimeout(resolve, 10))
    signal.abort({ code: 'ASK_TIMED_OUT' })
    await expect(pending).rejects.toMatchObject({ code: 'ASK_TIMED_OUT' })
  })

  it('routes an unpersistable offer through the no-offer fallback for a live GUI', async () => {
    const harness = createHarness()
    harness.gateway.live = true
    const first = harness.questions.onRequest(
      questionRequest(harness, [
        { id: 'q0', question: 'Warm the topic', options: [{ label: 'A' }] },
      ]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 0)
    const warm = firstMarker(harness)
    await harness.questions.handleReply(warm.callRef, warm.copyId, 'warm')
    await expect(first).resolves.toBeDefined()
    const sentBefore = harness.telegram.sent.length
    mkdirSync(`${harness.path}.tmp`)
    const downstream = deferred<AskUserQuestionAnswerLike>()
    try {
      const pending = harness.questions.onRequest(
        questionRequest(harness, [{ id: 'q1', question: 'Persist?', options: [{ label: 'A' }] }]),
        () => downstream.promise,
      )
      await new Promise((resolve) => setTimeout(resolve, 10))
      const answer = { answers: [{ id: 'q1', selected: [], custom: 'GUI after failure' }] }
      downstream.resolve(answer)
      await expect(pending).resolves.toEqual(answer)
    } finally {
      rmdirSync(`${harness.path}.tmp`)
    }
    expect(harness.telegram.sent.length).toBe(sentBefore)
  })

  it('settles NO_PROVIDER for an unusable marker with no live answerer', async () => {
    const harness = createHarness({ maxTextChars: 25 })
    const pending = harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Too small', options: [] }]),
      () => new Promise(() => undefined),
    )
    await expect(pending).rejects.toBe(NO_PROVIDER)
  })

  it('offers Telegram after a synchronous downstream throw for questions and approvals', async () => {
    const questions = createHarness()
    let pendingQuestion: Promise<AskUserQuestionAnswerLike> | undefined
    expect(() => {
      pendingQuestion = questions.questions.onRequest(
        questionRequest(questions, [{ id: 'q1', question: 'Sync?', options: [{ label: 'A' }] }]),
        () => {
          throw new Error('synchronous downstream failure')
        },
      )
    }).not.toThrow()
    await waitFor(() => questions.telegram.sent.length > 0)
    const marker = firstMarker(questions)
    await questions.questions.handleCallback('cb', marker.callRef, marker.copyId, 0, 0)
    await expect(pendingQuestion).resolves.toEqual({ answers: [{ id: 'q1', selected: ['A'] }] })

    const approvals = createHarness()
    const pendingApproval = approvals.approvals.onRequest(approvalRequest(approvals), () => {
      throw new Error('synchronous downstream failure')
    })
    await waitFor(() => approvals.telegram.sent.length > 0)
    const approvalMarker = parseActionMarker(approvals.telegram.sent.at(-1)?.text)
    await waitFor(() => approvals.telegram.edited.some((edit) => edit.keyboard !== undefined))
    await approvals.approvals.handleCallback(
      'cb',
      approvalMarker?.callRef ?? '',
      approvalMarker?.copyId ?? '',
      'allow',
    )
    await expect(pendingApproval).resolves.toBe('allowed-once')
  })

  it('records the terminal approval decision after a permanent send failure', async () => {
    const harness = createHarness({ maxTextChars: 120, approvalWaitMs: 60 })
    harness.gateway.live = true
    const original = harness.telegram.sendMessage.bind(harness.telegram)
    let sends = 0
    harness.telegram.sendMessage = (chatId, text, options = {}) => {
      sends += 1
      if (sends >= 2) return Promise.reject(networkError())
      return original(chatId, text, options)
    }
    const pending = harness.approvals.onRequest(
      approvalRequest(harness, `${'scope line '.repeat(40)}FINAL CONDITION`),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    await expect(pending).resolves.toBe('unavailable')
    expect(harness.approvals.decisionOf(marker.callRef)).toBe('unavailable')
  })

  it('lets a GUI answer claimed first own the render over a later press', async () => {
    const harness = createHarness()
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const pending = harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Race', options: [{ label: 'A' }] }]),
      () => downstream.promise,
    )
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    const guiAnswer = { answers: [{ id: 'q1', selected: [], custom: 'GUI first' }] }
    downstream.resolve(guiAnswer)
    // Let the GUI wrapper observe and claim before the press is dispatched.
    await Promise.resolve()
    await harness.questions.handleCallback('late', marker.callRef, marker.copyId, 0, 1)
    await expect(pending).resolves.toEqual(guiAnswer)
    expect(harness.userQuestions.answers).toHaveLength(0)
    await waitFor(() => harness.telegram.edited.some((edit) => edit.text.includes('Web GUI')))
    expect(
      harness.telegram.edited.some(
        (edit) => edit.text.startsWith('Answered:') && !edit.text.includes('Web GUI'),
      ),
    ).toBe(false)
  })

  it('clears the keyboard on a press-reported message after a lost send response', async () => {
    const harness = createHarness()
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
    harness.state.save((state) => {
      state.questions['ref12345'] = {
        callRef: 'ref12345',
        callId: 'call-open',
        sessionId: 'session-a',
        threadId: 3,
        copyId: 'copy12',
        messageId: null,
        questions: [
          { id: 'q1', question: 'Continue?', options: [{ label: 'Yes' }], multiSelect: false },
        ],
        selections: [[]],
        state: 'open',
        createdAt: 0,
        updatedAt: 0,
      }
    })
    await harness.questions.handleCallback('cb', 'ref12345', 'copy12', 0, 0, 555)
    expect(harness.userQuestions.answers).toHaveLength(1)
    await waitFor(() => harness.telegram.edited.length > 0)
    expect(harness.telegram.edited.at(-1)?.messageId).toBe(555)
    expect(harness.telegram.edited.at(-1)?.keyboard).toEqual(null)
  })

  it('retries the terminal keyboard-removal edit after a rate limit', async () => {
    const harness = createHarness()
    const pending = harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Retry edit?', options: [{ label: 'A' }] }]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.sent.length > 0)
    const marker = firstMarker(harness)
    harness.telegram.editErrors.push(
      new TelegramError('rate-limited', 'editMessageText: rate limited', 5),
    )
    await harness.questions.handleReply(marker.callRef, marker.copyId, 'answer')
    await expect(pending).resolves.toBeDefined()
    await waitFor(() => harness.telegram.edited.length > 0)
    expect(harness.telegram.edited.at(-1)?.messageId).toBe(marker.messageId)
    expect(harness.telegram.edited.at(-1)?.keyboard).toEqual(null)
  })

  it('prunes expired continued records before applying the question cap', async () => {
    const harness = createHarness({ questionTtlMs: 10 })
    harness.state.save((state) => {
      for (let index = 0; index < MAX_QUESTIONS; index += 1) {
        state.questions[`ref${String(index).padStart(5, '0')}`] = {
          callRef: `ref${String(index).padStart(5, '0')}`,
          callId: `call-${String(index)}`,
          sessionId: 'session-a',
          threadId: 10,
          copyId: 'copy12',
          messageId: null,
          questions: [{ id: 'q1', question: 'Old?', options: [], multiSelect: false }],
          selections: [[]],
          state: 'open',
          createdAt: 0,
          updatedAt: 0,
        }
      }
    })
    harness.clock.time = 100
    void harness.questions
      .onRequest(
        questionRequest(harness, [{ id: 'q1', question: 'New?', options: [{ label: 'A' }] }]),
        () => new Promise(() => undefined),
      )
      .catch(() => undefined)
    await waitFor(() => harness.telegram.sent.length > 0)
    const open = Object.values(harness.state.state.questions).filter(
      (record) => record.state === 'open',
    )
    expect(open).toHaveLength(1)
  })

  it('survives a failed expiry write, releases the waiter, and retries', async () => {
    const harness = createHarness({ questionTtlMs: 30 })
    const pending = harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Expire later', options: [{ label: 'A' }] }]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => Object.values(harness.state.state.questions)[0]?.messageId != null)
    const callRef = Object.keys(harness.state.state.questions)[0] ?? ''
    mkdirSync(`${harness.path}.tmp`)
    await expect(pending).rejects.toBe(NO_PROVIDER)
    rmdirSync(`${harness.path}.tmp`)
    await waitFor(() => harness.state.state.questions[callRef]?.state === 'expired', 1000)
  })

  it('retires live offers before the store is revoked', async () => {
    const harness = createHarness()
    const pending = harness.questions.onRequest(
      questionRequest(harness, [{ id: 'q1', question: 'Stop?', options: [{ label: 'A' }] }]),
      () => new Promise(() => undefined),
    )
    await waitFor(() => Object.keys(harness.state.state.questions).length === 1)
    const callRef = Object.keys(harness.state.state.questions)[0] ?? ''
    harness.bridge.stop()
    await expect(pending).rejects.toBe(NO_PROVIDER)
    expect(harness.state.state.questions[callRef]?.state).toBe('expired')
  })

  it('persists the repaired destination thread and accepts a reply quoted there', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Repaired question')
    await harness.topics.ensure('session-a', 'Repaired question')
    harness.telegram.sendErrors.push(threadMissingError())
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const pending = harness.questions.onRequest(
      { agent: { id: 'session-a', session }, questions: [{ id: 'q1', question: 'Say it?' }] },
      () => downstream.promise,
    )
    await waitFor(() =>
      Object.values(harness.state.state.questions).some((record) => record.messageId !== null),
    )
    const record = Object.values(harness.state.state.questions)[0]
    const repaired = harness.state.state.topics['session-a']?.threadId ?? undefined
    expect(record?.threadId).toBe(repaired)
    expect(record?.threadId).not.toBe(10)
    const sent = firstMarker(harness)
    await harness.bridge.handleUpdates([
      messageUpdate(1, {
        text: 'here is my answer',
        threadId: repaired,
        chatId: harness.chatId,
        replyTo: { text: sent.text, threadId: repaired, messageId: sent.messageId },
      }),
    ])
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: [], custom: 'here is my answer' }],
    })
  })

  it('passes an excluded child a delayed downstream answer unchanged', async () => {
    const harness = createHarness()
    const child = harness.sessions.add(
      new FakeSession('child-session', { parentSession: 'root-session' }),
    )
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const pending = harness.questions.onRequest(
      {
        agent: { id: 'child-session', session: child },
        questions: [{ id: 'q1', question: 'Pick' }],
      },
      () => downstream.promise,
    )
    let settled = false
    void pending.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(settled).toBe(false)
    expect(harness.telegram.sent).toEqual([])
    const answer = { answers: [{ id: 'q1', selected: ['Yes'] }] }
    downstream.resolve(answer)
    await expect(pending).resolves.toEqual(answer)
  })

  it('refuses a substantive approval decision after the admission deadline', async () => {
    const harness = createHarness({ approvalWaitMs: 1000 })
    const pending = harness.approvals.onRequest(
      approvalRequest(harness, 'deadline check'),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.edited.some((edit) => edit.keyboard !== undefined))
    const enabled = harness.telegram.edited.find((edit) => edit.keyboard !== undefined)
    const marker = parseActionMarker(enabled?.text)
    harness.clock.time = 2000
    await harness.approvals.handleCallback(
      'cb',
      marker?.callRef ?? '',
      marker?.copyId ?? '',
      'allow',
    )
    await expect(pending).resolves.toBe('unavailable')
  })

  it('fits an emoji-heavy approval against both limits before enabling Allow', async () => {
    const harness = createHarness({ maxTextChars: 4096 })
    const pending = harness.approvals.onRequest(
      approvalRequest(harness, `${'😀'.repeat(2100)} FINAL CONDITION`),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.edited.some((edit) => edit.keyboard !== undefined))
    const enabled = harness.telegram.edited.find((edit) => edit.keyboard !== undefined)
    expect(enabled?.text).toContain('FINAL CONDITION')
    expect(enabled?.text).toContain('[#')
    const scoped = harness.telegram.sent.filter((message) => parseActionMarker(message.text))
    expect(scoped.some((message) => message.text.includes('FINAL CONDITION'))).toBe(true)
    expect(scoped.every((message) => message.text.length <= 4096)).toBe(true)
    void pending
  })

  it('retries a keyboard activation whose first outcome was unknown', async () => {
    const harness = createHarness()
    harness.telegram.editErrors.push(networkError())
    harness.approvals.onRequest(
      approvalRequest(harness, 'unknown keyboard'),
      () => new Promise(() => undefined),
    )
    await waitFor(() => harness.telegram.edited.some((edit) => edit.keyboard !== undefined))
    const enabled = harness.telegram.edited.find((edit) => edit.keyboard !== undefined)
    expect(parseActionMarker(enabled?.text)?.callRef).toBeDefined()
  })

  it('keeps a terminal keyboard removal pending across two rate limits', async () => {
    const harness = createHarness()
    const request = questionRequest(harness, [
      { id: 'q1', question: 'Pick', options: [{ label: 'A' }] },
    ])
    const pending = harness.questions.onRequest(request, () => new Promise(() => undefined))
    await waitFor(() => Object.values(harness.state.state.questions)[0]?.messageId != null)
    const record = Object.values(harness.state.state.questions)[0]
    harness.telegram.editErrors.push(
      new TelegramError('rate-limited', 'limited', 1),
      new TelegramError('rate-limited', 'limited', 1),
    )
    await harness.questions.handleReply(record?.callRef ?? '', record?.copyId ?? '', 'A')
    await waitFor(() => harness.telegram.edited.some((edit) => edit.keyboard === null))
    expect(harness.state.state.questions[record?.callRef ?? '']?.state).toBe('settled')
    void pending
  })

  it('accepts a reply quoting any delivered part of the current copy', async () => {
    const harness = createHarness({ maxTextChars: 90 })
    const request = questionRequest(harness, [
      { id: 'q1', question: 'Long question', detail: 'detail '.repeat(40) },
    ])
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const pending = harness.questions.onRequest(request, () => downstream.promise)
    await waitFor(
      () => (Object.values(harness.state.state.questions)[0]?.messageIds.length ?? 0) > 1,
    )
    const record = Object.values(harness.state.state.questions)[0]
    const firstId = record?.messageIds[0] ?? 0
    const firstPart = harness.telegram.sent.find((message) => message.messageId === firstId)
    await harness.bridge.handleUpdates([
      messageUpdate(1, {
        text: 'answer to the first part',
        threadId: record?.threadId,
        chatId: harness.chatId,
        replyTo: {
          text: firstPart?.text ?? '',
          threadId: record?.threadId,
          messageId: firstId,
        },
      }),
    ])
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: [], custom: 'answer to the first part' }],
    })
  })

  it('reserves a winning GUI answer while its terminal write is retried', async () => {
    const harness = createHarness()
    const request = questionRequest(harness, [
      { id: 'q1', question: 'Retry write', options: [{ label: 'A' }] },
    ])
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const pending = harness.questions.onRequest(request, () => downstream.promise)
    await waitFor(() => Object.values(harness.state.state.questions)[0]?.messageId != null)
    const answer = { answers: [{ id: 'q1', selected: ['A'] }] }
    mkdirSync(`${harness.path}.tmp`)
    let settled = false
    void pending.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    downstream.resolve(answer)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(settled).toBe(false)
    rmdirSync(`${harness.path}.tmp`)
    await expect(pending).resolves.toEqual(answer)
  })

  it('hands a live GUI answer back when the bridge stops', async () => {
    const harness = createHarness()
    harness.gateway.live = true
    const request = questionRequest(harness, [
      { id: 'q1', question: 'Stop handback', options: [{ label: 'A' }] },
    ])
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const pending = harness.questions.onRequest(request, () => downstream.promise)
    await waitFor(() => Object.values(harness.state.state.questions)[0]?.messageId != null)
    let settled = false
    void pending.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    harness.bridge.stop()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(settled).toBe(false)
    const answer = { answers: [{ id: 'q1', selected: ['A'] }] }
    downstream.resolve(answer)
    await expect(pending).resolves.toEqual(answer)
  })

  it('persists the repaired destination before the redirected question send returns', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Redirected question')
    await harness.topics.ensure('session-a', 'Redirected question')
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const original = harness.telegram.sendMessage.bind(harness.telegram)
    let sends = 0
    harness.telegram.sendMessage = async (...args) => {
      sends += 1
      if (sends === 1) return Promise.reject(threadMissingError())
      if (sends === 2) await gate
      return original(...args)
    }
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const pending = harness.questions.onRequest(
      { agent: { id: 'session-a', session }, questions: [{ id: 'q1', question: 'Pick' }] },
      () => downstream.promise,
    )
    await waitFor(() => {
      const record = Object.values(harness.state.state.questions)[0]
      return record !== undefined && record.threadId !== 10
    })
    const record = Object.values(harness.state.state.questions)[0]
    expect(record?.threadId).not.toBe(10)
    release?.()
    await waitFor(() => record?.messageId != null)
    await harness.questions.handleReply(record?.callRef ?? '', record?.copyId ?? '', 'answer')
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: [], custom: 'answer' }],
    })
  })

  it('releases a declined question at its timeout while the same lookup persists the offer', async () => {
    const harness = createHarness()
    const session = harness.sessions.add(new FakeSession('session-a'))
    const original = harness.topics.ensure.bind(harness.topics)
    let releaseLookup: (() => void) | undefined
    harness.topics.ensure = ((sessionId, title, state) =>
      new Promise((resolve) => {
        releaseLookup = () => {
          void original(sessionId, title, state).then(resolve)
        }
      })) as typeof harness.topics.ensure
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const signal = new AbortController()
    const pending = harness.questions.onRequest(
      {
        agent: { id: 'session-a', session },
        questions: [{ id: 'q1', question: 'Decline', options: [{ label: 'A' }] }],
        signal: signal.signal,
      },
      () => downstream.promise,
    )
    downstream.reject(new Error('the GUI declined'))
    await new Promise((resolve) => setTimeout(resolve, 5))
    signal.abort({ code: 'ASK_TIMED_OUT' })
    await expect(pending).rejects.toMatchObject({ code: 'ASK_TIMED_OUT' })
    releaseLookup?.()
    await waitFor(() => Object.keys(harness.state.state.questions).length === 1)
    expect(harness.telegram.sent.some((message) => message.text.includes('Decline'))).toBe(true)
  })

  it('keeps a timely text answer retryable past the copy TTL', async () => {
    const harness = createHarness({ questionTtlMs: 10 })
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Retry reply')
    await harness.topics.ensure('session-a', 'Retry reply')
    const threadId = harness.state.state.topics['session-a']?.threadId ?? 0
    harness.state.save((state) => {
      state.questions.retry = {
        callRef: 'retry',
        callId: 'call-retry',
        sessionId: 'session-a',
        threadId,
        copyId: 'copy12',
        messageId: 5,
        messageIds: [5],
        questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }], multiSelect: false }],
        selections: [[]],
        state: 'open',
        createdAt: 0,
        updatedAt: 0,
      }
    })
    const outcomes: ('error' | 'answered')[] = ['error', 'answered']
    harness.lateAnswer = async () => outcomes.shift() ?? 'answered'
    await expect(harness.questions.handleReply('retry', 'copy12', 'answer')).rejects.toBeInstanceOf(
      QuestionAnswerDeferredError,
    )
    harness.clock.time = 1000
    harness.questions.reconcileExpiry()
    expect(harness.state.state.questions.retry?.state).toBe('open')
    expect(harness.state.state.questions.retry?.replyPending).toBe(true)
    await harness.questions.handleReply('retry', 'copy12', 'answer')
    expect(harness.state.state.questions.retry?.state).toBe('settled')
  })

  it('keeps a deferred late answer from stalling an independent call', async () => {
    const harness = createHarness()
    await harness.bridge.start()
    const session = harness.sessions.add(new FakeSession('session-a'))
    harness.titles.titles.set('session-a', 'Deferred drain')
    const threadId = await harness.topics
      .ensure('session-a', 'Deferred drain')
      .then((topic) => topic?.threadId ?? 0)
    const makeRecord = (callRef: string, callId: string, copyId: string) => ({
      callRef,
      callId,
      sessionId: 'session-a',
      threadId,
      copyId,
      messageId: 5,
      messageIds: [5],
      questions: [{ id: 'q1', question: 'Pick', options: [{ label: 'A' }], multiSelect: false }],
      selections: [[]],
      state: 'open' as const,
      createdAt: 0,
      updatedAt: 0,
    })
    harness.state.save((state) => {
      state.questions.deferred = makeRecord('deferred', 'call-deferred', 'copy12')
      state.questions.ready = makeRecord('ready', 'call-ready', 'copy13')
      state.inbox = [
        {
          stream: 0,
          updateId: 1,
          offset: 2,
          kind: 'command',
          command: 'reply',
          status: 'staged',
          createdAt: 0,
          threadId,
          sourceChatId: harness.chatId,
          sessionId: 'session-a',
          args: { callRef: 'deferred', copyId: 'copy12', text: 'late', quotedMessageId: 5 },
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
          sourceChatId: harness.chatId,
          sessionId: 'session-a',
          args: { callRef: 'ready', copyId: 'copy13', text: 'now', quotedMessageId: 5 },
        },
      ]
    })
    harness.lateAnswer = async (_sessionId, callId) =>
      callId === 'call-deferred' ? 'error' : 'answered'
    await harness.bridge.drain()
    expect(harness.state.state.questions.ready?.state).toBe('settled')
    expect(harness.state.state.questions.deferred?.state).toBe('open')
    expect(harness.state.state.inbox.some((entry) => entry.updateId === 1)).toBe(true)
    void session
  })

  it('keeps the call marker when a Unicode answer body hits both limits', async () => {
    const harness = createHarness({ maxTextChars: 4096 })
    const request = questionRequest(harness, [{ id: 'q1', question: `${'😀'.repeat(2100)} final` }])
    const downstream = deferred<AskUserQuestionAnswerLike>()
    const pending = harness.questions.onRequest(request, () => downstream.promise)
    await waitFor(() => harness.telegram.sent.length > 0)
    const sent = firstMarker(harness)
    expect(sent.text.length).toBeLessThanOrEqual(4096)
    const record = Object.values(harness.state.state.questions)[0]
    await harness.bridge.handleUpdates([
      messageUpdate(1, {
        text: 'answer',
        threadId: record?.threadId,
        chatId: harness.chatId,
        replyTo: { text: sent.text, threadId: record?.threadId, messageId: sent.messageId },
      }),
    ])
    await expect(pending).resolves.toEqual({
      answers: [{ id: 'q1', selected: [], custom: 'answer' }],
    })
  })

  it('cancels an approval restart when the repaired mapping is archived', async () => {
    const harness = createHarness({ maxTextChars: 120 })
    const originalSend = harness.telegram.sendMessage.bind(harness.telegram)
    let sends = 0
    harness.telegram.sendMessage = (chatId, text, options = {}) => {
      sends += 1
      if (sends === 2) return Promise.reject(threadMissingError())
      return originalSend(chatId, text, options)
    }
    const originalReplace = harness.topics.replaceMissingThread.bind(harness.topics)
    harness.topics.replaceMissingThread = async (sessionId) => {
      const topic = await originalReplace(sessionId)
      if (topic !== undefined) harness.topics.archive(sessionId)
      return topic
    }
    const downstream = deferred<ApprovalOutcomeLike>()
    const pending = harness.approvals.onRequest(
      approvalRequest(harness, `${'scope line '.repeat(40)}FINAL CONDITION`),
      () => downstream.promise,
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(harness.telegram.edited.some((edit) => edit.keyboard !== undefined)).toBe(false)
    // Archived before the form restarted: the call fails closed, without buttons.
    await expect(pending).resolves.toBe('unavailable')
    downstream.reject(new Error('the GUI declined'))
    expect(harness.telegram.edited.some((edit) => edit.keyboard !== undefined)).toBe(false)
  })
})
