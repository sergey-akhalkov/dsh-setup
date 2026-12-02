import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { goalContinuityStateDirectory } from '../lib/index.js'
import {
  askCall,
  checkpointCall,
  countCalls,
  createHarness,
  directMessage,
  directMessageText,
  goalMessage,
  type Harness,
  lateAnswer,
  noticeText,
  setGoal,
  todoWrite,
  toolCall,
  turnEnd,
  turnStart,
} from './harness.js'

const COMPLETED = { kind: 'completed' }
const USER_ABORT = { kind: 'aborted', reason: { kind: 'user' } }
const RESET = {
  kind: 'aborted',
  reason: { kind: 'hook', reason: 'loop-guard:reset: repeated line' },
}

const CONTINUE_CHECKPOINT = {
  outcome: 'continue',
  verified: ['still working'],
  lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
  bottleneck: {
    id: 'next-step',
    owner: 'lead',
    action: 'lead_action',
    blockingLanes: [],
    targets: ['src/a.ts'],
  },
  next: 'write the next step',
}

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

function writeCall(harness: Harness, path: string, turn = 1): void {
  toolCall(harness, 'write', { file_path: path, content: 'x' }, { turn })
}

function readCalls(harness: Harness, count: number, turn = 1): void {
  for (let index = 0; index < count; index += 1) {
    toolCall(harness, 'read', { file_path: 'README.md' }, { turn })
  }
}

/** A completed direct turn with no goal. */
async function completedTurn(
  harness: Harness,
  body: (turn: number) => void,
  turn = 1,
): Promise<void> {
  turnStart(harness, turn)
  directMessage(harness)
  body(turn)
  turnEnd(harness, COMPLETED, turn)
  harness.emitStatus('idle')
  await harness.flush()
}

