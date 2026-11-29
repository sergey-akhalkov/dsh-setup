import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { lstat, open, opendir, readdir, readlink, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'

/**
 * The bounded Git seam for the worktree inventory. The shell is never used:
 * every invocation has a fixed argument list, and the only variable part is a
 * path this module itself resolved.
 *
 * Every per-worktree read is bounded. A timeout, a byte cap, or a command
 * failure leaves the read incomplete, never clean; a git command that could
 * not run never turns into "merged and clean".
 */

/** One fixed-argument git invocation's result. */
export interface GitResult {
  readonly stdout: Buffer
  /** The byte cap was reached before git finished writing. */
  readonly truncated: boolean
  /** Bounded stderr, kept even on a zero exit so warnings fail a cleanliness read. */
  readonly stderr?: string
}

/** Extra options one git invocation accepts. */
export interface GitCallOptions {
  readonly signal?: AbortSignal
  /** Stop reading and kill git after this many stdout bytes. */
  readonly maxBytes?: number
}

/** The injectable git seam; tests substitute it to force timeouts and caps. */
export type GitRunner = (
  args: readonly string[],
  cwd: string,
  options?: GitCallOptions,
) => Promise<GitResult>

/** A git invocation exited non-zero. */
export class GitCommandError extends Error {
  readonly exitCode: number | null

  constructor(message: string, exitCode: number | null) {
    super(message)
    this.name = 'GitCommandError'
    this.exitCode = exitCode
  }
}

/** A git invocation exceeded its per-command timeout. */
export class GitTimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GitTimeoutError'
  }
}

/**
 * Inherited variables that select a repository, work tree, index, or object
 * store. Left in place, they make every read inspect a different checkout.
 * `GIT_CEILING_DIRECTORIES` is deliberately kept: it narrows discovery instead
 * of redirecting it, and clearing it would let a read escape a configured
 * discovery boundary.
 */
const REPOSITORY_ENV = new Set([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_NAMESPACE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
])

/** The child environment without repository-selection overrides. */
function gitEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) {
    if (REPOSITORY_ENV.has(key.toUpperCase())) delete env[key]
  }
  return env
}

/** The production runner: spawn git, stream stdout, enforce the optional byte cap. */
export function defaultGitRunner(
  args: readonly string[],
  cwd: string,
  options: GitCallOptions = {},
): Promise<GitResult> {
  return new Promise<GitResult>((done, failed) => {
    const child = spawn('git', ['--no-optional-locks', ...args], {
      cwd,
      env: gitEnvironment(),
      windowsHide: true,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    const chunks: Buffer[] = []
    const cap = options.maxBytes
    let bytes = 0
    let truncated = false
    let stderr = ''
    let settled = false

    child.stdout.on('data', (chunk: Buffer) => {
      if (truncated) return
      const room = cap === undefined ? chunk.length : cap - bytes
      if (cap !== undefined && chunk.length > room) {
        if (room > 0) chunks.push(chunk.subarray(0, room))
        bytes += Math.max(0, room)
        truncated = true
        child.kill()
        return
      }
      chunks.push(chunk)
      bytes += chunk.length
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 2_000) stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      if (settled) return
      // A signal-driven kill is followed by `close`; settle there so a removal
      // can prove its Git process exited before the caller moves on.
      if (options.signal?.aborted === true) return
      settled = true
      failed(new GitCommandError(`git ${args[0] ?? 'command'} failed: ${error.message}`, null))
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      // A read that used its whole cap proves nothing about the tail.
      if (cap !== undefined && bytes >= cap) truncated = true
      if (truncated) {
        done({ stdout: Buffer.concat(chunks), truncated: true, stderr })
        return
      }
      if (code === 0) {
        done({ stdout: Buffer.concat(chunks), truncated: false, stderr })
        return
      }
      const detail = stderr.trim().replace(/\s+/gu, ' ').slice(0, 300)
      failed(
        new GitCommandError(
          `git ${args[0] ?? 'command'} failed (exit ${String(code ?? 'unknown')})${detail === '' ? '' : `: ${detail}`}`,
          code,
        ),
      )
    })
  })
}

/** Tuning for one repository read. */
export interface GitOptions {
  readonly run?: GitRunner
  /** Per-command timeout. A timeout is an incomplete read, never a clean one. */
  readonly timeoutMs?: number
  /** Byte cap for one status read; reaching it marks the read truncated. */
  readonly statusMaxBytes?: number
  /** Entry cap for the status read; exceeding it marks the read truncated. */
  readonly maxChangedFiles?: number
  /** Entry cap for `git ls-files -v`; exceeding it makes the read incomplete. */
  readonly maxFlaggedFiles?: number
  /** Commit cap for the commits outside the base branch. */
  readonly maxUnmergedCommits?: number
  /** Concurrency of per-worktree reads. */
  readonly worktreeConcurrency?: number
  /** Deadline for one worktree's initial inventory read; expiry keeps the row. */
  readonly worktreeTimeoutMs?: number
}

const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_STATUS_MAX_BYTES = 1 << 20
const DEFAULT_MAX_CHANGED_FILES = 5_000
const DEFAULT_MAX_FLAGGED_FILES = 500
const DEFAULT_MAX_UNMERGED_COMMITS = 500
const DEFAULT_WORKTREE_CONCURRENCY = 4
const DEFAULT_WORKTREE_TIMEOUT_MS = 60_000

function optionsWithDefaults(options: GitOptions): Required<Omit<GitOptions, 'run'>> & {
  readonly run: GitRunner
} {
  return {
    run: options.run ?? defaultGitRunner,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    statusMaxBytes: options.statusMaxBytes ?? DEFAULT_STATUS_MAX_BYTES,
    maxChangedFiles: options.maxChangedFiles ?? DEFAULT_MAX_CHANGED_FILES,
    maxFlaggedFiles: options.maxFlaggedFiles ?? DEFAULT_MAX_FLAGGED_FILES,
    maxUnmergedCommits: options.maxUnmergedCommits ?? DEFAULT_MAX_UNMERGED_COMMITS,
    worktreeConcurrency: options.worktreeConcurrency ?? DEFAULT_WORKTREE_CONCURRENCY,
    worktreeTimeoutMs: options.worktreeTimeoutMs ?? DEFAULT_WORKTREE_TIMEOUT_MS,
  }
}

type ResolvedGitOptions = ReturnType<typeof optionsWithDefaults> & {
  readonly signal?: AbortSignal
  /** This read owns a repository-inventory slot; its runner must settle. */
  readonly inventorySlot?: boolean
}

/** Run one git command with the per-command timeout; truncation is reported, not thrown. */
async function git(
  options: ResolvedGitOptions,
  args: readonly string[],
  cwd: string,
  extra: {
    readonly signal?: AbortSignal
    readonly maxBytes?: number
    /** Wait for the child process to exit after cancellation (mutating calls). */
    readonly waitForExit?: boolean
  } = {},
): Promise<GitResult> {
  const outer = extra.signal ?? options.signal
  if (outer?.aborted) {
    throw new GitTimeoutError('the worktree read was cancelled')
  }
  const controller = new AbortController()
  const abort = (error: Error): void => {
    if (!controller.signal.aborted) controller.abort(error)
  }
  const onOuterAbort = (): void => abort(new Error('the worktree read was cancelled'))
  if (outer !== undefined) {
    if (outer.aborted) onOuterAbort()
    else outer.addEventListener('abort', onOuterAbort, { once: true })
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, failed) => {
    timer = setTimeout(() => {
      const error = new GitTimeoutError(
        `git ${args[0] ?? 'command'} exceeded ${String(options.timeoutMs)} ms`,
      )
      abort(error)
      failed(error)
    }, options.timeoutMs)
  })
  const call = options.run(args, cwd, {
    signal: controller.signal,
    ...(extra.maxBytes === undefined ? {} : { maxBytes: extra.maxBytes }),
  })
  try {
    const result = await Promise.race([call, timeout])
    if (controller.signal.aborted) {
      // A runner that observes the abort may resolve before the timeout rejection.
      const reason: unknown = controller.signal.reason
      throw reason instanceof GitTimeoutError
        ? reason
        : new GitTimeoutError(`git ${args[0] ?? 'command'} was cancelled`)
    }
    return result
  } catch (error) {
    // A mutating call must not return while its Git process is still exiting,
    // or the next candidate could start a removal over the previous one. A
    // cancelled inventory read has the same slot-retention requirement: the
    // runner must settle before the next checkout starts.
    // shortcut: a runner that ignores its abort signal makes this wait unbounded;
    // upgrade if an injected runner becomes untrusted.
    if (extra.waitForExit === true || outer?.aborted === true || error instanceof GitTimeoutError) {
      if (options.inventorySlot !== true && extra.waitForExit !== true) {
        // A direct read has no repository-level slot to protect; a runner that
        // never settles must not hang it forever.
        let shutdown: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          call.catch(() => undefined),
          new Promise<void>((settle) => {
            shutdown = setTimeout(settle, 2_000)
          }),
        ])
        if (shutdown !== undefined) clearTimeout(shutdown)
      } else {
        await call.catch(() => undefined)
      }
    }
    throw error
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    outer?.removeEventListener('abort', onOuterAbort)
  }
}

/** Run one git command whose zero exit is required. */
async function gitText(
  options: ResolvedGitOptions,
  args: readonly string[],
  cwd: string,
  extra: { readonly signal?: AbortSignal; readonly maxBytes?: number } = {},
): Promise<string> {
  const result = await git(options, args, cwd, extra)
  if (result.truncated) {
    throw new GitCommandError(`git ${args[0] ?? 'command'} output was truncated`, null)
  }
  return result.stdout.toString('utf8')
}

/**
 * One read-only Git command for the panel's review and fingerprint paths.
 * Reaching the byte cap is reported, never thrown, so the caller can render the
 * available content with a truncation marker.
 */
export async function readGitText(
  args: readonly string[],
  cwd: string,
  options: GitOptions = {},
  maxBytes = 256 * 1024,
): Promise<{ text: string; truncated: boolean }> {
  const result = await git(optionsWithDefaults(options), args, cwd, { maxBytes })
  return { text: result.stdout.toString('utf8'), truncated: result.truncated }
}

async function gitExit(
  options: ResolvedGitOptions,
  args: readonly string[],
  cwd: string,
): Promise<number> {
  try {
    await gitText(options, args, cwd)
    return 0
  } catch (error) {
    if (error instanceof GitCommandError && error.exitCode !== null) return error.exitCode
    throw error
  }
}

