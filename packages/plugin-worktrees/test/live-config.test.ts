import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Volatile } from '@deepseek-ai/cordis'
import { Config, DEFAULT_CONFIG, resolveConfig } from '@dsh-setup/plugin-worktrees'
import { describe, expect, it } from 'vitest'
import type { CheckoutEntry, RepositoryFacts, WorktreeFacts } from '../src/host/git.ts'
import { planWorktree } from '../src/host/policy.ts'
import { WorkspaceSweeper } from '../src/host/sweep.ts'

/**
 * The three policy fields are Schema volatile references: a settings write
 * updates them in place and the next plan, including the final removal
 * re-check after the candidate refresh, must read the new value.
 */

const NOW = Date.UTC(2026, 10, 26, 0, 30, 0)
const MINUTE = 60_000
const DAY = 86_400_000
const PRIMARY = '/repo/main'
const LANE = '/repo/main/../wt-lane'
const REPOSITORY = { primary: PRIMARY, base: 'main' } as const

/** A mutable reference with the Schema volatile protocol. */
function reference<T>(read: () => T): Volatile<T> {
  return { get: read } as unknown as Volatile<T>
}

function checkout(path: string, branch = 'lane-test'): CheckoutEntry {
  return { path, head: 'a'.repeat(40), branch, detached: false, bare: false }
}

function facts(
  path: string,
  overrides: Partial<Omit<WorktreeFacts, 'checkout'>> = {},
): WorktreeFacts {
  return {
    checkout: checkout(path),
    createdMs: NOW - DAY,
    createdComplete: true,
    lastActivityMs: NOW - DAY,
    activityComplete: true,
    changed: [],
    statusComplete: true,
    merged: true,
    unmerged: [],
    unmergedComplete: true,
    flagged: [],
    flaggedComplete: true,
    submodulePopulated: false,
    contains: [],
    nestedCheckouts: [],
    submoduleCheckouts: [],
    nestedComplete: true,
    ...overrides,
  }
}

function repository(worktrees: readonly WorktreeFacts[]): RepositoryFacts {
  return {
    primary: PRIMARY,
    commonDir: `${PRIMARY}/.git`,
    base: 'main',
    baseCommit: 'b'.repeat(40),
    worktrees,
  }
}

function liveConfig(overrides: {
  staleDays?: Volatile<number>
  autoRemove?: Volatile<'managed' | 'all' | 'off'>
  minIdleMinutes?: Volatile<number>
}) {
  return resolveConfig({
    staleDays: overrides.staleDays ?? reference(() => DEFAULT_CONFIG.staleDays),
    sweepAt: DEFAULT_CONFIG.sweepAt,
    autoRemove: overrides.autoRemove ?? reference(() => DEFAULT_CONFIG.autoRemove),
    minIdleMinutes: overrides.minIdleMinutes ?? reference(() => DEFAULT_CONFIG.minIdleMinutes),
  })
}

describe('volatile worktree policy fields', () => {
  it('reads staleDays on the next plan', () => {
    let staleDays = 7
    const config = liveConfig({
      staleDays: reference(() => staleDays),
      minIdleMinutes: reference(() => 0),
    })
    const unmerged = facts(LANE, {
      merged: false,
      unmerged: ['abc lane work'],
      lastActivityMs: NOW - 3 * DAY,
    })
    expect(planWorktree(unmerged, REPOSITORY, config, NOW, 0).status).toBe('unmerged')
    staleDays = 1
    expect(planWorktree(unmerged, REPOSITORY, config, NOW, 0).status).toBe('stalled')
  })

  it('reads minIdleMinutes on the next plan', () => {
    let minIdleMinutes = 15
    const config = liveConfig({ minIdleMinutes: reference(() => minIdleMinutes) })
    const active = facts(LANE, { createdMs: NOW - DAY, lastActivityMs: NOW - 10 * MINUTE })
    expect(planWorktree(active, REPOSITORY, config, NOW, 0).status).toBe('in use')
    minIdleMinutes = 5
    expect(planWorktree(active, REPOSITORY, config, NOW, 0).status).toBe('merged')
  })

  it('reads autoRemove on the next plan', () => {
    let autoRemove: 'managed' | 'all' | 'off' = 'managed'
    const config = liveConfig({ autoRemove: reference(() => autoRemove) })
    const lane = facts(LANE, { lastActivityMs: NOW - DAY })
    expect(planWorktree(lane, REPOSITORY, config, NOW, 0).status).toBe('merged')
    autoRemove = 'off'
    expect(planWorktree(lane, REPOSITORY, config, NOW, 0).status).toBe('manual')
  })

  it('keeps an eligible lane when autoRemove turns off during the candidate refresh', async () => {
    let autoRemove: 'managed' | 'all' | 'off' = 'managed'
    const config = liveConfig({
      autoRemove: reference(() => autoRemove),
      minIdleMinutes: reference(() => 0),
    })
    const lane = facts(LANE, { lastActivityMs: NOW - DAY })
    const removals: string[] = []
    const sweeper = new WorkspaceSweeper({
      config,
      now: () => NOW,
      readRepository: async () => repository([lane]),
      liveAgentCount: async () => 0,
      liveAgentCountNow: () => 0,
      refreshCandidate: async () => {
        // The sweep is paused here: the settings write lands before the final
        // removal re-check reads the live reference again.
        autoRemove = 'off'
        return { primary: PRIMARY, base: 'main', facts: lane }
      },
      remove: async (_primary, path) => {
        removals.push(path)
      },
      writeReport: async () => true,
    })
    const outcome = await sweeper.sweep('manual')
    expect(outcome.status).toBe('ran')
    if (outcome.status !== 'ran') return
    expect(removals).toEqual([])
    expect(outcome.report.removed).toEqual([])
    expect(outcome.report.kept.some((row) => row.reason.includes('autoRemove: off'))).toBe(true)
  })
})

