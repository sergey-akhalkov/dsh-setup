/**
 * Render assistant Markdown as the small HTML subset Telegram accepts. Plain
 * text is escaped; only complete, word-bounded markers become entities, and an
 * unsupported construct stays literal.
 */
/** Convert the supported Markdown subset to Telegram HTML. */
export declare function formatTelegramHtml(text: string): string;
/**
 * Trim rendered HTML to a visible-character budget, keeping tags and entities
 * whole and closing any tag open at the cut. The marker is appended after the
 * closed tags and counts against the budget.
 */
export declare function trimFormattedHtml(html: string, maxChars: number, marker: string): string;
/** Remove Telegram's supported entities, restoring the visible plain text. */
export declare function stripTelegramHtml(html: string): string;
/** Whether a Telegram bad-request means the HTML entities could not be parsed. */
export declare function isParseEntitiesError(error: unknown): boolean;
