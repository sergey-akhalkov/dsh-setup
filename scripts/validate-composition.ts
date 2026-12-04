import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse } from 'yaml'
import { HINDSIGHT_PACKAGE } from './lib/hindsight.ts'
import { type RepositoryFile, scanMachinePaths } from './lib/scan.ts'
import {
  type PackageManifest,
  readDshVersions,
  readJson,
  rootDir,
  setupDir,
} from './lib/workspace.ts'

/**
 * Compose a throwaway profile with the published DSH CLI and prove the setup
 * bundle installs and composes through the same path a user takes.
 *
 * DSH_CLI overrides the CLI command prefix exactly as written (quote a path that
 * contains spaces), DSH_KEEP=1 keeps the temporary Harness home for inspection.
 */

interface RunResult {
  command: string
  status: number | null
  stdout: string
  stderr: string
}

interface ProfileManifest {
  dsh?: { profile?: { bundles?: string[] } }
}

const SETUP_BUNDLE = '@dsh-studio/setup'
const TEXT_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.json', '.yml', '.yaml', '.svg'])

function quote(arg: string): string {
  return `"${arg.replaceAll('"', '\\"')}"`
}

function run(
  base: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string = rootDir,
): RunResult {
  const command = [base, ...args.map(quote)].join(' ')
  const result = spawnSync(command, {
    shell: true,
    cwd,
    env,
    encoding: 'utf8',
    timeout: 600_000,
  })
  return {
    command,
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

function tail(text: string, lines = 6): string {
  return text.trim().split('\n').slice(-lines).join('\n')
}

/** One top-level row block from a `--dump-config` document, for targeted assertions. */
export function rowBlock(dump: string, id: string): string {
  const lines = dump.split('\n')
  const start = lines.findIndex((line) => line.trim() === `- id: ${id}`)
  if (start === -1) return ''
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => line.startsWith('- id: '))
  return [lines[start], ...(end === -1 ? rest : rest.slice(0, end))].join('\n')
}

/** Whether a dumped row contains one exact trimmed YAML line (not a prefix). */
function rowHasLine(row: string, expected: string): boolean {
  return row.split('\n').some((line) => line.trim() === expected)
}

/** Parse one dumped row's list item and return its complete config object. */
function rowConfig(row: string): Record<string, unknown> {
  const parsed: unknown = parse(row)
  const entry = Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : undefined
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    throw new Error('the dumped goal-continuity row is not one YAML list item')
  }
  const config = (entry as { readonly config?: unknown }).config
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new Error('the dumped goal-continuity row has no config object')
  }
  return config as Record<string, unknown>
}

/** The nested recovery policy, which a row line check cannot prove. */
export function assertGoalContinuityDefaults(row: string, label: string): void {
  const recovery = rowConfig(row).recovery
  if (
    typeof recovery !== 'object' ||
    recovery === null ||
    Array.isArray(recovery) ||
    (recovery as { readonly enabled?: unknown }).enabled !== true
  ) {
    throw new Error(`${label}: config.recovery.enabled must be true`)
  }
  if ((recovery as { readonly maxContinuityStops?: unknown }).maxContinuityStops !== 3) {
    throw new Error(`${label}: config.recovery.maxContinuityStops must be 3`)
  }
  if (rowConfig(row).assumptionPolicy !== 'reversible') {
    throw new Error(`${label}: config.assumptionPolicy must be reversible`)
  }
}

function failure(result: RunResult): Error {
  return new Error(
    `exit ${String(result.status)}\n${tail(result.stdout)}\n${tail(result.stderr)}`.trim(),
  )
}

function readBundles(profileDir: string): string[] {
  const manifest = readJson<ProfileManifest>(join(profileDir, 'package.json'))
  return manifest.dsh?.profile?.bundles ?? []
}

