import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  checkpointCall,
  countCalls,
  createHarness,
  directMessage,
  goalMessage,
  noticeText,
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
    classification: { kind: 'operational', default: DEFAULT_LABEL, reversible: true },
    evidence: [],
    confidence: 'high',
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
    checkpointCall(harness, continuePlan('keep the first step'), { turn: 1 })
    turnEnd(harness, COMPLETED, 1)
    await harness.flush()
    expect(countCalls(harness, 'create')).toBe(1)
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')

    // Turn 2: the same decision is asked twice in one goal round.
    turnStart(harness, 2)
    goalMessage(harness, goal, goal.roundsStarted)
    const first = await harness.questionGate(ASK, {
      pending: true,
      callId: 'call-pending',
    })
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
    })

    const second = await harness.questionGate(ASK, {
      pending: true,
      callId: 'call-pending',
    })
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
})
