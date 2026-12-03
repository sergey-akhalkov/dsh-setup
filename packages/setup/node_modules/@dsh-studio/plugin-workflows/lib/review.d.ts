import { type Definition, type Evidence, type RecordEvidence, type Step } from './definitions.js';
import { type EvidenceContext } from './evidence.js';
import type { SubagentRunner } from './executors.js';
import { type GitRunner } from './git.js';
import { type FailureClass } from './review-queue.js';
import { type WorkflowRun } from './runs.js';
/**
 * The native review executor. It resolves a reviewer from the row's
 * `reviewers` map, renders a bundled instruction with the change, task and
 * digest context, accepts exactly one fenced JSON verdict that echoes the
 * prepared digest, writes the local record (and, for a task PASS, the committed
 * approval first), and settles the step from its own evidence. Every failure
 * writes an ERROR record and publishes no PASS.
 */
export declare const TASK_ID_PATTERN: RegExp;
/**
 * Typed review failures: the queue's classifier reads the name and provider
 * message, so a permanent cause is never retried as a transient one.
 */
export declare class ConfigError extends Error {
    constructor(message: string);
}
export declare class ProviderStartError extends Error {
    readonly providerMessage?: string | undefined;
    readonly retryAfterMs?: number | undefined;
    constructor(message: string, providerMessage?: string | undefined, retryAfterMs?: number | undefined);
}
export declare class ProviderResultError extends Error {
    readonly providerMessage?: string | undefined;
    readonly retryAfterMs?: number | undefined;
    constructor(message: string, providerMessage?: string | undefined, retryAfterMs?: number | undefined);
}
export declare class InputMutationError extends Error {
    constructor(message: string);
}
/** The fixed finding vocabulary every review producer shares. */
export declare const FINDING_CLASSES: readonly ["spec-ambiguity", "missing-test", "path-boundary", "state-persistence", "stale-input", "api-contract", "plan-shape", "docs-drift", "security", "other"];
export type FindingClass = (typeof FINDING_CLASSES)[number];
export declare function normalizeFindingClass(value: unknown): FindingClass;
/** One finding class repeated at least twice on a settled record. */
export interface ConcentratedFindingClass {
    readonly class: FindingClass;
    readonly count: number;
}
/** The bounded concentrated-class summary of one settled record. */
export interface ConcentratedClassSummary {
    /** Named classes, highest count first; at most three. */
    readonly classes: readonly ConcentratedFindingClass[];
    /** How many further repeated classes are summarized instead of named. */
    readonly remainder: number;
}
/**
 * Count one record's finding classes, normalizing each stored value first so a
 * missing or unknown class renders as `other` and never as its stored text.
 * Only repeated classes are returned, ordered by count; at most three are
 * named and the rest are summarized as a remainder count.
 */
export declare function concentratedFindingClasses(findings: readonly {
    readonly class?: unknown;
}[]): ConcentratedClassSummary;
/**
 * The one refusal line for a concentrated-class summary: each named class with
 * its count and the two intended next actions. Returns undefined when no class
 * repeats, so a distinct or empty round adds no line.
 */
export declare function concentratedClassText(summary: ConcentratedClassSummary): string | undefined;
/** The `; <class line>` suffix for a settled record, or the empty string. */
export declare function concentratedClassSuffix(findings: readonly {
    readonly class?: unknown;
}[]): string;
export interface ReviewFinding {
    readonly severity: 'P0' | 'P1';
    readonly class: FindingClass;
    readonly title: string;
    readonly evidence: string;
    readonly fix: string;
    /** A restated deferred prior finding: the confirmation it belongs to. */
    readonly previousId?: string;
}
/** A focused re-review confirms every prior finding by its stable per-record id. */
export interface ReviewConfirmation {
    readonly id: string;
    readonly status: 'closed' | 'open';
    /** Severity of the prior finding: an open P1 may stay open on a PASS. */
    readonly severity?: 'P0' | 'P1';
}
export type ReviewVerdict = 'PASS' | 'FINDINGS' | 'ERROR';
/** Where a reviewer comes from: a profile target id, never a provider. */
export interface ReviewerTargetConfig {
    readonly provider: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
    readonly agentOptions?: Readonly<Record<string, unknown>>;
    /** The reviewer to retry on when this one's product fails. */
    readonly fallback?: string;
}
export type ReviewerMap = Readonly<Record<string, ReviewerTargetConfig>>;
export interface ResolvedReviewer {
    readonly id: string;
    readonly provider: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
    readonly agentOptions?: Readonly<Record<string, unknown>>;
    /** The reviewer to retry on when this one's product fails. */
    readonly fallback?: string;
}
/**
 * Validate the row's `reviewers` map. A provider that is registered without
 * `agentOptions` support rejects a model or effort at load; an unregistered
 * provider is not a load error and fails the run with the target name.
 */
