/**
 * The Client runtime: reads the session source (uiSession first, the catalog
 * list as the finished-signal fallback), feeds the attention engine, and lets
 * the emitted channel plan drive the notice stack, the system notification, the
 * sound, and the title trace. Every service read is optional and guarded, so a
 * host without one channel degrades instead of throwing.
 */

import {
  AttentionEngine,
  type AttentionEvent,
  type AttentionFacts,
  type SessionObservation,
} from './engine.ts'
import type { Translate } from './i18n.ts'
import { createNoticeStore, type NoticeEntry, type NoticeStore } from './notices.ts'
import { createNotifier, type Notifier } from './notifier.ts'
import { createPermissionSource, type PermissionSource } from './permission.ts'
import {
  acquireStorage,
  createPreferences,
  type PreferenceName,
  type PreferenceStore,
  type StorageLike,
} from './preferences.ts'
import { createSound, type Sound, type SoundScope } from './sound.ts'
import { createTitleTrace, type TitleDocumentLike, type TitleTrace } from './title.ts'

/** The minimal page document surface the runtime uses. */
export interface DocumentLike extends TitleDocumentLike {
  hasFocus?(): boolean
  visibilityState?: string
  addEventListener?(type: string, listener: () => void): void
  removeEventListener?(type: string, listener: () => void): void
}

/** The minimal page window surface the runtime uses. */
export interface WindowLike {
  readonly Notification?: unknown
  readonly AudioContext?: unknown
  readonly webkitAudioContext?: unknown
  readonly localStorage?: StorageLike
  addEventListener?(type: string, listener: () => void): void
  removeEventListener?(type: string, listener: () => void): void
  focus?(): void
}

interface SessionStatusEntry {
  readonly running?: boolean
  readonly pendingInteraction?: { readonly key: string; readonly kind?: string }
}

interface SessionStatusSource {
  getSnapshot(): ReadonlyMap<string, SessionStatusEntry>
  subscribe(listener: () => void): () => void
}

interface SessionRow {
  readonly displayTitle?: string
  readonly title?: string
  readonly running?: boolean
  readonly parentId?: string
  readonly origin?: string
  readonly retainedBy?: { readonly mainView?: number }
}

interface SessionListState {
  readonly ids?: readonly string[]
  readonly byId?: Readonly<Record<string, SessionRow>>
}

interface SessionListSource {
  getSnapshot(): SessionListState
  subscribe(listener: () => void): () => void
}

interface SessionsFace {
  readonly list?: SessionListSource
}

interface UiSessionFace {
  readonly sessionStatus?: SessionStatusSource
}

interface PanelInfoSource {
  getSnapshot(): { readonly activePanelId?: string | null }
  subscribe(listener: () => void): () => void
}

interface LayoutFace {
  readonly panelInfo?: PanelInfoSource
}

interface WorkspaceFace {
  openSession?(sessionId: string): void
}

/** What the bundle can override for a test or another host. */
export interface RuntimeOptions {
  readonly translate: Translate
  readonly now?: () => number
  readonly document?: DocumentLike
  readonly window?: WindowLike
  readonly storage?: StorageLike | null
  readonly sound?: Sound
  readonly notifier?: Notifier
  readonly title?: TitleTrace
  readonly notices?: NoticeStore
  readonly preferences?: PreferenceStore
  readonly permission?: PermissionSource
}

/** The runtime the two slot registrations talk to. */
export interface Runtime {
  readonly preferences: PreferenceStore
  readonly permission: PermissionSource
  readonly notices: NoticeStore
  readonly title: TitleTrace
  readonly sound: Sound
  readonly notifier: Notifier
  start(): () => void
  run(): void
  open(sessionId: string): void
  focus(): void
  dismiss(id: string): void
  activate(entry: NoticeEntry): void
  requestPermission(): void
  setPreference(name: PreferenceName, value: boolean): void
}

interface ClientContextLike {
  get(name: string): unknown
}

function service<T>(ctx: ClientContextLike, name: string): T | undefined {
  try {
    return (ctx.get(name) as T | undefined) ?? undefined
  } catch {
    return undefined
  }
}

function resolveDocument(options: RuntimeOptions): DocumentLike | undefined {
  if (options.document !== undefined) return options.document
  return typeof document === 'undefined' ? undefined : (document as unknown as DocumentLike)
}

function resolveWindow(options: RuntimeOptions): WindowLike | undefined {
  if (options.window !== undefined) return options.window
  return typeof window === 'undefined' ? undefined : (window as unknown as WindowLike)
}

