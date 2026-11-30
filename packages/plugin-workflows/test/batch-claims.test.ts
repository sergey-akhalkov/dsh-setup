import { describe, expect, it } from 'vitest'
import { createBatchClaims } from '../src/host/batch-claims.ts'

describe('watcher batch claims', () => {
  it('starts one unit once per scan and allows a later scan again', () => {
    const claims = createBatchClaims()
    claims.begin('ws', 3)
    expect(claims.claim('ws', 'task-review', 'change:auth', 3)).toBe(true)
    // The second path of the same scan selects the same unit: no second start.
    expect(claims.claim('ws', 'task-review', 'change:auth', 3)).toBe(false)
    claims.finish('ws', 3)
    // A later scan may start the unit again.
    claims.begin('ws', 4)
    expect(claims.claim('ws', 'task-review', 'change:auth', 4)).toBe(true)
    claims.finish('ws', 4)
  })

  it('keeps a scan claim until its last queued path has run', () => {
    const claims = createBatchClaims()
    claims.begin('ws', 7)
    claims.begin('ws', 7)
    expect(claims.claim('ws', 'task-review', 'change:auth', 7)).toBe(true)
    // The first path finishes while the second is still queued: the claim stays.
    claims.finish('ws', 7)
    expect(claims.claim('ws', 'task-review', 'change:auth', 7)).toBe(false)
    claims.finish('ws', 7)
    expect(claims.claim('ws', 'task-review', 'change:auth', 7)).toBe(true)
  })

  it('keeps one workspace and batch apart from another', () => {
    const claims = createBatchClaims()
    claims.begin('ws-a', 1)
    claims.begin('ws-b', 1)
    expect(claims.claim('ws-a', 'task-review', 'change:auth', 1)).toBe(true)
    expect(claims.claim('ws-b', 'task-review', 'change:auth', 1)).toBe(true)
    // A finish in one workspace never releases the other's claim.
    claims.finish('ws-a', 1)
    expect(claims.claim('ws-b', 'task-review', 'change:auth', 1)).toBe(false)
    claims.finish('ws-b', 1)
  })

  it('keeps overlapping batches of one workspace independent', () => {
    const claims = createBatchClaims()
    claims.begin('ws', 7)
    claims.begin('ws', 8)
    expect(claims.claim('ws', 'task-review', 'change:auth', 7)).toBe(true)
    expect(claims.claim('ws', 'task-review', 'change:auth', 8)).toBe(true)
    // A finished batch 8 cannot release batch 7's claim.
    claims.finish('ws', 8)
    expect(claims.claim('ws', 'task-review', 'change:auth', 7)).toBe(false)
    claims.finish('ws', 7)
    expect(claims.claim('ws', 'task-review', 'change:auth', 7)).toBe(true)
  })
})
