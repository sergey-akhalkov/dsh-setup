import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  lateAnswer,
  noticeText,
  setGoal,
  turnEnd,
  turnStart,
} from './harness.js'

const FINAL = {
  kind: 'aborted',
  reason: { kind: 'hook', reason: 'loop-guard:final: repeated line' },
}
const UNKNOWN = { kind: 'aborted', reason: { kind: 'hook', reason: 'other-plugin' } }
const USER_ABORT = { kind: 'aborted', reason: { kind: 'user' } }
const MAX_TOKENS = { kind: 'max-tokens' }
const TRANSPORT = { kind: 'error', error: { message: 'fetch failed', code: 'TRANSPORT' } }
const COMPLETED = { kind: 'completed' }

function stateDir(harness: Harness): string {
  return goalContinuityStateDirectory(harness.workspace, harness.agent.session.id)
}

function writeRecord(harness: Harness, name: string, value: unknown): void {
  mkdirSync(stateDir(harness), { recursive: true })
  writeFileSync(join(stateDir(harness), name), `${JSON.stringify(value)}\n`, 'utf8')
}

function readRecord(harness: Harness, name: string): unknown {
  return JSON.parse(readFileSync(join(stateDir(harness), name), 'utf8'))
}

async function settle(harness: Harness): Promise<void> {
  await harness.flush()
  await new Promise((resolve) => setTimeout(resolve, 5))
  await harness.flush()
}

/** Run one goal-round terminal abort through the supervisor. */
async function terminalAbort(harness: Harness, reason: Record<string, unknown>): Promise<void> {
  const goal = harness.goals.goal
  if (goal === undefined) throw new Error('test goal missing')
  turnStart(harness)
  goalMessage(harness, goal, 1)
  turnEnd(harness, reason)
  await settle(harness)
}

function compactionFake(result: unknown = { compacted: true }) {
  const compactNow = vi.fn(async () => result)
  return { compactNow }
}

