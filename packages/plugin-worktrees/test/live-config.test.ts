import type { Volatile } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { Config, DEFAULT_CONFIG, resolveConfig } from '../src/host/config.ts'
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

  it('loads without the setup bundle and projects exactly the three live fields', () => {
    expect(
      volatilePaths(Config.toJSON() as unknown as { uid: number; refs: Record<string, unknown> }),
    ).toEqual(['autoRemove', 'minIdleMinutes', 'staleDays'])
    expect(resolveConfig({})).toMatchObject(DEFAULT_CONFIG)
  })
})
