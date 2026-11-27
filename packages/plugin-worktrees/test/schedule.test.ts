import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_CONFIG, resolveConfig } from '../src/host/config.ts'
import {
  type LocalFields,
  type LocalTime,
  nextOccurrence,
  parseSweepAt,
  type ScheduleClock,
  SweepSchedule,
} from '../src/host/schedule.ts'
import type { SweepTrigger } from '../src/host/sweep.ts'

interface FakeTimer {
  readonly id: number
  readonly at: number
  readonly callback: () => void
}

class FakeClock implements ScheduleClock {
  time: number
  readonly timers: FakeTimer[] = []
  readonly local?: LocalTime
  private nextId = 0

  constructor(time: number, local?: LocalTime) {
    this.time = time
    if (local !== undefined) this.local = local
  }

  now(): number {
    return this.time
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    this.nextId += 1
    const timer: FakeTimer = { id: this.nextId, at: this.time + delayMs, callback }
    this.timers.push(timer)
    return timer.id
  }

  clearTimeout(handle: unknown): void {
    const index = this.timers.findIndex((timer) => timer.id === handle)
    if (index !== -1) this.timers.splice(index, 1)
  }
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve()
}

async function advance(clock: FakeClock, ms: number): Promise<void> {
  const target = clock.time + ms
  for (;;) {
    const due = [...clock.timers]
      .filter((timer) => timer.at <= target)
      .sort((a, b) => a.at - b.at)[0]
    if (due === undefined) break
    clock.clearTimeout(due.id)
    clock.time = due.at
    due.callback()
    await flush()
  }
  clock.time = Math.max(clock.time, target)
}

/** A UTC-field local time; a spring-forward gap day can be simulated explicitly. */
function utcLocal(
  options: { gapDay?: { year: number; month: number; day: number } } = {},
): LocalTime {
  const fields = (ms: number): LocalFields => {
    const date = new Date(ms)
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth(),
      day: date.getUTCDate(),
      hours: date.getUTCHours(),
      minutes: date.getUTCMinutes(),
    }
  }
  return {
    make(year, month, day, hours, minutes) {
      const gap = options.gapDay
      if (
        gap !== undefined &&
        year === gap.year &&
        month === gap.month &&
        day === gap.day &&
        hours === 2
      ) {
        // A spring-forward gap: 02:xx normalizes to 03:xx.
        return Date.UTC(year, month, day, 3, minutes)
      }
      return Date.UTC(year, month, day, hours, minutes)
    },
    fields,
  }
}

/** A fall-back day where 01:xx happens twice; `make` reports the later instant. */
function repeatedLocal(): LocalTime {
  const day = { year: 2026, month: 10, day: 1 }
  const onDay = (date: Date): boolean =>
    date.getUTCFullYear() === day.year &&
    date.getUTCMonth() === day.month &&
    date.getUTCDate() === day.day
  return {
    make(year, month, date, hours, minutes) {
      if (year === day.year && month === day.month && date === day.day && hours === 1) {
        // The platform's later occurrence of the repeated hour.
        return Date.UTC(year, month, date, 2, minutes)
      }
      return Date.UTC(year, month, date, hours, minutes)
    },
    fields(ms) {
      const instant = new Date(ms)
      const hours = instant.getUTCHours()
      // The instant at 02:xx is the second occurrence of 01:xx.
      if (onDay(instant) && hours === 2) {
        return {
          year: day.year,
          month: day.month,
          day: day.day,
          hours: 1,
          minutes: instant.getUTCMinutes(),
        }
      }
      return {
        year: instant.getUTCFullYear(),
        month: instant.getUTCMonth(),
        day: instant.getUTCDate(),
        hours,
        minutes: instant.getUTCMinutes(),
      }
    },
  }
}

