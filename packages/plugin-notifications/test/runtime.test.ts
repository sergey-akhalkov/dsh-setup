import { afterEach, describe, expect, it, vi } from 'vitest'
import { EN, type Translate } from '../src/client/i18n.ts'
import type { StorageLike } from '../src/client/preferences.ts'
import type { DocumentLike, Runtime, RuntimeOptions, WindowLike } from '../src/client/runtime.ts'
import { createRuntime } from '../src/client/runtime.ts'
import type { Sound } from '../src/client/sound.ts'

const T0 = 1_700_000_000_000

const t: Translate = (key, params) => {
  const template = EN[key] ?? key
  if (params === undefined) return template
  return Object.entries(params).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    template,
  )
}

class FakeNotification {
  static permission = 'granted'
  static readonly instances: FakeNotification[] = []
  static requestPermission = async (): Promise<string> => {
    if (FakeNotification.permission === 'default') FakeNotification.permission = 'granted'
    return FakeNotification.permission
  }
  onclick: (() => void) | null = null
  closed = false
  constructor(
    readonly title: string,
    readonly options: Record<string, unknown>,
  ) {
    FakeNotification.instances.push(this)
  }
  close(): void {
    this.closed = true
  }
}

interface RowState {
  readonly displayTitle?: string
  readonly running?: boolean
  readonly parentId?: string
  readonly origin?: string
  readonly retainedBy?: { readonly mainView?: number }
}

interface StatusEntry {
  readonly running?: boolean
  readonly pendingInteraction?: { readonly key: string; readonly kind?: string }
}

interface HarnessOptions {
  readonly withStatus?: boolean
  readonly rows?: ReadonlyArray<readonly [string, RowState]>
  readonly status?: ReadonlyArray<readonly [string, StatusEntry]>
  readonly focused?: boolean
  readonly hidden?: boolean
  readonly panel?: string | null
  readonly permission?: string
  readonly audioUnlocked?: boolean
  readonly storage?: StorageLike | null
  readonly title?: string
}

function memoryStorage(): StorageLike & { readonly values: Record<string, string> } {
  const values: Record<string, string> = {}
  return {
    values,
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => {
      values[key] = value
    },
  }
}

