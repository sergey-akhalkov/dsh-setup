/**
 * Workflow definitions are closed-schema JSON data. Every field is validated
 * before a definition can be listed or started; an unknown field, a duplicate
 * step id, or an edge that names no step fails the load and names the
 * definition and the field, never a bare stack trace.
 */
export declare const DEFINITION_SCHEMA_VERSION = 1;
/** A definition id is also its install file name, so it must be path-safe. */
export declare const DEFINITION_ID: RegExp;
/** The deterministic event kinds a definition trigger may observe. */
export declare const OBLIGATION_EVENT_KINDS: readonly ["turn.stopping", "tool.pre-execute", "tool.result", "fs.change", "subagent.end", "review.record"];
export type ObligationEventKind = (typeof OBLIGATION_EVENT_KINDS)[number];
/** The optional intent trigger is a separate kind, never a deterministic event. */
export declare const DEFINITION_TRIGGER_KINDS: readonly ["turn.stopping", "tool.pre-execute", "tool.result", "fs.change", "subagent.end", "review.record", "intent"];
export type DefinitionTriggerKind = (typeof DEFINITION_TRIGGER_KINDS)[number];
export declare const TRIGGER_MODES: readonly ["shadow", "active"];
export type TriggerMode = (typeof TRIGGER_MODES)[number];
/** De-duplication identities: a trigger, a session, and the event subject. */
export declare const DEDUPE_POLICIES: readonly ["none", "turn", "path+content-hash", "callId", "name"];
export type DedupePolicy = (typeof DEDUPE_POLICIES)[number];
/** Which dedupe identities each event kind can actually provide. */
export declare const DEDUPE_BY_TRIGGER: Record<DefinitionTriggerKind, readonly DedupePolicy[]>;
/** The one applicability decision a definition may declare for a trigger. */
export declare const APPLICABILITY_KINDS: readonly ["checkpoint-required", "code-write"];
export type ApplicabilityKind = (typeof APPLICABILITY_KINDS)[number];
/** The one capture placeholder a command template or path glob may carry. */
export declare const NAME_CAPTURE = "{name}";
/** Filters are exact strings except the two workspace/path globs. */
export interface TriggerMatch {
    readonly workspace?: string;
    readonly session?: string;
    readonly tool?: string;
    /** A normalized command template carrying at most one `{name}` capture. */
    readonly command?: string;
    /** A path glob carrying at most one `{name}` capture. */
    readonly path?: string;
    readonly subject?: string;
    readonly verdict?: string;
    readonly classifier?: string;
    /** The classified intent name, for the optional intent trigger. */
    readonly intent?: string;
}
export interface DefinitionTrigger {
    readonly kind: DefinitionTriggerKind;
    readonly match: TriggerMatch;
    readonly mode: TriggerMode;
    readonly dedupe: DedupePolicy;
    readonly repeat?: boolean;
    readonly applicability?: ApplicabilityKind;
    /** A bounded JSONLogic predicate over the trigger context; false produces no run. */
    readonly condition?: Readonly<Record<string, unknown>>;
}
export declare const EXECUTORS: readonly ["main", "subagent", "tool", "branch", "loop", "human", "review"];
export type Executor = (typeof EXECUTORS)[number];
export declare const RISKS: readonly ["low", "medium", "high"];
export type Risk = (typeof RISKS)[number];
export declare const GATE_OWNERSHIP: readonly ["own", "defer"];
export type GateOwnership = (typeof GATE_OWNERSHIP)[number];
/** The closed engine gate a definition may declare; the engine owns each. */
export declare const DEFINITION_GATES: readonly ["intake", "review"];
export type DefinitionGate = (typeof DEFINITION_GATES)[number];
/** The legacy gate a deferred definition or step defers to. */
export interface LegacySource {
    readonly plugin: string;
    readonly signal: string;
}
/**
 * Where a definition came from. The loader sets this after validation; it is
 * not a JSON field. A shipped or contributed definition resolves its effective
 * ownership from the profile's per-signal switch, while a local copy keeps its
 * declared ownership and must agree with the switch.
 */
