import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { defaultSelection, navLabel, updatePlan } from '../src/client/plan.ts'
import { runCheck } from '../src/host/check.ts'
import { INVENTORY } from '../src/host/inventory.generated.ts'
import type { Inventory } from '../src/host/inventory.ts'
import { buildWireRows } from '../src/host/routes.ts'
import { CheckBudget } from '../src/host/sources.ts'
import { fakeFetch, presenceEnvironment } from './host/fixture.ts'

interface AcceptanceFixture {
  readonly checkedAt: string
  readonly runtimes: { readonly dsh: string; readonly node: string }
  readonly rowIds: readonly string[]
  readonly presence: { readonly files: readonly string[]; readonly denied: readonly string[] }
  readonly responses: Readonly<Record<string, unknown>>
}

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/acceptance.json', import.meta.url), 'utf8'),
) as AcceptanceFixture

const inventory: Inventory = {
  ...INVENTORY,
  rows: INVENTORY.rows.filter((row) => fixture.rowIds.includes(row.id)),
}

describe('dated acceptance replay', () => {
  it('replays the injected sources into per-shape states, the count, the selection, and the plan', async () => {
    const network = fakeFetch(fixture.responses)
    const budget = new CheckBudget({
      fetcher: network.fetcher,
      now: () => Date.parse(fixture.checkedAt),
    })
    const checkedAt = new Date(fixture.checkedAt)
    const outcome = await runCheck({
      inventory,
      budget,
      runtimes: fixture.runtimes,
      presence: presenceEnvironment({
        files: fixture.presence.files,
        denied: fixture.presence.denied,
      }),
      now: () => checkedAt,
    })
    const rows = buildWireRows(inventory, outcome)
    const byId = new Map(rows.map((row) => [row.id, row]))
    expect(byId.get('openspec-assets')).toMatchObject({
      shape: 'release',
      state: 'update',
      target: '1.17.0',
    })
    expect(byId.get('huashu-design')).toMatchObject({
      shape: 'commit',
      state: 'update',
      target: 'cccccccccccccccccccccccccccccccccccccccc',
    })
    expect(byId.get('codex-fork')).toMatchObject({
      shape: 'fork',
      state: 'update',
      target: '0.3.0',
    })
    expect(byId.get('pnpm')).toMatchObject({ shape: 'release', state: 'update', target: '11.28.6' })
    expect(byId.get('serena-agent')).toMatchObject({
      shape: 'release',
      state: 'decision',
      target: '2.0.0',
    })
    expect(byId.get('node')).toMatchObject({ shape: 'range', state: 'current', current: '24.18.0' })
    expect(byId.get('hindsight-embed')).toMatchObject({
      shape: 'release',
      state: 'current',
      presence: { state: 'installed' },
    })
    expect(byId.get('uv')).toMatchObject({ shape: 'presence', state: 'installed' })

    const snapshot = {
      checkedAt: outcome.checkedAt,
      lastAttemptAt: outcome.checkedAt,
      lastAttemptFailed: false,
      degraded: outcome.degraded,
      rows,
    }
    expect(navLabel(snapshot)).toBe('Dependencies · 4 updates')

    const selection = defaultSelection(rows)
    expect([...selection].sort()).toEqual([
      'codex-fork',
      'huashu-design',
      'openspec-assets',
      'pnpm',
    ])

    const plan = updatePlan(rows, selection)
    expect(plan.count).toBe(4)
    expect(plan.text).toContain('- OpenSpec assets: 1.15.0 -> 1.17.0')
    expect(plan.text).toContain('Run: pnpm openspec:update --version 1.17.0')
    expect(plan.text).toContain(
      '- huashu-design bundle: 937113133ae446a69ea19d4ceed6cbd2ed3c7735 -> cccccccccccccccccccccccccccccccccccccccc',
    )
    expect(plan.text).toContain('- subagent-codex fork: 0.2.1-rc.3 -> 0.3.0')
    expect(plan.text).toContain('- pnpm: 11.28.5 -> 11.28.6')
    expect(plan.text).toContain('Run: npm install --global pnpm@11.28.6')
    expect(plan.text.indexOf('Machine work')).toBeLessThan(plan.text.indexOf('- pnpm'))
    expect(network.calls).toHaveLength(9)
  })
})
