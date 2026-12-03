/**
 * One worker-start tag and the lane fingerprint both lane gates compare. The
 * workflows plan gate and the shipped checkpoint close share this module; the
 * goal-continuity package has its own copy because the plugins never import
 * each other at runtime.
 */
/** A plan lane id names the change and the heading position: `<change>#<n>`. */
export declare const PLAN_LANE_ID: RegExp;
/** An ad-hoc lane id is a short name; the checkpoint tool validates this same form. */
export declare const LANE_ID: RegExp;
export interface LaneStartTag {
    readonly kind: 'plan' | 'checkpoint';
    /** The exact normalized tag text, for identity comparisons. */
    readonly text: string;
    readonly change?: string;
    readonly n?: number;
    readonly checkpointId?: string;
    readonly laneId?: string;
}
/**
 * Every tag occurrence in a worker start's name or description, in field order.
 * Occurrences are not collapsed: two identical tags are still two tags.
 */
export declare function startTagsOf(argumentsValue: Readonly<Record<string, unknown>>): LaneStartTag[];
/**
 * The one tag of a successful worker start. Two occurrences of the same tag are
 * two tags, so only a single occurrence is accepted; the prompt assigns nothing.
 */
export declare const WORKER_LANE_TOOLS: Set<string>;
export declare function workerStartTag(name: string, ok: boolean, argumentsValue: Readonly<Record<string, unknown>>): LaneStartTag | undefined;
/** A stable lane fingerprint: the plan heading identity, never its position alone. */
export declare function laneFingerprint(change: string, lane: {
    readonly title: string;
    readonly owned: readonly string[];
}): string;
/** The same fingerprint from a heading read by the workflow close. */
export declare function planHeadingFingerprint(change: string, heading: {
    readonly title: string;
    readonly owned: readonly string[];
}): string;
/** A stable ad-hoc lane fingerprint: id, scope, mode, and owner. */
export declare function adHocLaneFingerprint(lane: {
    readonly id: string;
    readonly owner: string;
    readonly scope: readonly string[];
    readonly mode: string;
}): string;
/** One session-scoped assignment of a lane to a live worker. */
export interface LaneAssignment {
    /** The plan heading title for a plan lane, or the lane id for an ad-hoc lane. */
    readonly laneKey: string;
    /** The exact `change#n` plan tag; absent for an ad-hoc lane. */
    readonly planTag?: string;
    /** The change a plan assignment belongs to; absent for an ad-hoc lane. */
    readonly change?: string;
    readonly fingerprint: string;
    /** The live child handle (the subagent name or session id). */
    readonly handle: string;
    readonly callId: string;
    readonly mode: 'read' | 'write';
    /** The owned path scopes this live worker actually holds. */
    readonly scope?: readonly string[];
    /** The canonical worktree root, for a write lane. */
    readonly root?: string;
}
/** The tag text one plan lane's worker start must carry. */
export declare function planLaneTag(change: string, lane: {
    readonly n: number;
}): string;
/** The tag text one checkpoint lane's worker start carries, for its identity. */
export declare function checkpointLaneTag(checkpointId: string, lane: {
    readonly id: string;
}): string;
/** Whether a tag names the full identity of one checkpoint lane. */
export declare function tagNamesLane(tag: LaneStartTag, checkpointId: string, lane: {
    readonly id: string;
}, change?: string): boolean;
/** A lane identity split into its plan change and position, or its ad-hoc id. */
export declare function laneIdentityOf(laneId: string): {
    change: string;
    n: number;
} | undefined;
/** Whether a string is a valid checkpoint record id. */
export declare function isCheckpointId(value: string): boolean;
