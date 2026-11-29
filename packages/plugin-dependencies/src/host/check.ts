/**
 * One read-only update check: evaluate every inventory row by its own shape
 * inside the request budget. A failed source makes the row it decides
 * `could-not-check`; a state decided by a local fact stands and its unavailable
 * upstream information is reported separately.
 */

import type { Inventory, InventoryRow } from './inventory.js'
import { type PresenceEnvironment, type PresenceResult, resolvePresence } from './presence.js'
import {
  type CheckBudget,
  compareCommits,
  githubReleases,
  githubReleaseTags,
  nodeReleases,
  npmReleases,
  pypiReleases,
  type Release,
  RowBudget,
  releaseLink,
  SourceError,
  sourceLink,
  tagCommit,
} from './sources.js'
import {
  compareVersions,
  type NormalizedRange,
  normalizeRange,
  parseVersion,
  rangePosition,
  satisfiesRange,
  type Version,
  validTagText,
} from './version.js'

/** Every state a row may report. */
export type RowState =
  | 'current'
  | 'update'
  | 'decision'
  | 'unpinned'
  | 'installed'
  | 'not-installed'
  | 'needs-attention'
  | 'could-not-check'

/** Machine presence, reported separately from a versioned row's state. */
export type PresenceFact = PresenceResult

/** One evaluated row. */
export interface CheckRow {
  readonly id: string
  readonly state: RowState
  /** The installed pin, the running runtime, or the fork version. */
  readonly current: string | null
  /** The update target when one exists. */
  readonly target: string | null
  /**
   * The newest upstream value the source reported for this check, even when it
   * is outside the admissible range or older than the pin. Separate from
   * `target`, which is only what the plan may install.
   */
  readonly latest: string | null
  readonly detail: string
  /** False when the row's upstream source failed, even if its local state stands. */
  readonly releaseAvailable: boolean
  readonly releaseUrl: string | null
  /** Release tag for a commit row's target. */
  readonly tag?: string
  readonly presence: PresenceFact | null
}

/** The result of one complete check. */
export interface CheckOutcome {
  readonly checkedAt: string
  readonly rows: readonly CheckRow[]
  /** True when every source-backed row failed, so only a retry can help. */
  readonly degraded: boolean
  /** True when every source-backed row answered, so this snapshot can stand as the last good one. */
  readonly complete: boolean
}

/** What a check needs from its caller. */
export interface CheckOptions {
  readonly inventory: Inventory
  readonly budget: CheckBudget
  readonly runtimes: { readonly dsh?: string; readonly node: string }
  readonly presence: PresenceEnvironment
  readonly now?: () => Date
}

function sameMajorWindow(pinned: Version): NormalizedRange {
  return {
    floor: { operator: '>=', version: pinned },
    ceiling: {
      operator: '<',
      version: { major: pinned.major + 1, minor: 0, patch: 0, prerelease: [] },
      partial: true,
    },
  }
}

function newestFrom(
  releases: readonly Release[],
): { release: Release; version: Version } | undefined {
  let found: { release: Release; version: Version } | undefined
  for (const release of releases) {
    const version = parseVersion(release.version)
    if (version === undefined) continue
    if (found === undefined || compareVersions(version, found.version) > 0)
      found = { release, version }
  }
  return found
}

function newestAdmissible(
  releases: readonly Release[],
  range: ReturnType<typeof normalizeRange>,
  includePrerelease: boolean,
): { release: Release; version: Version } | undefined {
  if (range === undefined) return undefined
  let found: { release: Release; version: Version } | undefined
  for (const release of releases) {
    const version = parseVersion(release.version)
    if (version === undefined || !satisfiesRange(version, range, includePrerelease)) continue
    if (found === undefined || compareVersions(version, found.version) > 0)
      found = { release, version }
  }
  return found
}

async function releasesFor(row: InventoryRow, budget: RowBudget): Promise<Release[]> {
  if (row.source.kind === 'npm') return npmReleases(budget, row.source.package)
  if (row.source.kind === 'pypi') return pypiReleases(budget, row.source.package)
  if (row.source.kind === 'github') return githubReleases(budget, row.source.repository)
  return nodeReleases(budget)
}

function failureRow(
  row: InventoryRow,
  error: unknown,
  presence: PresenceFact | null = null,
): CheckRow {
  const message = error instanceof Error ? error.message : String(error)
  return {
    id: row.id,
    state: 'could-not-check',
    current: row.pinned,
    target: null,
    latest: null,
    detail: `Could not check ${row.name}: ${message}. Retry when the source is reachable.`,
    releaseAvailable: false,
    releaseUrl: sourceLink(row) ?? null,
    presence,
  }
}

