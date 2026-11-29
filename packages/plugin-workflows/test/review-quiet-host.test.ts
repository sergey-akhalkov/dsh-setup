import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { validateDefinition } from '../src/host/definitions.ts'
import { HostAuth } from '../src/host/host-auth.ts'
import { apply } from '../src/host/index.ts'
import { definitionsRegistry } from '../src/host/registry.ts'
import { createRun, writeRun } from '../src/host/runs.ts'

// The recorded probe stays failed for the pinned rc.5 build, so quiet resolves
// to parent delivery everywhere outside this file. This wiring test simulates a
// proven host only at the probe seam; the shipped probe and gate are unchanged.
vi.mock('../src/host/review-notice.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/host/review-notice.ts')>()
  return {
    ...real,
    startReviewDisplay: (input: Parameters<typeof real.startReviewDisplay>[0]) =>
      real.startReviewDisplay({
        ...input,
        probe: { version: '0.2.2-rc.5', drainSafe: true },
      }),
  }
})

/**
 * The workflows entry point: a written run plus a turn-stopping event starts
 * the review executor, which resolves the effective display and starts the
 * provider. These tests observe the activation the host actually requests, the
 * service-owned row/notice a parent start would produce, and the engine
 * notices a caller start forwards.
 */

const KEY = 'a'.repeat(64)
const TEMP_DIRECTORIES: string[] = []

afterEach(async () => {
  delete process.env.DSH_WORKFLOWS_HOST_KEY
  await Promise.all(
    TEMP_DIRECTORIES.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }),
    ),
  )
})

async function tempDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  TEMP_DIRECTORIES.push(directory)
  return directory
}

async function manifest(version: string): Promise<string> {
  const directory = await tempDirectory('workflows-quiet-host-manifest-')
  const path = join(directory, 'package.json')
  await writeFile(path, JSON.stringify({ name: '@deepseek-ai/dsh', version }), 'utf8')
  return path
}

async function reviewWorkspace(): Promise<string> {
  const root = await tempDirectory('workflows-quiet-host-')
  await writeFile(join(root, '.gitignore'), '.dsh/\n', 'utf8')
  for (const change of ['auth', 'billing']) {
    const changeDir = join(root, 'openspec', 'changes', change)
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'proposal.md'), `# Proposal ${change}\n`, 'utf8')
    await writeFile(join(changeDir, 'tasks.md'), '- [ ] 1.1 Task\n', 'utf8')
    await mkdir(join(changeDir, 'specs', change), { recursive: true })
    await writeFile(join(changeDir, 'specs', change, 'spec.md'), '# Spec\n', 'utf8')
  }
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  }
  git('init')
  git('config', 'user.name', 'review-quiet-host')
  git('config', 'user.email', 'review-quiet-host@example.test')
  git('add', '-A')
  git('commit', '-m', 'init')
  return root
}

function reviewDefinition(id: string, target: string): ReturnType<typeof validateDefinition> {
  return validateDefinition({
    v: 1,
    id,
    name: id,
    version: 1,
    trigger: { kind: 'turn.stopping', match: {}, mode: 'shadow', dedupe: 'turn' },
    settings: {
      allowModelStart: true,
      risk: 'low',
      gateOwnership: 'own',
      maxBlocks: 3,
      allowIntent: false,
      gate: 'review',
      gateIdentity: id,
    },
    steps: [
      {
        id: 'review',
        title: 'Review the whole spec',
        executor: 'review',
        review: { target, instruction: 'review-spec', scope: 'whole', phase: 'spec' },
        evidence: {
          kind: 'record',
          rule: id,
          change: '{name}',
          scope: 'whole',
          phase: 'spec',
          verdicts: ['PASS', 'ERROR'],
          digest: 'current',
          path: `.dsh/workflows/records/${id}/{name}/spec.json`,
        },
        next: 'end',
        blockTurnClose: true,
      },
    ],
  })
}

