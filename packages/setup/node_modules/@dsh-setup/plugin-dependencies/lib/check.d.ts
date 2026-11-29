/**
 * One read-only update check: evaluate every inventory row by its own shape
 * inside the request budget. A failed source makes the row it decides
 * `could-not-check`; a state decided by a local fact stands and its unavailable
 * upstream information is reported separately.
 */
import type { Inventory } from './inventory.js';
import { type PresenceEnvironment, type PresenceResult } from './presence.js';
import { type CheckBudget } from './sources.js';
/** Every state a row may report. */
export type RowState = 'current' | 'update' | 'decision' | 'unpinned' | 'installed' | 'not-installed' | 'needs-attention' | 'could-not-check';
/** Machine presence, reported separately from a versioned row's state. */
export type PresenceFact = PresenceResult;
/** One evaluated row. */
export interface CheckRow {
    readonly id: string;
    readonly state: RowState;
    /** The installed pin, the running runtime, or the fork version. */
    readonly current: string | null;
    /** The update target when one exists. */
    readonly target: string | null;
    /**
     * The newest upstream value the source reported for this check, even when it
     * is outside the admissible range or older than the pin. Separate from
     * `target`, which is only what the plan may install.
     */
    readonly latest: string | null;
    readonly detail: string;
    /** False when the row's upstream source failed, even if its local state stands. */
    readonly releaseAvailable: boolean;
    readonly releaseUrl: string | null;
    /** Release tag for a commit row's target. */
    readonly tag?: string;
    readonly presence: PresenceFact | null;
}
/** The result of one complete check. */
export interface CheckOutcome {
    readonly checkedAt: string;
    readonly rows: readonly CheckRow[];
    /** True when every source-backed row failed, so only a retry can help. */
    readonly degraded: boolean;
    /** True when every source-backed row answered, so this snapshot can stand as the last good one. */
    readonly complete: boolean;
}
/** What a check needs from its caller. */
export interface CheckOptions {
    readonly inventory: Inventory;
    readonly budget: CheckBudget;
    readonly runtimes: {
        readonly dsh?: string;
        readonly node: string;
    };
    readonly presence: PresenceEnvironment;
    readonly now?: () => Date;
}
/**
 * Run one complete check. Every row resolves to exactly one state; the
 * operation itself only throws when the inventory is unreadable.
 */
export declare function runCheck(options: CheckOptions): Promise<CheckOutcome>;
