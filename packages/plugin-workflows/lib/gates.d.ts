import type { Definition, Step } from './definitions.js';
import type { EvidenceCheck, EvidenceContext } from './evidence.js';
import type { WorkflowReceipt } from './receipts.js';
import { type WorkflowRun } from './runs.js';
import { type SteerTarget } from './steer.js';
/**
 * The turn-close gate. It refuses a root turn close while the run has an open
 * `blockTurnClose` step that this engine owns; a deferred step never steers.
 * The refusal is bounded by `maxBlocks`; after the cap the close is allowed
 * exactly once and recorded as a visible VIOLATION, not a pass. A run that
 * reached its owned review step has no refusal budget that releases the close:
 * while a due review unit has no live review the close is refused, and while
 * every due unit has a live review the close is the waiting close (no
 * VIOLATION). Its refusals are delivered under the caller's per-turn budget:
 * after that bound the refusal no longer holds the turn, and the run stays
 * open. An internal error fails open so a plugin fault can never trap a turn.
 */
/**
 * The per-turn delivery budget for review refusals, owned by the turn-close
 * listener. A review site submits a message only while `remaining()` is
 * positive and calls `spend()` for each one; without a delivery object (direct
 * gate calls and tests) the delivery is unbounded.
 */
export interface ReviewDelivery {
    remaining(): number;
    spend(): void;
}
/** One session's per-turn review-refusal delivery count, held by the listener. */
export interface ReviewDeliveryState {
    readonly turn: number;
    readonly cap: number;
    used: number;
}
/**
 * One site's view of the session's per-turn review-refusal budget. The cap
 * belongs to the first site that actually submits a refusal: reading
 * `remaining()` fixes nothing, so an unrelated definition that refuses nothing
 * can never raise the bound of the definition that does. A new turn starts a
 * fresh budget.
 */
export declare function reviewDeliveryFor(states: Map<string, ReviewDeliveryState>, session: string, turn: number, maxBlocks: number): ReviewDelivery;
export type TurnCloseOutcome = {
    readonly kind: 'allow';
    readonly run: WorkflowRun;
    readonly reason: string;
} | {
    readonly kind: 'refuse';
    readonly run: WorkflowRun;
    readonly stepId: string;
    readonly text: string;
    /** Whether the refusal holds this turn open; false after the delivery bound. */
    readonly hold: boolean;
} | {
    readonly kind: 'violation';
    readonly run: WorkflowRun;
    readonly detail: string;
};
/** The due review units a review run owes, as the host resolved them after dispatch. */
export interface ReviewCloseInput {
    /** Due units without a live review; each entry is a ready steer with its start action. */
    readonly uncovered: readonly string[];
    /** The live review run ids that cover a due unit. */
    readonly live: readonly string[];
    /** A failed dispatch the refusal must name, when the host attempted one. */
    readonly failure?: string;
}
/**
 * The label a non-review `nonCritical` step records when its turn-close budget
 * is exhausted: the run closes without its evidence and never counts as a pass.
 * A run containing an owned review step never reaches this settlement.
 */
export declare const SOFT_SETTLEMENT = "completed-soft";
/** Whether a run was released by the soft settlement: terminal without a pass. */
export declare function isSoftSettled(run: WorkflowRun): boolean;
/**
 * Whether a stored run may be replaced by an incoming state. A completed-soft
 * run is terminal without its review: a late reviewer publication must never
 * restore its open step or drop the recorded settlement violation.
 */
export declare function runReplaceable(current: WorkflowRun, incoming: WorkflowRun): boolean;
export interface TurnCloseInput {
    readonly run: WorkflowRun;
    readonly definition: Definition;
    readonly agent: SteerTarget;
    readonly evidenceContext: EvidenceContext;
    readonly turn: number;
    readonly maxBlocks: number;
    readonly origin?: 'root' | 'subagent';
    /** The legacy plugins the profile installs. */
    readonly installedLegacy: ReadonlySet<string>;
    /** `${plugin}/signal` entries that would actually steer; absent means installed = enabled. */
    readonly enabledLegacy?: ReadonlySet<string>;
    /** The owned completion-coverage decision for this turn, when it applies. */
    readonly completion?: {
        readonly ok: boolean;
        readonly text?: string;
    };
    /** The owned checkpoint remedy/age decision for this turn, when it applies. */
    readonly checkpointIssue?: {
        readonly text: string;
    };
    /**
     * The failed review steps whose current record is a contract-matching ERROR,
     * as verified by the host before the close. Absent means no failure is
     * provisional, so a recordless failure keeps the close blocked. Unused for a
     * run with an owned review step: that run takes the uncapped review path.
     */
    readonly provisionalReviews?: ReadonlySet<string>;
    /** The owned review obligation of a review run, resolved by the host. */
    readonly review?: ReviewCloseInput;
    /** The caller's per-turn review-refusal delivery budget. */
    readonly delivery?: ReviewDelivery;
    readonly now?: number;
    readonly onError?: (error: unknown) => void;
}
/**
 * The first open `blockTurnClose` owned step, unless an earlier open step is
 * deferred or a failed review step holds the sequence: an unresolved deferred
 * prerequisite stops the selection (the legacy gate is the only steer for it),
 * and only a provisional review failure (a contract-matching current ERROR
 * record) allows the close without opening a later step.
 */
