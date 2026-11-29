import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * The review panel's interaction shell: open/close (click, Escape, outside
 * pointer, ArrowDown), the newest-first rows, the expanded verdict/prompt
 * detail, per-row dismissal, and the finished-tail clear. A tiny hook runtime
 * stands in for React so the component's own state transitions are exercised
 * without a DOM renderer.
 */

const packageDir = fileURLToPath(new URL('..', import.meta.url))

type Element = { type: unknown; props: Record<string, unknown>; key?: string }
const Fragment = Symbol('Fragment')
const jsx = (type: unknown, props: Record<string, unknown> | null, key?: string): Element => ({
  type,
  props: props ?? {},
  ...(key === undefined ? {} : { key }),
})

function sameDeps(
  left: readonly unknown[] | undefined,
  right: readonly unknown[] | undefined,
): boolean {
  if (left === undefined || right === undefined) return false
  return (
    left.length === right.length && left.every((value, index) => Object.is(value, right[index]))
  )
}

type Listener = (event: Record<string, unknown>) => void

interface FakeDocument {
  readonly body: unknown
  readonly listeners: Map<string, Set<Listener>>
  addEventListener(type: string, handler: Listener): void
  removeEventListener(type: string, handler: Listener): void
}

const ROOT = globalThis as { document?: unknown; navigator?: unknown }

function fakeDocument(): FakeDocument {
  const document: FakeDocument = {
    body: {},
    listeners: new Map(),
    addEventListener(type, handler) {
      const set = document.listeners.get(type) ?? new Set<Listener>()
      set.add(handler)
      document.listeners.set(type, set)
    },
    removeEventListener(type, handler) {
      document.listeners.get(type)?.delete(handler)
    },
  }
  return document
}

interface Runtime {
  load(): Record<string, unknown>
  commit(render: () => unknown): unknown
  dispatch(type: string, event: Record<string, unknown>): void
}

function createRuntime(document: FakeDocument): Runtime {
  const states: Array<[unknown, (next: unknown) => void]> = []
  const refs: Array<{ current: unknown }> = []
  const effects: Array<{ deps?: readonly unknown[]; cleanup?: () => void }> = []
  let effectCalls: Array<{ slot: number; callback: () => unknown; deps?: readonly unknown[] }> = []
  let index = 0

  const React = {
    useEffect: (callback: () => unknown, deps?: readonly unknown[]): void => {
      const slot = index++
      effectCalls.push({ slot, callback, ...(deps === undefined ? {} : { deps }) })
    },
    useId: (): string => {
      const slot = index++
      return `id-${String(slot)}`
    },
    useCallback: (callback: unknown): unknown => callback,
    useMemo: (factory: () => unknown): unknown => factory(),
    useRef: (value: unknown): { current: unknown } => {
      const slot = index++
      refs[slot] ??= { current: value }
      return refs[slot] as { current: unknown }
    },
    useState: (initial: unknown): [unknown, (next: unknown) => void] => {
      const slot = index++
      states[slot] ??= [
        typeof initial === 'function' ? (initial as () => unknown)() : initial,
        (next: unknown) => {
          const state = states[slot] as [unknown, (next: unknown) => void]
          state[0] =
            typeof next === 'function' ? (next as (current: unknown) => unknown)(state[0]) : next
        },
      ]
      return states[slot] as [unknown, (next: unknown) => void]
    },
  }

  const primitives = {
    Button: (props: Record<string, unknown>) => ({ type: 'button', props }),
    StateDot: (props: Record<string, unknown>) => ({ type: 'statedot', props }),
    Tooltip: (props: Record<string, unknown>) => ({ type: 'tooltip', props }),
    MenuSurface: (props: Record<string, unknown>) => ({ type: 'menusurface', props }),
    IconChecklistOutlineRegular: (props: Record<string, unknown>) => ({
      type: 'icon',
      props: { name: 'checklist', ...props },
    }),
    IconChevronDownOutlineRegular: (props: Record<string, unknown>) => ({
      type: 'icon',
      props: { name: 'chevron', ...props },
    }),
    IconCloseOutlineRegular: (props: Record<string, unknown>) => ({
      type: 'icon',
      props: { name: 'close', ...props },
    }),
    useDismissOnOutsidePointer: (
      _root: unknown,
      open: boolean,
      setOpen: (next: boolean) => void,
    ): void => {
      React.useEffect(() => {
        if (!open) return undefined
        const handler: Listener = () => setOpen(false)
        document.addEventListener('pointerdown', handler)
        return () => document.removeEventListener('pointerdown', handler)
      }, [open])
    },
  }

  const load = (): Record<string, unknown> => {
    const result = buildSync({
      stdin: {
        contents: `export * from './src/client/review-header.tsx'`,
        resolveDir: packageDir,
        sourcefile: 'reviews-panel-entry.tsx',
        loader: 'tsx',
      },
      bundle: true,
      write: false,
      format: 'cjs',
      platform: 'browser',
      target: 'es2022',
      jsx: 'automatic',
      external: [
        'react',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'react-dom',
        'react-dom/client',
        '@deepseek-ai/dsh-client-ui-primitives',
      ],
      logLevel: 'silent',
    })
    const output = result.outputFiles?.[0]
    if (output === undefined) throw new Error('the review panel did not bundle')
    const module = { exports: {} as Record<string, unknown> }
    new Function('module', 'exports', 'require', output.text)(
      module,
      module.exports,
      (id: string) => {
        if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment }
        if (id === 'react') return React
        if (id === 'react-dom') return { createPortal: (node: unknown) => node }
        if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
        return {}
      },
    )
    return module.exports
  }

  return {
    load,
    commit(render) {
      index = 0
      effectCalls = []
      const tree = render()
      for (const call of effectCalls) {
        const previous = effects[call.slot]
        if (sameDeps(previous?.deps, call.deps)) continue
        previous?.cleanup?.()
        const cleanup = call.callback()
        effects[call.slot] = {
          ...(call.deps === undefined ? {} : { deps: call.deps }),
          ...(typeof cleanup === 'function' ? { cleanup: cleanup as () => void } : {}),
        }
      }
      return tree
    },
    dispatch(type, event) {
      for (const handler of [...(document.listeners.get(type) ?? [])]) handler(event)
    },
  }
}

