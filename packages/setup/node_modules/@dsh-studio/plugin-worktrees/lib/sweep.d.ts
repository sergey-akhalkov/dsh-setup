import type { RepositoryFacts, WorktreeFacts } from './git.js';
import { type PlannedWorktree, type PolicyConfig } from './policy.js';
import type { ReportRow, SweepReport } from './report.js';
/**
 * The sweep executor. The repository scan is only a proposal: immediately
 * before each `git worktree remove` the executor re-reads the candidate alone
 * (registration, its own safety facts, containment) and re-checks the live
 * agents, under a per-candidate deadline. A worktree that changed in any
 * protected dimension is kept. Removals are sequential and never pass
 * `--force`; the branch and its commits stay.
 */
/** Why a sweep ran. */
export type SweepTrigger = 'startup' | 'schedule' | 'manual';
/** One candidate's focused re-read. */
export interface CandidateRefresh {
    readonly primary: string;
    readonly base?: string;
    readonly facts: WorktreeFacts;
    /** The final registration changed; the candidate is kept with this reason. */
    readonly changedReason?: string;
}
/** Everything the executor reads and does, injected so tests can fail any step. */
export interface SweepDependencies {
    readonly config: PolicyConfig;
    readonly now: () => number;
    /** The repository scan used for planning; never used to authorize a removal. */
    readonly readRepository: () => Promise<RepositoryFacts>;
    /** The number of agents executing a turn in the workspace right now. */
    readonly liveAgentCount: () => number | Promise<number>;
    /**
     * The synchronous live-agent count for the same workspace, using the
     * membership resolved by the last {@link liveAgentCount}. Unknown sessions
     * count as present, so it can run immediately before a removal.
     */
    readonly liveAgentCountNow?: () => number;
    /**
     * Re-read one candidate only, without waiting for unrelated checkouts.
     * Returns undefined when it is no longer registered.
     */
    readonly refreshCandidate: (path: string, signal?: AbortSignal) => Promise<CandidateRefresh | undefined>;
    /** Remove one checkout without `--force`; the branch stays. */
    readonly remove: (primary: string, path: string, signal?: AbortSignal) => Promise<void>;
    /** Persist one report; a failure is reported and never changes a decision. */
    readonly writeReport: (report: SweepReport) => Promise<boolean>;
    /** Per-candidate deadline covering revalidation and removal. */
    readonly candidateTimeoutMs?: number;
}
/** The outcome of one sweep request. */
export type SweepOutcome = {
    readonly status: 'ran';
    readonly report: SweepReport;
    readonly reportError?: string;
} | {
    readonly status: 'already-running';
};
/** Convert one plan row to the report shape. */
export declare function reportRow(row: PlannedWorktree, error?: string): ReportRow;
/**
 * One workspace's sweep serialization and execution. Triggers that arrive while
 * a sweep runs are refused as "already running", never queued.
 */
export declare class WorkspaceSweeper {
    private readonly deps;
    private running;
    private disposed;
    constructor(deps: SweepDependencies);
    /** Whether a sweep currently owns this workspace. */
    get active(): boolean;
    /** Stop starting removals once the Host is gone; an in-flight read is abandoned. */
    dispose(): void;
    /** Run one sweep, or report that one is already running. */
    sweep(trigger: SweepTrigger): Promise<SweepOutcome>;
    private run;
    /**
     * Revalidate one candidate alone and remove it. The abort signal is checked
     * after every await so an expired deadline cannot reach the removal.
     */
    private removeCandidate;
}