export declare function resolveReviewers(raw: unknown, providerSupportsOptions?: (provider: string) => boolean | undefined): ReviewerMap;
/** Resolve one reviewer for a run; a missing id names the config and remedy. */
export declare function resolveReviewer(reviewers: ReviewerMap, target: string): {
    readonly ok: true;
    readonly reviewer: ResolvedReviewer;
} | {
    readonly ok: false;
    readonly error: string;
};
/** The review queue's validated profile settings. */
export interface ReviewQueueConfig {
    readonly enabled: boolean;
    readonly concurrency: number;
    readonly maxQueued: number;
    readonly maxAttempts: number;
    readonly baseDelayMs: number;
    readonly maxDelayMs: number;
    readonly waitTimeoutMs: number;
}
export declare const DEFAULT_REVIEW_QUEUE: ReviewQueueConfig;
/** Inclusive bounds the queue consumers enforce per live numeric field. */
export declare const REVIEW_QUEUE_LIMITS: {
    readonly maxAttempts: readonly [1, 10];
    readonly baseDelayMs: readonly [0, 3600000];
    readonly maxDelayMs: readonly [0, 3600000];
};
/** Inclusive bounds the review timeout consumer enforces. */
export declare const REVIEW_TIMEOUT_LIMITS: readonly [1000, 3600000];
/**
 * Read the retry budget. `maxAttempts`, `baseDelayMs`, and `maxDelayMs` are
 * live: the scheduler and the queue read them again on every attempt and
 * retry, so a settings edit applies without a remount.
 */
export declare function resolveReviewQueue(raw: unknown): ReviewQueueConfig;
export declare const DEFAULT_REVIEW_TIMEOUT_MS = 600000;
/** Resolve `timeouts.review`; a timeout outside the bounded range fails load. */
export declare function resolveReviewTimeout(raw: unknown): number;
/**
 * A live `timeouts.review` reader for the engine. It validates the profile once
 * at load and re-reads the reference per review attempt, so a settings edit
 * applies to the next review without a remount.
 */
export declare function resolveReviewTimeoutSource(raw: unknown): () => number;
/** The review step's record phase; a task-scoped record is always phase "task". */
export declare function reviewPhase(scope: 'whole' | 'task', phase: string | undefined): string;
/** The workspace-relative local record path for one review. */
export declare function localReviewRecordPath(input: {
    readonly definition: string;
    readonly change: string;
    readonly scope: 'whole' | 'task';
    readonly phase?: string;
    readonly taskId?: string;
}): string;
/** The committed portable approval path; the format is unchanged. */
export declare function portableApprovalPath(change: string, taskId: string): string;
/** One section-scope task review: the resolved section and its checked coverage. */
export interface SectionReview {
    readonly key: string;
    readonly title: string;
    /** The stable 16-hex id the step's record evidence names in place of a task id. */
    readonly recordId: string;
    readonly covered: ReadonlyArray<{
        readonly id: string;
        readonly number: string;
        readonly text: string;
    }>;
    readonly unchecked: ReadonlyArray<{
        readonly id: string;
        readonly number: string;
        readonly text: string;
    }>;
}
/** The section digest: key, title, sorted covered ids/numbers/texts, the frozen
 * change artifacts, and the snapshot tree. Any coverage change invalidates it. */
