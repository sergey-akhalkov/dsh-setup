import { describe, expect, it } from 'vitest'
import {
  buildFormModel,
  displayName,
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
      'group.limit',
      'group.note',
    ])
    expect(row.model.editable.map((entry) => pathKey(entry.path))).toEqual([
      'flag',
      'count',
      'name',
      'mode',
      'group.limit',
      'group.note',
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
    expect(resetPaths(row).map((path) => pathKey(path))).toEqual(['count', 'group.limit'])
  })

  it('derives a display name and filters the list by name or id', () => {
    expect(displayName('dsh-setup-goal-continuity')).toBe('Goal continuity')
    const row = settingsRow()
    expect(matchesQuery(row, 'work')).toBe(true)
    expect(matchesQuery(row, 'dsh-setup-worktrees')).toBe(true)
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
      ns: 'dsh-setup-empty',
      schema: {
        uid: 2,
        refs: {
          '2': { type: 'object', meta: {}, dict: { list: 18 } },
          '18': SCHEMA.refs['18'],
        },
      },
    })
    const view = settingsView(mirrorOf([namespaceView(), foreign, noEditable]))
    expect(view.rows.map((row) => row.id)).toEqual(['dsh-setup-worktrees'])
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
