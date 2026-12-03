import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { type Definition, type Step } from './definitions.js';
import { type ObservedEvent } from './evaluate.js';
import { type JournalInput } from './journal.js';
import { type SectionReview } from './review.js';
import { type DefinitionEvent } from './triggers.js';
/** Workflows: a read-only Host recorder and the Workflows conversation view. */
export declare const name = "@dsh-studio/plugin-workflows";
/**
 * Host services the recorder needs. A host without them stays inert instead of
 * registering half a surface; the Client half independently checks its own.
 */
export declare const inject: string[];
/** Whether a finished workspace load may publish into the definition cache. */
export declare function mayPublishDefinitionLoad(loadId: number, revision: number, currentLoadId: number | undefined, publishedRevision: number | undefined): boolean;
/** Normalize one observed plugin event into definition trigger events. */
export declare function definitionEventsOf(input: JournalInput, event: ObservedEvent, workspace: string): DefinitionEvent[];
/** The row-level retro applicability settings; they mirror the goal-continuity row. */
export interface CheckpointApplicabilityConfig {
    /** Minimum tool calls in a turn before a checkpoint is required; default 4. */
    readonly minToolCalls?: number;
    /** Require a write or a started worker; default true. */
    readonly requireWrite?: boolean;
    /** Consecutive checkpoints a bottleneck may persist before a route change; default 2. */
    readonly bottleneckAge?: number;
    /** Steps after the latest checkpoint before it is stale; default 40. */
    readonly stepInterval?: number;
    /** Require a tagged worker start for computed parallel lanes; default true. */
    readonly enforceParallel?: boolean;
}
export interface ResolvedCheckpointApplicability {
    readonly minToolCalls: number;
    readonly requireWrite: boolean;
    readonly bottleneckAge: number;
    readonly stepInterval: number;
    readonly enforceParallel: boolean;
}
export declare const DEFAULT_CHECKPOINT_APPLICABILITY: ResolvedCheckpointApplicability;
/** The run context of one section-scope task review. */
interface SectionRun {
    readonly key: string;
    /** The stable 16-hex record id the step's evidence path names. */
    readonly recordId: string;
    readonly taskIds: readonly string[];
}
/** One review run whose admission may still be in flight for a unit. */
export interface StartingReview {
    readonly id: string;
    readonly workspaceKey: string;
    readonly definition: {
        readonly id: string;
    };
    readonly context: Readonly<Record<string, unknown>>;
}
/**
 * The first in-flight review admission for the same workspace, change, and
 * scheduler unit identity (resolved rule plus phase), excluding one run id.
 * The rule is resolved, so a definition that shares the canonical whole-spec
 * identity matches the built-in review, and another workspace never matches.
 */
export declare function startingReviewUnitIdOf(entries: Iterable<StartingReview>, workspace: string, definition: Definition, step: Step, change: string, definitions: readonly Definition[], exclude?: string): string | undefined;
/**
 * Resolve a section run against one tasks.md copy: the submitted covered ids
 * must still be checked tasks of the same section, so a changed set needs a
 * fresh review instead of a silently widened one. Exported for tests that build
 * a settled section record at the current digest.
 */
export declare function resolveSectionReview(markdown: string, run: SectionRun, change: string, frozen: boolean): SectionReview;
/**
 * Register the recorder. Every listener is observe-only: it never calls
 * `agent.steer`, `agent.inject`, or a tool, and a thrown observation is
 * contained so the turn is unaffected.
 */
export interface WorkflowsConfig {
    /** The engine-level opt-in for the optional intent trigger; default false. */
    readonly allowIntent?: boolean;
    /** The open-run limit for every admission path; default 20. */
    readonly maxRuns?: number;
    /** The retro applicability settings; must mirror the goal-continuity row. */
    readonly checkpointApplicability?: CheckpointApplicabilityConfig;
    /** The validate-only profile settings for the `verify` definition. */
    readonly verify?: {
        readonly commands?: readonly string[];
        readonly maxBlocks?: number;
    };
    /** Reviewer targets a review step names by id. */
    readonly reviewers?: Readonly<Record<string, unknown>>;
    /** The review admission queue's validated settings. */
    readonly reviewQueue?: Readonly<Record<string, unknown>>;
    /**
     * Whether a change event or a turn close may start a review run automatically.
     * The plugin default is true; the shipped setup sets false so reviews start
     * only from an explicit `workflows` call.
     */
    readonly reviewAutostart?: boolean;
    /** The review display: quiet removes new external catalog rows; parent keeps them. */
    readonly reviewDisplay?: unknown;
    /** The review executor's timeout settings. */
    readonly timeouts?: Readonly<Record<string, unknown>>;
}
/** Whether a start may run a reviewer: explicit always, automatic only when enabled. */
export declare function reviewAutostartAllows(explicit: boolean, autostart: boolean | undefined): boolean;
/**
 * Whether an automatic start may activate this step: only a review step needs
 * autostart. A workflow that collects evidence first still starts with autostart
 * off, and the review guard applies when it reaches its review step.
 */
export declare function reviewAdmissionAllows(activated: Step | undefined, explicit: boolean, autostart: boolean | undefined): boolean;
/**
 * Cordis's schema hook. The review budget and timeout are volatile, so an
 * admission, retry, or attempt re-reads them through `resolveReviewQueue` /
 * `resolveReviewTimeoutSource` without a remount. The structural fields stay
 * ordinary: the mirror, verify commands, and reviewers cannot change behavior
 * of an already-running engine this way. `apply` still validates every value
 * fail-loud at load. The wrapper refuses an explicit null that a schema default
 * would otherwise turn into the default value.
 */
export declare const Config: ReturnType<typeof z.object>;
export declare function apply(ctx: Context, config?: WorkflowsConfig): void;
export {};
