import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { goalContinuityStateDirectory } from '../lib/index.js'
import {
  checkpointCall,
  countCalls,
  createHarness,
  directMessage,
  type FakeGoal,
  goalMessage,
  type Harness,
  type HarnessOptions,
  lateAnswer,
  turnEnd,
  turnStart,
} from './harness.js'

/**
 * The restartHold lifecycle: a failed counter write is its own hold. It survives
 * user events, and only a later idle retry that lands the write releases it.
 */

const GOAL_ID = 'goal-counter-hold'
const WATCHDOG = { watchdogSeconds: 5, watchdogGraceSeconds: 0 } as const

interface CounterFailure {
  readonly harness: Harness
  readonly directory: string
  readonly consumed: string
}

interface FailureOptions {
  readonly compaction?: NonNullable<HarnessOptions['compaction']>
  /** Journal fields to override (defaults to one paid resume at revision 1). */
  readonly operation?: Record<string, unknown>
  readonly initialGoal?: Partial<FakeGoal>
  /** Seed one open recovery claim before the mount. */
  readonly claim?: Record<string, unknown>
  /** Leave the counter record writable, so a covered charge can be persisted. */
  readonly writable?: boolean
  readonly maxSessionResumes?: number
}

/** Block only the counter rewrite: reads keep working so restoreConsumed reconciles. */
function blockCounterWrite(directory: string, consumed: string): void {
  // Windows refuses the rename over a read-only target; POSIX refuses the temp
  // write inside a read-only directory while reads still succeed.
  if (process.platform === 'win32') chmodSync(consumed, 0o444)
  else chmodSync(directory, 0o555)
}

function allowCounterWrites(failure: CounterFailure): void {
  if (process.platform === 'win32') chmodSync(failure.consumed, 0o666)
  else chmodSync(failure.directory, 0o755)
}

/** A restored disarmed goal whose paid resume journal cannot be reconciled onto disk. */
function failedCounterWrite(options: FailureOptions = {}): CounterFailure {
  const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-counter-hold-'))
  const sessionId = 'session-counter-hold'
  const directory = goalContinuityStateDirectory(workspace, sessionId)
  mkdirSync(directory, { recursive: true })
  const write = (name: string, value: unknown): void => {
    writeFileSync(join(directory, name), `${JSON.stringify(value)}\n`, 'utf8')
  }
  write('known-clear.json', { version: 1, at: 'seeded' })
  write('consumed.json', { version: 1, resumes: 0, extensions: {} })
  write('operation.json', {
    version: 1,
    kind: 'resume',
    goalId: GOAL_ID,
    revision: 1,
    resumes: 1,
    extensions: {},
    ...options.operation,
  })
  if (options.claim !== undefined) {
    write('recovery.json', {
      version: 1,
      goalId: GOAL_ID,
      revision: 1,
      turn: 1,
      cause: 'agent-error',
      phase: 'claimed',
      at: 'seeded',
      ...options.claim,
    })
  }
  const consumed = join(directory, 'consumed.json')
  if (options.writable !== true) blockCounterWrite(directory, consumed)
  const harness = createHarness({
    workspace,
    sessionId,
    restart: true,
    config: { maxSessionResumes: options.maxSessionResumes ?? 1, ...WATCHDOG },
    ...(options.compaction === undefined ? {} : { compaction: options.compaction }),
    initialGoal: {
      id: GOAL_ID,
      revision: 1,
      activation: 'disarmed',
      roundsStarted: 2,
      ...options.initialGoal,
    },
  })
  return { harness, directory, consumed }
}

function readRecord(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
}

function exists(path: string): boolean {
  try {
    readFileSync(path)
    return true
  } catch {
    return false
  }
}

