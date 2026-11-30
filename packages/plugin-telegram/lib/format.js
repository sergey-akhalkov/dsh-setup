/**
 * Render assistant Markdown as the small HTML subset Telegram accepts. Plain
 * text is escaped; only complete, word-bounded markers become entities, and an
 * unsupported construct stays literal.
 */
const FENCE = /```[^\n`]*\n([\s\S]*?)```/g;
const FENCE_INLINE = /```([\s\S]*?)```/g;
const INLINE_CODE = /`([^`\n]+)`/g;
// Private-use sentinels cannot collide with ordinary assistant text; the opener
// grows until it is absent from the source.
const PLACEHOLDER_OPEN = '\uE000';
const PLACEHOLDER_CLOSE = '\uE001';
const CLOSEABLE_TAGS = new Set(['b', 'i', 's', 'code', 'pre', 'a']);
const WORD_CHAR = /[\p{L}\p{M}\p{N}_]/u;
const SPACE = /\s/u;
function escapeHtml(text) {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
function escapeAttribute(text) {
    return escapeHtml(text).replaceAll('"', '&quot;');
}
function isWordChar(char) {
    return char !== undefined && WORD_CHAR.test(char);
}
/** Validate a full HTTP(S) destination. */
function isHttpUrl(url) {
    if (!/^https?:\/\/[^\s]+$/iu.test(url))
        return false;
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    }
    catch {
        return false;
    }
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
/** Find the `]` matching an image's `[`, allowing balanced brackets in the alt. */
function findImageEnd(text, start) {
    let depth = 0;
    for (let cursor = start; cursor < text.length; cursor += 1) {
        const char = text[cursor];
        if (char === '[')
            depth += 1;
        else if (char === ']') {
            if (depth === 0)
                return cursor;
            depth -= 1;
        }
        else if (char === '\n')
            return -1;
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
        const close = findImageEnd(text, start + 2);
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
                if (label !== '' && isHttpUrl(url)) {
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
/** One emphasis marker candidate at a position, with its exact run width. */
function markerAt(text, index) {
    const char = text[index];
    if (char !== '*' && char !== '_' && char !== '~')
        return undefined;
    let width = 1;
    while (text[index + width] === char)
        width += 1;
    if (char === '~')
        return width === 2 ? { marker: '~~', width: 2 } : undefined;
    if (width === 1)
        return { marker: char, width: 1 };
    if (width === 2)
        return { marker: char + char, width: 2 };
    // A longer run stays literal; advance one character so the next attempt starts
    // on the remaining run.
    return undefined;
}
/**
 * Convert emphasis to entities with one stack so nested pairs work in both
 * orders and a closer never crosses an inner span. An opener that never closes
 * is rolled back to its literal marker, keeping unmatched runs literal.
 */
function formatEmphasis(text) {
    const stack = [];
    const out = [];
    let index = 0;
    while (index < text.length) {
        const candidate = markerAt(text, index);
        if (candidate === undefined) {
            out.push(text[index] ?? '');
            index += 1;
            continue;
        }
        const { marker, width } = candidate;
        const same = marker[0];
        const before = index > 0 ? text.charAt(index - 1) : '';
        const after = text.charAt(index + width);
        const closeable = before !== '' && !SPACE.test(before) && before !== same && after !== same;
        const openable = (before === '' || (!isWordChar(before) && before !== same)) &&
            after !== '' &&
            !SPACE.test(after) &&
            after !== same;
        const top = stack[stack.length - 1];
        if (top !== undefined && top.marker === marker && closeable && !isWordChar(after)) {
            out.push(`</${top.tag}>`);
            stack.pop();
            index += width;
            continue;
        }
        if (openable) {
            const tag = marker === '~~' ? 's' : width === 2 ? 'b' : 'i';
            const token = out.length;
            out.push(`<${tag}>`);
            stack.push({ marker, tag, token });
            index += width;
            continue;
        }
        out.push(text[index] ?? '');
        index += 1;
    }
    // Unclosed openers revert to their literal marker; closed pairs stay entities.
    for (const entry of stack)
        out[entry.token] = entry.marker;
    return out.join('');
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
    const resolve = (html) => {
        let current = html;
        // Protected spans may nest (a code span can hold image syntax); resolve the
        // innermost placeholders until none remain.
        for (let depth = 0; depth < 8; depth += 1) {
            let changed = false;
            current = current.replace(placeholder, (_match, index) => {
                changed = true;
                return protectedParts[Number(index)] ?? '';
            });
            if (!changed)
                break;
        }
        return current;
    };
    let rendered = text
        .replace(FENCE, (_match, body) => protect(`<pre>${escapeHtml(body)}</pre>`))
        .replace(FENCE_INLINE, (_match, body) => protect(`<pre>${escapeHtml(body)}</pre>`));
    rendered = protectImages(rendered, protect);
    rendered = rendered.replace(INLINE_CODE, (_match, body) => protect(`<code>${escapeHtml(body)}</code>`));
    rendered = protectLinks(rendered, protect, resolve);
    rendered = formatEmphasis(escapeHtml(rendered));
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