/** One linked checkout as `git worktree list --porcelain` reports it. */
export interface CheckoutEntry {
  readonly path: string
  readonly head: string
  readonly branch?: string
  readonly detached: boolean
  readonly bare: boolean
  readonly locked?: string
  readonly prunable?: string
}

/** One entry of `git status --porcelain=v1`: the XY code and the literal path. */
export interface ChangedFile {
  readonly path: string
  readonly code: string
  readonly untracked: boolean
}

/** The result of the flagged-file check (`assume-unchanged` / `skip-worktree`). */
export interface FlaggedFile {
  readonly path: string
  readonly tag: string
  /** The file's content differs from the index entry. */
  readonly differs: boolean
}

/** Everything one read learns about one linked checkout. */
export interface WorktreeFacts {
  readonly checkout: CheckoutEntry
  /**
   * Creation time in epoch milliseconds: a linked checkout's Git registration
   * time, else the checkout directory's birth time.
   */
  readonly createdMs: number
  /** The creation time was established; false leaves the age unproven. */
  readonly createdComplete: boolean
  readonly createdIssue?: string
  /** The newest of the branch's last commit and the changed paths' mtimes. */
  readonly lastActivityMs: number
  /** The branch's commit time was read; a failed read keeps the checkout. */
  readonly activityComplete: boolean
  readonly activityIssue?: string
  readonly changed: readonly ChangedFile[]
  readonly statusComplete: boolean
  /** Why the status read is incomplete; set only when `statusComplete` is false. */
  readonly statusIssue?: string
  readonly merged?: boolean
  readonly unmerged: readonly string[]
  readonly unmergedComplete: boolean
  readonly flagged: readonly FlaggedFile[]
  readonly flaggedComplete: boolean
  readonly flaggedIssue?: string
  /** Ignored files (except DSH-owned `.dsh/`) present in the checkout. */
  readonly ignored?: readonly string[]
  readonly ignoredComplete?: boolean
  readonly ignoredIssue?: string
  readonly submodulePopulated: boolean
  readonly submoduleIssue?: string
  /**
   * Relative paths of other repositories' checkouts nested below this one,
   * ignored directories included. A nonempty list is a checkout removal would
   * erase.
   */
  readonly nestedCheckouts: readonly string[]
  /** Relative paths of populated submodule checkouts (tracked gitlinks). */
  readonly submoduleCheckouts: readonly string[]
  /** The bounded nested-checkout scan finished; false leaves removal unproven. */
  readonly nestedComplete: boolean
  readonly nestedIssue?: string
  /** Canonical paths of other registered checkouts strictly inside this one. */
  readonly contains: readonly string[]
}

/** The repository a workspace belongs to, with the base branch ancestry is measured against. */
export interface RepositoryFacts {
  readonly primary: string
  readonly commonDir: string
  readonly base?: string
  readonly baseCommit?: string
  readonly worktrees: readonly WorktreeFacts[]
}

function splitNul(text: string): string[] {
  if (text === '') return []
  return text.split('\u0000')
}

/** Path comparison on the host filesystem: case-insensitive on Windows. */
export function samePath(left: string, right: string): boolean {
  const a = resolve(left)
  const b = resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** Whether `child` is strictly inside `parent` (never equal). */
export function isInside(parent: string, child: string): boolean {
  const base = resolve(parent)
  const target = resolve(child)
  const normalize = (value: string): string =>
    process.platform === 'win32' ? value.toLowerCase() : value
  const normalizedBase = normalize(base)
  const normalizedTarget = normalize(target)
  if (normalizedTarget === normalizedBase) return false
  const prefix = normalizedBase.endsWith(sep) ? normalizedBase : `${normalizedBase}${sep}`
  return normalizedTarget.startsWith(prefix)
}

/**
 * Exact containment for paths that were already canonicalized with `realpath`.
 * On Windows the host path comparison folds case; two siblings that differ only
 * by case on a case-sensitive volume are still distinct, so containment checks
 * must compare the canonical names case-sensitively.
 */
export function isCanonicalInside(parent: string, child: string): boolean {
  if (child === parent) return false
  const prefix = parent.endsWith(sep) ? parent : `${parent}${sep}`
  return child.startsWith(prefix)
}

/**
 * Resolve one checkout-relative path's parent with `realpath`, keeping the leaf
 * itself unfollowed. undefined means the parent resolves outside the checkout
 * (an intermediate symlink or junction), or the parent does not exist.
 */
export async function containedLeaf(
  root: string,
  relative: string,
): Promise<{ readonly path: string } | undefined> {
  // Git paths use `/`; a backslash is a legal POSIX filename character and
  // must not be treated as a separator or stripped as one.
  const clean = relative.replace(/\/+$/u, '')
  if (clean === '') return undefined
  let rootReal: string
  try {
    rootReal = await realpath(root)
  } catch {
    return undefined
  }
  const parentRelative = dirname(clean)
  if (parentRelative === '.') return { path: join(rootReal, basename(clean)) }
  const segments = parentRelative.split('/')
  let existing = rootReal
  let missing = -1
  for (let index = 0; index < segments.length; index += 1) {
    existing = join(existing, segments[index] as string)
    try {
      await lstat(existing)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined
      missing = index
      break
    }
  }
  let parentReal: string
  try {
    // The nearest existing ancestor proves containment even when the owner
    // deleted the whole tracked directory; the missing tail cannot be a link.
    parentReal = await realpath(missing === -1 ? existing : dirname(existing))
  } catch {
    return undefined
  }
  if (parentReal !== rootReal && !isCanonicalInside(rootReal, parentReal)) return undefined
  return { path: join(rootReal, clean) }
}

/** Decode UTF-8 losslessly; undefined when the bytes are not valid UTF-8. */
function decodeUtf8(bytes: Buffer): string | undefined {
  const text = bytes.toString('utf8')
  return Buffer.from(text, 'utf8').equals(bytes) ? text : undefined
}

/** The git blob id of raw bytes in the repository's object format. */
function blobSha(content: Buffer, format: 'sha1' | 'sha256'): string {
  return createHash(format)
    .update(`blob ${String(content.length)}\u0000`)
    .update(content)
    .digest('hex')
}

/** The repository's object format, defaulting to sha1 when git cannot say. */
async function objectFormat(options: ResolvedGitOptions, cwd: string): Promise<'sha1' | 'sha256'> {
  try {
    const raw = (await gitText(options, ['rev-parse', '--show-object-format'], cwd)).trim()
    return raw === 'sha256' ? 'sha256' : 'sha1'
  } catch {
    return 'sha1'
  }
}

/** The on-disk state of one gitlink path. */
async function gitlinkPathState(
  cwd: string,
  path: string,
): Promise<{
  state: 'absent' | 'empty' | 'file' | 'content' | 'unreadable'
  issue?: string
}> {
  const target = join(cwd, path)
  let stats: Awaited<ReturnType<typeof lstat>>
  try {
    stats = await lstat(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'absent' }
    return {
      state: 'unreadable',
      issue: `the submodule directory "${path}" could not be inspected`,
    }
  }
  if (!stats.isDirectory()) return { state: 'file' }
  try {
    const entries = await readdir(target)
    return { state: entries.length === 0 ? 'empty' : 'content' }
  } catch {
    return {
      state: 'unreadable',
      issue: `the submodule directory "${path}" could not be inspected`,
    }
  }
}

async function canonical(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    return resolve(path)
  }
}

