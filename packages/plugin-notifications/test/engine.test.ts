import { describe, expect, it } from 'vitest'
import {
  AttentionEngine,
  type AttentionFacts,
  BURST_WINDOW_MS,
  FINISH_DEBOUNCE_MS,
  type SessionObservation,
} from '../src/client/engine.ts'

const T0 = 1_000_000

function facts(over: Partial<AttentionFacts> = {}): AttentionFacts {
  return {
    enabled: true,
    sound: true,
    system: true,
    notificationPermission: 'granted',
    hasNotification: true,
    audioUnlocked: true,
    hasAudio: true,
    focused: false,
    conversationPanel: true,
    visibleSessionId: undefined,
    ...over,
  }
}

function root(
  id: string,
  running: boolean,
  extra: Partial<SessionObservation> = {},
): SessionObservation {
  return { id, running, ...extra }
}

function harness(base: Partial<AttentionFacts> = {}): {
  engine: AttentionEngine
  at: (time: number) => void
  observe: (rows: readonly SessionObservation[], live?: Partial<AttentionFacts>) => unknown[]
  flush: (live?: Partial<AttentionFacts>) => unknown[]
} {
  let now = T0
  const engine = new AttentionEngine(() => now)
  const liveFacts = (live: Partial<AttentionFacts>): AttentionFacts => facts({ ...base, ...live })
  return {
    engine,
    at: (time) => {
      now = time
    },
    observe: (rows, live = {}) => engine.observe(rows, liveFacts(live)),
    flush: (live = {}) => engine.flush(liveFacts(live)),
  }
}

describe('finished edge', () => {
  it('signals a stop after the debounce and the coalescing window', () => {
    const h = harness()
    h.at(T0)
    h.observe([root('s1', false)])
    h.observe([root('s1', true)])
    h.at(T0 + 1000)
    expect(h.observe([root('s1', false)])).toEqual([])
    h.at(T0 + 1000 + FINISH_DEBOUNCE_MS)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace()).toEqual({ sessions: ['s1'], count: 1 })
    h.at(T0 + 1000 + FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    const events = h.flush()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      kind: 'finished',
      sessionIds: ['s1'],
      channels: { notice: false, system: true, sound: false },
    })
  })

  it('creates no edge from a first snapshot that is already stopped', () => {
    const h = harness()
    expect(h.observe([root('s1', false)])).toEqual([])
    h.at(T0 + 60_000)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace().count).toBe(0)
  })

  it('counts a turn already running at the first observation as long', () => {
    const h = harness()
    h.at(T0)
    h.observe([root('s1', true)])
    h.at(T0 + 2000)
    h.observe([root('s1', false)])
    h.at(T0 + 2000 + FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    const events = h.flush()
    expect(events[0]).toMatchObject({
      kind: 'finished',
      channels: { notice: false, system: true, sound: true },
    })
  })

  it('invalidates a pending signal when the turn restarts inside the window', () => {
    const h = harness()
    h.observe([root('s1', false)])
    h.at(T0 + 100)
    h.observe([root('s1', true)])
    h.at(T0 + 500)
    h.observe([root('s1', false)])
    h.at(T0 + 1000)
    const restarted = h.observe([root('s1', true)])
    expect(restarted).toEqual([])
    h.at(T0 + 3000)
    const stoppedAgain = h.observe([root('s1', false)])
    expect(stoppedAgain).toEqual([])

    h.at(T0 + 3000 + FINISH_DEBOUNCE_MS - 1)
    expect(h.flush()).toEqual([])
    h.at(T0 + 3000 + FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    const events = h.flush()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ kind: 'finished', sessionIds: ['s1'] })
  })
})

describe('root sessions only', () => {
  it('does not signal a projected child row', () => {
    const h = harness()
    h.observe([root('child', true, { parentId: 'parent', origin: 'subagent' })])
    h.observe([root('child', false, { parentId: 'parent', origin: 'subagent' })])
    h.at(T0 + 60_000)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace().count).toBe(0)
  })

  it('treats a seeded fork without lineage as a root', () => {
    const h = harness()
    h.observe([root('fork', true)])
    h.observe([root('fork', false)])
    h.at(T0 + 60_000)
    expect(h.flush()).toEqual([expect.objectContaining({ kind: 'finished', sessionIds: ['fork'] })])
  })
})

