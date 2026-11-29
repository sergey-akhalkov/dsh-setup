import { describe, expect, it } from 'vitest'
import { runCheck } from '../../src/host/check.ts'
import type { InventoryRow } from '../../src/host/inventory.ts'
import { CheckBudget } from '../../src/host/sources.ts'
import {
  failingFetch,
  fakeFetch,
  inventory,
  presenceEnvironment,
  type Responses,
  row,
} from './fixture.ts'

const NOW = new Date('2026-11-28T12:00:00.000Z')
const PIN = 'a'.repeat(40)
const COMMIT = 'b'.repeat(40)
const ANNOTATED = 'c'.repeat(40)
const RUNNERS = { dsh: '0.2.2-rc.2', node: '24.18.0' }

async function check(
  rows: readonly InventoryRow[],
  responses: Responses | { readonly __fail: true },
  options: { runtimes?: Partial<typeof RUNNERS>; totalMs?: number; perRequestMs?: number } = {},
) {
  const network = '__fail' in responses ? failingFetch() : fakeFetch(responses)
  const budget = new CheckBudget({
    fetcher: network.fetcher,
    totalMs: options.totalMs ?? 5_000,
    perRequestMs: options.perRequestMs ?? 1_000,
    now: () => NOW.getTime(),
  })
  const outcome = await runCheck({
    inventory: inventory(rows),
    budget,
    runtimes: { ...RUNNERS, ...options.runtimes },
    presence: presenceEnvironment({}),
    now: () => NOW,
  })
  return { outcome, calls: network.calls }
}

function resultFor(outcome: Awaited<ReturnType<typeof runCheck>>, id: string) {
  const found = outcome.rows.find((row) => row.id === id)
  if (found === undefined) throw new Error(`row ${id} missing`)
  return found
}

const GITHUB_RELEASES = 'https://api.github.com/repos/o/r/releases?per_page=100'

const library: InventoryRow = row({
  id: 'library',
  shape: 'release',
  pinned: '1.15.0',
  source: { kind: 'github', repository: 'o/r' },
})

describe('release rows', () => {
  it('updates to the newest admissible release inside the declared range', async () => {
    const { outcome, calls } = await check([library], {
      [GITHUB_RELEASES]: [
        { tag_name: 'v1.16.0', html_url: 'https://github.com/o/r/releases/tag/v1.16.0' },
      ],
    })
    const result = resultFor(outcome, 'library')
    expect(result.state).toBe('update')
    expect(result.target).toBe('1.16.0')
    expect(calls).toHaveLength(1)
  })

  it('requires a decision when every newer release is outside the range', async () => {
    const scoped = row({
      id: 'scoped',
      shape: 'release',
      pinned: '3.18.6',
      range: '~3.18.5',
      source: { kind: 'npm', package: '@deepseek-ai/schemastery' },
    })
    const { outcome, calls } = await check([scoped], {
      'https://registry.npmjs.org/@deepseek-ai%2Fschemastery': {
        versions: { '3.18.6': {}, '3.19.0': {} },
      },
    })
    const result = resultFor(outcome, 'scoped')
    expect(result.state).toBe('decision')
    expect(result.target).toBe('3.19.0')
    expect(calls).toHaveLength(1)
  })

  it('reports both together with update precedence and names the outside release', async () => {
    const { outcome } = await check([library], {
      [GITHUB_RELEASES]: [
        { tag_name: 'v1.16.0', html_url: 'https://github.com/o/r/releases/tag/v1.16.0' },
        { tag_name: 'v2.0.0', html_url: 'https://github.com/o/r/releases/tag/v2.0.0' },
      ],
    })
    const result = resultFor(outcome, 'library')
    expect(result.state).toBe('update')
    expect(result.target).toBe('1.16.0')
    expect(result.detail).toContain('2.0.0')
    expect(result.detail).toContain('decision')
  })

  it('stops offering an update once the resolved patch is inside the window', async () => {
    const scoped = row({
      id: 'scoped',
      shape: 'release',
      pinned: '3.18.6',
      range: '~3.18.5',
      source: { kind: 'npm', package: '@deepseek-ai/schemastery' },
    })
    const { outcome } = await check([scoped], {
      'https://registry.npmjs.org/@deepseek-ai%2Fschemastery': {
        versions: { '3.18.6': {} },
      },
    })
    expect(resultFor(outcome, 'scoped').state).toBe('current')
  })

  it('reports current when upstream is not newer', async () => {
    const { outcome } = await check([library], {
      [GITHUB_RELEASES]: [
        { tag_name: 'v1.15.0', html_url: 'https://github.com/o/r/releases/tag/v1.15.0' },
      ],
    })
    expect(resultFor(outcome, 'library').state).toBe('current')
  })
})

