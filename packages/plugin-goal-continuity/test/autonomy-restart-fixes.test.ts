import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { goalContinuityStateDirectory } from '../lib/index.js'
import {
  askCall,
  checkpointCall,
  countCalls,
  createHarness,
  directMessageText,
  goalMessage,
  type Harness,
  setGoal,
  turnEnd,
  turnStart,
} from './harness.js'

/**
 * Open add-autonomy-loop review fixes: decision-release identity, committed
 * reservation accounting, the reset follow-up ownership, restart claims, a
 * goal-less done, superseded Stop markers, and stale-plan fault release.
 */

const RESET = {
  kind: 'aborted',
  reason: { kind: 'hook', reason: 'loop-guard:reset: repeated reasoning line' },
}
const FINAL = {
  kind: 'aborted',
  reason: { kind: 'hook', reason: 'loop-guard:final: repeated reasoning line' },
}
const USER_ABORT = { kind: 'aborted', reason: { kind: 'user' } }
const CONTINUE_PLAN = {
  outcome: 'continue',
  verified: [],
  lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
  bottleneck: {
    id: 'main',
    owner: 'lead',
    action: 'lead_action',
    blockingLanes: [],
    targets: ['src'],
  },
  next: 'take the next step',
}

function stateDir(harness: Harness): string {
  return goalContinuityStateDirectory(harness.workspace, harness.session.id)
}

function statePath(harness: Harness, name: string): string {
  return join(stateDir(harness), name)
}

function exists(harness: Harness, name: string): boolean {
  try {
    readFileSync(statePath(harness, name))
    return true
  } catch {
    return false
  }
}

function readState(harness: Harness, name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(statePath(harness, name), 'utf8')) as Record<string, unknown>
}

function writeState(harness: Harness, name: string, value: unknown): void {
  mkdirSync(stateDir(harness), { recursive: true })
  writeFileSync(statePath(harness, name), `${JSON.stringify(value)}\n`, 'utf8')
}

async function settle(harness: Harness): Promise<void> {
  await harness.flush()
  await new Promise((resolve) => setTimeout(resolve, 5))
  await harness.flush()
}

/** A blocking user-decision plan on a goal round, so the supervisor writes a user_decision hold. */
function withDecisionHold(bottleneckId: string): Harness {
  const harness = createHarness({ initialGoal: {} })
  const goal = harness.goals.goal
  if (goal === undefined) throw new Error('test goal missing')
  turnStart(harness, 1)
  goalMessage(harness, goal, 1)
  checkpointCall(
    harness,
    {
      ...CONTINUE_PLAN,
      bottleneck: {
        id: bottleneckId,
        owner: 'lead',
        action: 'user_decision',
        blockingLanes: [],
      },
    },
    { turn: 1 },
  )
  turnEnd(harness, { kind: 'completed' }, 1)
  return harness
}

/** A restored disarmed goal with one journaled resume and the given durable count. */
function restoredHarness(options: {
  goalId: string
  revision: number
  operation: Record<string, unknown>
  consumed?: { resumes: number; extensions?: Record<string, number> }
  events?: readonly unknown[]
  maxSessionResumes?: number
}): Harness {
  const harness = createHarness({
    restart: true,
    knownClear: true,
    ...(options.consumed === undefined ? {} : { consumed: options.consumed }),
    ...(options.events === undefined ? {} : { events: options.events }),
    config: {
      maxSessionResumes: options.maxSessionResumes ?? 20,
      resumeAfterRestart: 'unattended',
    },
    initialGoal: {
      id: options.goalId,
      revision: options.revision,
      activation: 'disarmed',
      roundsStarted: 2,
    },
  })
  // Seed the interrupted journal before the deferred restart reconciliation runs.
  writeState(harness, 'operation.json', { version: 1, at: 'seeded', ...options.operation })
  return harness
}

function committedResumeEvent(goalId: string, revision: number): unknown {
  return {
    type: 'goal/change',
    seq: 99,
    time: Date.now(),
    data: {
      operation: 'resume',
      ref: { id: goalId, revision },
      goal: { id: goalId, revision },
    },
  }
}

