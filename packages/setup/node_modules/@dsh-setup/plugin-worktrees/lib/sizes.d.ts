/**
 * Bounded disk-usage measurement for linked checkouts.
 *
 * A scan walks one checkout without following symlinks or junctions. It stops
 * at a file count, an elapsed time, an unreadable directory, or another
 * registered checkout root; a stopped scan is reported as partial with the
 * reason, never as zero. The cache keeps the last value so the panel can show it
 * until a rescan replaces it.
 */
/** One checkout's measured disk usage. */
export interface SizeMeasurement {
    readonly bytes: number;
    /** When the scan finished, epoch milliseconds. */
    readonly measuredAt: number;
    /** The scan stopped before the whole checkout was measured. */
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
/** The measurement cache: the last value per checkout path plus its lifetime. */
export declare class SizeCache {
    private readonly now;
    private readonly freshMs;
    private readonly values;
    constructor(now?: () => number, freshMs?: number);
    /** The last measurement, even a stale one; undefined when never measured. */
    get(path: string): SizeMeasurement | undefined;
    /** Whether the stored measurement is still fresh. */
    isFresh(path: string): boolean;
    set(path: string, measurement: SizeMeasurement): void;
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
}
/**
 * Measure every checkout of one workspace, reusing fresh cache entries unless
 * `rescan` is set. Registered checkouts are mutually excluded as scan roots, so
 * a parent scan stops at a nested checkout and every file has one owner.
 */
export declare function measureWorkspace(checkouts: readonly SizedCheckout[], cache: SizeCache, options?: WorkspaceScanOptions): Promise<Map<string, SizeMeasurement>>;
/** Sum several measurements; null when none exists. A partial child makes the total partial. */
export declare function aggregateSizes(measurements: readonly (SizeMeasurement | undefined)[]): SizeMeasurement | undefined;