function elements(node: unknown, found: Element[] = []): Element[] {
  if (node === null || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    for (const child of node) elements(child, found)
    return found
  }
  const element = node as Element
  if (typeof element.type === 'function') {
    elements((element.type as (props: Record<string, unknown>) => unknown)(element.props), found)
    return found
  }
  if (element.type !== undefined && element.props !== undefined) {
    found.push(element)
    for (const value of Object.values(element.props)) elements(value, found)
  }
  return found
}

function text(node: unknown): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number' || typeof node === 'boolean') return String(node)
  if (node === null || typeof node !== 'object') return ''
  if (Array.isArray(node)) return node.map(text).join('')
  const element = node as Element
  if (typeof element.type === 'function') {
    return text((element.type as (props: Record<string, unknown>) => unknown)(element.props))
  }
  return text(element.props.children)
}

function byClass(node: unknown, className: string): Element[] {
  return elements(node).filter((element) => element.props.className === className)
}

function hasPanel(node: unknown): boolean {
  return elements(node).some(
    (element) => element.props['data-workflows-reviews-panel'] !== undefined,
  )
}

const t = (key: string): string => key

afterEach(() => {
  delete ROOT.document
  delete ROOT.navigator
})

function review(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session: 'session-1',
    runId: 'run-live',
    change: 'add-reviews-panel',
    definition: 'task-review',
    unit: 'tasks',
    title: 'Task review',
    state: 'live',
    attempt: 1,
    since: '2026-11-29T20:00:00.000Z',
    prompt: 'Review the checked task at [path].',
    ...overrides,
  }
}

function settled(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return review({
    runId: 'run-settled',
    state: 'settled',
    attempt: 1,
    since: '2026-11-29T19:00:00.000Z',
    verdict: 'FINDINGS',
    findings: 2,
    classes: [{ class: 'state-persistence', count: 2 }],
    settledAt: '2026-11-29T19:01:00.000Z',
    ...overrides,
  })
}

