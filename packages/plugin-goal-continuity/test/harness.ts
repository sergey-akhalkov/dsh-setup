import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { GoalBlockReason, GoalOperation, GoalRef, GoalView } from '@deepseek-ai/dsh-goal'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { afterEach, vi } from 'vitest'
import { apply, type Config, goalContinuityStateDirectory } from '../lib/index.js'

/** Every harness context owns a real plugin lifecycle; dispose it per test. */
const CREATED_CONTEXTS: Context[] = []

afterEach(async () => {
  for (const ctx of CREATED_CONTEXTS.splice(0)) {
    try {
      await ctx.fiber.dispose()
    } catch {
      // The case is over; a cleanup error must not fail it.
    }
  }
})

/**
 * Test doubles for the supervisor: a fake live agent, a fake goal service that
 * emits the same goal events, and synthetic session events. The harness never
 * imports the real session or goal services, so it needs no scope peer.
 */

export interface FakeGoal {
  id: string
  revision: number
  objective: string
  phase: 'active' | 'paused' | 'blocked' | 'complete'
  blockedReason?: { code: string; message: string }
  maxGoalRounds: number
  roundsStarted: number
  createdAt: number
  updatedAt: number
  activation: 'armed' | 'disarmed'
}

function goalError(code: string): Error {
  const error = new Error(code)
  ;(error as { code?: string }).code = code
  return error
}

export class FakeGoals {
  goal: FakeGoal | undefined
  readonly calls: string[] = []
  readonly reads: Agent[] = []
  staleNext: 'edit' | 'resume' | undefined
  /** Raise the cap by this much when a stale edit is injected (a concurrent edit). */
  staleEditRaiseCap = 0
  /** Fail this many resume attempts with a stale revision before allowing one. */
  failResumeAttempts = 0
  /** Number of disarm calls that fail before one succeeds. */
  failDisarmAttempts = 0
  /** Successful edits before forced edit failures begin. */
  failEditAfter = 0
  /** Test-only publication boundary: the real session rejects goal/change during turn/end. */
  assertCreateAllowed: (() => void) | undefined
  /** Forced stale edit failures to inject after failEditAfter successes. */
  failEditAttempts = 0

  readonly #ctx: Context
  readonly #agent: Agent
  #editCalls = 0

  constructor(ctx: Context, agent: Agent) {
    this.#ctx = ctx
    this.#agent = agent
  }

