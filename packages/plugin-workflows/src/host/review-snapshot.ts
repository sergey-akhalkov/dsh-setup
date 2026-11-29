import { createHash } from 'node:crypto'
import { type Dirent, existsSync } from 'node:fs'
import {
  appendFile,
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { specDigest } from './evidence.js'
import { type GitRunner, repositoryRoot } from './git.js'

/**
 * The frozen task-review snapshot: a disposable worktree built from the exact
 * review input set, its lease, and the stale-snapshot sweep.
 */

export const SNAPSHOT_DIR = '.dsh/workflows/snapshots'
export const SCRATCH_DIR = '.dsh/workflows/scratch'
const SNAPSHOT_LEASE_MS = 5 * 60_000
const SNAPSHOT_REFRESH_MS = 30_000
const SNAPSHOT_SWEEP_MS = 10 * 60_000
const SNAPSHOT_NO_LEASE_GRACE_MS = 10 * 60_000

/** Durable copy of the Codex thread map; the snapshot checkout itself is disposable. */
const REVIEW_THREADS_STATE = '.dsh/workflows/review-threads.json'
const CODEX_THREADS_STATE = '.dsh/delegation/codex-review-threads.json'

export interface ReviewThreadEntry {
  readonly key: string
  readonly [name: string]: unknown
}

function parseReviewThreads(raw: string): ReviewThreadEntry[] {
  try {
    const parsed = JSON.parse(raw) as { threads?: unknown }
    if (!Array.isArray(parsed.threads)) return []
    return parsed.threads.filter(
      (entry): entry is ReviewThreadEntry =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as { key?: unknown }).key === 'string',
    )
  } catch {
    return []
  }
}

async function readThreadEntries(path: string): Promise<ReviewThreadEntry[]> {
  try {
    return parseReviewThreads(await readFile(path, 'utf8'))
  } catch {
    return []
  }
}

/**
 * Read for a rewrite: undefined only on a real I/O error, [] when the map is
 * missing. A transient failure must skip the write, never erase other units.
 */
async function readThreadEntriesForWrite(path: string): Promise<ReviewThreadEntry[] | undefined> {
  try {
    return parseReviewThreads(await readFile(path, 'utf8'))
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? [] : undefined
  }
}

