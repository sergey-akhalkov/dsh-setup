import { describe, expect, it } from 'vitest'
import { PollLoop } from '../src/host/poll.js'
import { TelegramError, type TelegramUpdate } from '../src/host/telegram-client.js'

function update(updateId: number): TelegramUpdate {
  return { update_id: updateId }
}

describe('long-poll lifecycle', () => {
  it('drains before polling and resumes from the stored offset', async () => {
    const order: string[] = []
    let seen: number | undefined
    const loop = new PollLoop({
      getUpdates: (offset) => {
        order.push('poll')
        seen = offset
        return Promise.resolve([])
      },
      currentOffset: () => 42,
      handlePage: () => {
        order.push('page')
        return Promise.resolve()
      },
      drain: () => {
        order.push('drain')
        return Promise.resolve()
      },
      pollTimeoutSec: 30,
      onUnauthorized: () => undefined,
    })
    await loop.runOnce()
    expect(order).toEqual(['drain', 'poll'])
    expect(seen).toBe(42)
  })

  it('backs off on 409 and honors retry_after on 429', async () => {
    const sleeps: number[] = []
    let failures: TelegramError[] = [new TelegramError('conflict', 'conflict')]
    const loop = new PollLoop({
      getUpdates: () => {
        const failure = failures.shift()
        return failure === undefined ? Promise.resolve([]) : Promise.reject(failure)
      },
      currentOffset: () => 0,
      handlePage: () => Promise.resolve(),
      drain: () => Promise.resolve(),
      pollTimeoutSec: 30,
      onUnauthorized: () => undefined,
      sleep: (ms) => {
        sleeps.push(ms)
        return Promise.resolve()
      },
      random: () => 0.5,
    })
    await loop.runOnce()
    expect(sleeps[0]).toBeGreaterThan(0)
    failures = [new TelegramError('rate-limited', 'limited', 7000)]
    await loop.runOnce()
    expect(sleeps.at(-1)).toBe(7000)
  })

  it('stops after a 401 and unload cancels the in-flight poll', async () => {
    const unauthorized: string[] = []
    const loop = new PollLoop({
      getUpdates: () => Promise.reject(new TelegramError('unauthorized', 'no token')),
      currentOffset: () => 0,
      handlePage: () => Promise.resolve(),
      drain: () => Promise.resolve(),
      pollTimeoutSec: 30,
      onUnauthorized: (error) => unauthorized.push(error.code),
    })
    await loop.runOnce()
    expect(unauthorized).toEqual(['unauthorized'])
    expect(loop.active).toBe(false)

    let aborted = false
    let started: (() => void) | undefined
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve
    })
    const cancellable = new PollLoop({
      getUpdates: (_offset, _timeout, signal) =>
        new Promise<TelegramUpdate[]>((_resolve, reject) => {
          started?.()
          signal.addEventListener('abort', () => {
            aborted = true
            reject(new TelegramError('aborted', 'aborted'))
          })
        }),
      currentOffset: () => 0,
      handlePage: () => Promise.resolve(),
      drain: () => Promise.resolve(),
      pollTimeoutSec: 30,
      onUnauthorized: () => undefined,
    })
    cancellable.start()
    await startedPromise
    cancellable.stop()
    expect(aborted).toBe(true)
    expect(cancellable.active).toBe(false)
  })

  it('reports a poll gap past the retention window before the next fetch', async () => {
    let now = 0
    let gaps = 0
    const loop = new PollLoop({
      getUpdates: () => Promise.resolve([]),
      currentOffset: () => 0,
      handlePage: () => Promise.resolve(),
      drain: () => Promise.resolve(),
      pollTimeoutSec: 30,
      onUnauthorized: () => undefined,
      onGap: () => {
        gaps += 1
      },
      retentionMs: 1000,
      now: () => now,
    })
    await loop.runOnce()
    expect(gaps).toBe(0)
    now = 5000
    await loop.runOnce()
    expect(gaps).toBe(1)
  })

  it('detects a retention gap when the fetch itself crosses the window', async () => {
    let now = 0
    let gaps = 0
    const successAt: number[] = []
    let calls = 0
    const loop = new PollLoop({
      getUpdates: () => {
        calls += 1
        if (calls === 2) now = 2500
        return Promise.resolve([])
      },
      currentOffset: () => 0,
      handlePage: () => Promise.resolve(),
      drain: () => Promise.resolve(),
      pollTimeoutSec: 30,
      onUnauthorized: () => undefined,
      onGap: () => {
        gaps += 1
      },
      onSuccess: (fetchedAt) => successAt.push(fetchedAt),
      retentionMs: 1000,
      now: () => now,
    })
    await loop.runOnce()
    now = 500
    await loop.runOnce()
    expect(gaps).toBe(1)
    expect(successAt.at(-1)).toBe(2500)
  })

  it('stages and handles every update of a page', async () => {
    const pages: number[][] = []
    const loop = new PollLoop({
      getUpdates: () => Promise.resolve([update(1), update(2)]),
      currentOffset: () => 0,
      handlePage: (updates) => {
        pages.push(updates.map((item) => item.update_id))
        return Promise.resolve()
      },
      drain: () => Promise.resolve(),
      pollTimeoutSec: 30,
      onUnauthorized: () => undefined,
    })
    await loop.runOnce()
    expect(pages).toEqual([[1, 2]])
  })

  it('backs off after repeated nonempty pages without committed progress', async () => {
    let offset = 5
    let progressed = false
    const sleeps: number[] = []
    const loop = new PollLoop({
      getUpdates: () => Promise.resolve([update(5), update(6)]),
      currentOffset: () => offset,
      handlePage: () => {
        if (progressed) offset = 7
        return Promise.resolve()
      },
      drain: () => Promise.resolve(),
      pollTimeoutSec: 1,
      onUnauthorized: () => undefined,
      sleep: (ms) => {
        sleeps.push(ms)
        return Promise.resolve()
      },
      random: () => 0.5,
    })
    // One stalled page is normal; a repeated one is not.
    await loop.runOnce()
    expect(sleeps).toEqual([])
    await loop.runOnce()
    expect(sleeps).toHaveLength(1)
    expect(sleeps[0]).toBeGreaterThan(0)
    // A committed advance clears the delay even while pages stay nonempty.
    progressed = true
    await loop.runOnce()
    expect(sleeps).toHaveLength(1)
    progressed = false
    await loop.runOnce()
    expect(sleeps).toHaveLength(1)
  })

  it('omits the stale offset when a quiet week may have reset update ids', async () => {
    let seen: number | undefined = 42
    const loop = new PollLoop({
      getUpdates: (offset) => {
        seen = offset
        return Promise.resolve([])
      },
      currentOffset: () => 500,
      shouldResetCursor: () => true,
      handlePage: () => Promise.resolve(),
      drain: () => Promise.resolve(),
      pollTimeoutSec: 1,
      onUnauthorized: () => undefined,
    })
    await loop.runOnce()
    expect(seen).toBeUndefined()
  })
})
