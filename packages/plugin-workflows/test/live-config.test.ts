import type { Volatile } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { Config } from '../src/host/index.ts'
import { resolveReviewQueue, resolveReviewTimeoutSource } from '../src/host/review.ts'
import { retryDelayMs } from '../src/host/review-queue.ts'

/**
 * The review budget and timeout are Schema volatile references read per
 * admission, retry, and attempt, so a settings edit needs no remount.
 */

/** A mutable reference with the Schema volatile protocol. */
function reference<T>(read: () => T): Volatile<T> {
  return { get: read } as unknown as Volatile<T>
}

/** Whether each nearest volatile node addresses a design-table field. */
function volatilePaths(envelope: { uid: number; refs: Record<string, unknown> }): string[] {
  const paths: string[] = []
  const walk = (ref: unknown, path: string[]): void => {
    const node = envelope.refs[String(ref)] as
      | { meta?: { volatile?: boolean }; dict?: Record<string, unknown> }
      | undefined
    if (node === undefined) return
    if (node.meta?.volatile === true) {
      paths.push(path.join('.'))
      return
    }
    for (const [key, child] of Object.entries(node.dict ?? {})) walk(child, [...path, key])
  }
  walk(envelope.uid, [])
  return paths.sort()
}

describe('volatile review budget', () => {
  it('re-reads maxAttempts, baseDelayMs, and maxDelayMs per retry decision', () => {
    let maxAttempts = 1
    let baseDelayMs = 100
    let maxDelayMs = 1_000
    const limits = resolveReviewQueue({
      enabled: true,
      maxAttempts: reference(() => maxAttempts),
      baseDelayMs: reference(() => baseDelayMs),
      maxDelayMs: reference(() => maxDelayMs),
    })
    expect([limits.maxAttempts, limits.baseDelayMs, limits.maxDelayMs]).toEqual([1, 100, 1_000])
    expect(retryDelayMs(1, limits, undefined, () => 1)).toBe(100)
    maxAttempts = 5
    baseDelayMs = 200
    maxDelayMs = 500
    expect([limits.maxAttempts, limits.baseDelayMs, limits.maxDelayMs]).toEqual([5, 200, 500])
    expect(retryDelayMs(1, limits, undefined, () => 1)).toBe(200)
    expect(retryDelayMs(10, limits, undefined, () => 1)).toBe(500)
  })

  it('re-reads the reviewer timeout on every attempt', () => {
    let review = 600_000
    const timeout = resolveReviewTimeoutSource({ review: reference(() => review) })
    expect(timeout()).toBe(600_000)
    review = 1_800_000
    expect(timeout()).toBe(1_800_000)
  })
})

describe('standalone projection', () => {
  const projected = volatilePaths(
    Config.toJSON() as unknown as { uid: number; refs: Record<string, unknown> },
  )

  it('projects exactly the four live fields without the setup bundle', () => {
    expect(projected).toEqual([
      'reviewQueue.baseDelayMs',
      'reviewQueue.maxAttempts',
      'reviewQueue.maxDelayMs',
      'timeouts.review',
    ])
  })

  it('never projects the mirror or structural fields', () => {
    for (const excluded of [
      'allowIntent',
      'maxRuns',
      'checkpointApplicability.minToolCalls',
      'checkpointApplicability.requireWrite',
      'checkpointApplicability.bottleneckAge',
      'checkpointApplicability.stepInterval',
      'checkpointApplicability.enforceParallel',
      'verify.commands',
      'verify.maxBlocks',
      'reviewers',
      'reviewQueue.enabled',
      'reviewQueue.concurrency',
      'reviewQueue.maxQueued',
      'reviewQueue.waitTimeoutMs',
    ]) {
      expect(projected).not.toContain(excluded)
    }
  })
})