async function presenceOf(
  row: InventoryRow,
  environment: PresenceEnvironment,
  deadline?: () => number,
): Promise<PresenceFact | null> {
  if (row.presence === undefined) return null
  try {
    return await resolvePresence(
      row.presence.command,
      row.presence.locations,
      environment,
      deadline,
    )
  } catch {
    return { state: 'could-not-check' }
  }
}

async function evaluateRelease(
  row: InventoryRow,
  budget: CheckBudget,
  presence: PresenceFact | null,
): Promise<CheckRow> {
  if (row.pinned === null) {
    return {
      id: row.id,
      state: 'unpinned',
      current: null,
      target: null,
      latest: null,
      detail: 'Nothing is pinned, so there is no target to compare; record a version first.',
      releaseAvailable: true,
      releaseUrl: sourceLink(row) ?? null,
      presence,
    }
  }
  const pinned = parseVersion(row.pinned)
  if (pinned === undefined) throw new Error(`pinned value ${row.pinned} is not a version`)
  const range =
    row.range === undefined || row.range === null
      ? sameMajorWindow(pinned)
      : normalizeRange(row.range)
  if (range === undefined) throw new Error(`declared range ${row.range ?? ''} is unsupported`)
  const rowBudget = new RowBudget(budget, 1)
  const releases = await releasesFor(row, rowBudget)
  const newest = newestFrom(releases)
  if (newest === undefined) {
    throw new SourceError('the source answered with no usable version')
  }
  const admissible = newestAdmissible(releases, range, row.includePrerelease ?? false)
  const base = {
    id: row.id,
    current: row.pinned,
    latest: newest.release.version,
    releaseAvailable: true,
    releaseUrl: releaseLink(row, newest.release),
    presence,
  } as const
  if (admissible !== undefined && compareVersions(admissible.version, pinned) > 0) {
    const outside =
      newest !== undefined && compareVersions(newest.version, admissible.version) > 0
        ? ` ${newest.release.version} is newer but outside the declared range and needs a decision.`
        : ''
    return {
      ...base,
      state: 'update',
      target: admissible.release.version,
      detail: `Update ${row.pinned} to ${admissible.release.version}.${outside}`,
    }
  }
  if (compareVersions(newest.version, pinned) > 0) {
    return {
      ...base,
      state: 'decision',
      target: newest.release.version,
      detail: `${newest.release.version} is newer and outside the declared range; widening or staying pinned is a decision.`,
    }
  }
  return {
    ...base,
    state: 'current',
    target: null,
    detail: `The newest published release ${newest.release.version} is not newer than the pinned value.`,
  }
}

async function evaluateRange(
  row: InventoryRow,
  budget: CheckBudget,
  runtimes: CheckOptions['runtimes'],
  presence: PresenceFact | null,
): Promise<CheckRow> {
  const running = row.runtime === 'node' ? runtimes.node : runtimes.dsh
  const range = row.range
  if (running === undefined || range === undefined || range === null) {
    return {
      id: row.id,
      state: 'could-not-check',
      current: running ?? null,
      target: null,
      latest: null,
      detail: `The running ${row.runtime ?? 'runtime'} version could not be read.`,
      releaseAvailable: false,
      releaseUrl: null,
      presence,
    }
  }
  const position = rangePosition(running, range, row.includePrerelease ?? false)
  if (position === 'invalid') {
    return {
      id: row.id,
      state: 'could-not-check',
      current: running,
      target: null,
      latest: null,
      detail: 'The declared range or the running version is not a version this evaluator accepts.',
      releaseAvailable: false,
      releaseUrl: null,
      presence,
    }
  }
  let releaseAvailable = false
  let releaseUrl: string | null = sourceLink(row) ?? null
  let information = ''
  let latest: string | null = null
  try {
    const releases = await releasesFor(row, new RowBudget(budget, 1))
    const normalized = normalizeRange(range)
    const inside = newestAdmissible(releases, normalized, row.includePrerelease ?? false)
    const newest = newestFrom(releases)
    if (newest === undefined) throw new SourceError('the source answered with no usable version')
    releaseAvailable = true
    latest = newest.release.version
    if (inside !== undefined) {
      information =
        position === 'inside'
          ? ` The newest release inside the window is ${inside.release.version} (information only).`
          : ` The newest release inside the window is ${inside.release.version}.`
      releaseUrl = releaseLink(row, inside.release)
      if (newest !== undefined && compareVersions(newest.version, inside.version) > 0) {
        information += ` ${newest.release.version} is outside the window.`
      }
    } else if (newest !== undefined) {
      information = ` The newest release ${newest.release.version} is outside the window.`
      releaseUrl = releaseLink(row, newest.release)
    }
  } catch {
    information = ' The release source is unavailable.'
  }
  if (position === 'inside') {
    return {
      id: row.id,
      state: 'current',
      current: running,
      target: null,
      latest,
      detail: `Running ${running} is inside ${range}.${information}`,
      releaseAvailable,
      releaseUrl,
      presence,
    }
  }
  return {
    id: row.id,
    state: 'needs-attention',
    current: running,
    target: null,
    latest,
    detail: `Running ${running} is outside ${range}; install a supported runtime.${information}`,
    releaseAvailable,
    releaseUrl,
    presence,
  }
}

