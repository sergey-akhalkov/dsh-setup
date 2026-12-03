import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { goalContinuityStateDirectory } from '../lib/index.js'
import {
  askCall,
  checkpointCall,
  countCalls,
  createHarness,
  goalMessage,
  type Harness,
  noticeText,
  setGoal,
  toolCall,
  turnEnd,
  turnStart,
} from './harness.js'

/**
 * The bounded no-block ladder: a terminal stop retries with a changed route up
 * to `recovery.maxContinuityStops`, then asks one wall question; 0 keeps the
 * immediate block.
 */

const FINAL = {
  kind: 'aborted',
  reason: { kind: 'hook', reason: 'loop-guard:final: repeated line' },
}
const COMPLETED = { kind: 'completed' }

function stateDir(harness: Harness): string {
  return goalContinuityStateDirectory(harness.workspace, harness.agent.session.id)
}

function readState(harness: Harness, name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(stateDir(harness), name), 'utf8')) as Record<string, unknown>
}

function stateExists(harness: Harness, name: string): boolean {
  try {
    readFileSync(join(stateDir(harness), name))
    return true
  } catch {
    return false
  }
}

async function settle(harness: Harness): Promise<void> {
  await harness.flush()
  await new Promise((resolve) => setTimeout(resolve, 5))
  await harness.flush()
}

async function abortTurn(harness: Harness, turn: number): Promise<void> {
  const goal = harness.goals.goal
  if (goal === undefined) throw new Error('test goal missing')
  turnStart(harness, turn)
  goalMessage(harness, goal, turn)
  turnEnd(harness, FINAL, turn)
  await settle(harness)
}

const ASK = {
  questions: [
    {
      id: 'wall-route',
      question: 'Which route?',
      options: [
        { label: 'Continue on the narrowed route (Recommended)' },
        { label: 'Switch to a fresh worker route' },
        { label: 'Stop and report the remaining work' },
      ],
    },
  ],
}

const OPERATIONAL_VERDICT = [
  '```json',
  JSON.stringify({
    verdict: 'blocker',
    classification: {
      kind: 'operational',
      default: 'Continue on the narrowed route (Recommended)',
      reversible: true,
      resource: 'workspace',
    },
    evidence: [],
  }),
  '```',
].join('\n')