describe('local autonomy state', () => {
  it('writes and reads each durable record under the untracked local state', () => {
    const harness = createHarness({ knownClear: true })
    writeRecord(harness, 'stop-marker.json', {
      version: 1,
      goalId: 'goal-1',
      revision: 2,
      seq: 3,
      at: 'now',
    })
    writeRecord(harness, 'withholding.json', {
      version: 1,
      reason: 'pending-decision',
      detail: 'waiting',
      at: 'now',
    })
    writeRecord(harness, 'consumed.json', { version: 1, resumes: 2, extensions: { 'goal-1': 1 } })
    writeRecord(harness, 'status.json', {
      version: 1,
      entries: [{ at: 'now', text: 'status: testing' }],
    })

    expect(readRecord(harness, 'stop-marker.json')).toMatchObject({ revision: 2, seq: 3 })
    expect(readRecord(harness, 'withholding.json')).toMatchObject({
      reason: 'pending-decision',
    })
    expect(readRecord(harness, 'consumed.json')).toMatchObject({ resumes: 2 })
    expect(readRecord(harness, 'known-clear.json')).toMatchObject({ version: 1 })
    expect(readRecord(harness, 'status.json')).toMatchObject({ version: 1 })

    // Every record is local Harness state under the ignored `.dsh/` root.
    const recordNames = [
      'status.json',
      'stop-marker.json',
      'withholding.json',
      'consumed.json',
      'known-clear.json',
    ]
    for (const name of recordNames) {
      const path = join(stateDir(harness), name)
      expect(path.startsWith(join(harness.workspace, '.dsh', 'goal-continuity'))).toBe(true)
    }
    expect(readdirSync(stateDir(harness)).filter((name) => name.endsWith('.tmp'))).toEqual([])

    // Query the project checkout's effective ignore rules and index (read-only).
    const project = process.cwd()
    for (const name of recordNames) {
      const path = `.dsh/goal-continuity/state/example/${name}`
      // check-ignore exits non-zero and throws when the path is not ignored.
      execFileSync('git', ['check-ignore', '-q', '--', path], {
        cwd: project,
        stdio: 'ignore',
      })
    }
    expect(
      execFileSync('git', ['ls-files', '--', '.dsh'], {
        cwd: project,
        encoding: 'utf8',
      }).trim(),
    ).toBe('')
  })

  it('survives a failed record write without failing the turn', async () => {
    const harness = createHarness({ knownClear: true })
    // A directory where the marker file belongs makes the atomic rename fail.
    mkdirSync(join(stateDir(harness), 'stop-marker.json'), { recursive: true })
    setGoal(harness, { activation: 'armed' })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    turnEnd(harness, USER_ABORT)
    harness.emitStatus('idle')
    await harness.flush()

    // The failed marker invalidates known-clear and writes a fault withholding.
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'fault' })
    let known: unknown
    try {
      known = readRecord(harness, 'known-clear.json')
    } catch {
      known = undefined
    }
    expect(known).toBeUndefined()
    expect(harness.goals.goal?.phase).toBe('active')

    // A retry must not leave a complete marker copy behind; every failed atomic
    // replacement removes its temporary file.
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    turnEnd(harness, USER_ABORT, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(readdirSync(stateDir(harness)).filter((name) => name.endsWith('.tmp'))).toEqual([])
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'fault' })
  })

  it('keeps a goal disarmed when a done withholding write fails across a restart', async () => {
    const first = createHarness({ sessionId: 'restart-done-withholding' })
    await first.flush()
    // A directory where the withholding file belongs forces the atomic replace to fail.
    mkdirSync(join(stateDir(first), 'withholding.json'), { recursive: true })
    setGoal(first, { activation: 'disarmed' })
    const goal = first.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(first)
    goalMessage(first, goal, 1)
    checkpointCall(first, { outcome: 'done', next: 'nothing left' })
    turnEnd(first, COMPLETED)
    first.emitStatus('idle')
    await first.flush()

    // The failed withholding must remove known-clear so the restart table withholds.
    let known: unknown
    try {
      known = readRecord(first, 'known-clear.json')
    } catch {
      known = undefined
    }
    expect(known).toBeUndefined()

    const second = createHarness({
      sessionId: first.agent.session.id,
      workspace: first.workspace,
      restart: true,
      initialGoal: { activation: 'disarmed' },
    })
    await second.flush()
    expect(countCalls(second, 'resume')).toBe(0)
    expect(second.goals.goal?.activation).toBe('disarmed')
  })

  it('withholds on a corrupt safety record even with a valid known-clear', async () => {
    for (const name of ['stop-marker.json', 'consumed.json']) {
      const harness = createHarness({
        sessionId: `corrupt-${name}`,
        restart: true,
        knownClear: true,
        initialGoal: { activation: 'disarmed' },
      })
      writeFileSync(join(stateDir(harness), name), '{not-json', 'utf8')
      await harness.flush()
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(harness.goals.goal?.activation).toBe('disarmed')
      expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'fault' })
    }
  })

  it('bounds a long decision identity while still releasing it exactly', async () => {
    const harness = createHarness()
    setGoal(harness, { activation: 'disarmed' })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    const longId = 'b'.repeat(5000)
    const plan = {
      ...CONTINUE_CHECKPOINT,
      bottleneck: { ...CONTINUE_CHECKPOINT.bottleneck, id: longId, action: 'user_decision' },
    }
    turnStart(harness)
    goalMessage(harness, goal, 1)
    checkpointCall(harness, plan)
    turnEnd(harness, COMPLETED)
    await harness.flush()

    const raw = readFileSync(join(stateDir(harness), 'withholding.json'), 'utf8')
    expect(raw.length).toBeLessThan(1024)
    const withholding = JSON.parse(raw) as {
      reason?: string
      subject?: string
      subjectKey?: string
    }
    expect(withholding.reason).toBe('user_decision')
    expect(withholding.subject?.length).toBeLessThanOrEqual(80)
    expect(withholding.subjectKey).toMatch(/^[a-f0-9]{32}$/u)

    // The exact long id still releases the withholding through a recorded decision.
    turnStart(harness, 2)
    checkpointCall(
      harness,
      {
        ...plan,
        decisions: [
          {
            id: longId,
            askCallId: 'ask-long',
            kind: 'answered',
            option: 'the answer',
          },
        ],
      },
      { turn: 2 },
    )
    turnEnd(harness, COMPLETED, 2)
    await harness.flush()
    let present = true
    try {
      readRecord(harness, 'withholding.json')
    } catch {
      present = false
    }
    expect(present).toBe(false)
  })

  it('releases a new long decision through direct input', async () => {
    const harness = createHarness()
    setGoal(harness, { activation: 'disarmed' })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    const longId = 'd'.repeat(5000)
    const plan = {
      ...CONTINUE_CHECKPOINT,
      bottleneck: { ...CONTINUE_CHECKPOINT.bottleneck, id: longId, action: 'user_decision' },
    }
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    checkpointCall(harness, plan, { turn: 1 })
    turnEnd(harness, COMPLETED, 1)
    await harness.flush()
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'user_decision' })
    turnStart(harness, 2)
    directMessageText(harness, `Use ${'d'.repeat(80)}.`)
    let cleared = true
    try {
      readRecord(harness, 'withholding.json')
    } catch {
      cleared = false
    }
    expect(cleared).toBe(false)
    checkpointCall(harness, CONTINUE_CHECKPOINT, { turn: 2 })
    turnEnd(harness, COMPLETED, 2)
    await harness.flush()
    let present = true
    try {
      readRecord(harness, 'withholding.json')
    } catch {
      present = false
    }
    expect(present).toBe(false)
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('keeps a decision held when the message says it stays pending', async () => {
    const harness = createHarness()
    setGoal(harness, { activation: 'disarmed' })
    writeRecord(harness, 'withholding.json', {
      version: 1,
      reason: 'user_decision',
      detail: 'region choice pending',
      subject: 'region',
      at: 'now',
    })
    turnStart(harness, 1)
    directMessageText(
      harness,
      'Use placeholder values in the tests while the region decision stays pending.',
    )
    await harness.flush()
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'user_decision' })
  })

  it('releases a legacy long decision through an exact checkpoint answer', async () => {
    const harness = createHarness()
    setGoal(harness, { activation: 'disarmed' })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    const longId = 'e'.repeat(5000)
    writeRecord(harness, 'withholding.json', {
      version: 1,
      reason: 'user_decision',
      detail: 'legacy waiting record',
      subject: longId,
      at: 'now',
    })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    checkpointCall(
      harness,
      {
        ...CONTINUE_CHECKPOINT,
        bottleneck: { ...CONTINUE_CHECKPOINT.bottleneck, id: longId, action: 'user_decision' },
        decisions: [{ id: longId, askCallId: 'ask-legacy', kind: 'answered', option: 'x' }],
      },
      { turn: 1 },
    )
    turnEnd(harness, COMPLETED, 1)
    await harness.flush()
    let present = true
    try {
      readRecord(harness, 'withholding.json')
    } catch {
      present = false
    }
    expect(present).toBe(false)
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('does not resume after a Stop whose marker write failed', async () => {
    const first = createHarness()
    await first.flush()
    setGoal(first, { activation: 'armed' })
    const goal = first.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    mkdirSync(join(stateDir(first), 'stop-marker.json'), { recursive: true })
    turnStart(first)
    goalMessage(first, goal, 1)
    turnEnd(first, USER_ABORT)
    first.emitStatus('idle')
    await first.flush()
    const events = first.agent.session.snapshotEvents()
    // Restore the writes but keep the durable Stop only in the session log.
    rmSync(join(stateDir(first), 'stop-marker.json'), { recursive: true, force: true })
    rmSync(join(stateDir(first), 'withholding.json'), { force: true })
    const second = createHarness({
      sessionId: first.agent.session.id,
      workspace: first.workspace,
      restart: true,
      knownClear: true,
      events,
      initialGoal: { activation: 'disarmed' },
    })
    await second.flush()
    expect(countCalls(second, 'resume')).toBe(0)
    expect(second.goals.goal?.activation).toBe('disarmed')
  })

  it('transfers a second loop-guard reset to its own follow-up', async () => {
    const harness = createHarness()
    setGoal(harness, { roundsStarted: 2 })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    turnEnd(harness, RESET, 1)
    harness.emitStatus('idle')
    await harness.flush()
    turnStart(harness, 2)
    turnEnd(harness, RESET, 2)
    await harness.flush()
    turnStart(harness, 3)
    checkpointCall(harness, CONTINUE_CHECKPOINT, { turn: 3 })
    turnEnd(harness, COMPLETED, 3)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('does not adopt from an earlier turn checkpoint after a reset', async () => {
    const harness = createHarness()
    turnStart(harness, 1)
    directMessage(harness)
    checkpointCall(harness, CONTINUE_CHECKPOINT, { turn: 1 })
    turnEnd(harness, RESET, 1)
    harness.emitStatus('idle')
    await harness.flush()
    turnStart(harness, 2)
    turnEnd(harness, COMPLETED, 2)
    await harness.flush()
    expect(countCalls(harness, 'create')).toBe(0)
  })

  it('does not adopt a goal-less turn past a pending decision', async () => {
    const harness = createHarness()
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
    turnStart(harness, 1)
    directMessage(harness)
    const callId = askCall(harness, ask, { pending: true }, { turn: 1 })
    checkpointCall(harness, CONTINUE_CHECKPOINT, { turn: 1 })
    turnEnd(harness, COMPLETED, 1)
    await harness.flush()
    expect(countCalls(harness, 'create')).toBe(0)
    expect(readRecord(harness, 'withholding.json')).toMatchObject({
      reason: 'pending-decision',
    })

    turnStart(harness, 2)
    lateAnswer(
      harness,
      callId,
      JSON.stringify({
        answers: [{ id: 'stand-mode-context', selected: ['standalone'] }],
      }),
    )
    checkpointCall(
      harness,
      {
        ...CONTINUE_CHECKPOINT,
        decisions: [
          {
            id: 'stand-mode-context',
            askCallId: callId,
            kind: 'answered',
            option: 'standalone',
          },
        ],
      },
      { turn: 2 },
    )
    turnEnd(harness, COMPLETED, 2)
    await harness.flush()
    expect(countCalls(harness, 'create')).toBe(1)
  })

  it('keeps an earlier bottleneck wait when a later ask is amended', async () => {
    const harness = createHarness()
    setGoal(harness, { activation: 'disarmed' })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    const planFor = (id: string, decisions: readonly Record<string, unknown>[] = []) => ({
      ...CONTINUE_CHECKPOINT,
      bottleneck: { ...CONTINUE_CHECKPOINT.bottleneck, id, action: 'user_decision' },
      decisions,
    })
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    checkpointCall(harness, planFor('alpha'), { turn: 1 })
    turnEnd(harness, COMPLETED, 1)
    await harness.flush()
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ subject: 'alpha' })

    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    const beta = askCall(
      harness,
      { questions: [{ id: 'beta', question: 'Beta?' }] },
      { pending: true },
      { turn: 2 },
    )
    turnEnd(harness, COMPLETED, 2)
    await harness.flush()
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ subject: 'alpha' })

    turnStart(harness, 3)
    checkpointCall(
      harness,
      planFor('beta', [{ id: 'beta', askCallId: beta, kind: 'answered', option: 'a' }]),
      { turn: 3 },
    )
    turnEnd(harness, COMPLETED, 3)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ subject: 'alpha' })

    turnStart(harness, 4)
    checkpointCall(
      harness,
      planFor('alpha', [{ id: 'alpha', askCallId: 'ask-alpha', kind: 'answered', option: 'a' }]),
      { turn: 4 },
    )
    turnEnd(harness, COMPLETED, 4)
    await harness.flush()
    let present = true
    try {
      readRecord(harness, 'withholding.json')
    } catch {
      present = false
    }
    expect(present).toBe(false)
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('keeps a header-less session state after a restart in another directory', async () => {
    const sessionId = `session-headerless-${Date.now()}`
    let firstDir = ''
    const first = createHarness({
      sessionId,
      header: { cwd: undefined },
      workingDirectory: { get: () => firstDir },
    })
    firstDir = first.workspace
    setGoal(first, { activation: 'disarmed' })
    const goal = first.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(first, 1)
    goalMessage(first, goal, 1)
    checkpointCall(first, CONTINUE_CHECKPOINT, { turn: 1 })
    turnEnd(first, COMPLETED, 1)
    await first.flush()
    const statePath = goalContinuityStateDirectory(first.workspace, sessionId)
    expect(existsSync(join(statePath, 'status.json'))).toBe(true)
    let secondDir = ''
    const second = createHarness({
      sessionId,
      header: { cwd: undefined },
      workingDirectory: { get: () => secondDir },
    })
    secondDir = second.workspace
    setGoal(second, { activation: 'disarmed' })
    turnStart(second, 2)
    turnEnd(second, COMPLETED, 2)
    await second.flush()
    // The restart reuses the first workspace's records, not its new cwd.
    const records = readdirSync(statePath)
    expect(records.length).toBeGreaterThan(0)
  })

  it('anchors continuity records to the session creation directory', async () => {
    let effective = ''
    const harness = createHarness({ workingDirectory: { get: () => effective } })
    effective = harness.workspace
    await harness.flush()
    // The tool cwd moves after initialization; continuity records must not follow it.
    effective = join(harness.workspace, 'changed')
    mkdirSync(effective, { recursive: true })
    setGoal(harness, { activation: 'armed' })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    turnEnd(harness, USER_ABORT)
    harness.emitStatus('idle')
    await harness.flush()
    // The header directory still holds every record the stop and guard read.
    expect(readRecord(harness, 'stop-marker.json')).toMatchObject({ goalId: goal.id })
    writeRecord(harness, 'withholding.json', {
      version: 1,
      reason: 'user_decision',
      detail: 'a decision waits',
      subject: 'pick',
      at: 'now',
    })
    turnStart(harness, 2)
    directMessageText(harness, 'Use pick.')
    checkpointCall(harness, CONTINUE_CHECKPOINT, { turn: 2 })
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    let withheld = true
    try {
      readRecord(harness, 'withholding.json')
    } catch {
      withheld = false
    }
    expect(withheld).toBe(false)
    expect(readRecord(harness, 'status.json')).toMatchObject({ version: 1 })
  })

  it('keeps each question of one ask batch outstanding until its own decision', async () => {
    const harness = createHarness()
    setGoal(harness, { activation: 'disarmed' })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    const ask = {
      questions: [
        {
          id: 'first',
          question: 'First?',
          options: [
            { label: 'a', description: 'a' },
            { label: 'b', description: 'b' },
          ],
        },
        {
          id: 'second',
          question: 'Second?',
          options: [
            { label: 'c', description: 'c' },
            { label: 'd', description: 'd' },
          ],
        },
      ],
    }
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const callId = askCall(harness, ask, { pending: true }, { turn: 1 })
    checkpointCall(
      harness,
      {
        ...CONTINUE_CHECKPOINT,
        decisions: [{ id: 'first', askCallId: callId, kind: 'answered', option: 'a' }],
      },
      { turn: 1 },
    )
    turnEnd(harness, COMPLETED, 1)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readRecord(harness, 'withholding.json')).toMatchObject({
      reason: 'pending-decision',
    })

    turnStart(harness, 2)
    checkpointCall(
      harness,
      {
        ...CONTINUE_CHECKPOINT,
        decisions: [
          { id: 'first', askCallId: callId, kind: 'answered', option: 'a' },
          { id: 'second', askCallId: callId, kind: 'assumed', option: 'c', reversible: true },
        ],
      },
      { turn: 2 },
    )
    turnEnd(harness, COMPLETED, 2)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('requires every pending decision to be settled before resuming', async () => {
    const harness = createHarness()
    setGoal(harness, { activation: 'disarmed' })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    const ask = {
      questions: [
        {
          id: 'first',
          question: 'First?',
          options: [
            { label: 'a', description: 'a' },
            { label: 'b', description: 'b' },
          ],
        },
      ],
    }
    const secondAsk = {
      questions: [
        {
          id: 'second',
          question: 'Second?',
          options: [
            { label: 'c', description: 'c' },
            { label: 'd', description: 'd' },
          ],
        },
      ],
    }
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const first = askCall(harness, ask, { pending: true }, { turn: 1 })
    const second = askCall(harness, secondAsk, { pending: true }, { turn: 1 })
    checkpointCall(
      harness,
      {
        ...CONTINUE_CHECKPOINT,
        decisions: [{ id: 'first', askCallId: first, kind: 'answered', option: 'a' }],
      },
      { turn: 1 },
    )
    turnEnd(harness, COMPLETED, 1)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readRecord(harness, 'withholding.json')).toMatchObject({
      reason: 'pending-decision',
    })

    turnStart(harness, 2)
    checkpointCall(
      harness,
      {
        ...CONTINUE_CHECKPOINT,
        decisions: [
          { id: 'first', askCallId: first, kind: 'answered', option: 'a' },
          { id: 'second', askCallId: second, kind: 'answered', option: 'c' },
        ],
      },
      { turn: 2 },
    )
    turnEnd(harness, COMPLETED, 2)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
  })
})

