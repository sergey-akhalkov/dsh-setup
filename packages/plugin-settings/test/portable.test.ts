import { describe, expect, it } from 'vitest'
import { buildFormModel, pathKey, type SettingsRow, settingsView } from '../src/client/model.ts'
import {
  EXPORT_VERSION,
  type ExportDocument,
  exportDocument,
  parseExportDocument,
  planImport,
} from '../src/client/portable.ts'
import { mirrorOf, namespaceView, SCHEMA, settingsRow, settingsViewOf, VALUE } from './fixtures.ts'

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
      document({ 'dsh-studio-worktrees': { count: 7, group: { limit: 9 }, mode: 'off' } }),
    )
    expect(result.text).toBe(`${JSON.stringify(result.document, null, 2)}\n`)
    expect(result.empty).toBe(false)
    // The fixture row declares a configured secret: a stored value the file
    // cannot carry, counted without reading it.
    expect(result.excluded).toBe(1)
  })

  it('sorts row ids and nested keys', () => {
    const first = row({
      ns: 'dsh-studio-zeta',
      user: { group: { note: 'later', limit: 1 }, count: 2 },
      value: { ...VALUE, group: { note: 'later', limit: 1 }, count: 2 },
    })
    const second = row({
      ns: 'dsh-studio-alpha',
      user: { count: 4 },
      value: { ...VALUE, count: 4 },
    })
    const result = exportDocument(settingsViewOf([first, second]))
    expect(Object.keys(result.document.settings)).toEqual(['dsh-studio-alpha', 'dsh-studio-zeta'])
    expect(Object.keys(result.document.settings['dsh-studio-zeta'] ?? {})).toEqual([
      'count',
      'group',
    ])
    expect(
      Object.keys((result.document.settings['dsh-studio-zeta']?.group ?? {}) as object),
    ).toEqual(['limit', 'note'])
    expect(result.text.indexOf('dsh-studio-alpha')).toBeLessThan(
      result.text.indexOf('dsh-studio-zeta'),
    )
  })

  it('is byte-identical across repeated exports', () => {
    expect(exportDocument(settingsViewOf([EXPLICIT])).text).toBe(
      exportDocument(settingsViewOf([EXPLICIT])).text,
    )
  })

  it('exports an enum choice as a portable string', () => {
    const result = exportDocument(settingsViewOf([EXPLICIT]))
    expect(result.document.settings['dsh-studio-worktrees']?.mode).toBe('off')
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
    expect(result.document.settings['dsh-studio-worktrees']).toEqual({ count: 7 })
    expect(result.excluded).toBe(5)
  })

  it('never exports a secret but counts a configured slot', () => {
    const secret = row({
      user: { token: 'not-redacted-in-this-fixture', count: 7 },
      value: { ...VALUE, count: 7 },
    })
    const result = exportDocument(settingsViewOf([secret]))
    expect(result.document.settings['dsh-studio-worktrees']).toEqual({ count: 7 })
    expect(result.text).not.toContain('not-redacted-in-this-fixture')
    expect(result.excluded).toBe(1)
  })

  it('stops discovery at a hidden root and refuses its child import', () => {
    const schema = {
      uid: 100,
      refs: {
        '100': { type: 'object', meta: { hidden: true }, dict: { count: 12 } },
        '12': { type: 'number', meta: { default: 3, min: 0, max: 10 } },
      },
    }
    const hidden = row({
      schema,
      base: { count: 3 },
      user: { count: 7 },
      value: { count: 7 },
      secrets: [],
    })
    expect(
      buildFormModel(
        namespaceView({
          schema,
          user: { count: 7 },
          value: { count: 7 },
          base: { count: 3 },
          secrets: [],
        }),
      ),
    ).toMatchObject({
      fields: [],
      editable: [],
      declaresEditable: false,
      hiddenExcluded: 1,
    })
    const result = exportDocument(settingsViewOf([hidden]))
    expect(result.document.settings).toEqual({})
    expect(result.excluded).toBe(1)
    expect(
      planImport([hidden], document({ 'dsh-studio-worktrees': { count: 7 } }))[0],
    ).toMatchObject({
      status: 'rejected',
    })
  })

  it('counts an inherited-only hidden root as no exclusion', () => {
    const schema = {
      uid: 100,
      refs: {
        '100': { type: 'object', meta: { hidden: true }, dict: { count: 12 } },
        '12': { type: 'number', meta: { default: 3, min: 0, max: 10 } },
      },
    }
    const hidden = row({
      schema,
      base: { count: 3 },
      user: {},
      value: { count: 3 },
      secrets: [],
    })
    expect(hidden.model.hiddenExcluded).toBe(0)
    const result = exportDocument(settingsViewOf([hidden]))
    expect(result.document.settings).toEqual({})
    expect(result.excluded).toBe(0)
  })

  it('counts a hidden root expression exactly once', () => {
    const schema = {
      uid: 100,
      refs: {
        '100': { type: 'object', meta: { hidden: true }, dict: { count: 12 } },
        '12': { type: 'number', meta: { default: 3, min: 0, max: 10 } },
      },
    }
    const hidden = row({
      schema,
      base: { count: 3 },
      user: { __jsExpr: 'loadSettings()' },
      value: { __jsExpr: 'loadSettings()' },
      secrets: [],
    })
    expect(hidden.model.hiddenExcluded).toBe(0)
    const result = exportDocument(settingsViewOf([hidden]))
    expect(result.document.settings).toEqual({})
    expect(result.excluded).toBe(1)
  })

  it('counts a hidden array from the projected user layer', () => {
    const schema = {
      uid: 100,
      refs: {
        '100': { type: 'object', meta: {}, dict: { count: 12, hiddenList: 1000 } },
        '12': { type: 'number', meta: { default: 3, min: 0, max: 10 } },
        '1000': { type: 'array', meta: { hidden: true, default: [] }, inner: 13 },
        '13': { type: 'string', meta: {} },
      },
    }
    const hidden = row({
      schema,
      base: { count: 3, hiddenList: [] },
      user: { count: 7, hiddenList: ['x'] },
      value: { count: 7, hiddenList: ['x'] },
      secrets: [],
    })
    const result = exportDocument(settingsViewOf([hidden]))
    expect(result.document.settings['dsh-studio-worktrees']).toEqual({ count: 7 })
    expect(result.excluded).toBe(1)
  })

  it('counts a configured secret on a root-expression row', () => {
    const expression = row({
      user: { __jsExpr: 'loadSettings()' },
      secrets: [{ path: ['auth', 'token'], set: true }],
    })
    const result = exportDocument(settingsViewOf([expression]))
    expect(result.document.settings).toEqual({})
    expect(result.empty).toBe(true)
    expect(result.excluded).toBe(2)
  })

  it('counts a configured secret inside an inherited container', () => {
    const view = settingsView(
      mirrorOf([
        namespaceView({
          user: { count: 7 },
          value: { ...VALUE, count: 7 },
          secrets: [{ path: ['list', '0', 'token'], set: true }],
        }),
      ]),
    )
    const result = exportDocument(view)
    expect(result.document.settings['dsh-studio-worktrees']).toEqual({ count: 7 })
    expect(result.excluded).toBe(1)
  })

  it('counts a disabled-only row hidden from the form list', () => {
    const schema = {
      uid: 1_400,
      refs: {
        '1400': { type: 'object', meta: {}, dict: { flag: 1401 } },
        '1401': { type: 'boolean', meta: { default: true, disabled: true } },
      },
    }
    const view = settingsView(
      mirrorOf([
        namespaceView({ schema, user: { flag: true }, value: { flag: true }, secrets: [] }),
      ]),
    )
    expect(view.rows).toEqual([])
    const result = exportDocument(view)
    expect(result.document.settings).toEqual({})
    expect(result.empty).toBe(true)
    expect(result.excluded).toBe(1)
  })

  it('counts a configured nested-group secret without any portable override', () => {
    const schema = {
      uid: 1_100,
      refs: {
        '1100': { type: 'object', meta: {}, dict: { group: 1115 } },
        '1115': { type: 'object', meta: { default: {} }, dict: { token: 1123 } },
        '1123': { type: 'string', meta: { role: 'secret' } },
      },
    }
    const nested = row({
      schema,
      value: { group: {} },
      base: { group: {} },
      user: undefined,
      secrets: [{ path: ['group', 'token'], set: true }],
    })
    const result = exportDocument(settingsViewOf([nested]))
    expect(result.document.settings).toEqual({})
    expect(result.empty).toBe(true)
    expect(result.excluded).toBe(1)
  })

  it('counts only configured secrets, from the presence marker', () => {
    const unconfigured = row({ secrets: [{ path: ['token'], set: false }] })
    expect(exportDocument(settingsViewOf([unconfigured])).excluded).toBe(0)
    const configured = row({ secrets: [{ path: ['token'], set: true }] })
    expect(exportDocument(settingsViewOf([configured])).excluded).toBe(1)
  })

  it('produces an empty settings object when no value exists', () => {
    const result = exportDocument(settingsViewOf([row({ secrets: [] })]))
    expect(result.document).toEqual({ version: 1, settings: {} })
    expect(result.empty).toBe(true)
    expect(result.text).toBe('{\n  "version": 1,\n  "settings": {}\n}\n')
  })

  it('counts a root expression and omits the row entry', () => {
    const expression = row({
      user: { __jsExpr: 'loadSettings()', count: 7 },
      secrets: [],
    })
    const result = exportDocument(settingsViewOf([expression]))
    expect(result.document.settings).toEqual({})
    expect(result.empty).toBe(true)
    expect(result.excluded).toBe(1)
  })

  it('carries only explicit user-layer values, not inherited ones', () => {
    const inheritedOnly = row({ base: { count: 3 }, secrets: [] })
    expect(exportDocument(settingsViewOf([inheritedOnly])).document.settings).toEqual({})
    const explicit = row({ user: { count: 3 }, secrets: [] })
    expect(exportDocument(settingsViewOf([explicit])).document.settings).toEqual({
      'dsh-studio-worktrees': { count: 3 },
    })
  })
})