/** Find an installed package manifest in the profile's pnpm layout. */
function findPackageManifest(profileDir: string, name: string): string | undefined {
  const direct = join(profileDir, 'node_modules', name, 'package.json')
  if (existsSync(direct)) return direct
  const nested = join(
    profileDir,
    'node_modules',
    '@dsh-studio',
    'setup',
    'node_modules',
    name,
    'package.json',
  )
  if (existsSync(nested)) return nested
  const store = join(profileDir, 'node_modules', '.pnpm')
  if (!existsSync(store)) return undefined
  const prefix = `${name.replace('/', '+')}@`
  for (const entry of readdirSync(store)) {
    if (!entry.startsWith(prefix)) continue
    const candidate = join(store, entry, 'node_modules', name, 'package.json')
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

function walkTextFiles(directory: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name)
    if (entry.isDirectory()) found.push(...walkTextFiles(absolute))
    else if (entry.isFile()) {
      const dot = entry.name.lastIndexOf('.')
      if (dot !== -1 && TEXT_EXTENSIONS.has(entry.name.slice(dot).toLowerCase())) {
        found.push(absolute)
      }
    }
  }
  return found
}

function setupPackageFiles(): RepositoryFile[] {
  return walkTextFiles(setupDir).map((path) => ({
    path: relative(rootDir, path).replaceAll('\\', '/'),
    content: readFileSync(path, 'utf8'),
  }))
}

