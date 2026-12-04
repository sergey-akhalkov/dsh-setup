import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { type Config, goalContinuityStateDirectory } from '../lib/index.js'
import {
  BlockReviewHarness,
  type FakeGoal,
  noticeText,
  type ReviewRun,
} from './block-review-harness.js'
import {
  countCalls,
  createHarness,
  goalMessage,
  type Harness,
  turnEnd,
  turnStart,
} from './harness.js'

/** Poll a state artifact that the harness writes through real file I/O. */
async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('the state did not settle in time')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/**
 * Recommended-default assumptions: the host records one, binds it to the goal
 * epoch and the review classification, merges it into the checkpoint, and a
 * late answer supersedes it. Only in-process trust releases work.
 */

const QUESTIONS = [
  {
    id: 'stand-mode-context',
    question: 'Which context should the stand mode use?',
    options: [
      { label: 'Use the stand mode context (Recommended)', description: 'keeps the fast path' },
      { label: 'Use the session context', description: 'slower but broader' },
    ],
  },
]
const ASK = { questions: QUESTIONS }
const DEFAULT_LABEL = 'Use the stand mode context (Recommended)'
const OTHER_LABEL = 'Use the session context'

const CONTINUE_PLAN = {
  outcome: 'continue',
  verified: ['the parser fails'],
  lanes: [{ id: 'main', owner: 'lead', scope: ['src'], state: 'running' }],
  bottleneck: {
    id: 'stand-mode-context',
    owner: 'lead',
    action: 'user_decision',
    blockingLanes: [],
  },
  next: 'continue on the route',
}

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
    confidence: 'high',
  })
}

function userOnly(): string {
  return verdict({
    verdict: 'blocker',
    userAction: 'restart the application',
    classification: { kind: 'user-only' },
    evidence: [],
  })
}

function roundTurn(harness: BlockReviewHarness, round = 3): void {
  harness.turnStart()
  const goal = harness.goal
  if (goal === undefined) throw new Error('test goal missing')
  goal.roundsStarted = round
  harness.goalRound(goal, round)
}

function assumptionsDir(workspace: string, sessionId: string): string {
  // The spec path is independently of the production helper: no `state` component.
  return join(
    workspace,
    '.dsh',
    'goal-continuity',
    createHash('sha256').update(sessionId).digest('hex').slice(0, 16),
    'assumptions',
  )
}

function assumptionPath(workspace: string, sessionId: string, callId: string): string {
  return join(assumptionsDir(workspace, sessionId), `${callId}.json`)
}

function readAssumption(
  workspace: string,
  sessionId: string,
  callId: string,
): Record<string, unknown> {
  return JSON.parse(readFileSync(assumptionPath(workspace, sessionId, callId), 'utf8')) as Record<
    string,
    unknown
  >
}

function assumptionExists(workspace: string, sessionId: string, callId: string): boolean {
  try {
    readFileSync(assumptionPath(workspace, sessionId, callId))
    return true
  } catch {
    return false
  }
}

function reviewPath(workspace: string, goalId: string, callId: string): string {
  return join(
    workspace,
    '.dsh',
    'goal-continuity',
    'block-review',
    goalId,
    'questions',
    `${callId}.json`,
  )
}

function grantFile(workspace: string): string {
  return join(workspace, '.dsh', 'goal-continuity', 'grants.json')
}

function writeGrant(workspace: string): void {
  mkdirSync(join(workspace, '.dsh', 'goal-continuity'), { recursive: true })
  writeFileSync(
    grantFile(workspace),
    `${JSON.stringify([{ date: '2026-01-01', scope: 'the stand fixture', action: 'restore the stand mode after the test' }])}\n`,
    'utf8',
  )
}

