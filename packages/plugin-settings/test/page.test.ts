import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))

/** The active change's design, or its matching dated archive copy. */
function resolveDesignPath(changesDir: string): string | undefined {
  const active = join(changesDir, 'add-setup-settings-page', 'design.md')
  const archiveRoot = join(changesDir, 'archive')
  const archived = existsSync(archiveRoot)
    ? readdirSync(archiveRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.endsWith('-add-setup-settings-page'))
        .map((entry) => join(archiveRoot, entry.name, 'design.md'))
    : []
  return [active, ...archived].find(existsSync)
}

const hooks = vi.hoisted(() => ({
  states: [] as unknown[],
  cursor: 0,
  element: (type: unknown, props: unknown): unknown => ({ type, props: props ?? {} }),
}))

vi.mock('react', () => ({
  useState(initial: unknown) {
    const index = hooks.cursor++
    if (!(index in hooks.states)) {
      hooks.states[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
    }
    return [
      hooks.states[index],
      (next: unknown) => {
        hooks.states[index] =
          typeof next === 'function'
            ? (next as (previous: unknown) => unknown)(hooks.states[index])
            : next
      },
    ]
  },
  useRef(initial: unknown) {
    const index = hooks.cursor++
    if (!(index in hooks.states)) hooks.states[index] = { current: initial }
    return hooks.states[index]
  },
}))

vi.mock('react/jsx-runtime', () => ({
  jsx: hooks.element,
  jsxs: hooks.element,
  Fragment: Symbol('Fragment'),
}))
vi.mock('react/jsx-dev-runtime', () => ({
  jsxDEV: hooks.element,
  Fragment: Symbol('Fragment'),
}))

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => {
  const component = (name: string) => (props: Record<string, unknown>) => ({ type: name, props })
  return {
    Button: component('Button'),
    Checkbox: component('Checkbox'),
    Input: component('Input'),
  }
})

import type { ConfigFormsLike } from '../src/client/actions.ts'
import { EN, translate } from '../src/client/locale.ts'
import type { MirrorSnapshot, NamespaceView, SettingsRow } from '../src/client/model.ts'
import {
  FieldControl,
  FileOnlyNote,
  type FormNotice,
  ImportReport,
  outcomeNotice,
  PAGE_CSS,
  RowCard,
  SettingsPage,
} from '../src/client/page.tsx'
import { exportDocument } from '../src/client/portable.ts'
import { BASE, mirrorOf, namespaceView, settingsRow, settingsViewOf, VALUE } from './fixtures.ts'

const t = (key: string, params?: Record<string, unknown>): string => translate(EN, key, params)

beforeEach(() => {
  hooks.states = []
  hooks.cursor = 0
})

interface El {
  readonly type: unknown
  readonly props: Record<string, unknown>
}

/** Render function components so assertions see the composed element tree. */
function direct(node: unknown): unknown {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return node
  const el = node as El
  if (typeof el.type !== 'function') return node
  return (el.type as (props: Record<string, unknown>) => unknown)(el.props)
}

function walk(node: unknown, found: El[] = []): El[] {
  const resolved = direct(node)
  if (resolved === null || typeof resolved !== 'object') return found
  if (Array.isArray(resolved)) {
    for (const child of resolved) walk(child, found)
    return found
  }
  const el = resolved as El
  if (!('type' in el) || el.props === null || typeof el.props !== 'object') return found
  found.push(el)
  walk(el.props.children, found)
  return found
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  const resolved = direct(node)
  if (resolved !== node) return textOf(resolved)
  if (node === null || typeof node !== 'object') return ''
  const el = node as El
  if (!('props' in el) || el.props === null || typeof el.props !== 'object') return ''
  const props = el.props
  const parts = [textOf(props.children)]
  for (const key of ['label', 'aria-label', 'placeholder']) {
    if (typeof props[key] === 'string') parts.push(props[key])
  }
  return parts.filter((part) => part !== '').join(' ')
}

function buttons(tree: unknown): El[] {
  return walk(tree).filter((el) => el.type === 'Button')
}

function button(tree: unknown, label: string): El | undefined {
  return buttons(tree).find((el) => el.props.children === label)
}

function click(tree: unknown, label: string): void {
  const target = button(tree, label)
  if (target === undefined) throw new Error(`button ${label} missing`)
  ;(target.props.onClick as () => void)()
}

function fakeForms(
  mutate: (ops: readonly unknown[], revision?: number) => Promise<boolean>,
  revision = 3,
  namespaces: readonly ReturnType<typeof namespaceView>[] = [namespaceView()],
): ConfigFormsLike {
  return {
    get: () => ({
      getSnapshot: () => ({ revision, writable: true }),
      mutate: (ops, expected) => mutate(ops, expected),
    }),
    describe: () => ({
      getSnapshot: () => ({
        status: 'ready',
        error: null,
        view: { writable: true, hasDocument: true, namespaces },
      }),
      subscribe: () => () => undefined,
      ensure: async () => undefined,
    }),
  }
}

function renderPage(snapshot: MirrorSnapshot, forms: ConfigFormsLike): unknown {
  hooks.cursor = 0
  return SettingsPage({ t, configForms: forms, useSettings: (select) => select(snapshot) })
}

function renderCard(row: SettingsRow, extra: Partial<Parameters<typeof RowCard>[0]> = {}): unknown {
  hooks.cursor = 0
  return RowCard({
    t,
    row,
    draft: {},
    dirty: false,
    busy: false,
    readOnly: false,
    onEdit: () => undefined,
    onReset: () => undefined,
    ...extra,
  })
}

const noopForms = fakeForms(async () => true)
async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function inputById(tree: unknown, id: string): El | undefined {
  return walk(tree).find((el) => el.type === 'Input' && el.props.id === id)
}

function setInput(tree: unknown, id: string, value: string): void {
  const input = inputById(tree, id)
  if (input === undefined) throw new Error(`input ${id} missing`)
  ;(input.props.onChange as (event: { target: { value: string } }) => void)({
    target: { value },
  })
}

function fileInput(tree: unknown): El {
  const input = walk(tree).find((el) => el.type === 'input' && el.props.type === 'file')
  if (input === undefined) throw new Error('file input missing')
  return input
}

function footerOf(tree: unknown): El | undefined {
  return walk(tree).find((el) => el.type === 'footer' && el.props.className === 'dsh-setup-footer')
}

function footerStatusOf(tree: unknown): El | undefined {
  return walk(footerOf(tree)).find((el) => el.type === 'p' && el.props.role === 'status')
}

function fireFile(tree: unknown, file: unknown, value = 'selected'): { value: string } {
  const target = { files: [file], value }
  ;(fileInput(tree).props.onChange as (event: { target: typeof target }) => void)({ target })
  return target
}

/** A namespace whose only projected field is a list, so nothing is editable. */
function fileNamespace(overrides: Partial<NamespaceView> = {}): NamespaceView {
  return namespaceView({
    ns: 'dsh-setup-question-timeout',
    schema: {
      uid: 500,
      refs: {
        '500': { type: 'object', meta: {}, dict: { list: 501 } },
        '501': { type: 'array', meta: { default: [] }, inner: 502 },
        '502': { type: 'string', meta: {} },
      },
    },
    secrets: [],
    user: undefined,
    value: { list: [] },
    base: { list: [] },
    ...overrides,
  })
}

/** A namespace whose whole configuration is one root secret. */
function secretNamespace(): NamespaceView {
  return namespaceView({
    ns: 'dsh-setup-secret',
    schema: {
      uid: 600,
      refs: {
        '600': { type: 'object', meta: { role: 'secret' }, dict: { token: 601 } },
        '601': { type: 'string', meta: {} },
      },
    },
    secrets: [{ path: [], set: true }],
    user: undefined,
    value: { token: 'hunter2' },
    base: {},
  })
}

/** A file-only row whose map container holds one configured secret. */
function nestedSecretFileNamespace(): NamespaceView {
  return namespaceView({
    ns: 'dsh-setup-vault',
    schema: {
      uid: 800,
      refs: {
        '800': { type: 'object', meta: {}, dict: { table: 801 } },
        '801': { type: 'dict', meta: { default: {} }, inner: 802 },
        '802': { type: 'string', meta: { role: 'secret' } },
      },
    },
    secrets: [{ path: ['table', 'token'], set: true }],
    user: { table: { token: 'configured' } },
    value: { table: { token: 'configured' } },
    base: {},
  })
}

