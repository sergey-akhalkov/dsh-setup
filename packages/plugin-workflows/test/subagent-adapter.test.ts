import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SubagentRuntime } from '@deepseek-ai/dsh-subagent'
import { afterEach, describe, expect, it } from 'vitest'
import { classifyFailure } from '../src/host/review-queue.ts'
import {
  type ReviewRoleEntry,
  restoreReviewRoleThread,
  writeReviewRole,
} from '../src/host/review-roles.ts'
import { hostSubagentRunner } from '../src/host/subagent-adapter.ts'

interface Captured {
  spec: Record<string, unknown>
  disposed: number
}

function fakeRuntime(
  captured: Captured,
  result: Promise<{
    stopReason: string
    output: Array<{ type: string; text: string }>
    diagnostic?: string
  }>,
): SubagentRuntime {
  return {
    getProvider: () => ({ name: 'codex-subagent', capabilities: { agentOptions: true } }),
    startActivation: async (spec: Record<string, unknown>) => {
      captured.spec = spec
      return {
        childId: 'child-1',
        name: 'child',
        result,
        dispose: async () => {
          captured.disposed += 1
        },
      }
    },
  } as unknown as SubagentRuntime
}

const agent = { session: { id: 'session-1' } } as unknown as Agent

describe('host subagent adapter', () => {
  it('forwards the label, provider options, cwd, and delivery', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: 'the verdict' }],
        }),
      ),
      agent,
    )
    const result = await runner.run({
      provider: 'codex-subagent',
      prompt: 'prompt',
      reviewer: 'codex',
      label: 'delegation:task-review',
      delivery: 'parent',
      cwd: '/snapshot',
      model: 'gpt-6-astra',
      reasoningEffort: 'xhigh',
      agentOptions: { maxTokens: 10 },
    })
    expect(result).toMatchObject({ childId: 'child-1', completed: true, text: 'the verdict' })
    expect(captured.spec.label).toBe('delegation:task-review')
    expect(captured.spec.delivery).toBe('parent')
    expect(captured.spec.cwd).toBe('/snapshot')
    expect(captured.spec.agentOptions).toEqual({
      maxTokens: 10,
      model: 'gpt-6-astra',
      reasoningEffort: 'xhigh',
    })
    expect(captured.disposed).toBe(0)
  })

  it('forwards trusted provider thread metadata when the activation exposes it', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: 'the verdict' }],
          threadId: 'thread-1',
          threadReuse: 'resumed',
        } as never),
      ),
      agent,
    )
    const result = await runner.run({ provider: 'codex-subagent', prompt: 'prompt' })
    expect(result.threadId).toBe('thread-1')
    expect(result.threadReuse).toBe('resumed')
  })

  it('drops malformed thread metadata from a runtime that exposes none', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: 'the verdict' }],
          threadId: 7,
          threadReuse: 'reused',
        } as never),
      ),
      agent,
    )
    const result = await runner.run({ provider: 'codex-subagent', prompt: 'prompt' })
    expect(result.threadId).toBeUndefined()
    expect(result.threadReuse).toBeUndefined()
  })

  it('omits whitespace-only thread evidence the record validator would reject', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: 'the verdict' }],
          threadId: '   ',
          threadReuse: 'created',
        } as never),
      ),
      agent,
    )
    const result = await runner.run({ provider: 'codex-subagent', prompt: 'prompt' })
    expect(result.threadId).toBeUndefined()
    expect(result.threadReuse).toBeUndefined()
  })

  it('preserves a nonblank provider handle verbatim', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        Promise.resolve({
          stopReason: 'completed',
          output: [{ type: 'text', text: 'the verdict' }],
          threadId: ' thread-7 ',
          threadReuse: 'resumed',
        } as never),
      ),
      agent,
    )
    const result = await runner.run({ provider: 'codex-subagent', prompt: 'prompt' })
    expect(result.threadId).toBe(' thread-7 ')
    expect(result.threadReuse).toBe('resumed')
  })

  it('disposes a published activation when the caller times out', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    let resolveResult: (value: {
      stopReason: string
      output: Array<{ type: string; text: string }>
    }) => void = () => undefined
    const pending = new Promise<{
      stopReason: string
      output: Array<{ type: string; text: string }>
    }>((resolve) => {
      resolveResult = resolve
    })
    const runner = hostSubagentRunner(fakeRuntime(captured, pending), agent)
    const controller = new AbortController()
    const running = runner.run({ provider: 'codex-subagent', prompt: 'prompt' }, controller.signal)
    await new Promise((resolve) => setTimeout(resolve, 10))
    controller.abort()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(captured.disposed).toBe(1)
    resolveResult({ stopReason: 'cancelled', output: [] })
    const result = await running
    expect(result.completed).toBe(false)
  })

  it('waits for the disposed child before releasing teardown', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(
        captured,
        new Promise(() => {
          // A cancelled child never completes; disposal is the only cleanup.
        }),
      ),
      agent,
    )
    const controller = new AbortController()
    void runner.run({ provider: 'codex-subagent', prompt: 'prompt' }, controller.signal)
    await new Promise((resolve) => setTimeout(resolve, 10))
    controller.abort()
    await runner.waitForTeardown?.()
    expect(captured.disposed).toBe(1)
  })
  it('disposes an activation published after the abort already fired', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    const runner = hostSubagentRunner(
      fakeRuntime(captured, Promise.resolve({ stopReason: 'completed', output: [] })),
      agent,
    )
    const controller = new AbortController()
    controller.abort()
    await runner.run({ provider: 'codex-subagent', prompt: 'prompt' }, controller.signal)
    expect(captured.disposed).toBe(1)
  })
})

