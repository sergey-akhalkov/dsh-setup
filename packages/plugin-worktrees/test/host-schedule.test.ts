import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { readRepository, removeCheckout, resolveRepositoryIdentity } from '../src/host/git.ts'
import { createWorktreeHost } from '../src/host/index.ts'
import type { SweepReport } from '../src/host/report.ts'
import type { ScheduleClock } from '../src/host/schedule.ts'

/**
 * Host-level retention and scheduled execution with a fake clock: a workspace
 * discovered once keeps its target and its schedule for the Host lifetime, and
 * its catch-up and daily sweeps run without any route call.
 */

const temporary: string[] = []

afterAll(async () => {
  await Promise.all(
    temporary.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }),
  )
})

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

interface Timer {
  readonly id: number
  readonly at: number
  readonly callback: () => void
}

class FakeClock implements ScheduleClock {
  time: number
  readonly timers: Timer[] = []
  private nextId = 0

  constructor(time: number) {
    this.time = time
  }

  now(): number {
    return this.time
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    this.nextId += 1
    const timer: Timer = { id: this.nextId, at: this.time + delayMs, callback }
    this.timers.push(timer)
    return timer.id
  }

  clearTimeout(handle: unknown): void {
    const index = this.timers.findIndex((timer) => timer.id === handle)
    if (index !== -1) this.timers.splice(index, 1)
  }

  async advance(ms: number): Promise<void> {
    const target = this.time + ms
    for (;;) {
      const due = [...this.timers]
        .filter((timer) => timer.at <= target)
        .sort((left, right) => left.at - right.at)[0]
      if (due === undefined) break
      this.clearTimeout(due.id)
      this.time = due.at
      due.callback()
      await flush()
    }
    this.time = Math.max(this.time, target)
  }
}

async function flush(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve()
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('the scheduled sweep did not settle')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

async function newRepository(): Promise<string> {
  const container = await mkdtemp(join(tmpdir(), 'worktrees-host-schedule-'))
  temporary.push(container)
  const root = join(container, 'repo')
  await mkdir(root, { recursive: true })
  git(root, ['init', '-q', '-b', 'main'])
  git(root, ['config', 'user.email', 'test@example.invalid'])
  git(root, ['config', 'user.name', 'worktree schedule'])
  execFileSync('git', ['commit', '-qm', 'fixture', '--allow-empty'], {
    cwd: root,
    stdio: 'ignore',
  })
  const lane = join(container, 'lane-one')
  git(root, ['worktree', 'add', '-q', '-b', 'lane-one', lane])
  return root
}

async function reports(root: string): Promise<SweepReport[]> {
  try {
    const { readdir, readFile } = await import('node:fs/promises')
    const stateRoot = join(root, '..', basename(root) + '-reports')
    const parsed: SweepReport[] = []
    for (const entry of await readdir(stateRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const directory = join(stateRoot, entry.name)
      for (const name of (await readdir(directory)).sort()) {
        parsed.push(JSON.parse(await readFile(join(directory, name), 'utf8')) as SweepReport)
      }
    }
    return parsed.sort((left, right) => left.at.localeCompare(right.at))
  } catch {
    return []
  }
}

describe('host schedule retention', () => {
  it('sweeps on the clock for a discovered target and keeps it afterwards', {
    timeout: 180_000,
  }, async () => {
    const root = await newRepository()
    // Start well after the fixture was created so the fake policy clock sees a
    // settled checkout, not a future creation time.
    const base = new Date(Date.now() + 5 * 60_000)
    base.setSeconds(0, 0)
    const sweep = new Date(base.getTime() + 2 * 60_000)
    const sweepAt = `${String(sweep.getHours()).padStart(2, '0')}:${String(sweep.getMinutes()).padStart(2, '0')}`
    const clock = new FakeClock(base.getTime())
    const host = createWorktreeHost({
      config: { staleDays: 7, sweepAt, autoRemove: 'managed', minIdleMinutes: 0 },
      now: () => clock.now(),
      clock,
      catchUpDelayMs: 1_000,
      workspaceOf: (sessionId) => (sessionId === 's1' ? root : undefined),
      readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
      readRepository: (workspace) => readRepository(workspace),
      liveAgentCount: async () => 0,
      liveAgentCountNow: () => 0,
      remove: (primary, path, force, signal) => removeCheckout(primary, path, force, {}, signal),
      reportRoot: join(root, '..', basename(root) + '-reports'),
      startSchedules: true,
    })
    try {
      // No identification, no target, no sweep.
      expect(host.targetCount()).toBe(0)
      await clock.advance(10_000)
      expect(await reports(root)).toEqual([])

      await host.identify(root)
      expect(host.targetCount()).toBe(1)
      expect(host.scheduleCount()).toBe(1)

      // The discovery catch-up runs without a route call.
      await clock.advance(1_000)
      await waitFor(async () => (await reports(root)).length >= 1, 60_000)
      const startup = (await reports(root)).find((entry) => entry.trigger === 'startup')
      if (startup === undefined) throw new Error('no startup report')
      expect(startup.trigger).toBe('startup')
      expect(startup.removed.map((row) => row.path)).toHaveLength(1)
      // Let the completed catch-up arm the daily timer before advancing.
      await new Promise((resolve) => setTimeout(resolve, 3000))

      // The retained target runs the daily sweep at the next occurrence.
      await clock.advance(2 * 60 * 1000)
      await waitFor(async () => (await reports(root)).length >= 2, 60_000)
      const allReports = await reports(root)
      const scheduled = allReports.find((entry) => entry.trigger === 'schedule')
      if (scheduled === undefined) throw new Error('no scheduled report')
      expect(scheduled.trigger).toBe('schedule')
      expect(host.targetCount()).toBe(1)
      expect(host.scheduleCount()).toBe(1)
    } finally {
      host.dispose()
    }
  })

  it('retries a retained schedule after a transient identity failure', {
    timeout: 120_000,
  }, async () => {
    const root = await newRepository()
    const clock = new FakeClock(Date.now())
    let broken = false
    const host = createWorktreeHost({
      config: { staleDays: 7, sweepAt: '04:00', autoRemove: 'managed', minIdleMinutes: 0 },
      now: () => clock.now(),
      clock,
      catchUpDelayMs: 1_000,
      workspaceOf: (sessionId) => (sessionId === 's1' ? root : undefined),
      readIdentity: async (workspace) => {
        if (broken) throw new Error('transient identity failure')
        return resolveRepositoryIdentity(workspace)
      },
      readRepository: (workspace) => readRepository(workspace),
      liveAgentCount: async () => 0,
      liveAgentCountNow: () => 0,
      remove: (primary, path, force, signal) => removeCheckout(primary, path, force, {}, signal),
      reportRoot: join(root, '..', basename(root) + '-reports'),
      startSchedules: true,
    })
    try {
      await host.identify(root)
      expect(host.scheduleCount()).toBe(1)
      host.pause()
      broken = true
      await host.resume()
      // The failed verification must leave a retry armed, not a dead target.
      expect(clock.timers).toHaveLength(1)
      expect((clock.timers[0]?.at ?? 0) - clock.time).toBe(60_000)
      broken = false
      await clock.advance(60_000)
      await waitFor(() => clock.timers.length === 1)
      expect(host.scheduleCount()).toBe(1)
    } finally {
      host.dispose()
    }
  })
})
