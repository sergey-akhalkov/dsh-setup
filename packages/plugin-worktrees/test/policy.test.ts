import { describe, expect, it } from 'vitest'
import type { CheckoutEntry, WorktreeFacts } from '../src/host/git.ts'
import {
  confirmedDeleteRefusal,
  isDshOwnedPath,
  isLaneBranch,
  isSnapshotPath,
  type PolicyConfig,
  planRepository,
  planWorktree,
} from '../src/host/policy.ts'

const NOW = Date.UTC(2026, 10, 26, 0, 30, 0)
const DAY = 86_400_000
const PRIMARY = '/repo/main'
const SNAPSHOT = '/repo/main/.dsh/workflows/snapshots/s-1'

const CONFIG: PolicyConfig = { staleDays: 7, minIdleMinutes: 15, autoRemove: 'managed' }
const REPOSITORY = { primary: PRIMARY, base: 'main' } as const

function checkout(overrides: Partial<CheckoutEntry> & { path: string }): CheckoutEntry {
  return {
    head: 'a'.repeat(40),
    branch: 'lane-test',
    detached: false,
    bare: false,
    ...overrides,
  }
}

function facts(
  path: string,
  overrides: Partial<Omit<WorktreeFacts, 'checkout'>> & {
    branch?: string
    detached?: boolean
    locked?: string
  } = {},
): WorktreeFacts {
  const { branch, detached, locked, ...rest } = overrides
  return {
    checkout: checkout({
      path,
      ...(branch === undefined ? {} : { branch }),
      ...(detached === undefined ? {} : { detached }),
      ...(locked === undefined ? {} : { locked }),
    }),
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
    ...rest,
  }
}

function plan(
  worktree: WorktreeFacts,
  options: {
    config?: PolicyConfig
    liveAgents?: number
    repository?: { primary: string; base?: string }
  } = {},
) {
  return planWorktree(
    worktree,
    options.repository ?? REPOSITORY,
    options.config ?? CONFIG,
    NOW,
    options.liveAgents ?? 0,
  )
}

