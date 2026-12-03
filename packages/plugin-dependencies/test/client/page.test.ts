import { describe, expect, it, vi } from 'vitest'
import type { WireRow, WireSnapshot } from '../../src/client/wire.ts'

type Element = { type: unknown; props: Record<string, unknown> }

const runtime = vi.hoisted(() => {
  const state: {
    values: unknown[]
    refs: Array<{ current: unknown }>
    cursor: number
    rerender: () => void
  } = { values: [], refs: [], cursor: 0, rerender: () => {} }
  return state
})

vi.mock('react', () => ({
  useState(initial: unknown) {
    const index = runtime.cursor
    runtime.cursor += 1
    if (runtime.values.length <= index) {
      runtime.values[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
    }
    const set = (next: unknown): void => {
      runtime.values[index] =
        typeof next === 'function'
          ? (next as (value: unknown) => unknown)(runtime.values[index])
          : next
      runtime.rerender()
    }
    return [runtime.values[index], set]
  },
  useRef(initial: unknown) {
    const index = runtime.cursor
    runtime.cursor += 1
    if (runtime.refs.length <= index) runtime.refs[index] = { current: initial }
    return runtime.refs[index]
  },
  useEffect() {},
}))

const jsxRuntime = vi.hoisted(() => ({
  element(type: unknown, props: unknown): Element {
    return { type, props: (props ?? {}) as Record<string, unknown> }
  },
}))

vi.mock('react/jsx-runtime', () => ({
  jsx: jsxRuntime.element,
  jsxs: jsxRuntime.element,
  Fragment: Symbol('Fragment'),
}))
vi.mock('react/jsx-dev-runtime', () => ({
  jsxDEV: jsxRuntime.element,
  Fragment: Symbol('Fragment'),
}))

/**
 * The house control primitives render as named elements; the modal renders its
 * body and footer so the tree stays walkable. Escape is owned by the real
 * `Modal` and delivered through the same `onClose` callback driven below.
 */
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: 'Button',
  Checkbox: 'Checkbox',
  Pill: 'Pill',
  Modal(props: Record<string, unknown>) {
    if (props.open === false) return null
    return {
      type: 'div',
      props: {
        role: 'dialog',
        'aria-label': props.title,
        onClose: props.onClose,
        children: [{ type: 'h2', props: { children: props.title } }, props.children, props.footer],
      },
    }
  },
}))

import type { ComposerHandoff, HandoffAvailability } from '../../src/client/handoff.ts'
import {
  DependenciesIcon,
  DependenciesView,
  type DependenciesViewProps,
  PAGE_CSS,
  type Translate,
} from '../../src/client/page.tsx'
import { primaryLabel } from '../../src/client/plan.ts'
import type { StoreState } from '../../src/client/store.ts'

const t: Translate = (key, params) => {
  if (params === undefined) return key
  return `${key}:${Object.entries(params)
    .map(([name, value]) => `${name}=${String(value)}`)
    .join(',')}`
}

function wire(overrides: Partial<WireRow> & Pick<WireRow, 'id' | 'shape' | 'state'>): WireRow {
  return {
    name: overrides.id,
    group: 'bundled',
    current: '1.0.0',
    target: '1.1.0',
    latest: '1.1.0',
    detail: 'detail for the row',
    releaseAvailable: true,
    releaseUrl: 'https://example.test/release',
    presence: null,
    range: null,
    owner: { document: 'docs/example.md' },
    update: {
      class: 'edit',
      command: 'Edit docs/example.md to {target}',
      followUp: ['Run the check.'],
    },
    risk: 'one risk',
    ...overrides,
  } as WireRow
}

function data(rows: readonly WireRow[], overrides: Partial<WireSnapshot> = {}): WireSnapshot {
  return {
    checkedAt: '2026-11-28T00:00:00.000Z',
    lastAttemptAt: '2026-11-28T00:00:00.000Z',
    lastAttemptFailed: false,
    degraded: false,
    rows,
    previous: null,
    ...overrides,
  }
}

function ready(rows: readonly WireRow[], overrides: Partial<WireSnapshot> = {}): StoreState {
  return { phase: 'ready', data: data(rows, overrides), error: null, checking: false }
}

const TOKEN = { sessionId: 's1' }

