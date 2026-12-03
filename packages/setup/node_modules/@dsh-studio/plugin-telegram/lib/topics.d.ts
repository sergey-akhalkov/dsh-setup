/**
 * One forum topic per root session: the single name formatter, create with a
 * durable in-progress state, the recorded one-shot automatic retry, explicit
 * panel retry, quiet state renames, archive markers, and one missing-thread
 * replacement.
 */
import type { Outbox } from './outbox.js';
import type { StateStore, TopicRecord } from './state.js';
/** A permanent topic-creation failure for an otherwise eligible session. */
export declare class TopicCreationFailedError extends Error {
    readonly name = "TopicCreationFailedError";
}
/** The session has no Telegram destination by policy (child or archived). */
export declare class TopicExcludedError extends Error {
    readonly name = "TopicExcludedError";
}
/** Telegram's topic-name limit. */
export declare const TOPIC_NAME_LIMIT = 128;
/** The three topic states shown by the name marker. */
export type TopicState = 'working' | 'idle' | 'archived';
/**
 * The outcome of the one topic a `/new` command creates. `unknown` is owner
 * recovery: the remote may hold a topic this bridge never linked.
 */
export type NewTopicOutcome = 'active' | 'failed' | 'unknown' | 'retry';
/** One formatter owns every topic name: room for the state icon, then the title. */
export declare function topicName(title: string, state: TopicState, sessionId?: string): string;
/** The subset of the client a topic needs. */
export interface TopicClient {
    createForumTopic(chatId: number, name: string): Promise<{
        readonly message_thread_id: number;
        readonly name: string;
    }>;
}
/** Topic manager seams. */
export interface TopicManagerOptions {
    readonly state: StateStore;
    readonly client: TopicClient;
    readonly outbox: Outbox;
    /** The bound group, or undefined before binding. */
    readonly chatId: () => number | undefined;
    readonly titleFor: (sessionId: string) => string | undefined;
    readonly now?: () => number;
    readonly warn?: (message: string) => void;
    /** Whether topic edits and creation are allowed right now (audience gate). */
    readonly canAct?: () => boolean;
    /** Root-session predicate: a subagent or fork child never gets a topic. */
    readonly isRoot?: (sessionId: string) => boolean | undefined;
    /** Called once a creation links a thread, including a retry or a replacement. */
    readonly onActive?: (sessionId: string, threadId: number) => void;
    /** A classified 403 from a topic call means the group rights were lost. */
    readonly onForbidden?: () => void;
    /** The configured notice cap for failure messages. */
    readonly maxChars?: number;
    /** Whether the workspace registry says the session was archived. */
    readonly isArchived?: (sessionId: string) => boolean;
}
/** The topic manager. */
export declare class TopicManager {
    private readonly options;
    private readonly now;
    private readonly creating;
    /** Title updates not yet confirmed by Telegram, so a gated edit retries. */
    private readonly pendingTitles;
    /** A title edit already queued for this session; verification must not duplicate it. */
    private readonly inflightTitles;
    constructor(options: TopicManagerOptions);
    /** The stored mapping for one session. */
    record(sessionId: string): TopicRecord | undefined;
    /** Every stored mapping. */
    records(): readonly TopicRecord[];
    /** Whether the session is known archived, from its record or the workspace registry. */
    isArchived(sessionId: string): boolean;
    /** Read or create the topic for one session; an archived or failed one is not recreated. */
    ensure(sessionId: string, title?: string, 
    /** The marker for a freshly created topic (a cold selected idle session). */
    state?: 'working' | 'idle'): Promise<TopicRecord | undefined>;
    /**
     * Create the topic of one `/new` session. The operation identity is persisted
     * before the call and its automatic creation retry is suppressed: an unknown
     * outcome marks the mapping owner-recovery-only instead of retrying, and a
     * definite failure keeps the predecessor's one generic notice.
     */
    ensureNew(sessionId: string): Promise<NewTopicOutcome>;
    /** Run the one recorded automatic retry at startup or after connectivity recovers. */
    runRecordedRetries(): Promise<void>;
    /** Retire a pending creation that policy (child session) forbids. */
    private retireIneligible;
    /**
     * An explicit owner retry from the panel. It is allowed only for a currently
     * failed, unarchived mapping; a pending or recovered mapping is returned as is
     * so a live thread id is never overwritten.
     */
    explicitRetry(sessionId: string): Promise<TopicRecord | undefined>;
    /**
     * Adopt a later host title on an existing active topic. A real host title may
     * replace a stored fallback or an earlier real title; a missing/fallback title
     * never overwrites a stored one. The stored title is updated only after Telegram
     * accepts the edit, so a gated or failed edit retries on the next eligible event.
     */
    syncTitle(sessionId: string, title: string | undefined, state: 'working' | 'idle'): void;
    /** Queue one quiet title edit and persist the title only when Telegram accepts it. */
    private queueTitleEdit;
    /** Rename an active topic with the state icon on a quiet edit. */
    rename(sessionId: string, state: 'working' | 'idle'): void;
    /** Mark one session archived: persist the marker even while delivery is gated. */
    archive(sessionId: string): TopicRecord | undefined;
    /** Apply markers deferred while delivery was closed. */
    retryPendingTitles(): void;
    /** Retry every archive rename that has not reached Telegram yet. */
    retryPendingArchiveRenames(): void;
    /** The thread id for a notification send, resolved at dispatch: an active mapping only. */
    currentThreadId(sessionId: string): number | undefined;
    private renameArchived;
    /** Refresh the raw session title used by later names. */
    setTitle(sessionId: string, title: string): void;
    /**
     * Replace a thread Telegram reports as missing, at most once per mapping.
     * A second missing thread marks the topic failed instead of looping.
     */
    replaceMissingThread(sessionId: string): Promise<TopicRecord | undefined>;
    private startCreating;
    private create;
    private rememberCreating;
    /** Mark a `/new` mapping owner-recovery-only without the generic failure notice. */
    private failDedicated;
    /**
     * Drop a `/new` mapping whose creation call never left this host (closed gate,
     * 403, or 429). A failed write keeps the record, which a replay treats as an
     * unknown outcome instead of silently creating a second topic.
     */
    private discardDedicated;
    /** Persist the last definite creation outcome (never the unknown budget itself). */
    private recordAttempt;
    /** Give a blocked attempt's one-shot retry back; a failed write keeps it consumed. */
    private restoreRetryAllowance;
    private markFailed;
    private resolveTitle;
}
