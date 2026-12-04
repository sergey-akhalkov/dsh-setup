/**
 * Minimal structural view of the Client jobs service and one roster row. The
 * plugin reads only the roster snapshot and the reference-counted per-session
 * watch; a Host without the service stays inert.
 */

/** One row of a session's visible job roster. */
export interface JobRow {
  /** Owning Session; absent for an unowned job. */
  readonly owner?: string
  /** Lifecycle state; the live values are `running` and `stopping`. */
  readonly status: string
}

/** One immutable jobs snapshot: rosters keyed by watched Session. */
export interface JobsSnapshot {
  readonly rows: Readonly<Record<string, readonly JobRow[]>>
}

/** Observable source of the jobs snapshot. */
export interface JobsSource {
  getSnapshot(): JobsSnapshot
  subscribe(listener: () => void): () => void
}

/** The `ctx.jobs` Client service. */
export interface JobsService {
  readonly state: JobsSource
  watchRows(sessionId: string): () => void
}

/**
 * Count the live background jobs a Session owns.
 * @param rows - the Session's visible roster, or undefined before the first frame.
 * @param sessionId - the row's Session.
 * @returns the number of owned jobs that are running or stopping.
 */
export function liveOwnJobCount(
  rows: readonly JobRow[] | undefined,
  sessionId: string | undefined,
): number {
  if (rows === undefined || sessionId === undefined) return 0
  let count = 0
  for (const job of rows) {
    if (job.owner === sessionId && (job.status === 'running' || job.status === 'stopping')) {
      count += 1
    }
  }
  return count
}
