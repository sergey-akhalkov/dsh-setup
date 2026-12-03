/**
 * The narrow DSH surfaces the bridge uses, declared structurally so the plugin
 * depends only on `@deepseek-ai/cordis` at type-check time. The event and
 * service shapes mirror DSH 0.2.2 (`dsh-session`, `dsh-user-questions`,
 * `dsh-user-approval`, `dsh-workspace`, `dsh-api-session-controller`,
 * `dsh-typert-protocol`, `dsh-session-title`) and are faked in tests.
 */
/** One text block as the session log carries it. */
export interface TextBlockLike {
    readonly type: 'text';
    readonly text: string;
}
/** One session event enough for notification and routing decisions. */
export interface SessionEventLike {
    readonly type: string;
    readonly seq: number;
    readonly time: number;
    readonly data: unknown;
}
/** One live session as this plugin reads it. */
export interface SessionLike {
    readonly id: string;
    readonly header: {
        readonly origin?: 'subagent';
        readonly isSeeded?: boolean;
        readonly parentSession?: string;
    };
    snapshotEvents(): readonly SessionEventLike[];
}
/** One live agent. */
export interface AgentLike {
    readonly id: string;
    readonly session: SessionLike;
    readonly status?: string;
}
/** Durable session projections carried by the real list contract. */
export interface SessionProjectionsLike {
    readonly values?: {
        readonly userQuestions?: unknown;
    };
}
/** One Session-list row (the real list contract names the fork parent). */
export interface SessionSummaryLike {
    readonly sessionId: string;
    readonly origin?: 'subagent';
    /** A fork child names its parent; it is not a root session. */
    readonly parentSessionId?: string;
    readonly running?: boolean;
    readonly updatedAt?: number;
    readonly projections?: SessionProjectionsLike;
}
/** The creation request DSH 0.2.2-rc.5 accepts; the bridge sends no requested id. */
export interface SessionCreateRequestLike {
    readonly workspaceId?: string;
    readonly cwd?: string;
    readonly sessionId?: string;
    readonly agentPreset?: string;
}
/** The Host's answer to a creation request: the only proof of the identity created. */
export interface SessionCreateValueLike {
    readonly sessionId: string;
    readonly agentPreset?: string;
}
/** The subset of the API session controller used here. */
export interface SessionControllerLike {
    list(request?: unknown): Promise<{
        readonly items: readonly SessionSummaryLike[];
    }>;
    prompt(request: {
        readonly requestId: string;
        readonly sessionId: string;
        readonly mode: 'queue';
        readonly content: readonly TextBlockLike[];
    }, signal: AbortSignal): Promise<{
        readonly accepted: true;
    }>;
    cancel(request: {
        readonly sessionId: string;
    }): {
        readonly accepted: true;
    };
    resolveAgent(sessionId: string): Promise<{
        readonly agent: AgentLike;
    } | {
        readonly error: unknown;
    }>;
    /** New-conversation entry; absent on a host older than DSH 0.2.2-rc.5. */
    create?(request: SessionCreateRequestLike): Promise<SessionCreateValueLike>;
}
/** The subset of the Session store used here. */
export interface SessionsLike {
    get(sessionId: string): SessionLike | undefined;
    flush(session: SessionLike): Promise<boolean>;
}
/** The subset of the agent registry used here. */
export interface AgentsLike {
    get(sessionId: string): AgentLike | undefined;
}
/** One question option. */
export interface QuestionOptionLike {
    readonly label: string;
    readonly description?: string;
}
/** The approval presentation intent a question may declare. */
export type QuestionIntentLike = {
    readonly kind: 'plan-review';
    readonly approve: string;
    readonly callId?: string;
} | {
    readonly kind: 'approval';
    readonly approve: string;
    readonly reject: string;
    readonly always?: string;
    readonly subject?: {
        readonly name: string;
        readonly icon?: string;
    };
    readonly display?: {
        readonly question: Readonly<Record<string, string>>;
        readonly detail?: Readonly<Record<string, string>>;
        readonly approve?: Readonly<Record<string, string>>;
    };
};
/** One question the model asks. */
export interface QuestionLike {
    readonly id: string;
    readonly question: string;
    readonly detail?: string;
    readonly header?: string;
    readonly options?: readonly QuestionOptionLike[];
    readonly multiSelect?: boolean;
    readonly intent?: QuestionIntentLike;
}
/** One structured answer batch. */
export interface AskUserQuestionAnswerLike {
    readonly answers: readonly {
        readonly id: string;
        readonly selected: readonly string[];
        readonly custom?: string;
    }[];
}
/** The `user-questions/request` waterfall payload. */
export interface AskUserQuestionRequestLike {
    readonly questions: readonly QuestionLike[];
    readonly agent?: AgentLike;
    readonly signal?: AbortSignal;
    readonly wait?: unknown;
}
/** The `approval/request` waterfall payload. */
export interface ApprovalRequestLike {
    readonly agent: AgentLike;
    readonly toolName: string;
    readonly callId?: string;
    readonly reason?: string;
    readonly displayReason?: Readonly<Record<string, string>>;
    readonly signal?: AbortSignal;
}
/** Closed approval outcomes. */
export type ApprovalOutcomeLike = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable';
/** The subset of the user-questions service used for a late answer. */
export interface UserQuestionsLike {
    answer(agent: AgentLike, callId: string, answer: AskUserQuestionAnswerLike): boolean;
    /** The durable projection of one call: `{pending:true}` stays answerable. */
    pending?(sessionId: string, callId: string): {
        readonly pending?: boolean;
    } | undefined;
}
/** The subset of the session-title service used here. */
export interface SessionTitleLike {
    get(session: SessionLike): {
        readonly title: string;
    } | undefined;
}
/** The subset of the Typert gateway used here. */
export interface TypertGatewayLike {
    hasLiveClient(): boolean;
}
/** The subset of the workspace registry used for archive reconciliation. */
export interface WorkspaceRegistryLike {
    readonly archivedSessionIds: readonly string[];
}
/** The subset of the session-query service that can read a cold stored log. */
export interface SessionQueryLike {
    inspectSession<T>(sessionId: string, read: (session: SessionLike) => T, signal?: AbortSignal): Promise<T>;
}
/** The logger facade the bridge writes through. */
export interface BridgeLogger {
    info(message: string): void;
    warn(message: string): void;
    debug(message: string): void;
    error(message: string): void;
}
/** Narrow an unknown to a plain record. */
export declare function isRecord(value: unknown): value is Record<string, unknown>;
/** One parsed `turn/end` event. */
export interface TurnEndInfo {
    readonly turn: number;
    readonly kind: string;
    readonly errorText?: string;
    readonly errorCode?: string;
}
/** Read a `turn/end` event, or undefined for any other event. */
export declare function turnEndOf(event: SessionEventLike): TurnEndInfo | undefined;
/** One assistant message's text, parsed for per-message forwarding. */
export interface AssistantTextMessage {
    readonly turn: number;
    readonly messageId: string;
    readonly text: string;
}
/** Read one `assistant/message` event's text, or undefined when it carries none. */
export declare function assistantTextMessageOf(event: SessionEventLike): AssistantTextMessage | undefined;
/** Read the last assistant text message of one turn, or undefined when it has none. */
export declare function assistantTextMessageOfTurn(events: readonly SessionEventLike[], turn: number): AssistantTextMessage | undefined;
/** The bridge's reserved prompt request-id namespace: its own admitted prompts never echo. */
export declare const BRIDGE_REQUEST_ID_PREFIX = "telegram-";
/** One direct owner prompt parsed from a `user/message` event. */
export interface OwnerPromptMessage {
    readonly messageId: string;
    readonly seq: number;
    readonly text: string;
}
/**
 * Read one direct owner prompt: only a `user/message` whose source kind is
 * `user`, whose string text blocks join to non-empty text, and whose request
 * identity is outside the bridge's reserved namespace.
 */
