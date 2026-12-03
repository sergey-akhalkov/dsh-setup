/**
 * Dependency-inventory validation: derives the required upstream set from the
 * owning documents, proves every derived upstream has exactly one row, and
 * fails when a row's pin disagrees with the document that owns it. Runs fully
 * offline. The inventory schema itself lives in the plugin package so the Host
 * and this validator share one definition.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import {
  type Inventory,
  type InventoryRow,
  readInventory,
} from '../../packages/plugin-dependencies/src/host/inventory.ts'
import {
  formatVersion,
  normalizeRange,
  validVersionText,
} from '../../packages/plugin-dependencies/src/host/version.ts'

/** Repository path of the one inventory document. */
export const INVENTORY_PATH = 'packages/plugin-dependencies/dependencies.yml'

/** The generated data module the Host imports. */
export const INVENTORY_MODULE_PATH = 'packages/plugin-dependencies/src/host/inventory.generated.ts'

/** Read-only view of the repository the checker needs. */
export interface RepoSource {
  /** File text, or undefined when the path does not exist. */
  read(path: string): string | undefined
  /** Direct child names of a directory, or an empty list when it does not exist. */
  list(directory: string): string[]
}

/** A filesystem-backed source rooted at the repository. */
export function createFileRepo(root: string): RepoSource {
  const absolute = (path: string): string => resolve(root, path)
  return {
    read(path) {
      try {
        return readFileSync(absolute(path), 'utf8')
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ENOTDIR') return undefined
        throw error
      }
    },
    list(directory) {
      try {
        return readdirSync(absolute(directory))
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ENOTDIR') return []
        throw error
      }
    },
  }
}

/**
 * Read through a repository view with proposed files shadowing the disk.
 * Generation validates the bundle it is about to write, not the tree it replaces.
 */
export function overlayRepo(base: RepoSource, proposed: ReadonlyMap<string, string>): RepoSource {
  const proposedChildren = new Map<string, Set<string>>()
  for (const path of proposed.keys()) {
    const parts = path.replaceAll('\\', '/').split('/')
    for (let index = 1; index < parts.length; index += 1) {
      const parent = parts.slice(0, index).join('/')
      const children = proposedChildren.get(parent) ?? new Set<string>()
      children.add(parts[index] ?? '')
      proposedChildren.set(parent, children)
    }
  }
  return {
    read(path) {
      const normalized = path.replaceAll('\\', '/')
      return proposed.get(normalized) ?? base.read(path)
    },
    list(directory) {
      const normalized = directory.replaceAll('\\', '/')
      return [...new Set([...base.list(directory), ...(proposedChildren.get(normalized) ?? [])])]
    },
  }
}

/** Parse the committed inventory, or throw with the YAML/schema message. */
export function loadInventory(text: string): Inventory {
  return readInventory(parseYaml(text))
}

/** Render the Host's generated data module from the parsed inventory. */
export function renderInventoryModule(inventory: Inventory): string {
  const data = JSON.stringify(inventory, null, 2)
  return `// Generated from dependencies.yml by scripts/generate.ts; do not edit.
import type { Inventory } from './inventory.js'

export const INVENTORY: Inventory = ${data}
`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readJson(repo: RepoSource, path: string): unknown {
  const text = repo.read(path)
  if (text === undefined) throw new Error(`${path} is missing`)
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${path} is not valid JSON`)
  }
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${field} must be an object`)
  return value
}

function packageDirs(repo: RepoSource): string[] {
  return repo.list('packages').filter((name) => !name.startsWith('.'))
}

/** One workspace package manifest and its repository path. */
interface WorkspaceManifest {
  readonly path: string
  readonly name: string
  readonly dependencies: Readonly<Record<string, string>>
  readonly devDependencies: Readonly<Record<string, string>>
}

function workspaceManifests(repo: RepoSource): WorkspaceManifest[] {
  const manifests: WorkspaceManifest[] = []
  for (const directory of packageDirs(repo)) {
    const path = `packages/${directory}/package.json`
    const text = repo.read(path)
    if (text === undefined) continue
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      throw new Error(`${path} is not valid JSON`)
    }
    const manifest = asRecord(value, path)
    if (typeof manifest.name !== 'string') throw new Error(`${path}: name is missing`)
    manifests.push({
      path,
      name: manifest.name,
      dependencies: isRecord(manifest.dependencies)
        ? (manifest.dependencies as Record<string, string>)
        : {},
      devDependencies: isRecord(manifest.devDependencies)
        ? (manifest.devDependencies as Record<string, string>)
        : {},
    })
  }
  return manifests
}

