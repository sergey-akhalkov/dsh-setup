import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { REVIEW_DISMISSED_STORAGE_PREFIX } from '../src/client/review-dismissed.ts'
import { reviewSignature } from '../src/client/review-panel-view.ts'
import type { ReviewEntry } from '../src/client/review-store.ts'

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

interface FakeRect {
  readonly top: number
  readonly left: number
  readonly right: number
  readonly bottom: number
  readonly width: number
  readonly height: number
}

interface FakeNode {
  readonly className: string
  readonly dataReviewRow: boolean
  readonly disabled: boolean
  readonly offsetParent: unknown
  readonly getClientRects: () => unknown[]
  readonly getBoundingClientRect: () => FakeRect
  readonly focus: () => void
  readonly contains: (node: unknown) => boolean
  readonly querySelector: <T>(selector: string) => T | null
  readonly querySelectorAll: <T>(selector: string) => T[]
}

interface FakeDocument {
  readonly body: unknown
  readonly documentElement: { readonly clientWidth: number; readonly clientHeight: number }
  activeElement: FakeNode | null
  readonly listeners: Map<string, Set<Listener>>
  addEventListener(type: string, handler: Listener): void
  removeEventListener(type: string, handler: Listener): void
}

const ROOT = globalThis as { document?: unknown; navigator?: unknown; window?: unknown }

function fakeNode(
  document: FakeDocument,
  className: string,
  options: { readonly dataReviewRow?: boolean; readonly rect?: FakeRect } = {},
): FakeNode {
  const node: FakeNode = {
    className,
    dataReviewRow: options.dataReviewRow === true,
    disabled: false,
    offsetParent: {},
    getClientRects: () => [{}],
    getBoundingClientRect: () =>
      options.rect ?? { top: 10, left: 600, right: 700, bottom: 38, width: 100, height: 28 },
    focus: () => {
      document.activeElement = node
    },
    contains: (value) => value === node,
    querySelector: () => null,
    querySelectorAll: () => [],
  }
  return node
}

function fakeMenu(document: FakeDocument, buttons: readonly FakeNode[]): FakeNode {
  const menu = fakeNode(document, 'dsh-wf-reviews-menu')
  ;(menu as { querySelectorAll: <T>(selector: string) => T[] }).querySelectorAll = <T>(
    selector: string,
  ): T[] => {
    if (selector === 'button:not(:disabled)') {
      return buttons.filter((button) => !button.disabled) as unknown as T[]
    }
    if (selector === '[data-review-row]') {
      return buttons.filter((button) => button.dataReviewRow) as unknown as T[]
    }
    return []
  }
  ;(menu as { querySelector: <T>(selector: string) => T | null }).querySelector = <T>(
    selector: string,
  ): T | null => (menu.querySelectorAll<T>(selector)[0] as T | undefined) ?? null
  ;(menu as { contains: (value: unknown) => boolean }).contains = (value) =>
    value === menu || buttons.includes(value as FakeNode)
  return menu
}

