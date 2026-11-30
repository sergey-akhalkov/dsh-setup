import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import {
  checkDependencies,
  createFileRepo,
  INVENTORY_PATH,
  loadInventory,
} from './lib/dependencies.ts'
import { parseCompositionFragment } from './lib/fragments.ts'
import { parseDefaults, validateDefaultsTargets, validateSetupManifest } from './lib/generate.ts'
import {
  HINDSIGHT_PACKAGE,
  HINDSIGHT_PLUGIN_PACKAGE,
  validateExportConfig,
  validateHindsightPin,
} from './lib/hindsight.ts'
import { validatePackageManifest } from './lib/manifest.ts'
import { readRepositoryFiles, scanMachinePaths, scanSecrets } from './lib/scan.ts'
import {
  checkInstructionBudget,
  type InstructionBudget,
  listPluginPackages,
  type PackageManifest,
  readDshVersions,
  readJson,
  rootDir,
  setupDir,
} from './lib/workspace.ts'

/** The standalone installer duplicates release metadata; this check keeps it honest. */
const INSTALLER_FILE = join(rootDir, 'install.ps1')

/** The workspace instruction file is injected on every request; its budget is enforced. */
function checkInstructionFile(problems: string[]): InstructionBudget {
  const budget = checkInstructionBudget(readFileSync(join(rootDir, 'AGENTS.md'), 'utf8'))
  if (budget.problem !== undefined) problems.push(budget.problem)
  return budget
}

/** The inventory is derived from every owning document, never trusted as a list. */
function checkDependencyInventory(problems: string[]): void {
  try {
    const inventory = loadInventory(readFileSync(join(rootDir, INVENTORY_PATH), 'utf8'))
    for (const problem of checkDependencies(inventory, createFileRepo(rootDir))) {
      problems.push(`dependencies.yml: ${problem}`)
    }
  } catch (error) {
    problems.push(`dependencies.yml: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function readInstallerArray(text: string, name: string): string[] {
  const block = new RegExp(`\\$${name}\\s*=\\s*@\\(([\\s\\S]*?)\\)`, 'u').exec(text)
  if (block === null) throw new Error(`install.ps1: array ${name} is missing`)
  return [...(block[1] ?? '').matchAll(/'([^']+)'/gu)].map((match) => match[1] ?? '')
}

function compareInstallerList(
  problems: string[],
  label: string,
  actual: string[],
  expected: string[],
): void {
  if (JSON.stringify(actual) === JSON.stringify(expected)) return
  problems.push(
    `install.ps1: ${label} is [${actual.join(', ')}], expected [${expected.join(', ')}]`,
  )
}

function checkInstaller(problems: string[]): void {
  if (!existsSync(INSTALLER_FILE)) {
    problems.push('install.ps1 is missing from the repository root')
    return
  }
  const text = readFileSync(INSTALLER_FILE, 'utf8')
  // The documented one-line form runs the script through `Invoke-Expression`,
  // where an exit statement terminates the caller's PowerShell process. The
  // keyword is case-insensitive in PowerShell, so the check is too.
  if (/^\s*exit\b/imu.test(text)) {
    problems.push('install.ps1: a bare `exit` terminates the caller when run through `iex`')
  }
  const versions = readDshVersions()
  try {
    const engineRange = /\$DshEngineRange\s*=\s*'([^']*)'/u.exec(text)?.[1]
    if (engineRange === undefined) {
      problems.push(
        `install.ps1: $DshEngineRange is missing, expected '${versions.enginesDsh}' (dsh.json -> enginesDsh)`,
      )
    } else if (engineRange !== versions.enginesDsh) {
      problems.push(
        `install.ps1: $DshEngineRange is '${engineRange}', expected '${versions.enginesDsh}' (dsh.json -> enginesDsh)`,
      )
    }
    compareInstallerList(
      problems,
      'ShippedBundles',
      readInstallerArray(text, 'ShippedBundles'),
      versions.installBundles.shipped,
    )
    compareInstallerList(
      problems,
      'RegistryBundles',
      readInstallerArray(text, 'RegistryBundles'),
      versions.installBundles.registry,
    )
    compareInstallerList(
      problems,
      'GitBundles',
      readInstallerArray(text, 'GitBundles'),
      versions.installBundles.git,
    )
    checkGitBundles(problems, versions.installBundles.git)
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error))
  }
}

/**
 * A git-sourced bundle installs on every machine the installer runs on, so its
 * spec must name one commit and nothing that can float. The package name is not
 * checked here: a spec names a repository, and the installed profile is the only
 * place the package it publishes is known.
 */
const PINNED_GIT_SPEC = /^[a-z+]+:[^#\s]+#[0-9a-f]{40}$/u

function checkGitBundles(problems: string[], specs: readonly string[]): void {
  for (const spec of specs) {
    if (!PINNED_GIT_SPEC.test(spec)) {
      problems.push(
        `dsh.json: git bundle spec is not a commit-pinned git spec: ${spec} (expected <source>:<path>#<40-hex commit>)`,
      )
    }
  }
}

