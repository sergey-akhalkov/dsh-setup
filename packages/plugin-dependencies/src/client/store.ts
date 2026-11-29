/**
 * The page's one data store: the initial check runs from the client
 * registration, a plain page load shares it, and an explicit check starts a
 * new one. A failed later check keeps the previous snapshot visible.
 */

import { decodeSnapshot, type WireSnapshot } from './wire.ts'

/** One immutable store state. */
export interface StoreState {
  readonly phase: 'loading' | 'ready' | 'error'
  readonly data: WireSnapshot | null
  readonly error: string | null
  readonly checking: boolean
}

/** The observable store the slot hook reads. */
export interface DependenciesStore {
  getSnapshot(): StoreState
  subscribe(listener: () => void): () => void
  /** Start the initial check once; a completed or in-flight load is shared. */
  load(): Promise<void>
  /** Start one new check and return when it settles. */
  refresh(): Promise<void>
}

/** The request function the store calls; injected so tests never use the network. */
export type SnapshotRequest = (refresh: boolean) => Promise<unknown>

/** Build the store over one request seam. */
export function createDependenciesStore(request: SnapshotRequest): DependenciesStore {
  let state: StoreState = { phase: 'loading', data: null, error: null, checking: false }
  const listeners = new Set<() => void>()
  let inflight: Promise<void> | undefined
  let loaded = false

  const update = (next: StoreState): void => {
    // Every field that changes creates a new object; an identical state never
    // re-renders and would leave a stale hook snapshot in place.
    if (
      next.phase === state.phase &&
      next.data === state.data &&
      next.error === state.error &&
      next.checking === state.checking
    ) {
      return
    }
    state = next
    for (const listener of listeners) listener()
  }

  const run = (refresh: boolean): Promise<void> => {
    if (inflight !== undefined && !refresh) return inflight
    const before = state
    if (before.data === null && before.phase !== 'ready') {
      update({ ...before, phase: 'loading', checking: true })
    } else {
      update({ ...before, checking: true, error: null })
    }
    const attempt = request(refresh)
      .then((value) => {
        const decoded = decodeSnapshot(value)
        if (decoded === undefined) {
          update({
            phase: state.data === null ? 'error' : 'ready',
            data: state.data,
            error: 'The check returned an unreadable result.',
            checking: false,
          })
          return
        }
        update({ phase: 'ready', data: decoded, error: null, checking: false })
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        update({
          phase: state.data === null ? 'error' : 'ready',
          data: state.data,
          error: message,
          checking: false,
        })
      })
      .finally(() => {
        inflight = undefined
      })
    inflight = attempt
    return attempt
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    load() {
      if (loaded) return Promise.resolve()
      loaded = true
      return run(false)
    },
    refresh() {
      loaded = true
      return run(true)
    },
  }
}
