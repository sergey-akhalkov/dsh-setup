/**
 * Render assistant Markdown as the small HTML subset Telegram accepts. Plain
 * text is escaped; only complete, word-bounded markers become entities, and an
 * unsupported construct stays literal.
 */
const INLINE_CODE = /`([^`\n]+)`/g;
// Private-use sentinels cannot collide with ordinary assistant text; the opener
// grows until it is absent from the source.
const PLACEHOLDER_OPEN = '\uE000';
const PLACEHOLDER_CLOSE = '\uE001';
const CLOSEABLE_TAGS = new Set(['b', 'i', 's', 'code', 'pre', 'a', 'blockquote']);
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
/** Find the closing delimiter of one triple-backtick fence, or -1. */
function findFenceEnd(text, start) {
    return text.indexOf('```', start + 3);
}
/**
 * An ATX heading that starts at a line's first character: one to six `#`s
 * followed by a space, tab, or the line end. The optional closing hash run is
 * removed; an empty heading stays literal so it cannot become an empty message.
 */
function headingAt(text, index) {
    if (index !== 0 && text[index - 1] !== '\n')
        return undefined;
    let width = 0;
    while (width < 7 && text[index + width] === '#')
        width += 1;
    if (width === 0 || width > 6)
        return undefined;
    const after = text[index + width];
    if (after !== undefined && after !== ' ' && after !== '\t' && after !== '\n')
        return undefined;
    const newline = text.indexOf('\n', index);
    const end = newline === -1 ? text.length : newline;
    const content = text
        .slice(index + width, end)
        .replace(/^[ \t]+/u, '')
        .replace(/[ \t]+#+[ \t]*$/u, '')
        .replace(/[ \t]+$/u, '');
    if (content === '')
        return undefined;
    return { content, end };
}
/** A link label: inline code shows its body; every other marker stays literal. */
function linkLabel(label) {
    return label.replace(INLINE_CODE, (_match, body) => body);
}
/**
 * Protect code fences, inline code, whole images, and HTTP(S) links in source
 * order. The span that starts first owns its content, so a fence inside an
 * image description and an image inside a code span stay literal. A link
 * destination is parsed from its source text and escaped once as an attribute;
 * inline formatting applies to its label only. The latest unmatched `[` owns a
 * link label, and a bracket that closes without a destination spends it.
 */
function protectSpans(text, protect, headings = true) {
    const out = [];
    // The latest unmatched `[` and the output length before it.
    let opener;
    let index = 0;
    while (index < text.length) {
        if (headings && text[index] === '#') {
            const heading = headingAt(text, index);
            if (heading !== undefined) {
                // Emphasis resolves inside the heading line before the bold wrapper, so
                // an unmatched marker cannot pair with a later line and cross the tags;
                // the plain text is escaped here because the whole heading becomes one
                // protected part and never reaches the outer escape pass.
                const inner = protectSpans(heading.content, protect, false);
                out.push(protect(`<b>${formatEmphasis(escapeHtml(inner))}</b>`));
                index = heading.end;
                continue;
            }
        }
        if (text.startsWith('```', index)) {
            const close = findFenceEnd(text, index);
            if (close !== -1) {
                // An opener's info string ends at the first newline before the closer.
                const newline = text.indexOf('\n', index + 3);
                const bodyStart = newline !== -1 && newline < close ? newline + 1 : index + 3;
                out.push(protect(`<pre>${escapeHtml(text.slice(bodyStart, close))}</pre>`));
                index = close + 3;
                continue;
            }
            out.push('```');
            index += 3;
            continue;
        }
        if (text[index] === '`') {
            const close = text.indexOf('`', index + 1);
            const body = close === -1 ? '' : text.slice(index + 1, close);
            if (close !== -1 && body !== '' && !body.includes('\n')) {
                out.push(protect(`<code>${escapeHtml(body)}</code>`));
                index = close + 1;
                continue;
            }
            out.push('`');
            index += 1;
            continue;
        }
        if (text[index] === '!' && text[index + 1] === '[') {
            const close = findImageEnd(text, index + 2);
            if (close !== -1 && text[close + 1] === '(') {
                const end = findUrlEnd(text, close + 2);
                if (end !== -1) {
                    out.push(protect(escapeHtml(text.slice(index, end + 1))));
                    index = end + 1;
                    continue;
                }
            }
            out.push('!');
            index += 1;
            continue;
        }
        if (text[index] === '[') {
            opener = { piece: out.length, index };
            out.push('[');
            index += 1;
            continue;
        }
        if (text[index] === ']' && opener !== undefined) {
            const label = text.slice(opener.index + 1, index);
            if (text[index + 1] === '(') {
                const end = findUrlEnd(text, index + 2);
                if (end !== -1) {
                    const url = text.slice(index + 2, end);
                    if (label !== '' && isHttpUrl(url)) {
                        // Discard the collected label pieces; the anchor is one span.
                        out.length = opener.piece;
                        out.push(protect(`<a href="${escapeAttribute(url)}">${escapeHtml(linkLabel(label))}</a>`));
                        index = end + 1;
                        opener = undefined;
                        continue;
                    }
                    // A complete link with a rejected destination stays literal as one span,
                    // so emphasis cannot rewrite its path.
                    out.length = opener.piece;
                    out.push(protect(escapeHtml(text.slice(opener.index, end + 1))));
                    index = end + 1;
                    opener = undefined;
                    continue;
                }
            }
            // This bracket closed without a destination: its opener is spent.
            opener = undefined;
            out.push(']');
            index += 1;
            continue;
        }
        out.push(text[index] ?? '');
        index += 1;
    }
    return out.join('');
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
        return width === 2 ? { marker: '~~', width: 2 } : { width };
    if (width === 1)
        return { marker: char, width: 1 };
    if (width === 2)
        return { marker: char + char, width: 2 };
    // A longer run stays literal; the caller consumes the whole run as one token.
    return { width };
}
/** The complete code point before an index, so surrogate pairs stay whole. */
function codePointBefore(text, index) {
    if (index <= 0)
        return '';
    const low = text.charCodeAt(index - 1);
    if (low >= 0xdc00 && low <= 0xdfff && index >= 2) {
        const high = text.charCodeAt(index - 2);
        if (high >= 0xd800 && high <= 0xdbff)
            return text.slice(index - 2, index);
    }
    return text[index - 1] ?? '';
}
/** The complete code point at an index, so surrogate pairs stay whole. */
function codePointAt(text, index) {
    if (index >= text.length)
        return '';
    const code = text.codePointAt(index);
    return code === undefined ? '' : String.fromCodePoint(code);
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
        if (marker === undefined) {
            out.push(text.slice(index, index + width));
            index += width;
            continue;
        }
        const same = marker[0];
        const before = codePointBefore(text, index);
        const after = codePointAt(text, index + width);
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
    let rendered = protectSpans(text, protect);
    rendered = formatEmphasis(escapeHtml(rendered));
    return resolve(rendered);
}
/**
 * Render one owner prompt as one Telegram HTML quote. The owner text is
 * escaped first, so its Markdown and literal HTML stay literal; newlines stay.
 */
export function formatOwnerQuote(text) {
    return `<blockquote>You: ${escapeHtml(text)}</blockquote>`;
}
/** Telegram's per-message visible-text limit, in UTF-16 code units. */
export const TELEGRAM_TEXT_LIMIT = 4096;
/**
 * Trim rendered HTML to a visible-character and UTF-16 budget, keeping tags and
 * entities whole, closing any tag open at the cut, and preserving surrogate
 * pairs. The marker is appended after the closed tags and counts as well.
 */
export function trimFormattedHtml(html, maxChars, marker) {
    if (maxChars <= 0)
        return '';
    const visibleText = stripTelegramHtml(html);
    if ([...visibleText].length <= maxChars && visibleText.length <= TELEGRAM_TEXT_LIMIT)
        return html;
    const room = Math.max(0, maxChars - [...marker].length);
    const roomUnits = Math.max(0, TELEGRAM_TEXT_LIMIT - marker.length);
    const openTags = [];
    let out = '';
    let visible = 0;
    let units = 0;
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
                if (visible >= room || units + 1 > roomUnits)
                    break;
                out += html.slice(index, semi + 1);
                visible += 1;
                units += 1;
                index = semi + 1;
                continue;
            }
        }
        const code = html.codePointAt(index);
        if (code === undefined)
            break;
        const width = code > 0xffff ? 2 : 1;
        if (visible >= room || units + width > roomUnits)
            break;
        out += html.slice(index, index + width);
        visible += 1;
        units += width;
        index += width;
    }
    for (const name of openTags.reverse())
        out += `</${name}>`;
    return `${out}${marker}`;
}
/** The visible text of one token: a tag is empty, an entity decodes, everything else stays. */
function tokenVisibleText(text) {
    return text.startsWith('&') ? stripTelegramHtml(text) : text;
}
/** Whether a token range carries any non-whitespace visible text. */
function hasVisibleText(tokens, start, end) {
    for (let index = start; index < end; index += 1) {
        const token = tokens[index];
        if (token === undefined || token.visible === 0)
            continue;
        if (!/^\s*$/u.test(tokenVisibleText(token.text)))
            return true;
    }
    return false;
}
/** Tokenize rendered HTML without splitting a tag, an entity, or a surrogate pair. */
function tokenizeHtml(html) {
    const tokens = [];
    let index = 0;
    while (index < html.length) {
        const char = html[index];
        if (char === '<') {
            const end = html.indexOf('>', index);
            if (end !== -1) {
                tokens.push({ text: html.slice(index, end + 1), visible: 0, units: 0, newline: false });
                index = end + 1;
                continue;
            }
        }
        if (char === '&') {
            const end = html.indexOf(';', index);
            if (end !== -1 && end - index <= 10) {
                const text = html.slice(index, end + 1);
                tokens.push({
                    text,
                    visible: 1,
                    units: tokenVisibleText(text).length,
                    newline: false,
                });
                index = end + 1;
                continue;
            }
        }
        const code = html.codePointAt(index);
        if (code === undefined)
            break;
        const text = String.fromCodePoint(code);
        tokens.push({ text, visible: 1, units: text.length, newline: text === '\n' });
        index += text.length;
    }
    return tokens;
}
/** Apply one tag token to the open-entity stack. */
function updateOpenTags(stack, token) {
    if (!token.text.startsWith('<'))
        return;
    const name = /^<\/?([a-z]+)/i.exec(token.text)?.[1]?.toLowerCase();
    if (name === undefined || !CLOSEABLE_TAGS.has(name))
        return;
    if (token.text.startsWith('</')) {
        for (let at = stack.length - 1; at >= 0; at -= 1) {
            if (stack[at]?.name === name) {
                stack.splice(at, 1);
                return;
            }
        }
        return;
    }
    if (!token.text.endsWith('/>'))
        stack.push({ name, open: token.text });
}
/** Render one part, reopening the tags carried from the previous part and closing its own. */
function renderHtmlPart(tokens, start, end, openAtStart, openAtEnd) {
    let part = '';
    for (const tag of openAtStart)
        part += tag.open;
    for (let index = start; index < end; index += 1)
        part += tokens[index]?.text ?? '';
    for (let index = openAtEnd.length - 1; index >= 0; index -= 1) {
        part += `</${openAtEnd[index]?.name ?? ''}>`;
    }
    return part;
}
/**
 * Split rendered HTML into ordered messages within a visible-character budget.
 * A paragraph boundary wins, then a line boundary, then a hard split inside a
 * long line; open tags close at the cut and reopen on the next part, and a tag,
 * entity, or surrogate pair is never cut. N parts are N outbox sends.
 */
