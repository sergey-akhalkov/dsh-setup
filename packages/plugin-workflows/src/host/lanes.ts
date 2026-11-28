import { createHash } from 'node:crypto'

/**
 * One worker-start tag and the lane fingerprint both lane gates compare. The
 * workflows plan gate and the shipped checkpoint close share this module; the
 * goal-continuity package has its own copy because the plugins never import
 * each other at runtime.
 */

/** A plan lane id names the change and the heading position: `<change>#<n>`. */
export const PLAN_LANE_ID = /^([a-z0-9][a-z0-9-]*)#([1-9][0-9]*)$/u

/** An ad-hoc lane id is a short name; the checkpoint tool validates this same form. */
export const LANE_ID = /^[a-z0-9][a-z0-9-]*(?:#[1-9][0-9]*)?$/u

/** A non-empty checkpoint record id: the generated `checkpoint-<turn>-<hash>`. */
const CHECKPOINT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u

export interface LaneStartTag {
  readonly kind: 'plan' | 'checkpoint'
  /** The exact normalized tag text, for identity comparisons. */
  readonly text: string
  readonly change?: string
  readonly n?: number
  readonly checkpointId?: string
  readonly laneId?: string
}

const PLAN_TAG =
  /(?<![A-Za-z0-9_-])lane-tag:\s*([a-z0-9][a-z0-9-]*)#([1-9][0-9]*)(?![0-9A-Za-z_#-])/gu
const CHECKPOINT_TAG =
  /(?<![A-Za-z0-9_-])checkpoint-lane:\s*([A-Za-z0-9][A-Za-z0-9._:-]*)\/([a-z0-9][a-z0-9-]*(?:#[1-9][0-9]*)?)(?![0-9A-Za-z_#-])/gu

/** The worker start fields one tag may appear in; never the prompt. */
const TAG_FIELDS = ['name', 'description'] as const

function tagsIn(text: string): LaneStartTag[] {
  const tags: LaneStartTag[] = []
  for (const match of text.matchAll(PLAN_TAG)) {
    const change = match[1]
    const n = Number(match[2])
    if (change === undefined || !Number.isSafeInteger(n)) continue
    tags.push({ kind: 'plan', change, n, text: `lane-tag: ${change}#${String(n)}` })
  }
  for (const match of text.matchAll(CHECKPOINT_TAG)) {
    const checkpointId = match[1]
    const laneId = match[2]
    if (checkpointId === undefined || laneId === undefined) continue
    tags.push({
      kind: 'checkpoint',
      checkpointId,
      laneId,
      text: `checkpoint-lane: ${checkpointId}/${laneId}`,
    })
  }
  return tags
}

/**
 * Every tag occurrence in a worker start's name or description, in field order.
 * Occurrences are not collapsed: two identical tags are still two tags.
 */
export function startTagsOf(argumentsValue: Readonly<Record<string, unknown>>): LaneStartTag[] {
  const tags: LaneStartTag[] = []
  for (const field of TAG_FIELDS) {
    const value = argumentsValue[field]
    if (typeof value !== 'string') continue
    tags.push(...tagsIn(value))
  }
  return tags
}

/**
 * The one tag of a successful worker start. Two occurrences of the same tag are
 * two tags, so only a single occurrence is accepted; the prompt assigns nothing.
 */
export const WORKER_LANE_TOOLS = new Set([
  'subagent',
  'subagent_fork',
  'spawn_teammate',
  'workflow',
])

export function workerStartTag(
  name: string,
  ok: boolean,
  argumentsValue: Readonly<Record<string, unknown>>,
): LaneStartTag | undefined {
  if (!WORKER_LANE_TOOLS.has(name) || !ok) return undefined
  const tags = startTagsOf(argumentsValue)
  return tags.length === 1 ? tags[0] : undefined
}

/** A stable lane fingerprint: the plan heading identity, never its position alone. */
export function laneFingerprint(
  change: string,
  lane: { readonly title: string; readonly owned: readonly string[] },
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        change,
        title: lane.title.replace(/\s+/gu, ' ').trim(),
        owned: [...lane.owned].sort(),
      }),
    )
    .digest('hex')
    .slice(0, 16)
}

/** The same fingerprint from a heading read by the workflow close. */
export function planHeadingFingerprint(
  change: string,
  heading: { readonly title: string; readonly owned: readonly string[] },
): string {
  return laneFingerprint(change, heading)
}

/** A stable ad-hoc lane fingerprint: id, scope, mode, and owner. */
export function adHocLaneFingerprint(lane: {
  readonly id: string
  readonly owner: string
  readonly scope: readonly string[]
  readonly mode: string
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        id: lane.id,
        owner: lane.owner,
        scope: [...lane.scope].sort(),
        mode: lane.mode,
      }),
    )
    .digest('hex')
    .slice(0, 16)
}

/** One session-scoped assignment of a lane to a live worker. */
export interface LaneAssignment {
  /** The plan heading title for a plan lane, or the lane id for an ad-hoc lane. */
  readonly laneKey: string
  /** The exact `change#n` plan tag; absent for an ad-hoc lane. */
  readonly planTag?: string
  /** The change a plan assignment belongs to; absent for an ad-hoc lane. */
  readonly change?: string
  readonly fingerprint: string
  /** The live child handle (the subagent name or session id). */
  readonly handle: string
  readonly callId: string
  readonly mode: 'read' | 'write'
  /** The owned path scopes this live worker actually holds. */
  readonly scope?: readonly string[]
  /** The canonical worktree root, for a write lane. */
  readonly root?: string
}

/** The tag text one plan lane's worker start must carry. */
export function planLaneTag(change: string, lane: { readonly n: number }): string {
  return `lane-tag: ${change}#${String(lane.n)}`
}

/** The tag text one checkpoint lane's worker start carries, for its identity. */
export function checkpointLaneTag(checkpointId: string, lane: { readonly id: string }): string {
  return PLAN_LANE_ID.test(lane.id)
    ? `lane-tag: ${lane.id}`
    : `checkpoint-lane: ${checkpointId}/${lane.id}`
}

/** Whether a tag names the full identity of one checkpoint lane. */
export function tagNamesLane(
  tag: LaneStartTag,
  checkpointId: string,
  lane: { readonly id: string },
  change = '',
): boolean {
  const plan = PLAN_LANE_ID.exec(lane.id)
  if (plan !== null) {
    return (
      tag.kind === 'plan' &&
      tag.change === (change === '' ? plan[1] : change) &&
      tag.n === Number(plan[2])
    )
  }
  return tag.kind === 'checkpoint' && tag.checkpointId === checkpointId && tag.laneId === lane.id
}

/** A lane identity split into its plan change and position, or its ad-hoc id. */
export function laneIdentityOf(laneId: string): { change: string; n: number } | undefined {
  const plan = PLAN_LANE_ID.exec(laneId)
  if (plan === null) return undefined
  return { change: plan[1] ?? '', n: Number(plan[2]) }
}

/** Whether a string is a valid checkpoint record id. */
export function isCheckpointId(value: string): boolean {
  return CHECKPOINT_ID.test(value)
}