describe('settings page states', () => {
  it('lists a live row with its display name, row id, explicit marker, and status', () => {
    const tree = renderPage(
      mirrorOf([namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } })]),
      noopForms,
    )
    const text = textOf(tree)
    expect(text).toContain('Worktrees')
    expect(text).toContain('dsh-setup-worktrees')
    expect(text).toContain(t('explicit'))
    expect(text).toContain(t('statusEditable'))
    expect(text).toContain(t('groupLive'))
    const id = walk(tree).find(
      (el) => el.type === 'code' && el.props.children === 'dsh-setup-worktrees',
    )
    expect(id?.props.title).toBe('dsh-setup-worktrees')
  })

  it('shows the loading state with what is happening', () => {
    const tree = renderPage({ status: 'loading', error: null }, noopForms)
    expect(textOf(tree)).toContain(t('loading'))
    expect(textOf(tree)).toContain(t('loadingHint'))
  })

  it('shows the mirror error and cannot export before a successful read', () => {
    const tree = renderPage({ status: 'idle', error: 'offline' }, noopForms)
    expect(textOf(tree)).toContain(t('error', { message: 'offline' }))
    expect(button(tree, t('exportButton'))?.props.disabled).toBe(true)
    expect(
      button(renderPage({ status: 'loading', error: null }, noopForms), t('exportButton'))?.props
        .disabled,
    ).toBe(true)
  })

  it('shows the empty state when the mirror exposes no setup namespace', () => {
    const tree = renderPage(mirrorOf([]), noopForms)
    expect(textOf(tree)).toContain(t('listEmpty'))
    // The file-only guidance stays reachable on a successful empty read.
    expect(textOf(tree)).toContain(t('groupFile'))
    expect(textOf(tree)).toContain(t('fileOnlySweepAt'))
  })

  it('groups every known row into a live section and a profile-file section', () => {
    const tree = renderPage(mirrorOf([namespaceView(), fileNamespace()]), noopForms)
    const text = textOf(tree)
    expect(text).toContain(t('groupLive'))
    expect(text).toContain(t('groupFile'))
    expect(text).toContain('Worktrees')
    expect(text).toContain('Question timeout')
    expect(text).toContain(t('statusEditable'))
    expect(text).toContain(t('statusFile'))
    expect(text).toContain(t('rowFileReason'))
    const fileGroup = walk(tree).find(
      (el) => el.type === 'details' && el.props.className === 'dsh-setup-file-group',
    )
    expect(fileGroup?.props.open).toBeUndefined()
  })

  it('renders every live row and its fields at once without a selection step', () => {
    const tree = renderPage(
      mirrorOf([namespaceView(), namespaceView({ ns: 'dsh-setup-workflows' })]),
      noopForms,
    )
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')).toBeDefined()
    expect(inputById(tree, 'dsh-setup-dsh-setup-workflows-count')).toBeDefined()
    expect(
      walk(tree)
        .filter((el) => el.type === 'h4')
        .map((el) => textOf(el.props.children)),
    ).toEqual(['Workflows', 'Worktrees'])
  })

  it('caps the field grid at two columns and collapses it at narrow width', () => {
    const baseRule = PAGE_CSS.indexOf('grid-template-columns: repeat(2, minmax(0, 1fr))')
    const narrowRule = PAGE_CSS.indexOf('@media (max-width: 640px)')
    expect(baseRule).toBeGreaterThan(-1)
    expect(narrowRule).toBeGreaterThan(baseRule)
    expect(PAGE_CSS).toMatch(
      /\.dsh-setup-fields\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/,
    )
    expect(PAGE_CSS).toMatch(
      /@media \(max-width: 640px\)\s*\{\s*\.dsh-setup-fields,\s*\.dsh-setup-fieldset\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    )
    const tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    const fields = walk(tree).find((el) => el.props.className === 'dsh-setup-fields')
    expect(fields).toBeDefined()
    expect(
      walk(fields?.props.children).filter((el) => el.props.className === 'dsh-setup-field').length,
    ).toBeGreaterThan(0)
  })

  it('renders the row name as the group header for each plugin row', () => {
    const tree = renderPage(
      mirrorOf([namespaceView(), namespaceView({ ns: 'dsh-setup-workflows' })]),
      noopForms,
    )
    const headings = walk(tree)
      .filter((el) => el.type === 'h4')
      .map((el) => el.props.children)
    expect(headings).toEqual(['Workflows', 'Worktrees'])
  })

  it('shows the result count and filters both groups with the search text', () => {
    let tree = renderPage(mirrorOf([namespaceView(), fileNamespace()]), noopForms)
    expect(textOf(tree)).toContain(t('searchCount', { shown: 2, total: 2 }))
    setInput(tree, 'dsh-setup-search', 'question')
    tree = renderPage(mirrorOf([namespaceView(), fileNamespace()]), noopForms)
    expect(textOf(tree)).toContain(t('searchCount', { shown: 1, total: 2 }))
    const fileGroup = walk(tree).find(
      (el) => el.type === 'details' && el.props.className === 'dsh-setup-file-group',
    )
    expect(fileGroup?.props.open).toBe(true)
    expect(textOf(tree)).toContain('Question timeout')
    expect(textOf(tree)).not.toContain('Worktrees')
    // A search that matches only profile-file cards keeps the category guidance.
    expect(textOf(tree)).toContain(t('fileOnlySweepAt'))
  })

  it('shows the empty state with a clear-search action and restores the rows', () => {
    let tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    setInput(tree, 'dsh-setup-search', 'zzz')
    tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    expect(textOf(tree)).toContain(t('noMatch'))
    expect(textOf(tree)).toContain(t('searchCount', { shown: 0, total: 1 }))
    click(tree, t('clearSearch'))
    tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    expect(textOf(tree)).toContain('Worktrees')
    expect(textOf(tree)).not.toContain(t('noMatch'))
  })

  it('disables the writes while keeping export enabled when read-only', () => {
    const tree = renderPage(mirrorOf([namespaceView()], false), noopForms)
    expect(textOf(tree)).toContain(t('readOnly'))
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.disabled).toBe(true)
    expect(button(tree, t('formReset'))?.props.disabled).toBe(true)
    expect(button(tree, t('applyChanges'))?.props.disabled).toBe(true)
    expect(button(tree, t('discardAll'))?.props.disabled).toBe(true)
    expect(button(tree, t('importButton'))?.props.disabled).toBe(true)
    expect(button(tree, t('exportButton'))?.props.disabled).toBe(false)
    expect(fileInput(tree).props.disabled).toBe(true)
    expect(footerStatusOf(tree)?.props.children).toBe(t('footerReadOnly'))
  })

  it('keeps a staged draft and disables Discard when the profile turns read-only', () => {
    let tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '7')
    tree = renderPage(mirrorOf([namespaceView()], false), noopForms)
    expect(button(tree, t('discardAll'))?.props.disabled).toBe(true)
    // The visual button is disabled, but the guarded handler must not clear the
    // draft either: a read-only transition never destroys the user's edit.
    click(tree, t('discardAll'))
    tree = renderPage(mirrorOf([namespaceView()], false), noopForms)
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.value).toBe('7')
    expect(textOf(tree)).toContain(t('statusUnsavedRows', { count: 1, names: 'Worktrees' }))
    expect(footerStatusOf(tree)?.props.children).toBe(t('footerReadOnly'))
  })

  it('names every staged row in the toolbar status, including a search-hidden row', () => {
    const namespaces = [namespaceView(), namespaceView({ ns: 'dsh-setup-workflows' })]
    let tree = renderPage(mirrorOf(namespaces), noopForms)
    setInput(tree, 'dsh-setup-dsh-setup-workflows-count', '9')
    tree = renderPage(mirrorOf(namespaces), noopForms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '9')
    tree = renderPage(mirrorOf(namespaces), noopForms)
    setInput(tree, 'dsh-setup-search', 'workflows')
    tree = renderPage(mirrorOf(namespaces), noopForms)
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')).toBeUndefined()
    expect(textOf(tree)).toContain(
      t('statusUnsavedRows', { count: 2, names: 'Workflows, Worktrees' }),
    )
  })

  it('keeps the profile-file guidance when no profile-file row is exposed', () => {
    const tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    const group = walk(tree).find(
      (el) => el.type === 'details' && el.props.className === 'dsh-setup-file-group',
    )
    expect(group).toBeDefined()
    const text = textOf(group)
    expect(text).toContain(t('groupFile'))
    expect(text).toContain(t('fileOnlySweepAt'))
    // The group is guidance only here: no profile-file card is being invented.
    expect(
      walk(group).filter((el) => el.type === 'article' && el.props['data-status'] === 'file'),
    ).toEqual([])
  })

  it('shows a nested configured secret on a file-only card and omits it from export', () => {
    const namespace = nestedSecretFileNamespace()
    const tree = renderPage(mirrorOf([namespace]), noopForms)
    const text = textOf(tree)
    expect(text).toContain(t('formNestedSecrets'))
    expect(text).toContain('table.token')
    expect(text).toContain(t('formSecretConfigured'))
    const row = settingsRow({
      ns: namespace.ns,
      schema: namespace.schema,
      secrets: namespace.secrets,
      user: namespace.user,
      value: namespace.value,
      base: namespace.base,
    })
    const exported = exportDocument(settingsViewOf([row]))
    expect(exported.document.settings).toEqual({})
    expect(exported.excluded).toBe(2)
  })

  it('opens the profile-file section when a search names a row in it', () => {
    let tree = renderPage(mirrorOf([secretNamespace()]), noopForms)
    expect(textOf(tree)).toContain(t('rowReasonSecret'))
    expect(textOf(tree)).toContain(t('statusFile'))
    expect(textOf(tree)).not.toContain('hunter2')
    setInput(tree, 'dsh-setup-search', 'secret')
    tree = renderPage(mirrorOf([secretNamespace()]), noopForms)
    const fileGroup = walk(tree).find(
      (el) => el.type === 'details' && el.props.className === 'dsh-setup-file-group',
    )
    expect(fileGroup?.props.open).toBe(true)
  })

  it('reports an empty export state when no value exists', () => {
    let tree = renderPage(mirrorOf([namespaceView({ secrets: [] })]), noopForms)
    click(tree, t('exportButton'))
    tree = renderPage(mirrorOf([namespaceView({ secrets: [] })]), noopForms)
    expect(textOf(tree)).toContain(t('exportEmpty'))
  })

  it('reports the excluded count after an export with one expression', () => {
    const view = mirrorOf([
      namespaceView({
        user: { name: { __jsExpr: 'process.env.DSH_NAME' }, count: 7 },
        value: { ...VALUE, count: 7 },
        secrets: [],
      }),
    ])
    let tree = renderPage(view, noopForms)
    expect(
      exportDocument(
        settingsViewOf([
          settingsRow({
            user: { name: { __jsExpr: 'x' }, count: 7 },
            value: { ...VALUE, count: 7 },
            secrets: [],
          }),
        ]),
      ),
    ).toMatchObject({ excluded: 1 })
    click(tree, t('exportButton'))
    tree = renderPage(view, noopForms)
    expect(textOf(tree)).toContain(t('exportDone', { count: 1 }))
  })

  it('reports the excluded count when the exported settings object is empty', () => {
    const view = mirrorOf([
      namespaceView({
        user: { name: { __jsExpr: 'process.env.DSH_NAME' } },
        value: { ...VALUE },
        secrets: [],
      }),
    ])
    let tree = renderPage(view, noopForms)
    click(tree, t('exportButton'))
    tree = renderPage(view, noopForms)
    expect(textOf(tree)).toContain(t('exportEmptyExcluded', { count: 1 }))
    expect(textOf(tree)).not.toContain(t('exportEmpty'))
  })

  it('shows the chosen import file name and the help disclosure', () => {
    let tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    fireFile(tree, {
      name: 'my-settings.json',
      text: async () =>
        JSON.stringify({ version: 1, settings: { 'dsh-setup-worktrees': { count: 7 } } }),
    })
    tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    expect(textOf(tree)).toContain(t('importChosen', { name: 'my-settings.json' }))
    expect(textOf(tree)).toContain(t('helpTitle'))
    expect(textOf(tree)).toContain(t('helpExport'))
    expect(textOf(tree)).toContain(t('importHint'))
    // The help qualifies both accepted Host exceptions under issue #29.
    expect(textOf(tree)).toContain('DSH 0.2.2-rc.5')
    expect(textOf(tree)).toContain('issue #29')
    expect(textOf(tree)).toContain('ancestor secret role')
    expect(textOf(tree)).toContain('unnamed sibling property')
    expect(
      walk(tree).find((el) => el.type === 'summary' && el.props.children === t('helpTitle')),
    ).toBeDefined()
  })

  it('saves every staged row and reports success with the last-applied status', async () => {
    const writes: unknown[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops)
      return true
    })
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '7')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).toContain(t('statusUnsavedRows', { count: 1, names: 'Worktrees' }))
    expect(textOf(tree)).toContain(t('unsaved'))
    click(tree, t('applyChanges'))
    await flush()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).toContain(t('formSaved'))
    expect(textOf(tree)).toContain(t('statusApplied', { count: 1 }))
    expect(writes[0]).toEqual([{ op: 'set', path: ['count'], value: 7 }])
  })

  it('keeps the draft and reports a conflict when the revision advanced', async () => {
    const forms = fakeForms(async () => false, 9)
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '7')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    click(tree, t('applyChanges'))
    await flush()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).toContain(t('formConflict'))
    expect(textOf(tree)).toContain(t('statusApplyFailed', { names: 'Worktrees' }))
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.value).toBe('7')
  })

  it('names a filtered-out failed row and reveals it on one click', async () => {
    const worktrees = namespaceView()
    const workflows = namespaceView({ ns: 'dsh-setup-workflows' })
    const namespaces = [worktrees, workflows]
    const forms: ConfigFormsLike = {
      get: (id) => ({
        getSnapshot: () => ({ revision: id === 'dsh-setup-worktrees' ? 9 : 3, writable: true }),
        mutate: async () => id !== 'dsh-setup-worktrees',
      }),
      describe: () => ({
        getSnapshot: () => ({
          status: 'ready',
          error: null,
          view: { writable: true, hasDocument: true, namespaces },
        }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
      }),
    }
    let tree = renderPage(mirrorOf(namespaces), forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '9')
    tree = renderPage(mirrorOf(namespaces), forms)
    setInput(tree, 'dsh-setup-dsh-setup-workflows-count', '9')
    tree = renderPage(mirrorOf(namespaces), forms)
    // The search hides the Worktrees card but its draft still participates.
    setInput(tree, 'dsh-setup-search', 'workflows')
    tree = renderPage(mirrorOf(namespaces), forms)
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')).toBeUndefined()
    click(tree, t('applyChanges'))
    await flush()
    tree = renderPage(mirrorOf(namespaces), forms)
    expect(textOf(tree)).toContain(t('statusApplyFailed', { names: 'Worktrees' }))
    expect(textOf(tree)).toContain(t('formSaved'))
    expect(button(tree, t('showFailedRow', { name: 'Worktrees' }))).toBeDefined()
    click(tree, t('showFailedRow', { name: 'Worktrees' }))
    tree = renderPage(mirrorOf(namespaces), forms)
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.value).toBe('9')
    expect(textOf(tree)).toContain(t('formConflict'))
  })

  it('saves the revision captured when editing began, not the latest render', async () => {
    const revisions: number[] = []
    const forms = fakeForms(async (_ops, revision) => {
      revisions.push(revision ?? -1)
      return false
    }, 9)
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '7')
    // Another writer advances the mirror while the draft is open.
    tree = renderPage(mirrorOf([namespaceView({ revision: 4 })]), forms)
    click(tree, t('applyChanges'))
    await flush()
    expect(revisions).toEqual([3])
    tree = renderPage(mirrorOf([namespaceView({ revision: 4 })]), forms)
    expect(textOf(tree)).toContain(t('formConflict'))
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.value).toBe('7')
  })

  it('disables every staged control while the apply is pending', async () => {
    let release: ((accepted: boolean) => void) | undefined
    const forms = fakeForms(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve
        }),
    )
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '7')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    click(tree, t('applyChanges'))
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.disabled).toBe(true)
    expect(button(tree, t('applying'))?.props.disabled).toBe(true)
    release?.(true)
    await flush()
  })

  it('rechecks writability before each row and keeps the skipped draft', async () => {
    let writable = true
    let release: ((accepted: boolean) => void) | undefined
    const calls: string[] = []
    const namespaces = [namespaceView(), namespaceView({ ns: 'dsh-setup-workflows' })]
    const forms: ConfigFormsLike = {
      get: (id) => ({
        getSnapshot: () => ({ revision: 3, writable }),
        mutate: async () => {
          calls.push(id)
          if (id === 'dsh-setup-workflows') {
            return new Promise<boolean>((resolve) => {
              release = resolve
            })
          }
          return true
        },
      }),
      describe: () => ({
        getSnapshot: () => ({
          status: 'ready',
          error: null,
          view: { writable, hasDocument: true, namespaces },
        }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
      }),
    }
    let tree = renderPage(mirrorOf(namespaces), forms)
    setInput(tree, 'dsh-setup-dsh-setup-workflows-count', '9')
    tree = renderPage(mirrorOf(namespaces), forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '9')
    tree = renderPage(mirrorOf(namespaces), forms)
    click(tree, t('applyChanges'))
    // The first row's write is in flight when the profile turns read-only.
    writable = false
    release?.(true)
    await flush()
    tree = renderPage(mirrorOf(namespaces), forms)
    expect(calls).toEqual(['dsh-setup-workflows'])
    // The skipped row receives no write, keeps its draft, and is named.
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.value).toBe('9')
    expect(textOf(tree)).toContain(t('applyReadOnly'))
    expect(textOf(tree)).toContain(t('statusApplyFailed', { names: 'Worktrees' }))
    // The completed row's draft is cleared.
    expect(inputById(tree, 'dsh-setup-dsh-setup-workflows-count')?.props.value).toBe('3')
  })

  it('uses the draft revision as the reset precondition', async () => {
    const expected: number[] = []
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision: 4, writable: true }),
        mutate: async (_ops, mutationRevision) => {
          expected.push(mutationRevision ?? -1)
          return false
        },
      }),
      describe: () => ({
        getSnapshot: () => ({ status: 'ready', error: null }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
      }),
    }
    const initial = mirrorOf([namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } })])
    const updated = mirrorOf([
      namespaceView({ revision: 4, user: { count: 9 }, value: { ...VALUE, count: 9 } }),
    ])
    let tree = renderPage(initial, forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-name', 'mine')
    tree = renderPage(updated, forms)
    click(tree, t('formReset'))
    await flush()
    tree = renderPage(updated, forms)
    expect(expected).toEqual([3])
    expect(textOf(tree)).toContain(t('formResetConflict'))
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.value).toBe('9')
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-name')?.props.value).toBe('mine')
  })

  it('discards the sibling draft, then saves a fresh edit at the reset revision', async () => {
    let revision = 3
    let user: Record<string, unknown> = { count: 7 }
    const base: Record<string, unknown> = { ...BASE, count: 3 }
    let releaseReset: ((accepted: boolean) => void) | undefined
    const expected: number[] = []
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision, writable: true, user, base }),
        mutate: async (_ops, mutationRevision) => {
          expected.push(mutationRevision ?? -1)
          if (expected.length === 1) {
            return new Promise<boolean>((resolve) => {
              releaseReset = resolve
            })
          }
          if (mutationRevision !== revision) return false
          revision += 1
          return true
        },
      }),
      describe: () => ({
        getSnapshot: () => ({ status: 'ready', error: null }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
      }),
    }
    const initial = mirrorOf([namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } })])
    let tree = renderPage(initial, forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-name', 'draft')
    tree = renderPage(initial, forms)
    click(tree, t('formReset'))
    // The successful reset advances 3 → 4 and drops the last stored override.
    revision = 4
    user = {}
    releaseReset?.(true)
    await flush()
    const refreshed = mirrorOf([
      namespaceView({ revision: 4, user: undefined, value: { ...VALUE } }),
    ])
    tree = renderPage(refreshed, forms)
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-name')?.props.value).toBe('dsh')
    // A fresh edit starts from the confirmed revision and saves successfully.
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-name', 'fresh')
    tree = renderPage(refreshed, forms)
    click(tree, t('applyChanges'))
    await flush()
    expect(expected).toEqual([3, 4])
  })

  it('discards the draft after a possible-no-op reset and saves a fresh edit', async () => {
    const schema = {
      uid: 7_000,
      refs: {
        '7000': { type: 'object', meta: {}, dict: { count: 12, name: 13, sweepAt: 7001 } },
        '12': { type: 'number', meta: { default: 3, min: 0, max: 10 } },
        '13': { type: 'string', meta: { default: 'dsh' } },
        '7001': { type: 'string', meta: { hidden: true } },
      },
    }
    const base = { count: 3, name: 'dsh' }
    const revision = 3
    const user: Record<string, unknown> = { count: 3, sweepAt: '05:00' }
    let releaseReset: ((accepted: boolean) => void) | undefined
    const expected: number[] = []
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision, writable: true, user, base }),
        mutate: async (_ops, mutationRevision) => {
          expected.push(mutationRevision ?? -1)
          if (expected.length === 1) {
            return new Promise<boolean>((resolve) => {
              releaseReset = resolve
            })
          }
          return mutationRevision === revision
        },
      }),
      describe: () => ({
        getSnapshot: () => ({ status: 'ready', error: null }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
      }),
    }
    const initial = mirrorOf([
      namespaceView({
        schema,
        revision: 3,
        user: { count: 3, sweepAt: '05:00' },
        base,
        value: { count: 3, name: 'dsh' },
        secrets: [],
      }),
    ])
    let tree = renderPage(initial, forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-name', 'draft')
    tree = renderPage(initial, forms)
    click(tree, t('formReset'))
    // The explicit default already equals its inherited value; the reset
    // succeeds without advancing revision 3.
    releaseReset?.(true)
    await flush()
    tree = renderPage(initial, forms)
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-name')?.props.value).toBe('dsh')
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-name', 'fresh')
    tree = renderPage(initial, forms)
    click(tree, t('applyChanges'))
    await flush()
    expect(expected).toEqual([3, 3])
  })

  it('keeps the fence through a masked base change and a sibling edit', async () => {
    const schema = {
      uid: 7_100,
      refs: {
        '7100': { type: 'object', meta: {}, dict: { count: 12, name: 13, sweepAt: 7101 } },
        '12': { type: 'number', meta: { default: 7, min: 0, max: 10 } },
        '13': { type: 'string', meta: { default: 'dsh' } },
        '7101': { type: 'string', meta: { hidden: true } },
      },
    }
    let revision = 3
    let user: Record<string, unknown> = { count: 8, sweepAt: '05:00' }
    let base: Record<string, unknown> = { count: 7, name: 'dsh' }
    let releaseReset: ((accepted: boolean) => void) | undefined
    const expected: number[] = []
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision, writable: true, user, base }),
        mutate: async (_ops, mutationRevision) => {
          expected.push(mutationRevision ?? -1)
          if (expected.length === 1) {
            return new Promise<boolean>((resolve) => {
              releaseReset = resolve
            })
          }
          return mutationRevision === revision
        },
      }),
      describe: () => ({
        getSnapshot: () => ({ status: 'ready', error: null }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
      }),
    }
    const initial = mirrorOf([
      namespaceView({
        schema,
        revision: 3,
        user: { count: 8, sweepAt: '05:00' },
        base: { count: 7, name: 'dsh' },
        value: { count: 8, name: 'dsh' },
        secrets: [],
      }),
    ])
    let tree = renderPage(initial, forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-name', 'draft')
    tree = renderPage(initial, forms)
    click(tree, t('formReset'))
    // The inherited base changes to 8 without a revision, so Reset can be a
    // no-op; another writer then changes the drafted sibling at revision 4.
    revision = 4
    base = { count: 8, name: 'dsh' }
    user = { count: 8, sweepAt: '05:00', name: 'external' }
    const updated = mirrorOf([
      namespaceView({
        schema,
        revision: 4,
        user: { count: 8, sweepAt: '05:00', name: 'external' },
        base: { count: 8, name: 'dsh' },
        value: { count: 8, name: 'external' },
        secrets: [],
      }),
    ])
    tree = renderPage(updated, forms)
    releaseReset?.(true)
    await flush()
    tree = renderPage(updated, forms)
    // The confirmed reset discards the sibling draft; the external value shows.
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-name')?.props.value).toBe('external')
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-name', 'fresh')
    tree = renderPage(updated, forms)
    click(tree, t('applyChanges'))
    await flush()
    expect(expected).toEqual([3, 4])
  })

  it('binds a later edit to the confirmed revision after a save advances it', async () => {
    let revision = 3
    const expected: number[] = []
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision, writable: true }),
        mutate: async (_ops, revisionExpected) => {
          expected.push(revisionExpected ?? -1)
          revision += 1
          return true
        },
      }),
      describe: () => ({
        getSnapshot: () => ({ status: 'ready', error: null }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
      }),
    }
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '7')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    click(tree, t('applyChanges'))
    await flush()
    // The mirror now reports the revision the Host confirmed.
    tree = renderPage(mirrorOf([namespaceView({ revision: 4 })]), forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '9')
    tree = renderPage(mirrorOf([namespaceView({ revision: 4 })]), forms)
    click(tree, t('applyChanges'))
    await flush()
    expect(expected).toEqual([3, 4])
  })

  it('clears a reverted path so the next edit uses the current revision', async () => {
    const expected: number[] = []
    const forms = fakeForms(async (_ops, revision) => {
      expected.push(revision ?? -1)
      return true
    }, 4)
    const initial = mirrorOf([namespaceView({ user: { count: 3 }, value: { ...VALUE, count: 3 } })])
    let tree = renderPage(initial, forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '7')
    tree = renderPage(initial, forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '3')
    tree = renderPage(initial, forms)
    expect(button(tree, t('discardAll'))?.props.disabled).toBe(true)
    // The mirror advances; a fresh edit must capture revision 4, not 3.
    const advanced = mirrorOf([namespaceView({ revision: 4, user: { count: 3 } })])
    tree = renderPage(advanced, forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-name', 'fresh')
    tree = renderPage(advanced, forms)
    click(tree, t('applyChanges'))
    await flush()
    expect(expected).toEqual([4])
  })

  it('clears an optional number back to absence without a stale revision', async () => {
    const schema = {
      uid: 100,
      refs: {
        '100': { type: 'object', meta: {}, dict: { points: 1000, label: 1001 } },
        '1000': { type: 'number', meta: {} },
        '1001': { type: 'string', meta: {} },
      },
    }
    const expected: number[] = []
    const forms = fakeForms(async (_ops, revision) => {
      expected.push(revision ?? -1)
      return true
    }, 4)
    const snapshot = mirrorOf([
      namespaceView({ schema, base: {}, user: undefined, value: {}, secrets: [] }),
    ])
    let tree = renderPage(snapshot, forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-points', '7')
    tree = renderPage(snapshot, forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-points', '')
    tree = renderPage(snapshot, forms)
    expect(button(tree, t('discardAll'))?.props.disabled).toBe(true)
    // A sibling edit after the mirror advances must capture revision 4.
    const advanced = mirrorOf([
      namespaceView({ schema, revision: 4, base: {}, user: undefined, value: {}, secrets: [] }),
    ])
    tree = renderPage(advanced, forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-label', 'fresh')
    tree = renderPage(advanced, forms)
    click(tree, t('applyChanges'))
    await flush()
    expect(expected).toEqual([4])
  })

  it('keeps validation when clearing a number that has an effective value', () => {
    const schema = {
      uid: 100,
      refs: {
        '100': { type: 'object', meta: {}, dict: { points: 1000 } },
        '1000': { type: 'number', meta: {} },
      },
    }
    const snapshot = mirrorOf([
      namespaceView({ schema, base: {}, user: { points: 3 }, value: { points: 3 }, secrets: [] }),
    ])
    let tree = renderPage(snapshot, noopForms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-points', '')
    tree = renderPage(snapshot, noopForms)
    expect(textOf(tree)).toContain(t('formInvalidNumber'))
    expect(button(tree, t('applyChanges'))?.props.disabled).toBe(true)
    expect(textOf(tree)).toContain(t('footerInvalid', { names: 'Worktrees' }))
  })

  it('saves a sibling with the draft revision after a refresh makes a cleared number absent', async () => {
    const schema = {
      uid: 100,
      refs: {
        '100': { type: 'object', meta: {}, dict: { points: 1000, label: 1001 } },
        '1000': { type: 'number', meta: {} },
        '1001': { type: 'string', meta: {} },
      },
    }
    const expected: number[] = []
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision: 4, writable: true }),
        mutate: async (_ops, revision) => {
          expected.push(revision ?? -1)
          return false
        },
      }),
      describe: () => ({
        getSnapshot: () => ({
          status: 'ready',
          error: null,
          view: { writable: true, hasDocument: true, namespaces: [] },
        }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
      }),
    }
    const initial = mirrorOf([
      namespaceView({
        schema,
        base: {},
        user: { points: 3 },
        value: { points: 3 },
        secrets: [],
      }),
    ])
    let tree = renderPage(initial, forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-points', '')
    tree = renderPage(initial, forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-label', 'fresh')
    // The mirror refreshes with the number absent at revision 4.
    const refreshed = mirrorOf([
      namespaceView({ schema, revision: 4, base: {}, user: undefined, value: {}, secrets: [] }),
    ])
    tree = renderPage(refreshed, forms)
    expect(button(tree, t('applyChanges'))?.props.disabled).toBe(false)
    click(tree, t('applyChanges'))
    await flush()
    tree = renderPage(refreshed, forms)
    expect(expected).toEqual([3])
    expect(textOf(tree)).toContain(t('formConflict'))
  })

  it('renders an absent optional string as empty and saves the typed value', async () => {
    const schema = {
      uid: 100,
      refs: {
        '100': { type: 'object', meta: {}, dict: { note: 1000 } },
        '1000': { type: 'string', meta: {} },
      },
    }
    const snapshot = mirrorOf([
      namespaceView({ schema, base: {}, user: undefined, value: {}, secrets: [] }),
    ])
    const writes: unknown[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops)
      return true
    })
    let tree = renderPage(snapshot, forms)
    const note = inputById(tree, 'dsh-setup-dsh-setup-worktrees-note')
    expect(note?.props.value).toBe('')
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-note', 'team')
    tree = renderPage(snapshot, forms)
    click(tree, t('applyChanges'))
    await flush()
    expect(writes[0]).toEqual([{ op: 'set', path: ['note'], value: 'team' }])
  })

  it('offers an empty placeholder and saves the first literal of an absent choice', async () => {
    const schema = {
      uid: 100,
      refs: {
        '100': { type: 'object', meta: {}, dict: { mode: 1000 } },
        '1000': { type: 'union', meta: {}, list: [1001] },
        '1001': { type: 'const', meta: {}, value: 'managed' },
      },
    }
    const snapshot = mirrorOf([
      namespaceView({ schema, base: {}, user: undefined, value: {}, secrets: [] }),
    ])
    const writes: unknown[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops)
      return true
    })
    let tree = renderPage(snapshot, forms)
    const select = walk(tree).find((el) => el.type === 'select')
    if (select === undefined) throw new Error('choice select missing')
    expect(select.props.value).toBe('')
    expect(walk(tree).find((el) => el.type === 'option' && el.props.value === '')).toBeDefined()
    ;(select.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '0' },
    })
    tree = renderPage(snapshot, forms)
    click(tree, t('applyChanges'))
    await flush()
    expect(writes[0]).toEqual([{ op: 'set', path: ['mode'], value: 'managed' }])
  })

  it('keeps a dirty draft after an unconfirmed save', async () => {
    const forms = fakeForms(async () => {
      throw new Error('connection lost')
    })
    const snapshot = mirrorOf([
      namespaceView({ user: { count: 3 }, value: { ...VALUE, count: 3 } }),
    ])
    let tree = renderPage(snapshot, forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '9')
    tree = renderPage(snapshot, forms)
    click(tree, t('applyChanges'))
    await flush()
    tree = renderPage(snapshot, forms)
    expect(textOf(tree)).toContain('connection lost')
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.value).toBe('9')
    expect(textOf(tree)).toContain(t('statusApplyFailed', { names: 'Worktrees' }))
  })

  it('keeps a dirty draft after an unconfirmed reset', async () => {
    const forms = fakeForms(async () => {
      throw new Error('connection lost')
    })
    const snapshot = mirrorOf([
      namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } }),
    ])
    let tree = renderPage(snapshot, forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '9')
    tree = renderPage(snapshot, forms)
    click(tree, t('formReset'))
    await flush()
    tree = renderPage(snapshot, forms)
    expect(textOf(tree)).toContain('connection lost')
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.value).toBe('9')
  })

  it('discards all drafts after a confirmed reset and keeps refused ones', async () => {
    const initial = mirrorOf([namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } })])
    const refreshed = mirrorOf([namespaceView()])
    let tree = renderPage(
      initial,
      fakeForms(async () => true),
    )
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '9')
    tree = renderPage(
      initial,
      fakeForms(async () => true),
    )
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-name', 'draft')
    tree = renderPage(
      initial,
      fakeForms(async () => true),
    )
    click(tree, t('formReset'))
    await flush()
    // The mirror refresh after the reset shows inherited values, not the drafts.
    tree = renderPage(
      refreshed,
      fakeForms(async () => true),
    )
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.value).toBe('3')
    // The confirmed reset discards the sibling draft too.
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-name')?.props.value).toBe('dsh')

    tree = renderPage(
      initial,
      fakeForms(async () => false),
    )
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '9')
    tree = renderPage(
      initial,
      fakeForms(async () => false),
    )
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-name', 'draft')
    tree = renderPage(
      initial,
      fakeForms(async () => false),
    )
    click(tree, t('formReset'))
    await flush()
    tree = renderPage(
      initial,
      fakeForms(async () => false),
    )
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.value).toBe('9')
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-name')?.props.value).toBe('draft')
  })

  it('discards every staged draft from the footer', () => {
    let tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '7')
    tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    expect(button(tree, t('discardAll'))?.props.disabled).toBe(false)
    click(tree, t('discardAll'))
    tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    expect(button(tree, t('discardAll'))?.props.disabled).toBe(true)
    expect(button(tree, t('applyChanges'))?.props.disabled).toBe(true)
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.value).toBe('3')
  })

  it('renders one footer status line with the secondary and primary actions in order', () => {
    const tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    const footer = footerOf(tree)
    expect(footer).toBeDefined()
    const statuses = walk(footer).filter((el) => el.type === 'p' && el.props.role === 'status')
    expect(statuses).toHaveLength(1)
    expect(statuses[0]?.props.children).toBe(t('statusClean'))
    expect(textOf(tree)).not.toContain(t('footerNoChanges'))
    const actions = walk(footer).find((el) => el.props.className === 'dsh-setup-footer-actions')
    expect(actions).toBeDefined()
    expect(
      walk(actions)
        .filter((el) => el.type === 'Button')
        .map((el) => el.props.children),
    ).toEqual([t('discardAll'), t('applyChanges')])
    expect(button(tree, t('discardAll'))?.props.disabled).toBe(true)
    expect(button(tree, t('applyChanges'))?.props.disabled).toBe(true)
    // One footer contract: 32px controls, an 8px gap, vertical padding, and a
    // spacer keeping the last row clear of the sticky footer.
    expect(PAGE_CSS).toMatch(/\.dsh-setup-footer-actions\s*\{[^}]*gap:\s*8px/)
    expect(PAGE_CSS).toMatch(/\.dsh-setup-footer-actions\s*>\s*button\s*\{[^}]*height:\s*32px/)
    expect(PAGE_CSS).toMatch(/\.dsh-setup-footer-spacer\s*\{[^}]*height:\s*72px/)
    expect(PAGE_CSS).toMatch(/\.dsh-setup-footer\s*\{[^}]*padding:\s*12px 0/)
  })

  it('shows the ready count in the single footer status line', () => {
    let tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '9')
    tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    expect(footerStatusOf(tree)?.props.children).toBe(t('footerReady', { count: 1 }))
    expect(
      walk(footerOf(tree)).filter((el) => el.type === 'p' && el.props.role === 'status'),
    ).toHaveLength(1)
    expect(button(tree, t('discardAll'))?.props.disabled).toBe(false)
    expect(button(tree, t('applyChanges'))?.props.disabled).toBe(false)
  })

  it('exports the last successful snapshot after a failed refresh, including read-only', () => {
    const snapshot: MirrorSnapshot = {
      status: 'ready',
      error: 'refresh failed',
      view: {
        writable: false,
        hasDocument: true,
        namespaces: [namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } })],
      },
    }
    let tree = renderPage(snapshot, noopForms)
    expect(button(tree, t('exportButton'))?.props.disabled).toBe(false)
    expect(textOf(tree)).toContain(t('exportStale'))
    expect(button(tree, t('applyChanges'))?.props.disabled).toBe(true)
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.disabled).toBe(true)
    click(tree, t('exportButton'))
    tree = renderPage(snapshot, noopForms)
    expect(textOf(tree)).toContain(t('exportDone', { count: 1 }))
  })

  it('lists a hidden root-secret row as profile-file only and rejects its child import', async () => {
    const snapshot = mirrorOf([namespaceView(), secretNamespace()])
    const writes: unknown[] = []
    const forms = fakeForms(
      async (ops) => {
        writes.push(ops)
        return true
      },
      3,
      snapshot.view?.namespaces ?? [],
    )
    let tree = renderPage(snapshot, forms)
    expect(textOf(tree)).toContain('dsh-setup-secret')
    expect(textOf(tree)).toContain(t('statusFile'))
    expect(textOf(tree)).toContain(t('rowReasonSecret'))
    expect(textOf(tree)).not.toContain('hunter2')
    // A root secret stays marker-free; only a nested container secret shows a
    // presence marker.
    expect(textOf(tree)).not.toContain(t('formNestedSecrets'))
    const file = {
      text: async () =>
        JSON.stringify({ version: 1, settings: { 'dsh-setup-secret': { count: 7 } } }),
    }
    fireFile(tree, file)
    await flush()
    tree = renderPage(snapshot, forms)
    expect(textOf(tree)).toContain('secret field')
    expect(writes).toEqual([])
  })

  it('uses the current mirror after a delayed file read and locks the input', async () => {
    let releaseFile: ((text: string) => void) | undefined
    const expected: number[] = []
    const current: MirrorSnapshot = {
      status: 'ready',
      error: null,
      view: {
        writable: true,
        hasDocument: true,
        namespaces: [
          namespaceView({ revision: 4, user: { count: 9 }, value: { ...VALUE, count: 9 } }),
        ],
      },
    }
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision: 4, writable: true }),
        mutate: async (_ops, mutationRevision) => {
          expected.push(mutationRevision ?? -1)
          return true
        },
      }),
      describe: () => ({
        getSnapshot: () => current,
        subscribe: () => () => undefined,
        ensure: async () => undefined,
      }),
    }
    const initial = mirrorOf([
      namespaceView({ revision: 3, user: { count: 7 }, value: { ...VALUE, count: 7 } }),
    ])
    let tree = renderPage(initial, forms)
    const file = {
      text: () =>
        new Promise<string>((resolve) => {
          releaseFile = resolve
        }),
    }
    fireFile(tree, file)
    tree = renderPage(initial, forms)
    expect(fileInput(tree).props.disabled).toBe(true)
    releaseFile?.(JSON.stringify({ version: 1, settings: { 'dsh-setup-worktrees': { count: 7 } } }))
    await flush()
    tree = renderPage(initial, forms)
    expect(textOf(tree)).toContain(t('importApplied'))
    expect(expected).toEqual([4])
  })

  it('refuses import when the refreshed snapshot is read-only', async () => {
    let current: MirrorSnapshot = {
      status: 'ready',
      error: 'refresh failed',
      view: {
        writable: true,
        hasDocument: true,
        namespaces: [namespaceView({ revision: 3 })],
      },
    }
    const writes: unknown[] = []
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision: 3, writable: true }),
        mutate: async (ops) => {
          writes.push(ops)
          return true
        },
      }),
      describe: () => ({
        getSnapshot: () => current,
        subscribe: () => () => undefined,
        ensure: async () => undefined,
        load: async () => {
          current = {
            status: 'ready',
            error: null,
            view: {
              writable: false,
              hasDocument: true,
              namespaces: [namespaceView({ revision: 4 })],
            },
          }
        },
      }),
    }
    const initial = current
    let tree = renderPage(initial, forms)
    fireFile(tree, {
      text: async () =>
        JSON.stringify({ version: 1, settings: { 'dsh-setup-worktrees': { count: 7 } } }),
    })
    await flush()
    tree = renderPage(initial, forms)
    expect(textOf(tree)).toContain(t('importReadOnly'))
    expect(writes).toEqual([])
  })

  it('refuses a stale-snapshot import when the refresh fails', async () => {
    const snapshot: MirrorSnapshot = {
      status: 'ready',
      error: 'refresh failed',
      view: {
        writable: true,
        hasDocument: true,
        namespaces: [
          namespaceView({ revision: 3, user: { count: 7 }, value: { ...VALUE, count: 7 } }),
        ],
      },
    }
    let loads = 0
    const writes: unknown[] = []
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision: 3, writable: true }),
        mutate: async (ops) => {
          writes.push(ops)
          return true
        },
      }),
      describe: () => ({
        getSnapshot: () => snapshot,
        subscribe: () => () => undefined,
        ensure: async () => undefined,
        load: async () => {
          loads += 1
        },
      }),
    }
    let tree = renderPage(snapshot, forms)
    fireFile(tree, {
      text: async () =>
        JSON.stringify({ version: 1, settings: { 'dsh-setup-worktrees': { count: 7 } } }),
    })
    await flush()
    tree = renderPage(snapshot, forms)
    expect(textOf(tree)).toContain(t('importStale'))
    expect(loads).toBe(1)
    expect(writes).toEqual([])
  })

  it('imports the refreshed rows after a stale snapshot is read again', async () => {
    let revision = 3
    let error: string | null = 'refresh failed'
    const expected: number[] = []
    const stale: MirrorSnapshot = {
      status: 'ready',
      error,
      view: {
        writable: true,
        hasDocument: true,
        namespaces: [
          namespaceView({ revision: 3, user: { count: 7 }, value: { ...VALUE, count: 7 } }),
        ],
      },
    }
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision, writable: true }),
        mutate: async (_ops, mutationRevision) => {
          expected.push(mutationRevision ?? -1)
          return true
        },
      }),
      describe: () => ({
        getSnapshot: () => ({
          status: 'ready',
          error,
          view: {
            writable: true,
            hasDocument: true,
            namespaces: [namespaceView({ revision })],
          },
        }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
        load: async () => {
          revision = 4
          error = null
        },
      }),
    }
    let tree = renderPage(stale, forms)
    fireFile(tree, {
      text: async () =>
        JSON.stringify({ version: 1, settings: { 'dsh-setup-worktrees': { count: 7 } } }),
    })
    await flush()
    tree = renderPage(stale, forms)
    expect(textOf(tree)).toContain(t('importApplied'))
    expect(expected).toEqual([4])
  })

  it('replaces a previous import report when the file cannot be read', async () => {
    const writes: number[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops.length)
      return true
    })
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    fireFile(tree, {
      text: async () =>
        JSON.stringify({ version: 1, settings: { 'dsh-setup-worktrees': { count: 7 } } }),
    })
    await flush()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).toContain(t('importApplied'))
    expect(writes).toEqual([1])
    fireFile(tree, {
      text: async () => {
        throw new Error('denied')
      },
    })
    await flush()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).toContain(t('importUnreadable'))
    expect(writes).toEqual([1])
  })

  it('keeps drafts for rows a mixed import omits or rejects', async () => {
    const worktrees = namespaceView()
    const workflows = namespaceView({ ns: 'dsh-setup-workflows' })
    const snapshot = mirrorOf([worktrees, workflows])
    const forms = fakeForms(async () => true, 3, [worktrees, workflows])
    let tree = renderPage(snapshot, forms)
    setInput(tree, 'dsh-setup-dsh-setup-worktrees-count', '9')
    tree = renderPage(snapshot, forms)
    setInput(tree, 'dsh-setup-dsh-setup-workflows-count', '9')
    tree = renderPage(snapshot, forms)
    fireFile(tree, {
      text: async () =>
        JSON.stringify({
          version: 1,
          settings: {
            'dsh-setup-workflows': { unknown: 1 },
            'dsh-setup-worktrees': { count: 7 },
          },
        }),
    })
    await flush()
    tree = renderPage(snapshot, forms)
    expect(inputById(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.value).toBe('9')
    expect(inputById(tree, 'dsh-setup-dsh-setup-workflows-count')?.props.value).toBe('9')
  })

  it('runs a second import when the same file is selected again', async () => {
    const writes: number[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops.length)
      return true
    })
    const file = {
      text: async () =>
        JSON.stringify({ version: 1, settings: { 'dsh-setup-worktrees': { count: 7 } } }),
    }
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    const first = fireFile(tree, file)
    await flush()
    expect(first.value).toBe('')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    fireFile(tree, file)
    await flush()
    expect(writes).toEqual([1, 1])
  })
})