describe('derived status', () => {
  it('removes a merged and clean lane worktree', () => {
    const row = plan(facts('/repo/main/../wt-1'))
    expect(row.status).toBe('merged')
    expect(row.eligible).toBe(true)
    expect(row.permanent).toBe(false)
  })

  it('keeps an unmerged worktree', () => {
    const row = plan(
      facts('/repo/main/../wt-1', {
        merged: false,
        unmerged: ['abc123 lane work'],
        lastActivityMs: NOW - DAY,
        createdMs: NOW - DAY,
      }),
    )
    expect(row.status).toBe('unmerged')
    expect(row.eligible).toBe(false)
    expect(row.reason).toContain('outside main')
  })

  it('keeps a dirty worktree', () => {
    const row = plan(
      facts('/repo/main/../wt-1', {
        changed: [{ path: 'a.txt', code: ' M', untracked: false }],
        lastActivityMs: NOW - DAY,
        createdMs: NOW - DAY,
      }),
    )
    expect(row.status).toBe('modified')
    expect(row.reason).toContain('1 uncommitted or untracked file')
  })

  it('keeps a merged but dirty worktree', () => {
    const row = plan(
      facts('/repo/main/../wt-1', {
        merged: true,
        changed: [{ path: 'a.txt', code: '??', untracked: true }],
        lastActivityMs: NOW - DAY,
        createdMs: NOW - DAY,
      }),
    )
    expect(row.status).toBe('modified')
    expect(row.eligible).toBe(false)
  })

  it('marks an inactive unmerged worktree stalled and still keeps it', () => {
    const row = plan(
      facts('/repo/main/../wt-1', {
        merged: false,
        createdMs: NOW - 8 * DAY,
        lastActivityMs: NOW - 8 * DAY,
      }),
    )
    expect(row.status).toBe('stalled')
    expect(row.eligible).toBe(false)
    // The report row names both the outstanding work and the elapsed inactivity.
    expect(row.reason).toContain('not merged into main')
    expect(row.reason).toContain('inactive for 8 days')
    expect(row.reason).toContain('staleDays 7')
  })

  it('keeps every lane checkout while an agent runs a turn in the workspace', () => {
    const row = plan(facts('/repo/main/../wt-1'), { liveAgents: 1 })
    expect(row.status).toBe('in use')
    expect(row.reason).toContain('running a turn')
    expect(row.eligible).toBe(false)
    // A live turn is a permanent protection even for an otherwise safe row.
    expect(row.permanent).toBe(true)
    expect(row.safe).toBe(false)
    expect(
      'refusal' in confirmedDeleteRefusal(facts('/repo/main/../wt-1'), REPOSITORY, CONFIG, NOW, 1),
    ).toBe(true)
  })

  it('makes a live turn permanent for every unfinished row class', () => {
    const rows = [
      facts('/repo/main/../wt-dirty', {
        changed: [{ path: 'a.txt', code: ' M', untracked: false }],
      }),
      facts('/repo/main/../wt-unmerged', {
        merged: false,
        unmerged: ['abc one'],
        unmergedComplete: true,
      }),
      facts('/repo/main/../wt-detached', { detached: true, branch: undefined }),
      facts('/repo/main/../wt-manual', { branch: 'feature/manual' }),
    ]
    for (const entry of rows) {
      const row = plan(entry, { liveAgents: 1 })
      expect(row.status).toBe('in use')
      expect(row.permanent).toBe(true)
      const decision = confirmedDeleteRefusal(entry, REPOSITORY, CONFIG, NOW, 1)
      expect('refusal' in decision && decision.refusal).toContain('running a turn')
    }
  })

  it('names the disabled scope alongside a live turn', () => {
    const row = plan(facts('/repo/main/../wt-idle'), {
      liveAgents: 1,
      config: { ...CONFIG, autoRemove: 'off' },
    })
    expect(row.permanent).toBe(true)
    expect(row.reason).toContain('running a turn')
    expect(row.reason).toContain('autoRemove: off')
  })

  it('keeps a lane with an ignored user file under .dsh', () => {
    const row = plan(
      facts('/repo/main/../wt-dsh-ignored', {
        ignored: ['.dsh/notes.txt'],
        ignoredComplete: true,
      }),
    )
    expect(row.safe).toBe(false)
    expect(row.eligible).toBe(false)
    expect(row.reason).toContain('ignored local file')
  })

  it('keeps an otherwise clean lane with an ignored local file', () => {
    const row = plan(
      facts('/repo/main/../wt-ignored', {
        ignored: ['local.log'],
        ignoredComplete: true,
      }),
    )
    expect(row.safe).toBe(false)
    expect(row.eligible).toBe(false)
    expect(row.reason).toContain('ignored local file')
  })

  it('keeps the zero-agent idle-window row confirmable', () => {
    const idle = facts('/repo/main/../wt-idle', { lastActivityMs: NOW - 60_000 })
    const row = plan(idle)
    expect(row.status).toBe('in use')
    expect(row.permanent).toBe(false)
    expect(row.safe).toBe(false)
    const decision = confirmedDeleteRefusal(idle, REPOSITORY, CONFIG, NOW, 0)
    expect('row' in decision).toBe(true)
  })

  it('keeps a checkout inside the minIdleMinutes window', () => {
    const row = plan(facts('/repo/main/../wt-1', { createdMs: NOW - 60_000 }))
    expect(row.status).toBe('in use')
    expect(row.reason).toContain('15 minutes')
    expect(row.safe).toBe(false)
  })

  it('never removes a locked worktree', () => {
    const row = plan(facts('/repo/main/../wt-1', { locked: 'held by a test' }))
    expect(row.status).toBe('locked')
    expect(row.permanent).toBe(true)
  })

  it('never removes a DSH-owned checkout', () => {
    const row = plan(facts('/repo/main/.agents/worktrees/session-1'))
    expect(row.status).toBe('dsh-owned')
    expect(row.permanent).toBe(true)
  })

  it('never removes a review snapshot or a parent containing one', () => {
    const snapshot = plan(facts(SNAPSHOT))
    expect(snapshot.status).toBe('snapshot')
    expect(snapshot.permanent).toBe(true)
    const parent = plan(facts('/repo/main/../wt-1', { contains: [SNAPSHOT] }))
    expect(parent.status).toBe('in use')
    expect(parent.permanent).toBe(true)
    expect(parent.reason).toContain('contains the registered worktree')
  })

  it('never removes a checkout containing a nested independent repository', () => {
    const row = plan(facts('/repo/main/../wt-1', { nestedCheckouts: ['vendor/other'] }))
    expect(row.status).toBe('in use')
    expect(row.permanent).toBe(true)
    expect(row.reason).toContain('nested Git checkout')
    expect(row.reason).toContain('vendor/other')
  })

  it('keeps a checkout whose nested-checkout scan is incomplete', () => {
    const row = plan(
      facts('/repo/main/../wt-1', {
        nestedComplete: false,
        nestedIssue: 'the nested scan hit its entry cap',
      }),
    )
    expect(row.status).toBe('in use')
    expect(row.permanent).toBe(true)
    expect(row.reason).toBe('the nested scan hit its entry cap')
  })

  it('keeps the populated-submodule reason when only a submodule checkout is nested', () => {
    const row = plan(
      facts('/repo/main/../wt-1', {
        submodulePopulated: true,
        submoduleCheckouts: ['libs/sub'],
      }),
    )
    expect(row.status).toBe('modified')
    expect(row.reason).toContain('populated submodule')
  })

  it('evaluates an independent nested checkout even when a submodule is populated', () => {
    const row = plan(
      facts('/repo/main/../wt-1', {
        submodulePopulated: true,
        nestedCheckouts: ['vendor/other'],
        submoduleCheckouts: ['libs/sub'],
      }),
    )
    expect(row.permanent).toBe(true)
    expect(row.status).toBe('in use')
    expect(row.reason).toContain('nested Git checkout')
    expect(row.reason).toContain('vendor/other')
  })

  it('keeps a detached checkout', () => {
    const row = plan(facts('/repo/main/../wt-1', { detached: true }))
    expect(row.status).toBe('detached')
    expect(row.eligible).toBe(false)
  })

  it('keeps an edited assume-unchanged file', () => {
    const row = plan(
      facts('/repo/main/../wt-1', {
        flagged: [{ path: 'f.txt', tag: 'h', differs: true }],
      }),
    )
    expect(row.status).toBe('modified')
    expect(row.reason).toContain('differs from the index')
    expect(row.changedFiles).toBe(1)
  })

  it('counts every changed path once across status and flagged files', () => {
    const row = plan(
      facts('/repo/main/../wt-1', {
        changed: [
          { path: 'f.txt', code: ' M', untracked: false },
          { path: 'g.txt', code: '??', untracked: true },
        ],
        flagged: [{ path: 'f.txt', tag: 'h', differs: true }],
      }),
    )
    expect(row.changedFiles).toBe(2)
  })

  it('keeps an incomplete flagged-file read', () => {
    const row = plan(
      facts('/repo/main/../wt-1', { flaggedComplete: false, flaggedIssue: 'could not read' }),
    )
    expect(row.status).toBe('modified')
    expect(row.reason).toBe('could not read')
  })

  it('keeps an incomplete status read', () => {
    const row = plan(
      facts('/repo/main/../wt-1', {
        statusComplete: false,
        statusIssue: 'the status read timed out',
      }),
    )
    expect(row.status).toBe('modified')
    expect(row.reason).toBe('the status read timed out')
  })

  it('keeps a populated submodule', () => {
    const row = plan(facts('/repo/main/../wt-1', { submodulePopulated: true }))
    expect(row.status).toBe('modified')
    expect(row.reason).toContain('populated submodule')
  })

  it('marks every row unknown-base when no base resolves', () => {
    const repository = { primary: PRIMARY }
    const lane = plan(facts('/repo/main/../wt-1'), { repository })
    expect(lane.status).toBe('unknown-base')
    expect(lane.eligible).toBe(false)
    // A permanent protection keeps its refusal and reason under the status.
    const primary = plan(facts(PRIMARY), { repository })
    expect(primary.status).toBe('unknown-base')
    expect(primary.permanent).toBe(true)
    expect(primary.reason).toContain('primary checkout')
  })

  it('keeps a protected row unknown-base in a locked checkout with no base', () => {
    const repository = { primary: PRIMARY }
    const row = plan(facts('/repo/main/../wt-locked', { locked: 'held' }), { repository })
    expect(row.status).toBe('unknown-base')
    expect(row.permanent).toBe(true)
    expect(row.reason).toContain('locked')
  })

  it('marks an unverifiable ancestry unknown-base', () => {
    const row = plan(facts('/repo/main/../wt-1', { merged: undefined }))
    expect(row.status).toBe('unknown-base')
    expect(row.eligible).toBe(false)
  })

  it('keeps a manual worktree under the managed scope and offers only the confirmation', () => {
    const row = plan(facts('/repo/main/../wt-manual', { branch: 'feature/one' }))
    expect(row.status).toBe('manual')
    expect(row.eligible).toBe(false)
    expect(row.safe).toBe(false)
    expect(row.permanent).toBe(false)
  })

  it('widens automatic removal to every worktree under autoRemove: all', () => {
    const row = plan(facts('/repo/main/../wt-manual', { branch: 'feature/one' }), {
      config: { ...CONFIG, autoRemove: 'all' },
    })
    expect(row.status).toBe('merged')
    expect(row.eligible).toBe(true)
  })

  it('keeps an eligible lane worktree and names the disabled scope under off', () => {
    const row = plan(facts('/repo/main/../wt-1'), {
      config: { ...CONFIG, autoRemove: 'off' },
    })
    expect(row.status).toBe('manual')
    expect(row.eligible).toBe(false)
    expect(row.safe).toBe(false)
    expect(row.reason).toContain('autoRemove: off')
  })

  it('stalls from last activity alone, not from a fresh checkout of an old commit', () => {
    const freshOldCommit = plan(
      facts('/repo/main/../wt-1', {
        merged: false,
        createdMs: NOW - 60_000,
        lastActivityMs: NOW - 8 * DAY,
      }),
    )
    expect(freshOldCommit.status).toBe('stalled')
    const exact = plan(
      facts('/repo/main/../wt-1', {
        merged: false,
        createdMs: NOW - 30 * DAY,
        lastActivityMs: NOW - 7 * DAY,
      }),
    )
    expect(exact.status).toBe('stalled')
  })

  it('keeps a checkout whose activity read is incomplete', () => {
    const row = plan(
      facts('/repo/main/../wt-1', {
        activityComplete: false,
        activityIssue: 'the branch commit time could not be read',
      }),
    )
    expect(row.status).toBe('modified')
    expect(row.reason).toContain('commit time')
  })

  it('does not treat an unreadable activity timestamp as inactivity', () => {
    const row = plan(
      facts('/repo/main/../wt-1', {
        activityComplete: false,
        activityIssue: 'the branch commit time could not be read',
        lastActivityMs: 0,
        createdMs: NOW - 8 * DAY,
      }),
    )
    expect(row.status).toBe('modified')
    expect(row.reason).toContain('commit time')
  })

  it('keeps a checkout whose linked-checkout creation time is unproven', () => {
    const row = plan(
      facts('/repo/main/../wt-1', {
        createdComplete: false,
        createdIssue: 'the linked-checkout registration time is unavailable',
        createdMs: NOW - 30 * DAY,
        lastActivityMs: NOW - 30 * DAY,
      }),
    )
    expect(row.status).toBe('in use')
    expect(row.eligible).toBe(false)
    expect(row.permanent).toBe(false)
    expect(row.reason).toContain('registration time')
    // With the age established, the old idle window would have let it go.
    const established = plan(
      facts('/repo/main/../wt-1', { createdMs: NOW - 30 * DAY, lastActivityMs: NOW - 30 * DAY }),
    )
    expect(established.status).toBe('merged')
    expect(established.eligible).toBe(true)
  })

  it('does not offer the primary checkout for removal', () => {
    const row = plan(facts(PRIMARY))
    expect(row.status).toBe('primary')
    expect(row.permanent).toBe(true)
    expect(row.eligible).toBe(false)
  })
})