describe('effective default policy', () => {
  async function status(config: Parameters<typeof createHarness>[0]): Promise<boolean | undefined> {
    const harness = createHarness(config)
    await harness.flush()
    return (harness.ctx.get('goalContinuityStatus') as { defaultOnPending?: boolean } | undefined)
      ?.defaultOnPending
  }

  it('is enabled only while every authenticating prerequisite is present', async () => {
    expect(await status({ subagents: true })).toBe(false)
    expect(await status({ reviewVerdict: 'verdict' })).toBe(true)
    expect(await status({ reviewVerdict: 'verdict', config: { defaultOnPending: false } })).toBe(
      false,
    )
    expect(await status({ subagents: false })).toBe(false)
    expect(
      await status({ reviewVerdict: 'verdict', config: { checkpoint: { enabled: false } } }),
    ).toBe(false)
    expect(
      await status({ reviewVerdict: 'verdict', config: { blockReview: { enabled: false } } }),
    ).toBe(false)
    expect(
      await status({
        reviewVerdict: 'verdict',
        config: { blockReview: { reviewQuestions: false } },
      }),
    ).toBe(false)
    expect(await status({ reviewVerdict: 'verdict', reviewProvider: { agentPreset: false } })).toBe(
      false,
    )
    expect(
      await status({ reviewVerdict: 'verdict', reviewProvider: { inheritsParentContext: true } }),
    ).toBe(false)
    expect(await status({ reviewVerdict: 'verdict', presets: [] })).toBe(false)
    expect(await status({ reviewVerdict: 'verdict', presets: ['other'] })).toBe(false)
  })
})