async function evaluateFork(
  row: InventoryRow,
  budget: CheckBudget,
  presence: PresenceFact | null,
): Promise<CheckRow> {
  if (row.pinned === null) throw new Error('a fork row needs a pin')
  const pinned = parseVersion(row.pinned)
  if (pinned === undefined) throw new Error(`fork pin ${row.pinned} is not a version`)
  const upstream = row.fork?.upstream
  if (upstream === undefined) throw new Error('fork metadata is missing')
  const releases = await npmReleases(new RowBudget(budget, 1), upstream)
  const newest = newestFrom(releases)
  if (newest === undefined) {
    throw new SourceError('the upstream package answered with no usable version')
  }
  const base = {
    id: row.id,
    current: row.pinned,
    latest: newest.release.version,
    releaseAvailable: true,
    releaseUrl: releaseLink(row, newest.release),
    presence,
  } as const
  if (compareVersions(newest.version, pinned) > 0) {
    return {
      ...base,
      state: 'update',
      target: newest.release.version,
      detail: `Rebase onto upstream ${newest.release.version}.`,
    }
  }
  return {
    ...base,
    state: 'current',
    target: null,
    detail:
      compareVersions(newest.version, pinned) < 0
        ? `Upstream ${newest.release.version} is older; the fork is ahead.`
        : `Upstream ${newest.release.version} equals the fork version.`,
  }
}

async function evaluateCommit(
  row: InventoryRow,
  budget: CheckBudget,
  presence: PresenceFact | null,
): Promise<CheckRow> {
  if (row.pinned === null) throw new Error('a commit row needs a pin')
  const repository = row.source.kind === 'github' ? row.source.repository : undefined
  if (repository === undefined) throw new Error('a commit row needs a GitHub source')
  const rowBudget = new RowBudget(budget, 4)
  const tags = await githubReleaseTags(rowBudget, repository)
  const newest = tags[0]
  if (newest === undefined) throw new SourceError('the repository publishes no release tag')
  if (!validTagText(newest.tag)) {
    throw new SourceError('the newest release tag is not a display-safe Git tag')
  }
  const resolved = await tagCommit(rowBudget, repository, newest.tag)
  const status = await compareCommits(rowBudget, repository, row.pinned, resolved.commit)
  const base = {
    id: row.id,
    current: row.pinned,
    latest: resolved.tag,
    releaseAvailable: true,
    releaseUrl: newest.link,
    tag: resolved.tag,
    presence,
  } as const
  if (status === 'ahead') {
    return {
      ...base,
      state: 'update',
      target: resolved.commit,
      detail: `Release ${resolved.tag} is a strict descendant of the pin; update to ${resolved.commit}.`,
    }
  }
  if (status === 'diverged') {
    return {
      ...base,
      state: 'decision',
      target: resolved.tag,
      detail: `The pin and release ${resolved.tag} have diverged; merging or rebasing is a decision.`,
    }
  }
  return {
    ...base,
    state: 'current',
    target: null,
    detail:
      status === 'identical'
        ? `The pin is release ${resolved.tag}.`
        : `The pin is a descendant of release ${resolved.tag}; the branch head alone is never an update.`,
  }
}

