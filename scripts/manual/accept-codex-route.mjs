#!/usr/bin/env node
/**
 * Manual host acceptance for the hidden exact `codex-cli` route (task 1.2/5.3).
 *
 * The acceptance boots the real installed DSH CLI on a throwaway `DSH_HOME`,
 * installs the built `@dsh-studio/plugin-codex-subagent` package plus the
 * scripted parent adapter in `scripts/manual/fixtures/codex-route-provider`,
 * and runs `dsh --profile probe --json` from a temp workspace:
 *
 * - Phase A starts one `codex_subagent` child with a codeword prompt and
 *   records the complete child evidence plus the parent settlement notice.
 * - Phase B cold-resumes the same parent Session in a second CLI process and
 *   sends the child one `send_message`, proving the same child Session and
 *   Codex thread continue with a `resume` request header.
 * - Phase C starts a fresh stop scenario whose long-running child turn is
 *   interrupted through the fixture's `interruptByUser` call; the harness
 *   snapshots and polls the Codex app-server PIDs to prove Stop hit a live
 *   process and none survived.
 *
 * The decisive evidence is the child Session's `assistant/message` source
 * (`provider: "codex-cli"`, `model: "codex-default"`) plus the parent's native
 * `subagent-settled` notice. Catalog rows and request headers are recorded but
 * never treated as proof on their own. The fixture logs the subagent lifecycle
 * (`local`, `stopReason`, duration) and the interrupt receipt.
 *
 * Requirements: the real DSH CLI (`DSH_CLI`, PATH, or the installed Desktop
 * CLI), the built plugin package, the owner's Codex login, and network/pnpm
 * access for the profile install. Not part of `pnpm test` or CI.
 *
 * Run: `node scripts/manual/accept-codex-route.mjs`
 * Env: `DSH_CLI` overrides the CLI command (quote a path with spaces);
 *      `DSH_ACCEPT_LOG` overrides the observer log path.
 */
import { spawn, spawnSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const pluginDir = join(repoRoot, 'packages', 'plugin-codex-subagent')
const fixtureDir = join(repoRoot, 'scripts', 'manual', 'fixtures', 'codex-route-provider')
const PROFILE = 'probe'
const DEFAULT_ROUTE = { provider: 'codex-cli', model: 'codex-default' }
const CODEWORD = 'ORCHID-7'
/** Follow-up text that cannot be confused with the baseline task prompt. */
const FOLLOW_UP =
  'FOLLOW-UP: repeat the ORCHID-7 codeword from your previous task and nothing else.'
const STOPPED_WORDING = 'was stopped before it finished'
const PID_WAIT_MS = 20_000
const PROFILE_PATCH = [
  '- id: agent-default-model',
  '  config:',
  '    provider: local-test',
  '    model: fake',
  '    reasoningEffort: max',
  '- insert:',
  '    - id: local-test-provider',
  '      name: dsh-accept-codex-route-provider',
  '',
].join('\n')

const checks = []
const report = {
  result: 'FAIL',
  dshVersion: null,
  dshCli: null,
  runRoot: null,
  home: null,
  workspace: null,
  childWorkspace: null,
  parentSessionId: null,
  childSessionId: null,
  parentSessionFile: null,
  childSessionFile: null,
  catalogRow: null,
  descriptor: null,
  requestHeader: null,
  assistantMessage: null,
  parentSettlement: null,
  turnEnd: null,
  subagentLifecycle: null,
  threadStore: null,
  codexRollout: null,
  headless: null,
  resume: null,
  stop: null,
  checks,
}

function check(name, pass, detail) {
  const entry = { name, pass: Boolean(pass) }
  if (detail !== undefined) entry.detail = detail
  checks.push(entry)
  return entry.pass
}

function fail(name, error) {
  check(name, false, error instanceof Error ? error.message : String(error))
}

function quote(arg) {
  return `"${arg.replaceAll('"', '\\"')}"`
}

function commandLine(base, args) {
  const baseCommand = base.includes(' ') && !base.startsWith('"') ? quote(base) : base
  return [baseCommand, ...args.map(quote)].join(' ')
}

/** Run one CLI command through the shell so the Windows `.cmd` shim works. */
function run(base, args, options = {}) {
  const command = commandLine(base, args)
  const result = spawnSync(command, {
    shell: true,
    cwd: options.cwd ?? repoRoot,
    env: options.env ?? process.env,
    encoding: 'utf8',
    timeout: options.timeout ?? 600_000,
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.error !== undefined) throw result.error
  return {
    command,
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

/**
 * Run one CLI command while streaming its output and sampling a poll callback.
 * The stop phase uses the samples to see the child app-server appear and go.
 */
function runStreaming(base, args, options = {}) {
  const command = commandLine(base, args)
  return new Promise((resolveStream) => {
    const child = spawn(command, {
      shell: true,
      cwd: options.cwd ?? repoRoot,
      env: options.env ?? process.env,
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let pollError
    const samples = []
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })
    const sample = () => {
      const at = Date.now()
      try {
        samples.push({ at, pids: [...options.poll()] })
      } catch (error) {
        pollError = error instanceof Error ? error.message : String(error)
      }
    }
    if (options.poll !== undefined) sample()
    const pollTimer =
      options.poll === undefined ? undefined : setInterval(sample, options.pollMs ?? 1_000)
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, options.timeout ?? 600_000)
    child.on('error', (error) => {
      stderr += `${String(error)}\n`
    })
    child.on('close', (status) => {
      clearTimeout(timer)
      if (pollTimer !== undefined) clearInterval(pollTimer)
      if (options.poll !== undefined) sample()
      resolveStream({ command, status, stdout, stderr, timedOut, samples, pollError })
    })
  })
}

function tail(text, lines = 12) {
  return text.trim().split('\n').slice(-lines).join('\n')
}

function failure(command, result) {
  return new Error(
    `${command} exited ${String(result.status)}\n${tail(result.stdout)}\n${tail(result.stderr)}`.trim(),
  )
}

/** Decode a `--json` NDJSON stream; non-JSON diagnostics are ignored. */
function jsonEvents(text) {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      try {
        return [JSON.parse(line)]
      } catch {
        return []
      }
    })
}

/** Locate the real installed CLI without hard-coding a machine path. */
function resolveDshCli() {
  const configured = process.env.DSH_CLI?.trim()
  if (configured !== undefined && configured !== '') return configured
  const where = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['dsh'], {
    encoding: 'utf8',
  })
  const onPath = where.status === 0 ? where.stdout.split(/\r?\n/).find(Boolean) : undefined
  if (onPath !== undefined) return onPath
  if (process.platform === 'win32' && process.env.LOCALAPPDATA !== undefined) {
    const installed = join(
      process.env.LOCALAPPDATA,
      'Programs',
      'DeepSeek Harness',
      'resources',
      'runtime',
      'cli',
      'bin',
      'dsh.cmd',
    )
    if (existsSync(installed)) return installed
  }
  throw new Error(
    'DSH CLI not found: set DSH_CLI to the installed dsh command (quote a path with spaces)',
  )
}

