/**
 * Projected settings schema → the page's read-only form model.
 *
 * `dsh-settings` already narrowed each entry to its volatile subtrees and
 * stripped the volatile marker, so every field below is one the page may edit
 * live. The model carries the effective value, the inherited (`base`) value,
 * and whether the raw `user` layer names the field, because presence — not a
 * value comparison — is what marks an explicit value.
 */

/** Prefix of every setup-owned row id. */
export const SETUP_PREFIX = 'dsh-studio-'

/** One schema-declared secret slot, redacted by the Host. */
export interface SecretView {
  readonly path: readonly string[]
  readonly set: boolean
}

/** One namespace view as the settings mirror serves it. */
export interface NamespaceView {
  readonly ns: string
  readonly schema: unknown
  readonly value: unknown
  readonly base?: unknown
  readonly user?: unknown
  readonly secrets?: readonly SecretView[]
  readonly revision: number
}

/** The mirror snapshot the page renders from. */
export interface MirrorSnapshot {
  readonly status: 'idle' | 'loading' | 'ready'
  readonly view?: {
    readonly writable: boolean
    readonly hasDocument: boolean
    readonly namespaces: readonly NamespaceView[]
  }
  readonly error: string | null
}

/** Why a value is shown read-only. */
export type ReadOnlyReason =
  | 'expression'
  | 'array'
  | 'map'
  | 'object-union'
  | 'unsupported'
  | 'secret'

/** A scalar literal a projected enum menu can reproduce. */
export type ScalarLiteral = string | number | boolean

/** One rendered field. */
export interface FieldModel {
  readonly path: readonly string[]
  readonly label: string
  readonly description?: string
  readonly kind: 'boolean' | 'number' | 'string' | 'choice' | 'group' | 'expression' | 'unsupported'
  /** The effective value (schema default → composition base → user layer). */
  readonly value: unknown
  /** The inherited value the field returns to on reset. */
  readonly inherited: unknown
  /** The raw user layer names this field. */
  readonly explicit: boolean
  /** Explicit and equal to the inherited value. */
  readonly explicitDefault: boolean
  /** The schema or an enclosing group disables this field. */
  readonly disabled: boolean
  readonly reason?: ReadOnlyReason
  readonly secret: boolean
  readonly secretConfigured: boolean
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly choices?: readonly ScalarLiteral[]
  readonly children?: readonly FieldModel[]
}

/** The whole form for one row. */
export interface FormModel {
  readonly fields: readonly FieldModel[]
  /** Editable, non-secret scalar leaves. */
  readonly editable: readonly FieldModel[]
  /** The schema declares a scalar field, even if the current value is read-only. */
  readonly declaresEditable: boolean
  /** Explicit values that cannot travel in an export (expressions and containers). */
  readonly excluded: number
  /** Hidden schema fields with an explicit user value, counted for export. */
  readonly hiddenExcluded: number
  readonly expressions: number
  readonly unsupported: number
  readonly hasExplicit: boolean
}

/** One listed setup row. */
export interface SettingsRow {
  readonly id: string
  readonly name: string
  readonly revision: number
  readonly value: unknown
  readonly base: unknown
  readonly user: unknown
  readonly secrets: readonly SecretView[]
  readonly writable: boolean
  readonly model: FormModel
}

/** The page's derived view over one mirror snapshot. */
export interface SettingsView {
  readonly status: MirrorSnapshot['status']
  readonly writable: boolean
  /** The mirror holds a successful snapshot; export uses that last read. */
  readonly canExport: boolean
  /** A later read failed; `canExport` still uses the held successful snapshot. */
  readonly stale: boolean
  readonly error: string | null
  readonly rows: readonly SettingsRow[]
  /** Every setup namespace, listed or not, for import classification. */
  readonly knownRows: readonly SettingsRow[]
}

interface SchemaNode {
  readonly type?: string
  readonly meta?: {
    readonly default?: unknown
    readonly description?: string
    readonly min?: number
    readonly max?: number
    readonly step?: number
    readonly role?: string
    readonly hidden?: boolean
    readonly disabled?: boolean
  }
  readonly dict?: Readonly<Record<string, unknown>>
  readonly list?: readonly unknown[]
  readonly value?: unknown
}

interface SchemaEnvelope {
  readonly uid: unknown
  readonly refs: Readonly<Record<string, unknown>>
}

/** The stable, unambiguous draft/control key of one field path. */
export function pathKey(path: readonly string[]): string {
  // Escape the separator so a literal "group.limit" key cannot collide with
  // the nested group → limit path.
  return path.map((segment) => segment.replaceAll('%', '%25').replaceAll('/', '%2F')).join('/')
}

