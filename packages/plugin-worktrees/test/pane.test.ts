import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

/**
 * Mounts the registered right-sidebar pane and drives the C flow with the real
 * wire payload: the current workspace, History, the review with its
 * acknowledgement-gated force delete, and the bulk cleanup preview.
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
      // A response from a torn-down render must not mutate the cleared slots,
      // matching React's no-op update after unmount.
      if (!(slot in runtime.states)) return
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
  IconBranchOutlineRegular: hoisted.component('IconBranchOutlineRegular'),
  TextShimmer: hoisted.component('TextShimmer'),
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

function textOf(node: unknown): string {
  const rendered = { elements: [] as Element[], text: [] as string[] }
  walk(node, rendered)
  return rendered.text.join(' ')
}

const fetchCalls: string[] = []
/** Bodies of the POSTs the pane made through its stubbed Host routes. */
const requestBodies: Array<Record<string, unknown>> = []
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
  readonly unmerged: string
  readonly locked: string
}

/** A merged and clean lane, an unmerged dirty lane, and a locked lane. */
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
  const unmerged = join(container, 'lane-kept')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-kept', unmerged])
  await writeFile(join(unmerged, 'kept.txt'), 'kept\n', 'utf8')
  git(unmerged, ['add', '.'])
  git(unmerged, ['commit', '-qm', 'unmerged work'])
  await writeFile(join(unmerged, 'kept.txt'), 'edited after the commit\n', 'utf8')
  const locked = join(container, 'lane-locked')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-locked', locked])
  git(root, ['worktree', 'lock', locked])
  return { root, merged, unmerged, locked }
}

function hostFor(root: string): WorktreeHost {
  return createWorktreeHost({
    config: { staleDays: 7, sweepAt: '04:00', autoRemove: 'managed', minIdleMinutes: 0 },
    workspaceOf: (sessionId) => (sessionId === 'session-1' ? root : undefined),
    readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
    readRepository: (workspace) => readRepository(workspace),
    liveAgentCount: async () => 0,
    liveAgentCountNow: () => 0,
    remove: (primary, path, force, signal) => removeCheckout(primary, path, force, {}, signal),
    reportRoot: join(root, '..', basename(root) + '-reports'),
    startSchedules: false,
  })
}

/** Dispatch the pane's relative URLs to the real Host routes. */
function stubRoutes(routes: readonly FetchRoute[]): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      fetchCalls.push(String(url))
      if (typeof init?.body === 'string') {
        requestBodies.push(JSON.parse(init.body) as Record<string, unknown>)
      }
      const parsed = new URL(String(url), 'http://host')
      const route = routes.find((entry) => entry.path === parsed.pathname)
      if (route === undefined) return new Response('{}', { status: 404 })
      return route.fetch(new Request(parsed.href, init))
    }),
  )
}

