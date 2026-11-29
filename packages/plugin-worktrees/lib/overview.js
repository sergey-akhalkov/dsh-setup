import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { aggregateSizes } from './sizes.js';
/**
 * The Workspaces overview: one row per repository known to the Host. The
 * identifier is issued by the Host from the Git common directory, so it is
 * stable across a session and cannot be a caller-supplied path. Linked rows are
 * split into `safe`, `review`, and `inUse`; the primary checkout is excluded
 * from every linked total.
 */
/** A stable, opaque Host-issued workspace id. */
export function workspaceId(commonDir) {
    return createHash('sha256').update(commonDir).digest('hex').slice(0, 16);
}
/**
 * Safe rows are one-click removable; review rows need an explicit
 * confirmation; a row the Host cannot confirm (or one that is locked,
 * permanently protected, in use, or without ancestry) cannot be selected. The
 * overview and the cleanup sheet use this one classification.
 */
export function cleanupBucket(row, liveAgents, confirmable = true) {
    if (liveAgents > 0 || row.permanent)
        return 'inUse';
    if (row.safe)
        return 'safe';
    // A row without ancestry or without a Host-issued confirmation can never be
    // reviewed into a force delete.
    if (row.status === 'unknown-base' || !confirmable)
        return 'inUse';
    return 'review';
}
function iso(ms) {
    return new Date(ms).toISOString();
}
function wireSize(measurement) {
    if (measurement === undefined)
        return null;
    return {
        bytes: measurement.bytes,
        measuredAt: iso(measurement.measuredAt),
        partial: measurement.partial,
        ...(measurement.reason === undefined ? {} : { reason: measurement.reason }),
    };
}
/** Build one overview row from a planned repository and its cached measurements. */
export function overviewRow(plan, id, currentId, sizeOf, isConfirmable = () => true) {
    const linked = plan.worktrees.filter((row) => !row.primary);
    const buckets = {
        safe: { count: 0, sizes: [] },
        review: { count: 0, sizes: [] },
        inUse: { count: 0, sizes: [] },
    };
    const totalSizes = [];
    for (const row of linked) {
        const bucket = buckets[cleanupBucket(row, plan.liveAgents, isConfirmable(row))];
        bucket.count += 1;
        // Every linked row contributes a slot: an unmeasured checkout makes the
        // category and workspace totals partial, never an exact smaller number.
        const size = sizeOf(row.path);
        bucket.sizes.push(size);
        totalSizes.push(size);
    }
    const category = (bucket) => ({
        count: bucket.count,
        size: wireSize(aggregateSizes(bucket.sizes)),
    });
    const total = aggregateSizes(totalSizes);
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
    };
}
/** Sort the current workspace first, then by measured linked size, largest first. */
export function sortWorkspaces(rows) {
    return [...rows].sort((left, right) => {
        if (left.current !== right.current)
            return left.current ? -1 : 1;
        const leftBytes = left.total?.bytes ?? -1;
        const rightBytes = right.total?.bytes ?? -1;
        if (leftBytes !== rightBytes)
            return rightBytes - leftBytes;
        return left.name.localeCompare(right.name);
    });
}
/** Build the overview payload over already-read plans. */
export function overviewPayload(workspaces, currentId) {
    const rows = workspaces.map((workspace) => overviewRow(workspace.plan, workspace.id, currentId, workspace.sizeOf, workspace.isConfirmable));
    return { current: currentId, workspaces: sortWorkspaces(rows) };
}
