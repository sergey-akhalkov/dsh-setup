import { afterEach, describe, expect, it, vi } from 'vitest'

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

vi.mock('react', () => ({
  useState: (initial: unknown) => [
    typeof initial === 'function' ? (initial as () => unknown)() : initial,
    () => undefined,
  ],
  useEffect: () => undefined,
  useRef: (value: unknown) => ({ current: value }),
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
  relativeTime: (at: number, now: number) => {
    const minutes = Math.max(0, Math.round((now - at) / 60_000))
    if (minutes < 1) return { unit: 'now', n: 0 }
    if (minutes < 60) return { unit: 'minutes', n: minutes }
    if (minutes < 1440) return { unit: 'hours', n: Math.round(minutes / 60) }
    return { unit: 'days', n: Math.round(minutes / 1440) }
  },
}))

import {
  apply,
  PanelHeader,
  ReportView,
  type ReportViewProps,
  WorktreesView,
  type WorktreesViewProps,
} from '../src/client/index.tsx'
import {
  type Confirmation,
  DetailLoader,
  type DetailResponse,
  decodeDetailBody,
  decodeList,
  decodeReports,
  deleteWorktree,
  type ListResponse,
  ROOT_ADDRESS,
  requestRemove,
  requestSweep,
  statusTone,
  WORKTREES_ID,
  WORKTREES_KIND,
} from '../src/client/panel.ts'

const NOW = '2026-11-26T00:00:00.000Z'

function worktree(overrides: Partial<ListResponse['worktrees'][number]> = {}) {
  return {
    path: '/repo/main/../wt-1',
    branch: 'lane-test',
    head: 'a'.repeat(40),
    primary: false,
    status: 'merged',
    reason: 'merged into the base branch and clean; the branch is kept',
    permanent: false,
    safe: true,
    eligible: true,
    detached: false,
    created: NOW,
    lastActivity: NOW,
    changedFiles: 0,
    unmergedCommits: 0,
    ...overrides,
  }
}

function listFixture(): ListResponse {
  return {
    repo: {
      primary: '/repo/main',
      base: 'main',
      scope: 'managed',
      sweepAt: '04:00',
      staleDays: 7,
      minIdleMinutes: 15,
    },
    worktrees: [
      worktree(),
      worktree({
        path: '/repo/main/../wt-2',
        branch: 'lane-two',
        status: 'unmerged',
        permanent: false,
        safe: false,
        eligible: false,
        reason: '2 commits outside main',
        unmergedCommits: 2,
      }),
    ],
  }
}

function detailFixture(): DetailResponse {
  return {
    worktree: worktree({
      path: '/repo/main/../wt-2',
      status: 'unmerged',
      safe: false,
      eligible: false,
      reason: '2 commits outside main',
    }),
    commits: ['abc123 lane work', 'def456 more work'],
    commitsComplete: true,
    files: [{ path: 'changed.txt', code: ' M', untracked: false }],
    filesComplete: true,
    confirmation: {
      fingerprint: 'f'.repeat(64),
      reason: '2 commits outside main',
      commits: ['abc123 lane work', 'def456 more work'],
      commitsComplete: true,
      files: [{ path: 'changed.txt', code: ' M', untracked: false }],
      filesComplete: true,
    },
  }
}

function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((entry) => textOf(entry)).join(' ')
  if (typeof node === 'object') {
    const element = node as { type?: unknown; props?: Record<string, unknown> }
    if (typeof element.type === 'function') {
      return textOf((element.type as (props: unknown) => unknown)(element.props))
    }
    return textOf(element.props?.children)
  }
  return ''
}

function identity(key: string): string {
  return key
}

