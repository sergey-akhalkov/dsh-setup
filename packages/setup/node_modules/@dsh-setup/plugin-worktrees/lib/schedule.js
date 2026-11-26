const systemLocal = {
    make: (year, month0, day, hours, minutes) => new Date(year, month0, day, hours, minutes, 0, 0).getTime(),
    fields: (ms) => {
        const date = new Date(ms);
        return {
            year: date.getFullYear(),
            month: date.getMonth(),
            day: date.getDate(),
            hours: date.getHours(),
            minutes: date.getMinutes(),
        };
    },
};
const SWEEP_AT = /^([01]\d|2[0-3]):([0-5]\d)$/u;
/** Parse `HH:MM` into minutes after midnight. */
export function parseSweepAt(value) {
    const match = SWEEP_AT.exec(value);
    if (match === null)
        throw new Error(`sweepAt must be HH:MM, got "${value}"`);
    return { hours: Number(match[1]), minutes: Number(match[2]) };
}
function sameDay(left, right) {
    return left.year === right.year && left.month === right.month && left.day === right.day;
}
function sameFields(left, right) {
    return sameDay(left, right) && left.hours === right.hours && left.minutes === right.minutes;
}
/**
 * Prefer the earlier of two instants that share one local wall-clock time.
 * shortcut: only a one-hour repeated local time is corrected; a 30-minute
 * repeat (Lord Howe) keeps the platform's choice.
 */
function firstOccurrence(candidate, local) {
    const earlier = candidate - 3_600_000;
    return sameFields(local.fields(earlier), local.fields(candidate)) ? earlier : candidate;
}
/** The first valid local minute at or after `hours:minutes` on one local day. */
function firstValidMinute(day, hours, minutes, local) {
    for (let total = hours * 60 + minutes; total < 24 * 60; total += 1) {
        const candidateHours = Math.floor(total / 60);
        const candidateMinutes = total % 60;
        const candidate = local.make(day.year, day.month, day.day, candidateHours, candidateMinutes);
        const fields = local.fields(candidate);
        if (sameDay(fields, day) &&
            fields.hours === candidateHours &&
            fields.minutes === candidateMinutes) {
            return firstOccurrence(candidate, local);
        }
    }
    return undefined;
}
/**
 * The next local calendar occurrence of `sweepAt` strictly after `nowMs`.
 * `local` is injectable; production uses the host timezone.
 */
export function nextOccurrence(sweepAt, nowMs, local = systemLocal) {
    const { hours, minutes } = parseSweepAt(sweepAt);
    const now = local.fields(nowMs);
    for (let offset = 0; offset <= 2; offset += 1) {
        // Noon is never skipped by a daylight-saving transition, so it is a safe
        // reference for the calendar date.
        const reference = local.make(now.year, now.month, now.day + offset, 12, 0);
        const day = local.fields(reference);
        const candidate = firstValidMinute(day, hours, minutes, local);
        if (candidate !== undefined && candidate > nowMs)
            return candidate;
    }
    return nowMs + 86_400_000;
}
const DEFAULT_CATCH_UP_DELAY_MS = 10_000;
/** One workspace's catch-up and daily sweep. */
export class SweepSchedule {
    options;
    catchUpDelayMs;
    started = false;
    disposed = false;
    caughtUp = false;
    firing = false;
    armed;
    nextAt;
    constructor(options) {
        this.options = options;
        this.catchUpDelayMs = options.catchUpDelayMs ?? DEFAULT_CATCH_UP_DELAY_MS;
    }
    /** The next scheduled instant, when a daily timer is armed. */
    get next() {
        return this.nextAt;
    }
    /** Arm the one-time catch-up; the daily timer is armed after it settles. */
    start() {
        if (this.started || this.disposed)
            return;
        this.started = true;
        this.armed = this.options.clock.setTimeout(() => {
            void this.fire('startup');
        }, this.catchUpDelayMs);
    }
    /** Stop the schedule and drop any armed timer. */
    dispose() {
        this.disposed = true;
        if (this.armed !== undefined) {
            this.options.clock.clearTimeout(this.armed);
            this.armed = undefined;
        }
    }
    /**
     * Replace the armed timer with a freshly computed next occurrence. Called
     * after a manual sweep so a timezone change cannot leave the old time armed.
     */
    rearm() {
        // The catch-up owns the first timer, and only the completion path owns the
        // next daily one; a refused or concurrent manual trigger changes nothing.
        if (this.disposed || !this.started || !this.caughtUp || this.firing)
            return;
        if (this.armed !== undefined) {
            this.options.clock.clearTimeout(this.armed);
            this.armed = undefined;
        }
        this.armNext();
    }
    async fire(trigger) {
        this.armed = undefined;
        if (this.disposed)
            return;
        this.firing = true;
        try {
            await this.options.run(trigger);
        }
        catch (error) {
            this.options.onError?.(error);
        }
        finally {
            this.firing = false;
        }
        if (this.disposed)
            return;
        this.caughtUp = true;
        this.armNext();
    }
    armNext() {
        const now = this.options.clock.now();
        const next = nextOccurrence(this.options.sweepAt, now, this.options.clock.local ?? systemLocal);
        this.nextAt = next;
        this.armed = this.options.clock.setTimeout(() => {
            void this.fire('schedule');
        }, Math.max(0, next - now));
    }
}
