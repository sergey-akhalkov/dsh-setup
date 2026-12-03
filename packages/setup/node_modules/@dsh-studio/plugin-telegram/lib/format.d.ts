/**
 * Render assistant Markdown as the small HTML subset Telegram accepts. Plain
 * text is escaped; only complete, word-bounded markers become entities, and an
 * unsupported construct stays literal.
 */
/** Convert the supported Markdown subset to Telegram HTML. */
export declare function formatTelegramHtml(text: string): string;
/**
 * Render one owner prompt as one Telegram HTML quote. The owner text is
 * escaped first, so its Markdown and literal HTML stay literal; newlines stay.
 */
export declare function formatOwnerQuote(text: string): string;
/** Telegram's per-message visible-text limit, in UTF-16 code units. */
export declare const TELEGRAM_TEXT_LIMIT = 4096;
/**
 * Trim rendered HTML to a visible-character and UTF-16 budget, keeping tags and
 * entities whole, closing any tag open at the cut, and preserving surrogate
 * pairs. The marker is appended after the closed tags and counts as well.
 */
export declare function trimFormattedHtml(html: string, maxChars: number, marker: string): string;
/**
 * Split rendered HTML into ordered messages within a visible-character budget.
 * A paragraph boundary wins, then a line boundary, then a hard split inside a
 * long line; open tags close at the cut and reopen on the next part, and a tag,
 * entity, or surrogate pair is never cut. N parts are N outbox sends.
 */
export declare function splitFormattedHtml(html: string, maxChars: number): string[];
/**
 * Split plain text into ordered messages within a visible-character budget, at
 * paragraph then line boundaries, with a hard split inside a long line. Unicode
 * code points stay whole; N parts are N outbox sends.
 */
export declare function splitPlainText(text: string, maxChars: number): string[];
/** Remove Telegram's supported entities, restoring the visible plain text. */
export declare function stripTelegramHtml(html: string): string;
/** Whether a Telegram bad-request means the HTML entities could not be parsed. */
export declare function isParseEntitiesError(error: unknown): boolean;
