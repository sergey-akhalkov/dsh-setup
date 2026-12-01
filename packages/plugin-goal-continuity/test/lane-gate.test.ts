import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CheckpointHarness, type CheckpointHarnessOptions } from './checkpoint-harness.js'
import { noticeText } from './harness.js'

/**
 * The per-lane checkpoint gate: one lead lane, resource-serial groups, acyclic
 * order, the one-tag rule, live handle and fingerprint binding, lane mode and
 * the write-root reservation, the one-lane trigger, and the bounded steer.
 */

let cleanup: (() => Promise<void>) | undefined

beforeEach(() => {
  cleanup = undefined
})

afterEach(async () => {
  // One test may create several fixtures; run every registered cleanup, then report the first error.
  const pending = cleanups.splice(0)
  let failure: unknown
  for (const run of pending) {
    try {
      await run()
    } catch (error) {
      failure ??= error
    }
  }
  cleanup = undefined
  if (failure !== undefined) throw failure
})

const cleanups: (() => Promise<void>)[] = []

let template: ReturnType<typeof CheckpointHarness.create> | undefined

/** The harness owns the fixture shape; one instance is copied per case, not reinitialized. */
async function templateWorkspace(): Promise<string> {
  if (template === undefined) template = CheckpointHarness.create()
  try {
    return (await template).harness.workspace
  } catch (error) {
    // A transient setup failure must not poison the retry and every later case.
    template = undefined
    throw error
  }
}

async function create(options: CheckpointHarnessOptions = {}): Promise<CheckpointHarness> {
  if (options.workspace !== undefined) {
    const created = await CheckpointHarness.create(options)
    cleanup = created.cleanup
    cleanups.push(created.cleanup)
    return created.harness
  }
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-goal-checkpoint-'))
  // Register cleanup before any step can fail, so a rejected setup leaves nothing behind.
  cleanup = async () => {
    await rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
  cleanups.push(cleanup)
  try {
    const workspace = join(scratch, 'repo')
    await cp(await templateWorkspace(), workspace, { recursive: true, preserveTimestamps: true })
    const created = await CheckpointHarness.create({ ...options, workspace })
    return created.harness
  } catch (error) {
    await cleanup()
    cleanup = undefined
    throw error
  }
}

afterAll(async () => {
  if (template === undefined) return
  await (await template).cleanup()
})

/** Write one change plan the checkpoint gate reads for a plan-bound lane. */
async function writePlan(
  harness: CheckpointHarness,
  change: string,
  markdown: string,
): Promise<void> {
  const directory = join(harness.workspace, 'openspec', 'changes', change)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'tasks.md'), markdown, 'utf8')
}

/** Execute the declared lead_action remedy so the lane gate is what gates. */
function remedy(harness: CheckpointHarness): void {
  const call = harness.toolCall('edit', { file_path: 'src/a.ts' })
  harness.toolResult(call, 'ok')
}

function workerText(harness: CheckpointHarness): string {
  return harness.steers.map((message) => noticeText(message as never)).join('\n')
}

function leadBottleneck(): Record<string, unknown> {
  return { id: 'next', owner: 'lead', action: 'lead_action', targets: ['src/a.ts'] }
}

/** One continue plan with the given lanes and a lead remedy that is executable. */
function plan(lanes: readonly unknown[], bottleneck = leadBottleneck()): Record<string, unknown> {
  return { outcome: 'continue', lanes, bottleneck, next: 'continue the work' }
}

function lane(
  id: string,
  owner: string,
  scope: readonly string[],
  extra = {},
): Record<string, unknown> {
  return { id, owner, scope, state: 'running', ...extra }
}

