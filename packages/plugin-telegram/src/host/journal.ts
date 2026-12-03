/**
 * Journaled prompt admission: validate before journaling, resolve the thread to
 * a DSH session id, admit through the controller, require a true flush, and
 * classify terminal versus retryable refusals.
 */
import { type InboxEntry, isPromptBearing } from './state.js'
import type { SessionControllerLike, SessionsLike } from './surfaces.js'

/** The result of trying one journaled prompt. */
export type AdmissionResult =
  | { readonly kind: 'delivered' }
  | { readonly kind: 'archived' }
  | { readonly kind: 'terminal'; readonly notice: string }
  | { readonly kind: 'retryable'; readonly notice: string }

/** Journal seams. */
export interface JournalOptions {
  readonly controller: SessionControllerLike | undefined
  readonly sessions: SessionsLike | undefined
  readonly sessionExists: (sessionId: string) => Promise<boolean>
  /** Rechecked after the existence await, immediately before admission. */
  readonly isArchived?: (sessionId: string) => boolean
  readonly warn?: (message: string) => void
}

/** Prompt text validation used before journaling and again before admission. */
export function isValidPromptText(text: string | undefined): text is string {
  // Count Unicode code points, matching Telegram's character accounting.
  return text !== undefined && text.trim() !== '' && [...text].length <= 4096
}

/** Whether an admission rejection means the persisted session is gone. */
export function isAbsentSessionError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const record = error as { readonly code?: unknown; readonly message?: unknown }
  // A structured code is authoritative; only an unstructured error falls back to
  // text, so a wrapped internal message ("preset not found") stays retryable.
  if (typeof record.code === 'string') return record.code === 'session/not-found'
  return (
    typeof record.message === 'string' &&
    /session .*not found|no such session|does not exist/i.test(record.message)
  )
}

/** Whether an admission rejection is a permanent request-validation failure. */
export function isInvalidRequestError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const record = error as { readonly code?: unknown; readonly message?: unknown }
  if (typeof record.code === 'string') {
    return (
      /^(request|validation)\/(invalid|bad|rejected)/.test(record.code) ||
      record.code === 'gateway/bad-request'
    )
  }
  return (
    typeof record.message === 'string' &&
    /invalid (request|prompt|content)|bad request/i.test(record.message)
  )
}

/** Prompt admission for the durable journal. */
export class Journal {
  /** The DSH controller requires an abort signal for every admission. */
  private readonly abort = new AbortController()

  constructor(private readonly options: JournalOptions) {}

  /** Abort the in-flight admission on unload. */
  stop(): void {
    this.abort.abort()
  }

  /** Try one staged prompt. It never mutates state; the caller settles the entry. */
  async admit(entry: InboxEntry): Promise<AdmissionResult> {
    if (
      !isPromptBearing(entry) ||
      entry.sessionId === undefined ||
      entry.requestId === undefined ||
      !isValidPromptText(entry.text)
    ) {
      return { kind: 'terminal', notice: 'The queued prompt is invalid and was skipped.' }
    }
    const controller = this.options.controller
    const sessions = this.options.sessions
    if (controller === undefined || sessions === undefined) {
      return {
        kind: 'retryable',
        notice: 'The session service is not ready; the prompt stays queued.',
      }
    }
    let exists: boolean
    try {
      exists = await this.options.sessionExists(entry.sessionId)
    } catch (error) {
      this.options.warn?.(`session existence check failed: ${messageOf(error)}`)
      return {
        kind: 'retryable',
        notice: 'The session could not be checked; the prompt stays queued.',
      }
    }
    if (!exists) {
      return {
        kind: 'terminal',
        notice: 'The session no longer exists; the prompt was skipped.',
      }
    }
    // The archive may have landed while the existence lookup was in flight. The
    // bridge resolves this from durable admission evidence before retiring it.
    if (this.options.isArchived?.(entry.sessionId) === true) {
      return { kind: 'archived' }
    }
    try {
      await controller.prompt(
        {
          requestId: entry.requestId,
          sessionId: entry.sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: entry.text }],
        },
        this.abort.signal,
      )
    } catch (error) {
      if (isInvalidRequestError(error)) {
        return {
          kind: 'terminal',
          notice: 'The queued prompt was rejected as invalid and was skipped.',
        }
      }
      // DSH also raises session/not-found when the agent was disposed during
      // admission while the persisted session remains: recheck before skipping.
      if (isAbsentSessionError(error)) {
        let stillThere = true
        try {
          stillThere = await this.options.sessionExists(entry.sessionId)
        } catch {
          stillThere = true
        }
        if (!stillThere) {
          return {
            kind: 'terminal',
            notice: 'The session is absent; the prompt was skipped.',
          }
        }
        this.options.warn?.(`prompt admission deferred: ${messageOf(error)}`)
        return {
          kind: 'retryable',
          notice: 'The agent is not ready; the prompt stays queued and will be retried.',
        }
      }
      this.options.warn?.(`prompt admission deferred: ${messageOf(error)}`)
      return {
        kind: 'retryable',
        notice: 'The session is not ready; the prompt stays queued and will be retried.',
      }
    }
    const session = sessions.get(entry.sessionId)
    if (session === undefined) {
      return {
        kind: 'retryable',
        notice: 'The admitted session detached before its flush; the prompt stays queued.',
      }
    }
    let flushed: boolean
    try {
      flushed = await sessions.flush(session)
    } catch (error) {
      this.options.warn?.(`session flush deferred: ${messageOf(error)}`)
      return { kind: 'retryable', notice: 'The session flush failed; the prompt stays queued.' }
    }
    if (!flushed) {
      return {
        kind: 'retryable',
        notice: 'The session flush did not commit; the prompt stays queued.',
      }
    }
    return { kind: 'delivered' }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error'
}
