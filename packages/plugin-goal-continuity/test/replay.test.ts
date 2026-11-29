import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  type CheckpointGoalEpoch,
  checkpointCloseIssue,
} from '../../plugin-workflows/src/host/parity.ts'
import { goalContinuityStateDirectory } from '../lib/index.js'
import { BlockReviewHarness } from './block-review-harness.js'
import {
  askCall,
  checkpointCall,
  countCalls,
  createHarness,
  directMessage,
  goalMessage,
  noticeText,
  setGoal,
  toolCall,
  turnEnd,
  turnStart,
} from './harness.js'

/**
 * Session 1950ab52 replay: the first turn closed with no goal, the same decision
 * was asked twice, a final stop arrived, and a loop-guard reset follow-up
 * settled. The loop must adopt one goal, authenticate one assumption, recover
 * once, use exactly one guard follow-up, and never need a manual resume.
 */

const COMPLETED = { kind: 'completed' }
const FINAL = {
  kind: 'aborted',
  reason: { kind: 'hook', reason: 'loop-guard:final: repeated line' },
}
const RESET = {
  kind: 'aborted',
  reason: { kind: 'hook', reason: 'loop-guard:reset: repeated line' },
}

const DECISION_ID = 'stand-mode-context'
const DEFAULT_LABEL = 'Use the standalone context (Recommended)'
const OPERATIONAL_VERDICT = [
  '```json',
  JSON.stringify({
    verdict: 'blocker',
    classification: {
      kind: 'operational',
      default: DEFAULT_LABEL,
      reversible: true,
      resource: 'workspace',
    },
    evidence: [],
    confidence: 'high',
  }),
  '```',
].join('\n')

const GRANTED_VERDICT = [
  '```json',
  JSON.stringify({
    verdict: 'blocker',
    classification: {
      kind: 'operational',
      default: DEFAULT_LABEL,
      reversible: true,
      resource: 'granted',
    },
    evidence: [],
  }),
  '```',
].join('\n')

const WALL_DEFAULT = 'Continue on the narrowed route (Recommended)'
const WALL_ASK = {
  questions: [
    {
      id: 'wall-route',
      question: 'Which route?',
      options: [
        { label: WALL_DEFAULT },
        { label: 'Switch to a fresh worker route' },
        { label: 'Stop and report the remaining work' },
      ],
    },
  ],
}
const WALL_VERDICT = [
  '```json',
  JSON.stringify({
    verdict: 'blocker',
    classification: {
      kind: 'operational',
      default: WALL_DEFAULT,
      reversible: true,
      resource: 'workspace',
    },
    evidence: [],
  }),
  '```',
].join('\n')

const ASK = {
  questions: [
    {
      id: DECISION_ID,
      question: 'Which context should the stand mode use?',
      options: [
        { label: DEFAULT_LABEL, description: 'keeps the fast path' },
        { label: 'Use the session context', description: 'slower but broader' },
      ],
    },
  ],
}

function continuePlan(next = 'continue'): Record<string, unknown> {
  return {
    outcome: 'continue',
    verified: ['the migration still runs'],
    lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
    bottleneck: {
      id: DECISION_ID,
      owner: 'lead',
      action: 'user_decision',
      blockingLanes: [],
    },
    next,
  }
}

function resumablePlan(next = 'continue'): Record<string, unknown> {
  return {
    outcome: 'continue',
    verified: ['the migration still runs'],
    lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
    bottleneck: {
      id: 'next-step',
      owner: 'lead',
      action: 'lead_action',
      blockingLanes: [],
      targets: ['src/a.ts'],
    },
    next,
  }
}

function checkpointPath(harness: ReturnType<typeof createHarness>, turn: number): string {
  const session = createHash('sha256').update(harness.agent.session.id).digest('hex').slice(0, 16)
  return join(harness.workspace, '.dsh', 'work-checkpoints', session, `${turn}.json`)
}

function assumptionPath(workspace: string, sessionId: string, callId: string): string {
  return join(
    workspace,
    '.dsh',
    'goal-continuity',
    createHash('sha256').update(sessionId).digest('hex').slice(0, 16),
    'assumptions',
    `${callId}.json`,
  )
}

function assumptionExists(workspace: string, sessionId: string, callId: string): boolean {
  try {
    readFileSync(assumptionPath(workspace, sessionId, callId))
    return true
  } catch {
    return false
  }
}

