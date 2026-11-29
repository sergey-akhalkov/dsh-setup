import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateCondition } from './condition-schema.js'

/**
 * Workflow definitions are closed-schema JSON data. Every field is validated
 * before a definition can be listed or started; an unknown field, a duplicate
 * step id, or an edge that names no step fails the load and names the
 * definition and the field, never a bare stack trace.
 */

export const DEFINITION_SCHEMA_VERSION = 1

/** A definition id is also its install file name, so it must be path-safe. */
export const DEFINITION_ID = /^[a-z0-9][a-z0-9-]*$/u

/** A credential-shaped value a definition must never carry. */
const CREDENTIAL_VALUE =
  /\b(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16})\b|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u

/** The deterministic event kinds a definition trigger may observe. */
export const OBLIGATION_EVENT_KINDS = [
  'turn.stopping',
  'tool.pre-execute',
  'tool.result',
  'fs.change',
  'subagent.end',
  'review.record',
] as const

export type ObligationEventKind = (typeof OBLIGATION_EVENT_KINDS)[number]

/** The optional intent trigger is a separate kind, never a deterministic event. */
export const DEFINITION_TRIGGER_KINDS = [...OBLIGATION_EVENT_KINDS, 'intent'] as const
export type DefinitionTriggerKind = (typeof DEFINITION_TRIGGER_KINDS)[number]

export const TRIGGER_MODES = ['shadow', 'active'] as const
export type TriggerMode = (typeof TRIGGER_MODES)[number]

/** De-duplication identities: a trigger, a session, and the event subject. */
export const DEDUPE_POLICIES = ['none', 'turn', 'path+content-hash', 'callId', 'name'] as const
export type DedupePolicy = (typeof DEDUPE_POLICIES)[number]

/** Which dedupe identities each event kind can actually provide. */
export const DEDUPE_BY_TRIGGER: Record<DefinitionTriggerKind, readonly DedupePolicy[]> = {
  'turn.stopping': ['none', 'turn'],
  'tool.pre-execute': ['none', 'turn', 'callId', 'name'],
  'tool.result': ['none', 'turn', 'callId'],
  'fs.change': ['none', 'turn', 'path+content-hash'],
  'subagent.end': ['none', 'turn'],
  'review.record': ['none', 'turn', 'path+content-hash'],
  intent: ['none', 'turn'],
}

/** The one applicability decision a definition may declare for a trigger. */
export const APPLICABILITY_KINDS = ['checkpoint-required', 'code-write'] as const
export type ApplicabilityKind = (typeof APPLICABILITY_KINDS)[number]

/** The one capture placeholder a command template or path glob may carry. */
export const NAME_CAPTURE = '{name}'

/** Filters are exact strings except the two workspace/path globs. */
export interface TriggerMatch {
  readonly workspace?: string
  readonly session?: string
  readonly tool?: string
  /** A normalized command template carrying at most one `{name}` capture. */
  readonly command?: string
  /** A path glob carrying at most one `{name}` capture. */
  readonly path?: string
  readonly subject?: string
  readonly verdict?: string
  readonly classifier?: string
  /** The classified intent name, for the optional intent trigger. */
  readonly intent?: string
}

export interface DefinitionTrigger {
  readonly kind: DefinitionTriggerKind
  readonly match: TriggerMatch
  readonly mode: TriggerMode
  readonly dedupe: DedupePolicy
  readonly repeat?: boolean
  readonly applicability?: ApplicabilityKind
  /** A bounded JSONLogic predicate over the trigger context; false produces no run. */
  readonly condition?: Readonly<Record<string, unknown>>
}

export const EXECUTORS = ['main', 'subagent', 'tool', 'branch', 'loop', 'human', 'review'] as const
export type Executor = (typeof EXECUTORS)[number]

export const RISKS = ['low', 'medium', 'high'] as const
export type Risk = (typeof RISKS)[number]

export const GATE_OWNERSHIP = ['own', 'defer'] as const
export type GateOwnership = (typeof GATE_OWNERSHIP)[number]

/** The closed engine gate a definition may declare; the engine owns each. */
export const DEFINITION_GATES = ['intake', 'review'] as const
export type DefinitionGate = (typeof DEFINITION_GATES)[number]

/** The legacy gate a deferred definition or step defers to. */
export interface LegacySource {
  readonly plugin: string
  readonly signal: string
}

/**
 * Where a definition came from. The loader sets this after validation; it is
 * not a JSON field. A shipped or contributed definition resolves its effective
 * ownership from the profile's per-signal switch, while a local copy keeps its
 * declared ownership and must agree with the switch.
 */
export type DefinitionSource = 'shipped' | 'plugin' | 'local'

export interface DefinitionSettings {
  readonly allowModelStart: boolean
  readonly risk: Risk
  readonly gateOwnership: GateOwnership
  readonly maxBlocks: number
  readonly allowIntent: boolean
  /** Tool names a `tool` step may call. */
  readonly allowTools?: readonly string[]
  readonly legacy?: LegacySource
  /** The engine-owned gate this definition selects, if any. */
  readonly gate?: DefinitionGate
  /** A stable gate identity a local copy may not remove or narrow. */
  readonly gateIdentity?: string
}

export const EVIDENCE_KINDS = [
  'file',
  'spec',
  'record',
  'tool',
  'check',
  'human',
  'all',
  'declaration',
] as const
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number]

export interface FileEvidence {
  readonly kind: 'file'
  /** Workspace-relative path; `glob` enables `*`/`**` segments. */
  readonly path: string
  readonly minBytes?: number
  readonly glob?: boolean
}

/** A change carries a delta spec under `specs/` or declares `skip_specs: true`. */
export interface SpecEvidence {
  readonly kind: 'spec'
}

export interface AllEvidence {
  readonly kind: 'all'
  readonly items: readonly Evidence[]
}

export interface RecordEvidence {
  readonly kind: 'record'
  readonly rule: string
  /** Matched when declared; a checkpoint record carries no change. */
  readonly change?: string
  /** The single accepted verdict; exactly one of verdict/verdicts is required. */
  readonly verdict?: string
  /** Every accepted verdict; for a task review that is PASS or ERROR. */
  readonly verdicts?: readonly string[]
  /** Workspace-relative record path; derived from rule/change/phase when absent. */
  readonly path?: string
  readonly phase?: string
  readonly scope?: string
  readonly task?: string
  /**
   * `current` compares the record's digest with the change's current digest;
   * `current-worktree` also binds the current worktree digest.
   */
  readonly digest?: 'current' | 'current-worktree' | string
  /** `review` (default) or the goal-continuity checkpoint record. */
  readonly source?: 'review' | 'checkpoint'
}

export interface ToolCallEvidence {
  readonly kind: 'tool'
  readonly name: string
  readonly command?: string
  readonly args?: Readonly<Record<string, unknown>>
}

export interface CheckEvidence {
  readonly kind: 'check'
  readonly command?: string
  /** erify-settings reads the validated profile command list. */
  readonly source?: 'verify-settings' | 'task-review-coverage'
}

export interface HumanEvidence {
  readonly kind: 'human'
  /** Every declared accepted answer; only a match completes the step. */
  readonly answer: string | readonly string[]
}

export interface DeclarationEvidence {
  readonly kind: 'declaration'
}

export type Evidence =
  | FileEvidence
  | SpecEvidence
  | AllEvidence
  | RecordEvidence
  | ToolCallEvidence
  | CheckEvidence
  | HumanEvidence
  | DeclarationEvidence

/** A fixed tool call; `{name}` is the only interpolation and is validated. */
export interface ToolSpec {
  readonly name: string
  readonly command?: string
  readonly args?: Readonly<Record<string, unknown>>
}

