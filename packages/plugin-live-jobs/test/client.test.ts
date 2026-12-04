import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { JobRow } from '../src/client/jobs.ts'

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const PACKAGE_NAME = '@dsh-studio/plugin-live-jobs'

interface ClientModule {
  inject: string[]
  apply(ctx: unknown): void
}

interface LoaderRegistration {
  id: string
  factory: (require: (id: string) => unknown) => ClientModule
}

interface RegisteredOptions {
  name?: string
  id?: string
  order?: number
  locale?: string
}

interface RenderedElement {
  type: unknown
  props: Record<string, unknown>
}

function loadClient(): LoaderRegistration {
  const file = join(packageDir, 'lib', 'client.js')
  if (!existsSync(file)) throw new Error('run `pnpm build` before this test')
  let registration: LoaderRegistration | undefined
  const window = {
    __ModuleLoader__: {
      load(value: LoaderRegistration): void {
        registration = value
      },
    },
  }
  new Function('window', readFileSync(file, 'utf8'))(window)
  if (registration === undefined) throw new Error('the client bundle did not register a module')
  return registration
}

function jsx(type: unknown, props: Record<string, unknown> | null): RenderedElement {
  return { type, props: props ?? {} }
}

interface TranslationParams {
  readonly count?: number
}

interface Harness {
  readonly slotKey?: string
  readonly options?: RegisteredOptions
  readonly dictionary?: Record<string, string>
  readonly watched: string[]
  readonly released: string[]
  readonly component?: (props: { sessionId?: string }) => unknown
  readonly cleanup: () => void
  readonly listenerCount: () => number
  readonly mount: (sessionId: string) => void
  readonly lastTree: () => unknown
  readonly publish: (rows: Record<string, readonly JobRow[]>) => void
  readonly publishUnrelated: () => void
}

function renderHarness(rows: Record<string, readonly JobRow[]>, withJobs = true): Harness {
  const watched: string[] = []
  const released: string[] = []
  const cleanups: Array<() => void> = []
  const dictionaries = new Map<string, Record<string, string>>()
  const StateDot = Symbol('StateDot')
  let slotKey: string | undefined
  let options: RegisteredOptions | undefined
  let component: ((props: { sessionId?: string }) => unknown) | undefined
  let currentRows = rows
  let currentSession: string | undefined
  let lastTree: unknown
  let storeListener: (() => void) | undefined
  const rerender = (): void => {
    lastTree = renderElement(component?.({ sessionId: currentSession }))
  }

  const jobs = withJobs
    ? {
        state: {
          getSnapshot: () => ({ rows: currentRows }),
          subscribe: (listener: () => void) => {
            storeListener = listener
            return () => {
              if (storeListener === listener) storeListener = undefined
            }
          },
        },
        watchRows: (sessionId: string) => {
          watched.push(sessionId)
          return () => {
            released.push(sessionId)
          }
        },
      }
    : undefined
  const slots = {
    inject(key: string, callback: () => () => void) {
      slotKey = key
      callback()
      return () => {}
    },
    register(
      registered: RegisteredOptions,
      registeredComponent: (props: { sessionId?: string }) => unknown,
    ) {
      options = registered
      component = registeredComponent
      return () => {}
    },
  }
  const locale = {
    register(namespace: string, id: string, dictionary: Record<string, string>) {
      dictionaries.set(`${namespace}:${id}`, dictionary)
      return () => {}
    },
    bind(namespace: string) {
      return (key: string, params?: TranslationParams): string => {
        const dictionary = dictionaries.get(`${namespace}:en`) ?? {}
        return (dictionary[key] ?? key).replace('{count}', String(params?.count ?? ''))
      }
    },
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'jobs') return jobs
      if (name === 'slots') return slots
      if (name === 'locale') return locale
      return undefined
    },
    effect(callback: () => () => void): () => void {
      callback()
      return () => {}
    },
  }

  const registration = loadClient()
  const module = registration.factory((id) => {
    if (id === 'react') {
      return {
        useCallback: (callback: unknown) => callback,
        useEffect: (callback: () => unknown) => {
          const cleanup = callback()
          if (typeof cleanup === 'function') cleanups.push(cleanup as () => void)
          return undefined
        },
        useSyncExternalStore: (
          subscribe: (listener: () => void) => () => void,
          getSnapshot: () => unknown,
        ) => {
          let latest = getSnapshot()
          subscribe(() => {
            const next = getSnapshot()
            if (Object.is(next, latest)) return
            latest = next
            rerender()
          })
          return latest
        },
      }
    }
    if (id === 'react/jsx-runtime') {
      return { jsx, jsxs: jsx, Fragment: Symbol('Fragment') }
    }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') {
      return { StateDot }
    }
    return {}
  })
  module.apply(ctx)

  const dictionary = dictionaries.get('dsh-studio-live-jobs:en')
  return {
    slotKey,
    options,
    dictionary,
    watched,
    released,
    component,
    cleanup: () => {
      for (const cleanup of cleanups) cleanup()
    },
    listenerCount: () => (storeListener === undefined ? 0 : 1),
    mount: (sessionId) => {
      currentSession = sessionId
      rerender()
    },
    lastTree: () => lastTree,
    publish: (nextRows) => {
      currentRows = nextRows
      storeListener?.()
    },
    publishUnrelated: () => {
      // A different snapshot object with the same row arrays: the selector for
      // this row must keep its identity, so the mark does not rerender.
      currentRows = { ...currentRows }
      storeListener?.()
    },
  }
}