describe('decision release identity', () => {
  it('keeps a user-decision hold for a refusal and an unrelated word', async () => {
    const refused = withDecisionHold('pick-colour')
    directMessageText(refused, 'I cannot choose pick-colour yet.')
    expect(readState(refused, 'withholding.json').reason).toBe('user_decision')
    directMessageText(refused, 'Use the pick-colour decision.')
    expect(exists(refused, 'withholding.json')).toBe(false)

    const unrelated = withDecisionHold('region')
    directMessageText(unrelated, 'Use two spaces in the regional settings example.')
    expect(readState(unrelated, 'withholding.json').reason).toBe('user_decision')
    directMessageText(unrelated, 'Use the region decision.')
    expect(exists(unrelated, 'withholding.json')).toBe(false)
  })

  it('does not release a hold from a decision that only shares its clipped prefix', () => {
    const prefix = 'decision-'.padEnd(90, 'a')
    const named = `${prefix}-named`
    const other = `${prefix}-other`
    const harness = withDecisionHold(named)
    // The second identity exists in the session; its display prefix is identical.
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    askCall(
      harness,
      {
        questions: [
          {
            id: other,
            question: 'Which decision?',
            options: [{ label: 'Use the other decision (Recommended)' }],
          },
        ],
      },
      { pending: true },
      { turn: 1 },
    )
    directMessageText(harness, `Use ${other}.`)
    expect(readState(harness, 'withholding.json').reason).toBe('user_decision')
  })

  it('settles a long decision through the actual checkpoint writer', async () => {
    const harness = createHarness()
    setGoal(harness, { activation: 'disarmed' })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    const longId = 'q'.repeat(200)
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const callId = askCall(
      harness,
      {
        questions: [
          {
            id: longId,
            question: 'Which option?',
            options: [{ label: 'Option A' }, { label: 'Option B' }],
          },
        ],
      },
      { answers: [{ id: longId, selected: ['Option B'] }] },
      { turn: 1 },
    )
    await harness.executeCheckpoint(
      {
        ...CONTINUE_PLAN,
        decisions: [{ id: longId, askCallId: callId, kind: 'answered', option: 'Option B' }],
      },
      { turn: 1 },
    )
    turnEnd(harness, { kind: 'completed' }, 1)
    await settle(harness)
    expect(exists(harness, 'withholding.json')).toBe(false)
    expect(countCalls(harness, 'resume')).toBe(1)
  })
})

