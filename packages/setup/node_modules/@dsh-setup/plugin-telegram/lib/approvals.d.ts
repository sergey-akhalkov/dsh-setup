/**
 * Actionable approvals: Allow and Reject over inline buttons, the bounded
 * fail-closed wait, first-substantive-answer settlement, GUI-win reconciliation,
 * inert late clicks, unknown-send retry on its own timer, and outage liveness.
 */
import type { Outbox } from './outbox.js';
import type { ApprovalOutcomeLike, ApprovalRequestLike, BridgeLogger } from './surfaces.js';
import type { InlineKeyboard } from './telegram-client.js';
/** The client subset the approval broker needs. */
export interface ApprovalClient {
    editMessageText(chatId: number, messageId: number, text: string, options?: {
        replyMarkup?: InlineKeyboard | null;
    }): Promise<boolean>;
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
    private readonly sleep;
    private readonly generateId;
    constructor(options: ApprovalBrokerOptions);
    /** The recorded decision for a call, including a settled one. */
    decisionOf(callRef: string): ApprovalOutcomeLike | undefined;
    /**
     * Waterfall listener: `next()` starts immediately and independently of the
     * Telegram offer; the first substantive answer settles the call.
     */
    onRequest(request: ApprovalRequestLike, next: () => Promise<ApprovalOutcomeLike>): Promise<ApprovalOutcomeLike>;
    /** Handle an Allow or Reject press; only the current copy can decide once. */
    handleCallback(callbackQueryId: string, callRef: string, copyId: string, decision: 'allow' | 'reject'): Promise<void>;
    private finish;
    private settleWithoutMessage;
    private deliver;
    private editNotice;
}
/** Render the approval text with its call marker. */
export declare function renderApprovalText(offer: {
    readonly toolName: string;
    readonly reason?: string;
    readonly callRef: string;
    readonly copyId: string;
}): string;
