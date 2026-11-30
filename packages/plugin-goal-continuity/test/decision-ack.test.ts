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
    setGoal(harness)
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
    setGoal(harness)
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
    setGoal(harness)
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
    setGoal(harness)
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

  it('keeps a two-question call answered once held', async () => {
    const harness = createHarness()
    setGoal(harness)
    turnStart(harness, 1)
    askCall(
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
    expect(stateExists(harness, 'resume-acks.json')).toBe(false)
    expect(readState(harness, 'withholding.json')?.reason).toBe('user_decision')
    expect(harness.goals.goal?.activation).toBe('disarmed')
    expect(countCalls(harness, 'resume')).toBe(0)
  })

  it('keeps a second pending ask held after an answered ask', async () => {
    const harness = createHarness()
    setGoal(harness)
    turnStart(harness, 1)
    askCall(harness, ASK, ANSWER)
    askCall(harness, ASK, { pending: true })
    turnEnd(harness, COMPLETED, 1)
    ownerResume(harness)
    await harness.flush()
    expect(stateExists(harness, 'resume-acks.json')).toBe(false)
    expect(readState(harness, 'withholding.json')).toBeDefined()
    expect(harness.goals.goal?.activation).toBe('disarmed')
    expect(countCalls(harness, 'resume')).toBe(0)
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

  function seed(workspace: string, ack: Record<string, unknown>): void {
    const harness = { workspace, session: { id: sessionId } } as unknown as Harness
    writeState(harness, 'withholding.json', {
      version: 1,
      reason: 'user_decision',
      detail: 'an answer has no amended checkpoint',
      goalId: 'goal-1',
      revision: 1,
      subject: 'call-ask',
      subjectKey: subjectKey('call-ask'),
      at: 'then',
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

  async function restart(workspace: string, events: unknown[]): Promise<Harness> {
    return createHarness({
      workspace,
      sessionId,
      restart: true,
      knownClear: true,
      initialGoal: { id: 'goal-1', revision: 2, phase: 'active', activation: 'disarmed' },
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
