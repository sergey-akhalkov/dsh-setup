import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BlockReviewHarness, noticeText } from './block-review-harness.js'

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
    classification: {
      kind: 'operational',
      default: defaultLabel,
      reversible: true,
      resource: 'workspace',
    },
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
      expect(noticeText(freshHarness.harness)).toContain('assumed')
      expect(noticeText(freshHarness.harness)).toContain(DEFAULT_LABEL)
      expect(noticeText(freshHarness.harness)).toContain(fresh.callId)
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
      ).rejects.toThrow(
        /did not authenticate|no longer authenticated|persisted question review is missing/u,
      )
      // A genuine user-only review cannot be edited into an operational one.
      const goal = userOnlyReview.harness.goal
      if (goal === undefined) throw new Error('test goal missing')
      const directory = join(
        userOnlyReview.harness.workspace,
        '.dsh',
        'goal-continuity',
        'block-review',
        goal.id,
        'questions',
      )
      const name = readdirSync(directory)[0] as string
      const record = JSON.parse(readFileSync(join(directory, name), 'utf8')) as Record<
        string,
        unknown
      >
      writeFileSync(
        join(directory, name),
        `${JSON.stringify({
          ...record,
          classification: {
            kind: 'operational',
            default: DEFAULT_LABEL,
            reversible: true,
            resource: 'workspace',
          },
        })}\n`,
        'utf8',
      )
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
      ).rejects.toThrow(
        /did not authenticate|not host-authenticated|no longer authenticated|persisted question review is missing/u,
      )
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
      ).rejects.toThrow(
        /did not authenticate|no longer authenticated|persisted question review is missing/u,
      )
      // A workspace edit cannot turn the unverified record into a trusted one.
      const goal = unverified.harness.goal
      if (goal === undefined) throw new Error('test goal missing')
      const directory = join(
        unverified.harness.workspace,
        '.dsh',
        'goal-continuity',
        'block-review',
        goal.id,
        'questions',
      )
      const name = readdirSync(directory)[0] as string
      const record = JSON.parse(readFileSync(join(directory, name), 'utf8')) as Record<
        string,
        unknown
      >
      writeFileSync(
        join(directory, name),
        `${JSON.stringify({
          ...record,
          reviewed: true,
          classification: {
            kind: 'operational',
            default: DEFAULT_LABEL,
            reversible: true,
            resource: 'workspace',
          },
        })}\n`,
        'utf8',
      )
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
      ).rejects.toThrow(
        /did not authenticate|not host-authenticated|no longer authenticated|persisted question review is missing/u,
      )
    } finally {
      await unverified.cleanup()
    }
  })
})

it('rejects an answered decision that omits part of the human answer', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const multi = await harness.question(ASK)
    harness.dispatchQuestion(multi.callId, {
      answers: [
        {
          id: 'stand-mode-context',
          selected: [DEFAULT_LABEL, 'Use the session context'],
        },
      ],
    })
    await expect(
      harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: multi.callId,
            kind: 'answered',
            option: DEFAULT_LABEL,
          },
        ]),
      ),
    ).rejects.toThrow(/multi-selection/u)

    const custom = await harness.question(ASK)
    harness.dispatchQuestion(custom.callId, {
      answers: [{ id: 'stand-mode-context', selected: [], custom: 'my own answer' }],
    })
    await expect(
      harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: custom.callId,
            kind: 'answered',
          },
        ]),
      ),
    ).rejects.toThrow(/custom answer/u)
  } finally {
    await cleanup()
  }
})

it('keeps an in-flight ask reserved until its result resolves', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    expect(first.decision).toEqual({ kind: 'allow' })
    harness.dispatchOnly(first.callId)
    const second = await harness.question(ASK)
    expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
  } finally {
    await cleanup()
  }
})

it('keeps the duplicate key after a rejected amendment names another bottleneck', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
    const rejected = harness.toolCall('work_checkpoint', {
      outcome: 'continue',
      lanes: [],
      bottleneck: { id: 'other', owner: 'lead', action: 'lead_action', blockingLanes: [] },
      next: 'x',
    })
    harness.toolResult(rejected, 'rejected', true)
    const second = await harness.question(ASK)
    expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
  } finally {
    await cleanup()
  }
})

