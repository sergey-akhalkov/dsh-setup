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
   * Consume one request inside the budget: the timer, abort signal, and
   * concurrency slot stay active until `read` finishes with the body.
   */
  async request<T>(url: string, read: (response: Response) => Promise<T>): Promise<T> {
    const remaining = this.remaining()
    if (remaining <= 0) throw new BudgetExceededError('the check deadline passed')
    await this.#acquire()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const timeout = Math.min(this.#perRequestMs, this.remaining())
      if (timeout <= 0) throw new BudgetExceededError('the check deadline passed')
      const controller = new AbortController()
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new BudgetExceededError('the request timed out'))
        }, timeout)
      })
      const request = this.#fetcher(url, { redirect: 'manual', signal: controller.signal })
      void request.catch(() => {})
      const response = await Promise.race([request, timedOut])
      try {
        if (isRedirect(response)) {
          throw new RedirectRefusedError('a source answered with a redirect, which is refused')
        }
        const consumed = read(response)
        void consumed.catch(() => {})
        return await Promise.race([consumed, timedOut])
      } catch (error) {
        // An early rejection must not leave its unread body streaming past the
        // slot release: cancel it before the budget moves on.
        controller.abort()
        void response.body?.cancel().catch(() => {})
        throw error
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      this.#release()
    }
  }
}

/** One parsed JSON page and whether the source advertises another page. */
export interface JsonPage {
  readonly body: unknown
  readonly hasNext: boolean
}

function advertisesNextPage(response: Response): boolean {
  return /rel="?next"?/iu.test(response.headers.get('link') ?? '')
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

  async page(url: string): Promise<JsonPage> {
    this.#count += 1
    if (this.#count > this.#max) {
      throw new BudgetExceededError('the row request cap was reached')
    }
    return this.#budget.request(url, async (response) => {
      if (!response.ok) {
        throw new SourceError(
          response.status === 403
            ? 'the source rate-limited the check'
            : `the source answered HTTP ${String(response.status)}`,
        )
      }
      let body: unknown
      try {
        body = (await response.json()) as unknown
      } catch {
        throw new SourceError('the source answered with invalid JSON')
      }
      return { body, hasNext: advertisesNextPage(response) }
    })
  }

  async json(url: string): Promise<unknown> {
    return (await this.page(url)).body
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
  const { body, hasNext } = await row.page(
    `https://api.github.com/repos/${repository}/releases?per_page=100`,
  )
  if (!Array.isArray(body)) throw new SourceError('the GitHub releases response is not a list')
  if (hasNext) {
    throw new SourceError('the GitHub release list has more pages than the check may read')
  }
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

/** One released tag, in GitHub's newest-publication order. */
export interface ReleaseTag {
  readonly tag: string
  readonly link: string
}

/**
 * GitHub published tags in newest-publication order. A commit row compares the
 * newest published tag, not the highest semantic version, so non-semver tags
 * stay eligible.
 */
export async function githubReleaseTags(row: RowBudget, repository: string): Promise<ReleaseTag[]> {
  const body = await row.json(`https://api.github.com/repos/${repository}/releases?per_page=100`)
  if (!Array.isArray(body)) throw new SourceError('the GitHub releases response is not a list')
  const tags: ReleaseTag[] = []
  for (const entry of body) {
    if (!isRecord(entry)) continue
    if (entry.draft === true) continue
    const tag = typeof entry.tag_name === 'string' ? entry.tag_name : undefined
    if (tag === undefined || tag === '') continue
    tags.push({
      tag,
      link: `https://github.com/${repository}/releases/tag/${encodeURIComponent(tag)}`,
    })
  }
  return tags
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

const COMMIT_SHA = /^[0-9a-f]{40}$/u

/** Resolve one release tag to its commit, reading a tag object when annotated. */
export async function tagCommit(
  row: RowBudget,
  repository: string,
  tag: string,
): Promise<TagCommit> {
  const refBody = await row.json(
    `https://api.github.com/repos/${repository}/git/ref/tags/${encodeURIComponent(tag)}`,
  )
  if (!isRecord(refBody) || !isRecord(refBody.object))
    throw new SourceError('the tag ref response is invalid')
  const refSha = refBody.object.sha
  const type = refBody.object.type
  if (typeof refSha !== 'string' || !COMMIT_SHA.test(refSha)) {
    throw new SourceError('the tag ref does not name a full object sha')
  }
  if (type === 'commit') return { tag, commit: refSha }
  if (type !== 'tag') throw new SourceError('the tag ref does not name a commit or tag object')
  const tagBody = await row.json(`https://api.github.com/repos/${repository}/git/tags/${refSha}`)
  const object = isRecord(tagBody) ? tagBody.object : undefined
  if (!isRecord(object) || object.type !== 'commit') {
    throw new SourceError('the annotated tag object does not point at a commit')
  }
  const nextSha = object.sha
  if (typeof nextSha !== 'string' || !COMMIT_SHA.test(nextSha)) {
    throw new SourceError('the annotated tag object does not name a full commit sha')
  }
  return { tag, commit: nextSha }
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
