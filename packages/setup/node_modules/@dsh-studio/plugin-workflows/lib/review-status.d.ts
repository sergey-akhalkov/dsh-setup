import { type Definition } from './definitions.js';
import { type WorkflowRun } from './runs.js';
import type { ReviewLiveness } from './tools.js';
/**
 * The review read model the change card and the session rows render: the static
 * whole-spec verdict at its digest with the portable task-review coverage the
 * archive gate counts, and the live projection of the reviews the scheduler is
 * running. One definition of "reviewed" — the gate's — so the card can never
 * disagree with an archive decision; liveness stays the executor's #7 rule and
 * is never re-derived here.
 */
export interface ChangeReviewSummary {
    /** The last local whole-spec record, or null when no local record exists. */
    readonly spec: {
        readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR';
        /** The record digest equals the current change-artifact digest. */
        readonly current: boolean;
        /** ISO timestamp of the record. */
        readonly at: string;
        readonly findings: number;
        readonly reviewer: string;
        readonly model?: string;
    } | null;
    /** Checked-task coverage, or null when tasks.md is missing/unreadable. */
    readonly tasks: {
        readonly checked: number;
        readonly passed: number;
        /** The missing checked tasks' numbers, bounded to 20 entries. */
        readonly missing: readonly string[];
        /** Newest matching approval time, when there is at least one. */
        readonly at?: string;
    } | null;
}
/** One live or waiting review the card and the session rows render. */
export interface ReviewLiveEntry {
    readonly session: string;
    /** The durable run id: one review instance, stable across polls. */
    readonly runId: string;
    readonly change: string;
    readonly definition: string;
    /** The record store the review publishes to; a gated producer writes it. */
    readonly store?: string;
    /** `spec` for a whole spec phase, `tasks` for task scope, `integration` for integration. */
    readonly unit: 'spec' | 'tasks' | 'integration';
    /** Stable unit identity (`task:<id>` or `section:<key>`); labels are display only. */
    readonly unitKey?: string;
    /** Bounded unit detail: a section title, a task number, or a phase. */
    readonly label?: string;
    readonly state: 'starting' | 'live' | 'waiting';
    readonly attempt: number;
    /** ISO timestamp of when the current attempt started (or began waiting). */
    readonly since: string;
    /** The checked task ids this review covers, when the run records them. */
    readonly covered?: readonly string[];
    /** The reviewed-inputs digest the run bound, when it recorded one. */
    readonly digest?: string;
    /** The scoped digest of the change's owned surface, for whole-scope coverage. */
    readonly scopeDigest?: string;
    /** The engine's failure class on an ERROR settlement. */
    readonly failureClass?: string;
    /** The installed definition's display name, when the workspace has it. */
    readonly title?: string;
    /** The bounded, path-redacted assignment preview of the running attempt. */
    readonly prompt?: string;
}
/** One repeated finding class and its count on a settled record. */
export interface ReviewFindingClassCount {
    readonly class: string;
    readonly count: number;
}
/** One settled review the header panel keeps until the owner clears it. */
export interface ReviewSettledEntry extends Omit<ReviewLiveEntry, 'state' | 'prompt'> {
    readonly state: 'settled';
    /** The installed definition's display name; the definition id when unknown. */
    readonly title: string;
    /** The record store the settlement was published to; a gated producer writes it. */
    readonly store?: string;
    readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR';
    /** The verdict record's finding count. */
    readonly findings: number;
    /** The bounded repeated finding classes, highest count first. */
    readonly classes: readonly ReviewFindingClassCount[];
    /**
     * Severity and title of earlier FINDINGS for the same change and unit, newest
     * first, bounded. Never carries evidence text, a prompt, or a workspace path.
     */
    readonly history?: readonly ReviewHistoryFinding[];
    /** ISO timestamp of the settlement. */
    readonly settledAt: string;
}
/** One earlier finding kept for the panel's history list; no evidence text. */
export interface ReviewHistoryFinding {
    readonly severity: 'P0' | 'P1';
    readonly title: string;
}
/**
 * One due review unit with no run: no run id and no verdict, so the panel can
 * never mistake it for a live or settled review. `command` is the exact
 * explicit start the owner runs; the feed only reports the obligation.
 */
export interface ReviewDueEntry {
    readonly session: string;
    readonly change: string;
    readonly definition: string;
    readonly unit: 'spec' | 'tasks' | 'integration';
    /** Stable unit identity (`task:<id>` or `section:<key>`); labels are display only. */
    readonly unitKey?: string;
    /** Bounded unit detail: a section title, a task number, or a phase. */
    readonly label?: string;
    /** The installed definition's display name, when the workspace has it. */
    readonly title?: string;
    /** The exact explicit start, e.g. `workflows(action: "start", ...)`. */
    readonly command: string;
    /** Every session that observed this obligation; `session` stays the first. */
    readonly sessions?: readonly string[];
    /** The checked task ids this obligation covers; the identity for a task unit. */
    readonly covered?: readonly string[];
    /** The reviewed-inputs digest the obligation is due at; the identity for whole scope. */
    readonly digest?: string;
    /**
     * ISO time this due observation was made. A retained settlement older than
     * this observation is history: the current worktree may have invalidated it.
     */
    readonly since?: string;
}
/**
 * The review-liveness route's arrays: open reviews, retained settlements, and
 * the due units no run has picked up.
 */