describe('standalone projection', () => {
  const packageDir = fileURLToPath(new URL('..', import.meta.url))

  /** Whether each nearest volatile node is the design table's field. */
  function volatilePaths(envelope: { uid: number; refs: Record<string, unknown> }): string[] {
    const paths: string[] = []
    const walk = (ref: unknown, path: string[]): void => {
      const node = envelope.refs[String(ref)] as
        | { meta?: { volatile?: boolean }; dict?: Record<string, unknown> }
        | undefined
      if (node === undefined) return
      if (node.meta?.volatile === true) {
        paths.push(path.join('.'))
        return
      }
      for (const [key, child] of Object.entries(node.dict ?? {})) walk(child, [...path, key])
    }
    walk(envelope.uid, [])
    return paths.sort()
  }

  function dependencyRoot(name: string): string {
    const require = createRequire(join(packageDir, 'package.json'))
    let directory = dirname(require.resolve(name))
    for (;;) {
      if (existsSync(join(directory, 'package.json'))) return directory
      const parent = dirname(directory)
      if (parent === directory) throw new Error(`no package root for ${name}`)
      directory = parent
    }
  }

  /** Load the built package with only its declared runtime dependencies. */
  async function loadInstalled(): Promise<typeof import('@dsh-setup/plugin-worktrees')> {
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
    }
    const fixture = mkdtempSync(join(tmpdir(), 'worktrees-install-'))
    try {
      cpSync(join(packageDir, 'lib'), join(fixture, 'lib'), { recursive: true })
      for (const dependency of Object.keys(manifest.dependencies ?? {})) {
        const target = join(fixture, 'node_modules', ...dependency.split('/'))
        mkdirSync(dirname(target), { recursive: true })
        symlinkSync(dependencyRoot(dependency), target, 'junction')
      }
      return (await import(
        pathToFileURL(join(fixture, 'lib', 'index.js')).href
      )) as typeof import('@dsh-setup/plugin-worktrees')
    } finally {
      rmSync(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  }

  it('loads by its package entry point and projects exactly the three live fields', () => {
    expect(
      volatilePaths(Config.toJSON() as unknown as { uid: number; refs: Record<string, unknown> }),
    ).toEqual(['autoRemove', 'minIdleMinutes', 'staleDays'])
    expect(resolveConfig({})).toMatchObject(DEFAULT_CONFIG)
  })

  it('loads from an isolated production-dependency fixture with the same projection', async () => {
    const installed = await loadInstalled()
    expect(
      volatilePaths(
        installed.Config.toJSON() as unknown as { uid: number; refs: Record<string, unknown> },
      ),
    ).toEqual(['autoRemove', 'minIdleMinutes', 'staleDays'])
    expect(installed.resolveConfig({})).toMatchObject(DEFAULT_CONFIG)
  })

  it('accepts fractional thresholds and rejects negative or explicit-null profile values', () => {
    const config = Config({ staleDays: 0.5, minIdleMinutes: 0.5 })
    expect(config.staleDays.get()).toBe(0.5)
    expect(config.minIdleMinutes.get()).toBe(0.5)
    expect(() => Config({ staleDays: -1 })).toThrow(/staleDays/u)
    expect(() => Config({ staleDays: null })).toThrow(/staleDays must not be null/u)
    expect(() => Config({ minIdleMinutes: null })).toThrow(/minIdleMinutes must not be null/u)
    expect(() => Config({ autoRemove: null as never })).toThrow(/autoRemove must not be null/u)
    expect(resolveConfig({})).toMatchObject(DEFAULT_CONFIG)
  })
})