/** The native review executor's step configuration. */
export interface ReviewSpec {
  /** A reviewer id from the workflows row's `reviewers` map, never a provider. */
  readonly target: string
  /** A bundled review instruction id under `assets/reviews/<id>.md`. */
  readonly instruction: string
  readonly scope: 'whole' | 'task'
  /** The record phase for a whole-scope review; absent for task scope. */
  readonly phase?: string
}

export const REVIEW_SCOPES = ['whole', 'task'] as const
export type ReviewScope = (typeof REVIEW_SCOPES)[number]

export interface SubagentSpec {
  readonly provider: string
  readonly model?: string
  readonly reasoningEffort?: string
  /** Required closed result schema; a child result that does not match fails the step. */
  readonly schema: Readonly<Record<string, unknown>>
}

export interface HumanSpec {
  readonly timeoutAction?: 'block' | 'cancel'
}

export interface BranchSpec {
  readonly predicate: Readonly<Record<string, unknown>>
  readonly then: string
  readonly else: string
}

export interface LoopSpec {
  readonly maxIterations: number
  readonly stop: Readonly<Record<string, unknown>>
  readonly next: string
  readonly cap?: 'blocked' | 'failed'
  /** An optional context key holding the list to iterate over. */
  readonly list?: string
}

export const MAX_LOOP_ITERATIONS = 50

export interface Step {
  readonly id: string
  readonly title: string
  readonly executor: Executor
  readonly prompt?: string
  readonly evidence?: Evidence
  readonly next?: string
  readonly blockTurnClose?: boolean
  readonly nonCritical?: boolean
  readonly ownership?: GateOwnership
  readonly legacy?: LegacySource
  readonly tool?: ToolSpec
  readonly subagent?: SubagentSpec
  readonly human?: HumanSpec
  readonly branch?: BranchSpec
  readonly loop?: LoopSpec
  readonly review?: ReviewSpec
}

/** The longest human-readable description a definition may carry. */
export const MAX_DEFINITION_DESCRIPTION = 500

export interface Definition {
  readonly v: typeof DEFINITION_SCHEMA_VERSION
  readonly id: string
  readonly name: string
  /** Optional human-readable summary; never used by the engine. */
  readonly description?: string
  readonly version: number
  readonly trigger: DefinitionTrigger
  readonly settings: DefinitionSettings
  readonly steps: readonly Step[]
}

const DEFINITION_KEYS = new Set([
  'v',
  'id',
  'name',
  'description',
  'version',
  'trigger',
  'settings',
  'steps',
])
const SETTINGS_KEYS = new Set([
  'allowModelStart',
  'risk',
  'gateOwnership',
  'maxBlocks',
  'allowIntent',
  'allowTools',
  'legacy',
  'gate',
  'gateIdentity',
])
const TRIGGER_KEYS = new Set([
  'kind',
  'match',
  'mode',
  'dedupe',
  'repeat',
  'applicability',
  'condition',
])
const MATCH_KEYS = new Set([
  'workspace',
  'session',
  'tool',
  'command',
  'path',
  'subject',
  'verdict',
  'classifier',
  'intent',
])
const STEP_KEYS = new Set([
  'id',
  'title',
  'executor',
  'prompt',
  'evidence',
  'next',
  'blockTurnClose',
  'nonCritical',
  'ownership',
  'legacy',
  'tool',
  'subagent',
  'human',
  'branch',
  'loop',
  'review',
])
const FILE_KEYS = new Set(['kind', 'path', 'minBytes', 'glob'])
const SPEC_KEYS = new Set(['kind'])
const ALL_KEYS = new Set(['kind', 'items'])
const RECORD_KEYS = new Set([
  'kind',
  'rule',
  'change',
  'verdict',
  'verdicts',
  'path',
  'phase',
  'scope',
  'task',
  'digest',
  'source',
])
const TOOL_EVIDENCE_KEYS = new Set(['kind', 'name', 'command', 'args'])
const CHECK_KEYS = new Set(['kind', 'command', 'source'])
const HUMAN_EVIDENCE_KEYS = new Set(['kind', 'answer'])
const DECLARATION_KEYS = new Set(['kind'])
const TOOL_SPEC_KEYS = new Set(['name', 'command', 'args'])
const SUBAGENT_KEYS = new Set(['provider', 'model', 'reasoningEffort', 'schema'])
const HUMAN_KEYS = new Set(['timeoutAction'])
const BRANCH_KEYS = new Set(['predicate', 'then', 'else'])
const LOOP_KEYS = new Set(['maxIterations', 'stop', 'next', 'cap', 'list'])
const REVIEW_KEYS = new Set(['target', 'instruction', 'scope', 'phase'])
const LEGACY_KEYS = new Set(['plugin', 'signal'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(definition: string, field: string, message: string): never {
  throw new Error(`workflow definition "${definition}" field "${field}" ${message}`)
}

function assertKnown(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  definition: string,
  field: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key))
      fail(definition, field === '' ? key : `${field}.${key}`, 'is not a known field')
  }
}

function nonEmptyString(value: unknown, definition: string, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(definition, field, 'must be a non-empty string')
  }
  return value
}

/** The optional description: display text, validated but never interpreted. */
function optionalDescription(value: unknown, definition: string): string | undefined {
  if (value === undefined) return undefined
  const text = nonEmptyString(value, definition, 'description')
  if (text.length > MAX_DEFINITION_DESCRIPTION) {
    fail(
      definition,
      'description',
      `must be at most ${String(MAX_DEFINITION_DESCRIPTION)} characters`,
    )
  }
  return text
}

function positiveInteger(value: unknown, definition: string, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    fail(definition, field, 'must be a positive integer')
  }
  return value
}

function optionalBoolean(value: unknown, definition: string, field: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') fail(definition, field, 'must be a boolean')
  return value
}

function isOneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  definition: string,
  field: string,
): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    fail(definition, field, `must be one of: ${allowed.join(', ')}`)
  }
  return value as T
}

function legacySource(raw: unknown, definition: string, field: string): LegacySource {
  if (!isRecord(raw)) fail(definition, field, 'must be an object')
  assertKnown(raw, LEGACY_KEYS, definition, field)
  return {
    plugin: nonEmptyString(raw.plugin, definition, `${field}.plugin`),
    signal: nonEmptyString(raw.signal, definition, `${field}.signal`),
  }
}

/**
 * A capture template: at most one `{name}`, no other brace. A template without
 * a capture is a literal and behaves exactly as before.
 */
function captureTemplate(value: unknown, definition: string, field: string): string {
  const template = nonEmptyString(value, definition, field)
  const captures = template.split(NAME_CAPTURE).length - 1
  if (captures > 1) fail(definition, field, `must not repeat the ${NAME_CAPTURE} capture`)
  const rest = template.replaceAll(NAME_CAPTURE, '')
  if (rest.includes('{') || rest.includes('}')) {
    fail(definition, field, `must carry at most one complete ${NAME_CAPTURE} capture`)
  }
  return template
}

function triggerMatch(raw: unknown, definition: string): TriggerMatch {
  if (!isRecord(raw)) fail(definition, 'trigger.match', 'must be an object')
  assertKnown(raw, MATCH_KEYS, definition, 'trigger.match')
  const match: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    match[key] = nonEmptyString(value, definition, `trigger.match.${key}`)
  }
  if (match.command !== undefined) {
    match.command = captureTemplate(match.command, definition, 'trigger.match.command')
  }
  if (match.path !== undefined) {
    match.path = captureTemplate(match.path, definition, 'trigger.match.path')
    if (match.path.includes(NAME_CAPTURE) && !match.path.split('/').includes(NAME_CAPTURE)) {
      fail(definition, 'trigger.match.path', `must use ${NAME_CAPTURE} as a whole path segment`)
    }
  }
  return match
}

