import { lstat, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildConditionContext } from '../src/host/condition.ts'
import {
  type Definition,
  loadShippedDefinitions,
  validateDefinition,
} from '../src/host/definitions.ts'
import {
  DRAFTS_ROOT,
  draftDirectory,
  draftPath,
  readDraft,
  writeDraft,
} from '../src/host/drafts.ts'
import { collectEvidencePaths, currentSpecDigest } from '../src/host/evidence.ts'
import { OwnedCalls, runHumanStep } from '../src/host/executors.ts'
import { evaluateTurnClose } from '../src/host/gates.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import { advanceIntake } from '../src/host/intake.ts'
import { issueCompletionReceipt, readReceipt } from '../src/host/receipts.ts'
import {
  concentratedClassText,
  concentratedFindingClasses,
  provisionalReviewSteps,
} from '../src/host/review.ts'
import {
  createRun,
  setRunStatus,
  settleStep,
  type WorkflowRun,
  writeRun,
} from '../src/host/runs.ts'
import { renderMainSteer } from '../src/host/steer.ts'
import { taskIdOf } from '../src/host/tasks.ts'
import { contributedIntake } from './intake-definition.ts'

const TEMP_DIRECTORIES: string[] = []

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-drafts-'))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

afterEach(async () => {
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    }),
  )
})

