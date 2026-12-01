/**
 * The shared live-review poll: every mounted sidebar row names its session, and
 * the store sends one batched read per interval for all of them. A failed read
 * keeps the last known state so an indicator never blinks off, and the poll
 * pauses while the document is hidden.
 */

/** The read-only liveness route; document-relative for the Web and shell carriers. */
export const LIVE_REVIEWS_PATH = '/api/workflows/reviews/live'

/** A review runs for tens of seconds at minimum, so four seconds is a deliberate approximation. */
export const LIVE_POLL_MS = 4000

/** The route's bounded session list. */
export const MAX_LIVE_SESSIONS = 100

/**
 * The bounded batch: the active session is reserved in every batch and the
 * remaining places rotate from `start`, so more subscribers than places are
 * all read within a few polls instead of the tail being starved.
 */
export function liveSessions(ids: Iterable<string>, active?: string, start = 0): string[] {
  const all: string[] = []
  for (const id of new Set(ids)) {
    if (id !== '') all.push(id)
  }
  const reserved = active !== undefined && all.includes(active) ? active : undefined
  const rest = all.filter((id) => id !== reserved)
  const batch = reserved === undefined ? [] : [reserved]
  if (rest.length === 0) return batch
  const offset = ((start % rest.length) + rest.length) % rest.length
  for (let index = 0; index < rest.length && batch.length < MAX_LIVE_SESSIONS; index += 1) {
    batch.push(rest[(offset + index) % rest.length] as string)
  }
  return batch
}

export type LiveReviewState = 'starting' | 'live' | 'waiting'

/** One repeated finding class and its count on a settled review. */
export interface ReviewFindingClassCount {
  readonly class: string
  readonly count: number
}

/** One live or waiting review as the route reports it. */
export interface LiveReviewEntry {
  readonly session: string
  /** The durable run id; optional only for an entry built by hand. */
  readonly runId?: string
  readonly change: string
  readonly definition: string
  readonly unit: 'spec' | 'tasks' | 'integration' | string
  /** Bounded unit detail: a section title, a task number, or a phase. */
  readonly label?: string
  /** Stable unit identity (`task:<id>` or `section:<hash>`); labels are display only. */
  readonly unitKey?: string
  readonly state: LiveReviewState
  readonly attempt: number
  readonly since: string
  /** Checked task ids the review covers; the identity for a task unit. */
  readonly covered?: readonly string[]
  /** The reviewed-inputs digest the review bound; the identity for whole scope. */
  readonly digest?: string
  /** The installed definition's display name, when the host resolved it. */
  readonly title?: string
  /** The bounded, path-redacted input prompt of the running attempt. */
  readonly prompt?: string
}

/** One settled review the panel retains until the owner clears it. */
export interface SettledReviewEntry extends Omit<LiveReviewEntry, 'state' | 'prompt'> {
  readonly state: 'settled'
  readonly title: string
  readonly verdict: 'PASS' | 'FINDINGS' | 'ERROR'
  readonly findings: number
  readonly classes: readonly ReviewFindingClassCount[]
  readonly settledAt: string
}

/**
 * One due review unit no run has picked up: no run id and no verdict. The row
 * renders `due, not started` and names the explicit start in `command`.
 */
export interface DueReviewEntry {
  readonly state: 'due'
  readonly session: string
  readonly change: string
  readonly definition: string
  readonly unit: LiveReviewEntry['unit']
  /** Bounded unit detail: a section title, a task number, or a phase. */
  readonly label?: string
  /** Stable unit identity (`task:<id>` or `section:<hash>`); labels are display only. */
  readonly unitKey?: string
  /** The installed definition's display name, when the host resolved it. */
  readonly title?: string
  /** The exact explicit start, e.g. `workflows(action: "start", ...)`. */
  readonly command: string
  /** Every session that observed the obligation; `session` stays the first. */
  readonly sessions?: readonly string[]
  /** Checked task ids the obligation covers; its identity for a task unit. */
  readonly covered?: readonly string[]
  /** The reviewed-inputs digest the obligation is due at; its whole-scope identity. */
  readonly digest?: string
  /** A due unit has no start time; present only when the host reports one. */
  readonly since?: string
}

/** Either half of the review feed plus the due units the header panel renders. */
export type ReviewEntry = LiveReviewEntry | SettledReviewEntry | DueReviewEntry

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** The non-empty strings of an untrusted array; anything else reads empty. */
function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string' && entry !== '')
    : []
}