function trigger(raw: unknown, definition: string): DefinitionTrigger {
  if (!isRecord(raw)) fail(definition, 'trigger', 'must be an object')
  assertKnown(raw, TRIGGER_KEYS, definition, 'trigger')
  const kind = isOneOf(raw.kind, DEFINITION_TRIGGER_KINDS, definition, 'trigger.kind')
  const mode = isOneOf(raw.mode, TRIGGER_MODES, definition, 'trigger.mode')
  const dedupe = isOneOf(raw.dedupe, DEDUPE_POLICIES, definition, 'trigger.dedupe')
  if (!DEDUPE_BY_TRIGGER[kind].includes(dedupe)) {
    throw new Error(
      `definition "${definition}": trigger.dedupe "${dedupe}" is not available for trigger kind "${kind}"`,
    )
  }
  const repeat = optionalBoolean(raw.repeat, definition, 'trigger.repeat')
  const applicability =
    raw.applicability === undefined
      ? undefined
      : isOneOf(raw.applicability, APPLICABILITY_KINDS, definition, 'trigger.applicability')
  let condition: Readonly<Record<string, unknown>> | undefined
  if (raw.condition !== undefined) {
    if (!isRecord(raw.condition))
      fail(definition, 'trigger.condition', 'must be a JSONLogic object')
    try {
      validateCondition(raw.condition, 'trigger.condition')
    } catch (error) {
      fail(definition, 'trigger.condition', error instanceof Error ? error.message : String(error))
    }
    condition = raw.condition
    if (kind !== 'turn.stopping') {
      fail(
        definition,
        'trigger.condition',
        'is evaluated at turn close only; declare it on a turn.stopping trigger',
      )
    }
  }
  const match = triggerMatch(raw.match ?? {}, definition)
  if (kind === 'intent' && match.command !== undefined) {
    fail(definition, 'trigger.match.command', 'is only valid for a deterministic trigger')
  }
  if (kind !== 'intent' && match.classifier !== undefined) {
    fail(definition, 'trigger.match.classifier', 'is only valid for the intent trigger')
  }
  if (kind !== 'intent' && match.intent !== undefined) {
    fail(definition, 'trigger.match.intent', 'is only valid for the intent trigger')
  }
  return {
    kind,
    match,
    mode,
    dedupe,
    ...(repeat === undefined ? {} : { repeat }),
    ...(applicability === undefined ? {} : { applicability }),
    ...(condition === undefined ? {} : { condition }),
  }
}

function settings(raw: unknown, definition: string): DefinitionSettings {
  if (!isRecord(raw)) fail(definition, 'settings', 'must be an object')
  assertKnown(raw, SETTINGS_KEYS, definition, 'settings')
  if (typeof raw.allowModelStart !== 'boolean') {
    fail(definition, 'settings.allowModelStart', 'must be a boolean')
  }
  const risk = isOneOf(raw.risk, RISKS, definition, 'settings.risk')
  const gateOwnership =
    raw.gateOwnership === undefined
      ? 'own'
      : isOneOf(raw.gateOwnership, GATE_OWNERSHIP, definition, 'settings.gateOwnership')
  // Omitted defaults to 3; a review run's refusal delivery is bounded by it.
  const maxBlocks =
    raw.maxBlocks === undefined
      ? 3
      : positiveInteger(raw.maxBlocks, definition, 'settings.maxBlocks')
  if (typeof raw.allowIntent !== 'boolean') {
    fail(definition, 'settings.allowIntent', 'must be a boolean')
  }
  const legacy =
    raw.legacy === undefined ? undefined : legacySource(raw.legacy, definition, 'settings.legacy')
  if (gateOwnership === 'defer' && legacy === undefined) {
    fail(definition, 'settings.legacy', 'is required when settings.gateOwnership is "defer"')
  }
  const gate =
    raw.gate === undefined
      ? undefined
      : isOneOf(raw.gate, DEFINITION_GATES, definition, 'settings.gate')
  let gateIdentity: string | undefined
  if (raw.gateIdentity !== undefined) {
    gateIdentity = nonEmptyString(raw.gateIdentity, definition, 'settings.gateIdentity')
    if (!DEFINITION_ID.test(gateIdentity)) {
      fail(definition, 'settings.gateIdentity', 'must match ^[a-z0-9][a-z0-9-]*$')
    }
  }
  if (gate === 'review' && gateIdentity === undefined) {
    fail(definition, 'settings.gateIdentity', 'is required when settings.gate is "review"')
  }
  if (gate !== 'review' && gateIdentity !== undefined) {
    fail(definition, 'settings.gateIdentity', 'is only valid when settings.gate is "review"')
  }
  let allowTools: readonly string[] | undefined
  if (raw.allowTools !== undefined) {
    if (!Array.isArray(raw.allowTools) || raw.allowTools.length === 0) {
      fail(definition, 'settings.allowTools', 'must be a non-empty list of tool names')
    }
    allowTools = raw.allowTools.map((name, index) =>
      nonEmptyString(name, definition, `settings.allowTools[${String(index)}]`),
    )
    if (new Set(allowTools).size !== allowTools.length) {
      fail(definition, 'settings.allowTools', 'must not contain a duplicate tool name')
    }
  }
  return {
    allowModelStart: raw.allowModelStart,
    risk,
    gateOwnership,
    maxBlocks,
    allowIntent: raw.allowIntent,
    ...(allowTools === undefined ? {} : { allowTools }),
    ...(legacy === undefined ? {} : { legacy }),
    ...(gate === undefined ? {} : { gate }),
    ...(gateIdentity === undefined ? {} : { gateIdentity }),
  }
}

