import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type Definition,
  type RecordEvidence,
  resolveOwnership,
  reviewIdentityOf,
  reviewStoreOf,
  validateDefinition,
  withSource,
} from '../src/host/definitions.ts'
import { currentSpecDigest } from '../src/host/evidence.ts'
import type { SubagentRunner, SubagentRunResult } from '../src/host/executors.ts'
import { defaultGit, type GitRunner } from '../src/host/git.ts'
import { portableRecordError } from '../src/host/projection.ts'
import {
  beginReviewAttempt,
  concentratedClassText,
  concentratedFindingClasses,
  localReviewRecordPath,
  parseReviewVerdict,
  portableApprovalPath,
  publishReviewOutcome,
  type ReviewFinding,
  type ReviewRecord,
  readSettledReviewRound,
  renderReviewPreview,
  renderReviewPrompt,
  resolveReviewer,
  resolveReviewers,
  reviewDigest,
  runReviewStep,
  type SectionReview,
  sectionReviewDigest,
  settleDuplicateReviewAttempt,
  settleStoredReviewRound,
  writeLocalReviewRecord,
  writePortableApproval,
  writeReviewFileAtomic,
} from '../src/host/review.ts'
import {
  createReviewSnapshot,
  discardReviewSnapshot,
  reviewInputTree,
} from '../src/host/review-snapshot.ts'
import { createRun } from '../src/host/runs.ts'
import { sectionRecordId, taskIdOf } from '../src/host/tasks.ts'

const TASK_ID = '0123456789abcdef'
const DIGEST = 'a'.repeat(64)

function taskDefinition(): Definition {
  return validateDefinition({
    v: 1,
    id: 'task-review',
    name: 'Task review',
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'active', dedupe: 'turn' },
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
      gate: 'review',
      gateIdentity: 'task-review',
      legacy: { plugin: 'delegation-rules', signal: 'task-review' },
    },
    steps: [
      {
        id: 'review',
        title: 'Review the checked task',
        executor: 'review',
        review: { target: 'codex', instruction: 'review-task', scope: 'task' },
        evidence: {
          kind: 'record',
          rule: 'task-review',
          change: '{name}',
          scope: 'task',
          task: '{taskId}',
          verdicts: ['PASS', 'ERROR'],
          path: `.dsh/workflows/records/task-review/{name}/tasks/{taskId}.json`,
        },
        next: 'end',
        blockTurnClose: true,
      },
    ],
  })
}

const reviewers = resolveReviewers({
  codex: { provider: 'codex-subagent', model: 'gpt-6-astra', reasoningEffort: 'xhigh' },
})

function reviewer() {
  const resolved = reviewers.codex
  if (resolved === undefined) throw new Error('test reviewer missing')
  return { id: 'codex', ...resolved }
}

function fenced(value: unknown): string {
  return `Review complete.\n\n\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\`\n`
}

const TASK_DIGEST = reviewDigest({ scope: 'task', specDigest: DIGEST })

const PASS_TEXT = fenced({ digest: TASK_DIGEST, verdict: 'PASS', findings: [] })

function runnerFor(text: string | (() => Promise<SubagentRunResult>)): SubagentRunner {
  return {
    run: async () =>
      typeof text === 'function' ? text() : { childId: 'child-1', completed: true, text },
  }
}

function baseRun(definition: Definition) {
  return createRun({
    definition: definition.id,
    trigger: 'turn.stopping',
    session: 'session-1',
    workspace: '/workspace',
    context: { name: 'auth', taskId: TASK_ID },
    steps: ['review'],
    now: 1_000,
  })
}

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'workflows-review-'))
  // A committed approval is written only for an active change.
  await mkdir(join(root, 'openspec', 'changes', 'auth'), { recursive: true })
  return root
}

async function invoke(
  root: string,
  runner: SubagentRunner,
  overrides: Partial<Parameters<typeof runReviewStep>[0]> = {},
) {
  const definition = taskDefinition()
  const step = definition.steps[0]
  if (step === undefined || step.review === undefined) throw new Error('test step missing')
  return runReviewStep({
    run: baseRun(definition),
    definition,
    step,
    reviewer: reviewer(),
    runner,
    context: { workspace: root, values: { name: 'auth', taskId: TASK_ID } },
    change: 'auth',
    task: { id: TASK_ID, number: '1.1', text: 'Do the thing' },
    prepared: { specDigest: DIGEST },
    timeoutMs: 5_000,
    session: 'session-1',
    now: 2_000,
    renderPrompt: () => 'test prompt',
    ...overrides,
  })
}

const TREE_BEFORE = 'a'.repeat(40)
const TREE_AFTER = 'b'.repeat(40)

function focusedDigest(tree: string): string {
  return reviewDigest({ scope: 'task', specDigest: DIGEST, tree })
}

function testFinding(overrides: Partial<ReviewFinding> = {}): ReviewFinding {
  return {
    severity: 'P1',
    class: 'missing-test',
    title: 'No regression',
    evidence: 'the test file does not cover it',
    fix: 'add the test',
    ...overrides,
  }
}

function taskRecordPath(): string {
  return localReviewRecordPath({
    definition: 'task-review',
    change: 'auth',
    scope: 'task',
    taskId: TASK_ID,
  })
}

async function writeRecordFile(root: string, path: string, value: unknown): Promise<void> {
  const file = join(root, path)
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

/** A settled task record carrying the shipped task-review identity. */
function settledTaskRecord(overrides: Partial<ReviewRecord> = {}): ReviewRecord {
  return {
    definition: 'task-review',
    rule: 'task-review',
    change: 'auth',
    phase: 'task',
    scope: 'task',
    taskId: TASK_ID,
    digest: TASK_DIGEST,
    verdict: 'FINDINGS',
    findings: [testFinding()],
    target: { provider: 'codex-subagent' },
    reviewer: 'codex',
    time: '2026-11-20T00:00:00.000Z',
    ...overrides,
  }
}

/** The shipped whole-spec review definition. */
function wholeDefinition(): Definition {
  return validateDefinition({
    v: 1,
    id: 'spec-review',
    name: 'Whole-spec review',
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'active', dedupe: 'turn' },
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
      gate: 'review',
      gateIdentity: 'spec-review',
    },
    steps: [
      {
        id: 'review',
        title: 'Review the whole change spec',
        executor: 'review',
        review: {
          target: 'codex',
          instruction: 'review-spec',
          scope: 'whole',
          phase: 'spec',
        },
        evidence: {
          kind: 'record',
          rule: 'spec-review',
          change: '{name}',
          phase: 'spec',
          scope: 'whole',
          verdicts: ['PASS', 'ERROR'],
          digest: 'current',
          path: '.dsh/workflows/records/spec-review/{name}/spec.json',
        },
        next: 'end',
        blockTurnClose: true,
      },
    ],
  })
}

