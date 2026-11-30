import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { defaultSelection, navLabel, updatePlan } from '../src/client/plan.ts'
import type { WireRow } from '../src/client/wire.ts'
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
  /** The replay's frozen baseline: a pin bump must update this fixture too. */
  readonly inventoryPins: Readonly<Record<string, string | null>>
  readonly presence: { readonly files: readonly string[]; readonly denied: readonly string[] }
  readonly planLines: readonly string[]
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
    for (const [id, pinned] of Object.entries(fixture.inventoryPins)) {
      expect(inventory.rows.find((row) => row.id === id)?.pinned ?? null).toBe(pinned)
    }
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
      latest: '1.17.0',
    })
    expect(byId.get('huashu-design')).toMatchObject({
      shape: 'commit',
      state: 'update',
      target: 'cccccccccccccccccccccccccccccccccccccccc',
      latest: 'v2.0.0',
    })
    expect(byId.get('codex-fork')).toMatchObject({
      shape: 'fork',
      state: 'update',
      target: '0.3.0',
      latest: '0.3.0',
    })
    expect(byId.get('pnpm')).toMatchObject({
      shape: 'release',
      state: 'update',
      target: '11.28.6',
      latest: '11.28.6',
    })
    expect(byId.get('serena-agent')).toMatchObject({
      shape: 'release',
      state: 'decision',
      target: null,
      latest: '2.0.0',
    })
    expect(byId.get('node')).toMatchObject({
      shape: 'range',
      state: 'current',
      current: '24.18.0',
      latest: '25.0.0',
    })
    expect(byId.get('hindsight-embed')).toMatchObject({
      shape: 'release',
      state: 'current',
      latest: '1.1.0',
      presence: { state: 'installed' },
    })
    expect(byId.get('uv')).toMatchObject({ shape: 'presence', state: 'installed' })
    const hindsight = inventory.rows.find((entry) => entry.id === 'hindsight-embed')
    expect(hindsight?.update.command).toContain('$ToolVersion')
    expect(hindsight?.update.command).toContain('$ApiVersion')
    expect(hindsight?.owner.field).toContain('$ApiVersion')

    const snapshot = {
      checkedAt: outcome.checkedAt,
      lastAttemptAt: outcome.checkedAt,
      lastAttemptFailed: false,
      degraded: outcome.degraded,
      rows,
      previous: null,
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
    expect(plan.lines.map((line) => line.text)).toEqual(fixture.planLines)
    // The vendored assets row carries the CLI pin edit even though the
    // machine-install row is not selected or present in this fixture.
    expect(selection.has('openspec-cli')).toBe(false)
    expect(plan.text).toContain('Set the `openspec-cli` entry')
    expect(plan.text).toContain('prerequisiteCoverage')
    expect(plan.text).toContain('npm install -g @fission-ai/openspec@1.17.0')
    // The inventory edit precedes the regeneration it makes valid.
    expect(plan.text.indexOf('Set the `openspec-assets` entry')).toBeLessThan(
      plan.text.indexOf('Run `pnpm gen` and `pnpm build`.'),
    )
    expect(plan.text.indexOf('Machine work')).toBeLessThan(plan.text.indexOf('- pnpm'))
    expect(network.calls).toHaveLength(9)
  })

  it('names the codex-fork bundled pin in the Codex CLI recipe', () => {
    const codex = INVENTORY.rows.find((row) => row.id === 'openai-codex')
    const steps = codex?.update.followUp.join('\n') ?? ''
    expect(steps).toContain('codex-fork')
    expect(steps).toContain('`@openai/codex`')
    expect(steps).toContain('{target}')
  })

  it('plans the assets pair and coverage command when only the CLI row is selected', () => {
    const cli = INVENTORY.rows.find((row) => row.id === 'openspec-cli')
    if (cli === undefined) throw new Error('openspec-cli row missing')
    const row: WireRow = {
      id: cli.id,
      name: cli.name,
      group: cli.group,
      shape: cli.shape,
      state: 'update',
      current: '1.15.0',
      target: '1.17.0',
      latest: '1.17.0',
      detail: 'Update.',
      releaseAvailable: true,
      releaseUrl: null,
      presence: null,
      range: cli.range ?? null,
      owner: cli.owner,
      update: cli.update,
      risk: cli.risk,
    }
    const plan = updatePlan([row], new Set(['openspec-cli']))
    expect(plan.text).toContain('Set the `openspec-assets` entry')
    expect(plan.text).toContain('pnpm openspec:update --version 1.17.0')
    expect(plan.text).toContain('prerequisiteCoverage')
    expect(plan.text).toContain('npm install -g @fission-ai/openspec@1.17.0')
    expect(plan.text).toContain('docs/install.md')
  })
})
