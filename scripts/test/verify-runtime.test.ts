import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_BUDGET_SECONDS,
  includePattern,
  isTestFile,
  judgeRuntime,
  main,
  measuredFiles,
  type RuntimeRun,
  type VitestReport,
} from '../verify-runtime.ts'

function report(files: ReadonlyArray<[string, number, number]>): VitestReport {
  return {
    testResults: files.map(([name, startTime, endTime]) => ({ name, startTime, endTime })),
  }
}

function run(overrides: Partial<RuntimeRun> & Pick<RuntimeRun, 'requested'>): RuntimeRun {
  return {
    exitCode: 0,
    report: report([['/repo/a.test.ts', 0, 10_000]]),
    budgetSeconds: 60,
    ...overrides,
  }
}

describe('verify-runtime', () => {
  it('prints each measured file slowest first', () => {
    const measured = measuredFiles(
      report([
        ['/repo/fast.test.ts', 0, 1_000],
        ['/repo/slow.test.ts', 0, 30_000],
      ]),
    )
    expect(measured.map((entry) => entry.seconds)).toEqual([30, 1])
  })

  it('passes only when every requested file was measured under budget', () => {
    const verdict = judgeRuntime(run({ requested: ['/repo/a.test.ts'] }))
    expect(verdict.ok).toBe(true)
    expect(verdict.lines).toEqual(['10.0 s  /repo/a.test.ts'])
  })

  it('fails a passing suite over the per-file budget', () => {
    const verdict = judgeRuntime(run({ requested: ['/repo/a.test.ts'], budgetSeconds: 5 }))
    expect(verdict.ok).toBe(false)
    expect(verdict.lines.join('\n')).toContain('over the 5 s per-file budget')
  })

  it('fails when a requested file was not measured', () => {
    const verdict = judgeRuntime(run({ requested: ['/repo/missing.test.ts'] }))
    expect(verdict.ok).toBe(false)
    expect(verdict.lines.join('\n')).toContain('"/repo/missing.test.ts" was not measured')
  })

  it('fails an empty selection even when Vitest exited 0', () => {
    const verdict = judgeRuntime(
      run({
        requested: ['/repo/test'],
        report: report([]),
      }),
    )
    expect(verdict.ok).toBe(false)
    expect(verdict.lines.join('\n')).toContain('measured no test file')
  })

  it('fails when Vitest exited non-zero', () => {
    const verdict = judgeRuntime(run({ requested: ['/repo/a.test.ts'], exitCode: 1 }))
    expect(verdict.ok).toBe(false)
    expect(verdict.lines.join('\n')).toContain('Vitest exited with code 1')
  })

  it('fails when Vitest wrote no report', () => {
    const verdict = judgeRuntime({ requested: ['/repo/a.test.ts'], budgetSeconds: 60, exitCode: 1 })
    expect(verdict.ok).toBe(false)
    expect(verdict.lines.join('\n')).toContain('Vitest wrote no JSON report')
  })
})

describe('cli pre-flight', () => {
  const cli = fileURLToPath(new URL('../verify-runtime.ts', import.meta.url))
  const runCli = (args: readonly string[]): number =>
    spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' }).status ?? 1

  it('refuses a directory and a missing file before launching Vitest', () => {
    expect(runCli(['packages/plugin-workflows/test'])).toBe(2)
    expect(runCli(['no-such-file.test.ts'])).toBe(2)
  })
})

