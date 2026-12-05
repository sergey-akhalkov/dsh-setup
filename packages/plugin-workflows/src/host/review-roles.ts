import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/**
 * Durable review roles: one native reviewer child per review unit, reused on
 * that unit's later rounds. The store is workspace-local scratch
 * (`.dsh/workflows/review-roles.json`) and holds only child identity,
 * reviewer fingerprint, and the validated child-to-thread entry — never
 * prompt text or credentials. A missing or unusable entry starts a fresh
 * child; a failed continuation fails the round.
 */

const REVIEW_ROLES_STATE = '.dsh/workflows/review-roles.json'
/** The `codex-cli` adapter's child-to-thread map inside a review checkout. */
const CODEX_VISIBLE_THREADS = '.dsh/delegation/codex-visible-threads.json'

/** The stable identity of one review role: unit plus reviewer plus owning root. */
export interface ReviewRoleKey {
  readonly unit: string
  readonly reviewer: string
  readonly owner: string
}

/** One validated `codex-visible-threads` entry: a child Session's Codex thread. */
export interface ReviewRoleThread {
  readonly sessionId: string
  readonly threadId: string
  readonly cwd: string
  readonly sandbox: string
  readonly model: string | null
  readonly effort: string | null
  readonly timestamp: string
}

/** One durable review role, as persisted under `.dsh/workflows/review-roles.json`. */
export interface ReviewRoleEntry extends ReviewRoleKey {
  readonly provider: string
  /** The effective provider/model/effort/agentOptions that created the child. */
  readonly fingerprint: string
  readonly childId: string
  readonly name: string
  readonly cwd: string
  readonly updatedAt: string
  readonly thread?: ReviewRoleThread
}

/** The stable fingerprint of the reviewer configuration a role child was started with. */
export function reviewRoleFingerprint(input: {
  readonly provider: string
  readonly model?: string
  readonly reasoningEffort?: string
  readonly agentOptions?: Readonly<Record<string, unknown>>
}): string {
  return JSON.stringify([
    input.provider,
    input.model ?? '',
    input.reasoningEffort ?? '',
    stableValue(input.agentOptions ?? {}),
  ])
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, stableValue(entry)]),
    )
  }
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`a review role entry needs a non-empty "${field}"`)
  }
  return value
}

function optionalString(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw new Error(`"${field}" must be a string or null`)
  return value
}

/** Validate one stored thread entry; an invalid entry is treated as absent. */
function parseThread(value: unknown): ReviewRoleThread | undefined {
  try {
    if (!isRecord(value)) return undefined
    return {
      sessionId: nonEmpty(value.sessionId, 'sessionId'),
      threadId: nonEmpty(value.threadId, 'threadId'),
      cwd: nonEmpty(value.cwd, 'cwd'),
      sandbox: nonEmpty(value.sandbox, 'sandbox'),
      model: optionalString(value.model, 'model'),
      effort: optionalString(value.effort, 'effort'),
      timestamp: nonEmpty(value.timestamp, 'timestamp'),
    }
  } catch {
    return undefined
  }
}

function parseRole(value: unknown): ReviewRoleEntry | undefined {
  try {
    if (!isRecord(value)) return undefined
    const thread = value.thread === undefined ? undefined : parseThread(value.thread)
    return {
      unit: nonEmpty(value.unit, 'unit'),
      reviewer: nonEmpty(value.reviewer, 'reviewer'),
      owner: nonEmpty(value.owner, 'owner'),
      provider: nonEmpty(value.provider, 'provider'),
      fingerprint: nonEmpty(value.fingerprint, 'fingerprint'),
      childId: nonEmpty(value.childId, 'childId'),
      name: typeof value.name === 'string' ? value.name : '',
      cwd: nonEmpty(value.cwd, 'cwd'),
      updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
      ...(thread === undefined ? {} : { thread }),
    }
  } catch {
    return undefined
  }
}

function rolesPath(workspace: string): string {
  return join(workspace, REVIEW_ROLES_STATE)
}

type RoleState =
  | { readonly state: 'ok'; readonly roles: ReviewRoleEntry[] }
  | { readonly state: 'unavailable' }

/**
 * Read the store with the distinction a merge needs: a missing store is empty,
 * while a transient read failure is unavailable and must never be rewritten.
 */
