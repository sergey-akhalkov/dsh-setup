import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const packageDir = fileURLToPath(new URL('..', import.meta.url))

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
import type { MirrorSnapshot, SettingsRow } from '../src/client/model.ts'
import {
  FieldControl,
  FileOnlyNote,
  type FormNotice,
  ImportReport,
  RowForm,
  SettingsPage,
} from '../src/client/page.tsx'
import { exportDocument } from '../src/client/portable.ts'
import { mirrorOf, namespaceView, settingsRow, settingsViewOf, VALUE } from './fixtures.ts'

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
): ConfigFormsLike {
  return {
    get: () => ({
      getSnapshot: () => ({ revision, writable: true }),
      mutate: (ops, expected) => mutate(ops, expected),
    }),
    describe: () => ({
      getSnapshot: () => ({ status: 'ready', error: null }),
      subscribe: () => () => undefined,
      ensure: async () => undefined,
    }),
  }
}

function renderPage(snapshot: MirrorSnapshot, forms: ConfigFormsLike): unknown {
  hooks.cursor = 0
  return SettingsPage({ t, configForms: forms, useSettings: (select) => select(snapshot) })
}

function renderRow(row: SettingsRow, extra: Partial<Parameters<typeof RowForm>[0]> = {}): unknown {
  hooks.cursor = 0
  return RowForm({
    t,
    row,
    draft: {},
    busy: false,
    readOnly: false,
    onEdit: () => undefined,
    onDiscard: () => undefined,
    onSave: () => undefined,
    onReset: () => undefined,
    ...extra,
  })
}

const noopForms = fakeForms(async () => true)
async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('settings page states', () => {
  it('lists setup rows with the display name, row id, and an explicit marker', () => {
    const row = settingsRow({ user: { count: 7 }, value: { ...VALUE, count: 7 } })
    const tree = renderPage(
      mirrorOf([namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } })]),
      noopForms,
    )
    const text = textOf(tree)
    expect(text).toContain('Worktrees')
    expect(text).toContain('dsh-setup-worktrees')
    expect(text).toContain(t('explicit'))
    expect(row.model.hasExplicit).toBe(true)
  })

  it('shows the loading state', () => {
    const tree = renderPage({ status: 'loading', error: null }, noopForms)
    expect(textOf(tree)).toContain(t('loading'))
  })

  it('shows the mirror error and keeps the export available', () => {
    const tree = renderPage({ status: 'idle', error: 'offline' }, noopForms)
    expect(textOf(tree)).toContain(t('error', { message: 'offline' }))
    expect(button(tree, t('exportButton'))).toBeDefined()
  })

  it('shows the empty state when no setup row exposes a live setting', () => {
    const tree = renderPage(mirrorOf([]), noopForms)
    expect(textOf(tree)).toContain(t('listEmpty'))
  })

  it('filters rows by the search text', () => {
    let tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    const search = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-search',
    )
    if (search === undefined) throw new Error('search input missing')
    ;(search.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'zzz' },
    })
    tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    expect(textOf(tree)).toContain(t('noMatch'))
  })

  it('disables save, reset, and import while keeping export enabled when read-only', () => {
    let tree = renderPage(mirrorOf([namespaceView()], false), noopForms)
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(mirrorOf([namespaceView()], false), noopForms)
    expect(textOf(tree)).toContain(t('readOnly'))
    expect(button(tree, t('formSave'))?.props.disabled).toBe(true)
    expect(button(tree, t('formReset'))?.props.disabled).toBe(true)
    expect(button(tree, t('exportButton'))?.props.disabled).toBeUndefined()
    const file = walk(tree).find((el) => el.type === 'input' && el.props.type === 'file')
    expect(file?.props.disabled).toBe(true)
  })

  it('reports an empty export state when no value exists', () => {
    let tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    click(tree, t('exportButton'))
    tree = renderPage(mirrorOf([namespaceView()]), noopForms)
    expect(textOf(tree)).toContain(t('exportEmpty'))
  })

  it('reports the excluded count after an export with one expression', () => {
    const view = mirrorOf([
      namespaceView({
        user: { name: { __jsExpr: 'process.env.DSH_NAME' }, count: 7 },
        value: { ...VALUE, count: 7 },
      }),
    ])
    let tree = renderPage(view, noopForms)
    expect(
      exportDocument(
        settingsViewOf([
          settingsRow({
            user: { name: { __jsExpr: 'x' }, count: 7 },
            value: { ...VALUE, count: 7 },
          }),
        ]),
      ),
    ).toMatchObject({ excluded: 1 })
    click(tree, t('exportButton'))
    tree = renderPage(view, noopForms)
    expect(textOf(tree)).toContain(t('exportDone', { count: 1 }))
  })

  it('saves the staged value and reports success', async () => {
    let tree = renderPage(
      mirrorOf([namespaceView()]),
      fakeForms(async () => true),
    )
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(
      mirrorOf([namespaceView()]),
      fakeForms(async () => true),
    )
    const count = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
    )
    if (count === undefined) throw new Error('count input missing')
    ;(count.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '7' },
    })
    tree = renderPage(
      mirrorOf([namespaceView()]),
      fakeForms(async () => true),
    )
    click(tree, t('formSave'))
    await flush()
    tree = renderPage(
      mirrorOf([namespaceView()]),
      fakeForms(async () => true),
    )
    expect(textOf(tree)).toContain(t('formSaved'))
  })

  it('keeps the draft and reports a conflict when the revision advanced', async () => {
    const forms = fakeForms(async () => false, 9)
    let tree = renderPage(mirrorOf([namespaceView()]), forms)
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    const count = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
    )
    if (count === undefined) throw new Error('count input missing')
    ;(count.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '7' },
    })
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    click(tree, t('formSave'))
    await flush()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).toContain(t('formConflict'))
    expect(
      walk(tree).find(
        (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
      )?.props.value,
    ).toBe('7')
  })
})

