/**
 * The bridge orchestrator: identity, binding and audience gate, archive
 * reconciliation, durable page staging and drain, command/callback execution,
 * topic lifecycle, membership monitoring, and the polling lifecycle.
 */
import type { ApprovalBroker } from './approvals.js';
import { type Journal } from './journal.js';
import type { Outbox } from './outbox.js';
import { type QuestionBroker } from './questions.js';
import type { SessionObserver } from './session-observer.js';
import { type StateStore } from './state.js';
import type { AgentsLike, BridgeLogger, SessionControllerLike, SessionQueryLike, SessionsLike, SessionTitleLike, TypertGatewayLike, WorkspaceRegistryLike } from './surfaces.js';
import { type TelegramUpdate } from './telegram-client.js';
import type { TopicManager } from './topics.js';
/** The client surface the bridge itself uses. */
export interface BridgeClient {
    getMe(): Promise<{
        readonly id: number;
        readonly username?: string;
    }>;
    getChatMemberCount(chatId: number): Promise<number>;
    getChatMember(chatId: number, userId: number): Promise<{
        readonly status: string;
        readonly is_member?: boolean;
        /** The member Telegram resolved; it must be the requested user id. */
        readonly user?: {
            readonly id: number;
        };
    }>;
    getUpdates(offset: number | undefined, timeoutSec: number, signal: AbortSignal): Promise<TelegramUpdate[]>;
    answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean>;
}
/** Aggregated operational counters; no content is kept. */
export interface BridgeStats {
    foreignSenders: number;
    foreignChats: number;
    ignored: number;
}
/** The bridge seams. */
export interface BridgeOptions {
    readonly config: {
        readonly ownerId: number;
        readonly chatId: number;
        readonly instanceId: string;
        readonly pollTimeoutSec: number;
        readonly maxTextChars: number;
    };
    readonly state: StateStore;
    readonly client: BridgeClient;
    readonly outbox: Outbox;
    readonly topics: TopicManager;
    readonly observer: SessionObserver;
    readonly questions: QuestionBroker;
    readonly approvals: ApprovalBroker;
    readonly journal: Journal;
    readonly controller: SessionControllerLike | undefined;
    readonly sessions: SessionsLike | undefined;
    readonly agents: AgentsLike | undefined;
    readonly sessionTitle: SessionTitleLike | undefined;
    readonly typertGateway: TypertGatewayLike | undefined;
    readonly workspaceRegistry: WorkspaceRegistryLike | undefined;
    /** Reads a cold stored session log; undefined only in minimal test wiring. */
    readonly sessionQuery?: SessionQueryLike | undefined;
    readonly logger: BridgeLogger;
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
    /** Start the long-poll loop from `start()` (default true; tests drive updates directly). */
    readonly startPolling?: boolean;
}
/** One bridge instance owns one bot and one private group. */
export declare class Bridge {
    private readonly options;
    private readonly stats;
    private readonly now;
    private readonly sleep;
    private poll;
    private botId;
    private botUsername;
    private started;
    private stopped;
    private mode;
    private draining;
    private drainAgain;
    private lastSuspensionNotice;
    /** Offset of the previous stalled full page, to detect repeated re-reads. */
    private stalledFullPageOffset;
    /** Invalidates audience checks that started before a restrictive event. */
    private audienceEpoch;
    private audienceRetryStarted;
    /** Orders concurrent audience results; a newer result wins. */
    private audienceCheckSeq;
    private audienceAppliedSeq;
    private audienceRetryAfterAt;
    private prepassRunning;
    private reportSending;
    private noticeSeq;
    /** One shared reconciliation pass; complete only after its writes and report. */
    private archiveReconcile;
    private archiveReconciled;
    /** One serialized pending-notice dispatch. */
    private noticeFlush;
    /** Binding-mismatch prompts deferred for durable reconciliation this drain. */
    private readonly deferredThisDrain;
    /** Actions already handled in this drain; a blocked prefix must not loop them. */
    private readonly processedThisDrain;
    constructor(options: BridgeOptions);
    /** `active` once bound and verified, `binding-only` while waiting to bind. */
    get stateMode(): string;
    /** Content-free counters, safe to log or assert in tests. */
    get counters(): Readonly<BridgeStats>;
    /** Report a 403 from an outbound call: group rights were lost. */
    onForbidden(): void;
    /** Confirm identity, reconcile archives, gate delivery, and start polling. */
    start(): Promise<void>;
    /** Cancel the in-flight poll on unload. */
    stop(): void;
    /**
     * Stage every update of one fetched page durably, apply any restrictive
     * membership change immediately, then drain in Telegram order.
     */
    handleUpdates(updates: readonly TelegramUpdate[]): Promise<void>;
    /** Drain staged actions in update-id order; a retryable prompt stops the drain. */
    drain(): Promise<void>;
    private drainOnce;
    /** Try one staged prompt; `false` stops the drain without settling anything. */
    private admitPrompt;
    /** Keep one unverified prompt staged but behind later actions this drain. */
    private deferPrompt;
    /**
     * Retire an archived prompt from durable evidence: delivered when the request
     * was flushed, skipped when it was never admitted or the session is gone, and
     * still retryable when the evidence cannot be read.
     */
    private settleArchivedPrompt;
    /**
     * Run one staged `/new` command. It settles skipped or delivered itself (the
     * command path would always record delivered); `false` stops the drain.
     */
    private runStagedNew;
    /** The create, topic, admission, and confirmation phases of one `/new`. */
    private executeNew;
    private readNewEntry;
    /** Replace one staged entry's stored fields atomically; the writer rolls back on failure. */
    private updateNewEntry;
    private setNewArgs;
    private clearNewArg;
    /**
     * Phase 1: create the session with no requested id and record the returned
     * identity before any topic or prompt. An attempted create with no recorded
     * response is terminal recovery, never a second create.
     */
    private createNewSession;
    /**
     * Phase 2: create and link the topic. The operation and its answered/unknown
     * state are durable before the call; an unknown outcome is owner recovery.
     */
    private createNewTopic;
    /** Phase 3: verify durable admission before ever prompting the idea again. */
    private admitNewIdea;
    /**
     * Phase 4: the confirmation is tracked apart from admission. The claim is
     * durable before the send; a claim without an outcome is never resent.
     */
    private confirmNew;
    /** Queue one durable terminal `/new` notice; a replay never queues a second. */
    private notifyNewOnce;
    /**
     * Durable admission evidence for one journal entry. A live session with the
     * request in its log must also flush; a cold stored log read by the session
     * query service is already durable.
     */
    private verifyDurableAdmission;
    /** A staged action from the old binding must not dispatch in binding-only mode. */
    private bindingOnlyBlocks;
    /** The session an actionable entry targets, including legacy entries without one. */
    private targetSessionId;
    /** Whether the source topic or target session is archived right before dispatch. */
    private stagedEntryArchived;
    private acknowledgeCallback;
    private isArchived;
    /**
     * Apply membership gate changes as soon as their page is durable, even when an
     * earlier retryable prompt keeps the ordered drain blocked. Suspensions and
     * fresh audience checks both run here; the committed offset still waits for the
     * earlier prompt to settle.
     */
    private applyMembershipPrepass;
    private runMembershipPrepass;
    /** Close the gate synchronously when this page carries a restriction. */
    private closeGateForRestrictivePage;
    private invalidateAudienceChecks;
    private stagedRestrictionReason;
    /**
     * Verify the owner-and-bot-only audience before delivery. `resume` retries
     * prompts that were retained while verification was pending.
     */
    verifyAudience(resume?: boolean): Promise<boolean>;
    /**
     * Why the restored binding may not serve: the conversation never shows a
     * stored instance other than the configured one as the configured binding.
     */
    private bindingSuspensionReason;
    /** One fresh audience read; distinguishes transient failure from a real result. */
    private checkAudience;
    /** Retry a transient audience failure with bounded backoff, independent of updates. */
    private scheduleAudienceRetry;
    /** Mark staged restoration checks settled after an independent retry succeeds. */
    private settleRestorationEntries;
    /** Quiet membership recheck for a stalled full page; no toggle, no false notice. */
    private refreshStalledMonitoring;
    /** Deliver notices deferred while delivery was gated; retire only after an ack. */
    private flushPendingNotices;
    private runPendingNotices;
    /** Send a notice now, or retain it durably until verification reopens delivery. */
    private deliverNotice;
    private requestDrain;
    /** Run the recorded topic retries without leaving an unhandled rejection. */
    private startRecordedTopicRetries;
    private suspend;
    private startPolling;
    private stage;
    private stageMessage;
    /** Membership carries only its action payload; the enclosing update supplies id/offset. */
    private stageMembership;
    private stopArgs;
    private execute;
    private executeCallback;
    private bindOrResume;
    private executeStop;
    /** One membership action's gate decision, shared by the drain and the early apply. */
    private membershipDecision;
    private executeMembership;
    private selectSession;
    private sendPanel;
    private rootSessions;
    /**
     * Share one archive reconciliation pass and mark it complete only after it
     * succeeds; a failed pass stays retryable on the next verification.
     */
    private reconcileArchives;
    /** Reconcile stored topics and journal receipts against the archive registry. */
    private runArchiveReconcile;
    private outboxGroup;
    private notice;
    private sendNotice;
}