function evidence(raw: unknown, definition: string, field: string): Evidence {
  if (!isRecord(raw)) fail(definition, field, 'must be an object')
  const kind = raw.kind
  if (typeof kind !== 'string' || !EVIDENCE_KINDS.includes(kind as EvidenceKind)) {
    fail(definition, `${field}.kind`, `must be one of: ${EVIDENCE_KINDS.join(', ')}`)
  }
  switch (kind as EvidenceKind) {
    case 'file': {
      assertKnown(raw, FILE_KEYS, definition, field)
      const minBytes =
        raw.minBytes === undefined
          ? undefined
          : positiveInteger(raw.minBytes, definition, `${field}.minBytes`)
      const glob = optionalBoolean(raw.glob, definition, `${field}.glob`)
      const path = nonEmptyString(raw.path, definition, `${field}.path`)
      if (glob !== true && /[*?]/u.test(path)) {
        fail(definition, `${field}.path`, 'must set glob: true when it contains a wildcard')
      }
      return {
        kind: 'file',
        path,
        ...(minBytes === undefined ? {} : { minBytes }),
        ...(glob === undefined ? {} : { glob }),
      }
    }
    case 'spec':
      assertKnown(raw, SPEC_KEYS, definition, field)
      return { kind: 'spec' }
    case 'all': {
      assertKnown(raw, ALL_KEYS, definition, field)
      if (!Array.isArray(raw.items) || raw.items.length === 0) {
        fail(definition, `${field}.items`, 'must be a non-empty list')
      }
      return {
        kind: 'all',
        items: raw.items.map((item, index) =>
          evidence(item, definition, `${field}.items[${String(index)}]`),
        ),
      }
    }
    case 'record': {
      assertKnown(raw, RECORD_KEYS, definition, field)
      const verdict =
        raw.verdict === undefined
          ? undefined
          : nonEmptyString(raw.verdict, definition, `${field}.verdict`)
      let verdicts: readonly string[] | undefined
      if (raw.verdicts !== undefined) {
        if (!Array.isArray(raw.verdicts) || raw.verdicts.length === 0) {
          fail(definition, `${field}.verdicts`, 'must be a non-empty list of verdicts')
        }
        verdicts = raw.verdicts.map((entry, index) =>
          nonEmptyString(entry, definition, `${field}.verdicts[${String(index)}]`),
        )
      }
      if ((verdict === undefined) === (verdicts === undefined)) {
        fail(definition, field, 'must declare exactly one of verdict or verdicts')
      }
      const record: RecordEvidence = {
        kind: 'record',
        rule: nonEmptyString(raw.rule, definition, `${field}.rule`),
        ...(verdict === undefined ? {} : { verdict }),
        ...(verdicts === undefined ? {} : { verdicts }),
        ...(raw.change === undefined
          ? {}
          : { change: nonEmptyString(raw.change, definition, `${field}.change`) }),
        ...(raw.path === undefined
          ? {}
          : { path: nonEmptyString(raw.path, definition, `${field}.path`) }),
        ...(raw.phase === undefined
          ? {}
          : { phase: nonEmptyString(raw.phase, definition, `${field}.phase`) }),
        ...(raw.scope === undefined
          ? {}
          : { scope: nonEmptyString(raw.scope, definition, `${field}.scope`) }),
        ...(raw.task === undefined
          ? {}
          : { task: nonEmptyString(raw.task, definition, `${field}.task`) }),
        ...(raw.source === undefined
          ? {}
          : {
              source: isOneOf(
                raw.source,
                ['review', 'checkpoint'] as const,
                definition,
                `${field}.source`,
              ),
            }),
      }
      if (raw.digest !== undefined) {
        if (
          typeof raw.digest !== 'string' ||
          (raw.digest !== 'current' &&
            raw.digest !== 'current-worktree' &&
            !/^[a-f0-9]{64}$/u.test(raw.digest))
        ) {
          fail(
            definition,
            `${field}.digest`,
            'must be "current", "current-worktree", or a 64-hex digest string',
          )
        }
        return { ...record, digest: raw.digest }
      }
      return record
    }
    case 'tool': {
      assertKnown(raw, TOOL_EVIDENCE_KEYS, definition, field)
      const name = nonEmptyString(raw.name, definition, `${field}.name`)
      if (raw.args !== undefined && !isRecord(raw.args)) {
        fail(definition, `${field}.args`, 'must be an object')
      }
      return {
        kind: 'tool',
        name,
        ...(raw.command === undefined
          ? {}
          : { command: nonEmptyString(raw.command, definition, `${field}.command`) }),
        ...(raw.args === undefined ? {} : { args: raw.args }),
      }
    }
    case 'check': {
      assertKnown(raw, CHECK_KEYS, definition, field)
      const source =
        raw.source === undefined
          ? undefined
          : isOneOf(
              raw.source,
              ['verify-settings', 'task-review-coverage'] as const,
              definition,
              `${field}.source`,
            )
      const command =
        raw.command === undefined
          ? undefined
          : nonEmptyString(raw.command, definition, `${field}.command`)
      if ((command === undefined) === (source === undefined)) {
        fail(definition, field, 'must declare exactly one of command or source')
      }
      return {
        kind: 'check',
        ...(command === undefined ? {} : { command }),
        ...(source === undefined ? {} : { source }),
      }
    }
    case 'human': {
      assertKnown(raw, HUMAN_EVIDENCE_KEYS, definition, field)
      const rawAnswer = raw.answer
      if (Array.isArray(rawAnswer)) {
        if (rawAnswer.length === 0)
          fail(definition, `${field}.answer`, 'must be a non-empty answer list')
        const answers = rawAnswer.map((answer, index) =>
          nonEmptyString(answer, definition, `${field}.answer[${String(index)}]`),
        )
        return { kind: 'human', answer: answers }
      }
      return { kind: 'human', answer: nonEmptyString(rawAnswer, definition, `${field}.answer`) }
    }
    case 'declaration':
      assertKnown(raw, DECLARATION_KEYS, definition, field)
      return { kind: 'declaration' }
  }
}

function toolSpec(raw: unknown, definition: string, field: string): ToolSpec {
  if (!isRecord(raw)) fail(definition, field, 'must be an object')
  assertKnown(raw, TOOL_SPEC_KEYS, definition, field)
  const name = nonEmptyString(raw.name, definition, `${field}.name`)
  if (raw.command !== undefined) nonEmptyString(raw.command, definition, `${field}.command`)
  if (raw.args !== undefined && !isRecord(raw.args))
    fail(definition, `${field}.args`, 'must be an object')
  if (raw.command === undefined && raw.args === undefined) {
    fail(definition, field, 'must declare a command or args')
  }
  return {
    name,
    ...(raw.command === undefined ? {} : { command: raw.command as string }),
    ...(raw.args === undefined ? {} : { args: raw.args }),
  }
}

const RESULT_SCHEMA_KEYS = new Set([
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'const',
])
const RESULT_SCHEMA_TYPES = new Set([
  'null',
  'boolean',
  'object',
  'array',
  'number',
  'integer',
  'string',
])

/** The closed JSON Schema subset a subagent result may use; unsupported keywords fail the load. */
export function resultSchemaShapeError(
  schema: Readonly<Record<string, unknown>>,
  depth = 0,
): string | undefined {
  if (depth > 8) return 'the result schema nests too deeply'
  for (const key of Object.keys(schema)) {
    if (!RESULT_SCHEMA_KEYS.has(key)) return `unsupported constraint "${key}"`
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (
      types.length === 0 ||
      types.some((entry) => typeof entry !== 'string' || !RESULT_SCHEMA_TYPES.has(entry))
    ) {
      return 'field "type" must name a supported JSON type'
    }
  }
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) {
    return 'field "enum" must be a non-empty list'
  }
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) || schema.required.some((entry) => typeof entry !== 'string'))
  ) {
    return 'field "required" must be a list of field names'
  }
  if (
    schema.additionalProperties !== undefined &&
    typeof schema.additionalProperties !== 'boolean'
  ) {
    return 'field "additionalProperties" must be a boolean'
  }
  if (schema.properties !== undefined) {
    if (!isRecord(schema.properties)) return 'field "properties" must be an object'
    for (const [key, child] of Object.entries(schema.properties)) {
      if (!isRecord(child)) return `properties.${key} must be a schema object`
      const error = resultSchemaShapeError(child, depth + 1)
      if (error !== undefined) return `properties.${key}: ${error}`
    }
  }
  if (schema.items !== undefined) {
    if (!isRecord(schema.items)) return 'field "items" must be a schema object'
    const error = resultSchemaShapeError(schema.items, depth + 1)
    if (error !== undefined) return `items: ${error}`
  }
  return undefined
}

function subagentSpec(raw: unknown, definition: string, field: string): SubagentSpec {
  if (!isRecord(raw)) fail(definition, field, 'must be an object')
  assertKnown(raw, SUBAGENT_KEYS, definition, field)
  const schema = raw.schema
  if (!isRecord(schema)) {
    fail(definition, `${field}.schema`, 'is required and must be a JSON schema object')
  }
  const shapeError = resultSchemaShapeError(schema)
  if (shapeError !== undefined) fail(definition, `${field}.schema`, shapeError)
  return {
    provider: nonEmptyString(raw.provider, definition, `${field}.provider`),
    ...(raw.model === undefined
      ? {}
      : { model: nonEmptyString(raw.model, definition, `${field}.model`) }),
    ...(raw.reasoningEffort === undefined
      ? {}
      : {
          reasoningEffort: nonEmptyString(
            raw.reasoningEffort,
            definition,
            `${field}.reasoningEffort`,
          ),
        }),
    schema,
  }
}

function humanSpec(raw: unknown, definition: string, field: string): HumanSpec {
  if (!isRecord(raw)) fail(definition, field, 'must be an object')
  assertKnown(raw, HUMAN_KEYS, definition, field)
  if (raw.timeoutAction === undefined) return {}
  return {
    timeoutAction: isOneOf(
      raw.timeoutAction,
      ['block', 'cancel'] as const,
      definition,
      `${field}.timeoutAction`,
    ),
  }
}

