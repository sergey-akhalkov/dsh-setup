import { describe, expect, it } from 'vitest'
import { decodeSnapshot } from '../../src/client/wire.ts'
import { runCheck } from '../../src/host/check.ts'
import type { InventoryRow } from '../../src/host/inventory.ts'
import { buildWireRows } from '../../src/host/routes.ts'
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
    expect(result.target).toBeNull()
    expect(result.latest).toBe('3.19.0')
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
    expect(result.latest).toBe('2.0.0')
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

  it('treats a response with no usable version as a source failure', async () => {
    const npmRow = row({ id: 'npm-row', shape: 'release', pinned: '1.0.0' })
    const { outcome } = await check([npmRow], {
      'https://registry.npmjs.org/npm-row': { versions: { 'not-a-version': {} } },
    })
    const result = resultFor(outcome, 'npm-row')
    expect(result.state).toBe('could-not-check')
    expect(result.releaseAvailable).toBe(false)
  })

  it('refuses an incomplete GitHub release list instead of reversing precedence', async () => {
    const { outcome } = await check([library], {
      [GITHUB_RELEASES]: new Response(
        JSON.stringify([
          { tag_name: 'v2.0.0', html_url: 'https://github.com/o/r/releases/tag/v2.0.0' },
        ]),
        {
          headers: {
            link: '<https://api.github.com/repos/o/r/releases?per_page=100&page=2>; rel="next"',
          },
        },
      ),
    })
    const result = resultFor(outcome, 'library')
    expect(result.state).toBe('could-not-check')
    expect(result.detail).toContain('more pages')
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
    expect(result.target).toBeNull()
    expect(result.latest).toBe('v2.0.0')
    expect(result.detail).toContain('v2.0.0')
  })

  it('reports could not check for an incomplete comparison but keeps the observed tag', async () => {
    const { outcome } = await check([design], {
      [GITHUB_RELEASES]: [
        { tag_name: 'v2.0.0', html_url: 'https://github.com/o/r/releases/tag/v2.0.0' },
      ],
      [ref]: { object: { type: 'commit', sha: COMMIT } },
      [compare]: new Response('busy', { status: 503 }),
    })
    const result = resultFor(outcome, 'design')
    expect(result.state).toBe('could-not-check')
    expect(result.target).toBeNull()
    expect(result.latest).toBe('v2.0.0')
  })

  it('keeps the observed tag when the tag object cannot be resolved', async () => {
    const { outcome } = await check([design], {
      [GITHUB_RELEASES]: [
        { tag_name: 'v3.1.0', html_url: 'https://github.com/o/r/releases/tag/v3.1.0' },
      ],
      'https://api.github.com/repos/o/r/git/ref/tags/v3.1.0': new Response('busy', {
        status: 503,
      }),
    })
    const result = resultFor(outcome, 'design')
    expect(result.state).toBe('could-not-check')
    expect(result.latest).toBe('v3.1.0')
    expect(result.target).toBeNull()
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
    expect(calls.every((call) => call.init.redirect === 'manual')).toBe(true)
  })

  it('reports a rate-limited source as could not check', async () => {
    const { outcome } = await check([design], {
      [GITHUB_RELEASES]: new Response('rate limited', { status: 403 }),
    })
    const result = resultFor(outcome, 'design')
    expect(result.state).toBe('could-not-check')
    expect(result.detail).toContain('rate-limited')
  })

  it('refuses a tag ref that does not name a full commit object', async () => {
    const { outcome, calls } = await check([design], {
      [GITHUB_RELEASES]: [
        { tag_name: 'v2.0.0', html_url: 'https://github.com/o/r/releases/tag/v2.0.0' },
      ],
      [ref]: { object: { type: 'commit', sha: 'main' } },
    })
    expect(resultFor(outcome, 'design').state).toBe('could-not-check')
    expect(calls.map((call) => call.url)).toEqual([GITHUB_RELEASES, ref])
  })

  it('resolves a non-semver release tag for a commit row', async () => {
    const tag = 'release-2026-11'
    const { outcome, calls } = await check([design], {
      [GITHUB_RELEASES]: [{ tag_name: tag, html_url: 'https://github.com/o/r/releases/tag/x' }],
      [`https://api.github.com/repos/o/r/git/ref/tags/${tag}`]: {
        object: { type: 'commit', sha: COMMIT },
      },
      [compare]: { status: 'ahead' },
    })
    const result = resultFor(outcome, 'design')
    expect(result.state).toBe('update')
    expect(result.tag).toBe(tag)
    expect(calls).toHaveLength(3)
  })

  it('compares the newest published tag even when its version is lower', async () => {
    const { outcome } = await check([design], {
      [GITHUB_RELEASES]: [
        { tag_name: 'v1.0.0', html_url: 'https://github.com/o/r/releases/tag/v1.0.0' },
        { tag_name: 'v9.0.0', html_url: 'https://github.com/o/r/releases/tag/v9.0.0' },
      ],
      'https://api.github.com/repos/o/r/git/ref/tags/v1.0.0': {
        object: { type: 'commit', sha: COMMIT },
      },
      [`https://api.github.com/repos/o/r/compare/${PIN}...${COMMIT}`]: { status: 'ahead' },
    })
    const result = resultFor(outcome, 'design')
    expect(result.state).toBe('update')
    expect(result.tag).toBe('v1.0.0')
  })

  it('resolves the newest published tag even when it contains a plus', async () => {
    const tag = 'v1.0.0+build.1'
    const { outcome, calls } = await check([design], {
      [GITHUB_RELEASES]: [
        { tag_name: tag, html_url: 'https://github.com/o/r/releases/tag/v1.0.0%2Bbuild.1' },
        { tag_name: 'v0.8.0', html_url: 'https://github.com/o/r/releases/tag/v0.8.0' },
      ],
      'https://api.github.com/repos/o/r/git/ref/tags/v1.0.0%2Bbuild.1': {
        object: { type: 'commit', sha: COMMIT },
      },
      [`https://api.github.com/repos/o/r/compare/${PIN}...${COMMIT}`]: { status: 'ahead' },
    })
    const result = resultFor(outcome, 'design')
    expect(result.state).toBe('update')
    expect(result.tag).toBe(tag)
    expect(calls.map((call) => call.url)).not.toContain(
      'https://api.github.com/repos/o/r/git/ref/tags/v0.8.0',
    )
  })

  it('keeps a slash-containing diverged tag decodable with a healthy row', async () => {
    const healthy = row({
      id: 'healthy',
      shape: 'release',
      pinned: '1.0.0',
      source: { kind: 'npm', package: 'healthy' },
    })
    const { outcome } = await check([design, healthy], {
      [GITHUB_RELEASES]: [{ tag_name: 'release/november' }],
      'https://api.github.com/repos/o/r/git/ref/tags/release%2Fnovember': {
        object: { type: 'commit', sha: COMMIT },
      },
      [`https://api.github.com/repos/o/r/compare/${PIN}...${COMMIT}`]: { status: 'diverged' },
      'https://registry.npmjs.org/healthy': { versions: { '1.0.0': {}, '1.1.0': {} } },
    })
    const rows = buildWireRows(inventory([design, healthy]), outcome)
    const decoded = decodeSnapshot({
      checkedAt: outcome.checkedAt,
      lastAttemptAt: outcome.checkedAt,
      lastAttemptFailed: false,
      degraded: false,
      rows,
      previous: null,
    })
    expect(decoded?.rows).toHaveLength(2)
    expect(decoded?.rows.find((entry) => entry.id === 'design')?.target).toBeNull()
    expect(decoded?.rows.find((entry) => entry.id === 'design')?.latest).toBe('release/november')
    expect(decoded?.rows.find((entry) => entry.id === 'healthy')?.state).toBe('update')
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
    expect(result.latest).toBe('0.2.0')
    expect(result.target).toBeNull()
    expect(result.detail).toContain('ahead')
  })

  it('treats unusable upstream metadata as a source failure', async () => {
    const { outcome } = await check([fork], { [npmUrl]: { versions: { bad: {} } } })
    expect(resultFor(outcome, 'fork').state).toBe('could-not-check')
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

  it('marks release information unavailable when no version is usable', async () => {
    const { outcome } = await check(
      [nodeRow],
      { [NODE_INDEX]: [{ version: 'nope' }] },
      { runtimes: { node: '24.18.0' } },
    )
    const result = resultFor(outcome, 'node')
    expect(result.state).toBe('current')
    expect(result.releaseAvailable).toBe(false)
    expect(result.detail).toContain('unavailable')
  })

  it('reports needs attention below the floor and returns to current with the same bundle', async () => {
    const below = await check([nodeRow], { __fail: true }, { runtimes: { node: '24.17.0' } })
    const low = resultFor(below.outcome, 'node')
    expect(low.state).toBe('needs-attention')
    expect(low.releaseAvailable).toBe(false)
    const inside = await check([nodeRow], { __fail: true }, { runtimes: { node: '24.18.0' } })
    expect(resultFor(inside.outcome, 'node').state).toBe('current')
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

  it('keeps the request timeout active through a stalled response body', async () => {
    const stalled = (): Response => new Response(new ReadableStream({ start() {} }))
    const rows = Array.from({ length: 6 }, (_, index) =>
      row({
        id: `library-${String(index)}`,
        shape: 'release',
        pinned: '1.0.0',
        source: { kind: 'npm', package: `library-${String(index)}` },
      }),
    )
    const responses: Record<string, () => Response> = {}
    for (const entry of rows) {
      if (entry.source.kind === 'npm') {
        responses[`https://registry.npmjs.org/${entry.source.package}`] = stalled
      }
    }
    const { outcome } = await check(rows, responses, { totalMs: 200, perRequestMs: 25 })
    expect(outcome.rows.every((entry) => entry.state === 'could-not-check')).toBe(true)
    expect(outcome.rows.every((entry) => entry.releaseAvailable === false)).toBe(true)
  })

  it('cancels unread error and redirect bodies before releasing the slot', async () => {
    let open = 0
    let peak = 0
    const streaming = (status: number) => (): Response =>
      new Response(
        new ReadableStream({
          start() {
            open += 1
            peak = Math.max(peak, open)
          },
          cancel() {
            open -= 1
          },
          pull() {
            return new Promise(() => {})
          },
        }),
        { status },
      )
    const rows = Array.from({ length: 6 }, (_, index) =>
      row({
        id: `error-row-${String(index)}`,
        shape: 'release',
        pinned: '1.0.0',
        source: { kind: 'npm', package: `error-row-${String(index)}` },
      }),
    )
    const redirectRow = row({
      id: 'redirect-row',
      shape: 'release',
      pinned: '1.0.0',
      source: { kind: 'npm', package: 'redirect-row' },
    })
    const responses: Record<string, () => Response> = {
      'https://registry.npmjs.org/redirect-row': streaming(302),
    }
    for (const entry of rows) {
      if (entry.source.kind === 'npm') {
        responses[`https://registry.npmjs.org/${entry.source.package}`] = streaming(503)
      }
    }
    const { outcome } = await check([...rows, redirectRow], responses)
    expect(outcome.rows.every((entry) => entry.state === 'could-not-check')).toBe(true)
    expect(peak).toBeLessThanOrEqual(4)
    expect(open).toBe(0)
  })

  it('preserves a locally decided range when its release read reaches the deadline', async () => {
    const stalled = (): Response => new Response(new ReadableStream({ start() {} }))
    const slow = Array.from({ length: 12 }, (_, index) =>
      row({
        id: `slow-${String(index)}`,
        shape: 'release',
        pinned: '1.0.0',
        source: { kind: 'npm', package: `slow-${String(index)}` },
      }),
    )
    const nodeRow = row({
      id: 'node',
      shape: 'range',
      runtime: 'node',
      range: '>=24.18.0 <25',
      source: { kind: 'nodejs' },
    })
    const responses: Record<string, () => Response> = {
      'https://nodejs.org/dist/index.json': stalled,
    }
    for (const entry of slow) {
      if (entry.source.kind === 'npm') {
        responses[`https://registry.npmjs.org/${entry.source.package}`] = stalled
      }
    }
    const { outcome } = await check([...slow, nodeRow], responses, {
      totalMs: 40,
      perRequestMs: 1_000,
      runtimes: { node: '25.0.0' },
    })
    const result = resultFor(outcome, 'node')
    expect(result.state).toBe('needs-attention')
    expect(result.current).toBe('25.0.0')
    expect(result.releaseAvailable).toBe(false)
    expect(result.detail).toContain('unavailable')
  })

  it('starts no further filesystem probe while the first one is pending', async () => {
    let probes = 0
    const uv = row({
      id: 'uv',
      shape: 'presence',
      source: { kind: 'github', repository: 'o/uv' },
      presence: { command: 'uv', locations: ['path', 'home-bin'] },
    })
    const budget = new CheckBudget({
      fetcher: failingFetch().fetcher,
      totalMs: 25,
      perRequestMs: 1_000,
    })
    const outcome = await runCheck({
      inventory: inventory([uv]),
      budget,
      runtimes: RUNNERS,
      presence: {
        platform: 'win32',
        env: { PATH: 'a;b;c', PATHEXT: '.EXE' },
        home: 'home',
        stat() {
          probes += 1
          return new Promise(() => {})
        },
      },
      now: () => NOW,
    })
    expect(resultFor(outcome, 'uv').state).toBe('could-not-check')
    await new Promise((resolve) => {
      setTimeout(resolve, 80)
    })
    expect(probes).toBe(1)
  })

  it('keeps a completed version result while the presence lookup stalls', async () => {
    const library = row({
      id: 'library',
      shape: 'release',
      pinned: '1.0.0',
      source: { kind: 'npm', package: 'library' },
      presence: { command: 'library', locations: ['path'] },
    })
    const uv = row({
      id: 'uv',
      shape: 'presence',
      source: { kind: 'github', repository: 'o/uv' },
      presence: { command: 'uv', locations: ['path'] },
    })
    const network = fakeFetch({
      'https://registry.npmjs.org/library': { versions: { '1.0.0': {}, '1.1.0': {} } },
    })
    const budget = new CheckBudget({
      fetcher: network.fetcher,
      totalMs: 40,
      perRequestMs: 1_000,
      now: () => NOW.getTime(),
    })
    const outcome = await runCheck({
      inventory: inventory([library, uv]),
      budget,
      runtimes: RUNNERS,
      presence: {
        platform: 'win32',
        env: { PATH: 'bin', PATHEXT: '.EXE' },
        home: 'home',
        stat: () => new Promise(() => {}),
      },
      now: () => NOW,
    })
    const result = resultFor(outcome, 'library')
    expect(result.state).toBe('update')
    expect(result.target).toBe('1.1.0')
    expect(result.presence?.state).toBe('could-not-check')
    expect(resultFor(outcome, 'uv').state).toBe('could-not-check')
    expect(network.calls).toHaveLength(1)
    expect(outcome.complete).toBe(false)
  })

  it('keeps a range row local while a stalled body cannot answer', async () => {
    const nodeRow = row({
      id: 'node',
      shape: 'range',
      runtime: 'node',
      range: '>=24.18.0 <25',
      source: { kind: 'nodejs' },
    })
    const stalled = (): Response => new Response(new ReadableStream({ start() {} }))
    const { outcome } = await check(
      [nodeRow],
      { 'https://nodejs.org/dist/index.json': stalled },
      { totalMs: 60, perRequestMs: 20, runtimes: { node: '24.18.0' } },
    )
    const result = resultFor(outcome, 'node')
    expect(result.state).toBe('current')
    expect(result.releaseAvailable).toBe(false)
    expect(result.detail).toContain('unavailable')
  })

  it('bounds a stalled presence lookup by the shared deadline', async () => {
    const stalledPresence = row({
      id: 'uv',
      shape: 'presence',
      source: { kind: 'github', repository: 'o/uv' },
      presence: { command: 'uv', locations: ['path'] },
    })
    const budget = new CheckBudget({
      fetcher: failingFetch().fetcher,
      totalMs: 25,
      perRequestMs: 1_000,
      now: () => NOW.getTime(),
    })
    const outcome = await runCheck({
      inventory: inventory([stalledPresence]),
      budget,
      runtimes: RUNNERS,
      presence: {
        platform: 'win32',
        env: { PATH: 'bin', PATHEXT: '.EXE' },
        home: 'home',
        stat: () => new Promise(() => {}),
      },
      now: () => NOW,
    })
    expect(resultFor(outcome, 'uv').state).toBe('could-not-check')
  })

  it('carries a confirmed presence fact into a deadline row', async () => {
    const cli = row({
      id: 'openspec-cli',
      shape: 'release',
      pinned: '1.15.0',
      source: { kind: 'npm', package: '@fission-ai/openspec' },
      presence: { command: 'openspec', locations: ['path'] },
    })
    const network = fakeFetch({
      'https://registry.npmjs.org/@fission-ai%2Fopenspec': () => new Promise<Response>(() => {}),
    })
    const budget = new CheckBudget({
      fetcher: network.fetcher,
      totalMs: 30,
      perRequestMs: 1_000,
      now: () => NOW.getTime(),
    })
    const outcome = await runCheck({
      inventory: inventory([cli]),
      budget,
      runtimes: RUNNERS,
      presence: presenceEnvironment({ files: ['bin\\openspec.exe'] }),
      now: () => NOW,
    })
    const result = resultFor(outcome, 'openspec-cli')
    expect(result.state).toBe('could-not-check')
    expect(result.presence?.state).toBe('installed')
    expect(network.calls).toHaveLength(1)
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