describe('reservation accounting', () => {
  it('charges a new resume instead of replaying a committed reservation', async () => {
    const goalId = 'goal-committed'
    const harness = restoredHarness({
      goalId,
      revision: 2,
      consumed: { resumes: 1 },
      events: [committedResumeEvent(goalId, 2)],
      operation: { kind: 'resume', goalId, revision: 1, resumes: 1, extensions: {} },
      maxSessionResumes: 2,
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(harness.goals.goal?.revision).toBe(3)
    expect(readState(harness, 'consumed.json').resumes).toBe(2)
  })

  it('settles a committed reservation before the budget check', async () => {
    const goalId = 'goal-spent'
    const harness = restoredHarness({
      goalId,
      revision: 2,
      consumed: { resumes: 1 },
      events: [committedResumeEvent(goalId, 2)],
      operation: { kind: 'resume', goalId, revision: 1, resumes: 1, extensions: {} },
      maxSessionResumes: 1,
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(readState(harness, 'withholding.json').reason).toBe('budget')
  })

  it('does not treat an uncharged legacy journal as paid', async () => {
    const goalId = 'goal-legacy'
    const harness = restoredHarness({
      goalId,
      revision: 1,
      operation: { kind: 'resume', goalId, revision: 1 },
      maxSessionResumes: 0,
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })

  it('issues no resume from a zero-charge current-format journal', async () => {
    const goalId = 'goal-zero-charge'
    const harness = restoredHarness({
      goalId,
      revision: 1,
      operation: { kind: 'resume', goalId, revision: 1, resumes: 0, extensions: {} },
      maxSessionResumes: 0,
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(exists(harness, 'operation.json')).toBe(true)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(readState(harness, 'withholding.json').reason).toBe('budget')
  })

  it('consumes a genuinely paid final slot exactly once', async () => {
    const goalId = 'goal-paid-final'
    // The journal's charge is the last slot (1 of 1): only paid reuse may resume.
    const harness = restoredHarness({
      goalId,
      revision: 1,
      consumed: { resumes: 1 },
      operation: { kind: 'resume', goalId, revision: 1, resumes: 1, extensions: {} },
      maxSessionResumes: 1,
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(readState(harness, 'consumed.json').resumes).toBe(1)
    expect(exists(harness, 'operation.json')).toBe(false)
  })

  it('keeps a zero-charge extension journal from opening an extension', async () => {
    const goalId = 'goal-extension-zero-charge'
    // Seed before mount: restoreConsumed runs synchronously on the restart.
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-continuity-'))
    const sessionId = 'session-extension-zero-charge'
    const directory = goalContinuityStateDirectory(workspace, sessionId)
    mkdirSync(directory, { recursive: true })
    const write = (name: string, value: unknown): void => {
      writeFileSync(join(directory, name), `${JSON.stringify(value)}\n`, 'utf8')
    }
    write('consumed.json', { version: 1, resumes: 0, extensions: { [goalId]: 1 } })
    write('operation.json', {
      version: 1,
      kind: 'extension',
      goalId,
      revision: 1,
      resumes: 1,
      extensions: { [goalId]: 0 },
      at: 'seeded',
    })
    const harness = createHarness({
      restart: true,
      knownClear: true,
      workspace,
      sessionId,
      config: { maxRoundExtensions: 1 },
      initialGoal: {
        id: goalId,
        revision: 1,
        activation: 'disarmed',
        roundsStarted: 5,
        maxGoalRounds: 5,
      },
    })
    await settle(harness)
    expect(countCalls(harness, 'edit')).toBe(0)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(exists(harness, 'operation.json')).toBe(true)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(exists(harness, 'withholding.json')).toBe(false)
    // The journal's own goal carries no extension charge, so its resume counter
    // is not settled either.
    expect(readState(harness, 'consumed.json').resumes).toBe(0)
  })

  it('stops visibly on an ambiguous legacy extension journal', async () => {
    const goalId = 'goal-legacy-extension'
    const harness = createHarness({
      restart: true,
      knownClear: true,
      consumed: { resumes: 0, extensions: { [goalId]: 1 } },
      config: { maxRoundExtensions: 2 },
      initialGoal: {
        id: goalId,
        revision: 1,
        activation: 'disarmed',
        roundsStarted: 16,
        maxGoalRounds: 16,
      },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } }, seq: 2 },
      ],
    })
    // The identity-only journal an older release leaves behind: its borrowed
    // counters cannot prove whether the round-cap charge landed.
    writeState(harness, 'operation.json', {
      version: 1,
      kind: 'extension',
      goalId,
      revision: 1,
      at: 'seeded',
    })
    await settle(harness)
    // Neither a reuse (a limit bypass when uncharged) nor a new reservation (a
    // double charge when charged): both records stay and the goal stops visibly.
    expect(countCalls(harness, 'edit')).toBe(0)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.maxGoalRounds).toBe(16)
    expect(readState(harness, 'consumed.json')).toMatchObject({ extensions: { [goalId]: 1 } })
    expect(readState(harness, 'operation.json')).toMatchObject({
      kind: 'extension',
      goalId,
      revision: 1,
    })
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(harness.goals.goal?.blockedReason?.message).toContain(
      'cannot prove whether its charge landed',
    )
  })

  it('rejects a partially written journal instead of substituting its counters', async () => {
    const goalId = 'goal-partial'
    const harness = restoredHarness({
      goalId,
      revision: 1,
      operation: { kind: 'resume', goalId, revision: 1, resumes: 1 },
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readState(harness, 'withholding.json').reason).toBe('fault')
  })

  it('rejects every malformed consumed-counter shape on restart', async () => {
    for (const malformed of [
      { version: 1, resumes: -1, extensions: {} },
      { version: 1, resumes: 1 },
      { version: 1, resumes: 1, extensions: { 'goal-1': 'many' } },
    ]) {
      const harness = createHarness({
        restart: true,
        knownClear: true,
        initialGoal: { activation: 'disarmed' },
      })
      writeState(harness, 'consumed.json', malformed)
      await settle(harness)
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(readState(harness, 'withholding.json').reason).toBe('fault')
    }
  })
})

describe('recovery claim retirement', () => {
  it('refuses a round-cap extension while a claimed recovery cannot be verified', async () => {
    const goalId = 'goal-round-limit'
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: {
        id: goalId,
        revision: 3,
        phase: 'blocked',
        blockedReason: { code: 'round-limit', message: 'round cap' },
        roundsStarted: 5,
        maxGoalRounds: 5,
        activation: 'disarmed',
      },
    })
    writeState(harness, 'recovery.json', {
      version: 1,
      goalId,
      revision: 2,
      turn: 1,
      cause: 'final-hook',
      phase: 'claimed',
      at: 'seeded',
    })
    await settle(harness)
    expect(countCalls(harness, 'edit')).toBe(0)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(exists(harness, 'recovery.json')).toBe(false)
    expect(readState(harness, 'withholding.json').reason).toBe('fault')
  })

  it('blocks an armed restart that still has an open recovery claim', async () => {
    const goalId = 'goal-armed-claim'
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: { id: goalId, revision: 2, activation: 'armed', roundsStarted: 2 },
    })
    writeState(harness, 'recovery.json', {
      version: 1,
      goalId,
      revision: 1,
      turn: 1,
      cause: 'final-hook',
      phase: 'claimed',
      at: 'seeded',
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(exists(harness, 'recovery.json')).toBe(false)
  })

  it('keeps the claim when the block is rejected, so the next restart cannot re-arm', async () => {
    const goalId = 'goal-block-failure'
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: { id: goalId, revision: 2, roundsStarted: 2, activation: 'armed' },
    })
    writeState(harness, 'recovery.json', {
      version: 1,
      goalId,
      revision: 1,
      turn: 1,
      cause: 'final-hook',
      phase: 'claimed',
      at: 'seeded',
    })
    // A non-stale block failure is swallowed by terminate; the claim must
    // survive as the only durable evidence that the recovery is unverified.
    vi.spyOn(harness.goals, 'block').mockImplementationOnce(() => {
      throw Object.assign(new Error('injected'), { code: 'GOAL_INVALID_TRANSITION' })
    })
    await settle(harness)
    expect(harness.goals.goal?.phase).toBe('active')
    expect(exists(harness, 'recovery.json')).toBe(true)
    expect(readState(harness, 'withholding.json').reason).toBe('fault')

    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    const restarted = createHarness({
      restart: true,
      knownClear: true,
      workspace: harness.workspace,
      sessionId: harness.session.id,
      events: [...harness.session.snapshotEvents()],
      initialGoal: { ...goal, phase: 'active', activation: 'armed' },
    })
    await settle(restarted)
    // The surviving claim still gates the restart: the retried block succeeds
    // and only then is the claim released.
    expect(countCalls(restarted, 'block')).toBe(1)
    expect(restarted.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(countCalls(restarted, 'resume')).toBe(0)
    expect(exists(restarted, 'recovery.json')).toBe(false)
  })

  it('keeps a disarmed restart claim when the block is rejected, so the next restart does not resume', async () => {
    const goalId = 'goal-restart-block-failure'
    const harness = createHarness({
      restart: true,
      knownClear: true,
      // A settled turn makes the seeded claim match the restored goal, so the
      // unverified branch (not the mismatch branch) owns the block.
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } }, seq: 2 },
      ],
      initialGoal: { id: goalId, revision: 2, roundsStarted: 1, activation: 'disarmed' },
    })
    writeState(harness, 'recovery.json', {
      version: 1,
      goalId,
      revision: 2,
      turn: 1,
      cause: 'final-hook',
      phase: 'claimed',
      at: 'seeded',
    })
    vi.spyOn(harness.goals, 'block').mockImplementationOnce(() => {
      throw Object.assign(new Error('injected'), { code: 'GOAL_INVALID_TRANSITION' })
    })
    await settle(harness)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(exists(harness, 'recovery.json')).toBe(true)

    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    const restarted = createHarness({
      restart: true,
      knownClear: true,
      workspace: harness.workspace,
      sessionId: harness.session.id,
      events: [...harness.session.snapshotEvents()],
      initialGoal: { ...goal, phase: 'active', activation: 'disarmed' },
    })
    await settle(restarted)
    expect(countCalls(restarted, 'block')).toBe(1)
    expect(countCalls(restarted, 'resume')).toBe(0)
    expect(restarted.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(exists(restarted, 'recovery.json')).toBe(false)
  })

  it('retires a cleared subject claim without blocking its armed replacement', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      consumed: { resumes: 2 },
      initialGoal: {
        id: 'goal-replacement',
        revision: 3,
        roundsStarted: 1,
        activation: 'armed',
      },
    })
    // The durable clear of the claim's subject, as the clear event left it.
    writeState(harness, 'stop-marker.json', {
      version: 1,
      goalId: 'goal-cleared',
      revision: 4,
      seq: 10,
      at: 'seeded',
    })
    writeState(harness, 'recovery.json', {
      version: 1,
      goalId: 'goal-cleared',
      revision: 4,
      turn: 1,
      cause: 'final-hook',
      phase: 'claimed',
      at: 'seeded',
    })
    writeState(harness, 'withholding.json', {
      version: 1,
      reason: 'fault',
      detail: 'a stale recovery fault names the cleared goal',
      goalId: 'goal-cleared',
      revision: 4,
      at: 'seeded',
    })
    await settle(harness)
    expect(exists(harness, 'recovery.json')).toBe(false)
    expect(exists(harness, 'withholding.json')).toBe(false)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(harness.goals.goal?.activation).toBe('armed')
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readState(harness, 'consumed.json')).toMatchObject({ resumes: 2 })
  })

  it('resumes a disarmed replacement after retiring a cleared subject claim', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: {
        id: 'goal-replacement',
        revision: 3,
        roundsStarted: 1,
        activation: 'disarmed',
      },
    })
    writeState(harness, 'recovery.json', {
      version: 1,
      goalId: 'goal-cleared',
      revision: 4,
      turn: 1,
      cause: 'final-hook',
      phase: 'claimed',
      at: 'seeded',
    })
    await settle(harness)
    expect(exists(harness, 'recovery.json')).toBe(false)
    expect(exists(harness, 'withholding.json')).toBe(false)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('still delivers the recovery failure when the claim names the current goal', async () => {
    const goalId = 'goal-current-claim'
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: { id: goalId, revision: 2, roundsStarted: 1, activation: 'armed' },
    })
    writeState(harness, 'recovery.json', {
      version: 1,
      goalId,
      revision: 2,
      turn: 1,
      cause: 'final-hook',
      phase: 'claimed',
      at: 'seeded',
    })
    await settle(harness)
    expect(exists(harness, 'recovery.json')).toBe(false)
    expect(readState(harness, 'withholding.json').reason).toBe('fault')
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })

  it('retires a claim from another goal when a new goal is created', async () => {
    const harness = createHarness()
    await settle(harness)
    writeState(harness, 'recovery.json', {
      version: 1,
      goalId: 'goal-cleared',
      revision: 4,
      turn: 1,
      cause: 'final-hook',
      phase: 'claimed',
      at: 'seeded',
    })
    harness.goals.create(harness.agent, { objective: 'a fresh goal' })
    await settle(harness)
    expect(exists(harness, 'recovery.json')).toBe(false)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(harness.followups).toHaveLength(0)
  })

  it('retires an open claim when its goal is cleared in process', async () => {
    const harness = createHarness({ initialGoal: { id: 'goal-old', revision: 1 } })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    writeState(harness, 'recovery.json', {
      version: 1,
      goalId: goal.id,
      revision: goal.revision,
      turn: 1,
      cause: 'final-hook',
      phase: 'claimed',
      at: 'seeded',
    })
    harness.goals.clear(harness.agent, {
      id: goal.id as never,
      revision: goal.revision,
    })
    await settle(harness)
    expect(exists(harness, 'recovery.json')).toBe(false)
    harness.goals.create(harness.agent, { objective: 'a fresh goal' })
    await settle(harness)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(exists(harness, 'withholding.json')).toBe(false)
    expect(harness.followups).toHaveLength(0)
  })

  it('releases the recovery claim when a pause wins before idle', async () => {
    const harness = createHarness()
    setGoal(harness, { roundsStarted: 2 })
    // The driver still owns a running agent, so the recovery waits for idle.
    ;(harness.agent as { status: string }).status = 'running'
    turnStart(harness, 1)
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    goalMessage(harness, goal, 1)
    turnEnd(harness, FINAL, 1)
    expect(exists(harness, 'recovery.json')).toBe(true)
    harness.goals.pause(harness.agent, {
      id: goal.id as never,
      revision: goal.revision,
    })
    expect(exists(harness, 'recovery.json')).toBe(false)
    harness.emitStatus('idle')
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
  })

  it('keeps an open claim and withholds when the goal lookup fails', async () => {
    const goalId = 'goal-lookup-failure'
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: { id: goalId, revision: 2, activation: 'disarmed', roundsStarted: 2 },
    })
    writeState(harness, 'recovery.json', {
      version: 1,
      goalId,
      revision: 2,
      turn: 1,
      cause: 'final-hook',
      phase: 'claimed',
      at: 'seeded',
    })
    // One transient goal-service failure must not read as a cleared goal.
    vi.spyOn(harness.goals, 'get').mockImplementationOnce(() => {
      throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(exists(harness, 'recovery.json')).toBe(true)
    expect(exists(harness, 'withholding.json')).toBe(true)
    expect(readState(harness, 'withholding.json')).toMatchObject({ reason: 'fault', goalId })
  })

  it('does not re-read the goal to retire a claim during the restart', async () => {
    const goalId = 'goal-no-reread'
    const harness = createHarness({
      restart: true,
      knownClear: true,
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } }, seq: 2 },
      ],
      initialGoal: { id: goalId, revision: 2, activation: 'disarmed', roundsStarted: 2 },
    })
    writeState(harness, 'recovery.json', {
      version: 1,
      goalId,
      revision: 2,
      turn: 1,
      cause: 'final-hook',
      phase: 'claimed',
      at: 'seeded',
    })
    // A later goal read that fails must not be taken as proof that the claim's
    // subject was cleared; with one reconcile read it never happens at all.
    const original = harness.goals.get.bind(harness.goals)
    let reads = 0
    vi.spyOn(harness.goals, 'get').mockImplementation((agent) => {
      reads += 1
      if (reads > 1) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
      return original(agent)
    })
    await settle(harness)
    expect(reads).toBe(1)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })
})

