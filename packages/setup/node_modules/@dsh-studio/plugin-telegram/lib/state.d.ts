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
/** One archive rename waiting for a successful quiet edit, kept apart from its mapping. */
export interface ArchiveRenameRecord {
    readonly threadId: number;
    readonly title: string;
    updatedAt: number;
}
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
    /** One response-lost recovery was already granted for this mapping. */
    unknownObserved?: boolean;
    /** The last creation outcome that was a definite refusal, not a lost response. */
    lastAttempt?: 'rate-limited' | 'unknown';
    /** The marker a cold selection asked for, kept across a recorded retry. */
    desiredState?: 'working' | 'idle';
    /** A topic created for one `/new` operation: its automatic creation retry is suppressed. */
    newOperation?: boolean;
}
/** One journaled update action. Prompts carry the exact text and target. */
export interface InboxEntry {
    /** The Telegram update stream; a quiet-week id reset starts a new one. */
    readonly stream: number;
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
    /** The chat the update came from; a rebind retires another group's actions. */
    sourceChatId?: number;
    /** A staged command already passed the bot addressee check in this version. */
    addresseeValidated?: boolean;
    args?: Readonly<Record<string, string | number>>;
    outcome?: 'delivered' | 'skipped' | 'invalid' | 'failed';
    notice?: string;
}
/**
 * Whether a staged entry already carries an admitted idea that must be reconciled
 * like a prompt: a `/new` command counts once its returned session id and the
 * idea's request identity are recorded.
 */
export declare function isPromptBearing(entry: InboxEntry): boolean;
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
    /** Every message carrying this copy's marker (multipart forms); absent in legacy records. */
    messageIds?: number[];
    /** A timely answer is staged and must be retried until terminal. */
    replyPending?: boolean;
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
    /** The configured instance this binding belongs to; absent in pre-instance files. */
    instanceId?: string;
    boundChatId?: number;
    boundAt?: number;
    /** The current Telegram update stream; a quiet-week id reset increments it. */
    stream: number;
    /** Committed offset of the current stream: the next update id to consume. */
    offset: number;
    /** Highest offset of a staged, not yet committed current-stream page. */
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
    /**
     * Archive renames whose mapping was retired by the archived-mapping cap; the
     * quiet edit still retries without keeping routing data.
     */
    archiveRenames: Record<string, ArchiveRenameRecord>;
    /** Recent question callback ids, persisted with their selection change. */
    callbackReceipts: string[];
    /** Archived prompt settlements already reported by archive reconciliation. */
    archiveReported: string[];
    /** Highest direct owner-message sequence claimed per session, for the echo. */
    ownerEcho: Record<string, number>;
    deliverySuspended: boolean;
    suspensionReason?: string;
}
/**
 * The binding exactly as stored on disk, captured before any identity write.
 * An absent field was not stored: it never becomes a match by later filling.
 */
