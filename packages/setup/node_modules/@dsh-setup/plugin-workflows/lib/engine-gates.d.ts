import type { Definition } from './definitions.js';
import { type ToolCallObservation } from './evidence.js';
import { type LaneParityLane } from './gates.js';
import { type GitRunner } from './git.js';
import { type ProgressNote } from './notes.js';
import { type ReviewUnit, type ReviewUnitSettlement, type ReviewUnitTextOptions } from './parity.js';
import { type TaskLaneView } from './tasks.js';
export type { ReviewUnit };
/** Resolve one due unit's stored non-PASS verdict, or undefined when none is settled. */
export type ReviewUnitSettlementResolver = (change: string, unit: ReviewUnit) => Promise<ReviewUnitSettlement | undefined>;
/**
 * The engine-owned gates: work progress, lane assignment, and goal completion.
 * Their decisions are the parity tables (`evaluateProgressParity`,
 * `evaluateLaneParity`), shared with the tracked parity report; this module only
 * gathers the evidence each decision needs. The host owns these gates; only the
 * checkpoint and verification definitions keep a legacy source.
 */
export interface GateEvidence {
    readonly workspace: string;
    readonly change: string;
    /** The session's observed tool calls, bounded by the host. */
    readonly calls: readonly ToolCallObservation[];
    readonly turn?: number;
    readonly runGit?: GitRunner;
    /** The turn's newly checked task ids the host retained beyond its bounded buffer. */
    readonly retainedTicks?: readonly string[];
}
export interface GateDecision {
    readonly decision: 'allow' | 'refuse';
    /** One line naming the refusal cause. */
    readonly reason: string;
    /** The ready-to-paste remedy a steer prints; present on a refusal. */
    readonly steer?: string;
}
/** The active change names; the archive collection is not an active change. */
export declare function activeChangeNames(workspace: string): Promise<Set<string>>;
/** The archived change names. `openspec archive` writes `<date>-<name>`, a supported manual move `<name>`. */
export declare function archivedChangeNames(workspace: string): Promise<Set<string>>;
/** Whether the turn wrote a non-documentation file. */
export declare function codeChangedThisTurn(calls: readonly ToolCallObservation[], workspace: string, turn: number | undefined): boolean;
/**
 * The checked task ids one successful canonical `tasks.md` write newly ticks,
 * attributed to its change.
 */
export declare function taskTicksOf(workspace: string, call: ToolCallObservation): {
    readonly change: string;
    readonly taskIds: string[];
} | undefined;
/** The task ids one turn's canonical `tasks.md` writes newly checked. */
export declare function newlyCheckedTaskIds(calls: readonly ToolCallObservation[], workspace: string, change: string, turn: number | undefined): string[];
/**
 * Whether one task has a matching task-review PASS/ERROR record in the
 * workflow store. The review step's own evidence accepts either verdict; only
 * the review units below require a PASS.
 */
export declare function taskReviewEvidence(workspace: string, change: string, taskId: string): Promise<boolean>;
/**
 * The lane-first review units of one change: every checked task in a resolvable
 * level-2 section without a current PASS is one unit covering every checked task
 * of that section. A task outside any section, or in a section the start path
 * cannot resolve, keeps its per-task unit. Only `PASS` is coverage, so a
 * `FINDINGS` or `ERROR` record keeps the unit due. Undefined when the plan is
 * unreadable.
 */
export declare function reviewUnits(workspace: string, change: string, settledOf?: ReviewUnitSettlementResolver): Promise<ReviewUnit[] | undefined>;
/**
 * The one-line lane unit: the section key with its covered and missing task
 * numbers (or the single task), the live runs that already cover it, and the
 * start action that covers the rest. Lane-first: only a PASS clears a unit, so
 * the text names a PASS where the review step's own evidence accepts ERROR too.
 * A settled non-PASS unit names its verdict, digest, and record instead of a
 * missing PASS, and its remedy is the explicit fresh round.
 * The completion coverage keeps its portable-approval formatter in parity.ts.
 */
export declare function reviewUnitText(change: string, unit: ReviewUnit, options?: ReviewUnitTextOptions): string;
/**
 * The compact status form of one due unit: every due lane fits the delivered
 * status budget, so the title is omitted and the covered/missing task numbers
 * stay. Built from the same coverage as `reviewUnitText`.
 */
export declare function reviewUnitSummary(change: string, unit: ReviewUnit, options?: ReviewUnitTextOptions): string;
/**
 * The selected unit of one task-review run, rendered for an intermediate close:
 * a run whose review step is still open names its section and missing tasks
 * even while unchecked tasks remain (the completion coverage only speaks once
 * every task is checked).
 */
export declare function reviewRunSteer(workspace: string, change: string, context: Readonly<Record<string, unknown>>, options?: ReviewUnitTextOptions): Promise<string | undefined>;
export interface ProgressGateInput extends GateEvidence {
    readonly codeChanged: boolean;
}
/**
 * The owned work-progress gate: a code-changing turn needs a newly checked and
 * reviewed task that is still checked, or a note whose digest matches the
 * current worktree. A stale note, a note for a completed task, and a note from
 * another path refuse.
 */