describe('one lead lane', () => {
  it('refuses two runnable lead-owned lanes with disjoint scopes at recording', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await expect(
      harness.checkpoint(
        plan([lane('one', 'lead', ['src/a.ts']), lane('two', 'lead', ['src/b.ts'])]),
      ),
    ).rejects.toThrow(/runnable lead-owned lanes.*positions 1, 2/s)
  })

  it('refuses a two-lead continue plan when no worker tool is visible', async () => {
    const harness = await create({ availableTools: [] })
    harness.turnStart()
    // The one-lead invariant is a recording rule, not a worker-visibility one.
    await expect(
      harness.checkpoint(
        plan([
          lane('one', 'lead', ['src/a.ts', 'resource:stand']),
          lane('two', 'lead', ['src/b.ts', 'resource:stand']),
        ]),
      ),
    ).rejects.toThrow(/runnable lead-owned lanes/)
  })

  it('refuses two lead lanes that share a resource, before resource grouping', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await expect(
      harness.checkpoint(
        plan([
          lane('one', 'lead', ['src/a.ts', 'resource:stand']),
          lane('two', 'lead', ['src/b.ts', 'resource:stand']),
        ]),
      ),
    ).rejects.toThrow(/even when two lead lanes share a resource/)
  })

  it('accepts one lead lane and a non-lead lane', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(
      plan([lane('one', 'lead', ['src/a.ts']), lane('two', 'lane-two', ['docs'])]),
    )
    const id = String((await harness.readRecord()).checkpoint)
    await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/two. Take the docs lane.`,
      cwd: '../wt-docs',
    })
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })
})

describe('cold resume', () => {
  it('reacquires the root when the resume happens before a second writer starts', async () => {
    let firstChild = ''
    const harness = await create({
      availableTools: ['subagent'],
      resolveName: (name: string) => (name === 'worker-a' ? firstChild : undefined),
    })
    harness.turnStart()
    await harness.checkpoint(
      plan([lane('one', 'lane-one', ['src/a.ts']), lane('two', 'lane-two', ['src/b.ts'])]),
    )
    const id = String((await harness.readRecord()).checkpoint)
    const first = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/one. Take lane one.`,
      cwd: '../wt-shared',
    })
    firstChild = first.child
    harness.endWorker(first.child)
    const resumed = await harness.preExecute('send_message', {
      agent: 'worker-a',
      message: 'continue',
    })
    expect((resumed as { kind?: string }).kind).toBe('continue')
    const second = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/two. Take lane two.`,
      cwd: '../wt-shared',
    })
    expect((second.decision as { kind?: string }).kind).toBe('deny')
    expect((second.decision as { reason?: string }).reason).toContain('already reserved')
  })
})

describe('cold resume after a second writer', () => {
  it('denies a cold resume into a root another live writer holds', async () => {
    let firstChild = ''
    const harness = await create({
      availableTools: ['subagent'],
      resolveName: (name: string) => (name === 'worker-a' ? firstChild : undefined),
    })
    harness.turnStart()
    await harness.checkpoint(
      plan([lane('one', 'lane-one', ['src/a.ts']), lane('two', 'lane-two', ['src/b.ts'])]),
    )
    const id = String((await harness.readRecord()).checkpoint)
    const first = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/one. Take lane one.`,
      cwd: '../wt-shared',
    })
    expect((first.decision as { kind?: string }).kind).toBe('continue')
    firstChild = first.child
    harness.endWorker(first.child)
    const second = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/two. Take lane two.`,
      cwd: '../wt-shared',
    })
    expect((second.decision as { kind?: string }).kind).toBe('continue')
    const denied = await harness.preExecute('send_message', {
      agent: 'worker-a',
      message: 'continue',
    })
    expect((denied as { kind?: string }).kind).toBe('deny')
    expect((denied as { reason?: string }).reason).toContain(
      'two writers would share one checkout',
    )
  })
})

describe('resource serial groups and path overlap', () => {
  it('treats two non-lead lanes on the same resource as a serial group', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(
      plan([
        lane('one', 'lane-one', ['src/a.ts', 'resource:stand']),
        lane('two', 'lane-two', ['src/b.ts', 'resource:stand']),
      ]),
    )
    expect((await harness.readRecord()).parallelComputed).toBe(false)
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('refuses a recursive src/** scope covering src/file.ts', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(
      plan([lane('one', 'lane-one', ['src/**']), lane('two', 'lane-two', ['src/file.ts'])]),
    )
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    expect(workerText(harness)).toContain('overlapping path scopes')
    expect(workerText(harness)).toContain('one" and "two')
  })

  it('keeps src/** disjoint from src2/file.ts', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(
      plan([lane('one', 'lane-one', ['src/**']), lane('two', 'lane-two', ['src2/file.ts'])]),
    )
    expect((await harness.readRecord()).parallelComputed).toBe(true)
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    expect(workerText(harness)).not.toContain('overlapping path scopes')
    expect(workerText(harness)).toContain('Unassigned lane positions: 1, 2')
  })
})

describe('acyclic lane order', () => {
  it('refuses a self-dependency', async () => {
    const harness = await create()
    harness.turnStart()
    await expect(
      harness.checkpoint(plan([lane('one', 'lane-one', ['src/a.ts'], { blockedBy: ['one'] })])),
    ).rejects.toThrow(/cannot depend on itself/u)
  })

  it('refuses a two-lane blockedBy cycle', async () => {
    const harness = await create()
    harness.turnStart()
    await expect(
      harness.checkpoint(
        plan([
          lane('one', 'lane-one', ['src/a.ts'], { blockedBy: ['two'] }),
          lane('two', 'lane-two', ['src/b.ts'], { blockedBy: ['one'] }),
        ]),
      ),
    ).rejects.toThrow(/blockedBy cycle/u)
  })

  it('keeps a one-way dependency blocked until its predecessor is done', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(
      plan([
        lane('one', 'lane-one', ['src/a.ts']),
        lane('two', 'lane-two', ['src/b.ts'], { blockedBy: ['one'] }),
      ]),
    )
    const id = String((await harness.readRecord()).checkpoint)
    await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/one. Take lane one.`,
      cwd: '../wt-one',
    })
    remedy(harness)
    await harness.turnStopping()
    // Lane two is blocked by a running lane, so it is not a worker trigger.
    expect(harness.steers).toHaveLength(0)
  })
})

