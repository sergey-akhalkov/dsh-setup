/** Machine-local bridge configuration, its documented defaults, and the inert startup decision. */
import { homedir } from 'node:os'
import { join } from 'node:path'

/** The state file name inside the Harness home. */
export const STATE_FILE = '.dsh-setup-telegram.json'

/** Row configuration. Secrets arrive only from the machine-local profile patch. */
export interface Config {
  /** Master switch; the row ships disabled. */
  enabled?: boolean
  /** Bot token from @BotFather. Never logged or committed. */
  token?: string
  /** Numeric Telegram user id of the owner. */
  ownerId?: number
  /** Numeric id of the private forum group, negative for supergroups. */
  chatId?: number
  /** Machine-local binding id: 1-64 letters, digits, `.`, `_`, or `-`. */
  instanceId?: string
  /** `getUpdates` long-poll timeout in seconds (default 30). */
  pollTimeoutSec?: number
  /** Quiet window before a typed prompt is admitted (default 400 ms). */
  debounceMs?: number
  /** Per-part assistant-message/completion budget in visible units (default 3500; Telegram allows 4096). */
  maxTextChars?: number
  /** Bounded approval wait before a fail-closed outcome (default 120000 ms). */
  approvalWaitMs?: number
  /** How long a question message stays answerable (default 900000 ms). */
  questionTtlMs?: number
}

/** Resolved values with defaults applied. */
export interface ResolvedConfig {
  readonly token: string
  readonly ownerId: number
  readonly chatId: number
  readonly instanceId: string
  readonly pollTimeoutSec: number
  readonly debounceMs: number
  readonly maxTextChars: number
  readonly approvalWaitMs: number
  readonly questionTtlMs: number
}

/** Defaults documented in `docs/telegram.md` and the package README. */
export const DEFAULT_CONFIG = {
  pollTimeoutSec: 30,
  debounceMs: 400,
  maxTextChars: 3500,
  approvalWaitMs: 120_000,
  questionTtlMs: 900_000,
} as const

/** Node's maximum timer delay; a longer `setTimeout` fires immediately. */
export const MAX_TIMER_MS = 2_147_483_647

/** The startup result: active with resolved values, or inert with the one logged reason. */
export type ConfigState =
  | { readonly kind: 'active'; readonly config: ResolvedConfig }
  | { readonly kind: 'inert'; readonly reason: string }

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback
}

function nonNegativeInteger(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback
}

/** Accept a numeric id given as a number or as a decimal string. */
function numericId(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value.trim())
    return Number.isSafeInteger(parsed) ? parsed : undefined
  }
  return undefined
}

/**
 * Resolve the row configuration. The bridge is inert and makes no Telegram
 * request without a token, owner id, chat id, and instance id; a missing value
 * is reported as one informational line by the caller.
 */
export function resolveConfig(config: Config | undefined): ConfigState {
  const value = config ?? {}
  if (value.enabled === false) return { kind: 'inert', reason: 'disabled by configuration' }
  const token = typeof value.token === 'string' ? value.token.trim() : ''
  if (token === '') return { kind: 'inert', reason: 'token is not configured' }
  const ownerId = numericId(value.ownerId)
  if (ownerId === undefined) return { kind: 'inert', reason: 'ownerId is not configured' }
  const chatId = numericId(value.chatId)
  if (chatId === undefined) return { kind: 'inert', reason: 'chatId is not configured' }
  const instanceId = typeof value.instanceId === 'string' ? value.instanceId.trim() : ''
  if (instanceId === '') return { kind: 'inert', reason: 'instanceId is not configured' }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(instanceId)) {
    return { kind: 'inert', reason: 'instanceId must be 1-64 letters, digits, ".", "_", or "-"' }
  }
  return {
    kind: 'active',
    config: {
      token,
      ownerId,
      chatId,
      instanceId,
      pollTimeoutSec: Math.min(
        60,
        positiveInteger(value.pollTimeoutSec, DEFAULT_CONFIG.pollTimeoutSec),
      ),
      debounceMs: nonNegativeInteger(value.debounceMs, DEFAULT_CONFIG.debounceMs),
      maxTextChars: Math.min(
        4096,
        positiveInteger(value.maxTextChars, DEFAULT_CONFIG.maxTextChars),
      ),
      approvalWaitMs: Math.min(
        MAX_TIMER_MS,
        positiveInteger(value.approvalWaitMs, DEFAULT_CONFIG.approvalWaitMs),
      ),
      questionTtlMs: Math.min(
        MAX_TIMER_MS,
        positiveInteger(value.questionTtlMs, DEFAULT_CONFIG.questionTtlMs),
      ),
    },
  }
}

/** Resolve the machine-local state path: the file lives inside the Harness home. */
export function defaultStatePath(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return join(env.DSH_HOME ?? join(home, '.dsh'), STATE_FILE)
}
