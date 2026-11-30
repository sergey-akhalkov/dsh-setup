/**
 * Actionable questions: the `prepend` answerer that races the GUI, ordinary and
 * multi-select button forms, the numbered batch reply, durable pending metadata,
 * late answers after a restart, and a copy identity that makes late or
 * superseded replies inert.
 */
import type { Outbox } from './outbox.js';
import { type QuestionRecord, type QuestionRecordItem, type StateStore } from './state.js';
import type { AskUserQuestionAnswerLike, AskUserQuestionRequestLike, BridgeLogger, QuestionLike } from './surfaces.js';
import type { InlineKeyboard } from './telegram-client.js';
/** The client subset the question broker needs. */
export interface QuestionClient {
    sendMessage(chatId: number, text: string, options?: {
        threadId?: number;
        replyMarkup?: InlineKeyboard | null;
    }): Promise<{
        message_id: number;
    }>;
    answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean>;
}
/** Question broker seams. */
export interface QuestionBrokerOptions {
    readonly state: StateStore;
    readonly client: QuestionClient;
    readonly outbox: Outbox;
    readonly chatId: () => number | undefined;
    readonly isEligible: () => boolean;
    readonly hasLiveClient: () => boolean;
    readonly ensureTopic: (sessionId: string) => Promise<{
        readonly threadId: number | null;
    } | undefined>;
    /** The live active unarchived thread; absent means no Telegram copy may land. */
    readonly activeThread?: (sessionId: string) => number | undefined;
    readonly answerLate: (sessionId: string, callId: string, answer: AskUserQuestionAnswerLike) => Promise<'answered' | 'closed' | 'error'>;
    readonly questionTtlMs: number;
    readonly maxTextChars: number;
    /** The service's NO_PROVIDER sentinel; defaults to the shared structural one. */
    readonly noProvider?: () => unknown;
    readonly actionableRetryMs?: number;
    readonly livenessPollMs?: number;
    readonly sleep?: (ms: number) => Promise<void>;
    readonly now?: () => number;
    readonly newId?: (length: number) => string;
    readonly logger?: BridgeLogger;
}
/** One rendered actionable part. */
export interface QuestionPart {
    readonly text: string;
    readonly keyboard?: InlineKeyboard;
}
/** A late answer that could not be delivered yet; its journal entry must stay staged. */
export declare class QuestionAnswerDeferredError extends Error {
    readonly name = "QuestionAnswerDeferredError";
}
/** Serialize one model question for persistence and rendering. */
export declare function serializeQuestion(question: QuestionLike): QuestionRecordItem;
/** Whether the form must use the numbered reply instead of inline buttons. */
export declare function formNeedsSplit(record: QuestionRecord, maxChars?: number): boolean;
/** Render the actionable form: buttons normally, stable numbered parts when oversized. */
export declare function renderQuestionParts(record: QuestionRecord, maxChars?: number): QuestionPart[];
/** Question answerer and pending-message manager. */
export declare class QuestionBroker {
    private readonly options;
    private readonly pending;
    /** Settlement text waiting for the part that carries the keyboard to land. */
    private readonly deferredSettlements;
    private claimSeq;
    private readonly now;
    private readonly sleep;
    private readonly generateId;
    constructor(options: QuestionBrokerOptions);
    /**
     * Waterfall listener: start the downstream answerer independently, offer the
     * call in the session topic, and settle with whichever substantive answer
     * arrives first.
     */
    onRequest(request: AskUserQuestionRequestLike, next: () => Promise<AskUserQuestionAnswerLike>): Promise<AskUserQuestionAnswerLike>;
    /** Mark persisted open questions expired once their TTL has passed at startup. */
    reconcileExpiry(): void;
    /** Handle one option press; only the current copy answers. */
    handleCallback(callbackQueryId: string, callRef: string, copyId: string, questionIndex: number, optionIndex: number, sourceMessageId?: number): Promise<void>;
    /** Handle the Done press for a multi-select or multi-question batch. */
    handleDone(callbackQueryId: string, callRef: string, copyId: string, sourceMessageId?: number): Promise<void>;
    /** Handle a text reply to an actionable message; never returns an ordinary prompt. */
    handleReply(callRef: string, copyId: string, text: string, sourceMessageId?: number): Promise<void>;
    /** Keep a timely text answer staged until it is delivered or confirmed closed. */
    private resolveReply;
    /** Commit the terminal state before any caller can observe its answer. */
    private commitSettlement;
    /** Record the terminal state and edit the part that carries the keyboard. */
    private settleMessage;
    /** Render a settlement after its terminal state has already been committed. */
    private applySettlementText;
    /** Edit one already-sent part with a settlement outcome, outcome space reserved. */
    private editSettlement;
    /** Retry one terminal keyboard-removal edit until it lands or fails permanently. */
    private editTerminal;
    /** Reconcile a settlement that arrived before the keyboard part's id was known. */
    private flushDeferredSettlement;
    private editForm;
    /** Claim one still-open offer for the first substantive answer; release only on commit. */
    private claimOffer;
    /** Retry the reserved winning answer's terminal write until it commits. */
    private scheduleClaimCommit;
    /** Release the caller and render the committed settlement. */
    private publishClaim;
    /** Edit the current durable copy's keyboard part; defer only while a send runs. */
    private renderSettlement;
    /** The current durable copy's keyboard message, not a stale captured id. */
    private keyboardTarget;
    /** Adopt the verified press's message id when the send response never returned one. */
    private adoptSourceMessage;
    /** Attach rejection handling before any acknowledgement wait can observe it. */
    private resolve;
    private runResolve;
    private offer;
    /** Continue the one topic lookup after a foreground timeout and persist its offer. */
    private persistDetachedOffer;
    private settleGui;
    /** Expiry: preserve a settled GUI result or produce NO_PROVIDER; never hang. */
    private expireOutcome;
    /** No Telegram copy reached the topic: wait for a live GUI or produce NO_PROVIDER. */
    private settleAfterDeliveryFailure;
    /** Terminal handling when no Telegram question can exist (failed creation). */
    private settleWithoutOffer;
    /** Hand a stopped bridge's request back to the live GUI, preserving cancellation. */
    private handBack;
    /** One outage wait: a downstream answer, request cancellation, or disconnect. */
    private waitForOutage;
    /** Retire the current persisted record, respecting its copy identity. */
    private retireRecord;
    private noProvider;
    /** The current persisted record when it is still open for this exact copy. */
    private currentCopy;
    private deliver;
    /** Persist one copy's real destination thread before a redirected send leaves. */
    private persistThread;
    /** Save every accepted part id, their real destination thread, and any settlement. */
    private reconcileDelivery;
    private isExpired;
    /** Apply the copy TTL to continued records before their slots count at the cap. */
    private pruneExpired;
    private expire;
    /** Release/retire offers before the store is revoked; a live GUI keeps the caller. */
    stop(): void;
    private notice;
    private noticeById;
    private callIdOf;
}