describe('pending interactions', () => {
  it('signals a matching key once and closes it when the interaction disappears', () => {
    const h = harness({ focused: true, visibleSessionId: 'other' })
    const interaction = { key: 'a', kind: 'approval' }
    const opened = h.observe([root('s1', true, { pendingInteraction: interaction })])
    expect(opened).toEqual([
      expect.objectContaining({
        kind: 'waiting',
        sessionId: 's1',
        key: 'a',
        channels: { notice: true, system: false, sound: true },
      }),
    ])
    expect(h.engine.trace().count).toBe(1)
    expect(h.observe([root('s1', true, { pendingInteraction: interaction })])).toEqual([])
    const closed = h.observe([root('s1', true)])
    expect(closed).toEqual([{ kind: 'waiting-closed', sessionId: 's1', key: 'a' }])
    expect(h.engine.trace().count).toBe(0)
  })

  it('replaces approval A with question B and keeps one notice for B', () => {
    const h = harness({ focused: true, visibleSessionId: 'other' })
    h.observe([root('s1', true, { pendingInteraction: { key: 'a', kind: 'approval' } })])
    const events = h.observe([
      root('s1', true, { pendingInteraction: { key: 'b', kind: 'question' } }),
    ])
    expect(events).toEqual([
      { kind: 'waiting-closed', sessionId: 's1', key: 'a' },
      expect.objectContaining({ kind: 'waiting', key: 'b', interactionKind: 'question' }),
    ])
    expect(h.engine.trace()).toEqual({ sessions: ['s1'], count: 1 })
  })

  it('keeps a waiting trace after viewing and clears it when answered', () => {
    const h = harness()
    h.observe([root('s1', true, { pendingInteraction: { key: 'a', kind: 'approval' } })])
    const viewing = {
      focused: true,
      conversationPanel: true,
      visibleSessionId: 's1',
    }
    expect(h.observe([root('s1', true, { pendingInteraction: { key: 'a' } })], viewing)).toEqual([])
    expect(h.engine.trace().count).toBe(1)
    h.observe([root('s1', true)], viewing)
    expect(h.engine.trace().count).toBe(0)
  })

  it('stays silent for a waiting interaction in the session the owner is viewing', () => {
    const h = harness({ focused: true, conversationPanel: true, visibleSessionId: 's1' })
    const events = h.observe([
      root('s1', true, { pendingInteraction: { key: 'a', kind: 'approval' } }),
    ])
    expect(events).toEqual([])
    expect(h.engine.trace().count).toBe(0)
  })

  it('uses only the OS channel for an unfocused waiting interaction', () => {
    const h = harness()
    const events = h.observe([
      root('s1', true, { pendingInteraction: { key: 'a', kind: 'question' } }),
    ])
    expect(events).toEqual([
      expect.objectContaining({
        kind: 'waiting',
        channels: { notice: false, system: true, sound: true },
      }),
    ])
  })

  it('uses the in-app notice when permission is denied and the interaction waits', () => {
    const h = harness({ notificationPermission: 'denied' })
    const events = h.observe([
      root('s1', true, { pendingInteraction: { key: 'a', kind: 'approval' } }),
    ])
    expect(events).toEqual([
      expect.objectContaining({
        kind: 'waiting',
        channels: { notice: true, system: false, sound: true },
      }),
    ])
  })
})

describe('channel precedence', () => {
  it('stays silent when the focused client shows the finished conversation', () => {
    const h = harness({ focused: true, conversationPanel: true, visibleSessionId: 's1' })
    h.observe([root('s1', true)])
    h.observe([root('s1', false)])
    h.at(T0 + 60_000)
    expect(h.flush()).toEqual([])
    expect(h.engine.trace().count).toBe(0)
  })

  it('uses the notice and the sound for a focused client on another session', () => {
    const h = harness({ focused: true, conversationPanel: true, visibleSessionId: 'other' })
    h.observe([root('s1', true)])
    h.observe([root('s1', false)])
    h.at(T0 + 2 * FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush()).toEqual([
      expect.objectContaining({
        kind: 'finished',
        channels: { notice: true, system: false, sound: true },
      }),
    ])
  })

  it('uses the notice and the sound when the focused client shows another panel', () => {
    const h = harness({ focused: true, conversationPanel: false, visibleSessionId: 's1' })
    h.observe([root('s1', true)])
    h.observe([root('s1', false)])
    h.at(T0 + 2 * FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush()).toEqual([
      expect.objectContaining({
        kind: 'finished',
        channels: { notice: true, system: false, sound: true },
      }),
    ])
  })

  it('falls back to the in-app notice when permission is unset and the sound is locked', () => {
    const h = harness({
      notificationPermission: 'default',
      audioUnlocked: false,
    })
    h.observe([root('s1', true)])
    h.observe([root('s1', false)])
    h.at(T0 + 2 * FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush()).toEqual([
      expect.objectContaining({
        kind: 'finished',
        channels: { notice: true, system: false, sound: false },
      }),
    ])
    expect(h.engine.trace().count).toBe(1)
  })

  it('falls back to the in-app notice when permission is denied', () => {
    const h = harness({ notificationPermission: 'denied' })
    h.observe([root('s1', true)])
    h.observe([root('s1', false)])
    h.at(T0 + 2 * FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush()).toEqual([
      expect.objectContaining({
        kind: 'finished',
        channels: { notice: true, system: false, sound: true },
      }),
    ])
  })
})