describe('wire decoders', () => {
  it('decodes the list, detail, and reports shapes', () => {
    expect(decodeList(listFixture())?.worktrees).toHaveLength(2)
    expect(decodeDetailBody(detailFixture())?.confirmation?.fingerprint).toBe('f'.repeat(64))
    const reports = decodeReports({
      reports: [
        {
          at: NOW,
          trigger: 'schedule',
          base: 'main',
          removed: [{ path: '/repo/main/../wt-1', status: 'merged', reason: 'merged' }],
          kept: [{ path: '/repo/main', status: 'primary', reason: 'primary checkout' }],
          failed: [],
        },
      ],
      failure: { at: NOW, message: 'disk full' },
    })
    expect(reports?.reports).toHaveLength(1)
    expect(reports?.failure?.message).toBe('disk full')
  })

  it('rejects a malformed row', () => {
    const broken = { ...listFixture(), worktrees: [{ path: '/x' }] }
    expect(decodeList(broken)).toBeUndefined()
    expect(decodeReports({ reports: 'nope' })).toBeUndefined()
  })

  it('maps every status to one stable tone', () => {
    expect(statusTone('merged')).toBe('success')
    expect(statusTone('unmerged')).toBe('warning')
    expect(statusTone('stalled')).toBe('warning')
    expect(statusTone('in use')).toBe('info')
    expect(statusTone('unknown-base')).toBe('danger')
    expect(statusTone('primary')).toBe('quiet')
    expect(statusTone('something-new')).toBe('neutral')
  })
})

describe('panel registration', () => {
  it('registers the tab type with a Start-page guide entry and the pane body', () => {
    const tabs: Array<Record<string, unknown>> = []
    const slots: Array<Record<string, unknown>> = []
    const dictionaries: Array<Record<string, string>> = []
    let body: ((props: Record<string, unknown>) => unknown) | undefined
    const t = identity
    const locale = {
      register: (_ns: string, _locale: string, dictionary: Record<string, string>) => {
        dictionaries.push(dictionary)
        return () => undefined
      },
      bind: () => t,
    }
    const tabsFace = {
      register: (definition: Record<string, unknown>) => {
        tabs.push(definition)
        return () => undefined
      },
    }
    const slotsFace = {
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
    const ctx = {
      get: (name: string) =>
        name === 'sidebarRightTabs'
          ? tabsFace
          : name === 'slots'
            ? slotsFace
            : name === 'locale'
              ? locale
              : undefined,
      effect: (callback: () => () => void) => {
        callback()
        return () => undefined
      },
      inject: () => () => undefined,
    }
    apply(ctx as never)
    expect(tabs).toHaveLength(1)
    const definition = tabs[0] as {
      id: string
      kind: string
      patterns: string[]
      guide: Array<{ commandId: string; title: () => string; icon?: unknown }>
    }
    expect(definition.id).toBe(WORKTREES_ID)
    expect(definition.kind).toBe(WORKTREES_KIND)
    expect(definition.patterns).toEqual([ROOT_ADDRESS])
    expect(definition.guide[0]?.commandId).toBe('worktrees.panel')
    expect(definition.guide[0]?.title()).toBe('guide.title')
    expect(definition.guide[0]?.icon).toBeTypeOf('function')
    expect(slots[0]?.name).toBe('sidebar.right.pane.tab')
    expect(slots[0]?.key).toBe(WORKTREES_ID)
    expect(dictionaries[0]?.['segment.report']).toBe('Report')
    expect(body).toBeTypeOf('function')
  })
})

describe('render states', () => {
  const props: WorktreesViewProps = {
    list: listFixture(),
    t: identity,
    now: new Date(NOW),
    onToggle: () => undefined,
    onDelete: () => undefined,
    onConfirmDelete: () => undefined,
    onCancelDelete: () => undefined,
  }

  it('renders a row, its expanded detail, and the confirmation', () => {
    const collapsed = textOf(WorktreesView(props))
    expect(collapsed).toContain('lane-test')
    expect(collapsed).toContain('merged into the base branch and clean; the branch is kept')
    expect(collapsed).toContain('actions.delete')
    expect(collapsed).not.toContain('abc123 lane work')

    const expanded = textOf(
      WorktreesView({
        ...props,
        expanded: '/repo/main/../wt-2',
        detail: detailFixture(),
        confirming: '/repo/main/../wt-2',
        confirmation: detailFixture().confirmation,
      }),
    )
    expect(expanded).toContain('abc123 lane work')
    expect(expanded).toContain('changed.txt')
    expect(expanded).toContain('confirm.title')
    expect(expanded).toContain('actions.confirmDelete')
  })

  it('renders an empty worktree list', () => {
    const empty = textOf(WorktreesView({ ...props, list: { ...listFixture(), worktrees: [] } }))
    expect(empty).toContain('empty.title')
  })

  it('renders the report with reasons for every kept row and the write failure', () => {
    const reportProps: ReportViewProps = {
      t: identity,
      now: new Date(NOW),
      value: {
        failure: { at: NOW, message: 'disk full' },
        reports: [
          {
            at: NOW,
            trigger: 'schedule',
            base: 'main',
            removed: [{ path: '/repo/main/../wt-1', status: 'merged', reason: 'merged' }],
            kept: [
              {
                path: '/repo/main',
                status: 'primary',
                reason: 'the primary checkout is never removed',
              },
              { path: '/repo/main/../wt-2', status: 'unmerged', reason: '2 commits outside main' },
            ],
            failed: [
              {
                path: '/repo/main/../wt-3',
                status: 'merged',
                reason: 'merged',
                error: 'file busy',
              },
            ],
          },
        ],
      },
    }
    const text = textOf(ReportView(reportProps))
    expect(text).toContain('report.failure')
    expect(text).toContain('disk full')
    expect(text).toContain('the primary checkout is never removed')
    expect(text).toContain('2 commits outside main')
    expect(text).toContain('file busy')
  })

  it('shows the write failure even when zero reports are persisted', () => {
    const text = textOf(
      ReportView({
        t: identity,
        value: { reports: [], failure: { at: NOW, message: 'junction escapes' } },
      }),
    )
    expect(text).toContain('junction escapes')
    expect(text).toContain('report.emptyTitle')
  })
})

describe('delete flow', () => {
  const confirmation: Confirmation = {
    fingerprint: 'f'.repeat(64),
    reason: '2 commits outside main',
    commits: ['abc123 lane work'],
    commitsComplete: true,
    files: [{ path: 'changed.txt', code: ' M', untracked: false }],
    filesComplete: true,
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends no confirmation for a safe row and confirm plus fingerprint after the second click', async () => {
    const bodies: Array<Record<string, unknown>> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>)
        return new Response(JSON.stringify({ ok: true, path: 'p', forced: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }),
    )
    expect(await deleteWorktree('s', 'p')).toEqual({ status: 'removed' })
    expect(bodies[0]).toEqual({ session: 's', path: 'p' })
    expect(await requestRemove('s', 'p', confirmation)).toEqual({
      ok: true,
      path: 'p',
      forced: false,
    })
    expect(bodies[1]).toEqual({
      session: 's',
      path: 'p',
      confirm: true,
      fingerprint: 'f'.repeat(64),
    })
  })

  it('reopens the confirmation when the Host refuses with a refreshed fingerprint', async () => {
    const refreshed: Confirmation = { ...confirmation, fingerprint: 'e'.repeat(64) }
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: 'changed', confirmation: refreshed }), {
            status: 409,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    )
    const outcome = await deleteWorktree('s', 'p', confirmation)
    expect(outcome).toEqual({
      status: 'refused',
      reason: 'changed',
      confirmation: refreshed,
    })
  })
})

