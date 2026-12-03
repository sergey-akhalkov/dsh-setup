import { spawn as spawnProcess } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CodexAppServerWire as DeclaredCodexWire } from '../lib/index.js'

/** Must match the runtime constants; a CMD shim carries its wrapper here. */
const SHIM_WRAPPER_ENV = 'CODEX_SHIM_WRAPPER'
const SHIM_EXECUTABLE_ENV = 'CODEX_SHIM_EXECUTABLE'
const SHIM_ARG_ENV_PREFIX = 'CODEX_SHIM_ARG_'

/** True when every character is in the ASCII range (batch wrapper must be). */
function isAscii(text: string): boolean {
  return [...text].every((character) => character.charCodeAt(0) <= 0x7f)
}

// The published DSH packages have peer dependencies the repository installs
// explicitly, not via autoInstallPeers. Mock the two host seams the fork calls
// so these tests exercise the fork's code against the documented contracts.
const { stderrWrites } = vi.hoisted(() => ({ stderrWrites: [] as unknown[] }))

// Record direct host-stderr writes while still delegating every other fs call.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const writeFileSync = ((
    file: Parameters<typeof actual.writeFileSync>[0],
    data: Parameters<typeof actual.writeFileSync>[1],
    options?: Parameters<typeof actual.writeFileSync>[2],
  ): void => {
    if (file === process.stderr.fd) {
      stderrWrites.push(data)
      return
    }
    if (options === undefined) actual.writeFileSync(file, data)
    else actual.writeFileSync(file, data, options)
  }) as typeof actual.writeFileSync
  return { ...actual, writeFileSync }
})

