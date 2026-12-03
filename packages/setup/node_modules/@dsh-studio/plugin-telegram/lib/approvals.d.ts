/**
 * Actionable approvals: Allow and Reject over inline buttons, the bounded
 * fail-closed wait, first-substantive-answer settlement, GUI-win reconciliation,
 * inert late clicks, unknown-send retry on its own timer, and outage liveness.
 */
import type { Outbox } from './outbox.js';
import type { ApprovalOutcomeLike, ApprovalRequestLike, BridgeLogger } from './surfaces.js';
/** The client subset the approval broker needs. */
export interface ApprovalClient {
    answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean>;
}
/** Approval broker seams. */
export interface ApprovalBrokerOptions {
    readonly state: {
        isDeliveryEnabled(): boolean;
    };
    readonly client: ApprovalClient;
    readonly outbox: Outbox;
    readonly chatId: () => number | undefined;
    readonly isEligible: () => boolean;
    readonly hasLiveClient: () => boolean;
    readonly ensureTopic: (sessionId: string) => Promise<{
        readonly threadId: number | null;
    } | undefined>;
    /** The live active unarchived thread; absent means no Telegram copy may land. */
    readonly activeThread?: (sessionId: string) => number | undefined;
    readonly approvalWaitMs: number;
    readonly maxTextChars: number;
    readonly actionableRetryMs?: number;
    readonly livenessPollMs?: number;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly now?: () => number;
    readonly newId?: (length: number) => string;
    readonly logger?: BridgeLogger;
}
/** Approval answerer and pending-message manager. */
export declare class ApprovalBroker {
    private readonly options;
    private readonly pending;
    private readonly settled;
    private readonly sessionIds;
    private readonly sleep;
    private readonly generateId;
    constructor(options: ApprovalBrokerOptions);
    /** The recorded decision for a call, including a settled one. */
    decisionOf(callRef: string): ApprovalOutcomeLike | undefined;
    /** The session an approval call belonged to, for archive-safe dispatch. */
    sessionIdFor(callRef: string): string | undefined;
    /**
     * Waterfall listener: `next()` starts immediately and independently of the
     * Telegram offer; the first substantive answer settles the call.
     */
    onRequest(request: ApprovalRequestLike, next: () => Promise<ApprovalOutcomeLike>): Promise<ApprovalOutcomeLike>;
    /** Handle an Allow or Reject press; only the current copy can decide once. */
    handleCallback(callbackQueryId: string, callRef: string, copyId: string, decision: 'allow' | 'reject', sourceMessageId?: number): Promise<void>;
    private finish;
    private settleWithoutMessage;
    private deliver;
    /** Attach the grant buttons after the complete scope is visible in one thread. */
    private enableKeyboard;
    /** A copy that lands after a decision/expiry shows the recorded outcome. */
    private reconcileLateCopy;
    private editNotice;
    /** Retire Telegram copies and hand a live GUI's call back before the store closes. */
    stop(): void;
}
/** Render the approval text with its call marker. */
export declare function renderApprovalText(offer: {
    readonly toolName: string;
    readonly reason?: string;
    readonly callRef: string;
    readonly copyId: string;
}): string;
