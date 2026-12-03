import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { goalContinuityStateDirectory } from '../lib/index.js'
import { CheckpointHarness } from './checkpoint-harness.js'
import {
  askCall,
  checkpointCall,
  countCalls,
  createHarness,
  type FakeGoal,
  goalMessage,
  type Harness,
  lateAnswer,
  noticeText,
  setGoal,
  turnEnd,
  turnStart,
} from './harness.js'

const COMPLETED = { kind: 'completed' }
const ASK = {
  questions: [
    {
      id: 'mode',
      question: 'which mode?',
      options: [{ label: 'a' }, { label: 'b' }],
    },
  ],
}
const ANSWER = { answers: [{ id: 'mode', selected: ['a'] }] }

let cleanupHarness: (() => Promise<void>) | undefined
afterEach(async () => {
  await cleanupHarness?.()
  cleanupHarness = undefined
})

function stateDirectory(harness: Harness): string {
  return goalContinuityStateDirectory(harness.workspace, harness.session.id)
}

function statePath(harness: Harness, name: string): string {
  return join(stateDirectory(harness), name)
}

function readState(harness: Harness, name: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(statePath(harness, name), 'utf8')) as Record<string, unknown>
  } catch {
    return undefined
  }
}

function writeState(harness: Harness, name: string, value: unknown): void {
  mkdirSync(stateDirectory(harness), { recursive: true })
  writeFileSync(statePath(harness, name), `${JSON.stringify(value)}\n`, 'utf8')
}

function stateExists(harness: Harness, name: string): boolean {
  try {
    readFileSync(statePath(harness, name))
    return true
  } catch {
    return false
  }
}

/** State subject keys and decision identity keys are sha256(value) truncated to 32 hex. */
function subjectKey(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32)
}

/** The same canonical digest the host pins an acknowledged answer to. */
function answerDigest(
  answers: readonly { id: string; selected: readonly string[]; custom?: string }[],
): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        [...answers]
          .map((answer) => ({
            id: answer.id,
            selected: [...answer.selected],
            custom: answer.custom ?? '',
          }))
          .sort((left, right) => left.id.localeCompare(right.id)),
      ),
    )
    .digest('hex')
    .slice(0, 32)
}

function acks(harness: Harness): Array<Record<string, unknown>> {
  const record = readState(harness, 'resume-acks.json')
  const value = record?.acks
  return Array.isArray(value) ? (value as Array<Record<string, unknown>>) : []
}

/** One `/goal resume` command run, the goal transition it caused, and its settlement. */
function commandRun(harness: Harness, args = ' resume', commandId = 'cmd-resume'): string {
  harness.emitSession({
    type: 'command/run',
    time: Date.now(),
    data: { commandId, name: 'goal', args, source: { kind: 'user' } },
  })
  return commandId
}

function commandDone(harness: Harness, commandId: string, kind: 'success' | 'error'): void {
  harness.emitSession({
    type: 'command/done',
    time: Date.now(),
    data: { commandId, kind, ...(kind === 'success' ? {} : { text: 'rejected' }) },
  })
}

function goalSnapshot(goal: {
  id: string
  revision: number
  objective: string
  maxGoalRounds: number
  roundsStarted: number
  createdAt: number
  updatedAt: number
}): Record<string, unknown> {
  return {
    id: goal.id,
    revision: goal.revision,
    objective: goal.objective,
    phase: 'active',
    maxGoalRounds: goal.maxGoalRounds,
  }
}

