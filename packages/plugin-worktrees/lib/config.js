import z from '@deepseek-ai/schemastery';
/** Owner defaults, also restated by `packages/setup/defaults.yml`. */
export const DEFAULT_CONFIG = {
    staleDays: 7,
    sweepAt: '04:00',
    autoRemove: 'managed',
    minIdleMinutes: 15,
};
const SWEEP_AT = /^([01]\d|2[0-3]):[0-5]\d$/u;
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Whether a config value is a Schema volatile reference rather than a plain value. */
function isReference(value) {
    return (typeof value === 'object' &&
        value !== null &&
        typeof value.get === 'function');
}
/** Current snapshot of a possibly-live field. */
function current(value) {
    return isReference(value) ? value.get() : value;
}
function nonNegativeInteger(value, key, fallback) {
    if (value === undefined)
        return fallback;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new Error(`${key} must be a non-negative number`);
    }
    return value;
}
function autoRemoveScope(value) {
    if (value === undefined)
        return DEFAULT_CONFIG.autoRemove;
    if (value !== 'managed' && value !== 'all' && value !== 'off') {
        throw new Error('autoRemove must be "managed", "all", or "off"');
    }
    return value;
}
function sweepTime(value) {
    if (value === undefined)
        return DEFAULT_CONFIG.sweepAt;
    if (typeof value !== 'string' || !SWEEP_AT.test(value)) {
        throw new Error('sweepAt must be a local time in HH:MM form');
    }
    return value;
}
/**
 * Project one rendered row config onto the resolved configuration. A partial
 * object takes the defaults; an unknown `autoRemove` value is refused so a
 * typo cannot silently disable automatic removal. Volatile references are read
 * through `.get()` on every property access, so the policy stays live.
 */
export function resolveConfig(raw = {}) {
    if (!isRecord(raw))
        throw new Error('the worktrees config must be an object');
    const input = raw;
    // Fail the load on a bad value even when no sweep has read it yet.
    nonNegativeInteger(current(input.staleDays), 'staleDays', DEFAULT_CONFIG.staleDays);
    sweepTime(current(input.sweepAt));
    autoRemoveScope(current(input.autoRemove));
    nonNegativeInteger(current(input.minIdleMinutes), 'minIdleMinutes', DEFAULT_CONFIG.minIdleMinutes);
    return {
        get staleDays() {
            return nonNegativeInteger(current(input.staleDays), 'staleDays', DEFAULT_CONFIG.staleDays);
        },
        get sweepAt() {
            return sweepTime(current(input.sweepAt));
        },
        get autoRemove() {
            return autoRemoveScope(current(input.autoRemove));
        },
        get minIdleMinutes() {
            return nonNegativeInteger(current(input.minIdleMinutes), 'minIdleMinutes', DEFAULT_CONFIG.minIdleMinutes);
        },
    };
}
/**
 * Cordis's schema hook: the three policy fields are volatile, so a settings
 * write updates them in place; `sweepAt` stays ordinary because changing it
 * cannot re-arm the running timer.
 */
export const Config = z.object({
    staleDays: z
        .natural()
        .default(DEFAULT_CONFIG.staleDays)
        .description('Days since the branch last moved before a checkout may be swept')
        .volatile(),
    sweepAt: z
        .string()
        .pattern(SWEEP_AT)
        .default(DEFAULT_CONFIG.sweepAt)
        .description('Local wall-clock time of the daily sweep, HH:MM'),
    autoRemove: z
        .union([z.const('managed'), z.const('all'), z.const('off')])
        .default(DEFAULT_CONFIG.autoRemove)
        .description('Automatic removal scope: lane worktrees, every worktree, or off')
        .volatile(),
    minIdleMinutes: z
        .natural()
        .default(DEFAULT_CONFIG.minIdleMinutes)
        .description('Minutes of activity that protect a checkout from the sweep')
        .volatile(),
});
