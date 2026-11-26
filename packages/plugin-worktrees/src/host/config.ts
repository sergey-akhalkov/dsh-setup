import type { AutoRemoveScope, PolicyConfig } from './policy.js'

/** Owner defaults, also restated by `packages/setup/defaults.yml`. */
export const DEFAULT_CONFIG = {
  staleDays: 7,
  sweepAt: '04:00',
  autoRemove: 'managed',
  minIdleMinutes: 15,
} as const satisfies WorktreesConfig

/** The plugin's resolved configuration. */
export interface WorktreesConfig extends PolicyConfig {
  /** Local wall-clock time of the daily sweep, `HH:MM`. */
  readonly sweepAt: string
}

const SWEEP_AT = /^([01]\d|2[0-3]):[0-5]\d$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonNegativeInteger(value: unknown, key: string, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${key} must be a non-negative number`)
  }
  return value
}

/**
 * Project one rendered row config onto the resolved configuration. A partial
 * object takes the defaults; an unknown `autoRemove` value is refused so a
 * typo cannot silently disable automatic removal.
 */
export function resolveConfig(raw: unknown = {}): WorktreesConfig {
  if (!isRecord(raw)) throw new Error('the worktrees config must be an object')
  const rawScope = raw.autoRemove
  let autoRemove: AutoRemoveScope = DEFAULT_CONFIG.autoRemove
  if (rawScope !== undefined) {
    if (rawScope !== 'managed' && rawScope !== 'all' && rawScope !== 'off') {
      throw new Error('autoRemove must be "managed", "all", or "off"')
    }
    autoRemove = rawScope
  }
  const rawSweepAt = raw.sweepAt
  let sweepAt: string = DEFAULT_CONFIG.sweepAt
  if (rawSweepAt !== undefined) {
    if (typeof rawSweepAt !== 'string' || !SWEEP_AT.test(rawSweepAt)) {
      throw new Error('sweepAt must be a local time in HH:MM form')
    }
    sweepAt = rawSweepAt
  }
  return {
    staleDays: nonNegativeInteger(raw.staleDays, 'staleDays', DEFAULT_CONFIG.staleDays),
    sweepAt,
    autoRemove,
    minIdleMinutes: nonNegativeInteger(
      raw.minIdleMinutes,
      'minIdleMinutes',
      DEFAULT_CONFIG.minIdleMinutes,
    ),
  }
}

/**
 * Cordis's schema hook: a Standard Schema that projects the row config onto the
 * resolved configuration before `apply` runs. Schemastery is not a dependency of
 * this package, so the validator is the one synchronous schema Cordis calls.
 */
export const Config = {
  '~standard': {
    version: 1 as const,
    vendor: 'dsh-setup-plugin-worktrees',
    validate(
      value: unknown,
    ):
      | { readonly value: WorktreesConfig }
      | { readonly issues: readonly { readonly message: string }[] } {
      try {
        return { value: resolveConfig(value) }
      } catch (error) {
        return { issues: [{ message: error instanceof Error ? error.message : String(error) }] }
      }
    },
  },
}
