/**
 * The three page-local preference switches, stored under one `localStorage`
 * key. Acquisition is guarded: a blocked getter or a missing store falls back
 * to the in-memory defaults, and a failed write keeps the in-memory value for
 * the current page. A malformed stored value resets to the defaults.
 */

/** The one preference key; per origin, not per profile. */
export const PREFERENCES_KEY = 'dsh-setup-notifications'

/** The preference shape; all three default on so a new machine delivers. */
export interface Preferences {
  readonly enabled: boolean
  readonly sound: boolean
  readonly system: boolean
}

/** Every switch is on until the owner changes it. */
export const DEFAULT_PREFERENCES: Preferences = Object.freeze({
  enabled: true,
  sound: true,
  system: true,
})

/** A preference name, used by the settings row and the store. */
export type PreferenceName = keyof Preferences

/** The minimum `localStorage` surface this store uses. */
export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** An observable preference store. */
export interface PreferenceStore {
  getSnapshot(): Preferences
  subscribe(listener: () => void): () => void
  set(name: PreferenceName, value: boolean): void
  /** True when the page store was acquired; false for the in-memory fallback. */
  readonly persistent: boolean
}

/** Read `localStorage` without letting a security exception escape. */
export function acquireStorage(scope?: unknown): StorageLike | undefined {
  try {
    const target = (scope ?? globalThis) as { localStorage?: StorageLike }
    return target.localStorage ?? undefined
  } catch {
    return undefined
  }
}

function parsePreferences(raw: string | null): Preferences {
  if (raw === null) return DEFAULT_PREFERENCES
  try {
    const value: unknown = JSON.parse(raw)
    if (typeof value !== 'object' || value === null) return DEFAULT_PREFERENCES
    const record = value as Record<string, unknown>
    if (
      typeof record.enabled !== 'boolean' ||
      typeof record.sound !== 'boolean' ||
      typeof record.system !== 'boolean'
    ) {
      return DEFAULT_PREFERENCES
    }
    return { enabled: record.enabled, sound: record.sound, system: record.system }
  } catch {
    return DEFAULT_PREFERENCES
  }
}

/** Build the preference store over an optional page store. */
export function createPreferences(storage: StorageLike | undefined): PreferenceStore {
  let current = DEFAULT_PREFERENCES
  if (storage !== undefined) {
    try {
      current = parsePreferences(storage.getItem(PREFERENCES_KEY))
    } catch {
      current = DEFAULT_PREFERENCES
    }
  }
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => current,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set(name, value) {
      if (current[name] === value) return
      current = { ...current, [name]: value }
      if (storage !== undefined) {
        try {
          storage.setItem(PREFERENCES_KEY, JSON.stringify(current))
        } catch {
          // The in-memory value still applies for this page.
        }
      }
      for (const listener of listeners) listener()
    },
    persistent: storage !== undefined,
  }
}