/** Parse one `git worktree list --porcelain` document. */
export function parseWorktreeList(text: string): CheckoutEntry[] {
  const entries: CheckoutEntry[] = []
  let current: {
    path?: string
    head?: string
    branch?: string
    detached?: boolean
    bare?: boolean
    locked?: string
    prunable?: string
  } = {}
  const flush = (): void => {
    if (current.path === undefined) return
    entries.push({
      path: current.path,
      head: current.head ?? '',
      ...(current.branch === undefined ? {} : { branch: current.branch }),
      detached: current.detached === true || current.branch === undefined,
      bare: current.bare === true,
      ...(current.locked === undefined ? {} : { locked: current.locked }),
      ...(current.prunable === undefined ? {} : { prunable: current.prunable }),
    })
    current = {}
  }
  for (const line of text.split('\n')) {
    if (line === '') {
      flush()
      continue
    }
    const space = line.indexOf(' ')
    const key = space === -1 ? line : line.slice(0, space)
    const value = space === -1 ? '' : line.slice(space + 1)
    switch (key) {
      case 'worktree':
        current.path = value
        break
      case 'HEAD':
        current.head = value
        break
      case 'branch':
        current.branch = value.replace(/^refs\/heads\//u, '')
        break
      case 'detached':
        current.detached = true
        break
      case 'bare':
        current.bare = true
        break
      case 'locked':
        current.locked = value === '' ? 'locked' : value
        break
      case 'prunable':
        current.prunable = value === '' ? 'prunable' : value
        break
      default:
        break
    }
  }
  flush()
  return entries
}

/** Parse one `git worktree list --porcelain -z` document; NUL fields, empty field ends a block. */
export function parseWorktreeListZ(text: string): CheckoutEntry[] {
  const entries: CheckoutEntry[] = []
  let current: {
    path?: string
    head?: string
    branch?: string
    detached?: boolean
    bare?: boolean
    locked?: string
    prunable?: string
  } = {}
  const flush = (): void => {
    if (current.path === undefined) return
    entries.push({
      path: current.path,
      head: current.head ?? '',
      ...(current.branch === undefined ? {} : { branch: current.branch }),
      detached: current.detached === true || current.branch === undefined,
      bare: current.bare === true,
      ...(current.locked === undefined ? {} : { locked: current.locked }),
      ...(current.prunable === undefined ? {} : { prunable: current.prunable }),
    })
    current = {}
  }
  for (const field of text.split('\u0000')) {
    if (field === '') {
      flush()
      continue
    }
    const space = field.indexOf(' ')
    const key = space === -1 ? field : field.slice(0, space)
    const value = space === -1 ? '' : field.slice(space + 1)
    switch (key) {
      case 'worktree':
        current.path = value
        break
      case 'HEAD':
        current.head = value
        break
      case 'branch':
        current.branch = value.replace(/^refs\/heads\//u, '')
        break
      case 'detached':
        current.detached = true
        break
      case 'bare':
        current.bare = true
        break
      case 'locked':
        current.locked = value === '' ? 'locked' : value
        break
      case 'prunable':
        current.prunable = value === '' ? 'prunable' : value
        break
      default:
        break
    }
  }
  flush()
  return entries
}

/** List every linked checkout of the repository containing `cwd`. */
export async function listCheckouts(
  cwd: string,
  options: GitOptions = {},
): Promise<CheckoutEntry[]> {
  const resolved = optionsWithDefaults(options)
  const decode = (bytes: Buffer, truncated: boolean): string => {
    if (truncated) throw new GitCommandError('the worktree list was truncated', null)
    const text = decodeUtf8(bytes)
    if (text === undefined) {
      throw new GitCommandError('the worktree list contains a path that is not valid UTF-8', null)
    }
    return text
  }
  try {
    const result = await git(resolved, ['worktree', 'list', '--porcelain', '-z'], cwd)
    return parseWorktreeListZ(decode(result.stdout, result.truncated))
  } catch (error) {
    // A compatibility failure (an older git without `-z`) may fall back; a
    // truncated or undecodable inventory is a hard refusal.
    if (!(error instanceof GitCommandError)) throw error
    if (error.message.includes('truncated') || error.message.includes('UTF-8')) throw error
    // Validate the original bytes: re-encoding a decoded string always succeeds
    // and would hide a path that was already replaced.
    const fallback = await git(resolved, ['worktree', 'list', '--porcelain'], cwd)
    if (fallback.truncated) {
      throw new GitCommandError('the worktree list was truncated', null)
    }
    const text = decodeUtf8(fallback.stdout)
    if (text === undefined) {
      throw new GitCommandError('the worktree list is not valid UTF-8', null)
    }
    return parseWorktreeList(text)
  }
}

/** Resolve one ref to a commit sha, or undefined only when Git says it is absent. */
async function refCommit(
  options: ResolvedGitOptions,
  cwd: string,
  ref: string,
): Promise<string | undefined> {
  try {
    return (
      await gitText(options, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd)
    ).trim()
  } catch (error) {
    // Exit 1 is "no such ref"; anything else (a fatal repository error) must
    // not silently select a different ancestry base.
    if (error instanceof GitCommandError && error.exitCode === 1) return undefined
    throw error
  }
}

/** The repository's ancestry base by rule: `main`, else the primary checkout's branch. */
async function selectBase(
  options: ResolvedGitOptions,
  primary: string,
  branch: string | undefined,
): Promise<{ base?: string; baseCommit?: string }> {
  const mainCommit = await refCommit(options, primary, 'refs/heads/main')
  if (mainCommit !== undefined) return { base: 'main', baseCommit: mainCommit }
  if (branch === undefined) return {}
  const branchCommit = await refCommit(options, primary, `refs/heads/${branch}`)
  return branchCommit === undefined ? {} : { base: branch, baseCommit: branchCommit }
}

/** Remove only Git's terminating line break; path whitespace is significant. */
function stripLineEnd(text: string): string {
  if (!text.endsWith('\n')) return text
  const withoutLf = text.slice(0, -1)
  // On POSIX a final CR can be part of the path; on Windows Git emits CRLF.
  return process.platform === 'win32' && withoutLf.endsWith('\r')
    ? withoutLf.slice(0, -1)
    : withoutLf
}

/** Gitfile contents use trailing CR/LF as terminators; embedded bytes stay. */
function stripGitfileEnd(text: string): string {
  let end = text.length
  while (end > 0 && (text[end - 1] === '\n' || text[end - 1] === '\r')) end -= 1
  return text.slice(0, end)
}

/** The repository identity for one workspace, without per-worktree reads. */
export interface RepositoryIdentity {
  readonly primary: string
  readonly commonDir: string
  /**
   * True when the inventory has no checkout-backed primary (a bare repository):
   * `primary` is the bare Git directory, never a report-store root.
   */
  readonly bare: boolean
  readonly base?: string
  readonly baseCommit?: string
}

/**
 * Resolve the primary checkout, the Git common directory, and the base branch.
 * The base is `main` when it exists, else the primary checkout's branch; when
 * neither resolves the repository has no ancestry to measure against.
 */
export async function resolveRepositoryIdentity(
  workspace: string,
  options: GitOptions = {},
  knownCheckouts?: readonly CheckoutEntry[],
): Promise<RepositoryIdentity> {
  const resolved = optionsWithDefaults(options)
  const cwd = await canonical(workspace)
  const checkouts = knownCheckouts ?? (await listCheckouts(cwd, options))
  const first = checkouts[0]
  if (first === undefined) {
    throw new GitCommandError('the repository reports no primary checkout', null)
  }
  const primary = await canonical(first.path)
  // No `--path-format`: an older Git can echo the unknown option and still exit
  // zero, which would turn the echoed line into a bogus common directory.
  const raw = stripLineEnd(await gitText(resolved, ['rev-parse', '--git-common-dir'], cwd))
  const commonDir = await canonical(isAbsolute(raw) ? raw : resolve(cwd, raw))
  const selected = await selectBase(resolved, primary, first.branch)
  return {
    primary,
    commonDir,
    bare: first.bare === true,
    ...(selected.base === undefined ? {} : { base: selected.base }),
    ...(selected.baseCommit === undefined ? {} : { baseCommit: selected.baseCommit }),
  }
}

function parseStatus(
  text: string,
  truncated: boolean,
): {
  changed: ChangedFile[]
  complete: boolean
  issue?: string
} {
  if (text === '') {
    return truncated
      ? { changed: [], complete: false, issue: 'the status read was truncated at its byte cap' }
      : { changed: [], complete: true }
  }
  const parts = splitNul(text)
  const ended = text.endsWith('\u0000')
  // A fragment after the last NUL is a cut-off entry, not a real one.
  const entries = parts.slice(0, -1)
  const changed: ChangedFile[] = []
  for (const entry of entries) {
    if (entry.length < 4) continue
    const code = entry.slice(0, 2)
    const path = entry.slice(3)
    if (path === '') continue
    changed.push({ path, code, untracked: code === '??' })
  }
  if (truncated) {
    return {
      changed,
      complete: false,
      issue: 'the status read was truncated at its byte cap',
    }
  }
  if (!ended) {
    return {
      changed,
      complete: false,
      issue: 'the status read ended mid-entry',
    }
  }
  return { changed, complete: true }
}

/** One bounded status-only inventory for the route's post-hash recheck. */
export async function readStatusSnapshot(
  cwd: string,
  options: GitOptions = {},
): Promise<{ changed: ChangedFile[]; complete: boolean; issue?: string }> {
  return readStatus(optionsWithDefaults(options), cwd)
}

/** Detect ignored local files; every ignored path is owner data for removal. */
async function readIgnored(
  options: ResolvedGitOptions,
  cwd: string,
): Promise<{ files: string[]; complete: boolean; issue?: string }> {
  try {
    const result = await git(
      options,
      ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'],
      cwd,
      { maxBytes: 512 * 1024 },
    )
    if (result.truncated) {
      return { files: [], complete: false, issue: 'the ignored-file list was truncated' }
    }
    if ((result.stderr ?? '').trim() !== '') {
      return {
        files: [],
        complete: false,
        issue: 'the ignored-file listing reported a traversal diagnostic',
      }
    }
    const text = result.stdout.toString('utf8')
    if (text !== '' && !text.endsWith('\u0000')) {
      return {
        files: [],
        complete: false,
        issue: 'the ignored-file list ended mid-record',
      }
    }
    return {
      files: text.split('\u0000').filter((path) => path !== ''),
      complete: true,
    }
  } catch (error) {
    return {
      files: [],
      complete: false,
      issue: `the ignored-file list could not be read: ${errorText(error)}`,
    }
  }
}

/** Read `git ls-files -v` and verify every flagged path's content against the index. */
async function readFlagged(
  options: ResolvedGitOptions,
  cwd: string,
): Promise<{ flagged: FlaggedFile[]; complete: boolean; issue?: string }> {
  const listed = await git(options, ['ls-files', '-v', '-z'], cwd, {
    maxBytes: 4 * 1024 * 1024,
  })
  if (listed.truncated) {
    return { flagged: [], complete: false, issue: 'the flagged-file listing was truncated' }
  }
  const text = decodeUtf8(listed.stdout)
  if (text === undefined) {
    return {
      flagged: [],
      complete: false,
      issue: 'the flagged-file list contains a path that is not valid UTF-8',
    }
  }
  const tags = splitNul(text)
    .filter((entry) => entry.length > 2)
    .map((entry) => ({ tag: entry.slice(0, 1), path: entry.slice(2) }))
  const flaggedPaths = tags.filter(
    (entry) => entry.tag === 'S' || (entry.tag >= 'a' && entry.tag <= 'z'),
  )
  if (flaggedPaths.length === 0) return { flagged: [], complete: true }
  if (flaggedPaths.length > options.maxFlaggedFiles) {
    return {
      flagged: flaggedPaths.map((entry) => ({ path: entry.path, tag: entry.tag, differs: false })),
      complete: false,
      issue: `more than ${String(options.maxFlaggedFiles)} flagged files; their contents were not verified`,
    }
  }
  const indexListing = await git(
    options,
    ['--literal-pathspecs', 'ls-files', '-s', '-z', '--', ...flaggedPaths.map((e) => e.path)],
    cwd,
    { maxBytes: 4 * 1024 * 1024 },
  )
  if (indexListing.truncated) {
    return {
      flagged: flaggedPaths.map((entry) => ({ path: entry.path, tag: entry.tag, differs: false })),
      complete: false,
      issue: 'the flagged-file index listing was truncated',
    }
  }
  const indexText = decodeUtf8(indexListing.stdout)
  if (indexText === undefined) {
    return {
      flagged: flaggedPaths.map((entry) => ({ path: entry.path, tag: entry.tag, differs: false })),
      complete: false,
      issue: 'the index listing is not valid UTF-8',
    }
  }
  const indexEntries = new Map<string, { sha: string; mode: string }>()
  for (const entry of splitNul(indexText)) {
    if (entry === '') continue
    const tab = entry.indexOf('\t')
    if (tab === -1) continue
    const meta = entry.slice(0, tab).split(' ')
    const sha = meta[1]
    const mode = meta[0]
    const path = entry.slice(tab + 1)
    if (sha !== undefined && mode !== undefined) indexEntries.set(path, { sha, mode })
  }
  // hash-object follows a symlink, so link entries are hashed from their
  // target bytes instead; everything else takes the batch.
  const regular = flaggedPaths.filter(
    (entry) => (indexEntries.get(entry.path)?.mode ?? '') !== '120000',
  )
  // Verify containment before Git hashes a flagged path: hash-object follows an
  // intermediate junction even though the leaf itself is a plain file.
  const symlinked = new Set<string>()
  for (const entry of flaggedPaths) {
    const leaf = await containedLeaf(cwd, entry.path)
    if (leaf === undefined) {
      return {
        flagged: flaggedPaths.map((item) => ({
          path: item.path,
          tag: item.tag,
          differs: false,
        })),
        complete: false,
        issue: `flagged file "${entry.path}" resolves outside the checkout through a symlink or junction`,
      }
    }
    try {
      const stats = await lstat(leaf.path)
      if ((indexEntries.get(entry.path)?.mode ?? '') !== '120000' && stats.isSymbolicLink()) {
        symlinked.add(entry.path)
      }
    } catch (error) {
      return {
        flagged: flaggedPaths.map((item) => ({
          path: item.path,
          tag: item.tag,
          differs: false,
        })),
        complete: false,
        issue: `flagged file "${entry.path}" could not be inspected: ${errorText(error)}`,
      }
    }
  }
  if (symlinked.size > 0) {
    return {
      flagged: flaggedPaths.map((item) => ({
        path: item.path,
        tag: item.tag,
        differs: symlinked.has(item.path),
      })),
      complete: false,
      issue: `flagged file "${[...symlinked][0] as string}" changed to a symlink before hashing`,
    }
  }
  let hashes: string[] = []
  if (regular.length > 0) {
    try {
      const raw = await gitText(options, ['hash-object', '--', ...regular.map((e) => e.path)], cwd)
      hashes = raw
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')
    } catch (error) {
      return {
        flagged: flaggedPaths.map((entry) => ({
          path: entry.path,
          tag: entry.tag,
          differs: false,
        })),
        complete: false,
        issue: `a flagged file's content could not be hashed: ${errorText(error)}`,
      }
    }
  }
  const hashByPath = new Map(regular.map((entry, index) => [entry.path, hashes[index]] as const))
  const format = await objectFormat(options, cwd)
  const flagged: FlaggedFile[] = []
  let complete = true
  let issue: string | undefined
  for (const entry of flaggedPaths) {
    const indexed = indexEntries.get(entry.path)
    if (indexed === undefined) {
      complete = false
      issue = `flagged file "${entry.path}" is missing from the index`
      flagged.push({ path: entry.path, tag: entry.tag, differs: false })
      continue
    }
    let sameContent: boolean
    if (indexed.mode === '120000') {
      try {
        const target = await readlink(join(cwd, entry.path), { encoding: 'buffer' })
        sameContent = blobSha(target, format) === indexed.sha
      } catch {
        sameContent = false
        complete = false
        issue = `flagged symlink "${entry.path}" could not be read`
      }
    } else {
      const hash = hashByPath.get(entry.path)
      sameContent = hash === indexed.sha
      if (hash === undefined) {
        complete = false
        issue = `flagged file "${entry.path}" could not be hashed`
      }
    }
    let differs = !sameContent
    try {
      const stats = await lstat(join(cwd, entry.path))
      if (indexed.mode === '120000') {
        if (!stats.isSymbolicLink()) differs = true
      } else {
        if (stats.isSymbolicLink()) differs = true
        if (process.platform !== 'win32') {
          // Git tracks the owner executable bit.
          const indexExecutable = (Number.parseInt(indexed.mode, 8) & 0o100) !== 0
          const worktreeExecutable = (stats.mode & 0o100) !== 0
          if (indexExecutable !== worktreeExecutable) differs = true
        }
      }
    } catch {
      complete = false
      issue = `flagged file "${entry.path}" could not be inspected`
    }
    flagged.push({ path: entry.path, tag: entry.tag, differs })
  }
  return {
    flagged,
    complete,
    ...(issue === undefined ? {} : { issue }),
  }
}

/**
 * Whether any submodule is checked out, including a populated checkout whose
 * gitlink was removed or replaced in the index but not from disk. A populated
 * submodule is opaque to the top-level status and the deletion fingerprint.
 */
async function readSubmodule(
  options: ResolvedGitOptions,
  cwd: string,
): Promise<{ populated: boolean; issue?: string; gitlinks: readonly string[] }> {
  // The index lists every gitlink regardless of its `submodule status` marker,
  // its object-id length (sha1 or sha256), or parentheses in its path.
  let listing: GitResult
  try {
    listing = await git(options, ['ls-files', '-s', '-z'], cwd, { maxBytes: 4 * 1024 * 1024 })
  } catch (error) {
    return {
      populated: true,
      issue: `the index listing could not be read: ${errorText(error)}`,
      gitlinks: [],
    }
  }
  if (listing.truncated) {
    return { populated: true, issue: 'the index listing was truncated', gitlinks: [] }
  }
  const text = decodeUtf8(listing.stdout)
  if (text === undefined) {
    return { populated: true, issue: 'the index listing is not valid UTF-8', gitlinks: [] }
  }
  const indexGitlinks: string[] = []
  for (const entry of splitNul(text)) {
    const tab = entry.indexOf('\t')
    if (tab === -1) continue
    if (entry.slice(0, tab).split(' ')[0] !== '160000') continue
    indexGitlinks.push(entry.slice(tab + 1))
  }
  const gitlinks = new Set(indexGitlinks)
  let populated = false
  let issue: string | undefined
  const markPopulated = (reason?: string): void => {
    populated = true
    if (issue === undefined && reason !== undefined) issue = reason
  }
  for (const path of indexGitlinks) {
    const state = await gitlinkPathState(cwd, path)
    if (state.state === 'content') markPopulated()
    else if (state.state === 'unreadable') markPopulated(state.issue)
    else if (state.state === 'file') markPopulated(`"${path}" is not a directory`)
  }
  // A gitlink that HEAD still tracks can be staged away (`git rm --cached`) while
  // its checkout stays on disk; the status then lists a deletion and the index
  // no longer proves the directory opaque.
  const withGitlinks = (): { populated: boolean; issue?: string; gitlinks: readonly string[] } => ({
    populated,
    ...(issue === undefined ? {} : { issue }),
    gitlinks: [...gitlinks],
  })
  let headListing: GitResult
  try {
    headListing = await git(options, ['ls-tree', '-r', '-d', '-z', 'HEAD'], cwd, {
      maxBytes: 4 * 1024 * 1024,
    })
  } catch (error) {
    markPopulated(`the HEAD tree listing could not be read: ${errorText(error)}`)
    return withGitlinks()
  }
  if (headListing.truncated) {
    markPopulated('the HEAD tree listing was truncated')
    return withGitlinks()
  }
  const headText = decodeUtf8(headListing.stdout)
  if (headText === undefined) {
    markPopulated('the HEAD tree listing is not valid UTF-8')
    return withGitlinks()
  }
  const indexed = new Set(indexGitlinks)
  for (const entry of splitNul(headText)) {
    const tab = entry.indexOf('\t')
    if (tab === -1) continue
    if (entry.slice(0, tab).split(' ')[0] !== '160000') continue
    const path = entry.slice(tab + 1)
    gitlinks.add(path)
    if (indexed.has(path)) continue
    const state = await gitlinkPathState(cwd, path)
    // Only a directory that still holds files can hide an unreviewed checkout;
    // an absent, empty, or ordinary-file path has nothing left to erase.
    if (state.state === 'content') markPopulated()
    else if (state.state === 'unreadable') markPopulated(state.issue)
  }
  return withGitlinks()
}

const DEFAULT_MAX_NESTED_DIRECTORIES = 2_000
const DEFAULT_MAX_NESTED_DEPTH = 32

/** The file-ID fields and entry type the marker comparison needs. */
export interface FileIdentity {
  readonly dev: bigint
  readonly ino: bigint
  isDirectory(): boolean
  isFile(): boolean
  isSymbolicLink(): boolean
}

/**
 * Whether two names are the same filesystem object (case variants). Equal,
 * reliable file IDs prove identity; different reliable IDs prove distinct
 * objects (a case-sensitive volume may hold both `.git` and `.GIT`). Only when
 * the IDs are unavailable does the canonical path decide, and a failure to
 * establish identity is reported as undefined so the caller can fail closed.
 */
export async function sameFilesystemEntry(
  left: string,
  right: string,
  readIdentity: (path: string) => Promise<FileIdentity> = (path) => lstat(path, { bigint: true }),
): Promise<boolean | undefined> {
  let leftStats: FileIdentity
  let rightStats: FileIdentity
  try {
    ;[leftStats, rightStats] = await Promise.all([readIdentity(left), readIdentity(right)])
  } catch {
    return undefined
  }
  // BigInt file IDs are exact; the numeric Stats fields round above 2^53-1.
  if (leftStats.ino !== 0n && rightStats.ino !== 0n) {
    return leftStats.dev === rightStats.dev && leftStats.ino === rightStats.ino
  }
  // Without reliable IDs, an entry-type difference is still decisive.
  if (leftStats.isDirectory() !== rightStats.isDirectory()) return false
  if (leftStats.isFile() !== rightStats.isFile()) return false
  if (leftStats.isSymbolicLink() !== rightStats.isSymbolicLink()) return false
  try {
    const [leftReal, rightReal] = await Promise.all([realpath(left), realpath(right)])
    return leftReal === rightReal
  } catch {
    return undefined
  }
}

/** One directory entry the nested-checkout scan needs to inspect. */
export interface NestedDirectoryEntry {
  readonly name: string
  isDirectory(): boolean
}

/**
 * Find Git checkouts nested below one working tree, ignored directories
 * included. Bounded: a scan that hits a cap or cannot read a directory proves
 * nothing about the rest, so it reports incomplete instead of clear.
 */
export async function readNestedCheckouts(
  root: string,
  openDirectory: (path: string) => Promise<AsyncIterable<NestedDirectoryEntry>> = opendir,
  markerExists: (path: string) => Promise<boolean> = async (path) => {
    try {
      await lstat(join(path, '.git'))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  },
  sameEntry: (left: string, right: string) => Promise<boolean | undefined> = sameFilesystemEntry,
  signal?: AbortSignal,
): Promise<{ checkouts: string[]; complete: boolean; issue?: string }> {
  const pending: { absolute: string; relative: string; depth: number }[] = [
    { absolute: root, relative: '', depth: 0 },
  ]
  const checkouts: string[] = []
  let discovered = 1
  for (let index = 0; index < pending.length; index += 1) {
    if (signal?.aborted) {
      return {
        checkouts,
        complete: false,
        issue: 'the nested-checkout scan was cancelled',
      }
    }
    const current = pending[index] as { absolute: string; relative: string; depth: number }
    // Probe the marker before opening the directory: a nested checkout is not
    // descended into, and its directory width is never loaded.
    if (current.relative !== '') {
      let marked: boolean
      try {
        marked = await markerExists(current.absolute)
      } catch (error) {
        return {
          checkouts,
          complete: false,
          issue: `the nested-checkout scan could not inspect "${current.relative}": ${errorText(error)}`,
        }
      }
      if (marked) {
        checkouts.push(current.relative)
        continue
      }
    }
    let directory: AsyncIterable<NestedDirectoryEntry>
    try {
      directory = await openDirectory(current.absolute)
    } catch (error) {
      return {
        checkouts,
        complete: false,
        issue: `the nested-checkout scan could not read "${current.relative === '' ? '.' : current.relative}": ${errorText(error)}`,
      }
    }
    try {
      // Streaming entries keeps the host's memory bounded even for a wide
      // ignored directory; the budget stops consuming as soon as it is hit.
      const childStart = pending.length
      let markerSeen = false
      for await (const entry of directory) {
        if (signal?.aborted) {
          return {
            checkouts,
            complete: false,
            issue: 'the nested-checkout scan was cancelled',
          }
        }
        if (entry.name.toLowerCase() === '.git') {
          // The exact name is a marker. A case variant at the scan root is a
          // marker only when it is the same filesystem object as `.git`; a
          // distinct `.GIT` directory must be traversed. Below the root the
          // pre-probe already established whether `.git` exists here.
          let sameMarker = entry.name === '.git'
          if (!sameMarker) {
            try {
              const identity =
                current.relative === ''
                  ? await sameEntry(
                      join(current.absolute, '.git'),
                      join(current.absolute, entry.name),
                    )
                  : await markerExists(current.absolute)
              if (identity === undefined) {
                return {
                  checkouts,
                  complete: false,
                  issue: `the nested-checkout scan could not establish whether "${current.relative === '' ? '.' : current.relative}" holds a Git marker`,
                }
              }
              sameMarker = identity
            } catch (error) {
              return {
                checkouts,
                complete: false,
                issue: `the nested-checkout scan could not inspect "${current.relative === '' ? '.' : current.relative}": ${errorText(error)}`,
              }
            }
          }
          if (sameMarker) {
            if (current.relative === '') continue
            // The pre-probe missed a marker that appeared during enumeration:
            // it still makes this directory a nested checkout, and any children
            // queued before it must not be descended into.
            markerSeen = true
            break
          }
        }
        if (!entry.isDirectory()) continue
        const depth = current.depth + 1
        if (depth > DEFAULT_MAX_NESTED_DEPTH) {
          return {
            checkouts,
            complete: false,
            issue: `the nested-checkout scan is deeper than ${String(DEFAULT_MAX_NESTED_DEPTH)} directories`,
          }
        }
        if (discovered >= DEFAULT_MAX_NESTED_DIRECTORIES) {
          return {
            checkouts,
            complete: false,
            issue: `more than ${String(DEFAULT_MAX_NESTED_DIRECTORIES)} directories; the nested-checkout scan is incomplete`,
          }
        }
        discovered += 1
        pending.push({
          absolute: join(current.absolute, entry.name),
          relative: current.relative === '' ? entry.name : `${current.relative}/${entry.name}`,
          depth,
        })
      }
      if (markerSeen) {
        const removed = pending.length - childStart
        pending.length = childStart
        discovered -= removed
        checkouts.push(current.relative)
      }
    } catch (error) {
      return {
        checkouts,
        complete: false,
        issue: `the nested-checkout scan could not read "${current.relative === '' ? '.' : current.relative}": ${errorText(error)}`,
      }
    }
  }
  return { checkouts, complete: true }
}

/** The filesystem identity of a path when the platform provides one. */
async function fileIdentity(path: string): Promise<string | undefined> {
  try {
    const stats = await lstat(path, { bigint: true })
    return stats.ino === 0n ? undefined : `${String(stats.dev)}:${String(stats.ino)}`
  } catch {
    return undefined
  }
}

/** One bounded, failure-safe read of one linked checkout. */
export async function readWorktree(
  checkout: CheckoutEntry,
  identity: RepositoryIdentity,
  options: GitOptions = {},
  signal?: AbortSignal,
  inventorySlot = false,
): Promise<WorktreeFacts> {
  const resolved = { ...optionsWithDefaults(options), signal, inventorySlot }
  const cwd = checkout.path
  if (signal?.aborted) {
    return incompleteWorktreeFacts(checkout, 'the worktree read was cancelled')
  }
  const [created, commit] = await Promise.all([
    creationMs(checkout, identity),
    readCommitTime(resolved, cwd, checkout.head),
  ])
  const commitMs = commit.ms

  let merged: boolean | undefined
  let unmerged: string[] = []
  let unmergedComplete = true
  if (identity.baseCommit !== undefined) {
    try {
      const exit = await gitExit(
        resolved,
        ['merge-base', '--is-ancestor', checkout.head, identity.baseCommit],
        cwd,
      )
      if (exit === 0) merged = true
      else if (exit === 1) merged = false
    } catch {
      // An ancestry read that could not finish stays unknown: kept, never removed.
      merged = undefined
    }
    if (merged === false) {
      try {
        const raw = await gitText(
          resolved,
          [
            'log',
            '--oneline',
            `--max-count=${String(resolved.maxUnmergedCommits + 1)}`,
            `${identity.baseCommit}..${checkout.head}`,
          ],
          cwd,
        )
        const lines = raw
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line !== '')
        if (lines.length > resolved.maxUnmergedCommits) {
          unmerged = lines.slice(0, resolved.maxUnmergedCommits)
          unmergedComplete = false
        } else {
          unmerged = lines
        }
      } catch {
        unmergedComplete = false
      }
    }
    // An ancestry read that could not finish cannot prove an empty commit list.
    if (merged === undefined) unmergedComplete = false
  }

  // Verify flagged files first and containment/submodules after them: a flagged
  // edit made during the expensive hashing is followed by the containment walk,
  // and a nested checkout created during that hashing is seen by it. The status
  // inventory is the final bounded read, so a new file created during the slow
  // scans is not missed.
  let flagged: readonly FlaggedFile[] = []
  let flaggedComplete = true
  let flaggedIssue: string | undefined
  try {
    const read = await readFlagged(resolved, cwd)
    flagged = read.flagged
    flaggedComplete = read.complete
    flaggedIssue = read.issue
  } catch (error) {
    flaggedComplete = false
    flaggedIssue = `the flagged-file state could not be read: ${errorText(error)}`
  }
  let [submodule, initialNested] = await Promise.all([
    readSubmodule(resolved, cwd),
    readNestedCheckouts(cwd, undefined, undefined, undefined, signal),
  ])
  let nested = initialNested
  // Revalidate after the containment walk: an assume-unchanged edit made while
  // the walk enumerates is invisible to the status read that follows. Refresh
  // even when the first listing was empty: a tracked file can become flagged
  // during the walk.
  try {
    const reread = await readFlagged(resolved, cwd)
    flagged = reread.flagged
    if (!reread.complete) flaggedComplete = false
    if (flaggedIssue === undefined && reread.issue !== undefined) flaggedIssue = reread.issue
  } catch (error) {
    flaggedComplete = false
    flaggedIssue ??= `the flagged-file state could not be revalidated: ${errorText(error)}`
  }
  // The revalidation hashes flagged content after the walk, so a nested marker
  // can appear during that pass. Re-scan containment after the final hash.
  if (flagged.length > 0) {
    const [after, submoduleAfter] = await Promise.all([
      readNestedCheckouts(cwd, undefined, undefined, undefined, signal),
      readSubmodule(resolved, cwd),
    ])
    if (submoduleAfter.populated) submodule = submoduleAfter
    nested = {
      checkouts: [...new Set([...nested.checkouts, ...after.checkouts])],
      complete: nested.complete && after.complete,
      ...((nested.issue ?? after.issue) === undefined
        ? {}
        : { issue: nested.issue ?? after.issue }),
    }
  }
  const flaggedBeforeStatus = flagged.map((file) => ({
    path: file.path,
    tag: file.tag,
    differs: file.differs,
  }))
  const status = await readStatus(resolved, cwd, signal)
  // A flagged edit made during the status read is invisible to status. Verify
  // it again after that read; the containment and submodule scans that follow
  // the final hash close the same window for a new child checkout.
  try {
    const finalFlagged = await readFlagged(resolved, cwd)
    flagged = finalFlagged.flagged
    if (!finalFlagged.complete) flaggedComplete = false
    if (flaggedIssue === undefined && finalFlagged.issue !== undefined) {
      flaggedIssue = finalFlagged.issue
    }
    const key = (list: readonly { path: string; tag: string; differs: boolean }[]): string =>
      list
        .map((file) => `${file.path}\u0000${file.tag}\u0000${file.differs ? '1' : '0'}`)
        .sort()
        .join('\u0001')
    if (key(flaggedBeforeStatus) !== key(flagged)) {
      flaggedComplete = false
      flaggedIssue = 'the flagged-file membership changed during the status read'
    }
  } catch (error) {
    flaggedComplete = false
    flaggedIssue ??= `the flagged-file state could not be revalidated after status: ${errorText(error)}`
  }
  if (flagged.length > 0 || flaggedBeforeStatus.length > 0) {
    const [submoduleFinal, nestedFinal] = await Promise.all([
      readSubmodule(resolved, cwd),
      readNestedCheckouts(cwd, undefined, undefined, undefined, signal),
    ])
    if (submoduleFinal.populated) submodule = submoduleFinal
    nested = {
      checkouts: [...new Set([...nested.checkouts, ...nestedFinal.checkouts])],
      complete: nested.complete && nestedFinal.complete,
      ...((nested.issue ?? nestedFinal.issue) === undefined
        ? {}
        : { issue: nested.issue ?? nestedFinal.issue }),
    }
  }
  const ignored = await readIgnored(resolved, cwd)
  // The ignored inventory and final containment walk can race an invisible
  // flagged edit; take one last flagged snapshot after them.
  try {
    const settled = await readFlagged(resolved, cwd)
    const key = (list: readonly FlaggedFile[]): string =>
      list
        .map((file) => `${file.path}\u0000${file.tag}\u0000${file.differs ? '1' : '0'}`)
        .sort()
        .join('\u0001')
    if (key(settled.flagged) !== key(flagged)) {
      flaggedComplete = false
      flaggedIssue = 'a flagged file changed during the final inventory read'
    }
    flagged = settled.flagged
    if (!settled.complete) flaggedComplete = false
    if (flaggedIssue === undefined && settled.issue !== undefined) flaggedIssue = settled.issue
  } catch (error) {
    flaggedComplete = false
    flaggedIssue ??= `the flagged-file state could not be settled: ${errorText(error)}`
  }
  const activity = await activityMsFor(cwd, [
    ...status.changed.map((file) => file.path),
    // Only a verified differing flagged file is activity; touching an
    // unchanged flagged file must not postpone cleanup.
    ...flagged.filter((file) => file.differs).map((file) => file.path),
  ])
  const activityMs = activity.ms
  // A stalled row needs a complete inactivity proof: a timed-out status or
  // flagged read, or a failed mtime lookup, can omit a recently edited path.
  const activityComplete =
    commit.complete && status.complete && flaggedComplete && activity.complete
  const activityIssue =
    commit.issue ??
    (status.complete ? undefined : (status.issue ?? 'the status read is incomplete')) ??
    (flaggedComplete ? undefined : (flaggedIssue ?? 'the flagged-file read is incomplete')) ??
    (activity.complete ? undefined : 'a changed path modification time could not be read')
  // A tracked gitlink's checkout is a submodule, not another repository's
  // checkout; the policy keeps the two reasons apart.
  const gitlinks = new Set(submodule.gitlinks)
  const nestedCheckouts = nested.checkouts.filter((path) => !gitlinks.has(path))
  const submoduleCheckouts = nested.checkouts.filter((path) => gitlinks.has(path))

  return {
    checkout,
    createdMs: created.ms,
    createdComplete: created.complete,
    ...(created.issue === undefined ? {} : { createdIssue: created.issue }),
    lastActivityMs: Math.max(commitMs, activityMs),
    activityComplete,
    ...(activityIssue === undefined ? {} : { activityIssue }),
    changed: status.changed,
    statusComplete: status.complete,
    ...(status.issue === undefined ? {} : { statusIssue: status.issue }),
    ...(merged === undefined ? {} : { merged }),
    unmerged,
    unmergedComplete,
    flagged,
    flaggedComplete,
    ...(flaggedIssue === undefined ? {} : { flaggedIssue }),
    ignored: ignored.files,
    ignoredComplete: ignored.complete,
    ...(ignored.issue === undefined ? {} : { ignoredIssue: ignored.issue }),
    submodulePopulated: submodule.populated,
    ...(submodule.issue === undefined ? {} : { submoduleIssue: submodule.issue }),
    nestedCheckouts,
    submoduleCheckouts,
    nestedComplete: nested.complete,
    ...(nested.issue === undefined ? {} : { nestedIssue: nested.issue }),
    contains: [],
  }
}

async function readStatus(
  options: ResolvedGitOptions,
  cwd: string,
  signal?: AbortSignal,
): Promise<{ changed: ChangedFile[]; complete: boolean; issue?: string }> {
  try {
    const result = await git(
      options,
      ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'],
      cwd,
      { ...(signal === undefined ? {} : { signal }), maxBytes: options.statusMaxBytes },
    )
    const decoded = decodeUtf8(result.stdout)
    if (decoded === undefined) {
      return {
        changed: [],
        complete: false,
        issue: 'the status output contains a path that is not valid UTF-8',
      }
    }
    const parsed = parseStatus(decoded, result.truncated)
    if (!parsed.complete) return parsed
    // Any status diagnostic is unclassified here: fail closed rather than
    // trusting a localized warning that a path could not be enumerated.
    const diagnostic = (result.stderr ?? '').trim().replace(/\s+/gu, ' ').slice(0, 300)
    if (diagnostic !== '') {
      return {
        changed: parsed.changed,
        complete: false,
        issue: `git reported a diagnostic while listing the checkout: ${diagnostic}`,
      }
    }
    // Git reports an embedded repository as one `directory/` entry; its
    // contents are not in the status, so the checkout cannot be called clean.
    const opaque = parsed.changed.find((file) => file.path.endsWith('/'))
    if (opaque !== undefined) {
      return {
        changed: parsed.changed,
        complete: false,
        issue: `the directory "${opaque.path}" was not inventoried`,
      }
    }
    if (parsed.changed.length > options.maxChangedFiles) {
      return {
        changed: parsed.changed.slice(0, options.maxChangedFiles),
        complete: false,
        issue: `more than ${String(options.maxChangedFiles)} changed files; the read is incomplete`,
      }
    }
    return parsed
  } catch (error) {
    if (error instanceof GitTimeoutError) {
      return { changed: [], complete: false, issue: 'the status read timed out' }
    }
    return {
      changed: [],
      complete: false,
      issue: `the status read failed: ${errorText(error)}`,
    }
  }
}

/** A directory's own birth time, or undefined when the filesystem records none. */
async function directoryBirthMs(path: string): Promise<number | undefined> {
  try {
    const stats = await stat(path)
    return stats.birthtimeMs > 0 ? stats.birthtimeMs : undefined
  } catch {
    return undefined
  }
}

const GITDIR_PREFIX = 'gitdir: '
const MAX_GITFILE_BYTES = 1024 * 1024

/** Read at most MAX+1 bytes from one open handle, proving EOF or overflow. */
export async function readBoundedMarker(
  handle: Pick<FileHandle, 'read'>,
): Promise<string | undefined> {
  const buffer = Buffer.alloc(MAX_GITFILE_BYTES + 1)
  let total = 0
  while (total < buffer.length) {
    const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total)
    if (bytesRead === 0) break
    total += bytesRead
  }
  if (total > MAX_GITFILE_BYTES) return undefined
  return buffer.subarray(0, total).toString('utf8')
}

/**
 * The time Git registered one linked checkout, read from the admin entry its
 * `.git` file names. A checkout can be added into a pre-existing directory, so
 * the destination directory's birth time cannot establish the checkout's age.
 */
async function registrationMs(
  checkoutPath: string,
  commonDir: string,
): Promise<{ ms?: number; issue?: string }> {
  const marker = join(checkoutPath, '.git')
  let markerStats: Awaited<ReturnType<typeof lstat>>
  try {
    markerStats = await lstat(marker)
  } catch (error) {
    return { issue: `the checkout's .git marker could not be read: ${errorText(error)}` }
  }
  // A directory marker means a primary checkout, which has no registration.
  if (markerStats.isDirectory()) return {}
  if (!markerStats.isFile()) return { issue: "the checkout's .git marker is not a file" }
  if (markerStats.size > MAX_GITFILE_BYTES) {
    return { issue: "the checkout's .git marker is larger than 1 MiB" }
  }
  let content: string
  try {
    // One open handle bounds the read even if the marker grows after lstat.
    const handle = await open(marker, 'r')
    try {
      const bounded = await readBoundedMarker(handle)
      if (bounded === undefined) {
        return { issue: "the checkout's .git marker is larger than 1 MiB" }
      }
      content = bounded
    } finally {
      await handle.close()
    }
  } catch (error) {
    return { issue: `the checkout's .git marker could not be read: ${errorText(error)}` }
  }
  // A gitfile path can contain an embedded newline; only Git's trailing CR/LF
  // terminator is removed, and the path's whitespace is preserved.
  const line = stripGitfileEnd(content)
  if (!line.startsWith(GITDIR_PREFIX)) {
    return { issue: "the checkout's .git marker does not name a Git directory" }
  }
  const named = line.slice(GITDIR_PREFIX.length)
  if (named === '') return { issue: "the checkout's .git marker names no Git directory" }
  let adminDir: string
  let registrations: string
  let commonReal: string
  try {
    // Strict realpath: a lexical fallback would let an unreadable junction
    // supply a timestamp without proving containment.
    ;[adminDir, registrations, commonReal] = await Promise.all([
      realpath(isAbsolute(named) ? named : resolve(checkoutPath, named)),
      realpath(join(commonDir, 'worktrees')),
      realpath(commonDir),
    ])
  } catch (error) {
    return {
      issue: `the worktree registration directory could not be resolved: ${errorText(error)}`,
    }
  }
  if (!isCanonicalInside(commonReal, registrations) || dirname(adminDir) !== registrations) {
    return {
      issue: `the worktree registration "${adminDir}" is outside the repository's worktrees directory`,
    }
  }
  const adminBirth = await directoryBirthMs(adminDir)
  if (adminBirth !== undefined) return { ms: adminBirth }
  const markerBirth = await directoryBirthMs(join(adminDir, 'gitdir'))
  if (markerBirth !== undefined) return { ms: markerBirth }
  return { issue: 'the worktree registration time is not available' }
}

/** The checkout's creation time: its Git registration when one exists. */
async function creationMs(
  checkout: CheckoutEntry,
  identity: RepositoryIdentity,
): Promise<{ ms: number; complete: boolean; issue?: string }> {
  const directoryMs = await directoryBirthMs(checkout.path)
  if (checkout.bare) {
    return directoryMs === undefined
      ? {
          ms: 0,
          complete: false,
          issue: 'the bare repository directory birth time is not available',
        }
      : { ms: directoryMs, complete: true }
  }
  const registration = await registrationMs(checkout.path, identity.commonDir)
  if (registration.ms !== undefined) return { ms: registration.ms, complete: true }
  if (registration.issue === undefined) {
    // A primary checkout has no registration entry; its directory is the age.
    return directoryMs === undefined
      ? { ms: 0, complete: false, issue: 'the checkout directory birth time is not available' }
      : { ms: directoryMs, complete: true }
  }
  // The registration time is the real age; the directory is only a fallback.
  return { ms: directoryMs ?? 0, complete: false, issue: registration.issue }
}

async function readCommitTime(
  options: ResolvedGitOptions,
  cwd: string,
  head: string,
): Promise<{ ms: number; complete: boolean; issue?: string }> {
  if (head === '') return { ms: 0, complete: true }
  try {
    const raw = (await gitText(options, ['log', '-1', '--format=%ct', head], cwd)).trim()
    const seconds = Number.parseInt(raw, 10)
    if (!Number.isFinite(seconds)) {
      return { ms: 0, complete: false, issue: 'the branch commit time was not readable' }
    }
    return { ms: seconds * 1000, complete: true }
  } catch (error) {
    // A missing timestamp must never turn an active checkout into an idle one.
    return {
      ms: 0,
      complete: false,
      issue: `the branch commit time could not be read: ${errorText(error)}`,
    }
  }
}

async function activityMsFor(
  root: string,
  paths: readonly string[],
): Promise<{ ms: number; complete: boolean }> {
  let newest = 0
  let complete = true
  for (const path of paths) {
    try {
      // The changed directory entry's own mtime: a symlink target is not the edit.
      const stats = await lstat(join(root, path))
      newest = Math.max(newest, stats.mtimeMs)
    } catch (error) {
      // A deleted path has no mtime; the commit time still bounds activity.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') complete = false
    }
  }
  return { ms: newest, complete }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A kept row for a worktree whose initial inventory read did not finish. */
function incompleteWorktreeFacts(checkout: CheckoutEntry, issue: string): WorktreeFacts {
  return {
    checkout,
    createdMs: 0,
    createdComplete: false,
    createdIssue: issue,
    lastActivityMs: 0,
    activityComplete: false,
    activityIssue: issue,
    changed: [],
    statusComplete: false,
    statusIssue: issue,
    unmerged: [],
    unmergedComplete: false,
    flagged: [],
    flaggedComplete: false,
    flaggedIssue: issue,
    submodulePopulated: true,
    submoduleIssue: issue,
    nestedCheckouts: [],
    submoduleCheckouts: [],
    nestedComplete: false,
    nestedIssue: issue,
    contains: [],
  }
}

/** Read every linked worktree of the workspace's repository. */
export async function readRepository(
  workspace: string,
  options: GitOptions = {},
): Promise<RepositoryFacts> {
  const resolved = optionsWithDefaults(options)
  const identity = await resolveRepositoryIdentity(workspace, options)
  const checkouts = await listCheckouts(workspace, options)
  const facts: Array<WorktreeFacts | undefined> = Array.from({ length: checkouts.length })
  let next = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next
      next += 1
      const checkout = checkouts[index]
      if (checkout === undefined) return
      const controller = new AbortController()
      let expired = false
      let releaseBound: (() => void) | undefined
      let shutdown: ReturnType<typeof setTimeout> | undefined
      const bound = new Promise<undefined>((settle) => {
        releaseBound = () => settle(undefined)
      })
      const timer = setTimeout(() => {
        expired = true
        controller.abort(new Error('the worktree read exceeded its deadline'))
        // A filesystem call can ignore the abort. This worker retires after the
        // caller bound; the other workers keep draining the queue.
        shutdown = setTimeout(() => releaseBound?.(), 2_000)
      }, resolved.worktreeTimeoutMs)
      try {
        const read = readWorktree(checkout, identity, options, controller.signal, true)
        const result = await Promise.race([read, bound])
        if (result === undefined) {
          facts[index] = incompleteWorktreeFacts(
            checkout,
            `the worktree read exceeded ${String(resolved.worktreeTimeoutMs)} ms and did not stop`,
          )
          return
        }
        facts[index] = expired
          ? incompleteWorktreeFacts(
              checkout,
              `the worktree read exceeded ${String(resolved.worktreeTimeoutMs)} ms`,
            )
          : result
      } catch (error) {
        facts[index] = incompleteWorktreeFacts(
          checkout,
          `the worktree read failed: ${errorText(error)}`,
        )
      } finally {
        clearTimeout(timer)
        if (shutdown !== undefined) clearTimeout(shutdown)
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(resolved.worktreeConcurrency, checkouts.length) }, worker),
  )
  const completeFacts = facts.map((entry, index) => {
    if (entry !== undefined) return entry
    const checkout = checkouts[index] as CheckoutEntry
    return incompleteWorktreeFacts(
      checkout,
      'no inventory slot could make progress for this checkout',
    )
  })
  let resolvedInTime = true
  let resolutionTimer: ReturnType<typeof setTimeout> | undefined
  const fallbackPaths = new Promise<string[]>((settle) => {
    resolutionTimer = setTimeout(() => {
      resolvedInTime = false
      settle(completeFacts.map((entry) => entry.checkout.path))
    }, resolved.worktreeTimeoutMs)
  })
  const canonicalPaths = await Promise.race([
    Promise.all(completeFacts.map(async (entry) => canonical(entry.checkout.path))),
    fallbackPaths,
  ])
  if (resolutionTimer !== undefined) clearTimeout(resolutionTimer)
  const worktrees = completeFacts.map((entry, index) => {
    const own = canonicalPaths[index] ?? entry.checkout.path
    const contains = canonicalPaths.filter(
      (other, otherIndex) => otherIndex !== index && isCanonicalInside(own, other),
    )
    return resolvedInTime
      ? { ...entry, contains }
      : {
          ...entry,
          contains,
          nestedComplete: false,
          nestedIssue: 'containment resolution exceeded the inventory deadline',
        }
  })
  return {
    primary: identity.primary,
    commonDir: identity.commonDir,
    ...(identity.base === undefined ? {} : { base: identity.base }),
    ...(identity.baseCommit === undefined ? {} : { baseCommit: identity.baseCommit }),
    worktrees,
  }
}

