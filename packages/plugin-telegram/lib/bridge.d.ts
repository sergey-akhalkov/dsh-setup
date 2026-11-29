/**
 * The bridge orchestrator: identity, binding and audience gate, archive
 * reconciliation, durable page staging and drain, command/callback execution,
 * topic lifecycle, membership monitoring, and the polling lifecycle.
 */
import type { ApprovalBroker } from './approvals.js';
import { type Journal } from './journal.js';
import type { Outbox } from './outbox.js';
import type { QuestionBroker } from './questions.js';
import type { SessionObserver } from './session-observer.js';
import type { StateStore } from './state.js';
import type { AgentsLike, BridgeLogger, SessionControllerLike, SessionsLike, SessionTitleLike, TypertGatewayLike, WorkspaceRegistryLike } from './surfaces.js';
import type { TelegramUpdate } from './telegram-client.js';
import type { TopicManager } from './topics.js';
/** The client surface the bridge itself uses. */
export interface BridgeClient {
    getMe(): Promise<{
        readonly id: number;
    }>;
    getChatMemberCount(chatId: number): Promise<number>;
    getChatMember(chatId: number, userId: number): Promise<{
        readonly status: string;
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
    private poll;
    private botId;
    private started;
    private stopped;
    private mode;
    private hadTransient;
    private lastSuspensionNotice;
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
     * Stage every update of one fetched page durably, then drain the contiguous
     * prefix. Staging happens before the first side effect of the page.
     */
    handleUpdates(updates: readonly TelegramUpdate[]): Promise<void>;
    /** Drain the journal and staged commands in order; a retryable prompt stops the prefix. */
    drain(): Promise<void>;
    /** Verify the owner-and-bot-only audience before delivery. */
    verifyAudience(): Promise<boolean>;
    private suspend;
    private startPolling;
    private stage;
    private stageMessage;
    private stageMembership;
    private stopArgs;
    private execute;
    private executeCallback;
    private bindOrResume;
    private executeStop;
    private executeMembership;
    private selectSession;
    private sendPanel;
    private rootSessions;
    /** Reconcile stored topics and journal receipts against the archive registry. */
    private reconcileArchives;
    private outboxGroup;
    private notice;
}