describe('host assumption record', () => {
  it('writes one bounded record with its basis and merges it into the checkpoint', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const gate = await harness.question(ASK)
      expect(gate.decision).toEqual({ kind: 'allow' })
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      const result = await harness.checkpoint(CONTINUE_PLAN)
      expect(result.text).toContain('decisions: 1')

      const record = readAssumption(harness.workspace, harness.session.id, gate.callId)
      expect(record).toMatchObject({
        version: 1,
        askCallId: gate.callId,
        decisionId: 'stand-mode-context',
        assumedOption: DEFAULT_LABEL,
        policyBasis: 'operational (resource: workspace)',
        goalId: 'goal-1',
        revision: 1,
        classification: {
          kind: 'operational',
          default: DEFAULT_LABEL,
          reversible: true,
          resource: 'workspace',
        },
      })
      expect(record.questionDigest).toMatch(/^[a-f0-9]{64}$/u)
      expect(record.reviewDigest).toMatch(/^[a-f0-9]{64}$/u)
      expect(record.options).toEqual([DEFAULT_LABEL, OTHER_LABEL])
      expect(record.epoch).toMatchObject({ goalId: 'goal-1', materialCounter: 0 })
      expect(String(record.at)).not.toBe('')

      const checkpoint = await harness.readCheckpoint(1)
      expect(checkpoint.decisions).toContainEqual(
        expect.objectContaining({
          kind: 'assumed',
          askCallId: gate.callId,
          option: DEFAULT_LABEL,
          reversible: true,
        }),
      )
      expect(checkpoint.epoch).toMatchObject({ goalId: 'goal-1', materialCounter: 0 })
      // The record uses the specified session-relative path, not a `state` layer.
      expect(
        relative(
          harness.workspace,
          assumptionPath(harness.workspace, harness.session.id, gate.callId),
        ).replaceAll('\\', '/'),
      ).toBe(
        `.dsh/goal-continuity/${createHash('sha256').update(harness.session.id).digest('hex').slice(0, 16)}/assumptions/${gate.callId}.json`,
      )
      // The record's root is the repository's ignored local-state directory.
      const ignore = readFileSync(
        fileURLToPath(new URL('../../../.gitignore', import.meta.url)),
        'utf8',
      )
      expect(ignore.split('\n').map((line) => line.trim())).toContain('.dsh/')
    } finally {
      await cleanup()
    }
  })

  it('does not partially assume a multi-question call', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const gate = await harness.question({
        questions: [
          QUESTIONS[0],
          {
            id: 'other-decision',
            question: 'Which log?',
            options: [{ label: 'Keep the log' }, { label: 'Drop the log' }],
          },
        ],
      })
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await expect(
        harness.checkpoint({
          ...CONTINUE_PLAN,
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
        /no matching trusted host assumption|no longer authenticated|did not authenticate|persisted question review is missing|ambiguous ask/u,
      )
      expect(assumptionExists(harness.workspace, harness.session.id, gate.callId)).toBe(false)
    } finally {
      await cleanup()
    }
  })

  it('records no default for a user-only question', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => userOnly() })
    try {
      roundTurn(harness)
      const gate = await harness.question(ASK)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await expect(
        harness.checkpoint({
          ...CONTINUE_PLAN,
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
      ).rejects.toThrow(/did not authenticate/u)
      expect(assumptionExists(harness.workspace, harness.session.id, gate.callId)).toBe(false)
    } finally {
      await cleanup()
    }
  })

  it('keeps the withholding when the record write fails', async () => {
    const harness = createHarness({ reviewVerdict: operational(), initialGoal: {} })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    // A file where the assumptions directory belongs makes the atomic write fail.
    const directory = assumptionsDir(harness.workspace, harness.session.id)
    mkdirSync(dirname(directory), { recursive: true })
    writeFileSync(directory, 'not a directory', 'utf8')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    const gate = await harness.questionGate(ASK, { pending: true })
    expect(gate.allowed).toBe(true)
    await expect(
      harness.executeCheckpoint({
        ...CONTINUE_PLAN,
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
      /no matching trusted host assumption|no longer authenticated|did not authenticate|persisted question review is missing|ambiguous ask/u,
    )
    turnEnd(harness, { kind: 'completed' })
    await harness.flush()
    const withholding = JSON.parse(
      readFileSync(
        join(
          goalContinuityStateDirectory(harness.workspace, harness.session.id),
          'withholding.json',
        ),
        'utf8',
      ),
    ) as Record<string, unknown>
    expect(withholding.reason).toBe('pending-decision')
  })

  it('records nothing when defaultOnPending is false under either policy', async () => {
    for (const assumptionPolicy of ['operational', 'reversible'] as const) {
      const harness = createHarness({
        reviewVerdict: operational(),
        config: { defaultOnPending: false, assumptionPolicy },
        initialGoal: {},
      })
      const goal = harness.goals.goal
      if (goal === undefined) throw new Error('test goal missing')
      turnStart(harness)
      goalMessage(harness, goal, 1)
      const gate = await harness.questionGate(ASK, { pending: true })
      expect(gate.allowed).toBe(true)
      expect(assumptionExists(harness.workspace, harness.session.id, gate.callId)).toBe(false)
      await expect(
        harness.executeCheckpoint({
          ...CONTINUE_PLAN,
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
      ).rejects.toThrow(/defaultOnPending policy is disabled/u)
      turnEnd(harness, { kind: 'completed' })
      await harness.flush()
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
    }
  })

  it('preserves the independent lane while the unassumable decision waits', async () => {
    const harness = createHarness({ initialGoal: {} })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    turnStart(harness, 1)
    goalMessage(harness, goal, 1)
    const pending = harness.emitSession({
      type: 'tool/call',
      seq: 1,
      time: Date.now(),
      data: {
        turn: 1,
        step: 1,
        callId: 'call-pending-lane',
        name: 'ask_user_question',
        arguments: JSON.stringify(ASK),
      },
    })
    void pending
    harness.emitSession({
      type: 'tool/result',
      seq: 1,
      time: Date.now(),
      data: {
        turn: 1,
        step: 1,
        message: {
          role: 'tool',
          source: { kind: 'tool', callId: 'call-pending-lane' },
          toolCallId: 'call-pending-lane',
          content: [
            {
              type: 'text',
              text: JSON.stringify({ pending: true, callId: 'call-pending-lane' }),
            },
          ],
          isError: false,
        },
      },
    })
    const result = await harness.executeCheckpoint({
      outcome: 'continue',
      verified: ['the independent lane is runnable'],
      lanes: [
        { id: 'dependent', owner: 'lead', scope: ['src/a.ts'], state: 'blocked', blockedBy: [] },
        { id: 'independent', owner: 'lead', scope: ['src/b.ts'], state: 'running', blockedBy: [] },
      ],
      bottleneck: {
        id: 'stand-mode-context',
        owner: 'lead',
        action: 'user_decision',
        blockingLanes: ['dependent'],
      },
      next: 'work the independent lane',
    })
    expect(result.text).toContain('2 lanes')
    turnEnd(harness, { kind: 'completed' }, 1)
    await harness.flush()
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
})

describe('assumption resource eligibility', () => {
  it('withholds a granted default under operational and records it under reversible', async () => {
    const operationalHarness = await BlockReviewHarness.create({
      respond: () => operational('granted'),
    })
    try {
      writeGrant(operationalHarness.harness.workspace)
      roundTurn(operationalHarness.harness)
      const gate = await operationalHarness.harness.question(ASK)
      operationalHarness.harness.dispatchQuestion(gate.callId, {
        pending: true,
        callId: gate.callId,
      })
      await expect(
        operationalHarness.harness.checkpoint({
          ...CONTINUE_PLAN,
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
      ).rejects.toThrow(/not admissible under assumptionPolicy "operational"/u)
      expect(
        assumptionExists(
          operationalHarness.harness.workspace,
          operationalHarness.harness.session.id,
          gate.callId,
        ),
      ).toBe(false)
    } finally {
      await operationalHarness.cleanup()
    }

    const reversibleHarness = await BlockReviewHarness.create(
      { respond: () => operational('granted') },
      { assumptionPolicy: 'reversible' },
    )
    try {
      writeGrant(reversibleHarness.harness.workspace)
      roundTurn(reversibleHarness.harness)
      const gate = await reversibleHarness.harness.question(ASK)
      reversibleHarness.harness.dispatchQuestion(gate.callId, {
        pending: true,
        callId: gate.callId,
      })
      const result = await reversibleHarness.harness.checkpoint(CONTINUE_PLAN)
      expect(result.text).toContain('decisions: 1')
      const record = readAssumption(
        reversibleHarness.harness.workspace,
        reversibleHarness.harness.session.id,
        gate.callId,
      )
      expect(record.policyBasis).toContain('resource: granted')
    } finally {
      await reversibleHarness.cleanup()
    }
  })

  it('keeps the withholding when the grant is withdrawn or changed during the wait', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create(
      { respond: () => operational('granted') },
      { assumptionPolicy: 'reversible' },
    )
    try {
      writeGrant(harness.workspace)
      roundTurn(harness)
      const gate = await harness.question(ASK)
      // The owner withdraws the grant after the review and before `pending`.
      writeFileSync(grantFile(harness.workspace), '[]\n', 'utf8')
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await expect(
        harness.checkpoint({
          ...CONTINUE_PLAN,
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
        /no matching trusted host assumption|no longer authenticated|did not authenticate|persisted question review is missing|ambiguous ask/u,
      )
      expect(assumptionExists(harness.workspace, harness.session.id, gate.callId)).toBe(false)
    } finally {
      await cleanup()
    }
  })
})

describe('assumption trust', () => {
  it('survives a resume and a round increment but not a material edit', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const gate = await harness.question(ASK)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await harness.checkpoint(CONTINUE_PLAN)
      const goal = harness.goal
      if (goal === undefined) throw new Error('test goal missing')
      goal.revision += 1
      harness.append({
        type: 'goal/change',
        data: {
          operation: 'resume',
          ref: { id: 'goal-1', revision: goal.revision },
          goal: harness.goalView(),
        },
      })
      const resumed = await harness.checkpoint({
        ...CONTINUE_PLAN,
        decisions: [
          {
            id: 'stand-mode-context',
            askCallId: gate.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ],
      })
      expect(resumed.text).toContain('decisions: 1')

      const changed: FakeGoal = { ...goal, objective: 'Ship a different migration.' }
      harness.ctx.emit('goal/changed', {
        agent: harness.agent,
        change: {
          operation: 'edit',
          ref: { id: 'goal-1', revision: goal.revision + 1 },
          goal: { ...harness.goalView(), ...changed },
        },
      } as never)
      await expect(
        harness.checkpoint({
          ...CONTINUE_PLAN,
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
        /no matching trusted host assumption|no longer authenticated|did not authenticate|persisted question review is missing|ambiguous ask/u,
      )
    } finally {
      await cleanup()
    }
  })

  it('keeps the withholding when the objective is edited and reverted during the wait', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const gate = await harness.question(ASK)
      const goal = harness.goal
      if (goal === undefined) throw new Error('test goal missing')
      const original = harness.goalView()
      harness.ctx.emit('goal/changed', {
        agent: harness.agent,
        change: {
          operation: 'edit',
          ref: { id: 'goal-1', revision: goal.revision + 1 },
          goal: { ...original, objective: 'Ship B.' },
        },
      } as never)
      goal.revision += 2
      harness.ctx.emit('goal/changed', {
        agent: harness.agent,
        change: {
          operation: 'edit',
          ref: { id: 'goal-1', revision: goal.revision + 1 },
          goal: { ...original, objective: 'Ship the migration.' },
        },
      } as never)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await expect(
        harness.checkpoint({
          ...CONTINUE_PLAN,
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
        /no matching trusted host assumption|no longer authenticated|did not authenticate|persisted question review is missing|ambiguous ask/u,
      )
      expect(assumptionExists(harness.workspace, harness.session.id, gate.callId)).toBe(false)
    } finally {
      await cleanup()
    }
  })

  it('does not trust a forged record or a resource-only edit', async () => {
    const forged = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(forged.harness)
      const gate = await forged.harness.question(ASK)
      forged.harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      // Remove the review so the host cannot re-confirm it: a file alone is not
      // evidence, and the in-process write never happened.
      rmSync(reviewPath(forged.harness.workspace, 'goal-1', gate.callId), { force: true })
      const path = assumptionPath(forged.harness.workspace, forged.harness.session.id, gate.callId)
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(
        path,
        `${JSON.stringify({ version: 1, assumedOption: DEFAULT_LABEL })}\n`,
        'utf8',
      )
      await expect(
        forged.harness.checkpoint({
          ...CONTINUE_PLAN,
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
        /did not authenticate|no matching trusted host assumption|no longer authenticated|persisted question review is missing|ambiguous ask/u,
      )
    } finally {
      await forged.cleanup()
    }

    const edited = await BlockReviewHarness.create(
      { respond: () => operational() },
      { assumptionPolicy: 'reversible' },
    )
    try {
      roundTurn(edited.harness)
      const gate = await edited.harness.question(ASK)
      // Change only the persisted `resource`; the in-process trust key no longer matches.
      const reviewFile = reviewPath(edited.harness.workspace, 'goal-1', gate.callId)
      const review = JSON.parse(readFileSync(reviewFile, 'utf8')) as {
        classification: Record<string, unknown>
      }
      writeFileSync(
        reviewFile,
        `${JSON.stringify({
          ...review,
          classification: { ...review.classification, resource: 'granted' },
        })}\n`,
        'utf8',
      )
      edited.harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await expect(
        edited.harness.checkpoint({
          ...CONTINUE_PLAN,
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
        /not host-authenticated|no matching trusted host assumption|not admissible|did not authenticate|no longer authenticated|persisted question review is missing|ambiguous ask/u,
      )
    } finally {
      await edited.cleanup()
    }
  })

  it('rejects a model restatement after the host write failed', async () => {
    const harness = createHarness({ reviewVerdict: operational(), initialGoal: {} })
    const goal = harness.goals.goal
    if (goal === undefined) throw new Error('test goal missing')
    const directory = assumptionsDir(harness.workspace, harness.session.id)
    mkdirSync(dirname(directory), { recursive: true })
    writeFileSync(directory, 'not a directory', 'utf8')
    turnStart(harness)
    goalMessage(harness, goal, 1)
    const gate = await harness.questionGate(ASK, { pending: true })
    await expect(
      harness.executeCheckpoint({
        ...CONTINUE_PLAN,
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
      /no matching trusted host assumption|no longer authenticated|did not authenticate|persisted question review is missing|ambiguous ask/u,
    )
  })
})

describe('assumption merge and supersession', () => {
  it('merges a trusted assumption when the model supplies none', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const gate = await harness.question(ASK)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      const result = await harness.checkpoint(CONTINUE_PLAN)
      expect(result.text).toContain('decisions: 1')
      const record = await harness.readCheckpoint(1)
      expect(record.decisions).toContainEqual(
        expect.objectContaining({ kind: 'assumed', askCallId: gate.callId }),
      )
    } finally {
      await cleanup()
    }
  })

  it('reads a persisted late answer without a model-supplied decision and marks the assumption superseded', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const gate = await harness.question(ASK)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await harness.checkpoint(CONTINUE_PLAN)
      harness.lateReply(gate.callId, [{ id: 'stand-mode-context', selected: [OTHER_LABEL] }])
      const amended = await harness.checkpoint({
        ...CONTINUE_PLAN,
        next: 'apply the selected session context',
      })
      expect(amended.text).toContain('decisions: 1')
      const record = await harness.readCheckpoint(1)
      expect(record.decisions).toContainEqual(
        expect.objectContaining({
          kind: 'answered',
          askCallId: gate.callId,
          selected: [OTHER_LABEL],
        }),
      )
      const assumption = readAssumption(harness.workspace, harness.session.id, gate.callId)
      expect(assumption.supersededBy).toMatchObject({ kind: 'answered', selected: [OTHER_LABEL] })
      expect(noticeText(harness)).toContain('new action')
    } finally {
      await cleanup()
    }
  })
})

describe('goal epoch', () => {
  it('writes no epoch for a goal-less adoption checkpoint and rejects an assumed one', async () => {
    const harness = createHarness()
    turnStart(harness, 1)
    const result = await harness.executeCheckpoint(CONTINUE_PLAN)
    expect(result.text).toContain('Work checkpoint')
    const session = createHash('sha256').update(harness.agent.session.id).digest('hex').slice(0, 16)
    const record = JSON.parse(
      readFileSync(join(harness.workspace, '.dsh', 'work-checkpoints', session, '1.json'), 'utf8'),
    ) as Record<string, unknown>
    expect(record.epoch).toBeUndefined()

    const assumedHarness = createHarness()
    turnStart(assumedHarness, 1)
    await expect(
      assumedHarness.executeCheckpoint({
        ...CONTINUE_PLAN,
        decisions: [
          {
            id: 'stand-mode-context',
            askCallId: 'call-missing',
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ],
      }),
    ).rejects.toThrow(/does not name an ask_user_question call|active goal|epoch/u)
  })

  it('keeps the epoch across a resume, round increment, and cap extension, and stales it on edit', async () => {
    const { harness, cleanup } = await BlockReviewHarness.create({ respond: () => operational() })
    try {
      roundTurn(harness)
      const gate = await harness.question(ASK)
      harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await harness.checkpoint(CONTINUE_PLAN)
      const first = await harness.readCheckpoint(1)
      const epoch = first.epoch as { goalId: string; objectiveDigest: string }
      const goal = harness.goal
      if (goal === undefined) throw new Error('test goal missing')
      // A resume and a round-cap extension (an edit with the same objective) preserve it.
      harness.ctx.emit('goal/changed', {
        agent: harness.agent,
        change: {
          operation: 'resume',
          ref: { id: 'goal-1', revision: goal.revision + 1 },
          goal: harness.goalView(),
        },
      } as never)
      // A round-cap extension edits only the cap; the objective epoch is preserved.
      goal.revision += 1
      harness.ctx.emit('goal/changed', {
        agent: harness.agent,
        change: {
          operation: 'edit',
          ref: { id: 'goal-1', revision: goal.revision + 1 },
          goal: { ...harness.goalView(), maxGoalRounds: 512 },
        },
      } as never)
      const edited = await harness.checkpoint({
        ...CONTINUE_PLAN,
        decisions: [
          {
            id: 'stand-mode-context',
            askCallId: gate.callId,
            kind: 'assumed',
            option: DEFAULT_LABEL,
            reversible: true,
          },
        ],
      })
      expect(edited.text).toContain('decisions: 1')
      const second = await harness.readCheckpoint(1)
      expect(second.epoch).toMatchObject({
        goalId: epoch.goalId,
        objectiveDigest: epoch.objectiveDigest,
        materialCounter: 0,
      })
    } finally {
      await cleanup()
    }
  })
})

describe('restart re-review', () => {
  interface BaseReview {
    readonly workspace: string
    readonly sessionId: string
    readonly events: unknown[]
    readonly callId: string
    readonly direct: boolean
    cleanup(): Promise<void>
  }

  async function basePendingAsk(options: {
    readonly direct: boolean
    readonly verdict?: (run: ReviewRun) => string
  }): Promise<BaseReview> {
    const created = await BlockReviewHarness.create({
      ...(options.verdict === undefined ? {} : { respond: options.verdict }),
    })
    const { harness } = created
    harness.turnStart(1)
    if (options.direct) {
      harness.directMessage('go ahead')
    } else {
      const goal = harness.goal
      if (goal === undefined) throw new Error('test goal missing')
      harness.goalRound(goal, 1)
    }
    const gate = await harness.question(ASK)
    harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
    return {
      workspace: harness.workspace,
      sessionId: harness.session.id,
      events: [...harness.events],
      callId: gate.callId,
      direct: options.direct,
      cleanup: created.cleanup,
    }
  }

  function attemptCount(workspace: string): number {
    try {
      return readdirSync(
        join(workspace, '.dsh', 'goal-continuity', 'block-review', 'goal-1', 'attempts'),
      ).length
    } catch {
      return 0
    }
  }

  function restartHarness(base: BaseReview, config: Config = {}): Harness {
    return createHarness({
      restart: true,
      knownClear: true,
      workspace: base.workspace,
      sessionId: base.sessionId,
      events: base.events,
      reviewVerdict: operational(),
      config: { ...config },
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

  async function settle(harness: Harness): Promise<void> {
    await harness.flush()
    // The re-review writes its attempt and assumption through real file I/O;
    // 50ms bounds that work under a loaded parallel suite instead of a fixed 5ms.
    await new Promise((resolve) => setTimeout(resolve, 50))
    await harness.flush()
  }

  it('re-reviews a restored ask once, restores trust, and re-arms the goal', async () => {
    const base = await basePendingAsk({ direct: false })
    try {
      const before = attemptCount(base.workspace)
      const harness = restartHarness(base)
      await settle(harness)
      expect(assumptionExists(base.workspace, base.sessionId, base.callId)).toBe(true)
      expect(attemptCount(base.workspace)).toBe(before + 1)
      expect(countCalls(harness, 'resume')).toBe(1)
      expect(harness.goals.goal?.activation).toBe('armed')
    } finally {
      await base.cleanup()
    }
  })

  it('applies resumeAfterRestart: false after a successful re-review', async () => {
    const base = await basePendingAsk({ direct: false })
    try {
      const harness = restartHarness(base, { resumeAfterRestart: false })
      await settle(harness)
      expect(assumptionExists(base.workspace, base.sessionId, base.callId)).toBe(true)
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(harness.goals.goal?.activation).toBe('disarmed')
    } finally {
      await base.cleanup()
    }
  })

  async function baseTwoAsks(): Promise<BaseReview & { secondCallId: string }> {
    const created = await BlockReviewHarness.create({ respond: () => operational() })
    const { harness } = created
    harness.turnStart(1)
    const goal = harness.goal
    if (goal === undefined) throw new Error('test goal missing')
    harness.goalRound(goal, 1)
    const first = await harness.question({ questions: QUESTIONS })
    harness.dispatchQuestion(first.callId, { pending: true, callId: first.callId })
    const second = await harness.question({
      questions: [
        {
          id: 'second',
          question: 'Second?',
          options: [
            { label: 'a', description: 'a' },
            { label: 'b', description: 'b' },
          ],
        },
      ],
    })
    harness.dispatchQuestion(second.callId, { pending: true, callId: second.callId })
    return {
      workspace: harness.workspace,
      sessionId: harness.session.id,
      events: [...harness.events],
      callId: first.callId,
      secondCallId: second.callId,
      direct: false,
      cleanup: created.cleanup,
    }
  }

  it('keeps the goal withheld when only one of two restored asks is admissible', async () => {
    const base = await baseTwoAsks()
    try {
      const harness = restartHarness(base)
      const withholdingFile = join(
        goalContinuityStateDirectory(base.workspace, base.sessionId),
        'withholding.json',
      )
      // The re-review writes through real file I/O; poll the artifact instead
      // of assuming a fixed delay is enough under the parallel suite.
      await harness.flush()
      await harness.flush()
      await waitFor(
        () =>
          assumptionExists(base.workspace, base.sessionId, base.callId) &&
          existsSync(withholdingFile),
      )
      expect(assumptionExists(base.workspace, base.sessionId, base.callId)).toBe(true)
      expect(assumptionExists(base.workspace, base.sessionId, base.secondCallId)).toBe(false)
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(harness.goals.goal?.activation).toBe('disarmed')
      const withholding = JSON.parse(readFileSync(withholdingFile, 'utf8')) as { reason?: string }
      expect(withholding.reason).toBe('pending-decision')
    } finally {
      await base.cleanup()
    }
  })

  it('keeps the goal disarmed and withheld when the restart re-review fails', async () => {
    const base = await basePendingAsk({ direct: false })
    try {
      const harness = createHarness({
        restart: true,
        knownClear: true,
        workspace: base.workspace,
        sessionId: base.sessionId,
        events: base.events,
        reviewVerdict: 'no fenced verdict',
        config: { blockReview: { onReviewError: 'deny' } },
        initialGoal: {
          id: 'goal-1',
          objective: 'Ship the migration.',
          revision: 1,
          roundsStarted: 3,
          maxGoalRounds: 256,
          activation: 'armed',
        },
      })
      await settle(harness)
      expect(assumptionExists(base.workspace, base.sessionId, base.callId)).toBe(false)
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(harness.goals.goal?.activation).toBe('disarmed')
      const directory = goalContinuityStateDirectory(base.workspace, base.sessionId)
      expect(JSON.parse(readFileSync(join(directory, 'withholding.json'), 'utf8')).reason).toBe(
        'pending-decision',
      )
    } finally {
      await base.cleanup()
    }
  })

  it('keeps the withholding with no review when the bound is spent', async () => {
    const base = await basePendingAsk({ direct: false })
    try {
      const harness = restartHarness(base, {
        blockReview: { maxReviewsPerGoal: 0 },
      })
      await settle(harness)
      expect(assumptionExists(base.workspace, base.sessionId, base.callId)).toBe(false)
      expect(countCalls(harness, 'resume')).toBe(0)
      expect(harness.goals.goal?.activation).toBe('disarmed')
    } finally {
      await base.cleanup()
    }
  })

  it('does not review or assume a restored direct-user ask', async () => {
    const base = await basePendingAsk({ direct: true })
    try {
      const before = attemptCount(base.workspace)
      const harness = restartHarness(base)
      await settle(harness)
      expect(assumptionExists(base.workspace, base.sessionId, base.callId)).toBe(false)
      expect(attemptCount(base.workspace)).toBe(before)
      expect(harness.goals.goal?.activation).toBe('disarmed')
    } finally {
      await base.cleanup()
    }
  })
})