/** Run `mapper` over `items` with at most `limit` in flight. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= items.length) return
      const item = items[index] as T
      results[index] = await mapper(item)
    }
  })
  await Promise.all(workers)
  return results
}

/** One file's content exceeded the fingerprint input budget. */
export class ContentBudgetError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ContentBudgetError'
  }
}

/** The loss set changed while it was being fingerprinted. */
export class ContentBoundaryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ContentBoundaryError'
  }
}

/** One shared byte budget across every file in one fingerprint calculation. */
export class DigestBudget {
  private used = 0

  constructor(readonly limit: number) {}

  get remaining(): number {
    return Math.max(0, this.limit - this.used)
  }

  charge(bytes: number): void {
    this.used += bytes
    if (this.used > this.limit) {
      throw new ContentBudgetError(
        `the changed files exceed the ${String(this.limit)}-byte fingerprint input budget, so force delete is unavailable`,
      )
    }
  }
}

/**
 * Hash one checkout-relative path under a shared budget. Intermediate symlinks
 * and junctions are resolved before the leaf is inspected, so a parent that
 * points outside the checkout is refused without opening the external file. A
 * leaf symlink keeps its raw-target-byte digest and is never followed.
 */
export async function digestInside(
  root: string,
  relative: string,
  budget: DigestBudget,
): Promise<string> {
  const leaf = await containedLeaf(root, relative)
  if (leaf === undefined) {
    throw new ContentBoundaryError(
      `"${relative}" resolves outside the checkout through a symlink or junction`,
    )
  }
  let stats: BigIntStats
  try {
    stats = await lstat(leaf.path, { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'deleted'
    throw error
  }
  if (stats.isSymbolicLink()) {
    const target = await readlink(leaf.path, { encoding: 'buffer' })
    budget.charge(target.length)
    return `symlink:${createHash('sha256').update(target).digest('hex')}`
  }
  if (stats.isDirectory()) return 'directory'
  if (!stats.isFile()) throw new ContentBoundaryError(`"${relative}" is not a regular file`)
  if (stats.size > BigInt(budget.remaining)) {
    throw new ContentBudgetError(
      `"${relative}" is larger than the remaining fingerprint input budget`,
    )
  }
  const handle = await open(leaf.path, 'r')
  try {
    const opened = await handle.stat({ bigint: true })
    if (opened.dev !== stats.dev || opened.ino !== stats.ino || !opened.isFile()) {
      throw new ContentBoundaryError(`"${relative}" changed while its fingerprint was read`)
    }
    const hash = createHash('sha256')
    const buffer = Buffer.alloc(64 * 1024)
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      budget.charge(bytesRead)
      hash.update(buffer.subarray(0, bytesRead))
    }
    return hash.digest('hex')
  } finally {
    await handle.close()
  }
}

/**
 * The sha256 of one file's content, its symlink target bytes, or a fixed marker.
 * `maxBytes` bounds one regular file's read so an oversized loss set cannot
 * allocate without limit; the error leaves the fingerprint unissued.
 */
export async function contentDigest(
  path: string,
  maxBytes = Number.POSITIVE_INFINITY,
): Promise<string> {
  let stats: Awaited<ReturnType<typeof lstat>>
  try {
    stats = await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'deleted'
    throw error
  }
  if (stats.isSymbolicLink()) {
    // Hash the raw target bytes: distinct byte sequences can decode to the same
    // replacement character, so a text digest would conflate them.
    const target = await readlink(path, { encoding: 'buffer' })
    return `symlink:${createHash('sha256').update(target).digest('hex')}`
  }
  if (stats.isDirectory()) return 'directory'
  if (stats.size > maxBytes) {
    throw new ContentBudgetError(`"${path}" is larger than the remaining fingerprint input budget`)
  }
  const handle = await open(path, 'r')
  try {
    const hash = createHash('sha256')
    const buffer = Buffer.alloc(64 * 1024)
    let total = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > maxBytes) {
        throw new ContentBudgetError(
          `"${path}" grew beyond the fingerprint input budget while it was hashed`,
        )
      }
      hash.update(buffer.subarray(0, bytesRead))
    }
    return hash.digest('hex')
  } finally {
    await handle.close()
  }
}