export interface BindingSnapshot {
    readonly botId?: number;
    readonly ownerId?: number;
    readonly instanceId?: string;
    readonly boundChatId?: number;
}
/** The configured identity the one-time instance migration compares against. */
export interface BindingIdentity {
    readonly botId: number;
    readonly ownerId: number;
    readonly chatId: number;
    readonly instanceId: string;
}
/** One owner notice waiting for delivery to reopen. */
export interface PendingNotice {
    readonly id: string;
    /** The group this notice must be delivered in; a legacy unscoped notice is retired. */
    readonly chatId: number;
    readonly threadId?: number;
    readonly text: string;
    readonly createdAt: number;
}
/** Fresh defaults for a machine with no usable state file. */
export declare function defaultState(): BridgeState;
/** Stable journal key for one update; a reset can reuse the numeric id. */
export declare function entryKey(stream: number, updateId: number): string;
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
    /** A read failure other than a missing or unparsable file; writes stay blocked. */
    private loadFailure;
    /**
     * In-process delivery gate: a restored file is routing data, never proof that
     * this host verified the audience. Only a fresh `setAudience(true)` opens it.
     */
    private audienceActive;
    /** Bumped on every delivery-gate transition; observers detect a closed window. */
    private deliveryGeneration;
    /** A retiring plugin instance may no longer write bridge state. */
    private revoked;
    /** The binding as stored when this store opened, before any identity write. */
    private storedBinding;
    constructor(path: string, now?: () => number);
    /** The binding exactly as stored before any identity write. */
    bindingSnapshot(): BindingSnapshot;
    /**
     * Apply the one-time instance migration against the binding as stored before
     * any identity write. An unbound state only takes the configured instance; a
     * complete pre-instance binding is adopted by writing it in place. A legacy
     * or foreign binding is never adopted or overwritten: its journal settles
     * first, its chat-scoped routing is retired, and only `/start` can rebind it.
     * `admission` resolves each staged old-binding prompt from its durable receipt
     * before settlement; a prompt with no readable receipt stays staged for `/start`.
     */
    migrateBinding(stored: BindingSnapshot, configured: BindingIdentity, admission?: (entry: InboxEntry) => Promise<'delivered' | 'skipped' | undefined>): Promise<void>;
    /** One durable outcome per staged prompt of the journal about to be retired. */
    private retirementOutcomes;
    /** The current in-memory state. Mutate through the store only. */
    get state(): BridgeState;
    /**
     * Read and validate the file. Only a missing or unparsable file starts from
     * defaults; any other read failure is remembered so `save` cannot clobber a
     * file this host could not read.
     */
    private load;
    /**
     * Apply one transition, write it atomically, and roll the in-memory state back
     * to the last durable snapshot when the write fails. An action that was never
     * persisted therefore never becomes replay-eligible in this process.
     */
    save(mutator?: (state: BridgeState) => void): BridgeState;
    private writeTo;
    /** Bound archived mappings, archive renames, settled receipts, and questions. */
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
    /**
     * Start a new Telegram update stream after a quiet-week id reset. Staged
     * actions from every earlier stream stay in the inbox; only the read cursor
     * moves, and the next page's persistence makes the new stream durable.
     */
    startStream(firstUpdateId: number, now: number): void;
    /** Retire old-group totals on rebind or identity change. */
    private clearTransitionState;
    /** Persist the binding before any session content is served. */
    bind(chatId: number, instanceId: string): void;
    /** Persist the audience verification result and delivery gate. */
    setAudience(verified: boolean, reason?: string): void;
    /**
     * Extend the monitoring deadline from the successful fetch time, never from a
     * later drain completion, and never revive an expired verification.
     */
    refreshAudienceDeadline(fetchedAt?: number): void;
    /**
     * Whether the stored binding differs from the configured group or instance. A
     * pre-instance binding has no stored instance and is left to the migration.
     */
    bindingMismatch(chatId: number, instanceId: string): boolean;
    /** True when a page action is authorized for delivery right now. */
    isDeliveryEnabled(): boolean;
    /** Append the staged actions of one fetched page. */
    stage(entries: readonly InboxEntry[]): void;
    /** Find one staged action by stream and update id. */
    entry(stream: number, updateId: number): InboxEntry | undefined;
    /** Mark one staged action settled with its outcome. */
    settle(entry: Pick<InboxEntry, 'stream' | 'updateId'>, outcome: InboxEntry['outcome'], notice?: string): void;
    /**
     * Retire settled actions into the bounded receipt list. The committed offset
     * advances only across the settled prefix of the current stream; an older
     * stream's settlement never moves it. An unsettled action is never dropped, and
     * the drain processes actions in Telegram order even above the committed cursor.
     * @returns the committed offset after the advance.
     */
    advance(): number;
    /** The highest direct owner-message sequence already claimed for one session. */
    ownerEchoWatermark(sessionId: string): number | undefined;
    /**
     * Claim one direct owner prompt before its echo is attempted. One atomic
     * write covers a delivered and a refused echo; false means the sequence was
     * already claimed, and a failed write throws so the echo is never sent.
     */
    claimOwnerEcho(sessionId: string, seq: number): boolean;
    /** Read the durable receipt for one session, newest first. */
    receiptFor(sessionId: string): InboxEntry | undefined;
    /**
     * Settle the old binding's records for a rebind: admitted-and-flushed entries
     * report delivered, never-admitted entries report skipped, and routing records
     * and thread mappings are dropped because thread ids are chat-scoped. A prompt
     * whose receipt could not be read stays staged for the `/start` rebind.
     * @param outcomes the durable outcome of every staged old-binding prompt.
     * @returns delivered and skipped journal counts.
     */
    settleForRebind(outcomes: ReadonlyMap<string, 'delivered' | 'skipped'>): {
        readonly delivered: number;
        readonly skipped: number;
    };
    /**
     * Rebind and retire the old group's records in one atomic write: the new chat
     * id, the delivered/skipped outcomes resolved by the caller, and the
     * authorizing command's committed offset land together. A crash therefore
     * cannot erase the staged `/start` while keeping the old binding. Entries the
     * same page staged for the new group after the authorizing command survive.
     */
    rebind(chatId: number, instanceId: string, authorizing: Pick<InboxEntry, 'stream' | 'updateId' | 'offset'>, outcomes?: ReadonlyMap<string, InboxEntry['outcome']>): {
        readonly delivered: number;
        readonly skipped: number;
    };
    /** Clear a completed rebind report after its notice is acknowledged. */
    clearRebindReport(): void;
    /** Record the explicit archive marker for one session and return its mapping. */
    archiveTopic(sessionId: string): TopicRecord | undefined;
}