function jsonLogic(
  raw: unknown,
  definition: string,
  field: string,
): Readonly<Record<string, unknown>> {
  if (!isRecord(raw)) fail(definition, field, 'must be a JSONLogic object')
  return raw
}

function branchSpec(raw: unknown, definition: string, field: string): BranchSpec {
  if (!isRecord(raw)) fail(definition, field, 'must be an object')
  assertKnown(raw, BRANCH_KEYS, definition, field)
  return {
    predicate: jsonLogic(raw.predicate, definition, `${field}.predicate`),
    // biome-ignore lint/suspicious/noThenProperty: a branch target, not a thenable
    then: nonEmptyString(raw.then, definition, `${field}.then`),
    else: nonEmptyString(raw.else, definition, `${field}.else`),
  }
}

function reviewSpec(raw: unknown, definition: string, field: string): ReviewSpec {
  if (!isRecord(raw)) fail(definition, field, 'must be an object')
  assertKnown(raw, REVIEW_KEYS, definition, field)
  const target = nonEmptyString(raw.target, definition, `${field}.target`)
  const instruction = nonEmptyString(raw.instruction, definition, `${field}.instruction`)
  if (!DEFINITION_ID.test(instruction)) {
    fail(definition, `${field}.instruction`, 'must be a bundled instruction id (lowercase kebab)')
  }
  const scope = isOneOf(raw.scope, REVIEW_SCOPES, definition, `${field}.scope`)
  let phase: string | undefined
  if (raw.phase !== undefined) {
    phase = nonEmptyString(raw.phase, definition, `${field}.phase`)
    if (!DEFINITION_ID.test(phase)) {
      fail(definition, `${field}.phase`, 'must match ^[a-z0-9][a-z0-9-]*$')
    }
  }
  if (scope === 'task' && phase !== undefined) {
    fail(definition, `${field}.phase`, 'is only valid with scope "whole"')
  }
  return { target, instruction, scope, ...(phase === undefined ? {} : { phase }) }
}

function loopSpec(raw: unknown, definition: string, field: string): LoopSpec {
  if (!isRecord(raw)) fail(definition, field, 'must be an object')
  assertKnown(raw, LOOP_KEYS, definition, field)
  const maxIterations = positiveInteger(raw.maxIterations, definition, `${field}.maxIterations`)
  if (maxIterations > MAX_LOOP_ITERATIONS) {
    fail(definition, `${field}.maxIterations`, `must not exceed ${String(MAX_LOOP_ITERATIONS)}`)
  }
  const cap =
    raw.cap === undefined
      ? undefined
      : isOneOf(raw.cap, ['blocked', 'failed'] as const, definition, `${field}.cap`)
  return {
    maxIterations,
    stop: jsonLogic(raw.stop, definition, `${field}.stop`),
    next: nonEmptyString(raw.next, definition, `${field}.next`),
    ...(cap === undefined ? {} : { cap }),
    ...(raw.list === undefined
      ? {}
      : { list: nonEmptyString(raw.list, definition, `${field}.list`) }),
  }
}

function hasDeclaration(value: Evidence): boolean {
  if (value.kind === 'declaration') return true
  return value.kind === 'all' && value.items.some(hasDeclaration)
}

function assertTarget(
  target: unknown,
  definition: string,
  field: string,
  stepIds: ReadonlySet<string>,
): string {
  const id = nonEmptyString(target, definition, field)
  if (id !== 'end' && !stepIds.has(id)) {
    fail(definition, field, `names unknown step "${id}"`)
  }
  return id
}

function step(
  raw: unknown,
  definition: string,
  field: string,
  stepIds: ReadonlySet<string>,
  allowTools: ReadonlySet<string> | undefined,
): Step {
  if (!isRecord(raw)) fail(definition, field, 'must be an object')
  assertKnown(raw, STEP_KEYS, definition, field)
  const id = nonEmptyString(raw.id, definition, `${field}.id`)
  const title = nonEmptyString(raw.title, definition, `${field}.title`)
  const executor = isOneOf(raw.executor, EXECUTORS, definition, `${field}.executor`)
  if (raw.ownership !== undefined) {
    isOneOf(raw.ownership, GATE_OWNERSHIP, definition, `${field}.ownership`)
  }
  const legacy =
    raw.legacy === undefined ? undefined : legacySource(raw.legacy, definition, `${field}.legacy`)
  if (raw.ownership === 'defer' && legacy === undefined) {
    fail(definition, `${field}.legacy`, 'is required when ownership is "defer"')
  }
  const nonCritical = optionalBoolean(raw.nonCritical, definition, `${field}.nonCritical`)
  const blockTurnClose = optionalBoolean(raw.blockTurnClose, definition, `${field}.blockTurnClose`)
  const prompt =
    raw.prompt === undefined ? undefined : nonEmptyString(raw.prompt, definition, `${field}.prompt`)

  const built: {
    -readonly [K in keyof Step]: Step[K]
  } = { id, title, executor }
  if (prompt !== undefined) built.prompt = prompt
  if (blockTurnClose !== undefined) built.blockTurnClose = blockTurnClose
  if (nonCritical !== undefined) built.nonCritical = nonCritical
  if (raw.ownership !== undefined) built.ownership = raw.ownership as GateOwnership
  if (legacy !== undefined) built.legacy = legacy

  if (raw.evidence !== undefined) {
    const checked = evidence(raw.evidence, definition, `${field}.evidence`)
    if (checked.kind === 'declaration' && nonCritical !== true) {
      fail(
        definition,
        `${field}.evidence.kind`,
        'a declaration requires the step to be nonCritical',
      )
    }
    if (hasDeclaration(checked) && nonCritical !== true) {
      fail(
        definition,
        `${field}.evidence`,
        'a declaration item requires the step to be nonCritical',
      )
    }
    if (executor === 'main' && JSON.stringify(checked).length > 1_200) {
      fail(
        definition,
        `${field}.evidence`,
        'is too long to fit the bounded main-step steer; shorten or split the contract',
      )
    }
    built.evidence = checked
  }

  switch (executor) {
    case 'main':
      if (prompt === undefined) fail(definition, `${field}.prompt`, 'is required for a main step')
      if (built.evidence === undefined)
        fail(definition, `${field}.evidence`, 'is required for a main step')
      break
    case 'subagent':
      if (raw.subagent === undefined)
        fail(definition, `${field}.subagent`, 'is required for a subagent step')
      built.subagent = subagentSpec(raw.subagent, definition, `${field}.subagent`)
      if (prompt === undefined)
        fail(definition, `${field}.prompt`, 'is required for a subagent step')
      if (built.evidence === undefined)
        fail(definition, `${field}.evidence`, 'is required for a subagent step')
      break
    case 'tool': {
      if (raw.tool === undefined) fail(definition, `${field}.tool`, 'is required for a tool step')
      const spec = toolSpec(raw.tool, definition, `${field}.tool`)
      if (allowTools === undefined || !allowTools.has(spec.name)) {
        fail(definition, `settings.allowTools`, `must list "${spec.name}" for the tool step`)
      }
      built.tool = spec
      if (built.evidence === undefined)
        fail(definition, `${field}.evidence`, 'is required for a tool step')
      break
    }
    case 'human':
      if (raw.human !== undefined) built.human = humanSpec(raw.human, definition, `${field}.human`)
      if (prompt === undefined) fail(definition, `${field}.prompt`, 'is required for a human step')
      if (built.evidence === undefined)
        fail(definition, `${field}.evidence`, 'is required for a human step')
      if (built.evidence.kind !== 'human') {
        fail(definition, `${field}.evidence.kind`, 'must be "human" for a human step')
      }
      break
    case 'branch':
      if (raw.branch === undefined)
        fail(definition, `${field}.branch`, 'is required for a branch step')
      built.branch = branchSpec(raw.branch, definition, `${field}.branch`)
      assertTarget(built.branch.then, definition, `${field}.branch.then`, stepIds)
      assertTarget(built.branch.else, definition, `${field}.branch.else`, stepIds)
      break
    case 'loop': {
      if (raw.loop === undefined) fail(definition, `${field}.loop`, 'is required for a loop step')
      const spec = loopSpec(raw.loop, definition, `${field}.loop`)
      assertTarget(spec.next, definition, `${field}.loop.next`, stepIds)
      built.loop = spec
      break
    }
    case 'review': {
      if (raw.review === undefined)
        fail(definition, `${field}.review`, 'is required for a review step')
      built.review = reviewSpec(raw.review, definition, `${field}.review`)
      if (built.evidence === undefined)
        fail(definition, `${field}.evidence`, 'is required for a review step')
      break
    }
  }

  // An object for a different executor is an unknown field for this step, not
  // a silently ignored extra.
  const executorFields = ['tool', 'subagent', 'human', 'branch', 'loop', 'review'] as const
  for (const key of executorFields) {
    if (raw[key] !== undefined && key !== executor) {
      fail(definition, `${field}.${key}`, `is not valid on a ${executor} step`)
    }
  }

  if (raw.next !== undefined) {
    built.next = assertTarget(raw.next, definition, `${field}.next`, stepIds)
  }
  if (executor === 'branch') {
    if (built.next !== undefined)
      fail(definition, `${field}.next`, 'is not allowed on a branch step')
  } else if (executor === 'loop') {
    if (built.next !== undefined) fail(definition, `${field}.next`, 'is not allowed on a loop step')
  } else if (built.next === undefined) {
    fail(definition, `${field}.next`, 'is required for every step except branch and loop')
  }
  if (built.next === id) {
    fail(definition, `${field}.next`, 'must not name its own step; use a loop step')
  }
  return built
}