async function evaluatePresence(
  row: InventoryRow,
  environment: PresenceEnvironment,
  deadline: () => number,
): Promise<CheckRow> {
  const spec = row.presence
  if (spec === undefined) throw new Error('a presence row needs declared locations')
  const result = await resolvePresence(spec.command, spec.locations, environment, deadline)
  if (result.state === 'installed') {
    return {
      id: row.id,
      state: 'installed',
      current: null,
      target: null,
      latest: null,
      detail: `Installed at ${result.path ?? spec.command}.`,
      releaseAvailable: true,
      releaseUrl: sourceLink(row) ?? null,
      presence: null,
    }
  }
  if (result.state === 'could-not-check') {
    return {
      id: row.id,
      state: 'could-not-check',
      current: null,
      target: null,
      latest: null,
      detail: 'A declared location could not be read, so absence is not proven. Retry the check.',
      releaseAvailable: false,
      releaseUrl: sourceLink(row) ?? null,
      presence: null,
    }
  }
  return {
    id: row.id,
    state: 'not-installed',
    current: null,
    target: null,
    latest: null,
    detail: `Not found at any declared location; install ${spec.command} and retry.`,
    releaseAvailable: true,
    releaseUrl: sourceLink(row) ?? null,
    presence: null,
  }
}

async function evaluateRow(
  row: InventoryRow,
  options: CheckOptions,
  presence: PresenceFact | null,
): Promise<CheckRow> {
  try {
    if (row.shape === 'presence') {
      return await evaluatePresence(row, options.presence, () => options.budget.remaining())
    }
    if (row.shape === 'range')
      return await evaluateRange(row, options.budget, options.runtimes, presence)
    if (row.shape === 'fork') return await evaluateFork(row, options.budget, presence)
    if (row.shape === 'commit') return await evaluateCommit(row, options.budget, presence)
    return await evaluateRelease(row, options.budget, presence)
  } catch (error) {
    return failureRow(row, error, presence)
  }
}

/** The local range decision when the shared deadline stops its release read. */
function rangeDeadlineRow(
  row: InventoryRow,
  runtimes: CheckOptions['runtimes'],
  presence: PresenceFact | null,
): CheckRow | undefined {
  const running = row.runtime === 'node' ? runtimes.node : runtimes.dsh
  const range = row.range
  if (running === undefined || range === undefined || range === null) return undefined
  const position = rangePosition(running, range, row.includePrerelease ?? false)
  if (position === 'invalid') return undefined
  return {
    id: row.id,
    state: position === 'inside' ? 'current' : 'needs-attention',
    current: running,
    target: null,
    latest: null,
    detail: `Running ${running} is ${position === 'inside' ? 'inside' : 'outside'} ${range}. The release source is unavailable.`,
    releaseAvailable: false,
    releaseUrl: sourceLink(row) ?? null,
    presence,
  }
}

/** Race one row against the shared deadline; unresolved means could not check. */
function deadlineRow(
  promise: Promise<CheckRow>,
  remaining: number,
  fallback: () => CheckRow,
): Promise<CheckRow> {
  if (remaining <= 0) return Promise.resolve(fallback())
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<CheckRow>((resolve) => {
    timer = setTimeout(() => {
      resolve(fallback())
    }, remaining)
  })
  return Promise.race([promise, deadline]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

/**
 * Run one complete check. Every row resolves to exactly one state; the
 * operation itself only throws when the inventory is unreadable.
 */
export async function runCheck(options: CheckOptions): Promise<CheckOutcome> {
  const now = options.now ?? (() => new Date())
  const rows = await Promise.all(
    options.inventory.rows.map(async (row) => {
      let presence: PresenceFact | null = null
      const evaluation = (async () => {
        if (row.shape !== 'presence') {
          presence = await presenceOf(row, options.presence, () => options.budget.remaining())
        }
        return evaluateRow(row, options, presence)
      })()
      // A slow source or filesystem lookup must not hold the snapshot past the
      // shared deadline; a local decision or confirmed presence survives it.
      return deadlineRow(evaluation, options.budget.remaining(), () => {
        if (row.shape === 'range') {
          const local = rangeDeadlineRow(row, options.runtimes, presence)
          if (local !== undefined) return local
        }
        return failureRow(row, new Error('the check deadline passed'), presence)
      })
    }),
  )
  const sourceRows = rows.filter((row) => {
    const inventoryRow = options.inventory.rows.find((candidate) => candidate.id === row.id)
    return inventoryRow?.shape !== 'presence'
  })
  const degraded =
    sourceRows.length > 0 && sourceRows.every((row) => row.releaseAvailable === false)
  const complete = sourceRows.every((row) => row.releaseAvailable)
  return { checkedAt: now().toISOString(), rows, degraded, complete }
}
