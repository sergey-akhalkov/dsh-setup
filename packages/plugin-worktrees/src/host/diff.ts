import { lstat, open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import {
  type ChangedFile,
  type GitOptions,
  isCanonicalInside,
  readGitText,
  type WorktreeFacts,
} from './git.js'

/**
 * Bounded, read-only change review for one linked checkout.
 *
 * Two views are produced: the commits outside the base branch and the
 * working-tree changes. Every Git invocation has a fixed argument list and a
 * byte cap; the merged output is capped at 256 KiB, 2000 lines, and 50 files
 * per view, and a capped read is marked truncated rather than silently cut.
 * Files are only read through a path that canonicalizes inside the checkout.
 */

/** Hard output caps for one review response. */
export const DIFF_MAX_BYTES = 256 * 1024
export const DIFF_MAX_LINES = 2_000
export const DIFF_MAX_FILES = 50
/** Total changed content the deletion fingerprint may hash; above it force delete is unavailable. */
export const FINGERPRINT_MAX_INPUT_BYTES = 16 * 1024 * 1024
/** The most commits one review lists. */
export const DIFF_MAX_COMMITS = 200

/** One reviewed file with its bounded unified diff and stats. */
export interface ReviewedFile {
  readonly path: string
  readonly code: string
  readonly untracked: boolean
  /** `null` together with `binary` when Git reports no line stats. */
  readonly additions: number | null
  readonly deletions: number | null
  readonly binary: boolean
  readonly diff: string
  readonly truncated: boolean
  /** The path or its content cannot be read; it is named but not diffed. */
  readonly notReviewable?: string
}

/** One reviewed commit. */
export interface ReviewedCommit {
  readonly hash: string
  readonly subject: string
  readonly at: string | null
}

/** The bounded review of one worktree. */
export interface DiffReview {
  readonly commits: readonly ReviewedCommit[]
  readonly commitsComplete: boolean
  readonly commitFiles: readonly ReviewedFile[]
  readonly workingFiles: readonly ReviewedFile[]
  readonly truncated: boolean
  readonly truncatedReason?: string
}

/** Cut bytes to at most `max` without ending inside a UTF-8 sequence. */
function cutUtf8(bytes: Buffer, max: number): Buffer {
  let end = Math.min(max, bytes.length)
  while (end > 0) {
    const slice = bytes.subarray(0, end)
    if (Buffer.from(slice.toString('utf8'), 'utf8').equals(slice)) return slice
    end -= 1
  }
  return Buffer.alloc(0)
}

/** Stops the merged output at the fixed caps. */
class ReviewBudget {
  private bytes = 0
  private lines = 0
  private files = 0
  private readonly reasons = new Set<string>()

  /** Reserve one file slot across both views; false once the shared cap is reached. */
  addFile(): boolean {
    if (this.files >= DIFF_MAX_FILES) {
      this.reasons.add(`more than ${String(DIFF_MAX_FILES)} files; the list is truncated`)
      return false
    }
    this.files += 1
    return true
  }

  /** Mark the response truncated with a reason. */
  mark(reason: string): void {
    this.reasons.add(reason)
  }

  /** Cut one diff to the remaining byte and line budget. */
  take(text: string): { diff: string; truncated: boolean } {
    if (text === '') return { diff: '', truncated: false }
    const remainingBytes = DIFF_MAX_BYTES - this.bytes
    const remainingLines = DIFF_MAX_LINES - this.lines
    if (remainingBytes <= 0 || remainingLines <= 0) {
      this.mark(`more than ${String(DIFF_MAX_BYTES)} bytes or ${String(DIFF_MAX_LINES)} diff lines`)
      return { diff: '', truncated: true }
    }
    let cut = text
    let truncated = false
    const lines = cut.split('\n')
    if (lines.length > remainingLines) {
      cut = lines.slice(0, remainingLines).join('\n')
      truncated = true
      this.mark(`more than ${String(DIFF_MAX_LINES)} diff lines`)
    }
    if (Buffer.byteLength(cut) > remainingBytes) {
      // Trim at a complete character boundary: a byte slice inside a multibyte
      // character decodes to U+FFFD and would exceed the transmitted cap.
      cut = cutUtf8(Buffer.from(cut), remainingBytes).toString('utf8')
      truncated = true
      this.mark(`more than ${String(DIFF_MAX_BYTES)} bytes of diff`)
    }
    this.bytes += Buffer.byteLength(cut)
    this.lines += cut === '' ? 0 : cut.split('\n').length
    return { diff: cut, truncated }
  }

  get truncated(): boolean {
    return this.reasons.size > 0
  }

  get reason(): string | undefined {
    return this.reasons.size === 0 ? undefined : [...this.reasons].join('; ')
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Relative-path comparison on this host's case rules (never resolve against cwd). */
function sameRelative(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

/** A status code with the leading worktree column dropped. */
function statusCode(code: string): string {
  const trimmed = code.trim()
  return trimmed === '' ? 'M' : trimmed.slice(0, 1)
}

/** Whether a path is a Git submodule checkout reported by the inventory. */
function isSubmodulePath(facts: WorktreeFacts, path: string): boolean {
  return facts.submoduleCheckouts.some((entry) => sameRelative(entry, path))
}

/** Why a working path cannot be diffed, or undefined when it can. */
function unreadableReason(facts: WorktreeFacts, file: ChangedFile): string | undefined {
  if (file.path.endsWith('/')) return 'the directory was not inventoried'
  if (isSubmodulePath(facts, file.path)) {
    return 'the path is a populated submodule; its content is not part of the status'
  }
  return undefined
}

/** Read at most `limit` bytes of a text file; binary NUL bytes are reported. */
async function readTextFile(
  path: string,
  limit: number,
): Promise<{ text: string; truncated: boolean; binary: boolean } | undefined> {
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(path, 'r')
  } catch {
    return undefined
  }
  try {
    const buffer = Buffer.alloc(limit + 1)
    let total = 0
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total)
      if (bytesRead === 0) break
      total += bytesRead
    }
    const truncated = total > limit
    const content = buffer.subarray(0, Math.min(total, limit))
    return {
      text: content.toString('utf8'),
      truncated,
      binary: content.includes(0),
    }
  } finally {
    await handle.close()
  }
}

/**
 * Read one working-tree file's content through a canonicalized path. An
 * intermediate symlink or junction that resolves outside the checkout is
 * refused instead of read.
 */
async function readInsideCheckout(
  root: string,
  relative: string,
  limit: number,
): Promise<
  | {
      readonly kind: 'text'
      readonly text: string
      readonly truncated: boolean
      readonly binary: boolean
    }
  | { readonly kind: 'external' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'unreadable'; readonly reason: string }
> {
  let target: string
  let canonicalRoot: string
  try {
    canonicalRoot = await realpath(root)
    target = await realpath(join(root, relative))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' }
    return { kind: 'unreadable', reason: errorText(error) }
  }
  if (target !== canonicalRoot && !isCanonicalInside(canonicalRoot, target)) {
    return { kind: 'external' }
  }
  let stats: Awaited<ReturnType<typeof lstat>>
  try {
    stats = await lstat(target)
  } catch (error) {
    return { kind: 'unreadable', reason: errorText(error) }
  }
  if (!stats.isFile()) return { kind: 'unreadable', reason: 'the path is not a regular file' }
  const read = await readTextFile(target, limit)
  if (read === undefined) return { kind: 'unreadable', reason: 'the file could not be read' }
  return { kind: 'text', ...read }
}

/** Render one untracked file as an added unified diff. */
function addedDiff(path: string, text: string, truncated: boolean): string {
  const lines = text.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  const body = lines.map((line) => `+${line}`).join('\n')
  return [
    `diff --git a/${path} b/${path}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${path}`,
    `@@ -0,0 +1,${String(lines.length)} @@`,
    body,
    truncated ? '... (content truncated)' : '',
  ]
    .filter((line) => line !== '')
    .join('\n')
}

/** One tracked path's line stats from a numstat map. */
interface FileStats {
  readonly additions: number | null
  readonly deletions: number | null
  readonly binary: boolean
}

const NO_STATS: FileStats = { additions: null, deletions: null, binary: false }

/** Parse `git diff --numstat -z` into a path -> stats map. */
function parseNumstat(text: string): Map<string, FileStats> {
  const stats = new Map<string, FileStats>()
  for (const record of text.split('\u0000')) {
    if (record === '') continue
    const [added = '', deleted = '', ...rest] = record.split('\t')
    const path = rest.join('\t')
    if (path === '') continue
    const binary = added === '-' || deleted === '-'
    stats.set(path, {
      additions: binary ? null : Number.parseInt(added, 10) || 0,
      deletions: binary ? null : Number.parseInt(deleted, 10) || 0,
      binary,
    })
  }
  return stats
}

/** Read the numstat map for one diff side over every changed file. */
async function numstat(
  cwd: string,
  args: readonly string[],
  git: GitOptions,
): Promise<Map<string, FileStats>> {
  try {
    const { text } = await readGitText(
      [
        '--literal-pathspecs',
        'diff',
        '--numstat',
        '-z',
        '--no-renames',
        '--no-ext-diff',
        '--no-textconv',
        ...args,
      ],
      cwd,
      git,
      1024 * 1024,
    )
    return parseNumstat(text)
  } catch {
    return new Map()
  }
}

/** Read one tracked file's raw diff for the given diff side. */
async function trackedDiffRaw(
  cwd: string,
  args: readonly string[],
  path: string,
  git: GitOptions,
): Promise<{ diff: string; truncated: boolean; unavailable?: string }> {
  try {
    const result = await readGitText(
      [
        '--literal-pathspecs',
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--unified=3',
        '--no-renames',
        ...args,
        '--',
        path,
      ],
      cwd,
      git,
      DIFF_MAX_BYTES + 1,
    )
    return { diff: result.text, truncated: result.truncated }
  } catch (error) {
    return { diff: '', truncated: false, unavailable: errorText(error) }
  }
}

/** The commit rows and their bounded diffs. */
async function reviewCommits(
  facts: WorktreeFacts,
  baseCommit: string | undefined,
  git: GitOptions,
  budget: ReviewBudget,
): Promise<{
  commits: ReviewedCommit[]
  complete: boolean
  files: ReviewedFile[]
}> {
  if (baseCommit === undefined) {
    return { commits: [], complete: false, files: [] }
  }
  const cwd = facts.checkout.path
  const head = facts.checkout.head
  const range = `${baseCommit}..${head}`
  // The commit list is independent of merge-base: unrelated histories still
  // have commits outside the base that the owner must see before deleting.
  let commits: ReviewedCommit[] = []
  let complete = false
  try {
    const { text, truncated } = await readGitText(
      ['log', '--format=%H%x09%cI%x09%s', `--max-count=${String(DIFF_MAX_COMMITS + 1)}`, range],
      cwd,
      git,
      256 * 1024,
    )
    const rows = text
      .split('\n')
      .map((line) => line.trimEnd())
      .filter((line) => line !== '')
      .map((line) => {
        const [hash = '', at = '', ...subject] = line.split('\t')
        return { hash, at: at === '' ? null : at, subject: subject.join('\t') }
      })
    complete = !truncated && rows.length <= DIFF_MAX_COMMITS
    commits = rows.slice(0, DIFF_MAX_COMMITS)
    if (!complete)
      budget.mark(`more than ${String(DIFF_MAX_COMMITS)} commits; the list is truncated`)
  } catch (error) {
    budget.mark(`the commits could not be listed: ${errorText(error)}`)
    return { commits: [], complete: false, files: [] }
  }
  // File changes are measured from the merge base, not the base tip: a branch
  // behind the base has no changes of its own even though `base..head` is empty.
  // An unrelated history has no merge base; the commits above stay readable,
  // only the file comparison is unavailable.
  let diffBase = baseCommit
  try {
    const { text } = await readGitText(['merge-base', baseCommit, head], cwd, git, 4096)
    const resolved = text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '')
    if (resolved === undefined) throw new Error('git reported no merge base')
    diffBase = resolved
  } catch (error) {
    budget.mark(`the merge base could not be read: ${errorText(error)}`)
    return { commits, complete, files: [] }
  }
  const diffRange = `${diffBase}..${head}`

  let statuses = new Map<string, string>()
  try {
    const { text } = await readGitText(
      [
        '--literal-pathspecs',
        'diff',
        '--name-status',
        '-z',
        '--no-renames',
        '--no-ext-diff',
        '--no-textconv',
        diffRange,
      ],
      cwd,
      git,
      256 * 1024,
    )
    const tokens = text.split('\u0000').filter((token) => token !== '')
    for (let index = 0; index + 1 < tokens.length; index += 2) {
      statuses.set(tokens[index + 1] as string, tokens[index] ?? 'M')
    }
  } catch {
    statuses = new Map()
  }
  const stats = await numstat(cwd, [diffRange], git)
  const files: ReviewedFile[] = []
  for (const [path, fileStats] of stats) {
    if (!budget.addFile()) break
    const code = statusCode(statuses.get(path) ?? 'M')
    if (fileStats.binary) {
      files.push({
        path,
        code,
        untracked: false,
        additions: null,
        deletions: null,
        binary: true,
        diff: '',
        truncated: false,
      })
      continue
    }
    const result = await trackedDiffRaw(cwd, [diffRange], path, git)
    const cut = budget.take(result.diff)
    if (result.truncated) budget.mark(`the diff for "${path}" was truncated`)
    files.push({
      path,
      code,
      untracked: false,
      additions: fileStats.additions,
      deletions: fileStats.deletions,
      binary: false,
      diff: cut.diff,
      truncated: cut.truncated || result.truncated,
      ...(result.unavailable === undefined ? {} : { notReviewable: result.unavailable }),
    })
  }
  return { commits, complete, files }
}

