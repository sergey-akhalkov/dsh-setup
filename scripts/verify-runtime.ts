/**
 * Per-file test runtime reporter and budget gate.
 *
 * Runs one Vitest process per requested test file with the repository's JSON
 * reporter, prints the seconds each measured file took slowest first, and exits 0
 * only when Vitest exited 0, every requested file's own report named it, and every
 * measured file stayed under the per-file budget. A fast failing suite and an empty
 * selection are refusals, not cheap rounds.
 *
 * Pre-optimization baseline, measured twice on the fork revision with this same
 * full-process clock: host-wiring 240.0 s and 246.0 s, git 75.5 s and 74.1 s,
 * lane-gate 27.7 s and 27.0 s. Both pairs sit inside the documented ±25 %
 * tolerance (2.5 %, 1.9 %, 2.6 %). host-wiring exits non-zero on that revision;
 * it was already red before the fixture cut, so its timing is comparable but its
 * verdict is not.
 *
 * Fixture parity on the current revision, same code and environment: host-wiring ran
 * with the cached template fixture (247/247 passed) and with the pre-cut per-case
 * git-init fixture (246/247 passed). The single difference was a 40 s timeout in
 * `public review start through the workflows tool allows a waiting close with eight
 * live reviews and submits no steer`; that case does not use the cut fixture, and
 * under a 120 s cap it passed with both (55.1 s / 54.8 s), so the named-case
 * outcomes otherwise match.
 *
 * Vitest 5's discovery slashes every discovered path, so a POSIX filename carrying a
 * literal backslash can never name the requested suite. The reporter measures a
 * hardlink (or copy) with a safe name in the same directory and maps the result back to
 * the requested file; a literal backslash in a directory is refused, because a safe-name
 * probe cannot preserve that directory's relative imports.
 *
 * The budget comes from those pairs: the slowest observed value (246 s) plus 25 %
 * gives 308 s, rounded up to 360 s for a busy host. That keeps 46 % headroom over
 * the slowest paired baseline run and sits below the 600 s tool timeout, so a
 * regression is visible before the timeout absorbs it. The optimized revision
 * measures host-wiring 227.8 s and 224.3 s, git 71.4 s and 57.7 s, lane-gate
 * 14.6 s and 16.8 s, also inside the tolerance. An earlier session on a loaded
 * host recorded 310 s, 257 s, and 41 s; those figures are history, not the basis.
 * A busy host inflates these numbers several times over (one concurrent run
 * measured host-wiring at 728 s), so a file over budget is a slow round to
 * investigate, not by itself proof of a code regression.
 * Override the budget with `--budget <seconds>` or `DSH_RUNTIME_BUDGET=<seconds>`
 * on a machine whose measurement differs; the override records another
 * machine's baseline, not a way to silence a regression.
 *
 * usage: node scripts/verify-runtime.ts <test-file>... [--budget <seconds>]
 */

import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  constants as fsConstants,
  linkSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { convertPathToPattern } from 'tinyglobby'
import { rootDir } from './lib/workspace.ts'

/** The documented configured per-file budget; see the paired measurements above. */
export const DEFAULT_BUDGET_SECONDS = 360

const USAGE = 'usage: node scripts/verify-runtime.ts <test-file>... [--budget <seconds>]'

export interface FileRuntime {
  /** The absolute path Vitest measured. */
  file: string
  seconds: number
}

/** One Vitest JSON report, narrowed to the fields this reporter reads. */
export interface VitestReport {
  testResults?: Array<{ name: string; startTime?: number; endTime?: number }>
}

export interface RuntimeRun {
  /** Vitest's own exit code; a nonzero one is never a measured round. */
  exitCode: number
  /** The parsed JSON report, or `undefined` when Vitest wrote none. */
  report?: VitestReport
  /** The directories and files the caller asked for, as resolved paths. */
  requested: readonly string[]
  budgetSeconds: number
}

export interface RuntimeVerdict {
  ok: boolean
  /** One line per measured file, slowest first, then one line per problem. */
  lines: string[]
}

/** An absolute path with slashed separators; a POSIX filename's literal backslash stays. */
function shownPath(file: string): string {
  return process.platform === 'win32' ? file.replaceAll('\\', '/') : file
}