function fakeHandoff(overrides: Partial<ComposerHandoff> = {}): ComposerHandoff & {
  write: ReturnType<typeof vi.fn>
  begin: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
} {
  const write = vi.fn(() => ({ ok: true as const, appended: false }))
  const begin = vi.fn(() => ({ ok: true as const, existingDraft: '', token: TOKEN }))
  const cancel = vi.fn()
  return {
    availability: () => ({ available: true, reason: '' }),
    begin,
    write,
    cancel,
    ...overrides,
    // Keep the spies even when a test passes its own implementation.
  } as ComposerHandoff & {
    write: ReturnType<typeof vi.fn>
    begin: ReturnType<typeof vi.fn>
    cancel: ReturnType<typeof vi.fn>
  }
}

function renderView(
  snapshot: StoreState,
  options: {
    availability?: HandoffAvailability
    handoff?: ComposerHandoff & {
      write: ReturnType<typeof vi.fn>
      begin: ReturnType<typeof vi.fn>
      cancel: ReturnType<typeof vi.fn>
    }
    onCheck?: () => void
  } = {},
): {
  tree: Element
  handoff: ReturnType<typeof fakeHandoff>
  rerender: () => void
  setAvailability: (availability: HandoffAvailability) => void
} {
  const handoff = options.handoff ?? fakeHandoff()
  let availability = options.availability ?? { available: true, reason: '' }
  const props: DependenciesViewProps = {
    t,
    snapshot,
    availability,
    handoff,
    onCheck: options.onCheck ?? (() => {}),
  }
  runtime.values = []
  runtime.refs = []
  runtime.cursor = 0
  let tree = { type: 'empty', props: {} } as Element
  runtime.rerender = () => {
    runtime.cursor = 0
    tree = DependenciesView({ ...props, availability }) as Element
  }
  runtime.rerender()
  return {
    get tree() {
      return tree
    },
    handoff,
    rerender: () => {
      runtime.rerender()
    },
    setAvailability: (next) => {
      availability = next
      runtime.rerender()
    },
  } as {
    tree: Element
    handoff: ReturnType<typeof fakeHandoff>
    rerender: () => void
    setAvailability: (availability: HandoffAvailability) => void
  }
}

/** A fake DOM opener the page can focus after a confirmation closes. */
function opener(): { focus: ReturnType<typeof vi.fn>; disabled: boolean; isConnected: boolean } {
  return { focus: vi.fn(), disabled: false, isConnected: true }
}

function isElement(value: unknown): value is Element {
  return typeof value === 'object' && value !== null && 'type' in value && 'props' in value
}

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`${label} not found`)
  return value
}

function walk(value: unknown, visit: (element: Element) => void): void {
  if (Array.isArray(value)) {
    for (const entry of value) walk(entry, visit)
    return
  }
  if (!isElement(value)) return
  if (typeof value.type === 'function') {
    walk((value.type as (props: Record<string, unknown>) => unknown)(value.props), visit)
    return
  }
  visit(value)
  const children = value.props.children
  if (Array.isArray(children)) {
    for (const child of children) walk(child, visit)
  } else if (children !== undefined) {
    walk(children, visit)
  }
}

function findAll(tree: Element, predicate: (element: Element) => boolean): Element[] {
  const found: Element[] = []
  walk(tree, (element) => {
    if (predicate(element)) found.push(element)
  })
  return found
}

function textOf(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(textOf).join('')
  if (!isElement(value)) return ''
  if (typeof value.type === 'function') {
    return textOf((value.type as (props: Record<string, unknown>) => unknown)(value.props))
  }
  return textOf(value.props.children)
}

/** The page's buttons are the house `Button`; row disclosures stay native. */
function button(tree: Element, label: string): Element {
  const found = findAll(
    tree,
    (element) => element.type === 'Button' && textOf(element).includes(label),
  )[0]
  if (found === undefined) throw new Error(`button ${label} not found`)
  return found
}

function click(tree: Element, label: string): void {
  const found = button(tree, label)
  ;(found.props.onClick as () => void)()
}

function primary(tree: Element): Element {
  return must(
    findAll(
      tree,
      (element) => element.type === 'Button' && element.props.className === 'dsh-deps-primary',
    )[0],
    'primary',
  )
}

function checkbox(tree: Element, name: string): Element {
  const found = findAll(
    tree,
    (element) => element.type === 'Checkbox' && element.props.label === `row.select:name=${name}`,
  )[0]
  if (found === undefined) throw new Error(`checkbox ${name} not found`)
  return found
}

function dialog(tree: Element): Element {
  return must(findAll(tree, (element) => element.props.role === 'dialog')[0], 'dialog')
}

