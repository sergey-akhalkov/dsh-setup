import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { AutoRemoveScope, PolicyConfig } from './policy.js'

/** Owner defaults, also restated by `packages/setup/defaults.yml`. */
export const DEFAULT_CONFIG = {
  staleDays: 7,
  sweepAt: '04:00',
  autoRemove: 'managed',
  minIdleMinutes: 15,
} as const satisfies WorktreesConfig

/**
 * The plugin's resolved configuration. The three policy fields stay live: each
 * access returns the reference's current snapshot, so the sweep planner and the
 * final removal re-check observe a settings edit without a remount. `sweepAt`
 * is ordinary because the daily timer reads it once when it is armed.
 */
export interface WorktreesConfig extends PolicyConfig {
  /** Local wall-clock time of the daily sweep, `HH:MM`. */
  readonly sweepAt: string
}

/** The schema-resolved row: converted fields arrive as live references. */
export type WorktreesConfigInput = {
  readonly [K in keyof WorktreesConfig]: WorktreesConfig[K] | Volatile<WorktreesConfig[K]>
}

const SWEEP_AT = /^([01]\d|2[0-3]):[0-5]\d$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a config value is a Schema volatile reference rather than a plain value. */
function isReference<T>(value: unknown): value is Volatile<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { get?: unknown }).get === 'function'
  )
}

/** Current snapshot of a possibly-live field. */
function current<T>(value: T | Volatile<T> | undefined): T | undefined {
  return isReference<T>(value) ? (value.get() as T) : value
}

function nonNegativeInteger(value: unknown, key: string, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${key} must be a non-negative number`)
  }
  return value
}

function autoRemoveScope(value: unknown): AutoRemoveScope {
  if (value === undefined) return DEFAULT_CONFIG.autoRemove
  if (value !== 'managed' && value !== 'all' && value !== 'off') {
    throw new Error('autoRemove must be "managed", "all", or "off"')
  }
  return value
}

function sweepTime(value: unknown): string {
  if (value === undefined) return DEFAULT_CONFIG.sweepAt
  if (typeof value !== 'string' || !SWEEP_AT.test(value)) {
    throw new Error('sweepAt must be a local time in HH:MM form')
  }
  return value
}

/**
 * Project one rendered row config onto the resolved configuration. A partial
 * object takes the defaults; an unknown `autoRemove` value is refused so a
 * typo cannot silently disable automatic removal. Volatile references are read
 * through `.get()` on every property access, so the policy stays live.
 */
export function resolveConfig(raw: unknown = {}): WorktreesConfig {
  if (!isRecord(raw)) throw new Error('the worktrees config must be an object')
  const input = raw as Partial<WorktreesConfigInput>
  // Fail the load on a bad value even when no sweep has read it yet.
  nonNegativeInteger(current(input.staleDays), 'staleDays', DEFAULT_CONFIG.staleDays)
  sweepTime(current(input.sweepAt))
  autoRemoveScope(current(input.autoRemove))
  nonNegativeInteger(current(input.minIdleMinutes), 'minIdleMinutes', DEFAULT_CONFIG.minIdleMinutes)
  return {
    get staleDays() {
      return nonNegativeInteger(current(input.staleDays), 'staleDays', DEFAULT_CONFIG.staleDays)
    },
    get sweepAt() {
      return sweepTime(current(input.sweepAt))
    },
    get autoRemove() {
      return autoRemoveScope(current(input.autoRemove))
    },
    get minIdleMinutes() {
      return nonNegativeInteger(
        current(input.minIdleMinutes),
        'minIdleMinutes',
        DEFAULT_CONFIG.minIdleMinutes,
      )
    },
  }
}

/** The schema node facts the raw-value guard reads. */
interface RawSchemaNode {
  readonly type?: string
  readonly meta?: { readonly default?: unknown }
  readonly dict?: Readonly<Record<string, unknown>>
}

/**
 * Reject a raw value the resolved schema would silently normalize or accept
 * while the consumer rejects it: an explicit null defaulted away, a non-finite
 * number, or a null root configuration. Omitted values still take their
 * defaults.
 */
function configIssue(
  node: RawSchemaNode,
  raw: unknown,
  path: readonly string[] = [],
): { message: string; path: string[] } | undefined {
  if (raw === null && path.length === 0) {
    return { message: 'worktrees config must not be null', path: [] }
  }
  if (!isRecord(raw)) return undefined
  for (const [key, ref] of Object.entries(node.dict ?? {})) {
    if (!Object.hasOwn(raw, key)) continue
    const child = ref as RawSchemaNode
    const childPath = [...path, key]
    const value = raw[key]
    if (value === null && child.meta !== undefined && Object.hasOwn(child.meta, 'default')) {
      return { message: `worktrees ${childPath.join('.')} must not be null`, path: childPath }
    }
    if (typeof value === 'number' && !Number.isFinite(value) && child.type === 'number') {
      return {
        message: `worktrees ${childPath.join('.')} must be a finite number`,
        path: childPath,
      }
    }
    const issue = configIssue(child, value, childPath)
    if (issue !== undefined) return issue
  }
  return undefined
}

const configSchema: ReturnType<typeof z.object> = z.object({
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
})

/**
 * Cordis's schema hook: the three policy fields are volatile, so a settings
 * write updates them in place; `sweepAt` stays ordinary because changing it
 * cannot re-arm the running timer. The wrapper refuses an explicit null that a
 * schema default would otherwise turn into the default value.
 */
export const Config: ReturnType<typeof z.object> = new Proxy(configSchema, {
  apply(target, thisArg, args: [unknown, unknown?]) {
    const issue = configIssue(configSchema as unknown as RawSchemaNode, args[0])
    if (issue !== undefined) throw new Error(issue.message)
    return Reflect.apply(target, thisArg, args)
  },
  get(target, key, receiver) {
    if (key === '~standard') {
      return {
        version: 1,
        vendor: 'schemastery',
        validate(value: unknown) {
          const issue = configIssue(configSchema as unknown as RawSchemaNode, value)
          if (issue !== undefined) return { issues: [issue] }
          return (
            configSchema as unknown as {
              '~standard': { validate(value: unknown): unknown }
            }
          )['~standard'].validate(value)
        },
      }
    }
    return Reflect.get(target, key, receiver)
  },
}) as ReturnType<typeof z.object>