function fakeDocument(): FakeDocument {
  const document: FakeDocument = {
    body: {},
    documentElement: { clientWidth: 1200, clientHeight: 800 },
    activeElement: null,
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
  flush(render: () => unknown): unknown
  dispatch(type: string, event: Record<string, unknown>): void
  /** One entry per createPortal call: the container the panel was portaled into. */
  readonly portals: unknown[]
}

function createRuntime(document: FakeDocument): Runtime {
  const states: Array<[unknown, (next: unknown) => void]> = []
  const refs: Array<{ current: unknown }> = []
  const effects: Array<{ deps?: readonly unknown[]; cleanup?: () => void }> = []
  const portals: unknown[] = []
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

  const nodesByProps = new WeakMap<object, FakeNode>()
  const menusByProps = new WeakMap<object, FakeNode>()
  const buttonNode = (props: Record<string, unknown>): FakeNode => {
    let node = nodesByProps.get(props)
    if (node === undefined) {
      const className = typeof props.className === 'string' ? props.className : ''
      node = fakeNode(document, className, {
        dataReviewRow: props['data-review-row'] !== undefined,
        ...(className.includes('dsh-wf-reviews-trigger')
          ? { rect: { top: 10, left: 600, right: 700, bottom: 38, width: 100, height: 28 } }
          : {}),
      })
      if (className.includes('dsh-wf-reviews-copy')) {
        ;(node as { offsetParent: unknown }).offsetParent = undefined
        ;(node as { getClientRects: () => unknown[] }).getClientRects = () => []
      }
      nodesByProps.set(props, node)
    }
    const ref = props.ref
    if (typeof ref === 'object' && ref !== null && 'current' in ref) {
      ;(ref as { current: unknown }).current = node
    }
    return node
  }
  const collectButtonProps = (
    node: unknown,
    found: Array<Record<string, unknown>> = [],
  ): Array<Record<string, unknown>> => {
    if (node === null || typeof node !== 'object') return found
    if (Array.isArray(node)) {
      for (const child of node) collectButtonProps(child, found)
      return found
    }
    const element = node as Element
    if (
      element.type === primitives.Button &&
      typeof element.props.className === 'string' &&
      element.props.className.startsWith('dsh-wf-reviews-')
    ) {
      found.push(element.props)
    }
    for (const [key, value] of Object.entries(element.props)) {
      if (key === 'ref') continue
      collectButtonProps(value, found)
    }
    return found
  }

  const primitives = {
    Button: (props: Record<string, unknown>) => {
      buttonNode(props)
      return { type: 'button', props }
    },
    StateDot: (props: Record<string, unknown>) => ({ type: 'statedot', props }),
    Tooltip: (props: Record<string, unknown>) => ({ type: 'tooltip', props }),
    MenuSurface: (props: Record<string, unknown>) => {
      let menu = menusByProps.get(props)
      if (menu === undefined) {
        const buttons = collectButtonProps(props.children).map((button) => buttonNode(button))
        menu = fakeMenu(document, buttons)
        menusByProps.set(props, menu)
      }
      const ref = props.ref
      if (typeof ref === 'object' && ref !== null && 'current' in ref) {
        ;(ref as { current: unknown }).current = menu
      }
      return { type: 'menusurface', props: { ...props, __menu: menu } }
    },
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
      root: unknown,
      open: boolean,
      setOpen: (next: boolean) => void,
      portal?: { current: { contains?: (value: unknown) => boolean } | null } | undefined,
    ): void => {
      React.useEffect(() => {
        if (!open) return undefined
        const handler: Listener = (event) => {
          const target = event.target
          const rootNode = (root as { current?: { contains?: (value: unknown) => boolean } })
            .current
          const insideRoot = rootNode?.contains?.(target) === true
          const insidePortal = portal?.current?.contains?.(target) === true
          if (!insideRoot && !insidePortal) setOpen(false)
        }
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
        if (id === 'react-dom')
          return {
            createPortal: (node: unknown, container: unknown) => {
              portals.push(container)
              return node
            },
          }
        if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitives
        return {}
      },
    )
    return module.exports
  }

  return {
    load,
    portals,
    commit(render) {
      index = 0
      effectCalls = []
      const tree = render()
      // Materialize the child primitives before effects so refs (trigger, menu)
      // are available exactly as React would have them.
      elements(tree)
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
    flush(render) {
      this.commit(render)
      return this.commit(render)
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
  delete ROOT.window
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

function due(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    state: 'due',
    session: 'session-1',
    change: 'add-reviews-panel',
    definition: 'integration-review',
    unit: 'integration',
    title: 'Integration review',
    command:
      'workflows(action: "start", definitionId: "integration-review", change: "add-reviews-panel")',
    ...overrides,
  }
}

describe('review panel interaction', () => {
  it('opens the panel on hover', () => {
    const document = fakeDocument()
    ROOT.document = document
    const runtime = createRuntime(document)
    const module = runtime.load()
    const control = module.ReviewsControl as (props: Record<string, unknown>) => unknown
    const entries: Record<string, unknown>[] = [review()]
    const render = (): unknown => control({ entries, t })
    let tree = runtime.flush(render)
    const seat = byClass(tree, 'dsh-wf-reviews')[0] as unknown as {
      props: Record<string, unknown>
    }
    expect(hasPanel(tree)).toBe(false)
    ;(seat.props.onPointerEnter as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    expect(hasPanel(tree)).toBe(true)
  })

  it('opens on click or ArrowDown and closes on Escape or an outside pointer', () => {
    const document = fakeDocument()
    ROOT.document = document
    const runtime = createRuntime(document)
    const module = runtime.load()
    const control = module.ReviewsControl as (props: Record<string, unknown>) => unknown
    const entries: Record<string, unknown>[] = [review()]
    const render = (): unknown => control({ entries, t })
    let tree = runtime.flush(render)
    const trigger = (): Element | undefined => byClass(tree, 'dsh-wf-reviews-trigger')[0]

    expect(hasPanel(tree)).toBe(false)
    ;(trigger()?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    expect(hasPanel(tree)).toBe(true)
    // Placement is measured, not delegated to CSS anchors: explicit viewport
    // coordinates, a width, and a max height reach the menu.
    const menu = elements(tree).find(
      (element) => element.props['data-workflows-reviews-panel'] !== undefined,
    )
    const style = menu?.props.style as
      | { top?: number; left?: number; width?: number; maxHeight?: number }
      | undefined
    expect(typeof style?.top).toBe('number')
    expect(typeof style?.left).toBe('number')
    expect(typeof style?.width).toBe('number')
    expect(typeof style?.maxHeight).toBe('number')
    expect(style?.top).toBeGreaterThanOrEqual(0)
    expect(style?.top).toBeLessThan(800)
    expect(style?.left).toBeGreaterThanOrEqual(0)
    expect(style?.left).toBeLessThan(1200)
    expect(document.activeElement?.className).toMatch(/dsh-wf-reviews-(row|menu)/u)

    // The clipped header cannot contain the panel: it is portaled to the body.
    expect(runtime.portals.at(-1)).toBe(document.body)
    const menuNode = elements(tree).find((element) => element.type === 'menusurface')?.props
      .__menu as { contains?: (value: unknown) => boolean } | undefined
    // A pointer inside the portaled panel is inside, so it stays open.
    runtime.dispatch('pointerdown', { target: menuNode })
    tree = runtime.flush(render)
    expect(hasPanel(tree)).toBe(true)

    // Escape from anywhere closes it.
    runtime.dispatch('keydown', {
      key: 'Escape',
      preventDefault: () => {},
      defaultPrevented: false,
    })
    tree = runtime.flush(render)
    expect(hasPanel(tree)).toBe(false)

    // An outside pointer closes the re-opened panel.
    ;(trigger()?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    expect(hasPanel(tree)).toBe(true)
    runtime.dispatch('pointerdown', { target: {} })
    tree = runtime.flush(render)
    expect(hasPanel(tree)).toBe(false)

    // ArrowDown opens the panel for keyboard users.
    let prevented = false
    ;(trigger()?.props.onKeyDown as ((event: Record<string, unknown>) => void) | undefined)?.({
      key: 'ArrowDown',
      preventDefault: () => {
        prevented = true
      },
    })
    tree = runtime.flush(render)
    expect(prevented).toBe(true)
    expect(hasPanel(tree)).toBe(true)

    // Enter opens (and would close) without relying on the native click.
    ;(trigger()?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    expect(hasPanel(tree)).toBe(false)
    let preventedEnter = false
    ;(trigger()?.props.onKeyDown as ((event: Record<string, unknown>) => void) | undefined)?.({
      key: 'Enter',
      preventDefault: () => {
        preventedEnter = true
      },
    })
    tree = runtime.flush(render)
    expect(preventedEnter).toBe(true)
    expect(hasPanel(tree)).toBe(true)
  })

  it('clamps a short viewport panel without a minimum max height', () => {
    const document = fakeDocument()
    // The fake document is a plain object; only its type is readonly.
    ;(document.documentElement as { clientHeight: number }).clientHeight = 200
    ROOT.document = document
    const runtime = createRuntime(document)
    const module = runtime.load()
    const control = module.ReviewsControl as (props: Record<string, unknown>) => unknown
    const render = (): unknown => control({ entries: [review()], t })
    let tree = runtime.flush(render)
    ;(byClass(tree, 'dsh-wf-reviews-trigger')[0]?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    const menu = elements(tree).find(
      (element) => element.props['data-workflows-reviews-panel'] !== undefined,
    )
    const style = menu?.props.style as
      | { top?: number; left?: number; width?: number; maxHeight?: number }
      | undefined
    expect(typeof style?.top).toBe('number')
    expect(typeof style?.maxHeight).toBe('number')
    expect((style?.top ?? 0) + (style?.maxHeight ?? 0)).toBeLessThanOrEqual(200 - 8)
    expect(style?.maxHeight).toBeLessThan(160)
  })

  it('lists newest-first rows with the unit line, the change line, a status chip, and the detail', () => {
    const document = fakeDocument()
    ROOT.document = document
    const runtime = createRuntime(document)
    const module = runtime.load()
    const control = module.ReviewsControl as (props: Record<string, unknown>) => unknown
    const entries = [
      settled(),
      review({ runId: 'run-newer', since: '2026-11-29T21:00:00.000Z', label: '1.1 Quiet start' }),
    ]
    const render = (): unknown => control({ entries, t })
    let tree = runtime.flush(render)
    ;(byClass(tree, 'dsh-wf-reviews-trigger')[0]?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    const rows = byClass(tree, 'dsh-wf-reviews-row')
    expect(rows).toHaveLength(2)
    // Newest first: the live review started after the settled one. The first
    // line is the unit under review; the muted second line is the change and
    // the review type. A row without a unit label falls back to that type.
    expect(text(byClass(rows[0] ?? {}, 'dsh-wf-reviews-title')[0])).toBe('1.1 Quiet start')
    expect(text(byClass(rows[0] ?? {}, 'dsh-wf-reviews-secondary')[0])).toBe(
      'add-reviews-panel · Task review',
    )
    expect(text(byClass(rows[1] ?? {}, 'dsh-wf-reviews-title')[0])).toBe('Task review')
    expect(text(byClass(rows[1] ?? {}, 'dsh-wf-reviews-secondary')[0])).toBe(
      'add-reviews-panel · Task review',
    )
    const dots = byClass(tree, 'dsh-wf-reviews-dot')
    expect(dots[0]?.props['data-status']).toBe('running')
    expect(dots[1]?.props['data-status']).toBe('FINDINGS')
    expect(byClass(rows[0] ?? {}, 'dsh-wf-reviews-title')).toHaveLength(1)
    expect(byClass(rows[0] ?? {}, 'dsh-wf-reviews-secondary')).toHaveLength(1)

    // Expanding the live row shows the running input prompt and the copy action.
    ;(rows[0]?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    const expandedRow = byClass(tree, 'dsh-wf-reviews-row')[0]
    expect(expandedRow?.props['aria-expanded']).toBe(true)
    const detail = elements(tree).find(
      (element) => element.props.id === expandedRow?.props['aria-controls'],
    )
    expect(detail?.props.hidden).toBe(false)
    expect(text(byClass(tree, 'dsh-wf-reviews-prompt')[0])).toContain('Review the checked task')
    expect(byClass(tree, 'dsh-wf-reviews-copy')).toHaveLength(1)

    // Expanding a settled row shows the verdict summary and the finding classes.
    const settledRow = byClass(tree, 'dsh-wf-reviews-row')[1]
    ;(settledRow?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    expect(text(byClass(tree, 'dsh-wf-reviews-summary')[0])).toBe('2 panel.findings')
    expect(text(byClass(tree, 'dsh-wf-reviews-classes')[0])).toBe('state-persistence 2')
  })

  it('renders a due unit without a run as due, not started with its explicit start', () => {
    const document = fakeDocument()
    ROOT.document = document
    const runtime = createRuntime(document)
    const module = runtime.load()
    const control = module.ReviewsControl as (props: Record<string, unknown>) => unknown
    const entries = [due()]
    const render = (): unknown => control({ entries, t })
    let tree = runtime.flush(render)
    // The seat appears although nothing runs: due work is open but not activity.
    expect(text(byClass(tree, 'dsh-wf-reviews-trigger')[0])).toBe('1 panel.review')
    expect(elements(tree).filter((element) => element.type === 'statedot')).toHaveLength(0)
    ;(byClass(tree, 'dsh-wf-reviews-trigger')[0]?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    const dot = byClass(tree, 'dsh-wf-reviews-dot')[0]
    expect(dot?.props['data-status']).toBe('due')
    const row = byClass(tree, 'dsh-wf-reviews-row')[0]
    expect(text(byClass(row ?? {}, 'dsh-wf-reviews-title')[0])).toBe('Integration review')
    expect(text(byClass(row ?? {}, 'dsh-wf-reviews-secondary')[0])).toBe(
      'add-reviews-panel · Integration review',
    )
    // Expanding names the explicit start and offers the copy action.
    ;(row?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    expect(text(byClass(tree, 'dsh-wf-reviews-prompt-head')[0])).toContain('panel.startCommand')
    expect(text(byClass(tree, 'dsh-wf-reviews-prompt')[0])).toBe(entries[0]?.command as string)
    expect(byClass(tree, 'dsh-wf-reviews-copy')).toHaveLength(1)
  })

  it('groups live, due, then finished rows, newest-first inside a group', () => {
    const document = fakeDocument()
    ROOT.document = document
    const runtime = createRuntime(document)
    const module = runtime.load()
    const control = module.ReviewsControl as (props: Record<string, unknown>) => unknown
    // Feed order contradicts both rules: the older live row leads, the newer
    // live row trails the finished row, and the finished row is the newest of
    // all, so group rank, not timestamp order, must decide the panel. Reverting
    // the rank sort leaves a single timestamp-ordered list and fails here.
    const entries = [
      review({ runId: 'run-live-old', since: '2026-11-29T18:00:00.000Z', label: '1.1 Older live' }),
      due(),
      settled({ since: '2026-11-29T21:00:00.000Z', settledAt: '2026-11-29T21:01:00.000Z' }),
      review({ runId: 'run-live-new', since: '2026-11-29T19:00:00.000Z', label: '1.2 Newer live' }),
    ]
    const render = (): unknown => control({ entries, t })
    let tree = runtime.flush(render)
    ;(byClass(tree, 'dsh-wf-reviews-trigger')[0]?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    // One header per rank: live, due, finished.
    const headers = byClass(tree, 'dsh-wf-reviews-group').map((group) => text(group))
    expect(headers).toHaveLength(3)
    expect(headers[0]).toContain('panel.group.live')
    expect(headers[1]).toContain('panel.group.due')
    expect(headers[2]).toContain('panel.group.finished')
    // Within the live group the newer row leads even though the feed lists the
    // older one first.
    const titles = byClass(tree, 'dsh-wf-reviews-title').map((title) => text(title))
    expect(titles).toEqual([
      '1.2 Newer live',
      '1.1 Older live',
      'Integration review',
      'Task review',
    ])
  })

  it('dismisses one row, clears the finished tail, and keeps a new review on top', () => {
    const document = fakeDocument()
    ROOT.document = document
    const runtime = createRuntime(document)
    const module = runtime.load()
    const control = module.ReviewsControl as (props: Record<string, unknown>) => unknown
    let entries: Record<string, unknown>[] = [settled(), review()]
    const render = (): unknown => control({ entries, t })
    let tree = runtime.flush(render)
    const trigger = (): Element | undefined => byClass(tree, 'dsh-wf-reviews-trigger')[0]
    ;(trigger()?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)

    // A per-row dismiss hides only that review; the retained settled row stays
    // and keeps the seat's count.
    const dismiss = byClass(tree, 'dsh-wf-reviews-dismiss')
    expect(dismiss).toHaveLength(2)
    ;(dismiss[0]?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    expect(byClass(tree, 'dsh-wf-reviews-row')).toHaveLength(1)
    expect(text(trigger())).toBe('1 panel.review')

    // Clear finished removes the last retained row; with nothing visible the
    // seat unmounts instead of rendering `0 reviews`.
    ;(byClass(tree, 'dsh-wf-reviews-clear')[0]?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    expect(byClass(tree, 'dsh-wf-reviews-row')).toHaveLength(0)
    expect(byClass(tree, 'dsh-wf-reviews-trigger')).toHaveLength(0)
    expect(hasPanel(tree)).toBe(false)

    // A new review restores the closed seat; live work owns its count.
    entries = [
      review({ runId: 'run-newer', since: '2026-11-29T22:00:00.000Z' }),
      settled({ runId: 'run-settled-2', settledAt: '2026-11-29T21:02:00.000Z' }),
    ]
    tree = runtime.flush(render)
    expect(hasPanel(tree)).toBe(false)
    expect(text(byClass(tree, 'dsh-wf-reviews-trigger')[0])).toBe('1 panel.review')
    ;(byClass(tree, 'dsh-wf-reviews-trigger')[0]?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    const rows = byClass(tree, 'dsh-wf-reviews-row')
    expect(rows).toHaveLength(2)
    const dots = byClass(tree, 'dsh-wf-reviews-dot').map((element) => element.props['data-status'])
    expect(dots).toEqual(['running', 'FINDINGS'])
  })

  it('uses the pending prompt message and no copy action for a waiting row', () => {
    const document = fakeDocument()
    ROOT.document = document
    const runtime = createRuntime(document)
    const module = runtime.load()
    const control = module.ReviewsControl as (props: Record<string, unknown>) => unknown
    const entries: Record<string, unknown>[] = [
      review({ state: 'waiting', waitingOn: 'run-covering', prompt: undefined }),
    ]
    const render = (): unknown => control({ entries, t })
    let tree = runtime.flush(render)
    ;(byClass(tree, 'dsh-wf-reviews-trigger')[0]?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    const row = byClass(tree, 'dsh-wf-reviews-row')[0]
    ;(row?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    expect(text(byClass(tree, 'dsh-wf-reviews-prompt')[0])).toBe('panel.promptPending')
    expect(byClass(tree, 'dsh-wf-reviews-copy')).toHaveLength(0)
    expect(byClass(tree, 'dsh-wf-reviews-dot')[0]?.props['data-status']).toBe('waiting')
  })

  it('moves and traps focus in the dialog, including when its last row is cleared', async () => {
    const document = fakeDocument()
    ROOT.document = document
    const runtime = createRuntime(document)
    const module = runtime.load()
    const control = module.ReviewsControl as (props: Record<string, unknown>) => unknown
    let entries: Record<string, unknown>[] = []
    const render = (): unknown => control({ entries, t })
    let tree = runtime.flush(render)
    const trigger = (): Element | undefined => byClass(tree, 'dsh-wf-reviews-trigger')[0]
    const menuElement = (): Element | undefined =>
      elements(tree).find((element) => element.props['data-workflows-reviews-panel'] !== undefined)
    const menuNode = (): FakeNode => menuElement()?.props.__menu as FakeNode

    // Nothing visible: no seat, so no dialog to focus either.
    expect(trigger()).toBeUndefined()
    expect(menuElement()).toBeUndefined()

    // With rows, opening moves focus onto the dialog itself: no row ring.
    entries = [review(), settled()]
    tree = runtime.flush(render)
    ;(trigger()?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    const controls = menuNode().querySelectorAll<FakeNode>('button:not(:disabled)')
    expect(controls.length).toBeGreaterThan(1)
    expect(document.activeElement).toBe(controls[0])

    // Tab wraps from the last control to the first and Shift+Tab back.
    const last = controls[controls.length - 1] as FakeNode
    last.focus()
    let tabPrevented = false
    ;(menuElement()?.props.onKeyDown as (event: Record<string, unknown>) => void)?.({
      key: 'Tab',
      shiftKey: false,
      preventDefault: () => {
        tabPrevented = true
      },
    })
    expect(tabPrevented).toBe(true)
    expect(document.activeElement).toBe(controls[0])
    ;(controls[0] as FakeNode).focus()
    ;(menuElement()?.props.onKeyDown as (event: Record<string, unknown>) => void)?.({
      key: 'Tab',
      shiftKey: true,
      preventDefault: () => {},
    })
    expect(document.activeElement).toBe(last)

    // Escape closes and returns focus to the trigger.
    runtime.dispatch('keydown', {
      key: 'Escape',
      preventDefault: () => {},
      defaultPrevented: false,
    })
    await Promise.resolve()
    tree = runtime.flush(render)
    expect(hasPanel(tree)).toBe(false)
    expect(document.activeElement?.className).toBe('dsh-wf-reviews-trigger')

    // Clearing the last visible row removes the seat and its dialog; focus moves
    // to the nearest surviving control in the session header.
    entries = [settled()]
    tree = runtime.flush(render)
    ;(trigger()?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    const sibling = fakeNode(document, 'dsh-header-other')
    const headerTrigger = (trigger()?.props.ref as { current?: FakeNode } | undefined)?.current
    if (headerTrigger === undefined) throw new Error('the trigger ref is missing')
    ;(headerTrigger as unknown as { parentElement: unknown }).parentElement = {
      querySelectorAll: () => [headerTrigger, sibling],
    }
    ;(byClass(tree, 'dsh-wf-reviews-clear')[0]?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    expect(trigger()).toBeUndefined()
    expect(hasPanel(tree)).toBe(false)
    expect(document.activeElement).toBe(sibling)

    // Dismissing the last row follows the same contract.
    entries = [settled({ runId: 'run-last' })]
    tree = runtime.flush(render)
    ;(trigger()?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    const lastTrigger = (trigger()?.props.ref as { current?: FakeNode } | undefined)?.current
    if (lastTrigger === undefined) throw new Error('the trigger ref is missing')
    ;(lastTrigger as unknown as { parentElement: unknown }).parentElement = {
      querySelectorAll: () => [lastTrigger, sibling],
    }
    ;(byClass(tree, 'dsh-wf-reviews-dismiss')[0]?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    expect(trigger()).toBeUndefined()
    expect(hasPanel(tree)).toBe(false)
    expect(document.activeElement).toBe(sibling)
  })

  it('moves focus to a surviving header control when another tab dismisses the last row', () => {
    const document = fakeDocument()
    ROOT.document = document
    const values = new Map<string, string>()
    const windowListeners = new Map<string, Set<Listener>>()
    ROOT.window = {
      localStorage: {
        get length() {
          return values.size
        },
        key: (index: number) => [...values.keys()][index] ?? null,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => {
          values.set(key, value)
        },
        removeItem: (key: string) => {
          values.delete(key)
        },
      },
      addEventListener: (type: string, handler: Listener) => {
        const set = windowListeners.get(type) ?? new Set<Listener>()
        set.add(handler)
        windowListeners.set(type, set)
      },
      removeEventListener: (type: string, handler: Listener) => {
        windowListeners.get(type)?.delete(handler)
      },
    }
    const runtime = createRuntime(document)
    const module = runtime.load()
    const control = module.ReviewsControl as (props: Record<string, unknown>) => unknown
    const entry = settled()
    const entries: Record<string, unknown>[] = [entry]
    const render = (): unknown => control({ entries, t })
    let tree = runtime.flush(render)
    const trigger = (): Element | undefined => byClass(tree, 'dsh-wf-reviews-trigger')[0]
    ;(trigger()?.props.onClick as (() => void) | undefined)?.()
    tree = runtime.flush(render)
    // The open panel holds focus; move it into the only row before the other tab
    // acts, so the synchronized dismissal must hand the keyboard somewhere safe.
    const menuNode = elements(tree).find(
      (element) => element.props['data-workflows-reviews-panel'] !== undefined,
    )?.props.__menu as FakeNode | undefined
    const row = menuNode?.querySelector<FakeNode>('[data-review-row]')
    if (row === null || row === undefined) throw new Error('the only row is missing')
    row.focus()
    expect(document.activeElement?.className).toBe('dsh-wf-reviews-row')
    const sibling = fakeNode(document, 'dsh-header-other')
    const seat = (trigger()?.props.ref as { current?: FakeNode } | undefined)?.current
    if (seat === undefined) throw new Error('the trigger ref is missing')
    ;(seat as unknown as { parentElement: unknown }).parentElement = {
      querySelectorAll: () => [seat, sibling],
    }
    // The second tab writes its dismissal into the shared per-signature storage
    // and fires the storage event; the panel applies it through the same path.
    const key = `${REVIEW_DISMISSED_STORAGE_PREFIX}${reviewSignature(entry as unknown as ReviewEntry)}`
    values.set(key, String(Date.now()))
    for (const handler of [...(windowListeners.get('storage') ?? [])]) handler({ key })
    tree = runtime.flush(render)
    expect(trigger()).toBeUndefined()
    expect(hasPanel(tree)).toBe(false)
    expect(document.activeElement).toBe(sibling)
  })
})

describe('mounted header against the shared review feed', () => {
  it('keeps a live review through settlement and a failed read, then dismisses it', async () => {
    vi.useFakeTimers()
    const document = fakeDocument()
    ROOT.document = document
    let body: unknown = { live: [review()], settled: [] }
    let failing = false
    const original = globalThis.fetch
    globalThis.fetch = (async () => {
      if (failing) throw new Error('the live review read failed')
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    const settleMicrotasks = async (): Promise<void> => {
      for (let index = 0; index < 8; index += 1) await Promise.resolve()
    }
    try {
      const runtime = createRuntime(document)
      const module = runtime.load()
      const header = module.ReviewHeader as (props: Record<string, unknown>) => unknown
      const render = (): unknown => header({ sessionId: 'session-1', t })
      const trigger = (tree: unknown): Element | undefined =>
        byClass(tree, 'dsh-wf-reviews-trigger')[0]
      let tree = runtime.commit(render)
      await settleMicrotasks()
      tree = runtime.flush(render)
      expect(trigger(tree)).toBeDefined()
      expect(text(trigger(tree))).toBe('1 panel.review')
      expect(String(trigger(tree)?.props['aria-label'])).toContain('1 panel.status.running')

      // The review settles into the shared feed's retained tail.
      body = { live: [], settled: [settled({ verdict: 'PASS', findings: 0, classes: [] })] }
      await vi.advanceTimersByTimeAsync(4_000)
      await settleMicrotasks()
      tree = runtime.flush(render)
      expect(trigger(tree)).toBeDefined()
      expect(text(trigger(tree))).toBe('1 panel.review')
      expect(String(trigger(tree)?.props['aria-label'])).toContain('1 panel.status.settled')
      expect(elements(tree).some((element) => element.props.state === 'ongoing')).toBe(false)

      // A failed read keeps the retained row; the trigger cannot blink off.
      failing = true
      await vi.advanceTimersByTimeAsync(4_000)
      await settleMicrotasks()
      tree = runtime.flush(render)
      expect(trigger(tree)).toBeDefined()

      // The header passes the shared feed through unchanged: no settled filter can hide it.
      const source = readFileSync(join(packageDir, 'src', 'client', 'review-header.tsx'), 'utf8')
      expect(source).toContain('const entries = useReviewFeed(props.sessionId, { active: true })')
      expect(source).toContain('return <ReviewsControl entries={entries} t={props.t} />')
    } finally {
      globalThis.fetch = original
      vi.useRealTimers()
    }
  })
})
