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
    // A normalized signature may still have several physical keys during the
    // upgrade; its newest timestamp is the one the cap ranks.
    const newest = new Map<string, number>()
    for (const entry of readEntries(store)) {
      const previous = newest.get(entry.signature)
      newest.set(entry.signature, previous === undefined ? entry.at : Math.max(previous, entry.at))
    }
    const ordered = [...newest.entries()]
      .sort((left, right) => left[1] - right[1])
      .map(([signature]) => signature)
    const legacyOnly = legacy.filter((signature) => !newest.has(signature))
    return [...legacyOnly, ...ordered].slice(-MAX_DISMISSED)
  } catch {
    return []
  }
}

/** Merge the latest persisted signatures with this control's set, newest last, capped. */
export function mergeDismissed(
  current: ReadonlySet<string>,
  persisted: readonly string[] = readDismissed(),
  /** Settled signatures the feed still carries: kept ahead of older dismissals. */
  priority: ReadonlySet<string> = new Set(),
): Set<string> {
  const merged = [...new Set([...persisted, ...current])]
  // A dismissal of a row the feed still shows wins over an older dismissal whose
  // row the bounded feed dropped: only the latter can be evicted safely.
  const preferred = merged.filter((signature) => priority.has(signature))
  const rest = merged.filter((signature) => !priority.has(signature))
  const room = Math.max(0, MAX_DISMISSED - preferred.length)
  return new Set([...rest.slice(Math.max(0, rest.length - room)), ...preferred])
}

/** Keep every existing entry's timestamp so the oldest signatures prune first. */
function writeDismissed(
  dismissed: ReadonlySet<string>,
  priority: ReadonlySet<string> = new Set(),
): string[] {
  try {
    const store = storage()
    if (store === undefined) return [...dismissed].slice(-MAX_DISMISSED)
    const at = String(Date.now())
    const known = new Set(readEntries(store).map((entry) => entry.signature))
    for (const signature of dismissed) {
      if (known.has(signature)) continue
      store.setItem(`${REVIEW_DISMISSED_STORAGE_PREFIX}${signature}`, at)
    }
    // A concurrent tab's key can land between the snapshot and these writes, so
    // the cap counts every persisted key, not just the pre-write snapshot.
    const groups = new Map<string, Array<{ physical: string; at: number }>>()
    for (const entry of readEntries(store)) {
      const group = groups.get(entry.signature) ?? []
      group.push({ physical: entry.physical, at: entry.at })
      groups.set(entry.signature, group)
    }
    // The cap counts distinct signatures by their newest timestamp; an upgraded
    // legacy key is the one physical entry for its signature and is never
    // written a second time.
    const ranked = [...groups.entries()]
      .map(([signature, group]) => ({
        signature,
        newest: Math.max(...group.map((entry) => entry.at)),
      }))
      .sort((left, right) => right.newest - left.newest)
    // A dismissal of a row the feed still shows outranks an older dismissal of
    // a row the bounded feed dropped: evicting the latter cannot uncover a row.
    const preferred = ranked.filter((entry) => priority.has(entry.signature))
    const rest = ranked.filter((entry) => !priority.has(entry.signature))
    const keep = [...preferred, ...rest.slice(0, Math.max(0, MAX_DISMISSED - preferred.length))]
      .slice(0, MAX_DISMISSED)
      .sort((left, right) => right.newest - left.newest)
    const keepSet = new Set(keep.map((entry) => entry.signature))
    for (const [signature, group] of groups) {
      if (!keepSet.has(signature)) {
        for (const entry of group) store.removeItem(entry.physical)
        continue
      }
      // Keep the newest physical key for this signature; drop duplicates. Never
      // rewrite the survivor: a key another tab evicted after this snapshot was
      // ranked would otherwise come back.
      const survivor = group.reduce((best, entry) => (entry.at > best.at ? entry : best))
      for (const entry of group) {
        if (entry.physical !== survivor.physical) store.removeItem(entry.physical)
      }
    }
    return keep.map((entry) => entry.signature).reverse()
  } catch {
    // Dismissal memory is optional; the mounted controls still hide the rows.
    return [...dismissed].slice(-MAX_DISMISSED)
  }
}

/** Persist and notify every mounted control with the set storage retained. */
export function publishDismissed(
  dismissed: ReadonlySet<string>,
  priority: ReadonlySet<string> = new Set(),
): void {
  const merged = mergeDismissed(dismissed, readDismissed(), priority)
  const kept = writeDismissed(merged, priority)
  for (const listener of listeners) listener([...kept])
}

/**
 * Replace a legacy unitless settled dismissal with the unit-specific key it
 * unambiguously identifies, so a later phase of the same run cannot resurrect
 * the dismissed one.
 */
export function migrateDismissed(from: string, to: string): void {
  try {
    const store = storage()
    if (store === undefined) return
    const persisted = new Set(readDismissed())
    if (!persisted.delete(from)) return
    persisted.add(to)
    // Keep the original eviction order: a per-signature key's timestamp, or
    // the oldest position for a whole-list entry.
    const perKeyAt = readEntries(store).find((entry) => entry.signature === from)?.at
    const legacyList = parseDismissed(store.getItem(REVIEW_DISMISSED_STORAGE_KEY))
    const inLegacyList = legacyList.map(normalizeDismissedSignature).includes(from)
    const listIndex = legacyList.map(normalizeDismissedSignature).indexOf(from)
    const legacyAt = perKeyAt ?? (inLegacyList ? Math.max(0, listIndex) : Date.now())
    // The legacy list is oldest-first; give every remaining list entry its own
    // physical key with that position, so a later migration cannot re-time it.
    legacyList.forEach((signature, index) => {
      const normalized = normalizeDismissedSignature(signature)
      if (normalized === from) return
      if (!readEntries(store).some((entry) => entry.signature === normalized)) {
        store.setItem(`${REVIEW_DISMISSED_STORAGE_PREFIX}${normalized}`, String(index))
      }
    })
    // Write the replacement first: a rejected write leaves the legacy entry.
    store.setItem(`${REVIEW_DISMISSED_STORAGE_PREFIX}${to}`, String(legacyAt))
    if (legacyList.length > 0) {
      const remaining = legacyList
        .map(normalizeDismissedSignature)
        .filter((entry) => entry !== from)
      if (remaining.length === 0) store.removeItem(REVIEW_DISMISSED_STORAGE_KEY)
      else store.setItem(REVIEW_DISMISSED_STORAGE_KEY, JSON.stringify(remaining))
    }
    for (const entry of readEntries(store)) {
      if (entry.signature === from) store.removeItem(entry.physical)
    }
    const kept = writeDismissed(persisted)
    for (const listener of listeners) listener([...kept])
  } catch {
    // Dismissal memory is optional; a failed migration keeps the row visible.
  }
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