describe('cli decisions through an injected spawn', () => {
  const target = fileURLToPath(new URL('./verify-runtime.test.ts', import.meta.url))
  const fake =
    (
      options: {
        status?: number
        empty?: boolean
        emptyResults?: boolean
        caseStatus?: string
        extra?: boolean
      } = {},
    ) =>
    (_command: string, args: readonly string[]): { status: number } => {
      // Take measurable time so a small positive budget is genuinely exceeded.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
      const flag = args.find((value) => value.startsWith('--outputFile='))
      const output = flag?.slice('--outputFile='.length)
      if (output !== undefined && options.empty !== true) {
        const caseEntry = {
          name: target,
          startTime: 0,
          endTime: 1,
          assertionResults:
            options.caseStatus === 'none' ? [] : [{ status: options.caseStatus ?? 'passed' }],
        }
        const entries =
          options.emptyResults === true
            ? []
            : options.extra === true
              ? [caseEntry, { ...caseEntry, name: 'other.test.ts' }]
              : [caseEntry]
        writeFileSync(output, JSON.stringify({ testResults: entries }))
      }
      return { status: options.status ?? 0 }
    }

  const run = (args: readonly string[], spawn: ReturnType<typeof fake>): number =>
    main([target, ...args], { spawn: spawn as never })

  it('decides from the spawned run', () => {
    expect(run([], fake({ status: 1 }))).toBe(1)
    expect(run([], fake({ empty: true }))).toBe(1)
    expect(run([], fake({ emptyResults: true }))).toBe(1)
    // A named file whose cases were only skipped or only todo never ran a case.
    expect(run([], fake({ caseStatus: 'skipped' }))).toBe(1)
    expect(run([], fake({ caseStatus: 'todo' }))).toBe(1)
    // A named file whose entry lists no case at all is the same zero-executed result.
    expect(run([], fake({ caseStatus: 'none' }))).toBe(1)
    // A report naming this file and a second suite must fail: its runtime belongs to both.
    expect(run([], fake({ extra: true }))).toBe(1)
    expect(run(['--budget', '0.001'], fake())).toBe(1)
    expect(run(['--budget', '600'], fake())).toBe(0)
  })

  it('takes the budget from the environment and times the whole process', () => {
    expect(DEFAULT_BUDGET_SECONDS).toBe(360)
    const previous = process.env.DSH_RUNTIME_BUDGET
    // The stub reports a 1 ms span but occupies ~20 ms: a 10 ms budget must use the process time.
    process.env.DSH_RUNTIME_BUDGET = '0.01'
    try {
      expect(run([], fake())).toBe(1)
    } finally {
      if (previous === undefined) delete process.env.DSH_RUNTIME_BUDGET
      else process.env.DSH_RUNTIME_BUDGET = previous
    }
  })

  it('applies the default 360 s boundary with a controlled clock', () => {
    const withClock = (seconds: number): number => {
      let tick = 0
      const spawn = fake()
      return main([target], {
        spawn: spawn as never,
        clock: (): bigint => (tick++ === 0 ? 0n : BigInt(Math.round(seconds * 1_000_000_000))),
      })
    }
    const saved = process.env.DSH_RUNTIME_BUDGET
    // The default only applies when neither override is set.
    delete process.env.DSH_RUNTIME_BUDGET
    try {
      expect(withClock(359.9)).toBe(0)
      expect(withClock(360)).toBe(1)
      expect(withClock(360.1)).toBe(1)
    } finally {
      if (saved !== undefined) process.env.DSH_RUNTIME_BUDGET = saved
    }
  })
})

it('orders the printed timings slowest first and refuses a foreign report', () => {
  const slow = fileURLToPath(new URL('./verify-runtime.test.ts', import.meta.url))
  const fast = fileURLToPath(
    new URL('../../packages/plugin-working-principles/test/budget.test.ts', import.meta.url),
  )
  // Supply the faster file first so argument order and duration order differ.
  const files = [fast, slow]
  const seen: string[] = []
  let foreign = false
  const spawn = (_command: string, args: readonly string[]): { status: number } => {
    const flag = args.find((value) => value.startsWith('--outputFile='))
    const output = flag?.slice('--outputFile='.length)
    // The overlay config names the requested file; the CLI passes no positional filter.
    const overlay = args[args.indexOf('--config') + 1] as string
    const requested = readFileSync(overlay, 'utf8').includes('verify-runtime.test.ts') ? slow : fast
    const name = foreign ? slow : requested
    if (output !== undefined) {
      writeFileSync(
        output,
        JSON.stringify({
          testResults: [
            { name, startTime: 0, endTime: 1, assertionResults: [{ status: 'passed' }] },
          ],
        }),
      )
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, requested === slow ? 200 : 10)
    return { status: 0 }
  }
  const log = vi.spyOn(console, 'log').mockImplementation((line: string) => {
    seen.push(String(line))
  })
  try {
    expect(main([...files, '--budget', '600'], { spawn: spawn as never })).toBe(0)
  } finally {
    log.mockRestore()
  }
  const timings = seen.filter((line) => line.includes(' s  '))
  expect(timings).toHaveLength(2)
  expect(timings[0]).toContain('verify-runtime.test.ts')
  expect(timings[1]).toContain('budget.test.ts')

  foreign = true
  expect(main([fast, '--budget', '600'], { spawn: spawn as never })).toBe(1)
})

