import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Definition, validateDefinition } from '../src/host/definitions.ts'
import { currentSpecDigest } from '../src/host/evidence.ts'
import {
  type ReviewRecord,
  type ReviewRunInput,
  type ReviewSubagentRunner,
  resolveReviewers,
  reviewNoticeUnit,
} from '../src/host/review.ts'
import {
  buildReviewNotice,
  effectiveReviewDisplay,
  hostDshVersion,
  REVIEW_NOTICE_SUMMARY_MAX_CHARS,
  resolveReviewDisplay,
  startReviewDisplay,
} from '../src/host/review-notice.ts'
import { ReviewScheduler } from '../src/host/review-scheduler.ts'
import { createRun, type WorkflowRun } from '../src/host/runs.ts'
import { hostSubagentRunner } from '../src/host/subagent-adapter.ts'

/**
 * The quiet review display: the version-bound effective-mode gate, caller
 * delivery with no catalog row and one engine-forwarded notice per published
 * activation, and the containment of a failed notice delivery.
 */

const TEMP_DIRECTORIES: string[] = []

afterEach(async () => {
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }),
    ),
  )
})

async function manifest(version: string, name = '@deepseek-ai/dsh'): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workflows-quiet-'))
  TEMP_DIRECTORIES.push(directory)
  const path = join(directory, 'package.json')
  await writeFile(path, JSON.stringify({ name, version }), 'utf8')
  return path
}

function noticeText(message: unknown): string {
  const content = (message as { content?: Array<{ text?: string }> }).content ?? []
  return content.map((block) => block.text ?? '').join('\n')
}

function fakeAgent(): {
  agent: Agent
  forwarded: unknown[]
} {
  const forwarded: unknown[] = []
  const agent = {
    id: 'parent-session',
    status: 'idle',
    session: { id: 'parent-session', header: { origin: 'root' } },
    // cordis 4.1.0 FiberState.ACTIVE is the numeric third member.
    ctx: { fiber: { state: 2 }, get: () => ({ get: () => agent }) },
    followup: (message: unknown) => forwarded.push(message),
    steer: (message: unknown) => forwarded.push(message),
    inject: () => {},
  }
  return { agent: agent as unknown as Agent, forwarded }
}

type RuntimeKind = 'completed' | 'max-tokens' | 'reject-start' | 'reject-result' | 'reject-bare'

function fakeRuntime(
  kind: RuntimeKind,
  options: {
    readonly partial?: string
    readonly diagnostic?: string
    readonly structured?: unknown
  } = {},
): {
  runtime: SubagentRuntime
  specs: Array<Record<string, unknown>>
  rows: string[]
  serviceNotices: string[]
  original: Error
} {
  const specs: Array<Record<string, unknown>> = []
  const rows: string[] = []
  const serviceNotices: string[] = []
  const original = new Error('provider auth failed: token=super-secret')
  let nextChild = 0
  const runtime = {
    getProvider: (provider: string) =>
      provider === 'external'
        ? { name: 'external', capabilities: {}, inheritsParentContext: false }
        : undefined,
    startActivation: async (spec: Record<string, unknown>) => {
      specs.push(spec)
      // The pinned service records a catalog row and sends its own settlement
      // notice only for parent delivery; caller delivery does neither.
      if (spec.delivery === 'parent') {
        rows.push(String(spec.label))
        serviceNotices.push(String(spec.label))
      }
      if (kind === 'reject-start') throw new Error('the target could not start')
      nextChild += 1
      const childId = `child-${String(nextChild)}`
      if (kind === 'reject-result') {
        return { childId, result: Promise.reject(original), dispose: async () => undefined }
      }
      if (kind === 'reject-bare') {
        return {
          childId,
          result: Promise.reject('the provider refused the request'),
          dispose: async () => undefined,
        }
      }
      const text =
        kind === 'max-tokens'
          ? (options.partial ?? 'partial reviewer output')
          : '```json\n{"verdict":"PASS"}\n```'
      return {
        childId,
        result: Promise.resolve({
          output: [{ type: 'text', text }],
          stopReason: kind === 'max-tokens' ? 'max-tokens' : 'completed',
          ...(options.diagnostic === undefined ? {} : { diagnostic: options.diagnostic }),
          ...(options.structured === undefined ? {} : { structured: options.structured }),
        }),
        dispose: async () => undefined,
      }
    },
  }
  return { runtime: runtime as unknown as SubagentRuntime, specs, rows, serviceNotices, original }
}