function slashed(file: string): string {
  const absolute = shownPath(resolve(file))
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

function inside(file: string, directory: string): boolean {
  return file === directory || file.startsWith(`${directory}/`)
}

/** Measured files with their per-file wall time, slowest first. */
export function measuredFiles(report: VitestReport | undefined): FileRuntime[] {
  const files: FileRuntime[] = []
  for (const result of report?.testResults ?? []) {
    if (typeof result.startTime !== 'number' || typeof result.endTime !== 'number') continue
    files.push({
      file: result.name,
      seconds: Math.max(0, (result.endTime - result.startTime) / 1000),
    })
  }
  return files.sort((left, right) => right.seconds - left.seconds)
}

function requestedProblems(
  measured: readonly FileRuntime[],
  requested: readonly string[],
): string[] {
  const problems: string[] = []
  const measuredSet = new Set(measured.map((entry) => slashed(entry.file)))
  for (const requestedPath of requested) {
    const target = resolve(requestedPath)
    const directory = statSync(target, { throwIfNoEntry: false })?.isDirectory() ?? false
    // A directory cannot prove that every selected suite was measured: the report only lists
    // suites that produced timings, so one timing would pass an unchecked selection.
    if (directory) {
      const timed = measured.filter((entry) => inside(slashed(entry.file), slashed(target))).length
      problems.push(
        `"${requestedPath}" is a directory; ${String(timed)} file(s) carried a timing — pass the test files to measure`,
      )
      continue
    }
    if (measuredSet.has(slashed(target))) continue
    problems.push(`"${requestedPath}" was not measured`)
  }
  return problems
}

/**
 * Decide one run from the data it produced: a zero exit, every requested path
 * measured, and every measured file under the configured budget.
 */
export function judgeRuntime(run: RuntimeRun): RuntimeVerdict {
  const measured = measuredFiles(run.report)
  const lines = measured.map(
    (entry) => `${entry.seconds.toFixed(1)} s  ${entry.file.replaceAll('\\', '/')}`,
  )
  const problems: string[] = []
  if (run.exitCode !== 0) problems.push(`Vitest exited with code ${String(run.exitCode)}`)
  if (run.report === undefined) problems.push('Vitest wrote no JSON report')
  if (measured.length === 0) {
    problems.push('Vitest measured no test file; the selection is empty')
  } else {
    problems.push(...requestedProblems(measured, run.requested))
    for (const entry of measured) {
      if (entry.seconds < run.budgetSeconds) continue
      problems.push(
        `${entry.file.replaceAll('\\', '/')} took ${entry.seconds.toFixed(1)} s, at or over the ${String(run.budgetSeconds)} s per-file budget`,
      )
    }
  }
  for (const problem of problems) lines.push(`FAIL ${problem}`)
  return { ok: problems.length === 0, lines }
}

interface CliArguments {
  paths: string[]
  budgetSeconds: number
  error?: string
}

function parseArguments(argv: readonly string[]): CliArguments {
  const paths: string[] = []
  let override: string | undefined
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] as string
    if (argument === '--budget') {
      override = argv[index + 1]
      index += 1
      if (override === undefined)
        return { paths, budgetSeconds: 0, error: '--budget needs seconds' }
      continue
    }
    paths.push(argument)
  }
  const configured = override ?? process.env.DSH_RUNTIME_BUDGET
  const budgetSeconds = configured === undefined ? DEFAULT_BUDGET_SECONDS : Number(configured)
  if (!Number.isFinite(budgetSeconds) || budgetSeconds <= 0) {
    return {
      paths,
      budgetSeconds: 0,
      error: `the per-file budget must be positive seconds, got "${String(configured)}"`,
    }
  }
  if (paths.length === 0) return { paths, budgetSeconds, error: USAGE }
  return { paths, budgetSeconds }
}

function readReport(file: string): VitestReport | undefined {
  if (!existsSync(file)) return undefined
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as VitestReport
  } catch {
    return undefined
  }
}

/** Path key for comparing report entries: separators and case fold only where the platform does. */
function normalizedPath(value: string): string {
  if (process.platform !== 'win32') return value
  return value.replaceAll('\\', '/').toLowerCase()
}

/**
 * Whether the report covers the requested file alone, with at least one executed
 * case. A Vitest filter can match a longer filename and `passWithNoTests` lets an
 * empty file exit 0, so both must be refused.
 */
function reportCovers(report: unknown, file: string): boolean {
  const results = (
    report as { testResults?: { name?: unknown; assertionResults?: unknown }[] } | undefined
  )?.testResults
  if (!Array.isArray(results) || results.length === 0) return false
  const wanted = normalizedPath(file)
  const named = results.every(
    (entry) => typeof entry?.name === 'string' && normalizedPath(entry.name) === wanted,
  )
  // Todo and skipped cases are reported but never execute, so they do not count.
  const executed = results.some(
    (entry) =>
      Array.isArray(entry?.assertionResults) &&
      (entry.assertionResults as { status?: unknown }[]).some(
        (testCase) => testCase?.status === 'passed' || testCase?.status === 'failed',
      ),
  )
  return named && executed
}

