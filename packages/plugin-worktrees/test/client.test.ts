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
  IconBranchOutlineRegular: hoisted.component('IconBranchOutlineRegular'),
  TextShimmer: hoisted.component('TextShimmer'),
  relativeTime: (at: number, now: number) => ({
    unit: 'minutes',
    n: Math.round((now - at) / 60_000),
  }),
}))

import {
  ageLabel,
  apply,
  CleanupDialog,
  type CleanupSource,
  CurrentView,
  cleanupBucket,
  cleanupItems,
  cleanupKey,
  cleanupSelectionSignature,
  filterWorkspaces,
  formatBytes,
  HistoryView,
  manualReportFor,
  PANEL_CSS,
  PanelHeader,
  ReviewDialog,
  removableKeys,
  rowLocked,
  runCleanupBatch,
  safeKeys,
  targetKey,
  WorkspacesView,
  WorktreeRowView,
} from '../src/client/index.tsx'
import {
  type Confirmation,
  DetailLoader,
  type DetailResponse,
  type DiffResponse,
  decodeDetailBody,
  decodeDiff,
  decodeList,
  decodeOverview,
  decodeReports,
  decodeSizes,
  deleteWorktree,
  type ListResponse,
  type OverviewResponse,
  ROOT_ADDRESS,
  requestRemove,
  requestSweep,
  type SweepReport,
  statusTone,
  WORKTREES_ID,
  WORKTREES_KIND,
  type WorkspaceRow,
  type WorktreeRow,
} from '../src/client/panel.ts'

const NOW = '2026-11-26T00:00:00.000Z'

function measured(
  bytes: number,
  extra: { partial?: boolean; reason?: string } = {},
): WorktreeRow['size'] {
  return { bytes, measuredAt: NOW, partial: false, ...extra }
}

function worktree(overrides: Partial<WorktreeRow> = {}): WorktreeRow {
  return {
    path: '/repo/dsh-studio/../wt-1',
    branch: 'lane-merged',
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
    merged: true,
    changedFiles: 0,
    unmergedCommits: 0,
    confirmable: false,
    size: measured(118 * 1024 * 1024),
    ...overrides,
  }
}

function primaryRow(size = measured(2 * 1024 * 1024)): WorktreeRow {
  return worktree({
    path: '/repo/dsh-studio',
    branch: 'main',
    primary: true,
    status: 'primary',
    reason: 'the primary checkout is never removed',
    permanent: true,
    safe: false,
    eligible: false,
    merged: null,
    size,
  })
}

function reviewRow(): WorktreeRow {
  return worktree({
    path: '/repo/dsh-studio/../wt-review',
    branch: 'lane-review-runtime',
    status: 'stalled',
    reason: '1 commit outside main and 1 uncommitted file',
    permanent: false,
    safe: false,
    eligible: false,
    merged: false,
    unmergedCommits: 1,
    changedFiles: 1,
    confirmable: true,
    size: measured(380 * 1024 * 1024),
  })
}

function lockedRow(): WorktreeRow {
  return worktree({
    path: '/repo/dsh-studio/../wt-locked',
    branch: 'lane-locked',
    status: 'locked',
    reason: 'locked by Git: in use',
    permanent: true,
    safe: false,
    eligible: false,
    merged: true,
    size: measured(96 * 1024 * 1024),
  })
}

function repo(overrides: Partial<ListResponse['repo']> = {}): ListResponse['repo'] {
  return {
    primary: '/repo/dsh-studio',
    base: 'main',
    scope: 'managed',
    sweepAt: '04:00',
    staleDays: 7,
    minIdleMinutes: 15,
    liveAgents: 0,
    ...overrides,
  }
}

function listFixture(): ListResponse {
  return {
    repo: repo(),
    worktrees: [primaryRow(), worktree(), reviewRow(), lockedRow()],
  }
}

function overviewRow(overrides: Partial<WorkspaceRow> = {}): WorkspaceRow {
  return {
    id: 'a1b2c3d4e5f60718',
    name: 'dsh-studio',
    primary: '/repo/main',
    base: 'main',
    current: false,
    linked: 3,
    liveAgents: 0,
    safe: { count: 1, size: measured(118) },
    review: { count: 1, size: measured(380) },
    inUse: { count: 1, size: measured(96) },
    total: measured(594),
    ...overrides,
  }
}