describe('row form states', () => {
  it('renders the value-reset note and the explicit-default label', () => {
    const row = settingsRow({ user: { count: 3 } })
    expect(row.model.fields.find((field) => field.label === 'Count')?.explicitDefault).toBe(true)
    const tree = renderRow(row)
    const text = textOf(tree)
    expect(text).toContain(t('formResetNote'))
    expect(text).toContain(t('formResetDefaultNote'))
    expect(text).toContain(t('formExplicitDefault'))
  })

  it('renders the unsupported and expression notices with their counts', () => {
    const tree = renderRow(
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

  it('shows only whether a secret is configured', () => {
    const tree = renderRow(settingsRow())
    const text = textOf(tree)
    expect(text).toContain(t('formSecretConfigured'))
    expect(text).toContain(t('formSecretHint'))
    expect(text).not.toContain('hunter2')
  })

  it('disables reset when no explicit editable value exists and enables it after one', () => {
    expect(button(renderRow(settingsRow()), t('formReset'))?.props.disabled).toBe(true)
    const explicit = settingsRow({ user: { count: 7 }, value: { ...VALUE, count: 7 } })
    expect(button(renderRow(explicit), t('formReset'))?.props.disabled).toBe(false)
  })

  it('renders a row-level notice with the right role', () => {
    const notice: FormNotice = { tone: 'error', text: 'refused' }
    const tree = renderRow(settingsRow(), { notice })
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
})

describe('file-only note', () => {
  const phrases = [
    'question timeout',
    'Hindsight',
    'checkpoint enable',
    'watchdog',
    'checkpointApplicability',
    'verify commands',
    'sweep time',
    'MCP server',
    'observability',
  ]

  it('names every profile-file category', () => {
    const text = textOf(FileOnlyNote({ t }))
    for (const phrase of phrases) {
      expect(text.toLowerCase()).toContain(phrase.toLowerCase())
    }
  })

  it('documents the same categories in DETAIL.md', () => {
    const docs = readFileSync(join(packageDir, 'docs', 'DETAIL.md'), 'utf8')
    for (const phrase of phrases) {
      expect(docs.toLowerCase()).toContain(phrase.toLowerCase())
    }
  })
})

describe('import report', () => {
  it('renders every per-row status and the document refusal', () => {
    const text = textOf(
      ImportReport({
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
      }),
    )
    for (const label of [
      'applied',
      'unchanged',
      'missing',
      'rejected',
      'unconfirmed',
      'conflict',
    ]) {
      expect(text).toContain(label)
    }
    expect(
      textOf(ImportReport({ t, state: { ok: true, value: { ok: false, reason: 'bad version' } } })),
    ).toContain(t('importInvalid', { reason: 'bad version' }))
  })
})
