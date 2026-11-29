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

function storeFor(root: string, repositoryId = 'repo-a', verify?: () => Promise<boolean>) {
  return new ReportStore('/repo/primary', {
    root,
    repositoryId,
    ...(verify === undefined ? {} : { verify }),
  })
}

function storeDirectory(root: string, repositoryId = 'repo-a'): string {
  return join(root, repositoryId)
}

describe('machine-local report store', () => {
  it('writes the report shape outside the checkout with a Windows-safe name', async () => {
    const root = await newDirectory()
    const store = storeFor(root)
    expect(await store.write(report(AT))).toBe(true)
    const name = reportName(new Date(AT))
    expect(name).toMatch(/^\d{8}T\d{6}\d{3}Z\.json$/u)
    expect(name).not.toContain(':')
    const raw = JSON.parse(await readFile(join(storeDirectory(root), name), 'utf8')) as SweepReport
    expect(raw.at).toBe(new Date(AT).toISOString())
    expect(raw.trigger).toBe('schedule')
    expect(raw.base).toBe('main')
    expect(raw.removed[0]?.status).toBe('merged')
    expect(raw.kept[0]?.reason).toContain('primary')
    expect(raw.failed).toEqual([])
  })

  it('retains the last 14 recognized reports and leaves other entries alone', async () => {
    const root = await newDirectory()
    const directory = storeDirectory(root)
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'notes.txt'), 'keep\n', 'utf8')
    await mkdir(join(directory, '20200101T000000000Z.json'))
    const store = storeFor(root)
    for (let index = 0; index < REPORT_RETENTION + 2; index += 1) {
      expect(await store.write(report(AT + index))).toBe(true)
    }
    const entries = await readdir(directory, { withFileTypes: true })
    const names = entries.map((entry) => entry.name)
    const reportNames = entries
      .filter((entry) => entry.isFile() && /^\d{8}T\d{6}\d{3}Z\.json$/u.test(entry.name))
      .map((entry) => entry.name)
    expect(reportNames).toHaveLength(REPORT_RETENTION)
    expect(names).toContain('notes.txt')
    expect(names).toContain('20200101T000000000Z.json')
    expect(reportNames).toContain(reportName(new Date(AT + REPORT_RETENTION + 1)))
    expect(reportNames).not.toContain(reportName(new Date(AT)))
  })

  it('shows stored reports through a new store instance', async () => {
    const root = await newDirectory()
    expect(await storeFor(root).write(report(AT))).toBe(true)
    const listed = await storeFor(root).list()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.at).toBe(new Date(AT).toISOString())
  })

  it('never shares one store between two repository ids', async () => {
    const root = await newDirectory()
    expect(await storeFor(root, 'repo-a').write(report(AT))).toBe(true)
    expect(await storeFor(root, 'repo-b').list()).toEqual([])
    expect((await storeFor(root, 'repo-a').list())[0]?.at).toBe(new Date(AT).toISOString())
  })

  it('writes nothing and surfaces the failure when the identity is unavailable', async () => {
    const root = await newDirectory()
    const store = new ReportStore('/repo/primary', { root, unavailable: true })
    expect(await store.write(report(AT))).toBe(false)
    expect(store.failure?.message).toContain('identity could not be established')
    expect(await store.list()).toEqual([])
  })

  it('exposes a failed write through the store without a report file', async () => {
    const root = await newDirectory()
    // A regular file where the per-repository directory must be makes the write fail.
    await writeFile(join(root, 'repo-a'), 'not a directory\n', 'utf8')
    const store = storeFor(root)
    expect(await store.write(report(AT))).toBe(false)
    expect(store.failure).toBeDefined()
    expect(await store.list()).toEqual([])
  })

  it('refuses a replacement repository identity', async () => {
    const root = await newDirectory()
    let sameRepository = true
    const store = storeFor(root, 'repo-a', async () => sameRepository)
    expect(await store.write(report(AT))).toBe(true)
    sameRepository = false
    expect(await store.write(report(AT + 1))).toBe(false)
    expect(store.failure?.message).toContain('identity changed')
    expect(await storeFor(root).list()).toHaveLength(1)
  })

  it('reads legacy checkout-local reports without moving or pruning them', async () => {
    const primary = await newDirectory()
    const legacy = join(primary, '.dsh', 'worktrees', 'reports')
    await mkdir(legacy, { recursive: true })
    const name = reportName(new Date(AT))
    await writeFile(join(legacy, name), JSON.stringify(report(AT)), 'utf8')
    const listed = await new ReportStore(primary, {
      root: await newDirectory(),
      repositoryId: 'repo-a',
    }).list()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.trigger).toBe('schedule')
    expect(await readdir(legacy)).toEqual([name])
  })

  it('refuses a store inside a linked checkout', async () => {
    const primary = await newDirectory()
    const linked = await newDirectory()
    const store = new ReportStore(primary, {
      root: linked,
      repositoryId: 'repo-a',
      checkouts: [primary, linked],
    })
    expect(await store.write(report(AT))).toBe(false)
    expect(store.failure?.message).toContain('inside a checkout')
  })

  it('refuses a checkout child whose name begins with two dots', async () => {
    const primary = await newDirectory()
    const store = new ReportStore(primary, {
      root: join(primary, '..state'),
      repositoryId: 'repo-a',
      checkouts: [primary],
    })
    expect(await store.write(report(AT))).toBe(false)
    expect(store.failure?.message).toContain('inside a checkout')
  })

  it('refuses two repository ids that resolve to one physical store', async ({ skip }) => {
    const root = await newDirectory()
    await mkdir(join(root, 'repo-b'), { recursive: true })
    try {
      await symlink(
        join(root, 'repo-b'),
        join(root, 'repo-a'),
        process.platform === 'win32' ? 'junction' : 'dir',
      )
    } catch {
      skip()
      return
    }
    const store = storeFor(root, 'repo-a')
    expect(await store.write(report(AT))).toBe(false)
    expect(store.failure?.message).toContain('redirected')
  })

  it('keeps machine-local history when the legacy path is unusable', async () => {
    const primary = await newDirectory()
    const root = await newDirectory()
    await mkdir(join(primary, '.dsh', 'worktrees'), { recursive: true })
    await writeFile(join(primary, '.dsh', 'worktrees', 'reports'), 'not a directory\n', 'utf8')
    const store = new ReportStore(primary, { root, repositoryId: 'repo-a' })
    expect(await store.write(report(AT))).toBe(true)
    const listed = await store.list()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.at).toBe(new Date(AT).toISOString())
  })

  it('discards history when the repository identity changes during the read', async () => {
    const primary = await newDirectory()
    const root = await newDirectory()
    let same = true
    const store = new ReportStore(primary, {
      root,
      repositoryId: 'repo-a',
      verify: async () => same,
    })
    expect(await store.write(report(AT))).toBe(true)
    same = false
    expect(await store.list()).toEqual([])
    // A read diagnostic never replaces the write-failure record.
    expect(store.failure).toBeUndefined()
    expect(store.readFailure?.message).toContain('identity changed')
  })

  it('refuses a store root inside a checkout', async () => {
    const primary = await newDirectory()
    const store = new ReportStore(primary, {
      root: join(primary, 'state'),
      repositoryId: 'repo-a',
    })
    expect(await store.write(report(AT))).toBe(false)
    expect(store.failure?.message).toContain('inside a checkout')
    expect(await store.list()).toEqual([])
  })

  it('refuses a per-repository junction into the checkout', async ({ skip }) => {
    const primary = await newDirectory()
    const root = await newDirectory()
    const inside = join(primary, 'reports')
    await mkdir(inside, { recursive: true })
    try {
      await symlink(inside, join(root, 'repo-a'), process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      skip()
      return
    }
    const store = new ReportStore(primary, {
      root,
      repositoryId: 'repo-a',
      checkouts: [primary],
    })
    expect(await store.write(report(AT))).toBe(false)
    expect(store.failure?.message).toContain('inside a checkout')
    expect(await readdir(inside)).toEqual([])
  })

  it('refuses a same-timestamp second report without overwriting the first', async () => {
    const root = await newDirectory()
    const first = storeFor(root)
    const second = storeFor(root)
    expect(await first.write(report(AT, 'startup'))).toBe(true)
    expect(await second.write(report(AT, 'manual'))).toBe(false)
    const raw = JSON.parse(
      await readFile(join(storeDirectory(root), reportName(new Date(AT))), 'utf8'),
    ) as SweepReport
    expect(raw.trigger).toBe('startup')
  })

  it('cleans its temporary report after a verification failure', async () => {
    const root = await newDirectory()
    let verifications = 0
    const store = storeFor(root, 'repo-a', async () => {
      verifications += 1
      return verifications !== 2
    })
    expect(await store.write(report(AT))).toBe(false)
    expect(store.failure?.message).toContain('identity changed')
    const names = await readdir(storeDirectory(root))
    expect(names.filter((name) => name.includes('.tmp'))).toEqual([])
  })

  it('keeps the stored write failure when a later history read fails', async () => {
    const root = await newDirectory()
    let same = true
    const store = storeFor(root, 'repo-a', async () => same)
    same = false
    expect(await store.write(report(AT))).toBe(false)
    const written = store.failure
    expect(written?.message).toContain('identity changed')
    expect(await store.list()).toEqual([])
    expect(store.failure).toBe(written)
    expect(store.readFailure).toBeDefined()
  })

  it('lets the first identity check succeed and discards legacy records on a later mismatch', async () => {
    const primary = await newDirectory()
    const root = await newDirectory()
    const legacy = join(primary, '.dsh', 'worktrees', 'reports')
    await mkdir(legacy, { recursive: true })
    await writeFile(
      join(legacy, reportName(new Date(AT))),
      JSON.stringify(report(AT, 'legacy')),
      'utf8',
    )
    const directory = storeDirectory(root)
    await mkdir(directory, { recursive: true })
    const current = report(AT + 1, 'startup')
    await writeFile(join(directory, reportName(new Date(AT + 1))), JSON.stringify(current), 'utf8')
    let checks = 0
    const store = new ReportStore(primary, {
      root,
      repositoryId: 'repo-a',
      verify: async () => {
        checks += 1
        return checks < 3
      },
    })
    const listed = await store.list()
    // The machine-local report stays; the legacy record is discarded.
    expect(listed).toHaveLength(1)
    expect(listed[0]?.trigger).toBe('startup')
    expect(store.readFailure?.message).toContain('legacy')
  })

  it('refuses a checkout registered around the store after enrolment', async () => {
    const checkout = await newDirectory()
    const root = join(checkout, 'state-reports')
    const store = new ReportStore(checkout, {
      root,
      repositoryId: 'repo-a',
      refreshCheckouts: async () => [checkout],
    })
    expect(await store.write(report(AT))).toBe(false)
    expect(store.failure?.message).toContain('inside a checkout')
  })

  it('refuses disk access when the checkout boundaries cannot be refreshed', async () => {
    const root = await newDirectory()
    const store = new ReportStore('/repo/primary', {
      root,
      repositoryId: 'repo-a',
      refreshCheckouts: async () => {
        throw new Error('the checkout listing failed')
      },
    })
    expect(await store.write(report(AT))).toBe(false)
    expect(store.failure?.message).toContain('boundaries could not be verified')
    expect(await store.list()).toEqual([])
  })

  it('publishes a first report beneath a host-state junction', async ({ skip }) => {
    const real = await newDirectory()
    const link = await newDirectory()
    const linked = join(link, 'state')
    try {
      await symlink(real, linked, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      skip()
      return
    }
    const store = new ReportStore('/repo/primary', {
      root: join(linked, 'worktree-reports'),
      repositoryId: 'repo-a',
    })
    expect(await store.write(report(AT))).toBe(true)
    expect(await store.list()).toHaveLength(1)
  })

  it('refuses a legacy report directory that resolves outside the primary', async ({ skip }) => {
    const primary = await newDirectory()
    const sibling = await newDirectory()
    const legacy = join(primary, '.dsh', 'worktrees', 'reports')
    await mkdir(join(primary, '.dsh', 'worktrees'), { recursive: true })
    await mkdir(join(sibling, '.dsh', 'worktrees', 'reports'), { recursive: true })
    await writeFile(
      join(sibling, '.dsh', 'worktrees', 'reports', reportName(new Date(AT))),
      JSON.stringify(report(AT)),
      'utf8',
    )
    try {
      await symlink(
        join(sibling, '.dsh', 'worktrees', 'reports'),
        legacy,
        process.platform === 'win32' ? 'junction' : 'dir',
      )
    } catch {
      skip()
      return
    }
    const listed = await new ReportStore(primary, {
      root: await newDirectory(),
      repositoryId: 'repo-a',
    }).list()
    expect(listed).toEqual([])
  })
})