function main(): number {
  const versions = readDshVersions()
  const cli = process.env.DSH_CLI
  const base = cli === undefined ? `pnpm dlx @deepseek-ai/dsh@${versions.runtime}` : cli
  const keep = process.env.DSH_KEEP === '1'
  const tmpRoot = join(rootDir, '.tmp')
  mkdirSync(tmpRoot, { recursive: true })
  const home = mkdtempSync(join(tmpRoot, 'home-'))
  const env: NodeJS.ProcessEnv = { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1' }
  for (const key of [
    'DSH_PROFILE',
    'DSH_PROFILE_DIR',
    'DSH_SESSION_ID',
    'DSH_SHELL',
    'DSH_WEB_URL',
  ]) {
    delete env[key]
  }

  const failures: string[] = []
  const step = (name: string, body: () => void): void => {
    try {
      body()
      console.log(`  ok   ${name}`)
    } catch (error) {
      failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
      console.error(`  FAIL ${name}`)
    }
  }

  const profileDir = join(home, 'profiles', 'ci')

  try {
    const init = run(
      base,
      ['--profile', 'ci', '--from-default-profile', 'web', '--dump-config'],
      env,
    )
    step('initialize a ci profile from the web template', () => {
      if (init.status !== 0) throw failure(init)
      if (!init.stdout.includes('webserver'))
        throw new Error('composed dump lacks the web composition')
    })
    if (failures.length === 0 && existsSync(join(profileDir, 'package.json'))) {
      const bundlesBefore = readBundles(profileDir)
      const packDir = join(home, 'pack')
      mkdirSync(packDir, { recursive: true })
      const pack = run('pnpm', ['pack', '--pack-destination', packDir], env, setupDir)
      let setupTarball = ''
      step('pack the setup bundle outside the checkout', () => {
        if (pack.status !== 0) throw failure(pack)
        const tarballName = existsSync(packDir)
          ? readdirSync(packDir).find((name) => name.endsWith('.tgz'))
          : undefined
        if (tarballName === undefined) throw new Error('pnpm pack produced no tarball')
        setupTarball = join(packDir, tarballName)
      })

      const install =
        setupTarball === ''
          ? { status: 1, stdout: '', stderr: '', command: '' }
          : run(base, ['plugin', '--profile', 'ci', 'add', setupTarball], env)
      step('install the packed setup bundle', () => {
        if (install.status !== 0) throw failure(install)
      })

      step('append only the setup bundle to the profile bundle selection', () => {
        const bundlesAfter = readBundles(profileDir)
        const expected = [...bundlesBefore, SETUP_BUNDLE]
        if (JSON.stringify(bundlesAfter) !== JSON.stringify(expected)) {
          throw new Error(
            `before: ${JSON.stringify(bundlesBefore)}, after: ${JSON.stringify(bundlesAfter)}`,
          )
        }
      })

      const dump = run(base, ['--profile', 'ci', '--dump-config'], env)
      step('compose the setup rows and owner defaults', () => {
        if (dump.status !== 0) throw failure(dump)
        for (const marker of [
          'dsh-studio-mcp-lazy',
          'dsh-studio-nuphus-guidance',
          'dsh-studio-serena-guidance',
          'dsh-studio-goal-continuity',
          'preset-goal-reviewer',
          'dsh-studio-verification-gate',
          'reasoningEffort: xhigh',
          'preference: dark',
          'selectedDefault: cordis',
        ]) {
          if (!dump.stdout.includes(marker)) throw new Error(`composed dump lacks "${marker}"`)
        }
        if (dump.stdout.includes('@deepseek-ai/dsh-mcp-client')) {
          throw new Error('the setup composed a static MCP adapter row')
        }
        if (dump.stdout.includes('dsh-setup-delegation-rules')) {
          throw new Error('the composed dump still carries the removed delegation row')
        }
      })

      step('ignore an orphaned removed-row override without mounting it', () => {
        writeFileSync(
          join(profileDir, 'cordis.patch.yml'),
          '- id: dsh-setup-delegation-rules\n  config: {}\n',
          'utf8',
        )
        const loaded = run(base, ['--profile', 'ci', '--dump-config'], env)
        if (loaded.status !== 0) throw failure(loaded)
        if (loaded.stdout.includes('dsh-setup-delegation-rules')) {
          throw new Error('the removed delegation row was mounted')
        }
      })

      const goalContinuityDefaults = [
        'enabled: true',
        'resumeAfterRestart: unattended',
        'resumeAfterUserStop: never',
        'autoGoal: substantial',
        'autoGoalMinToolCalls: 20',
        'watchdogSeconds: 30',
        'watchdogGraceSeconds: 60',
        'defaultOnPending: true',
        'assumptionPolicy: reversible',
        'recovery:',
        'maxContinuityStops: 3',
        'maxSessionResumes: 20',
        'roundExtension: 1000',
        'maxRoundExtensions: 2',
        'hardMaxGoalRounds: 5000',
        'blockReview:',
        'provider: spawn',
        'model: deepseek-flash',
        'reasoningEffort: max',
        'reviewerPreset: goal-reviewer',
        'blockedAfterConsecutiveRounds: 3',
        'timeoutMs: 300000',
        'maxReviewsPerGoal: 3',
        'onReviewError: deny',
        'onUnavailable: allow',
        'onExhausted: deny',
      ]

      step('compose the goal-continuity row enabled with its defaults', () => {
        const row = rowBlock(dump.stdout, 'dsh-studio-goal-continuity')
        if (row === '') throw new Error('goal-continuity row is missing')
        if (rowHasLine(row, 'disabled: true')) throw new Error('goal-continuity row is disabled')
        for (const expected of goalContinuityDefaults) {
          if (!rowHasLine(row, expected)) {
            throw new Error(`goal-continuity row lacks "${expected}"`)
          }
        }
        assertGoalContinuityDefaults(row, 'enabled goal-continuity row')
      })

      step('mount the read-only goal reviewer preset', () => {
        const row = rowBlock(dump.stdout, 'preset-goal-reviewer')
        if (row === '') throw new Error('preset-goal-reviewer row is missing')
        if (rowHasLine(row, 'disabled: true'))
          throw new Error('preset-goal-reviewer row is disabled')
        for (const expected of [
          '@deepseek-ai/dsh-agent-preset',
          'id: goal-reviewer',
          'read: true',
          'write: false',
          'edit: false',
        ]) {
          if (!row.includes(expected)) {
            throw new Error(`preset-goal-reviewer row lacks "${expected}"`)
          }
        }
        for (const forbidden of [
          '@deepseek-ai/dsh-tool-shell',
          'write: true',
          'edit: true',
          'pwsh',
        ]) {
          if (row.includes(forbidden)) {
            throw new Error(`preset-goal-reviewer row exposes "${forbidden}"`)
          }
        }
      })

      step('compose the verification-gate row disabled with no configuration', () => {
        const row = rowBlock(dump.stdout, 'dsh-studio-verification-gate')
        if (row === '') throw new Error('verification-gate row is missing')
        if (!rowHasLine(row, 'disabled: true')) {
          throw new Error('verification-gate row is not disabled')
        }
        if (row.includes('config:') || row.includes('commands:')) {
          throw new Error('the setup shipped verification-gate configuration')
        }
      })

      step('compose the telegram row disabled with no configuration', () => {
        const row = rowBlock(dump.stdout, 'dsh-studio-telegram')
        if (row === '') throw new Error('telegram row is missing')
        if (!rowHasLine(row, 'disabled: true')) {
          throw new Error('telegram row is not disabled')
        }
        if (row.includes('config:')) {
          throw new Error('the setup shipped telegram configuration')
        }
      })

      step('compose the issue-triage row enabled with no configuration', () => {
        const row = rowBlock(dump.stdout, 'dsh-studio-issue-triage')
        if (row === '') throw new Error('issue-triage row is missing')
        if (rowHasLine(row, 'disabled: true')) throw new Error('issue-triage row is disabled')
        if (row.includes('config:')) throw new Error('the setup shipped issue-triage configuration')
      })

      step('ship the workflow review owner and no delegation row', () => {
        if (rowBlock(dump.stdout, 'dsh-setup-delegation-rules') !== '') {
          throw new Error('the removed delegation-rules row is still mounted')
        }
        const row = rowBlock(dump.stdout, 'dsh-studio-workflows')
        if (row === '') throw new Error('workflows row is missing')
        for (const expected of [
          'reviewers:',
          'codex:',
          'provider: spawn',
          'provider: codex-cli',
          'model: gpt-6.2-astra',
          'reasoningEffort: xhigh',
        ]) {
          if (!row.includes(expected)) throw new Error(`workflows row lacks "${expected}"`)
        }
      })

      step('ship both lazy servers with enabled guidance rows and no static adapter', () => {
        const lazy = rowBlock(dump.stdout, 'dsh-studio-mcp-lazy')
        for (const expected of [
          'serverName: nuphus-mcp',
          'serverName: serena',
          'command: nuphus-mcp',
          'command: uvx',
          '--confirm-write',
          'serena-agent==1.7.0',
          '--context=vscode',
          'toolCallTimeoutMs: 120000',
        ]) {
          if (!lazy.includes(expected)) throw new Error(`lazy row lacks "${expected}"`)
        }
        for (const id of ['dsh-studio-nuphus-guidance', 'dsh-studio-serena-guidance']) {
          const row = rowBlock(dump.stdout, id)
          if (row === '') throw new Error(`${id} row is missing`)
          if (rowHasLine(row, 'disabled: true')) throw new Error(`${id} row is disabled`)
        }
        for (const id of ['dsh-setup-nuphus-mcp', 'dsh-setup-serena']) {
          if (rowBlock(dump.stdout, id) !== '') {
            throw new Error(`static adapter row "${id}" is mounted`)
          }
        }
      })

      const overlay = (name: string, text: string): string => {
        const path = join(home, name)
        writeFileSync(path, text, 'utf8')
        return path
      }
      const staleEnable = run(
        base,
        [
          '--profile',
          'ci',
          '--patch',
          overlay('upgrade-enable.yml', '- id: dsh-setup-nuphus-mcp\n  disabled: false\n'),
          '--dump-config',
        ],
        env,
      )
      step('compose a stale static-row override as a no-op', () => {
        if (staleEnable.status !== 0) throw failure(staleEnable)
        if (rowBlock(staleEnable.stdout, 'dsh-setup-nuphus-mcp') !== '') {
          throw new Error('the removed static row reappeared from a profile override')
        }
        if (
          !rowBlock(staleEnable.stdout, 'dsh-studio-mcp-lazy').includes('serverName: nuphus-mcp')
        ) {
          throw new Error('lazy Nuphus entry was lost')
        }
      })

      const optOut = run(
        base,
        [
          '--profile',
          'ci',
          '--patch',
          overlay('upgrade-optout.yml', '- id: dsh-studio-mcp-lazy\n  config:\n    servers: []\n'),
          '--dump-config',
        ],
        env,
      )
      step('compose the documented opt-out with an empty lazy list', () => {
        if (optOut.status !== 0) throw failure(optOut)
        const lazy = rowBlock(optOut.stdout, 'dsh-studio-mcp-lazy')
        if (!lazy.includes('servers: []')) throw new Error('lazy servers list is not empty')
        if (lazy.includes('serverName: nuphus-mcp') || lazy.includes('serverName: serena'))
          throw new Error('a server stayed in the lazy list')
      })

      const goalContinuityDisabled = run(
        base,
        [
          '--profile',
          'ci',
          '--patch',
          overlay(
            'goal-continuity-disabled.yml',
            '- id: dsh-studio-goal-continuity\n  disabled: true\n',
          ),
          '--dump-config',
        ],
        env,
      )
      step('compose the goal-continuity row disabled with its defaults', () => {
        if (goalContinuityDisabled.status !== 0) throw failure(goalContinuityDisabled)
        const row = rowBlock(goalContinuityDisabled.stdout, 'dsh-studio-goal-continuity')
        if (!rowHasLine(row, 'disabled: true')) {
          throw new Error('profile disabled:true did not disable the goal-continuity row')
        }
        for (const expected of goalContinuityDefaults) {
          if (!rowHasLine(row, expected)) {
            throw new Error(`disabled goal-continuity row lacks "${expected}"`)
          }
        }
        assertGoalContinuityDefaults(row, 'disabled goal-continuity row')
      })

      const issueTriageDisabled = run(
        base,
        [
          '--profile',
          'ci',
          '--patch',
          overlay('issue-triage-disabled.yml', '- id: dsh-studio-issue-triage\n  disabled: true\n'),
          '--dump-config',
        ],
        env,
      )
      step('compose the issue-triage row disabled by a profile patch', () => {
        if (issueTriageDisabled.status !== 0) throw failure(issueTriageDisabled)
        const row = rowBlock(issueTriageDisabled.stdout, 'dsh-studio-issue-triage')
        if (!rowHasLine(row, 'disabled: true')) {
          throw new Error('profile disabled:true did not disable the issue-triage row')
        }
        if (row.includes('config:')) throw new Error('the disabled row carries configuration')
      })

      step('compose the Hindsight row with local defaults', () => {
        const row = rowBlock(dump.stdout, 'dsh-studio-hindsight')
        if (row === '') throw new Error('Hindsight row is missing')
        if (rowHasLine(row, 'disabled: true')) throw new Error('Hindsight row is disabled')
        for (const expected of [
          'serverMode: self-hosted',
          'apiUrl: http://127.0.0.1:8888',
          'autostart: true',
        ]) {
          if (!rowHasLine(row, expected)) throw new Error(`Hindsight row lacks "${expected}"`)
        }
      })

      step('resolve the exact pinned Hindsight runtime dependency', () => {
        const setupManifest = readJson<PackageManifest>(
          join(profileDir, 'node_modules', '@dsh-studio', 'setup', 'package.json'),
        )
        const declared = setupManifest.dependencies?.[HINDSIGHT_PACKAGE]
        if (declared === undefined || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(declared)) {
          throw new Error(`setup dependency is not an exact pin: ${String(declared)}`)
        }
        const installedPath = findPackageManifest(profileDir, HINDSIGHT_PACKAGE)
        if (installedPath === undefined) {
          throw new Error(`${HINDSIGHT_PACKAGE} is not installed in the profile`)
        }
        const installed = readJson<{ version?: string }>(installedPath)
        if (installed.version !== declared) {
          throw new Error(`installed ${String(installed.version)} does not match ${declared}`)
        }
      })

      step('ship no absolute machine path in the setup package', () => {
        const problems = scanMachinePaths(setupPackageFiles())
        if (problems.length > 0) {
          throw new Error(
            problems.map((problem) => `${problem.path}: ${problem.message}`).join('; '),
          )
        }
      })
    } else if (failures.length === 0) {
      failures.push('initialize a ci profile: profile package.json was not created')
      console.error('  FAIL initialize a ci profile: profile package.json was not created')
    }
  } finally {
    if (keep) {
      console.log(`validate-composition: kept temporary Harness home at ${relative(rootDir, home)}`)
    } else {
      rmSync(home, { recursive: true, force: true })
    }
    if (existsSync(tmpRoot) && readdirSync(tmpRoot).length === 0)
      rmSync(tmpRoot, { recursive: true })
  }

  if (failures.length > 0) {
    console.error(`validate-composition: ${failures.length} failing check(s)`)
    for (const problem of failures) console.error(`  ${problem}`)
    return 1
  }
  console.log(`validate-composition: setup bundle composes on DSH ${versions.runtime}`)
  return 0
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main()
}
