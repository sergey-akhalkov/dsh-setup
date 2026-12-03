import type { Volatile } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import type { PolicyConfig } from './policy.js';
/** Owner defaults, also restated by `packages/setup/defaults.yml`. */
export declare const DEFAULT_CONFIG: {
    readonly staleDays: 7;
    readonly sweepAt: "04:00";
    readonly autoRemove: "managed";
    readonly minIdleMinutes: 15;
};
/**
 * The plugin's resolved configuration. The three policy fields stay live: each
 * access returns the reference's current snapshot, so the sweep planner and the
 * final removal re-check observe a settings edit without a remount. `sweepAt`
 * is ordinary because the daily timer reads it once when it is armed.
 */
export interface WorktreesConfig extends PolicyConfig {
    /** Local wall-clock time of the daily sweep, `HH:MM`. */
    readonly sweepAt: string;
}
/** The schema-resolved row: converted fields arrive as live references. */
export type WorktreesConfigInput = {
    readonly [K in keyof WorktreesConfig]: WorktreesConfig[K] | Volatile<WorktreesConfig[K]>;
};
/**
 * Project one rendered row config onto the resolved configuration. A partial
 * object takes the defaults; an unknown `autoRemove` value is refused so a
 * typo cannot silently disable automatic removal. Volatile references are read
 * through `.get()` on every property access, so the policy stays live.
 */
export declare function resolveConfig(raw?: unknown): WorktreesConfig;
/**
 * Cordis's schema hook: the three policy fields are volatile, so a settings
 * write updates them in place; `sweepAt` stays ordinary because changing it
 * cannot re-arm the running timer. The wrapper refuses an explicit null that a
 * schema default would otherwise turn into the default value.
 */
export declare const Config: ReturnType<typeof z.object>;