describe('commit rows', () => {
  const design = row({
    id: 'design',
    shape: 'commit',
    pinned: PIN,
    source: { kind: 'github', repository: 'o/r' },
  })
  const ref = `https://api.github.com/repos/o/r/git/ref/tags/v2.0.0`
  const compare = `https://api.github.com/repos/o/r/compare/${PIN}...${COMMIT}`

  it('completes an annotated tag in four requests and reports a strict descendant', async () => {
    const { outcome, calls } = await check([design], {
      [GITHUB_RELEASES]: [
        { tag_name: 'v2.0.0', html_url: 'https://github.com/o/r/releases/tag/v2.0.0' },
      ],
      [ref]: { object: { type: 'tag', sha: ANNOTATED } },
      [`https://api.github.com/repos/o/r/git/tags/${ANNOTATED}`]: {
        object: { type: 'commit', sha: COMMIT },
      },
      [compare]: { status: 'ahead' },
    })
    const result = resultFor(outcome, 'design')
    expect(result.state).toBe('update')
    expect(result.target).toBe(COMMIT)
    expect(result.tag).toBe('v2.0.0')
    expect(calls).toHaveLength(4)
  })

  it('completes a lightweight tag in three requests', async () => {
    const { outcome, calls } = await check([design], {
      [GITHUB_RELEASES]: [
        { tag_name: 'v2.0.0', html_url: 'https://github.com/o/r/releases/tag/v2.0.0' },
      ],
      [ref]: { object: { type: 'commit', sha: COMMIT } },
      [compare]: { status: 'ahead' },
    })
    expect(resultFor(outcome, 'design').state).toBe('update')
    expect(calls).toHaveLength(3)
  })

  it('keeps current when the pin is the descendant of the tag commit', async () => {
    const { outcome } = await check([design], {
      [GITHUB_RELEASES]: [
        { tag_name: 'v2.0.0', html_url: 'https://github.com/o/r/releases/tag/v2.0.0' },
      ],
      [ref]: { object: { type: 'commit', sha: COMMIT } },
      [compare]: { status: 'behind' },
    })
    expect(resultFor(outcome, 'design').state).toBe('current')
  })

  it('keeps current when the pin is the tag commit', async () => {
    const { outcome } = await check([design], {
      [GITHUB_RELEASES]: [
        { tag_name: 'v2.0.0', html_url: 'https://github.com/o/r/releases/tag/v2.0.0' },
      ],
      [ref]: { object: { type: 'commit', sha: COMMIT } },
      [compare]: { status: 'identical' },
    })
    expect(resultFor(outcome, 'design').state).toBe('current')
  })

  it('reports a decision for a confirmed divergence', async () => {
    const { outcome } = await check([design], {
      [GITHUB_RELEASES]: [
        { tag_name: 'v2.0.0', html_url: 'https://github.com/o/r/releases/tag/v2.0.0' },
      ],
      [ref]: { object: { type: 'commit', sha: COMMIT } },
      [compare]: { status: 'diverged' },
    })
    const result = resultFor(outcome, 'design')
    expect(result.state).toBe('decision')
    expect(result.detail).toContain('v2.0.0')
  })

  it('reports could not check for an incomplete comparison', async () => {
    const { outcome } = await check([design], {
      [GITHUB_RELEASES]: [
        { tag_name: 'v2.0.0', html_url: 'https://github.com/o/r/releases/tag/v2.0.0' },
      ],
      [ref]: { object: { type: 'commit', sha: COMMIT } },
      [compare]: new Response('busy', { status: 503 }),
    })
    expect(resultFor(outcome, 'design').state).toBe('could-not-check')
  })

  it('never follows a redirect', async () => {
    const { outcome, calls } = await check([design], {
      [GITHUB_RELEASES]: new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example/releases' },
      }),
    })
    expect(resultFor(outcome, 'design').state).toBe('could-not-check')
    expect(calls.map((call) => call.url)).toEqual([GITHUB_RELEASES])
    expect(calls.some((call) => call.url.includes('evil.example'))).toBe(false)
  })

  it('reports a rate-limited source as could not check', async () => {
    const { outcome } = await check([design], {
      [GITHUB_RELEASES]: new Response('rate limited', { status: 403 }),
    })
    const result = resultFor(outcome, 'design')
    expect(result.state).toBe('could-not-check')
    expect(result.detail).toContain('rate-limited')
  })
})

describe('fork rows', () => {
  const fork = row({
    id: 'fork',
    shape: 'fork',
    pinned: '0.2.1-rc.3',
    source: { kind: 'npm', package: '@deepseek-ai/dsh-subagent-codex' },
    fork: {
      upstream: '@deepseek-ai/dsh-subagent-codex',
      notice: 'packages/plugin-codex-subagent/NOTICE',
      bundled: [{ package: '@openai/codex', version: '0.170.0' }],
    },
  })
  const npmUrl = 'https://registry.npmjs.org/@deepseek-ai%2Fdsh-subagent-codex'

  it('offers a rebase only when upstream is strictly newer', async () => {
    const { outcome, calls } = await check([fork], {
      [npmUrl]: { versions: { '0.2.1-rc.3': {}, '0.3.0': {} } },
    })
    const result = resultFor(outcome, 'fork')
    expect(result.state).toBe('update')
    expect(result.target).toBe('0.3.0')
    expect(calls).toHaveLength(1)
  })

  it('reports current when upstream equals the fork version', async () => {
    const { outcome } = await check([fork], {
      [npmUrl]: { versions: { '0.2.1-rc.3': {} } },
    })
    expect(resultFor(outcome, 'fork').state).toBe('current')
  })

  it('reports current and says the fork is ahead when upstream is older', async () => {
    const { outcome } = await check([fork], {
      [npmUrl]: { versions: { '0.2.0': {} } },
    })
    const result = resultFor(outcome, 'fork')
    expect(result.state).toBe('current')
    expect(result.detail).toContain('ahead')
  })
})

