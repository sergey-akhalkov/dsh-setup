import type { PlannedWorktree, RepositoryPlan } from './policy.js';
import type { OverviewPayload, WireWorkspace } from './routes.js';
import type { SizeMeasurement } from './sizes.js';
/**
 * The Workspaces overview: one row per repository known to the Host. The
 * identifier is issued by the Host from the Git common directory, so it is
 * stable across a session and cannot be a caller-supplied path. Linked rows are
 * split into `safe`, `review`, and `inUse`; the primary checkout is excluded
 * from every linked total.
 */
/** A stable, opaque Host-issued workspace id. */
export declare function workspaceId(commonDir: string): string;
/** Which cleanup bucket a row belongs to for sizes and counts. */
export type CleanupBucket = 'safe' | 'review' | 'inUse';
/**
 * Safe rows are one-click removable; review rows need an explicit
 * confirmation; in-use and permanently protected rows cannot be selected. A
 * live turn makes every row of its workspace in use.
 */
export declare function cleanupBucket(row: PlannedWorktree, liveAgents: number): CleanupBucket;
/** Build one overview row from a planned repository and its cached measurements. */
export declare function overviewRow(plan: RepositoryPlan, id: string, currentId: string | null, sizeOf: (path: string) => SizeMeasurement | undefined): WireWorkspace;
/** Sort the current workspace first, then by measured linked size, largest first. */
export declare function sortWorkspaces(rows: readonly WireWorkspace[]): WireWorkspace[];
/** Build the overview payload over already-read plans. */
export declare function overviewPayload(workspaces: readonly {
    readonly id: string;
    readonly plan: RepositoryPlan;
    readonly sizeOf: (path: string) => SizeMeasurement | undefined;
}[], currentId: string | null): OverviewPayload;
