import { type ConcentratedFindingClass, type ResolvedReviewer, type ReviewRunInput, type ReviewRunResult } from './review.js';
import { type FailureClass, type QueueLimits, type SettledRunState } from './review-queue.js';
import { type WorkflowRun } from './runs.js';
/**
 * The engine-side review scheduler: it admits one prepared review immediately
 * (only a shared unit key waits), runs the review executor in the background,
 * persists the settled workflow run, and releases the frozen snapshot. A review
 * step stays open while its run is live, so the turn-close gate still refuses a
 * PASS-dependent close until the record exists.
 */
/** The re-prepared inputs of a queued review whose source set moved. */
export interface RepreparedReview {
    readonly kind: 'replaced';
    readonly prepared: ReviewRunInput['prepared'];
    readonly digest: string;
    readonly liveDigest: string;
    readonly task?: NonNullable<ReviewRunInput['task']>;
}
export type ReviewReprepareOutcome = {
    readonly kind: 'unchanged';
} | RepreparedReview;
export interface ScheduledReview {
    readonly workspace: string;
    readonly run: WorkflowRun;
    readonly request: ReviewRunInput;
    /** The dedupe facts: rule + change + task + digest + reviewer. */
    readonly rule: string;
    readonly change: string;
    readonly taskId?: string;
    /** The whole-scope record phase (`spec`, `integration`, ...). */
    readonly phase?: string;
    /** The stable snapshot path key; defaults to the run id. */
    readonly snapshotKey?: string;
    readonly digest: string;
    /** The digest known before the snapshot exists, for the live-admission key. */
    readonly liveDigest?: string;
    /**
     * Re-check the live source inputs when the entry becomes start-eligible. The
     * callback reports `unchanged`, or rebuilds once and returns the replacement;
     * it throws a classified failure when the inputs moved a second time.
     */
    readonly reprepare?: (reprepared: boolean) => Promise<ReviewReprepareOutcome>;
}
/** The host-owned operations the scheduler cannot perform alone. */
export interface ReviewSchedulerHost {
    persistRun: (workspace: string, run: WorkflowRun) => Promise<WorkflowRun>;
    /** Remove one unit checkout; a different owner in its lease is left alone. */
    discardSnapshot: (workspace: string, key: string, owner?: string) => Promise<void>;
    /**
     * Merge the attempt's unit thread from its actual working directory into the
     * durable map before the checkout is discarded. The final argument is the
     * settlement identity (run id + attempt) used to make a replay idempotent.
     * Best effort.
     */
    preserveThreads?: (workspace: string, key: string, reviewCwd: string, sequence: number, settlement?: string) => Promise<number | undefined | void>;
    /** Read the current review timeout when an attempt actually starts. */
    readTimeoutMs?: () => number;
    /** The next reviewer to try after a failed attempt, when the config declares one. */
    nextReviewer?: (reviewer: ResolvedReviewer) => ResolvedReviewer | undefined;
    /** Persist the bounded attempt facts on the stored review step of a run. */
    persistReviewAttempts?: (workspace: string, runId: string, stepId: string, attempts: number, failureClass?: FailureClass) => Promise<void>;
    onSettled?: (status: ReviewSettlementStatus) => void;
    /** Every terminal record this scheduler writes, before queue settlement bookkeeping. */
    onRecordedReview?: (workspace: string, result: ReviewRunResult, stepId?: string) => void;
}
/** One settled review's bounded facts, for the read-only review panel. */
export interface ReviewSettlementStatus {
    readonly workspace: string;
    /** The run identity the settlement belongs to; its context names the change. */
    readonly run: WorkflowRun;
    readonly state: SettledRunState;
    /** The transport attempt count that settled. */
    readonly attempt: number;
    /** The executing review step id the run settled. */
    readonly stepId: string;
    /** The reviewed-inputs digest the settled attempt bound, for coverage identity. */
    readonly digest?: string;
    /** The scoped worktree digest the attempt bound, for whole-scope coverage. */
    readonly scopeDigest?: string;
    /** Epoch milliseconds when the settlement was observed. */
    readonly settledAt: number;
    /** The verdict record's finding count; zero for a missing or ERROR record. */
    readonly findings: number;
    /** The bounded repeated finding classes; empty without a record. */
    readonly classes: readonly ConcentratedFindingClass[];
    readonly recordPath?: string;
    readonly verdict?: string;
}
export type ReviewAdmission = {
    readonly kind: 'accepted';
    readonly phase: string;
} | {
    readonly kind: 'duplicate';
    readonly runId: string;
};
export declare class ReviewScheduler {
    private readonly host;
    private readonly limits;
    private readonly queue;
    /** Every admitted entry by run id, so disposal can clean its snapshot up. */
    private readonly admitted;
    private disposed;
    /** The last settled result per run id, for a status read. */
    private readonly lastSettled;
    /** The current attempt's bounded assignment preview per run id, for the live panel. */
    private readonly previews;
    /** The reviewed-inputs digest each live attempt bound, for coverage identity. */
    private readonly digests;
    /** The scoped worktree digest each live attempt bound, for whole-scope identity. */
    private readonly scopeDigests;
    /** Live reviews by complete identity, so the host admits before a snapshot. */
    private readonly liveRuns;
    private readonly liveKeys;
    private readonly liveByRun;
    /** Runs fenced by a completed-soft settlement; their late verdict is discarded. */
    private readonly fenced;
    /** The portable approvals each attempt wrote, kept for a late fence. */
    private readonly attemptApprovals;
    private readonly recordLocks;
    private readonly approvalLocks;
    /** Rollbacks held until the approval lock can confirm the destination. */
    private readonly pendingRestores;
    /** Workspaces whose persisted rollback registry was already reloaded. */
    private readonly loadedRestores;
    /** Serialize the registry writes of one workspace so a reload reads one state. */
    private readonly restoreWrites;
    /** Runs a fence discarded: their saved approvals must never be restored. */
    private readonly fencedRuns;
    /** The run this process saw write each approval path, by workspace and path. */
    private readonly approvalOwners;
    /**
     * Fence a run that settled without its review (completed-soft): a queued
     * attempt is cancelled before it starts, and a late verdict is discarded
     * instead of publishing over the terminal run.
     */
    fence(runId: string): void;
    private recordKey;
    /** Serialize approval publication and rollback for one workspace. */
    private withApprovalLock;
    private withRecordLock;
    /** Remove a PASS record/approval a fenced settlement must not leave behind. */
    private discardFencedRecord;
    /**
     * Keep a rollback whose destination stayed unreadable. Only the retry, under
     * the workspace approval lock, may restore it or drop its staged copy, so a
     * successor that publishes in between is never overwritten. The registry file
     * carries it across a plugin reload, when this instance's timers are gone.
     */
    private holdPendingRestore;
    /** Drop one held rollback from memory and from its persisted registry. */
    private forgetPendingRestore;
    private schedulePendingRestore;
    /** Retry one held rollback under the workspace approval lock. */
    private retryPendingRestore;
    /** Restore the saved bytes by rename, then by an atomic temp write. */
    private restorePendingBytes;
    /** Drop the failed attempt's staged copy once its rollback is settled. */
    private dropStagedRestore;
    /** The bounded persisted entries one workspace owns. */
    private pendingRestoreEntries;
    /** Queue one atomic registry write; a failed write never fails the rollback. */
    private persistPendingRestores;
    /**
     * Reload a workspace's persisted rollbacks on the scheduler's first use of it
     * and reschedule them under the approval lock. A plugin reload disposes the
     * old instance, so only the file carries a held rollback across the gap.
     */
    private loadPendingRestores;
    private discardFencedRecordUnlocked;
    /** The live review of this workflow run, regardless of current input changes. */
    liveRunById(runId: string): WorkflowRun | undefined;
    /** The current attempt's bounded assignment preview, for the live panel. */
    previewFor(runId: string): string | undefined;
    /** The reviewed-inputs digest the current attempt bound, for coverage identity. */
    digestFor(runId: string): string | undefined;
    /** The scoped worktree digest the current attempt bound, for whole-scope identity. */
    scopeDigestFor(runId: string): string | undefined;
    /** The run already covering this review, before any snapshot is prepared. */
    liveRun(input: {
        workspace: string;
        rule: string;
        change: string;
        taskId?: string;
        phase?: string;
        digest?: string;
        reviewer?: string;
    }): WorkflowRun | undefined;
    /**
     * A live review of the same unit at any input digest, under any rule. Two
     * review rules on one change and unit share the unit's snapshot path (the
     * unit key omits the rule), so a successor must not prepare over a checkout
     * its predecessor is still reading: preparation waits for the settlement and
     * cleanup instead.
     */
    liveUnit(input: {
        workspace: string;
        rule: string;
        change: string;
        taskId?: string;
        phase?: string;
    }): WorkflowRun | undefined;
    /**
     * A live review of this change that already covers one of these task ids: a
     * pending section run covers its recorded `taskIds`, a per-task run its own
     * id. A run with exactly this coverage is this unit's own successor and is
     * left to the queue's identity check, so a retry is never blocked here. When
     * `definitionId` is given, an admission of that definition wins over a
     * foreign one that happens to intersect first.
     */
    liveCovering(workspace: string, change: string, taskIds: readonly string[], definitionId?: string): WorkflowRun | undefined;
    /**
     * An already-admitted review whose coverage intersects this entry's under a
     * different unit shape: a section and one of its covered tasks must not both
     * admit. Same-shape admissions keep their own identity (a successor attempt
     * for the same unit with a new digest is a legitimate new review).
     */
    private coveringEntry;
    constructor(limits: QueueLimits, host: ReviewSchedulerHost);
    /** The queue's start hook: start the target and report once it is live. */
    private start;
    /**
     * The settled verdict at the digest this attempt would review, if one exists:
     * a matching PASS is reused, and a FINDINGS or terminal ERROR settles the
     * unit. The record's own digest is computed by the same formula the attempt
     * would record, so a retry of unchanged inputs is recognized exactly.
     */
    private storedVerdictFor;
    /**
     * Settle the queued attempt from the stored record without a new reviewer.
     * Returns false when an unconsumed explicit request's PASS was rejected by
     * the step contract: no round published, so the caller dispatches.
     */
    private settleStoredVerdict;
    /** Re-check and re-prepare a queued entry's inputs exactly once. */
    private reprepareIfChanged;
    /** Settle a finished attempt: retry (publishing nothing) or publish once. */
    private finish;
    /** The request stamped with the transport attempts this settlement used. */
    private attemptRequest;
    /**
     * Attempt-specific thread evidence: trusted provider metadata wins; without
     * it the checkout's map is compared (never `resumed`) or the fields are omitted.
     */
    private withThreadEvidence;
    /**
     * A rejected activation start settles nothing, so its baseline may be older
     * than the durable map. Raise it before the queue retries: the retry's own
     * settlement must not be rejected as stale by an unrelated newer thread.
     */
    private refreshThreadBaseline;
    /** Merge the attempt's unit thread before the checkout is discarded; best effort. */
    private preserveAttemptThread;
    /** Publish the settled attempt, then release or quarantine the key. */
    private publishAndSettle;
    /** The request's live-input guard, treated as a failure when it throws. */
    private recheckGuard;
    /** Publish a terminal attempt whose child teardown is not yet confirmed. */
    private publishAndQuarantine;
    private publish;
    private publishUnlocked;
    /** Keep this attempt's settled facts for the single final settlement callback. */
    private rememberSettled;
    /**
     * Hold the run's slot, key, live dedupe entry, and snapshot until the child
     * teardown succeeds; the queue retries the callback with backoff.
     */
    private quarantine;
    /** Whether the reviewer child is confirmed gone; false on failure or timeout. */
    private teardownConfirmed;
    /** Await teardown, letting a rejection reach the queue's quarantine retry. */
    private waitForTeardown;
    private rememberLive;
    private forgetLive;
    summary(): {
        enabled: boolean;
        active: number;
        attempts: number;
    };
    /** The live queued retry facts of one run, for a lifecycle write's merge. */
    attemptFacts(runId: string): {
        readonly attempts?: number;
        readonly failureClass?: FailureClass;
    };
    dispose(): void;
    /** Wait out a disposed reviewer child, then release its snapshot and lease. */
    private discardAfterTeardown;
    /**
     * A duplicate admission prepared the unit's stable path, which the incumbent
     * reviewer is already reading: never delete a checkout another live run owns.
     */
    private discardDuplicateSnapshot;
    enqueue(input: ScheduledReview): Promise<ReviewAdmission>;
}
