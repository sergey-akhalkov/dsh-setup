/**
 * The dashboard's wire boundary: the list route's payload decoded from unknown
 * input before any value reaches the page or the plan text. Versions must match
 * their shape, links must be `https` without credentials, and every state must
 * be one this build knows.
 */

import type { PresenceFact, RowState } from '../host/check.ts'
import type { InventoryRow } from '../host/inventory.ts'
import { validHttpsUrl, validTagText } from '../host/version.ts'

/** One row after decoding: its check result plus the bundled inventory detail. */
export interface WireRow {
  readonly id: string
  readonly name: string
  readonly group: InventoryRow['group']
  readonly shape: InventoryRow['shape']
  readonly state: RowState
  readonly current: string | null
  readonly target: string | null
  /** The newest upstream value the check observed, independent of the target. */
  readonly latest: string | null
  readonly detail: string
  readonly releaseAvailable: boolean
  readonly releaseUrl: string | null
  readonly tag?: string
  readonly presence: PresenceFact | null
  readonly range: string | null
  readonly owner: InventoryRow['owner']
  readonly update: InventoryRow['update']
  readonly risk: string
}

/** The route's decoded payload. */
export interface WireSnapshot {
  readonly checkedAt: string | null
  readonly lastAttemptAt: string | null
  readonly lastAttemptFailed: boolean
  readonly degraded: boolean
  readonly rows: readonly WireRow[]
  readonly previous: {
    readonly checkedAt: string
    readonly rows: readonly WireRow[]
  } | null
}

const STATES: ReadonlySet<string> = new Set([
  'current',
  'update',
  'decision',
  'unpinned',
  'installed',
  'not-installed',
  'needs-attention',
  'could-not-check',
])
const GROUPS: ReadonlySet<string> = new Set(['bundled', 'runtime', 'engine'])
const SHAPES: ReadonlySet<string> = new Set(['release', 'commit', 'fork', 'range', 'presence'])
const CLASSES: ReadonlySet<string> = new Set(['script', 'edit', 'machine'])
const COMMIT = /^[0-9a-f]{40}$/u

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function nullableString(value: unknown): string | null | undefined {
  if (value === null) return null
  return stringValue(value)
}

function versionOrNull(
  value: unknown,
  shape: InventoryRow['shape'],
  field: 'current' | 'target',
): string | null | undefined {
  if (value === null) return null
  if (typeof value !== 'string' || value.length > 100) return undefined
  if (shape === 'commit') {
    if (COMMIT.test(value)) return value
    // A confirmed divergence names the release tag; it is a decision, never selected.
    return field === 'target' && validTagText(value) ? value : undefined
  }
  if (shape === 'presence') return undefined
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(value) ? value : undefined
}

/** The checked upstream value: a version, a commit, or a release tag for a commit row. */
function decodeLatest(value: unknown, shape: InventoryRow['shape']): string | null | undefined {
  // A Host that predates the checked-upstream field has no value to report; the
  // page still renders its rows instead of discarding the whole snapshot.
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.length > 100) return undefined
  if (shape === 'presence') return undefined
  if (shape === 'commit') return COMMIT.test(value) || validTagText(value) ? value : undefined
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(value) ? value : undefined
}

function decodePresence(value: unknown): PresenceFact | null | undefined {
  if (value === null || value === undefined) return null
  if (!isRecord(value)) return undefined
  const state = value.state
  if (state !== 'installed' && state !== 'not-installed' && state !== 'could-not-check')
    return undefined
  const path = value.path === undefined ? undefined : stringValue(value.path)
  if (value.path !== undefined && path === undefined) return undefined
  return path === undefined ? { state } : { state, path }
}