function harness(options: HarnessOptions = {}) {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  FakeNotification.permission = options.permission ?? 'granted'
  FakeNotification.instances.length = 0
  const focused = { value: options.focused ?? false }
  const panel = { value: options.panel ?? null }
  const unlocked = { value: options.audioUnlocked ?? false }
  const opened: string[] = []
  const focusCalls: number[] = []
  const unlockCalls: number[] = []
  const rows = new Map<string, RowState>(options.rows ?? [])
  const status = new Map<string, StatusEntry>(options.status ?? [])
  const listeners = {
    status: new Set<() => void>(),
    list: new Set<() => void>(),
    panel: new Set<() => void>(),
  }
  const emit = (kind: keyof typeof listeners): void => {
    for (const listener of listeners[kind]) listener()
  }
  const list = {
    getSnapshot: () => ({ ids: [...rows.keys()], byId: Object.fromEntries(rows) }),
    subscribe: (listener: () => void) => {
      listeners.list.add(listener)
      return () => listeners.list.delete(listener)
    },
  }
  const sessionStatus = {
    getSnapshot: () => status,
    subscribe: (listener: () => void) => {
      listeners.status.add(listener)
      return () => listeners.status.delete(listener)
    },
  }
  const panelInfo = {
    getSnapshot: () => ({ activePanelId: panel.value }),
    subscribe: (listener: () => void) => {
      listeners.panel.add(listener)
      return () => listeners.panel.delete(listener)
    },
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'sessions') return { list }
      if (name === 'uiSession') {
        return options.withStatus === false ? undefined : { sessionStatus }
      }
      if (name === 'layout') return { panelInfo }
      if (name === 'uiWorkspace') {
        return {
          openSession: (sessionId: string) => {
            opened.push(sessionId)
          },
        }
      }
      return undefined
    },
  }
  const documentListeners = new Map<string, Set<() => void>>()
  const windowListeners = new Map<string, Set<() => void>>()
  const listen = (
    store: Map<string, Set<() => void>>,
    type: string,
    listener: () => void,
  ): void => {
    const set = store.get(type) ?? new Set()
    set.add(listener)
    store.set(type, set)
  }
  const unlisten = (
    store: Map<string, Set<() => void>>,
    type: string,
    listener: () => void,
  ): void => {
    store.get(type)?.delete(listener)
  }
  const doc: DocumentLike = {
    title: options.title ?? 'Session — DeepSeek Product',
    hasFocus: () => focused.value,
    visibilityState: options.hidden === true ? 'hidden' : 'visible',
    addEventListener: (type, listener) => listen(documentListeners, type, listener),
    removeEventListener: (type, listener) => unlisten(documentListeners, type, listener),
  }
  const page = options.storage === undefined ? memoryStorage() : undefined
  const win: WindowLike = {
    Notification: FakeNotification,
    ...(page === undefined ? {} : { localStorage: page }),
    addEventListener: (type, listener) => listen(windowListeners, type, listener),
    removeEventListener: (type, listener) => unlisten(windowListeners, type, listener),
    focus: () => {
      focusCalls.push(1)
    },
  }
  const sound: Sound = {
    available: true,
    unlocked: () => unlocked.value,
    unlock: () => {
      unlockCalls.push(1)
      unlocked.value = true
    },
    play: vi.fn(),
  }
  const runtimeOptions: RuntimeOptions = {
    translate: t,
    document: doc,
    window: win,
    sound,
    ...(options.storage === undefined ? {} : { storage: options.storage }),
  }
  const runtime: Runtime = createRuntime(ctx, runtimeOptions)
  const stop = runtime.start()
  const fire = (store: Map<string, Set<() => void>>, type: string): void => {
    for (const listener of store.get(type) ?? []) listener()
  }
  return {
    runtime,
    doc,
    win,
    opened,
    focusCalls,
    unlockCalls,
    sound,
    stop,
    setRow(id: string, patch: RowState): void {
      rows.set(id, { ...(rows.get(id) ?? {}), ...patch })
      emit('list')
    },
    removeRow(id: string): void {
      rows.delete(id)
      emit('list')
    },
    setStatus(id: string, entry: StatusEntry | undefined): void {
      if (entry === undefined) status.delete(id)
      else status.set(id, entry)
      emit('status')
    },
    retitle(title: string): void {
      doc.title = title
    },
    setFocused(value: boolean): void {
      focused.value = value
      fire(windowListeners, value ? 'focus' : 'blur')
    },
    setPanel(value: string | null): void {
      panel.value = value
      emit('panel')
    },
    fireDocument(type: string): void {
      fire(documentListeners, type)
    },
    advance(ms: number): void {
      vi.advanceTimersByTime(ms)
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('runtime source and finished delivery', () => {
  it('delivers one finished signal from the sessions.list fallback and no waiting signal', () => {
    const h = harness({
      withStatus: false,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
    })
    h.setRow('s1', { running: false })
    h.advance(2000)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.advance(5000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Session 1')
    expect(FakeNotification.instances[0]?.options.body).toBe('Turn finished')
    expect(h.runtime.notices.getSnapshot().entries).toHaveLength(0)
  })

  it('closes a waiting notice when another client answers, with no new signal', () => {
    const h = harness({
      withStatus: true,
      rows: [
        ['s1', { running: true, displayTitle: 'Session 1' }],
        ['s2', { running: true, displayTitle: 'Session 2', retainedBy: { mainView: 1 } }],
      ],
      status: [['s1', { running: true, pendingInteraction: { key: 'a', kind: 'approval' } }]],
      focused: true,
      panel: null,
      audioUnlocked: true,
    })
    expect(h.runtime.notices.getSnapshot().entries).toHaveLength(1)
    expect(h.runtime.notices.getSnapshot().entries[0]?.interactionKey).toBe('a')
    expect(FakeNotification.instances).toHaveLength(0)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')

    h.setStatus('s1', { running: true })
    expect(h.runtime.notices.getSnapshot().entries).toHaveLength(0)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
  })

  it('closes the OS notification when the waiting interaction is answered elsewhere', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      status: [['s1', { running: true, pendingInteraction: { key: 'a', kind: 'approval' } }]],
      audioUnlocked: false,
    })
    expect(FakeNotification.instances).toHaveLength(1)
    h.setStatus('s1', { running: true })
    expect(FakeNotification.instances[0]?.closed).toBe(true)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('posts the session title and fixed event text to the OS when the owner is away', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Fix the parser' }]],
      status: [['s1', { running: true, pendingInteraction: { key: 'a', kind: 'approval' } }]],
      audioUnlocked: false,
    })
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Fix the parser')
    expect(FakeNotification.instances[0]?.options.body).toBe('Approval needed')
    expect(h.runtime.notices.getSnapshot().entries).toHaveLength(0)
  })

  it('keeps the pending state and the title when the owner dismisses the system notification', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      status: [['s1', { running: true, pendingInteraction: { key: 'a', kind: 'question' } }]],
      audioUnlocked: false,
    })
    expect(FakeNotification.instances).toHaveLength(1)
    FakeNotification.instances[0]?.close()
    h.runtime.run()
    expect(FakeNotification.instances).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.setStatus('s1', { running: true })
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })
})