it('selects a file whose name contains a literal exclamation mark', () => {
  // mkdtemp allocates a private directory: cleanup can never touch a real suite.
  const parent = fileURLToPath(new URL('.', import.meta.url))
  const directory = mkdtempSync(join(parent, 'zz-bang-'))
  const fixture = join(directory, 'a!x.test.ts')
  try {
    writeFileSync(
      fixture,
      "import { expect, it } from 'vitest'\nit('bang', () => expect(1).toBe(1))\n",
    )
    // Real Vitest: the generated include must match `!` literally, not as a negated class.
    expect(main([fixture, '--budget', '600'])).toBe(0)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('keeps two POSIX filenames distinct in the generated include', () => {
  const backslash = '\\'
  // `convertPathToPattern` reads the backslash as `[`'s escape, so both names would otherwise
  // generate `a\[b\].test.ts` and one request would measure the other suite.
  expect(includePattern('packages/plugin-x/test/a\\[b].test.ts')).toBe(
    `packages/plugin-x/test/a${backslash.repeat(3)}[b${backslash}].test.ts`,
  )
  expect(includePattern('packages/plugin-x/test/a[b].test.ts')).toBe(
    `packages/plugin-x/test/a${backslash}[b${backslash}].test.ts`,
  )
})

it('escapes a pipe in the POSIX backslash include', () => {
  const backslash = '\\'
  // An unescaped `|` alternates: `decoy.test.ts|a\b.test.ts` selected the decoy suite.
  expect(includePattern('packages/plugin-x/test/decoy.test.ts|a\\b.test.ts')).toBe(
    `packages/plugin-x/test/decoy.test.ts${backslash}|a${backslash.repeat(2)}b.test.ts`,
  )
})

describe.runIf(process.platform !== 'win32')('posix filename selection', () => {
  const parent = fileURLToPath(new URL('.', import.meta.url))
  const source = "import { expect, it } from 'vitest'\nit('case', () => expect(1).toBe(1))\n"

  it('measures only the requested suite when both names exist', () => {
    const directory = mkdtempSync(join(parent, 'zz-backslash-'))
    const literal = join(directory, 'a\\[b].test.ts')
    const plain = join(directory, 'a[b].test.ts')
    const logged: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      logged.push(String(line))
    })
    try {
      writeFileSync(literal, source)
      writeFileSync(plain, source)
      // Vitest slashes a literal backslash during discovery, so the reporter measures a safe
      // hardlink and maps the report back; zero proves it pinned exactly one of the two names.
      expect(main([literal, '--budget', '600'])).toBe(0)
      expect(main([plain, '--budget', '600'])).toBe(0)
    } finally {
      log.mockRestore()
      rmSync(literal, { force: true })
      rmSync(plain, { force: true })
      rmdirSync(directory)
    }
    expect(logged.some((line) => line.includes('a\\[b].test.ts'))).toBe(true)
    expect(logged.some((line) => line.includes('runtime-probe'))).toBe(false)
  })

  it('measures a pipe-and-backslash name without selecting the decoy', () => {
    const directory = mkdtempSync(join(parent, 'zz-pipe-'))
    const decoy = join(directory, 'decoy.test.ts')
    const target = join(directory, 'decoy.test.ts|a\\b.test.ts')
    const logged: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      logged.push(String(line))
    })
    try {
      writeFileSync(decoy, source)
      writeFileSync(target, source)
      // With both files present, an unescaped pipe would select the decoy and fail the report
      // check; the probe must measure only the requested name.
      expect(main([target, '--budget', '600'])).toBe(0)
    } finally {
      log.mockRestore()
      rmSync(decoy, { force: true })
      rmSync(target, { force: true })
      rmdirSync(directory)
    }
    expect(logged.some((line) => line.includes('decoy.test.ts|a\\b.test.ts'))).toBe(true)
    expect(logged.some((line) => line.includes('runtime-probe'))).toBe(false)
  })
})