async function writePriorFindings(
  root: string,
  prior: { digest: string; findings: readonly ReviewFinding[]; reviewedTree?: string },
): Promise<void> {
  const path = join(root, taskRecordPath())
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(
    path,
    `${JSON.stringify(
      {
        definition: 'task-review',
        rule: 'task-review',
        change: 'auth',
        phase: 'task',
        scope: 'task',
        taskId: TASK_ID,
        digest: prior.digest,
        verdict: 'FINDINGS',
        findings: prior.findings,
        target: { provider: 'codex-subagent' },
        reviewer: 'codex',
        time: '2026-11-14T00:00:00.000Z',
        ...(prior.reviewedTree === undefined ? {} : { reviewedTree: prior.reviewedTree }),
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
}

/** A fake git runner; the focused diff never touches the real repository in tests. */
function fakeGit(options: { statuses?: string; patch?: string; missingTree?: boolean } = {}): {
  calls: string[][]
  runGit: GitRunner
} {
  const calls: string[][] = []
  const runGit: GitRunner = async (args) => {
    calls.push([...args])
    if (args[0] === 'cat-file') {
      if (options.missingTree === true) throw new Error('fatal: Not a valid object name')
      return Buffer.from('')
    }
    if (args[0] === 'diff' && args.includes('--name-status')) {
      return Buffer.from(options.statuses ?? 'M\tsrc/engine.ts\n')
    }
    if (args[0] === 'diff') {
      return Buffer.from(
        options.patch ??
          'diff --git a/src/engine.ts b/src/engine.ts\n@@ -1 +1 @@\n-export const engine = 1\n+export const engine = 2\n',
      )
    }
    return Buffer.from('')
  }
  return { calls, runGit }
}

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('runReviewStep', () => {
  it('fails a changed live input even when the verdict itself is a PASS', async () => {
    const root = await workspace()
    roots.push(root)
    const result = await invoke(root, runnerFor(PASS_TEXT), {
      prepared: {
        specDigest: DIGEST,
        liveGuard: async () => '1 changed: src/engine.ts',
      },
    })
    expect(result.record?.verdict).toBe('ERROR')
    expect(result.record?.failureClass).toBe('reviewed-inputs-changed')
    expect(result.record?.error).toContain('src/engine.ts')
    expect(result.run.steps[0]?.state).not.toBe('done')
  })
  it('consumes an explicit start once the round publishes its verdict', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const explicitRun = {
      ...baseRun(definition),
      context: { name: 'auth', taskId: TASK_ID, explicitReview: true },
    }
    const result = await invoke(root, runnerFor(PASS_TEXT), { run: explicitRun })
    expect(result.error).toBeUndefined()
    // The bypass is consumed, but the covered-approval validation stays armed.
    expect(result.run.context.explicitReview).toBe(true)
    expect(result.run.context.explicitReviewConsumed).toBe(true)
  })

  it('writes the local record and the committed approval for a task PASS', async () => {
    const root = await workspace()
    roots.push(root)
    const result = await invoke(root, runnerFor(PASS_TEXT))
    expect(result.error).toBeUndefined()
    expect(result.run.steps[0]?.state).toBe('done')
    const local = await readFile(
      join(
        root,
        localReviewRecordPath({
          definition: 'task-review',
          change: 'auth',
          scope: 'task',
          taskId: TASK_ID,
        }),
      ),
      'utf8',
    )
    const record = JSON.parse(local) as ReviewRecord
    expect(record.verdict).toBe('PASS')
    expect(record.taskId).toBe(TASK_ID)
    expect(record.digest).toBe(TASK_DIGEST)
    const approval = JSON.parse(
      await readFile(join(root, portableApprovalPath('auth', TASK_ID)), 'utf8'),
    ) as Record<string, unknown>
    expect(approval).toEqual({
      rule: 'task-review',
      change: 'auth',
      scope: 'task',
      taskId: TASK_ID,
      digest: TASK_DIGEST,
      verdict: 'PASS',
      findings: [],
      target: {
        provider: 'codex-subagent',
        model: 'gpt-6-astra',
        reasoningEffort: 'xhigh',
      },
      time: '1970-01-01T00:00:02.000Z',
    })
  })

  it('publishes one approval per covered section task and preserves a matching one', async () => {
    const root = await workspace()
    roots.push(root)
    const section: SectionReview = {
      key: '1',
      title: '1. Compose the profile',
      recordId: 'fedcba9876543210',
      covered: [
        { id: '0123456789abcdef', number: '1.1', text: 'First covered' },
        { id: '1111111111111111', number: '1.2', text: 'Second covered' },
      ],
      unchecked: [],
    }
    const digest = sectionReviewDigest(section, DIGEST)
    const preservedPath = join(root, portableApprovalPath('auth', '0123456789abcdef'))
    await mkdir(join(preservedPath, '..'), { recursive: true })
    const preserved = `${JSON.stringify(
      {
        rule: 'task-review',
        change: 'auth',
        scope: 'task',
        taskId: '0123456789abcdef',
        digest: 'b'.repeat(64),
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent', model: 'gpt-6-astra', reasoningEffort: 'xhigh' },
        time: '2026-01-01T00:00:00.000Z',
      },
      null,
      2,
    )}\n`
    await writeFile(preservedPath, preserved, 'utf8')
    const result = await invoke(
      root,
      runnerFor(fenced({ digest, verdict: 'PASS', findings: [] })),
      {
        prepared: { specDigest: DIGEST, section },
        context: {
          workspace: root,
          values: {
            name: 'auth',
            taskId: section.recordId,
            taskIds: section.covered.map((task) => task.id),
          },
        },
        task: undefined,
      },
    )
    expect(result.run.steps[0]?.state).toBe('done')
    expect(result.record).toMatchObject({
      scope: 'task',
      taskId: section.recordId,
      section: '1',
      taskIds: section.covered.map((task) => task.id),
      digest,
    })
    // The matching approval stays byte-identical; the other covered task gets one.
    expect(await readFile(preservedPath, 'utf8')).toBe(preserved)
    const written = JSON.parse(
      await readFile(join(root, portableApprovalPath('auth', '1111111111111111')), 'utf8'),
    ) as Record<string, unknown>
    expect(written).toMatchObject({
      rule: 'task-review',
      change: 'auth',
      taskId: '1111111111111111',
      digest,
      verdict: 'PASS',
    })
  })

  it('publishes the committed approval before the local record', async () => {
    const root = await workspace()
    roots.push(root)
    const order: string[] = []
    const result = await invoke(root, runnerFor(PASS_TEXT), {
      writePortable: async (workspaceRoot, record) => {
        order.push('portable')
        return writePortableApproval(workspaceRoot, record)
      },
      writeLocal: async (workspaceRoot, record) => {
        order.push('local')
        return writeLocalReviewRecord(workspaceRoot, record)
      },
    })
    expect(result.run.steps[0]?.state).toBe('done')
    expect(order).toEqual(['portable', 'local'])
  })

  it('writes FINDINGS, publishes no approval, and keeps the step blocked', async () => {
    const root = await workspace()
    roots.push(root)
    const text = fenced({
      digest: TASK_DIGEST,
      verdict: 'FINDINGS',
      findings: [
        {
          severity: 'P1',
          class: 'missing-test',
          title: 'No regression',
          evidence: 'the test file does not cover it',
          fix: 'add the test',
        },
      ],
    })
    const result = await invoke(root, runnerFor(text))
    expect(result.run.steps[0]?.state).toBe('blocked')
    const record = JSON.parse(
      await readFile(
        join(
          root,
          localReviewRecordPath({
            definition: 'task-review',
            change: 'auth',
            scope: 'task',
            taskId: TASK_ID,
          }),
        ),
        'utf8',
      ),
    ) as ReviewRecord
    expect(record.verdict).toBe('FINDINGS')
    await expect(
      readFile(join(root, portableApprovalPath('auth', TASK_ID)), 'utf8'),
    ).rejects.toThrow()
  })

  it('writes an ERROR for an invalid verdict', async () => {
    const root = await workspace()
    roots.push(root)
    const result = await invoke(root, runnerFor('Prose only; no fenced block.'))
    expect(result.error).toContain('fenced JSON verdict')
    // An accepted ERROR is provisional, never a PASS settlement.
    expect(result.run.steps[0]?.state).toBe('failed')
    expect(result.run.steps[0]?.settlement?.verdict).toBe('ERROR')
    const record = JSON.parse(
      await readFile(
        join(
          root,
          localReviewRecordPath({
            definition: 'task-review',
            change: 'auth',
            scope: 'task',
            taskId: TASK_ID,
          }),
        ),
        'utf8',
      ),
    ) as ReviewRecord
    expect(record.verdict).toBe('ERROR')
    expect(record.failureClass).toBe('invalid-output')
  })

  it('writes an ERROR when the verdict digest is not the prepared digest', async () => {
    const root = await workspace()
    roots.push(root)
    const text = fenced({ digest: 'b'.repeat(64), verdict: 'PASS', findings: [] })
    const result = await invoke(root, runnerFor(text))
    expect(result.error).toContain('digest does not match')
    expect(result.run.steps[0]?.state).toBe('failed')
    expect(result.run.steps[0]?.settlement?.verdict).toBe('ERROR')
  })

  it('writes an ERROR when the provider cannot start', async () => {
    const root = await workspace()
    roots.push(root)
    const result = await invoke(
      root,
      runnerFor(async () => {
        throw new Error('provider "codex-subagent" is not registered')
      }),
    )
    expect(result.error).toContain('not registered')
    expect(result.run.steps[0]?.state).toBe('failed')
    expect(result.run.steps[0]?.settlement?.verdict).toBe('ERROR')
    const record = JSON.parse(
      await readFile(
        join(
          root,
          localReviewRecordPath({
            definition: 'task-review',
            change: 'auth',
            scope: 'task',
            taskId: TASK_ID,
          }),
        ),
        'utf8',
      ),
    ) as ReviewRecord
    expect(record.verdict).toBe('ERROR')
    // A missing provider is a permanent config failure, never a retryable start.
    expect(record.failureClass).toBe('config')
  })

  it('times out with an ERROR record', async () => {
    const root = await workspace()
    roots.push(root)
    const result = await invoke(
      root,
      { run: () => new Promise<SubagentRunResult>(() => undefined) },
      { timeoutMs: 10 },
    )
    expect(result.error).toContain('timed out')
    expect(result.run.steps[0]?.state).toBe('failed')
    expect(result.run.steps[0]?.settlement?.verdict).toBe('ERROR')
    const record = JSON.parse(
      await readFile(
        join(
          root,
          localReviewRecordPath({
            definition: 'task-review',
            change: 'auth',
            scope: 'task',
            taskId: TASK_ID,
          }),
        ),
        'utf8',
      ),
    ) as ReviewRecord
    expect(record.verdict).toBe('ERROR')
    expect(record.failureClass).toBe('timeout')
  })

  it('settles a matching ERROR as provisional when the step accepts only PASS', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('the task definition has no review step')
    const provisionalStep = {
      ...step,
      evidence: { ...(step.evidence as RecordEvidence), verdict: 'PASS', verdicts: undefined },
    }
    const result = await invoke(
      root,
      runnerFor(() => Promise.reject(new Error('provider down'))),
      { step: provisionalStep },
    )
    expect(result.record?.verdict).toBe('ERROR')
    const recordPath = localReviewRecordPath({
      definition: 'task-review',
      change: 'auth',
      scope: 'task',
      taskId: TASK_ID,
    })
    // Only a PASS completes a PASS-only step; the matching ERROR leaves it
    // failed with its record visible so the close stays allowed and retries.
    const settled = result.run.steps[0]
    expect(settled?.state).toBe('failed')
    expect(settled?.evidence?.path).toBe(recordPath)
    expect(settled?.reason).toContain('ERROR')
    expect(settled?.reason).toContain('retries the review')
    await expect(
      readFile(join(root, portableApprovalPath('auth', TASK_ID)), 'utf8'),
    ).rejects.toThrow()
  })

  it('names the explicit fresh round instead of an automatic retry for invalid output', async () => {
    const root = await workspace()
    roots.push(root)
    const result = await invoke(root, runnerFor('prose only, no fenced verdict'))
    expect(result.record?.verdict).toBe('ERROR')
    expect(result.record?.failureClass).toBe('invalid-output')
    const settled = result.run.steps[0]
    expect(settled?.state).toBe('failed')
    expect(settled?.reason).toContain('(invalid-output)')
    expect(settled?.reason).toContain('no automatic retry starts at this digest')
    expect(settled?.reason).toContain(`task: "${TASK_ID}"`)
    expect(settled?.reason).toContain('workflows(action: "start"')
    expect(settled?.reason).not.toContain('retries the review')
  })

  it('persists a bounded invalid-output ERROR for a verdict over the record bound', async () => {
    const root = await workspace()
    roots.push(root)
    const findings = Array.from({ length: 800 }, (_, index) => ({
      severity: 'P1',
      class: 'missing-test',
      title: `finding ${String(index)} ${'t'.repeat(1_900)}`,
      evidence: 'e'.repeat(2_000),
      fix: 'f'.repeat(2_000),
    }))
    const result = await invoke(
      root,
      runnerFor(fenced({ digest: TASK_DIGEST, verdict: 'FINDINGS', findings })),
    )
    // A verdict too large for its own record is unusable output: the unit gets
    // a bounded terminal ERROR record with its class, never a recordless failure.
    expect(result.record?.verdict).toBe('ERROR')
    expect(result.record?.failureClass).toBe('invalid-output')
    expect(result.error).toContain('record bound')
    const record = JSON.parse(await readFile(join(root, taskRecordPath()), 'utf8')) as ReviewRecord
    expect(record.verdict).toBe('ERROR')
    expect(record.failureClass).toBe('invalid-output')
    expect(String(record.error)).toContain('record bound')
    const step = result.run.steps[0]
    expect(step?.state).toBe('failed')
    expect(step?.reason).toContain('(invalid-output)')
    expect(step?.reason).toContain('no automatic retry')
  })

  it('settles from the publication that replaced this attempt, or leaves it unsettled', async () => {
    const root = await workspace()
    roots.push(root)
    const replacement = settledTaskRecord({
      verdict: 'FINDINGS',
      runId: 'other-run',
      findings: [
        testFinding({ class: 'security', title: 'one security gap' }),
        testFinding({ class: 'security', title: 'two security gaps' }),
        testFinding({ class: 'security', title: 'three security gaps' }),
      ],
    })
    const result = await invoke(root, runnerFor(PASS_TEXT), {
      writeLocal: async (workspace, record) => {
        const written = await writeLocalReviewRecord(workspace, record)
        if (written.ok) await writeRecordFile(workspace, taskRecordPath(), replacement)
        return written
      },
    })
    const step = result.run.steps[0]
    expect(step?.state).toBe('blocked')
    // The returned publication is the verified replacement, not the candidate.
    expect(result.record?.verdict).toBe('FINDINGS')
    expect(result.record?.findings).toHaveLength(3)
    expect(result.recordPath).toBe(taskRecordPath())
    expect(step?.settlement).toMatchObject({ verdict: 'FINDINGS', findings: 3 })
    expect(step?.reason).toContain('security')
    expect(step?.reason).not.toContain('missing-test')
    // A replaced publication that cannot be read leaves the candidate unsettled.
    const second = await workspace()
    roots.push(second)
    const unsettled = await invoke(second, runnerFor(PASS_TEXT), {
      writeLocal: async (workspace, record) => {
        const written = await writeLocalReviewRecord(workspace, record)
        if (written.ok) await rm(join(workspace, taskRecordPath()))
        return written
      },
    })
    const candidate = unsettled.run.steps[0]
    expect(candidate?.state).toBe('blocked')
    expect(candidate?.settlement).toBeUndefined()
    // Nothing verified: no publication is reported at all.
    expect(unsettled.record).toBeUndefined()
    expect(unsettled.recordPath).toBeUndefined()
  })

  it('publishes no PASS when the committed approval cannot be written', async () => {
    const root = await workspace()
    roots.push(root)
    const result = await invoke(root, runnerFor(PASS_TEXT), {
      writePortable: async () => ({ ok: false, error: 'disk full' }),
    })
    expect(result.error).toContain('disk full')
    // The publication failed, so the ERROR record leaves the step provisional
    // instead of recording a PASS settlement.
    expect(result.run.steps[0]?.state).toBe('failed')
    expect(result.run.steps[0]?.settlement?.verdict).toBe('ERROR')
    const local = JSON.parse(
      await readFile(
        join(
          root,
          localReviewRecordPath({
            definition: 'task-review',
            change: 'auth',
            scope: 'task',
            taskId: TASK_ID,
          }),
        ),
        'utf8',
      ),
    ) as ReviewRecord
    expect(local.verdict).toBe('ERROR')
    await expect(
      readFile(join(root, portableApprovalPath('auth', TASK_ID)), 'utf8'),
    ).rejects.toThrow()
  })
})

describe('focused re-review', () => {
  it('renders the complete prior findings and the diff from the prior reviewed tree', async () => {
    const root = await workspace()
    roots.push(root)
    const findings = [
      testFinding({ title: 'First failure', evidence: 'the first evidence', fix: 'the first fix' }),
      testFinding({
        severity: 'P0',
        class: 'security',
        title: 'Second failure',
        evidence: 'the second evidence',
        fix: 'the second fix',
      }),
    ]
    await writePriorFindings(root, {
      digest: reviewDigest({ scope: 'task', specDigest: DIGEST }),
      findings,
      reviewedTree: TREE_BEFORE,
    })
    const digest = focusedDigest(TREE_AFTER)
    const text = fenced({
      digest,
      verdict: 'PASS',
      previous: [
        { id: 'f1', status: 'closed' },
        { id: 'f2', status: 'closed' },
      ],
      findings: [],
    })
    let prompt = ''
    const result = await invoke(
      root,
      {
        run: async (request) => {
          prompt = request.prompt
          return { childId: 'child-1', completed: true, text }
        },
      },
      {
        prepared: { specDigest: DIGEST, tree: TREE_AFTER, reviewCwd: '/snapshot/run-1' },
        runGit: fakeGit({ statuses: 'M\tsrc/engine.ts\nA\tsrc/new.ts\n' }).runGit,
        renderPrompt: renderReviewPrompt,
      },
    )
    expect(result.run.steps[0]?.state).toBe('done')
    // The rendered inventory is after the bundled instruction and lists every
    // prior finding in full, keyed by its stable id.
    expect(prompt.lastIndexOf('## Previous findings')).toBeGreaterThan(
      prompt.indexOf('## Native review'),
    )
    for (const line of [
      'f1 [P1] (missing-test) First failure',
      'the first evidence',
      'the first fix',
      'f2 [P0] (security) Second failure',
      'the second evidence',
      'the second fix',
    ]) {
      expect(prompt).toContain(line)
    }
    expect(prompt.lastIndexOf('## Changes since the last review')).toBeGreaterThan(
      prompt.indexOf('## Native review'),
    )
    expect(prompt).toContain(`The prior reviewed tree is \`${TREE_BEFORE}\``)
    expect(prompt).toContain(`the current reviewed tree is \`${TREE_AFTER}\``)
    expect(prompt).toContain('- M\tsrc/engine.ts')
    expect(prompt).toContain('- A\tsrc/new.ts')
    expect(prompt).toContain('+export const engine = 2')
    expect(prompt).toContain('also return `previous`')
    expect(prompt).toContain('are outside this tree diff; read them in the current snapshot')
    const local = JSON.parse(await readFile(join(root, taskRecordPath()), 'utf8')) as ReviewRecord
    expect(local.reviewedTree).toBe(TREE_AFTER)
    expect(local.previous).toEqual([
      { id: 'f1', status: 'closed' },
      { id: 'f2', status: 'closed' },
    ])
    const approval = JSON.parse(
      await readFile(join(root, portableApprovalPath('auth', TASK_ID)), 'utf8'),
    ) as Record<string, unknown>
    expect(Object.keys(approval)).not.toContain('previous')
    expect(Object.keys(approval)).not.toContain('reviewedTree')
  })

  it('ignores prior findings from a record outside this unit identity', async () => {
    const root = await workspace()
    roots.push(root)
    // Wrong rule and phase at the unit's own path: the raw read would have
    // copied its findings into the focused prompt.
    await writeRecordFile(root, taskRecordPath(), {
      ...settledTaskRecord({
        digest: reviewDigest({ scope: 'task', specDigest: DIGEST }),
        reviewedTree: TREE_BEFORE,
      }),
      rule: 'integration-review',
      phase: 'integration',
    })
    let prompt = ''
    const result = await invoke(
      root,
      {
        run: async (request) => {
          prompt = request.prompt
          return {
            childId: 'child-1',
            completed: true,
            text: fenced({ digest: focusedDigest(TREE_AFTER), verdict: 'PASS', findings: [] }),
          }
        },
      },
      {
        prepared: { specDigest: DIGEST, tree: TREE_AFTER },
        runGit: fakeGit().runGit,
        renderPrompt: renderReviewPrompt,
      },
    )
    expect(result.run.steps[0]?.state).toBe('done')
    expect(prompt).toContain('## Native review')
    expect(prompt).not.toMatch(/^## Previous findings$/mu)
  })

  it('does not copy prior findings from a record linked outside the workspace', async () => {
    const root = await workspace()
    roots.push(root)
    const outside = await mkdtemp(join(tmpdir(), 'workflows-prior-outside-'))
    roots.push(outside)
    await writeRecordFile(
      outside,
      `${TASK_ID}.json`,
      settledTaskRecord({
        digest: reviewDigest({ scope: 'task', specDigest: DIGEST }),
        reviewedTree: TREE_BEFORE,
      }),
    )
    const tasks = join(root, '.dsh', 'workflows', 'records', 'task-review', 'auth', 'tasks')
    await mkdir(join(tasks, '..'), { recursive: true })
    await symlink(outside, tasks, 'junction')
    let prompt = ''
    let started = 0
    const result = await invoke(
      root,
      {
        run: async (request) => {
          started += 1
          prompt = request.prompt
          return {
            childId: 'child-1',
            completed: true,
            text: fenced({ digest: focusedDigest(TREE_AFTER), verdict: 'PASS', findings: [] }),
          }
        },
      },
      {
        prepared: { specDigest: DIGEST, tree: TREE_AFTER },
        runGit: fakeGit().runGit,
        renderPrompt: renderReviewPrompt,
      },
    )
    expect(started).toBe(1)
    expect(prompt).toContain('## Native review')
    expect(prompt).not.toMatch(/^## Previous findings$/mu)
    // The linked record store refuses the publication and writes nothing
    // outside the workspace.
    expect(result.error).toContain('link')
    expect((await readdir(outside)).sort()).toEqual([`${TASK_ID}.json`])
  })

  it('fails loud when the complete prior-finding inventory exceeds the prompt limit', async () => {
    const root = await workspace()
    roots.push(root)
    const findings = Array.from({ length: 90 }, (_unused, index) =>
      testFinding({
        title: `prior finding ${String(index)}`,
        evidence: 'e'.repeat(2_000),
        fix: 'f'.repeat(2_000),
      }),
    )
    await writePriorFindings(root, {
      digest: reviewDigest({ scope: 'task', specDigest: DIGEST }),
      findings,
      reviewedTree: TREE_BEFORE,
    })
    let started = 0
    const result = await invoke(
      root,
      {
        run: async () => {
          started += 1
          return { childId: 'child-1', completed: true, text: PASS_TEXT }
        },
      },
      {
        prepared: { specDigest: DIGEST, tree: TREE_AFTER },
        runGit: fakeGit().runGit,
      },
    )
    // The inventory is never truncated: the reviewer never starts and an ERROR
    // record names the cause.
    expect(started).toBe(0)
    expect(result.record?.verdict).toBe('ERROR')
    expect(result.record?.failureClass).toBe('config')
    expect(result.error).toContain('prior-finding inventory')
    expect(result.error).toContain('focused review limit')
    await expect(
      readFile(join(root, portableApprovalPath('auth', TASK_ID)), 'utf8'),
    ).rejects.toThrow()
  })

  it('falls back to the prior findings when the prior record carries no reviewed tree', async () => {
    const root = await workspace()
    roots.push(root)
    await writePriorFindings(root, {
      digest: reviewDigest({ scope: 'task', specDigest: DIGEST }),
      findings: [testFinding({ title: 'First failure' })],
    })
    const digest = focusedDigest(TREE_AFTER)
    let prompt = ''
    const result = await invoke(
      root,
      {
        run: async (request) => {
          prompt = request.prompt
          return {
            childId: 'child-1',
            completed: true,
            text: fenced({
              digest,
              verdict: 'PASS',
              previous: [{ id: 'f1', status: 'closed' }],
              findings: [],
            }),
          }
        },
      },
      {
        prepared: { specDigest: DIGEST, tree: TREE_AFTER },
        runGit: fakeGit().runGit,
        renderPrompt: renderReviewPrompt,
      },
    )
    expect(result.run.steps[0]?.state).toBe('done')
    expect(prompt).toContain(
      'The diff since the prior reviewed tree is unavailable: the prior review record carries no reviewed tree.',
    )
    expect(prompt).toContain('First failure')
    expect(result.record?.previous).toEqual([{ id: 'f1', status: 'closed' }])
  })

  it('names a missing prior tree object as the fallback cause', async () => {
    const root = await workspace()
    roots.push(root)
    await writePriorFindings(root, {
      digest: reviewDigest({ scope: 'task', specDigest: DIGEST }),
      findings: [testFinding({ title: 'First failure' })],
      reviewedTree: TREE_BEFORE,
    })
    const digest = focusedDigest(TREE_AFTER)
    let prompt = ''
    const result = await invoke(
      root,
      {
        run: async (request) => {
          prompt = request.prompt
          return {
            childId: 'child-1',
            completed: true,
            text: fenced({
              digest,
              verdict: 'PASS',
              previous: [{ id: 'f1', status: 'closed' }],
              findings: [],
            }),
          }
        },
      },
      {
        prepared: { specDigest: DIGEST, tree: TREE_AFTER },
        runGit: fakeGit({ missingTree: true }).runGit,
        renderPrompt: renderReviewPrompt,
      },
    )
    expect(result.run.steps[0]?.state).toBe('done')
    expect(prompt).toContain(
      'is no longer in the repository object database. Confirm the prior findings',
    )
  })

  it('bounds the changed-path list and the patch and names the snapshot checkout', async () => {
    const root = await workspace()
    roots.push(root)
    await writePriorFindings(root, {
      digest: reviewDigest({ scope: 'task', specDigest: DIGEST }),
      findings: [testFinding({ title: 'First failure' })],
      reviewedTree: TREE_BEFORE,
    })
    const digest = focusedDigest(TREE_AFTER)
    const statuses = Array.from(
      { length: 201 },
      (_unused, index) => `M\tsrc/file${String(index)}.ts`,
    ).join('\n')
    const patch = Array.from({ length: 500 }, (_unused, index) => `+line ${String(index)}`).join(
      '\n',
    )
    let prompt = ''
    const result = await invoke(
      root,
      {
        run: async (request) => {
          prompt = request.prompt
          return {
            childId: 'child-1',
            completed: true,
            text: fenced({
              digest,
              verdict: 'PASS',
              previous: [{ id: 'f1', status: 'closed' }],
              findings: [],
            }),
          }
        },
      },
      {
        prepared: { specDigest: DIGEST, tree: TREE_AFTER, reviewCwd: '/snapshot/run-1' },
        runGit: fakeGit({ statuses, patch }).runGit,
        renderPrompt: renderReviewPrompt,
      },
    )
    expect(result.run.steps[0]?.state).toBe('done')
    expect(prompt).toContain('Changed paths (the first 200; the list is bounded):')
    expect(prompt).toContain('- M\tsrc/file199.ts')
    expect(prompt).toContain('+line 399')
    expect(prompt).not.toContain('+line 400')
    expect(prompt).toContain(
      'The patch is truncated at the 400-line / 32 KiB bound; read the full change in the current snapshot checkout at /snapshot/run-1.',
    )
  })

  it('starts no reviewer when the run is cancelled during preparation', async () => {
    const root = await workspace()
    roots.push(root)
    let started = 0
    const result = await invoke(
      root,
      {
        run: async () => {
          started += 1
          return { childId: 'child-1', completed: true, text: PASS_TEXT }
        },
      },
      { cancelled: () => true },
    )
    expect(started).toBe(0)
    expect(result.discarded).toBe(true)
  })

  it('keeps a full review when the prior section covered a narrower set', async () => {
    const root = await workspace()
    roots.push(root)
    const changeDir = join(root, 'openspec', 'changes', 'auth')
    await mkdir(changeDir, { recursive: true })
    await writeFile(
      join(changeDir, 'tasks.md'),
      '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 First covered\n- [x] 1.2 Second covered\n- [x] 1.3 Third covered\n',
      'utf8',
    )
    const first = taskIdOf('First covered')
    const second = taskIdOf('Second covered')
    const third = taskIdOf('Third covered')
    const priorSection: SectionReview = {
      key: '1',
      title: '1. Engine',
      recordId: 'fedcba9876543210',
      covered: [
        { id: first, number: '1.1', text: 'First covered' },
        { id: second, number: '1.2', text: 'Second covered' },
      ],
      unchecked: [],
    }
    const recordPath = localReviewRecordPath({
      definition: 'task-review',
      change: 'auth',
      scope: 'task',
      taskId: priorSection.recordId,
    })
    await mkdir(join(root, recordPath, '..'), { recursive: true })
    await writeFile(
      join(root, recordPath),
      `${JSON.stringify(
        {
          definition: 'task-review',
          rule: 'task-review',
          change: 'auth',
          phase: 'task',
          scope: 'task',
          taskId: priorSection.recordId,
          section: '1',
          sectionTitle: '1. Engine',
          taskIds: [first, second],
          digest: sectionReviewDigest(priorSection, DIGEST),
          verdict: 'FINDINGS',
          findings: [testFinding({ title: 'First failure' })],
          reviewedTree: TREE_BEFORE,
          target: { provider: 'codex-subagent' },
          time: '2026-11-14T00:00:00.000Z',
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    const currentSection: SectionReview = {
      ...priorSection,
      covered: [...priorSection.covered, { id: third, number: '1.3', text: 'Third covered' }],
    }
    let prompt = ''
    const digest = sectionReviewDigest(currentSection, DIGEST, TREE_AFTER)
    // A section run carries the section record id as its task id, so the step
    // evidence path resolves to the section record.
    const definition = taskDefinition()
    const result = await runReviewStep({
      run: createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace: '/workspace',
        context: { name: 'auth', taskId: priorSection.recordId, section: '1' },
        steps: ['review'],
        now: 1_000,
      }),
      definition,
      step: definition.steps[0] as Definition['steps'][number],
      reviewer: reviewer(),
      runner: {
        run: async (request) => {
          prompt = request.prompt
          return {
            childId: 'child-1',
            completed: true,
            text: fenced({ digest, verdict: 'PASS', findings: [] }),
          }
        },
      },
      context: {
        workspace: root,
        values: {
          name: 'auth',
          taskId: priorSection.recordId,
          taskIds: [first, second, third],
        },
      },
      change: 'auth',
      prepared: { specDigest: DIGEST, tree: TREE_AFTER, section: currentSection },
      timeoutMs: 5_000,
      session: 'session-1',
      now: 2_000,
      runGit: fakeGit().runGit,
      renderPrompt: renderReviewPrompt,
    })
    // The newly checked task existed before the prior tree, so its defects are
    // outside the focused diff: the expanded section gets a full review.
    expect(result.run.steps[0]?.state).toBe('done')
    expect(prompt).not.toContain('The prior reviewed tree is')
    expect(prompt).not.toContain('also return `previous`')
  })

  it('renders the section inventory and diff and keeps the section key on a focused re-review', async () => {
    const root = await workspace()
    roots.push(root)
    const changeDir = join(root, 'openspec', 'changes', 'auth')
    await mkdir(changeDir, { recursive: true })
    await writeFile(
      join(changeDir, 'tasks.md'),
      '# Tasks\n\n## 1. Engine\n\n- [x] 1.1 First covered\n- [x] 1.2 Second covered\n',
      'utf8',
    )
    const first = taskIdOf('First covered')
    const second = taskIdOf('Second covered')
    const section: SectionReview = {
      key: '1',
      title: '1. Engine',
      recordId: 'fedcba9876543210',
      covered: [
        { id: first, number: '1.1', text: 'First covered' },
        { id: second, number: '1.2', text: 'Second covered' },
      ],
      unchecked: [],
    }
    const recordPath = localReviewRecordPath({
      definition: 'task-review',
      change: 'auth',
      scope: 'task',
      taskId: section.recordId,
    })
    await mkdir(join(root, recordPath, '..'), { recursive: true })
    await writeFile(
      join(root, recordPath),
      `${JSON.stringify(
        {
          definition: 'task-review',
          rule: 'task-review',
          change: 'auth',
          phase: 'task',
          scope: 'task',
          taskId: section.recordId,
          section: section.key,
          sectionTitle: section.title,
          taskIds: [first, second],
          digest: sectionReviewDigest(section, DIGEST),
          verdict: 'FINDINGS',
          findings: [testFinding({ title: 'Section failure' })],
          reviewedTree: TREE_BEFORE,
          target: { provider: 'codex-subagent' },
          time: '2026-11-14T00:00:00.000Z',
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    const digest = sectionReviewDigest(section, DIGEST, TREE_AFTER)
    let prompt = ''
    const definition = taskDefinition()
    const result = await runReviewStep({
      run: createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace: '/workspace',
        context: {
          name: 'auth',
          taskId: section.recordId,
          section: section.key,
          taskIds: [first, second],
        },
        steps: ['review'],
        now: 1_000,
      }),
      definition,
      step: definition.steps[0] as Definition['steps'][number],
      reviewer: reviewer(),
      runner: {
        run: async (request) => {
          prompt = request.prompt
          return {
            childId: 'child-1',
            completed: true,
            text: fenced({
              digest,
              verdict: 'PASS',
              previous: [{ id: 'f1', status: 'closed' }],
              findings: [],
            }),
          }
        },
      },
      context: {
        workspace: root,
        values: { name: 'auth', taskId: section.recordId, taskIds: [first, second] },
      },
      change: 'auth',
      prepared: { specDigest: DIGEST, tree: TREE_AFTER, section },
      timeoutMs: 5_000,
      session: 'session-1',
      now: 2_000,
      runGit: fakeGit().runGit,
      renderPrompt: renderReviewPrompt,
    })
    expect(result.run.steps[0]?.state).toBe('done')
    expect(prompt).toContain(`- Review key: review:auth:section:${section.key}`)
    expect(prompt).toContain('Section failure')
    expect(prompt).toContain('## Previous findings')
    expect(prompt).toContain('## Changes since the last review')
    expect(prompt).toContain('also return `previous`')
  })

  it('keeps the full prompt when no prior FINDINGS moved', async () => {
    const root = await workspace()
    roots.push(root)
    // A same-digest FINDINGS record keeps the existing path, not a focused one.
    await writePriorFindings(root, {
      digest: TASK_DIGEST,
      findings: [testFinding({ title: 'First failure' })],
      reviewedTree: TREE_BEFORE,
    })
    let prompt = ''
    await invoke(
      root,
      {
        run: async (request) => {
          prompt = request.prompt
          return { childId: 'child-1', completed: true, text: PASS_TEXT }
        },
      },
      { renderPrompt: renderReviewPrompt },
    )
    expect(prompt).not.toContain('also return `previous`')
    expect(prompt).not.toContain('The prior reviewed tree is')
    const local = JSON.parse(await readFile(join(root, taskRecordPath()), 'utf8')) as ReviewRecord
    expect(local.previous).toBeUndefined()
  })

  it('confirms duplicate prior titles by id and stores the confirmations locally', async () => {
    const root = await workspace()
    roots.push(root)
    // Both prior titles sanitize to the same text; only the positional ids
    // distinguish them.
    await writePriorFindings(root, {
      digest: reviewDigest({ scope: 'task', specDigest: DIGEST }),
      findings: [testFinding({ title: '[path]' }), testFinding({ title: '[path]' })],
      reviewedTree: TREE_BEFORE,
    })
    const digest = focusedDigest(TREE_AFTER)
    const text = fenced({
      digest,
      verdict: 'FINDINGS',
      previous: [
        { id: 'f1', status: 'open' },
        { id: 'f2', status: 'closed' },
      ],
      findings: [
        {
          severity: 'P1',
          class: 'missing-test',
          title: 'Still failing',
          evidence: 'the first evidence still holds',
          fix: 'finish the fix',
          previousId: 'f1',
        },
      ],
    })
    const result = await invoke(root, runnerFor(text), {
      prepared: { specDigest: DIGEST, tree: TREE_AFTER },
      runGit: fakeGit().runGit,
    })
    expect(result.run.steps[0]?.state).toBe('blocked')
    const local = JSON.parse(await readFile(join(root, taskRecordPath()), 'utf8')) as ReviewRecord
    expect(local.previous).toEqual([
      { id: 'f1', status: 'open' },
      { id: 'f2', status: 'closed' },
    ])
    expect(local.findings).toHaveLength(1)
  })
})

describe('parseReviewVerdict', () => {
  it('rejects two fenced blocks and an invalid severity', () => {
    expect(parseReviewVerdict(`${PASS_TEXT}\n${PASS_TEXT}`, DIGEST).ok).toBe(false)
    const bad = fenced({
      digest: DIGEST,
      verdict: 'FINDINGS',
      findings: [{ severity: 'P2', title: 't', evidence: 'e', fix: 'f' }],
    })
    expect(parseReviewVerdict(bad, DIGEST).ok).toBe(false)
  })

  it('resolves a configured fallback reviewer and rejects an unknown one', () => {
    const map = resolveReviewers({
      codex: { provider: 'codex-subagent', fallback: 'flash' },
      flash: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'max' },
    })
    expect(map.codex?.fallback).toBe('flash')
    const resolved = resolveReviewer(map, 'codex')
    expect(resolved.ok && resolved.reviewer.fallback).toBe('flash')
    expect(() =>
      resolveReviewers({ codex: { provider: 'codex-subagent', fallback: 'missing' } }),
    ).toThrow(/unknown reviewer/u)
  })

  it('records the effective model and effort supplied through agentOptions', async () => {
    const root = await workspace()
    roots.push(root)
    const map = resolveReviewers({
      codex: {
        provider: 'codex-subagent',
        agentOptions: { model: 'gpt-alt', reasoningEffort: 'high' },
      },
    })
    const reviewer = { id: 'codex', ...(map.codex as NonNullable<typeof map.codex>) }
    const received: Array<Readonly<Record<string, unknown>> | undefined> = []
    const result = await invoke(
      root,
      {
        run: async (request) => {
          received.push(request.agentOptions)
          return { childId: 'child-1', completed: true, text: PASS_TEXT }
        },
      },
      { reviewer },
    )
    expect(result.error).toBeUndefined()
    expect(received[0]).toEqual({ model: 'gpt-alt', reasoningEffort: 'high' })
    const local = JSON.parse(
      await readFile(
        join(
          root,
          localReviewRecordPath({
            definition: 'task-review',
            change: 'auth',
            scope: 'task',
            taskId: TASK_ID,
          }),
        ),
        'utf8',
      ),
    ) as ReviewRecord
    expect(local.target).toEqual({
      provider: 'codex-subagent',
      model: 'gpt-alt',
      reasoningEffort: 'high',
    })
  })

  it('resolves the shipped spawn reviewer with the internal codex-cli route', async () => {
    const root = await workspace()
    roots.push(root)
    const map = resolveReviewers({
      codex: {
        provider: 'spawn',
        agentOptions: { provider: 'codex-cli' },
        model: 'gpt-6.2-astra',
        reasoningEffort: 'xhigh',
        fallback: 'flash',
      },
      flash: { provider: 'spawn', model: 'deepseek-flash', reasoningEffort: 'max' },
    })
    const resolved = resolveReviewer(map, 'codex')
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return
    expect(resolved.reviewer).toMatchObject({
      provider: 'spawn',
      model: 'gpt-6.2-astra',
      reasoningEffort: 'xhigh',
      agentOptions: { provider: 'codex-cli' },
      fallback: 'flash',
    })
    const received: Array<Parameters<SubagentRunner['run']>[0]> = []
    const result = await invoke(
      root,
      {
        run: async (request) => {
          received.push(request)
          return { childId: 'child-1', completed: true, text: PASS_TEXT }
        },
      },
      { reviewer: resolved.reviewer },
    )
    expect(result.error).toBeUndefined()
    expect(received[0]).toMatchObject({
      provider: 'spawn',
      model: 'gpt-6.2-astra',
      reasoningEffort: 'xhigh',
      agentOptions: { provider: 'codex-cli' },
    })
  })

  it('passes the stable review unit key to the runner as its role identity', async () => {
    const root = await workspace()
    roots.push(root)
    const received: Array<Parameters<SubagentRunner['run']>[0]> = []
    const result = await invoke(root, {
      run: async (request) => {
        received.push(request)
        return { childId: 'child-1', completed: true, text: PASS_TEXT }
      },
    })
    expect(result.error).toBeUndefined()
    expect(received[0]?.role).toEqual({
      workspace: root,
      unit: `review:auth:task:${TASK_ID}`,
    })
  })

  it('accepts one fenced block and normalizes an unknown class', () => {
    const text = fenced({
      digest: DIGEST,
      verdict: 'FINDINGS',
      findings: [{ severity: 'P0', class: 'made-up', title: 't', evidence: 'e', fix: 'f' }],
    })
    const parsed = parseReviewVerdict(text, DIGEST)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.findings[0]?.class).toBe('other')
  })
})