function notificationTag(kind: 'waiting' | 'finished' | 'summary', key: string): string {
  return `dsh-studio-notifications:${kind}:${key}`
}

/** Build the runtime over the Client root context. */
export function createRuntime(ctx: ClientContextLike, options: RuntimeOptions): Runtime {
  const t = options.translate
  const now = options.now ?? Date.now
  const doc = resolveDocument(options)
  const win = resolveWindow(options)
  const sessions = service<SessionsFace>(ctx, 'sessions')
  const uiSession = service<UiSessionFace>(ctx, 'uiSession')
  const layout = service<LayoutFace>(ctx, 'layout')

  const preferences =
    options.preferences ??
    createPreferences(
      options.storage === undefined ? acquireStorage(win) : (options.storage ?? undefined),
    )
  const permission = options.permission ?? createPermissionSource(win)
  const sound = options.sound ?? createSound(win as unknown as SoundScope)
  const notifier = options.notifier ?? createNotifier(win, t)
  const title = options.title ?? createTitleTrace(doc)
  const notices = options.notices ?? createNoticeStore()
  const engine = new AttentionEngine(now)

  let timer: ReturnType<typeof setTimeout> | undefined
  let started = false
  let stopped = false

  const rows = (): SessionObservation[] | undefined => {
    let status: ReadonlyMap<string, SessionStatusEntry> | undefined
    let list: SessionListState | undefined
    try {
      status = uiSession?.sessionStatus?.getSnapshot()
    } catch {
      status = undefined
    }
    try {
      list = sessions?.list?.getSnapshot()
    } catch {
      list = undefined
    }
    if (status === undefined && list === undefined) return undefined
    const ids = new Set<string>([...(status?.keys() ?? []), ...(list?.ids ?? [])])
    const observations: SessionObservation[] = []
    for (const id of ids) {
      const row = list?.byId?.[id]
      const entry = status?.get(id)
      const running = typeof entry?.running === 'boolean' ? entry.running : row?.running === true
      observations.push({
        id,
        running,
        ...(entry?.pendingInteraction === undefined
          ? {}
          : { pendingInteraction: entry.pendingInteraction }),
        ...(row?.parentId === undefined ? {} : { parentId: row.parentId }),
        ...(row?.origin === undefined ? {} : { origin: row.origin }),
      })
    }
    return observations
  }

  const visibleSessionId = (): string | undefined => {
    let list: SessionListState | undefined
    try {
      list = sessions?.list?.getSnapshot()
    } catch {
      list = undefined
    }
    const byId = list?.byId ?? {}
    for (const [id, row] of Object.entries(byId)) {
      if ((row.retainedBy?.mainView ?? 0) > 0) return id
    }
    return undefined
  }

  const panelShowsConversation = (): boolean => {
    try {
      return layout?.panelInfo?.getSnapshot().activePanelId === null
    } catch {
      return true
    }
  }

  const factsOf = (): AttentionFacts => {
    const prefs = preferences.getSnapshot()
    const current = permission.getSnapshot()
    const visible = visibleSessionId()
    return {
      enabled: prefs.enabled,
      sound: prefs.sound,
      system: prefs.system,
      notificationPermission: current,
      hasNotification: notifier.supported,
      audioUnlocked: sound.unlocked(),
      hasAudio: sound.available,
      // A hidden window counts as unfocused even when the platform still reports focus.
      focused: doc?.hasFocus?.() === true && doc?.visibilityState !== 'hidden',
      conversationPanel: panelShowsConversation(),
      ...(visible === undefined ? {} : { visibleSessionId: visible }),
    }
  }

  const titleOf = (sessionId: string): string => {
    try {
      const row = sessions?.list?.getSnapshot().byId?.[sessionId]
      return row?.displayTitle ?? row?.title ?? t('notice.untitled')
    } catch {
      return t('notice.untitled')
    }
  }

  const titlesOf = (sessionIds: readonly string[]): Record<string, string> => {
    const titles: Record<string, string> = {}
    for (const id of sessionIds) titles[id] = titleOf(id)
    return titles
  }

  const open = (sessionId: string): void => {
    engine.markViewed(sessionId)
    try {
      // Resolved at activation so a Workspace loaded after this bundle still works.
      service<WorkspaceFace>(ctx, 'uiWorkspace')?.openSession?.(sessionId)
    } catch {
      // The session may have gone away; the trace was still cleared.
    }
    try {
      win?.focus?.()
    } catch {
      // A hidden Desktop window is restored by the tray, not the page.
    }
    run()
  }

  const focus = (): void => {
    try {
      win?.focus?.()
    } catch {
      // A hidden Desktop window is the tray's business.
    }
  }

  const activate = (entry: NoticeEntry): void => {
    if (entry.sessionId !== undefined) {
      open(entry.sessionId)
      return
    }
    focus()
    notices.remove(entry.id)
    run()
  }

  const deliver = (event: AttentionEvent): void => {
    switch (event.kind) {
      case 'waiting': {
        if (event.channels.notice) {
          notices.waiting(
            event.sessionId,
            event.key,
            event.interactionKind,
            titleOf(event.sessionId),
          )
        }
        if (event.channels.system) {
          notifier.waiting(
            titleOf(event.sessionId),
            event.interactionKind,
            notificationTag('waiting', `${event.sessionId}:${event.key}`),
            () => open(event.sessionId),
          )
        }
        if (event.channels.sound) sound.play()
        return
      }
      case 'waiting-closed': {
        notices.closeWaiting(event.sessionId, event.key)
        notifier.dismiss(notificationTag('waiting', `${event.sessionId}:${event.key}`))
        return
      }
      case 'finished': {
        if (event.channels.notice) {
          notices.finished(event.sessionIds, titlesOf(event.sessionIds), now())
        }
        if (event.channels.system) {
          if (event.sessionIds.length === 1) {
            const sessionId = event.sessionIds[0] ?? ''
            notifier.finished(titleOf(sessionId), 1, notificationTag('finished', sessionId), () =>
              open(sessionId),
            )
          } else {
            notifier.finished(
              undefined,
              event.sessionIds.length,
              notificationTag('summary', String(now())),
              focus,
            )
          }
        }
        if (event.channels.sound) sound.play()
        return
      }
    }
  }

  const schedule = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    const due = [engine.nextDue(), notices.nextDue()].filter(
      (value): value is number => value !== undefined,
    )
    if (due.length === 0) return
    const next = Math.min(...due)
    timer = setTimeout(
      () => {
        timer = undefined
        run()
      },
      Math.max(0, next - now()),
    )
  }

  const run = (): void => {
    if (stopped) return
    const observations = rows()
    if (observations === undefined) return
    const facts = factsOf()
    for (const event of engine.observe(observations, facts)) deliver(event)
    for (const event of engine.flush(facts)) deliver(event)
    if (!facts.enabled) notices.clear()
    title.update(engine.trace().count)
    permission.refresh()
    notices.expire(now())
    schedule()
  }

  const start = (): (() => void) => {
    if (started) return () => undefined
    started = true
    stopped = false
    const disposers: Array<() => void> = []
    const listen = (
      target:
        | {
            addEventListener?(type: string, listener: () => void): void
            removeEventListener?(type: string, listener: () => void): void
          }
        | undefined,
      type: string,
      listener: () => void,
    ): void => {
      if (target?.addEventListener === undefined) return
      target.addEventListener(type, listener)
      if (target.removeEventListener !== undefined) {
        disposers.push(() => target.removeEventListener?.(type, listener))
      }
    }
    const status = uiSession?.sessionStatus
    if (status !== undefined) disposers.push(status.subscribe(run))
    if (sessions?.list !== undefined) disposers.push(sessions.list.subscribe(run))
    if (layout?.panelInfo !== undefined) disposers.push(layout.panelInfo.subscribe(run))
    disposers.push(preferences.subscribe(run))
    listen(doc, 'visibilitychange', run)
    listen(win, 'focus', run)
    listen(win, 'blur', run)
    const gesture = (): void => {
      sound.unlock()
      run()
    }
    listen(doc, 'pointerdown', gesture)
    listen(doc, 'keydown', gesture)
    run()
    return () => {
      stopped = true
      started = false
      if (timer !== undefined) clearTimeout(timer)
      for (const dispose of disposers.splice(0)) dispose()
      title.dispose()
    }
  }

  return {
    preferences,
    permission,
    notices,
    title,
    sound,
    notifier,
    start,
    run,
    open,
    focus,
    dismiss: (id) => {
      notices.remove(id)
      run()
    },
    activate,
    requestPermission() {
      void permission.request().then(() => run())
    },
    setPreference(name, value) {
      preferences.set(name, value)
      run()
    },
  }
}
