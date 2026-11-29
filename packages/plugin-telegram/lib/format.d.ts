/**
 * Render assistant Markdown as the small HTML subset Telegram accepts. Plain
 * text is escaped; only the documented markers become entities, and an
 * unsupported construct stays literal.
 */
/** Convert the supported Markdown subset to Telegram HTML. */
export declare function formatTelegramHtml(text: string): string;
/** Remove Telegram's supported entities, restoring the visible plain text. */
export declare function stripTelegramHtml(html: string): string;
/** Whether a Telegram bad-request means the HTML entities could not be parsed. */
export declare function isParseEntitiesError(error: unknown): boolean;
