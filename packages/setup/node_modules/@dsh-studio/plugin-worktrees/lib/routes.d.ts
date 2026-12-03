import type { WorktreesConfig } from './config.js';
import { type CandidateRead, type ChangedFile, type GitOptions, type RepositoryFacts, type WorktreeFacts } from './git.js';
import { type PlannedWorktree, type WorktreeStatus } from './policy.js';
import type { ReportFailure, SweepReport } from './report.js';
import type { SweepOutcome, SweepTrigger } from './sweep.js';
/**
 * The five Host routes behind the Worktrees panel. Every request carries a live
 * session id and, at most, a worktree path the Host matches against a freshly
 * read inventory; the Client never supplies a path that is used directly. A
 * delete re-applies every permanent protection before it looks at a
 * confirmation, and a confirmed unsafe delete is bound to the Host-computed
 * fingerprint of the exact content the owner was shown.
 */
/** The list route: the session workspace's worktree inventory and plan. */
export declare const WORKTREES_ROUTE = "/api/plugins/dsh-studio-worktrees/list";
/** The detail route: one worktree's commits outside the base and uncommitted files. */
export declare const WORKTREE_DETAIL_ROUTE = "/api/plugins/dsh-studio-worktrees/detail";
/** The reports route: the stored sweeps and the latest in-memory write failure. */
export declare const WORKTREE_REPORTS_ROUTE = "/api/plugins/dsh-studio-worktrees/reports";
/** The sweep route: `Sweep now`. */
export declare const WORKTREE_SWEEP_ROUTE = "/api/plugins/dsh-studio-worktrees/sweep";
/** The remove route: a safe delete or a fingerprint-bound confirmed delete. */
export declare const WORKTREE_REMOVE_ROUTE = "/api/plugins/dsh-studio-worktrees/remove";
/** The overview route: every workspace known to the Host. */
export declare const WORKTREE_OVERVIEW_ROUTE = "/api/plugins/dsh-studio-worktrees/overview";
/** The sizes route: measure (or rescan) one workspace's linked checkouts. */
export declare const WORKTREE_SIZES_ROUTE = "/api/plugins/dsh-studio-worktrees/sizes";
/** The diff route: the bounded read-only review of one worktree. */
export declare const WORKTREE_DIFF_ROUTE = "/api/plugins/dsh-studio-worktrees/diff";
/** One exact Fetch route of the Host Connection service. */
export interface FetchRoute {
    readonly path: string;
    readonly methods: readonly string[];
    readonly requestBody: 'buffered';
    fetch(request: Request): Promise<Response>;
}
/** One measured size as the panel receives it. */
export interface WireSize {
    /** null when no complete measurement exists and the latest scan failed. */
    readonly bytes: number | null;
    /** ISO instant of the scan that produced the value. */
    readonly measuredAt: string;
    /** The scan stopped before the checkout was fully measured. */
    readonly partial: boolean;
    readonly reason?: string;
}
/** One worktree row as the panel receives it. */
export interface WireWorktree {
    readonly path: string;
    readonly branch: string | null;
    readonly head: string;
    readonly primary: boolean;
    readonly status: WorktreeStatus;
    readonly reason: string;
    readonly permanent: boolean;
    readonly safe: boolean;
    readonly eligible: boolean;
    readonly detached: boolean;
    readonly created: string | null;
    readonly lastActivity: string | null;
    readonly merged: boolean | null;
    readonly changedFiles: number;
    readonly unmergedCommits: number;
    /** The Host can issue a review-bound force confirmation for this row. */
    readonly confirmable: boolean;
    /** The last measured disk usage; null until a scan ran. */
    readonly size: WireSize | null;
}
/** The list response. */
export interface ListPayload {
    readonly repo: {
        readonly primary: string;
        readonly base: string | null;
        readonly scope: WorktreesConfig['autoRemove'];
        readonly sweepAt: string;
        readonly staleDays: number;
        readonly minIdleMinutes: number;
        /** Agents running a turn in this workspace right now. */
        readonly liveAgents: number;
    };
    readonly worktrees: readonly WireWorktree[];
}
/** One uncommitted or untracked file as the panel receives it. */
export interface WireFile {
    readonly path: string;
    readonly code: string;
    readonly untracked: boolean;
}
/** The fingerprint-bound confirmation payload for an unsafe delete. */
export interface ConfirmationPayload {
    readonly fingerprint: string;
    readonly reason: string;
    readonly commits: readonly string[];
    readonly commitsComplete: boolean;
    readonly files: readonly WireFile[];
    readonly filesComplete: boolean;
}
/** The detail response. */
export interface DetailPayload {
    readonly worktree: WireWorktree;
    readonly commits: readonly string[];
    readonly commitsComplete: boolean;
    readonly files: readonly WireFile[];
    readonly filesComplete: boolean;
    readonly confirmation?: ConfirmationPayload;
    /** Why no confirmation can be issued; the delete is refused. */
    readonly refusal?: string;
}
/** The reports response. */
export interface ReportsPayload {
    readonly reports: readonly SweepReport[];
    readonly failure?: ReportFailure;
}
/** The sweep response. */
export interface SweepPayload {
    readonly report: SweepReport;
    readonly reportError?: string;
}
/** The remove response. */
export interface RemovePayload {
    readonly ok: true;
    readonly path: string;
    readonly forced: boolean;
}
/** One cleanup category's linked count and measured size. */
export interface WireCategory {
    readonly count: number;
    readonly size: WireSize | null;
}
/** One workspace row of the vertical overview. */
export interface WireWorkspace {
    /** The Host-issued identifier, never a caller-supplied path. */
    readonly id: string;
    readonly name: string;
    readonly primary: string;
    readonly base: string | null;
    readonly current: boolean;
    readonly linked: number;
    readonly liveAgents: number;
    readonly safe: WireCategory;
    readonly review: WireCategory;
    readonly inUse: WireCategory;
    /** Every linked row's measured size; the primary checkout is excluded. */
    readonly total: WireSize | null;
}
/** The overview response. */
export interface OverviewPayload {
    readonly current: string | null;
    readonly workspaces: readonly WireWorkspace[];
}
/** One checkout's measurement in a sizes response. */
export interface WireSizedPath {
    readonly path: string;
    readonly size: WireSize | null;
}
/** The sizes response: every checkout of the requested workspace. */
export interface SizesPayload {
    readonly sizes: readonly WireSizedPath[];
}
/** One reviewed file as the panel receives it. */
export interface WireDiffFile {
    readonly path: string;
    readonly code: string;
    readonly untracked: boolean;
    readonly additions: number | null;
    readonly deletions: number | null;
    readonly binary: boolean;
    readonly diff: string;
    readonly truncated: boolean;
    readonly notReviewable?: string;
}
/** One reviewed commit as the panel receives it. */
export interface WireDiffCommit {
    readonly hash: string;
    readonly subject: string;
    readonly at: string | null;
}
/** The bounded change review of one linked worktree. */
export interface DiffPayload {
    readonly worktree: WireWorktree;
    readonly base: string | null;
    readonly detached: boolean;
    readonly commits: readonly WireDiffCommit[];
    readonly commitsComplete: boolean;
    readonly commitFiles: readonly WireDiffFile[];
    readonly workingFiles: readonly WireDiffFile[];
    readonly truncated: boolean;
    readonly truncatedReason?: string;
    /** The exact loss the force confirmation carries; absent when unverifiable. */
    readonly confirmation?: ConfirmationPayload;
    /** Why force delete is unavailable; the review is still readable. */
    readonly refusal?: string;
}
/**
 * The Host-side workspace registry the overview, sizes, and retained-workspace
 * addressing read. Every identifier is issued here, so a request never names a
 * path the Host has not resolved itself.
 */
