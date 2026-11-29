import { describe, expect, it } from 'vitest'
import { formatTelegramHtml, stripTelegramHtml } from '../src/host/format.js'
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
})