describe('parseReviewVerdict focused confirmations', () => {
  const PRIOR_IDS = ['f1', 'f2'] as const
  const previous = [
    { id: 'f1', status: 'closed' },
    { id: 'f2', status: 'closed' },
  ]

  it('returns one confirmation per prior id and requires every one closed for PASS', () => {
    const parsed = parseReviewVerdict(
      fenced({ digest: DIGEST, verdict: 'PASS', previous, findings: [] }),
      DIGEST,
      PRIOR_IDS,
    )
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.previous).toEqual(previous)
    const open = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'PASS',
        previous: [
          { id: 'f1', status: 'open', severity: 'P0' },
          { id: 'f2', status: 'closed' },
        ],
        findings: [
          {
            id: 'f3',
            severity: 'P0',
            class: 'api-contract',
            title: 't',
            evidence: 'e',
            fix: 'f',
            previousId: 'f1',
          },
        ],
      }),
      DIGEST,
      PRIOR_IDS,
    )
    expect(open.ok).toBe(false)
    if (!open.ok) expect(open.error).toContain('severity "P1"')
  })

  it('accepts an open prior id repeated by exactly one finding with previousId', () => {
    const parsed = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'FINDINGS',
        previous: [
          { id: 'f1', status: 'open' },
          { id: 'f2', status: 'closed' },
        ],
        findings: [
          {
            severity: 'P1',
            class: 'missing-test',
            title: 'Still failing',
            evidence: 'the first evidence still holds',
            fix: 'finish the fix',
            previousId: 'f1',
          },
        ],
      }),
      DIGEST,
      PRIOR_IDS,
    )
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.verdict).toBe('FINDINGS')
      expect(parsed.previous).toEqual([
        { id: 'f1', status: 'open' },
        { id: 'f2', status: 'closed' },
      ])
    }
  })

  it('rejects missing, duplicate, and unknown confirmation ids', () => {
    const run = (entries: unknown[]): ReturnType<typeof parseReviewVerdict> =>
      parseReviewVerdict(
        fenced({ digest: DIGEST, verdict: 'PASS', previous: entries, findings: [] }),
        DIGEST,
        PRIOR_IDS,
      )
    const missing = run([{ id: 'f1', status: 'closed' }])
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error).toContain('omits prior finding id(s) f2')
    const duplicate = run([
      { id: 'f1', status: 'closed' },
      { id: 'f1', status: 'closed' },
    ])
    expect(duplicate.ok).toBe(false)
    if (!duplicate.ok) expect(duplicate.error).toContain('repeats prior finding id "f1"')
    const unknown = run([
      { id: 'f1', status: 'closed' },
      { id: 'f9', status: 'closed' },
    ])
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.error).toContain('unknown prior finding id "f9"')
  })

  it('rejects a finding that names a closed prior id', () => {
    const parsed = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'FINDINGS',
        previous,
        findings: [{ severity: 'P1', title: 't', evidence: 'e', fix: 'f', previousId: 'f1' }],
      }),
      DIGEST,
      PRIOR_IDS,
    )
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.error).toContain('that confirmation is "closed"')
  })

  it('rejects an open prior id with no finding or with two findings', () => {
    const base = {
      digest: DIGEST,
      verdict: 'FINDINGS',
      previous: [
        { id: 'f1', status: 'open' },
        { id: 'f2', status: 'closed' },
      ],
    }
    const unnamed = parseReviewVerdict(
      fenced({
        ...base,
        findings: [{ severity: 'P1', title: 'new', evidence: 'e', fix: 'f' }],
      }),
      DIGEST,
      PRIOR_IDS,
    )
    expect(unnamed.ok).toBe(false)
    if (!unnamed.ok) expect(unnamed.error).toContain('"f1" is not named by a finding')
    const repeated = parseReviewVerdict(
      fenced({
        ...base,
        findings: [
          { severity: 'P1', title: 'a', evidence: 'e', fix: 'f', previousId: 'f1' },
          { severity: 'P1', title: 'b', evidence: 'e', fix: 'f', previousId: 'f1' },
        ],
      }),
      DIGEST,
      PRIOR_IDS,
    )
    expect(repeated.ok).toBe(false)
    if (!repeated.ok) expect(repeated.error).toContain('is named by 2 findings')
  })

  it('ignores previous and previousId without prior ids', () => {
    const parsed = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'PASS',
        previous: [{ id: 'f9', status: 'open' }],
        findings: [],
      }),
      DIGEST,
    )
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.previous).toBeUndefined()
    const finding = parseReviewVerdict(
      fenced({
        digest: DIGEST,
        verdict: 'FINDINGS',
        findings: [{ severity: 'P1', title: 't', evidence: 'e', fix: 'f', previousId: 'f1' }],
      }),
      DIGEST,
    )
    expect(finding.ok).toBe(true)
  })
})