export declare function selectBlockingStep(run: WorkflowRun, definition: Definition, installedLegacy: ReadonlySet<string>, enabledLegacy?: ReadonlySet<string>, provisionalReviews?: ReadonlySet<string>): Step | undefined;
/** Evaluate one root turn stop. */
export declare function evaluateTurnClose(input: TurnCloseInput): TurnCloseOutcome;
export type IntakeGateDecision = {
    readonly kind: 'allow';
    readonly reason: string;
    readonly runId?: string;
} | {
    readonly kind: 'deny';
    readonly reason: string;
    readonly action: 'started' | 'resumed' | 'adopt';
    readonly runId?: string;
    readonly stepId?: string;
};
export interface IntakeGateInput {
    readonly name: string;
    readonly session: string;
    readonly workspace: string;
    readonly callId?: string;
    /** The matched definition that declares the intake gate. */
    readonly definition: Definition;
    /** Every authenticated run in the workspace. */
    readonly runs: readonly WorkflowRun[];
    /** Every verified receipt in the workspace. */
    readonly receipts: readonly WorkflowReceipt[];
    /** Host-owned call ids the gate may dispatch. */
    readonly ownedCallIds: ReadonlySet<string>;
    readonly changeExists: boolean;
    readonly startRun: (definition: Definition, name: string) => Promise<{
        runId: string;
    }>;
    readonly resumeRun: (runId: string) => Promise<{
        stepId: string;
    }>;
}
/**
 * The pre-execute intake gate, in the required order: an authenticated
 * completed run or receipt allows; an owned create-change call allows; a
 * resumable intake resumes and is refused; an existing change directory is
 * redirected to adoption; otherwise the run starts and the call is refused.
 */
export declare function evaluateIntakeGate(input: IntakeGateInput): Promise<IntakeGateDecision>;
export interface DeferredStepInput {
    readonly run: WorkflowRun;
    readonly definition: Definition;
    readonly stepId: string;
    readonly installedLegacy: ReadonlySet<string>;
    /** `${plugin}/${signal}` entries that would actually steer. */
    readonly enabledLegacy?: ReadonlySet<string>;
    /** The existing legacy reader; it never dispatches an executor. */
    readonly readRecord: (step: Step) => Promise<EvidenceCheck>;
    readonly now?: number;
}
export interface DeferredStepResult {
    readonly run: WorkflowRun;
    /** A deferred step never dispatches its declared executor. */
    readonly dispatched: false;
    /** A deferred step never steers; the legacy gate is the only steer. */
    readonly steered: false;
    readonly stepId: string;
}
/**
 * Run one deferred step at runtime. It reads the existing legacy record,
 * updates its own step, and never dispatches its executor or steers. A missing
 * or mismatched record leaves the step open and the run blocked for visibility;
 * the legacy gate alone is still the enforcing path.
 */
export declare function runDeferredStep(input: DeferredStepInput): Promise<DeferredStepResult>;
/** The host-owned directories and store a model write may never target. */
export declare const PROTECTED_WRITE_PREFIXES: readonly [".dsh/workflows/definitions/", ".dsh/workflows/approved.json", ".dsh/workflows/receipts/", ".dsh/workflows/runs/"];
export interface FileWriteIntent {
    readonly tool: string;
    /** Every non-empty path-like argument the tool may consume. */
    readonly paths: readonly string[];
    /** Two different targets are named; the guard must not guess which is written. */
    readonly conflict: boolean;
}
/** The file-write intent of one tool execution, when it is a recognized write. */
export declare function recognizeFileWrite(exec: {
    readonly name: string;
    readonly arguments?: unknown;
}): FileWriteIntent | undefined;
export interface AuthorizationWriteInput {
    readonly workspace: string;
    readonly exec: {
        readonly name: string;
        readonly arguments?: unknown;
    };
    /** The host-owned call ids; only their writes may reach the protected paths. */
    readonly ownedCallIds: ReadonlySet<string>;
    readonly callId?: string;
}
/**
 * The pre-execute authorization write guard. A model-originated write to a
 * definition, the approval store, a receipt, or a run file is refused; an
 * owned host call is allowed. Returns undefined when the call is untouched.
 */
