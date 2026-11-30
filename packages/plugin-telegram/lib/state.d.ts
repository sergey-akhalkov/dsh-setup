/** Current state schema version; any other value starts from defaults. */
export declare const STATE_VERSION = 1;
/** Archived topic mappings kept before the oldest are retired. */
export declare const MAX_ARCHIVED_TOPICS = 50;
/** Settled journal receipts kept for archive reconciliation reports. */
export declare const MAX_SETTLED_RECEIPTS = 100;
/** Pending or settled question records kept. */
export declare const MAX_QUESTIONS = 50;
/** Question callback ids kept for replay deduplication. */
export declare const MAX_CALLBACK_RECEIPTS = 200;
/** Telegram may abandon sequential update ids after a week without updates. */
export declare const UPDATE_CURSOR_RESET_MS: number;
/** One forum topic mapped to one root session. */
export interface TopicRecord {
    readonly sessionId: string;
    threadId: number | null;
    title: string;
    status: 'creating' | 'active' | 'failed';
    /** The one automatic retry recorded before it is issued. */
    retryConsumed: boolean;
    /** Automatic replacement creations issued for a missing thread. */
    replacements: number;
    archived: boolean;
    messageId: number | null;
    createdAt: number;
    updatedAt: number;
    lastError?: string;
    /** A quiet archive rename still awaits a successful edit. */
    archiveRenamePending?: boolean;
}
/** One journaled update action. Prompts carry the exact text and target. */
export interface InboxEntry {
    readonly updateId: number;
    /** The next Telegram offset once this update settles. */
    readonly offset: number;
    readonly kind: 'prompt' | 'command' | 'callback' | 'ignore';
    status: 'staged' | 'settled';
    createdAt: number;
    text?: string;
    sessionId?: string;
    threadId?: number;
    requestId?: string;
    command?: string;
    callbackData?: string;
    args?: Readonly<Record<string, string | number>>;
    outcome?: 'delivered' | 'skipped' | 'invalid' | 'failed';
    notice?: string;
}
/** One serialized question of a pending call. */
export interface QuestionRecordItem {
    readonly id: string;
    readonly question: string;
    readonly detail?: string;
    readonly header?: string;
    readonly options: readonly {
        readonly label: string;
        readonly description?: string;
    }[];
    readonly multiSelect: boolean;
    readonly intentKind?: 'approval' | 'plan-review';
}
/** One actionable question message and its answer progress. */
export interface QuestionRecord {
    readonly callRef: string;
    readonly callId: string;
    readonly sessionId: string;
    threadId: number;
    /** Only the current copy may answer; a retry writes a new copy id. */
    copyId: string;
    messageId: number | null;
    readonly questions: readonly QuestionRecordItem[];
    /** Selected labels per question, parallel to `questions`. */
    selections: string[][];
    state: 'open' | 'settled' | 'expired';
    createdAt: number;
    updatedAt: number;
}
/** Everything the bridge persists. */
export interface BridgeState {
    version: 1;
    botId?: number;
    ownerId?: number;
    boundChatId?: number;
    boundAt?: number;
    /** Committed `getUpdates` offset: the next update id to consume. */
    offset: number;
    /** Highest offset of a staged, not yet committed page. */
    uncommittedOffset: number;
    topics: Record<string, TopicRecord>;
    questions: Record<string, QuestionRecord>;
    inbox: InboxEntry[];
    receipts: InboxEntry[];
    audienceVerifiedAt?: number;
    /** End of the window in which membership monitoring is current. */
    audienceExpiresAt?: number;
    /** Notices deferred while delivery was gated, flushed after verification. */
    pendingNotices: PendingNotice[];
    /** Prompt outcomes since the current binding, independent of receipt retention. */
    deliveredSinceBind: number;
    skippedSinceBind: number;
    /** A completed rebind report awaiting acknowledgement in the verified group. */
    pendingRebindReport?: {
        readonly delivered: number;
        readonly skipped: number;
    };
    /** When a non-empty update page last arrived (Telegram cursor reset detection). */
    lastUpdateAt?: number;
    /** Telegram read cursor after a quiet-week id reset; offset stays journal order. */
    telegramCursor?: number;
    /** Lowest staged update id that predates a cursor reset and must still drain. */
    resetFloor?: number;
    /** Recent question callback ids, persisted with their selection change. */
    callbackReceipts: string[];
    deliverySuspended: boolean;
    suspensionReason?: string;
}
/** One owner notice waiting for delivery to reopen. */
export interface PendingNotice {
    readonly id: string;
    /** The group this notice must be delivered in; never crosses a rebind. */
    readonly chatId?: number;
    readonly threadId?: number;
    readonly text: string;
    readonly createdAt: number;
}
/** Fresh defaults for a machine with no usable state file. */
export declare function defaultState(): BridgeState;
/**
 * Validate an inbox or receipt entry read from disk. The next offset must be
 * exactly `updateId + 1`; a corrupt offset could otherwise retire valid ids.
 */