/** Pathspec characters one index read may carry; Windows limits the command line. */
const MAX_INDEX_PATHSPEC_CHARS = 12_000

/**
 * The index entries for the given paths, one `mode sha stage\tpath` line per
 * stage, sorted. A partially staged file keeps the same worktree bytes while
 * its staged blob changes, so this belongs in the deletion fingerprint.
 */
export async function readIndexLines(
  cwd: string,
  paths: readonly string[],
  options: GitOptions = {},
): Promise<string[]> {
  if (paths.length === 0) return []
  const resolved = optionsWithDefaults(options)
  const lines: string[] = []
  let batch: string[] = []
  let chars = 0
  const flush = async (): Promise<void> => {
    if (batch.length === 0) return
    // Literal pathspecs: a status filename such as `:README.md` is a name, not
    // pathspec magic that would select a different file.
    const text = await gitText(
      resolved,
      ['--literal-pathspecs', 'ls-files', '-s', '-z', '--', ...batch],
      cwd,
    )
    lines.push(...splitNul(text).filter((entry) => entry !== ''))
    batch = []
    chars = 0
  }
  for (const path of paths) {
    if (batch.length > 0 && chars + path.length + 1 > MAX_INDEX_PATHSPEC_CHARS) await flush()
    batch.push(path)
    chars += path.length + 1
  }
  await flush()
  return lines.sort()
}

