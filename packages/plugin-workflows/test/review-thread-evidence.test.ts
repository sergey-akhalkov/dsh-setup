import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Definition, validateDefinition } from '../src/host/definitions.ts'
import { currentSpecDigest } from '../src/host/evidence.ts'
import type { SubagentRunner } from '../src/host/executors.ts'
import { localRecordError } from '../src/host/projection.ts'
import * as review from '../src/host/review.ts'
import {
  ProviderStartError,
  portableApprovalOf,
  preparedReviewDigest,
  type ReviewRecord,
  type ReviewRunInput,
  recordReviewFailure,
  resolveReviewers,
} from '../src/host/review.ts'
import { ReviewScheduler } from '../src/host/review-scheduler.ts'
import * as reviewSnapshot from '../src/host/review-snapshot.ts'
import { mergeReviewThread, readReviewThreadSequence } from '../src/host/review-snapshot.ts'
import { createRun, type WorkflowRun } from '../src/host/runs.ts'

/**
 * Thread evidence at settlement: a confirmed provider value reaches the local
 * record and the portable approval stays byte-identical; the unit's thread is
 * merged before its checkout is discarded; a missing or corrupt map never
 * becomes a claimed reuse and never fails the review.
 */

const roots: string[] = []

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'workflows-thread-evidence-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

