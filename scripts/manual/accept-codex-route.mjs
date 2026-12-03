#!/usr/bin/env node
/**
 * Manual host acceptance for the hidden exact `codex-cli` route (task 1.2/5.3).
 *
 * The acceptance boots the real installed DSH CLI on a throwaway `DSH_HOME`,
 * installs the built `@dsh-setup/plugin-codex-subagent` package plus the
 * scripted parent adapter in `scripts/manual/fixtures/codex-route-provider`,
 * and runs `dsh --profile probe --json "<task>"` from a temp workspace. The
 * scripted parent emits exactly one `codex_subagent` tool call; the native
 * child then runs the real Codex app-server with the owner's `~/.codex` login.
 *
 * The decisive evidence is the child Session's `assistant/message` source:
 * `provider: "codex-cli"`, `model: "codex-default"`, with a completed
 * `turn/end`. Catalog rows and request headers are recorded but never treated
 * as proof on their own. The harness also records the subagent lifecycle
 * events (`local: true`, `stopReason: "completed"`, duration) through a small
 * observer in the fixture, and the Codex thread-store record.
 *
 * Requirements: the real DSH CLI (`DSH_CLI`, PATH, or the installed Desktop
 * CLI), the built plugin package, the owner's Codex login, and network/pnpm
 * access for the profile install. Not part of `pnpm test` or CI.
 *
 * Run: `node scripts/manual/accept-codex-route.mjs`
 * Env: `DSH_CLI` overrides the CLI command (quote a path with spaces);
 *      `DSH_ACCEPT_LOG` overrides the observer log path.
 */
import { spawnSync } from 'node:child_process'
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

/** Run one CLI command through the shell so the Windows `.cmd` shim works. */
function run(base, args, options = {}) {
  const baseCommand = base.includes(' ') && !base.startsWith('"') ? quote(base) : base
  const command = [baseCommand, ...args.map(quote)].join(' ')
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

function tail(text, lines = 12) {
  return text.trim().split('\n').slice(-lines).join('\n')
}

function failure(command, result) {
  return new Error(
    `${command} exited ${String(result.status)}\n${tail(result.stdout)}\n${tail(result.stderr)}`.trim(),
  )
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

function findSessionFiles(root) {
  const found = []
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name === 'session.v4.jsonl.zstd') found.push(path)
    }
  }
  if (existsSync(root)) walk(root)
  return found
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

function main() {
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

  const startedAt = Date.now()
  const headless = run(cli, ['--profile', PROFILE, '--json', 'Run the fake acceptance task.'], {
    env,
    cwd: workspace,
  })
  const elapsedMs = Date.now() - startedAt
  report.headless = {
    command: headless.command,
    exitCode: headless.status,
    durationMs: elapsedMs,
    stderrTail: tail(headless.stderr),
  }
  check('headless run exits 0', headless.status === 0, `exit ${String(headless.status)}`)

  const events = headless.stdout
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      try {
        return [JSON.parse(line)]
      } catch {
        return []
      }
    })
  const parentSessionId = events.find((event) => event.type === 'session')?.sessionId
  report.parentSessionId = parentSessionId ?? null
  if (parentSessionId === undefined) {
    throw new Error(`the --json stream carried no parent session id\n${tail(headless.stdout)}`)
  }
  const final = events.find((event) => event.type === 'final')
  check('parent final turn completed', final?.reason?.kind === 'completed', final?.reason?.kind)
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

  const sessions = findSessionFiles(join(home, 'sessions')).map(readSessionFile)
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
    'child answer is the distinctive route token',
    assistantText.includes('CODEX-ROUTE-OK'),
    assistantText.slice(0, 2000),
  )

  const settlements = payloads(parent.records, 'user/message').filter(
    (message) =>
      message?.source?.kind === 'subagent-settled' && message?.source?.senderSessionId === childId,
  )
  const settlementText = settlements.map(messageText).join('\n')
  report.parentSettlement =
    settlements.length === 0
      ? null
      : { source: settlements[0]?.source ?? null, text: settlementText.slice(0, 2000) }
  check('parent received one child settlement notice', settlements.length === 1, settlements.length)
  const distinctAnswer = assistantText.trim()
  check(
    'settlement notice carries the child answer',
    distinctAnswer.length > 0 && settlementText.includes(distinctAnswer),
    settlementText.slice(0, 2000),
  )

  const turnEnd = payload(child.records, 'turn/end')
  report.turnEnd = turnEnd ?? null
  check('child turn/end completed', turnEnd?.reason?.kind === 'completed', turnEnd?.reason?.kind)

  const observer = readJsonLines(eventsLog)
  const start = observer.find((entry) => entry.type === 'subagent/start' && entry.id === childId)
  const end = observer.find(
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
  const threadStore = existsSync(threadFile) ? JSON.parse(readFileSync(threadFile, 'utf8')) : null
  const thread = threadStore?.threads?.find((entry) => entry.sessionId === childId)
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
}

try {
  main()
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
