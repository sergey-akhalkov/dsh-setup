import { describe, expect, it, vi } from 'vitest'
import {
  appendDraft,
  type ComposerHandoff,
  createHandoff,
  createHandoffSource,
} from '../../src/client/handoff.ts'

interface Harness {
  readonly ctx: { get(name: string): unknown }
  readonly setDraft: ReturnType<typeof vi.fn>
  setDraftText(text: string): void
  closeSession(): void
  setCurrent(sessionId: string | undefined): void
  readonly currentListeners: Set<() => void>
}

function harness(initialDraft = '', sessionId: string | undefined = 's1'): Harness {
  let draft = initialDraft
  let current: string | undefined = sessionId
  let live = true
  const currentListeners = new Set<() => void>()
  const listListeners = new Set<() => void>()
  const setDraft = vi.fn((text: string) => {
    draft = text
  })
  const scope = (id: string) => (live && id === current ? { id } : undefined)
  const ctx = {
    get(name: string): unknown {
      if (name === 'uiSession') {
        return {
          adapter: {
            current: {
              getSnapshot: () => ({ key: current }),
              subscribe: (listener: () => void) => {
                currentListeners.add(listener)
                return () => currentListeners.delete(listener)
              },
            },
          },
        }
      }
      if (name === 'sessions') {
        return {
          scope,
          list: {
            getSnapshot: () => ({
              byId: current === undefined ? {} : { [current]: { retainedBy: { mainView: 1 } } },
            }),
            subscribe: (listener: () => void) => {
              listListeners.add(listener)
              return () => listListeners.delete(listener)
            },
          },
        }
      }
      if (name === 'conversation') {
        return {
          input: {
            for: () => ({
              state: { getSnapshot: () => ({ draft }) },
              setDraft,
            }),
          },
        }
      }
      return undefined
    },
  }
  return {
    ctx,
    setDraft,
    currentListeners,
    setDraftText: (text) => {
      draft = text
    },
    closeSession: () => {
      live = false
      current = undefined
      for (const listener of currentListeners) listener()
      for (const listener of listListeners) listener()
    },
    setCurrent: (id) => {
      current = id
      for (const listener of currentListeners) listener()
      for (const listener of listListeners) listener()
    },
  }
}

describe('composer handoff', () => {
  it('reports no live session at activation and writes nothing', () => {
    const setup = harness('', 's1')
    setup.closeSession()
    const handoff = createHandoff(setup.ctx)
    expect(handoff.availability().available).toBe(false)
    const begun = handoff.begin()
    expect(begun.ok).toBe(false)
    if (!begun.ok) expect(begun.reason).toContain('No live session')
    expect(handoff.write('plan')).toMatchObject({ ok: false })
    expect(setup.setDraft).not.toHaveBeenCalled()
  })

  it('preserves an occupied composer and says so before confirming', () => {
    const setup = harness('my unsent message')
    const handoff = createHandoff(setup.ctx)
    const begun = handoff.begin()
    expect(begun).toEqual({ ok: true, existingDraft: 'my unsent message' })
    expect(handoff.write('THE PLAN')).toEqual({ ok: true, appended: true })
    const written = setup.setDraft.mock.calls[0]?.[0]
    expect(written).toBe('my unsent message\n\nTHE PLAN')
    expect(written).toContain('my unsent message')
  })

  it('writes the plan alone into an empty composer', () => {
    const setup = harness('')
    const handoff = createHandoff(setup.ctx)
    expect(handoff.write('THE PLAN')).toEqual({ ok: true, appended: false })
    expect(setup.setDraft).toHaveBeenCalledWith('THE PLAN')
  })

  it('does not write when the session closes between confirmation and write', () => {
    const setup = harness('')
    const handoff = createHandoff(setup.ctx)
    expect(handoff.begin().ok).toBe(true)
    setup.closeSession()
    const result = handoff.write('THE PLAN')
    expect(result.ok).toBe(false)
    expect(setup.setDraft).not.toHaveBeenCalled()
  })

  it('reports a failed write without claiming success', () => {
    const setup = harness('')
    const handoff = createHandoff(setup.ctx)
    setup.setDraft.mockImplementation(() => {
      throw new Error('composer unavailable')
    })
    expect(handoff.write('THE PLAN')).toEqual({ ok: false, reason: 'composer unavailable' })
  })

  it('uses the event target for whitespace-only text', () => {
    expect(appendDraft('   ', 'plan')).toBe('plan')
    expect(appendDraft('text\n', 'plan')).toBe('text\n\nplan')
    expect(appendDraft('text', 'plan')).toBe('text\n\nplan')
  })

  it('publishes availability changes and stops on dispose', () => {
    const setup = harness('')
    const handoff: ComposerHandoff = createHandoff(setup.ctx)
    const source = createHandoffSource(setup.ctx, handoff)
    const listener = vi.fn()
    const unsubscribe = source.subscribe(listener)
    expect(source.getSnapshot().available).toBe(true)
    setup.closeSession()
    expect(source.getSnapshot().available).toBe(false)
    expect(listener).toHaveBeenCalled()
    source.dispose()
    unsubscribe()
    setup.setCurrent('s2')
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