async function readRoleState(workspace: string): Promise<RoleState> {
  let text: string
  try {
    text = await readFile(rolesPath(workspace), 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
      ? { state: 'ok', roles: [] }
      : { state: 'unavailable' }
  }
  try {
    const parsed = JSON.parse(text) as unknown
    if (!isRecord(parsed) || !Array.isArray(parsed.roles)) return { state: 'ok', roles: [] }
    return {
      state: 'ok',
      roles: parsed.roles.flatMap((entry) => {
        const role = parseRole(entry)
        return role === undefined ? [] : [role]
      }),
    }
  } catch {
    // A corrupt payload has no recoverable entries; a later write replaces it.
    return { state: 'ok', roles: [] }
  }
}

/** Read every valid role entry; a missing, corrupt, or unreadable store is empty. */
async function readRoles(workspace: string): Promise<ReviewRoleEntry[]> {
  const state = await readRoleState(workspace)
  return state.state === 'ok' ? state.roles : []
}

/** Resolve the durable role for one unit/reviewer/root, if it is stored and valid. */
export async function readReviewRole(
  workspace: string,
  key: ReviewRoleKey,
): Promise<ReviewRoleEntry | undefined> {
  return (await readRoles(workspace)).find(
    (role) => role.unit === key.unit && role.reviewer === key.reviewer && role.owner === key.owner,
  )
}

/** One serialized chain per role store: concurrent units never lose an entry. */
const roleStateChains = new Map<string, Promise<void>>()

async function withRoleLock<T>(workspace: string, work: () => Promise<T>): Promise<T> {
  const path = rolesPath(workspace)
  const prior = roleStateChains.get(path) ?? Promise.resolve()
  const next = prior.then(work, work)
  roleStateChains.set(
    path,
    next.then(
      () => undefined,
      () => undefined,
    ),
  )
  return next
}

async function writeRoles(workspace: string, roles: readonly ReviewRoleEntry[]): Promise<void> {
  const path = rolesPath(workspace)
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${String(process.pid)}.${String(Date.now())}.tmp`
  await writeFile(temporary, `${JSON.stringify({ version: 1, roles }, null, 2)}\n`, 'utf8')
  await rename(temporary, path)
}

/** Merge one role entry into the store, replacing the matching unit/reviewer/root. */
export async function writeReviewRole(workspace: string, entry: ReviewRoleEntry): Promise<void> {
  await withRoleLock(workspace, async () => {
    const current = await readRoleState(workspace)
    // A transient read failure must not replace entries another unit saved: the
    // next round of this unit falls back to a fresh child instead of erasing
    // the store.
    if (current.state === 'unavailable') return
    const roles = current.roles.filter(
      (role) =>
        role.unit !== entry.unit || role.reviewer !== entry.reviewer || role.owner !== entry.owner,
    )
    roles.push(entry)
    await writeRoles(workspace, roles)
  })
}

/** Read one child's validated thread entry from a checkout's visible-thread map. */
export async function readReviewRoleThread(
  cwd: string,
  sessionId: string,
): Promise<ReviewRoleThread | undefined> {
  try {
    const parsed = JSON.parse(await readFile(join(cwd, CODEX_VISIBLE_THREADS), 'utf8')) as unknown
    if (!isRecord(parsed) || !Array.isArray(parsed.threads)) return undefined
    for (const entry of parsed.threads) {
      const thread = parseThread(entry)
      if (thread !== undefined && thread.sessionId === sessionId) return thread
    }
    return undefined
  } catch {
    return undefined
  }
}

/**
 * Keep the child's thread entry in the unit's role store before the disposable
 * checkout is removed. Best effort: losing it costs continuity, not records.
 */
export async function preserveReviewRoleThread(
  workspace: string,
  key: ReviewRoleKey,
  childId: string,
  cwd: string,
): Promise<void> {
  const thread = await readReviewRoleThread(cwd, childId)
  if (thread === undefined) return
  await withRoleLock(workspace, async () => {
    const current = await readRoleState(workspace)
    if (current.state === 'unavailable') return
    const roles = current.roles
    const role = roles.find(
      (entry) =>
        entry.unit === key.unit && entry.reviewer === key.reviewer && entry.owner === key.owner,
    )
    if (role === undefined || role.childId !== childId) return
    if (role.thread?.threadId === thread.threadId) return
    const merged = roles.map((entry) =>
      entry === role ? { ...entry, thread, updatedAt: new Date().toISOString() } : entry,
    )
    await writeRoles(workspace, merged)
  })
}

/**
 * Put the unit's stored thread into a rebuilt checkout before the child runs.
 * Only this child's entry is restored; another unit's thread is never copied.
 */
export async function restoreReviewRoleThread(
  cwd: string,
  thread: ReviewRoleThread,
): Promise<void> {
  const path = join(cwd, CODEX_VISIBLE_THREADS)
  let threads: unknown[] = []
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown
    if (isRecord(parsed) && Array.isArray(parsed.threads)) {
      threads = parsed.threads.filter((entry) => parseThread(entry)?.sessionId !== thread.sessionId)
    }
  } catch (error) {
    // Only a missing map is a fresh checkout. Any other read failure leaves the
    // shared map untouched: overwriting it would erase other children's
    // mappings. The child then starts a fresh thread rather than corrupting
    // another child's continuity.
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') return
  }
  await mkdir(dirname(path), { recursive: true })
  await writeFile(
    path,
    `${JSON.stringify({ version: 1, threads: [...threads, thread] }, null, 2)}\n`,
    'utf8',
  )
}