export interface ReviewFeed {
    readonly live: readonly ReviewLiveEntry[];
    readonly settled: readonly ReviewSettledEntry[];
    /** Absent when the host has no due unit to report. */
    readonly due?: readonly ReviewDueEntry[];
}
/**
 * The explicit start one due unit names, in the close gate's `reviewUnitText`
 * action format so the panel and the refusal steer agree. `selector` is a
 * section or task selector; a whole-scope unit carries none.
 */
export declare function reviewStartCommand(change: string, definition: string, selector?: string): string;
/** One due unit's stable identity; labels only separate untagged units. */
export declare function dueReviewKey(entry: Pick<ReviewDueEntry, 'change' | 'definition' | 'unit' | 'unitKey' | 'label'>): string;
/** Replace one unit's due row: the last evaluation wins, the obligation stamp stays. */
export declare function retainDueReview(previous: readonly ReviewDueEntry[], entry: ReviewDueEntry): ReviewDueEntry[];
/**
 * Replace one change's rows of one definition and unit kind with a completed
 * evaluation's rows: a unit the evaluation no longer reports is dropped, and a
 * row it still reports keeps its observation and sessions.
 */
export declare function reconcileDueReviews(previous: readonly ReviewDueEntry[], change: string, definition: string, unit: ReviewDueEntry['unit'], rows: readonly ReviewDueEntry[], now?: string): ReviewDueEntry[];
/** Drop one change's due rows of one unit kind before that kind is re-evaluated. */
export declare function forgetDueReviews(previous: readonly ReviewDueEntry[], change: string, unit: ReviewDueEntry['unit']): ReviewDueEntry[];
/**
 * Whether one live review covers one due row: the same unit, and for a task unit
 * every due checked task inside its coverage. A live review of the earlier tasks
 * never hides a section that grew.
 */
export declare function liveReviewCovers(entry: ReviewLiveEntry, row: ReviewDueEntry): boolean;
/**
 * Whether one settlement covers one due row at its obligation identity: the same
 * checked-task set for a task unit (a grown or shrunk section is a new obligation)
 * and the same reviewed-inputs digest for a whole-scope unit. A verdict-less or
 * non-terminal ERROR record never covers, and time never decides.
 */
export declare function settledReviewCovers(entry: ReviewSettledEntry, row: ReviewDueEntry): boolean;
/**
 * The due rows no live or waiting review and no settlement already covers: a
 * unit that was started explicitly leaves the due list as its live row arrives,
 * and a settled verdict never lingers as `due, not started`.
 */
export declare function uncoveredDueReviews(due: readonly ReviewDueEntry[], live: readonly ReviewLiveEntry[], settled: readonly ReviewSettledEntry[]): ReviewDueEntry[];
/** The settlement facts the scheduler hands the host for the retained panel. */
export interface ReviewSettlementFacts {
    readonly run: WorkflowRun;
    readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR';
    readonly findings: number;
    readonly classes: readonly ReviewFindingClassCount[];
    readonly attempt: number;
    /** The executing review step, when the scheduler observed it. */
    readonly stepId?: string;
    /** The reviewed-inputs digest the settled attempt bound, when known. */
    readonly digest?: string;
    /** The scoped worktree digest the attempt bound, when its record carries one. */
    readonly scopeDigest?: string;
    /** The engine's failure class on an ERROR settlement. */
    readonly failureClass?: string;
    /** Epoch milliseconds when the settlement was observed. */
    readonly settledAt: number;
}
/** One pending review the host's #7 liveness projection still reports. */
export interface ReviewLiveCandidate {
    readonly run: WorkflowRun;
    readonly liveness: ReviewLiveness;
    /** This advance's admission is in flight, before the scheduler holds it. */
    readonly starting: boolean;
}
/** The host-owned facts `live()` shapes; liveness itself is never re-derived here. */
export interface ReviewLiveSource {
    /** The pending review runs the host already tracks in memory. */
    candidatesFor(workspace: string): readonly ReviewLiveCandidate[];
    /** The installed definitions of one workspace, for the review step's scope. */
    definitionsFor(workspace: string): readonly Definition[];
    /** The current attempt's bounded assignment preview for a running review. */
    previewFor?(runId: string): string | undefined;
    /** The reviewed-inputs digest the current attempt bound, for coverage identity. */
    digestFor?(runId: string): string | undefined;
    /** The scoped worktree digest the current attempt bound, for whole-scope identity. */
    scopeDigestFor?(runId: string): string | undefined;
}
/** The host service a feature plugin reads as `workflowsReviewStatus`. */
export interface WorkflowsReviewStatusService {
    summaries(workspace: string, changes: readonly string[]): Promise<Record<string, ChangeReviewSummary>>;
    /** Live entries for one workspace; an orphaned run is not returned. */
    live(workspace: string): Promise<readonly ReviewLiveEntry[]>;
}
/** The documented bound on retained settlements in the review feed. */
export declare const MAX_RETAINED_REVIEWS = 200;
/**
 * A disk-derived `runId`, `session`, or `definition` is one bounded token with no
 * path or control character: a malformed record must never carry the workspace
 * path into the feed.
 */