describe('restart hold lifecycle', () => {
  it('keeps a failed counter write held across a question reply and a direct message', async () => {
    vi.useFakeTimers()
    const failure = failedCounterWrite()
    try {
      await failure.harness.flush()
      await vi.advanceTimersByTimeAsync(6_000)
      expect(countCalls(failure.harness, 'resume')).toBe(0)

      // Neither a question reply nor a direct message may release this hold.
      lateAnswer(failure.harness, 'call-unrelated', 'keep going')
      directMessage(failure.harness)
      await vi.advanceTimersByTimeAsync(6_000)
      await failure.harness.flush()

      expect(countCalls(failure.harness, 'resume')).toBe(0)
      expect(readRecord(failure.consumed)).toMatchObject({ resumes: 0 })
      expect(exists(join(failure.directory, 'operation.json'))).toBe(true)
    } finally {
      allowCounterWrites(failure)
      vi.useRealTimers()
    }
  })

  it('retries the counter write on a later idle and resumes exactly once', async () => {
    vi.useFakeTimers()
    const failure = failedCounterWrite()
    try {
      await failure.harness.flush()
      await vi.advanceTimersByTimeAsync(6_000)
      expect(countCalls(failure.harness, 'resume')).toBe(0)
      expect(readRecord(failure.consumed)).toMatchObject({ resumes: 0 })

      allowCounterWrites(failure)
      await vi.advanceTimersByTimeAsync(6_000)
      await failure.harness.flush()
      expect(countCalls(failure.harness, 'resume')).toBe(1)
      expect(readRecord(failure.consumed)).toMatchObject({ resumes: 1 })
      expect(exists(join(failure.directory, 'operation.json'))).toBe(false)

      // The charged slot is durable, so no later idle spends it again.
      await vi.advanceTimersByTimeAsync(30_000)
      await failure.harness.flush()
      expect(countCalls(failure.harness, 'resume')).toBe(1)
    } finally {
      allowCounterWrites(failure)
      vi.useRealTimers()
    }
  })

  it('issues at most one resume across a second restart', async () => {
    vi.useFakeTimers()
    const failure = failedCounterWrite()
    try {
      await failure.harness.flush()
      await vi.advanceTimersByTimeAsync(6_000)
      allowCounterWrites(failure)
      await vi.advanceTimersByTimeAsync(6_000)
      await failure.harness.flush()
      expect(countCalls(failure.harness, 'resume')).toBe(1)
      const goal = failure.harness.goals.goal
      if (goal === undefined) throw new Error('test goal missing')

      const restarted = createHarness({
        workspace: failure.harness.workspace,
        sessionId: failure.harness.session.id,
        restart: true,
        config: { maxSessionResumes: 1, ...WATCHDOG },
        initialGoal: {
          id: goal.id,
          revision: goal.revision,
          phase: 'active',
          activation: 'disarmed',
          roundsStarted: goal.roundsStarted,
          maxGoalRounds: goal.maxGoalRounds,
        },
      })
      await restarted.flush()
      await vi.advanceTimersByTimeAsync(6_000)
      await restarted.flush()

      expect(countCalls(restarted, 'resume')).toBe(0)
      expect(countCalls(failure.harness, 'resume') + countCalls(restarted, 'resume')).toBe(1)
      expect(readRecord(failure.consumed)).toMatchObject({ resumes: 1 })
    } finally {
      allowCounterWrites(failure)
      vi.useRealTimers()
    }
  })

  it('still releases the restart-policy hold on a direct message', async () => {
    vi.useFakeTimers()
    const harness = createHarness({
      restart: true,
      knownClear: true,
      config: { resumeAfterRestart: false, ...WATCHDOG },
      initialGoal: { activation: 'disarmed' },
    })
    try {
      await harness.flush()
      await vi.advanceTimersByTimeAsync(6_000)
      expect(countCalls(harness, 'resume')).toBe(0)

      directMessage(harness)
      await vi.advanceTimersByTimeAsync(6_000)
      await harness.flush()
      expect(countCalls(harness, 'resume')).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not replay a recovery journal while the counter write fails', async () => {
    const failure = failedCounterWrite({
      compaction: { compactNow: async () => ({ compacted: true }) },
    })
    try {
      await failure.harness.flush()
      failure.harness.emitError()
      await failure.harness.flush()

      expect(countCalls(failure.harness, 'resume')).toBe(0)
      expect(failure.harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
      expect(exists(join(failure.directory, 'operation.json'))).toBe(true)
    } finally {
      allowCounterWrites(failure)
    }
  })

  it('keeps an extension journal until its reconciled charge is durable', async () => {
    vi.useFakeTimers()
    const failure = failedCounterWrite({
      operation: { kind: 'extension', resumes: 0, extensions: { [GOAL_ID]: 1 } },
      initialGoal: { roundsStarted: 5, maxGoalRounds: 5 },
    })
    try {
      await failure.harness.flush()
      await vi.advanceTimersByTimeAsync(6_000)
      await failure.harness.flush()
      // The unpersisted charge keeps both the cap edit and the journal deletion out.
      expect(countCalls(failure.harness, 'edit')).toBe(0)
      expect(countCalls(failure.harness, 'resume')).toBe(0)
      expect(exists(join(failure.directory, 'operation.json'))).toBe(true)

      allowCounterWrites(failure)
      await vi.advanceTimersByTimeAsync(6_000)
      await failure.harness.flush()
      expect(countCalls(failure.harness, 'edit')).toBe(1)
      expect(countCalls(failure.harness, 'resume')).toBe(1)
      expect(readRecord(failure.consumed)).toMatchObject({
        resumes: 1,
        extensions: { [GOAL_ID]: 1 },
      })
      expect(exists(join(failure.directory, 'operation.json'))).toBe(false)
    } finally {
      allowCounterWrites(failure)
      vi.useRealTimers()
    }
  })

  it('re-reads a consumed record that becomes readable instead of writing zeros', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-counter-read-'))
    const sessionId = 'session-counter-read'
    const directory = goalContinuityStateDirectory(workspace, sessionId)
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'known-clear.json'), '{"version":1,"at":"seeded"}\n', 'utf8')
    const consumed = join(directory, 'consumed.json')
    // The mount read fails; the record is repaired before the deferred reconcile.
    mkdirSync(consumed, { recursive: true })
    const harness = createHarness({
      workspace,
      sessionId,
      restart: true,
      config: { maxSessionResumes: 3, ...WATCHDOG },
      initialGoal: { id: GOAL_ID, revision: 1, activation: 'disarmed', roundsStarted: 2 },
    })
    try {
      rmSync(consumed, { recursive: true, force: true })
      writeFileSync(
        consumed,
        `${JSON.stringify({ version: 1, resumes: 1, extensions: {} })}\n`,
        'utf8',
      )
      await harness.flush()
      expect(countCalls(harness, 'resume')).toBe(1)
      // The loaded counter was 1, so the charged resume is 2, never the zero write.
      expect(readRecord(consumed)).toMatchObject({ resumes: 2 })
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  })
})