describe('loop-guard follow-up ownership', () => {
  it('requires a checkpoint from the follow-up turn before releasing the reset', async () => {
    const harness = createHarness({ initialGoal: {} })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    checkpointCall(harness, CONTINUE_PLAN, { turn: 1 })
    turnEnd(harness, RESET, 1)
    await settle(harness)
    turnStart(harness, 2)
    turnEnd(harness, { kind: 'completed' }, 2)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readState(harness, 'withholding.json').reason).toBe('fault')
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
  })

  it('persists a user Stop of the follow-up under the non-goal opt-in', async () => {
    const harness = createHarness({
      initialGoal: {},
      config: { resumeAfterUserStop: 'non-goal' },
    })
    turnStart(harness, 1)
    turnEnd(harness, RESET, 1)
    await settle(harness)
    turnStart(harness, 2)
    turnEnd(harness, { kind: 'aborted', reason: { kind: 'user' } }, 2)
    await settle(harness)
    expect(exists(harness, 'stop-marker.json')).toBe(true)

    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    const restarted = createHarness({
      restart: true,
      knownClear: true,
      workspace: harness.workspace,
      sessionId: harness.session.id,
      events: [...harness.session.snapshotEvents()],
      config: { resumeAfterUserStop: 'non-goal', resumeAfterRestart: 'unattended' },
      initialGoal: { ...goal, phase: 'active', activation: 'disarmed' },
    })
    await settle(restarted)
    expect(countCalls(restarted, 'resume')).toBe(0)
  })

  it('lets a loop-guard reset win over a missing wall question', async () => {
    const harness = createHarness()
    setGoal(harness, { roundsStarted: 2 })
    for (const turn of [1, 2, 3, 4]) {
      turnStart(harness, turn)
      const goal = harness.goals.goal
      if (goal === undefined) throw new Error('test goal missing')
      goalMessage(harness, goal, turn)
      turnEnd(harness, FINAL, turn)
      await settle(harness)
    }
    expect(harness.followups).toHaveLength(1)
    turnStart(harness, 5)
    turnEnd(harness, RESET, 5)
    await settle(harness)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
  })
})