function fileSpec(path) {
  return `file:${path.replaceAll('\\', '/')}`
}

/**
 * Snapshot the live Codex app-server PIDs. The app-server is the only Codex
 * process this acceptance starts of its own, and the command line keeps
 * unrelated Codex CLI processes out.
 * shortcut: matches `codex` processes whose command line says `app-server`;
 * upgrade if Codex renames the subcommand or runs it through another image.
 */
function appServerPids() {
  if (process.platform === 'win32') {
    const command =
      "Get-CimInstance Win32_Process -Filter \"Name='codex.exe'\" | Where-Object { $_.CommandLine -match 'app-server' } | ForEach-Object { $_.ProcessId }"
    const result = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { encoding: 'utf8', timeout: 30_000 },
    )
    if (result.error !== undefined) throw result.error
    if (result.status !== 0)
      throw new Error(`app-server PID snapshot failed: ${tail(result.stderr)}`)
    return new Set(
      result.stdout.split(/\s+/u).filter(Boolean).map(Number).filter(Number.isSafeInteger),
    )
  }
  const result = spawnSync('ps', ['-Ao', 'pid=,command='], { encoding: 'utf8', timeout: 30_000 })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) throw new Error(`app-server PID snapshot failed: ${tail(result.stderr)}`)
  return new Set(
    result.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.includes('codex') && line.includes('app-server'))
      .map((line) => Number.parseInt(line, 10))
      .filter(Number.isSafeInteger),
  )
}

/** Wait until every named app-server PID is gone, or the timeout expires. */
async function waitForPidsGone(pids, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let survivors = [...pids]
  while (survivors.length > 0 && Date.now() < deadline) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500))
    const live = appServerPids()
    survivors = survivors.filter((pid) => live.has(pid))
  }
  return survivors
}

/**
 * Decode a session log. DSH appends one zstd frame per write, and Node's
 * one-shot decoder stops after the first frame, so split on the frame magic.
 * shortcut: assumes frame magic does not occur inside compressed data; a false
 * split fails its decompression and is merged back.
 */