describe('the one tag rule', () => {
  const PLAN = `# Tasks

## 1. Engine (owns \`src/**\`, \`mode: read\`)

- [ ] 1.1 Engine task
`

  it('accepts exactly one lane-tag for a plan-bound lane', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    await writePlan(harness, 'demo', PLAN)
    harness.turnStart()
    await harness.checkpoint(plan([lane('demo#1', 'lane-demo', ['src/**'])]))
    await harness.workerStart('subagent', {
      description: 'lane-tag: demo#1. Take lane one.',
      cwd: '../wt-demo',
    })
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('accepts an earlier live start for the checkpoint lane', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    await writePlan(harness, 'demo', PLAN)
    harness.turnStart()
    await harness.workerStart('subagent', {
      description: 'lane-tag: demo#1. Take lane one.',
      cwd: '../wt-demo',
    })
    await harness.checkpoint(plan([lane('demo#1', 'lane-demo', ['src/**'])]))
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('does not assign from a prompt-only mention', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'])]))
    const id = String((await harness.readRecord()).checkpoint)
    await harness.workerStart('subagent', { prompt: `checkpoint-lane: ${id}/docs. Take it.` })
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
  })

  it('assigns nothing when a call carries two tags', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    await writePlan(harness, 'other', PLAN)
    harness.turnStart()
    await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'])]))
    const id = String((await harness.readRecord()).checkpoint)
    await harness.workerStart('subagent', {
      description: `lane-tag: other#1. checkpoint-lane: ${id}/docs. Take it.`,
      cwd: '../wt-docs',
    })
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
  })
})

describe('live handle and fingerprint', () => {
  const PLAN = `# Tasks

## 1. Engine (owns \`src/**\`)

- [ ] 1.1 Engine task
`
  it('does not assign after its worker exited', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    await writePlan(harness, 'demo', PLAN)
    harness.turnStart()
    const started = await harness.workerStart('subagent', {
      description: 'lane-tag: demo#1. Take lane one.',
      cwd: '../wt-demo',
    })
    expect((started.decision as { kind?: string }).kind).toBe('continue')
    await harness.checkpoint(plan([lane('demo#1', 'lane-demo', ['src/**'])]))
    remedy(harness)
    await harness.turnStopping()
    // The live start covers its lane before the exit.
    expect(harness.steers).toHaveLength(0)
    harness.endWorker(started.child)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
  })

  it('does not reuse a start after the heading is renamed at the same position', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    await writePlan(harness, 'demo', PLAN)
    harness.turnStart()
    const started = await harness.workerStart('subagent', {
      description: 'lane-tag: demo#1. Take lane one.',
      cwd: '../wt-demo',
    })
    expect((started.decision as { kind?: string }).kind).toBe('continue')
    await harness.checkpoint(plan([lane('demo#1', 'lane-demo', ['src/**'])]))
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
    await writePlan(harness, 'demo', PLAN.replace('1. Engine', '1. Runtime'))
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    expect(workerText(harness)).toContain('Unassigned lane')
  })

  it('keeps an unchanged ad-hoc lane across a later checkpoint id', async () => {
    const harness = await create({
      availableTools: ['subagent'],
      config: { checkpoint: { bottleneckAge: 100 } },
    })
    harness.turnStart()
    await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'])]))
    const first = String((await harness.readRecord()).checkpoint)
    await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${first}/docs. Take the docs lane.`,
      cwd: '../wt-docs',
    })
    remedy(harness)
    harness.turnStart(2)
    await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'])]))
    remedy(harness)
    await harness.turnStopping(2)
    expect(harness.steers).toHaveLength(0)
  })

  it('does not assign when an ad-hoc scope changes under the same id', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'])]))
    const first = String((await harness.readRecord()).checkpoint)
    await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${first}/docs. Take the docs lane.`,
      cwd: '../wt-docs',
    })
    remedy(harness)
    await harness.checkpoint(plan([lane('docs', 'lane-docs', ['notes'])]))
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    expect(workerText(harness)).toContain('Unassigned lane')
  })
})

