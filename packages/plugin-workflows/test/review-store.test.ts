import { describe, expect, it } from 'vitest'
import {
  createLiveReviewStore,
  decodeLiveReviews,
  LIVE_REVIEWS_PATH,
  type LiveReviewEntry,
  liveReviewsUrl,
  liveSessions,
  MAX_LIVE_SESSIONS,
} from '../src/client/review-store.ts'

/**
 * The shared sidebar poll: one batched read for every mounted row, last state
 * kept on a failed read, and no request while the document is hidden.
 */

function entry(session: string, overrides: Partial<LiveReviewEntry> = {}): LiveReviewEntry {
  return {
    session,
    runId: `run-${session}`,
    change: 'show-review-status',
    definition: 'task-review',
    unit: 'tasks',
    label: '1. Lane',
    state: 'live',
    attempt: 1,
    since: '2026-11-19T10:00:00.000Z',
    ...overrides,
  }
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** A manual clock: one scheduled callback at a time, run only by `tick`. */
function clock(): {
  setTimer: (callback: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
  tick: () => Promise<void>
} {
  let pending: (() => void) | undefined
  return {
    setTimer: (callback: () => void) => {
      pending = callback
      return callback
    },
    clearTimer: () => {
      pending = undefined
    },
    tick: async () => {
      const callback = pending
      pending = undefined
      callback?.()
      await flush()
    },
  }
}

describe('live review wire', () => {
  it('decodes a valid body and drops malformed entries without failing the read', () => {
    const decoded = decodeLiveReviews({
      live: [
        entry('session-a'),
        entry('session-a', { label: undefined, state: 'waiting' }),
        { session: 'session-b', change: 'auth' },
        entry('session-c', { state: 'orphaned' as never }),
        entry('session-d', { attempt: 0 }),
        entry('session-e', { runId: '' }),
        entry('', {}),
      ],
    })
    expect(decoded).toEqual([
      entry('session-a'),
      entry('session-a', { label: undefined, state: 'waiting' }),
    ])
    // The durable run id is what a settlement comparison keys on.
    expect(decoded[0]?.runId).toBe('run-session-a')
    expect(decodeLiveReviews({ live: 'nope' })).toEqual([])
    expect(decodeLiveReviews(undefined)).toEqual([])
  })

  it('dedupes session ids, drops empties, and caps the list', () => {
    expect(liveSessions(['a', 'b', 'a', '', 'c'])).toEqual(['a', 'b', 'c'])
    const many = Array.from({ length: MAX_LIVE_SESSIONS + 5 }, (_, index) => `s-${index}`)
    expect(liveSessions(many)).toHaveLength(MAX_LIVE_SESSIONS)
  })

  it('reserves the active session and rotates the remaining places', () => {
    const sidebar = Array.from({ length: MAX_LIVE_SESSIONS }, (_, index) => `s-${index}`)
    const first = liveSessions([...sidebar, 'header'], 'header', 0)
    expect(first[0]).toBe('header')
    expect(first).toHaveLength(MAX_LIVE_SESSIONS)
    expect(new Set(first).size).toBe(MAX_LIVE_SESSIONS)
    // The next batch starts at the first subscriber the reserved place displaced.
    const second = liveSessions([...sidebar, 'header'], 'header', MAX_LIVE_SESSIONS - 1)
    expect(second[0]).toBe('header')
    expect(second[1]).toBe(`s-${MAX_LIVE_SESSIONS - 1}`)
    // A session that is only a sidebar subscriber is rotated in, not reserved.
    expect(liveSessions(['a', 'b', 'c'], undefined, 1)).toEqual(['b', 'c', 'a'])
  })

  it('builds the batch URL under the liveness route', () => {
    expect(liveReviewsUrl(['a b', 'c'])).toBe(`${LIVE_REVIEWS_PATH}?sessions=a%20b,c`)
  })
})

describe('live review store', () => {
  it('sends one batched read for the mounted rows and splits the entries', async () => {
    const manual = clock()
    const urls: string[] = []
    const store = createLiveReviewStore({
      fetch: async (url) => {
        urls.push(url)
        return { live: [entry('session-a'), entry('session-b')] }
      },
      setTimer: manual.setTimer,
      clearTimer: manual.clearTimer,
    })
    const seenA: LiveReviewEntry[][] = []
    const seenB: LiveReviewEntry[][] = []
    store.subscribe('session-a', (entries) => seenA.push([...entries]))
    store.subscribe('session-b', (entries) => seenB.push([...entries]))
    await flush()
    expect(urls).toHaveLength(1)
    expect(urls[0]).toBe(`${LIVE_REVIEWS_PATH}?sessions=session-a,session-b`)
    expect(seenA.at(-1)?.map((value) => value.session)).toEqual(['session-a'])
    expect(seenB.at(-1)?.map((value) => value.session)).toEqual(['session-b'])
    store.dispose()
  })

  it('keeps the header session in the next batch and never starves a sidebar subscriber', async () => {
    const batchOf = (url: string): string[] =>
      (new URL(url, 'http://localhost').searchParams.get('sessions') ?? '').split(',')
    const sidebar = Array.from({ length: 100 }, (_, index) => `s-${index}`)

    // The header mounts last: its session is already subscribed by a sidebar row.
    const after = clock()
    const afterUrls: string[] = []
    const afterStore = createLiveReviewStore({
      fetch: async (url) => {
        afterUrls.push(url)
        return { live: [] }
      },
      setTimer: after.setTimer,
      clearTimer: after.clearTimer,
    })
    for (const session of sidebar) afterStore.subscribe(session, () => undefined)
    // A sidebar row for the header's session exists before the header itself.
    afterStore.subscribe('header', () => undefined)
    afterStore.subscribe('header', () => undefined, { active: true })
    await flush()
    const batches = [batchOf(afterUrls[0] as string)]
    await after.tick()
    batches.push(batchOf(afterUrls[1] as string))
    await after.tick()
    batches.push(batchOf(afterUrls[2] as string))
    for (const batch of batches) {
      expect(batch[0]).toBe('header')
      expect(batch).toHaveLength(MAX_LIVE_SESSIONS)
    }
    // Three bounded batches cover every subscribed session at least once.
    expect(new Set(batches.flat()).size).toBe(101)
    afterStore.dispose()

    // The header mounts first: its session is reserved in the first batch too.
    const before = clock()
    const beforeUrls: string[] = []
    const beforeStore = createLiveReviewStore({
      fetch: async (url) => {
        beforeUrls.push(url)
        return { live: [] }
      },
      setTimer: before.setTimer,
      clearTimer: before.clearTimer,
    })
    beforeStore.subscribe('header', () => undefined, { active: true })
    for (const session of sidebar) beforeStore.subscribe(session, () => undefined)
    await flush()
    expect(batchOf(beforeUrls[0] as string)).toContain('header')
    beforeStore.dispose()
  })

  it('keeps the last state on a failed read and stops after dispose', async () => {
    const manual = clock()
    let fail = false
    const store = createLiveReviewStore({
      fetch: async () => {
        if (fail) throw new Error('the host is unreachable')
        return { live: [entry('session-a')] }
      },
      setTimer: manual.setTimer,
      clearTimer: manual.clearTimer,
    })
    const seen: LiveReviewEntry[][] = []
    store.subscribe('session-a', (entries) => seen.push([...entries]))
    await flush()
    expect(seen).toHaveLength(1)
    fail = true
    await manual.tick()
    await manual.tick()
    // The failed reads publish nothing and keep the last state.
    expect(seen).toHaveLength(1)
    fail = false
    await manual.tick()
    expect(seen).toHaveLength(2)
    expect(seen[1]).toEqual(seen[0])
    store.dispose()
    await manual.tick()
    expect(seen).toHaveLength(2)
  })

  it('serializes reads so a superseded response cannot restore a settled state', async () => {
    const manual = clock()
    let resolveFirst: ((value: unknown) => void) | undefined
    let calls = 0
    const store = createLiveReviewStore({
      fetch: () => {
        calls += 1
        if (calls === 1) {
          return new Promise<unknown>((resolve) => {
            resolveFirst = resolve
          })
        }
        return Promise.resolve({ live: [] })
      },
      setTimer: manual.setTimer,
      clearTimer: manual.clearTimer,
    })
    const seen: LiveReviewEntry[][] = []
    store.subscribe('session-a', (entries) => seen.push([...entries]))
    await flush()
    expect(calls).toBe(1)
    // The interval fires while the first read is in flight: no second request
    // starts, so an older response can never overwrite a newer one.
    await manual.tick()
    await manual.tick()
    expect(calls).toBe(1)
    resolveFirst?.({ live: [entry('session-a')] })
    await flush()
    expect(seen.at(-1)?.map((value) => value.state)).toEqual(['live'])
    // The next read carries the settled state and stays.
    await manual.tick()
    expect(seen.at(-1)).toEqual([])
    store.dispose()
  })

  it('pauses while hidden and reads once on the visibility edge', async () => {
    const manual = clock()
    const urls: string[] = []
    let visibilityState: string = 'hidden'
    const listeners: Array<() => void> = []
    const store = createLiveReviewStore({
      fetch: async (url) => {
        urls.push(url)
        return { live: [entry('session-a')] }
      },
      setTimer: manual.setTimer,
      clearTimer: manual.clearTimer,
      document: {
        get visibilityState() {
          return visibilityState
        },
        addEventListener: (type, listener) => {
          if (type === 'visibilitychange') listeners.push(listener)
        },
        removeEventListener: () => {},
      },
    })
    store.subscribe('session-a', () => undefined)
    await flush()
    expect(urls).toHaveLength(0)
    await manual.tick()
    expect(urls).toHaveLength(0)
    visibilityState = 'visible'
    for (const listener of listeners) listener()
    await flush()
    expect(urls).toHaveLength(1)
    store.dispose()
  })
})