describe('goal adoption', () => {
  it('adopts from a continue checkpoint with the latest direct message as objective', async () => {
    const harness = createHarness()
    await completedTurn(harness, () => {
      checkpointCall(harness, CONTINUE_CHECKPOINT)
    })
    expect(countCalls(harness, 'create')).toBe(1)
    expect(harness.goals.goal?.objective).toBe('keep going')
    expect(readRecord(harness, 'status.json')).toMatchObject({
      entries: expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining('adopted') }),
      ]),
    })
    expect(harness.injected.some((message) => noticeText(message).includes('adopted a goal'))).toBe(
      true,
    )
  })

  it('does not adopt a stopped turn or a done checkpoint', async () => {
    const stopped = createHarness()
    turnStart(stopped)
    directMessage(stopped)
    checkpointCall(stopped, CONTINUE_CHECKPOINT)
    turnEnd(stopped, USER_ABORT)
    stopped.emitStatus('idle')
    await stopped.flush()
    expect(countCalls(stopped, 'create')).toBe(0)

    const done = createHarness()
    await completedTurn(done, () => {
      checkpointCall(done, { outcome: 'done', next: 'finished' })
    })
    expect(countCalls(done, 'create')).toBe(0)
  })

  it('does not adopt while a withholding is current', async () => {
    const harness = createHarness()
    writeRecord(harness, 'withholding.json', {
      version: 1,
      reason: 'no-effect',
      detail: 'previous stop',
      at: 'now',
    })
    await completedTurn(harness, () => {
      checkpointCall(harness, CONTINUE_CHECKPOINT)
    })
    expect(countCalls(harness, 'create')).toBe(0)
  })

  it('does not adopt an unanswered user-decision bottleneck without a dispatched ask', async () => {
    const harness = createHarness()
    await completedTurn(harness, () => {
      checkpointCall(harness, {
        ...CONTINUE_CHECKPOINT,
        bottleneck: { ...CONTINUE_CHECKPOINT.bottleneck, action: 'user_decision' },
      })
    })
    expect(countCalls(harness, 'create')).toBe(0)
    expect(readRecord(harness, 'withholding.json')).toMatchObject({
      reason: 'user_decision',
    })
  })

  it('does not adopt over a done checkpoint followed by a continue in one turn', async () => {
    const harness = createHarness()
    await completedTurn(harness, () => {
      checkpointCall(harness, { outcome: 'done', next: 'finished' })
      checkpointCall(harness, CONTINUE_CHECKPOINT)
    })
    expect(countCalls(harness, 'create')).toBe(0)
  })

  it('does not adopt a checkpoint that precedes a same-turn request change', async () => {
    const harness = createHarness()
    await completedTurn(harness, () => {
      checkpointCall(harness, CONTINUE_CHECKPOINT)
      directMessageText(harness, 'Actually summarize the file instead.')
    })
    expect(countCalls(harness, 'create')).toBe(0)
  })

  it('adopts after a working-directory change with absolute writes in two groups', async () => {
    let effective = ''
    const harness = createHarness({
      config: { autoGoalMinToolCalls: 20 },
      workingDirectory: { get: () => effective },
    })
    effective = harness.workspace
    await harness.flush()
    effective = join(harness.workspace, 'nested')
    mkdirSync(effective, { recursive: true })
    await completedTurn(harness, (turn) => {
      readCalls(harness, 18, turn)
      writeCall(harness, join(effective, 'src', 'a.ts'), turn)
      writeCall(harness, join(effective, 'test', 'b.ts'), turn)
      todoWrite(harness, [{ content: 'finish', status: 'in_progress' }], turn)
    })
    expect(countCalls(harness, 'create')).toBe(1)
  })

  it('ignores an answered ask from an earlier direct turn for adoption', async () => {
    const harness = createHarness()
    await completedTurn(harness, (turn) => {
      askCall(
        harness,
        { questions: [{ id: 'earlier', question: 'Earlier?' }] },
        { answers: [{ id: 'earlier', selected: ['a'] }] },
        { turn },
      )
    })
    expect(countCalls(harness, 'create')).toBe(0)
    await completedTurn(
      harness,
      () => {
        checkpointCall(harness, CONTINUE_CHECKPOINT)
      },
      2,
    )
    expect(countCalls(harness, 'create')).toBe(1)
  })

  it('holds adoption until every pending ask is settled', async () => {
    const harness = createHarness()
    const askOf = (id: string) => ({
      questions: [
        {
          id,
          question: `${id}?`,
          options: [
            { label: 'a', description: 'a' },
            { label: 'b', description: 'b' },
          ],
        },
      ],
    })
    turnStart(harness, 1)
    directMessage(harness)
    const first = askCall(harness, askOf('first'), { pending: true }, { turn: 1 })
    const second = askCall(harness, askOf('second'), { pending: true }, { turn: 1 })
    checkpointCall(harness, CONTINUE_CHECKPOINT, { turn: 1 })
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'create')).toBe(0)
    expect(readRecord(harness, 'withholding.json')).toMatchObject({
      reason: 'pending-decision',
    })

    // Settling the first decision must not adopt while the second stays pending.
    turnStart(harness, 2)
    lateAnswer(harness, first, JSON.stringify({ answers: [{ id: 'first', selected: ['a'] }] }))
    checkpointCall(
      harness,
      {
        ...CONTINUE_CHECKPOINT,
        decisions: [{ id: 'first', askCallId: first, kind: 'answered', option: 'a' }],
      },
      { turn: 2 },
    )
    turnEnd(harness, COMPLETED, 2)
    await harness.flush()
    expect(countCalls(harness, 'create')).toBe(0)
    expect(readRecord(harness, 'withholding.json')).toMatchObject({
      reason: 'pending-decision',
    })

    turnStart(harness, 3)
    lateAnswer(harness, second, JSON.stringify({ answers: [{ id: 'second', selected: ['a'] }] }))
    checkpointCall(
      harness,
      {
        ...CONTINUE_CHECKPOINT,
        decisions: [{ id: 'second', askCallId: second, kind: 'answered', option: 'a' }],
      },
      { turn: 3 },
    )
    turnEnd(harness, COMPLETED, 3)
    await harness.flush()
    expect(countCalls(harness, 'create')).toBe(1)
  })

  it('requires two path groups exactly at the configured call threshold', async () => {
    const below = createHarness({ config: { autoGoalMinToolCalls: 20 } })
    await completedTurn(below, (turn) => {
      readCalls(below, 17, turn)
      writeCall(below, 'src/a.ts', turn)
      writeCall(below, 'test/b.ts', turn)
      todoWrite(below, [{ content: 'finish', status: 'in_progress' }], turn)
    })
    expect(countCalls(below, 'create')).toBe(0)

    const oneGroup = createHarness({ config: { autoGoalMinToolCalls: 20 } })
    await completedTurn(oneGroup, (turn) => {
      readCalls(oneGroup, 18, turn)
      writeCall(oneGroup, 'src/a.ts', turn)
      writeCall(oneGroup, 'src/b.ts', turn)
      todoWrite(oneGroup, [{ content: 'finish', status: 'in_progress' }], turn)
    })
    expect(countCalls(oneGroup, 'create')).toBe(0)

    const atThreshold = createHarness({ config: { autoGoalMinToolCalls: 20 } })
    await completedTurn(atThreshold, (turn) => {
      readCalls(atThreshold, 18, turn)
      writeCall(atThreshold, 'src/a.ts', turn)
      writeCall(atThreshold, 'test/b.ts', turn)
      todoWrite(atThreshold, [{ content: 'finish', status: 'in_progress' }], turn)
    })
    expect(countCalls(atThreshold, 'create')).toBe(1)
  })

  it('adopts a substantial two-group turn with an open todo, not without one', async () => {
    const open = createHarness({ config: { autoGoalMinToolCalls: 20 } })
    await completedTurn(open, (turn) => {
      readCalls(open, 22, turn)
      writeCall(open, 'src/a.ts', turn)
      writeCall(open, 'test/b.ts', turn)
      todoWrite(
        open,
        [
          { content: 'finish the tests', status: 'in_progress' },
          { content: 'write the note', status: 'pending' },
        ],
        turn,
      )
    })
    expect(countCalls(open, 'create')).toBe(1)

    const completed = createHarness({ config: { autoGoalMinToolCalls: 20 } })
    await completedTurn(completed, (turn) => {
      readCalls(completed, 22, turn)
      writeCall(completed, 'src/a.ts', turn)
      writeCall(completed, 'test/b.ts', turn)
      todoWrite(completed, [{ content: 'done', status: 'completed' }], turn)
    })
    expect(countCalls(completed, 'create')).toBe(0)
  })

  it('does not adopt a one-line fix or a read-only investigation', async () => {
    const fix = createHarness()
    await completedTurn(fix, (turn) => {
      writeCall(fix, 'src/a.ts', turn)
    })
    expect(countCalls(fix, 'create')).toBe(0)

    const investigation = createHarness({ config: { autoGoalMinToolCalls: 20 } })
    await completedTurn(investigation, (turn) => {
      readCalls(investigation, 21, turn)
      toolCall(investigation, 'subagent', { prompt: 'investigate' }, { turn })
    })
    expect(countCalls(investigation, 'create')).toBe(0)
  })

  it('uses a slash command task text or the checkpoint next action as the objective', async () => {
    const command = createHarness()
    turnStart(command)
    command.emitSession({
      type: 'user/message',
      time: Date.now(),
      data: {
        id: 'command-message',
        role: 'user',
        content: [{ type: 'text', text: '/goal finish the migration' }],
        source: { kind: 'user' },
      },
    })
    checkpointCall(command, CONTINUE_CHECKPOINT)
    turnEnd(command, COMPLETED)
    command.emitStatus('idle')
    await command.flush()
    expect(command.goals.goal?.objective).toBe('finish the migration')

    const slashOnly = createHarness()
    turnStart(slashOnly)
    slashOnly.emitSession({
      type: 'user/message',
      time: Date.now(),
      data: {
        id: 'command-only',
        role: 'user',
        content: [{ type: 'text', text: '/goal' }],
        source: { kind: 'user' },
      },
    })
    checkpointCall(slashOnly, CONTINUE_CHECKPOINT)
    turnEnd(slashOnly, COMPLETED)
    slashOnly.emitStatus('idle')
    await slashOnly.flush()
    expect(slashOnly.goals.goal?.objective).toBe('write the next step')
  })

  it('respects a cleared-goal marker and autoGoal: off', async () => {
    const cleared = createHarness()
    writeRecord(cleared, 'stop-marker.json', {
      version: 1,
      goalId: 'goal-cleared',
      revision: 4,
      seq: 10,
      at: 'now',
    })
    await completedTurn(cleared, () => {
      checkpointCall(cleared, CONTINUE_CHECKPOINT)
    })
    expect(countCalls(cleared, 'create')).toBe(0)

    const off = createHarness({ config: { autoGoal: 'off' } })
    await completedTurn(off, () => {
      checkpointCall(off, CONTINUE_CHECKPOINT)
    })
    expect(countCalls(off, 'create')).toBe(0)
  })
})

