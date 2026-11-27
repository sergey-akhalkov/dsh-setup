import type { SweepTrigger } from './sweep.js'

/**
 * The daily schedule. It is a calendar schedule, not a 24-hour interval: after
 * every sweep the next local wall-clock occurrence of `sweepAt` is recomputed,
 * so a daylight-saving change cannot move the sweep off the configured time. A
 * nonexistent local time moves to the first valid local minute after it that
 * day; a repeated local time uses its first occurrence.
 */

/** Local calendar fields of one instant. */
export interface LocalFields {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly hours: number
  readonly minutes: number
}

/** Injectable local-time primitives so DST cases are deterministic in tests. */
export interface LocalTime {
  /** Construct a local wall-clock instant; a nonexistent time normalizes. */
  readonly make: (
    year: number,
    month0: number,
    day: number,
    hours: number,
    minutes: number,
  ) => number
  /** Read the local calendar fields of an instant. */
  readonly fields: (ms: number) => LocalFields
}

const systemLocal: LocalTime = {
  make: (year, month0, day, hours, minutes) =>
    new Date(year, month0, day, hours, minutes, 0, 0).getTime(),
  fields: (ms) => {
    const date = new Date(ms)
    return {
      year: date.getFullYear(),
      month: date.getMonth(),
      day: date.getDate(),
      hours: date.getHours(),
      minutes: date.getMinutes(),
    }
  },
}

const SWEEP_AT = /^([01]\d|2[0-3]):([0-5]\d)$/u

/** Parse `HH:MM` into minutes after midnight. */
export function parseSweepAt(value: string): { hours: number; minutes: number } {
  const match = SWEEP_AT.exec(value)
  if (match === null) throw new Error(`sweepAt must be HH:MM, got "${value}"`)
  return { hours: Number(match[1]), minutes: Number(match[2]) }
}

function sameDay(left: LocalFields, right: LocalFields): boolean {
  return left.year === right.year && left.month === right.month && left.day === right.day
}

function sameFields(left: LocalFields, right: LocalFields): boolean {
  return sameDay(left, right) && left.hours === right.hours && left.minutes === right.minutes
}

/** Whether the runner refused because another sweep already owns the workspace. */
function refused(outcome: unknown): boolean {
  return (
    typeof outcome === 'object' &&
    outcome !== null &&
    (outcome as { readonly status?: unknown }).status === 'already-running'
  )
}

/** The bounded backward scan for the first side of a repeated local time. */
const REPEAT_SCAN_MINUTES = 12 * 60

/**
 * Prefer the earliest instant that shows the candidate's local wall-clock time.
 * A fall-back repeats the calendar fields at an earlier instant whose distance
 * is the actual offset change (30, 60, or any other number of minutes), so scan
 * backward instead of assuming one hour. The window stays below 24 hours so a
 * previous day's identical fields can never be selected.
 */
function firstOccurrence(candidate: number, local: LocalTime): number {
  const wanted = local.fields(candidate)
  let earliest = candidate
  for (let minutes = 1; minutes <= REPEAT_SCAN_MINUTES; minutes += 1) {
    const earlier = candidate - minutes * 60_000
    if (sameFields(local.fields(earlier), wanted)) earliest = earlier
  }
  return earliest
}

/** The first valid local minute at or after `hours:minutes` on one local day. */
function firstValidMinute(
  day: LocalFields,
  hours: number,
  minutes: number,
  local: LocalTime,
): number | undefined {
  for (let total = hours * 60 + minutes; total < 24 * 60; total += 1) {
    const candidateHours = Math.floor(total / 60)
    const candidateMinutes = total % 60
    const candidate = local.make(day.year, day.month, day.day, candidateHours, candidateMinutes)
    const fields = local.fields(candidate)
    if (
      sameDay(fields, day) &&
      fields.hours === candidateHours &&
      fields.minutes === candidateMinutes
    ) {
      return firstOccurrence(candidate, local)
    }
  }
  return undefined
}

/**
 * The next local calendar occurrence of `sweepAt` strictly after `nowMs`.
 * `local` is injectable; production uses the host timezone.
 */