function decodeZstdFrames(buffer) {
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  const starts = []
  for (let found = buffer.indexOf(magic); found !== -1; found = buffer.indexOf(magic, found + 1)) {
    starts.push(found)
  }
  if (starts[0] !== 0) throw new Error('session log does not start with a zstd frame')
  starts.push(buffer.length)
  let text = ''
  let frame = 0
  while (frame < starts.length - 1) {
    let decoded = false
    for (let end = frame + 1; end < starts.length; end += 1) {
      try {
        text += zstdDecompressSync(buffer.subarray(starts[frame], starts[end])).toString('utf8')
        frame = end
        decoded = true
        break
      } catch {}
    }
    if (!decoded) throw new Error(`unreadable zstd frame at offset ${starts[frame]}`)
  }
  return text
}

function readSessionFile(path) {
  const records = decodeZstdFrames(readFileSync(path))
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line))
  const header = records[0]
  if (header.type !== 'session') throw new Error(`${path} does not start with a session header`)
  return { path, header, records: records.slice(1) }
}

function readSessions(home) {
  const root = join(home, 'sessions')
  const found = []
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name === 'session.v4.jsonl.zstd') found.push(path)
    }
  }
  if (existsSync(root)) walk(root)
  return found.map(readSessionFile)
}

/** Read one text file's first line without loading a large rollout. */
function readFirstLine(path) {
  const descriptor = openSync(path, 'r')
  try {
    let text = ''
    let position = 0
    const buffer = Buffer.alloc(64 * 1024)
    while (!text.includes('\n') && position < 4 * 1024 * 1024) {
      const read = readSync(descriptor, buffer, 0, buffer.length, position)
      if (read === 0) break
      text += buffer.toString('utf8', 0, read)
      position += read
    }
    return text.split('\n')[0]
  } finally {
    closeSync(descriptor)
  }
}

/**
 * Find the Codex rollout for one persistent thread and return the cwd its
 * app-server recorded, the direct proof that thread/start received it.
 * shortcut: assumes Codex keeps persistent rollouts under ~/.codex/sessions
 * with the thread id in the file name; upgrade if that layout changes.
 */
function codexRollout(threadId) {
  const root = join(homedir(), '.codex', 'sessions')
  if (!existsSync(root)) return undefined
  let found
  const walk = (directory) => {
    if (found !== undefined) return
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name.startsWith('rollout-') && entry.name.endsWith(`${threadId}.jsonl`)) {
        found = path
        return
      }
    }
  }
  walk(root)
  if (found === undefined) return undefined
  const header = JSON.parse(readFirstLine(found))
  return { path: found, cwd: header?.payload?.cwd }
}

/** Task-bearing user messages in one rollout, in order, without injected context. */
function codexRolloutTaskMessages(path) {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      const record = JSON.parse(line)
      if (
        record?.type !== 'response_item' ||
        record?.payload?.type !== 'message' ||
        record?.payload?.role !== 'user'
      ) {
        return []
      }
      const text = (record.payload.content ?? [])
        .filter((block) => block?.type === 'input_text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('')
      return text.startsWith('<environment_context') ? [] : [text]
    })
}

function payload(records, type) {
  return records.find((record) => record.type === type)?.data
}

function payloads(records, type) {
  return records.filter((record) => record.type === type).map((record) => record.data)
}

function readJsonLines(path) {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line))
}