export declare function sectionReviewDigest(section: SectionReview, artifactDigest: string, tree?: string): string;
/** One review record; the local file is a provenance superset of the approval. */
export interface ReviewRecord {
    readonly definition: string;
    readonly rule: string;
    readonly change: string;
    readonly phase: string;
    readonly scope: 'whole' | 'task';
    readonly taskId?: string;
    /** A section-scope task review: the section key, title, and covered task ids. */
    readonly section?: string;
    readonly sectionTitle?: string;
    readonly taskIds?: readonly string[];
    readonly digest: string;
    /** The scoped digest of the change's owned surface; digest stays the full binding. */
    readonly scopeDigest?: string;
    readonly worktreeDigest?: string;
    /** The snapshot tree the verdict was rendered from; a focused re-review diffs from it. */
    readonly reviewedTree?: string;
    /**
     * Trusted attempt thread evidence. `resumed` and `created` are written only
     * from attempt-specific provider metadata; a best-effort map comparison is
     * `inferred`, never `resumed`.
     */
    readonly threadId?: string;
    readonly threadReuse?: 'resumed' | 'created' | 'inferred';
    /** The focused re-review confirmations; local only, never in the committed approval. */
    readonly previous?: readonly ReviewConfirmation[];
    readonly verdict: ReviewVerdict;
    readonly findings: readonly ReviewFinding[];
    readonly target: Readonly<{
        provider: string;
        model?: string;
        reasoningEffort?: string;
    }>;
    readonly reviewer: string;
    readonly session?: string;
    readonly runId?: string;
    /** The transport attempt count this record settled. */
    readonly attempts?: number;
    readonly failureClass?: string;
    readonly error?: string;
    readonly time: string;
    /** The actual publication time; older records lack it and fall back to `time`. */
    readonly settledAt?: string;
}
/** Redact machine paths and credentials, then bound the result. */
export declare function sanitizeReviewText(text: string, maximum?: number): string;
export type ParsedVerdict = {
    readonly ok: true;
    readonly verdict: 'PASS' | 'FINDINGS';
    readonly findings: ReviewFinding[];
    readonly previous?: readonly ReviewConfirmation[];
} | {
    readonly ok: false;
    readonly error: string;
};
/**
 * Accept exactly one fenced JSON verdict that echoes the requested digest. With
 * prior ids the verdict is a focused re-review: it confirms every prior finding
 * by id, and an open prior id is repeated by exactly one finding.
 */
export declare function parseReviewVerdict(text: string, expectedDigest: string, priorIds?: readonly string[]): ParsedVerdict;
/** The shipped bundled review instructions live beside the definitions. */
export declare function reviewAssetsDirectory(): string;
export declare function readReviewInstruction(id: string): string;
/** One prior finding keyed by its stable per-record id (`f1`..`fn`). */
export interface FocusedFinding {
    readonly id: string;
    readonly finding: ReviewFinding;
}
/** The bounded change set between the prior reviewed tree and the current one. */
export interface ReviewChangeSet {
    readonly fromTree: string;
    readonly toTree: string;
    /** The changed-path list, bounded to the first entries. */
    readonly paths: readonly string[];
    readonly pathsTruncated: boolean;
    readonly patch: string;
    readonly patchTruncated: boolean;
    /** The current snapshot checkout, named when the patch is truncated. */
    readonly reviewCwd?: string;
}
/** The focused re-review context rendered after the review's sections. */
export interface FocusedReviewContext {
    /** The complete prior-finding inventory, in the prior record's order. */
    readonly previous: readonly FocusedFinding[];
    /** The bounded diff; absent means it could not be built. */
    readonly changes?: ReviewChangeSet;
    /** Why the diff is unavailable, named in the prompt. */
    readonly diffUnavailable?: string;
}
export interface ReviewPromptInput {
    readonly instruction: string;
    readonly rule: string;
    readonly change: string;
    readonly scope: 'whole' | 'task';
    readonly phase?: string;
    readonly task?: {
        readonly id: string;
        readonly number?: string;
        readonly text: string;
    };
    readonly section?: SectionReview;
    readonly digest: string;
    readonly snapshot: boolean;
    readonly extra?: string;
    /** The prior findings and bounded diff when this unit's last record is a moved FINDINGS. */
    readonly focused?: FocusedReviewContext;
}
/**
 * The stable review key: `review:<change>:section:<key>` for a section unit,
 * `:task:<id>` for a per-task unit, or `:whole:<phase>` for a whole-scope
 * review. The prompt line is the Codex provider's thread key, so the same unit
 * resumes the same reviewer conversation and a different unit never does.
 */