/**
 * Reject a cycle formed by ordinary or branch edges: only the explicit `loop`
 * executor may iterate, and it must declare a bound and an exit. A loop's own
 * `next` is its exit, so it cannot close a cycle.
 */
function assertAcyclic(definition: string, steps: readonly Step[]): void {
  const edges = new Map<string, Array<{ to: string; field: string }>>()
  steps.forEach((entry, index) => {
    const field = `steps[${String(index)}]`
    const outgoing: Array<{ to: string; field: string }> = []
    if (entry.branch !== undefined) {
      if (entry.branch.then !== 'end') {
        outgoing.push({ to: entry.branch.then, field: `${field}.branch.then` })
      }
      if (entry.branch.else !== 'end') {
        outgoing.push({ to: entry.branch.else, field: `${field}.branch.else` })
      }
    } else if (entry.loop !== undefined) {
      if (entry.loop.next !== 'end') {
        outgoing.push({ to: entry.loop.next, field: `${field}.loop.next` })
      }
    } else if (entry.next !== undefined && entry.next !== 'end') {
      outgoing.push({ to: entry.next, field: `${field}.next` })
    }
    edges.set(entry.id, outgoing)
  })
  const state = new Map<string, 'visiting' | 'done'>()
  const stack: string[] = []
  const visit = (id: string): void => {
    state.set(id, 'visiting')
    stack.push(id)
    for (const edge of edges.get(id) ?? []) {
      if (state.get(edge.to) === 'visiting') {
        const cycle = stack.slice(stack.indexOf(edge.to))
        fail(
          definition,
          edge.field,
          `forms a cycle (${[...cycle, edge.to].join(' -> ')}); use an explicit loop step with a bound`,
        )
      }
      if (state.get(edge.to) === undefined) visit(edge.to)
    }
    stack.pop()
    state.set(id, 'done')
  }
  for (const entry of steps) {
    if (state.get(entry.id) === undefined) visit(entry.id)
  }
}

/** The first credential-shaped string in a definition, with its field path. */
function credentialField(value: unknown, path: string): string | undefined {
  if (typeof value === 'string') {
    return CREDENTIAL_VALUE.test(value) ? path : undefined
  }
  if (Array.isArray(value)) {
    for (const [index, entry] of value.entries()) {
      const found = credentialField(entry, `${path}[${String(index)}]`)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      const found = credentialField(entry, path === '' ? key : `${path}.${key}`)
      if (found !== undefined) return found
    }
  }
  return undefined
}

/**
 * The whole-spec review identity the engine's built-in `spec-review` definition
 * owns. A whole-spec review step that declares it shares that canonical record:
 * a current PASS settles the step without starting a second review, and the
 * built-in trigger sees the same record.
 */
export const SHARED_SPEC_REVIEW_IDENTITY = 'spec-review'

/** The canonical whole-spec record the shared identity reads and writes. */
export const SHARED_SPEC_REVIEW_PATH = `.dsh/workflows/records/${SHARED_SPEC_REVIEW_IDENTITY}/{name}/spec.json`

/**
 * The definition a retry remedy may tell the model to start. A gated flow (the
 * intake) refuses a model start, so its shared whole-spec review is retried
 * through the built-in definition that owns the same record.
 */
export function retryReviewDefinitionId(definition: Definition): string {
  return definition.settings.gate === 'review' ? definition.id : SHARED_SPEC_REVIEW_IDENTITY
}

/**
 * Whether a whole-spec step opts into the shared spec-review record. The step's
 * own gate identity must differ, so the built-in definition keeps its store.
 */
function sharesSpecReview(
  ownIdentity: string,
  evidence: RecordEvidence | undefined,
  scope: string | undefined,
  phase: string | undefined,
): boolean {
  return (
    ownIdentity !== SHARED_SPEC_REVIEW_IDENTITY &&
    evidence?.rule === SHARED_SPEC_REVIEW_IDENTITY &&
    scope === 'whole' &&
    (phase ?? 'spec') === 'spec'
  )
}

function stepSharesSpecReview(definition: Definition, step: Step): boolean {
  return sharesSpecReview(
    definition.settings.gateIdentity ?? definition.id,
    step.evidence?.kind === 'record' ? step.evidence : undefined,
    step.review?.scope,
    step.review?.phase,
  )
}

/** The rule a review step's record carries: the shared identity or its gate identity. */
export function reviewIdentityOf(definition: Definition, step: Step): string {
  return stepSharesSpecReview(definition, step)
    ? SHARED_SPEC_REVIEW_IDENTITY
    : (definition.settings.gateIdentity ?? definition.id)
}

/**
 * The store a review step writes: the shared identity's store, else the
 * definition's own directory (the rule and the store are separate facts).
 */
export function reviewStoreOf(definition: Definition, step: Step): string {
  return stepSharesSpecReview(definition, step) ? SHARED_SPEC_REVIEW_IDENTITY : definition.id
}