describe('bounded recovery ladder', () => {
  it('retries a compaction-unavailable terminal stop with a changed route', async () => {
    const harness = createHarness()
    setGoal(harness, { roundsStarted: 2 })
    await abortTurn(harness, 1)
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(harness.goals.goal?.activation).toBe('armed')
    expect(noticeText(harness.injected.at(-1) as never)).toContain('Changed route')
    expect(noticeText(harness.injected.at(-1) as never)).toContain('retry 1 of 3')
  })

  it('enters the ladder on an ordinary compaction error and an empty range', async () => {
    for (const compactNow of [
      async () => {
        throw new Error('summary failed')
      },
      async () => null,
    ]) {
      const harness = createHarness({ compaction: { compactNow } })
      setGoal(harness, { roundsStarted: 2 })
      await abortTurn(harness, 1)
      expect(countCalls(harness, 'resume')).toBe(1)
      expect(harness.goals.goal?.blockedReason).toBeUndefined()
    }
  })

  it('counts three resumed turns and then steers one wall question', async () => {
    const harness = createHarness()
    setGoal(harness, { roundsStarted: 2 })
    for (const turn of [1, 2, 3, 4]) await abortTurn(harness, turn)
    expect(countCalls(harness, 'resume')).toBe(3)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(harness.goals.goal?.activation).toBe('disarmed')
    expect(harness.followups).toHaveLength(1)
    const steer = noticeText(harness.followups[0] as never)
    expect(steer).toContain('wall question')
    expect(steer).toContain('Recommended')
    expect(steer).toContain('2-4 options')
  })

  it('keeps the retry count across a goal revision and skips the no-effect veto', async () => {
    const harness = createHarness()
    setGoal(harness, { roundsStarted: 2 })
    await abortTurn(harness, 1)
    await abortTurn(harness, 2)
    // Two no-effect terminal rounds would have withheld outside the ladder.
    expect(countCalls(harness, 'resume')).toBe(2)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(harness.goals.goal?.revision).toBeGreaterThan(2)
  })

  it('keeps the claim without a resume or increment while the driver is busy', async () => {
    let calls = 0
    const compactNow = vi.fn(async () => {
      calls += 1
      if (calls === 1) {
        const error = new Error('busy') as Error & { code: string }
        error.code = 'busy'
        throw error
      }
      return { compacted: true }
    })
    const harness = createHarness({ compaction: { compactNow } })
    setGoal(harness, { roundsStarted: 2 })
    await abortTurn(harness, 1)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(stateExists(harness, 'recovery.json')).toBe(true)
    harness.emitStatus('idle')
    await settle(harness)
    expect(compactNow).toHaveBeenCalledTimes(2)
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('preserves an interrupted disposal claim and releases a user-cancelled one', async () => {
    const disposed = createHarness({
      compaction: {
        compactNow: async () => {
          const error = new Error('cancelled') as Error & {
            code: string
            name: string
            cause: { kind: string }
          }
          error.code = 'cancelled'
          error.name = 'ManualCompactionError'
          error.cause = { kind: 'agent-disposed' }
          throw error
        },
      },
    })
    setGoal(disposed, { roundsStarted: 2 })
    await abortTurn(disposed, 1)
    expect(stateExists(disposed, 'recovery.json')).toBe(true)
    expect(countCalls(disposed, 'resume')).toBe(0)
    expect(disposed.goals.goal?.blockedReason).toBeUndefined()

    const cancelled = createHarness({
      compaction: {
        compactNow: async () => {
          const error = new Error('cancelled') as Error & {
            code: string
            name: string
            cause: { kind: string }
          }
          error.code = 'cancelled'
          error.name = 'ManualCompactionError'
          error.cause = { kind: 'user' }
          throw error
        },
      },
    })
    setGoal(cancelled, { roundsStarted: 2 })
    await abortTurn(cancelled, 1)
    expect(stateExists(cancelled, 'recovery.json')).toBe(false)
    expect(countCalls(cancelled, 'resume')).toBe(0)
    expect(stateExists(cancelled, 'stop-marker.json')).toBe(true)
  })

  it('charges each changed-route retry against the durable session budget', async () => {
    const harness = createHarness({ config: { maxSessionResumes: 1 } })
    setGoal(harness, { roundsStarted: 2 })
    await abortTurn(harness, 1)
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(readState(harness, 'consumed.json').resumes).toBe(1)
    await abortTurn(harness, 2)
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(readState(harness, 'withholding.json').reason).toBe('budget')
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })

  it('does not let one retry disable the no-effect rule for ordinary rounds', async () => {
    const harness = createHarness()
    setGoal(harness, { roundsStarted: 2 })
    await abortTurn(harness, 1)
    expect(countCalls(harness, 'resume')).toBe(1)
    for (const turn of [2, 3]) {
      const goal = harness.goals.goal
      if (goal === undefined) throw new Error('test goal missing')
      turnStart(harness, turn)
      goalMessage(harness, goal, turn)
      turnEnd(harness, COMPLETED, turn)
      await settle(harness)
    }
    expect(readState(harness, 'withholding.json').reason).toBe('no-effect')
  })

  it('does not treat an unrelated ask as the wall question', async () => {
    const harness = createHarness()
    setGoal(harness, { roundsStarted: 2 })
    for (const turn of [1, 2, 3, 4]) await abortTurn(harness, turn)
    expect(harness.followups).toHaveLength(1)
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 5)
    goalMessage(harness, goal, 5)
    const unrelated = await harness.questionGate(
      {
        questions: [
          {
            id: 'some-other-decision',
            question: 'Unrelated?',
            options: [{ label: 'Yes (Recommended)' }, { label: 'No' }],
          },
        ],
      },
      { pending: true },
    )
    expect(unrelated.allowed).toBe(true)
    turnEnd(harness, COMPLETED, 5)
    await settle(harness)
    expect(harness.goals.goal?.blockedReason?.message).toContain('wall-question steer failed')
  })

  it('lets a user Stop before the wall dispatch win over the failed-steer block', async () => {
    const harness = createHarness()
    setGoal(harness, { roundsStarted: 2 })
    for (const turn of [1, 2, 3, 4]) await abortTurn(harness, turn)
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 5)
    goalMessage(harness, goal, 5)
    turnEnd(harness, { kind: 'aborted', reason: { kind: 'user' } }, 5)
    await settle(harness)
    expect(harness.goals.goal?.blockedReason?.code).not.toBe('continuity-stopped')
    expect(stateExists(harness, 'stop-marker.json')).toBe(true)
  })

  it('blocks a recurring terminal stop after the wall question even with compaction available', async () => {
    const compactNow = vi.fn(async () => {
      throw new Error('compaction unavailable during the ladder')
    })
    const harness = createHarness({
      reviewVerdict: OPERATIONAL_VERDICT,
      compaction: { compactNow },
    })
    setGoal(harness, { roundsStarted: 2 })
    for (const turn of [1, 2, 3, 4]) await abortTurn(harness, turn)
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 5)
    goalMessage(harness, goal, 5)
    await harness.questionGate(ASK, { pending: true })
    turnEnd(harness, COMPLETED, 5)
    await settle(harness)
    expect(harness.goals.goal?.activation).toBe('armed')
    const calls = compactNow.mock.calls.length
    await abortTurn(harness, 6)
    expect(compactNow.mock.calls.length).toBe(calls)
    expect(harness.goals.goal?.blockedReason?.message).toContain('wall question')
  })

  it('revalidates the claim identity before retrying a compaction error', async () => {
    let harness: Harness | undefined
    const compactNow = vi.fn(async () => {
      if (harness?.goals.goal !== undefined) harness.goals.goal.revision += 1
      throw new Error('summary failed')
    })
    harness = createHarness({ compaction: { compactNow } })
    setGoal(harness, { roundsStarted: 2 })
    await abortTurn(harness, 1)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readState(harness, 'withholding.json').reason).toBe('fault')
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })

  it('retries with the watchdog disabled and never double-resumes with it enabled', async () => {
    const disabled = createHarness({
      config: { watchdogSeconds: 0 },
    })
    setGoal(disabled, { roundsStarted: 2 })
    await abortTurn(disabled, 1)
    expect(countCalls(disabled, 'resume')).toBe(1)

    vi.useFakeTimers()
    try {
      const enabled = createHarness({
        compaction: { compactNow: async () => ({ compacted: true }) },
        config: { watchdogSeconds: 5, watchdogGraceSeconds: 0 },
      })
      setGoal(enabled, { roundsStarted: 2 })
      turnStart(enabled, 1)
      const goal = enabled.goals.goal
      if (goal === undefined) throw new Error('test goal missing')
      goalMessage(enabled, goal, 1)
      turnEnd(enabled, FINAL, 1)
      await vi.advanceTimersByTimeAsync(100)
      expect(countCalls(enabled, 'resume')).toBe(1)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(countCalls(enabled, 'resume')).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('releases the claim and blocks visibly when the retry resume fails', async () => {
    const harness = createHarness()
    setGoal(harness, { roundsStarted: 2 })
    harness.goals.failResumeAttempts = 100
    await abortTurn(harness, 1)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(readState(harness, 'withholding.json').reason).toBe('fault')
    expect(stateExists(harness, 'recovery.json')).toBe(false)
  })

  it('keeps the claim when recoveryFailure cannot block, and the next restart gates on it', async () => {
    const harness = createHarness({ config: { recovery: { maxContinuityStops: 0 } } })
    setGoal(harness, { roundsStarted: 2 })
    // A non-stale block rejection is the one failure terminate cannot swallow
    // durably: the claim must stay as the guard the next restart reads.
    vi.spyOn(harness.goals, 'block').mockImplementationOnce(() => {
      throw Object.assign(new Error('injected'), { code: 'GOAL_INVALID_TRANSITION' })
    })
    await abortTurn(harness, 1)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(stateExists(harness, 'recovery.json')).toBe(true)
    expect(readState(harness, 'withholding.json').reason).toBe('fault')

    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    const restarted = createHarness({
      restart: true,
      knownClear: true,
      workspace: harness.workspace,
      sessionId: harness.agent.session.id,
      events: [...harness.agent.session.snapshotEvents()],
      initialGoal: { ...goal, activation: 'armed' },
    })
    await settle(restarted)
    // The surviving claim still gates the restart: the retried block succeeds
    // and no automatic resume follows.
    expect(countCalls(restarted, 'block')).toBe(1)
    expect(countCalls(restarted, 'resume')).toBe(0)
    expect(restarted.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(stateExists(restarted, 'recovery.json')).toBe(false)
  })

  it('does not retry a done plan, an outstanding decision, a spent budget, or the hard cap', async () => {
    const done = createHarness()
    const doneGoal = setGoal(done, { roundsStarted: 2 })
    turnStart(done, 1)
    goalMessage(done, doneGoal, 1)
    checkpointCall(
      done,
      {
        outcome: 'done',
        verified: ['finished'],
        next: 'report the result',
      },
      { turn: 1 },
    )
    turnEnd(done, FINAL, 1)
    await settle(done)
    expect(countCalls(done, 'resume')).toBe(0)
    expect(readState(done, 'withholding.json').reason).toBe('done')

    const pending = createHarness()
    const pendingGoal = setGoal(pending, { roundsStarted: 2 })
    turnStart(pending, 1)
    goalMessage(pending, pendingGoal, 1)
    askCall(pending, ASK, { pending: true }, { turn: 1 })
    turnEnd(pending, FINAL, 1)
    await settle(pending)
    expect(countCalls(pending, 'resume')).toBe(0)
    expect(readState(pending, 'withholding.json').reason).toBe('pending-decision')

    const budget = createHarness({
      compaction: { compactNow: async () => ({ compacted: true }) },
      config: { maxSessionResumes: 0 },
    })
    setGoal(budget, { roundsStarted: 2 })
    await abortTurn(budget, 1)
    expect(countCalls(budget, 'resume')).toBe(0)
    expect(readState(budget, 'withholding.json').reason).toBe('budget')

    const capped = createHarness({
      compaction: { compactNow: async () => ({ compacted: true }) },
    })
    setGoal(capped, { roundsStarted: 5, maxGoalRounds: 5 })
    await abortTurn(capped, 1)
    expect(countCalls(capped, 'resume')).toBe(0)
    expect(capped.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })
})

describe('wall question at the retry bound', () => {
  it('blocks once when the steered turn settles without a dispatched ask', async () => {
    const harness = createHarness()
    setGoal(harness, { roundsStarted: 2 })
    for (const turn of [1, 2, 3, 4]) await abortTurn(harness, turn)
    expect(harness.followups).toHaveLength(1)
    const wall = harness.goals.goal
    if (wall === undefined) throw new Error('test goal missing')
    turnStart(harness, 5)
    goalMessage(harness, wall, 5)
    turnEnd(harness, COMPLETED, 5)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(3)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(harness.goals.goal?.blockedReason?.message).toContain('wall-question steer failed')
  })

  it('resumes the next round on a confirmed wall-question default without a duplicate ask', async () => {
    const harness = createHarness({ reviewVerdict: OPERATIONAL_VERDICT })
    setGoal(harness, { roundsStarted: 2 })
    for (const turn of [1, 2, 3, 4]) await abortTurn(harness, turn)
    expect(harness.followups).toHaveLength(1)
    const wall = harness.goals.goal
    if (wall === undefined) throw new Error('test goal missing')
    turnStart(harness, 5)
    goalMessage(harness, wall, 5)
    const gate = await harness.questionGate(ASK, { pending: true })
    expect(gate.allowed).toBe(true)
    turnEnd(harness, COMPLETED, 5)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(4)
    expect(harness.goals.goal?.activation).toBe('armed')
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    // The duplicate guard denies a repeated decision; the recorded outcome is the route.
    const repeat = await harness.questionGate(ASK, { pending: true })
    expect(repeat.allowed).toBe(false)
  })

  it('blocks with the options when a terminal stop recurs after a dispatched wall question', async () => {
    const harness = createHarness({ reviewVerdict: OPERATIONAL_VERDICT })
    setGoal(harness, { roundsStarted: 2 })
    for (const turn of [1, 2, 3, 4]) await abortTurn(harness, turn)
    const wall = harness.goals.goal
    if (wall === undefined) throw new Error('test goal missing')
    turnStart(harness, 5)
    goalMessage(harness, wall, 5)
    await harness.questionGate(ASK, { pending: true })
    turnEnd(harness, COMPLETED, 5)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(4)
    await abortTurn(harness, 6)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(harness.goals.goal?.blockedReason?.message).toContain('wall question')
    expect(harness.goals.goal?.blockedReason?.message).toContain('Recommended')
  })

  it('resets the ladder after the wall round makes real progress', async () => {
    const harness = createHarness({ reviewVerdict: OPERATIONAL_VERDICT })
    setGoal(harness, { roundsStarted: 2 })
    for (const turn of [1, 2, 3, 4]) await abortTurn(harness, turn)
    const wall = harness.goals.goal
    if (wall === undefined) throw new Error('test goal missing')
    turnStart(harness, 5)
    goalMessage(harness, wall, 5)
    await harness.questionGate(ASK, { pending: true })
    turnEnd(harness, COMPLETED, 5)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(4)
    // A later round with real work clears the wall and the retry count.
    const after = harness.goals.goal
    if (after === undefined) throw new Error('test goal missing')
    turnStart(harness, 6)
    goalMessage(harness, after, after.roundsStarted)
    toolCall(harness, 'write', { file_path: 'src/progress.ts', content: 'x' }, { turn: 6 })
    turnEnd(harness, COMPLETED, 6)
    await settle(harness)
    // A subsequent terminal stop retries again instead of blocking on the old wall.
    await abortTurn(harness, 7)
    expect(countCalls(harness, 'resume')).toBe(5)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(harness.followups).toHaveLength(1)
  })
})