  #view(goal: FakeGoal | undefined = this.goal): GoalView | undefined {
    if (goal === undefined) return undefined
    return { ...goal, id: goal.id as GoalView['id'] } as GoalView
  }

  #ref(goal: FakeGoal): GoalRef {
    return { id: goal.id as GoalView['id'], revision: goal.revision }
  }

  #check(ref: GoalRef): void {
    if (this.goal === undefined) throw goalError('GOAL_NOT_FOUND')
    if (this.goal.id !== ref.id || this.goal.revision !== ref.revision) {
      throw goalError('GOAL_STALE_REVISION')
    }
  }

  #assertAgent(agent: Agent): void {
    if (agent !== this.#agent) throw goalError('GOAL_AGENT_NOT_LIVE')
  }

  #change(operation: GoalOperation): void {
    const goal = this.goal
    if (goal === undefined) return
    this.#ctx.emit('goal/changed', {
      agent: this.#agent,
      change: { operation, ref: this.#ref(goal), goal: this.#view(goal) },
    } as never)
  }

  #activation(): void {
    const goal = this.goal
    if (goal === undefined) return
    this.#ctx.emit('goal/activation-changed', {
      sessionId: this.#agent.id,
      goal: { id: goal.id as GoalView['id'], revision: goal.revision, activation: goal.activation },
    } as never)
  }

  /** Publish an activation edge only when the value actually changes. */
  #setActivation(next: 'armed' | 'disarmed'): void {
    if (this.goal === undefined || this.goal.activation === next) return
    this.goal.activation = next
    this.#activation()
  }

  get(agent: Agent): GoalView | undefined {
    this.#assertAgent(agent)
    this.reads.push(agent)
    return this.#view()
  }

  create(agent: Agent, request: { objective: string; maxGoalRounds?: number }): GoalView {
    this.assertCreateAllowed?.()
    this.#assertAgent(agent)
    this.calls.push('create')
    if (this.goal !== undefined) throw goalError('GOAL_EXISTS')
    this.goal = makeGoal({
      objective: request.objective,
      ...(request.maxGoalRounds === undefined ? {} : { maxGoalRounds: request.maxGoalRounds }),
    })
    this.#change('create')
    return this.#view(this.goal) as GoalView
  }

  disarm(agent: Agent): GoalView | undefined {
    this.#assertAgent(agent)
    this.calls.push('disarm')
    if (this.failDisarmAttempts > 0) {
      this.failDisarmAttempts -= 1
      throw goalError('GOAL_DISARM_FAILED')
    }
    this.#setActivation('disarmed')
    return this.#view()
  }

  resume(agent: Agent, ref: GoalRef): GoalView {
    this.#assertAgent(agent)
    this.calls.push('resume')
    if (this.staleNext === 'resume' || this.failResumeAttempts > 0) {
      if (this.staleNext === 'resume') this.staleNext = undefined
      if (this.failResumeAttempts > 0) this.failResumeAttempts -= 1
      if (this.goal !== undefined) this.goal.revision += 1
      throw goalError('GOAL_STALE_REVISION')
    }
    this.#check(ref)
    const goal = this.goal
    if (goal === undefined) throw goalError('GOAL_NOT_FOUND')
    if (goal.phase !== 'active' && goal.phase !== 'paused' && goal.phase !== 'blocked') {
      throw goalError('GOAL_INVALID_TRANSITION')
    }
    if (goal.phase === 'active' && goal.activation === 'armed') {
      throw goalError('GOAL_INVALID_TRANSITION')
    }
    if (goal.roundsStarted >= goal.maxGoalRounds) throw goalError('GOAL_INVALID_TRANSITION')
    goal.phase = 'active'
    goal.blockedReason = undefined
    goal.revision += 1
    goal.updatedAt = Date.now()
    this.#setActivation('armed')
    this.#change('resume')
    return this.#view(goal) as GoalView
  }

  edit(agent: Agent, ref: GoalRef, request: { maxGoalRounds?: number }): GoalView {
    this.#assertAgent(agent)
    this.calls.push('edit')
    this.#editCalls += 1
    if (this.failEditAttempts > 0 && this.#editCalls > this.failEditAfter) {
      this.failEditAttempts -= 1
      if (this.goal !== undefined) this.goal.revision += 1
      throw goalError('GOAL_STALE_REVISION')
    }
    if (this.staleNext === 'edit') {
      this.staleNext = undefined
      if (this.goal !== undefined) {
        this.goal.revision += 1
        if (this.staleEditRaiseCap > 0) {
          this.goal.maxGoalRounds = this.staleEditRaiseCap
          this.staleEditRaiseCap = 0
        }
      }
      throw goalError('GOAL_STALE_REVISION')
    }
    this.#check(ref)
    const goal = this.goal
    if (goal === undefined) throw goalError('GOAL_NOT_FOUND')
    goal.maxGoalRounds = request.maxGoalRounds ?? goal.maxGoalRounds
    goal.revision += 1
    goal.updatedAt = Date.now()
    this.#change('edit')
    return this.#view(goal) as GoalView
  }

  block(agent: Agent, ref: GoalRef, reason: GoalBlockReason): GoalView {
    this.#assertAgent(agent)
    this.calls.push('block')
    this.#check(ref)
    const goal = this.goal
    if (goal === undefined) throw goalError('GOAL_NOT_FOUND')
    if (goal.phase !== 'active') throw goalError('GOAL_INVALID_TRANSITION')
    goal.phase = 'blocked'
    goal.blockedReason = { code: reason.code, message: reason.message }
    goal.revision += 1
    goal.updatedAt = Date.now()
    this.#setActivation('disarmed')
    this.#change('block')
    return this.#view(goal) as GoalView
  }

  pause(agent: Agent, ref: GoalRef): GoalView {
    this.#assertAgent(agent)
    this.calls.push('pause')
    this.#check(ref)
    const goal = this.goal
    if (goal === undefined) throw goalError('GOAL_NOT_FOUND')
    if (goal.phase !== 'active') throw goalError('GOAL_INVALID_TRANSITION')
    goal.phase = 'paused'
    goal.revision += 1
    goal.updatedAt = Date.now()
    this.#setActivation('disarmed')
    this.#change('pause')
    return this.#view(goal) as GoalView
  }

  complete(agent: Agent, ref: GoalRef): GoalView {
    this.#assertAgent(agent)
    this.calls.push('complete')
    this.#check(ref)
    const goal = this.goal
    if (goal === undefined) throw goalError('GOAL_NOT_FOUND')
    if (goal.phase === 'complete') throw goalError('GOAL_INVALID_TRANSITION')
    goal.phase = 'complete'
    goal.revision += 1
    goal.updatedAt = Date.now()
    this.#setActivation('disarmed')
    this.#change('complete')
    return this.#view(goal) as GoalView
  }

  clear(agent: Agent, ref: GoalRef): GoalRef {
    this.#assertAgent(agent)
    this.calls.push('clear')
    this.#check(ref)
    const goal = this.goal
    if (goal === undefined) throw goalError('GOAL_NOT_FOUND')
    const cleared: GoalRef = { id: goal.id as GoalView['id'], revision: goal.revision + 1 }
    this.goal = undefined
    this.#ctx.emit('goal/changed', {
      agent: this.#agent,
      change: { operation: 'clear', ref: cleared },
    } as never)
    this.#ctx.emit('goal/activation-changed', { sessionId: this.#agent.id } as never)
    return cleared
  }
}

