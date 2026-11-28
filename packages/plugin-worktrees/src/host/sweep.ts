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
  /** The final registration changed; the candidate is kept with this reason. */
  readonly changedReason?: string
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
   * The synchronous live-agent count for the same workspace, using the
   * membership resolved by the last {@link liveAgentCount}. Unknown sessions
   * count as present, so it can run immediately before a removal.
   */
  readonly liveAgentCountNow?: () => number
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
  private disposed = false

  constructor(private readonly deps: SweepDependencies) {}

  /** Whether a sweep currently owns this workspace. */
  get active(): boolean {
    return this.running
  }

  /** Stop starting removals once the Host is gone; an in-flight read is abandoned. */
  dispose(): void {
    this.disposed = true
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
        base: null,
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
      if (this.disposed) {
        kept.push(reportRow(row))
        continue
      }
      if (!row.eligible) {
        kept.push(reportRow(row))
        continue
      }
      const controller = new AbortController()
      let timedOut = false
      let removalStarted = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          controller.abort(new Error('the candidate deadline expired'))
          reject(new Error('the candidate deadline expired'))
        }, this.deps.candidateTimeoutMs ?? DEFAULT_CANDIDATE_TIMEOUT_MS)
      })
      const operation = this.removeCandidate(row, plan.base, controller.signal, () => {
        removalStarted = true
      })
      try {
        const outcome = await Promise.race([operation, deadline])
        if (outcome.status === 'removed') removed.push(reportRow(outcome.row))
        else kept.push(reportRow(outcome.row))
      } catch (error) {
        if (!removalStarted) {
          // Only a read was in flight: stop waiting for it, swallow its eventual
          // rejection, and let the later candidates run.
          void operation.catch(() => undefined)
          failed.push(
            reportRow(
              row,
              timedOut ? 'the candidate timed out and was cancelled' : errorText(error),
            ),
          )
        } else {
          // A removal started: it must terminate before the next one begins.
          const settled = await operation.catch(() => undefined)
          if (settled?.status === 'removed') removed.push(reportRow(settled.row))
          else if (settled !== undefined) kept.push(reportRow(settled.row))
          else {
            failed.push(
              reportRow(
                row,
                timedOut ? 'the removal timed out and was cancelled' : errorText(error),
              ),
            )
          }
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
    expectedBase: string | undefined,
    signal: AbortSignal,
    startedRemoval: () => void,
  ): Promise<CandidateOutcome> {
    // Resolve agent membership first: the focused read below must be the last
    // word on the checkout's safety, so nothing may await after it.
    // Prime the synchronous membership snapshot; the count itself is not used.
    await this.deps.liveAgentCount()
    if (signal.aborted) throw new Error('the candidate deadline expired')
    const fresh = await this.deps.refreshCandidate(row.path, signal)
    if (fresh === undefined) {
      return {
        status: 'kept',
        row: { ...row, reason: 'the worktree is no longer registered' },
      }
    }
    if (fresh.changedReason !== undefined) {
      // A confirmed changed registration is a kept row, not a vanished one.
      return { status: 'kept', row: { ...row, reason: fresh.changedReason } }
    }
    // The row was authorized against the plan's base. A base that moved during
    // the read cannot prove the same ancestry, so keep it instead of recording
    // a removal against another branch.
    if (fresh.base !== expectedBase) {
      return {
        status: 'kept',
        row: {
          ...row,
          reason: 'the base branch changed during the sweep; the worktree was kept',
        },
      }
    }
    // Synchronous re-check: no await between this count, the plan, and the
    // removal, so a turn that started during the read still keeps the checkout.
    // A Host without the synchronous counter cannot prove the live set; treat
    // it as in use rather than reusing the earlier asynchronous sample.
    const liveAgentsNow = this.deps.liveAgentCountNow?.() ?? Number.POSITIVE_INFINITY
    if (signal.aborted) throw new Error('the candidate deadline expired')
    const freshRow = planWorktree(
      fresh.facts,
      { primary: fresh.primary, ...(fresh.base === undefined ? {} : { base: fresh.base }) },
      this.deps.config,
      this.deps.now(),
      liveAgentsNow,
    )
    if (!freshRow.eligible) return { status: 'kept', row: freshRow }
    if (signal.aborted) throw new Error('the candidate deadline expired')
    if (this.disposed) throw new Error('the host was disposed during the sweep')
    startedRemoval()
    await this.deps.remove(fresh.primary, freshRow.path, signal)
    return { status: 'removed', row: freshRow }
  }
}
