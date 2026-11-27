/**
 * The worktree-root reservation both installed lane guards share. It is a
 * workspace file so a workflows-only installation (no goal-continuity) and a
 * full installation see the same record; the format is duplicated in
 * `plugin-workflows` on purpose, because the two plugins never import each
 * other at runtime.
 *
 * shortcut: the read-modify-write is serialized per process only; a second
 * process racing the same root is not fenced, upgrade to a lockfile when two
 * hosts share one workspace.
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
}
export type LaneRootReservationResult = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly reason: string;
};
/**
 * Reserve one canonical root for one start call. The same call may reserve
 * again; a different pending or live call on that root is denied.
 */
export declare function reserveLaneRoot(workspace: string, input: {
    readonly root: string;
    readonly callId: string;
    readonly laneKey: string;
    readonly session: string;
}): Promise<LaneRootReservationResult>;
/** Bind the reserved root to the live child handle once the start is observed. */
export declare function markLaneRootLive(workspace: string, callId: string, child: string): Promise<void>;
/** Release one call's reservation on failure or exit. */
export declare function releaseLaneRoot(workspace: string, callId: string): Promise<void>;
/** Release the reservation a live child held when it exits. */
export declare function releaseLaneRootByChild(workspace: string, child: string): Promise<void>;
