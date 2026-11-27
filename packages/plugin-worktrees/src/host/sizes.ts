import type { Dirent } from 'node:fs'
import { lstat, opendir } from 'node:fs/promises'
import { join } from 'node:path'
import { samePath } from './git.js'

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
  readonly bytes: number
  /** When the scan finished, epoch milliseconds. */
  readonly measuredAt: number
  /** The scan stopped before the whole checkout was measured. */
  readonly partial: boolean
  /** Why the scan stopped early; set only when `partial` is true. */
  readonly reason?: string
}

/** Defaults for one scan and the cache lifetime. */
export const DEFAULT_MAX_SIZE_FILES = 20_000
export const DEFAULT_MAX_SIZE_ELAPSED_MS = 5_000
export const DEFAULT_SIZES_FRESH_MS = 120_000

/** One scan's request. */
export interface SizeScanOptions {
  readonly root: string
  /** Other registered checkout roots: their subtrees are owned by them, not this scan. */
  readonly excludeRoots?: readonly string[]
  readonly maxFiles?: number
  readonly maxElapsedMs?: number
  readonly now?: () => number
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Whether `path` is one of the excluded roots. */
function excluded(path: string, roots: readonly string[]): boolean {
  return roots.some((root) => samePath(root, path))
}

/** Measure one checkout; never follows a symlink or junction. */
export async function measureCheckout(options: SizeScanOptions): Promise<SizeMeasurement> {
  const now = options.now ?? Date.now
  const started = now()
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_SIZE_FILES
  const maxElapsedMs = options.maxElapsedMs ?? DEFAULT_MAX_SIZE_ELAPSED_MS
  const excludedRoots = options.excludeRoots ?? []
  const pending: string[] = [options.root]
  let files = 0
  let bytes = 0
  let stop: string | undefined
  while (pending.length > 0 && stop === undefined) {
    if (now() - started >= maxElapsedMs) {
      stop = `the scan took longer than ${String(maxElapsedMs)} ms`
      break
    }
    const current = pending.pop() as string
    let directory: AsyncIterable<Dirent>
    try {
      directory = await opendir(current)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        stop = `the directory "${current}" could not be read: ${errorText(error)}`
      }
      continue
    }
    try {
      for await (const entry of directory) {
        if (files >= maxFiles) {
          stop = `more than ${String(maxFiles)} files; the scan is incomplete`
          break
        }
        if (now() - started >= maxElapsedMs) {
          stop = `the scan took longer than ${String(maxElapsedMs)} ms`
          break
        }
        const absolute = join(current, entry.name)
        if (entry.isDirectory()) {
          if (excluded(absolute, excludedRoots)) continue
          pending.push(absolute)
          continue
        }
        // A symlink or junction is not followed and contributes nothing; the
        // scan must never read or count content outside the checkout.
        if (!entry.isFile()) continue
        let stats: Awaited<ReturnType<typeof lstat>>
        try {
          stats = await lstat(absolute)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
          stop = `the file "${absolute}" could not be inspected: ${errorText(error)}`
          break
        }
        // A file replaced by a link between readdir and lstat is not followed.
        if (!stats.isFile()) continue
        files += 1
        bytes += stats.size
      }
    } catch (error) {
      stop = `the directory "${current}" could not be read: ${errorText(error)}`
    }
  }
  return {
    bytes,
    measuredAt: now(),
    partial: stop !== undefined,
    ...(stop === undefined ? {} : { reason: stop }),
  }
}

/** The measurement cache: the last value per checkout path plus its lifetime. */
export class SizeCache {
  private readonly values = new Map<string, SizeMeasurement>()

  constructor(
    private readonly now: () => number = Date.now,
    private readonly freshMs: number = DEFAULT_SIZES_FRESH_MS,
  ) {}

  /** The last measurement, even a stale one; undefined when never measured. */
  get(path: string): SizeMeasurement | undefined {
    return this.values.get(path)
  }

  /** Whether the stored measurement is still fresh. */
  isFresh(path: string): boolean {
    const value = this.values.get(path)
    return value !== undefined && this.now() - value.measuredAt < this.freshMs
  }

  set(path: string, measurement: SizeMeasurement): void {
    this.values.set(path, measurement)
  }
}

/** One checkout a workspace scan measures. */
export interface SizedCheckout {
  readonly path: string
}

/** The scan limits a workspace measurement applies to every checkout. */
export interface WorkspaceScanOptions {
  readonly now?: () => number
  readonly maxFiles?: number
  readonly maxElapsedMs?: number
  /** Bypass a fresh cache entry. */
  readonly rescan?: boolean
}

/**
 * Measure every checkout of one workspace, reusing fresh cache entries unless
 * `rescan` is set. Registered checkouts are mutually excluded as scan roots, so
 * a parent scan stops at a nested checkout and every file has one owner.
 */
export async function measureWorkspace(
  checkouts: readonly SizedCheckout[],
  cache: SizeCache,
  options: WorkspaceScanOptions = {},
): Promise<Map<string, SizeMeasurement>> {
  const now = options.now ?? Date.now
  const roots = checkouts.map((checkout) => checkout.path)
  const measured = new Map<string, SizeMeasurement>()
  for (const checkout of checkouts) {
    if (options.rescan !== true && cache.isFresh(checkout.path)) {
      const cached = cache.get(checkout.path)
      if (cached !== undefined) {
        measured.set(checkout.path, cached)
        continue
      }
    }
    const measurement = await measureCheckout({
      root: checkout.path,
      excludeRoots: roots.filter((root) => !samePath(root, checkout.path)),
      now,
      ...(options.maxFiles === undefined ? {} : { maxFiles: options.maxFiles }),
      ...(options.maxElapsedMs === undefined ? {} : { maxElapsedMs: options.maxElapsedMs }),
    })
    cache.set(checkout.path, measurement)
    measured.set(checkout.path, measurement)
  }
  return measured
}

/** Sum several measurements; null when none exists. A partial child makes the total partial. */
export function aggregateSizes(
  measurements: readonly (SizeMeasurement | undefined)[],
): SizeMeasurement | undefined {
  let measured = false
  let bytes = 0
  let measuredAt = 0
  const reasons: string[] = []
  for (const measurement of measurements) {
    if (measurement === undefined) continue
    measured = true
    bytes += measurement.bytes
    measuredAt = Math.max(measuredAt, measurement.measuredAt)
    if (measurement.partial) {
      reasons.push(measurement.reason ?? 'a scan stopped before it finished')
    }
  }
  if (!measured) return undefined
  return {
    bytes,
    measuredAt,
    partial: reasons.length > 0,
    ...(reasons.length === 0 ? {} : { reason: reasons.join('; ') }),
  }
}
