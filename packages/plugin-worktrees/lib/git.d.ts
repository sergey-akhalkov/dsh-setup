import type { FileHandle } from 'node:fs/promises';
/**
 * The bounded Git seam for the worktree inventory. The shell is never used:
 * every invocation has a fixed argument list, and the only variable part is a
 * path this module itself resolved.
 *
 * Every per-worktree read is bounded. A timeout, a byte cap, or a command
 * failure leaves the read incomplete, never clean; a git command that could
 * not run never turns into "merged and clean".
 */
/** One fixed-argument git invocation's result. */
export interface GitResult {
    readonly stdout: Buffer;
    /** The byte cap was reached before git finished writing. */
    readonly truncated: boolean;
    /** Bounded stderr, kept even on a zero exit so warnings fail a cleanliness read. */
    readonly stderr?: string;
}
/** Extra options one git invocation accepts. */
export interface GitCallOptions {
    readonly signal?: AbortSignal;
    /** Stop reading and kill git after this many stdout bytes. */
    readonly maxBytes?: number;
}
/** The injectable git seam; tests substitute it to force timeouts and caps. */
export type GitRunner = (args: readonly string[], cwd: string, options?: GitCallOptions) => Promise<GitResult>;
/** A git invocation exited non-zero. */
export declare class GitCommandError extends Error {
    readonly exitCode: number | null;
    constructor(message: string, exitCode: number | null);
}
/** A git invocation exceeded its per-command timeout. */
export declare class GitTimeoutError extends Error {
    constructor(message: string);
}
/** The production runner: spawn git, stream stdout, enforce the optional byte cap. */
export declare function defaultGitRunner(args: readonly string[], cwd: string, options?: GitCallOptions): Promise<GitResult>;
/** Tuning for one repository read. */
export interface GitOptions {
    readonly run?: GitRunner;
    /** Per-command timeout. A timeout is an incomplete read, never a clean one. */
    readonly timeoutMs?: number;
    /** Byte cap for one status read; reaching it marks the read truncated. */
    readonly statusMaxBytes?: number;
    /** Entry cap for the status read; exceeding it marks the read truncated. */
    readonly maxChangedFiles?: number;
    /** Entry cap for `git ls-files -v`; exceeding it makes the read incomplete. */
    readonly maxFlaggedFiles?: number;
    /** Commit cap for the commits outside the base branch. */
    readonly maxUnmergedCommits?: number;
    /** Concurrency of per-worktree reads. */
    readonly worktreeConcurrency?: number;
}
/**
 * One read-only Git command for the panel's review and fingerprint paths.
 * Reaching the byte cap is reported, never thrown, so the caller can render the
 * available content with a truncation marker.
 */
export declare function readGitText(args: readonly string[], cwd: string, options?: GitOptions, maxBytes?: number): Promise<{
    text: string;
    truncated: boolean;
}>;
/** One linked checkout as `git worktree list --porcelain` reports it. */
export interface CheckoutEntry {
    readonly path: string;
    readonly head: string;
    readonly branch?: string;
    readonly detached: boolean;
    readonly bare: boolean;
    readonly locked?: string;
    readonly prunable?: string;
}
/** One entry of `git status --porcelain=v1`: the XY code and the literal path. */
export interface ChangedFile {
    readonly path: string;
    readonly code: string;
    readonly untracked: boolean;
}
/** The result of the flagged-file check (`assume-unchanged` / `skip-worktree`). */
export interface FlaggedFile {
    readonly path: string;
    readonly tag: string;
    /** The file's content differs from the index entry. */
    readonly differs: boolean;
}
/** Everything one read learns about one linked checkout. */
export interface WorktreeFacts {
    readonly checkout: CheckoutEntry;
    /**
     * Creation time in epoch milliseconds: a linked checkout's Git registration
     * time, else the checkout directory's birth time.
     */
    readonly createdMs: number;
    /** The creation time was established; false leaves the age unproven. */
    readonly createdComplete: boolean;
    readonly createdIssue?: string;
    /** The newest of the branch's last commit and the changed paths' mtimes. */
    readonly lastActivityMs: number;
    /** The branch's commit time was read; a failed read keeps the checkout. */
    readonly activityComplete: boolean;
    readonly activityIssue?: string;
    readonly changed: readonly ChangedFile[];
    readonly statusComplete: boolean;
    /** Why the status read is incomplete; set only when `statusComplete` is false. */
    readonly statusIssue?: string;
    readonly merged?: boolean;
    readonly unmerged: readonly string[];
    readonly unmergedComplete: boolean;
    readonly flagged: readonly FlaggedFile[];
    readonly flaggedComplete: boolean;
    readonly flaggedIssue?: string;
    readonly submodulePopulated: boolean;
    readonly submoduleIssue?: string;
    /**
     * Relative paths of other repositories' checkouts nested below this one,
     * ignored directories included. A nonempty list is a checkout removal would
     * erase.
     */
    readonly nestedCheckouts: readonly string[];
    /** Relative paths of populated submodule checkouts (tracked gitlinks). */
    readonly submoduleCheckouts: readonly string[];
    /** The bounded nested-checkout scan finished; false leaves removal unproven. */
    readonly nestedComplete: boolean;
    readonly nestedIssue?: string;
    /** Canonical paths of other registered checkouts strictly inside this one. */
    readonly contains: readonly string[];
}
/** The repository a workspace belongs to, with the base branch ancestry is measured against. */
export interface RepositoryFacts {
    readonly primary: string;
    readonly commonDir: string;
    readonly base?: string;
    readonly baseCommit?: string;
    readonly worktrees: readonly WorktreeFacts[];
}
/** Path comparison on the host filesystem: case-insensitive on Windows. */
export declare function samePath(left: string, right: string): boolean;
/** Whether `child` is strictly inside `parent` (never equal). */
export declare function isInside(parent: string, child: string): boolean;
/** Parse one `git worktree list --porcelain` document. */
export declare function parseWorktreeList(text: string): CheckoutEntry[];
/** Parse one `git worktree list --porcelain -z` document; NUL fields, empty field ends a block. */
export declare function parseWorktreeListZ(text: string): CheckoutEntry[];
/** List every linked checkout of the repository containing `cwd`. */
export declare function listCheckouts(cwd: string, options?: GitOptions): Promise<CheckoutEntry[]>;
/** The repository identity for one workspace, without per-worktree reads. */
export interface RepositoryIdentity {
    readonly primary: string;
    readonly commonDir: string;
    /**
     * True when the inventory has no checkout-backed primary (a bare repository):
     * `primary` is the bare Git directory, never a report-store root.
     */
    readonly bare: boolean;
    readonly base?: string;
    readonly baseCommit?: string;
}
/**
 * Resolve the primary checkout, the Git common directory, and the base branch.
 * The base is `main` when it exists, else the primary checkout's branch; when
 * neither resolves the repository has no ancestry to measure against.
 */
