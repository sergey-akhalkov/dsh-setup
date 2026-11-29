/**
 * The portable layer: deterministic export of the setup's explicit visible
 * values, and apply-only import planning.
 *
 * Export walks the raw `user` layer because that is the only layer that can
 * hold an unevaluated `!!js` expression; the effective value would carry the
 * evaluated result and silently misrepresent what is stored. Import is a set
 * of values to apply, never a full state: every plan it produces contains only
 * `set` operations.
 */

import {
  type FieldModel,
  getPath,
  hasPath,
  isExpression,
  isPlainObject,
  pathKey,
  type SettingsRow,
  type SettingsView,
  sameScalar,
} from './model.ts'

/** The one document version this page reads and writes. */
export const EXPORT_VERSION = 1

/** The downloaded file name. */
export const EXPORT_FILENAME = 'dsh-setup-settings.json'

/** One atomic write operation carried by a settings mutation. */
export type SettingsOp =
  | { readonly op: 'set'; readonly path: readonly string[]; readonly value: unknown }
  | { readonly op: 'unset'; readonly path: readonly string[] }

/** The deterministic export document. */
export interface ExportDocument {
  readonly version: typeof EXPORT_VERSION
  readonly settings: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

/** One export result: the document, its stable text, and what was left out. */
export interface ExportResult {
  readonly document: ExportDocument
  readonly text: string
  readonly excluded: number
  readonly empty: boolean
}

/** One row's import plan: validated values, and why the row is not written. */
export interface ImportPlan {
  readonly id: string
  readonly row?: SettingsRow
  readonly status?: 'missing' | 'rejected' | 'unchanged'
  readonly reason?: string
  readonly ops: readonly SettingsOp[]
}

/** Result of parsing an imported text document. */
export type ParsedDocument =
  | { readonly ok: true; readonly document: ExportDocument }
  | { readonly ok: false; readonly reason: string }

/** Set one nested value, materializing plain objects along the path. */
function insert(target: Record<string, unknown>, path: readonly string[], value: unknown): void {
  let node = target
  for (const key of path.slice(0, -1)) {
    const child = node[key]
    if (!isPlainObject(child)) node[key] = {}
    node = node[key] as Record<string, unknown>
  }
  node[path[path.length - 1] as string] = value
}

/** Recursively sort plain-object keys; arrays keep their order. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (!isPlainObject(value)) return value
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted(value[key])]),
  )
}

/** Whether one explicit scalar value has the shape its field exports. */
function portable(field: FieldModel, value: unknown): boolean {
  if (field.kind === 'boolean') return typeof value === 'boolean'
  if (field.kind === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (field.kind === 'string') return typeof value === 'string'
  if (field.kind === 'choice')
    return typeof value === 'string' && (field.choices ?? []).includes(value)
  return false
}

/** Collect one row's portable explicit values and count the exclusions. */
function collect(
  field: FieldModel,
  user: unknown,
  target: Record<string, unknown>,
  excluded: { count: number },
): void {
  if (field.secret) return
  const present = hasPath(user, field.path)
  if (field.kind === 'group') {
    const value = getPath(user, field.path)
    if (!present) return
    if (isExpression(value) || !isPlainObject(value)) {
      excluded.count += 1
      return
    }
    for (const child of field.children ?? []) collect(child, user, target, excluded)
    return
  }
  if (field.kind === 'expression' || field.kind === 'unsupported') {
    if (present) excluded.count += 1
    return
  }
  if (!present) return
  const value = getPath(user, field.path)
  if (!portable(field, value)) {
    excluded.count += 1
    return
  }
  insert(target, field.path, value)
}

/**
 * Build the deterministic version-1 document from the mirror's explicit values.
 * @param view - the page's derived view over the current mirror snapshot.
 * @returns the document, its stable text, and the excluded-value count.
 */
export function exportDocument(view: SettingsView): ExportResult {
  const excluded = { count: 0 }
  const entries: Array<[string, Record<string, unknown>]> = []
  for (const row of view.rows) {
    const values: Record<string, unknown> = {}
    for (const field of row.model.fields) collect(field, row.user, values, excluded)
    if (Object.keys(values).length > 0)
      entries.push([row.id, sorted(values) as Record<string, unknown>])
  }
  entries.sort(([left], [right]) => left.localeCompare(right))
  const settings = Object.fromEntries(entries) as Record<string, Record<string, unknown>>
  const document: ExportDocument = Object.freeze({
    version: EXPORT_VERSION,
    settings: Object.freeze(settings),
  })
  const text = `${JSON.stringify(document, null, 2)}\n`
  return {
    document,
    text,
    excluded: excluded.count,
    empty: Object.keys(settings).length === 0,
  }
}

/**
 * Parse and shape-check an import document before any write.
 * @param text - the selected file's text.
 * @returns the document, or the specific refusal.
 */
export function parseExportDocument(text: string): ParsedDocument {
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return { ok: false, reason: 'The file is not valid JSON.' }
  }
  if (!isPlainObject(parsed)) return { ok: false, reason: 'The document root must be an object.' }
  if (parsed.version !== EXPORT_VERSION) {
    return { ok: false, reason: `The document version must be ${String(EXPORT_VERSION)}.` }
  }
  if (!isPlainObject(parsed.settings)) {
    return { ok: false, reason: 'The document needs a settings object.' }
  }
  return {
    ok: true,
    document: {
      version: EXPORT_VERSION,
      settings: parsed.settings as Record<string, Record<string, unknown>>,
    },
  }
}

interface SuppliedLeaf {
  readonly path: readonly string[]
  readonly value: unknown
}

/**
 * Flatten one supplied row section into leaf paths. An expression is refused
 * whole rather than descending into its sentinel key.
 */
function suppliedLeaves(value: unknown, prefix: readonly string[]): SuppliedLeaf[] | string {
  if (isExpression(value)) {
    return `uses an unevaluated expression at "${prefix.join('.') || '.'}"`
  }
  if (Array.isArray(value)) {
    return [{ path: prefix, value }]
  }
  if (isPlainObject(value)) {
    if (Object.keys(value).length === 0) return [{ path: prefix, value }]
    const leaves: SuppliedLeaf[] = []
    for (const [key, child] of Object.entries(value)) {
      const nested = suppliedLeaves(child, [...prefix, key])
      if (typeof nested === 'string') return nested
      leaves.push(...nested)
    }
    return leaves
  }
  return [{ path: prefix, value }]
}

/** Find one field by path anywhere in the row's form model. */
function fieldAt(fields: readonly FieldModel[], path: readonly string[]): FieldModel | undefined {
  const key = pathKey(path)
  for (const field of fields) {
    if (pathKey(field.path) === key) return field
    const child = fieldAt(field.children ?? [], path)
    if (child !== undefined) return child
  }
  return undefined
}

/** The specific shape refusal for one supplied leaf, if any. */
function shapeError(field: FieldModel, value: unknown): string | undefined {
  if (value === null) return 'null is not an accepted value'
  if (field.kind === 'boolean') return typeof value === 'boolean' ? undefined : 'must be a boolean'
  if (field.kind === 'number') {
    return typeof value === 'number' && Number.isFinite(value)
      ? undefined
      : 'must be a finite number'
  }
  if (field.kind === 'string') return typeof value === 'string' ? undefined : 'must be a string'
  if (field.kind === 'choice') {
    return typeof value === 'string' && (field.choices ?? []).includes(value)
      ? undefined
      : `must be one of ${(field.choices ?? []).map((choice) => `"${choice}"`).join(', ')}`
  }
  return 'is not a portable scalar field'
}

/**
 * Validate one imported document against the listed rows and compute the
 * changes to apply. No value is written here; a plan with no operation is
 * `unchanged`, and a plan whose row or values are invalid is reported.
 * @param rows - the listed setup rows read at import time.
 * @param document - the shape-checked import document.
 * @returns one plan per named row, sorted by row id.
 */
export function planImport(
  rows: readonly SettingsRow[],
  document: ExportDocument,
): readonly ImportPlan[] {
  const plans: ImportPlan[] = []
  for (const id of Object.keys(document.settings).sort()) {
    const row = rows.find((candidate) => candidate.id === id)
    if (row === undefined) {
      plans.push({ id, status: 'missing', ops: [] })
      continue
    }
    const section = document.settings[id]
    if (!isPlainObject(section)) {
      plans.push({
        id,
        row,
        status: 'rejected',
        reason: 'the row value must be an object',
        ops: [],
      })
      continue
    }
    // An empty row object names no value: it is a no-op, not an unknown path.
    if (Object.keys(section).length === 0) {
      plans.push({ id, row, status: 'unchanged', ops: [] })
      continue
    }
    const supplied = suppliedLeaves(section, [])
    if (typeof supplied === 'string') {
      plans.push({ id, row, status: 'rejected', reason: supplied, ops: [] })
      continue
    }
    const ops: SettingsOp[] = []
    let rejection: string | undefined
    for (const leaf of supplied) {
      const field = fieldAt(row.model.fields, leaf.path)
      if (field === undefined) {
        rejection = `"${leaf.path.join('.')}" is not an editable, portable field of ${id}`
        break
      }
      if (field.secret) {
        rejection = `"${leaf.path.join('.')}" is a secret field and cannot be imported`
        break
      }
      if (field.kind === 'group') {
        // An empty group names no value; children arrive as their own leaves.
        if (isPlainObject(leaf.value) && Object.keys(leaf.value).length === 0) continue
        rejection = `"${leaf.path.join('.')}" is not a portable scalar field`
        break
      }
      if (field.kind === 'expression' || field.kind === 'unsupported') {
        rejection = `"${leaf.path.join('.')}" cannot be reproduced from a portable file`
        break
      }
      const shape = shapeError(field, leaf.value)
      if (shape !== undefined) {
        rejection = `"${leaf.path.join('.')}" ${shape}`
        break
      }
      if (!sameScalar(field, leaf.value)) {
        ops.push({ op: 'set', path: leaf.path, value: leaf.value })
      }
    }
    if (rejection !== undefined)
      plans.push({ id, row, status: 'rejected', reason: rejection, ops: [] })
    else if (ops.length === 0) plans.push({ id, row, status: 'unchanged', ops: [] })
    else plans.push({ id, row, ops })
  }
  return plans
}