function decodeRow(value: unknown): WireRow | undefined {
  if (!isRecord(value)) return undefined
  const id = stringValue(value.id)
  const name = stringValue(value.name)
  const group = stringValue(value.group)
  const shape = stringValue(value.shape)
  const state = stringValue(value.state)
  if (
    id === undefined ||
    name === undefined ||
    group === undefined ||
    shape === undefined ||
    state === undefined ||
    !GROUPS.has(group) ||
    !SHAPES.has(shape) ||
    !STATES.has(state)
  ) {
    return undefined
  }
  const rowShape = shape as InventoryRow['shape']
  const current = versionOrNull(value.current, rowShape, 'current')
  const target = versionOrNull(value.target, rowShape, 'target')
  const latest = decodeLatest(value.latest, rowShape)
  const releaseUrl = nullableString(value.releaseUrl)
  if (
    current === undefined ||
    target === undefined ||
    latest === undefined ||
    releaseUrl === undefined
  ) {
    return undefined
  }
  if (releaseUrl !== null && !validHttpsUrl(releaseUrl)) return undefined
  const detail = stringValue(value.detail)
  const risk = stringValue(value.risk)
  const range = nullableString(value.range)
  if (detail === undefined || risk === undefined || range === undefined) return undefined
  if (typeof value.releaseAvailable !== 'boolean') return undefined
  if (!isRecord(value.owner) || typeof value.owner.document !== 'string') return undefined
  if (!isRecord(value.update)) return undefined
  const updateClass = stringValue(value.update.class)
  const command = stringValue(value.update.command)
  if (updateClass === undefined || !CLASSES.has(updateClass) || command === undefined)
    return undefined
  if (
    !Array.isArray(value.update.followUp) ||
    !value.update.followUp.every((entry) => typeof entry === 'string')
  ) {
    return undefined
  }
  const presence = decodePresence(value.presence)
  if (presence === undefined) return undefined
  return {
    id,
    name,
    group: group as InventoryRow['group'],
    shape: rowShape,
    state: state as RowState,
    current,
    target,
    latest,
    detail,
    releaseAvailable: value.releaseAvailable,
    releaseUrl,
    ...(typeof value.tag === 'string' ? { tag: value.tag } : {}),
    presence,
    range,
    owner: {
      document: value.owner.document,
      ...(typeof value.owner.field === 'string' ? { field: value.owner.field } : {}),
    },
    update: {
      class: updateClass as InventoryRow['update']['class'],
      command,
      followUp: value.update.followUp as string[],
    },
    risk,
  }
}

/**
 * Decode one list payload. Any malformed row rejects the whole payload so a
 * bad value cannot half-render or reach the plan text.
 */
function decodePrevious(value: unknown): WireSnapshot['previous'] | undefined {
  if (value === null || value === undefined) return null
  if (!isRecord(value) || typeof value.checkedAt !== 'string' || !Array.isArray(value.rows)) {
    return undefined
  }
  const rows: WireRow[] = []
  for (const entry of value.rows) {
    const row = decodeRow(entry)
    if (row === undefined) return undefined
    rows.push(row)
  }
  return { checkedAt: value.checkedAt, rows }
}

export function decodeSnapshot(value: unknown): WireSnapshot | undefined {
  if (!isRecord(value)) return undefined
  const checkedAt = nullableString(value.checkedAt)
  const lastAttemptAt = nullableString(value.lastAttemptAt)
  if (checkedAt === undefined || lastAttemptAt === undefined) return undefined
  if (typeof value.lastAttemptFailed !== 'boolean' || typeof value.degraded !== 'boolean')
    return undefined
  if (!Array.isArray(value.rows)) return undefined
  const rows: WireRow[] = []
  for (const entry of value.rows) {
    const row = decodeRow(entry)
    if (row === undefined) return undefined
    rows.push(row)
  }
  const previous = decodePrevious(value.previous)
  if (previous === undefined) return undefined
  return {
    checkedAt,
    lastAttemptAt,
    lastAttemptFailed: value.lastAttemptFailed,
    degraded: value.degraded,
    rows,
    previous,
  }
}

/** Timestamp text for the page; a malformed value is shown as its raw text only if short. */
export function timestampText(iso: string): string {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return 'unknown time'
  return parsed.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}