function overviewFixture(): OverviewResponse {
  return {
    current: 'a1b2c3d4e5f60718',
    workspaces: [
      overviewRow({ current: true }),
      overviewRow({
        id: '1111111111111111',
        name: 'research-site',
        primary: '/research/main',
        linked: 2,
        total: measured(2_048),
        safe: { count: 2, size: measured(2_048) },
        review: { count: 0, size: null },
        inUse: { count: 0, size: null },
      }),
    ],
  }
}

function diffFixture(overrides: Partial<DiffResponse> = {}): DiffResponse {
  const row = reviewRow()
  const confirmation: Confirmation = {
    fingerprint: 'f'.repeat(64),
    reason: row.reason,
    commits: ['abc123 One commit'],
    commitsComplete: true,
    files: [{ path: 'README.md', code: ' M', untracked: false }],
    filesComplete: true,
  }
  return {
    worktree: row,
    base: 'main',
    detached: false,
    commits: [{ hash: 'abc1234def', subject: 'Fix review runtime', at: NOW }],
    commitsComplete: true,
    commitFiles: [
      {
        path: 'src/review/runtime.ts',
        code: 'M',
        untracked: false,
        additions: 7,
        deletions: 2,
        binary: false,
        diff: "@@ -40,7 +40,10 @@\n-  if (!ok) return { failed: true }\n+  if (result.kind === 'failed') {",
        truncated: false,
      },
    ],
    workingFiles: [
      {
        path: 'README.md',
        code: 'M',
        untracked: false,
        additions: 1,
        deletions: 1,
        binary: false,
        diff: '-old line\n+edited line',
        truncated: false,
      },
      {
        path: 'image.png',
        code: 'A',
        untracked: true,
        additions: null,
        deletions: null,
        binary: true,
        diff: '',
        truncated: false,
      },
    ],
    truncated: false,
    confirmation,
    ...overrides,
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

/** Call every function component and collect the plain elements. */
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

function buttonByText(
  label: string,
  node: unknown,
): { props: Record<string, unknown> } | undefined {
  return elementsOf(node).find(
    (element) => element.type === 'button' && element.props.children === label,
  )
}

function buttonContaining(
  label: string,
  node: unknown,
): { props: Record<string, unknown> } | undefined {
  return elementsOf(node).find(
    (element) => element.type === 'button' && textOf(element).includes(label),
  )
}

function inputByLabel(
  label: string,
  node: unknown,
): { props: Record<string, unknown> } | undefined {
  return elementsOf(node).find(
    (element) => element.type === 'input' && element.props['aria-label'] === label,
  )
}

function identity(key: string): string {
  return key
}

const viewProps = {
  t: identity,
  now: new Date(NOW),
  busy: false,
  sizesBusy: false,
  selection: [] as string[],
  onToggle: () => undefined,
  onClear: () => undefined,
  onReview: () => undefined,
  onOpenCleanup: () => undefined,
  onRescan: () => undefined,
}

describe('wire decoders', () => {
  it('decodes the list, detail, reports, overview, sizes, and diff shapes', () => {
    expect(decodeList(listFixture())?.worktrees).toHaveLength(4)
    expect(decodeList(listFixture())?.repo.liveAgents).toBe(0)
    const detail: DetailResponse = {
      worktree: reviewRow(),
      commits: ['abc123 lane work'],
      commitsComplete: true,
      files: [{ path: 'changed.txt', code: ' M', untracked: false }],
      filesComplete: true,
      confirmation: diffFixture().confirmation,
    }
    expect(decodeDetailBody(detail)?.confirmation?.fingerprint).toBe('f'.repeat(64))
    expect(decodeOverview(overviewFixture())?.workspaces).toHaveLength(2)
    expect(
      decodeSizes({
        sizes: [{ path: '/repo/wt-1', size: measured(118) }],
      })?.sizes[0]?.size?.bytes,
    ).toBe(118)
    expect(decodeDiff(diffFixture())?.workingFiles).toHaveLength(2)
    const reports = decodeReports({
      reports: [
        {
          at: NOW,
          trigger: 'schedule',
          base: 'main',
          removed: [{ path: '/repo/wt-1', status: 'merged', reason: 'merged' }],
          kept: [{ path: '/repo/main', status: 'primary', reason: 'primary checkout' }],
          failed: [],
        },
      ],
      failure: { at: NOW, message: 'disk full' },
    })
    expect(reports?.reports).toHaveLength(1)
    expect(reports?.failure?.message).toBe('disk full')
  })

  it('rejects malformed wire shapes', () => {
    expect(decodeList({ ...listFixture(), worktrees: [{ path: '/x' }] })).toBeUndefined()
    expect(decodeReports({ reports: 'nope' })).toBeUndefined()
    expect(decodeOverview({ workspaces: [{ id: 'x' }] })).toBeUndefined()
    expect(decodeDiff({ ...diffFixture(), commits: 'nope' })).toBeUndefined()
    expect(decodeSizes({ sizes: [{ path: '/x', size: { bytes: -1 } }] })).toBeUndefined()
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
  it('registers one tab, a Start-page guide entry, and no Report segment dictionary', () => {
    const tabs: Array<Record<string, unknown>> = []
    const slots: Array<Record<string, unknown>> = []
    const dictionaries: Array<Record<string, string>> = []
    let body: ((props: Record<string, unknown>) => unknown) | undefined
    const locale = {
      register: (_ns: string, _locale: string, dictionary: Record<string, string>) => {
        dictionaries.push(dictionary)
        return () => undefined
      },
      bind: () => identity,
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
    expect(slots[0]?.name).toBe('sidebar.right.pane.tab')
    expect(dictionaries[0]?.['nav.history']).toBe('History')
    expect(dictionaries[0]?.['segment.report']).toBeUndefined()
    expect(dictionaries[0]?.['actions.viewChanges']).toBe('View changes')
    expect(body).toBeTypeOf('function')
  })
})

describe('current workspace cleanup view', () => {
  it('renders the header, hero, primary strip, selectable rows, and the bulk bar', () => {
    const rendered = CurrentView({
      ...viewProps,
      list: listFixture(),
      selection: ['/repo/dsh-studio/../wt-1'],
    })
    const text = textOf(rendered)
    expect(text).toContain('dsh-studio')
    expect(text).toContain('hero.linkedSpace')
    expect(text).toContain('hero.safe')
    expect(text).toContain('hero.review')
    expect(text).toContain('hero.inUse')
    expect(text).toContain('118 MB')
    expect(text).toContain('row.primaryReason')
    expect(text).toContain('lane-merged')
    expect(text).toContain('lane-review-runtime')
    expect(text).toContain('1 row.commitNotMerged')
    expect(text).toContain('1 row.changedFile')
    expect(text).toContain('bulk.selected')
    expect(text).toContain('actions.remove')
    // No peer Report segment and no horizontal workspace tabs.
    expect(text).not.toContain('segment.report')
    expect(elementsOf(rendered).some((element) => element.props.role === 'tablist')).toBe(false)
  })

  it('offers View changes only on a risky row', () => {
    const rendered = CurrentView({
      ...viewProps,
      list: listFixture(),
      selection: [],
    })
    const reviewLinks = elementsOf(rendered).filter(
      (element) => element.type === 'button' && element.props.children === 'actions.viewChanges',
    )
    expect(reviewLinks).toHaveLength(1)
  })

  it('locks the row and shows in use while an agent runs', () => {
    const rendered = CurrentView({
      ...viewProps,
      list: { ...listFixture(), repo: repo({ liveAgents: 1 }) },
      selection: [],
    })
    const text = textOf(rendered)
    expect(text).toContain('row.inUse')
    expect(text).not.toContain('bulk.selected')
    expect(inputByLabel('lane-merged', rendered)).toBeUndefined()
  })

  it('has a narrow-width layout for the hero, overview card, and bulk bar', () => {
    expect(PANEL_CSS).toContain('container-type: inline-size')
    expect(PANEL_CSS).toContain('@container worktrees (max-width: 520px)')
    const rendered = CurrentView({
      ...viewProps,
      list: listFixture(),
      selection: ['/repo/dsh-studio/../wt-1'],
    })
    expect(textOf(rendered)).toContain('bulk.selected')
    expect(PANEL_CSS).toContain('.dsh-worktrees-hero { flex-direction: column; }')
    expect(PANEL_CSS).toContain('.dsh-worktrees-ws-side { flex-direction: row;')
  })
})

describe('workspaces overview', () => {
  it('renders the current workspace first with sizes, Open, cell cleanup, and Review all', () => {
    const rendered = WorkspacesView({
      overview: overviewFixture(),
      t: identity,
      now: new Date(NOW),
      filter: '',
      busy: false,
      sizesBusy: false,
      onFilter: () => undefined,
      onOpen: () => undefined,
      onCleanUp: () => undefined,
      onReviewAll: () => undefined,
      onRescan: () => undefined,
    })
    const text = textOf(rendered)
    expect(text).toContain('workspaces.summary')
    expect(text).toContain('dsh-studio')
    expect(text).toContain('research-site')
    expect(text).toContain('workspaces.current')
    expect(text).toContain('actions.reviewAll')
    expect(text).toContain('workspaces.open')
    expect(text).toContain('workspaces.cleanup')
    expect(text).toContain('actions.rescan')
    expect(text.indexOf('dsh-studio')).toBeLessThan(text.indexOf('research-site'))
    expect(text).not.toContain('segment.report')
  })

  it('filters workspaces above eight while keeping the current workspace visible', () => {
    const rows: WorkspaceRow[] = Array.from({ length: 10 }, (_, index) =>
      overviewRow({
        id: String(index).padStart(16, '0'),
        name: index === 0 ? 'dsh-studio' : `project-${String(index)}`,
        current: index === 0,
      }),
    )
    expect(filterWorkspaces(rows, 'project-9')).toHaveLength(2)
    expect(filterWorkspaces(rows, 'project-9')[0]?.current).toBe(true)
    const rendered = WorkspacesView({
      overview: { current: rows[0]?.id ?? null, workspaces: rows },
      t: identity,
      now: new Date(NOW),
      filter: 'project-9',
      busy: false,
      sizesBusy: false,
      onFilter: () => undefined,
      onOpen: () => undefined,
      onCleanUp: () => undefined,
      onReviewAll: () => undefined,
      onRescan: () => undefined,
    })
    const text = textOf(rendered)
    expect(text).toContain('dsh-studio')
    expect(text).toContain('project-9')
    expect(text).not.toContain('project-8')
    const search = elementsOf(rendered).find((element) => element.type === 'input')
    expect(search?.props.placeholder).toBe('workspaces.filter')
  })

  it('renders the empty overview', () => {
    const text = textOf(
      WorkspacesView({
        overview: { current: null, workspaces: [] },
        t: identity,
        now: new Date(NOW),
        filter: '',
        busy: false,
        sizesBusy: false,
        onFilter: () => undefined,
        onOpen: () => undefined,
        onCleanUp: () => undefined,
        onReviewAll: () => undefined,
        onRescan: () => undefined,
      }),
    )
    expect(text).toContain('workspaces.emptyTitle')
  })
})

describe('changes review and force delete', () => {
  const baseProps = {
    data: diffFixture(),
    t: identity,
    now: new Date(NOW),
    tab: 'commits' as const,
    activeFile: undefined,
    acknowledged: false,
    busy: false,
    onTab: () => undefined,
    onFile: () => undefined,
    onAcknowledge: () => undefined,
    onForce: () => undefined,
    onCancel: () => undefined,
  }

  it('lists unmerged commits, files, stats, and the unified diff', () => {
    const rendered = ReviewDialog(baseProps)
    const text = textOf(rendered)
    expect(text).toContain('review.title')
    expect(text).toContain('Fix review runtime')
    expect(text).toContain('src/review/runtime.ts')
    expect(text).toContain('+7')
    expect(text).toContain('@@ -40,7 +40,10 @@')
    expect(text).toContain('review.commits')
    expect(text).toContain('review.working')
    expect(elementsOf(rendered).some((element) => element.props.role === 'tab')).toBe(true)
  })

  it('shows the working-tree diff and marks a binary file', () => {
    const text = textOf(ReviewDialog({ ...baseProps, tab: 'working', activeFile: 'README.md' }))
    expect(text).toContain('+edited line')
    const binary = textOf(ReviewDialog({ ...baseProps, tab: 'working', activeFile: 'image.png' }))
    expect(binary).toContain('review.binary')
  })

  it('requires the acknowledgement before the force request', () => {
    const calls: string[] = []
    const locked = ReviewDialog({
      ...baseProps,
      onForce: () => calls.push('force'),
    })
    const disabled = buttonByText('review.force', locked)
    expect(disabled?.props.disabled).toBe(true)
    expect(inputByLabel('review.force', locked)?.props.checked).toBe(false)
    expect(calls).toEqual([])

    const acknowledged = ReviewDialog({
      ...baseProps,
      acknowledged: true,
      onForce: () => calls.push('force'),
    })
    const enabled = buttonByText('review.force', acknowledged)
    expect(enabled?.props.disabled).toBe(false)
    if (enabled !== undefined) (enabled.props.onClick as () => void)()
    expect(calls).toEqual(['force'])
  })

  it('shows a detached warning instead of a saved branch', () => {
    const detached = worktree({
      branch: null,
      detached: true,
      confirmable: true,
      status: 'detached',
      safe: false,
      merged: false,
      changedFiles: 1,
    })
    const text = textOf(
      ReviewDialog({
        ...baseProps,
        data: diffFixture({ worktree: detached, detached: true }),
      }),
    )
    expect(text).toContain('review.detachedWarning')
    expect(text).toContain('review.acknowledgeDetached')
  })

  it('renders the truncation marker and unavailable force', () => {
    const truncated = textOf(
      ReviewDialog({
        ...baseProps,
        data: diffFixture({ truncated: true, truncatedReason: 'more than 2000 diff lines' }),
      }),
    )
    expect(truncated).toContain('review.truncated')
    expect(truncated).toContain('more than 2000 diff lines')

    const unavailable = textOf(
      ReviewDialog({
        ...baseProps,
        data: diffFixture({ confirmation: undefined, refusal: 'ancestry is unavailable' }),
      }),
    )
    expect(unavailable).toContain('review.unavailable')
    expect(unavailable).toContain('ancestry is unavailable')
    expect(buttonByText('review.force', unavailable)).toBeUndefined()
  })

  it('shows an in-use review without a force action', () => {
    const text = textOf(
      ReviewDialog({
        ...baseProps,
        data: diffFixture({ confirmation: undefined, refusal: 'An agent is running a turn' }),
      }),
    )
    expect(text).toContain('An agent is running a turn')
  })
})

describe('cleanup preview', () => {
  const sources: CleanupSource[] = [{ target: { session: 's' }, list: listFixture() }]
  const baseProps = {
    sources,
    t: identity,
    busy: false,
    reviews: {},
    acknowledged: false,
    onToggle: () => undefined,
    onAcknowledge: () => undefined,
    onSelectAll: () => undefined,
    onRemove: () => undefined,
    onCancel: () => undefined,
  }

  it('selects safe rows by default, leaves review rows explicit, and disables in-use rows', () => {
    const rendered = CleanupDialog({ ...baseProps, selected: safeKeys(sources) })
    expect(inputByLabel('lane-merged', rendered)?.props.checked).toBe(true)
    expect(inputByLabel('lane-review-runtime', rendered)?.props.checked).toBe(false)
    expect(inputByLabel('lane-locked', rendered)).toBeUndefined()
    const text = textOf(rendered)
    expect(text).toContain('cleanup.safe')
    expect(text).toContain('cleanup.review')
    expect(text).toContain('cleanup.inUse')
    expect(text).toContain('cleanup.noteReview')
  })

  it('adds review rows with Select all removable and turns the action into a force delete', () => {
    const all = removableKeys(sources)
    expect(all).toHaveLength(2)
    const rendered = CleanupDialog({ ...baseProps, selected: all })
    expect(inputByLabel('lane-review-runtime', rendered)?.props.checked).toBe(true)
    const text = textOf(rendered)
    expect(text).toContain('cleanup.forceMany')
    expect(text).toContain('cleanup.loss')
    expect(buttonContaining('cleanup.selectAll', rendered)?.props.disabled).toBe(true)
  })

  it('reports partial outcomes per row', () => {
    const text = textOf(
      CleanupDialog({
        ...baseProps,
        selected: removableKeys(sources),
        outcomes: [
          { key: 'a', label: 'lane-merged', workspaceName: 'dsh-studio', status: 'removed' },
          {
            key: 'b',
            label: 'lane-review-runtime',
            workspaceName: 'dsh-studio',
            status: 'failed',
            reason: 'the worktree changed after the confirmation',
          },
        ],
      }),
    )
    expect(text).toContain('cleanup.outcomes')
    expect(text).toContain('cleanup.removed')
    expect(text).toContain('lane-review-runtime')
    expect(text).toContain('the worktree changed after the confirmation')
  })

  it('skips in-use rows from the removable set', () => {
    expect(rowLocked(worktree({ status: 'locked', permanent: true }), 0)).toBe(true)
    expect(rowLocked(worktree(), 1)).toBe(true)
    expect(cleanupBucket(reviewRow(), 0)).toBe('review')
    expect(cleanupBucket(worktree(), 0)).toBe('safe')
    expect(cleanupItems(sources)).toHaveLength(3)
  })
})

it('binds the cleanup acknowledgement to selected keys and fingerprints', () => {
  const sources: CleanupSource[] = [{ target: { session: 's' }, list: listFixture() }]
  const items = cleanupItems(sources)
  const safeKey = cleanupKey({ session: 's' }, worktree().path)
  const reviewKey = cleanupKey({ session: 's' }, reviewRow().path)
  const first = cleanupSelectionSignature(items, [safeKey, reviewKey], {
    [reviewKey]: { confirmation: { ...diffFixture().confirmation!, fingerprint: 'a'.repeat(64) } },
  })
  const second = cleanupSelectionSignature(items, [safeKey, reviewKey], {
    [reviewKey]: { confirmation: { ...diffFixture().confirmation!, fingerprint: 'b'.repeat(64) } },
  })
  expect(first).not.toBe(second)
  expect(cleanupSelectionSignature(items, [safeKey], {})).not.toContain(reviewKey)
})
describe('review-bound cleanup', () => {
  const sources: CleanupSource[] = [{ target: { session: 's' }, list: listFixture() }]
  const reviewKey = cleanupKey({ session: 's' }, reviewRow().path)
  const reviewReady = {
    [reviewKey]: {
      confirmation: diffFixture().confirmation,
      commits: ['abc123 One commit'],
      files: [{ path: 'README.md', code: ' M' }],
    },
  }
  const baseProps = {
    sources,
    t: identity,
    busy: false,
    reviews: {},
    acknowledged: false,
    onToggle: () => undefined,
    onAcknowledge: () => undefined,
    onSelectAll: () => undefined,
    onRemove: () => undefined,
    onCancel: () => undefined,
  }

  it('disables force until every selected review confirmation is loaded and acknowledged', () => {
    const selected = removableKeys(sources)
    const loading = CleanupDialog({ ...baseProps, selected })
    expect(buttonContaining('cleanup.forceMany', loading)?.props.disabled).toBe(true)
    const loaded = CleanupDialog({
      ...baseProps,
      selected,
      reviews: reviewReady,
    })
    expect(buttonContaining('cleanup.forceMany', loaded)?.props.disabled).toBe(true)
    const acknowledged = CleanupDialog({
      ...baseProps,
      selected,
      reviews: reviewReady,
      acknowledged: true,
    })
    expect(buttonContaining('cleanup.forceMany', acknowledged)?.props.disabled).toBe(false)
  })

  it('uses the reviewed detached state for the loss copy', () => {
    const selected = removableKeys(sources)
    const reviews = {
      [reviewKey]: { ...reviewReady[reviewKey], detached: true, branch: null },
    }
    const text = textOf(CleanupDialog({ ...baseProps, selected, reviews, acknowledged: false }))
    // The acknowledgement and warning follow the reviewed checkout, not the
    // earlier inventory that still showed a branch.
    expect(text).toContain('review.acknowledgeDetached')
    expect(text).toContain('review.detachedWarning')
    expect(text).not.toContain('review.branchStays')
  })

  it('shows the confirmation inventory when the review is truncated', () => {
    const data = diffFixture({ truncated: true, truncatedReason: 'more than 50 files' })
    const text = textOf(
      ReviewDialog({
        data,
        t: identity,
        now: new Date(NOW),
        tab: 'commits',
        activeFile: undefined,
        acknowledged: false,
        busy: false,
        onTab: () => undefined,
        onFile: () => undefined,
        onAcknowledge: () => undefined,
        onForce: () => undefined,
        onCancel: () => undefined,
      }),
    )
    expect(text).toContain('review.fullLoss')
    expect(text).toContain('src/review/runtime.ts')
    expect(text).toContain('abc123 One commit')
  })

  it('names the source workspace in a multi-workspace sheet', () => {
    const second = {
      target: { workspace: '1111111111111111' },
      list: {
        ...listFixture(),
        repo: { ...listFixture().repo, primary: '/repo/research' },
        worktrees: [primaryRow(), worktree({ path: '/repo/research/wt', branch: 'lane-research' })],
      },
    } satisfies CleanupSource
    const text = textOf(
      CleanupDialog({
        ...baseProps,
        sources: [sources[0] as CleanupSource, second],
        selected: [safeKeys([sources[0] as CleanupSource, second])[0] ?? ''],
      }),
    )
    expect(text).toContain('cleanup.reviewAllTitle')
    expect(text).toContain('dsh-studio · ')
    expect(text).toContain('research · ')
  })

  it('reports skipped, failed, and successful rows in one batch', async () => {
    const items = cleanupItems([
      {
        target: { session: 's' },
        list: {
          ...listFixture(),
          worktrees: [
            primaryRow(),
            lockedRow(),
            reviewRow(),
            worktree({ path: '/repo/dsh-studio/../wt-safe' }),
          ],
        },
      },
    ])
    const calls: string[] = []
    const batch = await runCleanupBatch(items, reviewReady, async (_target, path) => {
      calls.push(path)
      if (path.endsWith('wt-review')) throw new Error('the worktree changed')
    })
    expect(batch.outcomes.map((outcome) => outcome.status)).toEqual([
      'skipped',
      'failed',
      'removed',
    ])
    expect(calls).toHaveLength(2)
    expect(batch.outcomes[0]?.reason).toBeDefined()
    expect(batch.outcomes[1]?.reason).toContain('changed')
    expect(batch.outcomes[2]?.workspaceName).toBe('dsh-studio')
  })

  it('locks an unverifiable review row and excludes it from select-all', () => {
    const row = { ...reviewRow(), confirmable: false }
    expect(cleanupBucket(row, 0)).toBe('inUse')
    const unverifiable = [
      { target: { session: 's' }, list: { ...listFixture(), worktrees: [primaryRow(), row] } },
    ] satisfies CleanupSource[]
    expect(removableKeys(unverifiable)).toEqual([])
    const text = textOf(CleanupDialog({ ...baseProps, sources: unverifiable, selected: [] }))
    expect(text).toContain('cleanup.inUse')
  })

  it('marks a selected subtotal partial and names the scan failure', () => {
    const rows = [
      worktree({ path: '/repo/a', size: measured(100) }),
      worktree({
        path: '/repo/b',
        size: { bytes: 50, measuredAt: NOW, partial: true, reason: 'permission denied' },
      }),
      worktree({
        path: '/repo/c',
        size: { bytes: null, measuredAt: NOW, partial: true, reason: 'the root disappeared' },
      }),
    ]
    const text = textOf(
      CurrentView({
        ...viewProps,
        list: { repo: repo(), worktrees: [primaryRow(), ...rows] },
        selection: ['/repo/a', '/repo/b', '/repo/c'],
      }),
    )
    expect(text).toContain('label.partial')
    expect(text).toContain('permission denied')
    expect(text).toContain('the root disappeared')
  })

  it('renders activity and the Host status for a locked unknown-base row', () => {
    const row = worktree({
      path: '/repo/unknown',
      branch: 'lane-unknown',
      status: 'unknown-base',
      reason: 'no base resolves',
      safe: false,
      confirmable: false,
      permanent: false,
      lastActivity: null,
      merged: null,
    })
    const text = textOf(
      WorktreeRowView({
        row,
        t: identity,
        now: new Date(NOW),
        liveAgents: 0,
        base: null,
        checked: false,
        busy: false,
        onToggle: () => undefined,
        onReview: () => undefined,
      }),
    )
    expect(text).toContain('row.activityUnknown')
    expect(text).toContain('status.unknown-base')
    expect(text).toContain('row.unverifiable')
  })
})
describe('history', () => {
  it('scopes a manual sweep report to its own workspace', () => {
    const report = {
      at: NOW,
      trigger: 'manual',
      base: 'main',
      removed: [],
      kept: [],
      failed: [],
    } satisfies SweepReport
    const entry = { scope: targetKey({ workspace: 'aaaaaaaaaaaaaaaa' }), report }
    expect(manualReportFor(entry, { workspace: 'aaaaaaaaaaaaaaaa' })).toBe(report)
    expect(manualReportFor(entry, { workspace: 'bbbbbbbbbbbbbbbb' })).toBeUndefined()
  })

  const report = {
    at: NOW,
    trigger: 'schedule',
    base: 'main',
    removed: [{ path: '/repo/wt-a', status: 'merged', reason: 'merged' }],
    kept: [
      {
        path: '/repo/main',
        status: 'primary',
        reason: 'the primary checkout is never removed',
      },
      { path: '/repo/wt-b', status: 'unmerged', reason: '2 commits outside main' },
    ],
    failed: [
      {
        path: '/repo/wt-c',
        status: 'merged',
        reason: 'merged',
        error: 'file busy',
      },
    ],
  }
  const baseProps = {
    t: identity,
    now: new Date(NOW),
    busy: false,
    onBack: () => undefined,
    onSweep: () => undefined,
  }

  it('renders sweep decisions, the failure, and Sweep now', () => {
    const text = textOf(
      HistoryView({
        ...baseProps,
        value: {
          reports: [report],
          failure: { at: NOW, message: 'junction escapes' },
        },
      }),
    )
    expect(text).toContain('history.title')
    expect(text).toContain('actions.sweep')
    expect(text).toContain('history.failure')
    expect(text).toContain('junction escapes')
    expect(text).toContain('the primary checkout is never removed')
    expect(text).toContain('2 commits outside main')
    expect(text).toContain('file busy')
    expect(text).not.toContain('segment.report')
  })

  it('shows the empty and the failed-only state', () => {
    const empty = textOf(HistoryView({ ...baseProps, value: { reports: [] } }))
    expect(empty).toContain('history.emptyTitle')
    const failed = textOf(
      HistoryView({
        ...baseProps,
        value: { reports: [], failure: { at: NOW, message: 'disk full' } },
      }),
    )
    expect(failed).toContain('disk full')
    expect(failed).toContain('history.emptyTitle')
  })
})

describe('header and formatting helpers', () => {
  it('shows All workspaces and History with the report count', () => {
    const calls: string[] = []
    const header = PanelHeader({
      t: identity,
      view: 'current',
      repo: repo(),
      reportsCount: 14,
      busy: false,
      onNavigate: (view) => calls.push(view),
      onRefresh: () => calls.push('refresh'),
    })
    const text = textOf(header)
    expect(text).toContain('nav.workspaces')
    expect(text).toContain('nav.history')
    expect(text).toContain('14')
    const workspaces = buttonByText('nav.workspaces', header)
    const history = buttonContaining('nav.history', header)
    expect(workspaces).toBeDefined()
    expect(history).toBeDefined()
    if (workspaces !== undefined) (workspaces.props.onClick as () => void)()
    if (history !== undefined) (history.props.onClick as () => void)()
    expect(calls).toEqual(['workspaces', 'history'])
  })

  it('formats bytes and ages for the panel', () => {
    expect(formatBytes(1024)).toBe('1.0 KB')
    expect(formatBytes(118 * 1024 * 1024)).toBe('118 MB')
    expect(formatBytes(2 * 1024 * 1024 * 1024)).toBe('2.0 GB')
    expect(ageLabel(NOW, new Date(NOW))).toBe('just now')
    expect(ageLabel(NOW, new Date('2026-11-26T02:00:00.000Z'))).toBe('2h ago')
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
    expect(await deleteWorktree({ session: 's' }, 'p')).toEqual({ status: 'removed' })
    expect(bodies[0]).toEqual({ session: 's', path: 'p' })
    expect(await requestRemove({ session: 's' }, 'p', confirmation)).toEqual({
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
    const outcome = await deleteWorktree({ session: 's' }, 'p', confirmation)
    expect(outcome).toEqual({
      status: 'refused',
      reason: 'changed',
      confirmation: refreshed,
    })
  })

  it('decodes the refreshed detail confirmation when no top-level one is sent', async () => {
    const refreshed: Confirmation = { ...confirmation, fingerprint: 'd'.repeat(64) }
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: 'changed',
              detail: { ...detailFixture(), confirmation: refreshed },
            }),
            { status: 409, headers: { 'content-type': 'application/json' } },
          ),
      ),
    )
    const outcome = await deleteWorktree({ session: 's' }, 'p', confirmation)
    expect(outcome.status).toBe('refused')
    expect(outcome.status === 'refused' ? outcome.confirmation : undefined).toEqual(refreshed)
  })
})

describe('detail requests', () => {
  it('ignores a superseded row response resolved after the newer one', async () => {
    let resolveA: ((value: DetailResponse) => void) | undefined
    const loader = new DetailLoader({ session: 's' }, async (_target, path) => {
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
    const loader = new DetailLoader({ session: 's' }, async () => ({
      ...detailFixture(),
      files: [{ path: value, code: ' M', untracked: false }],
    }))
    expect((await loader.load('a'))?.files[0]?.path).toBe('first')
    value = 'second'
    expect((await loader.load('a'))?.files[0]?.path).toBe('second')
  })
})

function detailFixture(): DetailResponse {
  return {
    worktree: reviewRow(),
    commits: ['abc123 lane work'],
    commitsComplete: true,
    files: [{ path: 'changed.txt', code: ' M', untracked: false }],
    filesComplete: true,
    confirmation: diffFixture().confirmation,
  }
}

describe('panel requests', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends the selected workspace in the Sweep now body', async () => {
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
    await requestSweep({ workspace: 'abc123' })
    expect(bodies[0]).toEqual({ workspace: 'abc123' })
  })
})