export declare function reviewUnitKey(input: {
    readonly change: string;
    readonly scope: 'whole' | 'task';
    readonly phase?: string;
    readonly task?: {
        readonly id: string;
    };
    readonly section?: {
        readonly key: string;
    };
}): string;
/** Render the bundled instruction with the review's digest-bound context. */
export declare function renderReviewPrompt(input: ReviewPromptInput): string;
/**
 * The bounded live-panel preview of one review's assignment: the change, scope,
 * task or section, digest, review key, and attempt. It is built from the same
 * fields as the real prompt but never includes the bundled instruction body,
 * the prior findings, or the diff, so two units cannot collapse to the same
 * generic prefix before the cap.
 */
/** Match a workspace path case-insensitively with either slash at each separator. */
export declare function workspacePattern(workspace: string): RegExp;
/**
 * The preview for a review assignment: its rule, change, scope, and the unit's
 * identifying fields before the cap. It deliberately omits the instruction body,
 * the prior findings, or the diff, so two units cannot collapse to the same
 * generic prefix before the cap.
 */
export declare function renderReviewPreview(input: ReviewPromptInput, attempt?: number, workspace?: string): string;
/** The per-scope digest lives with the evidence verifier; kept importable here. */
export { reviewDigest } from './evidence.js';
/** Write one file atomically: temp beside the target, then rename. */
export declare function writeReviewFileAtomic(file: string, bytes: string, cancelled?: () => boolean, createParents?: boolean): Promise<void>;
/**
 * Resolve a workspace-relative record path and prove every existing ancestor
 * stays inside the canonical workspace. A linked store would otherwise publish
 * outside the workspace, which evidence validation cannot undo after the write.
 */
export declare function containedRecordTarget(workspace: string, relative: string): Promise<string>;
/** The committed approval subset; the field set and order are the stable format. */
export declare function portableApprovalOf(record: ReviewRecord): Readonly<Record<string, unknown>>;
export type ReviewWrite = {
    readonly ok: true;
    readonly path: string;
} | {
    readonly ok: false;
    readonly error: string;
};
/** Write the local review record; the path is derived from the record. */
export declare function writeLocalReviewRecord(workspace: string, record: ReviewRecord, cancelled?: () => boolean): Promise<ReviewWrite>;
/** Write the committed approval before the local record; a task PASS only. */
export declare function writePortableApproval(workspace: string, record: ReviewRecord, cancelled?: () => boolean): Promise<ReviewWrite>;
/** A review's runner: it can report when the target actually started. */
export interface ReviewSubagentRunner extends SubagentRunner {
    /** Resolves once the most recent target activation is published; rejects on a start failure. */
    awaitStart?(): Promise<void>;
}
export interface ReviewRunInput {
    readonly run: WorkflowRun;
    readonly definition: Definition;
    readonly step: Step;
    readonly reviewer: ResolvedReviewer;
    readonly runner: ReviewSubagentRunner;
    readonly context: EvidenceContext;
    readonly change: string;
    readonly task?: {
        readonly id: string;
        readonly number?: string;
        readonly text: string;
    };
    readonly prepared: {
        readonly specDigest: string;
        /** A content tree digest for a frozen task snapshot. */
        readonly tree?: string;
        /** The frozen change-artifact digest for a task review. */
        readonly artifactDigest?: string;
        /** The digest of the change's owned surface, used for due-ness checks. */
        readonly scopeDigest?: string;
        /** The frozen checkout to run in; absent means the live worktree. */
        readonly reviewCwd?: string;
        /**
         * The live worktree a fallback attempt actually runs in: the session's
         * working directory, which may sit below the OpenSpec workspace root. The
         * activation and thread preservation both use it; `reviewCwd` stays absent
         * so the live-input mutation guard still applies.
         */
        readonly liveCwd?: string;
        /** The unit's durable settlement sequence this attempt's checkout was prepared at. */
        readonly threadSequence?: number;
        /** The authoritative section coverage of a section-scope task review. */
        readonly section?: SectionReview;
        /** Re-check the reviewed input set after the run; a reason discards the verdict. */
        readonly liveGuard?: () => Promise<string | undefined>;
    };
    readonly timeoutMs: number;
    readonly session: string;
    readonly now?: number;
    /** The effective display a direct start resolved; absent lets the runner resolve it. */
    readonly delivery?: 'parent' | 'caller';
    /** The transport attempt this verdict/error settled, for the durable record. */
    readonly attempts?: number;
    readonly signal?: AbortSignal;
    /** The git runner the focused diff uses; production spawns the bounded runner. */
    readonly runGit?: GitRunner;
    /** Captured before the first start; a retry preserves it across attempts. */
    readonly baseline?: ReviewRecordBaseline;
    /** True once the run settled completed-soft; a late verdict is discarded. */
    readonly cancelled?: () => boolean;
    /** Test seams; production writes the real stores. */
    readonly writePortable?: typeof writePortableApproval;
    readonly writeLocal?: typeof writeLocalReviewRecord;
    /** Test seam: the prompt renderer; production reads the bundled instruction. */
    readonly renderPrompt?: (prompt: ReviewPromptInput) => string;
}
export interface ReviewRunResult {
    readonly run: WorkflowRun;
    readonly record?: ReviewRecord;
    readonly recordPath?: string;
    readonly error?: string;
    /** A newer authoritative record superseded this attempt; nothing was written. */
    readonly discarded?: boolean;
    /** The portable approval files this publication actually wrote. */
    readonly approvalPaths?: readonly string[];
    /** The publication time stamped into those approvals. */
    readonly approvalTime?: string;
    /** The approvals this publication replaced, with their original bytes. */
    readonly approvalRestores?: ReadonlyArray<{
        readonly path: string;
        readonly content: string;
        /** Host-local producer of the saved bytes; never written to the portable file. */
        readonly producingRunId?: string;
    }>;
}
/**
 * The authoritative record fingerprint captured immediately before a review's
 * first start; a retry keeps it, so only the settled attempt may publish.
 */
