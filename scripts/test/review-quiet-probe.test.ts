import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { judgeProbeFacts } from '../lib/review-quiet-probe.ts'

/**
 * The quiet-display probe harness must never fake a real-runtime result: with
 * no agent-loop testkit or host factory it reports the recorded outcome and the
 * exact missing pieces, and exits 2. The recorded probe is not edited.
 */

const repoRoot = join(import.meta.dirname, '..', '..')

const controls = {
  callerCatalogLabels: [] as string[],
  callerServiceNotices: 0,
  parentCatalogLabels: ['delegation:task-review'],
  parentServiceNotices: 1,
  idleWake: true,
  drainWake: false,
}

describe('quiet review probe harness', () => {
  it('reports the recorded outcome and the missing real-runtime pieces', () => {
    const run = spawnSync(process.execPath, [join(repoRoot, 'scripts', 'review-quiet-probe.ts')], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...process.env, DSH_PROBE_HOST: '' },
      timeout: 60_000,
    })
    expect(run.status).toBe(2)
    const report = JSON.parse(run.stdout) as {
      ran: boolean
      recorded?: { version?: string; drainSafe?: boolean }
      missing: string[]
      note: string
    }
    expect(report.ran).toBe(false)
    expect(report.recorded).toEqual({ version: '0.2.2-rc.5', drainSafe: false })
    const missing = report.missing.join('\n')
    expect(missing).toContain('agent-loop testkit')
    expect(missing).toContain('$DSH_PROBE_HOST')
    expect(report.note).toContain('stays authoritative')
  })
})

describe('quiet review probe delivery controls', () => {
  it('selects quiet only after every delivery control passes', () => {
    expect(judgeProbeFacts(controls)).toEqual({ ok: true, outcome: 'quiet' })
  })

  it('keeps parent delivery on a drain wake', () => {
    expect(judgeProbeFacts({ ...controls, drainWake: true })).toEqual({
      ok: true,
      outcome: 'parent',
    })
  })

  it('reports no outcome when the idle parent never wakes', () => {
    const decision = judgeProbeFacts({ ...controls, idleWake: false })
    expect(decision.ok).toBe(false)
    expect(decision.ok ? [] : decision.failures.join('\n')).toContain('idle parent')
  })

  it('reports no outcome when caller delivery creates a catalog row', () => {
    const decision = judgeProbeFacts({
      ...controls,
      callerCatalogLabels: ['delegation:task-review'],
    })
    expect(decision.ok).toBe(false)
    expect(decision.ok ? [] : decision.failures.join('\n')).toContain('caller delivery created')
  })

  it('reports no outcome without exactly one delegation parent row', () => {
    for (const parentCatalogLabels of [[], ['local-child'], ['one', 'two']]) {
      const decision = judgeProbeFacts({ ...controls, parentCatalogLabels })
      expect(decision.ok, JSON.stringify(parentCatalogLabels)).toBe(false)
    }
  })

  it('reports no outcome on an unexpected service notice count', () => {
    expect(judgeProbeFacts({ ...controls, callerServiceNotices: 1 }).ok).toBe(false)
    expect(judgeProbeFacts({ ...controls, parentServiceNotices: 0 }).ok).toBe(false)
  })
})
