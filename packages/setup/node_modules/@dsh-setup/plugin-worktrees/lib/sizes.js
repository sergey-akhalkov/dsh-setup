import { lstat, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { samePath } from './git.js';
/** Defaults for one scan and the cache lifetime. */
export const DEFAULT_MAX_SIZE_FILES = 20_000;
export const DEFAULT_MAX_SIZE_ELAPSED_MS = 5_000;
export const DEFAULT_SIZES_FRESH_MS = 120_000;
function errorText(error) {
    return error instanceof Error ? error.message : String(error);
}
/** Whether `path` is one of the excluded roots. */
function excluded(path, roots) {
    return roots.some((root) => samePath(root, path));
}
/** Measure one checkout; never follows a symlink or junction. */
export async function measureCheckout(options) {
    const now = options.now ?? Date.now;
    const started = now();
    const maxFiles = options.maxFiles ?? DEFAULT_MAX_SIZE_FILES;
    const maxElapsedMs = options.maxElapsedMs ?? DEFAULT_MAX_SIZE_ELAPSED_MS;
    const excludedRoots = options.excludeRoots ?? [];
    const pending = [options.root];
    let files = 0;
    let bytes = 0;
    let stop;
    while (pending.length > 0 && stop === undefined) {
        if (now() - started >= maxElapsedMs) {
            stop = `the scan took longer than ${String(maxElapsedMs)} ms`;
            break;
        }
        const current = pending.pop();
        let directory;
        try {
            directory = await opendir(current);
        }
        catch (error) {
            if (error.code !== 'ENOENT') {
                stop = `the directory "${current}" could not be read: ${errorText(error)}`;
            }
            continue;
        }
        try {
            for await (const entry of directory) {
                if (files >= maxFiles) {
                    stop = `more than ${String(maxFiles)} files; the scan is incomplete`;
                    break;
                }
                if (now() - started >= maxElapsedMs) {
                    stop = `the scan took longer than ${String(maxElapsedMs)} ms`;
                    break;
                }
                const absolute = join(current, entry.name);
                if (entry.isDirectory()) {
                    if (excluded(absolute, excludedRoots))
                        continue;
                    pending.push(absolute);
                    continue;
                }
                // A symlink or junction is not followed and contributes nothing; the
                // scan must never read or count content outside the checkout.
                if (!entry.isFile())
                    continue;
                let stats;
                try {
                    stats = await lstat(absolute);
                }
                catch (error) {
                    if (error.code === 'ENOENT')
                        continue;
                    stop = `the file "${absolute}" could not be inspected: ${errorText(error)}`;
                    break;
                }
                // A file replaced by a link between readdir and lstat is not followed.
                if (!stats.isFile())
                    continue;
                files += 1;
                bytes += stats.size;
            }
        }
        catch (error) {
            stop = `the directory "${current}" could not be read: ${errorText(error)}`;
        }
    }
    return {
        bytes,
        measuredAt: now(),
        partial: stop !== undefined,
        ...(stop === undefined ? {} : { reason: stop }),
    };
}
/** The measurement cache: the last value per checkout path plus its lifetime. */
export class SizeCache {
    now;
    freshMs;
    values = new Map();
    constructor(now = Date.now, freshMs = DEFAULT_SIZES_FRESH_MS) {
        this.now = now;
        this.freshMs = freshMs;
    }
    /** The last measurement, even a stale one; undefined when never measured. */
    get(path) {
        return this.values.get(path);
    }
    /** Whether the stored measurement is still fresh. */
    isFresh(path) {
        const value = this.values.get(path);
        return value !== undefined && this.now() - value.measuredAt < this.freshMs;
    }
    set(path, measurement) {
        this.values.set(path, measurement);
    }
}
/**
 * Measure every checkout of one workspace, reusing fresh cache entries unless
 * `rescan` is set. Registered checkouts are mutually excluded as scan roots, so
 * a parent scan stops at a nested checkout and every file has one owner.
 */
export async function measureWorkspace(checkouts, cache, options = {}) {
    const now = options.now ?? Date.now;
    const roots = checkouts.map((checkout) => checkout.path);
    const measured = new Map();
    for (const checkout of checkouts) {
        if (options.rescan !== true && cache.isFresh(checkout.path)) {
            const cached = cache.get(checkout.path);
            if (cached !== undefined) {
                measured.set(checkout.path, cached);
                continue;
            }
        }
        const measurement = await measureCheckout({
            root: checkout.path,
            excludeRoots: roots.filter((root) => !samePath(root, checkout.path)),
            now,
            ...(options.maxFiles === undefined ? {} : { maxFiles: options.maxFiles }),
            ...(options.maxElapsedMs === undefined ? {} : { maxElapsedMs: options.maxElapsedMs }),
        });
        cache.set(checkout.path, measurement);
        measured.set(checkout.path, measurement);
    }
    return measured;
}
/** Sum several measurements; null when none exists. A partial child makes the total partial. */
export function aggregateSizes(measurements) {
    let measured = false;
    let bytes = 0;
    let measuredAt = 0;
    const reasons = [];
    for (const measurement of measurements) {
        if (measurement === undefined)
            continue;
        measured = true;
        bytes += measurement.bytes;
        measuredAt = Math.max(measuredAt, measurement.measuredAt);
        if (measurement.partial) {
            reasons.push(measurement.reason ?? 'a scan stopped before it finished');
        }
    }
    if (!measured)
        return undefined;
    return {
        bytes,
        measuredAt,
        partial: reasons.length > 0,
        ...(reasons.length === 0 ? {} : { reason: reasons.join('; ') }),
    };
}
