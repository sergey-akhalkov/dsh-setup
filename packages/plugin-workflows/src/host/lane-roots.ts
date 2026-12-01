import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

/**
 * The worktree-root reservation both installed lane guards share. It is a
 * workspace file so a workflows-only installation (no goal-continuity) and a
 * full installation see the same record; the format is duplicated in
 * `plugin-workflows` on purpose, because the two plugins never import each
 * other at runtime.
 *
 * Every transaction holds a filesystem lock directory shared by both copies.
 * A failed read, a malformed document, or a failed write is an error the guard
 * must refuse on: an unverified reservation never authorizes a writer.
 */

export const LANE_ROOTS_PATH = '.dsh/lane-roots.json'
const LOCK_PATH = '.dsh/lane-roots.lock'
const LOCK_RETRY_MS = 20
const LOCK_ATTEMPTS = 100
const LOCK_STALE_MS = 10_000

/** One reserved root: pending until its child starts, released on failure or exit. */
export interface LaneRootReservation {
  readonly root: string
  readonly callId: string
  readonly laneKey: string
  readonly session: string
  readonly status: 'pending' | 'live'
  readonly child?: string
  readonly at: number
  readonly updatedAt: number
}

interface LaneRootFile {
  readonly version: 1
  readonly reservations: readonly LaneRootReservation[]
}

/** The reservation store could not be read, locked, or written. */
export class LaneRootStoreError extends Error {
  override readonly name = 'LaneRootStoreError'
}

const queues = new Map<string, Promise<unknown>>()

function serialize<T>(workspace: string, action: () => Promise<T>): Promise<T> {
  const previous = queues.get(workspace) ?? Promise.resolve()
  const next = previous.then(action, action)
  queues.set(
    workspace,
    next.catch(() => undefined),
  )
  return next
}

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds))

/** Take the cross-process lock for one workspace, or fail after the retry bound. */
async function acquireLock(
  workspace: string,
  ownerWriter: (path: string, text: string) => Promise<void> = writeFile,
): Promise<() => Promise<void>> {
  const lock = join(workspace, LOCK_PATH)
  const ownerPath = join(lock, 'owner.json')
  const token = `${String(process.pid)}-${randomUUID()}`
  const staged = `${lock}.${token}.tmp`
  const stagedOwner = join(staged, 'owner.json')
  await mkdir(dirname(lock), { recursive: true })
  await mkdir(staged)
  try {
    await ownerWriter(stagedOwner, JSON.stringify({ token, pid: process.pid }))
  } catch (error) {
    await rm(staged, { recursive: true, force: true })
    throw new LaneRootStoreError(`the lane root lock owner could not be written: ${String(error)}`)
  }
  const release = async (): Promise<void> => {
    // Release only the lock this transaction acquired: a holder that was
    // recovered by a later transaction must not remove its successor.
    let owner: unknown
    try {
      owner = JSON.parse(await readFile(ownerPath, 'utf8'))
    } catch {
      return
    }
    if (typeof owner !== 'object' || owner === null) return
    if ((owner as { token?: unknown }).token !== token) return
    await rm(lock, { recursive: true, force: true })
  }
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt += 1) {
    try {
      // Publishing the fully initialized directory atomically closes the gap
      // between taking the lock and making its owner readable.
      await rename(staged, lock)
      return release
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'ENOTEMPTY' && code !== 'EACCES') {
        await rm(staged, { recursive: true, force: true })
        throw new LaneRootStoreError(`the lane root lock could not be taken: ${String(error)}`)
      }
      if (await lockIsStale(lock, ownerPath)) {
        // Reclaim under a second, exclusive claim: two hosts that both saw the
        // dead owner must not remove each other's replacement lock. The claim is
        // published atomically with its owner, so a paused reclaimer's live
        // claim is never mistaken for an abandoned one by age.
        const claim = `${lock}.reclaim`
        const stagedClaim = `${claim}.${token}.tmp`
        try {
          await mkdir(stagedClaim)
          await writeFile(
            join(stagedClaim, 'owner.json'),
            JSON.stringify({ token, pid: process.pid }),
          )
          await rename(stagedClaim, claim)
        } catch {
          await rm(stagedClaim, { recursive: true, force: true })
          if (await isAbandonedClaim(claim)) {
            await rm(claim, { recursive: true, force: true })
          }
          await sleep(LOCK_RETRY_MS)
          continue
        }
        try {
          if (await lockIsStale(lock, ownerPath)) {
            await rm(lock, { recursive: true, force: true })
          }
        } finally {
          await rm(claim, { recursive: true, force: true })
        }
        continue
      }
      await sleep(LOCK_RETRY_MS)
    }
  }
  await rm(staged, { recursive: true, force: true })
  throw new LaneRootStoreError('the lane root lock is held by another reservation')
}

