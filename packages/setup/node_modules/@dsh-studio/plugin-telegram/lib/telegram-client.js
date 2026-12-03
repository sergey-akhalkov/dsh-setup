/**
 * Outbound-only Telegram Bot API client over `fetch`. It opens no listener and
 * never places the token in a message, error, or log.
 */
/** One classified Telegram failure. Messages never carry the bot token. */
export class TelegramError extends Error {
    code;
    retryAfterMs;
    status;
    name = 'TelegramError';
    constructor(code, message, retryAfterMs, status) {
        super(message);
        this.code = code;
        this.retryAfterMs = retryAfterMs;
        this.status = status;
    }
}
/** One `getUpdates` page at most; a full page that stalls is a monitoring risk. */
export const UPDATE_PAGE_LIMIT = 100;
/** The update kinds polling asks for; membership events are required for the audience gate. */
export const ALLOWED_UPDATES = [
    'message',
    'callback_query',
    'chat_member',
    'my_chat_member',
];
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Whether the membership payload of one update is readable; an absent payload is fine. */
function isMembershipPayloadValid(update) {
    const membership = update.chat_member !== undefined ? update.chat_member : update.my_chat_member;
    if (membership === undefined)
        return true;
    if (!isRecord(membership))
        return false;
    const chat = membership.chat;
    const member = membership.new_chat_member;
    if (!isRecord(chat) || typeof chat.id !== 'number' || !Number.isSafeInteger(chat.id)) {
        return false;
    }
    if (!isRecord(member) || typeof member.status !== 'string')
        return false;
    const user = member.user;
    return (isRecord(user) && typeof user.id === 'number' && Number.isSafeInteger(user.id) && user.id > 0);
}
/** Stable request-timeout classification without leaking the request URL. */
function isTimeout(error) {
    return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}
