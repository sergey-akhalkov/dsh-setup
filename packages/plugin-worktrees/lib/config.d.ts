import type { PolicyConfig } from './policy.js';
/** Owner defaults, also restated by `packages/setup/defaults.yml`. */
export declare const DEFAULT_CONFIG: {
    readonly staleDays: 7;
    readonly sweepAt: "04:00";
    readonly autoRemove: "managed";
    readonly minIdleMinutes: 15;
};
/** The plugin's resolved configuration. */
export interface WorktreesConfig extends PolicyConfig {
    /** Local wall-clock time of the daily sweep, `HH:MM`. */
    readonly sweepAt: string;
}
/**
 * Project one rendered row config onto the resolved configuration. A partial
 * object takes the defaults; an unknown `autoRemove` value is refused so a
 * typo cannot silently disable automatic removal.
 */
export declare function resolveConfig(raw?: unknown): WorktreesConfig;
/**
 * Cordis's schema hook: a Standard Schema that projects the row config onto the
 * resolved configuration before `apply` runs. Schemastery is not a dependency of
 * this package, so the validator is the one synchronous schema Cordis calls.
 */
export declare const Config: {
    '~standard': {
        version: 1;
        vendor: string;
        validate(value: unknown): {
            readonly value: WorktreesConfig;
        } | {
            readonly issues: readonly {
                readonly message: string;
            }[];
        };
    };
};
