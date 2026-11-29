/**
 * Notification permission as an observable value. The browser exposes it only
 * through the `Notification` constructor; a surface without that interface
 * reports `unsupported`, and every read or request is guarded so a refused or
 * missing permission never throws into the page.
 */

/** The four states the client distinguishes. */
export type NotificationPermissionState = 'granted' | 'denied' | 'default' | 'unsupported'

interface NotificationFace {
  readonly permission?: string
  requestPermission?: () => Promise<string> | string
}

/** An observable permission source with a gesture-driven request. */
export interface PermissionSource {
  getSnapshot(): NotificationPermissionState
  subscribe(listener: () => void): () => void
  refresh(): void
  request(): Promise<NotificationPermissionState>
}

function read(face: NotificationFace | undefined): NotificationPermissionState {
  const value = face?.permission
  if (value === 'granted' || value === 'denied' || value === 'default') return value
  return value === undefined ? 'unsupported' : 'default'
}

function notificationFace(scope: unknown): NotificationFace | undefined {
  const face = (scope as { Notification?: NotificationFace } | undefined)?.Notification
  if (face === undefined || face === null) return undefined
  if (typeof face !== 'object' && typeof face !== 'function') return undefined
  return face
}

/** Read the permission off any scope's `Notification` interface. */
export function notificationPermissionOf(scope: unknown): NotificationPermissionState {
  return read(notificationFace(scope ?? globalThis))
}

/** Build the permission source over the page's `Notification` interface. */
export function createPermissionSource(scope?: unknown): PermissionSource {
  const face = notificationFace(scope ?? globalThis)
  let current = read(face)
  const listeners = new Set<() => void>()
  const publish = (next: NotificationPermissionState): void => {
    if (next === current) return
    current = next
    for (const listener of listeners) listener()
  }
  return {
    getSnapshot: () => current,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    refresh() {
      publish(read(face))
    },
    async request() {
      try {
        const result = face?.requestPermission?.()
        if (result !== undefined) await result
      } catch {
        // A refused request leaves the current state in place.
      }
      publish(read(face))
      return current
    },
  }
}