vi.mock('@deepseek-ai/dsh-subagent', () => ({
  NO_START_CAPABILITIES: Object.freeze({
    agentOptions: false,
    agentPreset: false,
    outputSchema: false,
    depthLimit: false,
  }),
  assertPositiveFinite(_prefix: string, name: string, value: number) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`${name} must be a positive finite number`)
    }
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

interface FakeCodexWire {
  start: () => void
  initialize: (signal: AbortSignal) => Promise<void>
  startThread: (cwd: string, signal: AbortSignal, ephemeral?: boolean) => Promise<string>
  runTurn: (
    texts: readonly string[],
    signal: AbortSignal,
  ) => Promise<{ output: { type: string; text: string }[]; stopReason: string }>
  collectTranscript: () => string
  close: () => void
}

interface PluginModule {
  name: string
  inject: string[]
  apply: (ctx: unknown, config?: Record<string, unknown>) => void
  CodexAppServerWire: new (
    input: PassThrough,
    output: PassThrough,
    permissionMode: string,
    model?: string,
    sandbox?: string,
    reasoningEffort?: string,
    recordTranscript?: boolean,
  ) => FakeCodexWire
  discoverCodexPath: (
    codexPath: string | undefined,
    env: Record<string, string | undefined>,
    platform?: string,
    bundled?: BundledInfo,
  ) => { path?: string; source: DiscoverySource }
  parseCodexVersion: (output: string) => string | undefined
  codexSpawnPlan: (
    executable: string,
    args: readonly string[],
    options?: {
      platform?: string
      env?: Record<string, string | undefined>
    },
  ) => { argv: string[]; env: Record<string, string>; cleanup: () => void }
  codexAppServerArgs: () => string[]
  codexLoginCommand: (executable?: string) => string
  bundledCodexInfo: () => BundledInfo
  resolveCodexCli: (options: FakeResolveOptions) => Promise<{
    path: string
    version: string
    source: DiscoverySource
    bundledVersion?: string
  }>
  codexSubagentStatus: (options: FakeResolveOptions) => Promise<StatusReport>
}

type DiscoverySource = 'config' | 'bundled' | 'PATH'

interface BundledInfo {
  path?: string
  version?: string
}

interface StatusReport {
  found: boolean
  path?: string
  version?: string
  source?: DiscoverySource
  bundledVersion?: string
  loginCommand: string
  codexHome: string
  snippet: string
  error?: string
}

interface FakeResolveOptions {
  codexPath?: string
  env?: Record<string, string>
  cwd: string
  graceMs?: number
  signal?: AbortSignal
  spawn: (spec: SpawnSpec) => FakeHandle
  bundled?: BundledInfo
}

interface SpawnSpec {
  argv: string[]
  cwd: string
  graceMs: number
  env: Record<string, string | undefined>
  signal?: AbortSignal
  stdio: unknown
}

interface FakeHandle {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  done: Promise<{ exitCode: number | null; signal: string | null }>
  terminate: () => void
  waitForExit: () => Promise<void>
}

let modulePromise: Promise<PluginModule> | undefined

async function loadPlugin(): Promise<PluginModule> {
  modulePromise ??= import(pathToFileURL(join(packageDir, 'lib', 'index.js')).href).then(
    (module) => module as unknown as PluginModule,
  )
  return modulePromise
}

const temporaryDirectories: string[] = []

function temporaryDirectory(): string {
  const directory = join(
    tmpdir(),
    `dsh-codex-subagent-test-${String(Math.random()).slice(2)}${String(Date.now())}`,
  )
  mkdirSync(directory, { recursive: true })
  temporaryDirectories.push(directory)
  return directory
}

/** Poll for an async fake observation; app-server startup spans a few awaits. */
async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for ${label}`)
}

afterEach(() => {
  vi.restoreAllMocks()
})

function versionHandle(text: string, exitCode = 0, stderrText = ''): FakeHandle {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  queueMicrotask(() => {
    stdout.end(text)
    stderr.end(stderrText)
  })
  return {
    stdin,
    stdout,
    stderr,
    done: Promise.resolve({ exitCode, signal: null }),
    terminate: () => {},
    waitForExit: () => Promise.resolve(),
  }
}

interface RecordedRequest {
  id?: number
  method?: string
  params?: Record<string, unknown>
}

type AppServerMode =
  | 'success'
  | 'max-tokens'
  | 'interrupted'
  | 'mismatch'
  | 'stall'
  | 'noncompleted'
  | 'unauthorized'
  | 'crash'
  | 'active'

interface FakeAppServer {
  handle: FakeHandle
  requests: RecordedRequest[]
  spawnArgv: string[][]
  spawnSpecs: SpawnSpec[]
  terminated: () => boolean
  /** Resolves once the turn is active and the adapter has committed its turn id. */
  turnActive: Promise<void>
  /** Complete an active turn successfully, as the real app-server would. */
  completeTurn: () => void
  /** The thread id this app-server currently serves. */
  threadId: () => string
}

interface FakeUsageCounts {
  totalTokens: number
  inputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
}

interface FakeAppServerOptions {
  threadId?: string
  resumeError?: string
  /** Set false to simulate an app-server that reports no token usage. */
  usage?: boolean
  /** Override the canonical 0.170.0 token counts. */
  usageCounts?: FakeUsageCounts
  /** Per-response usage deltas; each sends one `thread/tokenUsage/updated`. */
  usageDeltas?: readonly FakeUsageCounts[]
  /** Cumulative thread totals carried beside each delta (must be ignored). */
  usageTotals?: readonly number[]
  /** Usage notifications sent before the `turn/start` response, as a resume replays them. */
  earlyUsageReplay?: readonly { turnId: string; counts: FakeUsageCounts }[]
  /** A previous-turn `turn/started` sent before the `turn/start` response, as a resume replays it. */
  earlyTurnStartedReplay?: readonly { turnId: string }[]
  /** Scripted completed items; when set, they replace the default final answer. */
  items?: readonly Record<string, unknown>[]
  /** Scripted in-progress assistant deltas sent around the turn start. */
  assistantDeltas?: readonly { itemId: string; delta: string }[]
  /** Text written to child stderr once the turn starts. */
  stderrText?: string
  /** Throw from the handle's `waitForExit` to simulate unconfirmed quiescence. */
  waitForExitError?: string
}

function createAppServer(mode: AppServerMode, options: FakeAppServerOptions = {}): FakeAppServer {
  let activeThreadId = options.threadId ?? 'thread-1'
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const requests: RecordedRequest[] = []
  const spawnArgv: string[][] = []
  const spawnSpecs: SpawnSpec[] = []
  let terminated = false
  let resolveDone: (value: { exitCode: number | null; signal: string | null }) => void = () => {}
  let rejectDone: (error: Error) => void = () => {}
  const done = new Promise<{ exitCode: number | null; signal: string | null }>(
    (resolve, reject) => {
      resolveDone = resolve
      rejectDone = reject
    },
  )
  const send = (message: Record<string, unknown>): void => {
    if (!stdout.writableEnded) stdout.write(`${JSON.stringify(message)}\n`)
  }
  const terminate = (): void => {
    if (terminated) return
    terminated = true
    stdout.end()
    stderr.end()
    resolveDone({ exitCode: null, signal: 'SIGTERM' })
  }
  const usage = options.usageCounts ?? {
    // Canonical 0.170.0 counts: 5152 prompt includes 3072 cached reads.
    totalTokens: 5168,
    inputTokens: 5152,
    cachedInputTokens: 3072,
    cacheWriteInputTokens: 0,
    outputTokens: 16,
    reasoningOutputTokens: 0,
  }
  const sendUsageAt = (
    turnId: string,
    delta: FakeUsageCounts,
    total: FakeUsageCounts = delta,
  ): void => {
    send({
      jsonrpc: '2.0',
      method: 'thread/tokenUsage/updated',
      params: {
        threadId: activeThreadId,
        turnId,
        tokenUsage: { total, last: delta, modelContextWindow: 200000 },
      },
    })
  }
  const sendUsage = (): void => {
    if (options.usage === false) return
    const deltas = options.usageDeltas ?? [usage]
    for (const [index, delta] of deltas.entries()) {
      // The thread total is cumulative across turns; only `last` describes this response.
      const total =
        options.usageDeltas === undefined
          ? {
              ...usage,
              totalTokens: usage.totalTokens + 50,
              inputTokens: usage.inputTokens + 40,
              outputTokens: usage.outputTokens + 10,
            }
          : { ...delta, totalTokens: options.usageTotals?.[index] ?? delta.totalTokens }
      sendUsageAt('turn-1', delta, total)
    }
  }
  const sendAssistantDeltas = (): void => {
    for (const { itemId, delta } of options.assistantDeltas ?? []) {
      send({
        jsonrpc: '2.0',
        method: 'item/agentMessage/delta',
        params: { threadId: activeThreadId, turnId: 'turn-1', itemId, delta },
      })
    }
  }
  let turnHeld = false
  let resolveTurnActive: () => void = () => {}
  const turnActive = new Promise<void>((resolve) => {
    resolveTurnActive = resolve
  })
  const completeTurn = (): void => {
    if (!turnHeld) return
    turnHeld = false
    send({
      jsonrpc: '2.0',
      method: 'item/completed',
      params: {
        threadId: activeThreadId,
        turnId: 'turn-1',
        item: { type: 'agentMessage', phase: 'final_answer', text: 'review passed' },
      },
    })
    sendUsage()
    send({
      jsonrpc: '2.0',
      method: 'turn/completed',
      params: { threadId: activeThreadId, turn: { id: 'turn-1', status: 'completed' } },
    })
  }
  let buffer = ''
  const handle = (request: RecordedRequest): void => {
    if (request.method === 'initialize' && request.id !== undefined) {
      if (mode !== 'stall') send({ jsonrpc: '2.0', id: request.id, result: {} })
      return
    }
    if (request.method === 'thread/resume' && request.id !== undefined) {
      if (options.resumeError !== undefined) {
        send({
          jsonrpc: '2.0',
          id: request.id,
          error: { code: -32603, message: options.resumeError },
        })
      } else {
        activeThreadId = String(request.params?.threadId ?? activeThreadId)
        send({
          jsonrpc: '2.0',
          id: request.id,
          result: { thread: { id: activeThreadId, ephemeral: false } },
        })
      }
      return
    }
    if (request.method === 'thread/start' && request.id !== undefined) {
      if (mode === 'mismatch') {
        send({
          jsonrpc: '2.0',
          id: request.id,
          error: { code: -32601, message: 'Method not found' },
        })
        return
      }
      send({
        jsonrpc: '2.0',
        id: request.id,
        result: {
          thread: {
            id: activeThreadId,
            ephemeral: request.params?.ephemeral !== false,
          },
        },
      })
      if (mode === 'crash') {
        setTimeout(() => rejectDone(new Error('app-server crashed')), 0)
      }
      return
    }
    if (request.method === 'turn/interrupt' && request.id !== undefined) {
      send({ jsonrpc: '2.0', id: request.id, result: {} })
      if (turnHeld) {
        turnHeld = false
        send({
          jsonrpc: '2.0',
          method: 'turn/completed',
          params: { threadId: activeThreadId, turn: { id: 'turn-1', status: 'interrupted' } },
        })
      }
      return
    }
    if (request.method === 'turn/start' && request.id !== undefined) {
      for (const replay of options.earlyTurnStartedReplay ?? []) {
        send({
          jsonrpc: '2.0',
          method: 'turn/started',
          params: { threadId: activeThreadId, turn: { id: replay.turnId } },
        })
      }
      for (const replay of options.earlyUsageReplay ?? []) {
        sendUsageAt(replay.turnId, replay.counts)
      }
      send({ jsonrpc: '2.0', id: request.id, result: { turn: { id: 'turn-1' } } })
      if (mode === 'active') {
        turnHeld = true
        send({
          jsonrpc: '2.0',
          method: 'turn/started',
          params: { threadId: activeThreadId, turn: { id: 'turn-1' } },
        })
        sendAssistantDeltas()
        // Let the adapter commit the turn id before the test can abort it.
        setTimeout(resolveTurnActive, 0)
        return
      }
      setTimeout(() => {
        if (mode === 'success' || mode === 'max-tokens' || mode === 'interrupted') {
          send({
            jsonrpc: '2.0',
            method: 'turn/started',
            params: { threadId: activeThreadId, turn: { id: 'turn-1' } },
          })
        }
        if (mode === 'success') {
          const items = options.items ?? [
            { type: 'agentMessage', phase: 'final_answer', text: 'review passed' },
          ]
          if (options.stderrText !== undefined) stderr.write(options.stderrText)
          sendAssistantDeltas()
          for (const item of items) {
            send({
              jsonrpc: '2.0',
              method: 'item/completed',
              params: { threadId: activeThreadId, turnId: 'turn-1', item },
            })
          }
          sendUsage()
          send({
            jsonrpc: '2.0',
            method: 'turn/completed',
            params: { threadId: activeThreadId, turn: { id: 'turn-1', status: 'completed' } },
          })
        } else if (mode === 'max-tokens') {
          const items = options.items ?? [
            { type: 'agentMessage', phase: 'partial_answer', text: 'partial answer' },
          ]
          for (const item of items) {
            send({
              jsonrpc: '2.0',
              method: 'item/completed',
              params: { threadId: activeThreadId, turnId: 'turn-1', item },
            })
          }
          sendUsage()
          send({
            jsonrpc: '2.0',
            method: 'turn/completed',
            params: {
              threadId: activeThreadId,
              turn: {
                id: 'turn-1',
                status: 'failed',
                error: { codexErrorInfo: 'contextWindowExceeded' },
              },
            },
          })
        } else if (mode === 'interrupted') {
          send({
            jsonrpc: '2.0',
            method: 'item/completed',
            params: {
              threadId: activeThreadId,
              turnId: 'turn-1',
              item: { type: 'agentMessage', phase: 'final_answer', text: 'partial answer' },
            },
          })
          sendUsage()
          send({
            jsonrpc: '2.0',
            method: 'turn/completed',
            params: { threadId: activeThreadId, turn: { id: 'turn-1', status: 'interrupted' } },
          })
        } else if (mode === 'noncompleted') {
          send({
            jsonrpc: '2.0',
            method: 'item/completed',
            params: {
              threadId: activeThreadId,
              turnId: 'turn-1',
              item: { type: 'agentMessage', phase: 'partial_answer', text: 'partial answer' },
            },
          })
          send({
            jsonrpc: '2.0',
            method: 'turn/completed',
            params: {
              threadId: activeThreadId,
              turn: {
                id: 'turn-1',
                status: 'failed',
                error: {
                  codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } },
                },
              },
            },
          })
        } else if (mode === 'unauthorized') {
          send({
            jsonrpc: '2.0',
            method: 'turn/completed',
            params: {
              threadId: activeThreadId,
              turn: {
                id: 'turn-1',
                status: 'failed',
                error: { codexErrorInfo: 'unauthorized' },
              },
            },
          })
        }
        resolveTurnActive()
      }, 0)
      return
    }
  }
  stdin.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      index = buffer.indexOf('\n')
      if (line.trim().length === 0) continue
      const request = JSON.parse(line) as RecordedRequest
      requests.push(request)
      handle(request)
    }
  })
  if (mode === 'stall') {
    // Never answer initialize: the caller's signal must terminate the range.
  }
  return {
    handle: {
      stdin,
      stdout,
      stderr,
      done,
      terminate,
      waitForExit: async () => {
        if (options.waitForExitError !== undefined) throw new Error(options.waitForExitError)
        await done.catch(() => {})
      },
    },
    requests,
    spawnArgv,
    spawnSpecs,
    terminated: () => terminated,
    turnActive,
    completeTurn,
    threadId: () => activeThreadId,
  }
}

/** A spawn that serves `--version` and one recorded app-server child. */
function createSpawn(options: {
  versionText?: string
  versionExit?: number
  versionStderr?: string
  versionFor?: (argv: string[]) => { text?: string; exitCode?: number; stderr?: string } | undefined
  appServerMode?: AppServerMode
  threadId?: string
  resumeError?: string
}): {
  spawn: (spec: SpawnSpec) => FakeHandle
  appServer: FakeAppServer | undefined
  argv: string[][]
  specs: SpawnSpec[]
} {
  const appServer =
    options.appServerMode === undefined
      ? undefined
      : createAppServer(options.appServerMode, {
          threadId: options.threadId,
          resumeError: options.resumeError,
        })
  const argv: string[][] = []
  const specs: SpawnSpec[] = []
  return {
    argv,
    specs,
    appServer,
    spawn(spec) {
      argv.push(spec.argv)
      specs.push(spec)
      const shimArgs = Object.keys(spec.env)
        .filter((key) => key.startsWith(SHIM_ARG_ENV_PREFIX))
        .map((key) => spec.env[key])
      const isVersionProbe = spec.argv.includes('--version') || shimArgs.includes('--version')
      if (isVersionProbe) {
        const custom = options.versionFor?.(spec.argv)
        return versionHandle(
          custom?.text ?? options.versionText ?? 'codex-cli 0.170.0\n',
          custom?.exitCode ?? options.versionExit ?? 0,
          custom?.stderr ?? options.versionStderr ?? '',
        )
      }
      if (appServer === undefined) throw new Error('unexpected app-server spawn')
      appServer.spawnArgv.push(spec.argv)
      appServer.spawnSpecs.push(spec)
      return appServer.handle
    },
  }
}

/**
 * A spawn that serves `--version` and one fresh app-server process per model
 * request. The LLM adapter owns one process per request, so follow-up calls
 * must get their own fake app-server.
 */
function createAdapterSpawn(
  modes: readonly AppServerMode[],
  options: FakeAppServerOptions | ((index: number) => FakeAppServerOptions) = {},
): {
  spawn: (spec: SpawnSpec) => FakeHandle
  appServers: FakeAppServer[]
  argv: string[][]
  specs: SpawnSpec[]
} {
  const appServers: FakeAppServer[] = []
  const argv: string[][] = []
  const specs: SpawnSpec[] = []
  return {
    appServers,
    argv,
    specs,
    spawn(spec) {
      argv.push(spec.argv)
      specs.push(spec)
      const shimArgs = Object.keys(spec.env)
        .filter((key) => key.startsWith(SHIM_ARG_ENV_PREFIX))
        .map((key) => spec.env[key])
      if (spec.argv.includes('--version') || shimArgs.includes('--version')) {
        return versionHandle('codex-cli 0.170.0\n')
      }
      const index = appServers.length
      const mode = modes[index]
      if (mode === undefined) throw new Error('unexpected app-server spawn')
      const appServer = createAppServer(
        mode,
        typeof options === 'function' ? options(index) : options,
      )
      appServers.push(appServer)
      return appServer.handle
    },
  }
}

interface FakeProvider {
  name: string
  sandbox?: string
  capabilities?: unknown
  start?: (request: unknown) => unknown
}

interface FakeTool {
  name: string
  description?: string
  output?: {
    schema?: {
      properties?: Record<string, unknown>
      additionalProperties?: boolean
    }
  }
  execute: (args: unknown, exec: { signal?: AbortSignal; agent?: unknown }) => Promise<unknown>
}

interface FakeLlmAdapter {
  providerInfo: (provider: string) => { id: string; name: string }
  providerRetryPolicy: (provider: string) => FakeRetryPolicy | undefined
  listModels: (provider: string) => Promise<readonly unknown[]>
  resolveModel: (
    provider: string,
    model: string,
    signal?: AbortSignal,
  ) => Promise<{
    provider: string
    id: string
    name: string
    reasoning?: { efforts: readonly { id: string; name: string }[] }
  }>
  stream: (options: unknown) => AsyncIterable<unknown>
}

interface FakeRetryPolicy {
  mode: string
  maxRetries?: number
  retryableCodes?: readonly string[]
}

interface FakeLlmRegistration {
  providers: string[]
  adapter: FakeLlmAdapter
}

interface FakeContext {
  providers: Map<string, FakeProvider>
  tools: FakeTool[]
  activations: Record<string, unknown>[]
  llmRegistrations: FakeLlmRegistration[]
  childCwd: string
  ctx: {
    subagents: {
      registerProvider: (provider: FakeProvider) => () => void
      startActivation: (spec: Record<string, unknown>) => Promise<{
        childId: string
        name: string
        result: Promise<never>
        dispose: () => Promise<void>
      }>
    }
    sessions: { get: (id: string) => unknown }
    workingDirectory: { get: (session: unknown) => string }
    subprocess: { spawn: (spec: SpawnSpec) => FakeHandle }
    tools: { register: (tool: FakeTool) => () => void }
    llm: {
      registerAdapter: (providers: string[], adapter: FakeLlmAdapter) => () => void
    }
    logger: { warn: () => void }
  }
}

interface FakeContextOptions {
  /** Effective child Session directory; defaults to a fresh temporary directory. */
  childCwd?: string
  /** Session lookup override; default returns a fresh marker for every non-empty id. */
  session?: (id: string) => unknown
  /** Effective directory override; default returns `childCwd`. */
  workingDirectory?: (session: unknown) => string
}

function createContext(
  spawn: (spec: SpawnSpec) => FakeHandle,
  options: FakeContextOptions = {},
): FakeContext {
  const providers = new Map<string, FakeProvider>()
  const tools: FakeTool[] = []
  const activations: Record<string, unknown>[] = []
  const llmRegistrations: FakeLlmRegistration[] = []
  const childCwd = options.childCwd ?? temporaryDirectory()
  const sessionFor = options.session ?? ((id: string) => ({ id }))
  const cwdFor = options.workingDirectory ?? (() => childCwd)
  const ctx = {
    subagents: {
      registerProvider(provider: FakeProvider): () => void {
        if (providers.has(provider.name)) {
          throw new Error(`a subagent provider named "${provider.name}" is already registered`)
        }
        providers.set(provider.name, provider)
        return () => providers.delete(provider.name)
      },
      startActivation(spec: Record<string, unknown>): Promise<{
        childId: string
        name: string
        result: Promise<never>
        dispose: () => Promise<void>
      }> {
        activations.push(spec)
        return Promise.resolve({
          childId: 'child-1',
          name: typeof spec.name === 'string' ? spec.name : 'agent-1',
          result: new Promise<never>(() => {}),
          dispose: async () => {},
        })
      },
    },
    sessions: { get: sessionFor },
    workingDirectory: { get: cwdFor },
    subprocess: { spawn },
    tools: {
      register(tool: FakeTool): () => void {
        tools.push(tool)
        return () => {}
      },
    },
    llm: {
      registerAdapter(providers: string[], adapter: FakeLlmAdapter): () => void {
        llmRegistrations.push({ providers, adapter })
        return () => {}
      },
    },
    logger: { warn: () => {} },
  }
  return { providers, tools, activations, llmRegistrations, childCwd, ctx }
}

function writeExecutable(directory: string, name: string): string {
  const file = join(directory, name)
  writeFileSync(file, '#!/bin/sh\n', 'utf8')
  return file
}

function createStartRequest(
  cwd: string,
  text: string,
  signal: AbortSignal,
  agentOptions?: Record<string, unknown>,
): {
  prompt: { type: string; text: string }[]
  cwd: string
  signal: AbortSignal
  agentOptions?: Record<string, unknown>
} {
  return {
    prompt: [{ type: 'text', text }],
    cwd,
    signal,
    ...(agentOptions === undefined ? {} : { agentOptions }),
  }
}

describe('Codex discovery', () => {
  it('prefers an explicit codexPath over the bundled binary and PATH', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const bundledExecutable = writeExecutable(temporaryDirectory(), 'bundled-codex.exe')
    const spawn = createSpawn({})
    const resolved = await plugin.resolveCodexCli({
      codexPath: executable,
      env: { PATH: '' },
      cwd: directory,
      spawn: spawn.spawn,
      bundled: { path: bundledExecutable, version: '0.170.0' },
    })

    expect(resolved).toMatchObject({
      path: executable,
      version: '0.170.0',
      source: 'config',
      bundledVersion: '0.170.0',
    })
    expect(spawn.argv[0]?.at(-1)).toBe('--version')
  })

  it('resolves a bare command name from the configured codexPath', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    writeExecutable(directory, process.platform === 'win32' ? 'codex.exe' : 'codex')
    const spawn = createSpawn({})
    const resolved = await plugin.resolveCodexCli({
      codexPath: 'codex',
      env: { PATH: directory },
      cwd: directory,
      spawn: spawn.spawn,
      bundled: {},
    })

    expect(resolved.source).toBe('config')
    expect(resolved.path.startsWith(directory)).toBe(true)
  })

  it('uses the bundled platform binary when codexPath is omitted', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const bundledExecutable = writeExecutable(temporaryDirectory(), 'bundled-codex.exe')
    const pathDirectory = temporaryDirectory()
    writeExecutable(pathDirectory, process.platform === 'win32' ? 'codex.exe' : 'codex')
    const spawn = createSpawn({})
    const resolved = await plugin.resolveCodexCli({
      env: { PATH: pathDirectory },
      cwd: directory,
      spawn: spawn.spawn,
      bundled: { path: bundledExecutable, version: '0.170.0' },
    })

    expect(resolved).toMatchObject({
      path: bundledExecutable,
      version: '0.170.0',
      source: 'bundled',
      bundledVersion: '0.170.0',
    })
    expect(spawn.argv[0]).toContain(bundledExecutable)
  })

  it('falls back to codex on PATH when the bundled package is unavailable', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    writeExecutable(directory, process.platform === 'win32' ? 'codex.cmd' : 'codex')
    const spawn = createSpawn({})
    const resolved = await plugin.resolveCodexCli({
      env: { PATH: directory },
      cwd: directory,
      spawn: spawn.spawn,
      bundled: {},
    })

    expect(resolved.source).toBe('PATH')
    expect(resolved.version).toBe('0.170.0')
    if (process.platform === 'win32') {
      const wrapper = spawn.specs[0]?.env[SHIM_WRAPPER_ENV]?.replace(/^"|"$/gu, '')
      if (wrapper !== undefined) expect(existsSync(wrapper)).toBe(false)
    }
  })

  it('reports a missing CLI with the config key, bundled dependency, and status tool', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const spawn = createSpawn({})

    await expect(
      plugin.resolveCodexCli({
        env: { PATH: '' },
        cwd: directory,
        spawn: spawn.spawn,
        bundled: {},
      }),
    ).rejects.toThrow(/codexPath[\s\S]*@openai\/codex[\s\S]*codex_subagent_status/u)
  })

  it('rejects a configured path that is not an executable file', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const missing = join(directory, 'missing-codex.exe')
    const spawn = createSpawn({})

    await expect(
      plugin.resolveCodexCli({
        codexPath: missing,
        cwd: directory,
        spawn: spawn.spawn,
        bundled: {},
      }),
    ).rejects.toThrow(/not an executable file[\s\S]*codexPath[\s\S]*codex_subagent_status/u)
  })

  it('rejects a CLI whose --version command fails', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const spawn = createSpawn({ versionExit: 1, versionStderr: 'shim exploded' })

    const failure = await plugin
      .resolveCodexCli({
        codexPath: executable,
        cwd: directory,
        spawn: spawn.spawn,
        bundled: {},
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      )
    expect(String(failure)).toMatch(
      /failed `--version`[\s\S]*exit code 1[\s\S]*codex_subagent_status/u,
    )
    expect(String(failure)).not.toContain('shim exploded')
  })

  it('rejects version output without a version token', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const spawn = createSpawn({ versionText: 'no version here\n' })

    const failure = await plugin
      .resolveCodexCli({
        codexPath: executable,
        cwd: directory,
        spawn: spawn.spawn,
        bundled: {},
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      )
    expect(String(failure)).toMatch(/did not report a version/u)
    expect(String(failure)).not.toContain('no version here')
  })

  it('treats an invalid configured executable as terminal and never falls back to PATH', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const configured = writeExecutable(directory, 'configured-codex.exe')
    const pathDirectory = temporaryDirectory()
    const pathCodex = writeExecutable(
      pathDirectory,
      process.platform === 'win32' ? 'codex.exe' : 'codex',
    )
    const spawn = createSpawn({
      versionFor: (argv) =>
        argv.includes(configured)
          ? { exitCode: 1, stderr: 'configured shim exploded' }
          : { text: 'codex-cli 0.170.0\n' },
    })

    const failure = await plugin
      .resolveCodexCli({
        codexPath: configured,
        env: { PATH: pathDirectory },
        cwd: directory,
        spawn: spawn.spawn,
        bundled: {},
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      )
    expect(String(failure)).toMatch(
      /failed `--version`[\s\S]*exit code 1[\s\S]*codex_subagent_status/u,
    )
    expect(String(failure)).not.toContain('configured shim exploded')
    expect(spawn.argv).toHaveLength(1)
    expect(spawn.argv[0]).toContain(configured)
    expect(spawn.argv[0]?.join(' ')).not.toContain(pathCodex)
  })

  it('treats an invalid bundled executable as terminal and never falls back to PATH', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const bundled = writeExecutable(temporaryDirectory(), 'bundled-codex.exe')
    const pathDirectory = temporaryDirectory()
    const pathCodex = writeExecutable(
      pathDirectory,
      process.platform === 'win32' ? 'codex.exe' : 'codex',
    )
    const spawn = createSpawn({
      versionFor: (argv) =>
        argv.includes(bundled)
          ? { exitCode: 1, stderr: 'bundled binary failed' }
          : { text: 'codex-cli 0.170.0\n' },
    })

    const failure = await plugin
      .resolveCodexCli({
        env: { PATH: pathDirectory },
        cwd: directory,
        spawn: spawn.spawn,
        bundled: { path: bundled, version: '0.170.0' },
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      )
    expect(String(failure)).toMatch(
      /failed `--version`[\s\S]*exit code 1[\s\S]*codex_subagent_status/u,
    )
    expect(String(failure)).not.toContain('bundled binary failed')
    expect(spawn.argv).toHaveLength(1)
    expect(spawn.argv[0]).toContain(bundled)
    expect(spawn.argv[0]?.join(' ')).not.toContain(pathCodex)
  })

  it('resolves the installed bundled @openai/codex platform binary', async () => {
    const plugin = await loadPlugin()
    const info = plugin.bundledCodexInfo()
    expect(info.version).toBe('0.170.0')
    expect(info.path).toBeDefined()
    if (info.path !== undefined) expect(statSync(info.path).isFile()).toBe(true)
  })
})

describe('Windows command handling', () => {
  it('spawns a .cmd shim through a generated wrapper and cleans it up', async () => {
    const plugin = await loadPlugin()
    const plan = plugin.codexSpawnPlan('tools/codex.cmd', ['app-server', '--stdio'], {
      platform: 'win32',
      env: { ComSpec: 'cmd.exe' },
    })
    expect(plan.argv).toEqual(['cmd.exe', '/d', '/v:off', '/c', '%CODEX_SHIM_WRAPPER%'])
    const wrapper = plan.env[SHIM_WRAPPER_ENV]?.replace(/^"|"$/gu, '')
    expect(wrapper).toBeDefined()
    expect(plan.env[SHIM_EXECUTABLE_ENV]).toBe('tools/codex.cmd')
    expect(plan.env[`${SHIM_ARG_ENV_PREFIX}0`]).toBe('app-server')
    expect(plan.env[`${SHIM_ARG_ENV_PREFIX}1`]).toBe('--stdio')
    if (wrapper !== undefined) {
      expect(existsSync(wrapper)).toBe(true)
      const script = readFileSync(wrapper, 'utf8')
      expect(isAscii(script)).toBe(true)
      expect(script).toContain('"%CODEX_SHIM_EXECUTABLE%"')
      expect(script).toContain('"%CODEX_SHIM_ARG_0%"')
      expect(script).toContain('"%CODEX_SHIM_ARG_1%"')
      expect(script).not.toContain('app-server')
    }
    plan.cleanup()
    if (wrapper !== undefined) expect(existsSync(wrapper)).toBe(false)
  })

  it('spawns a .bat shim through a generated wrapper too', async () => {
    const plugin = await loadPlugin()
    const plan = plugin.codexSpawnPlan('tools/codex.bat', ['--version'], {
      platform: 'win32',
      env: { ComSpec: 'cmd.exe' },
    })
    expect(plan.argv.slice(0, 4)).toEqual(['cmd.exe', '/d', '/v:off', '/c'])
    expect(plan.env[`${SHIM_ARG_ENV_PREFIX}0`]).toBe('--version')
    const wrapper = plan.env[SHIM_WRAPPER_ENV]?.replace(/^"|"$/gu, '')
    if (wrapper !== undefined) {
      expect(readFileSync(wrapper, 'utf8')).toContain('"%CODEX_SHIM_ARG_0%"')
    }
    plan.cleanup()
  })

  it('spawns a .exe directly with no shell wrapper or shim env', async () => {
    const plugin = await loadPlugin()
    const plan = plugin.codexSpawnPlan('tools/codex.exe', ['app-server', '--stdio'], {
      platform: 'win32',
    })
    expect(plan.argv).toEqual(['tools/codex.exe', 'app-server', '--stdio'])
    expect(plan.env).toEqual({})
    plan.cleanup()
  })

  it('rejects a CMD shim argument containing a line break', async () => {
    const plugin = await loadPlugin()
    expect(() => plugin.codexSpawnPlan('tools/codex.cmd', ['a\nb'], { platform: 'win32' })).toThrow(
      /line break/u,
    )
  })

  it.runIf(process.platform === 'win32')(
    'launches a .cmd shim from a space-containing path with quoted app-server args intact',
    async () => {
      const plugin = await loadPlugin()
      const root = join(temporaryDirectory(), 'cmd space test')
      mkdirSync(root, { recursive: true })
      const dumper = join(root, 'argdump.js')
      writeFileSync(dumper, 'console.log(JSON.stringify(process.argv.slice(2)))\n', 'utf8')
      const probe = join(root, 'probe.cmd')
      writeFileSync(probe, `@echo off\r\n"${process.execPath}" "${dumper}" %*\r\n`, 'utf8')
      const cwd = join(root, 'work dir')
      mkdirSync(cwd, { recursive: true })
      const appServerArgs = plugin.codexAppServerArgs()

      const runPlan = async (args: string[]): Promise<string[]> => {
        const plan = plugin.codexSpawnPlan(probe, args, {
          platform: 'win32',
          env: { ComSpec: process.env.ComSpec },
        })
        try {
          return await new Promise((resolve, reject) => {
            const child = spawnProcess(plan.argv[0] ?? '', plan.argv.slice(1), {
              cwd,
              env: { ...process.env, ...plan.env },
              stdio: ['ignore', 'pipe', 'pipe'],
            })
            let stdout = ''
            let stderr = ''
            child.stdout.on('data', (chunk: Buffer) => {
              stdout += chunk.toString()
            })
            child.stderr.on('data', (chunk: Buffer) => {
              stderr += chunk.toString()
            })
            child.on('error', reject)
            child.on('exit', (code) => {
              if (code !== 0) {
                reject(new Error(`shim exited ${code}: ${stderr}`))
                return
              }
              const last = stdout.trim().split('\n').at(-1) ?? '[]'
              resolve(JSON.parse(last) as string[])
            })
          })
        } finally {
          plan.cleanup()
        }
      }

      expect(await runPlan(appServerArgs)).toEqual(appServerArgs)
      expect(await runPlan(['--version'])).toEqual(['--version'])
    },
  )

  it.runIf(process.platform === 'win32')(
    'preserves Unicode shim paths and workspace args through an ASCII wrapper',
    async () => {
      const plugin = await loadPlugin()
      const asciiRoot = temporaryDirectory()
      const dumper = join(asciiRoot, 'argdump.js')
      writeFileSync(dumper, 'console.log(JSON.stringify(process.argv.slice(2)))\n', 'utf8')
      const unicodeRoot = join(temporaryDirectory(), 'Кодекс тест')
      mkdirSync(unicodeRoot, { recursive: true })
      const probe = join(unicodeRoot, 'кодекс shim.cmd')
      writeFileSync(probe, `@echo off\r\n"${process.execPath}" "${dumper}" %*\r\n`, 'utf8')
      const cwd = join(unicodeRoot, 'путь')
      mkdirSync(cwd, { recursive: true })
      const appServerArgs = plugin.codexAppServerArgs()

      const runPlan = async (args: string[], codePage?: number): Promise<string[]> => {
        const plan = plugin.codexSpawnPlan(probe, args, {
          platform: 'win32',
          env: { ComSpec: process.env.ComSpec },
        })
        const wrapper = plan.env[SHIM_WRAPPER_ENV]?.replace(/^"|"$/gu, '')
        try {
          if (wrapper !== undefined) {
            expect(isAscii(readFileSync(wrapper, 'utf8'))).toBe(true)
          }
          expect(plan.env[SHIM_EXECUTABLE_ENV]).toContain('кодекс shim.cmd')
          const argv =
            codePage === undefined
              ? plan.argv
              : [
                  process.env.ComSpec ?? 'cmd.exe',
                  '/d',
                  '/v:off',
                  '/c',
                  `chcp ${String(codePage)} >nul & call %CODEX_SHIM_WRAPPER%`,
                ]
          return await new Promise((resolve, reject) => {
            const child = spawnProcess(argv[0] ?? '', argv.slice(1), {
              cwd,
              env: { ...process.env, ...plan.env },
              stdio: ['ignore', 'pipe', 'pipe'],
            })
            let stdout = ''
            let stderr = ''
            child.stdout.on('data', (chunk: Buffer) => {
              stdout += chunk.toString()
            })
            child.stderr.on('data', (chunk: Buffer) => {
              stderr += chunk.toString()
            })
            child.on('error', reject)
            child.on('exit', (code) => {
              if (code !== 0) {
                reject(new Error(`shim exited ${code}: ${stderr}`))
                return
              }
              resolve(JSON.parse(stdout.trim().split('\n').at(-1) ?? '[]') as string[])
            })
          })
        } finally {
          plan.cleanup()
        }
      }

      expect(await runPlan(appServerArgs)).toEqual(appServerArgs)
      expect(await runPlan(['--version'])).toEqual(['--version'])
      expect(await runPlan(appServerArgs, 866)).toEqual(appServerArgs)
    },
  )

  it.runIf(process.platform === 'win32')(
    'keeps CMD metacharacters in the workspace path inert and exact',
    async () => {
      const plugin = await loadPlugin()
      const root = join(temporaryDirectory(), 'cmd & 100% injection test')
      mkdirSync(root, { recursive: true })
      const dumper = join(root, 'argdump.js')
      writeFileSync(dumper, 'console.log(JSON.stringify(process.argv.slice(2)))\n', 'utf8')
      const probe = join(root, 'probe.cmd')
      const batchSafe = (value: string): string => value.replaceAll('%', '%%')
      writeFileSync(
        probe,
        `@echo off\r\n"${batchSafe(process.execPath)}" "${batchSafe(dumper)}" %*\r\n`,
        'utf8',
      )
      const cwd = join(root, 'work & md DSH_INJECTED & rem x 100%')
      mkdirSync(cwd, { recursive: true })
      const appServerArgs = plugin.codexAppServerArgs()
      const plan = plugin.codexSpawnPlan(probe, appServerArgs, {
        platform: 'win32',
        env: { ComSpec: process.env.ComSpec },
      })
      try {
        const received = await new Promise<string[]>((resolve, reject) => {
          const child = spawnProcess(plan.argv[0] ?? '', plan.argv.slice(1), {
            cwd,
            env: { ...process.env, ...plan.env },
            stdio: ['ignore', 'pipe', 'pipe'],
          })
          let stdout = ''
          let stderr = ''
          child.stdout.on('data', (chunk: Buffer) => {
            stdout += chunk.toString()
          })
          child.stderr.on('data', (chunk: Buffer) => {
            stderr += chunk.toString()
          })
          child.on('error', reject)
          child.on('exit', (code) => {
            if (code !== 0) {
              reject(new Error(`shim exited ${code}: ${stderr}`))
              return
            }
            resolve(JSON.parse(stdout.trim().split('\n').at(-1) ?? '[]') as string[])
          })
        })
        expect(received).toEqual(appServerArgs)
        expect(existsSync(join(cwd, 'DSH_INJECTED'))).toBe(false)
      } finally {
        plan.cleanup()
      }
    },
  )
})

describe('app-server arguments', () => {
  it('starts Codex with no MCP override and no Serena home', async () => {
    const plugin = await loadPlugin()
    const args = plugin.codexAppServerArgs()
    expect(args).toEqual(['app-server', '--stdio'])
    expect(args.some((arg) => arg.startsWith('mcp_servers.'))).toBe(false)
    const plan = plugin.codexSpawnPlan('tools/codex.exe', args)
    expect(plan.argv).toEqual(['tools/codex.exe', ...args])
    expect(plan.env).toEqual({})
    plan.cleanup()
  })

  it('wraps a Windows .cmd shim around the fixed app-server args', async () => {
    const plugin = await loadPlugin()
    const args = plugin.codexAppServerArgs()
    const plan = plugin.codexSpawnPlan('tools/codex.cmd', args, {
      platform: 'win32',
      env: { ComSpec: 'cmd.exe' },
    })
    expect(plan.argv).toEqual(['cmd.exe', '/d', '/v:off', '/c', '%CODEX_SHIM_WRAPPER%'])
    const wrapper = plan.env[SHIM_WRAPPER_ENV]?.replace(/^"|"$/gu, '')
    expect(wrapper).toBeDefined()
    if (wrapper !== undefined) {
      const script = readFileSync(wrapper, 'utf8')
      expect(script.startsWith('@echo off')).toBe(true)
      expect(isAscii(script)).toBe(true)
    }
    plan.cleanup()
    if (wrapper !== undefined) expect(existsSync(wrapper)).toBe(false)
  })
})

describe('provider registration', () => {
  it('registers both provider names and the status tool', async () => {
    const plugin = await loadPlugin()
    const spawn = createSpawn({})
    const { providers, tools, ctx } = createContext(spawn.spawn)
    plugin.apply(ctx)

    expect([...providers.keys()].sort()).toEqual(['codex-subagent', 'codex-subagent-write'])
    expect(providers.get('codex-subagent')?.sandbox).toBe('read-only')
    expect(providers.get('codex-subagent-write')?.sandbox).toBe('workspace-write')
    expect(providers.get('codex-subagent')?.capabilities).toMatchObject({ agentOptions: true })
    expect(providers.get('codex-subagent-write')?.capabilities).toMatchObject({
      agentOptions: true,
    })
    expect(tools.map((tool) => tool.name)).toEqual(['codex_subagent_status', 'codex_subagent'])
  })

  it('composes beside the official codex provider', async () => {
    const plugin = await loadPlugin()
    const spawn = createSpawn({})
    const { providers, ctx } = createContext(spawn.spawn)
    providers.set('codex', { name: 'codex' })
    expect(() => plugin.apply(ctx)).not.toThrow()
    expect([...providers.keys()].sort()).toEqual([
      'codex',
      'codex-subagent',
      'codex-subagent-write',
    ])
  })

  it('rejects a non-positive disposeGraceMs and does not register', async () => {
    const plugin = await loadPlugin()
    const spawn = createSpawn({})
    const { providers, ctx } = createContext(spawn.spawn)
    expect(() => plugin.apply(ctx, { disposeGraceMs: 0 })).toThrow(/disposeGraceMs/u)
    expect(providers.size).toBe(0)
  })
})

/**
 * Fixture for the hidden internal LLM route the visible native child pins. It
 * is not part of the public model catalog and never appears in the root picker.
 */
const CODEX_CLI_CONTRACT = {
  provider: 'codex-cli',
  name: 'Codex CLI',
  models: [] as readonly unknown[],
  defaultModel: 'codex-default',
  reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  retryPolicy: { mode: 'normal', maxRetries: 0 },
} as const

/** Compile-time check that the package declaration matches the adapter's wire calls. */
function assertDeclaredWireContract(wire: DeclaredCodexWire): void {
  void wire.startThread('/tmp', new AbortController().signal, false)
  void wire.resumeThread('thread-id', '/tmp', new AbortController().signal)
}

describe('codex-cli LLM adapter contract', () => {
  it('declares the persistent wire start and resume calls the adapter uses', () => {
    expect(assertDeclaredWireContract).toBeTypeOf('function')
  })

  it('registers the exact provider with metadata and an empty public catalog', async () => {
    const plugin = await loadPlugin()
    const spawn = createSpawn({})
    const { ctx, llmRegistrations } = createContext(spawn.spawn)
    plugin.apply(ctx)

    expect(plugin.inject).toContain('llm')
    expect(plugin.inject).toContain('sessions')
    expect(plugin.inject).toContain('workingDirectory')
    expect(llmRegistrations).toHaveLength(1)
    const registration = llmRegistrations[0]
    if (registration === undefined) throw new Error('codex-cli adapter was not registered')
    expect(registration.providers).toEqual([CODEX_CLI_CONTRACT.provider])
    expect(registration.adapter.providerInfo(CODEX_CLI_CONTRACT.provider)).toEqual({
      id: CODEX_CLI_CONTRACT.provider,
      name: CODEX_CLI_CONTRACT.name,
    })
    await expect(registration.adapter.listModels(CODEX_CLI_CONTRACT.provider)).resolves.toEqual(
      CODEX_CLI_CONTRACT.models,
    )
  })

  it('resolves an exact Codex model id and advertises the accepted effort set', async () => {
    const plugin = await loadPlugin()
    const spawn = createSpawn({})
    const { ctx, llmRegistrations } = createContext(spawn.spawn)
    plugin.apply(ctx)
    const registration = llmRegistrations[0]
    if (registration === undefined) throw new Error('codex-cli adapter was not registered')

    const resolved = await registration.adapter.resolveModel(
      CODEX_CLI_CONTRACT.provider,
      'gpt-6.2-astra',
    )
    expect(resolved).toMatchObject({
      provider: CODEX_CLI_CONTRACT.provider,
      id: 'gpt-6.2-astra',
      name: 'gpt-6.2-astra',
    })
    expect(resolved.reasoning?.efforts.map((effort) => effort.id)).toEqual(
      CODEX_CLI_CONTRACT.reasoningEfforts,
    )
  })

  it('resolves the codex-default sentinel without replacing it with a model id', async () => {
    const plugin = await loadPlugin()
    const spawn = createSpawn({})
    const { ctx, llmRegistrations } = createContext(spawn.spawn)
    plugin.apply(ctx)
    const registration = llmRegistrations[0]
    if (registration === undefined) throw new Error('codex-cli adapter was not registered')

    const resolved = await registration.adapter.resolveModel(
      CODEX_CLI_CONTRACT.provider,
      CODEX_CLI_CONTRACT.defaultModel,
    )
    expect(resolved).toMatchObject({
      provider: CODEX_CLI_CONTRACT.provider,
      id: CODEX_CLI_CONTRACT.defaultModel,
    })
  })

  it('declares a zero-retry policy for the provider route', async () => {
    const plugin = await loadPlugin()
    const spawn = createSpawn({})
    const { ctx, llmRegistrations } = createContext(spawn.spawn)
    plugin.apply(ctx)
    const registration = llmRegistrations[0]
    if (registration === undefined) throw new Error('codex-cli adapter was not registered')

    expect(registration.adapter.providerRetryPolicy(CODEX_CLI_CONTRACT.provider)).toMatchObject(
      CODEX_CLI_CONTRACT.retryPolicy,
    )
  })
})

/** Token usage projected from the fake `thread/tokenUsage/updated` notification. */
const ADAPTER_USAGE = {
  inputTokens: 2080,
  outputTokens: 16,
  totalTokens: 5168,
  cacheReadTokens: 3072,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
} as const

/** A completed command item the adapter must project as readable text. */
const SCRIPTED_COMMAND_ITEM = {
  type: 'commandExecution',
  id: 'cmd-1',
  command: 'npm test',
  cwd: '/workspace',
  status: 'completed',
  aggregatedOutput: 'ok 1 passed\n',
  exitCode: 0,
}

/** One completed turn covering every item kind the adapter projects. */
const SCRIPTED_TURN_ITEMS: readonly Record<string, unknown>[] = [
  SCRIPTED_COMMAND_ITEM,
  {
    type: 'fileChange',
    id: 'change-1',
    status: 'completed',
    changes: [
      {
        path: 'src/review.ts',
        kind: { type: 'update' },
        diff: '--- a/src/review.ts\n+++ b/src/review.ts\n@@ -1 +1 @@\n-old\n+new\n',
      },
    ],
  },
  {
    type: 'fileChange',
    id: 'change-2',
    status: 'declined',
    changes: [{ path: 'src/declined.ts', kind: { type: 'update' }, diff: '+refused\n' }],
  },
  {
    type: 'fileChange',
    id: 'change-3',
    status: 'failed',
    changes: [{ path: 'src/failed.ts', kind: { type: 'delete' }, diff: '-gone\n' }],
  },
  { type: 'reasoning', id: 'reason-1', summary: ['Checked the failing test.'], content: [] },
  { type: 'agentMessage', id: 'message-1', phase: 'final_answer', text: 'review passed' },
]

/** Golden transcript: one blank line between items, one newline within an item. */
const SCRIPTED_TRANSCRIPT = [
  '$ npm test',
  'ok 1 passed',
  'exit code: 0',
  '',
  'file change (update): src/review.ts',
  '--- a/src/review.ts',
  '+++ b/src/review.ts',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  '',
  'file change (update, declined): src/declined.ts',
  '+refused',
  '',
  'file change (delete, failed): src/failed.ts',
  '-gone',
  '',
  'reasoning:',
  'Checked the failing test.',
  '',
  'review passed',
].join('\n')

/** Collect every chunk one adapter stream yields. */
async function collectAdapterChunks(stream: AsyncIterable<unknown>): Promise<unknown[]> {
  const chunks: unknown[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

/** One assembled model request for the hidden codex-cli route. */
function createAdapterRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    provider: CODEX_CLI_CONTRACT.provider,
    model: 'gpt-6.2-astra',
    sessionId: 'child-session-1',
    messages: [
      {
        id: 'system-message',
        role: 'system',
        source: { kind: 'system-prompt' },
        content: [{ type: 'text', text: 'You are a child agent.' }],
      },
      {
        id: 'user-message',
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'Explain the change.' }],
      },
    ],
    ...overrides,
  }
}

/** The terminal finish chunk an adapter stream must end with. */
function finishOf(chunks: readonly unknown[]): { type: string; reason: unknown } {
  const finish = chunks.at(-1) as { type?: string; reason?: unknown } | undefined
  if (finish?.type !== 'finish') throw new Error('adapter stream did not end with a finish chunk')
  return finish as { type: string; reason: unknown }
}

/** Register the adapter against a fresh fake app-server sequence. */
async function adapterFor(
  modes: readonly AppServerMode[],
  options: FakeAppServerOptions | ((index: number) => FakeAppServerOptions) = {},
  config: Record<string, unknown> = {},
  context: FakeContextOptions = {},
): Promise<{
  directory: string
  childCwd: string
  executable: string
  spawn: ReturnType<typeof createAdapterSpawn>
  adapter: FakeLlmAdapter
}> {
  const plugin = await loadPlugin()
  const directory = temporaryDirectory()
  const executable = writeExecutable(directory, 'codex.exe')
  const spawn = createAdapterSpawn(modes, options)
  const fake = createContext(spawn.spawn, { childCwd: directory, ...context })
  plugin.apply(fake.ctx, { codexPath: executable, ...config })
  const registration = fake.llmRegistrations[0]
  if (registration === undefined) throw new Error('codex-cli adapter was not registered')
  return {
    directory,
    childCwd: fake.childCwd,
    executable,
    spawn,
    adapter: registration.adapter,
  }
}

describe('codex-cli LLM adapter stream', () => {
  it('streams text, then usage, then the completed finish', async () => {
    const { adapter, spawn } = await adapterFor(['success'])
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))

    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'review passed' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'review passed' } },
      { type: 'usage', usage: ADAPTER_USAGE },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
    const turnStart = spawn.appServers[0]?.requests.find(
      (request) => request.method === 'turn/start',
    )
    expect(turnStart?.params).toEqual({
      threadId: 'thread-1',
      input: [{ type: 'text', text: 'Explain the change.', text_elements: [] }],
    })
  })

  it('selects the actual user task, not later injected runtime context', async () => {
    const { adapter, spawn } = await adapterFor(['success'])
    await collectAdapterChunks(
      adapter.stream(
        createAdapterRequest({
          messages: [
            {
              id: 'system-message',
              role: 'system',
              source: { kind: 'system-prompt' },
              content: [{ type: 'text', text: 'You are a child agent.' }],
            },
            {
              id: 'task-message',
              role: 'user',
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'Do the task.' }],
            },
            {
              id: 'working-directory-message',
              role: 'user',
              source: { kind: 'working-directory' },
              content: [{ type: 'text', text: 'The working directory changed.' }],
            },
            {
              id: 'skill-catalog-message',
              role: 'user',
              source: { kind: 'skill-catalog' },
              content: [{ type: 'text', text: '<available_skills></available_skills>' }],
            },
          ],
        }),
      ),
    )
    const turnStart = spawn.appServers[0]?.requests.find(
      (request) => request.method === 'turn/start',
    )
    expect(turnStart?.params).toMatchObject({
      input: [{ type: 'text', text: 'Do the task.', text_elements: [] }],
    })
  })

  it('selects the latest relayed agent message and skips its relay heading', async () => {
    const { adapter, spawn } = await adapterFor(['success'])
    await collectAdapterChunks(
      adapter.stream(
        createAdapterRequest({
          messages: [
            {
              id: 'system-message',
              role: 'system',
              source: { kind: 'system-prompt' },
              content: [{ type: 'text', text: 'You are a child agent.' }],
            },
            {
              id: 'task-message',
              role: 'user',
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'Do the task.' }],
            },
            {
              id: 'follow-up-message',
              role: 'user',
              source: { kind: 'agent-message', form: 'relay', senderSessionId: 'session-parent' },
              content: [
                { type: 'text', text: 'Agent lead sent a message: ' },
                { type: 'text', text: 'Do the follow-up.' },
              ],
            },
            {
              id: 'runtime-context-message',
              role: 'user',
              source: { kind: 'runtime-context', form: 'snapshot' },
              content: [{ type: 'text', text: 'Current working directory: /workspace' }],
            },
            {
              id: 'skill-catalog-message',
              role: 'user',
              source: { kind: 'skill-catalog', form: 'catalog' },
              content: [{ type: 'text', text: '<available_skills></available_skills>' }],
            },
          ],
        }),
      ),
    )
    const turnStart = spawn.appServers[0]?.requests.find(
      (request) => request.method === 'turn/start',
    )
    expect(turnStart?.params).toMatchObject({
      input: [{ type: 'text', text: 'Do the follow-up.', text_elements: [] }],
    })
  })

  it('projects commands, a file change, reasoning, and the final answer into one text stream', async () => {
    const { adapter } = await adapterFor(['success'], { items: SCRIPTED_TURN_ITEMS })
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))

    expect(chunks.map((chunk) => (chunk as { type: string }).type)).toEqual([
      'block-start',
      'text-delta',
      'block-end',
      'usage',
      'finish',
    ])
    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: SCRIPTED_TRANSCRIPT },
      { type: 'block-end', index: 0, block: { type: 'text', text: SCRIPTED_TRANSCRIPT } },
      { type: 'usage', usage: ADAPTER_USAGE },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
    expect(chunks.some((chunk) => (chunk as { type: string }).type === 'tool-call-delta')).toBe(
      false,
    )
    expect(chunks.some((chunk) => (chunk as { blockType?: string }).blockType === 'tool')).toBe(
      false,
    )
  })

  it('keeps the selected answer last and exactly once in the transcript', async () => {
    const answer = 'final answer'
    const { adapter } = await adapterFor(['success'], {
      items: [
        { type: 'agentMessage', id: 'message-1', phase: 'final_answer', text: answer },
        SCRIPTED_COMMAND_ITEM,
        { type: 'agentMessage', id: 'message-2', phase: 'final_answer', text: answer },
      ],
    })
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    const text = (
      chunks.find((chunk) => (chunk as { type: string }).type === 'text-delta') as {
        text: string
      }
    ).text

    expect(text).toBe(`$ npm test\nok 1 passed\nexit code: 0\n\n${answer}`)
    expect(text.match(/final answer/gu)).toHaveLength(1)
  })

  it('keeps a command whose rendered text equals the answer in place', async () => {
    const rendered = '$ echo review passed'
    const { adapter } = await adapterFor(['success'], {
      items: [
        {
          type: 'commandExecution',
          id: 'command-1',
          command: 'echo review passed',
          status: 'completed',
        },
        { type: 'agentMessage', id: 'message-1', phase: 'final_answer', text: rendered },
      ],
    })
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    const text = (
      chunks.find((chunk) => (chunk as { type: string }).type === 'text-delta') as {
        text: string
      }
    ).text

    expect(text).toBe(`${rendered}\n\n${rendered}`)
    expect(text.split(rendered)).toHaveLength(3)
  })

  it('reconciles an item delta with its completed message exactly once', async () => {
    const { adapter } = await adapterFor(['success'], {
      assistantDeltas: [{ itemId: 'message-1', delta: 'review ' }],
      items: [
        { type: 'agentMessage', id: 'message-1', phase: 'final_answer', text: 'review passed' },
      ],
    })
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    const text = (
      chunks.find((chunk) => (chunk as { type: string }).type === 'text-delta') as {
        text: string
      }
    ).text

    expect(text).toBe('review passed')
    expect(text.match(/review passed/gu)).toHaveLength(1)
  })

  it('fails a completed turn with a blank final answer despite projected command text', async () => {
    const { adapter } = await adapterFor(['success'], {
      items: [
        SCRIPTED_COMMAND_ITEM,
        { type: 'agentMessage', id: 'message-1', phase: 'final_answer', text: '   \n' },
      ],
    })
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    const finish = finishOf(chunks)

    expect(finish.reason).toMatchObject({ kind: 'error', failure: { code: 'UNKNOWN' } })
    const failure = (finish.reason as { failure: { message: string } }).failure
    expect(failure.message).toContain('category: invalid-result')
    expect(chunks).toContainEqual({
      type: 'text-delta',
      index: 0,
      text: '$ npm test\nok 1 passed\nexit code: 0',
    })
    expect(chunks.some((chunk) => (chunk as { type: string }).type === 'tool-call-delta')).toBe(
      false,
    )
  })

  it('subtracts cache reads and cache writes from the uncached input count', async () => {
    const { adapter } = await adapterFor(['success'], {
      usageCounts: {
        totalTokens: 210,
        inputTokens: 200,
        cachedInputTokens: 100,
        cacheWriteInputTokens: 20,
        outputTokens: 10,
        reasoningOutputTokens: 4,
      },
    })
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))

    expect(chunks).toContainEqual({
      type: 'usage',
      usage: {
        inputTokens: 80,
        outputTokens: 10,
        totalTokens: 210,
        cacheReadTokens: 100,
        cacheWriteTokens: 20,
        reasoningTokens: 4,
      },
    })
  })

  it('sums per-response usage deltas and ignores the cumulative thread total', async () => {
    const { adapter } = await adapterFor(['success'], {
      usageDeltas: [
        {
          totalTokens: 210,
          inputTokens: 200,
          cachedInputTokens: 100,
          cacheWriteInputTokens: 20,
          outputTokens: 10,
          reasoningOutputTokens: 4,
        },
        {
          totalTokens: 105,
          inputTokens: 100,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 5,
          reasoningOutputTokens: 1,
        },
      ],
      usageTotals: [9000, 9105],
    })
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))

    expect(chunks).toContainEqual({
      type: 'usage',
      usage: {
        inputTokens: 180,
        outputTokens: 15,
        totalTokens: 315,
        cacheReadTokens: 100,
        cacheWriteTokens: 20,
        reasoningTokens: 5,
      },
    })
  })

  it('cold-resumes past a replayed previous-turn usage notification before the turn/start response', async () => {
    const { adapter } = await adapterFor(['success'], {
      usage: false,
      earlyUsageReplay: [
        {
          turnId: 'turn-previous',
          counts: {
            totalTokens: 999,
            inputTokens: 100,
            cachedInputTokens: 0,
            cacheWriteInputTokens: 0,
            outputTokens: 1,
            reasoningOutputTokens: 0,
          },
        },
        {
          turnId: 'turn-1',
          counts: {
            totalTokens: 5168,
            inputTokens: 5152,
            cachedInputTokens: 3072,
            cacheWriteInputTokens: 0,
            outputTokens: 16,
            reasoningOutputTokens: 0,
          },
        },
      ],
    })
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))

    expect(finishOf(chunks).reason).toEqual({ kind: 'stop' })
    expect(chunks).toContainEqual({ type: 'usage', usage: ADAPTER_USAGE })
  })

  it('buffers a replayed previous-turn turn/started before the turn/start response', async () => {
    const { adapter } = await adapterFor(['success'], {
      earlyTurnStartedReplay: [{ turnId: 'turn-previous' }],
    })
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))

    expect(finishOf(chunks).reason).toEqual({ kind: 'stop' })
    expect(chunks).toContainEqual({ type: 'text-delta', index: 0, text: 'review passed' })
  })

  it('counts a replayed usage snapshot once and two distinct responses separately', async () => {
    const first = {
      totalTokens: 210,
      inputTokens: 200,
      cachedInputTokens: 100,
      cacheWriteInputTokens: 20,
      outputTokens: 10,
      reasoningOutputTokens: 4,
    }
    const second = {
      totalTokens: 105,
      inputTokens: 100,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 5,
      reasoningOutputTokens: 1,
    }
    const { adapter } = await adapterFor(['success'], {
      usageDeltas: [first, first, second],
      usageTotals: [210, 210, 315],
    })
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))

    expect(chunks).toContainEqual({
      type: 'usage',
      usage: {
        inputTokens: 180,
        outputTokens: 15,
        totalTokens: 315,
        cacheReadTokens: 100,
        cacheWriteTokens: 20,
        reasoningTokens: 5,
      },
    })
  })

  it('omits an aggregate total that does not match the mapped usage', async () => {
    const { adapter } = await adapterFor(['success'], {
      usageDeltas: [
        {
          totalTokens: 999,
          inputTokens: 200,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          outputTokens: 10,
          reasoningOutputTokens: 0,
        },
      ],
    })
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))

    expect(chunks).toContainEqual({
      type: 'usage',
      usage: {
        inputTokens: 200,
        outputTokens: 10,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
      },
    })
  })

  it('pins the 0.170.0 usage notification shape the adapter projects', () => {
    // Field names and types from the bundled codex 0.170.0 app-server schema.
    const canonical = {
      totalTokens: 5168,
      inputTokens: 5152,
      cachedInputTokens: 3072,
      cacheWriteInputTokens: 0,
      outputTokens: 16,
      reasoningOutputTokens: 0,
    }
    expect(Object.keys(canonical).sort()).toEqual([
      'cacheWriteInputTokens',
      'cachedInputTokens',
      'inputTokens',
      'outputTokens',
      'reasoningOutputTokens',
      'totalTokens',
    ])
    for (const value of Object.values(canonical)) expect(typeof value).toBe('number')
    // Projected DSH counts are disjoint and must add back to the codex totals.
    const projected = {
      inputTokens:
        canonical.inputTokens - canonical.cachedInputTokens - canonical.cacheWriteInputTokens,
      outputTokens: canonical.outputTokens,
      totalTokens: canonical.totalTokens,
      cacheReadTokens: canonical.cachedInputTokens,
      cacheWriteTokens: canonical.cacheWriteInputTokens,
      reasoningTokens: canonical.reasoningOutputTokens,
    }
    expect(
      projected.inputTokens +
        projected.cacheReadTokens +
        projected.cacheWriteTokens +
        projected.outputTokens,
    ).toBe(canonical.totalTokens)
  })

  it('maps a context-window-exceeded turn to a max-tokens finish', async () => {
    const { adapter } = await adapterFor(['max-tokens'])
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))

    expect(chunks.map((chunk) => (chunk as { type: string }).type)).toEqual([
      'block-start',
      'text-delta',
      'block-end',
      'usage',
      'finish',
    ])
    expect(finishOf(chunks).reason).toEqual({ kind: 'max-tokens' })
  })

  it('fails a max-tokens turn whose selected answer is blank despite a usable partial answer', async () => {
    const { adapter } = await adapterFor(['max-tokens'], {
      items: [
        { type: 'agentMessage', id: 'partial-1', phase: 'partial_answer', text: 'usable partial' },
        { type: 'agentMessage', id: 'final-1', phase: 'final_answer', text: '   \n' },
      ],
    })
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    const finish = finishOf(chunks)
    const failure = (finish.reason as { failure: { message: string } }).failure

    expect(finish.reason).toMatchObject({ kind: 'error', failure: { code: 'UNKNOWN' } })
    expect(failure.message).toContain('category: invalid-result')
    expect(chunks).toContainEqual({ type: 'text-delta', index: 0, text: 'usable partial' })
  })

  it('maps an interrupted turn to an aborted finish', async () => {
    const { adapter } = await adapterFor(['interrupted'])
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    const finish = finishOf(chunks)

    expect(chunks.map((chunk) => (chunk as { type: string }).type)).toEqual([
      'block-start',
      'text-delta',
      'block-end',
      'usage',
      'finish',
    ])
    expect(chunks).toContainEqual({ type: 'text-delta', index: 0, text: 'partial answer' })
    expect(finish.reason).toMatchObject({ kind: 'aborted', failure: { code: 'ABORTED' } })
    const failure = (finish.reason as { failure: { message: string } }).failure
    expect(failure.message).toContain('interrupted')
  })

  it('maps a failed turn to an error finish with the login remedy', async () => {
    const { adapter } = await adapterFor(['noncompleted'])
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    const finish = finishOf(chunks)

    expect(finish.reason).toMatchObject({
      kind: 'error',
      failure: { status: 401, code: 'INVALID_CREDENTIAL' },
    })
    const failure = (finish.reason as { failure: { message: string } }).failure
    expect(failure.message).toContain('stage: turn')
    expect(failure.message).toContain('Codex is not authenticated')
    expect(chunks).toContainEqual({ type: 'text-delta', index: 0, text: 'partial answer' })
  })

  it('maps codex unauthorized to INVALID_CREDENTIAL with the login remedy', async () => {
    const { adapter } = await adapterFor(['unauthorized'])
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    const finish = finishOf(chunks)

    expect(finish.reason).toMatchObject({
      kind: 'error',
      failure: { code: 'INVALID_CREDENTIAL' },
    })
    const failure = (finish.reason as { failure: { message: string } }).failure
    expect(failure.message).toContain('stage: turn')
    expect(failure.message).toContain('Codex is not authenticated')
    expect(failure.message).not.toContain('HTTP status')
  })

  it('starts exactly one app-server and no retry turn for a failed turn', async () => {
    const { adapter, spawn } = await adapterFor(['noncompleted'])
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    const finish = finishOf(chunks)

    expect(finish.reason).toMatchObject({ kind: 'error', failure: { status: 401 } })
    const appServerSpawns = spawn.specs.filter((spec) => spec.argv.includes('app-server'))
    expect(appServerSpawns).toHaveLength(1)
    expect(spawn.appServers).toHaveLength(1)
    expect(
      spawn.appServers[0]?.requests.filter((request) => request.method === 'turn/start'),
    ).toHaveLength(1)
    expect(
      spawn.appServers[0]?.requests.filter((request) => request.method === 'initialize'),
    ).toHaveLength(1)
    expect(adapter.providerRetryPolicy(CODEX_CLI_CONTRACT.provider)).toMatchObject({
      mode: 'normal',
      maxRetries: 0,
    })
    // A zero-retry route never starts a second process or turn after the failure.
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(spawn.specs.filter((spec) => spec.argv.includes('app-server'))).toHaveLength(1)
    expect(
      spawn.appServers[0]?.requests.filter((request) => request.method === 'turn/start'),
    ).toHaveLength(1)
  })

  it('maps a crashed app-server to an error finish', async () => {
    const { adapter } = await adapterFor(['crash'])
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    const finish = finishOf(chunks)

    expect(finish.reason).toMatchObject({ kind: 'error', failure: { code: 'UNKNOWN' } })
    const failure = (finish.reason as { failure: { message: string } }).failure
    expect(failure.message).toContain('stage: process')
  })

  it('turns an active-turn stderr read error into a terminal error finish', async () => {
    const { adapter, spawn } = await adapterFor(['active'])
    const chunksPromise = collectAdapterChunks(adapter.stream(createAdapterRequest()))
    await waitFor(() => spawn.appServers.length === 1, 'the app-server spawn')
    const appServer = spawn.appServers[0]
    if (appServer === undefined) throw new Error('app-server missing')
    await appServer.turnActive
    appServer.handle.stderr.emit('error', new Error('EIO canary'))
    const chunks = await chunksPromise
    const finish = finishOf(chunks)

    expect(finish.reason).toMatchObject({ kind: 'error', failure: { code: 'UNKNOWN' } })
    const failure = (finish.reason as { failure: { message: string } }).failure
    expect(failure.message).toContain('stage: process')
    expect(failure.message).toContain('category: transport')
    expect(failure.message).not.toContain('EIO canary')
    expect(appServer.terminated()).toBe(true)
  })

  it('survives a stderr error delivered after the completed stream was disposed', async () => {
    const { adapter, spawn } = await adapterFor(['active'])
    const streaming = collectAdapterChunks(adapter.stream(createAdapterRequest()))
    await waitFor(() => spawn.appServers.length === 1, 'one app-server')
    const appServer = spawn.appServers[0]
    if (appServer === undefined) throw new Error('app-server missing')
    await appServer.turnActive
    const stderr = appServer.handle.stderr
    const destroyStderr = stderr.destroy.bind(stderr)
    // Deliver the queued destroy error after disposal has detached its listeners.
    stderr.destroy = ((error?: Error) => {
      setTimeout(() => {
        destroyStderr(error)
      }, 20)
      return stderr
    }) as typeof stderr.destroy

    stderr.destroy(new Error('EIO canary'))
    appServer.completeTurn()
    const chunks = await streaming

    expect(finishOf(chunks).reason).toEqual({ kind: 'stop' })
    await new Promise((resolve) => setTimeout(resolve, 40))
  })

  it('publishes a teardown failure instead of a stop finish', async () => {
    const { adapter, spawn } = await adapterFor(['success'], {
      waitForExitError: 'waitForExit could not confirm quiescence',
    })
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    const finish = finishOf(chunks)

    expect(finish.reason).toMatchObject({ kind: 'error', failure: { code: 'UNKNOWN' } })
    const failure = (finish.reason as { failure: { message: string } }).failure
    expect(failure.message).toContain('stage: teardown')
    expect(failure.message).not.toContain('waitForExit could not confirm')
    expect(spawn.appServers[0]?.terminated()).toBe(true)
  })

  it('maps a protocol failure to an error finish', async () => {
    const { adapter } = await adapterFor(['mismatch'])
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    const finish = finishOf(chunks)

    expect(finish.reason).toMatchObject({ kind: 'error', failure: { code: 'UNKNOWN' } })
    const failure = (finish.reason as { failure: { message: string } }).failure
    expect(failure.message).toContain('stage: thread-start')
  })

  it('omits usage when the app-server reports none', async () => {
    const { adapter } = await adapterFor(['success'], { usage: false })
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))

    expect(chunks.map((chunk) => (chunk as { type: string }).type)).toEqual([
      'block-start',
      'text-delta',
      'block-end',
      'finish',
    ])
    expect(finishOf(chunks).reason).toEqual({ kind: 'stop' })
  })

  it('fails the stream with the discovery remedy before spawning', async () => {
    const { adapter, spawn } = await adapterFor(
      [],
      {},
      { codexPath: join(temporaryDirectory(), 'missing.exe') },
    )
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    const finish = finishOf(chunks)

    expect(finish.reason).toMatchObject({ kind: 'error', failure: { code: 'UNKNOWN' } })
    const failure = (finish.reason as { failure: { message: string } }).failure
    expect(failure.message).toContain('is not an executable file')
    expect(failure.message).toContain('codex_subagent_status')
    expect(spawn.argv.some((argv) => argv.includes('app-server'))).toBe(false)
  })

  it('never forwards child stderr or version-probe output into host diagnostics', async () => {
    stderrWrites.length = 0
    const token = 'synthetic-canary-token-4f8a2c1d9e7b6a50'
    const { adapter } = await adapterFor(['success'], { stderrText: token })
    const chunks = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    expect(finishOf(chunks).reason).toEqual({ kind: 'stop' })
    expect(stderrWrites.join('')).not.toContain(token)

    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const failedProbe = createSpawn({ versionExit: 1, versionStderr: token })
    const failed = await plugin
      .resolveCodexCli({ codexPath: executable, cwd: directory, spawn: failedProbe.spawn })
      .then(
        () => undefined,
        (error: unknown) => error,
      )
    expect(failed).toBeInstanceOf(Error)
    expect(String(failed)).not.toContain(token)
    expect(String(failed)).toContain('failed `--version`')

    const noisyProbe = createSpawn({ versionText: token })
    const noisy = await plugin
      .resolveCodexCli({ codexPath: executable, cwd: directory, spawn: noisyProbe.spawn })
      .then(
        () => undefined,
        (error: unknown) => error,
      )
    expect(noisy).toBeInstanceOf(Error)
    expect(String(noisy)).not.toContain(token)
    expect(String(noisy)).toContain('did not report a version')
  })

  it('starts a persistent thread with the fixed read-only sandbox and approval parameters', async () => {
    const { adapter, childCwd, spawn } = await adapterFor(['success'])
    await collectAdapterChunks(adapter.stream(createAdapterRequest()))

    const appServer = spawn.appServers[0]
    const threadStart = appServer?.requests.find((request) => request.method === 'thread/start')
    expect(threadStart?.params).toMatchObject({
      cwd: childCwd,
      ephemeral: false,
      sandbox: 'read-only',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      model: 'gpt-6.2-astra',
    })
    expect(spawn.specs.find((spec) => spec.argv.includes('app-server'))?.cwd).toBe(childCwd)
    const appServerSpec = spawn.specs.find((spec) => spec.argv.includes('app-server'))
    expect(appServerSpec?.argv.slice(-2)).toEqual(['app-server', '--stdio'])
    expect(Object.hasOwn(appServerSpec?.env ?? {}, 'CODEX_HOME')).toBe(true)
    expect(appServerSpec?.env.CODEX_HOME).toBeUndefined()
  })

  it('resumes the stored thread for a follow-up without starting another', async () => {
    const { adapter, childCwd, spawn } = await adapterFor(['success', 'success'])
    const first = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    expect(finishOf(first).reason).toEqual({ kind: 'stop' })
    const second = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    expect(finishOf(second).reason).toEqual({ kind: 'stop' })

    expect(spawn.appServers).toHaveLength(2)
    expect(
      spawn.appServers[0]?.requests.find((request) => request.method === 'thread/start')?.params,
    ).toMatchObject({ ephemeral: false })
    expect(spawn.appServers[1]?.requests.some((request) => request.method === 'thread/start')).toBe(
      false,
    )
    expect(
      spawn.appServers[1]?.requests.find((request) => request.method === 'thread/resume')?.params,
    ).toMatchObject({
      threadId: 'thread-1',
      cwd: childCwd,
      sandbox: 'read-only',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
    })
  })

  it('cold-resumes a matching thread from a separate plugin instance without crossing children', async () => {
    const childCwd = temporaryDirectory()
    const statePath = join(childCwd, '.dsh', 'delegation', 'codex-visible-threads.json')
    const first = await adapterFor(['success'], { threadId: 'thread-cold-1' }, {}, { childCwd })
    const firstChunks = await collectAdapterChunks(first.adapter.stream(createAdapterRequest()))
    expect(finishOf(firstChunks).reason).toEqual({ kind: 'stop' })
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual({
      version: 1,
      threads: [
        {
          sessionId: 'child-session-1',
          threadId: 'thread-cold-1',
          cwd: childCwd,
          sandbox: 'read-only',
          model: 'gpt-6.2-astra',
          effort: null,
          timestamp: expect.any(String),
        },
      ],
    })

    const second = await adapterFor(['success'], { threadId: 'thread-cold-2' }, {}, { childCwd })
    const secondChunks = await collectAdapterChunks(second.adapter.stream(createAdapterRequest()))
    expect(finishOf(secondChunks).reason).toEqual({ kind: 'stop' })
    expect(
      second.spawn.appServers[0]?.requests.some((request) => request.method === 'thread/start'),
    ).toBe(false)
    expect(
      second.spawn.appServers[0]?.requests.find((request) => request.method === 'thread/resume')
        ?.params,
    ).toMatchObject({ threadId: 'thread-cold-1', cwd: childCwd })

    // Another child Session in the same cwd keeps its own persistent thread.
    const other = await adapterFor(
      ['success'],
      { threadId: 'thread-other-child' },
      {},
      { childCwd },
    )
    const otherChunks = await collectAdapterChunks(
      other.adapter.stream(createAdapterRequest({ sessionId: 'child-session-2' })),
    )
    expect(finishOf(otherChunks).reason).toEqual({ kind: 'stop' })
    expect(
      other.spawn.appServers[0]?.requests.some((request) => request.method === 'thread/resume'),
    ).toBe(false)
    expect(
      other.spawn.appServers[0]?.requests.find((request) => request.method === 'thread/start')
        ?.params,
    ).toMatchObject({ cwd: childCwd })
  })

  it('starts a fresh thread when the stored cwd, sandbox, model, or effort does not match', async () => {
    const childCwd = temporaryDirectory()
    const otherCwd = temporaryDirectory()
    const stateDir = join(childCwd, '.dsh', 'delegation')
    const statePath = join(stateDir, 'codex-visible-threads.json')
    mkdirSync(stateDir, { recursive: true })
    const stampedThread = {
      cwd: otherCwd,
      sandbox: 'read-only',
      model: 'gpt-6.2-astra',
      effort: null,
      timestamp: '2026-01-01T00:00:00.000Z',
    }
    writeFileSync(
      statePath,
      JSON.stringify({
        version: 1,
        threads: [{ sessionId: 'child-session-1', threadId: 'thread-stale-cwd', ...stampedThread }],
      }),
      'utf8',
    )
    const { adapter, spawn } = await adapterFor(
      ['success', 'success', 'success', 'success'],
      {},
      {},
      {
        childCwd,
      },
    )

    const first = await collectAdapterChunks(adapter.stream(createAdapterRequest()))
    expect(finishOf(first).reason).toEqual({ kind: 'stop' })
    const second = await collectAdapterChunks(
      adapter.stream(createAdapterRequest({ model: 'gpt-6.2-astra-2' })),
    )
    expect(finishOf(second).reason).toEqual({ kind: 'stop' })
    const third = await collectAdapterChunks(
      adapter.stream(createAdapterRequest({ model: 'gpt-6.2-astra-2', reasoningEffort: 'high' })),
    )
    expect(finishOf(third).reason).toEqual({ kind: 'stop' })

    writeFileSync(
      statePath,
      JSON.stringify({
        version: 1,
        threads: [
          {
            sessionId: 'child-session-1',
            threadId: 'thread-stale-sandbox',
            ...stampedThread,
            cwd: childCwd,
            model: 'gpt-6.2-astra-2',
            effort: 'high',
            sandbox: 'workspace-write',
          },
        ],
      }),
      'utf8',
    )
    const fourth = await collectAdapterChunks(
      adapter.stream(createAdapterRequest({ model: 'gpt-6.2-astra-2', reasoningEffort: 'high' })),
    )
    expect(finishOf(fourth).reason).toEqual({ kind: 'stop' })

    expect(spawn.appServers).toHaveLength(4)
    for (const appServer of spawn.appServers) {
      expect(appServer.requests.some((request) => request.method === 'thread/start')).toBe(true)
      expect(appServer.requests.some((request) => request.method === 'thread/resume')).toBe(false)
    }
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual({
      version: 1,
      threads: [
        {
          sessionId: 'child-session-1',
          threadId: 'thread-1',
          cwd: childCwd,
          sandbox: 'read-only',
          model: 'gpt-6.2-astra-2',
          effort: 'high',
          timestamp: expect.any(String),
        },
      ],
    })
  })

  it('starts a fresh thread for a corrupt or malformed store record', async () => {
    const childCwd = temporaryDirectory()
    const stateDir = join(childCwd, '.dsh', 'delegation')
    const statePath = join(stateDir, 'codex-visible-threads.json')
    mkdirSync(stateDir, { recursive: true })

    writeFileSync(statePath, '{ this is not json', 'utf8')
    const first = await adapterFor(['success'], { threadId: 'thread-corrupt' }, {}, { childCwd })
    const firstChunks = await collectAdapterChunks(first.adapter.stream(createAdapterRequest()))
    expect(finishOf(firstChunks).reason).toEqual({ kind: 'stop' })
    expect(
      first.spawn.appServers[0]?.requests.some((request) => request.method === 'thread/start'),
    ).toBe(true)
    expect(
      first.spawn.appServers[0]?.requests.some((request) => request.method === 'thread/resume'),
    ).toBe(false)

    writeFileSync(
      statePath,
      JSON.stringify({ version: 1, threads: [{ sessionId: 'child-session-1', threadId: 42 }] }),
      'utf8',
    )
    const second = await adapterFor(['success'], { threadId: 'thread-malformed' }, {}, { childCwd })
    const secondChunks = await collectAdapterChunks(second.adapter.stream(createAdapterRequest()))
    expect(finishOf(secondChunks).reason).toEqual({ kind: 'stop' })
    expect(
      second.spawn.appServers[0]?.requests.some((request) => request.method === 'thread/start'),
    ).toBe(true)
    expect(
      second.spawn.appServers[0]?.requests.some((request) => request.method === 'thread/resume'),
    ).toBe(false)
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual({
      version: 1,
      threads: [
        {
          sessionId: 'child-session-1',
          threadId: 'thread-malformed',
          cwd: childCwd,
          sandbox: 'read-only',
          model: 'gpt-6.2-astra',
          effort: null,
          timestamp: expect.any(String),
        },
      ],
    })
  })

  it('fails the turn when a matching stored thread cannot be resumed', async () => {
    const childCwd = temporaryDirectory()
    const first = await adapterFor(['success'], { threadId: 'thread-gone' }, {}, { childCwd })
    await collectAdapterChunks(first.adapter.stream(createAdapterRequest()))

    const second = await adapterFor(
      ['success'],
      { resumeError: 'no rollout found for thread id thread-gone' },
      {},
      { childCwd },
    )
    const chunks = await collectAdapterChunks(second.adapter.stream(createAdapterRequest()))
    const finish = finishOf(chunks)
    expect(finish.reason).toMatchObject({ kind: 'error' })
    expect((finish.reason as { failure: { message: string } }).failure.message).toContain(
      'stage: thread-start',
    )
    expect(
      second.spawn.appServers[0]?.requests.some((request) => request.method === 'thread/start'),
    ).toBe(false)
  })

  it('fails the turn before spawn when the child Session or its working directory is missing', async () => {
    const missingSession = await adapterFor([], {}, {}, { session: () => undefined })
    const missingFinish = finishOf(
      await collectAdapterChunks(missingSession.adapter.stream(createAdapterRequest())),
    )
    expect(missingFinish.reason).toMatchObject({ kind: 'error' })
    expect((missingFinish.reason as { failure: { message: string } }).failure.message).toContain(
      'is not registered',
    )
    expect(missingSession.spawn.argv).toEqual([])

    const unusableCwd = await adapterFor([], {}, {}, { workingDirectory: () => 'relative/cwd' })
    const unusableFinish = finishOf(
      await collectAdapterChunks(unusableCwd.adapter.stream(createAdapterRequest())),
    )
    expect(unusableFinish.reason).toMatchObject({ kind: 'error' })
    expect((unusableFinish.reason as { failure: { message: string } }).failure.message).toContain(
      'is not usable',
    )
    expect(unusableCwd.spawn.argv).toEqual([])
  })

  it('aborts a live turn, interrupts Codex, and disposes the app-server', async () => {
    const controller = new AbortController()
    const { adapter, spawn } = await adapterFor(['active'])
    const streaming = collectAdapterChunks(
      adapter.stream(createAdapterRequest({ signal: controller.signal })),
    )
    await waitFor(() => spawn.appServers.length === 1, 'one app-server')
    const appServer = spawn.appServers[0]
    if (appServer === undefined) throw new Error('app-server missing')
    await appServer.turnActive

    controller.abort(new Error('stop requested'))
    const chunks = await streaming

    expect(finishOf(chunks).reason).toMatchObject({ kind: 'aborted', failure: { code: 'ABORTED' } })
    // The active turn is interrupted, then the process is disposed with no orphan.
    expect(
      appServer.requests.find((request) => request.method === 'turn/interrupt')?.params,
    ).toEqual({ threadId: appServer.threadId(), turnId: 'turn-1' })
    expect(appServer.terminated()).toBe(true)
    await expect(appServer.handle.done).resolves.toEqual({
      exitCode: null,
      signal: 'SIGTERM',
    })
    expect(appServer.handle.stdin.writableEnded).toBe(true)
    expect(appServer.handle.stdout.writableEnded).toBe(true)
    expect(spawn.specs.filter((spec) => spec.argv.includes('app-server'))).toHaveLength(1)
    expect(appServer.requests.filter((request) => request.method === 'turn/start')).toHaveLength(1)
  })

  it('emits retained in-progress assistant text once before an aborted finish', async () => {
    const controller = new AbortController()
    const { adapter, spawn } = await adapterFor(['active'], {
      assistantDeltas: [{ itemId: 'message-delta', delta: 'retained answer' }],
    })
    const streaming = collectAdapterChunks(
      adapter.stream(createAdapterRequest({ signal: controller.signal })),
    )
    await waitFor(() => spawn.appServers.length === 1, 'one app-server')
    const appServer = spawn.appServers[0]
    if (appServer === undefined) throw new Error('app-server missing')
    await appServer.turnActive

    controller.abort(new Error('stop requested'))
    const chunks = await streaming
    const finish = finishOf(chunks)
    const textDelta = chunks.find((chunk) => (chunk as { type: string }).type === 'text-delta')

    expect(finish.reason).toMatchObject({ kind: 'aborted', failure: { code: 'ABORTED' } })
    expect(textDelta).toEqual({ type: 'text-delta', index: 0, text: 'retained answer' })
    expect(chunks.indexOf(textDelta)).toBeLessThan(chunks.indexOf(finish))
    expect((textDelta as { text: string }).text.match(/retained answer/gu)).toHaveLength(1)
  })

  it('aborts before the handshake with no interrupt and no orphan', async () => {
    const controller = new AbortController()
    const { adapter, spawn } = await adapterFor(['stall'])
    const streaming = collectAdapterChunks(
      adapter.stream(createAdapterRequest({ signal: controller.signal })),
    )
    await waitFor(() => spawn.appServers.length === 1, 'one stalled app-server')
    await new Promise((resolve) => setTimeout(resolve, 10))

    controller.abort(new Error('stop before the handshake'))
    const chunks = await streaming
    const appServer = spawn.appServers[0]
    if (appServer === undefined) throw new Error('app-server missing')

    expect(finishOf(chunks).reason).toMatchObject({ kind: 'aborted', failure: { code: 'ABORTED' } })
    expect(appServer.requests.some((request) => request.method === 'turn/interrupt')).toBe(false)
    expect(appServer.requests.some((request) => request.method === 'thread/start')).toBe(false)
    expect(appServer.terminated()).toBe(true)
    await expect(appServer.handle.done).resolves.toEqual({
      exitCode: null,
      signal: 'SIGTERM',
    })
    expect(spawn.specs.filter((spec) => spec.argv.includes('app-server'))).toHaveLength(1)
  })

  it('aborts startup on a stderr error before initialization completes', async () => {
    const { adapter, spawn } = await adapterFor(['stall'])
    const streaming = collectAdapterChunks(adapter.stream(createAdapterRequest()))
    await waitFor(() => spawn.appServers.length === 1, 'one stalled app-server')
    const appServer = spawn.appServers[0]
    if (appServer === undefined) throw new Error('app-server missing')

    appServer.handle.stderr.destroy(new Error('EIO canary'))
    const chunks = await streaming
    const finish = finishOf(chunks)
    const failure = (finish.reason as { failure: { message: string } }).failure

    expect(finish.reason).toMatchObject({ kind: 'error', failure: { code: 'UNKNOWN' } })
    expect(failure.message).toContain('category: transport')
    expect(appServer.terminated()).toBe(true)
    expect(
      appServer.requests.some((request) =>
        ['initialized', 'thread/start', 'thread/resume', 'turn/start'].includes(
          String(request.method),
        ),
      ),
    ).toBe(false)
  })

  it('does not publish stop when the request aborts during disposal and keeps the transcript', async () => {
    const controller = new AbortController()
    const { adapter, spawn } = await adapterFor(['active'])
    const streaming = collectAdapterChunks(
      adapter.stream(createAdapterRequest({ signal: controller.signal })),
    )
    await waitFor(() => spawn.appServers.length === 1, 'one app-server')
    const appServer = spawn.appServers[0]
    if (appServer === undefined) throw new Error('app-server missing')
    await appServer.turnActive
    const waitForExit = appServer.handle.waitForExit
    let releaseWait: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      releaseWait = resolve
    })
    appServer.handle.waitForExit = async () => {
      await gate
      await waitForExit()
    }

    appServer.completeTurn()
    await waitFor(() => appServer.terminated(), 'disposal to start')
    controller.abort(new Error('stop during disposal'))
    releaseWait()
    const chunks = await streaming

    expect(finishOf(chunks).reason).toMatchObject({ kind: 'aborted', failure: { code: 'ABORTED' } })
    expect(chunks).toContainEqual({ type: 'text-delta', index: 0, text: 'review passed' })
  })

  it('runs two visible children concurrently on separate app-server processes and thread entries', async () => {
    const childCwd = temporaryDirectory()
    const statePath = join(childCwd, '.dsh', 'delegation', 'codex-visible-threads.json')
    const { adapter, spawn } = await adapterFor(
      ['active', 'active', 'success'],
      (index) => ({ threadId: `thread-child-${String(index + 1)}` }),
      {},
      { childCwd },
    )
    const controller = new AbortController()
    const firstStream = collectAdapterChunks(
      adapter.stream(
        createAdapterRequest({
          sessionId: 'child-session-1',
          signal: controller.signal,
          messages: [
            {
              id: 'user-1',
              role: 'user',
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'Review child one.' }],
            },
          ],
        }),
      ),
    )
    const secondStream = collectAdapterChunks(
      adapter.stream(
        createAdapterRequest({
          sessionId: 'child-session-2',
          messages: [
            {
              id: 'user-2',
              role: 'user',
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'Review child two.' }],
            },
          ],
        }),
      ),
    )
    await waitFor(
      () =>
        spawn.appServers.filter((candidate) =>
          candidate.requests.some((request) => request.method === 'turn/start'),
        ).length === 2,
      'two active turns',
    )
    const serverFor = (text: string): FakeAppServer => {
      const server = spawn.appServers.find((candidate) =>
        candidate.requests.some(
          (request) =>
            request.method === 'turn/start' && JSON.stringify(request.params).includes(text),
        ),
      )
      if (server === undefined) throw new Error(`no app-server ran ${text}`)
      return server
    }
    const childOne = serverFor('Review child one.')
    const childTwo = serverFor('Review child two.')
    expect(childOne).not.toBe(childTwo)
    await Promise.all([childOne.turnActive, childTwo.turnActive])

    const storedThreads = (): {
      sessionId: string
      threadId: string
      cwd: string
      sandbox: string
      model: string | null
      effort: string | null
      timestamp: string
    }[] =>
      (
        JSON.parse(readFileSync(statePath, 'utf8')) as {
          threads: {
            sessionId: string
            threadId: string
            cwd: string
            sandbox: string
            model: string | null
            effort: string | null
            timestamp: string
          }[]
        }
      ).threads
    // Both children started their own process and thread record before either turn ended.
    expect(storedThreads()).toEqual(
      expect.arrayContaining([
        {
          sessionId: 'child-session-1',
          threadId: childOne.threadId(),
          cwd: childCwd,
          sandbox: 'read-only',
          model: 'gpt-6.2-astra',
          effort: null,
          timestamp: expect.any(String),
        },
        {
          sessionId: 'child-session-2',
          threadId: childTwo.threadId(),
          cwd: childCwd,
          sandbox: 'read-only',
          model: 'gpt-6.2-astra',
          effort: null,
          timestamp: expect.any(String),
        },
      ]),
    )

    // Abort child one while child two keeps running, then let child two finish.
    controller.abort(new Error('stop child one'))
    expect(finishOf(await firstStream).reason).toMatchObject({ kind: 'aborted' })
    expect(childOne.terminated()).toBe(true)
    expect(childTwo.terminated()).toBe(false)
    childTwo.completeTurn()
    expect(finishOf(await secondStream).reason).toEqual({ kind: 'stop' })
    // Disposing child one's app-server never touched child two's process or record.
    expect(childTwo.terminated()).toBe(true)

    expect(childOne.threadId()).not.toBe(childTwo.threadId())
    expect(
      childOne.requests.find((request) => request.method === 'turn/interrupt')?.params,
    ).toEqual({ threadId: childOne.threadId(), turnId: 'turn-1' })
    for (const server of [childOne, childTwo]) {
      expect(server.requests.some((request) => request.method === 'thread/start')).toBe(true)
      expect(server.requests.some((request) => request.method === 'thread/resume')).toBe(false)
    }
    expect(storedThreads()).toHaveLength(2)
    expect(storedThreads().find((entry) => entry.sessionId === 'child-session-1')?.threadId).toBe(
      childOne.threadId(),
    )
    expect(storedThreads().find((entry) => entry.sessionId === 'child-session-2')?.threadId).toBe(
      childTwo.threadId(),
    )

    // A follow-up for child two resumes only child two's stored thread.
    const followUp = await collectAdapterChunks(
      adapter.stream(createAdapterRequest({ sessionId: 'child-session-2' })),
    )
    expect(finishOf(followUp).reason).toEqual({ kind: 'stop' })
    expect(
      spawn.appServers[2]?.requests.find((request) => request.method === 'thread/resume')?.params,
    ).toMatchObject({ threadId: childTwo.threadId(), cwd: childCwd })
    expect(spawn.appServers[2]?.requests.some((request) => request.method === 'thread/start')).toBe(
      false,
    )
    expect(
      storedThreads().find((entry) => entry.sessionId === 'child-session-2')?.threadId,
    ).not.toBe(childOne.threadId())
  })
})

describe('app-server execution', () => {
  it('runs the installed CLI, sends the prompt over stdin, and returns the answer', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const prompt = 'Review this specification and report P0/P1 findings.'
    const spawn = createSpawn({ appServerMode: 'success' })
    const { providers, ctx } = createContext(spawn.spawn)
    plugin.apply(ctx, { codexPath: executable })
    const provider = providers.get('codex-subagent')
    if (provider?.start === undefined) throw new Error('provider missing')

    const controller = new AbortController()
    const run = (await provider.start(
      createStartRequest(directory, prompt, controller.signal),
    )) as {
      result: Promise<{ output: { type: string; text: string }[]; stopReason: string }>
      dispose: () => Promise<void>
    }
    const result = await run.result

    expect(result.stopReason).toBe('completed')
    expect(result.output).toEqual([{ type: 'text', text: 'review passed' }])
    const appServerArgv = spawn.argv.find((argv) => argv.includes('app-server'))
    expect(appServerArgv).not.toContain(prompt)
    expect(appServerArgv?.slice(0, 3)).toEqual([executable, 'app-server', '--stdio'])
    expect(appServerArgv?.some((arg) => arg.startsWith('mcp_servers.'))).toBe(false)
    const appServerSpec = spawn.specs.find((spec) => spec.argv.includes('app-server'))
    expect(Object.hasOwn(appServerSpec?.env ?? {}, 'CODEX_HOME')).toBe(true)
    expect(appServerSpec?.env.CODEX_HOME).toBeUndefined()
    expect(appServerSpec?.env).not.toHaveProperty('SERENA_HOME')
    expect(
      Object.values(appServerSpec?.env ?? {}).some((value) => /serena/iu.test(String(value))),
    ).toBe(false)
    const threadStart = spawn.appServer?.requests.find(
      (request) => request.method === 'thread/start',
    )
    expect(threadStart?.params).toMatchObject({ cwd: directory, sandbox: 'read-only' })
    const turnStart = spawn.appServer?.requests.find((request) => request.method === 'turn/start')
    expect(turnStart?.params).toMatchObject({
      threadId: 'thread-1',
      input: [{ type: 'text', text: prompt, text_elements: [] }],
    })
    await run.dispose()
  })

  it('runs the write provider with the workspace-write sandbox', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const spawn = createSpawn({ appServerMode: 'success' })
    const { providers, ctx } = createContext(spawn.spawn)
    plugin.apply(ctx, { codexPath: executable })
    const provider = providers.get('codex-subagent-write')
    if (provider?.start === undefined) throw new Error('provider missing')

    const run = (await provider.start(
      createStartRequest(directory, 'Fix the failing test.', new AbortController().signal),
    )) as { result: Promise<{ stopReason: string }>; dispose: () => Promise<void> }
    await run.result
    const threadStart = spawn.appServer?.requests.find(
      (request) => request.method === 'thread/start',
    )
    expect(threadStart?.params).toMatchObject({ sandbox: 'workspace-write' })
    const appServerArgv = spawn.argv.find((argv) => argv.includes('app-server'))
    expect(appServerArgv?.some((arg) => arg.startsWith('mcp_servers.'))).toBe(false)
    const appServerSpec = spawn.specs.find((spec) => spec.argv.includes('app-server'))
    expect(appServerSpec?.env).not.toHaveProperty('SERENA_HOME')
    await run.dispose()
  })

  it('maps target model and reasoning effort to thread/start', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const spawn = createSpawn({ appServerMode: 'success' })
    const { providers, ctx } = createContext(spawn.spawn)
    plugin.apply(ctx, { codexPath: executable })
    const provider = providers.get('codex-subagent')
    if (provider?.start === undefined) throw new Error('provider missing')

    const run = (await provider.start(
      createStartRequest(directory, 'Review the change.', new AbortController().signal, {
        model: 'astra',
        reasoningEffort: 'xhigh',
      }),
    )) as { result: Promise<{ stopReason: string }>; dispose: () => Promise<void> }
    await run.result
    const threadStart = spawn.appServer?.requests.find(
      (request) => request.method === 'thread/start',
    )
    expect(threadStart?.params).toMatchObject({
      model: 'astra',
      config: { model_reasoning_effort: 'xhigh' },
    })
    await run.dispose()
  })

  it('applies provider-default model and effort when a target sets none', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const spawn = createSpawn({ appServerMode: 'success' })
    const { providers, ctx } = createContext(spawn.spawn)
    plugin.apply(ctx, {
      codexPath: executable,
      model: 'gpt-6-astra',
      reasoningEffort: 'xhigh',
    })
    const provider = providers.get('codex-subagent')
    if (provider?.start === undefined) throw new Error('provider missing')

    const run = (await provider.start(
      createStartRequest(directory, 'Review the change.', new AbortController().signal),
    )) as { result: Promise<{ stopReason: string }>; dispose: () => Promise<void> }
    await run.result
    const threadStart = spawn.appServer?.requests.find(
      (request) => request.method === 'thread/start',
    )
    expect(threadStart?.params).toMatchObject({
      model: 'gpt-6-astra',
      config: { model_reasoning_effort: 'xhigh' },
    })
    await run.dispose()
  })

  it('records projected transcript text only for the adapter wire', async () => {
    const plugin = await loadPlugin()
    const signal = new AbortController().signal
    const reviewTurn = async (recordTranscript: boolean): Promise<string> => {
      const server = createAppServer('success', { items: SCRIPTED_TURN_ITEMS })
      const wire = new plugin.CodexAppServerWire(
        server.handle.stdout,
        server.handle.stdin,
        'approve-for-me',
        undefined,
        'read-only',
        undefined,
        recordTranscript,
      )
      wire.start()
      try {
        await wire.initialize(signal)
        await wire.startThread(temporaryDirectory(), signal)
        await wire.runTurn(['Review.'], signal)
        return wire.collectTranscript()
      } finally {
        wire.close()
        server.handle.terminate()
      }
    }

    // The external providers create the default wire and never read a transcript.
    expect(await reviewTurn(false)).toBe('')
    // The codex-cli adapter opts in and projects commands, files, reasoning, and the answer.
    expect(await reviewTurn(true)).toBe(SCRIPTED_TRANSCRIPT)
  })

  it('reuses the persisted review thread for the same key', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const firstSpawn = createSpawn({ appServerMode: 'success', threadId: 'thread-review-1' })
    const first = createContext(firstSpawn.spawn)
    plugin.apply(first.ctx, { codexPath: executable })
    const firstProvider = first.providers.get('codex-subagent')
    if (firstProvider?.start === undefined) throw new Error('provider missing')

    const firstRun = (await firstProvider.start(
      createStartRequest(directory, 'Review.', new AbortController().signal, {
        reviewKey: 'change-a:task-1',
      }),
    )) as {
      result: Promise<{ stopReason: string; threadId?: string; threadReuse?: string }>
      dispose: () => Promise<void>
    }
    const firstResult = await firstRun.result
    expect(firstResult.stopReason).toBe('completed')
    expect(firstResult.threadReuse).toBe('created')
    expect(firstResult.threadId).toBe('thread-review-1')
    expect(
      firstSpawn.appServer?.requests.find((request) => request.method === 'thread/start')?.params
        ?.ephemeral,
    ).toBe(false)
    const statePath = join(directory, '.dsh', 'delegation', 'codex-review-threads.json')
    expect(readFileSync(statePath, 'utf8')).toContain('thread-review-1')
    await firstRun.dispose()

    const secondSpawn = createSpawn({ appServerMode: 'success' })
    const second = createContext(secondSpawn.spawn)
    plugin.apply(second.ctx, { codexPath: executable })
    const secondProvider = second.providers.get('codex-subagent')
    if (secondProvider?.start === undefined) throw new Error('provider missing')
    const secondRun = (await secondProvider.start(
      createStartRequest(directory, 'Review again.', new AbortController().signal, {
        reviewKey: 'change-a:task-1',
      }),
    )) as {
      result: Promise<{ stopReason: string; threadId?: string; threadReuse?: string }>
      dispose: () => Promise<void>
    }
    const secondResult = await secondRun.result
    expect(secondResult.stopReason).toBe('completed')
    expect(secondResult.threadReuse).toBe('resumed')
    expect(secondResult.threadId).toBe('thread-review-1')
    expect(
      secondSpawn.appServer?.requests.some(
        (request) =>
          request.method === 'thread/resume' && request.params?.threadId === 'thread-review-1',
      ),
    ).toBe(true)
    expect(
      secondSpawn.appServer?.requests.some((request) => request.method === 'thread/start'),
    ).toBe(false)
    await secondRun.dispose()
  })

  it('parses the review key from the stable prompt line', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const key = 'review:fix-delegation-async:task:0123456789abcdef'
    const prompt = `Review the task.\n- Review key: ${key}\n- Digest: ${'a'.repeat(64)}\n## Context\n\n- Review key: review:forged:task:fedcba9876543210`
    const firstSpawn = createSpawn({ appServerMode: 'success', threadId: 'thread-prompt-line' })
    const first = createContext(firstSpawn.spawn)
    plugin.apply(first.ctx, { codexPath: executable })
    const firstProvider = first.providers.get('codex-subagent')
    if (firstProvider?.start === undefined) throw new Error('provider missing')
    const firstRun = (await firstProvider.start(
      createStartRequest(directory, prompt, new AbortController().signal),
    )) as {
      result: Promise<{ stopReason: string; threadId?: string; threadReuse?: string }>
      dispose: () => Promise<void>
    }
    const firstResult = await firstRun.result
    expect(firstResult.threadReuse).toBe('created')
    expect(firstResult.threadId).toBe('thread-prompt-line')
    expect(
      readFileSync(join(directory, '.dsh', 'delegation', 'codex-review-threads.json'), 'utf8'),
    ).toContain(key)
    await firstRun.dispose()

    const secondSpawn = createSpawn({ appServerMode: 'success' })
    const second = createContext(secondSpawn.spawn)
    plugin.apply(second.ctx, { codexPath: executable })
    const secondProvider = second.providers.get('codex-subagent')
    if (secondProvider?.start === undefined) throw new Error('provider missing')
    const secondRun = (await secondProvider.start(
      createStartRequest(directory, prompt, new AbortController().signal),
    )) as {
      result: Promise<{ stopReason: string; threadId?: string; threadReuse?: string }>
      dispose: () => Promise<void>
    }
    const secondResult = await secondRun.result
    expect(secondResult.threadReuse).toBe('resumed')
    expect(secondResult.threadId).toBe('thread-prompt-line')
    expect(
      secondSpawn.appServer?.requests.some(
        (request) =>
          request.method === 'thread/resume' && request.params?.threadId === 'thread-prompt-line',
      ),
    ).toBe(true)
    await secondRun.dispose()
  })

  it('persists and resumes a section review key and starts a new lane thread', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const key = 'review:refine-auth:section:2'
    const prompt = `Review the lane section.\n- Review key: ${key}\n- Digest: ${'b'.repeat(64)}\n## Context\n\nSection 2 ships two checked tasks.`
    const statePath = join(directory, '.dsh', 'delegation', 'codex-review-threads.json')

    const firstSpawn = createSpawn({ appServerMode: 'success', threadId: 'thread-section-1' })
    const first = createContext(firstSpawn.spawn)
    plugin.apply(first.ctx, { codexPath: executable })
    const firstProvider = first.providers.get('codex-subagent')
    if (firstProvider?.start === undefined) throw new Error('provider missing')
    const firstRun = (await firstProvider.start(
      createStartRequest(directory, prompt, new AbortController().signal),
    )) as {
      result: Promise<{ stopReason: string; threadId?: string; threadReuse?: string }>
      dispose: () => Promise<void>
    }
    const firstResult = await firstRun.result
    expect(firstResult.threadReuse).toBe('created')
    expect(firstResult.threadId).toBe('thread-section-1')
    expect(readFileSync(statePath, 'utf8')).toContain(key)
    await firstRun.dispose()

    const secondSpawn = createSpawn({ appServerMode: 'success' })
    const second = createContext(secondSpawn.spawn)
    plugin.apply(second.ctx, { codexPath: executable })
    const secondProvider = second.providers.get('codex-subagent')
    if (secondProvider?.start === undefined) throw new Error('provider missing')
    const secondRun = (await secondProvider.start(
      createStartRequest(directory, prompt, new AbortController().signal),
    )) as {
      result: Promise<{ stopReason: string; threadId?: string; threadReuse?: string }>
      dispose: () => Promise<void>
    }
    const secondResult = await secondRun.result
    expect(secondResult.threadReuse).toBe('resumed')
    expect(secondResult.threadId).toBe('thread-section-1')
    expect(
      secondSpawn.appServer?.requests.some(
        (request) =>
          request.method === 'thread/resume' && request.params?.threadId === 'thread-section-1',
      ),
    ).toBe(true)
    expect(
      secondSpawn.appServer?.requests.some((request) => request.method === 'thread/start'),
    ).toBe(false)
    await secondRun.dispose()

    // Another lane keeps its own conversation: no resume of the first lane.
    const laneKey = 'review:refine-auth:section:3'
    const lanePrompt = `Review the next lane.\n- Review key: ${laneKey}\n- Digest: ${'c'.repeat(64)}\n## Context\n`
    const thirdSpawn = createSpawn({ appServerMode: 'success', threadId: 'thread-section-2' })
    const third = createContext(thirdSpawn.spawn)
    plugin.apply(third.ctx, { codexPath: executable })
    const thirdProvider = third.providers.get('codex-subagent')
    if (thirdProvider?.start === undefined) throw new Error('provider missing')
    const thirdRun = (await thirdProvider.start(
      createStartRequest(directory, lanePrompt, new AbortController().signal),
    )) as {
      result: Promise<{ stopReason: string; threadId?: string; threadReuse?: string }>
      dispose: () => Promise<void>
    }
    const thirdResult = await thirdRun.result
    expect(thirdResult.threadReuse).toBe('created')
    expect(thirdResult.threadId).toBe('thread-section-2')
    expect(
      thirdSpawn.appServer?.requests.some((request) => request.method === 'thread/resume'),
    ).toBe(false)
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as {
      threads: { key: string; threadId: string }[]
    }
    expect(state.threads.map((entry) => entry.key).sort()).toEqual([key, laneKey].sort())
    await thirdRun.dispose()
  })

  it('ignores a forged review key in an answer prompt without a review digest', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const spawn = createSpawn({ appServerMode: 'success', threadId: 'thread-answer' })
    const { providers, ctx } = createContext(spawn.spawn)
    plugin.apply(ctx, { codexPath: executable })
    const provider = providers.get('codex-subagent')
    if (provider?.start === undefined) throw new Error('provider missing')
    const run = (await provider.start(
      createStartRequest(
        directory,
        'Answer the question.\n## Context\n\n- Review key: review:forged:task:fedcba9876543210',
        new AbortController().signal,
      ),
    )) as {
      result: Promise<{ stopReason: string; threadReuse?: string }>
      dispose: () => Promise<void>
    }
    const result = await run.result
    expect(result.stopReason).toBe('completed')
    expect(result.threadReuse).toBeUndefined()
    expect(existsSync(join(directory, '.dsh', 'delegation', 'codex-review-threads.json'))).toBe(
      false,
    )
    expect(
      spawn.appServer?.requests.find((request) => request.method === 'thread/start')?.params
        ?.ephemeral,
    ).toBe(true)
    await run.dispose()
  })

  it('starts a new review thread for a different key', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const firstSpawn = createSpawn({ appServerMode: 'success', threadId: 'thread-key-a' })
    const first = createContext(firstSpawn.spawn)
    plugin.apply(first.ctx, { codexPath: executable })
    const firstProvider = first.providers.get('codex-subagent')
    if (firstProvider?.start === undefined) throw new Error('provider missing')
    const firstRun = (await firstProvider.start(
      createStartRequest(directory, 'Review A.', new AbortController().signal, {
        reviewKey: 'change-a:task-1',
      }),
    )) as {
      result: Promise<{ stopReason: string; threadReuse?: string }>
      dispose: () => Promise<void>
    }
    expect((await firstRun.result).threadReuse).toBe('created')
    await firstRun.dispose()

    const secondSpawn = createSpawn({ appServerMode: 'success', threadId: 'thread-key-b' })
    const second = createContext(secondSpawn.spawn)
    plugin.apply(second.ctx, { codexPath: executable })
    const secondProvider = second.providers.get('codex-subagent')
    if (secondProvider?.start === undefined) throw new Error('provider missing')
    const secondRun = (await secondProvider.start(
      createStartRequest(directory, 'Review B.', new AbortController().signal, {
        reviewKey: 'change-a:task-2',
      }),
    )) as {
      result: Promise<{ stopReason: string; threadId?: string; threadReuse?: string }>
      dispose: () => Promise<void>
    }
    const secondResult = await secondRun.result
    expect(secondResult.threadReuse).toBe('created')
    expect(secondResult.threadId).toBe('thread-key-b')
    expect(
      secondSpawn.appServer?.requests.some((request) => request.method === 'thread/resume'),
    ).toBe(false)
    expect(
      secondSpawn.appServer?.requests.some((request) => request.method === 'thread/start'),
    ).toBe(true)
    const state = JSON.parse(
      readFileSync(join(directory, '.dsh', 'delegation', 'codex-review-threads.json'), 'utf8'),
    ) as { threads: { key: string; threadId: string }[] }
    expect(state.threads.map((entry) => entry.key).sort()).toEqual([
      'change-a:task-1',
      'change-a:task-2',
    ])
    await secondRun.dispose()
  })

  it('starts fresh after the persisted state is gone without touching the Codex home', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const userCodexHome = temporaryDirectory()
    const firstSpawn = createSpawn({ appServerMode: 'success', threadId: 'thread-before-restart' })
    const first = createContext(firstSpawn.spawn)
    plugin.apply(first.ctx, { codexPath: executable, env: { CODEX_HOME: userCodexHome } })
    const firstProvider = first.providers.get('codex-subagent')
    if (firstProvider?.start === undefined) throw new Error('provider missing')
    const firstRun = (await firstProvider.start(
      createStartRequest(directory, 'Review.', new AbortController().signal, {
        reviewKey: 'change-a:task-1',
      }),
    )) as { result: Promise<{ stopReason: string }>; dispose: () => Promise<void> }
    await firstRun.result
    await firstRun.dispose()
    rmSync(join(directory, '.dsh'), { recursive: true, force: true })

    const secondSpawn = createSpawn({ appServerMode: 'success', threadId: 'thread-after-restart' })
    const second = createContext(secondSpawn.spawn)
    plugin.apply(second.ctx, { codexPath: executable, env: { CODEX_HOME: userCodexHome } })
    const secondProvider = second.providers.get('codex-subagent')
    if (secondProvider?.start === undefined) throw new Error('provider missing')
    const secondRun = (await secondProvider.start(
      createStartRequest(directory, 'Review after restart.', new AbortController().signal, {
        reviewKey: 'change-a:task-1',
      }),
    )) as {
      result: Promise<{ stopReason: string; threadId?: string; threadReuse?: string }>
      dispose: () => Promise<void>
    }
    const secondResult = await secondRun.result
    expect(secondResult.threadReuse).toBe('created')
    expect(secondResult.threadId).toBe('thread-after-restart')
    expect(
      secondSpawn.appServer?.requests.some((request) => request.method === 'thread/resume'),
    ).toBe(false)
    expect(readdirSync(userCodexHome)).toEqual([])
    await secondRun.dispose()
  })

  it('falls back to a fresh thread when the persisted thread is gone', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const firstSpawn = createSpawn({ appServerMode: 'success', threadId: 'thread-gone' })
    const first = createContext(firstSpawn.spawn)
    plugin.apply(first.ctx, { codexPath: executable })
    const firstProvider = first.providers.get('codex-subagent')
    if (firstProvider?.start === undefined) throw new Error('provider missing')
    const firstRun = (await firstProvider.start(
      createStartRequest(directory, 'Review.', new AbortController().signal, {
        reviewKey: 'change-a:task-1',
      }),
    )) as { result: Promise<{ stopReason: string }>; dispose: () => Promise<void> }
    await firstRun.result
    await firstRun.dispose()

    const secondSpawn = createSpawn({
      appServerMode: 'success',
      threadId: 'thread-fresh',
      resumeError: 'no rollout found for thread id thread-gone',
    })
    const second = createContext(secondSpawn.spawn)
    plugin.apply(second.ctx, { codexPath: executable })
    const secondProvider = second.providers.get('codex-subagent')
    if (secondProvider?.start === undefined) throw new Error('provider missing')
    const secondRun = (await secondProvider.start(
      createStartRequest(directory, 'Review again.', new AbortController().signal, {
        reviewKey: 'change-a:task-1',
      }),
    )) as {
      result: Promise<{ stopReason: string; threadId?: string; threadReuse?: string }>
      dispose: () => Promise<void>
    }
    const secondResult = await secondRun.result
    expect(secondResult.stopReason).toBe('completed')
    expect(secondResult.threadReuse).toBe('created')
    expect(secondResult.threadId).toBe('thread-fresh')
    expect(
      readFileSync(join(directory, '.dsh', 'delegation', 'codex-review-threads.json'), 'utf8'),
    ).toContain('thread-fresh')
    await secondRun.dispose()
  })

  it('passes an effort-only target and keeps the provider default model', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const spawn = createSpawn({ appServerMode: 'success' })
    const { providers, ctx } = createContext(spawn.spawn)
    plugin.apply(ctx, { codexPath: executable, model: 'gpt-6-astra' })
    const provider = providers.get('codex-subagent')
    if (provider?.start === undefined) throw new Error('provider missing')

    const run = (await provider.start(
      createStartRequest(directory, 'Review the change.', new AbortController().signal, {
        reasoningEffort: 'high',
      }),
    )) as { result: Promise<{ stopReason: string }>; dispose: () => Promise<void> }
    await run.result
    const threadStart = spawn.appServer?.requests.find(
      (request) => request.method === 'thread/start',
    )
    expect(threadStart?.params).toMatchObject({
      model: 'gpt-6-astra',
      config: { model_reasoning_effort: 'high' },
    })
    await run.dispose()
  })

  it('rejects an unsupported target option before starting Codex', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const spawn = createSpawn({ appServerMode: 'success' })
    const { providers, ctx } = createContext(spawn.spawn)
    plugin.apply(ctx, { codexPath: executable })
    const provider = providers.get('codex-subagent')
    if (provider?.start === undefined) throw new Error('provider missing')

    await expect(
      provider.start(
        createStartRequest(directory, 'Review.', new AbortController().signal, {
          maxTokens: 4096,
        }),
      ),
    ).rejects.toThrow(/unsupported Codex target option "maxTokens"/u)
    await expect(
      provider.start(
        createStartRequest(directory, 'Review.', new AbortController().signal, {
          reviewKey: '',
        }),
      ),
    ).rejects.toThrow(/target reviewKey must be a non-empty string/u)
    expect(spawn.argv).toEqual([])
  })

  it('reports a protocol mismatch with the Codex version', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const spawn = createSpawn({ appServerMode: 'mismatch' })
    const { providers, ctx } = createContext(spawn.spawn)
    plugin.apply(ctx, { codexPath: executable })
    const provider = providers.get('codex-subagent')
    if (provider?.start === undefined) throw new Error('provider missing')

    await expect(
      provider.start(
        createStartRequest(directory, 'Review the task.', new AbortController().signal),
      ),
    ).rejects.toThrow(/codex: 0\.170\.0[\s\S]*thread-start/u)
  })

  it('reports a non-completed turn with the HTTP status and version', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const spawn = createSpawn({ appServerMode: 'noncompleted' })
    const { providers, ctx } = createContext(spawn.spawn)
    plugin.apply(ctx, { codexPath: executable })
    const provider = providers.get('codex-subagent')
    if (provider?.start === undefined) throw new Error('provider missing')

    const run = (await provider.start(
      createStartRequest(directory, 'Review the task.', new AbortController().signal),
    )) as {
      result: Promise<{ stopReason: string; diagnostic?: string }>
      dispose: () => Promise<void>
    }
    const result = await run.result
    expect(result.stopReason).toBe('error')
    expect(result.diagnostic).toContain('HTTP status: 401')
    expect(result.diagnostic).toContain('codex: 0.170.0')
    expect(result.diagnostic).toMatch(/not authenticated[\s\S]*login[\s\S]*~\/\.codex/u)
    await run.dispose()
  })

  it('stops the app-server and reports aborted on cancellation', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const spawn = createSpawn({ appServerMode: 'stall' })
    const { providers, ctx } = createContext(spawn.spawn)
    plugin.apply(ctx, { codexPath: executable })
    const provider = providers.get('codex-subagent')
    if (provider?.start === undefined) throw new Error('provider missing')

    const controller = new AbortController()
    const started = provider.start(createStartRequest(directory, 'Review.', controller.signal))
    setTimeout(() => controller.abort(), 20)
    await expect(started).rejects.toThrow(/aborted/u)
    expect(spawn.appServer?.terminated()).toBe(true)
  })

  it('treats a timeout signal as cancellation and stops the app-server', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const spawn = createSpawn({ appServerMode: 'stall' })
    const { providers, ctx } = createContext(spawn.spawn)
    plugin.apply(ctx, { codexPath: executable })
    const provider = providers.get('codex-subagent')
    if (provider?.start === undefined) throw new Error('provider missing')

    await expect(
      provider.start(createStartRequest(directory, 'Review.', AbortSignal.timeout(25))),
    ).rejects.toThrow(/aborted/u)
    expect(spawn.appServer?.terminated()).toBe(true)
  })

  it('reports a crashed app-server as a non-completed run', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const spawn = createSpawn({ appServerMode: 'crash' })
    const { providers, ctx } = createContext(spawn.spawn)
    plugin.apply(ctx, { codexPath: executable })
    const provider = providers.get('codex-subagent')
    if (provider?.start === undefined) throw new Error('provider missing')

    const run = (await provider.start(
      createStartRequest(directory, 'Review.', new AbortController().signal),
    )) as {
      result: Promise<{ stopReason: string; diagnostic?: string }>
      dispose: () => Promise<void>
    }
    const result = await run.result
    expect(result.stopReason).toBe('error')
    expect(result.diagnostic).toContain('codex: 0.170.0')
    await run.dispose()
  })
})