/** Whether `prefix` names an ancestor of `path`, or the path itself. */
function pathStartsWith(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((segment, index) => segment === path[index])
}

/** Whether a value is a plain data object (not an array or class instance). */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Whether a value is an unevaluated `!!js` expression kept whole by the mirror. */
export function isExpression(value: unknown): value is { readonly __jsExpr: string } {
  return isPlainObject(value) && typeof value.__jsExpr === 'string'
}

/** Read a nested value by its string path. */
export function getPath(value: unknown, path: readonly string[]): unknown {
  let current: unknown = value
  for (const key of path) {
    if (!isPlainObject(current) && !Array.isArray(current)) return undefined
    current = (current as Record<string, unknown>)[key]
  }
  return current
}

/** Whether a path exists independently of its value. */
export function hasPath(value: unknown, path: readonly string[]): boolean {
  if (path.length === 0) return value !== undefined
  const parent = getPath(value, path.slice(0, -1))
  if (Array.isArray(parent)) return Number(path[path.length - 1]) < parent.length
  return isPlainObject(parent) && Object.hasOwn(parent, path[path.length - 1] as string)
}

/** A human label derived from a schema key or a setup row id. */
export function humanize(key: string): string {
  const words = key.replaceAll('-', ' ').replaceAll('_', ' ').trim()
  return words === '' ? key : `${words.charAt(0).toUpperCase()}${words.slice(1)}`
}

/** The display name of one setup row, derived from its global row id. */
export function displayName(id: string): string {
  return humanize(id.startsWith(SETUP_PREFIX) ? id.slice(SETUP_PREFIX.length) : id)
}

/** Resolve one schema reference inside a serialized envelope. */
function nodeOf(envelope: SchemaEnvelope, ref: unknown): SchemaNode | undefined {
  if (typeof ref !== 'number' && typeof ref !== 'string') return undefined
  return envelope.refs[String(ref)] as SchemaNode | undefined
}

/** Whether a value is a JSON scalar a literal menu can reproduce. */
function isScalarLiteral(value: unknown): value is ScalarLiteral {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
}

/** Whether a schema node is a scalar literal union (an enum rendered as a menu). */
function literalsOf(
  envelope: SchemaEnvelope,
  node: SchemaNode,
): readonly ScalarLiteral[] | undefined {
  if (node.type === 'const') return isScalarLiteral(node.value) ? [node.value] : undefined
  if (node.type !== 'union') return undefined
  const values: ScalarLiteral[] = []
  for (const member of node.list ?? []) {
    const child = nodeOf(envelope, member)
    if (child?.type !== 'const' || !isScalarLiteral(child.value)) return undefined
    values.push(child.value)
  }
  return values.length === 0 ? undefined : values
}

/** Map a non-visit shape to its read-only reason. */
function unsupportedReason(node: SchemaNode, envelope: SchemaEnvelope): ReadOnlyReason {
  if (node.type === 'array') return 'array'
  if (node.type === 'dict') return 'map'
  if (node.type === 'union') {
    const members = (node.list ?? []).map((member) => nodeOf(envelope, member))
    return members.every((member) => member?.type === 'object') ? 'object-union' : 'unsupported'
  }
  return 'unsupported'
}

/** The configured state of a secret path, from the Host's redacted slot list. */
function secretConfigured(secrets: readonly SecretView[], path: readonly string[]): boolean {
  return secrets.some((secret) => secret.set && pathStartsWith(path, secret.path))
}

/** Whether a secret slot names this path or an ancestor of it. */
function secretAt(secrets: readonly SecretView[], path: readonly string[]): boolean {
  return secrets.some((secret) => pathStartsWith(path, secret.path))
}

/**
 * Build one row's form model from its projected schema and mirror layers.
 * @param namespace - the row view the settings mirror serves.
 * @returns the fields and the counts the page reports.
 */