describe('missing provider diagnostic', () => {
  it('names the reviewer, provider, and the config to change', async () => {
    const runtime = { getProvider: () => undefined } as unknown as SubagentRuntime
    const runner = hostSubagentRunner(runtime, agent)
    await expect(
      runner.run({ provider: 'absent', prompt: 'prompt', reviewer: 'codex' }),
    ).rejects.toThrow(/review target "codex" \(provider "absent"\).*reviewers\.codex\.provider/u)
  })
})

describe('adapter start and teardown signals', () => {
  it('reports a start failure through awaitStart and classifies it', async () => {
    const runtime = {
      getProvider: () => ({ name: 'codex-subagent', capabilities: { agentOptions: true } }),
      startActivation: async () => {
        throw new Error('permission denied: reviewer is not authorized')
      },
    } as unknown as SubagentRuntime
    const runner = hostSubagentRunner(runtime, agent)
    const running = runner.run({ provider: 'codex-subagent', prompt: 'prompt', reviewer: 'codex' })
    const startError = await runner.awaitStart?.().catch((error: unknown) => error)
    expect(startError).toBeInstanceOf(Error)
    expect(classifyFailure(startError, 'start')).toMatchObject({
      failureClass: 'permission',
      transient: false,
    })
    await expect(running).rejects.toThrow(/could not start: permission denied/)
  })

  it('resolves awaitStart only after the activation is published', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    let publish: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      publish = resolve
    })
    const runtime = {
      getProvider: () => ({ name: 'codex-subagent', capabilities: { agentOptions: true } }),
      startActivation: async (spec: Record<string, unknown>) => {
        captured.spec = spec
        await gate
        return {
          childId: 'child-1',
          name: 'child',
          result: Promise.resolve({ stopReason: 'completed', output: [] }),
          dispose: async () => undefined,
        }
      },
    } as unknown as SubagentRuntime
    const runner = hostSubagentRunner(runtime, agent)
    const running = runner.run({ provider: 'codex-subagent', prompt: 'prompt' })
    let started = false
    void runner.awaitStart?.().then(() => {
      started = true
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(started).toBe(false)
    publish?.()
    await runner.awaitStart?.()
    expect(started).toBe(true)
    await running
  })

  it('preserves a dispose failure and retries it until teardown confirms', async () => {
    const captured: Captured = { spec: {}, disposed: 0 }
    let failures = 2
    const runtime = {
      getProvider: () => ({ name: 'codex-subagent', capabilities: { agentOptions: true } }),
      startActivation: async () => ({
        childId: 'child-1',
        name: 'child',
        result: new Promise(() => undefined),
        dispose: async () => {
          captured.disposed += 1
          if (failures > 0) {
            failures -= 1
            throw new Error('teardown unconfirmed')
          }
        },
      }),
    } as unknown as SubagentRuntime
    const runner = hostSubagentRunner(runtime, agent)
    const controller = new AbortController()
    void runner.run({ provider: 'codex-subagent', prompt: 'prompt' }, controller.signal)
    await new Promise((resolve) => setTimeout(resolve, 10))
    controller.abort()
    await new Promise((resolve) => setTimeout(resolve, 10))
    await expect(runner.waitForTeardown?.()).rejects.toThrow(/teardown unconfirmed/)
    await expect(runner.waitForTeardown?.()).resolves.toBeUndefined()
    expect(captured.disposed).toBe(3)
    await expect(runner.waitForTeardown?.()).resolves.toBeUndefined()
    expect(captured.disposed).toBe(3)
  })
})