function goalCreate(harness: Harness, id: string): void {
  harness.emitSession({
    type: 'goal/change',
    time: Date.now(),
    data: {
      kind: 'goal/change',
      version: 1,
      operation: 'create',
      goal: {
        id,
        revision: 1,
        objective: 'the objective',
        phase: 'active',
        maxGoalRounds: 256,
      },
      roundsStarted: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  })
}

/** An active fake goal whose creation event establishes the alias interval. */
function activeGoal(harness: Harness, overrides: Partial<FakeGoal> = {}): FakeGoal {
  const goal = setGoal(harness, overrides)
  goalCreate(harness, goal.id)
  return goal
}

/**
 * One successful resume transition: activation arms before the durable change is
 * published, exactly as the goal service commits it.
 */
function emitResume(harness: Harness): void {
  const goal = harness.goals.goal
  if (goal === undefined) throw new Error('test goal missing')
  goal.phase = 'active'
  goal.blockedReason = undefined
  goal.activation = 'armed'
  goal.revision += 1
  goal.updatedAt = Date.now()
  harness.ctx.emit('goal/activation-changed', {
    sessionId: harness.session.id,
    goal: { id: goal.id, revision: goal.revision, activation: 'armed' },
  } as never)
  harness.emitSession({
    type: 'goal/change',
    time: Date.now(),
    data: {
      kind: 'goal/change',
      version: 1,
      operation: 'resume',
      goal: goalSnapshot(goal),
      roundsStarted: goal.roundsStarted,
      createdAt: goal.createdAt,
      updatedAt: goal.updatedAt,
    },
  })
  harness.ctx.emit('goal/changed', {
    agent: harness.agent,
    change: {
      operation: 'resume',
      ref: { id: goal.id, revision: goal.revision },
      goal: { ...goal, id: goal.id, revision: goal.revision } as never,
    },
  } as never)
}

/**
 * The real order of one owner `/goal resume`: the command run is logged before
 * the handler, the handler appends the goal change (arming activation first),
 * and the command settles after the handler returns.
 */
function ownerResume(
  harness: Harness,
  options: { readonly done?: 'success' | 'error' | 'none'; readonly commandId?: string } = {},
): string {
  const commandId = options.commandId ?? 'cmd-resume'
  commandRun(harness, ' resume', commandId)
  emitResume(harness)
  if (options.done !== 'none') commandDone(harness, commandId, options.done ?? 'success')
  return commandId
}

/** One answered ask whose close writes the `user_decision` hold. */
function heldAsk(harness: Harness, id = 'mode', selected: string[] = ['a']): string {
  setGoal(harness)
  turnStart(harness, 1)
  const callId = askCall(
    harness,
    { questions: [{ id, question: 'pick', options: [{ label: 'a' }, { label: 'b' }] }] },
    { answers: [{ id, selected }] },
  )
  turnEnd(harness, COMPLETED, 1)
  return callId
}

function continuePlan(id = 'the-next-step'): Record<string, unknown> {
  return {
    outcome: 'continue',
    lanes: [{ id: 'work', owner: 'lead', scope: ['src/a.ts'], state: 'running' }],
    bottleneck: {
      id,
      owner: 'lead',
      action: 'lead_action',
      blockingLanes: ['work'],
      targets: ['src/a.ts'],
    },
    next: 'do the next step',
  }
}

function recordPath(harness: Harness, turn = 1): string {
  const session = createHash('sha256').update(String(harness.session.id)).digest('hex').slice(0, 16)
  return join(harness.workspace, '.dsh', 'work-checkpoints', session, `${turn}.json`)
}

function checkpointRecord(harness: Harness, turn = 1): Record<string, unknown> {
  return JSON.parse(readFileSync(recordPath(harness, turn), 'utf8')) as Record<string, unknown>
}

function decisionRecord(harness: Harness, turn = 1): Array<Record<string, unknown>> {
  const record = checkpointRecord(harness, turn)
  return Array.isArray(record.decisions) ? (record.decisions as Array<Record<string, unknown>>) : []
}

describe('checkpoint decision alias', () => {
  it('accepts a real call id unchanged', async () => {
    const harness = createHarness()
    setGoal(harness)
    turnStart(harness, 1)
    const callId = askCall(harness, ASK, ANSWER)
    const result = await harness.executeCheckpoint({
      ...continuePlan(),
      decisions: [{ id: 'mode', askCallId: callId, kind: 'answered', option: 'a' }],
    })
    expect(result.text).toContain('recorded')
    expect(decisionRecord(harness)[0]?.askCallId).toBe(callId)
  })

  it('resolves the public question id to the canonical call id', async () => {
    const harness = createHarness()
    activeGoal(harness)
    turnStart(harness, 1)
    const callId = askCall(harness, ASK, ANSWER)
    const result = await harness.executeCheckpoint({
      ...continuePlan(),
      decisions: [{ id: 'mode', askCallId: 'mode', kind: 'answered', option: 'a' }],
    })
    expect(result.text).toContain('recorded')
    expect(decisionRecord(harness)[0]?.askCallId).toBe(callId)
    turnEnd(harness, COMPLETED, 1)
    expect(stateExists(harness, 'withholding.json')).toBe(false)
  })

  it('refuses an unknown question id', async () => {
    const harness = createHarness()
    activeGoal(harness)
    turnStart(harness, 1)
    askCall(harness, ASK, ANSWER)
    await expect(
      harness.executeCheckpoint({
        ...continuePlan(),
        decisions: [{ id: 'mode', askCallId: 'unknown-question', kind: 'answered', option: 'a' }],
      }),
    ).rejects.toThrow(/does not name an ask_user_question call/u)
  })

  it('refuses an alias whose latest ask is still pending', async () => {
    const harness = createHarness()
    activeGoal(harness)
    turnStart(harness, 1)
    const first = askCall(harness, ASK, ANSWER)
    const second = askCall(harness, ASK, { pending: true })
    expect(second).not.toBe(first)
    await expect(
      harness.executeCheckpoint({
        ...continuePlan(),
        decisions: [{ id: 'mode', askCallId: 'mode', kind: 'answered', option: 'a' }],
      }),
    ).rejects.toThrow(/did not return or receive/u)
  })

  it('accepts only the newest ask sharing a question id', async () => {
    const harness = createHarness()
    activeGoal(harness)
    turnStart(harness, 1)
    askCall(harness, ASK, { answers: [{ id: 'mode', selected: ['a'] }] })
    const second = askCall(harness, ASK, { pending: true })
    lateAnswer(harness, second, JSON.stringify({ answers: [{ id: 'mode', selected: ['b'] }] }))
    await expect(
      harness.executeCheckpoint({
        ...continuePlan(),
        decisions: [{ id: 'mode', askCallId: 'mode', kind: 'answered', option: 'a' }],
      }),
    ).rejects.toThrow(/contradicts the actual answer/u)
    const result = await harness.executeCheckpoint({
      ...continuePlan(),
      decisions: [{ id: 'mode', askCallId: 'mode', kind: 'answered', option: 'b' }],
    })
    expect(result.text).toContain('recorded')
    expect(decisionRecord(harness)[0]?.askCallId).toBe(second)
  })

  it('refuses an alias without an active goal', async () => {
    const harness = createHarness()
    turnStart(harness, 1)
    askCall(harness, ASK, ANSWER)
    await expect(
      harness.executeCheckpoint({
        ...continuePlan(),
        decisions: [{ id: 'mode', askCallId: 'mode', kind: 'answered', option: 'a' }],
      }),
    ).rejects.toThrow(/does not name an ask_user_question call/u)
  })

  it('refuses an alias without a recorded goal creation boundary', async () => {
    const harness = createHarness()
    // The active goal is readable, but the session never logged its creation, so
    // no ask can be proven to belong to this goal's lifetime.
    setGoal(harness)
    turnStart(harness, 1)
    const callId = askCall(harness, ASK, ANSWER)
    await expect(
      harness.executeCheckpoint({
        ...continuePlan(),
        decisions: [{ id: 'mode', askCallId: 'mode', kind: 'answered', option: 'a' }],
      }),
    ).rejects.toThrow(/does not name an ask_user_question call/u)
    const result = await harness.executeCheckpoint({
      ...continuePlan(),
      decisions: [{ id: 'mode', askCallId: callId, kind: 'answered', option: 'a' }],
    })
    expect(result.text).toContain('recorded')
  })

  it('never authorizes a replacement goal with the previous goal answer', async () => {
    const harness = createHarness()
    setGoal(harness, { id: 'goal-1' })
    goalCreate(harness, 'goal-1')
    turnStart(harness, 1)
    askCall(harness, ASK, { answers: [{ id: 'mode', selected: ['a'] }] })
    setGoal(harness, { id: 'goal-2' })
    goalCreate(harness, 'goal-2')
    // The interval before the replacement dispatches its ask: the old ask is
    // outside the new goal's lifetime and cannot resolve the alias.
    await expect(
      harness.executeCheckpoint({
        ...continuePlan(),
        decisions: [{ id: 'mode', askCallId: 'mode', kind: 'answered', option: 'a' }],
      }),
    ).rejects.toThrow(/does not name an ask_user_question call/u)
    const second = askCall(harness, ASK, { answers: [{ id: 'mode', selected: ['b'] }] })
    await expect(
      harness.executeCheckpoint({
        ...continuePlan(),
        decisions: [{ id: 'mode', askCallId: 'mode', kind: 'answered', option: 'a' }],
      }),
    ).rejects.toThrow(/contradicts the actual answer/u)
    const result = await harness.executeCheckpoint({
      ...continuePlan(),
      decisions: [{ id: 'mode', askCallId: 'mode', kind: 'answered', option: 'b' }],
    })
    expect(result.text).toContain('recorded')
    expect(decisionRecord(harness)[0]?.askCallId).toBe(second)
  })
})

describe('owner resume acknowledgment', () => {
  it('releases the answered-ask hold and the resumed round does not re-hold', async () => {
    const harness = createHarness()
    const callId = heldAsk(harness)
    expect(readState(harness, 'withholding.json')?.reason).toBe('user_decision')
    const commandId = ownerResume(harness)
    await harness.flush()

    expect(stateExists(harness, 'withholding.json')).toBe(false)
    expect(harness.goals.goal?.activation).toBe('armed')
    expect(acks(harness)).toHaveLength(1)
    expect(acks(harness)[0]).toMatchObject({
      goalId: harness.goals.goal?.id,
      askCallId: callId,
      questionKeys: [subjectKey('mode')],
      commandId,
    })

    turnStart(harness, 2)
    turnEnd(harness, COMPLETED, 2)
    await harness.flush()
    expect(stateExists(harness, 'withholding.json')).toBe(false)
    expect(countCalls(harness, 'resume')).toBe(0)
  })

  it('does not release or acknowledge a supervisor-style automatic resume', async () => {
    const harness = createHarness()
    heldAsk(harness)
    // The supervisor resumes the goal itself; no owner command surrounds it.
    emitResume(harness)
    harness.emitStatus('idle')
    await harness.flush()
    expect(stateExists(harness, 'resume-acks.json')).toBe(false)
    expect(readState(harness, 'withholding.json')?.reason).toBe('user_decision')
  })

  it('writes no acknowledgment for a rejected command interleaved with a resume', async () => {
    const harness = createHarness()
    heldAsk(harness)
    const commandId = commandRun(harness)
    // A resume transition occurs while the owner command is still open; only the
    // successful settlement of that exact command may acknowledge the answer.
    emitResume(harness)
    commandDone(harness, commandId, 'error')
    await harness.flush()
    expect(stateExists(harness, 'resume-acks.json')).toBe(false)
    expect(readState(harness, 'withholding.json')?.reason).toBe('user_decision')
    expect(harness.goals.goal?.activation).toBe('disarmed')
  })

  it('a newer same-content answer invalidates the old acknowledgment', async () => {
    const harness = createHarness()
    const callId = heldAsk(harness)
    ownerResume(harness)
    await harness.flush()
    expect(acks(harness)).toHaveLength(1)
    lateAnswer(harness, callId, JSON.stringify(ANSWER))
    turnStart(harness, 2)
    turnEnd(harness, COMPLETED, 2)
    await harness.flush()
    expect(readState(harness, 'withholding.json')?.reason).toBe('user_decision')
  })

  it('acknowledges the answered half and keeps the pending sibling held', async () => {
    const harness = createHarness()
    setGoal(harness)
    turnStart(harness, 1)
    const callId = askCall(
      harness,
      {
        questions: [
          { id: 'first', question: 'first?', options: [{ label: 'x' }] },
          { id: 'second', question: 'second?', options: [{ label: 'y' }] },
        ],
      },
      { answers: [{ id: 'first', selected: ['x'] }] },
    )
    turnEnd(harness, COMPLETED, 1)
    ownerResume(harness)
    await harness.flush()
    // The answered question is persisted even though the call's sibling still holds.
    expect(acks(harness)).toHaveLength(1)
    expect(acks(harness)[0]).toMatchObject({
      askCallId: callId,
      questionKeys: [subjectKey('first')],
    })
    expect(readState(harness, 'withholding.json')?.reason).toBe('user_decision')
    expect(readState(harness, 'withholding.json')?.subjectKey).toBe(subjectKey(callId))
    expect(harness.goals.goal?.activation).toBe('disarmed')
    expect(countCalls(harness, 'resume')).toBe(0)
  })

  it('keeps a second pending ask held after an answered ask', async () => {
    const harness = createHarness()
    // Question A is answered and held first; question B is dispatched afterwards
    // and stays pending.
    const first = heldAsk(harness)
    turnStart(harness, 2)
    const second = askCall(harness, ASK, { pending: true })
    turnEnd(harness, COMPLETED, 2)
    expect(readState(harness, 'withholding.json')).toBeDefined()

    const roundsBefore = harness.goals.goal?.roundsStarted ?? 0
    ownerResume(harness)
    await harness.flush()
    // The answered ask is acknowledged in every case, but the pending ask admits
    // no new round and the goal stays disarmed.
    expect(acks(harness)).toHaveLength(1)
    expect(acks(harness)[0]).toMatchObject({
      askCallId: first,
      questionKeys: [subjectKey('mode')],
    })
    expect(readState(harness, 'withholding.json')?.subjectKey).toBe(subjectKey(second))
    expect(harness.goals.goal?.roundsStarted).toBe(roundsBefore)
    expect(harness.goals.goal?.activation).toBe('disarmed')
    expect(countCalls(harness, 'resume')).toBe(0)

    // The second ask settles with an answer: it needs its own acknowledgment, and
    // the first answer's hold does not return.
    lateAnswer(harness, second, JSON.stringify({ answers: [{ id: 'mode', selected: ['b'] }] }))
    turnStart(harness, 3)
    turnEnd(harness, COMPLETED, 3)
    await harness.flush()
    const held = readState(harness, 'withholding.json')
    expect(held?.reason).toBe('user_decision')
    expect(held?.subjectKey).toBe(subjectKey(second))
    expect(acks(harness)).toHaveLength(1)
    expect(acks(harness)[0]?.askCallId).toBe(first)
  })

  it('covers only the ask the persisted hold names when a later answer follows', async () => {
    const harness = createHarness()
    const first = heldAsk(harness)
    turnStart(harness, 2)
    const second = askCall(harness, ASK, { answers: [{ id: 'mode', selected: ['b'] }] })
    turnEnd(harness, COMPLETED, 2)

    ownerResume(harness)
    await harness.flush()
    expect(acks(harness)).toHaveLength(1)
    expect(acks(harness)[0]?.askCallId).toBe(first)
    // The later answer stays outstanding and the goal admits no round.
    expect(readState(harness, 'withholding.json')?.subjectKey).toBe(subjectKey(second))
    expect(harness.goals.goal?.activation).toBe('disarmed')
    expect(countCalls(harness, 'resume')).toBe(0)

    turnStart(harness, 3)
    turnEnd(harness, COMPLETED, 3)
    await harness.flush()
    expect(readState(harness, 'withholding.json')?.subjectKey).toBe(subjectKey(second))
    expect(acks(harness)).toHaveLength(1)
    expect(acks(harness)[0]?.askCallId).toBe(first)
  })

  it('keeps the hold for a resume of a stale goal id', async () => {
    const harness = createHarness()
    heldAsk(harness)
    commandRun(harness)
    harness.emitSession({
      type: 'goal/change',
      time: Date.now(),
      data: {
        kind: 'goal/change',
        version: 1,
        operation: 'resume',
        goal: {
          id: 'other-goal',
          revision: 2,
          objective: 'another objective',
          phase: 'active',
          maxGoalRounds: 256,
        },
        roundsStarted: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    })
    commandDone(harness, 'cmd-resume', 'success')
    await harness.flush()
    expect(stateExists(harness, 'resume-acks.json')).toBe(false)
    expect(readState(harness, 'withholding.json')?.reason).toBe('user_decision')
  })

  it('does not accept a goal command without the explicit resume argument', async () => {
    const harness = createHarness()
    heldAsk(harness)
    // A goal command whose argument is absent is not an owner resume.
    harness.emitSession({
      type: 'command/run',
      time: Date.now(),
      data: { commandId: 'cmd-resume', name: 'goal', source: { kind: 'user' } },
    })
    emitResume(harness)
    commandDone(harness, 'cmd-resume', 'success')
    await harness.flush()
    expect(stateExists(harness, 'resume-acks.json')).toBe(false)
    expect(readState(harness, 'withholding.json')?.reason).toBe('user_decision')
  })

  it('does not accept an update_goal tool call as the owner resume', async () => {
    const harness = createHarness()
    heldAsk(harness)
    harness.emitSession({
      type: 'tool/call',
      time: Date.now(),
      data: {
        turn: 1,
        step: 1,
        callId: 'call-update-goal',
        name: 'update_goal',
        arguments: JSON.stringify({ action: 'resume' }),
      },
    })
    harness.emitSession({
      type: 'tool/result',
      time: Date.now(),
      data: {
        turn: 1,
        step: 1,
        message: {
          role: 'tool',
          source: { kind: 'tool', callId: 'call-update-goal' },
          toolCallId: 'call-update-goal',
          content: [{ type: 'text', text: 'resumed' }],
          isError: false,
        },
      },
    })
    emitResume(harness)
    await harness.flush()
    expect(stateExists(harness, 'resume-acks.json')).toBe(false)
    expect(readState(harness, 'withholding.json')?.reason).toBe('user_decision')
  })

  it('keeps an unresolved checkpoint bottleneck held', async () => {
    const harness = createHarness()
    setGoal(harness)
    turnStart(harness, 1)
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    goalMessage(harness, goal, 1)
    checkpointCall(harness, {
      outcome: 'continue',
      lanes: [{ id: 'work', owner: 'lead', scope: ['src/a.ts'], state: 'running' }],
      bottleneck: {
        id: 'choose-mode',
        owner: 'lead',
        action: 'user_decision',
        blockingLanes: ['work'],
      },
      next: 'wait for the decision',
    })
    turnEnd(harness, COMPLETED, 1)
    expect(readState(harness, 'withholding.json')?.reason).toBe('user_decision')
    ownerResume(harness)
    await harness.flush()
    expect(stateExists(harness, 'resume-acks.json')).toBe(false)
    expect(readState(harness, 'withholding.json')?.subjectKey).toBe(subjectKey('choose-mode'))
    expect(harness.goals.goal?.activation).toBe('disarmed')
  })

  it('keeps a bottleneck hold with an unrelated answered ask and no fresh plan', async () => {
    const harness = createHarness()
    setGoal(harness)
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const firstCall = askCall(harness, ASK, ANSWER)
    checkpointCall(harness, {
      outcome: 'continue',
      lanes: [{ id: 'work', owner: 'lead', scope: ['src/a.ts'], state: 'running' }],
      bottleneck: {
        id: 'choose-mode',
        owner: 'lead',
        action: 'user_decision',
        blockingLanes: ['work'],
      },
      decisions: [{ id: 'mode', askCallId: firstCall, kind: 'answered', option: 'a' }],
      next: 'wait for the decision',
    })
    turnEnd(harness, COMPLETED, 1)
    expect(readState(harness, 'withholding.json')?.subjectKey).toBe(subjectKey('choose-mode'))

    // A later plan stops no continuation and a newer unrelated answer is already
    // recorded, so no event wait remains; the persisted bottleneck hold still does.
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const secondCall = askCall(harness, ASK, ANSWER)
    checkpointCall(harness, {
      outcome: 'continue',
      lanes: [{ id: 'work', owner: 'lead', scope: ['src/a.ts'], state: 'running' }],
      bottleneck: {
        id: 'do-work',
        owner: 'lead',
        action: 'lead_action',
        blockingLanes: ['work'],
        targets: ['src/a.ts'],
      },
      decisions: [{ id: 'mode', askCallId: secondCall, kind: 'answered', option: 'a' }],
      next: 'do the work',
    })
    turnEnd(harness, COMPLETED, 2)

    ownerResume(harness)
    await harness.flush()
    expect(stateExists(harness, 'resume-acks.json')).toBe(false)
    expect(readState(harness, 'withholding.json')?.subjectKey).toBe(subjectKey('choose-mode'))
    expect(harness.goals.goal?.activation).toBe('disarmed')
  })

  it('fails closed when the acknowledgment cannot be written', async () => {
    const harness = createHarness()
    heldAsk(harness)
    // A directory at the record path makes the atomic rename fail.
    mkdirSync(statePath(harness, 'resume-acks.json'), { recursive: true })
    ownerResume(harness)
    await harness.flush()
    expect(readState(harness, 'withholding.json')?.reason).toBe('user_decision')
    expect(harness.goals.goal?.activation).toBe('disarmed')
    expect(countCalls(harness, 'resume')).toBe(0)
  })
})

describe('standalone close with an aliased decision', () => {
  it('accepts the public alias as the remedy for a call-id bottleneck', async () => {
    const created = await CheckpointHarness.create({
      goal: {
        id: 'goal-1',
        revision: 1,
        objective: 'the objective',
        phase: 'active',
        maxGoalRounds: 256,
        roundsStarted: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        activation: 'armed',
      },
    })
    cleanupHarness = created.cleanup
    const harness = created.harness
    harness.turnStart()
    harness.append({
      type: 'goal/change',
      data: {
        kind: 'goal/change',
        version: 1,
        operation: 'create',
        goal: {
          id: 'goal-1',
          revision: 1,
          objective: 'the objective',
          phase: 'active',
          maxGoalRounds: 256,
        },
        roundsStarted: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    })
    harness.goalMessage()
    const callId = harness.toolCall('ask_user_question', {
      questions: [{ id: 'guard-missing', question: '?', options: [{ label: 'lane-a' }] }],
    })
    harness.toolResult(
      callId,
      JSON.stringify({ answers: [{ id: 'guard-missing', selected: ['lane-a'] }] }),
    )
    const plan = {
      outcome: 'continue',
      lanes: [{ id: 'lane-a', owner: 'lead', scope: ['src'], state: 'running' }],
      bottleneck: {
        id: callId,
        owner: 'lead',
        action: 'user_decision',
        blockingLanes: ['lane-a'],
      },
      next: 'continue after the decision',
    }
    await harness.checkpoint(plan)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    const refused = harness.steers.length
    await harness.checkpoint({
      ...plan,
      decisions: [
        { id: 'guard-missing', askCallId: 'guard-missing', kind: 'answered', option: 'lane-a' },
      ],
    })
    await harness.turnStopping()
    expect(harness.steers.slice(refused).map((steer) => noticeText(steer))).toHaveLength(0)
  })
})

describe('restart reconciliation', () => {
  const sessionId = 'session-restarted-ack'

  function replayWorkspace(): string {
    return mkdtempSync(join(tmpdir(), 'dsh-decision-ack-restart-'))
  }

  function cleanupWorkspace(workspace: string): void {
    rmSync(workspace, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }

  /** The durable log of one answered ask the owner then resumed explicitly. */
  function replayEvents(includeCommand = true): unknown[] {
    const now = Date.now()
    const answers = JSON.parse(JSON.stringify(ANSWER.answers))
    const events: unknown[] = [
      {
        seq: 0,
        type: 'goal/change',
        time: now,
        data: {
          kind: 'goal/change',
          version: 1,
          operation: 'create',
          goal: {
            id: 'goal-1',
            revision: 1,
            objective: 'the objective',
            phase: 'active',
            maxGoalRounds: 256,
          },
          roundsStarted: 0,
          createdAt: now,
          updatedAt: now,
        },
      },
      {
        seq: 1,
        type: 'tool/call',
        time: now,
        data: {
          turn: 1,
          step: 1,
          callId: 'call-ask',
          name: 'ask_user_question',
          arguments: JSON.stringify(ASK),
        },
      },
      {
        seq: 2,
        type: 'tool/result',
        time: now,
        data: {
          turn: 1,
          step: 1,
          message: {
            role: 'tool',
            source: { kind: 'tool', callId: 'call-ask' },
            toolCallId: 'call-ask',
            content: [{ type: 'text', text: JSON.stringify({ answers }) }],
            isError: false,
          },
        },
      },
    ]
    if (includeCommand) {
      events.push(
        {
          seq: 3,
          type: 'command/run',
          time: now,
          data: {
            commandId: 'cmd-resume',
            name: 'goal',
            args: ' resume',
            source: { kind: 'user' },
          },
        },
        {
          seq: 4,
          type: 'goal/change',
          time: now,
          data: {
            kind: 'goal/change',
            version: 1,
            operation: 'resume',
            goal: {
              id: 'goal-1',
              revision: 2,
              objective: 'the objective',
              phase: 'active',
              maxGoalRounds: 256,
            },
            roundsStarted: 0,
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          seq: 5,
          type: 'command/done',
          time: now,
          data: { commandId: 'cmd-resume', kind: 'success' },
        },
      )
    }
    return events
  }

  function seed(workspace: string, ack: Record<string, unknown>, at = 'then'): void {
    const harness = { workspace, session: { id: sessionId } } as unknown as Harness
    writeState(harness, 'withholding.json', {
      version: 1,
      reason: 'user_decision',
      detail: 'an answer has no amended checkpoint',
      goalId: 'goal-1',
      revision: 1,
      subject: 'call-ask',
      subjectKey: subjectKey('call-ask'),
      at,
    })
    writeState(harness, 'resume-acks.json', { version: 1, acks: [ack] })
  }

  function ack(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      goalId: 'goal-1',
      askCallId: 'call-ask',
      questionKeys: [subjectKey('mode')],
      answerSeq: 2,
      answerDigest: answerDigest(ANSWER.answers),
      commandId: 'cmd-resume',
      at: 'then',
      ...overrides,
    }
  }

  /** A well-formed corroborating entry for another ask; it never matches the hold. */
  function fillerAck(index: number): Record<string, unknown> {
    return {
      goalId: 'goal-1',
      askCallId: `call-other-${index}`,
      questionKeys: [subjectKey('mode')],
      answerSeq: 2,
      answerDigest: answerDigest(ANSWER.answers),
      commandId: `cmd-other-${index}`,
      at: 'then',
    }
  }

  async function restart(
    workspace: string,
    events: readonly unknown[],
    goal: { readonly id: string; readonly revision: number } = { id: 'goal-1', revision: 2 },
  ): Promise<Harness> {
    return createHarness({
      workspace,
      sessionId,
      restart: true,
      knownClear: true,
      initialGoal: {
        id: goal.id,
        revision: goal.revision,
        phase: 'active',
        activation: 'disarmed',
      },
      events,
    })
  }

  it('releases a valid acknowledgment beside its old hold after a restart', async () => {
    const workspace = replayWorkspace()
    try {
      seed(workspace, ack())
      const harness = await restart(workspace, replayEvents())
      await harness.flush()
      expect(countCalls(harness, 'resume')).toBe(1)
      expect(harness.goals.goal?.activation).toBe('armed')
      expect(stateExists(harness, 'withholding.json')).toBe(false)
    } finally {
      cleanupWorkspace(workspace)
    }
  })

  it('keeps the oldest answer covered when the bounded ledger evicted its acknowledgment', async () => {
    const workspace = replayWorkspace()
    try {
      seed(workspace, ack(), new Date(Date.now() - 60_000).toISOString())
      // Nine acknowledgments: the oldest (the held ask's own) is evicted by the bound.
      const state = { workspace, session: { id: sessionId } } as unknown as Harness
      writeState(state, 'resume-acks.json', {
        version: 1,
        acks: [ack(), ...Array.from({ length: 8 }, (_, index) => fillerAck(index + 1))],
      })
      const harness = await restart(workspace, replayEvents())
      await harness.flush()
      // The trusted log rebuilds the evicted coverage and persists it again.
      expect(countCalls(harness, 'resume')).toBe(1)
      expect(harness.goals.goal?.activation).toBe('armed')
      expect(stateExists(harness, 'withholding.json')).toBe(false)
      expect(acks(harness).some((entry) => entry.askCallId === 'call-ask')).toBe(true)

      // A later settled round does not recreate the hold the ack covers.
      const goal = harness.goals.goal
      if (goal === undefined) throw new Error('test goal missing')
      turnStart(harness, 2)
      goalMessage(harness, goal, 2)
      turnEnd(harness, COMPLETED, 2)
      await harness.flush()
      expect(stateExists(harness, 'withholding.json')).toBe(false)
    } finally {
      cleanupWorkspace(workspace)
    }
  })

  it('keeps every answer covered when nine acknowledgments evicted the oldest record', async () => {
    const workspace = replayWorkspace()
    try {
      // No seeded hold: nine real owner resumes build the bounded ledger.
      const harness = createHarness({ workspace, sessionId })
      const goal = activeGoal(harness)
      const callIds: string[] = []
      for (let turn = 1; turn <= 9; turn += 1) {
        turnStart(harness, turn)
        callIds.push(askCall(harness, ASK, ANSWER))
        turnEnd(harness, COMPLETED, turn)
        ownerResume(harness, { commandId: `cmd-resume-${turn}` })
        await harness.flush()
      }
      // The bound kept the newest eight records; the first answer's is gone.
      expect(acks(harness)).toHaveLength(8)
      expect(acks(harness).some((entry) => entry.askCallId === callIds[0])).toBe(false)
      // Settlement recovers the evicted coverage from the log, so nothing is held.
      expect(stateExists(harness, 'withholding.json')).toBe(false)
      expect(harness.goals.goal?.activation).toBe('armed')
      expect(countCalls(harness, 'resume')).toBe(0)

      const last = harness.goals.goal
      if (last === undefined) throw new Error('test goal missing')
      const restarted = await restart(workspace, harness.session.snapshotEvents(), {
        id: last.id,
        revision: last.revision,
      })
      await restarted.flush()
      // The restored session finds no outstanding wait and re-arms the goal.
      expect(countCalls(restarted, 'resume')).toBe(1)
      expect(restarted.goals.goal?.activation).toBe('armed')
      expect(stateExists(restarted, 'withholding.json')).toBe(false)

      // A settled round after the restart still recovers the evicted coverage.
      turnStart(restarted, 10)
      turnEnd(restarted, COMPLETED, 10)
      await restarted.flush()
      expect(stateExists(restarted, 'withholding.json')).toBe(false)
      expect(countCalls(restarted, 'resume')).toBe(1)
      expect(goal.id).toBe(restarted.goals.goal?.id)
    } finally {
      cleanupWorkspace(workspace)
    }
  })

  it('releases nothing for a fabricated acknowledgment with no owner command', async () => {
    const workspace = replayWorkspace()
    try {
      seed(workspace, ack())
      const harness = await restart(workspace, replayEvents(false))
      await harness.flush()
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(readState(harness, 'withholding.json')?.reason).toBe('user_decision')
    } finally {
      cleanupWorkspace(workspace)
    }
  })

  it('releases nothing for an edited answer digest', async () => {
    const workspace = replayWorkspace()
    try {
      seed(workspace, ack({ answerDigest: 'f'.repeat(32) }))
      const harness = await restart(workspace, replayEvents())
      await harness.flush()
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(readState(harness, 'withholding.json')?.reason).toBe('user_decision')
    } finally {
      cleanupWorkspace(workspace)
    }
  })
})