export interface CliDeps {
  spawn: typeof spawnSync
  clock?: () => bigint
  /** Test seam: whether Vitest's discovery cannot preserve this literal path. */
  needsProbe?: (portablePath: string) => boolean
}

/** Escape each glob metacharacter independently, including a literal POSIX backslash and `|`. */
const GLOB_METACHARACTERS = /[\\*?[\]{}()|]/gu

/**
 * The Vitest include that selects exactly one file. tinyglobby converts the literal path, but on
 * POSIX it reads a backslash before a glob symbol as that symbol's escape; escaping the
 * metacharacters independently keeps `a\[b].test.ts` and `a[b].test.ts` distinct and stops a `|`
 * from alternating in a decoy suite.
 */
export function includePattern(portablePath: string): string {
  if (!portablePath.includes('\\')) return convertPathToPattern(portablePath)
  return portablePath.replaceAll(GLOB_METACHARACTERS, (character) => `\\${character}`)
}

/**
 * A safe-name hardlink (or copy) of one file. It stays in the same directory so the suite's
 * relative imports resolve; the caller maps the report back to the requested path.
 *
 * shortcut: a probe keeps the directory but not the filename, so a test that reads its own
 * basename or an adjacent snapshot file is unsupported; upgrade to a filename-preserving runner
 * if a suite does that.
 */
function prepareProbe(file: string, index: number, probes: string[]): string {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const probe = join(
      dirname(file),
      `runtime-probe-${String(process.pid)}-${String(Date.now())}-${String(index)}-${String(attempt)}.ts`,
    )
    try {
      linkSync(file, probe)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      try {
        // Exclusive creation: a name collision must never overwrite an existing file.
        copyFileSync(file, probe, fsConstants.COPYFILE_EXCL)
      } catch (copyError) {
        if ((copyError as NodeJS.ErrnoException).code === 'EEXIST') continue
        throw copyError
      }
    }
    probes.push(probe)
    return probe
  }
  throw new Error(`could not create a runtime probe beside ${file}`)
}

/**
 * Whether a repository-relative path is one the repository's Vitest include selects:
 * `packages/<pkg>/test/**` or `scripts/test/**`, ending in `.test.ts`. Windows compares case-
 * insensitively, so a differently cased but existing suite is accepted there.
 */