export declare function validReviewIdentity(value: string): boolean;
/** One change's static review state; an unknown or unreadable change is undefined. */
export declare function reviewSummary(workspace: string, change: string, 
/** Test seam for the artifact digest read; production uses `currentSpecDigest`. */
digestOf?: (workspace: string, change: string) => Promise<string | undefined>): Promise<ChangeReviewSummary | undefined>;
/** Per-change summaries; an unknown or unreadable row is omitted, never thrown. */
export declare function summaries(workspace: string, changes: readonly string[]): Promise<Record<string, ChangeReviewSummary>>;
/**
 * The bounded label the live route may return. User text never carries a machine
 * path off the host: the requesting workspace is the path the route knows, and a
 * drive or UNC path is hidden wherever it appears.
 */
export declare function redactReviewLabel(text: string, workspace: string): string | undefined;
/**
 * Workspace-aware, credential-aware redaction with a separate length cap: the
 * exact workspace is replaced first (so a path adjacent to punctuation still
 * matches), then the shared sanitizer redacts credentials and drive/UNC paths
 * before the length bound is applied.
 */
export declare function sanitizeReviewTextForWorkspace(text: string, workspace: string, maximum?: number): string;
/**
 * One entry per live or waiting review in the workspace. The #7 projection
 * decides the state and the host's admission set decides `starting`; an
 * orphaned run with no executor is never reported.
 */
export declare function live(workspace: string, source: ReviewLiveSource): ReviewLiveEntry[];
/**
 * One settled review for the retained header panel. A run without its definition
 * or review step builds no entry, and a settlement never retains the live prompt
 * preview: that window closes with the review.
 */
export declare function settled(workspace: string, facts: ReviewSettlementFacts, definitions: readonly Definition[]): ReviewSettledEntry | undefined;
/** Merge the in-memory tail with the durable records: one row per run and unit, newest settlement first. */
export declare function mergeSettledReviews(memory: readonly ReviewSettledEntry[], durable: readonly ReviewSettledEntry[], cap?: number): ReviewSettledEntry[];
/**
 * Retain one settlement in the bounded tail: one row per run id, selected by
 * settlement time, so a review that started early and settled last stays.
 */
export declare function retainSettledReview(previous: readonly ReviewSettledEntry[], entry: ReviewSettledEntry, cap?: number): ReviewSettledEntry[];
/**
 * The host's discard of one run: a fenced or discarded review keeps no stale
 * PASS, while an already published terminal ERROR stays observable.
 */
export declare function discardSettledReview(previous: readonly ReviewSettledEntry[], runId: string): ReviewSettledEntry[];
/** The disk read a settled-review cache wraps; it may throw and cache nothing. */
export interface SettledReviewCacheOptions {
    readonly read: (workspace: string, definitions: readonly Definition[]) => Promise<readonly ReviewSettledEntry[]>;
    readonly ttlMs?: number;
    readonly now?: () => number;
}
/** A briefly cached durable tail that can hide a run as soon as it is discarded. */
export interface SettledReviewCache {
    entriesFor(workspace: string, definitions: readonly Definition[]): Promise<readonly ReviewSettledEntry[]>;
    discard(runId: string): void;
}
/**
 * Cache the disk-backed tail for a few seconds, but never serve a run a fence or
 * discard removed: the suppression set is applied to cached rows, a warm cache,
 * and a scan already in flight when the discard lands.
 */
export declare function createSettledReviewCache(options: SettledReviewCacheOptions): SettledReviewCache;
/**
 * The durable settled tail: terminal review records under
 * `.dsh/workflows/records/**`, selected by settlement time, deduplicated by run
 * id plus unit and bounded to MAX_RETAINED_REVIEWS. The read is tolerant and stays inside
 * the workspace; a malformed, linked, or above-the-publisher-bound record is
 * skipped, and a disk-derived identity that looks like a path is never returned.
 */
export declare function settledFromRecords(workspace: string, definitions: readonly Definition[]): Promise<ReviewSettledEntry[]>;
