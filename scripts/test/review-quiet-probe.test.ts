import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  callerFailures,
  deliveryFailures,
  drainOutcome,
  type ProbeHost,
  runProbe,
} from '../lib/review-quiet-probe.ts'

/**
 * The quiet-display probe harness must never fake a real-runtime result: with
 * no agent-loop testkit or host factory it reports the recorded outcome and the
 * exact missing pieces, and exits 2. The recorded probe is not edited.
 */

const repoRoot = join(import.meta.dirname, '..', '..')

/**
 * A fake host whose catalog read returns the SAME live array on every call and
 * appends to it on an activation, the aliasing shape the real service can have.
 */
function fakeHost(options: {
  readonly rule?: string
  readonly callerRow?: string
  readonly callerNotice?: number
  readonly callerChildId?: string
  readonly callerResult?: string
  readonly parentRows?: readonly string[]
  readonly parentNotice?: number
  readonly idleWake?: boolean
  readonly idleNotice?: boolean
  readonly drainWake?: boolean
  readonly drainThrows?: boolean
  readonly drainMissing?: boolean
}): ProbeHost & { readonly drainCalls: number } {
  const labels = ['existing-child']
  let notices = 0
  let drainCalls = 0
  return {
    version: '0.2.2-rc.5',
    rule: options.rule ?? 'task-review',
    expectedResult: 'completed',
    catalog: () => labels,
    notices: () => notices,
    async start(delivery) {
      if (delivery === 'caller') {
        if (options.callerRow !== undefined) labels.push(options.callerRow)
        notices += options.callerNotice ?? 0
        return {
          childId: options.callerChildId ?? 'caller-child',
          stopReason: options.callerResult ?? 'completed',
        }
      }
      for (const label of options.parentRows ?? ['delegation:task-review']) labels.push(label)
      notices += options.parentNotice ?? 1
      return { childId: 'parent-child', stopReason: 'completed' }
    },
    async forwardToIdleParent() {
      return { woke: options.idleWake ?? true, noticed: options.idleNotice ?? true }
    },
    async drainDuringPending() {
      drainCalls += 1
      if (options.drainThrows === true) throw new Error('drain exploded')
      if (options.drainMissing === true) return undefined as unknown as boolean
      return options.drainWake ?? false
    },
    get drainCalls() {
      return drainCalls
    },
  }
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

describe('quiet review probe staged run', () => {
  it('selects quiet after the caller silence, exact delegation row, notice, and idle wake', async () => {
    const host = fakeHost({})
    const run = await runProbe(host)
    expect(run.failures).toEqual([])
    expect(run.stage).toBe('done')
    expect(run.outcome).toBe('quiet')
    expect(run.callerCatalogLabels).toEqual([])
    expect(run.parentCatalogLabels).toEqual(['delegation:task-review'])
    expect(host.drainCalls).toBe(1)
  })

  it('keeps parent delivery on a drain wake', async () => {
    const run = await runProbe(fakeHost({ drainWake: true }))
    expect(run.failures).toEqual([])
    expect(run.outcome).toBe('parent')
  })

  it('stops before the parent start when caller delivery creates a catalog row', async () => {
    const run = await runProbe(fakeHost({ callerRow: 'delegation:task-review', drainThrows: true }))
    expect(run.stage).toBe('caller')
    expect(run.failures.join('\n')).toContain('caller delivery created')
    expect(run.parent).toBeUndefined()
  })

  it('stops on an empty caller child id or a failed caller result', async () => {
    const empty = await runProbe(fakeHost({ callerChildId: '  ' }))
    expect(empty.stage).toBe('caller')
    expect(empty.failures.join('\n')).toContain('empty child id')
    const failed = await runProbe(fakeHost({ callerResult: 'error' }))
    expect(failed.stage).toBe('caller')
    expect(failed.failures.join('\n')).toContain('expected "completed"')
  })

  it('does not observe the drain when the idle parent never wakes', async () => {
    const host = fakeHost({ idleWake: false, drainThrows: true })
    const run = await runProbe(host)
    expect(run.stage).toBe('parent')
    expect(run.failures.join('\n')).toContain('idle parent')
    expect(host.drainCalls).toBe(0)
  })

  it('does not observe the drain when the idle turn starts without the notice', async () => {
    const host = fakeHost({ idleNotice: false, drainThrows: true })
    const run = await runProbe(host)
    expect(run.stage).toBe('parent')
    expect(run.failures.join('\n')).toContain('without the forwarded settlement notice')
    expect(host.drainCalls).toBe(0)
  })

  it('refuses a parent row for a different rule', async () => {
    const run = await runProbe(fakeHost({ parentRows: ['delegation:spec-review'] }))
    expect(run.stage).toBe('parent')
    expect(run.failures.join('\n')).toContain('expected "delegation:task-review"')
  })

  it('refuses empty delegation rules and unexpected row or notice counts', () => {
    const base = {
      rule: 'task-review',
      parentCatalogLabels: ['delegation:task-review'],
      parentServiceNotices: 1,
      idleWake: true,
      idleNotice: true,
    }
    expect(deliveryFailures(base)).toEqual([])
    expect(
      deliveryFailures({ ...base, parentCatalogLabels: ['delegation:'] }).join('\n'),
    ).toContain('expected "delegation:task-review"')
    expect(
      deliveryFailures({ ...base, parentCatalogLabels: ['local-child'] }).join('\n'),
    ).toContain('expected "delegation:task-review"')
    expect(deliveryFailures({ ...base, parentServiceNotices: 0 }).join('\n')).toContain(
      'expected exactly one',
    )
    expect(
      callerFailures(
        { childId: 'child', stopReason: 'completed' },
        { callerCatalogLabels: [], callerServiceNotices: 1, expectedResult: 'completed' },
      ).join('\n'),
    ).toContain('the engine must own the notice')
  })

  it('refuses a missing drain observation', async () => {
    const run = await runProbe(fakeHost({ drainMissing: true }))
    expect(run.stage).toBe('parent')
    expect(run.outcome).toBeUndefined()
    expect(run.failures.join('\\\\n')).toContain('drain observation')
  })

  it('requires boolean idle evidence', () => {
    const base = {
      rule: 'task-review',
      parentCatalogLabels: ['delegation:task-review'],
      parentServiceNotices: 1,
      idleWake: true,
      idleNotice: true,
    }
    expect(
      deliveryFailures({ ...base, idleWake: 'false' as unknown as boolean }).join('\n'),
    ).toContain('idle parent')
    expect(deliveryFailures({ ...base, idleNotice: 0 as unknown as boolean }).join('\n')).toContain(
      'forwarded settlement notice',
    )
    expect(deliveryFailures(base)).toEqual([])
  })

  it('selects parent only on a drain wake', () => {
    expect(drainOutcome(false)).toBe('quiet')
    expect(drainOutcome(true)).toBe('parent')
  })
})