function decodeEntry(value: unknown): LiveReviewEntry | undefined {
  if (!isRecord(value)) return undefined
  const session = nonEmpty(value.session)
  const runId = nonEmpty(value.runId)
  const change = nonEmpty(value.change)
  const definition = nonEmpty(value.definition)
  const unit = nonEmpty(value.unit)
  const state = value.state
  const attempt = value.attempt
  const since = nonEmpty(value.since)
  if (
    session === undefined ||
    runId === undefined ||
    change === undefined ||
    definition === undefined ||
    unit === undefined ||
    since === undefined ||
    (state !== 'starting' && state !== 'live' && state !== 'waiting') ||
    typeof attempt !== 'number' ||
    !Number.isSafeInteger(attempt) ||
    attempt < 1
  ) {
    return undefined
  }
  const label = nonEmpty(value.label)
  const unitKey = nonEmpty(value.unitKey)
  const title = nonEmpty(value.title)
  const prompt = nonEmpty(value.prompt)
  const digest = nonEmpty(value.digest)
  const covered = stringList(value.covered)
  return {
    session,
    runId,
    change,
    definition,
    unit,
    ...(label === undefined ? {} : { label }),
    ...(unitKey === undefined ? {} : { unitKey }),
    ...(covered.length === 0 ? {} : { covered }),
    ...(digest === undefined ? {} : { digest }),
    state,
    attempt,
    since,
    ...(title === undefined ? {} : { title }),
    ...(prompt === undefined ? {} : { prompt }),
  }
}

function decodeClasses(value: unknown): ReviewFindingClassCount[] | undefined {
  if (!Array.isArray(value)) return undefined
  const classes: ReviewFindingClassCount[] = []
  for (const raw of value.slice(0, 8)) {
    if (!isRecord(raw)) continue
    const name = nonEmpty(raw.class)
    const count = raw.count
    if (name === undefined || typeof count !== 'number') continue
    if (!Number.isSafeInteger(count) || count < 1) continue
    classes.push({ class: name, count })
  }
  return classes
}

function decodeSettledEntry(value: unknown): SettledReviewEntry | undefined {
  if (!isRecord(value) || value.state !== 'settled') return undefined
  // The retained tail never carries the live prompt preview.
  const base = decodeEntry({ ...value, state: 'live', prompt: undefined })
  if (base === undefined) return undefined
  const verdict = value.verdict
  const findings = value.findings
  const settledAt = nonEmpty(value.settledAt)
  const title = nonEmpty(value.title)
  const classes = decodeClasses(value.classes)
  if (
    (verdict !== 'PASS' && verdict !== 'FINDINGS' && verdict !== 'ERROR') ||
    typeof findings !== 'number' ||
    !Number.isSafeInteger(findings) ||
    findings < 0 ||
    settledAt === undefined ||
    title === undefined ||
    classes === undefined
  ) {
    return undefined
  }
  return {
    ...base,
    state: 'settled',
    title,
    verdict,
    findings,
    classes,
    settledAt,
  }
}

/** Decode one live response; a malformed entry is dropped and a malformed body reads empty. */
export function decodeLiveReviews(body: unknown): LiveReviewEntry[] {
  if (!isRecord(body) || !Array.isArray(body.live)) return []
  const entries: LiveReviewEntry[] = []
  for (const value of body.live) {
    const entry = decodeEntry(value)
    if (entry !== undefined) entries.push(entry)
  }
  return entries
}

/** Decode one due unit: no run id and no verdict, only the explicit start. */
function decodeDueEntry(value: unknown): DueReviewEntry | undefined {
  if (!isRecord(value)) return undefined
  const session = nonEmpty(value.session)
  const change = nonEmpty(value.change)
  const definition = nonEmpty(value.definition)
  const unit = nonEmpty(value.unit)
  const command = nonEmpty(value.command)
  if (
    session === undefined ||
    change === undefined ||
    definition === undefined ||
    unit === undefined ||
    command === undefined
  ) {
    return undefined
  }
  const label = nonEmpty(value.label)
  const unitKey = nonEmpty(value.unitKey)
  const title = nonEmpty(value.title)
  const since = nonEmpty(value.since)
  const digest = nonEmpty(value.digest)
  const strings = (input: unknown): string[] =>
    Array.isArray(input)
      ? input.filter((entry): entry is string => typeof entry === 'string' && entry !== '')
      : []
  const sessions = strings(value.sessions)
  const covered = strings(value.covered)
  return {
    state: 'due',
    session,
    change,
    definition,
    unit,
    ...(label === undefined ? {} : { label }),
    ...(unitKey === undefined ? {} : { unitKey }),
    ...(title === undefined ? {} : { title }),
    command,
    ...(sessions.length === 0 ? {} : { sessions }),
    ...(covered.length === 0 ? {} : { covered }),
    ...(digest === undefined ? {} : { digest }),
    ...(since === undefined ? {} : { since }),
  }
}

