import { describe, expect, it } from 'vitest'
import {
  acquireStorage,
  createPreferences,
  DEFAULT_PREFERENCES,
  PREFERENCES_KEY,
  type StorageLike,
} from '../src/client/preferences.ts'

function storage(initial: Record<string, string> = {}): StorageLike & {
  readonly values: Record<string, string>
} {
  const values: Record<string, string> = { ...initial }
  return {
    values,
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => {
      values[key] = value
    },
  }
}

describe('preferences', () => {
  it('defaults all three switches on with no stored value', () => {
    const store = createPreferences(storage())
    expect(store.getSnapshot()).toEqual({ enabled: true, sound: true, system: true })
  })

  it('resets a malformed or partial stored value', () => {
    for (const raw of ['not json', '[]', '{"enabled":false}', '{"enabled":"yes"}']) {
      const store = createPreferences(storage({ [PREFERENCES_KEY]: raw }))
      expect(store.getSnapshot()).toEqual(DEFAULT_PREFERENCES)
    }
  })

  it('restores a stored value and persists a change', () => {
    const page = storage({
      [PREFERENCES_KEY]: '{"enabled":false,"sound":true,"system":false}',
    })
    const store = createPreferences(page)
    expect(store.getSnapshot()).toEqual({ enabled: false, sound: true, system: false })
    store.set('sound', false)
    expect(store.getSnapshot().sound).toBe(false)
    expect(JSON.parse(page.values[PREFERENCES_KEY] ?? '{}')).toEqual({
      enabled: false,
      sound: false,
      system: false,
    })
    expect(createPreferences(page).getSnapshot().sound).toBe(false)
  })

  it('keeps the in-memory value when the write throws', () => {
    const page: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota')
      },
    }
    const store = createPreferences(page)
    store.set('sound', false)
    expect(store.getSnapshot().sound).toBe(false)
    expect(store.persistent).toBe(true)
  })

  it('falls back to the in-memory defaults when acquiring the store throws', () => {
    const throwing = Object.defineProperty({}, 'localStorage', {
      get() {
        throw new Error('SecurityError')
      },
    })
    expect(acquireStorage(throwing)).toBeUndefined()
    const store = createPreferences(undefined)
    expect(store.persistent).toBe(false)
    store.set('system', false)
    expect(store.getSnapshot().system).toBe(false)
  })

  it('notifies subscribers once per real change', () => {
    const store = createPreferences(undefined)
    let calls = 0
    const unsubscribe = store.subscribe(() => {
      calls += 1
    })
    store.set('enabled', true)
    expect(calls).toBe(0)
    store.set('enabled', false)
    expect(calls).toBe(1)
    unsubscribe()
    store.set('enabled', true)
    expect(calls).toBe(1)
  })
})