function groupHead(tree: Element, label: string): Element {
  return must(
    findAll(tree, (element) => element.type === 'h3' && textOf(element).includes(label))[0],
    `group ${label}`,
  )
}

/** Every keyboard-reachable control in rendered tree order, described for comparison. */
function controlOrder(tree: Element): string[] {
  const order: string[] = []
  walk(tree, (element) => {
    if (element.type === 'Checkbox') order.push(`check:${String(element.props.label)}`)
    else if (element.type === 'Button') order.push(`button:${textOf(element)}`)
    else if (element.type === 'button') order.push(`row:${textOf(element).charAt(0)}`)
    else if (element.type === 'a' && typeof element.props.href === 'string') {
      order.push(`link:${String(element.props.href)}`)
    }
  })
  return order
}

describe('page states', () => {
  it('renders the loading state with its next action', () => {
    const { tree } = renderView({ phase: 'loading', data: null, error: null, checking: true })
    const text = textOf(tree)
    expect(text).toContain('state.loading')
    expect(text).toContain('state.loadingNext')
    expect(text).toContain('reason.checking')
  })

  it('renders the unreachable-check state with a retry action', () => {
    const { tree } = renderView({
      phase: 'error',
      data: null,
      error: 'network down',
      checking: false,
    })
    expect(textOf(tree)).toContain('state.error')
    expect(textOf(tree)).toContain('network down')
    expect(button(tree, 'action.retry')).toBeDefined()
  })

  it('renders the empty state with its next action', () => {
    const { tree } = renderView(ready([]))
    expect(textOf(tree)).toContain('state.empty')
    expect(textOf(tree)).toContain('state.emptyNext')
  })

  it('renders the degraded state and keeps the local row facts', () => {
    const cli = wire({ id: 'cli', shape: 'release', state: 'could-not-check', target: null })
    const presence = wire({
      id: 'uv',
      shape: 'presence',
      state: 'installed',
      group: 'runtime',
      current: null,
      target: null,
      presence: null,
    })
    const { tree } = renderView(ready([cli, presence], { degraded: true }))
    const text = textOf(tree)
    expect(text).toContain('state.degraded')
    expect(text).toContain('state.couldNotCheck')
    expect(text).toContain('state.installed')
    expect(button(tree, 'action.retry')).toBeDefined()
    expect(text).not.toContain('state.partial')
  })

  it('groups rows by decision with counts and skips an empty group', () => {
    const rows = [
      wire({ id: 'release', shape: 'release', state: 'update', name: 'Library' }),
      wire({ id: 'current', shape: 'release', state: 'current', name: 'Current', target: null }),
      wire({
        id: 'installed',
        shape: 'presence',
        state: 'installed',
        name: 'uv',
        current: null,
        target: null,
      }),
      wire({
        id: 'node',
        shape: 'range',
        state: 'needs-attention',
        group: 'engine',
        current: '25.0.0',
        target: null,
        name: 'Node.js',
      }),
      wire({
        id: 'decision',
        shape: 'release',
        state: 'decision',
        name: 'Decision',
        target: null,
        latest: '2.0.0',
      }),
      wire({ id: 'unknown', shape: 'release', state: 'could-not-check', name: 'Unknown' }),
    ]
    const { tree } = renderView(ready(rows))
    expect(textOf(groupHead(tree, 'group.updatesReady'))).toContain('1')
    expect(textOf(groupHead(tree, 'group.upToDate'))).toContain('2')
    expect(textOf(groupHead(tree, 'group.needsAttention'))).toContain('2')
    expect(textOf(groupHead(tree, 'group.couldNotCheck'))).toContain('1')
    expect(textOf(tree)).toContain('state.update')
    expect(textOf(tree)).not.toContain('group.bundled')

    const onlyUpdate = renderView(ready([rows[0] as WireRow]))
    expect(textOf(groupHead(onlyUpdate.tree, 'group.updatesReady'))).toContain('1')
    expect(textOf(onlyUpdate.tree)).not.toContain('group.upToDate')
    expect(textOf(onlyUpdate.tree)).not.toContain('group.needsAttention')
    expect(textOf(onlyUpdate.tree)).not.toContain('group.couldNotCheck')
  })

  it('shows the previous successful check timestamp after a partial attempt', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'current', target: null })
    const { tree } = renderView(
      ready([release], {
        lastAttemptFailed: true,
        previous: { checkedAt: '2026-11-27T00:00:00.000Z', rows: [release] },
      }),
    )
    expect(textOf(tree)).toContain('state.attemptFailed')
    expect(textOf(tree)).toContain('meta.previous')
  })

  it('states a partial check with its row count', () => {
    const okay = wire({ id: 'a', shape: 'release', state: 'current', name: 'A', target: null })
    const failed = wire({ id: 'b', shape: 'release', state: 'could-not-check', name: 'B' })
    const other = wire({ id: 'c', shape: 'release', state: 'could-not-check', name: 'C' })
    expect(textOf(renderView(ready([okay, failed, other])).tree)).toContain('state.partial:count=2')
    expect(textOf(renderView(ready([okay, failed])).tree)).toContain('state.partialOne')
  })

  it('shows a last-check banner while a recheck runs over a snapshot', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const { tree } = renderView({ ...ready([release]), checking: true })
    expect(textOf(tree)).toContain('state.rechecking')
    expect(textOf(tree)).toContain('meta.checkedAt')
  })

  it('renders before a check has run as no timestamp and a disabled primary', () => {
    const { tree } = renderView({
      phase: 'ready',
      data: data([], { checkedAt: null }),
      error: null,
      checking: false,
    })
    expect(textOf(tree)).toContain('meta.noCheck')
    expect(primary(tree).props.disabled).toBe(true)
  })
})

