/** The stable identity of one review role: unit plus reviewer plus owning root. */
export interface ReviewRoleKey {
    readonly unit: string;
    readonly reviewer: string;
    readonly owner: string;
}
/** One validated `codex-visible-threads` entry: a child Session's Codex thread. */
export interface ReviewRoleThread {
    readonly sessionId: string;
    readonly threadId: string;
    readonly cwd: string;
    readonly sandbox: string;
    readonly model: string | null;
    readonly effort: string | null;
    readonly timestamp: string;
}
/** One durable review role, as persisted under `.dsh/workflows/review-roles.json`. */
export interface ReviewRoleEntry extends ReviewRoleKey {
    readonly provider: string;
    /** The effective provider/model/effort/agentOptions that created the child. */
    readonly fingerprint: string;
    readonly childId: string;
    readonly name: string;
    readonly cwd: string;
    readonly updatedAt: string;
    readonly thread?: ReviewRoleThread;
}
/** The stable fingerprint of the reviewer configuration a role child was started with. */
export declare function reviewRoleFingerprint(input: {
    readonly provider: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
    readonly agentOptions?: Readonly<Record<string, unknown>>;
}): string;
/** Resolve the durable role for one unit/reviewer/root, if it is stored and valid. */
export declare function readReviewRole(workspace: string, key: ReviewRoleKey): Promise<ReviewRoleEntry | undefined>;
/** Merge one role entry into the store, replacing the matching unit/reviewer/root. */
export declare function writeReviewRole(workspace: string, entry: ReviewRoleEntry): Promise<void>;
/** Read one child's validated thread entry from a checkout's visible-thread map. */
export declare function readReviewRoleThread(cwd: string, sessionId: string): Promise<ReviewRoleThread | undefined>;
/**
 * Keep the child's thread entry in the unit's role store before the disposable
 * checkout is removed. Best effort: losing it costs continuity, not records.
 */
export declare function preserveReviewRoleThread(workspace: string, key: ReviewRoleKey, childId: string, cwd: string): Promise<void>;
/**
 * Put the unit's stored thread into a rebuilt checkout before the child runs.
 * Only this child's entry is restored; another unit's thread is never copied.
 */
export declare function restoreReviewRoleThread(cwd: string, thread: ReviewRoleThread): Promise<void>;
