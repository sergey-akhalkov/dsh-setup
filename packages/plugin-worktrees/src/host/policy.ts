import type { RepositoryFacts, WorktreeFacts } from './git.js'
import { samePath } from './git.js'

/**
 * The pure removal policy: it turns Git facts plus configuration into one
 * decision per linked worktree, with the reason the panel and the report show.
 *
 * Two protection classes exist. A permanent protection refuses every removal,
 * including a confirmed manual delete. An advisory protection blocks only the
 * automatic sweep; the owner can still delete the checkout through the panel
 * with the unsafe-deletion confirmation.
 */

/** Automatic scope: lane worktrees, every worktree, or nothing. */
export type AutoRemoveScope = 'managed' | 'all' | 'off'

/** The policy-relevant configuration. */
export interface PolicyConfig {
  readonly staleDays: number
  readonly minIdleMinutes: number
  readonly autoRemove: AutoRemoveScope
}

/** One derived status shown for a worktree; `merged` means the sweep would remove it now. */
export type WorktreeStatus =
  | 'primary'
  | 'snapshot'
  | 'locked'
  | 'dsh-owned'
  | 'detached'
  | 'unknown-base'
  | 'in use'
  | 'stalled'
  | 'unmerged'
  | 'modified'
  | 'manual'
  | 'merged'

/** One worktree's planned row. */
export interface PlannedWorktree {
  readonly path: string
  readonly head: string
  readonly branch?: string
  /** This row is the repository's primary checkout (never removable). */
  readonly primary: boolean
  readonly status: WorktreeStatus
  readonly reason: string
  /** The owner's confirmed delete is refused too, not only the automatic sweep. */
  readonly permanent: boolean
  /** Merged and clean with a complete read: deletable without a confirmation. */
  readonly safe: boolean
  /** A sweep may remove it right now without `--force`. */
  readonly eligible: boolean
  readonly detached: boolean
  readonly createdMs: number
  readonly lastActivityMs: number
  /** The independently computed ancestry fact; null when it could not be determined. */
  readonly merged: boolean | null
  readonly changedFiles: number
  readonly unmergedCommits: number
}

/** The plan for one repository. */
export interface RepositoryPlan {
  readonly primary: string
  readonly commonDir: string
  readonly base?: string
  readonly scope: AutoRemoveScope
  readonly liveAgents: number
  readonly worktrees: readonly PlannedWorktree[]
}

const DAY_MS = 86_400_000
const MINUTE_MS = 60_000

function slash(path: string): string {
  return path.replaceAll('\\', '/')
}

/**
 * Reserved directory components follow the host filesystem's case rules:
 * Windows is case-insensitive, a POSIX `.Agents/Worktrees` is a distinct
 * ordinary directory.
 */
