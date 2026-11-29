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
 * Trim an actionable body while reserving room for both the trim marker and the
 * full call marker, so a text cap can neither strip the call identity nor hide
 * that the body was cut.
 * shortcut: a cap shorter than the two markers keeps them intact; such a cap
 * cannot carry an actionable message anyway.
 */
export declare function fitActionableText(text: string, marker: string, maxChars: number): string;
/** One parsed slash command. */
export interface ParsedCommand {
    readonly command: string;
    readonly args: readonly string[];
}
/** Parse `/command args`; undefined for ordinary text. */
export declare function parseCommand(text: string): ParsedCommand | undefined;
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
} | {
    readonly kind: 'prompt';
    readonly sessionId: string;
    readonly threadId: number;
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
    readonly topics: readonly TopicRecord[];
}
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
/** Render the picker text and its inline keyboard. */
export declare function renderPanel(rows: readonly PanelRow[]): {
    readonly text: string;
    readonly keyboard: InlineKeyboard;
};
