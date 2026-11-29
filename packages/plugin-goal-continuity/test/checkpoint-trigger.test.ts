import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CheckpointConfig } from '../lib/index.js'
import { CheckpointHarness, type CheckpointHarnessOptions } from './checkpoint-harness.js'
import { noticeText } from './harness.js'

/**
 * The substantial-pause trigger and the bounded checkpoint request. Detection
 * reads the session's committed tool results; the request is a non-waking steer
 * attributed to goal-continuity.
 */

/** One serial plan whose declared remedy is one lead edit. */
const SERIAL = {
  outcome: 'continue',
  lanes: [{ id: 'edit', owner: 'lead', scope: ['src/a.ts'], state: 'running' }],
  bottleneck: {
    id: 'guard-missing',
    owner: 'lead',
    action: 'lead_action',
    blockingLanes: ['edit'],
    targets: ['src/a.ts'],
  },
  next: 'finish the edit',
}

/** Execute the declared `lead_action` remedy of SERIAL. */
function remedy(harness: CheckpointHarness): void {
  const call = harness.toolCall('edit', { file_path: 'src/a.ts' })
  harness.toolResult(call, 'ok')
}

let cleanup: (() => Promise<void>) | undefined
const sharedWorkspaces: string[] = []

afterEach(async () => {
  await cleanup?.()
  cleanup = undefined
  for (const directory of sharedWorkspaces.splice(0)) {
    await rm(directory, { recursive: true, force: true })
  }
})

async function create(options: CheckpointHarnessOptions = {}): Promise<CheckpointHarness> {
  const created = await CheckpointHarness.create(options)
  cleanup = created.cleanup
  return created.harness
}

function addWorkingCalls(harness: CheckpointHarness, write = true): void {
  const calls = [
    ['read', { file_path: 'src/a.ts' }, false, 'ok'],
    ...(write
      ? ([
          ['edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' }, false, 'ok'],
        ] as const)
      : []),
    ['pwsh', { command: 'pnpm test' }, false, 'ok'],
    ['read', { file_path: 'src/missing.ts' }, true, 'ENOENT'],
  ] as const
  for (const [name, args, isError, text] of calls) {
    const callId = harness.toolCall(name, args)
    harness.toolResult(callId, text, isError)
  }
}

function workingTurn(harness: CheckpointHarness, write = true): void {
  harness.turnStart()
  addWorkingCalls(harness, write)
}

