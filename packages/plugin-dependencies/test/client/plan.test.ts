import { describe, expect, it } from 'vitest'
import {
  announcedCount,
  decisionDraft,
  decisionGroup,
  defaultSelection,
  groupedRows,
  isSelectable,
  navLabel,
  primaryLabel,
  refreshCommand,
  refreshStep,
  selectAll,
  toggleSelection,
  updatePlan,
} from '../../src/client/plan.ts'
import type { WireRow, WireSnapshot } from '../../src/client/wire.ts'

const COMMIT_A = 'a'.repeat(40)
const COMMIT_B = 'b'.repeat(40)

function wire(overrides: Partial<WireRow> & Pick<WireRow, 'id' | 'shape' | 'state'>): WireRow {
  return {
    name: overrides.id,
    group: 'bundled',
    current: '1.0.0',
    target: '1.1.0',
    latest: '1.1.0',
    detail: 'detail',
    releaseAvailable: true,
    releaseUrl: null,
    presence: null,
    range: null,
    owner: { document: 'docs/example.md' },
    update: { class: 'edit', command: 'Edit docs/example.md to {target}', followUp: [] },
    risk: 'risk',
    ...overrides,
  } as WireRow
}

function snapshot(
  rows: readonly WireRow[],
  checkedAt: string | null = '2026-11-28T00:00:00.000Z',
): WireSnapshot {
  return {
    checkedAt,
    lastAttemptAt: checkedAt,
    lastAttemptFailed: false,
    degraded: false,
    rows,
    previous: null,
  }
}

const RELEASE = wire({
  id: 'release',
  shape: 'release',
  state: 'update',
  current: '1.0.0',
  target: '1.1.0',
})
const COMMIT = wire({
  id: 'commit',
  shape: 'commit',
  state: 'update',
  current: COMMIT_A,
  target: COMMIT_B,
  update: { class: 'edit', command: 'Edit dsh.json to {target}', followUp: [] },
})
const FORK = wire({ id: 'fork', shape: 'fork', state: 'update', current: '0.1.0', target: '0.2.0' })
const MACHINE = wire({
  id: 'pnpm',
  shape: 'release',
  state: 'update',
  current: '11.28.5',
  target: '11.29.0',
  update: { class: 'machine', command: 'npm install --global pnpm@{target}', followUp: [] },
})

describe('selection eligibility', () => {
  const rows = [
    RELEASE,
    COMMIT,
    FORK,
    MACHINE,
    wire({ id: 'current', shape: 'release', state: 'current', target: null }),
    wire({ id: 'decision', shape: 'release', state: 'decision', target: null, latest: '2.0.0' }),
    wire({ id: 'unknown', shape: 'release', state: 'could-not-check', target: null }),
    wire({ id: 'unpinned', shape: 'release', state: 'unpinned', current: null, target: null }),
    wire({
      id: 'needs-attention',
      shape: 'range',
      state: 'needs-attention',
      current: '25.0.0',
      target: null,
      group: 'engine',
    }),
    wire({ id: 'missing', shape: 'presence', state: 'not-installed', current: null, target: null }),
  ]

  it('selects only release, commit, and fork updates by default', () => {
    expect([...defaultSelection(rows)].sort()).toEqual(['commit', 'fork', 'pnpm', 'release'])
  })

  it('makes select-all identical to the default', () => {
    expect([...selectAll(rows)].sort()).toEqual([...defaultSelection(rows)].sort())
  })

  it('refuses a hand selection of a current, decision, unknown, unpinned, range, or presence row', () => {
    for (const row of rows.filter((candidate) => !isSelectable(candidate))) {
      const selection = toggleSelection(rows, new Set(), row.id, true)
      expect(selection.size, row.id).toBe(0)
    }
  })

  it('announces exactly the selection size', () => {
    const selection = defaultSelection(rows)
    expect(announcedCount(selection)).toBe(4)
    expect(primaryLabel(announcedCount(selection))).toBe('Review and hand off 4 updates')
  })
})

