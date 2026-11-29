import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Volatile } from '@deepseek-ai/cordis'
import {
  Config,
  DEFAULT_CHECKPOINT_CONFIG,
  DEFAULT_CONFIG,
  goalContinuityStateDirectory,
  resolveConfig,
} from '@dsh-setup/plugin-goal-continuity'
import { afterEach, describe, expect, it } from 'vitest'
import { BlockReviewHarness } from './block-review-harness.js'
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

  it('records a pending assumption from the live defaultOnPending, not the mount value', async () => {
    const DEFAULT_LABEL = 'Use the stand mode context (Recommended)'
    const ASK = {
      questions: [
        {
          id: 'stand-mode-context',
          question: 'Which context should the stand mode use?',
          options: [
            { label: DEFAULT_LABEL, description: 'keeps the fast path' },
            { label: 'Use the session context' },
          ],
        },
      ],
    }
    const verdict = (): string =>
      `\`\`\`json\n${JSON.stringify({
        verdict: 'blocker',
        classification: {
          kind: 'operational',
          default: DEFAULT_LABEL,
          reversible: true,
          resource: 'workspace',
        },
        evidence: [],
        confidence: 'high',
      })}\n\`\`\``
    const assumptionFile = (
      target: Awaited<ReturnType<typeof BlockReviewHarness.create>>['harness'],
      callId: string,
    ): string =>
      join(
        goalContinuityStateDirectory(target.workspace, target.session.id),
        'assumptions',
        `${callId}.json`,
      )
    const roundTurn = (
      target: Awaited<ReturnType<typeof BlockReviewHarness.create>>['harness'],
    ): void => {
      target.turnStart()
      const goal = target.goal
      if (goal === undefined) throw new Error('test goal missing')
      goal.roundsStarted = 3
      target.goalRound(goal, 3)
    }

    let enabled = true
    const disabled = await BlockReviewHarness.create(
      { respond: verdict },
      { defaultOnPending: reference(() => enabled) } as never,
      {},
    )
    try {
      roundTurn(disabled.harness)
      enabled = false
      const gate = await disabled.harness.question(ASK)
      expect(gate.decision).toEqual({ kind: 'allow' })
      disabled.harness.dispatchQuestion(gate.callId, { pending: true, callId: gate.callId })
      await disabled.harness.checkpoint(SERIAL)
      expect(existsSync(assumptionFile(disabled.harness, gate.callId))).toBe(false)
    } finally {
      await disabled.cleanup()
    }

    let lateEnabled = false
    const enabledHarness = await BlockReviewHarness.create(
      { respond: verdict },
      { defaultOnPending: reference(() => lateEnabled) } as never,
      {},
    )
    try {
      roundTurn(enabledHarness.harness)
      lateEnabled = true
      const gate = await enabledHarness.harness.question(ASK)
      enabledHarness.harness.dispatchQuestion(gate.callId, {
        pending: true,
        callId: gate.callId,
      })
      await enabledHarness.harness.checkpoint(SERIAL)
      expect(existsSync(assumptionFile(enabledHarness.harness, gate.callId))).toBe(true)
    } finally {
      await enabledHarness.cleanup()
    }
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

  it('enforces the consumer bounds and rejects explicit null', () => {
    const bounded = Config({
      checkpoint: { maxBlocks: 0, maxMessageChars: 200, laneStaleCheckpoints: 1 },
    })
    expect(bounded.checkpoint.maxBlocks.get()).toBe(0)
    expect(bounded.checkpoint.maxMessageChars.get()).toBe(200)
    expect(bounded.checkpoint.laneStaleCheckpoints.get()).toBe(1)
    for (const [field, value] of [
      ['maxBlocks', 101],
      ['maxMessageChars', 20_001],
      ['laneStaleCheckpoints', 0],
    ] as const) {
      expect(() => Config({ checkpoint: { [field]: value } })).toThrow(/checkpoint/u)
    }
    expect(() => Config({ checkpoint: { maxBlocks: null } })).toThrow(/must not be null/u)
    expect(() => Config({ defaultOnPending: null })).toThrow(/must not be null/u)
    const omitted = Config({})
    expect(omitted.defaultOnPending.get()).toBe(DEFAULT_CONFIG.defaultOnPending)
    expect(omitted.checkpoint.maxMessageChars.get()).toBe(DEFAULT_CHECKPOINT_CONFIG.maxMessageChars)
  })

  it('rejects a null root while an omitted root still takes defaults', () => {
    expect(() => Config(null as never)).toThrow(/config must not be null/u)
    const standard = Config['~standard']
    expect(standard.validate(null).issues).toBeDefined()
    const omitted = standard.validate({})
    expect(omitted.issues).toBeUndefined()
    expect(omitted.value).toBeDefined()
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
  const packageDir = fileURLToPath(new URL('..', import.meta.url))
  const projected = volatilePaths(
    Config.toJSON() as unknown as { uid: number; refs: Record<string, unknown> },
  )

  function dependencyRoot(name: string): string {
    const require = createRequire(join(packageDir, 'package.json'))
    let directory = dirname(require.resolve(name))
    for (;;) {
      if (existsSync(join(directory, 'package.json'))) return directory
      const parent = dirname(directory)
      if (parent === directory) throw new Error(`no package root for ${name}`)
      directory = parent
    }
  }

  /** Copy one package.json `files` entry, expanding a single `*` segment. */
  function copyPublishable(pattern: string, targetRoot: string): void {
    const star = pattern.indexOf('*')
    if (star === -1) {
      const source = join(packageDir, pattern)
      if (!existsSync(source)) return
      const target = join(targetRoot, pattern)
      mkdirSync(dirname(target), { recursive: true })
      cpSync(source, target, { recursive: true })
      return
    }
    const prefix = pattern.slice(0, star)
    const directory = /[\\/]$/u.test(prefix) ? prefix.slice(0, -1) : dirname(prefix)
    const suffix = pattern.slice(star + 1)
    const sourceDirectory = join(packageDir, directory)
    if (!existsSync(sourceDirectory)) return
    for (const name of readdirSync(sourceDirectory)) {
      if (!name.endsWith(suffix)) continue
      const target = join(targetRoot, directory, name)
      mkdirSync(dirname(target), { recursive: true })
      cpSync(join(sourceDirectory, name), target)
    }
  }

  /** Load the publishable package by name with only declared runtime deps. */
  async function loadInstalled(): Promise<typeof import('@dsh-setup/plugin-goal-continuity')> {
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
      name: string
      dependencies?: Record<string, string>
      files?: readonly string[]
    }
    const fixture = mkdtempSync(join(tmpdir(), 'goal-continuity-install-'))
    try {
      const installed = join(fixture, 'node_modules', ...manifest.name.split('/'))
      mkdirSync(installed, { recursive: true })
      cpSync(join(packageDir, 'package.json'), join(installed, 'package.json'))
      for (const pattern of manifest.files ?? []) copyPublishable(pattern, installed)
      for (const dependency of Object.keys(manifest.dependencies ?? {})) {
        const target = join(fixture, 'node_modules', ...dependency.split('/'))
        mkdirSync(dirname(target), { recursive: true })
        symlinkSync(dependencyRoot(dependency), target, 'junction')
      }
      const consumer = join(fixture, 'consumer.mjs')
      writeFileSync(consumer, `export * from ${JSON.stringify(manifest.name)}\n`, 'utf8')
      return (await import(
        pathToFileURL(consumer).href
      )) as typeof import('@dsh-setup/plugin-goal-continuity')
    } finally {
      rmSync(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  }

  it('projects exactly the four live fields without the setup bundle', () => {
    expect(projected).toEqual([
      'checkpoint.laneStaleCheckpoints',
      'checkpoint.maxBlocks',
      'checkpoint.maxMessageChars',
      'defaultOnPending',
    ])
  })

  it('loads from an isolated production-dependency fixture with the same projection', async () => {
    const installed = await loadInstalled()
    expect(
      volatilePaths(
        installed.Config.toJSON() as unknown as { uid: number; refs: Record<string, unknown> },
      ),
    ).toEqual(projected)
    expect(installed.resolveConfig({})).toEqual(DEFAULT_CONFIG)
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
