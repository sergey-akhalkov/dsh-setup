import type { Context } from '@deepseek-ai/cordis';
import { type WorktreesConfig } from './config.js';
import { type GitRunner, type RepositoryFacts, type RepositoryIdentity } from './git.js';
import { type WorktreeRoutesHost, type WorktreeViews } from './routes.js';
import { type ScheduleClock } from './schedule.js';
/**
 * Worktrees: a safe scheduled sweep over the workspace's linked Git worktrees
 * and the right-sidebar panel routes.
 *
 * A workspace becomes a sweep target when a live agent identifies it and stays
 * one for the Host lifetime. Targets are deduplicated by Git common directory,
 * so two session directories of one repository share one sweep, one schedule,
 * and one durable report root under the primary checkout.
 */
/** Cordis plugin name, equal to the package name. */
export declare const name = "@dsh-studio/plugin-worktrees";
/** Everything one Host wiring needs; tests inject fakes. */
export interface WorktreeHostOptions {
    readonly config: WorktreesConfig;
    readonly now?: () => number;
    /** The workspace of a live session, or undefined when the session is not live. */
    readonly workspaceOf: (sessionId: string) => string | undefined;
    readonly readIdentity: (workspace: string) => Promise<RepositoryIdentity>;
    readonly readRepository: (workspace: string) => Promise<RepositoryFacts>;
    /** The repository's checkout paths; tests inject the fake repository's list. */
    readonly readCheckouts?: (primary: string) => Promise<readonly string[]>;
    /** Agents executing a turn in the workspace right now. */
    readonly liveAgentCount: (workspace: string) => Promise<number>;
    /**
     * The synchronous follow-up to {@link liveAgentCount}: unknown sessions count
     * as present, so it can run immediately before a removal without awaiting.
     */
    readonly liveAgentCountNow?: (workspace: string) => number;
    readonly remove: (primary: string, path: string, force: boolean, signal?: AbortSignal) => Promise<void>;
    /** Git seam for removals, so a test can record the exact arguments. */
    readonly runGit?: GitRunner;
    /** Per-candidate deadline covering revalidation and removal. */
    readonly candidateTimeoutMs?: number;
    /** Start one schedule per repository; tests turn this off. */
    /** Override the machine-local report root; tests use a throwaway directory. */
    readonly reportRoot?: string;
    readonly startSchedules?: boolean;
    readonly catchUpDelayMs?: number;
    /** Retry a retained schedule whose identity re-read failed, for the Host lifetime. */
    readonly resumeRetryMs?: number;
    /** Timer seam for the schedules; tests inject a fake clock. */
    readonly clock?: ScheduleClock;
    /** Filesystem-identity seam; a test can force an unprovable repository identity. */
    readonly filesystemId?: (path: string) => Promise<string | undefined>;
    readonly onError?: (error: unknown) => void;
}
/** The concrete Host wiring: routes, targets, schedules, and their disposal. */
export interface WorktreeHost {
    readonly routes: WorktreeRoutesHost & {
        readonly views: WorktreeViews;
    };
    /** Make one workspace a sweep target and arm its schedule (idempotent per Git common directory). */
    identify(workspace: string): Promise<void>;
    /** Register a known workspace for the overview without arming its sweep schedule. */
    enroll(workspace: string): Promise<void>;
    /** Stop every timer for a lost provider; targets and catch-up progress stay. */
    pause(): void;
    /** Verify each retained repository identity, then resume its schedule. */
    resume(): Promise<void>;
    dispose(): void;
    targetCount(): number;
    scheduleCount(): number;
}
/** Build the routes and the per-repository targets over injected Host seams. */
export declare function createWorktreeHost(options: WorktreeHostOptions): WorktreeHost;
/**
 * Register the Worktrees routes and schedule. The plain Web profile provides
 * `connection`, `agents`, and `workingDirectory` after this row mounts, so an
 * absent probe waits through cordis `inject` instead of silently registering
 * nothing. A host without those services registers nothing and stays inert.
 */
export declare function apply(ctx: Context, rawConfig?: unknown): void;
export { Config, DEFAULT_CONFIG, resolveConfig } from './config.js';
