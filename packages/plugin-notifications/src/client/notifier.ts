/**
 * The fixed-text operating-system notification adapter. The payload names the
 * event kind only; an integer summary count is the single variable. The session
 * identity travels in the click handler, never in the visible content. A
 * dismissed notification clears nothing, so the pending state, the in-app
 * notice, and the title trace survive it.
 */

import type { Translate } from './i18n.ts'
import { type NotificationPermissionState, notificationPermissionOf } from './permission.ts'

interface NotificationOptionsLike {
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
  waiting(kind: string | undefined, tag: string, activate: () => void): boolean
  finished(count: number, tag: string, activate: () => void): boolean
}

const UNSUPPORTED: Notifier = {
  supported: false,
  permission: () => 'unsupported',
  request: async () => 'unsupported',
  waiting: () => false,
  finished: () => false,
}

function constructorOf(scope: unknown): NotificationConstructorLike | undefined {
  const face = (scope as { Notification?: NotificationConstructorLike } | undefined)?.Notification
  return typeof face === 'function' ? face : undefined
}

function kindKey(kind: string | undefined): string {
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
  const show = (title: string, options: NotificationOptionsLike, activate: () => void): boolean => {
    if (permission() !== 'granted') return false
    try {
      const notification = new Constructor(title, options)
      notification.onclick = () => {
        try {
          activate()
        } finally {
          try {
            notification.close()
          } catch {
            // A platform without close still keeps the click.
          }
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
    waiting(kind, tag, activate) {
      return show(t(kindKey(kind)), { tag, silent: true, requireInteraction: true }, activate)
    },
    finished(count, tag, activate) {
      const title = count === 1 ? t('os.finished') : t('os.summary', { count })
      return show(title, { tag, silent: true }, activate)
    },
  }
}
