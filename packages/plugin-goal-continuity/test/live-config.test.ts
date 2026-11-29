import type { Volatile } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { Config, resolveConfig } from '../lib/index.js'
import { CheckpointHarness, type CheckpointHarnessOptions } from './checkpoint-harness.js'
import { noticeText } from './harness.js'

/**
 * The four converted fields are Schema volatile references read at decision
 * time: an ask assumption, a checkpoint close refusal, and the checkpoint
 * request all re-read them, so a settings edit needs no remount.
 */

/** A mutable reference with the Schema volatile protocol. */
function reference<T>(read: () => T): Volatile<T> {
  return { get: read } as unknown as Volatile<T>
}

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

function addWorkingCalls(harness: CheckpointHarness): void {
  const calls = [
    ['read', { file_path: 'src/a.ts' }, false, 'ok'],
    ['edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' }, false, 'ok'],
    ['pwsh', { command: 'pnpm test' }, false, 'ok'],
    ['read', { file_path: 'src/missing.ts' }, true, 'ENOENT'],
  ] as const
  for (const [name, args, isError, text] of calls) {
    const callId = harness.toolCall(name, args)
    harness.toolResult(callId, text, isError)
  }
}

function workingTurn(harness: CheckpointHarness, turn = 1): void {
  harness.turnStart(turn)
  addWorkingCalls(harness)
}

/** Whether each nearest volatile node addresses a design-table field. */
function volatilePaths(envelope: { uid: number; refs: Record<string, unknown> }): string[] {
  const paths: string[] = []
  const walk = (ref: unknown, path: string[]): void => {
    const node = envelope.refs[String(ref)] as
      | { meta?: { volatile?: boolean }; dict?: Record<string, unknown> }
      | undefined
    if (node === undefined) return
    if (node.meta?.volatile === true) {
      paths.push(path.join('.'))
      return
    }
    for (const [key, child] of Object.entries(node.dict ?? {})) walk(child, [...path, key])
  }
  walk(envelope.uid, [])
  return paths.sort()
}

describe('volatile goal-continuity fields', () => {
  const pending: Array<() => Promise<void>> = []

  afterEach(async () => {
    await Promise.all(pending.splice(0).map((cleanup) => cleanup()))
  })

  async function create(options: CheckpointHarnessOptions = {}): Promise<CheckpointHarness> {
    const created = await CheckpointHarness.create(options)
    pending.push(created.cleanup)
    return created.harness
  }

  it('re-reads defaultOnPending when the assumption policy is queried', async () => {
    let enabled = true
    const harness = await create({
      config: { defaultOnPending: reference(() => enabled) } as never,
    })
    harness.ctx.provide('subagents', {
      getProvider: () => ({ capabilities: { agentPreset: true }, inheritsParentContext: false }),
    } as never)
    const status = harness.ctx.get('goalContinuityStatus') as { defaultOnPending: boolean }
    expect(status.defaultOnPending).toBe(true)
    enabled = false
    expect(status.defaultOnPending).toBe(false)
  })

  it('re-reads checkpoint.maxBlocks on the next close refusal', async () => {
    let maxBlocks = 10
    const harness = await create({
      config: { checkpoint: { maxBlocks: reference(() => maxBlocks) } } as never,
    })
    workingTurn(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    maxBlocks = 1
    await harness.turnStopping()
    expect(harness.injected).toHaveLength(1)
    expect(noticeText(harness.injected[0] as never)).toContain('UNCHECKED')
  })

  it('re-reads checkpoint.maxMessageChars on the next close request', async () => {
    let maxMessageChars = 200
    const harness = await create({
      config: { checkpoint: { maxMessageChars: reference(() => maxMessageChars) } } as never,
    })
    workingTurn(harness)
    await harness.turnStopping()
    const tight = noticeText(harness.steers[0] as never)
    expect(tight.length).toBeLessThanOrEqual(200)
    maxMessageChars = 20_000
    await harness.turnStopping()
    const wide = noticeText(harness.steers[1] as never)
    expect(wide.length).toBeGreaterThan(tight.length)
  })

  it('re-reads checkpoint.laneStaleCheckpoints on the next checkpoint request', async () => {
    let threshold = 2
    const harness = await create({
      config: { checkpoint: { laneStaleCheckpoints: reference(() => threshold) } } as never,
    })
    harness.turnStart(1)
    await harness.checkpoint(SERIAL)
    harness.turnStart(2)
    await harness.checkpoint(SERIAL)
    workingTurn(harness, 3)
    await harness.turnStopping(3)
    expect(noticeText(harness.steers[0] as never)).toContain(
      'Stale lanes: edit (running, 2 checkpoints)',
    )
    threshold = 10
    await harness.turnStopping(3)
    expect(noticeText(harness.steers[1] as never)).not.toContain('Stale lanes')
  })

  it('resolves every converted field from its live reference', () => {
    let defaultOnPending = true
    let maxBlocks = 3
    let maxMessageChars = 1200
    let laneStaleCheckpoints = 2
    const resolved = resolveConfig({
      defaultOnPending: reference(() => defaultOnPending),
      checkpoint: {
        maxBlocks: reference(() => maxBlocks),
        maxMessageChars: reference(() => maxMessageChars),
        laneStaleCheckpoints: reference(() => laneStaleCheckpoints),
      },
    })
    expect([
      resolved.defaultOnPending,
      resolved.checkpoint.maxBlocks,
      resolved.checkpoint.maxMessageChars,
      resolved.checkpoint.laneStaleCheckpoints,
    ]).toEqual([true, 3, 1200, 2])
    defaultOnPending = false
    maxBlocks = 5
    maxMessageChars = 400
    laneStaleCheckpoints = 7
    expect([
      resolved.defaultOnPending,
      resolved.checkpoint.maxBlocks,
      resolved.checkpoint.maxMessageChars,
      resolved.checkpoint.laneStaleCheckpoints,
    ]).toEqual([false, 5, 400, 7])
  })
})

describe('standalone projection', () => {
  const projected = volatilePaths(
    Config.toJSON() as unknown as { uid: number; refs: Record<string, unknown> },
  )

  it('projects exactly the four live fields without the setup bundle', () => {
    expect(projected).toEqual([
      'checkpoint.laneStaleCheckpoints',
      'checkpoint.maxBlocks',
      'checkpoint.maxMessageChars',
      'defaultOnPending',
    ])
  })

  it('never projects a registration-bound, mirrored, or timer field', () => {
    for (const excluded of [
      'enabled',
      'watchdogSeconds',
      'watchdogGraceSeconds',
      'assumptionPolicy',
      'checkpoint.enabled',
      'checkpoint.automation',
      'checkpoint.periodic',
      'checkpoint.minToolCalls',
      'checkpoint.requireWrite',
      'checkpoint.enforceParallel',
      'checkpoint.stepInterval',
      'checkpoint.bottleneckAge',
    ]) {
      expect(projected).not.toContain(excluded)
    }
  })
})
