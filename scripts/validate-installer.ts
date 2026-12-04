import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { copyRetainedArchives } from './lib/dogfood.ts'
import { availableBundles, gitBundleSelection, probeNpmBundle } from './lib/install-bundles.ts'
import { readDshVersions, readJson, rootDir, setupDir } from './lib/workspace.ts'

/**
 * Exercise `install.ps1` against a throwaway Harness home.
 *
 * The Desktop profile is owned by the Electron shell and is never touched here:
 * a fresh `web`-template profile named `ci` receives the same installer run a
 * new machine would, and the composed tree proves every documented bundle and
 * the setup rows mount. A second run must change nothing and leave the profile
 * patch byte-identical.
 *
 * The setup package is installed from a copy outside the repository workspace:
 * the throwaway home lives below `rootDir`, so a checkout path there would make
 * pnpm resolve the profile against the repository's workspace instead of
 * treating it as the standalone directory a user installs.
 *
 * DSH_CLI overrides the CLI command line exactly as written (a value with
 * arguments is wrapped in a temporary .cmd so the installer can execute it).
 * DSH_KEEP=1 keeps the temporary Harness home for inspection.
 */

interface ProfileManifest {
  name?: string
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  dsh?: { profile?: { bundles?: string[] } }
}

function shell(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeout = 720_000,
  cwd = rootDir,
) {
  // A shell resolves the Windows .cmd shims (pnpm, pwsh), matching how the
  // composition check runs the CLI. The child's stdin is the null device: a
  // CI runner has no interactive terminal, so a package-manager or plugin
  // prompt must fail fast there instead of waiting on an open pipe.
  // An absolute executable path with a space (the running Node binary under
  // `Program Files`) needs quoting; a command line such as `pnpm dlx ...` does
  // not, and quoting it would turn it into one missing path.
  const executable = command.includes(' ') && existsSync(command) ? `"${command}"` : command
  const line = [executable, ...args.map((arg) => `"${arg.replaceAll('"', '\\"')}"`)].join(' ')
  const result = spawnSync(line, {
    shell: true,
    cwd,
    env,
    encoding: 'utf8',
    timeout,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    command: line,
  }
}

function fail(result: { status: number | null; stdout: string; stderr: string; command?: string }) {
  const tail = `${result.stdout}\n${result.stderr}`.trim().split('\n').slice(-120).join('\n')
  return new Error(`${result.command ?? ''} exited ${String(result.status)}\n${tail}`.trim())
}

function hashFile(path: string): string | undefined {
  return existsSync(path)
    ? createHash('sha256').update(readFileSync(path)).digest('hex')
    : undefined
}

interface FixtureRoutes {
  index?: unknown
  /** URL path -> archive file the child server streams. */
  archives?: Record<string, string>
  /** Decoded request path -> packument; `__BASE__` becomes the bound origin. */
  registry?: Record<string, unknown>
  /** URL prefix -> bare repository directory, served as dumb-HTTP files. */
  git?: Record<string, string>
}

/**
 * The installer runs through spawnSync, which blocks this event loop, so the
 * loopback fixture server lives in a child process and its port arrives on disk.
 * One server routes the market index, packed archives, and registry metadata so
 * a test can back every source form with the same origin.
 */
function serveFixtures(
  home: string,
  routes: FixtureRoutes,
): {
  url: string
  base: string
  stop: () => void
} {
  const portFile = join(
    home,
    `fixture-port-${String(Date.now())}-${String(Math.random()).slice(2)}.txt`,
  )
  const script = [
    "const http = require('node:http')",
    "const fs = require('node:fs')",
    'const routes = JSON.parse(process.env.ROUTES)',
    'const server = http.createServer((request, response) => {',
    "  const path = new URL(request.url, 'http://127.0.0.1').pathname",
    '  const base = "http://127.0.0.1:" + server.address().port',
    '  const json = (document) => {',
    "    response.writeHead(200, { 'content-type': 'application/json' })",
    '    response.end(JSON.stringify(document))',
    '  }',
    "  if (path === '/index.json' && routes.index !== undefined) {",
    '    json(routes.index)',
    '    return',
    '  }',
    '  const gitRoute = Object.entries(routes.git ?? {}).find(function (entry) {',
    '    return path === entry[0] || path.startsWith(entry[0] + "/")',
    '  })',
    '  if (gitRoute !== undefined) {',
    '    const target = require("node:path").join(gitRoute[1], path.slice(gitRoute[0].length + 1))',
    '    if (fs.existsSync(target) && fs.statSync(target).isFile()) {',
    "      response.writeHead(200, { 'content-type': 'application/octet-stream' })",
    '      response.end(fs.readFileSync(target))',
    '    } else {',
    "      response.writeHead(404, { 'content-type': 'text/plain' })",
    "      response.end('not found')",
    '    }',
    '    return',
    '  }',
    '  const archive = routes.archives?.[path]',
    '  if (archive !== undefined) {',
    "    response.writeHead(200, { 'content-type': 'application/octet-stream' })",
    '    response.end(fs.readFileSync(archive))',
    '    return',
    '  }',
    '  const document = routes.registry?.[decodeURIComponent(path)]',
    '  if (document !== undefined) {',
    "    json(JSON.parse(JSON.stringify(document).replaceAll('__BASE__', base)))",
    '    return',
    '  }',
    "  response.writeHead(404, { 'content-type': 'text/plain' })",
    "  response.end('not found')",
    '})',
    "server.listen(0, '127.0.0.1', () => {",
    '  fs.writeFileSync(process.env.PORT_FILE, String(server.address().port))',
    '})',
  ].join('\n')
  const child = spawn(process.execPath, ['-e', script], {
    env: { ...process.env, ROUTES: JSON.stringify(routes), PORT_FILE: portFile },
    stdio: 'ignore',
  })
  for (let attempt = 0; attempt < 100 && !existsSync(portFile); attempt += 1) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
  }
  if (!existsSync(portFile)) {
    child.kill()
    throw new Error('the loopback fixture server did not start')
  }
  const port = readFileSync(portFile, 'utf8').trim()
  const base = `http://127.0.0.1:${port}`
  return {
    url: `${base}/index.json`,
    base,
    stop: () => child.kill(),
  }
}

/**
 * A stand-in plugin manager for the version comparison and the pinned git
 * bundle's failure paths: it answers the version query and the dump, and on
 * install records a chosen installed version. `STUB_GIT_MODE` selects what an
 * add of `STUB_GIT_SPEC` does — `fail` the fetch, record the dependency under
 * `STUB_GIT_PACKAGE` without selecting the bundle (`dependency`), or record it
 * and drop the whole selection (`drop`), which is how a recompose can lose a
 * selection the installer itself appended.
 */
function writeStubCli(home: string): string {
  const stub = join(home, 'stub-dsh.ps1')
  writeFileSync(
    stub,
    [
      '$ErrorActionPreference = "Stop"',
      '$arguments = @($args)',
      'if ($arguments -contains "--version") { Write-Output $env:STUB_DSH_VERSION; exit 0 }',
      '$profile = $null',
      'for ($index = 0; $index -lt $arguments.Count; $index++) {',
      '  if ($arguments[$index] -eq "--profile") { $profile = $arguments[$index + 1] }',
      '}',
      'if ($arguments -contains "--dump-config") { Write-Output "- id: dsh-studio-ponytail"; exit 0 }',
      'if ($arguments -contains "plugin") {',
      '  $profileDir = Join-Path (Join-Path $env:DSH_HOME "profiles") $profile',
      '  $manifestPath = Join-Path $profileDir "package.json"',
      '  $addIndex = [Array]::IndexOf($arguments, "add")',
      '  $spec = if ($addIndex -ge 0 -and $addIndex + 1 -lt $arguments.Count) { [string]$arguments[$addIndex + 1] } else { "" }',
      '  if ($env:STUB_GIT_SPEC -and $spec -eq $env:STUB_GIT_SPEC) {',
      '    if ($env:STUB_GIT_MODE -eq "fail") { [Console]::Error.WriteLine("stub: the pinned spec cannot be fetched"); exit 1 }',
      '    $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json',
      '    if (-not $manifest.PSObject.Properties["dependencies"]) { $manifest | Add-Member -NotePropertyName dependencies -NotePropertyValue ([pscustomobject]@{}) }',
      '    $manifest.dependencies | Add-Member -NotePropertyName $env:STUB_GIT_PACKAGE -NotePropertyValue $spec -Force',
      '    if ($env:STUB_GIT_MODE -eq "drop") { $manifest.dsh.profile.bundles = @() }',
      '    $manifest | ConvertTo-Json -Depth 32 | Set-Content -LiteralPath $manifestPath',
      '    exit 0',
      '  }',
      '  $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json',
      '  $manifest.dependencies | Add-Member -NotePropertyName "@dsh-studio/setup" -NotePropertyValue $spec -Force',
      '  if ($env:STUB_GIT_MODE -eq "drop") { $manifest.dsh.profile.bundles = @() }',
      '  $manifest | ConvertTo-Json -Depth 32 | Set-Content -LiteralPath $manifestPath',
      '  $packageDir = Join-Path (Join-Path $profileDir "node_modules") "@dsh-studio/setup"',
      '  New-Item -ItemType Directory -Force -Path $packageDir | Out-Null',
      '  [pscustomobject]@{ name = "@dsh-studio/setup"; version = $env:STUB_INSTALLED_VERSION } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $packageDir "package.json")',
      '  if ($env:STUB_PROFILE_LOCKFILE -eq "1") {',
      '    Push-Location $profileDir',
      '    $null = & pnpm install --lockfile-only --ignore-scripts 2>&1',
      '    $lockCode = $LASTEXITCODE',
      '    Pop-Location',
      '    if ($lockCode -ne 0) { [Console]::Error.WriteLine("stub: could not write the profile lockfile"); exit 1 }',
      '  }',
      '  exit 0',
      '}',
      'exit 1',
    ].join('\n'),
  )
  return stub
}

const gitIdentity = [
  '-c',
  'user.name=installer-fixture',
  '-c',
  'user.email=installer-fixture@example.invalid',
]

