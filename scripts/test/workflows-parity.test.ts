import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadShippedDefinitions } from '../../packages/plugin-workflows/src/host/definitions.ts'
import {
  parityLoadIssues,
  retiredGateIssue,
  shippedParityReportPath,
} from '../../packages/plugin-workflows/src/host/parity.ts'
import {
  assertArchiveRecognition,
  PARITY_CASES,
  RETIRED_PARITY_ENTRIES,
  runParityCase,
} from '../../packages/plugin-workflows/test/parity-fixtures.ts'
import {
  buildParityReport,
  checkParityReport,
  parityExitCode,
  writeParityReport,
} from '../../scripts/workflows-parity.ts'

/**
 * The release-bound parity runner: the report matches the shipped templates,
 * a stale or missing report fails, a deliberate mismatch names the case and
 * both reasons, the settings matrix covers the accepted values, and the
 * tracked artifact carries no prompts, credentials, or machine paths.
 */

const cleanups: Array<() => Promise<void>> = []
const BASELINE_FILE = join(
  import.meta.dirname,
  '..',
  '..',
  'packages',
  'plugin-workflows',
  'test',
  'parity-baseline.ts',
)
const BASELINE_ORIGINAL = readFileSync(BASELINE_FILE, 'utf8')

afterEach(async () => {
  // A timed-out case must not leave the tracked baseline mutated for the
  // retry or another worker reading the same checkout.
  writeFileSync(BASELINE_FILE, BASELINE_ORIGINAL, 'utf8')
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function tempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-parity-test-'))
  cleanups.push(async () => rm(directory, { recursive: true, force: true }))
  return directory
}

describe('retirement parity report', { timeout: 180_000 }, () => {
  it('ignores an external report override for the packaged path', () => {
    const previous = process.env.DSH_WORKFLOWS_PARITY_REPORT
    process.env.DSH_WORKFLOWS_PARITY_REPORT = join(tmpdir(), 'external-override.json')
    try {
      const path = shippedParityReportPath()
      expect(path).not.toContain('external-override')
      expect(readFileSync(path, 'utf8')).toContain('retire-legacy-gates')
    } finally {
      if (previous === undefined) delete process.env.DSH_WORKFLOWS_PARITY_REPORT
      else process.env.DSH_WORKFLOWS_PARITY_REPORT = previous
    }
  })

  it('fails --check when a retained baseline is edited, decision or not', async () => {
    const baseline = join(
      import.meta.dirname,
      '..',
      '..',
      'packages',
      'plugin-workflows',
      'test',
      'parity-baseline.ts',
    )
    const original = readFileSync(baseline, 'utf8')
    try {
      writeFileSync(baseline, `${original}\n// probe: no decision changed\n`, 'utf8')
      const stale = await checkParityReport()
      expect(stale.ok).toBe(false)

      const edited = original.replace(
        "'retained-lane-assigned-worker': async () => lane('assigned-worker'),",
        "'retained-lane-assigned-worker': async () => lane('first-implementation-turn'),",
      )
      expect(edited).not.toBe(original)
      writeFileSync(baseline, edited, 'utf8')
      const decisionChanged = await checkParityReport()
      expect(decisionChanged.ok).toBe(false)
      // In-process the edited file is already imported, so the check sees the
      // changed baseline digest; a fresh CLI run also replays the new decision
      // and reports the case id (verified by `node scripts/workflows-parity.ts`).
      expect(decisionChanged.detail).toContain('stale')
    } finally {
      writeFileSync(baseline, original, 'utf8')
    }
  })

  it('passes every replayed gate and records the replay counts', async () => {
    const report = await buildParityReport(new Date('2026-11-08T00:00:00.000Z'))
    expect(report.change).toBe('retire-legacy-gates')
    expect(report.mismatches).toEqual([])
    for (const gate of ['checkpoint', 'task-review', 'verification']) {
      expect(report.gates[gate]?.status).toBe('pass')
      expect(report.gates[gate]?.mismatches).toBe(0)
    }
    expect(Object.keys(report.templates).sort()).toEqual([
      'integration-review',
      'retro',
      'spec-review',
      'task-review',
      'verify',
    ])
    expect(report.settings['verify.maxBlocks']?.cases).toContain(129)
    expect(report.settings['verify.commands']?.cases.length).toBeGreaterThanOrEqual(2)
    for (const group of ['spec-review', 'integration-review', 'task-progress', 'lane-assignment']) {
      expect(report.retained[group]?.status).toBe('replayed')
      expect(report.retained[group]?.replayed).toBe(report.retained[group]?.cases)
    }
    expect(report.differences['integration-review']).toEqual({
      case: 'retained-integration-soft-sequence',
      declared: expect.stringContaining('retired'),
    })
    expect(report.retained['integration-review']).toEqual({
      cases: 1,
      replayed: 1,
      status: 'replayed',
    })
    expect(PARITY_CASES.map((entry) => entry.id)).not.toContain(
      'retained-integration-soft-sequence',
    )
    expect(RETIRED_PARITY_ENTRIES).toContainEqual({
      group: 'integration-review',
      case: 'retained-integration-soft-sequence',
      declared: expect.stringContaining('required review'),
    })
    for (const retained of PARITY_CASES.filter((entry) => entry.gate === 'retained')) {
      expect(retained.legacy.decision).toMatch(/allow|refuse/u)
      expect(retained.retained).toBeDefined()
      expect(retained.legacyCheck !== undefined || retained.sequence?.legacy !== undefined).toBe(
        true,
      )
      expect(retained.workflow !== undefined || retained.sequence?.workflow !== undefined).toBe(
        true,
      )
    }
  })

  it('carries every required case with its decision and side', () => {
    const required = [
      'checkpoint-missing',
      'checkpoint-lead-bottleneck-unexecuted',
      'checkpoint-lead-bottleneck-executed',
      'checkpoint-worker-bottleneck-unexecuted',
      'checkpoint-worker-bottleneck-executed',
      'checkpoint-aged-bottleneck',
      'task-review-missing',
      'task-review-pass',
      'task-review-error-intermediate',
      'task-review-findings',
      'completion-unapproved-foreign',
      'completion-error-foreign',
      'completion-pass-coverage',
      'archive-missing-approval',
      'archive-pass-approval',
      'archive-form-openspec',
      'archive-form-mv',
      'archive-form-move-item',
      'archive-form-git-mv',
      'verify-code-write-missing-check',
      'verify-code-write-success',
      'verify-code-write-failed-check',
      'verify-non-code-turn',
      'verify-inert-no-commands',
      'verify-background-check',
      'verify-settings-profile-a',
      'verify-settings-profile-b',
      'verify-cap-129-refuses-below',
      'verify-cap-129-allows-at-cap',
      'retained-spec-review-missing',
      'retained-spec-review-stale',
      'retained-spec-review-current',
      'retained-integration-archive',
      'retained-progress-current-note',
      'retained-progress-stale-note',
      'retained-progress-unchecked-missing-note',
      'retained-progress-reviewed-tick',
      'retained-lane-first-implementation-turn',
      'retained-lane-single-remaining',
      'retained-lane-below-threshold',
      'retained-lane-assigned-worker',
    ]
    expect(PARITY_CASES.map((entry) => entry.id)).toEqual(expect.arrayContaining(required))
    for (const entry of PARITY_CASES) {
      if (entry.gate === 'retained') {
        expect(entry.retained).toBeDefined()
        expect(
          entry.workflow !== undefined || entry.sequence?.workflow !== undefined,
          entry.id,
        ).toBe(true)
      } else {
        expect(entry.workflow).toBeDefined()
        expect(entry.legacy.decision).toMatch(/allow|refuse/u)
      }
    }
  })

  it('fails the report and the exit code on a deliberate mismatch', async () => {
    const mismatch = {
      id: 'deliberate-mismatch',
      gate: 'checkpoint' as const,
      legacy: { decision: 'allow' as const, reason: 'legacy allows' },
      workflow: async () => ({ decision: 'refuse' as const, reason: 'workflow refuses' }),
    }
    const report = await buildParityReport(new Date(), [...PARITY_CASES, mismatch])
    const text = report.mismatches.join('\n')
    expect(text).toContain('deliberate-mismatch')
    expect(text).toContain('legacy allows')
    expect(text).toContain('workflow refuses')
    expect(report.gates.checkpoint?.status).toBe('fail')
    expect(parityExitCode(report)).toBe(1)
    expect(parityExitCode({ mismatches: [] })).toBe(0)
  })

  it('fails the report on a retained decision-sequence mismatch', async () => {
    const allow = { decision: 'allow' as const, reason: 'the close is allowed' }
    const refuse = { decision: 'refuse' as const, reason: 'the close is refused' }
    const mismatch = {
      id: 'retained-sequence-mismatch',
      gate: 'retained' as const,
      retained: { group: 'integration-review' as const },
      legacy: refuse,
      sequence: {
        legacy: async () => [refuse, allow],
        workflow: async () => [allow, allow],
      },
    }
    const report = await buildParityReport(new Date(), [...PARITY_CASES, mismatch])
    const text = report.mismatches.join('\n')
    expect(text).toContain('retained-sequence-mismatch')
    expect(text).toContain('legacy sequence [refuse, allow]')
    expect(text).toContain('workflow sequence [allow, allow]')
    expect(report.retained['integration-review']?.status).toBe('failed')
    expect(parityExitCode(report)).toBe(1)
  })

  it('fails the report when a retained evaluator is missing', async () => {
    const allow = { decision: 'allow' as const, reason: 'the workflow allows' }
    const missingWorkflow = {
      id: 'retained-missing-workflow',
      gate: 'retained' as const,
      retained: { group: 'lane' as const },
      legacy: { decision: 'refuse' as const, reason: 'the legacy gate refuses' },
    }
    const missingLegacy = {
      id: 'retained-missing-legacy',
      gate: 'retained' as const,
      retained: { group: 'spec-review' as const },
      legacy: allow,
      workflow: async () => allow,
    }
    const report = await buildParityReport(new Date(), [
      ...PARITY_CASES,
      missingWorkflow,
      missingLegacy,
    ])
    const text = report.mismatches.join('\n')
    expect(text).toContain('retained-missing-workflow: the workflow evaluator is missing')
    expect(text).toContain('retained-missing-legacy: the legacy evaluator is missing')
    expect(parityExitCode(report)).toBe(1)
  })

  it('fails --check and the matching ownership gate on a mismatch or an absent evaluator', async () => {
    const allow = { decision: 'allow' as const, reason: 'the close is allowed' }
    const refuse = { decision: 'refuse' as const, reason: 'the close is refused' }
    const mismatch = {
      id: 'retained-integration-mismatch',
      gate: 'retained' as const,
      retained: { group: 'integration-review' as const },
      legacy: refuse,
      sequence: {
        legacy: async () => [refuse, allow],
        workflow: async () => [allow, allow],
      },
    }
    const missingEvaluator = {
      id: 'retained-progress-missing-evaluator',
      gate: 'retained' as const,
      retained: { group: 'task-progress' as const },
      legacy: allow,
      // No workflow evaluator: the retained case cannot replay.
    }
    const casesByDetail = [
      [[...PARITY_CASES, mismatch], 'retained-integration-mismatch'] as const,
      [[...PARITY_CASES, missingEvaluator], 'retained-progress-missing-evaluator'] as const,
    ]
    for (const [cases, detail] of casesByDetail) {
      const report = await buildParityReport(new Date('2026-11-08T00:00:00.000Z'), cases)
      expect(report.mismatches.join('\n'), detail).toContain(detail)
      // `node scripts/workflows-parity.ts --check` calls this same check.
      const check = await checkParityReport(shippedParityReportPath(), cases)
      expect(check.ok, detail).toBe(false)
      expect(check.detail, detail).toContain(detail)
    }
    const mismatchReport = await buildParityReport(new Date(), [...PARITY_CASES, mismatch])
    const refused = parityLoadIssues(
      loadShippedDefinitions(),
      mismatchReport,
      shippedParityReportPath(),
      undefined,
    )
    expect([...refused.refused]).toContain('integration-review')
    const missingReport = await buildParityReport(new Date(), [...PARITY_CASES, missingEvaluator])
    const gateIssue = retiredGateIssue(
      missingReport,
      undefined,
      shippedParityReportPath(),
      'task-progress',
    )
    expect(gateIssue).toContain('task-progress')
    expect(gateIssue).toContain('fix the parity report')
  })

  it('fails when an exhausted soft run still blocks an authorized archive', async () => {
    const { evaluateArchiveGate, evaluateTurnClose } = await import(
      '../../packages/plugin-workflows/lib/gates.js'
    )
    const { loadShippedDefinitions } = await import(
      '../../packages/plugin-workflows/lib/definitions.js'
    )
    const { createRun } = await import('../../packages/plugin-workflows/lib/runs.js')
    const definition = loadShippedDefinitions().find((entry) => entry.id === 'integration-review')
    if (definition === undefined) throw new Error('the integration-review definition is missing')
    const receipt = {
      v: 1 as const,
      kind: 'intake' as const,
      change: 'change-a',
      digest: 'a'.repeat(64),
      issuedAt: 1,
      workspaceKey: '/workspace',
      signature: 'test',
    }
    const blockingCase = {
      id: 'retained-integration-archive-blocked',
      gate: 'retained' as const,
      retained: { group: 'integration-review' as const },
      legacy: { decision: 'allow' as const, reason: 'the legacy archive guard allows' },
      legacyCheck: async () => ({ decision: 'allow' as const, reason: 'legacy archive allows' }),
      workflow: async () => {
        // One refusal leaves the run running with its review step open. If the
        // exhausted budget did not settle it soft, the archive gate blocks it.
        const run = createRun({
          definition: 'integration-review',
          trigger: 'turn.stopping',
          session: 'session-1',
          workspace: '/workspace',
          context: { name: 'change-a' },
          steps: ['review'],
          now: 1_000,
        })
        const refused = evaluateTurnClose({
          run,
          definition,
          agent: { steer: () => undefined },
          evidenceContext: { workspace: '/workspace', values: { name: 'change-a' } },
          turn: 1,
          maxBlocks: definition.settings.maxBlocks,
          installedLegacy: new Set(),
          enabledLegacy: new Set(),
        })
        const decision = evaluateArchiveGate({
          change: 'change-a',
          runs: [refused.run],
          receipts: [receipt],
          specRecord: {
            ok: true,
            evidence: { kind: 'record', path: 'spec.json', digest: 'a'.repeat(64) },
          },
          taskReview: { ok: true },
        })
        return decision.kind === 'allow'
          ? { decision: 'allow' as const, reason: 'the archive is allowed' }
          : { decision: 'refuse' as const, reason: decision.reason }
      },
    }
    const report = await buildParityReport(new Date(), [...PARITY_CASES, blockingCase])
    const text = report.mismatches.join('\n')
    expect(text).toContain('retained-integration-archive-blocked')
    expect(text).toContain('workflow refuse')
    expect(text).toContain('run')
    expect(parityExitCode(report)).toBe(1)
  })

  it('fails when a required archive form loses recognition', async () => {
    const directory = await tempDirectory()
    expect(() => assertArchiveRecognition('mv docs/a.md docs/b.md', directory)).toThrow(
      /not recognized/u,
    )
  })

  it('fails when a shipped step stops enforcing or its evidence changes', async () => {
    const { loadShippedDefinitions } = await import(
      '../../packages/plugin-workflows/lib/definitions.js'
    )
    const { evaluateTurnClose } = await import('../../packages/plugin-workflows/lib/gates.js')
    const { verifyEvidence } = await import('../../packages/plugin-workflows/lib/evidence.js')
    const { createRun, settleStep } = await import('../../packages/plugin-workflows/lib/runs.js')
    const shipped = loadShippedDefinitions()
    const taskReview = shipped.find((entry) => entry.id === 'task-review')
    const verify = shipped.find((entry) => entry.id === 'verify')
    if (taskReview === undefined || verify === undefined) throw new Error('definitions missing')

    const unblocked = {
      ...taskReview,
      steps: taskReview.steps.map((step) => ({ ...step, blockTurnClose: false })),
    }
    const reviewCase = {
      id: 'task-review-without-blocking-close',
      gate: 'task-review' as const,
      legacy: { decision: 'refuse' as const, reason: 'legacy refuses the missing review' },
      workflow: (): Promise<{ decision: 'allow' | 'refuse'; reason: string }> => {
        let run = createRun({
          definition: 'task-review',
          trigger: 'fs.change',
          session: 'session-1',
          workspace: '/workspace',
          context: { name: 'change-a', taskId: '0123456789abcdef' },
          steps: ['review', 'complete-review'],
          now: 1_000,
        })
        run = settleStep(run, 'review', 'done', { at: 1_001 })
        const outcome = evaluateTurnClose({
          run,
          definition: unblocked,
          agent: { steer: () => undefined },
          evidenceContext: { workspace: '/workspace', values: {} },
          turn: 1,
          maxBlocks: 3,
          installedLegacy: new Set(),
          enabledLegacy: new Set(),
        })
        return Promise.resolve(
          outcome.kind === 'allow'
            ? { decision: 'allow', reason: 'the unblocked await step closed' }
            : { decision: 'refuse', reason: 'the await step blocked' },
        )
      },
    }

    const rewordedEvidence = {
      ...verify,
      steps: verify.steps.map((step) =>
        step.id === 'check'
          ? {
              ...step,
              evidence: { kind: 'check' as const, source: 'task-review-coverage' as const },
            }
          : step,
      ),
    }
    const evidenceCase = {
      id: 'verify-with-incompatible-evidence',
      gate: 'verification' as const,
      legacy: { decision: 'allow' as const, reason: 'legacy allows the successful check' },
      workflow: async (): Promise<{ decision: 'allow' | 'refuse'; reason: string }> => {
        const step = rewordedEvidence.steps.find((entry) => entry.id === 'check')
        if (step?.evidence === undefined) throw new Error('check evidence missing')
        const check = await verifyEvidence(step.evidence, {
          workspace: '/workspace',
          values: {},
          checkCommands: ['pnpm check'],
          lastWriteAt: 100,
          shellResults: [
            { callId: 'c1', command: 'pnpm check', at: 120, exitCode: 0, foreground: true },
          ],
        })
        return check.ok
          ? { decision: 'allow', reason: 'the swapped evidence passed' }
          : { decision: 'refuse', reason: 'the swapped evidence failed' }
      },
    }

    const report = await buildParityReport(new Date(), [...PARITY_CASES, reviewCase, evidenceCase])
    const text = report.mismatches.join('\n')
    expect(text).toContain('task-review-without-blocking-close')
    expect(text).toContain('verify-with-incompatible-evidence')
    expect(parityExitCode(report)).toBe(1)
  })

  it('fails when the verify definition stops blocking the close', async () => {
    const { loadShippedDefinitions } = await import(
      '../../packages/plugin-workflows/lib/definitions.js'
    )
    const { evaluateTurnClose } = await import('../../packages/plugin-workflows/lib/gates.js')
    const { createRun } = await import('../../packages/plugin-workflows/lib/runs.js')
    const verify = loadShippedDefinitions().find((entry) => entry.id === 'verify')
    if (verify === undefined) throw new Error('the verify definition is missing')
    const unblocked = {
      ...verify,
      steps: verify.steps.map((step) => ({ ...step, blockTurnClose: false })),
    }
    const crafted = {
      id: 'verify-without-blocking-close',
      gate: 'verification' as const,
      legacy: { decision: 'refuse' as const, reason: 'legacy refuses the unverified close' },
      workflow: (): Promise<{ decision: 'allow' | 'refuse'; reason: string }> => {
        const outcome = evaluateTurnClose({
          run: createRun({
            definition: 'verify',
            trigger: 'turn.stopping',
            session: 'session-1',
            workspace: '/workspace',
            context: {},
            steps: ['check'],
            now: 1_000,
          }),
          definition: unblocked,
          agent: { steer: () => undefined },
          evidenceContext: { workspace: '/workspace', values: {} },
          turn: 1,
          maxBlocks: 8,
          installedLegacy: new Set(),
          enabledLegacy: new Set(),
        })
        return Promise.resolve(
          outcome.kind === 'allow'
            ? { decision: 'allow', reason: 'the unblocked step closed' }
            : { decision: 'refuse', reason: 'the step blocked' },
        )
      },
    }
    const report = await buildParityReport(new Date(), [...PARITY_CASES, crafted])
    expect(report.mismatches.join('\n')).toContain('verify-without-blocking-close')
    expect(parityExitCode(report)).toBe(1)
  })

  it('compares allow/refuse decisions and names a deliberate mismatch', async () => {
    const mismatch = {
      id: 'deliberate-mismatch',
      gate: 'verification' as const,
      legacy: { decision: 'allow' as const, reason: 'legacy allows' },
      workflow: async () => ({ decision: 'refuse' as const, reason: 'workflow refuses' }),
    }
    const result = await runParityCase(mismatch)
    expect(result.ok).toBe(false)
    expect(result.workflow?.decision).toBe('refuse')
  })

  it('fails --check when the report is missing, stale, or template-mismatched', {
    timeout: 120_000,
  }, async () => {
    const directory = await tempDirectory()
    const file = join(directory, 'retire-legacy-gates.json')
    const written = await writeParityReport(file)
    expect(written.mismatches).toEqual([])
    expect((await checkParityReport(file)).ok).toBe(true)

    const clean = await readFile(file, 'utf8')
    for (const template of [
      'retro',
      'spec-review',
      'task-review',
      'integration-review',
      'verify',
    ]) {
      const parsed = JSON.parse(clean) as {
        templates: Record<string, string>
        gates: Record<string, { status: string }>
      }
      parsed.templates[template] = `sha256-${'a'.repeat(64)}`
      await writeFile(file, JSON.stringify(parsed), 'utf8')
      const stale = await checkParityReport(file)
      expect(stale.ok, template).toBe(false)
      expect(stale.detail, template).toContain(template)
      expect(stale.detail, template).toContain('stale')
    }
    await writeFile(file, clean, 'utf8')

    await rm(file)
    await rm(join(directory, 'empty'), { recursive: true, force: true })
    const missing = await checkParityReport(file)
    expect(missing.ok).toBe(false)
    expect(missing.detail).toContain('missing')

    const passing = await writeParityReport(join(directory, 'gates.json'))
    const gatesFile = join(directory, 'gates.json')
    const gateValue = JSON.parse(await readFile(gatesFile, 'utf8')) as {
      gates: Record<string, { status: string }>
    }
    gateValue.gates.verification = { status: 'fail' }
    await writeFile(gatesFile, JSON.stringify(gateValue), 'utf8')
    const failedGate = await checkParityReport(gatesFile)
    expect(failedGate.ok).toBe(false)
    expect(passing.gates.verification?.status).toBe('pass')
  })

  it('writes a bounded artifact without prompts, credentials, or machine paths', async () => {
    const directory = await tempDirectory()
    const file = join(directory, 'retire-legacy-gates.json')
    await writeParityReport(file)
    const text = await readFile(file, 'utf8')
    expect(text).not.toMatch(/[A-Za-z]:[\\/]/u)
    expect(text).not.toMatch(/\/home\/|\/Users\//u)
    expect(text).not.toMatch(/token=|password|secret|authorization/iu)
    expect(text).not.toContain('Read-only')
    expect(text.length).toBeLessThan(20_000)
  })
})
