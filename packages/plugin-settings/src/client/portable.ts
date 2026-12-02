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

/** One validated supplied leaf at its schema write path. */
export interface NamedValue {
  readonly path: readonly string[]
  readonly value: unknown
}

/** One row's import plan: validated values, and why the row is not written. */
export interface ImportPlan {
  readonly id: string
  readonly row?: SettingsRow
  readonly status?: 'missing' | 'rejected' | 'unchanged'
  readonly reason?: string
  readonly ops: readonly SettingsOp[]
  /** Every validated named leaf, kept so an unchanged report can be re-read. */
  readonly named?: readonly NamedValue[]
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
  if (field.kind === 'choice') return (field.choices ?? []).some((choice) => choice === value)
  return false
}

/** Count distinct configured secret paths from the mirror's presence markers. */
function countConfiguredSecrets(row: SettingsRow, excluded: { count: number }): void {
  const seen = new Set<string>()
  for (const secret of row.secrets) {
    if (!secret.set) continue
    const key = pathKey(secret.path)
    if (seen.has(key)) continue
    seen.add(key)
    excluded.count += 1
  }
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
  if (field.disabled) {
    if (present) excluded.count += 1
    return
  }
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
  // Include known but unlisted rows (root-secret, disabled-only) so their
  // non-portable stored values still appear in the exclusion count.
  for (const row of view.knownRows) {
    excluded.count += row.model.hiddenExcluded
    countConfiguredSecrets(row, excluded)
    if (isExpression(row.user)) {
      excluded.count += 1
      continue
    }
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
  // Concatenation, not a template literal: the client build prefixes every
  // non-empty line, including an in-literal continuation, which would leave
  // trailing spaces after the final newline in the exported file.
  const text = JSON.stringify(document, null, 2) + '\n'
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

/** Shift a decimal by its fractional digits, as Schemastery validates steps. */
function decimalShift(data: number, digits: number): number {
  const text = data.toString()
  if (text.includes('e')) return data * 10 ** digits
  const dot = text.indexOf('.')
  if (dot === -1) return data * 10 ** digits
  const fraction = text.slice(dot + 1)
  const integer = text.slice(0, dot)
  if (fraction.length <= digits) return Number(`${integer}${fraction.padEnd(digits, '0')}`)
  return Number(`${integer}${fraction.slice(0, digits)}.${fraction.slice(digits)}`)
}

/** Schemastery's decimal-safe step check (min defaults to 0). */
function isMultipleOf(value: number, min: number, step: number): boolean {
  const absolute = Math.abs(step)
  if (!/^\d+\.\d+$/u.test(absolute.toString())) return (value - min) % absolute === 0
  const digits = absolute.toString().split('.')[1]?.length ?? 0
  return (
    Math.abs(decimalShift(value, digits) - decimalShift(min, digits)) %
      decimalShift(absolute, digits) ===
    0
  )
}

/** The specific shape refusal for one supplied leaf, if any. */
function shapeError(field: FieldModel, value: unknown): string | undefined {
  if (value === null) return 'null is not an accepted value'
  if (field.kind === 'boolean') return typeof value === 'boolean' ? undefined : 'must be a boolean'
  if (field.kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 'must be a finite number'
    if (field.min !== undefined && value < field.min) return `must be at least ${String(field.min)}`
    if (field.max !== undefined && value > field.max) return `must be at most ${String(field.max)}`
    if (field.step !== undefined && field.step > 0) {
      if (!isMultipleOf(value, field.min ?? 0, field.step)) {
        return `must be a multiple of ${String(field.step)}`
      }
    }
    return undefined
  }
  if (field.kind === 'string') return typeof value === 'string' ? undefined : 'must be a string'
  if (field.kind === 'choice') {
    return (field.choices ?? []).some((choice) => choice === value)
      ? undefined
      : `must be one of ${(field.choices ?? []).map((choice) => JSON.stringify(choice)).join(', ')}`
  }
  return 'is not a portable scalar field'
}

/**
 * Validate one supplied row section against its field tree while descending:
 * an unknown key is refused before its value is traversed, and a field is
 * found by exact path segments so a literal dotted key never aliases a child.
 */
function planSection(
  row: SettingsRow,
  section: Record<string, unknown>,
):
  | { readonly ops: readonly SettingsOp[]; readonly named: readonly NamedValue[] }
  | {
      readonly reason: string
    } {
  const ops: SettingsOp[] = []
  const named: NamedValue[] = []
  const walk = (
    fields: readonly FieldModel[],
    values: Record<string, unknown>,
    prefix: readonly string[],
  ): string | undefined => {
    for (const [key, value] of Object.entries(values)) {
      const path = [...prefix, key]
      const field = fields.find(
        (candidate) =>
          candidate.path.length === path.length && candidate.path[prefix.length] === key,
      )
      if (field === undefined) {
        return `"${path.join('.')}" is not an editable, portable field of ${row.id}`
      }
      if (field.secret) {
        return `"${path.join('.')}" is a secret field and cannot be imported`
      }
      if (field.disabled) {
        return `"${path.join('.')}" is disabled by its schema and cannot be imported`
      }
      if (field.kind === 'group') {
        if (isExpression(value)) {
          return `uses an unevaluated expression at "${path.join('.')}"`
        }
        if (!isPlainObject(value)) {
          return `"${path.join('.')}" is not a portable scalar field`
        }
        // An empty group names no value; children arrive as their own keys.
        if (Object.keys(value).length === 0) continue
        const nested = walk(field.children ?? [], value, path)
        if (nested !== undefined) return nested
        continue
      }
      if (isExpression(value)) {
        return `uses an unevaluated expression at "${path.join('.')}"`
      }
      if (field.kind === 'expression' || field.kind === 'unsupported') {
        return `"${path.join('.')}" cannot be reproduced from a portable file`
      }
      const shape = shapeError(field, value)
      if (shape !== undefined) return `"${path.join('.')}" ${shape}`
      // The validated schema path is the write path; the supplied key is only
      // matched by exact segments above.
      named.push({ path: [...field.path], value })
      if (!sameScalar(field, value)) ops.push({ op: 'set', path: [...field.path], value })
    }
    return undefined
  }
  const reason = walk(row.model.fields, section, [])
  return reason === undefined ? { ops, named } : { reason }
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
    // The whole row may be one unevaluated expression; refuse it before any
    // child key is treated as a field (the marker key itself may be declared).
    if (isExpression(section)) {
      plans.push({
        id,
        row,
        status: 'rejected',
        reason: `the row value for ${id} is an unevaluated expression`,
        ops: [],
      })
      continue
    }
    // An empty row object names no value: it is a no-op, not an unknown path.
    if (Object.keys(section).length === 0) {
      plans.push({ id, row, status: 'unchanged', ops: [], named: [] })
      continue
    }
    const plan = planSection(row, section)
    if ('reason' in plan) {
      plans.push({ id, row, status: 'rejected', reason: plan.reason, ops: [] })
    } else if (plan.ops.length === 0) {
      plans.push({ id, row, status: 'unchanged', ops: [], named: plan.named })
    } else {
      plans.push({ id, row, ops: plan.ops, named: plan.named })
    }
  }
  return plans
}
