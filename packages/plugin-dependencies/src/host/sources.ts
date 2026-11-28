/**
 * Read-only source resolvers and the per-check request budget. Every request
 * uses `redirect: 'manual'`; a redirect fails its request without contacting
 * the target. Caps: one request per release/fork/range row, four per commit
 * row, four in flight, ten seconds each, twenty seconds in total.
 */

import type { InventoryRow } from './inventory.js'

/** One request function; tests inject a fake. */
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>

/** A failed source request with a stable, display-safe message. */
export class SourceError extends Error {
  override readonly name: string = 'SourceError'
}

/** A redirect was answered and refused. */
export class RedirectRefusedError extends SourceError {
  override readonly name = 'RedirectRefusedError'
}

/** The check's request or time budget ran out. */
export class BudgetExceededError extends SourceError {
  override readonly name = 'BudgetExceededError'
}

/** Budget knobs; defaults are the accepted caps. */
export interface BudgetOptions {
  readonly fetcher: Fetcher
  readonly inFlight?: number
  readonly perRequestMs?: number
  readonly totalMs?: number
  readonly now?: () => number
}

function isRedirect(response: Response): boolean {
  return response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)
}

/** The shared request budget for one check. */
export class CheckBudget {
  readonly #fetcher: Fetcher
  readonly #inFlight: number
  readonly #perRequestMs: number
  readonly #deadline: number
  readonly #now: () => number
  #active = 0
  #waiters: Array<() => void> = []

  constructor(options: BudgetOptions) {
    this.#fetcher = options.fetcher
    this.#inFlight = Math.max(1, options.inFlight ?? 4)
    this.#perRequestMs = Math.max(1, options.perRequestMs ?? 10_000)
    this.#now = options.now ?? Date.now
    this.#deadline = this.#now() + Math.max(1, options.totalMs ?? 20_000)
  }

  /** Remaining total budget in milliseconds. */
  remaining(): number {
    return this.#deadline - this.#now()
  }

  async #acquire(): Promise<void> {
    if (this.#active < this.#inFlight) {
      this.#active += 1
      return
    }
    await new Promise<void>((resolve) => {
      this.#waiters.push(resolve)
    })
  }

  #release(): void {
    const next = this.#waiters.shift()
    if (next === undefined) this.#active -= 1
    else next()
  }

  /**
   * Fetch one URL inside the budget. The caller must have reserved the
   * request against its row's cap.
   */
  async fetch(url: string): Promise<Response> {
    const remaining = this.remaining()
    if (remaining <= 0) throw new BudgetExceededError('the check deadline passed')
    await this.#acquire()
    try {
      const timeout = Math.min(this.#perRequestMs, this.remaining())
      if (timeout <= 0) throw new BudgetExceededError('the check deadline passed')
      const controller = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      const request = this.#fetcher(url, { redirect: 'manual', signal: controller.signal })
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new BudgetExceededError('the request timed out'))
        }, timeout)
      })
      let response: Response
      try {
        response = await Promise.race([request, timedOut])
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
      if (isRedirect(response)) {
        throw new RedirectRefusedError('a source answered with a redirect, which is refused')
      }
      return response
    } finally {
      this.#release()
    }
  }
}

/** A row-scoped request allowance. */
export class RowBudget {
  readonly #budget: CheckBudget
  readonly #max: number
  #count = 0

  constructor(budget: CheckBudget, max: number) {
    this.#budget = budget
    this.#max = max
  }

  /** Requests this row made so far. */
  get count(): number {
    return this.#count
  }

