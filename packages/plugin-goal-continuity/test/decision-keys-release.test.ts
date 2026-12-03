import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { goalContinuityStateDirectory } from '../lib/index.js'
import {
  askCall,
  countCalls,
  createHarness,
  type Harness,
  setGoal,
  turnEnd,
  turnStart,
} from './harness.js'

/**
 * A stored checkpoint decision identity is clipped and redacted, so only its
 * fixed-length key still names the complete ask and question. These regressions
 * pin the keyed coverage: one answered decision must release only itself.
 */

const COMPLETED = { kind: 'completed' }
const LONG_FIRST = `first-${'x'.repeat(200)}`
const LONG_SECOND = `second-${'y'.repeat(200)}`

function readState(harness: Harness, name: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(
      readFileSync(
        join(goalContinuityStateDirectory(harness.workspace, harness.session.id), name),
        'utf8',
      ),
    ) as Record<string, unknown>
  } catch {
    return undefined
  }
}

function subjectKey(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32)
}

function continuePlan(): Record<string, unknown> {
  return {
    outcome: 'continue',
    lanes: [{ id: 'work', owner: 'lead', scope: ['src/a.ts'], state: 'running' }],
    bottleneck: {
      id: 'the-next-step',
      owner: 'lead',
      action: 'lead_action',
      blockingLanes: ['work'],
      targets: ['src/a.ts'],
    },
    next: 'do the next step',
  }
}

function askOf(id: string): Record<string, unknown> {
  return {
    questions: [
      {
        id,
        question: `${id.slice(0, 12)}?`,
        options: [{ label: 'a' }, { label: 'b' }],
      },
    ],
  }
}

describe('checkpoint decision identity', () => {
  it('keeps the second unanswered decision held, then releases it when it is amended', async () => {
    const harness = createHarness()
    setGoal(harness)
    turnStart(harness, 1)
    const first = askCall(harness, askOf(LONG_FIRST), {
      answers: [{ id: LONG_FIRST, selected: ['a'] }],
    })
    const second = askCall(harness, askOf(LONG_SECOND), {
      answers: [{ id: LONG_SECOND, selected: ['b'] }],
    })
    // The first answer is amended; the second is still unanswered and must gate.
    await harness.executeCheckpoint({
      ...continuePlan(),
      decisions: [{ id: LONG_FIRST, askCallId: first, kind: 'answered', option: 'a' }],
    })
    turnEnd(harness, COMPLETED, 1)
    await harness.flush()
    expect(readState(harness, 'withholding.json')).toMatchObject({
      reason: 'user_decision',
      subjectKey: subjectKey(second),
    })
    expect(harness.goals.goal?.activation).toBe('disarmed')
    expect(countCalls(harness, 'resume')).toBe(0)

    // Answering the second decision releases the hold and continuation proceeds.
    turnStart(harness, 2)
    await harness.executeCheckpoint({
      ...continuePlan(),
      decisions: [{ id: LONG_SECOND, askCallId: second, kind: 'answered', option: 'b' }],
    })
    turnEnd(harness, COMPLETED, 2)
    await harness.flush()
    expect(readState(harness, 'withholding.json')).toBeUndefined()
    expect(harness.goals.goal?.activation).toBe('armed')
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('keeps the single-question release behavior', async () => {
    const harness = createHarness()
    setGoal(harness, { activation: 'disarmed' })
    turnStart(harness, 1)
    const callId = askCall(harness, askOf('mode'), {
      answers: [{ id: 'mode', selected: ['a'] }],
    })
    await harness.executeCheckpoint({
      ...continuePlan(),
      decisions: [{ id: 'mode', askCallId: callId, kind: 'answered', option: 'a' }],
    })
    turnEnd(harness, COMPLETED, 1)
    await harness.flush()
    expect(readState(harness, 'withholding.json')).toBeUndefined()
    expect(countCalls(harness, 'resume')).toBe(1)
  })
})