export interface ReviewRecordBaseline {
    /** The record file's normalized JSON, or undefined when no record existed. */
    readonly fingerprint: string | undefined;
}
/** The local record path one review attempt publishes to. */
export declare function reviewRecordPathOf(input: Pick<ReviewRunInput, 'definition' | 'change' | 'step' | 'task' | 'prepared'>): string;
/** Read the authoritative record's comparable fingerprint; absent or unreadable is undefined. */
export declare function readReviewRecordFingerprint(workspace: string, input: Pick<ReviewRunInput, 'definition' | 'change' | 'step' | 'task' | 'prepared'>): Promise<string | undefined>;
/** Record an engine-side failure (queue full, timeout) as an ERROR review record. */
export declare function recordReviewFailure(input: {
    readonly run: WorkflowRun;
    readonly definition: Definition;
    readonly step: Step;
    readonly reviewer: ResolvedReviewer;
    readonly context: EvidenceContext;
    readonly change: string;
    readonly task?: {
        readonly id: string;
        readonly number?: string;
        readonly text: string;
    };
    readonly prepared: ReviewRunInput['prepared'];
    readonly session: string;
    readonly error: string;
    readonly failureClass: string;
    /** The attempt start, kept in the record's `time`. */
    readonly now?: number;
    /** The publication time; the record's `settledAt` and the callbacks use it. */
    readonly publishedAt?: number;
    readonly writeLocal?: typeof writeLocalReviewRecord;
    /** A started attempt's start baseline; a pre-start failure carries none. */
    readonly baseline?: ReviewRecordBaseline;
    /** True once the run was stopped; a cancelled publication writes no record. */
    readonly cancelled?: () => boolean;
    /** The settled provider thread, so an engine ERROR still carries it. */
    readonly thread?: {
        readonly id: string;
        readonly reuse: 'resumed' | 'created' | 'inferred';
    };
}): Promise<ReviewRunResult>;
/** The digest one prepared attempt records; the single formula settlement uses. */
export declare function preparedReviewDigest(prepared: ReviewRunInput['prepared'], step: Step): string;
/**
 * The digests a fresh attempt on one unit would record from the given live
 * inputs. A snapshot attempt binds the frozen input tree; a live fallback binds
 * the worktree digest, so both are candidates and a record from either path can
 * prove the unit unchanged.
 */
