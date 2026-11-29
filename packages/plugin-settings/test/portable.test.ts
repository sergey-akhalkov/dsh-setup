import { describe, expect, it } from 'vitest'
import { pathKey, type SettingsRow } from '../src/client/model.ts'
import {
  EXPORT_VERSION,
  type ExportDocument,
  exportDocument,
  parseExportDocument,
  planImport,
} from '../src/client/portable.ts'
import { settingsRow, settingsViewOf, VALUE } from './fixtures.ts'

function row(overrides: Parameters<typeof settingsRow>[0] = {}): SettingsRow {
  return settingsRow(overrides)
}

function document(settings: Record<string, Record<string, unknown>>): ExportDocument {
  return { version: EXPORT_VERSION, settings }
}

const EXPLICIT = row({
  user: { count: 7, mode: 'off', group: { limit: 9 } },
  value: { ...VALUE, count: 7, mode: 'off', group: { limit: 9, note: 'n' } },
})

describe('deterministic export', () => {
  it('writes the version-1 document from the explicit portable values', () => {
    const result = exportDocument(settingsViewOf([EXPLICIT]))
    expect(result.document).toEqual(
      document({ 'dsh-setup-worktrees': { count: 7, group: { limit: 9 }, mode: 'off' } }),
    )
    expect(result.text).toBe(`${JSON.stringify(result.document, null, 2)}\n`)
    expect(result.empty).toBe(false)
    expect(result.excluded).toBe(0)
  })

  it('sorts row ids and nested keys', () => {
    const first = row({
      ns: 'dsh-setup-zeta',
      user: { group: { note: 'later', limit: 1 }, count: 2 },
      value: { ...VALUE, group: { note: 'later', limit: 1 }, count: 2 },
    })
    const second = row({
      ns: 'dsh-setup-alpha',
      user: { count: 4 },
      value: { ...VALUE, count: 4 },
    })
    const result = exportDocument(settingsViewOf([first, second]))
    expect(Object.keys(result.document.settings)).toEqual(['dsh-setup-alpha', 'dsh-setup-zeta'])
    expect(Object.keys(result.document.settings['dsh-setup-zeta'] ?? {})).toEqual([
      'count',
      'group',
    ])
    expect(
      Object.keys((result.document.settings['dsh-setup-zeta']?.group ?? {}) as object),
    ).toEqual(['limit', 'note'])
    expect(result.text.indexOf('dsh-setup-alpha')).toBeLessThan(
      result.text.indexOf('dsh-setup-zeta'),
    )
  })

  it('is byte-identical across repeated exports', () => {
    expect(exportDocument(settingsViewOf([EXPLICIT])).text).toBe(
      exportDocument(settingsViewOf([EXPLICIT])).text,
    )
  })

  it('exports an enum choice as a portable string', () => {
    const result = exportDocument(settingsViewOf([EXPLICIT]))
    expect(result.document.settings['dsh-setup-worktrees']?.mode).toBe('off')
  })

  it('excludes every non-portable explicit value and counts it', () => {
    const messy = row({
      user: {
        name: { __jsExpr: 'process.env.DSH_NAME' },
        list: ['a'],
        table: { key: 'value' },
        shape: { x: 1 },
        count: 7,
      },
      value: { ...VALUE, count: 7 },
    })
    const result = exportDocument(settingsViewOf([messy]))
    expect(result.document.settings['dsh-setup-worktrees']).toEqual({ count: 7 })
    expect(result.excluded).toBe(4)
  })

  it('never exports a secret', () => {
    const secret = row({
      user: { token: 'not-redacted-in-this-fixture', count: 7 },
      value: { ...VALUE, count: 7 },
    })
    const result = exportDocument(settingsViewOf([secret]))
    expect(result.document.settings['dsh-setup-worktrees']).toEqual({ count: 7 })
    expect(result.text).not.toContain('not-redacted-in-this-fixture')
  })

  it('produces an empty settings object when no value exists', () => {
    const result = exportDocument(settingsViewOf([row()]))
    expect(result.document).toEqual({ version: 1, settings: {} })
    expect(result.empty).toBe(true)
    expect(result.text).toBe('{\n  "version": 1,\n  "settings": {}\n}\n')
  })
})

describe('document parsing', () => {
  it('parses a valid document', () => {
    const parsed = parseExportDocument('{"version":1,"settings":{"dsh-setup-worktrees":{}}}')
    expect(parsed).toEqual({
      ok: true,
      document: { version: 1, settings: { 'dsh-setup-worktrees': {} } },
    })
  })

  it('refuses invalid JSON, a wrong version, and a missing settings object', () => {
    expect(parseExportDocument('{')).toEqual({ ok: false, reason: 'The file is not valid JSON.' })
    expect(parseExportDocument('{"version":2,"settings":{}}')).toEqual({
      ok: false,
      reason: 'The document version must be 1.',
    })
    expect(parseExportDocument('{"version":1}')).toEqual({
      ok: false,
      reason: 'The document needs a settings object.',
    })
    expect(parseExportDocument('[]')).toEqual({
      ok: false,
      reason: 'The document root must be an object.',
    })
  })
})