describe('row anatomy and interaction', () => {
  it('puts a truncated name and monospace id beside a fixed status column', () => {
    const release = wire({
      id: 'dsh-studio-example-with-a-long-id',
      shape: 'release',
      state: 'update',
      name: 'A long upstream name that should truncate',
      presence: { state: 'installed', path: 'bin\\library.exe' },
    })
    const { tree } = renderView(ready([release]))
    const name = must(
      findAll(tree, (element) => element.props.className === 'dsh-deps-name')[0],
      'name',
    )
    expect(name.props.title).toBe('A long upstream name that should truncate')
    const id = must(findAll(tree, (element) => element.props.className === 'dsh-deps-id')[0], 'id')
    expect(id.type).toBe('code')
    expect(id.props.title).toBe('dsh-studio-example-with-a-long-id')
    expect(textOf(tree)).toContain('1.0.0')
    expect(textOf(tree)).toContain('1.1.0')
    expect(textOf(tree)).toContain('presence.installedAt:path=bin\\library.exe')
    const status = must(
      findAll(
        tree,
        (element) =>
          typeof element.props.className === 'string' &&
          String(element.props.className).includes('dsh-deps-chip'),
      )[0],
      'status chip',
    )
    expect(textOf(status)).toBe('state.update')
    expect(
      findAll(tree, (element) => element.props.className === 'dsh-deps-statuscol'),
    ).toHaveLength(1)
  })

  it('shows the checked latest value separately from the plan target', () => {
    const release = wire({
      id: 'release',
      shape: 'release',
      state: 'update',
      name: 'Library',
      current: '1.0.0',
      target: '1.2.0',
      latest: '2.0.0',
    })
    const { tree } = renderView(ready([release]))
    const text = textOf(tree)
    expect(text).toContain('row.pinned')
    expect(text).toContain('1.0.0')
    expect(text).toContain('row.targetLabel')
    expect(text).toContain('1.2.0')
    expect(text).toContain('row.latest')
    expect(text).toContain('2.0.0')
  })

  it('shows the running runtime and latest for a range row without a plan target', () => {
    const node = wire({
      id: 'node',
      shape: 'range',
      state: 'current',
      name: 'Node.js',
      group: 'engine',
      current: '24.18.0',
      target: null,
      latest: '25.0.0',
    })
    const { tree } = renderView(ready([node]))
    const text = textOf(tree)
    expect(text).toContain('row.running')
    expect(text).not.toContain('row.pinned')
    expect(text).toContain('24.18.0')
    expect(text).toContain('row.latest')
    expect(text).toContain('25.0.0')
    expect(text).not.toContain('row.targetLabel')
  })

  it('shows a fork behind its pin as current with the older upstream value', () => {
    const fork = wire({
      id: 'fork',
      shape: 'fork',
      state: 'current',
      name: 'Fork',
      current: '0.4.0',
      target: null,
      latest: '0.3.0',
    })
    const { tree } = renderView(ready([fork]))
    const text = textOf(tree)
    expect(text).toContain('state.current')
    expect(text).toContain('0.4.0')
    expect(text).toContain('row.latest')
    expect(text).toContain('0.3.0')
    expect(primary(tree).props.disabled).toBe(true)
  })

  it('states an unavailable latest on a versioned row and omits versions for presence', () => {
    const failed = wire({
      id: 'failed',
      shape: 'release',
      state: 'could-not-check',
      name: 'Failed',
      target: null,
      latest: null,
    })
    const uv = wire({
      id: 'uv',
      shape: 'presence',
      state: 'installed',
      name: 'uv',
      current: null,
      target: null,
      latest: null,
    })
    const failedText = textOf(renderView(ready([failed])).tree)
    expect(failedText).toContain('row.latestUnavailable')
    const presenceText = textOf(renderView(ready([uv])).tree)
    expect(presenceText).not.toContain('row.latestUnavailable')
    expect(presenceText).not.toContain('row.pinned')
  })

  it('renders the disabled reason as a quiet second line outside the status chip', () => {
    const decision = wire({
      id: 'decision',
      shape: 'release',
      state: 'decision',
      name: 'Decision',
      target: null,
      latest: '2.0.0',
    })
    const { tree } = renderView(ready([decision]))
    const reason = must(
      findAll(tree, (element) => element.props.className === 'dsh-deps-reason')[0],
      'reason',
    )
    expect(textOf(reason)).toContain('row.notSelectable')
    expect(textOf(reason)).toContain('reason.decision')
    const status = must(
      findAll(tree, (element) => element.props.className === 'dsh-deps-statuscol')[0],
      'status column',
    )
    const statusText = findAll(status, (element) => textOf(element).includes('reason.decision'))
    expect(statusText).toHaveLength(0)
  })

  it('expands a row to its result, owner, refresh, follow-up, release, and risk', () => {
    const release = wire({ id: 'release', shape: 'release', state: 'update', name: 'Library' })
    const render = renderView(ready([release]))
    const disclosureBefore = must(
      findAll(
        render.tree,
        (element) => element.type === 'button' && element.props['aria-expanded'] === false,
      )[0],
      'disclosure',
    )
    ;(disclosureBefore.props.onClick as () => void)()
    const text = textOf(render.tree)
    expect(text).toContain('detail.result')
    expect(text).toContain('detail for the row')
    expect(text).toContain('detail.owner')
    expect(text).toContain('docs/example.md')
    expect(text).toContain('detail.refresh')
    expect(text).toContain('detail.followUp')
    expect(text).toContain('Run the check.')
    expect(text).toContain('detail.release')
    expect(text).toContain('https://example.test/release')
    expect(text).toContain('detail.risk')
    const disclosureAfter = findAll(
      render.tree,
      (element) => element.type === 'button' && element.props['aria-expanded'] === true,
    )[0]
    expect(disclosureAfter).toBeDefined()
    expect(disclosureAfter?.props['aria-controls']).toBe('dsh-deps-expand-release')
  })

  it('substitutes the target in the expanded follow-up steps', () => {
    const release = wire({
      id: 'release',
      shape: 'release',
      state: 'update',
      name: 'Library',
      update: {
        class: 'edit',
        command: 'Edit docs/example.md to {target}',
        followUp: ['Set the `release` inventory entry to `{target}` before regenerating.'],
      },
    })
    const render = renderView(ready([release]))
    const disclosure = must(
      findAll(render.tree, (element) => element.props['aria-expanded'] === false)[0],
      'disclosure',
    )
    ;(disclosure.props.onClick as () => void)()
    const text = textOf(render.tree)
    expect(text).toContain('Set the `release` inventory entry to `1.1.0` before regenerating.')
    expect(text).not.toContain('{target}')
  })

  it('selects a row without opening its details', () => {
    const rows = [
      wire({ id: 'a', shape: 'release', state: 'update', name: 'A' }),
      wire({ id: 'b', shape: 'release', state: 'update', name: 'B' }),
    ]
    const render = renderView(ready(rows))
    const check = checkbox(render.tree, 'A')
    expect(check.props.checked).toBe(true)
    ;(check.props.onChange as (next: boolean) => void)(false)
    expect(textOf(render.tree)).toContain(primaryLabel(1))
    expect(textOf(render.tree)).not.toContain('detail.owner')
  })

  it('offers selection only for eligible rows', () => {
    const rows = [
      wire({ id: 'eligible', shape: 'release', state: 'update', name: 'Eligible' }),
      wire({ id: 'current', shape: 'release', state: 'current', name: 'Current', target: null }),
    ]
    const { tree } = renderView(ready(rows))
    expect(findAll(tree, (element) => element.type === 'Checkbox')).toHaveLength(1)
    expect(() => checkbox(tree, 'Current')).toThrow()
  })

  it('reaches the header check, each row, and the footer actions in reading order', () => {
    const rows = [
      wire({ id: 'a', shape: 'release', state: 'update', name: 'A' }),
      wire({ id: 'b', shape: 'release', state: 'current', name: 'B', target: null }),
    ]
    const { tree } = renderView(ready(rows))
    expect(controlOrder(tree)).toEqual([
      'button:action.check',
      'check:row.select:name=A',
      'row:A',
      'row:B',
      'button:plan.copy',
      'button:action.selectAll',
      `button:${primaryLabel(1)}`,
    ])
  })

  it('shows why the primary action is disabled for no selection and no live session', () => {
    const current = wire({ id: 'a', shape: 'release', state: 'current', name: 'A', target: null })
    const noSelection = renderView(ready([current]))
    expect(primary(noSelection.tree).props.disabled).toBe(true)
    expect(textOf(noSelection.tree)).toContain('reason.noSelection')
    expect(button(noSelection.tree, 'action.selectAll').props.disabled).toBe(true)

    const update = wire({ id: 'b', shape: 'release', state: 'update', name: 'B' })
    const noSession = renderView(ready([update]), {
      availability: { available: false, reason: 'Open a session first.' },
      handoff: fakeHandoff({
        availability: () => ({ available: false, reason: 'Open a session first.' }),
      }),
    })
    expect(primary(noSession.tree).props.disabled).toBe(true)
    expect(textOf(noSession.tree)).toContain('Open a session first.')
  })

  it('closes the confirmation through the modal close path without writing', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const handoff = fakeHandoff()
    const render = renderView(ready([release]), { handoff })
    const primaryButton = primary(render.tree)
    const focus = vi.fn()
    ;(primaryButton.props.ref as { current: unknown }).current = { focus }
    click(render.tree, primaryLabel(1))
    const open = dialog(render.tree)
    expect(open.props['aria-label']).toBe('confirm.title')
    ;(open.props.onClose as () => void)()
    expect(findAll(render.tree, (element) => element.props.role === 'dialog')).toHaveLength(0)
    expect(handoff.write).not.toHaveBeenCalled()
    expect(handoff.cancel).toHaveBeenCalledWith(TOKEN)
    expect(focus).toHaveBeenCalled()
  })

  it('returns focus to the primary action after cancel and after confirm', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const render = renderView(ready([release]))
    const primaryButton = primary(render.tree)
    const focus = vi.fn()
    ;(primaryButton.props.ref as { current: unknown }).current = { focus }
    click(render.tree, primaryLabel(1))
    click(render.tree, 'confirm.cancel')
    expect(focus).toHaveBeenCalled()

    click(render.tree, primaryLabel(1))
    click(render.tree, 'confirm.write')
    expect(focus).toHaveBeenCalledTimes(2)
  })

  it('reports the occupied composer before confirming and keeps the existing text', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const handoff = fakeHandoff({
      begin: vi.fn(() => ({
        ok: true as const,
        existingDraft: 'unsent text',
        token: TOKEN,
      })),
    })
    const render = renderView(ready([release]), { handoff })
    click(render.tree, primaryLabel(1))
    expect(textOf(render.tree)).toContain('confirm.occupied')
    click(render.tree, 'confirm.write')
    expect(handoff.write).toHaveBeenCalledWith(expect.stringContaining('Update plan'), TOKEN)
  })

  it('cancels without writing and without changing a row state', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const handoff = fakeHandoff()
    const render = renderView(ready([release]), { handoff })
    click(render.tree, primaryLabel(1))
    click(render.tree, 'confirm.cancel')
    expect(handoff.write).not.toHaveBeenCalled()
    expect(textOf(render.tree)).toContain('state.update')
    expect(textOf(render.tree)).not.toContain('handoff.done')
  })

  it('marks the handoff done only after a successful write and keeps row states', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const handoff = fakeHandoff()
    const render = renderView(ready([release]), { handoff })
    click(render.tree, primaryLabel(1))
    click(render.tree, 'confirm.write')
    expect(handoff.write).toHaveBeenCalledTimes(1)
    expect(textOf(render.tree)).toContain('handoff.done')
    expect(textOf(render.tree)).toContain('state.update')
  })

  it('does not claim a handoff when the write fails', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const handoff = fakeHandoff()
    handoff.write.mockReturnValue({ ok: false, reason: 'the composer closed' })
    const render = renderView(ready([release]), { handoff })
    click(render.tree, primaryLabel(1))
    click(render.tree, 'confirm.write')
    expect(textOf(render.tree)).not.toContain('handoff.done')
    expect(textOf(render.tree)).toContain('the composer closed')
    expect(textOf(render.tree)).toContain('state.update')
  })

  it('disables the plan and assessment actions when no session is live', () => {
    const decision = wire({
      id: 'd',
      shape: 'release',
      state: 'decision',
      name: 'Decision',
      target: null,
      latest: '2.0.0',
    })
    const render = renderView(ready([decision]), {
      availability: { available: false, reason: 'Open a session first.' },
      handoff: fakeHandoff({
        availability: () => ({ available: false, reason: 'Open a session first.' }),
      }),
    })
    expect(primary(render.tree).props.disabled).toBe(true)
    expect(textOf(render.tree)).toContain('Open a session first.')
    const disclosure = must(
      findAll(render.tree, (element) => element.props['aria-expanded'] === false)[0],
      'disclosure',
    )
    ;(disclosure.props.onClick as () => void)()
    const assess = must(
      findAll(
        render.tree,
        (element) => element.type === 'Button' && textOf(element).includes('row.assess'),
      )[0],
      'assess',
    )
    expect(assess.props.disabled).toBe(true)
  })

  it('routes an assessment through confirmation and writes it only once', () => {
    const decision = wire({
      id: 'd',
      shape: 'release',
      state: 'decision',
      name: 'Decision',
      target: null,
      latest: '2.0.0',
    })
    const handoff = fakeHandoff()
    const render = renderView(ready([decision]), { handoff })
    const disclosure = must(
      findAll(render.tree, (element) => element.props['aria-expanded'] === false)[0],
      'disclosure',
    )
    ;(disclosure.props.onClick as () => void)()
    const assess = must(
      findAll(
        render.tree,
        (element) => element.type === 'Button' && textOf(element).includes('row.assess'),
      )[0],
      'assess',
    )
    ;(assess.props.onClick as (event: { currentTarget: unknown }) => void)({
      currentTarget: opener(),
    })
    expect(handoff.write).not.toHaveBeenCalled()
    expect(textOf(render.tree)).toContain('confirm.assessTitle')
    click(render.tree, 'confirm.cancel')
    expect(handoff.write).not.toHaveBeenCalled()
    expect(handoff.cancel).toHaveBeenCalledWith(TOKEN)

    ;(assess.props.onClick as (event: { currentTarget: unknown }) => void)({
      currentTarget: opener(),
    })
    click(render.tree, 'confirm.assessWrite')
    expect(handoff.write).toHaveBeenCalledWith(
      expect.stringContaining('Assess the newer release 2.0.0'),
      TOKEN,
    )
    expect(textOf(render.tree)).toContain('state.decision')
    expect(textOf(render.tree)).not.toContain('handoff.done')
  })

  it('returns focus to the assessment opener when zero updates are selectable', () => {
    const decision = wire({
      id: 'd',
      shape: 'release',
      state: 'decision',
      name: 'Decision',
      target: null,
      latest: '2.0.0',
    })
    const handoff = fakeHandoff()
    const render = renderView(ready([decision]), { handoff })
    expect(primary(render.tree).props.disabled).toBe(true)
    const disclosure = must(
      findAll(render.tree, (element) => element.props['aria-expanded'] === false)[0],
      'disclosure',
    )
    ;(disclosure.props.onClick as () => void)()
    const assess = must(
      findAll(
        render.tree,
        (element) => element.type === 'Button' && textOf(element).includes('row.assess'),
      )[0],
      'assess',
    )
    const button = opener()
    ;(assess.props.onClick as (event: { currentTarget: unknown }) => void)({
      currentTarget: button,
    })
    click(render.tree, 'confirm.cancel')
    expect(button.focus).toHaveBeenCalled()

    ;(assess.props.onClick as (event: { currentTarget: unknown }) => void)({
      currentTarget: button,
    })
    click(render.tree, 'confirm.assessWrite')
    expect(button.focus).toHaveBeenCalledTimes(2)
  })

  it('shows a reason instead of an unpinned command for a row without a target', () => {
    const current = wire({
      id: 'pnpm',
      shape: 'release',
      state: 'current',
      name: 'pnpm',
      current: '11.28.5',
      target: null,
      update: { class: 'machine', command: 'npm install --global pnpm@{target}', followUp: [] },
    })
    const failed = wire({
      id: 'yaml',
      shape: 'release',
      state: 'could-not-check',
      name: 'yaml',
      target: null,
      update: { class: 'edit', command: 'Edit yaml to {target}', followUp: [] },
    })
    const render = renderView(ready([current, failed]))
    const disclosures = findAll(
      render.tree,
      (element) => element.type === 'button' && element.props['aria-expanded'] === false,
    )
    for (const disclosure of disclosures) {
      ;(disclosure.props.onClick as () => void)()
    }
    const text = textOf(render.tree)
    expect(text).toContain('detail.refreshUnavailable')
    expect(text).not.toContain('pnpm@')
    expect(text).not.toContain('Edit yaml to \n')
  })

  it('offers no assessment for a diverged commit row', () => {
    const diverged = wire({
      id: 'commit',
      shape: 'commit',
      state: 'decision',
      name: 'Commit',
      current: 'a'.repeat(40),
      target: null,
      latest: 'v2.0.0',
    })
    const render = renderView(ready([{ ...diverged, group: 'bundled' }]))
    const disclosure = must(
      findAll(render.tree, (element) => element.props['aria-expanded'] === false)[0],
      'disclosure',
    )
    ;(disclosure.props.onClick as () => void)()
    expect(
      findAll(
        render.tree,
        (element) => element.type === 'Button' && textOf(element).includes('row.assess'),
      ),
    ).toHaveLength(0)
  })

  it('expands a row with its exact refresh command, not the template', () => {
    const pnpm = wire({
      id: 'pnpm',
      shape: 'release',
      state: 'update',
      name: 'pnpm',
      current: '11.28.5',
      target: '11.28.6',
      update: { class: 'machine', command: 'npm install --global pnpm@{target}', followUp: [] },
    })
    const render = renderView(ready([pnpm]))
    const disclosure = must(
      findAll(render.tree, (element) => element.props['aria-expanded'] === false)[0],
      'disclosure',
    )
    ;(disclosure.props.onClick as () => void)()
    expect(textOf(render.tree)).toContain('npm install --global pnpm@11.28.6')
    expect(textOf(render.tree)).not.toContain('pnpm@{target}')
  })

  it('keeps the plan readable and copyable without a live session', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const render = renderView(ready([release]), {
      availability: { available: false, reason: 'Open a session first.' },
      handoff: fakeHandoff({
        availability: () => ({ available: false, reason: 'Open a session first.' }),
      }),
    })
    expect(textOf(render.tree)).toContain('plan.preview')
    expect(textOf(render.tree)).toContain('Update plan: 1 selected update.')
    expect(button(render.tree, 'plan.copy')).toBeDefined()
    expect(primary(render.tree).props.disabled).toBe(true)
  })

  it('disables the confirmation write when the session closes while it is open', () => {
    const release = wire({ id: 'a', shape: 'release', state: 'update', name: 'A' })
    const handoff = fakeHandoff()
    const render = renderView(ready([release]), { handoff })
    click(render.tree, primaryLabel(1))
    render.setAvailability({ available: false, reason: 'The session closed.' })
    const write = button(render.tree, 'confirm.write')
    expect(write.props.disabled).toBe(true)
    expect(textOf(render.tree)).toContain('The session closed.')
  })

  it('updates the announced count when a row is unchecked', () => {
    const rows = [
      wire({ id: 'a', shape: 'release', state: 'update', name: 'A' }),
      wire({ id: 'b', shape: 'release', state: 'update', name: 'B' }),
    ]
    const render = renderView(ready(rows))
    expect(textOf(render.tree)).toContain(primaryLabel(2))
    const check = checkbox(render.tree, 'A')
    ;(check.props.onChange as (next: boolean) => void)(false)
    expect(textOf(render.tree)).toContain(primaryLabel(1))
  })

  it('exposes the icon as decorative markup', () => {
    const icon = DependenciesIcon({ size: 16 }) as Element
    expect(icon.props['aria-hidden']).toBe('true')
    expect(PAGE_CSS).toContain(':focus-visible')
    expect(PAGE_CSS).toContain('--dsh-deps-status-width')
    expect(PAGE_CSS).toContain('@container (width <= 560px)')
    expect(PAGE_CSS).not.toMatch(/#[0-9a-f]{3,6}/iu)
  })
})