function definition(): Definition {
  return validateDefinition({
    v: 1,
    id: 'spec-review',
    name: 'Spec review',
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
        title: 'Review the whole spec',
        executor: 'review',
        review: { target: 'codex', instruction: 'review-spec', scope: 'whole', phase: 'spec' },
        evidence: {
          kind: 'record',
          rule: 'spec-review',
          change: '{name}',
          scope: 'whole',
          phase: 'spec',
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

function reviewers() {
  const map = resolveReviewers({ codex: { provider: 'codex-subagent' } })
  const found = map.codex
  if (found === undefined) throw new Error('test reviewer missing')
  return { id: 'codex', ...found }
}

function fencedPASS(digest: string): string {
  return `Review.\n\n\`\`\`json\n${JSON.stringify({ digest, verdict: 'PASS', findings: [] })}\n\`\`\``
}

async function reviewWorkspace(): Promise<{ root: string; digest: string }> {
  const root = await workspace()
  const changeDir = join(root, 'openspec', 'changes', 'auth')
  await mkdir(changeDir, { recursive: true })
  await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
  const digest = await currentSpecDigest(root, 'auth')
  if (digest === undefined) throw new Error('test change digest missing')
  return { root, digest }
}

function runFor(def: Definition): WorkflowRun {
  return createRun({
    definition: def.id,
    trigger: 'turn.stopping',
    session: 'session-1',
    workspace: '/workspace',
    context: { name: 'auth' },
    steps: ['review'],
    now: 1_000,
  })
}

function requestFor(
  def: Definition,
  run: WorkflowRun,
  root: string,
  digest: string,
  runner: SubagentRunner,
): ReviewRunInput {
  return {
    run,
    definition: def,
    step: def.steps[0] as Definition['steps'][number],
    reviewer: reviewers(),
    runner,
    context: { workspace: root, values: { name: 'auth' } },
    change: 'auth',
    prepared: { specDigest: digest, threadSequence: 0 },
    timeoutMs: 5_000,
    session: 'session-1',
  }
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('condition did not settle in time')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const BASE_RECORD: ReviewRecord = {
  definition: 'spec-review',
  rule: 'spec-review',
  change: 'auth',
  phase: 'spec',
  scope: 'whole',
  digest: 'a'.repeat(64),
  verdict: 'PASS',
  findings: [],
  previous: undefined,
  target: { provider: 'codex-subagent' },
  reviewer: 'codex',
  time: '2026-11-28T00:00:00.000Z',
} as ReviewRecord

describe('thread record evidence', () => {
  it('validates the optional thread fields and keeps older records valid', () => {
    expect(localRecordError({ ...BASE_RECORD })).toBeUndefined()
    expect(
      localRecordError({ ...BASE_RECORD, threadId: 'thread-1', threadReuse: 'resumed' }),
    ).toBeUndefined()
    expect(localRecordError({ ...BASE_RECORD, threadId: '', threadReuse: 'inferred' })).toContain(
      'threadId',
    )
    expect(localRecordError({ ...BASE_RECORD, threadReuse: 'reused' })).toContain('threadReuse')
    expect(localRecordError({ ...BASE_RECORD, threadId: 7 })).toContain('threadId')
  })

  it('keeps the portable approval byte-identical with thread evidence present', () => {
    const plain = JSON.stringify(portableApprovalOf(BASE_RECORD))
    const threaded = JSON.stringify(
      portableApprovalOf({ ...BASE_RECORD, threadId: 'thread-1', threadReuse: 'created' }),
    )
    expect(threaded).toBe(plain)
    expect(threaded).not.toContain('thread')
  })

  it('merges the confirmed thread before the snapshot is discarded', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const events: string[] = []
    const scheduler = new ReviewScheduler(
      {
        enabled: true,
        maxAttempts: 1,
        baseDelayMs: 0,
        maxDelayMs: 0,
      },
      {
        persistRun: async (_workspace, run) => run,
        discardSnapshot: async () => {
          events.push('discard')
        },
        preserveThreads: async () => {
          events.push('preserve')
        },
      },
    )
    const run = runFor(def)
    const runner: SubagentRunner = {
      run: async () => ({
        childId: 'child-1',
        completed: true,
        text: fencedPASS(digest),
        threadId: 'thread-created',
        threadReuse: 'created',
      }),
    }
    const request = requestFor(def, run, root, digest, runner)
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    await waitFor(() => events.includes('discard'))
    expect(events.indexOf('preserve')).toBeGreaterThanOrEqual(0)
    expect(events.indexOf('preserve')).toBeLessThan(events.indexOf('discard'))
    const record = JSON.parse(
      await readFile(join(root, '.dsh/workflows/records/spec-review/auth/spec.json'), 'utf8'),
    ) as ReviewRecord
    expect(record).toMatchObject({
      verdict: 'PASS',
      threadId: 'thread-created',
      threadReuse: 'created',
    })
    scheduler.dispose()
  })

  it('publishes with no claimed reuse when the map is missing or corrupt and preserve fails', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const scheduler = new ReviewScheduler(
      { enabled: true, maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 },
      {
        persistRun: async (_workspace, run) => run,
        discardSnapshot: async () => undefined,
        preserveThreads: () => {
          throw new Error('the map write failed')
        },
      },
    )
    await mkdir(join(root, '.dsh', 'workflows'), { recursive: true })
    await writeFile(join(root, '.dsh', 'workflows', 'review-threads.json'), '{corrupt', 'utf8')
    const run = runFor(def)
    const runner: SubagentRunner = {
      run: async () => ({ childId: 'child-1', completed: true, text: fencedPASS(digest) }),
    }
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request: requestFor(def, run, root, digest, runner),
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    const recordPath = join(root, '.dsh/workflows/records/spec-review/auth/spec.json')
    await waitFor(async () => {
      const text = await readFile(recordPath, 'utf8').catch(() => undefined)
      return text !== undefined
    })
    const record = JSON.parse(await readFile(recordPath, 'utf8')) as ReviewRecord
    expect(record.verdict).toBe('PASS')
    expect(record.threadId).toBeUndefined()
    expect(record.threadReuse).toBeUndefined()
    scheduler.dispose()
  })

  it('uses the live session cwd for a fallback attempt and its thread merge', async () => {
    const { root, digest } = await reviewWorkspace()
    const nested = join(root, 'nested')
    await mkdir(nested, { recursive: true })
    const def = definition()
    const unitKey = 'run-live-cwd'
    await mkdir(join(root, '.dsh', 'workflows'), { recursive: true })
    await writeFile(
      join(root, '.dsh', 'workflows', 'review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key: unitKey, threadId: 'thread-leftover', sequence: 1 }],
      }),
      'utf8',
    )
    const scheduler = new ReviewScheduler(
      { enabled: true, maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 },
      {
        persistRun: async (_workspace, run) => run,
        discardSnapshot: async () => undefined,
        preserveThreads: (workspace, key, reviewCwd, sequence) =>
          mergeReviewThread(workspace, key, reviewCwd, sequence),
      },
    )
    const run = runFor(def)
    const runner: SubagentRunner = {
      run: async (request) => {
        if (request.cwd !== nested) {
          throw new Error(`expected the live session cwd, got ${String(request.cwd)}`)
        }
        await mkdir(join(nested, '.dsh', 'delegation'), { recursive: true })
        await writeFile(
          join(nested, '.dsh', 'delegation', 'codex-review-threads.json'),
          JSON.stringify({
            version: 1,
            threads: [{ key: unitKey, threadId: 'thread-live', cwd: nested, sandbox: 'read-only' }],
          }),
          'utf8',
        )
        return { childId: 'child-1', completed: true, text: fencedPASS(digest) }
      },
    }
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request: {
        ...requestFor(def, run, root, digest, runner),
        prepared: { specDigest: digest, liveCwd: nested, threadSequence: 1 },
      },
      rule: 'spec-review',
      change: 'auth',
      digest,
      snapshotKey: unitKey,
    })
    expect(admission.kind).toBe('accepted')
    const recordPath = join(root, '.dsh/workflows/records/spec-review/auth/spec.json')
    await waitFor(async () => {
      const text = await readFile(recordPath, 'utf8').catch(() => undefined)
      return text !== undefined
    })
    const record = JSON.parse(await readFile(recordPath, 'utf8')) as ReviewRecord
    expect(record).toMatchObject({
      verdict: 'PASS',
      threadId: 'thread-live',
      threadReuse: 'inferred',
    })
    const durable = JSON.parse(
      await readFile(join(root, '.dsh', 'workflows', 'review-threads.json'), 'utf8'),
    ) as { threads: Array<{ key: string; threadId: string }> }
    expect(durable.threads.find((entry) => entry.key === unitKey)?.threadId).toBe('thread-live')
    scheduler.dispose()
  })

  it('publishes a valid verdict when the provider writes a whitespace-only id during the attempt', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const run = runFor(def)
    const scheduler = new ReviewScheduler(
      { enabled: true, maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 },
      {
        persistRun: async (_workspace, entry) => entry,
        discardSnapshot: async () => undefined,
        preserveThreads: (workspace, key, reviewCwd, sequence) =>
          mergeReviewThread(workspace, key, reviewCwd, sequence),
      },
    )
    // The map is absent before the attempt; the provider writes a blank handle
    // while it runs, so the before/after comparison cannot simply match.
    const runner: SubagentRunner = {
      run: async () => {
        await mkdir(join(root, '.dsh', 'delegation'), { recursive: true })
        await writeFile(
          join(root, '.dsh', 'delegation', 'codex-review-threads.json'),
          JSON.stringify({
            version: 1,
            threads: [{ key: run.id, threadId: '   ', cwd: root, sandbox: 'read-only' }],
          }),
          'utf8',
        )
        return { childId: 'child-1', completed: true, text: fencedPASS(digest) }
      },
    }
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request: requestFor(def, run, root, digest, runner),
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    const recordPath = join(root, '.dsh/workflows/records/spec-review/auth/spec.json')
    await waitFor(async () => {
      const text = await readFile(recordPath, 'utf8').catch(() => undefined)
      return text !== undefined
    })
    const record = JSON.parse(await readFile(recordPath, 'utf8')) as ReviewRecord
    expect(record.verdict).toBe('PASS')
    expect(record.threadId).toBeUndefined()
    expect(record.threadReuse).toBeUndefined()
    expect(localRecordError({ ...record })).toBeUndefined()
    scheduler.dispose()
  })

  it('advances the retry sequence after a transient attempt and keeps the live retry thread', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const run = runFor(def)
    const unitKey = run.id
    const durablePath = join(root, '.dsh', 'workflows', 'review-threads.json')
    const providerMap = join(root, '.dsh', 'delegation', 'codex-review-threads.json')
    const writeThread = async (threadId: string): Promise<void> => {
      await mkdir(join(root, '.dsh', 'delegation'), { recursive: true })
      await writeFile(
        providerMap,
        JSON.stringify({
          version: 1,
          threads: [{ key: unitKey, threadId, cwd: root, sandbox: 'read-only' }],
        }),
        'utf8',
      )
    }
    const durable = async (): Promise<{ threadId: string; sequence?: number } | undefined> => {
      const text = await readFile(durablePath, 'utf8').catch(() => undefined)
      if (text === undefined) return undefined
      const map = JSON.parse(text) as {
        threads: Array<{ key: string; threadId: string; sequence?: number }>
      }
      return map.threads.find((entry) => entry.key === unitKey)
    }
    let resolveDiscard: ((entry: { threadId: string; sequence?: number }) => void) | undefined
    const discarded = new Promise<{ threadId: string; sequence?: number }>((resolve) => {
      resolveDiscard = resolve
    })
    const tokens: string[] = []
    let calls = 0
    // The old post-commit re-read fails here; the serialized merge's return is
    // the only source of the committed sequence a retry may use.
    const readSpy = vi
      .spyOn(reviewSnapshot, 'readReviewThreadSequence')
      .mockRejectedValue(new Error('EBUSY'))
    const scheduler = new ReviewScheduler(
      { enabled: true, maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 10 },
      {
        persistRun: async (_workspace, entry) => entry,
        discardSnapshot: async () => {
          const entry = await durable()
          if (entry !== undefined) resolveDiscard?.(entry)
        },
        preserveThreads: async (workspace, key, reviewCwd, sequence, settlement) => {
          if (settlement !== undefined) tokens.push(settlement)
          return mergeReviewThread(workspace, key, reviewCwd, sequence, settlement)
        },
      },
    )
    const runner: SubagentRunner = {
      run: async () => {
        calls += 1
        await writeThread(calls === 1 ? 'thread-X' : 'thread-Y')
        if (calls === 1) {
          // A thrown provider start error is the classified transient failure
          // the retry path handles.
          throw new ProviderStartError('the provider did not start')
        }
        return { childId: 'child-2', completed: true, text: fencedPASS(digest) }
      },
    }
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request: requestFor(def, run, root, digest, runner),
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    const recordPath = join(root, '.dsh/workflows/records/spec-review/auth/spec.json')
    await waitFor(async () => {
      const text = await readFile(recordPath, 'utf8').catch(() => undefined)
      if (text === undefined) return false
      return (JSON.parse(text) as { verdict?: string }).verdict === 'PASS'
    })
    expect(calls).toBe(2)
    // The retry prepared from the sequence the first settlement committed.
    expect(await discarded).toMatchObject({ threadId: 'thread-Y', sequence: 2 })
    expect(tokens).toHaveLength(2)
    await mergeReviewThread(root, unitKey, root, 0, tokens[0])
    expect(await durable()).toMatchObject({ threadId: 'thread-Y', sequence: 2 })
    readSpy.mockRestore()
    scheduler.dispose()
  })

  it('refreshes the durable sequence when a failed attempt preserved no provider entry', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const run = runFor(def)
    const unitKey = run.id
    const durablePath = join(root, '.dsh', 'workflows', 'review-threads.json')
    const providerMap = join(root, '.dsh', 'delegation', 'codex-review-threads.json')
    const durable = async (): Promise<{ threadId: string; sequence?: number } | undefined> => {
      const text = await readFile(durablePath, 'utf8').catch(() => undefined)
      if (text === undefined) return undefined
      const map = JSON.parse(text) as {
        threads: Array<{ key: string; threadId: string; sequence?: number }>
      }
      return map.threads.find((entry) => entry.key === unitKey)
    }
    // Durable X at sequence 1, as a prior settlement left it.
    const live = join(root, 'seeded-live')
    await mkdir(join(live, '.dsh', 'delegation'), { recursive: true })
    await writeFile(
      join(live, '.dsh', 'delegation', 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key: unitKey, threadId: 'thread-X', cwd: live, sandbox: 'read-only' }],
      }),
    )
    await mergeReviewThread(root, unitKey, live, 0, 'seed-X')
    let calls = 0
    const scheduler = new ReviewScheduler(
      { enabled: true, maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 10 },
      {
        persistRun: async (_workspace, entry) => entry,
        discardSnapshot: async () => undefined,
        preserveThreads: (workspace, key, reviewCwd, sequence, settlement) =>
          mergeReviewThread(workspace, key, reviewCwd, sequence, settlement),
      },
    )
    const runner: SubagentRunner = {
      run: async () => {
        calls += 1
        if (calls === 1) {
          // No provider entry: preservation returns no sequence.
          throw new ProviderStartError('the provider did not start')
        }
        await mkdir(join(root, '.dsh', 'delegation'), { recursive: true })
        await writeFile(
          providerMap,
          JSON.stringify({
            version: 1,
            threads: [{ key: unitKey, threadId: 'thread-Y', cwd: root, sandbox: 'read-only' }],
          }),
        )
        return { childId: 'child-2', completed: true, text: fencedPASS(digest) }
      },
    }
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request: {
        ...requestFor(def, run, root, digest, runner),
        // The failed preparation read supplied zero.
        prepared: { specDigest: digest, threadSequence: 0 },
      },
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    await waitFor(async () => {
      const text = await readFile(
        join(root, '.dsh/workflows/records/spec-review/auth/spec.json'),
        'utf8',
      ).catch(() => undefined)
      if (text === undefined) return false
      return (JSON.parse(text) as { verdict?: string }).verdict === 'PASS'
    })
    expect(calls).toBe(2)
    expect(await durable()).toMatchObject({ threadId: 'thread-Y', sequence: 2 })
    scheduler.dispose()
  })

  it('does not retry a queued attempt whose unit settled at the same digest', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const run = runFor(def)
    const step = def.steps[0]
    if (step === undefined) throw new Error('test step missing')
    const preparedDigest = preparedReviewDigest({ specDigest: digest }, step)
    const recordPath = join(root, '.dsh/workflows/records/spec-review/auth/spec.json')
    let calls = 0
    const runner: SubagentRunner = {
      run: async () => {
        calls += 1
        // A competing round publishes a verdict at this attempt's digest while
        // this activation fails before starting.
        await mkdir(join(root, '.dsh', 'workflows', 'records', 'spec-review', 'auth'), {
          recursive: true,
        })
        await writeFile(
          recordPath,
          `${JSON.stringify({
            definition: 'spec-review',
            rule: 'spec-review',
            change: 'auth',
            phase: 'spec',
            scope: 'whole',
            digest: preparedDigest,
            verdict: 'FINDINGS',
            findings: [
              {
                severity: 'P1',
                class: 'missing-test',
                title: 'a finding',
                evidence: 'the finding stands',
                fix: 'repair it',
              },
            ],
            target: { provider: 'codex-subagent' },
            reviewer: 'codex',
            time: '2026-11-29T00:00:00.000Z',
          })}\n`,
          'utf8',
        )
        throw new ProviderStartError('the provider did not start')
      },
    }
    const persisted: WorkflowRun[] = []
    const scheduler = new ReviewScheduler(
      { enabled: true, maxAttempts: 2, baseDelayMs: 20, maxDelayMs: 20 },
      {
        persistRun: async (_workspace, entry) => {
          persisted.push(entry)
          return entry
        },
        discardSnapshot: async () => undefined,
        preserveThreads: async () => undefined,
      },
    )
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request: requestFor(def, run, root, digest, runner),
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    await waitFor(() => calls >= 1)
    // Let the retry backoff fire: the guard must find the record instead of
    // starting a second reviewer.
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(calls).toBe(1)
    const blocked = persisted.find(
      (entry) => entry.steps.find((candidate) => candidate.id === 'review')?.state === 'blocked',
    )
    expect(blocked).toBeDefined()
    scheduler.dispose()
  })

  it('does not advance a stale retry onto another attempt sequence', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const run = runFor(def)
    const unitKey = run.id
    const durablePath = join(root, '.dsh', 'workflows', 'review-threads.json')
    const providerMap = join(root, '.dsh', 'delegation', 'codex-review-threads.json')
    const writeThread = async (threadId: string): Promise<void> => {
      await mkdir(join(root, '.dsh', 'delegation'), { recursive: true })
      await writeFile(
        providerMap,
        JSON.stringify({
          version: 1,
          threads: [{ key: unitKey, threadId, cwd: root, sandbox: 'read-only' }],
        }),
        'utf8',
      )
    }
    const durable = async (): Promise<{ threadId: string; sequence?: number } | undefined> => {
      const text = await readFile(durablePath, 'utf8').catch(() => undefined)
      if (text === undefined) return undefined
      const map = JSON.parse(text) as {
        threads: Array<{ key: string; threadId: string; sequence?: number }>
      }
      return map.threads.find((entry) => entry.key === unitKey)
    }
    // A newer settlement owns X at sequence 1 while this admission's checkout
    // still holds its older thread Y and was prepared at sequence 0.
    const live = join(root, 'seeded-live')
    await mkdir(join(live, '.dsh', 'delegation'), { recursive: true })
    await writeFile(
      join(live, '.dsh', 'delegation', 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key: unitKey, threadId: 'thread-X', cwd: live, sandbox: 'read-only' }],
      }),
    )
    await mergeReviewThread(root, unitKey, live, 0, 'seed-X')
    let calls = 0
    const scheduler = new ReviewScheduler(
      { enabled: true, maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 10 },
      {
        persistRun: async (_workspace, entry) => entry,
        discardSnapshot: async () => undefined,
        preserveThreads: (workspace, key, reviewCwd, sequence, settlement) =>
          mergeReviewThread(workspace, key, reviewCwd, sequence, settlement),
      },
    )
    const runner: SubagentRunner = {
      run: async () => {
        calls += 1
        await writeThread(calls === 1 ? 'thread-Y' : 'thread-Z')
        if (calls === 1) throw new ProviderStartError('the provider did not start')
        return { childId: 'child-2', completed: true, text: fencedPASS(digest) }
      },
    }
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request: {
        ...requestFor(def, run, root, digest, runner),
        prepared: { specDigest: digest, threadSequence: 0 },
      },
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    await waitFor(async () => {
      const text = await readFile(
        join(root, '.dsh/workflows/records/spec-review/auth/spec.json'),
        'utf8',
      ).catch(() => undefined)
      if (text === undefined) return false
      return (JSON.parse(text) as { verdict?: string }).verdict === 'PASS'
    })
    expect(calls).toBe(2)
    // The rejected stale merge must not hand the retry the newer sequence: the
    // retry's own thread is fenced out and X stays the durable owner.
    expect(await durable()).toMatchObject({ threadId: 'thread-X', sequence: 1 })
    scheduler.dispose()
  })

  it('does not advance a stale void-hook retry onto another attempt sequence', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const run = runFor(def)
    const unitKey = run.id
    const durablePath = join(root, '.dsh', 'workflows', 'review-threads.json')
    const providerMap = join(root, '.dsh', 'delegation', 'codex-review-threads.json')
    const writeThread = async (threadId: string): Promise<void> => {
      await mkdir(join(root, '.dsh', 'delegation'), { recursive: true })
      await writeFile(
        providerMap,
        JSON.stringify({
          version: 1,
          threads: [{ key: unitKey, threadId, cwd: root, sandbox: 'read-only' }],
        }),
        'utf8',
      )
    }
    const durable = async (): Promise<{ threadId: string; sequence?: number } | undefined> => {
      const text = await readFile(durablePath, 'utf8').catch(() => undefined)
      if (text === undefined) return undefined
      const map = JSON.parse(text) as {
        threads: Array<{ key: string; threadId: string; sequence?: number }>
      }
      return map.threads.find((entry) => entry.key === unitKey)
    }
    const live = join(root, 'seeded-live-void')
    await mkdir(join(live, '.dsh', 'delegation'), { recursive: true })
    await writeFile(
      join(live, '.dsh', 'delegation', 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key: unitKey, threadId: 'thread-X', cwd: live, sandbox: 'read-only' }],
      }),
    )
    await mergeReviewThread(root, unitKey, live, 0, 'seed-X')
    let calls = 0
    const scheduler = new ReviewScheduler(
      { enabled: true, maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 10 },
      {
        persistRun: async (_workspace, entry) => entry,
        discardSnapshot: async () => undefined,
        // The void-returning hook merged the entry but reports no sequence.
        preserveThreads: async (workspace, key, reviewCwd, sequence, settlement) => {
          await mergeReviewThread(workspace, key, reviewCwd, sequence, settlement)
        },
      },
    )
    const runner: SubagentRunner = {
      run: async () => {
        calls += 1
        await writeThread(calls === 1 ? 'thread-Y' : 'thread-Z')
        if (calls === 1) throw new ProviderStartError('the provider did not start')
        return { childId: 'child-2', completed: true, text: fencedPASS(digest) }
      },
    }
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request: {
        ...requestFor(def, run, root, digest, runner),
        prepared: { specDigest: digest, threadSequence: 0 },
      },
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    await waitFor(async () => {
      const text = await readFile(
        join(root, '.dsh/workflows/records/spec-review/auth/spec.json'),
        'utf8',
      ).catch(() => undefined)
      if (text === undefined) return false
      return (JSON.parse(text) as { verdict?: string }).verdict === 'PASS'
    })
    expect(calls).toBe(2)
    expect(await durable()).toMatchObject({ threadId: 'thread-X', sequence: 1 })
    scheduler.dispose()
  })

  it('refreshes the baseline before retrying a rejected activation start', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const run = runFor(def)
    const unitKey = run.id
    const durablePath = join(root, '.dsh', 'workflows', 'review-threads.json')
    const providerMap = join(root, '.dsh', 'delegation', 'codex-review-threads.json')
    const writeThread = async (threadId: string): Promise<void> => {
      await mkdir(join(root, '.dsh', 'delegation'), { recursive: true })
      await writeFile(
        providerMap,
        JSON.stringify({
          version: 1,
          threads: [{ key: unitKey, threadId, cwd: root, sandbox: 'read-only' }],
        }),
        'utf8',
      )
    }
    const durable = async (): Promise<{ threadId: string; sequence?: number } | undefined> => {
      const text = await readFile(durablePath, 'utf8').catch(() => undefined)
      if (text === undefined) return undefined
      const map = JSON.parse(text) as {
        threads: Array<{ key: string; threadId: string; sequence?: number }>
      }
      return map.threads.find((entry) => entry.key === unitKey)
    }
    // Durable X at sequence 1, while this request was prepared at the failed
    // read's zero baseline.
    const live = join(root, 'seeded-live-activation')
    await mkdir(join(live, '.dsh', 'delegation'), { recursive: true })
    await writeFile(
      join(live, '.dsh', 'delegation', 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key: unitKey, threadId: 'thread-X', cwd: live, sandbox: 'read-only' }],
      }),
    )
    await mergeReviewThread(root, unitKey, live, 0, 'seed-X')
    let calls = 0
    let starts = 0
    let firstRunDone: () => void = () => undefined
    const firstRun = new Promise<void>((resolve) => {
      firstRunDone = resolve
    })
    const runner = {
      awaitStart: (): Promise<void> => {
        starts += 1
        if (starts > 1) return Promise.resolve()
        // Reject only after the first activation wrote its thread, as a real
        // activation rejection does.
        return firstRun.then(() =>
          Promise.reject(new ProviderStartError('the provider did not start')),
        )
      },
      run: async () => {
        calls += 1
        console.error('DEBUG run calls=', calls)
        await writeThread(`thread-${calls}`)
        if (calls === 1) firstRunDone()
        return { childId: `child-${calls}`, completed: true, text: fencedPASS(digest) }
      },
    } as SubagentRunner & { awaitStart: () => Promise<void> }
    const scheduler = new ReviewScheduler(
      { enabled: true, maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 10 },
      {
        persistRun: async (_workspace, entry) => entry,
        discardSnapshot: async () => undefined,
        preserveThreads: (workspace, key, reviewCwd, sequence, settlement) =>
          mergeReviewThread(workspace, key, reviewCwd, sequence, settlement),
      },
    )
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request: {
        ...requestFor(def, run, root, digest, runner),
        prepared: { specDigest: digest, threadSequence: 0 },
      },
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    await waitFor(async () => {
      const text = await readFile(
        join(root, '.dsh/workflows/records/spec-review/auth/spec.json'),
        'utf8',
      ).catch(() => undefined)
      if (text === undefined) return false
      return (JSON.parse(text) as { verdict?: string }).verdict === 'PASS'
    })
    expect(calls).toBe(2)
    // The retry starts from the refreshed baseline and its thread wins.
    expect(await durable()).toMatchObject({ threadId: 'thread-2', sequence: 2 })
    scheduler.dispose()
  })

  it('keeps confirmed thread evidence on a publication-exception fallback', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const run = runFor(def)
    const publishSpy = vi
      .spyOn(review, 'publishReviewOutcome')
      .mockRejectedValueOnce(new Error('the record target failed'))
    const scheduler = new ReviewScheduler(
      { enabled: true, maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 },
      {
        persistRun: async (_workspace, entry) => entry,
        discardSnapshot: async () => undefined,
      },
    )
    const runner: SubagentRunner = {
      run: async () => ({
        childId: 'child-1',
        completed: true,
        text: fencedPASS(digest),
        threadId: 'thread-confirmed',
        threadReuse: 'created',
      }),
    }
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request: requestFor(def, run, root, digest, runner),
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    const recordPath = join(root, '.dsh/workflows/records/spec-review/auth/spec.json')
    await waitFor(async () => {
      const text = await readFile(recordPath, 'utf8').catch(() => undefined)
      return text !== undefined
    })
    const record = JSON.parse(await readFile(recordPath, 'utf8')) as ReviewRecord
    expect(record).toMatchObject({
      verdict: 'ERROR',
      failureClass: 'unknown',
      threadId: 'thread-confirmed',
      threadReuse: 'created',
    })
    publishSpy.mockRestore()
    scheduler.dispose()
  })

  it('updates a reused thread after a restart and leaves its replay sequence unchanged', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const run = runFor(def)
    const unitKey = run.id
    const durablePath = join(root, '.dsh', 'workflows', 'review-threads.json')
    const providerMap = join(root, '.dsh', 'delegation', 'codex-review-threads.json')
    const writeThread = async (threadId: string): Promise<void> => {
      await mkdir(join(root, '.dsh', 'delegation'), { recursive: true })
      await writeFile(
        providerMap,
        JSON.stringify({
          version: 1,
          threads: [{ key: unitKey, threadId, cwd: root, sandbox: 'read-only' }],
        }),
        'utf8',
      )
    }
    const durableThread = async (): Promise<string | undefined> => {
      const text = await readFile(durablePath, 'utf8').catch(() => undefined)
      if (text === undefined) return undefined
      const map = JSON.parse(text) as { threads: Array<{ key: string; threadId: string }> }
      return map.threads.find((entry) => entry.key === unitKey)?.threadId
    }
    const host = {
      persistRun: async (_workspace: string, entry: WorkflowRun) => entry,
      discardSnapshot: async () => undefined,
      preserveThreads: (
        workspace: string,
        key: string,
        reviewCwd: string,
        sequence: number,
        settlement?: string,
      ) => mergeReviewThread(workspace, key, reviewCwd, sequence, settlement),
    }
    let reachedRetryWait: () => void = () => undefined
    const retryWait = new Promise<void>((resolve) => {
      reachedRetryWait = resolve
    })
    const first = new ReviewScheduler(
      { enabled: true, maxAttempts: 2, baseDelayMs: 60_000, maxDelayMs: 60_000 },
      {
        ...host,
        // The retry-wait persist carries the failure class; the initial claim
        // does not. Disposal there is the restart window.
        persistReviewAttempts: async (_workspace, _runId, _stepId, _attempts, failureClass) => {
          if (failureClass === 'provider-not-started') reachedRetryWait()
        },
      },
    )
    const failing: SubagentRunner = {
      run: async () => {
        await writeThread('thread-X')
        // A thrown provider start error is a classified transient failure: the
        // attempt settles into retry-wait with X durable and no verdict.
        throw new ProviderStartError('the provider did not start')
      },
    }
    const firstAdmission = await first.enqueue({
      workspace: root,
      run,
      request: requestFor(def, run, root, digest, failing),
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(firstAdmission.kind).toBe('accepted')
    await retryWait
    expect(await durableThread()).toBe('thread-X')
    const recordPath = join(root, '.dsh/workflows/records/spec-review/auth/spec.json')
    expect(await readFile(recordPath, 'utf8').catch(() => undefined)).toBeUndefined()
    first.dispose()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(await readFile(recordPath, 'utf8').catch(() => undefined)).toBeUndefined()
    // A fresh scheduler restarts the queue at attempt one; its live fallback
    // creates Y, which must replace X rather than look like the prior replay.
    const tokens: string[] = []
    const second = new ReviewScheduler(
      { enabled: true, maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 },
      {
        ...host,
        preserveThreads: async (workspace, key, reviewCwd, sequence, settlement) => {
          if (settlement !== undefined) tokens.push(settlement)
          await mergeReviewThread(workspace, key, reviewCwd, sequence, settlement)
        },
      },
    )
    const passing: SubagentRunner = {
      run: async () => {
        await writeThread('thread-Y')
        return { childId: 'child-2', completed: true, text: fencedPASS(digest) }
      },
    }
    const secondAdmission = await second.enqueue({
      workspace: root,
      run,
      request: {
        ...requestFor(def, run, root, digest, passing),
        // The restarted admission reads the durable sequence before preparing.
        prepared: { specDigest: digest, threadSequence: 1 },
      },
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(secondAdmission.kind).toBe('accepted')
    await waitFor(async () => {
      const text = await readFile(recordPath, 'utf8').catch(() => undefined)
      if (text === undefined) return false
      const record = JSON.parse(text) as { verdict?: string; runId?: string }
      return record.verdict === 'PASS' && record.runId === run.id
    })
    expect(await durableThread()).toBe('thread-Y')
    const sequence = await readReviewThreadSequence(root, unitKey)
    expect(tokens).toHaveLength(1)
    await mergeReviewThread(root, unitKey, root, 1, tokens[0])
    expect(await readReviewThreadSequence(root, unitKey)).toBe(sequence)
    second.dispose()
  })

  it('keeps confirmed thread evidence in a scheduler-generated ERROR record', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const run = runFor(def)
    const request = requestFor(def, run, root, digest, {
      run: async () => ({ childId: 'child-1', completed: true, text: fencedPASS(digest) }),
    })
    await recordReviewFailure({
      ...request,
      error: 'reviewed inputs changed after the reviewer finished',
      failureClass: 'reviewed-inputs-changed',
      thread: { id: 'thread-confirmed', reuse: 'created' },
    })
    const record = JSON.parse(
      await readFile(join(root, '.dsh/workflows/records/spec-review/auth/spec.json'), 'utf8'),
    ) as ReviewRecord
    expect(record).toMatchObject({
      verdict: 'ERROR',
      failureClass: 'reviewed-inputs-changed',
      threadId: 'thread-confirmed',
      threadReuse: 'created',
    })
  })

  it('uses a unique settlement token per provider attempt', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const run = runFor(def)
    const tokens: string[] = []
    const scheduler = new ReviewScheduler(
      { enabled: true, maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 },
      {
        persistRun: async (_workspace, entry) => entry,
        discardSnapshot: async () => undefined,
        preserveThreads: async (_workspace, _key, _cwd, _sequence, settlement) => {
          if (settlement !== undefined) tokens.push(settlement)
        },
      },
    )
    const runner: SubagentRunner = {
      run: async () => ({ childId: 'child-1', completed: true, text: fencedPASS(digest) }),
    }
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request: requestFor(def, run, root, digest, runner),
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    await waitFor(async () => {
      const text = await readFile(
        join(root, '.dsh/workflows/records/spec-review/auth/spec.json'),
        'utf8',
      ).catch(() => undefined)
      return text !== undefined
    })
    // A resumed run keeps its id and a restarted queue restarts its attempt
    // count, so the settlement token must not be either of those.
    expect(tokens).toHaveLength(1)
    expect(tokens[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u)
    expect(tokens[0]).not.toContain(run.id)
    scheduler.dispose()
  })

  it('records a fresh trusted thread when the rejected-resume map write fails', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const run = runFor(def)
    const providerMap = join(root, '.dsh', 'delegation', 'codex-review-threads.json')
    await mkdir(join(root, '.dsh', 'delegation'), { recursive: true })
    await writeFile(
      providerMap,
      JSON.stringify({
        version: 1,
        threads: [{ key: run.id, threadId: 'thread-rejected', cwd: root, sandbox: 'read-only' }],
      }),
      'utf8',
    )
    const scheduler = new ReviewScheduler(
      { enabled: true, maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 },
      {
        persistRun: async (_workspace, entry) => entry,
        discardSnapshot: async () => undefined,
        preserveThreads: () => {
          throw new Error('the map write failed')
        },
      },
    )
    const runner: SubagentRunner = {
      run: async () => ({
        childId: 'child-1',
        completed: true,
        text: fencedPASS(digest),
        threadId: 'thread-fresh',
        threadReuse: 'created',
      }),
    }
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request: requestFor(def, run, root, digest, runner),
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    const recordPath = join(root, '.dsh/workflows/records/spec-review/auth/spec.json')
    await waitFor(async () => {
      const text = await readFile(recordPath, 'utf8').catch(() => undefined)
      return text !== undefined
    })
    const record = JSON.parse(await readFile(recordPath, 'utf8')) as ReviewRecord
    expect(record).toMatchObject({
      verdict: 'PASS',
      threadId: 'thread-fresh',
      threadReuse: 'created',
    })
    const map = JSON.parse(await readFile(providerMap, 'utf8')) as {
      threads: Array<{ threadId: string }>
    }
    expect(map.threads[0]?.threadId).toBe('thread-rejected')
    scheduler.dispose()
  })

  it('omits confirmed reuse when the rejected-resume map write fails without metadata', async () => {
    const { root, digest } = await reviewWorkspace()
    const def = definition()
    const run = runFor(def)
    const providerMap = join(root, '.dsh', 'delegation', 'codex-review-threads.json')
    await mkdir(join(root, '.dsh', 'delegation'), { recursive: true })
    await writeFile(
      providerMap,
      JSON.stringify({
        version: 1,
        threads: [{ key: run.id, threadId: 'thread-rejected', cwd: root, sandbox: 'read-only' }],
      }),
      'utf8',
    )
    const scheduler = new ReviewScheduler(
      { enabled: true, maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 },
      {
        persistRun: async (_workspace, entry) => entry,
        discardSnapshot: async () => undefined,
        preserveThreads: () => {
          throw new Error('the map write failed')
        },
      },
    )
    const runner: SubagentRunner = {
      run: async () => ({ childId: 'child-1', completed: true, text: fencedPASS(digest) }),
    }
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request: requestFor(def, run, root, digest, runner),
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    const recordPath = join(root, '.dsh/workflows/records/spec-review/auth/spec.json')
    await waitFor(async () => {
      const text = await readFile(recordPath, 'utf8').catch(() => undefined)
      return text !== undefined
    })
    const record = JSON.parse(await readFile(recordPath, 'utf8')) as ReviewRecord
    expect(record.verdict).toBe('PASS')
    expect(record.threadId).toBeUndefined()
    expect(record.threadReuse).toBeUndefined()
    scheduler.dispose()
  })
})