describe('apply-only import planning', () => {
  it('computes set operations for every named changed value', () => {
    const plans = planImport(
      [row({ value: { ...VALUE, count: 3 } })],
      document({ 'dsh-setup-worktrees': { count: 7, mode: 'all', group: { limit: 9 } } }),
    )
    expect(plans).toHaveLength(1)
    expect(plans[0]?.status).toBeUndefined()
    expect(
      plans[0]?.ops.map((op) => (op.op === 'set' ? pathKey(op.path) : op.path)).sort(),
    ).toEqual(['count', 'group.limit', 'mode'])
  })

  it('changes nothing for an empty document or an absent row and field', () => {
    expect(planImport([row()], document({}))).toEqual([])
    expect(planImport([row()], document({ 'dsh-setup-missing': { count: 1 } }))[0]?.status).toBe(
      'missing',
    )
    expect(planImport([row()], document({ 'dsh-setup-worktrees': {} }))[0]?.status).toBe(
      'unchanged',
    )
  })

  it('rejects an unknown path, null, a wrong type, an expression, an array, and a secret', () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ unknown: 1 }, /not an editable, portable field/u],
      [{ count: null }, /null is not an accepted value/u],
      [{ count: '3' }, /must be a finite number/u],
      [{ name: { __jsExpr: 'x' } }, /unevaluated expression/u],
      [{ list: ['a'] }, /cannot be reproduced/u],
      [{ token: 'x' }, /secret field/u],
      [{ mode: 'sometimes' }, /must be one of/u],
    ]
    for (const [values, expected] of cases) {
      const plan = planImport([row()], document({ 'dsh-setup-worktrees': values }))[0]
      expect(plan?.status).toBe('rejected')
      expect(plan?.reason).toMatch(expected)
      expect(plan?.ops).toEqual([])
    }
  })

  it('rejects one row without blocking the others', () => {
    const other = row({
      ns: 'dsh-setup-workflows',
      user: { count: 2 },
      value: { ...VALUE, count: 2 },
    })
    const plans = planImport(
      [row(), other],
      document({
        'dsh-setup-workflows': { count: 2 },
        'dsh-setup-worktrees': { unknown: 1 },
      }),
    )
    expect(plans.map((plan) => [plan.id, plan.status ?? 'ready'])).toEqual([
      ['dsh-setup-workflows', 'unchanged'],
      ['dsh-setup-worktrees', 'rejected'],
    ])

    const applied = planImport(
      [row(), other],
      document({
        'dsh-setup-workflows': { count: 4 },
        'dsh-setup-worktrees': { unknown: 1 },
      }),
    )
    expect(applied.map((plan) => [plan.id, plan.status ?? 'ready'])).toEqual([
      ['dsh-setup-workflows', 'ready'],
      ['dsh-setup-worktrees', 'rejected'],
    ])
    expect(applied[0]?.ops).toEqual([{ op: 'set', path: ['count'], value: 4 }])
  })

  it('re-imports an export as unchanged with no operations', () => {
    const exported = exportDocument(settingsViewOf([EXPLICIT]))
    const plans = planImport([EXPLICIT], exported.document)
    expect(plans).toEqual([
      { id: 'dsh-setup-worktrees', row: EXPLICIT, status: 'unchanged', ops: [] },
    ])
  })

  it('leaves an expression the export omitted untouched', () => {
    const expressionRow = row({
      user: { name: { __jsExpr: 'process.env.DSH_NAME' }, count: 7 },
      value: { ...VALUE, count: 7 },
    })
    const exported = exportDocument(settingsViewOf([expressionRow]))
    expect(exported.document.settings['dsh-setup-worktrees']).toEqual({ count: 7 })
    expect(planImport([expressionRow], exported.document)[0]?.status).toBe('unchanged')
  })

  it('applies a different enum choice as a set operation', () => {
    const plans = planImport([row()], document({ 'dsh-setup-worktrees': { mode: 'all' } }))
    expect(plans[0]?.ops).toEqual([{ op: 'set', path: ['mode'], value: 'all' }])
  })

  it('writes the inherited value back as a set operation', () => {
    // The current effective value is explicit 7; the document names the
    // inherited 3. The write is planned, and the Host may then drop the row's
    // explicit defaults; the effective values stay inherited either way.
    const explicit = row({ user: { count: 7 }, value: { ...VALUE, count: 7 } })
    const plans = planImport([explicit], document({ 'dsh-setup-worktrees': { count: 3 } }))
    expect(plans[0]?.ops).toEqual([{ op: 'set', path: ['count'], value: 3 }])
  })
})