it('binds a task digest to the frozen change-artifact digest', () => {
  const first = reviewDigest({
    scope: 'task',
    specDigest: 'a'.repeat(64),
    tree: 'tree',
    artifactDigest: 'first',
  })
  const second = reviewDigest({
    scope: 'task',
    specDigest: 'a'.repeat(64),
    tree: 'tree',
    artifactDigest: 'second',
  })
  expect(first).not.toBe(second)
  expect(first).toHaveLength(64)
})
describe('review record store', () => {
  const record: ReviewRecord = {
    definition: 'task-review',
    rule: 'task-review',
    change: 'auth',
    phase: 'task',
    scope: 'task',
    taskId: TASK_ID,
    digest: DIGEST,
    verdict: 'PASS',
    findings: [],
    target: { provider: 'codex-subagent' },
    reviewer: 'codex',
    session: 'session-1',
    runId: 'run-1',
    time: '2026-11-14T00:00:00.000Z',
  }

  it('derives the whole and task record paths', () => {
    expect(
      localReviewRecordPath({
        definition: 'spec-review',
        change: 'auth',
        scope: 'whole',
        phase: 'spec',
      }),
    ).toBe('.dsh/workflows/records/spec-review/auth/spec.json')
    expect(
      localReviewRecordPath({
        definition: 'task-review',
        change: 'auth',
        scope: 'task',
        taskId: TASK_ID,
      }),
    ).toBe(`.dsh/workflows/records/task-review/auth/tasks/${TASK_ID}.json`)
    expect(portableApprovalPath('auth', TASK_ID)).toBe(
      `openspec/changes/auth/reviews/${TASK_ID}.json`,
    )
  })

  it('keeps the committed approval to the sanitized field set', async () => {
    const root = await workspace()
    roots.push(root)
    expect((await writePortableApproval(root, record)).ok).toBe(true)
    const approval = JSON.parse(
      await readFile(join(root, portableApprovalPath('auth', TASK_ID)), 'utf8'),
    ) as Record<string, unknown>
    expect(Object.keys(approval)).toEqual([
      'rule',
      'change',
      'scope',
      'taskId',
      'digest',
      'verdict',
      'findings',
      'target',
      'time',
    ])
    expect(approval.session).toBeUndefined()
    expect(approval.runId).toBeUndefined()
    expect(approval.definition).toBeUndefined()
    expect((await writeLocalReviewRecord(root, record)).ok).toBe(true)
    const local = JSON.parse(
      await readFile(join(root, localReviewRecordPath(record)), 'utf8'),
    ) as Record<string, unknown>
    expect(local.definition).toBe('task-review')
    expect(local.runId).toBe('run-1')
  })

  it('refuses a committed approval for a change that is no longer active', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workflows-review-'))
    roots.push(root)
    const written = await writePortableApproval(root, record)
    if (written.ok) throw new Error('the late approval must not be written')
    expect(written.error).toContain('not active')
    // A late verdict must not recreate the archived change's directory.
    expect(await readdir(join(root, 'openspec', 'changes')).catch(() => [])).toEqual([])
  })

  it('does not create a missing change ancestor for a late publication', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workflows-review-'))
    roots.push(root)
    // The change directory is gone when the write runs: the in-place writer must
    // not recreate it, so the race in the existence check cannot resurrect it.
    await expect(
      writeReviewFileAtomic(
        join(root, 'openspec', 'changes', 'auth', 'reviews', '1111111111111111.json'),
        '{}\n',
        undefined,
        false,
      ),
    ).rejects.toThrow()
    expect(await readdir(join(root, 'openspec', 'changes')).catch(() => [])).toEqual([])
  })

  it('writes the reviewed tree and confirmations to the local record only', async () => {
    const root = await workspace()
    roots.push(root)
    const focused: ReviewRecord = {
      ...record,
      reviewedTree: TREE_AFTER,
      previous: [{ id: 'f1', status: 'closed' }],
    }
    expect((await writePortableApproval(root, focused)).ok).toBe(true)
    // The committed approval keeps the pre-focus field set, order, and bytes.
    const expected = `${JSON.stringify(
      {
        rule: 'task-review',
        change: 'auth',
        scope: 'task',
        taskId: TASK_ID,
        digest: DIGEST,
        verdict: 'PASS',
        findings: [],
        target: { provider: 'codex-subagent' },
        time: '2026-11-14T00:00:00.000Z',
      },
      null,
      2,
    )}\n`
    expect(await readFile(join(root, portableApprovalPath('auth', TASK_ID)), 'utf8')).toBe(expected)
    expect((await writeLocalReviewRecord(root, focused)).ok).toBe(true)
    const local = JSON.parse(
      await readFile(join(root, localReviewRecordPath(focused)), 'utf8'),
    ) as ReviewRecord
    expect(local.reviewedTree).toBe(TREE_AFTER)
    expect(local.previous).toEqual([{ id: 'f1', status: 'closed' }])
  })

  it('renders the bundled instruction with the change, task, and digest', async () => {
    const root = await workspace()
    roots.push(root)
    let prompt = ''
    await invoke(
      root,
      {
        run: async (request) => {
          prompt = request.prompt
          return { childId: 'child-1', completed: true, text: PASS_TEXT }
        },
      },
      { renderPrompt: renderReviewPrompt },
    )
    expect(prompt).toContain('# Task-scoped review')
    expect(prompt).toContain('- Rule: task-review')
    expect(prompt).toContain('- Change: auth')
    expect(prompt).toContain('1.1 Do the thing')
    expect(prompt).toContain(TASK_ID)
    expect(prompt).toContain(TASK_DIGEST)
  })

  it('renders the stable unit key for a task, a section, and a whole-scope prompt', () => {
    const common = {
      instruction: 'review-task',
      rule: 'task-review',
      change: 'auth',
      digest: TASK_DIGEST,
      snapshot: true,
    }
    const task = renderReviewPrompt({
      ...common,
      scope: 'task',
      task: { id: TASK_ID, number: '1.1', text: 'Do the thing' },
      extra: 'Read the change artifacts.',
    })
    expect(task).toContain(`- Review key: review:auth:task:${TASK_ID}`)
    expect(task).toContain(`- Digest: ${TASK_DIGEST}`)
    // The provider requires both lines before the prompt's context section.
    expect(task.indexOf('- Review key:')).toBeGreaterThan(task.indexOf('- Digest:'))
    expect(task.indexOf('- Review key:')).toBeLessThan(task.indexOf('## Context'))
    const sectionValue: SectionReview = {
      key: '1 Engine setup',
      title: '1. Engine setup',
      recordId: 'fedcba9876543210',
      covered: [],
      unchecked: [],
    }
    const section = renderReviewPrompt({ ...common, scope: 'task', section: sectionValue })
    expect(section).toContain('- Review key: review:auth:section:1 Engine setup')
    // A heading line break cannot split the parsed review-key line.
    const multiline = renderReviewPrompt({
      ...common,
      scope: 'task',
      section: { ...sectionValue, key: '1\nEngine' },
    })
    expect(multiline).toContain('- Review key: review:auth:section:1 Engine')
    expect(multiline).not.toContain('review:auth:section:1\nEngine')
    const integration = renderReviewPrompt({
      ...common,
      instruction: 'review-integration',
      rule: 'integration-review',
      scope: 'whole',
      phase: 'integration',
    })
    expect(integration).toContain('- Review key: review:auth:whole:integration')
    const spec = renderReviewPrompt({
      ...common,
      instruction: 'review-spec',
      rule: 'spec-review',
      scope: 'whole',
    })
    expect(spec).toContain('- Review key: review:auth:whole:spec')
  })

  it('builds distinct bounded previews from the assignment before the instruction prefix', () => {
    const common = {
      instruction: 'review-task',
      rule: 'task-review',
      change: 'auth',
      digest: TASK_DIGEST,
      snapshot: true,
    }
    const firstTask = { id: 'a'.repeat(16), number: '1.1', text: 'First task' }
    const secondTask = { id: 'b'.repeat(16), number: '1.2', text: 'Second task' }
    const first = renderReviewPreview({ ...common, scope: 'task', task: firstTask }, 2)
    const second = renderReviewPreview({ ...common, scope: 'task', task: secondTask }, 2)
    expect(first).toContain('Change: auth')
    expect(first).toContain('Task: 1.1 First task')
    expect(first).toContain(`Task id: ${firstTask.id}`)
    expect(first).toContain('Attempt: 2')
    expect(second).toContain('Task: 1.2 Second task')
    expect(second).toContain(`Task id: ${secondTask.id}`)
    expect(second).not.toBe(first)
    // The production full prompt starts with the shared bundled instruction:
    // its first 2,000 characters are identical for two different tasks, which
    // is why the preview is built from the assignment fields instead.
    const fullFirst = renderReviewPrompt({ ...common, scope: 'task', task: firstTask })
    const fullSecond = renderReviewPrompt({ ...common, scope: 'task', task: secondTask })
    expect(fullFirst.slice(0, 2_000)).toBe(fullSecond.slice(0, 2_000))
    // Capping happens after the identifying fields, so a long task text cannot
    // hide the task or the change.
    const long = renderReviewPreview(
      {
        ...common,
        scope: 'task',
        task: { id: 'c'.repeat(16), number: '9.9', text: 'x'.repeat(4_000) },
      },
      1,
    )
    expect(long.length).toBeLessThanOrEqual(2_000)
    expect(long).toContain('Change: auth')
    expect(long).toContain(`Task id: ${'c'.repeat(16)}`)
    // A quoted credential is redacted before either display cap.
    const credentialTask = renderReviewPreview({
      ...common,
      scope: 'task',
      task: {
        id: 'd'.repeat(16),
        number: '9.9',
        text: `${'x'.repeat(420)} token="${'S'.repeat(120)}"`,
      },
    })
    expect(credentialTask).toContain('[secret]')
    expect(credentialTask).not.toContain('S'.repeat(8))
    const credentialSection = renderReviewPreview({
      ...common,
      scope: 'task',
      section: {
        key: '1',
        title: `${'y'.repeat(260)} password="${'P'.repeat(100)}"`,
        recordId: 'e'.repeat(16),
        covered: [],
        unchecked: [],
      },
    })
    expect(credentialSection).toContain('[secret]')
    expect(credentialSection).not.toContain('P'.repeat(8))
    // A workspace path containing a space is replaced exactly, before the
    // generic redaction can split it and leave directory names behind. The
    // path is built without a literal drive prefix, since validate:repo rejects
    // absolute machine paths in tracked files; the task text uses the
    // lowercase, forward-slash spelling.
    const backslash = String.fromCharCode(92)
    const workspace = ['D:', 'Team Projects', 'PrivateRepo'].join(backslash)
    // The task text mixes separators and casing.
    const written = ('D:' + backslash + 'Team Projects/PrivateRepo').toLowerCase()
    const workspaceTask = renderReviewPreview(
      {
        ...common,
        scope: 'task',
        task: {
          id: 'f'.repeat(16),
          number: '9.9',
          text: `Read ${written}/src/secret.ts before reviewing.`,
        },
      },
      1,
      workspace,
    )
    expect(workspaceTask).toContain('[path]')
    expect(workspaceTask).not.toContain('PrivateRepo')
    expect(workspaceTask).not.toContain('privaterepo')
    // An unnumbered section's key derives from its heading; both occurrences in
    // the assembled preview must be redacted as well.
    const keyed = renderReviewPreview(
      {
        ...common,
        scope: 'task',
        section: {
          key: `D:${backslash}Team Projects/PrivateRepo`,
          title: 'Section',
          recordId: 'e'.repeat(16),
          covered: [],
          unchecked: [],
        },
      },
      1,
      workspace,
    )
    expect(keyed).toContain('[path]')
    expect(keyed).not.toContain('PrivateRepo')
    expect(keyed).not.toContain('privaterepo')
    // A long heading key is shortened before the preview; the review key uses
    // the section record id, so a cut-through path cannot leak its tail.
    const longKey = `${'x'.repeat(130)}-D:${backslash}Team Projects/PrivateRepo/work`
    const longKeyed = renderReviewPreview(
      {
        ...common,
        scope: 'task',
        section: {
          key: longKey,
          title: 'Section',
          recordId: 'e'.repeat(16),
          covered: [],
          unchecked: [],
        },
      },
      1,
      workspace,
    )
    expect(longKeyed).not.toContain('PrivateRepo')
    expect(longKeyed).toContain('e'.repeat(16))
  })

  it('keeps the same unit key across two rounds at different digests', async () => {
    const root = await workspace()
    roots.push(root)
    const prompts: string[] = []
    const runner: SubagentRunner = {
      run: async (request) => {
        prompts.push(request.prompt)
        const digest = /^- Digest: ([a-f0-9]{64})$/mu.exec(request.prompt)?.[1] ?? ''
        return {
          childId: 'child-1',
          completed: true,
          text: fenced({ digest, verdict: 'PASS', findings: [] }),
        }
      },
    }
    const first = await invoke(root, runner, {
      prepared: { specDigest: DIGEST },
      renderPrompt: renderReviewPrompt,
    })
    expect(first.run.steps[0]?.state).toBe('done')
    // The second round reviews the moved tree: same unit, new digest.
    const second = await invoke(root, runner, {
      prepared: { specDigest: DIGEST, tree: TREE_AFTER },
      renderPrompt: renderReviewPrompt,
    })
    expect(second.run.steps[0]?.state).toBe('done')
    const keyOf = (prompt: string): string | undefined =>
      /^- Review key: (review:[^\r\n]+)$/mu.exec(prompt)?.[1]
    expect(keyOf(prompts[0] ?? '')).toBe(`review:auth:task:${TASK_ID}`)
    expect(keyOf(prompts[1] ?? '')).toBe(keyOf(prompts[0] ?? ''))
  })

  it('names the missing reviewer and its config remedy', () => {
    const missing = resolveReviewer({}, 'codex')
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error).toContain('reviewers.codex')
    const found = resolveReviewer(reviewers, 'codex')
    expect(found.ok).toBe(true)
    if (found.ok) expect(found.reviewer.provider).toBe('codex-subagent')
  })
})