function reservedPath(path: string): string {
  const normalized = slash(path)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** Whether a checkout is a workflow review snapshot, detached ones included. */
export function isSnapshotPath(path: string): boolean {
  return reservedPath(path).includes('/.dsh/workflows/snapshots/')
}

/** Whether a checkout is DSH-owned under any workspace's `.agents/worktrees/`. */
export function isDshOwnedPath(path: string): boolean {
  return reservedPath(path).includes('/.agents/worktrees/')
}

/** Whether a branch is agent-created lane work (the default managed scope). */
export function isLaneBranch(branch: string | undefined): boolean {
  return branch?.startsWith('lane-') ?? false
}

/** `staleDays` reads last activity only: a freshly created checkout at an old commit still stalls. */
function isStale(facts: WorktreeFacts, now: number, staleDays: number): boolean {
  return now - facts.lastActivityMs >= staleDays * DAY_MS
}

/** Name the idle threshold whenever the row is escalated to `stalled`. */
function stalledReason(
  reason: string,
  facts: WorktreeFacts,
  now: number,
  staleDays: number,
): string {
  if (!isStale(facts, now, staleDays)) return reason
  const idle = Math.floor((now - facts.lastActivityMs) / DAY_MS)
  return `${reason}; inactive for ${plural(idle, 'day')} (staleDays ${String(staleDays)})`
}

/** The idle window compares the checkout's creation with last activity, per the design. */
function idleWindowOpen(facts: WorktreeFacts, now: number, minIdleMinutes: number): boolean {
  const activity = Math.max(facts.lastActivityMs, facts.createdMs)
  return now - activity < minIdleMinutes * MINUTE_MS
}

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? '' : 's'}`
}

/** Why a worktree is unsafe to remove automatically, or undefined when the read proves safety. */
export function unsafeReason(facts: WorktreeFacts): string | undefined {
  if (!facts.statusComplete) {
    return facts.statusIssue ?? 'the status read is incomplete'
  }
  if (!facts.activityComplete) {
    return facts.activityIssue ?? 'the branch commit time could not be read'
  }
  if (!facts.flaggedComplete) {
    return facts.flaggedIssue ?? 'the flagged-file state is incomplete'
  }
  const flagged = facts.flagged.find((file) => file.differs)
  if (flagged !== undefined) {
    return `the flagged file "${flagged.path}" differs from the index`
  }
  if (facts.submodulePopulated) {
    return facts.submoduleIssue ?? 'the checkout contains a populated submodule'
  }
  if (facts.ignoredComplete === false) {
    return facts.ignoredIssue ?? 'the ignored-file state could not be verified'
  }
  if ((facts.ignored?.length ?? 0) > 0) {
    const count = facts.ignored?.length ?? 0
    return `${String(count)} ignored local ${count === 1 ? 'file requires' : 'files require'} an acknowledged force delete`
  }
  return undefined
}

/** Plan the removal decision for every linked worktree of one repository. */
export function planRepository(
  repository: RepositoryFacts,
  config: PolicyConfig,
  now: number,
  liveAgents: number,
): RepositoryPlan {
  const base = repository.base
  const worktrees = repository.worktrees.map((facts) =>
    planWorktree(facts, repository, config, now, liveAgents),
  )
  return {
    primary: repository.primary,
    commonDir: repository.commonDir,
    ...(base === undefined ? {} : { base }),
    scope: config.autoRemove,
    liveAgents,
    worktrees,
  }
}

/** Plan one worktree. */
export function planWorktree(
  facts: WorktreeFacts,
  repository: Pick<RepositoryFacts, 'primary' | 'base'>,
  config: PolicyConfig,
  now: number,
  liveAgents: number,
): PlannedWorktree {
  const path = facts.checkout.path
  const branch = facts.checkout.branch
  // A verified differing flagged file is changed content too, even when Git's
  // ordinary status hides it; count each path once.
  const changedPaths = new Set(facts.changed.map((file) => file.path))
  for (const file of facts.flagged) if (file.differs) changedPaths.add(file.path)
  const row = (
    status: WorktreeStatus,
    reason: string,
    options: { permanent?: boolean; safe?: boolean; eligible?: boolean } = {},
  ): PlannedWorktree => ({
    path,
    head: facts.checkout.head,
    ...(branch === undefined ? {} : { branch }),
    primary: samePath(repository.primary, path),
    status,
    reason,
    permanent: options.permanent === true,
    safe: options.safe === true,
    eligible: options.eligible === true,
    detached: facts.checkout.detached,
    createdMs: facts.createdMs,
    lastActivityMs: facts.lastActivityMs,
    merged: facts.merged ?? null,
    changedFiles: changedPaths.size,
    unmergedCommits: facts.unmerged.length,
  })

  // Every permanent protection, resolved before anything else so the row keeps
  // its refusal even when no base branch resolves.
  let permanent: { readonly status: WorktreeStatus; readonly reason: string } | undefined
  if (samePath(repository.primary, path)) {
    permanent = { status: 'primary', reason: 'the primary checkout is never removed' }
  } else if (facts.checkout.locked !== undefined) {
    permanent = { status: 'locked', reason: `locked by Git: ${facts.checkout.locked}` }
  } else if (isDshOwnedPath(path)) {
    permanent = { status: 'dsh-owned', reason: 'DSH-owned checkout under .agents/worktrees' }
  } else if (isSnapshotPath(path)) {
    permanent = {
      status: 'snapshot',
      reason: 'workflow review snapshot under .dsh/workflows/snapshots',
    }
  } else if (facts.contains.length > 0) {
    const first = facts.contains[0] ?? ''
    const more =
      facts.contains.length > 1 ? ` and ${plural(facts.contains.length - 1, 'more')}` : ''
    permanent = {
      status: 'in use',
      reason: `contains the registered worktree ${first}${more}`,
    }
  } else if (facts.nestedCheckouts.length > 0) {
    const first = facts.nestedCheckouts[0] ?? ''
    const more =
      facts.nestedCheckouts.length > 1
        ? ` and ${plural(facts.nestedCheckouts.length - 1, 'more')}`
        : ''
    permanent = {
      status: 'in use',
      reason: `contains the nested Git checkout ${first}${more}`,
    }
  } else if (!facts.submodulePopulated && !facts.nestedComplete) {
    // A populated submodule already refuses removal with its own reason; the
    // independent-nested protection above does not depend on it.
    permanent = {
      status: 'in use',
      reason: facts.nestedIssue ?? 'the nested-checkout scan is incomplete',
    }
  }
  // A live turn is a permanent refusal independent of the displayed status: it
  // is classified before dirty/unmerged/detached/manual so no confirmation can
  // authorize the removal while the agent is still working in the checkout.
  if (liveAgents > 0 && permanent === undefined) {
    if (liveAgents === Number.POSITIVE_INFINITY) {
      permanent = {
        status: 'in use',
        reason: 'the current live-agent count could not be verified, so removal is refused',
      }
    } else {
      const agents = liveAgents === 1 ? 'an agent is' : `${String(liveAgents)} agents are`
      const disabled =
        config.autoRemove === 'off' ? '; automatic removal is disabled (autoRemove: off)' : ''
      permanent = {
        status: 'in use',
        reason: `${agents} running a turn in this workspace${disabled}`,
      }
    }
  }

  // With no base branch, every row displays `unknown-base`, but a protected row
  // still refuses deletion through the permanent flag.
  const baseName = repository.base
  if (baseName === undefined) {
    const reason =
      permanent === undefined
        ? 'no base branch resolves, so ancestry is unavailable'
        : `${permanent.reason}; ancestry is unavailable`
    return row('unknown-base', reason, { permanent: permanent !== undefined })
  }
  if (permanent !== undefined) {
    return row(permanent.status, permanent.reason, { permanent: true })
  }

  if (facts.checkout.detached) {
    return row('detached', 'a detached checkout has no branch that keeps its commits')
  }

  const unsafe = unsafeReason(facts)
  if (unsafe !== undefined) {
    // A zero timestamp from a failed activity read is not proof of idleness, so
    // only a complete read may escalate the row to `stalled`.
    const stalled = facts.activityComplete && isStale(facts, now, config.staleDays)
    return row(
      stalled ? 'stalled' : 'modified',
      stalled ? stalledReason(unsafe, facts, now, config.staleDays) : unsafe,
    )
  }

  if (facts.merged === undefined) {
    return row('unknown-base', 'ancestry against the base branch could not be verified')
  }

  if (facts.merged === false) {
    const commits = plural(facts.unmerged.length, 'commit')
    const where = `outside ${baseName}`
    const reason =
      facts.unmerged.length === 0
        ? `the branch is not merged into ${baseName}`
        : `${commits} ${where}${facts.unmergedComplete ? '' : ' (list truncated)'}`
    const stalled = isStale(facts, now, config.staleDays)
    return row(
      stalled ? 'stalled' : 'unmerged',
      stalled ? stalledReason(reason, facts, now, config.staleDays) : reason,
    )
  }

  if (facts.changed.length > 0) {
    const stalled = isStale(facts, now, config.staleDays)
    const reason = plural(facts.changed.length, 'uncommitted or untracked file')
    return row(
      stalled ? 'stalled' : 'modified',
      stalled ? stalledReason(reason, facts, now, config.staleDays) : reason,
    )
  }

  // Merged and clean: the advisory protections and the scope decide whether the
  // owner gets a one-click delete or the fingerprinted confirmation.
  if (config.autoRemove === 'off') {
    return row('manual', 'automatic removal is disabled (autoRemove: off)')
  }
  if (!facts.createdComplete) {
    // The checkout's age is unproven (a pre-existing directory is not its
    // creation time), so the idle window cannot protect it: keep the row.
    return row(
      'in use',
      facts.createdIssue ?? 'the linked-checkout creation time could not be established',
    )
  }
  if (idleWindowOpen(facts, now, config.minIdleMinutes)) {
    return row('in use', `activity within the last ${String(config.minIdleMinutes)} minutes`)
  }
  if (config.autoRemove === 'managed' && !isLaneBranch(branch)) {
    return row('manual', 'outside the managed scope; set autoRemove: all to include it')
  }
  return row('merged', 'merged into the base branch and clean; the branch is kept', {
    safe: true,
    eligible: true,
  })
}

/** Whether a plan row can be removed by the owner without a confirmation. */
export function isSafeDelete(row: PlannedWorktree): boolean {
  return row.safe
}

/**
 * Whether a confirmed delete may proceed: a permanent protection always refuses,
 * and the row must exist in a fresh plan.
 */
export function confirmedDeleteRefusal(
  facts: WorktreeFacts,
  repository: Pick<RepositoryFacts, 'primary' | 'base'>,
  config: PolicyConfig,
  now: number,
  liveAgents: number,
): { readonly row: PlannedWorktree } | { readonly refusal: string } {
  const row = planWorktree(facts, repository, config, now, liveAgents)
  if (row.permanent) return { refusal: row.reason }
  return { row }
}