export function makeGoal(overrides: Partial<FakeGoal> = {}): FakeGoal {
  return {
    id: `goal-${randomUUID()}`,
    revision: 1,
    objective: 'Ship the migration.',
    phase: 'active',
    maxGoalRounds: 256,
    roundsStarted: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    activation: 'armed',
    ...overrides,
  }
}

export interface Harness {
  readonly ctx: Context
  readonly agent: Agent
  readonly session: Session
  readonly goals: FakeGoals
  readonly injected: UserMessage[]
  readonly followups: UserMessage[]
  readonly steers: UserMessage[]
  readonly mountedAt: number
  readonly workspace: string
  emitSession(event: unknown): void
  emitStatus(status: 'idle' | 'running'): void
  emitError(): void
  executeCheckpoint(
    args: Record<string, unknown>,
    options?: { turn?: number },
  ): Promise<{ callId: string; text: string }>
  questionGate(
    args: Record<string, unknown>,
    result: Record<string, unknown>,
    callId?: string,
  ): Promise<{ decision: unknown; callId: string; allowed: boolean }>
  flush(): Promise<void>
}

export interface HarnessOptions {
  readonly config?: Config
  /** Treat the session as restored: its creation time precedes the mount. */
  readonly restart?: boolean
  /** Created before mount and returned by agents.list() during apply. */
  readonly existing?: boolean
  readonly initialGoal?: Partial<FakeGoal>
  readonly header?: Record<string, unknown>
  readonly throwOnInject?: boolean
  /** Omit the session creation time to exercise the first-observation fallback. */
  readonly missingCreatedAt?: boolean
  /** The workspace directory; a fresh temp directory by default. */
  readonly workspace?: string
  /** Reuse one session identity, as a restart over the same session does. */
  readonly sessionId?: string
  /** Seed the restored session log before the supervisor observes it. */
  readonly events?: readonly unknown[]
  /** Seed the versioned known-clear record before the first observation. */
  readonly knownClear?: boolean
  /** Seed durable consumed-resume counters before the first observation. */
  readonly consumed?: { readonly resumes: number; readonly extensions?: Record<string, number> }
  /** A fake compaction service; absent means compaction is unavailable. */
  readonly compaction?: {
    compactNow(agent: unknown, signal: AbortSignal): Promise<unknown>
  }
  /** Provide a subagent service, as the question review requires. */
  readonly subagents?: boolean
  /** A mutable effective working directory service, distinct from the header cwd. */
  readonly workingDirectory?: { get(session: unknown): string }
  /** A fake question reviewer that returns this verdict text. */
  readonly reviewVerdict?: string
  /** Keep the fake reviewer's result pending until this promise settles. */
  readonly reviewHold?: Promise<void>
  /** Shape the fake reviewer provider's capabilities. */
  readonly reviewProvider?: {
    readonly agentPreset?: boolean
    readonly inheritsParentContext?: boolean
  }
  /** Preset ids the fake agent-preset roster exposes. */
  readonly presets?: readonly string[]
}