describe('record write boundary', () => {
  const boundaryRecord: ReviewRecord = {
    definition: 'task-review',
    rule: 'task-review',
    change: 'auth',
    phase: 'task',
    scope: 'task',
    taskId: TASK_ID,
    digest: DIGEST,
    verdict: 'PASS',
    findings: [],
    target: { provider: 'codex-subagent' },
    reviewer: 'codex',
    session: 'session-1',
    runId: 'run-1',
    time: '2026-11-14T00:00:00.000Z',
  }

  it('refuses a linked local record store and publishes nothing outside', async () => {
    const root = await workspace()
    roots.push(root)
    const outside = await mkdtemp(join(tmpdir(), 'workflows-review-outside-'))
    roots.push(outside)
    await mkdir(join(root, '.dsh', 'workflows'), { recursive: true })
    await symlink(outside, join(root, '.dsh', 'workflows', 'records'), 'junction')
    const written = await writeLocalReviewRecord(root, boundaryRecord)
    expect(written.ok).toBe(false)
    if (!written.ok) expect(written.error).toContain('link')
    expect(await readdir(outside)).toEqual([])
  })

  it('refuses a linked committed approval directory and publishes nothing outside', async () => {
    const root = await workspace()
    roots.push(root)
    const outside = await mkdtemp(join(tmpdir(), 'workflows-approval-outside-'))
    roots.push(outside)
    const changeDir = join(root, 'openspec', 'changes', 'auth')
    await mkdir(changeDir, { recursive: true })
    await symlink(outside, join(changeDir, 'reviews'), 'junction')
    const written = await writePortableApproval(root, boundaryRecord)
    expect(written.ok).toBe(false)
    if (!written.ok) expect(written.error).toContain('link')
    expect(await readdir(outside)).toEqual([])
  })

  it('refuses a linked change directory before creating its reviews leaf', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workflows-approval-ancestor-'))
    roots.push(root)
    const outside = await mkdtemp(join(tmpdir(), 'workflows-approval-ancestor-outside-'))
    roots.push(outside)
    const changes = join(root, 'openspec', 'changes')
    await mkdir(changes, { recursive: true })
    // A junction change directory with no reviews child: creating the leaf
    // before the containment walk would create it outside the workspace.
    await symlink(outside, join(changes, 'auth'), 'junction')
    const written = await writePortableApproval(root, boundaryRecord)
    expect(written.ok).toBe(false)
    if (!written.ok) expect(written.error).toContain('link')
    expect(await readdir(outside)).toEqual([])
  })
})

describe('record path identity and portable target boundary', () => {
  it('uses the definition id for the local directory, not the rule', async () => {
    const root = await workspace()
    roots.push(root)
    const first = localReviewRecordPath({
      definition: 'task-review-copy',
      change: 'auth',
      scope: 'task',
      taskId: TASK_ID,
    })
    expect(first).toContain('/task-review-copy/')
    const record: ReviewRecord = {
      definition: 'task-review-copy',
      rule: 'task-review',
      change: 'auth',
      phase: 'task',
      scope: 'task',
      taskId: TASK_ID,
      digest: DIGEST,
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent' },
      reviewer: 'codex',
      time: '2026-11-14T00:00:00.000Z',
    }
    expect((await writeLocalReviewRecord(root, record)).ok).toBe(true)
    const written = JSON.parse(await readFile(join(root, first), 'utf8')) as ReviewRecord
    expect(written.rule).toBe('task-review')
    expect(written.definition).toBe('task-review-copy')
  })

  it('rejects a reviewer machine path at load and an unsafe approval target at publication', async () => {
    expect(() => resolveReviewers({ codex: { provider: 'p', model: '/models/x.gguf' } })).toThrow(
      /machine path/u,
    )
    const windowsModel = ['C', ':', '\\models\\x'].join('')
    expect(() =>
      resolveReviewers({ codex: { provider: 'p', agentOptions: { model: windowsModel } } }),
    ).toThrow(/machine path/u)
    const root = await workspace()
    roots.push(root)
    const unsafe: ReviewRecord = {
      definition: 'task-review',
      rule: 'task-review',
      change: 'auth',
      phase: 'task',
      scope: 'task',
      taskId: TASK_ID,
      digest: DIGEST,
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent', model: '/models/x.gguf' },
      reviewer: 'codex',
      time: '2026-11-14T00:00:00.000Z',
    }
    const written = await writePortableApproval(root, unsafe)
    expect(written.ok).toBe(false)
    if (!written.ok) expect(written.error).toContain('machine path')
  })

  it('writes an approval the unchanged portable parser accepts', async () => {
    const root = await workspace()
    roots.push(root)
    const record: ReviewRecord = {
      definition: 'task-review',
      rule: 'task-review',
      change: 'auth',
      phase: 'task',
      scope: 'task',
      taskId: TASK_ID,
      digest: DIGEST,
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent', model: 'gpt-6-astra', reasoningEffort: 'xhigh' },
      reviewer: 'codex',
      time: '2026-11-14T00:00:00.000Z',
    }
    expect((await writePortableApproval(root, record)).ok).toBe(true)
    const approval = JSON.parse(
      await readFile(join(root, portableApprovalPath('auth', TASK_ID)), 'utf8'),
    ) as Record<string, unknown>
    expect(portableRecordError(approval)).toBeUndefined()
  })
})

describe('review evidence contract', () => {
  it('refuses a review step that does not declare its matching record evidence', () => {
    const def = taskDefinition()
    const step = def.steps[0] as Definition['steps'][number]
    expect(() =>
      validateDefinition({
        ...def,
        steps: [{ ...step, evidence: { kind: 'file', path: 'README.md' } }],
      }),
    ).toThrow(/must be "record"/u)
    expect(() =>
      validateDefinition({
        ...def,
        steps: [
          {
            ...step,
            evidence: {
              ...(step.evidence as unknown as Record<string, unknown>),
              rule: 'other-rule',
            },
          },
        ],
      }),
    ).toThrow(/another record/u)
    expect(() =>
      validateDefinition({
        ...def,
        steps: [
          {
            ...step,
            evidence: {
              ...(step.evidence as unknown as Record<string, unknown>),
              path: 'test/fixtures/delegation-record.json',
            },
          },
        ],
      }),
    ).toThrow(/stay under|record store/u)
  })

  it('binds task evidence to the run task and change placeholders', () => {
    const def = taskDefinition()
    const step = def.steps[0] as Definition['steps'][number]
    const ev = step.evidence as unknown as Record<string, unknown>
    expect(() =>
      validateDefinition({
        ...def,
        steps: [{ ...step, evidence: { ...ev, task: '0123456789abcdef' } }],
      }),
    ).toThrow(/placeholder/u)
    expect(() =>
      validateDefinition({
        ...def,
        steps: [
          {
            ...step,
            evidence: {
              ...ev,
              path: '.dsh/workflows/records/task-review/{name}/tasks/fixed.json',
            },
          },
        ],
      }),
    ).toThrow(/placeholder/u)
  })

  it('refuses a review step that cannot accept PASS', () => {
    const def = taskDefinition()
    const step = def.steps[0] as Definition['steps'][number]
    const ev = step.evidence as unknown as Record<string, unknown>
    expect(() =>
      validateDefinition({
        ...def,
        steps: [{ ...step, evidence: { ...ev, verdicts: ['FINDINGS'] } }],
      }),
    ).toThrow(/accept PASS/u)
    expect(() =>
      validateDefinition({
        ...def,
        steps: [{ ...step, evidence: { ...ev, verdicts: ['PASS'] } }],
      }),
    ).not.toThrow()
  })
  it('shares the canonical whole-spec identity only from a whole-spec step', () => {
    const def = taskDefinition()
    const step = def.steps[0] as Definition['steps'][number]
    const ev = step.evidence as unknown as Record<string, unknown>
    const wholeStep = {
      ...step,
      review: {
        target: 'codex',
        instruction: 'review-spec',
        scope: 'whole' as const,
        phase: 'spec',
      },
      evidence: {
        ...ev,
        rule: 'spec-review',
        phase: 'spec',
        scope: 'whole',
        digest: 'current',
        path: '.dsh/workflows/records/spec-review/{name}/spec.json',
      },
    }
    // A whole-spec step reuses the built-in definition's canonical record.
    const whole = validateDefinition({ ...def, steps: [wholeStep] })
    const shared = whole.steps[0] as Definition['steps'][number]
    expect(reviewIdentityOf(whole, shared)).toBe('spec-review')
    expect(reviewStoreOf(whole, shared)).toBe('spec-review')
    // A task-scoped step cannot claim the shared identity.
    expect(() =>
      validateDefinition({
        ...def,
        steps: [{ ...step, evidence: { ...ev, rule: 'spec-review' } }],
      }),
    ).toThrow(/whole-spec review step/u)
    // The identity reads only its canonical record.
    expect(() =>
      validateDefinition({
        ...def,
        steps: [
          {
            ...wholeStep,
            evidence: {
              ...wholeStep.evidence,
              path: '.dsh/workflows/records/spec-review/{name}/x.json',
            },
          },
        ],
      }),
    ).toThrow(/canonical whole-spec record/u)
  })
  it('requires the same record contract even without the review gate', () => {
    const def = taskDefinition()
    const step = def.steps[0] as Definition['steps'][number]
    const { gate: _gate, gateIdentity: _identity, ...settings } = def.settings
    expect(() =>
      validateDefinition({
        ...def,
        settings,
        steps: [{ ...step, evidence: { kind: 'file', path: 'README.md' } }],
      }),
    ).toThrow(/must be "record"/u)
  })

  it('does not call the reviewer when the step evidence is unrelated', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0] as Definition['steps'][number]
    let started = 0
    const result = await runReviewStep({
      run: baseRun(definition),
      definition,
      step: { ...step, evidence: { kind: 'file', path: 'README.md' } },
      reviewer: reviewer(),
      runner: {
        run: async () => {
          started += 1
          return { childId: 'child-1', completed: true, text: PASS_TEXT }
        },
      },
      context: { workspace: root, values: { name: 'auth', taskId: TASK_ID } },
      change: 'auth',
      task: { id: TASK_ID, number: '1.1', text: 'Do the thing' },
      prepared: { specDigest: DIGEST },
      timeoutMs: 5_000,
      session: 'session-1',
      renderPrompt: () => 'test prompt',
    })
    expect(started).toBe(0)
    expect(result.run.steps[0]?.state).toBe('failed')
    expect(result.error).toContain('record')
  })
})