/** The working-tree rows and their staged plus unstaged diffs. */
async function reviewWorkingTree(
  facts: WorktreeFacts,
  git: GitOptions,
  budget: ReviewBudget,
): Promise<ReviewedFile[]> {
  const cwd = facts.checkout.path
  const all = new Map<string, ChangedFile>()
  for (const file of facts.changed) all.set(file.path, file)
  // A flagged file that differs is hidden from Git status but is still lost.
  for (const flagged of facts.flagged) {
    if (!flagged.differs || all.has(flagged.path)) continue
    all.set(flagged.path, { path: flagged.path, code: 'M', untracked: false })
  }
  const unstaged = await numstat(cwd, [], git)
  const staged = await numstat(cwd, ['--cached'], git)
  const files: ReviewedFile[] = []
  for (const file of all.values()) {
    if (!budget.addFile()) break
    const flagged = facts.flagged.find(
      (entry) => entry.differs && sameRelative(entry.path, file.path),
    )
    if (flagged !== undefined) {
      files.push({
        path: file.path,
        code: 'M',
        untracked: false,
        additions: null,
        deletions: null,
        binary: false,
        diff: '',
        truncated: false,
        notReviewable:
          'the file is marked assume-unchanged and its content cannot be verified against the index',
      })
      continue
    }
    const unreadable = unreadableReason(facts, file)
    if (unreadable !== undefined) {
      files.push({
        path: file.path,
        code: statusCode(file.code),
        untracked: file.untracked,
        additions: null,
        deletions: null,
        binary: false,
        diff: '',
        truncated: false,
        notReviewable: unreadable,
      })
      continue
    }
    if (file.untracked) {
      const read = await readInsideCheckout(cwd, file.path, DIFF_MAX_BYTES)
      if (read.kind === 'external') {
        files.push({
          path: file.path,
          code: 'A',
          untracked: true,
          additions: null,
          deletions: null,
          binary: false,
          diff: '',
          truncated: false,
          notReviewable: 'the path resolves outside the checkout through a symlink or junction',
        })
        continue
      }
      if (read.kind !== 'text') {
        files.push({
          path: file.path,
          code: 'A',
          untracked: true,
          additions: null,
          deletions: null,
          binary: false,
          diff: '',
          truncated: false,
          notReviewable: read.kind === 'missing' ? 'the file disappeared' : read.reason,
        })
        continue
      }
      if (read.binary) {
        files.push({
          path: file.path,
          code: 'A',
          untracked: true,
          additions: null,
          deletions: null,
          binary: true,
          diff: '',
          truncated: false,
        })
        continue
      }
      const contentLines = read.text.split('\n')
      if (contentLines.length > 0 && contentLines[contentLines.length - 1] === '')
        contentLines.pop()
      const cut = budget.take(addedDiff(file.path, read.text, read.truncated))
      files.push({
        path: file.path,
        code: 'A',
        untracked: true,
        additions: read.truncated ? null : contentLines.length,
        deletions: 0,
        binary: false,
        diff: cut.diff,
        truncated: cut.truncated || read.truncated,
      })
      continue
    }
    const stagedStats = staged.get(file.path) ?? NO_STATS
    const unstagedStats = unstaged.get(file.path) ?? NO_STATS
    const binary = stagedStats.binary || unstagedStats.binary
    if (binary) {
      files.push({
        path: file.path,
        code: statusCode(file.code),
        untracked: false,
        additions: null,
        deletions: null,
        binary: true,
        diff: '',
        truncated: false,
      })
      continue
    }
    const stagedDiff = await trackedDiffRaw(cwd, ['--cached'], file.path, git)
    const unstagedDiff = await trackedDiffRaw(cwd, [], file.path, git)
    const unavailable = stagedDiff.unavailable ?? unstagedDiff.unavailable
    const parts: string[] = []
    if (stagedDiff.diff !== '') parts.push(`staged:\n${stagedDiff.diff}`)
    if (unstagedDiff.diff !== '') parts.push(`unstaged:\n${unstagedDiff.diff}`)
    // The labels and separators are part of the response, so they are charged
    // against the same byte/line budget as the diff bodies.
    const cut = budget.take(parts.join('\n'))
    if (stagedDiff.truncated || unstagedDiff.truncated) {
      budget.mark(`the diff for "${file.path}" was truncated`)
    }
    const hasStats = staged.has(file.path) || unstaged.has(file.path)
    files.push({
      path: file.path,
      code: statusCode(file.code),
      untracked: false,
      additions: hasStats ? (stagedStats.additions ?? 0) + (unstagedStats.additions ?? 0) : null,
      deletions: hasStats ? (stagedStats.deletions ?? 0) + (unstagedStats.deletions ?? 0) : null,
      binary: false,
      diff: cut.diff,
      truncated: cut.truncated || stagedDiff.truncated || unstagedDiff.truncated,
      ...(unavailable === undefined ? {} : { notReviewable: unavailable }),
    })
  }
  return files
}

/** Read the bounded review of one linked checkout. Never writes to it. */
export async function readDiffReview(
  facts: WorktreeFacts,
  baseCommit: string | undefined,
  git: GitOptions = {},
): Promise<DiffReview> {
  const budget = new ReviewBudget()
  const commits = await reviewCommits(facts, baseCommit, git, budget)
  const workingFiles = await reviewWorkingTree(facts, git, budget)
  const reason = budget.reason
  return {
    commits: commits.commits,
    commitsComplete: commits.complete,
    commitFiles: commits.files,
    workingFiles,
    truncated: budget.truncated,
    ...(reason === undefined ? {} : { truncatedReason: reason }),
  }
}
