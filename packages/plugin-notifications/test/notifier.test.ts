import { describe, expect, it, vi } from 'vitest'
import { EN, type Translate } from '../src/client/i18n.ts'
import { createNotifier } from '../src/client/notifier.ts'

const t: Translate = (key, params) => {
  const template = EN[key] ?? key
  if (params === undefined) return template
  return Object.entries(params).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    template,
  )
}

class FakeNotification {
  static permission = 'granted'
  static readonly instances: FakeNotification[] = []
  static requestPermission = async (): Promise<string> => {
    if (FakeNotification.permission === 'default') FakeNotification.permission = 'granted'
    return FakeNotification.permission
  }
  onclick: (() => void) | null = null
  closed = false
  constructor(
    readonly title: string,
    readonly options: Record<string, unknown>,
  ) {
    FakeNotification.instances.push(this)
  }
  close(): void {
    this.closed = true
  }
}

function reset(permission = 'granted'): void {
  FakeNotification.permission = permission
  FakeNotification.instances.length = 0
}

const scope = { Notification: FakeNotification }

describe('system notification adapter', () => {
  it('reports an unsupported surface without throwing', async () => {
    const notifier = createNotifier({}, t)
    expect(notifier.supported).toBe(false)
    expect(notifier.permission()).toBe('unsupported')
    expect(notifier.waiting('Session 1', 'approval', 'tag', () => {})).toBe(false)
    expect(notifier.finished('Session 1', 1, 'tag', () => {})).toBe(false)
    await expect(notifier.request()).resolves.toBe('unsupported')
  })

  it('uses the session title and fixed event text, and carries the session only in the handler', () => {
    reset()
    const notifier = createNotifier(scope, t)
    const activate = vi.fn()
    expect(notifier.waiting('Fix the parser', 'approval', 'waiting:s1:a', activate)).toBe(true)
    const notification = FakeNotification.instances[0]
    expect(notification?.title).toBe('Fix the parser')
    expect(notification?.options).toEqual({
      body: 'Approval needed',
      tag: 'waiting:s1:a',
      silent: true,
      requireInteraction: true,
    })
    notification?.onclick?.()
    expect(activate).toHaveBeenCalledTimes(1)
    expect(notification?.closed).toBe(true)
  })

  it('adds only the integer count to a summary title', () => {
    reset()
    const notifier = createNotifier(scope, t)
    notifier.finished(undefined, 3, 'summary:1', () => {})
    notifier.finished('Fix the parser', 1, 'finished:s1', () => {})
    expect(FakeNotification.instances.map((entry) => entry.title)).toEqual([
      '3 sessions finished',
      'Fix the parser',
    ])
    expect(FakeNotification.instances[0]?.options.body).toBeUndefined()
    expect(FakeNotification.instances[1]?.options.body).toBe('Turn finished')
    expect(FakeNotification.instances[0]?.options.requireInteraction).toBeUndefined()
  })

  it('replaces a notification of the same tag instead of stacking a second one', () => {
    reset()
    const notifier = createNotifier(scope, t)
    expect(notifier.waiting('Session 1', 'approval', 'waiting:s1:a', () => {})).toBe(true)
    expect(notifier.waiting('Session 1', 'question', 'waiting:s1:a', () => {})).toBe(true)
    expect(FakeNotification.instances).toHaveLength(2)
    expect(FakeNotification.instances[0]?.closed).toBe(true)
    expect(FakeNotification.instances[1]?.closed).toBe(false)
  })

  it('closes the notification of an answered signal', () => {
    reset()
    const notifier = createNotifier(scope, t)
    expect(notifier.waiting('Session 1', 'approval', 'waiting:s1:a', () => {})).toBe(true)
    notifier.dismiss('waiting:s1:a')
    notifier.dismiss('waiting:s1:a')
    expect(FakeNotification.instances[0]?.closed).toBe(true)
  })

  it('drops only the system channel when permission is denied', () => {
    reset('denied')
    const notifier = createNotifier(scope, t)
    expect(notifier.supported).toBe(true)
    expect(notifier.waiting('Session 1', 'question', 'tag', () => {})).toBe(false)
    expect(notifier.finished('Session 1', 1, 'tag', () => {})).toBe(false)
    expect(FakeNotification.instances).toHaveLength(0)
  })

  it('reads the permission at delivery time', () => {
    reset('default')
    const notifier = createNotifier(scope, t)
    expect(notifier.finished('Session 1', 1, 'tag', () => {})).toBe(false)
    FakeNotification.permission = 'granted'
    expect(notifier.finished('Session 1', 1, 'tag', () => {})).toBe(true)
  })

  it('requests permission and reports the new state', async () => {
    reset('default')
    const notifier = createNotifier(scope, t)
    await expect(notifier.request()).resolves.toBe('granted')
    expect(notifier.permission()).toBe('granted')
  })

  it('does not throw when constructing the notification fails', () => {
    const failing = class {
      static permission = 'granted'
      static requestPermission = async (): Promise<string> => 'granted'
      constructor() {
        throw new Error('denied at construction')
      }
    }
    const notifier = createNotifier({ Notification: failing }, t)
    expect(() => notifier.waiting('Session 1', 'approval', 'tag', () => {})).not.toThrow()
    expect(notifier.finished('Session 1', 1, 'tag', () => {})).toBe(false)
  })
})