describe('review instruction failure', () => {
  it('writes an ERROR record when the bundled instruction cannot be rendered', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0] as Definition['steps'][number]
    const result = await invoke(root, runnerFor(PASS_TEXT), {
      step: {
        ...step,
        review: {
          target: 'codex',
          instruction: 'no-such-instruction',
          scope: 'task',
        },
      },
      renderPrompt: renderReviewPrompt,
    })
    expect(result.error).toContain('could not be rendered')
    const record = JSON.parse(
      await readFile(
        join(
          root,
          localReviewRecordPath({
            definition: 'task-review',
            change: 'auth',
            scope: 'task',
            taskId: TASK_ID,
          }),
        ),
        'utf8',
      ),
    ) as ReviewRecord
    expect(record.verdict).toBe('ERROR')
    expect(record.failureClass).toBe('config')
  })
})

describe('integration review worktree binding', () => {
  function integrationDefinition(): Definition {
    return validateDefinition({
      v: 1,
      id: 'integration-review',
      name: 'Integration review',
      version: 1,
      trigger: { kind: 'turn.stopping', match: {}, mode: 'active', dedupe: 'turn' },
      settings: {
        allowModelStart: true,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 1,
        allowIntent: false,
        gate: 'review',
        gateIdentity: 'integration-review',
        legacy: { plugin: 'delegation-rules', signal: 'integration-review' },
      },
      steps: [
        {
          id: 'review',
          title: 'Review the worktree',
          executor: 'review',
          review: {
            target: 'codex',
            instruction: 'review-integration',
            scope: 'whole',
            phase: 'integration',
          },
          evidence: {
            kind: 'record',
            rule: 'integration-review',
            change: '{name}',
            scope: 'whole',
            phase: 'integration',
            verdicts: ['PASS', 'ERROR'],
            digest: 'current-worktree',
            path: '.dsh/workflows/records/integration-review/{name}/integration.json',
          },
          next: 'end',
          blockTurnClose: true,
          nonCritical: true,
        },
      ],
    })
  }

  function integrationRun(root: string) {
    const definition = integrationDefinition()
    return createRun({
      definition: definition.id,
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace: root,
      context: { name: 'auth' },
      steps: ['review'],
      now: 1_000,
    })
  }

  /** Run the integration review step as if the host prepared it at one tree. */
  async function invokeIntegration(root: string, specDigest: string, tree: string) {
    const definition = integrationDefinition()
    const step = definition.steps[0]
    if (step === undefined || step.review === undefined) throw new Error('test step missing')
    const digest = reviewDigest({ scope: 'whole', specDigest, tree })
    return await runReviewStep({
      run: integrationRun(root),
      definition,
      step,
      reviewer: reviewer(),
      runner: runnerFor(fenced({ digest, verdict: 'PASS', findings: [] })),
      context: { workspace: root, values: { name: 'auth' }, runGit: defaultGit },
      change: 'auth',
      prepared: { specDigest, tree },
      timeoutMs: 5_000,
      session: 'session-1',
      now: 2_000,
      renderPrompt: () => 'test prompt',
    })
  }

  async function gitWorkspace(): Promise<string> {
    const root = await workspace()
    roots.push(root)
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src', 'engine.ts'), 'export const engine = 1\n', 'utf8')
    await writeFile(join(root, '.gitignore'), '.dsh/\n', 'utf8')
    const changeDir = join(root, 'openspec', 'changes', 'auth')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: root, stdio: 'ignore' })
    }
    git('init')
    git('config', 'user.name', 'review-test')
    git('config', 'user.email', 'review-test@example.test')
    git('add', '-A')
    git('commit', '-m', 'init')
    return root
  }

  it('invalidates a previous integration PASS after a code-only change', async () => {
    const root = await gitWorkspace()
    const specDigest = await currentSpecDigest(root, 'auth')
    if (specDigest === undefined) throw new Error('test change digest missing')
    const treeOf = (): Promise<string> =>
      reviewInputTree(
        root,
        { dir: join(root, 'openspec', 'changes', 'auth') },
        defaultGit,
        AbortSignal.timeout(5_000),
      )
    const treeBefore = await treeOf()
    const first = await invokeIntegration(root, specDigest, treeBefore)
    expect(first.run.steps[0]?.state).toBe('done')
    const firstDigest = first.record?.digest
    expect(firstDigest).toBe(reviewDigest({ scope: 'whole', specDigest, tree: treeBefore }))
    expect(first.record?.worktreeDigest).toBeDefined()

    // A code-only edit leaves the change artifacts untouched and moves the tree.
    await writeFile(join(root, 'src', 'engine.ts'), 'export const engine = 2\n', 'utf8')
    expect(await currentSpecDigest(root, 'auth')).toBe(specDigest)
    const treeAfter = await treeOf()
    expect(treeAfter).not.toBe(treeBefore)
    const freshDigest = reviewDigest({ scope: 'whole', specDigest, tree: treeAfter })
    expect(freshDigest).not.toBe(firstDigest)

    // The old PASS is stale for the moved worktree and never completes the run.
    const stale = await invokeIntegration(root, specDigest, treeBefore)
    expect(stale.run.steps[0]?.state).toBe('blocked')
    expect(stale.run.steps[0]?.reason).toContain('stale')
  })
})