/** One unit's durable settlement sequence; a map without one predates the guard. */
function sequenceOf(entries: readonly ReviewThreadEntry[], key: string): number {
  const entry = entries.find((candidate) => candidate.key === key)
  const value = entry?.sequence
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

/** The unit's durable settlement sequence, read from the durable map. */
export async function readReviewThreadSequence(workspace: string, key: string): Promise<number> {
  const entries = await readThreadEntries(resolve(workspace, REVIEW_THREADS_STATE))
  return sequenceOf(entries, key)
}

/**
 * The unit's durable settlement sequence for a write. A missing map is the zero
 * baseline; a transient read fault leaves the baseline unprovable, so the caller
 * must defer instead of writing a false zero.
 */
export async function readReviewThreadSequenceStrict(
  workspace: string,
  key: string,
): Promise<number | undefined> {
  const entries = await readThreadEntriesForWrite(resolve(workspace, REVIEW_THREADS_STATE))
  return entries === undefined ? undefined : sequenceOf(entries, key)
}

/**
 * The durable sequence only when the entry records this attempt's settlement
 * token. A rejected merge from a stale checkout must never advance a retry onto
 * another attempt's sequence.
 */
export async function reviewThreadSettlementSequence(
  workspace: string,
  key: string,
  settlement: string,
): Promise<number | undefined> {
  const entries = await readThreadEntriesForWrite(resolve(workspace, REVIEW_THREADS_STATE))
  if (entries === undefined) return undefined
  const entry = entries.find((candidate) => candidate.key === key)
  if (entry === undefined) return undefined
  const applied = new Set<string>(
    Array.isArray(entry.settlements)
      ? entry.settlements.filter((value): value is string => typeof value === 'string')
      : [],
  )
  if (typeof entry.settlement === 'string') applied.add(entry.settlement)
  return applied.has(settlement) ? sequenceOf(entries, key) : undefined
}

/** One unit's thread entry read strictly: a read fault defers a cleanup. */
async function readReviewThreadEntryForWrite(
  cwd: string,
  key: string,
): Promise<ReviewThreadEntry | undefined | 'unreadable'> {
  const entries = await readThreadEntriesForWrite(join(cwd, CODEX_THREADS_STATE))
  if (entries === undefined) return 'unreadable'
  return entries.find((entry) => entry.key === key)
}

/** One unit's thread entry in a checkout's provider map, or in the live worktree. */
export async function readReviewThreadEntry(
  cwd: string,
  key: string,
): Promise<ReviewThreadEntry | undefined> {
  const entries = await readThreadEntries(join(cwd, CODEX_THREADS_STATE))
  return entries.find((entry) => entry.key === key)
}

/** One unit's provider thread id, preserved verbatim; undefined when blank. */
function threadIdOfEntry(entry: ReviewThreadEntry | undefined): string | undefined {
  const value = entry?.threadId
  if (typeof value !== 'string' || value.trim() === '') return undefined
  return value
}

/**
 * Merge one unit's thread from the attempt's actual working directory into the
 * durable map. A settlement is identified by `settlement` (the run id and
 * attempt number): replaying that same settlement is a no-op, while a distinct
 * attempt that resumes the same thread id still advances the sequence so a
 * stale checkout cannot overwrite it. Best effort: a missing provider map is a
 * no-op and a write fault never throws.
 */
export async function mergeReviewThread(
  workspace: string,
  key: string,
  reviewCwd: string,
  sequence: number,
  settlement?: string,
): Promise<number | undefined> {
  let incoming: ReviewThreadEntry | undefined
  try {
    incoming = await readReviewThreadEntry(reviewCwd, key)
  } catch {
    return undefined
  }
  const threadId = threadIdOfEntry(incoming)
  if (incoming === undefined || threadId === undefined) return undefined
  const path = resolve(workspace, REVIEW_THREADS_STATE)
  let committed: number | undefined
  await withPathLock(threadStateChains, path, async () => {
    const prior = await readThreadEntriesForWrite(path)
    if (prior === undefined) return
    const existing = prior.find((entry) => entry.key === key)
    const durable = sequenceOf(prior, key)
    // A settlement is identified by its attempt token. The supported tokenless
    // form falls back to the thread id and preparation sequence, which makes an
    // immediate replay a no-op. A preparation sequence below the durable one is
    // stale and can never replace a newer settlement.
    const identity = settlement ?? `tokenless:${threadId}:${String(sequence)}`
    const applied = new Set<string>(
      Array.isArray(existing?.settlements)
        ? existing.settlements.filter((value): value is string => typeof value === 'string')
        : [],
    )
    if (typeof existing?.settlement === 'string') applied.add(existing.settlement)
    if (applied.has(identity)) {
      // This attempt's settlement already applied; the caller carries the
      // committed baseline into a retry.
      committed = durable
      return
    }
    // A preparation below the durable sequence is another attempt's newer
    // settlement: report no baseline so a retry cannot adopt that sequence and
    // replace the newer thread with this checkout's stale one.
    if (sequence < durable) return
    applied.add(identity)
    const merged = new Map(prior.map((entry) => [entry.key, entry]))
    const nextSequence = Math.max(durable, sequence) + 1
    merged.set(key, {
      ...incoming,
      threadId,
      settlements: [...applied].slice(-8),
      ...(settlement === undefined ? {} : { settlement }),
      sequence: nextSequence,
    })
    await writeJsonAtomic(path, { version: 1, threads: [...merged.values()] })
    // A retry reuses this checkout: its lease baseline must advance with the
    // settlement, or cleanup would treat the retry's newer thread as stale.
    await syncSnapshotLeaseSequence(workspace, key, nextSequence, reviewCwd)
    committed = nextSequence
  })
  return committed
}

/**
 * Move one unit's snapshot lease baseline to the durable settlement sequence a
 * merge just established, keeping its key, owner, and renewing expiry. Only the
 * merge from the checkout the lease owns advances it: a live-fallback settlement
 * must not make a stale leftover checkout look current.
 */
export async function syncSnapshotLeaseSequence(
  cwd: string,
  key: string,
  sequence: number,
  reviewCwd?: string,
): Promise<void> {
  const name = reviewSnapshotName(key)
  const state = snapshotLeases.get(snapshotKey(cwd, name))
  if (state === undefined) return
  if (reviewCwd !== undefined && resolve(reviewCwd) !== state.worktree) return
  state.sequence = sequence
  state.writes = state.writes
    .then(() => writeSnapshotLease(cwd, name, state.key, state.owner, sequence))
    .catch(() => undefined)
  await state.writes
}

/**
 * Save one unit's Codex thread entry from the checkout before it is removed, so
 * the next round at the same stable path resumes the thread instead of starting
 * a fresh one. Concurrent lanes settle at once: the read-modify-write of the
 * shared map is serialized, and only this unit's key is merged so a snapshot
 * built before another lane's replacement cannot overwrite its newer thread.
 * A checkout is merged only when no newer settlement has advanced the unit's
 * durable sequence; the newest thread created just before a crash still survives.
 * A transient map fault returns `retry`, so cleanup keeps the checkout for a
 * later sweep instead of deleting the only recoverable thread.
 */
async function preserveReviewThreads(
  cwd: string,
  worktree: string,
  unitKey?: string,
  leaseSequence?: number,
): Promise<'merged' | 'nothing' | 'retry'> {
  // Without an owning unit key no entry may be merged: sweeping one lane's stale
  // checkout must never overwrite another lane's newer thread.
  if (unitKey === undefined) return 'nothing'
  const incoming = await readReviewThreadEntryForWrite(worktree, unitKey)
  if (incoming === 'unreadable') return 'retry'
  const incomingId = threadIdOfEntry(incoming)
  if (incoming === undefined || incomingId === undefined) return 'nothing'
  const path = resolve(cwd, REVIEW_THREADS_STATE)
  return withPathLock(threadStateChains, path, async () => {
    const prior = await readThreadEntriesForWrite(path)
    if (prior === undefined) return 'retry'
    const durable = sequenceOf(prior, unitKey)
    // A legacy lease has no recorded sequence: it predates the guard, so its
    // baseline is zero and a newer settlement still fences it out.
    const baseline = leaseSequence ?? 0
    if (baseline < durable) return 'nothing'
    // Cleanup after the settlement already merged this same thread: no replay
    // write and no sequence change.
    if (threadIdOfEntry(prior.find((entry) => entry.key === unitKey)) === incomingId)
      return 'nothing'
    const merged = new Map(prior.map((entry) => [entry.key, entry]))
    merged.set(unitKey, {
      ...incoming,
      threadId: incomingId,
      sequence: Math.max(durable, baseline) + 1,
    })
    try {
      await writeJsonAtomic(path, { version: 1, threads: [...merged.values()] })
    } catch {
      return 'retry'
    }
    return 'merged'
  })
}

/** One serialized chain per durable thread map: concurrent settlements never lose an entry. */
const threadStateChains = new Map<string, Promise<void>>()

/** One serialized chain per stable snapshot path: a cleanup and a rebuild never interleave. */
const snapshotChains = new Map<string, Promise<void>>()

/** One serialized chain per locked path; a rejected step never poisons the chain. */
function withPathLock<T>(
  chains: Map<string, Promise<void>>,
  path: string,
  work: () => Promise<T>,
): Promise<T> {
  const prior = chains.get(path) ?? Promise.resolve()
  const next = prior.then(work, work)
  chains.set(
    path,
    next.then(
      () => undefined,
      () => undefined,
    ),
  )
  return next
}

/**
 * Put the selected unit's durable thread into a freshly built checkout before
 * the reviewer starts. Only that unit's entry is copied: the checkout is
 * review input and must not receive another unit's thread handle.
 */
async function restoreReviewThreads(cwd: string, worktree: string, key: string): Promise<void> {
  let state: string
  try {
    state = await readFile(resolve(cwd, REVIEW_THREADS_STATE), 'utf8')
  } catch {
    return
  }
  try {
    const target = join(worktree, CODEX_THREADS_STATE)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(
      target,
      `${JSON.stringify({
        version: 1,
        threads: parseReviewThreads(state).filter((entry) => entry.key === key),
      })}\n`,
      'utf8',
    )
  } catch {
    // A missing restore only costs a fresh thread; it never fails the review.
  }
}

/**
 * Harness state exists at the workspace root and under a nested session's own
 * directory. Every harness/scratch segment is excluded from reviewed inputs and
 * from the frozen change copy: a provider thread map must never be review input
 * or travel into another unit's checkout. The comparison is case-insensitive
 * because Windows treats `.DSH` and `.dsh` as the same directory.
 */
export const containsHarnessState = (path: string): boolean =>
  path.split(/[\\/]/u).some((segment) => {
    const lowered = segment.toLowerCase()
    return lowered === '.dsh' || lowered === '.tmp' || lowered === '.tmp-workspace'
  })

const ignoredForDigest = (path: string): boolean => containsHarnessState(path)

async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${String(process.pid)}.${String(Date.now())}.tmp`
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await rename(temporary, path)
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}

/** One immutable review checkout; the digest binds to `tree`. */
export interface ReviewSnapshot {
  /** Content tree the task digest binds to. */
  readonly tree: string
  /** Snapshot commit checked out in the disposable worktree. */
  readonly commit: string
  /** Disposable worktree the reviewer runs in. */
  readonly worktree: string
  /** Frozen change directory inside the worktree. */
  readonly changeDir: string
  /** Change-artifact digest computed from the frozen copy. */
  readonly specDigest: string
  /** The unit's durable settlement sequence this checkout was prepared at. */
  readonly threadSequence: number
}

interface SnapshotLease {
  stopped: boolean
  writes: Promise<void>
  timer?: NodeJS.Timeout
  /** The durable settlement sequence this checkout is based on; renewed. */
  sequence: number
  key: string
  /** The checkout this lease owns; only that attempt's merge advances it. */
  worktree: string
  owner?: string
}
const snapshotLeases = new Map<string, SnapshotLease>()
const snapshotSweeps = new Map<string, number>()

/**
 * The stable snapshot directory name for one review unit key: a readable
 * prefix plus a short hash, so two units never share a checkout and the name
 * carries no separator or traversal. An unchanged key keeps the same path
 * across rounds, which is what lets the provider resume its review thread. A
 * key that is already one safe path segment (a run id) keeps its old name, so
 * a snapshot an interrupted upgrade left behind stays discardable.
 */
export function reviewSnapshotName(key: string): string {
  if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(key)) return key
  const readable = key
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .slice(0, 40)
    .replace(/^-+|-+$/gu, '')
  const hash = createHash('sha256')
    .update(`workflows-review-snapshot-v1\u0000${key}`)
    .digest('hex')
    .slice(0, 12)
  return `review-${readable === '' ? 'unit' : readable}-${hash}`
}

function snapshotKey(cwd: string, name: string): string {
  return `${resolve(cwd, SNAPSHOT_DIR)}\u0000${name}`
}

function snapshotLeasePath(cwd: string, name: string): string {
  return `${resolve(cwd, SNAPSHOT_DIR, name)}.lease`
}

interface SnapshotLeaseData {
  readonly expiresAt?: number
  readonly owner?: string
  readonly key?: string
  readonly sequence?: number
}

type SnapshotLeaseRead =
  | { readonly state: 'missing' }
  | { readonly state: 'unreadable' }
  | { readonly state: 'ok'; readonly lease: SnapshotLeaseData }

/**
 * Read one lease once. Owner, key, sequence and expiry come from the same read,
 * so a transient failure can never look like an absent owner and let a delayed
 * cleanup delete a successor's checkout.
 */
async function readSnapshotLeaseState(path: string): Promise<SnapshotLeaseRead> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
      ? { state: 'missing' }
      : { state: 'unreadable' }
  }
  try {
    const value = JSON.parse(text) as Record<string, unknown>
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return { state: 'unreadable' }
    }
    return {
      state: 'ok',
      lease: {
        ...(typeof value.expiresAt === 'number' ? { expiresAt: value.expiresAt } : {}),
        ...(typeof value.owner === 'string' ? { owner: value.owner } : {}),
        ...(typeof value.key === 'string' ? { key: value.key } : {}),
        ...(typeof value.sequence === 'number' && Number.isSafeInteger(value.sequence)
          ? { sequence: value.sequence }
          : {}),
      },
    }
  } catch {
    return { state: 'unreadable' }
  }
}

async function writeSnapshotLease(
  cwd: string,
  name: string,
  key?: string,
  owner?: string,
  sequence?: number,
): Promise<void> {
  await writeJsonAtomic(snapshotLeasePath(cwd, name), {
    runId: name,
    ...(key === undefined ? {} : { key }),
    ...(owner === undefined ? {} : { owner }),
    ...(sequence === undefined ? {} : { sequence }),
    expiresAt: Date.now() + SNAPSHOT_LEASE_MS,
  })
}

/** The unit key a lease belongs to; a lease without one owns no thread entry. */
export async function startSnapshotLease(
  cwd: string,
  key: string,
  refreshMs = SNAPSHOT_REFRESH_MS,
  owner?: string,
): Promise<void> {
  await startSnapshotLeaseByName(cwd, reviewSnapshotName(key), key, refreshMs, owner)
}

/** The sequence this lease was prepared at, so the request and lease agree. */
async function startSnapshotLeaseByName(
  cwd: string,
  name: string,
  key: string,
  refreshMs = SNAPSHOT_REFRESH_MS,
  owner?: string,
  sequence?: number,
): Promise<number> {
  // Record the unit's durable settlement sequence at preparation. A settlement
  // that lands later advances the durable sequence and fences this checkout out.
  // An unprovable baseline defers preparation instead of writing a false zero.
  const baseline = sequence ?? (await readReviewThreadSequenceStrict(cwd, key))
  if (baseline === undefined) {
    throw new Error(
      'the durable review-thread map could not be read; the snapshot lease was not started',
    )
  }
  const state: SnapshotLease = {
    stopped: false,
    writes: writeSnapshotLease(cwd, name, key, owner, baseline),
    sequence: baseline,
    key,
    worktree: resolve(cwd, SNAPSHOT_DIR, name),
    ...(owner === undefined ? {} : { owner }),
  }
  const timer = setInterval(() => {
    if (state.stopped) return
    state.writes = state.writes
      .then(() => writeSnapshotLease(cwd, name, state.key, state.owner, state.sequence))
      .catch(() => undefined)
  }, refreshMs)
  timer.unref()
  state.timer = timer
  snapshotLeases.set(snapshotKey(cwd, name), state)
  await state.writes
  return baseline
}

export async function stopSnapshotLease(cwd: string, key: string): Promise<void> {
  await stopSnapshotLeaseByName(cwd, reviewSnapshotName(key))
}

async function stopSnapshotLeaseByName(cwd: string, name: string): Promise<void> {
  const keyOf = snapshotKey(cwd, name)
  const state = snapshotLeases.get(keyOf)
  if (state === undefined) return
  state.stopped = true
  if (state.timer !== undefined) clearInterval(state.timer)
  snapshotLeases.delete(keyOf)
  await state.writes.catch(() => undefined)
}

/** Remove snapshots no live run owns; ownership is the lease, never age. */
export async function sweepReviewSnapshots(
  cwd: string,
  runGit: GitRunner,
  now = Date.now(),
): Promise<void> {
  const dir = resolve(cwd, SNAPSHOT_DIR)
  if (now - (snapshotSweeps.get(dir) ?? 0) < SNAPSHOT_SWEEP_MS) return
  snapshotSweeps.set(dir, now)
  let entries: Dirent<string>[] = []
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    entries = []
  }
  for (const entry of entries) {
    const path = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      const name = entry.name
      const leasePath = snapshotLeasePath(cwd, name)
      const lease = await readSnapshotLeaseState(leasePath)
      // An unreadable lease may carry the only recoverable thread: leave the
      // checkout for a later sweep instead of guessing.
      if (lease.state === 'unreadable') continue
      if (
        lease.state === 'ok' &&
        lease.lease.expiresAt !== undefined &&
        lease.lease.expiresAt > now
      )
        continue
      if (lease.state === 'missing') {
        try {
          if (now - (await stat(path)).mtimeMs <= SNAPSHOT_NO_LEASE_GRACE_MS) continue
        } catch {
          continue
        }
      }
      await withPathLock(snapshotChains, snapshotKey(cwd, name), async () => {
        // The staleness decision above was made before the path lock: a rebuild
        // that installed a fresh lease meanwhile owns the checkout now.
        const fresh = await readSnapshotLeaseState(leasePath)
        if (fresh.state === 'unreadable') return
        if (
          fresh.state === 'ok' &&
          fresh.lease.expiresAt !== undefined &&
          fresh.lease.expiresAt > now
        )
          return
        if (fresh.state === 'missing') {
          try {
            if (now - (await stat(path)).mtimeMs <= SNAPSHOT_NO_LEASE_GRACE_MS) return
          } catch {
            return
          }
        }
        await discardSnapshotUnlocked(
          cwd,
          name,
          fresh.state === 'ok' ? fresh.lease.key : undefined,
          runGit,
          undefined,
          undefined,
          fresh,
        )
      })
      continue
    }
    if (entry.name.endsWith('.tmp') && entry.name.includes('.lease.')) {
      const name = entry.name.slice(0, entry.name.indexOf('.lease.'))
      const lease = await readSnapshotLeaseState(snapshotLeasePath(cwd, name))
      if (lease.state === 'unreadable') continue
      if (
        lease.state === 'ok' &&
        lease.lease.expiresAt !== undefined &&
        lease.lease.expiresAt > now
      )
        continue
      try {
        if (now - (await stat(path)).mtimeMs <= SNAPSHOT_NO_LEASE_GRACE_MS) continue
      } catch {
        continue
      }
      await unlink(path).catch(() => undefined)
      continue
    }
    if (entry.name.endsWith('.lease')) {
      const name = entry.name.slice(0, -'.lease'.length)
      if (existsSync(resolve(dir, name))) continue
      const lease = await readSnapshotLeaseState(path)
      if (lease.state === 'unreadable') continue
      if (
        lease.state === 'ok' &&
        lease.lease.expiresAt !== undefined &&
        lease.lease.expiresAt > now
      )
        continue
      await unlink(path).catch(() => undefined)
    }
  }
  let scratchEntries: Dirent<string>[] = []
  try {
    scratchEntries = await readdir(resolve(cwd, SCRATCH_DIR), { withFileTypes: true })
  } catch {
    scratchEntries = []
  }
  for (const entry of scratchEntries) {
    if (!entry.isFile() || !entry.name.endsWith('.index')) continue
    const name = entry.name.slice(0, -'.index'.length)
    const lease = await readSnapshotLeaseState(snapshotLeasePath(cwd, name))
    if (lease.state === 'unreadable') continue
    if (lease.state === 'ok' && lease.lease.expiresAt !== undefined && lease.lease.expiresAt > now)
      continue
    const path = resolve(cwd, SCRATCH_DIR, entry.name)
    try {
      if (now - (await stat(path)).mtimeMs <= SNAPSHOT_NO_LEASE_GRACE_MS) continue
    } catch {
      continue
    }
    await unlink(path).catch(() => undefined)
  }
  try {
    await runGit(['worktree', 'prune'], cwd)
  } catch {
    // Pruning is best effort.
  }
}

/** Remove one unit's snapshot checkout, its lease, and its scratch index; best effort. */
export async function discardReviewSnapshot(
  cwd: string,
  key: string,
  runGit: GitRunner,
  remove?: (path: string) => Promise<void>,
  owner?: string,
): Promise<void> {
  await discardSnapshotByName(cwd, reviewSnapshotName(key), key, runGit, remove, owner)
}

async function discardSnapshotByName(
  cwd: string,
  name: string,
  unitKey: string | undefined,
  runGit: GitRunner,
  remove?: (path: string) => Promise<void>,
  owner?: string,
): Promise<SnapshotDiscard> {
  return withPathLock(snapshotChains, snapshotKey(cwd, name), () =>
    discardSnapshotUnlocked(cwd, name, unitKey, runGit, remove, owner),
  )
}

type SnapshotDiscard = 'cleared' | 'foreign' | 'deferred'

/**
 * Stop our own renewal when a cleanup defers. The checkout stays for a later
 * sweep, and a successor's lease (a different owner) is never touched.
 */
async function stopOwnedSnapshotLease(cwd: string, name: string, owner?: string): Promise<void> {
  if (owner === undefined) return
  const state = snapshotLeases.get(snapshotKey(cwd, name))
  if (state?.owner !== owner) return
  await stopSnapshotLeaseByName(cwd, name)
}

/** The removal itself; the caller holds the snapshot path lock. */
async function discardSnapshotUnlocked(
  cwd: string,
  name: string,
  unitKey: string | undefined,
  runGit: GitRunner,
  remove: (path: string) => Promise<void> = (path) => rm(path, { recursive: true, force: true }),
  owner?: string,
  leaseRead?: SnapshotLeaseRead,
): Promise<SnapshotDiscard> {
  // One read under the path lock is the only ownership proof: a successor's
  // rebuild cannot slip in between the check and the removal, and a failed read
  // defers instead of looking like an absent owner.
  const lease = leaseRead ?? (await readSnapshotLeaseState(snapshotLeasePath(cwd, name)))
  if (lease.state === 'unreadable') {
    await stopOwnedSnapshotLease(cwd, name, owner)
    return 'deferred'
  }
  // A readable lease that does not name this owner belongs to a successor: the
  // predecessor's delayed cleanup must never delete it.
  if (owner !== undefined && lease.state === 'ok' && lease.lease.owner !== owner) return 'foreign'
  const worktree = resolve(cwd, SNAPSHOT_DIR, name)
  const preserved = await preserveReviewThreads(
    cwd,
    worktree,
    unitKey ?? (lease.state === 'ok' ? lease.lease.key : undefined),
    lease.state === 'ok' ? lease.lease.sequence : undefined,
  )
  if (preserved === 'retry') {
    // The checkout may hold the only copy of a thread: keep it for a later sweep
    // instead of deleting the evidence.
    await stopOwnedSnapshotLease(cwd, name, owner)
    return 'deferred'
  }
  await stopSnapshotLeaseByName(cwd, name)
  try {
    await runGit(['worktree', 'remove', '--force', worktree], cwd)
  } catch {
    // Not a registered worktree, already gone, or not a Git checkout.
  }
  for (const path of [worktree, resolve(cwd, SCRATCH_DIR, `${name}.index`), `${worktree}.lease`]) {
    await remove(path).catch(() => undefined)
  }
  return 'cleared'
}

/**
 * Whether one repository-relative path is inside the unit's owned paths. A
 * directory entry covers its descendants; a trailing `/…` or `*` segment is a
 * simple glob, so a plan can name a package tree.
 */
function ownedPathMatches(path: string, owned: readonly string[]): boolean {
  const escapeRegex = (text: string): string => text.replace(/[.+^${}()|[\]\\]/gu, '\\$&')
  return owned.some((raw) => {
    const pattern = raw.trim().replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
    if (pattern === '') return false
    const regexText = pattern
      .split('/')
      .map((segment) =>
        segment === '**'
          ? '.*'
          : segment
              .split('*')
              .map((part) => escapeRegex(part))
              .join('[^/]*'),
      )
      .join('/')
    return new RegExp(`^${regexText}(?:/.*)?$`, 'u').test(path)
  })
}

/**
 * The git tree hash of the exact review input set: tracked files plus untracked
 * non-ignored files, minus the change directory (frozen separately). Shared by
 * the snapshot and the current-worktree record comparison, so a record binds the
 * content the reviewer read regardless of when the live tree was hashed. An
 * `ownedPaths` list scopes the tree to the change's reviewed surface, so an
 * unrelated commit cannot make a settled unit due again.
 */
async function writeInputTree(
  root: string,
  relChange: string,
  runGit: GitRunner,
  signal: AbortSignal,
  scratch: string,
  ownedPaths?: readonly string[],
): Promise<string> {
  const env = { GIT_INDEX_FILE: scratch }
  const listed = (
    await runGit(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root, signal)
  ).toString('utf8')
  const paths: string[] = []
  for (const path of listed.split('\0')) {
    if (path === '' || ignoredForDigest(path)) continue
    if (path === relChange || path.startsWith(`${relChange}/`)) continue
    if (ownedPaths !== undefined && !ownedPathMatches(path, ownedPaths)) continue
    try {
      await lstat(resolve(root, path))
    } catch {
      // A tracked path deleted from the worktree is what a live review sees.
      continue
    }
    paths.push(path)
  }
  await mkdir(dirname(scratch), { recursive: true })
  if (paths.length > 0) {
    await runGit(
      ['update-index', '--add', '-z', '--stdin'],
      root,
      signal,
      env,
      `${paths.join('\0')}\0`,
    )
  }
  return (await runGit(['write-tree'], root, signal, env)).toString('utf8').trim()
}

/**
 * The current content tree of the reviewed input set. A whole-worktree review
 * record binds this, and the evidence check recomputes it for the live tree, so
 * a record always describes the contents the reviewer read.
 */
export async function reviewInputTree(
  cwd: string,
  change: { readonly dir: string },
  runGit: GitRunner,
  signal: AbortSignal,
): Promise<string> {
  const root = await repositoryRoot(cwd, runGit, signal)
  const relChange = relative(await realpath(root), await realpath(change.dir))
    .split(sep)
    .join('/')
  const scratch = resolve(
    cwd,
    SCRATCH_DIR,
    `current-${String(process.pid)}-${String(Date.now())}.index`,
  )
  try {
    return await writeInputTree(root, relChange, runGit, signal, scratch)
  } finally {
    await unlink(scratch).catch(() => undefined)
  }
}

/**
 * The scoped review tree: only the change's owned paths, hashed from a checkout
 * or the live worktree. The record's `scopeDigest` binds this, so a commit
 * outside the change's surface leaves a settled unit settled.
 */
export async function scopedReviewTree(
  cwd: string,
  changeDir: string,
  ownedPaths: readonly string[],
  runGit: GitRunner,
  signal: AbortSignal,
): Promise<string | undefined> {
  try {
    const root = await repositoryRoot(cwd, runGit, signal)
    const relChange = relative(await realpath(root), await realpath(changeDir))
      .split(sep)
      .join('/')
    const scratch = resolve(
      cwd,
      SCRATCH_DIR,
      `scope-${String(process.pid)}-${String(Date.now())}.index`,
    )
    try {
      return await writeInputTree(root, relChange, runGit, signal, scratch, ownedPaths)
    } finally {
      await unlink(scratch).catch(() => undefined)
    }
  } catch {
    return undefined
  }
}

/** The change-artifact signature; a whole-spec fallback tracks only its reviewed scope. */
export async function specInputs(changeDir: string): Promise<InputSignature> {
  return inputSignature(await realpath(changeDir).catch(() => changeDir), CHANGE_INPUT_EXCLUDES)
} /**
 * Make the harness scratch directory ignored without touching the project's
 * tracked ignore file: when no rule covers `.dsh`, append it once to the
 * repository's local exclude. A fresh project therefore never fails a review on
 * setup, and the owner can still move the rule into .gitignore.
 */
async function ensureScratchIgnored(
  root: string,
  cwd: string,
  runGit: GitRunner,
  signal: AbortSignal,
): Promise<boolean> {
  const ignored = async (): Promise<boolean> => {
    try {
      await runGit(['check-ignore', '-q', '--no-index', '.dsh'], cwd, signal)
      return true
    } catch {
      return false
    }
  }
  if (await ignored()) return true
  try {
    const reported = (await runGit(['rev-parse', '--git-path', 'info/exclude'], root, signal))
      .toString('utf8')
      .trim()
    if (reported === '') return false
    const file = isAbsolute(reported) ? reported : resolve(root, reported)
    const existing = await readFile(file, 'utf8').catch(() => '')
    const listed = existing
      .split(/\r?\n/u)
      .some((line) => line.trim() === '.dsh/' || line.trim() === '.dsh')
    if (!listed) {
      await mkdir(dirname(file), { recursive: true })
      const separator = existing === '' || existing.endsWith('\n') ? '' : '\n'
      await appendFile(file, `${separator}.dsh/\n`, 'utf8')
    }
  } catch {
    return false
  }
  return ignored()
}

/**
 * Copy only the change inputs the artifact digest covers. Harness state is
 * excluded by its path relative to the change root, so a workspace under a
 * scratch-named ancestor still freezes its change; a linked entry is skipped so
 * a junction cannot smuggle another unit's provider map into the checkout.
 */
async function changeCopyFilter(changeDir: string, source: string): Promise<boolean> {
  const rel = relative(changeDir, source)
  if (rel === '') return true
  if (containsHarnessState(rel)) return false
  try {
    return !(await lstat(source)).isSymbolicLink()
  } catch {
    return false
  }
}

/**
 * Build the disposable review snapshot from the exact review input set. The
 * checkout lives at the stable path of `key` (the unit key; a run id also
 * works) and replaces any leftover checkout at that path. Returns undefined
 * when it cannot be built safely; the caller reviews the live worktree with the
 * mutation guard instead and gets the cause through `onUnavailable`.
 */
export async function createReviewSnapshot(
  cwd: string,
  change: { readonly dir: string },
  key: string,
  runGit: GitRunner,
  signal: AbortSignal,
  afterCopy?: () => Promise<void> | void,
  onUnavailable?: (reason: string) => void,
  owner?: string,
): Promise<ReviewSnapshot | undefined> {
  await sweepReviewSnapshots(cwd, runGit)
  const name = reviewSnapshotName(key)
  const root = await repositoryRoot(cwd, runGit, signal)
  let relChange: string
  try {
    relChange = relative(await realpath(root), await realpath(change.dir))
      .split(sep)
      .join('/')
  } catch {
    onUnavailable?.('the repository or change directory path could not be resolved')
    return undefined
  }
  if (
    relChange === '' ||
    relChange === '.' ||
    relChange === '..' ||
    relChange.startsWith('../') ||
    isAbsolute(relChange)
  ) {
    onUnavailable?.('the change directory is outside the repository')
    return undefined
  }
  try {
    await mkdir(resolve(cwd, '.dsh'), { recursive: true })
  } catch {
    onUnavailable?.('the .dsh scratch directory could not be created')
    return undefined
  }
  if (!(await ensureScratchIgnored(root, cwd, runGit, signal))) {
    onUnavailable?.(
      'the .dsh scratch directory could not be Git-ignored (add .dsh/ to .gitignore or .git/info/exclude)',
    )
    return undefined
  }
  try {
    if ((await runGit(['ls-files', '-u'], root, signal)).toString('utf8').trim() !== '') {
      onUnavailable?.('the repository index has unmerged entries')
      return undefined
    }
  } catch {
    onUnavailable?.('the repository index could not be read for unmerged entries')
    return undefined
  }

  const worktree = resolve(cwd, SNAPSHOT_DIR, name)
  const scratch = resolve(cwd, SCRATCH_DIR, `${name}.index`)
  // A key reused across rounds keeps its path: the leftover discard, the
  // checkout, its lease and the change copy are one critical section per path,
  // so a predecessor's delayed cleanup can never delete this rebuild. The
  // rebuild takes the path unconditionally; a cleanup's owner guard runs under
  // the same lock and therefore sees the lease this rebuild writes.
  return withPathLock(snapshotChains, snapshotKey(cwd, name), async () => {
    // A leftover whose baseline cannot be proved may carry a newer unmerged
    // thread: cleanup defers it, and the rebuild must defer with it instead of
    // overwriting a checkout whose evidence is still recoverable.
    const discarded = await discardSnapshotUnlocked(cwd, name, key, runGit)
    if (discarded !== 'cleared') {
      onUnavailable?.(
        'the previous review snapshot could not be cleaned up safely; the rebuild was deferred',
      )
      return undefined
    }
    try {
      await runGit(['worktree', 'prune'], cwd)
    } catch {
      // Pruning is best effort.
    }
    try {
      const tree = await writeInputTree(root, relChange, runGit, signal, scratch)
      await mkdir(dirname(worktree), { recursive: true })
      let parent: string | undefined
      try {
        parent = (await runGit(['rev-parse', '--verify', 'HEAD'], root, signal))
          .toString('utf8')
          .trim()
      } catch {
        parent = undefined
      }
      const commit = (
        await runGit(
          [
            '-c',
            'user.name=dsh-workflows',
            '-c',
            'user.email=workflows@localhost',
            'commit-tree',
            tree,
            ...(parent === undefined ? [] : ['-p', parent]),
            '-m',
            'workflows: reviewed snapshot',
          ],
          root,
          signal,
        )
      )
        .toString('utf8')
        .trim()
      // One verified baseline feeds both the lease and the prepared request; a
      // transient map fault defers instead of recording a false zero.
      const threadSequence = await readReviewThreadSequenceStrict(cwd, key)
      if (threadSequence === undefined) {
        onUnavailable?.('the durable review-thread map could not be read; the rebuild was deferred')
        return undefined
      }
      await startSnapshotLeaseByName(cwd, name, key, undefined, owner, threadSequence)
      await runGit(['worktree', 'add', '--detach', worktree, commit], root, signal)
      await restoreReviewThreads(cwd, worktree, key)
      const frozenChange = resolve(worktree, relChange)
      await mkdir(dirname(frozenChange), { recursive: true })
      await cp(change.dir, frozenChange, {
        recursive: true,
        force: true,
        dereference: true,
        filter: (source) => changeCopyFilter(change.dir, source),
      })
      if (afterCopy !== undefined) await afterCopy()
      const frozenSpec = await specDigest(frozenChange)
      return {
        tree,
        commit,
        worktree,
        changeDir: frozenChange,
        specDigest: frozenSpec,
        threadSequence,
      }
    } catch {
      await discardSnapshotUnlocked(cwd, name, key, runGit)
      onUnavailable?.(
        'the snapshot worktree could not be built (git error during snapshot creation)',
      )
      return undefined
    }
  })
}

/**
 * The reviewed input set of a review: every file the reviewer can read, with a
 * stat signature that survives an edit-read-restore (content digests do not).
 * Whole scope covers the git-visible worktree and the change; a task review
 * covers the same set plus the change artifacts its digest also binds.
 */
export interface InputSignature {
  /** Walk root, used to render changed paths as evidence. */
  readonly root: string
  /** Absolute path -> stat signature. */
  readonly entries: ReadonlyMap<string, string>
}

/**
 * Change-root entries that are engine output, not reviewed input. `.openspec.yaml`
 * is reviewed input: its effective `skip_specs` declaration is bound into the
 * change digest, so a marker change must discard a live-fallback verdict.
 */
const CHANGE_INPUT_EXCLUDES: ReadonlySet<string> = new Set(['reviews'])

async function inputStat(path: string): Promise<string> {
  try {
    const info = await stat(path, { bigint: true })
    return `${info.size}:${info.mtimeNs}:${info.ctimeNs}`
  } catch {
    // A deleted tracked file is a changed input, not an unreadable workspace.
    return '[missing]'
  }
}

async function inputSignature(
  root: string,
  excludes: ReadonlySet<string> = new Set(),
): Promise<InputSignature> {
  const entries = new Map<string, string>()
  async function walk(directory: string, prefix: string): Promise<void> {
    let dirents: Dirent<string>[]
    try {
      dirents = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      throw new Error(
        `could not read reviewed inputs under ${prefix === '' ? '.' : prefix}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    for (const entry of dirents) {
      // Exclusions are change-root entries: a nested `reviews/` is an artifact.
      if (prefix === '' && excludes.has(entry.name)) continue
      const name = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      // A nested session's harness state is not change input at any depth.
      if (ignoredForDigest(name)) continue
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) {
        await walk(absolute, name)
        continue
      }
      if (!entry.isFile()) continue
      entries.set(absolute, await inputStat(absolute))
    }
  }
  await walk(root, '')
  return { root, entries }
}

