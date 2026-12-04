import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { goalContinuityStateDirectory } from '../lib/index.js'
import { BlockReviewHarness } from './block-review-harness.js'
import {
  checkpointCall,
  countCalls,
  createHarness,
  goalMessage,
  type Harness,
  noticeText,
  turnEnd,
  turnStart,
} from './harness.js'

/** Section-1 review fixes: receipts, durable epoch, restart capture, merged validation. */

const ASK = {
  questions: [
    {
      id: 'stand-mode-context',
      question: 'Which context?',
      options: [
        { label: 'Use the stand mode context (Recommended)' },
        { label: 'Use the session context' },
      ],
    },
  ],
}
const DEFAULT_LABEL = 'Use the stand mode context (Recommended)'
const OTHER_LABEL = 'Use the session context'

function verdict(value: Record<string, unknown>): string {
  return `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``
}

function operational(resource: 'workspace' | 'granted' = 'workspace'): string {
  return verdict({
    verdict: 'blocker',
    classification: {
      kind: 'operational',
      default: DEFAULT_LABEL,
      reversible: true,
      resource,
    },
    evidence: [],
  })
}

const CONTINUE = {
  outcome: 'continue',
  verified: [],
  lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
  bottleneck: {
    id: 'stand-mode-context',
    owner: 'lead',
    action: 'user_decision',
    blockingLanes: [],
  },
  next: 'repeat the restored fixture step',
}

function roundTurn(harness: BlockReviewHarness): void {
  harness.turnStart()
  const goal = harness.goal
  if (goal === undefined) throw new Error('test goal missing')
  goal.roundsStarted = 3
  harness.goalRound(goal, 3)
}

function assumptionPath(workspace: string, sessionId: string, callId: string): string {
  return join(
    workspace,
    '.dsh',
    'goal-continuity',
    createHash('sha256').update(sessionId).digest('hex').slice(0, 16),
    'assumptions',
    `${callId}.json`,
  )
}

function exists(path: string): boolean {
  try {
    readFileSync(path)
    return true
  } catch {
    return false
  }
}

function checkpointPath(harness: Harness, turn: number): string {
  return join(
    harness.workspace,
    '.dsh',
    'work-checkpoints',
    createHash('sha256').update(harness.session.id).digest('hex').slice(0, 16),
    `${turn}.json`,
  )
}

function grantFile(workspace: string): string {
  return join(workspace, '.dsh', 'goal-continuity', 'grants.json')
}

function writeGrant(workspace: string, scope = 'the stand fixture'): void {
  mkdirSync(join(workspace, '.dsh', 'goal-continuity'), { recursive: true })
  writeFileSync(
    grantFile(workspace),
    `${JSON.stringify([{ date: '2026-01-01', scope }])}\n`,
    'utf8',
  )
}

async function settle(harness: Harness): Promise<void> {
  await harness.flush()
  await new Promise((resolve) => setTimeout(resolve, 5))
  await harness.flush()
}

/** Poll a state artifact that the harness writes through real file I/O. */
async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('the state did not settle in time')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** Base events with one pending agent-initiated ask, no assumption record. */
async function pendingAskBase(): Promise<{
  workspace: string
  sessionId: string
  events: unknown[]
  callId: string
  cleanup: () => Promise<void>
}> {
  const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
  roundTurn(harness)
  const gate = await harness.question(ASK)
  harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
  return {
    workspace: harness.workspace,
    sessionId: harness.session.id,
    events: [...harness.events],
    callId: gate.callId,
    cleanup,
  }
}

function restartHarness(
  base: { workspace: string; sessionId: string; events: unknown[] },
  options: {
    config?: Record<string, unknown>
    reviewVerdict?: string
    reviewHold?: Promise<void>
  } = {},
): Harness {
  return createHarness({
    restart: true,
    knownClear: true,
    workspace: base.workspace,
    sessionId: base.sessionId,
    events: base.events,
    reviewVerdict: options.reviewVerdict ?? operational(),
    ...(options.reviewHold === undefined ? {} : { reviewHold: options.reviewHold }),
    config: (options.config ?? {}) as never,
    initialGoal: {
      id: 'goal-1',
      objective: 'Ship the migration.',
      revision: 1,
      roundsStarted: 3,
      maxGoalRounds: 256,
      activation: 'armed',
    },
  })
}

describe('section-1 review fixes', () => {
  it('keeps the material counter durable across a restart', async () => {
    const harness = createHarness({ reviewVerdict: operational(), initialGoal: {} })
    const status = harness.ctx.get('goalContinuityStatus') as {
      epochFor(agent: unknown): { materialCounter: number } | undefined
    }
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    expect(status.epochFor(harness.agent)?.materialCounter).toBe(0)
    const original = { ...goal }
    harness.ctx.emit('goal/changed', {
      agent: harness.agent,
      change: {
        operation: 'edit',
        ref: { id: goal.id, revision: goal.revision + 1 },
        goal: { ...goal, objective: 'Ship B.' },
      },
    } as never)
    harness.ctx.emit('goal/changed', {
      agent: harness.agent,
      change: {
        operation: 'edit',
        ref: { id: goal.id, revision: goal.revision + 2 },
        goal: { ...original, objective: original.objective },
      },
    } as never)
    expect(status.epochFor(harness.agent)?.materialCounter).toBe(2)
    const restarted = createHarness({
      restart: true,
      knownClear: true,
      workspace: harness.workspace,
      sessionId: harness.session.id,
      initialGoal: { ...original },
    })
    const restartedStatus = restarted.ctx.get('goalContinuityStatus') as typeof status
    expect(restartedStatus.epochFor(restarted.agent)?.materialCounter).toBe(2)
  })

  it('does not release a withholding from an edited or epoch-stale receipt', async () => {
    const edited = createHarness({ reviewVerdict: operational(), initialGoal: {} })
    const editedGoal = edited.goals.goal
    if (editedGoal === undefined) throw new Error('test goal missing')
    turnStart(edited)
    goalMessage(edited, editedGoal, 1)
    const call = await edited.questionGate(ASK, { pending: true })
    checkpointCall(
      edited,
      {
        ...CONTINUE,
        decisions: [
          {
            id: 'stand-mode-context',
            askCallId: call.callId,
            kind: 'answered',
            option: DEFAULT_LABEL,
          },
        ],
      },
      { turn: 1 },
    )
    const record = JSON.parse(readFileSync(checkpointPath(edited, 1), 'utf8')) as {
      decisions: Array<Record<string, unknown>>
    }
    record.decisions[0] = { ...record.decisions[0], askCallId: 'other-call' }
    writeFileSync(checkpointPath(edited, 1), `${JSON.stringify(record)}\n`, 'utf8')
    turnEnd(edited, { kind: 'completed' }, 1)
    await edited.flush()
    expect(['pending-decision', 'user_decision']).toContain(
      JSON.parse(
        readFileSync(
          join(
            goalContinuityStateDirectory(edited.workspace, edited.session.id),
            'withholding.json',
          ),
          'utf8',
        ),
      ).reason,
    )

    // An assumed receipt from before an objective change cannot settle the ask.
    const stale = createHarness({ reviewVerdict: operational(), initialGoal: {} })
    const staleGoal = stale.goals.goal
    if (staleGoal === undefined) throw new Error('test goal missing')
    turnStart(stale)
    goalMessage(stale, staleGoal, 1)
    const staleAsk = await stale.questionGate(ASK, { pending: true })
    checkpointCall(
      stale,
      {
        ...CONTINUE,
        decisions: [
          {
            id: 'stand-mode-context',
            askCallId: staleAsk.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ],
      },
      { turn: 1 },
    )
    stale.ctx.emit('goal/changed', {
      agent: stale.agent,
      change: {
        operation: 'edit',
        ref: { id: staleGoal.id, revision: staleGoal.revision + 1 },
        goal: { ...staleGoal, objective: 'A different objective.' },
      },
    } as never)
    turnEnd(stale, { kind: 'completed' }, 1)
    await stale.flush()
    expect(
      JSON.parse(
        readFileSync(
          join(goalContinuityStateDirectory(stale.workspace, stale.session.id), 'withholding.json'),
          'utf8',
        ),
      ).reason,
    ).toBe('pending-decision')
  })

  it('preserves resumeAfterRestart: false after a successful restart review', async () => {
    const base = await pendingAskBase()
    try {
      const harness = restartHarness(base, {
        config: { resumeAfterRestart: false },
      })
      await settle(harness)
      await waitFor(() => exists(assumptionPath(base.workspace, base.sessionId, base.callId)))
      expect(exists(assumptionPath(base.workspace, base.sessionId, base.callId))).toBe(true)
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(harness.goals.goal?.activation).toBe('disarmed')
    } finally {
      await base.cleanup()
    }
  })

  it('rechecks the reviewed grant and still-pending ask before confirming', async () => {
    const replaced = await pendingAskBase()
    try {
      const workspace = replaced.workspace
      writeGrant(workspace)
      let release: () => void = () => undefined
      const hold = new Promise<void>((resolve) => {
        release = resolve
      })
      const harness = restartHarness(replaced, {
        config: { assumptionPolicy: 'reversible' },
        reviewVerdict: operational('granted'),
        reviewHold: hold,
      })
      await harness.flush()
      // The owner replaces the covering grant while the reviewer is running.
      writeGrant(workspace, 'an unrelated resource')
      release()
      await settle(harness)
      expect(exists(assumptionPath(workspace, replaced.sessionId, replaced.callId))).toBe(false)
      expect(harness.goals.goal?.activation).toBe('disarmed')
    } finally {
      await replaced.cleanup()
    }

    const answered = await pendingAskBase()
    try {
      let release: () => void = () => undefined
      const hold = new Promise<void>((resolve) => {
        release = resolve
      })
      const harness = restartHarness(answered, { reviewHold: hold })
      await harness.flush()
      // The user answers before the re-review returns.
      harness.emitSession({
        type: 'user/message',
        seq: 1,
        time: Date.now(),
        data: {
          id: 'late-1',
          role: 'user',
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                answers: [{ id: 'stand-mode-context', selected: [OTHER_LABEL] }],
              }),
            },
          ],
          source: { kind: 'user-question-reply', callId: answered.callId, outcome: 'answered' },
        },
      })
      release()
      await settle(harness)
      expect(exists(assumptionPath(answered.workspace, answered.sessionId, answered.callId))).toBe(
        false,
      )
    } finally {
      await answered.cleanup()
    }
  })

  it('ignores a restored ask from outside the current goal lifetime', async () => {
    const seed = createHarness({
      reviewVerdict: operational(),
      initialGoal: { id: 'goal-1' },
    })
    const goal = seed.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(seed, 1)
    seed.emitSession({
      type: 'tool/call',
      seq: 1,
      time: Date.now(),
      data: {
        turn: 1,
        step: 1,
        callId: 'old-ask',
        name: 'ask_user_question',
        arguments: JSON.stringify(ASK),
      },
    })
    seed.emitSession({
      type: 'tool/result',
      seq: 1,
      time: Date.now(),
      data: {
        turn: 1,
        step: 1,
        message: {
          role: 'tool',
          source: { kind: 'tool', callId: 'old-ask' },
          toolCallId: 'old-ask',
          content: [{ type: 'text', text: JSON.stringify({ pending: true, callId: 'old-ask' }) }],
          isError: false,
        },
      },
    })
    // The goal is created after the old ask and has the same id the restart uses.
    seed.emitSession({
      type: 'goal/change',
      seq: 1,
      time: Date.now(),
      data: { operation: 'create', goal },
    } as never)
    const base = {
      workspace: seed.workspace,
      sessionId: seed.session.id,
      events: [...seed.session.snapshotEvents()],
    }
    const harness = restartHarness(base)
    await settle(harness)
    expect(exists(assumptionPath(base.workspace, base.sessionId, 'old-ask'))).toBe(false)
    expect(harness.goals.calls).not.toContain('disarm')
  })

  it('blocks visibly when an armed restart cannot disarm', async () => {
    const base = await pendingAskBase()
    try {
      const harness = restartHarness(base)
      harness.goals.failDisarmAttempts = 1
      await settle(harness)
      expect(harness.goals.goal?.blockedReason?.code).toBe('continuity-stopped')
      expect(exists(assumptionPath(base.workspace, base.sessionId, base.callId))).toBe(false)
    } finally {
      await base.cleanup()
    }
  })

  it('records no assumption when the checkpoint tool is disabled', async () => {
    const harness = createHarness({
      reviewVerdict: operational(),
      config: { checkpoint: { enabled: false } },
      initialGoal: {},
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    const gate = await harness.questionGate(ASK, { pending: true })
    turnEnd(harness, { kind: 'completed' }, 1)
    await harness.flush()
    expect(exists(assumptionPath(harness.workspace, harness.session.id, gate.callId))).toBe(false)
    expect(
      JSON.parse(
        readFileSync(
          join(
            goalContinuityStateDirectory(harness.workspace, harness.session.id),
            'withholding.json',
          ),
          'utf8',
        ),
      ).reason,
    ).toBe('pending-decision')
  })

  it('binds the assumption to the dispatched question digest', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const gate = await harness.question(ASK)
      // A changed question is dispatched under the same call id after the review.
      const changed = {
        questions: [
          {
            id: 'stand-mode-context',
            question: 'A different question?',
            options: [{ label: DEFAULT_LABEL }, { label: OTHER_LABEL }],
          },
        ],
      }
      harness.append({
        type: 'tool/call',
        data: {
          turn: 1,
          step: 1,
          callId: gate.callId,
          name: 'ask_user_question',
          arguments: JSON.stringify(changed),
        },
      })
      harness.toolResult(gate.callId, JSON.stringify({ pending: true, callId: gate.callId }))
      await expect(
        harness.checkpoint({
          ...CONTINUE,
          decisions: [
            {
              id: 'stand-mode-context',
              askCallId: gate.callId,
              kind: 'assumed',
              option: DEFAULT_LABEL,
              reversible: true,
            },
          ],
        }),
      ).rejects.toThrow(/exact reversible operational default|no matching trusted/u)
      expect(exists(assumptionPath(harness.workspace, harness.session.id, gate.callId))).toBe(false)
    } finally {
      await cleanup()
    }
  })

  it('rejects a duplicate question id and two recommended options', async () => {
    for (const ask of [
      {
        questions: [
          { id: 'stand-mode-context', question: 'A?', options: [{ label: DEFAULT_LABEL }] },
          { id: 'stand-mode-context', question: 'B?', options: [{ label: DEFAULT_LABEL }] },
        ],
      },
      {
        questions: [
          {
            id: 'stand-mode-context',
            question: 'C?',
            options: [{ label: 'One (Recommended)' }, { label: 'Two (Recommended)' }],
          },
        ],
      },
    ]) {
      const { harness, cleanup } = await BlockReviewHarness.create({
        respond: () => operational(),
      })
      try {
        roundTurn(harness)
        const gate = await harness.question(ask)
        harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
        await expect(
          harness.checkpoint({
            ...CONTINUE,
            decisions: [
              {
                id: 'stand-mode-context',
                askCallId: gate.callId,
                kind: 'assumed',
                option: 'One (Recommended)',
                reversible: true,
              },
            ],
          }),
        ).rejects.toThrow(/ambiguous ask|declared default/u)
      } finally {
        await cleanup()
      }
    }
  })

  it('marks a running dependent lane blocked for an unresolved decision and keeps the independent one', async () => {
    const harness = createHarness({ initialGoal: {} })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    const ask = await harness.questionGate(ASK, { pending: true })
    void ask
    const accepted = await harness.executeCheckpoint({
      outcome: 'continue',
      verified: [],
      lanes: [
        { id: 'dependent', owner: 'lead', scope: ['src/a.ts'], state: 'running', blockedBy: [] },
        {
          id: 'independent',
          owner: 'lead',
          scope: ['src/b.ts'],
          state: 'running',
          blockedBy: [],
        },
      ],
      bottleneck: {
        id: 'stand-mode-context',
        owner: 'lead',
        action: 'user_decision',
        blockingLanes: ['dependent'],
      },
      next: 'keep going',
    })
    expect(accepted.text).toContain('marked blocked: dependent')
    const session = createHash('sha256').update(harness.session.id).digest('hex').slice(0, 16)
    const record = JSON.parse(
      readFileSync(join(harness.workspace, '.dsh', 'work-checkpoints', session, '1.json'), 'utf8'),
    ) as { lanes?: Array<{ id?: string; state?: string }> }
    expect(record.lanes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'dependent', state: 'blocked' }),
        expect.objectContaining({ id: 'independent', state: 'running' }),
      ]),
    )
  })

  it('does not merge an assumption after its grant is withdrawn and rejects duplicate merged ids', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create(
      { respond: () => operational('granted') },
      { assumptionPolicy: 'reversible' },
    )
    try {
      writeGrant(harness.workspace)
      roundTurn(harness)
      const gate = await harness.question(ASK)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await harness.checkpoint(CONTINUE)
      writeFileSync(grantFile(harness.workspace), '[]\n', 'utf8')
      const result = await harness.checkpoint({
        ...CONTINUE,
        next: 'continue after withdrawal',
      })
      const record = await harness.readCheckpoint(1)
      expect(record.decisions).toEqual([])
      expect(result.text).toContain('decisions: 0')
    } finally {
      await cleanup()
    }
  })

  it('invalidates the review authority on pause and on a direct user message', async () => {
    for (const mode of ['pause', 'direct'] as const) {
      const harness = createHarness({
        reviewVerdict: operational(),
        initialGoal: {},
      })
      const goal = harness.goals.goal
      if (goal === undefined) throw new Error('test goal missing')
      turnStart(harness, 1)
      goalMessage(harness, goal, 1)
      const gate = await harness.questionGate(ASK, { pending: true })
      if (mode === 'pause') {
        harness.ctx.emit('goal/changed', {
          agent: harness.agent,
          change: {
            operation: 'pause',
            ref: { id: goal.id, revision: goal.revision + 1 },
            goal: { ...goal, phase: 'paused' },
          },
        } as never)
      } else {
        harness.emitSession({
          type: 'user/message',
          seq: 1,
          time: Date.now(),
          data: {
            id: 'redirect-1',
            role: 'user',
            content: [{ type: 'text', text: 'Use a different approach.' }],
            source: { kind: 'user' },
          },
        })
      }
      await expect(
        harness.executeCheckpoint({
          ...CONTINUE,
          decisions: [
            {
              id: 'stand-mode-context',
              askCallId: gate.callId,
              kind: 'assumed',
              option: DEFAULT_LABEL,
              reversible: true,
            },
          ],
        }),
      ).rejects.toThrow(/persisted question review is missing|no longer authenticated/u)
    }
  })

  it('keeps the withholding when the working directory changes during the wait', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create(
      { respond: () => operational('granted') },
      { assumptionPolicy: 'reversible' },
    )
    try {
      writeGrant(harness.workspace)
      const moved = join(harness.workspace, 'moved')
      // Identical text in another directory names a different relative fixture.
      writeGrant(moved)
      roundTurn(harness)
      const gate = await harness.question(ASK)
      // The reviewed grant source is bound to the effective directory the
      // reviewer used; a directory change before `pending` cannot revalidate it.
      harness.changeWorkingDirectory(moved)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await expect(
        harness.checkpoint({
          ...CONTINUE,
          decisions: [
            {
              id: 'stand-mode-context',
              askCallId: gate.callId,
              kind: 'assumed',
              option: DEFAULT_LABEL,
              reversible: true,
            },
          ],
        }),
      ).rejects.toThrow(/no matching trusted host assumption|no longer authenticated/u)
      expect(exists(assumptionPath(harness.workspace, harness.session.id, gate.callId))).toBe(false)
    } finally {
      await cleanup()
    }
  })

  it('builds the merged assumption from the trusted identity, not the editable file', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const gate = await harness.question(ASK)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await harness.checkpoint(CONTINUE)
      const path = assumptionPath(harness.workspace, harness.session.id, gate.callId)
      const record = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
      writeFileSync(
        path,
        `${JSON.stringify({ ...record, decisionId: 'other-decision' })}\n`,
        'utf8',
      )
      const amended = await harness.checkpoint({ ...CONTINUE, next: 'continue' })
      expect(amended.text).toContain('decisions: 0')
      expect((await harness.readCheckpoint(1)).decisions).toEqual([])
    } finally {
      await cleanup()
    }
  })

  it('detects a grant change past the bounded review excerpt', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create(
      { respond: () => operational('granted') },
      { assumptionPolicy: 'reversible' },
    )
    try {
      const grants = (tail: string): string =>
        `${JSON.stringify([
          {
            date: '2026-01-01',
            scope: 'the stand fixture',
            action: 'restore the stand mode',
            filler: 'x'.repeat(4200),
            tail,
          },
        ])}\n`
      mkdirSync(join(harness.workspace, '.dsh', 'goal-continuity'), { recursive: true })
      writeFileSync(grantFile(harness.workspace), grants('first'), 'utf8')
      roundTurn(harness)
      const gate = await harness.question(ASK)
      // The change sits past the 4,000-character prompt excerpt.
      writeFileSync(grantFile(harness.workspace), grants('second'), 'utf8')
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await expect(
        harness.checkpoint({
          ...CONTINUE,
          decisions: [
            {
              id: 'stand-mode-context',
              askCallId: gate.callId,
              kind: 'assumed',
              option: DEFAULT_LABEL,
              reversible: true,
            },
          ],
        }),
      ).rejects.toThrow(
        /no matching trusted host assumption|no longer authenticated|no longer authenticated for this goal, epoch, and grant/u,
      )
      expect(exists(assumptionPath(harness.workspace, harness.session.id, gate.callId))).toBe(false)
    } finally {
      await cleanup()
    }
  })

  it('does not merge a confirmed default after the live switch is disabled', async () => {
    let enabled = true
    const harness = createHarness({
      reviewVerdict: operational(),
      config: { defaultOnPending: { get: () => enabled } } as never,
      initialGoal: {},
    })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    const gate = await harness.questionGate(ASK, { pending: true })
    expect(gate).toBeDefined()
    const first = await harness.executeCheckpoint({ ...CONTINUE, decisions: [] })
    expect(first.text).toContain('decisions: 1')
    enabled = false
    const second = await harness.executeCheckpoint({
      ...CONTINUE,
      next: 'continue after the switch',
      decisions: [],
    })
    expect(second.text).toContain('decisions: 0')
    expect(JSON.parse(readFileSync(checkpointPath(harness, 1), 'utf8')).decisions).toHaveLength(0)
    // The close cannot release the pending ask either: the live switch is off.
    turnEnd(harness, { kind: 'completed' }, 1)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(0)
    expect(
      JSON.parse(
        readFileSync(
          join(
            goalContinuityStateDirectory(harness.workspace, harness.session.id),
            'withholding.json',
          ),
          'utf8',
        ),
      ).reason,
    ).toBe('pending-decision')
  })

  it('keeps a pre-pause receipt from releasing the ask after pause and resume', async () => {
    const harness = createHarness({ reviewVerdict: operational(), initialGoal: {} })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    const gate = await harness.questionGate(ASK, { pending: true })
    await harness.executeCheckpoint({ ...CONTINUE, decisions: [] })
    const paused = harness.goals.pause(harness.agent, {
      id: goal.id as never,
      revision: goal.revision,
    })
    harness.goals.resume(harness.agent, { id: paused.id as never, revision: paused.revision })
    const resumesBefore = countCalls(harness, 'resume')
    turnEnd(harness, { kind: 'completed' }, 1)
    await settle(harness)
    expect(countCalls(harness, 'resume')).toBe(resumesBefore)
    expect(
      JSON.parse(
        readFileSync(
          join(
            goalContinuityStateDirectory(harness.workspace, harness.session.id),
            'withholding.json',
          ),
          'utf8',
        ),
      ).reason,
    ).toBe('pending-decision')
    void gate
  })

  it('still reviews a mid-turn direct message when a notification opened the turn', async () => {
    const harness = createHarness({ reviewVerdict: operational(), initialGoal: {} })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 1)
    harness.emitSession({
      type: 'user/message',
      seq: 1,
      time: Date.now(),
      data: {
        id: 'notice-1',
        role: 'user',
        content: [{ type: 'text', text: 'a subagent settled' }],
        source: { kind: 'agent-message' },
      },
    })
    harness.emitSession({
      type: 'user/message',
      seq: 1,
      time: Date.now(),
      data: {
        id: 'direct-1',
        role: 'user',
        content: [{ type: 'text', text: 'keep going' }],
        source: { kind: 'user' },
      },
    })
    const gate = await harness.questionGate(ASK, { pending: true })
    expect(gate.allowed).toBe(true)
    await harness.executeCheckpoint({ ...CONTINUE, decisions: [] })
    expect(exists(assumptionPath(harness.workspace, harness.session.id, gate.callId))).toBe(true)
    expect(goal.id).toBeTruthy()
  })

  it('reconstructs the material counter from the durable goal-change log', () => {
    const events = [
      {
        type: 'goal/change',
        data: {
          operation: 'create',
          goal: { id: 'goal-1', objective: 'Ship the migration.' },
        },
      },
      {
        type: 'goal/change',
        data: { operation: 'edit', goal: { id: 'goal-1', objective: 'Ship B.' } },
      },
      {
        type: 'goal/change',
        data: { operation: 'edit', goal: { id: 'goal-1', objective: 'Ship the migration.' } },
      },
    ]
    const harness = createHarness({
      restart: true,
      knownClear: true,
      events,
      initialGoal: { id: 'goal-1', objective: 'Ship the migration.' },
    })
    const status = harness.ctx.get('goalContinuityStatus') as {
      epochFor(agent: unknown): { materialCounter: number } | undefined
    }
    expect(status.epochFor(harness.agent)?.materialCounter).toBe(2)
  })

  it('applies a late-answer route correction once and keeps later next actions', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const gate = await harness.question(ASK)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await harness.checkpoint(CONTINUE)
      harness.lateReply(gate.callId, [{ id: 'stand-mode-context', selected: [OTHER_LABEL] }])
      await harness.checkpoint({ ...CONTINUE, next: 'repeat the restored fixture step' })
      const later = await harness.checkpoint({ ...CONTINUE, next: 'do the new work' })
      expect(later.text).toContain('next: do the new work')
      const record = await harness.readCheckpoint(1)
      expect(record.next).toBe('do the new work')
    } finally {
      await cleanup()
    }
  })

  it('keeps a disabled restart reviewer from confirming the restored ask', async () => {
    const base = await pendingAskBase()
    try {
      const harness = restartHarness(base, {
        config: { blockReview: { enabled: false } },
      })
      await settle(harness)
      expect(exists(assumptionPath(base.workspace, base.sessionId, base.callId))).toBe(false)
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(harness.goals.goal?.activation).toBe('disarmed')
    } finally {
      await base.cleanup()
    }
  })

  it('revalidates a grant supplied only by workspace instructions', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create(
      { respond: () => operational('granted') },
      { assumptionPolicy: 'reversible' },
    )
    try {
      writeFileSync(
        join(harness.workspace, 'AGENTS.md'),
        'Standing grant 2026-01-01: the stand fixture may be restored after each test.\n',
        'utf8',
      )
      roundTurn(harness)
      const gate = await harness.question(ASK)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      const result = await harness.checkpoint(CONTINUE)
      expect(result.text).toContain('decisions: 1')
      const record = JSON.parse(
        readFileSync(assumptionPath(harness.workspace, harness.session.id, gate.callId), 'utf8'),
      ) as { policyBasis?: string }
      expect(record.policyBasis).toContain('resource: granted')
    } finally {
      await cleanup()
    }
  })

  it('bounds and redacts the supersession text', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const gate = await harness.question(ASK)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await harness.checkpoint(CONTINUE)
      const longAnswer = `use ${String.fromCharCode(67)}:\\secrets\\deploy.key ${'x'.repeat(2000)}`
      harness.lateReply(gate.callId, [
        { id: 'stand-mode-context', selected: [], custom: longAnswer },
      ])
      await harness.checkpoint({ ...CONTINUE, next: 'continue' })
      const record = JSON.parse(
        readFileSync(assumptionPath(harness.workspace, harness.session.id, gate.callId), 'utf8'),
      ) as { supersededBy?: { answer?: string } }
      expect(record.supersededBy?.answer).toBeDefined()
      expect(record.supersededBy?.answer?.length).toBeLessThanOrEqual(240)
      expect(record.supersededBy?.answer).not.toContain(`${String.fromCharCode(67)}:\\secrets`)
    } finally {
      await cleanup()
    }
  })

  it('rejects duplicate ids across separate merged assumptions', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      for (const text of ['First question?', 'Second question?']) {
        const gate = await harness.question({
          questions: [
            {
              id: 'stand-mode-context',
              question: text,
              options: [{ label: DEFAULT_LABEL }, { label: OTHER_LABEL }],
            },
          ],
        })
        harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      }
      await expect(harness.checkpoint(CONTINUE)).rejects.toThrow(/duplicate id/u)
    } finally {
      await cleanup()
    }
  })

  it('delivers the corrected route on resume after a contradictory answer', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const gate = await harness.question(ASK)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await harness.checkpoint(CONTINUE)
      harness.lateReply(gate.callId, [{ id: 'stand-mode-context', selected: [OTHER_LABEL] }])
      const corrected = await harness.checkpoint({
        ...CONTINUE,
        next: 'repeat the restored fixture step',
      })
      expect(corrected.text).toContain('do not repeat')
      const record = await harness.readCheckpoint(1)
      expect(record.next).toContain(OTHER_LABEL)
      expect(record.next).not.toContain('repeat the restored fixture step')
    } finally {
      await cleanup()
    }
  })

  it('discovers a late answer after restart from its durable assumption record', async () => {
    const created = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      const { harness } = created
      roundTurn(harness)
      const gate = await harness.question(ASK)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await harness.checkpoint(CONTINUE)
      harness.lateReply(gate.callId, [{ id: 'stand-mode-context', selected: [OTHER_LABEL] }])
      const base = {
        workspace: harness.workspace,
        sessionId: harness.session.id,
        events: [...harness.events],
      }
      const restarted = createHarness({
        restart: true,
        knownClear: true,
        workspace: base.workspace,
        sessionId: base.sessionId,
        events: base.events,
        initialGoal: {
          id: 'goal-1',
          objective: 'Ship the migration.',
          revision: 1,
          roundsStarted: 3,
          maxGoalRounds: 256,
          activation: 'disarmed',
        },
      })
      turnStart(restarted, 2)
      const checkpoint = await restarted.executeCheckpoint({
        ...CONTINUE,
        next: 'continue',
      })
      expect(checkpoint.text).toContain('decisions: 1')
      const session = createHash('sha256').update(restarted.session.id).digest('hex').slice(0, 16)
      const record = JSON.parse(
        readFileSync(
          join(restarted.workspace, '.dsh', 'work-checkpoints', session, '2.json'),
          'utf8',
        ),
      ) as { decisions?: Array<{ kind?: string; selected?: string[] }> }
      expect(record.decisions).toContainEqual(
        expect.objectContaining({ kind: 'answered', selected: [OTHER_LABEL] }),
      )
      const assumption = JSON.parse(
        readFileSync(assumptionPath(base.workspace, base.sessionId, gate.callId), 'utf8'),
      ) as { supersededBy?: unknown }
      expect(assumption.supersededBy).toBeDefined()
      expect(noticeText(restarted.injected.at(-1) as never)).toContain('new action')
    } finally {
      await created.cleanup()
    }
  })
})
