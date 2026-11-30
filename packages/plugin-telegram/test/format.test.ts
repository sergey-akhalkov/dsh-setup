import { describe, expect, it } from 'vitest'
import { formatTelegramHtml, stripTelegramHtml, trimFormattedHtml } from '../src/host/format.js'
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