export async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve()
}

export function createHarness(options: HarnessOptions = {}): Harness {
  const ctx = new Context()
  CREATED_CONTEXTS.push(ctx)
  const sessionId = options.sessionId ?? `session-${randomUUID()}`
  const workspace = options.workspace ?? mkdtempSync(join(tmpdir(), 'dsh-goal-continuity-'))
  // The supervisor and the checkpoint gate read the committed log; the harness
  // keeps every emitted event so those reads see the history the host would.
  const events: unknown[] = []
  let eventSeq = 0
  const session = {
    id: sessionId,
    header: {
      version: 1,
      id: sessionId,
      createdAt: Date.now(),
      isSeeded: false,
      cwd: workspace,
      ...options.header,
    },
    snapshotEvents: () => events,
  } as unknown as Session
  const stateDirectory = goalContinuityStateDirectory(workspace, sessionId)
  const writeState = (name: string, value: unknown): void => {
    mkdirSync(stateDirectory, { recursive: true })
    writeFileSync(join(stateDirectory, name), `${JSON.stringify(value)}\n`, 'utf8')
  }
  if (options.knownClear === true) writeState('known-clear.json', { version: 1, at: 'seeded' })
  if (options.consumed !== undefined) {
    writeState('consumed.json', {
      version: 1,
      resumes: options.consumed.resumes,
      extensions: options.consumed.extensions ?? {},
    })
  }
  const injected: UserMessage[] = []
  const followups: UserMessage[] = []
  const steers: UserMessage[] = []
  const agent = {
    id: sessionId,
    session,
    status: 'idle',
    inject(message: UserMessage): void {
      if (options.throwOnInject === true) throw new Error('agent disposed')
      injected.push(message)
    },
    followup(message: UserMessage): void {
      followups.push(message)
    },
    steer(message: UserMessage): void {
      steers.push(message)
    },
  } as unknown as Agent
  const goals = new FakeGoals(ctx, agent)
  let publishingTurnEnd = 0
  goals.assertCreateAllowed = () => {
    if (publishingTurnEnd > 0) {
      throw new Error('goal/change cannot be appended during turn/end publication')
    }
  }
  if (options.initialGoal !== undefined) goals.goal = makeGoal(options.initialGoal)
  const existing = options.existing ?? false
  let published = existing
  const agents = new Map<string, Agent>([[sessionId, agent]])
  ctx.provide('agents', {
    list: () => (published ? [agent] : []),
    get: (id: string) => agents.get(id),
  } as never)
  ctx.provide('goals', goals as never)
  const toolDefinitions = new Map<string, unknown>()
  ctx.provide('tools', {
    register: (definition: { name: string }) => {
      toolDefinitions.set(definition.name, definition)
      return () => undefined
    },
    get: (name: string) => toolDefinitions.get(name),
  } as never)
  if (options.compaction !== undefined) ctx.provide('compaction', options.compaction as never)
  if (options.workingDirectory !== undefined) {
    ctx.provide('workingDirectory', options.workingDirectory as never)
  }
  if (options.reviewVerdict !== undefined) {
    const verdict = options.reviewVerdict
    ctx.provide('subagents', {
      getProvider: (provider: string) =>
        provider === 'spawn'
          ? {
              name: 'spawn',
              capabilities: {
                agentPreset: options.reviewProvider?.agentPreset ?? true,
                agentOptions: false,
              },
              inheritsParentContext: options.reviewProvider?.inheritsParentContext ?? false,
            }
          : undefined,
      startActivation: async () => {
        const result = {
          output: [{ type: 'text' as const, text: verdict }],
          stopReason: 'completed' as const,
        }
        return {
          childId: 'reviewer',
          result:
            options.reviewHold === undefined
              ? Promise.resolve(result)
              : options.reviewHold.then(() => result),
          dispose: async () => undefined,
        }
      },
    } as never)
    ctx.provide('agentPresets', {
      remoteExportList: async () => ({
        presets: (options.presets ?? ['goal-reviewer']).map((id) => ({ id })),
      }),
    } as never)
  } else if (options.subagents === true) ctx.provide('subagents', {} as never)
  const mountedAt = Date.now()
  if (options.events !== undefined) events.push(...options.events)
  apply(ctx, options.config)
  if (!existing) {
    const header = session.header as { createdAt?: number }
    if (options.missingCreatedAt === true) header.createdAt = undefined
    else header.createdAt = options.restart === true ? mountedAt - 1000 : mountedAt + 1000
    ctx.emit('agent/created', { agent, source: options.restart === true ? 'resume' : 'startup' })
    published = true
  }
  const emitSession = (event: unknown): void => {
    eventSeq += 1
    const stored =
      typeof event === 'object' && event !== null && !Array.isArray(event)
        ? { ...(event as Record<string, unknown>), seq: eventSeq }
        : event
    events.push(stored)
    const turnEnd = (stored as { type?: string }).type === 'turn/end'
    if (turnEnd) publishingTurnEnd += 1
    try {
      ctx.emit('session/event', session, stored as SessionEvent)
    } finally {
      if (turnEnd) publishingTurnEnd -= 1
    }
  }
  let checkpointCallSeq = 0
  let questionCallSeq = 0
  const executeCheckpoint = async (
    args: Record<string, unknown>,
    options: { turn?: number } = {},
  ): Promise<{ callId: string; text: string }> => {
    const definition = toolDefinitions.get('work_checkpoint') as
      | {
          execute(value: unknown, exec: unknown): Promise<unknown>
        }
      | undefined
    if (definition === undefined) throw new Error('the checkpoint tool is not registered')
    const callId = `call-cp-${++checkpointCallSeq}`
    const turn = options.turn ?? 1
    emitSession({
      type: 'tool/call',
      time: Date.now(),
      data: { turn, step: 1, callId, name: 'work_checkpoint', arguments: JSON.stringify(args) },
    })
    const value = (await definition.execute(args, { agent, callId })) as { text: string }
    emitSession({
      type: 'tool/result',
      time: Date.now(),
      data: {
        turn,
        step: 1,
        message: {
          role: 'tool',
          source: { kind: 'tool', callId },
          toolCallId: callId,
          content: [{ type: 'text', text: value.text }],
          isError: false,
        },
      },
    })
    return { callId, text: value.text }
  }
  const questionGate = async (
    args: Record<string, unknown>,
    result: Record<string, unknown>,
    callId = `call-q-${++questionCallSeq}`,
  ): Promise<{ decision: unknown; callId: string; allowed: boolean }> => {
    const next = vi.fn(async () => ({ kind: 'allow' }))
    const waterfall = ctx.waterfall as unknown as (
      name: string,
      exec: unknown,
      next: unknown,
    ) => Promise<unknown>
    const decision = await waterfall(
      'tools/pre-execute',
      {
        agent,
        name: 'ask_user_question',
        arguments: args,
        signal: new AbortController().signal,
        callId,
        rootCallId: callId,
      },
      next,
    )
    const allowed = (decision as { kind?: string }).kind !== 'deny'
    if (allowed) {
      // The real executor stamps the open turn; the harness has no driver, so it
      // reads the latest seeded turn/start.
      let turn = 1
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index] as { type?: string; data?: { turn?: unknown } }
        if (event.type === 'turn/start' && typeof event.data?.turn === 'number') {
          turn = event.data.turn
          break
        }
      }
      const payload =
        result.pending === true && result.callId === undefined ? { ...result, callId } : result
      emitSession({
        type: 'tool/call',
        time: Date.now(),
        data: {
          turn,
          step: 1,
          callId,
          name: 'ask_user_question',
          arguments: JSON.stringify(args),
        },
      })
      emitSession({
        type: 'tool/result',
        time: Date.now(),
        data: {
          turn,
          step: 1,
          message: {
            role: 'tool',
            source: { kind: 'tool', callId },
            toolCallId: callId,
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            isError: false,
          },
        },
      })
    }
    return { decision, callId, allowed }
  }
  return {
    ctx,
    agent,
    session,
    goals,
    injected,
    followups,
    steers,
    mountedAt,
    workspace,
    emitSession,
    emitStatus(status: 'idle' | 'running'): void {
      ;(agent as { status: string }).status = status
      ctx.emit('agent/status', { agent, status } as never)
    },
    emitError(): void {
      ctx.emit('agent/error', { agent, turn: 1, step: 1, error: new Error('boom') } as never)
    },
    executeCheckpoint,
    questionGate,
    flush,
  }
}

