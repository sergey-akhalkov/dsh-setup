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
  ImportReport,
  outcomeNotice,
  PAGE_CSS,
  RowCard,
  SettingsPage,
} from '../src/client/page.tsx'
import { exportDocument } from '../src/client/portable.ts'
import { mirrorOf, namespaceView, SCHEMA, settingsRow, settingsViewOf, VALUE } from './fixtures.ts'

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
    saving: false,
    readOnly: false,
    importing: false,
    onStage: () => undefined,
    onCommit: () => undefined,
    onReset: () => undefined,
    onRetry: () => undefined,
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

function blurInput(tree: unknown, id: string, value: string): void {
  const input = inputById(tree, id)
  if (input === undefined) throw new Error(`input ${id} missing`)
  ;(input.props.onBlur as (event: { target: { value: string } }) => void)({ target: { value } })
}

function fileInput(tree: unknown): El {
  const input = walk(tree).find((el) => el.type === 'input' && el.props.type === 'file')
  if (input === undefined) throw new Error('file input missing')
  return input
}

function fireFile(tree: unknown, file: unknown, value = 'selected'): { value: string } {
  const target = { files: [file], value }
  ;(fileInput(tree).props.onChange as (event: { target: typeof target }) => void)({ target })
  return target
}

/** A namespace whose only projected field is a list, so nothing is editable. */
function fileNamespace(overrides: Partial<NamespaceView> = {}): NamespaceView {
  return namespaceView({
    ns: 'dsh-studio-question-timeout',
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
    ns: 'dsh-studio-secret',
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
    ns: 'dsh-studio-vault',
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

/** A file-only disabled object whose Host marker names a child secret. */
function disabledSecretFileNamespace(): NamespaceView {
  return namespaceView({
    ns: 'dsh-studio-disabled-auth',
    schema: {
      uid: 900,
      refs: {
        '900': { type: 'object', meta: {}, dict: { auth: 901 } },
        '901': { type: 'object', meta: { disabled: true }, dict: { token: 902 } },
        '902': { type: 'string', meta: { role: 'secret' } },
      },
    },
    secrets: [{ path: ['auth', 'token'], set: true }],
    user: { auth: { token: 'configured' } },
    value: { auth: { token: 'configured' } },
    base: {},
  })
}

/** A file-only union with both a root and a child Host secret marker. */
function unionSecretFileNamespace(): NamespaceView {
  return namespaceView({
    ns: 'dsh-studio-union-secret',
    schema: {
      uid: 910,
      refs: {
        '910': { type: 'object', meta: {}, dict: { shape: 911 } },
        '911': { type: 'union', meta: {}, list: [912, 913] },
        '912': { type: 'object', meta: {}, dict: { x: 914 } },
        '913': { type: 'object', meta: {}, dict: { y: 915 } },
        '914': { type: 'number', meta: {} },
        '915': { type: 'string', meta: {} },
      },
    },
    secrets: [
      { path: [], set: true },
      { path: ['shape', 'x'], set: true },
    ],
    user: undefined,
    value: { shape: { x: 1 } },
    base: {},
  })
}

describe('settings page states', () => {
  it('lists a live row with its name, id, status chip, and one inherited hint', () => {
    const simple = namespaceView({
      schema: {
        uid: 200,
        refs: {
          '200': { type: 'object', meta: {}, dict: { count: 201 } },
          '201': { type: 'number', meta: { default: 3, min: 0, max: 10 } },
        },
      },
      value: { count: 3 },
      base: { count: 3 },
      user: undefined,
      secrets: [],
    })
    const tree = renderPage(mirrorOf([simple]), noopForms)
    const text = textOf(tree)
    expect(text).toContain('Worktrees')
    expect(text).toContain('dsh-studio-worktrees')
    expect(text).toContain(t('statusEditable'))
    expect(text).toContain(t('rowInheritedOnly'))
    const id = walk(tree).find(
      (el) => el.type === 'code' && el.props.children === 'dsh-studio-worktrees',
    )
    expect(id?.props.title).toBe('dsh-studio-worktrees')
  })

  it('renders the DSH setup title row and the open-config control', () => {
    const tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    expect(textOf(tree)).toContain(t('title'))
    expect(textOf(tree)).toContain(t('intro'))
    const open = button(tree, t('openConfigFile'))
    expect(open).toBeDefined()
    expect(open?.props.disabled).toBe(true)
    expect(open?.props.title).toBe(t('openConfigUnavailable'))
    expect(walk(tree).some((el) => el.type === 'footer')).toBe(false)
  })

  it('opens the configuration file when the host exposes the action', () => {
    let opened = 0
    const forms: ConfigFormsLike & { openConfigurationFile: () => void } = {
      ...noopForms,
      openConfigurationFile: () => {
        opened += 1
      },
    }
    const tree = renderPage(mirrorOf([namespaceView()]), forms)
    const open = button(tree, t('openConfigFile'))
    expect(open?.props.disabled).toBe(false)
    click(tree, t('openConfigFile'))
    expect(opened).toBe(1)
  })

  it('shows the loading state', () => {
    const tree = renderPage({ status: 'loading', error: null }, noopForms)
    expect(textOf(tree)).toContain(t('loading'))
    expect(textOf(tree)).toContain(t('loadingHint'))
  })

  it('shows the mirror error and cannot export before a successful read', () => {
    const tree = renderPage({ status: 'idle', error: 'offline' }, noopForms)
    expect(textOf(tree)).toContain(t('error', { message: 'offline' }))
    expect(button(tree, t('exportButton'))?.props.disabled).toBe(true)
  })

  it('shows the empty state with the file-only guidance', () => {
    const tree = renderPage(mirrorOf([]), noopForms)
    expect(textOf(tree)).toContain(t('listEmpty'))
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
    expect(text).toContain(t('statusFile'))
    expect(text).toContain(t('rowFileReason'))
    const fileGroup = walk(tree).find(
      (el) => el.type === 'details' && el.props.className === 'dsh-setup-file-group',
    )
    expect(fileGroup?.props.open).toBeUndefined()
  })

  it('renders every live row and its fields at once without a selection step', () => {
    const tree = renderPage(
      mirrorOf([namespaceView(), namespaceView({ ns: 'dsh-studio-workflows' })]),
      noopForms,
    )
    expect(inputById(tree, 'dsh-setup-dsh-studio-worktrees-count')).toBeDefined()
    expect(inputById(tree, 'dsh-setup-dsh-studio-workflows-count')).toBeDefined()
    expect(
      walk(tree)
        .filter((el) => el.type === 'h4')
        .map((el) => textOf(el.props.children)),
    ).toEqual(['Workflows', 'Worktrees'])
  })

  it('renders one bordered card per row and no nested fieldset or footer', () => {
    const tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    const cards = walk(tree).filter((el) => el.type === 'article')
    expect(cards).toHaveLength(1)
    expect(cards[0]?.props.className).toBe('dsh-setup-card')
    expect(walk(tree).some((el) => el.type === 'fieldset')).toBe(false)
    expect(walk(tree).some((el) => el.props.className === 'dsh-setup-fieldset')).toBe(false)
    expect(walk(tree).some((el) => el.props.className === 'dsh-setup-footer')).toBe(false)
    const footer = walk(tree).find((el) => el.props.className === 'dsh-setup-card-footer')
    expect(footer).toBeDefined()
    expect(
      walk(footer)
        .filter((el) => el.type === 'Button')
        .map((el) => el.props.children),
    ).toEqual([t('formReset')])
    expect(walk(footer).find((el) => el.type === 'summary')?.props.children).toBe(t('rowResetHelp'))
  })

  it('caps the page at 880px and uses a two-to-one column field grid', () => {
    expect(PAGE_CSS).toMatch(/\.dsh-setup\s*\{[^}]*max-width:\s*880px/)
    expect(PAGE_CSS).toMatch(
      /\.dsh-setup-fields\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/,
    )
    expect(PAGE_CSS).toMatch(
      /@media \(max-width: 640px\)\s*\{[^}]*\.dsh-setup-fields,\s*\.dsh-setup-field-group\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    )
    // Normal viewport scroll: no sticky bar, no fixed-height scroll container.
    expect(PAGE_CSS).not.toContain('position: sticky')
    expect(PAGE_CSS).not.toContain('overflow: auto')
    expect(PAGE_CSS).not.toMatch(/height:\s*100vh/)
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

  it('keeps the profile-file guidance when no profile-file row is exposed', () => {
    const tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    const group = walk(tree).find(
      (el) => el.type === 'details' && el.props.className === 'dsh-setup-file-group',
    )
    expect(group).toBeDefined()
    expect(textOf(group)).toContain(t('fileOnlySweepAt'))
  })

  it('disables the writes and shows the read-only state', () => {
    const tree = renderPage(mirrorOf([namespaceView()], false), noopForms)
    expect(textOf(tree)).toContain(t('readOnly'))
    expect(textOf(tree)).toContain(t('rowReadOnlyStatus'))
    expect(inputById(tree, 'dsh-setup-dsh-studio-worktrees-count')?.props.disabled).toBe(true)
    expect(button(tree, t('formReset'))?.props.disabled).toBe(true)
    expect(button(tree, t('importButton'))?.props.disabled).toBe(true)
    expect(button(tree, t('exportButton'))?.props.disabled).toBe(false)
    expect(fileInput(tree).props.disabled).toBe(true)
  })

  it('does not repeat the live boilerplate on every card', () => {
    const tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    expect(textOf(tree)).not.toContain(t('rowLiveDescription'))
    expect(textOf(tree)).not.toContain(t('groupLiveHint'))
    expect(textOf(tree)).toContain(t('intro'))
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

  it('shows the chosen import file name and the qualified help disclosure', () => {
    let tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    fireFile(tree, {
      name: 'my-settings.json',
      text: async () =>
        JSON.stringify({ version: 1, settings: { 'dsh-studio-worktrees': { count: 7 } } }),
    })
    tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    expect(textOf(tree)).toContain(t('importChosen', { name: 'my-settings.json' }))
    expect(textOf(tree)).toContain(t('helpTitle'))
    expect(textOf(tree)).toContain(t('helpExport'))
    expect(textOf(tree)).toContain(t('importHint'))
    expect(textOf(tree)).toContain('DSH 0.2.2-rc.5')
    expect(textOf(tree)).toContain('issue #29')
    expect(textOf(tree)).toContain('ancestor secret role')
    expect(textOf(tree)).toContain('unnamed sibling property')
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

  it('renders a disabled object marker and suppresses a root+child marker pair', () => {
    const tree = renderPage(
      mirrorOf([disabledSecretFileNamespace(), unionSecretFileNamespace()]),
      noopForms,
    )
    const text = textOf(tree)
    expect(text).toContain('dsh-studio-disabled-auth')
    expect(text).toContain(t('formNestedSecrets'))
    expect(text).toContain('auth.token')
    // The union row carries a root Host marker: no marker at all.
    expect(text).toContain('dsh-studio-union-secret')
    expect(text).not.toContain('shape.x')
    expect(
      walk(tree).filter((el) => el.type === 'article' && el.props['data-status'] === 'file'),
    ).toHaveLength(2)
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
    expect(textOf(tree)).toContain('dsh-studio-secret')
    expect(textOf(tree)).toContain(t('statusFile'))
    expect(textOf(tree)).toContain(t('rowReasonSecret'))
    expect(textOf(tree)).not.toContain('hunter2')
    expect(textOf(tree)).not.toContain(t('formNestedSecrets'))
    fireFile(tree, {
      text: async () =>
        JSON.stringify({ version: 1, settings: { 'dsh-studio-secret': { count: 7 } } }),
    })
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
    fireFile(tree, {
      text: () =>
        new Promise<string>((resolve) => {
          releaseFile = resolve
        }),
    })
    tree = renderPage(initial, forms)
    expect(fileInput(tree).props.disabled).toBe(true)
    releaseFile?.(
      JSON.stringify({ version: 1, settings: { 'dsh-studio-worktrees': { count: 7 } } }),
    )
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
    let tree = renderPage(current, forms)
    fireFile(tree, {
      text: async () =>
        JSON.stringify({ version: 1, settings: { 'dsh-studio-worktrees': { count: 7 } } }),
    })
    await flush()
    tree = renderPage(current, forms)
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
        JSON.stringify({ version: 1, settings: { 'dsh-studio-worktrees': { count: 7 } } }),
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
        JSON.stringify({ version: 1, settings: { 'dsh-studio-worktrees': { count: 7 } } }),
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
        JSON.stringify({ version: 1, settings: { 'dsh-studio-worktrees': { count: 7 } } }),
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

  it('runs a second import when the same file is selected again', async () => {
    const writes: number[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops.length)
      return true
    })
    const file = {
      text: async () =>
        JSON.stringify({ version: 1, settings: { 'dsh-studio-worktrees': { count: 7 } } }),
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

  it('renders a mixed import report without reviving a staged batch', async () => {
    const worktrees = namespaceView()
    const workflows = namespaceView({ ns: 'dsh-studio-workflows' })
    const snapshot = mirrorOf([worktrees, workflows])
    const forms = fakeForms(async () => true, 3, [worktrees, workflows])
    let tree = renderPage(snapshot, forms)
    fireFile(tree, {
      text: async () =>
        JSON.stringify({
          version: 1,
          settings: {
            'dsh-studio-workflows': { unknown: 1 },
            'dsh-studio-worktrees': { count: 7 },
          },
        }),
    })
    await flush()
    tree = renderPage(snapshot, forms)
    const text = textOf(tree)
    expect(text).toContain(`${t('importApplied')}: 1`)
    expect(text).toContain(`${t('importRejected')}: 1`)
    expect(button(tree, t('applyChanges'))).toBeUndefined()
    expect(button(tree, t('discardAll'))).toBeUndefined()
  })
})

describe('immediate writes', () => {
  const countId = 'dsh-setup-dsh-studio-worktrees-count'

  it('stages a text value on change and writes it once on blur', async () => {
    const writes: unknown[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops)
      return true
    })
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    setInput(tree, countId, '7')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(writes).toEqual([])
    expect(inputById(tree, countId)?.props.value).toBe('7')
    blurInput(tree, countId, '7')
    await flush()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(writes).toEqual([[{ op: 'set', path: ['count'], value: 7 }]])
    expect(textOf(tree)).toContain(t('formSaved'))
  })

  it('writes a checkbox change immediately', async () => {
    const writes: unknown[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops)
      return true
    })
    const tree = renderPage(mirrorOf([namespaceView()]), forms)
    const checkbox = walk(tree).find((el) => el.type === 'Checkbox')
    if (checkbox === undefined) throw new Error('checkbox missing')
    ;(checkbox.props.onChange as (next: boolean) => void)(false)
    await flush()
    expect(writes).toEqual([[{ op: 'set', path: ['flag'], value: false }]])
  })

  it('writes a select change immediately', async () => {
    const writes: unknown[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops)
      return true
    })
    const tree = renderPage(mirrorOf([namespaceView()]), forms)
    const select = walk(tree).find((el) => el.type === 'select')
    if (select === undefined) throw new Error('select missing')
    ;(select.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '1' },
    })
    await flush()
    expect(writes).toEqual([[{ op: 'set', path: ['mode'], value: 'all' }]])
  })

  it('does not write when an absent optional number stays empty', async () => {
    const schema = {
      uid: 100,
      refs: {
        '100': { type: 'object', meta: {}, dict: { points: 1000 } },
        '1000': { type: 'number', meta: {} },
      },
    }
    const writes: unknown[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops)
      return true
    })
    const snapshot = mirrorOf([
      namespaceView({ schema, base: {}, user: undefined, value: {}, secrets: [] }),
    ])
    let tree = renderPage(snapshot, forms)
    const id = 'dsh-setup-dsh-studio-worktrees-points'
    setInput(tree, id, '')
    tree = renderPage(snapshot, forms)
    blurInput(tree, id, '')
    await flush()
    expect(writes).toEqual([])
  })

  it('keeps an invalid number local and writes nothing on blur', async () => {
    const schema = {
      uid: 100,
      refs: {
        '100': { type: 'object', meta: {}, dict: { points: 1000 } },
        '1000': { type: 'number', meta: {} },
      },
    }
    const writes: unknown[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops)
      return true
    })
    const snapshot = mirrorOf([
      namespaceView({ schema, base: {}, user: { points: 3 }, value: { points: 3 }, secrets: [] }),
    ])
    let tree = renderPage(snapshot, forms)
    const id = 'dsh-setup-dsh-studio-worktrees-points'
    setInput(tree, id, '')
    tree = renderPage(snapshot, forms)
    expect(textOf(tree)).toContain(t('formInvalidNumber'))
    blurInput(tree, id, '')
    await flush()
    expect(writes).toEqual([])
  })

  it('writes only once for several typed changes and one blur', async () => {
    const writes: unknown[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops)
      return true
    })
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    setInput(tree, countId, '7')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    setInput(tree, countId, '8')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    setInput(tree, countId, '9')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    blurInput(tree, countId, '9')
    await flush()
    expect(writes).toEqual([[{ op: 'set', path: ['count'], value: 9 }]])
  })

  it('shows the saving state and disables the row while the write is pending', async () => {
    let release: ((accepted: boolean) => void) | undefined
    const forms = fakeForms(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve
        }),
    )
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    setInput(tree, countId, '7')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    blurInput(tree, countId, '7')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).toContain(t('formSaving'))
    expect(inputById(tree, countId)?.props.disabled).toBe(true)
    release?.(true)
    await flush()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).toContain(t('formSaved'))
  })

  it('reports a conflict, refreshes the mirror, and drops the stale edit', async () => {
    let loads = 0
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision: 9, writable: true }),
        mutate: async () => false,
      }),
      describe: () => ({
        getSnapshot: () => ({
          status: 'ready',
          error: null,
          view: { writable: true, hasDocument: true, namespaces: [namespaceView()] },
        }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
        load: async () => {
          loads += 1
        },
      }),
    }
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    setInput(tree, countId, '7')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    blurInput(tree, countId, '7')
    await flush()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).toContain(t('formConflict'))
    expect(loads).toBe(1)
    expect(inputById(tree, countId)?.props.value).toBe('3')
  })

  it('keeps a failed value with a retry that writes it again', async () => {
    let attempts = 0
    const writes: unknown[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops)
      attempts += 1
      if (attempts === 1) throw new Error('connection lost')
      return true
    })
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    setInput(tree, countId, '9')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    blurInput(tree, countId, '9')
    await flush()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).toContain('connection lost')
    expect(inputById(tree, countId)?.props.value).toBe('9')
    click(tree, t('retry'))
    await flush()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(writes).toHaveLength(2)
    expect(textOf(tree)).toContain(t('formSaved'))
  })

  it('never writes while the profile is read-only', async () => {
    const writes: unknown[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops)
      return true
    })
    const tree = renderPage(mirrorOf([namespaceView()], false), forms)
    blurInput(tree, countId, '7')
    await flush()
    expect(writes).toEqual([])
  })

  it('resets a row immediately with its current revision', async () => {
    const writes: unknown[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops)
      return true
    }, 4)
    const snapshot = mirrorOf([
      namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } }),
    ])
    let tree = renderPage(snapshot, forms)
    click(tree, t('formReset'))
    await flush()
    tree = renderPage(snapshot, forms)
    expect(writes).toEqual([[{ op: 'unset', path: ['count'] }]])
    expect(textOf(tree)).toContain(t('formResetDone'))
  })

  it('refreshes and reports a reset conflict', async () => {
    let loads = 0
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision: 9, writable: true }),
        mutate: async () => false,
      }),
      describe: () => ({
        getSnapshot: () => ({
          status: 'ready',
          error: null,
          view: { writable: true, hasDocument: true, namespaces: [namespaceView()] },
        }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
        load: async () => {
          loads += 1
        },
      }),
    }
    const snapshot = mirrorOf([
      namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } }),
    ])
    let tree = renderPage(snapshot, forms)
    click(tree, t('formReset'))
    await flush()
    tree = renderPage(snapshot, forms)
    expect(textOf(tree)).toContain(t('formResetConflict'))
    expect(loads).toBe(1)
  })

  it('submits the revision captured on the first change, not the current one', async () => {
    const writes: { revision?: number }[] = []
    const forms = fakeForms(async (_ops, revision) => {
      writes.push(revision === undefined ? {} : { revision })
      return false
    }, 4)
    const advanced = namespaceView({
      revision: 4,
      user: { count: 9 },
      value: { ...VALUE, count: 9 },
    })
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    setInput(tree, countId, '7')
    // Another writer advances the mirror while the field is still being typed.
    tree = renderPage(mirrorOf([advanced]), forms)
    blurInput(tree, countId, '7')
    await flush()
    tree = renderPage(mirrorOf([advanced]), forms)
    expect(writes[0]?.revision).toBe(3)
    expect(textOf(tree)).toContain(t('formConflict'))
    // The local edit is dropped and the competing value survives.
    expect(inputById(tree, countId)?.props.value).toBe('9')
  })

  it('does not write a field that was focused and blurred without a change', async () => {
    const schema = {
      uid: 100,
      refs: {
        '100': { type: 'object', meta: {}, dict: { note: 1000 } },
        '1000': { type: 'string', meta: {} },
      },
    }
    const writes: unknown[] = []
    const forms = fakeForms(async (ops) => {
      writes.push(ops)
      return true
    })
    const snapshot = mirrorOf([
      namespaceView({ schema, base: {}, user: undefined, value: {}, secrets: [] }),
    ])
    let tree = renderPage(snapshot, forms)
    blurInput(tree, 'dsh-setup-dsh-studio-worktrees-note', '')
    await flush()
    expect(writes).toEqual([])
    click(tree, t('exportButton'))
    tree = renderPage(snapshot, forms)
    // No absent string became an explicit empty value.
    expect(textOf(tree)).toContain(t('exportEmpty'))
  })

  it('does not retry a refused write after the profile turns read-only', async () => {
    let attempts = 0
    const forms = fakeForms(async () => {
      attempts += 1
      return false
    })
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    setInput(tree, countId, '9')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    blurInput(tree, countId, '9')
    await flush()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).toContain(t('formRefused'))
    expect(inputById(tree, countId)?.props.value).toBe('9')
    expect(attempts).toBe(1)
    // The profile turns read-only while the refused value is still visible.
    tree = renderPage(mirrorOf([namespaceView()], false), forms)
    expect(button(tree, t('retry'))?.props.disabled).toBe(true)
    click(tree, t('retry'))
    await flush()
    expect(attempts).toBe(1)
    tree = renderPage(mirrorOf([namespaceView()], false), forms)
    expect(inputById(tree, countId)?.props.value).toBe('9')
  })

  it('recovers a reset whose acknowledgement was lost without another mutation', async () => {
    let persisted = false
    let calls = 0
    const rowView = (withOverride: boolean) =>
      namespaceView({
        user: withOverride ? { count: 7 } : undefined,
        value: withOverride ? { ...VALUE, count: 7 } : { ...VALUE, count: 3 },
      })
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision: 3, writable: true }),
        async mutate() {
          calls += 1
          // The reset landed; only its acknowledgement was lost.
          persisted = true
          throw new Error('timeout')
        },
      }),
      describe: () => ({
        getSnapshot: () => ({
          status: 'ready',
          error: null,
          view: { writable: true, hasDocument: true, namespaces: [rowView(!persisted)] },
        }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
        load: async () => {
          persisted = true
        },
      }),
    }
    const initial = mirrorOf([rowView(true)])
    let tree = renderPage(initial, forms)
    click(tree, t('formReset'))
    await flush()
    tree = renderPage(initial, forms)
    expect(textOf(tree)).toContain('timeout')
    expect(button(tree, t('retry'))).toBeDefined()
    click(tree, t('retry'))
    await flush()
    tree = renderPage(initial, forms)
    expect(textOf(tree)).toContain(t('resetRecoveredDone'))
    expect(calls).toBe(1)
  })

  it('keeps a persisted reset unconfirmed when its re-read fails and retries without writing', async () => {
    let calls = 0
    let error: string | null = null
    // The reset landed; only its acknowledgement was lost, and every refresh fails.
    const staleRow = namespaceView({
      user: { count: 7 },
      value: { ...VALUE, count: 7 },
    })
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision: 3, writable: true }),
        async mutate() {
          calls += 1
          throw new Error('timeout')
        },
      }),
      describe: () => ({
        getSnapshot: () => ({
          status: 'ready',
          error,
          view: { writable: true, hasDocument: true, namespaces: [staleRow] },
        }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
        load: async () => {
          error = 'refresh failed'
        },
      }),
    }
    const initial = mirrorOf([staleRow])
    let tree = renderPage(initial, forms)
    click(tree, t('formReset'))
    await flush()
    tree = renderPage(initial, forms)
    expect(button(tree, t('retry'))).toBeDefined()
    click(tree, t('retry'))
    await flush()
    tree = renderPage(initial, forms)
    expect(textOf(tree)).toContain(t('resetRecoveredUnconfirmed'))
    expect(textOf(tree)).not.toContain(t('resetRecoveredPending'))
    expect(button(tree, t('retry'))).toBeDefined()
    click(tree, t('retry'))
    await flush()
    expect(calls).toBe(1)
  })

  it('keeps a lost reset unconfirmed when its targeted field became an expression', async () => {
    let calls = 0
    let current = namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } })
    const targetedExpression = namespaceView({
      user: { count: { __jsExpr: 'loadSettings()' } },
      // The effective layer still reads 3, the inherited count: only the kind changed.
      value: { ...VALUE, count: 3 },
    })
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision: 3, writable: true }),
        async mutate() {
          calls += 1
          throw new Error('timeout')
        },
      }),
      describe: () => ({
        getSnapshot: () => ({
          status: 'ready',
          error: null,
          view: { writable: true, hasDocument: true, namespaces: [current] },
        }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
        load: async () => {
          // Another writer replaced the only targeted scalar with an expression.
          current = targetedExpression
        },
      }),
    }
    const initial = mirrorOf([namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } })])
    let tree = renderPage(initial, forms)
    click(tree, t('formReset'))
    await flush()
    tree = renderPage(initial, forms)
    click(tree, t('retry'))
    await flush()
    tree = renderPage(initial, forms)
    expect(textOf(tree)).toContain(t('resetRecoveredUnconfirmed'))
    expect(textOf(tree)).not.toContain(t('resetRecoveredPending'))
    expect(textOf(tree)).not.toContain(t('resetRecoveredDone'))
    expect(button(tree, t('retry'))).toBeDefined()
    expect(button(tree, t('retry'))?.props.disabled).toBe(false)
    click(tree, t('retry'))
    await flush()
    expect(calls).toBe(1)
  })

  it('keeps a lost reset unconfirmed when its targeted field became schema-disabled', async () => {
    let calls = 0
    let current = namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } })
    const disabledCount = {
      ...SCHEMA,
      refs: {
        ...SCHEMA.refs,
        '12': { ...SCHEMA.refs['12'], meta: { ...SCHEMA.refs['12'].meta, disabled: true } },
      },
    }
    const disabledRow = namespaceView({
      schema: disabledCount,
      user: undefined,
      // The disabled field reads the inherited count; only its editability changed.
      value: { ...VALUE, count: 3 },
    })
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision: 3, writable: true }),
        async mutate() {
          calls += 1
          throw new Error('timeout')
        },
      }),
      describe: () => ({
        getSnapshot: () => ({
          status: 'ready',
          error: null,
          view: { writable: true, hasDocument: true, namespaces: [current] },
        }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
        load: async () => {
          // Another writer's schema update disabled the only targeted scalar.
          current = disabledRow
        },
      }),
    }
    const initial = mirrorOf([namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } })])
    let tree = renderPage(initial, forms)
    click(tree, t('formReset'))
    await flush()
    tree = renderPage(initial, forms)
    click(tree, t('retry'))
    await flush()
    tree = renderPage(initial, forms)
    expect(textOf(tree)).toContain(t('resetRecoveredUnconfirmed'))
    expect(textOf(tree)).not.toContain(t('resetRecoveredPending'))
    expect(textOf(tree)).not.toContain(t('resetRecoveredDone'))
    expect(button(tree, t('retry'))).toBeDefined()
    expect(button(tree, t('retry'))?.props.disabled).toBe(false)
    click(tree, t('retry'))
    await flush()
    expect(calls).toBe(1)
  })

  it('keeps a lost reset retry when the row moves to the profile-file group', async () => {
    let calls = 0
    let reads = 0
    const explicit = namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } })
    // Every remaining field is read-only, so the row leaves the live list.
    const moved = fileNamespace({ ns: 'dsh-studio-worktrees' })
    let current = explicit
    const forms: ConfigFormsLike = {
      get: () => ({
        getSnapshot: () => ({ revision: 3, writable: true }),
        async mutate() {
          calls += 1
          throw new Error('timeout')
        },
      }),
      describe: () => ({
        getSnapshot: () => ({
          status: 'ready',
          error: null,
          view: { writable: true, hasDocument: true, namespaces: [current] },
        }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
        load: async () => {
          reads += 1
          current = moved
        },
      }),
    }
    let tree = renderPage(mirrorOf([explicit]), forms)
    click(tree, t('formReset'))
    await flush()
    // The displayed mirror advances: the row is now a profile-file row.
    tree = renderPage(mirrorOf([moved]), forms)
    expect(textOf(tree)).toContain(t('formResetUnconfirmed', { message: 'timeout' }))
    expect(button(tree, t('retry'))).toBeDefined()
    expect(button(tree, t('retry'))?.props.disabled).toBe(false)
    click(tree, t('retry'))
    await flush()
    tree = renderPage(mirrorOf([moved]), forms)
    expect(textOf(tree)).toContain(t('resetRecoveredUnconfirmed'))
    expect(button(tree, t('retry'))).toBeDefined()
    expect(button(tree, t('retry'))?.props.disabled).toBe(false)
    expect(reads).toBeGreaterThan(1)
    expect(calls).toBe(1)
  })

  it('clears the saved status when a new edit begins', async () => {
    const forms = fakeForms(async () => true)
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    setInput(tree, countId, '7')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    blurInput(tree, countId, '7')
    await flush()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).toContain(t('formSaved'))
    setInput(tree, countId, '8')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).not.toContain(t('formSaved'))
  })

  it('clears a refused edit retry when the value returns to the stored one', async () => {
    let attempts = 0
    const forms = fakeForms(async () => {
      attempts += 1
      return false
    })
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    const refused = walk(tree).find((el) => el.type === 'Checkbox')
    if (refused === undefined) throw new Error('checkbox missing')
    ;(refused.props.onChange as (next: boolean) => void)(false)
    await flush()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).toContain(t('formRefused'))
    expect(button(tree, t('retry'))).toBeDefined()
    const reverted = walk(tree).find((el) => el.type === 'Checkbox')
    if (reverted === undefined) throw new Error('checkbox missing')
    ;(reverted.props.onChange as (next: boolean) => void)(true)
    await flush()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).not.toContain(t('formRefused'))
    expect(button(tree, t('retry'))).toBeUndefined()
    expect(attempts).toBe(1)
  })
})