describe('runtime precedence', () => {
  it('uses the notice and sound and no OS notification when a focused client shows another panel', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      focused: true,
      panel: 'settings',
      audioUnlocked: true,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(0)
    expect(h.runtime.notices.getSnapshot().entries).toHaveLength(1)
    expect(h.runtime.notices.getSnapshot().entries[0]?.title).toBe('Session 1')
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })

  it('uses the OS notification when the window is hidden even if it still reports focus', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      focused: true,
      hidden: true,
      panel: null,
      audioUnlocked: false,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('Session 1')
    expect(h.runtime.notices.getSnapshot().entries).toHaveLength(0)
  })

  it('falls back to the in-app notice when permission is denied and the window is away', () => {
    const h = harness({
      permission: 'denied',
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      audioUnlocked: false,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(0)
    const entries = h.runtime.notices.getSnapshot().entries
    expect(entries).toHaveLength(1)
    expect(entries[0]?.title).toBe('Session 1')
  })

  it('does not post a second OS notification for the same waiting signal', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      status: [['s1', { running: true, pendingInteraction: { key: 'a', kind: 'approval' } }]],
      audioUnlocked: false,
    })
    h.runtime.run()
    h.runtime.run()
    expect(FakeNotification.instances).toHaveLength(1)
  })

  it('uses the notice and sound when a focused client shows another session', () => {
    const h = harness({
      rows: [
        ['s1', { running: true, displayTitle: 'Session 1' }],
        ['s2', { running: true, displayTitle: 'Session 2', retainedBy: { mainView: 1 } }],
      ],
      focused: true,
      panel: null,
      audioUnlocked: true,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(h.runtime.notices.getSnapshot().entries[0]?.title).toBe('Session 1')
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
  })

  it('stays silent when the focused client shows the finished conversation', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1', retainedBy: { mainView: 1 } }]],
      focused: true,
      panel: null,
      audioUnlocked: true,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(h.runtime.notices.getSnapshot().entries).toHaveLength(0)
    expect(FakeNotification.instances).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('lets the notice expire while the title trace remains', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      focused: true,
      panel: 'settings',
      audioUnlocked: false,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(h.runtime.notices.getSnapshot().entries).toHaveLength(1)
    h.advance(8000)
    expect(h.runtime.notices.getSnapshot().entries).toHaveLength(0)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
  })
})

