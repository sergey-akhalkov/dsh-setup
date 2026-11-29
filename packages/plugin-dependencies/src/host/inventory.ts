/**
 * The committed dependency inventory's shape and structural validation. The
 * inventory is the single authoritative list; `pnpm gen` embeds the validated
 * value into the Host module, and `validate:repo` proves agreement with every
 * owning document. This module has no runtime imports so the scripts and the
 * Host share exactly one schema.
 */

/** One of the five comparison shapes. */
export type RowShape = 'release' | 'commit' | 'fork' | 'range' | 'presence'

/** The page's three groups. */
export type RowGroup = 'bundled' | 'runtime' | 'engine'

/** Where a refresh happens. */
export type UpdateClass = 'script' | 'edit' | 'machine'

/** Where a row's newest value comes from. */
export type Source =
  | { readonly kind: 'npm'; readonly package: string }
  | { readonly kind: 'pypi'; readonly package: string }
  | { readonly kind: 'github'; readonly repository: string }
  | { readonly kind: 'nodejs' }

/** One declared installation location a presence lookup may consult. */
export type PresenceLocationKind = 'path' | 'home-bin' | 'uv-tool-bin' | 'uv-tool-venv'

/** A command and the locations that may hold its executable. */
export interface PresenceSpec {
  readonly command: string
  readonly locations: readonly PresenceLocationKind[]
}

/** A fork's upstream identity and the bundled runtime dependency its NOTICE names. */
export interface ForkSpec {
  readonly upstream: string
  readonly notice: string
  readonly bundled: ReadonlyArray<{ readonly package: string; readonly version: string }>
}

/** The document that owns a row's value, and the readable field inside it. */
export interface Owner {
  readonly document: string
  readonly field?: string
}

/** The exact refresh instruction. */
export interface Update {
  readonly class: UpdateClass
  readonly command: string
  readonly followUp: readonly string[]
}

/** One inventory row. */
export interface InventoryRow {
  readonly id: string
  readonly name: string
  readonly group: RowGroup
  readonly shape: RowShape
  /** The installed/pinned value, or null when nothing is pinned. */
  readonly pinned: string | null
  /** The declared compatibility window for a release row, or the window itself for a range row. */
  readonly range?: string | null
  /** True for the one row whose range admits prerelease candidates. */
  readonly includePrerelease?: boolean
  /** The running runtime a range row measures; required for `range`. */
  readonly runtime?: 'dsh' | 'node'
  readonly source: Source
  readonly owner: Owner
  readonly update: Update
  /** One line on what makes the refresh risky. */
  readonly risk: string
  /** Present on a presence row, and optionally on a versioned row to report machine presence separately. */
  readonly presence?: PresenceSpec
  /** Present on a fork row. */
  readonly fork?: ForkSpec
  /** Package names a row stands for when another row's pin moves with it. */
  readonly covers?: Readonly<Record<string, string>>
}

/** One prerequisite the inventory promises to cover. */
export interface PrerequisiteCoverage {
  readonly id: string
  readonly document: string
  readonly command: string
}

/** Packages and host requirements deliberately left out, each with its reason. */
export interface Exclusions {
  readonly build: ReadonlyArray<{ readonly package: string; readonly reason: string }>
  readonly host: ReadonlyArray<{ readonly name: string; readonly reason: string }>
}

/** The whole document. */
export interface Inventory {
  readonly version: 1
  readonly prerequisiteCoverage: readonly PrerequisiteCoverage[]
  readonly exclusions: Exclusions
  readonly rows: readonly InventoryRow[]
}

const ROW_SHAPES: ReadonlySet<string> = new Set(['release', 'commit', 'fork', 'range', 'presence'])
const ROW_GROUPS: ReadonlySet<string> = new Set(['bundled', 'runtime', 'engine'])
const UPDATE_CLASSES: ReadonlySet<string> = new Set(['script', 'edit', 'machine'])
const LOCATION_KINDS: ReadonlySet<string> = new Set([
  'path',
  'home-bin',
  'uv-tool-bin',
  'uv-tool-venv',
])
const ROW_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const COMMIT = /^[0-9a-f]{40}$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown, at: string): string {
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error(`${at} must be a non-empty string`)
  return value
}

function optionalText(value: unknown, at: string): string | undefined {
  if (value === undefined || value === null) return undefined
  return text(value, at)
}

function documentPath(value: unknown, at: string): string {
  const path = text(value, at).replaceAll('\\', '/')
  if (path.startsWith('/') || /^[A-Za-z]:\//u.test(path) || path.split('/').includes('..')) {
    throw new Error(`${at} must be a repository-relative path: ${path}`)
  }
  return path
}

