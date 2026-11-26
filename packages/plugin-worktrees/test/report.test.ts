import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { REPORT_RETENTION, ReportStore, reportName, type SweepReport } from '../src/host/report.ts'

const temporary: string[] = []

afterAll(async () => {
  await Promise.all(
    temporary.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }),
  )
})

async function newDirectory(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'worktrees-report-'))
  temporary.push(root)
  return root
}

const AT = Date.UTC(2026, 10, 26, 4, 0, 0, 123)

function report(at: number, trigger = 'schedule'): SweepReport {
  return {
    at: new Date(at).toISOString(),
    trigger,
    base: 'main',
    removed: [
      { path: '/repo/main/../wt-1', branch: 'lane-one', status: 'merged', reason: 'merged' },
    ],
    kept: [
      { path: '/repo/main', status: 'primary', reason: 'the primary checkout is never removed' },
    ],
    failed: [],
  }
}

function reportsDirectory(primary: string): string {
  return join(primary, '.dsh', 'worktrees', 'reports')
}

describe('report store', () => {
  it('writes the report shape under the primary checkout with a Windows-safe name', async () => {
    const primary = await newDirectory()
    const store = new ReportStore(primary)
    expect(await store.write(report(AT))).toBe(true)
    const name = reportName(new Date(AT))
    expect(name).toMatch(/^\d{8}T\d{6}\d{3}Z\.json$/u)
    expect(name).not.toContain(':')
    const raw = JSON.parse(
      await readFile(join(reportsDirectory(primary), name), 'utf8'),
    ) as SweepReport
    expect(raw.at).toBe(new Date(AT).toISOString())
    expect(raw.trigger).toBe('schedule')
    expect(raw.base).toBe('main')
    expect(raw.removed[0]?.status).toBe('merged')
    expect(raw.kept[0]?.reason).toContain('primary')
    expect(raw.failed).toEqual([])
  })

  it('retains the last 14 recognized reports and prunes only regular recognized files', async () => {
    const primary = await newDirectory()
    const directory = reportsDirectory(primary)
    await mkdir(join(directory, '20200101T000000000Z.json'), { recursive: true })
    await writeFile(join(directory, 'notes.txt'), 'keep\n', 'utf8')
    const store = new ReportStore(primary)
    for (let index = 0; index < REPORT_RETENTION + 2; index += 1) {
      expect(await store.write(report(AT + index))).toBe(true)
    }
    const entries = await readdir(directory, { withFileTypes: true })
    const names = entries.map((entry) => entry.name).sort()
    const reportNames = entries
      .filter((entry) => entry.isFile() && /^\d{8}T\d{6}\d{3}Z\.json$/u.test(entry.name))
      .map((entry) => entry.name)
    expect(reportNames).toHaveLength(REPORT_RETENTION)
    expect(names).toContain('notes.txt')
    expect(names).toContain('20200101T000000000Z.json')
    // The two oldest reports are gone, the newest two remain.
    expect(reportNames).toContain(reportName(new Date(AT + REPORT_RETENTION + 1)))
    expect(reportNames).not.toContain(reportName(new Date(AT)))
  })

  it('shows stored reports through a new store instance', async () => {
    const primary = await newDirectory()
    expect(await new ReportStore(primary).write(report(AT))).toBe(true)
    const listed = await new ReportStore(primary).list()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.at).toBe(new Date(AT).toISOString())
  })

  it('gives a plain repository without an openspec root its own report root', async () => {
    const primary = await newDirectory()
    const store = new ReportStore(primary)
    expect(await store.write(report(AT))).toBe(true)
    const entries = await readdir(reportsDirectory(primary))
    expect(entries).toHaveLength(1)
  })

  it('never shares one report root between two repositories below one openspec parent', async () => {
    const parent = await newDirectory()
    await mkdir(join(parent, 'openspec'), { recursive: true })
    const left = join(parent, 'left')
    const right = join(parent, 'right')
    await mkdir(left)
    await mkdir(right)
    expect(await new ReportStore(left).write(report(AT))).toBe(true)
    expect(await new ReportStore(right).list()).toEqual([])
    expect((await new ReportStore(left).list())[0]?.at).toBe(new Date(AT).toISOString())
  })

  it('writes and prunes nothing when the report directory escapes through a junction', async () => {
    const primary = await newDirectory()
    const outside = await newDirectory()
    const old = reportName(new Date(AT - 86_400_000))
    await writeFile(join(outside, old), '{}', 'utf8')
    await mkdir(join(primary, '.dsh', 'worktrees'), { recursive: true })
    await symlink(
      outside,
      reportsDirectory(primary),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    const store = new ReportStore(primary)
    expect(await store.write(report(AT))).toBe(false)
    expect(store.failure?.message).toContain('outside the primary checkout')
    expect(await store.list()).toEqual([])
    expect((await readdir(outside)).sort()).toEqual([old])
  })

  it('keeps the first report when two writes share a timestamp', async () => {
    const primary = await newDirectory()
    const first = new ReportStore(primary)
    const second = new ReportStore(primary)
    expect(await first.write(report(AT))).toBe(true)
    expect(await second.write(report(AT, 'manual'))).toBe(false)
    expect(second.failure?.message).toContain('could not be written')
    const listed = await new ReportStore(primary).list()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.trigger).toBe('schedule')
  })

  it('exposes a failed write through the store without a report file', async () => {
    const primary = await newDirectory()
    const store = new ReportStore(primary)
    // A file where the reports directory must be makes every write fail.
    await mkdir(join(primary, '.dsh', 'worktrees'), { recursive: true })
    await writeFile(join(primary, '.dsh', 'worktrees', 'reports'), 'not a directory\n', 'utf8')
    expect(await store.write(report(AT))).toBe(false)
    expect(store.failure).toBeDefined()
    expect(await store.list()).toEqual([])
  })
})
