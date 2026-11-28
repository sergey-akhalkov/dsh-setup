import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import {
  judgeRuntime,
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

describe('cli decisions through the stub entry', () => {
  const cli = fileURLToPath(new URL('../verify-runtime.ts', import.meta.url))
  const stubDir = mkdtempSync(join(tmpdir(), 'verify-runtime-stub-'))
  const stub = join(stubDir, 'vitest-stub.mjs')
  writeFileSync(
    stub,
    [
      'import { writeFileSync } from "node:fs"',
      'const target = process.argv.find((value) => value.startsWith("--outputFile="))',
      'const file = process.argv[process.argv.length - 1]',
      'if (process.env.STUB_EMPTY !== "1" && target !== undefined) {',
      '  writeFileSync(target.slice("--outputFile=".length), JSON.stringify({ testResults: [{ name: file, startTime: 0, endTime: 1 }] }))',
      '}',
      'process.exit(Number(process.env.STUB_EXIT ?? "0"))',
    ].join('\n'),
  )

  const runCli = (args: readonly string[], env: Record<string, string>): number =>
    spawnSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      env: { ...process.env, DSH_VERIFY_RUNTIME_VITEST: stub, ...env },
    }).status ?? 1

  it('drives the exit code from the stub outcome', () => {
    expect(runCli(['scripts/test/verify-runtime.test.ts'], { STUB_EXIT: '1' })).toBe(1)
    expect(runCli(['scripts/test/verify-runtime.test.ts'], { STUB_EMPTY: '1' })).toBe(1)
    expect(runCli(['scripts/test/verify-runtime.test.ts', '--budget', '0.001'], {})).toBe(1)
    expect(runCli(['scripts/test/verify-runtime.test.ts', '--budget', '600'], {})).toBe(0)
  })

  afterAll(() => rmSync(stubDir, { recursive: true, force: true }))
})
