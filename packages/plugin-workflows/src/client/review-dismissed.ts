import { MAX_DISMISSED, parseDismissed, serializeDismissed } from './review-panel-view.ts'

/**
 * The review panel's dismissal store: the persisted run-id+status signatures and
 * the live subscribers, so two mounted header controls stay in sync and a second
 * tab's write is merged rather than overwritten. Storage access is guarded: a
 * blocked or absent store keeps the in-memory value.
 */

export const REVIEW_DISMISSED_STORAGE_KEY = 'dsh-setup-workflows-reviews-dismissed'

const listeners = new Set<(dismissed: readonly string[]) => void>()

function storage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage
  } catch {
    return undefined
  }
}

/** The persisted signatures, oldest first; a malformed or blocked store reads empty. */
export function readDismissed(): string[] {
  try {
    return parseDismissed(storage()?.getItem(REVIEW_DISMISSED_STORAGE_KEY))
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

function writeDismissed(dismissed: ReadonlySet<string>): void {
  try {
    storage()?.setItem(REVIEW_DISMISSED_STORAGE_KEY, serializeDismissed(dismissed))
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
  return event.key === null || event.key === REVIEW_DISMISSED_STORAGE_KEY
    ? readDismissed()
    : undefined
}