export interface WorktreeViews {
    /**
     * The retained workspace and the Git common directory it was enrolled with.
     * The Host verifies the path still resolves to that repository; undefined
     * means the identifier is unknown or the path now holds another repository.
     */
    workspaceById(id: string): Promise<{
        workspace: string;
        commonDir: string;
        commonId: string;
    } | undefined>;
    /** Every retained workspace with its cached sizes and category counts. */
    overview(currentWorkspace: string | undefined): Promise<OverviewPayload>;
    /** Measure one workspace's checkouts; a rescan bypasses a fresh cache. */
    measure(workspace: string, rescan: boolean, expectedCommonDir?: string): Promise<Map<string, WireSize>>;
    /** The cached sizes of the given paths; never scans. */
    cachedSizes(paths: readonly string[]): ReadonlyMap<string, WireSize>;
    /**
     * The recorded report-write failure of a Host-issued id, readable without a
     * fresh repository lookup so an unverifiable identity cannot hide it.
     */
    retainedFailure?(id: string): ReportFailure | undefined;
}
/** What the routes need from the Host wiring. */
export interface WorktreeRoutesHost {
    readonly config: WorktreesConfig;
    now(): number;
    /** The workspace of a live session, or undefined when the session is not live. */
    workspaceOf(sessionId: string): string | undefined;
    readRepository(workspace: string): Promise<RepositoryFacts>;
    /** A focused re-read of one candidate, used immediately before a removal. */
    readCandidate(workspace: string, path: string, expectedCommonDir?: string, expectedCommonId?: string): Promise<CandidateRead | undefined>;
    /** One bounded status-only inventory at a checkout path. */
    readonly readStatus?: (path: string) => Promise<{
        readonly changed: readonly ChangedFile[];
        readonly complete: boolean;
        readonly issue?: string;
    }>;
    /** Agents executing a turn in this workspace right now. */
    liveAgentCount(workspace: string): Promise<number>;
    /**
     * The live set again, synchronously: a turn that started during a read is
     * counted without another await before a removal.
     */
    liveAgentCountNow?(workspace: string): number;
    /** Run (or refuse as already running) one sweep for the workspace's repository. */
    sweep(workspace: string, trigger: SweepTrigger, expectedCommonDir?: string, expectedCommonId?: string): Promise<SweepOutcome>;
    /** The stored reports and the latest in-memory report-write failure. */
    reports(workspace: string, expectedCommonDir?: string, expectedCommonId?: string): Promise<ReportsPayload>;
    /** Remove one checkout; the caller has already applied the delete policy. */
    remove(primary: string, path: string, force: boolean): Promise<void>;
    /** The Host's Git seam for review reads; tests inject a recording runner. */
    readonly git?: GitOptions;
    /** The workspace registry; tests and hosts without it register the base routes only. */
    readonly views?: WorktreeViews;
}
/** Whether the Host can review and confirm a force delete for this row. */
export declare function rowConfirmable(row: PlannedWorktree, facts: WorktreeFacts | undefined, baseCommit: string | undefined, liveAgents: number): boolean;
/**
 * The sha256 of the exact head, its branch ref or detached state, the full
 * commits outside the base branch, the content of every changed file (a symlink
 * by its target bytes), and the index entries (mode, blob id, stage) for those
 * paths. A new path, new working content, an index-only change, another commit,
 * a changed head, or a detach/rebranch changes it.
 */
export declare function worktreeFingerprint(facts: WorktreeFacts, baseCommit: string, git?: GitOptions): Promise<{
    fingerprint: string;
    commits: readonly string[];
    commitsComplete: boolean;
}>;
/** Why a confirmation cannot be issued for an unsafe row, or undefined when it can. */
export declare function confirmationRefusal(row: PlannedWorktree, facts: WorktreeFacts, baseCommit: string | undefined): string | undefined;
/** Build the five Fetch routes over one Host wiring. */
export declare function createWorktreeRoutes(host: WorktreeRoutesHost): FetchRoute[];