export declare function resolveRepositoryIdentity(workspace: string, options?: GitOptions): Promise<RepositoryIdentity>;
/** One directory entry the nested-checkout scan needs to inspect. */
export interface NestedDirectoryEntry {
    readonly name: string;
    isDirectory(): boolean;
}
/**
 * Find Git checkouts nested below one working tree, ignored directories
 * included. Bounded: a scan that hits a cap or cannot read a directory proves
 * nothing about the rest, so it reports incomplete instead of clear.
 */
export declare function readNestedCheckouts(root: string, openDirectory?: (path: string) => Promise<AsyncIterable<NestedDirectoryEntry>>, markerExists?: (path: string) => Promise<boolean>): Promise<{
    checkouts: string[];
    complete: boolean;
    issue?: string;
}>;
/** One bounded, failure-safe read of one linked checkout. */
export declare function readWorktree(checkout: CheckoutEntry, identity: RepositoryIdentity, options?: GitOptions, signal?: AbortSignal): Promise<WorktreeFacts>;
/** Read at most MAX+1 bytes from one open handle, proving EOF or overflow. */
export declare function readBoundedMarker(handle: Pick<FileHandle, 'read'>): Promise<string | undefined>;
/** Read every linked worktree of the workspace's repository. */
export declare function readRepository(workspace: string, options?: GitOptions): Promise<RepositoryFacts>;
/** Run `mapper` over `items` with at most `limit` in flight. */
export declare function mapLimit<T, R>(items: readonly T[], limit: number, mapper: (item: T) => Promise<R>): Promise<R[]>;
/** One file's content exceeded the fingerprint input budget. */
export declare class ContentBudgetError extends Error {
    constructor(message: string);
}
/**
 * The sha256 of one file's content, its symlink target bytes, or a fixed marker.
 * `maxBytes` bounds one regular file's read so an oversized loss set cannot
 * allocate without limit; the error leaves the fingerprint unissued.
 */
export declare function contentDigest(path: string, maxBytes?: number): Promise<string>;
/**
 * The index entries for the given paths, one `mode sha stage\tpath` line per
 * stage, sorted. A partially staged file keeps the same worktree bytes while
 * its staged blob changes, so this belongs in the deletion fingerprint.
 */
export declare function readIndexLines(cwd: string, paths: readonly string[], options?: GitOptions): Promise<string[]>;
/** The full list of commits reachable from `head` but not from `base`. */
export declare function commitsOutsideBase(cwd: string, baseCommit: string, head: string, options?: GitOptions & {
    readonly limit?: number;
}): Promise<{
    commits: string[];
    complete: boolean;
}>;
/** Remove one checkout; `--force` is passed only by a matching confirmed request. */
export declare function removeCheckout(primary: string, path: string, force: boolean, options?: GitOptions, signal?: AbortSignal): Promise<void>;
/** One candidate's focused re-read, used immediately before removal. */
export interface CandidateRead {
    readonly identity: RepositoryIdentity;
    readonly facts: WorktreeFacts;
    /** The final registration no longer matches the facts; the candidate is kept. */
    readonly changedReason?: string;
}
/**
 * Re-read one worktree only, without waiting for unrelated checkouts: Git
 * registration, the candidate's own safety facts, and containment of every
 * other registered checkout. Returns undefined only when the path is no longer
 * a registered worktree; a registration that changed during the read is
 * returned with `changedReason` and unproven ancestry.
 */
export declare function readCandidateWorktree(workspace: string, wantedPath: string, options?: GitOptions, signal?: AbortSignal): Promise<CandidateRead | undefined>;