describe('idle watchdog', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('re-arms an idle known-clear goal after the grace period', async () => {
    vi.useFakeTimers()
    const harness = createHarness({
      config: { watchdogSeconds: 5, watchdogGraceSeconds: 0 },
    })
    await harness.flush()
    setGoal(harness, { activation: 'disarmed' })
    expect(countCalls(harness, 'resume')).toBe(0)
    await vi.advanceTimersByTimeAsync(5_000)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('waits through a positive grace period before a single resume', async () => {
    vi.useFakeTimers()
    const harness = createHarness({
      config: { watchdogSeconds: 5, watchdogGraceSeconds: 15 },
    })
    await harness.flush()
    setGoal(harness, { activation: 'disarmed' })
    await vi.advanceTimersByTimeAsync(5_000)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    await vi.advanceTimersByTimeAsync(5_000)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    await vi.advanceTimersByTimeAsync(5_000)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
    await vi.advanceTimersByTimeAsync(5_000)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('respects a done or pending-decision withholding, a paused goal, a running turn, and a claim', async () => {
    vi.useFakeTimers()
    const done = createHarness({ config: { watchdogSeconds: 5, watchdogGraceSeconds: 0 } })
    await done.flush()
    setGoal(done, { activation: 'disarmed' })
    writeRecord(done, 'withholding.json', {
      version: 1,
      reason: 'done',
      detail: 'finished',
      at: 'now',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    await done.flush()
    expect(countCalls(done, 'resume')).toBe(0)

    const pending = createHarness({ config: { watchdogSeconds: 5, watchdogGraceSeconds: 0 } })
    await pending.flush()
    setGoal(pending, { activation: 'disarmed' })
    writeRecord(pending, 'withholding.json', {
      version: 1,
      reason: 'pending-decision',
      detail: 'waiting',
      at: 'now',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    await pending.flush()
    expect(countCalls(pending, 'resume')).toBe(0)

    const paused = createHarness({ config: { watchdogSeconds: 5, watchdogGraceSeconds: 0 } })
    await paused.flush()
    setGoal(paused, { phase: 'paused', activation: 'disarmed' })
    await vi.advanceTimersByTimeAsync(5_000)
    await paused.flush()
    expect(countCalls(paused, 'resume')).toBe(0)

    const running = createHarness({ config: { watchdogSeconds: 5, watchdogGraceSeconds: 0 } })
    await running.flush()
    setGoal(running, { activation: 'disarmed' })
    running.emitStatus('running')
    await vi.advanceTimersByTimeAsync(5_000)
    await running.flush()
    expect(countCalls(running, 'resume')).toBe(0)

    const claimed = createHarness({ config: { watchdogSeconds: 5, watchdogGraceSeconds: 0 } })
    await claimed.flush()
    const goal = setGoal(claimed, { activation: 'disarmed' })
    writeRecord(claimed, 'recovery.json', {
      version: 1,
      goalId: goal.id,
      revision: goal.revision,
      turn: 1,
      cause: 'agent-error',
      phase: 'claimed',
      at: 'now',
    })
    await vi.advanceTimersByTimeAsync(5_000)
    await claimed.flush()
    expect(countCalls(claimed, 'resume')).toBe(0)
  })

  it('keeps a resumeAfterRestart: false goal out until a direct user message', async () => {
    vi.useFakeTimers()
    const harness = createHarness({
      restart: true,
      knownClear: true,
      config: { resumeAfterRestart: false, watchdogSeconds: 5, watchdogGraceSeconds: 0 },
      initialGoal: { activation: 'disarmed' },
    })
    await harness.flush()
    await vi.advanceTimersByTimeAsync(5_000)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)

    turnStart(harness, 2)
    directMessage(harness)
    turnEnd(harness, COMPLETED, 2)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
  })
})

describe('loop-guard reset handoff', () => {
  function resetGoalRound(harness: Harness): void {
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    turnEnd(harness, RESET)
  }

  it('leaves the reset to one follow-up and resumes it on a resumable settlement', async () => {
    const harness = createHarness()
    const goal = setGoal(harness, { roundsStarted: 2 })
    resetGoalRound(harness)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.activation).toBe('disarmed')
    expect(harness.goals.goal?.phase).toBe('active')

    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    checkpointCall(harness, CONTINUE_CHECKPOINT, { turn: 2 })
    turnEnd(harness, COMPLETED, 2)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
    expect(harness.goals.goal?.activation).toBe('armed')
  })

  it('withholds a done follow-up and a user Stop on the follow-up', async () => {
    const done = createHarness()
    setGoal(done, { roundsStarted: 2 })
    resetGoalRound(done)
    await done.flush()
    turnStart(done, 2)
    checkpointCall(done, { outcome: 'done', next: 'finished' }, { turn: 2 })
    turnEnd(done, COMPLETED, 2)
    await done.flush()
    expect(countCalls(done, 'resume')).toBe(0)
    expect(readRecord(done, 'withholding.json')).toMatchObject({ reason: 'done' })

    const stopped = createHarness()
    setGoal(stopped, { roundsStarted: 2 })
    resetGoalRound(stopped)
    await stopped.flush()
    turnStart(stopped, 2)
    turnEnd(stopped, USER_ABORT, 2)
    await stopped.flush()
    expect(countCalls(stopped, 'resume')).toBe(0)
    expect(readRecord(stopped, 'stop-marker.json')).toMatchObject({ revision: 1 })
  })

  it('records one visible stop when the follow-up leaves no checkpoint', async () => {
    const harness = createHarness()
    setGoal(harness, { roundsStarted: 2 })
    resetGoalRound(harness)
    await harness.flush()
    const before = harness.injected.length
    turnStart(harness, 2)
    turnEnd(harness, COMPLETED, 2)
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.injected).toHaveLength(before + 1)
    expect(noticeText(harness.injected.at(-1) as never)).toContain('without a work_checkpoint')
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'fault' })
  })
})

describe('decision outcomes in continuation', () => {
  function decisionPlan(decisions: readonly Record<string, unknown>[]): Record<string, unknown> {
    return {
      ...CONTINUE_CHECKPOINT,
      bottleneck: {
        id: 'stand-mode-context',
        owner: 'lead',
        action: 'user_decision',
        blockingLanes: [],
      },
      decisions,
    }
  }

  it('continues on an authenticated answered decision', async () => {
    const harness = createHarness()
    setGoal(harness, { activation: 'disarmed' })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    const callId = askCall(
      harness,
      { questions: [{ id: 'stand-mode-context', question: 'Which context?' }] },
      { answers: [{ id: 'stand-mode-context', selected: ['stand'] }] },
    )
    checkpointCall(
      harness,
      decisionPlan([
        {
          id: 'stand-mode-context',
          askCallId: callId,
          kind: 'answered',
          option: 'stand',
        },
      ]),
    )
    turnEnd(harness, COMPLETED)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
    let withheld = true
    try {
      readRecord(harness, 'withholding.json')
    } catch {
      withheld = false
    }
    expect(withheld).toBe(false)
  })

  it('continues on an eligible assumed decision', async () => {
    const harness = createHarness()
    setGoal(harness, { activation: 'disarmed' })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    const callId = askCall(
      harness,
      { questions: [{ id: 'stand-mode-context', question: 'Which context?' }] },
      { pending: true },
    )
    checkpointCall(
      harness,
      decisionPlan([
        {
          id: 'stand-mode-context',
          askCallId: callId,
          kind: 'assumed',
          option: 'stand',
          reversible: true,
        },
      ]),
    )
    turnEnd(harness, COMPLETED)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
  })

  it('releases a named user decision on a direct answer but not on a status query', async () => {
    const answered = createHarness()
    setGoal(answered, { activation: 'disarmed' })
    const answerGoal = answered.goals.goal
    if (answerGoal === undefined) throw new Error('test goal missing')
    turnStart(answered, 1)
    goalMessage(answered, answerGoal, 1)
    checkpointCall(answered, decisionPlan([]), { turn: 1 })
    turnEnd(answered, COMPLETED, 1)
    answered.emitStatus('idle')
    await answered.flush()
    expect(readRecord(answered, 'withholding.json')).toMatchObject({ reason: 'user_decision' })
    turnStart(answered, 2)
    directMessageText(answered, 'Use stand-mode-context.')
    checkpointCall(answered, CONTINUE_CHECKPOINT, { turn: 2 })
    turnEnd(answered, COMPLETED, 2)
    answered.emitStatus('idle')
    await answered.flush()
    expect(countCalls(answered, 'resume')).toBe(1)
    let answeredPresent = true
    try {
      readRecord(answered, 'withholding.json')
    } catch {
      answeredPresent = false
    }
    expect(answeredPresent).toBe(false)

    const asked = createHarness()
    setGoal(asked, { activation: 'disarmed' })
    const askedGoal = asked.goals.goal
    if (askedGoal === undefined) throw new Error('test goal missing')
    turnStart(asked, 1)
    goalMessage(asked, askedGoal, 1)
    checkpointCall(asked, decisionPlan([]), { turn: 1 })
    turnEnd(asked, COMPLETED, 1)
    asked.emitStatus('idle')
    await asked.flush()
    turnStart(asked, 2)
    asked.emitSession({
      type: 'user/message',
      data: {
        id: 'status-inquiry',
        role: 'user',
        content: [{ type: 'text', text: 'What is blocked right now?' }],
        source: { kind: 'user' },
      },
    })
    turnEnd(asked, COMPLETED, 2)
    asked.emitStatus('idle')
    await asked.flush()
    expect(countCalls(asked, 'resume')).toBe(0)
    expect(readRecord(asked, 'withholding.json')).toMatchObject({ reason: 'user_decision' })
  })

  it('does not release a user decision on an acknowledgement or unrelated instruction', async () => {
    for (const text of ['Thanks for the update.', 'fix the failing test']) {
      const harness = createHarness()
      setGoal(harness, { activation: 'disarmed' })
      writeRecord(harness, 'withholding.json', {
        version: 1,
        reason: 'user_decision',
        detail: 'a decision waits',
        subject: 'pick-colour',
        at: 'now',
      })
      turnStart(harness)
      directMessageText(harness, text)
      turnEnd(harness, COMPLETED)
      await harness.flush()
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(readRecord(harness, 'withholding.json')).toMatchObject({
        reason: 'user_decision',
      })
    }
  })

  it('withholds an unresolved decision and closes only after the amended checkpoint', async () => {
    const harness = createHarness()
    setGoal(harness, { activation: 'disarmed' })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    checkpointCall(harness, decisionPlan([]))
    const callId = askCall(
      harness,
      { questions: [{ id: 'stand-mode-context', question: 'Which context?' }] },
      { answers: [{ id: 'stand-mode-context', selected: ['stand'] }] },
    )
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    // The answer alone does not close the ordered checkpoint -> ask -> amended checkpoint.
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(readRecord(harness, 'withholding.json')).toMatchObject({
      reason: 'user_decision',
      subject: callId,
    })
    expect(noticeText(harness.injected.at(-1) as never)).toContain('has no amended checkpoint')

    turnStart(harness, 2)
    checkpointCall(
      harness,
      decisionPlan([
        {
          id: 'stand-mode-context',
          askCallId: callId,
          kind: 'answered',
          option: 'stand',
        },
      ]),
      { turn: 2 },
    )
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
  })
})

describe('withholding release', () => {
  it('releases done only on a new goal and not on an ordinary checkpoint', async () => {
    const harness = createHarness()
    writeRecord(harness, 'withholding.json', {
      version: 1,
      reason: 'done',
      detail: 'finished',
      at: 'now',
    })
    setGoal(harness, { activation: 'disarmed' })
    await completedTurn(harness, () => {
      checkpointCall(harness, CONTINUE_CHECKPOINT)
    })
    // The done wait survives a resumable checkpoint.
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'done' })
    expect(countCalls(harness, 'resume')).toBe(0)

    harness.goals.goal = undefined
    harness.goals.create(harness.agent, { objective: 'new objective' })
    let cleared = false
    try {
      readRecord(harness, 'withholding.json')
    } catch {
      cleared = true
    }
    expect(cleared).toBe(true)
  })

  it('keeps a done wait when a failed Stop marker records a subjectless fault', async () => {
    const harness = createHarness()
    setGoal(harness, { activation: 'disarmed', roundsStarted: 2 })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    checkpointCall(harness, { outcome: 'done', next: 'finished' })
    turnEnd(harness, COMPLETED, 1)
    await harness.flush()
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'done' })

    // The marker write fails, so the Stop path records an independent fault.
    mkdirSync(join(stateDir(harness), 'stop-marker.json'), { recursive: true })
    turnStart(harness, 2)
    goalMessage(harness, goal, 2)
    turnEnd(harness, USER_ABORT, 2)
    await harness.flush()
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'done' })

    // The fault is gone with the failed write; a continue checkpoint still cannot
    // release the terminal done wait without a new goal.
    rmSync(join(stateDir(harness), 'stop-marker.json'), { recursive: true, force: true })
    turnStart(harness, 3)
    directMessage(harness)
    checkpointCall(harness, CONTINUE_CHECKPOINT, { turn: 3 })
    turnEnd(harness, COMPLETED, 3)
    harness.emitStatus('idle')
    await harness.flush()
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'done' })
    expect(countCalls(harness, 'resume')).toBe(0)
  })

  it('releases no-effect on a resumable checkpoint', async () => {
    const harness = createHarness()
    setGoal(harness, { activation: 'disarmed' })
    writeRecord(harness, 'withholding.json', {
      version: 1,
      reason: 'no-effect',
      detail: 'no work',
      at: 'now',
    })
    turnStart(harness, 1)
    directMessage(harness)
    checkpointCall(harness, CONTINUE_CHECKPOINT)
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
    let present = true
    try {
      readRecord(harness, 'withholding.json')
    } catch {
      present = false
    }
    expect(present).toBe(false)
  })

  it('releases budget only when a restart finds capacity', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      consumed: { resumes: 5 },
      config: { maxSessionResumes: 20 },
      initialGoal: { activation: 'disarmed' },
    })
    writeRecord(harness, 'withholding.json', {
      version: 1,
      reason: 'budget',
      detail: 'spent',
      at: 'now',
    })
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
    let present = true
    try {
      readRecord(harness, 'withholding.json')
    } catch {
      present = false
    }
    expect(present).toBe(false)
  })

  it('clears a user-stop marker only on a later direct message', async () => {
    const harness = createHarness()
    setGoal(harness, { activation: 'disarmed' })
    writeRecord(harness, 'stop-marker.json', {
      version: 1,
      goalId: 'goal-1',
      revision: 1,
      seq: 1,
      at: 'now',
    })
    // A turn with only an internal goal message keeps the marker.
    turnStart(harness, 1)
    turnEnd(harness, COMPLETED, 1)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)

    turnStart(harness, 2)
    directMessage(harness)
    turnEnd(harness, COMPLETED, 2)
    harness.emitStatus('idle')
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
  })
})

