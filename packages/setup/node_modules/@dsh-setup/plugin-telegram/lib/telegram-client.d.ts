/**
 * Outbound-only Telegram Bot API client over `fetch`. It opens no listener and
 * never places the token in a message, error, or log.
 */
/** Stable client failure classes the bridge reacts to. */
export type TelegramErrorCode = 'unauthorized' | 'forbidden' | 'bad-request' | 'thread-not-found' | 'conflict' | 'rate-limited' | 'server' | 'network' | 'aborted' | 'suspended' | 'unknown-creation';
/** One classified Telegram failure. Messages never carry the bot token. */
export declare class TelegramError extends Error {
    readonly code: TelegramErrorCode;
    readonly retryAfterMs?: number | undefined;
    readonly status?: number | undefined;
    readonly name: string;
    constructor(code: TelegramErrorCode, message: string, retryAfterMs?: number | undefined, status?: number | undefined);
}
/** Minimal Telegram user. */
export interface TelegramUser {
    readonly id: number;
    readonly is_bot?: boolean;
    readonly username?: string;
    readonly first_name?: string;
}
/** Minimal Telegram chat. */
export interface TelegramChat {
    readonly id: number;
    readonly type?: string;
    readonly title?: string;
    readonly is_forum?: boolean;
}
/** Minimal Telegram message. */
export interface TelegramMessage {
    readonly message_id: number;
    readonly date?: number;
    readonly chat: TelegramChat;
    readonly from?: TelegramUser;
    readonly text?: string;
    readonly message_thread_id?: number;
    readonly is_topic_message?: boolean;
    readonly reply_to_message?: TelegramMessage;
    readonly forum_topic_created?: {
        readonly name: string;
    };
}
/** One inline keyboard button. */
export interface InlineKeyboardButton {
    readonly text: string;
    readonly callback_data: string;
}
/** One inline keyboard: rows of buttons. */
export type InlineKeyboard = readonly (readonly InlineKeyboardButton[])[];
/** Minimal callback query. */
export interface TelegramCallbackQuery {
    readonly id: string;
    readonly from: TelegramUser;
    readonly message?: TelegramMessage;
    readonly data?: string;
}
/** One chat member. */
export interface TelegramChatMember {
    readonly status: string;
    /** Telegram sets this on restricted members; false means "not in the chat". */
    readonly is_member?: boolean;
    readonly user: TelegramUser;
}
/** One membership update. */
export interface TelegramChatMemberUpdated {
    readonly chat: TelegramChat;
    readonly from: TelegramUser;
    readonly date: number;
    readonly old_chat_member: TelegramChatMember;
    readonly new_chat_member: TelegramChatMember;
}
/** One update page item. */
export interface TelegramUpdate {
    readonly update_id: number;
    readonly message?: TelegramMessage;
    readonly edited_message?: TelegramMessage;
    readonly callback_query?: TelegramCallbackQuery;
    readonly chat_member?: TelegramChatMemberUpdated;
    readonly my_chat_member?: TelegramChatMemberUpdated;
    /** A membership payload the client could not read; delivery must close. */
    readonly malformed_membership?: true;
}
/** One `getUpdates` page at most; a full page that stalls is a monitoring risk. */
export declare const UPDATE_PAGE_LIMIT = 100;
/** The update kinds polling asks for; membership events are required for the audience gate. */
export declare const ALLOWED_UPDATES: readonly ["message", "callback_query", "chat_member", "my_chat_member"];
/** Client options; `fetchImpl` and `baseUrl` exist for the local fake server test. */
export interface TelegramClientOptions {
    readonly token: string;
    readonly baseUrl?: string;
    readonly fetchImpl?: typeof fetch;
    readonly requestTimeoutMs?: number;
}
/** Message options shared by send and edit. */
export interface SendOptions {
    readonly threadId?: number;
    readonly replyMarkup?: InlineKeyboard | null;
    readonly replyToMessageId?: number;
    /** Parse the text as Telegram HTML entities. */
    readonly parseMode?: 'HTML';
}
/** The disabled link-preview object required on every session-text send and edit. */
export declare const LINK_PREVIEW_DISABLED: {
    readonly is_disabled: true;
};
/** One Bot API client. */
export declare class TelegramClient {
    private readonly token;
    private readonly baseUrl;
    private readonly fetchImpl;
    private readonly requestTimeoutMs;
    constructor(options: TelegramClientOptions);
    private call;
    /** Confirm the bot identity; the id keys the stored state. */
    getMe(): Promise<{
        readonly id: number;
        readonly is_bot: boolean;
        readonly username?: string;
    }>;
    /** Count the humans and bots in the served group. */
    getChatMemberCount(chatId: number): Promise<number>;
    /** Read one member, including the bot itself. */
    getChatMember(chatId: number, userId: number): Promise<TelegramChatMember>;
    /** Long-poll one update page with the stored offset. */
    getUpdates(offset: number | undefined, timeoutSec: number, signal?: AbortSignal): Promise<TelegramUpdate[]>;
    /** Send one new message; session-derived text always disables link previews. */
    sendMessage(chatId: number, text: string, options?: SendOptions): Promise<TelegramMessage>;
    /** Edit one message quietly; a null keyboard removes the inline keyboard. */
    editMessageText(chatId: number, messageId: number, text: string, options?: SendOptions): Promise<boolean>;
    /** Delete one message (used for deduplicated failures). */
    deleteMessage(chatId: number, messageId: number): Promise<boolean>;
    /** Acknowledge a button press so the client stops its spinner. */
    answerCallbackQuery(callbackQueryId: string, text?: string): Promise<boolean>;
    /** Show the typing state while a turn runs. */
    sendChatAction(chatId: number, threadId?: number): Promise<boolean>;
    /**
     * Create a forum topic. A network or 5xx outcome is reported as
     * `unknown-creation`, because Telegram offers neither an idempotency key nor
     * a listing endpoint to tell whether the topic exists.
     */
    createForumTopic(chatId: number, name: string): Promise<{
        readonly message_thread_id: number;
        readonly name: string;
    }>;
    /** Rename a forum topic; Telegram never notifies on an edit. */
    editForumTopic(chatId: number, threadId: number, name: string): Promise<boolean>;
}