export function buildFormModel(namespace: NamespaceView): FormModel {
  const editable: FieldModel[] = []
  let excluded = 0
  let expressions = 0
  let unsupported = 0
  let hasExplicit = false
  const secrets = namespace.secrets ?? []
  const empty = (): FormModel =>
    Object.freeze({
      fields: [],
      editable: [],
      declaresEditable: false,
      excluded: 0,
      hiddenExcluded: 0,
      expressions: 0,
      unsupported: 0,
      hasExplicit: false,
    })
  if (typeof namespace.schema !== 'object' || namespace.schema === null) return empty()
  const envelope = namespace.schema as Partial<SchemaEnvelope>
  if (typeof envelope.refs !== 'object' || envelope.refs === null) return empty()
  const schema = envelope as SchemaEnvelope
  const root = nodeOf(schema, schema.uid)
  const countHidden = (node: SchemaNode, path: readonly string[]): number => {
    let count = 0
    for (const [key, ref] of Object.entries(node.dict ?? {})) {
      const child = nodeOf(schema, ref)
      if (child === undefined) continue
      const childPath = [...path, key]
      if (child.meta?.hidden === true) {
        // Hidden fields never render, so the export must count them here.
        if (!secretAt(secrets, childPath) && hasPath(namespace.user, childPath)) count += 1
      } else if (child.type === 'object') {
        count += countHidden(child, childPath)
      }
    }
    return count
  }
  // The projection can hand an empty object for an inherited-only hidden root;
  // only a stored value counts as an exclusion.
  const hiddenRootStored =
    namespace.user !== undefined &&
    !(isPlainObject(namespace.user) && Object.keys(namespace.user).length === 0)
  const hiddenExcluded =
    root === undefined
      ? 0
      : root.meta?.hidden === true
        ? secretAt(secrets, []) || !hiddenRootStored || isExpression(namespace.user)
          ? 0
          : 1
        : countHidden(root, [])
  // A root secret slot or role covers every descendant; it never appears in a
  // child path, so carry it down instead of testing each path against it.
  const rootSecret = secretAt(secrets, []) || root?.meta?.role === 'secret'

  const declaresEditable = (node: SchemaNode, path: readonly string[]): boolean => {
    if (node.meta?.role === 'secret' || node.meta?.disabled === true || secretAt(secrets, path)) {
      return false
    }
    if (node.type === 'object') {
      return Object.entries(node.dict ?? {}).some(([key, ref]) => {
        const child = nodeOf(schema, ref)
        return (
          child !== undefined &&
          child.meta?.hidden !== true &&
          declaresEditable(child, [...path, key])
        )
      })
    }
    return (
      node.type === 'boolean' ||
      node.type === 'number' ||
      node.type === 'string' ||
      literalsOf(schema, node) !== undefined
    )
  }

  const fieldsOf = (
    node: SchemaNode,
    path: readonly string[],
    disabled: boolean,
    inheritedSecret: boolean,
  ): FieldModel[] => {
    const children: FieldModel[] = []
    for (const [key, ref] of Object.entries(node.dict ?? {})) {
      const child = nodeOf(schema, ref)
      if (child === undefined || child.meta?.hidden === true) continue
      children.push(...fieldOf(child, [...path, key], disabled, inheritedSecret))
    }
    return children
  }

  const fieldOf = (
    node: SchemaNode,
    path: readonly string[],
    inheritedDisabled: boolean,
    inheritedSecret: boolean,
  ): FieldModel[] => {
    const user = getPath(namespace.user, path)
    const value = getPath(namespace.value, path)
    const inherited = getPath(namespace.base, path)
    const explicit = hasPath(namespace.user, path)
    const secret = inheritedSecret || node.meta?.role === 'secret' || secretAt(secrets, path)
    const disabled = inheritedDisabled || node.meta?.disabled === true
    const label = humanize(path[path.length - 1] ?? '')
    const common = {
      path,
      label,
      ...(node.meta?.description === undefined ? {} : { description: node.meta.description }),
      value,
      inherited,
      explicit,
      explicitDefault:
        explicit &&
        (typeof user === 'boolean' || typeof user === 'number' || typeof user === 'string') &&
        user === inherited,
      disabled,
      secret,
      secretConfigured: secretConfigured(secrets, path),
    }
    if (secret) {
      return [{ ...common, kind: 'unsupported', reason: 'secret' }]
    }
    if (isExpression(user) || isExpression(value)) {
      expressions += 1
      return [{ ...common, kind: 'expression', reason: 'expression' }]
    }
    if (node.type === 'object') {
      return [
        {
          ...common,
          kind: 'group',
          children: fieldsOf(node, path, disabled, secret),
        },
      ]
    }
    const literals = literalsOf(schema, node)
    if (literals !== undefined) {
      return [{ ...common, kind: 'choice', choices: literals }]
    }
    if (node.type === 'boolean') return [{ ...common, kind: 'boolean' }]
    if (node.type === 'number') {
      return [
        {
          ...common,
          kind: 'number',
          ...(node.meta?.min === undefined ? {} : { min: node.meta.min }),
          ...(node.meta?.max === undefined ? {} : { max: node.meta.max }),
          ...(node.meta?.step === undefined ? {} : { step: node.meta.step }),
        },
      ]
    }
    if (node.type === 'string') return [{ ...common, kind: 'string' }]
    unsupported += 1
    return [{ ...common, kind: 'unsupported', reason: unsupportedReason(node, schema) }]
  }

  const flatten = (list: readonly FieldModel[]): void => {
    for (const field of list) {
      if (field.kind === 'group') {
        flatten(field.children ?? [])
        continue
      }
      if (field.explicit) hasExplicit = true
      if (field.kind === 'expression' || field.kind === 'unsupported') {
        if (field.explicit && !field.secret) excluded += 1
        continue
      }
      if (field.disabled) {
        if (field.explicit && !field.secret) excluded += 1
        continue
      }
      if (field.secret) continue
      editable.push(field)
    }
  }

  const fields: FieldModel[] = []
  const disabled = root?.meta?.disabled === true
  const declares = root !== undefined && !rootSecret && declaresEditable(root, [])
  if (root?.meta?.hidden === true) {
    // A hidden root exposes no child control or importable path; the row stays
    // known so import classifies it and export counts its hidden value.
    return Object.freeze({
      fields: [],
      editable: [],
      declaresEditable: false,
      excluded: 0,
      hiddenExcluded,
      expressions: 0,
      unsupported: 0,
      hasExplicit: false,
    })
  }
  if (!rootSecret && (isExpression(namespace.user) || isExpression(namespace.value))) {
    expressions += 1
    hasExplicit = isExpression(namespace.user)
    if (hasExplicit) excluded += 1
    return Object.freeze({
      fields: [],
      editable: [],
      declaresEditable: declares,
      excluded,
      hiddenExcluded,
      expressions,
      unsupported,
      hasExplicit,
    })
  }
  for (const [key, ref] of Object.entries(root?.dict ?? {})) {
    const node = nodeOf(schema, ref)
    if (node === undefined || node.meta?.hidden === true) continue
    const list = fieldOf(node, [key], disabled, rootSecret)
    fields.push(...list)
    flatten(list)
  }

  return Object.freeze({
    fields,
    editable,
    declaresEditable: declares,
    excluded,
    hiddenExcluded,
    expressions,
    unsupported,
    hasExplicit,
  })
}