export function setGoal(harness: Harness, overrides: Partial<FakeGoal> = {}): FakeGoal {
  const goal = makeGoal(overrides)
  harness.goals.goal = goal
  return goal
}

export function turnStart(harness: Harness, turn = 1): void {
  harness.emitSession({ type: 'turn/start', seq: 1, time: Date.now(), data: { turn } })
}

export function goalMessage(harness: Harness, goal: FakeGoal, round = 1): void {
  harness.emitSession({
    type: 'user/message',
    seq: 1,
    time: Date.now(),
    data: {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: '<goal_round />' }],
      source: { kind: 'goal', goalId: goal.id, revision: goal.revision, round },
    },
  })
}

/** A late answer to a timed question: a user message whose source names the answered call. */
export function lateAnswer(harness: Harness, callId = 'call-pending', text = 'the answer'): void {
  harness.emitSession({
    type: 'user/message',
    seq: 1,
    time: Date.now(),
    data: {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'user-question-reply', callId, outcome: 'answered' },
    },
  } as never)
}
export function directMessage(harness: Harness): void {
  directMessageText(harness, 'keep going')
}

export function directMessageText(harness: Harness, text: string): void {
  harness.emitSession({
    type: 'user/message',
    seq: 1,
    time: Date.now(),
    data: {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'user' },
    },
  })
}

