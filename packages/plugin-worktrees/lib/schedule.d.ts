import type { SweepTrigger } from './sweep.js';
/**
 * The daily schedule. It is a calendar schedule, not a 24-hour interval: after
 * every sweep the next local wall-clock occurrence of `sweepAt` is recomputed,
 * so a daylight-saving change cannot move the sweep off the configured time. A
 * nonexistent local time moves to the first valid local minute after it that
 * day; a repeated local time uses its first occurrence.
 */
/** Local calendar fields of one instant. */
export interface LocalFields {
    readonly year: number;
    readonly month: number;
    readonly day: number;
    readonly hours: number;
    readonly minutes: number;
}
/** Injectable local-time primitives so DST cases are deterministic in tests. */
export interface LocalTime {
    /** Construct a local wall-clock instant; a nonexistent time normalizes. */
    readonly make: (year: number, month0: number, day: number, hours: number, minutes: number) => number;
    /** Read the local calendar fields of an instant. */
    readonly fields: (ms: number) => LocalFields;
}
/** Parse `HH:MM` into minutes after midnight. */
export declare function parseSweepAt(value: string): {
    hours: number;
    minutes: number;
};
/**
 * The next local calendar occurrence of `sweepAt` strictly after `nowMs`.
 * `local` is injectable; production uses the host timezone.
 */
export declare function nextOccurrence(sweepAt: string, nowMs: number, local?: LocalTime): number;
/** The timer seam the schedule uses; fake clocks implement the same shape. */
export interface ScheduleClock {
    now(): number;
    setTimeout(callback: () => void, delayMs: number): unknown;
    clearTimeout(handle: unknown): void;
    readonly local?: LocalTime;
}
/** What the schedule runs. A refusal such as "already running" is not an error. */
export interface ScheduleOptions {
    readonly sweepAt: string;
    readonly run: (trigger: SweepTrigger) => Promise<unknown>;
    readonly clock: ScheduleClock;
    /** How long after a workspace becomes a target the catch-up sweep runs. */
    readonly catchUpDelayMs?: number;
    readonly onError?: (error: unknown) => void;
}
/** One workspace's catch-up and daily sweep. */
export declare class SweepSchedule {
    private readonly options;
    private readonly catchUpDelayMs;
    private started;
    private disposed;
    private paused;
    private caughtUp;
    private firing;
    private armed;
    private nextAt;
    constructor(options: ScheduleOptions);
    /** The next scheduled instant, when a daily timer is armed. */
    get next(): number | undefined;
    /** Arm the one-time catch-up; the daily timer is armed after it settles. */
    start(): void;
    private armCatchUp;
    /** Stop the timer without losing whether the catch-up already ran. */
    pause(): void;
    /** Resume after `pause`, keeping the catch-up state and re-arming only once. */
    resume(): void;
    /** Stop the schedule and drop any armed timer. */
    dispose(): void;
    /**
     * Replace the armed timer with a freshly computed next occurrence. Called
     * after a manual sweep so a timezone change cannot leave the old time armed.
     */
    rearm(): void;
    private fire;
    private armNext;
}