export function isTestFile(relativePath: string): boolean {
  // The resolved on-disk spelling is compared case-sensitively: the configured globs are.
  // Windows separators normalize; elsewhere a literal backslash is a filename character, so only a real test path is accepted.
  const normalized = shownPath(relativePath)
  return /^(packages\/[^/]+\/test|scripts\/test)\/.*\.test\.ts$/u.test(normalized)
}
export function main(argv: readonly string[], deps: CliDeps = { spawn: spawnSync }): number {
  const clock = deps.clock ?? ((): bigint => process.hrtime.bigint())
  const needsProbe =
    deps.needsProbe ?? ((portablePath: string): boolean => portablePath.includes('\\'))
  const parsed = parseArguments(argv)
  if (parsed.error !== undefined) {
    console.error(`verify-runtime: ${parsed.error}`)
    return 2
  }
  const requested = parsed.paths.map((path) => resolve(rootDir, path))
  // Validate the selectors before Vitest starts: a directory or a missing path would otherwise run
  // unrelated suites (Vitest treats a bare selector as a substring filter) and only then fail.
  const unusable = requested.filter(
    (path) => statSync(path, { throwIfNoEntry: false })?.isFile() !== true,
  )
  if (unusable.length > 0) {
    for (const path of unusable) {
      console.error(
        `verify-runtime: "${shownPath(path)}" is not an existing test file; pass the test files to measure`,
      )
    }
    return 2
  }
  // Resolve the real casing so a differently cased Windows path selects its own file.
  const files = requested.map((path) => realpathSync.native(path))
  // The report goes to an OS temp directory so a slow run never leaves a
  // tracked or ignored scratch file behind.
  const scratch = mkdtempSync(join(tmpdir(), 'dsh-verify-runtime-'))
  const overlays: string[] = []
  const probes: string[] = []
  const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url))
  try {
    // One Vitest process per file: its wall clock includes the module's afterAll hooks, which a
    // JSON-report interval (first test case to last) leaves out.
    const lines: string[] = []
    const measured: { seconds: number; line: string }[] = []
    let failures = 0
    const untestable = files.filter((file) => !isTestFile(relative(rootDir, file)))
    if (untestable.length > 0) {
      for (const file of untestable) {
        console.error(`verify-runtime: ${shownPath(file)} is not a test file`)
      }
      return 2
    }
    for (const [index, file] of files.entries()) {
      // A fresh report path per file: a child that exits 0 without writing one must not inherit the
      // previous child's report.
      const reportFile = join(scratch, `vitest-${String(index)}.json`)
      // Pin test.include to this exact file: a positional filter matches by substring, so asking
      // for a.test.ts can also run a.test.ts.extra.test.ts and charge its time to the first file.
      // The overlay lives in this run's private scratch directory, so it can never collide with
      // or remove a file that existed before the run.
      const overlay = join(
        scratch,
        `vitest-${String(process.pid)}-${String(Date.now())}-${String(index)}.config.mjs`,
      )
      const baseConfig = new URL('../vitest.config.ts', import.meta.url).href
      const relativePath = relative(rootDir, file)
      const portable =
        process.platform === 'win32' ? relativePath.replaceAll('\\', '/') : relativePath
      let measuredFile = file
      if (needsProbe(portable)) {
        const shown = shownPath(file)
        if (dirname(portable).includes('\\')) {
          console.error(
            `verify-runtime: "${shown}" has a literal backslash in a directory; Vitest's discovery cannot preserve it`,
          )
          return 2
        }
        try {
          measuredFile = prepareProbe(file, index, probes)
        } catch (error) {
          console.error(
            `verify-runtime: cannot prepare a measurable copy of "${shown}": ${error instanceof Error ? error.message : String(error)}`,
          )
          return 2
        }
      }
      const measuredRelative = relative(rootDir, measuredFile)
      const measuredPortable =
        process.platform === 'win32' ? measuredRelative.replaceAll('\\', '/') : measuredRelative
      // tinyglobby is the matcher Vitest uses, so its literal-path conversion is authoritative.
      const include = includePattern(measuredPortable)
      writeFileSync(
        overlay,
        [
          `import base from ${JSON.stringify(baseConfig)}`,
          `export default { ...base, root: ${JSON.stringify(rootDir.replaceAll('\\', '/'))}, test: { ...base.test, include: [${JSON.stringify(include)}] } }`,
          '',
        ].join('\n'),
        { encoding: 'utf8', flag: 'wx' },
      )
      overlays.push(overlay)
      const began = clock()
      const result = deps.spawn(
        process.execPath,
        [vitest, 'run', '--reporter=json', `--outputFile=${reportFile}`, '--config', overlay],
        { cwd: rootDir, stdio: 'inherit' },
      )
      const seconds = Number(clock() - began) / 1e9
      const shown = shownPath(file)
      const line = `${seconds.toFixed(1)} s  ${shown}`
      const exit = result.status ?? 1
      const covered = reportCovers(readReport(reportFile), measuredFile)
      // Only a covered run can be attributed to this suite; a covered failure still reports its time.
      if (covered) measured.push({ seconds, line })
      if (exit !== 0) {
        failures += 1
        lines.push(`FAIL ${shown}: Vitest exited with code ${String(exit)}`)
        continue
      }
      if (!covered) {
        failures += 1
        lines.push(`FAIL ${shown}: the report does not cover this file`)
        continue
      }
      if (seconds >= parsed.budgetSeconds) {
        failures += 1
        lines.push(
          `FAIL ${shown} took ${seconds.toFixed(1)} s, at or over the ${String(parsed.budgetSeconds)} s per-file budget`,
        )
      }
    }
    measured.sort((left, right) => right.seconds - left.seconds)
    for (const entry of measured) console.log(`verify-runtime: ${entry.line}`)
    for (const line of lines) console.log(`verify-runtime: ${line}`)
    if (failures > 0) {
      console.error(
        `verify-runtime: failed; the budget is ${String(parsed.budgetSeconds)} s per file`,
      )
      return 1
    }
    console.log(`verify-runtime: ${String(requested.length)} file(s) measured under budget`)
    return 0
  } finally {
    rmSync(scratch, { recursive: true, force: true })
    // A concurrent run must never reuse this invocation's selection file.
    for (const overlay of overlays) rmSync(overlay, { force: true })
    // Unlinking a hardlink leaves the requested file in place; a copy is ours to remove.
    for (const probe of probes) rmSync(probe, { force: true })
  }
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2))
}