/** Call every function component and collect the plain mock elements. */
function elementsOf(
  node: unknown,
  collected: Array<{ type: unknown; props: Record<string, unknown> }> = [],
) {
  if (node === null || node === undefined || typeof node !== 'object') return collected
  if (Array.isArray(node)) {
    for (const entry of node) elementsOf(entry, collected)
    return collected
  }
  const element = node as { type?: unknown; props?: Record<string, unknown> }
  if (typeof element.type === 'function') {
    elementsOf((element.type as (props: unknown) => unknown)(element.props), collected)
    return collected
  }
  collected.push({ type: element.type, props: element.props ?? {} })
  elementsOf(element.props?.children, collected)
  return collected
}

function buttonWith(label: string, node: unknown): { props: Record<string, unknown> } | undefined {
  return elementsOf(node).find(
    (element) => element.type === 'Button' && element.props.children === label,
  )
}

describe('panel rows and header', () => {
  const props: WorktreesViewProps = {
    list: listFixture(),
    t: identity,
    now: new Date(NOW),
    onToggle: () => undefined,
    onDelete: () => undefined,
    onConfirmDelete: () => undefined,
    onCancelDelete: () => undefined,
  }

  it('shows the empty state for a primary-only repository', () => {
    const empty = textOf(
      WorktreesView({
        ...props,
        list: {
          ...listFixture(),
          worktrees: [
            worktree({
              path: '/repo/main',
              branch: 'main',
              primary: true,
              status: 'primary',
              permanent: true,
              safe: false,
              eligible: false,
            }),
          ],
        },
      }),
    )
    expect(empty).toContain('empty.title')
    expect(empty).not.toContain('lane-test')
  })

  it('renders created and last-activity metadata on a row', () => {
    const text = textOf(
      WorktreesView({
        ...props,
        list: {
          ...listFixture(),
          worktrees: [
            worktree({
              created: '2026-11-25T23:59:00.000Z',
              lastActivity: '2026-11-25T23:00:00.000Z',
            }),
          ],
        },
      }),
    )
    expect(text).toContain('row.created')
    expect(text).toContain('1m ago')
    expect(text).toContain('row.lastActivity')
    expect(text).toContain('1h ago')
    expect(text).toContain('status.merged')
  })

  it('shows an unavailable list instead of a definitive empty history', () => {
    const text = textOf(
      WorktreesView({
        ...props,
        expanded: '/repo/main/../wt-2',
        detail: { ...detailFixture(), commits: [], commitsComplete: false },
      }),
    )
    expect(text).toContain('detail.commitsIncomplete')
    expect(text).not.toContain('detail.noCommits')
  })

  it('distinguishes two detached checkouts by path on their rows and in the confirmation', () => {
    const detached = (path: string) =>
      worktree({
        path,
        branch: null,
        detached: true,
        status: 'detached',
        safe: false,
        eligible: false,
        reason: 'a detached checkout has no branch that keeps its commits',
        head: 'b'.repeat(40),
      })
    const first = detached('/repo/wt-detached-a')
    const second = detached('/repo/wt-detached-b')
    const list = { ...listFixture(), worktrees: [first, second] }

    const collapsed = WorktreesView({ ...props, list })
    const collapsedText = textOf(collapsed)
    expect(collapsedText).toContain(first.path)
    expect(collapsedText).toContain(second.path)
    const labels = elementsOf(collapsed)
      .filter((element) => element.type === 'section')
      .map((element) => element.props['aria-label'])
    expect(labels).toEqual([`row.detached ${first.path}`, `row.detached ${second.path}`])

    const confirmation: Confirmation = {
      fingerprint: 'f'.repeat(64),
      reason: first.reason,
      commits: [],
      commitsComplete: true,
      files: [{ path: 'same.txt', code: '??', untracked: true }],
      filesComplete: true,
    }
    const expandedText = textOf(
      WorktreesView({
        ...props,
        list,
        expanded: first.path,
        detail: {
          worktree: first,
          commits: [],
          commitsComplete: true,
          files: confirmation.files,
          filesComplete: true,
          confirmation,
        },
        confirming: first.path,
        confirmation,
      }),
    )
    expect(expandedText.split(first.path).length - 1).toBeGreaterThanOrEqual(2)
  })

  it('renders the confirmation own files, not an older detail payload', () => {
    const detail = detailFixture()
    const confirmation = {
      ...(detail.confirmation as Confirmation),
      files: [{ path: 'new.txt', code: '??', untracked: true }],
    }
    const text = textOf(
      WorktreesView({
        ...props,
        expanded: '/repo/main/../wt-2',
        detail,
        confirming: '/repo/main/../wt-2',
        confirmation,
      }),
    )
    expect(text).toContain('new.txt')
    expect(text).not.toContain('changed.txt')
  })

  it('renders the repository header and wires both actions', () => {
    const calls: string[] = []
    const header = PanelHeader({
      repo: {
        primary: '/repo/main',
        base: 'main',
        scope: 'managed',
        sweepAt: '04:00',
        staleDays: 7,
        minIdleMinutes: 15,
      },
      t: identity,
      busy: false,
      onSweep: () => calls.push('sweep'),
      onRefresh: () => calls.push('refresh'),
    })
    const text = textOf(header)
    expect(text).toContain('main')
    expect(text).toContain('repo.base')
    expect(text).toContain('04:00')
    expect(text).toContain('repo.scope')
    expect(text).toContain('managed')
    const sweep = buttonWith('actions.sweep', header)
    const refresh = buttonWith('actions.refresh', header)
    expect(sweep).toBeDefined()
    expect(refresh).toBeDefined()
    const sweepClick = sweep?.props.onClick
    const refreshClick = refresh?.props.onClick
    if (typeof sweepClick === 'function') sweepClick()
    if (typeof refreshClick === 'function') refreshClick()
    expect(calls).toEqual(['sweep', 'refresh'])
  })
})

