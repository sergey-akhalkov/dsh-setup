import { describe, expect, it } from 'vitest'
import { stripTelegramHtml, trimFormattedHtml } from '../src/host/format.js'
import { Outbox, PartialSendError, TRIM_MARKER, trimText } from '../src/host/outbox.js'
import { TelegramError } from '../src/host/telegram-client.js'
import { FakeClock, FakeTelegram, networkError, threadMissingError } from './support/fakes.js'

function makeOutbox(
  interval = 0,
  isEnabled?: () => boolean,
  deliveryEpoch?: () => number,
): { outbox: Outbox; telegram: FakeTelegram; clock: FakeClock; warnings: string[] } {
  const clock = new FakeClock()
  const telegram = new FakeTelegram()
  telegram.now = clock.now
  const warnings: string[] = []
  const outbox = new Outbox({
    client: telegram,
    chatId: -100,
    minIntervalMs: interval,
    typingIntervalMs: 5000,
    now: clock.now,
    sleep: clock.sleep,
    onWarning: (message) => warnings.push(message),
    ...(isEnabled === undefined ? {} : { isEnabled }),
    ...(deliveryEpoch === undefined ? {} : { deliveryEpoch }),
  })
  return { outbox, telegram, clock, warnings }
}

describe('outbound queue', () => {
  it('trims oversized text and marks the cut', () => {
    const trimmed = trimText('x'.repeat(200), 50)
    expect([...trimmed].length).toBe(50)
    expect(trimmed.endsWith(TRIM_MARKER)).toBe(true)
    expect(trimText('short', 50)).toBe('short')
  })

  it('spreads a sustained burst across several topics within the group budget', async () => {
    const { outbox, telegram, clock } = makeOutbox(3000)
    for (let index = 0; index < 5; index += 1) {
      void outbox.send(index % 2, `completion ${String(index)}`)
    }
    await outbox.idle()
    expect(telegram.sent).toHaveLength(5)
    const times = telegram.sent.map((message) => message.at)
    for (let index = 1; index < times.length; index += 1) {
      expect((times[index] ?? 0) - (times[index - 1] ?? 0)).toBeGreaterThanOrEqual(3000)
    }
    expect(clock.time).toBeGreaterThanOrEqual(12_000)
  })

  it('honors retry_after before the next send', async () => {
    const { outbox, telegram, clock } = makeOutbox(0)
    telegram.sendErrors.push(new TelegramError('rate-limited', 'rate limited', 7000))
    await outbox.send(1, 'first')
    await outbox.idle()
    expect(telegram.sent).toHaveLength(1)
    expect(clock.time).toBeGreaterThanOrEqual(7000)
  })

  it('cancels a resolved send whose mapping is no longer usable', async () => {
    const { outbox, telegram } = makeOutbox(0)
    await expect(outbox.sendResolved(() => undefined, 'cancelled')).resolves.toBe(0)
    expect(telegram.sent).toEqual([])
  })

  it('cancels a resolved send when its mapping leaves active before a retry', async () => {
    const clock = new FakeClock()
    const telegram = new FakeTelegram()
    telegram.now = clock.now
    let release: (() => void) | undefined
    const outbox = new Outbox({
      client: telegram,
      chatId: -100,
      minIntervalMs: 0,
      now: clock.now,
      sleep: (ms) => {
        clock.time += ms
        return new Promise<void>((resolve) => {
          release = resolve
        })
      },
    })
    let threadId: number | undefined = 10
    telegram.sendErrors.push(new TelegramError('rate-limited', 'limited', 5000))
    const pending = outbox.sendResolved(() => threadId, 'retried then cancelled')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(release).toBeDefined()
    threadId = undefined
    release?.()
    await expect(pending).resolves.toBe(0)
    expect(telegram.sent).toEqual([])
    // The first attempt reached Telegram; the cancelled retry did not.
    expect(telegram.sendAttempts).toBe(1)
  })

  it('coalesces topic-name edits to the latest name and its callback', async () => {
    const { outbox, telegram } = makeOutbox(0)
    let first = 0
    let second = 0
    outbox.editTopicName(10, '⏳ first', { onSuccess: () => (first += 1) })
    outbox.editTopicName(10, '💤 second', { onSuccess: () => (second += 1) })
    await outbox.idle()
    const edits = telegram.topicEdits.filter((edit) => edit.threadId === 10)
    expect(edits).toHaveLength(1)
    expect(edits[0]?.name).toBe('💤 second')
    expect(first).toBe(0)
    expect(second).toBe(1)
  })

  it('releases an edit scheduling slot rejected before it ran', async () => {
    let enabled = true
    const { outbox, telegram } = makeOutbox(0, () => enabled)
    outbox.editTopicName(10, '💤 stale')
    enabled = false
    await new Promise((resolve) => setTimeout(resolve, 0))
    enabled = true
    outbox.editTopicName(10, '💤 recovered')
    await outbox.idle()
    const edits = telegram.topicEdits.filter((edit) => edit.threadId === 10)
    expect(edits.at(-1)?.name).toBe('💤 recovered')
  })

  it('clears a rejected typing job so the next refresh sends', async () => {
    let enabled = true
    const { outbox, telegram, clock } = makeOutbox(0, () => enabled)
    outbox.startTyping(7, 'session-a')
    enabled = false
    await new Promise((resolve) => setTimeout(resolve, 0))
    enabled = true
    clock.time = 6000
    outbox.startTyping(7, 'session-a')
    await outbox.idle()
    expect(telegram.actions).toHaveLength(1)
    outbox.stopAllTyping()
  })

  it('disposes queued sends and retries for the retiring group', async () => {
    const clock = new FakeClock()
    const telegram = new FakeTelegram()
    telegram.now = clock.now
    let releaseSleep: (() => void) | undefined
    const outbox = new Outbox({
      client: telegram,
      chatId: -100,
      minIntervalMs: 3000,
      now: clock.now,
      sleep: (ms) => {
        clock.time += ms
        return new Promise((resolve) => {
          releaseSleep = resolve
        })
      },
    })
    telegram.sendErrors.push(new TelegramError('rate-limited', 'slow down', 3000))
    const pending = outbox.send(7, 'old group')
    await new Promise((resolve) => setTimeout(resolve, 0))
    outbox.dispose()
    releaseSleep?.()
    await expect(pending).rejects.toMatchObject({ code: 'suspended' })
    await expect(outbox.send(7, 'after dispose')).rejects.toMatchObject({ code: 'suspended' })
    await outbox.idle()
    expect(telegram.sendAttempts).toBe(1)
    expect(telegram.sent).toHaveLength(0)
  })

  it('sends assistant HTML and falls back to stripped plain text on a parse error', async () => {
    const { outbox, telegram } = makeOutbox(0)
    await outbox.send(1, '**bold** <b>literal</b>', { format: 'html' })
    const formatted = telegram.sent.at(-1)
    expect(formatted?.parseMode).toBe('HTML')
    expect(formatted?.text).toBe('<b>bold</b> &lt;b&gt;literal&lt;/b&gt;')

    telegram.sendErrors.push(
      new TelegramError('bad-request', "Bad Request: can't parse entities: bad markup"),
    )
    await outbox.send(1, '**bold** <b>literal</b>', { format: 'html' })
    expect(telegram.sent).toHaveLength(2)
    expect(telegram.sent[1]?.parseMode).toBeUndefined()
    expect(telegram.sent[1]?.text).toBe('bold <b>literal</b>')
  })

  it('sends a quoted owner prompt as literal escaped text in one blockquote', async () => {
    const { outbox, telegram } = makeOutbox(0)
    await outbox.send(1, '**bold** <b>literal</b> & x\nnext', { format: 'quote' })
    const quoted = telegram.sent.at(-1)
    expect(quoted?.parseMode).toBe('HTML')
    expect(quoted?.text).toBe(
      '<blockquote>You: **bold** &lt;b&gt;literal&lt;/b&gt; &amp; x\nnext</blockquote>',
    )
  })

  it('falls back once to plain visible quote text on a parse-entities rejection', async () => {
    const { outbox, telegram } = makeOutbox(0)
    telegram.sendErrors.push(
      new TelegramError('bad-request', "Bad Request: can't parse entities: bad markup"),
    )
    await outbox.send(1, '**bold** <b>x</b> & y', { format: 'quote' })
    expect(telegram.sent).toHaveLength(1)
    expect(telegram.sent[0]?.parseMode).toBeUndefined()
    expect(telegram.sent[0]?.text).toBe('You: **bold** <b>x</b> & y')
  })

  it('trims an oversized quote to one message with a closed blockquote', async () => {
    const { outbox, telegram } = makeOutbox(0)
    await outbox.sendResolved(() => 7, 'w'.repeat(200), { format: 'quote', maxChars: 40 })
    expect(telegram.sent).toHaveLength(1)
    const text = telegram.sent[0]?.text ?? ''
    expect(text.startsWith('<blockquote>You: ')).toBe(true)
    expect(text.endsWith(`</blockquote>${TRIM_MARKER}`)).toBe(true)
    expect([...stripTelegramHtml(text)].length).toBeLessThanOrEqual(40)
  })

  it('keeps a short link label with a long URL under the cap', async () => {
    const { outbox, telegram } = makeOutbox(0)
    const url = `https://example.com/${'a'.repeat(200)}`
    await outbox.send(1, `see [docs](${url})`, { format: 'html', maxChars: 20 })
    const sent = telegram.sent.at(-1)
    expect(sent?.text).toContain(`<a href="${url}">docs</a>`)
    expect([...stripTelegramHtml(sent?.text ?? '')].length).toBeLessThanOrEqual(20)
  })

  it('trims genuinely oversized formatted text into valid entities', async () => {
    const { outbox, telegram } = makeOutbox(0)
    await outbox.send(1, `**${'bold '.repeat(40)}**`, { format: 'html', maxChars: 40 })
    const text = telegram.sent.at(-1)?.text ?? ''
    expect([...stripTelegramHtml(text)].length).toBeLessThanOrEqual(40)
    expect(text.endsWith(TRIM_MARKER)).toBe(true)
    const opens = [...text.matchAll(/<(b|i|s|code|pre|a)\b/gu)].length
    const closes = [...text.matchAll(/<\/(b|i|s|code|pre|a)>/gu)].length
    expect(opens).toBe(closes)
  })

  it('splits oversized resolved session text into ordered parts without trimming', async () => {
    const { outbox, telegram, clock } = makeOutbox(3000)
    const source = '**bold** '.repeat(20)
    await outbox.sendResolved(() => 7, source, { maxChars: 50, format: 'html' })
    const sent = telegram.sent
    expect(sent).toHaveLength(2)
    expect(sent.every((message) => message.parseMode === 'HTML')).toBe(true)
    expect(sent.every((message) => message.threadId === 7)).toBe(true)
    expect(sent.some((message) => message.text.includes(TRIM_MARKER))).toBe(false)
    expect(sent.map((message) => stripTelegramHtml(message.text)).join('')).toBe('bold '.repeat(20))
    for (const message of sent) {
      expect(stripTelegramHtml(message.text).length).toBeLessThanOrEqual(50)
      const opens = [...message.text.matchAll(/<b>/gu)].length
      const closes = [...message.text.matchAll(/<\/b>/gu)].length
      expect(opens).toBe(closes)
    }
    // N parts cost N group slots.
    for (let index = 1; index < sent.length; index += 1) {
      expect((sent[index]?.at ?? 0) - (sent[index - 1]?.at ?? 0)).toBeGreaterThanOrEqual(3000)
    }
    expect(clock.time).toBeGreaterThanOrEqual(3000 * (sent.length - 1))
  })

  it('splits oversized resolved plain text at line boundaries', async () => {
    const { outbox, telegram } = makeOutbox(0)
    await outbox.sendResolved(() => 3, 'x'.repeat(25), { maxChars: 10 })
    expect(telegram.sent.map((message) => message.text)).toEqual([
      'x'.repeat(10),
      'x'.repeat(10),
      'x'.repeat(5),
    ])
    expect(telegram.sent.every((message) => message.parseMode === undefined)).toBe(true)
  })

  it('reports an accepted prefix instead of replaying it', async () => {
    const { outbox, telegram } = makeOutbox(0)
    const original = telegram.sendMessage.bind(telegram)
    let calls = 0
    telegram.sendMessage = (...args) => {
      calls += 1
      return calls === 2 ? Promise.reject(networkError()) : original(...args)
    }
    await expect(outbox.sendResolved(() => 7, 'x'.repeat(25), { maxChars: 10 })).resolves.toBe(1)
    expect(telegram.sent).toHaveLength(1)
  })

  it('sends a single trimmed message when requested', async () => {
    const { outbox, telegram } = makeOutbox(0)
    await expect(
      outbox.sendResolved(() => 7, 'x'.repeat(100), { maxChars: 20, single: true }),
    ).resolves.toBe(1)
    expect(telegram.sent).toHaveLength(1)
    expect([...(telegram.sent[0]?.text ?? '')].length).toBe(20)
    expect(telegram.sent[0]?.text.endsWith(TRIM_MARKER)).toBe(true)
  })

  it('reserves a group slot for a caller outside the queue', async () => {
    const { outbox, telegram, clock } = makeOutbox(3000)
    await outbox.reserveSlot()
    await outbox.send(1, 'after reservation')
    expect(telegram.sent[0]?.at).toBeGreaterThanOrEqual(3000)
    expect(clock.time).toBeGreaterThanOrEqual(3000)
  })

  it('reserves a group slot for the plain fallback after a parse error', async () => {
    const clock = new FakeClock()
    const telegram = new FakeTelegram()
    telegram.now = clock.now
    const outbox = new Outbox({
      client: telegram,
      chatId: -100,
      minIntervalMs: 3000,
      now: clock.now,
      sleep: clock.sleep,
    })
    telegram.sendErrors.push(
      new TelegramError('bad-request', "Bad Request: can't parse entities: bad markup"),
    )
    await outbox.send(1, '**bold**', { format: 'html' })
    expect(telegram.sent).toHaveLength(1)
    expect(telegram.sent[0]?.at).toBeGreaterThanOrEqual(3000)
  })

  it('rechecks the shared deadline after a wait wakes', async () => {
    const clock = new FakeClock()
    const telegram = new FakeTelegram()
    telegram.now = clock.now
    let outbox: Outbox
    let firstSleep = true
    const sleep = async (ms: number): Promise<void> => {
      clock.time += ms
      if (firstSleep) {
        firstSleep = false
        outbox.deferGroup(5000)
      }
    }
    outbox = new Outbox({
      client: telegram,
      chatId: -100,
      minIntervalMs: 3000,
      now: clock.now,
      sleep,
    })
    await outbox.send(1, 'first')
    await outbox.send(1, 'second')
    expect(telegram.sent[1]?.at).toBeGreaterThanOrEqual(8000)
  })

  it('rechecks after an early wake before reserving a slot', async () => {
    const clock = new FakeClock()
    const telegram = new FakeTelegram()
    telegram.now = clock.now
    let outbox: Outbox
    let calls = 0
    const sleep = async (ms: number): Promise<void> => {
      calls += 1
      if (calls === 1) {
        clock.time += ms - 1000
        outbox.deferGroup(5000)
      } else {
        clock.time += ms
      }
    }
    outbox = new Outbox({
      client: telegram,
      chatId: -100,
      minIntervalMs: 3000,
      now: clock.now,
      sleep,
    })
    await outbox.send(1, 'first')
    await outbox.send(1, 'second')
    expect(calls).toBeGreaterThanOrEqual(2)
    expect(telegram.sent[1]?.at).toBeGreaterThanOrEqual(7000)
  })

  it('reports a permanent send failure and drops jobs after a group switch', async () => {
    const { outbox, telegram } = makeOutbox(0)
    telegram.sendErrors.push(networkError())
    await expect(outbox.send(1, 'lost')).rejects.toMatchObject({ code: 'network' })
    const pending = outbox.send(1, 'old group')
    outbox.setChatId(-200)
    await pending
    await expect(outbox.send(2, 'new group')).resolves.toBeUndefined()
    expect(telegram.sent.map((message) => message.chatId)).toEqual([-200])
  })

  it('shows typing at most once per throttling window', async () => {
    const { outbox, telegram, clock } = makeOutbox(0)
    outbox.typing(5)
    await outbox.idle()
    outbox.typing(5)
    await outbox.idle()
    expect(telegram.actions).toHaveLength(1)
    clock.time = 6000
    outbox.typing(5)
    await outbox.idle()
    expect(telegram.actions).toHaveLength(2)
  })

  it('keeps the trim marker inside a cap smaller than the marker itself', () => {
    const trimmed = trimText('x'.repeat(10), 1)
    expect([...trimmed].length).toBeLessThanOrEqual(1)
    expect(trimText('x'.repeat(10), 2)).toBe('x…')
  })

  it('applies the UTF-16 ceiling to single-message trims and keeps emoji whole', () => {
    const unpaired = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u
    const trimmed = trimText('😀'.repeat(2500), 3500)
    expect(trimmed.length).toBeLessThanOrEqual(4096)
    expect(unpaired.test(trimmed)).toBe(false)
    expect(trimmed.endsWith(TRIM_MARKER)).toBe(true)
    const html = trimFormattedHtml('😀'.repeat(2500), 3500, TRIM_MARKER)
    expect(html.length).toBeLessThanOrEqual(4096)
    expect(unpaired.test(html)).toBe(false)
    expect(html.endsWith(TRIM_MARKER)).toBe(true)
  })

  it('carries the first undelivered part after a definitive rejection', async () => {
    const { outbox, telegram } = makeOutbox(0)
    const original = telegram.sendMessage.bind(telegram)
    let calls = 0
    telegram.sendMessage = (...args) => {
      calls += 1
      return calls === 2
        ? Promise.reject(new TelegramError('bad-request', 'Bad Request: rejected'))
        : original(...args)
    }
    let failure: unknown
    try {
      await outbox.sendResolved(() => 7, 'x'.repeat(25), { maxChars: 10 })
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(PartialSendError)
    const partial = failure as PartialSendError
    expect(partial.delivered).toBe(1)
    expect(partial.remaining).toHaveLength(2)
    expect(partial.remaining[0]).toBe('x'.repeat(10))
    expect(telegram.sent).toHaveLength(1)
  })

  it('warns when the live resolver cancels a send after an accepted part', async () => {
    const { outbox, telegram, warnings } = makeOutbox(0)
    let threadId: number | undefined = 7
    const original = telegram.sendMessage.bind(telegram)
    telegram.sendMessage = async (...args) => {
      const message = await original(...args)
      threadId = undefined
      return message
    }
    await expect(
      outbox.sendResolved(() => threadId, 'x'.repeat(25), { maxChars: 10 }),
    ).resolves.toBe(1)
    expect(telegram.sent).toHaveLength(1)
    expect(warnings.some((line) => line.includes('1 accepted part'))).toBe(true)
  })

  it('never sends a whitespace-only inline-code separator', async () => {
    const { outbox, telegram } = makeOutbox(0)
    const source = `${'a'.repeat(40)}\n\n\`${' '.repeat(45)}\`\n\n${'b'.repeat(40)}`
    await outbox.sendResolved(() => 7, source, { maxChars: 50, format: 'html' })
    const visible = telegram.sent.map((message) => stripTelegramHtml(message.text))
    expect(visible).toHaveLength(2)
    expect(visible.every((text) => text.trim() !== '')).toBe(true)
    expect(visible.join('').replace(/\s/g, '')).toBe('a'.repeat(40) + 'b'.repeat(40))
    expect(telegram.sent.some((message) => message.text.includes('<code>'))).toBe(false)
  })

  it('resolves a resolved send cancelled by a group switch with zero', async () => {
    const { outbox, telegram } = makeOutbox(0)
    const pending = outbox.sendResolved(() => 7, 'lost with the old group')
    outbox.setChatId(-200)
    await expect(pending).resolves.toBe(0)
    expect(telegram.sent).toEqual([])
  })

  it('keeps the newest name when a repair carries an older edit to the replacement thread', async () => {
    const clock = new FakeClock()
    const telegram = new FakeTelegram()
    telegram.now = clock.now
    let release: ((threadId: number | undefined) => void) | undefined
    const missing = new Promise<number | undefined>((resolve) => {
      release = resolve
    })
    const outbox = new Outbox({
      client: telegram,
      chatId: -100,
      minIntervalMs: 0,
      now: clock.now,
      sleep: clock.sleep,
      onThreadMissing: () => missing,
    })
    telegram.editTopicErrors.push(threadMissingError())
    let oldAcknowledged = 0
    let newAcknowledged = 0
    outbox.editTopicName(10, '💤 old', { onSuccess: () => (oldAcknowledged += 1) })
    await new Promise((resolve) => setTimeout(resolve, 0))
    // A newer edit already addressed to the replacement thread arrives while the
    // old job waits for the repair.
    outbox.editTopicName(20, '💤 newest', { onSuccess: () => (newAcknowledged += 1) })
    release?.(20)
    await outbox.idle()
    expect(telegram.topicEdits.map((edit) => edit.name)).toEqual(['💤 newest'])
    expect(newAcknowledged).toBe(1)
    expect(oldAcknowledged).toBe(0)
  })

  it('refuses the send when a retry finds the epoch changed after a rate wait', async () => {
    let epoch = 0
    const clock = new FakeClock()
    const telegram = new FakeTelegram()
    telegram.now = clock.now
    const outbox = new Outbox({
      client: telegram,
      chatId: -100,
      minIntervalMs: 0,
      now: clock.now,
      sleep: clock.sleep,
      deliveryEpoch: () => epoch,
    })
    telegram.sendErrors.push(new TelegramError('rate-limited', 'limited', 7000))
    const original = telegram.sendMessage.bind(telegram)
    telegram.sendMessage = (...args) => {
      epoch += 1
      return original(...args)
    }
    await expect(outbox.sendResolved(() => 1, 'alpha', { maxChars: 20 })).rejects.toMatchObject({
      code: 'suspended',
    })
    expect(telegram.sent).toHaveLength(0)
  })

  it('refuses the send when delivery suspends during a missing-thread repair', async () => {
    let epoch = 0
    const clock = new FakeClock()
    const telegram = new FakeTelegram()
    telegram.now = clock.now
    const outbox = new Outbox({
      client: telegram,
      chatId: -100,
      minIntervalMs: 0,
      now: clock.now,
      sleep: clock.sleep,
      deliveryEpoch: () => epoch,
      onThreadMissing: async () => {
        epoch += 1
        return 9
      },
    })
    telegram.sendErrors.push(threadMissingError())
    await expect(outbox.sendResolved(() => 7, 'alpha', { maxChars: 20 })).rejects.toMatchObject({
      code: 'suspended',
    })
    expect(telegram.sent).toHaveLength(0)
  })

  it('refuses the whole delivery when the epoch changes before the first part', async () => {
    let epoch = 0
    const { outbox, telegram } = makeOutbox(0, undefined, () => (epoch += 1))
    await expect(
      outbox.sendResolved(() => 1, 'alpha '.repeat(20), { maxChars: 20 }),
    ).rejects.toMatchObject({ code: 'suspended' })
    expect(telegram.sent).toHaveLength(0)
  })

  it('stops the multipart delivery when the suspension epoch changes between parts', async () => {
    let epoch = 0
    const { outbox, telegram } = makeOutbox(0, undefined, () => epoch)
    const original = telegram.sendMessage.bind(telegram)
    telegram.sendMessage = (...args) => {
      // The gate closes and reopens while the next part waits.
      epoch += 1
      return original(...args)
    }
    const delivered = await outbox.sendResolved(() => 1, 'alpha '.repeat(20), { maxChars: 20 })
    expect(delivered).toBe(1)
    expect(telegram.sent).toHaveLength(1)
    expect(telegram.sendAttempts).toBe(1)
  })

  it('stops the multipart delivery when suspension begins and ends during the held second slot', async () => {
    const clock = new FakeClock()
    const telegram = new FakeTelegram()
    telegram.now = clock.now
    const warnings: string[] = []
    let enabled = true
    let epoch = 0
    let release: (() => void) | undefined
    const outbox = new Outbox({
      client: telegram,
      chatId: -100,
      minIntervalMs: 3000,
      now: clock.now,
      sleep: (ms) => {
        clock.time += ms
        return new Promise<void>((resolve) => {
          release = resolve
        })
      },
      isEnabled: () => enabled,
      deliveryEpoch: () => epoch,
      onWarning: (message) => warnings.push(message),
    })
    const pending = outbox.sendResolved(() => 1, 'alpha '.repeat(20), { maxChars: 20 })
    await new Promise((resolve) => setTimeout(resolve, 0))
    // Part one is accepted and part two waits for its own rate slot.
    expect(release).toBeDefined()
    // The gate closes and reopens while that second slot is held.
    enabled = false
    epoch += 1
    enabled = true
    epoch += 1
    release?.()
    await expect(pending).resolves.toBe(1)
    expect(telegram.sent).toHaveLength(1)
    expect(telegram.sendAttempts).toBe(1)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('1 accepted part')
    expect(warnings[0]).toContain('suspended')
  })

  it('refuses a retry attempt once delivery is suspended', async () => {
    const clock = new FakeClock()
    const telegram = new FakeTelegram()
    telegram.now = clock.now
    let enabled = true
    const outbox = new Outbox({
      client: telegram,
      chatId: -100,
      minIntervalMs: 0,
      now: clock.now,
      sleep: clock.sleep,
      isEnabled: () => enabled,
    })
    telegram.sendErrors.push(new TelegramError('rate-limited', 'limited', 7000))
    const original = telegram.sendMessage.bind(telegram)
    // Suspend after the first actual attempt, while the retry waits for retry_after.
    telegram.sendMessage = (...args) => {
      enabled = false
      return original(...args)
    }
    const pending = outbox.send(1, 'late')
    await expect(pending).rejects.toMatchObject({ code: 'suspended' })
    expect(telegram.sendAttempts).toBe(1)
  })

  it('sends only the first part when the gate closes between parts', async () => {
    const clock = new FakeClock()
    const telegram = new FakeTelegram()
    telegram.now = clock.now
    let enabled = true
    const outbox = new Outbox({
      client: telegram,
      chatId: -100,
      minIntervalMs: 0,
      now: clock.now,
      sleep: clock.sleep,
      isEnabled: () => enabled,
    })
    const original = telegram.sendMessage.bind(telegram)
    // The gate closes after the first part lands; the held second slot rechecks
    // it and sends nothing more.
    telegram.sendMessage = (...args) => {
      enabled = false
      return original(...args)
    }
    await expect(
      outbox.sendResolved(() => 1, 'alpha '.repeat(20), { maxChars: 20 }),
    ).rejects.toMatchObject({ code: 'suspended' })
    expect(telegram.sent).toHaveLength(1)
    // The held second slot never reaches the client: only part one was attempted.
    expect(telegram.sendAttempts).toBe(1)
  })

  it('puts retry_after on the shared group deadline for following jobs', async () => {
    const { outbox, telegram, clock } = makeOutbox(0)
    telegram.sendErrors.push(new TelegramError('rate-limited', 'limited', 7000))
    void outbox.send(1, 'first')
    void outbox.send(2, 'second')
    await outbox.idle()
    expect(telegram.sent.map((message) => message.text)).toEqual(['first', 'second'])
    expect(telegram.sent[0]?.at).toBe(7000)
    expect(telegram.sent[1]?.at).toBeGreaterThanOrEqual(7000)
    expect(clock.time).toBeGreaterThanOrEqual(7000)
  })

  it('routes edits through the group budget, trimming, and the suspension gate', async () => {
    let enabled = true
    const clock = new FakeClock()
    const telegram = new FakeTelegram()
    telegram.now = clock.now
    const outbox = new Outbox({
      client: telegram,
      chatId: -100,
      minIntervalMs: 3000,
      now: clock.now,
      sleep: clock.sleep,
      isEnabled: () => enabled,
    })
    void outbox.send(1, 'first')
    await outbox.editMessage(5, 'x'.repeat(5000), { maxChars: 100 })
    await outbox.idle()
    expect(clock.time).toBeGreaterThanOrEqual(3000)
    expect([...(telegram.edited.at(-1)?.text ?? '')].length).toBe(100)
    enabled = false
    await expect(outbox.editMessage(5, 'blocked')).rejects.toMatchObject({ code: 'suspended' })
  })

  it('retains a rate-limited quiet rename until the deadline passes', async () => {
    const { outbox, telegram, clock } = makeOutbox(0)
    telegram.editTopicErrors.push(new TelegramError('rate-limited', 'limited', 7000))
    outbox.editTopicName(10, '💤 renamed')
    await outbox.idle()
    expect(telegram.topicEdits).toHaveLength(1)
    expect(telegram.topicEdits[0]?.name).toBe('💤 renamed')
    expect(clock.time).toBeGreaterThanOrEqual(7000)
  })

  it('applies a typing action rate limit to the shared group cooldown', async () => {
    const { outbox, telegram, clock } = makeOutbox(3000)
    telegram.actionErrors.push(new TelegramError('rate-limited', 'limited', 12_000))
    outbox.typing(5)
    await outbox.send(1, 'queued behind a discarded typing action')
    expect(telegram.actions).toHaveLength(0)
    expect(telegram.sent[0]?.at).toBeGreaterThanOrEqual(12_000)
    expect(clock.time).toBeGreaterThanOrEqual(12_000)
  })

  it('sends the newest rename after a rate-limited cooldown, not the stale name', async () => {
    const clock = new FakeClock()
    const telegram = new FakeTelegram()
    telegram.now = clock.now
    telegram.editTopicErrors.push(new TelegramError('rate-limited', 'limited', 7000))
    let outbox: Outbox
    let injected = false
    outbox = new Outbox({
      client: telegram,
      chatId: -100,
      minIntervalMs: 0,
      now: clock.now,
      sleep: (ms) => {
        clock.time += ms
        if (!injected) {
          injected = true
          outbox.editTopicName(10, '💤 idle')
        }
        return Promise.resolve()
      },
    })
    outbox.editTopicName(10, '⏳ working')
    await outbox.idle()
    expect(telegram.topicEdits.map((edit) => edit.name)).toEqual(['💤 idle'])
    expect(clock.time).toBeGreaterThanOrEqual(7000)
  })

  it('drops a queued typing action after its turn stops', async () => {
    const { outbox, telegram } = makeOutbox(3000)
    outbox.startTyping(7, 'session-a')
    outbox.stopTyping(7, 'session-a')
    await outbox.idle()
    expect(telegram.actions).toHaveLength(0)
  })

  it('keeps one refresher and one pending action per active turn', async () => {
    const { outbox, telegram } = makeOutbox(0)
    outbox.startTyping(7, 'session-a')
    outbox.startTyping(7, 'session-a')
    await outbox.idle()
    expect(telegram.actions).toHaveLength(1)
    outbox.stopTyping(7, 'session-a')
  })

  it('refreshes typing while a turn runs and stops on request', async () => {
    const realNow = (): number => Date.now()
    const telegram = new FakeTelegram()
    telegram.now = realNow
    const outbox = new Outbox({
      client: telegram,
      chatId: -100,
      minIntervalMs: 0,
      typingIntervalMs: 10,
      now: realNow,
    })
    outbox.startTyping(7)
    await new Promise((resolve) => setTimeout(resolve, 45))
    outbox.stopTyping(7)
    const count = telegram.actions.length
    expect(count).toBeGreaterThan(1)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(telegram.actions.length).toBe(count)
  })
})
