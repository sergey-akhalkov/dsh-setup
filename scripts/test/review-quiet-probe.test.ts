import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The quiet-display probe harness must never fake a real-runtime result: with
 * no agent-loop testkit or host factory it reports the recorded outcome and the
 * exact missing pieces, and exits 2. The recorded probe is not edited.
 */

const repoRoot = join(import.meta.dirname, '..', '..')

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