describe('detail requests', () => {
  it('ignores a superseded row response resolved after the newer one', async () => {
    let resolveA: ((value: DetailResponse) => void) | undefined
    const loader = new DetailLoader('s', async (_session, path) => {
      if (path === 'a') {
        return new Promise<DetailResponse>((resolve) => {
          resolveA = resolve
        })
      }
      return { ...detailFixture(), worktree: { ...detailFixture().worktree, path: 'b' } }
    })
    const first = loader.load('a')
    const second = await loader.load('b')
    expect(second?.worktree.path).toBe('b')
    resolveA?.(detailFixture())
    expect(await first).toBeUndefined()
  })

  it('serves a fresh detail on a reload', async () => {
    let value = 'first'
    const loader = new DetailLoader('s', async () => ({
      ...detailFixture(),
      files: [{ path: value, code: ' M', untracked: false }],
    }))
    expect((await loader.load('a'))?.files[0]?.path).toBe('first')
    value = 'second'
    expect((await loader.load('a'))?.files[0]?.path).toBe('second')
  })
})

describe('panel requests', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends the session in the Sweep now body', async () => {
    const bodies: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)))
        return new Response(
          JSON.stringify({
            report: { at: NOW, trigger: 'manual', removed: [], kept: [], failed: [] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }),
    )
    await requestSweep('session-1')
    expect(bodies[0]).toEqual({ session: 'session-1' })
  })
})

