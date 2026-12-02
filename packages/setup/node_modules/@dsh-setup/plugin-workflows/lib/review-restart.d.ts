import type { Definition, Step } from './definitions.js';
import { type WorkflowRun } from './runs.js';
/**
 * The restart cleanup: a fresh review round supersedes the interrupted runs of
 * its own unit. Recovery already marked them interrupted; this write settles
 * them cancelled with a bounded reason and publishes no review record. The
 * module takes its store and lock through deps so the capture-then-lock ordering
 * is testable without the host.
 */ /** The bounded reason a fresh round records when it supersedes a restart. */
export declare const RESTART_SUPERSEDE_REASON = "superseded by a fresh review round after a host restart";
/**
 * The stable review key a start selection names. A section run's context
 * carries its section key; a per-task run carries its task id; a whole-scope
 * run only its phase. Every resume decision compares this one key.
 */
export declare function reviewKeyOfContext(step: Step, context: Readonly<Record<string, unknown>>): string | undefined;
/**
 * The review rule and store a run recorded at start: the signed top-level
 * fields, or the earlier build's values inside the signed context. Undefined
 * means the identity is unverifiable and is never guessed.
 */
export declare function recordedReviewIdentity(run: WorkflowRun): {
    readonly rule?: string;
    readonly store?: string;
};
/**
 * The unit's authoritative record as a tri-state read. A missing file is
 * absent; an unreadable, oversized, or malformed file is unreadable, never
 * absent, so a temporarily locked verdict cannot make its publisher look
 * verdict-less. A valid record of another rule or unit is foreign. The store
 * defaults to the selected step's; a caller reconciling an attempt passes the
 * store the run recorded so a record published before a store move is seen.
 */
export type UnitReviewRecordState = {
    readonly kind: 'absent';
} | {
    readonly kind: 'unreadable';
} | {
    readonly kind: 'foreign';
    readonly record: Record<string, unknown>;
} | {
    readonly kind: 'record';
    readonly record: Record<string, unknown>;
};
export declare function unitReviewRecordState(workspace: string, definition: Definition, step: Step, change: string, recordId?: string, store?: string): Promise<UnitReviewRecordState>;
/** The unit's authoritative local record, read tolerantly; absent or malformed is undefined. */
export declare function readUnitReviewRecord(workspace: string, definition: Definition, step: Step, change: string, recordId?: string, store?: string): Promise<Record<string, unknown> | undefined>;
/** The publication state: the publisher's run id, or an unreadable record to defer on. */
export declare function publishedReviewState(workspace: string, definition: Definition, step: Step, change: string, recordId?: string, store?: string): Promise<{
    readonly runId?: string;
    readonly unreadable: boolean;
}>;
/** The run id the unit's authoritative record names as publisher, if readable. */
export declare function publishedReviewRunId(workspace: string, definition: Definition, step: Step, change: string, recordId?: string, store?: string): Promise<string | undefined>;
/**
 * The one resume predicate used by discovery and by the authenticated read
 * under the run lock. A legacy run without a captured key is checked only when
 * its recorded definition version matches the loaded one.
 */
export declare function resumeCandidateMatches(input: {
    readonly run: WorkflowRun;
    readonly definition: Definition;
    readonly definitionVersion: number;
    readonly session: string;
    readonly step: Step;
    readonly reviewKey: string;
    readonly publishedRunId?: string;
}): boolean;
/**
 * The newest interrupted run of one review unit a start may resume in place,
 * optionally pinned to one explicit retry's id. The same predicate is used for
 * a pinned target as for discovery, so the signed key and the definition
 * version guard are never bypassed.
 */
export declare function resumeCandidateFor(input: {
    readonly runs: readonly WorkflowRun[];
    readonly definition: Definition;
    readonly definitionVersion: number;
    readonly session: string;
    readonly step: Step;
    readonly reviewKey: string;
    readonly publishedRunId?: string;
    readonly targetId?: string;
}): WorkflowRun | undefined;
export interface RestartSupersedeDeps {
    readonly definitions: readonly Definition[];
    readonly listRuns: () => Promise<readonly WorkflowRun[]>;
    readonly readRun: (runId: string) => Promise<WorkflowRun | undefined>;
    readonly withRunLock: <T>(runId: string, action: () => Promise<T>) => Promise<T>;
    readonly writeRun: (run: WorkflowRun, prior: WorkflowRun) => Promise<void>;
    readonly now: () => number;
}
export interface RestartSupersedeInput {
    readonly change: string;
    readonly scope: 'whole' | 'task';
    readonly rule: string;
    /** The record store this unit writes; the rule and the store are separate facts. */
    readonly store: string;
    /** The loaded definition whose fresh round supersedes: the same store and rule. */
    readonly definitionId: string;
    readonly definitionVersion: number;
    /** The stable unit key of the fresh round; a same-section predecessor still matches. */
    readonly unitKey: string;
    readonly taskIds: readonly string[];
    readonly freshRunId: string;
    /** The originating turn's cancellation: a stop during the lock wait writes nothing. */
    readonly cancelled?: () => boolean;
}
export declare function supersedeInterruptedReviews(deps: RestartSupersedeDeps, input: RestartSupersedeInput): Promise<void>;