/** A 30-minute fall-back: 01:30–01:59 repeats, and `make` reports the later side. */
function repeatedHalfHourLocal(): LocalTime {
  const day = { year: 2026, month: 10, day: 1 }
  const onDay = (date: Date): boolean =>
    date.getUTCFullYear() === day.year &&
    date.getUTCMonth() === day.month &&
    date.getUTCDate() === day.day
  return {
    make(year, month, date, hours, minutes) {
      if (
        year === day.year &&
        month === day.month &&
        date === day.day &&
        hours === 1 &&
        minutes >= 30
      ) {
        // The later occurrence of the repeated half hour: 01:30–01:59 is 02:00–02:29 UTC.
        return Date.UTC(year, month, date, 2, minutes - 30)
      }
      return Date.UTC(year, month, date, hours, minutes)
    },
    fields(ms) {
      const instant = new Date(ms)
      const hours = instant.getUTCHours()
      const minutes = instant.getUTCMinutes()
      if (onDay(instant) && hours === 2 && minutes < 30) {
        return { year: day.year, month: day.month, day: day.day, hours: 1, minutes: minutes + 30 }
      }
      return {
        year: instant.getUTCFullYear(),
        month: instant.getUTCMonth(),
        day: instant.getUTCDate(),
        hours,
        minutes,
      }
    },
  }
}

describe('next occurrence', () => {
  it('crosses the local day boundary', () => {
    const now = new Date(2026, 10, 26, 5, 0, 0).getTime()
    const next = nextOccurrence('04:00', now)
    expect(next).toBe(new Date(2026, 10, 27, 4, 0, 0).getTime())
  })

  it('moves a nonexistent local time to the first valid minute after it', () => {
    const local = utcLocal({ gapDay: { year: 2026, month: 2, day: 8 } })
    const now = Date.UTC(2026, 2, 7, 5, 0)
    const next = nextOccurrence('02:30', now, local)
    expect(next).toBe(Date.UTC(2026, 2, 8, 3, 0))
  })

  it('uses the first occurrence of a repeated local time', () => {
    const local = repeatedLocal()
    const now = Date.UTC(2026, 10, 1, 0, 10)
    const next = nextOccurrence('01:30', now, local)
    // The later occurrence is 02:30; the first is 01:30.
    expect(next).toBe(Date.UTC(2026, 10, 1, 1, 30))
  })

  it('uses the first occurrence when the rollback is only 30 minutes', () => {
    const local = repeatedHalfHourLocal()
    const now = Date.UTC(2026, 10, 1, 0, 10)
    // The clock constructor reports 02:15Z; the first 01:45 is 01:45Z.
    expect(nextOccurrence('01:45', now, local)).toBe(Date.UTC(2026, 10, 1, 1, 45))
  })

  it('rejects an invalid sweep time', () => {
    expect(() => parseSweepAt('25:00')).toThrow()
    expect(() => parseSweepAt('4:00')).toThrow()
    expect(parseSweepAt('04:05')).toEqual({ hours: 4, minutes: 5 })
  })
})