describe('row card states', () => {
  it('renders the value-reset help and the explicit-default label', () => {
    const row = settingsRow({ user: { count: 3 } })
    expect(row.model.fields.find((field) => field.label === 'Count')?.explicitDefault).toBe(true)
    const tree = renderCard(row)
    const text = textOf(tree)
    expect(text).toContain(t('rowResetHelp'))
    expect(text).toContain(t('formResetNote'))
    expect(text).toContain(t('formResetDefaultNote'))
    expect(text).toContain(t('formExplicitDefault'))
  })

  it('renders the unsupported and expression notices with their counts', () => {
    const tree = renderCard(
      settingsRow({
        user: { name: { __jsExpr: 'process.env.DSH_NAME' } },
        value: { ...VALUE, name: 'resolved' },
      }),
    )
    const text = textOf(tree)
    expect(text).toContain(t('formUnsupported', { count: 4 }))
    expect(text).toContain(t('formExpressions', { count: 1 }))
    expect(text).toContain(t('formReasonExpression'))
    expect(text).toContain(t('formReasonArray'))
    expect(text).toContain(t('formReasonMap'))
    expect(text).toContain(t('formReasonObjectUnion'))
  })

  it('shows a configured marker for a secret inside a read-only container', () => {
    const row = settingsRow({
      user: { count: 7 },
      value: { ...VALUE, count: 7 },
      secrets: [{ path: ['list', '0', 'token'], set: true }],
    })
    const text = textOf(renderCard(row))
    expect(text).toContain(t('formNestedSecrets'))
    expect(text).toContain('list.0.token')
    expect(text).toContain(t('formSecretConfigured'))
  })

  it('shows only whether a secret is configured', () => {
    const text = textOf(renderCard(settingsRow()))
    expect(text).toContain(t('formSecretConfigured'))
    expect(text).toContain(t('formSecretHint'))
    expect(text).not.toContain('hunter2')
  })

  it('disables reset when no explicit editable value exists and enables it after one', () => {
    expect(button(renderCard(settingsRow()), t('formReset'))?.props.disabled).toBe(true)
    const explicit = settingsRow({ user: { count: 7 }, value: { ...VALUE, count: 7 } })
    expect(button(renderCard(explicit), t('formReset'))?.props.disabled).toBe(false)
  })

  it('renders a row-level notice with the right role', () => {
    const notice: FormNotice = { tone: 'error', text: 'refused' }
    const tree = renderCard(settingsRow(), { notice })
    const status = walk(tree).find((el) => el.type === 'p' && el.props.role === 'alert')
    expect(status?.props.children).toBe('refused')
  })

  it('renders a read-only field control with its reason', () => {
    const row = settingsRow()
    const list = row.model.fields.find((field) => field.label === 'List')
    if (list === undefined) throw new Error('list field missing')
    const tree = FieldControl({
      t,
      rowId: row.id,
      field: list,
      draft: {},
      readOnly: false,
      onEdit: () => undefined,
    })
    expect(textOf(tree)).toContain(t('formReasonArray'))
  })

  it('disables reset and the footer writes when the profile turns read-only', () => {
    const row = settingsRow({ user: { count: 7 }, value: { ...VALUE, count: 7 } })
    const writable = renderCard(row, { draft: { count: 9 }, dirty: true })
    expect(button(writable, t('formReset'))?.props.disabled).toBe(false)
    const readOnly = renderCard(row, { draft: { count: 9 }, readOnly: true })
    expect(button(readOnly, t('formReset'))?.props.disabled).toBe(true)
  })

  it('renders a schema-disabled scalar and group read-only', () => {
    const schema = {
      uid: 300,
      refs: {
        '300': { type: 'object', meta: {}, dict: { count: 312, group: 315 } },
        '312': { type: 'number', meta: { default: 3, min: 0, max: 10, disabled: true } },
        '315': {
          type: 'object',
          meta: { default: {}, disabled: true },
          dict: { limit: 16 },
        },
        '16': { type: 'number', meta: { default: 5, min: 0, max: 100 } },
      },
    }
    const row = settingsRow({
      schema,
      value: { count: 3, group: { limit: 5 } },
      base: { count: 3, group: { limit: 5 } },
      secrets: [],
    })
    const tree = renderCard(row)
    for (const id of [
      'dsh-setup-dsh-setup-worktrees-count',
      'dsh-setup-dsh-setup-worktrees-group/limit',
    ]) {
      expect(inputById(tree, id)?.props.disabled).toBe(true)
    }
    expect(textOf(tree)).toContain(t('formDisabled'))
  })

  it('maps a numeric literal menu selection back to its JSON type', () => {
    const schema = {
      uid: 400,
      refs: {
        '400': { type: 'object', meta: {}, dict: { level: 401 } },
        '401': { type: 'union', meta: {}, list: [403, 404] },
        '403': { type: 'const', meta: {}, value: 1 },
        '404': { type: 'const', meta: {}, value: 2 },
      },
    }
    const row = settingsRow({
      schema,
      value: { level: 1 },
      base: { level: 1 },
      secrets: [],
    })
    const level = row.model.fields[0]
    if (level === undefined) throw new Error('level field missing')
    const edits: unknown[] = []
    const tree = FieldControl({
      t,
      rowId: row.id,
      field: level,
      draft: {},
      readOnly: false,
      onEdit: (_key, value) => {
        edits.push(value)
      },
    })
    const select = walk(tree).find((el) => el.type === 'select')
    if (select === undefined) throw new Error('choice select missing')
    expect(select.props.value).toBe('0')
    ;(select.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '1' },
    })
    expect(edits).toEqual([2])
  })

  it('shows the root-expression notice for a row with no editable field', () => {
    const tree = renderCard(
      settingsRow({ user: { __jsExpr: 'loadSettings()' }, value: { ...VALUE }, secrets: [] }),
    )
    expect(textOf(tree)).toContain(t('formExpressions', { count: 1 }))
    expect(
      walk(tree).find(
        (el) =>
          el.type === 'Input' && typeof el.props.id === 'string' && el.props.id.endsWith('-count'),
      ),
    ).toBeUndefined()
    expect(textOf(tree)).toContain(t('statusReadOnly'))
  })

  it('names a cached revision as last observed and a fresh one as re-read', () => {
    expect(
      outcomeNotice(
        t,
        { kind: 'unconfirmed', message: 'lost', revision: 3, observed: 'cached' },
        'save',
      )?.text,
    ).toContain(t('formLastObservedRevision', { revision: 3 }))
    expect(
      outcomeNotice(
        t,
        { kind: 'unconfirmed', message: 'lost', revision: 4, observed: 'fresh' },
        'save',
      )?.text,
    ).toContain(t('formObservedRevision', { revision: 4 }))
  })

  it('states the effective-value limit in the reset and import notes', () => {
    const page = textOf(renderPage(mirrorOf([namespaceView({ secrets: [] })]), noopForms))
    expect(page).toContain('preserves effective values')
    const row = textOf(renderCard(settingsRow({ secrets: [] })))
    expect(row).toContain('effective values are unchanged')
    expect(row).toContain('may remove the stored profile config')
  })
})