  async json(url: string): Promise<unknown> {
    this.#count += 1
    if (this.#count > this.#max) {
      throw new BudgetExceededError('the row request cap was reached')
    }
    const response = await this.#budget.fetch(url)
    if (!response.ok) {
      throw new SourceError(
        response.status === 403
          ? 'the source rate-limited the check'
          : `the source answered HTTP ${String(response.status)}`,
      )
    }
    try {
      return (await response.json()) as unknown
    } catch {
      throw new SourceError('the source answered with invalid JSON')
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function registryName(name: string): string {
  return name.replace('/', '%2F')
}

/** One published release: a comparable version and its page. */
export interface Release {
  readonly version: string
  readonly link: string
  readonly tag?: string
}

/** The source page for a row when no concrete release exists. */
export function sourceLink(row: InventoryRow): string | undefined {
  if (row.source.kind === 'npm') return `https://www.npmjs.com/package/${row.source.package}`
  if (row.source.kind === 'pypi') return `https://pypi.org/project/${row.source.package}/`
  if (row.source.kind === 'github') return `https://github.com/${row.source.repository}/releases`
  return 'https://nodejs.org/en/download'
}

/** The release page for one concrete version. */
export function releaseLink(row: InventoryRow, release: Release): string {
  if (row.source.kind === 'npm') {
    return `https://www.npmjs.com/package/${row.source.package}/v/${release.version}`
  }
  if (row.source.kind === 'pypi') {
    return `https://pypi.org/project/${row.source.package}/${release.version}/`
  }
  if (row.source.kind === 'github') {
    return release.tag === undefined
      ? `https://github.com/${row.source.repository}/releases`
      : `https://github.com/${row.source.repository}/releases/tag/${encodeURIComponent(release.tag)}`
  }
  return `https://nodejs.org/dist/v${release.version}/`
}

/** npm registry versions for a package name. */
export async function npmReleases(row: RowBudget, name: string): Promise<Release[]> {
  const body = await row.json(`https://registry.npmjs.org/${registryName(name)}`)
  if (!isRecord(body) || !isRecord(body.versions))
    throw new SourceError('the npm response has no versions')
  return Object.keys(body.versions)
    .filter((version) => /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version))
    .map((version) => ({ version, link: `https://www.npmjs.com/package/${name}/v/${version}` }))
}

/** PyPI release versions for a package name. */
export async function pypiReleases(row: RowBudget, name: string): Promise<Release[]> {
  const body = await row.json(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`)
  if (!isRecord(body) || !isRecord(body.releases))
    throw new SourceError('the PyPI response has no releases')
  return Object.keys(body.releases)
    .filter((version) => /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version))
    .map((version) => ({ version, link: `https://pypi.org/project/${name}/${version}/` }))
}

/** GitHub published releases, newest API order, with their tag names. */
export async function githubReleases(row: RowBudget, repository: string): Promise<Release[]> {
  const body = await row.json(`https://api.github.com/repos/${repository}/releases?per_page=100`)
  if (!Array.isArray(body)) throw new SourceError('the GitHub releases response is not a list')
  const releases: Release[] = []
  for (const entry of body) {
    if (!isRecord(entry)) continue
    if (entry.draft === true) continue
    const tag = typeof entry.tag_name === 'string' ? entry.tag_name : undefined
    if (tag === undefined) continue
    const version = tag.startsWith('v') ? tag.slice(1) : tag
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) continue
    releases.push({
      version,
      tag,
      link:
        typeof entry.html_url === 'string'
          ? entry.html_url
          : `https://github.com/${repository}/releases/tag/${tag}`,
    })
  }
  return releases
}

/** Node.js release versions from the distribution index. */
export async function nodeReleases(row: RowBudget): Promise<Release[]> {
  const body = await row.json('https://nodejs.org/dist/index.json')
  if (!Array.isArray(body)) throw new SourceError('the Node.js index response is not a list')
  const releases: Release[] = []
  for (const entry of body) {
    if (!isRecord(entry) || typeof entry.version !== 'string') continue
    const version = entry.version.startsWith('v') ? entry.version.slice(1) : entry.version
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) continue
    releases.push({ version, link: `https://nodejs.org/dist/v${version}/` })
  }
  return releases
}

/** The newest release tag's commit for a commit row. */
export interface TagCommit {
  readonly tag: string
  readonly commit: string
}

/** Resolve the newest release tag to its commit, reading a tag object when annotated. */
export async function newestTagCommit(
  row: RowBudget,
  repository: string,
  releases: readonly Release[],
): Promise<TagCommit> {
  const newest = releases.reduce<Release | undefined>((best, release) => {
    if (release.tag === undefined) return best
    if (best === undefined) return release
    const bestVersion = best.version
    const releaseVersion = release.version
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(releaseVersion)) return best
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(bestVersion)) return release
    return compareReleaseText(bestVersion, releaseVersion) < 0 ? release : best
  }, undefined)
  if (newest?.tag === undefined) throw new SourceError('the repository publishes no release tag')
  const refBody = await row.json(
    `https://api.github.com/repos/${repository}/git/ref/tags/${encodeURIComponent(newest.tag)}`,
  )
  if (!isRecord(refBody) || !isRecord(refBody.object))
    throw new SourceError('the tag ref response is invalid')
  const refSha = refBody.object.sha
  const type = refBody.object.type
  if (typeof refSha !== 'string') throw new SourceError('the tag ref has no object sha')
  let sha: string = refSha
  if (type === 'tag') {
    const tagBody = await row.json(`https://api.github.com/repos/${repository}/git/tags/${sha}`)
    const object = isRecord(tagBody) ? tagBody.object : undefined
    if (!isRecord(object)) throw new SourceError('the annotated tag object is invalid')
    const nextSha = object.sha
    if (typeof nextSha !== 'string') throw new SourceError('the annotated tag object has no commit')
    sha = nextSha
  }
  return { tag: newest.tag, commit: sha }
}

/** Compare two version strings without importing the evaluator's full surface. */
function compareReleaseText(left: string, right: string): number {
  const leftMatch = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/u.exec(left)
  const rightMatch = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/u.exec(right)
  if (leftMatch === null || rightMatch === null) return 0
  for (let index = 1; index <= 3; index += 1) {
    const difference = Number(leftMatch[index]) - Number(rightMatch[index])
    if (difference !== 0) return difference
  }
  const leftPre = leftMatch[4]
  const rightPre = rightMatch[4]
  if (leftPre === undefined) return rightPre === undefined ? 0 : 1
  if (rightPre === undefined) return -1
  return leftPre < rightPre ? -1 : leftPre > rightPre ? 1 : 0
}

/** The compare status of pinned...tagCommit. */
export type CompareStatus = 'ahead' | 'behind' | 'identical' | 'diverged'

/** Compare two commits by ancestry. */
export async function compareCommits(
  row: RowBudget,
  repository: string,
  pinned: string,
  tagCommit: string,
): Promise<CompareStatus> {
  const body = await row.json(
    `https://api.github.com/repos/${repository}/compare/${pinned}...${tagCommit}`,
  )
  if (!isRecord(body)) throw new SourceError('the compare response is invalid')
  if (
    body.status === 'ahead' ||
    body.status === 'behind' ||
    body.status === 'identical' ||
    body.status === 'diverged'
  ) {
    return body.status
  }
  throw new SourceError('the compare response has no ancestry status')
}