describe('compaction recovery', () => {
  for (const [name, reason] of [
    ['a loop-guard final stop', FINAL],
    ['an unrecognized hook cause', UNKNOWN],
    ['max tokens', MAX_TOKENS],
    ['an agent error', TRANSPORT],
  ] as const) {
    it(`compacts and resumes once after ${name}`, async () => {
      const compaction = compactionFake()
      const harness = createHarness({ compaction })
      setGoal(harness, { roundsStarted: 2 })
      await terminalAbort(harness, reason)
      expect(compaction.compactNow).toHaveBeenCalledTimes(1)
      expect(countCalls(harness, 'resume')).toBe(1)
      expect(harness.goals.goal?.activation).toBe('armed')
      expect(harness.injected).toHaveLength(1)
      expect(noticeText(harness.injected[0] as never)).toContain('compacted the context')
      let claim = true
      try {
        readRecord(harness, 'recovery.json')
      } catch {
        claim = false
      }
      expect(claim).toBe(false)
    })
  }

  it('claims recovery before starting compaction', async () => {
    const compaction = {
      compactNow: vi.fn(async () => {
        const claim = readRecord(compactionHarness, 'recovery.json') as {
          phase?: string
        }
        expect(claim.phase).toBe('claimed')
        return { compacted: true }
      }),
    }
    const compactionHarness = createHarness({ compaction })
    setGoal(compactionHarness, { roundsStarted: 2 })
    await terminalAbort(compactionHarness, FINAL)
    expect(countCalls(compactionHarness, 'resume')).toBe(1)
  })

  it('blocks with continuity-stopped when compaction is unavailable, fails, or is empty', async () => {
    for (const compaction of [
      undefined,
      { compactNow: async () => null },
      {
        compactNow: async () => {
          throw new Error('summary failed')
        },
      },
    ]) {
      const harness = createHarness({
        ...(compaction === undefined ? {} : { compaction }),
        config: { recovery: { maxContinuityStops: 0 } },
      })
      setGoal(harness, { roundsStarted: 2 })
      await terminalAbort(harness, FINAL)
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
      expect(harness.injected).toHaveLength(1)
      expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'fault' })
    }
  })

  it('blocks when the resume fails after compaction', async () => {
    const harness = createHarness({
      compaction: compactionFake(),
      config: { recovery: { maxContinuityStops: 0 } },
    })
    setGoal(harness, { roundsStarted: 2 })
    harness.goals.failResumeAttempts = 2
    await terminalAbort(harness, MAX_TOKENS)
    expect(countCalls(harness, 'resume')).toBe(2)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(harness.injected).toHaveLength(1)
  })

  it('does not bypass the hard cap when replaying a compacted claim', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      config: { hardMaxGoalRounds: 10 },
      initialGoal: { roundsStarted: 11, maxGoalRounds: 20, activation: 'disarmed' },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: COMPLETED }, seq: 2 },
      ],
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    writeRecord(harness, 'recovery.json', {
      version: 1,
      goalId: goal.id,
      revision: goal.revision,
      turn: 1,
      cause: 'agent-error',
      phase: 'compacted',
      at: 'now',
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })

  it('settles a claim whose resume already committed before the crash', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: {
        id: 'goal-fixed',
        roundsStarted: 2,
        activation: 'disarmed',
        revision: 2,
      },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: COMPLETED }, seq: 2 },
        {
          type: 'goal/change',
          data: {
            kind: 'goal/change',
            operation: 'resume',
            goal: { id: 'goal-fixed', revision: 2, phase: 'active' },
            roundsStarted: 2,
          },
          seq: 3,
        },
      ],
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    writeRecord(harness, 'recovery.json', {
      version: 1,
      goalId: goal.id,
      revision: 1,
      turn: 1,
      cause: 'agent-error',
      phase: 'compacted',
      at: 'now',
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    let claim = true
    try {
      readRecord(harness, 'recovery.json')
    } catch {
      claim = false
    }
    expect(claim).toBe(false)
  })

  it('blocks visibly when compaction rejects with a non-error value', async () => {
    const harness = createHarness({
      compaction: { compactNow: vi.fn(async () => Promise.reject(null)) },
      config: { recovery: { maxContinuityStops: 0 } },
    })
    setGoal(harness, { roundsStarted: 2 })
    await terminalAbort(harness, FINAL)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    let claim = true
    try {
      readRecord(harness, 'recovery.json')
    } catch {
      claim = false
    }
    expect(claim).toBe(false)
  })

  it('claims the settled identity before waiting for idle', async () => {
    const compaction = compactionFake()
    const harness = createHarness({ compaction })
    setGoal(harness, { roundsStarted: 2 })
    harness.emitStatus('running')
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    turnEnd(harness, FINAL)
    expect(readRecord(harness, 'recovery.json')).toMatchObject({ phase: 'claimed', turn: 1 })
    goal.revision += 1
    harness.emitStatus('idle')
    await settle(harness)
    expect(compaction.compactNow).not.toHaveBeenCalled()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })

  it('releases a late answer before the terminal recovery veto', async () => {
    const compaction = compactionFake()
    const harness = createHarness({ compaction })
    setGoal(harness, { roundsStarted: 2 })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const question = askCall(
      harness,
      { questions: [{ id: 'which', question: 'Which?' }] },
      { pending: true },
      { turn: 1 },
    )
    turnEnd(harness, COMPLETED, 1)
    await settle(harness)
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'pending-decision' })
    turnStart(harness, 2)
    lateAnswer(harness, question, JSON.stringify({ answers: [{ id: 'which', selected: ['a'] }] }))
    checkpointCall(
      harness,
      {
        outcome: 'continue',
        verified: ['the answer is available'],
        lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
        bottleneck: {
          id: 'next',
          owner: 'lead',
          action: 'lead_action',
          blockingLanes: [],
          targets: ['src/a.ts'],
        },
        decisions: [{ id: 'which', askCallId: question, kind: 'answered', option: 'a' }],
        next: 'continue',
      },
      { turn: 2 },
    )
    turnEnd(harness, FINAL, 2)
    await settle(harness)
    let present = true
    try {
      readRecord(harness, 'withholding.json')
    } catch {
      present = false
    }
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(present).toBe(false)
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('keeps a logged Stop from the watchdog after a failed marker write', async () => {
    vi.useFakeTimers()
    try {
      const harness = createHarness({
        restart: true,
        knownClear: true,
        config: { watchdogSeconds: 5, watchdogGraceSeconds: 0 },
        initialGoal: { roundsStarted: 2, activation: 'disarmed' },
        events: [
          { type: 'turn/start', data: { turn: 1 }, seq: 1 },
          {
            type: 'user/message',
            data: { source: { kind: 'goal' } },
            seq: 2,
          },
          {
            type: 'turn/end',
            data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
            seq: 3,
          },
        ],
      })
      await harness.flush()
      expect(countCalls(harness, 'resume')).toBe(0)
      await vi.advanceTimersByTimeAsync(5_000)
      await harness.flush()
      expect(countCalls(harness, 'resume')).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('replays the non-goal Stop opt-in at restart', async () => {
    const optedIn = createHarness({
      restart: true,
      knownClear: true,
      config: { resumeAfterUserStop: 'non-goal' },
      initialGoal: { roundsStarted: 2, activation: 'disarmed' },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'user/message', data: { source: { kind: 'user' } }, seq: 2 },
        {
          type: 'turn/end',
          data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
          seq: 3,
        },
      ],
    })
    await settle(optedIn)
    expect(countCalls(optedIn, 'resume')).toBe(1)

    const goalRound = createHarness({
      restart: true,
      knownClear: true,
      config: { resumeAfterUserStop: 'non-goal' },
      initialGoal: { roundsStarted: 2, activation: 'disarmed' },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'user/message', data: { source: { kind: 'goal' } }, seq: 2 },
        {
          type: 'turn/end',
          data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } },
          seq: 3,
        },
      ],
    })
    await settle(goalRound)
    expect(countCalls(goalRound, 'resume')).toBe(0)
  })

  it('reuses a paid final resume slot during terminal recovery', async () => {
    const harness = createHarness({
      compaction: compactionFake(),
      consumed: { resumes: 1 },
      config: { maxSessionResumes: 1 },
    })
    setGoal(harness, { roundsStarted: 2 })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    writeRecord(harness, 'operation.json', {
      version: 1,
      kind: 'resume',
      goalId: goal.id,
      revision: goal.revision,
      resumes: 1,
      extensions: {},
      at: 'now',
    })
    await terminalAbort(harness, FINAL)
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(readRecord(harness, 'consumed.json')).toMatchObject({ resumes: 1 })
  })

  it('reuses a committed resume after a crash before journal cleanup', async () => {
    const harness = createHarness({
      compaction: compactionFake(),
      consumed: { resumes: 1 },
      config: { maxSessionResumes: 1 },
    })
    setGoal(harness, { roundsStarted: 2 })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    writeRecord(harness, 'operation.json', {
      version: 1,
      kind: 'resume',
      goalId: goal.id,
      revision: goal.revision,
      resumes: 1,
      extensions: {},
      at: 'now',
    })
    harness.emitSession({
      type: 'goal/change',
      data: {
        kind: 'goal/change',
        operation: 'resume',
        goal: { id: goal.id, revision: goal.revision + 1, phase: 'active' },
      },
    })
    await terminalAbort(harness, FINAL)
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(readRecord(harness, 'consumed.json')).toMatchObject({ resumes: 1 })
  })

  it('keeps a round-limit goal blocked on a second reconciliation with done withholding', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: {
        phase: 'blocked',
        activation: 'disarmed',
        blockedReason: { code: 'round-limit', message: 'round cap' },
      },
    })
    setGoal(harness, { roundsStarted: 3 })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    writeRecord(harness, 'withholding.json', {
      version: 1,
      reason: 'done',
      detail: 'finished',
      subject: goal.id,
      at: 'now',
    })
    await settle(harness)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'done' })
  })

  it('starts maintenance on idle and then retries if the driver wakes first', async () => {
    const compaction = compactionFake()
    const harness = createHarness({ compaction })
    setGoal(harness, { roundsStarted: 2 })
    harness.emitStatus('running')
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    turnEnd(harness, FINAL)
    harness.emitStatus('idle')
    harness.emitStatus('running')
    await settle(harness)
    expect(compaction.compactNow).toHaveBeenCalledTimes(1)
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('does not bypass the session budget, the round cap, or recovery.enabled false', async () => {
    const budget = createHarness({
      compaction: compactionFake(),
      config: { maxSessionResumes: 0 },
    })
    setGoal(budget, { roundsStarted: 2 })
    await terminalAbort(budget, FINAL)
    expect(countCalls(budget, 'resume')).toBe(0)
    expect(budget.goals.goal?.blockedReason?.code).toBe('continuity-stopped')

    const cap = createHarness({ compaction: compactionFake() })
    setGoal(cap, { roundsStarted: 10, maxGoalRounds: 10 })
    await terminalAbort(cap, FINAL)
    expect(countCalls(cap, 'resume')).toBe(0)
    expect(cap.goals.goal?.blockedReason?.code).toBe('continuity-stopped')

    const disabled = createHarness({
      compaction: compactionFake(),
      config: { recovery: { enabled: false } },
    })
    setGoal(disabled, { roundsStarted: 2 })
    await terminalAbort(disabled, FINAL)
    expect(countCalls(disabled, 'resume')).toBe(0)
    expect(disabled.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })

  it('vetoes a done plan, an unresolved decision, or a pending ask', async () => {
    const done = createHarness({ compaction: compactionFake() })
    setGoal(done, { roundsStarted: 2 })
    turnStart(done)
    const first = done.goals.goal
    if (first === undefined) throw new Error('test goal missing')
    goalMessage(done, first, 1)
    checkpointCall(done, { outcome: 'done', next: 'finished' })
    turnEnd(done, MAX_TOKENS)
    await settle(done)
    expect(countCalls(done, 'resume')).toBe(0)
    expect(readRecord(done, 'withholding.json')).toMatchObject({ reason: 'done' })

    const decision = createHarness({ compaction: compactionFake() })
    setGoal(decision, { roundsStarted: 2 })
    turnStart(decision)
    const second = decision.goals.goal
    if (second === undefined) throw new Error('test goal missing')
    goalMessage(decision, second, 1)
    checkpointCall(decision, {
      outcome: 'continue',
      lanes: [{ id: 'l', owner: 'lead', scope: ['src'], state: 'running' }],
      bottleneck: {
        id: 'pick',
        owner: 'lead',
        action: 'user_decision',
        blockingLanes: [],
      },
      next: 'wait',
    })
    turnEnd(decision, MAX_TOKENS)
    await settle(decision)
    expect(countCalls(decision, 'resume')).toBe(0)
    expect(readRecord(decision, 'withholding.json')).toMatchObject({ reason: 'user_decision' })

    const pending = createHarness({ compaction: compactionFake() })
    setGoal(pending, { roundsStarted: 2 })
    turnStart(pending)
    const third = pending.goals.goal
    if (third === undefined) throw new Error('test goal missing')
    goalMessage(pending, third, 1)
    askCall(
      pending,
      { questions: [{ id: 'pick', question: 'which?' }] },
      {
        pending: true,
      },
    )
    turnEnd(pending, MAX_TOKENS)
    await settle(pending)
    expect(countCalls(pending, 'resume')).toBe(0)
    expect(readRecord(pending, 'withholding.json')).toMatchObject({
      reason: 'pending-decision',
    })
  })

  it('lets a user Stop during compaction win and release the claim', async () => {
    let release: (value: unknown) => void = () => undefined
    const pending = new Promise((resolve) => {
      release = resolve
    })
    const harness = createHarness({ compaction: { compactNow: () => pending } })
    setGoal(harness, { roundsStarted: 2 })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    turnEnd(harness, FINAL)
    await harness.flush()
    // A Stop lands while the compaction is still running.
    turnStart(harness, 2)
    turnEnd(harness, USER_ABORT, 2)
    release({ compacted: true })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readRecord(harness, 'stop-marker.json')).toMatchObject({ goalId: goal.id })
    let claim = true
    try {
      readRecord(harness, 'recovery.json')
    } catch {
      claim = false
    }
    expect(claim).toBe(false)
  })

  it('blocks when a restart finds an unverifiable claim', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: { roundsStarted: 2, activation: 'disarmed' },
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    writeRecord(harness, 'recovery.json', {
      version: 1,
      goalId: goal.id,
      revision: goal.revision,
      turn: 1,
      cause: 'agent-error',
      phase: 'claimed',
      at: 'now',
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })

  it('resumes a verified compacted claim after restart without a second charge', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      consumed: { resumes: 19 },
      config: { maxSessionResumes: 20 },
      initialGoal: { roundsStarted: 2, activation: 'disarmed' },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } }, seq: 2 },
      ],
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    writeRecord(harness, 'recovery.json', {
      version: 1,
      goalId: goal.id,
      revision: goal.revision,
      turn: 1,
      cause: 'agent-error',
      phase: 'compacted',
      at: 'now',
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(readRecord(harness, 'consumed.json')).toMatchObject({ resumes: 19 })
  })

  it('recovers one refused resume of a verified compacted claim through the retry ladder', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      consumed: { resumes: 19 },
      config: { maxSessionResumes: 20 },
      initialGoal: { roundsStarted: 2, activation: 'disarmed' },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: COMPLETED }, seq: 2 },
      ],
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    // The one compaction already happened before the crash; its resume is refused once.
    writeRecord(harness, 'recovery.json', {
      version: 1,
      goalId: goal.id,
      revision: goal.revision,
      turn: 1,
      cause: 'agent-error',
      phase: 'compacted',
      at: 'now',
    })
    const resume = vi.spyOn(harness.goals, 'resume')
    resume.mockImplementationOnce(() => {
      throw Object.assign(new Error('refused'), { code: 'GOAL_INVALID_TRANSITION' })
    })
    await settle(harness)
    expect(resume).toHaveBeenCalledTimes(2)
    expect(readRecord(harness, 'consumed.json')).toMatchObject({ resumes: 20 })
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(harness.goals.goal?.activation).toBe('armed')
    let claim = true
    try {
      readRecord(harness, 'recovery.json')
    } catch {
      claim = false
    }
    expect(claim).toBe(false)
  })

  it('keeps a reset owned by the guard follow-up when recovery is disabled', async () => {
    const harness = createHarness({ config: { recovery: { enabled: false } } })
    setGoal(harness, { roundsStarted: 2 })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    turnEnd(harness, {
      kind: 'aborted',
      reason: { kind: 'hook', reason: 'loop-guard:reset: repeated line' },
    })
    await settle(harness)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(countCalls(harness, 'resume')).toBe(0)

    turnStart(harness, 2)
    checkpointCall(
      harness,
      {
        outcome: 'continue',
        lanes: [{ id: 'l', owner: 'lead', scope: ['src'], state: 'running' }],
        bottleneck: {
          id: 'b',
          owner: 'lead',
          action: 'lead_action',
          blockingLanes: [],
          targets: ['src/a.ts'],
        },
        next: 'go',
      },
      { turn: 2 },
    )
    turnEnd(harness, COMPLETED, 2)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('does not let a watchdog tick resume a recovery-stopped goal', async () => {
    vi.useFakeTimers()
    try {
      const harness = createHarness({
        config: { recovery: { enabled: false }, watchdogSeconds: 5, watchdogGraceSeconds: 0 },
      })
      setGoal(harness, { roundsStarted: 2, activation: 'disarmed' })
      const goal = harness.goals.goal
      if (goal === undefined) throw new Error('test goal missing')
      turnStart(harness)
      goalMessage(harness, goal, 1)
      turnEnd(harness, FINAL)
      await harness.flush()
      expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
      await vi.advanceTimersByTimeAsync(5_000)
      await harness.flush()
      expect(countCalls(harness, 'resume')).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a reserved extension charged across a restart and blocks at its cap', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      consumed: { resumes: 0, extensions: { 'goal-fixed': 1 } },
      config: { maxRoundExtensions: 1 },
      initialGoal: {
        id: 'goal-fixed',
        roundsStarted: 256,
        maxGoalRounds: 256,
        activation: 'disarmed',
      },
    })
    await settle(harness)
    expect(countCalls(harness, 'edit')).toBe(0)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })
})