describe('review panel interaction', () => {
  it('opens on click or ArrowDown and closes on Escape or an outside pointer', () => {
    const document = fakeDocument()
    ROOT.document = document
    const runtime = createRuntime(document)
    const module = runtime.load()
    const control = module.ReviewsControl as (props: Record<string, unknown>) => unknown
    const entries: Record<string, unknown>[] = [review()]
    const render = (): unknown => control({ entries, t })
    let tree = runtime.commit(render)
    const trigger = (): Element | undefined => byClass(tree, 'dsh-wf-reviews-trigger')[0]

    expect(hasPanel(tree)).toBe(false)
    ;(trigger()?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.commit(render)
    expect(hasPanel(tree)).toBe(true)

    // Escape from anywhere closes it.
    runtime.dispatch('keydown', {
      key: 'Escape',
      preventDefault: () => {},
      defaultPrevented: false,
    })
    tree = runtime.commit(render)
    expect(hasPanel(tree)).toBe(false)

    // An outside pointer closes the re-opened panel.
    ;(trigger()?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.commit(render)
    expect(hasPanel(tree)).toBe(true)
    runtime.dispatch('pointerdown', { target: {} })
    tree = runtime.commit(render)
    expect(hasPanel(tree)).toBe(false)

    // ArrowDown opens the panel for keyboard users.
    let prevented = false
    ;(trigger()?.props.onKeyDown as ((event: Record<string, unknown>) => void) | undefined)?.({
      key: 'ArrowDown',
      preventDefault: () => {
        prevented = true
      },
    })
    tree = runtime.commit(render)
    expect(prevented).toBe(true)
    expect(hasPanel(tree)).toBe(true)
  })

  it('lists newest-first rows with two lines, a status chip, and the expanded detail', () => {
    const document = fakeDocument()
    ROOT.document = document
    const runtime = createRuntime(document)
    const module = runtime.load()
    const control = module.ReviewsControl as (props: Record<string, unknown>) => unknown
    const entries = [settled(), review({ runId: 'run-newer', since: '2026-11-29T21:00:00.000Z' })]
    const render = (): unknown => control({ entries, t })
    let tree = runtime.commit(render)
    ;(byClass(tree, 'dsh-wf-reviews-trigger')[0]?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.commit(render)
    const rows = byClass(tree, 'dsh-wf-reviews-row')
    expect(rows).toHaveLength(2)
    // Newest first: the live review started after the settled one.
    expect(text(byClass(rows[0] ?? {}, 'dsh-wf-reviews-title')[0])).toBe('Task review')
    expect(text(byClass(rows[0] ?? {}, 'dsh-wf-reviews-secondary')[0])).toBe('add-reviews-panel')
    const chips = byClass(tree, 'dsh-wf-reviews-chip')
    expect(chips[0]?.props['data-status']).toBe('running')
    expect(text(chips[1])).toContain('FINDINGS')
    expect(byClass(rows[0] ?? {}, 'dsh-wf-reviews-title')).toHaveLength(1)
    expect(byClass(rows[0] ?? {}, 'dsh-wf-reviews-secondary')).toHaveLength(1)

    // Expanding the live row shows the running input prompt and the copy action.
    ;(rows[0]?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.commit(render)
    expect(text(byClass(tree, 'dsh-wf-reviews-prompt')[0])).toContain('Review the checked task')
    expect(byClass(tree, 'dsh-wf-reviews-copy')).toHaveLength(1)

    // Expanding a settled row shows the verdict summary and the finding classes.
    const settledRow = byClass(tree, 'dsh-wf-reviews-row')[1]
    ;(settledRow?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.commit(render)
    expect(text(byClass(tree, 'dsh-wf-reviews-summary')[0])).toBe('2 panel.findings')
    expect(text(byClass(tree, 'dsh-wf-reviews-classes')[0])).toBe('state-persistence 2')
  })

  it('dismisses one row, clears the finished tail, and keeps a new review on top', () => {
    const document = fakeDocument()
    ROOT.document = document
    const runtime = createRuntime(document)
    const module = runtime.load()
    const control = module.ReviewsControl as (props: Record<string, unknown>) => unknown
    let entries: Record<string, unknown>[] = [settled(), review()]
    const render = (): unknown => control({ entries, t })
    let tree = runtime.commit(render)
    const trigger = (): Element | undefined => byClass(tree, 'dsh-wf-reviews-trigger')[0]
    ;(trigger()?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.commit(render)

    // A per-row dismiss hides only that review; the settled row stays.
    const dismiss = byClass(tree, 'dsh-wf-reviews-dismiss')
    expect(dismiss).toHaveLength(2)
    ;(dismiss[0]?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.commit(render)
    expect(byClass(tree, 'dsh-wf-reviews-row')).toHaveLength(1)
    expect(text(trigger())).toBe('1 panel.review')

    // Clear finished removes the retained settled row and reaches the empty state.
    ;(byClass(tree, 'dsh-wf-reviews-clear')[0]?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.commit(render)
    expect(byClass(tree, 'dsh-wf-reviews-row')).toHaveLength(0)
    expect(text(byClass(tree, 'dsh-wf-reviews-empty')[0])).toBe('panel.empty')
    expect(text(trigger())).toBe('0 panel.reviews')

    // New reviews appear at the top of the still-open list.
    entries = [
      review({ runId: 'run-newer', since: '2026-11-29T22:00:00.000Z' }),
      settled({ runId: 'run-settled-2', settledAt: '2026-11-29T21:02:00.000Z' }),
    ]
    tree = runtime.commit(render)
    const rows = byClass(tree, 'dsh-wf-reviews-row')
    expect(rows).toHaveLength(2)
    const chips = byClass(tree, 'dsh-wf-reviews-chip').map(
      (element) => element.props['data-status'],
    )
    expect(chips).toEqual(['running', 'FINDINGS'])
    expect(text(trigger())).toBe('2 panel.reviews')
  })
})
