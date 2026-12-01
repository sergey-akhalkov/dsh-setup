import { describe, expect, it } from 'vitest'
import {
  createLiveReviewStore,
  decodeLiveReviews,
  decodeReviewFeed,
  LIVE_REVIEWS_PATH,
  type LiveReviewEntry,
  liveReviewsUrl,
  liveSessions,
  MAX_LIVE_SESSIONS,
  type ReviewEntry,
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

  it('decodes the settled tail once, keeps a live row ahead of its settlement', () => {
    const settled = {
      ...entry('session-a'),
      runId: 'run-settled',
      state: 'settled',
      title: 'Task review',
      verdict: 'FINDINGS',
      findings: 2,
      classes: [{ class: 'state-persistence', count: 2 }],
      settledAt: '2026-11-19T10:01:00.000Z',
    }
    const running = entry('session-a', {
      title: 'Task review',
      prompt: 'Review the checked task.',
    })
    const feed = decodeReviewFeed({ live: [running], settled: [settled] })
    expect(feed.map((row) => row.state)).toEqual(['live', 'settled'])
    expect(feed[0]).toMatchObject({
      title: 'Task review',
      prompt: 'Review the checked task.',
    })
    expect(feed[1]).toMatchObject({
      runId: 'run-settled',
      title: 'Task review',
      verdict: 'FINDINGS',
      findings: 2,
      classes: [{ class: 'state-persistence', count: 2 }],
      settledAt: '2026-11-19T10:01:00.000Z',
    })
    // The same run still in both arrays is one live row, not two rows.
    expect(
      decodeReviewFeed({
        live: [entry('session-a', { runId: 'run-settled' })],
        settled: [settled],
      }).map((row) => row.state),
    ).toEqual(['live'])
    // Another unit of that run stays visible beside the live phase.
    expect(
      decodeReviewFeed({
        live: [entry('session-a', { runId: 'run-settled', unit: 'integration' })],
        settled: [settled],
      }).map((row) => row.state),
    ).toEqual(['live', 'settled'])
    // A malformed settlement is dropped without affecting the live half.
    expect(
      decodeReviewFeed({
        live: [running],
        settled: [
          { ...settled, verdict: 'MAYBE' },
          { ...settled, findings: -1 },
          { ...settled, classes: 'nope' },
        ],
      }),
    ).toEqual([running])
  })

  it('decodes a due unit with no run or verdict and drops a malformed one', () => {
    const due = {
      session: 'session-a',
      sessions: ['session-a', 'session-b'],
      change: 'show-review-status',
      definition: 'integration-review',
      unit: 'integration',
      title: 'Integration review',
      covered: ['a', 'b'],
      digest: 'd'.repeat(64),
      command:
        'workflows(action: "start", definitionId: "integration-review", change: "show-review-status")',
    }
    expect(
      decodeReviewFeed({ live: [], settled: [], due: [due, { session: 'session-a' }, 'nope'] }),
    ).toEqual([{ state: 'due', ...due }])
    // An absent or malformed due array reads empty without failing the feed.
    expect(decodeReviewFeed({ live: [], due: 'nope' })).toEqual([])
    expect(decodeReviewFeed({ live: [], due: null })).toEqual([])
  })

  it('does not hide an expanded section behind its earlier live review', () => {
    const live = {
      session: 'session-a',
      runId: 'run-1',
      change: 'show-review-status',
      definition: 'task-review',
      unit: 'tasks',
      unitKey: 'section:x',
      covered: ['a'],
      state: 'live',
      attempt: 1,
      since: '2026-01-01T00:00:00.000Z',
    }
    const due = {
      session: 'session-a',
      change: 'show-review-status',
      definition: 'task-review',
      unit: 'tasks',
      unitKey: 'section:x',
      covered: ['a', 'b'],
      command:
        'workflows(action: "start", definitionId: "task-review", change: "show-review-status")',
    }
    // A live run of the earlier task does not cover the grown section.
    expect(
      decodeReviewFeed({ live: [live], settled: [], due: [due] }).filter(
        (entry) => entry.state === 'due',
      ),
    ).toHaveLength(1)
    // A live run covering exactly the due set still covers it.
    expect(
      decodeReviewFeed({ live: [live], settled: [], due: [{ ...due, covered: ['a'] }] }).filter(
        (entry) => entry.state === 'due',
      ),
    ).toHaveLength(0)
  })

  it('turns a due unit into its one live row after the explicit start', () => {
    const due = {
      session: 'session-a',
      change: 'show-review-status',
      definition: 'integration-review',
      unit: 'integration',
      command:
        'workflows(action: "start", definitionId: "integration-review", change: "show-review-status")',
    }
    const started = entry('session-a', {
      change: due.change,
      definition: due.definition,
      unit: 'integration',
      label: undefined,
    })
    // The due row gives way to the live row for the same unit, never both.
    expect(decodeReviewFeed({ live: [started], due: [due] })).toEqual([started])
    // A different due unit stays visible beside the live row.
    const spec = { ...due, definition: 'spec-review', unit: 'spec' }
    expect(decodeReviewFeed({ live: [started], due: [spec] }).map((row) => row.state)).toEqual([
      'live',
      'due',
    ])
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
    const seenA: ReviewEntry[][] = []
    const seenB: ReviewEntry[][] = []
    store.subscribe('session-a', (entries) => seenA.push([...entries]))
    store.subscribe('session-b', (entries) => seenB.push([...entries]))
    await flush()
    expect(urls).toHaveLength(1)
    expect(urls[0]).toBe(`${LIVE_REVIEWS_PATH}?sessions=session-a,session-b`)
    expect(seenA.at(-1)?.map((value) => value.session)).toEqual(['session-a'])
    expect(seenB.at(-1)?.map((value) => value.session)).toEqual(['session-b'])
    store.dispose()
  })

  it('publishes a due row to the session that owns it', async () => {
    const manual = clock()
    const store = createLiveReviewStore({
      fetch: async () => ({
        live: [],
        due: [
          {
            session: 'session-a',
            change: 'show-review-status',
            definition: 'integration-review',
            unit: 'integration',
            command:
              'workflows(action: "start", definitionId: "integration-review", change: "show-review-status")',
          },
        ],
      }),
      setTimer: manual.setTimer,
      clearTimer: manual.clearTimer,
    })
    const seenA: ReviewEntry[][] = []
    const seenB: ReviewEntry[][] = []
    store.subscribe('session-a', (entries) => seenA.push([...entries]))
    store.subscribe('session-b', (entries) => seenB.push([...entries]))
    await flush()
    expect(seenA.at(-1)?.map((entry) => entry.state)).toEqual(['due'])
    expect(seenB.at(-1)).toEqual([])
    store.dispose()
  })

  it('publishes one shared due row to every session that observed it', async () => {
    const manual = clock()
    const store = createLiveReviewStore({
      fetch: async () => ({
        live: [],
        due: [
          {
            session: 'session-a',
            sessions: ['session-a', 'session-b'],
            change: 'show-review-status',
            definition: 'integration-review',
            unit: 'integration',
            command:
              'workflows(action: "start", definitionId: "integration-review", change: "show-review-status")',
          },
        ],
      }),
      setTimer: manual.setTimer,
      clearTimer: manual.clearTimer,
    })
    const seenA: ReviewEntry[][] = []
    const seenB: ReviewEntry[][] = []
    store.subscribe('session-a', (entries) => seenA.push([...entries]))
    store.subscribe('session-b', (entries) => seenB.push([...entries]))
    await flush()
    expect(seenA.at(-1)?.map((entry) => entry.state)).toEqual(['due'])
    expect(seenB.at(-1)?.map((entry) => entry.state)).toEqual(['due'])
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
    // The header's session also has a sidebar row, and 100 other sessions stay
    // mounted across the inspected batches.
    const unsubscribeHeaderSidebar = beforeStore.subscribe('header', () => undefined)
    for (const session of sidebar) beforeStore.subscribe(session, () => undefined)
    await flush()
    const beforeBatches = [batchOf(beforeUrls[0] as string)]
    unsubscribeHeaderSidebar()
    await before.tick()
    beforeBatches.push(batchOf(beforeUrls[1] as string))
    await before.tick()
    beforeBatches.push(batchOf(beforeUrls[2] as string))
    for (const batch of beforeBatches) {
      expect(batch[0]).toBe('header')
      expect(batch).toHaveLength(MAX_LIVE_SESSIONS)
    }
    // Three bounded batches cover the header plus every sidebar session once.
    expect(new Set(beforeBatches.flat()).size).toBe(101)
    beforeStore.dispose()
  })

  it('keeps the header reservation when a sidebar row for the same session unmounts', async () => {
    const batchOf = (url: string): string[] =>
      (new URL(url, 'http://localhost').searchParams.get('sessions') ?? '').split(',')
    const manual = clock()
    const urls: string[] = []
    const store = createLiveReviewStore({
      fetch: async (url) => {
        urls.push(url)
        return { live: [] }
      },
      setTimer: manual.setTimer,
      clearTimer: manual.clearTimer,
    })
    // The header mounts first and a sidebar row for its session mounts beside it.
    const unsubscribeHeader = store.subscribe('header', () => undefined, { active: true })
    const unsubscribeSidebar = store.subscribe('header', () => undefined)
    await flush()
    expect(batchOf(urls[0] as string)[0]).toBe('header')
    // Removing only the sidebar row must not cancel the header's reservation.
    unsubscribeSidebar()
    await manual.tick()
    expect(batchOf(urls[1] as string)[0]).toBe('header')
    await manual.tick()
    expect(batchOf(urls[2] as string)[0]).toBe('header')
    // The owning header subscription still releases it.
    unsubscribeHeader()
    await manual.tick()
    expect(urls).toHaveLength(3)
    store.dispose()
  })

  it('replays a new subscriber’s own retained batch and never another session’s', async () => {
    const manual = clock()
    let fail = false
    const store = createLiveReviewStore({
      fetch: async (url) => {
        if (fail) throw new Error('the host is unreachable')
        const sessions =
          new URL(url, 'http://localhost').searchParams.get('sessions')?.split(',') ?? []
        return {
          live: sessions.flatMap((session) =>
            session === 'session-a'
              ? [entry('session-a')]
              : session === 'session-b'
                ? [entry('session-b')]
                : [],
          ),
        }
      },
      setTimer: manual.setTimer,
      clearTimer: manual.clearTimer,
    })
    const headerA: string[][] = []
    const stopA = store.subscribe(
      'session-a',
      (entries) => headerA.push(entries.map((e) => e.session)),
      {
        active: true,
      },
    )
    const sidebarB: string[][] = []
    store.subscribe('session-b', (entries) => sidebarB.push(entries.map((e) => e.session)))
    await flush()
    expect(headerA.at(-1)).toEqual(['session-a'])
    expect(sidebarB.at(-1)).toEqual(['session-b'])

    // The header switches A -> B: B's retained batch is replayed at once and
    // A's batch is never shown, even while the next read fails.
    stopA()
    fail = true
    const headerB: string[][] = []
    store.subscribe('session-b', (entries) => headerB.push(entries.map((e) => e.session)), {
      active: true,
    })
    expect(headerB).toEqual([['session-b']])
    await manual.tick()
    expect(headerB).toEqual([['session-b']])

    // A session with no retained batch starts empty: nothing from A leaks.
    const headerC: string[][] = []
    store.subscribe('session-c', (entries) => headerC.push(entries.map((e) => e.session)), {
      active: true,
    })
    await manual.tick()
    expect(headerC).toEqual([])
    store.dispose()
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
    const seen: ReviewEntry[][] = []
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
    const seen: ReviewEntry[][] = []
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