describe('codex_subagent_status', () => {
  async function statusTool(
    spawn: (spec: SpawnSpec) => FakeHandle,
    config: Record<string, unknown> = {},
  ): Promise<FakeTool> {
    const plugin = await loadPlugin()
    const { tools, ctx } = createContext(spawn)
    plugin.apply(ctx, config)
    const tool = tools.find((entry) => entry.name === 'codex_subagent_status')
    if (tool === undefined) throw new Error('status tool missing')
    return tool
  }

  it('does not expose a serena status field', async () => {
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const spawn = createSpawn({})
    const tool = await statusTool(spawn.spawn, { codexPath: executable })

    expect(tool.output?.schema?.properties).not.toHaveProperty('serena')
    const report = (await tool.execute(
      {},
      { signal: new AbortController().signal },
    )) as StatusReport
    expect(report).not.toHaveProperty('serena')
  })

  it('reports a config-sourced CLI, bundled version, and login command', async () => {
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const spawn = createSpawn({ versionText: 'codex-cli 0.170.0\n' })
    const tool = await statusTool(spawn.spawn, { codexPath: executable })

    const report = (await tool.execute(
      {},
      { signal: new AbortController().signal },
    )) as StatusReport
    expect(report).toMatchObject({
      found: true,
      path: executable,
      version: '0.170.0',
      source: 'config',
      bundledVersion: '0.170.0',
      codexHome: '~/.codex',
    })
    expect(report.loginCommand).toContain('login')
    expect(report.loginCommand).toContain(executable)
    expect(report.snippet).toContain('- id: dsh-studio-codex-subagent')
    const snippetValue = /codexPath: (.*)$/mu.exec(report.snippet)?.[1]
    expect(snippetValue).toBeDefined()
    if (snippetValue !== undefined) expect(JSON.parse(snippetValue)).toBe(executable)
  })

  it('reports the bundled platform binary when codexPath is omitted', async () => {
    const plugin = await loadPlugin()
    const info = plugin.bundledCodexInfo()
    expect(info.path).toBeDefined()
    const spawn = createSpawn({})
    const tool = await statusTool(spawn.spawn, { env: { PATH: '' } })

    const report = (await tool.execute(
      {},
      { signal: new AbortController().signal },
    )) as StatusReport
    expect(report).toMatchObject({
      found: true,
      path: info.path,
      version: '0.170.0',
      source: 'bundled',
      bundledVersion: '0.170.0',
    })
  })

  it('reports a PATH-sourced CLI when the bundled package is unavailable', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    writeExecutable(directory, process.platform === 'win32' ? 'codex.exe' : 'codex')
    const spawn = createSpawn({})

    const report = await plugin.codexSubagentStatus({
      env: { PATH: directory },
      cwd: directory,
      spawn: spawn.spawn,
      bundled: {},
    })
    expect(report).toMatchObject({ found: true, source: 'PATH' })
    expect(report.path?.startsWith(directory)).toBe(true)
  })

  it('reports a missing CLI with the next actions and a login command', async () => {
    const plugin = await loadPlugin()
    const directory = temporaryDirectory()
    const spawn = createSpawn({})

    const report = await plugin.codexSubagentStatus({
      env: { PATH: '' },
      cwd: directory,
      spawn: spawn.spawn,
      bundled: {},
    })
    expect(report.found).toBe(false)
    expect(report.error).toMatch(/codexPath/u)
    expect(report.error).toMatch(/@openai\/codex/u)
    expect(report.error).toMatch(/codex_subagent_status/u)
    expect(report.loginCommand).toContain('login')
    expect(report.bundledVersion).toBeUndefined()
    expect(report.snippet).toContain('- id: dsh-studio-codex-subagent')
  })

  it('never writes the profile patch or the Codex home', async () => {
    const directory = temporaryDirectory()
    const executable = writeExecutable(directory, 'codex.exe')
    const profile = join(directory, 'cordis.patch.yml')
    writeFileSync(profile, '- id: an-owner-row\n', 'utf8')
    const codexHome = temporaryDirectory()
    const configToml = join(codexHome, 'config.toml')
    const authJson = join(codexHome, 'auth.json')
    writeFileSync(configToml, 'model = "gpt-6-astra"\n', 'utf8')
    writeFileSync(authJson, '{"token":"not-a-real-token"}\n', 'utf8')
    const before = {
      profile: readFileSync(profile),
      config: readFileSync(configToml),
      auth: readFileSync(authJson),
    }
    const spawn = createSpawn({})
    const tool = await statusTool(spawn.spawn, { codexPath: executable })

    await tool.execute({}, { signal: new AbortController().signal })
    expect(readFileSync(profile).equals(before.profile)).toBe(true)
    expect(readFileSync(configToml).equals(before.config)).toBe(true)
    expect(readFileSync(authJson).equals(before.auth)).toBe(true)
  })
})