export declare function ownerPromptMessageOf(event: SessionEventLike, reservedRequestPrefix?: string): OwnerPromptMessage | undefined;
/** Read the assistant text of one turn, last message first. */
export declare function assistantTextOfTurn(events: readonly SessionEventLike[], turn: number): string | undefined;
/** Every turn that started and has not ended in a session log. */
export declare function openTurnsOf(events: readonly SessionEventLike[]): number[];
/** The highest turn that started and has not ended in a session log. */
export declare function openTurnOf(events: readonly SessionEventLike[]): number | undefined;
/** Whether a session is a root session (not a subagent child or fork child). */
export declare function isRootSession(session: SessionLike): boolean;
/** The tool-call id a session event settles, for late-question checks. */
export declare function settledQuestionCallOf(event: SessionEventLike): string | undefined;
/** Extract an error message without ever printing the request that produced it. */
export declare function errorMessageOf(error: unknown): string;
/** Whether a session log holds durable admission evidence for one request id. */
export declare function requestInEvents(events: readonly SessionEventLike[], requestId: string): boolean;
/**
 * Read the durable user-questions projection for one exact call. Accepts the
 * list projection `{active, settled}` and the single-call `{pending}` shape;
 * unrelated tool calls with the same id are never evidence.
 */
export declare function questionProjectionState(projection: unknown, callId: string): 'open' | 'continued' | 'closed' | undefined;
/**
 * Whether the stored log proves one exact call continued past its foreground ask.
 * The timed ask is journaled as `{pending:true, callId}`; a structural scan keeps
 * the proof independent of the list projection cache.
 */
export declare function questionContinuedInLog(events: readonly SessionEventLike[], callId: string): boolean;
/** A recorded question answer for the exact call (not an unrelated same-id tool). */
export declare function questionSettledInLog(events: readonly SessionEventLike[], callId: string): boolean;
/**
 * Resolve one question's durable state: an exact answer closes, the projection
 * is authoritative, and no positive record means unknown (never open).
 */
export declare function questionStateFrom(projection: unknown, events: readonly SessionEventLike[], callId: string): 'open' | 'continued' | 'closed' | 'unknown';
/** DSH's terminal no-answerer sentinel for the question waterfall. */
export declare const NO_PROVIDER: Error & {
    readonly code: 'NO_PROVIDER';
};
/** Whether a waterfall abort reason is the foreground timeout, not a cancel. */
export declare function isAskTimedOut(reason: unknown): boolean;