interface HostHarness {
  readonly ctx: Record<string, unknown>
  readonly agent: Record<string, unknown>
  readonly forwarded: unknown[]
  readonly specs: Array<Record<string, unknown>>
  readonly rows: string[]
  readonly serviceNotices: string[]
  emit(name: string, ...args: unknown[]): Promise<unknown>
}

/** A host whose external provider leaves no row and whose parent start records one. */
function hostHarness(
  workspace: string,
  options: { readonly profileContext?: unknown } = {},
): HostHarness {
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const forwarded: unknown[] = []
  const specs: Array<Record<string, unknown>> = []
  const rows: string[] = []
  const serviceNotices: string[] = []
  const agent: Record<string, unknown> = {
    id: 'session-1',
    status: 'idle',
    session: { id: 'session-1', header: { origin: 'root' } },
    ctx: {
      fiber: { state: 2 },
      get: (name: string) => (name === 'agents' ? { get: () => agent } : undefined),
      on: () => () => {},
    },
    steer: (message: unknown) => forwarded.push(message),
    followup: (message: unknown) => forwarded.push(message),
    inject: () => {},
  }
  const runtime = {
    getProvider: (provider: string) =>
      provider === 'codex-subagent'
        ? { name: 'codex-subagent', capabilities: {}, inheritsParentContext: false }
        : provider === 'local-in-process'
          ? {
              name: 'local-in-process',
              capabilities: {},
              inheritsParentContext: false,
              prepareContinuable: () => ({}),
            }
          : undefined,
    startActivation: async (spec: Record<string, unknown>) => {
      specs.push(spec)
      // The pinned service records a row and sends its own notice only for
      // parent delivery; a caller-delivered review produces neither.
      if (spec.delivery === 'parent') {
        rows.push(String(spec.label))
        serviceNotices.push(String(spec.label))
      }
      const prompt = (spec.prompt as Array<{ type: string; text: string }>)
        .map((block) => block.text)
        .join('\n')
      const digest = /- Digest: ([a-f0-9]{64})/u.exec(prompt)?.[1] ?? ''
      return {
        childId: `child-${String(specs.length)}`,
        result: Promise.resolve({
          output: [
            {
              type: 'text',
              text:
                '```json\n' + JSON.stringify({ digest, verdict: 'PASS', findings: [] }) + '\n```',
            },
          ],
          stopReason: 'completed',
        }),
        dispose: async () => undefined,
      }
    },
  }
  const ctx = {
    get(name: string): unknown {
      if (name === 'agents') return { get: () => agent, list: () => [agent] }
      if (name === 'workingDirectory') return { get: () => workspace }
      if (name === 'fs') {
        return {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => {},
        }
      }
      if (name === 'connection') return { fetch: { register: () => () => {} } }
      if (name === 'subagents') return runtime
      if (name === 'profileContext') return options.profileContext
      if (name === 'systemPrompt') return { context: () => () => {} }
      if (name === 'tools') return { get: () => undefined, register: () => () => {} }
      return undefined
    },
    provide: () => {},
    on(name: string, listener: (...args: unknown[]) => unknown): () => void {
      const list = listeners.get(name) ?? []
      list.push(listener)
      listeners.set(name, list)
      return () => {}
    },
    effect(callback: () => () => void): () => void {
      callback()
      return () => {}
    },
  }
  return {
    ctx,
    agent,
    forwarded,
    specs,
    rows,
    serviceNotices,
    async emit(name, ...args) {
      let result: unknown
      for (const listener of listeners.get(name) ?? []) result = await listener(...args)
      return result
    },
  }
}

