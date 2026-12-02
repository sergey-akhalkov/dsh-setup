import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, open, readdir, readFile, realpath, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'

/**
 * The persistent sweep report: one JSON file per sweep under the machine-local
 * Host state directory
 * `~/.dsh-setup/worktree-reports/<stable repository id>/`, named by the sweep
 * time in a Windows-safe form, pruned to the last {@link REPORT_RETENTION}
 * recognized reports.
 *
 * The directory is keyed by the enrolled repository's canonical common
 * directory and filesystem identity. It is never inside a workspace checkout,
 * so a checkout path, junction, or replacement cannot redirect publication,
 * pruning, or History reads. A repository whose identity cannot be established
 * writes nothing and surfaces the failure.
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

/** A stable directory id from the canonical common directory and its file ID. */
export function reportStoreId(canonicalCommonDir: string, fileId: string): string {
  return createHash('sha256')
    .update(`${canonicalCommonDir}\u0000${fileId}`)
    .digest('hex')
    .slice(0, 32)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Construction options for one retained store. */
export interface ReportStoreOptions {
  /** Override the machine-local state root; tests use a throwaway directory. */
  readonly root?: string
  /** The stable enrolled-repository id; absent means the identity is unproven. */
  readonly repositoryId?: string
  /** Refuse every write and read because the repository identity is unknown. */
  readonly unavailable?: boolean
  /** Every checkout of the repository; the store must be outside all of them. */
  readonly checkouts?: readonly string[]
  /**
   * Re-read the repository's current checkouts before every store access. The
   * enrolment-time list can go stale when a checkout is added near the store;
   * a failed refresh refuses the access instead of trusting old boundaries.
   */
  readonly refreshCheckouts?: () => Promise<readonly string[]>
  /** Re-prove the enrolled repository identity before writing or pruning. */
  readonly verify?: () => Promise<boolean>
  /** Test seam: runs after the directory check and before a publish or prune step. */
  readonly beforeStep?: (step: 'publish' | 'prune', name: string) => Promise<void>
}

/** Resolve a path whose missing tail has not been created yet through its nearest existing ancestor. */
async function realpathAllowMissing(path: string): Promise<string> {
  let candidate = resolve(path)
  const missing: string[] = []
  for (;;) {
    try {
      const real = await realpath(candidate)
      return missing.length === 0 ? real : join(real, ...missing.reverse())
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') throw error
      const parent = resolve(candidate, '..')
      if (parent === candidate) return resolve(path)
      missing.push(basename(candidate))
      candidate = parent
    }
  }
}

/** One repository's machine-local report directory. */
export class ReportStore {
  readonly primary: string
  /** The latest write failure; cleared by a later successful write. */
  failure: ReportFailure | undefined
  /** The latest read diagnostic; kept apart from the write-failure record. */
  readFailure: ReportFailure | undefined
  private readonly options: ReportStoreOptions
  /** A store-level failure such as an unwritable or checkout-local directory. */
  private storeFailure: string | undefined

  constructor(primary: string, options: ReportStoreOptions = {}) {
    this.primary = primary
    this.options = options
  }

  private fail(at: string, message: string): void {
    this.failure = { at, message }
  }

  private readFail(message: string): void {
    this.readFailure = { at: new Date().toISOString(), message }
  }

  private unavailableMessage(): string {
    return 'the repository identity could not be established, so no report was written'
  }

  /** The Host-owned directory for this repository; undefined when unproven. */
  private async directory(create: boolean): Promise<string | undefined> {
    if (this.options.unavailable === true || this.options.repositoryId === undefined) {
      return undefined
    }
    const root = this.options.root ?? join(homedir(), '.dsh-setup', 'worktree-reports')
    const target = join(root, this.options.repositoryId)
    let rootReal: string
    let checkouts: string[]
    try {
      // Re-read the current checkout boundaries. The enrolment-time list can
      // predate a checkout placed around the store, and a failed refresh is not
      // evidence that the old boundaries still hold.
      const paths =
        this.options.refreshCheckouts !== undefined
          ? await this.options.refreshCheckouts()
          : (this.options.checkouts ?? [])
      rootReal = await realpathAllowMissing(root)
      checkouts = await Promise.all(
        [this.primary, ...paths].map(async (path) => realpath(path).catch(() => resolve(path))),
      )
    } catch (error) {
      this.storeFailure = `the report store's checkout boundaries could not be verified: ${errorText(error)}`
      return undefined
    }
    const inside = (base: string, candidate: string): boolean => {
      const rel = relative(base, candidate)
      return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
    }
    if (checkouts.some((checkout) => inside(checkout, rootReal))) {
      this.storeFailure = 'the report store resolves inside a checkout, so nothing was written'
      return undefined
    }
    if (await this.insideAnyCheckout(rootReal)) {
      this.storeFailure = 'the report store resolves inside a checkout, so nothing was written'
      return undefined
    }
    if (create) {
      try {
        await mkdir(target, { recursive: true })
        // The root may sit beneath a junction; resolve it after creation so the
        // direct-child check compares two canonical paths.
        rootReal = await realpath(root)
      } catch (error) {
        this.storeFailure = `the report store directory could not be created: ${errorText(error)}`
        return undefined
      }
    }
    let targetReal: string
    try {
      targetReal = await realpath(target)
    } catch {
      // A missing directory is not a write target; create mode would have made it.
      return undefined
    }
    if (checkouts.some((checkout) => inside(checkout, targetReal))) {
      this.storeFailure = 'the report store resolves inside a checkout, so nothing was written'
      return undefined
    }
    if (await this.insideAnyCheckout(targetReal)) {
      this.storeFailure = 'the report store resolves inside a checkout, so nothing was written'
      return undefined
    }
    // Each repository id must be a direct child of the canonical Host root; a
    // junction to a sibling id would otherwise share one physical store.
    if (relative(rootReal, targetReal) !== this.options.repositoryId) {
      this.storeFailure = 'the report store directory is redirected, so nothing was written'
      return undefined
    }
    return targetReal
  }

  /** Re-prove the enrolled repository identity supplied by the Host wiring. */
  /**
   * Whether any ancestor of the path is a Git checkout, enrolled or not. The
   * enrolled-repository list cannot see a store placed inside another
   * repository's checkout, so the filesystem itself is the boundary.
   */
  private async insideAnyCheckout(path: string): Promise<boolean> {
    let current = path
    for (;;) {
      try {
        await lstat(join(current, '.git'))
        return true
      } catch (error) {
        // Only a confirmed missing marker continues the walk; an unreadable
        // one cannot prove the absence of a checkout, so it refuses the store.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return true
      }
      const parent = resolve(current, '..')
      if (parent === current) return false
      current = parent
    }
  }

  private async identityHolds(): Promise<boolean> {
    if (this.options.verify === undefined) return true
    try {
      return await this.options.verify()
    } catch {
      return false
    }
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
      this.fail(at, this.storeFailure ?? this.unavailableMessage())
      return false
    }
    const target = join(directory, name)
    const temporary = join(directory, `.${name}.${randomUUID()}.tmp`)
    let created = false
    try {
      // The store is Host-owned and outside every checkout; a unique temporary
      // name keeps a stale or pre-planted path from redirecting the write.
      const handle = await open(temporary, 'wx')
      created = true
      try {
        await handle.writeFile(`${JSON.stringify(report, null, 2)}\n`, 'utf8')
      } finally {
        await handle.close()
      }
      await this.options.beforeStep?.('publish', name)
      if (!(await this.identityHolds())) {
        await unlink(temporary).catch(() => undefined)
        created = false
        this.fail(at, 'the repository identity changed while the report was written')
        return false
      }
      // Atomic publication without replacing an existing report: a same-
      // timestamp second sweep keeps the first record and surfaces its failure.
      await link(temporary, target)
      created = false
      await unlink(temporary).catch(() => undefined)
    } catch (error) {
      if (created) await unlink(temporary).catch(() => undefined)
      this.fail(at, `the report could not be written: ${errorText(error)}`)
      return false
    }
    try {
      await this.prune(directory)
    } catch (error) {
      this.fail(at, `the old reports could not be pruned: ${errorText(error)}`)
      return false
    }
    return true
  }

  /** The stored reports, newest first. */
  async list(): Promise<SweepReport[]> {
    const directory = await this.directory(false)
    let names: string[] = []
    if (directory === undefined) {
      if (this.options.unavailable === true || this.options.repositoryId === undefined) {
        if (this.failure === undefined)
          this.fail(new Date().toISOString(), this.unavailableMessage())
        return []
      }
      if (this.storeFailure !== undefined) {
        if (this.failure === undefined) this.fail(new Date().toISOString(), this.storeFailure)
        return []
      }
    } else {
      try {
        names = (await readdir(directory, { withFileTypes: true }))
          .filter((entry) => entry.isFile() && REPORT_NAME.test(entry.name))
          .map((entry) => entry.name)
          .sort()
          .reverse()
      } catch {
        names = []
      }
    }
    if (!(await this.identityHolds())) {
      this.readFail('the repository identity changed, so no history was read')
      return []
    }
    const reports: SweepReport[] = []
    for (const name of names) {
      try {
        const parsed: unknown = JSON.parse(await readFile(join(directory as string, name), 'utf8'))
        if (isSweepReport(parsed)) reports.push(parsed)
      } catch {
        // A malformed or unreadable report is skipped, never fatal.
      }
    }
    // Read-only compatibility: reports from the former checkout-local store
    // remain visible, but are never written, migrated, or pruned by this store.
    // The legacy directory belongs to the primary pathname, so the enrolled
    // identity is proved immediately before and after the read; a repository
    // replacement in between discards the legacy records.
    if (!(await this.identityHolds())) {
      this.readFail('the repository identity changed, so no legacy history was read')
      return reports.sort((left, right) => right.at.localeCompare(left.at))
    }
    const legacy = await this.legacyDirectory()
    if (legacy !== undefined) {
      const legacyReports: SweepReport[] = []
      for (const name of (await readdir(legacy, { withFileTypes: true }).catch(() => []))
        .filter((entry) => entry.isFile() && REPORT_NAME.test(entry.name))
        .map((entry) => entry.name)
        .sort()
        .reverse()) {
        try {
          const parsed: unknown = JSON.parse(await readFile(join(legacy, name), 'utf8'))
          if (isSweepReport(parsed)) legacyReports.push(parsed)
        } catch {
          // The legacy entry is ignored, never repaired.
        }
      }
      if (await this.identityHolds()) reports.push(...legacyReports)
      else this.readFail('the repository identity changed, so no legacy history was returned')
    }
    return reports.sort((left, right) => right.at.localeCompare(left.at))
  }

  /** The former checkout-local reports directory, only when it is inside the primary. */
  private async legacyDirectory(): Promise<string | undefined> {
    const candidate = join(this.primary, '.dsh', 'worktrees', 'reports')
    try {
      const [primaryReal, legacyReal] = await Promise.all([
        realpath(this.primary),
        realpath(candidate),
      ])
      // Exact canonical comparison: a case-distinct sibling repository, reached
      // through a junction, resolves to a different name and is refused.
      const expected = join(primaryReal, '.dsh', 'worktrees', 'reports')
      return legacyReal === expected ? legacyReal : undefined
    } catch {
      return undefined
    }
  }

  /** Keep only the newest {@link REPORT_RETENTION} recognized regular files. */
  private async prune(directory: string): Promise<void> {
    const names = (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && REPORT_NAME.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .reverse()
    for (const name of names.slice(REPORT_RETENTION)) {
      await this.options.beforeStep?.('prune', name)
      if (!(await this.identityHolds())) {
        throw new Error('the repository identity changed while the old reports were pruned')
      }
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

function isRows(value: unknown): value is readonly ReportRow[] {
  return Array.isArray(value) && value.every(isRow)
}

function isSweepReport(value: unknown): value is SweepReport {
  if (!isRecord(value)) return false
  return (
    typeof value.at === 'string' &&
    typeof value.trigger === 'string' &&
    (value.base === undefined || value.base === null || typeof value.base === 'string') &&
    isRows(value.removed) &&
    isRows(value.kept) &&
    isRows(value.failed) &&
    (value.error === undefined || typeof value.error === 'string')
  )
}