/** Decode the due rows; a malformed entry is dropped and a malformed body reads empty. */
export function decodeDueReviews(body: unknown): DueReviewEntry[] {
  if (!isRecord(body) || !Array.isArray(body.due)) return []
  const entries: DueReviewEntry[] = []
  for (const value of body.due) {
    const entry = decodeDueEntry(value)
    if (entry !== undefined) entries.push(entry)
  }
  return entries
}

/**
 * Decode the full feed: open reviews, the due units no run has picked up, and
 * the retained settled tail. A due unit whose live row is already in the same
 * batch is dropped, so an explicit start turns it into exactly one live row. A
 * settled run that still appears in `live` is kept once, in its live form, so a
 * poll between settlement and refresh never lists the same review twice.
 */
export function decodeReviewFeed(body: unknown): ReviewEntry[] {
  const live = decodeLiveReviews(body)
  // Scope the match to the owning session and the stable unit identity: a live
  // review of the same change in another session (or a truncated label) must
  // not hide this unit's due row.
  const unitIdentity = (entry: {
    readonly session?: string
    readonly change: string
    readonly definition: string
    readonly unit: string
    readonly unitKey?: string
    readonly label?: string
    readonly covered?: readonly string[]
    readonly digest?: string
  }): string =>
    [
      entry.session ?? '',
      entry.change,
      entry.definition,
      entry.unit,
      entry.unitKey ?? entry.label ?? '',
      [...(entry.covered ?? [])].sort().join(','),
      entry.digest ?? '',
    ].join('\0')
  const liveUnits = new Set(live.map(unitIdentity))
  const due = decodeDueReviews(body).filter((entry) => !liveUnits.has(unitIdentity(entry)))
  if (!isRecord(body) || !Array.isArray(body.settled)) return [...live, ...due]
  // A settlement is hidden only by the same run and unit still live; another
  // unit of that run or an earlier run of the same unit stays visible.
  const liveKeys = new Set(live.map((entry) => `${entry.runId}\u0000${entry.unit}`))
  const settled: SettledReviewEntry[] = []
  for (const value of body.settled) {
    const entry = decodeSettledEntry(value)
    if (entry === undefined || liveKeys.has(`${entry.runId}\u0000${entry.unit}`)) continue
    settled.push(entry)
  }
  return [...live, ...due, ...settled]
}

/** The batch read URL for the given sessions. */
export function liveReviewsUrl(sessions: readonly string[]): string {
  return `${LIVE_REVIEWS_PATH}?sessions=${sessions.map(encodeURIComponent).join(',')}`
}

export const REVIEW_CANCEL_PATH = '/api/workflows/reviews/cancel'

/** Ask the host to stop one live review run; resolves whether it was accepted. */
export async function cancelReview(runId: string, session?: string): Promise<boolean> {
  const query = new URLSearchParams({ runId })
  if (session !== undefined && session !== '') query.set('session', session)
  const response = await fetch(`${REVIEW_CANCEL_PATH}?${query.toString()}`, { method: 'POST' })
  if (!response.ok) return false
  // An explicitly refused stop is a 200 with stopped=false: not success.
  const body = (await response.json().catch(() => undefined)) as { stopped?: unknown } | undefined
  return body?.stopped === true
}

/** One shared polling store; row occupants subscribe with their session id. */
export interface LiveReviewStore {
  /**
   * Subscribe one surface. `active` marks the header's session: its place is
   * reserved in the next batch even when a sidebar row already subscribes it.
   */
  subscribe(
    session: string,
    listener: (entries: readonly ReviewEntry[]) => void,
    options?: { readonly active?: boolean },
  ): () => void
  dispose(): void
}

export interface LiveReviewStoreOptions {
  /** The read seam; production calls the route and returns its JSON body. */
  readonly fetch?: (url: string) => Promise<unknown>
  readonly intervalMs?: number
  readonly setTimer?: (callback: () => void, ms: number) => unknown
  readonly clearTimer?: (handle: unknown) => void
  /** The document whose visibility pauses the poll; absent means always visible. */
  readonly document?: {
    readonly visibilityState?: string
    readonly addEventListener?: (type: string, listener: () => void) => void
    readonly removeEventListener?: (type: string, listener: () => void) => void
  }
}