function noticeText(message: unknown): string {
  const content = (message as { content?: Array<{ text?: string }> }).content ?? []
  return content.map((block) => block.text ?? '').join('\n')
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('the host did not settle in time')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function settleRun(
  workspace: string,
  definition: ReturnType<typeof validateDefinition>,
  change = 'auth',
): Promise<void> {
  const auth = HostAuth.fromKey(Buffer.from(KEY, 'hex'))
  const run = createRun({
    definition: definition.id,
    trigger: 'turn.stopping',
    session: 'session-1',
    workspace,
    context: { name: change },
    steps: ['review'],
    now: 1_000,
  })
  await writeRun(workspace, run, auth)
}

async function record(
  workspace: string,
  rule: string,
  change = 'auth',
): Promise<{ verdict?: string } | undefined> {
  const text = await readFile(
    join(workspace, '.dsh', 'workflows', 'records', rule, change, 'spec.json'),
    'utf8',
  ).catch(() => undefined)
  return text === undefined ? undefined : (JSON.parse(text) as { verdict?: string })
}

describe('quiet review delivery through the workflows entry point', () => {
  it('starts an external quiet review with caller delivery and the in-process one with parent delivery', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await reviewWorkspace()
    const external = reviewDefinition('quiet-spec', 'codex')
    const local = reviewDefinition('local-spec', 'local')
    const unregister = definitionsRegistry.register({
      source: 'workflows-test',
      definitions: [external, local],
    })
    const host = hostHarness(workspace, {
      profileContext: { installAnchor: await manifest('0.2.2-rc.5') },
    })
    try {
      apply(host.ctx as never, {
        reviewers: {
          codex: { provider: 'codex-subagent' },
          local: { provider: 'local-in-process' },
        },
        reviewDisplay: 'quiet',
      })
      // The external quiet review starts first: caller delivery, no row, one
      // engine-forwarded notice.
      await settleRun(workspace, external)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await waitFor(() => host.specs.some((spec) => spec.label === 'delegation:quiet-spec'))
      await waitFor(async () => (await record(workspace, 'quiet-spec')) !== undefined)
      // The in-process review runs next on its own change and keeps the old
      // parent path even on the proven host.
      await settleRun(workspace, local, 'billing')
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 2 })
      await waitFor(() => host.specs.some((spec) => spec.label === 'delegation:local-spec'))
      await waitFor(async () => (await record(workspace, 'local-spec', 'billing')) !== undefined)

      const byLabel = (label: string): Record<string, unknown> | undefined =>
        host.specs.find((spec) => spec.label === label)
      expect(byLabel('delegation:quiet-spec')?.delivery).toBe('caller')
      expect(byLabel('delegation:local-spec')?.delivery).toBe('parent')
      expect(host.rows).toEqual(['delegation:local-spec'])
      expect(host.serviceNotices).toEqual(['delegation:local-spec'])
      expect(host.forwarded).toHaveLength(1)
      expect(noticeText(host.forwarded[0])).toContain('PASS')
      expect((await record(workspace, 'quiet-spec'))?.verdict).toBe('PASS')
      expect((await record(workspace, 'local-spec', 'billing'))?.verdict).toBe('PASS')
    } finally {
      unregister()
    }
  })

  it('resolves an explicit quiet review to parent delivery on an unproven host', async () => {
    process.env.DSH_WORKFLOWS_HOST_KEY = KEY
    const workspace = await reviewWorkspace()
    const definition = reviewDefinition('quiet-spec', 'codex')
    const unregister = definitionsRegistry.register({
      source: 'workflows-test',
      definitions: [definition],
    })
    // No profileContext service: the host identity is unproven.
    const host = hostHarness(workspace)
    try {
      apply(host.ctx as never, {
        reviewers: { codex: { provider: 'codex-subagent' } },
        reviewDisplay: 'quiet',
      })
      await settleRun(workspace, definition)
      await host.emit('agent/turn-stopping', { agent: host.agent, turn: 1 })
      await waitFor(() => host.specs.length === 1)
      await waitFor(async () => (await record(workspace, 'quiet-spec')) !== undefined)
      expect(host.specs[0]?.delivery).toBe('parent')
      expect(host.rows).toEqual(['delegation:quiet-spec'])
      expect(host.serviceNotices).toEqual(['delegation:quiet-spec'])
      expect(host.forwarded).toEqual([])
      expect((await record(workspace, 'quiet-spec'))?.verdict).toBe('PASS')
    } finally {
      unregister()
    }
  })
})