/** The full list of commits reachable from `head` but not from `base`. */
export async function commitsOutsideBase(
  cwd: string,
  baseCommit: string,
  head: string,
  options: GitOptions & { readonly limit?: number } = {},
): Promise<{ commits: string[]; complete: boolean }> {
  const resolved = optionsWithDefaults(options)
  const limit = options.limit ?? 500
  const raw = await gitText(
    resolved,
    ['log', '--format=%H', `--max-count=${String(limit + 1)}`, `${baseCommit}..${head}`],
    cwd,
  )
  const commits = raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  if (commits.length > limit) return { commits: commits.slice(0, limit), complete: false }
  return { commits, complete: true }
}

/** Remove one checkout; `--force` is passed only by a matching confirmed request. */
export async function removeCheckout(
  primary: string,
  path: string,
  force: boolean,
  options: GitOptions = {},
  signal?: AbortSignal,
): Promise<void> {
  const resolved = optionsWithDefaults(options)
  const args = force ? ['worktree', 'remove', '--force', path] : ['worktree', 'remove', path]
  await git(resolved, args, primary, {
    waitForExit: true,
    ...(signal === undefined ? {} : { signal }),
  })
}

/** One candidate's focused re-read, used immediately before removal. */
export interface CandidateRead {
  readonly identity: RepositoryIdentity
  readonly facts: WorktreeFacts
  /** The final registration no longer matches the facts; the candidate is kept. */
  readonly changedReason?: string
}

