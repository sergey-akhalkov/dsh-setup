/**
 * The worktree-root reservation both installed lane guards share. It is a
 * workspace file so a workflows-only installation (no goal-continuity) and a
 * full installation see the same record; the format is duplicated in
 * `plugin-workflows` on purpose, because the two plugins never import each
 * other at runtime.
 *
 * Every transaction holds a filesystem lock directory shared by both copies.
 * A failed read, a malformed document, or a failed write is an error the guard
 * must refuse on: an unverified reservation never authorizes a writer.
 */
export declare const LANE_ROOTS_PATH = ".dsh/lane-roots.json";
/** One reserved root: pending until its child starts, released on failure or exit. */
export interface LaneRootReservation {
    readonly root: string;
    readonly callId: string;
    readonly laneKey: string;
    readonly session: string;
    readonly status: 'pending' | 'live';
    readonly child?: string;
    readonly at: number;
    readonly updatedAt: number;
}
/** The reservation store could not be read, locked, or written. */
export declare class LaneRootStoreError extends Error {
    readonly name = "LaneRootStoreError";
}
export type LaneRootReservationResult = {
    readonly ok: true;
    readonly store: string;
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * Reserve one canonical root for one start call. The same call may reserve
 * again; a different pending or live call on that root is denied. A storage
 * failure is thrown as `LaneRootStoreError`, so the caller refuses the launch.
 */
export declare function reserveLaneRoot(workspace: string, input: {
    readonly root: string;
    readonly callId: string;
    readonly laneKey: string;
    readonly session: string;
}, options?: {
    readonly ownerWriter?: (path: string, text: string) => Promise<void>;
    readonly store?: string;
}): Promise<LaneRootReservationResult>;
/** Bind the reserved root to the live child handle once the start is observed. */
export declare function markLaneRootLive(workspace: string, callId: string, child: string, session?: string, store?: string): Promise<void>;
/** Release one call's reservation on failure or exit. */
export declare function releaseLaneRoot(workspace: string, callId: string, session?: string, store?: string): Promise<void>;
/** Release the reservation a live child held when it exits. */
export declare function releaseLaneRootByChild(workspace: string, child: string, session?: string, store?: string): Promise<void>;
/** Reserve a root, retrying briefly while another operation releases it. */
export declare function reserveLaneRootWhenFree(workspace: string, request: {
    readonly root: string;
    readonly callId: string;
    readonly laneKey: string;
    readonly session: string;
}, options?: {
    readonly store?: string;
}): Promise<Awaited<ReturnType<typeof reserveLaneRoot>>>;
/** The repository-wide store root the lane reservations live under. */
export declare function laneRootStoreRoot(workspace: string): Promise<string>;
/** The verified root a child holds in the durable store, if any. */
export declare function laneRootOfChild(workspace: string, child: string, session?: string): Promise<string | undefined>;
export type WorktreeCheck = {
    readonly root: string;
} | {
    readonly reason: string;
};
/**
 * The canonical root of one worker `cwd`, or why it is not a distinct linked
 * worktree of the lead's repository. `cwd` resolves against the session's own
 * directory, exactly as a subagent start does. A sibling subdirectory, an
 * ordinary directory outside the project, and a path in another repository are
 * all rejected before a writer can start there.
 */
export declare function linkedWorktreeRoot(sessionCwd: string, cwd: string): Promise<WorktreeCheck>;