function checkManifests(problems: string[]): void {
  const versions = readDshVersions()
  const plugins = listPluginPackages()
  if (plugins.length === 0) problems.push('no plugin packages found under packages/plugin-*')

  for (const pkg of plugins) {
    for (const problem of validatePackageManifest(pkg.manifest, versions.enginesDsh)) {
      problems.push(`${pkg.relativeDir}: ${problem}`)
    }
  }

  const setupManifestPath = join(setupDir, 'package.json')
  if (!existsSync(setupManifestPath)) {
    problems.push('packages/setup/package.json is missing; run `pnpm gen`')
    return
  }
  const setupManifest = readJson<PackageManifest>(setupManifestPath)
  for (const problem of validateSetupManifest(
    setupManifest,
    plugins.map((pkg) => pkg.manifest),
  )) {
    problems.push(`packages/setup/package.json: ${problem}`)
  }

  const hindsight = plugins.find((pkg) => pkg.manifest.name === HINDSIGHT_PLUGIN_PACKAGE)
  if (hindsight === undefined) {
    problems.push(`package ${HINDSIGHT_PLUGIN_PACKAGE} is missing`)
  } else {
    const rootManifest = readJson<PackageManifest>(join(rootDir, 'package.json'))
    for (const problem of validateHindsightPin(
      hindsight.manifest.dependencies?.[HINDSIGHT_PACKAGE],
      rootManifest.devDependencies?.[HINDSIGHT_PACKAGE],
      setupManifest.dependencies?.[HINDSIGHT_PACKAGE],
    )) {
      problems.push(`Hindsight pin: ${problem}`)
    }
  }
}

function checkComposition(problems: string[]): void {
  const plugins = listPluginPackages()
  const rowIds = new Set<string>()

  for (const pkg of plugins) {
    const fragmentPath = join(pkg.dir, 'cordis.fragment.yml')
    if (!existsSync(fragmentPath)) {
      problems.push(`${pkg.relativeDir}: missing cordis.fragment.yml`)
      continue
    }
    try {
      const fragment = parseCompositionFragment(
        readFileSync(fragmentPath, 'utf8'),
        pkg.manifest.name,
      )
      for (const row of fragment.rows) {
        if (rowIds.has(row.id)) problems.push(`duplicate row id "${row.id}"`)
        rowIds.add(row.id)
        for (const problem of validateExportConfig(
          row.config,
          `${pkg.relativeDir}/cordis.fragment.yml`,
        )) {
          problems.push(problem)
        }
      }
    } catch (error) {
      problems.push(`${pkg.relativeDir}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const defaultsPath = join(setupDir, 'defaults.yml')
  try {
    const defaults = parseDefaults(readFileSync(defaultsPath, 'utf8'))
    for (const problem of validateDefaultsTargets(defaults, rowIds)) {
      problems.push(`defaults.yml: ${problem}`)
    }
    for (const entry of defaults) {
      for (const problem of validateExportConfig(entry.config, 'packages/setup/defaults.yml')) {
        problems.push(problem)
      }
    }
  } catch (error) {
    problems.push(`defaults.yml: ${error instanceof Error ? error.message : String(error)}`)
  }

  const patchPath = join(setupDir, 'cordis.patch.yml')
  if (!existsSync(patchPath)) {
    problems.push('packages/setup/cordis.patch.yml is missing; run `pnpm gen`')
  } else {
    try {
      const document = parse(readFileSync(patchPath, 'utf8'))
      if (!Array.isArray(document) || document.length === 0) {
        problems.push('packages/setup/cordis.patch.yml must be a non-empty patch list')
      }
    } catch (error) {
      problems.push(
        `packages/setup/cordis.patch.yml: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
}

/** Every plugin package must be a root TypeScript project reference, or its build is skipped. */
function checkProjectReferences(problems: string[]): void {
  let referenced: Set<string>
  try {
    const config = JSON.parse(readFileSync(join(rootDir, 'tsconfig.json'), 'utf8')) as {
      references?: readonly { path?: unknown }[]
    }
    referenced = new Set(
      (config.references ?? [])
        .map((entry) => (typeof entry.path === 'string' ? entry.path : ''))
        .map((path) => path.replace(/^\.\//u, '').replace(/\/$/u, '')),
    )
  } catch (error) {
    problems.push(`tsconfig.json: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  for (const pkg of listPluginPackages()) {
    // A package without its own tsconfig (the hand-maintained Codex fork) has no build to reference.
    if (!existsSync(join(rootDir, pkg.relativeDir, 'tsconfig.json'))) continue
    if (!referenced.has(pkg.relativeDir)) {
      problems.push(`tsconfig.json: project references are missing ${pkg.relativeDir}`)
    }
  }
}

function main(): number {
  const problems: string[] = []
  checkManifests(problems)
  checkComposition(problems)
  checkInstaller(problems)
  checkDependencyInventory(problems)
  checkProjectReferences(problems)
  const instructionFile = checkInstructionFile(problems)

  const files = readRepositoryFiles()
  for (const problem of scanMachinePaths(files)) {
    problems.push(`${problem.path}: ${problem.message}`)
  }
  for (const problem of scanSecrets(files)) {
    problems.push(`${problem.path}: ${problem.message}`)
  }

  if (problems.length > 0) {
    console.error(`validate-repo: ${problems.length} problem(s)`)
    for (const problem of problems) console.error(`  ${problem}`)
    return 1
  }
  console.log(
    `validate-repo: ${files.length} file(s) scanned, ${listPluginPackages().length} plugin package(s), ${instructionFile.file} ${instructionFile.bytes} bytes (budget ${instructionFile.budget}), no problems`,
  )
  return 0
}

process.exitCode = main()