/** Validate one raw definition; every failure names the definition and field. */
export function validateDefinition(raw: unknown, source = 'definition'): Definition {
  if (!isRecord(raw)) throw new Error(`workflow definition "${source}" must be an object`)
  const definition = nonEmptyString(raw.id, source, 'id')
  if (!DEFINITION_ID.test(definition)) {
    fail(definition, 'id', 'must match ^[a-z0-9][a-z0-9-]*$')
  }
  assertKnown(raw, DEFINITION_KEYS, definition, '')
  const credential = credentialField(raw, '')
  if (credential !== undefined) {
    fail(definition, credential, 'must not carry a credential-shaped value')
  }
  if (raw.v !== DEFINITION_SCHEMA_VERSION) {
    fail(definition, 'v', `must be ${String(DEFINITION_SCHEMA_VERSION)}`)
  }
  const name = nonEmptyString(raw.name, definition, 'name')
  const description = optionalDescription(raw.description, definition)
  const version = positiveInteger(raw.version, definition, 'version')
  const triggerValue = trigger(raw.trigger, definition)
  const settingsValue = settings(raw.settings, definition)
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
    fail(definition, 'steps', 'must be a non-empty list')
  }
  const ids = new Set<string>()
  const stepIds = new Set<string>()
  for (const [index, entry] of raw.steps.entries()) {
    if (!isRecord(entry)) fail(definition, `steps[${String(index)}]`, 'must be an object')
    const id = nonEmptyString(entry.id, definition, `steps[${String(index)}].id`)
    if (id === 'end') {
      fail(
        definition,
        `steps[${String(index)}].id`,
        'must not use the reserved terminal value "end"',
      )
    }
    if (ids.has(id)) fail(definition, `steps[${String(index)}].id`, `is duplicated ("${id}")`)
    ids.add(id)
    stepIds.add(id)
  }
  const allowTools =
    settingsValue.allowTools === undefined ? undefined : new Set(settingsValue.allowTools)
  const steps = raw.steps.map((entry, index) =>
    step(entry, definition, `steps[${String(index)}]`, stepIds, allowTools),
  )
  // Every review step, gated or not, settles only from the review record it
  // wrote: the executor and the intake reuse path both rely on this contract.
  for (const [reviewIndex, reviewStep] of steps.entries()) {
    if (reviewStep.executor !== 'review') continue
    const reviewEvidence = reviewStep.evidence
    const reviewField = `steps[${String(reviewIndex)}].evidence`
    if (reviewEvidence === undefined || reviewEvidence.kind !== 'record') {
      fail(
        definition,
        `${reviewField}.kind`,
        'must be "record"; a review step settles only from its matching verdict record',
      )
    }
    const reviewRule = settingsValue.gateIdentity ?? definition
    // A whole-spec review may opt into the engine's shared spec-review identity:
    // the built-in definition and the contributed intake then share one record,
    // so a current PASS settles both and never starts a second review. The
    // allowance names only that canonical record; every other step must keep its
    // definition's own identity.
    const sharedSpecReview =
      reviewEvidence.rule === SHARED_SPEC_REVIEW_IDENTITY &&
      reviewRule !== SHARED_SPEC_REVIEW_IDENTITY
    if (sharedSpecReview) {
      if (reviewStep.review?.scope !== 'whole' || (reviewStep.review.phase ?? 'spec') !== 'spec') {
        fail(
          definition,
          `${reviewField}.rule`,
          `the shared "${SHARED_SPEC_REVIEW_IDENTITY}" identity requires a whole-spec review step`,
        )
      }
    } else if (reviewEvidence.rule !== reviewRule) {
      fail(
        definition,
        `${reviewField}.rule`,
        `must be "${reviewRule}" so the step cannot point at another record`,
      )
    }
    const scope = reviewStep.review?.scope
    if (reviewEvidence.path === undefined) {
      fail(definition, `${reviewField}.path`, 'must declare the review record path')
    }
    const normalizedPath = reviewEvidence.path.replaceAll('\\', '/')
    const recordOwner = sharedSpecReview ? SHARED_SPEC_REVIEW_IDENTITY : definition
    if (!normalizedPath.startsWith(`.dsh/workflows/records/${recordOwner}/`)) {
      fail(
        definition,
        `${reviewField}.path`,
        `must stay under .dsh/workflows/records/${recordOwner}/; another definition's record never satisfies this review`,
      )
    }
    if (sharedSpecReview && normalizedPath !== SHARED_SPEC_REVIEW_PATH) {
      fail(
        definition,
        `${reviewField}.path`,
        `must be "${SHARED_SPEC_REVIEW_PATH}"; the shared identity reads only its canonical whole-spec record`,
      )
    }
    if (scope === 'task' && !normalizedPath.includes('/tasks/')) {
      fail(definition, `${reviewField}.path`, 'must use the tasks/ record directory')
    }
    if (
      scope === 'whole' &&
      !normalizedPath.endsWith(`/${reviewStep.review?.phase ?? 'spec'}.json`)
    ) {
      fail(definition, `${reviewField}.path`, 'must use the review phase record file')
    }
    if (scope !== undefined && reviewEvidence.scope !== scope) {
      fail(definition, `${reviewField}.scope`, `must match the review scope "${scope}"`)
    }
    if (
      scope === 'whole' &&
      reviewEvidence.digest !== 'current' &&
      reviewEvidence.digest !== 'current-worktree'
    ) {
      fail(
        definition,
        `${reviewField}.digest`,
        'must be "current" or "current-worktree" so a whole-scope verdict is bound to the current inputs',
      )
    }
    // The contract is bound to the run's own change and task: a literal id
    // would let the intake reuse another task's PASS before any review starts.
    if (reviewEvidence.change !== '{name}') {
      fail(definition, `${reviewField}.change`, 'must be the {name} placeholder')
    }
    if (!reviewEvidence.path.includes('{name}')) {
      fail(definition, `${reviewField}.path`, 'must carry the {name} placeholder')
    }
    if (scope === 'task') {
      if (reviewEvidence.task !== '{taskId}') {
        fail(
          definition,
          `${reviewField}.task`,
          'must be the {taskId} placeholder for a task-scoped review record',
        )
      }
      if (!reviewEvidence.path.includes('{taskId}')) {
        fail(definition, `${reviewField}.path`, 'must carry the {taskId} placeholder')
      }
    }
    // A review gate must be able to PASS; only an ERROR may also settle it for
    // an intermediate close. Any other accepted verdict cannot complete it.
    const accepted = reviewEvidence.verdicts ?? [reviewEvidence.verdict]
    if (
      !accepted.includes('PASS') ||
      accepted.some((verdict) => verdict !== 'PASS' && verdict !== 'ERROR')
    ) {
      fail(
        definition,
        `${reviewField}.verdicts`,
        'must accept PASS and may accept ERROR; no other verdict settles a review step',
      )
    }
  }
  if (settingsValue.gate === 'review') {
    const reviewSteps = steps.filter((entry) => entry.executor === 'review')
    if (reviewSteps.length !== 1) {
      fail(
        definition,
        'steps',
        'must declare exactly one "review" step for the "review" gate so a local copy cannot drop it',
      )
    }
    const reviewStep = reviewSteps[0]
    if (reviewStep?.blockTurnClose !== true) {
      fail(
        definition,
        'steps',
        'the "review" step must set blockTurnClose: true; the gate is never a non-blocking step',
      )
    }
  }
  assertAcyclic(definition, steps)
  return {
    v: DEFINITION_SCHEMA_VERSION,
    id: definition,
    name,
    ...(description === undefined ? {} : { description }),
    version,
    trigger: triggerValue,
    settings: settingsValue,
    steps,
  }
}

/** The host approval store; signed with the host key. */
export function workspaceDefinitionsDirectory(workspace: string): string {
  return join(workspace, '.dsh', 'workflows', 'definitions')
}

/** Model-writable drafts; the loader never reads this directory. */
export function workspaceDraftsDirectory(workspace: string): string {
  return join(workspace, '.dsh', 'workflows', 'drafts')
}

/** One step's effective ownership after the definition and profile resolve. */
export interface ResolvedStepOwnership {
  readonly id: string
  readonly ownership: GateOwnership
  readonly legacy?: LegacySource
}

export interface OwnershipResolution {
  /** The definition-level ownership after the profile switch resolves it. */
  readonly ownership: GateOwnership
  readonly steps: readonly ResolvedStepOwnership[]
  /** One load-refusing line per illegal combination. */
  readonly issues: readonly string[]
}

/** The legacy plugins this engine knows how to defer to. */
export const KNOWN_LEGACY_SOURCES = ['goal-continuity'] as const

/** Whether one legacy signal would actually steer right now. */
function signalEnabled(
  plugin: string,
  signal: string,
  installed: ReadonlySet<string>,
  enabled: ReadonlySet<string> | undefined,
): boolean {
  if (enabled === undefined) return installed.has(plugin)
  return enabled.has(`${plugin}/${signal}`)
}