describe('lane mode and the worktree root', () => {
  it('requires a cwd outside the lead tree for a new root-level file', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(plan([lane('changelog', 'lane-docs', ['CHANGELOG.md'])]))
    const id = String((await harness.readRecord()).checkpoint)
    const { decision } = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/changelog. Add the entry.`,
    })
    expect((decision as { kind?: string }).kind).toBe('deny')
    expect((decision as { reason?: string }).reason).toContain('needs a cwd')
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
  })

  it('accepts a root-level filename in a sibling checkout and rejects a subdirectory', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(plan([lane('changelog', 'lane-docs', ['CHANGELOG.md'])]))
    const id = String((await harness.readRecord()).checkpoint)
    const subdirectory = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/changelog. Add the entry.`,
      cwd: 'notes',
    })
    expect((subdirectory.decision as { reason?: string }).reason).toContain(
      'subdirectory of a worktree, not the worktree root',
    )
    const sibling = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/changelog. Add the entry.`,
      cwd: '../wt-changelog',
    })
    expect((sibling.decision as { kind?: string }).kind).toBe('continue')
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('lets two read lanes share the lead root', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(
      plan([
        lane('one', 'lane-one', ['src/a.ts'], { mode: 'read' }),
        lane('two', 'lane-two', ['src/b.ts'], { mode: 'read' }),
      ]),
    )
    const id = String((await harness.readRecord()).checkpoint)
    await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/one. Read lane one.`,
    })
    await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/two. Read lane two.`,
    })
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('keeps the first write reservation and denies the second lane on that root', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(
      plan([lane('one', 'lane-one', ['src/a.ts']), lane('two', 'lane-two', ['src/b.ts'])]),
    )
    const id = String((await harness.readRecord()).checkpoint)
    const first = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/one. Take lane one.`,
      cwd: '../wt-shared',
    })
    expect((first.decision as { kind?: string }).kind).toBe('continue')
    const second = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/two. Take lane two.`,
      cwd: '../wt-shared',
    })
    expect((second.decision as { kind?: string }).kind).toBe('deny')
    expect((second.decision as { reason?: string }).reason).toContain('already reserved')
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    expect(workerText(harness)).toContain('Unassigned lane')
  })

  it('releases the root on exit and on failure', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(
      plan([lane('one', 'lane-one', ['src/a.ts']), lane('two', 'lane-two', ['src/b.ts'])]),
    )
    const id = String((await harness.readRecord()).checkpoint)
    const first = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/one. Take lane one.`,
      cwd: '../wt-shared',
    })
    expect((first.decision as { kind?: string }).kind).toBe('continue')
    harness.endWorker(first.child)
    const second = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/two. Take lane two.`,
      cwd: '../wt-shared',
    })
    expect(second.decision).toMatchObject({ kind: 'continue' })

    // A failed reservation releases too: reserve, then fail without a start.
    await harness.checkpoint(plan([lane('three', 'lane-three', ['src/c.ts'])]))
    const next = String((await harness.readRecord()).checkpoint)
    const failed = harness.toolCall('subagent', {
      description: `checkpoint-lane: ${next}/three. Take lane three.`,
      cwd: '../wt-other',
    })
    await harness.preExecute(
      'subagent',
      { description: `checkpoint-lane: ${next}/three. Take lane three.`, cwd: '../wt-other' },
      failed,
    )
    harness.toolResult(failed, 'failed', true)
    harness.toolOutcome('subagent', failed, {}, true)
    const retry = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${next}/three. Take lane three.`,
      cwd: '../wt-other',
    })
    expect((retry.decision as { kind?: string }).kind).toBe('continue')
  })

  it('inherits a read heading mode and rejects an explicit write mismatch', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    await writePlan(
      harness,
      'demo',
      '# Tasks\n\n## 1. Read (`mode: read`, owns `docs/**`)\n\n- [ ] 1.1 Read the docs\n',
    )
    harness.turnStart()
    await harness.checkpoint(plan([lane('demo#1', 'lane-demo', ['docs/**'])]))
    await harness.workerStart('subagent', { description: `lane-tag: demo#1. Take the read lane.` })
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)

    harness.turnStart(2)
    await expect(
      harness.checkpoint(plan([lane('demo#1', 'lane-demo', ['docs/**'], { mode: 'write' })])),
    ).rejects.toThrow(/declares mode "write" but its heading is "read"/u)
  })
})

describe('the one-lane trigger and the bounded steer', () => {
  it('reports exactly one unassigned lane', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(plan([lane('only', 'lane-only', ['docs'])]))
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    expect(workerText(harness)).toContain('Unassigned lane positions: 1')
    expect(workerText(harness)).toContain('"only"')
  })

  it('names eight missing lanes by position at the minimum budget', async () => {
    const harness = await create({
      availableTools: ['subagent'],
      config: { checkpoint: { maxMessageChars: 200 } },
    })
    harness.turnStart()
    const lanes = Array.from({ length: 8 }, (_value, index) =>
      lane(`lane-${String(index + 1)}`, `worker-${String(index + 1)}`, [
        `src/${String(index + 1)}`,
      ]),
    )
    await harness.checkpoint(plan(lanes))
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    const text = workerText(harness)
    expect(text).toContain('positions 1, 2, 3, 4, 5, 6, 7, 8')
    expect(text).toContain(String((await harness.readRecord()).checkpoint))
  })

  it('keeps the maxBlocks and UNCHECKED close', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(plan([lane('only', 'lane-only', ['docs'])]))
    remedy(harness)
    for (let attempt = 0; attempt < 4; attempt += 1) await harness.turnStopping()
    expect(harness.steers).toHaveLength(3)
    expect(harness.injected).toHaveLength(1)
    expect(noticeText(harness.injected[0] as never)).toContain('UNCHECKED')
  })

  it('reports nothing for a done outcome, no worker tool, or automation off', async () => {
    const done = await create({ availableTools: ['subagent'] })
    done.turnStart()
    await done.checkpoint({ outcome: 'done', next: 'report' })
    await done.turnStopping()
    expect(done.steers).toHaveLength(0)

    const noWorker = await create()
    noWorker.turnStart()
    await noWorker.checkpoint(plan([lane('only', 'lane-only', ['docs'])]))
    remedy(noWorker)
    await noWorker.turnStopping()
    expect(noWorker.steers).toHaveLength(0)

    const retired = await create({
      availableTools: ['subagent'],
      config: { checkpoint: { automation: false } },
    })
    retired.turnStart()
    await retired.checkpoint(plan([lane('only', 'lane-only', ['docs'])]))
    await retired.turnStopping()
    expect(retired.steers).toHaveLength(0)
  })
})