/** A reclaim claim whose owner is verifiably gone, or never became readable, is abandoned. */
async function isAbandonedClaim(claim: string): Promise<boolean> {
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(claim)
  } catch {
    return false
  }
  let owner: unknown
  try {
    owner = JSON.parse(await readFile(join(claim, 'owner.json'), 'utf8'))
  } catch {
    // Publishing the claim is atomic with its owner; only a crash window can
    // leave an ownerless claim, and age is the only evidence there.
    return Date.now() - info.mtimeMs > LOCK_STALE_MS
  }
  const pid =
    typeof owner === 'object' && owner !== null ? (owner as { pid?: unknown }).pid : undefined
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    return Date.now() - info.mtimeMs > LOCK_STALE_MS
  }
  if (pid === process.pid) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

/** Whether an existing lock can be reclaimed because its owner is verifiably gone. */
async function lockIsStale(lock: string, ownerPath: string): Promise<boolean> {
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(lock)
  } catch {
    return false
  }
  if (Date.now() - info.mtimeMs <= LOCK_STALE_MS) return false
  let owner: unknown
  try {
    owner = JSON.parse(await readFile(ownerPath, 'utf8'))
  } catch {
    // A crash between directory creation and owner publication leaves no
    // readable owner; under the reclaim claim, age is the only evidence.
    return Date.now() - info.mtimeMs > LOCK_STALE_MS
  }
  const pid =
    typeof owner === 'object' && owner !== null ? (owner as { pid?: unknown }).pid : undefined
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false
  if (pid === process.pid) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