export function turnEnd(harness: Harness, reason: Record<string, unknown>, turn = 1): void {
  harness.emitSession({
    type: 'turn/end',
    seq: 1,
    time: Date.now(),
    data: { turn, reason },
  })
}

/** Simulate the driver's turn/end reaction for a non-goal aborted turn. */
export function driverDisarm(harness: Harness): void {
  harness.goals.disarm(harness.agent)
}

/** Simulate the driver's idle settlement for a cancelled goal round. */
export function driverPauseCancelledRound(harness: Harness): void {
  const goal = harness.goals.goal
  if (goal !== undefined && goal.phase === 'active' && goal.activation === 'armed') {
    harness.goals.pause(harness.agent, { id: goal.id as GoalView['id'], revision: goal.revision })
  }
}

export function noticeText(message: UserMessage): string {
  return message.content.map((block) => (block.type === 'text' ? block.text : '')).join('')
}

export function countCalls(harness: Harness, name: string): number {
  return harness.goals.calls.filter((call) => call === name).length
}

/** Append one tool call and its result to the session log; returns the call id. */
export function toolCall(
  harness: Harness,
  name: string,
  args: Record<string, unknown>,
  options: { isError?: boolean; turn?: number; result?: string; callId?: string } = {},
): string {
  const callId = options.callId ?? `call-${randomUUID()}`
  let resultText = options.result
  if (name === 'ask_user_question' && resultText !== undefined) {
    try {
      const value: unknown = JSON.parse(resultText)
      if (
        typeof value === 'object' &&
        value !== null &&
        (value as { pending?: unknown }).pending === true &&
        (value as { callId?: unknown }).callId === undefined
      ) {
        resultText = JSON.stringify({ ...(value as Record<string, unknown>), callId })
      }
    } catch {
      // A non-JSON ask result is emitted unchanged.
    }
  }
  const turn = options.turn ?? 1
  harness.emitSession({
    type: 'tool/call',
    seq: 1,
    time: Date.now(),
    data: { turn, step: 1, callId, name, arguments: JSON.stringify(args) },
  })
  harness.emitSession({
    type: 'tool/result',
    seq: 1,
    time: Date.now(),
    data: {
      turn,
      step: 1,
      message: {
        role: 'tool',
        source: { kind: 'tool', callId },
        toolCallId: callId,
        content: [
          {
            type: 'text',
            text: options.isError === true ? 'failed' : (resultText ?? 'ok'),
          },
        ],
        isError: options.isError === true,
      },
    },
  })
  return callId
}