export function splitFormattedHtml(html, maxChars) {
    if (maxChars <= 0)
        return [];
    // The configured budget counts Unicode code points; 4096 UTF-16 units stays a
    // separate transport ceiling on every rendered part.
    const budget = maxChars;
    const tokens = tokenizeHtml(html);
    let total = 0;
    let totalUnits = 0;
    for (const token of tokens) {
        total += token.visible;
        totalUnits += token.units;
    }
    // The budget counts visible code points; tags and entity spelling consume
    // neither that budget nor the separate visible UTF-16 transport ceiling.
    if (total <= budget && totalUnits <= TELEGRAM_TEXT_LIMIT) {
        return hasVisibleText(tokens, 0, tokens.length) ? [html] : [];
    }
    const parts = [];
    let start = 0;
    let openAtStart = [];
    while (start < tokens.length) {
        let visible = 0;
        let units = 0;
        let index = start;
        let fitEnd = start;
        let fitOpen = [...openAtStart];
        const open = [...openAtStart];
        let paragraph;
        let line;
        while (index < tokens.length) {
            const token = tokens[index];
            if (token === undefined)
                break;
            // Always consume the first token, even when it alone exceeds a tiny budget.
            if (visible > 0 &&
                token.visible > 0 &&
                (visible + token.visible > budget || units + token.units > TELEGRAM_TEXT_LIMIT)) {
                break;
            }
            visible += token.visible;
            units += token.units;
            updateOpenTags(open, token);
            index += 1;
            fitEnd = index;
            fitOpen = [...open];
            if (token.newline) {
                const candidate = { end: index, open: [...open] };
                if (tokens[index - 2]?.newline === true)
                    paragraph = candidate;
                else
                    line = candidate;
            }
        }
        const chosen = paragraph ?? line;
        const end = chosen?.end ?? fitEnd;
        if (end <= start)
            break;
        // A part holding only whitespace (even inside an entity) is a separator, not
        // a message: skip it without a send and carry its open tags into the next part.
        if (hasVisibleText(tokens, start, end)) {
            parts.push(renderHtmlPart(tokens, start, end, openAtStart, chosen?.open ?? fitOpen));
        }
        start = end;
        openAtStart = [...(chosen?.open ?? fitOpen)];
    }
    return parts;
}
/**
 * Split plain text into ordered messages within a visible-character budget, at
 * paragraph then line boundaries, with a hard split inside a long line. Unicode
 * code points stay whole; N parts are N outbox sends.
 */