describe('intake drafts', () => {
  it('writes an atomic draft path and never creates the change directory', async () => {
    const workspace = await tempWorkspace()
    expect(draftDirectory('auth')).toBe('.dsh/workflows/drafts/auth')
    expect(draftPath('auth', 'requirements.md')).toBe('.dsh/workflows/drafts/auth/requirements.md')
    const written = await writeDraft(workspace, 'auth', 'requirements.md', 'users and outcomes\n')
    expect(written.path).toBe('.dsh/workflows/drafts/auth/requirements.md')
    expect(await readDraft(workspace, 'auth', 'requirements.md')).toBe('users and outcomes\n')
    const names = await readdir(join(workspace, DRAFTS_ROOT, 'auth'))
    expect(names).toEqual(['requirements.md'])
    expect(await readdir(join(workspace, 'openspec')).catch(() => undefined)).toBeUndefined()
    const info = await lstat(
      join(workspace, '.dsh', 'workflows', 'drafts', 'auth', 'requirements.md'),
    )
    expect(info.isFile()).toBe(true)
  })

  it('refuses an invalid draft name and an escaping artifact path', async () => {
    const workspace = await tempWorkspace()
    for (const name of ['../auth', 'Auth', 'auth/v2', '', '..']) {
      expect(() => draftDirectory(name), name).toThrow(/not a validated change name/u)
      await expect(writeDraft(workspace, name, 'requirements.md', 'x'), name).rejects.toThrow()
    }
    for (const artifact of [
      '../requirements.md',
      '/etc/passwd',
      'a/../../b.md',
      'nested/../x.md',
      '',
    ]) {
      expect(() => draftPath('auth', artifact), artifact).toThrow()
      await expect(writeDraft(workspace, 'auth', artifact, 'x'), artifact).rejects.toThrow()
    }
  })

  it('keeps the existing draft when the atomic replacement fails', async () => {
    const workspace = await tempWorkspace()
    await writeDraft(workspace, 'auth', 'requirements.md', 'original\n')
    await expect(
      writeDraft(workspace, 'auth', 'requirements.md', 'replacement\n', {
        rename: async () => {
          throw new Error('rename failed')
        },
      }),
    ).rejects.toThrow(/rename failed/u)
    expect(await readDraft(workspace, 'auth', 'requirements.md')).toBe('original\n')
    expect(
      (await readdir(join(workspace, DRAFTS_ROOT, 'auth'))).filter((name) => name.endsWith('.tmp')),
    ).toEqual([])
  })

  it('refuses a draft directory that is a link outside the workspace', async () => {
    const workspace = await tempWorkspace()
    const outside = await tempWorkspace()
    await mkdir(join(workspace, '.dsh', 'workflows'), { recursive: true })
    await symlink(
      outside,
      join(workspace, DRAFTS_ROOT),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    await expect(writeDraft(workspace, 'auth', 'requirements.md', 'x')).rejects.toThrow(
      /drafts directory is a link/u,
    )
  })

  it('refuses a link redirecting a draft into openspec/changes', async () => {
    const workspace = await tempWorkspace()
    await mkdir(join(workspace, DRAFTS_ROOT), { recursive: true })
    await symlink(
      workspace,
      join(workspace, DRAFTS_ROOT, 'auth'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    await expect(
      writeDraft(workspace, 'auth', 'openspec/changes/auth/requirements.md', 'x'),
    ).rejects.toThrow(/link|escapes/u)
    expect(await readdir(join(workspace, 'openspec')).catch(() => undefined)).toBeUndefined()
  })

  it('creates nothing outside the workspace before refusing a linked ancestor', async () => {
    const workspace = await tempWorkspace()
    const outside = await tempWorkspace()
    await mkdir(join(workspace, '.dsh'), { recursive: true })
    await symlink(
      outside,
      join(workspace, '.dsh', 'workflows'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    await expect(writeDraft(workspace, 'auth', 'requirements.md', 'x')).rejects.toThrow(/link/u)
    expect(await readdir(outside)).toEqual([])

    const second = await tempWorkspace()
    const outsideSecond = await tempWorkspace()
    await mkdir(join(second, DRAFTS_ROOT), { recursive: true })
    await symlink(
      outsideSecond,
      join(second, DRAFTS_ROOT, 'auth'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    await expect(writeDraft(second, 'auth', 'requirements.md', 'x')).rejects.toThrow(
      /link|escapes/u,
    )
    expect(await readdir(outsideSecond)).toEqual([])
  })
})

describe('change-intake engine', () => {
  function intakeDefinition(): Definition {
    return contributedIntake()
  }

  /** One engine-shipped definition, validated exactly as the registry loads it. */
  function shipped(id: string): Definition {
    const definition = loadShippedDefinitions().find((entry) => entry.id === id)
    if (definition === undefined) throw new Error(`the ${id} definition is not shipped`)
    return definition
  }

  function newRun(definition: Definition, workspace: string): WorkflowRun {
    return createRun({
      definition: 'change-intake',
      trigger: 'tool.pre-execute',
      session: 'session-1',
      workspace,
      context: { name: 'auth' },
      steps: definition.steps.map((step) => step.id),
      now: 1_000,
    })
  }

  async function writeChangeArtifacts(workspace: string): Promise<void> {
    for (const [file, content] of [
      ['proposal.md', '# Proposal\n'],
      ['design.md', '# Design\n'],
      ['tasks.md', '- [ ] 1.1 Task\n'],
      ['specs/auth/spec.md', '# Spec\n'],
    ] as const) {
      await mkdir(join(workspace, 'openspec', 'changes', 'auth', dirname(file)), {
        recursive: true,
      })
      await writeFile(join(workspace, 'openspec', 'changes', 'auth', file), content, 'utf8')
    }
  }

  /** A whole-spec record under the native or the legacy store, current by default. */
  async function writeSpecReviewRecord(
    workspace: string,
    verdict: 'PASS' | 'ERROR' = 'PASS',
    root = '.dsh/workflows/records',
    failureClass?: string,
  ): Promise<string> {
    const digest = await currentSpecDigest(workspace, 'auth')
    if (digest === undefined) throw new Error('the auth change artifacts are unreadable')
    const directory = join(workspace, ...root.split('/'), 'spec-review', 'auth')
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, 'spec.json'),
      `${JSON.stringify({
        ...(root === '.dsh/workflows/records' ? { definition: 'spec-review' } : {}),
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest,
        verdict,
        findings: [],
        ...(failureClass === undefined ? {} : { failureClass }),
        time: '2026-11-08T00:00:00.000Z',
        target: { provider: 'codex-subagent' },
      })}\n`,
      'utf8',
    )
    return digest
  }

  it('walks the seven steps in order, completes create-change from its owned call, and never dispatches delegate', async () => {
    const workspace = await tempWorkspace()
    const definition = intakeDefinition()
    const specReviewStep = definition.steps.find((step) => step.id === 'spec-review')
    expect(specReviewStep?.executor).toBe('review')
    expect(specReviewStep?.ownership).toBeUndefined()
    const owned = new OwnedCalls()
    const auth = HostAuth.fromKey('test-intake-advance-key-012345')
    const toolCalls: Array<{
      callId: string
      name: string
      arguments: Record<string, unknown>
      ok: boolean
    }> = []
    const shellResults: Array<{
      callId: string
      command: string
      at: number
      exitCode: number
      foreground: boolean
    }> = []
    const context = {
      workspace,
      values: { name: 'auth' },
      toolCalls,
      shellResults,
      stepStartedAt: 2_500,
    }
    let delegateCalls = 0
    let reviewStarts = 0
    const hostShell = process.platform === 'win32' ? 'pwsh' : 'bash'
    let run = newRun(definition, workspace)

    const advance = (): ReturnType<typeof advanceIntake> =>
      advanceIntake({
        run,
        definition,
        values: { name: 'auth' },
        evidenceContext: context,
        owned,
        installedLegacy: new Set(['delegation-rules', 'goal-continuity']),
        enabledLegacy: new Set(),
        auth,
        now: 2_000,
        toolRunner: {
          async call(request) {
            if (request.name === 'delegate') delegateCalls += 1
            expect(request.name).toBe(hostShell)
            const command = String(request.arguments.command ?? '')
            expect(command).toBe('openspec new change auth')
            toolCalls.push({
              callId: request.callId,
              name: hostShell,
              arguments: { ...request.arguments },
              ok: true,
            })
            await mkdir(join(workspace, 'openspec', 'changes', 'auth'), { recursive: true })
            await writeFile(
              join(workspace, 'openspec', 'changes', 'auth', '.openspec.yaml'),
              'version: 1\n',
              'utf8',
            )
            return { ok: true }
          },
        },
        readRecord: async () => {
          throw new Error('the owned spec-review step must not read the legacy record')
        },
        reviewStep: async ({ run: reviewRun, step }) => {
          reviewStarts += 1
          const digest = await writeSpecReviewRecord(workspace)
          return settleStep(reviewRun, step.id, 'done', {
            at: 2_000,
            evidence: {
              kind: 'record',
              path: '.dsh/workflows/records/spec-review/auth/spec.json',
              digest,
            },
          })
        },
        questions: { ask: async () => ({ answer: 'yes' }) },
      })

    let result = await advance()
    expect(result.waiting?.stepId).toBe('requirements')
    expect(result.waiting?.paths).toEqual(['.dsh/workflows/drafts/auth/requirements.md'])
    await writeDraft(workspace, 'auth', 'requirements.md', 'x'.repeat(200))
    run = (await advance()).run
    expect(run.steps.find((step) => step.id === 'requirements')?.state).toBe('done')
    await writeDraft(workspace, 'auth', 'architecture.md', 'architecture\n')
    run = (await advance()).run
    expect(run.steps.find((step) => step.id === 'architecture')?.state).toBe('done')
    await writeDraft(workspace, 'auth', 'interface.md', 'interface\n')
    result = await advance()
    expect(result.run.steps.find((step) => step.id === 'interface')?.state).toBe('done')
    expect(result.waiting?.stepId).toBe('spec')
    expect(toolCalls).toHaveLength(1)
    expect(owned.has(toolCalls[0]?.callId ?? '')).toBe(true)
    run = result.run
    expect(run.steps.find((step) => step.id === 'create-change')?.state).toBe('done')
    expect(delegateCalls).toBe(0)

    await writeChangeArtifacts(workspace)
    shellResults.push({
      callId: 'check-1',
      command: 'openspec validate auth --strict',
      at: 3_000,
      exitCode: 0,
      foreground: true,
    })
    const finished = await advance()
    run = finished.run
    expect(finished.completed).toBe(true)
    expect(await readReceipt(workspace, 'auth', auth)).toMatchObject({
      kind: 'intake',
      change: 'auth',
    })
    expect(run.steps.find((step) => step.id === 'spec')?.state).toBe('done')
    expect(run.steps.find((step) => step.id === 'spec-review')?.state).toBe('done')
    expect(run.steps.find((step) => step.id === 'spec-review')?.evidence?.path).toBe(
      '.dsh/workflows/records/spec-review/auth/spec.json',
    )
    expect(run.steps.find((step) => step.id === 'approval')?.state).toBe('done')
    expect(reviewStarts).toBe(1)
    expect(delegateCalls).toBe(0)
    expect(toolCalls).toHaveLength(1)
  })

  it('advances the persisted branch successor instead of the first open step', async () => {
    const workspace = await tempWorkspace()
    const definition = intakeDefinition()
    const base = newRun(definition, workspace)
    const run: WorkflowRun = { ...base, nextStep: 'spec-review', branchPath: ['spec-review'] }
    let reviewed: string | undefined
    const result = await advanceIntake({
      run,
      definition,
      values: { name: 'auth' },
      evidenceContext: { workspace, values: { name: 'auth' } },
      owned: new OwnedCalls(),
      installedLegacy: new Set(['delegation-rules']),
      enabledLegacy: new Set(['delegation-rules/spec-review']),
      now: 2_000,
      reviewStep: async ({ step }) => {
        reviewed = step.id
        return undefined
      },
    })
    // The requirements step is open in definition order, but the persisted
    // branch selects the review; the advance must start there.
    expect(reviewed).toBe('spec-review')
    expect(result.waiting?.stepId).toBe('spec-review')
  })

  it('settles the spec review from a current native whole-spec PASS without starting a review', async () => {
    const workspace = await tempWorkspace()
    const definition = intakeDefinition()
    let run = newRun(definition, workspace)
    for (const step of ['requirements', 'architecture', 'interface', 'create-change', 'spec']) {
      run = settleStep(run, step, 'done', { at: 1_500 })
    }
    await writeChangeArtifacts(workspace)
    const digest = await writeSpecReviewRecord(workspace)
    let reviewStarts = 0
    const result = await advanceIntake({
      run,
      definition,
      values: { name: 'auth' },
      evidenceContext: { workspace, values: { name: 'auth' } },
      owned: new OwnedCalls(),
      installedLegacy: new Set(['delegation-rules', 'goal-continuity']),
      enabledLegacy: new Set(['delegation-rules/spec-review']),
      now: 2_000,
      reviewStep: async () => {
        reviewStarts += 1
        return undefined
      },
    })
    expect(reviewStarts).toBe(0)
    expect(result.completed).toBe(false)
    const review = result.run.steps.find((step) => step.id === 'spec-review')
    expect(review?.state).toBe('done')
    expect(review?.evidence).toMatchObject({
      path: '.dsh/workflows/records/spec-review/auth/spec.json',
      digest,
    })
    expect(result.waiting?.stepId).toBe('approval')
    // The same record suppresses the built-in spec-review trigger: no second review.
    const conditionContext = await buildConditionContext({
      workspace,
      change: 'auth',
      event: { kind: 'turn.stopping' },
    })
    expect(conditionContext.records.spec).toMatchObject({
      verdict: 'PASS',
      digest,
      current: true,
      pass: true,
    })
  })

  it('reopens a done whole-spec step from its ERROR and starts the review on the retry', async () => {
    const workspace = await tempWorkspace()
    const definition = intakeDefinition()
    await writeChangeArtifacts(workspace)
    const digest = await writeSpecReviewRecord(workspace, 'ERROR')
    let run = newRun(definition, workspace)
    for (const step of ['requirements', 'architecture', 'interface', 'create-change', 'spec']) {
      run = settleStep(run, step, 'done', { at: 1_500 })
    }
    // The pre-fix state: the ERROR record had completed the review prerequisite.
    run = settleStep(run, 'spec-review', 'done', {
      at: 1_500,
      evidence: {
        kind: 'record',
        path: '.dsh/workflows/records/spec-review/auth/spec.json',
        digest,
      },
    })
    const answered = await advanceIntake({
      run,
      definition,
      values: { name: 'auth' },
      evidenceContext: { workspace, values: { name: 'auth' } },
      owned: new OwnedCalls(),
      installedLegacy: new Set(['delegation-rules', 'goal-continuity']),
      enabledLegacy: new Set(['delegation-rules/spec-review']),
      now: 2_000,
      questions: { ask: async () => ({ answer: 'yes' }) },
    })
    // The affirmative answer cannot carry the run past a non-PASS review: the
    // current ERROR reopens the step and never completes or approves it.
    expect(answered.completed).toBe(false)
    expect(answered.run.steps.find((step) => step.id === 'approval')?.state).toBe('done')
    const reopened = answered.run.steps.find((step) => step.id === 'spec-review')
    expect(reopened?.state).toBe('open')
    expect(reopened?.evidence).toBeUndefined()
    expect(answered.waiting?.stepId).toBe('spec-review')

    // The retry starts the review again and only its current PASS completes.
    let reviewStarts = 0
    const retried = await advanceIntake({
      run: answered.run,
      definition,
      values: { name: 'auth' },
      evidenceContext: { workspace, values: { name: 'auth' } },
      owned: new OwnedCalls(),
      installedLegacy: new Set(['delegation-rules', 'goal-continuity']),
      enabledLegacy: new Set(['delegation-rules/spec-review']),
      now: 2_100,
      reviewStep: async ({ run: reviewRun, step }) => {
        reviewStarts += 1
        const passDigest = await writeSpecReviewRecord(workspace)
        return settleStep(reviewRun, step.id, 'done', {
          at: 2_100,
          evidence: {
            kind: 'record',
            path: '.dsh/workflows/records/spec-review/auth/spec.json',
            digest: passDigest,
          },
        })
      },
    })
    expect(reviewStarts).toBe(1)
    expect(retried.completed).toBe(true)
    expect(retried.run.steps.find((step) => step.id === 'spec-review')?.state).toBe('done')
  })

  it('starts a new round from a shared whole-spec ERROR and completes on the later PASS', async () => {
    const workspace = await tempWorkspace()
    const definition = intakeDefinition()
    await writeChangeArtifacts(workspace)
    // The built-in `spec-review` definition wrote this ERROR for the same shared
    // whole-spec identity the intake step reads.
    await writeSpecReviewRecord(workspace, 'ERROR')
    let run = newRun(definition, workspace)
    for (const step of ['requirements', 'architecture', 'interface', 'create-change', 'spec']) {
      run = settleStep(run, step, 'done', { at: 1_500 })
    }
    let reviewStarts = 0
    // The existing ERROR is not reused: the intake starts its own review round.
    const first = await advanceIntake({
      run,
      definition,
      values: { name: 'auth' },
      evidenceContext: { workspace, values: { name: 'auth' } },
      owned: new OwnedCalls(),
      installedLegacy: new Set(['delegation-rules', 'goal-continuity']),
      enabledLegacy: new Set(),
      now: 2_000,
      questions: { ask: async () => ({ answer: 'yes' }) },
      reviewStep: async () => {
        reviewStarts += 1
        return undefined
      },
    })
    expect(reviewStarts).toBe(1)
    expect(first.completed).toBe(false)
    const pending = first.run.steps.find((step) => step.id === 'spec-review')
    expect(pending?.state).toBe('open')
    expect(pending?.evidence).toBeUndefined()
    // No approval was requested and completion stays unavailable.
    expect(first.run.steps.find((step) => step.id === 'approval')?.state).toBe('open')
    const steered: string[] = []
    const closeContext = { workspace, values: { name: 'auth' } }
    const close = evaluateTurnClose({
      run: first.run,
      definition,
      agent: { steer: (text: string) => steered.push(text) },
      evidenceContext: closeContext,
      turn: 1,
      maxBlocks: definition.settings.maxBlocks,
      installedLegacy: new Set(['delegation-rules', 'goal-continuity']),
      enabledLegacy: new Set(),
      provisionalReviews: await provisionalReviewSteps(first.run, definition, closeContext),
    })
    // An ERROR is not coverage: until the started round is live the owned
    // review step refuses the close, with no refusal budget release and no
    // VIOLATION.
    expect(close.kind).toBe('refuse')
    expect(close.run.violations).toHaveLength(0)
    expect(steered).toHaveLength(1)
    expect(steered[0]).toContain('spec-review')
    // While the started review is live the close is the silent waiting close.
    const waiting = evaluateTurnClose({
      run: first.run,
      definition,
      agent: { steer: (text: string) => steered.push(text) },
      evidenceContext: closeContext,
      turn: 2,
      maxBlocks: definition.settings.maxBlocks,
      installedLegacy: new Set(['delegation-rules', 'goal-continuity']),
      enabledLegacy: new Set(),
      provisionalReviews: new Set(['spec-review']),
      review: { uncovered: [], live: ['run-live'] },
    })
    expect(waiting.kind).toBe('allow')
    expect(steered).toHaveLength(1)

    // A stale ERROR record is not evidence either: with the step open and no
    // live review the close is still refused.
    await writeFile(
      join(workspace, '.dsh/workflows/records/spec-review/auth/spec.json'),
      `${JSON.stringify({
        definition: 'spec-review',
        rule: 'spec-review',
        change: 'auth',
        phase: 'spec',
        scope: 'whole',
        digest: 'b'.repeat(64),
        verdict: 'ERROR',
        findings: [],
        time: '2026-11-08T00:00:00.000Z',
        target: { provider: 'codex-subagent' },
      })}\n`,
      'utf8',
    )
    const staleSteers: string[] = []
    const staleContext = { workspace, values: { name: 'auth' } }
    const stale = evaluateTurnClose({
      run: first.run,
      definition,
      agent: { steer: (text: string) => staleSteers.push(text) },
      evidenceContext: staleContext,
      turn: 2,
      maxBlocks: definition.settings.maxBlocks,
      installedLegacy: new Set(['delegation-rules', 'goal-continuity']),
      enabledLegacy: new Set(),
      provisionalReviews: await provisionalReviewSteps(first.run, definition, staleContext),
    })
    expect(stale.kind).toBe('refuse')
    expect(staleSteers[0]).toContain('spec-review')

    // The shared built-in review later publishes a current PASS; the next close
    // completes the intake from it without starting a second review.
    const passDigest = await writeSpecReviewRecord(workspace)
    const retried = await advanceIntake({
      run: first.run,
      definition,
      values: { name: 'auth' },
      evidenceContext: { workspace, values: { name: 'auth' } },
      owned: new OwnedCalls(),
      installedLegacy: new Set(['delegation-rules', 'goal-continuity']),
      enabledLegacy: new Set(),
      now: 2_100,
      questions: { ask: async () => ({ answer: 'yes' }) },
      reviewStep: async () => {
        reviewStarts += 1
        return undefined
      },
    })
    expect(reviewStarts).toBe(1)
    expect(retried.completed).toBe(true)
    const done = retried.run.steps.find((step) => step.id === 'spec-review')
    expect(done?.state).toBe('done')
    expect(done?.evidence).toMatchObject({
      path: '.dsh/workflows/records/spec-review/auth/spec.json',
      digest: passDigest,
    })
    expect(retried.run.steps.find((step) => step.id === 'approval')?.state).toBe('done')
  })

  it('starts a new round instead of settling a whole-scope step from a predecessor ERROR', async () => {
    const workspace = await tempWorkspace()
    await writeChangeArtifacts(workspace)
    const definition = shipped('spec-review')
    // A predecessor's current ERROR matches the shipped step's declared
    // PASS|ERROR contract, but only a PASS may settle a new run's step.
    await writeSpecReviewRecord(workspace, 'ERROR')
    const run = createRun({
      definition: definition.id,
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace,
      context: { name: 'auth' },
      steps: definition.steps.map((step) => step.id),
      now: 1_000,
    })
    let reviewStarts = 0
    const result = await advanceIntake({
      run,
      definition,
      values: { name: 'auth' },
      evidenceContext: { workspace, values: { name: 'auth' } },
      owned: new OwnedCalls(),
      installedLegacy: new Set(),
      now: 2_000,
      reviewStep: async () => {
        reviewStarts += 1
        return undefined
      },
    })
    expect(reviewStarts).toBe(1)
    expect(result.completed).toBe(false)
    const review = result.run.steps.find((step) => step.id === 'review')
    expect(review?.state).not.toBe('done')
  })

  /** A shipped task-review run over one checked task and a stored ERROR record. */
  async function taskErrorSetup(failureClass?: string): Promise<{
    workspace: string
    definition: Definition
    taskId: string
    recordPath: string
    digest: string
    run: WorkflowRun
  }> {
    const workspace = await tempWorkspace()
    await writeChangeArtifacts(workspace)
    await writeFile(
      join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'),
      '- [x] 1.1 Task\n',
      'utf8',
    )
    const definition = shipped('task-review')
    const taskId = taskIdOf('Task')
    const recordPath = `.dsh/workflows/records/task-review/auth/tasks/${taskId}.json`
    const digest = 'a'.repeat(64)
    await mkdir(dirname(join(workspace, recordPath)), { recursive: true })
    await writeFile(
      join(workspace, recordPath),
      `${JSON.stringify({
        rule: 'task-review',
        change: 'auth',
        phase: 'task',
        scope: 'task',
        taskId,
        digest,
        verdict: 'ERROR',
        ...(failureClass === undefined ? {} : { failureClass }),
        findings: [
          {
            severity: 'P1',
            class: 'missing-test',
            title: 'No test',
            evidence: 'the change has no test',
            fix: 'add the test',
          },
          {
            severity: 'P1',
            class: 'missing-test',
            title: 'No second test',
            evidence: 'the second path has no test',
            fix: 'add the second test',
          },
        ],
        time: '2026-11-08T00:00:00.000Z',
        target: { provider: 'codex-subagent' },
      })}\n`,
      'utf8',
    )
    const run = createRun({
      definition: definition.id,
      trigger: 'fs.change',
      session: 'session-1',
      workspace,
      context: { name: 'auth', taskId },
      steps: definition.steps.map((step) => step.id),
      now: 1_000,
    })
    return { workspace, definition, taskId, recordPath, digest, run }
  }

  it('starts a new round instead of settling a fresh task-scope step from a predecessor ERROR', async () => {
    const setup = await taskErrorSetup()
    let reviewStarts = 0
    const result = await advanceIntake({
      run: setup.run,
      definition: setup.definition,
      values: { name: 'auth', taskId: setup.taskId },
      evidenceContext: {
        workspace: setup.workspace,
        values: { name: 'auth', taskId: setup.taskId },
      },
      owned: new OwnedCalls(),
      installedLegacy: new Set(),
      now: 2_000,
      reviewStep: async () => {
        reviewStarts += 1
        return undefined
      },
    })
    // A stored ERROR is not reused: the fresh run starts its own reviewer, and
    // only that publication settles the attempt.
    expect(reviewStarts).toBe(1)
    expect(result.completed).toBe(false)
    const review = result.run.steps.find((step) => step.id === 'review')
    expect(review?.state).toBe('open')
    expect(review?.evidence).toBeUndefined()
    expect(result.waiting?.stepId).toBe('review')
  })

  it('settles a terminal task-scope ERROR blocked and starts no reviewer', async () => {
    const setup = await taskErrorSetup('invalid-output')
    const settled = settleStep(setup.run, 'review', 'failed', {
      at: 1_500,
      evidence: { kind: 'record', path: setup.recordPath, digest: setup.digest },
      failureClass: 'invalid-output',
    })
    let reviewStarts = 0
    const result = await advanceIntake({
      run: settled,
      definition: setup.definition,
      values: { name: 'auth', taskId: setup.taskId },
      evidenceContext: {
        workspace: setup.workspace,
        values: { name: 'auth', taskId: setup.taskId },
      },
      owned: new OwnedCalls(),
      installedLegacy: new Set(),
      now: 2_000,
      reviewStep: async () => {
        reviewStarts += 1
        return undefined
      },
    })
    // A terminal invalid-output ERROR is a settled verdict: it keeps the unit
    // due with the explicit fresh round and never starts an automatic retry.
    expect(reviewStarts).toBe(0)
    expect(result.completed).toBe(false)
    const review = result.run.steps.find((step) => step.id === 'review')
    expect(review?.state).toBe('blocked')
    expect(review?.at).toBe(2_000)
    expect(review?.evidence).toMatchObject({ path: setup.recordPath, digest: setup.digest })
    expect(review?.settlement).toMatchObject({ verdict: 'ERROR', findings: 2 })
    expect(review?.settlement?.classes).toContain('missing-test (2)')
    expect(review?.reason).toContain('invalid-output')
    expect(review?.reason).toContain('missing-test (2)')
    expect(review?.reason).toContain('workflows(action: "start"')
    expect(review?.reason).toContain(`task: "${setup.taskId}"`)
    expect(review?.reason).not.toContain('next close retries')
    expect(result.waiting?.stepId).toBe('review')
  })

  it('preserves an unchanged terminal task-scope ERROR instead of reopening it', async () => {
    const setup = await taskErrorSetup('invalid-output')
    const classes =
      concentratedClassText(
        concentratedFindingClasses([{ class: 'missing-test' }, { class: 'missing-test' }]),
      ) ?? ''
    const original =
      'the original terminal review text; the close is allowed with the failure visible'
    const settled = settleStep(setup.run, 'review', 'failed', {
      at: 1_500,
      reason: original,
      evidence: { kind: 'record', path: setup.recordPath, digest: setup.digest },
      failureClass: 'invalid-output',
      settlement: { verdict: 'ERROR', findings: 2, classes },
    })
    let reviewStarts = 0
    const result = await advanceIntake({
      run: settled,
      definition: setup.definition,
      values: { name: 'auth', taskId: setup.taskId },
      evidenceContext: {
        workspace: setup.workspace,
        values: { name: 'auth', taskId: setup.taskId },
      },
      owned: new OwnedCalls(),
      installedLegacy: new Set(),
      now: 2_000,
      reviewStep: async () => {
        reviewStarts += 1
        return undefined
      },
    })
    // The advance checks the stored terminal verdict before reopening: the
    // unchanged settlement keeps its failed state, reason, and timestamp.
    expect(reviewStarts).toBe(0)
    expect(result.completed).toBe(false)
    const review = result.run.steps.find((step) => step.id === 'review')
    expect(review?.state).toBe('failed')
    expect(review?.at).toBe(1_500)
    expect(review?.reason).toBe(original)
    expect(result.run.updatedAt).toBe(1_500)
    expect(result.waiting?.stepId).toBe('review')
  })

  it('preserves an unchanged whole-scope terminal ERROR instead of reopening it', async () => {
    const workspace = await tempWorkspace()
    await writeChangeArtifacts(workspace)
    const definition = shipped('spec-review')
    const digest = await writeSpecReviewRecord(
      workspace,
      'ERROR',
      '.dsh/workflows/records',
      'invalid-output',
    )
    const run = createRun({
      definition: definition.id,
      trigger: 'turn.stopping',
      session: 'session-1',
      workspace,
      context: { name: 'auth' },
      steps: definition.steps.map((step) => step.id),
      now: 1_000,
    })
    const original = 'the original whole-scope terminal review text'
    const settled = settleStep(run, 'review', 'failed', {
      at: 1_500,
      reason: original,
      evidence: {
        kind: 'record',
        path: '.dsh/workflows/records/spec-review/auth/spec.json',
        digest,
      },
      failureClass: 'invalid-output',
      settlement: { verdict: 'ERROR', findings: 0, classes: '' },
    })
    let reviewStarts = 0
    const result = await advanceIntake({
      run: settled,
      definition,
      values: { name: 'auth' },
      evidenceContext: { workspace, values: { name: 'auth' } },
      owned: new OwnedCalls(),
      installedLegacy: new Set(),
      now: 2_000,
      reviewStep: async () => {
        reviewStarts += 1
        return undefined
      },
    })
    expect(reviewStarts).toBe(0)
    const review = result.run.steps.find((step) => step.id === 'review')
    expect(review?.state).toBe('failed')
    expect(review?.at).toBe(1_500)
    expect(review?.reason).toBe(original)
    expect(result.run.updatedAt).toBe(1_500)
  })

  it('dispatches a retryable task-scope ERROR regardless of the finding classes', async () => {
    const counts: number[] = []
    for (const classes of [
      ['missing-test', 'api-contract'],
      ['missing-test', 'missing-test'],
    ]) {
      const setup = await taskErrorSetup()
      await writeFile(
        join(setup.workspace, setup.recordPath),
        `${JSON.stringify({
          rule: 'task-review',
          change: 'auth',
          phase: 'task',
          scope: 'task',
          taskId: setup.taskId,
          digest: setup.digest,
          verdict: 'ERROR',
          // A start/transport failure carries no verdict: the next advance
          // retries the review instead of settling the record.
          failureClass: 'provider-not-started',
          findings: classes.map((className, index) => ({
            severity: 'P1',
            class: className,
            title: `Finding ${String(index)}`,
            evidence: 'the record proves it',
            fix: 'repair it',
          })),
          time: '2026-11-08T00:00:00.000Z',
          target: { provider: 'codex-subagent' },
        })}\n`,
        'utf8',
      )
      const blocked = settleStep(setup.run, 'review', 'blocked', {
        at: 1_500,
        evidence: { kind: 'record', path: setup.recordPath, digest: setup.digest },
      })
      let reviewStarts = 0
      await advanceIntake({
        run: blocked,
        definition: setup.definition,
        values: { name: 'auth', taskId: setup.taskId },
        evidenceContext: {
          workspace: setup.workspace,
          values: { name: 'auth', taskId: setup.taskId },
        },
        owned: new OwnedCalls(),
        installedLegacy: new Set(),
        now: 2_000,
        reviewStep: async () => {
          reviewStarts += 1
          return undefined
        },
      })
      counts.push(reviewStarts)
    }
    // Two distinct classes and two repeated classes must dispatch alike.
    expect(counts).toEqual([1, 1])
  })

  it('refreshes a blocked FINDINGS step when the record is replaced by an ERROR', async () => {
    const setup = await taskErrorSetup('invalid-output')
    const blocked = settleStep(setup.run, 'review', 'blocked', {
      at: 1_500,
      reason:
        'the review settled on FINDINGS (2 P0/P1) at digest ' +
        `${setup.digest} (record ${setup.recordPath}); concentrated classes: api-contract (2)`,
      evidence: { kind: 'record', path: setup.recordPath, digest: setup.digest },
      failureClass: 'invalid-output',
    })
    const result = await advanceIntake({
      run: blocked,
      definition: setup.definition,
      values: { name: 'auth', taskId: setup.taskId },
      evidenceContext: {
        workspace: setup.workspace,
        values: { name: 'auth', taskId: setup.taskId },
      },
      owned: new OwnedCalls(),
      installedLegacy: new Set(),
      now: 2_000,
      reviewStep: async () => {
        throw new Error('a replaced record must settle without starting a reviewer')
      },
    })
    const review = result.run.steps.find((step) => step.id === 'review')
    expect(review?.state).toBe('blocked')
    expect(review?.reason).toContain('ERROR')
    expect(review?.reason).toContain('missing-test (2)')
    expect(review?.reason).not.toContain('api-contract')
  })

  it('preserves an unchanged terminal ERROR whose finding classes do not repeat', async () => {
    const setup = await taskErrorSetup()
    await writeFile(
      join(setup.workspace, setup.recordPath),
      `${JSON.stringify({
        rule: 'task-review',
        change: 'auth',
        phase: 'task',
        scope: 'task',
        taskId: setup.taskId,
        digest: setup.digest,
        verdict: 'ERROR',
        failureClass: 'invalid-output',
        findings: [
          {
            severity: 'P1',
            class: 'missing-test',
            title: 'No test',
            evidence: 'the change has no test',
            fix: 'add the test',
          },
          {
            severity: 'P1',
            class: 'api-contract',
            title: 'Contract drift',
            evidence: 'the API differs',
            fix: 'align the API',
          },
        ],
        time: '2026-11-08T00:00:00.000Z',
        target: { provider: 'codex-subagent' },
      })}\n`,
      'utf8',
    )
    const blocked = settleStep(setup.run, 'review', 'blocked', {
      at: 1_500,
      reason: 'the original review returned ERROR: the reviewer saw it',
      evidence: { kind: 'record', path: setup.recordPath, digest: setup.digest },
      failureClass: 'invalid-output',
      // Distinct classes add no line, and the unchanged structured settlement
      // keeps the original text and timestamp.
      settlement: { verdict: 'ERROR', findings: 2, classes: '' },
    })
    let reviewed = 0
    const result = await advanceIntake({
      run: blocked,
      definition: setup.definition,
      values: { name: 'auth', taskId: setup.taskId },
      evidenceContext: {
        workspace: setup.workspace,
        values: { name: 'auth', taskId: setup.taskId },
      },
      owned: new OwnedCalls(),
      installedLegacy: new Set(),
      now: 2_000,
      reviewStep: async ({ run: current }) => {
        reviewed += 1
        return current
      },
    })
    const review = result.run.steps.find((step) => step.id === 'review')
    expect(reviewed).toBe(0)
    expect(review?.reason).toBe('the original review returned ERROR: the reviewer saw it')
    expect(review?.at).toBe(1_500)
  })

  it('keeps create-change open until .openspec.yaml exists without re-dispatching', async () => {
    const workspace = await tempWorkspace()
    const definition = intakeDefinition()
    const owned = new OwnedCalls()
    let run = newRun(definition, workspace)
    for (const step of ['requirements', 'architecture', 'interface']) {
      run = settleStep(run, step, 'done', { at: 1_500 })
    }
    const toolCalls: Array<{
      callId: string
      name: string
      arguments: Record<string, unknown>
      ok: boolean
    }> = []
    let dispatches = 0
    const advance = (): ReturnType<typeof advanceIntake> =>
      advanceIntake({
        run,
        definition,
        values: { name: 'auth' },
        evidenceContext: { workspace, values: { name: 'auth' }, toolCalls },
        owned,
        installedLegacy: new Set(['delegation-rules', 'goal-continuity']),
        now: 2_000,
        toolRunner: {
          async call(request) {
            dispatches += 1
            toolCalls.push({
              callId: request.callId,
              name: request.name,
              arguments: { ...request.arguments },
              ok: true,
            })
            return { ok: true }
          },
        },
      })
    let result = await advance()
    run = result.run
    expect(run.steps.find((step) => step.id === 'create-change')?.state).toBe('open')
    expect(result.waiting?.stepId).toBe('create-change')
    result = await advance()
    run = result.run
    expect(dispatches).toBe(1)
    expect(run.steps.find((step) => step.id === 'create-change')?.state).toBe('open')
    await mkdir(join(workspace, 'openspec', 'changes', 'auth'), { recursive: true })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'auth', '.openspec.yaml'),
      'version: 1\n',
      'utf8',
    )
    result = await advance()
    run = result.run
    expect(run.steps.find((step) => step.id === 'create-change')?.state).toBe('done')
    expect(dispatches).toBe(1)
    expect(result.waiting?.stepId).toBe('spec')
  })

  it('does not complete or revive an intake whose owned creation call failed', async () => {
    const workspace = await tempWorkspace()
    const definition = intakeDefinition()
    let run = newRun(definition, workspace)
    for (const step of ['requirements', 'architecture', 'interface']) {
      run = settleStep(run, step, 'done', { at: 1_500 })
    }
    const advance = (): ReturnType<typeof advanceIntake> =>
      advanceIntake({
        run,
        definition,
        values: { name: 'auth' },
        evidenceContext: { workspace, values: { name: 'auth' } },
        owned: new OwnedCalls(),
        installedLegacy: new Set(['delegation-rules', 'goal-continuity']),
        now: 2_000,
        toolRunner: {
          async call() {
            return { ok: false, error: 'the creation command failed' }
          },
        },
      })
    const failed = await advance()
    run = failed.run
    expect(failed.completed).toBe(false)
    expect(run.steps.find((step) => step.id === 'create-change')?.state).toBe('failed')
    const outcome = evaluateTurnClose({
      run,
      definition,
      agent: {
        steer: () => {
          throw new Error('a terminal intake run must not be steered')
        },
      },
      evidenceContext: { workspace, values: { name: 'auth' } },
      turn: 2,
      maxBlocks: 3,
      installedLegacy: new Set(['delegation-rules', 'goal-continuity']),
    })
    expect(outcome.kind).toBe('allow')
    const again = await advance()
    expect(again.completed).toBe(false)
    expect(again.run.steps.find((step) => step.id === 'create-change')?.state).toBe('failed')
  })

  it('keeps spec open when strict validation fails and shows the paths the verifier checks', async () => {
    const workspace = await tempWorkspace()
    const definition = intakeDefinition()
    const owned = new OwnedCalls()
    let run = newRun(definition, workspace)
    for (const step of ['requirements', 'architecture', 'interface', 'create-change']) {
      run = settleStep(run, step, 'done', { at: 1_500 })
    }
    await writeChangeArtifacts(workspace)
    const context = {
      workspace,
      values: { name: 'auth' },
      stepStartedAt: 1_500,
      shellResults: [
        {
          callId: 'check-2',
          command: 'openspec validate auth --strict',
          at: 2_000,
          exitCode: 1,
          foreground: true,
        },
      ],
    }
    const result = await advanceIntake({
      run,
      definition,
      values: { name: 'auth' },
      evidenceContext: context,
      owned,
      installedLegacy: new Set(['delegation-rules', 'goal-continuity']),
      now: 2_100,
    })
    expect(result.waiting?.stepId).toBe('spec')
    expect(result.run.steps.find((step) => step.id === 'spec')?.state).toBe('open')

    for (const step of definition.steps) {
      if (step.executor !== 'main' || step.evidence === undefined) continue
      const text = renderMainSteer({
        run,
        definition,
        step,
        evidenceContext: { workspace, values: { name: 'auth' } },
      })
      for (const path of collectEvidencePaths(step.evidence, {
        workspace,
        values: { name: 'auth' },
      })) {
        expect(text, step.id).toContain(path)
      }
    }
  })
})

describe('end-to-end intake receipt', () => {
  it('writes the host-authenticated completion receipt and leaves a no open', async () => {
    const workspace = await tempWorkspace()
    const auth = HostAuth.fromKey('test-intake-host-key-0123456789')
    const definition = (() => {
      return contributedIntake()
    })()
    const digest = 'a'.repeat(64)
    const runId = 'run-intake-e2e'
    let run = createRun({
      definition: 'change-intake',
      trigger: 'tool.pre-execute',
      session: 'session-1',
      workspace,
      context: { name: 'auth' },
      steps: definition.steps.map((step) => step.id),
      now: 1_000,
      id: runId,
    })
    for (const step of [
      'requirements',
      'architecture',
      'interface',
      'create-change',
      'spec',
      'spec-review',
    ]) {
      run = settleStep(run, step, 'done', { at: 1_500 })
    }
    const refusedNo = await runHumanStep({
      run,
      step: definition.steps.at(-1) as (typeof definition.steps)[number],
      questions: { ask: async () => ({ answer: 'no' }) },
      evidenceContext: { workspace, values: { name: 'auth' } },
      now: 2_000,
    })
    expect(refusedNo.steps.find((step) => step.id === 'approval')?.state).not.toBe('done')
    expect(refusedNo.status).toBe('blocked')

    const accepted = await runHumanStep({
      run,
      step: definition.steps.at(-1) as (typeof definition.steps)[number],
      questions: { ask: async () => ({ answer: 'yes' }) },
      evidenceContext: { workspace, values: { name: 'auth' } },
      now: 2_100,
    })
    expect(accepted.steps.find((step) => step.id === 'approval')?.state).toBe('done')
    await writeRun(workspace, setRunStatus(accepted, 'completed', 2_200), auth)
    const receipt = await issueCompletionReceipt(workspace, runId, digest, auth, 2_300)
    expect(receipt).toMatchObject({ kind: 'intake', change: 'auth', digest })
    expect(await readReceipt(workspace, 'auth', auth)).toMatchObject({ change: 'auth' })
  })
})

it('keeps the evidence contract when the prompt exceeds the steer budget', () => {
  const definition = contributedIntake()
  const base = definition.steps[0] as (typeof definition.steps)[number]
  const step = { ...base, prompt: 'x'.repeat(5_000) }
  const run = createRun({
    definition: definition.id,
    trigger: 'tool.pre-execute',
    session: 'session-1',
    workspace: '/workspace',
    steps: [step.id],
  })
  const text = renderMainSteer({
    run,
    definition,
    step,
    evidenceContext: { workspace: '/workspace', values: { name: 'auth' } },
  })
  expect(text.length).toBeLessThanOrEqual(2000)
  expect(text).toContain('Evidence required:')
  expect(text).toContain('.dsh/workflows/drafts/auth/requirements.md')
  expect(text).not.toContain('{name}')
})

it('does not redact a validated evidence path', () => {
  const definition = contributedIntake()
  const base = definition.steps[0] as (typeof definition.steps)[number]
  const path = '.dsh/workflows/drafts/auth/basic requirements.md'
  const step = {
    ...base,
    prompt: 'Write the file.',
    evidence: { kind: 'file' as const, path },
  }
  const run = createRun({
    definition: definition.id,
    trigger: 'tool.pre-execute',
    session: 'session-1',
    workspace: '/workspace',
    steps: [step.id],
  })
  const text = renderMainSteer({
    run,
    definition,
    step,
    evidenceContext: { workspace: '/workspace', values: { name: 'auth' } },
  })
  expect(text).toContain(path)
})
it('keeps the contract when prompt redaction expands the text', () => {
  const definition = contributedIntake()
  const base = definition.steps[0] as (typeof definition.steps)[number]
  const step = {
    ...base,
    prompt: 'Describe Basic UI behavior. '.repeat(150),
    evidence: { kind: 'file' as const, path: '.dsh/workflows/drafts/{name}/requirements.md' },
  }
  const run = createRun({
    definition: definition.id,
    trigger: 'tool.pre-execute',
    session: 'session-1',
    workspace: '/workspace',
    steps: [step.id],
  })
  const text = renderMainSteer({
    run,
    definition,
    step,
    evidenceContext: { workspace: '/workspace', values: { name: 'auth' } },
  })
  expect(text).toContain('Evidence required:')
  expect(text).toContain('.dsh/workflows/drafts/auth/requirements.md')
})

it('renders the resolved record task id in a main steer', () => {
  const definition = contributedIntake()
  const base = definition.steps[0] as (typeof definition.steps)[number]
  const step = {
    ...base,
    prompt: 'Wait for the review.',
    evidence: {
      kind: 'record' as const,
      rule: 'task-review',
      change: '{name}',
      phase: 'task',
      scope: 'task',
      task: '{taskId}',
      verdict: 'PASS',
    },
  }
  const run = createRun({
    definition: definition.id,
    trigger: 'tool.pre-execute',
    session: 'session-1',
    workspace: '/workspace',
    steps: [step.id],
  })
  const text = renderMainSteer({
    run,
    definition,
    step,
    evidenceContext: {
      workspace: '/workspace',
      values: { name: 'auth', taskId: '0123456789abcdef' },
    },
  })
  expect(text).toContain('task=0123456789abcdef')
  expect(text).not.toContain('{taskId}')
})

describe('task-review dispatch lifecycle', () => {
  // The retained tool-step dispatch path (a legacy `delegate` start step) is
  // still supported for a profile's local definition; the shipped task-review
  // definition now starts through the review executor instead.
  function taskReviewDefinition(): Definition {
    return validateDefinition({
      v: 1,
      id: 'task-review',
      name: 'Task review',
      version: 1,
      trigger: {
        kind: 'fs.change',
        match: { path: 'openspec/changes/{name}/tasks.md' },
        mode: 'active',
        dedupe: 'path+content-hash',
      },
      settings: {
        allowModelStart: false,
        risk: 'low',
        gateOwnership: 'own',
        maxBlocks: 3,
        allowIntent: false,
        allowTools: ['delegate'],
        legacy: { plugin: 'delegation-rules', signal: 'task-review' },
      },
      steps: [
        {
          id: 'start-review',
          title: 'Start the task review',
          executor: 'tool',
          tool: {
            name: 'delegate',
            args: { rule: 'task-review', change: '{name}', task: '{taskId}' },
          },
          evidence: {
            kind: 'tool',
            name: 'delegate',
            args: { rule: 'task-review', task: '{taskId}' },
          },
          next: 'await-review',
          blockTurnClose: true,
        },
        {
          id: 'await-review',
          title: 'Wait for the task review record',
          executor: 'main',
          prompt:
            'Wait for the task review record this run started. A matching PASS or ERROR closes this step; FINDINGS keeps it open until the findings are fixed and the review re-run.',
          evidence: {
            kind: 'record',
            rule: 'task-review',
            change: '{name}',
            scope: 'task',
            task: '{taskId}',
            verdicts: ['PASS', 'ERROR'],
            path: '.dsh/delegation/task-review/{name}/tasks/{taskId}.json',
          },
          next: 'complete-review',
          blockTurnClose: true,
        },
        {
          id: 'complete-review',
          title: 'Confirm the completion coverage',
          executor: 'main',
          prompt:
            'Confirm the portable task-review PASS coverage for every checked task before the change can complete. Do not tick or archive; a missing or non-PASS checked task keeps this step open.',
          evidence: { kind: 'check', source: 'task-review-coverage' },
          next: 'end',
          blockTurnClose: true,
        },
      ],
    })
  }

  interface TaskWorkspace {
    readonly workspace: string
    readonly definition: Definition
    readonly taskId: string
    readonly run: WorkflowRun
  }

  async function taskWorkspace(
    task: string,
    verdict?: 'PASS' | 'ERROR' | 'FINDINGS',
    portable = true,
  ): Promise<TaskWorkspace> {
    const workspace = await tempWorkspace()
    const definition = taskReviewDefinition()
    const taskId = taskIdOf(task)
    const changeDir = join(workspace, 'openspec', 'changes', 'auth')
    const records = join(workspace, '.dsh', 'delegation', 'task-review', 'auth', 'tasks')
    await mkdir(join(changeDir, 'reviews'), { recursive: true })
    await mkdir(records, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), `- [x] 1.1 ${task}\n`, 'utf8')
    const portableRecord = {
      rule: 'task-review',
      change: 'auth',
      scope: 'task',
      taskId,
      digest: 'a'.repeat(64),
      verdict: 'PASS',
      findings: [],
      target: { provider: 'codex-subagent' },
      time: '2026-11-10T00:00:00.000Z',
    }
    if (portable) {
      await writeFile(
        join(changeDir, 'reviews', `${taskId}.json`),
        JSON.stringify(portableRecord),
        'utf8',
      )
    }
    if (verdict !== undefined) {
      const findings =
        verdict === 'FINDINGS'
          ? [{ severity: 'P1', title: 'finding', evidence: 'evidence', fix: 'fix' }]
          : []
      await writeFile(
        join(records, `${taskId}.json`),
        JSON.stringify({ ...portableRecord, phase: 'task', verdict, findings }),
        'utf8',
      )
    }
    const run = createRun({
      definition: { id: definition.id, name: definition.name, version: definition.version },
      trigger: 'fs.change',
      session: 'session-1',
      workspace,
      context: { name: 'auth', taskId },
      steps: definition.steps.map((step) => step.id),
      now: 1_000,
    })
    return { workspace, definition, taskId, run }
  }

  it('settles start-review from a matching record without dispatching delegate', async () => {
    const { workspace, definition, taskId, run } = await taskWorkspace('Task', 'PASS')
    let calls = 0
    const result = await advanceIntake({
      run,
      definition,
      values: { name: 'auth', taskId },
      evidenceContext: { workspace, values: { name: 'auth', taskId } },
      owned: new OwnedCalls(),
      installedLegacy: new Set(['delegation-rules']),
      enabledLegacy: new Set(['delegation-rules/task-review']),
      now: 2_000,
      toolRunner: {
        async call() {
          calls += 1
          return { ok: false, error: 'a matching record must not dispatch delegate' }
        },
      },
    })
    expect(calls).toBe(0)
    expect(result.completed).toBe(true)
    expect(result.run.steps.every((step) => step.state === 'done')).toBe(true)
  })

  it('cancels a superseded run before dispatching', async () => {
    const { workspace, definition, taskId, run } = await taskWorkspace('Task', 'PASS')
    await writeFile(
      join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'),
      '- [x] 1.1 Edited away\n',
      'utf8',
    )
    let calls = 0
    const result = await advanceIntake({
      run,
      definition,
      values: { name: 'auth', taskId },
      evidenceContext: { workspace, values: { name: 'auth', taskId } },
      owned: new OwnedCalls(),
      installedLegacy: new Set(['delegation-rules']),
      enabledLegacy: new Set(['delegation-rules/task-review']),
      now: 2_000,
      toolRunner: {
        async call() {
          calls += 1
          return { ok: false, error: 'a superseded run must not dispatch delegate' }
        },
      },
    })
    expect(calls).toBe(0)
    expect(result.completed).toBe(false)
    expect(result.run.status).toBe('cancelled')
    expect(result.run.reason).toContain('superseded')
    expect(result.run.steps.find((step) => step.id === 'start-review')?.state).toBe('cancelled')
  })

  it('supersedes a run already waiting at await-review', async () => {
    const { workspace, definition, taskId, run } = await taskWorkspace('Task', 'PASS')
    const dispatched = settleStep(run, 'start-review', 'done', { at: 1_100 })
    await writeFile(
      join(workspace, 'openspec', 'changes', 'auth', 'tasks.md'),
      '- [x] 1.1 Edited away\n',
      'utf8',
    )
    let calls = 0
    const result = await advanceIntake({
      run: dispatched,
      definition,
      values: { name: 'auth', taskId },
      evidenceContext: { workspace, values: { name: 'auth', taskId } },
      owned: new OwnedCalls(),
      installedLegacy: new Set(['delegation-rules']),
      enabledLegacy: new Set(['delegation-rules/task-review']),
      now: 2_000,
      toolRunner: {
        async call() {
          calls += 1
          return { ok: false, error: 'a superseded run must not dispatch delegate' }
        },
      },
    })
    expect(calls).toBe(0)
    expect(result.run.status).toBe('cancelled')
    expect(result.run.steps.find((step) => step.id === 'await-review')?.state).toBe('cancelled')
    expect(result.run.steps.find((step) => step.id === 'start-review')?.state).toBe('done')
  })

  it('dispatches delegate when no record exists and waits at await-review', async () => {
    const { workspace, definition, taskId, run } = await taskWorkspace('Task')
    const toolCalls: Array<{
      callId: string
      name: string
      arguments: Record<string, unknown>
      ok: boolean
    }> = []
    let calls = 0
    const result = await advanceIntake({
      run,
      definition,
      values: { name: 'auth', taskId },
      evidenceContext: { workspace, values: { name: 'auth', taskId }, toolCalls },
      owned: new OwnedCalls(),
      installedLegacy: new Set(['delegation-rules']),
      enabledLegacy: new Set(['delegation-rules/task-review']),
      now: 2_000,
      toolRunner: {
        async call(request) {
          calls += 1
          toolCalls.push({
            callId: request.callId,
            name: request.name,
            arguments: { ...request.arguments },
            ok: true,
          })
          return { ok: true }
        },
      },
    })
    expect(calls).toBe(1)
    expect(result.waiting?.stepId).toBe('await-review')
    expect(result.run.steps.find((step) => step.id === 'start-review')?.state).toBe('done')
  })

  it('bounds failed dispatches and then makes the run terminal', async () => {
    const { workspace, definition, taskId, run } = await taskWorkspace('Task')
    const advance = (current: WorkflowRun): ReturnType<typeof advanceIntake> =>
      advanceIntake({
        run: current,
        definition,
        values: { name: 'auth', taskId },
        evidenceContext: { workspace, values: { name: 'auth', taskId } },
        owned: new OwnedCalls(),
        installedLegacy: new Set(['delegation-rules']),
        enabledLegacy: new Set(['delegation-rules/task-review']),
        now: 2_000,
        toolRunner: {
          async call() {
            return { ok: false, error: 'tool call aborted' }
          },
        },
      })
    let current = run
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const result = await advance(current)
      current = result.run
      expect(result.completed).toBe(false)
      expect(current.status).toBe(attempt < 3 ? 'blocked' : 'failed')
    }
    const failedStep = current.steps.find((step) => step.id === 'start-review')
    expect(failedStep?.state).toBe('failed')
    expect(failedStep?.attempts).toBe(3)
    expect(current.reason).toContain('resume or cancel')
    // A further advance stays terminal and dispatches nothing.
    const terminal = await advance(current)
    expect(terminal.run.status).toBe('failed')
    expect(terminal.run.steps.find((step) => step.id === 'start-review')?.state).toBe('failed')
  })

  it('settles start-review from a matching ERROR record without dispatching', async () => {
    const { workspace, definition, taskId, run } = await taskWorkspace('Task', 'ERROR', false)
    let calls = 0
    const result = await advanceIntake({
      run,
      definition,
      values: { name: 'auth', taskId },
      evidenceContext: { workspace, values: { name: 'auth', taskId } },
      owned: new OwnedCalls(),
      installedLegacy: new Set(['delegation-rules']),
      enabledLegacy: new Set(['delegation-rules/task-review']),
      now: 2_000,
      toolRunner: {
        async call() {
          calls += 1
          return { ok: false, error: 'an ERROR record must not dispatch delegate' }
        },
      },
    })
    expect(calls).toBe(0)
    expect(result.run.steps.find((step) => step.id === 'start-review')?.state).toBe('done')
    expect(result.run.steps.find((step) => step.id === 'await-review')?.state).toBe('done')
    // An ERROR cannot satisfy the completion coverage.
    expect(result.waiting?.stepId).toBe('complete-review')
  })

  it('dispatches delegate when the matching record is FINDINGS', async () => {
    const { workspace, definition, taskId, run } = await taskWorkspace('Task', 'FINDINGS')
    let calls = 0
    const toolCalls: Array<{
      callId: string
      name: string
      arguments: Record<string, unknown>
      ok: boolean
    }> = []
    const result = await advanceIntake({
      run,
      definition,
      values: { name: 'auth', taskId },
      evidenceContext: { workspace, values: { name: 'auth', taskId }, toolCalls },
      owned: new OwnedCalls(),
      installedLegacy: new Set(['delegation-rules']),
      enabledLegacy: new Set(['delegation-rules/task-review']),
      now: 2_000,
      toolRunner: {
        async call(request) {
          calls += 1
          toolCalls.push({
            callId: request.callId,
            name: request.name,
            arguments: { ...request.arguments },
            ok: true,
          })
          return { ok: true }
        },
      },
    })
    expect(calls).toBe(1)
    expect(result.run.steps.find((step) => step.id === 'start-review')?.state).toBe('done')
    expect(result.waiting?.stepId).toBe('await-review')
  })
})