it('refuses at ledger capacity instead of evicting an outstanding decision', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
    const entries = Array.from({ length: 50 }, (_, index) => ({
      key: `seeded-${index}`,
      decisionDigest: `digest-${index}`,
      askCallId: `seeded-call-${index}`,
      phase: 'pending',
      at: 'now',
    }))
    writeFileSync(
      join(
        harness.workspace,
        '.dsh',
        'goal-continuity',
        'block-review',
        'goal-1',
        'decisions.json',
      ),
      `${JSON.stringify({ version: 1, entries })}\n`,
      'utf8',
    )
    const second = await harness.question(ASK)
    expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_LEDGER_FULL')
    const stored = JSON.parse(
      readFileSync(
        join(
          harness.workspace,
          '.dsh',
          'goal-continuity',
          'block-review',
          'goal-1',
          'decisions.json',
        ),
        'utf8',
      ),
    ) as { entries: unknown[] }
    expect(stored.entries).toHaveLength(50)
  } finally {
    await cleanup()
  }
})

it('keeps duplicate protection when block review is disabled', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create(
    {},
    { blockReview: { enabled: false } },
  )
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    expect(first.decision).toEqual({ kind: 'allow' })
    harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
    const second = await harness.question(ASK)
    expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
    expect(harness.startCalls).toHaveLength(0)
  } finally {
    await cleanup()
  }
})

it('keeps duplicate protection when question review is disabled', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create(
    {},
    { blockReview: { reviewQuestions: false } },
  )
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    expect(first.decision).toEqual({ kind: 'allow' })
    harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
    const second = await harness.question(ASK)
    expect(second.decision).not.toEqual({ kind: 'allow' })
    expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
    expect(harness.startCalls).toHaveLength(0)
  } finally {
    await cleanup()
  }
})

it('does not treat a pending payload with a different ask identity as pending', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const call = await harness.question(ASK)
    harness.dispatchQuestion(call.callId, { pending: true, callId: 'call-other' })
    await expect(
      harness.checkpoint(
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
    ).rejects.toThrow(/not still pending/u)
  } finally {
    await cleanup()
  }
})

it('keeps a reservation answerable after a TOOL_OUTCOME_UNKNOWN repair', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    harness.dispatchOnly(first.callId)
    harness.toolResult(first.callId, 'the timed question outcome is unknown', true, {
      code: 'TOOL_OUTCOME_UNKNOWN',
    })
    const second = await harness.question(ASK)
    expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
  } finally {
    await cleanup()
  }
})

it('does not treat an unrecognized ask result as a timed pending ask', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const call = await harness.question(ASK)
    harness.dispatchQuestion(call.callId, { unrelated: true })
    await expect(
      harness.checkpoint(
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
    ).rejects.toThrow(/not still pending/u)
  } finally {
    await cleanup()
  }
})

it('authenticates an assumption after the effective working directory changes', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const changed = join(harness.workspace, 'changed')
    mkdirSync(changed, { recursive: true })
    harness.changeWorkingDirectory(changed)
    const call = await harness.question(ASK)
    harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
    const result = await harness.checkpoint(
      planWith([
        {
          id: 'stand-mode-context',
          askCallId: call.callId,
          kind: 'assumed',
          option: DEFAULT_LABEL,
          reversible: true,
        },
      ]),
    )
    expect(result.text).toContain('decisions: 1')
  } finally {
    await cleanup()
  }
})

it('accepts a skipped batch item without inventing permission', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const call = await harness.question({
      questions: [
        { id: 'first', question: 'First?', options: [{ label: 'a' }, { label: 'b' }] },
        { id: 'second', question: 'Second?', options: [{ label: 'c' }, { label: 'd' }] },
      ],
    })
    harness.dispatchQuestion(call.callId, {
      answers: [
        { id: 'first', selected: ['a'] },
        { id: 'second', selected: [] },
      ],
    })
    const result = await harness.checkpoint(
      planWith([
        { id: 'first', askCallId: call.callId, kind: 'answered', option: 'a' },
        { id: 'second', askCallId: call.callId, kind: 'answered' },
      ]),
    )
    expect(result.text).toContain('decisions: 2')
  } finally {
    await cleanup()
  }
})

it('withholds an assumption for an ambiguous batch sharing one default label', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const call = await harness.question({
      questions: [
        {
          id: 'first',
          question: 'First?',
          options: [{ label: DEFAULT_LABEL }, { label: 'Other first' }],
        },
        {
          id: 'second',
          question: 'Second?',
          options: [{ label: DEFAULT_LABEL }, { label: 'Other second' }],
        },
      ],
    })
    harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
    await expect(
      harness.checkpoint(
        planWith([
          {
            id: 'first',
            askCallId: call.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ]),
      ),
    ).rejects.toThrow(/ambiguous ask|ambiguous batch/u)
  } finally {
    await cleanup()
  }
})

