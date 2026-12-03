import { describe, expect, it } from 'vitest'
import {
  buildFormModel,
  displayName,
  type FieldModel,
  getPath,
  hasPath,
  matchesQuery,
  pathKey,
  resetPaths,
  sameScalar,
  settingsView,
} from '../src/client/model.ts'
import {
  BASE,
  mirrorOf,
  namespaceView,
  SCHEMA,
  settingsRow,
  settingsViewOf,
  VALUE,
} from './fixtures.ts'

/** Find one field by dotted path. */
function field(rowPath: string) {
  const row = settingsRow()
  const found = row.model.fields.find((candidate) => pathKey(candidate.path) === rowPath)
  if (found === undefined) throw new Error(`field ${rowPath} missing`)
  return found
}

describe('form model', () => {
  it('renders boolean, bounded number, string, enum choice, and one nested group', () => {
    const row = settingsRow()
    expect(field('flag')).toMatchObject({ kind: 'boolean', value: true })
    expect(field('count')).toMatchObject({ kind: 'number', min: 0, max: 10, step: 1, value: 3 })
    expect(field('name')).toMatchObject({ kind: 'string', value: 'dsh' })
    expect(field('mode')).toMatchObject({
      kind: 'choice',
      choices: ['managed', 'all', 'off'],
      value: 'managed',
    })
    const group = field('group')
    expect(group.kind).toBe('group')
    expect(group.children?.map((child) => pathKey(child.path))).toEqual([
      'group/limit',
      'group/note',
    ])
    expect(row.model.editable.map((entry) => pathKey(entry.path))).toEqual([
      'flag',
      'count',
      'name',
      'mode',
      'group/limit',
      'group/note',
    ])
  })

  it('renders arrays, maps, object unions, and unknown shapes read-only with a reason', () => {
    expect(field('list')).toMatchObject({ kind: 'unsupported', reason: 'array' })
    expect(field('table')).toMatchObject({ kind: 'unsupported', reason: 'map' })
    expect(field('shape')).toMatchObject({ kind: 'unsupported', reason: 'object-union' })
    expect(field('any')).toMatchObject({ kind: 'unsupported', reason: 'unsupported' })
    const row = settingsRow()
    expect(row.model.unsupported).toBe(4)
    expect(row.model.editable.map((entry) => pathKey(entry.path))).not.toContain('list')
  })

  it('renders an unevaluated expression read-only and counts it', () => {
    const row = settingsRow({
      user: { name: { __jsExpr: 'process.env.DSH_NAME' } },
      value: { ...VALUE, name: 'resolved' },
    })
    const name = row.model.fields.find((candidate) => pathKey(candidate.path) === 'name')
    expect(name).toMatchObject({ kind: 'expression', reason: 'expression' })
    expect(row.model.expressions).toBe(1)
    expect(row.model.editable.map((entry) => pathKey(entry.path))).not.toContain('name')
  })

  it('carries the inherited value and the explicit marker from the mirror', () => {
    expect(field('count')).toMatchObject({ explicit: false, inherited: 3, value: 3 })

    const explicit = settingsRow({
      user: { count: 7 },
      value: { ...VALUE, count: 7 },
    })
    const count = explicit.model.fields.find((candidate) => pathKey(candidate.path) === 'count')
    expect(count).toMatchObject({
      explicit: true,
      explicitDefault: false,
      value: 7,
      inherited: 3,
    })
    expect(explicit.model.hasExplicit).toBe(true)

    const explicitDefault = settingsRow({ user: { count: 3 } })
    expect(
      explicitDefault.model.fields.find((candidate) => pathKey(candidate.path) === 'count'),
    ).toMatchObject({ explicit: true, explicitDefault: true })
  })

  it('never renders a secret as editable and reports whether one is configured', () => {
    const row = settingsRow()
    const token = row.model.fields.find((candidate) => pathKey(candidate.path) === 'token')
    expect(token).toMatchObject({
      kind: 'unsupported',
      reason: 'secret',
      secret: true,
      secretConfigured: true,
    })
    expect(row.model.editable.map((entry) => pathKey(entry.path))).not.toContain('token')
  })

  it('keeps the reset paths to editable, non-secret explicit leaves', () => {
    const row = settingsRow({
      user: { count: 7, group: { limit: 9 }, list: ['a'] },
      value: { ...VALUE, count: 7, group: { limit: 9, note: 'n' } },
      secrets: [{ path: ['token'], set: true }],
    })
    expect(resetPaths(row).map((path) => pathKey(path))).toEqual(['count', 'group/limit'])
  })

  it('derives a display name and filters the list by name or id', () => {
    expect(displayName('dsh-studio-goal-continuity')).toBe('Goal continuity')
    const row = settingsRow()
    expect(matchesQuery(row, 'work')).toBe(true)
    expect(matchesQuery(row, 'dsh-studio-worktrees')).toBe(true)
    expect(matchesQuery(row, 'nothing')).toBe(false)
  })

  it('lists only setup rows with an editable field', () => {
    const foreign = namespaceView({
      ns: 'agent-default-model',
      schema: {
        uid: 1,
        refs: { '1': { type: 'object', meta: {}, dict: { flag: 11 } }, '11': SCHEMA.refs['11'] },
      },
    })
    const noEditable = namespaceView({
      ns: 'dsh-studio-empty',
      schema: {
        uid: 2,
        refs: {
          '2': { type: 'object', meta: {}, dict: { list: 18 } },
          '18': SCHEMA.refs['18'],
        },
      },
    })
    const view = settingsView(mirrorOf([namespaceView(), foreign, noEditable]))
    expect(view.rows.map((row) => row.id)).toEqual(['dsh-studio-worktrees'])
    expect(view.rows[0]?.model.editable.length).toBeGreaterThan(0)
  })

  it('reports the loading and error states without inventing rows', () => {
    expect(settingsView({ status: 'loading', error: null })).toMatchObject({
      status: 'loading',
      rows: [],
    })
    expect(settingsView({ status: 'idle', error: 'offline' })).toMatchObject({
      status: 'idle',
      error: 'offline',
      rows: [],
    })
  })
})