function elementChildren(element: RenderedElement): RenderedElement[] {
  const children = element.props.children
  if (Array.isArray(children)) return children as RenderedElement[]
  if (children === undefined) return []
  return [children as RenderedElement]
}

/** Resolve one rendered element through function components until a host element emerges. */
function renderElement(node: unknown): unknown {
  if (node === null || typeof node !== 'object') return node
  const element = node as RenderedElement
  if (typeof element.type === 'function') {
    return renderElement(
      (element.type as (props: Record<string, unknown>) => unknown)(element.props),
    )
  }
  return node
}

describe('live-jobs Client half', () => {
  it('registers the package module with the expected services', () => {
    const registration = loadClient()
    const module = registration.factory(() => ({}))
    expect(registration.id).toBe(PACKAGE_NAME)
    expect(module.inject).toEqual(['jobs', 'slots', 'locale'])
  })

  it('registers the mark in the Session row leading seat with its dictionary', () => {
    const harness = renderHarness({})
    expect(harness.slotKey).toBe('sidebar.session.row.leading')
    expect(harness.options).toMatchObject({
      name: 'sidebar.session.row.leading',
      id: 'dsh-studio-live-jobs',
      order: 50,
      locale: 'dsh-studio-live-jobs',
    })
    expect(harness.dictionary?.['mark.one']).toBe('1 background job running')
    expect(harness.dictionary?.['mark.other']).toBe('{count} background jobs running')
  })

  it('renders the ongoing spinner for one live owned job', () => {
    const harness = renderHarness({ 'session-a': [{ owner: 'session-a', status: 'running' }] })
    const tree = renderElement(harness.component?.({ sessionId: 'session-a' })) as RenderedElement
    expect(tree.type).toBe('span')
    expect(tree.props).toMatchObject({
      role: 'status',
      'aria-label': '1 background job running',
      title: '1 background job running',
      'data-live-jobs-mark': '',
    })
    // The source order is the style tag, then the state dot.
    const stateDot = elementChildren(tree).at(1)
    expect(stateDot?.props).toMatchObject({ state: 'ongoing', size: 14 })
  })

  it('pluralizes the accessible name for several live owned jobs', () => {
    const harness = renderHarness({
      'session-a': [
        { owner: 'session-a', status: 'running' },
        { owner: 'session-a', status: 'stopping' },
      ],
    })
    const tree = renderElement(harness.component?.({ sessionId: 'session-a' })) as RenderedElement
    expect(tree.props['aria-label']).toBe('2 background jobs running')
  })

  it('renders nothing without a live owned job', () => {
    for (const rows of [
      { 'session-a': [{ owner: 'session-a', status: 'completed' }] },
      { 'session-a': [{ owner: 'session-b', status: 'running' }] },
      { 'session-a': [{ status: 'running' }] },
      { 'session-a': [] },
    ]) {
      const harness = renderHarness(rows)
      expect(renderElement(harness.component?.({ sessionId: 'session-a' }))).toBeNull()
    }
  })

  it('drops the mark when the last live job settles on the same mounted row', () => {
    const harness = renderHarness({ 'session-a': [{ owner: 'session-a', status: 'running' }] })
    harness.mount('session-a')
    const first = harness.lastTree() as RenderedElement
    expect(first.props['aria-label']).toBe('1 background job running')
    expect(harness.listenerCount()).toBe(1)
    harness.publish({ 'session-a': [{ owner: 'session-a', status: 'completed' }] })
    expect(harness.lastTree()).toBeNull()
  })

  it('does not re-render the row for an unrelated snapshot frame', () => {
    const harness = renderHarness({ 'session-a': [{ owner: 'session-a', status: 'running' }] })
    harness.mount('session-a')
    const before = harness.lastTree()
    harness.publishUnrelated()
    expect(harness.lastTree()).toBe(before)
  })

  it('watches only the rendered session and releases the watch on unmount', () => {
    const harness = renderHarness({ 'session-a': [{ owner: 'session-a', status: 'running' }] })
    renderElement(harness.component?.({ sessionId: 'session-a' }))
    expect(harness.watched).toEqual(['session-a'])
    harness.cleanup()
    expect(harness.released).toEqual(['session-a'])
  })

  it('stays inert without the jobs service', () => {
    const harness = renderHarness({}, false)
    expect(harness.slotKey).toBeUndefined()
    expect(harness.component).toBeUndefined()
  })
})
