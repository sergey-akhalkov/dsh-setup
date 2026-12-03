import { type GitOptions, type WorktreeFacts } from './git.js';
/**
 * Bounded, read-only change review for one linked checkout.
 *
 * Two views are produced: the commits outside the base branch and the
 * working-tree changes. Every Git invocation has a fixed argument list and a
 * byte cap; the merged output is capped at 256 KiB, 2000 lines, and 50 files
 * per view, and a capped read is marked truncated rather than silently cut.
 * Files are only read through a path that canonicalizes inside the checkout.
 */
/** Hard output caps for one review response. */
export declare const DIFF_MAX_BYTES: number;
export declare const DIFF_MAX_LINES = 2000;
export declare const DIFF_MAX_FILES = 50;
/** Total changed content the deletion fingerprint may hash; above it force delete is unavailable. */
export declare const FINGERPRINT_MAX_INPUT_BYTES: number;
/** The most commits one review lists. */
export declare const DIFF_MAX_COMMITS = 200;
/** One reviewed file with its bounded unified diff and stats. */
export interface ReviewedFile {
    readonly path: string;
    readonly code: string;
    readonly untracked: boolean;
    /** `null` together with `binary` when Git reports no line stats. */
    readonly additions: number | null;
    readonly deletions: number | null;
    readonly binary: boolean;
    readonly diff: string;
    readonly truncated: boolean;
    /** The path or its content cannot be read; it is named but not diffed. */
    readonly notReviewable?: string;
}
/** One reviewed commit. */
export interface ReviewedCommit {
    readonly hash: string;
    readonly subject: string;
    readonly at: string | null;
}
/** The bounded review of one worktree. */
export interface DiffReview {
    readonly commits: readonly ReviewedCommit[];
    readonly commitsComplete: boolean;
    readonly commitFiles: readonly ReviewedFile[];
    readonly workingFiles: readonly ReviewedFile[];
    readonly truncated: boolean;
    readonly truncatedReason?: string;
}
/** Read the bounded review of one linked checkout. Never writes to it. */
export declare function readDiffReview(facts: WorktreeFacts, baseCommit: string | undefined, git?: GitOptions): Promise<DiffReview>;
