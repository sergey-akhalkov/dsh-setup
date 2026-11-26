import type { RepositoryFacts, WorktreeFacts } from './git.js'
import {
  type PlannedWorktree,
  type PolicyConfig,
  planRepository,
  planWorktree,
  type RepositoryPlan,
} from './policy.js'
import type { ReportRow, SweepReport } from './report.js'

/**
 * The sweep executor. The repository scan is only a proposal: immediately
 * before each `git worktree remove` the executor re-reads the candidate alone
 * (registration, its own safety facts, containment) and re-checks the live
 * agents, under a per-candidate deadline. A worktree that changed in any
 * protected dimension is kept. Removals are sequential and never pass
 * `--force`; the branch and its commits stay.
 */

/** Why a sweep ran. */
export type SweepTrigger = 'startup' | 'schedule' | 'manual'

/** One candidate's focused re-read. */
export interface CandidateRefresh {
  readonly primary: string
  readonly base?: string
  readonly facts: WorktreeFacts
}

/** Everything the executor reads and does, injected so tests can fail any step. */
export interface SweepDependencies {
  readonly config: PolicyConfig
  readonly now: () => number
  /** The repository scan used for planning; never used to authorize a removal. */
  readonly readRepository: () => Promise<RepositoryFacts>
  /** The number of agents executing a turn in the workspace right now. */
  readonly liveAgentCount: () => number | Promise<number>
  /**
   * Re-read one candidate only, without waiting for unrelated checkouts.
   * Returns undefined when it is no longer registered.
   */
  readonly refreshCandidate: (
    path: string,
    signal?: AbortSignal,
  ) => Promise<CandidateRefresh | undefined>
  /** Remove one checkout without `--force`; the branch stays. */
  readonly remove: (primary: string, path: string, signal?: AbortSignal) => Promise<void>
  /** Persist one report; a failure is reported and never changes a decision. */
  readonly writeReport: (report: SweepReport) => Promise<boolean>
  /** Per-candidate deadline covering revalidation and removal. */
  readonly candidateTimeoutMs?: number
}

const DEFAULT_CANDIDATE_TIMEOUT_MS = 60_000

/** The outcome of one sweep request. */
export type SweepOutcome =
  | { readonly status: 'ran'; readonly report: SweepReport; readonly reportError?: string }
  | { readonly status: 'already-running' }

/** Convert one plan row to the report shape. */
export function reportRow(row: PlannedWorktree, error?: string): ReportRow {
  return {
    path: row.path,
    ...(row.branch === undefined ? {} : { branch: row.branch }),
    status: row.status,
    reason: row.reason,
    ...(error === undefined ? {} : { error }),
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function planNow(deps: SweepDependencies, facts: RepositoryFacts): Promise<RepositoryPlan> {
  return planRepository(facts, deps.config, deps.now(), await deps.liveAgentCount())
}

interface CandidateOutcome {
  readonly status: 'removed' | 'kept'
  readonly row: PlannedWorktree
}

/**
 * One workspace's sweep serialization and execution. Triggers that arrive while
 * a sweep runs are refused as "already running", never queued.
 */
export class WorkspaceSweeper {
  private running = false

  constructor(private readonly deps: SweepDependencies) {}

  /** Whether a sweep currently owns this workspace. */
  get active(): boolean {
    return this.running
  }

  /** Run one sweep, or report that one is already running. */
  async sweep(trigger: SweepTrigger): Promise<SweepOutcome> {
    if (this.running) return { status: 'already-running' }
    this.running = true
    try {
      const report = await this.run(trigger)
      let reportError: string | undefined
      try {
        const written = await this.deps.writeReport(report)
        if (!written) reportError = 'the sweep report could not be written'
      } catch (error) {
        reportError = `the sweep report could not be written: ${errorText(error)}`
      }
      return {
        status: 'ran',
        report,
        ...(reportError === undefined ? {} : { reportError }),
      }
    } finally {
      this.running = false
    }
  }

  private async run(trigger: SweepTrigger): Promise<SweepReport> {
    const at = new Date(this.deps.now()).toISOString()
    let plan: RepositoryPlan
    try {
      plan = await planNow(this.deps, await this.deps.readRepository())
    } catch (error) {
      return {
        at,
        trigger,
        removed: [],
        kept: [],
        failed: [],
        error: `the repository could not be read: ${errorText(error)}`,
      }
    }

    const removed: ReportRow[] = []
    const kept: ReportRow[] = []
    const failed: ReportRow[] = []

    for (const row of plan.worktrees) {
      if (!row.eligible) {
        kept.push(reportRow(row))
        continue
      }
      const controller = new AbortController()
      let timedOut = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          controller.abort(new Error('the candidate deadline expired'))
          reject(new Error('the candidate deadline expired'))
        }, this.deps.candidateTimeoutMs ?? DEFAULT_CANDIDATE_TIMEOUT_MS)
      })
      const operation = this.removeCandidate(row, controller.signal)
      try {
        const outcome = await Promise.race([operation, deadline])
        if (outcome.status === 'removed') removed.push(reportRow(outcome.row))
        else kept.push(reportRow(outcome.row))
      } catch (error) {
        // Retain this candidate's ownership until the cancelled removal has
        // actually settled, so the next removal never overlaps it.
        const settled = await operation.catch(() => undefined)
        if (settled?.status === 'removed') removed.push(reportRow(settled.row))
        else if (settled !== undefined) kept.push(reportRow(settled.row))
        else {
          failed.push(
            reportRow(row, timedOut ? 'the removal timed out and was cancelled' : errorText(error)),
          )
        }
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    }

    return {
      at,
      trigger,
      base: plan.base ?? null,
      removed,
      kept,
      failed,
    }
  }

  /**
   * Revalidate one candidate alone and remove it. The abort signal is checked
   * after every await so an expired deadline cannot reach the removal.
   */
  private async removeCandidate(
    row: PlannedWorktree,
    signal: AbortSignal,
  ): Promise<CandidateOutcome> {
    const fresh = await this.deps.refreshCandidate(row.path, signal)
    if (fresh === undefined) {
      return {
        status: 'kept',
        row: { ...row, reason: 'the worktree is no longer registered' },
      }
    }
    const liveAgents = await this.deps.liveAgentCount()
    if (signal.aborted) throw new Error('the candidate deadline expired')
    const freshRow = planWorktree(
      fresh.facts,
      { primary: fresh.primary, ...(fresh.base === undefined ? {} : { base: fresh.base }) },
      this.deps.config,
      this.deps.now(),
      liveAgents,
    )
    if (!freshRow.eligible) return { status: 'kept', row: freshRow }
    if (signal.aborted) throw new Error('the candidate deadline expired')
    await this.deps.remove(fresh.primary, freshRow.path, signal)
    return { status: 'removed', row: freshRow }
  }
}