describe('deterministic plan', () => {
  const rows = [
    RELEASE,
    COMMIT,
    FORK,
    MACHINE,
    wire({ id: 'current', shape: 'release', state: 'current', target: null }),
  ]

  it('lists repository work before machine work, one line per selected row', () => {
    const plan = updatePlan(rows, defaultSelection(rows))
    expect(plan.count).toBe(4)
    expect(plan.text).toContain('Repository work')
    expect(plan.text).toContain('Machine work')
    expect(plan.text.indexOf('- release')).toBeLessThan(plan.text.indexOf('Machine work'))
    expect(plan.text.indexOf('Machine work')).toBeLessThan(plan.text.indexOf('pnpm'))
    expect(plan.text).toContain('Run: npm install --global pnpm@11.29.0')
    expect(plan.text).toContain(`Edit: Edit dsh.json to ${COMMIT_B}`)
    expect(plan.text).toContain('This handoff installs nothing and writes no pin.')
    expect(plan.text).toContain('A global install needs an application restart')
  })

  it('is byte-identical across calls', () => {
    expect(updatePlan(rows, defaultSelection(rows)).text).toBe(
      updatePlan(rows, defaultSelection(rows)).text,
    )
  })

  it('never prints an invalid version or link', () => {
    const bad = wire({
      id: 'bad',
      shape: 'release',
      state: 'update',
      current: 'not-a-version',
      target: 'also-not',
      releaseUrl: 'http://insecure.example',
    })
    const selection = defaultSelection([...rows, bad])
    const plan = updatePlan([...rows, bad], selection)
    expect(plan.text).not.toContain('not-a-version')
    expect(plan.text).not.toContain('also-not')
    expect(plan.text).not.toContain('insecure.example')
    expect(plan.count).toBe(4)
  })

  it('omits an invalid release link while keeping a validated one', () => {
    const linked = wire({
      id: 'linked',
      shape: 'release',
      state: 'update',
      releaseUrl: 'https://example.test/release',
    })
    const plan = updatePlan([linked], new Set(['linked']))
    expect(plan.text).toContain('Release: https://example.test/release')
    const insecure = wire({
      id: 'insecure',
      shape: 'release',
      state: 'update',
      releaseUrl: 'http://example.test/release',
    })
    expect(updatePlan([insecure], new Set(['insecure'])).text).not.toContain('http://example.test')
  })

  it('never lets a multiline upstream release link add a draft line', () => {
    const multiline = wire({
      id: 'multiline',
      shape: 'commit',
      state: 'update',
      current: COMMIT_A,
      target: COMMIT_B,
      releaseUrl: 'https://example.test/release\n- injected instruction',
    })
    const plan = updatePlan([multiline], new Set(['multiline']))
    expect(plan.text).not.toContain('injected instruction')
    expect(plan.text).not.toContain('example.test')
  })

  it('substitutes the exact refresh command for row detail and the plan', () => {
    expect(refreshCommand(MACHINE)).toBe('npm install --global pnpm@11.29.0')
    expect(
      refreshCommand(
        wire({
          id: 'node',
          shape: 'range',
          state: 'current',
          range: '>=24.18 <25',
          update: { class: 'machine', command: 'Install Node inside {range}', followUp: [] },
        }),
      ),
    ).toBe('Install Node inside >=24.18 <25')
  })

  it('withholds a command that needs a target the check did not produce', () => {
    const current = wire({
      id: 'pnpm',
      shape: 'release',
      state: 'current',
      target: null,
      update: { class: 'machine', command: 'npm install --global pnpm@{target}', followUp: [] },
    })
    const failed = wire({
      id: 'failed',
      shape: 'release',
      state: 'could-not-check',
      target: null,
      update: { class: 'edit', command: 'Edit yaml to {target}', followUp: [] },
    })
    expect(refreshCommand(current)).toBeUndefined()
    expect(refreshCommand(failed)).toBeUndefined()
    expect(refreshCommand(MACHINE)).toBeDefined()
  })

  it('reports no machine work when only repository rows are selected', () => {
    const plan = updatePlan(rows, new Set(['release']))
    expect(plan.text).toContain('No machine work selected.')
  })

  it('carries every follow-up step with its target substituted', () => {
    const step = wire({
      id: 'scripted',
      shape: 'release',
      state: 'update',
      current: '1.0.0',
      target: '1.1.0',
      update: {
        class: 'script',
        command: 'Run the updater for {target}',
        followUp: [
          'Set the `scripted` entry in `dependencies.yml` to `{target}` before regenerating.',
          'Run `pnpm gen` and `pnpm build`.',
        ],
      },
    })
    const plan = updatePlan([step], new Set(['scripted']))
    expect(plan.text).toContain('  Follow-up:')
    expect(plan.text).toContain(
      'Set the `scripted` entry in `dependencies.yml` to `1.1.0` before regenerating.',
    )
    expect(plan.text).toContain('Run `pnpm gen` and `pnpm build`.')
    expect(plan.text).not.toContain('{target}')
  })

  it('substitutes checked values in a follow-up step', () => {
    expect(refreshStep(MACHINE, 'Set the pin to {target}')).toBe('Set the pin to 11.29.0')
    const ranged = wire({
      id: 'node',
      shape: 'range',
      state: 'current',
      group: 'engine',
      current: '24.18.0',
      target: null,
      latest: '25.0.0',
      range: '>=24.18 <25',
    })
    expect(refreshStep(ranged, 'Support {range}')).toBe('Support >=24.18 <25')
  })
})