/** A row keyed by the third-party package it describes. */
/** True when the command appears as complete tokens, not inside a longer token. */
function containsCommand(document: string, command: string): boolean {
  const token = /[A-Za-z0-9_@./=~-]/u
  let index = document.indexOf(command)
  while (index !== -1) {
    const before = index === 0 ? '' : (document[index - 1] ?? '')
    const after = document[index + command.length] ?? ''
    if ((before === '' || !token.test(before)) && (after === '' || !token.test(after))) {
      return true
    }
    index = document.indexOf(command, index + 1)
  }
  return false
}

function rowForPackage(rows: readonly InventoryRow[], name: string): InventoryRow[] {
  return rows.filter((row) => {
    if (row.source.kind === 'npm' || row.source.kind === 'pypi') return row.source.package === name
    if (row.source.kind === 'github') return false
    return false
  })
}

function rowForRepository(rows: readonly InventoryRow[], repository: string): InventoryRow[] {
  return rows.filter((row) => row.source.kind === 'github' && row.source.repository === repository)
}

function short(value: string, limit = 24): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}…`
}

/**
 * Check one inventory against the repository documents.
 * @param inventory - parsed inventory.
 * @param repo - repository view.
 * @returns human-readable problems; an empty list is a pass.
 */
export function checkDependencies(inventory: Inventory, repo: RepoSource): string[] {
  const problems: string[] = []
  const fail = (message: string): void => {
    problems.push(message)
  }

  const rows = inventory.rows
  const rowById = new Map(rows.map((row) => [row.id, row]))

  // Row-level shape and display checks.
  for (const row of rows) {
    const where = `row "${row.id}"`
    if (repo.read(row.owner.document) === undefined) {
      fail(`${where}: owning document "${row.owner.document}" is missing`)
    }
    if (row.shape === 'release') {
      if (row.pinned !== null && !validVersionText(row.pinned)) {
        fail(`${where}: pinned "${row.pinned}" is not a version`)
      }
      if (
        row.range !== undefined &&
        row.range !== null &&
        normalizeRange(row.range) === undefined
      ) {
        fail(`${where}: range "${row.range}" is not one of the accepted forms`)
      }
      if (row.pinned !== null && !row.update.command.includes('{target}')) {
        fail(`${where}: update command does not name {target}`)
      }
    }
    if (row.shape === 'fork') {
      if (row.pinned === null || !validVersionText(row.pinned)) {
        fail(`${where}: fork pin is not a version`)
      }
      if (row.fork === undefined) fail(`${where}: fork metadata is missing`)
      if (row.pinned !== null && !row.update.command.includes('{target}')) {
        fail(`${where}: update command does not name {target}`)
      }
    }
    if (row.shape === 'commit') {
      if (row.pinned === null || !/^[0-9a-f]{40}$/u.test(row.pinned)) {
        fail(`${where}: commit pin is not 40 hex characters`)
      }
      if (!row.update.command.includes('{target}')) {
        fail(`${where}: update command does not name {target}`)
      }
    }
    if (row.shape === 'range') {
      if (
        row.range === undefined ||
        row.range === null ||
        normalizeRange(row.range) === undefined
      ) {
        fail(`${where}: range "${row.range ?? ''}" is not one of the accepted forms`)
      }
      if (!row.update.command.includes('{range}')) {
        fail(`${where}: update command does not name {range}`)
      }
    }
    if (row.shape === 'presence' && row.presence === undefined) {
      fail(`${where}: presence locations are missing`)
    }
    if (row.includePrerelease === true && !(row.shape === 'range' && row.runtime === 'dsh')) {
      fail(`${where}: includePrerelease is reserved for the DSH engine row`)
    }
  }

  // 1. Provenance locks: one row per lock, pinned at the lock's upstream version.
  for (const directory of packageDirs(repo)) {
    const packageDir = `packages/${directory}`
    for (const file of repo.list(packageDir).filter((name) => name.endsWith('.lock.json'))) {
      const path = `${packageDir}/${file}`
      try {
        const lock = asRecord(readJson(repo, path), path)
        const upstream = asRecord(lock.upstream, `${path}.upstream`)
        const version = asRecord(upstream, `${path}.upstream`).version
        if (typeof version !== 'string' || !validVersionText(version)) {
          fail(`${path}: upstream.version is not a version`)
          continue
        }
        const matching = rows.filter((row) => row.owner.document === path)
        if (matching.length === 0) {
          fail(`${path}: derived provenance upstream ${short(version)} has no inventory row`)
          continue
        }
        if (matching.length > 1) {
          fail(`${path}: more than one row owns this lock`)
        }
        for (const row of matching) {
          if (row.pinned !== version) {
            fail(
              `${path}: lock version ${version} disagrees with row "${row.id}" pin ${row.pinned ?? 'none'}`,
            )
          }
          if (row.source.kind !== 'github') {
            fail(`${path}: provenance row "${row.id}" must name the locked GitHub repository`)
          } else if (typeof upstream.repository !== 'string') {
            fail(`${path}: upstream.repository is missing`)
          } else if (
            row.source.repository !== upstream.repository.replace(/^https:\/\/github\.com\//u, '')
          ) {
            fail(`${path}: upstream.repository disagrees with row "${row.id}" source`)
          }
        }
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error))
      }
    }
  }

  // 2. Git bundle specifications: each pinned spec is a commit row.
  try {
    const dsh = asRecord(readJson(repo, 'dsh.json'), 'dsh.json')
    const installBundles = asRecord(dsh.installBundles, 'dsh.json.installBundles')
    const git = installBundles.git
    if (!Array.isArray(git)) throw new Error('dsh.json.installBundles.git must be a list')
    for (const spec of git) {
      if (typeof spec !== 'string')
        throw new Error('dsh.json.installBundles.git entry must be a string')
      const match = /^(?:github:)?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([0-9a-f]{40})$/u.exec(spec)
      if (match === null) throw new Error(`dsh.json: git bundle spec is not commit-pinned: ${spec}`)
      const repository = match[1] ?? ''
      const commit = match[2] ?? ''
      const matching = rowForRepository(rows, repository).filter((row) => row.shape === 'commit')
      if (matching.length === 0) {
        fail(`dsh.json: derived git upstream ${repository} has no commit row`)
        continue
      }
      if (matching.length > 1) {
        fail(
          `dsh.json: derived git upstream ${repository} has ${String(matching.length)} commit rows`,
        )
        continue
      }
      for (const row of matching) {
        if (row.pinned !== commit) {
          fail(
            `dsh.json: git pin ${commit} disagrees with row "${row.id}" pin ${row.pinned ?? 'none'}`,
          )
        }
      }
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }

  // 3. Setup owner-default pins: each `name==version` or `name@version` has a row.
  const defaultsText = repo.read('packages/setup/defaults.yml')
  if (defaultsText !== undefined) {
    let pins = new Map<string, PinRegistry>()
    try {
      pins = collectDefaultsPins(parseYaml(defaultsText))
    } catch (error) {
      fail(`packages/setup/defaults.yml: ${error instanceof Error ? error.message : String(error)}`)
    }
    for (const [pin, registry] of pins) {
      const separator = pin.lastIndexOf('@')
      const name = pin.slice(0, separator)
      const version = pin.slice(separator + 1)
      const matching = rowForPackage(rows, name)
      if (matching.length === 0) {
        fail(`packages/setup/defaults.yml: derived pin ${name} has no inventory row`)
        continue
      }
      if (matching.length > 1) {
        fail(`packages/setup/defaults.yml: derived pin ${name} has ${String(matching.length)} rows`)
        continue
      }
      for (const row of matching) {
        // `name==version` is a PyPI install; `name@version` is npm. A row on
        // the other registry would check the wrong upstream.
        if (row.source.kind !== registry) {
          fail(
            `packages/setup/defaults.yml: pin ${name} is a ${registry} install, row "${row.id}" uses the ${row.source.kind} registry`,
          )
        }
        if (row.pinned !== version) {
          fail(
            `packages/setup/defaults.yml: pin ${name} ${version} disagrees with row "${row.id}" pin ${row.pinned ?? 'none'}`,
          )
        }
      }
    }
    // Every row that claims a defaults-owned pin still needs an active,
    // parsed declaration; a YAML comment is not an install argument.
    for (const row of rows.filter(
      (candidate) => candidate.owner.document === 'packages/setup/defaults.yml',
    )) {
      if (
        row.pinned === null ||
        (row.source.kind !== 'npm' && row.source.kind !== 'pypi') ||
        !validVersionText(row.pinned)
      ) {
        continue
      }
      if (!pins.has(`${row.source.package}@${row.pinned}`)) {
        fail(
          `packages/setup/defaults.yml: row "${row.id}" claims ${row.source.package} ${row.pinned} but the document has no such pin`,
        )
      }
    }
  } else {
    fail('packages/setup/defaults.yml is missing')
  }

  // 4. Engine and toolchain ranges from dsh.json and the root package.json.
  try {
    const dsh = asRecord(readJson(repo, 'dsh.json'), 'dsh.json')
    const root = asRecord(readJson(repo, 'package.json'), 'package.json')
    const engines = asRecord(root.engines, 'package.json.engines')
    const engineRange = dsh.enginesDsh
    const nodeRange = engines.node
    const pnpmRange = engines.pnpm
    const packageManager = root.packageManager
    if (typeof engineRange !== 'string' || normalizeRange(engineRange) === undefined) {
      fail('dsh.json: enginesDsh is not an accepted range')
    }
    if (typeof nodeRange !== 'string' || normalizeRange(nodeRange) === undefined) {
      fail('package.json: engines.node is not an accepted range')
    }
    if (typeof pnpmRange !== 'string' || normalizeRange(pnpmRange) === undefined) {
      fail('package.json: engines.pnpm is not an accepted range')
    }
    if (
      typeof packageManager !== 'string' ||
      !/^pnpm@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(packageManager)
    ) {
      fail('package.json: packageManager is not a pinned pnpm version')
    }
    const rangeRows = rows.filter((row) => row.shape === 'range')
    const enginesOfRuntime = (runtime: 'dsh' | 'node'): InventoryRow[] =>
      rangeRows.filter((row) => row.runtime === runtime)
    const engineRows = enginesOfRuntime('dsh')
    if (engineRows.length !== 1) {
      fail(
        `dsh.json: derived engine range has ${String(engineRows.length)} rows; exactly one row must own it`,
      )
    }
    const engine = engineRows[0]
    if (engine !== undefined && engine.range !== engineRange) {
      fail(
        `dsh.json: enginesDsh ${String(engineRange)} disagrees with row "${engine.id}" range ${String(engine.range)}`,
      )
    }
    const nodeRows = enginesOfRuntime('node')
    if (nodeRows.length !== 1) {
      fail(
        `package.json: derived Node range has ${String(nodeRows.length)} rows; exactly one row must own it`,
      )
    }
    const node = nodeRows[0]
    if (node !== undefined && node.range !== nodeRange) {
      fail(
        `package.json: engines.node ${String(nodeRange)} disagrees with row "${node.id}" range ${String(node.range)}`,
      )
    }
    if (typeof packageManager === 'string') {
      const version = packageManager.slice('pnpm@'.length)
      const pnpm = rowForPackage(rows, 'pnpm').filter((row) => row.shape === 'release')
      if (pnpm.length !== 1) {
        fail(
          `package.json: derived pnpm pin has ${String(pnpm.length)} rows; exactly one row must own it`,
        )
      }
      for (const row of pnpm) {
        if (row.source.kind !== 'npm' || row.source.package !== 'pnpm') {
          fail(
            `package.json: packageManager installs pnpm from npm, but row "${row.id}" reads its source from ${row.source.kind}`,
          )
        }
        if (row.pinned !== version) {
          fail(
            `package.json: packageManager ${version} disagrees with row "${row.id}" pin ${row.pinned ?? 'none'}`,
          )
        }
        if (row.range === undefined || row.range !== pnpmRange) {
          fail(
            `package.json: engines.pnpm ${String(pnpmRange)} disagrees with row "${row.id}" range ${String(row.range ?? 'none')}`,
          )
        }
      }
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }

  // 5. NOTICE forks: the fork version and its bundled runtime dependency.
  for (const directory of packageDirs(repo)) {
    const path = `packages/${directory}/NOTICE`
    const text = repo.read(path)
    if (text === undefined) continue
    const version = /\bversion\s*`([^`]+)`/u.exec(text)?.[1]
    const provider = /\bprovider\s*`([^`]+)`/u.exec(text)?.[1]
    const bundled = [...text.matchAll(/pinned npm release\s+`([^`]+)`\s+`([^`]+)`/gu)].map(
      (match) => ({ package: match[1] ?? '', version: match[2] ?? '' }),
    )
    if (version === undefined || provider === undefined) {
      fail(`${path}: NOTICE does not declare a provider version`)
      continue
    }
    const matching = rows.filter((row) => row.shape === 'fork' && row.owner.document === path)
    if (matching.length === 0) {
      fail(`${path}: derived fork ${provider} ${version} has no inventory row`)
      continue
    }
    if (matching.length > 1) {
      fail(
        `${path}: derived fork ${provider} has ${String(matching.length)} rows; exactly one must own it`,
      )
      continue
    }
    for (const row of matching) {
      if (row.pinned !== version) {
        fail(
          `${path}: NOTICE version ${version} disagrees with row "${row.id}" pin ${row.pinned ?? 'none'}`,
        )
      }
      if (row.fork === undefined || row.fork.upstream !== provider) {
        fail(`${path}: NOTICE provider ${provider} disagrees with row "${row.id}" fork upstream`)
        continue
      }
      if (row.fork.notice !== path) {
        fail(`${path}: row "${row.id}" fork notice names ${row.fork.notice}`)
      }
      // Both directions: a row's claimed bundled dependency needs a NOTICE
      // declaration, and every NOTICE declaration needs a row entry.
      for (const entry of row.fork.bundled) {
        const declaration = bundled.find((candidate) => candidate.package === entry.package)
        if (declaration === undefined) {
          fail(
            `${path}: row "${row.id}" claims bundled ${entry.package} ${entry.version} but NOTICE has no such declaration`,
          )
        } else if (declaration.version !== entry.version) {
          fail(
            `${path}: NOTICE bundled ${entry.package} ${declaration.version} disagrees with row "${row.id}" (${entry.version})`,
          )
        }
      }
      for (const declaration of bundled) {
        if (!row.fork.bundled.some((entry) => entry.package === declaration.package)) {
          fail(
            `${path}: NOTICE bundled ${declaration.package} ${declaration.version} has no entry in row "${row.id}"`,
          )
        }
      }
    }
  }

  // 6. Production dependencies of every shipped/workspace package.
  const production = new Map<string, Set<string>>()
  const declaringManifests = new Map<string, Set<string>>()
  for (const manifest of workspaceManifests(repo)) {
    for (const [name, version] of Object.entries(manifest.dependencies)) {
      if (name.startsWith('@dsh-studio/')) continue
      const versions = production.get(name) ?? new Set<string>()
      versions.add(version)
      production.set(name, versions)
      const paths = declaringManifests.get(name) ?? new Set<string>()
      paths.add(manifest.path)
      declaringManifests.set(name, paths)
    }
  }
  for (const [name, versions] of production) {
    const byPackage = rowForPackage(rows, name)
    const covered = rows.filter((row) => row.covers?.[name] !== undefined)
    const matched = [...byPackage, ...covered]
    if (matched.length === 0) {
      fail(`derived production dependency ${name} has no inventory row and no covering row`)
      continue
    }
    if (matched.length > 1) {
      fail(
        `derived production dependency ${name} has ${String(matched.length)} rows; exactly one row must own it`,
      )
      continue
    }
    const row = matched[0] as InventoryRow
    if (byPackage.length === 1 && !declaringManifests.get(name)?.has(row.owner.document)) {
      fail(
        `production dependency ${name}: row "${row.id}" owner ${row.owner.document} does not declare it`,
      )
    }
    if (byPackage.length === 1 && row.source.kind !== 'npm') {
      fail(
        `production dependency ${name}: row "${row.id}" uses the ${row.source.kind} registry, not npm`,
      )
    }
    for (const version of versions) {
      if (byPackage.length === 1) {
        const declaredVersionRange = normalizeRange(version)
        if (validVersionText(version)) {
          if (row.pinned !== version) {
            fail(
              `production dependency ${name} declares ${version}, row "${row.id}" pins ${row.pinned ?? 'none'}`,
            )
          }
        } else if (declaredVersionRange !== undefined) {
          const declaredRange =
            row.range === undefined || row.range === null ? undefined : normalizeRange(row.range)
          if (
            declaredRange === undefined ||
            formatRange(declaredRange) !== formatRange(declaredVersionRange)
          ) {
            fail(
              `production dependency ${name} declares range ${version}, row "${row.id}" declares ${row.range ?? 'none'}`,
            )
          }
        } else {
          fail(`production dependency ${name} declares unsupported version syntax ${version}`)
        }
      } else {
        const coveredVersion = row.covers?.[name]
        if (coveredVersion !== version) {
          fail(
            `production dependency ${name} declares ${version}, covering row "${row.id}" records ${String(coveredVersion)}`,
          )
        }
      }
    }
  }

  // The Schemastery baseline comes from the shipped copy; an absent or
  // malformed manifest must fail instead of silently skipping the comparison.
  const schemastery = rows.find(
    (row) => row.source.kind === 'npm' && row.source.package === '@deepseek-ai/schemastery',
  )
  if (schemastery !== undefined) {
    const path = 'packages/setup/node_modules/@deepseek-ai/schemastery/package.json'
    const text = repo.read(path)
    if (text === undefined) {
      fail(`vendored package @deepseek-ai/schemastery is missing at ${path}`)
    } else {
      let manifest: unknown
      try {
        manifest = JSON.parse(text)
      } catch {
        fail(`${path} is not valid JSON`)
      }
      if (manifest !== undefined) {
        if (!isRecord(manifest)) {
          fail(`${path} must be an object`)
        } else {
          if (manifest.name !== '@deepseek-ai/schemastery') {
            fail(`${path}: name is not @deepseek-ai/schemastery`)
          }
          if (typeof manifest.version !== 'string' || !validVersionText(manifest.version)) {
            fail(`${path}: version is missing or not a version`)
          } else if (schemastery.pinned !== manifest.version) {
            fail(
              `vendored package @deepseek-ai/schemastery ${manifest.version} disagrees with row "${schemastery.id}" baseline ${String(schemastery.pinned ?? 'none')}`,
            )
          }
        }
      }
    }
  }

  // 6b. Vendored baselines: a vendored copy's concrete version is the row's baseline.
  const vendored = vendoredPackages(repo)
  for (const [name, version] of vendored) {
    if (!production.has(name)) continue
    const matching = [
      ...rowForPackage(rows, name),
      ...rows.filter((row) => row.covers?.[name] !== undefined),
    ]
    if (matching.length !== 1) continue
    const row = matching[0] as InventoryRow
    const actual = row.covers?.[name] ?? row.pinned
    if (actual !== version) {
      fail(
        `vendored package ${name} ${version} disagrees with row "${row.id}" baseline ${String(actual ?? 'none')}`,
      )
    }
  }

  // 7. Declared prerequisite coverage: every entry has a row and the row's document still names the command.
  const coverageIds = new Set<string>()
  for (const entry of inventory.prerequisiteCoverage) {
    coverageIds.add(entry.id)
    const row = rowById.get(entry.id)
    if (row === undefined) {
      fail(`prerequisite coverage "${entry.id}" has no inventory row`)
      continue
    }
    if (row.owner.document !== entry.document) {
      fail(
        `prerequisite coverage "${entry.id}" names ${entry.document}, row owner is ${row.owner.document}`,
      )
    }
    const document = repo.read(entry.document)
    if (document === undefined) {
      fail(`prerequisite coverage "${entry.id}": ${entry.document} is missing`)
    } else if (!containsCommand(document, entry.command)) {
      fail(
        `prerequisite coverage "${entry.id}": ${entry.document} no longer contains its command "${entry.command}" as complete tokens`,
      )
    }
  }
  for (const row of rows.filter((candidate) => candidate.shape === 'presence')) {
    if (!coverageIds.has(row.id)) {
      fail(`row "${row.id}" is a documented prerequisite but is missing from prerequisite coverage`)
    }
  }

  // Documented OpenSpec CLI drift: the document command, the CLI row, and the
  // vendored assets are one version, and the coverage entry must exist.
  const cliCoverage = inventory.prerequisiteCoverage.find((entry) => entry.id === 'openspec-cli')
  if (cliCoverage === undefined) {
    fail('prerequisite coverage "openspec-cli" is missing')
  } else {
    const commandVersion = /@fission-ai\/openspec@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/u.exec(
      cliCoverage.command,
    )?.[1]
    const document = repo.read(cliCoverage.document)
    const documentVersion =
      document === undefined
        ? undefined
        : /npm install -g @fission-ai\/openspec@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/u.exec(
            document,
          )?.[1]
    if (commandVersion === undefined) {
      fail('prerequisite coverage "openspec-cli": the documented command does not name a version')
    } else if (documentVersion === undefined) {
      fail(
        `prerequisite coverage "openspec-cli": ${cliCoverage.document} does not name the CLI install version`,
      )
    } else if (documentVersion !== commandVersion) {
      fail(
        `documented OpenSpec CLI command names ${documentVersion}, the coverage entry names ${commandVersion}`,
      )
    } else {
      const cliRows = rows.filter((row) => row.id === 'openspec-cli')
      if (cliRows.length !== 1) {
        fail(
          `openspec-cli: ${String(cliRows.length)} inventory rows name the CLI; exactly one row must own it`,
        )
      } else if (cliRows[0]?.pinned !== documentVersion) {
        fail(
          `documented OpenSpec CLI command names ${documentVersion}, row "openspec-cli" pins ${String(cliRows[0]?.pinned ?? 'none')}`,
        )
      } else if (
        cliRows[0]?.source.kind !== 'npm' ||
        cliRows[0].source.package !== '@fission-ai/openspec'
      ) {
        fail(
          `openspec-cli: the documented install command uses the npm package @fission-ai/openspec, but the row source is ${cliRows[0]?.source.kind}`,
        )
      }
      const assets = rows.filter((row) => row.id === 'openspec-assets')
      if (assets.length !== 1) {
        fail(
          `openspec-assets: ${String(assets.length)} inventory rows own the vendored assets; exactly one row must own them`,
        )
      } else if (assets[0]?.pinned !== documentVersion) {
        fail(
          `documented OpenSpec CLI command names ${documentVersion}, the vendored assets are ${String(assets[0]?.pinned ?? 'none')}`,
        )
      }
    }
  }

  // 8. Installer-owned tool pin: `$ToolVersion` and the daemon `$ApiVersion`
  // paired with a `tool install <name>==` whose argument is either the validated
  // variable or that same literal version. The two constants move together
  // because the profile records `$ApiVersion` as HINDSIGHT_EMBED_API_VERSION.
  const installer = repo.read('install.ps1')
  if (installer !== undefined) {
    // Only active assignments count: a commented old pin (line or block comment)
    // must not mask drift, and two active values are ambiguous.
    const activePin = (variable: string): string | undefined => {
      const pattern = new RegExp(`\\$${variable}\\s*=\\s*'([^']+)'`, 'u')
      const values = installer
        .replaceAll(/<#[\s\S]*?#>/gu, '')
        .split(/\r?\n/u)
        .filter((line) => !line.trimStart().startsWith('#'))
        .map((line) => pattern.exec(line)?.[1])
        .filter((value): value is string => value !== undefined)
      if (new Set(values).size > 1) {
        fail(`install.ps1: $${variable} is assigned more than one active value`)
      }
      return values[0]
    }
    const toolVersion = activePin('ToolVersion')
    const apiVersion = activePin('ApiVersion')
    const invocation =
      /'install'\s*,\s*(?:\(\s*)?'([A-Za-z0-9._-]+)==([^']*)'\s*(\+\s*\$ToolVersion\s*)?(?:\)\s*)?\)/u.exec(
        installer,
      )
    const toolName = invocation?.[1]
    const literalVersion = invocation?.[2] ?? ''
    const usesVariable = invocation?.[3] !== undefined
    if (toolVersion === undefined || apiVersion === undefined || toolName === undefined) {
      fail('install.ps1: the installer-owned tool pin could not be read')
    } else if (!validVersionText(toolVersion)) {
      fail(`install.ps1: $ToolVersion "${toolVersion}" is not a version`)
    } else if (!validVersionText(apiVersion)) {
      fail(`install.ps1: $ApiVersion "${apiVersion}" is not a version`)
    } else if (apiVersion !== toolVersion) {
      fail(`install.ps1: $ApiVersion ${apiVersion} disagrees with $ToolVersion ${toolVersion}`)
    } else if (usesVariable ? literalVersion !== '' : literalVersion !== toolVersion) {
      fail(
        literalVersion === ''
          ? `install.ps1: the tool install argument pins no version and does not use $ToolVersion`
          : `install.ps1: the tool install argument names ${toolName} ${literalVersion}, $ToolVersion is ${toolVersion}`,
      )
    } else {
      const matching = rowForPackage(rows, toolName).filter((row) => row.shape === 'release')
      if (matching.length !== 1) {
        fail(
          `install.ps1: derived installer pin ${toolName} has ${String(matching.length)} rows; exactly one must own it`,
        )
      }
      for (const row of matching) {
        if (row.source.kind !== 'pypi') {
          fail(
            `install.ps1: ${toolName} is installed from PyPI, row "${row.id}" uses the ${row.source.kind} registry`,
          )
        }
        if (row.pinned !== toolVersion) {
          fail(
            `install.ps1: $ToolVersion ${toolVersion} disagrees with row "${row.id}" pin ${row.pinned ?? 'none'}`,
          )
        }
      }
    }
  } else {
    fail('install.ps1 is missing')
  }

  // Exclusions: build-only and host requirement classes stay out of rows and derived sets.
  try {
    const root = asRecord(readJson(repo, 'package.json'), 'package.json')
    const devDependencies = isRecord(root.devDependencies) ? Object.keys(root.devDependencies) : []
    const productionNames = new Set(production.keys())
    for (const excluded of inventory.exclusions.build) {
      if (!devDependencies.includes(excluded.package)) {
        fail(`exclusion "${excluded.package}" is not in the root devDependencies`)
      }
      if (productionNames.has(excluded.package)) {
        fail(`exclusion "${excluded.package}" is a production dependency and keeps its row`)
      }
      if (
        rows.some(
          (row) =>
            (row.source.kind === 'npm' || row.source.kind === 'pypi') &&
            row.source.package === excluded.package,
        ) ||
        rows.some((row) => row.covers?.[excluded.package] !== undefined)
      ) {
        fail(`exclusion "${excluded.package}" also appears in the inventory rows`)
      }
    }
    const excludedBuild = new Set(inventory.exclusions.build.map((entry) => entry.package))
    for (const name of devDependencies) {
      if (!productionNames.has(name) && !excludedBuild.has(name)) {
        fail(`root devDependency "${name}" is build-time only and must be named in the exclusions`)
      }
    }
    const hostNames = new Set(inventory.exclusions.host.map((entry) => entry.name))
    for (const entry of inventory.exclusions.host) {
      if (entry.name.trim() === '' || entry.reason.trim() === '') {
        fail('exclusions.host: every host requirement needs a name and a reason')
      }
    }
    // The installer refuses to run without Windows PowerShell; the inventory
    // must name it instead of pretending the machine lacks the requirement.
    if (!hostNames.has('Windows PowerShell 5.1+')) {
      fail('exclusions.host: the Windows PowerShell 5.1+ host requirement is missing')
    }
    for (const row of rows) {
      if (hostNames.has(row.id) || hostNames.has(row.name)) {
        fail(`host requirement exclusion also appears as row "${row.id}"`)
      }
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }

  return problems
}

