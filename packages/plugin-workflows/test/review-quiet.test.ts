import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  effectiveReviewDisplay,
  hostDshVersion,
  resolveReviewDisplay,
  startReviewDisplay,
} from '../src/host/review-notice.ts'
import { hostSubagentRunner } from '../src/host/subagent-adapter.ts'

/**
 * The quiet review display: the version-bound effective-mode gate, caller
 * delivery with no catalog row and one engine-forwarded notice per published
 * activation, and the containment of a failed notice delivery.
 */

const TEMP_DIRECTORIES: string[] = []

afterEach(async () => {
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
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

type RuntimeKind = 'completed' | 'max-tokens' | 'reject-start' | 'reject-result'

function fakeRuntime(
  kind: RuntimeKind,
  options: { readonly partial?: string; readonly diagnostic?: string } = {},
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
        }),
        dispose: async () => undefined,
      }
    },
  }
  return { runtime: runtime as unknown as SubagentRuntime, specs, rows, serviceNotices, original }
}

const NOTICE = { rule: 'task-review', change: 'quiet-review-subagents', unit: 'task 1.1' }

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
    expect(hostDshVersion(hosted)).toBe('0.2.2-rc.5')
    const previous = process.env.DSH_INSTALL_DIR
    process.env.DSH_INSTALL_DIR = join(TEMP_DIRECTORIES[0] as string, 'stale-install')
    try {
      // A stale install directory never decides the mode: the host anchor does.
      expect(effectiveReviewDisplay('quiet', hosted, probe)).toBe('quiet')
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