describe('permanent protections', () => {
  it('refuses a confirmed delete for every permanent protection', () => {
    const caseInsensitive = process.platform === 'win32'
    const protectedFacts = [
      facts(PRIMARY),
      facts('/repo/main/../wt-locked', { locked: 'held' }),
      facts('/repo/main/.agents/worktrees/session-1'),
      facts('/repo/main/../wt-snapshot-parent', { contains: [SNAPSHOT] }),
      facts(SNAPSHOT),
      facts('/repo/main/../wt-nested', { nestedCheckouts: ['vendor/other'] }),
      facts('/repo/main/../wt-nested-scan', { nestedComplete: false }),
      ...(caseInsensitive
        ? [
            facts('/repo/lane/.Agents/Worktrees/session-1'),
            facts('/repo/lane/.DSH/Workflows/Snapshots/s-1'),
          ]
        : []),
    ]
    for (const entry of protectedFacts) {
      const decision = confirmedDeleteRefusal(entry, REPOSITORY, CONFIG, NOW, 0)
      expect('refusal' in decision).toBe(true)
    }
  })

  it('allows a confirmed delete for an advisory-protected row', () => {
    const decision = confirmedDeleteRefusal(
      facts('/repo/main/../wt-1', {
        merged: false,
        unmerged: ['abc123 work'],
        lastActivityMs: NOW - DAY,
      }),
      REPOSITORY,
      CONFIG,
      NOW,
      0,
    )
    expect('row' in decision).toBe(true)
    if ('row' in decision) expect(decision.row.permanent).toBe(false)
  })
})