export function splitPlainText(text, maxChars) {
    if (maxChars <= 0)
        return [];
    // The configured budget counts code points; 4096 UTF-16 units is the separate
    // transport ceiling on each part.
    const budget = maxChars;
    if ([...text].length <= budget && text.length <= TELEGRAM_TEXT_LIMIT)
        return [text];
    const parts = [];
    let start = 0;
    while (start < text.length) {
        let index = start;
        let width = 0;
        let units = 0;
        let paragraph = -1;
        let line = -1;
        while (index < text.length) {
            const code = text.codePointAt(index);
            if (code === undefined)
                break;
            const char = String.fromCodePoint(code);
            // Always consume the first code point, even when it alone exceeds a tiny budget.
            if (width > 0 && (width + 1 > budget || units + char.length > TELEGRAM_TEXT_LIMIT))
                break;
            width += 1;
            units += char.length;
            index += char.length;
            if (char === '\n') {
                line = index;
                if (index - 2 >= start && text.charCodeAt(index - 2) === 10)
                    paragraph = index;
            }
        }
        const cut = paragraph > start ? paragraph : line > start ? line : Math.max(index, start + 1);
        const part = text.slice(start, cut);
        // A part holding only whitespace is a separator, not a message: skip it
        // without a send.
        if (part.trim() !== '')
            parts.push(part);
        start = cut;
    }
    return parts;
}
/** Remove Telegram's supported entities, restoring the visible plain text. */
export function stripTelegramHtml(html) {
    return html
        .replace(/<\/?(?:b|i|s|code|pre|a|blockquote)(?:\s[^>]*)?>/gi, '')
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
