import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Agent } from '@deepseek-ai/dsh-agent'

// shortcut: cordis 4.1.0 declares FiberState as a const enum, so it has no
// runtime export; ACTIVE is the third member. Update on a cordis major upgrade.
const ACTIVE_FIBER_STATE = 2

/**
 * The quiet review display and its forwarded settlement notice. A caller-
 * delivered external review leaves no catalog row and receives no service
 * notice, so the engine forwards one structured notice per published
 * activation. The delivery mode is bound to the running host: quiet is adopted
 * only for the exact DSH version whose forwarder/drain probe passed, read from
 * the host's `profileContext` install anchor, never from the shell environment.
 */

/** The review display switch; `parent` keeps the pre-change delivery path. */
export type ReviewDisplay = 'quiet' | 'parent'

/** The install anchor the host profile context publishes (its `@deepseek-ai/dsh` package.json). */
export interface ProfileContextLike {
  readonly installAnchor?: unknown
}

/** One recorded forwarder/drain capability probe. */
export interface ReviewDeliveryProbe {
  /** The exact DSH package version the probe ran against. */
  readonly version: string
  /** Whether a notice delivered during a real descendant drain started no turn. */
  readonly drainSafe: boolean
}

/**
 * The probe recorded for the shipped plugin. Run against DSH 0.2.2-rc.5 with
 * the official agent-loop testkit and the real subagent service: a forwarded
 * notice woke an ordinary idle parent, but settling the same kind of
 * activation during a real `drainDescendants` started a turn, so the drain is
 * not safe. Quiet therefore stays disabled (parent delivery) on this build;
 * record a new version with `drainSafe: true` only after a fresh probe passes.
 * `scripts/review-quiet-probe.ts` repeats the probe where the testkit and the
 * matching runtime are importable and otherwise reports the missing pieces.
 */
export const REVIEW_DELIVERY_PROBE: ReviewDeliveryProbe | undefined = Object.freeze({
  version: '0.2.2-rc.5',
  drainSafe: false,
})

/** Validate the row switch; a missing value keeps the parent default. */
export function resolveReviewDisplay(raw: unknown): ReviewDisplay {
  if (raw === undefined) return 'parent'
  if (raw !== 'quiet' && raw !== 'parent') {
    throw new Error('workflows reviewDisplay must be "quiet" or "parent"')
  }
  return raw
}

/**
 * Read the running host's DSH version from the profile context's install
 * anchor (the package.json of the owning `@deepseek-ai/dsh` package). An
 * absent context, unreadable file, or foreign package name is unproven and
 * returns undefined.
 */
export function hostDshVersion(
  profile: ProfileContextLike | undefined,
  readText: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): string | undefined {
  const anchor = profile?.installAnchor
  if (typeof anchor !== 'string' || anchor.trim() === '') return undefined
  try {
    const manifest = JSON.parse(readText(anchor)) as { name?: unknown; version?: unknown }
    if (manifest.name !== '@deepseek-ai/dsh') return undefined
    if (typeof manifest.version !== 'string' || manifest.version.trim() === '') return undefined
    return manifest.version
  } catch {
    return undefined
  }
}

/**
 * Resolve one review's effective display. Only an explicit quiet request on
 * the exact probed, drain-safe host adopts quiet; every other case resolves to
 * parent delivery before the activation starts.
 */
export function effectiveReviewDisplay(
  requested: ReviewDisplay,
  profile: ProfileContextLike | undefined,
  probe: ReviewDeliveryProbe | undefined = REVIEW_DELIVERY_PROBE,
): ReviewDisplay {
  if (requested !== 'quiet') return 'parent'
  if (probe === undefined || !probe.drainSafe) return 'parent'
  return hostDshVersion(profile) === probe.version ? 'quiet' : 'parent'
}

/**
 * Resolve one review start's effective display. An in-process provider always
 * keeps parent delivery (its local child is cataloged); callers must resolve
 * the quiet gate first, so an explicit quiet request can only reduce to parent.
 */