describe('review-round regressions', () => {
  it('refuses a shared resource that hides overlapping write paths', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(
      plan([
        lane('one', 'lane-one', ['src/**', 'resource:stand']),
        lane('two', 'lane-two', ['src/file.ts', 'resource:stand']),
      ]),
    )
    remedy(harness)
    await harness.turnStopping()
    expect(workerText(harness)).toContain('overlapping path scopes')
  })

  it('does not resolve an ad-hoc tag against another checkpoint id', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'])]))
    const started = await harness.workerStart('subagent', {
      description: 'checkpoint-lane: checkpoint-9-deadbeef/docs. Take the docs lane.',
      cwd: '../wt-docs',
    })
    expect((started.decision as { kind?: string }).kind).toBe('continue')
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    expect(workerText(harness)).toContain('Unassigned lane')
  })

  it('rejects a lane id the tag parser cannot carry', async () => {
    const harness = await create()
    harness.turnStart()
    await expect(harness.checkpoint(plan([lane('api_docs', 'lane-a', ['docs'])]))).rejects.toThrow(
      /short lane name/u,
    )
  })

  it('counts repeated identical tag occurrences as two tags', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'])]))
    const id = String((await harness.readRecord()).checkpoint)
    // cwd "." is the lead tree: a duplicate tag must be refused before dispatch.
    const started = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/docs. checkpoint-lane: ${id}/docs. Take it.`,
      cwd: '.',
    })
    expect((started.decision as { kind?: string }).kind).toBe('deny')
    expect((started.decision as { reason?: string }).reason).toContain(
      'may carry exactly one lane tag',
    )
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    expect(workerText(harness)).toContain('Unassigned lane')
  })

  it('correlates reversed concurrent starts with their child worktrees', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(
      plan([lane('one', 'lane-one', ['src/a.ts']), lane('two', 'lane-two', ['src/b.ts'])]),
    )
    const id = String((await harness.readRecord()).checkpoint)
    harness.createWorktree('../wt-one')
    harness.createWorktree('../wt-two')
    harness.toolCall('subagent', { description: `checkpoint-lane: ${id}/one. Take one.` })
    await harness.preExecute(
      'subagent',
      { description: `checkpoint-lane: ${id}/one. Take one.`, cwd: '../wt-one' },
      'call-one',
    )
    harness.toolCall('subagent', { description: `checkpoint-lane: ${id}/two. Take two.` })
    await harness.preExecute(
      'subagent',
      { description: `checkpoint-lane: ${id}/two. Take two.`, cwd: '../wt-two' },
      'call-two',
    )
    harness.addChild('child-unrelated', join(harness.workspace, 'notes'))
    harness.emitAgent('subagent/start', {
      runId: 'run-call-unrelated',
      provider: 'spawn',
      id: 'child-unrelated',
      local: true,
    })
    // Start order is the reverse of the pre-execute order.
    harness.addChild('child-two', join(harness.workspace, '..', 'wt-two'))
    harness.emitAgent('subagent/start', {
      runId: 'run-call-two',
      provider: 'spawn',
      id: 'child-two',
      local: true,
    })
    harness.addChild('child-one', join(harness.workspace, '..', 'wt-one'))
    harness.emitAgent('subagent/start', {
      runId: 'run-call-one',
      provider: 'spawn',
      id: 'child-one',
      local: true,
    })
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('keeps identical heading titles in separate changes apart', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    await writePlan(harness, 'alpha', '# Tasks\n\n## 1. Engine (owns `src/**`)\n\n- [ ] 1.1 Work\n')
    await writePlan(harness, 'beta', '# Tasks\n\n## 1. Engine (owns `src/**`)\n\n- [ ] 1.1 Work\n')
    harness.turnStart()
    await harness.checkpoint(
      plan([lane('alpha#1', 'lane-a', ['src/a.ts']), lane('beta#1', 'lane-b', ['src/b.ts'])]),
    )
    await harness.workerStart('subagent', {
      description: 'lane-tag: alpha#1. Take alpha.',
      cwd: '../wt-alpha',
    })
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    expect(workerText(harness)).toContain('Unassigned lane positions: 2')
  })

  it('keeps a long unchanged ad-hoc scope fingerprint stable', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    const scope = `docs/${'a'.repeat(200)}`
    harness.turnStart()
    await harness.checkpoint(plan([lane('docs', 'lane-docs', [scope])]))
    const id = String((await harness.readRecord()).checkpoint)
    await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/docs. Take it.`,
      cwd: '../wt-docs',
    })
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })

  it('refuses a stale checkpoint after a heading mode change', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    await writePlan(
      harness,
      'demo',
      '# Tasks\n\n## 1. Read (`mode: read`, owns `docs/**`)\n\n- [ ] 1.1 Work\n',
    )
    harness.turnStart()
    await harness.checkpoint(plan([lane('demo#1', 'lane-demo', ['docs/**'])]))
    await writePlan(
      harness,
      'demo',
      '# Tasks\n\n## 1. Write (`mode: write`, owns `docs/**`)\n\n- [ ] 1.1 Work\n',
    )
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(1)
    expect(workerText(harness)).toContain('changed its heading mode')
  })

  it('rejects an ordinary directory outside the lead tree', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(plan([lane('one', 'lane-one', ['src/a.ts'])]))
    const id = String((await harness.readRecord()).checkpoint)
    await mkdir(join(harness.workspace, '..', 'plain-dir'), { recursive: true })
    const denied = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/one. Take one.`,
      cwd: '../plain-dir',
    })
    expect((denied.decision as { reason?: string }).reason).toContain('not inside a git worktree')
  })

  it('denies a write start when the reservation store is unreadable', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(plan([lane('one', 'lane-one', ['src/a.ts'])]))
    const id = String((await harness.readRecord()).checkpoint)
    await mkdir(join(harness.workspace, '.git', '.dsh'), { recursive: true })
    await writeFile(join(harness.workspace, '.git', '.dsh', 'lane-roots.json'), '{not json', 'utf8')
    const denied = await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/one. Take one.`,
      cwd: '../wt-deny',
    })
    expect((denied.decision as { kind?: string }).kind).toBe('deny')
    expect((denied.decision as { reason?: string }).reason).toContain('could not be verified')
  })
})

describe('review-round lifecycle regressions', () => {
  it('rejects a malformed numeric suffix instead of assigning the shorter lane', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'])]))
    const id = String((await harness.readRecord()).checkpoint)
    await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/docs#0. Take it.`,
      cwd: '../wt-docs',
    })
    remedy(harness)
    await harness.turnStopping()
    expect(workerText(harness)).toContain('Unassigned lane positions: 1')
  })

  it('rejects a plan-shaped checkpoint tag for a plan lane', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    await writePlan(harness, 'demo', '# Tasks\n\n## 1. Engine (owns `src/**`)\n\n- [ ] 1.1 Work\n')
    harness.turnStart()
    await harness.checkpoint(plan([lane('demo#1', 'lane-demo', ['src/**'])]))
    const id = String((await harness.readRecord()).checkpoint)
    await harness.workerStart('subagent', {
      description: `checkpoint-lane: ${id}/demo#1. Take it.`,
      cwd: '../wt-demo',
    })
    remedy(harness)
    await harness.turnStopping()
    expect(workerText(harness)).toContain('Unassigned lane positions: 1')
  })

  it('releases a replaced worker root when that child exits', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    await writePlan(harness, 'demo', '# Tasks\n\n## 1. Engine (owns `src/**`)\n\n- [ ] 1.1 Work\n')
    harness.turnStart()
    await harness.checkpoint(plan([lane('demo#1', 'lane-demo', ['src/**'])]))
    const first = await harness.workerStart('subagent', {
      description: 'lane-tag: demo#1. Take lane one.',
      cwd: '../wt-first',
    })
    await harness.workerStart('subagent', {
      description: 'lane-tag: demo#1. Take lane one.',
      cwd: '../wt-second',
    })
    harness.endWorker(first.child)
    const retry = await harness.workerStart('subagent', {
      description: 'lane-tag: demo#1. Take lane one.',
      cwd: '../wt-first',
    })
    expect((retry.decision as { kind?: string }).kind).toBe('continue')
  })

  it('binds an external worker through its catalog name without a local child entry', async () => {
    const harness = await create({
      availableTools: ['subagent'],
      resolveName: (name) => (name === 'external-worker' ? 'external-child' : undefined),
    })
    harness.turnStart()
    await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'])]))
    harness.createWorktree('../wt-docs')
    const id = String((await harness.readRecord()).checkpoint)
    harness.toolCall('subagent', {
      description: `checkpoint-lane: ${id}/docs. Take it.`,
      cwd: '../wt-docs',
    })
    await harness.preExecute(
      'subagent',
      { description: `checkpoint-lane: ${id}/docs. Take it.`, cwd: '../wt-docs' },
      'call-external',
    )
    harness.emitAgent('subagent/start', {
      runId: 'uuid-external-provider',
      provider: 'external',
      id: 'external-child',
      local: false,
    })
    harness.toolOutcome('subagent', 'call-external', { text: 'started external-worker' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })
  it('keeps two concurrent pending starts for distinct worktrees', async () => {
    const harness = await create({ availableTools: ['subagent'] })
    harness.turnStart()
    await harness.checkpoint(
      plan([lane('one', 'lane-one', ['src/a.ts']), lane('two', 'lane-two', ['src/b.ts'])]),
    )
    const id = String((await harness.readRecord()).checkpoint)
    harness.createWorktree('../wt-one')
    harness.createWorktree('../wt-two')
    harness.toolCall('subagent', { description: `checkpoint-lane: ${id}/one. Take one.` })
    harness.toolCall('subagent', { description: `checkpoint-lane: ${id}/two. Take two.` })
    await Promise.all([
      harness.preExecute(
        'subagent',
        { description: `checkpoint-lane: ${id}/one. Take one.`, cwd: '../wt-one' },
        'call-one',
      ),
      harness.preExecute(
        'subagent',
        { description: `checkpoint-lane: ${id}/two. Take two.`, cwd: '../wt-two' },
        'call-two',
      ),
    ])
    for (const [callId, child, name] of [
      ['call-one', 'child-one', 'wt-one'],
      ['call-two', 'child-two', 'wt-two'],
    ] as const) {
      harness.addChild(child, join(harness.workspace, '..', name))
      harness.emitAgent('subagent/start', {
        runId: `run-${callId}`,
        provider: 'spawn',
        id: child,
        local: true,
      })
    }
    remedy(harness)
    await harness.turnStopping()
    expect(harness.steers).toHaveLength(0)
  })
})

it('binds a start whose provider run id is an independent UUID', async () => {
  const harness = await create({ availableTools: ['subagent'] })
  harness.turnStart()
  await harness.checkpoint(
    plan([
      lane('read-a', 'owner-a', ['docs/a.md'], { mode: 'read' }),
      lane('read-b', 'owner-b', ['docs/b.md'], { mode: 'read' }),
    ]),
  )
  const id = String((await harness.readRecord()).checkpoint)
  harness.toolCall('subagent', { description: `checkpoint-lane: ${id}/read-a. Take a.`, cwd: '.' })
  harness.toolCall('subagent', { description: `checkpoint-lane: ${id}/read-b. Take b.`, cwd: '.' })
  await harness.preExecute(
    'subagent',
    { description: `checkpoint-lane: ${id}/read-a. Take a.`, cwd: '.' },
    'call-a',
  )
  await harness.preExecute(
    'subagent',
    { description: `checkpoint-lane: ${id}/read-b. Take b.`, cwd: '.' },
    'call-b',
  )
  for (const [callId, runId, child] of [
    ['call-b', 'uuid-provider-b', 'child-b'],
    ['call-a', 'uuid-provider-a', 'child-a'],
  ] as const) {
    harness.addChild(child, harness.workspace)
    harness.emitAgent('subagent/start', {
      runId,
      provider: 'spawn',
      id: child,
      local: true,
    })
    harness.toolResult(callId, `started ${child}`)
    harness.toolOutcome('subagent', callId, { text: `started ${child}` })
  }
  remedy(harness)
  await harness.turnStopping()
  expect(harness.steers).toHaveLength(0)
  harness.endWorker('child-b')
  await harness.turnStopping()
  expect(workerText(harness)).toContain('Unassigned lane positions: 2')
})

it('reports positions and never copies a credential-shaped lane id', async () => {
  const harness = await create({ availableTools: ['subagent'] })
  harness.turnStart()
  await harness.checkpoint(plan([lane('sk-abcdefghij', 'lane-a', ['src/a.ts'])]))
  remedy(harness)
  await harness.turnStopping()
  expect(workerText(harness)).not.toContain('sk-abcdefghij')
  expect(workerText(harness)).toContain('Unassigned lane positions: 1')
})

it('keeps a valid plan assignment when a checkpoint-shaped tag names it', async () => {
  const harness = await create({ availableTools: ['subagent'] })
  await writePlan(harness, 'demo', '# Tasks\n\n## 1. Engine (owns `src/**`)\n\n- [ ] 1.1 Work\n')
  harness.turnStart()
  await harness.checkpoint(plan([lane('demo#1', 'lane-demo', ['src/**'])]))
  const id = String((await harness.readRecord()).checkpoint)
  await harness.workerStart('subagent', {
    description: 'lane-tag: demo#1. Take lane one.',
    cwd: '../wt-valid',
  })
  await harness.workerStart('subagent', {
    description: `checkpoint-lane: ${id}/demo#1. Take it again.`,
    cwd: '../wt-invalid',
  })
  remedy(harness)
  await harness.turnStopping()
  expect(workerText(harness)).not.toContain('Unassigned')
})

it('assigns a long ad-hoc lane id through its stored digest', async () => {
  const harness = await create({ availableTools: ['subagent'] })
  const long = 'a'.repeat(130)
  harness.turnStart()
  await harness.checkpoint(plan([lane(long, 'lane-a', ['src/a.ts'])]))
  const id = String((await harness.readRecord()).checkpoint)
  const started = await harness.workerStart('subagent', {
    description: `checkpoint-lane: ${id}/${long}. Take it.`,
    cwd: '../wt-long',
  })
  expect((started.decision as { kind?: string }).kind).toBe('continue')
  remedy(harness)
  await harness.turnStopping()
  expect(workerText(harness)).not.toContain('Unassigned')
})
it('finds the checkpoint in the creation directory after the effective cwd moves', async () => {
  const harness = await create({ availableTools: ['subagent'] })
  harness.turnStart()
  await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'])]))
  const id = String((await harness.readRecord()).checkpoint)
  const nested = join(harness.workspace, 'packages', 'api')
  await mkdir(nested, { recursive: true })
  harness.createWorktree('../wt-cwd')
  harness.setCwd(nested)
  const started = await harness.workerStart('subagent', {
    description: `checkpoint-lane: ${id}/docs. Take it.`,
    cwd: join(harness.workspace, '..', 'wt-cwd'),
  })
  expect((started.decision as { kind?: string }).kind).toBe('continue')
  remedy(harness)
  await harness.turnStopping()
  expect(workerText(harness)).not.toContain('Unassigned')
})

it('resolves an activation name through the catalog and binds the child', async () => {
  const harness = await create({
    availableTools: ['subagent'],
    resolveName: (name) => (name === 'lane-worker' ? 'child-catalog' : undefined),
  })
  harness.turnStart()
  await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'], { mode: 'read' })]))
  const id = String((await harness.readRecord()).checkpoint)
  harness.toolCall('subagent', { description: `checkpoint-lane: ${id}/docs. Take it.` })
  await harness.preExecute(
    'subagent',
    { description: `checkpoint-lane: ${id}/docs. Take it.` },
    'call-catalog',
  )
  harness.addChild('child-catalog', harness.workspace)
  harness.emitAgent('subagent/start', {
    id: 'child-catalog',
    runId: 'uuid-catalog',
    parentSessionId: harness.session.id,
    provider: 'spawn',
    local: true,
  })
  harness.toolOutcome('subagent', 'call-catalog', { text: 'started lane-worker' })
  await new Promise((resolve) => setTimeout(resolve, 20))
  remedy(harness)
  await harness.turnStopping()
  expect(harness.steers).toHaveLength(0)
})

it('never binds a receipt to a foreign parent child', async () => {
  const harness = await create({ availableTools: ['subagent'] })
  harness.turnStart()
  await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'], { mode: 'read' })]))
  const id = String((await harness.readRecord()).checkpoint)
  harness.toolCall('subagent', { description: `checkpoint-lane: ${id}/docs. Take it.` })
  await harness.preExecute(
    'subagent',
    { description: `checkpoint-lane: ${id}/docs. Take it.` },
    'call-foreign',
  )
  harness.emitAgent('subagent/start', {
    id: 'foreign-child',
    runId: 'uuid-foreign',
    parentSessionId: 'other-session',
    provider: 'spawn',
    local: true,
  })
  harness.toolOutcome('subagent', 'call-foreign', { text: 'started foreign-child' })
  remedy(harness)
  await harness.turnStopping()
  expect(workerText(harness)).toContain('Unassigned lane positions: 1')
})

it('does not resurrect a worker whose result arrives after its exit', async () => {
  const harness = await create({ availableTools: ['subagent'] })
  harness.turnStart()
  await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'], { mode: 'read' })]))
  const id = String((await harness.readRecord()).checkpoint)
  harness.toolCall('subagent', { description: `checkpoint-lane: ${id}/docs. Take it.` })
  await harness.preExecute(
    'subagent',
    { description: `checkpoint-lane: ${id}/docs. Take it.` },
    'call-late',
  )
  harness.addChild('child-late', harness.workspace)
  harness.emitAgent('subagent/start', {
    id: 'child-late',
    runId: 'uuid-late',
    parentSessionId: harness.session.id,
    provider: 'spawn',
    local: true,
  })
  harness.endWorker('child-late')
  harness.toolOutcome('subagent', 'call-late', { text: 'started child-late' })
  remedy(harness)
  await harness.turnStopping()
  expect(workerText(harness)).toContain('Unassigned lane positions: 1')
})

it('binds the installed activation receipt before the scoped start', async () => {
  const harness = await create({
    availableTools: ['subagent'],
    resolveName: (name) => (name === 'worker-receipt' ? 'child-receipt' : undefined),
  })
  harness.turnStart()
  await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'], { mode: 'read' })]))
  const id = String((await harness.readRecord()).checkpoint)
  harness.toolCall('subagent', { description: `checkpoint-lane: ${id}/docs. Take it.` })
  await harness.preExecute(
    'subagent',
    { description: `checkpoint-lane: ${id}/docs. Take it.` },
    'call-receipt',
  )
  harness.toolOutcome('subagent', 'call-receipt', {
    kind: 'activation',
    name: 'worker-receipt',
  })
  harness.toolResult('call-receipt', 'started subagent worker-receipt')
  await new Promise((resolve) => setTimeout(resolve, 20))
  harness.addChild('child-receipt', harness.workspace)
  harness.emitAgent('subagent/start', {
    id: 'child-receipt',
    runId: 'uuid-receipt',
    parentSessionId: harness.session.id,
    provider: 'spawn',
    local: true,
  })
  remedy(harness)
  await harness.turnStopping()
  expect(harness.steers).toHaveLength(0)
})

it('binds the installed activation receipt after the scoped start', async () => {
  const harness = await create({
    availableTools: ['subagent'],
    resolveName: (name) => (name === 'worker-receipt' ? 'child-receipt' : undefined),
  })
  harness.turnStart()
  await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'], { mode: 'read' })]))
  const id = String((await harness.readRecord()).checkpoint)
  harness.toolCall('subagent', { description: `checkpoint-lane: ${id}/docs. Take it.` })
  await harness.preExecute(
    'subagent',
    { description: `checkpoint-lane: ${id}/docs. Take it.` },
    'call-receipt',
  )
  harness.addChild('child-receipt', harness.workspace)
  harness.emitAgent('subagent/start', {
    id: 'child-receipt',
    runId: 'uuid-receipt',
    parentSessionId: harness.session.id,
    provider: 'spawn',
    local: true,
  })
  harness.toolOutcome('subagent', 'call-receipt', {
    kind: 'activation',
    name: 'worker-receipt',
  })
  harness.toolResult('call-receipt', 'started subagent worker-receipt')
  await new Promise((resolve) => setTimeout(resolve, 20))
  remedy(harness)
  await harness.turnStopping()
  expect(harness.steers).toHaveLength(0)
})

it('does not arm a write start from a workdir-only subagent call', async () => {
  const harness = await create({ availableTools: ['subagent'] })
  harness.turnStart()
  await harness.checkpoint(plan([lane('docs', 'lane-docs', ['docs'])]))
  const id = String((await harness.readRecord()).checkpoint)
  const decision = await harness.preExecute(
    'subagent',
    { description: `checkpoint-lane: ${id}/docs. Take it.`, workdir: '../wt-workdir' },
    'call-workdir',
  )
  expect((decision as { kind?: string }).kind).toBe('deny')
  remedy(harness)
  await harness.turnStopping()
  expect(workerText(harness)).toContain('Unassigned lane positions: 1')
})