/* ------------------------------------------------------------------ */
/* Durable per-unit review roles                                       */
/* ------------------------------------------------------------------ */

interface RoleRunResult {
  stopReason: string
  output: Array<{ type: string; text: string }>
}

interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle
    reject = fail
  })
  return { promise, resolve, reject }
}

interface RoleRound {
  readonly spec: Record<string, unknown>
  readonly childId: string
  readonly result: Deferred<RoleRunResult>
}

function roleRuntime(
  options: {
    failSend?: string
    failCode?: string
    holdSend?: boolean
    admitSend?: Promise<void>
    writeThread?: boolean
  } = {},
) {
  let next = 0
  let disposed = 0
  const rounds: RoleRound[] = []
  const sent: Array<{ target: string; text: string }> = []
  const sendRequests: string[] = []
  const interrupts: string[] = []
  const runtime = {
    getProvider: () => ({
      name: 'spawn',
      capabilities: { agentOptions: true },
      prepareContinuable: async () => undefined,
    }),
    startActivation: async (spec: Record<string, unknown>) => {
      next += 1
      const childId = `child-${String(next)}`
      const result = deferred<RoleRunResult>()
      const cwd = String(spec.cwd)
      if (options.writeThread !== false) {
        await mkdir(join(cwd, '.dsh', 'delegation'), { recursive: true })
        await writeFile(
          join(cwd, '.dsh', 'delegation', 'codex-visible-threads.json'),
          `${JSON.stringify({
            version: 1,
            threads: [
              {
                sessionId: childId,
                threadId: `thread-${String(next)}`,
                cwd,
                sandbox: 'read-only',
                model: null,
                effort: null,
                timestamp: '2026-12-05T00:00:00.000Z',
              },
            ],
          })}\n`,
          'utf8',
        )
      }
      rounds.push({ spec, childId, result })
      return {
        childId,
        name: `agent-${String(next)}`,
        result: result.promise,
        dispose: async () => {
          disposed += 1
        },
      }
    },
    sendMessage: async (
      _sender: unknown,
      target: unknown,
      content: Array<{ type: string; text: string }>,
      sendOptions: { signal: AbortSignal },
    ) => {
      sendRequests.push(String(target))
      if (options.admitSend !== undefined) await options.admitSend
      if (options.failSend !== undefined) {
        const error = new Error(options.failSend) as Error & { code?: string }
        if (options.failCode !== undefined) error.code = options.failCode
        throw error
      }
      sent.push({ target: String(target), text: content.map((block) => block.text).join('\n') })
      if (options.holdSend === true) {
        // A real cold resume can be aborted while it waits for the child lock.
        await new Promise<void>((_resolve, reject) => {
          if (sendOptions.signal.aborted) {
            reject(new Error('aborted before acceptance'))
            return
          }
          sendOptions.signal.addEventListener(
            'abort',
            () => reject(new Error('aborted before acceptance')),
            { once: true },
          )
        })
      }
      return 'message-1'
    },
    interrupt: (target: unknown) => {
      interrupts.push(String(target))
    },
  }
  return {
    runtime: runtime as unknown as SubagentRuntime,
    rounds,
    sent,
    sendRequests,
    interrupts,
    disposed: () => disposed,
  }
}