describe('manual report and incomplete inventories', () => {
  it('keeps a manual sweep visible when its report write failed', () => {
    const text = textOf(
      ReportView({
        t: identity,
        value: { reports: [], failure: { at: NOW, message: 'disk full' } },
        extra: {
          at: NOW,
          trigger: 'manual',
          base: null,
          removed: [{ path: '/repo/wt-a', status: 'merged', reason: 'merged' }],
          kept: [{ path: '/repo/wt-b', status: 'unmerged', reason: '2 commits outside main' }],
          failed: [],
        },
      }),
    )
    expect(text).toContain('/repo/wt-a')
    expect(text).toContain('2 commits outside main')
    expect(text).toContain('report.failure')
    expect(text).not.toContain('report.emptyTitle')
  })

  it('keeps the newest sweep first when the cached manual report is older', () => {
    const text = textOf(
      ReportView({
        t: identity,
        now: new Date(NOW),
        value: {
          reports: [
            {
              at: '2026-11-25T23:00:00.000Z',
              trigger: 'schedule',
              base: 'main',
              removed: [{ path: '/repo/newer-lane', status: 'merged', reason: 'merged' }],
              kept: [],
              failed: [],
            },
          ],
        },
        extra: {
          at: '2026-11-25T22:00:00.000Z',
          trigger: 'manual',
          base: null,
          removed: [{ path: '/repo/older-lane', status: 'merged', reason: 'merged' }],
          kept: [],
          failed: [],
        },
      }),
    )
    expect(text.indexOf('/repo/newer-lane')).toBeGreaterThanOrEqual(0)
    expect(text.indexOf('/repo/newer-lane')).toBeLessThan(text.indexOf('/repo/older-lane'))
  })

  it('shows an unavailable file list instead of an empty one', () => {
    const props: WorktreesViewProps = {
      list: listFixture(),
      t: identity,
      expanded: '/repo/main/../wt-2',
      detail: {
        ...detailFixture(),
        files: [],
        filesComplete: false,
      },
      onToggle: () => undefined,
      onDelete: () => undefined,
      onConfirmDelete: () => undefined,
      onCancelDelete: () => undefined,
    }
    const text = textOf(WorktreesView(props))
    expect(text).toContain('detail.filesIncomplete')
    expect(text).not.toContain('detail.noFiles')
  })

  it('decodes a null base in a stored report', () => {
    const decoded = decodeReports({
      reports: [{ at: NOW, trigger: 'manual', base: null, removed: [], kept: [], failed: [] }],
    })
    expect(decoded?.reports[0]?.base).toBeNull()
  })
})