/** The disabled link-preview object required on every session-text send and edit. */
export const LINK_PREVIEW_DISABLED = { is_disabled: true };
/** One Bot API client. */
export class TelegramClient {
    token;
    baseUrl;
    fetchImpl;
    requestTimeoutMs;
    constructor(options) {
        this.token = options.token;
        this.baseUrl = (options.baseUrl ?? 'https://api.telegram.org').replace(/\/+$/, '');
        this.fetchImpl = options.fetchImpl ?? fetch;
        this.requestTimeoutMs = options.requestTimeoutMs ?? 20_000;
    }
    async call(method, params, signal, timeoutMs) {
        const timeout = AbortSignal.timeout(timeoutMs ?? this.requestTimeoutMs);
        const composed = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
        let response;
        try {
            response = await this.fetchImpl(`${this.baseUrl}/bot${this.token}/${method}`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(params),
                signal: composed,
            });
        }
        catch (error) {
            if (signal?.aborted)
                throw new TelegramError('aborted', `${method}: request aborted`);
            if (isTimeout(error))
                throw new TelegramError('network', `${method}: request timed out`);
            throw new TelegramError('network', `${method}: request failed`);
        }
        let payload;
        try {
            const parsed = await response.json();
            if (isRecord(parsed))
                payload = parsed;
        }
        catch {
            payload = undefined;
        }
        if (payload?.ok === true)
            return payload.result;
        const rawDescription = payload !== undefined && typeof payload.description === 'string'
            ? payload.description
            : `HTTP ${String(response.status)}`;
        // An upstream description can echo the request URL; never let it carry the token.
        const description = rawDescription.replaceAll(this.token, '<redacted>');
        const status = payload?.error_code ?? response.status;
        const retryAfter = payload?.parameters?.retry_after;
        if (status === 401)
            throw new TelegramError('unauthorized', `${method}: unauthorized`, undefined, status);
        if (status === 403)
            throw new TelegramError('forbidden', `${method}: ${description}`, undefined, status);
        if (status === 409)
            throw new TelegramError('conflict', `${method}: ${description}`, undefined, status);
        if (status === 429) {
            const seconds = typeof retryAfter === 'number' ? retryAfter : 1;
            throw new TelegramError('rate-limited', `${method}: rate limited`, Math.max(1, seconds) * 1000, status);
        }
        if (status >= 500)
            throw new TelegramError('server', `${method}: ${description}`, undefined, status);
        if (/message thread not found/i.test(description)) {
            throw new TelegramError('thread-not-found', `${method}: message thread not found`, undefined, status);
        }
        if (status >= 400)
            throw new TelegramError('bad-request', `${method}: ${description}`, undefined, status);
        throw new TelegramError('network', `${method}: unexpected response`, undefined, status);
    }
    /** Confirm the bot identity; the id keys the stored state. */
    async getMe() {
        const result = await this.call('getMe', {});
        if (!isRecord(result) ||
            result.is_bot !== true ||
            typeof result.id !== 'number' ||
            !Number.isSafeInteger(result.id) ||
            result.id <= 0 ||
            (result.username !== undefined && typeof result.username !== 'string')) {
            throw new TelegramError('bad-request', 'getMe: malformed bot identity');
        }
        return result;
    }
    /** Count the humans and bots in the served group. */
    async getChatMemberCount(chatId) {
        const result = await this.call('getChatMemberCount', { chat_id: chatId });
        if (typeof result !== 'number' || !Number.isFinite(result) || result < 0) {
            throw new TelegramError('bad-request', 'getChatMemberCount: malformed result');
        }
        return result;
    }
    /** Read one member, including the bot itself. */
    async getChatMember(chatId, userId) {
        const result = await this.call('getChatMember', {
            chat_id: chatId,
            user_id: userId,
        });
        if (!isRecord(result) || typeof result.status !== 'string') {
            throw new TelegramError('bad-request', 'getChatMember: malformed member');
        }
        return result;
    }
    /** Long-poll one update page with the stored offset. */
    async getUpdates(offset, timeoutSec, signal) {
        const result = await this.call('getUpdates', {
            ...(offset === undefined ? {} : { offset }),
            timeout: timeoutSec,
            limit: UPDATE_PAGE_LIMIT,
            allowed_updates: [...ALLOWED_UPDATES],
        }, signal, (timeoutSec + 15) * 1000);
        if (!Array.isArray(result) ||
            !result.every((update) => isRecord(update) &&
                typeof update.update_id === 'number' &&
                Number.isSafeInteger(update.update_id) &&
                update.update_id > 0)) {
            throw new TelegramError('bad-request', 'getUpdates: malformed update array');
        }
        // A malformed membership update is untrusted input; keep its id so the cursor
        // advances but drop the unreadable membership payload instead of poisoning the
        // page (bridge.ts would otherwise read a missing user id).
        return result.map((update) => {
            // An unreadable membership payload is a monitoring failure, not an update
            // to acknowledge: keep its id and mark it so the bridge closes delivery.
            if (!isMembershipPayloadValid(update)) {
                return { update_id: update.update_id, malformed_membership: true };
            }
            return update;
        });
    }
    /** Send one new message; session-derived text always disables link previews. */
    async sendMessage(chatId, text, options = {}) {
        const result = await this.call('sendMessage', {
            chat_id: chatId,
            text,
            link_preview_options: LINK_PREVIEW_DISABLED,
            ...(options.parseMode === undefined ? {} : { parse_mode: options.parseMode }),
            ...(options.threadId === undefined ? {} : { message_thread_id: options.threadId }),
            ...(options.replyToMessageId === undefined
                ? {}
                : { reply_parameters: { message_id: options.replyToMessageId } }),
            ...(options.replyMarkup === undefined || options.replyMarkup === null
                ? {}
                : { reply_markup: { inline_keyboard: options.replyMarkup } }),
        });
        // A missing receipt cannot prove delivery; classify it as an unknown outcome
        // so no caller records or acknowledges a message that may not exist.
        if (!isRecord(result) ||
            typeof result.message_id !== 'number' ||
            !Number.isSafeInteger(result.message_id) ||
            result.message_id <= 0 ||
            !isRecord(result.chat) ||
            typeof result.chat.id !== 'number' ||
            !Number.isSafeInteger(result.chat.id) ||
            result.chat.id !== chatId) {
            throw new TelegramError('network', 'sendMessage: no valid receipt');
        }
        return result;
    }
    /** Edit one message quietly; a null keyboard removes the inline keyboard. */
    editMessageText(chatId, messageId, text, options = {}) {
        return this.call('editMessageText', {
            chat_id: chatId,
            message_id: messageId,
            text,
            link_preview_options: LINK_PREVIEW_DISABLED,
            ...(options.replyMarkup === undefined
                ? {}
                : { reply_markup: { inline_keyboard: options.replyMarkup ?? [] } }),
        }).then((result) => result === true || isRecord(result));
    }
    /** Delete one message (used for deduplicated failures). */
    deleteMessage(chatId, messageId) {
        return this.call('deleteMessage', { chat_id: chatId, message_id: messageId });
    }
    /** Acknowledge a button press so the client stops its spinner. */
    answerCallbackQuery(callbackQueryId, text) {
        return this.call('answerCallbackQuery', {
            callback_query_id: callbackQueryId,
            ...(text === undefined ? {} : { text }),
        });
    }
    /** Show the typing state while a turn runs. */
    sendChatAction(chatId, threadId) {
        return this.call('sendChatAction', {
            chat_id: chatId,
            action: 'typing',
            ...(threadId === undefined ? {} : { message_thread_id: threadId }),
        });
    }
    /**
     * Create a forum topic. A network or 5xx outcome is reported as
     * `unknown-creation`, because Telegram offers neither an idempotency key nor
     * a listing endpoint to tell whether the topic exists.
     */
    async createForumTopic(chatId, name) {
        let result;
        try {
            result = await this.call('createForumTopic', { chat_id: chatId, name });
        }
        catch (error) {
            if (error instanceof TelegramError) {
                if (error.code === 'network' || error.code === 'server' || error.code === 'aborted') {
                    throw new TelegramError('unknown-creation', 'createForumTopic: outcome unknown');
                }
                throw error;
            }
            throw new TelegramError('unknown-creation', 'createForumTopic: outcome unknown');
        }
        const threadId = isRecord(result) ? result.message_thread_id : undefined;
        // A valid envelope without a usable thread id is as ambiguous as a lost response.
        if (typeof threadId !== 'number' || !Number.isSafeInteger(threadId) || threadId <= 0) {
            throw new TelegramError('unknown-creation', 'createForumTopic: no valid thread id');
        }
        return {
            message_thread_id: threadId,
            name: isRecord(result) && typeof result.name === 'string' ? result.name : name,
        };
    }
    /** Rename a forum topic; Telegram never notifies on an edit. */
    editForumTopic(chatId, threadId, name) {
        return this.call('editForumTopic', {
            chat_id: chatId,
            message_thread_id: threadId,
            name,
        });
    }
}