export declare function reviewUnitDigests(input: {
    readonly step: Step;
    readonly section?: SectionReview;
    readonly specDigest: string;
    readonly tree?: string;
    readonly live?: string;
}): readonly string[];
/**
 * The digest a fresh attempt on one live unit would record, computed from the
 * workspace now. Compared with a settled record so an unchanged unit starts no
 * new round; an unreadable input yields no candidates and the caller stays due.
 */
export declare function currentReviewUnitDigests(input: {
    readonly workspace: string;
    readonly change: string;
    readonly step: Step;
    readonly section?: SectionReview;
    readonly runGit: GitRunner;
    readonly signal?: AbortSignal;
}): Promise<readonly string[]>;
/**
 * The step's record contract narrowed to the ERROR verdict, when it is one.
 * Shared with the intake, which consumes a current matching ERROR without
 * starting a second review.
 */
export declare function errorContractOf(evidence: Evidence): RecordEvidence | undefined;
/**
 * The step's record contract narrowed to the PASS verdict, when it is one.
 * Shared with the intake: a whole-scope step's declared PASS|ERROR contract must
 * never complete a new run's step from a predecessor's stored ERROR.
 */
export declare function passContractOf(evidence: Evidence): RecordEvidence | undefined;
/**
 * The failed review steps whose current record is a contract-matching ERROR.
 * Only those failures are provisional turn-close evidence: a recordless failure
 * (unreadable artifacts, an unpublished ERROR) or a record that no longer
 * matches the step contract keeps the close blocked.
 */
export declare function provisionalReviewSteps(run: WorkflowRun, definition: Definition, context: EvidenceContext): Promise<ReadonlySet<string>>;
/** One stored verdict that settles its review unit for the round it reviewed. */
export interface SettledReviewRound {
    readonly record: ReviewRecord;
    readonly verdict: ReviewVerdict;
    readonly digest: string;
    readonly recordPath: string;
    /** The checked task ids the round covered; empty for a whole-scope unit. */
    readonly covered: readonly string[];
}
/** Whether an ERROR record carries the terminal failure class. */
export declare function isTerminalReviewError(failureClass: unknown): boolean;
/**
 * The explicit fresh-round command naming the settled unit, so following it
 * retries that section or task instead of the first unapproved unit a bare
 * change start would pick. The recovered run's section key outranks the
 * record's: a refreshed section diagnostic's record carries only the synthetic
 * section id and covered tasks.
 */
export declare function reviewFreshRoundCommand(input: {
    readonly definition: Definition;
    readonly run: WorkflowRun;
    readonly change: string;
    readonly section?: string;
    readonly taskId?: string;
}): string;
/**
 * The settled round of one review unit, read from the record at the path the
 * unit publishes to. It is well-formed and belongs to the unit. A whole-scope
 * verdict binds the digest the unit would prepare now (`digests`, or the scoped
 * worktree digest in `scopeDigests` when the record carries one), because only
 * a changed plan or worktree makes it due again. A task or section verdict is
 * historical: it stays settled after later writes, and its coverage must equal
 * the unit's checked-task set exactly. The publishing run must still carry the
 * digest it recorded on its step — the settling run from its own step, another
 * run from its readable run file (a pruned run leaves the record authoritative).
 * Only an `ERROR` whose attempt produced unusable output is terminal; a start,
 * transport, or discarded-input failure carries no verdict and does not settle.
 * `digests` may be lazy so an absent record costs no git work.
 */
export declare function readSettledReviewRound(input: {
    readonly workspace: string;
    readonly definition: Definition;
    readonly step: Step;
    readonly change: string;
    /** The task or section record id; absent for a whole-scope unit. */
    readonly recordId?: string;
    /** Every digest a whole-scope unit's current round would record. */
    readonly digests?: readonly string[] | (() => Promise<readonly string[]>);
    /**
     * Every scoped-worktree digest a whole-scope unit's record would carry; a
     * record with a `scopeDigest` is current when that binding matches, even when
     * an unrelated file moved its full worktree digest.
     */
    readonly scopeDigests?: readonly string[] | (() => Promise<readonly string[]>);
    /** The run being settled; its own record must carry the recorded round digest. */
    readonly settlingRunId?: string;
    /** The task/section round digest the settling run recorded on its step. */
    readonly roundDigest?: string;
    /** The checked-task set the unit covers; a task or section record must match it. */
    readonly covered?: readonly string[];
}): Promise<SettledReviewRound | undefined>;
/**
 * Settle a review step from a verdict its unit already stored. A matching PASS
 * settles done when the step's contract accepts it; a FINDINGS settles blocked
 * and an ERROR settles failed, both naming the verdict, the digest, the record,
 * and the explicit fresh-round remedy. An already settled step is returned
 * unchanged so a repeated close writes nothing.
 */