describe('file-only note', () => {
  const settings = [
    {
      name: 'question timeout and preset switch',
      note: ['question timeout', 'preset switch'],
      detail: ['question timeout', 'preset switch', 'derived into the preset rows'],
      design: ['timeout is derived into preset rows', 'timed'],
    },
    {
      name: 'Hindsight address, mode, autostart, and export timers',
      note: [
        'Hindsight server address',
        'server mode',
        'autostart switch',
        'export timers',
        'hindsight-export.json',
      ],
      detail: [
        'Hindsight server address',
        'server mode',
        'autostart switch',
        'export timers',
        'hindsight-export.json',
      ],
      design: ['export.*', 'serverMode', 'apiUrl', 'autostart', 'hindsight-export.json'],
    },
    {
      name: 'goal-continuity checkpoint switches',
      note: ['checkpoint enable', 'automation', 'periodic'],
      detail: ['checkpoint enable', 'automation', 'periodic'],
      design: ['checkpoint.enabled', 'automation', 'periodic'],
    },
    {
      name: 'goal-continuity checkpoint.maxBlocks refusal cap',
      note: [
        'checkpoint.maxBlocks',
        'checkpoint.automation: false',
        'workflows retro',
        'settings.maxBlocks',
      ],
      detail: [
        'checkpoint.maxBlocks',
        'checkpoint.automation: false',
        'workflows retro',
        'settings.maxBlocks',
      ],
      design: ['checkpoint.maxBlocks', 'automation: false', 'retro', 'settings.maxBlocks'],
    },
    {
      name: 'goal-continuity idle watchdog timers',
      note: ['idle watchdog timers', 'initial value is positive'],
      detail: ['idle watchdog timers', 'initial value is positive'],
      design: ['watchdog'],
    },
    {
      name: 'mirrored checkpoint thresholds',
      note: [
        'checkpoint.minToolCalls',
        'requireWrite',
        'stepInterval',
        'bottleneckAge',
        'enforceParallel',
        'checkpointApplicability',
      ],
      detail: [
        'checkpoint.minToolCalls',
        'requireWrite',
        'stepInterval',
        'bottleneckAge',
        'enforceParallel',
        'checkpointApplicability',
      ],
      design: [
        'checkpoint.minToolCalls',
        'requireWrite',
        'stepInterval',
        'bottleneckAge',
        'enforceParallel',
        'checkpointApplicability',
      ],
    },
    {
      name: 'workflow mirror, verify commands, and reviewers',
      note: ['workflow checkpoint mirror', 'verify commands', 'reviewers'],
      detail: ['workflow checkpoint mirror', 'verify commands', 'reviewers'],
      design: ['workflow checkpoint mirror', 'workflows.verify.commands', 'workflows.reviewers'],
    },
    {
      name: 'worktree sweep time',
      note: ['worktree sweep time'],
      detail: ['worktree sweep time'],
      design: ['worktrees.sweepAt'],
    },
    {
      name: 'MCP server fleet',
      note: ['MCP server fleet'],
      detail: ['MCP server fleet'],
      design: ['mcp-lazy.servers'],
    },
    {
      name: 'observability rows and hypotheses',
      note: ['observability rows and hypotheses'],
      detail: ['observability rows and hypotheses'],
      design: ['observability.rows', 'hypotheses'],
    },
  ] as const

  it('names every file-only setting on the page, in DETAIL.md, and in design.md', () => {
    const normalize = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ')
    const note = normalize(textOf(FileOnlyNote({ t })))
    const detail = normalize(readFileSync(join(packageDir, 'docs', 'DETAIL.md'), 'utf8'))
    const designPath = resolveDesignPath(join(packageDir, '..', '..', 'openspec', 'changes'))
    if (designPath === undefined) throw new Error('design.md is missing for the settings change')
    const design = readFileSync(designPath, 'utf8')
    const start = design.toLowerCase().indexOf('excluded, each with the reason')
    const end = design.toLowerCase().indexOf('no change-notification')
    if (start === -1 || end <= start) throw new Error('design.md exclusion list is missing')
    const entries = design
      .slice(start, end)
      .split(/\n(?=- )/)
      .map(normalize)
    for (const setting of settings) {
      for (const phrase of setting.note) expect(note).toContain(phrase.toLowerCase())
      for (const phrase of setting.detail) expect(detail).toContain(phrase.toLowerCase())
      expect(
        entries.some((entry) =>
          setting.design.every((phrase) => entry.includes(phrase.toLowerCase())),
        ),
        setting.name,
      ).toBe(true)
    }
  })

  it('resolves a design available only in the dated archive', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-settings-design-'))
    try {
      const archived = join(root, 'archive', '2026-01-01-add-setup-settings-page')
      mkdirSync(archived, { recursive: true })
      writeFileSync(join(archived, 'design.md'), '# archived design\n')
      expect(resolveDesignPath(root)).toBe(join(archived, 'design.md'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('import report', () => {
  it('renders counts and every per-row status that needs attention', () => {
    const tree = ImportReport({
      t,
      state: {
        ok: true,
        value: {
          ok: true,
          results: [
            { id: 'a', status: 'applied' },
            { id: 'b', status: 'unchanged' },
            { id: 'c', status: 'missing' },
            { id: 'd', status: 'rejected', classification: 'conflict', reason: 'changed' },
            { id: 'e', status: 'unconfirmed', reason: 'timeout' },
          ],
        },
      },
    })
    const text = textOf(tree)
    expect(text).toContain(`${t('importApplied')}: 1`)
    expect(text).toContain(`${t('importUnchanged')}: 1`)
    expect(text).toContain(`${t('importMissing')}: 1`)
    expect(text).toContain(`${t('importRejected')}: 1`)
    expect(text).toContain(`${t('importUnconfirmed')}: 1`)
    for (const label of ['missing', 'rejected', 'unconfirmed', 'conflict']) {
      expect(text).toContain(label)
    }
    expect(text).not.toContain(`${t('importApplied')}: 0`)
    expect(
      textOf(ImportReport({ t, state: { ok: true, value: { ok: false, reason: 'bad version' } } })),
    ).toContain(t('importInvalid', { reason: 'bad version' }))
  })

  it('reports a clean import and an empty document', () => {
    const clean = textOf(
      ImportReport({
        t,
        state: {
          ok: true,
          value: { ok: true, results: [{ id: 'a', status: 'applied' }] },
        },
      }),
    )
    expect(clean).toContain(t('importAllClean'))
    const empty = textOf(ImportReport({ t, state: { ok: true, value: { ok: true, results: [] } } }))
    expect(empty).toContain(t('importNoRows'))
  })
})