async function readReservations(workspace: string): Promise<LaneRootReservation[]> {
  let text: string
  try {
    text = await readFile(join(workspace, LANE_ROOTS_PATH), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new LaneRootStoreError(`the lane root store could not be read: ${String(error)}`)
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new LaneRootStoreError('the lane root store is not valid JSON')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new LaneRootStoreError('the lane root store is not an object')
  }
  const reservations = (raw as { reservations?: unknown }).reservations
  if (!Array.isArray(reservations)) {
    throw new LaneRootStoreError('the lane root store has no reservations list')
  }
  const valid: LaneRootReservation[] = []
  for (const entry of reservations) {
    if (typeof entry !== 'object' || entry === null) {
      throw new LaneRootStoreError('the lane root store has a malformed reservation')
    }
    const record = entry as Record<string, unknown>
    if (typeof record.root !== 'string' || record.root === '') {
      throw new LaneRootStoreError('a lane root reservation has no root')
    }
    if (typeof record.callId !== 'string' || record.callId === '') {
      throw new LaneRootStoreError('a lane root reservation has no call id')
    }
    if (typeof record.laneKey !== 'string' || typeof record.session !== 'string') {
      throw new LaneRootStoreError('a lane root reservation has no lane identity')
    }
    if (record.status !== 'pending' && record.status !== 'live') {
      throw new LaneRootStoreError('a lane root reservation has an unknown status')
    }
    if (typeof record.at !== 'number') {
      throw new LaneRootStoreError('a lane root reservation has no verifiable timestamp')
    }
    // Version-1 writers persisted only t; it remains a valid timestamp.
    const at = record.at
    const updatedAt = typeof record.updatedAt === 'number' ? record.updatedAt : at
    // A pending reservation is retained while its call can still launch.
    // Only a confirmed failure or cancellation releases it; age is not
    // evidence that the original call can no longer start.

    valid.push({
      root: record.root,
      callId: record.callId,
      laneKey: record.laneKey,
      session: record.session,
      status: record.status,
      ...(typeof record.child === 'string' ? { child: record.child } : {}),
      at,
      updatedAt,
    })
  }
  return valid
}

async function writeReservations(
  workspace: string,
  reservations: readonly LaneRootReservation[],
): Promise<void> {
  const path = join(workspace, LANE_ROOTS_PATH)
  const value: LaneRootFile = { version: 1, reservations }
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${String(process.pid)}.${String(Date.now())}.tmp`
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
}

/** The directory shared by every checkout of this repository that can target a root. */
async function storeRoot(workspace: string): Promise<string> {
  const common = await git(workspace, ['rev-parse', '--git-common-dir'])
  return common === undefined ? resolve(workspace) : resolve(workspace, common)
}

/**
 * Reconcile reservations written under a checkout's `.dsh` before the store
 * moved to the repository common directory. This runs under the shared lock,
 * so an upgrade cannot admit two writers for one root.
 */
async function migrateLegacyStore(workspace: string, root: string): Promise<void> {
  const base = resolve(workspace)
  if (base === root) return
  const worktrees = new Set<string>([base])
  const listed = await git(base, ['worktree', 'list', '--porcelain'])
  if (listed !== undefined) {
    for (const line of listed.split(/\r?\n/u)) {
      if (!line.startsWith('worktree ')) continue
      const path = line.slice('worktree '.length).trim()
      if (path !== '') worktrees.add(resolve(path))
    }
  }
  let merged: LaneRootReservation[] | undefined
  const legacyFiles: string[] = []
  for (const worktree of worktrees) {
    if (resolve(worktree) === root) continue
    const legacyPath = join(worktree, LANE_ROOTS_PATH)
    let text: string
    try {
      text = await readFile(legacyPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw new LaneRootStoreError(`the lane root store could not be read: ${String(error)}`)
    }
    if (text.trim() === '') continue
    const legacy = await readReservations(worktree)
    merged ??= await readReservations(root)
    for (const entry of legacy) {
      if (
        merged.some(
          (current) =>
            current.root === entry.root &&
            current.callId === entry.callId &&
            current.session === entry.session,
        )
      ) {
        continue
      }
      merged.push(entry)
    }
    // Remove every reconciled legacy file once the merged store is durable:
    // retaining it lets a release in this same transaction be re-imported by the
    // next one, resurrecting an exited writer's reservation.
    legacyFiles.push(legacyPath)
  }
  if (merged !== undefined) {
    await writeReservations(root, merged)
    for (const legacyPath of legacyFiles) await rm(legacyPath, { force: true })
  }
}
async function transaction<T>(
  workspace: string,
  action: (reservations: LaneRootReservation[], root: string) => Promise<T>,
  ownerWriter?: (path: string, text: string) => Promise<void>,
): Promise<T> {
  const root = await storeRoot(workspace)
  return serialize(root, async () => {
    const release = await acquireLock(root, ownerWriter)
    try {
      await migrateLegacyStore(workspace, root)
      const reservations = await readReservations(root)
      return await action(reservations, root)
    } finally {
      await release()
    }
  })
}

export type LaneRootReservationResult =
  | { readonly ok: true; readonly store: string }
  | { readonly ok: false; readonly reason: string }

/**
 * Reserve one canonical root for one start call. The same call may reserve
 * again; a different pending or live call on that root is denied. A storage
 * failure is thrown as `LaneRootStoreError`, so the caller refuses the launch.
 */
export async function reserveLaneRoot(
  workspace: string,
  input: {
    readonly root: string
    readonly callId: string
    readonly laneKey: string
    readonly session: string
  },
  options: {
    readonly ownerWriter?: (path: string, text: string) => Promise<void>
    readonly store?: string
  } = {},
): Promise<LaneRootReservationResult> {
  return transaction(
    options.store ?? workspace,
    async (reservations, root) => {
      const same = reservations.find(
        (entry) =>
          entry.root === input.root &&
          entry.callId === input.callId &&
          entry.session === input.session,
      )
      if (same !== undefined) return { ok: true, store: root }
      const existing = reservations.find(
        (entry) =>
          entry.root === input.root &&
          !(entry.callId === input.callId && entry.session === input.session),
      )
      if (existing !== undefined) {
        return {
          ok: false,
          reason: `the worktree root is already reserved by lane "${existing.laneKey}" (${existing.status}); the first valid write start keeps the root`,
        }
      }
      const now = Date.now()
      await writeReservations(root, [
        ...reservations.filter(
          (entry) => entry.callId !== input.callId || entry.session !== input.session,
        ),
        {
          ...input,
          status: 'pending',
          at: now,
          updatedAt: now,
        },
      ])
      return { ok: true, store: root }
    },
    options.ownerWriter,
  )
}

/** Bind the reserved root to the live child handle once the start is observed. */
export async function markLaneRootLive(
  workspace: string,
  callId: string,
  child: string,
  session?: string,
  store?: string,
): Promise<void> {
  await transaction(store ?? workspace, async (reservations, root) => {
    const matches = (entry: LaneRootReservation): boolean =>
      entry.callId === callId && (session === undefined || entry.session === session)
    const found = reservations.find(matches)
    if (found === undefined) return
    // Match the session too: the same call id in another session owns a
    // different root and must keep its pending status and child identity.
    await writeReservations(
      root,
      reservations.map((entry) =>
        matches(entry) ? { ...entry, status: 'live', child, updatedAt: Date.now() } : entry,
      ),
    )
  })
}

/** Release one call's reservation on failure or exit. */
export async function releaseLaneRoot(
  workspace: string,
  callId: string,
  session?: string,
  store?: string,
): Promise<void> {
  await transaction(store ?? workspace, async (reservations, root) => {
    const next = reservations.filter(
      (entry) => entry.callId !== callId || (session !== undefined && entry.session !== session),
    )
    if (next.length !== reservations.length) await writeReservations(root, next)
  })
}

/** Release the reservation a live child held when it exits. */
export async function releaseLaneRootByChild(
  workspace: string,
  child: string,
  session?: string,
  store?: string,
): Promise<void> {
  await transaction(store ?? workspace, async (reservations, root) => {
    const next = reservations.filter(
      (entry) => entry.child !== child || (session !== undefined && entry.session !== session),
    )
    if (next.length !== reservations.length) await writeReservations(root, next)
  })
}

/** Reserve a root, retrying briefly while another operation releases it. */
export async function reserveLaneRootWhenFree(
  workspace: string,
  request: {
    readonly root: string
    readonly callId: string
    readonly laneKey: string
    readonly session: string
  },
  options: { readonly store?: string } = {},
): Promise<Awaited<ReturnType<typeof reserveLaneRoot>>> {
  let last: Awaited<ReturnType<typeof reserveLaneRoot>> | undefined
  for (let attempt = 0; attempt < 3; attempt += 1) {
    last = await reserveLaneRoot(workspace, request, options)
    if (last.ok) return last
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return last as Awaited<ReturnType<typeof reserveLaneRoot>>
}

/** The repository-wide store root the lane reservations live under. */
export async function laneRootStoreRoot(workspace: string): Promise<string> {
  return storeRoot(workspace)
}

/** The verified root a child holds in the durable store, if any. */
export async function laneRootOfChild(
  workspace: string,
  child: string,
  session?: string,
): Promise<string | undefined> {
  let found: string | undefined
  await transaction(workspace, async (reservations) => {
    found = reservations.find(
      (entry) =>
        entry.child === child &&
        entry.status === 'live' &&
        (session === undefined || entry.session === session),
    )?.root
  })
  return found
}

function git(cwd: string, args: readonly string[]): Promise<string | undefined> {
  return new Promise((resolvePromise) => {
    execFile(
      'git',
      ['-C', cwd, ...args],
      { windowsHide: true, timeout: 15_000 },
      (error, stdout) => {
        resolvePromise(error === null ? stdout.trim() : undefined)
      },
    )
  })
}

const fold = (value: string): string => {
  const unified = resolve(value).replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? unified.toLowerCase() : unified
}

export type WorktreeCheck = { readonly root: string } | { readonly reason: string }

/**
 * The canonical root of one worker `cwd`, or why it is not a distinct linked
 * worktree of the lead's repository. `cwd` resolves against the session's own
 * directory, exactly as a subagent start does. A sibling subdirectory, an
 * ordinary directory outside the project, and a path in another repository are
 * all rejected before a writer can start there.
 */
export async function linkedWorktreeRoot(sessionCwd: string, cwd: string): Promise<WorktreeCheck> {
  const target = resolve(sessionCwd, cwd)
  let real: string
  try {
    real = await realpath(target)
  } catch {
    return { reason: 'the path does not exist' }
  }
  const top = await git(real, ['rev-parse', '--show-toplevel'])
  if (top === undefined) return { reason: 'the path is not inside a git worktree' }
  let topReal: string
  try {
    topReal = await realpath(top)
  } catch {
    return { reason: 'the worktree root cannot be resolved' }
  }
  if (fold(topReal) !== fold(real)) {
    return { reason: 'it is a subdirectory of a worktree, not the worktree root' }
  }
  const leadTop = await git(sessionCwd, ['rev-parse', '--show-toplevel'])
  if (leadTop === undefined) return { reason: 'the lead session is not inside a git worktree' }
  let leadReal: string
  try {
    leadReal = await realpath(leadTop)
  } catch {
    return { reason: 'the lead worktree root cannot be resolved' }
  }
  if (fold(topReal) === fold(leadReal)) {
    return { reason: 'it is the lead root; a write lane needs its own sibling checkout' }
  }
  const leadFolded = fold(leadReal)
  const targetFolded = fold(topReal)
  if (targetFolded.startsWith(`${leadFolded}/`)) {
    return {
      reason:
        'it is a linked checkout inside the lead worktree; a write lane needs its own sibling checkout',
    }
  }
  if (leadFolded.startsWith(`${targetFolded}/`)) {
    return { reason: 'it contains the lead worktree; a write lane needs its own sibling checkout' }
  }
  const common = await git(real, ['rev-parse', '--git-common-dir'])
  const leadCommon = await git(leadReal, ['rev-parse', '--git-common-dir'])
  if (common === undefined || leadCommon === undefined) {
    return { reason: 'the repository relationship cannot be verified' }
  }
  if (fold(resolve(real, common)) !== fold(resolve(leadReal, leadCommon))) {
    return { reason: 'it belongs to a different repository than the lead worktree' }
  }
  return { root: fold(topReal) }
}