describe('scope helpers', () => {
  it('recognizes lane branches, DSH-owned paths, and snapshots', () => {
    const caseInsensitive = process.platform === 'win32'
    expect(isLaneBranch('lane-add-worktree-cleanup-1')).toBe(true)
    expect(isLaneBranch('feature/x')).toBe(false)
    expect(isLaneBranch(undefined)).toBe(false)
    expect(isDshOwnedPath('/repo/main/.agents/worktrees/session-1')).toBe(true)
    expect(isDshOwnedPath('/repo/lane/.Agents/Worktrees/session-1')).toBe(caseInsensitive)
    expect(isDshOwnedPath('/repo/main/../wt-1')).toBe(false)
    expect(isSnapshotPath(SNAPSHOT)).toBe(true)
    expect(isSnapshotPath('repo\\.dsh\\workflows\\snapshots\\s-1')).toBe(true)
    expect(isSnapshotPath('/repo/lane/.DSH/Workflows/Snapshots/s-1')).toBe(caseInsensitive)
    expect(isSnapshotPath('/repo/main/../wt-1')).toBe(false)
  })

  it('plans an entire repository', () => {
    const repository = {
      primary: PRIMARY,
      commonDir: '/repo/main/.git',
      base: 'main',
      worktrees: [facts(PRIMARY), facts('/repo/main/../wt-1')],
    }
    const planned = planRepository(repository, CONFIG, NOW, 0)
    expect(planned.worktrees).toHaveLength(2)
    expect(planned.worktrees[1]?.eligible).toBe(true)
  })
})