/** The same facts with ancestry explicitly unknown, for a stale or unverifiable base. */
function withoutAncestry(facts: WorktreeFacts): WorktreeFacts {
  return { ...facts, merged: undefined, unmerged: [], unmergedComplete: false }
}

/** Why the final registration no longer matches the facts, or undefined when it does. */
function registrationChange(before: CheckoutEntry, after: CheckoutEntry): string | undefined {
  const changes: string[] = []
  if (before.head !== after.head) {
    changes.push(`HEAD changed from ${before.head} to ${after.head}`)
  }
  if ((before.branch ?? '') !== (after.branch ?? '')) {
    changes.push(
      `branch changed from ${before.branch ?? '(detached)'} to ${after.branch ?? '(detached)'}`,
    )
  }
  if ((before.locked ?? '') !== (after.locked ?? '')) {
    changes.push(
      `lock changed from ${before.locked === undefined ? 'unlocked' : 'locked'} to ${after.locked === undefined ? 'unlocked' : 'locked'}`,
    )
  }
  if (changes.length === 0) return undefined
  return `the worktree registration changed while it was read: ${changes.join('; ')}`
}

/** Whether two reads describe the same removable candidate state. */
function sameSafetySnapshot(left: WorktreeFacts, right: WorktreeFacts): boolean {
  const changed = (facts: WorktreeFacts): string =>
    facts.changed
      .map((file) => `${file.path}\u0000${file.code}\u0000${file.untracked ? 'u' : 't'}`)
      .sort()
      .join('\u0001')
  const flagged = (facts: WorktreeFacts): string =>
    facts.flagged
      .map((file) => `${file.path}\u0000${file.differs ? 'differs' : 'same'}`)
      .sort()
      .join('\u0001')
  const paths = (list: readonly string[]): string => [...list].sort().join('\u0001')
  return (
    left.checkout.head === right.checkout.head &&
    (left.checkout.branch ?? '') === (right.checkout.branch ?? '') &&
    left.statusComplete === right.statusComplete &&
    changed(left) === changed(right) &&
    left.flaggedComplete === right.flaggedComplete &&
    flagged(left) === flagged(right) &&
    left.ignoredComplete === right.ignoredComplete &&
    paths(left.ignored ?? []) === paths(right.ignored ?? []) &&
    left.submodulePopulated === right.submodulePopulated &&
    left.nestedComplete === right.nestedComplete &&
    paths(left.nestedCheckouts) === paths(right.nestedCheckouts) &&
    paths(left.contains) === paths(right.contains)
  )
}