function formatRange(range: ReturnType<typeof normalizeRange>): string {
  if (range === undefined) return ''
  // A partial ceiling excludes its own tuple's prereleases, so it is not the
  // same agreement as the equivalent full bound.
  const ceiling = `${range.ceiling.operator}${formatVersion(range.ceiling.version)}${range.ceiling.partial === true ? '-0' : ''}`
  return `${range.floor.operator}${formatVersion(range.floor.version)} ${ceiling}`
}

const PIN_TEXT =
  /(?<![@\w])(@?[A-Za-z0-9][A-Za-z0-9._/-]*)(?:==|@)(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/gu

/** The registry a defaults install syntax names: `==` is PyPI, `@` is npm. */
type PinRegistry = 'npm' | 'pypi'

/** Collect install pins and their registry from parsed YAML scalars, never raw text. */
function collectDefaultsPins(
  value: unknown,
  pins = new Map<string, PinRegistry>(),
): Map<string, PinRegistry> {
  if (typeof value === 'string') {
    for (const match of value.matchAll(PIN_TEXT)) {
      const key = `${match[1] ?? ''}@${match[2] ?? ''}`
      if (!pins.has(key)) pins.set(key, match[0].includes('==') ? 'pypi' : 'npm')
    }
    return pins
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectDefaultsPins(entry, pins)
    return pins
  }
  if (isRecord(value)) {
    for (const entry of Object.values(value)) collectDefaultsPins(entry, pins)
  }
  return pins
}

/** Concrete versions of the packages vendored beside the setup bundle. */
function vendoredPackages(repo: RepoSource): Map<string, string> {
  const found = new Map<string, string>()
  const readManifest = (path: string, name: string): void => {
    const text = repo.read(path)
    if (text === undefined) return
    try {
      const manifest = JSON.parse(text) as { version?: unknown }
      if (typeof manifest.version === 'string') found.set(name, manifest.version)
    } catch {
      // A malformed vendored manifest is reported by the production-dependency checks.
    }
  }
  const root = 'packages/setup/node_modules'
  for (const entry of repo.list(root)) {
    if (entry.startsWith('@dsh-studio') || entry.startsWith('.')) continue
    if (entry.startsWith('@')) {
      for (const name of repo.list(`${root}/${entry}`)) {
        readManifest(`${root}/${entry}/${name}/package.json`, `${entry}/${name}`)
      }
    } else {
      readManifest(`${root}/${entry}/package.json`, entry)
    }
  }
  return found
}
