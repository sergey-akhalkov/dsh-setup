import type { RepositoryFacts, WorktreeFacts } from './git.js';
/**
 * The pure removal policy: it turns Git facts plus configuration into one
 * decision per linked worktree, with the reason the panel and the report show.
 *
 * Two protection classes exist. A permanent protection refuses every removal,
 * including a confirmed manual delete. An advisory protection blocks only the
 * automatic sweep; the owner can still delete the checkout through the panel
 * with the unsafe-deletion confirmation.
 */
/** Automatic scope: lane worktrees, every worktree, or nothing. */
export type AutoRemoveScope = 'managed' | 'all' | 'off';
/** The policy-relevant configuration. */
export interface PolicyConfig {
    readonly staleDays: number;
    readonly minIdleMinutes: number;
    readonly autoRemove: AutoRemoveScope;
}
/** One derived status shown for a worktree; `merged` means the sweep would remove it now. */
export type WorktreeStatus = 'primary' | 'snapshot' | 'locked' | 'dsh-owned' | 'detached' | 'unknown-base' | 'in use' | 'stalled' | 'unmerged' | 'modified' | 'manual' | 'merged';
/** One worktree's planned row. */
export interface PlannedWorktree {
    readonly path: string;
    readonly head: string;
    readonly branch?: string;
    /** This row is the repository's primary checkout (never removable). */
    readonly primary: boolean;
    readonly status: WorktreeStatus;
    readonly reason: string;
    /** The owner's confirmed delete is refused too, not only the automatic sweep. */
    readonly permanent: boolean;
    /** Merged and clean with a complete read: deletable without a confirmation. */
    readonly safe: boolean;
    /** A sweep may remove it right now without `--force`. */
    readonly eligible: boolean;
    readonly detached: boolean;
    readonly createdMs: number;
    readonly lastActivityMs: number;
    /** The independently computed ancestry fact; null when it could not be determined. */
    readonly merged: boolean | null;
    readonly changedFiles: number;
    readonly unmergedCommits: number;
}
/** The plan for one repository. */
export interface RepositoryPlan {
    readonly primary: string;
    readonly commonDir: string;
    readonly base?: string;
    readonly scope: AutoRemoveScope;
    readonly liveAgents: number;
    readonly worktrees: readonly PlannedWorktree[];
}
/** Whether a checkout is a workflow review snapshot, detached ones included. */
export declare function isSnapshotPath(path: string): boolean;
/** Whether a checkout is DSH-owned under any workspace's `.agents/worktrees/`. */
export declare function isDshOwnedPath(path: string): boolean;
/** Whether a branch is agent-created lane work (the default managed scope). */
export declare function isLaneBranch(branch: string | undefined): boolean;
/** Why a worktree is unsafe to remove automatically, or undefined when the read proves safety. */
export declare function unsafeReason(facts: WorktreeFacts): string | undefined;
/** Plan the removal decision for every linked worktree of one repository. */
export declare function planRepository(repository: RepositoryFacts, config: PolicyConfig, now: number, liveAgents: number): RepositoryPlan;
/** Plan one worktree. */
export declare function planWorktree(facts: WorktreeFacts, repository: Pick<RepositoryFacts, 'primary' | 'base'>, config: PolicyConfig, now: number, liveAgents: number): PlannedWorktree;
/** Whether a plan row can be removed by the owner without a confirmation. */
export declare function isSafeDelete(row: PlannedWorktree): boolean;
/**
 * Whether a confirmed delete may proceed: a permanent protection always refuses,
 * and the row must exist in a fresh plan.
 */
export declare function confirmedDeleteRefusal(facts: WorktreeFacts, repository: Pick<RepositoryFacts, 'primary' | 'base'>, config: PolicyConfig, now: number, liveAgents: number): {
    readonly row: PlannedWorktree;
} | {
    readonly refusal: string;
};
