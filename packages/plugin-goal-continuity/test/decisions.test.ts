import { describe, expect, it } from 'vitest'
import { BlockReviewHarness } from './block-review-harness.js'

/** One answer/assumption decision flow through the real review gate and tool. */
function roundTurn(harness: BlockReviewHarness, round = 3): void {
  harness.turnStart()
  const goal = harness.goal
  if (goal === undefined) throw new Error('test goal missing')
  goal.roundsStarted = round
  harness.goalRound(goal, round)
}

const QUESTIONS = [
  {
    id: 'stand-mode-context',
    question: 'Which context should the stand mode use?',
    options: [
      { label: 'Use the stand mode context (Recommended)', description: 'keeps the fast path' },
      { label: 'Use the session context', description: 'slower but broader' },
    ],
  },
]

const ASK = { questions: QUESTIONS }
const DEFAULT_LABEL = 'Use the stand mode context (Recommended)'
const OTHER_LABEL = 'Use the session context'

const CONTINUE_PLAN = {
  outcome: 'continue',
  verified: ['the parser fails'],
  lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
  bottleneck: {
    id: 'stand-mode-context',
    owner: 'lead',
    action: 'user_decision',
    blockingLanes: [],
  },
  next: 'continue after the decision',
}

function verdict(value: Record<string, unknown>): string {
  return `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``
}

function operational(defaultLabel = DEFAULT_LABEL): string {
  return verdict({
    verdict: 'blocker',
    classification: { kind: 'operational', default: defaultLabel, reversible: true },
    evidence: [],
    confidence: 'high',
  })
}

function userOnly(): string {
  return verdict({
    verdict: 'blocker',
    userAction: 'restart the application',
    classification: { kind: 'user-only' },
    evidence: [],
  })
}

function denied(nextStep = 'make the sibling edit and record the assumption'): string {
  return verdict({ verdict: 'not-blocker', nextStep, evidence: [] })
}

function answered(selected: string[] = [DEFAULT_LABEL]): Record<string, unknown> {
  return { answers: [{ id: 'stand-mode-context', selected }] }
}

function decision(askCallId: string, extra: Record<string, unknown> = {}) {
  return {
    id: 'stand-mode-context',
    askCallId,
    kind: 'answered',
    option: DEFAULT_LABEL,
    ...extra,
  }
}

function planWith(decisions: readonly Record<string, unknown>[]): Record<string, unknown> {
  return { ...CONTINUE_PLAN, decisions }
}

describe('checkpoint decision authentication', () => {
  it('records an answered selection with its digest and call identity', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const { callId } = await harness.question(ASK)
      harness.dispatchQuestion(callId, answered())
      const result = await harness.checkpoint(planWith([decision(callId)]))
      expect(result.text).toMatch(/Decision digest [a-f0-9]{64}; call call-c-\d+\./u)
      const record = await harness.readCheckpoint(1)
      expect(record.decisions).toEqual([
        expect.objectContaining({
          id: 'stand-mode-context',
          askCallId: callId,
          kind: 'answered',
          option: DEFAULT_LABEL,
        }),
      ])
    } finally {
      await cleanup()
    }
  })

  it('records a custom answer and a multi-selection as the human gave them', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const custom = await harness.question(ASK)
      harness.dispatchQuestion(custom.callId, {
        answers: [
          {
            id: 'stand-mode-context',
            selected: [],
            custom: 'use the stand mode context but keep the log',
          },
        ],
      })
      const customResult = await harness.checkpoint(
        planWith([
          decision(custom.callId, {
            option: undefined,
            answer: 'use the stand mode context but keep the log',
          }),
        ]),
      )
      expect(customResult.text).toContain('decisions: 1')

      harness.turnStart(2)
      const multi = await harness.question({
        questions: [
          {
            id: 'stand-mode-context',
            question: 'Which flags?',
            multi_select: true,
            options: [
              { label: 'Keep the fast path (Recommended)' },
              { label: 'Keep the verbose log' },
            ],
          },
        ],
      })
      harness.dispatchQuestion(multi.callId, {
        answers: [
          {
            id: 'stand-mode-context',
            selected: ['Keep the fast path (Recommended)', 'Keep the verbose log'],
          },
        ],
      })
      const multiResult = await harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: multi.callId,
            kind: 'answered',
            selected: ['Keep the fast path', 'Keep the verbose log'],
          },
        ]),
      )
      expect(multiResult.text).toContain('decisions: 1')
    } finally {
      await cleanup()
    }
  })

  it('rejects a contradicted answer, an offered non-default, an unrelated ask, and reversible false', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const call = await harness.question(ASK)
      harness.dispatchQuestion(call.callId, answered([DEFAULT_LABEL]))
      await expect(
        harness.checkpoint(planWith([decision(call.callId, { option: OTHER_LABEL })])),
      ).rejects.toThrow(/contradicts the actual answer|not an offered option/u)
      await expect(
        harness.checkpoint(planWith([{ ...decision(call.callId), id: 'unrelated-question' }])),
      ).rejects.toThrow(/unrelated to ask call/u)
      await expect(
        harness.checkpoint(
          planWith([
            { ...decision(call.callId), kind: 'assumed', option: OTHER_LABEL, reversible: false },
          ]),
        ),
      ).rejects.toThrow(/reversible must be true/u)

      const pending = await harness.question(ASK)
      harness.dispatchQuestion(pending.callId, { pending: true, callId: pending.callId })
      await expect(
        harness.checkpoint(
          planWith([
            {
              ...decision(pending.callId),
              kind: 'assumed',
              option: OTHER_LABEL,
              reversible: true,
            },
          ]),
        ),
      ).rejects.toThrow(/declared default/u)
    } finally {
      await cleanup()
    }
  })

  it('accepts an assumed declared default from a fresh review and a cached review', async () => {
    const freshHarness = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(freshHarness.harness)
      const fresh = await freshHarness.harness.question(ASK)
      freshHarness.harness.dispatchQuestion(fresh.callId, {
        pending: true,
        callId: fresh.callId,
      })
      const freshResult = await freshHarness.harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: fresh.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ]),
      )
      expect(freshResult.text).toContain('decisions: 1')
    } finally {
      await freshHarness.cleanup()
    }

    const cachedHarness = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(cachedHarness.harness)
      // The first allowed ask is never dispatched; clearing the ledger then asks
      // the identical question, which reuses the review verdict and classification.
      await cachedHarness.harness.question(ASK)
      await cachedHarness.harness.clearDecisionGuard()
      const cached = await cachedHarness.harness.question(ASK)
      expect(cached.decision).toEqual({ kind: 'allow' })
      expect(cachedHarness.harness.startCalls).toHaveLength(1)
      cachedHarness.harness.dispatchQuestion(cached.callId, {
        pending: true,
        callId: cached.callId,
      })
      const cachedResult = await cachedHarness.harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: cached.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ]),
      )
      expect(cachedResult.text).toContain('decisions: 1')
    } finally {
      await cachedHarness.cleanup()
    }
  })

  it('rejects a user-only classification and an unverified review as an assumption', async () => {
    const userOnlyReview = await BlockReviewHarness.create({ respond: () => userOnly() })
    try {
      roundTurn(userOnlyReview.harness)
      const call = await userOnlyReview.harness.question(ASK)
      expect(call.decision).toEqual({ kind: 'allow' })
      userOnlyReview.harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
      await expect(
        userOnlyReview.harness.checkpoint(
          planWith([
            {
              id: 'stand-mode-context',
              askCallId: call.callId,
              kind: 'assumed',
              option: DEFAULT_LABEL,
              reversible: true,
            },
          ]),
        ),
      ).rejects.toThrow(/did not authenticate/u)
    } finally {
      await userOnlyReview.cleanup()
    }

    const unverified = await BlockReviewHarness.create(
      { respond: () => 'no fenced verdict' },
      { blockReview: { onReviewError: 'allow' } },
    )
    try {
      roundTurn(unverified.harness)
      const call = await unverified.harness.question(ASK)
      expect(call.decision).toEqual({ kind: 'allow' })
      unverified.harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
      await expect(
        unverified.harness.checkpoint(
          planWith([
            {
              id: 'stand-mode-context',
              askCallId: call.callId,
              kind: 'assumed',
              option: DEFAULT_LABEL,
              reversible: true,
            },
          ]),
        ),
      ).rejects.toThrow(/did not authenticate/u)
    } finally {
      await unverified.cleanup()
    }
  })
})

it('authenticates a late reply as an answer and rejects it as an assumption', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const call = await harness.question(ASK)
    harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
    harness.lateReply(call.callId, [{ id: 'stand-mode-context', selected: [DEFAULT_LABEL] }])
    const answered = await harness.checkpoint(
      planWith([
        {
          id: 'stand-mode-context',
          askCallId: call.callId,
          kind: 'answered',
          option: DEFAULT_LABEL,
        },
      ]),
    )
    expect(answered.text).toContain('decisions: 1')

    harness.turnStart(2)
    const second = await harness.question({
      questions: [
        {
          id: 'stand-mode-context',
          question: 'A different context question?',
          options: [{ label: DEFAULT_LABEL }, { label: OTHER_LABEL }],
        },
      ],
    })
    await harness.clearDecisionGuard()
    harness.dispatchQuestion(second.callId, { pending: true, callId: second.callId })
    harness.lateReply(second.callId, [{ id: 'stand-mode-context', selected: [DEFAULT_LABEL] }])
    await expect(
      harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: second.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ]),
      ),
    ).rejects.toThrow(/not still pending/u)
  } finally {
    await cleanup()
  }
})

it('closes a checkpoint -> ask -> amended checkpoint sequence with exactly one question', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    await harness.checkpoint(CONTINUE_PLAN)
    const ask = await harness.question(ASK)
    expect(ask.decision).toEqual({ kind: 'allow' })
    harness.dispatchQuestion(ask.callId, answered())
    const amended = await harness.checkpoint(planWith([decision(ask.callId)]))
    expect(amended.text).toContain('decisions: 1')
    expect(harness.runs).toHaveLength(1)
    expect((await harness.readCheckpoint()).decisions).toEqual([
      expect.objectContaining({ askCallId: ask.callId, kind: 'answered' }),
    ])
  } finally {
    await cleanup()
  }
})

describe('duplicate decision guard', () => {
  it('denies two call ids for one subject and a repeat in the next round', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const first = await harness.question(ASK)
      harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
      const second = await harness.question(ASK)
      expect(second.decision).toMatchObject({ kind: 'deny' })
      expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
      expect(harness.startCalls).toHaveLength(1)

      roundTurn(harness, 4)
      const third = await harness.question(ASK)
      expect(third.decision).toMatchObject({ kind: 'deny' })
      expect(JSON.stringify(third.decision)).toContain(first.callId)
    } finally {
      await cleanup()
    }
  })

  it('allows a different decision and a retry before any dispatch', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const first = await harness.question(ASK)
      // No dispatch evidence: the provisional reservation is released on the retry.
      const retry = await harness.question(ASK)
      expect(retry.decision).toEqual({ kind: 'allow' })
      expect(retry.callId).not.toBe(first.callId)

      const different = await harness.question({
        questions: [
          {
            id: 'stand-mode-context',
            question: 'Which unrelated retry window should apply?',
            options: [{ label: 'Five minutes (Recommended)' }, { label: 'Ten minutes' }],
          },
        ],
      })
      expect(different.decision).toEqual({ kind: 'allow' })
    } finally {
      await cleanup()
    }
  })

  it('keeps a pending decision across a restart and releases a cancelled one', async () => {
    const first = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(first.harness)
      const call = await first.harness.question(ASK)
      first.harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })

      const restarted = await BlockReviewHarness.create(
        { respond: () => operational() },
        {},
        {},
        first.harness.workspace,
      )
      try {
        restarted.harness.events = first.harness.events
        roundTurn(restarted.harness)
        const repeat = await restarted.harness.question(ASK)
        expect(repeat.decision).toMatchObject({ kind: 'deny' })
      } finally {
        await restarted.cleanup()
      }
    } finally {
      await first.cleanup()
    }

    const cancelled = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(cancelled.harness)
      const call = await cancelled.harness.question(ASK)
      cancelled.harness.failQuestion(call.callId)
      const retry = await cancelled.harness.question(ASK)
      expect(retry.decision).toEqual({ kind: 'allow' })
    } finally {
      await cancelled.cleanup()
    }
  })

  it('releases a reservation when the review denies the question and names the next action', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => denied() })
    try {
      roundTurn(harness)
      const first = await harness.question(ASK)
      expect(first.decision).toMatchObject({ kind: 'deny' })
      expect(JSON.stringify(first.decision)).toContain('make the sibling edit')
      expect(first.next).not.toHaveBeenCalled()

      const second = await harness.question(ASK)
      expect(second.decision).toMatchObject({ kind: 'deny' })
      // The identical evidence reuses the cached denial; the reservation was still released.
      expect(harness.startCalls).toHaveLength(1)
    } finally {
      await cleanup()
    }
  })
})