describe('shipped recovery block', () => {
  it('blocks instead of resuming when compaction is unavailable under the shipped bound', async () => {
    vi.useFakeTimers()
    try {
      const harness = createHarness({
        config: {
          recovery: { enabled: true, maxContinuityStops: 0 },
          watchdogSeconds: 5,
          watchdogGraceSeconds: 0,
        },
      })
      setGoal(harness, { roundsStarted: 2 })
      turnStart(harness, 1)
      const goal = harness.goals.goal
      if (goal === undefined) throw new Error('test goal missing')
      goalMessage(harness, goal, 1)
      turnEnd(harness, FINAL, 1)
      await vi.advanceTimersByTimeAsync(10)
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(countCalls(harness, 'resume')).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('blocks when the post-compaction resume fails under the shipped bound', async () => {
    const harness = createHarness({
      compaction: { compactNow: async () => ({ compacted: true }) },
      config: { recovery: { enabled: true, maxContinuityStops: 0 } },
    })
    setGoal(harness, { roundsStarted: 2 })
    harness.goals.failResumeAttempts = 100
    turnStart(harness, 1)
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    goalMessage(harness, goal, 1)
    turnEnd(harness, FINAL, 1)
    await settle(harness)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(readState(harness, 'withholding.json').reason).toBe('fault')
  })
})

describe('armed restart durable gates', () => {
  it('blocks a claim-less armed restart while a fault withholding names the goal', async () => {
    const goalId = 'goal-armed-fault'
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: { id: goalId, revision: 2, activation: 'armed', roundsStarted: 2 },
    })
    writeState(harness, 'withholding.json', {
      version: 1,
      reason: 'fault',
      detail: 'the idle watchdog could not resume the goal',
      goalId,
      revision: 2,
      at: 'seeded',
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(harness.goals.goal?.activation).toBe('disarmed')
    // The durable reason stays visible instead of being replaced by the stop.
    expect(readState(harness, 'withholding.json')).toMatchObject({
      reason: 'fault',
      detail: 'the idle watchdog could not resume the goal',
    })
  })

  it('blocks a claim-less armed restart on a done or decision hold naming the goal', async () => {
    for (const reason of ['done', 'user_decision', 'pending-decision'] as const) {
      const goalId = `goal-armed-${reason}`
      const detail = `the ${reason} hold names this goal`
      const harness = createHarness({
        restart: true,
        knownClear: true,
        initialGoal: { id: goalId, revision: 2, activation: 'armed', roundsStarted: 2 },
      })
      writeState(harness, 'withholding.json', {
        version: 1,
        reason,
        detail,
        goalId,
        revision: 2,
        at: 'seeded',
      })
      await settle(harness)
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
      expect(harness.goals.goal?.blockedReason?.message).toContain(detail)
      expect(harness.goals.goal?.activation).toBe('disarmed')
      // The hold survives as the visible reason; the stop does not overwrite it.
      expect(readState(harness, 'withholding.json')).toMatchObject({ reason, detail })
    }
  })

  it('blocks a claim-less armed restart when withholding.json is unreadable', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: {
        id: 'goal-armed-unreadable-hold',
        revision: 2,
        activation: 'armed',
        roundsStarted: 2,
      },
    })
    // A directory at the record path stands in for a locked or corrupt record.
    rmSync(statePath(harness, 'withholding.json'), { force: true })
    mkdirSync(statePath(harness, 'withholding.json'), { recursive: true })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(harness.goals.goal?.blockedReason?.message).toContain(
      'the withholding record is unreadable',
    )
    // The unreadable record is not treated as absent: known-clear is dropped.
    expect(exists(harness, 'known-clear.json')).toBe(false)
  })

  it('blocks an armed restart left armed by a failed Stop-marker write', async () => {
    const goalId = 'goal-armed-stop-fault'
    const first = createHarness({
      knownClear: true,
      initialGoal: { id: goalId, revision: 2, activation: 'armed', roundsStarted: 1 },
    })
    // A directory where the marker file belongs makes the atomic write fail.
    mkdirSync(statePath(first, 'stop-marker.json'), { recursive: true })
    const goal = first.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(first, 1)
    goalMessage(first, goal, 1)
    turnEnd(first, USER_ABORT, 1)
    await settle(first)
    expect(readState(first, 'withholding.json')).toMatchObject({
      reason: 'fault',
      goalId,
      revision: 2,
    })
    expect(exists(first, 'known-clear.json')).toBe(false)
    expect(first.goals.goal?.activation).toBe('armed')
    // The failed write left no marker behind; the fault is the durable evidence.
    rmSync(statePath(first, 'stop-marker.json'), { recursive: true, force: true })

    const restarted = createHarness({
      restart: true,
      workspace: first.workspace,
      sessionId: first.session.id,
      events: [...first.session.snapshotEvents()],
      initialGoal: { ...first.goals.goal, activation: 'armed' },
    })
    await settle(restarted)
    expect(countCalls(restarted, 'resume')).toBe(0)
    expect(restarted.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(restarted.goals.goal?.activation).toBe('disarmed')
    expect(readState(restarted, 'withholding.json')).toMatchObject({
      reason: 'fault',
      detail: 'the Stop marker could not be written',
    })
  })

  it('blocks a claim-less armed restart when the known-clear record is missing', async () => {
    const goalId = 'goal-armed-missing-clear'
    const harness = createHarness({
      restart: true,
      initialGoal: { id: goalId, revision: 2, activation: 'armed', roundsStarted: 2 },
    })
    // The first observation writes its own fault for the missing state; remove it
    // before the deferred restart so the known-clear gate itself must withhold.
    rmSync(statePath(harness, 'withholding.json'), { force: true })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(harness.goals.goal?.activation).toBe('disarmed')
    expect(readState(harness, 'withholding.json')).toMatchObject({
      reason: 'fault',
      detail: 'a restored session had no known-clear state',
    })
  })

  it('does not let a replaced goal hold block the armed replacement', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: { id: 'goal-replacement', revision: 3, activation: 'armed', roundsStarted: 2 },
    })
    writeState(harness, 'withholding.json', {
      version: 1,
      reason: 'fault',
      detail: 'a stale fault names the cleared goal',
      goalId: 'goal-cleared',
      revision: 4,
      at: 'seeded',
    })
    writeState(harness, 'stop-marker.json', {
      version: 1,
      goalId: 'goal-cleared',
      revision: 4,
      seq: 10,
      at: 'seeded',
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(harness.goals.goal?.activation).toBe('armed')
  })

  it('does not let a replaced goal done hold block the armed replacement', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: { id: 'goal-replacement', revision: 3, activation: 'armed', roundsStarted: 2 },
    })
    writeState(harness, 'withholding.json', {
      version: 1,
      reason: 'done',
      detail: 'the cleared goal was finished',
      goalId: 'goal-cleared',
      revision: 4,
      at: 'seeded',
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(harness.goals.goal?.activation).toBe('armed')
  })

  it('continues a claim-less armed restart with clean records', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: {
        id: 'goal-armed-clean',
        revision: 2,
        activation: 'armed',
        roundsStarted: 2,
      },
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(harness.goals.goal?.activation).toBe('armed')
    expect(exists(harness, 'withholding.json')).toBe(false)
  })

  it('continues an armed restart whose compaction resume already committed', async () => {
    const goalId = 'goal-armed-committed'
    // The committed resume advanced the goal to revision 3 after the claim (revision 2).
    const harness = createHarness({
      restart: true,
      knownClear: true,
      consumed: { resumes: 1 },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } }, seq: 2 },
        committedResumeEvent(goalId, 3),
      ],
      initialGoal: { id: goalId, revision: 3, activation: 'armed', roundsStarted: 2 },
    })
    writeState(harness, 'recovery.json', {
      version: 1,
      goalId,
      revision: 2,
      turn: 1,
      cause: 'final-hook',
      phase: 'compacted',
      at: 'seeded',
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readState(harness, 'consumed.json')).toMatchObject({ resumes: 1 })
    expect(harness.goals.goal?.blockedReason).toBeUndefined()
    expect(harness.goals.goal?.activation).toBe('armed')
    expect(exists(harness, 'recovery.json')).toBe(false)
    expect(exists(harness, 'withholding.json')).toBe(false)
  })
})