describe('sweep schedule', () => {
  it('runs the catch-up once and then the daily sweep', async () => {
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0), utcLocal())
    const run = vi.fn(async (_trigger: SweepTrigger) => 'ran')
    const schedule = new SweepSchedule({ sweepAt: '04:00', clock, run, catchUpDelayMs: 1_000 })
    schedule.start()
    schedule.start()
    await advance(clock, 1_000)
    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith('startup')
    expect(schedule.next).toBe(Date.UTC(2026, 10, 26, 4, 0))
    await advance(clock, 4 * 60 * 60 * 1_000)
    expect(run).toHaveBeenCalledTimes(2)
    expect(run).toHaveBeenLastCalledWith('schedule')
    // After the daily sweep the next occurrence is the following day.
    expect(schedule.next).toBe(Date.UTC(2026, 10, 27, 4, 0))
    schedule.dispose()
  })

  it('re-arms after a trigger refused as already running', async () => {
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0), utcLocal())
    const run = vi.fn(async (_trigger: SweepTrigger) => 'already-running')
    const schedule = new SweepSchedule({
      sweepAt: '04:00',
      clock,
      run,
      catchUpDelayMs: 1_000,
    })
    schedule.start()
    await advance(clock, 4 * 60 * 60 * 1_000)
    expect(run).toHaveBeenCalledTimes(2)
    expect(schedule.next).toBe(Date.UTC(2026, 10, 27, 4, 0))
    schedule.dispose()
  })

  it('keeps a target sweeping after its last agent ends', async () => {
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0), utcLocal())
    const run = vi.fn(async (_trigger: SweepTrigger) => 'ran')
    const schedule = new SweepSchedule({ sweepAt: '04:00', clock, run, catchUpDelayMs: 1_000 })
    schedule.start()
    await advance(clock, 1_000)
    // The host keeps the schedule; nothing about agent state stops it.
    await advance(clock, 2 * 24 * 60 * 60 * 1_000)
    expect(run.mock.calls.map((call) => call[0])).toEqual(['startup', 'schedule', 'schedule'])
    schedule.dispose()
  })

  it('recomputes the next occurrence from the new clock after a delayed sweep', async () => {
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0), utcLocal())
    const run = vi.fn(async (_trigger: SweepTrigger) => {
      clock.time += 60_000
      return 'ran'
    })
    const schedule = new SweepSchedule({ sweepAt: '04:00', clock, run, catchUpDelayMs: 1_000 })
    schedule.start()
    await advance(clock, 4 * 60 * 60 * 1_000)
    expect(schedule.next).toBe(Date.UTC(2026, 10, 27, 4, 0))
    schedule.dispose()
  })

  it('pauses without repeating the catch-up and resumes the daily timer', async () => {
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0), utcLocal())
    const run = vi.fn(async (_trigger: SweepTrigger) => 'ran')
    const schedule = new SweepSchedule({ sweepAt: '04:00', clock, run, catchUpDelayMs: 1_000 })
    schedule.start()
    await advance(clock, 1_000)
    expect(run).toHaveBeenCalledTimes(1)
    schedule.pause()
    expect(clock.timers).toEqual([])
    schedule.resume()
    await advance(clock, 4 * 60 * 60 * 1_000)
    expect(run).toHaveBeenCalledTimes(2)
    expect(run).toHaveBeenLastCalledWith('schedule')
    schedule.dispose()
  })

  it('keeps the startup catch-up pending while a manual sweep owns the repository', async () => {
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0), utcLocal())
    let busy = true
    const run = vi.fn(async (_trigger: SweepTrigger) =>
      busy ? { status: 'already-running' } : { status: 'ran' },
    )
    const schedule = new SweepSchedule({ sweepAt: '04:00', clock, run, catchUpDelayMs: 1_000 })
    schedule.start()
    await advance(clock, 1_000)
    // The guard refused the startup: no daily timer and the catch-up stays armed.
    expect(run).toHaveBeenCalledTimes(1)
    expect(schedule.next).toBeUndefined()
    expect(clock.timers).toHaveLength(1)
    busy = false
    await advance(clock, 1_000)
    expect(run.mock.calls.map((call) => call[0])).toEqual(['startup', 'startup'])
    expect(schedule.next).toBe(Date.UTC(2026, 10, 26, 4, 0))
    schedule.dispose()
  })

  it('re-arms the catch-up if paused before it ran', async () => {
    const clock = new FakeClock(Date.UTC(2026, 10, 26, 0, 0), utcLocal())
    const run = vi.fn(async (_trigger: SweepTrigger) => 'ran')
    const schedule = new SweepSchedule({ sweepAt: '04:00', clock, run, catchUpDelayMs: 1_000 })
    schedule.start()
    schedule.pause()
    schedule.resume()
    await advance(clock, 1_000)
    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith('startup')
    schedule.dispose()
  })
})

describe('config schema', () => {
  it('accepts the defaults', () => {
    expect(resolveConfig(DEFAULT_CONFIG)).toEqual(DEFAULT_CONFIG)
    expect(resolveConfig({})).toEqual(DEFAULT_CONFIG)
  })

  it('exposes the projected schema from the published Host entry', () => {
    // The entry's Config Standard Schema is exercised in host-index.test.ts.
    expect(resolveConfig(DEFAULT_CONFIG)).toEqual(DEFAULT_CONFIG)
    expect(() => resolveConfig({ autoRemove: 'sometimes' })).toThrow(/autoRemove/)
  })

  it('rejects an unknown autoRemove value', () => {
    expect(() => resolveConfig({ autoRemove: 'sometimes' })).toThrow(/autoRemove/)
  })

  it('rejects an invalid sweepAt and negative windows', () => {
    expect(() => resolveConfig({ sweepAt: '04:60' })).toThrow(/sweepAt/)
    expect(() => resolveConfig({ staleDays: -1 })).toThrow(/staleDays/)
    expect(() => resolveConfig({ minIdleMinutes: -2 })).toThrow(/minIdleMinutes/)
  })
})