function runGit(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed\n${result.stdout}\n${result.stderr}`)
  }
  return result.stdout.trim()
}

function initFixtureRepo(): { directory: string; url: string } {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-studio-repo-'))
  mkdirSync(directory, { recursive: true })
  runGit(directory, ['init', '-q', '-b', 'main'])
  return { directory, url: pathToFileURL(directory).href }
}

function commitSetupManifest(
  repository: { directory: string; url: string },
  manifest: { name: string; version: string },
  marker = manifest.version,
): string {
  const setup = join(repository.directory, 'packages', 'setup')
  mkdirSync(setup, { recursive: true })
  writeFileSync(
    join(setup, 'package.json'),
    JSON.stringify({ name: manifest.name, version: manifest.version }),
  )
  writeFileSync(join(setup, 'index.js'), `export const marker = ${JSON.stringify(marker)}\n`)
  runGit(repository.directory, ['add', '-A'])
  runGit(repository.directory, [...gitIdentity, 'commit', '-q', '-m', `setup ${manifest.version}`])
  return runGit(repository.directory, ['rev-parse', 'HEAD'])
}

function tagFixtureRepo(repository: { directory: string }, tag: string): void {
  runGit(repository.directory, ['tag', tag])
}

/** Pack a minimal setup package with pnpm, the way users publish one. */
function packSetupArchive(options: { name?: string; version: string; marker: string }): {
  archive: string
  cleanup: () => void
} {
  const source = mkdtempSync(join(tmpdir(), 'dsh-studio-pack-'))
  const destination = mkdtempSync(join(tmpdir(), 'dsh-studio-tarball-'))
  writeFileSync(
    join(source, 'package.json'),
    JSON.stringify({
      name: options.name ?? '@dsh-studio/setup',
      version: options.version,
      files: ['index.js'],
    }),
  )
  writeFileSync(
    join(source, 'index.js'),
    `export const marker = ${JSON.stringify(options.marker)}\n`,
  )
  const result = shell(
    'pnpm',
    ['pack', '--pack-destination', destination],
    process.env,
    120_000,
    source,
  )
  if (result.status !== 0) {
    throw new Error(`pnpm pack failed\n${result.stdout}\n${result.stderr}`)
  }
  const archive = readdirSync(destination).find((name) => name.endsWith('.tgz'))
  if (archive === undefined) throw new Error('pnpm pack produced no tarball')
  return {
    archive: join(destination, archive),
    cleanup: () => {
      rmSync(source, { recursive: true, force: true })
      rmSync(destination, { recursive: true, force: true })
    },
  }
}

function hashTree(path: string): string {
  const hash = createHash('sha256')
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        hash.update(`dir:${relative(path, full)}\n`)
        walk(full)
      } else {
        hash.update(`file:${relative(path, full)}\n`)
        hash.update(readFileSync(full))
      }
    }
  }
  walk(path)
  return hash.digest('hex')
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/**
 * Reinstall a saved packed installation in a clean fixture profile outside the
 * repository workspace holding only the saved manifest, lockfile, and retained
 * archive, with its own fresh package store. Returns the installed package
 * manifest.
 */
function reinstallRetainedArchive(options: {
  manifest: ProfileManifest
  lockfile: string
  archive: string
  env: NodeJS.ProcessEnv
}): { name?: string; version?: string; marker?: string } {
  const relativeArchive =
    options.manifest.dependencies?.['@dsh-studio/setup']?.replace(/^file:/u, '') ?? ''
  if (!relativeArchive.startsWith('.dsh-studio-archives/')) {
    throw new Error(`the saved manifest has no retained archive spec: ${relativeArchive}`)
  }
  const installFixture = mkdtempSync(join(tmpdir(), 'installer-reinstall-'))
  const installStore = mkdtempSync(join(tmpdir(), 'installer-store-install-'))
  try {
    mkdirSync(join(installFixture, '.dsh-studio-archives'), { recursive: true })
    copyFileSync(options.archive, join(installFixture, relativeArchive))
    writeFileSync(join(installFixture, 'package.json'), JSON.stringify(options.manifest))
    writeFileSync(join(installFixture, 'pnpm-lock.yaml'), options.lockfile)
    const install = shell(
      'pnpm',
      ['install', '--frozen-lockfile', '--ignore-scripts', '--store-dir', installStore],
      options.env,
      300_000,
      installFixture,
    )
    if (install.status !== 0) throw fail(install)
    const installedDir = join(installFixture, 'node_modules', '@dsh-studio', 'setup')
    const manifest = readJson<{ name?: string; version?: string }>(
      join(installedDir, 'package.json'),
    )
    const index = join(installedDir, 'index.js')
    return {
      ...manifest,
      marker: existsSync(index) ? readFileSync(index, 'utf8') : undefined,
    }
  } finally {
    for (const directory of [installFixture, installStore]) {
      rmSync(directory, { recursive: true, force: true })
    }
  }
}

function main(): number {
  if (process.platform !== 'win32') {
    console.log('validate-installer: install.ps1 targets Windows; skipped on this platform')
    return 0
  }
  const pwsh = process.env.PWSH ?? 'pwsh'
  const windowsRoot = process.env.SystemRoot ?? process.env.WINDIR ?? ''
  const powershell51 = join(windowsRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const versions = readDshVersions()
  const dshVersion = process.env.DSH_VERSION ?? versions.runtime
  const localSetupVersion = readJson<{ version: string }>(join(setupDir, 'package.json')).version
  // A DSH release inside the supported range can drop a shipped optional
  // bundle; expect only what this DSH version actually provides.
  const shippedBundles = availableBundles(
    versions.installBundles.shipped,
    dshVersion,
    probeNpmBundle,
  )
  if (shippedBundles.length !== versions.installBundles.shipped.length) {
    console.log(
      `validate-installer: DSH ${dshVersion} ships ${String(shippedBundles.length)} of ${String(versions.installBundles.shipped.length)} selected bundle(s)`,
    )
  }
  // Git-sourced bundles are resolved from the installed manifest, because the
  // installer takes the package name the profile recorded: see the install step.
  const tmpRoot = join(rootDir, '.tmp')
  mkdirSync(tmpRoot, { recursive: true })
  const home = mkdtempSync(join(tmpRoot, 'installer-home-'))
  // The setup spec is a commit-pinned git spec when CI supplies one — that is
  // the release path users take and it keeps the install out of this checkout.
  // Otherwise install a copy outside the repository workspace: the throwaway
  // home lives below `rootDir`, so a checkout path there would make pnpm resolve
  // the profile against the repository's workspace instead of treating it as the
  // standalone directory a user installs.
  const gitSpec = process.env.DSH_SETUP_SPEC?.trim()
  const setupSource = mkdtempSync(join(tmpdir(), 'dsh-studio-package-'))
  let setupSpec: string
  if (gitSpec !== undefined && gitSpec !== '') {
    setupSpec = gitSpec
  } else {
    cpSync(setupDir, join(setupSource, 'setup'), { recursive: true })
    setupSpec = join(setupSource, 'setup')
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DSH_HOME: home,
    DSH_TELEMETRY_DISABLED: '1',
  }
  for (const key of [
    'DSH_PROFILE',
    'DSH_PROFILE_DIR',
    'DSH_SESSION_ID',
    'DSH_SHELL',
    'DSH_WEB_URL',
  ]) {
    delete env[key]
  }
  // The action-installed pnpm points PNPM_HOME into its own bin directory;
  // plain project operations must not inherit that arrangement.
  delete env.PNPM_HOME

  const cliOverride = process.env.DSH_CLI?.trim()
  const cliBase =
    cliOverride === undefined || cliOverride === ''
      ? `pnpm dlx @deepseek-ai/dsh@${dshVersion}`
      : cliOverride
  let cli: string | undefined
  if (cliOverride !== undefined && cliOverride !== '') {
    const wrapper = join(home, 'dsh-cli.cmd')
    writeFileSync(wrapper, `@echo off\r\n${cliOverride} %*\r\n`)
    cli = wrapper
  }
  console.log(`validate-installer: DSH ${dshVersion}, CLI ${cliBase}`)

  const profileDir = join(home, 'profiles', 'ci')
  const manifestPath = join(profileDir, 'package.json')
  const patchPath = join(profileDir, 'cordis.patch.yml')
  const failures: string[] = []
  const basePath = env.PATH ?? env.Path ?? ''

  const cleanup = (dir: string): void => {
    if (process.env.DSH_KEEP === '1') return
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch (error) {
      console.warn(
        `validate-installer: could not remove ${relative(rootDir, dir)}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  // One throwaway home with a profile and an answering CLI stub, for the cases
  // that must prove nothing was installed, removed, or rewritten.
  const makeCaseProfile = (
    prefix: string,
    name: string,
    manifest: ProfileManifest,
    options: { patch?: string; nodeModules?: Record<string, string> } = {},
  ): { caseHome: string; caseProfile: string; stub: string } => {
    const caseHome = mkdtempSync(join(tmpRoot, prefix))
    const caseProfile = join(caseHome, 'profiles', name)
    mkdirSync(caseProfile, { recursive: true })
    writeFileSync(join(caseProfile, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    if (options.patch !== undefined) {
      writeFileSync(join(caseProfile, 'cordis.patch.yml'), options.patch)
    }
    for (const [relativePath, contents] of Object.entries(options.nodeModules ?? {})) {
      const target = join(caseProfile, 'node_modules', ...relativePath.split('/'))
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, contents)
    }
    return { caseHome, caseProfile, stub: writeStubCli(caseHome) }
  }

  const runInstaller = (
    caseHome: string,
    name: string,
    stub: string,
    extraArgs: readonly string[],
    envOverrides: NodeJS.ProcessEnv = {},
    runner = pwsh,
    runnerPrefix: readonly string[] = [],
  ) => {
    return shell(
      runner,
      [
        '-NoProfile',
        ...runnerPrefix,
        '-File',
        join(rootDir, 'install.ps1'),
        '-Profile',
        name,
        '-DshHome',
        caseHome,
        '-DshCli',
        stub,
        ...extraArgs,
      ],
      { ...env, DSH_HOME: caseHome, STUB_DSH_VERSION: dshVersion, ...envOverrides },
      240_000,
    )
  }

  // A downloaded copy has no checkout beside it, so the index and tag fallback
  // are its only sources.
  const runDownloadedInstaller = (
    caseHome: string,
    name: string,
    stub: string,
    extraArgs: readonly string[],
    envOverrides: NodeJS.ProcessEnv = {},
  ) => {
    const copy = join(caseHome, 'install.ps1')
    cpSync(join(rootDir, 'install.ps1'), copy)
    return shell(
      pwsh,
      [
        '-NoProfile',
        '-File',
        copy,
        '-Profile',
        name,
        '-DshHome',
        caseHome,
        '-DshCli',
        stub,
        ...extraArgs,
      ],
      { ...env, DSH_HOME: caseHome, STUB_DSH_VERSION: dshVersion, ...envOverrides },
      240_000,
    )
  }

  const expectRefused = (
    result: { status: number | null; stdout: string; stderr: string },
    fragments: readonly string[],
    label: string,
  ): string => {
    const output = `${result.stdout}\n${result.stderr}`
    if (result.status === 0) {
      throw new Error(`${label}: the installer accepted the run\n${output.trim()}`)
    }
    for (const fragment of fragments) {
      if (!output.includes(fragment)) {
        throw new Error(`${label}: the refusal lacks "${fragment}"\n${output.trim()}`)
      }
    }
    return output
  }

  const assertRefusalLeftProfileAlone = (
    caseHome: string,
    caseProfile: string,
    before: string,
    label: string,
  ): void => {
    if (hashTree(caseProfile) !== before) {
      throw new Error(`${label}: the refused run changed the profile`)
    }
    for (const backup of ['.dsh-studio-backups', '.dsh-setup-backups']) {
      if (existsSync(join(caseHome, backup))) {
        throw new Error(`${label}: the refused run created ${backup}`)
      }
    }
  }

  const makeUvStub = (): string => {
    const dir = mkdtempSync(join(tmpRoot, 'installer-stub-uv-'))
    writeFileSync(join(dir, 'uv.cmd'), '@exit /b 0\r\n')
    return dir
  }

  const makeInvalidExport = (): string => {
    const dir = mkdtempSync(join(tmpRoot, 'installer-export-'))
    writeFileSync(join(dir, 'keep.txt'), 'keep')
    return dir
  }

  const step = (name: string, body: () => void): void => {
    const startedAt = Date.now()
    try {
      body()
      console.log(`  ok   ${name} (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`)
    } catch (error) {
      failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
      console.error(`  FAIL ${name} (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`)
    }
  }

  try {
    // Compose a fresh profile with the published CLI exactly like a new machine.
    step('initialize a throwaway ci profile', () => {
      const cliResult = shell(
        cliBase,
        ['--profile', 'ci', '--from-default-profile', 'web', '--dump-config'],
        env,
        600_000,
      )
      if (cliResult.status !== 0) throw fail(cliResult)
      if (!existsSync(manifestPath)) throw new Error('profile package.json was not created')
    })
    if (failures.length > 0) throw new Error(failures.join('; '))

    // A shell run by the running Harness must never let the installer close the
    // app that hosts it; a normal refusal has to happen before the profile is
    // read or changed, while a plan-only dry run must still preview the install.
    // A packed source would otherwise be retained inside the profile before the
    // guard, so the whole profile tree is compared, not just the manifest. The
    // fake desktop profile makes the guard the only possible reason for the
    // non-zero exit.
    step('the installer refuses to restart the Harness hosting it', () => {
      const packed = packSetupArchive({ version: '2.0.0', marker: 'guard' })
      try {
        const desktopDir = join(home, 'profiles', 'desktop')
        mkdirSync(desktopDir, { recursive: true })
        cpSync(manifestPath, join(desktopDir, 'package.json'))
        if (existsSync(patchPath)) cpSync(patchPath, join(desktopDir, 'cordis.patch.yml'))
        const before = hashTree(desktopDir)
        const guardArgs = [
          '-NoProfile',
          '-File',
          join(rootDir, 'install.ps1'),
          '-Profile',
          'desktop',
          '-DshHome',
          home,
          '-NoStopApp',
          '-NoRestart',
          '-SetupSpec',
          packed.archive,
        ]
        if (cli !== undefined) guardArgs.push('-DshCli', cli)
        const guardEnv: NodeJS.ProcessEnv = {
          ...env,
          DSH_SESSION_ID: 'session-installer-guard-check',
        }
        const guarded = shell(pwsh, guardArgs, guardEnv, 120_000)
        if (guarded.status === 0) {
          throw new Error('the installer accepted a desktop install from a shell hosted by the app')
        }
        const output = `${guarded.stdout}\n${guarded.stderr}`
        if (!output.includes('would terminate this session')) {
          throw new Error(
            `the refusal lacks the hosted-shell explanation\n${output.trim().split('\n').slice(-20).join('\n')}`,
          )
        }
        assertRefusalLeftProfileAlone(home, desktopDir, before, 'hosted desktop guard')
        if (existsSync(join(desktopDir, '.dsh-studio-archives'))) {
          throw new Error('the guard retained the packed archive before refusing')
        }
        const dryRun = shell(pwsh, [...guardArgs, '-DryRun'], guardEnv, 120_000)
        if (dryRun.status !== 0) throw fail(dryRun)
        for (const fragment of ['==> Plan', 'version: 2.0.0', 'Dry run: no changes were made']) {
          if (!dryRun.stdout.includes(fragment)) {
            throw new Error(`the hosted dry-run lacks "${fragment}"\n${dryRun.stdout.trim()}`)
          }
        }
        if (hashTree(desktopDir) !== before) {
          throw new Error('the hosted dry-run changed the desktop profile')
        }
        if (existsSync(join(desktopDir, '.dsh-studio-archives'))) {
          throw new Error('the hosted dry-run retained the packed archive')
        }
      } finally {
        packed.cleanup()
      }
    })

    const patchBefore = hashFile(patchPath)

    // A downloaded copy has no checkout beside it, so it must resolve the
    // release from a fetchable index. The fixture repository backs the
    // advertised commit, so the source check runs against real bytes and never
    // the live GitHub URL.
    step('a downloaded installer resolves and verifies a git release spec', () => {
      const repository = initFixtureRepo()
      try {
        const commit = commitSetupManifest(repository, {
          name: '@dsh-studio/setup',
          version: '2.0.0',
        })
        const index = serveFixtures(home, {
          index: {
            plugins: [
              {
                name: '@dsh-studio/setup',
                versions: [
                  {
                    version: '2.0.0',
                    source: {
                      type: 'git',
                      url: repository.url,
                      commit,
                      path: 'packages/setup',
                    },
                  },
                ],
              },
            ],
          },
        })
        try {
          const copy = join(home, 'install.ps1')
          cpSync(join(rootDir, 'install.ps1'), copy)
          const args = [
            '-NoProfile',
            '-File',
            copy,
            '-Profile',
            'ci',
            '-DshHome',
            home,
            '-IndexUrl',
            index.url,
            '-DryRun',
          ]
          if (cli !== undefined) args.push('-DshCli', cli)
          const result = shell(pwsh, args, env, 180_000)
          if (result.status !== 0) throw fail(result)
          for (const fragment of [
            `git+${repository.url}#${commit}`,
            '&path:/packages/setup',
            'version: 2.0.0',
            'index lists setup 2.0.0',
            'Dry run: no changes were made',
          ]) {
            if (!result.stdout.includes(fragment)) {
              throw new Error(`the plan lacks "${fragment}"\n${result.stdout.trim()}`)
            }
          }
          if (result.stdout.includes('github.com/sergey-akhalkov/dsh-studio')) {
            throw new Error(`the plan used the live GitHub URL\n${result.stdout.trim()}`)
          }
          const planIndex = result.stdout.indexOf('==> Plan')
          const hindsightIndex = result.stdout.indexOf('hindsight:')
          if (planIndex < 0 || hindsightIndex <= planIndex) {
            throw new Error(
              `the plan does not report the profile phase before Hindsight\n${result.stdout.trim()}`,
            )
          }
          const disabled = shell(pwsh, [...args, '-NoHindsight'], env, 120_000)
          if (disabled.status !== 0) throw fail(disabled)
          if (!disabled.stdout.includes('hindsight: skip (-NoHindsight)')) {
            throw new Error(`the -NoHindsight plan lacks its skip line\n${disabled.stdout.trim()}`)
          }
        } finally {
          index.stop()
        }
      } finally {
        rmSync(repository.directory, { recursive: true, force: true })
      }
    })

    // The index is a list, so a pin must select the entry whose version string
    // is exactly the requested one: a case-insensitive match would install the
    // other spelling and silently replace the owner's pin.
    step('an index entry is selected by an exact version pin', () => {
      const repository = initFixtureRepo()
      try {
        const commitUpperCase = commitSetupManifest(repository, {
          name: '@dsh-studio/setup',
          version: '2.1.0-RC.1',
        })
        const commitExact = commitSetupManifest(repository, {
          name: '@dsh-studio/setup',
          version: '2.1.0-rc.1',
        })
        const index = serveFixtures(home, {
          index: {
            plugins: [
              {
                name: '@dsh-studio/setup',
                versions: [
                  {
                    version: '2.1.0-RC.1',
                    source: {
                      type: 'git',
                      url: repository.url,
                      commit: commitUpperCase,
                      path: 'packages/setup',
                    },
                  },
                  {
                    version: '2.1.0-rc.1',
                    source: {
                      type: 'git',
                      url: repository.url,
                      commit: commitExact,
                      path: 'packages/setup',
                    },
                  },
                ],
              },
            ],
          },
        })
        try {
          const copy = join(home, 'install.ps1')
          cpSync(join(rootDir, 'install.ps1'), copy)
          const args = [
            '-NoProfile',
            '-File',
            copy,
            '-Profile',
            'ci',
            '-DshHome',
            home,
            '-IndexUrl',
            index.url,
            '-Repository',
            repository.url,
            '-SetupVersion',
            '2.1.0-rc.1',
            '-DryRun',
            '-NoHindsight',
          ]
          if (cli !== undefined) args.push('-DshCli', cli)
          const result = shell(pwsh, args, env, 180_000)
          if (result.status !== 0) throw fail(result)
          for (const fragment of [
            `git+${repository.url}#${commitExact}`,
            'version: 2.1.0-rc.1',
            'index lists setup 2.1.0-rc.1',
          ]) {
            if (!result.stdout.includes(fragment)) {
              throw new Error(`the exact index pin lacks "${fragment}"\n${result.stdout.trim()}`)
            }
          }
          if (result.stdout.includes('version: 2.1.0-RC.1')) {
            throw new Error(`the index pin used the other case\n${result.stdout.trim()}`)
          }
        } finally {
          index.stop()
        }
      } finally {
        rmSync(repository.directory, { recursive: true, force: true })
      }
    })

    // A checkout beside the script is the local development source; its own
    // manifest is read directly and the plan names it.
    step('this checkout verifies its own setup manifest', () => {
      const args = [
        '-NoProfile',
        '-File',
        join(rootDir, 'install.ps1'),
        '-Profile',
        'ci',
        '-DshHome',
        home,
        '-DryRun',
        '-NoHindsight',
      ]
      if (cli !== undefined) args.push('-DshCli', cli)
      const result = shell(pwsh, args, env, 120_000)
      if (result.status !== 0) throw fail(result)
      for (const fragment of [
        `setup:   ${join(rootDir, 'packages', 'setup')}`,
        `version: ${localSetupVersion}`,
        'using the setup bundle from this checkout',
      ]) {
        if (!result.stdout.includes(fragment)) {
          throw new Error(`the local plan lacks "${fragment}"\n${result.stdout.trim()}`)
        }
      }
    })

    // The Hindsight phase is machine-level and CI has no key or daemon, so the
    // Hindsight-only mode must plan without a DSH profile, a CLI, or a prompt.
    step('the Hindsight-only mode plans without a profile or CLI', () => {
      const hindsightHome = mkdtempSync(join(tmpRoot, 'installer-hindsight-'))
      try {
        const restrictedEnv: NodeJS.ProcessEnv = {
          ...env,
          PATH: `${join(windowsRoot, 'System32')};${windowsRoot}`,
        }
        const plans = [
          { runner: pwsh, runEnv: env, label: 'the normal PATH', prefix: [] as string[] },
          {
            runner: powershell51,
            runEnv: restrictedEnv,
            label: 'a PATH without uv',
            prefix: ['-ExecutionPolicy', 'Bypass'],
          },
        ]
        for (const plan of plans) {
          const result = shell(
            plan.runner,
            [
              '-NoProfile',
              ...plan.prefix,
              '-File',
              join(rootDir, 'install.ps1'),
              '-HindsightOnly',
              '-DryRun',
              '-DshHome',
              hindsightHome,
            ],
            plan.runEnv,
            120_000,
          )
          if (result.status !== 0) throw fail(result)
          for (const fragment of [
            'Hindsight dry run: no changes will be made',
            'hindsight:',
            'http://127.0.0.1:',
          ]) {
            if (!result.stdout.includes(fragment)) {
              throw new Error(
                `the Hindsight-only plan on ${plan.label} lacks "${fragment}"\n${result.stdout.trim()}`,
              )
            }
          }
          if (result.stdout.includes('Reading the DeepSeek Harness installation')) {
            throw new Error(
              `the Hindsight-only plan on ${plan.label} read a DSH profile\n${result.stdout.trim()}`,
            )
          }
        }
      } finally {
        if (process.env.DSH_KEEP !== '1') {
          try {
            rmSync(hindsightHome, { recursive: true, force: true })
          } catch (error) {
            console.warn(
              `validate-installer: could not remove ${relative(rootDir, hindsightHome)}: ${error instanceof Error ? error.message : String(error)}`,
            )
          }
        }
      }
    })

    // The contradictory switches must fail before the installer reads a profile
    // or writes the isolated home; a guard removal has to fail this step.
    step('contradictory Hindsight options are rejected before any change', () => {
      const conflictHome = mkdtempSync(join(tmpRoot, 'installer-conflict-'))
      try {
        for (const [args, message] of [
          [
            ['-HindsightOnly', '-NoHindsight'],
            '-HindsightOnly and -NoHindsight cannot be combined.',
          ],
          [
            ['-NoHindsight', '-RepairHindsight'],
            '-NoHindsight and -RepairHindsight cannot be combined.',
          ],
        ] as const) {
          const result = shell(
            pwsh,
            [
              '-NoProfile',
              '-File',
              join(rootDir, 'install.ps1'),
              ...args,
              '-DshHome',
              conflictHome,
            ],
            env,
            120_000,
          )
          const output = `${result.stdout}\n${result.stderr}`
          if (result.status === 0) {
            throw new Error(`the installer accepted ${args.join(' ')}\n${output.trim()}`)
          }
          if (!output.includes(message)) {
            throw new Error(
              `the refusal for ${args.join(' ')} lacks "${message}"\n${output.trim()}`,
            )
          }
        }
        if (readdirSync(conflictHome).length > 0) {
          throw new Error('contradictory options changed the isolated Harness home')
        }
      } finally {
        if (process.env.DSH_KEEP !== '1') {
          try {
            rmSync(conflictHome, { recursive: true, force: true })
          } catch (error) {
            console.warn(
              `validate-installer: could not remove ${relative(rootDir, conflictHome)}: ${error instanceof Error ? error.message : String(error)}`,
            )
          }
        }
      }
    })

    // The version comparison needs both sides: a fetchable index whose commit
    // carries a real manifest, and a stub plugin manager reporting a chosen
    // installed version. A stale installed version must fail only after source
    // verification succeeded; a newer same-scope release must update in place.
    step('the installed version is verified and a newer same-scope release updates', () => {
      const repository = initFixtureRepo()
      const index = { stop: (): void => undefined }
      try {
        const commit200 = commitSetupManifest(repository, {
          name: '@dsh-studio/setup',
          version: '2.0.0',
        })
        const commit201 = commitSetupManifest(repository, {
          name: '@dsh-studio/setup',
          version: '2.0.1',
        })
        const commitRc = commitSetupManifest(repository, {
          name: '@dsh-studio/setup',
          version: '2.1.0-rc.1',
        })
        const served = serveFixtures(home, {
          index: {
            plugins: [
              {
                name: '@dsh-studio/setup',
                versions: [
                  {
                    version: '2.0.1',
                    source: {
                      type: 'git',
                      url: repository.url,
                      commit: commit201,
                      path: 'packages/setup',
                    },
                  },
                  {
                    version: '2.0.0',
                    source: {
                      type: 'git',
                      url: repository.url,
                      commit: commit200,
                      path: 'packages/setup',
                    },
                  },
                  {
                    version: '2.1.0-rc.1',
                    source: {
                      type: 'git',
                      url: repository.url,
                      commit: commitRc,
                      path: 'packages/setup',
                    },
                  },
                ],
              },
            ],
          },
        })
        index.stop = served.stop
        const run = (options: {
          installedVersion: string
          setupVersion?: string
          seed?: (manifest: ProfileManifest) => void
        }) => {
          const runHome = mkdtempSync(join(tmpRoot, 'installer-market-'))
          // A downloaded copy, like the documented one-liner: it has no checkout
          // beside it, so the index is the source instead of the local repository.
          const installerCopy = join(runHome, 'install.ps1')
          cpSync(join(rootDir, 'install.ps1'), installerCopy)
          const profileDir = join(runHome, 'profiles', 'market')
          mkdirSync(profileDir, { recursive: true })
          const manifest: ProfileManifest = {
            name: 'market',
            dependencies: {},
            dsh: { profile: { bundles: [] } },
          }
          options.seed?.(manifest)
          writeFileSync(join(profileDir, 'package.json'), JSON.stringify(manifest))
          const stub = writeStubCli(runHome)
          const args = [
            '-NoProfile',
            '-File',
            installerCopy,
            '-Profile',
            'market',
            '-DshHome',
            runHome,
            '-DshCli',
            stub,
            '-IndexUrl',
            served.url,
            '-NoStopApp',
            '-NoRestart',
            '-NoDesktopShortcut',
            '-NoHindsight',
          ]
          if (options.setupVersion !== undefined) args.push('-SetupVersion', options.setupVersion)
          try {
            const result = shell(
              pwsh,
              args,
              {
                ...env,
                DSH_HOME: runHome,
                STUB_DSH_VERSION: dshVersion,
                STUB_INSTALLED_VERSION: options.installedVersion,
              },
              240_000,
            )
            return {
              result,
              output: `${result.stdout}\n${result.stderr}`,
              installed: readJson<ProfileManifest>(join(profileDir, 'package.json')),
            }
          } finally {
            cleanup(runHome)
          }
        }

        const mismatch = run({ installedVersion: '1.9.0', setupVersion: '2.0.0' })
        if (mismatch.result.status === 0) {
          throw new Error(`a stale installed version passed\n${mismatch.output.trim()}`)
        }
        for (const fragment of [
          'index lists setup 2.0.0',
          '1.9.0',
          '2.0.0',
          'is not the resolved',
        ]) {
          if (!mismatch.output.includes(fragment)) {
            throw new Error(
              `the version failure does not name "${fragment}"\n${mismatch.output.trim()}`,
            )
          }
        }

        const matching = run({ installedVersion: '2.0.0', setupVersion: '2.0.0' })
        if (matching.result.status !== 0) throw fail(matching.result)
        if (!matching.output.includes('setup version 2.0.0')) {
          throw new Error(
            `the run does not report the installed version\n${matching.output.trim()}`,
          )
        }

        // A prerelease differing only in letter case is a different version,
        // so the installed manifest must not pass the exact-version check.
        const caseMismatch = run({
          installedVersion: '2.1.0-RC.1',
          setupVersion: '2.1.0-rc.1',
        })
        if (caseMismatch.result.status === 0) {
          throw new Error(
            `a case-different installed version passed\n${caseMismatch.output.trim()}`,
          )
        }
        for (const fragment of ['2.1.0-RC.1', '2.1.0-rc.1', 'is not the resolved']) {
          if (!caseMismatch.output.includes(fragment)) {
            throw new Error(
              `the case-mismatch failure does not name "${fragment}"\n${caseMismatch.output.trim()}`,
            )
          }
        }

        const update = run({
          installedVersion: '2.0.1',
          seed: (manifest) => {
            manifest.dependencies = { '@dsh-studio/setup': 'stub' }
            manifest.dsh = {
              profile: { bundles: ['@deepseek-ai/dsh-base', '@dsh-studio/setup'] },
            }
          },
        })
        if (update.result.status !== 0) throw fail(update.result)
        if (!update.output.includes('setup version 2.0.1')) {
          throw new Error(`the update does not report 2.0.1\n${update.output.trim()}`)
        }
        const dependency = update.installed.dependencies?.['@dsh-studio/setup'] ?? ''
        if (!dependency.includes(`#${commit201}`)) {
          throw new Error(`the update did not install the resolved commit: ${dependency}`)
        }
        const bundles = update.installed.dsh?.profile?.bundles ?? []
        if (bundles[bundles.length - 1] !== '@dsh-studio/setup') {
          throw new Error(`the setup bundle is not last after an update: ${bundles.join(', ')}`)
        }
        if (bundles[0] !== '@deepseek-ai/dsh-base') {
          throw new Error(`the update reordered the owner's bundles: ${bundles.join(', ')}`)
        }
      } finally {
        index.stop()
        rmSync(repository.directory, { recursive: true, force: true })
      }
    })

    // The migration guard reads the target manifest before any write and takes
    // precedence over an update, even when the new setup is already selected.
    // Every refusal must leave the profile tree byte-identical and create no
    // backup directory.
    step('the installer refuses every legacy bundle shape before writing', () => {
      const cases: Array<{
        label: string
        manifest: ProfileManifest
        nodeModules: Record<string, string>
        fragments: string[]
      }> = [
        {
          label: 'legacy setup',
          manifest: {
            dependencies: { '@dsh-setup/setup': 'stub' },
            dsh: { profile: { bundles: ['@dsh-setup/setup'] } },
          },
          nodeModules: {
            '@dsh-setup/setup/package.json': '{"name":"@dsh-setup/setup","version":"1.1.0"}',
          },
          fragments: ['@dsh-setup/setup', 'remove', 'install.ps1'],
        },
        {
          label: 'mixed profile',
          manifest: {
            dependencies: {
              '@dsh-setup/setup': 'stub',
              '@dsh-studio/setup': 'stub',
              '@dsh-setup/plugin-ponytail': 'stub',
            },
            dsh: {
              profile: {
                bundles: ['@dsh-setup/setup', '@dsh-studio/setup', '@dsh-setup/plugin-ponytail'],
              },
            },
          },
          nodeModules: {
            '@dsh-setup/setup/package.json': '{"name":"@dsh-setup/setup","version":"1.1.0"}',
            '@dsh-setup/plugin-ponytail/package.json':
              '{"name":"@dsh-setup/plugin-ponytail","version":"1.1.0"}',
            'keep.txt': 'keep',
          },
          fragments: [
            '@dsh-setup/setup',
            '@dsh-setup/plugin-ponytail',
            'remove',
            '@dsh-studio/setup',
          ],
        },
        {
          label: 'mixed profile with a legacy optional dependency',
          manifest: {
            dependencies: { '@dsh-studio/setup': 'stub' },
            optionalDependencies: { '@dsh-setup/setup': 'stub' },
            dsh: { profile: { bundles: ['@dsh-studio/setup'] } },
          },
          nodeModules: { 'keep.txt': 'keep' },
          fragments: ['@dsh-setup/setup', 'remove', 'install.ps1'],
        },
        {
          label: 'mixed profile with a legacy development dependency',
          manifest: {
            dependencies: { '@dsh-studio/setup': 'stub' },
            devDependencies: { '@dsh-setup/plugin-ponytail': 'stub' },
            dsh: { profile: { bundles: ['@dsh-studio/setup'] } },
          },
          nodeModules: { 'keep.txt': 'keep' },
          fragments: ['@dsh-setup/plugin-ponytail', 'remove', '@dsh-studio/plugin-*'],
        },
        {
          label: 'standalone legacy plugin',
          manifest: {
            dependencies: { '@dsh-setup/plugin-ponytail': 'stub' },
            dsh: { profile: { bundles: ['@dsh-setup/plugin-ponytail'] } },
          },
          nodeModules: {
            '@dsh-setup/plugin-ponytail/package.json':
              '{"name":"@dsh-setup/plugin-ponytail","version":"1.1.0"}',
          },
          fragments: ['@dsh-setup/plugin-ponytail', 'remove', '@dsh-studio/plugin-*'],
        },
        {
          label: 'legacy dependency only',
          manifest: {
            dependencies: { '@dsh-setup/setup': 'stub' },
            dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
          },
          nodeModules: {
            '@dsh-setup/setup/package.json': '{"name":"@dsh-setup/setup","version":"1.1.0"}',
            'keep.txt': 'keep',
          },
          fragments: ['@dsh-setup/setup', 'remove', 'install.ps1'],
        },
        {
          label: 'legacy selection only',
          manifest: {
            dependencies: {},
            dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@dsh-setup/plugin-rtk'] } },
          },
          nodeModules: {
            '@dsh-setup/plugin-rtk/package.json':
              '{"name":"@dsh-setup/plugin-rtk","version":"1.1.0"}',
            'keep.txt': 'keep',
          },
          fragments: ['@dsh-setup/plugin-rtk', 'remove', '@dsh-studio/plugin-*'],
        },
      ]
      for (const legacyCase of cases) {
        const fixture = makeCaseProfile('installer-legacy-', 'ci', legacyCase.manifest, {
          patch: '- id: owner-row\n  config:\n    keep: true\n',
          nodeModules: legacyCase.nodeModules,
        })
        try {
          const before = hashTree(fixture.caseProfile)
          const result = runInstaller(fixture.caseHome, 'ci', fixture.stub, [
            '-SetupSpec',
            setupSpec,
            '-NoStopApp',
            '-NoRestart',
            '-NoDesktopShortcut',
            '-NoHindsight',
          ])
          expectRefused(result, legacyCase.fragments, legacyCase.label)
          assertRefusalLeftProfileAlone(
            fixture.caseHome,
            fixture.caseProfile,
            before,
            legacyCase.label,
          )
          const dryRun = runInstaller(fixture.caseHome, 'ci', fixture.stub, [
            '-SetupSpec',
            setupSpec,
            '-DryRun',
            '-NoHindsight',
          ])
          expectRefused(dryRun, legacyCase.fragments, `${legacyCase.label} dry run`)
          assertRefusalLeftProfileAlone(
            fixture.caseHome,
            fixture.caseProfile,
            before,
            `${legacyCase.label} dry run`,
          )
        } finally {
          cleanup(fixture.caseHome)
        }
      }
    })

    // The 2.0.0 floor applies to an explicit version and the tag fallback; the
    // legacy identity is refused before any target-profile write.
    step('the setup floor refuses a legacy version and a legacy-tag-only fallback', () => {
      const versionFixture = makeCaseProfile('installer-floor-', 'ci', {
        dependencies: { '@dsh-studio/setup': 'stub' },
        dsh: { profile: { bundles: ['@dsh-studio/setup'] } },
      })
      try {
        const before = hashTree(versionFixture.caseProfile)
        for (const extra of [
          ['-SetupVersion', '0.62.2', '-NoHindsight'],
          ['-SetupVersion', '0.62.2', '-DryRun', '-NoHindsight'],
        ]) {
          const result = runInstaller(versionFixture.caseHome, 'ci', versionFixture.stub, extra)
          expectRefused(result, ['0.62.2', '2.0.0', '@dsh-studio/setup'], '-SetupVersion floor')
          assertRefusalLeftProfileAlone(
            versionFixture.caseHome,
            versionFixture.caseProfile,
            before,
            '-SetupVersion floor',
          )
        }
      } finally {
        cleanup(versionFixture.caseHome)
      }

      const repository = initFixtureRepo()
      const index = { stop: (): void => undefined }
      const tagFixture = makeCaseProfile('installer-tag-', 'ci', {
        dependencies: {},
        dsh: { profile: { bundles: [] } },
      })
      try {
        writeFileSync(join(repository.directory, 'README.md'), 'legacy only\n')
        runGit(repository.directory, ['add', '-A'])
        runGit(repository.directory, [...gitIdentity, 'commit', '-q', '-m', 'legacy release'])
        tagFixtureRepo(repository, 'v1.1.0')
        const served = serveFixtures(tagFixture.caseHome, { index: { plugins: [] } })
        index.stop = served.stop
        const before = hashTree(tagFixture.caseProfile)
        const result = runDownloadedInstaller(tagFixture.caseHome, 'ci', tagFixture.stub, [
          '-IndexUrl',
          served.url,
          '-Repository',
          repository.url,
          '-NoStopApp',
          '-NoRestart',
          '-NoDesktopShortcut',
          '-NoHindsight',
        ])
        expectRefused(result, ['v1.1.0', '2.0.0', '@dsh-studio/setup'], 'legacy tag fallback')
        assertRefusalLeftProfileAlone(
          tagFixture.caseHome,
          tagFixture.caseProfile,
          before,
          'legacy tag fallback',
        )
      } finally {
        index.stop()
        cleanup(tagFixture.caseHome)
        rmSync(repository.directory, { recursive: true, force: true })
      }
    })

    // A checkout beside the script is read directly; a legacy or below-floor
    // manifest is refused before the profile is touched, in both modes.
    step('a legacy or below-floor local checkout is refused in normal and dry-run mode', () => {
      const checkout = mkdtempSync(join(tmpRoot, 'installer-checkout-'))
      try {
        cpSync(join(rootDir, 'install.ps1'), join(checkout, 'install.ps1'))
        mkdirSync(join(checkout, 'packages', 'setup'), { recursive: true })
        for (const checkoutCase of [
          {
            label: 'legacy checkout',
            manifest: { name: '@dsh-setup/setup', version: '1.1.0' },
            fragments: ['@dsh-setup/setup', '@dsh-studio/setup'],
          },
          {
            label: 'below-floor checkout',
            manifest: { name: '@dsh-studio/setup', version: '1.1.0' },
            fragments: ['1.1.0', '2.0.0', '@dsh-studio/setup'],
          },
        ]) {
          writeFileSync(
            join(checkout, 'packages', 'setup', 'package.json'),
            JSON.stringify(checkoutCase.manifest),
          )
          const fixture = makeCaseProfile('installer-local-refused-', 'ci', {
            dependencies: {},
            dsh: { profile: { bundles: [] } },
          })
          try {
            const before = hashTree(fixture.caseProfile)
            for (const mode of ['normal', 'dry run'] as const) {
              const extra = ['-NoStopApp', '-NoRestart', '-NoDesktopShortcut', '-NoHindsight']
              if (mode === 'dry run') extra.push('-DryRun')
              const result = shell(
                pwsh,
                [
                  '-NoProfile',
                  '-File',
                  join(checkout, 'install.ps1'),
                  '-Profile',
                  'ci',
                  '-DshHome',
                  fixture.caseHome,
                  '-DshCli',
                  fixture.stub,
                  ...extra,
                ],
                { ...env, DSH_HOME: fixture.caseHome, STUB_DSH_VERSION: dshVersion },
                240_000,
              )
              expectRefused(result, checkoutCase.fragments, `${checkoutCase.label} ${mode}`)
              assertRefusalLeftProfileAlone(
                fixture.caseHome,
                fixture.caseProfile,
                before,
                `${checkoutCase.label} ${mode}`,
              )
              if (existsSync(join(fixture.caseProfile, '.dsh-studio-archives'))) {
                throw new Error(`${checkoutCase.label} ${mode}: retained a refused archive`)
              }
            }
          } finally {
            cleanup(fixture.caseHome)
          }
        }
      } finally {
        cleanup(checkout)
      }
    })

    // A package name is an exact identity: a case-only change is a different
    // package. The local checkout, registry, and index paths each refuse it
    // before the target profile is written, and a dry run reports the same
    // refusal.
    step('a case-only package-name mismatch is refused before writing', () => {
      const checkout = mkdtempSync(join(tmpRoot, 'installer-case-checkout-'))
      const repository = initFixtureRepo()
      const indexes: Array<() => void> = []
      try {
        cpSync(join(rootDir, 'install.ps1'), join(checkout, 'install.ps1'))
        mkdirSync(join(checkout, 'packages', 'setup'), { recursive: true })
        writeFileSync(
          join(checkout, 'packages', 'setup', 'package.json'),
          JSON.stringify({ name: '@DSH-Studio/setup', version: '2.0.0' }),
        )
        const checkoutFixture = makeCaseProfile('installer-case-checkout-', 'ci', {
          dependencies: {},
          dsh: { profile: { bundles: [] } },
        })
        try {
          const before = hashTree(checkoutFixture.caseProfile)
          for (const mode of ['normal', 'dry run'] as const) {
            const extra = ['-NoStopApp', '-NoRestart', '-NoDesktopShortcut', '-NoHindsight']
            if (mode === 'dry run') extra.push('-DryRun')
            const result = shell(
              pwsh,
              [
                '-NoProfile',
                '-File',
                join(checkout, 'install.ps1'),
                '-Profile',
                'ci',
                '-DshHome',
                checkoutFixture.caseHome,
                '-DshCli',
                checkoutFixture.stub,
                ...extra,
              ],
              { ...env, DSH_HOME: checkoutFixture.caseHome, STUB_DSH_VERSION: dshVersion },
              240_000,
            )
            expectRefused(
              result,
              ['@DSH-Studio/setup', '@dsh-studio/setup'],
              `case-mismatched checkout ${mode}`,
            )
            assertRefusalLeftProfileAlone(
              checkoutFixture.caseHome,
              checkoutFixture.caseProfile,
              before,
              `case-mismatched checkout ${mode}`,
            )
          }
        } finally {
          cleanup(checkoutFixture.caseHome)
        }

        const registryFixture = makeCaseProfile('installer-case-registry-', 'ci', {
          dependencies: {},
          dsh: { profile: { bundles: [] } },
        })
        try {
          const before = hashTree(registryFixture.caseProfile)
          for (const mode of ['normal', 'dry run'] as const) {
            const extra = ['-SetupSpec', '@DSH-Studio/setup', '-NoHindsight']
            if (mode === 'dry run') extra.push('-DryRun')
            const result = runInstaller(registryFixture.caseHome, 'ci', registryFixture.stub, extra)
            expectRefused(
              result,
              ['@DSH-Studio/setup', '@dsh-studio/setup', 'expected'],
              `case-mismatched registry spec ${mode}`,
            )
            assertRefusalLeftProfileAlone(
              registryFixture.caseHome,
              registryFixture.caseProfile,
              before,
              `case-mismatched registry spec ${mode}`,
            )
          }
        } finally {
          cleanup(registryFixture.caseHome)
        }

        const commit = commitSetupManifest(repository, {
          name: '@dsh-studio/setup',
          version: '2.0.0',
        })
        const index = serveFixtures(home, {
          index: {
            plugins: [
              {
                name: '@DSH-Studio/setup',
                versions: [
                  {
                    version: '2.0.0',
                    source: {
                      type: 'git',
                      url: repository.url,
                      commit,
                      path: 'packages/setup',
                    },
                  },
                ],
              },
            ],
          },
        })
        indexes.push(index.stop)
        const indexFixture = makeCaseProfile('installer-case-index-', 'ci', {
          dependencies: {},
          dsh: { profile: { bundles: [] } },
        })
        try {
          const before = hashTree(indexFixture.caseProfile)
          for (const mode of ['normal', 'dry run'] as const) {
            const extra = [
              '-IndexUrl',
              index.url,
              '-Repository',
              repository.url,
              '-NoStopApp',
              '-NoRestart',
              '-NoDesktopShortcut',
              '-NoHindsight',
            ]
            if (mode === 'dry run') extra.push('-DryRun')
            const result = runDownloadedInstaller(
              indexFixture.caseHome,
              'ci',
              indexFixture.stub,
              extra,
            )
            expectRefused(
              result,
              ['Cannot resolve the setup release'],
              `case-mismatched index entry ${mode}`,
            )
            assertRefusalLeftProfileAlone(
              indexFixture.caseHome,
              indexFixture.caseProfile,
              before,
              `case-mismatched index entry ${mode}`,
            )
          }
        } finally {
          cleanup(indexFixture.caseHome)
        }
      } finally {
        for (const stop of indexes) stop()
        cleanup(checkout)
        rmSync(repository.directory, { recursive: true, force: true })
      }
    })

    // A correctly named entry or a version-pinned tag still resolves a manifest;
    // a legacy package or a version other than the resolved one is refused.
    step('a named index entry or fallback tag with a mismatched manifest is refused', () => {
      const repository = initFixtureRepo()
      const indexes: Array<() => void> = []
      try {
        const legacyCommit = commitSetupManifest(repository, {
          name: '@dsh-setup/setup',
          version: '1.1.0',
        })
        const served = serveFixtures(home, {
          index: {
            plugins: [
              {
                name: '@dsh-studio/setup',
                versions: [
                  {
                    version: '2.0.0',
                    source: {
                      type: 'git',
                      url: repository.url,
                      commit: legacyCommit,
                      path: 'packages/setup',
                    },
                  },
                ],
              },
            ],
          },
        })
        indexes.push(served.stop)
        const legacyFixture = makeCaseProfile('installer-index-legacy-', 'ci', {
          dependencies: {},
          dsh: { profile: { bundles: [] } },
        })
        try {
          const before = hashTree(legacyFixture.caseProfile)
          const result = runDownloadedInstaller(legacyFixture.caseHome, 'ci', legacyFixture.stub, [
            '-IndexUrl',
            served.url,
            '-NoStopApp',
            '-NoRestart',
            '-NoDesktopShortcut',
            '-NoHindsight',
          ])
          expectRefused(result, ['@dsh-setup/setup', '@dsh-studio/setup'], 'legacy index manifest')
          assertRefusalLeftProfileAlone(
            legacyFixture.caseHome,
            legacyFixture.caseProfile,
            before,
            'legacy index manifest',
          )
        } finally {
          cleanup(legacyFixture.caseHome)
        }

        const mismatchedCommit = commitSetupManifest(repository, {
          name: '@dsh-studio/setup',
          version: '2.0.1',
        })
        const mismatched = serveFixtures(home, {
          index: {
            plugins: [
              {
                name: '@dsh-studio/setup',
                versions: [
                  {
                    version: '2.0.0',
                    source: {
                      type: 'git',
                      url: repository.url,
                      commit: mismatchedCommit,
                      path: 'packages/setup',
                    },
                  },
                ],
              },
            ],
          },
        })
        indexes.push(mismatched.stop)
        const entryFixture = makeCaseProfile('installer-index-version-', 'ci', {
          dependencies: {},
          dsh: { profile: { bundles: [] } },
        })
        try {
          const before = hashTree(entryFixture.caseProfile)
          const result = runDownloadedInstaller(entryFixture.caseHome, 'ci', entryFixture.stub, [
            '-IndexUrl',
            mismatched.url,
            '-NoStopApp',
            '-NoRestart',
            '-NoDesktopShortcut',
            '-NoHindsight',
          ])
          expectRefused(result, ['2.0.1', '2.0.0'], 'mismatched index manifest')
          assertRefusalLeftProfileAlone(
            entryFixture.caseHome,
            entryFixture.caseProfile,
            before,
            'mismatched index manifest',
          )
        } finally {
          cleanup(entryFixture.caseHome)
        }

        tagFixtureRepo(repository, 'v2.0.0')
        const tagIndex = serveFixtures(home, { index: { plugins: [] } })
        indexes.push(tagIndex.stop)
        const tagFixture = makeCaseProfile('installer-tag-mismatch-', 'ci', {
          dependencies: {},
          dsh: { profile: { bundles: [] } },
        })
        try {
          const before = hashTree(tagFixture.caseProfile)
          const result = runDownloadedInstaller(tagFixture.caseHome, 'ci', tagFixture.stub, [
            '-IndexUrl',
            tagIndex.url,
            '-Repository',
            repository.url,
            '-NoStopApp',
            '-NoRestart',
            '-NoDesktopShortcut',
            '-NoHindsight',
          ])
          expectRefused(result, ['v2.0.0', '2.0.1', '2.0.0'], 'mismatched fallback tag')
          assertRefusalLeftProfileAlone(
            tagFixture.caseHome,
            tagFixture.caseProfile,
            before,
            'mismatched fallback tag',
          )
        } finally {
          cleanup(tagFixture.caseHome)
        }
      } finally {
        for (const stop of indexes) stop()
        rmSync(repository.directory, { recursive: true, force: true })
      }
    })

    // An explicit source is staged and verified before the profile changes; a
    // legacy directory is refused identically in normal and dry-run modes.
    step('a legacy explicit setup spec is refused in normal and dry-run mode', () => {
      const legacyDirectory = mkdtempSync(join(tmpRoot, 'installer-legacy-spec-'))
      const fixture = makeCaseProfile(
        'installer-spec-refused-',
        'ci',
        {
          dependencies: { '@dsh-studio/setup': 'local' },
          dsh: { profile: { bundles: ['@dsh-studio/setup'] } },
        },
        {
          patch: '- id: owner-row\n  config:\n    keep: true\n',
          nodeModules: {
            '@dsh-studio/setup/package.json': '{"name":"@dsh-studio/setup","version":"2.0.0"}',
            'keep.txt': 'keep',
          },
        },
      )
      try {
        writeFileSync(
          join(legacyDirectory, 'package.json'),
          JSON.stringify({ name: '@dsh-setup/setup', version: '1.1.0' }),
        )
        const before = hashTree(fixture.caseProfile)
        for (const mode of ['normal', 'dry run'] as const) {
          const extra = ['-SetupSpec', legacyDirectory, '-NoHindsight']
          if (mode === 'dry run') extra.splice(2, 0, '-DryRun')
          const result = runInstaller(fixture.caseHome, 'ci', fixture.stub, extra)
          expectRefused(
            result,
            ['@dsh-setup/setup', '@dsh-studio/setup'],
            `legacy -SetupSpec ${mode}`,
          )
          assertRefusalLeftProfileAlone(
            fixture.caseHome,
            fixture.caseProfile,
            before,
            `legacy -SetupSpec ${mode}`,
          )
          if (existsSync(join(fixture.caseProfile, '.dsh-studio-archives'))) {
            throw new Error(`legacy -SetupSpec ${mode}: retained a refused archive`)
          }
        }
      } finally {
        cleanup(fixture.caseHome)
        cleanup(legacyDirectory)
      }
    })

    // A Git override is resolved and staged at its commit; a non-default branch
    // exists only as a fetched origin ref in a fresh clone, and the profile
    // records that commit, not the branch the user passed. Windows PowerShell
    // 5.1 turns the first absent local ref's stderr into a terminating error,
    // so both hosts must reach the origin/<branch> fallback. A fragment that is
    // only `path:` keeps HEAD and selects the subdirectory.
    step('a Git override resolves its commit and a path-only fragment at HEAD', () => {
      const repository = initFixtureRepo()
      try {
        const mainCommit = commitSetupManifest(
          repository,
          {
            name: '@dsh-studio/setup',
            version: '2.0.0',
          },
          'main',
        )
        runGit(repository.directory, ['checkout', '-q', '-b', 'feature-install'])
        const featureCommit = commitSetupManifest(
          repository,
          {
            name: '@dsh-studio/setup',
            version: '2.0.0',
          },
          'feature',
        )
        runGit(repository.directory, ['checkout', '-q', 'main'])
        const specCases = [
          {
            label: 'non-default branch',
            spec: `git+${repository.url}#feature-install`,
            commit: featureCommit,
          },
          {
            label: 'path-only fragment at HEAD',
            spec: `git+${repository.url}#path:/packages/setup`,
            commit: mainCommit,
          },
        ]
        for (const runner of [
          { label: 'pwsh', command: pwsh, prefix: [] as string[] },
          {
            label: 'Windows PowerShell 5.1',
            command: powershell51,
            prefix: ['-ExecutionPolicy', 'Bypass'],
          },
        ]) {
          for (const specCase of specCases) {
            const fixture = makeCaseProfile('installer-git-override-', 'ci', {
              dependencies: {},
              dsh: { profile: { bundles: [] } },
            })
            const label = `${runner.label} ${specCase.label}`
            try {
              const result = runInstaller(
                fixture.caseHome,
                'ci',
                fixture.stub,
                [
                  '-SetupSpec',
                  specCase.spec,
                  '-NoStopApp',
                  '-NoRestart',
                  '-NoDesktopShortcut',
                  '-NoHindsight',
                ],
                { STUB_INSTALLED_VERSION: '2.0.0' },
                runner.command,
                runner.prefix,
              )
              if (result.status !== 0) throw fail(result)
              const installed = readJson<ProfileManifest>(join(fixture.caseProfile, 'package.json'))
              const dependency = installed.dependencies?.['@dsh-studio/setup'] ?? ''
              for (const fragment of [`#${specCase.commit}`, '&path:/packages/setup']) {
                if (!dependency.includes(fragment)) {
                  throw new Error(
                    `${label}: the installed Git spec lacks "${fragment}": ${dependency}`,
                  )
                }
              }
              if (dependency.includes('#feature-install')) {
                throw new Error(`${label}: the installed Git spec kept the branch: ${dependency}`)
              }
              if (!result.stdout.includes(`git+${repository.url}#${specCase.commit}`)) {
                throw new Error(
                  `${label}: the plan does not name the staged commit\n${result.stdout.trim()}`,
                )
              }
            } finally {
              cleanup(fixture.caseHome)
            }
          }
        }
      } finally {
        rmSync(repository.directory, { recursive: true, force: true })
      }
    })

    // A `gitlab:`/`bitbucket:` shorthand expands to the canonical repository
    // URL before cloning, and the planned install spec carries that same URL.
    // `insteadOf` maps the canonical host to a local fixture, so the run proves
    // the expansion without network access.
    step('the gitlab and bitbucket shorthands expand to canonical repository URLs', () => {
      const hostRoot = mkdtempSync(join(tmpRoot, 'installer-shorthand-'))
      try {
        for (const host of ['gitlab.com', 'bitbucket.org']) {
          const directory = join(hostRoot, host, 'owner', 'repo.git')
          mkdirSync(directory, { recursive: true })
          runGit(directory, ['init', '-q', '-b', 'main'])
          const commit = commitSetupManifest(
            { directory, url: pathToFileURL(directory).href },
            { name: '@dsh-studio/setup', version: '2.0.0' },
          )
          const gitConfig = join(hostRoot, `${host}.gitconfig`)
          writeFileSync(
            gitConfig,
            `[url "${pathToFileURL(directory).href}"]\n\tinsteadOf = https://${host}/owner/repo.git\n`,
          )
          const shorthand = `${host === 'gitlab.com' ? 'gitlab' : 'bitbucket'}:owner/repo`
          const canonical = `https://${host}/owner/repo.git`
          const fixture = makeCaseProfile('installer-shorthand-', 'ci', {
            dependencies: {},
            dsh: { profile: { bundles: [] } },
          })
          try {
            const result = runInstaller(
              fixture.caseHome,
              'ci',
              fixture.stub,
              ['-SetupSpec', shorthand, '-DryRun', '-NoHindsight'],
              {
                GIT_CONFIG_GLOBAL: gitConfig,
                GIT_CONFIG_NOSYSTEM: '1',
              },
            )
            if (result.status !== 0) throw fail(result)
            if (!result.stdout.includes(`git+${canonical}#${commit}&path:/packages/setup`)) {
              throw new Error(
                `${shorthand}: the plan does not pin the canonical URL\n${result.stdout.trim()}`,
              )
            }
            if (result.stdout.includes(`git+${shorthand}`)) {
              throw new Error(`${shorthand}: the plan kept the shorthand\n${result.stdout.trim()}`)
            }
          } finally {
            cleanup(fixture.caseHome)
          }
        }
      } finally {
        cleanup(hostRoot)
      }
    })

    // An explicit HTTP(S) repository URL is cloned verbatim. Appending `.git`
    // would break a Git endpoint that answers only at its suffixless path.
    step('an explicit HTTP(S) Git URL is cloned without an appended .git suffix', () => {
      const repository = initFixtureRepo()
      const fixture = makeCaseProfile('installer-git-http-', 'ci', {
        dependencies: {},
        dsh: { profile: { bundles: [] } },
      })
      const bare = join(fixture.caseHome, 'suffixless')
      const server = serveFixtures(fixture.caseHome, {
        index: { plugins: [] },
        git: { '/suffixless': bare },
      })
      try {
        const commit = commitSetupManifest(repository, {
          name: '@dsh-studio/setup',
          version: '2.0.0',
        })
        // Dumb HTTP serves the bare repository's files; git only has to read
        // `info/refs` and its loose objects, so no smart-HTTP backend is needed.
        runGit(repository.directory, ['clone', '--quiet', '--bare', repository.directory, bare])
        runGit(bare, ['update-server-info'])
        const url = `${server.base}/suffixless`
        const result = runInstaller(
          fixture.caseHome,
          'ci',
          fixture.stub,
          [
            '-SetupSpec',
            `${url}#${commit}`,
            '-NoStopApp',
            '-NoRestart',
            '-NoDesktopShortcut',
            '-NoHindsight',
          ],
          { STUB_INSTALLED_VERSION: '2.0.0' },
        )
        if (result.status !== 0) throw fail(result)
        const installed = readJson<ProfileManifest>(join(fixture.caseProfile, 'package.json'))
        const spec = installed.dependencies?.['@dsh-studio/setup'] ?? ''
        for (const fragment of [`git+${url}#${commit}`, '&path:/packages/setup']) {
          if (!spec.includes(fragment)) {
            throw new Error(`the installed spec lacks "${fragment}": ${spec}`)
          }
        }
        if (spec.includes(`${url}.git`)) {
          throw new Error(`the installed spec appended a .git suffix: ${spec}`)
        }
        if (!result.stdout.includes(`git+${url}#${commit}`)) {
          throw new Error(`the plan lacks the suffixless URL\n${result.stdout.trim()}`)
        }
      } finally {
        server.stop()
        cleanup(fixture.caseHome)
        rmSync(repository.directory, { recursive: true, force: true })
      }
    })

    // A packed source is retained as one content-addressed file per digest and
    // installed from that retained copy; the registry route serves a packument
    // whose tarball is the same fixture bytes.
    step('a served archive and a registry spec are retained and reinstalled', () => {
      const archiveA = packSetupArchive({ version: '2.0.0', marker: 'a' })
      const archiveB = packSetupArchive({ version: '2.0.0', marker: 'b' })
      const archiveC = packSetupArchive({ version: '2.0.0', marker: 'c' })
      const fixture = makeCaseProfile('installer-packed-', 'packed', {
        dependencies: { '@dsh-studio/setup': 'local' },
        dsh: { profile: { bundles: ['@dsh-studio/setup'] } },
      })
      const server = serveFixtures(fixture.caseHome, {
        index: { plugins: [] },
        archives: {
          '/archives/a.tgz': archiveA.archive,
          '/archives/b.tgz': archiveB.archive,
          '/archives/extensionless': archiveC.archive,
        },
        registry: {
          '/registry/@dsh-studio/setup': {
            'dist-tags': { latest: '2.0.0' },
            versions: {
              '2.0.0': {
                dist: { tarball: '__BASE__/archives/b.tgz' },
              },
            },
          },
        },
      })
      try {
        const resultA = runInstaller(
          fixture.caseHome,
          'packed',
          fixture.stub,
          [
            '-SetupSpec',
            `${server.base}/archives/a.tgz`,
            '-NoStopApp',
            '-NoRestart',
            '-NoDesktopShortcut',
            '-NoHindsight',
          ],
          { STUB_INSTALLED_VERSION: '2.0.0', STUB_PROFILE_LOCKFILE: '1' },
        )
        if (resultA.status !== 0) throw fail(resultA)
        const digestA = sha256(archiveA.archive)
        const retainedA = join(
          fixture.caseProfile,
          '.dsh-studio-archives',
          `setup-2.0.0-${digestA}.tgz`,
        )
        if (!existsSync(retainedA)) {
          throw new Error(`the served archive was not retained at ${retainedA}`)
        }
        if (sha256(retainedA) !== digestA) {
          throw new Error('the retained archive bytes differ from the served archive')
        }
        const manifestA = readJson<ProfileManifest>(join(fixture.caseProfile, 'package.json'))
        const lockfileA = readFileSync(join(fixture.caseProfile, 'pnpm-lock.yaml'), 'utf8')
        const specA = manifestA.dependencies?.['@dsh-studio/setup'] ?? ''
        if (specA !== `file:.dsh-studio-archives/setup-2.0.0-${digestA}.tgz`) {
          throw new Error(`the profile records the wrong retained spec: ${specA}`)
        }
        if (!existsSync(join(fixture.caseHome, '.dsh-studio-backups'))) {
          throw new Error('the packed run did not back up into .dsh-studio-backups')
        }
        if (existsSync(join(fixture.caseHome, '.dsh-setup-backups'))) {
          throw new Error('the packed run still uses .dsh-setup-backups')
        }

        const resultB = runInstaller(
          fixture.caseHome,
          'packed',
          fixture.stub,
          [
            '-SetupSpec',
            '@dsh-studio/setup@2.0.0',
            '-NoStopApp',
            '-NoRestart',
            '-NoDesktopShortcut',
            '-NoHindsight',
          ],
          {
            STUB_INSTALLED_VERSION: '2.0.0',
            STUB_PROFILE_LOCKFILE: '1',
            npm_config_registry: `${server.base}/registry/`,
          },
        )
        if (resultB.status !== 0) throw fail(resultB)
        const digestB = sha256(archiveB.archive)
        const retainedB = join(
          fixture.caseProfile,
          '.dsh-studio-archives',
          `setup-2.0.0-${digestB}.tgz`,
        )
        if (!existsSync(retainedB)) {
          throw new Error(`the registry archive was not retained at ${retainedB}`)
        }
        if (sha256(retainedB) !== digestB) {
          throw new Error('the retained registry archive bytes differ from the served archive')
        }
        if (digestA === digestB) throw new Error('two different tarballs share one digest')
        if (!existsSync(retainedA)) {
          throw new Error('the second packed run removed the first retained archive')
        }
        const manifestB = readJson<ProfileManifest>(join(fixture.caseProfile, 'package.json'))
        const lockfileB = readFileSync(join(fixture.caseProfile, 'pnpm-lock.yaml'), 'utf8')
        const specB = manifestB.dependencies?.['@dsh-studio/setup'] ?? ''
        if (specB !== `file:.dsh-studio-archives/setup-2.0.0-${digestB}.tgz`) {
          throw new Error(`the profile records the wrong registry spec: ${specB}`)
        }

        // A packed response is recognized by its bytes, so a download URL with
        // no tarball suffix installs exactly like a .tgz URL.
        const resultC = runInstaller(
          fixture.caseHome,
          'packed',
          fixture.stub,
          [
            '-SetupSpec',
            `${server.base}/archives/extensionless`,
            '-NoStopApp',
            '-NoRestart',
            '-NoDesktopShortcut',
            '-NoHindsight',
          ],
          { STUB_INSTALLED_VERSION: '2.0.0' },
        )
        if (resultC.status !== 0) throw fail(resultC)
        const digestC = sha256(archiveC.archive)
        const retainedC = join(
          fixture.caseProfile,
          '.dsh-studio-archives',
          `setup-2.0.0-${digestC}.tgz`,
        )
        if (!existsSync(retainedC)) {
          throw new Error(`the extensionless archive was not retained at ${retainedC}`)
        }
        if (sha256(retainedC) !== digestC) {
          throw new Error('the retained extensionless archive bytes differ from the served bytes')
        }
        const manifestC = readJson<ProfileManifest>(join(fixture.caseProfile, 'package.json'))
        const specC = manifestC.dependencies?.['@dsh-studio/setup'] ?? ''
        if (specC !== `file:.dsh-studio-archives/setup-2.0.0-${digestC}.tgz`) {
          throw new Error(`the profile records the wrong extensionless spec: ${specC}`)
        }

        const reinstalledA = reinstallRetainedArchive({
          manifest: manifestA,
          lockfile: lockfileA,
          archive: retainedA,
          env,
        })
        if (
          reinstalledA.name !== '@dsh-studio/setup' ||
          reinstalledA.version !== '2.0.0' ||
          reinstalledA.marker?.includes('"a"') !== true
        ) {
          throw new Error(
            `the first archive did not reinstall from its saved files: ${JSON.stringify(reinstalledA)}`,
          )
        }
        const reinstalledB = reinstallRetainedArchive({
          manifest: manifestB,
          lockfile: lockfileB,
          archive: retainedB,
          env,
        })
        if (
          reinstalledB.name !== '@dsh-studio/setup' ||
          reinstalledB.version !== '2.0.0' ||
          reinstalledB.marker?.includes('"b"') !== true
        ) {
          throw new Error(
            `the second archive did not reinstall from its saved files: ${JSON.stringify(reinstalledB)}`,
          )
        }
      } finally {
        server.stop()
        cleanup(fixture.caseHome)
        archiveA.cleanup()
        archiveB.cleanup()
        archiveC.cleanup()
      }
    })

    // A migrated packed installation records its retained archive relative to
    // the profile, and a copied profile may name it from another dependency
    // field. The dogfood copy must carry every archive before the baseline
    // composition installs the copy from a fresh package store.
    step('a dogfood copy of a packed installation installs with a fresh store', () => {
      const setup = packSetupArchive({ version: '2.0.0', marker: 'dogfood' })
      const tool = packSetupArchive({
        name: '@dsh-studio/plugin-dogfood-tool',
        version: '1.0.0',
        marker: 'tool',
      })
      const ownerDir = mkdtempSync(join(tmpRoot, 'installer-dogfood-owner-'))
      const copyHome = mkdtempSync(join(tmpRoot, 'installer-dogfood-copy-'))
      const freshStore = mkdtempSync(join(tmpdir(), 'installer-store-dogfood-'))
      try {
        const archives = join(ownerDir, '.dsh-studio-archives')
        mkdirSync(archives, { recursive: true })
        copyFileSync(setup.archive, join(archives, 'setup-2.0.0-dogfood.tgz'))
        copyFileSync(tool.archive, join(archives, 'tool-1.0.0-dogfood.tgz'))
        const ownerManifest = {
          name: 'dsh-profile-desktop',
          private: true,
          dependencies: {
            '@dsh-studio/setup': 'file:.dsh-studio-archives/setup-2.0.0-dogfood.tgz',
          },
          devDependencies: {
            '@dsh-studio/plugin-dogfood-tool': 'file:./.dsh-studio-archives/tool-1.0.0-dogfood.tgz',
          },
          dsh: { profile: { bundles: [] } },
        }
        writeFileSync(join(ownerDir, 'package.json'), `${JSON.stringify(ownerManifest, null, 2)}\n`)
        const lockfile = shell(
          'pnpm',
          ['install', '--lockfile-only', '--ignore-scripts'],
          env,
          300_000,
          ownerDir,
        )
        if (lockfile.status !== 0) throw fail(lockfile)

        const copyProfile = join(copyHome, 'profiles', 'owner-copy')
        mkdirSync(copyProfile, { recursive: true })
        for (const name of ['package.json', 'pnpm-lock.yaml']) {
          copyFileSync(join(ownerDir, name), join(copyProfile, name))
        }
        const copied = copyRetainedArchives(ownerManifest, ownerDir, copyProfile)
        if (copied.length !== 2) {
          throw new Error(
            `the dogfood copy carried ${String(copied.length)} archives: ${copied.join(', ')}`,
          )
        }
        // The install reads only the copied files with an empty store, so a
        // missing archive fails here instead of at the baseline composition.
        const install = shell(
          'pnpm',
          ['install', '--frozen-lockfile', '--ignore-scripts', '--store-dir', freshStore],
          env,
          300_000,
          copyProfile,
        )
        if (install.status !== 0) throw fail(install)
        const installed = readJson<{ version?: string }>(
          join(copyProfile, 'node_modules', '@dsh-studio', 'setup', 'package.json'),
        )
        if (installed.version !== '2.0.0') {
          throw new Error(`the copied setup installs ${String(installed.version)}, expected 2.0.0`)
        }
      } finally {
        cleanup(ownerDir)
        cleanup(copyHome)
        rmSync(freshStore, { recursive: true, force: true })
        setup.cleanup()
        tool.cleanup()
      }
    })

    // A packed source with a legacy name, a below-floor version, or a version
    // other than the resolved one — including one differing only in letter
    // case — is refused before the profile changes.
    step('a legacy, below-floor, or version-mismatched packed archive is refused', () => {
      const legacy = packSetupArchive({
        name: '@dsh-setup/setup',
        version: '2.0.0',
        marker: 'legacy',
      })
      const belowFloor = packSetupArchive({ version: '1.1.0', marker: 'below-floor' })
      const mismatched = packSetupArchive({ version: '2.0.1', marker: 'mismatch' })
      const caseMismatch = packSetupArchive({ version: '2.1.0-RC.1', marker: 'case-mismatch' })
      try {
        for (const packedCase of [
          {
            label: 'legacy archive',
            archive: legacy.archive,
            extra: [] as string[],
            env: {},
            fragments: ['@dsh-setup/setup', '@dsh-studio/setup'],
          },
          {
            label: 'below-floor archive',
            archive: belowFloor.archive,
            extra: [] as string[],
            env: {},
            fragments: ['1.1.0', '2.0.0', '@dsh-studio/setup'],
          },
          {
            label: 'mismatched archive',
            archive: mismatched.archive,
            extra: ['-SetupVersion', '2.0.0'],
            env: {},
            fragments: ['2.0.1', '2.0.0'],
          },
          {
            label: 'case-mismatched archive',
            archive: caseMismatch.archive,
            extra: ['-SetupVersion', '2.1.0-rc.1'],
            env: { STUB_INSTALLED_VERSION: '2.1.0-RC.1' },
            fragments: ['2.1.0-RC.1', '2.1.0-rc.1'],
          },
        ]) {
          const fixture = makeCaseProfile('installer-packed-refused-', 'ci', {
            dependencies: { '@dsh-studio/setup': 'local' },
            dsh: { profile: { bundles: ['@dsh-studio/setup'] } },
          })
          try {
            const before = hashTree(fixture.caseProfile)
            for (const mode of ['normal', 'dry run'] as const) {
              const extra = [...packedCase.extra, '-NoHindsight']
              if (mode === 'dry run') extra.push('-DryRun')
              const result = runInstaller(
                fixture.caseHome,
                'ci',
                fixture.stub,
                [
                  '-SetupSpec',
                  packedCase.archive,
                  ...extra,
                  '-NoStopApp',
                  '-NoRestart',
                  '-NoDesktopShortcut',
                ],
                packedCase.env,
              )
              expectRefused(result, packedCase.fragments, `${packedCase.label} ${mode}`)
              assertRefusalLeftProfileAlone(
                fixture.caseHome,
                fixture.caseProfile,
                before,
                `${packedCase.label} ${mode}`,
              )
              if (existsSync(join(fixture.caseProfile, '.dsh-studio-archives'))) {
                throw new Error(`${packedCase.label} ${mode}: retained a refused archive`)
              }
            }
          } finally {
            cleanup(fixture.caseHome)
          }
        }
      } finally {
        legacy.cleanup()
        belowFloor.cleanup()
        mismatched.cleanup()
        caseMismatch.cleanup()
      }
    })

    // An existing retained archive is an input on reruns: a digest mismatch is
    // refused in both modes, and a dry run still creates no archive directory.
    step('a damaged retained archive is refused in normal and dry-run mode', () => {
      const archive = packSetupArchive({ version: '2.0.0', marker: 'damaged' })
      const digest = sha256(archive.archive)
      const fixture = makeCaseProfile('installer-retained-damaged-', 'ci', {
        dependencies: { '@dsh-studio/setup': 'local' },
        dsh: { profile: { bundles: ['@dsh-studio/setup'] } },
      })
      try {
        const retained = join(
          fixture.caseProfile,
          '.dsh-studio-archives',
          `setup-2.0.0-${digest}.tgz`,
        )
        mkdirSync(dirname(retained), { recursive: true })
        writeFileSync(retained, 'damaged bytes')
        const before = hashTree(fixture.caseProfile)
        for (const mode of ['normal', 'dry run'] as const) {
          const extra = ['-NoHindsight']
          if (mode === 'dry run') extra.push('-DryRun')
          const result = runInstaller(fixture.caseHome, 'ci', fixture.stub, [
            '-SetupSpec',
            archive.archive,
            ...extra,
            '-NoStopApp',
            '-NoRestart',
            '-NoDesktopShortcut',
          ])
          expectRefused(
            result,
            ['no longer matches its digest', `setup-2.0.0-${digest}.tgz`],
            `damaged retained archive ${mode}`,
          )
          assertRefusalLeftProfileAlone(
            fixture.caseHome,
            fixture.caseProfile,
            before,
            `damaged retained archive ${mode}`,
          )
        }
      } finally {
        cleanup(fixture.caseHome)
        archive.cleanup()
      }
    })

    // A registry spec must resolve the exact version an explicit -SetupVersion
    // requested; the check runs before the tarball is retained.
    step('an explicit -SetupVersion pin must match the registry-resolved version', () => {
      const archive = packSetupArchive({ version: '2.0.1', marker: 'registry-pin' })
      const prerelease = packSetupArchive({ version: '2.1.0-rc.1', marker: 'registry-prerelease' })
      const fixture = makeCaseProfile('installer-registry-pin-', 'ci', {
        dependencies: { '@dsh-studio/setup': 'local' },
        dsh: { profile: { bundles: ['@dsh-studio/setup'] } },
      })
      const server = serveFixtures(fixture.caseHome, {
        index: { plugins: [] },
        archives: {
          '/archives/pin.tgz': archive.archive,
          '/archives/prerelease.tgz': prerelease.archive,
        },
        registry: {
          '/registry/@dsh-studio/setup': {
            'dist-tags': { latest: '2.0.1' },
            versions: {
              '2.0.0': { dist: { tarball: '__BASE__/archives/pin.tgz' } },
              '2.0.1': { dist: { tarball: '__BASE__/archives/pin.tgz' } },
              '2.1.0-rc.1': { dist: { tarball: '__BASE__/archives/prerelease.tgz' } },
            },
          },
        },
      })
      try {
        const before = hashTree(fixture.caseProfile)
        const registryEnv = { npm_config_registry: `${server.base}/registry/` }
        for (const spec of ['@dsh-studio/setup', '@dsh-studio/setup@2.0.1']) {
          for (const mode of ['normal', 'dry run'] as const) {
            const extra = [
              '-SetupSpec',
              spec,
              '-SetupVersion',
              '2.0.0',
              '-NoHindsight',
              '-NoStopApp',
              '-NoRestart',
              '-NoDesktopShortcut',
            ]
            if (mode === 'dry run') extra.push('-DryRun')
            const result = runInstaller(fixture.caseHome, 'ci', fixture.stub, extra, registryEnv)
            expectRefused(
              result,
              ['2.0.1', '-SetupVersion 2.0.0'],
              `registry pin mismatch ${spec} ${mode}`,
            )
            assertRefusalLeftProfileAlone(
              fixture.caseHome,
              fixture.caseProfile,
              before,
              `registry pin mismatch ${spec} ${mode}`,
            )
            if (existsSync(join(fixture.caseProfile, '.dsh-studio-archives'))) {
              throw new Error(`registry pin mismatch ${spec} ${mode}: retained a refused archive`)
            }
          }
        }

        // A prerelease is pinned by its exact spelling: neither case variant may
        // resolve to the other one, an unpublished exact spelling must not be
        // found case-insensitively, and every refusal precedes retention.
        for (const pin of [
          { spec: '@dsh-studio/setup@2.1.0-rc.1', requested: '2.1.0-RC.1' },
          { spec: '@dsh-studio/setup@2.1.0-RC.1', requested: '2.1.0-rc.1' },
          { spec: '@dsh-studio/setup@2.1.0-RC.1', requested: undefined },
        ] as const) {
          for (const mode of ['normal', 'dry run'] as const) {
            const extra = ['-SetupSpec', pin.spec]
            if (pin.requested !== undefined) extra.push('-SetupVersion', pin.requested)
            extra.push('-NoHindsight', '-NoStopApp', '-NoRestart', '-NoDesktopShortcut')
            if (mode === 'dry run') extra.push('-DryRun')
            const result = runInstaller(fixture.caseHome, 'ci', fixture.stub, extra, {
              ...registryEnv,
              STUB_INSTALLED_VERSION: '2.1.0-rc.1',
            })
            const expected =
              pin.requested === undefined
                ? [pin.spec, 'is not published']
                : [pin.spec, `-SetupVersion ${pin.requested}`]
            expectRefused(result, expected, `prerelease case pin ${pin.spec} ${mode}`)
            assertRefusalLeftProfileAlone(
              fixture.caseHome,
              fixture.caseProfile,
              before,
              `prerelease case pin ${pin.spec} ${mode}`,
            )
            if (existsSync(join(fixture.caseProfile, '.dsh-studio-archives'))) {
              throw new Error(`prerelease case pin ${pin.spec} ${mode}: retained a refused archive`)
            }
          }
        }

        const matching = runInstaller(
          fixture.caseHome,
          'ci',
          fixture.stub,
          ['-SetupSpec', '@dsh-studio/setup', '-SetupVersion', '2.0.1', '-DryRun', '-NoHindsight'],
          registryEnv,
        )
        if (matching.status !== 0) throw fail(matching)
        if (!matching.stdout.includes('version: 2.0.1')) {
          throw new Error(
            `the matching registry pin does not plan 2.0.1\n${matching.stdout.trim()}`,
          )
        }
        if (existsSync(join(fixture.caseProfile, '.dsh-studio-archives'))) {
          throw new Error('the matching dry run retained an archive')
        }

        // A supplied dist-tag resolves through metadata.dist-tags before the
        // explicit pin comparison and the tarball lookup.
        const tagged = runInstaller(
          fixture.caseHome,
          'ci',
          fixture.stub,
          ['-SetupSpec', '@dsh-studio/setup@latest', '-DryRun', '-NoHindsight'],
          registryEnv,
        )
        if (tagged.status !== 0) throw fail(tagged)
        if (!tagged.stdout.includes('version: 2.0.1')) {
          throw new Error(`the latest dist-tag does not plan 2.0.1\n${tagged.stdout.trim()}`)
        }
        const taggedPin = runInstaller(
          fixture.caseHome,
          'ci',
          fixture.stub,
          [
            '-SetupSpec',
            '@dsh-studio/setup@latest',
            '-SetupVersion',
            '2.0.1',
            '-DryRun',
            '-NoHindsight',
          ],
          registryEnv,
        )
        if (taggedPin.status !== 0) throw fail(taggedPin)
        if (!taggedPin.stdout.includes('version: 2.0.1')) {
          throw new Error(
            `the latest dist-tag does not match the explicit pin\n${taggedPin.stdout.trim()}`,
          )
        }
        const taggedMismatch = runInstaller(
          fixture.caseHome,
          'ci',
          fixture.stub,
          [
            '-SetupSpec',
            '@dsh-studio/setup@latest',
            '-SetupVersion',
            '2.0.0',
            '-DryRun',
            '-NoHindsight',
          ],
          registryEnv,
        )
        expectRefused(
          taggedMismatch,
          ['@dsh-studio/setup@latest', '2.0.1', '-SetupVersion 2.0.0'],
          'latest dist-tag with a mismatched explicit pin',
        )
      } finally {
        server.stop()
        cleanup(fixture.caseHome)
        archive.cleanup()
        prerelease.cleanup()
      }
    })

    // The pinned git bundle's paths — a failed fetch, a stale pin, and a dropped
    // selection — are only reachable with a plugin manager that answers the
    // install, so they run against the stub CLI. The stub records the package
    // under a scoped name that neither the repository name nor the spec carries,
    // so a run passes only when the installer takes the name from the profile.
    step(
      'the pinned git bundle survives a failed fetch, replaces a stale pin, and rejects a dropped selection',
      () => {
        const spec = versions.installBundles.git[0]
        if (spec === undefined) {
          console.log('       no git bundle is declared; skipped')
          return
        }
        const recordedPackage = '@probe/scoped-design-package'
        const staleSpec = spec.replace(/#[0-9a-f]{40}$/u, `#${'1'.repeat(40)}`)
        if (staleSpec === spec) throw new Error(`cannot build a stale pin from ${spec}`)
        const runGitCase = (
          mode: 'fail' | 'dependency' | 'drop',
          seed?: (manifest: ProfileManifest) => void,
        ) => {
          const caseHome = mkdtempSync(join(tmpRoot, 'installer-git-'))
          const caseProfile = join(caseHome, 'profiles', 'ci')
          cpSync(join(home, 'profiles', 'ci'), caseProfile, { recursive: true })
          const caseManifest: ProfileManifest = {
            dependencies: {},
            dsh: { profile: { bundles: [] } },
          }
          seed?.(caseManifest)
          writeFileSync(
            join(caseProfile, 'package.json'),
            JSON.stringify({ name: 'dsh-profile-ci', ...caseManifest }),
          )
          const result = shell(
            pwsh,
            [
              '-NoProfile',
              '-File',
              join(rootDir, 'install.ps1'),
              '-Profile',
              'ci',
              '-DshHome',
              caseHome,
              '-DshCli',
              writeStubCli(caseHome),
              '-SetupSpec',
              setupSpec,
              '-NoStopApp',
              '-NoRestart',
              '-NoDesktopShortcut',
              '-NoHindsight',
            ],
            {
              ...env,
              DSH_HOME: caseHome,
              STUB_DSH_VERSION: dshVersion,
              STUB_INSTALLED_VERSION: localSetupVersion,
              STUB_GIT_MODE: mode,
              STUB_GIT_SPEC: spec,
              STUB_GIT_PACKAGE: recordedPackage,
            },
            240_000,
          )
          const manifest = readJson<ProfileManifest>(join(caseProfile, 'package.json'))
          const bundles = manifest.dsh?.profile?.bundles ?? []
          cleanup(caseHome)
          return { result, output: `${result.stdout}\n${result.stderr}`, manifest, bundles }
        }

        const failed = runGitCase('fail')
        if (failed.result.status !== 0) throw fail(failed.result)
        if (!failed.output.includes('could not be installed')) {
          throw new Error(`the failed fetch is not reported\n${failed.output.trim()}`)
        }
        if (failed.manifest.dependencies?.[recordedPackage] !== undefined) {
          throw new Error('the failed fetch still recorded a dependency')
        }
        if (!failed.output.includes('setup version')) {
          throw new Error('the failed fetch did not leave the setup bundle installed')
        }

        const installed = runGitCase('dependency')
        if (installed.result.status !== 0) throw fail(installed.result)
        if (installed.manifest.dependencies?.[recordedPackage] !== spec) {
          throw new Error(
            `the installed dependency is ${String(installed.manifest.dependencies?.[recordedPackage])}, not the declared spec`,
          )
        }
        if (!installed.bundles.includes(recordedPackage)) {
          throw new Error('the dependency was installed without selecting its bundle')
        }
        if (installed.bundles[installed.bundles.length - 1] !== '@dsh-studio/setup') {
          throw new Error('the setup bundle is not last after a git bundle was selected')
        }

        const stale = runGitCase('dependency', (manifest) => {
          manifest.dependencies = { [recordedPackage]: staleSpec }
          manifest.dsh = { profile: { bundles: [recordedPackage] } }
        })
        if (stale.result.status !== 0) throw fail(stale.result)
        if (stale.manifest.dependencies?.[recordedPackage] !== spec) {
          throw new Error('a stale pin was not reinstalled at the declared spec')
        }

        const current = runGitCase('fail', (manifest) => {
          manifest.dependencies = { [recordedPackage]: spec }
          manifest.dsh = { profile: { bundles: [recordedPackage] } }
        })
        if (current.result.status !== 0) throw fail(current.result)
        if (!current.output.includes(`already installed: ${recordedPackage}`)) {
          throw new Error(`a current pin was not skipped\n${current.output.trim()}`)
        }
        if (current.output.includes('could not be installed')) {
          throw new Error('a current pin was fetched again instead of being skipped')
        }

        const dropped = runGitCase('drop')
        if (dropped.result.status === 0) {
          throw new Error('an installed but unselected bundle passed the verification')
        }
        if (!dropped.output.includes(`bundle ${recordedPackage} is not selected`)) {
          throw new Error(`the dropped selection is not named\n${dropped.output.trim()}`)
        }
      },
    )

    // The installer's allowlist is the enginesDsh range itself: a prerelease
    // newer than any version list is admitted, and versions outside the range
    // are refused before the profile is read. The stub CLI supplies the
    // reported version, so neither run needs a real package install.
    step('the version gate admits an in-range prerelease that was never listed', () => {
      const gateDir = mkdtempSync(join(tmpRoot, 'installer-gate-'))
      try {
        const stub = writeStubCli(gateDir)
        const result = shell(
          pwsh,
          [
            '-NoProfile',
            '-File',
            join(rootDir, 'install.ps1'),
            '-Profile',
            'ci',
            '-DshHome',
            home,
            '-DshCli',
            stub,
            '-SetupSpec',
            setupSpec,
            '-DryRun',
            '-NoHindsight',
          ],
          { ...env, STUB_DSH_VERSION: '0.2.2-rc.2' },
          120_000,
        )
        if (result.status !== 0) throw fail(result)
        for (const fragment of ['DSH 0.2.2-rc.2', 'Dry run: no changes were made']) {
          if (!result.stdout.includes(fragment)) {
            throw new Error(`the in-range run lacks "${fragment}"\n${result.stdout.trim()}`)
          }
        }
      } finally {
        cleanup(gateDir)
      }
    })

    step('the version gate refuses versions outside the engine range before any change', () => {
      const gateDir = mkdtempSync(join(tmpRoot, 'installer-gate-'))
      try {
        const stub = writeStubCli(gateDir)
        const cases = [
          { version: '0.2.1-rc.2', problems: [versions.enginesDsh, 'Update DeepSeek Harness'] },
          { version: '0.3.0', problems: [versions.enginesDsh, 'Update DeepSeek Harness'] },
          { version: 'not-a-version', problems: ['Cannot read DSH version'] },
        ]
        for (const gateCase of cases) {
          const refusedHome = mkdtempSync(join(tmpRoot, 'installer-gate-refused-'))
          try {
            const result = shell(
              pwsh,
              [
                '-NoProfile',
                '-File',
                join(rootDir, 'install.ps1'),
                '-Profile',
                'ci',
                '-DshHome',
                refusedHome,
                '-DshCli',
                stub,
                '-DryRun',
                '-NoHindsight',
              ],
              { ...env, DSH_HOME: refusedHome, STUB_DSH_VERSION: gateCase.version },
              120_000,
            )
            const output = `${result.stdout}\n${result.stderr}`
            if (result.status === 0) {
              throw new Error(`the installer accepted DSH ${gateCase.version}\n${output.trim()}`)
            }
            for (const fragment of [gateCase.version, ...gateCase.problems]) {
              if (!output.includes(fragment)) {
                throw new Error(
                  `the refusal for DSH ${gateCase.version} lacks "${fragment}"\n${output.trim()}`,
                )
              }
            }
            if (output.includes('==> Plan')) {
              throw new Error(
                `the refusal for DSH ${gateCase.version} reached the plan\n${output.trim()}`,
              )
            }
            if (readdirSync(refusedHome).length > 0) {
              throw new Error(`the refusal for DSH ${gateCase.version} changed the isolated home`)
            }
          } finally {
            cleanup(refusedHome)
          }
        }
      } finally {
        cleanup(gateDir)
      }
    })

    // The documented one-line form executes the installer through
    // Invoke-Expression, so a failure must not terminate the calling process:
    // the wrapper prints a marker from its catch and a sentinel after the call,
    // then ends with its own non-zero exit. A run that never failed is a miss.
    step('the one-line form keeps the calling session alive', () => {
      const iexHome = mkdtempSync(join(tmpRoot, 'installer-iex-'))
      const probe = join(iexHome, 'probe.ps1')
      writeFileSync(
        probe,
        [
          `$env:DSH_HOME = '${iexHome}'`,
          '$caught = $null',
          `try { iex (Get-Content -Raw -LiteralPath '${join(rootDir, 'install.ps1')}') } catch { $caught = $_; Write-Host 'PROBE-CAUGHT' }`,
          "Write-Host 'PROBE-SENTINEL'",
          "if ($null -eq $caught) { Write-Host 'PROBE-NO-FAILURE'; exit 2 }",
          'exit 1',
        ].join('\n'),
      )
      try {
        const result = shell(pwsh, ['-NoProfile', '-File', probe], env, 120_000)
        const output = `${result.stdout}\n${result.stderr}`
        if (result.status !== 1) {
          throw new Error(
            `the probe exited ${String(result.status)} instead of 1\n${output.trim()}`,
          )
        }
        for (const marker of ['FAILED:', 'PROBE-CAUGHT', 'PROBE-SENTINEL']) {
          if (!output.includes(marker)) {
            throw new Error(`the probe output lacks "${marker}"\n${output.trim()}`)
          }
        }
      } finally {
        if (process.env.DSH_KEEP !== '1') {
          try {
            rmSync(iexHome, { recursive: true, force: true })
          } catch (error) {
            console.warn(
              `validate-installer: could not remove ${relative(rootDir, iexHome)}: ${error instanceof Error ? error.message : String(error)}`,
            )
          }
        }
      }
    })

    const installerArgs = [
      '-NoProfile',
      '-File',
      join(rootDir, 'install.ps1'),
      '-Profile',
      'ci',
      '-DshHome',
      home,
      '-NoStopApp',
      '-NoRestart',
      '-NoDesktopShortcut',
      '-NoHindsight',
      '-SetupSpec',
      setupSpec,
    ]
    if (cli !== undefined) installerArgs.push('-DshCli', cli)

    let first: ReturnType<typeof shell> | undefined
    step('run install.ps1', () => {
      first = shell(pwsh, installerArgs, env, 240_000)
      if (first.status !== 0) throw fail(first)
      const verificationIndex = first.stdout.indexOf('Verifying the installed profile')
      const phaseIndex = first.stdout.indexOf('==> Hindsight')
      const summaryIndex = first.stdout.indexOf('Hindsight: skipped (-NoHindsight)')
      if (verificationIndex < 0 || phaseIndex <= verificationIndex) {
        throw new Error('the Hindsight phase did not run after the profile verification')
      }
      if (summaryIndex <= phaseIndex) {
        throw new Error('the run summary does not report the skipped Hindsight phase')
      }
    })
    if (first?.status === null) {
      // A timed-out installer leaves its process tree behind; the command lines
      // show which operation is stuck, which the captured output cannot.
      const snapshot = shell(
        pwsh,
        [
          '-NoProfile',
          '-Command',
          "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'dsh|pnpm' } | Select-Object ProcessId,ParentProcessId,Name,CommandLine | Format-List",
        ],
        env,
        60_000,
      )
      console.error('validate-installer: processes alive after the installer timed out:')
      console.error(snapshot.stdout.trim() || '(none)')
      const managerDir = join(profileDir, '.plugin-manager')
      try {
        const lockPath = join(profileDir, 'package.json.lock')
        if (existsSync(lockPath)) {
          console.error(
            `validate-installer: lock file holds ${readFileSync(lockPath, 'utf8').trim()}`,
          )
        }
        const runPath = join(managerDir, 'run.json')
        if (existsSync(runPath)) {
          console.error(`validate-installer: run record: ${readFileSync(runPath, 'utf8').trim()}`)
        }
        const logsDir = join(managerDir, 'logs')
        if (existsSync(logsDir)) {
          for (const operation of readdirSync(logsDir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .slice(-2)) {
            const logPath = join(logsDir, operation.name, 'pnpm.log')
            if (!existsSync(logPath)) continue
            const tail = readFileSync(logPath, 'utf8').trim().split('\n').slice(-30).join('\n')
            console.error(`validate-installer: ${operation.name}/pnpm.log tail:\n${tail}`)
          }
        }
      } catch (error) {
        console.error(
          `validate-installer: could not read the profile diagnostics: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    step('the installer backs up into the renamed directory', () => {
      if (!existsSync(join(home, '.dsh-studio-backups'))) {
        throw new Error('.dsh-studio-backups was not created')
      }
      if (existsSync(join(home, '.dsh-setup-backups'))) {
        throw new Error('.dsh-setup-backups still exists')
      }
    })

    // The installer selects the package name the profile recorded, so the
    // expectation is read from the installed manifest; a declared spec that is
    // absent is a real failure, not a silently narrowed check.
    const installedDependencies = readJson<ProfileManifest>(manifestPath).dependencies
    const gitSelection = gitBundleSelection(versions.installBundles.git, installedDependencies)
    step('the installer installed every declared git bundle from its pin', () => {
      if (gitSelection.missing.length > 0) {
        throw new Error(`not installed from the pinned spec: ${gitSelection.missing.join(', ')}`)
      }
    })
    const gitBundles = gitSelection.names

    stageManifestChecks(manifestPath, versions, shippedBundles, gitBundles, failures)
    step('the installer leaves the profile patch untouched', () => {
      if (hashFile(patchPath) !== patchBefore) throw new Error('cordis.patch.yml changed')
    })

    // Compose the installed profile directly: every shipped bundle header and the
    // setup row/defaults must appear in the dumped tree.
    step('the composed profile contains every installer bundle and the setup rows', () => {
      const composed = shell(cliBase, ['--profile', 'ci', '--dump-config'], env, 600_000)
      if (composed.status !== 0) throw fail(composed)
      const markers = [
        ...shippedBundles,
        ...versions.installBundles.registry,
        ...gitBundles,
        'dsh-studio-ponytail',
        'reasoningEffort: xhigh',
        'preference: dark',
        'selectedDefault: cordis',
      ]
      for (const marker of markers) {
        if (!composed.stdout.includes(marker)) throw new Error(`composed dump lacks "${marker}"`)
      }
      // A bundle's header only proves its layer was applied; every row its own
      // patch declares must be mounted too, or the skill never reaches a session.
      const rowLines = new Set(composed.stdout.split('\n').map((line) => line.trim()))
      for (const name of gitBundles) {
        const bundlePatch = join(profileDir, 'node_modules', name, 'cordis.patch.yml')
        if (!existsSync(bundlePatch)) throw new Error(`${name} ships no bundle patch to check`)
        const rowIds = [
          ...readFileSync(bundlePatch, 'utf8').matchAll(/^\s*-\s+id:\s*([A-Za-z0-9@/._-]+)\s*$/gmu),
        ].map((match) => match[1] ?? '')
        if (rowIds.length === 0) throw new Error(`${name}'s patch names no row`)
        for (const id of rowIds) {
          if (!rowLines.has(`- id: ${id}`)) {
            throw new Error(`composed dump lacks the row "${id}" from ${name}`)
          }
        }
      }
    })

    // The English catalog adapter must resolve from the installed profile, not
    // only from a synthetic directory: load the vendored plugin copy and read the
    // entry the skills list would show, then read the same code copied away from
    // the profile, where no upstream package exists.
    step(
      'the installed English catalog adapter resolves, and disappears without the upstream',
      () => {
        const spec = versions.installBundles.git.find((candidate) =>
          candidate.includes('huashu-design'),
        )
        if (spec === undefined) {
          console.log('       no huashu-design git bundle is declared; skipped')
          return
        }
        const adapter = join(
          profileDir,
          'node_modules',
          '@dsh-studio',
          'setup',
          'node_modules',
          '@dsh-studio',
          'plugin-huashu-design',
          'lib',
          'index.js',
        )
        if (!existsSync(adapter)) {
          throw new Error('the installed setup does not vendor the catalog adapter')
        }
        interface Entry {
          count: number
          name?: string
          rank?: number
          english?: boolean
          base?: string
          directive?: boolean
        }
        const probeDir = mkdtempSync(join(tmpRoot, 'installer-adapter-'))
        const probe = join(probeDir, 'probe.mjs')
        writeFileSync(
          probe,
          [
            "import { pathToFileURL } from 'node:url'",
            'const plugin = await import(pathToFileURL(process.argv[2]).href)',
            'const providers = []',
            'plugin.apply({ skills: { registerProvider: (create) => providers.push(create()) } })',
            'const candidates = await providers[0].list()',
            'const candidate = candidates[0]',
            'const definition = candidate === undefined ? undefined : await providers[0].get(candidate, {})',
            'console.log(JSON.stringify({',
            '  count: candidates.length,',
            '  name: candidate?.name,',
            '  rank: candidate?.rank,',
            '  english: candidate === undefined ? false : !/[\\u3400-\\u9fff]/u.test(candidate.description),',
            '  base: candidate?.resourceBase?.path,',
            '  directive: definition === undefined ? false : definition.content.includes("the upstream instruction in this skill is written in Chinese"),',
            '}))',
          ].join('\n'),
        )
        const readEntry = (target: string, profile: string): Entry => {
          const result = shell(process.execPath, [probe, target], {
            ...env,
            DSH_PROFILE_DIR: profile,
            DSH_HOME: '',
            DSH_PROFILE: '',
          })
          if (result.status !== 0) throw fail(result)
          return JSON.parse(result.stdout.trim()) as Entry
        }
        try {
          const installed = readEntry(adapter, profileDir)
          if (installed.count !== 1) {
            throw new Error(`the installed adapter lists ${String(installed.count)} candidate(s)`)
          }
          if (installed.name !== 'huashu-design') {
            throw new Error(`the installed adapter lists ${String(installed.name)}`)
          }
          if (installed.english !== true) {
            throw new Error('the installed catalog description is not English')
          }
          // Lower wins: above a user skill (500), below the bundled root (600).
          if ((installed.rank ?? 0) <= 500 || (installed.rank ?? 0) >= 600) {
            throw new Error(`unexpected catalog rank ${String(installed.rank)}`)
          }
          if (installed.directive !== true) {
            throw new Error('the loaded body lacks the English directive')
          }
          if (installed.base === undefined || !existsSync(installed.base)) {
            throw new Error('the catalog base directory does not exist')
          }

          // Remove the upstream from the same profile while the installed
          // adapter stays in place: the entry must disappear. The install is
          // restored afterwards so the next step still exercises a full profile.
          const upstream = join(profileDir, 'node_modules', 'huashu-design')
          if (!existsSync(upstream)) throw new Error('the upstream package is not installed')
          rmSync(upstream, { recursive: true, force: true })
          const absent = readEntry(adapter, profileDir)
          if (absent.count !== 0) {
            throw new Error('the adapter lists an entry without the upstream package')
          }
          const restored = shell(cliBase, ['plugin', '--profile', 'ci', 'add', spec], env, 600_000)
          if (restored.status !== 0) throw fail(restored)
        } finally {
          cleanup(probeDir)
        }
      },
    )

    const bundlesBefore = readBundles(manifestPath)
    step('a second installer run is a no-op', () => {
      const second = shell(pwsh, installerArgs, env)
      if (second.status !== 0) throw fail(second)
      const bundlesAfter = readBundles(manifestPath)
      if (JSON.stringify(bundlesAfter) !== JSON.stringify(bundlesBefore)) {
        console.error(`  before: ${JSON.stringify(bundlesBefore)}`)
        console.error(`  after:  ${JSON.stringify(bundlesAfter)}`)
        throw new Error('the bundle selection changed on the second run')
      }
      if (hashFile(patchPath) !== patchBefore) throw new Error('cordis.patch.yml changed')
    })

    // A missing key must skip, not fail, even when the host cannot prompt.
    step('a non-interactive run without a key skips the Hindsight phase', () => {
      const noKeyHome = mkdtempSync(join(tmpRoot, 'installer-no-key-'))
      const hindsightHome = mkdtempSync(join(tmpRoot, 'installer-no-key-hindsight-'))
      const uvStub = makeUvStub()
      try {
        const noKeyEnv: NodeJS.ProcessEnv = {
          ...env,
          PATH: `${uvStub};${basePath}`,
          DSH_SETUP_HINDSIGHT_HOME: hindsightHome,
        }
        delete noKeyEnv.DEEPSEEK_API_KEY
        const result = shell(
          pwsh,
          [
            '-NoProfile',
            '-NonInteractive',
            '-File',
            join(rootDir, 'install.ps1'),
            '-HindsightOnly',
            '-DshHome',
            noKeyHome,
          ],
          noKeyEnv,
          120_000,
        )
        const output = `${result.stdout}\n${result.stderr}`
        if (result.status !== 0) throw fail(result)
        if (!output.includes('no DeepSeek key is available')) {
          throw new Error(`the no-key run does not report the skip\n${output.trim()}`)
        }
        if (readdirSync(noKeyHome).length > 0 || readdirSync(hindsightHome).length > 0) {
          throw new Error('the no-key run changed the isolated or Hindsight home')
        }
      } finally {
        cleanup(noKeyHome)
        cleanup(hindsightHome)
        cleanup(uvStub)
      }
    })

    // An attempted phase that fails must exit non-zero without touching the runtime.
    step('a failed Hindsight phase exits non-zero without changing the runtime', () => {
      const failureHome = mkdtempSync(join(tmpRoot, 'installer-hindsight-fail-'))
      const hindsightHome = mkdtempSync(join(tmpRoot, 'installer-hindsight-fail-home-'))
      const uvStub = makeUvStub()
      const exportDir = makeInvalidExport()
      try {
        const failureEnv: NodeJS.ProcessEnv = {
          ...env,
          PATH: `${uvStub};${basePath}`,
          DSH_SETUP_HINDSIGHT_HOME: hindsightHome,
        }
        const result = shell(
          pwsh,
          [
            '-NoProfile',
            '-File',
            join(rootDir, 'install.ps1'),
            '-HindsightOnly',
            '-RepairHindsight',
            '-SkipVerify',
            '-DeepSeekApiKey',
            'deliberately-invalid',
            '-ExportDir',
            exportDir,
            '-DshHome',
            failureHome,
          ],
          failureEnv,
          120_000,
        )
        const output = `${result.stdout}\n${result.stderr}`
        if (result.status === 0) throw new Error(`the failed phase passed\n${output.trim()}`)
        for (const fragment of [
          'The Hindsight phase failed',
          'not empty and is not a Git repository',
        ]) {
          if (!output.includes(fragment)) {
            throw new Error(`the failed phase lacks "${fragment}"\n${output.trim()}`)
          }
        }
        if (readdirSync(hindsightHome).length > 0) {
          throw new Error('the failed phase changed the Hindsight home')
        }
      } finally {
        cleanup(failureHome)
        cleanup(hindsightHome)
        cleanup(uvStub)
        cleanup(exportDir)
      }
    })

    // The real phase must skip with a warning when uv is unavailable.
    step('a run without uv skips the Hindsight phase', () => {
      const noUvHome = mkdtempSync(join(tmpRoot, 'installer-no-uv-'))
      const hindsightHome = mkdtempSync(join(tmpRoot, 'installer-no-uv-hindsight-'))
      try {
        const restrictedEnv: NodeJS.ProcessEnv = {
          ...env,
          PATH: `${join(windowsRoot, 'System32')};${windowsRoot}`,
          DSH_SETUP_HINDSIGHT_HOME: hindsightHome,
        }
        const result = shell(
          powershell51,
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            join(rootDir, 'install.ps1'),
            '-HindsightOnly',
            '-DshHome',
            noUvHome,
          ],
          restrictedEnv,
          120_000,
        )
        const output = `${result.stdout}\n${result.stderr}`
        if (result.status !== 0) throw fail(result)
        if (!output.includes('uv is not installed')) {
          throw new Error(`the no-uv run does not report the skip\n${output.trim()}`)
        }
        if (readdirSync(noUvHome).length > 0 || readdirSync(hindsightHome).length > 0) {
          throw new Error('the no-uv run changed the isolated or Hindsight home')
        }
      } finally {
        cleanup(noUvHome)
        cleanup(hindsightHome)
      }
    })

    // A rejected key must fail the attempted phase before any runtime change.
    step('a rejected key fails the phase without changing the runtime', () => {
      const failureHome = mkdtempSync(join(tmpRoot, 'installer-rejected-key-'))
      const hindsightHome = mkdtempSync(join(tmpRoot, 'installer-rejected-key-home-'))
      const uvStub = makeUvStub()
      try {
        const failureEnv: NodeJS.ProcessEnv = {
          ...env,
          PATH: `${uvStub};${basePath}`,
          DSH_SETUP_HINDSIGHT_HOME: hindsightHome,
        }
        const result = shell(
          pwsh,
          [
            '-NoProfile',
            '-File',
            join(rootDir, 'install.ps1'),
            '-HindsightOnly',
            '-RepairHindsight',
            '-DeepSeekApiKey',
            'deliberately-invalid',
            '-DshHome',
            failureHome,
          ],
          failureEnv,
          120_000,
        )
        const output = `${result.stdout}\n${result.stderr}`
        if (result.status === 0) throw new Error(`the rejected key passed\n${output.trim()}`)
        if (!output.includes('DeepSeek API key was rejected')) {
          throw new Error(`the rejected key is not reported\n${output.trim()}`)
        }
        if (readdirSync(hindsightHome).length > 0) {
          throw new Error('the rejected key changed the Hindsight home')
        }
      } finally {
        cleanup(failureHome)
        cleanup(hindsightHome)
        cleanup(uvStub)
      }
    })

    // The default mode must report the installed profile when the phase fails.
    step('a default-mode Hindsight failure reports the installed profile', () => {
      const hindsightHome = mkdtempSync(join(tmpRoot, 'installer-hindsight-default-'))
      const uvStub = makeUvStub()
      const exportDir = makeInvalidExport()
      try {
        const failureEnv: NodeJS.ProcessEnv = {
          ...env,
          PATH: `${uvStub};${basePath}`,
          DSH_SETUP_HINDSIGHT_HOME: hindsightHome,
        }
        const args = [
          '-NoProfile',
          '-File',
          join(rootDir, 'install.ps1'),
          '-Profile',
          'ci',
          '-DshHome',
          home,
          '-NoStopApp',
          '-NoRestart',
          '-NoDesktopShortcut',
          '-SetupSpec',
          setupSpec,
          '-SkipVerify',
          '-DeepSeekApiKey',
          'deliberately-invalid',
          '-ExportDir',
          exportDir,
        ]
        if (cli !== undefined) args.push('-DshCli', cli)
        const result = shell(pwsh, args, failureEnv, 240_000)
        const output = `${result.stdout}\n${result.stderr}`
        if (result.status === 0) throw new Error(`the default failure passed\n${output.trim()}`)
        for (const fragment of [
          'The setup profile was installed, but the Hindsight phase failed',
          'not empty and is not a Git repository',
        ]) {
          if (!output.includes(fragment)) {
            throw new Error(`the default failure lacks "${fragment}"\n${output.trim()}`)
          }
        }
        const manifest = readJson<ProfileManifest>(manifestPath)
        if (manifest.dependencies?.['@dsh-studio/setup'] === undefined) {
          throw new Error('the failed run removed the installed setup dependency')
        }
      } finally {
        cleanup(hindsightHome)
        cleanup(uvStub)
        cleanup(exportDir)
      }
    })

    // The phase failure must leave the app restart in the unchanged finally path;
    // a desktop-app fixture is unsafe on a machine that runs the app.
    step('the failed phase keeps the app restart in finally', () => {
      const text = readFileSync(join(rootDir, 'install.ps1'), 'utf8')
      const phaseIndex = text.indexOf('$hindsightStatus = Invoke-HindsightPhase')
      const finallyIndex = text.lastIndexOf('} finally {')
      const restartIndex = text.indexOf('Start-Process -FilePath $launch')
      if (phaseIndex < 0 || finallyIndex <= phaseIndex) {
        throw new Error('the Hindsight phase call is not inside the main try before finally')
      }
      if (restartIndex <= finallyIndex) {
        throw new Error('the app restart is not in the finally block')
      }
    })
  } catch (error) {
    console.error(`validate-installer: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    try {
      if (process.env.DSH_KEEP === '1') {
        console.log(`validate-installer: kept ${relative(rootDir, home)}`)
      } else {
        rmSync(home, { recursive: true, force: true })
      }
    } catch (error) {
      // A leftover process from a timed-out installer run can still hold the
      // throwaway home; the run's verdict must not be replaced by that EPERM.
      console.warn(
        `validate-installer: could not remove ${relative(rootDir, home)}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    try {
      rmSync(setupSource, { recursive: true, force: true })
    } catch (error) {
      console.warn(
        `validate-installer: could not remove ${setupSource}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  if (failures.length > 0) {
    console.error(`validate-installer: ${failures.length} failing check(s)`)
    for (const failure of failures) console.error(`  ${failure}`)
    return 1
  }
  console.log(`validate-installer: install.ps1 enables the setup on DSH ${dshVersion}`)
  return 0
}

function readBundles(path: string): string[] {
  return readJson<ProfileManifest>(path).dsh?.profile?.bundles ?? []
}

function stageManifestChecks(
  manifestPath: string,
  versions: ReturnType<typeof readDshVersions>,
  shippedBundles: readonly string[],
  gitBundles: readonly string[],
  problems: string[],
): void {
  const check = (name: string, body: () => void): void => {
    try {
      body()
      console.log(`  ok   ${name}`)
    } catch (error) {
      problems.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
      console.error(`  FAIL ${name}`)
    }
  }
  check('the profile selects every documented bundle and the setup bundle last', () => {
    const manifest = readJson<ProfileManifest>(manifestPath)
    const bundles = manifest.dsh?.profile?.bundles ?? []
    const expected = [
      ...shippedBundles,
      ...versions.installBundles.registry,
      ...gitBundles,
      '@dsh-studio/setup',
    ]
    for (const name of expected) {
      if (!bundles.includes(name)) throw new Error(`"${name}" is not selected`)
    }
    const last = bundles[bundles.length - 1]
    if (last !== '@dsh-studio/setup')
      throw new Error(`the setup bundle is not last: ${String(last)}`)
  })
  check('the setup bundle is an exact profile dependency', () => {
    const manifest = readJson<ProfileManifest>(manifestPath)
    if (manifest.dependencies?.['@dsh-studio/setup'] === undefined) {
      throw new Error('@dsh-studio/setup is missing from dependencies')
    }
  })
}

process.exitCode = main()