function stringList(value: unknown, at: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${at} must be a list`)
  return value.map((entry, index) => text(entry, `${at}[${String(index)}]`))
}

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], at: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`${at}: unknown field "${key}"`)
  }
}

function readSource(value: unknown, at: string, shape: RowShape): Source {
  if (!isRecord(value)) throw new Error(`${at} must be an object`)
  const kind = text(value.kind, `${at}.kind`)
  if (kind === 'npm' || kind === 'pypi') {
    onlyKeys(value, ['kind', 'package'], at)
    return { kind, package: text(value.package, `${at}.package`) }
  }
  if (kind === 'github') {
    onlyKeys(value, ['kind', 'repository'], at)
    const repository = text(value.repository, `${at}.repository`)
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository)) {
      throw new Error(`${at}.repository must be owner/repo: ${repository}`)
    }
    return { kind, repository }
  }
  if (kind === 'nodejs') {
    onlyKeys(value, ['kind'], at)
    if (shape !== 'range' && shape !== 'release') {
      throw new Error(`${at}: a nodejs source belongs to a range row`)
    }
    return { kind }
  }
  throw new Error(`${at}.kind must be npm, pypi, github, or nodejs`)
}

function readPresence(value: unknown, at: string): PresenceSpec {
  if (!isRecord(value)) throw new Error(`${at} must be an object`)
  onlyKeys(value, ['command', 'locations'], at)
  const command = text(value.command, `${at}.command`)
  if (!/^[A-Za-z0-9._-]+$/u.test(command))
    throw new Error(`${at}.command is not a plain command name`)
  const locations = stringList(value.locations, `${at}.locations`)
  for (const location of locations) {
    if (!LOCATION_KINDS.has(location))
      throw new Error(`${at}.locations: unknown location "${location}"`)
  }
  if (locations.length === 0) throw new Error(`${at}.locations must not be empty`)
  return { command, locations: locations as PresenceLocationKind[] }
}

function readFork(value: unknown, at: string): ForkSpec {
  if (!isRecord(value)) throw new Error(`${at} must be an object`)
  onlyKeys(value, ['upstream', 'notice', 'bundled'], at)
  const bundled = value.bundled
  if (!Array.isArray(bundled)) throw new Error(`${at}.bundled must be a list`)
  return {
    upstream: text(value.upstream, `${at}.upstream`),
    notice: documentPath(value.notice, `${at}.notice`),
    bundled: bundled.map((entry, index) => {
      const entryAt = `${at}.bundled[${String(index)}]`
      if (!isRecord(entry)) throw new Error(`${entryAt} must be an object`)
      onlyKeys(entry, ['package', 'version'], entryAt)
      return {
        package: text(entry.package, `${entryAt}.package`),
        version: text(entry.version, `${entryAt}.version`),
      }
    }),
  }
}

function readRow(value: unknown, index: number): InventoryRow {
  const at = `rows[${String(index)}]`
  if (!isRecord(value)) throw new Error(`${at} must be an object`)
  onlyKeys(
    value,
    [
      'id',
      'name',
      'group',
      'shape',
      'pinned',
      'range',
      'includePrerelease',
      'runtime',
      'source',
      'owner',
      'update',
      'risk',
      'presence',
      'fork',
      'covers',
    ],
    at,
  )
  const id = text(value.id, `${at}.id`)
  if (!ROW_ID.test(id)) throw new Error(`${at}.id must be kebab-case: ${id}`)
  const group = text(value.group, `${at}.group`)
  if (!ROW_GROUPS.has(group)) throw new Error(`${at}.group must be bundled, runtime, or engine`)
  const shape = text(value.shape, `${at}.shape`) as RowShape
  if (!ROW_SHAPES.has(shape)) throw new Error(`${at}.shape must be one of the five shapes`)
  const source = readSource(value.source, `${at}.source`, shape)

  if (!isRecord(value.owner)) throw new Error(`${at}.owner must be an object`)
  onlyKeys(value.owner, ['document', 'field'], `${at}.owner`)
  const owner: Owner = {
    document: documentPath(value.owner.document, `${at}.owner.document`),
    ...(value.owner.field === undefined
      ? {}
      : { field: text(value.owner.field, `${at}.owner.field`) }),
  }

  if (!isRecord(value.update)) throw new Error(`${at}.update must be an object`)
  onlyKeys(value.update, ['class', 'command', 'followUp'], `${at}.update`)
  const updateClass = text(value.update.class, `${at}.update.class`)
  if (!UPDATE_CLASSES.has(updateClass)) {
    throw new Error(`${at}.update.class must be script, edit, or machine`)
  }
  const update: Update = {
    class: updateClass as UpdateClass,
    command: text(value.update.command, `${at}.update.command`),
    followUp: stringList(value.update.followUp, `${at}.update.followUp`),
  }

  const pinned =
    value.pinned === null || value.pinned === undefined ? null : text(value.pinned, `${at}.pinned`)
  const range = optionalText(value.range, `${at}.range`) ?? null
  if (value.includePrerelease !== undefined && typeof value.includePrerelease !== 'boolean') {
    throw new Error(`${at}.includePrerelease must be a boolean`)
  }
  const runtime = value.runtime
  if (runtime !== undefined && runtime !== 'dsh' && runtime !== 'node') {
    throw new Error(`${at}.runtime must be dsh or node`)
  }

  if (shape === 'commit' && (pinned === null || !COMMIT.test(pinned))) {
    throw new Error(`${at}.pinned must be a 40-hex commit`)
  }
  if (shape === 'presence' && pinned !== null) throw new Error(`${at}: a presence row is unpinned`)
  if (shape === 'range') {
    if (range === null) throw new Error(`${at}.range is required for a range row`)
    if (runtime === undefined) throw new Error(`${at}.runtime is required for a range row`)
    if (pinned !== null)
      throw new Error(`${at}: a range row compares the running runtime, not a pin`)
  }
  if (shape === 'fork' && value.fork === undefined) throw new Error(`${at}.fork is required`)
  if (value.fork !== undefined && shape !== 'fork')
    throw new Error(`${at}.fork belongs to a fork row`)

  const presence =
    value.presence === undefined ? undefined : readPresence(value.presence, `${at}.presence`)
  if (shape === 'presence' && presence === undefined) {
    throw new Error(`${at}.presence is required for a presence row`)
  }
  if (value.covers !== undefined) {
    if (!isRecord(value.covers)) throw new Error(`${at}.covers must be an object`)
    for (const [name, version] of Object.entries(value.covers)) {
      text(name, `${at}.covers key`)
      text(version, `${at}.covers.${name}`)
    }
  }

  return {
    id,
    name: text(value.name, `${at}.name`),
    group: group as RowGroup,
    shape,
    pinned,
    ...(range === null ? {} : { range }),
    ...(value.includePrerelease === undefined
      ? {}
      : { includePrerelease: value.includePrerelease as boolean }),
    ...(runtime === undefined ? {} : { runtime: runtime as 'dsh' | 'node' }),
    source,
    owner,
    update,
    risk: text(value.risk, `${at}.risk`),
    ...(presence === undefined ? {} : { presence }),
    ...(value.fork === undefined ? {} : { fork: readFork(value.fork, `${at}.fork`) }),
    ...(value.covers === undefined
      ? {}
      : {
          covers: Object.fromEntries(
            Object.entries(value.covers).map(([name, version]) => [
              name,
              text(version, `${at}.covers.${name}`),
            ]),
          ),
        }),
  }
}

/** Validate and detach an inventory document; throws with the exact field path. */
export function readInventory(value: unknown): Inventory {
  if (!isRecord(value)) throw new Error('dependencies.yml must be an object')
  onlyKeys(value, ['version', 'prerequisiteCoverage', 'exclusions', 'rows'], 'inventory')
  if (value.version !== 1) throw new Error('inventory.version must be 1')
  if (!Array.isArray(value.rows)) throw new Error('inventory.rows must be a list')
  const ids = new Set<string>()
  const rows = value.rows.map((entry, index) => {
    const row = readRow(entry, index)
    if (ids.has(row.id)) throw new Error(`duplicate row id "${row.id}"`)
    ids.add(row.id)
    return row
  })

  if (!Array.isArray(value.prerequisiteCoverage)) {
    throw new Error('inventory.prerequisiteCoverage must be a list')
  }
  const coverage = value.prerequisiteCoverage.map((entry, index) => {
    const at = `prerequisiteCoverage[${String(index)}]`
    if (!isRecord(entry)) throw new Error(`${at} must be an object`)
    onlyKeys(entry, ['id', 'document', 'command'], at)
    return {
      id: text(entry.id, `${at}.id`),
      document: documentPath(entry.document, `${at}.document`),
      command: text(entry.command, `${at}.command`),
    }
  })

  if (!isRecord(value.exclusions)) throw new Error('inventory.exclusions must be an object')
  onlyKeys(value.exclusions, ['build', 'host'], 'inventory.exclusions')
  if (!Array.isArray(value.exclusions.build))
    throw new Error('inventory.exclusions.build must be a list')
  if (!Array.isArray(value.exclusions.host))
    throw new Error('inventory.exclusions.host must be a list')
  const build = value.exclusions.build.map((entry, index) => {
    const at = `inventory.exclusions.build[${String(index)}]`
    if (!isRecord(entry)) throw new Error(`${at} must be an object`)
    onlyKeys(entry, ['package', 'reason'], at)
    return {
      package: text(entry.package, `${at}.package`),
      reason: text(entry.reason, `${at}.reason`),
    }
  })
  const host = value.exclusions.host.map((entry, index) => {
    const at = `inventory.exclusions.host[${String(index)}]`
    if (!isRecord(entry)) throw new Error(`${at} must be an object`)
    onlyKeys(entry, ['name', 'reason'], at)
    return { name: text(entry.name, `${at}.name`), reason: text(entry.reason, `${at}.reason`) }
  })

  return {
    version: 1,
    prerequisiteCoverage: coverage,
    exclusions: { build, host },
    rows,
  }
}
