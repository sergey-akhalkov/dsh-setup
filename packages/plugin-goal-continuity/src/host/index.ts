import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { mkdir, readdir, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
import type { GoalRef, GoalView } from '@deepseek-ai/dsh-goal'
import type { ContextFormed, MessageId, UserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, TurnEndReason } from '@deepseek-ai/dsh-session'
import type {
  SubagentActivation,
  SubagentProvider,
  SubagentRunEndInfo,
  SubagentRunInfo,
  SubagentRuntime,
} from '@deepseek-ai/dsh-subagent'
import type {
  JsonSchemaNode,
  PreToolDecision,
  ToolDefinition,
  ToolExecution,
} from '@deepseek-ai/dsh-tools'
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
import z from '@deepseek-ai/schemastery'
import {
  LaneRootStoreError,
  laneRootOfChild,
  laneRootStoreRoot,
  linkedWorktreeRoot,
  markLaneRootLive,
  releaseLaneRoot,
  releaseLaneRootByChild,
  reserveLaneRoot,
  reserveLaneRootWhenFree,
} from './lane-roots.js'
import { forgetRetiredRoot, rememberRetiredRoot, retiredRootOf } from './retired-roots.js'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'goal-continuity': {
      kind: 'goal-continuity'
    } & ContextFormed
  }
}

/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-setup/plugin-goal-continuity'

/** Services the supervisor and the checkpoint tool need. */
export const inject = ['agents', 'goals', 'tools']

/** Independent user-decision review policy nested under `blockReview`. */
export interface BlockReviewConfig {
  /** Review proposed blocks at all (default true); the supervisor keeps running when false. */
  enabled?: boolean
  /** Review a goal-round `ask_user_question` call too (default true). */
  reviewQuestions?: boolean
  /** Registered subagent provider that starts the reviewer (default `spawn`). */
  provider?: string
  /** Reviewer model; omitted provider options fall back to the provider defaults. */
  model?: string
  /** Reviewer reasoning effort; same fallback as `model`. */
  reasoningEffort?: string
  /** Read-only preset the reviewer child joins (default `goal-reviewer`). */
  reviewerPreset?: string
  /** The goal tool's `blockedAfterConsecutiveRounds`; the gate reviews at this round (default 3). */
  blockedAfterConsecutiveRounds?: number
  /** One review's wall-clock bound in milliseconds (default 300000). */
  timeoutMs?: number
  /** Reviews a single goal may start (default 3); a reused verdict is free. */
  maxReviewsPerGoal?: number
  /** Policy for a target error, timeout, or malformed verdict (default `deny`). */
  onReviewError?: 'deny' | 'allow'
  /** Policy for a missing provider, preset, or child-scope restriction (default `allow`). */
  onUnavailable?: 'deny' | 'allow'
  /** Policy once `maxReviewsPerGoal` is reached (default `deny`). */
  onExhausted?: 'deny' | 'allow'
}

/** Compaction-recovery policy nested under `recovery`. */
export interface RecoveryConfig {
  /** Recover a terminal agent stop with one compaction and resume (default true). */
  enabled?: boolean
  /** Changed-route retries before a block (0-10, default 3; 0 blocks as before). */
  maxContinuityStops?: number
}

/** Work-checkpoint policy nested under `checkpoint`. */
export interface CheckpointConfig {
  /** Gate-only retirement switch: false keeps the tool and record, disables every checkpoint gate (default true). */
  automation?: boolean
  /** Steer the bounded request at `stepInterval` without enabling any gate (default false). */
  periodic?: boolean
  /** Require a checkpoint at a substantial pause (default true). */
  enabled?: boolean
  /** A turn needs at least this many tool calls before the checkpoint is required (default 4). */
  minToolCalls?: number
  /** Also require a successful write or worker start (default true). */
  requireWrite?: boolean
  /** Refusals allowed per turn before the close is allowed UNCHECKED (default 3). */
  maxBlocks?: number
  /** Require a tagged worker start after a parallel checkpoint (default true). */
  enforceParallel?: boolean
  /** Bound for the injected checkpoint request (default 1200 characters). */
  maxMessageChars?: number
  /** Model steps between mid-turn checkpoint requests (default 40). */
  stepInterval?: number
  /** Consecutive checkpoints a bottleneck may persist before a route change (default 2). */
  bottleneckAge?: number
  /** Checkpoints a lane's state may stay unchanged before the request names it (default 2). */
  laneStaleCheckpoints?: number
}

/** Row configuration. Every field is optional; omission selects the documented default. */
export interface Config {
  /** Supervise goals at all (default true). */
  enabled?: boolean
  /**
   * Resume an active goal observed after process start (default `unattended`):
   * `false` never resumes, `true` and `unattended` resume under the restart table.
   */
  resumeAfterRestart?: boolean | 'unattended'
  /** Re-arm after a user abort of a turn that is not a goal round (default `never`). */
  resumeAfterUserStop?: 'non-goal' | 'never'
  /** Create a goal for an eligible turn that has none (default `substantial`). */
  autoGoal?: 'checkpoint' | 'substantial' | 'off'
  /** Tool calls a substantial auto-goal turn needs (default 20). */
  autoGoalMinToolCalls?: number
  /** Idle watchdog period in seconds; 0 disables it (default 30). */
  watchdogSeconds?: number
  /** Idle time after a settled round before the watchdog may resume (default 60). */
  watchdogGraceSeconds?: number
  /** Allow an authenticated assumed default on a timed `pending` result (default true). */
  defaultOnPending?: boolean
  /**
   * Which declared defaults an assumption may take (default `operational`):
   * `operational` admits a workspace means only, `reversible` also admits a
   * reversible restore-after change to a resource a covering grant names.
   */
  assumptionPolicy?: 'operational' | 'reversible'
  /** Compaction recovery of terminal agent stops (default enabled). */
  recovery?: RecoveryConfig
  /** Automatic resumes allowed per session (default 20). */
  maxSessionResumes?: number
  /** Rounds added by one cap extension (default 1000). */
  roundExtension?: number
  /** Cap extensions allowed per goal (default 2). */
  maxRoundExtensions?: number
  /** Upper bound for a goal's round cap (default 5000). */
  hardMaxGoalRounds?: number
  /** Independent review of a proposed goal block (enabled by default). */
  blockReview?: BlockReviewConfig
  /** Structured work checkpoint at a substantial pause (enabled by default). */
  checkpoint?: CheckpointConfig
  /** Deprecated and ignored: accepted so an older profile still loads. */
  speedReview?: Record<string, unknown>
}

/** Fully resolved block-review policy; the plugin never runs on partial values. */
export interface ResolvedBlockReviewConfig {
  readonly enabled: boolean
  readonly reviewQuestions: boolean
  readonly provider: string
  readonly model: string
  readonly reasoningEffort: string
  readonly reviewerPreset: string
  readonly blockedAfterConsecutiveRounds: number
  readonly timeoutMs: number
  readonly maxReviewsPerGoal: number
  readonly onReviewError: 'deny' | 'allow'
  readonly onUnavailable: 'deny' | 'allow'
  readonly onExhausted: 'deny' | 'allow'
}

/** Fully resolved work-checkpoint policy; the plugin never runs on partial values. */
export interface ResolvedCheckpointConfig {
  /** Retained for tool/record availability; false means the gates are silent. */
  readonly automation: boolean
  /** Whether the periodic notice runs while `automation` stays false. */
  readonly periodic: boolean
  readonly enabled: boolean
  readonly minToolCalls: number
  readonly requireWrite: boolean
  readonly maxBlocks: number
  readonly enforceParallel: boolean
  readonly maxMessageChars: number
  readonly stepInterval: number
  readonly bottleneckAge: number
  readonly laneStaleCheckpoints: number
}

/** Fully resolved compaction-recovery policy. */
export interface ResolvedRecoveryConfig {
  readonly enabled: boolean
  readonly maxContinuityStops: number
}

/** Fully resolved configuration; the plugin never runs on partial values. */
export interface ResolvedConfig {
  readonly enabled: boolean
  readonly resumeAfterRestart: boolean | 'unattended'
  readonly resumeAfterUserStop: 'non-goal' | 'never'
  readonly autoGoal: 'checkpoint' | 'substantial' | 'off'
  readonly autoGoalMinToolCalls: number
  readonly watchdogSeconds: number
  readonly watchdogGraceSeconds: number
  readonly defaultOnPending: boolean
  readonly assumptionPolicy: 'operational' | 'reversible'
  readonly recovery: ResolvedRecoveryConfig
  readonly maxSessionResumes: number
  readonly roundExtension: number
  readonly maxRoundExtensions: number
  readonly hardMaxGoalRounds: number
  readonly blockReview: ResolvedBlockReviewConfig
  readonly checkpoint: ResolvedCheckpointConfig
}

/** Id of the setup-declared reviewer preset; the composition fragment repeats it. */
const REVIEWER_PRESET_ID = 'goal-reviewer'

/** Documented block-review defaults; the composition fragment repeats them. */
export const DEFAULT_BLOCK_REVIEW_CONFIG: ResolvedBlockReviewConfig = Object.freeze({
  enabled: true,
  reviewQuestions: true,
  provider: 'spawn',
  model: 'deepseek-flash',
  reasoningEffort: 'max',
  reviewerPreset: REVIEWER_PRESET_ID,
  blockedAfterConsecutiveRounds: 3,
  timeoutMs: 300_000,
  maxReviewsPerGoal: 3,
  onReviewError: 'deny',
  onUnavailable: 'allow',
  onExhausted: 'deny',
})

/** Documented work-checkpoint defaults; the composition fragment repeats them. */
export const DEFAULT_CHECKPOINT_CONFIG: ResolvedCheckpointConfig = Object.freeze({
  automation: true,
  periodic: false,
  enabled: true,
  minToolCalls: 4,
  requireWrite: true,
  maxBlocks: 3,
  enforceParallel: true,
  maxMessageChars: 1200,
  stepInterval: 40,
  bottleneckAge: 2,
  laneStaleCheckpoints: 2,
})

/** Documented defaults; the composition fragment repeats them for the generated patch. */
export const DEFAULT_CONFIG: ResolvedConfig = Object.freeze({
  enabled: true,
  resumeAfterRestart: 'unattended',
  resumeAfterUserStop: 'never',
  autoGoal: 'substantial',
  autoGoalMinToolCalls: 20,
  watchdogSeconds: 30,
  watchdogGraceSeconds: 60,
  defaultOnPending: true,
  assumptionPolicy: 'operational',
  recovery: Object.freeze({ enabled: true, maxContinuityStops: 3 }),
  maxSessionResumes: 20,
  roundExtension: 1000,
  maxRoundExtensions: 2,
  hardMaxGoalRounds: 5000,
  blockReview: DEFAULT_BLOCK_REVIEW_CONFIG,
  checkpoint: DEFAULT_CHECKPOINT_CONFIG,
})

/** Bound for one notice summary, matching the harness context-summary bound. */
const CONTEXT_SUMMARY_MAX_CHARS = 120

/** Bound for the model-facing notice text. */
const NOTICE_TEXT_MAX_CHARS = 600

/** Bound for one durable block reason. */
const BLOCK_MESSAGE_MAX_CHARS = 400

/** Integer fields and their accepted inclusive range. */
const INTEGER_RANGES = {
  autoGoalMinToolCalls: [1, 1000],
  watchdogSeconds: [0, 86_400],
  watchdogGraceSeconds: [0, 86_400],
  maxSessionResumes: [0, 1000],
  roundExtension: [1, 1_000_000],
  maxRoundExtensions: [0, 100],
  hardMaxGoalRounds: [1, 1_000_000],
} as const satisfies Record<string, readonly [number, number]>

type IntegerField = keyof typeof INTEGER_RANGES

/** Render one field diagnostic that names the field and its accepted range. */
function fieldError(field: string, requirement: string): Error {
  return new Error(`goal-continuity: \`${field}\` ${requirement}`)
}

/**
 * Read one possibly-live Schema volatile reference. A converted field is read
 * through `.get()` on every decision, so a settings edit reaches the next
 * checkpoint close, ask assumption, or review without a remount.
 */
function current<T>(value: T | Volatile<T> | undefined): T | undefined {
  if (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { get?: unknown }).get === 'function'
  ) {
    return (value as Volatile<T>).get() as T
  }
  return value as T | undefined
}

/** Integer block-review fields and their accepted inclusive range. */
const BLOCK_REVIEW_INTEGER_RANGES = {
  blockedAfterConsecutiveRounds: [1, 1000],
  timeoutMs: [50, 3_600_000],
  maxReviewsPerGoal: [0, 100],
} as const satisfies Record<string, readonly [number, number]>

/** Validate one nested block-review policy and apply the documented defaults. */
function resolveBlockReview(raw: unknown): ResolvedBlockReviewConfig {
  const input = raw === undefined ? {} : raw
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw fieldError('blockReview', 'must be an object')
  }
  const record = input as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!Object.hasOwn(DEFAULT_BLOCK_REVIEW_CONFIG, key)) {
      throw new Error(`goal-continuity: unknown config field "blockReview.${key}"`)
    }
  }

  const boolean = (field: 'enabled' | 'reviewQuestions'): boolean => {
    const value = record[field]
    if (value === undefined) return DEFAULT_BLOCK_REVIEW_CONFIG[field]
    if (typeof value !== 'boolean') throw fieldError(`blockReview.${field}`, 'must be a boolean')
    return value
  }
  const text = (field: 'provider' | 'model' | 'reasoningEffort' | 'reviewerPreset'): string => {
    const value = record[field]
    if (value === undefined) return DEFAULT_BLOCK_REVIEW_CONFIG[field]
    if (typeof value !== 'string' || value.trim() === '') {
      throw fieldError(`blockReview.${field}`, 'must be a non-empty string')
    }
    return value
  }
  const integer = (field: keyof typeof BLOCK_REVIEW_INTEGER_RANGES): number => {
    const value = record[field]
    if (value === undefined) return DEFAULT_BLOCK_REVIEW_CONFIG[field]
    const [min, max] = BLOCK_REVIEW_INTEGER_RANGES[field]
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
      throw fieldError(`blockReview.${field}`, `must be an integer between ${min} and ${max}`)
    }
    return value
  }
  const policy = (field: 'onReviewError' | 'onUnavailable' | 'onExhausted'): 'deny' | 'allow' => {
    const value = record[field]
    if (value === undefined) return DEFAULT_BLOCK_REVIEW_CONFIG[field]
    if (value !== 'deny' && value !== 'allow') {
      throw fieldError(`blockReview.${field}`, 'must be "deny" or "allow"')
    }
    return value
  }

  return Object.freeze({
    enabled: boolean('enabled'),
    reviewQuestions: boolean('reviewQuestions'),
    provider: text('provider'),
    model: text('model'),
    reasoningEffort: text('reasoningEffort'),
    reviewerPreset: text('reviewerPreset'),
    blockedAfterConsecutiveRounds: integer('blockedAfterConsecutiveRounds'),
    timeoutMs: integer('timeoutMs'),
    maxReviewsPerGoal: integer('maxReviewsPerGoal'),
    onReviewError: policy('onReviewError'),
    onUnavailable: policy('onUnavailable'),
    onExhausted: policy('onExhausted'),
  })
}

/** Integer work-checkpoint fields and their accepted inclusive range. */
const CHECKPOINT_INTEGER_RANGES = {
  minToolCalls: [1, 1000],
  maxBlocks: [0, 100],
  maxMessageChars: [200, 20_000],
  stepInterval: [1, 1000],
  bottleneckAge: [1, 1000],
  laneStaleCheckpoints: [1, 1000],
} as const satisfies Record<string, readonly [number, number]>

/** Warn once when a profile still carries the removed speed-review section. */
let legacySpeedReviewWarned = false
function warnLegacySpeedReview(): void {
  if (legacySpeedReviewWarned) return
  legacySpeedReviewWarned = true
  console.warn(
    'goal-continuity: `speedReview` is deprecated and ignored; the speed review no longer runs. Remove the section.',
  )
}

/** Validate one nested work-checkpoint policy and apply the documented defaults. */
function resolveCheckpoint(raw: unknown): ResolvedCheckpointConfig {
  const input = raw === undefined ? {} : raw
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw fieldError('checkpoint', 'must be an object')
  }
  const record = input as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!Object.hasOwn(DEFAULT_CHECKPOINT_CONFIG, key)) {
      throw new Error(`goal-continuity: unknown config field "checkpoint.${key}"`)
    }
  }

  const boolean = (
    field: 'automation' | 'periodic' | 'enabled' | 'requireWrite' | 'enforceParallel',
  ): boolean => {
    const value = current(record[field])
    if (value === undefined) return DEFAULT_CHECKPOINT_CONFIG[field]
    if (typeof value !== 'boolean') throw fieldError(`checkpoint.${field}`, 'must be a boolean')
    return value
  }
  const integer = (field: keyof typeof CHECKPOINT_INTEGER_RANGES): number => {
    const value = current(record[field])
    if (value === undefined) return DEFAULT_CHECKPOINT_CONFIG[field]
    const [min, max] = CHECKPOINT_INTEGER_RANGES[field]
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
      throw fieldError(`checkpoint.${field}`, `must be an integer between ${min} and ${max}`)
    }
    return value
  }

  // Validate the live fields once so a bad profile still fails the load.
  integer('maxBlocks')
  integer('maxMessageChars')
  integer('laneStaleCheckpoints')
  return Object.freeze({
    automation: boolean('automation'),
    periodic: boolean('periodic'),
    enabled: boolean('enabled'),
    minToolCalls: integer('minToolCalls'),
    requireWrite: boolean('requireWrite'),
    // Live fields: the close gate reads them on every refusal and request.
    get maxBlocks(): number {
      return integer('maxBlocks')
    },
    enforceParallel: boolean('enforceParallel'),
    get maxMessageChars(): number {
      return integer('maxMessageChars')
    },
    stepInterval: integer('stepInterval'),
    bottleneckAge: integer('bottleneckAge'),
    get laneStaleCheckpoints(): number {
      return integer('laneStaleCheckpoints')
    },
  })
}

/** Validate the compaction-recovery policy and apply its default. */
function resolveRecovery(raw: unknown): ResolvedRecoveryConfig {
  const input = raw === undefined ? {} : raw
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw fieldError('recovery', 'must be an object')
  }
  const record = input as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key !== 'enabled' && key !== 'maxContinuityStops') {
      throw new Error(`goal-continuity: unknown config field "recovery.${key}"`)
    }
  }
  const enabled = record.enabled
  if (enabled !== undefined && typeof enabled !== 'boolean') {
    throw fieldError('recovery.enabled', 'must be a boolean')
  }
  const stops = record.maxContinuityStops
  if (stops !== undefined) {
    if (typeof stops !== 'number' || !Number.isSafeInteger(stops) || stops < 0 || stops > 10) {
      throw fieldError('recovery.maxContinuityStops', 'must be an integer between 0 and 10')
    }
  }
  return Object.freeze({
    enabled: enabled ?? true,
    maxContinuityStops: (stops as number | undefined) ?? 3,
  })
}

/**
 * Validate the row configuration fail-loud and apply the documented defaults.
 * @param raw - the loader-supplied config object, or undefined when the row has none.
 * @returns an immutable complete configuration.
 * @throws when a field is unknown, mistyped, or outside its allowed range.
 */
export function resolveConfig(raw: unknown): ResolvedConfig {
  const input = raw === undefined ? {} : raw
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('goal-continuity: config must be an object')
  }
  const record = input as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key === 'speedReview') continue
    if (!Object.hasOwn(DEFAULT_CONFIG, key)) {
      throw new Error(`goal-continuity: unknown config field "${key}"`)
    }
  }
  if (record.speedReview !== undefined) {
    if (!isRecord(record.speedReview)) {
      throw fieldError('speedReview', 'must be an object (deprecated; remove the section)')
    }
    warnLegacySpeedReview()
  }

  const boolean = (field: 'enabled' | 'defaultOnPending'): boolean => {
    const value = current(record[field])
    if (value === undefined) return DEFAULT_CONFIG[field]
    if (typeof value !== 'boolean') throw fieldError(field, 'must be a boolean')
    return value
  }
  const integer = (field: IntegerField): number => {
    const value = record[field]
    if (value === undefined) return DEFAULT_CONFIG[field]
    const [min, max] = INTEGER_RANGES[field]
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
      throw fieldError(field, `must be an integer between ${min} and ${max}`)
    }
    return value
  }

  const rawResumeAfterRestart = record.resumeAfterRestart
  const resumeAfterRestart =
    rawResumeAfterRestart === undefined ? DEFAULT_CONFIG.resumeAfterRestart : rawResumeAfterRestart
  if (
    resumeAfterRestart !== false &&
    resumeAfterRestart !== true &&
    resumeAfterRestart !== 'unattended'
  ) {
    throw fieldError('resumeAfterRestart', 'must be false, true, or "unattended"')
  }

  const rawAutoGoal = record.autoGoal
  const autoGoal = rawAutoGoal === undefined ? DEFAULT_CONFIG.autoGoal : rawAutoGoal
  if (autoGoal !== 'checkpoint' && autoGoal !== 'substantial' && autoGoal !== 'off') {
    throw fieldError('autoGoal', 'must be "checkpoint", "substantial", or "off"')
  }

  const rawResumeAfterUserStop = record.resumeAfterUserStop
  const resumeAfterUserStop =
    rawResumeAfterUserStop === undefined
      ? DEFAULT_CONFIG.resumeAfterUserStop
      : rawResumeAfterUserStop
  if (resumeAfterUserStop !== 'non-goal' && resumeAfterUserStop !== 'never') {
    throw fieldError('resumeAfterUserStop', 'must be "non-goal" or "never"')
  }

  const rawAssumptionPolicy = record.assumptionPolicy
  const assumptionPolicy =
    rawAssumptionPolicy === undefined ? DEFAULT_CONFIG.assumptionPolicy : rawAssumptionPolicy
  if (assumptionPolicy !== 'operational' && assumptionPolicy !== 'reversible') {
    throw fieldError('assumptionPolicy', 'must be "operational" or "reversible"')
  }

  // Validate the live field once so a bad profile still fails the load.
  boolean('defaultOnPending')
  return Object.freeze({
    enabled: boolean('enabled'),
    resumeAfterRestart,
    resumeAfterUserStop,
    autoGoal,
    autoGoalMinToolCalls: integer('autoGoalMinToolCalls'),
    watchdogSeconds: integer('watchdogSeconds'),
    watchdogGraceSeconds: integer('watchdogGraceSeconds'),
    // Live: an ask answer reads it per decision.
    get defaultOnPending(): boolean {
      return boolean('defaultOnPending')
    },
    assumptionPolicy,
    recovery: resolveRecovery(record.recovery),
    maxSessionResumes: integer('maxSessionResumes'),
    roundExtension: integer('roundExtension'),
    maxRoundExtensions: integer('maxRoundExtensions'),
    hardMaxGoalRounds: integer('hardMaxGoalRounds'),
    blockReview: resolveBlockReview(record.blockReview),
    checkpoint: resolveCheckpoint(record.checkpoint),
  })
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
    return { message: 'goal-continuity config must not be null', path: [] }
  }
  if (!isRecord(raw)) return undefined
  for (const [key, ref] of Object.entries(node.dict ?? {})) {
    if (!Object.hasOwn(raw, key)) continue
    const child = ref as RawSchemaNode
    const childPath = [...path, key]
    const value = raw[key]
    if (value === null && child.meta !== undefined && Object.hasOwn(child.meta, 'default')) {
      return { message: `goal-continuity ${childPath.join('.')} must not be null`, path: childPath }
    }
    if (typeof value === 'number' && !Number.isFinite(value) && child.type === 'number') {
      return {
        message: `goal-continuity ${childPath.join('.')} must be a finite number`,
        path: childPath,
      }
    }
    const issue = configIssue(child, value, childPath)
    if (issue !== undefined) return issue
  }
  return undefined
}

/** A schema integer bounded by the consumer's accepted range. */
function boundedInteger(
  field: keyof typeof CHECKPOINT_INTEGER_RANGES,
): ReturnType<typeof z.number> {
  const [min, max] = CHECKPOINT_INTEGER_RANGES[field]
  return z.number().min(min).max(max).step(1)
}

const configSchema: ReturnType<typeof z.object> = z.object({
  enabled: z.boolean().default(DEFAULT_CONFIG.enabled),
  resumeAfterRestart: z.any(),
  resumeAfterUserStop: z.any(),
  autoGoal: z.any(),
  autoGoalMinToolCalls: z.natural().default(DEFAULT_CONFIG.autoGoalMinToolCalls),
  watchdogSeconds: z.natural().default(DEFAULT_CONFIG.watchdogSeconds),
  watchdogGraceSeconds: z.natural().default(DEFAULT_CONFIG.watchdogGraceSeconds),
  defaultOnPending: z.boolean().default(DEFAULT_CONFIG.defaultOnPending).volatile(),
  assumptionPolicy: z.any(),
  recovery: z.any(),
  maxSessionResumes: z.natural().default(DEFAULT_CONFIG.maxSessionResumes),
  roundExtension: z.natural().default(DEFAULT_CONFIG.roundExtension),
  maxRoundExtensions: z.natural().default(DEFAULT_CONFIG.maxRoundExtensions),
  hardMaxGoalRounds: z.natural().default(DEFAULT_CONFIG.hardMaxGoalRounds),
  blockReview: z.any(),
  checkpoint: z.object({
    automation: z.boolean().default(DEFAULT_CHECKPOINT_CONFIG.automation),
    periodic: z.boolean().default(DEFAULT_CHECKPOINT_CONFIG.periodic),
    enabled: z.boolean().default(DEFAULT_CHECKPOINT_CONFIG.enabled),
    minToolCalls: z.natural().default(DEFAULT_CHECKPOINT_CONFIG.minToolCalls),
    requireWrite: z.boolean().default(DEFAULT_CHECKPOINT_CONFIG.requireWrite),
    maxBlocks: boundedInteger('maxBlocks').default(DEFAULT_CHECKPOINT_CONFIG.maxBlocks),
    enforceParallel: z.boolean().default(DEFAULT_CHECKPOINT_CONFIG.enforceParallel),
    maxMessageChars: boundedInteger('maxMessageChars')
      .default(DEFAULT_CHECKPOINT_CONFIG.maxMessageChars)
      .volatile(),
    stepInterval: z.natural().default(DEFAULT_CHECKPOINT_CONFIG.stepInterval),
    bottleneckAge: z.natural().default(DEFAULT_CHECKPOINT_CONFIG.bottleneckAge),
    laneStaleCheckpoints: boundedInteger('laneStaleCheckpoints')
      .default(DEFAULT_CHECKPOINT_CONFIG.laneStaleCheckpoints)
      .volatile(),
  }),
  speedReview: z.any(),
})

/**
 * Cordis's schema hook. Three decision-time fields are volatile, so a settings
 * write updates them in place: `defaultOnPending` is read per ask answer, and
 * `checkpoint.maxMessageChars` and `laneStaleCheckpoints` are read per
 * checkpoint close and request. `checkpoint.maxBlocks` stays ordinary: the
 * shipped composition sets `checkpoint.automation: false`, so the active close
 * is the workflows `retro` run, whose cached `settings.maxBlocks` owns the
 * refusal budget, and a goal-continuity live edit would reach no consumer. The
 * remaining fields stay ordinary because changing them at runtime cannot be
 * honored (registration-bound switches, mirrored thresholds, timers), and
 * `resolveConfig` still validates every value fail-loud at load. The wrapper
 * refuses an explicit null that a schema default would otherwise turn into the
 * default value.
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

/** Why an automatic resume is suppressed until the next direct user message. */
interface Suppression {
  readonly cause: StopCause
  /** A terminal stop blocks an active goal; a user stop only suppresses. */
  readonly terminal: boolean
  readonly detail: string
  /** The ask call or bottleneck whose own outcome releases this stop. */
  readonly subject?: string
}

/** The cause named in a notice or block. */
type StopCause =
  | 'loop-guard-reset'
  | 'non-goal-stop'
  | 'restart'
  | 'in-process-disarm'
  | 'goal-round-stop'
  | 'user-stop-never'
  | 'user-pause'
  | 'user-clear'
  | 'user-complete'
  | 'model-reported'
  | 'final-hook'
  | 'unknown-hook'
  | 'max-tokens'
  | 'agent-error'
  | 'parent-stop'
  | 'round-limit'
  | 'checkpoint-done'
  | 'checkpoint-user-decision'
  | 'pending-decision'
  | 'no-effect-rounds'
  | 'watchdog'
  | 'setup'

/** Outcome of one attempted automatic resume. */
type ResumeResult = 'resumed' | 'exhausted' | 'failed'

/** Outcome of one cap-extension attempt. */
type CapEdit =
  | { readonly kind: 'edited'; readonly goal: GoalView }
  | { readonly kind: 'resumable'; readonly goal: GoalView }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'failed' }

/** Per-agent supervisor state; the WeakMap and agent/disposed bound its life. */
interface AgentState {
  /** Current turn number, or null before the first observed turn. */
  turn: number | null
  /** Whether the current turn admitted a goal round. */
  goalRound: boolean
  /** Automatic resumes used in this session; never refilled by a goal round. */
  resumes: number
  /** Consecutive goal rounds that made no write, no worker start, and no checkpoint. */
  noEffect: number
  /** Cap extensions used per goal id. */
  extensions: Map<string, number>
  /** Active suppression, cleared only by a direct user message. */
  suppression: Suppression | null
  /** The first observation is a restart and its policy has not been applied yet. */
  restartPending: boolean
  /** Whether the agent has been observed once. */
  observed: boolean
  /** A reconciliation is queued. */
  pending: boolean
  /** The cause the next reconciliation should name. */
  cause: StopCause | null
  /** The blocked goal revision already explained by a native-block refusal. */
  refusal: string | null
  /** The current turn's checkpoint refusal budget. */
  checkpointTurn: CheckpointTurnState | undefined
  /** The turn whose pre-step boundaries `steps` counts. */
  stepTurn: number | undefined
  /** Pre-step boundaries observed in the current turn. */
  steps: number
  /** `steps` when the latest successful checkpoint ran, if one did. */
  checkpointStep: number | undefined
  /** The revision the latest checkpoint call attempted to persist. */
  checkpointRevision: number | undefined
  /** `steps` when the mid-turn trigger last steered. */
  steerStep: number
  /** The last structured outcome of each shell call in this session, by call id. */
  shellOutcomes: Map<string, ShellOutcome>
  /** Epoch ms of the latest settled turn, for the idle watchdog grace. */
  lastSettledAt: number
  /**
   * A restart policy or durable veto left the goal ineligible until a qualifying
   * user event: a direct or question-reply message, or a successful owner resume.
   */
  restartHold: boolean
  /**
   * Counter persistence holds continuation: `unreadable` is re-read and
   * reconciled lazily, and `unsaved` is retried; only durable state releases it.
   */
  counterHold: 'unreadable' | 'unsaved' | null
  /** The latest direct user message, kept for adoption objectives. */
  lastDirect: string | undefined
  /** The turn the loop guard reset, whose automatic follow-up owns the recovery. */
  resetFollowupTurn: number | null
  /** One compaction recovery owns the next turn; every other path waits. */
  recovering: boolean
  /** A recovery waiting for the driver to report idle. */
  recoveryPending: boolean
  /** The terminal cause that recovery will run once the agent is idle. */
  recoveryCause: StopCause | undefined
  /** Tagged starts captured before dispatch, keyed by call id. */
  pendingLaneStarts: Map<string, PendingLaneStart>
  /** Started children not yet joined to their tagged call. */
  observedLaneChildren: Map<
    string,
    { readonly handle: string; readonly runId: string; readonly parentSessionId: string }
  >
  /** Successful worker results, until their start event names the child. */
  laneStartResults: Map<string, string>
  /** Resolved child identities from receipts, until their start event. */
  laneStartReceipts: Map<string, string>
  /** Children that ended before their tagged call could be joined. */
  retiredLaneChildren: Set<string>
  /** Provider run ids of children that ended before joining. */
  retiredLaneRuns: Set<string>
  /** The verified root each writer child held when it ended, by handle. */
  retiredLaneRoots: Map<string, string>
  /** Live lane assignments, keyed by lane key; an exit removes its entry. */
  laneAssignments: Map<string, LaneAssignment>
  /** Restored pending asks this process already re-reviewed. */
  restartReviewed: Set<string>
  /** A restored-ask review is running; reconciliation holds until it settles. */
  restartReviewPending: boolean
  /** Unresolved pending asks held in memory while the durable write is failing. */
  pendingAskHolds: Set<string>
  /** The restart table still needs to run after a restored-ask review. */
  restartPolicyPending: boolean
  /** Reservation ownership by child handle, independent of the lane assignment. */
  laneRootChildren: Map<
    string,
    {
      readonly callId: string
      readonly session: string
      readonly store?: string
      /** The verified linked-worktree root a write lane held. */
      readonly root?: string
    }
  >
  /** Open `/goal` command runs, by id, so a resume can be correlated with its command. */
  ownerCommands: Map<string, number>
  /** The owner resume whose successful command still owes an acknowledgment. */
  ownerResumeClaim: OwnerResumeClaim | undefined
  /** Supervised resumes in flight; their goal transition is never owner-sourced. */
  autoResuming: number
}

/** The acknowledgment one explicit owner resume is about to persist. */
interface OwnerResumeClaim {
  readonly commandId: string
  readonly goalId: string
  readonly revision: number
  /** The one answered ask the resume covers, absent when nothing is held. */
  readonly candidate?: ResumeAckCandidate
}

/** One answered ask a resume could acknowledge, pinned to its observed answer. */
interface ResumeAckCandidate {
  readonly askCallId: string
  readonly questionIds: readonly string[]
  readonly answerSeq: number
  readonly answerDigest: string
}

/** What a shell tool's structured result proves about the command's exit. */
type ShellOutcome = 'success' | 'failure' | 'unreadable'

/** Shell outcomes kept per session; older entries are dropped. */
const MAX_SHELL_OUTCOMES = 32

/** Per-turn close-gate budget; reset at every turn start and cleared at its end. */
interface CheckpointTurnState {
  readonly turn: number
  refusals: number
  /** The UNCHECKED notice already explained this close. */
  unchecked: boolean
}

/** Start the step counter of a turn; in-memory state resets on a new turn. */
function beginStepTurn(state: AgentState, turn: number): void {
  if (state.stepTurn === turn) return
  state.stepTurn = turn
  state.steps = 0
  state.checkpointStep = undefined
  state.steerStep = 0
}

/** The three kinds of hook cancellation a turn can carry. */
type HookCause = 'reset' | 'final' | 'unknown'

/** Only a root session is supervised; forks and subagents are left untouched. */
function isRootAgent(agent: Agent): boolean {
  const header = agent.session.header
  return (
    header.origin !== 'subagent' &&
    (header.delegationDepth ?? 0) === 0 &&
    header.parentSession === undefined
  )
}

/** Classify one hook cancellation by its machine-readable reason prefix. */
function hookCause(reason: TurnEndReason): HookCause | undefined {
  if (reason.kind !== 'aborted' || reason.reason.kind !== 'hook') return undefined
  if (reason.reason.reason.startsWith('loop-guard:reset:')) return 'reset'
  if (reason.reason.reason.startsWith('loop-guard:final:')) return 'final'
  return 'unknown'
}

/** Whether a cause is a specific signal that outranks a generic disarm. */
function isSpecificCause(cause: StopCause): boolean {
  return cause !== 'in-process-disarm' && cause !== 'restart'
}

/** Human-readable cause used by notices and block reasons. */
function causeLabel(cause: StopCause): string {
  switch (cause) {
    case 'loop-guard-reset':
      return 'the loop guard reset'
    case 'non-goal-stop':
      return 'your Stop on a turn that was not a goal round'
    case 'restart':
      return 'a session restart'
    case 'in-process-disarm':
      return 'an in-process disarm'
    case 'goal-round-stop':
      return 'your Stop during a goal round'
    case 'user-stop-never':
      return 'your Stop on a turn that was not a goal round'
    case 'user-pause':
      return 'your pause'
    case 'user-clear':
      return 'your clear'
    case 'user-complete':
      return 'completion'
    case 'model-reported':
      return 'a model-reported blocker'
    case 'final-hook':
      return 'the loop-guard final stop'
    case 'unknown-hook':
      return 'an unrecognized hook cancellation'
    case 'max-tokens':
      return 'the token limit'
    case 'agent-error':
      return 'an agent error'
    case 'parent-stop':
      return 'a parent cancellation'
    case 'round-limit':
      return 'the round limit'
    case 'checkpoint-done':
      return 'the last work checkpoint declaring the objective done'
    case 'checkpoint-user-decision':
      return 'the last work checkpoint naming a user decision'
    case 'pending-decision':
      return 'a question waiting for the user'
    case 'no-effect-rounds':
      return 'two consecutive goal rounds without effect'
    case 'watchdog':
      return 'the idle watchdog'
    case 'setup':
      return 'goal setup'
  }
}

/** Bound one string without splitting a multi-byte code point. */
function bound(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1))}…`
}

/** Exact current ref for one goal view. */
function goalRef(goal: GoalView): GoalRef {
  return { id: goal.id, revision: goal.revision }
}

/** Whether a rejected mutation is a compare-and-set stale reference. */
function isStale(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'GOAL_STALE_REVISION'
  )
}

/** Build one frozen, bounded, non-waking notice. */
function createNotice(text: string, summary: string, max = NOTICE_TEXT_MAX_CHARS): UserMessage {
  return Object.freeze({
    id: randomUUID() as MessageId,
    role: 'user',
    content: Object.freeze([{ type: 'text' as const, text: bound(text, max) }]),
    source: Object.freeze({
      kind: 'goal-continuity' as const,
      form: 'notice' as const,
      summary: bound(summary, CONTEXT_SUMMARY_MAX_CHARS),
    }),
  })
}

/** Deliver one non-waking notice; a disposed agent fails open. */
function deliverNotice(agent: Agent, text: string, summary: string, max?: number): void {
  try {
    agent.inject(createNotice(text, summary, max))
  } catch {
    // A disposed agent simply receives no notice.
  }
}

/**
 * Independent block review: one of two bounded model calls in this plugin. It
 * reviews one proposed `blocked` update and returns a tool-call decision; it
 * never starts, continues, or cancels a turn and never mutates the goal.
 */

/** Read-only tools the reviewer preset mounts and the child-scope allowlist admits. */
const REVIEWER_TOOLS = Object.freeze(['read', 'grep', 'glob'])

/** Local workspace state: goal-scoped review records and the grant ledger. */
const BLOCK_REVIEW_DIR = join('.dsh', 'goal-continuity', 'block-review')
const GRANTS_PATH = join('.dsh', 'goal-continuity', 'grants.json')

/** Bounds for the evidence bundle and the model-facing strings. */
const MAX_TOOL_ARGUMENT_CHARS = 400
const MAX_TOOL_RESULT_CHARS = 500
const MAX_TOOL_CALLS_PER_ROUND = 8
const EVIDENCE_ROUNDS = 3
const MAX_EVIDENCE_USER_MESSAGES = 5
const MAX_USER_MESSAGE_CHARS = 800
const MAX_RUNTIME_POLICY_CHARS = 600
const MAX_INSTRUCTIONS_CHARS = 6000
const MAX_GRANTS_CHARS = 4000
const MAX_REVIEW_PROMPT_CHARS = 24_000
const MAX_VERDICT_EVIDENCE = 5
const MAX_VERDICT_EVIDENCE_CHARS = 300
const MAX_REVIEW_ACTION_CHARS = 400
const MAX_DENY_REASON_CHARS = 1200
const MAX_SUBJECT_CHARS = 2000

/** Visible error codes: a denial names its cause and the record. */
const REJECTED_CODE = 'GOAL_BLOCK_REVIEW_REJECTED'
const QUESTION_REJECTED_CODE = 'GOAL_QUESTION_REVIEW_REJECTED'
const DECISION_REJECTED_CODE = 'GOAL_DECISION_ALREADY_ASKED'
const UNAVAILABLE_CODE = 'GOAL_BLOCK_REVIEW_UNAVAILABLE'
const REVIEW_ERROR_CODE = 'GOAL_BLOCK_REVIEW_ERROR'
const EXHAUSTED_CODE = 'GOAL_BLOCK_REVIEW_EXHAUSTED'

/** What one review judges: a proposed block or a goal-round question. */
type ReviewSubject = 'block' | 'question'

/** The reviewer's read-only preset id, selected only by this gate. */
const REVIEW_LABEL = 'goal-block-review'

/** Scope-restriction failures are configuration problems, not review errors. */
const SCOPE_FAILURE_PREFIX = 'goal-continuity: reviewer scope restriction failed'

/** Bundled reviewer instructions; resolved beside `lib/index.js`, read lazily. */
const assetsDirectory = fileURLToPath(new URL('../assets', import.meta.url))

/** One reviewer execution target, kept in the record without machine paths. */
interface ReviewTarget {
  readonly provider: string
  readonly model?: string
  readonly reasoningEffort?: string
  readonly preset: string
}

/** Where a reversible operational default acts. */
type QuestionResource = 'workspace' | 'granted'

/** The reviewer's classification of an allowed agent-initiated question. */
type QuestionClassification =
  | { readonly kind: 'user-only' }
  | {
      readonly kind: 'operational'
      readonly default: string
      readonly reversible: boolean
      readonly resource: QuestionResource
    }

/** The strict verdict the reviewer must return. */
interface ReviewVerdict {
  readonly verdict: 'blocker' | 'not-blocker'
  readonly userAction?: string
  readonly nextStep?: string
  readonly evidence: readonly string[]
  readonly confidence?: string
  readonly classification?: QuestionClassification
}

/** The outcome of one attempted review. */
type ReviewOutcome =
  | { readonly kind: 'reviewed'; readonly verdict: ReviewVerdict; readonly target: ReviewTarget }
  | { readonly kind: 'unavailable'; readonly detail: string }
  | { readonly kind: 'error'; readonly detail: string; readonly started: boolean }

/** One tool call and its bounded result inside one goal round. */
interface EvidenceCall {
  readonly name: string
  readonly arguments: string
  result: string
}

/** One of the last goal rounds admitted before the block proposal. */
interface EvidenceRound {
  readonly round: number
  readonly calls: readonly EvidenceCall[]
}

/** The bounded, redacted evidence bundle; never contains the raw workspace path. */
interface ReviewEvidence {
  readonly objective: string
  readonly subject: string
  readonly rounds: readonly EvidenceRound[]
  readonly userMessages: readonly string[]
  readonly runtimePolicy: string
  readonly workspaceInstructions: string
  readonly grants: string
}

/** What the current open turn says about the block proposal. */
interface OpenTurn {
  readonly directMessages: readonly string[]
  /** Whether the turn itself was opened by a direct user message, not a later one. */
  readonly openedByDirectUser: boolean
  readonly goalRound: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** One line of failure detail, bounded for a record or a notice. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Read one optional service without failing the host when it is not mounted. */
function optionalService<T>(ctx: Context, name: string): T | undefined {
  try {
    return (ctx as unknown as { get(key: string): unknown }).get(name) as T | undefined
  } catch {
    return undefined
  }
}

/** Read the current goal without letting a goal-domain failure reach the gate. */
function readCurrentGoal(ctx: Context, agent: Agent): GoalView | undefined {
  try {
    return ctx.goals.get(agent)
  } catch {
    return undefined
  }
}

/** The compaction service's one explicit idle-session request, read structurally. */
// shortcut: compaction is optional and not a package dependency; upgrade when the
// Harness exposes a stable importable compaction client for plugins.
interface CompactionRuntime {
  compactNow(agent: unknown, signal: AbortSignal): Promise<unknown>
}

/** Text of one model-facing message. */
function messageText(message: UserMessage): string {
  return message.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
}

/** The session's committed events, or an empty list when the log is unavailable. */
function sessionEvents(agent: Agent): readonly SessionEvent[] {
  try {
    return agent.session.snapshotEvents()
  } catch {
    return []
  }
}

/** The current workspace directory, with the session header as the fallback. */
function workspaceFor(ctx: Context, agent: Agent): string {
  const service = optionalService<WorkingDirectoryService>(ctx, 'workingDirectory')
  if (service !== undefined) {
    try {
      return service.get(agent.session)
    } catch {
      // Fall through to the durable header.
    }
  }
  return agent.session.header.cwd ?? process.cwd()
}

/** Continuity records stay at the session's creation directory, not the mutable cwd. */
function sessionRootsPath(): string {
  return join(homedir(), '.dsh-setup', 'goal-continuity-session-roots.json')
}

function readSessionRoot(sessionId: string): string | undefined {
  try {
    const value = JSON.parse(readFileSync(sessionRootsPath(), 'utf8')) as {
      roots?: Record<string, unknown>
    }
    const root = value.roots?.[sessionId]
    return typeof root === 'string' && isAbsolute(root) ? root : undefined
  } catch {
    return undefined
  }
}

function rememberSessionRoot(sessionId: string, root: string): void {
  if (!isAbsolute(root)) return
  let roots: Record<string, string> = {}
  try {
    const value = JSON.parse(readFileSync(sessionRootsPath(), 'utf8')) as {
      roots?: Record<string, unknown>
    }
    for (const [id, path] of Object.entries(value.roots ?? {})) {
      if (typeof path === 'string' && isAbsolute(path)) roots[id] = path
    }
  } catch {
    roots = {}
  }
  const entries = Object.entries(roots).filter(([id]) => id !== sessionId)
  roots = Object.fromEntries([...entries.slice(-499), [sessionId, root]])
  const file = sessionRootsPath()
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${randomUUID()}.tmp`
  writeFileSync(temporary, `${JSON.stringify({ version: 1, roots })}\n`, 'utf8')
  renameSync(temporary, file)
}

function stateWorkspaceFor(ctx: Context, agent: Agent): string {
  const cwd = agent.session.header.cwd
  if (typeof cwd === 'string' && cwd !== '') return cwd
  const mapped = readSessionRoot(agent.session.id)
  if (mapped !== undefined) return mapped
  const current = workspaceFor(ctx, agent)
  rememberSessionRoot(agent.session.id, current)
  return current
}

/** True when a quoted value looks like an absolute machine path. */
function quotedPathShape(body: string): boolean {
  const unescaped = body.replaceAll('\\\\', '\\')
  const slashUnc =
    body.startsWith('//') && body.split('/').filter((part) => part !== '').length >= 2
  const backslashUnc = /^\\\\[^\\]+\\.+/u.test(body) || /^\\\\[^\\]+\\.+/u.test(unescaped)
  return (
    slashUnc ||
    backslashUnc ||
    body.startsWith('/') ||
    /^[A-Za-z]:[\\/]/u.test(body) ||
    /^[A-Za-z]:[\\/]/u.test(unescaped)
  )
}

/** Replace machine paths and obvious credentials before any evidence leaves the workspace. */
function redact(text: string, workspace: string): string {
  let output = text
  for (const candidate of [workspace, workspace.replaceAll('\\', '/')]) {
    if (candidate !== '') output = output.split(candidate).join('[workspace]')
  }
  return (
    output
      // Credentials first: a path rule consumes the rest of the line and can
      // remove the closing quote a quoted credential pattern needs. A quoted
      // JSON key that names a credential is redacted whatever its prefix
      // (access_token, client_secret, X-Api-Key, ...).
      .replace(
        /"([^"\\]*(?:secret|token|key|password|passwd|credential)[^"\\]*)("\s*:\s*)"(?:[^"\\]|\\.)*"/giu,
        (_match, key: string, separator: string) => `"${key}"${separator}"[redacted]"`,
      )
      // The same rule for a JSON block nested inside a command argument, where
      // the inner quotes arrive escaped as \" .
      .replace(
        /\\"([^"\\]*(?:secret|token|key|password|passwd|credential)[^"\\]*)\\"\s*:\s*\\"(?:[^"\\]|\\.)*?\\"/giu,
        (_match, key: string) => `\\"${key}\\" : \\"[redacted]\\"`,
      )
      .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/gu, '[redacted]')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, 'Bearer [redacted]')
      // Scheme-prefixed authorization values (Basic, Digest, Token, ...).
      .replace(/\bAuthorization\s*:\s*[A-Za-z]+\s+[^\s,;]+/giu, 'Authorization: [redacted]')
      // Credentials embedded in a URL's authority (https://user:pass@host).
      .replace(/(?<=\/\/)[^\s/"@<>]+@/gu, '[redacted]@')
      // The closing delimiter must match the opening one, so a value may contain
      // the other quote (for example a double-quoted "don't-SECRET").
      .replace(
        /\b((?:access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|api[_-]?key|token|password|passwd|secret)\\?["']?\s*[:=]\s*)(\\?)"(?:[^"\\]|\\.)*\\?"/giu,
        '$1[redacted]',
      )
      .replace(
        /\b((?:access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|api[_-]?key|token|password|passwd|secret)\\?["']?\s*[:=]\s*)(\\?)'(?:[^'\\]|\\.)*\\?'/giu,
        '$1[redacted]',
      )
      .replace(
        /\b((?:access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|api[_-]?key|token|password|passwd|secret))\b\s*[:=]\s*[^\s,;]+/giu,
        '$1=[redacted]',
      )
      // A credential flag followed by a space-separated value, quoted or not
      // (--token VALUE, --api-key "VALUE", --client-secret 'VALUE').
      .replace(
        /(\s--?[A-Za-z0-9_-]*(?:token|secret|password|passwd|key)[A-Za-z0-9_-]*\s+)(\\?"(?:[^"\\]|\\.)*\\?"|'[^']*'|\S+)/giu,
        '$1[redacted]',
      )
      .replace(
        /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gu,
        '[redacted private key]',
      )
      // Last resort for any quoting depth: a credential-like key followed by
      // ':' or '=' redacts the rest of its value span, so a nested or escaped
      // JSON block cannot smuggle a secret past the structured rules.
      .replace(
        /\b([A-Za-z0-9_-]*(?:secret|token|password|passwd|credential|key|auth)[A-Za-z0-9_-]*)\b[^\r\n]{0,60}?[:=][^\r\n]*/giu,
        '$1=[redacted]',
      )
      // A quoted absolute path (slash UNC, backslash UNC, single-slash POSIX,
      // or drive) is redacted whole; the body may contain spaces, the other
      // quote and any Unicode character, so a double-quoted "Team's
      // PRIVATE_ACCOUNT" path cannot leak its suffix. Both the raw and the
      // JSON-unescaped backslash forms are recognized. A quoted scheme URL
      // starts with a letter and is skipped.
      .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gu, (quoted) => {
        const body = quoted.slice(1, -1)
        return quotedPathShape(body) ? `${quoted[0]}[path]${quoted[0]}` : quoted
      })
      // A quoted value inside a command string is delimited by JSON escapes.
      .replace(/\\"((?:[^"\\]|\\.)*?)\\"/gu, (match, body: string) =>
        quotedPathShape(body) ? '\\"[path]\\"' : match,
      )
      // A single-quoted path inside a JSON-encoded command string.
      .replace(/'((?:[^'\\]|\\.)*)'/gu, (match, body: string) =>
        quotedPathShape(body) ? "'[path]'" : match,
      )
      // An unquoted absolute-path start redacts the rest of the line before a
      // specific rule can stop halfway and leave a suffix, so a share,
      // directory, or file name with a space, a quote or Unicode cannot leak.
      // The lookbehind keeps scheme URLs, relative segments and ratios out.
      .replace(/(?<![A-Za-z0-9.:\\/])(?:[A-Za-z]:[\\/]|\/\/|\\\\|\/)[^\r\n]{2,}/gu, '[path]')
      // A POSIX path glued to a status prefix (ENOENT:/data/...) keeps its
      // colon, while a scheme URL's // right after the colon is skipped.
      .replace(/(?<=[A-Za-z]):\/(?!\/)[^\r\n]{2,}/gu, ':[path]')
      // A drive path needs a non-word boundary before the letter, so a URL's
      // scheme (https://) is not mistaken for one. It runs to the closing quote
      // or the line end so a directory with a space cannot leak its suffix.
      .replace(/(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\r\n"']*/gu, '[path]')
      // Slash-form UNC: //server/share/... needs a boundary that a URL's // has
      // not; it runs to the closing quote or the line end, so Unicode segments
      // and spaces are covered.
      .replace(/(?<![A-Za-z0-9.:])\/\/[^\r\n"']+/gu, '[path]')
      // Backslash UNC up to the closing quote or the line end, so a share with
      // spaces cannot leak its suffix.
      .replace(/\\\\[^\r\n"']+/gu, '[path]')
      .replace(
        /\/(?:home|Users|tmp|var|etc|opt|srv|mnt|root|private|Volumes)\/[^\s"'`<>|\r\n]*/gu,
        '[path]',
      )
      // Bounded general absolute POSIX path; the lookbehind keeps URLs, //UNC,
      // relative segments, ratios, and drive paths out of it. A negated class
      // keeps Unicode segments inside the match.
      .replace(/(?<![A-Za-z0-9.:/])(?:\/[^\s"'`<>|\r\n]{1,120}){2,8}\/?/gu, '[path]')
  )
}

/** Read a bounded text file; a missing file is a named absence, not an error. */
function readBoundedFile(path: string, max: number): string {
  try {
    return readFileSync(path, 'utf8').slice(0, max)
  } catch {
    return '(missing)'
  }
}

/** The current open turn's direct user messages and whether this is the exact goal round. */
function openTurn(agent: Agent, goal: GoalView): OpenTurn {
  const events = sessionEvents(agent)
  let start = 0
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index]?.type === 'turn/start') {
      start = index
      break
    }
  }
  const directMessages: string[] = []
  let openedByDirectUser = false
  let opened = false
  let goalRound = false
  for (let index = start; index < events.length; index += 1) {
    const event = events[index]
    if (event === undefined || event.type !== 'user/message') continue
    const kind: string = event.data.source.kind
    // The opener is the first non-context message: a notification or settlement
    // turn stays agent-initiated even when a direct message arrives later.
    if (kind !== 'runtime-context') {
      if (!opened) {
        opened = true
        openedByDirectUser = kind === 'user' || kind === 'user-question-reply'
      }
    }
    if (kind === 'user') {
      directMessages.push(bound(messageText(event.data), MAX_USER_MESSAGE_CHARS))
    } else if (
      kind === 'goal' &&
      (event.data.source as { goalId?: string }).goalId === goal.id &&
      (event.data.source as { revision?: number }).revision === goal.revision &&
      (event.data.source as { round?: number }).round === goal.roundsStarted
    ) {
      goalRound = true
    }
  }
  return { directMessages: directMessages.slice(-3), openedByDirectUser, goalRound }
}

/** Bounded explicit block-request vocabulary; anything else is reviewed. */
const EXPLICIT_BLOCK_PATTERNS = [
  /\b(?:please\s+)?(?:mark|report|declare|call|set)\s+(?:(?:the|this|it|my|our)\s+)*(?:goal\s+)?(?:as\s+)?(?:blocked|a blocker)\b/iu,
  /\b(?:the|this)\s+goal\s+(?:is|should be|can be)\s+(?:marked\s+)?(?:blocked|a blocker)\b/iu,
  /\byou\s+(?:can|may|should)\s+(?:mark|report|declare)\s+(?:it|the goal)\s+(?:as\s+)?blocked\b/iu,
  /\b(?:block|stop)\s+(?:the|this)\s+goal\b/iu,
]

/**
 * A negated, conditional, or quoted block phrase is not a request to block:
 * those turns are reviewed, so only an affirmative unconditional request bypasses.
 */
const NON_AFFIRMATIVE_BLOCK_REQUEST =
  /\b(?:not|never|no|none|unless|if|except|without|avoid|instead|don'?t|doesn'?t|didn'?t|shouldn'?t|mustn'?t|won'?t|can'?t|cannot)\b/iu
const QUOTED_SEGMENT = /"[^"]*"|'[^']*'|“[^”]*”|‘[^’]*’|`[^`]*`/gu

/** Whether the open turn explicitly requested the block (a bounded text check). */
function explicitBlockRequest(messages: readonly string[]): boolean {
  return messages.some((message) => {
    const text = message.replace(QUOTED_SEGMENT, ' ')
    return (
      !NON_AFFIRMATIVE_BLOCK_REQUEST.test(text) &&
      EXPLICIT_BLOCK_PATTERNS.some((pattern) => pattern.test(text))
    )
  })
}

/** Format one tool result's text blocks. */
function toolResultText(event: Extract<SessionEvent, { type: 'tool/result' }>): string {
  return event.data.message.content
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('\n')
}

/** The runtime permission policy from one runtime-context snapshot message. */
function runtimePolicyFrom(message: UserMessage, workspace: string): string {
  const source = message.source as unknown as {
    form?: string
    sections?: ReadonlyArray<{ name?: string; text?: string }>
  }
  if (source.form === 'snapshot' && Array.isArray(source.sections)) {
    const parts = source.sections
      .filter((section) =>
        /sandbox|permission|policy|approval|file/iu.test(
          `${section.name ?? ''} ${section.text ?? ''}`,
        ),
      )
      .map((section) => section.text ?? '')
      .filter((text) => text !== '')
    if (parts.length > 0) {
      return bound(redact(parts.join('\n'), workspace), MAX_RUNTIME_POLICY_CHARS)
    }
  }
  return bound(redact(messageText(message), workspace), MAX_RUNTIME_POLICY_CHARS)
}

/** Build the bounded, redacted evidence bundle from the session log and workspace files. */
function buildEvidence(
  agent: Agent,
  goal: GoalView,
  subject: string,
  workspace: string,
): ReviewEvidence {
  const events = sessionEvents(agent)
  const buckets = new Map<number, EvidenceCall[]>()
  const called = new Map<string, EvidenceCall>()
  let round: number | undefined
  const userMessages: string[] = []
  let runtimePolicy = '(not found)'

  for (const event of events) {
    if (event.type === 'turn/start') {
      round = undefined
      continue
    }
    if (event.type === 'user/message') {
      const source = event.data.source
      const sourceKind = (source as { kind: string }).kind
      if (sourceKind === 'runtime-context') {
        runtimePolicy = runtimePolicyFrom(event.data, workspace)
        continue
      }
      if (source.kind === 'goal') {
        if (source.goalId !== goal.id) {
          round = undefined
          continue
        }
        round = source.round
        if (!buckets.has(round)) buckets.set(round, [])
        continue
      }
      if (source.kind === 'user') {
        round = undefined
        userMessages.push(bound(redact(messageText(event.data), workspace), MAX_USER_MESSAGE_CHARS))
      }
      continue
    }
    if (event.type === 'tool/call' && round !== undefined) {
      const calls = buckets.get(round)
      if (calls !== undefined) {
        const call: EvidenceCall = {
          name: bound(event.data.name, 80),
          arguments: bound(redact(event.data.arguments, workspace), MAX_TOOL_ARGUMENT_CHARS),
          result: '',
        }
        calls.push(call)
        called.set(event.data.callId, call)
      }
      continue
    }
    if (event.type === 'tool/result') {
      const call = called.get(event.data.message.toolCallId)
      if (call !== undefined && call.result === '') {
        call.result = bound(redact(toolResultText(event), workspace), MAX_TOOL_RESULT_CHARS)
      }
    }
  }

  const rounds = [...buckets.entries()]
    .filter(([number]) => number <= goal.roundsStarted)
    .sort(([left], [right]) => left - right)
    .slice(-EVIDENCE_ROUNDS)
    .map(([number, calls]) => ({
      round: number,
      calls: calls.slice(-MAX_TOOL_CALLS_PER_ROUND),
    }))

  return {
    objective: bound(redact(goal.objective, workspace), 2000),
    subject: bound(redact(subject, workspace), MAX_SUBJECT_CHARS),
    rounds,
    userMessages: userMessages.slice(-MAX_EVIDENCE_USER_MESSAGES),
    runtimePolicy,
    workspaceInstructions: redact(
      readBoundedFile(join(workspace, 'AGENTS.md'), MAX_INSTRUCTIONS_CHARS),
      workspace,
    ),
    grants: redact(readBoundedFile(join(workspace, GRANTS_PATH), MAX_GRANTS_CHARS), workspace),
  }
}

/** SHA-256 over the objective, the subject kind and text, and the redacted evidence bundle. */
function evidenceDigest(
  objective: string,
  subjectKind: ReviewSubject,
  subject: string,
  evidence: ReviewEvidence,
  decisionDigest?: string,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        objective,
        subjectKind,
        subject,
        ...(decisionDigest === undefined ? {} : { decisionDigest }),
        rounds: evidence.rounds,
        userMessages: evidence.userMessages,
        runtimePolicy: evidence.runtimePolicy,
        workspaceInstructions: evidence.workspaceInstructions,
        grants: evidence.grants,
      }),
    )
    .digest('hex')
}

/** The JSON-normalized, bounded, redacted call arguments a question review judges. */
function questionSubject(argumentsValue: unknown, workspace: string): string {
  return bound(redact(JSON.stringify(argumentsValue) ?? '', workspace), MAX_SUBJECT_CHARS)
}

/** Whether every decision-bearing question field survived redaction and the display bound. */
function questionSubjectComplete(argumentsValue: unknown, workspace: string): boolean {
  const raw = JSON.stringify(argumentsValue) ?? ''
  const redacted = redact(raw, workspace)
  return redacted === raw && redacted === bound(redacted, MAX_SUBJECT_CHARS)
}

/** Canonical, trimmed, key-sorted JSON for the complete decision-bearing fields. */
function canonicalDecisionValue(value: unknown): unknown {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) return value.map(canonicalDecisionValue)
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalDecisionValue(value[key])]),
    )
  }
  return value
}

/** The decision fields of one `ask_user_question` call, excluding wait timing. */
function decisionFieldsOf(argumentsValue: unknown): unknown {
  if (isRecord(argumentsValue) && argumentsValue.questions !== undefined) {
    return canonicalDecisionValue({ questions: argumentsValue.questions })
  }
  return canonicalDecisionValue(argumentsValue)
}

/** The complete canonical decision digest; taken before any display truncation. */
function decisionDigestOf(argumentsValue: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(decisionFieldsOf(argumentsValue)))
    .digest('hex')
}

/** Question classifications this process obtained from a host-run review. */
interface ReviewTrust {
  readonly keys: Set<string>
  readonly digests: Set<string>
  readonly classifications: Map<string, string>
}

const reviewTrust = new WeakMap<Context, ReviewTrust>()

function classificationFingerprint(classification: QuestionClassification | undefined): string {
  return classification?.kind === 'operational'
    ? `${classification.kind}\u0000${classification.default}\u0000${String(classification.reversible)}\u0000${classification.resource}`
    : (classification?.kind ?? '')
}

function reviewTrustFor(ctx: Context): ReviewTrust {
  let trust = reviewTrust.get(ctx)
  if (trust === undefined) {
    trust = { keys: new Set(), digests: new Set(), classifications: new Map() }
    reviewTrust.set(ctx, trust)
  }
  return trust
}

function questionReviewKey(
  goalId: string,
  askCallId: string,
  digest: string,
  decisionDigest: string,
  classification?: QuestionClassification,
): string {
  return [
    goalId,
    askCallId,
    digest,
    decisionDigest,
    classification?.kind ?? '',
    classification?.kind === 'operational' ? classification.default : '',
    classification?.kind === 'operational' ? String(classification.reversible ?? '') : '',
    classification?.kind === 'operational' ? classification.resource : '',
  ].join('\u0000')
}

/** One persisted question-review classification, keyed by its ask call id. */
interface QuestionReviewRecord {
  readonly version: 1
  readonly goalId: string
  readonly revision: number
  readonly askCallId: string
  readonly digest: string
  readonly decisionDigest: string
  readonly reviewed: boolean
  readonly classification?: QuestionClassification
  /** The goal epoch the review was produced under; a later material change re-reviews. */
  readonly epoch?: GoalEpoch
  /** The standing-grant ledger the reviewer saw, re-read before confirming a `granted` default. */
  readonly grantsDigest?: string
  readonly auth?: string
  readonly at: string
}

function reviewKeyPath(): string {
  return join(homedir(), '.dsh-setup', 'goal-continuity-review.key')
}

let cachedReviewKey: Buffer | undefined

function reviewKey(): Buffer {
  if (cachedReviewKey !== undefined) return cachedReviewKey
  const file = reviewKeyPath()
  try {
    const raw = readFileSync(file, 'utf8').trim()
    if (!/^[a-f0-9]{64}$/u.test(raw)) throw new Error('invalid goal-continuity review key')
    cachedReviewKey = Buffer.from(raw, 'hex')
    return cachedReviewKey
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const generated = randomBytes(32).toString('hex')
  try {
    const fd = openSync(file, 'wx', 0o600)
    try {
      writeSync(fd, `${generated}\n`)
    } finally {
      closeSync(fd)
    }
    cachedReviewKey = Buffer.from(generated, 'hex')
    return cachedReviewKey
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const raw = readFileSync(file, 'utf8').trim()
    if (!/^[a-f0-9]{64}$/u.test(raw)) throw new Error('invalid goal-continuity review key')
    cachedReviewKey = Buffer.from(raw, 'hex')
    return cachedReviewKey
  }
}

function reviewPayload(record: QuestionReviewRecord): string {
  return JSON.stringify({
    goalId: record.goalId,
    askCallId: record.askCallId,
    digest: record.digest,
    decisionDigest: record.decisionDigest,
    reviewed: record.reviewed,
    classification: record.classification ?? null,
    // The epoch and grant ledger gate an assumption, so they are signed too.
    epoch: record.epoch ?? null,
    grantsDigest: record.grantsDigest ?? null,
  })
}

function reviewSignature(record: QuestionReviewRecord): string {
  return createHmac('sha256', reviewKey())
    .update(`goal-continuity/question-review\n${reviewPayload(record)}`)
    .digest('hex')
}

function reviewAuthentic(record: QuestionReviewRecord): boolean {
  if (typeof record.auth !== 'string' || !/^[a-f0-9]{64}$/u.test(record.auth)) return false
  try {
    const expected = Buffer.from(reviewSignature(record), 'hex')
    const actual = Buffer.from(record.auth, 'hex')
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}

function questionReviewDirectory(workspace: string, goalId: string): string {
  return join(recordDirectory(workspace, goalId), 'questions')
}

function questionReviewPathFor(workspace: string, goalId: string, callId: string): string {
  return join(questionReviewDirectory(workspace, goalId), `${goalDirectoryName(callId)}.json`)
}

/** Persist the authenticated question classification for checkpoint write-time checks. */
function writeQuestionReview(
  workspace: string,
  goal: GoalView,
  askCallId: string,
  digest: string,
  decisionDigest: string,
  reviewed: boolean,
  classification?: QuestionClassification,
  context?: { readonly epoch?: GoalEpoch; readonly grantsDigest?: string },
): void {
  const record: QuestionReviewRecord = {
    version: 1,
    goalId: goal.id,
    revision: goal.revision,
    askCallId,
    digest,
    decisionDigest,
    reviewed,
    ...(classification === undefined ? {} : { classification }),
    ...(context?.epoch === undefined ? {} : { epoch: context.epoch }),
    ...(context?.grantsDigest === undefined ? {} : { grantsDigest: context.grantsDigest }),
    at: new Date().toISOString(),
  }
  writeStateRecord(questionReviewPathFor(workspace, goal.id, askCallId), {
    ...record,
    auth: reviewSignature(record),
  })
}

/** Read one persisted question classification; absent or malformed is no record. */
function readQuestionReview(
  workspace: string,
  goalId: string,
  askCallId: string,
): QuestionReviewRecord | undefined {
  const value = readStateRecord<QuestionReviewRecord>(
    questionReviewPathFor(workspace, goalId, askCallId),
  )
  if (
    value === undefined ||
    value.goalId !== goalId ||
    value.askCallId !== askCallId ||
    typeof value.digest !== 'string' ||
    typeof value.decisionDigest !== 'string' ||
    value.reviewed !== true ||
    !reviewAuthentic(value)
  ) {
    return undefined
  }
  const classification = storedQuestionClassification(value.classification)
  return { ...value, ...(classification === undefined ? {} : { classification }) }
}

/** One provisional or answerable decision the duplicate guard remembers. */
interface DecisionGuardEntry {
  readonly key: string
  readonly decisionDigest: string
  readonly askCallId: string
  readonly bottleneckId?: string
  phase: 'reserved' | 'pending' | 'outcome'
  /** Question ids already covered by a successful amendment. */
  settledIds?: string[]
  /** An assumed decision stays answerable until its ask expires. */
  answerable?: boolean
  readonly at: string
}

/** The goal's bounded decision-guard ledger. */
interface DecisionGuardRecord {
  readonly version: 1
  entries: DecisionGuardEntry[]
}

const MAX_DECISION_GUARD_ENTRIES = 50

function decisionGuardPath(workspace: string, goalId: string): string {
  return join(recordDirectory(workspace, goalId), 'decisions.json')
}

/** Read the guard ledger, dropping malformed entries instead of failing the gate. */
function readDecisionGuard(workspace: string, goalId: string): DecisionGuardRecord {
  const value = readStateRecord<DecisionGuardRecord>(decisionGuardPath(workspace, goalId))
  const entries = Array.isArray(value?.entries)
    ? value.entries.filter(
        (entry): entry is DecisionGuardEntry =>
          isRecord(entry) &&
          typeof entry.key === 'string' &&
          typeof entry.decisionDigest === 'string' &&
          typeof entry.askCallId === 'string' &&
          (entry.phase === 'reserved' || entry.phase === 'pending' || entry.phase === 'outcome') &&
          (entry.settledIds === undefined ||
            (Array.isArray(entry.settledIds) &&
              entry.settledIds.every((id) => typeof id === 'string'))) &&
          (entry.answerable === undefined || typeof entry.answerable === 'boolean'),
      )
    : []
  return { version: 1, entries }
}

function writeDecisionGuard(
  workspace: string,
  goalId: string,
  record: DecisionGuardRecord,
): boolean {
  const open = record.entries.filter(
    (entry) => entry.phase !== 'outcome' || entry.answerable === true,
  )
  if (open.length > MAX_DECISION_GUARD_ENTRIES) return false
  // Evict settled outcomes only; live and still-answerable waits are protected.
  const keep = MAX_DECISION_GUARD_ENTRIES - open.length
  const evictable = record.entries.filter(
    (entry) => entry.phase === 'outcome' && entry.answerable !== true,
  )
  const settled = evictable.slice(-keep)
  const entries = record.entries.filter((entry) => open.includes(entry) || settled.includes(entry))
  return writeStateRecord(decisionGuardPath(workspace, goalId), { version: 1, entries })
}

/** The canonical key: the complete decision digest plus the current bottleneck id. */
function decisionGuardKey(decisionDigest: string, bottleneckId: string | undefined): string {
  return createHash('sha256')
    .update(`${decisionDigest}\u0000${bottleneckId ?? ''}`)
    .digest('hex')
}

/**
 * Reserve one provisional decision before dispatch. False means a reservation
 * or recorded outcome already covers this exact decision.
 */
function reserveDecisionGuard(
  workspace: string,
  goalId: string,
  entry: {
    readonly key: string
    readonly decisionDigest: string
    readonly askCallId: string
    readonly bottleneckId?: string
  },
): boolean {
  const record = readDecisionGuard(workspace, goalId)
  if (record.entries.some((existing) => existing.key === entry.key)) return false
  record.entries.push({
    ...entry,
    phase: 'reserved',
    at: new Date().toISOString(),
  })
  return writeDecisionGuard(workspace, goalId, record)
}

/** Promote a reservation after the ask returned successfully. */
function promoteDecisionGuard(
  workspace: string,
  goalId: string,
  askCallId: string,
  phase: 'pending' | 'outcome',
): void {
  const record = readDecisionGuard(workspace, goalId)
  let changed = false
  for (const entry of record.entries) {
    if (entry.askCallId !== askCallId || entry.phase === 'outcome') continue
    if (phase === 'outcome' || entry.phase === 'reserved') {
      entry.phase = phase
      changed = true
    }
  }
  if (changed) writeDecisionGuard(workspace, goalId, record)
}

/** Fold one amendment's question ids into the reservation; settle only when all landed. */
function settleDecisionGuardOutcome(
  workspace: string,
  goalId: string,
  askCallId: string,
  covered: readonly string[],
  asked: readonly string[],
  answerable: boolean,
): void {
  const record = readDecisionGuard(workspace, goalId)
  let changed = false
  for (const entry of record.entries) {
    if (entry.askCallId !== askCallId) continue
    const settled = new Set(entry.settledIds ?? [])
    for (const id of covered) settled.add(id)
    const next = [...settled]
    if (JSON.stringify(next) !== JSON.stringify(entry.settledIds ?? [])) {
      entry.settledIds = next
      changed = true
    }
    if (
      asked.length > 0 &&
      asked.every((id) => settled.has(id)) &&
      (entry.phase !== 'outcome' || entry.answerable !== answerable)
    ) {
      entry.phase = 'outcome'
      entry.answerable = answerable
      changed = true
    }
  }
  if (changed) writeDecisionGuard(workspace, goalId, record)
}

/** Release a reservation after a denial, cancellation, or failure. */
function releaseDecisionGuard(workspace: string, goalId: string, askCallId: string): void {
  const record = readDecisionGuard(workspace, goalId)
  const entries = record.entries.filter(
    (entry) => entry.askCallId !== askCallId || entry.phase !== 'reserved',
  )
  if (entries.length !== record.entries.length) {
    writeDecisionGuard(workspace, goalId, { ...record, entries })
  }
}

/**
 * Reconcile provisional reservations on restart: no durable dispatch evidence
 * releases one; an askable or answered result promotes it.
 */
function reconcileDecisionGuard(
  workspace: string,
  goalId: string,
  events: readonly SessionEvent[],
): void {
  const record = readDecisionGuard(workspace, goalId)
  if (record.entries.length === 0) return
  const calls = new Map<string, { dispatched: boolean; result?: boolean }>()
  for (const event of events) {
    if (event.type === 'tool/call') {
      const state = calls.get(String(event.data.callId)) ?? {
        dispatched: true,
      }
      state.dispatched = true
      calls.set(String(event.data.callId), state)
    } else if (event.type === 'tool/result') {
      const callId = String(event.data.message.toolCallId)
      const state = calls.get(callId) ?? { dispatched: true }
      const repaired =
        (event.data as { readonly error?: { readonly code?: unknown } }).error?.code ===
          'TOOL_OUTCOME_UNKNOWN' || /TOOL_OUTCOME_UNKNOWN/u.test(toolResultText(event))
      state.result = event.data.message.isError !== true || repaired
      calls.set(callId, state)
    }
  }
  let changed = false
  record.entries = record.entries.filter((entry) => {
    if (entry.phase !== 'reserved') return true
    const state = calls.get(entry.askCallId)
    if (state === undefined && entry.askCallId === '') {
      changed = true
      return false
    }
    if (state === undefined) {
      // The pre-execute reservation never reached dispatch: a retry is allowed.
      changed = true
      return false
    }
    // A dispatch whose result is still absent may be answerable after the
    // interrupted tool call; keep its reservation instead of asking again.
    if (state.result === undefined) return true
    if (state.result === false) {
      changed = true
      return false
    }
    entry.phase = 'pending'
    changed = true
    return true
  })
  if (changed) writeDecisionGuard(workspace, goalId, record)
}

/** One filesystem-safe goal directory name. */
function goalDirectoryName(goalId: string): string {
  const safe = goalId.replace(/[^A-Za-z0-9._-]+/gu, '_').slice(0, 80)
  return safe === '' ? createHash('sha256').update(goalId).digest('hex').slice(0, 16) : safe
}

/** Goal-scoped record directory under the workspace's local state. */
function recordDirectory(workspace: string, goalId: string): string {
  return join(workspace, BLOCK_REVIEW_DIR, goalDirectoryName(goalId))
}

/** The digest-addressed record path for one proposal. */
function recordPathFor(workspace: string, goalId: string, digest: string): string {
  return join(recordDirectory(workspace, goalId), `${digest}.json`)
}

/** The workspace-relative record path shown in model-facing text (never an absolute path). */
function displayRecordPath(workspace: string, goalId: string, digest: string): string {
  const path = recordPathFor(workspace, goalId, digest)
  return path.slice(workspace.length).replaceAll('\\', '/').replace(/^\//u, '')
}

/** Read one record object; an absent or malformed file is no record. */
function readRecordFile(path: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!isRecord(value) || value.version !== 1) return undefined
    return value
  } catch {
    return undefined
  }
}

/** Re-read the persisted question classification; an invalid shape is no classification. */
function storedQuestionClassification(raw: unknown): QuestionClassification | undefined {
  if (!isRecord(raw)) return undefined
  if (raw.kind === 'user-only') return { kind: 'user-only' }
  if (
    raw.kind === 'operational' &&
    typeof raw.default === 'string' &&
    raw.default.trim() !== '' &&
    typeof raw.reversible === 'boolean' &&
    (raw.resource === 'workspace' || raw.resource === 'granted')
  ) {
    return {
      kind: 'operational',
      default: raw.default,
      reversible: raw.reversible,
      resource: raw.resource,
    }
  }
  return undefined
}

/** A stored reviewed verdict for this exact proposal, if one exists. */
function cachedVerdict(
  workspace: string,
  goalId: string,
  digest: string,
): ReviewVerdict | undefined {
  const record = readRecordFile(recordPathFor(workspace, goalId, digest))
  if (record === undefined || record.digest !== digest) return undefined
  if (record.verified !== true) return undefined
  const evidence = Array.isArray(record.evidence)
    ? record.evidence.filter((item): item is string => typeof item === 'string')
    : []
  const classification = storedQuestionClassification(record.classification)
  const common = {
    evidence,
    ...(classification === undefined ? {} : { classification }),
  }
  if (record.verdict === 'blocker') {
    const operational = classification?.kind === 'operational'
    if (!operational && (typeof record.userAction !== 'string' || record.userAction === '')) {
      return undefined
    }
    return {
      verdict: 'blocker',
      ...(typeof record.userAction === 'string' && record.userAction !== ''
        ? { userAction: record.userAction }
        : {}),
      ...common,
    }
  }
  if (record.verdict === 'not-blocker') {
    if (typeof record.nextStep !== 'string' || record.nextStep === '') return undefined
    return { verdict: 'not-blocker', nextStep: record.nextStep, ...common }
  }
  return undefined
}

/**
 * One file per started review, so the per-goal bound counts attempts rather than
 * digest records; a repeated failure cannot overwrite its way back into budget.
 */
function attemptsDirectory(workspace: string, goalId: string): string {
  return join(recordDirectory(workspace, goalId), 'attempts')
}

/** Count the reviews this goal has actually started; policy records do not count. */
async function countReviewAttempts(workspace: string, goalId: string): Promise<number> {
  try {
    return (await readdir(attemptsDirectory(workspace, goalId))).length
  } catch {
    return 0
  }
}

/** Charge one started review against the goal's bounded model-call budget. */
async function recordReviewAttempt(workspace: string, goalId: string): Promise<void> {
  const directory = attemptsDirectory(workspace, goalId)
  try {
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, `${Date.now()}-${randomUUID()}`), '1', 'utf8')
  } catch {
    // Audit state is best-effort; the tool decision is already determined.
  }
}

/** Write one local record atomically; the gate never fails a session on an audit write. */
async function writeRecord(path: string, record: object): Promise<boolean> {
  try {
    await mkdir(dirname(path), { recursive: true })
    const temporary = `${path}.${randomUUID()}.tmp`
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
    await rename(temporary, path)
    return true
  } catch {
    // Audit state is best-effort: the tool decision is already determined.
    return false
  }
}

/** Parse exactly one fenced JSON block; anything else is a review error. */
function singleFencedJson(text: string): unknown {
  const blocks: string[] = []
  const fence = /```[ \t]*[A-Za-z0-9_-]*[ \t]*\r?\n([\s\S]*?)```/gu
  for (const match of text.matchAll(fence)) blocks.push(match[1] ?? '')
  if (blocks.length === 0) throw new Error('the reviewer returned no fenced JSON verdict')
  if (blocks.length > 1) {
    throw new Error(
      `the reviewer returned ${blocks.length} fenced blocks; exactly one verdict is required`,
    )
  }
  try {
    return JSON.parse(blocks[0] as string)
  } catch (error) {
    throw new Error(`the fenced verdict is not valid JSON: ${errorMessage(error)}`)
  }
}

/** Parse exactly one strict verdict; anything else is a review error. */
function parseVerdict(text: string, workspace: string, subjectKind: ReviewSubject): ReviewVerdict {
  const value = singleFencedJson(text)
  if (!isRecord(value)) throw new Error('the fenced verdict must be a JSON object')
  const allowed = new Set([
    'verdict',
    'userAction',
    'nextStep',
    'evidence',
    'confidence',
    'classification',
  ])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`the verdict has unknown field "${key}"`)
  }

  const nonEmpty = (field: string, raw: unknown): string => {
    if (typeof raw !== 'string' || raw.trim() === '') {
      throw new Error(`the verdict "${field}" must be a non-empty string`)
    }
    return bound(redact(raw.trim(), workspace), MAX_REVIEW_ACTION_CHARS)
  }
  const optionalEvidence = (raw: unknown): string[] => {
    if (raw === undefined) return []
    if (!Array.isArray(raw)) throw new Error('the verdict "evidence" must be a list')
    if (raw.length > MAX_VERDICT_EVIDENCE) {
      throw new Error(`the verdict "evidence" must list at most ${MAX_VERDICT_EVIDENCE} items`)
    }
    return raw.map((item) => {
      if (typeof item !== 'string' || item.trim() === '') {
        throw new Error('every verdict evidence item must be a non-empty string')
      }
      return bound(redact(item.trim(), workspace), MAX_VERDICT_EVIDENCE_CHARS)
    })
  }
  const classification = (raw: unknown): QuestionClassification | undefined => {
    if (raw === undefined) return undefined
    if (subjectKind !== 'question') {
      throw new Error('the verdict "classification" is only valid for a question')
    }
    if (!isRecord(raw)) throw new Error('the verdict "classification" must be an object')
    const kind = raw.kind
    if (kind === 'user-only') {
      if (raw.default !== undefined || raw.reversible !== undefined || raw.resource !== undefined) {
        throw new Error('a user-only classification carries no default, reversibility, or resource')
      }
      return { kind: 'user-only' }
    }
    if (kind === 'operational') {
      const declared = raw.default
      if (typeof declared !== 'string' || declared.trim() === '') {
        throw new Error('an operational classification needs a non-empty declared default')
      }
      if (typeof raw.reversible !== 'boolean') {
        throw new Error('an operational classification needs a boolean "reversible"')
      }
      if (raw.resource !== 'workspace' && raw.resource !== 'granted') {
        throw new Error(
          'an operational classification needs a "resource" of "workspace" or "granted"',
        )
      }
      return {
        kind: 'operational',
        default: bound(redact(declared.trim(), workspace), MAX_REVIEW_ACTION_CHARS),
        reversible: raw.reversible,
        resource: raw.resource,
      }
    }
    throw new Error('the verdict "classification.kind" must be "operational" or "user-only"')
  }

  const evidence = optionalEvidence(value.evidence)
  const confidence =
    value.confidence === undefined ? undefined : nonEmpty('confidence', value.confidence)
  const classified = classification(value.classification)
  if (value.verdict === 'blocker') {
    if (value.nextStep !== undefined && value.nextStep !== null) {
      throw new Error('a blocker verdict cannot also carry a nextStep')
    }
    // An operational question is allowed without pretending it is a user-only action.
    const operational = classified?.kind === 'operational'
    const userAction =
      operational && (value.userAction === undefined || value.userAction === null)
        ? undefined
        : nonEmpty('userAction', value.userAction)
    return {
      verdict: 'blocker',
      ...(userAction === undefined ? {} : { userAction }),
      evidence,
      ...(confidence === undefined ? {} : { confidence }),
      ...(classified === undefined ? {} : { classification: classified }),
    }
  }
  if (value.verdict === 'not-blocker') {
    if (value.userAction !== undefined && value.userAction !== null) {
      throw new Error('a not-blocker verdict cannot also carry a userAction')
    }
    return {
      verdict: 'not-blocker',
      nextStep: nonEmpty('nextStep', value.nextStep),
      evidence,
      ...(confidence === undefined ? {} : { confidence }),
      ...(classified === undefined ? {} : { classification: classified }),
    }
  }
  throw new Error('the verdict must be "blocker" or "not-blocker"')
}

/** The bundled reviewer instructions; a missing asset is a review error. */
let reviewerInstructions: string | undefined
function loadReviewerInstructions(): string {
  if (reviewerInstructions === undefined) {
    reviewerInstructions = readFileSync(join(assetsDirectory, 'blocker-review.md'), 'utf8').trim()
  }
  return reviewerInstructions
}

/** Render the bounded reviewer prompt: required evidence first, tool history within the rest. */
function composeReviewPrompt(
  evidence: ReviewEvidence,
  workspace: string,
  goal: GoalView,
  subjectKind: ReviewSubject,
): string {
  const header = [
    loadReviewerInstructions(),
    '',
    '## Review evidence',
    '',
    `- Workspace (read-only): ${bound(workspace, 260)}`,
    `- Objective: ${evidence.objective}`,
    `- Rounds started: ${goal.roundsStarted} of ${goal.maxGoalRounds}`,
    `- ${subjectKind === 'question' ? 'Proposed question' : 'Block reason'}: ${evidence.subject}`,
    '',
    '### Last goal rounds',
    '',
  ].join('\n')
  const rounds: string[] = []
  if (evidence.rounds.length === 0) rounds.push('(no goal-round tool activity recorded)')
  for (const round of evidence.rounds) {
    rounds.push('', `Round ${round.round}:`)
    if (round.calls.length === 0) rounds.push('- (no tool calls)')
    for (const call of round.calls) {
      rounds.push(`- ${call.name} ${call.arguments}`)
      if (call.result !== '') rounds.push(`  result: ${call.result}`)
    }
  }
  const tail = [
    '',
    '### User messages (most recent last)',
    ...(evidence.userMessages.length === 0
      ? ['(none recorded)']
      : evidence.userMessages.flatMap((message) => ['', message])),
    '',
    '### Runtime permission policy',
    '',
    evidence.runtimePolicy,
    '',
    '### Workspace instructions (AGENTS.md)',
    '',
    evidence.workspaceInstructions,
    '',
    '### Standing grants (.dsh/goal-continuity/grants.json)',
    '',
    evidence.grants,
    '',
    'Return exactly one fenced JSON block in the schema the instructions require.',
  ].join('\n')
  // Reserve the permission and grant evidence before spending space on tool history.
  const room = MAX_REVIEW_PROMPT_CHARS - header.length - tail.length
  const history = room > 0 ? bound(rounds.join('\n'), room) : ''
  return `${header}${history}${tail}`
}

/** Output text of one settled subagent run. */
function outputText(output: readonly { type: string; text?: string }[]): string {
  const blocks: string[] = []
  for (const block of output) {
    if (block.type === 'text' && typeof block.text === 'string') blocks.push(block.text)
  }
  return blocks.join('\n').trim()
}

/** Await one promise with a wall-clock bound and caller cancellation. */
async function awaitBounded<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<
  | { readonly kind: 'value'; readonly value: T }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'aborted' }
  | { readonly kind: 'threw'; readonly error: unknown }
> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let abort: (() => void) | undefined
  try {
    return await Promise.race([
      promise.then(
        (value) => ({ kind: 'value' as const, value }),
        (error: unknown) => ({ kind: 'threw' as const, error }),
      ),
      new Promise<{ kind: 'timeout' }>((resolve) => {
        timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs)
      }),
      new Promise<{ kind: 'aborted' }>((resolve) => {
        abort = () => resolve({ kind: 'aborted' })
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, { once: true })
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (abort !== undefined) signal.removeEventListener('abort', abort)
  }
}

/** Await one review with a wall-clock bound and caller cancellation. */
async function awaitReview(
  activation: SubagentActivation,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<
  | { readonly kind: 'result'; readonly value: Awaited<SubagentActivation['result']> }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'aborted' }
  | { readonly kind: 'threw'; readonly error: unknown }
> {
  const settled = await awaitBounded(activation.result, timeoutMs, signal)
  if (settled.kind === 'value') return { kind: 'result', value: settled.value }
  return settled
}

/** Whether the configured reviewer could actually start a fresh read-only child. */
function reviewRuntimeAvailable(
  ctx: Context,
  config: ResolvedBlockReviewConfig,
  presetAvailable = true,
): boolean {
  if (!presetAvailable) return false
  const subagents = optionalService<SubagentRuntime>(ctx, 'subagents')
  if (subagents === undefined) return false
  let provider: SubagentProvider | undefined
  try {
    provider = subagents.getProvider(config.provider)
  } catch {
    return false
  }
  return (
    provider !== undefined &&
    provider.capabilities?.agentPreset === true &&
    provider.inheritsParentContext !== true
  )
}

/** One reviewer execution policy: target, timeout, and the activation label. */
interface ReviewRunPolicy {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort: string
  readonly reviewerPreset: string
  readonly timeoutMs: number
  readonly label: string
}

/** The outcome of starting and settling one read-only reviewer child. */
type ChildOutcome =
  | { readonly kind: 'text'; readonly text: string; readonly target: ReviewTarget }
  | { readonly kind: 'unavailable'; readonly detail: string }
  | { readonly kind: 'error'; readonly detail: string; readonly started: boolean }

/** Start and settle one fresh-context read-only reviewer child. */
async function runReviewChild(
  ctx: Context,
  agent: Agent,
  workspace: string,
  prompt: string,
  policy: ReviewRunPolicy,
  signal: AbortSignal,
): Promise<ChildOutcome> {
  const target: ReviewTarget = {
    provider: policy.provider,
    model: policy.model,
    reasoningEffort: policy.reasoningEffort,
    preset: policy.reviewerPreset,
  }
  const subagents = optionalService<SubagentRuntime>(ctx, 'subagents')
  if (subagents === undefined) {
    return { kind: 'unavailable', detail: 'the subagent service is not mounted' }
  }
  let provider: SubagentProvider | undefined
  try {
    provider = subagents.getProvider(policy.provider)
  } catch (error) {
    return {
      kind: 'unavailable',
      detail: `the provider registry failed: ${errorMessage(error)}`,
    }
  }
  if (provider === undefined) {
    return {
      kind: 'unavailable',
      detail: `provider "${policy.provider}" is not registered`,
    }
  }
  if (provider.capabilities?.agentPreset !== true) {
    return {
      kind: 'unavailable',
      detail: `provider "${provider.name}" does not support an independent agent preset`,
    }
  }
  if (provider.inheritsParentContext === true) {
    return {
      kind: 'unavailable',
      detail: `provider "${provider.name}" inherits the parent context; the reviewer needs a fresh context`,
    }
  }

  const agentOptions: { model?: string; reasoningEffort?: AgentOptions['reasoningEffort'] } = {}
  if (provider.capabilities.agentOptions === true) {
    agentOptions.model = policy.model
    agentOptions.reasoningEffort = policy.reasoningEffort as AgentOptions['reasoningEffort']
  }
  // The deadline covers child startup as well as the child's result: a stalled
  // provider must not hold the review forever.
  const controller = new AbortController()
  let callerAborted = false
  const onCallerAbort = (): void => {
    callerAborted = true
    controller.abort()
  }
  if (signal.aborted) onCallerAbort()
  else signal.addEventListener('abort', onCallerAbort, { once: true })
  const deadline = setTimeout(() => controller.abort(), policy.timeoutMs)
  const reviewStartedAt = Date.now()
  let activation: SubagentActivation | undefined
  try {
    const starting = subagents.startActivation({
      provider: provider.name,
      label: policy.label,
      prompt: [{ type: 'text', text: prompt }],
      parent: agent,
      cwd: workspace,
      agentPreset: policy.reviewerPreset,
      ...(Object.keys(agentOptions).length === 0 ? {} : { agentOptions }),
      signal: controller.signal,
      delivery: 'caller',
    })
    const started = await awaitBounded(starting, policy.timeoutMs, controller.signal)
    if (started.kind === 'timeout' || started.kind === 'aborted') {
      // The provider may still return an activation; dispose it when it does.
      void starting.then((late) => late.dispose()).catch(() => undefined)
      return callerAborted
        ? { kind: 'error', detail: 'the review was cancelled', started: false }
        : {
            kind: 'error',
            detail: `the review did not finish within ${policy.timeoutMs} ms`,
            started: false,
          }
    }
    if (started.kind === 'threw') {
      const message = errorMessage(started.error)
      if (message.startsWith(SCOPE_FAILURE_PREFIX)) return { kind: 'unavailable', detail: message }
      // A missing or disabled preset is a configuration problem; the manager's
      // mount diagnostic names it, so follow the unavailable policy.
      if (/agent preset|agentPreset|preset/iu.test(message)) {
        return { kind: 'unavailable', detail: message }
      }
      return { kind: 'error', detail: `the reviewer could not start: ${message}`, started: false }
    }
    activation = started.value
    const remaining = Math.max(0, policy.timeoutMs - (Date.now() - reviewStartedAt))
    const settled = await awaitReview(activation, remaining, controller.signal)
    if (settled.kind === 'timeout') {
      return {
        kind: 'error',
        detail: `the review did not finish within ${policy.timeoutMs} ms`,
        started: true,
      }
    }
    if (settled.kind === 'aborted') {
      return callerAborted
        ? { kind: 'error', detail: 'the review was cancelled', started: true }
        : {
            kind: 'error',
            detail: `the review did not finish within ${policy.timeoutMs} ms`,
            started: true,
          }
    }
    if (settled.kind === 'threw') {
      return {
        kind: 'error',
        detail: `the review failed: ${errorMessage(settled.error)}`,
        started: true,
      }
    }
    if (settled.value.stopReason !== 'completed') {
      const diagnostic =
        settled.value.diagnostic === undefined ? '' : `: ${settled.value.diagnostic}`
      return {
        kind: 'error',
        detail: `the reviewer stopped with "${settled.value.stopReason}"${diagnostic}`,
        started: true,
      }
    }
    return { kind: 'text', text: outputText(settled.value.output), target }
  } finally {
    clearTimeout(deadline)
    signal.removeEventListener('abort', onCallerAbort)
    // Disposal is cleanup, not part of the bounded review: a stalled dispose
    // must not keep the timeout outcome from being recorded.
    if (activation !== undefined) void activation.dispose().catch(() => undefined)
  }
}

/** Start and settle the block reviewer and parse its strict verdict. */
async function runReview(
  ctx: Context,
  agent: Agent,
  workspace: string,
  prompt: string,
  subjectKind: ReviewSubject,
  config: ResolvedBlockReviewConfig,
  signal: AbortSignal,
): Promise<ReviewOutcome> {
  const outcome = await runReviewChild(
    ctx,
    agent,
    workspace,
    prompt,
    {
      provider: config.provider,
      model: config.model,
      reasoningEffort: config.reasoningEffort,
      reviewerPreset: config.reviewerPreset,
      timeoutMs: config.timeoutMs,
      label: REVIEW_LABEL,
    },
    signal,
  )
  if (outcome.kind !== 'text') return outcome
  try {
    return {
      kind: 'reviewed',
      verdict: parseVerdict(outcome.text, workspace, subjectKind),
      target: outcome.target,
    }
  } catch (error) {
    return {
      kind: 'error',
      detail: `the reviewer verdict is invalid: ${errorMessage(error)}`,
      started: true,
    }
  }
}

/** Deny with the reviewer's next action and a visible code. */
function denyWith(reason: string, code: string, name = 'goal-block-review'): PreToolDecision {
  return {
    kind: 'deny',
    reason: bound(reason, MAX_DENY_REASON_CHARS),
    info: { name, code },
  }
}

/** The tool decision for one strict verdict; a verified block gets a notice. */
function verdictDecision(
  agent: Agent,
  verdict: ReviewVerdict,
  reused: boolean,
  recordPath: string,
  subjectKind: ReviewSubject,
): PreToolDecision | undefined {
  if (verdict.verdict === 'not-blocker') {
    if (subjectKind === 'question') {
      return denyWith(
        `The independent question review rejected this question: ${verdict.nextStep} The goal stays active. Do that next step now; do not ask the user for this decision and do not record an assumed decision for it (no ask was dispatched). Record: ${recordPath}.`,
        QUESTION_REJECTED_CODE,
        'goal-question-review',
      )
    }
    return denyWith(
      `The independent block review rejected this goal block: ${verdict.nextStep} The goal stays active. Do that next step now; do not ask the user for permission this review already covers. Record: ${recordPath}.`,
      REJECTED_CODE,
    )
  }
  // An allowed question simply reaches the user; only a block needs the notice.
  if (subjectKind === 'question') return undefined
  deliverNotice(
    agent,
    `Block review ${reused ? '(cached) ' : ''}confirmed a user-only blocker. The closing message must name exactly this user action: ${verdict.userAction}. Record: ${recordPath}.`,
    'goal-continuity: block review confirmed a blocker',
  )
  return undefined
}

/** Record one policy decision without pretending it is a review verdict. */
async function recordPolicy(
  agent: Agent,
  workspace: string,
  goal: GoalView,
  digest: string,
  subjectKind: ReviewSubject,
  verdict: 'unavailable' | 'review-error' | 'exhausted',
  policy: 'onUnavailable' | 'onReviewError' | 'onExhausted',
  detail: string,
  target: ReviewTarget,
  reviewed: boolean,
  evidence: ReviewEvidence | undefined,
  decisionDigest?: string,
): Promise<string> {
  await writeRecord(recordPathFor(workspace, goal.id, digest), {
    version: 1,
    goal: goal.id,
    revision: goal.revision,
    objective: bound(redact(goal.objective, workspace), 500),
    digest,
    ...(decisionDigest === undefined ? {} : { decisionDigest }),
    subject: subjectKind,
    subjectText: evidence?.subject ?? '',
    verdict,
    verified: false,
    reviewed,
    evidence: [],
    evidenceSummary: {
      rounds: evidence?.rounds.length ?? 0,
      toolCalls: evidence?.rounds.reduce((total, round) => total + round.calls.length, 0) ?? 0,
      userMessages: evidence?.userMessages.length ?? 0,
      runtimePolicy: bound(evidence?.runtimePolicy ?? '', 200),
      grantsPresent: evidence !== undefined && evidence.grants !== '(missing)',
      instructionsChars: evidence?.workspaceInstructions.length ?? 0,
    },
    target,
    policy,
    detail: bound(redact(detail, workspace), 1000),
    time: new Date().toISOString(),
    session: agent.session.id,
  })
  return displayRecordPath(workspace, goal.id, digest)
}

/** Visible notice for a policy-allowed unverified proposal. */
function notifyUnverified(
  agent: Agent,
  subjectKind: ReviewSubject,
  record: string,
  policy: 'onUnavailable' | 'onReviewError' | 'onExhausted',
  detail: string,
): void {
  const text =
    subjectKind === 'question'
      ? `Question review allowed this question UNVERIFIED (${policy}: ${bound(detail, 300)}). Record: ${record}. The question will reach the user without a confirmed user-only answer.`
      : `Block review allowed this goal block UNVERIFIED (${policy}: ${bound(detail, 300)}). Record: ${record}. The goal will block without a confirmed user-only action.`
  deliverNotice(agent, text, `goal-continuity: unverified ${subjectKind} allowed (${policy})`)
}

/** Install the shared reviewer child-scope allowlist used by both reviews. */
function installReviewerScope(ctx: Context, reviewerPreset: string): void {
  ctx.on('agent/created', ({ agent }) => {
    if (agent.session.header.origin !== 'subagent') return undefined
    if (agent.session.header.agentPreset !== reviewerPreset) return undefined
    try {
      const tools = agent.ctx.tools
      if (typeof tools?.restrict !== 'function') {
        throw new Error('the reviewer child scope has no tools service')
      }
      const dispose = tools.restrict({ allow: [...REVIEWER_TOOLS] })
      if (typeof dispose !== 'function') {
        throw new Error('the child-scope restriction returned no disposer')
      }
    } catch (error) {
      // Fail creation: the child must not run a single step without the allowlist.
      throw new Error(`${SCOPE_FAILURE_PREFIX}: ${errorMessage(error)}`)
    }
    return undefined
  })
}

/** Install the block-review pre-execute gate. */
function installBlockReview(ctx: Context, config: ResolvedBlockReviewConfig): void {
  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      return await decide(exec, next)
    } catch {
      // An unexpected gate failure must not mask every tool call in the session.
      return next()
    }
  })

  async function decide(
    exec: ToolExecution,
    next: () => Promise<PreToolDecision>,
  ): Promise<PreToolDecision> {
    const agent = exec.agent
    if (agent === undefined || !isRootAgent(agent)) return next()
    const subjectKind: ReviewSubject | undefined =
      exec.name === 'update_goal'
        ? 'block'
        : exec.name === 'ask_user_question'
          ? 'question'
          : undefined
    if (subjectKind === undefined) return next()
    if (subjectKind === 'block' && !config.enabled) return next()
    const goal = readCurrentGoal(ctx, agent)
    if (goal === undefined || goal.phase !== 'active') return next()
    const turn = openTurn(agent, goal)
    const workspace = workspaceFor(ctx, agent)
    const reviewWorkspace = stateWorkspaceFor(ctx, agent)

    let subject: string
    let decisionDigest: string | undefined
    let subjectComplete = true
    let guarded = false
    if (subjectKind === 'question') {
      // Any agent-initiated turn of an active goal is supervised; a direct-human turn is not a pause.
      if (turn.openedByDirectUser) return next()
      subject = questionSubject(exec.arguments, workspace)
      subjectComplete = questionSubjectComplete(exec.arguments, workspace)
      decisionDigest = decisionDigestOf(exec.arguments)
      const bottleneckId = currentBottleneckId(agent)
      reconcileDecisionGuard(reviewWorkspace, goal.id, sessionEvents(agent))
      const key = decisionGuardKey(decisionDigest, bottleneckId)
      const open = readDecisionGuard(reviewWorkspace, goal.id).entries.filter(
        (entry) => entry.phase !== 'outcome' || entry.answerable === true,
      )
      if (!open.some((entry) => entry.key === key) && open.length >= MAX_DECISION_GUARD_ENTRIES) {
        return denyWith(
          'The decision ledger is full of outstanding decisions; no reservation was evicted. Resolve or abandon an outstanding decision before asking another.',
          'GOAL_DECISION_LEDGER_FULL',
          'goal-question-review',
        )
      }
      const reserved = reserveDecisionGuard(reviewWorkspace, goal.id, {
        key,
        decisionDigest,
        askCallId: String(exec.callId),
        ...(bottleneckId === undefined ? {} : { bottleneckId }),
      })
      if (!reserved) {
        const existing = readDecisionGuard(reviewWorkspace, goal.id).entries.find(
          (entry) => entry.key === decisionGuardKey(decisionDigest as string, bottleneckId),
        )
        return denyWith(
          `This decision was already asked (ask call ${existing?.askCallId ?? 'unknown'}); do not ask it again. Use the recorded outcome, or continue independent work until it is answered. The goal stays active.`,
          DECISION_REJECTED_CODE,
          'goal-question-review',
        )
      }
      guarded = true
      // Duplicate protection stays active even when the reviewer is off.
      if (!config.enabled || !config.reviewQuestions) {
        return next()
      }
    } else {
      const args = exec.arguments
      if (!isRecord(args) || args.action !== 'blocked') return next()
      if (args.goal_id !== goal.id || args.revision !== goal.revision) return next()
      const blockReason = typeof args.blocked_reason === 'string' ? args.blocked_reason : ''
      if (blockReason.trim() === '') return next()
      if (explicitBlockRequest(turn.directMessages)) return next()
      if (turn.goalRound && goal.roundsStarted < config.blockedAfterConsecutiveRounds) return next()
      subject = blockReason
    }

    const label = subjectKind === 'question' ? 'Question review' : 'Block review'
    const denialName = subjectKind === 'question' ? 'goal-question-review' : 'goal-block-review'
    const evidence = buildEvidence(agent, goal, subject, workspace)
    const digest = evidenceDigest(goal.objective, subjectKind, subject, evidence, decisionDigest)
    const record = displayRecordPath(workspace, goal.id, digest)
    const callId = String(exec.callId)
    /** The epoch and grant ledger the review runs under; an edit during the wait stales it. */
    const reviewContext = {
      epoch: currentEpoch(ctx, goal, reviewWorkspace),
      ...(() => {
        const grantsDigest = grantSourcesDigest(workspace)
        return grantsDigest === undefined ? {} : { grantsDigest }
      })(),
    }
    /** Release a provisional decision when the review or dispatch refuses it. */
    const releaseGuard = (): void => {
      if (guarded) releaseDecisionGuard(reviewWorkspace, goal.id, callId)
    }
    const cached = cachedVerdict(workspace, goal.id, digest)
    // An operational question verdict from another process may decide the gate,
    // but it never restores assumption trust: a fresh review is charged instead.
    const cachedNeedsTrust =
      subjectKind === 'question' &&
      decisionDigest !== undefined &&
      subjectComplete &&
      cached?.classification?.kind === 'operational'
    const cacheTrust = reviewTrustFor(ctx)
    const cachedTrusted =
      !cachedNeedsTrust ||
      (cacheTrust.digests.has(digest) &&
        cacheTrust.classifications.get(digest) ===
          classificationFingerprint(cached?.classification))
    if (cached !== undefined && cachedTrusted) {
      if (subjectKind === 'question' && decisionDigest !== undefined) {
        writeQuestionReview(
          reviewWorkspace,
          goal,
          callId,
          digest,
          decisionDigest,
          true,
          subjectComplete ? cached.classification : undefined,
          reviewContext,
        )
        // A cache entry is trusted only if this process obtained the same review
        // and the reviewer saw every decision-bearing field.
        const trust = reviewTrustFor(ctx)
        if (
          subjectComplete &&
          trust.digests.has(digest) &&
          trust.classifications.get(digest) === classificationFingerprint(cached.classification)
        ) {
          trust.keys.add(
            questionReviewKey(goal.id, callId, digest, decisionDigest, cached.classification),
          )
        }
      }
      const decision = verdictDecision(agent, cached, true, record, subjectKind)
      if (decision !== undefined) releaseGuard()
      return decision ?? next()
    }

    const target: ReviewTarget = {
      provider: config.provider,
      model: config.model,
      reasoningEffort: config.reasoningEffort,
      preset: config.reviewerPreset,
    }
    const reviewed = await countReviewAttempts(reviewWorkspace, goal.id)
    if (reviewed >= config.maxReviewsPerGoal) {
      const detail = `the per-goal review budget (${config.maxReviewsPerGoal}) is exhausted`
      const written = await recordPolicy(
        agent,
        workspace,
        goal,
        digest,
        subjectKind,
        'exhausted',
        'onExhausted',
        detail,
        target,
        false,
        evidence,
        decisionDigest,
      )
      if (config.onExhausted === 'allow') {
        if (subjectKind === 'question' && decisionDigest !== undefined) {
          writeQuestionReview(
            reviewWorkspace,
            goal,
            callId,
            digest,
            decisionDigest,
            false,
            undefined,
            reviewContext,
          )
        }
        notifyUnverified(agent, subjectKind, written, 'onExhausted', detail)
        return next()
      }
      releaseGuard()
      return denyWith(
        `${label} rejected this proposal: ${detail}. The goal stays active. Continue the objective with another authorized route, or record why only the user can proceed; raising maxReviewsPerGoal allows another review. Record: ${record}.`,
        EXHAUSTED_CODE,
        denialName,
      )
    }

    let prompt: string
    try {
      prompt = composeReviewPrompt(evidence, workspace, goal, subjectKind)
    } catch (error) {
      const detail = `the reviewer prompt could not be built: ${errorMessage(error)}`
      const written = await recordPolicy(
        agent,
        workspace,
        goal,
        digest,
        subjectKind,
        'review-error',
        'onReviewError',
        detail,
        target,
        false,
        evidence,
        decisionDigest,
      )
      if (config.onReviewError === 'allow') {
        if (subjectKind === 'question' && decisionDigest !== undefined) {
          writeQuestionReview(
            reviewWorkspace,
            goal,
            callId,
            digest,
            decisionDigest,
            false,
            undefined,
            reviewContext,
          )
        }
        notifyUnverified(agent, subjectKind, written, 'onReviewError', detail)
        return next()
      }
      releaseGuard()
      return denyWith(
        `${label} could not run (${detail}) and onReviewError is "deny". The goal stays active. Fix the review target or set blockReview.onReviewError to "allow". Record: ${record}.`,
        REVIEW_ERROR_CODE,
        denialName,
      )
    }

    const outcome = await runReview(ctx, agent, workspace, prompt, subjectKind, config, exec.signal)
    // Charge a review that actually started; an unavailable target spends no model call.
    if (outcome.kind === 'reviewed' || (outcome.kind === 'error' && outcome.started)) {
      await recordReviewAttempt(reviewWorkspace, goal.id)
    }
    if (outcome.kind === 'unavailable') {
      const detail = redact(outcome.detail, workspace)
      const written = await recordPolicy(
        agent,
        workspace,
        goal,
        digest,
        subjectKind,
        'unavailable',
        'onUnavailable',
        detail,
        target,
        false,
        evidence,
        decisionDigest,
      )
      if (config.onUnavailable === 'allow') {
        if (subjectKind === 'question' && decisionDigest !== undefined) {
          writeQuestionReview(
            reviewWorkspace,
            goal,
            callId,
            digest,
            decisionDigest,
            false,
            undefined,
            reviewContext,
          )
        }
        notifyUnverified(agent, subjectKind, written, 'onUnavailable', detail)
        return next()
      }
      releaseGuard()
      return denyWith(
        `${label} is unavailable (${detail}) and onUnavailable is "deny". The goal stays active. Fix the reviewer provider or preset, or set blockReview.onUnavailable to "allow". Record: ${record}.`,
        UNAVAILABLE_CODE,
        denialName,
      )
    }
    if (outcome.kind === 'error') {
      const detail = redact(outcome.detail, workspace)
      const written = await recordPolicy(
        agent,
        workspace,
        goal,
        digest,
        subjectKind,
        'review-error',
        'onReviewError',
        detail,
        target,
        outcome.started,
        evidence,
        decisionDigest,
      )
      if (config.onReviewError === 'allow') {
        if (subjectKind === 'question' && decisionDigest !== undefined) {
          writeQuestionReview(
            reviewWorkspace,
            goal,
            callId,
            digest,
            decisionDigest,
            false,
            undefined,
            reviewContext,
          )
        }
        notifyUnverified(agent, subjectKind, written, 'onReviewError', detail)
        return next()
      }
      releaseGuard()
      return denyWith(
        `${label} failed (${detail}) and onReviewError is "deny". The goal stays active. Fix the reviewer target or set blockReview.onReviewError to "allow". Record: ${record}.`,
        REVIEW_ERROR_CODE,
        denialName,
      )
    }

    const calls = evidence.rounds.reduce((total, round) => total + round.calls.length, 0)
    await writeRecord(recordPathFor(workspace, goal.id, digest), {
      version: 1,
      goal: goal.id,
      revision: goal.revision,
      objective: bound(redact(goal.objective, workspace), 500),
      digest,
      ...(decisionDigest === undefined ? {} : { decisionDigest }),
      subject: subjectKind,
      subjectText: evidence.subject,
      verdict: outcome.verdict.verdict,
      verified: true,
      reviewed: true,
      ...(outcome.verdict.userAction === undefined
        ? {}
        : { userAction: outcome.verdict.userAction }),
      ...(outcome.verdict.nextStep === undefined ? {} : { nextStep: outcome.verdict.nextStep }),
      ...(outcome.verdict.classification === undefined
        ? {}
        : { classification: outcome.verdict.classification }),
      evidence: outcome.verdict.evidence,
      evidenceSummary: {
        rounds: evidence.rounds.length,
        toolCalls: calls,
        userMessages: evidence.userMessages.length,
        runtimePolicy: bound(evidence.runtimePolicy, 200),
        grantsPresent: evidence.grants !== '(missing)',
        instructionsChars: evidence.workspaceInstructions.length,
      },
      target: outcome.target,
      time: new Date().toISOString(),
      session: agent.session.id,
    })
    const decision = verdictDecision(agent, outcome.verdict, false, record, subjectKind)
    if (decision !== undefined) releaseGuard()
    else if (subjectKind === 'question' && decisionDigest !== undefined) {
      writeQuestionReview(
        reviewWorkspace,
        goal,
        callId,
        digest,
        decisionDigest,
        true,
        subjectComplete ? outcome.verdict.classification : undefined,
        reviewContext,
      )
      if (subjectComplete && outcome.verdict.classification !== undefined) {
        const trust = reviewTrustFor(ctx)
        trust.digests.add(digest)
        trust.classifications.set(digest, classificationFingerprint(outcome.verdict.classification))
        trust.keys.add(
          questionReviewKey(
            goal.id,
            callId,
            digest,
            decisionDigest,
            outcome.verdict.classification,
          ),
        )
      }
    }
    return decision ?? next()
  }

  // Promote a reservation after a successful dispatch and release a refused one.
  ctx.on('tools/result', (exec, result) => {
    try {
      if (exec.name !== ASK_USER_QUESTION_TOOL || exec.agent === undefined) return
      const goal = readCurrentGoal(ctx, exec.agent)
      if (goal === undefined) return
      const workspace = stateWorkspaceFor(ctx, exec.agent)
      if (result.isError === true) {
        releaseDecisionGuard(workspace, goal.id, String(exec.callId))
      } else {
        promoteDecisionGuard(workspace, goal.id, String(exec.callId), 'pending')
      }
    } catch {
      // The guard is an audit ledger; a failure must not mask the result.
    }
  })
}

/**
 * Work checkpoints: one structured decision recorded at a substantial root turn
 * close. Detection reads the tool results the supervisor already observes; the
 * close gate steers, but never starts, continues, or cancels a turn, and never
 * changes the goal.
 */

/** Tool names that count as worker starts for the trigger and the parallel gate. */
const WORKER_START_TOOLS = Object.freeze([
  'subagent',
  'subagent_fork',
  'spawn_teammate',
  'workflow',
  'delegate',
])

/** Tool names whose successful result is a write for the trigger. */
const WRITE_TOOLS = Object.freeze(['edit', 'write'])

/** Tool names whose arguments carry one shell command. */
const SHELL_TOOLS = Object.freeze(['pwsh', 'bash', 'terminal_send'])

/**
 * Classify a shell tool's structured result. Only the canonical foreground
 * shape with a clean exit proves success; any other shape is unreadable and
 * must never be presented as success.
 */
function shellOutcomeOf(result: {
  readonly isError?: unknown
  readonly value?: unknown
}): ShellOutcome {
  if (result.isError === true) return 'failure'
  const value = isRecord(result.value) ? result.value : undefined
  if (value === undefined || value.kind !== 'foreground') return 'unreadable'
  const exitCode = value.exitCode
  const signal = value.signal
  if (
    (typeof exitCode !== 'number' && exitCode !== null) ||
    (typeof signal !== 'string' && signal !== null)
  ) {
    return 'unreadable'
  }
  if (typeof value.timedOut !== 'boolean' || typeof value.aborted !== 'boolean') return 'unreadable'
  let denied = false
  let runnerFailed = false
  if (value.sandbox !== undefined) {
    if (!isRecord(value.sandbox) || typeof value.sandbox.denied !== 'boolean') return 'unreadable'
    denied = value.sandbox.denied
    runnerFailed = value.sandbox.runnerFailed === true
  }
  const clean =
    exitCode === 0 &&
    signal === null &&
    value.timedOut === false &&
    value.aborted === false &&
    !denied &&
    !runnerFailed
  return clean ? 'success' : 'failure'
}

/** Tool the model calls to record its decision. */
const CHECKPOINT_TOOL = 'work_checkpoint'

/** Tool whose successful result is a user answer, not a turn-closing event. */
const ASK_USER_QUESTION_TOOL = 'ask_user_question'

/** Local checkpoint records; machine-local scratch and never a tracked file. */
const WORK_CHECKPOINT_DIR = join('.dsh', 'work-checkpoints')

/** Bounds for the record fields, the observed evidence, and the request. */
const MAX_CHECKPOINT_ITEMS = 8
const MAX_LANES = 8
const MAX_SCOPE_ITEMS = 8
const MAX_CHECKPOINT_ITEM_CHARS = 240
const MAX_CHECKPOINT_NEXT_CHARS = 400
const MAX_CHECKPOINT_PATHS = 5
const MAX_CHECKPOINT_GROUPS = 3
const MAX_CHECKPOINT_PATH_CHARS = 120
const MAX_CHECKPOINT_SUMMARY_CHARS = 900

/** Tool lookup the worker-start availability check reads; the registry is optional. */
interface ToolLookup {
  get(name: string, scope?: unknown): unknown
}

/** Whether a registered tool is visible to this agent; an absent registry is absent capability. */
function toolVisible(ctx: Context, agent: Agent, name: string): boolean {
  const tools = optionalService<ToolLookup>(ctx, 'tools')
  if (tools === undefined) return false
  try {
    return tools.get(name, agent) !== undefined
  } catch {
    return false
  }
}

/** Whether a delegate result's first line reports a started run rather than reuse. */
function delegateStarted(resultText: string): boolean {
  // Answer-contract results always ran a target and END with this trailer; a
  // cached record may quote it inside its evidence, which proves nothing.
  if (
    resultText
      .trimEnd()
      .endsWith('(no gate record: this answer does not satisfy a strict review rule)')
  ) {
    return true
  }
  const first = resultText.split(/\r?\n/u)[0] ?? ''
  if (/^rule "[^"]+" review (?:already pending|queued)$/u.test(first)) return false
  // Only the engine's own cached-record envelope is a reuse; worker answers may
  // contain the words "reused record" without being one.
  return !/^rule "[^"]+" (?:PASS|FINDINGS|ERROR) \(reused record /u.test(first)
}

/** The stable id one turn's checkpoint carries; a parallel worker tags its arguments with it. */
function checkpointIdFor(sessionId: string, turn: number): string {
  const digest = createHash('sha256').update(`${sessionId}:${turn}`).digest('hex').slice(0, 8)
  return `checkpoint-${turn}-${digest}`
}

/** The hashed session directory under the workspace's local state. */
function checkpointDirectory(workspace: string, sessionId: string): string {
  return join(
    workspace,
    WORK_CHECKPOINT_DIR,
    createHash('sha256').update(sessionId).digest('hex').slice(0, 16),
  )
}

/** The one record path for one turn; a repeated call replaces the same record. */
function checkpointPathFor(workspace: string, sessionId: string, turn: number): string {
  return join(checkpointDirectory(workspace, sessionId), `${turn}.json`)
}

/** The workspace-relative path shown in model-facing text (never an absolute path). */
function displayCheckpointPath(workspace: string, path: string): string {
  return path.slice(workspace.length).replaceAll('\\', '/').replace(/^\//u, '')
}

/** Lane states a checkpoint plan can carry. */
const LANE_STATES = Object.freeze(['running', 'blocked', 'done'])
type LaneState = (typeof LANE_STATES)[number]

/** Remedy actions the plugin can verify before the close. */
const BOTTLENECK_ACTIONS = Object.freeze(['worker_start', 'lead_action', 'user_decision'])
type BottleneckAction = (typeof BOTTLENECK_ACTIONS)[number]

/** One lane of the plan: its owner, its owned scope, its mode, and its state. */
export interface LanePlan {
  readonly id: string
  readonly owner: string
  readonly scope: readonly string[]
  readonly state: LaneState
  readonly blockedBy: readonly string[]
  /** `write` (default) needs its own worktree root; `read` may share the lead's. */
  readonly mode: 'read' | 'write'
  /** Whether the call omitted `mode`; a plan-bound lane then inherits the heading's. */
  readonly modeOmitted?: boolean
  /** Digest of the unredacted lane id, for a bounded record id. */
  readonly idDigest?: string
}

/** The bottleneck and the remedy the plugin verifies before the close. */
interface BottleneckPlan {
  readonly id: string
  readonly owner: string
  readonly action: BottleneckAction
  readonly blockingLanes: readonly string[]
  readonly targets: readonly string[]
}

/** A plan-bound lane id names the change and the heading position: `<change>#<n>`. */
const PLAN_LANE_ID = /^([a-z0-9][a-z0-9-]*)#([1-9][0-9]*)$/u

/** The lane id grammar the one-tag parser accepts: a short name or a plan id. */
const LANE_ID = /^[a-z0-9][a-z0-9-]*(?:#[1-9][0-9]*)?$/u

/** One worker-start tag a lane start carries in its name or description. */
interface LaneStartTag {
  readonly kind: 'plan' | 'checkpoint'
  readonly text: string
  readonly change?: string
  readonly n?: number
  readonly checkpointId?: string
  readonly laneId?: string
}

const PLAN_TAG =
  /(?<![A-Za-z0-9_-])lane-tag:\s*([a-z0-9][a-z0-9-]*)#([1-9][0-9]*)(?![0-9A-Za-z_#-])/gu
const CHECKPOINT_TAG =
  /(?<![A-Za-z0-9_-])checkpoint-lane:\s*([A-Za-z0-9][A-Za-z0-9._:-]*)\/([a-z0-9][a-z0-9-]*(?:#[1-9][0-9]*)?)(?![0-9A-Za-z_#-])/gu

/**
 * Every tag occurrence in a worker start's name or description, in field order.
 * Occurrences are never collapsed: two identical tags are two tags.
 */
function startTagsOf(argumentsValue: Readonly<Record<string, unknown>>): LaneStartTag[] {
  const tags: LaneStartTag[] = []
  for (const field of ['name', 'description'] as const) {
    const value = argumentsValue[field]
    if (typeof value !== 'string') continue
    for (const match of value.matchAll(PLAN_TAG)) {
      const change = match[1]
      const n = Number(match[2])
      if (change === undefined || !Number.isSafeInteger(n)) continue
      tags.push({ kind: 'plan', text: `lane-tag: ${change}#${String(n)}`, change, n })
    }
    for (const match of value.matchAll(CHECKPOINT_TAG)) {
      const checkpointId = match[1]
      const laneId = match[2]
      if (checkpointId === undefined || laneId === undefined) continue
      tags.push({
        kind: 'checkpoint',
        text: `checkpoint-lane: ${checkpointId}/${laneId}`,
        checkpointId,
        laneId,
      })
    }
  }
  return tags
}

/** One pending tagged start captured before dispatch, with its lane fingerprint. */
interface PendingLaneStart {
  readonly callId: string
  readonly tag: LaneStartTag
  readonly laneKey: string
  readonly fingerprint: string
  readonly mode: 'read' | 'write'
  readonly scope?: readonly string[]
  /** The repository store that owns this write reservation. */
  readonly store?: string
  readonly cwd?: string
  /** The verified linked-worktree root of a write lane. */
  readonly root?: string
}

/** One live lane assignment: the child handle and the fingerprint captured at start. */
interface LaneAssignment {
  readonly laneKey: string
  readonly fingerprint: string
  readonly handle: string
  readonly callId: string
  readonly mode: 'read' | 'write'
  readonly root?: string
}

/** A stable fingerprint of one lane as it stands now. */
function laneIdDigest(id: string): string {
  return createHash('sha256').update(id).digest('hex').slice(0, 16)
}

function laneFingerprint(lane: LanePlan): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        id: lane.id,
        owner: lane.owner,
        scope: [...lane.scope].sort(),
        mode: lane.mode,
      }),
    )
    .digest('hex')
    .slice(0, 16)
}

/** The canonical absolute root of one `cwd`, folded for comparison. */
function canonicalRoot(workspace: string, cwd: string): string {
  const absolute =
    isAbsolute(cwd) || /^[A-Za-z]:[\\/]/u.test(cwd) ? resolve(cwd) : resolve(workspace, cwd)
  const folded = absolute.replaceAll('\\', '/').replace(/\/+$/u, '')
  return process.platform === 'win32' ? folded.toLowerCase() : folded
}

/** Whether one canonical path is the other or lies beneath it. */
function rootContains(outer: string, inner: string): boolean {
  return outer === inner || inner.startsWith(`${outer}/`)
}

/** Whether a scope entry names one shared resource instead of a path. */
function isResourceScope(entry: string): boolean {
  const trimmed = entry.trim()
  if (!trimmed.startsWith('resource:')) return false
  const name = trimmed.slice('resource:'.length).trim()
  // A path-valued resource is not a usable identifier: it never serializes.
  return (
    name !== '' &&
    !name.includes('[path]') &&
    !name.includes('[workspace]') &&
    !/^[A-Za-z]:[\\/]|^[/\\]/u.test(name)
  )
}

/** The virtual root of the relative path space; no real path can contain it. */
const RELATIVE_ROOT = '\u0000'

/** Virtual ancestors above the working directory, so any parent depth stays comparable. */
const RELATIVE_BASE = Object.freeze([...Array.from({ length: 16 }, () => 'p'), 'cwd'])

/** Resolve one path field against the workspace; a Windows root-relative path
 * belongs to the workspace drive, and a UNC share keeps its own root. */
function resolveFromWorkspace(value: string, workspace: string): string {
  const trimmed = value.trim()
  const unified = trimmed.replaceAll('\\', '/')
  if (unified.startsWith('//')) return trimmed
  if (/^[A-Za-z]:/u.test(unified)) return trimmed
  if (unified.startsWith('/')) {
    const drive = /^([A-Za-z]:)/u.exec(workspace.replaceAll('\\', '/'))?.[1]
    return drive === undefined ? trimmed : `${drive}${unified}`
  }
  // A workspace that already ends in a separator must not push the join over a
  // second one: `//` plus a relative segment reads as a UNC path, not the root.
  return `${workspace.replace(/[\\/]+$/u, '')}/${trimmed}`
}

/**
 * Normalize one workspace-resolved path: separators unified, dot segments
 * resolved, case folded. A relative base keeps the ancestor chain so `../..`
 * still contains `src` when the workspace itself is relative.
 */
function normalizeScopePath(value: string, workspace: string): string {
  const unified = resolveFromWorkspace(value, workspace).replaceAll('\\', '/')
  const rooted = unified.startsWith('/') || /^[A-Za-z]:(\/|$)/u.test(unified)
  // A leading // is a network share on Windows, never the local drive root; its
  // server and share components are a boundary no parent segment can cross, and
  // a drive letter is a boundary too.
  const unc = unified.startsWith('//')
  const drive = !unc && /^[A-Za-z]:/u.test(unified) ? 1 : 0
  const protectedPrefix = unc ? 2 : drive
  const parts: string[] = rooted ? [] : [...RELATIVE_BASE]
  for (const part of unified.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      // An unmatched parent stays visible, so '../a' never collapses onto 'a'.
      if (parts.length > protectedPrefix && parts.at(-1) !== '..') parts.pop()
      else if (!rooted) parts.push('..')
      continue
    }
    parts.push(part)
  }
  const joined = parts.join('/').toLowerCase()
  if (!rooted) return `${RELATIVE_ROOT}${joined}`
  return unc ? `//${joined}` : `/${joined}`
}

/** Whether one path equals another or lies beneath it by path component. */
function pathContains(outer: string, inner: string): boolean {
  if (outer === inner) return true
  // The local root contains local paths only, never a UNC share.
  if (outer === '/') return inner.startsWith('/') && !inner.startsWith('//')
  return inner.startsWith(`${outer}/`)
}

/**
 * Whether two lanes' scopes overlap; a `resource:` entry matches only itself
 * exactly, and a trailing `/**` covers every path beneath it.
 */
function scopesOverlap(
  left: readonly string[],
  right: readonly string[],
  workspace: string,
): boolean {
  for (const leftEntry of left) {
    for (const rightEntry of right) {
      const leftResource = isResourceScope(leftEntry)
      const rightResource = isResourceScope(rightEntry)
      if (leftResource || rightResource) {
        if (leftResource && rightResource && leftEntry.trim() === rightEntry.trim()) return true
        continue
      }
      const one = normalizeScopePath(leftEntry, workspace)
      const other = normalizeScopePath(rightEntry, workspace)
      if (pathContains(one, other) || pathContains(other, one)) return true
      // A recursive glob (`src/**`) covers every path beneath its prefix.
      for (const [pattern, path] of [
        [leftEntry, rightEntry],
        [rightEntry, leftEntry],
      ] as const) {
        const trimmed = pattern.trim().replaceAll('\\', '/').replace(/\/+$/u, '')
        if (!trimmed.endsWith('/**')) continue
        const prefix = normalizeScopePath(trimmed.slice(0, -3), workspace)
        if (pathContains(prefix, normalizeScopePath(path, workspace))) return true
      }
    }
  }
  return false
}

/** A lane is runnable when it runs and every lane blocking it is done. */
function laneRunnable(lane: LanePlan, byId: ReadonlyMap<string, LanePlan>): boolean {
  if (lane.state !== 'running') return false
  return lane.blockedBy.every((id) => byId.get(id)?.state === 'done')
}

/** Whether one runnable lane shares a `resource:` entry with another runnable lane. */
function resourceSerial(lane: LanePlan, runnable: readonly LanePlan[]): boolean {
  return runnable.some(
    (other) =>
      other.id !== lane.id &&
      lane.scope.some(
        (entry) =>
          isResourceScope(entry) && other.scope.some((peer) => peer.trim() === entry.trim()),
      ),
  )
}

/**
 * Whether the plan holds work a worker must take: a runnable lane whose owner is
 * not the lead and that is not part of a shared-resource serial group. One such
 * lane is enough; the gate trigger is the lane, not a pair.
 */
export function computesParallel(lanes: readonly LanePlan[], _workspace: string): boolean {
  const byId = new Map(lanes.map((lane) => [lane.id, lane]))
  const runnable = lanes.filter((lane) => laneRunnable(lane, byId))
  return runnable.some((lane) => lane.owner !== 'lead' && !resourceSerial(lane, runnable))
}
/** Lanes not `done`, in plan order: the remainder is derived, never stated. */
function derivedRemaining(lanes: readonly LanePlan[]): string[] {
  return lanes.filter((lane) => lane.state !== 'done').map((lane) => lane.id)
}

/** Reject two plan ids that only differ after the record's display normalization. */
function assertStoredIdsUnique(lanes: readonly LanePlan[]): void {
  const seen = new Set<string>()
  for (const lane of lanes) {
    if (seen.has(lane.id)) {
      throw new Error('work_checkpoint.lanes ids collide after redaction; use distinct short ids')
    }
    seen.add(lane.id)
  }
}

/** One level-2 heading of a task plan, as the checkpoint gate reads it. */
interface PlanHeading {
  readonly n: number
  readonly title: string
  readonly owned: readonly string[]
  readonly mode: 'read' | 'write'
}

function headingToken(token: string): {
  path?: string
  mode?: 'read' | 'write'
  resource?: string
} {
  const trimmed = token.trim()
  if (/^resource:\s*\S/iu.test(trimmed)) return { resource: trimmed }
  const mode = /^mode:\s*(read|write)\s*$/iu.exec(trimmed)
  if (mode !== null) return { mode: mode[1]?.toLowerCase() as 'read' | 'write' }
  if (/[\\/]|\*/u.test(trimmed) || /^[A-Za-z0-9_.-]+\.[A-Za-z0-9]+$/u.test(trimmed)) {
    return { path: trimmed }
  }
  return {}
}

/** The OpenSpec root enclosing a session directory; the plan lives there. */
function planRoot(workspace: string): string {
  let current = resolve(workspace)
  for (;;) {
    try {
      readdirSync(join(current, 'openspec', 'changes'))
      return current
    } catch {
      const parent = resolve(current, '..')
      if (parent === current) return workspace
      current = parent
    }
  }
}

/** The level-2 headings of one change, or undefined when its plan is unreadable. */
function planHeadings(workspace: string, change: string): PlanHeading[] | undefined {
  let markdown: string
  try {
    markdown = readFileSync(
      join(planRoot(workspace), 'openspec', 'changes', change, 'tasks.md'),
      'utf8',
    )
  } catch {
    return undefined
  }
  const headings: PlanHeading[] = []
  for (const line of markdown.split(/\r?\n/u)) {
    if (!line.startsWith('## ')) continue
    const title = line.slice(3).trim()
    const owned: string[] = []
    let mode: 'read' | 'write' = 'write'
    for (const match of title.matchAll(/`([^`]+)`/gu)) {
      const token = headingToken(match[1] ?? '')
      if (token.path !== undefined) owned.push(token.path)
      else if (token.mode !== undefined) mode = token.mode
    }
    headings.push({ n: headings.length + 1, title, owned, mode })
  }
  return headings
}

/** The lane fingerprint both lane gates compute for a tasks.md heading. */
function planHeadingFingerprint(
  change: string,
  heading: { readonly title: string; readonly owned: readonly string[] },
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        change,
        title: heading.title.replace(/\s+/gu, ' ').trim(),
        owned: [...heading.owned].sort(),
      }),
    )
    .digest('hex')
    .slice(0, 16)
}

/**
 * Resolve every plan-bound lane's mode from its heading: an omitted mode
 * inherits the heading's, and an explicit mismatch is refused at recording time.
 * An unreadable plan or a missing heading keeps the declared mode (the gate
 * fails open).
 */
function resolveLaneModes(lanes: readonly LanePlan[], workspace: string): LanePlan[] {
  return lanes.map((lane) => {
    const plan = PLAN_LANE_ID.exec(lane.id)
    if (plan === null) return lane
    const heading = planHeadings(workspace, plan[1] ?? '')?.find(
      (entry) => entry.n === Number(plan[2]),
    )
    if (heading === undefined) return lane
    if (lane.modeOmitted === true) return { ...lane, mode: heading.mode }
    if (lane.mode !== heading.mode) {
      throw new Error(
        `work_checkpoint lane "${lane.id}" declares mode "${lane.mode}" but its heading is "${heading.mode}"; omit the lane mode to inherit the heading, or match it`,
      )
    }
    return lane
  })
}

/**
 * The close-time mode resolution: an unchanged heading inherits its mode, but a
 * heading edited after the checkpoint makes the recorded plan stale. A stale
 * plan is a refusal, never an unreadable plan that lets every outstanding lane
 * through.
 */
function currentLaneModes(
  lanes: readonly LanePlan[],
  workspace: string,
  storedModes: ReadonlyMap<string, string> = new Map(),
): { readonly lanes: LanePlan[]; readonly stale?: string } {
  let stale: string | undefined
  const current = lanes.map((lane) => {
    const plan = PLAN_LANE_ID.exec(lane.id)
    if (plan === null) return lane
    const heading = planHeadings(workspace, plan[1] ?? '')?.find(
      (entry) => entry.n === Number(plan[2]),
    )
    if (heading === undefined) return lane
    if (lane.modeOmitted === true) {
      const stored = storedModes.get(lane.id)
      if (stored !== undefined && stored !== heading.mode) {
        stale ??= `the checkpoint lane "${lane.id}" changed its heading mode from "${stored}" to "${heading.mode}"; amend the checkpoint with work_checkpoint before the close`
      }
      return { ...lane, mode: heading.mode }
    }
    if (lane.mode !== heading.mode) {
      stale ??= `the checkpoint lane "${lane.id}" changed its heading mode from "${lane.mode}" to "${heading.mode}"; amend the checkpoint with work_checkpoint before the close`
    }
    return lane
  })
  return stale === undefined ? { lanes: current } : { lanes: current, stale }
}

/**
 * The plan-level ownership refusal: at most one runnable lead lane, before any
 * resource grouping. Also enforced when a continue plan is recorded, so a plan
 * that cannot start its workers is never accepted just because no worker tool is
 * visible at that moment.
 */
function oneLeadIssue(lanes: readonly LanePlan[]): string | undefined {
  const byId = new Map(lanes.map((lane) => [lane.id, lane]))
  const runnable = lanes.filter((lane) => laneRunnable(lane, byId))
  const lead = runnable.filter((lane) => lane.owner === 'lead')
  if (lead.length <= 1) return undefined
  return `the plan has ${String(lead.length)} runnable lead-owned lanes (positions ${lead
    .map((lane) => String(lanes.indexOf(lane) + 1))
    .join(
      ', ',
    )}); at most one runnable lane may be owned by lead, even when two lead lanes share a resource. Reassign the others to a non-lead owner or order them with blockedBy.`
}

/**
 * The plan-level ownership and overlap refusal: at most one runnable lead lane
 * (before any resource grouping), and two runnable lanes with overlapping path
 * scopes must be merged or ordered. A shared resource never excuses overlapping
 * writes; it is applied only to otherwise disjoint lanes.
 */
function lanePlanIssues(lanes: readonly LanePlan[], workspace: string): string[] {
  const byId = new Map(lanes.map((lane) => [lane.id, lane]))
  const runnable = lanes.filter((lane) => laneRunnable(lane, byId))
  const issues: string[] = []
  const lead = oneLeadIssue(lanes)
  if (lead !== undefined) issues.push(lead)
  const pathScopes = (lane: LanePlan): string[] =>
    lane.scope.filter((entry) => !entry.trim().startsWith('resource:'))
  for (let left = 0; left < runnable.length; left += 1) {
    for (let right = left + 1; right < runnable.length; right += 1) {
      const one = runnable[left] as LanePlan
      const other = runnable[right] as LanePlan
      if (pathScopes(one).length === 0 || pathScopes(other).length === 0) continue
      if (!scopesOverlap(pathScopes(one), pathScopes(other), workspace)) continue
      issues.push(
        `lanes "${one.id}" and "${other.id}" have overlapping path scopes; merge their scopes or order one with blockedBy instead of treating them as parallel work.`,
      )
    }
  }
  return issues
}

/** The lane assignments still live and matching the current plan. */
function liveAssignments(
  assignments: ReadonlyMap<string, LaneAssignment>,
  lanes: readonly LanePlan[],
  workspace: string,
): LaneAssignment[] {
  const current = new Map<string, string>()
  for (const lane of lanes) {
    const plan = PLAN_LANE_ID.exec(lane.id)
    if (plan === null) {
      current.set(lane.id, laneFingerprint(lane))
      continue
    }
    const heading = planHeadings(workspace, plan[1] ?? '')?.find(
      (entry) => entry.n === Number(plan[2]),
    )
    if (heading !== undefined) {
      current.set(lane.id, planHeadingFingerprint(plan[1] ?? '', heading))
    }
  }
  const live: LaneAssignment[] = []
  for (const assignment of assignments.values()) {
    if (current.get(assignment.laneKey) !== assignment.fingerprint) continue
    live.push(assignment)
  }
  return live
}

/**
 * The runnable lanes a worker must take: non-lead, not resource-serial, and not
 * covered by a live tagged assignment with the matching fingerprint and a valid
 * write root. Returns the missing lanes in plan order.
 */
function missingWorkerLanes(
  lanes: readonly LanePlan[],
  workspace: string,
  assignments: ReadonlyMap<string, LaneAssignment>,
  leadRoot = workspace,
): LanePlan[] {
  const byId = new Map(lanes.map((lane) => [lane.id, lane]))
  const runnable = lanes.filter((lane) => laneRunnable(lane, byId))
  const live = liveAssignments(assignments, lanes, workspace)
  const writeRoots = new Map<string, string>()
  for (const assignment of live) {
    if (assignment.mode !== 'write' || assignment.root === undefined) continue
    if (!writeRoots.has(assignment.root)) writeRoots.set(assignment.root, assignment.laneKey)
  }
  const lead = canonicalRoot(leadRoot, leadRoot)
  const missing: LanePlan[] = []
  for (const lane of runnable) {
    if (lane.owner === 'lead' || resourceSerial(lane, runnable)) continue
    const plan = PLAN_LANE_ID.exec(lane.id)
    let fingerprint = laneFingerprint(lane)
    if (plan !== null) {
      const heading = planHeadings(workspace, plan[1] ?? '')?.find(
        (entry) => entry.n === Number(plan[2]),
      )
      if (heading !== undefined) fingerprint = planHeadingFingerprint(plan[1] ?? '', heading)
    }
    const assignment = live.find(
      (entry) => entry.laneKey === lane.id && entry.fingerprint === fingerprint,
    )
    let covered = assignment !== undefined
    if (covered && assignment !== undefined && lane.mode === 'write') {
      const root = assignment.root
      covered =
        root !== undefined &&
        !rootContains(lead, root) &&
        writeRoots.get(root) === assignment.laneKey
    }
    if (!covered) missing.push(lane)
  }
  return missing
}

/** The checkpoint records of this session up to one turn, newest first. */
function checkpointRecords(
  workspace: string,
  sessionId: string,
  latestTurn: number,
  limit: number,
): Record<string, unknown>[] {
  if (limit <= 0) return []
  let names: string[]
  try {
    names = readdirSync(checkpointDirectory(workspace, sessionId))
  } catch {
    return []
  }
  const turns = names
    .map((name) => Number(/^(\d+)\.json$/u.exec(name)?.[1] ?? Number.NaN))
    .filter((turn) => Number.isSafeInteger(turn) && turn <= latestTurn)
    .sort((left, right) => right - left)
    .slice(0, limit)
  const records: Record<string, unknown>[] = []
  for (const turn of turns) {
    try {
      const value: unknown = JSON.parse(
        readFileSync(checkpointPathFor(workspace, sessionId, turn), 'utf8'),
      )
      if (isRecord(value)) records.push(value)
    } catch {
      // An unreadable record is not a plan; the next checkpoint writes a new one.
    }
  }
  return records
}

/** One persisted checkpoint receipt whose write-time digest and call identity verify. */
interface CheckpointDecisionKey {
  readonly id: string
  readonly askCallId: string
}

interface CheckpointReceipt {
  readonly record: Record<string, unknown>
  readonly decisions: readonly CheckpointDecision[]
  readonly decisionKeys?: readonly CheckpointDecisionKey[]
  readonly epoch?: GoalEpoch
}

/** The stored decision list, dropping malformed entries instead of trusting them. */
function receiptDecisions(raw: unknown): CheckpointDecision[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const decisions: CheckpointDecision[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) return undefined
    if (typeof entry.id !== 'string' || typeof entry.askCallId !== 'string') return undefined
    if (entry.kind !== 'answered' && entry.kind !== 'assumed') return undefined
    decisions.push({
      id: entry.id,
      askCallId: entry.askCallId,
      kind: entry.kind,
      ...(typeof entry.option === 'string' ? { option: entry.option } : {}),
      ...(typeof entry.answer === 'string' ? { answer: entry.answer } : {}),
      ...(Array.isArray(entry.selected)
        ? { selected: entry.selected.filter((item): item is string => typeof item === 'string') }
        : {}),
      ...(typeof entry.reversible === 'boolean' ? { reversible: entry.reversible } : {}),
      at: typeof entry.at === 'string' ? entry.at : new Date().toISOString(),
    })
  }
  return decisions
}

/**
 * Authenticate one successful `work_checkpoint` call: the record must carry the
 * call id and the digest returned by the tool, and its stored decisions must
 * reproduce that digest. A locally edited receipt therefore never authorizes
 * continuation or releases a withholding.
 */
function verifiedCheckpointReceipt(
  agent: Agent,
  workspace: string,
  callId: string,
  turn: number,
): CheckpointReceipt | undefined {
  const record = checkpointRecords(workspace, agent.session.id, turn, 1)[0]
  if (
    record === undefined ||
    record.callId !== callId ||
    typeof record.checkpoint !== 'string' ||
    typeof record.revision !== 'number'
  ) {
    return undefined
  }
  let resultText: string | undefined
  for (const event of sessionEvents(agent)) {
    if (
      event.type === 'tool/result' &&
      String(event.data.message.toolCallId) === callId &&
      event.data.message.isError !== true
    ) {
      resultText = toolResultText(event)
    }
  }
  if (resultText === undefined) return undefined
  const digest = /Decision digest ([a-f0-9]{64}); call /u.exec(resultText)?.[1]
  if (digest === undefined || record.digest !== digest) return undefined
  const decisions = receiptDecisions(record.decisions)
  if (decisions === undefined) return undefined
  const age =
    typeof record.bottleneckAge === 'number'
      ? {
          bottleneckAge: record.bottleneckAge,
          ...(typeof record.bottleneckChanged === 'boolean'
            ? { bottleneckChanged: record.bottleneckChanged }
            : {}),
        }
      : undefined
  const rawEpoch = record.epoch
  const epoch =
    isRecord(rawEpoch) &&
    typeof rawEpoch.goalId === 'string' &&
    typeof rawEpoch.objectiveDigest === 'string' &&
    typeof rawEpoch.materialCounter === 'number'
      ? {
          goalId: rawEpoch.goalId,
          objectiveDigest: rawEpoch.objectiveDigest,
          materialCounter: rawEpoch.materialCounter,
        }
      : undefined
  const recordedNext = typeof record.next === 'string' ? record.next : undefined
  const recordedKeys = Array.isArray(record.decisionKeys)
    ? record.decisionKeys.filter(
        (entry): entry is { id: string; askCallId: string } =>
          isRecord(entry) && typeof entry.id === 'string' && typeof entry.askCallId === 'string',
      )
    : undefined
  if (
    checkpointDigestOf(
      record.checkpoint,
      record.revision,
      record.decisions as readonly CheckpointDecision[],
      age,
      epoch,
      recordedNext,
      recordedKeys,
    ) !== digest
  ) {
    return undefined
  }
  // The full-identity hashes are optional for a legacy record; a present but
  // malformed list disables keyed matching instead of trusting a partial pair.
  let decisionKeys: CheckpointDecisionKey[] | undefined
  if (Array.isArray(record.decisionKeys) && record.decisionKeys.length === decisions.length) {
    const parsed: CheckpointDecisionKey[] = []
    for (const entry of record.decisionKeys) {
      if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.askCallId !== 'string') {
        parsed.length = 0
        break
      }
      parsed.push({ id: entry.id, askCallId: entry.askCallId })
    }
    if (parsed.length === decisions.length) decisionKeys = parsed
  }
  return {
    record,
    decisions,
    ...(decisionKeys === undefined ? {} : { decisionKeys }),
    ...(epoch === undefined ? {} : { epoch }),
  }
}

/** The receipt decisions that may settle a pending ask or release a plan. */
function receiptDecisionsFor(
  receipt: CheckpointReceipt | undefined,
  epoch: GoalEpoch | undefined,
): readonly CheckpointDecision[] {
  if (receipt === undefined) return []
  const assumedFresh =
    epoch !== undefined && receipt.epoch !== undefined && epochMatches(receipt.epoch, epoch)
  return receipt.decisions.filter((decision) => decision.kind !== 'assumed' || assumedFresh)
}

/** The full-identity hashes of the same decisions receiptDecisionsFor returns. */
function receiptDecisionKeysFor(
  receipt: CheckpointReceipt | undefined,
  epoch: GoalEpoch | undefined,
): readonly CheckpointDecisionKey[] {
  if (receipt?.decisionKeys === undefined) return []
  const assumedFresh =
    epoch !== undefined && receipt.epoch !== undefined && epochMatches(receipt.epoch, epoch)
  return receipt.decisionKeys.filter((_key, index) => {
    const decision = receipt.decisions[index]
    return decision !== undefined && (decision.kind !== 'assumed' || assumedFresh)
  })
}

/** The lane states one stored record carries, when it is a readable plan. */ function recordLaneStates(
  record: Record<string, unknown>,
): Map<string, LaneState> | undefined {
  if (!Array.isArray(record.lanes)) return undefined
  const states = new Map<string, LaneState>()
  for (const raw of record.lanes) {
    if (!isRecord(raw)) return undefined
    const id = raw.id
    const state = raw.state
    if (typeof id !== 'string' || id === '') return undefined
    if (!LANE_STATES.includes(state as LaneState)) return undefined
    states.set(id, state as LaneState)
  }
  return states
}

/** The lane unchanged counts one stored record carries, when it is readable. */
function recordLaneAges(record: Record<string, unknown>): Map<string, number> | undefined {
  if (!Array.isArray(record.laneAges)) return undefined
  const ages = new Map<string, number>()
  for (const raw of record.laneAges) {
    if (!isRecord(raw)) return undefined
    const id = raw.id
    const count = raw.checkpoints
    if (typeof id !== 'string' || id === '') return undefined
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) return undefined
    ages.set(id, count)
  }
  return ages
}

/** The blocking lane ids one stored record's bottleneck lists. */
function recordBlockingLanes(record: Record<string, unknown>): string[] {
  const raw = record.bottleneck
  if (!isRecord(raw) || !Array.isArray(raw.blockingLanes)) return []
  return raw.blockingLanes.filter((id): id is string => typeof id === 'string')
}

/**
 * A stable, display-free identity for a bottleneck's owner and blocking lane
 * set. The set is compared because the age counts the same owner and the same
 * set of blocking lane ids; duplicates and order do not matter.
 */
function bottleneckKeyOf(bottleneck: BottleneckPlan): string {
  const blocking = [...new Set(bottleneck.blockingLanes)].sort()
  return createHash('sha256')
    .update(JSON.stringify({ owner: bottleneck.owner, blocking }))
    .digest('hex')
    .slice(0, 16)
}

/** One checkpoint's bottleneck age and whether a route change reset it. */
interface BottleneckAge {
  readonly age: number
  readonly changed: boolean
}

/**
 * How many consecutive checkpoints named the same bottleneck owner without any
 * of its blocking lanes moving on. `changed` is the route-change escape, counted
 * separately so a threshold of 1 still permits it.
 */
function bottleneckAgeOf(
  previous: Record<string, unknown> | undefined,
  bottleneck: BottleneckPlan | undefined,
  storedPlan: readonly LanePlan[],
  workspace: string,
  hostBlocked: ReadonlySet<string> = new Set(),
): BottleneckAge {
  if (bottleneck === undefined) return { age: 0, changed: false }
  const priorKey = previous?.bottleneckKey
  const storedAge = previous?.bottleneckAge
  if (typeof priorKey !== 'string' || priorKey === '') return { age: 1, changed: false }
  if (typeof storedAge !== 'number' || !Number.isSafeInteger(storedAge) || storedAge < 1) {
    return { age: 1, changed: false }
  }
  if (priorKey !== bottleneckKeyOf(bottleneck)) return { age: 1, changed: true }
  // A blocking lane that moved on is a route change, not an aged bottleneck.
  // Compare the stored identities, and the union of both blocking sets, so
  // dropping a lane cannot reset the count.
  const previousStates = previous === undefined ? undefined : recordLaneStates(previous)
  const currentStates = new Map(storedPlan.map((lane) => [lane.id, lane.state]))
  const blockingIds = new Set(recordBlockingLanes(previous as Record<string, unknown>))
  for (const id of bottleneck.blockingLanes) {
    blockingIds.add(storedText(id, workspace, MAX_CHECKPOINT_PATH_CHARS))
  }
  for (const id of blockingIds) {
    const before = previousStates?.get(id)
    const after = currentStates.get(id)
    // The host's own dependent-lane mark is not a route change.
    if (hostBlocked.has(id) && before === 'running' && after === 'blocked') continue
    if (before !== undefined && after !== undefined && before !== after) {
      return { age: 1, changed: true }
    }
  }
  return { age: storedAge + 1, changed: false }
}

/**
 * The age and route-change flag this checkpoint's own record stored. A failed
 * write leaves an older record behind — another turn's or the same turn's
 * earlier checkpoint — and that record is never evidence about this checkpoint,
 * so the check binds to the revision the current call attempted.
 */
function recordedBottleneckAge(
  workspace: string,
  sessionId: string,
  turn: number,
  checkpointId: string,
  bottleneckKey: string,
  revision: number | undefined,
): BottleneckAge | undefined {
  const record = checkpointRecords(workspace, sessionId, turn, 1)[0]
  if (revision === undefined || record?.revision !== revision) return undefined
  if (record?.checkpoint !== checkpointId) return undefined
  if (record.bottleneckKey !== bottleneckKey) return undefined
  const age = record.bottleneckAge
  if (typeof age !== 'number' || !Number.isSafeInteger(age) || age < 1) return undefined
  return { age, changed: record.bottleneckChanged === true }
}

/** Lanes whose stored unchanged-checkpoint count reached the threshold. */
function staleLanes(
  record: Record<string, unknown> | undefined,
  threshold: number,
): { id: string; state: LaneState; checkpoints: number }[] {
  if (record === undefined || threshold < 1) return []
  const states = recordLaneStates(record)
  const ages = recordLaneAges(record)
  if (states === undefined || ages === undefined) return []
  const stale: { id: string; state: LaneState; checkpoints: number }[] = []
  for (const [id, count] of ages) {
    const state = states.get(id)
    if (state !== undefined && count >= threshold) stale.push({ id, state, checkpoints: count })
  }
  return stale
}

/** The turn number of the last opened turn, or undefined when none is open. */
function openTurnNumber(agent: Agent): number | undefined {
  const events = sessionEvents(agent)
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type === 'turn/start') return event.data.turn
  }
  return undefined
}

/** One observed call in the open turn. */
interface ObservedTurnCall {
  readonly index: number
  readonly callId: string
  /** The model step the call belongs to, in the same unit as the pre-step count. */
  readonly step: number
  readonly name: string
  readonly arguments: string
  result?: 'success' | 'failure'
  resultText: string
}

/** One successful work_checkpoint call in the open turn. */
interface ObservedCheckpoint {
  readonly index: number
  readonly arguments: string
}

/** Bounded evidence for one substantial-pause decision. */
interface CheckpointEvidence {
  readonly toolCalls: number
  readonly written: readonly string[]
  readonly workers: readonly string[]
  /** The last successful worker start in the turn, with its event index and step. */
  readonly workerStart: { readonly index: number; readonly step: number } | undefined
  /** Distinct first path components of the written paths, at most three, in write order. */
  readonly groups: readonly string[]
  readonly shell:
    | {
        readonly index: number
        readonly tool: string
        readonly command: string
        /** The structured exit state; undefined while the call has no result. */
        outcome: ShellOutcome | undefined
      }
    | undefined
  readonly failedTool: string | undefined
  readonly lastTool: string | undefined
  readonly checkpoint: ObservedCheckpoint | undefined
  readonly calls: ReadonlyMap<string, ObservedTurnCall>
}

/** The bounded, redacted command one shell tool's arguments carry. */
function shellCommandOf(argumentsText: string, workspace: string): string {
  try {
    const args: unknown = JSON.parse(argumentsText)
    if (isRecord(args)) {
      const command = typeof args.command === 'string' ? args.command : args.text
      if (typeof command === 'string') {
        return bound(redact(command, workspace), MAX_CHECKPOINT_PATH_CHARS)
      }
    }
  } catch {
    // A malformed argument string carries no command.
  }
  return '(unknown command)'
}

/** The `file_path` one write tool's arguments carry. */
function writtenPathOf(argumentsText: string): string | undefined {
  try {
    const args: unknown = JSON.parse(argumentsText)
    if (isRecord(args) && typeof args.file_path === 'string') return args.file_path
  } catch {
    // A malformed argument string carries no path.
  }
  return undefined
}

/** The normalized workspace root a written path must sit beneath to keep its first component. */
function workspaceRoot(workspace: string): string {
  const trimmed = workspace.trim()
  // A rooted workspace normalizes directly; a relative one resolves against itself.
  return /^(?:[/\\]|[A-Za-z]:)/u.test(trimmed)
    ? normalizeScopePath(trimmed, trimmed)
    : normalizeScopePath('.', trimmed)
}

/**
 * The first path component one written path groups under. Both sides resolve
 * through the plan's own path normalization, so a workspace-internal path keeps
 * its relative component whatever the drive or directory casing, while any path
 * outside the workspace collapses to one redacted group.
 */
function pathGroupOf(path: string, workspace: string): string {
  const root = workspaceRoot(workspace)
  const normalized = normalizeScopePath(path, workspace)
  if (!pathContains(root, normalized)) return '[path]'
  // The POSIX root takes no separator before the first component of its children.
  const [first] = normalized.slice(root === '/' ? 1 : root.length + 1).split('/')
  return first === undefined || first === '' ? '[path]' : first
}

/** Collect one turn's observed tool evidence from the committed session log. */
function checkpointEvidence(
  agent: Agent,
  turn: number,
  workspace: string,
  shellOutcomes: ReadonlyMap<string, ShellOutcome> | undefined,
): CheckpointEvidence {
  const events = sessionEvents(agent)
  let start = 0
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type === 'turn/start' && event.data.turn === turn) {
      start = index
      break
    }
  }
  const calls = new Map<string, ObservedTurnCall>()
  let toolCalls = 0
  let lastTool: string | undefined
  const written: string[] = []
  const workers: string[] = []
  let workerStart: CheckpointEvidence['workerStart']
  let shell: CheckpointEvidence['shell']
  let failedTool: string | undefined
  let checkpoint: ObservedCheckpoint | undefined
  for (let index = start; index < events.length; index += 1) {
    const event = events[index]
    if (event?.type === 'tool/call') {
      toolCalls += 1
      lastTool = event.data.name
      calls.set(event.data.callId, {
        index,
        callId: event.data.callId,
        step: event.data.step,
        name: event.data.name,
        arguments: event.data.arguments,
        resultText: '',
      })
      if (SHELL_TOOLS.includes(event.data.name)) {
        shell = {
          index,
          tool: event.data.name,
          command: shellCommandOf(event.data.arguments, workspace),
          outcome: shellOutcomes?.get(String(event.data.callId)),
        }
      }
      continue
    }
    if (event?.type !== 'tool/result') continue
    const call = calls.get(event.data.message.toolCallId)
    if (call === undefined) continue
    const failed = event.data.message.isError === true
    call.result = failed ? 'failure' : 'success'
    call.resultText = toolResultText(event)
    if (shell?.index === call.index) {
      shell = { ...shell, outcome: failed ? 'failure' : shell.outcome }
    }
    if (failed) {
      failedTool = call.name
      continue
    }
    if (WRITE_TOOLS.includes(call.name)) {
      const path = writtenPathOf(call.arguments)
      if (path !== undefined) written.push(path)
    }
    if (
      WORKER_START_TOOLS.includes(call.name) &&
      (call.name !== 'delegate' || delegateStarted(call.resultText))
    ) {
      workers.push(call.name)
      workerStart = { index: call.index, step: call.step }
    }
    if (call.name === CHECKPOINT_TOOL) checkpoint = { index: call.index, arguments: call.arguments }
  }
  const groups: string[] = []
  for (const path of written) {
    const group = pathGroupOf(path, workspace)
    if (groups.includes(group)) continue
    groups.push(group)
    if (groups.length === MAX_CHECKPOINT_GROUPS) break
  }
  return {
    toolCalls,
    written,
    workers,
    workerStart,
    groups,
    shell,
    failedTool,
    lastTool,
    checkpoint,
    calls,
  }
}

/** The plan one successful checkpoint carries, when it is readable. */
interface CheckpointPlan {
  readonly outcome: 'done' | 'continue'
  readonly lanes: readonly LanePlan[]
  readonly bottleneck: BottleneckPlan | undefined
  readonly decisions: readonly CheckpointDecision[]
  readonly parallelComputed: boolean
  /** A heading changed after the checkpoint; the close refuses the stale plan. */
  readonly stale?: string
  readonly next: string | undefined
}

/** The lane modes the checkpoint recorded after resolving each heading. */
function storedLaneModes(
  workspace: string,
  sessionId: string,
  turn: number,
): ReadonlyMap<string, string> {
  const record = checkpointRecords(workspace, sessionId, turn, 1)[0]
  const modes = new Map<string, string>()
  if (!Array.isArray(record?.lanes)) return modes
  for (const entry of record.lanes) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue
    if (entry.mode === 'read' || entry.mode === 'write') modes.set(entry.id, entry.mode)
  }
  return modes
}

/**
 * Re-read the latest checkpoint in the turn, so an amendment replaces the
 * earlier plan instead of adding a second obligation. Values stay raw here:
 * remedy matching compares them with the tool call's own destination.
 */
function checkpointPlan(
  evidence: CheckpointEvidence,
  workspace: string,
  storedModes: ReadonlyMap<string, string> = new Map(),
): CheckpointPlan | undefined {
  const checkpoint = evidence.checkpoint
  if (checkpoint === undefined) return undefined
  try {
    const input = parseCheckpointInput(JSON.parse(checkpoint.arguments))
    const current = currentLaneModes(input.lanes, workspace, storedModes)
    return {
      outcome: input.outcome,
      lanes: current.lanes,
      bottleneck: input.bottleneck,
      decisions: input.decisions,
      parallelComputed: computesParallel(current.lanes, workspace),
      next: input.next,
      ...(current.stale === undefined ? {} : { stale: current.stale }),
    }
  } catch {
    return undefined
  }
}

/** The call id of the latest successful checkpoint in one turn. */
function latestCheckpointCallId(agent: Agent, turn: number): string | undefined {
  const events = sessionEvents(agent)
  const successful = new Set<string>()
  for (const event of events) {
    if (event.type === 'tool/result' && event.data.message.isError !== true) {
      successful.add(String(event.data.message.toolCallId))
    }
  }
  let latest: string | undefined
  for (const event of events) {
    if (event.type !== 'tool/call' || event.data.name !== CHECKPOINT_TOOL) continue
    if (event.data.turn !== turn) continue
    const callId = String(event.data.callId)
    if (successful.has(callId)) latest = callId
  }
  return latest
}

/** Consecutive no-effect goal rounds that end automatic continuation. */
const NO_EFFECT_ROUND_LIMIT = 2

/** One fresh continuation plan read from the session log. */
interface ContinuationPlan {
  readonly outcome: 'done' | 'continue'
  readonly next: string
  readonly bottleneckAction?: BottleneckAction
  readonly bottleneckId?: string
  readonly decisions?: readonly CheckpointDecision[]
  /** Full-identity hashes aligned with `decisions`, so a clipped id still matches. */
  readonly decisionKeys?: readonly CheckpointDecisionKey[]
  /** The recorded call's timestamp, so a stale plan cannot release a newer fault. */
  readonly recordedAt: number
}

/**
 * The latest successful `work_checkpoint` plan that may decide a settled turn:
 * recorded after the most recent user signal and in that turn or the one before
 * it. A plan the user's own message or answer predates is answered evidence, not
 * input, so a decision the user already supplied cannot replay as a stop. A timed
 * `pending` ask result is a user signal too: it settles the ask without deciding
 * it, so it is neither an answer nor permission.
 */
function latestCheckpointPlan(
  agent: Agent,
  settledTurn: number,
  workspace?: string,
  epoch?: GoalEpoch | (() => GoalEpoch | undefined),
  exactTurn = false,
): ContinuationPlan | undefined {
  const events = sessionEvents(agent)
  let lastUserSignal = -1
  let turn = 0
  const pending = new Map<
    string,
    { turn: number; index: number; arguments: string; callId: string; time: number }
  >()
  const questions = new Set<string>()
  let last:
    | { turn: number; index: number; arguments: string; callId: string; time: number }
    | undefined
  for (const [index, event] of events.entries()) {
    if (event.type === 'turn/start') {
      turn = event.data.turn
      continue
    }
    if (event.type === 'user/message') {
      // A late timed-question answer is a user signal too, not only a direct message. The kind is
      // compared as a string so the plugin builds against Harness versions that predate it.
      const source: string = event.data.source.kind
      if (source === 'user' || source === 'user-question-reply') lastUserSignal = index
      continue
    }
    if (event.type === 'tool/call') {
      if (event.data.name === ASK_USER_QUESTION_TOOL) questions.add(String(event.data.callId))
      if (event.data.name !== CHECKPOINT_TOOL) continue
      pending.set(String(event.data.callId), {
        turn,
        index,
        arguments: event.data.arguments,
        callId: String(event.data.callId),
        time: typeof event.time === 'number' ? event.time : 0,
      })
      continue
    }
    if (event.type !== 'tool/result') continue
    const callId = String(event.data.message.toolCallId)
    // An answered question is a user signal too, and so is the timed `pending`
    // result that settles the ask without deciding it; a cancelled or failed one is not.
    if (questions.delete(callId)) {
      if (event.data.message.isError !== true) lastUserSignal = index
      continue
    }
    const call = pending.get(callId)
    if (call === undefined) continue
    pending.delete(callId)
    // A refused call proves no plan; only a successful one may withhold or resume.
    if (event.data.message.isError !== true) last = call
  }
  if (last === undefined) return undefined
  if (last.index <= lastUserSignal) return undefined
  if (
    exactTurn ? last.turn !== settledTurn : last.turn < settledTurn - 1 || last.turn > settledTurn
  ) {
    return undefined
  }
  try {
    const input = parseCheckpointInput(JSON.parse(last.arguments))
    // The authenticated receipt is the authority: the host merge, a late answer,
    // and the corrected next route are invisible to the call arguments.
    const receipt =
      workspace === undefined
        ? undefined
        : verifiedCheckpointReceipt(agent, workspace, last.callId, last.turn)
    let decisions = input.decisions
    let decisionKeys: readonly CheckpointDecisionKey[] = []
    if (workspace !== undefined) {
      const assumed = receipt?.decisions.some((decision) => decision.kind === 'assumed')
      const current = assumed ? (typeof epoch === 'function' ? epoch() : epoch) : undefined
      decisions = receiptDecisionsFor(receipt, current)
      decisionKeys = receiptDecisionKeysFor(receipt, current)
    }
    const recordedNext =
      typeof receipt?.record.next === 'string' && receipt.record.next !== ''
        ? receipt.record.next
        : input.next
    return {
      outcome: input.outcome,
      next: bound(recordedNext, MAX_CHECKPOINT_NEXT_CHARS),
      ...(input.bottleneck === undefined
        ? {}
        : { bottleneckAction: input.bottleneck.action, bottleneckId: input.bottleneck.id }),
      ...(decisions.length === 0 ? {} : { decisions }),
      ...(decisionKeys.length === 0 ? {} : { decisionKeys }),
      recordedAt: last.time,
    }
  } catch {
    return undefined
  }
}

/** The stop one fresh plan supports, or undefined when it permits continuation. */
function planStop(plan: ContinuationPlan): { cause: StopCause; detail: string } | undefined {
  if (plan.outcome === 'done') {
    return {
      cause: 'checkpoint-done',
      detail: 'the last work checkpoint declares the objective done',
    }
  }
  if (plan.bottleneckAction !== 'user_decision') return undefined
  let decision = plan.decisions?.find(
    (entry) => entry.id === plan.bottleneckId || entry.askCallId === plan.bottleneckId,
  )
  if (decision === undefined && plan.bottleneckId !== undefined) {
    // The stored decision id is clipped; the full-identity hash still names it.
    const bottleneckKey = decisionIdentity(plan.bottleneckId)
    const index =
      plan.decisionKeys?.findIndex(
        (key) => key.id === bottleneckKey || key.askCallId === bottleneckKey,
      ) ?? -1
    decision = index >= 0 ? plan.decisions?.[index] : undefined
  }
  // An authenticated human answer with a concrete choice, or every eligible
  // authenticated assumption, continues; a skipped item carries no choice.
  const chosen =
    decision?.kind === 'answered' &&
    (decision.option !== undefined ||
      (decision.selected?.length ?? 0) > 0 ||
      (decision.answer ?? '').trim() !== '')
  if (chosen) return undefined
  if (decision?.kind === 'assumed' && decision.reversible === true) return undefined
  return {
    cause: 'checkpoint-user-decision',
    detail: `the last work checkpoint names bottleneck "${bound(plan.bottleneckId ?? 'unnamed', 80)}" as a user decision with no authenticated outcome; next: ${plan.next}`,
  }
}

/** The question ids one `ask_user_question` argument string carries. */
function askQuestionIds(argumentsText: string): string[] | undefined {
  try {
    const value: unknown = JSON.parse(argumentsText)
    if (!isRecord(value) || !Array.isArray(value.questions)) return undefined
    return value.questions
      .filter(isRecord)
      .map((question) => question.id)
      .filter((id): id is string => typeof id === 'string' && id !== '')
  } catch {
    return undefined
  }
}

/** Whether one recorded `ask_user_question` result is the timed `pending` shape. */
function askResultIsPending(resultText: string, expectedCallId?: string): boolean {
  try {
    const value: unknown = JSON.parse(resultText)
    return (
      isRecord(value) &&
      value.pending === true &&
      (expectedCallId === undefined || value.callId === expectedCallId)
    )
  } catch {
    return false
  }
}

/** Every ask call whose latest outcome is the timed `pending` shape. */
function pendingAskCalls(agent: Agent, since = 0): string[] {
  const asks = new Set<string>()
  const pending = new Set<string>()
  let index = -1
  for (const event of sessionEvents(agent)) {
    index += 1
    if (event.type === 'tool/call' && event.data.name === ASK_USER_QUESTION_TOOL) {
      if (index >= since) asks.add(String(event.data.callId))
      continue
    }
    if (event.type === 'tool/result') {
      const callId = String(event.data.message.toolCallId)
      if (!asks.has(callId) || event.data.message.isError === true) continue
      if (askResultIsPending(toolResultText(event), callId)) pending.add(callId)
      else pending.delete(callId)
      continue
    }
    if (event.type !== 'user/message') continue
    const source = event.data.source as unknown as { kind?: string; callId?: string }
    if (source.kind === 'user-question-reply' && source.callId !== undefined) {
      pending.delete(source.callId)
    }
  }
  return [...pending]
}

/** The session event index of one dispatched ask, or -1 when it is absent. */
function askCallEventIndex(agent: Agent, askCallId: string): number {
  for (const [index, event] of sessionEvents(agent).entries()) {
    if (
      event.type === 'tool/call' &&
      event.data.name === ASK_USER_QUESTION_TOOL &&
      String(event.data.callId) === askCallId
    ) {
      return index
    }
  }
  return -1
}

/** The bottleneck id of the latest successful checkpoint plan in this session. */
function currentBottleneckId(agent: Agent): string | undefined {
  const events = sessionEvents(agent)
  const successful = new Set<string>()
  for (const event of events) {
    if (event.type === 'tool/result' && event.data.message.isError !== true) {
      successful.add(String(event.data.message.toolCallId))
    }
  }
  let latest: string | undefined
  for (const event of events) {
    if (event.type !== 'tool/call' || event.data.name !== CHECKPOINT_TOOL) continue
    if (!successful.has(String(event.data.callId))) continue
    try {
      const input = parseCheckpointInput(JSON.parse(event.data.arguments))
      if (input.bottleneck !== undefined) latest = input.bottleneck.id
    } catch {
      // An unreadable checkpoint names no bottleneck.
    }
  }
  return latest
}

/** Every authenticated, still-pending assumption for the active goal. */

/** Release the withholdings a fresh resumable plan answers. */
function releaseForPlan(ctx: Context, agent: Agent, state: AgentState): void {
  if (state.turn === null) return
  const workspace = stateWorkspaceFor(ctx, agent)
  const plan = latestCheckpointPlan(agent, state.turn, workspace, () => {
    const goal = readCurrentGoal(ctx, agent)
    return goal === undefined ? undefined : currentEpoch(ctx, goal, workspace)
  })
  if (plan === undefined || plan.outcome !== 'continue') return
  const sessionId = agent.session.id
  if (planStop(plan) === undefined) {
    state.noEffect = 0
    // A plan recorded before a later fault or no-effect stop cannot release it.
    const current = readWithholding(workspace, sessionId)
    const withheldAt = current === undefined ? Number.NaN : Date.parse(current.at)
    const fresh =
      current === undefined ||
      (current.reason !== 'fault' && current.reason !== 'no-effect') ||
      !Number.isFinite(withheldAt) ||
      withheldAt < plan.recordedAt
    if (fresh) {
      clearWithholding(workspace, sessionId, ['no-effect', 'fault'])
      if (state.suppression?.cause === 'no-effect-rounds') state.suppression = null
    }
  }
  // Only the decision its own outcome names is released; unrelated waits stay.
  for (const [index, decision] of (plan.decisions ?? []).entries()) {
    const key = plan.decisionKeys?.[index]
    const released =
      clearWithholding(
        workspace,
        sessionId,
        ['pending-decision', 'user_decision'],
        decision.askCallId,
      ) ||
      clearWithholding(workspace, sessionId, ['pending-decision', 'user_decision'], decision.id) ||
      (key === undefined
        ? false
        : clearWithholdingByKey(
            workspace,
            sessionId,
            ['pending-decision', 'user_decision'],
            key.askCallId,
          ) ||
          clearWithholdingByKey(
            workspace,
            sessionId,
            ['pending-decision', 'user_decision'],
            key.id,
          ))
    const suppression = state.suppression
    if (
      released &&
      suppression !== null &&
      (suppression.cause === 'pending-decision' ||
        suppression.cause === 'checkpoint-user-decision') &&
      (suppression.subject === undefined ||
        suppression.subject === decision.askCallId ||
        suppression.subject === decision.id)
    ) {
      state.suppression = null
    }
  }
  // Every wait named by the plan is released; no stale stop may block the resume.
  if (
    readWithholding(workspace, sessionId) === undefined &&
    (state.suppression?.cause === 'pending-decision' ||
      state.suppression?.cause === 'checkpoint-user-decision')
  ) {
    state.suppression = null
  }
}

/**
 * One bounded notice naming the stop and the recovery action. The evidence is
 * bounded to the room the recovery sentence leaves, so truncation can never cut
 * the one instruction the notice exists for.
 */
function stopNotice(
  stop: { readonly cause: StopCause; readonly detail: string },
  recovery = 'Send a message with what to do next, or resume with /goal resume.',
): string {
  const header = 'Goal continuity stopped automatic continuation: '
  const tail = '. The goal stays active and unchanged. '
  const room = NOTICE_TEXT_MAX_CHARS - header.length - tail.length - recovery.length
  return `${header}${bound(stop.detail, Math.max(80, room))}${tail}${recovery}`
}

/** Why a local withholding stops automatic continuation until its own release event. */
type WithholdingReason =
  | 'done'
  | 'user_decision'
  | 'pending-decision'
  | 'no-effect'
  | 'budget'
  | 'fault'

/** A user Stop, pause, or clear: cleared only by a later direct user message. */
interface StopMarker {
  readonly version: 1
  readonly goalId: string
  readonly revision: number
  readonly seq: number
  readonly at: string
}

/** One local withholding and the decision subject it belongs to. */
interface Withholding {
  readonly version: 1
  readonly reason: WithholdingReason
  readonly detail: string
  readonly goalId?: string
  readonly revision?: number
  /** An ask call id or bottleneck id, bounded for display. */
  readonly subject?: string
  /** The fixed-length identity hash, so exact release matching stays bounded. */
  readonly subjectKey?: string
  readonly at: string
}

/** Durable counters: reserved before the mutation so a crash never refunds. */
interface ConsumedRecord {
  readonly version: 1
  resumes: number
  extensions: Record<string, number>
}

/** The versioned healthy record; its absence on a restored agent withholds. */
interface KnownClearRecord {
  readonly version: 1
  readonly at: string
}

/** One charged resume or extension whose goal mutation may not have happened. */
interface PendingOperation {
  readonly version: 1
  readonly kind: 'resume' | 'extension'
  readonly goalId: string
  readonly revision: number
  /** The counters the operation intended to commit, so a crash can finish the charge. */
  readonly resumes: number
  readonly extensions: Record<string, number>
  /** Whether a durable positive charge proves this reservation; never persisted. */
  readonly paid?: boolean
  /**
   * The counters were copied from consumed.json for an identity-only legacy
   * record; they are tied to no operation and never prove its charge.
   */
  readonly legacy?: boolean
  readonly at: string
}

/** One claimed compaction recovery, written before compaction starts. */
interface RecoveryClaimRecord {
  readonly version: 1
  readonly goalId: string
  readonly revision: number
  readonly turn: number
  readonly cause: StopCause
  readonly phase: 'claimed' | 'compacted'
  readonly at: string
}

/** Bounded per-session status line. */
interface StatusEntry {
  readonly at: string
  readonly text: string
}

/** Local autonomy state; machine-local scratch under the ignored `.dsh/` root. */
const AUTONOMY_STATE_DIR = join('.dsh', 'goal-continuity', 'state')
const MAX_STATUS_ENTRIES = 40
const MAX_STATUS_TEXT_CHARS = 300
const MAX_STATE_TEXT_CHARS = 400
const MAX_STATE_SUBJECT_CHARS = 80

/** Fixed-length identity for exact withholding release matching. */
function stateSubjectKey(subject: string): string {
  return createHash('sha256').update(subject).digest('hex').slice(0, 32)
}

/** The one state directory for a session under the workspace. */
export function goalContinuityStateDirectory(workspace: string, sessionId: string): string {
  return join(
    workspace,
    AUTONOMY_STATE_DIR,
    createHash('sha256').update(sessionId).digest('hex').slice(0, 16),
  )
}

function stopMarkerPath(workspace: string, sessionId: string): string {
  return join(goalContinuityStateDirectory(workspace, sessionId), 'stop-marker.json')
}

function withholdingPath(workspace: string, sessionId: string): string {
  return join(goalContinuityStateDirectory(workspace, sessionId), 'withholding.json')
}

function consumedPath(workspace: string, sessionId: string): string {
  return join(goalContinuityStateDirectory(workspace, sessionId), 'consumed.json')
}

function knownClearPath(workspace: string, sessionId: string): string {
  return join(goalContinuityStateDirectory(workspace, sessionId), 'known-clear.json')
}

function recoveryClaimPath(workspace: string, sessionId: string): string {
  return join(goalContinuityStateDirectory(workspace, sessionId), 'recovery.json')
}

function pendingOperationPath(workspace: string, sessionId: string): string {
  return join(goalContinuityStateDirectory(workspace, sessionId), 'operation.json')
}

function statusPath(workspace: string, sessionId: string): string {
  return join(goalContinuityStateDirectory(workspace, sessionId), 'status.json')
}

/** Read one versioned state record; a missing or malformed file is no record. */
function readStateRecord<T extends { readonly version: number }>(path: string): T | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!isRecord(value) || value.version !== 1) return undefined
    return value as unknown as T
  } catch {
    return undefined
  }
}

/** Distinguish a missing safety record from an unreadable or malformed one. */
type StateRecordStatus = 'ok' | 'missing' | 'invalid'

function stateRecordStatus(path: string): StateRecordStatus {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    return (error as { readonly code?: string }).code === 'ENOENT' ? 'missing' : 'invalid'
  }
  try {
    const value: unknown = JSON.parse(raw)
    return isRecord(value) && value.version === 1 ? 'ok' : 'invalid'
  } catch {
    return 'invalid'
  }
}

/** The first safety record that exists but cannot be read, if any. */
function invalidStateRecord(workspace: string, sessionId: string): string | undefined {
  const records: ReadonlyArray<readonly [string, string, () => unknown]> = [
    [
      'known-clear',
      knownClearPath(workspace, sessionId),
      () => readKnownClear(workspace, sessionId),
    ],
    [
      'stop marker',
      stopMarkerPath(workspace, sessionId),
      () => readStopMarker(workspace, sessionId),
    ],
    [
      'withholding',
      withholdingPath(workspace, sessionId),
      () => readWithholding(workspace, sessionId),
    ],
    [
      'consumed resume',
      consumedPath(workspace, sessionId),
      () => readConsumed(workspace, sessionId),
    ],
    [
      'recovery claim',
      recoveryClaimPath(workspace, sessionId),
      () => readRecoveryClaim(workspace, sessionId),
    ],
    [
      'pending operation',
      pendingOperationPath(workspace, sessionId),
      () => readPendingOperation(workspace, sessionId),
    ],
  ]
  for (const [name, path, read] of records) {
    const status = stateRecordStatus(path)
    if (status === 'missing') continue
    if (status === 'invalid' || read() === undefined) return name
  }
  return undefined
}

/** Write one state record atomically; false means the record did not land. */
function writeStateRecord(path: string, record: object): boolean {
  let temporary: string | undefined
  try {
    mkdirSync(dirname(path), { recursive: true })
    temporary = `${path}.${randomUUID()}.tmp`
    writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
    renameSync(temporary, path)
    return true
  } catch {
    // A failed replacement must not accumulate complete temporary copies.
    if (temporary !== undefined) removeStateRecord(temporary)
    return false
  }
}

/** Remove one state record; an absent file is already clear. */
function removeStateRecord(path: string): void {
  try {
    unlinkSync(path)
  } catch {
    // An absent or locked file has no release to undo.
  }
}

/** The session's last committed sequence, or 0 before the first event. */
function sessionSequence(agent: Agent): number {
  const events = sessionEvents(agent)
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const seq = events[index]?.seq
    if (typeof seq === 'number' && Number.isSafeInteger(seq)) return seq
  }
  return 0
}

/** The turn of the latest settled turn/end, if the session recorded one. */
function settledTurnOf(agent: Agent): number | undefined {
  const events = sessionEvents(agent)
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'turn/end') continue
    const turn = event.data.turn
    return typeof turn === 'number' ? turn : undefined
  }
  return undefined
}

/** A logged resume of the same goal at a later revision, optionally the restored one. */
function resumeEventCommitted(
  agent: Agent,
  goalId: string,
  revision: number,
  restored?: number,
): boolean {
  for (const event of sessionEvents(agent)) {
    if (event.type !== 'goal/change' || event.data.operation !== 'resume') continue
    const goal = event.data.goal
    if (goal?.id !== goalId) continue
    if (typeof goal.revision !== 'number' || goal.revision <= revision) continue
    if (restored === undefined || goal.revision === restored) return true
  }
  return false
}

/** The first event after the goal's own creation, or undefined without a boundary. */
function establishedGoalLifetimeStart(agent: Agent, goalId: string): number | undefined {
  const events = sessionEvents(agent)
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'goal/change' || event.data.operation !== 'create') continue
    const created = event.data.goal?.id
    if (created === goalId) return index + 1
  }
  return undefined
}

/** The first event after the current goal's creation, or 0 without one. */
function goalLifetimeStart(agent: Agent, goalId: string): number {
  return establishedGoalLifetimeStart(agent, goalId) ?? 0
}

/** Whether a successful checkpoint call happened after one event index. */
function checkpointCallAfter(agent: Agent, start: number): boolean {
  const events = sessionEvents(agent)
  const successful = new Set<string>()
  for (const event of events) {
    if (event.type === 'tool/result' && event.data.message.isError !== true) {
      successful.add(String(event.data.message.toolCallId))
    }
  }
  for (let index = start; index < events.length; index += 1) {
    const event = events[index]
    if (
      event?.type === 'tool/call' &&
      event.data.name === CHECKPOINT_TOOL &&
      successful.has(String(event.data.callId))
    ) {
      return true
    }
  }
  return false
}

/** The session sequence of the latest direct user message, if one exists. */
function latestDirectUserSequence(agent: Agent): number | undefined {
  let latest: number | undefined
  for (const event of sessionEvents(agent)) {
    if (event.type !== 'user/message' || event.data.source.kind !== 'user') continue
    if (typeof event.seq === 'number' && Number.isSafeInteger(event.seq)) latest = event.seq
  }
  return latest
}

/** A Stop, pause, or clear still later than every direct user message. */
function unreleasedStopInLog(agent: Agent, includeNonGoal = true): boolean {
  let lastDirect = -1
  let lastStop = -1
  let turnGoal = false
  let guardFollowup = false
  const events = sessionEvents(agent)
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    if (event?.type === 'turn/start') {
      // The turn after a loop-guard reset is the guard's own follow-up, so a Stop
      // on it is a goal stop even though its user message is not goal-sourced.
      turnGoal = guardFollowup
      guardFollowup = false
      continue
    }
    if (event?.type === 'user/message') {
      if (event.data.source.kind === 'user') lastDirect = index
      else if (event.data.source.kind === 'goal') turnGoal = true
      continue
    }
    if (event?.type === 'turn/end') {
      const reason = event.data.reason
      if (reason.kind === 'aborted' && reason.reason.kind === 'user') {
        if (turnGoal || includeNonGoal) lastStop = index
      } else if (
        reason.kind === 'aborted' &&
        reason.reason.kind === 'hook' &&
        reason.reason.reason.startsWith('loop-guard:reset:')
      ) {
        guardFollowup = true
      }
      continue
    }
    if (event?.type === 'goal/change') {
      const operation = event.data.operation
      if (operation === 'pause' || operation === 'clear') lastStop = index
    }
  }
  return lastStop > lastDirect
}

/** Read the durable user-stop marker. */
function readStopMarker(workspace: string, sessionId: string): StopMarker | undefined {
  const marker = readStateRecord<StopMarker>(stopMarkerPath(workspace, sessionId))
  return marker !== undefined &&
    typeof marker.goalId === 'string' &&
    typeof marker.revision === 'number' &&
    typeof marker.seq === 'number'
    ? marker
    : undefined
}

/** Write the durable user-stop marker; false when the known-clear record must be invalidated. */
function writeStopMarker(
  agent: Agent,
  workspace: string,
  goalId: string,
  revision: number,
): boolean {
  const written = writeStateRecord(stopMarkerPath(workspace, agent.session.id), {
    version: 1,
    goalId,
    revision,
    seq: sessionSequence(agent),
    at: new Date().toISOString(),
  } satisfies StopMarker)
  if (!written) invalidateKnownClear(workspace, agent.session.id)
  return written
}

/** Clear the marker only on a later direct user message. */
function clearStopMarkerLaterThan(workspace: string, sessionId: string, seq: number): void {
  const marker = readStopMarker(workspace, sessionId)
  if (marker === undefined || seq < marker.seq) return
  removeStateRecord(stopMarkerPath(workspace, sessionId))
}

/** One complete decision identity a session ask names, with its offered labels. */
interface DecisionIdentity {
  readonly id: string
  readonly askCallId: string
  readonly labels: readonly string[]
}

/** Every decision identity the session's asks and checkpoint bottlenecks name. */
function decisionIdentities(agent: Agent): DecisionIdentity[] {
  const identities: DecisionIdentity[] = []
  const seen = new Set<string>()
  const add = (identity: DecisionIdentity): void => {
    const key = `${identity.askCallId}\u0000${identity.id}`
    if (seen.has(key)) return
    seen.add(key)
    identities.push(identity)
  }
  for (const event of sessionEvents(agent)) {
    if (event.type !== 'tool/call') continue
    if (event.data.name === ASK_USER_QUESTION_TOOL) {
      const questions = askedQuestions(event.data.arguments)
      if (questions === undefined) continue
      for (const question of questions.values()) {
        add({
          id: question.id,
          askCallId: String(event.data.callId),
          labels: (question.options ?? []).map((option) => option.label),
        })
      }
      continue
    }
    if (event.data.name !== CHECKPOINT_TOOL) continue
    try {
      const input = parseCheckpointInput(JSON.parse(event.data.arguments))
      if (input.bottleneck?.action === 'user_decision') {
        add({ id: input.bottleneck.id, askCallId: '', labels: [] })
      }
    } catch {
      // An unreadable checkpoint names no decision.
    }
  }
  return identities
}

/** Whether the message names one value as a whole token, not inside a longer word. */
function namesText(text: string, value: string): boolean {
  const escaped = value.toLowerCase().replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  return new RegExp(`(?:^|[^\\p{L}\\p{N}_])${escaped}(?:$|[^\\p{L}\\p{N}_])`, 'u').test(text)
}

/** Whether the message names one bounded display value; a clipped prefix stays usable. */
function namesDisplay(text: string, display: string): boolean {
  if (!display.endsWith('…')) return namesText(text, display)
  const prefix = display.slice(0, -1)
  return prefix !== '' && text.includes(prefix)
}

/** Whether the message names one decision by its id, display prefix, or option label. */
function namesDecision(text: string, identity: DecisionIdentity): boolean {
  if (namesText(text, identity.id)) return true
  const display = bound(identity.id, MAX_STATE_SUBJECT_CHARS)
  if (display !== identity.id && namesDisplay(text, display)) return true
  return identity.labels.some((label) => text.includes(normalizedOption(label)))
}

/**
 * A direct answer releases only the decision it names in full and resolves
 * affirmatively: a refusal, an unrelated instruction containing the display
 * prefix, or an ambiguous clipped prefix leaves every outstanding wait held.
 */
function releaseUserDecisionOnDirectInput(
  agent: Agent,
  workspace: string,
  sessionId: string,
  text: string,
): void {
  const withholding = readWithholding(workspace, sessionId)
  if (withholding?.reason !== 'user_decision') return
  const normalized = text.trim().toLowerCase()
  const inquiry =
    normalized.endsWith('?') ||
    /\bstatus\b/u.test(normalized) ||
    /^(what|why|how|which|who|when|where|is|are|can|could|does|did|show|tell)\b/u.test(normalized)
  const mention =
    /\b(still considering|considering|not sure|thinking about|mention|what about|regarding)\b/u.test(
      normalized,
    )
  const refusal =
    /\b(cannot|can't|can not|won't|will not|wouldn't|shouldn't|don't|do not|does not|doesn't|not yet|not now|no longer|unable|refuse|decline|hold off)\b/u.test(
      normalized,
    ) || /\bnot\b[^.!?]{0,40}\b(choose|pick|decide|answer|use|go with)\b/u.test(normalized)
  const resolves =
    /\b(use|choose|go with|pick|approve|reject|withdraw|cancel|instead|change to|proceed with|set|answer|decide)\b/u.test(
      normalized,
    )
  // An instruction that explicitly leaves the decision pending is not its answer,
  // even when it uses a resolution verb for unrelated work.
  const staysPending =
    /\b(stays?|remains?|keeps?|is|are)\s+(still\s+)?(pending|open|unresolved|undecided)\b/u.test(
      normalized,
    ) || /\bleave\b[^.!?]{0,40}\b(pending|open)\b/u.test(normalized)
  if (inquiry || mention || refusal || staysPending || !resolves) return
  const named = decisionIdentities(agent).filter((identity) => namesDecision(normalized, identity))
  // A clipped prefix that names several identities is ambiguous: keep every hold.
  if (named.length > 1) return
  const decision = named[0]
  if (decision === undefined) {
    // A legacy hold whose subject no session ask or checkpoint names still
    // releases on that exact display token; a keyed hold needs its identity.
    if (withholding.subjectKey !== undefined || withholding.subject === undefined) return
    if (!namesDisplay(normalized, withholding.subject)) return
    clearWithholding(workspace, sessionId, ['user_decision'])
    return
  }
  const idKey = stateSubjectKey(decision.id)
  const askKey = stateSubjectKey(decision.askCallId)
  if (withholding.subjectKey !== undefined) {
    if (withholding.subjectKey !== idKey && withholding.subjectKey !== askKey) return
  } else if (withholding.subject !== undefined) {
    const display = withholding.subject
    if (
      display !== bound(decision.id, MAX_STATE_SUBJECT_CHARS) &&
      display !== bound(decision.askCallId, MAX_STATE_SUBJECT_CHARS)
    ) {
      return
    }
  }
  clearWithholding(
    workspace,
    sessionId,
    ['user_decision'],
    withholding.subjectKey === askKey ? decision.askCallId : decision.id,
  )
}

/** Read the durable withholding. */
function readWithholding(workspace: string, sessionId: string): Withholding | undefined {
  const value = readStateRecord<Withholding>(withholdingPath(workspace, sessionId))
  return value !== undefined && typeof value.reason === 'string' && typeof value.detail === 'string'
    ? value
    : undefined
}

/** Write the durable withholding; a failed write invalidates known-clear as the fail-safe. */
function writeWithholding(
  workspace: string,
  sessionId: string,
  reason: WithholdingReason,
  detail: string,
  subject?: { readonly goalId?: string; readonly revision?: number; readonly subject?: string },
): boolean {
  const current = readWithholding(workspace, sessionId)
  const subjectText =
    subject?.subject === undefined ? undefined : bound(subject.subject, MAX_STATE_SUBJECT_CHARS)
  if (current !== undefined) {
    const priority: Record<WithholdingReason, number> = {
      done: 5,
      user_decision: 4,
      'pending-decision': 3,
      budget: 2,
      'no-effect': 1,
      fault: 0,
    }
    const sameSubject =
      subject?.subject === undefined
        ? current.subject === undefined
        : current.subjectKey !== undefined
          ? current.subjectKey === stateSubjectKey(subject.subject)
          : current.subject === subjectText || current.subject === subject.subject
    const decisionWait = current.reason === 'user_decision' || current.reason === 'pending-decision'
    // A subjectless independent record must not erase a terminal done or a wait:
    // the release of a decision belongs to that decision's own outcome.
    if (subject?.subject === undefined) {
      if (current.reason === 'done' && reason !== 'done') return true
      if (decisionWait && reason !== 'done') return true
    }
    // A lower-priority wait never replaces a higher one: decision A must survive
    // decision B's transient record, and a done stop survives an independent fault.
    if (subject?.subject !== undefined && !sameSubject) {
      if (priority[current.reason] > priority[reason]) return true
      // Two different decision waits stay outstanding; keep the first pointer and
      // let the gates read the rest from the session log.
      if (decisionWait && (reason === 'user_decision' || reason === 'pending-decision')) {
        return true
      }
    }
  }
  const written = writeStateRecord(withholdingPath(workspace, sessionId), {
    version: 1,
    reason,
    detail: bound(detail, MAX_STATE_TEXT_CHARS),
    ...(subject?.goalId === undefined ? {} : { goalId: subject.goalId }),
    ...(subject?.revision === undefined ? {} : { revision: subject.revision }),
    ...(subjectText === undefined ? {} : { subject: subjectText }),
    ...(subject?.subject === undefined ? {} : { subjectKey: stateSubjectKey(subject.subject) }),
    at: new Date().toISOString(),
  } satisfies Withholding)
  // The in-memory suppression cannot survive a restart; a failed write must leave
  // the session without a known-clear record so the restart table withholds.
  if (!written) invalidateKnownClear(workspace, sessionId)
  return written
}

/**
 * Release one withholding whose stored key is the fixed-length identity of a
 * complete value the display text cannot reproduce.
 */
function clearWithholdingByKey(
  workspace: string,
  sessionId: string,
  reasons: readonly WithholdingReason[],
  key: string,
): boolean {
  const current = readWithholding(workspace, sessionId)
  if (current === undefined || !reasons.includes(current.reason)) return false
  if (current.subjectKey !== key) return false
  removeStateRecord(withholdingPath(workspace, sessionId))
  return true
}

/** Release a withholding by reason and, when named, by its own subject. */
function clearWithholding(
  workspace: string,
  sessionId: string,
  reasons: readonly WithholdingReason[],
  subject?: string,
): boolean {
  const current = readWithholding(workspace, sessionId)
  if (current === undefined || !reasons.includes(current.reason)) return false
  if (subject !== undefined) {
    const matches =
      current.subjectKey !== undefined
        ? current.subjectKey === stateSubjectKey(subject)
        : current.subject === undefined ||
          current.subject === subject ||
          current.subject === bound(subject, MAX_STATE_SUBJECT_CHARS)
    if (!matches) return false
  }
  removeStateRecord(withholdingPath(workspace, sessionId))
  return true
}

/** Read the consumed-resume counters. */
function readConsumed(workspace: string, sessionId: string): ConsumedRecord | undefined {
  const value = readStateRecord<ConsumedRecord>(consumedPath(workspace, sessionId))
  if (
    value === undefined ||
    !Number.isSafeInteger(value.resumes) ||
    value.resumes < 0 ||
    !isRecord(value.extensions)
  ) {
    return undefined
  }
  const extensions: Record<string, number> = {}
  for (const [id, count] of Object.entries(value.extensions)) {
    if (!Number.isSafeInteger(count) || count < 0) return undefined
    extensions[id] = count
  }
  return { version: 1, resumes: value.resumes, extensions }
}

/** Persist the consumed-resume counters before a resume or extension mutates the goal. */
function writeConsumed(
  workspace: string,
  sessionId: string,
  resumes: number,
  extensions: ReadonlyMap<string, number>,
): boolean {
  return writeStateRecord(consumedPath(workspace, sessionId), {
    version: 1,
    resumes,
    extensions: Object.fromEntries(extensions),
  } satisfies ConsumedRecord)
}

/** Read the versioned known-clear record. */
function readKnownClear(workspace: string, sessionId: string): KnownClearRecord | undefined {
  const value = readStateRecord<KnownClearRecord>(knownClearPath(workspace, sessionId))
  return value !== undefined && typeof value.at === 'string' ? value : undefined
}

/** Initialize the known-clear record on a fresh agent or a create/adopt. */
function writeKnownClear(workspace: string, sessionId: string): boolean {
  return writeStateRecord(knownClearPath(workspace, sessionId), {
    version: 1,
    at: new Date().toISOString(),
  } satisfies KnownClearRecord)
}

/** A failed Stop-marker write invalidates the clear record so restart withholds. */
function invalidateKnownClear(workspace: string, sessionId: string): void {
  removeStateRecord(knownClearPath(workspace, sessionId))
}

/** Read the open compaction-recovery claim. */
function readRecoveryClaim(workspace: string, sessionId: string): RecoveryClaimRecord | undefined {
  const value = readStateRecord<RecoveryClaimRecord>(recoveryClaimPath(workspace, sessionId))
  return value !== undefined &&
    typeof value.goalId === 'string' &&
    typeof value.revision === 'number' &&
    typeof value.turn === 'number'
    ? value
    : undefined
}

/** Read the charged operation whose mutation may not have completed. */
function readPendingOperation(workspace: string, sessionId: string): PendingOperation | undefined {
  const value = readStateRecord<PendingOperation>(pendingOperationPath(workspace, sessionId))
  if (
    value === undefined ||
    (value.kind !== 'resume' && value.kind !== 'extension') ||
    typeof value.goalId !== 'string' ||
    typeof value.revision !== 'number'
  ) {
    return undefined
  }
  if (typeof value.resumes === 'number' && isRecord(value.extensions)) {
    if (!Number.isSafeInteger(value.resumes) || value.resumes < 0) return undefined
    for (const count of Object.values(value.extensions)) {
      if (!Number.isSafeInteger(count) || count < 0) return undefined
    }
    // Well-formed counters are not payment: only the counter this operation
    // charges may prove it, and it must be positive.
    const paid =
      value.kind === 'resume' ? value.resumes >= 1 : (value.extensions[value.goalId] ?? 0) >= 1
    return { ...value, paid }
  }
  // A partially written counter pair cannot prove a charge; only an identity-only
  // legacy record may settle against the durable counters, and only when those
  // themselves show a positive charge.
  if (value.resumes !== undefined || value.extensions !== undefined) return undefined
  const consumed = readConsumed(workspace, sessionId)
  return {
    version: 1,
    kind: value.kind,
    goalId: value.goalId,
    revision: value.revision,
    resumes: consumed?.resumes ?? 0,
    extensions: consumed?.extensions ?? {},
    // The journal carries no counters of its own; a consumed count elsewhere is
    // not payment for this pending edit.
    paid: false,
    legacy: true,
    at: typeof value.at === 'string' ? value.at : new Date().toISOString(),
  }
}

function writePendingOperation(
  workspace: string,
  sessionId: string,
  kind: PendingOperation['kind'],
  goalId: string,
  revision: number,
  counters: { readonly resumes: number; readonly extensions: ReadonlyMap<string, number> },
): boolean {
  return writeStateRecord(pendingOperationPath(workspace, sessionId), {
    version: 1,
    kind,
    goalId,
    revision,
    resumes: counters.resumes,
    extensions: Object.fromEntries(counters.extensions),
    at: new Date().toISOString(),
  } satisfies PendingOperation)
}

function clearPendingOperation(workspace: string, sessionId: string): void {
  removeStateRecord(pendingOperationPath(workspace, sessionId))
}

/** Append one bounded status line; local status is best-effort and never fails a turn. */
function appendStatus(workspace: string, sessionId: string, kind: string, text: string): void {
  const path = statusPath(workspace, sessionId)
  const current = readStateRecord<{ version: 1; entries?: unknown }>(path)
  // Rebuild every retained entry from the two bounded fields: a malformed or
  // oversized earlier record cannot ride along into the next write.
  const entries: StatusEntry[] = Array.isArray(current?.entries)
    ? current.entries
        .filter(
          (entry): entry is StatusEntry =>
            isRecord(entry) && typeof entry.text === 'string' && typeof entry.at === 'string',
        )
        .map((entry) => ({
          at: bound(entry.at, 40),
          text: bound(entry.text, MAX_STATUS_TEXT_CHARS),
        }))
    : []
  entries.push({
    at: new Date().toISOString(),
    text: bound(`${kind}: ${text}`, MAX_STATUS_TEXT_CHARS),
  })
  writeStateRecord(path, {
    version: 1,
    entries: entries.slice(-MAX_STATUS_ENTRIES),
  })
}

/* ------------------------------------------------------------------ */
/* Recommended-default assumptions                                    */
/* ------------------------------------------------------------------ */

/** The material goal epoch an assumption and its checkpoint are bound to. */
interface GoalEpoch {
  readonly goalId: string
  readonly objectiveDigest: string
  readonly materialCounter: number
}

/** In-process objective history for the material-change counter. */
interface EpochState {
  readonly counters: Map<string, number>
  readonly objectives: Map<string, string>
}

const epochStates = new WeakMap<Context, EpochState>()

function epochStateFor(ctx: Context): EpochState {
  let state = epochStates.get(ctx)
  if (state === undefined) {
    state = { counters: new Map(), objectives: new Map() }
    epochStates.set(ctx, state)
  }
  return state
}

function objectiveDigestOf(objective: string): string {
  return createHash('sha256').update(objective).digest('hex').slice(0, 32)
}

/** One persisted material epoch: the counter is monotonic across restarts. */
interface PersistedEpoch {
  readonly counter: number
  readonly objective: string
}

interface EpochFile {
  readonly version: 1
  readonly goals: Record<string, PersistedEpoch>
}

function epochFilePath(workspace: string): string {
  return join(workspace, '.dsh', 'goal-continuity', 'epochs.json')
}

function readEpochFile(workspace: string): Record<string, PersistedEpoch> {
  const value = readStateRecord<EpochFile & { readonly version: number }>(epochFilePath(workspace))
  if (value === undefined || !isRecord(value.goals)) return {}
  const goals: Record<string, PersistedEpoch> = {}
  for (const [id, entry] of Object.entries(value.goals)) {
    if (
      isRecord(entry) &&
      typeof entry.counter === 'number' &&
      Number.isSafeInteger(entry.counter) &&
      entry.counter >= 0 &&
      typeof entry.objective === 'string'
    ) {
      goals[id] = { counter: entry.counter, objective: entry.objective }
    }
  }
  return goals
}

function persistEpoch(workspace: string, goalId: string, entry: PersistedEpoch): void {
  const goals = readEpochFile(workspace)
  const previous = goals[goalId]
  if (previous !== undefined && previous.counter > entry.counter) return
  goals[goalId] = entry
  writeStateRecord(epochFilePath(workspace), { version: 1, goals } satisfies EpochFile)
}

/**
 * Track one goal mutation for the epoch: only an edit that changes the objective
 * advances the material counter, so a resume, round increment, or cap extension
 * (which edits only the cap) preserves it. The counter is persisted so a restart
 * cannot reset it.
 */
function noteGoalChange(ctx: Context, goal: GoalView, operation: string, workspace?: string): void {
  const state = epochStateFor(ctx)
  const before = state.objectives.get(goal.id)
  if (operation === 'create' || before === undefined) {
    state.objectives.set(goal.id, goal.objective)
    const persisted = workspace === undefined ? undefined : readEpochFile(workspace)[goal.id]
    const counter =
      operation === 'create' ? 0 : (persisted?.counter ?? state.counters.get(goal.id) ?? 0)
    state.counters.set(goal.id, counter)
    if (workspace !== undefined && persisted?.objective !== goal.objective) {
      persistEpoch(workspace, goal.id, { counter, objective: goal.objective })
    }
    return
  }
  const counter =
    operation === 'edit' && before !== goal.objective
      ? (state.counters.get(goal.id) ?? 0) + 1
      : (state.counters.get(goal.id) ?? 0)
  state.counters.set(goal.id, counter)
  state.objectives.set(goal.id, goal.objective)
  if (workspace !== undefined) {
    persistEpoch(workspace, goal.id, { counter, objective: goal.objective })
  }
}

function currentEpoch(ctx: Context, goal: GoalView, workspace?: string): GoalEpoch {
  const state = epochStateFor(ctx)
  if (!state.objectives.has(goal.id)) {
    const persisted = workspace === undefined ? undefined : readEpochFile(workspace)[goal.id]
    state.objectives.set(goal.id, persisted?.objective ?? goal.objective)
    state.counters.set(goal.id, persisted?.counter ?? 0)
  }
  return {
    goalId: goal.id,
    objectiveDigest: objectiveDigestOf(goal.objective),
    materialCounter: state.counters.get(goal.id) ?? 0,
  }
}

/**
 * Advance the authorization generation after a lifecycle invalidation: an old
 * receipt or an outstanding review recorded under the prior epoch becomes stale.
 */
function advanceGoalAuthorization(ctx: Context, goalId: string, workspace?: string): void {
  const state = epochStateFor(ctx)
  const counter = (state.counters.get(goalId) ?? 0) + 1
  state.counters.set(goalId, counter)
  const objective = state.objectives.get(goalId)
  if (workspace !== undefined && objective !== undefined) {
    persistEpoch(workspace, goalId, { counter, objective })
  }
}

/**
 * Recover the material counter from the durable goal-change log. The persisted
 * epoch file is best-effort; when a write failed, replaying the session's
 * objective-changing edits keeps a restart from reviving an old receipt.
 */
function reconstructEpoch(ctx: Context, agent: Agent, workspace: string): void {
  const reconstructed = new Map<string, { counter: number; objective: string }>()
  for (const event of sessionEvents(agent)) {
    if (event.type !== 'goal/change') continue
    const data = event.data as unknown as {
      readonly operation?: unknown
      readonly goal?: { readonly id?: unknown; readonly objective?: unknown }
    }
    const goal = data.goal
    if (typeof goal?.id !== 'string' || typeof goal.objective !== 'string') continue
    const operation = String(data.operation)
    const previous = reconstructed.get(goal.id)
    if (operation === 'create' || previous === undefined) {
      reconstructed.set(goal.id, { counter: 0, objective: goal.objective })
      continue
    }
    reconstructed.set(goal.id, {
      counter:
        operation === 'edit' && previous.objective !== goal.objective
          ? previous.counter + 1
          : previous.counter,
      objective: goal.objective,
    })
  }
  if (reconstructed.size === 0) return
  const state = epochStateFor(ctx)
  const persisted = readEpochFile(workspace)
  for (const [id, entry] of reconstructed) {
    state.counters.set(
      id,
      Math.max(entry.counter, persisted[id]?.counter ?? 0, state.counters.get(id) ?? 0),
    )
    if (!state.objectives.has(id)) state.objectives.set(id, entry.objective)
  }
}

function epochMatches(left: GoalEpoch | undefined, right: GoalEpoch | undefined): boolean {
  return (
    left !== undefined &&
    right !== undefined &&
    left.goalId === right.goalId &&
    left.objectiveDigest === right.objectiveDigest &&
    left.materialCounter === right.materialCounter
  )
}

/**
 * The exact reviewed grant evidence: the same bounded, redacted instructions and
 * grant ledger the reviewer saw. A granted default is bound to this digest, so a
 * changed source, scope, or working directory cannot revalidate a stale verdict.
 */
function grantSourcesDigest(workspace: string): string | undefined {
  // Bind the canonical source identity and the whole evidence. Incremental hashing
  // keeps large files off one string, and an unreadable source is unverifiable.
  const root = resolve(workspace)
  const hash = createHash('sha256')
  const source = (path: string): string | undefined => {
    try {
      return readFileSync(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '(missing)'
      return undefined
    }
  }
  for (const path of [join(root, 'AGENTS.md'), join(root, GRANTS_PATH)]) {
    const content = source(path)
    if (content === undefined) return undefined
    hash.update(path)
    hash.update('\u0000')
    hash.update(String(content.length))
    hash.update('\u0000')
    hash.update(content)
    hash.update('\u0000')
  }
  return hash.digest('hex')
}

/** One host-owned assumption record; audit and merge input, never authority alone. */
interface AssumptionRecord {
  readonly version: 1
  readonly askCallId: string
  readonly decisionId: string
  readonly questionDigest: string
  readonly options: readonly string[]
  readonly assumedOption: string
  readonly policyBasis: string
  readonly classification: QuestionClassification
  readonly reviewDigest: string
  readonly goalId: string
  readonly revision: number
  readonly epoch: GoalEpoch
  readonly at: string
  readonly supersededBy?: {
    readonly kind: 'answered'
    readonly option?: string
    readonly answer?: string
    readonly selected?: readonly string[]
    readonly at: string
  }
}

function assumptionsDirectory(workspace: string, sessionId: string): string {
  return join(
    workspace,
    '.dsh',
    'goal-continuity',
    createHash('sha256').update(sessionId).digest('hex').slice(0, 16),
    'assumptions',
  )
}

function assumptionPathFor(workspace: string, sessionId: string, askCallId: string): string {
  return join(assumptionsDirectory(workspace, sessionId), `${goalDirectoryName(askCallId)}.json`)
}

function readAssumptionRecord(
  workspace: string,
  sessionId: string,
  askCallId: string,
): AssumptionRecord | undefined {
  const value = readStateRecord<AssumptionRecord>(
    assumptionPathFor(workspace, sessionId, askCallId),
  )
  if (
    value === undefined ||
    value.askCallId !== askCallId ||
    typeof value.decisionId !== 'string' ||
    typeof value.questionDigest !== 'string' ||
    typeof value.assumedOption !== 'string' ||
    typeof value.policyBasis !== 'string' ||
    typeof value.goalId !== 'string' ||
    !isRecord(value.epoch) ||
    typeof value.epoch.goalId !== 'string' ||
    typeof value.epoch.objectiveDigest !== 'string' ||
    typeof value.epoch.materialCounter !== 'number'
  ) {
    return undefined
  }
  const classification = storedQuestionClassification(value.classification)
  if (classification?.kind !== 'operational') return undefined
  return { ...value, classification }
}

/** One in-process authenticated assumption; only this releases dependent work. */
interface TrustedAssumption {
  readonly goalId: string
  readonly askCallId: string
  readonly decisionId: string
  readonly option: string
  readonly questionDigest: string
  readonly reviewDigest: string
  readonly classification: QuestionClassification
  readonly epoch: GoalEpoch
  readonly path: string
  readonly at: string
}

const assumptionTrust = new WeakMap<Context, Map<string, TrustedAssumption>>()

function assumptionTrustFor(ctx: Context): Map<string, TrustedAssumption> {
  let trust = assumptionTrust.get(ctx)
  if (trust === undefined) {
    trust = new Map()
    assumptionTrust.set(ctx, trust)
  }
  return trust
}

function assumptionTrustKey(goalId: string, askCallId: string): string {
  return `${goalId}\u0000${askCallId}`
}

/** The trust entry for one ask, valid only while its goal epoch still matches. */
function trustedAssumptionFor(
  ctx: Context,
  goal: GoalView,
  askCallId: string,
  option?: string,
  workspace?: string,
): TrustedAssumption | undefined {
  const key = assumptionTrustKey(goal.id, askCallId)
  const entry = assumptionTrustFor(ctx).get(key)
  if (entry === undefined || entry.goalId !== goal.id) return undefined
  if (!epochMatches(entry.epoch, currentEpoch(ctx, goal, workspace))) {
    assumptionTrustFor(ctx).delete(key)
    return undefined
  }
  if (option !== undefined && entry.option !== option) return undefined
  return entry
}

/** Drop every trust entry for one goal after a material or lifecycle change. */
function invalidateGoalAssumptions(ctx: Context, goalId: string): void {
  const trust = assumptionTrustFor(ctx)
  for (const [key, entry] of trust) {
    if (entry.goalId === goalId) trust.delete(key)
  }
}

/**
 * Remove the signed question reviews that could recreate an assumption after a
 * pause, clear, completion, material edit, or direct user message. The review
 * trust keys of this goal go with them, so a resumed goal needs a fresh review.
 */
function invalidateGoalReviewAuthority(ctx: Context, workspace: string, goalId: string): void {
  const trust = reviewTrustFor(ctx)
  for (const key of [...trust.keys]) {
    if (key.startsWith(`${goalId}\u0000`)) trust.keys.delete(key)
  }
  const directory = questionReviewDirectory(workspace, goalId)
  let names: string[]
  try {
    names = readdirSync(directory)
  } catch {
    return
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const path = join(directory, name)
    const record = readStateRecord<QuestionReviewRecord>(path)
    if (record?.digest !== undefined) {
      trust.digests.delete(record.digest)
      trust.classifications.delete(record.digest)
    }
    removeStateRecord(path)
  }
}

/** Whether the turn that carries one event was opened by a direct user message. */
function turnWasDirectUser(agent: Agent, index: number): boolean {
  const events = sessionEvents(agent)
  let start = 0
  for (let cursor = index; cursor >= 0; cursor -= 1) {
    if (events[cursor]?.type === 'turn/start') {
      start = cursor
      break
    }
  }
  // The opener is the first non-context message of the turn; a notification or
  // settlement opener stays agent-initiated even when direct input arrives later.
  for (let cursor = start; cursor <= index; cursor += 1) {
    const event = events[cursor]
    if (event?.type !== 'user/message') continue
    const kind: string = event.data.source.kind
    if (kind === 'runtime-context') continue
    return kind === 'user' || kind === 'user-question-reply'
  }
  return false
}

/** The one rule every consumer uses: which resource the effective policy admits. */
function assumptionResourceAdmissible(
  classification: QuestionClassification | undefined,
  policy: ResolvedConfig['assumptionPolicy'],
): classification is Extract<QuestionClassification, { kind: 'operational' }> {
  if (classification?.kind !== 'operational' || classification.reversible !== true) return false
  if (classification.resource === 'workspace') return true
  return policy === 'reversible'
}

/** The basis string a record and its notice show. */
function assumptionBasisText(
  classification: Extract<QuestionClassification, { kind: 'operational' }>,
  policy: ResolvedConfig['assumptionPolicy'],
): string {
  if (classification.resource === 'granted') {
    return `${policy} (resource: granted; the covering grant is unchanged)`
  }
  return `${policy} (resource: workspace)`
}

/**
 * The one eligibility check shared by the writer, the checkpoint merge, and
 * continuation: a trusted in-process classification, an admissible resource for
 * the effective policy, a matching epoch, and a still-covering grant.
 */
function reviewAssumptionEligibility(
  ctx: Context,
  goal: GoalView,
  stateWorkspace: string,
  evidenceWorkspace: string,
  review: QuestionReviewRecord,
  policy: ResolvedConfig['assumptionPolicy'],
):
  | {
      readonly classification: Extract<QuestionClassification, { kind: 'operational' }>
      readonly basis: string
    }
  | undefined {
  const classification = review.classification
  if (!assumptionResourceAdmissible(classification, policy)) return undefined
  if (!classification.reversible) return undefined
  if (
    review.epoch === undefined ||
    !epochMatches(review.epoch, currentEpoch(ctx, goal, stateWorkspace))
  ) {
    return undefined
  }
  if (
    !reviewTrustFor(ctx).keys.has(
      questionReviewKey(
        goal.id,
        review.askCallId,
        review.digest,
        review.decisionDigest,
        classification,
      ),
    )
  ) {
    return undefined
  }
  if (classification.resource === 'granted') {
    if (
      review.grantsDigest === undefined ||
      review.grantsDigest !== grantSourcesDigest(evidenceWorkspace)
    ) {
      return undefined
    }
  }
  return { classification, basis: assumptionBasisText(classification, policy) }
}

/**
 * Record one host-owned assumption for a qualifying timed `pending` result.
 * Only a single-question, goal-scoped, agent-initiated ask is eligible, and the
 * trust is written together with the record: the file alone never releases work.
 */
function recordPendingAssumption(
  ctx: Context,
  agent: Agent,
  config: ResolvedConfig,
  goal: GoalView,
  askCallId: string,
  reviewWorkspace: string,
  effectiveEligible: boolean,
): TrustedAssumption | undefined {
  if (!effectiveEligible || !config.defaultOnPending) return undefined
  if (!config.checkpoint.enabled) return undefined
  if (!config.blockReview.enabled || !config.blockReview.reviewQuestions) return undefined
  const existing = trustedAssumptionFor(ctx, goal, askCallId, undefined, reviewWorkspace)
  if (existing !== undefined) return existing
  const events = sessionEvents(agent)
  let callIndex = -1
  let argumentsText: string | undefined
  for (const [index, event] of events.entries()) {
    if (
      event.type === 'tool/call' &&
      event.data.name === ASK_USER_QUESTION_TOOL &&
      String(event.data.callId) === askCallId
    ) {
      callIndex = index
      argumentsText = event.data.arguments
      break
    }
  }
  if (argumentsText === undefined || callIndex < 0) return undefined
  if (turnWasDirectUser(agent, callIndex)) return undefined
  const questions = askedQuestions(argumentsText)
  // One raw question with one recommended option; a batch or duplicate id takes no default.
  const question = singleQuestionOf(argumentsText, questions)
  if (question === undefined) return undefined
  const declared = declaredDefaultOf(question)
  if (declared === undefined) return undefined
  const review = readQuestionReview(reviewWorkspace, goal.id, askCallId)
  if (review === undefined || review.reviewed !== true) return undefined
  // The assumption binds the exact dispatched question the reviewer classified.
  let dispatchedDigest: string
  try {
    dispatchedDigest = decisionDigestOf(JSON.parse(argumentsText))
  } catch {
    return undefined
  }
  if (dispatchedDigest !== review.decisionDigest) return undefined
  if (review.classification?.kind === 'operational' && review.classification.default !== declared) {
    return undefined
  }
  const eligible = reviewAssumptionEligibility(
    ctx,
    goal,
    reviewWorkspace,
    workspaceFor(ctx, agent),
    review,
    config.assumptionPolicy,
  )
  if (eligible === undefined || eligible.classification.default !== declared) return undefined
  const options = (question.options ?? []).map((option) => bound(option.label, 120)).slice(0, 10)
  const epoch = currentEpoch(ctx, goal, reviewWorkspace)
  const path = assumptionPathFor(reviewWorkspace, agent.session.id, askCallId)
  const record: AssumptionRecord = {
    version: 1,
    askCallId,
    decisionId: question.id,
    questionDigest: review.decisionDigest,
    options,
    assumedOption: declared,
    policyBasis: eligible.basis,
    classification: eligible.classification,
    reviewDigest: review.digest,
    goalId: goal.id,
    revision: goal.revision,
    epoch,
    at: new Date().toISOString(),
  }
  // The trust is written with the record: a failed write must leave the pending
  // withholding, so no in-process evidence is created without the durable record.
  if (!writeStateRecord(path, record)) return undefined
  const entry: TrustedAssumption = {
    goalId: goal.id,
    askCallId,
    decisionId: question.id,
    option: declared,
    questionDigest: review.decisionDigest,
    reviewDigest: review.digest,
    classification: eligible.classification,
    epoch,
    path,
    at: record.at,
  }
  assumptionTrustFor(ctx).set(assumptionTrustKey(goal.id, askCallId), entry)
  const display = path.slice(reviewWorkspace.length).replaceAll('\\', '/').replace(/^\//u, '')
  appendStatus(
    reviewWorkspace,
    agent.session.id,
    'assumption',
    `assumed "${bound(declared, 80)}" for ${bound(question.id, 60)} (ask ${bound(askCallId, 60)}; ${eligible.basis})`,
  )
  deliverNotice(
    agent,
    `Goal continuity assumed the recommended default "${bound(declared, 120)}" for question ${bound(question.id, 60)} because the question outlived its timed wait and the ${eligible.basis} policy admits it. The question stays answerable: a late answer overrides this assumption at the next checkpoint. Record: ${display}.`,
    'goal-continuity: assumed recommended default',
  )
  return entry
}

/** Mark one assumption record superseded by a late human answer. */
function supersedeAssumption(
  ctx: Context,
  workspace: string,
  sessionId: string,
  askCallId: string,
  answer: {
    readonly option?: string
    readonly answer?: string
    readonly selected?: readonly string[]
  },
): void {
  const record = readAssumptionRecord(workspace, sessionId, askCallId)
  removeAssumptionTrust(ctx, askCallId)
  if (record === undefined) return
  writeStateRecord(assumptionPathFor(workspace, sessionId, askCallId), {
    ...record,
    supersededBy: {
      kind: 'answered',
      ...(answer.option === undefined
        ? {}
        : { option: storedText(answer.option, workspace, MAX_CHECKPOINT_ITEM_CHARS) }),
      ...(answer.answer === undefined
        ? {}
        : { answer: storedText(answer.answer, workspace, MAX_CHECKPOINT_ITEM_CHARS) }),
      ...(answer.selected === undefined
        ? {}
        : { selected: storedList(answer.selected, workspace, MAX_CHECKPOINT_ITEM_CHARS) }),
      at: new Date().toISOString(),
    },
  } satisfies AssumptionRecord)
}

function removeAssumptionTrust(ctx: Context, askCallId: string): void {
  const trust = assumptionTrustFor(ctx)
  for (const [key, entry] of trust) {
    if (entry.askCallId === askCallId) trust.delete(key)
  }
}

/* ------------------------------------------------------------------ */
/* Bounded no-block recovery ladder                                   */
/* ------------------------------------------------------------------ */

/** The bounded wall-question steer at the retry bound. */
interface WallSteer {
  phase: 'steered' | 'dispatched'
  readonly turn: number
  /** The steered choices; immutable, so a later settlement still recognizes the dispatch. */
  readonly options: readonly string[]
  /** The choices the user actually received, when they differ from the steer. */
  dispatchedOptions?: readonly string[]
  readonly at: number
}

const recoveryRetryStates = new WeakMap<Context, Map<string, number>>()
const wallSteerStates = new WeakMap<Context, Map<string, WallSteer>>()

function recoveryRetriesFor(ctx: Context): Map<string, number> {
  let state = recoveryRetryStates.get(ctx)
  if (state === undefined) {
    state = new Map()
    recoveryRetryStates.set(ctx, state)
  }
  return state
}

function wallSteersFor(ctx: Context): Map<string, WallSteer> {
  let state = wallSteerStates.get(ctx)
  if (state === undefined) {
    state = new Map()
    wallSteerStates.set(ctx, state)
  }
  return state
}

/** Every decoded string value in one tool call's serialized arguments. */
function argumentStrings(text: string): string[] {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return [text]
  }
  const collect = (node: unknown): string[] => {
    if (typeof node === 'string') return [node]
    if (Array.isArray(node)) return node.flatMap(collect)
    if (isRecord(node)) return Object.values(node).flatMap(collect)
    return []
  }
  return collect(value)
}

/**
 * Whether a successful worker start after the checkpoint carries the id. The
 * bottleneck id is optional so the parallel fan-out gate keeps its id-only
 * evidence; the remedy gate passes it and requires both. Matching decodes the
 * call arguments, so an id with JSON-escaped characters still matches the text
 * the worker received.
 */
function taggedWorkerStarted(
  evidence: CheckpointEvidence,
  id: string,
  bottleneckId?: string,
): boolean {
  const checkpoint = evidence.checkpoint
  if (checkpoint === undefined) return false
  for (const call of evidence.calls.values()) {
    if (call.index <= checkpoint.index || call.result !== 'success') continue
    if (!WORKER_START_TOOLS.includes(call.name)) continue
    const texts = argumentStrings(call.arguments)
    if (!texts.some((text) => text.includes(id))) continue
    if (bottleneckId !== undefined && !texts.some((text) => text.includes(bottleneckId))) {
      continue
    }
    // A delegate can answer from a cached record without starting a target.
    if (call.name === 'delegate' && !delegateStarted(call.resultText)) continue
    return true
  }
  return false
}

/** Whether the checkpoint authenticated an answered or eligible assumed decision. */
function userDecisionRecorded(
  decisions: readonly CheckpointDecision[],
  bottleneck: BottleneckPlan,
): boolean {
  return decisions.some(
    (decision) =>
      (decision.id === bottleneck.id || decision.askCallId === bottleneck.id) &&
      // A skipped item is recorded as answered with no choice; it never satisfies
      // the bottleneck's remedy.
      ((decision.kind === 'answered' &&
        (decision.option !== undefined ||
          (decision.selected?.length ?? 0) > 0 ||
          (decision.answer ?? '').trim() !== '')) ||
        (decision.kind === 'assumed' && decision.reversible === true)),
  )
}

/**
 * Whether one successful edit or write landed on a declared remedy target.
 * Both sides resolve against the workspace, so a relative target and an
 * absolute destination for the same file match, and only the destination may
 * lie beneath the target.
 */
function targetMatched(
  targets: readonly string[],
  destination: string,
  workspace: string,
): boolean {
  const path = normalizeScopePath(destination, workspace)
  return targets.some((target) => pathContains(normalizeScopePath(target, workspace), path))
}

/**
 * Whether the declared remedy was executed. A `user_decision` needs the
 * authenticated outcome recorded in the checkpoint itself, never merely a
 * dispatched question; a non-`lead` bottleneck is not a lead write while a
 * worker tool is visible.
 */
function remedyMatched(
  evidence: CheckpointEvidence,
  bottleneck: BottleneckPlan,
  id: string,
  workspace: string,
  workerVisible: boolean,
  decisions: readonly CheckpointDecision[],
): boolean {
  const checkpoint = evidence.checkpoint
  if (checkpoint === undefined) return false
  if (bottleneck.action === 'worker_start') {
    return taggedWorkerStarted(evidence, id, bottleneck.id)
  }
  if (bottleneck.action === 'user_decision') {
    return userDecisionRecorded(decisions, bottleneck)
  }
  const workerOwned = bottleneck.owner !== 'lead' && workerVisible
  // The worker remedy replaces a refused non-lead lead_action; without worker
  // tools a targeted edit/write stays the fail-open escape.
  if (workerOwned) {
    return (
      taggedWorkerStarted(evidence, id, bottleneck.id) ||
      userDecisionRecorded(decisions, bottleneck)
    )
  }
  for (const call of evidence.calls.values()) {
    if (call.index <= checkpoint.index || call.result !== 'success') continue
    if (!WRITE_TOOLS.includes(call.name)) continue
    const destination = writtenPathOf(call.arguments)
    if (destination !== undefined && targetMatched(bottleneck.targets, destination, workspace)) {
      return true
    }
  }
  return false
}

/** Whether any registered tool can start a worker for this agent. */
function workerToolVisible(ctx: Context, agent: Agent): boolean {
  return WORKER_START_TOOLS.some((name) => toolVisible(ctx, agent, name))
}

/** Whether the turn's last tool call is a still-pending timed question. */
function endsOnPendingAsk(evidence: CheckpointEvidence): boolean {
  let last: ObservedTurnCall | undefined
  for (const call of evidence.calls.values()) {
    if (last === undefined || call.index > last.index) last = call
  }
  return (
    last?.name === ASK_USER_QUESTION_TOOL &&
    last.result === 'success' &&
    askResultIsPending(last.resultText, last.callId)
  )
}

/** Whether the close needs a checkpoint for this turn; freshness is checked first. */
function checkpointRequired(
  evidence: CheckpointEvidence,
  config: ResolvedCheckpointConfig,
): boolean {
  if (evidence.toolCalls < config.minToolCalls) return false
  // A pending timed question withholds the close; a final answer still needs its amendment.
  if (endsOnPendingAsk(evidence)) return false
  if (config.requireWrite && evidence.written.length === 0 && evidence.workers.length === 0) {
    return false
  }
  return true
}

/** Plan facts the request names: the lanes that stalled and the bottleneck's age. */
interface CheckpointHistory {
  readonly staleLanes: readonly { id: string; state: LaneState; checkpoints: number }[]
  readonly bottleneckAge: number | undefined
}

/** Read the plan history the request and the close gate share. */
function checkpointHistory(
  workspace: string,
  sessionId: string,
  turn: number,
  config: ResolvedCheckpointConfig,
): CheckpointHistory {
  const record = checkpointRecords(workspace, sessionId, turn, 1)[0]
  const age = record?.bottleneckAge
  return {
    staleLanes: staleLanes(record, config.laneStaleCheckpoints),
    bottleneckAge:
      typeof age === 'number' && Number.isSafeInteger(age) && age > 0 ? age : undefined,
  }
}

/** The bounded checkpoint request naming the evidence and the decision questions. */
function composeCheckpointRequest(
  evidence: CheckpointEvidence,
  workspace: string,
  max: number,
  steps?: { readonly count: number; readonly interval?: number },
  history?: CheckpointHistory,
): string {
  const paths = evidence.written
    .slice(0, MAX_CHECKPOINT_PATHS)
    .map((path) => bound(redact(path, workspace), MAX_CHECKPOINT_PATH_CHARS))
  const more = evidence.written.length - paths.length
  const pathText =
    evidence.written.length === 0
      ? 'none'
      : `${paths.join(', ')}${more > 0 ? ` (+${more} more)` : ''}`
  const shellState =
    evidence.shell === undefined
      ? 'none'
      : evidence.shell.outcome === 'success'
        ? 'ok'
        : evidence.shell.outcome === 'failure'
          ? 'failed'
          : evidence.shell.outcome === 'unreadable'
            ? 'exit state unreadable'
            : 'pending'
  const shellText =
    evidence.shell === undefined ? 'none' : `${evidence.shell.tool} \`${evidence.shell.command}\``
  const workerText = evidence.workers.length === 0 ? 'none' : evidence.workers.join(', ')
  const staleText =
    history === undefined || history.staleLanes.length === 0
      ? undefined
      : `- Stale lanes: ${history.staleLanes
          .map(
            (lane) =>
              `${bound(redact(lane.id, workspace), MAX_CHECKPOINT_PATH_CHARS)} (${lane.state}, ${lane.checkpoints} checkpoints)`,
          )
          .join(', ')}`
  const ageText =
    history?.bottleneckAge === undefined ? undefined : `- Bottleneck age: ${history.bottleneckAge}`
  const groupsText =
    evidence.groups.length < 2 ? undefined : `- Written groups: ${evidence.groups.join(', ')}`
  const sinceWorker =
    evidence.workerStart === undefined || steps === undefined
      ? undefined
      : Math.max(0, steps.count - evidence.workerStart.step)
  const [first, second] = evidence.groups
  // Two written groups are necessary but not sufficient for independent work,
  // so the split stays one conditional sentence, never an obligation.
  const workerStarted =
    evidence.workerStart !== undefined &&
    (evidence.checkpoint === undefined || evidence.workerStart.index > evidence.checkpoint.index)
  const suggestion =
    workerStarted || first === undefined || second === undefined
      ? undefined
      : `- Suggestion: ${first} and ${second} may be independent lanes; start a worker for one if they are independent, otherwise keep the plan serial.`
  // The questions and the event locator survive any maxMessageChars: only the
  // evidence body is bounded, never the tail.
  const head = 'Work checkpoint required (goal-continuity).'
  const tail =
    'work_checkpoint: outcome, verified, lanes, bottleneck (action, blockingLanes, targets), next action. Refresh the plan; execute the remedy.'
  const evidenceLines = [
    ...(steps === undefined || steps.interval === undefined
      ? []
      : [`- Steps: ${steps.count} of ${steps.interval}`]),
    `- Tool calls: ${evidence.toolCalls}`,
    `- Written paths: ${pathText}`,
    ...(groupsText === undefined ? [] : [groupsText]),
    `- Last shell: ${shellText}`,
    `- Last shell exit: ${shellState}`,
    ...(evidence.failedTool === undefined ? [] : [`- Last failed tool: ${evidence.failedTool}`]),
    `- Worker starts: ${workerText}`,
    ...(sinceWorker === undefined ? [] : [`- Steps since last worker: ${sinceWorker}`]),
    ...(staleText === undefined ? [] : [staleText]),
    ...(ageText === undefined ? [] : [ageText]),
  ]
  const lines = (advice: boolean): string =>
    [...evidenceLines, ...(advice && suggestion !== undefined ? [suggestion] : [])].join('\n')
  const budget = max - head.length - tail.length - 2
  // The suggestion is the first text dropped under budget pressure. Measure the
  // redacted candidate: redaction can expand a value, and a suggestion measured
  // before it would be truncated instead of dropped whole.
  const bodyText = redact(lines(true), workspace)
  const body =
    budget <= 0
      ? ''
      : bound(
          bodyText.length > budget && suggestion !== undefined
            ? redact(lines(false), workspace)
            : bodyText,
          budget,
        )
  return body === '' ? redact(`${head}\n${tail}`, workspace) : `${head}\n${body}\n${tail}`
}

/**
 * The bounded parallel-gate steer naming the checkpoint id and every missing
 * lane. When the full ids exceed the bound, every missing lane is named by its
 * position in the checkpoint instead, so the refusal never loses one.
 */
function composeParallelRequest(
  id: string,
  missing: readonly LanePlan[],
  max: number,
  lanes: readonly LanePlan[],
  workspace: string,
): string {
  const positions = missing.map((lane) => String(lanes.indexOf(lane) + 1)).join(', ')
  const safe = missing.every(
    (lane) => LANE_ID.test(lane.id) && redact(lane.id, workspace) === lane.id,
  )
  const ids = missing.map((lane) => `"${lane.id}"`).join(', ')
  const named = safe ? ` positions: ${positions} (${ids});` : ` positions: ${positions}.`
  const full = `Work checkpoint ${id}: every runnable non-lead lane needs one tagged worker start (lane-tag: <change>#<n> for a plan lane, checkpoint-lane: ${id}/<laneId> for an ad-hoc lane). Unassigned lane${named} Start each in its own call and keep the lead lane for integration (goal-continuity).`
  if (full.length <= max) return full
  return bound(
    `Work checkpoint ${id}: runnable non-lead lanes at positions ${positions} are unassigned (goal-continuity). Start one tagged worker per lane.`,
    max,
  )
}

/**
 * The bounded remedy steer. Every required field — the missing evidence, each
 * blocking lane, the bottleneck id and its action — stays inside `max`: the
 * identifiers shrink until the whole message fits, and the checkpoint id is
 * added only when room remains.
 */
function composeRemedyRequest(
  id: string,
  bottleneck: BottleneckPlan,
  max: number,
  workspace: string,
  workerVisible: boolean,
): string {
  const build = (clipLength: number, withId: boolean): string => {
    const clip = (value: string): string => storedText(value, workspace, clipLength)
    const targets = bottleneck.targets.map(clip)
    const expected =
      bottleneck.action === 'worker_start'
        ? `start a worker whose call arguments contain ${id} and "${clip(bottleneck.id)}"`
        : bottleneck.action === 'user_decision'
          ? 'record the authenticated answered or assumed decision in an amended work_checkpoint (a dispatched or pending ask alone does not satisfy it)'
          : bottleneck.owner !== 'lead' && workerVisible
            ? `use worker_start with a worker call carrying ${id} and "${clip(bottleneck.id)}", or user_decision with the recorded outcome; lead_action is refused when the bottleneck owner is not "lead"`
            : `complete an edit or write at ${targets.length === 0 ? '(no target declared)' : targets.join(', ')}`
    const blocking =
      bottleneck.blockingLanes.length === 0 ? 'none' : bottleneck.blockingLanes.map(clip).join(', ')
    const suffix = withId && !expected.includes(id) ? ` Checkpoint ${id}.` : ''
    return `Before the close, ${expected}. Blocking lanes: ${blocking}. Bottleneck "${clip(bottleneck.id)}" ${bottleneck.action}.${suffix}`
  }
  // Prefer the longest readable identifiers, then drop the checkpoint id.
  for (const withId of [true, false]) {
    for (let clipLength = 40; clipLength >= 3; clipLength -= 1) {
      const candidate = build(clipLength, withId)
      if (candidate.length <= max) return candidate
    }
  }
  return bound(build(3, false), max)
}

/** The bounded age steer requiring a route change rather than another wait. */
function composeAgeRequest(
  id: string,
  bottleneck: BottleneckPlan,
  age: number,
  max: number,
  workspace: string,
): string {
  const clip = (value: string): string => storedText(value, workspace, 40)
  return bound(
    `Change the route before the close: a new owner, a changing blocking lane, or a user_decision with its authenticated outcome in work_checkpoint. Work checkpoint ${id} bottleneck "${clip(bottleneck.id)}" (owner ${clip(bottleneck.owner)}) has persisted for ${age} checkpoints (goal-continuity).`,
    max,
  )
}

/** One authenticated decision outcome recorded with a checkpoint. */
interface CheckpointDecision {
  readonly id: string
  readonly askCallId: string
  readonly kind: 'answered' | 'assumed'
  readonly option?: string
  readonly answer?: string
  readonly selected?: readonly string[]
  readonly reversible?: boolean
  readonly at: string
}

/** One validated `work_checkpoint` call. */
interface CheckpointInput {
  readonly outcome: 'done' | 'continue'
  readonly verified: readonly string[]
  readonly lanes: readonly LanePlan[]
  readonly bottleneck?: BottleneckPlan
  readonly decisions: readonly CheckpointDecision[]
  readonly next: string
}

/** One optional non-empty text field; storage bounds and redaction happen at write time. */
function checkpointText(raw: unknown, field: string): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error(`work_checkpoint.${field} must be a non-empty string`)
  }
  return raw.trim()
}

/** One required non-empty text field. */
function checkpointRequiredText(raw: unknown, field: string): string {
  const value = checkpointText(raw, field)
  if (value === undefined) throw new Error(`work_checkpoint.${field} must be a non-empty string`)
  return value
}

/** One list of non-empty strings, bounded by count only. */
function checkpointList(raw: unknown, field: string, max = MAX_CHECKPOINT_ITEMS): string[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    throw new Error(`work_checkpoint.${field} must be a list of non-empty strings`)
  }
  if (raw.length > max) {
    throw new Error(`work_checkpoint.${field} must list at most ${max} items`)
  }
  return raw.map((item) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new Error(`work_checkpoint.${field} must be a list of non-empty strings`)
    }
    return item.trim()
  })
}

/** Validate one lane; every rejection names its position and field. */
function checkpointLane(raw: unknown, index: number): LanePlan {
  const field = `lanes[${index}]`
  if (!isRecord(raw)) throw new Error(`work_checkpoint.${field} must be an object`)
  const allowed = new Set(['id', 'owner', 'scope', 'state', 'blockedBy', 'mode'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) throw new Error(`work_checkpoint.${field}: unknown field "${key}"`)
  }
  const id = checkpointRequiredText(raw.id, `${field}.id`)
  if (!LANE_ID.test(id)) {
    throw new Error(
      `work_checkpoint.${field}.id must be a short lane name ([a-z0-9-]) or a plan lane <change>#<n>`,
    )
  }
  const owner = checkpointRequiredText(raw.owner, `${field}.owner`)
  const state = raw.state
  if (!LANE_STATES.includes(state as LaneState)) {
    throw new Error(`work_checkpoint.${field}.state must be "running", "blocked", or "done"`)
  }
  const mode = raw.mode ?? 'write'
  if (mode !== 'read' && mode !== 'write') {
    throw new Error(`work_checkpoint.${field}.mode must be "read" or "write"`)
  }
  const scope = checkpointList(raw.scope, `${field}.scope`, MAX_SCOPE_ITEMS)
  if (scope.length === 0) {
    throw new Error(`work_checkpoint.${field}.scope must list at least one owned path or resource`)
  }
  const blockedBy = checkpointList(raw.blockedBy, `${field}.blockedBy`, MAX_SCOPE_ITEMS)
  return {
    id,
    owner,
    scope,
    state: state as LaneState,
    blockedBy,
    mode,
    ...(raw.mode === undefined ? { modeOmitted: true } : {}),
  }
}

/** Whether one lane reaches itself through `blockedBy`. */
function laneCycle(lanes: readonly LanePlan[]): string[] | undefined {
  const byId = new Map(lanes.map((lane) => [lane.id, lane]))
  for (const start of lanes) {
    const seen = new Set<string>([start.id])
    const walk = (id: string): boolean => {
      const lane = byId.get(id)
      if (lane === undefined) return false
      for (const blocking of lane.blockedBy) {
        if (blocking === start.id) return true
        if (seen.has(blocking)) continue
        seen.add(blocking)
        if (walk(blocking)) return true
      }
      return false
    }
    if (start.blockedBy.includes(start.id) || walk(start.id)) return [start.id]
  }
  return undefined
}

/** Validate the plan: unique ids, a known `blockedBy`, no cycle, and the lane bound. */
function checkpointLanes(raw: unknown): LanePlan[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Error('work_checkpoint.lanes must be a list of lanes')
  if (raw.length > MAX_LANES) {
    throw new Error(`work_checkpoint.lanes must list at most ${MAX_LANES} lanes`)
  }
  const lanes = raw.map((lane, index) => checkpointLane(lane, index))
  const ids = new Set<string>()
  for (const lane of lanes) {
    if (ids.has(lane.id)) {
      throw new Error(`work_checkpoint.lanes has a duplicate id "${lane.id}"`)
    }
    ids.add(lane.id)
  }
  for (const [index, lane] of lanes.entries()) {
    for (const blocking of lane.blockedBy) {
      if (!ids.has(blocking)) {
        throw new Error(
          `work_checkpoint.lanes[${index}].blockedBy names unknown lane "${blocking}"`,
        )
      }
    }
    if (lane.blockedBy.includes(lane.id)) {
      throw new Error(
        `work_checkpoint.lanes[${index}].blockedBy names its own lane "${lane.id}"; a lane cannot depend on itself`,
      )
    }
  }
  if (laneCycle(lanes) !== undefined) {
    throw new Error(
      'work_checkpoint.lanes contains a blockedBy cycle; order the lanes with a one-way dependency instead',
    )
  }
  return lanes
}

/** Validate the bottleneck and its remedy; every rejection names its field. */
function checkpointBottleneck(raw: unknown): BottleneckPlan | undefined {
  if (raw === undefined) return undefined
  if (!isRecord(raw)) throw new Error('work_checkpoint.bottleneck must be an object')
  const allowed = new Set(['id', 'owner', 'action', 'blockingLanes', 'targets'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      throw new Error(`work_checkpoint.bottleneck: unknown field "${key}"`)
    }
  }
  const id = checkpointRequiredText(raw.id, 'bottleneck.id')
  const owner = checkpointRequiredText(raw.owner, 'bottleneck.owner')
  const action = raw.action
  if (!BOTTLENECK_ACTIONS.includes(action as BottleneckAction)) {
    throw new Error(
      'work_checkpoint.bottleneck.action must be "worker_start", "lead_action", or "user_decision"',
    )
  }
  const blockingLanes = checkpointList(raw.blockingLanes, 'bottleneck.blockingLanes', MAX_LANES)
  const targets = checkpointList(raw.targets, 'bottleneck.targets', MAX_CHECKPOINT_ITEMS)
  if (action === 'lead_action' && targets.length === 0) {
    throw new Error(
      'work_checkpoint.bottleneck.targets must list the file or directory the remedy edits when action is "lead_action"',
    )
  }
  return { id, owner, action: action as BottleneckAction, blockingLanes, targets }
}

/** Fields removed from the schema, each with the replacement its diagnostic names. */
const REMOVED_CHECKPOINT_FIELDS: Readonly<Record<string, string>> = Object.freeze({
  parallel:
    'send a lane plan in work_checkpoint.lanes (id, owner, scope, state, blockedBy) instead.',
  serialReason:
    'send a lane plan in work_checkpoint.lanes; a shared named resource serializes runnable peers, and overlapping writes need a merge or blockedBy ordering.',
  remaining:
    'send the lane plan in work_checkpoint.lanes; the remaining work is derived from lanes not done.',
  speedup: 'state the improvement in work_checkpoint.next instead.',
})

/** Validate one optional decision outcome; every rejection names its field. */
function checkpointDecisions(raw: unknown): CheckpointDecision[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    throw new Error('work_checkpoint.decisions must be a list of decisions')
  }
  if (raw.length > MAX_CHECKPOINT_ITEMS) {
    throw new Error(`work_checkpoint.decisions must list at most ${MAX_CHECKPOINT_ITEMS} items`)
  }
  const ids = new Set<string>()
  return raw.map((item, index) => {
    const field = `decisions[${index}]`
    if (!isRecord(item)) throw new Error(`work_checkpoint.${field} must be an object`)
    const allowed = new Set([
      'id',
      'askCallId',
      'kind',
      'option',
      'answer',
      'selected',
      'reversible',
    ])
    for (const key of Object.keys(item)) {
      if (!allowed.has(key)) throw new Error(`work_checkpoint.${field}: unknown field "${key}"`)
    }
    const id = checkpointRequiredText(item.id, `${field}.id`)
    const askCallId = checkpointRequiredText(item.askCallId, `${field}.askCallId`)
    if (ids.has(id)) throw new Error(`work_checkpoint.decisions has a duplicate id "${id}"`)
    ids.add(id)
    if (item.kind !== 'answered' && item.kind !== 'assumed') {
      throw new Error(`work_checkpoint.${field}.kind must be "answered" or "assumed"`)
    }
    const option = checkpointText(item.option, `${field}.option`)
    const answer = checkpointText(item.answer, `${field}.answer`)
    const selected =
      item.selected === undefined ? undefined : checkpointList(item.selected, `${field}.selected`)
    if (selected !== undefined && selected.length === 0) {
      throw new Error(`work_checkpoint.${field}.selected must list at least one option`)
    }
    if (item.reversible !== undefined && typeof item.reversible !== 'boolean') {
      throw new Error(`work_checkpoint.${field}.reversible must be a boolean`)
    }
    if (item.kind === 'assumed') {
      if (option === undefined) {
        throw new Error(
          `work_checkpoint.${field}.option must name the declared default of an assumed decision`,
        )
      }
      if (item.reversible !== true) {
        throw new Error(`work_checkpoint.${field}.reversible must be true for an assumed decision`)
      }
      if (answer !== undefined || selected !== undefined) {
        throw new Error(
          `work_checkpoint.${field} is assumed and cannot carry a custom answer or a selection`,
        )
      }
    }
    return {
      id,
      askCallId,
      kind: item.kind,
      ...(option === undefined ? {} : { option }),
      ...(answer === undefined ? {} : { answer }),
      ...(selected === undefined ? {} : { selected }),
      ...(item.reversible === undefined ? {} : { reversible: item.reversible }),
      at: new Date().toISOString(),
    }
  })
}

/** Validate one `work_checkpoint` argument object; every rejection names its field. */
function parseCheckpointInput(raw: unknown): CheckpointInput {
  if (!isRecord(raw)) throw new Error('work_checkpoint arguments must be an object')
  for (const [field, replacement] of Object.entries(REMOVED_CHECKPOINT_FIELDS)) {
    if (raw[field] !== undefined) {
      throw new Error(`work_checkpoint.${field} was removed; ${replacement}`)
    }
  }
  const allowed = new Set(['outcome', 'verified', 'lanes', 'bottleneck', 'decisions', 'next'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) throw new Error(`work_checkpoint: unknown field "${key}"`)
  }
  if (raw.outcome !== 'done' && raw.outcome !== 'continue') {
    throw new Error('work_checkpoint.outcome must be "done" or "continue"')
  }
  const outcome = raw.outcome
  const next = checkpointText(raw.next, 'next')
  if (next === undefined) throw new Error('work_checkpoint.next must be a non-empty string')
  const verified = checkpointList(raw.verified, 'verified')
  const lanes = checkpointLanes(raw.lanes)
  const bottleneck = checkpointBottleneck(raw.bottleneck)
  const decisions = checkpointDecisions(raw.decisions)
  if (outcome === 'continue') {
    if (lanes.length === 0) {
      throw new Error('work_checkpoint.lanes is required when outcome is "continue"')
    }
    if (bottleneck === undefined) {
      throw new Error('work_checkpoint.bottleneck is required when outcome is "continue"')
    }
  }
  return {
    outcome,
    verified,
    lanes,
    ...(bottleneck === undefined ? {} : { bottleneck }),
    decisions,
    next,
  }
}

/** One canonical tool result: rendered as one text block. */
interface CheckpointOutput {
  readonly text: string
}

/** Output schema shared by the one tool: one rendered text result. */
const CHECKPOINT_OUTPUT_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: { text: { type: 'string' } },
  required: ['text'],
  additionalProperties: false,
}

/** One bounded, redacted copy of a plan value, for the local record and the steers only. */
function storedText(value: string, workspace: string, max = MAX_CHECKPOINT_ITEM_CHARS): string {
  return bound(redact(value, workspace), max)
}

/** The bounded, redacted strings the local record stores. */
function storedList(
  values: readonly string[],
  workspace: string,
  max = MAX_CHECKPOINT_ITEM_CHARS,
): string[] {
  return values.map((value) => storedText(value, workspace, max))
}

/** The bounded, redacted lane plan the local record stores. */
function storedLanes(lanes: readonly LanePlan[], workspace: string): LanePlan[] {
  return lanes.map((lane) => ({
    id: storedText(lane.id, workspace, MAX_CHECKPOINT_PATH_CHARS),
    owner: storedText(lane.owner, workspace, MAX_CHECKPOINT_PATH_CHARS),
    scope: storedList(lane.scope, workspace, MAX_CHECKPOINT_PATH_CHARS),
    state: lane.state,
    blockedBy: storedList(lane.blockedBy, workspace, MAX_CHECKPOINT_PATH_CHARS),
    mode: lane.mode,
    idDigest: laneIdDigest(lane.id),
  }))
}

/** The bounded, redacted bottleneck the local record stores. */
function storedBottleneck(bottleneck: BottleneckPlan, workspace: string): BottleneckPlan {
  return {
    id: storedText(bottleneck.id, workspace, MAX_CHECKPOINT_PATH_CHARS),
    owner: storedText(bottleneck.owner, workspace, MAX_CHECKPOINT_PATH_CHARS),
    action: bottleneck.action,
    blockingLanes: storedList(bottleneck.blockingLanes, workspace, MAX_CHECKPOINT_PATH_CHARS),
    targets: storedList(bottleneck.targets, workspace, MAX_CHECKPOINT_PATH_CHARS),
  }
}

/** Tool registry surface the checkpoint registration needs. */
interface ToolRegistrar {
  register(definition: ToolDefinition): () => void
}

/** Normalize an option label for comparison, dropping the recommendation suffix. */
function normalizedOption(label: string): string {
  return label
    .trim()
    .replace(/\s*\(\s*recommended\s*\)\s*$/iu, '')
    .replace(/\s+/gu, ' ')
    .toLowerCase()
}

/** Resolve a recorded label to its exact offered spelling, rejecting ambiguity. */
function canonicalOption(offered: readonly string[], value: string): string | undefined {
  if (offered.includes(value)) return value
  const normalized = normalizedOption(value)
  const candidates = offered.filter((label) => normalizedOption(label) === normalized)
  return candidates.length === 1 ? candidates[0] : undefined
}

/** One offered question option. */
interface AskOption {
  readonly label: string
}

/** One question in an `ask_user_question` call. */
interface AskQuestion {
  readonly id: string
  readonly options?: readonly AskOption[]
}

/** The questions one ask argument string carries, by id. */
function askedQuestions(argumentsText: string): Map<string, AskQuestion> | undefined {
  try {
    const value: unknown = JSON.parse(argumentsText)
    if (!isRecord(value) || !Array.isArray(value.questions)) return undefined
    const questions = new Map<string, AskQuestion>()
    for (const raw of value.questions) {
      if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id.trim() === '') return undefined
      const options = Array.isArray(raw.options)
        ? raw.options
            .filter(isRecord)
            .map((option) => option.label)
            .filter((label): label is string => typeof label === 'string' && label.trim() !== '')
            .map((label) => ({ label: label.trim() }))
        : undefined
      questions.set(raw.id.trim(), {
        id: raw.id.trim(),
        ...(options === undefined ? {} : { options }),
      })
    }
    return questions
  } catch {
    return undefined
  }
}

/** One human answer item, in the shape both the tool result and a late reply carry. */
interface AskAnswerItem {
  readonly id: string
  readonly selected: readonly string[]
  readonly custom?: string
}

/** One answer batch: a successful result, a late reply, or the timed pending shape. */
type AskOutcome =
  | { readonly kind: 'pending'; readonly index: number }
  | { readonly kind: 'unknown'; readonly index: number }
  | {
      readonly kind: 'answers'
      readonly index: number
      /** The durable seq of the event that carried the answer. */
      readonly seq: number
      readonly answers: readonly AskAnswerItem[]
    }

/** The event's durable sequence; a legacy log without seq falls back to its position. */
function eventSequenceOf(event: SessionEvent, index: number): number {
  return typeof event.seq === 'number' ? event.seq : index
}

/** Parse one recorded answer batch; undefined when it is not an answer shape. */
function answerItems(text: string): AskAnswerItem[] | undefined {
  try {
    const value: unknown = JSON.parse(text)
    if (!isRecord(value) || !Array.isArray(value.answers)) return undefined
    const answers: AskAnswerItem[] = []
    for (const raw of value.answers) {
      if (!isRecord(raw) || typeof raw.id !== 'string') return undefined
      const selected = Array.isArray(raw.selected)
        ? raw.selected.filter((label): label is string => typeof label === 'string')
        : []
      answers.push({
        id: raw.id,
        selected,
        ...(typeof raw.custom === 'string' ? { custom: raw.custom } : {}),
      })
    }
    return answers
  } catch {
    return undefined
  }
}

/** Read the ask's own result and any later reply, preferring the later reply. */
function askOutcomeFor(agent: Agent, callId: string): AskOutcome | undefined {
  let result: AskOutcome | undefined
  const events = sessionEvents(agent)
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    if (event?.type === 'tool/result' && String(event.data.message.toolCallId) === callId) {
      if (event.data.message.isError === true) continue
      const text = toolResultText(event)
      const answers = answerItems(text)
      result =
        answers !== undefined
          ? { kind: 'answers', index, seq: eventSequenceOf(event, index), answers }
          : askResultIsPending(text, callId)
            ? { kind: 'pending', index }
            : { kind: 'unknown', index }
      continue
    }
    if (event?.type !== 'user/message') continue
    const source = event.data.source as unknown as { kind?: string; callId?: string }
    if (source.kind !== 'user-question-reply' || source.callId !== callId) continue
    const answers = answerItems(messageText(event.data))
    if (answers !== undefined) {
      result = { kind: 'answers', index, seq: eventSequenceOf(event, index), answers }
    }
  }
  return result
}

/** A stable digest of one answer batch, bound to the ask's observed content. */
function answerDigestOf(answers: readonly AskAnswerItem[]): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        [...answers]
          .map((answer) => ({
            id: answer.id,
            selected: [...answer.selected],
            custom: answer.custom ?? '',
          }))
          .sort((left, right) => left.id.localeCompare(right.id)),
      ),
    )
    .digest('hex')
    .slice(0, 32)
}

/** One observed answer batch with the durable identity the acknowledgment pins. */
interface AnswerObservation {
  readonly index: number
  readonly seq: number
  readonly answers: readonly AskAnswerItem[]
  readonly digest: string
}

/** The latest answer the session recorded for one ask, or undefined while unanswered. */
function observedAnswerFor(agent: Agent, askCallId: string): AnswerObservation | undefined {
  const outcome = askOutcomeFor(agent, askCallId)
  if (outcome?.kind !== 'answers') return undefined
  return {
    index: outcome.index,
    seq: outcome.seq,
    answers: outcome.answers,
    digest: answerDigestOf(outcome.answers),
  }
}

/** The dispatched ask call with its arguments, at or after one event index. */
function dispatchedAskAt(
  agent: Agent,
  askCallId: string,
  since = 0,
): { readonly index: number; readonly arguments: string } | undefined {
  const events = sessionEvents(agent)
  for (let index = events.length - 1; index >= since; index -= 1) {
    const event = events[index]
    if (
      event?.type === 'tool/call' &&
      event.data.name === ASK_USER_QUESTION_TOOL &&
      String(event.data.callId) === askCallId
    ) {
      return { index, arguments: event.data.arguments }
    }
  }
  return undefined
}

/** The dispatched ask that asked one public question id, newest first. */
function dispatchedAskForQuestion(
  agent: Agent,
  questionId: string,
  since = 0,
): { readonly index: number; readonly callId: string; readonly arguments: string } | undefined {
  const events = sessionEvents(agent)
  for (let index = events.length - 1; index >= since; index -= 1) {
    const event = events[index]
    if (event?.type !== 'tool/call' || event.data.name !== ASK_USER_QUESTION_TOOL) continue
    const questions = askedQuestions(event.data.arguments)
    if (questions?.has(questionId) !== true) continue
    return { index, callId: String(event.data.callId), arguments: event.data.arguments }
  }
  return undefined
}

/**
 * Resolve a checkpoint decision's ask identifier: the dispatched call id wins,
 * otherwise the latest ask the active goal dispatched for that public question
 * id. An ask from before the goal's lifetime can never authorize a replacement.
 */
function resolveDecisionAsk(
  agent: Agent,
  goal: GoalView | undefined,
  value: string,
): { readonly callId: string; readonly arguments: string } | undefined {
  const exact = dispatchedAskAt(agent, value)
  if (exact !== undefined) return { callId: value, arguments: exact.arguments }
  if (goal === undefined) return undefined
  // An alias without a recorded creation boundary cannot prove it belongs to this goal.
  const lifetime = establishedGoalLifetimeStart(agent, goal.id)
  if (lifetime === undefined) return undefined
  const alias = dispatchedAskForQuestion(agent, value, lifetime)
  return alias === undefined ? undefined : { callId: alias.callId, arguments: alias.arguments }
}

/** One replayable acknowledgment of an answered ask after an explicit owner resume. */
interface DecisionAcknowledgment {
  readonly goalId: string
  readonly askCallId: string
  /** The full-identity keys of the questions the observed answer covered; a sibling stays held. */
  readonly questionKeys: readonly string[]
  /** The durable seq of the answer event the owner acknowledged. */
  readonly answerSeq: number
  readonly answerDigest: string
  /** The owner command whose successful resume the acknowledgment replays. */
  readonly commandId: string
  readonly at: string
}

/** The bounded per-session acknowledgment ledger. */
interface DecisionAckRecord {
  readonly version: 1
  readonly acks: DecisionAcknowledgment[]
}

const MAX_DECISION_ACKS = 8

function decisionAckPath(workspace: string, sessionId: string): string {
  return join(goalContinuityStateDirectory(workspace, sessionId), 'resume-acks.json')
}

/** Read every well-formed acknowledgment; a malformed entry is no acknowledgment. */
function readDecisionAcks(workspace: string, sessionId: string): DecisionAcknowledgment[] {
  const value = readStateRecord<DecisionAckRecord>(decisionAckPath(workspace, sessionId))
  if (value === undefined || !Array.isArray(value.acks)) return []
  const acks: DecisionAcknowledgment[] = []
  for (const raw of value.acks.slice(-MAX_DECISION_ACKS)) {
    if (!isRecord(raw)) continue
    if (
      typeof raw.goalId !== 'string' ||
      raw.goalId === '' ||
      typeof raw.askCallId !== 'string' ||
      raw.askCallId === '' ||
      typeof raw.commandId !== 'string' ||
      raw.commandId === '' ||
      typeof raw.answerDigest !== 'string' ||
      !/^[a-f0-9]{32}$/u.test(raw.answerDigest) ||
      typeof raw.answerSeq !== 'number' ||
      !Number.isSafeInteger(raw.answerSeq) ||
      !Array.isArray(raw.questionKeys) ||
      raw.questionKeys.length === 0 ||
      !raw.questionKeys.every((key) => typeof key === 'string' && /^[a-f0-9]{32}$/u.test(key))
    ) {
      continue
    }
    acks.push({
      goalId: raw.goalId,
      askCallId: raw.askCallId,
      questionKeys: [...new Set(raw.questionKeys as string[])],
      answerSeq: raw.answerSeq,
      answerDigest: raw.answerDigest,
      commandId: raw.commandId,
      at: typeof raw.at === 'string' ? raw.at : '',
    })
  }
  return acks
}

/**
 * Upsert one acknowledgment into the bounded ledger. Retirable coverage (an
 * ended goal, a superseded answer, or a later checkpoint decision) is dropped
 * before coverage that can still become outstanding; only when nothing is
 * retirable does the count bound drop the oldest entry.
 */
function writeDecisionAck(
  workspace: string,
  sessionId: string,
  ack: DecisionAcknowledgment,
  retirable?: (candidate: DecisionAcknowledgment) => boolean,
): boolean {
  const kept = readDecisionAcks(workspace, sessionId).filter(
    (existing) => existing.goalId !== ack.goalId || existing.askCallId !== ack.askCallId,
  )
  kept.push(ack)
  let bounded = kept
  if (kept.length > MAX_DECISION_ACKS) {
    const excess = kept.length - MAX_DECISION_ACKS
    // The coverage being written now is never what the trim sacrifices.
    const droppable = kept.filter(
      (candidate) => candidate !== ack && retirable?.(candidate) === true,
    )
    const dropped = new Set(droppable.slice(0, excess))
    bounded = kept.filter((candidate) => !dropped.has(candidate))
    if (bounded.length > MAX_DECISION_ACKS) bounded = bounded.slice(-MAX_DECISION_ACKS)
  }
  return writeStateRecord(decisionAckPath(workspace, sessionId), {
    version: 1,
    acks: bounded,
  } satisfies DecisionAckRecord)
}

/** Whether the owner `/goal resume` command run resumed this exact goal. */
function ownerResumeEvidence(
  agent: Agent,
  goalId: string,
  commandId: string,
  afterIndex: number,
): boolean {
  const events = sessionEvents(agent)
  let run: number | undefined
  let done: { readonly index: number; readonly kind: string } | undefined
  for (const [index, event] of events.entries()) {
    // Command events are a plugin-mergeable session vocabulary; read them
    // structurally so this build needs no new package dependency.
    const type: string = event.type
    if (type === 'command/run') {
      const data = event.data as unknown as {
        readonly commandId?: unknown
        readonly name?: unknown
        readonly args?: unknown
        readonly source?: { readonly kind?: unknown }
      }
      if (String(data.commandId) !== commandId) continue
      if (data.name !== 'goal' || data.source?.kind !== 'user') continue
      // Only the explicit `resume` subcommand is an owner resume; a missing
      // argument is not evidence of one.
      if (typeof data.args !== 'string') continue
      if (data.args.trim().split(/\s+/u)[0] !== 'resume') continue
      run = index
    } else if (type === 'command/done') {
      const data = event.data as unknown as {
        readonly commandId?: unknown
        readonly kind?: unknown
      }
      if (String(data.commandId) !== commandId) continue
      done = { index, kind: String(data.kind) }
    }
  }
  if (run === undefined || done === undefined || done.kind !== 'success') return false
  if (run <= afterIndex || done.index <= run) return false
  for (let index = run + 1; index < done.index; index += 1) {
    const event = events[index]
    if (event?.type !== 'goal/change' || event.data.operation !== 'resume') continue
    if (event.data.goal?.id !== goalId) continue
    return true
  }
  return false
}

/**
 * Every acknowledgment whose goal, ask, answer event, and successful owner
 * command still match the durable log. The workspace file only locates the
 * claim; the session log is the authority.
 */
function verifiedDecisionAcks(
  agent: Agent,
  workspace: string,
  sessionId: string,
  goalId: string,
): DecisionAcknowledgment[] {
  const lifetime = goalLifetimeStart(agent, goalId)
  return readDecisionAcks(workspace, sessionId).filter((ack) => {
    if (ack.goalId !== goalId) return false
    const ask = dispatchedAskAt(agent, ack.askCallId, lifetime)
    if (ask === undefined) return false
    const questions = askedQuestions(ask.arguments)
    if (questions === undefined) return false
    const observation = observedAnswerFor(agent, ack.askCallId)
    if (observation === undefined) return false
    if (observation.seq !== ack.answerSeq || observation.digest !== ack.answerDigest) return false
    const answered = new Set(observation.answers.map((answer) => answer.id))
    const covered = new Set(
      [...questions.keys()].filter((id) => answered.has(id)).map((id) => decisionIdentity(id)),
    )
    if (!ack.questionKeys.every((key) => covered.has(key))) return false
    return ownerResumeEvidence(agent, goalId, ack.commandId, observation.index)
  })
}

/** Whether one acknowledgment names the decision a persisted hold points at. */
function acknowledgementNamesHold(withholding: Withholding, ack: DecisionAcknowledgment): boolean {
  if (withholding.subjectKey !== undefined) {
    return (
      stateSubjectKey(ack.askCallId) === withholding.subjectKey ||
      ack.questionKeys.includes(withholding.subjectKey)
    )
  }
  if (withholding.subject === undefined) return false
  return (
    withholding.subject === ack.askCallId ||
    withholding.subject === bound(ack.askCallId, MAX_STATE_SUBJECT_CHARS)
  )
}

/** The dispatched ask call id a persisted withholding subject names, if any. */
function heldAskCallId(agent: Agent, withholding: Withholding): string | undefined {
  const key = withholding.subjectKey
  const display = withholding.subject
  if (key === undefined && display === undefined) return undefined
  const events = sessionEvents(agent)
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event?.type !== 'tool/call' || event.data.name !== ASK_USER_QUESTION_TOOL) continue
    const callId = String(event.data.callId)
    if (key !== undefined) {
      if (stateSubjectKey(callId) === key) return callId
      continue
    }
    if (display === callId || display === bound(callId, MAX_STATE_SUBJECT_CHARS)) return callId
  }
  return undefined
}

/** Whether a later authenticated checkpoint already recorded this ask's decision. */
function checkpointCoversAnswer(
  agent: Agent,
  workspace: string,
  askCallId: string,
  questionId: string,
  afterIndex: number,
): boolean {
  const events = sessionEvents(agent)
  const turns = new Map<string, number>()
  for (const event of events) {
    if (event.type === 'tool/call' && event.data.name === CHECKPOINT_TOOL) {
      turns.set(
        String(event.data.callId),
        typeof event.data.turn === 'number' ? event.data.turn : 0,
      )
    }
  }
  for (let index = afterIndex + 1; index < events.length; index += 1) {
    const event = events[index]
    if (event?.type !== 'tool/result' || event.data.message.isError === true) continue
    const callId = String(event.data.message.toolCallId)
    const turn = turns.get(callId)
    if (turn === undefined) continue
    const receipt = verifiedCheckpointReceipt(agent, workspace, callId, turn)
    if (receipt === undefined) continue
    if (
      receipt.decisions.some(
        (decision) => decision.askCallId === askCallId && decision.id === questionId,
      )
    ) {
      return true
    }
  }
  return false
}

/**
 * Whether the ledger may retire this coverage: its goal is gone, its answer was
 * superseded, or every covered question has a later authenticated checkpoint.
 */
function acknowledgementRetirable(
  agent: Agent,
  goal: GoalView | undefined,
  workspace: string,
  ack: DecisionAcknowledgment,
): boolean {
  if (goal === undefined || goal.id !== ack.goalId) return true
  const observation = observedAnswerFor(agent, ack.askCallId)
  if (observation === undefined) return true
  if (observation.seq !== ack.answerSeq || observation.digest !== ack.answerDigest) return true
  const questions = askQuestionIdsForCall(agent, ack.askCallId)
  return ack.questionKeys.every((key) => {
    const id = questions.find((questionId) => decisionIdentity(questionId) === key)
    return (
      id === undefined ||
      checkpointCoversAnswer(agent, workspace, ack.askCallId, id, observation.index)
    )
  })
}

/** The latest explicit owner resume command for this goal, at or after one event. */
function ownerResumeCommandAfter(
  agent: Agent,
  goalId: string,
  afterIndex: number,
  notBefore: number,
): string | undefined {
  for (const event of sessionEvents(agent)) {
    // Command events are a plugin-mergeable session vocabulary; read them
    // structurally so this build needs no new package dependency.
    const type: string = event.type
    if (type !== 'command/run') continue
    const data = event.data as unknown as {
      readonly commandId?: unknown
      readonly name?: unknown
      readonly args?: unknown
      readonly source?: { readonly kind?: unknown }
    }
    if (data.name !== 'goal' || data.source?.kind !== 'user') continue
    if (typeof data.args !== 'string') continue
    if (data.args.trim().split(/\s+/u)[0] !== 'resume') continue
    if ((typeof event.time === 'number' ? event.time : 0) < notBefore) continue
    const commandId = String(data.commandId)
    if (ownerResumeEvidence(agent, goalId, commandId, afterIndex)) return commandId
  }
  return undefined
}

/**
 * Rebuild one evicted acknowledgment from the session log: the persisted hold
 * names the ask, its answer is the latest one recorded, and a successful owner
 * resume of the same goal ran after the hold was written. Nothing is
 * reconstructed once the hold's answer has a later entry.
 */
function reconstructHeldAck(
  agent: Agent,
  goal: GoalView,
  withholding: Withholding,
): DecisionAcknowledgment | undefined {
  if (withholding.reason !== 'user_decision') return undefined
  if (withholding.goalId !== undefined && withholding.goalId !== goal.id) return undefined
  const askCallId = heldAskCallId(agent, withholding)
  if (askCallId === undefined) return undefined
  const ask = dispatchedAskAt(agent, askCallId)
  const questions = ask === undefined ? undefined : askedQuestions(ask.arguments)
  const observation = observedAnswerFor(agent, askCallId)
  if (ask === undefined || questions === undefined || observation === undefined) return undefined
  const lifetime = establishedGoalLifetimeStart(agent, goal.id)
  if (lifetime !== undefined && ask.index < lifetime) return undefined
  const questionKeys = [
    ...new Set(
      observation.answers
        .map((answer) => answer.id)
        .filter((id) => questions.has(id))
        .map((id) => decisionIdentity(id)),
    ),
  ]
  if (questionKeys.length === 0) return undefined
  // shortcut: the pre-command hold is proven by its wall-clock timestamp; a hold
  // without one is not reconstructed. Upgrade when the ledger keeps a durable
  // command-time pointer per hold.
  const holdAt = Date.parse(withholding.at)
  if (!Number.isFinite(holdAt)) return undefined
  const commandId = ownerResumeCommandAfter(agent, goal.id, observation.index, holdAt)
  if (commandId === undefined) return undefined
  return {
    goalId: goal.id,
    askCallId,
    questionKeys,
    answerSeq: observation.seq,
    answerDigest: observation.digest,
    commandId,
    at: new Date().toISOString(),
  }
}

/** The question's declared default: the first option marked Recommended. */
function declaredDefaultOf(question: AskQuestion): string | undefined {
  return question.options?.find((option) => /\(\s*recommended\s*\)/iu.test(option.label))?.label
}

/** Every option marked Recommended; exactly one is required for an assumption. */
function recommendedOptionsOf(question: AskQuestion): string[] {
  return (question.options ?? [])
    .map((option) => option.label)
    .filter((label) => /\(\s*recommended\s*\)/iu.test(label))
}

/** The raw question array length and unique ids, before the map collapses duplicates. */
function singleQuestionOf(
  argumentsText: string,
  questions: ReadonlyMap<string, AskQuestion> | undefined,
): AskQuestion | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(argumentsText)
  } catch {
    return undefined
  }
  if (!isRecord(raw) || !Array.isArray(raw.questions) || raw.questions.length !== 1) {
    return undefined
  }
  const entry = raw.questions[0]
  if (!isRecord(entry) || typeof entry.id !== 'string' || entry.id.trim() === '') return undefined
  const question = questions?.get(entry.id.trim())
  if (question === undefined) return undefined
  if (recommendedOptionsOf(question).length !== 1) return undefined
  return question
}

/** The answer item for one question, when the outcome carries one. */
function answerFor(outcome: AskOutcome | undefined, id: string): AskAnswerItem | undefined {
  return outcome?.kind === 'answers'
    ? outcome.answers.find((answer) => answer.id === id)
    : undefined
}

/**
 * Authenticate every decision against the session's ask and its answer or
 * pending result before the record is written.
 */
function authenticateDecisions(
  ctx: Context,
  agent: Agent,
  workspace: string,
  goal: GoalView | undefined,
  decisions: readonly CheckpointDecision[],
  config: ResolvedConfig,
): CheckpointDecision[] {
  return decisions.map((decision, index) => {
    const field = `decisions[${index}]`
    // A decision may name the public question id instead of the dispatched call
    // id; resolve it inside the active goal's lifetime and keep the call id.
    const resolved = resolveDecisionAsk(agent, goal, decision.askCallId)
    if (resolved === undefined) {
      throw new Error(
        `work_checkpoint.${field}.askCallId does not name an ask_user_question call in this session`,
      )
    }
    const askCallId = resolved.callId
    const askArguments = resolved.arguments
    const questions = askedQuestions(askArguments)
    if (questions === undefined) {
      throw new Error(`work_checkpoint.${field}.askCallId names an unreadable question call`)
    }
    const question = questions.get(decision.id)
    if (question === undefined) {
      throw new Error(
        `work_checkpoint.${field}.id "${decision.id}" is unrelated to ask call "${askCallId}"`,
      )
    }
    const outcome = askOutcomeFor(agent, askCallId)
    if (decision.kind === 'answered') {
      const answer = answerFor(outcome, decision.id)
      if (answer === undefined) {
        throw new Error(
          `work_checkpoint.${field} claims an answer that ask call "${askCallId}" did not return or receive`,
        )
      }
      // A skipped item records no choice; it must not be written as an answer
      // and can never release a bottleneck.
      if (answer.selected.length === 0 && (answer.custom ?? '').trim() === '') {
        throw new Error(`work_checkpoint.${field} claims an answer for a skipped question`)
      }
      const offered = question.options?.map((option) => option.label) ?? []
      const option =
        decision.option === undefined ? undefined : canonicalOption(offered, decision.option)
      if (option !== undefined) {
        if (!answer.selected.includes(option)) {
          throw new Error(`work_checkpoint.${field}.option contradicts the actual answer`)
        }
      } else if (decision.option !== undefined) {
        throw new Error(`work_checkpoint.${field}.option is not an offered option`)
      }
      const actualSelected = [...answer.selected].sort()
      if (decision.selected !== undefined) {
        const recorded = decision.selected.map((value) => canonicalOption(offered, value))
        if (recorded.some((value) => value === undefined)) {
          throw new Error(`work_checkpoint.${field}.selected is not an offered option`)
        }
        if (JSON.stringify(actualSelected) !== JSON.stringify([...recorded].sort())) {
          throw new Error(`work_checkpoint.${field}.selected contradicts the actual answer`)
        }
      } else if (actualSelected.length > 1) {
        throw new Error(
          `work_checkpoint.${field} omits part of the actual multi-selection; record every selected option`,
        )
      } else if (actualSelected.length === 1 && decision.option === undefined) {
        throw new Error(`work_checkpoint.${field} omits the actual selected option`)
      }
      const actualCustom = (answer.custom ?? '').trim()
      if (actualCustom !== '') {
        if ((decision.answer ?? '').trim() !== actualCustom) {
          throw new Error(
            `work_checkpoint.${field}.answer omits or contradicts the actual custom answer`,
          )
        }
      } else if (decision.answer !== undefined) {
        throw new Error(`work_checkpoint.${field}.answer contradicts the actual custom answer`)
      }
      return {
        ...decision,
        askCallId,
        ...(option === undefined ? {} : { option }),
        ...(decision.selected === undefined ? {} : { selected: actualSelected }),
      }
    }

    // An assumption is only the declared reversible operational default of a
    // still-pending ask, authenticated by the question review's classification.
    if (
      !config.defaultOnPending ||
      !config.checkpoint.enabled ||
      !config.blockReview.enabled ||
      !config.blockReview.reviewQuestions
    ) {
      throw new Error(
        `work_checkpoint.${field} is assumed but the effective defaultOnPending policy is disabled`,
      )
    }
    if (outcome?.kind !== 'pending') {
      throw new Error(
        `work_checkpoint.${field} is assumed but ask call "${askCallId}" is not still pending`,
      )
    }
    // Exactly one raw question with exactly one recommended option can be assumed.
    const single = singleQuestionOf(askArguments, questions)
    if (single === undefined || single.id !== decision.id) {
      throw new Error(
        `work_checkpoint.${field} is assumed for an ambiguous ask; one question with one (Recommended) default is required`,
      )
    }
    const declared = declaredDefaultOf(single)
    if (declared === undefined) {
      throw new Error(
        `work_checkpoint.${field} is assumed but the question declares no (Recommended) default`,
      )
    }
    if (decision.option === undefined || decision.option !== declared) {
      throw new Error(`work_checkpoint.${field}.option must be the declared default "${declared}"`)
    }
    if (goal === undefined) {
      throw new Error(`work_checkpoint.${field} is assumed outside an active goal`)
    }
    const review = readQuestionReview(workspace, goal.id, askCallId)
    const classification = review?.classification
    if (review === undefined) {
      throw new Error(
        `work_checkpoint.${field} is assumed but its persisted question review is missing`,
      )
    }
    // The review must have classified the exact question that was dispatched.
    let dispatchedDigest: string
    try {
      dispatchedDigest = decisionDigestOf(JSON.parse(askArguments))
    } catch {
      throw new Error(`work_checkpoint.${field} names an unreadable question call`)
    }
    if (
      classification?.kind !== 'operational' ||
      classification.reversible !== true ||
      classification.default !== declared ||
      review.decisionDigest !== dispatchedDigest
    ) {
      throw new Error(
        `work_checkpoint.${field} is assumed but the question review did not authenticate this exact reversible operational default`,
      )
    }
    const resource = classification.resource
    if (!assumptionResourceAdmissible(classification, config.assumptionPolicy)) {
      throw new Error(
        `work_checkpoint.${field} is assumed but resource "${resource}" is not admissible under assumptionPolicy "${config.assumptionPolicy}"`,
      )
    }
    // Revalidate the full eligibility (review trust, epoch, and grant sources)
    // at write time, not only when the host first recorded the assumption.
    const eligible = reviewAssumptionEligibility(
      ctx,
      goal,
      workspace,
      workspaceFor(ctx, agent),
      review,
      config.assumptionPolicy,
    )
    if (eligible === undefined) {
      throw new Error(
        `work_checkpoint.${field} is assumed but the question review is no longer authenticated for this goal, epoch, and grant`,
      )
    }
    const trusted = trustedAssumptionFor(ctx, goal, askCallId, declared, workspace)
    if (
      trusted === undefined ||
      trusted.decisionId !== decision.id ||
      trusted.questionDigest !== dispatchedDigest ||
      classificationFingerprint(trusted.classification) !==
        classificationFingerprint(classification)
    ) {
      throw new Error(
        `work_checkpoint.${field} is assumed but no matching trusted host assumption exists for ask call "${askCallId}"; only the host confirmation releases the default`,
      )
    }
    return { ...decision, askCallId, option: declared }
  })
}

/** A fixed-length identity for a complete decision label, stored beside its display text. */
function decisionIdentity(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32)
}

/** The bounded, redacted decisions the checkpoint record stores. */
function storedDecisions(
  decisions: readonly CheckpointDecision[],
  workspace: string,
): CheckpointDecision[] {
  return decisions.map((decision) => ({
    id: storedText(decision.id, workspace, MAX_CHECKPOINT_PATH_CHARS),
    askCallId: storedText(decision.askCallId, workspace, MAX_CHECKPOINT_PATH_CHARS),
    kind: decision.kind,
    ...(decision.option === undefined
      ? {}
      : { option: storedText(decision.option, workspace, MAX_CHECKPOINT_ITEM_CHARS) }),
    ...(decision.answer === undefined
      ? {}
      : { answer: storedText(decision.answer, workspace, MAX_CHECKPOINT_ITEM_CHARS) }),
    ...(decision.selected === undefined
      ? {}
      : { selected: storedList(decision.selected, workspace, MAX_CHECKPOINT_ITEM_CHARS) }),
    ...(decision.reversible === undefined ? {} : { reversible: decision.reversible }),
    at: decision.at,
  }))
}

/** The actual answer form of one late reply, or undefined when it carries none. */
function decisionForAnswer(askCallId: string, answer: AskAnswerItem): CheckpointDecision {
  const selected = [...answer.selected]
  return {
    id: answer.id,
    askCallId,
    kind: 'answered',
    ...(selected.length === 0 ? {} : { selected }),
    ...(answer.custom === undefined || answer.custom.trim() === ''
      ? {}
      : { answer: answer.custom }),
    at: new Date().toISOString(),
  }
}

/** Every durable assumption record for this session, newest file order irrelevant. */
function assumptionRecords(workspace: string, sessionId: string): AssumptionRecord[] {
  const directory = assumptionsDirectory(workspace, sessionId)
  let names: string[]
  try {
    names = readdirSync(directory)
  } catch {
    return []
  }
  const records: AssumptionRecord[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const value = readStateRecord<AssumptionRecord>(join(directory, name))
    if (
      value === undefined ||
      value.askCallId === undefined ||
      typeof value.askCallId !== 'string' ||
      typeof value.decisionId !== 'string' ||
      typeof value.questionDigest !== 'string' ||
      typeof value.assumedOption !== 'string' ||
      typeof value.policyBasis !== 'string' ||
      typeof value.goalId !== 'string' ||
      !isRecord(value.epoch) ||
      typeof value.epoch.goalId !== 'string' ||
      typeof value.epoch.objectiveDigest !== 'string' ||
      typeof value.epoch.materialCounter !== 'number'
    ) {
      continue
    }
    const classification = storedQuestionClassification(value.classification)
    if (classification?.kind !== 'operational') continue
    records.push({ ...value, classification })
  }
  return records
}

/** The canonical digest of one dispatched ask, or undefined when unreadable. */
function dispatchedQuestionDigest(agent: Agent, askCallId: string): string | undefined {
  for (const event of sessionEvents(agent)) {
    if (
      event.type === 'tool/call' &&
      event.data.name === ASK_USER_QUESTION_TOOL &&
      String(event.data.callId) === askCallId
    ) {
      try {
        return decisionDigestOf(JSON.parse(event.data.arguments))
      } catch {
        return undefined
      }
    }
  }
  return undefined
}

/**
 * The host merges the authenticated assumptions and late answers the model left
 * out, so the persisted checkpoint is the authority for the supervisor and the
 * close gate. A model-supplied entry for the same ask wins. Every merged
 * assumption is revalidated against its review, epoch, grant, and still-pending
 * ask at write time; a late answer is discovered from the session and its
 * durable record even when in-process trust is gone.
 */
function hostDecisionMerges(
  ctx: Context,
  agent: Agent,
  goal: GoalView,
  supplied: readonly CheckpointDecision[],
  reviewWorkspace: string,
  config: ResolvedConfig,
): CheckpointDecision[] {
  const merged: CheckpointDecision[] = []
  const covered = new Set(supplied.map((decision) => decision.askCallId))
  const evidenceWorkspace = workspaceFor(ctx, agent)
  for (const record of assumptionRecords(reviewWorkspace, agent.session.id)) {
    if (record.goalId !== goal.id || covered.has(record.askCallId)) continue
    const outcome = askOutcomeFor(agent, record.askCallId)
    if (outcome?.kind === 'pending') {
      // A live policy switch disables reuse of an already-confirmed default.
      if (!config.defaultOnPending) continue
      const trusted = trustedAssumptionFor(
        ctx,
        goal,
        record.askCallId,
        record.assumedOption,
        reviewWorkspace,
      )
      if (trusted === undefined) continue
      // The editable file only locates the ask: the trusted identity and digest
      // decide the decision id, option, and question, never the file's fields.
      if (
        trusted.decisionId !== record.decisionId ||
        trusted.questionDigest !== record.questionDigest ||
        trusted.option !== record.assumedOption
      ) {
        continue
      }
      if (dispatchedQuestionDigest(agent, record.askCallId) !== trusted.questionDigest) continue
      const review = readQuestionReview(reviewWorkspace, goal.id, record.askCallId)
      if (review === undefined) continue
      const eligible = reviewAssumptionEligibility(
        ctx,
        goal,
        reviewWorkspace,
        evidenceWorkspace,
        review,
        config.assumptionPolicy,
      )
      if (eligible === undefined || eligible.classification.default !== trusted.option) continue
      merged.push({
        id: trusted.decisionId,
        askCallId: trusted.askCallId,
        kind: 'assumed',
        option: trusted.option,
        reversible: true,
        at: new Date().toISOString(),
      })
      covered.add(record.askCallId)
      continue
    }
    if (outcome?.kind !== 'answers') continue
    // The answer was already amended when the record was superseded; merging it
    // again would replay its route correction on every later checkpoint.
    if (record.supersededBy !== undefined) continue
    const answer = outcome.answers.find((item) => item.id === record.decisionId)
    if (answer === undefined) continue
    merged.push(decisionForAnswer(record.askCallId, answer))
    covered.add(record.askCallId)
  }
  return merged
}

/** The write-time digest the verifier binds to the persisted record. */
function checkpointDigestOf(
  checkpointId: string,
  revision: number,
  decisions: readonly CheckpointDecision[],
  age?: { readonly bottleneckAge: number; readonly bottleneckChanged?: boolean },
  epoch?: GoalEpoch,
  next?: string,
  decisionKeys?: readonly { readonly id: string; readonly askCallId: string }[],
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        checkpointId,
        revision,
        decisions,
        ...(age === undefined
          ? {}
          : {
              bottleneckAge: age.bottleneckAge,
              ...(age.bottleneckChanged === undefined
                ? {}
                : { bottleneckChanged: age.bottleneckChanged }),
            }),
        ...(epoch === undefined ? {} : { epoch }),
        ...(next === undefined ? {} : { next }),
        ...(decisionKeys === undefined ? {} : { decisionKeys }),
      }),
    )
    .digest('hex')
}

/** Question ids of one dispatched ask in the session log. */
function askQuestionIdsForCall(agent: Agent, callId: string): readonly string[] {
  for (const event of sessionEvents(agent)) {
    if (
      event.type === 'tool/call' &&
      event.data.name === ASK_USER_QUESTION_TOOL &&
      String(event.data.callId) === callId
    ) {
      return askQuestionIds(event.data.arguments) ?? []
    }
  }
  return []
}

/** Register the checkpoint tool; a host without a tool registry keeps running. */
function installCheckpointTool(
  ctx: Context,
  stateFor: (agent: Agent) => AgentState,
  config: ResolvedConfig,
  effectiveDefaultOnPending: () => boolean,
): boolean {
  const tools = optionalService<ToolRegistrar>(ctx, 'tools')
  if (tools === undefined || typeof tools.register !== 'function') return false
  tools.register({
    name: CHECKPOINT_TOOL,
    description:
      'Record the work checkpoint decision at a substantial pause: outcome done or continue, verified facts, the lane plan (id, owner, scope, mode, state, blockedBy), the current bottleneck with its remedy action (required for continue), and the next action. Mark done only when the whole objective is achieved; a pause with remaining work is continue. At most one runnable lane may be owned by lead; a plan-bound lane id is <change>#<n>, an ad-hoc lane id is a short name. The turn-close gate requires one successful call per substantial turn and refuses a close whose runnable non-lead lane has no matching tagged worker, whose remedy is not executed, or whose bottleneck is aged. Removed fields (parallel, serialReason, remaining, speedup) are rejected.',
    parameters: {
      type: 'object',
      properties: {
        outcome: {
          type: 'string',
          enum: ['done', 'continue'],
          description:
            'Whether the objective is achieved or work continues. Use continue while any planned work remains: done stops automatic continuation.',
        },
        verified: {
          type: 'array',
          items: { type: 'string' },
          description: 'Verified facts for this checkpoint.',
        },
        lanes: {
          type: 'array',
          description:
            'The current work as lanes with owners, scopes, modes, and states; required when outcome is continue. A runnable non-lead lane that does not share a resource needs one tagged worker start.',
          items: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                description:
                  'Lane id, unique in this plan: <change>#<n> for a tasks.md heading, or a short ad-hoc name.',
              },
              owner: { type: 'string', description: 'The agent responsible for this lane.' },
              scope: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'Owned paths, or a resource: entry for a single shared resource; at least one entry.',
              },
              mode: {
                type: 'string',
                enum: ['read', 'write'],
                description:
                  'read shares the lead root; write (default) needs its own sibling worktree root. A plan-bound lane inherits the heading mode when omitted.',
              },
              state: { type: 'string', enum: ['running', 'blocked', 'done'] },
              blockedBy: {
                type: 'array',
                items: { type: 'string' },
                description: 'Lane ids that must be done before this lane is runnable.',
              },
            },
            required: ['id', 'owner', 'scope', 'state'],
            additionalProperties: false,
          },
        },
        bottleneck: {
          type: 'object',
          description:
            'The current bottleneck and the action that removes it; required when outcome is continue.',
          properties: {
            id: { type: 'string' },
            owner: { type: 'string' },
            action: {
              type: 'string',
              enum: ['worker_start', 'lead_action', 'user_decision'],
              description:
                'The remedy the plugin verifies before the close: a worker start whose arguments carry the checkpoint id and the bottleneck id, a successful edit or write at a target (lead-owned bottlenecks only while a worker tool is visible), or a question to the user.',
            },
            blockingLanes: { type: 'array', items: { type: 'string' } },
            targets: {
              type: 'array',
              items: { type: 'string' },
              description:
                'File or directory targets a lead_action remedy must edit; required for lead_action.',
            },
          },
          required: ['id', 'owner', 'action'],
          additionalProperties: false,
        },
        decisions: {
          type: 'array',
          description:
            'Authenticated decision outcomes: answered (selected option, custom text, or multi-selection) or assumed (the declared reversible operational default of a still-pending ask).',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'The question id.' },
              askCallId: {
                type: 'string',
                description:
                  'The dispatched ask_user_question call id, or the public question id that call asked (resolved to the call).',
              },
              kind: { type: 'string', enum: ['answered', 'assumed'] },
              option: { type: 'string', description: 'The selected or declared default option.' },
              answer: { type: 'string', description: 'The custom answer text.' },
              selected: {
                type: 'array',
                items: { type: 'string' },
                description: 'The multi-selection labels.',
              },
              reversible: { type: 'boolean' },
            },
            required: ['id', 'askCallId', 'kind'],
            additionalProperties: false,
          },
        },
        next: { type: 'string', description: 'The immediate next action.' },
      },
      required: ['outcome', 'next'],
      additionalProperties: false,
    },
    output: {
      schema: CHECKPOINT_OUTPUT_SCHEMA,
      render: (_args, value) => {
        const text = isRecord(value) && typeof value.text === 'string' ? value.text : ''
        return [{ type: 'text' as const, text }]
      },
    },
    execute: async (args, exec) => {
      const agent = exec.agent
      if (agent === undefined) throw new Error('work_checkpoint requires a calling agent')
      const workspace = stateWorkspaceFor(ctx, agent)
      const input = parseCheckpointInput(args)
      const goal = readCurrentGoal(ctx, agent)
      // A pending ask whose trust was not written by the result hook (a restored
      // or replayed turn) is confirmed here, before the merge and the digest.
      if (goal !== undefined && goal.phase === 'active') {
        const lifetime = goalLifetimeStart(agent, goal.id)
        for (const askCallId of pendingAskCalls(agent)) {
          if (askCallEventIndex(agent, askCallId) < lifetime) continue
          recordPendingAssumption(
            ctx,
            agent,
            config,
            goal,
            askCallId,
            workspace,
            effectiveDefaultOnPending(),
          )
        }
      }
      const supplied = authenticateDecisions(ctx, agent, workspace, goal, input.decisions, config)
      const merged =
        goal === undefined ? [] : hostDecisionMerges(ctx, agent, goal, supplied, workspace, config)
      const authenticated = [...supplied, ...merged]
      // The merged set is bounded and unique before it reaches the digest or record.
      if (authenticated.length > MAX_CHECKPOINT_ITEMS) {
        throw new Error(
          `work_checkpoint.decisions must list at most ${MAX_CHECKPOINT_ITEMS} items after the host merge`,
        )
      }
      const decisionIds = new Set<string>()
      for (const decision of authenticated) {
        if (decisionIds.has(decision.id)) {
          throw new Error(
            `work_checkpoint.decisions has a duplicate id "${decision.id}" after the host merge`,
          )
        }
        decisionIds.add(decision.id)
      }
      const assumedDecisions = authenticated.filter((item) => item.kind === 'assumed')
      if (assumedDecisions.length > 0 && goal === undefined) {
        throw new Error(
          'work_checkpoint carries an assumed decision without a goal epoch; only an active goal authorizes an assumption',
        )
      }
      const epoch =
        assumedDecisions.length > 0 && goal !== undefined
          ? currentEpoch(ctx, goal, workspace)
          : undefined
      const declared = input.bottleneck
      // The close gate re-checks this on every close; refusing the call here
      // gives the field diagnostic before a record exists.
      if (
        input.outcome === 'continue' &&
        declared?.action === 'lead_action' &&
        declared.owner !== 'lead' &&
        workerToolVisible(ctx, agent)
      ) {
        throw new Error(
          'work_checkpoint.bottleneck.action "lead_action" is refused when bottleneck.owner is not "lead"; use "worker_start" or "user_decision" instead',
        )
      }
      const turn = openTurnNumber(agent)
      if (turn === undefined) throw new Error('work_checkpoint: no open turn to record')
      const state = stateFor(agent)
      beginStepTurn(state, turn)
      state.checkpointStep = state.steps
      const id = checkpointIdFor(agent.session.id, turn)
      const path = checkpointPathFor(workspace, agent.session.id, turn)
      const display = displayCheckpointPath(workspace, path)
      // A plan-bound lane inherits its heading's mode; an explicit mismatch is
      // refused before anything is recorded.
      const unresolvedUserDecision =
        input.outcome === 'continue' &&
        input.bottleneck?.action === 'user_decision' &&
        !authenticated.some(
          (item) =>
            (item.id === input.bottleneck?.id || item.askCallId === input.bottleneck?.id) &&
            (item.kind === 'answered' || (item.kind === 'assumed' && item.reversible === true)),
        )
      const blockedLanes = new Set(
        unresolvedUserDecision
          ? (input.bottleneck?.blockingLanes ?? []).filter((id) =>
              input.lanes.some((lane) => lane.id === id && lane.state === 'running'),
            )
          : [],
      )
      const lanes = resolveLaneModes(
        input.lanes.map((lane) =>
          blockedLanes.has(lane.id) ? { ...lane, state: 'blocked' as const } : lane,
        ),
        workspace,
      )
      // The one-lead invariant holds while the plan is recorded, independent of
      // whether a worker tool is visible: worker visibility only decides whether
      // the close requests tagged starts.
      if (input.outcome === 'continue') {
        const leadIssue = oneLeadIssue(lanes)
        if (leadIssue !== undefined) {
          throw new Error(
            `work_checkpoint: ${leadIssue} No checkpoint was recorded; amend the lanes and retry.`,
          )
        }
      }
      const storedPlan = storedLanes(lanes, workspace)
      assertStoredIdsUnique(storedPlan)
      const remaining = derivedRemaining(storedPlan)
      const parallelComputed = computesParallel(lanes, workspace)
      // The record for this turn holds the previous checkpoint while it exists,
      // so a periodic checkpoint inside one turn counts toward the age too.
      const previous = checkpointRecords(workspace, agent.session.id, turn, 1)[0]
      const bottleneckAge = bottleneckAgeOf(
        previous,
        input.bottleneck,
        storedPlan,
        workspace,
        blockedLanes,
      )
      const revision = (typeof previous?.revision === 'number' ? previous.revision : 0) + 1
      state.checkpointRevision = revision
      const decisionRecord = storedDecisions(authenticated, workspace)
      const decisionKeys = authenticated.map((decision) => ({
        id: decisionIdentity(decision.id),
        askCallId: decisionIdentity(decision.askCallId),
      }))
      // A contradictory late answer becomes the persisted next route; the
      // assumption's restored fixture must not be repeated. The route correction
      // applies only while the assumption has not already been superseded.
      const priorAnswers = new Map<string, AssumptionRecord>()
      let correctedNext: string | undefined
      for (const item of authenticated) {
        if (item.kind !== 'answered') continue
        const prior = readAssumptionRecord(workspace, agent.session.id, item.askCallId)
        if (prior === undefined) continue
        priorAnswers.set(item.askCallId, prior)
        if (prior.supersededBy !== undefined) continue
        const chosen = item.option ?? item.answer ?? (item.selected ?? []).join(', ')
        if (
          chosen.trim() !== '' &&
          normalizedOption(chosen) !== normalizedOption(prior.assumedOption)
        ) {
          correctedNext = `Apply the user's late answer "${bound(chosen, 120)}"; do not repeat "${bound(prior.assumedOption, 120)}".`
        }
      }
      const nextText = correctedNext ?? input.next
      // The stored route and identity keys are part of the receipt digest, so a
      // route-only or key-only edit cannot keep the original digest valid.
      const storedNext = storedText(nextText, workspace, MAX_CHECKPOINT_NEXT_CHARS)
      const digest = checkpointDigestOf(
        id,
        revision,
        decisionRecord,
        bottleneckAge.age === 0
          ? undefined
          : {
              bottleneckAge: bottleneckAge.age,
              bottleneckChanged: bottleneckAge.changed,
            },
        epoch,
        storedNext,
        decisionKeys,
      )
      const callId = String(exec.callId)
      const previousStates = previous === undefined ? undefined : recordLaneStates(previous)
      const previousAges = previous === undefined ? undefined : recordLaneAges(previous)
      // A lane's unchanged count persists in the record, so a periodic checkpoint
      // inside one turn advances it instead of losing it to the turn file.
      const laneAges = storedPlan.map((lane) => ({
        id: lane.id,
        checkpoints:
          previousStates?.get(lane.id) === lane.state ? (previousAges?.get(lane.id) ?? 0) + 1 : 1,
      }))
      // Reuse the same record path for a repeated call in the turn; a legacy v1
      // record stays readable but is never a satisfied plan.
      const written = await writeRecord(path, {
        version: 2,
        checkpoint: id,
        callId,
        digest,
        revision,
        turn,
        outcome: input.outcome,
        verified: storedList(input.verified, workspace),
        lanes: storedPlan,
        // The fingerprint is computed from the validated values before the
        // record redacts or bounds them, so a dispatch guard sees the same
        // identity at start and close time.
        laneFingerprints: lanes.map((lane) => ({
          idDigest: laneIdDigest(lane.id),
          fingerprint: laneFingerprint(lane),
        })),
        laneAges,
        decisions: decisionRecord,
        ...(epoch === undefined ? {} : { epoch }),
        // Hashes of the complete identities, so a clipped display id still
        // settles the exact decision it authenticates.
        decisionKeys: authenticated.map((decision) => ({
          id: decisionIdentity(decision.id),
          askCallId: decisionIdentity(decision.askCallId),
        })),
        ...(input.bottleneck === undefined
          ? {}
          : {
              bottleneck: storedBottleneck(input.bottleneck, workspace),
              bottleneckKey: bottleneckKeyOf(input.bottleneck),
            }),
        derivedRemaining: remaining,
        parallelComputed,
        ...(bottleneckAge.age === 0
          ? {}
          : { bottleneckAge: bottleneckAge.age, bottleneckChanged: bottleneckAge.changed }),
        next: storedNext,
        time: new Date().toISOString(),
        // The persisted copy is bounded and redacted like every decision field;
        // the record path already hashed the original id.
        session: storedText(agent.session.id, workspace),
      })
      if (!written && authenticated.length > 0) {
        // A decision is authenticated only by a persisted receipt; an unwritten
        // amendment must fail the tool call so the close gate cannot count it.
        throw new Error(
          `work_checkpoint ${id} could not write its local record at ${display}; no decision was recorded, retry the checkpoint`,
        )
      }
      const bottleneck =
        input.bottleneck === undefined
          ? 'none'
          : `${storedText(input.bottleneck.id, workspace, MAX_CHECKPOINT_PATH_CHARS)} (${input.bottleneck.action})`
      const decision = `${input.outcome}; ${storedPlan.length} lanes, ${remaining.length} remaining; ${parallelComputed ? 'parallel' : 'serial'}; bottleneck: ${bottleneck}; decisions: ${decisionRecord.length}; next: ${storedText(nextText, workspace, MAX_CHECKPOINT_NEXT_CHARS)}${blockedLanes.size === 0 ? '' : `; marked blocked: ${[...blockedLanes].join(', ')}`}`
      const identity = written
        ? `Decision digest ${digest}; call ${callId}.`
        : 'No decision digest: the record did not land.'
      const text = written
        ? `${identity} Work checkpoint ${id} recorded at ${display}. ${decision}`
        : `Work checkpoint ${id} could not write its local record at ${display}; the close gate still counts this checkpoint. ${decision} ${identity}`
      if (written && goal !== undefined) {
        const covered = new Map<string, Set<string>>()
        for (const decisionItem of authenticated) {
          const ids = covered.get(decisionItem.askCallId) ?? new Set<string>()
          ids.add(decisionItem.id)
          covered.set(decisionItem.askCallId, ids)
        }
        for (const [askCallId, ids] of covered) {
          const asked = askQuestionIdsForCall(agent, askCallId)
          const answerable = authenticated.some(
            (item) => item.askCallId === askCallId && item.kind === 'assumed',
          )
          // Amendments accumulate by question id; the reservation settles once.
          settleDecisionGuardOutcome(workspace, goal.id, askCallId, [...ids], asked, answerable)
        }
      }
      const assumed = assumedDecisions
      if (written && assumed.length > 0) {
        const names = assumed
          .map(
            (item) =>
              `"${bound(item.option ?? 'the declared default', 80)}" for ${bound(item.id, 80)} (ask ${bound(item.askCallId, 80)})`,
          )
          .join('; ')
        for (const item of assumed) {
          appendStatus(
            workspace,
            agent.session.id,
            'assumption',
            `assumed ${bound(item.option ?? 'the declared default', 80)} for ${bound(item.id, 80)} (ask ${bound(item.askCallId, 80)})`,
          )
        }
        deliverNotice(
          agent,
          `Goal continuity assumed ${names}. The checkpoint authenticated the declared reversible operational default.`,
          'goal-continuity: assumed decision',
        )
      }
      // A late answer supersedes the assumption it answers; a contradictory one
      // changes the next round's route instead of repeating the restored action.
      if (written) {
        for (const item of authenticated) {
          if (item.kind !== 'answered') continue
          const prior = priorAnswers.get(item.askCallId)
          supersedeAssumption(ctx, workspace, agent.session.id, item.askCallId, {
            ...(item.option === undefined ? {} : { option: item.option }),
            ...(item.answer === undefined ? {} : { answer: item.answer }),
            ...(item.selected === undefined ? {} : { selected: item.selected }),
          })
          if (prior === undefined) continue
          const chosen = item.option ?? item.answer ?? (item.selected ?? []).join(', ')
          const contradiction =
            chosen.trim() !== '' &&
            normalizedOption(chosen) !== normalizedOption(prior.assumedOption)
          appendStatus(
            workspace,
            agent.session.id,
            'assumption',
            `superseded by the late answer${contradiction ? ` "${bound(chosen, 80)}"` : ''} (ask ${bound(item.askCallId, 60)})`,
          )
          if (contradiction) {
            deliverNotice(
              agent,
              `Goal continuity: the late answer "${bound(chosen, 120)}" supersedes the assumption "${bound(prior.assumedOption, 120)}" for question ${bound(item.id, 60)}. Apply the selected choice as a new action next; do not repeat the already-restored step.`,
              'goal-continuity: late answer changed the route',
            )
          }
        }
      }
      const output: CheckpointOutput = { text: bound(text, MAX_CHECKPOINT_SUMMARY_CHARS) }
      return output
    },
  })
  return true
}

/** The lane target one tagged worker start names, resolved before dispatch. */
function laneStartOf(
  ctx: Context,
  agent: Agent,
  args: Readonly<Record<string, unknown>>,
): PendingLaneStart | undefined {
  const tags = startTagsOf(args)
  if (tags.length !== 1) return undefined
  const tag = tags[0] as LaneStartTag
  const workspace = workspaceFor(ctx, agent)
  const recordRoot = stateWorkspaceFor(ctx, agent)
  // The installed subagent tool forwards only cwd; workdir is a shell field.
  const cwd = typeof args.cwd === 'string' ? args.cwd : undefined
  if (tag.kind === 'plan') {
    const change = tag.change ?? ''
    const heading = planHeadings(workspace, change)?.find((entry) => entry.n === tag.n)
    if (heading === undefined) return undefined
    return {
      callId: '',
      tag,
      laneKey: `${change}#${String(tag.n)}`,
      fingerprint: planHeadingFingerprint(change, heading),
      mode: heading.mode,
      ...(cwd === undefined ? {} : { cwd }),
    }
  }
  // An ad-hoc lane already exists in the checkpoint record the lead wrote. The
  // initial tag must name this exact record; a later checkpoint retains the
  // assignment by its live handle and unchanged fingerprint, not by this tag.
  if (tag.laneId === undefined || PLAN_LANE_ID.test(tag.laneId)) return undefined
  const turn = openTurnNumber(agent)
  const record =
    turn === undefined
      ? checkpointRecords(recordRoot, agent.session.id, Number.MAX_SAFE_INTEGER, 1)[0]
      : readJsonRecord(checkpointPathFor(recordRoot, agent.session.id, turn))
  if (record === undefined || record.checkpoint !== tag.checkpointId) return undefined
  const lanes = record.lanes
  if (!Array.isArray(lanes)) return undefined
  const fingerprints = new Map<string, string>()
  if (Array.isArray(record.laneFingerprints)) {
    for (const entry of record.laneFingerprints) {
      if (!isRecord(entry) || typeof entry.fingerprint !== 'string') continue
      const digestId =
        typeof entry.idDigest === 'string'
          ? entry.idDigest
          : typeof entry.id === 'string'
            ? laneIdDigest(entry.id)
            : undefined
      if (digestId !== undefined) fingerprints.set(digestId, entry.fingerprint)
    }
  }
  for (const raw of lanes) {
    if (!isRecord(raw)) continue
    if (raw.id !== tag.laneId && raw.idDigest !== laneIdDigest(tag.laneId)) continue
    if (typeof raw.owner !== 'string' || typeof raw.id !== 'string') return undefined
    const scope = Array.isArray(raw.scope)
      ? raw.scope.filter((entry): entry is string => typeof entry === 'string')
      : []
    const blockedBy = Array.isArray(raw.blockedBy)
      ? raw.blockedBy.filter((entry): entry is string => typeof entry === 'string')
      : []
    const mode: 'read' | 'write' = raw.mode === 'read' ? 'read' : 'write'
    const lane: LanePlan = {
      id: raw.id,
      owner: raw.owner,
      scope,
      state: 'running',
      blockedBy,
      mode,
    }
    const fingerprint = fingerprints.get(laneIdDigest(tag.laneId ?? lane.id))
    if (fingerprint === undefined) return undefined
    return {
      callId: '',
      tag,
      laneKey: tag.laneId ?? lane.id,
      fingerprint,
      mode,
      scope: [...lane.scope],
      ...(cwd === undefined ? {} : { cwd }),
    }
  }
  return undefined
}

/** Read one JSON object without a version gate, or undefined when unreadable. */
function readJsonRecord(path: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return isRecord(value) ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * Bind each delegating parent's scoped `subagent/start`/`subagent/end` events to
 * the lane assignment state: a start binds the pending tagged call to the child
 * handle, an exit removes the assignment and releases the root reservation.
 */
/** Roots a permitted cold resume reacquired, consumed by its scoped start. */
const pendingLaneResumes = new Map<
  string,
  {
    readonly callId: string
    readonly session: string
    readonly store?: string
    readonly root: string
  }
>()

function installLaneLifecycle(ctx: Context, stateFor: (agent: Agent) => AgentState): void {
  const bound = new WeakSet<Agent>()
  const bind = (agent: Agent): void => {
    if (bound.has(agent)) return
    const scoped = (
      agent as unknown as {
        ctx?: { on?: (name: string, listener: (info: never) => unknown) => unknown }
      }
    ).ctx
    if (scoped?.on === undefined) return
    bound.add(agent)
    const session = (): string => String(agent.session.id)
    const workspace = (): string => stateWorkspaceFor(ctx, agent)
    const tokensOf = (text: string): Set<string> =>
      new Set(text.split(/[^A-Za-z0-9_-]+/u).filter((token) => token !== ''))
    const assignmentOf = (pending: PendingLaneStart, handle: string) => ({
      laneKey: pending.laneKey,
      fingerprint: pending.fingerprint,
      handle,
      callId: pending.callId,
      mode: pending.mode,
      ...(pending.scope === undefined ? {} : { scope: pending.scope }),
      ...(pending.root === undefined ? {} : { root: pending.root }),
    })
    const releasePending = (state: AgentState, pending: PendingLaneStart): void => {
      state.pendingLaneStarts.delete(pending.callId)
      state.laneStartResults.delete(pending.callId)
      state.laneStartReceipts.delete(pending.callId)
      if (pending.root !== undefined) {
        void releaseLaneRoot(workspace(), pending.callId, session()).catch(() => undefined)
      }
    }
    const completeLaneStart = (
      state: AgentState,
      pending: PendingLaneStart,
      handle: string,
    ): void => {
      state.pendingLaneStarts.delete(pending.callId)
      state.laneStartResults.delete(pending.callId)
      state.laneStartReceipts.delete(pending.callId)
      state.observedLaneChildren.delete(handle)
      state.laneRootChildren.set(handle, {
        callId: pending.callId,
        session: session(),
        ...(pending.store === undefined ? {} : { store: pending.store }),
        ...(pending.root === undefined ? {} : { root: pending.root }),
      })
      state.laneAssignments.set(pending.laneKey, assignmentOf(pending, handle))
      if (pending.mode === 'write') {
        void markLaneRootLive(workspace(), pending.callId, handle, session(), pending.store).catch(
          () => undefined,
        )
      }
    }
    const directParent = (info: unknown): string => {
      const parent = (info as { parentSessionId?: unknown }).parentSessionId
      return typeof parent === 'string' && parent !== '' ? parent : session()
    }
    const joinExact = (
      state: AgentState,
      pending: PendingLaneStart,
      text: string | undefined,
      child: { readonly runId: string },
      handle: string,
    ): boolean => {
      if (text === undefined) return false
      const tokens = tokensOf(text)
      if (!tokens.has(handle) && !tokens.has(child.runId)) return false
      completeLaneStart(state, pending, handle)
      return true
    }
    scoped.on('subagent/start', (info: SubagentRunInfo) => {
      try {
        const state = stateFor(agent)
        if (directParent(info) !== session()) return
        const handle = String(info.id)
        const runId = String((info as { runId?: unknown }).runId ?? '')
        const resumed = pendingLaneResumes.get(handle)
        if (resumed !== undefined) {
          pendingLaneResumes.delete(handle)
          state.laneRootChildren.set(handle, {
            callId: resumed.callId,
            session: resumed.session,
            ...(resumed.store === undefined ? {} : { store: resumed.store }),
            root: resumed.root,
          })
          state.retiredLaneRoots.delete(handle)
          void (async () => {
            await forgetRetiredRoot(await laneRootStoreRoot(workspace()), handle)
          })().catch(() => undefined)
          void markLaneRootLive(
            workspace(),
            resumed.callId,
            handle,
            resumed.session,
            resumed.store,
          ).catch(() => undefined)
          return
        }
        if (state.retiredLaneChildren.has(handle)) return
        // Older hosts and tests still carry the call id as the run id.
        const legacy = [...state.pendingLaneStarts.entries()].find(
          ([callId]) => callId === runId || `run-${callId}` === runId,
        )
        if (legacy !== undefined) {
          completeLaneStart(state, legacy[1], handle)
          return
        }
        state.observedLaneChildren.set(handle, {
          handle,
          runId,
          parentSessionId: directParent(info),
        })
        for (const pending of [...state.pendingLaneStarts.values()]) {
          if (state.laneStartReceipts.get(pending.callId) === handle) {
            completeLaneStart(state, pending, handle)
            return
          }
          if (
            joinExact(state, pending, state.laneStartResults.get(pending.callId), { runId }, handle)
          ) {
            return
          }
        }
      } catch {
        // Liveness observation never fails a delegation.
      }
    })
    scoped.on('subagent/end', (info: SubagentRunEndInfo) => {
      try {
        const state = stateFor(agent)
        const handle = String(info.id)
        const runId = String((info as { runId?: unknown }).runId ?? '')
        // A writer's root survives its exit: a cold resume may not reopen a root
        // another live writer now holds.
        const reserved = state.laneRootChildren.get(handle)
        if (reserved !== undefined) state.laneRootChildren.delete(handle)
        // One exit operation: recover the root from the durable reservation, write
        // the settled record, then release. Sequencing matters because release
        // removes the reservation recovery reads.
        void (async () => {
          const exitWorkspace = workspace()
          const durableRoot = reserved?.root ?? (await laneRootOfChild(exitWorkspace, handle))
          let saved = durableRoot === undefined
          if (durableRoot !== undefined) {
            state.retiredLaneRoots.set(handle, durableRoot)
            saved = await rememberRetiredRoot(
              await laneRootStoreRoot(exitWorkspace),
              handle,
              durableRoot,
            )
          }
          // Release once, by the exiting run's call id, and only after the settled
          // record is durable; a child-scoped release could hit a resume.
          if (!saved) return
          if (reserved !== undefined) {
            await releaseLaneRoot(
              exitWorkspace,
              reserved.callId,
              reserved.session,
              reserved.store,
            ).catch(() => undefined)
          } else {
            await releaseLaneRootByChild(exitWorkspace, handle, session()).catch(() => undefined)
          }
        })().catch(() => undefined)
        state.retiredLaneChildren.add(handle)
        if (runId !== '') state.retiredLaneRuns.add(runId)
        state.observedLaneChildren.delete(handle)
        for (const pending of [...state.pendingLaneStarts.values()]) {
          const receipt = state.laneStartReceipts.get(pending.callId)
          const text = state.laneStartResults.get(pending.callId)
          const tokens = text === undefined ? new Set<string>() : tokensOf(text)
          if (receipt !== handle && !tokens.has(handle) && !tokens.has(runId)) continue
          releasePending(state, pending)
        }
        for (const [key, assignment] of [...state.laneAssignments]) {
          if (assignment.handle === handle) state.laneAssignments.delete(key)
        }
      } catch {
        // Liveness observation never fails a delegation.
      }
    })
  }
  ctx.on('agent/created', ({ agent }) => {
    bind(agent)
    return undefined
  })
  try {
    for (const agent of ctx.agents.list()) bind(agent)
  } catch {
    // An unreadable registry leaves the lifecycle inert; the gates fail open.
  }
  // A successful worker receipt names an activation, not the child identity.
  // Resolve the name through the delegating parent's catalog and never trust a
  // substring: both the child and its direct parent must match exactly.
  ctx.on('tools/result', (exec, result) => {
    try {
      const agent = exec.agent
      if (agent === undefined || result.isError) return
      if (!WORKER_START_TOOLS.includes(exec.name)) return
      const state = stateFor(agent)
      const callId = String(exec.callId)
      if (!state.pendingLaneStarts.has(callId)) return
      const text = JSON.stringify(result).slice(0, 20_000)
      const sessionId = String(agent.session.id)
      const workspace = stateWorkspaceFor(ctx, agent)
      const tokens = new Set(text.split(/[^A-Za-z0-9_-]+/u).filter((token) => token !== ''))
      if (
        [...tokens].some(
          (token) => state.retiredLaneChildren.has(token) || state.retiredLaneRuns.has(token),
        )
      ) {
        const pending = state.pendingLaneStarts.get(callId)
        if (pending !== undefined) {
          state.pendingLaneStarts.delete(callId)
          state.laneStartResults.delete(callId)
          state.laneStartReceipts.delete(callId)
          if (pending.root !== undefined) {
            void releaseLaneRoot(workspace, callId, sessionId, pending.store).catch(() => undefined)
          }
        }
        return
      }
      const direct = [...state.observedLaneChildren.values()].find(
        (entry) =>
          entry.parentSessionId === sessionId &&
          (tokens.has(entry.handle) || tokens.has(entry.runId)) &&
          !state.retiredLaneChildren.has(entry.handle),
      )
      if (direct !== undefined) {
        const pending = state.pendingLaneStarts.get(callId)
        if (pending !== undefined) {
          state.pendingLaneStarts.delete(callId)
          state.laneStartResults.delete(callId)
          state.laneStartReceipts.delete(callId)
          state.observedLaneChildren.delete(direct.handle)
          state.laneRootChildren.set(direct.handle, {
            callId,
            session: sessionId,
            ...(pending.store === undefined ? {} : { store: pending.store }),
          })
          state.laneAssignments.set(pending.laneKey, {
            laneKey: pending.laneKey,
            fingerprint: pending.fingerprint,
            handle: direct.handle,
            callId,
            mode: pending.mode,
            ...(pending.scope === undefined ? {} : { scope: pending.scope }),
            ...(pending.root === undefined ? {} : { root: pending.root }),
          })
          if (pending.mode === 'write') {
            void markLaneRootLive(workspace, callId, direct.handle, sessionId, pending.store).catch(
              () => undefined,
            )
          }
          return
        }
      }
      const finish = (pending: PendingLaneStart, handle: string): void => {
        state.pendingLaneStarts.delete(callId)
        state.laneStartResults.delete(callId)
        state.laneStartReceipts.delete(callId)
        state.observedLaneChildren.delete(handle)
        state.laneRootChildren.set(handle, {
          callId,
          session: sessionId,
          ...(pending.store === undefined ? {} : { store: pending.store }),
          ...(pending.root === undefined ? {} : { root: pending.root }),
        })
        state.laneAssignments.set(pending.laneKey, {
          laneKey: pending.laneKey,
          fingerprint: pending.fingerprint,
          handle,
          callId,
          mode: pending.mode,
          ...(pending.scope === undefined ? {} : { scope: pending.scope }),
          ...(pending.root === undefined ? {} : { root: pending.root }),
        })
        if (pending.mode === 'write') {
          state.retiredLaneRoots.delete(handle)
          void (async () => {
            await forgetRetiredRoot(await laneRootStoreRoot(workspace), handle)
          })().catch(() => undefined)
          void markLaneRootLive(workspace, callId, handle, sessionId, pending.store).catch(
            () => undefined,
          )
        }
      }
      void (async () => {
        const subagents = optionalService<SubagentRuntime>(ctx, 'subagents')
        let resolved: string | undefined
        if (subagents !== undefined) {
          const valueName =
            typeof result.value === 'object' && result.value !== null
              ? (result.value as { name?: unknown }).name
              : undefined
          const receipt =
            (typeof valueName === 'string' &&
            /^[a-z][a-z0-9-]{0,31}(?:\/[a-z][a-z0-9-]{0,31})*$/u.test(valueName)
              ? valueName
              : undefined) ??
            /started\s+(?:subagent\s+)?([a-z][a-z0-9-]{0,31}(?:\/[a-z][a-z0-9-]{0,31})*)(?![A-Za-z0-9_-])/u.exec(
              text,
            )?.[1] ??
            /"name"\s*:\s*"([a-z][a-z0-9-]{0,31}(?:\/[a-z][a-z0-9-]{0,31})*)"/u.exec(text)?.[1]
          if (receipt !== undefined && receipt !== 'lead') {
            try {
              const id = await subagents.resolveName(agent, receipt, AbortSignal.timeout(1_000))
              if (id !== undefined && id !== '') resolved = String(id)
            } catch {
              // The recognized receipt name is not a catalog member.
            }
          }
        }
        const pending = state.pendingLaneStarts.get(callId)
        if (pending === undefined) return
        if (resolved !== undefined && state.retiredLaneChildren.has(resolved)) {
          state.pendingLaneStarts.delete(callId)
          state.laneStartResults.delete(callId)
          state.laneStartReceipts.delete(callId)
          if (pending.root !== undefined) {
            void releaseLaneRoot(workspace, callId, sessionId).catch(() => undefined)
          }
          return
        }
        const child = resolved === undefined ? undefined : state.observedLaneChildren.get(resolved)
        if (
          child !== undefined &&
          child.parentSessionId === sessionId &&
          !state.retiredLaneChildren.has(child.handle)
        ) {
          finish(pending, child.handle)
          return
        }
        if (resolved !== undefined) {
          state.laneStartReceipts.set(callId, resolved)
          return
        }
        const observed = [...state.observedLaneChildren.values()].find(
          (entry) =>
            entry.parentSessionId === sessionId &&
            (tokens.has(entry.handle) || tokens.has(entry.runId)) &&
            !state.retiredLaneChildren.has(entry.handle),
        )
        if (observed !== undefined) {
          finish(pending, observed.handle)
          return
        }
        state.laneStartResults.set(callId, text)
      })()
    } catch {
      // A malformed result never fails the tool call.
    }
  })
}

function installLaneRootGuard(ctx: Context, stateFor: (agent: Agent) => AgentState): void {
  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      const agent = exec.agent
      if (agent === undefined) return next()
      // A send_message to a settled tagged writer cold-resumes it in its old
      // checkout; deny it while another live worker owns that root.
      if (exec.name === 'send_message') {
        const state = stateFor(agent)
        if (isRecord(exec.arguments)) {
          const name = exec.arguments.agent
          let target: string | undefined
          const subagents = optionalService<SubagentRuntime>(ctx, 'subagents')
          if (subagents !== undefined && typeof name === 'string' && name !== '') {
            try {
              target = String(await subagents.resolveName(agent, name, AbortSignal.timeout(1_000)))
            } catch {
              target = undefined
            }
          }
          const guardWorkspace = workspaceFor(ctx, agent)
          if (target !== undefined && state.laneRootChildren.has(target)) return next()
          const remembered = target === undefined ? undefined : state.retiredLaneRoots.get(target)
          let root = remembered
          let unreadable = false
          if (root === undefined && target !== undefined && guardWorkspace !== undefined) {
            const lookup = await retiredRootOf(await laneRootStoreRoot(guardWorkspace), target)
            if (lookup.status === 'root') root = lookup.root
            else if (lookup.status === 'unreadable') unreadable = true
          }
          if (unreadable) {
            return {
              kind: 'deny' as const,
              reason:
                "lane root guard: the settled writer's checkout record is unreadable, so a cold resume cannot be verified; nothing was sent.",
            }
          }
          // A live child may have bound its reservation before a reload cleared the
          // map; without a retired record, that durable entry proves liveness.
          if (
            root === undefined &&
            target !== undefined &&
            guardWorkspace !== undefined &&
            (await laneRootOfChild(guardWorkspace, target)) !== undefined
          ) {
            return await next()
          }
          if (root !== undefined) {
            const held = [...state.laneRootChildren].some(
              ([handle, entry]) => handle !== target && entry.root === root,
            )
            if (held) {
              return {
                kind: 'deny' as const,
                reason:
                  'lane root guard: send_message would cold-resume a settled tagged writer whose worktree root another live worker now holds, so two writers would share one checkout. Nothing was sent; message the live worker or wait for its exit.',
              }
            }
            // A resume must hold its root too: reacquire it under this call and
            // bind the reservation to the resumed child on its scoped start.
            const resumeWorkspace = workspaceFor(ctx, agent)
            if (resumeWorkspace !== undefined) {
              const callId = String(exec.callId)
              const sessionId = String(agent.session.id)
              try {
                const reserved = await reserveLaneRootWhenFree(
                  resumeWorkspace,
                  { root, callId, laneKey: name as string, session: sessionId },
                  { store: root },
                )
                if (!reserved.ok) {
                  return {
                    kind: 'deny' as const,
                    reason: `lane root guard: the resumed writer's worktree root ${reserved.reason}; nothing was sent.`,
                  }
                }
                pendingLaneResumes.set(target as string, {
                  callId,
                  session: sessionId,
                  root,
                  ...(reserved.store === undefined ? {} : { store: reserved.store }),
                })
              } catch {
                return {
                  kind: 'deny' as const,
                  reason:
                    'lane root guard: the resumed writer needs its worktree root reserved, but the reservation could not be committed; nothing was sent.',
                }
              }
            }
          }
        }
        return next()
      }
      if (!WORKER_START_TOOLS.includes(exec.name) || !isRecord(exec.arguments)) return next()
      // Two tags assign nothing; deny before a writer can reach the lead root.
      if (startTagsOf(exec.arguments).length > 1) {
        return {
          kind: 'deny' as const,
          reason:
            'lane root guard: a worker start may carry exactly one lane tag; keep exactly one tag so a write lane gets its own sibling checkout. Nothing was started.',
        }
      }
      const target = laneStartOf(ctx, agent, exec.arguments)
      if (target === undefined) return next()
      const callId = String(exec.callId)
      const state = stateFor(agent)
      if (target.mode !== 'write') {
        state.pendingLaneStarts.set(callId, { ...target, callId })
        return next()
      }
      const workspace = stateWorkspaceFor(ctx, agent)
      const sessionCwd = workspaceFor(ctx, agent)
      if (target.cwd === undefined) {
        return {
          kind: 'deny' as const,
          reason: `lane root guard: lane "${target.laneKey}" runs in write mode and needs a cwd that resolves to its own sibling checkout; the lead root stays reserved for read lanes. Nothing was started.`,
        }
      }
      const checked = await linkedWorktreeRoot(sessionCwd, target.cwd)
      if ('reason' in checked) {
        return {
          kind: 'deny' as const,
          reason: `lane root guard: lane "${target.laneKey}" runs in write mode but ${checked.reason}; a write lane needs its own linked worktree of this repository. Nothing was started.`,
        }
      }
      let reserved: Awaited<ReturnType<typeof reserveLaneRoot>>
      try {
        reserved = await reserveLaneRoot(
          workspace,
          {
            root: checked.root,
            callId,
            laneKey: target.laneKey,
            session: String(agent.session.id),
          },
          { store: checked.root },
        )
      } catch (error) {
        const detail = error instanceof LaneRootStoreError ? error.message : String(error)
        return {
          kind: 'deny' as const,
          reason: `lane root guard: the root reservation could not be verified or committed (${detail}); the write start was not launched.`,
        }
      }
      if (!reserved.ok) {
        return {
          kind: 'deny' as const,
          reason: `lane root guard: lane "${target.laneKey}" cannot start in that root: ${reserved.reason}. Nothing was started.`,
        }
      }
      state.pendingLaneStarts.set(callId, {
        ...target,
        callId,
        root: checked.root,
        store: reserved.store,
      })
      return next()
    } catch (error) {
      // A reservation failure must not authorize a writer.
      if (error instanceof LaneRootStoreError) {
        return {
          kind: 'deny' as const,
          reason: `lane root guard: the root reservation could not be verified or committed (${error.message}); the write start was not launched.`,
        }
      }
      return next()
    }
  })
  // A failed start releases what it reserved and assigns nothing.
  ctx.on('tools/result', (exec, result) => {
    try {
      if (exec.agent === undefined || result.isError !== true) return
      const state = stateFor(exec.agent)
      const callId = String(exec.callId)
      const pending = state.pendingLaneStarts.get(callId)
      state.pendingLaneStarts.delete(callId)
      for (const [key, assignment] of [...state.laneAssignments]) {
        if (assignment.callId !== callId) continue
        state.laneAssignments.delete(key)
      }
      // A child that already started keeps its root until its scoped exit.
      const started = [...state.laneRootChildren].some(
        ([, reserved]) =>
          reserved.callId === callId && reserved.session === String(exec.agent?.session.id),
      )
      if (!started) {
        void releaseLaneRoot(
          workspaceFor(ctx, exec.agent),
          callId,
          String(exec.agent.session.id),
          pending?.store,
        ).catch(() => undefined)
      }
      for (const [handle, resumed] of [...pendingLaneResumes]) {
        if (resumed.callId !== callId || resumed.session !== String(exec.agent?.session.id))
          continue
        pendingLaneResumes.delete(handle)
        void releaseLaneRoot(
          workspaceFor(ctx, exec.agent),
          callId,
          String(exec.agent.session.id),
          resumed.store,
        ).catch(() => undefined)
      }
    } catch {
      // A failed call's cleanup never fails the call.
    }
  })
}

/** Install the periodic mid-turn checkpoint trigger and the turn-close gates. */
function installCheckpointGate(
  ctx: Context,
  config: ResolvedCheckpointConfig,
  stateFor: (agent: Agent) => AgentState,
): void {
  // Gate-only retirement: the tool and its record stay. `periodic` keeps the
  // bounded notice alone, so the workflows `retro` definition still owns the
  // close; both switches false is a hard no-op.
  if (!config.automation && !config.periodic) return
  // A running root turn gets one request at each step interval, never a wake.
  ctx.on('agent/pre-step', (payload, next) => {
    try {
      evaluateStep(payload.agent, payload.turn, payload.signal)
    } catch {
      // An observer never fails a step.
    }
    return next()
  })
  // The committed log does not carry a shell result's structured exit state, so
  // observe it live and let the turn-close evidence read it back by call id.
  ctx.on('tools/result', (exec, result) => {
    try {
      if (exec.agent === undefined || !SHELL_TOOLS.includes(exec.name)) return
      const state = stateFor(exec.agent)
      if (state.shellOutcomes.size >= MAX_SHELL_OUTCOMES) {
        const oldest = state.shellOutcomes.keys().next()
        if (oldest.done !== true) state.shellOutcomes.delete(oldest.value)
      }
      state.shellOutcomes.set(String(exec.callId), shellOutcomeOf(result))
    } catch {
      // Observation must never affect the turn.
    }
  })
  if (config.automation) {
    ctx.on('agent/turn-stopping', async (payload) => {
      try {
        evaluate(payload.agent, payload.turn, payload.signal)
      } catch {
        // Fail open: an internal state error must never fail a turn.
      }
    })
  }

  /**
   * Steer one non-waking message; a disposed agent cannot be steered and a
   * user stop wins over any request.
   */
  function steer(agent: Agent, text: string, summary: string, signal?: AbortSignal): void {
    if (signal?.aborted === true) return
    const message = createNotice(text, summary, config.maxMessageChars)
    try {
      agent.steer(message)
    } catch {
      // A disposed agent cannot be steered; the turn is already over.
      return
    }
    // Revoke a pending request when the turn aborts, so it never wakes it.
    signal?.addEventListener(
      'abort',
      () => {
        try {
          agent.inbox.remove(message.id)
        } catch {
          // A claimed or disposed message needs no removal.
        }
      },
      { once: true },
    )
  }

  /** Whether the latest checkpoint is younger than one step interval. */
  function freshCheckpoint(evidence: CheckpointEvidence, state: AgentState): boolean {
    // A checkpoint this process never observed at a known step cannot be proven
    // fresh; the close asks for one it can verify instead of trusting an age.
    if (evidence.checkpoint === undefined || state.checkpointStep === undefined) return false
    return state.steps - state.checkpointStep < config.stepInterval
  }

  /** One pre-step boundary: count it and steer at the interval, never at a wake. */
  function evaluateStep(agent: Agent, turn: number, signal: AbortSignal): void {
    // A stopped turn submits nothing and a non-running agent gets no request.
    if (signal.aborted || agent.status !== 'running' || !isRootAgent(agent)) return
    const state = stateFor(agent)
    beginStepTurn(state, turn)
    state.steps += 1
    // Anchored to the turn start, the latest checkpoint, or the last steer, so
    // an ignored request repeats only once per interval.
    const since = Math.max(state.checkpointStep ?? 0, state.steerStep)
    if (state.steps - since < config.stepInterval) return
    const workspace = workspaceFor(ctx, agent)
    const evidence = checkpointEvidence(agent, turn, workspace, state.shellOutcomes)
    if (endsOnPendingAsk(evidence)) return
    if (config.requireWrite && evidence.written.length === 0 && evidence.workers.length === 0) {
      return
    }
    state.steerStep = state.steps
    steer(
      agent,
      composeCheckpointRequest(
        evidence,
        workspace,
        config.maxMessageChars,
        { count: state.steps, interval: config.stepInterval },
        checkpointHistory(workspace, agent.session.id, turn, config),
      ),
      'goal-continuity: periodic work checkpoint',
      signal,
    )
  }

  /** One close decision: steer one more step, or allow the close. */
  function evaluate(agent: Agent, turn: number, signal: AbortSignal): void {
    // A stopped turn must not be resumed by a checkpoint request.
    if (signal.aborted || !isRootAgent(agent)) return
    const state = stateFor(agent)
    const budget = state.checkpointTurn
    if (budget === undefined || budget.turn !== turn || budget.unchecked) return
    const workspace = workspaceFor(ctx, agent)
    const evidence = checkpointEvidence(agent, turn, workspace, state.shellOutcomes)
    // The owner rule fails open without a worker tool, so read visibility once.
    const workerVisible = workerToolVisible(ctx, agent)
    if (!freshCheckpoint(evidence, state)) {
      // A readable checkpoint still owes its remedy, even once it is too old to
      // satisfy the close; the obligation is not erased by the new request.
      const stalePlan = checkpointPlan(
        evidence,
        workspace,
        storedLaneModes(workspace, agent.session.id, turn),
      )
      if (
        stalePlan !== undefined &&
        stalePlan.outcome === 'continue' &&
        stalePlan.bottleneck !== undefined &&
        !remedyMatched(
          evidence,
          stalePlan.bottleneck,
          checkpointIdFor(agent.session.id, turn),
          workspace,
          workerVisible,
          stalePlan.decisions,
        )
      ) {
        refuse(
          agent,
          budget,
          composeRemedyRequest(
            checkpointIdFor(agent.session.id, turn),
            stalePlan.bottleneck,
            config.maxMessageChars,
            workspace,
            workerVisible,
          ),
          'goal-continuity: work checkpoint remedy required',
          `this turn closed without the ${stalePlan.bottleneck.action} remedy for bottleneck "${storedText(stalePlan.bottleneck.id, workspace, MAX_CHECKPOINT_PATH_CHARS)}" after the refusal cap`,
          signal,
        )
        return
      }
      // An aged bottleneck keeps its refusal even after the checkpoint expires.
      const staleBottleneck = stalePlan?.outcome === 'continue' ? stalePlan.bottleneck : undefined
      const staleAge =
        staleBottleneck === undefined
          ? undefined
          : recordedBottleneckAge(
              workspace,
              agent.session.id,
              turn,
              checkpointIdFor(agent.session.id, turn),
              bottleneckKeyOf(staleBottleneck),
              state.checkpointRevision,
            )
      if (
        staleAge !== undefined &&
        staleAge.age >= config.bottleneckAge &&
        !staleAge.changed &&
        staleBottleneck !== undefined &&
        staleBottleneck.action !== 'user_decision'
      ) {
        refuse(
          agent,
          budget,
          composeAgeRequest(
            checkpointIdFor(agent.session.id, turn),
            staleBottleneck,
            staleAge.age,
            config.maxMessageChars,
            workspace,
          ),
          'goal-continuity: work checkpoint bottleneck is aged',
          `the bottleneck "${storedText(staleBottleneck.id, workspace, MAX_CHECKPOINT_PATH_CHARS)}" survived ${staleAge.age} checkpoints after the refusal cap`,
          signal,
        )
        return
      }
      if (!checkpointRequired(evidence, config)) return
      refuse(
        agent,
        budget,
        composeCheckpointRequest(
          evidence,
          workspace,
          config.maxMessageChars,
          { count: state.steps },
          checkpointHistory(workspace, agent.session.id, turn, config),
        ),
        'goal-continuity: work checkpoint required',
        'this turn closed without a successful work_checkpoint after the refusal cap',
        signal,
      )
      return
    }
    let plan = checkpointPlan(
      evidence,
      workspace,
      storedLaneModes(workspace, agent.session.id, turn),
    )
    if (plan !== undefined) {
      // The receipt is the authority for a decision: a submitted assumption that
      // the host never authenticated, or whose epoch has since changed, cannot
      // satisfy the remedy; a host-only merge the call arguments omit still can,
      // and an alias the record resolved to its canonical call id is what names
      // the bottleneck. A legacy checkpoint without a receipt keeps its arguments.
      const goalNow = readCurrentGoal(ctx, agent)
      const epochNow = goalNow === undefined ? undefined : currentEpoch(ctx, goalNow, workspace)
      const callId = latestCheckpointCallId(agent, turn)
      const receipt =
        callId === undefined ? undefined : verifiedCheckpointReceipt(agent, workspace, callId, turn)
      if (receipt !== undefined) {
        plan = { ...plan, decisions: receiptDecisionsFor(receipt, epochNow) }
      }
    }
    // A logged successful call is a checkpoint even if its arguments are
    // unreadable; only a readable plan still gates the close.
    if (plan === undefined || plan.outcome === 'done') return
    const id = checkpointIdFor(agent.session.id, turn)
    if (plan.stale !== undefined) {
      refuse(
        agent,
        budget,
        bound(plan.stale, config.maxMessageChars),
        `goal-continuity: work checkpoint ${id} is stale`,
        `the lane plan of checkpoint ${id} no longer matches its heading after the refusal cap`,
        signal,
      )
      return
    }
    // A later amendment replaces the plan, so only the latest plan gates here.
    if (config.enforceParallel && workerVisible) {
      const issues = lanePlanIssues(plan.lanes, workspace)
      if (issues.length > 0) {
        refuse(
          agent,
          budget,
          bound(issues.join(' '), config.maxMessageChars),
          `goal-continuity: work checkpoint ${id} has an invalid lane plan`,
          `the lane plan of checkpoint ${id} still breaks the one-lead or disjoint-scope rule after the refusal cap`,
          signal,
        )
        return
      }
      const missing = missingWorkerLanes(plan.lanes, workspace, state.laneAssignments)
      if (missing.length > 0) {
        refuse(
          agent,
          budget,
          composeParallelRequest(id, missing, config.maxMessageChars, plan.lanes, workspace),
          `goal-continuity: work checkpoint ${id} needs a tagged worker per lane`,
          `this turn closed without a live tagged worker for ${String(missing.length)} runnable lane(s) of ${id} after the refusal cap`,
          signal,
        )
        return
      }
    }
    const bottleneck = plan.bottleneck
    if (bottleneck === undefined) return
    if (!remedyMatched(evidence, bottleneck, id, workspace, workerVisible, plan.decisions)) {
      refuse(
        agent,
        budget,
        composeRemedyRequest(id, bottleneck, config.maxMessageChars, workspace, workerVisible),
        `goal-continuity: work checkpoint ${id} needs its bottleneck remedy`,
        `this turn closed without the ${bottleneck.action} remedy for bottleneck "${storedText(bottleneck.id, workspace, MAX_CHECKPOINT_PATH_CHARS)}" after the refusal cap`,
        signal,
      )
      return
    }
    // The write counted the preceding checkpoint, in this turn or an earlier one.
    // A route change is the escape, so a threshold of 1 still permits the close.
    const age = recordedBottleneckAge(
      workspace,
      agent.session.id,
      turn,
      id,
      bottleneckKeyOf(bottleneck),
      state.checkpointRevision,
    )
    if (age === undefined || age.age < config.bottleneckAge || age.changed) return
    // A user decision is the live escape; a new owner or a moved blocking lane
    // is the data escape and already raised `changed`.
    if (bottleneck.action === 'user_decision') return
    refuse(
      agent,
      budget,
      composeAgeRequest(id, bottleneck, age.age, config.maxMessageChars, workspace),
      `goal-continuity: work checkpoint ${id} bottleneck is aged`,
      `the bottleneck "${storedText(bottleneck.id, workspace, MAX_CHECKPOINT_PATH_CHARS)}" survived ${age.age} checkpoints after the refusal cap`,
      signal,
    )
  }

  /** Steer once per refusal, then allow the close with one UNCHECKED notice. */
  function refuse(
    agent: Agent,
    budget: CheckpointTurnState,
    text: string,
    summary: string,
    detail: string,
    signal: AbortSignal,
  ): void {
    if (budget.refusals >= config.maxBlocks) {
      budget.unchecked = true
      deliverNotice(
        agent,
        `Work checkpoint UNCHECKED: ${detail} (${config.maxBlocks} refusals). This is not a pass; the next substantial turn must still checkpoint its work.`,
        'goal-continuity: work checkpoint UNCHECKED',
      )
      return
    }
    budget.refusals += 1
    steer(agent, text, summary, signal)
  }
}
/** The roster shape the Web client reads through `agentPresets/list`. */
interface PresetRoster {
  presets: readonly { id: string }[]
}

/** The registry's Remote projection of the roster; the gate never uses it. */
interface PresetRosterService {
  remoteExportList: () => Promise<PresetRoster>
}

/**
 * Keep the reviewer preset out of the human mode roster. The Web client builds
 * its picker from `agentPresets/list`, while the gate starts the reviewer
 * through the registry's `retain`/`resolve` path, so filtering this one Remote
 * projection hides the mode without touching the mounted composition.
 *
 * shortcut: this wraps the registry's dynamic Remote method; upgrade when DSH
 * ships a hidden-preset flag. A changed dispatch only reveals the preset again.
 */
function installReviewerPresetHiding(ctx: Context): void {
  ctx.inject(['agentPresets'], (scope) => {
    const service = scope.get('agentPresets') as Partial<PresetRosterService> | undefined
    const original = service?.remoteExportList
    if (service === undefined || typeof original !== 'function') return
    service.remoteExportList = async function (this: PresetRosterService) {
      const roster = await original.call(this)
      return {
        ...roster,
        presets: roster.presets.filter((preset) => preset.id !== REVIEWER_PRESET_ID),
      }
    }
    scope.effect(() => () => {
      service.remoteExportList = original
    })
  })
}

/** Provide the ownership status once; an older host or a test double may lack provide(). */
function provideStatus(ctx: Context, name: string, value: unknown): void {
  try {
    if (typeof ctx.get === 'function' && ctx.get(name) !== undefined) return
    ctx.provide(name, value)
  } catch {
    // The switch is still read from this plugin's own config.
  }
}

/**
 * Install the continuity supervisor, the block-review gate, and the work
 * checkpoint. The configuration is validated at load, so a bad profile fails
 * loudly; supervision itself fails open and both gates fail open.
 */
export function apply(ctx: Context, config?: Config): void {
  const resolved = resolveConfig(config)
  const states = new WeakMap<Agent, AgentState>()
  let checkpointToolInstalled = false
  let reviewerPresetAvailable = true
  /** The assumption policy is effective only when a usable reviewer runtime exists. */
  function effectiveDefaultOnPending(): boolean {
    if (!resolved.enabled || !resolved.defaultOnPending) return false
    if (!checkpointToolInstalled) return false
    if (!resolved.blockReview.enabled || !resolved.blockReview.reviewQuestions) return false
    return reviewRuntimeAvailable(ctx, resolved.blockReview, reviewerPresetAvailable)
  }
  // The workflow engine resolves per-signal legacy ownership from this status:
  // `automation: false` means the checkpoint gates will not steer.
  provideStatus(ctx, 'goalContinuityStatus', {
    get automation(): boolean {
      return resolved.enabled && resolved.checkpoint.enabled && resolved.checkpoint.automation
    },
    get defaultOnPending(): boolean {
      return effectiveDefaultOnPending()
    },
    get assumptionPolicy(): 'operational' | 'reversible' {
      return resolved.assumptionPolicy
    },
    /** The current material goal epoch, read by the workflows close verifier. */
    epochFor: (agent: unknown): GoalEpoch | undefined => {
      if (!resolved.enabled) return undefined
      try {
        const goal = ctx.goals.get(agent as Agent)
        return goal === undefined
          ? undefined
          : currentEpoch(ctx, goal, stateWorkspaceFor(ctx, agent as Agent))
      } catch {
        return undefined
      }
    },
  })
  if (!resolved.enabled) return
  if (resolved.blockReview.enabled) {
    installReviewerScope(ctx, resolved.blockReview.reviewerPreset)
  }
  installBlockReview(ctx, resolved.blockReview)
  ctx.inject(['agentPresets'], (scope) => {
    const service = scope.get('agentPresets') as Partial<PresetRosterService> | undefined
    if (service === undefined || typeof service.remoteExportList !== 'function') return
    void service
      .remoteExportList()
      .then((roster) => {
        reviewerPresetAvailable = roster.presets.some(
          (preset) => preset.id === resolved.blockReview.reviewerPreset,
        )
      })
      .catch(() => {
        reviewerPresetAvailable = false
      })
  })
  installReviewerPresetHiding(ctx)
  const mountedAt = Date.now()

  if (resolved.checkpoint.enabled) {
    checkpointToolInstalled = installCheckpointTool(
      ctx,
      stateFor,
      resolved,
      effectiveDefaultOnPending,
    )
    installCheckpointGate(ctx, resolved.checkpoint, stateFor)
    // The lane assignment evidence and the write-root reservation are gate
    // inputs even while `automation` retires the steering.
    installLaneLifecycle(ctx, stateFor)
    installLaneRootGuard(ctx, stateFor)
  }

  function stateFor(agent: Agent): AgentState {
    let state = states.get(agent)
    if (state === undefined) {
      state = {
        turn: null,
        goalRound: false,
        resumes: 0,
        noEffect: 0,
        extensions: new Map(),
        suppression: null,
        restartPending: false,
        observed: false,
        pending: false,
        cause: null,
        refusal: null,
        checkpointTurn: undefined,
        stepTurn: undefined,
        steps: 0,
        checkpointStep: undefined,
        checkpointRevision: undefined,
        steerStep: 0,
        shellOutcomes: new Map(),
        lastSettledAt: 0,
        restartHold: false,
        counterHold: null,
        lastDirect: undefined,
        resetFollowupTurn: null,
        recovering: false,
        recoveryPending: false,
        recoveryCause: undefined,
        pendingLaneStarts: new Map(),
        observedLaneChildren: new Map(),
        laneStartResults: new Map(),
        laneStartReceipts: new Map(),
        retiredLaneChildren: new Set(),
        retiredLaneRoots: new Map(),
        retiredLaneRuns: new Set(),
        laneAssignments: new Map(),
        restartReviewed: new Set(),
        restartReviewPending: false,
        pendingAskHolds: new Set(),
        restartPolicyPending: false,
        laneRootChildren: new Map(),
        ownerCommands: new Map(),
        ownerResumeClaim: undefined,
        autoResuming: 0,
      }
      states.set(agent, state)
    }
    return state
  }

  /** Read the current goal without letting a goal-domain failure reach the session. */
  function readGoal(agent: Agent): GoalView | undefined {
    try {
      return ctx.goals.get(agent)
    } catch {
      return undefined
    }
  }

  /**
   * Refill the in-memory pending-ask hold from the session log. The durable
   * withholding write can fail (or its removal can fail while storage stays
   * read-only), so every gate also consults this set.
   */
  function refreshPendingAskHolds(agent: Agent, state: AgentState): void {
    const holds = new Set<string>()
    for (const wait of unsettledAsks(agent, state.turn ?? 0, 'session')) {
      if (wait.kind === 'pending') holds.add(wait.askCallId)
    }
    state.pendingAskHolds = holds
  }

  /**
   * Whether an assumption still satisfies the current eligibility rule: a live
   * switch, unchanged review, and unchanged grant evidence. A receipt or trust
   * entry alone never survives a later revocation.
   */
  /**
   * Whether an assumption still satisfies the current policy and review rule. A
   * receipt is evidence on its own; releasing a live pending ask additionally
   * requires the in-process trust at the call sites.
   */
  function liveAssumptionEligible(
    agent: Agent,
    goal: GoalView,
    askCallId: string,
    reviewWorkspace = stateWorkspaceFor(ctx, agent),
  ): boolean {
    if (!effectiveDefaultOnPending()) return false
    const review = readQuestionReview(reviewWorkspace, goal.id, askCallId)
    if (review === undefined) return false
    return (
      reviewAssumptionEligibility(
        ctx,
        goal,
        reviewWorkspace,
        workspaceFor(ctx, agent),
        review,
        resolved.assumptionPolicy,
      ) !== undefined
    )
  }

  /**
   * Load the durable counters and merge a paid journal onto them. A record that
   * cannot be read is never a zero-counter record, and only a landed write
   * settles the journal's charge; both outcomes are retried by the hold.
   */
  function reconcileConsumed(agent: Agent, state: AgentState): 'loaded' | 'unreadable' | 'unsaved' {
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    const status = stateRecordStatus(consumedPath(workspace, sessionId))
    const consumed = status === 'missing' ? undefined : readConsumed(workspace, sessionId)
    if (status === 'invalid' || (status === 'ok' && consumed === undefined)) return 'unreadable'
    // The durable counters load even when another safety record is invalid: a
    // withheld resume must never refill an exhausted budget.
    state.resumes = consumed?.resumes ?? 0
    state.extensions = new Map(Object.entries(consumed?.extensions ?? {}))
    // An invalid existing record must be preserved and the journal merge refused;
    // merging it would overwrite the record before the validation could see it.
    if (invalidStateRecord(workspace, sessionId) !== undefined) return 'loaded'
    const pending = readPendingOperation(workspace, sessionId)
    // The reservation precedes the edit: a current-format journal has already
    // spent the counters it names, so a restart must not refund them.
    state.resumes = Math.max(consumed?.resumes ?? 0, pending?.paid === true ? pending.resumes : 0)
    const extensions = new Map(Object.entries(consumed?.extensions ?? {}))
    if (pending?.paid === true) {
      for (const [goalId, count] of Object.entries(pending.extensions ?? {})) {
        if (typeof count !== 'number') continue
        extensions.set(goalId, Math.max(extensions.get(goalId) ?? 0, count))
      }
    }
    state.extensions = extensions
    // The journal's charge is already spent: persist the reconciled counters so
    // a second restart cannot spend it again.
    if (
      pending?.paid === true &&
      !writeConsumed(workspace, sessionId, state.resumes, state.extensions)
    ) {
      return 'unsaved'
    }
    return 'loaded'
  }

  /** Restore the durable counters a restart must keep: no refill, no double charge. */
  function restoreConsumed(agent: Agent, state: AgentState): void {
    const outcome = reconcileConsumed(agent, state)
    if (outcome === 'loaded') return
    state.counterHold = outcome
    appendStatus(
      stateWorkspaceFor(ctx, agent),
      agent.session.id,
      'withholding',
      outcome === 'unreadable'
        ? 'the consumed resume record is unreadable'
        : 'the reconciled resume counters could not be written',
    )
  }

  /**
   * Whether a counter hold still blocks automatic continuation. An unreadable
   * record is re-read and reconciled (never overwritten with the unloaded
   * counters), and an unsaved write is retried; only landed state releases it.
   */
  function counterHoldBlocks(agent: Agent, state: AgentState): boolean {
    if (state.counterHold === null) return false
    if (state.counterHold === 'unreadable') {
      // The hold was set before the counters loaded, so a plain write would
      // persist zeros: retry the read and its journal merge instead.
      const outcome = reconcileConsumed(agent, state)
      if (outcome === 'unreadable') return true
      if (outcome === 'unsaved') {
        state.counterHold = 'unsaved'
        return true
      }
      state.counterHold = null
      return false
    }
    const workspace = stateWorkspaceFor(ctx, agent)
    if (!writeConsumed(workspace, agent.session.id, state.resumes, state.extensions)) return true
    state.counterHold = null
    return false
  }

  /** The latest direct user message text, or undefined before one arrives. */
  function latestDirectMessage(agent: Agent): string | undefined {
    const tracked = states.get(agent)?.lastDirect
    if (tracked !== undefined) return tracked
    const events = sessionEvents(agent)
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (event?.type !== 'user/message') continue
      if (event.data.source.kind === 'user') {
        return bound(messageText(event.data), MAX_USER_MESSAGE_CHARS)
      }
    }
    return undefined
  }

  /** The adoption objective: a slash command falls back to its task text or the plan. */
  function adoptionObjective(agent: Agent, planNext: string | undefined): string | undefined {
    const message = latestDirectMessage(agent)
    if (message === undefined) return undefined
    const trimmed = message.trim()
    if (!trimmed.startsWith('/')) return bound(trimmed, MAX_CHECKPOINT_NEXT_CHARS)
    const task = trimmed.replace(/^\/\S+\s*/u, '').trim()
    if (task !== '') return bound(task, MAX_CHECKPOINT_NEXT_CHARS)
    return planNext ?? 'Continue the current work.'
  }

  /** Whether the turn's latest todo list still has an item that is not completed. */
  function hasOpenTodo(agent: Agent, turn: number): boolean {
    const events = sessionEvents(agent)
    let start = 0
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (event?.type === 'turn/start' && event.data.turn === turn) {
        start = index
        break
      }
    }
    let latest: unknown
    for (let index = start; index < events.length; index += 1) {
      const event = events[index] as unknown as { type?: string; data?: unknown }
      if (event.type !== 'todo/write') continue
      latest = isRecord(event.data) ? event.data.todos : undefined
    }
    if (!Array.isArray(latest)) return false
    return latest.some((item) => !isRecord(item) || item.status !== 'completed')
  }

  /** Whether the settled turn recorded a successful `done` checkpoint. */
  /** Event index of the latest direct user message in one turn, if any. */
  function lastDirectSignalIndex(agent: Agent, turn: number): number | undefined {
    const events = sessionEvents(agent)
    let start = 0
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (event?.type === 'turn/start' && event.data.turn === turn) {
        start = index
        break
      }
    }
    let last: number | undefined
    for (let index = start; index < events.length; index += 1) {
      const event = events[index]
      if (event?.type !== 'user/message') continue
      const source = event.data.source as unknown as { kind?: string }
      if (source.kind === 'user') last = index
    }
    return last
  }

  /** Whether any successful checkpoint in the turn recorded a done outcome. */
  function turnCheckpointHasDone(evidence: CheckpointEvidence): boolean {
    for (const call of evidence.calls.values()) {
      if (call.name !== CHECKPOINT_TOOL || call.result !== 'success') continue
      try {
        if (parseCheckpointInput(JSON.parse(call.arguments)).outcome === 'done') return true
      } catch {
        // An unreadable checkpoint proves no done outcome.
      }
    }
    return false
  }

  /**
   * Adopt a goal for an eligible goal-less turn: the continue checkpoint stands
   * on its own, and the substantial route needs the threshold, two written path
   * groups, and an open todo. A worker start alone never qualifies.
   */
  function maybeAdoptGoal(
    agent: Agent,
    state: AgentState,
    turn: number,
    reason: TurnEndReason,
  ): void {
    if (resolved.autoGoal === 'off' || readGoal(agent) !== undefined) return
    if (reason.kind !== 'completed') return
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    // A later recorded decision is the release for a decision wait.
    if (state.turn !== null) {
      const plan = latestCheckpointPlan(agent, state.turn, workspace)
      if (plan?.outcome === 'continue') {
        for (const [index, decision] of (plan.decisions ?? []).entries()) {
          const key = plan.decisionKeys?.[index]
          const released =
            clearWithholding(
              workspace,
              sessionId,
              ['pending-decision', 'user_decision'],
              decision.askCallId,
            ) ||
            clearWithholding(
              workspace,
              sessionId,
              ['pending-decision', 'user_decision'],
              decision.id,
            ) ||
            (key === undefined
              ? false
              : clearWithholdingByKey(
                  workspace,
                  sessionId,
                  ['pending-decision', 'user_decision'],
                  key.askCallId,
                ) ||
                clearWithholdingByKey(
                  workspace,
                  sessionId,
                  ['pending-decision', 'user_decision'],
                  key.id,
                ))
          if (
            released &&
            state.suppression !== null &&
            (state.suppression.cause === 'pending-decision' ||
              state.suppression.cause === 'checkpoint-user-decision') &&
            (state.suppression.subject === undefined ||
              state.suppression.subject === decision.askCallId ||
              state.suppression.subject === decision.id)
          ) {
            state.suppression = null
          }
        }
      }
    }
    if (invalidStateRecord(workspace, sessionId) !== undefined) return
    if (readStopMarker(workspace, sessionId) !== undefined) return
    if (readRecoveryClaim(workspace, sessionId) !== undefined) return
    // Path groups and lane targets are tool paths, not continuity-state paths.
    const evidenceWorkspace = workspaceFor(ctx, agent)
    const evidence = checkpointEvidence(agent, turn, evidenceWorkspace, state.shellOutcomes)
    // Any done checkpoint in the turn vetoes adoption, even a later continue, and
    // a done checkpoint must be recorded even while an earlier decision still
    // withholds: resolving that decision must leave done in force.
    if (turnCheckpointHasDone(evidence)) {
      writeWithholding(
        workspace,
        sessionId,
        'done',
        'the work checkpoint declares the objective done',
      )
      appendStatus(workspace, sessionId, 'stop', 'a goal-less checkpoint declared done')
      return
    }
    if (readWithholding(workspace, sessionId) !== undefined) return
    // A clear or Stop suppression recorded in memory still blocks adoption when
    // its marker write failed; only a later direct user message clears it.
    if (state.suppression !== null) return
    if (readKnownClear(workspace, sessionId) === undefined) return
    const plan = checkpointPlan(evidence, evidenceWorkspace)
    // A done plan declares nothing to adopt.
    if (plan?.outcome === 'done') return
    // The continue checkpoint must follow the turn's latest direct request.
    const latestDirect = lastDirectSignalIndex(agent, turn)
    if (latestDirect !== undefined && evidence.checkpoint !== undefined) {
      if (evidence.checkpoint.index < latestDirect) return
    }
    const continueTrigger = plan?.outcome === 'continue'
    const thresholdTrigger =
      evidence.toolCalls >= resolved.autoGoalMinToolCalls &&
      evidence.groups.length >= 2 &&
      hasOpenTodo(agent, turn)
    if (!continueTrigger && !(resolved.autoGoal === 'substantial' && thresholdTrigger)) return
    // Every outstanding wait blocks adoption, not only the adoption turn's:
    // resolving one decision must not release work that still waits on another.
    refreshPendingAskHolds(agent, state)
    const currentAsk = unsettledAsk(agent, turn, 'turn')
    const held = state.pendingAskHolds.values().next().value
    const ask =
      currentAsk ??
      (held === undefined
        ? undefined
        : { kind: 'pending' as const, askCallId: held, questions: [] })
    if (ask !== undefined) {
      writeWithholding(
        workspace,
        sessionId,
        ask.kind === 'pending' ? 'pending-decision' : 'user_decision',
        ask.kind === 'pending'
          ? `a timed question (${bound(ask.questions.join(', ') || 'unnamed', 120)}) is pending with no recorded outcome`
          : `an answer to ${bound(ask.questions.join(', ') || 'a question', 120)} has no amended checkpoint`,
        { subject: ask.askCallId },
      )
      return
    }
    if (plan?.outcome === 'continue' && plan.bottleneck?.action === 'user_decision') {
      const resolvedDecision = plan.decisions?.some(
        (decision) =>
          (decision.id === plan.bottleneck?.id || decision.askCallId === plan.bottleneck?.id) &&
          ((decision.kind === 'answered' &&
            (decision.option !== undefined ||
              (decision.selected?.length ?? 0) > 0 ||
              (decision.answer ?? '').trim() !== '')) ||
            (decision.kind === 'assumed' && decision.reversible === true)),
      )
      if (resolvedDecision !== true) {
        writeWithholding(
          workspace,
          sessionId,
          'user_decision',
          `bottleneck "${bound(plan.bottleneck.id, 80)}" waits for an authenticated decision`,
          { subject: plan.bottleneck.id },
        )
        return
      }
    }
    const objective = adoptionObjective(agent, plan?.next)
    if (objective === undefined) return
    const trigger = continueTrigger ? 'a continue checkpoint' : 'a substantial turn'
    // The session forbids appending goal/change during turn/end publication, so
    // create after the publication and recheck the identity the eligibility saw.
    queueMicrotask(() => {
      try {
        finishAdoption(agent, state, turn, objective, trigger)
      } catch {
        // A goal-service refusal leaves the turn a normal answer.
      }
    })
  }

  function finishAdoption(
    agent: Agent,
    state: AgentState,
    turn: number,
    objective: string,
    trigger: string,
  ): void {
    if (state.turn !== turn || settledTurnOf(agent) !== turn) return
    if (readGoal(agent) !== undefined) return
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    if (invalidStateRecord(workspace, sessionId) !== undefined) return
    if (readStopMarker(workspace, sessionId) !== undefined) return
    if (readWithholding(workspace, sessionId) !== undefined) return
    if (readRecoveryClaim(workspace, sessionId) !== undefined) return
    if (state.suppression !== null) return
    if (readKnownClear(workspace, sessionId) === undefined) return
    refreshPendingAskHolds(agent, state)
    if (state.pendingAskHolds.size > 0) return
    try {
      ctx.goals.create(agent, { objective })
    } catch {
      // A goal-service refusal leaves the turn a normal answer.
      return
    }
    writeKnownClear(workspace, sessionId)
    appendStatus(workspace, sessionId, 'adopted', `${trigger}: ${objective}`)
    deliverNotice(
      agent,
      `Goal continuity adopted a goal from ${trigger}. The driver may start the next round.`,
      'goal-continuity: goal adopted',
    )
  }

  /** Count an extension as consumed before its mutation and refund a clean failure. */
  function reserveExtension(
    agent: Agent,
    state: AgentState,
    goalId: string,
    revision: number,
  ): boolean {
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    const used = (state.extensions.get(goalId) ?? 0) + 1
    const next = new Map(state.extensions)
    next.set(goalId, used)
    if (
      !writePendingOperation(workspace, sessionId, 'extension', goalId, revision, {
        resumes: state.resumes,
        extensions: next,
      })
    ) {
      return false
    }
    if (!writeConsumed(workspace, sessionId, state.resumes, next)) {
      clearPendingOperation(workspace, sessionId)
      return false
    }
    state.extensions = next
    return true
  }

  /** Refund an extension reservation that mutated nothing; false means the refund did not land. */
  function refundExtension(agent: Agent, state: AgentState, goalId: string): boolean {
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    const used = state.extensions.get(goalId) ?? 0
    if (used <= 0) {
      // Nothing was charged in this pass, so there is no refund to wait for.
      clearPendingOperation(workspace, sessionId)
      return true
    }
    const next = new Map(state.extensions)
    next.set(goalId, used - 1)
    if (!writeConsumed(workspace, sessionId, state.resumes, next)) return false
    state.extensions = next
    clearPendingOperation(workspace, sessionId)
    return true
  }

  /**
   * After a restart the in-process trust is empty. Re-review one restored pending
   * ask, charge the per-goal bound, and restore trust only when the fresh review
   * admits the declared default; the cached file alone restores nothing.
   */
  async function reviewRestoredAsk(
    agent: Agent,
    goal: GoalView,
    askCallId: string,
    reviewWorkspace: string,
  ): Promise<void> {
    // A user Stop revokes the restored question: never start its reviewer, and
    // re-check immediately before the dispatch because the work above is async.
    const stopped = (): boolean =>
      readStopMarker(reviewWorkspace, agent.session.id) !== undefined ||
      readStopMarker(workspaceFor(ctx, agent), agent.session.id) !== undefined ||
      unreleasedStopInLog(agent, resolved.resumeAfterUserStop === 'never')
    if (stopped()) {
      appendStatus(
        reviewWorkspace,
        agent.session.id,
        'stop',
        'a Stop cancelled the restored ask review',
      )
      return
    }
    const events = sessionEvents(agent)
    let argumentsValue: unknown
    for (const event of events) {
      if (
        event.type === 'tool/call' &&
        event.data.name === ASK_USER_QUESTION_TOOL &&
        String(event.data.callId) === askCallId
      ) {
        argumentsValue = event.data.arguments
        break
      }
    }
    if (argumentsValue === undefined) return
    if (typeof argumentsValue === 'string') {
      try {
        argumentsValue = JSON.parse(argumentsValue)
      } catch {
        return
      }
    }
    const workspace = workspaceFor(ctx, agent)
    // A disabled question review keeps the hold without launching the reviewer.
    if (!resolved.blockReview.enabled || !resolved.blockReview.reviewQuestions) {
      appendStatus(
        reviewWorkspace,
        agent.session.id,
        'restart',
        'the restored ask stays withheld because question review is disabled',
      )
      return
    }
    // Capture the reviewed inputs before dispatch; the reviewer's verdict is only
    // valid for the exact epoch, grant sources, and still-pending ask it saw.
    const reviewedEpoch = currentEpoch(ctx, goal, reviewWorkspace)
    const reviewedGrants = grantSourcesDigest(workspace)
    const subject = questionSubject(argumentsValue, workspace)
    const subjectComplete = questionSubjectComplete(argumentsValue, workspace)
    const decisionDigest = decisionDigestOf(argumentsValue)
    const evidence = buildEvidence(agent, goal, subject, workspace)
    const digest = evidenceDigest(goal.objective, 'question', subject, evidence, decisionDigest)
    // Count attempts charged by the current stable location and by the effective
    // working directory the prior implementation used, so an upgrade cannot refill.
    const stableReviewed = await countReviewAttempts(reviewWorkspace, goal.id)
    const legacyWorkspace = workspace
    const reviewed = Math.max(
      stableReviewed,
      legacyWorkspace === reviewWorkspace ? 0 : await countReviewAttempts(legacyWorkspace, goal.id),
    )
    if (reviewed >= resolved.blockReview.maxReviewsPerGoal) {
      appendStatus(
        reviewWorkspace,
        agent.session.id,
        'restart',
        'the restored ask stays withheld because the review bound is spent',
      )
      return
    }
    let prompt: string
    try {
      prompt = composeReviewPrompt(evidence, workspace, goal, 'question')
    } catch {
      appendStatus(
        reviewWorkspace,
        agent.session.id,
        'restart',
        'the restored ask review could not run',
      )
      return
    }
    if (stopped()) {
      appendStatus(
        reviewWorkspace,
        agent.session.id,
        'stop',
        'a Stop cancelled the restored ask review',
      )
      return
    }
    const outcome = await runReview(
      ctx,
      agent,
      workspace,
      prompt,
      'question',
      resolved.blockReview,
      new AbortController().signal,
    )
    if (outcome.kind === 'reviewed' || (outcome.kind === 'error' && outcome.started)) {
      await recordReviewAttempt(reviewWorkspace, goal.id)
    }
    if (outcome.kind !== 'reviewed') {
      appendStatus(
        reviewWorkspace,
        agent.session.id,
        'restart',
        'the restored ask review was unavailable; the withholding stays',
      )
      return
    }
    if (
      outcome.verdict.verdict !== 'blocker' ||
      outcome.verdict.classification?.kind !== 'operational'
    ) {
      appendStatus(
        reviewWorkspace,
        agent.session.id,
        'restart',
        'the restored ask review did not admit a default; the withholding stays',
      )
      return
    }
    const classification = outcome.verdict.classification
    const current = readGoal(agent)
    if (
      current === undefined ||
      current.phase !== 'active' ||
      current.id !== goal.id ||
      !epochMatches(reviewedEpoch, currentEpoch(ctx, current, reviewWorkspace)) ||
      reviewedGrants === undefined ||
      grantSourcesDigest(workspace) === undefined ||
      reviewedGrants !== grantSourcesDigest(workspace) ||
      askOutcomeFor(agent, askCallId)?.kind !== 'pending'
    ) {
      appendStatus(
        reviewWorkspace,
        agent.session.id,
        'restart',
        'the restored ask changed while it was reviewed; the withholding stays',
      )
      return
    }
    writeQuestionReview(
      reviewWorkspace,
      goal,
      askCallId,
      digest,
      decisionDigest,
      true,
      subjectComplete ? classification : undefined,
      {
        epoch: reviewedEpoch,
        ...(reviewedGrants === undefined ? {} : { grantsDigest: reviewedGrants }),
      },
    )
    if (subjectComplete) {
      const trust = reviewTrustFor(ctx)
      trust.digests.add(digest)
      trust.classifications.set(digest, classificationFingerprint(classification))
      trust.keys.add(questionReviewKey(goal.id, askCallId, digest, decisionDigest, classification))
    }
    const currentGoal = readGoal(agent)
    if (currentGoal === undefined || currentGoal.phase !== 'active') return
    const assumption = recordPendingAssumption(
      ctx,
      agent,
      resolved,
      currentGoal,
      askCallId,
      reviewWorkspace,
      effectiveDefaultOnPending(),
    )
    if (assumption !== undefined) {
      clearWithholding(reviewWorkspace, agent.session.id, ['pending-decision'], askCallId)
      appendStatus(
        reviewWorkspace,
        agent.session.id,
        'restart',
        're-reviewed the restored ask and confirmed the declared default',
      )
    } else {
      appendStatus(
        reviewWorkspace,
        agent.session.id,
        'restart',
        'the restored ask stays withheld: no admissible default was confirmed',
      )
    }
  }

  /**
   * Hold an armed or disarmed goal whose restart found an unresolved pending ask.
   * An armed goal is disarmed before the withholding is written, and stays
   * disarmed until the fresh review succeeds. Returns true when reconciliation
   * must stop for now.
   */
  function startRestartAssumptionReview(agent: Agent, state: AgentState, goal: GoalView): boolean {
    const workspace = stateWorkspaceFor(ctx, agent)
    // A restored ask belongs to the current goal only when it was dispatched inside
    // the goal's lifetime; an ask from before adoption or a cleared goal is unrelated.
    const lifetime = goalLifetimeStart(agent, goal.id)
    const unresolved = pendingAskCalls(agent).filter(
      (callId) =>
        askCallEventIndex(agent, callId) >= lifetime &&
        trustedAssumptionFor(ctx, goal, callId, undefined, workspace) === undefined,
    )
    if (unresolved.length === 0) return false
    // The durable write below can fail; the reconstructed waits stay in memory so
    // the watchdog and the reconciler cannot resume while the question is unanswered.
    refreshPendingAskHolds(agent, state)
    if (state.restartReviewPending) return true
    if (goal.activation === 'armed') {
      let disarmed = false
      try {
        ctx.goals.disarm(agent)
        disarmed = readGoal(agent)?.activation !== 'armed'
      } catch {
        disarmed = false
      }
      if (!disarmed) {
        writeWithholding(
          workspace,
          agent.session.id,
          'fault',
          'the armed goal could not be disarmed before the restored-ask review',
          { goalId: goal.id, revision: goal.revision },
        )
        appendStatus(
          workspace,
          agent.session.id,
          'restart',
          'the armed goal could not be disarmed for the restored-ask review',
        )
        terminate(
          agent,
          state,
          goal,
          'restart',
          'the armed goal could not be disarmed before the restored-ask review',
          'resume manually with /goal resume after fixing the goal service',
        )
        return true
      }
    }
    const reviewable: string[] = []
    let directHeld = false
    for (const callId of unresolved) {
      const events = sessionEvents(agent)
      let index = -1
      for (const [cursor, event] of events.entries()) {
        if (event.type === 'tool/call' && event.data.name === ASK_USER_QUESTION_TOOL) {
          if (String(event.data.callId) === callId) {
            index = cursor
            break
          }
        }
      }
      const direct = index >= 0 && turnWasDirectUser(agent, index)
      if (state.restartReviewed.has(callId)) continue
      if (readWithholding(workspace, agent.session.id) === undefined) {
        writeWithholding(
          workspace,
          agent.session.id,
          'pending-decision',
          `a timed question (${bound(callId, 80)}) is pending after a restart with no recorded outcome`,
          { goalId: goal.id, revision: goal.revision, subject: callId },
        )
      }
      // Each restored ask is classified on its own: a direct-user ask stays held
      // without a review while an eligible agent-initiated ask is still reviewed.
      if (direct) {
        directHeld = true
        continue
      }
      reviewable.push(callId)
    }
    if (directHeld) {
      appendStatus(
        workspace,
        agent.session.id,
        'restart',
        'a direct-user ask stays withheld without a review charge',
      )
    }
    if (reviewable.length === 0) return directHeld
    state.restartReviewPending = true
    // Re-apply the restart table after the asynchronous review: a successful
    // review must not skip resumeAfterRestart or a durable terminal plan.
    const settleReview = (): void => {
      state.restartReviewPending = false
      state.restartPolicyPending = true
      refreshPendingAskHolds(agent, state)
      if (state.pendingAskHolds.size === 0) {
        state.restartPending = true
      } else {
        const next = state.pendingAskHolds.values().next().value
        if (next !== undefined) {
          writeWithholding(
            workspace,
            agent.session.id,
            'pending-decision',
            `a timed question (${bound(next, 80)}) is pending after a restart with no recorded outcome`,
            { goalId: goal.id, revision: goal.revision, subject: next },
          )
        }
        // The write may have failed; the in-memory hold is the fail-safe.
        state.restartHold = true
      }
      schedule(agent, state)
    }
    void (async () => {
      try {
        for (const callId of reviewable) {
          const current = readGoal(agent)
          // The queue belongs to the goal it was built for: a replacement goal
          // neither inherits its asks nor pays for their review.
          if (current === undefined || current.phase !== 'active' || current.id !== goal.id) break
          if (askCallEventIndex(agent, callId) < goalLifetimeStart(agent, goal.id)) continue
          await reviewRestoredAsk(agent, current, callId, workspace)
          state.restartReviewed.add(callId)
        }
      } finally {
        settleReview()
      }
    })().catch(settleReview)
    return true
  }

  /** Restart vetoes that hold for active and blocked goals alike. */
  function restartVetoes(agent: Agent, state: AgentState): boolean {
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    if (invalidStateRecord(workspace, sessionId) !== undefined) return true
    if (readStopMarker(workspace, sessionId) !== undefined) return true
    if (unreleasedStopInLog(agent, resolved.resumeAfterUserStop === 'never')) return true
    const withholding = readWithholding(workspace, sessionId)
    if (withholding !== undefined) {
      if (withholding.reason === 'budget' && state.resumes < resolved.maxSessionResumes) {
        clearWithholding(workspace, sessionId, ['budget'])
      } else {
        return true
      }
    }
    return readKnownClear(workspace, sessionId) === undefined
  }

  /**
   * Withhold on a safety record that exists but cannot be read: name it in the
   * durable fault and drop known-clear so no restart reads the session as safe.
   * A readable kill switch is never overwritten.
   */
  function withholdUnreadableRecord(
    agent: Agent,
    goal: GoalView,
    workspace: string,
    invalid: string,
  ): void {
    const sessionId = agent.session.id
    if (readWithholding(workspace, sessionId) === undefined) {
      writeWithholding(workspace, sessionId, 'fault', `the ${invalid} record is unreadable`, {
        goalId: goal.id,
        revision: goal.revision,
      })
    }
    invalidateKnownClear(workspace, sessionId)
    appendStatus(workspace, sessionId, 'withholding', `unreadable ${invalid} record`)
  }

  /**
   * Drop one recovery claim and the records that name its subject, with no
   * notice, block, or counter move.
   */
  function retireRecoveryClaim(agent: Agent, claim: RecoveryClaimRecord): void {
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    removeStateRecord(recoveryClaimPath(workspace, sessionId))
    const withholding = readWithholding(workspace, sessionId)
    if (withholding?.reason === 'fault' && withholding.goalId === claim.goalId) {
      removeStateRecord(withholdingPath(workspace, sessionId))
    }
    const operation = readPendingOperation(workspace, sessionId)
    if (operation?.goalId === claim.goalId) {
      // The journal is the only durable proof that the session slot was spent:
      // clear it only once a readable ledger includes the charge. An identity-
      // only legacy journal cannot prove that and stays ambiguous.
      const consumed = readConsumed(workspace, sessionId)
      const covered =
        operation.legacy !== true &&
        (operation.paid !== true ||
          (consumed !== undefined &&
            consumed.resumes >= operation.resumes &&
            Object.entries(operation.extensions).every(
              ([goalId, count]) => (consumed.extensions[goalId] ?? 0) >= count,
            )))
      if (covered) clearPendingOperation(workspace, sessionId)
    }
    appendStatus(
      workspace,
      sessionId,
      'recovery',
      'retired an obsolete recovery claim from a cleared or replaced goal',
    )
  }

  /**
   * Keep an open claim whose goal could not be read and withhold until a later
   * read can verify it: a failed lookup is not evidence that the goal was cleared.
   */
  function withholdUnverifiedClaim(agent: Agent, claim: RecoveryClaimRecord): void {
    const workspace = stateWorkspaceFor(ctx, agent)
    writeWithholding(
      workspace,
      agent.session.id,
      'fault',
      'the current goal could not be read, so the open recovery claim could not be verified',
      { goalId: claim.goalId, revision: claim.revision },
    )
    appendStatus(
      workspace,
      agent.session.id,
      'withholding',
      'the goal lookup failed; the open recovery claim is kept',
    )
  }

  /**
   * A claim names the goal it was made for. Once the caller's successful lookup
   * shows that goal was cleared (undefined) or replaced, the claim is retired:
   * the replacement inherits no failure, block, or counter move. An in-place
   * edit keeps the same goal id, so its claim still surfaces one visible
   * failure. An undefined goal may also mean the lookup failed, so the claim is
   * kept and withheld instead of being deleted on unverified evidence.
   */
  function retireReplacedRecoveryClaim(
    agent: Agent,
    claim: RecoveryClaimRecord,
    current: GoalView | undefined,
  ): boolean {
    if (current === undefined) {
      withholdUnverifiedClaim(agent, claim)
      return true
    }
    if (current.id === claim.goalId) return false
    retireRecoveryClaim(agent, claim)
    return true
  }

  function restartAllowsResume(agent: Agent, state: AgentState, goal: GoalView): boolean {
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    // An unreadable safety record is not evidence of safety: withhold and repair
    // the most dangerous boot state instead of treating the file as absent.
    const invalid = invalidStateRecord(workspace, sessionId)
    if (invalid !== undefined) {
      withholdUnreadableRecord(agent, goal, workspace, invalid)
      return false
    }
    // A counter hold vetoes every restart resume, including a verified
    // compaction claim that resumes through its own path below.
    if (counterHoldBlocks(agent, state)) return false
    const claim = readRecoveryClaim(workspace, sessionId)
    const settledTurn = settledTurnOf(agent)
    // A user Stop during the crash window wins over any claim.
    if (
      readStopMarker(workspace, sessionId) !== undefined ||
      unreleasedStopInLog(agent, resolved.resumeAfterUserStop === 'never')
    ) {
      if (claim !== undefined) removeStateRecord(recoveryClaimPath(workspace, sessionId))
      state.suppression ??= {
        cause: 'user-stop-never',
        terminal: false,
        detail: 'an unreleased Stop is recorded in the session log',
      }
      return false
    }
    // The durable checkpoint is the backstop when both withholding writes failed,
    // but only a checkpoint from the current goal's lifetime can veto it.
    const lifetime = goalLifetimeStart(agent, goal.id)
    const durablePlan =
      settledTurn === undefined || !checkpointCallAfter(agent, lifetime)
        ? undefined
        : latestCheckpointPlan(agent, settledTurn, workspace, currentEpoch(ctx, goal, workspace))
    if (durablePlan !== undefined) {
      const stop = planStop(durablePlan)
      if (stop !== undefined) {
        const reason: WithholdingReason =
          stop.cause === 'checkpoint-done' ? 'done' : 'user_decision'
        writeWithholding(workspace, sessionId, reason, stop.detail, {
          goalId: goal.id,
          revision: goal.revision,
          ...(durablePlan.bottleneckId === undefined ? {} : { subject: durablePlan.bottleneckId }),
        })
        // The in-memory hold covers a read-only state directory until the user
        // writes again; the watchdog must not treat the missing file as safe.
        state.suppression = { cause: stop.cause, terminal: false, detail: stop.detail }
        state.restartHold = true
        appendStatus(workspace, sessionId, 'withholding', 'the durable checkpoint vetoes a restart')
        if (claim !== undefined) removeStateRecord(recoveryClaimPath(workspace, sessionId))
        return false
      }
    }
    const withholding = readWithholding(workspace, sessionId)
    if (withholding !== undefined) {
      if (withholding.reason === 'budget' && state.resumes < resolved.maxSessionResumes) {
        clearWithholding(workspace, sessionId, ['budget'])
        appendStatus(
          workspace,
          sessionId,
          'withholding',
          'released the budget withholding after a raise',
        )
      } else if (releaseAckedHold(agent, state, goal, withholding)) {
        // The replayable owner acknowledgment covers this hold; every remaining
        // wait was rechecked, so the restart table may arm the goal again.
        state.restartHold = false
      } else {
        if (claim !== undefined) removeStateRecord(recoveryClaimPath(workspace, sessionId))
        return false
      }
    }
    if (readKnownClear(workspace, sessionId) === undefined) {
      writeWithholding(
        workspace,
        sessionId,
        'fault',
        'a restored session had no known-clear state',
        {
          goalId: goal.id,
          revision: goal.revision,
        },
      )
      appendStatus(workspace, sessionId, 'withholding', 'missing state on restart')
      if (claim !== undefined) removeStateRecord(recoveryClaimPath(workspace, sessionId))
      return false
    }
    if (claim !== undefined) {
      // A claim whose subject goal was cleared or replaced belongs to no live
      // goal; a same-id revision or turn mismatch still blocks visibly.
      if (claim.goalId !== goal.id) {
        retireReplacedRecoveryClaim(agent, claim, goal)
        return false
      }
      // A claim is replayable only for the exact goal revision and settled turn
      // that produced it; an unverifiable claim blocks instead of rearming.
      if (
        claim.revision !== goal.revision ||
        settledTurn === undefined ||
        claim.turn !== settledTurn
      ) {
        if (claim.phase === 'compacted' && resumeEventCommitted(agent, goal.id, claim.revision)) {
          // The resume committed before the crash; the claim is already settled.
          removeStateRecord(recoveryClaimPath(workspace, sessionId))
          appendStatus(workspace, sessionId, 'recovery', 'the claimed resume already committed')
          return false
        }
        writeWithholding(
          workspace,
          sessionId,
          'fault',
          'an interrupted compaction recovery does not match the restored goal',
          { goalId: goal.id, revision: goal.revision },
        )
        if (
          terminate(
            agent,
            state,
            goal,
            'restart',
            'an interrupted compaction recovery could not be verified after the restart',
            'review the goal and resume with /goal resume',
          )
        ) {
          // The unverified claim stays behind a rejected block: it is the only
          // durable evidence that the restored goal may not re-arm.
          removeStateRecord(recoveryClaimPath(workspace, sessionId))
        }
        return false
      }
      if (!resolved.recovery.enabled) {
        writeWithholding(workspace, sessionId, 'fault', 'compaction recovery is disabled', {
          goalId: goal.id,
          revision: goal.revision,
        })
        if (
          terminate(
            agent,
            state,
            goal,
            'restart',
            'compaction recovery is disabled for the restored claim',
            'enable recovery or resume the goal manually',
          )
        ) {
          removeStateRecord(recoveryClaimPath(workspace, sessionId))
        }
        return false
      }
      if (
        goal.roundsStarted >= goal.maxGoalRounds ||
        goal.roundsStarted >= resolved.hardMaxGoalRounds
      ) {
        writeWithholding(
          workspace,
          sessionId,
          'fault',
          'the round cap is exhausted and recovery does not bypass it',
          { goalId: goal.id, revision: goal.revision },
        )
        if (
          terminate(
            agent,
            state,
            goal,
            'restart',
            'the round cap is exhausted and recovery does not bypass it',
            'raise the goal round cap with the goal tool, then resume with /goal resume',
          )
        ) {
          removeStateRecord(recoveryClaimPath(workspace, sessionId))
        }
        return false
      }
      if (claim.phase === 'compacted' && resolved.resumeAfterRestart !== false) {
        const resumed = resumeWithRetry(agent, goal)
        if (resumed !== undefined) {
          removeStateRecord(recoveryClaimPath(workspace, sessionId))
          appendStatus(
            workspace,
            sessionId,
            'recovery',
            'resumed a verified compaction after restart',
          )
          deliverNotice(
            agent,
            `Goal continuity resumed the goal after a verified compaction recovery. Automatic resume ${state.resumes} of ${resolved.maxSessionResumes} for this session.`,
            'goal-continuity: recovered after restart',
          )
        } else {
          // One refused resume must not block the verified recovery: the ladder
          // refunds the refused attempt, retries with a changed route, and
          // charges its own slot.
          retryOrBlock(
            agent,
            state,
            goal,
            'agent-error',
            'a verified compaction recovery could not resume the goal after the restart',
          )
        }
      } else {
        appendStatus(
          workspace,
          sessionId,
          'recovery',
          'an interrupted recovery claim cannot be verified',
        )
        if (
          terminate(
            agent,
            state,
            goal,
            'agent-error',
            'an interrupted compaction recovery could not be verified after the restart',
            'review the goal and resume with /goal resume',
          )
        ) {
          removeStateRecord(recoveryClaimPath(workspace, sessionId))
        } else {
          appendStatus(
            workspace,
            sessionId,
            'recovery',
            'the block that withholds the unverified recovery was rejected; the claim is kept',
          )
        }
      }
      return false
    }
    if (resolved.resumeAfterRestart === false) {
      state.restartHold = true
      appendStatus(
        workspace,
        sessionId,
        'restart',
        'resumeAfterRestart is false; waiting for a user event',
      )
      return false
    }
    return true
  }

  /** Start the claimed compaction once the driver has returned the agent to idle. */
  function startRecovery(agent: Agent, state: AgentState): void {
    const cause = state.recoveryCause
    if (cause === undefined || !state.recoveryPending) return
    state.recoveryPending = false
    state.recoveryCause = undefined
    // Start in the idle notification itself so maintenance is acquired while
    // the driver is still idle; a busy rejection re-arms the next idle retry.
    void runRecovery(agent, state, cause)
      .catch(() => undefined)
      .finally(() => {
        if (!state.recoveryPending) state.recovering = false
      })
  }

  /** Schedule the one claimed compaction recovery for a terminal agent stop. */
  function scheduleRecovery(agent: Agent, state: AgentState, cause: StopCause): void {
    if (!isRootAgent(agent) || state.recovering) return
    state.recovering = true
    state.recoveryPending = true
    state.recoveryCause = cause
    const goal = readGoal(agent)
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    if (goal !== undefined && goal.phase === 'active') {
      // Persist the originating identity before waiting for idle, so an edit or
      // a restart in the gap cannot be mistaken for the settled turn.
      const claim: RecoveryClaimRecord = {
        version: 1,
        goalId: goal.id,
        revision: goal.revision,
        turn: state.turn ?? 0,
        cause,
        phase: 'claimed',
        at: new Date().toISOString(),
      }
      if (!writeStateRecord(recoveryClaimPath(workspace, sessionId), claim)) {
        state.recoveryPending = false
        state.recoveryCause = undefined
        state.recovering = false
        recoveryFailure(agent, state, goal, cause, 'the recovery claim could not be written')
        return
      }
    }
    // The driver still owns a running agent at turn/end; maintenance would be
    // rejected, so wait for the idle status event and compact there.
    if ((agent as { status?: string }).status !== 'running') startRecovery(agent, state)
  }

  /**
   * One failed recovery: write the fault, block visibly, and release the claim
   * only once the block is durable, so a rejected block cannot hide the claim.
   */
  function recoveryFailure(
    agent: Agent,
    state: AgentState,
    goal: GoalView,
    cause: StopCause,
    detail: string,
  ): void {
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    // A failure raised while the claim's subject is already cleared or replaced
    // belongs to no live goal: retire it without a notice, block, or counter move.
    const claim = readRecoveryClaim(workspace, sessionId)
    if (claim !== undefined && retireReplacedRecoveryClaim(agent, claim, goal)) return
    writeWithholding(workspace, sessionId, 'fault', detail, {
      goalId: goal.id,
      revision: goal.revision,
    })
    appendStatus(workspace, sessionId, 'recovery', detail)
    // The claim is the durable guard: a rejected block must not delete it.
    if (
      terminate(agent, state, goal, cause, detail, 'review the goal and resume with /goal resume')
    ) {
      removeStateRecord(recoveryClaimPath(workspace, sessionId))
    }
  }

  /** Wake the driver for one diagnostic turn; a disposed agent fails open. */
  function wake(agent: Agent, text: string, summary: string): void {
    try {
      agent.followup(createNotice(text, summary))
    } catch {
      // A disposed agent cannot be woken; the visible block is the fallback.
    }
  }

  /** The wall question id and options the steer requires. */
  const WALL_DECISION_ID = 'wall-route'
  function wallOptions(): string[] {
    return [
      'Continue on the narrowed route (Recommended)',
      'Switch to a fresh worker route',
      'Stop and report the remaining work',
    ]
  }

  /**
   * At the retry bound, steer one wall-question requirement instead of blocking.
   * The model asks 2-4 options with one recommended reversible default; the
   * ordinary 300-second assumption then applies.
   */
  function steerWallQuestion(
    agent: Agent,
    state: AgentState,
    goal: GoalView,
    cause: StopCause,
    detail: string,
  ): void {
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    removeStateRecord(recoveryClaimPath(workspace, sessionId))
    clearPendingOperation(workspace, sessionId)
    const options = wallOptions()
    wallSteersFor(ctx).set(goal.id, {
      phase: 'steered',
      // The followup starts the next turn, which must ask the wall question.
      turn: (state.turn ?? 0) + 1,
      options,
      at: Date.now(),
    })
    // Disarm before the wake so no unchanged automatic round races the ask.
    if (goal.phase === 'active' && goal.activation === 'armed') {
      try {
        ctx.goals.disarm(agent)
      } catch {
        // Fail open: the steer still names the only allowed route.
      }
    }
    appendStatus(
      workspace,
      sessionId,
      'wall',
      `the changed-route retry bound was reached after ${causeLabel(cause)}; one wall question is required`,
    )
    wake(
      agent,
      `Goal continuity reached the changed-route retry bound after ${causeLabel(cause)}. Ask one wall question with id "${WALL_DECISION_ID}", 2-4 options, and one Recommended reversible default: ${options.join('; ')}. ${detail} A pending recommended default continues the work.`,
      'goal-continuity: wall question required',
    )
  }

  /**
   * A failed compaction or resume retries with a changed-route directive up to
   * `recovery.maxContinuityStops`; 0 keeps the immediate block. The count is
   * keyed by goal id and persists across resumes and revisions.
   */
  function retryOrBlock(
    agent: Agent,
    state: AgentState,
    goal: GoalView,
    cause: StopCause,
    detail: string,
  ): void {
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    clearPendingOperation(workspace, sessionId)
    // A user Stop owns the settlement and must not be retried.
    if (readStopMarker(workspace, sessionId) !== undefined) {
      removeStateRecord(recoveryClaimPath(workspace, sessionId))
      return
    }
    const bound = resolved.recovery.maxContinuityStops
    const attempts = recoveryRetriesFor(ctx).get(goal.id) ?? 0
    if (bound <= 0) {
      recoveryFailure(agent, state, goal, cause, detail)
      return
    }
    if (attempts >= bound) {
      const wall = wallSteersFor(ctx).get(goal.id)
      if (wall === undefined) {
        steerWallQuestion(agent, state, goal, cause, detail)
        return
      }
      const dispatched = wall.phase === 'dispatched' || wallAskDispatched(agent, wall)
      wallSteersFor(ctx).delete(goal.id)
      if (
        terminate(
          agent,
          state,
          goal,
          cause,
          dispatched
            ? `a terminal stop recurred after the wall question without an effective round; options: ${(wall.dispatchedOptions ?? wall.options).join('; ')}`
            : `the wall-question steer failed: the steered turn settled without a dispatched ask; options: ${(wall.dispatchedOptions ?? wall.options).join('; ')}`,
          'answer the wall question, or resume manually with /goal resume',
        )
      ) {
        removeStateRecord(recoveryClaimPath(workspace, sessionId))
      }
      return
    }
    const nextAttempt = attempts + 1
    const current = readGoal(agent) ?? goal
    // A changed-route retry is an automatic resume: it uses the same durable
    // reservation and session budget as every other resume.
    const paid = hasPaidResume(agent, state, current)
    if (!paid && state.resumes >= resolved.maxSessionResumes) {
      removeStateRecord(recoveryClaimPath(workspace, sessionId))
      stopForBudget(agent, state, current, cause)
      return
    }
    const target = paid ? state.resumes : state.resumes + 1
    if (!paid) {
      if (
        !writePendingOperation(workspace, sessionId, 'resume', current.id, current.revision, {
          resumes: target,
          extensions: state.extensions,
        })
      ) {
        recoveryFailure(
          agent,
          state,
          goal,
          cause,
          'the retry resume reservation could not be written',
        )
        return
      }
      if (!writeConsumed(workspace, sessionId, target, state.extensions)) {
        clearPendingOperation(workspace, sessionId)
        recoveryFailure(
          agent,
          state,
          goal,
          cause,
          'the retry resume reservation could not be charged',
        )
        return
      }
      state.resumes = target
    }
    recoveryRetriesFor(ctx).set(goal.id, nextAttempt)
    const next =
      state.turn === null
        ? undefined
        : latestCheckpointPlan(agent, state.turn, workspace, currentEpoch(ctx, current, workspace))
            ?.next
    const resumed = resumeWithRetry(agent, current)
    if (resumed === undefined) {
      recoveryRetriesFor(ctx).delete(goal.id)
      if (!paid) {
        state.resumes = target - 1
        writeConsumed(workspace, sessionId, state.resumes, state.extensions)
      }
      clearPendingOperation(workspace, sessionId)
      writeWithholding(
        workspace,
        sessionId,
        'fault',
        `the changed-route retry could not resume the goal: ${detail}`,
        { goalId: goal.id, revision: goal.revision },
      )
      appendStatus(
        workspace,
        sessionId,
        'recovery',
        `the changed-route retry could not resume: ${detail}`,
      )
      if (
        terminate(
          agent,
          state,
          goal,
          cause,
          `the changed-route retry could not resume the goal (${detail})`,
          'review the goal and resume with /goal resume',
        )
      ) {
        removeStateRecord(recoveryClaimPath(workspace, sessionId))
      }
      return
    }
    clearPendingOperation(workspace, sessionId)
    removeStateRecord(recoveryClaimPath(workspace, sessionId))
    appendStatus(
      workspace,
      sessionId,
      'recovery',
      `changed-route retry ${nextAttempt} of ${bound} after ${causeLabel(cause)}: ${detail}`,
    )
    deliverNotice(
      agent,
      `Goal continuity retried after ${causeLabel(cause)} instead of blocking (retry ${nextAttempt} of ${bound}). Changed route: do not restate the previous attempt; execute ${next ?? 'the next concrete step'}.`,
      `goal-continuity: retried after ${causeLabel(cause)}`,
    )
  }

  /** Whether the steered turn dispatched the required wall question successfully. */
  function wallAskDispatched(agent: Agent, wall: WallSteer): boolean {
    const events = sessionEvents(agent)
    for (const [index, event] of events.entries()) {
      if (
        event.type !== 'tool/call' ||
        event.data.name !== ASK_USER_QUESTION_TOOL ||
        event.data.turn !== wall.turn
      ) {
        continue
      }
      const questions = askedQuestions(event.data.arguments)
      const question = questions?.get(WALL_DECISION_ID)
      if (question === undefined) continue
      // Exactly the one wall question, with the full set of required choices.
      if (questions?.size !== 1) continue
      const labels = (question.options ?? []).map((option) => option.label)
      const recommended = labels.filter((label) => /\(\s*recommended\s*\)/iu.test(label))
      if (labels.length !== wall.options.length) continue
      if (!wall.options.every((label) => labels.includes(label))) continue
      if (recommended.length !== 1 || recommended[0] !== wall.options[0]) continue
      const callId = String(event.data.callId)
      for (let cursor = index + 1; cursor < events.length; cursor += 1) {
        const result = events[cursor]
        if (
          result?.type !== 'tool/result' ||
          String(result.data.message.toolCallId) !== callId ||
          result.data.message.isError === true
        ) {
          continue
        }
        const text = toolResultText(result)
        if (askResultIsPending(text, callId) || answerItems(text) !== undefined) {
          // The steered choices stay immutable; retain the dispatched order separately.
          wall.dispatchedOptions = labels
          return true
        }
        return false
      }
    }
    return false
  }

  /** Block once when the steered turn settles without its wall question. */
  function settleWallSteer(agent: Agent, state: AgentState, reason: TurnEndReason): boolean {
    if (wallSteersFor(ctx).size === 0) return false
    const goal = readGoal(agent)
    if (goal === undefined) return false
    const wall = wallSteersFor(ctx).get(goal.id)
    if (wall === undefined || state.turn === null || state.turn < wall.turn) return false
    if (wallAskDispatched(agent, wall)) {
      wall.phase = 'dispatched'
      return false
    }
    wallSteersFor(ctx).delete(goal.id)
    terminate(
      agent,
      state,
      goal,
      'agent-error',
      `the wall-question steer failed: the steered turn settled without a dispatched ask (${reason.kind}); options: ${(wall.dispatchedOptions ?? wall.options).join('; ')}`,
      'resume manually with /goal resume after fixing the blocker',
    )
    return true
  }

  /** A terminal stop vetoed by its own settled evidence: one notice, no evidence notice. */
  function recoveryVeto(
    agent: Agent,
    state: AgentState,
    goal: GoalView,
    cause: StopCause,
    veto: EvidenceStop,
  ): void {
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    writeWithholding(workspace, sessionId, veto.reason, veto.detail, {
      goalId: goal.id,
      revision: goal.revision,
      ...(veto.subject === undefined ? {} : { subject: veto.subject }),
    })
    appendStatus(workspace, sessionId, 'recovery', `vetoed: ${veto.detail}`)
    if (
      terminate(
        agent,
        state,
        goal,
        cause,
        `the terminal stop cannot resume because ${veto.detail}`,
        'answer or withdraw the decision, or record a resumable work_checkpoint, then resume with /goal resume',
      )
    ) {
      removeStateRecord(recoveryClaimPath(workspace, sessionId))
    }
  }

  /** Whether maintenance cancellation was a user Stop rather than a compaction fault. */
  function compactionWasCancelled(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) return false
    const name = (error as { readonly name?: unknown }).name
    const code = (error as { readonly code?: unknown }).code
    return (
      code === 'cancelled' &&
      (name === 'ManualCompactionError' ||
        /manual|compaction/iu.test(typeof name === 'string' ? name : ''))
    )
  }

  /** A busy driver is a retry, not a recovery fault. */
  function compactionWasBusy(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) return false
    const name = (error as { readonly name?: unknown }).name
    const code = (error as { readonly code?: unknown }).code
    return (
      code === 'busy' ||
      code === 'AGENT_BUSY' ||
      name === 'AgentRunningError' ||
      name === 'AgentBusyError'
    )
  }

  /** The goal a claimed recovery may settle; undefined when it changed or stopped. */
  function recoveryClaimGoal(
    agent: Agent,
    state: AgentState,
    claim: RecoveryClaimRecord,
  ): GoalView | undefined {
    const current = readGoal(agent)
    if (current === undefined || current.phase !== 'active') return undefined
    if (current.id !== claim.goalId || current.revision !== claim.revision) return undefined
    if (state.turn !== claim.turn) return undefined
    return current
  }

  async function runRecovery(agent: Agent, state: AgentState, cause: StopCause): Promise<void> {
    const goal = readGoal(agent)
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    // A claim whose subject goal was cleared or replaced has nothing to settle;
    // retire it before a recovery failure or mutation can reach a healthy goal.
    const openClaim = readRecoveryClaim(workspace, sessionId)
    if (openClaim !== undefined && retireReplacedRecoveryClaim(agent, openClaim, goal)) return
    if (goal === undefined || goal.phase !== 'active') return
    // A safety record that exists but cannot be read is not an absent veto: a
    // failed done-plan, claim, or counter read must withhold, never resume past it.
    const invalid = invalidStateRecord(workspace, sessionId)
    if (invalid !== undefined) {
      withholdUnreadableRecord(agent, goal, workspace, invalid)
      terminate(
        agent,
        state,
        goal,
        cause,
        `the ${invalid} record is unreadable, so the recovery cannot verify its vetoes`,
        'review the goal and resume with /goal resume',
      )
      return
    }
    // A user Stop owns this turn; it also releases any crash-window claim.
    if (readStopMarker(workspace, sessionId) !== undefined) {
      removeStateRecord(recoveryClaimPath(workspace, sessionId))
      return
    }
    // Replaying the recovery journal would delete the only proof of its charge
    // before the counters are durable. The retry lands them first, or it fails.
    if (counterHoldBlocks(agent, state)) {
      recoveryFailure(
        agent,
        state,
        goal,
        cause,
        'the resume counters could not be read or persisted, so the recovery cannot resume',
      )
      return
    }
    // A late answer plus its amendment releases the wait before recovery vetoes it.
    if (state.turn !== null) releaseForPlan(ctx, agent, state)
    if (!resolved.recovery.enabled) {
      recoveryFailure(agent, state, goal, cause, 'compaction recovery is disabled')
      return
    }
    if (state.resumes >= resolved.maxSessionResumes && !hasPaidResume(agent, state, goal)) {
      removeStateRecord(recoveryClaimPath(workspace, sessionId))
      stopForBudget(agent, state, goal, cause)
      return
    }
    if (
      goal.roundsStarted >= goal.maxGoalRounds ||
      goal.roundsStarted >= resolved.hardMaxGoalRounds
    ) {
      recoveryFailure(
        agent,
        state,
        goal,
        cause,
        `the round cap (${Math.min(goal.maxGoalRounds, resolved.hardMaxGoalRounds)}) is exhausted and recovery does not bypass it`,
      )
      return
    }
    // A decision or done stop already persisted from an earlier turn vetoes this
    // terminal recovery even when the terminal policy owns the notice.
    const persisted = readWithholding(workspace, sessionId)
    if (persisted !== undefined) {
      recoveryVeto(agent, state, goal, cause, {
        cause,
        reason: persisted.reason,
        detail: persisted.detail,
        ...(persisted.subject === undefined ? {} : { subject: persisted.subject }),
      })
      return
    }
    preventPause(agent)
    // Terminal evidence vetoes the resume even when the terminal policy owns the notice.
    const veto = state.turn === null ? undefined : evidenceStop(agent, state, state.turn, true)
    if (veto !== undefined) {
      recoveryVeto(agent, state, goal, cause, veto)
      return
    }
    // A dispatched wall question that produced no effective round is the last
    // resort: block with its options before any recovery resume path.
    const wall = wallSteersFor(ctx).get(goal.id)
    if (wall !== undefined && wallAskDispatched(agent, wall)) {
      wallSteersFor(ctx).delete(goal.id)
      if (
        terminate(
          agent,
          state,
          goal,
          cause,
          `a terminal stop recurred after the wall question without an effective round; options: ${(wall.dispatchedOptions ?? wall.options).join('; ')}`,
          'answer the wall question, or resume manually with /goal resume',
        )
      ) {
        removeStateRecord(recoveryClaimPath(workspace, sessionId))
      }
      return
    }
    const turn = state.turn ?? 0
    const claim = readRecoveryClaim(workspace, sessionId)
    if (
      claim === undefined ||
      claim.goalId !== goal.id ||
      claim.revision !== goal.revision ||
      claim.turn !== turn ||
      claim.phase !== 'claimed'
    ) {
      recoveryFailure(
        agent,
        state,
        goal,
        cause,
        'the recovery claim no longer matches the settled goal and turn',
      )
      return
    }
    const compaction = optionalService<CompactionRuntime>(ctx, 'compaction')
    if (compaction === undefined || typeof compaction.compactNow !== 'function') {
      retryOrBlock(
        agent,
        state,
        goal,
        cause,
        'compaction is unavailable, so the context cannot be repaired before the resume',
      )
      return
    }
    let result: unknown
    try {
      result = await compaction.compactNow(agent, new AbortController().signal)
    } catch (error) {
      if (compactionWasBusy(error)) {
        state.recovering = true
        state.recoveryPending = true
        state.recoveryCause = cause
        appendStatus(workspace, sessionId, 'recovery', 'the driver was busy; waiting for idle')
        return
      }
      if (compactionWasCancelled(error)) {
        const causeKind = (error as { readonly cause?: { readonly kind?: unknown } }).cause?.kind
        const userStop = causeKind === 'user' || readStopMarker(workspace, sessionId) !== undefined
        if (!userStop) {
          // Agent disposal aborts maintenance with the same cancellation code;
          // keep the interrupted claim for the next boot instead of inventing a Stop.
          appendStatus(workspace, sessionId, 'recovery', 'maintenance was interrupted')
          return
        }
        // Manual maintenance cancellation is a user Stop, not a compaction fault.
        if (!writeStopMarker(agent, workspace, goal.id, goal.revision)) {
          writeWithholding(
            workspace,
            sessionId,
            'fault',
            'the Stop marker could not be written after a cancelled compaction',
            { goalId: goal.id, revision: goal.revision },
          )
        }
        removeStateRecord(recoveryClaimPath(workspace, sessionId))
        state.suppression = {
          cause: 'user-stop-never',
          terminal: false,
          detail: 'the user cancelled compaction during the recovery',
        }
        appendStatus(workspace, sessionId, 'stop', 'user cancelled compaction')
        return
      }
      // A compaction error must settle the same claim it started; a goal or turn
      // replaced while it ran is never retried under the old claim.
      const settled = recoveryClaimGoal(agent, state, claim)
      if (settled === undefined) {
        // A replaced goal is not blocked by the old claim; an in-place goal change
        // still surfaces one visible recovery failure.
        const current = readGoal(agent)
        if (current !== undefined && current.id === claim.goalId) {
          recoveryFailure(
            agent,
            state,
            current,
            cause,
            'the goal or turn changed during compaction, so the recovery cannot be verified',
          )
        } else {
          removeStateRecord(recoveryClaimPath(workspace, sessionId))
        }
        return
      }
      const veto = state.turn === null ? undefined : evidenceStop(agent, state, state.turn, true)
      if (veto !== undefined) {
        recoveryVeto(agent, state, settled, cause, veto)
        return
      }
      retryOrBlock(
        agent,
        state,
        settled,
        cause,
        `compaction failed: ${bound(errorMessage(error), 300)}`,
      )
      return
    }
    // A user Stop or pause during compaction wins and releases the claim.
    if (readStopMarker(workspace, sessionId) !== undefined) {
      removeStateRecord(recoveryClaimPath(workspace, sessionId))
      return
    }
    const current = readGoal(agent)
    if (current === undefined || current.phase !== 'active') {
      removeStateRecord(recoveryClaimPath(workspace, sessionId))
      return
    }
    if (current.id !== claim.goalId) {
      // A replacement goal inherits nothing from the obsolete claim.
      removeStateRecord(recoveryClaimPath(workspace, sessionId))
      appendStatus(
        workspace,
        sessionId,
        'recovery',
        'retired an obsolete claim from a replaced goal',
      )
      return
    }
    if (current.revision !== claim.revision || state.turn !== claim.turn) {
      recoveryFailure(
        agent,
        state,
        current,
        cause,
        'the goal or turn changed during compaction, so the recovery cannot be verified',
      )
      return
    }
    if (result === null || result === undefined) {
      const settled = recoveryClaimGoal(agent, state, claim)
      if (settled === undefined) {
        const replacement = readGoal(agent)
        if (replacement !== undefined && replacement.id === claim.goalId) {
          recoveryFailure(
            agent,
            state,
            replacement,
            cause,
            'the goal or turn changed during compaction, so the recovery cannot be verified',
          )
        } else {
          removeStateRecord(recoveryClaimPath(workspace, sessionId))
        }
        return
      }
      const veto = state.turn === null ? undefined : evidenceStop(agent, state, state.turn, true)
      if (veto !== undefined) {
        recoveryVeto(agent, state, settled, cause, veto)
        return
      }
      retryOrBlock(
        agent,
        state,
        settled,
        cause,
        'compaction found no safe range, so the context cannot be repaired',
      )
      return
    }
    const afterVeto = state.turn === null ? undefined : evidenceStop(agent, state, state.turn, true)
    if (afterVeto !== undefined) {
      recoveryVeto(agent, state, current, cause, afterVeto)
      return
    }
    const pendingResume = readPendingOperation(workspace, sessionId)
    // A committed resume already applied its mutation; retire its reservation so
    // this recovery charges its own slot instead of replaying the old charge.
    if (
      pendingResume?.kind === 'resume' &&
      pendingResume.goalId === goal.id &&
      pendingResume.revision !== goal.revision &&
      resumeEventCommitted(agent, goal.id, pendingResume.revision)
    ) {
      clearPendingOperation(workspace, sessionId)
    }
    const charged = readPendingOperation(workspace, sessionId)
    const paid =
      charged?.kind === 'resume' &&
      charged.paid === true &&
      charged.goalId === goal.id &&
      charged.revision === goal.revision
    if (paid && charged !== undefined && state.resumes < charged.resumes) {
      const extensions = new Map(Object.entries(charged.extensions))
      if (!writeConsumed(workspace, sessionId, charged.resumes, extensions)) {
        recoveryFailure(agent, state, goal, cause, 'the paid recovery reservation is unreadable')
        return
      }
      state.resumes = charged.resumes
      state.extensions = extensions
    }
    if (state.resumes >= resolved.maxSessionResumes && !paid) {
      removeStateRecord(recoveryClaimPath(workspace, sessionId))
      stopForBudget(agent, state, goal, cause)
      return
    }
    // Reserve the resume before the goal mutation so a crash cannot refund it.
    const reserved = paid ? state.resumes : state.resumes + 1
    if (!paid && !writeConsumed(workspace, sessionId, reserved, state.extensions)) {
      recoveryFailure(
        agent,
        state,
        goal,
        cause,
        'the recovery resume reservation could not be written',
      )
      return
    }
    state.resumes = reserved
    const compacted: RecoveryClaimRecord = { ...claim, phase: 'compacted' }
    if (!writeStateRecord(recoveryClaimPath(workspace, sessionId), compacted)) {
      if (!paid) {
        state.resumes = reserved - 1
        writeConsumed(workspace, sessionId, state.resumes, state.extensions)
      }
      recoveryFailure(
        agent,
        state,
        goal,
        cause,
        'the compacted recovery claim could not be recorded',
      )
      return
    }
    const resumed = resumeWithRetry(agent, current)
    clearPendingOperation(workspace, sessionId)
    if (resumed === undefined) {
      // A clean failure mutated nothing: release the claim and the reservation
      // only onto the ladder's durable block.
      if (!paid) {
        state.resumes = reserved - 1
        writeConsumed(workspace, sessionId, state.resumes, state.extensions)
      }
      retryOrBlock(
        agent,
        state,
        goal,
        cause,
        'compaction succeeded but the goal could not be resumed',
      )
      return
    }
    removeStateRecord(recoveryClaimPath(workspace, sessionId))
    appendStatus(
      workspace,
      sessionId,
      'recovery',
      `compacted and resumed after ${causeLabel(cause)}`,
    )
    deliverNotice(
      agent,
      `Goal continuity recovered after ${causeLabel(cause)}: compacted the context and resumed the goal. Automatic resume ${state.resumes} of ${resolved.maxSessionResumes} for this session; ${resolved.maxSessionResumes - state.resumes} remain.`,
      `goal-continuity: recovered after ${causeLabel(cause)}`,
    )
  }

  /** The idle watchdog: re-arm one known-clear, idle, active, disarmed goal. */
  function watchdogTick(): void {
    for (const agent of ctx.agents.list()) {
      try {
        evaluateWatchdog(agent)
      } catch {
        // The timer never fails a session.
      }
    }
  }

  function evaluateWatchdog(agent: Agent): void {
    if (!isRootAgent(agent)) return
    const state = states.get(agent)
    if (state === undefined || !state.observed || state.restartPending || state.recovering) return
    if ((agent as { status?: string }).status === 'running') return
    const goal = readGoal(agent)
    if (goal === undefined || goal.phase !== 'active' || goal.activation !== 'disarmed') return
    if (state.suppression !== null || state.restartHold) return
    // Retry a failed counter write before this idle path can spend a counter.
    if (counterHoldBlocks(agent, state)) return
    // A pending ask rebuilt from the session log outlives a failed durable write.
    refreshPendingAskHolds(agent, state)
    if (state.pendingAskHolds.size > 0) return
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    if (invalidStateRecord(workspace, sessionId) !== undefined) return
    if (readStopMarker(workspace, sessionId) !== undefined) return
    if (readWithholding(workspace, sessionId) !== undefined) return
    if (readRecoveryClaim(workspace, sessionId) !== undefined) return
    if (readKnownClear(workspace, sessionId) === undefined) return
    const idleSince = state.lastSettledAt === 0 ? mountedAt : state.lastSettledAt
    if (Date.now() - idleSince < resolved.watchdogGraceSeconds * 1000) return
    appendStatus(workspace, sessionId, 'watchdog', 'idle goal is past the grace period')
    if (state.resumes >= resolved.maxSessionResumes && !hasPaidResume(agent, state, goal)) {
      stopForBudget(agent, state, goal, 'watchdog')
      return
    }
    if (goal.roundsStarted >= goal.maxGoalRounds) {
      continueAtCap(agent, state, goal, 'watchdog')
      return
    }
    const result = resumeAndNotify(agent, state, goal, 'watchdog')
    if (result === 'exhausted') stopForBudget(agent, state, goal, 'watchdog')
    else if (result === 'failed') {
      writeWithholding(
        workspace,
        sessionId,
        'fault',
        'the idle watchdog could not resume the goal',
        { goalId: goal.id, revision: goal.revision },
      )
      notifyResumeFailure(agent, goal)
    }
  }

  if (resolved.watchdogSeconds > 0) {
    const timer = setInterval(watchdogTick, resolved.watchdogSeconds * 1000)
    ;(timer as { unref?: () => void }).unref?.()
    try {
      ctx.effect(() => () => clearInterval(timer))
    } catch {
      // A test context without effect still owns the timer for its lifetime.
    }
  }

  /** Queue one reconciliation after the current dispatch settles. */
  function schedule(agent: Agent, state: AgentState, cause?: StopCause): void {
    if (cause !== undefined && (isSpecificCause(cause) || state.cause === null)) {
      state.cause = cause
    }
    if (state.pending) return
    state.pending = true
    queueMicrotask(() => {
      state.pending = false
      if (states.get(agent) !== state) return
      const next = state.cause
      state.cause = null
      try {
        reconcile(agent, state, next)
      } catch {
        // Fail open: supervision must never fail a session.
      }
    })
  }

  /** Disarm an armed active goal before the driver's idle pause can see it. */
  function preventPause(agent: Agent): void {
    const goal = readGoal(agent)
    if (goal === undefined || goal.phase !== 'active' || goal.activation !== 'armed') return
    try {
      ctx.goals.disarm(agent)
    } catch {
      // Fail open: a rejected disarm leaves the driver's pause in place.
    }
  }

  /** Resume once, retrying once on a stale revision. */
  function resumeWithRetry(agent: Agent, goal: GoalView): GoalView | undefined {
    // Every plugin-originated resume funnels here: retry a counter hold before
    // the goal mutation, and refuse to resume while its write still fails.
    const state = states.get(agent)
    if (state !== undefined && counterHoldBlocks(agent, state)) return undefined
    // Every resume this supervisor performs is automatic, never the owner's own
    // command; the flag keeps the activation handler from acknowledging it.
    if (state !== undefined) state.autoResuming += 1
    try {
      return resumeOnce(agent, goal)
    } finally {
      if (state !== undefined) state.autoResuming -= 1
    }
  }

  /** One staged resume attempt with the existing stale-revision retry. */
  function resumeOnce(agent: Agent, goal: GoalView): GoalView | undefined {
    try {
      return ctx.goals.resume(agent, goalRef(goal))
    } catch (error) {
      if (!isStale(error)) return undefined
      const current = readGoal(agent)
      if (current === undefined) return undefined
      if (current.phase === 'active') {
        if (current.activation !== 'disarmed') return undefined
      } else if (current.phase !== 'blocked' || current.blockedReason?.code !== 'round-limit') {
        return undefined
      }
      if (current.roundsStarted >= current.maxGoalRounds) return undefined
      try {
        return ctx.goals.resume(agent, goalRef(current))
      } catch {
        return undefined
      }
    }
  }

  /** Resume and deliver exactly one notice, or report why no resume happened. */
  /** A paid resume whose interrupted mutation still needs applying. */
  function hasPaidResume(agent: Agent, state: AgentState, goal: GoalView): boolean {
    const pending = readPendingOperation(stateWorkspaceFor(ctx, agent), agent.session.id)
    return (
      pending?.kind === 'resume' &&
      pending.paid === true &&
      pending.goalId === goal.id &&
      pending.revision === goal.revision &&
      state.resumes >= pending.resumes
    )
  }

  function resumeAndNotify(
    agent: Agent,
    state: AgentState,
    goal: GoalView,
    cause: StopCause,
    extension?: { readonly from: number; readonly to: number; readonly used: number },
  ): ResumeResult {
    // A counter hold keeps every automatic resume out: replaying the reservation
    // before its counters are durable would spend the slot twice. The retry lands
    // the hold's counters first; a still-failing write keeps the hold.
    if (state.restartHold || counterHoldBlocks(agent, state)) return 'failed'
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    const pending = readPendingOperation(workspace, sessionId)
    // A committed mutation retires its reservation; a later resume charges a new
    // slot, while only an unapplied paid reservation at this revision is reused.
    if (
      pending?.kind === 'resume' &&
      pending.goalId === goal.id &&
      pending.revision !== goal.revision &&
      resumeEventCommitted(agent, goal.id, pending.revision)
    ) {
      clearPendingOperation(workspace, sessionId)
    }
    const reusable = readPendingOperation(workspace, sessionId)
    const reuse =
      reusable?.kind === 'resume' &&
      reusable.paid === true &&
      reusable.goalId === goal.id &&
      reusable.revision === goal.revision &&
      state.resumes >= reusable.resumes
    if (!reuse && state.resumes >= resolved.maxSessionResumes) return 'exhausted'
    const target = reuse ? reusable.resumes : state.resumes + 1
    if (reuse) {
      // Complete a charge that landed in the operation but not in consumed.json.
      if (state.resumes < reusable.resumes) {
        const extensions = new Map(Object.entries(reusable.extensions))
        if (!writeConsumed(workspace, sessionId, reusable.resumes, extensions)) return 'failed'
        state.resumes = reusable.resumes
        state.extensions = extensions
      }
    } else {
      if (
        !writePendingOperation(workspace, sessionId, 'resume', goal.id, goal.revision, {
          resumes: target,
          extensions: state.extensions,
        })
      ) {
        return 'failed'
      }
      // Reserve before the mutation: a crash between the two stores must not refund.
      if (!writeConsumed(workspace, sessionId, target, state.extensions)) {
        clearPendingOperation(workspace, sessionId)
        return 'failed'
      }
    }
    const resumed = resumeWithRetry(agent, goal)
    if (resumed === undefined) {
      // A clean failure mutated nothing, so the reservation is released.
      if (!reuse) writeConsumed(workspace, sessionId, state.resumes, state.extensions)
      clearPendingOperation(workspace, sessionId)
      return 'failed'
    }
    if (state.resumes < target) state.resumes = target
    clearPendingOperation(workspace, sessionId)
    appendStatus(
      workspace,
      sessionId,
      'resume',
      `resumed after ${causeLabel(cause)} (${state.resumes} of ${resolved.maxSessionResumes})`,
    )
    const remaining = resolved.maxSessionResumes - state.resumes
    const next =
      state.turn === null
        ? undefined
        : latestCheckpointPlan(agent, state.turn, workspace, currentEpoch(ctx, goal, workspace))
            ?.next
    const recommendation =
      next ??
      'make one concrete step, or record a work_checkpoint with outcome done or a user_decision bottleneck'
    const action =
      extension === undefined
        ? `resumed the goal after ${causeLabel(cause)}`
        : `extended the round cap from ${extension.from} to ${extension.to} (extension ${extension.used} of ${resolved.maxRoundExtensions}) and resumed the goal after ${causeLabel(cause)}`
    deliverNotice(
      agent,
      `Goal continuity ${action}. Automatic resume ${state.resumes} of ${resolved.maxSessionResumes} for this session; ${remaining} remain. Next: ${recommendation}.`,
      `goal-continuity: ${extension === undefined ? 'resumed' : 'extended and resumed'} after ${causeLabel(cause)}`,
    )
    return 'resumed'
  }

  /** Edit the round cap, retrying once on a stale revision. */
  function editCap(agent: Agent, goal: GoalView, expected: 'active' | 'blocked'): CapEdit {
    const attempt = (current: GoalView): CapEdit => {
      if (current.roundsStarted < current.maxGoalRounds) return { kind: 'resumable', goal: current }
      const cap = current.maxGoalRounds + resolved.roundExtension
      if (cap > resolved.hardMaxGoalRounds) return { kind: 'unavailable' }
      try {
        return {
          kind: 'edited',
          goal: ctx.goals.edit(agent, goalRef(current), { maxGoalRounds: cap }),
        }
      } catch {
        return { kind: 'failed' }
      }
    }
    if (goal.roundsStarted < goal.maxGoalRounds) return { kind: 'resumable', goal }
    const cap = goal.maxGoalRounds + resolved.roundExtension
    if (cap > resolved.hardMaxGoalRounds) return { kind: 'unavailable' }
    try {
      return { kind: 'edited', goal: ctx.goals.edit(agent, goalRef(goal), { maxGoalRounds: cap }) }
    } catch (error) {
      if (!isStale(error)) return { kind: 'failed' }
      const current = readGoal(agent)
      if (current === undefined) return { kind: 'failed' }
      if (expected === 'active') {
        if (current.phase !== 'active' || current.activation !== 'disarmed') {
          return { kind: 'failed' }
        }
      } else if (current.phase !== 'blocked' || current.blockedReason?.code !== 'round-limit') {
        return { kind: 'failed' }
      }
      return attempt(current)
    }
  }

  /** Explain a resume that failed after an automatic cap decision. */
  function notifyResumeFailure(agent: Agent, goal: GoalView, from?: number): void {
    const action =
      from === undefined
        ? 'could not resume the goal automatically'
        : `extended the round cap from ${from} to ${goal.maxGoalRounds} but could not resume the goal automatically`
    deliverNotice(
      agent,
      `Goal continuity ${action}. Next: review the goal and resume with /goal resume.`,
      'goal-continuity: resume failed',
    )
  }

  /**
   * Record a terminal refusal: block an active goal where allowed, keep a native
   * block. Returns false only when `ctx.goals.block` rejected a live goal, so the
   * caller keeps the evidence that would otherwise become invisible to a restart.
   */
  function terminate(
    agent: Agent,
    state: AgentState,
    goal: GoalView,
    cause: StopCause,
    detail: string,
    nextAction: string,
  ): boolean {
    const refusal = `${goal.id}:${goal.revision}`
    if (goal.phase === 'blocked' && state.refusal === refusal) return true
    const remaining = resolved.maxSessionResumes - state.resumes
    const budget = `Automatic resumes used ${state.resumes} of ${resolved.maxSessionResumes} for this session (${remaining} remain).`
    const message = bound(
      `Goal continuity stopped automatic continuation after ${causeLabel(cause)}: ${detail}. ${budget} Next: ${nextAction}.`,
      BLOCK_MESSAGE_MAX_CHARS,
    )
    if (goal.phase === 'active') {
      try {
        ctx.goals.block(agent, goalRef(goal), { code: 'continuity-stopped', message })
      } catch (error) {
        if (!isStale(error)) return false
        const current = readGoal(agent)
        // A concurrent edit, pause, complete, or clear already settled the goal.
        if (current === undefined || current.phase !== 'active') return true
        try {
          ctx.goals.block(agent, goalRef(current), { code: 'continuity-stopped', message })
        } catch {
          return false
        }
      }
    } else if (goal.phase !== 'blocked') {
      // A user pause or completion is preserved and is not explained by a notice.
      return true
    }
    if (goal.phase === 'blocked') state.refusal = refusal
    deliverNotice(agent, message, `goal-continuity: stopped after ${causeLabel(cause)}`)
    return true
  }

  /** Refuse an automatic resume whose session budget is spent. */
  function stopForBudget(agent: Agent, state: AgentState, goal: GoalView, cause: StopCause): void {
    const workspace = stateWorkspaceFor(ctx, agent)
    writeWithholding(
      workspace,
      agent.session.id,
      'budget',
      `the automatic resume budget is exhausted after ${causeLabel(cause)}`,
      { goalId: goal.id, revision: goal.revision },
    )
    appendStatus(workspace, agent.session.id, 'stop', 'resume budget exhausted')
    terminate(
      agent,
      state,
      goal,
      cause,
      'the automatic resume budget is exhausted',
      'resume manually with /goal resume after fixing the blocker, or pause with /goal pause',
    )
  }

  /** Extend until the cap covers the admitted rounds, or stop visibly. */
  function extendToCapacity(
    agent: Agent,
    state: AgentState,
    goal: GoalView,
    expected: 'active' | 'blocked',
    cause: StopCause,
  ): { goal: GoalView; from: number; used: number; extended: number } | undefined {
    // A held session may not charge a counter it could not read or persist.
    if (state.restartHold || counterHoldBlocks(agent, state)) return undefined
    const from = goal.maxGoalRounds
    let current = goal
    let used = state.extensions.get(goal.id) ?? 0
    let extended = 0
    while (current.roundsStarted >= current.maxGoalRounds) {
      const workspace = stateWorkspaceFor(ctx, agent)
      const sessionId = agent.session.id
      const pending = readPendingOperation(workspace, sessionId)
      // An identity-only legacy journal borrowed its counters from consumed.json,
      // so it can neither prove the charge landed (a reuse would raise the cap
      // for free) nor that it did not (a new reservation would charge twice).
      const ambiguousLegacy =
        pending?.kind === 'extension' &&
        pending.goalId === goal.id &&
        pending.revision === current.revision &&
        pending.paid !== true &&
        pending.legacy === true
      if (ambiguousLegacy) {
        terminate(
          agent,
          state,
          current,
          cause,
          'the interrupted extension reservation was written by an older release and cannot prove whether its charge landed, so the round cap is neither edited nor charged again',
          'review the goal and resume with /goal resume',
        )
        return undefined
      }
      const reuse =
        pending?.kind === 'extension' &&
        pending.goalId === goal.id &&
        pending.revision === current.revision &&
        // A current-format journal carries its own counters and must show a
        // positive charge for this goal.
        pending.paid === true &&
        (pending.extensions[goal.id] ?? 0) > 0
      if (!reuse && used >= resolved.maxRoundExtensions) {
        terminate(
          agent,
          state,
          current,
          cause,
          `the round cap (${current.maxGoalRounds}) still does not cover the ${current.roundsStarted} rounds already started after ${used} of ${resolved.maxRoundExtensions} extensions`,
          'raise the goal round cap with the goal tool, then resume with /goal resume',
        )
        return undefined
      }
      // The reservation precedes the edit, so a crash cannot charge it twice.
      if (reuse) {
        // Finish a charge that landed in the operation but not in consumed.json.
        if ((state.extensions.get(goal.id) ?? 0) < (pending.extensions[goal.id] ?? 0)) {
          const next = new Map(Object.entries(pending.extensions))
          if (!writeConsumed(workspace, sessionId, pending.resumes, next)) {
            terminate(
              agent,
              state,
              current,
              cause,
              'the interrupted extension reservation could not be completed',
              'review the goal and resume with /goal resume',
            )
            return undefined
          }
          state.resumes = pending.resumes
          state.extensions = next
        }
      }
      if (!reuse && !reserveExtension(agent, state, goal.id, current.revision)) {
        terminate(
          agent,
          state,
          current,
          cause,
          'the extension reservation could not be written to local state',
          'review the goal and resume with /goal resume',
        )
        return undefined
      }
      used = state.extensions.get(goal.id) ?? used
      const cap = editCap(agent, current, expected)
      if (cap.kind !== 'edited') {
        // The journal is retired only once the refund landed: a failed write
        // leaves the charge behind, and the next attempt owns it.
        if (!refundExtension(agent, state, goal.id)) {
          terminate(
            agent,
            state,
            current,
            cause,
            'the extension charge could not be refunded after the cap edit failed',
            'review the goal and resume with /goal resume',
          )
          return undefined
        }
        used = state.extensions.get(goal.id) ?? used
      } else {
        clearPendingOperation(workspace, sessionId)
      }
      if (cap.kind === 'failed') {
        if (extended > 0) {
          terminate(
            agent,
            state,
            current,
            cause,
            `the round cap was extended from ${from} to ${current.maxGoalRounds} but a further extension failed`,
            'review the goal and resume with /goal resume',
          )
        } else {
          notifyResumeFailure(agent, current)
        }
        return undefined
      }
      if (cap.kind === 'unavailable') {
        terminate(
          agent,
          state,
          current,
          cause,
          `the round cap (${current.maxGoalRounds}) is exhausted and the hard cap (${resolved.hardMaxGoalRounds}) leaves no extension room`,
          'raise the goal round cap with the goal tool, then resume with /goal resume',
        )
        return undefined
      }
      if (cap.kind === 'resumable') {
        current = cap.goal
        break
      }
      extended += 1
      current = cap.goal
    }
    return { goal: current, from, used, extended }
  }

  /** Extend the cap of an active goal at its limit, then resume, or refuse visibly. */
  function continueAtCap(agent: Agent, state: AgentState, goal: GoalView, cause: StopCause): void {
    if (state.resumes >= resolved.maxSessionResumes && !hasPaidResume(agent, state, goal)) {
      stopForBudget(agent, state, goal, cause)
      return
    }
    if (goal.roundsStarted < goal.maxGoalRounds) {
      const result = resumeAndNotify(agent, state, goal, cause)
      if (result === 'exhausted') stopForBudget(agent, state, goal, cause)
      else if (result === 'failed') notifyResumeFailure(agent, goal)
      return
    }
    const outcome = extendToCapacity(agent, state, goal, 'active', cause)
    if (outcome === undefined) return
    const result = resumeAndNotify(
      agent,
      state,
      outcome.goal,
      cause,
      outcome.extended > 0
        ? { from: outcome.from, to: outcome.goal.maxGoalRounds, used: outcome.used }
        : undefined,
    )
    if (result === 'exhausted') stopForBudget(agent, state, outcome.goal, cause)
    else if (result === 'failed') {
      if (outcome.extended > 0) {
        terminate(
          agent,
          state,
          outcome.goal,
          cause,
          `the round cap was extended from ${outcome.from} to ${outcome.goal.maxGoalRounds} but the goal could not be resumed automatically`,
          'review the goal and resume with /goal resume',
        )
      } else {
        notifyResumeFailure(agent, outcome.goal)
      }
    }
  }

  /** Extend a goal blocked at the round limit, or keep the native block and explain. */
  function extendBlocked(agent: Agent, state: AgentState, goal: GoalView): void {
    if (state.suppression !== null) {
      if (state.suppression.terminal) {
        terminate(
          agent,
          state,
          goal,
          state.suppression.cause,
          state.suppression.detail,
          'resume manually with /goal resume after fixing the blocker',
        )
      }
      return
    }
    if (goal.roundsStarted < goal.maxGoalRounds) {
      // A previous extension is already in place; resume without extending again.
      const result = resumeAndNotify(agent, state, goal, 'round-limit')
      if (result === 'exhausted') stopForBudget(agent, state, goal, 'round-limit')
      else if (result === 'failed') notifyResumeFailure(agent, goal)
      return
    }
    if (state.resumes >= resolved.maxSessionResumes && !hasPaidResume(agent, state, goal)) {
      stopForBudget(agent, state, goal, 'round-limit')
      return
    }
    const outcome = extendToCapacity(agent, state, goal, 'blocked', 'round-limit')
    if (outcome === undefined) return
    const result = resumeAndNotify(
      agent,
      state,
      outcome.goal,
      'round-limit',
      outcome.extended > 0
        ? { from: outcome.from, to: outcome.goal.maxGoalRounds, used: outcome.used }
        : undefined,
    )
    if (result === 'exhausted') stopForBudget(agent, state, outcome.goal, 'round-limit')
    else if (result === 'failed') {
      if (outcome.extended > 0) {
        terminate(
          agent,
          state,
          outcome.goal,
          'round-limit',
          `the round cap was extended from ${outcome.from} to ${outcome.goal.maxGoalRounds} but the goal could not be resumed automatically`,
          'review the goal and resume with /goal resume',
        )
      } else {
        notifyResumeFailure(agent, outcome.goal)
      }
    }
  }

  /**
   * Settle one restored blocked goal's recovery claim before a round-cap edit:
   * only a committed compaction resume may proceed; an unverifiable claim is
   * released and blocks visibly instead of being bypassed.
   */
  function roundLimitClaimAllows(agent: Agent, state: AgentState, goal: GoalView): boolean {
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    const claimPath = recoveryClaimPath(workspace, sessionId)
    const status = stateRecordStatus(claimPath)
    const claim = status === 'missing' ? undefined : readRecoveryClaim(workspace, sessionId)
    // An unreadable claim is not an absent claim: never extend past it.
    if (status === 'invalid' || (status === 'ok' && claim === undefined)) {
      withholdUnreadableRecord(agent, goal, workspace, 'recovery claim')
      appendStatus(
        workspace,
        sessionId,
        'withholding',
        'the round cap was not extended because the recovery claim could not be read',
      )
      terminate(
        agent,
        state,
        goal,
        'restart',
        'an interrupted compaction recovery could not be read after the restart',
        'review the goal and resume with /goal resume',
      )
      return false
    }
    if (claim === undefined) return true
    const committed =
      claim.goalId === goal.id &&
      claim.phase === 'compacted' &&
      resumeEventCommitted(agent, goal.id, claim.revision)
    if (committed) {
      removeStateRecord(recoveryClaimPath(workspace, sessionId))
      appendStatus(
        workspace,
        sessionId,
        'recovery',
        'the claimed cap-recovery resume already committed',
      )
      return true
    }
    writeWithholding(
      workspace,
      sessionId,
      'fault',
      'an interrupted compaction recovery does not match the restored round-limit goal',
      { goalId: goal.id, revision: goal.revision },
    )
    appendStatus(
      workspace,
      sessionId,
      'withholding',
      'the round cap was not extended because the recovery claim could not be verified',
    )
    if (
      terminate(
        agent,
        state,
        goal,
        'restart',
        'an interrupted compaction recovery could not be verified after the restart',
        'review the goal and resume with /goal resume',
      )
    ) {
      removeStateRecord(recoveryClaimPath(workspace, sessionId))
    }
    return false
  }

  /** One deferred decision for one settled agent. */
  function reconcile(agent: Agent, state: AgentState, cause: StopCause | null): void {
    if (!isRootAgent(agent) || state.recovering) return
    const restart = state.restartPending || state.restartPolicyPending
    state.restartPending = false
    state.restartPolicyPending = false
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    if (restart) {
      // A raised budget releases only the budget withholding, even for a blocked goal.
      const budget = readWithholding(workspace, sessionId)
      if (budget?.reason === 'budget' && state.resumes < resolved.maxSessionResumes) {
        clearWithholding(workspace, sessionId, ['budget'])
        appendStatus(
          workspace,
          sessionId,
          'withholding',
          'released the budget withholding after a raise',
        )
      }
    }
    const goal = readGoal(agent)
    // A claim whose subject goal was cleared or replaced is not this goal's
    // interrupted recovery; retire it before any branch can block the live goal.
    // The read above is the only one: a failed lookup keeps the claim and withholds.
    const openClaim = readRecoveryClaim(workspace, sessionId)
    if (openClaim !== undefined) retireReplacedRecoveryClaim(agent, openClaim, goal)
    if (goal === undefined) return
    if (goal.phase === 'blocked') {
      if (goal.blockedReason?.code === 'round-limit') {
        if (restartVetoes(agent, state)) return
        if (restart && !roundLimitClaimAllows(agent, state, goal)) return
        extendBlocked(agent, state, goal)
      }
      return
    }
    if (goal.phase === 'paused') {
      removeStateRecord(recoveryClaimPath(workspace, sessionId))
      return
    }
    if (goal.phase !== 'active') return
    if (state.suppression?.terminal === true) {
      terminate(
        agent,
        state,
        goal,
        state.suppression.cause,
        state.suppression.detail,
        'resume manually with /goal resume after fixing the blocker, or pause with /goal pause',
      )
      return
    }
    if (restart && startRestartAssumptionReview(agent, state, goal)) return
    // Reconciliation holds while any ask is unsettled, even when no durable
    // withholding record survived (a read-only state directory, a failed write).
    refreshPendingAskHolds(agent, state)
    if (state.pendingAskHolds.size > 0) return
    if (restart && goal.activation === 'armed') {
      const workspace = stateWorkspaceFor(ctx, agent)
      const sessionId = agent.session.id
      const claimPath = recoveryClaimPath(workspace, sessionId)
      const status = stateRecordStatus(claimPath)
      const claim = status === 'missing' ? undefined : readRecoveryClaim(workspace, sessionId)
      // An unreadable claim is not an absent claim: block before the driver can
      // re-arm the goal past an unverified recovery.
      if (status === 'invalid' || (status === 'ok' && claim === undefined)) {
        withholdUnreadableRecord(agent, goal, workspace, 'recovery claim')
        terminate(
          agent,
          state,
          goal,
          'restart',
          'an interrupted compaction recovery could not be read after the restart',
          'review the goal and resume with /goal resume',
        )
        return
      }
      if (claim !== undefined && claim.goalId !== goal.id) {
        // The claim's subject was cleared or replaced; this live goal inherits
        // no failure and stays armed.
        retireReplacedRecoveryClaim(agent, claim, goal)
        return
      }
      if (claim !== undefined) {
        // An armed goal with an open claim means a compaction recovery was
        // interrupted before its resume; settle it or block visibly. Only the
        // exact goal revision and settled turn may settle a compacted claim.
        const settledTurn = settledTurnOf(agent)
        // A committed compaction resume advanced the goal past the claim's
        // revision; only a logged resume at the restored revision proves it.
        const committed =
          claim.goalId === goal.id &&
          claim.phase === 'compacted' &&
          settledTurn !== undefined &&
          claim.turn === settledTurn &&
          claim.revision < goal.revision &&
          resumeEventCommitted(agent, goal.id, claim.revision, goal.revision)
        if (committed) {
          removeStateRecord(claimPath)
          appendStatus(workspace, sessionId, 'recovery', 'the claimed resume already committed')
        } else {
          writeWithholding(
            workspace,
            sessionId,
            'fault',
            'an interrupted compaction recovery could not be verified after the restart',
            { goalId: goal.id, revision: goal.revision },
          )
          // A rejected block leaves the claim in place: an armed goal must not
          // silently continue past an unverified recovery on the next restart.
          if (
            terminate(
              agent,
              state,
              goal,
              'restart',
              'an interrupted compaction recovery could not be verified after the restart',
              'review the goal and resume with /goal resume',
            )
          ) {
            removeStateRecord(claimPath)
          }
        }
      }
      // A claim-less armed goal continues on the return below only when every
      // safety record is readable and no hold keeps it stopped.
      if (claim === undefined) {
        // An unreadable safety record is not evidence of safety: name it and block
        // before the driver can reuse the armed goal.
        const invalid = invalidStateRecord(workspace, sessionId)
        if (invalid !== undefined) {
          withholdUnreadableRecord(agent, goal, workspace, invalid)
          terminate(
            agent,
            state,
            goal,
            'restart',
            `the ${invalid} record is unreadable`,
            'review the goal and resume with /goal resume',
          )
          return
        }
        const withholding = readWithholding(workspace, sessionId)
        // A durable fault naming this goal blocks; a fault left by a cleared or
        // replaced goal does not.
        if (
          withholding?.reason === 'fault' &&
          (withholding.goalId === undefined || withholding.goalId === goal.id)
        ) {
          terminate(
            agent,
            state,
            goal,
            'restart',
            withholding.detail,
            'review the goal and resume with /goal resume',
          )
          return
        }
        // A durable done or decision wait must not be continued past. The gate
        // only reads the hold; a replayable acknowledgment releases its own
        // decision already, as on the disarmed restart table.
        if (
          withholding !== undefined &&
          (withholding.goalId === undefined || withholding.goalId === goal.id) &&
          (withholding.reason === 'done' ||
            withholding.reason === 'user_decision' ||
            withholding.reason === 'pending-decision') &&
          !releaseAckedHold(agent, state, goal, withholding)
        ) {
          terminate(
            agent,
            state,
            goal,
            'restart',
            withholding.detail,
            'review the goal and resume with /goal resume',
          )
          return
        }
        if (readKnownClear(workspace, sessionId) === undefined) {
          writeWithholding(
            workspace,
            sessionId,
            'fault',
            'a restored session had no known-clear state',
            { goalId: goal.id, revision: goal.revision },
          )
          appendStatus(workspace, sessionId, 'withholding', 'missing state on restart')
          terminate(
            agent,
            state,
            goal,
            'restart',
            'a restored session had no known-clear state',
            'review the goal and resume with /goal resume',
          )
          return
        }
      }
      return
    }
    if (goal.activation !== 'disarmed') return
    if (restart && !restartAllowsResume(agent, state, goal)) return
    // The counters must be loaded and durable before any branch below reads or
    // spends them; a still-failing retry leaves the goal held instead.
    if (counterHoldBlocks(agent, state)) return
    releaseForPlan(ctx, agent, state)
    if (state.suppression !== null) return
    if (
      invalidStateRecord(workspace, sessionId) !== undefined ||
      readStopMarker(workspace, sessionId) !== undefined ||
      readWithholding(workspace, sessionId) !== undefined ||
      readRecoveryClaim(workspace, sessionId) !== undefined
    ) {
      return
    }
    if (state.turn !== null && stopForEvidence(agent, state, state.turn)) return
    const named = cause ?? 'in-process-disarm'
    if (state.resumes >= resolved.maxSessionResumes && !hasPaidResume(agent, state, goal)) {
      stopForBudget(agent, state, goal, named)
      return
    }
    if (goal.roundsStarted >= goal.maxGoalRounds) {
      continueAtCap(agent, state, goal, named)
      return
    }
    // A policy hold leaves no silent resumeAndNotify failure behind.
    if (state.restartHold) return
    resumeAndNotify(agent, state, goal, named)
  }

  /** Track a root agent's first observation and defer its restart decision. */
  function observeAgent(agent: Agent, source?: string): void {
    if (!isRootAgent(agent)) return
    const state = stateFor(agent)
    const createdAt = agent.session.header.createdAt
    // A `resume` of a session created after plugin mount is still a restart; any
    // other source keeps the creation-time or first-observation fallback.
    const bySource = source === 'resume' ? true : undefined
    const restored =
      bySource ?? (Number.isSafeInteger(createdAt) ? createdAt < mountedAt : !state.observed)
    state.restartPending = restored
    state.lastSettledAt = Date.now()
    state.observed = true
    restoreConsumed(agent, state)
    const workspace = stateWorkspaceFor(ctx, agent)
    reconstructEpoch(ctx, agent, workspace)
    refreshPendingAskHolds(agent, state)
    const sessionId = agent.session.id
    if (!restored) {
      // A fresh in-process agent initializes known-clear so its first adoption is eligible.
      if (readKnownClear(workspace, sessionId) === undefined) writeKnownClear(workspace, sessionId)
    } else {
      // A direct message recorded after the marker supersedes that Stop even when
      // the interrupted marker deletion left the file behind.
      const directSeq = latestDirectUserSequence(agent)
      if (directSeq !== undefined) clearStopMarkerLaterThan(workspace, sessionId, directSeq)
      if (
        readKnownClear(workspace, sessionId) === undefined &&
        readStopMarker(workspace, sessionId) === undefined &&
        readWithholding(workspace, sessionId) === undefined
      ) {
        // A pre-upgrade or unreadable session must not be revived by the first observation.
        writeWithholding(
          workspace,
          sessionId,
          'fault',
          'a restored session had no local continuity state',
        )
        appendStatus(workspace, sessionId, 'withholding', 'missing state on restart')
      }
    }
    schedule(agent, state, 'restart')
  }

  interface UnsettledAsk {
    readonly kind: 'pending' | 'unamended'
    readonly askCallId: string
    readonly questions: readonly string[]
  }

  /** One owner acknowledgment rebuilt from the session log after ledger eviction. */
  interface ReconstructedAck {
    readonly askCallId: string
    readonly answerSeq: number
    readonly answerDigest: string
    readonly questionKeys: readonly string[]
  }

  /**
   * Every timed ask still pending, or every answer no later successful checkpoint
   * recorded. The caller must consider all of them: settling one wait cannot
   * release work that still has another.
   */
  function unsettledAsks(
    agent: Agent,
    turn: number,
    scope: 'session' | 'turn' = 'session',
  ): UnsettledAsk[] {
    const events = sessionEvents(agent)
    const workspace = stateWorkspaceFor(ctx, agent)
    let goalCache: GoalView | undefined | null = null
    const goalOf = (): GoalView | undefined => {
      if (goalCache === null) {
        const goal = readGoal(agent)
        goalCache = goal === undefined ? null : goal
      }
      return goalCache ?? undefined
    }
    let start = 0
    if (scope === 'turn') {
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index]
        if (event?.type === 'turn/start' && event.data.turn === turn) {
          start = index
          break
        }
      }
    } else {
      // Questions from work before the current goal are not its outstanding decisions.
      for (let index = 0; index < events.length; index += 1) {
        const event = events[index]
        if (event?.type === 'goal/change' && event.data.operation === 'create') start = index + 1
      }
    }
    const questions = new Map<string, readonly string[]>()
    const answers = new Map<
      string,
      { readonly index: number; readonly seq: number; readonly digest: string }
    >()
    const pending = new Map<string, number>()
    const waits: UnsettledAsk[] = []
    const checkpointCalls = new Map<string, number>()
    const checkpoints: Array<{ index: number; receipt: CheckpointReceipt }> = []
    for (let index = start; index < events.length; index += 1) {
      const event = events[index]
      if (event?.type === 'tool/call') {
        const callId = String(event.data.callId)
        if (event.data.name === ASK_USER_QUESTION_TOOL) {
          const ids = askQuestionIds(event.data.arguments)
          if (ids !== undefined) questions.set(callId, ids)
        } else if (event.data.name === CHECKPOINT_TOOL) {
          checkpointCalls.set(callId, typeof event.data.turn === 'number' ? event.data.turn : 0)
        }
        continue
      }
      if (event?.type === 'user/message') {
        const source = event.data.source as unknown as { kind?: string; callId?: string }
        if (source.kind !== 'user-question-reply' || source.callId === undefined) continue
        const answer = answerItems(messageText(event.data))
        if (answer === undefined) continue
        answers.set(source.callId, {
          index,
          seq: eventSequenceOf(event, index),
          digest: answerDigestOf(answer),
        })
        pending.delete(source.callId)
        continue
      }
      if (event?.type !== 'tool/result') continue
      const callId = String(event.data.message.toolCallId)
      const checkpointTurn = checkpointCalls.get(callId)
      if (checkpointTurn !== undefined) {
        // Only an authenticated receipt (call id + returned digest) may settle an ask.
        if (event.data.message.isError !== true) {
          const receipt = verifiedCheckpointReceipt(agent, workspace, callId, checkpointTurn)
          if (receipt !== undefined) checkpoints.push({ index, receipt })
        }
        continue
      }
      if (!questions.has(callId) || event.data.message.isError === true) continue
      const text = toolResultText(event)
      if (askResultIsPending(text, callId)) {
        pending.set(callId, index)
        answers.delete(callId)
      } else {
        const answerItemsValue = answerItems(text)
        if (answerItemsValue !== undefined) {
          answers.set(callId, {
            index,
            seq: eventSequenceOf(event, index),
            digest: answerDigestOf(answerItemsValue),
          })
          pending.delete(callId)
        }
      }
    }
    /** Whether a later authenticated receipt records this ask's decision. */
    const covered = (index: number, callId: string, id: string, before = Infinity): boolean => {
      const goal = goalOf()
      const epoch = goal === undefined ? undefined : currentEpoch(ctx, goal, workspace)
      // A review that exists is re-evaluated live; a receipt without a review is a
      // legacy fixture that the receipt digest itself has already authenticated.
      const reviewed =
        goal !== undefined && readQuestionReview(workspace, goal.id, callId) !== undefined
      const covers = (checkpoint: { readonly receipt: CheckpointReceipt }): boolean => {
        const decisions = receiptDecisionsFor(checkpoint.receipt, epoch)
        const keys = receiptDecisionKeysFor(checkpoint.receipt, epoch)
        return decisions.some((decision, position) => {
          const key = keys[position]
          // The stored identity is clipped and redacted; the fixed-length key is
          // the authority that still names this complete ask and question.
          const names =
            (decision.askCallId === callId && decision.id === id) ||
            (key !== undefined &&
              key.askCallId === decisionIdentity(callId) &&
              key.id === decisionIdentity(id))
          return (
            names &&
            (decision.kind !== 'assumed' ||
              !reviewed ||
              (goal !== undefined && liveAssumptionEligible(agent, goal, callId, workspace)))
          )
        })
      }
      return checkpoints.some(
        (checkpoint) =>
          checkpoint.index > index && checkpoint.index < before && covers(checkpoint),
      )
    }
    /**
     * Coverage the bounded ledger evicted, rebuilt from the session log: replay
     * each successful owner `/goal resume` against the answered ask the persisted
     * decision hold named at its transition, never a later answer.
     */
    let replayCache: Map<string, ReconstructedAck> | undefined
    const replayedAcks = (): Map<string, ReconstructedAck> => {
      if (replayCache !== undefined) return replayCache
      const coverage = new Map<string, ReconstructedAck>()
      replayCache = coverage
      const goal = goalOf()
      if (goal === undefined) return coverage
      const seenAnswers = new Map<string, AnswerObservation>()
      const seenPending = new Map<string, number>()
      const openCommands = new Map<string, number>()
      // The ask a persisted `user_decision` hold names, and whether a stop wrote it.
      let held: string | undefined
      let heldConfirmed = false
      let claim: { readonly commandId: string; readonly candidate?: ReconstructedAck } | undefined

      const replayCovers = (
        callId: string,
        id: string,
        observation: AnswerObservation,
      ): boolean => {
        const ack = coverage.get(callId)
        return (
          ack !== undefined &&
          ack.answerSeq === observation.seq &&
          ack.answerDigest === observation.digest &&
          ack.questionKeys.includes(decisionIdentity(id))
        )
      }
      const unresolvedOf = (
        callId: string,
        observation: AnswerObservation,
        before: number,
      ): string[] =>
        (questions.get(callId) ?? []).filter(
          (id) =>
            !covered(observation.index, callId, id, before) &&
            !replayCovers(callId, id, observation),
        )
      const candidateOf = (
        callId: string,
        observation: AnswerObservation,
      ): ReconstructedAck | undefined => {
        const answered = new Set(observation.answers.map((answer) => answer.id))
        const keys = [
          ...new Set(
            (questions.get(callId) ?? [])
              .filter((id) => answered.has(id))
              .map((id) => decisionIdentity(id)),
          ),
        ]
        return keys.length === 0
          ? undefined
          : {
              askCallId: callId,
              answerSeq: observation.seq,
              answerDigest: observation.digest,
              questionKeys: keys,
            }
      }
      const checkpointCoversAsk = (
        callId: string,
        observation: AnswerObservation,
        before: number,
      ): boolean => {
        const ids = questions.get(callId) ?? []
        return ids.length > 0 && ids.every((id) => covered(observation.index, callId, id, before))
      }
      /** The decision hold one stop would persist, in the live write-priority order. */
      const firstWait = (
        before: number,
      ):
        | { readonly kind: 'wait' }
        | { readonly kind: 'answer'; readonly ack: ReconstructedAck }
        | undefined => {
        for (const [callId, index] of seenPending) {
          const ids = questions.get(callId) ?? []
          if (ids.some((id) => !covered(index, callId, id, before))) return { kind: 'wait' }
        }
        for (const [callId, observation] of seenAnswers) {
          if (unresolvedOf(callId, observation, before).length === 0) continue
          const ack = candidateOf(callId, observation)
          return ack === undefined ? { kind: 'wait' } : { kind: 'answer', ack }
        }
        return undefined
      }
      const applyStop = (before: number): void => {
        if (held !== undefined) {
          const observation = seenAnswers.get(held)
          // A checkpoint or a newer state that no longer names the ask released it.
          if (observation === undefined || checkpointCoversAsk(held, observation, before)) {
            held = undefined
            heldConfirmed = false
          }
        }
        const wait = firstWait(before)
        if (wait?.kind === 'answer') {
          if (held === undefined || held === wait.ack.askCallId) {
            held = wait.ack.askCallId
            heldConfirmed = true
          }
          return
        }
        // A pending ask wins only over a provisional hold no stop ever wrote.
        if (wait?.kind === 'wait' && !heldConfirmed) held = undefined
      }
      for (let index = start; index < events.length; index += 1) {
        const event = events[index]
        if (event?.type === 'user/message') {
          const source = event.data.source as unknown as { kind?: string; callId?: string }
          if (source.kind !== 'user-question-reply' || source.callId === undefined) continue
          const answer = answerItems(messageText(event.data))
          if (answer === undefined) continue
          seenAnswers.set(source.callId, {
            index,
            seq: eventSequenceOf(event, index),
            digest: answerDigestOf(answer),
            answers: answer,
          })
          seenPending.delete(source.callId)
          if (held === undefined) {
            const wait = firstWait(index)
            if (wait?.kind === 'answer') held = wait.ack.askCallId
          }
          continue
        }
        if (event?.type === 'tool/result') {
          const callId = String(event.data.message.toolCallId)
          if (!questions.has(callId) || event.data.message.isError === true) continue
          const text = toolResultText(event)
          if (askResultIsPending(text, callId)) {
            seenPending.set(callId, index)
            seenAnswers.delete(callId)
            continue
          }
          const items = answerItems(text)
          if (items === undefined) continue
          seenAnswers.set(callId, {
            index,
            seq: eventSequenceOf(event, index),
            digest: answerDigestOf(items),
            answers: items,
          })
          seenPending.delete(callId)
          if (held === undefined) {
            const wait = firstWait(index)
            if (wait?.kind === 'answer') held = wait.ack.askCallId
          }
          continue
        }
        if (event?.type === 'turn/end') {
          const reason = event.data.reason
          const hook = hookCause(reason)
          const terminal =
            reason.kind === 'max-tokens' ||
            reason.kind === 'error' ||
            (hook !== undefined && hook !== 'reset')
          if (!(reason.kind === 'aborted' && reason.reason.kind === 'user') && !terminal) {
            applyStop(index)
          }
          continue
        }
        const type: string = event?.type ?? ''
        if (type === 'command/run') {
          const data = event?.data as unknown as
            | {
                readonly commandId?: unknown
                readonly name?: unknown
                readonly args?: unknown
                readonly source?: { readonly kind?: unknown }
              }
            | undefined
          if (data?.name !== 'goal' || data.source?.kind !== 'user') continue
          if (typeof data.args !== 'string') continue
          if (data.args.trim().split(/\s+/u)[0] !== 'resume') continue
          openCommands.set(String(data.commandId), index)
          continue
        }
        if (type === 'goal/change') {
          const data = event?.data as unknown as
            | { readonly operation?: unknown; readonly goal?: { readonly id?: unknown } }
            | undefined
          if (data?.operation !== 'resume' || data.goal?.id !== goal.id) continue
          if (claim !== undefined) continue
          let commandId: string | undefined
          let latest = -1
          for (const [candidate, run] of openCommands) {
            if (run > latest) {
              latest = run
              commandId = candidate
            }
          }
          if (commandId === undefined) continue
          let candidate: ReconstructedAck | undefined
          if (held !== undefined) {
            const observation = seenAnswers.get(held)
            if (observation === undefined || checkpointCoversAsk(held, observation, index)) {
              held = undefined
              heldConfirmed = false
            } else {
              candidate = candidateOf(held, observation)
            }
          }
          claim = { commandId, ...(candidate === undefined ? {} : { candidate }) }
          continue
        }
        if (type !== 'command/done') continue
        const done = event?.data as unknown as
          | { readonly commandId?: unknown; readonly kind?: unknown }
          | undefined
        const commandId = String(done?.commandId)
        openCommands.delete(commandId)
        if (claim === undefined || claim.commandId !== commandId) continue
        const candidate = claim.candidate
        claim = undefined
        if (String(done?.kind) !== 'success') {
          // settleOwnerAck restores the hold when the command did not succeed.
          if (candidate !== undefined) {
            held = candidate.askCallId
            heldConfirmed = true
          }
          continue
        }
        if (candidate === undefined) continue
        const observation = seenAnswers.get(candidate.askCallId)
        if (
          observation === undefined ||
          observation.seq !== candidate.answerSeq ||
          observation.digest !== candidate.answerDigest
        ) {
          held = candidate.askCallId
          heldConfirmed = true
          continue
        }
        coverage.set(candidate.askCallId, candidate)
        held = undefined
        heldConfirmed = false
        const wait = firstWait(index)
        if (wait?.kind === 'answer') {
          held = wait.ack.askCallId
          heldConfirmed = true
        }
      }
      return coverage
    }
    let ackCache: { readonly goalId: string; readonly acks: DecisionAcknowledgment[] } | undefined
    /** Whether a verified owner acknowledgment covers this exact observed answer. */
    const acknowledged = (
      callId: string,
      id: string,
      answer: { readonly seq: number; readonly digest: string },
    ): boolean => {
      const goal = goalOf()
      if (goal === undefined) return false
      if (ackCache?.goalId !== goal.id) {
        ackCache = {
          goalId: goal.id,
          acks: verifiedDecisionAcks(agent, workspace, agent.session.id, goal.id),
        }
      }
      if (
        ackCache.acks.some(
          (ack) =>
            ack.askCallId === callId &&
            ack.questionKeys.includes(decisionIdentity(id)) &&
            ack.answerSeq === answer.seq &&
            ack.answerDigest === answer.digest,
        )
      ) {
        return true
      }
      const replayed = replayedAcks().get(callId)
      return (
        replayed?.questionKeys.includes(decisionIdentity(id)) === true &&
        replayed.answerSeq === answer.seq &&
        replayed.answerDigest === answer.digest
      )
    }
    for (const [callId, index] of pending) {
      // A still-pending ask is settled only by the in-process confirmation, and
      // only while the live policy and unchanged grant evidence still admit it.
      const goal = goalOf()
      if (
        goal !== undefined &&
        trustedAssumptionFor(ctx, goal, callId, undefined, workspace) !== undefined &&
        liveAssumptionEligible(agent, goal, callId, workspace)
      ) {
        continue
      }
      const unresolved = (questions.get(callId) ?? []).filter((id) => !covered(index, callId, id))
      if (unresolved.length > 0) {
        waits.push({ kind: 'pending', askCallId: callId, questions: unresolved })
      }
    }
    for (const [callId, answer] of answers) {
      const unresolved = (questions.get(callId) ?? []).filter(
        (id) => !covered(answer.index, callId, id) && !acknowledged(callId, id, answer),
      )
      if (unresolved.length > 0) {
        waits.push({ kind: 'unamended', askCallId: callId, questions: unresolved })
      }
    }
    return waits
  }

  /** The first outstanding wait of either kind. */
  function unsettledAsk(
    agent: Agent,
    turn: number,
    scope: 'session' | 'turn' = 'session',
  ): UnsettledAsk | undefined {
    return unsettledAsks(agent, turn, scope)[0]
  }

  /** One outstanding continuation wait a resume must not arm past. */
  interface RemainingWait {
    readonly cause: StopCause
    readonly reason: WithholdingReason
    readonly detail: string
    readonly subject?: string
  }

  /** The per-question coverage one acknowledgment gives to one ask. */
  interface AckCoverage {
    readonly askCallId: string
    readonly questionIds: readonly string[]
  }

  function askWait(wait: UnsettledAsk): RemainingWait {
    return wait.kind === 'pending'
      ? {
          cause: 'pending-decision',
          reason: 'pending-decision',
          detail: `a timed question (${bound(wait.questions.join(', ') || 'unnamed', 120)}) is pending with no recorded outcome`,
          subject: wait.askCallId,
        }
      : {
          cause: 'checkpoint-user-decision',
          reason: 'user_decision',
          detail: `an answer to ${bound(wait.questions.join(', ') || 'a question', 120)} has no amended checkpoint`,
          subject: wait.askCallId,
        }
  }

  /**
   * The first wait that survives one prospective acknowledgment: every other
   * unamended answer, a still-pending ask, and an unresolved checkpoint
   * bottleneck keep the goal held. Coverage is per question, so a two-question
   * call answered once still holds its sibling.
   */
  function remainingWait(
    agent: Agent,
    turn: number,
    coverage?: AckCoverage,
  ): RemainingWait | undefined {
    for (const wait of unsettledAsks(agent, turn, 'session')) {
      if (coverage !== undefined && wait.askCallId === coverage.askCallId) {
        // An unreadable question list cannot be proven covered.
        if (wait.questions.length === 0) return askWait(wait)
        const rest = wait.questions.filter((id) => !coverage.questionIds.includes(id))
        if (rest.length === 0) continue
        return askWait(wait)
      }
      return askWait(wait)
    }
    const goal = readGoal(agent)
    const settled = settledTurnOf(agent)
    if (goal === undefined || settled === undefined) return undefined
    const workspace = stateWorkspaceFor(ctx, agent)
    const plan = latestCheckpointPlan(agent, settled, workspace, currentEpoch(ctx, goal, workspace))
    if (plan === undefined) return undefined
    const stop = planStop(plan)
    if (stop === undefined) return undefined
    return {
      cause: stop.cause,
      reason: stop.cause === 'checkpoint-done' ? 'done' : 'user_decision',
      detail: stop.detail,
      ...(plan.bottleneckId === undefined ? {} : { subject: plan.bottleneckId }),
    }
  }

  /** The answered ask the persisted hold names, pinned to its observed answer. */
  function resumeAckCandidate(agent: Agent, goal: GoalView): ResumeAckCandidate | undefined {
    const withholding = readWithholding(stateWorkspaceFor(ctx, agent), agent.session.id)
    if (withholding?.reason !== 'user_decision') return undefined
    if (withholding.goalId !== undefined && withholding.goalId !== goal.id) return undefined
    const askCallId = heldAskCallId(agent, withholding)
    if (askCallId === undefined) return undefined
    const observation = observedAnswerFor(agent, askCallId)
    if (observation === undefined) return undefined
    const questions = askQuestionIdsForCall(agent, askCallId)
    const questionIds = [
      ...new Set(
        observation.answers.map((answer) => answer.id).filter((id) => questions.includes(id)),
      ),
    ]
    if (questionIds.length === 0) return undefined
    return {
      askCallId,
      questionIds,
      answerSeq: observation.seq,
      answerDigest: observation.digest,
    }
  }

  /** The persisted decision hold whose subject names no ask with a current answer. */
  function unmatchedDecisionHold(agent: Agent, goal: GoalView): Withholding | undefined {
    const withholding = readWithholding(stateWorkspaceFor(ctx, agent), agent.session.id)
    if (withholding?.reason !== 'user_decision') return undefined
    if (withholding.goalId !== undefined && withholding.goalId !== goal.id) return undefined
    const askCallId = heldAskCallId(agent, withholding)
    if (askCallId !== undefined && observedAnswerFor(agent, askCallId) !== undefined)
      return undefined
    return withholding
  }

  /** A decision hold that cannot be matched to a current answer keeps the goal held. */
  function unmatchedHoldWait(withholding: Withholding): RemainingWait {
    return {
      cause: 'checkpoint-user-decision',
      reason: 'user_decision',
      detail:
        withholding.subject === undefined
          ? 'a recorded decision hold has no matching current answer'
          : `the recorded decision hold "${bound(withholding.subject, 80)}" has no matching current answer`,
      ...(withholding.subject === undefined ? {} : { subject: withholding.subject }),
    }
  }

  /**
   * Keep one remaining wait held and out of the driver's reach. The goal is
   * disarmed synchronously, before the successful resume change can admit a
   * round; a failed disarm records a fault for the restart table.
   */
  function holdForWait(
    agent: Agent,
    state: AgentState,
    goalId: string,
    revision: number,
    wait: RemainingWait,
  ): void {
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    writeWithholding(workspace, sessionId, wait.reason, wait.detail, {
      goalId,
      revision,
      ...(wait.subject === undefined ? {} : { subject: wait.subject }),
    })
    appendStatus(workspace, sessionId, 'stop', `${causeLabel(wait.cause)}: ${wait.detail}`)
    state.suppression = {
      cause: wait.cause,
      terminal: false,
      detail: wait.detail,
      ...(wait.subject === undefined ? {} : { subject: wait.subject }),
    }
    const goal = readGoal(agent)
    if (goal !== undefined && goal.activation === 'armed') {
      try {
        ctx.goals.disarm(agent)
      } catch {
        // The durable hold and the suppression still stop every resume.
      }
      if (readGoal(agent)?.activation === 'armed') {
        writeWithholding(
          workspace,
          sessionId,
          'fault',
          'the resumed goal could not be disarmed while a decision is outstanding',
          { goalId, revision },
        )
        queueMicrotask(() => {
          const current = readGoal(agent)
          if (current === undefined || current.phase !== 'active') return
          terminate(
            agent,
            state,
            current,
            'checkpoint-user-decision',
            wait.detail,
            'amend a work_checkpoint or answer the outstanding question, then resume with /goal resume',
          )
        })
      }
    }
    queueMicrotask(() => {
      deliverNotice(
        agent,
        bound(
          `Goal continuity kept the goal held after your resume: ${wait.detail}. The goal stays active. Next: record the missing decision in a work_checkpoint, or answer the question that is still outstanding.`,
          NOTICE_TEXT_MAX_CHARS,
        ),
        'goal-continuity: resume kept held',
      )
    })
  }

  /** A successful owner resume with outstanding waits is refused, not armed. */
  function handleOwnerResume(
    agent: Agent,
    state: AgentState,
    commandId: string,
    goalId: string,
    revision: number,
  ): void {
    if (state.ownerResumeClaim !== undefined) return
    const goal = readGoal(agent)
    // Only the goal the owner resumed may be acknowledged; a stale transition is not.
    if (goal === undefined || goal.phase !== 'active' || goal.id !== goalId) return
    const turn = state.turn ?? settledTurnOf(agent) ?? 0
    const candidate = resumeAckCandidate(agent, goal)
    const wait = remainingWait(
      agent,
      turn,
      candidate === undefined
        ? undefined
        : { askCallId: candidate.askCallId, questionIds: candidate.questionIds },
    )
    const unmatched = candidate === undefined ? unmatchedDecisionHold(agent, goal) : undefined
    const held = wait ?? (unmatched === undefined ? undefined : unmatchedHoldWait(unmatched))
    const claim: OwnerResumeClaim = {
      commandId,
      goalId,
      revision,
      ...(candidate === undefined ? {} : { candidate }),
    }
    // Disarm synchronously, before the resumed transition can admit a round; the
    // acknowledgment is still only written when the owner command settles successfully.
    if (held !== undefined) holdForWait(agent, state, goalId, revision, held)
    state.ownerResumeClaim = claim
  }

  /** Re-verify the claim, then persist the acknowledgment before releasing its hold. */
  function settleOwnerAck(agent: Agent, state: AgentState, claim: OwnerResumeClaim): void {
    const goal = readGoal(agent)
    if (goal === undefined || goal.phase !== 'active' || goal.id !== claim.goalId) return
    // The owner's explicit resume overrides the restart policy, so a later guard
    // follow-up can rearm the goal; the counter-write hold is a separate gate.
    state.restartHold = false
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    const turn = state.turn ?? settledTurnOf(agent) ?? 0
    const retirable = (existing: DecisionAcknowledgment): boolean =>
      acknowledgementRetirable(agent, goal, workspace, existing)
    const candidate = claim.candidate
    if (candidate !== undefined) {
      const observation = observedAnswerFor(agent, candidate.askCallId)
      if (
        observation === undefined ||
        observation.seq !== candidate.answerSeq ||
        observation.digest !== candidate.answerDigest
      ) {
        holdForWait(agent, state, claim.goalId, claim.revision, {
          cause: 'checkpoint-user-decision',
          reason: 'user_decision',
          detail: 'a newer answer superseded the answer your resume acknowledged',
          subject: candidate.askCallId,
        })
        return
      }
      const ack: DecisionAcknowledgment = {
        goalId: claim.goalId,
        askCallId: candidate.askCallId,
        questionKeys: candidate.questionIds.map((id) => decisionIdentity(id)),
        answerSeq: candidate.answerSeq,
        answerDigest: candidate.answerDigest,
        commandId: claim.commandId,
        at: new Date().toISOString(),
      }
      if (!writeDecisionAck(workspace, sessionId, ack, retirable)) {
        holdForWait(agent, state, claim.goalId, claim.revision, {
          cause: 'checkpoint-user-decision',
          reason: 'user_decision',
          detail: 'the resume acknowledgment could not be recorded',
          subject: candidate.askCallId,
        })
        return
      }
      // Commit order: the replayable acknowledgment is durable before the acknowledged
      // hold goes; a crash in between leaves both, and the restart table replays them.
      clearWithholding(
        workspace,
        sessionId,
        ['user_decision', 'pending-decision'],
        candidate.askCallId,
      )
      for (const id of candidate.questionIds) {
        clearWithholding(workspace, sessionId, ['user_decision', 'pending-decision'], id)
      }
      appendStatus(
        workspace,
        sessionId,
        'resume',
        `acknowledged the answered decision for ask ${bound(candidate.askCallId, 80)}`,
      )
      // Another wait still holds: keep the goal disarmed and name the next wait.
      const wait = remainingWait(agent, turn, {
        askCallId: candidate.askCallId,
        questionIds: candidate.questionIds,
      })
      if (wait !== undefined) {
        holdForWait(agent, state, claim.goalId, claim.revision, wait)
        return
      }
      const suppression = state.suppression
      if (
        suppression !== null &&
        (suppression.cause === 'pending-decision' ||
          suppression.cause === 'checkpoint-user-decision') &&
        (suppression.subject === undefined ||
          suppression.subject === candidate.askCallId ||
          candidate.questionIds.includes(suppression.subject))
      ) {
        state.suppression = null
      }
      queueMicrotask(() => {
        deliverNotice(
          agent,
          bound(
            `Goal continuity accepted your explicit resume: the answered question ${bound(candidate.questionIds.join(', '), 120)} (ask ${bound(candidate.askCallId, 80)}) is acknowledged, so the next close does not re-hold it. A newer answer or another outstanding question still holds.`,
            NOTICE_TEXT_MAX_CHARS,
          ),
          'goal-continuity: resume acknowledged',
        )
      })
      return
    }
    // Nothing was acknowledged at command time. Only a user_decision hold whose own
    // subject still carries a current answer may be released; an unrelated answered
    // ask or a bottleneck without an answer keeps the hold.
    const current = readWithholding(workspace, sessionId)
    if (current?.reason !== 'user_decision') return
    if (current.goalId !== undefined && current.goalId !== claim.goalId) return
    const askCallId = heldAskCallId(agent, current)
    const observation = askCallId === undefined ? undefined : observedAnswerFor(agent, askCallId)
    const questions = askCallId === undefined ? [] : askQuestionIdsForCall(agent, askCallId)
    const questionIds = [
      ...new Set(
        observation === undefined
          ? []
          : observation.answers.map((answer) => answer.id).filter((id) => questions.includes(id)),
      ),
    ]
    const wait =
      askCallId === undefined || observation === undefined || questionIds.length === 0
        ? unmatchedHoldWait(current)
        : remainingWait(agent, turn, { askCallId, questionIds })
    if (wait !== undefined) {
      holdForWait(agent, state, claim.goalId, claim.revision, wait)
      return
    }
    const cleared =
      clearWithholding(workspace, sessionId, ['user_decision'], askCallId) ||
      (current.subjectKey !== undefined &&
        clearWithholdingByKey(workspace, sessionId, ['user_decision'], current.subjectKey))
    if (!cleared) return
    const suppression = state.suppression
    if (
      suppression !== null &&
      (suppression.cause === 'pending-decision' || suppression.cause === 'checkpoint-user-decision')
    ) {
      state.suppression = null
    }
  }

  /** Release one old answered-decision hold a valid replayable acknowledgment covers. */
  function releaseAckedHold(
    agent: Agent,
    state: AgentState,
    goal: GoalView,
    withholding: Withholding,
  ): boolean {
    if (withholding.reason !== 'user_decision') return false
    if (withholding.goalId !== undefined && withholding.goalId !== goal.id) return false
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    const verified = verifiedDecisionAcks(agent, workspace, sessionId, goal.id)
    let ack = verified.find((candidate) => acknowledgementNamesHold(withholding, candidate))
    if (ack === undefined) {
      // An evicted ledger entry is reconstructed only when no record for this hold
      // exists; a fabricated or edited record is refused, never replaced by history.
      const recorded = readDecisionAcks(workspace, sessionId).some(
        (candidate) =>
          candidate.goalId === goal.id && acknowledgementNamesHold(withholding, candidate),
      )
      if (!recorded) {
        const reconstructed = reconstructHeldAck(agent, goal, withholding)
        if (
          reconstructed !== undefined &&
          writeDecisionAck(workspace, sessionId, reconstructed, (candidate) =>
            acknowledgementRetirable(agent, goal, workspace, candidate),
          )
        ) {
          ack = reconstructed
        }
      }
    }
    if (ack === undefined) return false
    // The stored key list is the durable coverage; derive the live question ids
    // the current answer covers so an unanswered sibling still keeps the hold.
    const observation = observedAnswerFor(agent, ack.askCallId)
    const questionIds =
      observation === undefined
        ? []
        : observation.answers
            .map((answer) => answer.id)
            .filter((id) => ack.questionKeys.includes(decisionIdentity(id)))
    const turn = state.turn ?? settledTurnOf(agent) ?? 0
    if (
      questionIds.length === 0 ||
      remainingWait(agent, turn, { askCallId: ack.askCallId, questionIds }) !== undefined
    ) {
      return false
    }
    const cleared =
      clearWithholding(workspace, sessionId, ['user_decision'], ack.askCallId) ||
      (withholding.subjectKey !== undefined &&
        clearWithholdingByKey(workspace, sessionId, ['user_decision'], withholding.subjectKey))
    if (!cleared) return false
    if (
      state.suppression !== null &&
      (state.suppression.cause === 'pending-decision' ||
        state.suppression.cause === 'checkpoint-user-decision')
    ) {
      state.suppression = null
    }
    appendStatus(
      workspace,
      sessionId,
      'resume',
      'released an answered-decision hold after replaying the owner acknowledgment',
    )
    return true
  }

  /** The evidence stop for one settled turn, without writing or notifying. */
  interface EvidenceStop {
    readonly cause: StopCause
    readonly detail: string
    readonly reason: WithholdingReason
    readonly subject?: string
  }

  function evidenceStop(
    agent: Agent,
    state: AgentState,
    turn: number,
    ladder = false,
  ): EvidenceStop | undefined {
    let goalCache: GoalView | undefined | null = null
    const goalOf = (): GoalView | undefined => {
      if (goalCache === null) {
        const goal = readGoal(agent)
        goalCache = goal === undefined ? null : goal
      }
      return goalCache ?? undefined
    }
    // The result hook normally writes the assumption; a replayed turn or a test
    // host that only logs events reconciles the same eligibility here.
    const pendingAsks = pendingAskCalls(agent)
    if (pendingAsks.length > 0) {
      const goal = goalOf()
      if (goal !== undefined && goal.phase === 'active') {
        const workspace = stateWorkspaceFor(ctx, agent)
        const lifetime = goalLifetimeStart(agent, goal.id)
        for (const callId of pendingAsks) {
          if (askCallEventIndex(agent, callId) < lifetime) continue
          recordPendingAssumption(
            ctx,
            agent,
            resolved,
            goal,
            callId,
            workspace,
            effectiveDefaultOnPending(),
          )
        }
      }
    }
    const stateWorkspace = stateWorkspaceFor(ctx, agent)
    const goalForWall = goalOf()
    const wallActive =
      goalForWall !== undefined && wallSteersFor(ctx).get(goalForWall.id) !== undefined
    const plan = latestCheckpointPlan(agent, turn, stateWorkspace, () => {
      const goal = goalOf()
      return goal === undefined ? undefined : currentEpoch(ctx, goal, stateWorkspace)
    })
    // A covered first wait must not hide a second decision that is still unanswered.
    const ask = unsettledAsks(agent, turn).find((wait) => {
      const covered =
        plan?.decisions?.some(
          (decision) =>
            decision.askCallId === wait.askCallId &&
            (wait.questions.length === 0 || wait.questions.includes(decision.id)),
        ) === true ||
        plan?.decisionKeys?.some(
          (key) =>
            key.askCallId === decisionIdentity(wait.askCallId) &&
            (wait.questions.length === 0 ||
              wait.questions.some((id) => key.id === decisionIdentity(id))),
        ) === true
      return !covered
    })
    const stop =
      ask !== undefined
        ? {
            cause:
              ask.kind === 'pending'
                ? ('pending-decision' as const)
                : ('checkpoint-user-decision' as const),
            detail:
              ask.kind === 'pending'
                ? `a timed question (${bound(ask.questions.join(', ') || 'unnamed', 120)}) is pending with no recorded outcome`
                : `an answer to ${bound(ask.questions.join(', ') || 'a question', 120)} has no amended checkpoint`,
          }
        : ((plan === undefined ? undefined : planStop(plan)) ??
          (state.noEffect >= NO_EFFECT_ROUND_LIMIT && !ladder && !wallActive
            ? {
                cause: 'no-effect-rounds' as const,
                detail:
                  'two consecutive goal rounds made no write, no worker start, and no checkpoint',
              }
            : undefined))
    if (stop === undefined) return undefined
    const reason: WithholdingReason =
      stop.cause === 'checkpoint-done'
        ? 'done'
        : stop.cause === 'checkpoint-user-decision'
          ? 'user_decision'
          : stop.cause === 'pending-decision'
            ? 'pending-decision'
            : stop.cause === 'no-effect-rounds'
              ? 'no-effect'
              : 'fault'
    const subject =
      ask !== undefined
        ? ask.askCallId
        : stop.cause === 'checkpoint-user-decision'
          ? plan?.bottleneckId
          : undefined
    return {
      cause: stop.cause,
      detail: stop.detail,
      reason,
      ...(subject === undefined ? {} : { subject }),
    }
  }

  /** Apply the evidence stop for one settled turn; true when continuation stopped. */
  function stopForEvidence(agent: Agent, state: AgentState, turn: number): boolean {
    const stop = evidenceStop(agent, state, turn)
    // Reading the goal is a service call; evidence that stops nothing reads nothing.
    if (stop === undefined) return false
    const goal = readGoal(agent)
    if (goal === undefined || goal.phase !== 'active') return false
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    writeWithholding(workspace, sessionId, stop.reason, stop.detail, {
      goalId: goal.id,
      revision: goal.revision,
      ...(stop.subject === undefined ? {} : { subject: stop.subject }),
    })
    appendStatus(workspace, sessionId, 'stop', `${causeLabel(stop.cause)}: ${stop.detail}`)
    state.suppression = {
      cause: stop.cause,
      terminal: false,
      detail: stop.detail,
      ...(stop.subject === undefined ? {} : { subject: stop.subject }),
    }
    // Disarming is what reaches a goal that needs no resume: the driver admits
    // its next round by itself. The phase stays active, so a message continues.
    if (goal.activation === 'armed') {
      try {
        ctx.goals.disarm(agent)
      } catch {
        // Fail open: the suppression still stops every resume.
      }
    }
    // A notice injected inside the turn/end dispatch never reaches the inbox; the
    // resume notice, delivered from the deferred reconcile microtask, does.
    queueMicrotask(() => {
      deliverNotice(
        agent,
        stopNotice(stop),
        `goal-continuity: stopped after ${causeLabel(stop.cause)}`,
      )
    })
    return true
  }

  /** Count one settled goal round and stop continuation the evidence does not support. */
  function applyContinuationDecision(
    agent: Agent,
    state: AgentState,
    goalRound: boolean,
    reason: TurnEndReason,
  ): void {
    if (state.turn === null) return
    const turn = state.turn
    const userAbort = reason.kind === 'aborted' && reason.reason.kind === 'user'
    if (goalRound) {
      const evidence = checkpointEvidence(
        agent,
        turn,
        workspaceFor(ctx, agent),
        state.shellOutcomes,
      )
      const goal = readGoal(agent)
      const wall = goal === undefined ? undefined : wallSteersFor(ctx).get(goal.id)
      // Only a dispatch inside the current round is wall evidence; a historical
      // dispatch must not make every later round effective or keep the ladder alive.
      const wallDispatched =
        wall !== undefined &&
        wall.turn === turn &&
        (wall.phase === 'dispatched' || wallAskDispatched(agent, wall))
      if (wallDispatched) wall.phase = 'dispatched'
      if (wallDispatched) {
        // The wall round clears a no-effect hold left by the retry bound itself.
        const workspace = stateWorkspaceFor(ctx, agent)
        clearWithholding(workspace, agent.session.id, ['no-effect'])
        if (state.suppression?.cause === 'no-effect-rounds') state.suppression = null
      }
      const effective =
        evidence.written.length > 0 ||
        evidence.workers.length > 0 ||
        evidence.checkpoint !== undefined ||
        // The wall-question round is the recovery round; its dispatch is effect.
        wallDispatched
      state.noEffect = effective ? 0 : state.noEffect + 1
      // An effective round ends the recovery ladder and its wall steer, except
      // that the wall steer stays until a subsequent effective round proves progress.
      if (effective && !wallDispatched && goal !== undefined) {
        recoveryRetriesFor(ctx).delete(goal.id)
        wallSteersFor(ctx).delete(goal.id)
      }
    }
    // A user abort follows its own policy, and an aborted goal round already ends
    // through the driver's durable pause, so the evidence never pre-empts it.
    if (userAbort && (goalRound || resolved.resumeAfterUserStop === 'never')) return
    // A terminal end reason owns its own stop and visible record; a reset keeps
    // its own handoff but its round still counts toward the no-effect evidence.
    const hook = hookCause(reason)
    const terminal =
      reason.kind === 'max-tokens' ||
      reason.kind === 'error' ||
      (hook !== undefined && hook !== 'reset')
    if (terminal) return
    stopForEvidence(agent, state, turn)
  }

  /**
   * Stop continuation on a loop-guard reset: the model that a resume would drive
   * is still looping, so the goal stays active and disarmed until a user signal.
   * A stop the continuation decision already set keeps its own cause and notice.
   */
  function stopForReset(agent: Agent, state: AgentState): void {
    if (state.suppression !== null) {
      // The guard reset its own follow-up: transfer ownership to the next follow-up
      // instead of stranding it behind the first suppression.
      if (
        state.suppression.cause === 'loop-guard-reset' &&
        state.suppression.terminal === false &&
        state.turn !== null
      ) {
        state.resetFollowupTurn = state.turn
      }
      return
    }
    const cause = 'loop-guard-reset'
    const detail = 'the loop guard stopped a repeated reasoning line'
    state.suppression = { cause, terminal: false, detail }
    state.resetFollowupTurn = state.turn
    const goal = readGoal(agent)
    if (goal === undefined || goal.phase !== 'active') return
    const atCap = goal.roundsStarted >= goal.maxGoalRounds
    // A notice injected inside the turn/end dispatch never reaches the inbox.
    queueMicrotask(() => {
      deliverNotice(
        agent,
        stopNotice(
          { cause, detail },
          atCap
            ? "The loop guard's automatic follow-up continues the next turn; the supervisor raises the round cap then. /goal resume is refused until the cap rises."
            : "The loop guard's automatic follow-up continues the next turn; send what to do next to change it.",
        ),
        'goal-continuity: stopped after the loop guard reset',
      )
    })
  }

  /**
   * The guard's follow-up owns a reset recovery. A resumable settlement releases
   * the reset suppression; terminal evidence lets the ordinary rule stop it; a
   * settlement with no fresh checkpoint records one visible stop.
   */
  function settleResetFollowup(
    agent: Agent,
    state: AgentState,
    turn: number,
    reason: TurnEndReason,
  ): void {
    const resetTurn = state.resetFollowupTurn
    if (resetTurn === null || turn <= resetTurn) return
    state.resetFollowupTurn = null
    if (reason.kind !== 'completed') return
    const goal = readGoal(agent)
    const stateWorkspace = stateWorkspaceFor(ctx, agent)
    const plan = latestCheckpointPlan(
      agent,
      turn,
      stateWorkspace,
      goal === undefined ? undefined : currentEpoch(ctx, goal, stateWorkspace),
      true,
    )
    if (plan !== undefined) {
      // A resumable checkpoint is effect; it resets the no-effect streak.
      if (planStop(plan) === undefined) state.noEffect = 0
      // Let the ordinary evidence rule own a done or unresolved decision stop.
      state.suppression = null
      state.cause = null
      return
    }
    const workspace = stateWorkspaceFor(ctx, agent)
    const sessionId = agent.session.id
    writeWithholding(
      workspace,
      sessionId,
      'fault',
      'the loop guard follow-up settled without a checkpoint',
    )
    state.suppression = {
      cause: 'loop-guard-reset',
      terminal: false,
      detail: 'the loop guard follow-up settled without a resumable checkpoint',
    }
    appendStatus(workspace, sessionId, 'stop', 'the loop guard follow-up left no checkpoint')
    queueMicrotask(() => {
      deliverNotice(
        agent,
        'Goal continuity stopped automatic continuation after the loop guard follow-up settled without a work_checkpoint. The goal stays active. Next: record a work_checkpoint with a resumable plan, or send what to do next.',
        'goal-continuity: loop guard follow-up left no checkpoint',
      )
    })
  }

  function handleTurnEnd(agent: Agent, state: AgentState, reason: TurnEndReason): void {
    const goalRound = state.goalRound
    state.goalRound = false
    state.checkpointTurn = undefined
    state.lastSettledAt = Date.now()
    refreshPendingAskHolds(agent, state)
    const userAbort = reason.kind === 'aborted' && reason.reason.kind === 'user'
    const hook = hookCause(reason)
    // The guard's follow-up owns a reset recovery; the reset must not be lost to
    // the wall-question settlement or to the ordinary non-goal Stop policy.
    const guardFollowup =
      state.resetFollowupTurn !== null &&
      state.turn !== null &&
      state.turn > state.resetFollowupTurn
    if (hook === 'reset') {
      const goal = readGoal(agent)
      if (goal !== undefined) wallSteersFor(ctx).delete(goal.id)
    }
    // A user Stop owns the settlement; it must not become a failed-steer block.
    if (!userAbort && hook !== 'reset' && settleWallSteer(agent, state, reason)) return
    if (state.turn !== null) settleResetFollowup(agent, state, state.turn, reason)
    applyContinuationDecision(agent, state, goalRound, reason)
    if (reason.kind === 'completed' && state.turn !== null) {
      maybeAdoptGoal(agent, state, state.turn, reason)
    }
    if (hook !== undefined) {
      if (hook === 'reset') {
        if (goalRound) preventPause(agent)
        schedule(agent, state, 'loop-guard-reset')
        stopForReset(agent, state)
        return
      }
      preventPause(agent)
      scheduleRecovery(agent, state, hook === 'final' ? 'final-hook' : 'unknown-hook')
      return
    }
    if (reason.kind === 'aborted') {
      if (reason.reason.kind === 'user') {
        const goal = readGoal(agent)
        const workspace = stateWorkspaceFor(ctx, agent)
        const writesMarker =
          goal !== undefined &&
          goal.phase === 'active' &&
          (goalRound || guardFollowup || resolved.resumeAfterUserStop === 'never')
        if (writesMarker && goal !== undefined) {
          if (!writeStopMarker(agent, workspace, goal.id, goal.revision)) {
            writeWithholding(
              workspace,
              agent.session.id,
              'fault',
              'the Stop marker could not be written',
              {
                goalId: goal.id,
                revision: goal.revision,
              },
            )
            appendStatus(workspace, agent.session.id, 'stop', 'the Stop marker write failed')
          } else {
            appendStatus(workspace, agent.session.id, 'stop', 'user Stop recorded')
          }
        }
        if (goalRound || guardFollowup) {
          state.suppression = {
            cause: 'goal-round-stop',
            terminal: false,
            detail: guardFollowup
              ? "your Stop during the loop guard's follow-up turn"
              : 'your Stop during a goal round',
          }
          schedule(agent, state, 'goal-round-stop')
        } else if (resolved.resumeAfterUserStop === 'never') {
          state.suppression = {
            cause: 'user-stop-never',
            terminal: false,
            detail: 'your Stop on a turn that was not a goal round',
          }
          const goal = readGoal(agent)
          if (goal !== undefined && goal.phase === 'active') {
            // The Stop must reach a goal that continues without a resume.
            if (goal.activation === 'armed') {
              try {
                ctx.goals.disarm(agent)
              } catch {
                // Fail open: the suppression still stops every resume.
              }
            }
            deliverNotice(
              agent,
              'Goal continuity suppressed automatic continuation after your Stop on a turn that was not a goal round. Next: send a message to clear the suppression, or pause the goal with /goal pause to stop it explicitly.',
              'goal-continuity: suppressed after user Stop',
            )
          }
          schedule(agent, state, 'user-stop-never')
        } else {
          schedule(agent, state, 'non-goal-stop')
        }
        return
      }
      state.suppression = {
        cause: 'parent-stop',
        terminal: false,
        detail: 'the turn was cancelled by its parent',
      }
      return
    }
    if (reason.kind === 'completed') {
      schedule(agent, state)
      return
    }
    if (reason.kind === 'max-tokens') {
      preventPause(agent)
      scheduleRecovery(agent, state, 'max-tokens')
      return
    }
    if (reason.kind === 'error') {
      preventPause(agent)
      scheduleRecovery(agent, state, 'agent-error')
    }
  }

  function handleSessionEvent(session: Session, event: SessionEvent): void {
    const agent = ctx.agents.get(session.id)
    if (agent === undefined || agent.session !== session || !isRootAgent(agent)) return
    const state = states.get(agent)
    if (state === undefined) return
    // Command events are a mergeable session vocabulary from the command runtime:
    // read them structurally and correlate the owner's `/goal resume` with the
    // successful transition of the exact goal it resumed.
    const eventType: string = event.type
    if (eventType === 'command/run') {
      const data = event.data as unknown as {
        readonly commandId?: unknown
        readonly name?: unknown
        readonly args?: unknown
        readonly source?: { readonly kind?: unknown }
      }
      if (data.name !== 'goal' || data.source?.kind !== 'user') return
      // A recorded pause/build line cannot resume; an absent argument is not an
      // explicit `resume` either.
      if (typeof data.args !== 'string') return
      if (data.args.trim().split(/\s+/u)[0] !== 'resume') return
      if (state.ownerCommands.size >= 16) {
        const oldest = state.ownerCommands.keys().next()
        if (oldest.done !== true) state.ownerCommands.delete(oldest.value)
      }
      state.ownerCommands.set(String(data.commandId), typeof event.seq === 'number' ? event.seq : 0)
      return
    }
    if (eventType === 'command/done') {
      const data = event.data as unknown as {
        readonly commandId?: unknown
        readonly kind?: unknown
      }
      const commandId = String(data.commandId)
      state.ownerCommands.delete(commandId)
      const claim = state.ownerResumeClaim
      if (claim === undefined || claim.commandId !== commandId) return
      state.ownerResumeClaim = undefined
      if (String(data.kind) !== 'success') {
        // A resume the owner command did not successfully perform cannot leave a
        // held answer released; restore its hold and take the goal out of reach.
        if (claim.candidate !== undefined) {
          holdForWait(agent, state, claim.goalId, claim.revision, {
            cause: 'checkpoint-user-decision',
            reason: 'user_decision',
            detail: 'the explicit resume command did not succeed; the answered decision stays held',
            subject: claim.candidate.askCallId,
          })
        }
        return
      }
      settleOwnerAck(agent, state, claim)
      return
    }
    switch (event.type) {
      case 'goal/change': {
        const data = event.data
        if (data.operation !== 'resume' || data.goal === undefined) return
        // An automatic supervisor resume never acknowledges an owner decision.
        if (state.autoResuming > 0) return
        let commandId: string | undefined
        let latest = -1
        const at = typeof event.seq === 'number' ? event.seq : Number.MAX_SAFE_INTEGER
        for (const [candidate, seq] of state.ownerCommands) {
          if (seq <= at && seq >= latest) {
            latest = seq
            commandId = candidate
          }
        }
        if (commandId === undefined) return
        handleOwnerResume(agent, state, commandId, data.goal.id, data.goal.revision)
        return
      }
      case 'turn/start':
        state.turn = event.data.turn
        state.goalRound = false
        state.checkpointTurn = { turn: event.data.turn, refusals: 0, unchecked: false }
        beginStepTurn(state, event.data.turn)
        return
      case 'user/message': {
        const kind: string = event.data.source.kind
        if (kind === 'goal') {
          state.goalRound = true
        } else if (kind === 'user' || kind === 'user-question-reply') {
          // A question reply settles its own ask; only a later direct message
          // releases a user clear or pause suppression.
          if (
            kind === 'user' ||
            (state.suppression?.cause !== 'user-clear' && state.suppression?.cause !== 'user-pause')
          ) {
            state.suppression = null
          }
          state.cause = null
          state.noEffect = 0
          state.restartHold = false
          state.resetFollowupTurn = null
          // A question reply settles that ask; an unrelated direct message leaves
          // every outstanding ask held.
          refreshPendingAskHolds(agent, state)
          if (kind === 'user') {
            state.lastDirect = bound(messageText(event.data), MAX_USER_MESSAGE_CHARS)
            const workspace = stateWorkspaceFor(ctx, agent)
            // A direct message may redirect the objective; the old default is not
            // authorized after it, even when the ask is still pending.
            const goal = readGoal(agent)
            if (goal !== undefined && goal.phase === 'active') {
              advanceGoalAuthorization(ctx, goal.id, workspace)
              invalidateGoalAssumptions(ctx, goal.id)
              invalidateGoalReviewAuthority(ctx, workspace, goal.id)
            }
            // Only a later direct user message clears the durable Stop marker.
            clearStopMarkerLaterThan(
              workspace,
              agent.session.id,
              typeof event.seq === 'number' ? event.seq : Number.MAX_SAFE_INTEGER,
            )
            releaseUserDecisionOnDirectInput(
              agent,
              workspace,
              agent.session.id,
              messageText(event.data),
            )
          }
        }
        return
      }
      case 'turn/end':
        handleTurnEnd(agent, state, event.data.reason)
        return
      default:
        return
    }
  }

  for (const agent of ctx.agents.list()) observeAgent(agent)
  // The result hook writes the host assumption as soon as the timed ask settles.
  ctx.on('tools/result', (exec, result) => {
    try {
      if (exec.name !== ASK_USER_QUESTION_TOOL || exec.agent === undefined) return
      if (!isRootAgent(exec.agent) || result.isError === true) return
      const goal = readGoal(exec.agent)
      if (goal === undefined || goal.phase !== 'active') return
      const text = result.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('\n')
      const callId = String(exec.callId)
      if (!askResultIsPending(text, callId)) return
      recordPendingAssumption(
        ctx,
        exec.agent,
        resolved,
        goal,
        callId,
        stateWorkspaceFor(ctx, exec.agent),
        effectiveDefaultOnPending(),
      )
      // The record may have been written together with its trust; otherwise the
      // pending ask is held in memory even if the durable withholding cannot write.
      const state = states.get(exec.agent)
      if (state !== undefined) refreshPendingAskHolds(exec.agent, state)
    } catch {
      // Fail open: the withheld close is the fail-safe, never a crashed session.
    }
  })
  ctx.on('session/event', (session, event) => {
    try {
      handleSessionEvent(session, event)
    } catch {
      // Fail open: supervision must never fail a session.
    }
  })
  ctx.on('agent/status', ({ agent, status }) => {
    try {
      if (status !== 'idle') return
      const state = states.get(agent)
      if (state?.recovering === true && state.recoveryPending) startRecovery(agent, state)
    } catch {
      // Fail open.
    }
  })
  ctx.on('goal/activation-changed', (payload) => {
    try {
      if (payload.goal === undefined || payload.goal.activation !== 'disarmed') return
      const agent = ctx.agents.get(payload.sessionId)
      if (agent === undefined || agent.session.id !== payload.sessionId || !isRootAgent(agent)) {
        return
      }
      const state = states.get(agent)
      if (state !== undefined) schedule(agent, state, 'in-process-disarm')
    } catch {
      // Fail open.
    }
  })
  ctx.on('goal/changed', ({ agent, change }) => {
    try {
      if (!isRootAgent(agent)) return
      // The epoch and the trust are process state: track them even before the
      // agent's first observed turn so an edit during a timed wait is seen.
      if (change.goal !== undefined) {
        const before = epochStateFor(ctx).counters.get(change.goal.id) ?? 0
        noteGoalChange(ctx, change.goal, change.operation, stateWorkspaceFor(ctx, agent))
        const after = epochStateFor(ctx).counters.get(change.goal.id) ?? 0
        // A material edit invalidates every in-process assumption and the review
        // authority that could recreate it; a cap-only edit preserves both.
        if (after !== before) {
          const workspace = stateWorkspaceFor(ctx, agent)
          invalidateGoalAssumptions(ctx, change.goal.id)
          invalidateGoalReviewAuthority(ctx, workspace, change.goal.id)
        }
      }
      if (
        change.operation === 'pause' ||
        change.operation === 'clear' ||
        change.operation === 'complete'
      ) {
        const goalId = change.goal?.id ?? change.ref.id
        const workspace = stateWorkspaceFor(ctx, agent)
        advanceGoalAuthorization(ctx, goalId, workspace)
        invalidateGoalAssumptions(ctx, goalId)
        invalidateGoalReviewAuthority(ctx, workspace, goalId)
      }
      const state = states.get(agent)
      if (state === undefined) return
      if (change.operation === 'pause') {
        state.suppression = { cause: 'user-pause', terminal: false, detail: 'the goal is paused' }
        const workspace = stateWorkspaceFor(ctx, agent)
        // A pause before the idle recovery owns the turn: release its claim so
        // the paused goal does not keep a stale recovery veto after resume.
        removeStateRecord(recoveryClaimPath(workspace, agent.session.id))
        if (!writeStopMarker(agent, workspace, change.ref.id, change.ref.revision)) {
          writeWithholding(
            workspace,
            agent.session.id,
            'fault',
            'the pause marker could not be written',
            {
              goalId: change.ref.id,
              revision: change.ref.revision,
            },
          )
        }
        return
      }
      if (change.operation === 'complete') {
        state.suppression = {
          cause: 'user-complete',
          terminal: false,
          detail: 'the goal is complete',
        }
        return
      }
      if (change.operation === 'clear') {
        state.suppression = { cause: 'user-clear', terminal: false, detail: 'the goal was cleared' }
        state.extensions.clear()
        const workspace = stateWorkspaceFor(ctx, agent)
        // A clear invalidates its open recovery claim before a restart can
        // attribute that interrupted recovery to the replacement goal.
        const clearedId = change.goal?.id ?? change.ref.id
        const claim = readRecoveryClaim(workspace, agent.session.id)
        if (claim !== undefined && claim.goalId === clearedId) {
          retireRecoveryClaim(agent, claim)
          // A recovery still waiting for idle is cancelled; a running compaction
          // clears its own guard when it sees the clear's Stop marker.
          const waitingForIdle = state.recoveryPending
          state.recoveryPending = false
          state.recoveryCause = undefined
          if (waitingForIdle) state.recovering = false
        }
        if (!writeStopMarker(agent, workspace, change.ref.id, change.ref.revision)) {
          writeWithholding(
            workspace,
            agent.session.id,
            'fault',
            'the clear marker could not be written',
            {
              goalId: change.ref.id,
              revision: change.ref.revision,
            },
          )
        }
        return
      }
      if (change.operation === 'create') {
        const workspace = stateWorkspaceFor(ctx, agent)
        // A replacement goal inherits nothing from a claim made for another goal.
        const claim = readRecoveryClaim(workspace, agent.session.id)
        if (claim !== undefined) retireReplacedRecoveryClaim(agent, claim, change.goal)
        writeKnownClear(workspace, agent.session.id)
        clearWithholding(workspace, agent.session.id, ['done'])
        appendStatus(workspace, agent.session.id, 'setup', 'goal created')
        return
      }
      if (change.operation === 'block') {
        if (change.goal?.blockedReason?.code === 'round-limit') {
          schedule(agent, state, 'round-limit')
        } else if (change.goal?.blockedReason?.code === 'model-reported') {
          state.suppression = {
            cause: 'model-reported',
            terminal: false,
            detail: 'the model reported a blocker',
          }
        }
      }
    } catch {
      // Fail open.
    }
  })
  ctx.on('agent/error', ({ agent }) => {
    try {
      if (!isRootAgent(agent)) return
      const state = states.get(agent)
      if (state === undefined) return
      preventPause(agent)
      scheduleRecovery(agent, state, 'agent-error')
    } catch {
      // Fail open.
    }
  })
  ctx.on('agent/created', (event) => {
    observeAgent(event.agent, (event as { readonly source?: string }).source)
    return undefined
  })
  ctx.on('agent/disposed', ({ agent }) => {
    states.delete(agent)
  })
}
