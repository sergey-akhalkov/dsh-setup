/**
 * Read-only source resolvers and the per-check request budget. Every request
 * uses `redirect: 'manual'`; a redirect fails its request without contacting
 * the target. Caps: one request per release/fork/range row, four per commit
 * row, four in flight, ten seconds each, twenty seconds in total.
 */
import type { InventoryRow } from './inventory.js';
/** One request function; tests inject a fake. */
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
/** A failed source request with a stable, display-safe message. */
export declare class SourceError extends Error {
    readonly name: string;
}
/** A redirect was answered and refused. */
export declare class RedirectRefusedError extends SourceError {
    readonly name = "RedirectRefusedError";
}
/** The check's request or time budget ran out. */
export declare class BudgetExceededError extends SourceError {
    readonly name = "BudgetExceededError";
}
/** Budget knobs; defaults are the accepted caps. */
export interface BudgetOptions {
    readonly fetcher: Fetcher;
    readonly inFlight?: number;
    readonly perRequestMs?: number;
    readonly totalMs?: number;
    readonly now?: () => number;
}
/** The shared request budget for one check. */
export declare class CheckBudget {
    #private;
    constructor(options: BudgetOptions);
    /** Remaining total budget in milliseconds. */
    remaining(): number;
    /**
     * Consume one request inside the budget: the timer, abort signal, and
     * concurrency slot stay active until `read` finishes with the body.
     */
    request<T>(url: string, read: (response: Response) => Promise<T>): Promise<T>;
}
/** One parsed JSON page and whether the source advertises another page. */
export interface JsonPage {
    readonly body: unknown;
    readonly hasNext: boolean;
}
/** A row-scoped request allowance. */
export declare class RowBudget {
    #private;
    constructor(budget: CheckBudget, max: number);
    /** Requests this row made so far. */
    get count(): number;
    page(url: string): Promise<JsonPage>;
    json(url: string): Promise<unknown>;
}
/** One published release: a comparable version and its page. */
export interface Release {
    readonly version: string;
    readonly link: string;
    readonly tag?: string;
}
/** The source page for a row when no concrete release exists. */
export declare function sourceLink(row: InventoryRow): string | undefined;
/** The release page for one concrete version. */
export declare function releaseLink(row: InventoryRow, release: Release): string;
/** npm registry versions for a package name. */
export declare function npmReleases(row: RowBudget, name: string): Promise<Release[]>;
/** PyPI release versions for a package name. */
export declare function pypiReleases(row: RowBudget, name: string): Promise<Release[]>;
/** GitHub published releases, newest API order, with their tag names. */
export declare function githubReleases(row: RowBudget, repository: string): Promise<Release[]>;
/** One released tag, in GitHub's newest-publication order. */
export interface ReleaseTag {
    readonly tag: string;
    readonly link: string;
}
/**
 * GitHub published tags in newest-publication order. A commit row compares the
 * newest published tag, not the highest semantic version, so non-semver tags
 * stay eligible.
 */
export declare function githubReleaseTags(row: RowBudget, repository: string): Promise<ReleaseTag[]>;
/** Node.js release versions from the distribution index. */
export declare function nodeReleases(row: RowBudget): Promise<Release[]>;
/** The newest release tag's commit for a commit row. */
export interface TagCommit {
    readonly tag: string;
    readonly commit: string;
}
/** Resolve one release tag to its commit, reading a tag object when annotated. */
export declare function tagCommit(row: RowBudget, repository: string, tag: string): Promise<TagCommit>;
/** The compare status of pinned...tagCommit. */
export type CompareStatus = 'ahead' | 'behind' | 'identical' | 'diverged';
/** Compare two commits by ancestry. */
export declare function compareCommits(row: RowBudget, repository: string, pinned: string, tagCommit: string): Promise<CompareStatus>;