export function startReviewDisplay(input: {
  readonly requested: ReviewDisplay
  readonly profile?: ProfileContextLike
  readonly inProcess: boolean
  readonly probe?: ReviewDeliveryProbe
}): ReviewDisplay {
  if (input.inProcess) return 'parent'
  return effectiveReviewDisplay(
    input.requested,
    input.profile,
    'probe' in input ? input.probe : REVIEW_DELIVERY_PROBE,
  )
}

/**
 * The notice's bounded one-line summary. The host commits a notice summary durably,
 * so it must fit DSH's `CONTEXT_SUMMARY_MAX_CHARS` bound (120).
 */
export const REVIEW_NOTICE_SUMMARY_MAX_CHARS = 120

/** The identity a forwarded notice names: rule, change, and reviewed unit. */
export interface ReviewNoticeIdentity {
  readonly rule: string
  readonly change: string
  readonly unit: string
}

/** The settlement facts the forwarder turns into one message. */
export interface ReviewNoticeFacts extends ReviewNoticeIdentity {
  /** The provider's exact stop reason; a rejection is reported as `error`. */
  readonly stopReason: string
  /** The completed answer or the available partial reviewer text. */
  readonly text?: string
  /** The provider-supplied diagnostic, when it supplied one. */
  readonly diagnostic?: string
}

/** The exact message shape the Agent API accepts. */
export type ReviewNotice = Parameters<Agent['steer']>[0]

/** `Review <rule> for change <change> (<unit>)`. */
function reviewSubject(identity: ReviewNoticeIdentity): string {
  return `Review ${identity.rule} for change ${identity.change} (${identity.unit})`
}

/** One summary identifier's share: enough to identify it, never the whole bound. */
const SUMMARY_RULE_MAX_CHARS = 20
const SUMMARY_CHANGE_MAX_CHARS = 24
const SUMMARY_UNIT_MAX_CHARS = 28