describe('restart state', () => {
  it('initializes known-clear on a fresh agent and on a new goal', async () => {
    const harness = createHarness()
    expect(readRecord(harness, 'known-clear.json')).toMatchObject({ version: 1 })
    setGoal(harness)
    await harness.flush()
    expect(readRecord(harness, 'known-clear.json')).toMatchObject({ version: 1 })
  })

  it('keeps matched consumed resumes across a restart with no refund', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      consumed: { resumes: 20 },
      config: { maxSessionResumes: 20 },
      initialGoal: { activation: 'disarmed' },
    })
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
    expect(readRecord(harness, 'withholding.json')).toMatchObject({ reason: 'budget' })
  })

  it('allows exactly the remaining resume after a crash mid-charge', async () => {
    const harness = createHarness({
      restart: true,
      knownClear: true,
      consumed: { resumes: 19 },
      config: { maxSessionResumes: 20 },
      initialGoal: { activation: 'disarmed' },
    })
    await harness.flush()
    expect(countCalls(harness, 'resume')).toBe(1)
    const consumed = readRecord(harness, 'consumed.json') as { resumes: number }
    expect(consumed.resumes).toBe(20)

    const again = createHarness({
      restart: true,
      knownClear: true,
      consumed: { resumes: 20 },
      config: { maxSessionResumes: 20 },
      initialGoal: { activation: 'disarmed' },
    })
    await again.flush()
    expect(countCalls(again, 'resume')).toBe(0)
    expect(again.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
  })

  it('ignores a pending ask from before the goal was created on restart', async () => {
    const sessionId = 'restart-pre-goal-ask'
    const first = createHarness({ sessionId, knownClear: true })
    await first.flush()
    turnStart(first, 1)
    directMessage(first)
    askCall(
      first,
      { questions: [{ id: 'pre', question: 'Before?' }] },
      { pending: true },
      { turn: 1 },
    )
    turnEnd(first, COMPLETED, 1)
    await first.flush()
    const created = first.goals.create(first.agent, { objective: 'Manual goal' })
    first.emitSession({
      type: 'goal/change',
      time: Date.now(),
      data: { operation: 'create', goal: created },
    })
    await first.flush()
    // The goal-less turn's record is not the new goal's decision; the ask alone
    // survives in the session log.
    rmSync(join(stateDir(first), 'withholding.json'), { force: true })

    const second = createHarness({
      sessionId,
      workspace: first.workspace,
      restart: true,
      knownClear: true,
      events: first.session.snapshotEvents().slice(),
      config: { watchdogSeconds: 0 },
      initialGoal: { id: String(created.id), revision: created.revision, activation: 'disarmed' },
    })
    await second.flush()
    expect(countCalls(second, 'resume')).toBe(1)
  })

  it('keeps a pending ask held in memory when a restart cannot write its withholding', async () => {
    vi.useFakeTimers()
    const first = createHarness({
      sessionId: 'restart-pending-hold',
      knownClear: true,
      initialGoal: { id: 'goal-1', roundsStarted: 2, activation: 'disarmed' },
    })
    await first.flush()
    const goal = first.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(first, 1)
    directMessage(first)
    const callId = askCall(
      first,
      { questions: [{ id: 'pick', question: 'Which?' }] },
      { pending: true },
      { turn: 1 },
    )
    turnEnd(first, COMPLETED, 1)
    await first.flush()

    // The crash left the state directory unable to accept or remove records.
    const directory = stateDir(first)
    rmSync(join(directory, 'withholding.json'), { force: true })
    mkdirSync(join(directory, 'withholding.json'), { recursive: true })
    const second = createHarness({
      sessionId: first.agent.session.id,
      workspace: first.workspace,
      restart: true,
      knownClear: true,
      events: first.session.snapshotEvents().slice(),
      config: { watchdogSeconds: 5, watchdogGraceSeconds: 0 },
      initialGoal: { id: goal.id, roundsStarted: 2, activation: 'disarmed' },
    })
    await second.flush()
    // The failed write removed known-clear; restore what a failed removal leaves.
    writeFileSync(join(directory, 'known-clear.json'), JSON.stringify({ version: 1, at: 'seeded' }))
    rmSync(join(directory, 'withholding.json'), { recursive: true, force: true })
    await vi.advanceTimersByTimeAsync(5_000)
    await second.flush()
    expect(countCalls(second, 'resume')).toBe(0)

    // The answer settles the wait; its amended checkpoint lets the goal resume.
    const restarted = second.goals.goal
    if (restarted === undefined) throw new Error('restarted goal missing')
    lateAnswer(second, callId, JSON.stringify({ answers: [{ id: 'pick', selected: ['a'] }] }))
    turnStart(second, 2)
    goalMessage(second, restarted, 2)
    checkpointCall(
      second,
      {
        ...CONTINUE_CHECKPOINT,
        decisions: [{ id: 'pick', askCallId: callId, kind: 'answered', option: 'a' }],
      },
      { turn: 2 },
    )
    turnEnd(second, COMPLETED, 2)
    await second.flush()
    expect(countCalls(second, 'resume')).toBe(1)
  })
})