/** The git-visible worktree file set the worktree digest covers, with stats. */
async function gitInputSignature(
  root: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<InputSignature> {
  let raw: Buffer
  try {
    raw = await runGit(
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      root,
      signal,
    )
  } catch (error) {
    throw new Error(
      `could not list the reviewed worktree inputs: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const entries = new Map<string, string>()
  for (const path of raw.toString('utf8').split('\0')) {
    if (path === '' || ignoredForDigest(path)) continue
    entries.set(resolve(root, path), await inputStat(resolve(root, path)))
  }
  return { root, entries }
}

/** Every file the reviewer can read for one review, before it is prepared. */
export async function reviewedInputs(
  cwd: string,
  changeDir: string,
  runGit: GitRunner,
  signal?: AbortSignal,
): Promise<InputSignature> {
  const root = await repositoryRoot(cwd, runGit, signal)
  const signature = await gitInputSignature(root, runGit, signal)
  const entries = new Map(signature.entries)
  // The portable approval directory is engine output, not reviewed input: a
  // record another review writes during this run must not discard the verdict.
  let approvals = resolve(changeDir, 'reviews')
  try {
    approvals = resolve(root, relative(await realpath(root), await realpath(changeDir)), 'reviews')
  } catch {
    // Fall back to the session's lexical form when the paths cannot be resolved.
  }
  for (const path of [...entries.keys()]) {
    if (path === approvals || path.startsWith(`${approvals}${sep}`)) entries.delete(path)
  }
  // A task digest also hashes the change artifacts, so they are guarded
  // regardless of git; whole scope reads the change and the worktree both.
  // Resolve a linked checkout so changed paths stay relative to the root.
  const resolvedChange = await realpath(changeDir).catch(() => changeDir)
  const change = await inputSignature(resolvedChange, CHANGE_INPUT_EXCLUDES)
  for (const [path, value] of change.entries) entries.set(path, value)
  return { root, entries }
}

/** Paths whose reviewed input changed (added, removed, or stat mutation). */
export function changedInputPaths(signature: InputSignature, current: InputSignature): string[] {
  const changed = new Set<string>()
  for (const [path, value] of signature.entries) {
    if (current.entries.get(path) !== value) changed.add(toRelative(signature.root, path))
  }
  for (const path of current.entries.keys()) {
    if (!signature.entries.has(path)) changed.add(toRelative(signature.root, path))
  }
  return [...changed].sort()
}

function toRelative(root: string, path: string): string {
  return relative(root, path).split(sep).join('/')
}

/** Stable hash of the source input set a queued review re-checks before start. */
export function signatureHash(signature: InputSignature): string {
  const hash = createHash('sha256')
  hash.update('queue-signature-v1')
  hash.update('\0')
  for (const [path, value] of [...signature.entries].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    hash.update(`${path}\u0000${value}`)
    hash.update('\0')
  }
  return hash.digest('hex')
}
