import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * Mounts the registered right-sidebar pane and drives it to its Report segment
 * with the real wire payload. A minimal hook runtime replaces React so the
 * container's state transitions, effects, and fetch reads are observable.
 */

const hoisted = vi.hoisted(() => ({
  element: (type: unknown, props: unknown) => ({
    type,
    props: (props ?? {}) as Record<string, unknown>,
  }),
  component: (name: string) => (props: Record<string, unknown>) => ({
    type: name,
    props: props ?? {},
  }),
}))

const runtime = vi.hoisted(() => ({
  states: [] as unknown[],
  deps: [] as Array<readonly unknown[] | undefined>,
  pending: [] as Array<{ deps?: readonly unknown[]; run: () => unknown }>,
  index: 0,
  dirty: false,
  cleanups: [] as Array<() => void>,
}))

vi.mock('react', () => ({
  useState: (initial: unknown) => {
    const slot = runtime.index
    runtime.index += 1
    if (!(slot in runtime.states)) {
      runtime.states[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial
    }
    const set = (next: unknown): void => {
      const value =
        typeof next === 'function'
          ? (next as (previous: unknown) => unknown)(runtime.states[slot])
          : next
      if (Object.is(value, runtime.states[slot])) return
      runtime.states[slot] = value
      runtime.dirty = true
    }
    return [runtime.states[slot], set]
  },
  useEffect: (callback: () => unknown, deps?: readonly unknown[]) => {
    const slot = runtime.index
    runtime.index += 1
    const previous = runtime.deps[slot]
    const changed =
      previous === undefined ||
      deps === undefined ||
      deps.length !== previous.length ||
      deps.some((value, position) => value !== previous[position])
    if (!changed) return
    runtime.deps[slot] = deps === undefined ? undefined : [...deps]
    runtime.pending.push({ ...(deps === undefined ? {} : { deps }), run: callback })
  },
  useRef: (initial: unknown) => {
    const slot = runtime.index
    runtime.index += 1
    if (!(slot in runtime.states)) runtime.states[slot] = { current: initial }
    return runtime.states[slot]
  },
}))

vi.mock('react/jsx-runtime', () => ({
  jsx: hoisted.element,
  jsxs: hoisted.element,
  Fragment: Symbol('Fragment'),
}))

vi.mock('react/jsx-dev-runtime', () => ({
  jsxDEV: hoisted.element,
  Fragment: Symbol('Fragment'),
}))

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: hoisted.component('Button'),
  Tag: hoisted.component('Tag'),
  StateDot: hoisted.component('StateDot'),
  TextShimmer: hoisted.component('TextShimmer'),
  IconBranchOutlineRegular: hoisted.component('IconBranchOutlineRegular'),
  relativeTime: () => ({ unit: 'now', n: 0 }),
}))

import { apply } from '../src/client/index.tsx'

const NOW = '2026-11-26T00:00:00.000Z'

interface Element {
  type: unknown
  props: Record<string, unknown>
}

interface Rendered {
  readonly elements: Element[]
  readonly text: string
}

function walk(node: unknown, rendered: { elements: Element[]; text: string[] }): void {
  if (node === null || node === undefined || typeof node === 'boolean') return
  if (typeof node === 'string' || typeof node === 'number') {
    rendered.text.push(String(node))
    return
  }
  if (Array.isArray(node)) {
    for (const entry of node) walk(entry, rendered)
    return
  }
  const element = node as Element
  if (typeof element.type === 'function') {
    walk((element.type as (props: unknown) => unknown)(element.props), rendered)
    return
  }
  rendered.elements.push(element)
  walk(element.props.children, rendered)
}

const fetchCalls: string[] = []
const listPayload = {
  repo: {
    primary: '/repo/main',
    base: 'main',
    scope: 'managed',
    sweepAt: '04:00',
    staleDays: 7,
    minIdleMinutes: 15,
  },
  worktrees: [
    {
      path: '/repo/main',
      branch: 'main',
      head: 'a'.repeat(40),
      primary: true,
      status: 'primary',
      reason: 'the primary checkout is never removed',
      permanent: true,
      safe: false,
      eligible: false,
      detached: false,
      created: NOW,
      lastActivity: NOW,
      merged: true,
      changedFiles: 0,
      unmergedCommits: 0,
    },
    {
      path: '/repo/main/../wt-1',
      branch: 'lane-one',
      head: 'b'.repeat(40),
      primary: false,
      status: 'merged',
      reason: 'merged into the base branch and clean; the branch is kept',
      permanent: false,
      safe: true,
      eligible: true,
      detached: false,
      created: NOW,
      lastActivity: NOW,
      merged: true,
      changedFiles: 0,
      unmergedCommits: 0,
    },
  ],
}
const reportsPayload = {
  reports: [
    {
      at: NOW,
      trigger: 'schedule',
      base: 'main',
      removed: [{ path: '/repo/main/../wt-removed', status: 'merged', reason: 'merged' }],
      kept: [{ path: '/repo/main/../wt-2', status: 'unmerged', reason: '2 commits outside main' }],
      failed: [],
    },
  ],
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      fetchCalls.push(url)
      if (url.includes('/list')) return json(listPayload)
      if (url.includes('/reports')) return json(reportsPayload)
      if (url.includes('/sweep')) return json({ report: reportsPayload.reports[0] })
      return json({ ok: true, path: 'x', forced: false })
    }),
  )
}