describe('runtime delivery-time recheck', () => {
  it('drops a session viewed before the burst fires', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      audioUnlocked: true,
    })
    h.setRow('s1', { running: false })
    h.advance(2000)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.setFocused(true)
    h.setRow('s1', { retainedBy: { mainView: 1 } })
    expect(h.doc.title).toBe('Session — DeepSeek Product')
    h.advance(5000)
    expect(FakeNotification.instances).toHaveLength(0)
    expect(h.runtime.notices.getSnapshot().entries).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
  })

  it('keeps a session opened and left again out of the burst', () => {
    const h = harness({
      rows: [
        ['a', { running: true, displayTitle: 'A' }],
        ['b', { running: true, displayTitle: 'B' }],
        ['c', { running: true, displayTitle: 'C' }],
      ],
      focused: true,
      panel: null,
      audioUnlocked: false,
    })
    h.setRow('a', { running: false })
    h.setRow('b', { running: false })
    h.advance(2000)
    h.setRow('a', { retainedBy: { mainView: 1 } })
    h.setRow('a', { retainedBy: {} })
    h.setRow('c', { retainedBy: { mainView: 1 } })
    h.advance(5000)
    const entries = h.runtime.notices.getSnapshot().entries
    expect(entries).toHaveLength(1)
    expect(entries[0]?.sessionId).toBe('b')
  })

  it('delivers nothing when the master switch is disabled before the burst fires', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      audioUnlocked: true,
    })
    h.setRow('s1', { running: false })
    h.advance(2000)
    h.runtime.setPreference('enabled', false)
    h.advance(5000)
    expect(FakeNotification.instances).toHaveLength(0)
    expect(h.runtime.notices.getSnapshot().entries).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(0)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })

  it('suppresses every channel while the master switch is off', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      withStatus: true,
      status: [['s1', { running: true, pendingInteraction: { key: 'a', kind: 'approval' } }]],
      audioUnlocked: true,
    })
    h.runtime.setPreference('enabled', false)
    const sent = FakeNotification.instances.length
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(sent)
    expect(h.runtime.notices.getSnapshot().entries).toHaveLength(0)
    expect(vi.mocked(h.sound.play).mock.calls).toHaveLength(1)
    expect(h.doc.title).toBe('Session — DeepSeek Product')
  })
})

describe('runtime title, storage, and permission', () => {
  it('reapplies the trace after a host rewrite and keeps the latest title on view', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      audioUnlocked: false,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(h.doc.title).toBe('(1) Session — DeepSeek Product')
    h.retitle('Settings — DeepSeek Product')
    h.runtime.run()
    expect(h.doc.title).toBe('(1) Settings — DeepSeek Product')
    h.runtime.open('s1')
    expect(h.doc.title).toBe('Settings — DeepSeek Product')
  })

  it('delivers with a blocked preference store and keeps changes in memory', () => {
    const throwing: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('SecurityError')
      },
    }
    const h = harness({
      storage: throwing,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      audioUnlocked: false,
    })
    h.setRow('s1', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    h.runtime.setPreference('sound', false)
    expect(h.runtime.preferences.getSnapshot().sound).toBe(false)
  })

  it('requests permission from the control and reads the new state', async () => {
    const h = harness({
      permission: 'default',
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
    })
    expect(h.runtime.permission.getSnapshot()).toBe('default')
    h.runtime.requestPermission()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(h.runtime.permission.getSnapshot()).toBe('granted')
  })

  it('unlocks the sound on the first document gesture', () => {
    const h = harness({
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
    })
    expect(h.unlockCalls).toHaveLength(0)
    h.fireDocument('pointerdown')
    expect(h.unlockCalls).toHaveLength(1)
  })
})

describe('runtime activation', () => {
  it('opens the waiting session from its system notification', () => {
    const h = harness({
      withStatus: true,
      rows: [['s1', { running: true, displayTitle: 'Session 1' }]],
      status: [['s1', { running: true, pendingInteraction: { key: 'a', kind: 'approval' } }]],
      audioUnlocked: false,
    })
    FakeNotification.instances[0]?.onclick?.()
    expect(h.opened).toEqual(['s1'])
    expect(h.focusCalls).toHaveLength(1)
  })

  it('fronts only the window from a summary notification', () => {
    const h = harness({
      rows: [
        ['a', { running: true, displayTitle: 'A' }],
        ['b', { running: true, displayTitle: 'B' }],
      ],
      audioUnlocked: false,
    })
    h.setRow('a', { running: false })
    h.setRow('b', { running: false })
    h.advance(7000)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.title).toBe('2 sessions finished')
    FakeNotification.instances[0]?.onclick?.()
    expect(h.opened).toEqual([])
    expect(h.focusCalls).toHaveLength(1)
  })
})
