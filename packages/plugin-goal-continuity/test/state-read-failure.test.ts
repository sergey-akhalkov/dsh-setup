import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { goalContinuityStateDirectory } from '../lib/index.js'
import {
  countCalls,
  createHarness,
  goalMessage,
  type Harness,
  turnEnd,
  turnStart,
} from './harness.js'

/**
 * A safety record that exists but cannot be read must withhold, not read as
 * absent: an EISDIR record path stands in for a locked or transiently
 * unreadable file, and the exhausted counters must never be substituted with
 * zeros.
 */

const COMPLETED = { kind: 'completed' }
const MAX_TOKENS = { kind: 'max-tokens' }

function stateDir(harness: Harness): string {
  return goalContinuityStateDirectory(harness.workspace, harness.agent.session.id)
}

function recordPath(harness: Harness, name: string): string {
  return join(stateDir(harness), name)
}

function writeRecord(harness: Harness, name: string, value: unknown): void {
  mkdirSync(stateDir(harness), { recursive: true })
  writeFileSync(recordPath(harness, name), `${JSON.stringify(value)}\n`, 'utf8')
}

function readRecord(harness: Harness, name: string): unknown {
  return JSON.parse(readFileSync(recordPath(harness, name), 'utf8'))
}

async function settle(harness: Harness): Promise<void> {
  await harness.flush()
  await new Promise((resolve) => setTimeout(resolve, 5))
  await harness.flush()
}

function compactionFake() {
  return { compactNow: vi.fn(async () => ({ compacted: true })) }
}

describe('unreadable safety records', () => {
  it('never zeroes counters left by an unreadable consumed record', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-read-failure-'))
    const sessionId = 'consumed-transient'
    const consumed = join(goalContinuityStateDirectory(workspace, sessionId), 'consumed.json')
    // The mount read fails (EISDIR) and a later read succeeds: the failure must
    // not have substituted zero counters for the durable budget.
    mkdirSync(consumed, { recursive: true })
    const harness = createHarness({
      workspace,
      sessionId,
      knownClear: true,
      config: { maxSessionResumes: 2 },
      initialGoal: { activation: 'disarmed' },
    })
    rmSync(consumed, { recursive: true, force: true })
    writeFileSync(
      consumed,
      `${JSON.stringify({ version: 1, resumes: 2, extensions: {} })}\n`,
      'utf8',
    )
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    turnEnd(harness, COMPLETED)
    harness.emitStatus('idle')
    await settle(harness)
    // The durable budget is exhausted, so no automatic resume is charged.
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readRecord(harness, 'consumed.json')).toMatchObject({ resumes: 2 })
  })

  it('does not charge an extension after an unreadable consumed record', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-read-failure-'))
    const sessionId = 'consumed-extension'
    const consumed = join(goalContinuityStateDirectory(workspace, sessionId), 'consumed.json')
    mkdirSync(consumed, { recursive: true })
    const harness = createHarness({
      workspace,
      sessionId,
      knownClear: true,
      config: { maxSessionResumes: 2 },
      initialGoal: { activation: 'disarmed', roundsStarted: 5, maxGoalRounds: 5 },
    })
    rmSync(consumed, { recursive: true, force: true })
    writeFileSync(
      consumed,
      `${JSON.stringify({ version: 1, resumes: 2, extensions: {} })}\n`,
      'utf8',
    )
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    turnEnd(harness, COMPLETED)
    harness.emitStatus('idle')
    await settle(harness)
    // The held counters must not be overwritten by a zero-based extension charge.
    expect(countCalls(harness, 'edit')).toBe(0)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readRecord(harness, 'consumed.json')).toMatchObject({ resumes: 2, extensions: {} })
  })

  it('withholds an exhausted budget when consumed.json is unreadable at mount', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dsh-goal-read-failure-'))
    const sessionId = 'consumed-unreadable'
    const consumed = join(goalContinuityStateDirectory(workspace, sessionId), 'consumed.json')
    mkdirSync(consumed, { recursive: true })
    const harness = createHarness({
      workspace,
      sessionId,
      restart: true,
      knownClear: true,
      config: { maxSessionResumes: 2 },
      initialGoal: { activation: 'disarmed', roundsStarted: 2 },
    })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'fault' })
    // The unreadable record is preserved instead of being replaced with zeros.
    expect(statSync(consumed).isDirectory()).toBe(true)
  })

  it('keeps the done-plan veto while a safety record is unreadable', async () => {
    const compaction = compactionFake()
    const harness = createHarness({
      compaction,
      knownClear: true,
      initialGoal: { activation: 'disarmed', roundsStarted: 2 },
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    // The done plan is durable and valid; a different record is unreadable.
    writeRecord(harness, 'withholding.json', {
      version: 1,
      reason: 'done',
      detail: 'the plan declared done',
      goalId: goal.id,
      at: 'now',
    })
    mkdirSync(recordPath(harness, 'operation.json'), { recursive: true })
    turnStart(harness)
    goalMessage(harness, goal, 1)
    turnEnd(harness, MAX_TOKENS)
    harness.emitStatus('idle')
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(compaction.compactNow).not.toHaveBeenCalled()
    // The valid done veto survives; the fault names the unreadable record instead.
    expect(readRecord(harness, 'withholding.json')).toMatchObject({
      reason: 'done',
      detail: 'the plan declared done',
    })
    expect(harness.goals.goal?.blockedReason?.message).toContain('is unreadable')
    expect(statSync(recordPath(harness, 'operation.json')).isDirectory()).toBe(true)
  })

  it('does not extend or resume a round-limit restart while recovery.json is unreadable', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: {
        id: 'goal-round-limit-read',
        revision: 2,
        phase: 'blocked',
        activation: 'disarmed',
        blockedReason: { code: 'round-limit', message: 'round cap' },
        roundsStarted: 5,
        maxGoalRounds: 5,
      },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: COMPLETED }, seq: 2 },
      ],
    })
    // The record becomes unreadable after the mount read, before the deferred
    // restart reconciliation that would otherwise extend the cap and resume.
    mkdirSync(recordPath(harness, 'recovery.json'), { recursive: true })
    await settle(harness)
    expect(countCalls(harness, 'edit')).toBe(0)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(statSync(recordPath(harness, 'recovery.json')).isDirectory()).toBe(true)
  })

  it('blocks an armed restart when recovery.json is unreadable', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      initialGoal: { id: 'goal-armed-read', revision: 2, activation: 'armed', roundsStarted: 2 },
      events: [
        { type: 'turn/start', data: { turn: 1 }, seq: 1 },
        { type: 'turn/end', data: { turn: 1, reason: COMPLETED }, seq: 2 },
      ],
    })
    mkdirSync(recordPath(harness, 'recovery.json'), { recursive: true })
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(harness.goals.goal?.blockedReason?.message).toContain('could not be read')
    expect(statSync(recordPath(harness, 'recovery.json')).isDirectory()).toBe(true)
  })
})