function withholdingReason(workspace: string, sessionId: string): string | undefined {
  try {
    return (
      JSON.parse(
        readFileSync(
          join(goalContinuityStateDirectory(workspace, sessionId), 'withholding.json'),
          'utf8',
        ),
      ) as { reason?: string }
    ).reason
  } catch {
    return undefined
  }
}

async function settle(harness: ReturnType<typeof createHarness>): Promise<void> {
  await harness.flush()
  await new Promise((resolve) => setTimeout(resolve, 5))
  await harness.flush()
}

describe('session 1950ab52 replay', () => {
  it('adopts, authenticates one assumption, recovers once, and follows the reset without a manual resume', async () => {
    const compactNow = vi.fn(async () => ({ compacted: true }))
    const harness = createHarness({
      reviewVerdict: OPERATIONAL_VERDICT,
      compaction: { compactNow },
    })
    await harness.flush()

    // Turn 1: no goal at the close; the continue checkpoint adopts exactly one.
    turnStart(harness, 1)
    directMessage(harness)
    toolCall(harness, 'write', { file_path: 'src/a.ts', content: 'x' })
    checkpointCall(harness, resumablePlan('keep the first step'), { turn: 1 })
    turnEnd(harness, COMPLETED, 1)
    await harness.flush()
    expect(countCalls(harness, 'create')).toBe(1)
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')

    // Turn 2: the same decision is asked twice in one goal round.
    turnStart(harness, 2)
    goalMessage(harness, goal, goal.roundsStarted)
    const first = await harness.questionGate(ASK, { pending: true })
    expect(first.allowed).toBe(true)

    // The reviewer returned the operational classification; the gate persisted it
    // and the checkpoint authenticates the assumption from that record.
    const reviewDirectory = join(
      harness.workspace,
      '.dsh',
      'goal-continuity',
      'block-review',
      goal.id,
      'questions',
    )
    const reviewFile = readdirSync(reviewDirectory)[0] as string
    const review = JSON.parse(readFileSync(join(reviewDirectory, reviewFile), 'utf8')) as {
      reviewed?: unknown
      classification?: unknown
    }
    expect(review.reviewed).toBe(true)
    expect(review.classification).toEqual({
      kind: 'operational',
      default: DEFAULT_LABEL,
      reversible: true,
      resource: 'workspace',
    })

    const second = await harness.questionGate(ASK, { pending: true })
    expect(second.allowed).toBe(false)
    expect(JSON.stringify(second.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')

    // The authenticated assumption is recorded by the real tool.
    const checkpoint = await harness.executeCheckpoint({
      ...continuePlan('continue after the assumption'),
      decisions: [
        {
          id: DECISION_ID,
          askCallId: first.callId,
          kind: 'assumed',
          option: DEFAULT_LABEL,
          reversible: true,
        },
      ],
    })
    expect(checkpoint.text).toContain('Decision digest')
    turnEnd(harness, COMPLETED, 2)
    await harness.flush()
    const record = JSON.parse(readFileSync(checkpointPath(harness, 2), 'utf8')) as {
      decisions?: Array<{ kind?: string; askCallId?: string }>
    }
    expect(record.decisions).toHaveLength(1)
    expect(record.decisions?.[0]).toMatchObject({
      kind: 'assumed',
      askCallId: first.callId,
    })
    expect(countCalls(harness, 'resume')).toBe(0)

    // Turn 3: the final stop gets one claimed compaction recovery.
    turnStart(harness, 3)
    goalMessage(harness, goal, 3)
    turnEnd(harness, FINAL, 3)
    await harness.flush()
    await new Promise((resolve) => setTimeout(resolve, 5))
    await harness.flush()
    expect(compactNow).toHaveBeenCalledTimes(1)
    expect(countCalls(harness, 'resume')).toBe(1)

    // Turn 4: the reset keeps its suppression; the guard's follow-up owns the turn.
    turnStart(harness, 4)
    goalMessage(harness, goal, goal.roundsStarted)
    toolCall(harness, 'write', { file_path: 'src/b.ts', content: 'x' })
    turnEnd(harness, RESET, 4)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(harness.followups).toHaveLength(0)

    // The loop guard is a separate package; its reset contract queues exactly one
    // follow-up through the agent. The supervisor must not start a turn itself.
    ;(harness.agent as unknown as { followup(message: unknown): void }).followup({
      role: 'user',
      content: [{ type: 'text', text: 'loop-guard reset follow-up' }],
    })
    expect(harness.followups).toHaveLength(1)

    // Turn 5: the observed follow-up settles with a resumable checkpoint and resumes.
    turnStart(harness, 5)
    checkpointCall(harness, resumablePlan('execute the next step'), { turn: 5 })
    turnEnd(harness, COMPLETED, 5)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(2)
    expect(harness.followups).toHaveLength(1)
    expect(harness.goals.goal?.phase).toBe('active')
    expect(harness.goals.goal?.activation).toBe('armed')
    expect(harness.goals.goal?.blockedReason).toBeUndefined()

    // No manual resume: both resumes are the supervisor's; the reset notice is singular.
    expect(harness.goals.calls.filter((call) => call === 'resume')).toHaveLength(2)
    const resetNotices = harness.injected.filter((message) =>
      noticeText(message).includes('repeated reasoning line'),
    )
    expect(resetNotices).toHaveLength(1)
    expect(countCalls(harness, 'create')).toBe(1)
  })

  it('does not adopt a goal for a first turn that closes with nothing substantial', async () => {
    const harness = createHarness()
    // A one-line fix with no open todo, no continue checkpoint, and no goal.
    turnStart(harness, 1)
    directMessage(harness)
    toolCall(harness, 'write', { file_path: 'src/one-line.ts', content: 'x' })
    turnEnd(harness, COMPLETED, 1)
    await harness.flush()
    expect(countCalls(harness, 'create')).toBe(0)
  })

  it('replays the pre-goal boundary, seven asks with five pending, and the confirmed assumption', async () => {
    // 1. A pre-goal ask is not reviewed and records no reservation.
    const goalLess = createHarness({ reviewVerdict: OPERATIONAL_VERDICT })
    turnStart(goalLess, 1)
    directMessage(goalLess)
    const preGoal = await goalLess.questionGate(ASK, { pending: true })
    expect(preGoal.allowed).toBe(true)
    let reviewed = true
    try {
      readdirSync(join(goalLess.workspace, '.dsh', 'goal-continuity', 'block-review'))
    } catch {
      reviewed = false
    }
    expect(reviewed).toBe(false)

    // 2. Seven asks: five distinct pending, four repeats of one decision denied.
    const harness = createHarness({
      reviewVerdict: OPERATIONAL_VERDICT,
      config: { blockReview: { maxReviewsPerGoal: 10 } },
      initialGoal: { activation: 'disarmed' },
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const first = await harness.questionGate(ASK, { pending: true })
    expect(first.allowed).toBe(true)
    for (let repeat = 0; repeat < 4; repeat += 1) {
      const denied = await harness.questionGate(ASK, { pending: true })
      expect(denied.allowed).toBe(false)
      expect(JSON.stringify(denied.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
    }
    const distinct: string[] = []
    for (const id of ['one', 'two', 'three', 'four']) {
      const ask = {
        questions: [
          {
            id,
            question: `Which ${id}?`,
            options: [{ label: DEFAULT_LABEL }, { label: `other-${id}` }],
          },
        ],
      }
      const gate = await harness.questionGate(ask, { pending: true })
      expect(gate.allowed).toBe(true)
      distinct.push(id)
    }
    expect(distinct).toHaveLength(4)

    // 3. A multi-question call takes no partial default (isolated replay harness).
    const batchHarness = createHarness({
      reviewVerdict: OPERATIONAL_VERDICT,
      initialGoal: {},
    })
    const batchGoal = batchHarness.goals.goal
    if (batchGoal === undefined) throw new Error('test goal missing')
    turnStart(batchHarness, 1)
    goalMessage(batchHarness, batchGoal, 1)
    const batch = await batchHarness.questionGate(
      {
        questions: [
          ASK.questions[0],
          {
            id: 'log-decision',
            question: 'Which log?',
            options: [{ label: 'Keep the log' }, { label: 'Drop the log' }],
          },
        ],
      },
      { pending: true },
    )
    expect(batch.allowed).toBe(true)
    await expect(
      batchHarness.executeCheckpoint({
        ...continuePlan('continue after the batch'),
        decisions: [
          {
            id: DECISION_ID,
            askCallId: batch.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ],
      }),
    ).rejects.toThrow(/no matching trusted host assumption|ambiguous ask|no longer authenticated/u)
    // A batched pending result takes no partial default: no record for its call,
    // and its close stays withheld rather than resuming the first question.
    expect(assumptionExists(batchHarness.workspace, batchHarness.session.id, batch.callId)).toBe(
      false,
    )
    turnEnd(batchHarness, COMPLETED, 1)
    await settle(batchHarness)
    expect(countCalls(batchHarness, 'resume')).toBe(0)
    expect(withholdingReason(batchHarness.workspace, batchHarness.session.id)).toBe(
      'pending-decision',
    )

    // 4. The host assumption is recorded on the disarmed goal and the normal
    // resume follows the merged checkpoint; no pending stop survives.
    const checkpoint = await harness.executeCheckpoint(
      continuePlan('continue after the assumption'),
    )
    expect(checkpoint.text).toMatch(/decisions: [1-9]/u)
    turnEnd(harness, COMPLETED, 1)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(harness.goals.goal?.activation).toBe('armed')
    let withheld = true
    try {
      readFileSync(
        join(
          goalContinuityStateDirectory(harness.workspace, harness.session.id),
          'withholding.json',
        ),
      )
    } catch {
      withheld = false
    }
    expect(withheld).toBe(false)
    const session = createHash('sha256').update(harness.session.id).digest('hex').slice(0, 16)
    const record = JSON.parse(
      readFileSync(join(harness.workspace, '.dsh', 'work-checkpoints', session, '1.json'), 'utf8'),
    ) as { decisions?: Array<{ kind?: string }>; epoch?: { goalId?: string } }
    expect(record.decisions?.some((decision) => decision.kind === 'assumed')).toBe(true)
    expect(record.epoch?.goalId).toBe(goal.id)

    // 5. A late contradictory answer records the actual answer and overrides the
    // obsolete route: the next round receives the selected choice, not a repeat.
    turnStart(harness, 2)
    goalMessage(harness, goal, goal.roundsStarted)
    harness.emitSession({
      type: 'user/message',
      seq: 1,
      time: Date.now(),
      data: {
        id: 'late-1',
        role: 'user',
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              answers: [{ id: DECISION_ID, selected: ['Use the session context'] }],
            }),
          },
        ],
        source: { kind: 'user-question-reply', callId: first.callId, outcome: 'answered' },
      },
    })
    const amended = await harness.executeCheckpoint(
      {
        ...continuePlan('repeat the already-restored standalone fixture step'),
        decisions: [],
      },
      { turn: 2 },
    )
    expect(amended.text).toContain('do not repeat')
    const amendedRecord = JSON.parse(
      readFileSync(join(harness.workspace, '.dsh', 'work-checkpoints', session, '2.json'), 'utf8'),
    ) as { decisions?: Array<{ kind?: string; selected?: string[] }>; next?: string }
    expect(amendedRecord.decisions).toContainEqual(
      expect.objectContaining({ kind: 'answered', selected: ['Use the session context'] }),
    )
    expect(amendedRecord.next).toContain('Use the session context')
    expect(amendedRecord.next).not.toContain('repeat the already-restored')
    expect(noticeText(harness.injected.at(-1) as never)).toContain('new action')
    // The corrected route reaches the resumed next round.
    turnEnd(harness, FINAL, 2)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(2)
    expect(noticeText(harness.injected.at(-1) as never)).toContain('Use the session context')
    expect(noticeText(harness.injected.at(-1) as never)).not.toContain(
      'repeat the already-restored standalone fixture step',
    )
  })

  it('replays the grant-backed fixture under both policies and the withdrawn grant', async () => {
    const operationalHarness = createHarness({
      reviewVerdict: GRANTED_VERDICT,
      initialGoal: {},
    })
    const operationalGoal = operationalHarness.goals.goal
    if (operationalGoal === undefined) throw new Error('test goal missing')
    mkdirSync(join(operationalHarness.workspace, '.dsh', 'goal-continuity'), { recursive: true })
    writeFileSync(
      join(operationalHarness.workspace, '.dsh', 'goal-continuity', 'grants.json'),
      `${JSON.stringify([{ date: '2026-01-01', scope: 'the stand fixture', action: 'restore the stand mode' }])}\n`,
      'utf8',
    )
    turnStart(operationalHarness, 1)
    goalMessage(operationalHarness, operationalGoal, 1)
    const operationalAsk = await operationalHarness.questionGate(ASK, { pending: true })
    await expect(
      operationalHarness.executeCheckpoint({
        ...continuePlan('continue after the fixture'),
        decisions: [
          {
            id: DECISION_ID,
            askCallId: operationalAsk.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ],
      }),
    ).rejects.toThrow(/not admissible under assumptionPolicy "operational"/u)

    // The operational policy records no default for the grant-backed ask, and the
    // outstanding decision vetoes recovery: no resume, pending-decision withholding.
    expect(
      assumptionExists(
        operationalHarness.workspace,
        operationalHarness.session.id,
        operationalAsk.callId,
      ),
    ).toBe(false)
    turnEnd(operationalHarness, FINAL, 1)
    await settle(operationalHarness)
    expect(countCalls(operationalHarness, 'resume')).toBe(0)
    expect(withholdingReason(operationalHarness.workspace, operationalHarness.session.id)).toBe(
      'pending-decision',
    )

    const reversible = await BlockReviewHarness.create(
      { respond: () => GRANTED_VERDICT },
      { assumptionPolicy: 'reversible' },
    )
    try {
      const workspace = reversible.harness.workspace
      mkdirSync(join(workspace, '.dsh', 'goal-continuity'), { recursive: true })
      writeFileSync(
        join(workspace, '.dsh', 'goal-continuity', 'grants.json'),
        `${JSON.stringify([{ date: '2026-01-01', scope: 'the stand fixture', action: 'restore the stand mode' }])}\n`,
        'utf8',
      )
      reversible.harness.turnStart(1)
      const goal = reversible.harness.goal
      if (goal === undefined) throw new Error('test goal missing')
      reversible.harness.goalRound(goal, 1)
      const gate = await reversible.harness.question(ASK)
      reversible.harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      const merged = await reversible.harness.checkpoint({
        outcome: 'continue',
        verified: [],
        lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
        bottleneck: {
          id: DECISION_ID,
          owner: 'lead',
          action: 'user_decision',
          blockingLanes: [],
        },
        next: 'continue after the fixture',
      })
      expect(merged.text).toContain('decisions: 1')
      const assumptionDirectory = join(
        workspace,
        '.dsh',
        'goal-continuity',
        createHash('sha256').update(reversible.harness.session.id).digest('hex').slice(0, 16),
        'assumptions',
      )
      expect(readdirSync(assumptionDirectory)).toHaveLength(1)

      // The owner withdraws the grant after the second review and before `pending`.
      const withdrawn = await reversible.harness.question({
        questions: [
          {
            id: 'stand-mode-context-2',
            question: 'Which second context?',
            options: [
              { label: DEFAULT_LABEL, description: 'keeps the fast path' },
              { label: 'Use the session context', description: 'slower but broader' },
            ],
          },
        ],
      })
      writeFileSync(join(workspace, '.dsh', 'goal-continuity', 'grants.json'), '[]\n', 'utf8')
      expect(withdrawn.decision).toEqual({ kind: 'allow' })
      reversible.harness.dispatchQuestion(withdrawn.callId, {
        pending: true,
        callId: withdrawn.callId,
      })
      await expect(
        reversible.harness.checkpoint({
          outcome: 'continue',
          verified: [],
          lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
          bottleneck: {
            id: 'stand-mode-context-2',
            owner: 'lead',
            action: 'user_decision',
            blockingLanes: [],
          },
          decisions: [
            {
              id: 'stand-mode-context-2',
              askCallId: withdrawn.callId,
              kind: 'assumed',
              option: DEFAULT_LABEL,
              reversible: true,
            },
          ],
          next: 'continue',
        }),
      ).rejects.toThrow(
        /no matching trusted host assumption|not admissible|no longer authenticated|no longer authenticated|ambiguous ask/u,
      )
      expect(readdirSync(assumptionDirectory)).toHaveLength(1)
    } finally {
      await reversible.cleanup()
    }
  })

  it('settles a withdrawn-grant turn withheld under reversible', async () => {
    const harness = createHarness({
      reviewVerdict: GRANTED_VERDICT,
      config: { assumptionPolicy: 'reversible' },
      initialGoal: {},
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    const grants = join(harness.workspace, '.dsh', 'goal-continuity', 'grants.json')
    mkdirSync(join(harness.workspace, '.dsh', 'goal-continuity'), { recursive: true })
    writeFileSync(
      grants,
      `${JSON.stringify([{ date: '2026-01-01', scope: 'the stand fixture', action: 'restore' }])}\n`,
      'utf8',
    )
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const callId = 'call-withdrawn'
    await reviewedAsk(harness, ASK, callId)
    // The review saw the covering grant; the owner withdraws it during the wait.
    writeFileSync(grants, '[]\n', 'utf8')
    toolCall(harness, 'ask_user_question', ASK, {
      callId,
      turn: 1,
      result: JSON.stringify({ pending: true, callId }),
    })
    await expect(
      harness.executeCheckpoint({
        ...continuePlan('continue after the withdrawn grant'),
        decisions: [
          {
            id: DECISION_ID,
            askCallId: callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ],
      }),
    ).rejects.toThrow(/no matching trusted host assumption|no longer authenticated/u)
    expect(assumptionExists(harness.workspace, harness.session.id, callId)).toBe(false)
    turnEnd(harness, COMPLETED, 1)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(withholdingReason(harness.workspace, harness.session.id)).toBe('pending-decision')
  })

  it('retries one terminal stop without a manual resume', async () => {
    const harness = createHarness({
      config: { recovery: { maxContinuityStops: 1 } },
      initialGoal: {},
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    turnEnd(harness, FINAL, 1)
    await harness.flush()
    await new Promise((resolve) => setTimeout(resolve, 5))
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(harness.goals.goal?.activation).toBe('armed')
  })

  it('replays the seven historical asks and the guard that suppresses only later repeats', async () => {
    const harness = createHarness({ reviewVerdict: OPERATIONAL_VERDICT })
    const history = [
      { id: DECISION_ID, pending: true },
      { id: DECISION_ID, pending: true },
      { id: DECISION_ID, pending: true },
      { id: DECISION_ID, pending: true },
      { id: 'log-decision', pending: true },
      { id: 'db-decision', pending: false },
      { id: 'cache-decision', pending: false },
    ] as const
    const askOf = (id: string): Record<string, unknown> => ({
      questions: [
        {
          id,
          question: `Which ${id}?`,
          options: [
            { label: DEFAULT_LABEL, description: 'keeps the fast path' },
            { label: 'Use the session context' },
          ],
        },
      ],
    })
    turnStart(harness, 1)
    directMessage(harness)
    for (const entry of history) {
      askCall(
        harness,
        entry.id === DECISION_ID ? ASK : askOf(entry.id),
        entry.pending
          ? { pending: true }
          : { answers: [{ id: entry.id, selected: ['Use the session context'] }] },
        { turn: 1 },
      )
    }
    // The session genuinely carries the history: seven asks, five pending, and
    // the same stand-mode decision four times.
    const events = harness.session.snapshotEvents() as unknown as Array<{
      type?: string
      data?: { name?: string; arguments?: string; message?: { content?: Array<{ text?: string }> } }
    }>
    const calls = events.filter(
      (event) => event.type === 'tool/call' && event.data?.name === 'ask_user_question',
    )
    expect(calls).toHaveLength(7)
    const repeated = calls.filter(
      (event) => JSON.parse(event.data?.arguments ?? '{}').questions[0]?.id === DECISION_ID,
    )
    expect(repeated).toHaveLength(4)
    const pendingResults = events.filter((event) => {
      if (event.type !== 'tool/result') return false
      const text = event.data?.message?.content?.[0]?.text ?? ''
      try {
        return JSON.parse(text).pending === true
      } catch {
        return false
      }
    })
    expect(pendingResults).toHaveLength(5)

    // Adopt a goal, then repeat the decision: only the post-adoption dispatch
    // reaches the guard's ledger, so only the second such attempt is refused.
    const goal = setGoal(harness, { objective: 'Ship the migration.' })
    turnStart(harness, 2)
    goalMessage(harness, goal, 1)
    const firstRepeat = await harness.questionGate(ASK, { pending: true })
    expect(firstRepeat.allowed).toBe(true)
    const suppressed = await harness.questionGate(ASK, { pending: true })
    expect(suppressed.allowed).toBe(false)
    expect(JSON.stringify(suppressed.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
  })

  it('adopts without an epoch, preserves it across resume and extension, and stales it on revert', async () => {
    const harness = createHarness({ reviewVerdict: OPERATIONAL_VERDICT })
    turnStart(harness, 1)
    directMessage(harness)
    toolCall(harness, 'write', { file_path: 'src/a.ts', content: 'x' })
    await harness.executeCheckpoint(resumablePlan('keep the first step'))
    turnEnd(harness, COMPLETED, 1)
    await settle(harness)
    expect(countCalls(harness, 'create')).toBe(1)
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    const adoption = JSON.parse(readFileSync(checkpointPath(harness, 1), 'utf8')) as {
      epoch?: unknown
    }
    expect(adoption.epoch).toBeUndefined()

    turnStart(harness, 2)
    goalMessage(harness, goal, goal.roundsStarted)
    const first = await harness.questionGate(ASK, { pending: true })
    expect(first.allowed).toBe(true)
    await harness.executeCheckpoint(
      { ...continuePlan('continue after the assumption'), decisions: [] },
      { turn: 2 },
    )
    const firstRecord = JSON.parse(readFileSync(checkpointPath(harness, 2), 'utf8')) as {
      epoch?: { goalId?: string; objectiveDigest?: string; materialCounter?: number }
    }
    expect(firstRecord.epoch).toMatchObject({ goalId: goal.id, materialCounter: 0 })
    const epoch = firstRecord.epoch
    turnEnd(harness, COMPLETED, 2)
    await settle(harness)

    // An ordinary resume preserves the epoch.
    turnStart(harness, 3)
    goalMessage(harness, goal, goal.roundsStarted)
    turnEnd(harness, FINAL, 3)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(1)
    // A round-cap extension edits only the cap, so the epoch is unchanged.
    const current = harness.goals.goal
    if (current === undefined) throw new Error('test goal missing')
    harness.goals.edit(
      harness.agent,
      { id: current.id as never, revision: current.revision },
      { maxGoalRounds: 512 },
    )
    turnStart(harness, 4)
    goalMessage(harness, harness.goals.goal as never, current.roundsStarted)
    const assumedDecision = {
      id: DECISION_ID,
      askCallId: first.callId,
      kind: 'assumed',
      option: DEFAULT_LABEL,
      reversible: true,
    }
    await harness.executeCheckpoint(
      { ...continuePlan('continue after the extension'), decisions: [assumedDecision] },
      { turn: 4 },
    )
    const extended = JSON.parse(readFileSync(checkpointPath(harness, 4), 'utf8')) as {
      epoch?: unknown
    }
    expect(extended.epoch).toEqual(epoch)

    // An edit and revert still advances the material counter: the old checkpoint
    // epoch no longer matches, so its assumption cannot be re-authenticated.
    const status = harness.ctx.get('goalContinuityStatus') as {
<<<<<<< HEAD
      epochFor(agent: unknown): Parameters<typeof checkpointCloseIssue>[0]['epoch']
=======
      epochFor(agent: unknown): CheckpointGoalEpoch | undefined
>>>>>>> fix-recommended
    }
    harness.ctx.emit('goal/changed', {
      agent: harness.agent,
      change: {
        operation: 'edit',
        ref: { id: goal.id as never, revision: goal.revision + 1 },
        goal: { ...goal, objective: 'Ship a different migration.' },
      },
    } as never)
    harness.ctx.emit('goal/changed', {
      agent: harness.agent,
      change: {
        operation: 'edit',
        ref: { id: goal.id as never, revision: goal.revision + 2 },
        goal: { ...goal, objective: goal.objective },
      },
    } as never)
    expect(status.epochFor(harness.agent)?.materialCounter).toBe(2)
    // The saved turn-4 checkpoint still carries the pre-revert epoch; the close
    // verifier must accept it with its own receipt and refuse the reverted epoch.
    const saved = JSON.parse(readFileSync(checkpointPath(harness, 4), 'utf8')) as Record<
      string,
      unknown
    >
    const savedCallId = String(saved.callId)
    const savedDigest = String(saved.digest)
    const savedEpoch = saved.epoch as CheckpointGoalEpoch
    const closeWith = (epoch: CheckpointGoalEpoch | undefined): unknown =>
      checkpointCloseIssue({
        record: saved as never,
        checkpointId: String(saved.checkpoint),
        observations: [
          {
            toolName: 'work_checkpoint',
            arguments: {},
            ok: true,
            seq: 1,
            callId: savedCallId,
            detail: `Decision digest ${savedDigest}; call ${savedCallId}.`,
          },
        ],
        bottleneckAge: 2,
        fresh: true,
        defaultOnPending: true,
        enforceParallel: false,
        workerVisible: false,
        checkpointOrder: 2,
        epoch,
      })
    expect(closeWith(savedEpoch)).toBeUndefined()
    expect(closeWith(status.epochFor(harness.agent))).toContain('goal epoch no longer matches')
    await expect(
      harness.executeCheckpoint(
        { ...continuePlan('continue after the revert'), decisions: [assumedDecision] },
        { turn: 5 },
      ),
    ).rejects.toThrow(
      /no matching trusted host assumption|no longer authenticated|epoch|persisted question review is missing/u,
    )
  })

  it('blocks once when the steered wall-question turn ends without a dispatched ask', async () => {
    const harness = await reachWallQuestion()
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 3)
    goalMessage(harness, goal, goal.roundsStarted)
    turnEnd(harness, COMPLETED, 3)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(harness.goals.goal?.blockedReason?.message).toContain('wall-question steer failed')
  })

  it('resumes on the confirmed wall-question route without a duplicate ask', async () => {
    const harness = await reachWallQuestion()
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 3)
    goalMessage(harness, goal, goal.roundsStarted)
    const gate = await harness.questionGate(WALL_ASK, { pending: true })
    expect(gate.allowed).toBe(true)
    // While the wall question is outstanding the same decision is refused.
    const duplicate = await harness.questionGate(WALL_ASK, { pending: true })
    expect(duplicate.allowed).toBe(false)
    await harness.executeCheckpoint(
      {
        ...continuePlan(WALL_DEFAULT),
        bottleneck: {
          id: 'wall-route',
          owner: 'lead',
          action: 'user_decision',
          blockingLanes: [],
        },
        decisions: [],
      },
      { turn: 3 },
    )
    const wallRecord = JSON.parse(readFileSync(checkpointPath(harness, 3), 'utf8')) as {
      decisions?: Array<{ kind?: string; askCallId?: string; option?: string }>
      next?: string
    }
    expect(wallRecord.decisions).toContainEqual(
      expect.objectContaining({
        kind: 'assumed',
        askCallId: gate.callId,
        option: WALL_DEFAULT,
      }),
    )
    turnEnd(harness, COMPLETED, 3)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(2)
    expect(harness.goals.goal?.activation).toBe('armed')
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    // The resumed round receives the confirmed route, not another option.
    expect(wallRecord.next).toBe(WALL_DEFAULT)
    expect(noticeText(harness.injected.at(-1) as never)).toContain(WALL_DEFAULT)
    // The supervisor issued exactly one wall steer and never reissued it.
    expect(harness.followups).toHaveLength(1)
  })
})

async function reviewedAsk(
  harness: ReturnType<typeof createHarness>,
  args: Record<string, unknown>,
  callId: string,
): Promise<void> {
  const next = vi.fn(async () => ({ kind: 'allow' }))
  const waterfall = harness.ctx.waterfall as unknown as (
    name: string,
    exec: unknown,
    next: unknown,
  ) => Promise<unknown>
  const decision = await waterfall(
    'tools/pre-execute',
    {
      agent: harness.agent,
      name: 'ask_user_question',
      arguments: args,
      signal: new AbortController().signal,
      callId,
      rootCallId: callId,
    },
    next,
  )
  expect(decision).toEqual({ kind: 'allow' })
}

async function reachWallQuestion(): Promise<ReturnType<typeof createHarness>> {
  const harness = createHarness({
    reviewVerdict: WALL_VERDICT,
    config: { recovery: { maxContinuityStops: 1 } },
    initialGoal: {},
  })
  for (const turn of [1, 2]) {
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, turn)
    goalMessage(harness, goal, goal.roundsStarted)
    turnEnd(harness, FINAL, turn)
    await settle(harness)
  }
  expect(harness.followups).toHaveLength(1)
  expect(harness.goals.goal?.activation).toBe('disarmed')
  return harness
}
