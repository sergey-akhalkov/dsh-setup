import { describe, expect, it, vi } from 'vitest'
import {
  type ComposerHandoff,
  createHandoff,
  createHandoffSource,
  type DraftToken,
} from '../../src/client/handoff.ts'

interface Binding {
  readonly sessionId: string
}

interface Harness {
  readonly ctx: { get(name: string): unknown }
  readonly append: ReturnType<typeof vi.fn>
  readonly setDraft: ReturnType<typeof vi.fn>
  readonly draft: () => string
  setDraftText(text: string): void
  closeSession(): void
  setCurrent(sessionId: string | undefined): void
  readonly currentListeners: Set<() => void>
}

function harness(initialDraft = '', sessionId: string | undefined = 's1'): Harness {
  let draft = initialDraft
  let current: string | undefined = sessionId
  let live = true
  const bindings = new Map<string, Binding>()
  const currentListeners = new Set<() => void>()
  const listListeners = new Set<() => void>()
  const setDraft = vi.fn((text: string) => {
    draft = text
  })
  const append = vi.fn(
    (binding: Binding, options: { readonly prompt: string; readonly whenDraftExists: string }) => {
      if (!live || binding.sessionId !== current) return 'blocked'
      // DSH appends one paragraph per line and the projection joins paragraphs
      // with a single newline; model that instead of inserting our own gaps.
      draft =
        draft === ''
          ? options.prompt
          : [...draft.split('\n'), ...options.prompt.split('\n')].join('\n')
      return 'applied'
    },
  )
  const binding = (id: string): Binding | undefined => {
    if (!live || id !== current) return undefined
    const found = bindings.get(id) ?? { sessionId: id }
    bindings.set(id, found)
    return found
  }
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
          binding,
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
            requestDraftInitialization: append,
          },
        }
      }
      return undefined
    },
  }
  return {
    ctx,
    append,
    setDraft,
    draft: () => draft,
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

function begunToken(handoff: ComposerHandoff): DraftToken {
  const begun = handoff.begin()
  if (!begun.ok) throw new Error(begun.reason)
  return begun.token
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
    expect(handoff.write('plan', { sessionId: 's1' })).toMatchObject({ ok: false })
    expect(setup.append).not.toHaveBeenCalled()
    expect(setup.setDraft).not.toHaveBeenCalled()
  })

  it('preserves an occupied composer and says so before confirming', () => {
    const setup = harness('my unsent message')
    const handoff = createHandoff(setup.ctx)
    const begun = handoff.begin()
    expect(begun).toMatchObject({ ok: true, existingDraft: 'my unsent message' })
    const token = begunToken(handoff)
    expect(handoff.write('THE PLAN', token)).toEqual({ ok: true, appended: true })
    expect(setup.append).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1' }), {
      prompt: '\nTHE PLAN',
      whenDraftExists: 'append',
    })
    expect(setup.setDraft).not.toHaveBeenCalled()
    expect(setup.draft()).toBe('my unsent message\n\nTHE PLAN')
  })

  it('writes the plan alone into an empty composer', () => {
    const setup = harness('')
    const handoff = createHandoff(setup.ctx)
    expect(handoff.write('THE PLAN', begunToken(handoff))).toEqual({ ok: true, appended: false })
    expect(setup.draft()).toBe('THE PLAN')
    expect(setup.setDraft).not.toHaveBeenCalled()
  })

  it('keeps a whitespace-only draft instead of discarding it', () => {
    const setup = harness('   ')
    const handoff = createHandoff(setup.ctx)
    expect(handoff.write('THE PLAN', begunToken(handoff))).toEqual({ ok: true, appended: true })
    expect(setup.draft()).toBe('   \n\nTHE PLAN')
  })

  it('lands directly after an existing trailing newline without a second blank line', () => {
    const setup = harness('text\n')
    const handoff = createHandoff(setup.ctx)
    expect(handoff.write('THE PLAN', begunToken(handoff))).toEqual({ ok: true, appended: true })
    expect(setup.draft()).toBe('text\n\nTHE PLAN')
  })

  it('keeps a reference chip because it appends the editor document', () => {
    const setup = harness('see @file.txt')
    const handoff = createHandoff(setup.ctx)
    expect(handoff.write('THE PLAN', begunToken(handoff))).toEqual({ ok: true, appended: true })
    expect(setup.append).toHaveBeenCalledTimes(1)
    expect(setup.setDraft).not.toHaveBeenCalled()
    expect(setup.draft()).toContain('see @file.txt')
  })

  it('does not write when the session closes between confirmation and write', () => {
    const setup = harness('')
    const handoff = createHandoff(setup.ctx)
    const token = begunToken(handoff)
    setup.closeSession()
    const result = handoff.write('THE PLAN', token)
    expect(result.ok).toBe(false)
    expect(setup.append).not.toHaveBeenCalled()
  })

  it('does not write to a different session that became current', () => {
    const setup = harness('', 'a')
    const handoff = createHandoff(setup.ctx)
    const token = begunToken(handoff)
    setup.setCurrent('b')
    const result = handoff.write('THE PLAN', token)
    expect(result.ok).toBe(false)
    expect(setup.append).not.toHaveBeenCalled()
    expect(setup.setDraft).not.toHaveBeenCalled()
  })

  it('reports a blocked or failed append without claiming success', () => {
    const setup = harness('')
    const handoff = createHandoff(setup.ctx)
    setup.append.mockReturnValueOnce('blocked')
    expect(handoff.write('THE PLAN', begunToken(handoff))).toMatchObject({ ok: false })
    expect(setup.append).toHaveBeenCalledTimes(1)
    setup.append.mockImplementationOnce(() => {
      throw new Error('composer unavailable')
    })
    expect(handoff.write('THE PLAN', begunToken(handoff))).toEqual({
      ok: false,
      reason: 'composer unavailable',
    })
  })

  it('reports the opening binding lost when another session becomes current', () => {
    const setup = harness('', 'a')
    const handoff = createHandoff(setup.ctx)
    const source = createHandoffSource(setup.ctx, handoff)
    const listener = vi.fn()
    const unsubscribe = source.subscribe(listener)
    expect(source.getSnapshot().available).toBe(true)
    const token = begunToken(handoff)
    setup.setCurrent('b')
    expect(source.getSnapshot().available).toBe(false)
    expect(listener).toHaveBeenCalled()
    expect(handoff.write('THE PLAN', token).ok).toBe(false)
    handoff.cancel(token)
    expect(source.getSnapshot().available).toBe(true)
    unsubscribe()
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