describe('codex_subagent tool', () => {
  async function subagentTool(config: Record<string, unknown> = {}): Promise<{
    tool: FakeTool
    activations: Record<string, unknown>[]
  }> {
    const plugin = await loadPlugin()
    const spawn = createSpawn({})
    const { tools, activations, ctx } = createContext(spawn.spawn)
    plugin.apply(ctx, config)
    const tool = tools.find((entry) => entry.name === 'codex_subagent')
    if (tool === undefined) throw new Error('codex_subagent tool missing')
    return { tool, activations }
  }

  it('starts a native spawn child on the codex-cli route with the default sentinel', async () => {
    const { tool, activations } = await subagentTool()
    // A parent on another route with its own effort must not leak into the child:
    // the host clears inherited effort when the requested route changes.
    const agent = {
      id: 'session-1',
      options: { provider: 'local-test', model: 'fake', reasoningEffort: 'max' },
      session: {
        requestHeader: () => ({
          config: { provider: 'local-test', model: 'fake', reasoningEffort: 'max' },
        }),
      },
    }
    const signal = new AbortController().signal

    const result = await tool.execute(
      {
        prompt: 'review the change',
        description: 'spec review',
        name: 'codex-review',
        cwd: 'packages/plugin-codex-subagent',
      },
      { signal, agent },
    )
    expect(result).toEqual({ kind: 'activation', name: 'codex-review' })
    expect(activations).toHaveLength(1)
    expect(activations[0]).toMatchObject({
      provider: 'spawn',
      label: 'spec review',
      name: 'codex-review',
      cwd: 'packages/plugin-codex-subagent',
      parent: agent,
      signal,
      delivery: 'parent',
      prompt: [{ type: 'text', text: 'review the change' }],
    })
    expect(activations[0]?.agentOptions).toEqual({
      provider: 'codex-cli',
      model: 'codex-default',
    })
    expect(activations[0]?.agentOptions).not.toHaveProperty('reasoningEffort')
  })

  it('passes the configured row model and effort on the codex-cli route', async () => {
    const { tool, activations } = await subagentTool({
      model: 'gpt-6.2-astra',
      reasoningEffort: 'xhigh',
    })
    const agent = { id: 'session-1' }

    await tool.execute(
      { prompt: 'review the change', description: 'spec review', name: 'codex-review' },
      { signal: new AbortController().signal, agent },
    )
    expect(activations).toHaveLength(1)
    expect(activations[0]).toMatchObject({
      provider: 'spawn',
      label: 'spec review',
      name: 'codex-review',
      parent: agent,
      delivery: 'parent',
      prompt: [{ type: 'text', text: 'review the change' }],
    })
    expect(activations[0]?.agentOptions).toEqual({
      provider: 'codex-cli',
      model: 'gpt-6.2-astra',
      reasoningEffort: 'xhigh',
    })
  })

  it('fails without a calling agent and starts nothing', async () => {
    const { tool, activations } = await subagentTool()

    await expect(
      tool.execute(
        { prompt: 'review the change', description: 'spec review' },
        { signal: new AbortController().signal },
      ),
    ).rejects.toThrow(/calling agent/u)
    expect(activations).toHaveLength(0)
  })

  it('documents the native child, its route, metrics, and the write path', async () => {
    const { tool } = await subagentTool()
    const description = tool.description ?? ''

    expect(description).toMatch(/native local child/u)
    expect(description).toMatch(/`codex-cli`/u)
    expect(description).toMatch(/codex-default/u)
    expect(description).toMatch(/running\/completed\/failed status/u)
    expect(description).toMatch(/active-turn duration/u)
    expect(description).toMatch(/token usage when Codex reports it/u)
    expect(description).toMatch(/openable text transcript/u)
    expect(description).toMatch(/send_message/u)
    expect(description).toMatch(/Stop/u)
    expect(description).toMatch(/shuts the child down/u)
    expect(description).toMatch(/read-only sandbox/u)
    expect(description).toMatch(/codex-subagent-write/u)
    expect(description).toMatch(/isolated worktree/u)
    expect(description).not.toMatch(/external entry/u)
    expect(description).not.toMatch(/no follow-up/iu)
    expect(description).not.toMatch(/patch rule/iu)
  })
})