function roleAgent(id: string) {
  const listeners = new Set<(info: unknown) => void>()
  const value = {
    id,
    session: { id },
    ctx: {
      on: (_name: string, listener: (info: unknown) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
  }
  return {
    agent: value as unknown as Agent,
    end: (info: unknown): void => {
      for (const listener of [...listeners]) listener(info)
    },
  }
}

async function until(check: () => boolean): Promise<void> {
  for (let index = 0; index < 400; index += 1) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('the test condition was not reached')
}

const roleRoots: string[] = []

afterEach(async () => {
  for (const root of roleRoots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function roleFixture(): Promise<{ workspace: string; cwd: string }> {
  const workspace = await mkdtemp(join(tmpdir(), 'workflows-role-'))
  roleRoots.push(workspace)
  const cwd = join(workspace, '.dsh', 'workflows', 'snapshots', 'review-unit')
  await mkdir(cwd, { recursive: true })
  return { workspace, cwd }
}

function roleRequest(
  fixture: { workspace: string; cwd: string },
  overrides: Record<string, unknown> = {},
) {
  return {
    provider: 'spawn',
    prompt: 'round prompt',
    reviewer: 'codex',
    label: 'delegation:task-review',
    // A profile may resolve caller delivery; a review role child is cataloged.
    delivery: 'caller' as const,
    cwd: fixture.cwd,
    role: { workspace: fixture.workspace, unit: 'review:auth:whole:spec' },
    model: 'gpt-6.2-astra',
    reasoningEffort: 'xhigh',
    agentOptions: { provider: 'codex-cli' },
    ...overrides,
  }
}

async function roleStore(workspace: string): Promise<{ roles: Array<Record<string, unknown>> }> {
  return JSON.parse(
    await readFile(join(workspace, '.dsh', 'workflows', 'review-roles.json'), 'utf8'),
  ) as { roles: Array<Record<string, unknown>> }
}

function visibleThreads(cwd: string): Promise<{ threads: Array<Record<string, unknown>> }> {
  return readFile(join(cwd, '.dsh', 'delegation', 'codex-visible-threads.json'), 'utf8').then(
    (text) => JSON.parse(text) as { threads: Array<Record<string, unknown>> },
  )
}

describe('durable review roles', () => {
  it('continues one unit child and its thread across a rebuilt checkout', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const firstRunner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = firstRunner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    expect(fake.rounds[0]?.spec.delivery).toBe('parent')
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'verdict one' }],
    })
    expect(await first).toMatchObject({
      childId: 'child-1',
      completed: true,
      text: 'verdict one',
    })
    await firstRunner.waitForTeardown?.()
    expect(fake.disposed()).toBe(1)
    const stored = await roleStore(fixture.workspace)
    expect(stored.roles).toHaveLength(1)
    expect(stored.roles[0]).toMatchObject({
      unit: 'review:auth:whole:spec',
      reviewer: 'codex',
      owner: 'session-1',
      childId: 'child-1',
      thread: { threadId: 'thread-1' },
    })

    // The disposable checkout is removed between rounds and rebuilt.
    await rm(join(fixture.cwd, '.dsh'), { recursive: true, force: true })
    // A fresh runner holds no in-memory state: the store is the only seam.
    const secondRunner = hostSubagentRunner(fake.runtime, identity.agent)
    const second = secondRunner.run(roleRequest(fixture, { prompt: 'round two' }))
    await until(() => fake.sent.length === 1)
    expect(fake.sent[0]).toMatchObject({ target: 'child-1', text: 'round two' })
    expect((await visibleThreads(fixture.cwd)).threads[0]).toMatchObject({
      sessionId: 'child-1',
      threadId: 'thread-1',
    })
    identity.end({
      id: 'child-1',
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'verdict two' }],
    })
    // The cached mapping drove the restore, but a native continuation cannot
    // prove the turn's thread: the result carries no confirmed thread fields.
    expect(await second).toEqual({
      childId: 'child-1',
      completed: true,
      text: 'verdict two',
    })
    expect(fake.rounds).toHaveLength(1)
  })

  it('does not overwrite a shared thread map it cannot read', async () => {
    const fixture = await roleFixture()
    const mapPath = join(fixture.cwd, '.dsh', 'delegation', 'codex-visible-threads.json')
    // A directory makes the map read fail with a non-ENOENT error.
    await mkdir(mapPath, { recursive: true })
    await expect(
      restoreReviewRoleThread(fixture.cwd, {
        sessionId: 'child-1',
        threadId: 'thread-1',
        cwd: fixture.cwd,
        sandbox: 'read-only',
        model: null,
        effort: null,
        timestamp: '2026-12-05T00:00:00.000Z',
      }),
    ).resolves.toBeUndefined()
    expect((await stat(mapPath)).isDirectory()).toBe(true)
  })

  it('starts a fresh child when the reviewer configuration changes', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const second = runner.run(roleRequest(fixture, { model: 'other-model' }))
    await until(() => fake.rounds.length === 2)
    expect(fake.sent).toHaveLength(0)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    await second
    await runner.waitForTeardown?.()
    const stored = await roleStore(fixture.workspace)
    expect(stored.roles).toHaveLength(1)
    expect(stored.roles[0]).toMatchObject({ childId: 'child-2' })
  })

  it('starts fresh for a different unit and runs both units in parallel', async () => {
    const first = await roleFixture()
    const second = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const unitA = runner.run(
      roleRequest(first, { role: { workspace: first.workspace, unit: 'review:auth:task:one' } }),
    )
    const unitB = runner.run(
      roleRequest(second, { role: { workspace: first.workspace, unit: 'review:auth:task:two' } }),
    )
    await until(() => fake.rounds.length === 2)
    // Two units start concurrently; key each round by its own checkout rather
    // than by the order the fake recorded them.
    const roundA = fake.rounds.find((round) => round.spec.cwd === first.cwd)
    const roundB = fake.rounds.find((round) => round.spec.cwd === second.cwd)
    if (roundA === undefined || roundB === undefined) throw new Error('test rounds missing')
    roundA.result.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'a1' }] })
    roundB.result.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'b1' }] })
    expect(await unitA).toMatchObject({ childId: roundA.childId, text: 'a1' })
    expect(await unitB).toMatchObject({ childId: roundB.childId, text: 'b1' })
    await runner.waitForTeardown?.()

    // The later round of each unit continues its own child, in parallel.
    const againA = runner.run(
      roleRequest(first, {
        prompt: 'a2',
        role: { workspace: first.workspace, unit: 'review:auth:task:one' },
      }),
    )
    const againB = runner.run(
      roleRequest(second, {
        prompt: 'b2',
        role: { workspace: first.workspace, unit: 'review:auth:task:two' },
      }),
    )
    await until(() => fake.sent.length === 2)
    expect(fake.sent.map((entry) => entry.target).sort()).toEqual(
      [roundA.childId, roundB.childId].sort(),
    )
    identity.end({
      id: roundA.childId,
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'a2' }],
    })
    identity.end({
      id: roundB.childId,
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'b2' }],
    })
    expect(await againA).toMatchObject({ childId: roundA.childId, text: 'a2' })
    expect(await againB).toMatchObject({ childId: roundB.childId, text: 'b2' })
  })

  it('never continues another root session’s child', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const first = hostSubagentRunner(fake.runtime, roleAgent('session-1').agent)
    const started = first.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await started
    await first.waitForTeardown?.()
    const other = hostSubagentRunner(fake.runtime, roleAgent('session-2').agent)
    const second = other.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 2)
    expect(fake.sent).toHaveLength(0)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    await second
    await other.waitForTeardown?.()
    // Both roots keep their own durable entry for the same unit.
    const roles = (await roleStore(fixture.workspace)).roles
    expect(roles).toHaveLength(2)
    expect(roles.map((role) => `${String(role.owner)}:${String(role.childId)}`).sort()).toEqual([
      'session-1:child-1',
      'session-2:child-2',
    ])
  })

  it('starts fresh when the role store entry is missing', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const started = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await started
    await runner.waitForTeardown?.()
    await rm(join(fixture.workspace, '.dsh', 'workflows', 'review-roles.json'), { force: true })
    const second = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 2)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    await second
    await runner.waitForTeardown?.()
    const roles = (await roleStore(fixture.workspace)).roles
    expect(roles).toHaveLength(1)
    expect(roles[0]).toMatchObject({ childId: 'child-2' })
  })

  it('starts fresh when the role store entry is corrupt', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const started = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await started
    await runner.waitForTeardown?.()
    await writeFile(
      join(fixture.workspace, '.dsh', 'workflows', 'review-roles.json'),
      '{not json',
      'utf8',
    )
    const second = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 2)
    expect(fake.sent).toHaveLength(0)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    await second
    await runner.waitForTeardown?.()
    expect((await roleStore(fixture.workspace)).roles[0]).toMatchObject({ childId: 'child-2' })
  })

  it('starts fresh when the review checkout path changes', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const started = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await started
    await runner.waitForTeardown?.()
    const moved = join(fixture.workspace, '.dsh', 'workflows', 'snapshots', 'review-unit-2')
    await mkdir(moved, { recursive: true })
    const second = runner.run(roleRequest({ ...fixture, cwd: moved }))
    await until(() => fake.rounds.length === 2)
    expect(fake.sent).toHaveLength(0)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    await second
    await runner.waitForTeardown?.()
    expect((await roleStore(fixture.workspace)).roles[0]).toMatchObject({ childId: 'child-2' })
  })

  it('starts a fresh child when the stored child cannot be continued', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime({
      failSend: 'subagent "child-1" has no supported continuation state',
      failCode: 'NOT_RESUMABLE',
    })
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const second = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 2)
    // The unusable child accepted no prompt; the fresh child took the round.
    expect(fake.sent).toHaveLength(0)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    expect(await second).toMatchObject({ childId: 'child-2', text: 'v2' })
    await runner.waitForTeardown?.()
    // The unusable entry is replaced by the child that actually ran.
    expect((await roleStore(fixture.workspace)).roles[0]).toMatchObject({ childId: 'child-2' })
  })

  it('fails the round and keeps the stored child on a capacity rejection', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime({
      failSend: 'subagent "child-1" is at capacity',
      failCode: 'ACTIVATION_LIMIT_REACHED',
    })
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const second = runner.run(roleRequest(fixture))
    await expect(second).rejects.toThrow(/at capacity/u)
    await expect(runner.awaitStart?.()).rejects.toThrow(/at capacity/u)
    // Capacity is not "unusable": no fresh row, no replaced entry.
    expect(fake.rounds).toHaveLength(1)
    expect((await roleStore(fixture.workspace)).roles[0]).toMatchObject({ childId: 'child-1' })
  })

  it('ignores a stale settlement that arrives before the prompt is accepted', async () => {
    const fixture = await roleFixture()
    const admit = deferred<void>()
    const fake = roleRuntime({ admitSend: admit.promise })
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const second = runner.run(roleRequest(fixture, { prompt: 'round two' }))
    await until(() => fake.sendRequests.length === 1)
    // A closing manual follow-up settles before the review prompt is admitted.
    identity.end({
      id: 'child-1',
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'stale follow-up' }],
    })
    admit.resolve()
    await until(() => fake.sent.length === 1)
    identity.end({
      id: 'child-1',
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'round two verdict' }],
    })
    expect(await second).toMatchObject({
      childId: 'child-1',
      completed: true,
      text: 'round two verdict',
    })
  })

  it('starts a fresh child when the stored codex-cli role has no thread entry', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime({ writeThread: false })
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    expect((await roleStore(fixture.workspace)).roles[0]).not.toHaveProperty('thread')
    const second = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 2)
    expect(fake.sent).toHaveLength(0)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    await second
    await runner.waitForTeardown?.()
    expect((await roleStore(fixture.workspace)).roles[0]).toMatchObject({ childId: 'child-2' })
  })

  it('starts fresh when the stored thread names another child', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const started = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await started
    await runner.waitForTeardown?.()
    const storePath = join(fixture.workspace, '.dsh', 'workflows', 'review-roles.json')
    const raw = JSON.parse(await readFile(storePath, 'utf8')) as {
      roles: Array<{ thread: { sessionId: string } }>
    }
    const role = raw.roles[0]
    if (role === undefined) throw new Error('test role missing')
    role.thread.sessionId = 'another-child'
    await writeFile(storePath, JSON.stringify(raw), 'utf8')
    const second = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 2)
    expect(fake.sent).toHaveLength(0)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    await second
    await runner.waitForTeardown?.()
  })

  it('starts fresh when the stored child is absent from its creator catalog', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime({
      failSend: 'subagent is absent from its creator catalog',
      failCode: 'UNAUTHORIZED',
    })
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const second = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 2)
    expect(fake.rounds[1]?.childId).toBe('child-2')
    fake.rounds[1]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v2' }],
    })
    expect(await second).toMatchObject({ childId: 'child-2', text: 'v2' })
    await runner.waitForTeardown?.()
  })

  it('never reports a resumed thread for a failed continuation round', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const second = runner.run(roleRequest(fixture))
    await until(() => fake.sent.length === 1)
    // The child fails before Codex reports a thread; the restored entry is not
    // proof that a resume happened.
    identity.end({ id: 'child-1', stopReason: 'error' })
    expect(await second).toEqual({ childId: 'child-1', completed: false })
  })

  it('settles a delegate-continued round on the owning root context', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const root = roleAgent('root-1')
    ;(fake.runtime as unknown as { rootOf?: () => unknown }).rootOf = () => root.agent
    const delegate = roleAgent('delegate-1')
    const runner = hostSubagentRunner(fake.runtime, delegate.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    // The role child is created under the owning root, so its settlement
    // notice reaches the root even after the starting delegate is gone.
    expect(fake.rounds[0]?.spec.parent).toBe(root.agent)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    // The unit is keyed to the root, so a delegate's later round reuses it.
    expect((await roleStore(fixture.workspace)).roles[0]).toMatchObject({ owner: 'root-1' })
    const second = runner.run(roleRequest(fixture, { prompt: 'round two' }))
    await until(() => fake.sent.length === 1)
    root.end({
      id: 'child-1',
      stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: 'round two verdict' }],
    })
    expect(await second).toMatchObject({ childId: 'child-1', text: 'round two verdict' })
  })

  it('does not replace the role store when it cannot be read', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'workflows-role-store-'))
    roleRoots.push(workspace)
    const storePath = join(workspace, '.dsh', 'workflows', 'review-roles.json')
    // A directory makes the read fail with a non-ENOENT error.
    await mkdir(storePath, { recursive: true })
    const entry: ReviewRoleEntry = {
      unit: 'review:unit',
      reviewer: 'codex',
      owner: 'session-1',
      provider: 'spawn',
      fingerprint: 'f',
      childId: 'child-1',
      name: 'agent-1',
      cwd: workspace,
      updatedAt: '2026-12-05T00:00:00.000Z',
    }
    await expect(writeReviewRole(workspace, entry)).resolves.toBeUndefined()
    expect((await stat(storePath)).isDirectory()).toBe(true)
  })

  it('releases teardown when an abort lands before the prompt is accepted', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime({ holdSend: true })
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const controller = new AbortController()
    const second = runner.run(roleRequest(fixture), controller.signal)
    await until(() => fake.sent.length === 1)
    // Teardown may start before admission settles; a rejected admission must
    // release it instead of waiting for a settlement that cannot arrive.
    const teardown = runner.waitForTeardown?.() ?? Promise.resolve()
    controller.abort()
    await expect(second).rejects.toThrow(/aborted before acceptance/u)
    await expect(teardown).resolves.toBeUndefined()
  })

  it('interrupts the continued child on abort and holds teardown for its settlement', async () => {
    const fixture = await roleFixture()
    const fake = roleRuntime()
    const identity = roleAgent('session-1')
    const runner = hostSubagentRunner(fake.runtime, identity.agent)
    const first = runner.run(roleRequest(fixture))
    await until(() => fake.rounds.length === 1)
    fake.rounds[0]?.result.resolve({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'v1' }],
    })
    await first
    await runner.waitForTeardown?.()
    const controller = new AbortController()
    const second = runner.run(roleRequest(fixture), controller.signal)
    await until(() => fake.sent.length === 1)
    controller.abort()
    expect(fake.interrupts).toEqual(['child-1'])
    const teardown = runner.waitForTeardown?.() ?? Promise.resolve()
    identity.end({
      id: 'child-1',
      stopReason: 'aborted',
      lastAssistantMessage: [{ type: 'text', text: 'partial' }],
    })
    await teardown
    expect(await second).toMatchObject({ childId: 'child-1', completed: false })
  })
})
