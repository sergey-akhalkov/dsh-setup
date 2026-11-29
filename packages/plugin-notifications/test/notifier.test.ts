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
    expect(notifier.waiting('approval', 'tag', () => {})).toBe(false)
    expect(notifier.finished(2, 'tag', () => {})).toBe(false)
    await expect(notifier.request()).resolves.toBe('unsupported')
  })

  it('uses fixed waiting text and persistence, and carries the session only in the handler', () => {
    reset()
    const notifier = createNotifier(scope, t)
    const activate = vi.fn()
    expect(notifier.waiting('approval', 'waiting:s1:a', activate)).toBe(true)
    const notification = FakeNotification.instances[0]
    expect(notification?.title).toBe('Approval needed')
    expect(notification?.options).toEqual({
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
    const sensitiveTitle = 'sk-live-SECRET-TOKEN-123 — weekly plan'
    notifier.finished(3, 'summary:1', () => sensitiveTitle)
    notifier.finished(1, 'finished:s1', () => sensitiveTitle)
    expect(FakeNotification.instances.map((entry) => entry.title)).toEqual([
      '3 sessions finished',
      'Turn finished',
    ])
    for (const entry of FakeNotification.instances) {
      expect(JSON.stringify(entry.options)).not.toContain('SECRET')
      expect(entry.title).not.toContain('SECRET')
    }
    expect(FakeNotification.instances[0]?.options.requireInteraction).toBeUndefined()
  })

  it('drops only the system channel when permission is denied', () => {
    reset('denied')
    const notifier = createNotifier(scope, t)
    expect(notifier.supported).toBe(true)
    expect(notifier.waiting('question', 'tag', () => {})).toBe(false)
    expect(notifier.finished(1, 'tag', () => {})).toBe(false)
    expect(FakeNotification.instances).toHaveLength(0)
  })

  it('reads the permission at delivery time', () => {
    reset('default')
    const notifier = createNotifier(scope, t)
    expect(notifier.finished(1, 'tag', () => {})).toBe(false)
    FakeNotification.permission = 'granted'
    expect(notifier.finished(1, 'tag', () => {})).toBe(true)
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
    expect(() => notifier.waiting('approval', 'tag', () => {})).not.toThrow()
    expect(notifier.finished(1, 'tag', () => {})).toBe(false)
  })
})