describe('recovery safety vetoes', () => {
  for (const name of ['stop-marker.json', 'consumed.json']) {
    it(`withholds when ${name} is version-1 but malformed`, async () => {
      const harness = createHarness({
        restart: true,
        knownClear: true,
        initialGoal: { roundsStarted: 2, activation: 'disarmed' },
        events: [
          { type: 'turn/start', data: { turn: 1 }, seq: 1 },
          { type: 'turn/end', data: { turn: 1, reason: COMPLETED }, seq: 2 },
        ],
      })
      writeRecord(harness, name, { version: 1 })
      await settle(harness)
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'fault' })
    })
  }

  it('preserves a valid done withholding while a counter is corrupt', async () => {
    const first = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: { roundsStarted: 2, activation: 'disarmed' },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: COMPLETED }, seq: 2 },
      ],
    })
    writeRecord(first, 'withholding.json', {
      version: 1,
      reason: 'done',
      detail: 'the plan declared done',
      at: 'now',
    })
    writeRecord(first, 'consumed.json', { version: 1 })
    await settle(first)
    expect(countCalls(first, 'resume')).toBe(0)
    expect(readRecord(first, 'withholding.json')).toMatchObject({ reason: 'done' })

    writeRecord(first, 'consumed.json', { version: 1, resumes: 0, extensions: {} })
    const second = createHarness({
      sessionId: first.agent.session.id,
      workspace: first.workspace,
      restart: true,
      knownClear: true,
      initialGoal: { roundsStarted: 2, activation: 'disarmed' },
      events: first.agent.session.snapshotEvents(),
    })
    turnStart(second, 2)
    checkpointCall(
      second,
      {
        outcome: 'continue',
        lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
        bottleneck: { id: 'next', owner: 'lead', action: 'lead_action', blockingLanes: [] },
        next: 'continue',
      },
      { turn: 2 },
    )
    turnEnd(second, COMPLETED, 2)
    await settle(second)
    expect(countCalls(second, 'resume')).toBe(0)
    expect(readRecord(second, 'withholding.json')).toMatchObject({ reason: 'done' })
  })

  it('uses the durable done checkpoint when no withholding survived restart', async () => {
    const first = createHarness()
    await first.flush()
    setGoal(first, { activation: 'disarmed' })
    const goal = first.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(first, 1)
    goalMessage(first, goal, 1)
    checkpointCall(first, { outcome: 'done', next: 'finished' }, { turn: 1 })
    turnEnd(first, COMPLETED, 1)
    await first.flush()
    rmSync(join(stateDir(first), 'withholding.json'), { force: true })
    const second = createHarness({
      sessionId: first.agent.session.id,
      workspace: first.workspace,
      restart: true,
      knownClear: true,
      initialGoal: { roundsStarted: 2, activation: 'disarmed' },
      events: first.agent.session.snapshotEvents(),
    })
    await settle(second)
    expect(countCalls(second, 'resume')).toBe(0)
  })

  const ask = {
    questions: [
      {
        id: 'stand-mode-context',
        question: 'Which context?',
        options: [
          { label: 'session', description: 'the session' },
          { label: 'standalone', description: 'standalone' },
        ],
      },
    ],
  }

  it('compacts only after the driver reports the agent idle', async () => {
    const compaction = compactionFake()
    const harness = createHarness({ compaction })
    setGoal(harness, { roundsStarted: 2 })
    harness.emitStatus('running')
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    turnEnd(harness, FINAL)
    await harness.flush()
    expect(compaction.compactNow).not.toHaveBeenCalled()
    harness.emitStatus('idle')
    await settle(harness)
    expect(compaction.compactNow).toHaveBeenCalledTimes(1)
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('preserves the interrupted claim when compaction is cancelled by disposal', async () => {
    const cancelled = Object.assign(new Error('cancelled'), {
      name: 'ManualCompactionError',
      code: 'cancelled',
    })
    const harness = createHarness({
      compaction: { compactNow: vi.fn(async () => Promise.reject(cancelled)) },
    })
    setGoal(harness, { roundsStarted: 2 })
    await terminalAbort(harness, FINAL)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(readRecord(harness, 'recovery.json')).toMatchObject({ phase: 'claimed' })
    let marker = true
    try {
      readRecord(harness, 'stop-marker.json')
    } catch {
      marker = false
    }
    expect(marker).toBe(false)
  })

  it('treats a compaction cancelled by a user Stop as a Stop', async () => {
    const cancelled = Object.assign(new Error('cancelled'), {
      name: 'ManualCompactionError',
      code: 'cancelled',
      cause: { kind: 'user' },
    })
    const harness = createHarness({
      compaction: { compactNow: vi.fn(async () => Promise.reject(cancelled)) },
    })
    setGoal(harness, { roundsStarted: 2 })
    await terminalAbort(harness, FINAL)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readRecord(harness, 'stop-marker.json')).toMatchObject({
      goalId: harness.goals.goal?.id,
    })
    let claim = true
    try {
      readRecord(harness, 'recovery.json')
    } catch {
      claim = false
    }
    expect(claim).toBe(false)
  })

  it('does not recover past a pending decision from an earlier turn', async () => {
    const compaction = compactionFake()
    const harness = createHarness({ compaction })
    setGoal(harness, { roundsStarted: 2 })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    askCall(harness, ask, { pending: true }, { turn: 1 })
    turnEnd(harness, COMPLETED, 1)
    await settle(harness)
    expect(readRecord(harness, 'withholding.json')).toMatchObject({
      reason: 'pending-decision',
    })
    turnStart(harness, 2)
    goalMessage(harness, goal, 3)
    turnEnd(harness, FINAL, 2)
    await settle(harness)
    expect(compaction.compactNow).not.toHaveBeenCalled()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })

  it('refuses the resume when the goal revision changes during compaction', async () => {
    let harness: Harness | undefined
    const compaction = {
      compactNow: vi.fn(async () => {
        const goal = harness?.goals.goal
        if (goal !== undefined) goal.revision += 1
        return { compacted: true }
      }),
    }
    harness = createHarness({ compaction })
    setGoal(harness, { roundsStarted: 2 })
    await terminalAbort(harness, FINAL)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })

  it('does not resume past the configured hard round cap', async () => {
    const compaction = compactionFake()
    const harness = createHarness({ compaction, config: { hardMaxGoalRounds: 10 } })
    setGoal(harness, { roundsStarted: 10, maxGoalRounds: 20 })
    await terminalAbort(harness, FINAL)
    expect(compaction.compactNow).not.toHaveBeenCalled()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })

  it('does not replay a compacted claim when recovery is disabled', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      config: { recovery: { enabled: false } },
      initialGoal: { roundsStarted: 2, activation: 'disarmed' },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: COMPLETED }, seq: 2 },
      ],
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    writeRecord(harness, 'recovery.json', {
      version: 1,
      goalId: goal.id,
      revision: goal.revision,
      turn: 1,
      cause: 'agent-error',
      phase: 'compacted',
      at: 'now',
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })

  it('applies a done withholding before a compacted restart claim', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: { roundsStarted: 2, activation: 'disarmed' },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: COMPLETED }, seq: 2 },
      ],
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    writeRecord(harness, 'recovery.json', {
      version: 1,
      goalId: goal.id,
      revision: goal.revision,
      turn: 1,
      cause: 'agent-error',
      phase: 'compacted',
      at: 'now',
    })
    writeRecord(harness, 'withholding.json', {
      version: 1,
      reason: 'done',
      detail: 'the plan declared done',
      at: 'now',
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'done' })
  })

  it('keeps an unreleased pause in the session log from restarting the goal', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: { roundsStarted: 2, activation: 'disarmed' },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: COMPLETED }, seq: 2 },
        {
          type: 'goal/change',
          data: {
            kind: 'goal/change',
            operation: 'pause',
            goal: { id: 'goal', revision: 1, phase: 'active' },
            roundsStarted: 2,
          },
          seq: 3,
        },
      ],
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.activation).toBe('disarmed')
  })

  it('applies restart vetoes before extending a round-limit block', async () => {
    const harness = createHarness({
      restart: true,
      initialGoal: {
        roundsStarted: 16,
        maxGoalRounds: 16,
        activation: 'disarmed',
        phase: 'blocked',
        blockedReason: {
          code: 'round-limit',
          message: 'round limit reached',
        },
      },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: COMPLETED }, seq: 2 },
      ],
    })
    await settle(harness)
    expect(countCalls(harness, 'edit')).toBe(0)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'fault' })
  })

  it('releases a budget withholding on a raised restart budget while staying blocked', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      consumed: { resumes: 5 },
      config: { maxSessionResumes: 10 },
      initialGoal: {
        roundsStarted: 4,
        activation: 'disarmed',
        phase: 'blocked',
        blockedReason: { code: 'continuity-stopped', message: 'budget exhausted' },
      },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: COMPLETED }, seq: 2 },
      ],
    })
    writeRecord(harness, 'withholding.json', {
      version: 1,
      reason: 'budget',
      detail: 'the automatic resume budget is exhausted',
      at: 'now',
    })
    await settle(harness)
    let present = true
    try {
      readRecord(harness, 'withholding.json')
    } catch {
      present = false
    }
    expect(present).toBe(false)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })

  it('reuses an interrupted resume reservation instead of charging twice', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      consumed: { resumes: 1 },
      config: { maxSessionResumes: 10 },
      initialGoal: { roundsStarted: 2, activation: 'disarmed' },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: COMPLETED }, seq: 2 },
      ],
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    writeRecord(harness, 'operation.json', {
      version: 1,
      kind: 'resume',
      goalId: goal.id,
      revision: goal.revision,
      resumes: 2,
      extensions: {},
      at: 'now',
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(readRecord(harness, 'consumed.json')).toMatchObject({ resumes: 2 })
    let present = true
    try {
      readRecord(harness, 'operation.json')
    } catch {
      present = false
    }
    expect(present).toBe(false)
  })

  it('reuses an interrupted extension reservation instead of charging twice', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      consumed: { resumes: 0, extensions: {} },
      config: { maxRoundExtensions: 2 },
      initialGoal: {
        id: 'goal-fixed',
        roundsStarted: 16,
        maxGoalRounds: 16,
        activation: 'disarmed',
      },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: COMPLETED }, seq: 2 },
      ],
    })
    writeRecord(harness, 'operation.json', {
      version: 1,
      kind: 'extension',
      goalId: 'goal-fixed',
      revision: 1,
      resumes: 0,
      extensions: { 'goal-fixed': 1 },
      at: 'now',
    })
    await settle(harness)
    expect(countCalls(harness, 'edit')).toBe(1)
    expect(readRecord(harness, 'consumed.json')).toMatchObject({
      extensions: { 'goal-fixed': 1 },
    })
    let present = true
    try {
      readRecord(harness, 'operation.json')
    } catch {
      present = false
    }
    expect(present).toBe(false)
  })
})