describe('bursts and the rate limit', () => {
  it('coalesces several short finished turns into one summary without a sound', () => {
    const h = harness()
    const ids = ['a', 'b', 'c']
    const stopped = ids.map((id) => root(id, false))
    h.observe(stopped)
    h.observe(ids.map((id) => root(id, true)))
    h.observe(stopped)
    h.at(T0 + FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush()).toEqual([
      expect.objectContaining({
        kind: 'finished',
        sessionIds: ['a', 'b', 'c'],
        channels: { notice: false, system: true, sound: false },
      }),
    ])
  })

  it('plays one sound for a burst with one long turn', () => {
    const h = harness()
    h.observe([root('long', true), root('short', false)])
    h.observe([root('long', true), root('short', true)])
    h.observe([root('long', false), root('short', false)])
    h.at(T0 + FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush()).toEqual([
      expect.objectContaining({
        kind: 'finished',
        sessionIds: ['long', 'short'],
        channels: { notice: false, system: true, sound: true },
      }),
    ])
  })

  it('plays one sound for a mixed burst of a short finish and two approvals', () => {
    const h = harness()
    const finished = root('s1', false)
    h.observe([finished])
    h.observe([root('s1', true)])
    h.observe([finished])
    const events = [
      ...h.observe([
        finished,
        root('s2', true, { pendingInteraction: { key: 'a', kind: 'approval' } }),
        root('s3', true, { pendingInteraction: { key: 'b', kind: 'question' } }),
      ]),
    ]
    h.at(T0 + FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    events.push(...h.flush())
    expect(events.filter((event) => (event as { kind: string }).kind === 'waiting')).toHaveLength(2)
    expect(events.filter((event) => (event as { kind: string }).kind === 'finished')).toHaveLength(
      1,
    )
    expect(
      events.filter((event) => (event as { channels: { sound: boolean } }).channels.sound === true),
    ).toHaveLength(1)
  })

  it('rate-limits a second waiting sound', () => {
    const h = harness({ focused: true, visibleSessionId: 'other' })
    const events = h.observe([
      root('s1', true, { pendingInteraction: { key: 'a', kind: 'approval' } }),
      root('s2', true, { pendingInteraction: { key: 'b', kind: 'question' } }),
    ])
    expect(
      events.map((event) => (event as { channels: { sound: boolean } }).channels.sound),
    ).toEqual([true, false])
  })
})

describe('delivery-time recheck', () => {
  it('drops a session viewed before the burst fires', () => {
    const h = harness()
    h.observe([root('s1', true)])
    h.observe([root('s1', false)])
    h.at(T0 + FINISH_DEBOUNCE_MS)
    h.flush()
    expect(h.engine.trace().count).toBe(1)
    h.engine.markViewed('s1')
    expect(h.engine.trace().count).toBe(0)
    h.at(T0 + FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush()).toEqual([])
  })

  it('keeps a session opened and left again out of the burst', () => {
    const h = harness()
    const stopped = [root('a', false), root('b', false)]
    h.observe([root('a', true), root('b', true)])
    h.observe(stopped)
    h.at(T0 + FINISH_DEBOUNCE_MS)
    h.flush()
    h.observe(stopped, { focused: true, conversationPanel: true, visibleSessionId: 'a' })
    h.observe([...stopped, root('c', false)], {
      focused: true,
      conversationPanel: true,
      visibleSessionId: 'c',
    })
    h.at(T0 + FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush()).toEqual([expect.objectContaining({ kind: 'finished', sessionIds: ['b'] })])
  })

  it('delivers nothing when the master switch is disabled before the burst fires', () => {
    const h = harness()
    h.observe([root('s1', true)])
    h.observe([root('s1', false)])
    h.at(T0 + FINISH_DEBOUNCE_MS)
    h.flush()
    h.observe([root('s1', false)], { enabled: false })
    h.at(T0 + FINISH_DEBOUNCE_MS + BURST_WINDOW_MS)
    expect(h.flush({ enabled: false })).toEqual([])
    expect(h.engine.trace().count).toBe(0)
  })

  it('suppresses every channel while the master switch is off', () => {
    const h = harness()
    const events = h.observe([root('s1', true, { pendingInteraction: { key: 'a' } })], {
      enabled: false,
    })
    expect(events).toEqual([])
    h.observe([root('s1', false)], { enabled: false })
    h.at(T0 + 60_000)
    expect(h.flush({ enabled: false })).toEqual([])
    expect(h.engine.trace().count).toBe(0)
  })
})