describe('row card states', () => {
  it('renders the inherited hint and the explicit-default label', () => {
    const row = settingsRow({ user: { count: 3 } })
    expect(row.model.fields.find((field) => field.label === 'Count')?.explicitDefault).toBe(true)
    const text = textOf(renderCard(row))
    expect(text).toContain(t('formInheritedHint', { value: 3 }))
    expect(text).toContain(t('formExplicitDefault'))
  })

  it('renders the expression and unsupported reasons in the one card hint', () => {
    const text = textOf(
      renderCard(
        settingsRow({
          user: { name: { __jsExpr: 'process.env.DSH_NAME' } },
          value: { ...VALUE, name: 'resolved' },
        }),
      ),
    )
    expect(text).toContain(t('formExpressions', { count: 1 }))
    expect(text).toContain(t('formUnsupported', { count: 4 }))
    expect(text).toContain(t('formReasonExpression'))
    expect(text).toContain(t('formReasonArray'))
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

  it('disables reset when no explicit editable value exists and enables it after one', () => {
    expect(button(renderCard(settingsRow()), t('formReset'))?.props.disabled).toBe(true)
    const explicit = settingsRow({ user: { count: 7 }, value: { ...VALUE, count: 7 } })
    expect(button(renderCard(explicit), t('formReset'))?.props.disabled).toBe(false)
  })

  it('renders a row-level notice with the right role', () => {
    const notice = { tone: 'error' as const, text: 'refused' }
    const tree = renderCard(settingsRow(), { notice })
    const status = walk(tree).find((el) => el.type === 'p' && el.props.role === 'alert')
    expect(status?.props.children).toBeDefined()
    expect(textOf(tree)).toContain('refused')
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
      onStage: () => undefined,
      onCommit: () => undefined,
    })
    expect(textOf(tree)).toContain(t('formReasonArray'))
  })

  it('renders a schema-disabled scalar and group read-only without a fieldset', () => {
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
      'dsh-setup-dsh-studio-worktrees-count',
      'dsh-setup-dsh-studio-worktrees-group/limit',
    ]) {
      expect(inputById(tree, id)?.props.disabled).toBe(true)
    }
    expect(textOf(tree)).toContain(t('formDisabled'))
    expect(walk(tree).some((el) => el.type === 'fieldset')).toBe(false)
    expect(walk(tree).some((el) => el.props.role === 'group')).toBe(true)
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
      onStage: () => undefined,
      onCommit: (_key, value) => {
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

  it('shows the root-expression hint for a row with no editable field', () => {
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

  it('states the effective-value limit in the reset note', () => {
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