export declare function evaluateOwnedProgressGate(input: ProgressGateInput): Promise<GateDecision>;
/** One worker-start tag: a plan lane key or an ad-hoc checkpoint lane key. */
export interface LaneStartTag {
    readonly kind: 'plan' | 'checkpoint';
    /** The exact normalized tag text, for deduplication. */
    readonly text: string;
    readonly change?: string;
    readonly n?: number;
    readonly checkpointId?: string;
    readonly laneId?: string;
}
/** Every distinct tag in a worker start's name or description. */
export declare function startTagsOf(argumentsValue: Readonly<Record<string, unknown>>): LaneStartTag[];
/**
 * The one tag of a successful worker start, or undefined for any other call or
 * a call carrying two tags. The prompt is not a field: a mention there assigns
 * nothing.
 */
export declare function workerStartTag(name: string, ok: boolean, argumentsValue: Readonly<Record<string, unknown>>): LaneStartTag | undefined;
/** A stable lane fingerprint: the plan heading identity, never its position alone. */
export declare function laneFingerprint(change: string, lane: TaskLaneView): string;
/** A stable ad-hoc lane fingerprint: id, scope, mode, and owner. */
export declare function adHocLaneFingerprint(lane: {
    readonly id: string;
    readonly owner: string;
    readonly scope: readonly string[];
    readonly mode: string;
}): string;
/** One session-scoped assignment of a lane to a live worker. */
export interface LaneAssignment {
    /** The lane title for a plan lane, or the lane id for an ad-hoc lane. */
    readonly laneKey: string;
    readonly fingerprint: string;
    /** The live child handle (the subagent name or session id). */
    readonly handle: string;
    readonly callId: string;
    readonly mode: 'read' | 'write';
    /** The canonical worktree root, for a write lane. */
    readonly root?: string;
}
/** The canonical absolute root of one `cwd` value, or undefined when absent. */
export declare function canonicalLaneRoot(workspace: string, cwd: unknown): string | undefined;
/**
 * Why a write lane's `cwd` is not a distinct checkout: it is the lead root or a
 * subdirectory of it. A different root from another live lane is checked by the
 * caller against the reservation record.
 */
export declare function writeRootIssue(workspace: string, root: string): string | undefined;
/** The tag text one plan lane's worker start must carry. */
export declare function planLaneTag(change: string, lane: {
    readonly n: number;
}): string;
/** How one lane was satisfied for the session: a tagged worker or a serial note. */
export type LaneDecision = 'assigned' | 'serial';
/**
 * Forget decisions for lanes that disappeared, lost their tasks, or completed.
 * A completed or removed lane also drops its own session's persisted serial
 * note, even when the decision map is empty as it is after a host reload, so
 * reopening the lane needs fresh evidence instead of the old note. A renamed
 * lane is a new title and therefore a new, unassigned lane. An unreadable plan
 * keeps the decisions: the gate already fails open there.
 */
export declare function pruneLaneDecisions(workspace: string, change: string, decisions: Map<string, LaneDecision>, note: {
    readonly session: string;
}): Promise<void>;
export interface LaneGateInput extends GateEvidence {
    readonly codeChanged: boolean;
    /** The calling session; its own live assignments and session-bound notes decide. */
    readonly session: string;
    /**
     * The session's live lane assignments, kept beyond the bounded tool buffer.
     * The host records one only for a live matching child and a distinct write
     * root; a renamed heading or an exited worker leaves the lane unassigned.
     */
    readonly assignments?: readonly LaneAssignment[];
}
export interface LaneGateDecision extends GateDecision {
    readonly lanes?: readonly LaneParityLane[];
}
/** The current from a running lead-owned checkpoint lane or a lead-owned note. */
export interface LanePlanEvidence {
    readonly current: readonly string[];
    readonly blocked: readonly string[];
    readonly serial: readonly string[];
}
/**
 * The current, blocked, and serial lane evidence for one close. The newest
 * checkpoint up to the turn supplies the lead lane and the blocked headings; a
 * note decides serial only when another runnable lane names the same resource.
 */
export declare function lanePlanEvidence(workspace: string, change: string, session: string, turn: number | undefined, note: ProgressNote | undefined): Promise<LanePlanEvidence>;
/**
 * The owned lane-assignment gate. An assignment is a live tagged worker whose
 * fingerprint still matches the heading; a serial note decides a lane only when
 * another runnable lane names the same `resource:` entry. The gate fails open on
 * an unreadable plan, a plan without level-2 headings, and a lane without owned
 * paths, and reports exactly one remaining lane.
 */
export declare function evaluateOwnedLaneGate(input: LaneGateInput): Promise<LaneGateDecision>;
export interface GoalGuardInput {
    readonly workspace: string;
    readonly definitions: readonly Definition[];
    readonly exec: {
        readonly name: string;
        readonly arguments?: unknown;
    };
}
/**
 * The goal-complete guard: completing a goal is refused while an active change
 * has a checked task without a portable task-review PASS. The check is the same
 * portable-approval coverage the archive gate uses.
 */
export declare function goalCompletionRefusal(input: GoalGuardInput): Promise<string | undefined>;