function beginRender(): void {
  runtime.index = 0
  runtime.pending = []
}

async function render(
  root: () => unknown,
  options: { clicks?: Array<(elements: Element[]) => void> } = {},
): Promise<{ rendered: Rendered }> {
  let last: Rendered = { elements: [], text: '' }
  for (let pass = 0; pass < 12; pass += 1) {
    beginRender()
    runtime.dirty = false
    const rendered: { elements: Element[]; text: string[] } = { elements: [], text: [] }
    walk(root(), rendered)
    last = { elements: rendered.elements, text: rendered.text.join(' ') }
    const pending = runtime.pending.splice(0)
    for (const effect of pending) {
      const cleanup = effect.run()
      if (typeof cleanup === 'function') runtime.cleanups.push(cleanup)
    }
    if (options.clicks !== undefined && options.clicks.length > 0) {
      const click = options.clicks.shift()
      if (click !== undefined) click(last.elements)
    }
    if (!runtime.dirty && runtime.pending.length === 0) {
      await flushAsync()
      if (!runtime.dirty) break
    }
    await flushAsync()
  }
  return { rendered: last }
}

async function flushAsync(): Promise<void> {
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function tabButton(label: string, elements: Element[]): Element | undefined {
  return elements.find(
    (element) =>
      element.type === 'button' &&
      element.props.role === 'tab' &&
      typeof element.props.children === 'string' &&
      element.props.children.includes(label),
  )
}

describe('registered pane', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    fetchCalls.length = 0
    runtime.states.length = 0
    runtime.deps.length = 0
    runtime.cleanups.splice(0).forEach((cleanup) => {
      cleanup()
    })
  })

  it('fetches the real sweep and shows it in the Report segment', async () => {
    stubFetch()
    const tabs: Array<Record<string, unknown>> = []
    const slots: Array<Record<string, unknown>> = []
    let body: ((props: Record<string, unknown>) => unknown) | undefined
    const translate = (key: string): string => key
    const clientCtx = {
      get: (name: string) =>
        name === 'sidebarRightTabs'
          ? {
              register: (definition: Record<string, unknown>) => {
                tabs.push(definition)
                return () => undefined
              },
            }
          : name === 'slots'
            ? {
                inject: (_key: string, callback: () => () => void) => callback(),
                register: (
                  options: Record<string, unknown>,
                  component: (props: Record<string, unknown>) => unknown,
                ) => {
                  slots.push(options)
                  body = component
                  return () => undefined
                },
              }
            : name === 'locale'
              ? { register: () => () => undefined, bind: () => translate }
              : undefined,
      effect: (callback: () => () => void) => {
        callback()
        return () => undefined
      },
      inject: (_deps: readonly string[], callback: (ctx: unknown) => void) => callback(clientCtx),
    }
    apply(clientCtx as never)
    expect(tabs).toHaveLength(1)
    expect(body).toBeTypeOf('function')
    const tab = {
      visible: true,
      navigation: { address: 'sidebar://worktrees' },
      actions: { bindCommands: () => () => undefined },
    }
    const root = (): unknown =>
      (body as (props: Record<string, unknown>) => unknown)({
        useTabInfo: () => ({ tab }),
        sessionId: 'session-1',
        t: translate,
        useSession: (select: (snapshot: { openState: string }) => unknown) =>
          select({ openState: 'open' }),
      })

    // First render: the container loads the list and reports; the Worktrees
    // segment then shows the inventory.
    const first = await render(root)
    expect(fetchCalls.some((url) => url.includes('/list'))).toBe(true)
    expect(fetchCalls.some((url) => url.includes('/reports'))).toBe(true)
    expect(first.rendered.text).toContain('lane-one')

    // Click the Report tab and verify the segment displays the real sweep.
    const reportTab = tabButton('segment.report', first.rendered.elements)
    expect(reportTab).toBeDefined()
    await render(root, {
      clicks: [
        (elements) => {
          const button = tabButton('segment.report', elements)
          if (button !== undefined) (button.props.onClick as () => void)()
        },
      ],
    })
    // One more pass lets the click's state commit and the Report body render.
    const settled = await render(root)
    expect(settled.rendered.text).toContain('/repo/main/../wt-removed')
    expect(settled.rendered.text).toContain('2 commits outside main')
    expect(settled.rendered.text).toContain('report.kept')
  })
})
