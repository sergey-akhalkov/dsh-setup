/**
 * Inbound routing: authorize by owner and bound group, classify actionable
 * replies before commands and prompts, parse commands and numbered batch
 * replies, and render the General-topic session picker.
 */
import type { TopicRecord } from './state.js';
import type { InlineKeyboard, TelegramCallbackQuery, TelegramMessage } from './telegram-client.js';
/** One actionable message marker: call identity plus the current copy identity. */
export interface ActionMarker {
    readonly callRef: string;
    readonly copyId: string;
}
/** Build the marker appended to every actionable message. */
export declare function actionMarker(callRef: string, copyId: string): string;
/** Read the last marker in a message, or undefined for ordinary text. */
export declare function parseActionMarker(text: string | undefined): ActionMarker | undefined;
/**
 * Whether a cap can carry a usable actionable message plus its full marker and
 * a visible settlement outcome later. Smaller caps decline the offer entirely.
 */
export declare function actionableBudgetFits(marker: string, maxChars: number): boolean;
/**
 * Trim an actionable body while reserving room for the trim notice and the full
 * call marker. Returns undefined when the cap cannot carry a usable message; the
 * caller must then decline the Telegram offer instead of sending a markerless one.
 */
export declare function fitActionableText(text: string, marker: string, maxChars: number): string | undefined;
/**
 * Compose a settlement edit that reserves room for the outcome and the marker
 * first, so a near-cap original request can never trim away the decision.
 */
export declare function fitSettlementText(original: string, outcome: string, marker: string, maxChars: number): string | undefined;
/** One parsed slash command. */
export interface ParsedCommand {
    readonly command: string;
    readonly args: readonly string[];
    /** The `@username` addressee, kept so a command for another bot stays inert. */
    readonly addressee?: string;
}
/** Parse `/command args`; undefined for ordinary text. */
export declare function parseCommand(text: string): ParsedCommand | undefined;
/** One parsed `/new <idea>`; the idea keeps its inner newlines and is trimmed only at the ends. */
export interface ParsedNewIdea {
    readonly idea: string;
    readonly addressee?: string;
}
/**
 * Parse `/new <idea>` separately from `parseCommand`: that parser is single-line
 * and whitespace-splits its arguments, so a multi-line idea would otherwise be
 * lost. Only the command token and its one separator are consumed.
 */
export declare function parseNewIdea(text: string): ParsedNewIdea | undefined;
/** One numbered line of a multi-question reply. */
export interface NumberedAnswer {
    readonly index: number;
    readonly value: string;
}
/** Parse the numbered batch form: one line per question, stable 1-based numbers. */
export declare function parseNumberedReply(text: string, questionCount: number): NumberedAnswer[] | undefined;
/** What one inbound message means for the bridge. */
export type MessageAction = {
    readonly kind: 'start';
} | {
    readonly kind: 'sessions';
} | {
    readonly kind: 'stop';
    readonly sessionId: string;
    readonly threadId: number;
} | {
    readonly kind: 'reply';
    readonly marker: ActionMarker;
    readonly text: string;
    readonly threadId: number;
    /** The quoted bot message id, persisted so a replay can verify the copy. */
    readonly quotedMessageId: number;
} | {
    readonly kind: 'prompt';
    readonly sessionId: string;
    readonly threadId: number;
    readonly text: string;
} | {
    readonly kind: 'new';
    readonly text: string;
} | {
    readonly kind: 'panel';
} | {
    readonly kind: 'ignore';
    readonly notice?: string;
};
/** Routing context for one message. */
export interface RoutingContext {
    readonly ownerId: number;
    readonly chatId: number;
    readonly boundChatId: number | undefined;
    /** The verified bot user id; a quoted marker must come from this bot. */
    readonly botId?: number;
    /** The verified bot username; a command for another bot is inert. */
    readonly botUsername?: string;
    readonly topics: readonly TopicRecord[];
}
/** The call reference encoded in one actionable callback payload. */
export declare function parseCallbackCallRef(data: string | undefined): string | undefined;
/** Classify one message; unauthorized senders and foreign chats are never content-routed. */
export declare function classifyMessage(message: TelegramMessage, context: RoutingContext): MessageAction;
/** What one callback press means for the bridge. */
export type CallbackAction = {
    readonly kind: 'question';
    readonly callRef: string;
    readonly copyId: string;
    readonly questionIndex: number;
    readonly optionIndex: number;
} | {
    readonly kind: 'question-done';
    readonly callRef: string;
    readonly copyId: string;
} | {
    readonly kind: 'approval';
    readonly callRef: string;
    readonly copyId: string;
    readonly decision: 'allow' | 'reject';
} | {
    readonly kind: 'retry-topic';
    readonly sessionId: string;
} | {
    readonly kind: 'select';
    readonly sessionId: string;
} | {
    readonly kind: 'panel';
    readonly offset?: number;
} | {
    readonly kind: 'unknown';
};
/** Classify callback data; unknown payloads stay inert. */
export declare function classifyCallback(data: string | undefined): CallbackAction;
/** Authorize one callback press: owner-only inside the bound group. */
export declare function classifyCallbackQuery(query: TelegramCallbackQuery, context: RoutingContext): CallbackAction;
/** One root-session row shown by the General-topic picker. */
export interface PanelRow {
    readonly sessionId: string;
    readonly title: string;
    readonly archived: boolean;
    readonly running: boolean;
    readonly needsTopicRetry: boolean;
}
/** Render one page of the picker; navigation makes every root reachable. */
export declare function renderPanel(rows: readonly PanelRow[], offset?: number): {
    readonly text: string;
    readonly keyboard: InlineKeyboard;
};
