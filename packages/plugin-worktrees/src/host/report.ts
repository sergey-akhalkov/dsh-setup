import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  stat,
  unlink,
} from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { isCanonicalInside } from './git.js'

/**
 * The persistent sweep report: one JSON file per sweep under
 * `<primary checkout>/.dsh/worktrees/reports/`, named by the sweep time in a
 * Windows-safe form, pruned to the last {@link REPORT_RETENTION} recognized
 * reports.
 *
 * The store never follows a report directory outside the primary checkout: a
 * junction or symlink that escapes it writes and prunes nothing. A failed write
 * is remembered in memory and never changes a removal decision.
 */

/** The number of reports the store keeps across restarts. */
export const REPORT_RETENTION = 14

/** One worktree row of a report. */
export interface ReportRow {
  readonly path: string
  readonly branch?: string
  readonly status: string
  readonly reason: string
  readonly error?: string
}

/** One sweep as it is stored and shown. */
export interface SweepReport {
  /** Full ISO timestamp; the filename derives from it. */
  readonly at: string
  readonly trigger: string
  /** The base branch, or null when no base resolved for that sweep. */
  readonly base?: string | null
  readonly removed: readonly ReportRow[]
  readonly kept: readonly ReportRow[]
  readonly failed: readonly ReportRow[]
  /** Present when the sweep could not read the repository at all. */
  readonly error?: string
}

/** The latest report write failure, kept for the Host lifetime. */
export interface ReportFailure {
  readonly at: string
  readonly message: string
}

/** A report filename: `YYYYMMDDTHHMMSSmmmZ.json`, valid on Windows and sortable. */
const REPORT_NAME = /^\d{8}T\d{6}\d{3}Z\.json$/u

/** Derive the stored filename from the sweep timestamp. */
export function reportName(at: Date): string {
  const iso = at.toISOString()
  return `${iso.replace(/[-:.]/gu, '').replace('Z', '')}Z.json`
}

async function canonical(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    return resolve(path)
  }
}