export declare function authorizationWriteDecision(input: AuthorizationWriteInput): {
    readonly kind: 'allow';
} | {
    readonly kind: 'deny';
    readonly reason: string;
} | undefined;
export interface ArchiveGateInput {
    readonly change: string;
    /** Whether a run file failed authentication; a tampered store fails closed. */
    readonly tamperedRuns?: boolean;
    /** Every authenticated run in the workspace. */
    readonly runs: readonly WorkflowRun[];
    /** Every verified receipt in the workspace. */
    readonly receipts: readonly WorkflowReceipt[];
    /** The whole-spec `PASS` record, already verified against the current digest. */
    readonly specRecord: EvidenceCheck;
    /**
     * The change artifact eligibility — a delta spec or `skip_specs: true` —
     * rechecked after the record. A change with neither is never archivable.
     */
    readonly specEligibility?: EvidenceCheck;
    /** The owned per-task portable PASS coverage, computed from the workspace. */
    readonly taskReview?: {
        readonly ok: boolean;
        readonly text?: string;
    };
    /**
     * The required integration review once the task list is complete: its current
     * PASS is missing or stale. Absent when the list is incomplete or the review
     * is deferred to a legacy source; the user-clicked archive never reaches here.
     */
    readonly integrationReview?: {
        readonly ok: boolean;
        readonly text?: string;
    };
}
export type ArchiveGateDecision = {
    readonly kind: 'allow';
    readonly reason: string;
} | {
    readonly kind: 'deny';
    readonly reason: string;
};
/**
 * The archive gate. It refuses while a related run has an open required step,
 * no authenticated completed intake run and no verified receipt exist, or the
 * current whole-spec PASS record is missing or stale. A text claim is never an
 * input; only the authenticated run, receipt, and record can allow.
 */
export declare function evaluateArchiveGate(input: ArchiveGateInput): ArchiveGateDecision;
/** Parity-facing progress decision shared with the engine-owned gate. */
export interface ProgressParityInput {
    readonly codeChanged: boolean;
    readonly tickedReviewed: boolean;
    readonly note?: {
        readonly digest?: string;
        readonly currentDigest?: string;
    };
}
export interface ParityGateDecision {
    readonly decision: 'allow' | 'refuse';
    readonly reason: string;
}
export declare function evaluateProgressParity(input: ProgressParityInput): ParityGateDecision;
/** Parity-facing lane decision shared with the engine-owned gate. */
export interface LaneParityInput {
    readonly plan: string;
    /** The lead worktree root the mixed path forms resolve against. */
    readonly workspace?: string;
    readonly ticked: readonly string[];
    /** Lane titles a live matching tagged start assigned. */
    readonly assigned: readonly string[];
    readonly implementationChanged: boolean;
    /** The one lead lane current from a running checkpoint lane or a lead-owned note. */
    readonly current?: readonly string[];
    /** Headings whose matching checkpoint lane is blocked or has an unmet dependency. */
    readonly blocked?: readonly string[];
    /** Middle lanes a serial note with a shared `resource:` decided. */
    readonly serial?: readonly string[];
}
/** One lane the lane gate reports, with its owned paths and plan position. */
export interface LaneParityLane {
    readonly n: number;
    readonly title: string;
    readonly owned: readonly string[];
    readonly mode: 'read' | 'write';
    readonly resources: readonly string[];
}
/** One overlap refusal, naming both headings and the observable remedy. */
export interface LaneOverlap {
    readonly left: LaneParityLane;
    readonly right: LaneParityLane;
}
/** Whether one owned path covers the other, with a `**` segment matching any depth. */
export declare function laneScopeContains(outer: string, inner: string): boolean;
/**
 * The plan-level lane gate. It reports every unassigned non-serial lane with
 * owned paths, including exactly one, and never offers a `blockedBy` remedy it
 * cannot observe: overlapping headings are refused with the merge remedy only.
 * A plan tail is the final `serial` heading naming a resource; it is excluded
 * while an earlier unfinished lane remains. A heading matched to a
 * checkpoint-blocked lane is suppressed. The gate fails open on a plan without
 * level-2 headings and never reports a lane without owned paths; no refusal is
 * produced on a turn that neither ticked a task nor changed implementation
 * files.
 */
export declare function evaluateLaneParity(input: LaneParityInput): ParityGateDecision & {
    readonly lanes?: readonly LaneParityLane[];
    readonly overlap?: LaneOverlap;
};