it('maps a safe-name probe report back to the requested file', () => {
  const parent = fileURLToPath(new URL('.', import.meta.url))
  const directory = mkdtempSync(join(parent, 'zz-probe-'))
  const fixture = join(directory, 'a.test.ts')
  const logged: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    logged.push(String(line))
  })
  try {
    writeFileSync(
      fixture,
      "import { expect, it } from 'vitest'\nit('case', () => expect(1).toBe(1))\n",
    )
    // Force the probe path on every platform: the file must be measured under a safe name, mapped
    // back to the requested path, and the probe removed.
    expect(main([fixture, '--budget', '600'], { spawn: spawnSync, needsProbe: () => true })).toBe(0)
    expect(readdirSync(directory)).toEqual(['a.test.ts'])
  } finally {
    log.mockRestore()
    rmSync(fixture, { force: true })
    rmdirSync(directory)
  }
  expect(logged.some((line) => line.includes('a.test.ts'))).toBe(true)
  expect(logged.some((line) => line.includes('runtime-probe'))).toBe(false)
})

describe('test discovery', () => {
  it('mirrors the configured vitest patterns', () => {
    expect(isTestFile('scripts/test/a.test.ts')).toBe(true)
    expect(isTestFile('scripts/test/.test.ts')).toBe(true)
    expect(isTestFile('packages/plugin-x/test/a.test.ts')).toBe(true)
    expect(isTestFile('scripts/test/U.TEST.TS')).toBe(false)
    expect(isTestFile('scratch/test/a.test.ts')).toBe(false)
    expect(isTestFile('scripts/lib/a.test.ts')).toBe(false)
  })

  it.runIf(process.platform !== 'win32')(
    'rejects a POSIX filename that only looks like a test path',
    () => {
      // On POSIX a backslash is a filename character, so this file sits in `scripts`, not `scripts/test`.
      expect(isTestFile('scripts/test\\rogue.test.ts')).toBe(false)
    },
  )
})

describe.runIf(process.platform === 'win32')('windows casing', () => {
  it('accepts a differently cased request for an existing suite', () => {
    const parent = fileURLToPath(new URL('.', import.meta.url))
    const directory = mkdtempSync(join(parent, 'zz-case-'))
    const fixture = join(directory, 'a.test.ts')
    try {
      writeFileSync(
        fixture,
        "import { expect, it } from 'vitest'\nit('case', () => expect(1).toBe(1))\n",
      )
      // Only the fixture's own ASCII name changes case; the checkout path stays byte-identical.
      expect(main([join(directory, 'A.TEST.TS'), '--budget', '600'])).toBe(0)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

it('rejects every path before the first child starts', () => {
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
  const fixture = fileURLToPath(new URL('./verify-runtime.test.ts', import.meta.url))
  const spawn = vi.fn()
  const status = main([fixture, join(repoRoot, 'scripts', 'lib', 'workspace.ts')], {
    spawn: spawn as never,
  })
  expect(status).toBe(2)
  expect(spawn).not.toHaveBeenCalled()
})

it('prints no timing line for a mixed report', () => {
  const logged: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    logged.push(String(line))
  })
  const fixture = fileURLToPath(new URL('./verify-runtime.test.ts', import.meta.url))
  const fake = (_command: string, args: readonly string[]): { status: number } => {
    const flag = args.find((value) => value.startsWith('--outputFile='))
    const output = flag?.slice('--outputFile='.length)
    if (output !== undefined) {
      writeFileSync(
        output,
        JSON.stringify({
          testResults: [
            { name: fixture, startTime: 0, endTime: 1, assertionResults: [{ status: 'passed' }] },
            {
              name: 'other.test.ts',
              startTime: 0,
              endTime: 1,
              assertionResults: [{ status: 'passed' }],
            },
          ],
        }),
      )
    }
    return { status: 0 }
  }
  try {
    expect(main([fixture, '--budget', '600'], { spawn: fake as never })).toBe(1)
  } finally {
    log.mockRestore()
  }
  expect(logged.filter((line) => line.includes(' s  '))).toHaveLength(0)
})
