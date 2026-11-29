/**
 * The in-application notice stack: sticky waiting entries keyed by session and
 * interaction, expiring finished and summary entries. The store owns lifetimes;
 * the overlay component only renders and routes an activation.
 */

/** A finished notice disappears after this display duration; its trace remains. */
export const FINISHED_NOTICE_MS = 8000

/** One notice kind: a waiting interaction, one finished session, or a summary. */
export type NoticeKind = 'waiting' | 'finished' | 'summary'

/** One entry the overlay renders. */
export interface NoticeEntry {
  readonly id: string
  readonly kind: NoticeKind
  readonly sessionId?: string
  readonly interactionKey?: string
  readonly interactionKind?: string
  readonly title: string
  readonly count?: number
  readonly expiresAt?: number
}

/** The overlay snapshot. */
export interface NoticeState {
  readonly entries: readonly NoticeEntry[]
}

/** The observable notice stack. */
export interface NoticeStore {
  getSnapshot(): NoticeState
  subscribe(listener: () => void): () => void
  waiting(sessionId: string, key: string, kind: string | undefined, title: string): void
  closeWaiting(sessionId: string, key: string): void
  finished(
    sessionIds: readonly string[],
    titles: Readonly<Record<string, string>>,
    now: number,
  ): void
  remove(id: string): void
  expire(now: number): void
  nextDue(): number | undefined
  clear(): void
}

const EMPTY: NoticeState = Object.freeze({ entries: [] })

function waitingId(sessionId: string): string {
  return `waiting:${sessionId}`
}

/** Build an empty notice stack. */
export function createNoticeStore(): NoticeStore {
  let state = EMPTY
  const listeners = new Set<() => void>()
  const publish = (entries: readonly NoticeEntry[]): void => {
    state = entries.length === 0 ? EMPTY : Object.freeze({ entries: Object.freeze([...entries]) })
    for (const listener of listeners) listener()
  }
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    waiting(sessionId, key, interactionKind, title) {
      const entry: NoticeEntry = {
        id: waitingId(sessionId),
        kind: 'waiting',
        sessionId,
        interactionKey: key,
        interactionKind,
        title,
      }
      publish([...state.entries.filter((item) => item.id !== entry.id), entry])
    },
    closeWaiting(sessionId, key) {
      const id = waitingId(sessionId)
      const found = state.entries.find((item) => item.id === id)
      if (found?.interactionKey !== key) return
      publish(state.entries.filter((item) => item.id !== id))
    },
    finished(sessionIds, titles, now) {
      const expiresAt = now + FINISHED_NOTICE_MS
      const entries: NoticeEntry[] =
        sessionIds.length === 1
          ? [
              {
                id: `finished:${sessionIds[0] ?? ''}:${String(now)}`,
                kind: 'finished',
                sessionId: sessionIds[0],
                title: titles[sessionIds[0] ?? ''] ?? '',
                expiresAt,
              },
            ]
          : [
              {
                id: `summary:${String(now)}`,
                kind: 'summary',
                title: '',
                count: sessionIds.length,
                expiresAt,
              },
            ]
      publish([...state.entries, ...entries])
    },
    remove(id) {
      publish(state.entries.filter((item) => item.id !== id))
    },
    expire(now) {
      const kept = state.entries.filter(
        (item) => item.expiresAt === undefined || item.expiresAt > now,
      )
      if (kept.length !== state.entries.length) publish(kept)
    },
    nextDue() {
      let due: number | undefined
      for (const entry of state.entries) {
        if (entry.expiresAt === undefined) continue
        if (due === undefined || entry.expiresAt < due) due = entry.expiresAt
      }
      return due
    },
    clear() {
      if (state.entries.length > 0) publish([])
    },
  }
}
