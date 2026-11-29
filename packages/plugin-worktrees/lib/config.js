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
 * Reject a raw value the resolved schema would silently normalize or accept
 * while the consumer rejects it: an explicit null defaulted away, a non-finite
 * number, or a null root configuration. Omitted values still take their
 * defaults.
 */
function configIssue(node, raw, path = []) {
    if (raw === null && path.length === 0) {
        return { message: 'worktrees config must not be null', path: [] };
    }
    if (!isRecord(raw))
        return undefined;
    for (const [key, ref] of Object.entries(node.dict ?? {})) {
        if (!Object.hasOwn(raw, key))
            continue;
        const child = ref;
        const childPath = [...path, key];
        const value = raw[key];
        if (value === null && child.meta !== undefined && Object.hasOwn(child.meta, 'default')) {
            return { message: `worktrees ${childPath.join('.')} must not be null`, path: childPath };
        }
        if (typeof value === 'number' && !Number.isFinite(value) && child.type === 'number') {
            return {
                message: `worktrees ${childPath.join('.')} must be a finite number`,
                path: childPath,
            };
        }
        const issue = configIssue(child, value, childPath);
        if (issue !== undefined)
            return issue;
    }
    return undefined;
}
const configSchema = z.object({
    staleDays: z
        .number()
        .min(0)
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
        .number()
        .min(0)
        .default(DEFAULT_CONFIG.minIdleMinutes)
        .description('Minutes of activity that protect a checkout from the sweep')
        .volatile(),
});
/**
 * Cordis's schema hook: the three policy fields are volatile, so a settings
 * write updates them in place; `sweepAt` stays ordinary because changing it
 * cannot re-arm the running timer. The wrapper refuses an explicit null that a
 * schema default would otherwise turn into the default value.
 */
export const Config = new Proxy(configSchema, {
    apply(target, thisArg, args) {
        const issue = configIssue(configSchema, args[0]);
        if (issue !== undefined)
            throw new Error(issue.message);
        return Reflect.apply(target, thisArg, args);
    },
    get(target, key, receiver) {
        if (key === '~standard') {
            return {
                version: 1,
                vendor: 'schemastery',
                validate(value) {
                    const issue = configIssue(configSchema, value);
                    if (issue !== undefined)
                        return { issues: [issue] };
                    return configSchema['~standard'].validate(value);
                },
            };
        }
        return Reflect.get(target, key, receiver);
    },
});
