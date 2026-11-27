import type { WorktreesConfig } from './config.js';
import { type CandidateRead, type RepositoryFacts, type WorktreeFacts } from './git.js';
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
export declare const WORKTREES_ROUTE = "/api/plugins/dsh-setup-worktrees/list";
/** The detail route: one worktree's commits outside the base and uncommitted files. */
export declare const WORKTREE_DETAIL_ROUTE = "/api/plugins/dsh-setup-worktrees/detail";
/** The reports route: the stored sweeps and the latest in-memory write failure. */
export declare const WORKTREE_REPORTS_ROUTE = "/api/plugins/dsh-setup-worktrees/reports";
/** The sweep route: `Sweep now`. */
export declare const WORKTREE_SWEEP_ROUTE = "/api/plugins/dsh-setup-worktrees/sweep";
/** The remove route: a safe delete or a fingerprint-bound confirmed delete. */
export declare const WORKTREE_REMOVE_ROUTE = "/api/plugins/dsh-setup-worktrees/remove";
/** One exact Fetch route of the Host Connection service. */
export interface FetchRoute {
    readonly path: string;
    readonly methods: readonly string[];
    readonly requestBody: 'buffered';
    fetch(request: Request): Promise<Response>;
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
/** What the routes need from the Host wiring. */
export interface WorktreeRoutesHost {
    readonly config: WorktreesConfig;
    now(): number;
    /** The workspace of a live session, or undefined when the session is not live. */
    workspaceOf(sessionId: string): string | undefined;
    readRepository(workspace: string): Promise<RepositoryFacts>;
    /** A focused re-read of one candidate, used immediately before a removal. */
    readCandidate(workspace: string, path: string): Promise<CandidateRead | undefined>;
    /** Agents executing a turn in this workspace right now. */
    liveAgentCount(workspace: string): Promise<number>;
    /**
     * The live set again, synchronously: a turn that started during a read is
     * counted without another await before a removal.
     */
    liveAgentCountNow?(workspace: string): number;
    /** Run (or refuse as already running) one sweep for the workspace's repository. */
    sweep(workspace: string, trigger: SweepTrigger): Promise<SweepOutcome>;
    /** The stored reports and the latest in-memory report-write failure. */
    reports(workspace: string): Promise<ReportsPayload>;
    /** Remove one checkout; the caller has already applied the delete policy. */
    remove(primary: string, path: string, force: boolean): Promise<void>;
}
/**
 * The sha256 of the exact head, its branch ref or detached state, the full
 * commits outside the base branch, the content of every changed file (a symlink
 * by its target bytes), and the index entries (mode, blob id, stage) for those
 * paths. A new path, new working content, an index-only change, another commit,
 * a changed head, or a detach/rebranch changes it.
 */
export declare function worktreeFingerprint(facts: WorktreeFacts, baseCommit: string): Promise<{
    fingerprint: string;
    commits: readonly string[];
    commitsComplete: boolean;
}>;
/** Why a confirmation cannot be issued for an unsafe row, or undefined when it can. */
export declare function confirmationRefusal(row: PlannedWorktree, facts: WorktreeFacts, baseCommit: string | undefined): string | undefined;
/** Build the five Fetch routes over one Host wiring. */
export declare function createWorktreeRoutes(host: WorktreeRoutesHost): FetchRoute[];
