/**
 * Bounded disk-usage measurement for linked checkouts.
 *
 * A scan walks one checkout without following symlinks or junctions. It stops
 * at a file count, an elapsed time, an unreadable directory, or another
 * registered checkout root; a stopped scan is reported as partial with the
 * reason. A failed rescan never replaces a complete value: the cache keeps the
 * last complete measurement and marks it partial with the new failure reason.
 */
/** One checkout's measured disk usage. */
export interface SizeMeasurement {
    /** null when no complete measurement exists and the latest scan failed. */
    readonly bytes: number | null;
    /** When the scan finished, epoch milliseconds. */
    readonly measuredAt: number;
    /** The scan stopped before the checkout was fully measured. */
    readonly partial: boolean;
    /** Why the scan stopped early; set only when `partial` is true. */
    readonly reason?: string;
}
/** Defaults for one scan and the cache lifetime. */
export declare const DEFAULT_MAX_SIZE_FILES = 20000;
export declare const DEFAULT_MAX_SIZE_ELAPSED_MS = 5000;
export declare const DEFAULT_SIZES_FRESH_MS = 120000;
/** One scan's request. */
export interface SizeScanOptions {
    readonly root: string;
    /** Other registered checkout roots: their subtrees are owned by them, not this scan. */
    readonly excludeRoots?: readonly string[];
    readonly maxFiles?: number;
    readonly maxElapsedMs?: number;
    readonly now?: () => number;
}
/** Measure one checkout; never follows a symlink or junction. */
export declare function measureCheckout(options: SizeScanOptions): Promise<SizeMeasurement>;
/** The measurement cache: the last scan, the last complete value, and their lifetime. */
export declare class SizeCache {
    private readonly now;
    private readonly freshMs;
    private readonly latest;
    private readonly complete;
    constructor(now?: () => number, freshMs?: number);
    /**
     * The value to display: a partial rescan retains the last complete bytes and
     * adds the new failure reason. A partial value before any complete scan keeps
     * its measured lower bound; a failed root scan reports unknown (null).
     */
    get(path: string): SizeMeasurement | undefined;
    /** The stored value, without the last-complete substitution. */
    raw(path: string): SizeMeasurement | undefined;
    /** Whether the last scan is still fresh. */
    isFresh(path: string): boolean;
    set(path: string, measurement: SizeMeasurement): void;
    /** Forget every measurement; a replaced repository must start unmeasured. */
    clear(): void;
}
/** One checkout a workspace scan measures. */
export interface SizedCheckout {
    readonly path: string;
}
/** The scan limits a workspace measurement applies to every checkout. */
export interface WorkspaceScanOptions {
    readonly now?: () => number;
    readonly maxFiles?: number;
    readonly maxElapsedMs?: number;
    /** Bypass a fresh cache entry. */
    readonly rescan?: boolean;
    /** Other known checkouts whose subtrees belong to another workspace. */
    readonly extraRoots?: readonly string[];
}
/**
 * Measure every checkout of one workspace, reusing fresh cache entries unless
 * `rescan` is set. Registered checkouts are mutually excluded as scan roots, so
 * a parent scan stops at a nested checkout and every file has one owner.
 */
export declare function measureWorkspace(checkouts: readonly SizedCheckout[], cache: SizeCache, options?: WorkspaceScanOptions): Promise<Map<string, SizeMeasurement>>;
/**
 * Sum several measurements; undefined when nothing was measured. A missing
 * measurement or a partial child makes the total partial; the bytes are a known
 * subtotal, never presented as exact.
 */
export declare function aggregateSizes(measurements: readonly (SizeMeasurement | undefined)[]): SizeMeasurement | undefined;
