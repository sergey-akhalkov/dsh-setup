import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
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

  it('writes and prunes nothing for a bare repository with no checkout', async () => {
    const primary = await newDirectory()
    const store = new ReportStore(primary, { noCheckout: true })
    expect(await store.write(report(AT))).toBe(false)
    expect(store.failure?.message).toContain('no checkout')
    expect(await store.list()).toEqual([])
    expect(await readdir(primary)).toEqual([])
  })

  it('removes its temporary report after a transient verification failure', async () => {
    const primary = await newDirectory()
    let verifications = 0
    const store = new ReportStore(primary, {
      verify: async () => {
        verifications += 1
        return verifications !== 2
      },
    })
    expect(await store.write(report(AT))).toBe(false)
    expect(store.failure?.message).toContain('identity changed')
    const names = await readdir(reportsDirectory(primary))
    expect(names.filter((name) => name.includes('.tmp'))).toEqual([])
  })

  it('refuses to publish into a reports directory replaced after validation', async () => {
    const primary = await newDirectory()
    const outside = await newDirectory()
    await writeFile(join(outside, 'keep.txt'), 'keep\n', 'utf8')
    // A file with the temporary name at the replacement must survive: the store
    // may not unlink through a directory whose identity was lost.
    const temporaryName = `.${reportName(new Date(AT))}.tmp`
    await writeFile(join(outside, temporaryName), 'outside\n', 'utf8')
    const directory = reportsDirectory(primary)
    const moved = `${directory}.moved`
    const store = new ReportStore(primary, {
      beforeStep: async (step) => {
        if (step !== 'publish') return
        await rename(directory, moved)
        await symlink(outside, directory, process.platform === 'win32' ? 'junction' : 'dir')
      },
    })
    expect(await store.write(report(AT))).toBe(false)
    expect(store.failure?.message).toContain('changed')
    expect((await readdir(outside)).sort()).toEqual([temporaryName, 'keep.txt'])
    expect(await readFile(join(outside, temporaryName), 'utf8')).toBe('outside\n')
  })

  it('refuses to prune after the directory is replaced during verification', async () => {
    const primary = await newDirectory()
    const directory = reportsDirectory(primary)
    for (let index = 0; index < REPORT_RETENTION; index += 1) {
      expect(await new ReportStore(primary).write(report(AT + index))).toBe(true)
    }
    const outside = await newDirectory()
    const outsideFile = reportName(new Date(AT))
    await writeFile(join(outside, outsideFile), 'external\n', 'utf8')
    const moved = `${directory}.moved`
    let verifications = 0
    const store = new ReportStore(primary, {
      verify: async () => {
        verifications += 1
        // First write check, publish check, then the prune check. Replace the
        // directory while the repository verification is in flight.
        if (verifications === 3) {
          await rename(directory, moved)
          await mkdir(directory, { recursive: true })
          await writeFile(join(directory, outsideFile), 'external\n', 'utf8')
        }
        return true
      },
    })
    expect(await store.write(report(AT + REPORT_RETENTION))).toBe(false)
    expect(store.failure?.message).toContain('could not be pruned')
    expect(await readFile(join(directory, outsideFile), 'utf8')).toBe('external\n')
  })

  it('refuses to prune after the reports directory is replaced', async () => {
    const primary = await newDirectory()
    const directory = reportsDirectory(primary)
    for (let index = 0; index < REPORT_RETENTION; index += 1) {
      expect(await new ReportStore(primary).write(report(AT + index))).toBe(true)
    }
    const outside = await newDirectory()
    const outsideFile = reportName(new Date(AT - 86_400_000))
    await writeFile(join(outside, outsideFile), '{}\n', 'utf8')
    const moved = `${directory}.moved`
    let replaced = false
    const store = new ReportStore(primary, {
      beforeStep: async (step) => {
        if (step !== 'prune' || replaced) return
        replaced = true
        await rename(directory, moved)
        await symlink(outside, directory, process.platform === 'win32' ? 'junction' : 'dir')
      },
    })
    expect(await store.write(report(AT + REPORT_RETENTION))).toBe(false)
    expect(store.failure?.message).toContain('could not be pruned')
    expect((await readdir(outside)).sort()).toEqual([outsideFile])
  })

  it('refuses writes when the primary checkout path resolves to another repository', async () => {
    const primary = await newDirectory()
    const store = new ReportStore(primary)
    expect(await store.write(report(AT))).toBe(true)
    const outside = await newDirectory()
    await writeFile(join(outside, 'keep.txt'), 'keep\n', 'utf8')
    const moved = `${primary}-moved`
    temporary.push(moved)
    await rename(primary, moved)
    await symlink(outside, primary, process.platform === 'win32' ? 'junction' : 'dir')
    expect(await store.write(report(AT + 1))).toBe(false)
    expect(store.failure?.message).toContain('outside the primary checkout')
    expect((await readdir(outside)).sort()).toEqual(['keep.txt'])
  })

  it('refuses writes and prunes when the enrolled repository identity changes', async () => {
    const primary = await newDirectory()
    let sameRepository = true
    const store = new ReportStore(primary, { verify: async () => sameRepository })
    expect(await store.write(report(AT))).toBe(true)
    sameRepository = false
    expect(await store.write(report(AT + 1))).toBe(false)
    expect(store.failure?.message).toContain('identity changed')
    expect(await new ReportStore(primary).list()).toHaveLength(1)

    // The per-unlink check refuses pruning as well.
    sameRepository = true
    const pruneStore = new ReportStore(primary, { verify: async () => sameRepository })
    for (let index = 0; index < REPORT_RETENTION; index += 1) {
      expect(await pruneStore.write(report(AT + 10 + index))).toBe(true)
    }
    const before = (await readdir(reportsDirectory(primary))).length
    const flipping = new ReportStore(primary, {
      verify: async () => sameRepository,
      beforeStep: async (step) => {
        if (step === 'prune') sameRepository = false
      },
    })
    expect(await flipping.write(report(AT + 100))).toBe(false)
    expect(flipping.failure?.message).toContain('could not be pruned')
    expect((await readdir(reportsDirectory(primary))).length).toBe(before + 1)
  })

  it('still reads an older report without a base field', async () => {
    const primary = await newDirectory()
    const directory = reportsDirectory(primary)
    await mkdir(directory, { recursive: true })
    const legacy = {
      at: new Date(AT).toISOString(),
      trigger: 'schedule',
      removed: [],
      kept: [],
      failed: [],
    }
    await writeFile(join(directory, reportName(new Date(AT))), JSON.stringify(legacy), 'utf8')
    const listed = await new ReportStore(primary).list()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.base).toBeUndefined()
  })
})