async function defaultFetch(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { accept: 'application/json' } })
  if (!response.ok) {
    throw new Error(`the live review read failed (${String(response.status)})`)
  }
  return (await response.json()) as unknown
}

export function createLiveReviewStore(options: LiveReviewStoreOptions = {}): LiveReviewStore {
  const listeners = new Map<string, Set<(entries: readonly ReviewEntry[]) => void>>()
  const last = new Map<string, ReviewEntry[]>()
  const intervalMs = options.intervalMs ?? LIVE_POLL_MS
  const fetchLive = options.fetch ?? defaultFetch
  const setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms))
  const clearTimer =
    options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  const documentLike = options.document
  let timer: unknown
  let disposed = false
  /** One read at a time: an older response never overwrites a newer state. */
  let inFlight = false
  /** The header's session: reserved in every batch and never rotated out. */
  let activeSession: string | undefined
  /** The one subscription that owns the reservation; only it may clear it. */
  let activeOwner: object | undefined
  /** Where the next batch starts inside the rotating non-active list. */
  let rotation = 0

  const visible = (): boolean => (documentLike?.visibilityState ?? 'visible') === 'visible'

  const publish = (): void => {
    for (const [session, sessionListeners] of listeners) {
      const entries = last.get(session) ?? []
      for (const listener of sessionListeners) listener(entries)
    }
  }

  const poll = async (): Promise<void> => {
    if (disposed) return
    if (timer !== undefined) clearTimer(timer)
    timer = setTimer(() => {
      void poll()
    }, intervalMs)
    if (inFlight || !visible()) return
    const sessions = liveSessions(listeners.keys(), activeSession, rotation)
    if (sessions.length === 0) return
    // Advance past the non-active places this batch read; the next batch starts
    // with the following subscriber. A reserved active place does not consume it.
    const rotating = sessions.filter((session) => session !== activeSession).length
    if (rotating > 0) {
      const restCount = [...listeners.keys()].filter((id) => id !== activeSession).length
      rotation = (rotation + rotating) % Math.max(1, restCount)
    }
    inFlight = true
    try {
      const body = await fetchLive(liveReviewsUrl(sessions))
      if (disposed) return
      const bySession = new Map<string, ReviewEntry[]>()
      for (const entry of decodeReviewFeed(body)) {
        // A due obligation observed by several sessions is served to each one.
        const observed =
          entry.state === 'due' ? (entry.sessions ?? [entry.session]) : [entry.session]
        for (const session of observed) {
          if (!sessions.includes(session)) continue
          bySession.set(session, [...(bySession.get(session) ?? []), entry])
        }
      }
      for (const session of sessions) last.set(session, bySession.get(session) ?? [])
      publish()
    } catch {
      // A failed read keeps the last state: the indicator must not blink off.
    } finally {
      inFlight = false
    }
  }

  const onVisibility = (): void => {
    if (visible()) void poll()
  }
  documentLike?.addEventListener?.('visibilitychange', onVisibility)

  return {
    subscribe(session, listener, subscribeOptions) {
      if (disposed) return () => undefined
      // The reservation belongs to this subscription, not to the session: a
      // sidebar row subscribing the same session must not own or clear it.
      const owner = subscribeOptions?.active === true ? {} : undefined
      if (owner !== undefined) {
        activeSession = session
        activeOwner = owner
      }
      const first = listeners.size === 0
      const sessionListeners = listeners.get(session) ?? new Set()
      sessionListeners.add(listener)
      listeners.set(session, sessionListeners)
      // A surface that mounts late starts from this session's retained state,
      // so a header switch never shows another session's last batch.
      const cached = last.get(session)
      if (cached !== undefined) listener(cached)
      // An immediate read only for the first mount; it runs as a microtask so a
      // batch of rows mounting together still sends one request. Later rows join
      // the next tick.
      if (first) {
        queueMicrotask(() => {
          void poll()
        })
      }
      return () => {
        sessionListeners.delete(listener)
        if (sessionListeners.size === 0) {
          listeners.delete(session)
          last.delete(session)
        }
        if (owner !== undefined && activeOwner === owner) {
          activeOwner = undefined
          activeSession = undefined
        }
      }
    },
    dispose() {
      disposed = true
      listeners.clear()
      last.clear()
      activeSession = undefined
      activeOwner = undefined
      if (timer !== undefined) clearTimer(timer)
      timer = undefined
      documentLike?.removeEventListener?.('visibilitychange', onVisibility)
    },
  }
}