describe('package provenance and bundled Codex', () => {
  it('declares the upstream MIT base, the bundled Apache-2.0 dependency, and rebase notes', () => {
    const notice = readFileSync(join(packageDir, 'NOTICE'), 'utf8')
    const readme = readFileSync(join(packageDir, 'README.md'), 'utf8')
    const license = readFileSync(join(packageDir, 'LICENSE'), 'utf8')
    expect(notice).toContain('@deepseek-ai/dsh-subagent-codex')
    expect(notice).toContain('0.2.1-rc.3')
    expect(notice).toContain('@openai/codex')
    expect(notice).toContain('Apache-2.0')
    expect(license).toContain('MIT License')
    expect(readme).toContain('Rebase procedure')
    expect(readme).toContain('codex_subagent_status')
    expect(readme).toContain('codexPath')
    expect(readme).toContain('bundled')
  })

  it('pins the bundled package and commits no binary or sign-in automation', () => {
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >
    const dependencies = manifest.dependencies as Record<string, string>
    expect(dependencies['@openai/codex']).toBe('0.170.0')
    expect(
      (manifest.peerDependencies as Record<string, string>)['@deepseek-ai/dsh-subagent-codex'],
    ).toBeUndefined()
    expect(dependencies['@deepseek-ai/dsh-tool-subagent']).toBeUndefined()

    const source = readFileSync(join(packageDir, 'lib', 'index.js'), 'utf8')
    expect(source).toContain('BUNDLED_CODEX_PACKAGE')
    expect(source).toContain('@openai/codex')
    expect(source).toContain('bundledCodexInfo')
    expect(source).not.toContain('mcp_servers.serena')
    expect(source).toContain('codex_subagent_status')
    expect(source).toContain('codex_subagent')
    expect(source).toContain('codex-subagent-write')
    expect(source).not.toContain('process.execPath')
    expect(source).not.toContain('CODEX_PACKAGE_BIN')
    expect(source).not.toContain('" login"')

    const files = readdirSync(packageDir, { recursive: true }) as string[]
    expect(files.filter((file) => /\.(exe|node|dll|tar|gz|zip)$/u.test(file))).toEqual([])
  })

  it('ships no install-time script and metadata assets', () => {
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >
    const scripts = (manifest.scripts ?? {}) as Record<string, string>
    for (const name of ['preinstall', 'install', 'postinstall', 'prepare']) {
      expect(scripts[name]).toBeUndefined()
    }
    const locale = JSON.parse(readFileSync(join(packageDir, 'locale', 'en.json'), 'utf8')) as {
      meta?: { title?: string; description?: string }
    }
    expect(locale.meta?.title).toBeTruthy()
    expect(locale.meta?.description).toMatch(/codex/iu)
    expect(locale.meta?.description).toMatch(/native local child/iu)
    expect(locale.meta?.description).toMatch(/codex-cli/u)
    expect(locale.meta?.description).toMatch(/text transcript/u)
    expect(locale.meta?.description).toMatch(/no row model/iu)
    expect(locale.meta?.description).toMatch(/codex-default/u)
    expect(locale.meta?.description).toMatch(/user's Codex configuration/u)
    expect(locale.meta?.description).toMatch(/read-only Codex sandbox/u)
    expect(locale.meta?.description).toMatch(/codex-subagent-write/u)
    expect(locale.meta?.description).toMatch(/isolated worktree/u)
    expect(statSync(join(packageDir, 'icon.svg')).size).toBeGreaterThan(100)
  })
})
