/**
 * The watcher-to-dispatch batch boundary: one automatic start per unit per
 * debounced scan. A scan's claims live until every queued path of that scan has
 * been evaluated, so a later path cannot claim the same unit again while an
 * earlier path of the same scan may still be dispatching.
 */
export interface BatchClaims {
  /** Count one watcher path queued for a batch before its evaluation starts. */
  begin(workspace: string, batch: number | undefined): void
  /** Release a batch's claims once every queued path of it has run. */
  finish(workspace: string, batch: number | undefined): void
  /** Take the unit's claim for this batch; false when it already started in it. */
  claim(workspace: string, definition: string, unitKey: string, batch: number | undefined): boolean
}

export function createBatchClaims(): BatchClaims {
  const pending = new Map<string, number>()
  const claims = new Map<string, number>()
  const slot = (workspace: string, batch: number): string => `${workspace}\u0000${String(batch)}`
  const claimKey = (workspace: string, definition: string, unitKey: string): string =>
    `${workspace}\u0000${definition}\u0000${unitKey}`
  return {
    begin(workspace, batch) {
      if (batch === undefined) return
      const key = slot(workspace, batch)
      pending.set(key, (pending.get(key) ?? 0) + 1)
    },
    finish(workspace, batch) {
      if (batch === undefined) return
      const key = slot(workspace, batch)
      const left = (pending.get(key) ?? 1) - 1
      if (left > 0) {
        pending.set(key, left)
        return
      }
      pending.delete(key)
      for (const [claimedKey, claimedBatch] of claims) {
        if (claimedBatch === batch && claimedKey.startsWith(`${workspace}\u0000`)) {
          claims.delete(claimedKey)
        }
      }
    },
    claim(workspace, definition, unitKey, batch) {
      if (batch === undefined) return true
      const key = claimKey(workspace, definition, unitKey)
      if (claims.get(key) === batch) return false
      claims.set(key, batch)
      return true
    },
  }
}