it('accumulates batch amendments across separate checkpoints', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const call = await harness.question({
      questions: [
        { id: 'first', question: 'First?', options: [{ label: 'a' }, { label: 'b' }] },
        { id: 'second', question: 'Second?', options: [{ label: 'c' }, { label: 'd' }] },
      ],
    })
    harness.dispatchQuestion(call.callId, {
      answers: [
        { id: 'first', selected: ['a'] },
        { id: 'second', selected: ['c'] },
      ],
    })
    await harness.checkpoint(
      planWith([{ id: 'first', askCallId: call.callId, kind: 'answered', option: 'a' }]),
    )
    await harness.checkpoint(
      planWith([{ id: 'second', askCallId: call.callId, kind: 'answered', option: 'c' }]),
    )
    const record = JSON.parse(
      readFileSync(
        join(
          harness.workspace,
          '.dsh',
          'goal-continuity',
          'block-review',
          harness.goal?.id ?? '',
          'decisions.json',
        ),
        'utf8',
      ),
    ) as { entries: Array<{ askCallId: string; phase: string; settledIds?: string[] }> }
    const entry = record.entries.find((item) => item.askCallId === call.callId)
    expect(entry?.phase).toBe('outcome')
    expect(entry?.settledIds?.sort()).toEqual(['first', 'second'])
  } finally {
    await cleanup()
  }
})

it('protects still-answerable assumptions from ledger eviction', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const first = await harness.question(ASK)
    harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
    const entries = Array.from({ length: 50 }, (_, index) => ({
      key: `seeded-${index}`,
      decisionDigest: `digest-${index}`,
      askCallId: `seeded-call-${index}`,
      phase: 'outcome',
      answerable: true,
      at: 'now',
    }))
    writeFileSync(
      join(
        harness.workspace,
        '.dsh',
        'goal-continuity',
        'block-review',
        harness.goal?.id ?? '',
        'decisions.json',
      ),
      `${JSON.stringify({ version: 1, entries })}\n`,
      'utf8',
    )
    const second = await harness.question(ASK)
    expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_LEDGER_FULL')
    const stored = JSON.parse(
      readFileSync(
        join(
          harness.workspace,
          '.dsh',
          'goal-continuity',
          'block-review',
          harness.goal?.id ?? '',
          'decisions.json',
        ),
        'utf8',
      ),
    ) as { entries: unknown[] }
    expect(stored.entries).toHaveLength(50)
  } finally {
    await cleanup()
  }
})

it('re-reviews a cached operational question in a fresh host context', async () => {
  const first = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(first.harness)
    const call = await first.harness.question(ASK)
    first.harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
    const second = await BlockReviewHarness.create(
      { respond: () => operational() },
      {},
      { id: first.harness.goal?.id },
      first.harness.workspace,
    )
    try {
      roundTurn(second.harness)
      const retry = await second.harness.question(ASK)
      // A signed cache entry decides the gate, but never restores assumption
      // trust: the fresh host charges one review for the operational verdict.
      expect(second.harness.startCalls).toHaveLength(1)
      second.harness.dispatchQuestion(retry.callId, { pending: true, callId: retry.callId })
      const result = await second.harness.checkpoint(
        planWith([
          {
            id: 'stand-mode-context',
            askCallId: retry.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ]),
      )
      expect(result.text).toContain('decisions: 1')
    } finally {
      await second.cleanup()
    }
  } finally {
    await first.cleanup()
  }
})

it('does not authorize an assumption when redaction hides a consequence', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const call = await harness.question({
      questions: [
        {
          id: 'stand-mode-context',
          question: 'Which context?',
          options: [
            {
              label: DEFAULT_LABEL,
              description:
                'reads ' + String.fromCharCode(67) + ':\\secrets\\deploy.key before continuing',
            },
            { label: 'Use the session context', description: 'slot' },
          ],
        },
      ],
    })
    harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
    await expect(
      harness.checkpoint(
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
    ).rejects.toThrow(
      /did not authenticate|no longer authenticated|persisted question review is missing/u,
    )
  } finally {
    await cleanup()
  }
})

it('does not authorize an assumption when the reviewed question was truncated', async () => {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  try {
    roundTurn(harness)
    const truncated = [
      {
        id: 'stand-mode-context',
        question: 'Which context?',
        options: [
          { label: DEFAULT_LABEL, description: `x${'x'.repeat(3000)}` },
          { label: 'Use the session context', description: 'slot' },
        ],
      },
    ]
    const call = await harness.question({ questions: truncated })
    expect(call.decision).toEqual({ kind: 'allow' })
    harness.dispatchQuestion(call.callId, { pending: true, callId: call.callId })
    await expect(
      harness.checkpoint(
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
    ).rejects.toThrow(
      /did not authenticate|no longer authenticated|persisted question review is missing/u,
    )
  } finally {
    await cleanup()
  }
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