function messageText(message) {
  return (message?.content ?? [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')
}

/** All parent settlement notices attributed to one child. */
function childSettlements(parent, childId) {
  return payloads(parent.records, 'user/message').filter(
    (message) =>
      message?.source?.kind === 'subagent-settled' && message?.source?.senderSessionId === childId,
  )
}

/** The parent settlement check shared by the baseline and resume phases. */
function checkSettlement(phase, settlement, childId, stopReason, text) {
  check(
    `${phase}: settlement source is a subagent-settled notice`,
    settlement?.source?.kind === 'subagent-settled' && settlement?.source?.form === 'notice',
    `${String(settlement?.source?.kind)}/${String(settlement?.source?.form)}`,
  )
  check(
    `${phase}: settlement records stopReason ${stopReason}`,
    settlement?.source?.stopReason === stopReason,
    settlement?.source?.stopReason,
  )
  check(
    `${phase}: settlement sender is the child Session`,
    settlement?.source?.senderSessionId === childId,
    settlement?.source?.senderSessionId,
  )
  check(
    `${phase}: settlement notice carries the codeword`,
    text.includes(CODEWORD),
    text.slice(0, 2000),
  )
}

async function main() {
  const cli = resolveDshCli()
  report.dshCli = cli
  const version = run(cli, ['--version'])
  if (version.status !== 0) throw failure(version.command, version)
  report.dshVersion = version.stdout.trim()

  const runRoot = mkdtempSync(join(tmpdir(), 'dsh-codex-route-'))
  report.runRoot = runRoot
  const home = join(runRoot, 'home')
  const workspace = join(runRoot, 'workspace')
  const childWorkspace = join(runRoot, 'child-workspace')
  const eventsLog = process.env.DSH_ACCEPT_LOG ?? join(runRoot, 'events.jsonl')
  report.home = home
  report.workspace = workspace
  report.childWorkspace = childWorkspace
  mkdirSync(home, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  mkdirSync(childWorkspace, { recursive: true })
  writeFileSync(
    join(workspace, 'fake-task.md'),
    '# Fake acceptance task\n\nProve the hidden codex-cli route.\n',
  )

  const env = {
    ...process.env,
    DSH_HOME: home,
    DSH_TELEMETRY_DISABLED: '1',
    DSH_TELEMETRY_MODE: 'OFF',
    DSH_ACCEPT_LOG: eventsLog,
    DSH_ACCEPT_CHILD_CWD: childWorkspace,
  }
  for (const key of ['DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_SESSION_ID', 'DSH_WEB_URL']) {
    delete env[key]
  }

  const init = run(
    cli,
    ['--profile', PROFILE, '--from-default-profile', 'headless', '--dump-config'],
    {
      env,
    },
  )
  if (init.status !== 0) throw failure(init.command, init)
  check('headless template profile composed', init.stdout.includes('headless-runner'))

  const pluginInstall = run(cli, ['plugin', '--profile', PROFILE, 'add', fileSpec(pluginDir)], {
    env,
  })
  if (pluginInstall.status !== 0) throw failure(pluginInstall.command, pluginInstall)
  check('built local plugin installed', existsSync(join(home, 'profiles', PROFILE, 'package.json')))

  const fixtureInstall = run(cli, ['plugin', '--profile', PROFILE, 'add', fileSpec(fixtureDir)], {
    env,
  })
  if (fixtureInstall.status !== 0) throw failure(fixtureInstall.command, fixtureInstall)
  writeFileSync(join(home, 'profiles', PROFILE, 'cordis.patch.yml'), PROFILE_PATCH)

  // Phase A: one baseline child carrying the codeword.
  const baselineStartedAt = Date.now()
  const baseline = run(cli, ['--profile', PROFILE, '--json', 'Run the fake acceptance task.'], {
    env,
    cwd: workspace,
  })
  report.headless = {
    command: baseline.command,
    exitCode: baseline.status,
    durationMs: Date.now() - baselineStartedAt,
    stderrTail: tail(baseline.stderr),
  }
  check('baseline run exits 0', baseline.status === 0, `exit ${String(baseline.status)}`)

  const events = jsonEvents(baseline.stdout)
  const parentSessionId = events.find((event) => event.type === 'session')?.sessionId
  report.parentSessionId = parentSessionId ?? null
  if (parentSessionId === undefined) {
    throw new Error(`the --json stream carried no parent session id\n${tail(baseline.stdout)}`)
  }
  const final = events.find((event) => event.type === 'final')
  check(
    'baseline parent final turn completed',
    final?.reason?.kind === 'completed',
    final?.reason?.kind,
  )
  const toolCalls = events.filter(
    (event) => event.type === 'tool_call' && event.tool === 'codex_subagent',
  )
  check('parent emitted exactly one codex_subagent call', toolCalls.length === 1, toolCalls.length)
  const toolResult = events.find(
    (event) => event.type === 'tool_result' && event.callId === toolCalls[0]?.callId,
  )
  check(
    'codex_subagent call returned the child name',
    toolResult?.status === 'completed',
    toolResult?.result,
  )

  const sessions = readSessions(home)
  const parent = sessions.find((session) => session.header.id === parentSessionId)
  if (parent === undefined) throw new Error('the parent Session log was not found')
  report.parentSessionFile = parent.path
  const parentAssistant = payloads(parent.records, 'assistant/message')[0]
  check(
    'scripted parent adapter drove the run',
    parentAssistant?.message?.source?.provider === 'local-test',
    parentAssistant?.message?.source?.provider,
  )
  const parentRequestHeader = payload(parent.records, 'request/header')?.header
  check(
    'parent ran with an explicit supported reasoning effort',
    parentRequestHeader?.config?.reasoningEffort === 'max',
    parentRequestHeader?.config?.reasoningEffort,
  )

  const catalogRows = payloads(parent.records, 'subagent/catalog')
  const catalog = catalogRows[0]
  report.catalogRow = catalog ?? null
  check(
    'parent recorded exactly one subagent/catalog row',
    catalogRows.length === 1,
    catalogRows.length,
  )
  check(
    'catalog row is a continuable child',
    catalog?.mode === 'continuable' && typeof catalog?.childId === 'string',
    catalog?.mode,
  )
  const childId = catalog?.childId
  report.childSessionId = childId ?? null
  if (childId === undefined) throw new Error('the catalog row carried no child Session id')

  const child = sessions.find((session) => session.header.id === childId)
  if (child === undefined) throw new Error(`the child Session ${childId} was not found`)
  report.childSessionFile = child.path
  check(
    'child Session header links to the parent',
    child.header.parentSession === parentSessionId && child.header.origin === 'subagent',
    `${String(child.header.parentSession)} / ${String(child.header.origin)}`,
  )

  const descriptor = payload(child.records, 'subagent/descriptor')
  report.descriptor = descriptor ?? null
  check('descriptor is continuable', descriptor?.mode === 'continuable', descriptor?.mode)
  check(
    'descriptor carries the exact hidden route',
    descriptor?.agentProvider === DEFAULT_ROUTE.provider &&
      descriptor?.agentModel === DEFAULT_ROUTE.model,
    `${String(descriptor?.agentProvider)}/${String(descriptor?.agentModel)}`,
  )

  const requestHeader = payload(child.records, 'request/header')?.header
  report.requestHeader = requestHeader?.config ?? null
  check(
    'child request header carries the exact hidden route',
    requestHeader?.config?.provider === DEFAULT_ROUTE.provider &&
      requestHeader?.config?.model === DEFAULT_ROUTE.model,
    `${String(requestHeader?.config?.provider)}/${String(requestHeader?.config?.model)}`,
  )

  const assistants = payloads(child.records, 'assistant/message')
  const assistant = assistants.find(
    (event) => event.message?.source?.provider === DEFAULT_ROUTE.provider,
  )
  const assistantText = messageText(assistant?.message)
  report.assistantMessage = assistant
    ? {
        id: assistant.message.id,
        source: assistant.message.source,
        text: assistantText.slice(0, 2000),
        textTruncated: assistantText.length > 2000,
        usage: assistant.usage ?? null,
      }
    : null
  check(
    'child assistant/message source is codex-cli/codex-default',
    assistant?.message?.source?.provider === DEFAULT_ROUTE.provider &&
      assistant?.message?.source?.model === DEFAULT_ROUTE.model,
    `${String(assistant?.message?.source?.provider)}/${String(assistant?.message?.source?.model)}`,
  )
  check('child assistant/message has text', assistantText.length > 0, assistantText.length)
  check(
    'child answer is the codeword',
    assistantText.includes(CODEWORD),
    assistantText.slice(0, 2000),
  )

  const settlements = childSettlements(parent, childId)
  const settlement = settlements.at(-1)
  const settlementText = messageText(settlement)
  report.parentSettlement =
    settlement === undefined
      ? null
      : { source: settlement.source ?? null, text: settlementText.slice(0, 2000) }
  check('parent received one child settlement notice', settlements.length === 1, settlements.length)
  checkSettlement('baseline', settlement, childId, 'completed', settlementText)

  const turnEnd = payload(child.records, 'turn/end')
  report.turnEnd = turnEnd ?? null
  check('child turn/end completed', turnEnd?.reason?.kind === 'completed', turnEnd?.reason?.kind)

  const baselineObserver = readJsonLines(eventsLog)
  const start = baselineObserver.find(
    (entry) => entry.type === 'subagent/start' && entry.id === childId,
  )
  const end = baselineObserver.find(
    (entry) =>
      entry.type === 'subagent/end' && entry.id === childId && entry.runId === start?.runId,
  )
  report.subagentLifecycle = { start: start ?? null, end: end ?? null }
  check(
    'subagent/start local true for the child',
    start?.local === true && start?.provider === 'spawn' && start?.id === childId,
    `${String(start?.local)}/${String(start?.provider)}`,
  )
  check(
    'subagent/end stopReason completed',
    end?.stopReason === 'completed' && end?.runId === start?.runId && end?.id === childId,
    end?.stopReason,
  )
  check(
    'subagent duration recorded',
    typeof end?.durationMs === 'number' && end.durationMs > 0,
    end?.durationMs,
  )

  const threadFile = join(childWorkspace, '.dsh', 'delegation', 'codex-visible-threads.json')
  const readThread = () => {
    const threadStore = existsSync(threadFile) ? JSON.parse(readFileSync(threadFile, 'utf8')) : null
    return threadStore?.threads?.find((entry) => entry.sessionId === childId)
  }
  const thread = readThread()
  report.threadStore = thread ?? null
  check(
    'thread store lives under the child workspace, not the parent workspace',
    existsSync(threadFile) &&
      !existsSync(join(workspace, '.dsh', 'delegation', 'codex-visible-threads.json')),
    threadFile,
  )
  check(
    'thread store records the child Codex thread',
    typeof thread?.threadId === 'string',
    thread?.threadId,
  )
  check(
    'thread ran read-only in the child workspace',
    thread?.sandbox === 'read-only' && thread?.cwd === childWorkspace,
    `${String(thread?.sandbox)} ${String(thread?.cwd)}`,
  )
  check('thread sentinel omitted the Codex model', thread?.model === null, thread?.model)
  check('thread store records no inherited parent effort', thread?.effort === null, thread?.effort)

  const rollout = typeof thread?.threadId === 'string' ? codexRollout(thread.threadId) : undefined
  report.codexRollout = rollout === undefined ? null : { path: rollout.path, cwd: rollout.cwd }
  check(
    'Codex thread/start received the child workspace',
    typeof rollout?.cwd === 'string' && resolve(rollout.cwd) === resolve(childWorkspace),
    rollout?.cwd,
  )

  // Phase B: cold-resume the same parent Session and ask the child for the codeword.
  const resumeEnv = {
    ...env,
    DSH_ACCEPT_SCENARIO: 'resume',
    DSH_ACCEPT_CHILD_ID: childId,
    DSH_ACCEPT_FOLLOW_UP: FOLLOW_UP,
  }
  const resumeStartedAt = Date.now()
  const resumed = run(
    cli,
    [
      '--profile',
      PROFILE,
      '--json',
      '--session-id',
      parentSessionId,
      'Ask the child to repeat the codeword.',
    ],
    { env: resumeEnv, cwd: workspace },
  )
  report.resume = {
    command: resumed.command,
    exitCode: resumed.status,
    durationMs: Date.now() - resumeStartedAt,
    stderrTail: tail(resumed.stderr),
    followUp: FOLLOW_UP,
  }
  check('cold resume run exits 0', resumed.status === 0, `exit ${String(resumed.status)}`)

  const resumeEvents = jsonEvents(resumed.stdout)
  const resumedSession = resumeEvents.find((event) => event.type === 'session')
  check(
    'cold resume adopted the same parent Session',
    resumedSession?.sessionId === parentSessionId,
    `${String(resumedSession?.sessionId)}/${parentSessionId}`,
  )
  const resumeFinal = resumeEvents.find((event) => event.type === 'final')
  check(
    'resumed parent final turn completed',
    resumeFinal?.reason?.kind === 'completed',
    resumeFinal?.reason?.kind,
  )
  const sendCalls = resumeEvents.filter(
    (event) => event.type === 'tool_call' && event.tool === 'send_message',
  )
  check(
    'resumed parent emitted exactly one send_message call',
    sendCalls.length === 1,
    sendCalls.length,
  )
  const sendResult = resumeEvents.find(
    (event) => event.type === 'tool_result' && event.callId === sendCalls[0]?.callId,
  )
  check('send_message call completed', sendResult?.status === 'completed', sendResult?.result)

  const resumedSessions = readSessions(home)
  const resumedParent = resumedSessions.find((session) => session.header.id === parentSessionId)
  const resumedChild = resumedSessions.find((session) => session.header.id === childId)
  if (resumedParent === undefined) throw new Error('the resumed parent Session log was not found')
  if (resumedChild === undefined) throw new Error('the resumed child Session log was not found')
  const resumedCatalog = payloads(resumedParent.records, 'subagent/catalog')
  check(
    'cold resume kept the child Session id in the parent catalog',
    resumedCatalog.length === 1 && resumedCatalog[0]?.childId === childId,
    resumedCatalog.map((entry) => entry?.childId),
  )

  const resumeSettlements = childSettlements(resumedParent, childId)
  const resumeSettlement = resumeSettlements.at(-1)
  const resumeSettlementText = messageText(resumeSettlement)
  report.resume.settlement =
    resumeSettlement === undefined
      ? null
      : { source: resumeSettlement.source ?? null, text: resumeSettlementText.slice(0, 2000) }
  check(
    'resumed parent received the child settlement',
    resumeSettlements.length === 2,
    resumeSettlements.length,
  )
  checkSettlement('resume', resumeSettlement, childId, 'completed', resumeSettlementText)

  const childHeaders = payloads(resumedChild.records, 'request/header')
  const latestChildHeader = childHeaders.at(-1)
  report.resume.latestChildHeader = latestChildHeader ?? null
  check(
    'latest child request/header reason is resume',
    latestChildHeader?.reason === 'resume',
    latestChildHeader?.reason,
  )
  check(
    'resumed child request header carries the exact hidden route',
    latestChildHeader?.header?.config?.provider === DEFAULT_ROUTE.provider &&
      latestChildHeader?.header?.config?.model === DEFAULT_ROUTE.model,
    `${String(latestChildHeader?.header?.config?.provider)}/${String(latestChildHeader?.header?.config?.model)}`,
  )
  const childTurnEnds = payloads(resumedChild.records, 'turn/end')
  const lastChildTurnEnd = childTurnEnds.at(-1)
  report.resume.childTurnEnds = childTurnEnds
  check('child completed a second turn', childTurnEnds.length === 2, childTurnEnds.length)
  check(
    'child last turn/end completed',
    lastChildTurnEnd?.reason?.kind === 'completed',
    lastChildTurnEnd?.reason?.kind,
  )

  const resumedThread = readThread()
  report.resume.threadStore = resumedThread ?? null
  check(
    'thread store entry kept the same threadId',
    resumedThread?.threadId === thread?.threadId,
    `${String(resumedThread?.threadId)}/${String(thread?.threadId)}`,
  )
  check(
    'thread store entry kept the same timestamp',
    resumedThread?.timestamp === thread?.timestamp,
    `${String(resumedThread?.timestamp)}/${String(thread?.timestamp)}`,
  )

  const resumeRollout =
    typeof thread?.threadId === 'string' ? codexRollout(thread.threadId) : undefined
  const rolloutTasks =
    resumeRollout === undefined ? [] : codexRolloutTaskMessages(resumeRollout.path)
  report.resume.codexRolloutPath = resumeRollout?.path ?? null
  report.resume.rolloutTaskMessages = rolloutTasks
  check(
    'Codex rollout recorded the baseline task first',
    rolloutTasks[0]?.startsWith('Reply with exactly the token') === true,
    rolloutTasks[0],
  )
  check(
    'Codex rollout second task user message is the agent follow-up, not the baseline prompt',
    rolloutTasks.length === 2 && rolloutTasks[1] === FOLLOW_UP,
    `${String(rolloutTasks.length)} task messages; second: ${String(rolloutTasks[1])}`,
  )

  const resumeObserver = readJsonLines(eventsLog)
  const resumeStarts = resumeObserver.filter(
    (entry) => entry.type === 'subagent/start' && entry.id === childId,
  )
  const resumeEnds = resumeObserver.filter(
    (entry) => entry.type === 'subagent/end' && entry.id === childId,
  )
  const secondStart = resumeStarts[1]
  const secondEnd = resumeEnds.find((entry) => entry.runId === secondStart?.runId)
  report.resume.lifecycle = {
    starts: resumeStarts.length,
    ends: resumeEnds.length,
    secondEnd: secondEnd ?? null,
  }
  check(
    'cold resume published a second subagent/start',
    resumeStarts.length === 2 && secondStart?.runId !== resumeStarts[0]?.runId,
    `${resumeStarts.length} starts`,
  )
  check(
    'cold resume published a second subagent/end completed',
    resumeEnds.length === 2 && secondEnd?.stopReason === 'completed',
    `${resumeEnds.length} ends, ${String(secondEnd?.stopReason)}`,
  )

  // Phase C: a fresh stop scenario; Stop must interrupt a live app-server.
  let baselinePids = new Set()
  let pidSnapshotError
  try {
    baselinePids = appServerPids()
  } catch (error) {
    pidSnapshotError = error instanceof Error ? error.message : String(error)
  }
  const stopStartedAt = Date.now()
  const stopped = await runStreaming(
    cli,
    ['--profile', PROFILE, '--json', 'Run the stop acceptance task.'],
    {
      env: { ...env, DSH_ACCEPT_SCENARIO: 'stop' },
      cwd: workspace,
      poll: appServerPids,
      pollMs: 1_000,
    },
  )
  report.stop = {
    command: stopped.command,
    exitCode: stopped.status,
    durationMs: Date.now() - stopStartedAt,
    stderrTail: tail(stopped.stderr),
    timedOut: stopped.timedOut,
    pollError: stopped.pollError ?? null,
    baselinePids: [...baselinePids],
    samples: stopped.samples,
  }
  check('stop run exits 0', stopped.status === 0, `exit ${String(stopped.status)}`)

  const stopEvents = jsonEvents(stopped.stdout)
  const stopParentSessionId = stopEvents.find((event) => event.type === 'session')?.sessionId
  const stopFinal = stopEvents.find((event) => event.type === 'final')
  check(
    'stop parent final turn completed',
    stopFinal?.reason?.kind === 'completed',
    stopFinal?.reason?.kind,
  )
  if (stopParentSessionId === undefined) {
    throw new Error(`the stop --json stream carried no parent session id\n${tail(stopped.stdout)}`)
  }

  const stopSessions = readSessions(home)
  const stopParent = stopSessions.find((session) => session.header.id === stopParentSessionId)
  if (stopParent === undefined) throw new Error('the stop parent Session log was not found')
  const stopCatalogRows = payloads(stopParent.records, 'subagent/catalog')
  const stopCatalog = stopCatalogRows[0]
  check(
    'stop parent recorded exactly one subagent/catalog row',
    stopCatalogRows.length === 1,
    stopCatalogRows.length,
  )
  const stopChildId = stopCatalog?.childId
  report.stop.parentSessionId = stopParentSessionId
  report.stop.childSessionId = stopChildId ?? null
  if (typeof stopChildId !== 'string') throw new Error('the stop catalog row carried no child id')

  const stopChild = stopSessions.find((session) => session.header.id === stopChildId)
  if (stopChild === undefined)
    throw new Error(`the stop child Session ${stopChildId} was not found`)
  const stopTurnEnds = payloads(stopChild.records, 'turn/end')
  const stopTurnEnd = stopTurnEnds.at(-1)
  report.stop.turnEnds = stopTurnEnds
  check(
    'stop child turn/end reason is aborted with reason.user',
    stopTurnEnd?.reason?.kind === 'aborted' && stopTurnEnd?.reason?.reason?.kind === 'user',
    stopTurnEnd?.reason,
  )

  const stopSettlements = childSettlements(stopParent, stopChildId)
  const stopSettlement = stopSettlements.at(-1)
  const stopSettlementText = messageText(stopSettlement)
  report.stop.settlement =
    stopSettlement === undefined
      ? null
      : { source: stopSettlement.source ?? null, text: stopSettlementText.slice(0, 2000) }
  check(
    'stop parent received one child settlement notice',
    stopSettlements.length === 1,
    stopSettlements.length,
  )
  check(
    'stop settlement records stopReason aborted',
    stopSettlement?.source?.stopReason === 'aborted',
    stopSettlement?.source?.stopReason,
  )
  check(
    'stop settlement wording says the child was stopped before it finished',
    stopSettlementText.includes(STOPPED_WORDING),
    stopSettlementText.slice(0, 2000),
  )

  const stopObserver = readJsonLines(eventsLog)
  const stopStart = stopObserver.find(
    (entry) => entry.type === 'subagent/start' && entry.id === stopChildId,
  )
  const stopEnd = stopObserver.find(
    (entry) =>
      entry.type === 'subagent/end' && entry.id === stopChildId && entry.runId === stopStart?.runId,
  )
  const stopInterrupt = stopObserver.find(
    (entry) => entry.type === 'subagent/interrupt' && entry.id === stopChildId,
  )
  report.stop.lifecycle = {
    start: stopStart ?? null,
    end: stopEnd ?? null,
    interrupt: stopInterrupt ?? null,
  }
  check(
    'fixture recorded one accepted interrupt',
    stopInterrupt?.accepted === true,
    stopInterrupt ?? 'no interrupt entry',
  )
  check(
    'fixture subagent/end stopReason aborted',
    stopEnd?.stopReason === 'aborted',
    stopEnd?.stopReason,
  )

  const observedPids = new Set()
  for (const sample of stopped.samples) {
    for (const pid of sample.pids) {
      if (!baselinePids.has(pid)) observedPids.add(pid)
    }
  }
  const observed = [...observedPids]
  const interruptAt = typeof stopInterrupt?.at === 'number' ? stopInterrupt.at : undefined
  const liveBeforeInterrupt =
    interruptAt !== undefined &&
    stopped.samples.some(
      (sample) => sample.at <= interruptAt && observed.some((pid) => sample.pids.includes(pid)),
    )
  const survivors = observed.length === 0 ? [] : await waitForPidsGone(observed, PID_WAIT_MS)
  report.stop.appServer = {
    observedPids: observed,
    sampledCount: stopped.samples.length,
    liveBeforeInterrupt,
    survivors,
    interruptAt: interruptAt ?? null,
    snapshotError: pidSnapshotError ?? null,
  }
  check('app-server PID snapshot succeeded', pidSnapshotError === undefined, pidSnapshotError)
  check('stop run observed a live Codex app-server', observed.length > 0, observed)
  check(
    'app-server was live when the fixture requested Stop',
    liveBeforeInterrupt,
    `${String(interruptAt)} vs ${String(stopped.samples.at(-1)?.at)}`,
  )
  check('no observed Codex app-server survives Stop', survivors.length === 0, survivors)
}

try {
  await main()
} catch (error) {
  fail('acceptance completed', error)
} finally {
  report.result = checks.every((entry) => entry.pass) ? 'PASS' : 'FAIL'
  if (report.runRoot !== null) {
    writeFileSync(join(report.runRoot, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  }
  console.log(JSON.stringify(report, null, 2))
  process.exitCode = report.result === 'PASS' ? 0 : 1
}
