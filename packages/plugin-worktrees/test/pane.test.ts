import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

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
import { readRepository, removeCheckout, resolveRepositoryIdentity } from '../src/host/git.ts'
import { createWorktreeHost, type WorktreeHost } from '../src/host/index.ts'
import { createWorktreeRoutes, type FetchRoute, WORKTREE_SWEEP_ROUTE } from '../src/host/routes.ts'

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
const temporary: string[] = []
let activeHost: WorktreeHost | undefined

afterAll(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((directory) =>
        rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).catch(
          () => undefined,
        ),
      ),
  )
})

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

interface Fixture {
  readonly root: string
  readonly merged: string
  readonly kept: string
}

/** A seeded repository whose sweep removes one lane and keeps an unmerged one. */
async function createRepository(): Promise<Fixture> {
  const container = await mkdtemp(join(tmpdir(), 'worktrees-pane-'))
  temporary.push(container)
  const root = join(container, 'repo')
  await mkdir(root, { recursive: true })
  git(root, ['init', '-q', '-b', 'main'])
  git(root, ['config', 'user.email', 'test@example.invalid'])
  git(root, ['config', 'user.name', 'pane test'])
  await writeFile(join(root, 'README.md'), '# fixture\n', 'utf8')
  git(root, ['add', '.'])
  git(root, ['commit', '-qm', 'fixture'])
  const merged = join(container, 'lane-real')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-real', merged])
  await writeFile(join(merged, 'done.txt'), 'done\n', 'utf8')
  git(merged, ['add', '.'])
  git(merged, ['commit', '-qm', 'lane work'])
  git(root, ['merge', '-q', '--ff-only', 'lane-real'])
  const kept = join(container, 'lane-kept')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-kept', kept])
  await writeFile(join(kept, 'kept.txt'), 'kept\n', 'utf8')
  git(kept, ['add', '.'])
  git(kept, ['commit', '-qm', 'unmerged work'])
  return { root, merged, kept }
}

function hostFor(root: string): WorktreeHost {
  return createWorktreeHost({
    config: { staleDays: 7, sweepAt: '04:00', autoRemove: 'managed', minIdleMinutes: 0 },
    workspaceOf: (sessionId) => (sessionId === 'session-1' ? root : undefined),
    readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
    readRepository: (workspace) => readRepository(workspace),
    liveAgentCount: async () => 0,
    remove: (primary, path, force, signal) => removeCheckout(primary, path, force, {}, signal),
    startSchedules: false,
  })
}

/** Dispatch the pane's relative URLs to the real Host routes. */
function stubRoutes(routes: readonly FetchRoute[]): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      fetchCalls.push(String(url))
      const parsed = new URL(String(url), 'http://host')
      const route = routes.find((entry) => entry.path === parsed.pathname)
      if (route === undefined) return new Response('{}', { status: 404 })
      return route.fetch(new Request(parsed.href))
    }),
  )
}

/** Run one manual sweep through the real route and return its report. */
async function runSweep(routes: readonly FetchRoute[]): Promise<void> {
  const route = routes.find((entry) => entry.path === WORKTREE_SWEEP_ROUTE)
  if (route === undefined) throw new Error('no sweep route')
  const response = await route.fetch(
    new Request(`http://host${WORKTREE_SWEEP_ROUTE}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session: 'session-1' }),
    }),
  )
  if (response.status !== 200) throw new Error(`sweep failed with ${String(response.status)}`)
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
      if (typeof cleanup === 'function') runtime.cleanups.push(cleanup as () => void)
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
    activeHost?.dispose()
    activeHost = undefined
    runtime.states.length = 0
    runtime.deps.length = 0
    runtime.cleanups.splice(0).forEach((cleanup) => {
      cleanup()
    })
  })

  it('fetches the real sweep and shows it in the Report segment', async () => {
    const fixture = await createRepository()
    const host = hostFor(fixture.root)
    activeHost = host
    const routes = createWorktreeRoutes(host.routes)
    // A real sweep removes the merged lane and persists the report the pane reads.
    await runSweep(routes)
    stubRoutes(routes)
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
    expect(first.rendered.text).toContain('lane-kept')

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
    expect(settled.rendered.text).toContain('lane-real')
    expect(settled.rendered.text).toContain('outside main')
    expect(settled.rendered.text).toContain('report.kept')
  })
})