/** Mount the registered pane over the real routes; returns its root renderer. */
function mountPanel(routes: readonly FetchRoute[]): () => unknown {
  stubRoutes(routes)
  let body: ((props: Record<string, unknown>) => unknown) | undefined
  const translate = (key: string): string => key
  const clientCtx = {
    get: (name: string) =>
      name === 'sidebarRightTabs'
        ? { register: () => () => undefined }
        : name === 'slots'
          ? {
              inject: (_key: string, callback: () => () => void) => callback(),
              register: (
                _options: Record<string, unknown>,
                component: (props: Record<string, unknown>) => unknown,
              ) => {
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
  const component = body
  if (component === undefined) throw new Error('the pane registered no body')
  const tab = {
    visible: true,
    navigation: { address: 'sidebar://worktrees' },
    actions: { bindCommands: () => () => undefined },
  }
  return () =>
    component({
      useTabInfo: () => ({ tab }),
      sessionId: 'session-1',
      t: translate,
      useSession: (select: (snapshot: { openState: string }) => unknown) =>
        select({ openState: 'open' }),
    })
}

/** Render until the pane reaches the expected state. */
async function settle(
  root: () => unknown,
  done: (rendered: Rendered) => boolean,
  timeoutMs = 120_000,
): Promise<Rendered> {
  const started = Date.now()
  let current = (await render(root)).rendered
  while (!done(current)) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(
        `the pane did not reach the expected state; text=${current.text.slice(-700)}; requests=${fetchCalls.slice(-6).join(', ')}; bodies=${JSON.stringify(requestBodies)}`,
      )
    }
    await flushAsync()
    current = (await render(root)).rendered
  }
  return current
}

interface ClickOptions {
  readonly clicks?: Array<(elements: Element[]) => void>
}

function beginRender(): void {
  runtime.index = 0
  runtime.pending = []
}

async function render(
  root: () => unknown,
  options: ClickOptions = {},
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

function buttonByText(elements: Element[], label: string): Element | undefined {
  return elements.find((element) => element.type === 'button' && textOf(element).trim() === label)
}

function buttonContaining(elements: Element[], label: string): Element | undefined {
  return elements.find((element) => element.type === 'button' && textOf(element).includes(label))
}

function inputByLabel(elements: Element[], label: string): Element | undefined {
  return elements.findLast(
    (element) => element.type === 'input' && element.props['aria-label'] === label,
  )
}

function click(element: Element | undefined, label: string): void {
  if (element === undefined) throw new Error(`no ${label}`)
  ;(element.props.onClick as () => void)()
}

function worktreeListed(root: string, path: string): boolean {
  const normalize = (value: string): string => {
    let current = resolve(value)
    const missing: string[] = []
    for (;;) {
      try {
        const real = realpathSync.native(current)
        const whole = missing.length === 0 ? real : join(real, ...missing.reverse())
        return whole.replaceAll('\\', '/').toLowerCase()
      } catch {
        const parent = dirname(current)
        if (parent === current) return resolve(value).replaceAll('\\', '/').toLowerCase()
        missing.push(basename(current))
        current = parent
      }
    }
  }
  return git(root, ['worktree', 'list', '--porcelain'])
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .some((line) => normalize(line.slice('worktree '.length)) === normalize(path))
}

function branchExists(root: string, branch: string): boolean {
  try {
    git(root, ['rev-parse', '--verify', `refs/heads/${branch}`])
    return true
  } catch {
    return false
  }
}

/** Run one manual sweep through the real route. */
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

describe('registered pane', { timeout: 300_000 }, () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    fetchCalls.length = 0
    requestBodies.length = 0
    activeHost?.dispose()
    activeHost = undefined
    runtime.states.length = 0
    runtime.deps.length = 0
    runtime.cleanups.splice(0).forEach((cleanup) => {
      cleanup()
    })
  })

  it('opens on the current workspace cleanup view', async () => {
    const fixture = await createRepository()
    const host = hostFor(fixture.root)
    activeHost = host
    const routes = createWorktreeRoutes(host.routes)
    const root = mountPanel(routes)

    const shown = await settle(root, (rendered) => rendered.text.includes('lane-kept'))
    expect(shown.text).toContain('nav.workspaces')
    expect(shown.text).toContain('nav.history')
    expect(shown.text).toContain('hero.linkedSpace')
    expect(shown.text).toContain('label.worktrees')
    expect(shown.text).toContain('lane-real')
    expect(shown.text).toContain('bulk.selected')
    // No peer Report segment and no horizontal workspace tabs.
    expect(
      shown.elements.some((element) => element.type === 'button' && element.props.role === 'tab'),
    ).toBe(false)
  })

  it('shows the real sweep behind the History header link', async () => {
    const fixture = await createRepository()
    const host = hostFor(fixture.root)
    activeHost = host
    const routes = createWorktreeRoutes(host.routes)
    await runSweep(routes)
    const root = mountPanel(routes)

    const current = await settle(root, (rendered) => rendered.text.includes('lane-kept'))
    await render(root, {
      clicks: [
        (elements) => {
          const history = buttonContaining(elements, 'nav.history')
          if (history !== undefined) (history.props.onClick as () => void)()
        },
      ],
    })
    const history = await settle(
      root,
      (rendered) =>
        rendered.text.includes('history.removed') && rendered.text.includes('outside main'),
    )
    expect(history.text).toContain('actions.sweep')
    expect(history.text).toContain('lane-real')
    expect(current.text).not.toContain('history.removed')
  })

  it('reviews, refuses a changed fingerprint, then force-deletes after the acknowledgement', async () => {
    const fixture = await createRepository()
    const host = hostFor(fixture.root)
    activeHost = host
    const routes = createWorktreeRoutes(host.routes)
    const root = mountPanel(routes)
    await settle(root, (rendered) => rendered.text.includes('lane-kept'))

    // View changes opens the review; nothing has been removed yet.
    await render(root, {
      clicks: [
        (elements) => {
          click(buttonByText(elements, 'actions.viewChanges'), 'actions.viewChanges')
        },
      ],
    })
    const reviewed = await settle(
      root,
      (rendered) =>
        rendered.text.includes('review.title') && rendered.text.includes('unmerged work'),
    )
    expect(reviewed.text).toContain('review.force')
    expect(requestBodies.filter((body) => 'fingerprint' in body)).toHaveLength(0)
    expect(worktreeListed(fixture.root, fixture.unmerged)).toBe(true)

    // The checkout changes after the review: the old fingerprint is refused.
    await writeFile(join(fixture.unmerged, 'late.txt'), 'late\n', 'utf8')
    await render(root, {
      clicks: [
        (elements) => {
          const ack = inputByLabel(elements, 'review.force')
          if (ack === undefined) throw new Error('no acknowledgement checkbox')
          ;(ack.props.onChange as (event: unknown) => void)({ target: { checked: true } })
        },
      ],
    })
    await render(root, {
      clicks: [
        (elements) => {
          click(buttonByText(elements, 'review.force'), 'review.force')
        },
      ],
    })
    const refused = await settle(
      root,
      (rendered) =>
        rendered.text.includes('changed after the confirmation') &&
        rendered.text.includes('state.retry'),
    )
    // A refusal invalidates the old content+fingerprint pair; the review is
    // closed and only a successful re-read may reopen force deletion.
    expect(refused.text).not.toContain('review.title')
    expect(worktreeListed(fixture.root, fixture.unmerged)).toBe(true)
    await render(root, {
      clicks: [
        (elements) => {
          click(buttonContaining(elements, 'state.retry'), 'state.retry')
        },
      ],
    })
    await settle(root, (rendered) => rendered.text.includes('review.title'))
    await render(root, {
      clicks: [
        (elements) => {
          click(buttonContaining(elements, 'review.working'), 'review.working')
        },
      ],
    })
    const refreshed = await settle(root, (rendered) => rendered.text.includes('late.txt'))
    expect(refreshed.text).toContain('late.txt')

    // Acknowledge the refreshed loss and force-delete; the branch remains.
    await render(root, {
      clicks: [
        (elements) => {
          const ack = inputByLabel(elements, 'review.force')
          if (ack === undefined) throw new Error('no acknowledgement checkbox')
          ;(ack.props.onChange as (event: unknown) => void)({ target: { checked: true } })
        },
      ],
    })
    await render(root, {
      clicks: [
        (elements) => {
          click(buttonByText(elements, 'review.force'), 'review.force')
        },
      ],
    })
    const removed = await settle(
      root,
      (rendered) =>
        rendered.text.includes('notice.deleted') && !rendered.text.includes('lane-kept'),
    )
    expect(removed.text).toContain('notice.deleted')
    expect(worktreeListed(fixture.root, fixture.unmerged)).toBe(false)
    expect(branchExists(fixture.root, 'lane-kept')).toBe(true)
    // Two remove requests, each bound to the fingerprint displayed at the time.
    const removals = requestBodies.filter((body) => body.path !== undefined && 'confirm' in body)
    expect(removals).toHaveLength(2)
    expect(removals[0]?.fingerprint).not.toBe(removals[1]?.fingerprint)
  })

  it('removes only safe rows by default and adds review rows through Select all removable', async () => {
    const fixture = await createRepository()
    const host = hostFor(fixture.root)
    activeHost = host
    const routes = createWorktreeRoutes(host.routes)
    const root = mountPanel(routes)
    await settle(root, (rendered) => rendered.text.includes('lane-kept'))

    // The bulk bar opens the shared preview with the safe row selected.
    await render(root, {
      clicks: [
        (elements) => {
          click(buttonContaining(elements, 'actions.remove'), 'actions.remove')
        },
      ],
    })
    const preview = await settle(
      root,
      (rendered) =>
        rendered.text.includes('cleanup.safe') && rendered.text.includes('cleanup.review'),
    )
    expect(inputByLabel(preview.elements, 'lane-real')?.props.checked).toBe(true)
    expect(inputByLabel(preview.elements, 'lane-kept')?.props.checked).toBe(false)
    expect(inputByLabel(preview.elements, 'lane-locked')).toBeUndefined()
    expect(preview.text).toContain('cleanup.inUse')
    expect(preview.text).toContain('lane-locked')

    // Select all removable adds the review row and turns the action into a force delete.
    await render(root, {
      clicks: [
        (elements) => {
          const all = buttonContaining(elements, 'cleanup.selectAll')
          if (all === undefined) throw new Error('no select-all button')
          ;(all.props.onClick as () => void)()
        },
      ],
    })
    const selected = await settle(
      root,
      (rendered) =>
        rendered.text.includes('cleanup.forceMany') &&
        rendered.text.includes('cleanup.lossInventory') &&
        inputByLabel(rendered.elements, 'cleanup.force')?.props.disabled === false,
    )
    expect(inputByLabel(selected.elements, 'lane-kept')?.props.checked).toBe(true)

    // The review confirmation must be loaded and acknowledged before the force
    // action is enabled; the batch then submits the stored fingerprint.
    await render(root, {
      clicks: [
        (elements) => {
          const ack = inputByLabel(elements, 'cleanup.force')
          if (ack === undefined) throw new Error('no cleanup acknowledgement')
          ;(ack.props.onChange as (event: unknown) => void)({ target: { checked: true } })
        },
      ],
    })
    await render(root, {
      clicks: [
        (elements) => {
          click(buttonContaining(elements, 'cleanup.forceMany'), 'cleanup.forceMany')
        },
      ],
    })
    const outcomes = await settle(root, (rendered) => rendered.text.includes('cleanup.outcomes'))
    expect(outcomes.text).toContain('cleanup.removed')
    // The locked row is part of the outcome inventory as a skipped row, not
    // silently absent from a batch that only iterated the selection.
    expect(outcomes.text).toContain('cleanup.skipped')
    const skipped = outcomes.elements.find(
      (element) => element.type === 'li' && textOf(element).includes('lane-locked'),
    )
    expect(skipped === undefined ? '' : textOf(skipped)).toContain('cleanup.skipped')
    expect(worktreeListed(fixture.root, fixture.locked)).toBe(true)
    expect(worktreeListed(fixture.root, fixture.merged)).toBe(false)
    expect(worktreeListed(fixture.root, fixture.unmerged)).toBe(false)
    expect(branchExists(fixture.root, 'lane-real')).toBe(true)
    expect(branchExists(fixture.root, 'lane-kept')).toBe(true)
  })

  it('drops an automatically selected safe row once a refresh makes it dirty', async () => {
    const fixture = await createRepository()
    const host = hostFor(fixture.root)
    activeHost = host
    const routes = createWorktreeRoutes(host.routes)
    const root = mountPanel(routes)
    const initial = await settle(root, (rendered) => rendered.text.includes('lane-kept'))
    expect(inputByLabel(initial.elements, 'lane-real')?.props.checked).toBe(true)
    expect(inputByLabel(initial.elements, 'lane-kept')?.props.checked).toBe(false)

    // The checkout becomes dirty after the safe row was auto-selected. A
    // refresh must drop the stale selection instead of confirming it.
    await writeFile(join(fixture.merged, 'dirty.txt'), 'dirty\n', 'utf8')
    await render(root, {
      clicks: [
        (elements) => {
          const refresh = elements.find(
            (element) =>
              element.type === 'button' && element.props['aria-label'] === 'actions.refresh',
          )
          if (refresh === undefined) throw new Error('no refresh button')
          ;(refresh.props.onClick as () => void)()
        },
      ],
    })
    const refreshed = await settle(
      root,
      (rendered) => inputByLabel(rendered.elements, 'lane-real')?.props.checked === false,
    )
    expect(inputByLabel(refreshed.elements, 'lane-real')?.props.checked).toBe(false)
  })

  it('drops a review row from the selection when its review cannot confirm', async () => {
    const fixture = await createRepository()
    const big = join(dirname(fixture.root), 'lane-big')
    git(fixture.root, ['worktree', 'add', '-q', '-b', 'lane-big', big])
    // A changed file over the fingerprint input budget leaves the row reviewable
    // but unconfirmable: the diff issues no fingerprint.
    await writeFile(join(big, 'big.bin'), '', 'utf8')
    await truncate(join(big, 'big.bin'), 17 * 1024 * 1024)
    const host = hostFor(fixture.root)
    activeHost = host
    const root = mountPanel(createWorktreeRoutes(host.routes))
    await settle(root, (rendered) => rendered.text.includes('lane-kept'))
    await render(root, {
      clicks: [
        (elements) => {
          click(buttonContaining(elements, 'actions.remove'), 'actions.remove')
        },
      ],
    })
    await settle(root, (rendered) => rendered.text.includes('cleanup.selectAll'))
    await render(root, {
      clicks: [
        (elements) => {
          const all = buttonContaining(elements, 'cleanup.selectAll')
          if (all === undefined) throw new Error('no select-all button')
          ;(all.props.onClick as () => void)()
        },
      ],
    })
    const refused = await settle(
      root,
      (rendered) => inputByLabel(rendered.elements, 'lane-big')?.props.checked === false,
    )
    // The unconfirmable review does not contribute to the selection or its loss
    // acknowledgement, while the other removable rows stay actionable.
    expect(refused.text).toContain('fingerprint input budget')
    expect(inputByLabel(refused.elements, 'lane-real')?.props.checked).toBe(true)
    expect(inputByLabel(refused.elements, 'lane-kept')?.props.checked).toBe(true)
  })

  it('measures an unvisited workspace when the overview opens', async () => {
    const first = await createRepository()
    const container = await mkdtemp(join(tmpdir(), 'worktrees-second-'))
    temporary.push(container)
    const secondRoot = join(container, 'second-repo')
    await mkdir(secondRoot, { recursive: true })
    git(secondRoot, ['init', '-q', '-b', 'main'])
    git(secondRoot, ['config', 'user.email', 'test@example.invalid'])
    git(secondRoot, ['config', 'user.name', 'pane test'])
    await writeFile(join(secondRoot, 'README.md'), '# second fixture\n', 'utf8')
    git(secondRoot, ['add', '.'])
    git(secondRoot, ['commit', '-qm', 'second fixture'])
    const secondLane = join(container, 'lane-second')
    git(secondRoot, ['worktree', 'add', '-q', '-b', 'lane-second', secondLane])
    const host = hostFor(first.root)
    activeHost = host
    await host.enroll(secondRoot)
    const root = mountPanel(createWorktreeRoutes(host.routes))
    await settle(root, (rendered) => rendered.text.includes('lane-kept'))

    await render(root, {
      clicks: [
        (elements) => {
          click(buttonByText(elements, 'nav.workspaces'), 'nav.workspaces')
        },
      ],
    })
    // The retained workspace was never measured; opening the overview starts
    // one scan for it instead of leaving its size unknown until a manual rescan.
    const overview = await settle(
      root,
      (rendered) =>
        rendered.text.includes('workspaces.summary') && !rendered.text.includes('sizes.never'),
    )
    expect(overview.text).toContain('second-repo')
    expect(requestBodies.some((body) => typeof body.workspace === 'string')).toBe(true)
  })

  it('opens the vertical workspaces overview from the header', async () => {
    const fixture = await createRepository()
    const host = hostFor(fixture.root)
    activeHost = host
    const routes = createWorktreeRoutes(host.routes)
    const root = mountPanel(routes)
    await settle(root, (rendered) => rendered.text.includes('lane-kept'))

    await render(root, {
      clicks: [
        (elements) => {
          click(buttonByText(elements, 'nav.workspaces'), 'nav.workspaces')
        },
      ],
    })
    const overview = await settle(root, (rendered) => rendered.text.includes('workspaces.current'))
    expect(overview.text).toContain('workspaces.summary')
    expect(overview.text).toContain('workspaces.cleanup')
    expect(overview.text).toContain('workspaces.open')
    expect(overview.text).toContain('actions.reviewAll')
    expect(overview.text).toContain('hero.linkedSpace')
  })
})