describe('durable restart holds', () => {
  it('keeps a goal-less done withholding until a new goal', async () => {
    const harness = createHarness()
    turnStart(harness, 1)
    directMessageText(harness, 'Fix the login bug.')
    checkpointCall(
      harness,
      { outcome: 'done', verified: ['fixed'], next: 'report the fix' },
      { turn: 1 },
    )
    turnEnd(harness, { kind: 'completed' }, 1)
    await settle(harness)
    expect(readState(harness, 'withholding.json').reason).toBe('done')
    expect(countCalls(harness, 'create')).toBe(0)

    turnStart(harness, 2)
    checkpointCall(harness, CONTINUE_PLAN, { turn: 2 })
    turnEnd(harness, { kind: 'completed' }, 2)
    await settle(harness)
    expect(countCalls(harness, 'create')).toBe(0)
    expect(readState(harness, 'withholding.json').reason).toBe('done')
  })

  it('releases a Stop marker superseded by a later direct message on restart', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-continuity-'))
    const sessionId = 'session-superseded-marker'
    const directory = goalContinuityStateDirectory(workspace, sessionId)
    mkdirSync(directory, { recursive: true })
    writeFileSync(
      join(directory, 'stop-marker.json'),
      `${JSON.stringify({ version: 1, goalId: 'goal-1', revision: 1, seq: 2, at: 'seeded' })}\n`,
      'utf8',
    )
    const harness = createHarness({
      restart: true,
      knownClear: true,
      workspace,
      sessionId,
      events: [
        {
          type: 'user/message',
          seq: 3,
          time: Date.now(),
          data: {
            id: 'direct-1',
            role: 'user',
            content: [{ type: 'text', text: 'keep going' }],
            source: { kind: 'user' },
          },
        },
      ],
      initialGoal: { id: 'goal-1', revision: 1, activation: 'disarmed' },
    })
    await settle(harness)
    expect(exists(harness, 'stop-marker.json')).toBe(false)
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('does not release a fault from a checkpoint older than the fault', async () => {
    const harness = createHarness({ initialGoal: { activation: 'disarmed' } })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    checkpointCall(harness, CONTINUE_PLAN, { turn: 1 })
    turnEnd(harness, { kind: 'completed' }, 1)
    writeState(harness, 'withholding.json', {
      version: 1,
      reason: 'fault',
      detail: 'the idle watchdog could not resume the goal',
      at: new Date(Date.now() + 5000).toISOString(),
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readState(harness, 'withholding.json').reason).toBe('fault')
  })

  it('bounds the retained status entries and drops extra fields', () => {
    const harness = createHarness({ initialGoal: {} })
    writeState(harness, 'status.json', {
      version: 1,
      entries: [{ at: 'seeded', text: 'x'.repeat(1000), extra: 'kept?' }],
    })
    harness.ctx.emit('goal/changed', {
      agent: harness.agent,
      change: { operation: 'create', goal: harness.goals.goal, ref: { id: 'goal-1', revision: 1 } },
    } as never)
    const entries = readState(harness, 'status.json').entries as Array<Record<string, unknown>>
    for (const entry of entries) {
      expect(Object.keys(entry).sort()).toEqual(['at', 'text'])
      expect(String(entry.text).length).toBeLessThanOrEqual(300)
    }
  })
})