/** The legacy signal state a load or gate decision resolves against. */
export interface LegacySignalState {
  readonly installed: ReadonlySet<string>
  /** `${plugin}/${signal}` entries that would actually steer. */
  readonly enabled: ReadonlySet<string>
}

/** The exact profile switch that owns each legacy signal. */
export const SWITCH_BY_SIGNAL: Readonly<Record<string, string>> = {
  work_checkpoint: 'checkpoint.automation',
  'verification-gate': 'the verification-gate row',
}

function retirementRemedy(
  plugin: string,
  signal: string,
  state: 'not-installed' | 'disabled' | 'enabled',
): string {
  const key = `"${plugin}/${signal}"`
  const switchName = SWITCH_BY_SIGNAL[signal] ?? 'its gate-only switch'
  if (state === 'enabled') {
    return `${key} is still enabled via ${switchName}; set ${switchName} to false or declare the definition defer in the same change`
  }
  if (state === 'disabled') {
    return `${key} is installed but ${switchName} is off; a deferred definition would have no enforcing legacy gate — set ${switchName} to true or declare the definition own`
  }
  return `${key} is not installed; install it or move ownership in the "retire-legacy-gates" change`
}

/** One issue line that names the definition, optional step, and remedy. */
function issue(
  definition: string,
  step: string | undefined,
  plugin: string,
  signal: string,
  state: 'not-installed' | 'disabled' | 'enabled',
): string {
  const subject = step === undefined ? '' : `step "${step}" `
  return `workflow definition "${definition}": ${subject}${retirementRemedy(plugin, signal, state)}`
}

/**
 * Resolve ownership per definition and step against the installed and enabled
 * legacy sources. A `defer` needs an enabled source; an `own` step may not
 * declare an enabled source for the same behavior. A deferred definition
 * defers every step, so only a definition-level `own` can carry a deferred
 * step such as `spec-review`.
 */
export function resolveOwnership(
  definition: Definition,
  installed: ReadonlySet<string>,
  enabledSignals?: ReadonlySet<string>,
): OwnershipResolution {
  const issues: string[] = []
  const settings = definition.settings
  const stateOf = (plugin: string, signal: string): 'not-installed' | 'disabled' | 'enabled' => {
    if (!installed.has(plugin)) return 'not-installed'
    return signalEnabled(plugin, signal, installed, enabledSignals) ? 'enabled' : 'disabled'
  }
  // A shipped or contributed definition follows the profile's per-signal
  // switch; a local copy keeps its declaration and must agree with the switch.
  // Definition-level switch resolution is limited to the review gate: the
  // review rules are the built-in process and must flip without an edit.
  const source = sourceOf(definition)
  const switchResolved = source === 'shipped' || source === 'plugin'
  const definitionResolved = switchResolved && settings.gate === 'review'
  const declaredDeferred = settings.gateOwnership === 'defer'
  const definitionSwitchEnabled =
    definitionResolved &&
    settings.legacy !== undefined &&
    stateOf(settings.legacy.plugin, settings.legacy.signal) === 'enabled'
  const definitionDeferred = declaredDeferred || definitionSwitchEnabled
  if (declaredDeferred) {
    const legacy = settings.legacy
    if (legacy !== undefined && stateOf(legacy.plugin, legacy.signal) !== 'enabled') {
      issues.push(
        issue(
          definition.id,
          undefined,
          legacy.plugin,
          legacy.signal,
          stateOf(legacy.plugin, legacy.signal),
        ),
      )
    }
  } else if (!definitionResolved && settings.legacy !== undefined) {
    const state = stateOf(settings.legacy.plugin, settings.legacy.signal)
    if (state === 'enabled') {
      issues.push(
        issue(definition.id, undefined, settings.legacy.plugin, settings.legacy.signal, state),
      )
    }
  }
  const steps = definition.steps.map((step): ResolvedStepOwnership => {
    const declaredOwnership = definitionDeferred ? 'defer' : (step.ownership ?? 'own')
    const legacy = definitionDeferred ? (step.legacy ?? settings.legacy) : step.legacy
    // A switch-resolved own step whose legacy signal is enabled is effectively
    // deferred for this profile, without editing the definition.
    const stepSwitchEnabled =
      !declaredDeferred &&
      switchResolved &&
      declaredOwnership === 'own' &&
      legacy !== undefined &&
      stateOf(legacy.plugin, legacy.signal) === 'enabled'
    const ownership: GateOwnership = stepSwitchEnabled ? 'defer' : declaredOwnership
    if (definitionDeferred) {
      if (step.ownership === 'own' && declaredDeferred) {
        issues.push(
          `workflow definition "${definition.id}": step "${step.id}" claims ownership inside a deferred definition; a deferred definition defers every step`,
        )
      }
      if (
        step.legacy !== undefined &&
        stateOf(step.legacy.plugin, step.legacy.signal) !== 'enabled'
      ) {
        issues.push(
          issue(
            definition.id,
            step.id,
            step.legacy.plugin,
            step.legacy.signal,
            stateOf(step.legacy.plugin, step.legacy.signal),
          ),
        )
      }
    } else if (declaredOwnership === 'defer') {
      if (legacy === undefined) {
        issues.push(
          `workflow definition "${definition.id}": step "${step.id}" declares a defer without a legacy source`,
        )
      } else if (stateOf(legacy.plugin, legacy.signal) !== 'enabled') {
        issues.push(
          issue(
            definition.id,
            step.id,
            legacy.plugin,
            legacy.signal,
            stateOf(legacy.plugin, legacy.signal),
          ),
        )
      }
    } else if (!switchResolved && legacy !== undefined) {
      const state = stateOf(legacy.plugin, legacy.signal)
      if (state === 'enabled')
        issues.push(issue(definition.id, step.id, legacy.plugin, legacy.signal, state))
    }
    return { id: step.id, ownership, ...(legacy === undefined ? {} : { legacy }) }
  })
  return { ownership: definitionDeferred ? 'defer' : 'own', steps, issues }
}

/** Read and validate one definition file. */
export function readDefinitionFile(file: string): Definition {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(
      `workflow definition ${file} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  return validateDefinition(raw, file)
}

/**
 * The shipped definition directory. Like the trigger catalog it resolves from
 * both `src/host` during a source test and `lib` after compilation.
 */
export function shippedDefinitionsDirectory(): string {
  const candidates = [
    fileURLToPath(new URL('../../assets/definitions', import.meta.url)),
    fileURLToPath(new URL('../assets/definitions', import.meta.url)),
  ]
  const found = candidates.find((candidate) => existsSync(candidate))
  if (found === undefined) {
    throw new Error(`workflow definitions were not found at ${candidates.join(' or ')}`)
  }
  return found
}

/** Mark a validated definition with where it came from. */
const DEFINITION_SOURCES = new WeakMap<Definition, DefinitionSource>()

export function withSource(definition: Definition, source: DefinitionSource): Definition {
  DEFINITION_SOURCES.set(definition, source)
  return definition
}

/** The loader-assigned source of one definition; absent means a local/unknown copy. */
export function sourceOf(definition: Definition): DefinitionSource | undefined {
  return DEFINITION_SOURCES.get(definition)
}

/** Load every shipped definition; a duplicate id or invalid file fails the load. */
export function loadShippedDefinitions(): Definition[] {
  const directory = shippedDefinitionsDirectory()
  const definitions: Definition[] = []
  const ids = new Set<string>()
  for (const name of readdirSync(directory)
    .filter((entry) => entry.endsWith('.json'))
    .sort()) {
    const definition = withSource(readDefinitionFile(join(directory, name)), 'shipped')
    if (ids.has(definition.id)) {
      throw new Error(`workflow definition "${definition.id}" is shipped twice`)
    }
    ids.add(definition.id)
    definitions.push(definition)
  }
  return definitions
}
