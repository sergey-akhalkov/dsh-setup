import { MAX_DISMISSED, parseDismissed } from './review-panel-view.ts'

/**
 * The review panel's dismissal store: the persisted run-id+status signatures and
 * the live subscribers, so two mounted header controls stay in sync. Each
 * signature is its own storage entry, so a second tab's independent dismissal
 * cannot be overwritten by a read-modify-write of the whole list. The previous
 * live form appended the attempt; those keys are upgraded to run id + status on
 * read. Storage access is guarded: a blocked or absent store keeps the in-memory
 * value.
 */

export const REVIEW_DISMISSED_STORAGE_KEY = 'dsh-setup-workflows-reviews-dismissed'
/** One storage entry per dismissal, appended to the legacy list key's name. */
export const REVIEW_DISMISSED_STORAGE_PREFIX = `${REVIEW_DISMISSED_STORAGE_KEY}:`

interface StorageLike {
  readonly length: number
  key(index: number): string | null
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

const listeners = new Set<(dismissed: readonly string[]) => void>()

/** The previous live signature appended the attempt; read it as run id + status. */
const LEGACY_LIVE_SIGNATURE = /^([^|]+)\|(starting|live|waiting)\|[^|]+$/u

/** Upgrade a persisted signature to the current run-id-plus-status form. */
export function normalizeDismissedSignature(signature: string): string {
  const match = LEGACY_LIVE_SIGNATURE.exec(signature)
  return match === null ? signature : `${match[1] ?? ''}|${match[2] ?? ''}`
}

function storage(): StorageLike | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage
  } catch {
    return undefined
  }
}

function readEntries(
  store: StorageLike,
): Array<{ readonly physical: string; readonly signature: string; readonly at: number }> {
  const entries: Array<{
    readonly physical: string
    readonly signature: string
    readonly at: number
  }> = []
  for (let index = 0; index < store.length; index += 1) {
    const key = store.key(index)
    if (key === null || !key.startsWith(REVIEW_DISMISSED_STORAGE_PREFIX)) continue
    const signature = key.slice(REVIEW_DISMISSED_STORAGE_PREFIX.length)
    if (signature === '') continue
    const at = Number(store.getItem(key))
    entries.push({
      physical: key,
      signature: normalizeDismissedSignature(signature),
      at: Number.isFinite(at) ? at : 0,
    })
  }
  return entries
}

/** The persisted signatures, oldest first; a malformed or blocked store reads empty. */
export function readDismissed(): string[] {
  try {
    const store = storage()
    if (store === undefined) return []
    // The legacy whole-list key stays readable so old dismissals survive the
    // switch to one entry per signature.
    const legacy = parseDismissed(store.getItem(REVIEW_DISMISSED_STORAGE_KEY)).map(
      normalizeDismissedSignature,
    )
    const entries = readEntries(store).sort((left, right) => left.at - right.at)
    return [...new Set([...legacy, ...entries.map((entry) => entry.signature)])].slice(
      -MAX_DISMISSED,
    )
  } catch {
    return []
  }
}

/** Merge the latest persisted signatures with this control's set, newest last, capped. */
export function mergeDismissed(
  current: ReadonlySet<string>,
  persisted: readonly string[] = readDismissed(),
): Set<string> {
  const merged = [...new Set([...persisted, ...current])]
  return new Set(merged.slice(-MAX_DISMISSED))
}

/** Keep every existing entry's timestamp so the oldest signatures prune first. */
function writeDismissed(dismissed: ReadonlySet<string>): void {
  try {
    const store = storage()
    if (store === undefined) return
    const at = String(Date.now())
    const groups = new Map<string, Array<{ physical: string; at: number }>>()
    for (const entry of readEntries(store)) {
      const group = groups.get(entry.signature) ?? []
      group.push({ physical: entry.physical, at: entry.at })
      groups.set(entry.signature, group)
    }
    for (const signature of dismissed) {
      if (groups.has(signature)) continue
      const physical = `${REVIEW_DISMISSED_STORAGE_PREFIX}${signature}`
      store.setItem(physical, at)
      groups.set(signature, [{ physical, at: Date.now() }])
    }
    // The cap counts distinct signatures: an upgraded legacy key is the one
    // physical entry for its signature and is never written a second time.
    const keep = new Set(
      [...groups.entries()]
        .sort((left, right) => {
          const newest = (group: Array<{ at: number }>): number =>
            Math.max(...group.map((entry) => entry.at))
          return newest(right[1]) - newest(left[1])
        })
        .slice(0, MAX_DISMISSED)
        .map(([signature]) => signature),
    )
    for (const [signature, group] of groups) {
      if (!keep.has(signature)) {
        for (const entry of group) store.removeItem(entry.physical)
        continue
      }
      // Preserve the original key and timestamp; drop only a redundant copy.
      const survivor = group[0]
      if (survivor === undefined) continue
      store.setItem(survivor.physical, String(survivor.at))
      for (const entry of group.slice(1)) store.removeItem(entry.physical)
    }
  } catch {
    // Dismissal memory is optional; the mounted controls still hide the rows.
  }
}

/** Persist and notify every mounted control with the merged set. */
export function publishDismissed(dismissed: ReadonlySet<string>): void {
  const merged = mergeDismissed(dismissed)
  writeDismissed(merged)
  for (const listener of listeners) listener([...merged])
}

/** One mounted control's subscription to the shared dismissal set. */
export function subscribeDismissed(listener: (dismissed: readonly string[]) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** A cross-tab storage event applies the latest persisted set. */
export function dismissedFromStorageEvent(event: { key?: string | null }): string[] | undefined {
  const key = event.key
  if (key === null || key === REVIEW_DISMISSED_STORAGE_KEY) return readDismissed()
  if (key?.startsWith(REVIEW_DISMISSED_STORAGE_PREFIX)) return readDismissed()
  return undefined
}