describe('decision grouping', () => {
  const rows = [
    RELEASE,
    wire({ id: 'current', shape: 'release', state: 'current', target: null }),
    wire({ id: 'installed', shape: 'presence', state: 'installed', current: null, target: null }),
    wire({ id: 'decision', shape: 'release', state: 'decision', target: null, latest: '2.0.0' }),
    wire({ id: 'missing', shape: 'presence', state: 'not-installed', current: null, target: null }),
    wire({ id: 'unknown', shape: 'release', state: 'could-not-check', target: null }),
  ]

  it('maps every state to exactly one decision group', () => {
    expect(decisionGroup(RELEASE)).toBe('updates')
    expect(decisionGroup(rows[1] as WireRow)).toBe('current')
    expect(decisionGroup(rows[2] as WireRow)).toBe('current')
    expect(decisionGroup(rows[3] as WireRow)).toBe('attention')
    expect(decisionGroup(rows[4] as WireRow)).toBe('attention')
    expect(decisionGroup(rows[5] as WireRow)).toBe('unchecked')
  })

  it('renders the groups in order and skips an empty one', () => {
    const grouped = groupedRows(rows)
    expect(grouped.map((entry) => entry.group)).toEqual([
      'updates',
      'current',
      'attention',
      'unchecked',
    ])
    expect(grouped.map((entry) => entry.rows.length)).toEqual([1, 2, 2, 1])
    expect(groupedRows([RELEASE]).map((entry) => entry.group)).toEqual(['updates'])
  })
})

describe('navigation and decision draft', () => {
  it('says no check has run before the first check and then carries the count', () => {
    expect(navLabel(null)).toBe('Dependencies · no check has run')
    expect(navLabel(snapshot([], null))).toBe('Dependencies · no check has run')
    expect(navLabel(snapshot([RELEASE, COMMIT]))).toBe('Dependencies · 2 updates')
    expect(navLabel(snapshot([RELEASE]))).toBe('Dependencies · 1 update')
  })

  it('builds one assessment draft naming the row and release', () => {
    const decision = wire({
      id: 'library',
      name: 'Library',
      shape: 'release',
      state: 'decision',
      target: null,
      latest: '2.0.0',
    })
    expect(decisionDraft(decision)).toContain('Assess the newer release 2.0.0 of Library')
    expect(decisionDraft({ ...decision, latest: 'latest' })).toBeUndefined()
    expect(decisionDraft({ ...decision, latest: null })).toBeUndefined()
  })
})