export declare function settleStoredReviewRound(input: {
    readonly run: WorkflowRun;
    readonly definition: Definition;
    readonly step: Step;
    readonly context: EvidenceContext;
    readonly settled: SettledReviewRound;
    readonly now: number;
}): Promise<WorkflowRun>;
/**
 * The duplicate admission settlement: a review attempt the scheduler rejected
 * because a live run already covers the unit is terminal. It settles cancelled
 * naming that run and writes no review record, so it can never linger blocked
 * with an open step and no executor.
 */
export declare function settleDuplicateReviewAttempt(run: WorkflowRun, stepId: string, coveringRunId: string, at: number): WorkflowRun;
/** The review identity every attempt carries before a verdict exists. */
type ReviewRecordBase = Omit<ReviewRecord, 'verdict' | 'findings'>;
export type ReviewAttemptResult = {
    readonly kind: 'verdict';
    readonly verdict: 'PASS' | 'FINDINGS';
    readonly findings: readonly ReviewFinding[];
    /** The focused re-review confirmations; present only with prior ids. */
    readonly previous?: readonly ReviewConfirmation[];
} | {
    readonly kind: 'failure';
    readonly error: string;
    readonly failureClass: FailureClass;
    readonly transient: boolean;
    readonly retryAfterMs?: number;
};
/** One executed attempt, unpublished: the scheduler decides whether it settles. */
export interface ReviewAttemptOutcome {
    readonly record?: ReviewRecordBase;
    /** Trusted provider thread evidence from this attempt, when it was exposed. */
    readonly thread?: {
        readonly id: string;
        readonly reuse: 'resumed' | 'created' | 'inferred';
    };
    readonly result: ReviewAttemptResult;
}
export interface ReviewAttemptHandle {
    /** Resolves when the target actually started; rejects with the raw start failure. */
    readonly started: Promise<void>;
    /** The attempt result; it never rejects. */
    readonly result: Promise<ReviewAttemptOutcome>;
    readonly now: number;
    /** The prepared attempt's bounded assignment preview when it reached rendering. */
    readonly promptPreview?: string;
}
/**
 * The reviewed-unit label one forwarded notice names. A section unit uses its
 * stable key, never its heading: a long heading must not consume the notice's
 * bounded summary and hide the settlement outcome.
 */
export declare function reviewNoticeUnit(input: {
    readonly section?: {
        readonly key: string;
    };
    readonly task?: {
        readonly id: string;
        readonly number?: string;
    };
    readonly phase: string;
}): string;
/**
 * Prepare one review attempt and return only after the target actually started.
 * The result continues in the background; the queue's start hook awaits
 * `started`, so an activation failure is classified and retried before the
 * acceptance deadline is cleared. No record is written here.
 */
export declare function beginReviewAttempt(input: ReviewRunInput): Promise<ReviewAttemptHandle>;
/**
 * A published verdict consumes the run's explicit-start bypass: the request
 * asked for this round, and a later replacement of the shared record must not
 * re-arm it after the intake reopens the step. The flag that keeps the covered
 * approval validation active stays set, so a missing approval keeps blocking.
 */
export declare function consumeReviewRequest(run: WorkflowRun): WorkflowRun;
/**
 * Publish one settled attempt: write the ERROR record or the verdict record
 * (and the committed approval first for a task PASS), then settle the step from
 * its own evidence. Only the scheduler's settled attempt reaches this.
 */
export declare function publishReviewOutcome(input: ReviewRunInput, outcome: ReviewAttemptOutcome, now?: number): Promise<ReviewRunResult>;
/**
 * Run one review step synchronously: execute the attempt and publish it. The
 * queue wraps `beginReviewAttempt` and `publishReviewOutcome` instead, so a
 * retried attempt publishes nothing.
 */
export declare function runReviewStep(input: ReviewRunInput): Promise<ReviewRunResult>;