/** Append one `todo_write` snapshot event. */
export function todoWrite(
  harness: Harness,
  todos: readonly { content: string; status: 'pending' | 'in_progress' | 'completed' }[],
  turn = 1,
): void {
  harness.emitSession({
    type: 'todo/write',
    seq: 1,
    time: Date.now(),
    data: { turn, todos },
  })
}

/** Append one timed `ask_user_question` call and its structured result. */
export function askCall(
  harness: Harness,
  args: Record<string, unknown>,
  result: Record<string, unknown>,
  options: { isError?: boolean; turn?: number } = {},
): string {
  const callId = `call-${randomUUID()}`
  const payload =
    result.pending === true && result.callId === undefined ? { ...result, callId } : result
  return toolCall(harness, 'ask_user_question', args, {
    ...options,
    callId,
    result: JSON.stringify(payload),
  })
}

/** Append one work checkpoint call; arguments stay raw so a test can send junk. */
export function checkpointCall(
  harness: Harness,
  args: Record<string, unknown> | string,
  options: { isError?: boolean; turn?: number } = {},
): void {
  const callId = `call-${randomUUID()}`
  const turn = options.turn ?? 1
  // A successful call persists a receipt whose digest the supervisor recomputes.
  let resultText = options.isError === true ? 'failed' : 'recorded'
  let record: Record<string, unknown> | undefined
  if (options.isError !== true && typeof args === 'object' && args !== null) {
    try {
      const decisions = Array.isArray(args.decisions) ? args.decisions : []
      const assumed = decisions.some(
        (decision) =>
          typeof decision === 'object' &&
          decision !== null &&
          (decision as { kind?: unknown }).kind === 'assumed',
      )
      const goal = harness.goals.goal
      const epoch =
        assumed && goal !== undefined
          ? {
              goalId: goal.id,
              objectiveDigest: createHash('sha256')
                .update(goal.objective)
                .digest('hex')
                .slice(0, 32),
              materialCounter: 0,
            }
          : undefined
      const checkpoint = `checkpoint-${turn}-${callId}`
      const digest = createHash('sha256')
        .update(
          JSON.stringify({
            checkpointId: checkpoint,
            revision: 1,
            decisions,
            ...(epoch === undefined ? {} : { epoch }),
          }),
        )
        .digest('hex')
      resultText = `Decision digest ${digest}; call ${callId}.`
      record = {
        version: 2,
        checkpoint,
        callId,
        digest,
        revision: 1,
        turn,
        outcome: typeof args.outcome === 'string' ? args.outcome : 'continue',
        lanes: Array.isArray(args.lanes) ? args.lanes : [],
        decisions,
        ...(epoch === undefined ? {} : { epoch }),
      }
    } catch {
      // A malformed fixture stays a recorded call without a receipt.
    }
  }
  harness.emitSession({
    type: 'tool/call',
    seq: 1,
    time: Date.now(),
    data: {
      turn,
      step: 1,
      callId,
      name: 'work_checkpoint',
      arguments: typeof args === 'string' ? args : JSON.stringify(args),
    },
  })
  harness.emitSession({
    type: 'tool/result',
    seq: 1,
    time: Date.now(),
    data: {
      turn,
      step: 1,
      message: {
        role: 'tool',
        source: { kind: 'tool', callId },
        toolCallId: callId,
        content: [{ type: 'text', text: resultText }],
        isError: options.isError === true,
      },
    },
  })
  if (record !== undefined) {
    const session = createHash('sha256').update(String(harness.session.id)).digest('hex')
    const directory = join(harness.workspace, '.dsh', 'work-checkpoints', session.slice(0, 16))
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, `${turn}.json`), `${JSON.stringify(record)}\n`, 'utf8')
  }
}