describe('range rows', () => {
  const NODE_INDEX = 'https://nodejs.org/dist/index.json'
  const nodeRow = row({
    id: 'node',
    shape: 'range',
    runtime: 'node',
    range: '>=24.18.0 <25',
    source: { kind: 'nodejs' },
  })

  it('reports needs attention at the exact ceiling, including 25.0.0', async () => {
    const { outcome, calls } = await check(
      [nodeRow],
      {
        [NODE_INDEX]: [{ version: 'v25.0.0' }, { version: 'v24.18.0' }],
      },
      { runtimes: { node: '25.0.0' } },
    )
    const result = resultFor(outcome, 'node')
    expect(result.state).toBe('needs-attention')
    expect(result.releaseAvailable).toBe(true)
    expect(calls).toHaveLength(1)
  })

  it('returns to current when the runtime moves back inside the window', async () => {
    const inside = await check(
      [nodeRow],
      {
        [NODE_INDEX]: [{ version: 'v24.18.0' }, { version: 'v24.7.0' }],
      },
      { runtimes: { node: '24.18.0' } },
    )
    expect(resultFor(inside.outcome, 'node').state).toBe('current')
  })

  it('treats a prerelease of the ceiling as outside the window', async () => {
    const { outcome } = await check(
      [nodeRow],
      {
        [NODE_INDEX]: [{ version: 'v25.0.0-rc.1' }],
      },
      { runtimes: { node: '25.0.0-rc.1' } },
    )
    expect(resultFor(outcome, 'node').state).toBe('needs-attention')
  })

  it('admits a prerelease below a ceiling only in include mode', async () => {
    const engine = row({
      id: 'engine',
      shape: 'range',
      runtime: 'dsh',
      range: '>=0.2.2-rc.2 <0.3.0',
      includePrerelease: true,
      source: { kind: 'github', repository: 'o/r' },
    })
    const { outcome } = await check(
      [engine],
      {
        [GITHUB_RELEASES]: [
          { tag_name: 'v0.3.0-rc.1', html_url: 'https://github.com/o/r/releases/tag/v0.3.0-rc.1' },
        ],
      },
      { runtimes: { dsh: '0.3.0-rc.1' } },
    )
    expect(resultFor(outcome, 'engine').state).toBe('current')
  })

  it('keeps the local state when the release source is unreachable', async () => {
    const { outcome, calls } = await check(
      [nodeRow],
      { __fail: true },
      { runtimes: { node: '24.18.0' } },
    )
    const result = resultFor(outcome, 'node')
    expect(result.state).toBe('current')
    expect(result.releaseAvailable).toBe(false)
    expect(result.detail).toContain('unavailable')
    expect(calls).toHaveLength(1)
  })

  it('reports could not check when the running runtime cannot be read', async () => {
    const { outcome } = await check([nodeRow], { [NODE_INDEX]: [] }, { runtimes: { node: '' } })
    expect(resultFor(outcome, 'node').state).toBe('could-not-check')
  })
})

describe('request and time budgets', () => {
  it('reports an unresolved row as could not check at the deadline', async () => {
    const never: Responses = {
      [GITHUB_RELEASES]: () => new Promise<Response>(() => {}),
    }
    const { outcome } = await check([library], never, { totalMs: 25, perRequestMs: 1_000 })
    expect(resultFor(outcome, 'library').state).toBe('could-not-check')
  })

  it('caps a commit row at four requests', async () => {
    const design = row({
      id: 'design',
      shape: 'commit',
      pinned: PIN,
      source: { kind: 'github', repository: 'o/r' },
    })
    const ref = 'https://api.github.com/repos/o/r/git/ref/tags/v2.0.0'
    const compare = `https://api.github.com/repos/o/r/compare/${PIN}...${COMMIT}`
    const { calls } = await check([design], {
      [GITHUB_RELEASES]: [
        { tag_name: 'v2.0.0', html_url: 'https://github.com/o/r/releases/tag/v2.0.0' },
      ],
      [ref]: new Response(null, { status: 302, headers: { location: 'https://evil.example' } }),
      [compare]: { status: 'ahead' },
    })
    expect(calls.length).toBeLessThanOrEqual(4)
  })
})