export type DefinitionSource = 'shipped' | 'plugin' | 'local';
export interface DefinitionSettings {
    readonly allowModelStart: boolean;
    readonly risk: Risk;
    readonly gateOwnership: GateOwnership;
    readonly maxBlocks: number;
    readonly allowIntent: boolean;
    /** Tool names a `tool` step may call. */
    readonly allowTools?: readonly string[];
    readonly legacy?: LegacySource;
    /** The engine-owned gate this definition selects, if any. */
    readonly gate?: DefinitionGate;
    /** A stable gate identity a local copy may not remove or narrow. */
    readonly gateIdentity?: string;
}
export declare const EVIDENCE_KINDS: readonly ["file", "spec", "record", "tool", "check", "human", "all", "declaration"];
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];
export interface FileEvidence {
    readonly kind: 'file';
    /** Workspace-relative path; `glob` enables `*`/`**` segments. */
    readonly path: string;
    readonly minBytes?: number;
    readonly glob?: boolean;
}
/** A change carries a delta spec under `specs/` or declares `skip_specs: true`. */
export interface SpecEvidence {
    readonly kind: 'spec';
}
export interface AllEvidence {
    readonly kind: 'all';
    readonly items: readonly Evidence[];
}
export interface RecordEvidence {
    readonly kind: 'record';
    readonly rule: string;
    /** Matched when declared; a checkpoint record carries no change. */
    readonly change?: string;
    /** The single accepted verdict; exactly one of verdict/verdicts is required. */
    readonly verdict?: string;
    /** Every accepted verdict; for a task review that is PASS or ERROR. */
    readonly verdicts?: readonly string[];
    /** Workspace-relative record path; derived from rule/change/phase when absent. */
    readonly path?: string;
    readonly phase?: string;
    readonly scope?: string;
    readonly task?: string;
    /**
     * `current` compares the record's digest with the change's current digest;
     * `current-worktree` also binds the current worktree digest.
     */
    readonly digest?: 'current' | 'current-worktree' | string;
    /** `review` (default) or the goal-continuity checkpoint record. */
    readonly source?: 'review' | 'checkpoint';
}
export interface ToolCallEvidence {
    readonly kind: 'tool';
    readonly name: string;
    readonly command?: string;
    readonly args?: Readonly<Record<string, unknown>>;
}
export interface CheckEvidence {
    readonly kind: 'check';
    readonly command?: string;
    /** erify-settings reads the validated profile command list. */
    readonly source?: 'verify-settings' | 'task-review-coverage';
}
export interface HumanEvidence {
    readonly kind: 'human';
    /** Every declared accepted answer; only a match completes the step. */
    readonly answer: string | readonly string[];
}
export interface DeclarationEvidence {
    readonly kind: 'declaration';
}
export type Evidence = FileEvidence | SpecEvidence | AllEvidence | RecordEvidence | ToolCallEvidence | CheckEvidence | HumanEvidence | DeclarationEvidence;
/** A fixed tool call; `{name}` is the only interpolation and is validated. */
export interface ToolSpec {
    readonly name: string;
    readonly command?: string;
    readonly args?: Readonly<Record<string, unknown>>;
}
/** The native review executor's step configuration. */
export interface ReviewSpec {
    /** A reviewer id from the workflows row's `reviewers` map, never a provider. */
    readonly target: string;
    /** A bundled review instruction id under `assets/reviews/<id>.md`. */
    readonly instruction: string;
    readonly scope: 'whole' | 'task';
    /** The record phase for a whole-scope review; absent for task scope. */
    readonly phase?: string;
}
export declare const REVIEW_SCOPES: readonly ["whole", "task"];
export type ReviewScope = (typeof REVIEW_SCOPES)[number];
export interface SubagentSpec {
    readonly provider: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
    /** Required closed result schema; a child result that does not match fails the step. */
    readonly schema: Readonly<Record<string, unknown>>;
}
export interface HumanSpec {
    readonly timeoutAction?: 'block' | 'cancel';
}
export interface BranchSpec {
    readonly predicate: Readonly<Record<string, unknown>>;
    readonly then: string;
    readonly else: string;
}
export interface LoopSpec {
    readonly maxIterations: number;
    readonly stop: Readonly<Record<string, unknown>>;
    readonly next: string;
    readonly cap?: 'blocked' | 'failed';
    /** An optional context key holding the list to iterate over. */
    readonly list?: string;
}
export declare const MAX_LOOP_ITERATIONS = 50;
export interface Step {
    readonly id: string;
    readonly title: string;
    readonly executor: Executor;
    readonly prompt?: string;
    readonly evidence?: Evidence;
    readonly next?: string;
    readonly blockTurnClose?: boolean;
    readonly nonCritical?: boolean;
    readonly ownership?: GateOwnership;
    readonly legacy?: LegacySource;
    readonly tool?: ToolSpec;
    readonly subagent?: SubagentSpec;
    readonly human?: HumanSpec;
    readonly branch?: BranchSpec;
    readonly loop?: LoopSpec;
    readonly review?: ReviewSpec;
}
/** The longest human-readable description a definition may carry. */
export declare const MAX_DEFINITION_DESCRIPTION = 500;
export interface Definition {
    readonly v: typeof DEFINITION_SCHEMA_VERSION;
    readonly id: string;
    readonly name: string;
    /** Optional human-readable summary; never used by the engine. */
    readonly description?: string;
    readonly version: number;
    readonly trigger: DefinitionTrigger;
    readonly settings: DefinitionSettings;
    readonly steps: readonly Step[];
}
/** The closed JSON Schema subset a subagent result may use; unsupported keywords fail the load. */
export declare function resultSchemaShapeError(schema: Readonly<Record<string, unknown>>, depth?: number): string | undefined;
/**
 * The whole-spec review identity the engine's built-in `spec-review` definition
 * owns. A whole-spec review step that declares it shares that canonical record:
 * a current PASS settles the step without starting a second review, and the
 * built-in trigger sees the same record.
 */
