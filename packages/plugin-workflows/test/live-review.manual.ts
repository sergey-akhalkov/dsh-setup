import { execFileSync, spawn as spawnProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { parse as parseYaml } from 'yaml'

/**
 * Manual live check for the shipped review path through the BUILT bundles (not
 * part of `pnpm test`). Run with:
 * `pnpm exec vitest run --config scripts/manual/vitest.config.ts -t "role child"`
 *
 * The harness reads the shipped `reviewers.codex` config from
 * `packages/setup/defaults.yml`, loads `packages/plugin-workflows/lib/index.js`
 * and `packages/plugin-codex-subagent/lib/index.js` into a throwaway `DSH_HOME`
 * and a temp git workspace, and emulates the ONE host seam a review uses: the
 * native `spawn` provider. The built `codex-cli` adapter still runs real Codex
 * against the owner's `~/.codex` login, so every turn, thread, and verdict is
 * real; only the child Session and its settlement notices are emulated.
 *
 * It asserts the change's acceptance: the shipped reviewer starts a native
 * `spawn` child on the `codex-cli` route, the verdict text and the native
 * notice carry the final answer only (the transcript is a reasoning block), the
 * PASS records name `target.provider: "spawn"`, two rounds of one review unit
 * reuse one child and one Codex thread across snapshot cleanup, and a different
 * unit gets its own child.
 */

vi.mock('@deepseek-ai/dsh-subagent', () => ({
  NO_START_CAPABILITIES: Object.freeze({
    agentOptions: false,
    agentPreset: false,
    outputSchema: false,
    depthLimit: false,
  }),
  assertPositiveFinite(_prefix: string, name: string, value: number) {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be positive`)
  },
  assertUsableCwd(_prefix: string, _label: string, cwd: string) {
    return cwd
  },
  async settleRunResult(parts: {
    attempt: () => Promise<unknown>
    collectOutput: () => unknown[]
    collectDiagnostic?: () => string | undefined
    cancelled: () => boolean
    onError?: (error: Error, stopReason: string) => void
    signal: AbortSignal
    onAbort: () => void
  }) {
    try {
      const result = (await parts.attempt()) as { output: unknown[]; stopReason: string }
      return parts.cancelled() ? { output: parts.collectOutput(), stopReason: 'aborted' } : result
    } catch (error) {
      if (parts.cancelled()) return { output: parts.collectOutput(), stopReason: 'aborted' }
      try {
        parts.onError?.(error instanceof Error ? error : new Error(String(error)), 'error')
      } catch {}
      const diagnostic = parts.collectDiagnostic?.()
      return {
        output: parts.collectOutput(),
        ...(diagnostic === undefined ? {} : { diagnostic }),
        stopReason: 'error',
      }
    } finally {
      parts.signal.removeEventListener('abort', parts.onAbort)
    }
  },
  subprocessRunHandle(parts: {
    id: string
    result: Promise<unknown>
    signal: AbortSignal
    onAbort: () => void
    requestCancel: () => void
    teardown: () => Promise<void>
  }) {
    let disposal: Promise<void> | undefined
    return {
      id: parts.id,
      result: parts.result,
      dispose() {
        if (disposal !== undefined) return disposal
        parts.signal.removeEventListener('abort', parts.onAbort)
        parts.requestCancel()
        disposal = parts.teardown()
        return disposal
      },
    }
  },
}))

vi.mock('@deepseek-ai/dsh-tools', () => ({
  defineTool: (options: unknown) => options,
}))

const packageDir = join(import.meta.dirname, '..')
const repoRoot = join(packageDir, '..', '..')
const codexDir = join(repoRoot, 'packages', 'plugin-codex-subagent')

interface SpawnSpec {
  argv: string[]
  cwd: string
  env: Record<string, string | undefined>
}

function realSpawn(spec: SpawnSpec) {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  for (const [key, value] of Object.entries(spec.env)) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  const child = spawnProcess(spec.argv[0] ?? '', spec.argv.slice(1), {
    cwd: spec.cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const done = new Promise<{ exitCode: number | null; signal: string | null }>((resolve) => {
    child.on('close', (exitCode, signal) => resolve({ exitCode, signal }))
  })
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    done,
    terminate: () => {
      child.kill('SIGTERM')
    },
    waitForExit: async () => {
      await done
    },
  }
}

interface AdapterChunk {
  type?: string
  text?: string
  reason?: { kind?: string; failure?: { message?: string } }
}

interface FakeAdapter {
  stream: (options: unknown) => AsyncIterable<unknown>
}

interface ChildRecord {
  id: string
  name: string
  provider: string
  route: string
  model?: string
  effort?: string
  cwd: string
  delivery: string
  label: string
  turns: TurnEvidence[]
}

interface TurnEvidence {
  prompt: string
  transcript: string
  answer: string
  /** The modelled native settlement text: the child's text blocks only. */
  notice: string
  textDeltas: number
  reasoningDeltas: number
  /** The restored checkout thread entry before the turn, for a continuation. */
  beforeThreadId?: string
  /** The thread the adapter used and remembered for this turn. */
  afterThreadId?: string
}

interface StartRecord {
  provider: string
  route: string
  model?: string
  effort?: string
  delivery: string
  label: string
  childId: string
}

interface RoleEntry {
  unit: string
  reviewer: string
  owner: string
  provider: string
  fingerprint: string
  childId: string
  name: string
  cwd: string
  updatedAt: string
  thread?: { sessionId: string; threadId: string; cwd: string }
}

interface ReviewRecordFile {
  rule?: string
  verdict?: string
  digest?: string
  section?: string
  taskIds?: string[]
  findings?: unknown[]
  error?: string
  target?: { provider?: string; model?: string; reasoningEffort?: string }
}

async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 1_800_000,
): Promise<void> {
  const started = Date.now()
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('the live review did not settle in time')
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

/** The shipped workflows row config, read from its source of truth. */
async function shippedWorkflowsConfig(): Promise<Record<string, unknown>> {
  const parsed = parseYaml(
    await readFile(join(repoRoot, 'packages', 'setup', 'defaults.yml'), 'utf8'),
  ) as Array<{ id?: string; config?: Record<string, unknown> }>
  const row = parsed.find((entry) => entry.id === 'dsh-studio-workflows')
  if (row?.config === undefined) {
    throw new Error('the setup defaults do not configure the dsh-studio-workflows row')
  }
  return row.config
}

/** One visible-thread entry the codex-cli adapter persisted in a checkout. */
function visibleThreadId(cwd: string, sessionId: string): string | undefined {
  try {
    const parsed = JSON.parse(
      readFileSync(join(cwd, '.dsh', 'delegation', 'codex-visible-threads.json'), 'utf8'),
    ) as { threads?: Array<{ sessionId?: string; threadId?: string }> }
    return parsed.threads?.find((entry) => entry.sessionId === sessionId)?.threadId
  } catch {
    return undefined
  }
}

describe('live review role child through the built bundles (manual)', () => {
  it('runs the shipped spawn/codex-cli reviewer, reuses one unit child and thread, and starts a second unit child', async () => {
    const shipped = await shippedWorkflowsConfig()
    const reviewers = shipped.reviewers as Record<
      string,
      {
        provider?: string
        agentOptions?: { provider?: string }
        model?: string
        reasoningEffort?: string
        fallback?: string
      }
    >
    expect(reviewers.codex?.provider).toBe('spawn')
    expect(reviewers.codex?.agentOptions?.provider).toBe('codex-cli')
    expect(reviewers.codex?.model).toBe('gpt-6.2-astra')
    expect(reviewers.codex?.reasoningEffort).toBe('xhigh')
    expect(reviewers.codex?.fallback).toBe('flash')

    const root = await mkdtemp(join(tmpdir(), 'workflows-live-review-'))
    const workspace = join(root, 'workspace')
    const home = join(root, 'home')
    process.env.DSH_HOME = home
    process.env.DSH_WORKFLOWS_HOST_KEY = 'a'.repeat(64)
    await mkdir(workspace, { recursive: true })
    await mkdir(home, { recursive: true })
    try {
      const change = join(workspace, 'openspec', 'changes', 'live-check')
      await mkdir(join(change, 'specs', 'live-check'), { recursive: true })
      await writeFile(join(workspace, '.gitignore'), '.dsh/\n', 'utf8')
      await writeFile(
        join(workspace, 'openspec', 'review-approval.json'),
        '{"version":1,"archiveGate":true}\n',
      )
      await writeFile(
        join(change, 'proposal.md'),
        '# Proposal\n\nAdd one banner line to lane.txt so the live review has a concrete, verifiable task, and one flag line to flag.txt for a second lane unit.\n',
        'utf8',
      )
      await writeFile(
        join(change, 'design.md'),
        '# Design\n\nlane.txt contains exactly the single line `banner=live`; flag.txt contains exactly the single line `flag=live`; no other file changes. Acceptance: read each file and confirm its line.\n',
        'utf8',
      )
      await writeFile(
        join(change, 'specs', 'live-check', 'spec.md'),
        '# Spec\n\n## Requirement: Lane banner\n\n`lane.txt` SHALL contain the single line `banner=live` and `flag.txt` SHALL contain the single line `flag=live`.\n\n### Scenario: Banner present\n\n- **WHEN** `lane.txt` is read\n- **THEN** its only line is `banner=live`\n',
        'utf8',
      )
      await writeFile(
        join(change, 'tasks.md'),
        '# Tasks\n\n## 1. Live lane\n\n- [x] 1.1 Set lane.txt to the single line `banner=live`\n- [ ] 1.2 Confirm lane.txt contains `banner=live`\n\n## 2. Second lane\n\n- [x] 2.1 Set flag.txt to the single line `flag=live`\n- [ ] 2.2 Confirm flag.txt contains `flag=live`\n',
        'utf8',
      )
      await writeFile(join(workspace, 'lane.txt'), 'banner=live\n', 'utf8')
      await writeFile(join(workspace, 'flag.txt'), 'flag=live\n', 'utf8')
      const git = (...args: string[]): void => {
        execFileSync('git', args, { cwd: workspace, stdio: 'ignore' })
      }
      git('init')
      git('config', 'user.name', 'live-review')
      git('config', 'user.email', 'live-review@example.test')
      git('add', '-A')
      git('commit', '-m', 'init')

      const workflows = await import(pathToFileURL(join(packageDir, 'lib', 'index.js')).href)
      const codex = await import(pathToFileURL(join(codexDir, 'lib', 'index.js')).href)
      const adapterHolder: { current?: FakeAdapter } = {}
      const adapters: Array<{ providers: string[]; adapter: FakeAdapter }> = []
      const children: ChildRecord[] = []
      const starts: StartRecord[] = []
      const sends: Array<{ childId: string }> = []
      const interrupts: string[] = []
      const childSessions = new Map<string, { id: string; cwd: string }>()
      const childEndListeners = new Set<(info: unknown) => void>()

      /** One adapter turn for one emulated native child. */
      const runTurn = async (
        child: ChildRecord,
        prompt: string,
        signal: AbortSignal | undefined,
      ): Promise<TurnEvidence> => {
        const adapter = adapterHolder.current
        if (adapter === undefined) throw new Error('the codex-cli adapter is not registered')
        const beforeThreadId = visibleThreadId(child.cwd, child.id)
        const chunks: AdapterChunk[] = []
        for await (const chunk of adapter.stream({
          provider: 'codex-cli',
          ...(child.model === undefined ? {} : { model: child.model }),
          ...(child.effort === undefined ? {} : { reasoningEffort: child.effort }),
          sessionId: child.id,
          messages: [
            {
              id: `${child.id}-turn-${String(child.turns.length + 1)}`,
              role: 'user',
              source: { kind: 'user' },
              content: [{ type: 'text', text: prompt }],
            },
          ],
          signal: signal ?? new AbortController().signal,
        })) {
          chunks.push(chunk as AdapterChunk)
        }
        const finish = chunks.at(-1)
        if (finish?.type !== 'finish') {
          throw new Error('the codex-cli adapter stream did not end with a finish chunk')
        }
        if (finish.reason?.kind !== 'stop') {
          throw new Error(
            `the live Codex turn failed: ${finish.reason?.failure?.message ?? JSON.stringify(finish.reason)}`,
          )
        }
        const transcript = chunks
          .filter((chunk) => chunk.type === 'reasoning-delta')
          .map((chunk) => chunk.text ?? '')
          .join('')
        const texts = chunks
          .filter((chunk) => chunk.type === 'text-delta')
          .map((chunk) => chunk.text ?? '')
        if (texts.length !== 1) {
          throw new Error(`the adapter emitted ${texts.length} final-answer text blocks`)
        }
        const answer = texts[0] ?? ''
        if (answer.trim() === '') throw new Error('the adapter emitted a blank final answer')
        const evidence: TurnEvidence = {
          prompt,
          transcript,
          answer,
          // A parent-delivered native settlement carries the child's text
          // blocks only; the transcript is its reasoning block.
          notice: answer,
          textDeltas: texts.length,
          reasoningDeltas: chunks.filter((chunk) => chunk.type === 'reasoning-delta').length,
          ...(beforeThreadId === undefined ? {} : { beforeThreadId }),
          ...(visibleThreadId(child.cwd, child.id) === undefined
            ? {}
            : { afterThreadId: visibleThreadId(child.cwd, child.id) }),
        }
        child.turns.push(evidence)
        return evidence
      }

      const provider = {
        name: 'spawn',
        capabilities: { agentOptions: true },
        prepareContinuable: async () => undefined,
      }
      const subagents = {
        getProvider: (name: string) => (name === 'spawn' ? provider : undefined),
        async startActivation(spec: {
          provider: string
          label?: string
          prompt: Array<{ type: string; text: string }>
          cwd?: string
          signal?: AbortSignal
          delivery?: string
          agentOptions?: Record<string, unknown>
        }) {
          if (spec.provider !== 'spawn') throw new Error(`unexpected provider ${spec.provider}`)
          if (spec.cwd === undefined) throw new Error('a review child needs a cwd')
          if (spec.agentOptions?.provider !== 'codex-cli') {
            throw new Error(
              `the review child route is not codex-cli: ${String(spec.agentOptions?.provider)}`,
            )
          }
          const id = `child-${String(children.length + 1)}`
          const child: ChildRecord = {
            id,
            name: `agent-${String(children.length + 1)}`,
            provider: spec.provider,
            route: String(spec.agentOptions.provider),
            ...(typeof spec.agentOptions.model === 'string'
              ? { model: spec.agentOptions.model }
              : {}),
            ...(typeof spec.agentOptions.reasoningEffort === 'string'
              ? { effort: spec.agentOptions.reasoningEffort }
              : {}),
            cwd: spec.cwd,
            delivery: spec.delivery ?? 'caller',
            label: spec.label ?? '',
            turns: [],
          }
          children.push(child)
          childSessions.set(id, { id, cwd: child.cwd })
          starts.push({
            provider: child.provider,
            route: child.route,
            ...(child.model === undefined ? {} : { model: child.model }),
            ...(child.effort === undefined ? {} : { effort: child.effort }),
            delivery: child.delivery,
            label: child.label,
            childId: child.id,
          })
          const prompt = spec.prompt.map((block) => block.text).join('\n')
          const turn = await runTurn(child, prompt, spec.signal)
          return {
            childId: id,
            name: child.name,
            result: Promise.resolve({
              output: [
                { type: 'reasoning', text: turn.transcript },
                { type: 'text', text: turn.answer },
              ],
              stopReason: 'completed',
            }),
            dispose: async () => undefined,
          }
        },
        async sendMessage(
          _sender: unknown,
          target: unknown,
          content: Array<{ type: string; text: string }>,
          options?: { signal?: AbortSignal },
        ) {
          const child = children.find((entry) => entry.id === String(target))
          if (child === undefined) throw new Error(`unknown review role child ${String(target)}`)
          sends.push({ childId: child.id })
          const prompt = content.map((block) => block.text).join('\n')
          // DSH admits the prompt before the turn settles: return the receipt,
          // then publish the settlement when the turn completes. Emitting it
          // before admission would be discarded as a stale settlement.
          void (async () => {
            try {
              const turn = await runTurn(child, prompt, options?.signal)
              for (const listener of [...childEndListeners]) {
                listener({
                  id: child.id,
                  stopReason: 'completed',
                  lastAssistantMessage: [
                    { type: 'reasoning', text: turn.transcript },
                    { type: 'text', text: turn.answer },
                  ],
                })
              }
            } catch {
              for (const listener of [...childEndListeners]) {
                listener({ id: child.id, stopReason: 'error' })
              }
            }
          })()
          return 'message-1'
        },
        interrupt: (target: unknown) => {
          interrupts.push(String(target))
        },
      }
      const tools: Array<{
        name: string
        execute: (args: unknown, exec: unknown) => Promise<unknown>
      }> = []
      const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
      const agent = {
        id: 'session-live',
        session: { id: 'session-live', header: { origin: 'root' as const } },
        ctx: {
          on(name: string, listener: (...args: unknown[]) => unknown) {
            if (name !== 'subagent/end') return () => undefined
            childEndListeners.add(listener as (info: unknown) => void)
            return () => childEndListeners.delete(listener as (info: unknown) => void)
          },
        },
        steer: () => undefined,
        inject: () => undefined,
        inbox: { remove: () => true },
      }
      const services = {
        agents: { get: () => agent, list: () => [agent] },
        sessions: { get: (id: unknown) => childSessions.get(String(id)) },
        workingDirectory: {
          get: (session?: { id?: unknown }) =>
            session?.id === undefined
              ? workspace
              : (childSessions.get(String(session.id))?.cwd ?? workspace),
        },
        fs: {
          resolve: async (path: string) => ({ targetKey: path }),
          watch: async () => async () => undefined,
        },
        connection: { fetch: { register: () => () => undefined } },
        tools: {
          register: (definition: { name: string }) => {
            tools.push(definition as never)
            return () => undefined
          },
          get: (name: string) => tools.find((tool) => tool.name === name),
        },
        commands: { register: () => () => undefined },
        systemPrompt: { context: () => () => undefined },
        subagents,
        llm: {
          registerAdapter(providers: string[], adapter: FakeAdapter) {
            adapters.push({ providers, adapter })
            return () => undefined
          },
        },
      }
      const ctx = {
        ...services,
        subprocess: { spawn: realSpawn },
        logger: { warn: () => undefined },
        get: (name: string) => (services as Record<string, unknown>)[name],
        provide: () => undefined,
        on(name: string, listener: (...args: unknown[]) => unknown) {
          const list = listeners.get(name) ?? []
          list.push(listener)
          listeners.set(name, list)
          return () => undefined
        },
        effect: (callback: () => () => void) => {
          callback()
          return () => undefined
        },
      }
      codex.apply(ctx)
      const registration = adapters[0]
      if (registration === undefined) throw new Error('the codex-cli adapter is missing')
      expect(registration.providers).toEqual(['codex-cli'])
      adapterHolder.current = registration.adapter
      workflows.apply(ctx as never, shipped as never)
      const tool = tools.find((entry) => entry.name === 'workflows')
      if (tool === undefined) throw new Error('the workflows tool is missing')
      // A model-originated review start binds to the caller's live turn; the
      // real host emits `agent/pre-step` from its agent loop before the model
      // step. Emitting it once gives the tool the same live turn (and journals
      // the open turn) so the review is not left pending.
      const turnSignal = new AbortController()
      const emitPreStep = async (): Promise<void> => {
        const payload = {
          agent,
          session: agent.session,
          turn: 1,
          step: 1,
          signal: turnSignal.signal,
          messages: [
            {
              role: 'user',
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'review the live-check change' }],
            },
          ],
        }
        for (const listener of listeners.get('agent/pre-step') ?? []) {
          await (listener as (event: unknown, next: () => Promise<void>) => unknown)(
            payload,
            async () => undefined,
          )
        }
      }
      await emitPreStep()
      const start = async (section: string): Promise<string> => {
        const result = (await tool.execute(
          { action: 'start', definitionId: 'task-review', change: 'live-check', section },
          { agent },
        )) as { text?: string }
        expect(result.text ?? '').toContain('started at step "review"')
        return /run "?([^"\s]+)"? started/u.exec(result.text ?? '')?.[1] ?? ''
      }
      const recordPath = join(
        workspace,
        '.dsh',
        'workflows',
        'records',
        'task-review',
        'live-check',
        'tasks',
      )
      const approvals = join(workspace, 'openspec', 'changes', 'live-check', 'reviews')
      const rolesPath = join(workspace, '.dsh', 'workflows', 'review-roles.json')
      const records = async (): Promise<ReviewRecordFile[]> => {
        const files = await readdir(recordPath).catch(() => [] as string[])
        return Promise.all(
          files.map(
            async (file) =>
              JSON.parse(await readFile(join(recordPath, file), 'utf8')) as ReviewRecordFile,
          ),
        )
      }
      const approvalFiles = async (): Promise<string[]> =>
        readdir(approvals).catch(() => [] as string[])
      const approvalRecords = async (): Promise<ReviewRecordFile[]> => {
        const files = await approvalFiles()
        return Promise.all(
          files.map(
            async (file) =>
              JSON.parse(await readFile(join(approvals, file), 'utf8')) as ReviewRecordFile,
          ),
        )
      }
      const roleEntries = async (): Promise<RoleEntry[]> => {
        try {
          const parsed = JSON.parse(await readFile(rolesPath, 'utf8')) as { roles?: RoleEntry[] }
          return parsed.roles ?? []
        } catch {
          return []
        }
      }

      // Round 1: section 1 covers only its first checked task.
      const firstRunId = await start('1')
      await waitFor(async () => (await records()).length === 1)
      const firstRecord = (await records())[0] as ReviewRecordFile
      expect(firstRecord.verdict, JSON.stringify(firstRecord)).toBe('PASS')
      expect(firstRecord.target?.provider).toBe('spawn')
      expect(firstRecord.target?.model).toBe('gpt-6.2-astra')
      expect(firstRecord.target?.reasoningEffort).toBe('xhigh')
      await waitFor(async () => (await approvalFiles()).length === 1, 60_000)
      const firstApproval = (await approvalRecords())[0] as ReviewRecordFile
      expect(firstApproval.target?.provider).toBe('spawn')

      // The reviewer child is a native spawn child on the internal codex-cli
      // route, and its settlement text is the final answer only.
      expect(starts).toHaveLength(1)
      expect(children).toHaveLength(1)
      const firstChild = children[0] as ChildRecord
      expect(starts[0]?.provider).toBe('spawn')
      expect(starts[0]?.route).toBe('codex-cli')
      expect(starts[0]?.model).toBe('gpt-6.2-astra')
      expect(starts[0]?.effort).toBe('xhigh')
      expect(starts[0]?.delivery).toBe('parent')
      expect(starts[0]?.label).toBe('delegation:task-review')
      const firstTurn = firstChild.turns[0] as TurnEvidence
      expect(firstTurn.reasoningDeltas).toBeGreaterThan(0)
      expect(firstTurn.textDeltas).toBe(1)
      expect(firstTurn.transcript.trim().length).toBeGreaterThan(0)
      expect(firstTurn.transcript).not.toBe(firstTurn.answer)
      expect(firstTurn.notice).toBe(firstTurn.answer)
      expect(firstTurn.answer).toContain(firstRecord.digest ?? '')
      expect(firstTurn.afterThreadId).toBeDefined()

      await waitFor(async () => (await roleEntries()).length === 1, 60_000)
      const firstRole = (await roleEntries()).find(
        (entry) => entry.unit === 'review:live-check:section:1',
      ) as RoleEntry
      expect(firstRole.childId).toBe(firstChild.id)
      expect(firstRole.provider).toBe('spawn')
      expect(firstRole.owner).toBe('session-live')
      const unitThread = firstRole.thread?.threadId
      expect(unitThread).toBe(firstTurn.afterThreadId)

      // Release the settled round's run: the next start of the same unit must
      // build a new round, not wait on the finished one.
      const { listAuthenticatedRuns } = await import(
        pathToFileURL(join(packageDir, 'lib', 'runs.js')).href
      )
      const { HostAuth } = await import(pathToFileURL(join(packageDir, 'lib', 'host-auth.js')).href)
      const harnessAuth = HostAuth.fromKey(Buffer.from('a'.repeat(64), 'hex'))
      await tool.execute({ action: 'cancel', runId: firstRunId }, { agent })
      await waitFor(async () => {
        const runs = (await listAuthenticatedRuns(workspace, harnessAuth)) as Array<{
          id: string
          status: string
        }>
        return runs.find((run) => run.id === firstRunId)?.status === 'cancelled'
      }, 60_000)

      // Round 2: ticking the second task keeps the unit key and expands its
      // coverage; the same unit child continues while section 2 starts its own
      // child in parallel.
      await writeFile(
        join(change, 'tasks.md'),
        '# Tasks\n\n## 1. Live lane\n\n- [x] 1.1 Set lane.txt to the single line `banner=live`\n- [x] 1.2 Confirm lane.txt contains `banner=live`\n\n## 2. Second lane\n\n- [x] 2.1 Set flag.txt to the single line `flag=live`\n- [ ] 2.2 Confirm flag.txt contains `flag=live`\n',
        'utf8',
      )
      // Delete the disposable checkout's thread map after round one: round two
      // must still resume the same Codex thread from the unit role store, not
      // from a checkout file that happened to survive.
      await rm(join(firstRole.cwd, '.dsh', 'delegation', 'codex-visible-threads.json'), {
        force: true,
      })
      await start('1')
      await start('2')
      // Wait for the second round's record, not just any two files: section 1's
      // old record may still be on disk when section 2 finishes first.
      await waitFor(async () => {
        const list = await records()
        const failed = list.find((record) => record.verdict === 'ERROR')
        if (failed !== undefined) {
          throw new Error(`the live review settled an ERROR record: ${JSON.stringify(failed)}`)
        }
        const continued = list.some(
          (record) =>
            record.section === '1' &&
            record.verdict === 'PASS' &&
            record.digest !== firstRecord.digest,
        )
        const other = list.some((record) => record.section === '2' && record.verdict === 'PASS')
        return continued && other
      })
      const settledRecords = await records()
      const secondRound = settledRecords.find(
        (record) => record.section === '1' && record.digest !== firstRecord.digest,
      )
      const otherUnit = settledRecords.find(
        (record) => record.section === '2' && record.verdict === 'PASS',
      )
      expect(secondRound?.verdict, JSON.stringify(settledRecords)).toBe('PASS')
      expect(otherUnit?.verdict, JSON.stringify(settledRecords)).toBe('PASS')
      expect(secondRound?.digest).not.toBe(firstRecord.digest)
      expect(secondRound?.target?.provider).toBe('spawn')
      expect(otherUnit?.target?.provider).toBe('spawn')
      await waitFor(async () => (await approvalFiles()).length === 3, 60_000)
      for (const approval of await approvalRecords()) {
        expect(approval.target?.provider).toBe('spawn')
      }

      // One child per unit: the second round continued child 1, and section 2
      // started child 2. The same Codex thread resumed across snapshot cleanup.
      expect(starts).toHaveLength(2)
      expect(children).toHaveLength(2)
      expect(sends).toHaveLength(1)
      expect(sends[0]?.childId).toBe(firstChild.id)
      expect(firstChild.turns).toHaveLength(2)
      const secondTurn = firstChild.turns[1] as TurnEvidence
      expect(secondTurn.beforeThreadId).toBe(unitThread)
      expect(secondTurn.afterThreadId).toBe(unitThread)
      expect(secondTurn.answer).toContain(secondRound?.digest ?? '')
      expect(secondTurn.notice).toBe(secondTurn.answer)
      const otherChild = children[1] as ChildRecord
      expect(otherChild.id).not.toBe(firstChild.id)
      const otherTurn = otherChild.turns[0] as TurnEvidence
      expect(otherTurn.afterThreadId).not.toBe(unitThread)
      expect(interrupts).toHaveLength(0)

      await waitFor(async () => (await roleEntries()).length === 2, 60_000)
      const finalRoles = await roleEntries()
      const reusedRole = finalRoles.find((entry) => entry.unit === 'review:live-check:section:1')
      const otherRole = finalRoles.find((entry) => entry.unit === 'review:live-check:section:2')
      expect(reusedRole?.childId).toBe(firstChild.id)
      expect(reusedRole?.thread?.threadId).toBe(unitThread)
      expect(otherRole?.childId).toBe(otherChild.id)
      expect(otherRole?.thread?.threadId).toBe(otherTurn.afterThreadId)

      // The throwaway home stayed untouched and the built bundles wrote every
      // round's record and committed approval in the workspace. The report
      // outlives the run under the git-ignored `.tmp/` scratch tree.
      expect(await readdir(home)).toEqual([])
      const reportPath = join(repoRoot, '.tmp', 'manual', 'live-review-report.json')
      await mkdir(join(repoRoot, '.tmp', 'manual'), { recursive: true })
      await writeFile(
        reportPath,
        JSON.stringify(
          {
            workspace,
            records: recordPath,
            approvals,
            roleStore: rolesPath,
            shippedReviewer: reviewers.codex,
            children: children.map((child) => ({
              id: child.id,
              name: child.name,
              route: child.route,
              model: child.model,
              effort: child.effort,
              turns: child.turns.map((turn) => ({
                textDeltas: turn.textDeltas,
                reasoningDeltas: turn.reasoningDeltas,
                beforeThreadId: turn.beforeThreadId,
                afterThreadId: turn.afterThreadId,
                answer: turn.answer,
                notice: turn.notice,
              })),
            })),
            starts,
            sends,
            roles: finalRoles,
            recordEvidence: [...settledRecords, ...(await approvalRecords())].map((record) => ({
              rule: record.rule,
              section: record.section,
              digest: record.digest,
              verdict: record.verdict,
              provider: record.target?.provider,
              model: record.target?.model,
              reasoningEffort: record.target?.reasoningEffort,
            })),
            firstDigest: firstRecord.digest,
            secondDigest: secondRound?.digest,
            otherDigest: otherUnit?.digest,
          },
          null,
          2,
        ),
        'utf8',
      )
      console.log('LIVE-REVIEW-REPORT', reportPath)
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  }, 1_800_000)
})
