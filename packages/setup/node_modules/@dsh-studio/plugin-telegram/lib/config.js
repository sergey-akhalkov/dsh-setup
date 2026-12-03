/** Machine-local bridge configuration, its documented defaults, and the inert startup decision. */
import { homedir } from 'node:os';
import { join } from 'node:path';
/** The state file name inside the Harness home. */
export const STATE_FILE = '.dsh-setup-telegram.json';
/** Defaults documented in `docs/telegram.md` and the package README. */
export const DEFAULT_CONFIG = {
    pollTimeoutSec: 30,
    debounceMs: 400,
    maxTextChars: 3500,
    approvalWaitMs: 120_000,
    questionTtlMs: 900_000,
};
/** Node's maximum timer delay; a longer `setTimeout` fires immediately. */
export const MAX_TIMER_MS = 2_147_483_647;
function positiveInteger(value, fallback) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
function nonNegativeInteger(value, fallback) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}
/** Accept a numeric id given as a number or as a decimal string. */
function numericId(value) {
    if (typeof value === 'number' && Number.isSafeInteger(value))
        return value;
    if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
        const parsed = Number(value.trim());
        return Number.isSafeInteger(parsed) ? parsed : undefined;
    }
    return undefined;
}
/**
 * Resolve the row configuration. The bridge is inert and makes no Telegram
 * request without a token, owner id, chat id, and instance id; a missing value
 * is reported as one informational line by the caller.
 */
export function resolveConfig(config) {
    const value = config ?? {};
    if (value.enabled === false)
        return { kind: 'inert', reason: 'disabled by configuration' };
    const token = typeof value.token === 'string' ? value.token.trim() : '';
    if (token === '')
        return { kind: 'inert', reason: 'token is not configured' };
    const ownerId = numericId(value.ownerId);
    if (ownerId === undefined)
        return { kind: 'inert', reason: 'ownerId is not configured' };
    const chatId = numericId(value.chatId);
    if (chatId === undefined)
        return { kind: 'inert', reason: 'chatId is not configured' };
    const instanceId = typeof value.instanceId === 'string' ? value.instanceId.trim() : '';
    if (instanceId === '')
        return { kind: 'inert', reason: 'instanceId is not configured' };
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(instanceId)) {
        return { kind: 'inert', reason: 'instanceId must be 1-64 letters, digits, ".", "_", or "-"' };
    }
    return {
        kind: 'active',
        config: {
            token,
            ownerId,
            chatId,
            instanceId,
            pollTimeoutSec: Math.min(60, positiveInteger(value.pollTimeoutSec, DEFAULT_CONFIG.pollTimeoutSec)),
            debounceMs: nonNegativeInteger(value.debounceMs, DEFAULT_CONFIG.debounceMs),
            maxTextChars: Math.min(4096, positiveInteger(value.maxTextChars, DEFAULT_CONFIG.maxTextChars)),
            approvalWaitMs: Math.min(MAX_TIMER_MS, positiveInteger(value.approvalWaitMs, DEFAULT_CONFIG.approvalWaitMs)),
            questionTtlMs: Math.min(MAX_TIMER_MS, positiveInteger(value.questionTtlMs, DEFAULT_CONFIG.questionTtlMs)),
        },
    };
}
/** Resolve the machine-local state path: the file lives inside the Harness home. */
export function defaultStatePath(env = process.env, home = homedir()) {
    return join(env.DSH_HOME ?? join(home, '.dsh'), STATE_FILE);
}
