/**
 * Manual host-acceptance fixture: a scripted parent model plus a subagent
 * lifecycle observer. It is installed into a throwaway profile by
 * `scripts/manual/accept-codex-route.mjs`; it is not shipped and not part of
 * the package tests. The first non-title request emits exactly one
 * `codex_subagent` tool call, every later request answers `done`, and the
 * lifecycle events are appended as JSONL to `DSH_ACCEPT_LOG`.
 */
import { appendFileSync } from 'node:fs'

export const name = 'dsh-accept-codex-route-provider'
export const inject = ['llm']

const logFile = process.env.DSH_ACCEPT_LOG
const startedAt = new Map()

function log(entry) {
  if (logFile === undefined) return
  appendFileSync(logFile, `${JSON.stringify(entry)}\n`)
}

const childCwd = process.env.DSH_ACCEPT_CHILD_CWD
const TOOL_CALL = JSON.stringify({
  prompt: 'Reply with exactly the token CODEX-ROUTE-OK and nothing else.',
  description: 'codex route acceptance',
  ...(childCwd === undefined || childCwd === '' ? {} : { cwd: childCwd }),
})

let mainRequests = 0

class ScriptedAdapter {
  providerInfo(provider) {
    return { id: provider, name: 'Codex route acceptance' }
  }

  providerRetryPolicy() {
    return undefined
  }

  listModels() {
    return Promise.resolve([])
  }

  resolveModel(provider, model) {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      context: { contextWindow: 32_768 },
      reasoning: { efforts: [{ id: 'max', name: 'Max' }] },
    })
  }

  async prepareCall(provider, model, signal) {
    return {
      model: await this.resolveModel(provider, model, signal),
      stream: (options) => this.stream(options),
    }
  }

  async *stream(options) {
    if (options.purpose === 'session-title') {
      log({
        type: 'request',
        provider: options.provider,
        model: options.model,
        purpose: options.purpose,
        sessionId: options.sessionId ?? null,
        mainRequest: mainRequests,
      })
      const text = 'Codex route acceptance'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    mainRequests += 1
    log({
      type: 'request',
      provider: options.provider,
      model: options.model,
      purpose: options.purpose ?? null,
      sessionId: options.sessionId ?? null,
      mainRequest: mainRequests,
    })
    if (mainRequests === 1) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield {
        type: 'tool-call-delta',
        index: 0,
        id: 'call-codex-route',
        name: 'codex_subagent',
        argumentsDelta: TOOL_CALL,
      }
      yield {
        type: 'block-end',
        index: 0,
        block: {
          type: 'tool-call',
          id: 'call-codex-route',
          name: 'codex_subagent',
          arguments: TOOL_CALL,
        },
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    const text = 'done'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

export function apply(ctx) {
  ctx.llm.registerAdapter(['local-test'], new ScriptedAdapter())
  ctx.on('subagent/start', (info) => {
    startedAt.set(String(info.runId), Date.now())
    log({
      type: 'subagent/start',
      at: Date.now(),
      local: info.local,
      provider: info.provider,
      id: info.id,
      parentSessionId: info.parentSessionId,
      runId: info.runId,
    })
  })
  ctx.on('subagent/end', (info) => {
    const at = Date.now()
    const started = startedAt.get(String(info.runId))
    log({
      type: 'subagent/end',
      at,
      durationMs: started === undefined ? null : at - started,
      local: info.local,
      provider: info.provider,
      id: info.id,
      parentSessionId: info.parentSessionId,
      runId: info.runId,
      stopReason: info.stopReason,
    })
  })
}
