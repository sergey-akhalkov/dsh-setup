/**
 * The operating-system notification adapter. The title names the session, so
 * the owner can tell which one needs attention; the body is the bundle's fixed
 * event text and carries no message, tool output, path, or credential. A tag
 * identifies the signal: a replacement for the same tag closes the previous
 * notification first, and an activation fronts the window and runs the handler.
 * A dismissed notification clears nothing, so the pending state and the title
 * trace survive it.
 */

import type { Translate } from './i18n.ts'
import { type NotificationPermissionState, notificationPermissionOf } from './permission.ts'

interface NotificationOptionsLike {
  body?: string
  tag?: string
  silent?: boolean
  requireInteraction?: boolean
}

interface NotificationInstanceLike {
  onclick: (() => void) | null
  close(): void
}

interface NotificationConstructorLike {
  new (title: string, options?: NotificationOptionsLike): NotificationInstanceLike
  readonly permission?: string
  requestPermission?: () => Promise<string> | string
}

/** The operating-system channel. */
export interface Notifier {
  readonly supported: boolean
  permission(): NotificationPermissionState
  request(): Promise<NotificationPermissionState>
  waiting(title: string, kind: string | undefined, tag: string, activate: () => void): boolean
  finished(title: string | undefined, count: number, tag: string, activate: () => void): boolean
  /** Close the notification for a signal that is answered or gone. */
  dismiss(tag: string): void
}

const UNSUPPORTED: Notifier = {
  supported: false,
  permission: () => 'unsupported',
  request: async () => 'unsupported',
  waiting: () => false,
  finished: () => false,
  dismiss: () => undefined,
}

function constructorOf(scope: unknown): NotificationConstructorLike | undefined {
  const face = (scope as { Notification?: NotificationConstructorLike } | undefined)?.Notification
  return typeof face === 'function' ? face : undefined
}

function bodyKey(kind: string | undefined): string {
  switch (kind) {
    case 'approval':
      return 'os.approval'
    case 'question':
      return 'os.question'
    case 'plan-review':
      return 'os.planReview'
    default:
      return 'os.waiting'
  }
}

/** Build the adapter over the page's Notification interface. */
export function createNotifier(scope: unknown, t: Translate): Notifier {
  const Constructor = constructorOf(scope)
  if (Constructor === undefined) return UNSUPPORTED
  const permission = (): NotificationPermissionState => notificationPermissionOf(scope)
  const active = new Map<string, NotificationInstanceLike>()
  const show = (title: string, options: NotificationOptionsLike, activate: () => void): boolean => {
    if (permission() !== 'granted') return false
    const tag = options.tag
    try {
      const previous = tag === undefined ? undefined : active.get(tag)
      if (tag !== undefined && previous !== undefined) {
        active.delete(tag)
        try {
          previous.close()
        } catch {
          // A platform without close still lets the tag replace the notification.
        }
      }
      const notification = new Constructor(title, options)
      if (tag !== undefined) active.set(tag, notification)
      notification.onclick = () => {
        try {
          activate()
        } finally {
          try {
            notification.close()
          } catch {
            // A platform without close still keeps the click.
          }
          if (tag !== undefined && active.get(tag) === notification) active.delete(tag)
        }
      }
      return true
    } catch {
      return false
    }
  }
  return {
    supported: true,
    permission,
    async request() {
      try {
        const result = Constructor.requestPermission?.()
        if (result !== undefined) await result
      } catch {
        // The current permission stands.
      }
      return permission()
    },
    waiting(title, kind, tag, activate) {
      return show(
        title,
        { body: t(bodyKey(kind)), tag, silent: true, requireInteraction: true },
        activate,
      )
    },
    finished(title, count, tag, activate) {
      const single = count === 1 && title !== undefined
      return show(
        single ? title : t('os.summary', { count }),
        single ? { body: t('os.finished'), tag, silent: true } : { tag, silent: true },
        activate,
      )
    },
    dismiss(tag) {
      const notification = active.get(tag)
      if (notification === undefined) return
      active.delete(tag)
      try {
        notification.close()
      } catch {
        // A platform without close lets the notification expire on its own.
      }
    },
  }
}