describe('read-only and literal edge cases', () => {
  function fieldOfRow(
    row: ReturnType<typeof settingsRow>,
    rowPath: string,
  ): FieldModel | undefined {
    const find = (fields: readonly FieldModel[]): FieldModel | undefined => {
      for (const field of fields) {
        if (pathKey(field.path) === rowPath) return field
        const child = find(field.children ?? [])
        if (child !== undefined) return child
      }
      return undefined
    }
    return find(row.model.fields)
  }

  it('recognizes an expression marker on an object with sibling keys and at the row root', () => {
    const fieldRow = settingsRow({
      user: { name: { __jsExpr: 'process.env.DSH_NAME', fallback: 'dsh' } },
      value: { ...VALUE, name: 'resolved' },
    })
    expect(fieldOfRow(fieldRow, 'name')).toMatchObject({
      kind: 'expression',
      reason: 'expression',
    })
    expect(fieldRow.model.expressions).toBe(1)
    expect(fieldRow.model.editable.map((entry) => pathKey(entry.path))).not.toContain('name')

    const root = namespaceView({
      user: { __jsExpr: 'loadSettings()', count: 1 },
      value: { ...VALUE },
    })
    const model = buildFormModel(root)
    expect(model).toMatchObject({
      fields: [],
      editable: [],
      expressions: 1,
      excluded: 1,
      declaresEditable: true,
    })
    const view = settingsView(mirrorOf([root]))
    expect(view.rows.map((row) => row.id)).toEqual(['dsh-studio-worktrees'])
    expect(view.rows[0]?.model.expressions).toBe(1)
  })

  it('retains a row whose declared field is currently an expression', () => {
    const view = settingsView(
      mirrorOf([
        namespaceView({
          user: { name: { __jsExpr: 'process.env.DSH_NAME' } },
          value: { ...VALUE, name: 'resolved' },
        }),
      ]),
    )
    expect(view.rows).toHaveLength(1)
    expect(view.rows[0]?.model.editable.map((entry) => pathKey(entry.path))).not.toContain('name')
  })

  it('carries a disabled scalar and a disabled group into read-only fields', () => {
    const schema = {
      uid: 300,
      refs: {
        '300': { type: 'object', meta: {}, dict: { count: 312, group: 315 } },
        '312': { type: 'number', meta: { default: 3, min: 0, max: 10, disabled: true } },
        '315': {
          type: 'object',
          meta: { default: {}, disabled: true },
          dict: { limit: 16, note: 17 },
        },
        '16': { type: 'number', meta: { default: 5, min: 0, max: 100 } },
        '17': { type: 'string', meta: { default: 'n' } },
      },
    }
    const row = settingsRow({
      schema,
      user: { count: 7, group: { limit: 9 } },
      value: { count: 7, group: { limit: 9, note: 'n' } },
      base: { count: 3, group: { limit: 5, note: 'n' } },
    })
    expect(fieldOfRow(row, 'count')).toMatchObject({ disabled: true, kind: 'number' })
    expect(fieldOfRow(row, 'group')).toMatchObject({ disabled: true, kind: 'group' })
    expect(fieldOfRow(row, 'group/limit')).toMatchObject({ disabled: true })
    expect(row.model.editable).toEqual([])
    expect(resetPaths(row)).toEqual([])
    expect(row.model.excluded).toBe(2)
    expect(settingsView(mirrorOf([namespaceView({ schema })]))).toMatchObject({
      rows: [],
      knownRows: [expect.objectContaining({ id: 'dsh-studio-worktrees' })],
    })
  })

  it('omits a row whose only field carries a secret marker', () => {
    const schema = {
      uid: 1_500,
      refs: {
        '1500': { type: 'object', meta: {}, dict: { mode: 1501 } },
        '1501': { type: 'union', meta: {}, list: [1502, 1503] },
        '1502': { type: 'const', meta: {}, value: 'a' },
        '1503': { type: 'const', meta: {}, value: 'b' },
      },
    }
    const view = namespaceView({
      schema,
      value: { mode: 'a' },
      base: { mode: 'a' },
      secrets: [{ path: ['mode'], set: true }],
    })
    expect(buildFormModel(view).declaresEditable).toBe(false)
    expect(settingsView(mirrorOf([view]))).toMatchObject({
      rows: [],
      knownRows: [expect.objectContaining({ id: 'dsh-studio-worktrees' })],
    })
  })

  it('marks a schema-declared root secret from its role or an empty secret path', () => {
    const schema = {
      uid: 500,
      refs: {
        '500': { type: 'object', meta: { role: 'secret' }, dict: { count: 12 } },
        '12': SCHEMA.refs['12'],
      },
    }
    for (const view of [
      namespaceView({ schema }),
      namespaceView({ secrets: [{ path: [], set: true }] }),
    ]) {
      const model = buildFormModel(view)
      expect(model.editable).toEqual([])
      expect(model.declaresEditable).toBe(false)
      const count = model.fields.find((field) => pathKey(field.path) === 'count')
      expect(count).toMatchObject({ secret: true, reason: 'secret' })
      expect(settingsView(mirrorOf([view])).rows).toEqual([])
    }
  })

  it('preserves the scalar type of numeric and boolean literal choices', () => {
    const schema = {
      uid: 400,
      refs: {
        '400': { type: 'object', meta: {}, dict: { level: 401, toggle: 402 } },
        '401': { type: 'union', meta: {}, list: [403, 404] },
        '403': { type: 'const', meta: {}, value: 1 },
        '404': { type: 'const', meta: {}, value: 2 },
        '402': { type: 'union', meta: {}, list: [405, 406] },
        '405': { type: 'const', meta: {}, value: true },
        '406': { type: 'const', meta: {}, value: false },
      },
    }
    const row = settingsRow({
      schema,
      value: { level: 1, toggle: true },
      base: { level: 1, toggle: true },
    })
    expect(fieldOfRow(row, 'level')).toMatchObject({ kind: 'choice', choices: [1, 2] })
    expect(fieldOfRow(row, 'toggle')).toMatchObject({ kind: 'choice', choices: [true, false] })
  })

  it('requires a successful mirror read before export and keeps a held one on refresh failure', () => {
    expect(settingsView({ status: 'loading', error: null }).canExport).toBe(false)
    expect(settingsView({ status: 'idle', error: 'offline' }).canExport).toBe(false)
    expect(settingsView(mirrorOf([namespaceView()])).canExport).toBe(true)
    expect(settingsView(mirrorOf([namespaceView()], false)).canExport).toBe(true)
    const stale = settingsView({
      status: 'ready',
      error: 'refresh failed',
      view: { writable: false, hasDocument: true, namespaces: [namespaceView()] },
    })
    expect(stale).toMatchObject({
      canExport: true,
      stale: true,
      rows: [expect.objectContaining({ id: 'dsh-studio-worktrees' })],
    })
  })
})

describe('path helpers', () => {
  it('reads and detects nested values independently of their value', () => {
    expect(getPath(VALUE, ['group', 'limit'])).toBe(5)
    expect(getPath(VALUE, ['missing'])).toBeUndefined()
    expect(hasPath({ group: { limit: undefined } }, ['group', 'limit'])).toBe(true)
    expect(hasPath(BASE, ['group', 'limit'])).toBe(true)
    expect(hasPath(BASE, ['absent'])).toBe(false)
  })

  it('compares a draft against the effective scalar', () => {
    const count = settingsRow().model.editable.find((entry) => pathKey(entry.path) === 'count')
    if (count === undefined) throw new Error('count missing')
    expect(sameScalar(count, 3)).toBe(true)
    expect(sameScalar(count, 4)).toBe(false)
    expect(sameScalar(count, '3')).toBe(false)
  })

  it('builds the same model for the same namespace', () => {
    expect(buildFormModel(namespaceView())).toEqual(buildFormModel(namespaceView()))
    expect(settingsViewOf([settingsRow()]).rows).toHaveLength(1)
  })
})
