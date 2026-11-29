/**
 * Render assistant Markdown as the small HTML subset Telegram accepts. Plain
 * text is escaped; only the documented markers become entities, and an
 * unsupported construct stays literal.
 */
const FENCE = /```[^\n`]*\n?([\s\S]*?)```/g;
const INLINE_CODE = /`([^`\n]+)`/g;
const LINK = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/gi;
const BOLD = /(?:\*\*|__)(?=\S)([\s\S]*?\S)(?:\*\*|__)/g;
const STRIKE = /~~(?=\S)([\s\S]*?\S)~~/g;
const ITALIC = /(?<![*_])([*_])(?=\S)([\s\S]*?\S)\1(?![*_])/g;
// Private-use sentinels cannot collide with ordinary assistant text.
const PLACEHOLDER_OPEN = '\uE000';
const PLACEHOLDER_CLOSE = '\uE001';
const PLACEHOLDER = /\uE000(\d+)\uE001/g;
function escapeHtml(text) {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
function escapeAttribute(text) {
    return escapeHtml(text).replaceAll('"', '&quot;');
}
/** Convert the supported Markdown subset to Telegram HTML. */
export function formatTelegramHtml(text) {
    const protectedParts = [];
    const protect = (html) => {
        protectedParts.push(html);
        return `${PLACEHOLDER_OPEN}${String(protectedParts.length - 1)}${PLACEHOLDER_CLOSE}`;
    };
    let rendered = text
        .replace(FENCE, (_match, body) => protect(`<pre>${escapeHtml(body)}</pre>`))
        .replace(INLINE_CODE, (_match, body) => protect(`<code>${escapeHtml(body)}</code>`))
        .replace(LINK, (_match, label, url) => protect(`<a href="${escapeAttribute(url)}">${escapeHtml(label)}</a>`));
    rendered = escapeHtml(rendered)
        .replace(BOLD, '<b>$1</b>')
        .replace(STRIKE, '<s>$1</s>')
        .replace(ITALIC, '<i>$2</i>');
    return rendered.replace(PLACEHOLDER, (_match, index) => protectedParts[Number(index)] ?? '');
}
/** Remove Telegram's supported entities, restoring the visible plain text. */
export function stripTelegramHtml(html) {
    return html
        .replace(/<\/?(?:b|i|s|code|pre|a)(?:\s[^>]*)?>/gi, '')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&quot;', '"')
        .replaceAll('&#39;', "'")
        .replaceAll('&amp;', '&');
}
/** Whether a Telegram bad-request means the HTML entities could not be parsed. */
export function isParseEntitiesError(error) {
    if (typeof error !== 'object' || error === null)
        return false;
    const code = error.code;
    const message = error.message;
    return (code === 'bad-request' &&
        typeof message === 'string' &&
        /parse (?:the )?entities|can't parse entities/i.test(message));
}