/** Build the page view from one mirror snapshot. */
export function settingsView(snapshot: MirrorSnapshot): SettingsView {
  const view = snapshot.view
  // A failed refresh keeps the last successful view; export that held snapshot.
  // Only an initial read failure has no view and cannot export.
  const canExport = view !== undefined
  const stale = canExport && snapshot.error !== null
  if (view === undefined) {
    return {
      status: snapshot.status,
      writable: false,
      canExport: false,
      stale: false,
      error: snapshot.error,
      rows: [],
      knownRows: [],
    }
  }
  const rows: SettingsRow[] = []
  const knownRows: SettingsRow[] = []
  for (const namespace of view.namespaces) {
    if (!namespace.ns.startsWith(SETUP_PREFIX)) continue
    const model = buildFormModel(namespace)
    const settingsRow: SettingsRow = {
      id: namespace.ns,
      name: displayName(namespace.ns),
      revision: namespace.revision,
      value: namespace.value,
      base: namespace.base,
      user: namespace.user,
      secrets: namespace.secrets ?? [],
      writable: view.writable,
      model,
    }
    // Import classification keeps every setup namespace, so an unlisted row
    // (a root secret, or no editable field) is rejected rather than missing.
    knownRows.push(settingsRow)
    // A row is listed while its schema declares a supported field, even when a
    // current value (an expression) makes every field read-only: that row still
    // has an expression notice and export accounting to show.
    if (model.declaresEditable) rows.push(settingsRow)
  }
  rows.sort((left, right) => left.id.localeCompare(right.id))
  knownRows.sort((left, right) => left.id.localeCompare(right.id))
  return {
    status: snapshot.status,
    writable: view.writable,
    canExport,
    stale,
    error: snapshot.error,
    rows,
    knownRows,
  }
}

/** Whether a row matches a display-name or id search. */
export function matchesQuery(row: SettingsRow, query: string): boolean {
  const text = query.trim().toLowerCase()
  return text === '' || row.name.toLowerCase().includes(text) || row.id.toLowerCase().includes(text)
}

/** Whether a scalar value equals the field's effective value. */
export function sameScalar(field: FieldModel, value: unknown): boolean {
  if (field.kind === 'number') {
    return value === undefined
      ? field.value === undefined || field.value === null
      : typeof value === 'number' && value === field.value
  }
  return value === field.value
}

/** The explicit, editable, non-secret paths a value reset unsets. */
export function resetPaths(row: SettingsRow): readonly (readonly string[])[] {
  return row.model.editable.filter((field) => field.explicit).map((field) => field.path)
}
