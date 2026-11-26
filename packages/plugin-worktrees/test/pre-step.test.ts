import { describe, expect, it } from 'vitest'
import { apply } from '../src/host/index.ts'

interface HookRuntime {
  readonly ctx: unknown
  readonly listeners: Map<string, (payload: unknown, next?: () => unknown) => unknown>
}

/** The services `apply` probes; no target is identified, so no repo is read. */
function hookRuntime(): HookRuntime {
  const listeners = new Map<string, (payload: unknown, next?: () => unknown) => unknown>()
  const ctx = {
    get: (name: string) =>
      name === 'agents'
        ? { list: () => [], get: () => undefined }
        : name === 'workingDirectory'
          ? {
              get: () => {
                throw new Error('no session directory')
              },
            }
          : name === 'connection'
            ? { fetch: { register: () => () => undefined } }
            : undefined,
    inject: (_deps: readonly string[], callback: (target: unknown) => void) => {
      callback(ctx)
      return () => undefined
    },
    effect: (callback: () => () => void) => {
      callback()
      return () => undefined
    },
    on: (event: string, listener: (payload: unknown, next?: () => unknown) => unknown) => {
      listeners.set(event, listener)
    },
  }
  return { ctx, listeners }
}

describe('plugin-worktrees serial hooks', () => {
  it('continues the agent/pre-step chain instead of dropping next()', () => {
    const runtime = hookRuntime()
    apply(runtime.ctx as never, { minIdleMinutes: 0 })
    const listener = runtime.listeners.get('agent/pre-step')
    expect(listener).toBeDefined()
    let nextCalled = false
    const result = listener?.({ agent: { session: { id: 'session-1' }, status: 'idle' } }, () => {
      nextCalled = true
      return { kind: 'continue' }
    })
    // A serial hook that returns undefined makes the agent loop read
    // `decision.kind` on undefined and fail the turn.
    expect(nextCalled).toBe(true)
    expect(result).toEqual({ kind: 'continue' })
  })
})
