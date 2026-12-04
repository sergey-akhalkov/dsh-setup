import { spawn as spawnProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

/**
 * Manual live acceptance for the hidden `codex-cli` route (not part of `pnpm test`).
 *
 * Run with: `pnpm exec vitest run --config scripts/manual/vitest.config.ts`
 *
 * It drives the registered `codex-cli` adapter from the shipped `lib/index.js`
 * against the real bundled `@openai/codex` binary with real subprocesses and the
 * owner's existing `~/.codex` login. The host seams (`@deepseek-ai/dsh-subagent`,
 * `@deepseek-ai/dsh-tools`) are mocked exactly as the package unit tests mock
 * them; the adapter, wire protocol, binary, and status resolution are real. The
 * signed-out case isolates `CODEX_HOME` through a `.cmd` wrapper selected via
 * `codexPath`, so the owner's real login is never touched.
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

const packageDir = fileURLToPath(new URL('..', import.meta.url))
const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

interface SpawnSpec {
  argv: string[]
  cwd: string
  env: Record<string, string | undefined>
}

interface FakeAdapter {
  stream: (options: unknown) => AsyncIterable<unknown>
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

async function loadPlugin() {
  return import(pathToFileURL(join(packageDir, 'lib', 'index.js')).href)
}

/** Capture the registered hidden route adapter. */
function createContext(cwd: string = repoRoot) {
  const adapters: { providers: string[]; adapter: FakeAdapter }[] = []
  const childSession = { id: 'manual-child', cwd }
  const ctx = {
    sessions: {
      get() {
        return childSession
      },
    },
    workingDirectory: {
      get() {
        return childSession.cwd
      },
    },
    subprocess: { spawn: realSpawn },
    tools: {
      register() {
        return () => {}
      },
    },
    llm: {
      registerAdapter(providers: string[], adapter: FakeAdapter) {
        adapters.push({ providers, adapter })
        return () => {}
      },
    },
    logger: { warn: () => {} },
  }
  return { ctx, adapters }
}

/** One adapter request shaped like the visible child's `codex-cli` model call. */
function adapterRequest(prompt: string, signal: AbortSignal) {
  return {
    provider: 'codex-cli',
    model: 'gpt-6.2-astra',
    reasoningEffort: 'xhigh',
    sessionId: 'manual-child',
    messages: [
      {
        id: 'manual-user',
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: prompt }],
      },
    ],
    signal,
  }
}

async function collectChunks(stream: AsyncIterable<unknown>): Promise<unknown[]> {
  const chunks: unknown[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

function adapterFor(adapters: { providers: string[]; adapter: FakeAdapter }[]): FakeAdapter {
  const registration = adapters[0]
  if (registration === undefined) throw new Error('codex-cli adapter missing')
  expect(registration.providers).toEqual(['codex-cli'])
  return registration.adapter
}

function finishOf(chunks: readonly unknown[]): { type: string; reason: unknown } {
  const finish = chunks.at(-1) as { type?: string; reason?: unknown } | undefined
  if (finish?.type !== 'finish') throw new Error('adapter stream did not end with a finish chunk')
  return finish as { type: string; reason: unknown }
}

describe('live codex-cli route acceptance (manual)', () => {
  it('reports status and completes an authenticated turn', async () => {
    const plugin = await loadPlugin()
    const report = await plugin.codexSubagentStatus({
      cwd: repoRoot,
      env: process.env as Record<string, string>,
      signal: new AbortController().signal,
      spawn: realSpawn,
    })
    console.log('STATUS', JSON.stringify(report, null, 2))
    expect(report.found).toBe(true)
    expect(report.version).toBe('0.170.0')
    expect(report.source).toBe('bundled')
    expect(report.bundledVersion).toBe('0.170.0')
    expect(report.loginCommand).toContain('login')

    const workspace = mkdtempSync(join(tmpdir(), 'codex-live-turn-'))
    try {
      const { ctx: turnContext, adapters: turnAdapters } = createContext(workspace)
      plugin.apply(turnContext)
      const turnAdapter = adapterFor(turnAdapters)
      const chunks = await collectChunks(
        turnAdapter.stream(
          adapterRequest(
            'Reply with exactly the token PROVIDER-0.170.0 and nothing else.',
            new AbortController().signal,
          ),
        ),
      )
      console.log('AUTHENTICATED', JSON.stringify(chunks, null, 2))
      expect(finishOf(chunks).reason).toEqual({ kind: 'stop' })
      const reasoning = chunks.filter(
        (chunk) => (chunk as { type: string }).type === 'reasoning-delta',
      ) as { text: string }[]
      const text = chunks.filter((chunk) => (chunk as { type: string }).type === 'text-delta') as {
        text: string
      }[]
      expect(reasoning.length).toBeGreaterThan(0)
      expect(text).toHaveLength(1)
      expect(text[0]?.text).toContain('PROVIDER-0.170.0')
    } finally {
      rmSync(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  }, 180_000)

  it('reports the login next action for an isolated signed-out home', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-live-signed-out-'))
    const home = join(root, 'home')
    mkdirSync(home, { recursive: true })
    const requireFromHere = createRequire(pathToFileURL(join(packageDir, 'lib', 'index.js')).href)
    const manifestPath = requireFromHere.resolve('@openai/codex/package.json')
    const vendorRoot = join(
      dirname(createRequire(manifestPath).resolve('@openai/codex-win32-x64/package.json')),
      'vendor',
    )
    const real = join(vendorRoot, 'x86_64-pc-windows-msvc', 'bin', 'codex.exe')
    const shim = join(root, 'codex-signed-out.cmd')
    writeFileSync(shim, `@echo off\r\nset "CODEX_HOME=${home}"\r\n"${real}" %*\r\n`, 'utf8')
    try {
      const plugin = await loadPlugin()
      const { ctx, adapters } = createContext(root)
      plugin.apply(ctx, { codexPath: shim })
      const adapter = adapterFor(adapters)
      const chunks = await collectChunks(
        adapter.stream(adapterRequest('Signed out check.', new AbortController().signal)),
      )
      console.log('SIGNED-OUT', JSON.stringify(chunks, null, 2))
      const finish = finishOf(chunks)
      expect(finish.reason).toMatchObject({ kind: 'error' })
      const failure = (finish.reason as { failure: { message: string } }).failure
      expect(failure.message).toMatch(/not authenticated|HTTP status: 401/iu)
      expect(failure.message).toMatch(/login/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 180_000)
})