describe('document parsing', () => {
  it('parses a valid document', () => {
    const parsed = parseExportDocument('{"version":1,"settings":{"dsh-studio-worktrees":{}}}')
    expect(parsed).toEqual({
      ok: true,
      document: { version: 1, settings: { 'dsh-studio-worktrees': {} } },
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
      document({ 'dsh-studio-worktrees': { count: 7, mode: 'all', group: { limit: 9 } } }),
    )
    expect(plans).toHaveLength(1)
    expect(plans[0]?.status).toBeUndefined()
    expect(
      plans[0]?.ops.map((op) => (op.op === 'set' ? pathKey(op.path) : op.path)).sort(),
    ).toEqual(['count', 'group/limit', 'mode'])
  })

  it('changes nothing for an empty document or an absent row and field', () => {
    expect(planImport([row()], document({}))).toEqual([])
    expect(planImport([row()], document({ 'dsh-studio-missing': { count: 1 } }))[0]?.status).toBe(
      'missing',
    )
    expect(planImport([row()], document({ 'dsh-studio-worktrees': {} }))[0]?.status).toBe(
      'unchanged',
    )
  })

  it('rejects an unknown path, null, a wrong type, an expression, an array, and a secret', () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ unknown: 1 }, /not an editable, portable field/u],
      [{ count: null }, /null is not an accepted value/u],
      [{ count: '3' }, /must be a finite number/u],
      [{ count: 1.5 }, /must be a multiple of 1/u],
      [{ name: { __jsExpr: 'x' } }, /unevaluated expression/u],
      [{ list: ['a'] }, /cannot be reproduced/u],
      [{ token: 'x' }, /secret field/u],
      [{ mode: 'sometimes' }, /must be one of/u],
    ]
    for (const [values, expected] of cases) {
      const plan = planImport([row()], document({ 'dsh-studio-worktrees': values }))[0]
      expect(plan?.status).toBe('rejected')
      expect(plan?.reason).toMatch(expected)
      expect(plan?.ops).toEqual([])
    }
  })

  it('rejects one row without blocking the others', () => {
    const other = row({
      ns: 'dsh-studio-workflows',
      user: { count: 2 },
      value: { ...VALUE, count: 2 },
    })
    const plans = planImport(
      [row(), other],
      document({
        'dsh-studio-workflows': { count: 2 },
        'dsh-studio-worktrees': { unknown: 1 },
      }),
    )
    expect(plans.map((plan) => [plan.id, plan.status ?? 'ready'])).toEqual([
      ['dsh-studio-workflows', 'unchanged'],
      ['dsh-studio-worktrees', 'rejected'],
    ])

    const applied = planImport(
      [row(), other],
      document({
        'dsh-studio-workflows': { count: 4 },
        'dsh-studio-worktrees': { unknown: 1 },
      }),
    )
    expect(applied.map((plan) => [plan.id, plan.status ?? 'ready'])).toEqual([
      ['dsh-studio-workflows', 'ready'],
      ['dsh-studio-worktrees', 'rejected'],
    ])
    expect(applied[0]?.ops).toEqual([{ op: 'set', path: ['count'], value: 4 }])
  })

  it('re-imports an export as unchanged with no operations', () => {
    const exported = exportDocument(settingsViewOf([EXPLICIT]))
    const plans = planImport([EXPLICIT], exported.document)
    expect(plans).toEqual([
      {
        id: 'dsh-studio-worktrees',
        row: EXPLICIT,
        status: 'unchanged',
        ops: [],
        named: [
          { path: ['count'], value: 7 },
          { path: ['group', 'limit'], value: 9 },
          { path: ['mode'], value: 'off' },
        ],
      },
    ])
  })

  it('leaves an expression the export omitted untouched', () => {
    const expressionRow = row({
      user: { name: { __jsExpr: 'process.env.DSH_NAME' }, count: 7 },
      value: { ...VALUE, count: 7 },
    })
    const exported = exportDocument(settingsViewOf([expressionRow]))
    expect(exported.document.settings['dsh-studio-worktrees']).toEqual({ count: 7 })
    expect(planImport([expressionRow], exported.document)[0]?.status).toBe('unchanged')
  })

  it('applies a different enum choice as a set operation', () => {
    const plans = planImport([row()], document({ 'dsh-studio-worktrees': { mode: 'all' } }))
    expect(plans[0]?.ops).toEqual([{ op: 'set', path: ['mode'], value: 'all' }])
  })

  it('writes the inherited value back as a set operation', () => {
    // The current effective value is explicit 7; the document names the
    // inherited 3. The write is planned, and the Host may then drop the row's
    // explicit defaults; the effective values stay inherited either way.
    const explicit = row({ user: { count: 7 }, value: { ...VALUE, count: 7 } })
    const plans = planImport([explicit], document({ 'dsh-studio-worktrees': { count: 3 } }))
    expect(plans[0]?.ops).toEqual([{ op: 'set', path: ['count'], value: 3 }])
  })

  it('round-trips numeric and boolean literal choices with their JSON type', () => {
    const schema = {
      uid: 800,
      refs: {
        '800': { type: 'object', meta: {}, dict: { level: 801, toggle: 802 } },
        '801': { type: 'union', meta: {}, list: [803, 804] },
        '803': { type: 'const', meta: {}, value: 1 },
        '804': { type: 'const', meta: {}, value: 2 },
        '802': { type: 'union', meta: {}, list: [805, 806] },
        '805': { type: 'const', meta: {}, value: true },
        '806': { type: 'const', meta: {}, value: false },
      },
    }
    const base = { level: 1, toggle: true }
    const changed = settingsRow({
      schema,
      user: { level: 2, toggle: false },
      value: { level: 2, toggle: false },
      base,
      secrets: [],
    })
    const exported = exportDocument(settingsViewOf([changed]))
    expect(exported.document.settings['dsh-studio-worktrees']).toEqual({
      level: 2,
      toggle: false,
    })
    expect(planImport([changed], exported.document)[0]?.status).toBe('unchanged')
    const plan = planImport(
      [changed],
      document({ 'dsh-studio-worktrees': { level: 1, toggle: true } }),
    )
    expect(plan[0]?.ops).toEqual([
      { op: 'set', path: ['level'], value: 1 },
      { op: 'set', path: ['toggle'], value: true },
    ])
    const wrong = planImport(
      [changed],
      document({ 'dsh-studio-worktrees': { level: '2', toggle: 1 } }),
    )[0]
    expect(wrong?.status).toBe('rejected')
    expect(wrong?.ops).toEqual([])
  })

  it('matches decimal step semantics on a fractional round trip', () => {
    const schema = {
      uid: 1_600,
      refs: {
        '1600': { type: 'object', meta: {}, dict: { score: 1601 } },
        '1601': { type: 'number', meta: { default: 0, min: 0, step: 0.1 } },
      },
    }
    const row = settingsRow({
      schema,
      user: { score: 0.3 },
      value: { score: 0.3 },
      base: { score: 0.3 },
      secrets: [],
    })
    const exported = exportDocument(settingsViewOf([row]))
    expect(planImport([row], exported.document)[0]?.status).toBe('unchanged')
    const off = planImport([row], document({ 'dsh-studio-worktrees': { score: 0.35 } }))[0]
    expect(off?.status).toBe('rejected')
    expect(off?.reason).toMatch(/multiple of 0\.1/u)
    expect(off?.ops).toEqual([])
  })

  it('rejects an expression at the row root even when the marker key is declared', () => {
    const schema = {
      uid: 1_000,
      refs: {
        '1000': { type: 'object', meta: {}, dict: { __jsExpr: 1010, count: 12 } },
        '1010': { type: 'string', meta: {} },
        '12': SCHEMA.refs['12'],
      },
    }
    const expressionRow = settingsRow({
      schema,
      value: { __jsExpr: 'x', count: 3 },
      base: { __jsExpr: 'x', count: 3 },
      secrets: [],
    })
    const plan = planImport(
      [expressionRow],
      document({ 'dsh-studio-worktrees': { __jsExpr: 'process.env.X', count: 7 } }),
    )[0]
    expect(plan?.status).toBe('rejected')
    expect(plan?.reason).toMatch(/unevaluated expression/u)
    expect(plan?.ops).toEqual([])
  })

  it('rejects a literal dotted key instead of aliasing a nested field', () => {
    const plans = planImport(
      [row({ user: { count: 7 }, value: { ...VALUE, count: 7 } })],
      document({ 'dsh-studio-worktrees': { 'group.limit': 9, count: 7 } }),
    )
    expect(plans[0]).toMatchObject({ status: 'rejected', ops: [] })
    expect(plans[0]?.reason).toMatch(/"group\.limit" is not an editable, portable field/u)
  })

  it('rejects a deeply nested unknown value without traversing it', () => {
    let deep: Record<string, unknown> = { value: 1 }
    for (let index = 0; index < 20_000; index += 1) deep = { nested: deep }
    const good = row({
      ns: 'dsh-studio-workflows',
      user: { count: 2 },
      value: { ...VALUE, count: 2 },
    })
    const plans = planImport(
      [row(), good],
      document({
        'dsh-studio-workflows': { count: 4 },
        'dsh-studio-worktrees': { missing: deep },
      }),
    )
    expect(plans.map((plan) => [plan.id, plan.status ?? 'ready'])).toEqual([
      ['dsh-studio-workflows', 'ready'],
      ['dsh-studio-worktrees', 'rejected'],
    ])
    expect(plans[1]?.ops).toEqual([])
  })

  it('rejects a numeric import outside the schema bounds', () => {
    for (const [value, reason] of [
      [11, /must be at most 10/u],
      [-1, /must be at least 0/u],
    ] as const) {
      const plan = planImport([row()], document({ 'dsh-studio-worktrees': { count: value } }))[0]
      expect(plan?.status).toBe('rejected')
      expect(plan?.reason).toMatch(reason)
      expect(plan?.ops).toEqual([])
    }
  })

  it('rejects a disabled field path', () => {
    const schema = {
      uid: 600,
      refs: {
        '600': { type: 'object', meta: {}, dict: { count: 612 } },
        '612': { type: 'number', meta: { default: 3, min: 0, max: 10, disabled: true } },
      },
    }
    const disabled = settingsRow({
      schema,
      value: { count: 3 },
      base: { count: 3 },
      secrets: [],
    })
    const plan = planImport([disabled], document({ 'dsh-studio-worktrees': { count: 7 } }))[0]
    expect(plan?.status).toBe('rejected')
    expect(plan?.reason).toMatch(/disabled by its schema/u)
    expect(plan?.ops).toEqual([])
  })

  it('rejects every child of a schema-declared root secret', () => {
    const schema = {
      uid: 700,
      refs: {
        '700': { type: 'object', meta: { role: 'secret' }, dict: { count: 12 } },
        '12': SCHEMA.refs['12'],
      },
    }
    const namespace = namespaceView({
      ns: 'dsh-studio-secret',
      schema,
      value: { count: 3 },
      base: { count: 3 },
      user: undefined,
      secrets: [{ path: [], set: true }],
    })
    const secretRow: SettingsRow = {
      id: namespace.ns,
      name: 'Secret',
      revision: namespace.revision,
      value: namespace.value,
      base: namespace.base,
      user: namespace.user,
      secrets: namespace.secrets ?? [],
      writable: true,
      model: buildFormModel(namespace),
    }
    const plan = planImport([secretRow], document({ 'dsh-studio-secret': { count: 7 } }))[0]
    expect(plan?.status).toBe('rejected')
    expect(plan?.reason).toMatch(/secret field/u)
    expect(plan?.ops).toEqual([])
  })
})