describe('whole-scope snapshot review', () => {
  function wholeSnapshotDefinition(): Definition {
    return validateDefinition({
      v: 1,
      id: 'whole-snapshot-review',
      name: 'Whole snapshot review',
      version: 1,
      trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
      settings: {
        allowModelStart: true,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
        gate: 'review',
        gateIdentity: 'whole-snapshot-review',
      },
      steps: [
        {
          id: 'review',
          title: 'Review the whole scope',
          executor: 'review',
          review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase: 'spec' },
          evidence: {
            kind: 'record',
            rule: 'whole-snapshot-review',
            change: '{name}',
            scope: 'whole',
            phase: 'spec',
            verdicts: ['PASS', 'ERROR'],
            digest: 'current-worktree',
            path: '.dsh/workflows/records/whole-snapshot-review/{name}/spec.json',
          },
          next: 'end',
          blockTurnClose: true,
        },
      ],
    })
  }

  async function snapshotWorkspace(): Promise<{ root: string; changeDir: string }> {
    const root = await workspace()
    roots.push(root)
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'src', 'engine.ts'), 'export const engine = 1\n', 'utf8')
    await writeFile(join(root, '.gitignore'), '.dsh/\n', 'utf8')
    const changeDir = join(root, 'openspec', 'changes', 'auth')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n', 'utf8')
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: root, stdio: 'ignore' })
    }
    git('init')
    git('config', 'user.name', 'review-test')
    git('config', 'user.email', 'review-test@example.test')
    git('add', '-A')
    git('commit', '-m', 'init')
    return { root, changeDir }
  }

  it('publishes the frozen snapshot verdict and leaves it stale when the live inputs move', async () => {
    const { root, changeDir } = await snapshotWorkspace()
    const key = 'review:auth:whole:spec'
    const snapshot = await createReviewSnapshot(
      root,
      { dir: changeDir },
      key,
      defaultGit,
      new AbortController().signal,
    )
    if (snapshot === undefined) throw new Error('expected a whole-scope review snapshot')
    const digest = reviewDigest({
      scope: 'whole',
      specDigest: snapshot.specDigest,
      tree: snapshot.tree,
    })
    const definition = wholeSnapshotDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    const result = await runReviewStep({
      run: createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace: root,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      }),
      definition,
      step,
      reviewer: reviewer(),
      runner: {
        run: async () => {
          // The agent writes both a code file and a change artifact while the
          // review runs; neither is in the frozen snapshot.
          await writeFile(join(root, 'src', 'live.ts'), 'export const live = 1\n', 'utf8')
          await writeFile(join(changeDir, 'proposal.md'), '# Proposal edited\n', 'utf8')
          return {
            childId: 'child-1',
            completed: true,
            text: fenced({ digest, verdict: 'PASS', findings: [] }),
          }
        },
      },
      context: { workspace: root, values: { name: 'auth' }, runGit: defaultGit },
      change: 'auth',
      prepared: {
        specDigest: snapshot.specDigest,
        tree: snapshot.tree,
        reviewCwd: snapshot.worktree,
        // A snapshot is authoritative: the live guard must not discard this verdict.
        liveGuard: async () => '1 changed: src/live.ts',
      },
      timeoutMs: 5_000,
      session: 'session-1',
      now: 2_000,
      renderPrompt: renderReviewPrompt,
    })
    // The verdict publishes for the frozen snapshot; the record is stale
    // against the live edit, so the step stays open for the next round and no
    // verified publication is reported.
    expect(result.error).toBeUndefined()
    expect(result.record).toBeUndefined()
    expect(result.recordPath).toBeUndefined()
    expect(result.run.steps[0]?.state).toBe('blocked')
    expect(result.run.steps[0]?.reason).toContain('stale')
    await discardReviewSnapshot(root, key, defaultGit)
  })

  it('keeps a whole-scope round a full review in the same thread after FINDINGS', async () => {
    const { root, changeDir } = await snapshotWorkspace()
    const definition = wholeSnapshotDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    const priorPath = localReviewRecordPath({
      definition: definition.id,
      change: 'auth',
      scope: 'whole',
      phase: 'spec',
    })
    await mkdir(join(root, priorPath, '..'), { recursive: true })
    await writeFile(
      join(root, priorPath),
      `${JSON.stringify(
        {
          definition: definition.id,
          rule: definition.id,
          change: 'auth',
          phase: 'spec',
          scope: 'whole',
          digest: 'b'.repeat(64),
          verdict: 'FINDINGS',
          findings: [testFinding({ title: 'Prior whole-scope failure' })],
          target: { provider: 'codex-subagent' },
          time: '2026-11-14T00:00:00.000Z',
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    const key = 'review:auth:whole:spec'
    const snapshot = await createReviewSnapshot(
      root,
      { dir: changeDir },
      key,
      defaultGit,
      new AbortController().signal,
    )
    if (snapshot === undefined) throw new Error('expected a whole-scope review snapshot')
    const digest = reviewDigest({
      scope: 'whole',
      specDigest: snapshot.specDigest,
      tree: snapshot.tree,
    })
    let prompt = ''
    const result = await runReviewStep({
      run: createRun({
        definition: definition.id,
        trigger: 'turn.stopping',
        session: 'session-1',
        workspace: root,
        context: { name: 'auth' },
        steps: ['review'],
        now: 1_000,
      }),
      definition,
      step,
      reviewer: reviewer(),
      runner: {
        run: async (request) => {
          prompt = request.prompt
          return {
            childId: 'child-1',
            completed: true,
            text: fenced({ digest, verdict: 'PASS', findings: [] }),
          }
        },
      },
      context: { workspace: root, values: { name: 'auth' }, runGit: defaultGit },
      change: 'auth',
      prepared: {
        specDigest: snapshot.specDigest,
        tree: snapshot.tree,
        reviewCwd: snapshot.worktree,
      },
      timeoutMs: 5_000,
      session: 'session-1',
      now: 2_000,
      renderPrompt: renderReviewPrompt,
    })
    // The same unit key resumes the thread; a whole-scope round is never a
    // focused diff round, even after a prior FINDINGS.
    expect(prompt).toContain(`- Review key: ${key}`)
    expect(prompt).not.toMatch(/^## Previous findings$/mu)
    expect(prompt).not.toContain('also return `previous`')
    expect(result.record?.verdict).toBe('PASS')
    await discardReviewSnapshot(root, key, defaultGit)
  })
})

describe('review publication identity', () => {
  it('validates the evidence directory against the definition id, not the gate identity', () => {
    const def = taskDefinition()
    const step = def.steps[0] as Definition['steps'][number]
    const ev = step.evidence as unknown as Record<string, unknown>
    const copy = {
      ...def,
      id: 'task-review-copy',
      settings: { ...def.settings, gateIdentity: 'task-review' },
      steps: [
        {
          ...step,
          evidence: {
            ...ev,
            path: '.dsh/workflows/records/task-review-copy/{name}/tasks/{taskId}.json',
          },
        },
      ],
    }
    expect(() => validateDefinition(copy)).not.toThrow()
    expect(() =>
      validateDefinition({
        ...copy,
        steps: [
          {
            ...step,
            evidence: {
              ...ev,
              path: '.dsh/workflows/records/task-review/{name}/tasks/{taskId}.json',
            },
          },
        ],
      }),
    ).toThrow(/task-review-copy/u)
  })

  it("does not settle FINDINGS from another run's concurrent PASS", async () => {
    const root = await workspace()
    roots.push(root)
    const text = fenced({
      digest: TASK_DIGEST,
      verdict: 'FINDINGS',
      findings: [{ severity: 'P1', title: 't', evidence: 'e', fix: 'f' }],
    })
    const result = await invoke(root, runnerFor(text), {
      writeLocal: async (workspaceRoot, record) => {
        const written = await writeLocalReviewRecord(workspaceRoot, record)
        await writeLocalReviewRecord(workspaceRoot, {
          ...record,
          runId: 'other-run',
          verdict: 'PASS',
          findings: [],
        })
        return written
      },
    })
    expect(result.run.steps[0]?.state).toBe('blocked')
  })
})

describe('per-signal switch diagnostics', () => {
  const SWITCHES: ReadonlyArray<readonly [string, string, string]> = [
    ['goal-continuity', 'work_checkpoint', 'checkpoint.automation'],
    ['verification-gate', 'verification-gate', 'the verification-gate row'],
  ]

  function localDefinition(plugin: string, signal: string): Definition {
    return validateDefinition({
      v: 1,
      id: 'local-legacy',
      name: 'Local legacy',
      version: 1,
      trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
      settings: {
        allowModelStart: false,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
        legacy: { plugin, signal },
      },
      steps: [
        {
          id: 's',
          title: 'Step',
          executor: 'main',
          prompt: 'Do it.',
          evidence: { kind: 'file', path: 'README.md' },
          next: 'end',
        },
      ],
    })
  }

  it('names the exact switch for every surviving signal', () => {
    for (const [plugin, signal, switchName] of SWITCHES) {
      const issues = resolveOwnership(
        localDefinition(plugin, signal),
        new Set([plugin]),
        new Set([`${plugin}/${signal}`]),
      ).issues.join('\n')
      expect(issues).toContain(switchName)
    }
  })

  it('refuses a deferred shipped copy beside a disabled switch', () => {
    for (const [plugin, signal, switchName] of SWITCHES) {
      const base = withSource(localDefinition(plugin, signal), 'shipped')
      const deferred = {
        ...base,
        settings: { ...base.settings, gateOwnership: 'defer' as const },
      }
      const issues = resolveOwnership(deferred, new Set([plugin]), new Set()).issues
      expect(issues.join('\n')).toContain(switchName)
      expect(issues.join('\n')).toContain('off')
    }
  })
})

describe('duplicate review settlement', () => {
  it('cancels the rejected attempt naming the covering run and writes no record', () => {
    const run = createRun({
      definition: 'task-review',
      trigger: 'fs.change',
      session: 'session-1',
      workspace: '/workspace',
      context: { name: 'auth' },
      steps: ['review', 'complete-review'],
      now: 1_000,
    })
    const settled = settleDuplicateReviewAttempt(run, 'review', 'run-covering', 2_000)
    expect(settled.status).toBe('cancelled')
    expect(settled.reason).toContain('run-covering')
    expect(settled.updatedAt).toBe(2_000)
    // The step is terminal, so no executor can advance it later.
    expect(settled.steps.find((step) => step.id === 'review')).toMatchObject({
      state: 'cancelled',
      reason: expect.stringContaining('run-covering'),
    })
    // The settlement is pure: it writes no PASS/ERROR record of any kind.
    expect(settled.steps.find((step) => step.id === 'review')?.evidence).toBeUndefined()
  })
})

describe('settled review round', () => {
  it('takes the newest record at the unit path as the settled round', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    await writeRecordFile(root, taskRecordPath(), settledTaskRecord())
    const matched = await readSettledReviewRound({
      workspace: root,
      definition,
      step,
      change: 'auth',
      recordId: TASK_ID,
    })
    expect(matched).toMatchObject({
      verdict: 'FINDINGS',
      digest: TASK_DIGEST,
      recordPath: taskRecordPath(),
      covered: [TASK_ID],
    })
    // A newer publication for the same unit replaces the settled verdict; the
    // older run must not keep dispatching reviewers behind it.
    const newer = focusedDigest(TREE_AFTER)
    await writeRecordFile(
      root,
      taskRecordPath(),
      settledTaskRecord({ digest: newer, verdict: 'PASS', findings: [] }),
    )
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        recordId: TASK_ID,
      }),
    ).toMatchObject({ verdict: 'PASS', digest: newer })
  })

  it('requires the settling run to carry its recorded round digest', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    await writeRecordFile(
      root,
      taskRecordPath(),
      settledTaskRecord({ runId: 'run-a', digest: TASK_DIGEST }),
    )
    const newer = focusedDigest(TREE_AFTER)
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        recordId: TASK_ID,
        settlingRunId: 'run-a',
        roundDigest: newer,
      }),
    ).toBeUndefined()
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        recordId: TASK_ID,
        settlingRunId: 'run-a',
        roundDigest: TASK_DIGEST,
      }),
    ).toMatchObject({ digest: TASK_DIGEST })
    // A newer run's record for the same unit settles the older run too.
    await writeRecordFile(
      root,
      taskRecordPath(),
      settledTaskRecord({ runId: 'run-b', digest: newer, verdict: 'PASS', findings: [] }),
    )
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        recordId: TASK_ID,
        settlingRunId: 'run-a',
        roundDigest: TASK_DIGEST,
      }),
    ).toMatchObject({ verdict: 'PASS', digest: newer })
  })

  it('validates a foreign record against its publishing run', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    const newer = focusedDigest(TREE_AFTER)
    await writeRecordFile(
      root,
      taskRecordPath(),
      settledTaskRecord({ runId: 'run-foreign', digest: newer }),
    )
    const runPath = join(root, '.dsh', 'workflows', 'runs', 'run-foreign.json')
    await mkdir(join(runPath, '..'), { recursive: true })
    const runWith = async (digest: string): Promise<void> =>
      writeFile(
        runPath,
        `${JSON.stringify({
          id: 'run-foreign',
          steps: [
            {
              id: 'review',
              state: 'blocked',
              evidence: { kind: 'record', path: taskRecordPath(), digest },
            },
          ],
        })}\n`,
        'utf8',
      )
    // The publisher's durable step says another digest: the record is not its round.
    await runWith(TASK_DIGEST)
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        recordId: TASK_ID,
        settlingRunId: 'run-settling',
        roundDigest: TASK_DIGEST,
      }),
    ).toBeUndefined()
    // A matching foreign publication settles the older run.
    await runWith(newer)
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        recordId: TASK_ID,
        settlingRunId: 'run-settling',
        roundDigest: TASK_DIGEST,
      }),
    ).toMatchObject({ digest: newer })
    // A pruned publisher leaves the record authoritative.
    await rm(runPath)
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        recordId: TASK_ID,
        settlingRunId: 'run-settling',
        roundDigest: TASK_DIGEST,
      }),
    ).toMatchObject({ digest: newer })
  })

  it('keeps a task record settled after an unrelated later write', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    // The record binds the old round; the live worktree has since moved.
    const fallback = focusedDigest(TREE_BEFORE)
    await writeRecordFile(root, taskRecordPath(), settledTaskRecord({ digest: fallback }))
    const settled = await readSettledReviewRound({
      workspace: root,
      definition,
      step,
      change: 'auth',
      recordId: TASK_ID,
      // No live digest is consulted for task scope.
    })
    expect(settled?.digest).toBe(fallback)
  })

  it('rejects a section record with changed coverage or missing metadata', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    const sectionKey = '1'
    const recordId = sectionRecordId(sectionKey)
    const covered = ['0123456789abcdef', 'fedcba9876543210']
    const section: SectionReview = {
      key: sectionKey,
      title: '1. Compose the profile',
      recordId,
      covered: covered.map((id, index) => ({
        id,
        number: `1.${String(index + 1)}`,
        text: `Task ${String(index + 1)}`,
      })),
      unchecked: [],
    }
    const digest = sectionReviewDigest(section, DIGEST, TREE_BEFORE)
    const recordPath = localReviewRecordPath({
      definition: 'task-review',
      change: 'auth',
      scope: 'task',
      taskId: recordId,
    })
    await writeRecordFile(root, recordPath, {
      ...settledTaskRecord({ digest }),
      taskId: recordId,
      section: sectionKey,
      sectionTitle: section.title,
      taskIds: covered,
    })
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        recordId,
        covered,
      }),
    ).toMatchObject({ digest, covered })
    // The unit's checked-task set must match the record exactly: a reduced
    // coverage (or a record that misses a checked task) is due again.
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        recordId,
        covered: covered.slice(0, 1),
      }),
    ).toBeUndefined()
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        recordId,
        covered: [...covered, '1111111111111111'],
      }),
    ).toBeUndefined()
    // A record that drops its section metadata cannot cover a section unit.
    await writeRecordFile(root, recordPath, settledTaskRecord({ digest, taskId: recordId }))
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        recordId,
        covered,
      }),
    ).toBeUndefined()
  })

  it.each([
    'child-limit',
    'provider-not-started',
    'config',
    'permission',
    'timeout',
    'unknown',
    'queue-full',
    'queue-timeout',
    'queue-internal-error',
    'reviewed-inputs-changed',
  ])('does not settle a verdict-less %s ERROR', async (failureClass) => {
    const root = await workspace()
    roots.push(root)
    const definition = wholeDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    const path = '.dsh/workflows/records/spec-review/auth/spec.json'
    await writeRecordFile(root, path, {
      ...settledTaskRecord({ digest: DIGEST, verdict: 'ERROR', findings: [] }),
      definition: 'spec-review',
      rule: 'spec-review',
      phase: 'spec',
      scope: 'whole',
      taskId: undefined,
      failureClass,
      error: 'the attempt ended without a verdict',
    })
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        digests: [DIGEST],
      }),
    ).toBeUndefined()
  })

  it('rejects a malformed record and a stale whole-scope record', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = wholeDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    const path = '.dsh/workflows/records/spec-review/auth/spec.json'
    await writeRecordFile(root, path, { verdict: 'FINDINGS' })
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        digests: [DIGEST],
      }),
    ).toBeUndefined()
    // A start or transport failure carries no verdict: it never settles a round.
    await writeRecordFile(root, path, {
      ...settledTaskRecord({ digest: DIGEST, verdict: 'ERROR', findings: [] }),
      definition: 'spec-review',
      rule: 'spec-review',
      phase: 'spec',
      scope: 'whole',
      taskId: undefined,
      failureClass: 'child-limit',
      error: 'subagent limit reached',
    })
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        digests: [DIGEST],
      }),
    ).toBeUndefined()
    await writeRecordFile(root, path, {
      ...settledTaskRecord({ digest: DIGEST, verdict: 'FINDINGS' }),
      definition: 'spec-review',
      rule: 'spec-review',
      phase: 'spec',
      scope: 'whole',
      taskId: undefined,
    })
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        digests: ['d'.repeat(64)],
      }),
    ).toBeUndefined()
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        digests: [DIGEST],
      }),
    ).toMatchObject({ verdict: 'FINDINGS', digest: DIGEST })
    // A record at this path for another phase is a different round: it must not
    // suppress the spec trigger at the same digest.
    await writeRecordFile(root, path, {
      ...settledTaskRecord({ digest: DIGEST, verdict: 'FINDINGS' }),
      definition: 'spec-review',
      rule: 'spec-review',
      phase: 'integration',
      scope: 'whole',
      taskId: undefined,
    })
    expect(
      await readSettledReviewRound({
        workspace: root,
        definition,
        step,
        change: 'auth',
        digests: [DIGEST],
      }),
    ).toBeUndefined()
  })
})

describe('stored verdict settlement', () => {
  it('settles from a replacement verdict observed while verifying a stored PASS', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    const context = { workspace: root, values: { name: 'auth', taskId: TASK_ID } }
    const findings = [
      testFinding({ class: 'state-persistence' }),
      testFinding({ class: 'state-persistence' }),
    ]
    // The candidate PASS was replaced by a FINDINGS publication at the shared
    // path before the step could accept it.
    await writeRecordFile(root, taskRecordPath(), settledTaskRecord({ findings }))
    const blocked = await settleStoredReviewRound({
      run: baseRun(definition),
      definition,
      step,
      context,
      settled: {
        record: settledTaskRecord({ verdict: 'PASS', findings: [] }),
        verdict: 'PASS',
        digest: TASK_DIGEST,
        recordPath: taskRecordPath(),
        covered: [TASK_ID],
      },
      now: 2_000,
    })
    const review = blocked.steps.find((entry) => entry.id === 'review')
    expect(review?.state).toBe('blocked')
    expect(review?.settlement).toMatchObject({ verdict: 'FINDINGS', findings: 2 })
    expect(review?.reason).toContain('FINDINGS')
    expect(review?.reason).not.toContain('stored PASS')
    // With no readable replacement the candidate stays unsettled: never a PASS.
    await rm(join(root, taskRecordPath()))
    const unsettled = await settleStoredReviewRound({
      run: baseRun(definition),
      definition,
      step,
      context,
      settled: {
        record: settledTaskRecord({ verdict: 'PASS', findings: [] }),
        verdict: 'PASS',
        digest: TASK_DIGEST,
        recordPath: taskRecordPath(),
        covered: [TASK_ID],
      },
      now: 3_000,
    })
    const candidate = unsettled.steps.find((entry) => entry.id === 'review')
    expect(candidate?.state).toBe('blocked')
    expect(candidate?.settlement).toBeUndefined()
  })

  it('publishes and reuses a record above the ordinary 256 KiB read bound', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    // A full finding inventory can exceed the ordinary evidence-read bound; the
    // publisher accepts it and the settlement reader must still reuse it.
    const findings = Array.from({ length: 60 }, (_, index) =>
      testFinding({
        title: `Finding ${String(index)} ${'t'.repeat(1_900)}`,
        evidence: 'e'.repeat(2_000),
        fix: 'f'.repeat(2_000),
      }),
    )
    const written = await writeLocalReviewRecord(root, settledTaskRecord({ findings }))
    expect(written.ok).toBe(true)
    expect((await stat(join(root, taskRecordPath()))).size).toBeGreaterThan(256 * 1024)
    const settled = await readSettledReviewRound({
      workspace: root,
      definition,
      step,
      change: 'auth',
      recordId: TASK_ID,
    })
    if (settled === undefined) throw new Error('the published record was not reused')
    expect(settled.verdict).toBe('FINDINGS')
    const blocked = await settleStoredReviewRound({
      run: baseRun(definition),
      definition,
      step,
      context: { workspace: root, values: { name: 'auth', taskId: TASK_ID } },
      settled,
      now: 2_000,
    })
    expect(blocked.steps.find((entry) => entry.id === 'review')?.state).toBe('blocked')
  })

  it('settles FINDINGS blocked and a second settlement writes nothing', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    const run = baseRun(definition)
    const settled = {
      record: settledTaskRecord({
        findings: [
          testFinding({ class: 'path-boundary' }),
          testFinding({ class: 'path-boundary' }),
        ],
      }),
      verdict: 'FINDINGS' as const,
      digest: TASK_DIGEST,
      recordPath: taskRecordPath(),
      covered: [TASK_ID],
    }
    const context = { workspace: root, values: { name: 'auth', taskId: TASK_ID } }
    const blocked = await settleStoredReviewRound({
      run,
      definition,
      step,
      context,
      settled,
      now: 2_000,
    })
    const stored = blocked.steps.find((entry) => entry.id === 'review')
    expect(stored).toMatchObject({ state: 'blocked', evidence: { path: taskRecordPath() } })
    expect(stored?.reason).toContain('FINDINGS')
    expect(stored?.reason).toContain('start a fresh round')
    expect(stored?.reason).toContain('concentrated classes: path-boundary (2)')
    expect(stored?.reason).toContain('design change')
    expect(stored?.reason).toContain('owner decision')
    expect(
      await settleStoredReviewRound({
        run: blocked,
        definition,
        step,
        context,
        settled,
        now: 3_000,
      }),
    ).toBe(blocked)
  })

  it('names the recovered run section when the record carries only the synthetic id', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    const sectionId = sectionRecordId('1')
    // A refreshed section diagnostic's record has no `section` field: the
    // synthetic id and covered tasks are all it carries.
    const run = {
      ...baseRun(definition),
      context: {
        name: 'auth',
        section: '1',
        sectionTitle: '1. Engine',
        taskId: sectionId,
        taskIds: [TASK_ID],
      },
    }
    const blocked = await settleStoredReviewRound({
      run,
      definition,
      step,
      context: { workspace: root, values: { name: 'auth', section: '1' } },
      settled: {
        record: settledTaskRecord({ taskId: sectionId, taskIds: [TASK_ID] }),
        verdict: 'FINDINGS' as const,
        digest: TASK_DIGEST,
        recordPath: localReviewRecordPath({
          definition: 'task-review',
          change: 'auth',
          scope: 'task',
          taskId: sectionId,
        }),
        covered: [TASK_ID],
      },
      now: 2_000,
    })
    const reason = blocked.steps.find((entry) => entry.id === 'review')?.reason ?? ''
    expect(reason).toContain(`section: "id:${sectionRecordId('1')}"`)
    expect(reason).not.toContain(`task: "${sectionId}"`)
  })

  it('refreshes the class summary when the record changes at the same digest', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    const context = { workspace: root, values: { name: 'auth', taskId: TASK_ID } }
    const settled = (className: ReviewFinding['class']) => ({
      record: settledTaskRecord({
        findings: [testFinding({ class: className }), testFinding({ class: className })],
      }),
      verdict: 'FINDINGS' as const,
      digest: TASK_DIGEST,
      recordPath: taskRecordPath(),
      covered: [TASK_ID],
    })
    const first = await settleStoredReviewRound({
      run: baseRun(definition),
      definition,
      step,
      context,
      settled: settled('missing-test'),
      now: 2_000,
    })
    expect(first.steps.find((entry) => entry.id === 'review')?.reason).toContain('missing-test (2)')
    const replacement = settled('api-contract')
    const refreshed = await settleStoredReviewRound({
      run: first,
      definition,
      step,
      context,
      settled: replacement,
      now: 3_000,
    })
    const reason = refreshed.steps.find((entry) => entry.id === 'review')?.reason ?? ''
    expect(reason).toContain('api-contract (2)')
    expect(reason).not.toContain('missing-test (2)')
    // The refreshed step is now the current settlement: an unchanged repeat
    // writes nothing.
    expect(
      await settleStoredReviewRound({
        run: refreshed,
        definition,
        step,
        context,
        settled: replacement,
        now: 4_000,
      }),
    ).toBe(refreshed)
  })

  it('preserves an unchanged step whose reason came from another formatter', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    const context = { workspace: root, values: { name: 'auth', taskId: TASK_ID } }
    const findings = [
      testFinding({ class: 'missing-test' }),
      testFinding({ class: 'missing-test' }),
    ]
    const findingsSettled = {
      record: settledTaskRecord({ findings }),
      verdict: 'FINDINGS' as const,
      digest: TASK_DIGEST,
      recordPath: taskRecordPath(),
      covered: [TASK_ID],
    }
    const blocked = await settleStoredReviewRound({
      run: baseRun(definition),
      definition,
      step,
      context,
      settled: findingsSettled,
      now: 2_000,
    })
    const originalReason = blocked.steps.find((entry) => entry.id === step.id)?.reason ?? ''
    // The remedy carries the settled task, not a bare change start.
    expect(originalReason).toContain(`task: "${TASK_ID}"`)
    const suffixStart = originalReason.indexOf('; concentrated classes:')
    const classSuffix = suffixStart === -1 ? '' : originalReason.slice(suffixStart)
    const reformatted = {
      ...blocked,
      steps: blocked.steps.map((entry) =>
        entry.id === step.id
          ? {
              ...entry,
              reason: `the recovered review is blocked on FINDINGS${classSuffix}`,
            }
          : entry,
      ),
    }
    expect(
      await settleStoredReviewRound({
        run: reformatted,
        definition,
        step,
        context,
        settled: findingsSettled,
        now: 3_000,
      }),
    ).toBe(reformatted)
    const errorSettled = {
      record: settledTaskRecord({
        verdict: 'ERROR',
        failureClass: 'invalid-output',
        findings,
      }),
      verdict: 'ERROR' as const,
      digest: TASK_DIGEST,
      recordPath: taskRecordPath(),
      covered: [TASK_ID],
    }
    const failed = await settleStoredReviewRound({
      run: baseRun(definition),
      definition,
      step,
      context,
      settled: errorSettled,
      now: 2_000,
    })
    const failedReason = failed.steps.find((entry) => entry.id === step.id)?.reason ?? ''
    const failedSuffixStart = failedReason.indexOf('; concentrated classes:')
    const failedSuffix = failedSuffixStart === -1 ? '' : failedReason.slice(failedSuffixStart)
    const recovered = {
      ...failed,
      steps: failed.steps.map((entry) =>
        entry.id === step.id
          ? {
              ...entry,
              state: 'blocked' as const,
              reason: `the recovered review is blocked on ERROR${failedSuffix}`,
            }
          : entry,
      ),
    }
    expect(
      await settleStoredReviewRound({
        run: recovered,
        definition,
        step,
        context,
        settled: errorSettled,
        now: 3_000,
      }),
    ).toBe(recovered)
  })

  it('refreshes a replacement by structured verdict and distinct classes, not free text', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    const context = { workspace: root, values: { name: 'auth', taskId: TASK_ID } }
    const failed = await settleStoredReviewRound({
      run: baseRun(definition),
      definition,
      step,
      context,
      settled: {
        record: settledTaskRecord({
          verdict: 'ERROR',
          failureClass: 'invalid-output',
          error: 'the reviewer mentioned FINDINGS in its prose',
          findings: [
            testFinding({ class: 'missing-test' }),
            testFinding({ class: 'missing-test' }),
          ],
        }),
        verdict: 'ERROR' as const,
        digest: TASK_DIGEST,
        recordPath: taskRecordPath(),
        covered: [TASK_ID],
      },
      now: 2_000,
    })
    const refreshed = await settleStoredReviewRound({
      run: failed,
      definition,
      step,
      context,
      settled: {
        record: settledTaskRecord({
          findings: [
            testFinding({ class: 'missing-test' }),
            testFinding({ class: 'api-contract' }),
          ],
        }),
        verdict: 'FINDINGS' as const,
        digest: TASK_DIGEST,
        recordPath: taskRecordPath(),
        covered: [TASK_ID],
      },
      now: 3_000,
    })
    const reason = refreshed.steps.find((entry) => entry.id === 'review')?.reason ?? ''
    expect(reason).toContain('FINDINGS')
    expect(reason).not.toContain('the reviewer mentioned FINDINGS')
    expect(reason).not.toContain('concentrated classes:')
  })

  it('settles a terminal ERROR with its class and keeps an empty-findings text', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    const context = { workspace: root, values: { name: 'auth', taskId: TASK_ID } }
    const settleError = (findings: readonly ReviewFinding[]) =>
      settleStoredReviewRound({
        run: baseRun(definition),
        definition,
        step,
        context,
        settled: {
          record: settledTaskRecord({
            verdict: 'ERROR',
            findings,
            failureClass: 'invalid-output',
            error: 'the reviewer returned prose only',
          }),
          verdict: 'ERROR',
          digest: TASK_DIGEST,
          recordPath: taskRecordPath(),
          covered: [TASK_ID],
        },
        now: 2_000,
      })
    const empty = await settleError([])
    const emptyStep = empty.steps.find((entry) => entry.id === 'review')
    expect(emptyStep).toMatchObject({
      state: 'failed',
      failureClass: 'invalid-output',
      reason: expect.stringContaining('ERROR (invalid-output)'),
    })
    expect(emptyStep?.reason).toContain('the reviewer returned prose only')
    expect(emptyStep?.reason).not.toContain('concentrated classes')
    // A terminal ERROR that still carries repeated findings names the class:
    // the verdict never drops the findings it settled on.
    const repeated = await settleError([
      testFinding({ class: 'missing-test' }),
      testFinding({ class: 'missing-test' }),
    ])
    const repeatedStep = repeated.steps.find((entry) => entry.id === 'review')
    expect(repeatedStep?.reason).toContain('concentrated classes: missing-test (2)')
    expect(repeatedStep?.reason).toContain('design change')
    expect(repeatedStep?.reason).toContain('owner decision')
    expect(repeatedStep?.reason).toContain('the reviewer returned prose only')
  })

  it('settles a matching PASS done when the step contract accepts it', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    await writeRecordFile(
      root,
      taskRecordPath(),
      settledTaskRecord({ verdict: 'PASS', findings: [] }),
    )
    const done = await settleStoredReviewRound({
      run: baseRun(definition),
      definition,
      step,
      context: { workspace: root, values: { name: 'auth', taskId: TASK_ID } },
      settled: {
        record: settledTaskRecord({ verdict: 'PASS', findings: [] }),
        verdict: 'PASS',
        digest: TASK_DIGEST,
        recordPath: taskRecordPath(),
        covered: [TASK_ID],
      },
      now: 2_000,
    })
    expect(done.steps.find((entry) => entry.id === 'review')).toMatchObject({ state: 'done' })
    // A PASS is approved as today: no settlement reason (and so no class line).
    expect(done.steps.find((entry) => entry.id === 'review')?.reason).toBeUndefined()
  })
})

describe('concentrated finding classes', () => {
  it('counts repeated classes in count order', () => {
    const summary = concentratedFindingClasses([
      testFinding({ class: 'missing-test' }),
      testFinding({ class: 'path-boundary' }),
      testFinding({ class: 'path-boundary' }),
      testFinding({ class: 'path-boundary' }),
      testFinding({ class: 'missing-test' }),
      testFinding({ class: 'security' }),
    ])
    expect(summary.classes).toEqual([
      { class: 'path-boundary', count: 3 },
      { class: 'missing-test', count: 2 },
    ])
    expect(summary.remainder).toBe(0)
    const line = concentratedClassText(summary) ?? ''
    expect(line).toContain('path-boundary (3)')
    expect(line).toContain('missing-test (2)')
    expect(line).not.toContain('security')
    expect(line).toContain('design change')
    expect(line).toContain('owner decision')
    expect(line).toContain('accept or defer')
    expect(line).toContain('filed issue')
  })

  it('adds no line for a single-instance round or an empty findings list', () => {
    expect(
      concentratedClassText(concentratedFindingClasses([testFinding({ class: 'security' })])),
    ).toBeUndefined()
    expect(concentratedClassText(concentratedFindingClasses([]))).toBeUndefined()
  })

  it('normalizes a missing or unknown stored class to other', () => {
    const summary = concentratedFindingClasses([
      { class: 'made-up' },
      {},
      { class: 'state-persistence' },
    ])
    expect(summary.classes).toEqual([{ class: 'other', count: 2 }])
    expect(concentratedClassText(summary)).toContain('other (2)')
  })

  it('bounds four repeated classes to three named and a summarized remainder', () => {
    const summary = concentratedFindingClasses(
      ['api-contract', 'missing-test', 'path-boundary', 'security'].flatMap((findingClass) => [
        { class: findingClass },
        { class: findingClass },
      ]),
    )
    expect(summary.classes).toHaveLength(3)
    expect(summary.remainder).toBe(1)
    expect(concentratedClassText(summary)).toContain('and 1 more')
  })

  it('never renders a stored class string', () => {
    const spoof = 'x'.repeat(5_000)
    const summary = concentratedFindingClasses([{ class: spoof }, { class: spoof }])
    const line = concentratedClassText(summary) ?? ''
    expect(summary.classes).toEqual([{ class: 'other', count: 2 }])
    expect(line).toContain('other (2)')
    expect(line).not.toContain('xxxx')
    expect(line.length).toBeLessThan(400)
  })
})

describe('thread evidence on publication failure', () => {
  it('keeps confirmed thread evidence on the local ERROR when the approval write fails', async () => {
    const root = await workspace()
    roots.push(root)
    const definition = taskDefinition()
    const step = definition.steps[0]
    if (step === undefined) throw new Error('test step missing')
    const runner: SubagentRunner = {
      run: async () => ({
        childId: 'child-1',
        completed: true,
        text: PASS_TEXT,
        threadId: 'thread-1',
        threadReuse: 'created',
      }),
    }
    const request = {
      run: baseRun(definition),
      definition,
      step,
      reviewer: reviewer(),
      runner,
      context: { workspace: root, values: { name: 'auth', taskId: TASK_ID } },
      change: 'auth',
      task: { id: TASK_ID, number: '1.1', text: 'Do the thing' },
      prepared: { specDigest: DIGEST },
      timeoutMs: 5_000,
      session: 'session-1',
      now: 2_000,
      renderPrompt: () => 'test prompt',
    }
    const attempt = await beginReviewAttempt(request)
    const outcome = await attempt.result
    expect(outcome.thread).toEqual({ id: 'thread-1', reuse: 'created' })
    const written: ReviewRecord[] = []
    const result = await publishReviewOutcome(
      {
        ...request,
        writePortable: async () => ({ ok: false, error: 'the approval store is read-only' }),
        writeLocal: async (_workspace, record) => {
          written.push(record)
          return { ok: true, path: taskRecordPath() }
        },
      },
      outcome,
    )
    // The approval failure is an ERROR publication; it must not drop the
    // attempt's trusted thread evidence.
    expect(result.record).toMatchObject({
      verdict: 'ERROR',
      threadId: 'thread-1',
      threadReuse: 'created',
    })
    expect(written.at(-1)).toMatchObject({
      verdict: 'ERROR',
      threadId: 'thread-1',
      threadReuse: 'created',
    })
  })
})

describe('focused re-review threshold', () => {
  const digest = 'a'.repeat(64)
  const verdict = (severity?: string): string =>
    '```json\n' +
    JSON.stringify({
      digest,
      verdict: 'PASS',
      findings: [
        {
          id: 'f2',
          severity: 'P1',
          class: 'api-contract',
          title: 'deferred observation',
          evidence: 'file:line',
          fix: 'schedule it',
          previousId: 'f1',
        },
      ],
      previous: [{ id: 'f1', status: 'open', ...(severity === undefined ? {} : { severity }) }],
    }) +
    '\n```'

  it('accepts PASS with an open P1 and refuses an open P0 or an unclassified prior finding', () => {
    expect(parseReviewVerdict(verdict('P1'), digest, ['f1']).ok).toBe(true)
    expect(parseReviewVerdict(verdict('P0'), digest, ['f1']).ok).toBe(false)
    expect(parseReviewVerdict(verdict(), digest, ['f1']).ok).toBe(false)
  })
})