const NOTICE = { rule: 'task-review', change: 'quiet-review-subagents', unit: 'task 1.1' }

/** An AbortSignal stand-in that tracks the listener the adapter registers. */
function countingSignal(): { signal: AbortSignal; active: () => number } {
  const listeners = new Set<() => void>()
  const signal = {
    aborted: false,
    addEventListener: (_type: string, listener: () => void) => {
      listeners.add(listener)
    },
    removeEventListener: (_type: string, listener: () => void) => {
      listeners.delete(listener)
    },
  }
  return { signal: signal as unknown as AbortSignal, active: () => listeners.size }
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('the review did not settle in time')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function fencedPASS(digest: string): string {
  return `Review.\n\n\`\`\`json\n${JSON.stringify({ digest, verdict: 'PASS', findings: [] })}\n\`\`\``
}

/** A scheduler-sized workspace, whole-spec definition, and external reviewer. */
async function schedulerWorkspace(): Promise<{
  root: string
  digest: string
  definition: ReturnType<typeof validateDefinition>
  reviewer: ReviewRunInput['reviewer']
}> {
  const root = await mkdtemp(join(tmpdir(), 'workflows-quiet-queue-'))
  TEMP_DIRECTORIES.push(root)
  await mkdir(join(root, '.dsh'), { recursive: true })
  const changeDir = join(root, 'openspec', 'changes', 'auth')
  await mkdir(changeDir, { recursive: true })
  await writeFile(join(changeDir, 'proposal.md'), '# Proposal\n', 'utf8')
  const digest = await currentSpecDigest(root, 'auth')
  if (digest === undefined) throw new Error('the test change digest is missing')
  const definition = validateDefinition({
    v: 1,
    id: 'spec-review',
    name: 'Spec review',
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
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
  const map = resolveReviewers({ codex: { provider: 'external' } })
  const found = map.codex
  if (found === undefined) throw new Error('the test reviewer is missing')
  return { root, digest, definition, reviewer: { id: 'codex', ...found } }
}

function schedulerFor(maxAttempts: number): ReviewScheduler {
  return new ReviewScheduler(
    {
      enabled: true,
      concurrency: 1,
      maxQueued: 2,
      maxAttempts,
      baseDelayMs: 0,
      maxDelayMs: 0,
      waitTimeoutMs: 10_000,
    },
    {
      persistRun: async (_workspace, run) => run,
      discardSnapshot: async () => undefined,
    },
  )
}

function schedulerRequest(input: {
  readonly root: string
  readonly digest: string
  readonly definition: ReturnType<typeof validateDefinition>
  readonly reviewer: ReviewRunInput['reviewer']
  readonly runner: ReviewSubagentRunner
  readonly delivery?: 'parent' | 'caller'
}): { run: WorkflowRun; request: ReviewRunInput } {
  const run = createRun({
    definition: input.definition.id,
    trigger: 'turn.stopping',
    session: 'session-1',
    workspace: input.root,
    context: { name: 'auth' },
    steps: ['review'],
    now: 1_000,
  })
  return {
    run,
    request: {
      run,
      definition: input.definition,
      step: input.definition.steps[0] as Definition['steps'][number],
      reviewer: input.reviewer,
      runner: input.runner,
      context: { workspace: input.root, values: { name: 'auth' } },
      change: 'auth',
      prepared: { specDigest: input.digest },
      timeoutMs: 5_000,
      session: 'session-1',
      ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
    },
  }
}

describe('review display gate', () => {
  const probe = { version: '0.2.2-rc.5', drainSafe: true } as const

  it('validates the row switch and keeps the parent default', () => {
    expect(resolveReviewDisplay(undefined)).toBe('parent')
    expect(resolveReviewDisplay('parent')).toBe('parent')
    expect(resolveReviewDisplay('quiet')).toBe('quiet')
    expect(() => resolveReviewDisplay('loud')).toThrow('reviewDisplay')
  })

  it('adopts quiet only on the probed, drain-safe host version', async () => {
    const hosted = { installAnchor: await manifest('0.2.2-rc.5') }
    // Probed version with a passing probe.
    expect(effectiveReviewDisplay('quiet', hosted, probe)).toBe('quiet')
    // Probed version with a failed probe.
    expect(
      effectiveReviewDisplay('quiet', hosted, { version: '0.2.2-rc.5', drainSafe: false }),
    ).toBe('parent')
    // A later host upgrade, an unreadable identity, and a foreign manifest.
    expect(effectiveReviewDisplay('quiet', { installAnchor: await manifest('0.2.3') }, probe)).toBe(
      'parent',
    )
    expect(effectiveReviewDisplay('quiet', undefined, probe)).toBe('parent')
    expect(
      effectiveReviewDisplay(
        'quiet',
        { installAnchor: join(tmpdir(), 'definitely-missing-workflows-manifest.json') },
        probe,
      ),
    ).toBe('parent')
    expect(
      effectiveReviewDisplay(
        'quiet',
        { installAnchor: await manifest('0.2.2-rc.5', 'not-the-dsh-package') },
        probe,
      ),
    ).toBe('parent')
    // No recorded probe at all never adopts quiet.
    expect(effectiveReviewDisplay('quiet', hosted, undefined)).toBe('parent')
    // The recorded probe for the installed rc.5 build failed its drain case, so
    // the shipped gate keeps quiet on parent delivery for it.
    expect(effectiveReviewDisplay('quiet', hosted)).toBe('parent')
    // An explicit parent request never needs the probe.
    expect(effectiveReviewDisplay('parent', undefined, undefined)).toBe('parent')
  })

  it('keeps parent delivery for an in-process provider in every case', async () => {
    const profile = { installAnchor: await manifest('0.2.2-rc.5') }
    for (const requested of ['quiet', 'parent'] as const) {
      expect(startReviewDisplay({ requested, profile, inProcess: true, probe })).toBe('parent')
    }
    expect(startReviewDisplay({ requested: 'quiet', profile, inProcess: false, probe })).toBe(
      'quiet',
    )
    expect(startReviewDisplay({ requested: 'quiet', profile, inProcess: false })).toBe('parent')
  })

  it('reads the host identity from the install anchor and ignores the shell environment', async () => {
    const hosted = { installAnchor: await manifest('0.2.2-rc.5') }
    const other = { installAnchor: await manifest('0.2.3') }
    const passingEnv = dirname(await manifest('0.2.2-rc.5'))
    const otherEnv = dirname(await manifest('0.2.3'))
    expect(hostDshVersion(hosted)).toBe('0.2.2-rc.5')
    const previous = process.env.DSH_INSTALL_DIR
    try {
      // A stale install directory never decides the mode: the host anchor does.
      // Two readable manifests: the env points at a different version while the
      // proven host still adopts quiet.
      process.env.DSH_INSTALL_DIR = otherEnv
      expect(effectiveReviewDisplay('quiet', hosted, probe)).toBe('quiet')
      // The unproven host is not rescued by an environment that points at the
      // passing version.
      process.env.DSH_INSTALL_DIR = passingEnv
      expect(effectiveReviewDisplay('quiet', other, probe)).toBe('parent')
      expect(effectiveReviewDisplay('quiet', undefined, probe)).toBe('parent')
      expect(
        effectiveReviewDisplay(
          'quiet',
          { installAnchor: await manifest('0.2.2-rc.5', 'foreign-package') },
          probe,
        ),
      ).toBe('parent')
    } finally {
      if (previous === undefined) delete process.env.DSH_INSTALL_DIR
      else process.env.DSH_INSTALL_DIR = previous
    }
  })
})

describe('forwarded review settlement notice', () => {
  it('caller delivery records no catalog row and forwards one verdict notice', async () => {
    const { runtime, rows, serviceNotices } = fakeRuntime('completed')
    const { agent, forwarded } = fakeAgent()
    const runner = hostSubagentRunner(runtime, agent)
    const result = await runner.run({
      provider: 'external',
      prompt: 'review',
      delivery: 'caller',
      notice: NOTICE,
      label: 'delegation:task-review',
    })
    expect(result.childId).toBe('child-1')
    expect(rows).toEqual([])
    expect(serviceNotices).toEqual([])
    expect(forwarded).toHaveLength(1)
    const text = noticeText(forwarded[0])
    expect(text).toContain('task-review')
    expect(text).toContain('quiet-review-subagents')
    expect(text).toContain('task 1.1')
    expect(text).toContain('{"verdict":"PASS"}')
    expect((forwarded[0] as { source: { stopReason: string } }).source.stopReason).toBe('completed')
  })

  it('parent delivery keeps the catalog row and the service notice, forwarding none', async () => {
    const { runtime, rows, serviceNotices } = fakeRuntime('completed')
    const { agent, forwarded } = fakeAgent()
    const runner = hostSubagentRunner(runtime, agent)
    // A caller-delivered external review ran first, as in the quiet display.
    await runner.run({
      provider: 'external',
      prompt: 'review',
      delivery: 'caller',
      notice: NOTICE,
      label: 'delegation:task-review',
    })
    expect(forwarded).toHaveLength(1)
    // An in-process review (or any parent-display review) keeps the old path.
    await runner.run({
      provider: 'external',
      prompt: 'review',
      delivery: 'parent',
      label: 'delegation:task-review',
    })
    expect(rows).toEqual(['delegation:task-review'])
    expect(serviceNotices).toEqual(['delegation:task-review'])
    expect(forwarded).toHaveLength(1)
  })

  it('keeps the partial text, actual stop reason, and diagnostic of a non-completed result', async () => {
    const { runtime } = fakeRuntime('max-tokens', {
      partial: 'half of the verdict',
      diagnostic: 'the model hit its token ceiling',
    })
    const { agent, forwarded } = fakeAgent()
    const runner = hostSubagentRunner(runtime, agent)
    await runner.run({
      provider: 'external',
      prompt: 'review',
      delivery: 'caller',
      notice: NOTICE,
    })
    expect(forwarded).toHaveLength(1)
    const text = noticeText(forwarded[0])
    expect(text).toContain('half of the verdict')
    expect(text).toContain('Stop reason: max-tokens')
    expect(text).toContain('the model hit its token ceiling')
    expect((forwarded[0] as { source: { stopReason: string } }).source.stopReason).toBe(
      'max-tokens',
    )
  })

  it('forwards a generic error notice for a rejection and rethrows the original', async () => {
    const { runtime, original } = fakeRuntime('reject-result')
    const { agent, forwarded } = fakeAgent()
    const runner = hostSubagentRunner(runtime, agent)
    const rejected = runner.run({
      provider: 'external',
      prompt: 'review',
      delivery: 'caller',
      notice: NOTICE,
    })
    await expect(rejected).rejects.toBe(original)
    expect(forwarded).toHaveLength(1)
    const text = noticeText(forwarded[0])
    expect(text).not.toContain('super-secret')
    expect(text).not.toContain('provider auth failed')
    expect((forwarded[0] as { source: { stopReason: string } }).source.stopReason).toBe('error')
  })

  it('does not forward when the activation never published', async () => {
    const { runtime } = fakeRuntime('reject-start')
    const { agent, forwarded } = fakeAgent()
    const runner = hostSubagentRunner(runtime, agent)
    await expect(
      runner.run({ provider: 'external', prompt: 'review', delivery: 'caller', notice: NOTICE }),
    ).rejects.toThrow('could not start')
    expect(forwarded).toEqual([])
  })

  it('sends one notice per published activation across a retry', async () => {
    const { runtime, specs } = fakeRuntime('completed')
    const { agent, forwarded } = fakeAgent()
    const runner = hostSubagentRunner(runtime, agent)
    const requests = [1, 2]
    for (const _attempt of requests) {
      await runner.run({
        provider: 'external',
        prompt: 'review',
        delivery: 'caller',
        notice: NOTICE,
        label: 'delegation:task-review',
      })
    }
    expect(specs).toHaveLength(2)
    expect(forwarded).toHaveLength(2)
  })

  it('contains a throwing verdict delivery without changing the result', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { runtime } = fakeRuntime('completed')
      const { agent } = fakeAgent()
      ;(agent as unknown as { followup: () => void }).followup = () => {
        throw new Error('the inbox is closed')
      }
      const runner = hostSubagentRunner(runtime, agent)
      const result = await runner.run({
        provider: 'external',
        prompt: 'review',
        delivery: 'caller',
        notice: NOTICE,
      })
      expect(result.completed).toBe(true)
      expect(result.text).toContain('"PASS"')
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  it('keeps the original rejection when the error notice delivery throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { runtime, original } = fakeRuntime('reject-result')
      const { agent } = fakeAgent()
      ;(agent as unknown as { followup: () => void }).followup = () => {
        throw new Error('the inbox is closed')
      }
      const runner = hostSubagentRunner(runtime, agent)
      await expect(
        runner.run({ provider: 'external', prompt: 'review', delivery: 'caller', notice: NOTICE }),
      ).rejects.toBe(original)
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('settlement delivery guards', () => {
  it('keeps a structured result with the workflow result and out of the forwarded notice', async () => {
    const structured = { verdict: 'FINDINGS', detail: 'structured-only-value' }
    const { runtime } = fakeRuntime('completed', { structured })
    const { agent, forwarded } = fakeAgent()
    const runner = hostSubagentRunner(runtime, agent)
    const result = await runner.run({
      provider: 'external',
      prompt: 'review',
      delivery: 'caller',
      notice: NOTICE,
    })
    expect(result.result).toEqual(structured)
    const text = noticeText(forwarded[0])
    expect(text).toContain('{"verdict":"PASS"}')
    expect(text).not.toContain('structured-only-value')
    expect(text).not.toContain('"FINDINGS"')
  })

  it('removes the abort listener when the activation is fulfilled', async () => {
    const { runtime } = fakeRuntime('completed')
    const { agent } = fakeAgent()
    const watched = countingSignal()
    const runner = hostSubagentRunner(runtime, agent)
    await runner.run(
      { provider: 'external', prompt: 'review', delivery: 'caller', notice: NOTICE },
      watched.signal,
    )
    expect(watched.active()).toBe(0)
  })

  it('removes the abort listener when the activation result rejects', async () => {
    const { runtime, original } = fakeRuntime('reject-result')
    const { agent } = fakeAgent()
    const watched = countingSignal()
    const runner = hostSubagentRunner(runtime, agent)
    await expect(
      runner.run(
        { provider: 'external', prompt: 'review', delivery: 'caller', notice: NOTICE },
        watched.signal,
      ),
    ).rejects.toBe(original)
    expect(watched.active()).toBe(0)
  })

  it('refuses delivery without an active fiber and logs one bounded skip', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (const fiber of [undefined, { state: 1 }]) {
        const { runtime } = fakeRuntime('completed')
        const { agent, forwarded } = fakeAgent()
        ;(agent.ctx as unknown as { fiber?: unknown }).fiber = fiber
        const runner = hostSubagentRunner(runtime, agent)
        await runner.run({
          provider: 'external',
          prompt: 'review',
          delivery: 'caller',
          notice: NOTICE,
        })
        expect(forwarded).toEqual([])
      }
      expect(warn).toHaveBeenCalledTimes(2)
      for (const call of warn.mock.calls) {
        expect(String(call[0]).length).toBeLessThanOrEqual(300)
        expect(String(call[0])).toContain('not active')
      }
    } finally {
      warn.mockRestore()
    }
  })

  it('refuses delivery unless the registry still resolves this exact agent', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (const registry of [undefined, { get: () => ({ id: 'parent-session' }) }]) {
        const { runtime } = fakeRuntime('completed')
        const { agent, forwarded } = fakeAgent()
        ;(agent.ctx as unknown as { get?: () => unknown }).get = () => registry
        const runner = hostSubagentRunner(runtime, agent)
        await runner.run({
          provider: 'external',
          prompt: 'review',
          delivery: 'caller',
          notice: NOTICE,
        })
        expect(forwarded).toEqual([])
      }
      expect(warn).toHaveBeenCalledTimes(2)
      for (const call of warn.mock.calls) {
        expect(String(call[0])).toContain('not registered')
      }
    } finally {
      warn.mockRestore()
    }
  })

  it('forwards a generic error notice for a bare rejection and rethrows it unchanged', async () => {
    const { runtime } = fakeRuntime('reject-bare')
    const { agent, forwarded } = fakeAgent()
    const runner = hostSubagentRunner(runtime, agent)
    await expect(
      runner.run({ provider: 'external', prompt: 'review', delivery: 'caller', notice: NOTICE }),
    ).rejects.toBe('the provider refused the request')
    expect(forwarded).toHaveLength(1)
    const text = noticeText(forwarded[0])
    expect(text).not.toContain('the provider refused the request')
    expect(text).toContain('The review was rejected before it reported')
  })

  it('rethrows the original rejection unchanged when forwarding throws an unprintable value', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { runtime, original } = fakeRuntime('reject-result')
      const { agent } = fakeAgent()
      let attempts = 0
      ;(agent as unknown as { followup: (message: unknown) => void }).followup = () => {
        attempts += 1
        throw Object.create(null)
      }
      const runner = hostSubagentRunner(runtime, agent)
      await expect(
        runner.run({ provider: 'external', prompt: 'review', delivery: 'caller', notice: NOTICE }),
      ).rejects.toBe(original)
      // One forwarding attempt, and its unprintable failure never surfaces.
      expect(attempts).toBe(1)
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })

  it('keeps the rejection outcome readable and the summary within the DSH bound', () => {
    const notice = buildReviewNotice(
      'child-1',
      { rule: 'task-review', change: 'quiet-review-subagents', unit: `section ${'x'.repeat(250)}` },
      undefined,
    )
    const source = (notice as unknown as { source: { summary: string } }).source
    expect(source.summary.length).toBeLessThanOrEqual(REVIEW_NOTICE_SUMMARY_MAX_CHARS)
    const text = noticeText(notice)
    expect(text).toContain(
      'The review was rejected before it reported; the workflow failure classification is unchanged.',
    )
  })

  it('keeps the reviewed unit in the summary when the change name is long', () => {
    const change = 'a'.repeat(100)
    const notice = buildReviewNotice(
      'child-1',
      { rule: 'task-review', change, unit: 'section 1' },
      undefined,
    )
    const source = (notice as unknown as { source: { summary: string } }).source
    expect(source.summary.length).toBeLessThanOrEqual(REVIEW_NOTICE_SUMMARY_MAX_CHARS)
    expect(source.summary).toContain('section 1')
    const text = noticeText(notice)
    // The body keeps the full identity even when the summary budgets the change.
    expect(text).toContain(change)
    expect(text).toContain('section 1')
    expect(text).toContain('The review was rejected before it reported')
  })

  it('names a section notice by its stable key, not its long heading', () => {
    const heading = `1. Quiet review display: ${'x'.repeat(200)} — packages/plugin-workflows/src/host/review.ts`
    const section = { key: '1', title: heading }
    expect(reviewNoticeUnit({ section, phase: 'task' })).toBe('section 1')
    expect(reviewNoticeUnit({ task: { id: 'abc', number: '1.2' }, phase: 'task' })).toBe('task 1.2')
    expect(reviewNoticeUnit({ phase: 'spec' })).toBe('phase spec')
  })
})

describe('scheduler retry and per-attempt delivery', () => {
  it('retries a published transient failure and forwards one notice per child', async () => {
    const { root, digest, definition, reviewer } = await schedulerWorkspace()
    const { agent, forwarded } = fakeAgent()
    const specs: Array<Record<string, unknown>> = []
    let attempt = 0
    const runtime = {
      getProvider: () => ({ name: 'external', capabilities: {}, inheritsParentContext: false }),
      startActivation: async (spec: Record<string, unknown>) => {
        specs.push(spec)
        attempt += 1
        const childId = `child-${String(attempt)}`
        return {
          childId,
          result:
            attempt === 1
              ? Promise.resolve({
                  output: [],
                  stopReason: 'error',
                  diagnostic: 'the reviewer timed out after 30s',
                })
              : Promise.resolve({
                  output: [{ type: 'text', text: fencedPASS(digest) }],
                  stopReason: 'completed',
                }),
          dispose: async () => undefined,
        }
      },
    } as unknown as SubagentRuntime
    const { run, request } = schedulerRequest({
      root,
      digest,
      definition,
      reviewer,
      runner: hostSubagentRunner(runtime, agent),
      delivery: 'caller',
    })
    const scheduler = schedulerFor(2)
    const admission = await scheduler.enqueue({
      workspace: root,
      run,
      request,
      rule: 'spec-review',
      change: 'auth',
      digest,
    })
    expect(admission.kind).toBe('accepted')
    await waitFor(() => specs.length === 2)
    await waitFor(() => scheduler.summary().active === 0)
    expect(specs).toHaveLength(2)
    expect(
      forwarded.map(
        (message) => (message as { source: { senderSessionId: string } }).source.senderSessionId,
      ),
    ).toEqual(['child-1', 'child-2'])
    const record = JSON.parse(
      await readFile(join(root, '.dsh/workflows/records/spec-review/auth/spec.json'), 'utf8'),
    ) as ReviewRecord
    expect(record.verdict).toBe('PASS')
    scheduler.dispose()
  })

  it('publishes one verdict record when an unprintable delivery failure is thrown', async () => {
    const runOnce = async (
      throwing: boolean,
    ): Promise<{ record?: ReviewRecord; attempts: number; warned: number }> => {
      const { root, digest, definition, reviewer } = await schedulerWorkspace()
      const { agent } = fakeAgent()
      let attempts = 0
      ;(agent as unknown as { followup: (message: unknown) => void }).followup = () => {
        attempts += 1
        if (throwing) throw Object.create(null)
      }
      const runtime = {
        getProvider: () => ({ name: 'external', capabilities: {}, inheritsParentContext: false }),
        startActivation: async () => ({
          childId: 'child-1',
          result: Promise.resolve({
            output: [{ type: 'text', text: fencedPASS(digest) }],
            stopReason: 'completed',
          }),
          dispose: async () => undefined,
        }),
      } as unknown as SubagentRuntime
      const { run, request } = schedulerRequest({
        root,
        digest,
        definition,
        reviewer,
        runner: hostSubagentRunner(runtime, agent),
        delivery: 'caller',
      })
      const scheduler = schedulerFor(1)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const admission = await scheduler.enqueue({
          workspace: root,
          run,
          request,
          rule: 'spec-review',
          change: 'auth',
          digest,
        })
        expect(admission.kind).toBe('accepted')
        await waitFor(() => scheduler.summary().active === 0)
        const text = await readFile(
          join(root, '.dsh/workflows/records/spec-review/auth/spec.json'),
          'utf8',
        )
        return {
          record: JSON.parse(text) as ReviewRecord,
          attempts,
          warned: warn.mock.calls.length,
        }
      } finally {
        warn.mockRestore()
        scheduler.dispose()
      }
    }
    const normal = await runOnce(false)
    const throwing = await runOnce(true)
    // The verdict and the published record survive a delivery value that cannot
    // be printed: exactly one attempt and one contained warning.
    expect(normal.record?.verdict).toBe('PASS')
    expect(throwing.record?.verdict).toBe('PASS')
    expect(throwing.record?.digest).toBe(normal.record?.digest)
    expect(throwing.record?.rule).toBe(normal.record?.rule)
    expect(normal.attempts).toBe(1)
    expect(throwing.attempts).toBe(1)
    expect(normal.warned).toBe(0)
    expect(throwing.warned).toBe(1)
  })

  it('settles the original provider rejection when forwarding fails unprintably', async () => {
    const { root, digest, definition, reviewer } = await schedulerWorkspace()
    const { agent } = fakeAgent()
    const original = Object.assign(new Error('the provider denied the review'), {
      name: 'PermissionError',
    })
    let attempts = 0
    ;(agent as unknown as { followup: (message: unknown) => void }).followup = () => {
      attempts += 1
      throw Object.create(null)
    }
    const runtime = {
      getProvider: () => ({ name: 'external', capabilities: {}, inheritsParentContext: false }),
      startActivation: async () => ({
        childId: 'child-1',
        result: Promise.reject(original),
        dispose: async () => undefined,
      }),
    } as unknown as SubagentRuntime
    const { run, request } = schedulerRequest({
      root,
      digest,
      definition,
      reviewer,
      runner: hostSubagentRunner(runtime, agent),
      delivery: 'caller',
    })
    let storedRun: WorkflowRun | undefined
    const scheduler = new ReviewScheduler(
      {
        enabled: true,
        concurrency: 1,
        maxQueued: 2,
        maxAttempts: 1,
        baseDelayMs: 0,
        maxDelayMs: 0,
        waitTimeoutMs: 10_000,
      },
      {
        persistRun: async (_workspace, persisted) => {
          storedRun = persisted
          return persisted
        },
        discardSnapshot: async () => undefined,
      },
    )
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const admission = await scheduler.enqueue({
        workspace: root,
        run,
        request,
        rule: 'spec-review',
        change: 'auth',
        digest,
      })
      expect(admission.kind).toBe('accepted')
      await waitFor(() => scheduler.summary().active === 0)
      const record = JSON.parse(
        await readFile(join(root, '.dsh/workflows/records/spec-review/auth/spec.json'), 'utf8'),
      ) as ReviewRecord
      // The delivery TypeError never replaces the provider rejection or its
      // classification: one forwarding attempt, the permission failure settles.
      expect(attempts).toBe(1)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(record.verdict).toBe('ERROR')
      expect(record.failureClass).toBe('permission')
      expect(record.error).toContain('the provider denied the review')
      expect(storedRun?.steps[0]?.state).toBe('failed')
      expect(storedRun?.steps[0]?.failureClass).toBe('permission')
      expect(storedRun?.steps[0]?.reason).toContain('the provider denied the review')
      expect(storedRun?.steps[0]?.reason).not.toContain('TypeError')
    } finally {
      warn.mockRestore()
      scheduler.dispose()
    }
  })
})
