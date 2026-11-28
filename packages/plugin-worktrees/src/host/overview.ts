import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import type { PlannedWorktree, RepositoryPlan } from './policy.js'
import type { OverviewPayload, WireSize, WireWorkspace } from './routes.js'
import type { SizeMeasurement } from './sizes.js'
import { aggregateSizes } from './sizes.js'

/**
 * The Workspaces overview: one row per repository known to the Host. The
 * identifier is issued by the Host from the Git common directory, so it is
 * stable across a session and cannot be a caller-supplied path. Linked rows are
 * split into `safe`, `review`, and `inUse`; the primary checkout is excluded
 * from every linked total.
 */

/** A stable, opaque Host-issued workspace id. */
export function workspaceId(commonDir: string): string {
  return createHash('sha256').update(commonDir).digest('hex').slice(0, 16)
}

/** Which cleanup bucket a row belongs to for sizes and counts. */
export type CleanupBucket = 'safe' | 'review' | 'inUse'

/**
 * Safe rows are one-click removable; review rows need an explicit
 * confirmation; in-use and permanently protected rows cannot be selected. A
 * live turn makes every row of its workspace in use.
 */
export function cleanupBucket(row: PlannedWorktree, liveAgents: number): CleanupBucket {
  if (liveAgents > 0 || row.permanent) return 'inUse'
  if (row.safe) return 'safe'
  // A row without ancestry can never be reviewed into a force delete.
  if (row.status === 'unknown-base') return 'inUse'
  return 'review'
}

/** One category's count and measured size. */
interface BucketFacts {
  count: number
  readonly sizes: SizeMeasurement[]
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

function wireSize(measurement: SizeMeasurement | undefined): WireSize | null {
  if (measurement === undefined) return null
  return {
    bytes: measurement.bytes,
    measuredAt: iso(measurement.measuredAt),
    partial: measurement.partial,
    ...(measurement.reason === undefined ? {} : { reason: measurement.reason }),
  }
}

/** Build one overview row from a planned repository and its cached measurements. */
export function overviewRow(
  plan: RepositoryPlan,
  id: string,
  currentId: string | null,
  sizeOf: (path: string) => SizeMeasurement | undefined,
): WireWorkspace {
  const linked = plan.worktrees.filter((row) => !row.primary)
  const buckets: Record<CleanupBucket, BucketFacts> = {
    safe: { count: 0, sizes: [] },
    review: { count: 0, sizes: [] },
    inUse: { count: 0, sizes: [] },
  }
  for (const row of linked) {
    const bucket = buckets[cleanupBucket(row, plan.liveAgents)]
    bucket.count += 1
    const size = sizeOf(row.path)
    if (size !== undefined) bucket.sizes.push(size)
  }
  const category = (bucket: BucketFacts): { count: number; size: WireSize | null } => ({
    count: bucket.count,
    size: wireSize(aggregateSizes(bucket.sizes)),
  })
  const total = aggregateSizes(linked.map((row) => sizeOf(row.path)))
  return {
    id,
    name: basename(plan.primary),
    primary: plan.primary,
    base: plan.base ?? null,
    current: id === currentId,
    linked: linked.length,
    liveAgents: plan.liveAgents,
    safe: category(buckets.safe),
    review: category(buckets.review),
    inUse: category(buckets.inUse),
    total: wireSize(total),
  }
}

/** Sort the current workspace first, then by measured linked size, largest first. */
export function sortWorkspaces(rows: readonly WireWorkspace[]): WireWorkspace[] {
  return [...rows].sort((left, right) => {
    if (left.current !== right.current) return left.current ? -1 : 1
    const leftBytes = left.total?.bytes ?? -1
    const rightBytes = right.total?.bytes ?? -1
    if (leftBytes !== rightBytes) return rightBytes - leftBytes
    return left.name.localeCompare(right.name)
  })
}

/** Build the overview payload over already-read plans. */
export function overviewPayload(
  workspaces: readonly {
    readonly id: string
    readonly plan: RepositoryPlan
    readonly sizeOf: (path: string) => SizeMeasurement | undefined
  }[],
  currentId: string | null,
): OverviewPayload {
  const rows = workspaces.map((workspace) =>
    overviewRow(workspace.plan, workspace.id, currentId, workspace.sizeOf),
  )
  return { current: currentId, workspaces: sortWorkspaces(rows) }
}