/** The longest existing ancestor of `target`, so a missing tail can be checked before creating it. */
async function longestExisting(target: string): Promise<string> {
  let current = target
  for (;;) {
    try {
      await stat(current)
      return current
    } catch {
      const parent = resolve(current, '..')
      if (parent === current) return current
      current = parent
    }
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Construction options for one retained store. */
export interface ReportStoreOptions {
  /** The primary path is a bare repository, so no checkout can hold reports. */
  readonly noCheckout?: boolean
  /**
   * Re-prove the enrolled repository identity (checkout plus Git common
   * directory) before writing or pruning; false writes and prunes nothing.
   */
  readonly verify?: () => Promise<boolean>
  /** Test seam: runs after the directory check and before a publish or prune step. */
  readonly beforeStep?: (step: 'publish' | 'prune', name: string) => Promise<void>
}

/** One repository's report directory; constructed once per Git common directory. */
export class ReportStore {
  readonly primary: string
  /** The latest write failure; cleared by a later successful write. */
  failure: ReportFailure | undefined
  private readonly options: ReportStoreOptions
  /** The canonical primary captured at enrollment; a later identity change refuses. */
  private readonly boundRoot: Promise<string>

  constructor(primary: string, options: ReportStoreOptions = {}) {
    this.primary = primary
    this.options = options
    this.boundRoot = canonical(primary)
  }

  /** Refuse the store once the canonical primary path resolves somewhere else. */
  private async root(): Promise<string | undefined> {
    const bound = await this.boundRoot
    // Canonical containment is case-sensitive: on a case-sensitive volume a
    // sibling named `Repo` is not the enrolled `repo`, even on Windows.
    return (await canonical(this.primary)) === bound ? bound : undefined
  }

  /** Re-prove the enrolled repository identity supplied by the Host wiring. */
  private async identityHolds(): Promise<boolean> {
    if (this.options.verify === undefined) return true
    try {
      return await this.options.verify()
    } catch {
      return false
    }
  }

  /** The reports directory when it is provably inside the primary checkout. */
  private async directory(create: boolean): Promise<string | undefined> {
    if (this.options.noCheckout === true) return undefined
    const root = await this.root()
    if (root === undefined) return undefined
    const target = join(root, '.dsh', 'worktrees', 'reports')
    const existing = await longestExisting(target)
    const resolvedExisting = await canonical(existing)
    const inside = resolvedExisting === root || isCanonicalInside(root, resolvedExisting)
    if (!inside) return undefined
    const tail = relative(existing, target)
    if (tail.startsWith('..') || isAbsolute(tail)) return undefined
    const candidate = tail === '' ? resolvedExisting : join(resolvedExisting, tail)
    if (create) {
      try {
        await mkdir(candidate, { recursive: true })
      } catch {
        return undefined
      }
    }
    const resolved = await canonical(candidate)
    if (resolved === root || !isCanonicalInside(root, resolved)) return undefined
    return resolved
  }

  private fail(at: string, message: string): void {
    this.failure = { at, message }
  }

  /** Write one report; returns false and records the failure instead of throwing. */
  async write(report: SweepReport): Promise<boolean> {
    const at = report.at
    let name: string
    try {
      name = reportName(new Date(report.at))
    } catch (error) {
      this.fail(at, `the report timestamp is invalid: ${errorText(error)}`)
      return false
    }
    if (!(await this.identityHolds())) {
      this.fail(at, 'the repository identity changed, so nothing was written')
      return false
    }
    const directory = await this.directory(true)
    if (directory === undefined) {
      this.fail(
        at,
        this.options.noCheckout === true
          ? 'the repository has no checkout to hold the report directory'
          : 'the report directory resolves outside the primary checkout, so nothing was written',
      )
      return false
    }
    const identity = await this.directoryIdentity(directory)
    const target = join(directory, name)
    const temporary = join(directory, `.${name}.tmp`)
    let created = false
    try {
      // 'wx' refuses an existing path, so a pre-planted link cannot redirect
      // the write; the rename then replaces no other report.
      const handle = await open(temporary, 'wx')
      created = true
      try {
        await handle.writeFile(`${JSON.stringify(report, null, 2)}\n`, 'utf8')
      } finally {
        await handle.close()
      }
      await this.options.beforeStep?.('publish', name)
      // The directory may have been replaced after validation: re-prove the
      // repository and the canonical path immediately before publishing.
      if (!(await this.identityHolds())) {
        // The directory can still be the verified one; remove only the
        // store-owned temporary there, never through a replacement.
        if (created && (await this.unchanged(directory, identity))) {
          await unlink(temporary).catch(() => undefined)
        }
        created = false
        this.fail(at, 'the repository identity changed while the report was written')
        return false
      }
      if (!(await this.unchanged(directory, identity))) {
        // Do not unlink through the replacement: the temporary path may now
        // name an unrelated file in the new directory, so leave it and refuse.
        created = false
        this.fail(at, 'the report directory changed while the report was written')
        return false
      }
      // shortcut: a swap between this check and the link (or a prune unlink)
      // still races by pathname; publish and unlink relative to a directory
      // handle when the runtime supports it.
      // A hard link publishes without replacing an existing report: two sweeps
      // with the same timestamp keep the first report and fail the second.
      await link(temporary, target)
      await unlink(temporary)
      created = false
    } catch (error) {
      if (created && (await this.unchanged(directory, identity))) {
        await unlink(temporary).catch(() => undefined)
      }
      this.fail(at, `the report could not be written: ${errorText(error)}`)
      return false
    }
    try {
      await this.prune(directory, identity)
    } catch (error) {
      this.fail(at, `the old reports could not be pruned: ${errorText(error)}`)
      return false
    }
    return true
  }

  /** The filesystem identity of the validated directory, when available. */
  private async directoryIdentity(directory: string): Promise<string | undefined> {
    try {
      const stats = await lstat(directory)
      return stats.ino === 0 ? undefined : `${String(stats.dev)}:${String(stats.ino)}`
    } catch {
      return undefined
    }
  }

  /**
   * Whether the directory still resolves to the path and the filesystem object
   * validated for this write. The inode catches a directory swapped for a new
   * one at the same canonical pathname.
   */
  private async unchanged(directory: string, identity?: string): Promise<boolean> {
    try {
      if ((await canonical(directory)) !== directory) return false
      if (identity === undefined) return true
      return (await this.directoryIdentity(directory)) === identity
    } catch {
      return false
    }
  }

  /** The stored reports, newest first. */
  async list(): Promise<SweepReport[]> {
    const directory = await this.directory(false)
    if (directory === undefined) return []
    let names: string[]
    try {
      names = (await readdir(directory, { withFileTypes: true }))
        .filter((entry) => entry.isFile() && REPORT_NAME.test(entry.name))
        .map((entry) => entry.name)
        .sort()
        .reverse()
    } catch {
      return []
    }
    const reports: SweepReport[] = []
    for (const name of names) {
      try {
        const parsed: unknown = JSON.parse(await readFile(join(directory, name), 'utf8'))
        if (isSweepReport(parsed)) reports.push(parsed)
      } catch {
        // A malformed or unreadable report is skipped, never fatal.
      }
    }
    return reports
  }

  /** Keep only the newest {@link REPORT_RETENTION} recognized regular files. */
  private async prune(directory: string, identity?: string): Promise<void> {
    const names = (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && REPORT_NAME.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .reverse()
    for (const name of names.slice(REPORT_RETENTION)) {
      await this.options.beforeStep?.('prune', name)
      // Re-prove the repository identity first, then the canonical directory,
      // immediately before the unlink: a replacement during the identity read
      // must not redirect the deletion.
      if (!(await this.identityHolds())) {
        throw new Error('the repository identity changed while the old reports were pruned')
      }
      if (!(await this.unchanged(directory, identity))) {
        throw new Error('the report directory changed while the old reports were pruned')
      }
      // Only a regular report is pruned; an entry replaced by a directory is
      // left to fail the unlink instead of being followed.
      const candidate = join(directory, name)
      const stats = await lstat(candidate).catch(() => undefined)
      if (stats === undefined || !stats.isFile()) {
        throw new Error('a report entry changed while the old reports were pruned')
      }
      await unlink(candidate)
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRow(value: unknown): value is ReportRow {
  if (!isRecord(value)) return false
  return (
    typeof value.path === 'string' &&
    typeof value.status === 'string' &&
    typeof value.reason === 'string' &&
    (value.branch === undefined || typeof value.branch === 'string') &&
    (value.error === undefined || typeof value.error === 'string')
  )
}

/** A stored report the store is willing to show. */
export function isSweepReport(value: unknown): value is SweepReport {
  if (!isRecord(value)) return false
  if (typeof value.at !== 'string' || typeof value.trigger !== 'string') return false
  if (value.base !== undefined && value.base !== null && typeof value.base !== 'string')
    return false
  if (value.error !== undefined && typeof value.error !== 'string') return false
  for (const key of ['removed', 'kept', 'failed'] as const) {
    const rows = value[key]
    if (!Array.isArray(rows) || !rows.every(isRow)) return false
  }
  return true
}
