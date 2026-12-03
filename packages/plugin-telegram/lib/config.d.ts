/** The state file name inside the Harness home. */
export declare const STATE_FILE = ".dsh-setup-telegram.json";
/** Row configuration. Secrets arrive only from the machine-local profile patch. */
export interface Config {
    /** Master switch; the row ships disabled. */
    enabled?: boolean;
    /** Bot token from @BotFather. Never logged or committed. */
    token?: string;
    /** Numeric Telegram user id of the owner. */
    ownerId?: number;
    /** Numeric id of the private forum group, negative for supergroups. */
    chatId?: number;
    /** Machine-local binding id: 1-64 letters, digits, `.`, `_`, or `-`. */
    instanceId?: string;
    /** `getUpdates` long-poll timeout in seconds (default 30). */
    pollTimeoutSec?: number;
    /** Quiet window before a typed prompt is admitted (default 400 ms). */
    debounceMs?: number;
    /** Per-part assistant-message/completion budget in visible units (default 3500; Telegram allows 4096). */
    maxTextChars?: number;
    /** Bounded approval wait before a fail-closed outcome (default 120000 ms). */
    approvalWaitMs?: number;
    /** How long a question message stays answerable (default 900000 ms). */
    questionTtlMs?: number;
}
/** Resolved values with defaults applied. */
export interface ResolvedConfig {
    readonly token: string;
    readonly ownerId: number;
    readonly chatId: number;
    readonly instanceId: string;
    readonly pollTimeoutSec: number;
    readonly debounceMs: number;
    readonly maxTextChars: number;
    readonly approvalWaitMs: number;
    readonly questionTtlMs: number;
}
/** Defaults documented in `docs/telegram.md` and the package README. */
export declare const DEFAULT_CONFIG: {
    readonly pollTimeoutSec: 30;
    readonly debounceMs: 400;
    readonly maxTextChars: 3500;
    readonly approvalWaitMs: 120000;
    readonly questionTtlMs: 900000;
};
/** Node's maximum timer delay; a longer `setTimeout` fires immediately. */
export declare const MAX_TIMER_MS = 2147483647;
/** The startup result: active with resolved values, or inert with the one logged reason. */
export type ConfigState = {
    readonly kind: 'active';
    readonly config: ResolvedConfig;
} | {
    readonly kind: 'inert';
    readonly reason: string;
};
/**
 * Resolve the row configuration. The bridge is inert and makes no Telegram
 * request without a token, owner id, chat id, and instance id; a missing value
 * is reported as one informational line by the caller.
 */
export declare function resolveConfig(config: Config | undefined): ConfigState;
/** Resolve the machine-local state path: the file lives inside the Harness home. */
export declare function defaultStatePath(env?: NodeJS.ProcessEnv, home?: string): string;
