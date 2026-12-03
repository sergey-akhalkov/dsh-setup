import { describe, expect, it } from 'vitest'
import {
  formatOwnerQuote,
  formatTelegramHtml,
  splitFormattedHtml,
  splitPlainText,
  stripTelegramHtml,
  trimFormattedHtml,
} from '../src/host/format.js'
import { TRIM_MARKER, trimText } from '../src/host/outbox.js'

describe('Telegram assistant formatting', () => {
  it('converts bold, inline code, fences, italic, strike, and http links', () => {
    expect(formatTelegramHtml('**bold** and `code` and *soft* and ~~gone~~')).toBe(
      '<b>bold</b> and <code>code</code> and <i>soft</i> and <s>gone</s>',
    )
    expect(formatTelegramHtml('```\nconst x = 1 < 2\n```')).toBe('<pre>const x = 1 &lt; 2\n</pre>')
    expect(formatTelegramHtml('[docs](https://example.com/a?b=1&c=2)')).toBe(
      '<a href="https://example.com/a?b=1&amp;c=2">docs</a>',
    )
    expect(formatTelegramHtml('[bad](javascript:alert(1))')).toBe('[bad](javascript:alert(1))')
  })

  it('renders ATX headings bold and keeps the line structure', () => {
    expect(formatTelegramHtml('# One\n## Two\n### Three')).toBe(
      '<b>One</b>\n<b>Two</b>\n<b>Three</b>',
    )
    expect(formatTelegramHtml('## Title ##')).toBe('<b>Title</b>')
  })

  it('keeps hashtags and headings inside protected spans literal', () => {
    expect(formatTelegramHtml('#hashtag stays')).toBe('#hashtag stays')
    expect(formatTelegramHtml('```\n# not a heading\n```')).toBe('<pre># not a heading\n</pre>')
    expect(formatTelegramHtml('`# not a heading`')).toBe('<code># not a heading</code>')
    expect(formatTelegramHtml('![# alt](https://example.com/i.png)')).toBe(
      '![# alt](https://example.com/i.png)',
    )
  })

  it('formats inline emphasis and links inside a heading', () => {
    expect(formatTelegramHtml('## *soft* [docs](https://example.com)')).toBe(
      '<b><i>soft</i> <a href="https://example.com">docs</a></b>',
    )
  })

  it('escapes literal HTML and ampersands instead of parsing them', () => {
    expect(formatTelegramHtml('<b>literal</b> & text')).toBe(
      '&lt;b&gt;literal&lt;/b&gt; &amp; text',
    )
    expect(formatTelegramHtml('`<b>`')).toBe('<code>&lt;b&gt;</code>')
  })

  it('keeps the visible text within the cap after formatting', () => {
    const source = trimText('**bold** '.repeat(30), 60)
    const html = formatTelegramHtml(source)
    expect(source).toContain(TRIM_MARKER)
    expect(stripTelegramHtml(html).length).toBeLessThanOrEqual(60)
  })

  it('requires matched, word-bounded emphasis delimiters', () => {
    expect(formatTelegramHtml('MAX_TEXT_CHARS')).toBe('MAX_TEXT_CHARS')
    expect(formatTelegramHtml('snake_case_name')).toBe('snake_case_name')
    expect(formatTelegramHtml('**alpha__')).toBe('**alpha__')
    expect(formatTelegramHtml('__alpha**')).toBe('__alpha**')
    expect(formatTelegramHtml('**bold** and __also__ and *soft* and _also_')).toBe(
      '<b>bold</b> and <b>also</b> and <i>soft</i> and <i>also</i>',
    )
  })

  it('keeps image syntax literal and renders a code-labeled link', () => {
    expect(formatTelegramHtml('![alt](https://example.com/i.png)')).toBe(
      '![alt](https://example.com/i.png)',
    )
    expect(formatTelegramHtml('[`code`](https://example.com)')).toBe(
      '<a href="https://example.com">code</a>',
    )
  })

  it('supports balanced parentheses in link URLs', () => {
    expect(formatTelegramHtml('[wiki](https://en.wikipedia.org/wiki/Foo_(bar))')).toBe(
      '<a href="https://en.wikipedia.org/wiki/Foo_(bar)">wiki</a>',
    )
  })

  it('trims rendered text without splitting tags or entities', () => {
    expect(trimFormattedHtml('<b>alpha</b> &amp; beta', 8, '…')).toBe('<b>alpha</b> &amp;…')
    expect(trimFormattedHtml('<i>abcdefgh</i>', 5, '…')).toBe('<i>abcd</i>…')
    expect(trimFormattedHtml('<b>alpha</b>', 10, '…')).toBe('<b>alpha</b>')
  })

  it('splits rendered HTML at a paragraph boundary within the cap', () => {
    const html = `${'a'.repeat(40)}\n\n${'b'.repeat(40)}`
    const parts = splitFormattedHtml(html, 50)
    expect(parts[0]).toBe(`${'a'.repeat(40)}\n\n`)
    expect(parts.slice(1).join('')).toBe('b'.repeat(40))
  })

  it('hard-splits an unbreakable line and closes and reopens open tags', () => {
    expect(splitFormattedHtml('x'.repeat(25), 10)).toEqual([
      'x'.repeat(10),
      'x'.repeat(10),
      'x'.repeat(5),
    ])
    expect(splitFormattedHtml('<b>abcdefghij</b>', 4)).toEqual([
      '<b>abcd</b>',
      '<b>efgh</b>',
      '<b>ij</b>',
    ])
    expect(splitFormattedHtml('&amp;'.repeat(3), 2)).toEqual(['&amp;&amp;', '&amp;'])
    expect(splitFormattedHtml('<a href="https://example.com">abcdef</a>', 3)).toEqual([
      '<a href="https://example.com">abc</a>',
      '<a href="https://example.com">def</a>',
    ])
  })

  it('counts UTF-16 units against the Telegram limit without cutting a pair', () => {
    const emoji = '😀'
    const parts = splitFormattedHtml(emoji.repeat(2049), 4096)
    expect(parts.map((part) => part.length)).toEqual([4096, 2])
    expect(parts.join('')).toBe(emoji.repeat(2049))
  })

  it('never issues a whitespace-only part at a boundary', () => {
    // A blank-line run longer than the budget after a full part would otherwise
    // become its own whitespace-only message.
    const plain = `${'a'.repeat(40)}\n\n${' '.repeat(45)}${'b'.repeat(40)}`
    const parts = splitPlainText(plain, 50)
    expect(parts.filter((part) => part.trim() === '')).toEqual([])
    expect(parts.join('').replace(/\s/g, '')).toBe('a'.repeat(40) + 'b'.repeat(40))
    const html = `<b>${'a'.repeat(40)}</b>\n\n${' '.repeat(45)}<b>${'b'.repeat(40)}</b>`
    const formatted = splitFormattedHtml(html, 50)
    expect(formatted.filter((part) => stripTelegramHtml(part).trim() === '')).toEqual([])
    expect(formatted.map((part) => stripTelegramHtml(part).replace(/\s/g, '')).join('')).toBe(
      'a'.repeat(40) + 'b'.repeat(40),
    )
  })

  it('skips a whitespace-only inline-code part in the fast path and a split', () => {
    expect(splitFormattedHtml('<code>   </code>', 50)).toEqual([])
    const html = `<b>${'a'.repeat(40)}</b>\n\n<code>${' '.repeat(45)}</code>\n\n<b>${'b'.repeat(40)}</b>`
    const parts = splitFormattedHtml(html, 50)
    expect(parts.filter((part) => stripTelegramHtml(part).trim() === '')).toEqual([])
    expect(parts.map((part) => stripTelegramHtml(part).replace(/\s/g, '')).join('')).toBe(
      'a'.repeat(40) + 'b'.repeat(40),
    )
  })

  it('counts tags zero and escaped entities by their decoded UTF-16 width', () => {
    const escaped = '&amp;'.repeat(4096)
    expect(splitFormattedHtml(escaped, 4096)).toEqual([escaped])
    const tagged = `<b>${escaped}</b>`
    expect(splitFormattedHtml(tagged, 4096)).toEqual([tagged])
    const over = splitFormattedHtml(`<b>${'&amp;'.repeat(4097)}</b>`, 4095)
    expect(over).toHaveLength(2)
    expect(stripTelegramHtml(over[0] ?? '')).toBe('&'.repeat(4095))
    expect(stripTelegramHtml(over[1] ?? '')).toBe('&&')
  })

  it('measures the configured budget in code points with a separate UTF-16 ceiling', () => {
    expect(splitPlainText('😀😀', 1)).toEqual(['😀', '😀'])
    expect(splitPlainText('😀😀😀', 2)).toEqual(['😀😀', '😀'])
    expect(splitPlainText('😀'.repeat(2049), 4096).map((part) => part.length)).toEqual([4096, 2])
    expect(splitFormattedHtml('😀'.repeat(2049), 4096).map((part) => part.length)).toEqual([
      4096, 2,
    ])
  })

  it('resolves heading emphasis before wrapping it in bold', () => {
    expect(formatTelegramHtml('# **alpha')).toBe('<b>**alpha</b>')
    expect(formatTelegramHtml('# **alpha\nbeta**')).toBe('<b>**alpha</b>\nbeta**')
    expect(formatTelegramHtml('# **alpha**')).toBe('<b><b>alpha</b></b>')
    // Literal HTML and ampersands in a heading are escaped, like any plain text.
    expect(formatTelegramHtml('# <i>label</i> & **x**')).toBe(
      '<b>&lt;i&gt;label&lt;/i&gt; &amp; <b>x</b></b>',
    )
  })

  it('leaves text within the cap untouched and splits plain text at boundaries', () => {
    const html = '<b>alpha</b> &amp; beta'
    expect(splitFormattedHtml(html, 50)).toEqual([html])
    expect(splitPlainText('short text', 50)).toEqual(['short text'])
    expect(splitPlainText(`${'a'.repeat(40)}\n\n${'b'.repeat(40)}`, 50)).toEqual([
      `${'a'.repeat(40)}\n\n`,
      'b'.repeat(40),
    ])
    expect(splitPlainText(`${'a'.repeat(15)}\n${'b'.repeat(15)}`, 20)).toEqual([
      `${'a'.repeat(15)}\n`,
      'b'.repeat(15),
    ])
    expect(splitPlainText('x'.repeat(25), 10)).toEqual([
      'x'.repeat(10),
      'x'.repeat(10),
      'x'.repeat(5),
    ])
  })

  it('rejects unequal delimiter runs', () => {
    expect(formatTelegramHtml('**alpha*')).toBe('**alpha*')
    expect(formatTelegramHtml('*alpha**')).toBe('*alpha**')
    expect(formatTelegramHtml('__alpha_')).toBe('__alpha_')
  })

  it('keeps Unicode intraword underscores literal', () => {
    expect(formatTelegramHtml('слово_раз_два')).toBe('слово_раз_два')
    expect(formatTelegramHtml('_акцент_')).toBe('<i>акцент</i>')
  })

  it('preserves whole image spans with markers in alt text and URL', () => {
    expect(formatTelegramHtml('![a *b* c](https://example.com/_x_/y.png)')).toBe(
      '![a *b* c](https://example.com/_x_/y.png)',
    )
  })

  it('keeps crossed emphasis from producing crossed entities', () => {
    expect(formatTelegramHtml('**one _two** three_')).toBe('**one <i>two** three</i>')
    expect(formatTelegramHtml('**valid _nested_ text**')).toBe('<b>valid <i>nested</i> text</b>')
  })

  it('nests emphasis in both orders', () => {
    expect(formatTelegramHtml('*outer **bold** tail*')).toBe('<i>outer <b>bold</b> tail</i>')
    expect(formatTelegramHtml('**outer *italic* tail**')).toBe('<b>outer <i>italic</i> tail</b>')
  })

  it('keeps inline code containing image syntax literal', () => {
    expect(formatTelegramHtml('`![x](https://example.com/i.png)`')).toBe(
      '<code>![x](https://example.com/i.png)</code>',
    )
  })

  it('preserves an image span with balanced brackets in its alt', () => {
    expect(formatTelegramHtml('![a [b] c](https://example.com/x_y.png)')).toBe(
      '![a [b] c](https://example.com/x_y.png)',
    )
  })

  it('keeps a malformed link literal and validates the destination', () => {
    expect(formatTelegramHtml('[label](https://exa mple)')).toBe('[label](https://exa mple)')
    expect(formatTelegramHtml('[label](javascript:alert(1))')).toBe('[label](javascript:alert(1))')
    // A rejected complete link stays literal, including underscores in its path.
    expect(formatTelegramHtml('[report](file:///tmp/_draft_/notes.txt)')).toBe(
      '[report](file:///tmp/_draft_/notes.txt)',
    )
  })

  it('spends an opener whose bracket closes without a destination', () => {
    const text = '[done] text](https://example.com)'
    expect(formatTelegramHtml(text)).toBe(text)
    expect(formatTelegramHtml(`${text} [ok](https://example.com)`)).toBe(
      `${text} <a href="https://example.com">ok</a>`,
    )
  })

  it('parses a link destination from its source text and formats the label only', () => {
    expect(formatTelegramHtml('[docs](https://example.com/`file`)')).toBe(
      '<a href="https://example.com/`file`">docs</a>',
    )
    expect(formatTelegramHtml('[`code`](https://example.com/**file**)')).toBe(
      '<a href="https://example.com/**file**">code</a>',
    )
  })

  it('pairs consecutive single-line fences in source order', () => {
    expect(formatTelegramHtml('```a```\n```b```')).toBe('<pre>a</pre>\n<pre>b</pre>')
  })

  it('keeps a fenced span inside an image description literal', () => {
    const image = '![pre ```foo``` text](https://example.com/i.png)'
    expect(formatTelegramHtml(image)).toBe(image)
  })

  it('keeps supplementary Unicode identifiers whole at emphasis boundaries', () => {
    expect(formatTelegramHtml('\u{1d465}_value_\u{1d466}')).toBe('\u{1d465}_value_\u{1d466}')
  })

  it('consumes one unsupported delimiter run without rescanning its suffix', () => {
    const run = '*'.repeat(200_000)
    expect(formatTelegramHtml(`${run} text`)).toBe(`${run} text`)
  }, 10_000)

  it('keeps a single-line fence body', () => {
    expect(formatTelegramHtml('```code```')).toBe('<pre>code</pre>')
  })

  it('lets the valid inner link win after a stray opener', () => {
    expect(formatTelegramHtml('Type [ then open [docs](https://example.com)')).toBe(
      'Type [ then open <a href="https://example.com">docs</a>',
    )
  })

  it('does not collide with private-use text in the source', () => {
    expect(formatTelegramHtml('\uE0000\uE001 **bold**')).toBe('\uE0000\uE001 <b>bold</b>')
  })
})

describe('owner quote formatting', () => {
  it('escapes the owner text and keeps its Markdown, HTML, and newlines literal', () => {
    expect(formatOwnerQuote('<b>literal</b> & **bold**\n  _soft_')).toBe(
      '<blockquote>You: &lt;b&gt;literal&lt;/b&gt; &amp; **bold**\n  _soft_</blockquote>',
    )
    expect(stripTelegramHtml(formatOwnerQuote('<b>literal</b> & **bold**'))).toBe(
      'You: <b>literal</b> & **bold**',
    )
  })

  it('trims a quote to the visible cap and always closes the blockquote', () => {
    const trimmed = trimFormattedHtml(formatOwnerQuote('x'.repeat(50)), 20, '…')
    expect(trimmed.startsWith('<blockquote>You: ')).toBe(true)
    expect(trimmed.endsWith('</blockquote>…')).toBe(true)
    expect([...stripTelegramHtml(trimmed)].length).toBe(20)
    expect(trimmed.match(/<blockquote>/gu)).toHaveLength(1)
    expect(trimmed.match(/<\/blockquote>/gu)).toHaveLength(1)
  })
})