export declare const SHARED_SPEC_REVIEW_IDENTITY = "spec-review";
/** The canonical whole-spec record the shared identity reads and writes. */
export declare const SHARED_SPEC_REVIEW_PATH = ".dsh/workflows/records/spec-review/{name}/spec.json";
/**
 * The definition a retry remedy may tell the model to start. A gated flow (the
 * intake) refuses a model start, so its shared whole-spec review is retried
 * through the built-in definition that owns the same record.
 */
export declare function retryReviewDefinitionId(definition: Definition): string;
/** The rule a review step's record carries: the shared identity or its gate identity. */
export declare function reviewIdentityOf(definition: Definition, step: Step): string;
/**
 * The store a review step writes: the shared identity's store, else the
 * definition's own directory (the rule and the store are separate facts).
 */
export declare function reviewStoreOf(definition: Definition, step: Step): string;
/** Validate one raw definition; every failure names the definition and field. */
export declare function validateDefinition(raw: unknown, source?: string): Definition;
/** The host approval store; signed with the host key. */
export declare function workspaceDefinitionsDirectory(workspace: string): string;
/** Model-writable drafts; the loader never reads this directory. */
export declare function workspaceDraftsDirectory(workspace: string): string;
/** One step's effective ownership after the definition and profile resolve. */
export interface ResolvedStepOwnership {
    readonly id: string;
    readonly ownership: GateOwnership;
    readonly legacy?: LegacySource;
}
export interface OwnershipResolution {
    /** The definition-level ownership after the profile switch resolves it. */
    readonly ownership: GateOwnership;
    readonly steps: readonly ResolvedStepOwnership[];
    /** One load-refusing line per illegal combination. */
    readonly issues: readonly string[];
}
/** The legacy plugins this engine knows how to defer to. */
export declare const KNOWN_LEGACY_SOURCES: readonly ["goal-continuity"];
/** The legacy signal state a load or gate decision resolves against. */
export interface LegacySignalState {
    readonly installed: ReadonlySet<string>;
    /** `${plugin}/${signal}` entries that would actually steer. */
    readonly enabled: ReadonlySet<string>;
}
/** The exact profile switch that owns each legacy signal. */
export declare const SWITCH_BY_SIGNAL: Readonly<Record<string, string>>;
/**
 * Resolve ownership per definition and step against the installed and enabled
 * legacy sources. A `defer` needs an enabled source; an `own` step may not
 * declare an enabled source for the same behavior. A deferred definition
 * defers every step, so only a definition-level `own` can carry a deferred
 * step such as `spec-review`.
 */
export declare function resolveOwnership(definition: Definition, installed: ReadonlySet<string>, enabledSignals?: ReadonlySet<string>): OwnershipResolution;
/** Read and validate one definition file. */
export declare function readDefinitionFile(file: string): Definition;
/**
 * The shipped definition directory. Like the trigger catalog it resolves from
 * both `src/host` during a source test and `lib` after compilation.
 */
export declare function shippedDefinitionsDirectory(): string;
export declare function withSource(definition: Definition, source: DefinitionSource): Definition;
/** The loader-assigned source of one definition; absent means a local/unknown copy. */
export declare function sourceOf(definition: Definition): DefinitionSource | undefined;
/** Load every shipped definition; a duplicate id or invalid file fails the load. */
export declare function loadShippedDefinitions(): Definition[];