/**
 * A replaced goal's recovery claim is retired independently of the session
 * ledger. The paid operation journal is the only durable proof that its resume
 * slot is spent, so it may be cleared only once consumed.json includes the
 * charge; a legacy identity-only journal stays ambiguous and is kept too.
 */

const OLD_GOAL = 'goal-old'
const CURRENT_GOAL = 'goal-current'

function replacedClaimFailure(options: FailureOptions = {}): CounterFailure {
  return failedCounterWrite({
    operation: { goalId: OLD_GOAL },
    initialGoal: { id: CURRENT_GOAL, revision: 1 },
    claim: { goalId: OLD_GOAL },
    ...options,
  })
}

describe('replaced recovery claim retirement', () => {
  it('keeps a paid journal until the durable counters can prove the charge', async () => {
    const failure = replacedClaimFailure()
    try {
      await failure.harness.flush()
      // The obsolete claim is retired, but its unproven paid journal survives.
      expect(exists(join(failure.directory, 'recovery.json'))).toBe(false)
      expect(exists(join(failure.directory, 'operation.json'))).toBe(true)
      expect(readRecord(failure.consumed)).toMatchObject({ resumes: 0 })
      expect(countCalls(failure.harness, 'resume')).toBe(0)

      // Once the counters are writable, the second restart applies the kept
      // charge exactly once and does not resume past the one-slot budget.
      allowCounterWrites(failure)
      const restarted = createHarness({
        workspace: failure.harness.workspace,
        sessionId: failure.harness.session.id,
        restart: true,
        config: { maxSessionResumes: 1, ...WATCHDOG },
        initialGoal: { id: CURRENT_GOAL, revision: 1, activation: 'disarmed' },
      })
      await restarted.flush()
      expect(readRecord(failure.consumed)).toMatchObject({ resumes: 1 })
      expect(countCalls(restarted, 'resume')).toBe(0)
      expect(restarted.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
      expect(readRecord(join(failure.directory, 'withholding.json'))).toMatchObject({
        reason: 'budget',
      })
    } finally {
      allowCounterWrites(failure)
    }
  })

  it('keeps a legacy identity-only journal that cannot prove its charge', async () => {
    const failure = replacedClaimFailure({
      operation: { goalId: OLD_GOAL, kind: 'resume', resumes: undefined, extensions: undefined },
      maxSessionResumes: 0,
    })
    try {
      await failure.harness.flush()
      expect(exists(join(failure.directory, 'recovery.json'))).toBe(false)
      expect(exists(join(failure.directory, 'operation.json'))).toBe(true)
    } finally {
      allowCounterWrites(failure)
    }
  })

  it('persists a covered charge, clears its journal, and resumes the replacement', async () => {
    const failure = replacedClaimFailure({ writable: true, maxSessionResumes: 2 })
    try {
      await failure.harness.flush()
      // The one journaled charge landed before retirement, so the journal is
      // covered and cleared; the replacement then spends the second slot.
      expect(exists(join(failure.directory, 'operation.json'))).toBe(false)
      expect(readRecord(failure.consumed)).toMatchObject({ resumes: 2 })
      expect(countCalls(failure.harness, 'resume')).toBe(1)
      expect(failure.harness.goals.goal?.activation).toBe('armed')
    } finally {
      allowCounterWrites(failure)
    }
  })
})

/**
 * An explicit owner resume is a user event: it overrides the restart policy hold
 * so the guard's own follow-up can rearm the goal. The counter-write hold is a
 * separate gate and stays.
 */

const RESET = {
  kind: 'aborted',
  reason: { kind: 'hook', reason: 'loop-guard:reset: repeated reasoning line' },
}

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

/** One successful owner `/goal resume`: the command run, its transition, and its settlement. */
function ownerResume(harness: Harness): void {
  const commandId = 'cmd-resume'
  harness.emitSession({
    type: 'command/run',
    time: Date.now(),
    data: { commandId, name: 'goal', args: ' resume', source: { kind: 'user' } },
  })
  const goal = harness.goals.goal
  if (goal === undefined) throw new Error('test goal missing')
  goal.phase = 'active'
  goal.blockedReason = undefined
  goal.activation = 'armed'
  goal.revision += 1
  goal.updatedAt = Date.now()
  harness.emitSession({
    type: 'goal/change',
    time: Date.now(),
    data: {
      kind: 'goal/change',
      version: 1,
      operation: 'resume',
      goal: {
        id: goal.id,
        revision: goal.revision,
        objective: goal.objective,
        phase: 'active',
        maxGoalRounds: goal.maxGoalRounds,
      },
      roundsStarted: goal.roundsStarted,
      createdAt: goal.createdAt,
      updatedAt: goal.updatedAt,
    },
  })
  harness.emitSession({
    type: 'command/done',
    time: Date.now(),
    data: { commandId, kind: 'success' },
  })
}

/** One goal round ended by a loop-guard reset, handing recovery to its follow-up. */
function resetRound(harness: Harness, turn: number): void {
  const goal = harness.goals.goal
  if (goal === undefined) throw new Error('test goal missing')
  turnStart(harness, turn)
  goalMessage(harness, goal, 1)
  turnEnd(harness, RESET, turn)
}

/** The guard's follow-up turn with one resumable continue checkpoint. */
function continueFollowup(harness: Harness, turn: number): void {
  const goal = harness.goals.goal
  if (goal === undefined) throw new Error('test goal missing')
  turnStart(harness, turn)
  goalMessage(harness, goal, 2)
  checkpointCall(harness, CONTINUE_PLAN, { turn })
  turnEnd(harness, { kind: 'completed' }, turn)
}

describe('restart policy hold and explicit owner resume', () => {
  function policyHoldHarness(): Harness {
    return createHarness({
      restart: true,
      knownClear: true,
      config: { resumeAfterRestart: false, maxSessionResumes: 2, ...WATCHDOG },
      initialGoal: { activation: 'disarmed' },
    })
  }

  it('rearms after a successful owner resume on a guard follow-up', async () => {
    vi.useFakeTimers()
    const harness = policyHoldHarness()
    try {
      await harness.flush()
      await vi.advanceTimersByTimeAsync(6_000)
      expect(countCalls(harness, 'resume')).toBe(0)

      ownerResume(harness)
      await harness.flush()
      // The owner's own resume is not the supervisor's automatic one.
      expect(countCalls(harness, 'resume')).toBe(0)

      resetRound(harness, 2)
      await harness.flush()
      expect(harness.goals.goal?.activation).toBe('disarmed')

      continueFollowup(harness, 3)
      await harness.flush()
      expect(countCalls(harness, 'resume')).toBe(1)
      expect(harness.goals.goal?.activation).toBe('armed')

      // The rearmed goal is not resumed a second time by the idle watchdog.
      await vi.advanceTimersByTimeAsync(30_000)
      await harness.flush()
      expect(countCalls(harness, 'resume')).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stays withheld on a counter hold and never touches its counters', async () => {
    vi.useFakeTimers()
    const failure = failedCounterWrite()
    try {
      await failure.harness.flush()
      await vi.advanceTimersByTimeAsync(6_000)
      expect(countCalls(failure.harness, 'resume')).toBe(0)

      ownerResume(failure.harness)
      await failure.harness.flush()

      resetRound(failure.harness, 2)
      await failure.harness.flush()
      continueFollowup(failure.harness, 3)
      await failure.harness.flush()

      expect(countCalls(failure.harness, 'resume')).toBe(0)
      expect(failure.harness.goals.goal?.phase).toBe('active')
      expect(failure.harness.goals.goal?.activation).toBe('disarmed')
      // Neither hold rewrote the counters or the paid resume journal.
      expect(readRecord(failure.consumed)).toMatchObject({ resumes: 0 })
      expect(exists(join(failure.directory, 'operation.json'))).toBe(true)
    } finally {
      allowCounterWrites(failure)
      vi.useRealTimers()
    }
  })

  it('keeps the policy hold when the owner never resumed', async () => {
    vi.useFakeTimers()
    const harness = policyHoldHarness()
    try {
      await harness.flush()
      await vi.advanceTimersByTimeAsync(6_000)
      expect(countCalls(harness, 'resume')).toBe(0)

      resetRound(harness, 2)
      await harness.flush()
      continueFollowup(harness, 3)
      await harness.flush()

      expect(countCalls(harness, 'resume')).toBe(0)
      expect(harness.goals.goal?.activation).toBe('disarmed')
    } finally {
      vi.useRealTimers()
    }
  })
})