export function nextOccurrence(
  sweepAt: string,
  nowMs: number,
  local: LocalTime = systemLocal,
): number {
  const { hours, minutes } = parseSweepAt(sweepAt)
  const now = local.fields(nowMs)
  for (let offset = 0; offset <= 2; offset += 1) {
    // Noon is never skipped by a daylight-saving transition, so it is a safe
    // reference for the calendar date.
    const reference = local.make(now.year, now.month, now.day + offset, 12, 0)
    const day = local.fields(reference)
    const candidate = firstValidMinute(day, hours, minutes, local)
    if (candidate !== undefined && candidate > nowMs) return candidate
  }
  return nowMs + 86_400_000
}

/** The timer seam the schedule uses; fake clocks implement the same shape. */
export interface ScheduleClock {
  now(): number
  setTimeout(callback: () => void, delayMs: number): unknown
  clearTimeout(handle: unknown): void
  readonly local?: LocalTime
}

/** What the schedule runs. A refusal such as "already running" is not an error. */
export interface ScheduleOptions {
  readonly sweepAt: string
  readonly run: (trigger: SweepTrigger) => Promise<unknown>
  readonly clock: ScheduleClock
  /** How long after a workspace becomes a target the catch-up sweep runs. */
  readonly catchUpDelayMs?: number
  readonly onError?: (error: unknown) => void
}

const DEFAULT_CATCH_UP_DELAY_MS = 10_000

/** One workspace's catch-up and daily sweep. */
export class SweepSchedule {
  private readonly options: ScheduleOptions
  private readonly catchUpDelayMs: number
  private started = false
  private disposed = false
  private paused = false
  private caughtUp = false
  private firing = false
  private armed: unknown
  private nextAt: number | undefined

  constructor(options: ScheduleOptions) {
    this.options = options
    this.catchUpDelayMs = options.catchUpDelayMs ?? DEFAULT_CATCH_UP_DELAY_MS
  }

  /** The next scheduled instant, when a daily timer is armed. */
  get next(): number | undefined {
    return this.nextAt
  }

  /** Arm the one-time catch-up; the daily timer is armed after it settles. */
  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    this.armCatchUp()
  }

  private armCatchUp(): void {
    if (this.disposed || this.paused) return
    this.armed = this.options.clock.setTimeout(() => {
      void this.fire('startup')
    }, this.catchUpDelayMs)
  }

  /** Stop the timer without losing whether the catch-up already ran. */
  pause(): void {
    this.paused = true
    if (this.armed !== undefined) {
      this.options.clock.clearTimeout(this.armed)
      this.armed = undefined
    }
  }

  /** Resume after `pause`, keeping the catch-up state and re-arming only once. */
  resume(): void {
    if (this.disposed) return
    this.paused = false
    if (!this.started) {
      this.start()
      return
    }
    if (this.firing || this.armed !== undefined) return
    if (this.caughtUp) this.armNext()
    else this.armCatchUp()
  }

  /** Stop the schedule and drop any armed timer. */
  dispose(): void {
    this.disposed = true
    if (this.armed !== undefined) {
      this.options.clock.clearTimeout(this.armed)
      this.armed = undefined
    }
  }

  /**
   * Replace the armed timer with a freshly computed next occurrence. Called
   * after a manual sweep so a timezone change cannot leave the old time armed.
   */
  rearm(): void {
    // The catch-up owns the first timer, and only the completion path owns the
    // next daily one; a refused or concurrent manual trigger changes nothing.
    if (this.disposed || !this.started || !this.caughtUp || this.firing) return
    if (this.armed !== undefined) {
      this.options.clock.clearTimeout(this.armed)
      this.armed = undefined
    }
    this.armNext()
  }

  private async fire(trigger: SweepTrigger): Promise<void> {
    this.armed = undefined
    if (this.disposed || this.paused) return
    this.firing = true
    let outcome: unknown
    try {
      outcome = await this.options.run(trigger)
    } catch (error) {
      this.options.onError?.(error)
    } finally {
      this.firing = false
    }
    if (this.disposed) return
    if (trigger === 'startup' && refused(outcome)) {
      // A manual sweep owned the repository. Keep the catch-up pending and let
      // the next attempt run it once the in-flight guard releases.
      this.armCatchUp()
      return
    }
    this.caughtUp = true
    this.armNext()
  }

  private armNext(): void {
    if (this.disposed || this.paused) return
    const now = this.options.clock.now()
    const next = nextOccurrence(this.options.sweepAt, now, this.options.clock.local ?? systemLocal)
    this.nextAt = next
    this.armed = this.options.clock.setTimeout(
      () => {
        void this.fire('schedule')
      },
      Math.max(0, next - now),
    )
  }
}
