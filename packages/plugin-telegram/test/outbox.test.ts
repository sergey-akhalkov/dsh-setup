import { describe, expect, it } from 'vitest'
import { Outbox, TRIM_MARKER, trimText } from '../src/host/outbox.js'
import { TelegramError } from '../src/host/telegram-client.js'
import { FakeClock, FakeTelegram, networkError } from './support/fakes.js'

function makeOutbox(interval = 0): { outbox: Outbox; telegram: FakeTelegram; clock: FakeClock } {
  const clock = new FakeClock()
  const telegram = new FakeTelegram()
  telegram.now = clock.now
  const outbox = new Outbox({
    client: telegram,
    chatId: -100,
    minIntervalMs: interval,
    typingIntervalMs: 5000,
    now: clock.now,
    sleep: clock.sleep,
  })
  return { outbox, telegram, clock }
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

  it('coalesces topic-name edits to the latest name', async () => {
    const { outbox, telegram } = makeOutbox(0)
    outbox.editTopicName(10, '⏳ first')
    outbox.editTopicName(10, '💤 second')
    await outbox.idle()
    const edits = telegram.topicEdits.filter((edit) => edit.threadId === 10)
    expect(edits).toHaveLength(1)
    expect(edits[0]?.name).toBe('💤 second')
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
})
