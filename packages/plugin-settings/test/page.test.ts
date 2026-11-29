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
  outcomeNotice,
  RowForm,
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

  it('shows the mirror error and cannot export before a successful read', () => {
    const tree = renderPage({ status: 'idle', error: 'offline' }, noopForms)
    expect(textOf(tree)).toContain(t('error', { message: 'offline' }))
    expect(button(tree, t('exportButton'))?.props.disabled).toBe(true)
    expect(
      button(renderPage({ status: 'loading', error: null }, noopForms), t('exportButton'))?.props
        .disabled,
    ).toBe(true)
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
    expect(button(tree, t('exportButton'))?.props.disabled).toBe(false)
    const file = walk(tree).find((el) => el.type === 'input' && el.props.type === 'file')
    expect(file?.props.disabled).toBe(true)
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

  it('saves the revision captured when editing began, not the latest render', async () => {
    const revisions: number[] = []
    const forms = fakeForms(async (_ops, revision) => {
      revisions.push(revision ?? -1)
      return false
    }, 9)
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
    // Another writer advances the mirror while the draft is open.
    tree = renderPage(mirrorOf([namespaceView({ revision: 4 })]), forms)
    click(tree, t('formSave'))
    await flush()
    expect(revisions).toEqual([3])
    tree = renderPage(mirrorOf([namespaceView({ revision: 4 })]), forms)
    expect(textOf(tree)).toContain(t('formConflict'))
    expect(
      walk(tree).find(
        (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
      )?.props.value,
    ).toBe('7')
  })

  it('disables the submitted row while its save is pending', async () => {
    let release: ((accepted: boolean) => void) | undefined
    const forms = fakeForms(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve
        }),
    )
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
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(
      walk(tree).find(
        (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
      )?.props.disabled,
    ).toBe(true)
    release?.(true)
    await flush()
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
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(initial, forms)
    const name = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-name',
    )
    if (name === undefined) throw new Error('name input missing')
    ;(name.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'mine' },
    })
    tree = renderPage(updated, forms)
    click(tree, t('formReset'))
    await flush()
    tree = renderPage(updated, forms)
    expect(expected).toEqual([3])
    expect(textOf(tree)).toContain(t('formResetConflict'))
    expect(
      walk(tree).find(
        (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
      )?.props.value,
    ).toBe('9')
    expect(
      walk(tree).find(
        (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-name',
      )?.props.value,
    ).toBe('mine')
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
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(initial, forms)
    const name = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-name',
    )
    if (name === undefined) throw new Error('name input missing')
    ;(name.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'draft' },
    })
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
    expect(
      walk(tree).find(
        (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-name',
      )?.props.value,
    ).toBe('dsh')
    // A fresh edit starts from the confirmed revision and saves successfully.
    const fresh = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-name',
    )
    if (fresh === undefined) throw new Error('name input missing')
    ;(fresh.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'fresh' },
    })
    tree = renderPage(refreshed, forms)
    click(tree, t('formSave'))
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
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(initial, forms)
    const name = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-name',
    )
    if (name === undefined) throw new Error('name input missing')
    ;(name.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'draft' },
    })
    tree = renderPage(initial, forms)
    click(tree, t('formReset'))
    // The explicit default already equals its inherited value; the reset
    // succeeds without advancing revision 3.
    releaseReset?.(true)
    await flush()
    tree = renderPage(initial, forms)
    expect(
      walk(tree).find(
        (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-name',
      )?.props.value,
    ).toBe('dsh')
    const fresh = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-name',
    )
    if (fresh === undefined) throw new Error('name input missing')
    ;(fresh.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'fresh' },
    })
    tree = renderPage(initial, forms)
    click(tree, t('formSave'))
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
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(initial, forms)
    const name = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-name',
    )
    if (name === undefined) throw new Error('name input missing')
    ;(name.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'draft' },
    })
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
    expect(
      walk(tree).find(
        (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-name',
      )?.props.value,
    ).toBe('external')
    const fresh = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-name',
    )
    if (fresh === undefined) throw new Error('name input missing')
    ;(fresh.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'fresh' },
    })
    tree = renderPage(updated, forms)
    click(tree, t('formSave'))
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
    // The mirror now reports the revision the Host confirmed.
    tree = renderPage(mirrorOf([namespaceView({ revision: 4 })]), forms)
    const next = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
    )
    if (next === undefined) throw new Error('count input missing')
    ;(next.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '9' },
    })
    tree = renderPage(mirrorOf([namespaceView({ revision: 4 })]), forms)
    click(tree, t('formSave'))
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
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(initial, forms)
    const count = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
    )
    if (count === undefined) throw new Error('count input missing')
    ;(count.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '7' },
    })
    tree = renderPage(initial, forms)
    const reverted = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
    )
    if (reverted === undefined) throw new Error('count input missing')
    ;(reverted.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '3' },
    })
    tree = renderPage(initial, forms)
    expect(button(tree, t('formDiscard'))?.props.disabled).toBe(true)
    // The mirror advances; a fresh edit must capture revision 4, not 3.
    const advanced = mirrorOf([namespaceView({ revision: 4, user: { count: 3 } })])
    tree = renderPage(advanced, forms)
    const name = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-name',
    )
    if (name === undefined) throw new Error('name input missing')
    ;(name.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'fresh' },
    })
    tree = renderPage(advanced, forms)
    click(tree, t('formSave'))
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
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(snapshot, forms)
    const points = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-points',
    )
    if (points === undefined) throw new Error('points input missing')
    ;(points.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '7' },
    })
    tree = renderPage(snapshot, forms)
    const cleared = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-points',
    )
    if (cleared === undefined) throw new Error('points input missing')
    ;(cleared.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '' },
    })
    tree = renderPage(snapshot, forms)
    expect(button(tree, t('formDiscard'))?.props.disabled).toBe(true)
    // A sibling edit after the mirror advances must capture revision 4.
    const advanced = mirrorOf([
      namespaceView({ schema, revision: 4, base: {}, user: undefined, value: {}, secrets: [] }),
    ])
    tree = renderPage(advanced, forms)
    const label = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-label',
    )
    if (label === undefined) throw new Error('label input missing')
    ;(label.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'fresh' },
    })
    tree = renderPage(advanced, forms)
    click(tree, t('formSave'))
    await flush()
    expect(expected).toEqual([4])
  })

  it('keeps validation when clearing a number that has an effective value', async () => {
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
    let tree = renderPage(
      snapshot,
      fakeForms(async () => true),
    )
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(
      snapshot,
      fakeForms(async () => true),
    )
    const points = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-points',
    )
    if (points === undefined) throw new Error('points input missing')
    ;(points.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '' },
    })
    tree = renderPage(
      snapshot,
      fakeForms(async () => true),
    )
    expect(textOf(tree)).toContain(t('formInvalidNumber'))
    expect(button(tree, t('formSave'))?.props.disabled).toBe(true)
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
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(initial, forms)
    const points = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-points',
    )
    if (points === undefined) throw new Error('points input missing')
    ;(points.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '' },
    })
    tree = renderPage(initial, forms)
    const label = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-label',
    )
    if (label === undefined) throw new Error('label input missing')
    ;(label.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'fresh' },
    })
    // The mirror refreshes with the number absent at revision 4.
    const refreshed = mirrorOf([
      namespaceView({ schema, revision: 4, base: {}, user: undefined, value: {}, secrets: [] }),
    ])
    tree = renderPage(refreshed, forms)
    expect(button(tree, t('formSave'))?.props.disabled).toBe(false)
    click(tree, t('formSave'))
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
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(snapshot, forms)
    const note = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-note',
    )
    if (note === undefined) throw new Error('note input missing')
    expect(note.props.value).toBe('')
    ;(note.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'team' },
    })
    tree = renderPage(snapshot, forms)
    click(tree, t('formSave'))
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
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(snapshot, forms)
    const select = walk(tree).find((el) => el.type === 'select')
    if (select === undefined) throw new Error('choice select missing')
    expect(select.props.value).toBe('')
    const placeholder = walk(tree).find((el) => el.type === 'option' && el.props.value === '')
    expect(placeholder).toBeDefined()
    ;(select.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '0' },
    })
    tree = renderPage(snapshot, forms)
    click(tree, t('formSave'))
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
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(snapshot, forms)
    const count = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
    )
    if (count === undefined) throw new Error('count input missing')
    ;(count.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '9' },
    })
    tree = renderPage(snapshot, forms)
    click(tree, t('formSave'))
    await flush()
    tree = renderPage(snapshot, forms)
    expect(textOf(tree)).toContain('connection lost')
    expect(
      walk(tree).find(
        (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
      )?.props.value,
    ).toBe('9')
  })

  it('keeps a dirty draft after an unconfirmed reset', async () => {
    const forms = fakeForms(async () => {
      throw new Error('connection lost')
    })
    const snapshot = mirrorOf([
      namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } }),
    ])
    let tree = renderPage(snapshot, forms)
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(snapshot, forms)
    const count = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
    )
    if (count === undefined) throw new Error('count input missing')
    ;(count.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '9' },
    })
    tree = renderPage(snapshot, forms)
    click(tree, t('formReset'))
    await flush()
    tree = renderPage(snapshot, forms)
    expect(textOf(tree)).toContain('connection lost')
    expect(
      walk(tree).find(
        (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
      )?.props.value,
    ).toBe('9')
  })

  it('discards all drafts after a confirmed reset and keeps refused ones', async () => {
    const initial = mirrorOf([namespaceView({ user: { count: 7 }, value: { ...VALUE, count: 7 } })])
    const refreshed = mirrorOf([namespaceView()])
    let tree = renderPage(
      initial,
      fakeForms(async () => true),
    )
    const rowButton = walk(tree).find((el) => el.type === 'button')
    if (rowButton === undefined) throw new Error('row button missing')
    ;(rowButton.props.onClick as () => void)()
    tree = renderPage(
      initial,
      fakeForms(async () => true),
    )
    const count = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
    )
    if (count === undefined) throw new Error('count input missing')
    ;(count.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '9' },
    })
    const name = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-name',
    )
    if (name === undefined) throw new Error('name input missing')
    ;(name.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'draft' },
    })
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
    const input = (id: string): unknown =>
      walk(tree).find((el) => el.type === 'Input' && el.props.id === id)?.props.value
    expect(input('dsh-setup-dsh-setup-worktrees-count')).toBe('3')
    // The confirmed reset discards the sibling draft too.
    expect(input('dsh-setup-dsh-setup-worktrees-name')).toBe('dsh')

    tree = renderPage(
      initial,
      fakeForms(async () => false),
    )
    const refused = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
    )
    if (refused === undefined) throw new Error('count input missing')
    ;(refused.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '9' },
    })
    const sibling = walk(tree).find(
      (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-name',
    )
    if (sibling === undefined) throw new Error('name input missing')
    ;(sibling.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'draft' },
    })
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
    expect(
      walk(tree).find(
        (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-count',
      )?.props.value,
    ).toBe('9')
    expect(
      walk(tree).find(
        (el) => el.type === 'Input' && el.props.id === 'dsh-setup-dsh-setup-worktrees-name',
      )?.props.value,
    ).toBe('draft')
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
    expect(button(tree, t('formSave'))).toBeUndefined()
    click(tree, t('exportButton'))
    tree = renderPage(snapshot, noopForms)
    expect(textOf(tree)).toContain(t('exportDone', { count: 1 }))
  })

  it('rejects an import into a hidden root-secret namespace instead of calling it missing', async () => {
    const schema = {
      uid: 5_000,
      refs: {
        '5000': { type: 'object', meta: { role: 'secret' }, dict: { count: 12 } },
        '12': { type: 'number', meta: { default: 3, min: 0, max: 10 } },
      },
    }
    const snapshot = mirrorOf([
      namespaceView(),
      namespaceView({
        ns: 'dsh-setup-secret',
        schema,
        secrets: [{ path: [], set: true }],
        user: undefined,
        value: { count: 3 },
        base: { count: 3 },
      }),
    ])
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
    expect(textOf(tree)).not.toContain('dsh-setup-secret')
    const file = {
      text: async () =>
        JSON.stringify({ version: 1, settings: { 'dsh-setup-secret': { count: 7 } } }),
    }
    const input = walk(tree).find((el) => el.type === 'input' && el.props.type === 'file')
    if (input === undefined) throw new Error('file input missing')
    ;(input.props.onChange as (event: { target: { files: unknown[]; value: string } }) => void)({
      target: { files: [file], value: 'selected' },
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
    const file = {
      text: () =>
        new Promise<string>((resolve) => {
          releaseFile = resolve
        }),
    }
    const input = walk(tree).find((el) => el.type === 'input' && el.props.type === 'file')
    if (input === undefined) throw new Error('file input missing')
    ;(input.props.onChange as (event: { target: { files: unknown[]; value: string } }) => void)({
      target: { files: [file], value: 'selected' },
    })
    tree = renderPage(initial, forms)
    const pendingInput = walk(tree).find((el) => el.type === 'input' && el.props.type === 'file')
    expect(pendingInput?.props.disabled).toBe(true)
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
    const file = {
      text: async () =>
        JSON.stringify({ version: 1, settings: { 'dsh-setup-worktrees': { count: 7 } } }),
    }
    const input = walk(tree).find((el) => el.type === 'input' && el.props.type === 'file')
    if (input === undefined) throw new Error('file input missing')
    ;(input.props.onChange as (event: { target: { files: unknown[]; value: string } }) => void)({
      target: { files: [file], value: 'selected' },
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
    const file = {
      text: async () =>
        JSON.stringify({ version: 1, settings: { 'dsh-setup-worktrees': { count: 7 } } }),
    }
    const input = walk(tree).find((el) => el.type === 'input' && el.props.type === 'file')
    if (input === undefined) throw new Error('file input missing')
    ;(input.props.onChange as (event: { target: { files: unknown[]; value: string } }) => void)({
      target: { files: [file], value: 'selected' },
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
    const file = {
      text: async () =>
        JSON.stringify({ version: 1, settings: { 'dsh-setup-worktrees': { count: 7 } } }),
    }
    const input = walk(tree).find((el) => el.type === 'input' && el.props.type === 'file')
    if (input === undefined) throw new Error('file input missing')
    ;(input.props.onChange as (event: { target: { files: unknown[]; value: string } }) => void)({
      target: { files: [file], value: 'selected' },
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
    const input = walk(tree).find((el) => el.type === 'input' && el.props.type === 'file')
    if (input === undefined) throw new Error('file input missing')
    const change = input.props.onChange as (event: {
      target: { files: unknown[]; value: string }
    }) => void
    change({
      target: {
        files: [
          {
            text: async () =>
              JSON.stringify({ version: 1, settings: { 'dsh-setup-worktrees': { count: 7 } } }),
          },
        ],
        value: 'selected',
      },
    })
    await flush()
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    expect(textOf(tree)).toContain(t('importApplied'))
    expect(writes).toEqual([1])

    const again = walk(tree).find((el) => el.type === 'input' && el.props.type === 'file')
    if (again === undefined) throw new Error('file input missing')
    ;(again.props.onChange as typeof change)({
      target: {
        files: [
          {
            text: async () => {
              throw new Error('denied')
            },
          },
        ],
        value: 'selected',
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
    const rowButton = (tree: unknown, name: string): (() => void) | undefined => {
      const target = walk(tree).find(
        (el) => el.type === 'button' && el.props['aria-label'] === t('rowLabel', { name }),
      )
      return target?.props.onClick as (() => void) | undefined
    }
    const countInput = (tree: unknown, id: string): El | undefined =>
      walk(tree).find((el) => el.type === 'Input' && el.props.id === id)
    let tree = renderPage(snapshot, forms)
    rowButton(tree, 'Worktrees')?.()
    tree = renderPage(snapshot, forms)
    const worktreeCount = countInput(tree, 'dsh-setup-dsh-setup-worktrees-count')
    if (worktreeCount === undefined) throw new Error('worktrees count input missing')
    ;(worktreeCount.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '9' },
    })
    tree = renderPage(snapshot, forms)
    rowButton(tree, 'Workflows')?.()
    tree = renderPage(snapshot, forms)
    const workflowCount = countInput(tree, 'dsh-setup-dsh-setup-workflows-count')
    if (workflowCount === undefined) throw new Error('workflows count input missing')
    ;(workflowCount.props.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '9' },
    })
    tree = renderPage(snapshot, forms)
    rowButton(tree, 'Worktrees')?.()
    tree = renderPage(snapshot, forms)
    const file = {
      text: async () =>
        JSON.stringify({
          version: 1,
          settings: {
            'dsh-setup-workflows': { unknown: 1 },
            'dsh-setup-worktrees': { count: 7 },
          },
        }),
    }
    const input = walk(tree).find((el) => el.type === 'input' && el.props.type === 'file')
    if (input === undefined) throw new Error('file input missing')
    ;(input.props.onChange as (event: { target: { files: unknown[]; value: string } }) => void)({
      target: { files: [file], value: 'selected' },
    })
    await flush()
    tree = renderPage(snapshot, forms)
    expect(countInput(tree, 'dsh-setup-dsh-setup-worktrees-count')?.props.value).toBe('9')
    tree = renderPage(snapshot, forms)
    rowButton(tree, 'Workflows')?.()
    tree = renderPage(snapshot, forms)
    expect(countInput(tree, 'dsh-setup-dsh-setup-workflows-count')?.props.value).toBe('9')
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
    const input = walk(tree).find((el) => el.type === 'input' && el.props.type === 'file')
    if (input === undefined) throw new Error('file input missing')
    const change = input.props.onChange as (event: {
      target: { files: unknown[]; value: string }
    }) => void
    const first = { target: { files: [file], value: 'selected' } }
    change(first)
    await flush()
    expect(first.target.value).toBe('')
    tree = renderPage(mirrorOf([namespaceView()]), forms)
    const again = walk(tree).find((el) => el.type === 'input' && el.props.type === 'file')
    if (again === undefined) throw new Error('file input missing')
    const second = { target: { files: [file], value: 'selected' } }
    ;(again.props.onChange as typeof change)(second)
    await flush()
    expect(writes).toEqual([1, 1])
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

  it('shows a configured marker for a secret inside a read-only container', () => {
    const row = settingsRow({
      user: { count: 7 },
      value: { ...VALUE, count: 7 },
      secrets: [{ path: ['list', '0', 'token'], set: true }],
    })
    const text = textOf(renderRow(row))
    expect(text).toContain(t('formNestedSecrets'))
    expect(text).toContain('list.0.token')
    expect(text).toContain(t('formSecretConfigured'))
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

  it('guards enabled save and reset actions when the profile turns read-only', () => {
    const row = settingsRow({ user: { count: 7 }, value: { ...VALUE, count: 7 } })
    const writable = renderRow(row, { draft: { count: 9 } })
    expect(button(writable, t('formSave'))?.props.disabled).toBe(false)
    expect(button(writable, t('formReset'))?.props.disabled).toBe(false)
    const readOnly = renderRow(row, { draft: { count: 9 }, readOnly: true })
    expect(button(readOnly, t('formSave'))?.props.disabled).toBe(true)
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
    const tree = renderRow(row)
    for (const id of [
      'dsh-setup-dsh-setup-worktrees-count',
      'dsh-setup-dsh-setup-worktrees-group/limit',
    ]) {
      const input = walk(tree).find((el) => el.type === 'Input' && el.props.id === id)
      expect(input?.props.disabled).toBe(true)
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
    const tree = renderRow(
      settingsRow({ user: { __jsExpr: 'loadSettings()' }, value: { ...VALUE }, secrets: [] }),
    )
    expect(textOf(tree)).toContain(t('formExpressions', { count: 1 }))
    expect(
      walk(tree).find(
        (el) =>
          el.type === 'Input' && typeof el.props.id === 'string' && el.props.id.endsWith('-count'),
      ),
    ).toBeUndefined()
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
    const row = textOf(renderRow(settingsRow({ secrets: [] })))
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