function boundedPart(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, Math.max(0, max - 1))}…`
}

/**
 * The bounded subject: every identifier gets its own share before assembly, so
 * a long change name can never truncate the reviewed unit out of the summary.
 * The body carries the unbounded identity in a separate block.
 */
function boundedSubject(identity: ReviewNoticeIdentity): string {
  return `Review ${boundedPart(identity.rule, SUMMARY_RULE_MAX_CHARS)} for change ${boundedPart(
    identity.change,
    SUMMARY_CHANGE_MAX_CHARS,
  )} (${boundedPart(identity.unit, SUMMARY_UNIT_MAX_CHARS)})`
}

function boundedSummary(summary: string): string {
  return summary.length <= REVIEW_NOTICE_SUMMARY_MAX_CHARS
    ? summary
    : `${summary.slice(0, REVIEW_NOTICE_SUMMARY_MAX_CHARS - 1)}…`
}

/** The stop-reason wording appended to the subject. */
function endingText(stopReason: string): string {
  switch (stopReason) {
    case 'completed':
      return 'completed.'
    case 'max-tokens':
      return 'ran out of room before it finished.'
    case 'aborted':
      return 'was stopped before it finished.'
    case 'refusal':
      return 'declined the review.'
    case 'error':
      return 'failed before it finished.'
    default:
      return `ended abnormally (${boundedPart(stopReason, 32)}) before it finished.`
  }
}

/**
 * Build one immutable settlement notice. A completed activation carries the
 * review answer; a fulfilled non-completed one carries its partial text, the
 * actual stop reason, and any supplied diagnostic; a rejected activation gets
 * only the generic error wording, never a raw exception.
 */
export function buildReviewNotice(
  childId: string,
  identity: ReviewNoticeIdentity,
  facts: ReviewNoticeFacts | undefined,
): ReviewNotice {
  const subject = reviewSubject(identity)
  const summary = boundedSummary(
    facts === undefined
      ? `${boundedSubject(identity)} failed before it reported.`
      : `${boundedSubject(identity)} ${endingText(facts.stopReason)}`,
  )
  const blocks: Array<{ readonly type: 'text'; readonly text: string }> = [
    // The full identity stays in the body even when the bounded summary elides it.
    { type: 'text', text: subject },
    { type: 'text', text: summary },
  ]
  if (facts === undefined) {
    // The bounded summary can end mid-subject; the rejection outcome must stay
    // readable in its own block, never as the tail of a truncated subject.
    blocks.push({
      type: 'text',
      text: 'The review was rejected before it reported; the workflow failure classification is unchanged.',
    })
  } else {
    if (facts.text !== undefined && facts.text.trim() !== '') {
      blocks.push({
        type: 'text',
        text: facts.stopReason === 'completed' ? 'Its closing message:' : 'Its partial output:',
      })
      blocks.push({ type: 'text', text: facts.text })
    }
    if (facts.stopReason !== 'completed') {
      blocks.push({ type: 'text', text: `Stop reason: ${facts.stopReason}` })
    }
    if (facts.diagnostic !== undefined && facts.diagnostic.trim() !== '') {
      blocks.push({ type: 'text', text: `Diagnostic: ${facts.diagnostic}` })
    }
  }
  const content = Object.freeze(blocks.map((block) => Object.freeze(block)))
  return Object.freeze({
    id: randomUUID() as ReviewNotice['id'],
    role: 'user' as const,
    content,
    source: Object.freeze({
      kind: 'subagent-settled' as const,
      form: 'notice' as const,
      summary,
      stopReason: facts?.stopReason ?? 'error',
      senderSessionId: childId,
    }),
  }) as unknown as ReviewNotice
}

/**
 * One bounded line naming an arbitrary thrown value. A provider, an inbox, or a
 * logger can throw anything, including an object with no primitive conversion;
 * a diagnostic must never become the failure.
 */
function thrownText(error: unknown): string {
  try {
    if (typeof error === 'string') return error
    if (error instanceof Error) return error.message
    return String(error)
  } catch {
    return 'an unprintable value'
  }
}

/** The host logger or the console, always bounded to one line, never throwing. */
function warnBounded(agent: Agent, message: string): void {
  let bounded: string
  try {
    bounded = message.slice(0, 300)
  } catch {
    return
  }
  try {
    const logger = (agent.ctx as unknown as { logger?: { warn?: (text: string) => void } }).logger
    if (typeof logger?.warn === 'function') {
      logger.warn(bounded)
      return
    }
  } catch {
    // fall through to the console
  }
  try {
    console.warn(bounded)
  } catch {
    // A broken console is not a delivery failure.
  }
}

/**
 * Deliver one notice to the session that started the review, and only while it
 * is live and active. A delivery failure is logged and never propagates: the
 * verdict or the provider rejection is the caller's concern, not the notice.
 */
export function deliverReviewNotice(agent: Agent, notice: ReviewNotice, childId: string): boolean {
  try {
    const ctx = agent.ctx as unknown as {
      fiber?: { state?: unknown }
      get?: (name: string) => unknown
    }
    // A disposed or unloading fiber must never be woken: liveness is required,
    // not merely tolerated when the context lacks a fiber.
    if (ctx.fiber?.state !== ACTIVE_FIBER_STATE) {
      warnBounded(
        agent,
        `workflows: skipped the forwarded review notice for child "${childId}"; the session is not active`,
      )
      return false
    }
    // The same agent must still be the one the host registers for this id, so a
    // replaced or disposed session is never woken in place of its successor.
    const registry = ctx.get?.('agents') as { get?: (id: string) => unknown } | undefined
    if (typeof registry?.get !== 'function' || registry.get(agent.id) !== agent) {
      warnBounded(
        agent,
        `workflows: skipped the forwarded review notice for child "${childId}"; the session is not registered`,
      )
      return false
    }
    if (agent.status === 'idle') agent.followup(notice)
    else agent.steer(notice)
    return true
  } catch (error) {
    warnBounded(
      agent,
      `workflows: the forwarded review notice for child "${childId}" was not delivered: ${thrownText(
        error,
      )}`,
    )
    return false
  }
}