describe('substantial-pause trigger', () => {
  it('requires one checkpoint for a working turn', async () => {
    const harness = await create()
    workingTurn(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
  })

  it('requires no checkpoint for a read-only turn', async () => {
    const harness = await create()
    harness.turnStart()
    for (const path of ['a.ts', 'b.ts', 'c.ts', 'd.ts']) {
      const call = harness.toolCall('read', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('requires one checkpoint for a read-only turn when writes are not required', async () => {
    const harness = await create({ config: { checkpoint: { requireWrite: false } } })
    harness.turnStart()
    for (const path of ['a.ts', 'b.ts', 'c.ts', 'd.ts']) {
      const call = harness.toolCall('read', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
  })

  it('requires no checkpoint for a trivial turn', async () => {
    const harness = await create()
    harness.turnStart()
    const call = harness.toolCall('edit', { file_path: 'src/a.ts' })
    harness.toolResult(call, 'ok')
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('requires one checkpoint when a worker start replaces the write', async () => {
    const harness = await create()
    harness.turnStart()
    for (const path of ['a.ts', 'b.ts', 'c.ts']) {
      const call = harness.toolCall('read', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    const worker = harness.toolCall('subagent', { prompt: 'take the docs lane' })
    harness.toolResult(worker, 'started')
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
  })

  it('does not count a failed write as the required write', async () => {
    const harness = await create()
    harness.turnStart()
    for (const path of ['a.ts', 'b.ts', 'c.ts']) {
      const call = harness.toolCall('read', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    const edit = harness.toolCall('edit', { file_path: 'src/a.ts' })
    harness.toolResult(edit, 'file changed', true)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('honors a non-default minToolCalls', async () => {
    const harness = await create({ config: { checkpoint: { minToolCalls: 6 } } })
    workingTurn(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('requires no checkpoint when the last tool call is a pending question', async () => {
    const harness = await create()
    workingTurn(harness)
    const question = harness.toolCall('ask_user_question', { question: 'which lane?' })
    harness.toolResult(question, JSON.stringify({ pending: true, callId: question }))
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('requires an amendment checkpoint when the last tool call returned an answer', async () => {
    const harness = await create()
    workingTurn(harness)
    const question = harness.toolCall('ask_user_question', { question: 'which lane?' })
    harness.toolResult(question, JSON.stringify({ answers: [{ id: 'q1', selected: ['lane-a'] }] }))
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
  })

  it('requires no checkpoint for a subagent turn', async () => {
    const harness = await create({
      header: { origin: 'subagent', delegationDepth: 1, parentSession: 'root-agent' },
    })
    workingTurn(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('requires no checkpoint for an aborted turn', async () => {
    const harness = await create()
    workingTurn(harness)
    harness.turnEnd({ kind: 'aborted', reason: { kind: 'user' } })
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('requires no further checkpoint after one successful call', async () => {
    const harness = await create()
    workingTurn(harness)
    await harness.turnStopping()
    await harness.checkpoint(SERIAL)
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    expect(await harness.recordNames()).toEqual(['1.json'])
  })
})

describe('periodic mid-turn trigger', () => {
  async function steps(harness: CheckpointHarness, count: number, turn = 1): Promise<void> {
    for (let index = 0; index < count; index += 1) await harness.preStep(turn)
  }

  it('steers one request when a working root turn reaches the interval', async () => {
    const harness = await create({ config: { checkpoint: { stepInterval: 5 } } })
    workingTurn(harness)
    await steps(harness, 4)
    expect(harness.steers).toHaveLength(0)
    await steps(harness, 1)
    expect(harness.steers).toHaveLength(1)
    const text = noticeText(harness.steers[0] as never)
    expect(text).toContain('Work checkpoint required')
    expect(text).toContain('Steps: 5 of 5')
  })

  it('uses the default 40-step interval', async () => {
    const harness = await create()
    workingTurn(harness)
    await steps(harness, 39)
    expect(harness.steers).toHaveLength(0)
    await steps(harness, 1)
    expect(harness.steers).toHaveLength(1)
    expect(noticeText(harness.steers[0] as never)).toContain('Steps: 40 of 40')
  })

  it('does not steer within the interval of a checkpoint recorded at step 3', async () => {
    const harness = await create({ config: { checkpoint: { stepInterval: 5 } } })
    workingTurn(harness)
    await steps(harness, 3)
    expect(harness.steers).toHaveLength(0)
    await harness.checkpoint(SERIAL)
    // Steps 4-7 stay inside the checkpoint's interval; a trigger that anchored
    // only to the previous request would steer at step 5.
    await steps(harness, 4)
    expect(harness.steers).toHaveLength(0)
    await steps(harness, 1)
    expect(harness.steers).toHaveLength(1)
    expect(noticeText(harness.steers[0] as never)).toContain('Steps: 8 of 5')
  })

  it('requests once per interval across consecutive intervals', async () => {
    const harness = await create({ config: { checkpoint: { stepInterval: 5 } } })
    workingTurn(harness)
    await steps(harness, 5)
    expect(harness.steers).toHaveLength(1)
    // Steps 6-9 belong to the first interval: losing the steer anchor would
    // request on every step instead of once per interval.
    await steps(harness, 4)
    expect(harness.steers).toHaveLength(1)
    await steps(harness, 1)
    expect(harness.steers).toHaveLength(2)
    expect(noticeText(harness.steers[1] as never)).toContain('Steps: 10 of 5')
    // The next window repeats the same cadence.
    await steps(harness, 4)
    expect(harness.steers).toHaveLength(2)
  })

  it('steers a worker-only turn at the interval', async () => {
    const harness = await create({ config: { checkpoint: { stepInterval: 5 } } })
    harness.turnStart()
    // No edit/write at all: only the successful worker start can satisfy the
    // mid-turn eligibility check.
    const worker = harness.toolCall('subagent', { prompt: 'take the docs lane' })
    harness.toolResult(worker, 'started')
    await steps(harness, 5)
    expect(harness.steers).toHaveLength(1)
    const text = noticeText(harness.steers[0] as never)
    expect(text).toContain('Worker starts: subagent')
    expect(text).toContain('Steps: 5 of 5')
  })

  it('restarts the step count in a new turn', async () => {
    const harness = await create({ config: { checkpoint: { stepInterval: 5 } } })
    workingTurn(harness)
    await steps(harness, 4)
    expect(harness.steers).toHaveLength(0)
    harness.turnStart(2)
    const call = harness.toolCall('edit', { file_path: 'src/b.ts' })
    harness.toolResult(call, 'ok')
    // A counter that carried over from turn 1 would request on the first step.
    await steps(harness, 4, 2)
    expect(harness.steers).toHaveLength(0)
    await steps(harness, 1, 2)
    expect(harness.steers).toHaveLength(1)
    expect(noticeText(harness.steers[0] as never)).toContain('Steps: 5 of 5')
  })

  it('does not steer for a read-only turn', async () => {
    const harness = await create({ config: { checkpoint: { stepInterval: 5 } } })
    harness.turnStart()
    for (const path of ['a.ts', 'b.ts', 'c.ts', 'd.ts']) {
      const call = harness.toolCall('read', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    await steps(harness, 5)
    expect(harness.steers).toHaveLength(0)
  })

  it('steers a read-only turn when writes are not required', async () => {
    const harness = await create({
      config: { checkpoint: { requireWrite: false, stepInterval: 5 } },
    })
    harness.turnStart()
    for (const path of ['a.ts', 'b.ts', 'c.ts', 'd.ts']) {
      const call = harness.toolCall('read', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    await steps(harness, 5)
    expect(harness.steers).toHaveLength(1)
  })

  it('does not steer while the last tool call awaits the user', async () => {
    const harness = await create({ config: { checkpoint: { stepInterval: 5 } } })
    workingTurn(harness)
    const question = harness.toolCall('ask_user_question', { question: 'which lane?' })
    harness.toolResult(question, JSON.stringify({ pending: true, callId: question }))
    await steps(harness, 5)
    expect(harness.steers).toHaveLength(0)
  })

  it('does not steer a subagent turn', async () => {
    const harness = await create({
      config: { checkpoint: { stepInterval: 5 } },
      header: { origin: 'subagent', delegationDepth: 1, parentSession: 'root-agent' },
    })
    workingTurn(harness)
    await steps(harness, 5)
    expect(harness.steers).toHaveLength(0)
  })

  it('steers a goal round and leaves the goal unchanged', async () => {
    const harness = await create({
      config: { checkpoint: { stepInterval: 5 } },
      goal: {
        id: 'goal-1',
        revision: 1,
        objective: 'Ship the migration.',
        phase: 'active',
        maxGoalRounds: 256,
        roundsStarted: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        activation: 'armed',
      },
    })
    harness.turnStart()
    harness.goalMessage(1)
    const call = harness.toolCall('edit', { file_path: 'src/a.ts' })
    harness.toolResult(call, 'ok')
    await steps(harness, 5)
    expect(harness.steers).toHaveLength(1)
    expect(harness.goalCalls).toEqual([])
  })

  it('is a non-waking steer attributed to goal-continuity', async () => {
    const harness = await create({ config: { checkpoint: { stepInterval: 5 } } })
    workingTurn(harness)
    await steps(harness, 5)
    expect(harness.injected).toHaveLength(0)
    expect(harness.steers[0]?.source.kind).toBe('goal-continuity')
    const source = harness.steers[0]?.source as { form?: string } | undefined
    expect(source?.form).toBe('notice')
  })
})

describe('periodic notice with the gate retired', () => {
  /** The periodic-only path: every gate retired, the bounded request alone. */
  async function retired(overrides: CheckpointConfig = {}): Promise<CheckpointHarness> {
    return create({
      config: {
        checkpoint: { automation: false, periodic: true, stepInterval: 5, ...overrides },
      },
    })
  }

  async function steps(harness: CheckpointHarness, count: number, turn = 1): Promise<void> {
    for (let index = 0; index < count; index += 1) await harness.preStep(turn)
  }

  it('keeps the interval after a successful checkpoint', async () => {
    const harness = await retired()
    workingTurn(harness)
    await steps(harness, 3)
    await harness.checkpoint(SERIAL)
    // Steps 4-7 stay inside the checkpoint's interval; an anchor that ignored
    // it would steer at step 5.
    await steps(harness, 4)
    expect(harness.steers).toHaveLength(0)
    await steps(harness, 1)
    expect(harness.steers).toHaveLength(1)
    expect(noticeText(harness.steers[0] as never)).toContain('Steps: 8 of 5')
  })

  it('does not steer while the last tool call awaits the user', async () => {
    const harness = await retired()
    workingTurn(harness)
    const question = harness.toolCall('ask_user_question', { question: 'which lane?' })
    harness.toolResult(question, JSON.stringify({ pending: true, callId: question }))
    await steps(harness, 5)
    expect(harness.steers).toHaveLength(0)
  })

  it('does not steer a read-only turn while writes are required', async () => {
    const harness = await retired()
    harness.turnStart()
    for (const path of ['a.ts', 'b.ts', 'c.ts', 'd.ts']) {
      const call = harness.toolCall('read', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    await steps(harness, 5)
    expect(harness.steers).toHaveLength(0)
  })

  it('does not steer a subagent turn', async () => {
    const harness = await create({
      config: { checkpoint: { automation: false, periodic: true, stepInterval: 5 } },
      header: { origin: 'subagent', delegationDepth: 1, parentSession: 'root-agent' },
    })
    workingTurn(harness)
    for (let index = 0; index < 5; index += 1) await harness.preStep()
    expect(harness.steers).toHaveLength(0)
  })

  it('does not steer an idle agent', async () => {
    const harness = await retired()
    workingTurn(harness)
    ;(harness.agent as { status: string }).status = 'idle'
    await steps(harness, 5)
    expect(harness.steers).toHaveLength(0)
  })

  it('submits nothing once the turn aborted', async () => {
    const harness = await retired()
    workingTurn(harness)
    const stopped = new AbortController()
    stopped.abort()
    for (let index = 0; index < 5; index += 1) {
      await harness.preStep(1, harness.agent, stopped.signal)
    }
    expect(harness.steers).toHaveLength(0)
  })

  it('removes a queued request when the turn stops', async () => {
    const harness = await retired()
    workingTurn(harness)
    const turn = new AbortController()
    for (let index = 0; index < 5; index += 1) {
      await harness.preStep(1, harness.agent, turn.signal)
    }
    expect(harness.steers).toHaveLength(1)
    turn.abort()
    expect(harness.steers).toHaveLength(0)
    // The request leaves no record and no log.
    expect(await harness.recordNames()).toEqual([])
  })

  it('names both written groups and one advisory split', async () => {
    const harness = await retired()
    harness.turnStart()
    for (const path of ['src/a.ts', 'docs/b.md']) {
      const call = harness.toolCall('edit', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    await steps(harness, 5)
    expect(harness.steers).toHaveLength(1)
    const text = noticeText(harness.steers[0] as never)
    expect(text).toContain('Written groups: src, docs')
    expect(text).toContain('src and docs')
    expect(text).toContain('if they are independent')
    expect(text).toContain('keep the plan serial')
  })

  it('carries no suggestion after a worker start', async () => {
    const harness = await retired()
    harness.turnStart()
    const call = harness.toolCall('edit', { file_path: 'src/a.ts' })
    harness.toolResult(call, 'ok')
    const docs = harness.toolCall('edit', { file_path: 'docs/b.md' })
    harness.toolResult(docs, 'ok')
    const worker = harness.toolCall('subagent', { prompt: 'take the docs lane' })
    harness.toolResult(worker, 'started')
    await steps(harness, 5)
    const text = noticeText(harness.steers[0] as never)
    expect(text).toContain('Worker starts: subagent')
    expect(text).not.toContain('if they are independent')
  })

  it('makes no serial claim for one written group', async () => {
    const harness = await retired()
    harness.turnStart()
    for (const path of ['src/a.ts', 'src/b.ts']) {
      const call = harness.toolCall('edit', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    await steps(harness, 5)
    const text = noticeText(harness.steers[0] as never)
    expect(text).not.toContain('Written groups')
    expect(text).not.toContain('if they are independent')
  })

  it('carries no suggestion for a write-free turn', async () => {
    const harness = await retired({ requireWrite: false })
    harness.turnStart()
    for (const path of ['a.ts', 'b.ts', 'c.ts', 'd.ts']) {
      const call = harness.toolCall('read', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    await steps(harness, 5)
    const text = noticeText(harness.steers[0] as never)
    expect(text).not.toContain('Written groups')
    expect(text).not.toContain('if they are independent')
  })

  it('drops the suggestion first under the message bound', async () => {
    const harness = await retired({ maxMessageChars: 400 })
    harness.turnStart()
    for (const path of ['src/a.ts', 'docs/b.md']) {
      const call = harness.toolCall('edit', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    await steps(harness, 5)
    const text = noticeText(harness.steers[0] as never)
    expect(text.length).toBeLessThanOrEqual(400)
    expect(text).toContain('Written groups: src, docs')
    expect(text).toContain('- Tool calls: 2')
    expect(text).toContain('work_checkpoint:')
    expect(text).not.toContain('if they are independent')
  })
})

describe('checkpoint request', () => {
  it('asks for the current bottleneck and the next action that removes it', async () => {
    const harness = await create()
    workingTurn(harness)
    await harness.turnStopping()
    const text = noticeText(harness.steers[0] as never)
    expect(text).toContain('bottleneck')
    expect(text).toContain('next action')
  })

  it('names the tool-call count, the written paths, and worker starts', async () => {
    const harness = await create()
    workingTurn(harness)
    const worker = harness.toolCall('subagent', { prompt: 'take the docs lane' })
    harness.toolResult(worker, 'started')
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    const text = noticeText(harness.steers[0] as never)
    expect(text).toContain('Tool calls: 5')
    expect(text).toContain('src/a.ts')
    expect(text).toContain('Worker starts: subagent')
  })

  it('names the last shell command and its structured exit state', async () => {
    const harness = await create()
    harness.turnStart()
    addWorkingCalls(harness)
    const shell = harness.toolCall('pwsh', { command: 'pnpm check' })
    harness.toolResult(shell, '[exit code: 1]', true)
    await harness.turnStopping()
    const text = noticeText(harness.steers[0] as never)
    expect(text).toContain('Last shell: pwsh `pnpm check`')
    expect(text).toContain('Last shell exit: failed')
  })

  it('reads a nonzero exit as failed even when the result is not an error', async () => {
    const harness = await create()
    harness.turnStart()
    addWorkingCalls(harness)
    const shell = harness.toolCall('pwsh', { command: 'pnpm check' })
    harness.toolOutcome('pwsh', shell, {
      kind: 'foreground',
      exitCode: 1,
      signal: null,
      timedOut: false,
      aborted: false,
    })
    harness.toolResult(shell, 'typecheck failed', false)
    await harness.turnStopping()
    expect(noticeText(harness.steers[0] as never)).toContain('Last shell exit: failed')
  })

  it('never presents an unreadable shell result as success', async () => {
    const harness = await create()
    harness.turnStart()
    addWorkingCalls(harness)
    const shell = harness.toolCall('pwsh', { command: 'pnpm check' })
    harness.toolOutcome('pwsh', shell, undefined)
    harness.toolResult(shell, 'ok', false)
    await harness.turnStopping()
    expect(noticeText(harness.steers[0] as never)).toContain(
      'Last shell exit: exit state unreadable',
    )
  })

  it('treats malformed sandbox metadata as unreadable', async () => {
    const harness = await create()
    harness.turnStart()
    addWorkingCalls(harness)
    const shell = harness.toolCall('pwsh', { command: 'pnpm check' })
    harness.toolOutcome('pwsh', shell, {
      kind: 'foreground',
      exitCode: 0,
      signal: null,
      timedOut: false,
      aborted: false,
      sandbox: {},
    })
    harness.toolResult(shell, 'ok', false)
    await harness.turnStopping()
    expect(noticeText(harness.steers[0] as never)).toContain(
      'Last shell exit: exit state unreadable',
    )
  })

  it('names the last failed tool without its output', async () => {
    const harness = await create()
    harness.turnStart()
    for (const path of ['a.ts', 'b.ts', 'c.ts']) {
      const call = harness.toolCall('read', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    const write = harness.toolCall('edit', { file_path: 'src/a.ts' })
    harness.toolResult(write, 'ok')
    const failed = harness.toolCall('grep', { pattern: 'needle' })
    harness.toolResult(failed, 'FULL FAILED OUTPUT THAT MUST NOT LEAK', true)
    await harness.turnStopping()
    const text = noticeText(harness.steers[0] as never)
    expect(text).toContain('Last failed tool: grep')
    expect(text).not.toContain('FULL FAILED OUTPUT')
  })

  it('redacts machine paths and credentials before injection', async () => {
    const harness = await create()
    harness.turnStart()
    for (const path of ['a.ts', 'b.ts']) {
      const call = harness.toolCall('read', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    const machinePath = `${harness.workspace}\\src\\a.ts`
    const edit = harness.toolCall('edit', { file_path: machinePath })
    harness.toolResult(edit, 'ok')
    const shell = harness.toolCall('pwsh', { command: 'tok sk-abcdefgh12345678' })
    harness.toolResult(shell, 'ok')
    const flag = harness.toolCall('pwsh', { command: 'deploy --token EXAMPLE_SECRET_123' })
    harness.toolResult(flag, 'ok')
    await harness.turnStopping()
    const text = noticeText(harness.steers[0] as never)
    expect(text).not.toContain(harness.workspace)
    expect(text).not.toContain('sk-abcdefgh12345678')
    expect(text).not.toContain('EXAMPLE_SECRET_123')
    expect(text).toContain('[redacted]')
  })

  it('stays within maxMessageChars and keeps the questions', async () => {
    const harness = await create({ config: { checkpoint: { maxMessageChars: 200 } } })
    workingTurn(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    const text = noticeText(harness.steers[0] as never)
    expect(text.length).toBeLessThanOrEqual(200)
    expect(text).toContain('work_checkpoint:')
    expect(text).toContain('Refresh the plan; execute the remedy.')
  })

  it('names a lane whose state did not change and the bottleneck age', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(SERIAL)
    harness.turnStart(2)
    await harness.checkpoint(SERIAL)
    harness.turnStart(3)
    addWorkingCalls(harness)
    await harness.turnStopping(3)
    const text = noticeText(harness.steers[0] as never)
    expect(text).toContain('Stale lanes: edit (running, 2 checkpoints)')
    expect(text).toContain('Bottleneck age: 2')
  })

  it('names the actual stalled count above the threshold', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(SERIAL)
    await harness.checkpoint(SERIAL)
    await harness.checkpoint(SERIAL)
    harness.turnStart(2)
    addWorkingCalls(harness)
    await harness.turnStopping(2)
    const text = noticeText(harness.steers[0] as never)
    expect(text).toContain('Stale lanes: edit (running, 3 checkpoints)')
  })

  it('counts two checkpoints in one turn as two stalled checkpoints', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(SERIAL)
    await harness.checkpoint(SERIAL)
    harness.turnStart(2)
    addWorkingCalls(harness)
    await harness.turnStopping(2)
    const text = noticeText(harness.steers[0] as never)
    expect(text).toContain('Stale lanes: edit (running, 2 checkpoints)')
  })

  it('names every stale lane when the message budget permits', async () => {
    const harness = await create()
    const plan = {
      ...SERIAL,
      lanes: ['lane-a', 'lane-b', 'lane-c', 'lane-d'].map((id) => ({
        id,
        owner: `worker-${id}`,
        scope: [`src/${id}`],
        state: 'running',
      })),
    }
    harness.turnStart(1)
    await harness.checkpoint(plan)
    harness.turnStart(2)
    await harness.checkpoint(plan)
    harness.turnStart(3)
    addWorkingCalls(harness)
    await harness.turnStopping(3)
    const text = noticeText(harness.steers[0] as never)
    for (const id of ['lane-a', 'lane-b', 'lane-c', 'lane-d']) expect(text).toContain(id)
  })

  it('names no stale lane after a state change and resets the age with a new owner', async () => {
    const harness = await create()
    harness.turnStart(1)
    await harness.checkpoint(SERIAL)
    harness.turnStart(2)
    await harness.checkpoint({
      ...SERIAL,
      lanes: [{ id: 'edit', owner: 'lead', scope: ['src/a.ts'], state: 'done' }],
      bottleneck: { ...SERIAL.bottleneck, owner: 'lane-docs' },
    })
    harness.turnStart(3)
    addWorkingCalls(harness)
    await harness.turnStopping(3)
    const text = noticeText(harness.steers[0] as never)
    expect(text).not.toContain('Stale lanes')
    expect(text).toContain('Bottleneck age: 1')
  })

  it('is attributed to goal-continuity and is a non-waking steer', async () => {
    const harness = await create()
    workingTurn(harness)
    await harness.turnStopping()
    expect(harness.steers[0]?.source.kind).toBe('goal-continuity')
    const source = harness.steers[0]?.source as { form?: string } | undefined
    expect(source?.form).toBe('notice')
    expect(harness.injected).toHaveLength(0)
  })
})

describe('advice bound and path groups', () => {
  /** One close request for a turn that wrote two groups, the first expanded by redaction. */
  async function advise(maxMessageChars: number): Promise<string> {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-goal-advice-'))
    sharedWorkspaces.push(workspace)
    const harness = await create({ workspace, config: { checkpoint: { maxMessageChars } } })
    harness.turnStart()
    for (const path of ['a.ts', 'b.ts']) {
      const read = harness.toolCall('read', { file_path: path })
      harness.toolResult(read, 'ok')
    }
    for (const path of ['Bearer x/a.ts', 'docs/b.md']) {
      const call = harness.toolCall('edit', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    return noticeText(harness.steers[0] as never)
  }

  it('drops the advice whole when redaction pushes it past the bound', async () => {
    const wide = await advise(20_000)
    expect(wide).toContain('if they are independent')
    expect(wide).toContain('keep the plan serial')
    // One character tighter than the whole redacted request forces the advice
    // out; measuring before redaction would truncate the sentence instead.
    const bound = wide.length - 1
    const tight = await advise(bound)
    expect(tight.length).toBeLessThanOrEqual(bound)
    expect(tight).not.toContain('if they are independent')
    expect(tight).not.toContain('…')
    expect(tight).toContain('- Tool calls: 4')
    expect(tight).toContain('work_checkpoint:')
  })

  it('groups absolute workspace paths whatever their casing', async () => {
    const harness = await create()
    harness.turnStart()
    for (const path of ['a.ts', 'b.ts']) {
      const read = harness.toolCall('read', { file_path: path })
      harness.toolResult(read, 'ok')
    }
    const root = harness.workspace.replaceAll('\\', '/').toUpperCase()
    for (const path of [`${root}/src/a.ts`, `${root}/docs/b.md`]) {
      const call = harness.toolCall('edit', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    await harness.turnStopping()
    const text = noticeText(harness.steers[0] as never)
    expect(text).toContain('Written groups: src, docs')
    expect(text).toContain('src and docs')
    expect(text).not.toContain(harness.workspace)
  })

  it('groups external and parent-relative writes into one redacted group', async () => {
    const harness = await create()
    harness.turnStart()
    for (const path of ['a.ts', 'b.ts']) {
      const read = harness.toolCall('read', { file_path: path })
      harness.toolResult(read, 'ok')
    }
    // A sibling of the workspace: absolutely rooted, still outside it.
    const external = join(harness.workspace, '..', 'outside', 'a.ts')
    for (const path of [external, '../outside/b.ts', 'src/c.ts']) {
      const call = harness.toolCall('edit', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    await harness.turnStopping()
    const text = noticeText(harness.steers[0] as never)
    expect(text).toContain('Written groups: [path], src')
    expect(text).toContain('[path] and src')
    // An empty component would start the line and the sentence with nothing.
    expect(text).not.toContain('Written groups: ,')
    expect(text).not.toContain('Suggestion:  and')
  })

  it('keeps distinct groups under a root workspace', async () => {
    const harness = await create({ workspace: '/' })
    harness.turnStart()
    for (const path of ['a.ts', 'b.ts']) {
      const read = harness.toolCall('read', { file_path: path })
      harness.toolResult(read, 'ok')
    }
    for (const path of ['/src/a.ts', '/docs/b.md']) {
      const call = harness.toolCall('edit', { file_path: path })
      harness.toolResult(call, 'ok')
    }
    await harness.turnStopping()
    const text = noticeText(harness.steers[0] as never)
    expect(text).toContain('Written groups: src, docs')
    expect(text).toContain('src and docs')
  })

  it('keeps relative and mixed groups under a root workspace', async () => {
    const relative = await create({ workspace: '/' })
    relative.turnStart()
    for (const path of ['a.ts', 'b.ts']) {
      const read = relative.toolCall('read', { file_path: path })
      relative.toolResult(read, 'ok')
    }
    for (const path of ['src/a.ts', 'docs/b.md']) {
      const call = relative.toolCall('edit', { file_path: path })
      relative.toolResult(call, 'ok')
    }
    await relative.turnStopping()
    const text = noticeText(relative.steers[0] as never)
    expect(text).toContain('Written groups: src, docs')
    expect(text).toContain('src and docs')

    // A relative and an absolute write to the same group are one group.
    const mixed = await create({ workspace: '/' })
    mixed.turnStart()
    for (const path of ['a.ts', 'b.ts']) {
      const read = mixed.toolCall('read', { file_path: path })
      mixed.toolResult(read, 'ok')
    }
    for (const path of ['/src/a.ts', 'src/b.ts']) {
      const call = mixed.toolCall('edit', { file_path: path })
      mixed.toolResult(call, 'ok')
    }
    await mixed.turnStopping()
    const mixedText = noticeText(mixed.steers[0] as never)
    expect(mixedText).not.toContain('Written groups')
    expect(mixedText).not.toContain('if they are independent')
  })
})
