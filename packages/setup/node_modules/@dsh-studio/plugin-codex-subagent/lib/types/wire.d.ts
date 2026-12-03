/**
 * Minimal Codex app-server protocol adapter, retained from upstream: written
 * against Codex 0.153.4 and verified against the bundled 0.170.0 during this
 * fork's acceptance, including a completed authenticated turn. The shared
 * JSON-RPC transport owns framing and request correlation; this module owns
 * only the product methods, current thread/turn association, unattended
 * approval responses, and terminal-answer selection.
 *
 * @module @dsh-studio/plugin-codex-subagent/wire
 */
import type { Readable, Writable } from 'node:stream'
import type { ContentBlock, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { SubagentResult } from '@deepseek-ai/dsh-subagent'
import { type CodexPermissionMode, type CodexSandboxMode } from './run.js'
/** Product facts owned by the Codex wire after publication. */
export interface CodexWireFailureFacts {
  readonly stage: 'turn-start' | 'turn'
  readonly category:
    | 'limit'
    | 'access-policy'
    | 'service'
    | 'transport'
    | 'product-error'
    | 'invalid-result'
    | 'unknown'
  readonly httpStatus?: number | undefined
  /** Codex reported an authentication refusal rather than another policy refusal. */
  readonly unauthorized?: true
}
/**
 * One app-server connection and its single ephemeral thread/turn.
 *
 * The class deliberately exposes no generic request surface. Supporting
 * another product method must first become part of the provider contract.
 */
export declare class CodexAppServerWire {
  private readonly input
  private readonly permissionMode
  private readonly model?
  private readonly sandbox?
  private readonly reasoningEffort?
  private readonly transport
  private readonly fatal
  private threadId
  private turnId
  private pendingTurnId
  private turnCompleted
  private readonly earlyTurnNotifications
  private lastFinalAnswer
  private lastPartialAnswer
  private lastUnphasedAnswer
  private readonly recordTranscript
  private readonly pendingAssistant
  private lastUsageSnapshot
  private diagnostic
  private failure
  private diagnosticOrder
  private observationOrder
  private pendingDiagnostic
  private inputEnded
  private terminalObserved
  private closed
  constructor(
    input: Readable,
    output: Writable,
    permissionMode: CodexPermissionMode,
    model?: string | undefined,
    sandbox?: CodexSandboxMode | undefined,
    reasoningEffort?: string | undefined,
    recordTranscript?: boolean | undefined,
  )
  /** Start reading app-server frames. */
  start(): void
  /**
   * Whether protocol output ended before a terminal turn notification.
   * @returns `true` only for an early protocol close without a terminal turn.
   */
  endedBeforeTerminal(): boolean
  /**
   * Perform the required app-server initialize/initialized handshake.
   * @param signal - unpublished-start cancellation.
   */
  initialize(signal: AbortSignal): Promise<void>
  /**
   * Create a thread for the run and retain its identity.
   * @param cwd - selected child working directory.
   * @param signal - unpublished-start cancellation.
   * @param ephemeral - whether the thread is private to this run.
   * @returns the created thread id.
   */
  startThread(cwd: string, signal: AbortSignal, ephemeral?: boolean | undefined): Promise<string>
  /**
   * Resume a persisted review thread under this run's cwd, sandbox, model, and
   * effort.
   * @param threadId - persisted thread id.
   * @param cwd - selected child working directory.
   * @param signal - unpublished-start cancellation.
   * @returns the resumed thread id.
   */
  resumeThread(threadId: string, cwd: string, signal: AbortSignal): Promise<string>
  /**
   * Submit the one text-only task and wait for this thread/turn's authoritative
   * terminal notification.
   * @param texts - already validated task text blocks.
   * @param signal - local cancellation for the published run.
   * @returns the shared subagent result.
   */
  runTurn(texts: readonly string[], signal: AbortSignal): Promise<SubagentResult>
  /**
   * Best-effort remote cancellation. Local settlement and process teardown
   * remain authoritative when the child no longer accepts protocol requests.
   */
  interrupt(): void
  /**
   * The best non-commentary answer observed so far, preserving exact bytes:
   * the latest `final_answer`, else the latest `partial_answer`, else the
   * latest nullable-phase message.
   * @returns the selected text block, if any.
   */
  collectOutput(): ContentBlock[]
  /**
   * The adapter-only readable turn transcript; empty when the wire was created
   * without transcript recording.
   * @returns the joined transcript text.
   */
  collectTranscript(): string
  /**
   * The latest safe unattended permission fact observed for this run.
   * @returns provider-authored diagnostic text, when one was observed.
   */
  collectDiagnostic(): string | undefined
  /**
   * The structured failure fact observed for this published turn.
   * Call only after a non-completed return or rejection from {@link runTurn}.
   * @returns the fixed stage/category pair and optional HTTP status.
   */
  collectFailure(): CodexWireFailureFacts | undefined
  /**
   * The validated terminal turn status, when a terminal notification arrived.
   * @returns `completed`, `interrupted`, or `failed`.
   */
  collectTerminalStatus(): 'completed' | 'interrupted' | 'failed' | undefined
  /**
   * The accumulated usable token usage for this turn.
   * @returns the mapped DSH usage, when the app-server reported counts.
   */
  collectUsage(): TokenUsage | undefined
  /** Detach JSON-RPC listeners and reject outstanding requests. Idempotent. */
  close(): void
  private guarded
  private fail
  private readonly onInputError
  private readonly onOutputError
  private readonly onInputEnd
  private observePendingTurnId
  private commitTurnId
  /**
   * Validate the request's thread and turn association.
   * @returns `true` when the matching turn is still provisional, so the caller
   * defers its diagnostic until `commitTurnId()`.
   */
  private validateRunIds
  private recordRequestDiagnostic
  private recordDiagnostic
  private recordFailure
  private nextObservationOrder
  private recordDeclinedItem
  private handleServerRequest
  private handleNotification
}
