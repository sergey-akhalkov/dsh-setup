/**
 * Render assistant Markdown as the small HTML subset Telegram accepts. Plain
 * text is escaped; only matched, word-bounded markers become entities, and an
 * unsupported construct stays literal.
 */
const FENCE = /```[^\n`]*\n?([\s\S]*?)```/g;
const INLINE_CODE = /`([^`\n]+)`/g;
// Matched delimiters only (a mismatched pair stays literal), and no emphasis
// inside a word, so names like MAX_TEXT_CHARS stay intact.
const BOLD = /(?<![\w*_])(\*\*|__)(?=\S)([\s\S]*?\S)\1(?![\w*_])/g;
const STRIKE = /(?<![\w~])~~(?=\S)([\s\S]*?\S)~~(?![\w~])/g;
const ITALIC = /(?<![\w*_])([*_])(?=\S)([\s\S]*?\S)\1(?![\w*_])/g;
// Private-use sentinels cannot collide with ordinary assistant text.
const PLACEHOLDER_OPEN = '\uE000';
const PLACEHOLDER_CLOSE = '\uE001';
const PLACEHOLDER = /\uE000(\d+)\uE001/g;
const CLOSEABLE_TAGS = new Set(['b', 'i', 's', 'code', 'pre', 'a']);
function escapeHtml(text) {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
function escapeAttribute(text) {
    return escapeHtml(text).replaceAll('"', '&quot;');
}
/**
 * Protect HTTP(S) `[label](url)` links, allowing balanced parentheses in the URL
 * and leaving image syntax literal. Returns the text with protected placeholders.
 */
function protectLinks(text, protect, resolve) {
    let out = '';
    let index = 0;
    while (index < text.length) {
        const open = text.indexOf('[', index);
        if (open === -1) {
            out += text.slice(index);
            break;
        }
        const image = open > 0 && text[open - 1] === '!';
        const close = text.indexOf(']', open + 1);
        if (close === -1) {
            out += text.slice(index);
            break;
        }
        if (text[close + 1] !== '(') {
            out += text.slice(index, close + 1);
            index = close + 1;
            continue;
        }
        let depth = 0;
        let cursor = close + 2;
        for (; cursor < text.length; cursor += 1) {
            const char = text[cursor];
            if (char === '(')
                depth += 1;
            else if (char === ')') {
                if (depth === 0)
                    break;
                depth -= 1;
            }
        }
        const label = text.slice(open + 1, close);
        const url = text.slice(close + 2, cursor);
        const supported = /^https?:\/\//i.test(url);
        if (cursor >= text.length || image || label === '' || !supported) {
            // Keep the whole construct literal and skip past it so its brackets are
            // not retried as a separate link.
            const end = cursor < text.length ? cursor + 1 : text.length;
            out += text.slice(index, end);
            index = end;
            continue;
        }
        out += text.slice(index, open);
        // A code label is already a placeholder: resolve it inside the anchor first so
        // the anchor's own placeholder never nests another unresolved placeholder.
        const anchor = `<a href="${escapeAttribute(url)}">${escapeHtml(label)}</a>`;
        out += protect(resolve(anchor));
        index = cursor + 1;
    }
    return out;
}
/** Convert the supported Markdown subset to Telegram HTML. */
export function formatTelegramHtml(text) {
    const protectedParts = [];
    const protect = (html) => {
        protectedParts.push(html);
        return `${PLACEHOLDER_OPEN}${String(protectedParts.length - 1)}${PLACEHOLDER_CLOSE}`;
    };
    const resolve = (html) => html.replace(PLACEHOLDER, (_match, index) => protectedParts[Number(index)] ?? '');
    let rendered = text
        .replace(FENCE, (_match, body) => protect(`<pre>${escapeHtml(body)}</pre>`))
        .replace(INLINE_CODE, (_match, body) => protect(`<code>${escapeHtml(body)}</code>`));
    rendered = protectLinks(rendered, protect, resolve);
    rendered = escapeHtml(rendered)
        .replace(BOLD, '<b>$2</b>')
        .replace(STRIKE, '<s>$1</s>')
        .replace(ITALIC, '<i>$2</i>');
    return resolve(rendered);
}
/**
 * Trim rendered HTML to a visible-character budget, keeping tags and entities
 * whole and closing any tag open at the cut. The marker is appended after the
 * closed tags and counts against the budget.
 */
export function trimFormattedHtml(html, maxChars, marker) {
    if (maxChars <= 0)
        return '';
    if ([...stripTelegramHtml(html)].length <= maxChars)
        return html;
    const room = Math.max(0, maxChars - [...marker].length);
    const openTags = [];
    let out = '';
    let visible = 0;
    let index = 0;
    while (index < html.length) {
        const char = html[index];
        if (char === '<') {
            const end = html.indexOf('>', index);
            if (end === -1)
                break;
            const tag = html.slice(index, end + 1);
            const name = /^<\/?([a-z]+)/i.exec(tag)?.[1]?.toLowerCase();
            if (name !== undefined && CLOSEABLE_TAGS.has(name)) {
                if (tag.startsWith('</')) {
                    const at = openTags.lastIndexOf(name);
                    if (at >= 0)
                        openTags.splice(at, 1);
                }
                else if (!tag.endsWith('/>')) {
                    openTags.push(name);
                }
            }
            out += tag;
            index = end + 1;
            continue;
        }
        if (char === '&') {
            const semi = html.indexOf(';', index);
            if (semi !== -1 && semi - index <= 10) {
                if (visible >= room)
                    break;
                out += html.slice(index, semi + 1);
                visible += 1;
                index = semi + 1;
                continue;
            }
        }
        const code = html.codePointAt(index);
        if (code === undefined)
            break;
        const width = code > 0xffff ? 2 : 1;
        if (visible >= room)
            break;
        out += html.slice(index, index + width);
        visible += 1;
        index += width;
    }
    for (const name of openTags.reverse())
        out += `</${name}>`;
    return `${out}${marker}`;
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
