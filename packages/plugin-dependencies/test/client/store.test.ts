import { describe, expect, it, vi } from 'vitest'
import { createDependenciesStore } from '../../src/client/store.ts'
import type { WireRow } from '../../src/client/wire.ts'

const row: WireRow = {
  id: 'a',
  name: 'A',
  group: 'bundled',
  shape: 'release',
  state: 'update',
  current: '1.0.0',
  target: '1.1.0',
  latest: '1.1.0',
  detail: 'detail',
  releaseAvailable: true,
  releaseUrl: null,
  presence: null,
  range: null,
  owner: { document: 'docs/a.md' },
  update: { class: 'edit', command: 'Edit {target}', followUp: [] },
  risk: 'risk',
}

const payload = {
  checkedAt: '2026-11-28T00:00:00.000Z',
  lastAttemptAt: '2026-11-28T00:00:00.000Z',
  lastAttemptFailed: false,
  degraded: false,
  rows: [row],
}

describe('dependency store', () => {
  it('shares one initial load and reads no network on a later load', async () => {
    const request = vi.fn(async () => payload)
    const store = createDependenciesStore(request)
    await Promise.all([store.load(), store.load()])
    expect(request).toHaveBeenCalledTimes(1)
    await store.load()
    expect(request).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot().phase).toBe('ready')
    expect(store.getSnapshot().data?.rows).toHaveLength(1)
  })

  it('starts one new request for an explicit refresh', async () => {
    const request = vi.fn(async (_refresh: boolean) => payload)
    const store = createDependenciesStore(request)
    await store.load()
    await store.refresh()
    expect(request).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[1]?.[0]).toBe(true)
  })

  it('keeps the previous snapshot when a later request fails', async () => {
    let fail = false
    const request = vi.fn(async () => {
      if (fail) throw new Error('network down')
      return payload
    })
    const store = createDependenciesStore(request)
    await store.load()
    fail = true
    await store.refresh()
    const state = store.getSnapshot()
    expect(state.data?.checkedAt).toBe(payload.checkedAt)
    expect(state.error).toBe('network down')
    expect(state.phase).toBe('ready')
  })

  it('enters the error state when the first request fails or is unreadable', async () => {
    const store = createDependenciesStore(async () => {
      throw new Error('no route')
    })
    await store.load()
    expect(store.getSnapshot().phase).toBe('error')
    expect(store.getSnapshot().error).toBe('no route')

    const undecodable = createDependenciesStore(async () => ({ rows: 'nope' }))
    await undecodable.load()
    expect(undecodable.getSnapshot().phase).toBe('error')
  })

  it('notifies subscribers on a completed check', async () => {
    const store = createDependenciesStore(async () => payload)
    const listener = vi.fn()
    store.subscribe(listener)
    await store.load()
    expect(listener).toHaveBeenCalled()
  })
})
