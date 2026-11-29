/**
 * Render assistant Markdown as the small HTML subset Telegram accepts. Plain
 * text is escaped; only matched, word-bounded markers become entities, and an
 * unsupported construct stays literal.
 */
const FENCE = /```[^\n`]*\n?([\s\S]*?)```/g;
const INLINE_CODE = /`([^`\n]+)`/g;
// Unicode-aware word boundaries: Cyrillic (and other letters, marks, numbers)
// count as word characters, so an intraword underscore never starts emphasis.
const WORD = '\\p{L}\\p{M}\\p{N}_';
// Only complete runs of equal width match; a group never ends on a delimiter or
// on an already-emitted tag, so a closer cannot cross an entity boundary.
const BOLD_STAR = new RegExp(`(?<![${WORD}*])\\*\\*(?=[^\\s*<])([^<>]*?[^\\s*<>])\\*\\*(?![${WORD}*])`, 'gu');
const BOLD_UNDER = new RegExp(`(?<![${WORD}])__(?=[^\\s_<])([^<>]*?[^\\s_<>])__(?![${WORD}])`, 'gu');
const STRIKE = new RegExp(`(?<![${WORD}~])~~(?=[^\\s~<])([^<>]*?[^\\s~<>])~~(?![${WORD}~])`, 'gu');
const ITALIC_STAR = new RegExp(`(?<![${WORD}*])\\*(?=[^\\s*<])([^<>]*?[^\\s*<>])\\*(?![${WORD}*])`, 'gu');
const ITALIC_UNDER = new RegExp(`(?<![${WORD}])(_)(?=[^\\s_<])([^<>]*?[^\\s_<>])\\1(?![${WORD}])`, 'gu');
// Private-use sentinels cannot collide with ordinary assistant text; the opener
// grows until it is absent from the source.
const PLACEHOLDER_OPEN = '\uE000';
const PLACEHOLDER_CLOSE = '\uE001';
const CLOSEABLE_TAGS = new Set(['b', 'i', 's', 'code', 'pre', 'a']);
function escapeHtml(text) {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
function escapeAttribute(text) {
    return escapeHtml(text).replaceAll('"', '&quot;');
}
/** Find the closing parenthesis of a `(url)` span, allowing balanced parens. */
function findUrlEnd(text, start) {
    let depth = 0;
    for (let cursor = start; cursor < text.length; cursor += 1) {
        const char = text[cursor];
        if (char === '(')
            depth += 1;
        else if (char === ')') {
            if (depth === 0)
                return cursor;
            depth -= 1;
        }
    }
    return -1;
}
/**
 * Protect whole image spans from the original source, escaping them as literal
 * text before any code or emphasis processing, so markers inside stay literal.
 */
function protectImages(text, protect) {
    let out = '';
    let index = 0;
    while (index < text.length) {
        const start = text.indexOf('![', index);
        if (start === -1) {
            out += text.slice(index);
            break;
        }
        const close = text.indexOf(']', start + 2);
        if (close === -1 || text[close + 1] !== '(') {
            out += text.slice(index, start + 2);
            index = start + 2;
            continue;
        }
        const end = findUrlEnd(text, close + 2);
        if (end === -1) {
            out += text.slice(index, start + 2);
            index = start + 2;
            continue;
        }
        out += text.slice(index, start);
        out += protect(escapeHtml(text.slice(start, end + 1)));
        index = end + 1;
    }
    return out;
}
/**
 * Protect HTTP(S) `[label](url)` links. The latest unmatched opener owns the
 * label, so an earlier stray `[` stays literal and the valid inner link wins.
 * A code label becomes plain anchor text (Telegram forbids nesting entities in
 * a link).
 */
function protectLinks(text, protect, resolve) {
    let out = '';
    let literalStart = 0;
    let index = 0;
    let opener = -1;
    while (index < text.length) {
        const char = text[index];
        if (char === '[')
            opener = index;
        if (char === ']' && text[index + 1] === '(' && opener >= 0) {
            const end = findUrlEnd(text, index + 2);
            if (end !== -1) {
                const label = text.slice(opener + 1, index);
                const url = text.slice(index + 2, end);
                if (label !== '' && /^https?:\/\//i.test(url)) {
                    out += text.slice(literalStart, opener);
                    const labelText = stripTelegramHtml(resolve(escapeHtml(label)));
                    out += protect(`<a href="${escapeAttribute(url)}">${escapeHtml(labelText)}</a>`);
                    literalStart = end + 1;
                    index = end + 1;
                    opener = -1;
                    continue;
                }
            }
        }
        index += 1;
    }
    out += text.slice(literalStart);
    return out;
}
/** Convert the supported Markdown subset to Telegram HTML. */
export function formatTelegramHtml(text) {
    let placeholderOpen = PLACEHOLDER_OPEN;
    while (text.includes(placeholderOpen))
        placeholderOpen += PLACEHOLDER_OPEN;
    const placeholder = new RegExp(`${placeholderOpen}(\\d+)${PLACEHOLDER_CLOSE}`, 'gu');
    const protectedParts = [];
    const protect = (html) => {
        protectedParts.push(html);
        return `${placeholderOpen}${String(protectedParts.length - 1)}${PLACEHOLDER_CLOSE}`;
    };
    const resolve = (html) => html.replace(placeholder, (_match, index) => protectedParts[Number(index)] ?? '');
    let rendered = text.replace(FENCE, (_match, body) => protect(`<pre>${escapeHtml(body)}</pre>`));
    rendered = protectImages(rendered, protect);
    rendered = rendered.replace(INLINE_CODE, (_match, body) => protect(`<code>${escapeHtml(body)}</code>`));
    rendered = protectLinks(rendered, protect, resolve);
    rendered = escapeHtml(rendered)
        .replace(BOLD_STAR, '<b>$1</b>')
        .replace(BOLD_UNDER, '<b>$1</b>')
        .replace(STRIKE, '<s>$1</s>')
        .replace(ITALIC_STAR, '<i>$1</i>')
        .replace(ITALIC_UNDER, '<i>$2</i>');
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