/**
 * Re-read one worktree only, without waiting for unrelated checkouts: Git
 * registration, the candidate's own safety facts, and containment of every
 * other registered checkout. Returns undefined only when the path is no longer
 * a registered worktree; a registration that changed during the read is
 * returned with `changedReason` and unproven ancestry.
 */
export async function readCandidateWorktree(
  workspace: string,
  wantedPath: string,
  options: GitOptions = {},
  signal?: AbortSignal,
  expectedCommonDir?: string,
): Promise<CandidateRead | undefined> {
  const resolved = optionsWithDefaults(options)
  const identity = await resolveRepositoryIdentity(workspace, options)
  const initialCommonId = await fileIdentity(identity.commonDir)
  const before = await listCheckouts(workspace, options)
  const beforePaths = await Promise.all(before.map(async (entry) => canonical(entry.path)))
  const entry = before.find(
    (_entry, index) => beforePaths[index] !== undefined && samePath(beforePaths[index], wantedPath),
  )
  if (entry === undefined) return undefined
  const facts = await readWorktree(entry, identity, options, signal)
  // Re-list registrations *after* the facts read: a child registered during
  // that read must invalidate containment, and a changed head invalidates the
  // facts we just collected.
  const after = await listCheckouts(workspace, options)
  const afterPaths = await Promise.all(after.map(async (checkout) => canonical(checkout.path)))
  const current = afterPaths.findIndex((path) => path !== undefined && samePath(path, wantedPath))
  if (current === -1) return undefined
  const afterEntry = after[current] as CheckoutEntry
  const own = afterPaths[current] as string
  const contains = afterPaths.filter(
    (other, otherIndex) =>
      otherIndex !== current && other !== undefined && isCanonicalInside(own, other),
  )
  // The final registration owns the lock state: a lock that appeared during
  // the facts read must still protect the checkout.
  let freshFacts: WorktreeFacts = { ...facts, checkout: afterEntry, contains }
  const changedReason = registrationChange(facts.checkout, afterEntry)
  if (changedReason !== undefined) {
    // The facts describe another head; the caller keeps the row and names why.
    return { identity, facts: withoutAncestry(freshFacts), changedReason }
  }
  // Reapply the base rule against the final primary registration: a primary
  // that detached during the read no longer selects the same base.
  const primaryIndex = afterPaths.findIndex(
    (path) => path !== undefined && samePath(path, identity.primary),
  )
  const primaryEntry = primaryIndex === -1 ? undefined : (after[primaryIndex] as CheckoutEntry)
  const finalBase =
    primaryEntry === undefined
      ? {}
      : await selectBase(resolved, identity.primary, primaryEntry.branch)
  const finalIdentity: RepositoryIdentity = {
    primary: identity.primary,
    commonDir: identity.commonDir,
    bare: identity.bare,
    ...(finalBase.base === undefined ? {} : { base: finalBase.base }),
    ...(finalBase.baseCommit === undefined ? {} : { baseCommit: finalBase.baseCommit }),
  }
  const baseChanged =
    finalBase.base !== identity.base || finalBase.baseCommit !== identity.baseCommit
  if (baseChanged) {
    // The ancestry was measured against a base that has since changed, so it
    // cannot prove the candidate merged; drop it to unknown.
    freshFacts = withoutAncestry(freshFacts)
  }
  // The registration and base reads above are the last shared reads before a
  // removal. Re-read the candidate and refuse if any safety fact moved during
  // them; the sweep and the direct route both treat changedReason as "keep".
  const verify = await readWorktree(afterEntry, finalIdentity, options, signal)
  const verified: WorktreeFacts = { ...verify, contains }
  if (!sameSafetySnapshot(freshFacts, verified)) {
    return {
      identity: finalIdentity,
      facts: verified,
      changedReason: 'the checkout changed during the final verification',
    }
  }
  // The full verification is expensive. Re-read the registration and base
  // after it so a detach, head move, or base-ref loss during that scan cannot
  // reuse the saved values; also bind the result to the expected repository.
  const last = await listCheckouts(workspace, options)
  const lastPaths = await Promise.all(last.map(async (checkout) => canonical(checkout.path)))
  const lastIndex = lastPaths.findIndex((path) => path !== undefined && samePath(path, wantedPath))
  if (lastIndex === -1) return undefined
  const lastEntry = last[lastIndex] as CheckoutEntry
  const lastRepository = await resolveRepositoryIdentity(workspace, options, last)
  const lastCommonId = await fileIdentity(lastRepository.commonDir)
  const lastIdentity: RepositoryIdentity = {
    primary: lastRepository.primary,
    commonDir: lastRepository.commonDir,
    bare: lastRepository.bare,
    ...(lastRepository.base === undefined ? {} : { base: lastRepository.base }),
    ...(lastRepository.baseCommit === undefined ? {} : { baseCommit: lastRepository.baseCommit }),
  }
  const lastOwn = lastPaths[lastIndex] as string
  const lastContains = lastPaths.filter(
    (other, otherIndex) =>
      otherIndex !== lastIndex && other !== undefined && isCanonicalInside(lastOwn, other),
  )
  const lastFacts: WorktreeFacts = {
    ...verified,
    checkout: lastEntry,
    contains: lastContains,
  }
  const identityLost =
    initialCommonId === undefined || lastCommonId === undefined || lastCommonId !== initialCommonId
  const registrationMoved =
    registrationChange(afterEntry, lastEntry) !== undefined ||
    lastRepository.base !== finalBase.base ||
    lastRepository.baseCommit !== finalBase.baseCommit ||
    lastRepository.commonDir !== identity.commonDir ||
    lastContains.join('\u0000') !== contains.join('\u0000') ||
    identityLost
  if (
    registrationMoved ||
    (expectedCommonDir !== undefined && lastRepository.commonDir !== expectedCommonDir)
  ) {
    return {
      identity: lastIdentity,
      facts: withoutAncestry(lastFacts),
      changedReason:
        expectedCommonDir !== undefined && lastRepository.commonDir !== expectedCommonDir
          ? 'the repository identity changed during the final verification'
          : 'the checkout changed during the final verification',
    }
  }
  return {
    identity: lastIdentity,
    facts:
      baseChanged || lastRepository.base !== finalBase.base
        ? withoutAncestry(lastFacts)
        : lastFacts,
  }
}
