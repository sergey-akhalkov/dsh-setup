import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { describe, expect, it } from 'vitest'
import { BlockReviewHarness } from './block-review-harness.js'
import { createHarness } from './harness.js'

/**
 * The question review and the duplicate guard cover any agent-initiated turn of
 * an active goal, not only a goal round; a direct-user turn, a subagent call,
 * and a pre-goal ask stay outside.
 */

const ASK = {
  questions: [
    {
      id: 'stand-mode-context',
      question: 'Which context?',
      options: [
        { label: 'Use the stand mode context (Recommended)' },
        { label: 'Use the session context' },
      ],
    },
  ],
}

function operational(): string {
  return `\`\`\`json\n${JSON.stringify({
    verdict: 'blocker',
    classification: {
      kind: 'operational',
      default: 'Use the stand mode context (Recommended)',
      reversible: true,
      resource: 'workspace',
    },
    evidence: [],
  })}\n\`\`\``
}

async function create(): Promise<{
  harness: BlockReviewHarness
  cleanup: () => Promise<void>
}> {
  return BlockReviewHarness.create({ respond: () => operational() })
}

function goalRound(harness: BlockReviewHarness, round = 3): void {
  harness.turnStart()
  const goal = harness.goal
  if (goal === undefined) throw new Error('test goal missing')
  goal.roundsStarted = round
  harness.goalRound(goal, round)
}

function notificationMessage(
  harness: BlockReviewHarness,
  source: { kind: string; form?: string },
): void {
  harness.append({
    type: 'user/message',
    data: {
      id: `notice-${harness.events.length}`,
      role: 'user',
      content: [{ type: 'text', text: 'a notification-driven turn started' }],
      source,
    },
  })
}

describe('question review scope', () => {
  it('reviews a goal round, a subagent-settlement turn, and a loop-guard notice turn', async () => {
    for (const mode of ['goal-round', 'settlement', 'loop-guard'] as const) {
      const { harness, cleanup } = await create()
      try {
        if (mode === 'goal-round') {
          goalRound(harness)
        } else if (mode === 'settlement') {
          harness.turnStart()
          notificationMessage(harness, { kind: 'subagent-settlement' })
        } else {
          harness.turnStart()
          notificationMessage(harness, { kind: 'loop-guard' })
        }
        const question = await harness.question(ASK)
        expect(question.decision).toEqual({ kind: 'allow' })
        expect(harness.startCalls).toHaveLength(1)
      } finally {
        await cleanup()
      }
    }
  })

  it('reviews the same decision only once on a notification-driven turn', async () => {
    const { harness, cleanup } = await create()
    try {
      goalRound(harness)
      const first = await harness.question(ASK)
      expect(first.decision).toEqual({ kind: 'allow' })
      harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
      harness.turnStart(2)
      notificationMessage(harness, { kind: 'subagent-settlement' })
      const repeat = await harness.question(ASK)
      expect(repeat.decision).not.toEqual({ kind: 'allow' })
      expect(JSON.stringify(repeat.decision)).toContain('GOAL_DECISION_ALREADY_ASKED')
    } finally {
      await cleanup()
    }
  })

  it('does not review a direct-user turn, a subagent call, or an inactive goal', async () => {
    const direct = await create()
    try {
      direct.harness.turnStart()
      direct.harness.directMessage('move the stand now')
      const question = await direct.harness.question(ASK)
      expect(question.decision).toEqual({ kind: 'allow' })
      expect(direct.harness.startCalls).toHaveLength(0)
    } finally {
      await direct.cleanup()
    }

    const subagent = await create()
    try {
      subagent.harness.turnStart()
      goalRound(subagent.harness)
      const child = {
        id: 'subagent-1',
        session: {
          id: 'subagent-1',
          header: {
            version: 1,
            id: 'subagent-1',
            createdAt: Date.now(),
            isSeeded: false,
            cwd: subagent.harness.workspace,
            origin: 'subagent',
            delegationDepth: 1,
            parentSession: 'root-agent',
          },
        },
        ctx: subagent.harness.ctx,
      } as unknown as Agent
      const question = await subagent.harness.question(ASK, child)
      expect(question.decision).toEqual({ kind: 'allow' })
      expect(subagent.harness.startCalls).toHaveLength(0)
    } finally {
      await subagent.cleanup()
    }

    const inactive = await create()
    try {
      inactive.harness.setGoal({ phase: 'paused' })
      inactive.harness.turnStart()
      const question = await inactive.harness.question(ASK)
      expect(question.decision).toEqual({ kind: 'allow' })
      expect(inactive.harness.startCalls).toHaveLength(0)
    } finally {
      await inactive.cleanup()
    }
  })

  it('leaves a pre-goal ask unguarded', async () => {
    const harness = createHarness({ reviewVerdict: operational() })
    harness.emitSession({ type: 'turn/start', seq: 1, time: Date.now(), data: { turn: 1 } })
    harness.emitSession({
      type: 'user/message',
      seq: 1,
      time: Date.now(),
      data: {
        id: 'direct-1',
        role: 'user',
        content: [{ type: 'text', text: 'ask me first' }],
        source: { kind: 'user' },
      },
    })
    const gate = await harness.questionGate(ASK, { pending: true })
    expect(gate.allowed).toBe(true)
    // No goal exists, so no question review record is written.
    let reviewed = true
    try {
      readdirSync(join(harness.workspace, '.dsh', 'goal-continuity', 'block-review'))
    } catch {
      reviewed = false
    }
    expect(reviewed).toBe(false)
  })
})