export declare function readInboxEntry(value: unknown): InboxEntry | undefined;
/** Parse one state document; any unreadable or foreign shape falls back to defaults. */
export declare function parseState(raw: unknown): BridgeState;
/** Atomic, durable state file access. */
export declare class StateStore {
    readonly path: string;
    private readonly now;
    private current;
    /**
     * In-process delivery gate: a restored file is routing data, never proof that
     * this host verified the audience. Only a fresh `setAudience(true)` opens it.
     */
    private audienceActive;
    /** Bumped on every delivery-gate transition; observers detect a closed window. */
    private deliveryGeneration;
    /** A retiring plugin instance may no longer write bridge state. */
    private revoked;
    constructor(path: string, now?: () => number);
    /** The current in-memory state. Mutate through the store only. */
    get state(): BridgeState;
    /** Read and validate the file; a missing or unparsable file starts from defaults. */
    private load;
    /**
     * Apply one transition, write it atomically, and roll the in-memory state back
     * to the last durable snapshot when the write fails. An action that was never
     * persisted therefore never becomes replay-eligible in this process.
     */
    save(mutator?: (state: BridgeState) => void): BridgeState;
    private writeTo;
    /** Bound archived mappings, settled receipts, and questions. Live records stay. */
    private applyCaps;
    /** Set the bot/owner identity, resetting routing on a change. */
    confirmIdentity(botId: number, ownerId: number): {
        readonly reset: boolean;
        readonly reason?: string;
    };
    /** Revoke this instance's authority to persist bridge state. */
    revoke(): void;
    /** Whether this instance has been retired (writes are no longer durable). */
    isRevoked(): boolean;
    /** The current delivery-gate generation; a change means the gate transitioned. */
    deliveryEpoch(): number;
    /** Close the in-memory delivery gate without requiring a disk write. */
    closeGate(reason: string): void;
    /** Re-establish the Telegram read cursor without discarding staged actions. */
    resetUpdateCursor(firstUpdateId: number, now: number): void;
    /** Retire old-group notices on rebind or identity change. */
    private clearTransitionState;
    /** Persist the binding before any session content is served. */
    bind(chatId: number): void;
    /** Persist the audience verification result and delivery gate. */
    setAudience(verified: boolean, reason?: string): void;
    /**
     * Extend the monitoring deadline from the successful fetch time, never from a
     * later drain completion, and never revive an expired verification.
     */
    refreshAudienceDeadline(fetchedAt?: number): void;
    /** Whether the stored group id differs from the configured one. */
    bindingMismatch(chatId: number): boolean;
    /** True when a page action is authorized for delivery right now. */
    isDeliveryEnabled(): boolean;
    /** Append the staged actions of one fetched page. */
    stage(entries: readonly InboxEntry[]): void;
    /** Find one staged action by update id. */
    entry(updateId: number): InboxEntry | undefined;
    /** Mark one staged action settled with its outcome. */
    settle(updateId: number, outcome: InboxEntry['outcome'], notice?: string): void;
    /**
     * Retire the settled prefix into the bounded receipt list and advance the
     * committed offset across absent server-pruned ids. An unsettled received
     * action is never dropped; the drain processes it in Telegram order even when
     * its id is above the committed offset.
     * @returns the committed offset after the advance.
     */
    advance(): number;
    /** Read the durable receipt for one session, newest first. */
    receiptFor(sessionId: string): InboxEntry | undefined;
    /**
     * Settle the old binding's records for a rebind: admitted-and-flushed entries
     * report delivered, never-admitted entries report skipped, and routing records
     * and thread mappings are dropped because thread ids are chat-scoped.
     * @returns delivered and skipped journal counts.
     */
    settleForRebind(): {
        readonly delivered: number;
        readonly skipped: number;
    };
    /**
     * Rebind and retire the old group's records in one atomic write: the new chat
     * id, the delivered/skipped outcomes resolved by the caller, and the
     * authorizing command's committed offset land together. A crash therefore
     * cannot erase the staged `/start` while keeping the old binding.
     */
    rebind(chatId: number, authorizingOffset: number, outcomes?: ReadonlyMap<number, InboxEntry['outcome']>): {
        readonly delivered: number;
        readonly skipped: number;
    };
    /** Clear a completed rebind report after its notice is acknowledged. */
    clearRebindReport(): void;
    /** Record the explicit archive marker for one session and return its mapping. */
    archiveTopic(sessionId: string): TopicRecord | undefined;
}
