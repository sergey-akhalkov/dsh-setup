import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Volatile } from '@deepseek-ai/cordis'
import { Config } from '@dsh-setup/plugin-workflows'
import { describe, expect, it } from 'vitest'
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

  it('enforces the consumer bounds and rejects explicit null', () => {
    const bounded = Config({
      reviewQueue: { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 },
      timeouts: { review: 1_000 },
    })
    expect(bounded.reviewQueue.maxAttempts.get()).toBe(1)
    expect(bounded.reviewQueue.baseDelayMs.get()).toBe(0)
    expect(bounded.timeouts.review.get()).toBe(1_000)
    for (const [config, pattern] of [
      [{ reviewQueue: { maxAttempts: 0 } }, /reviewQueue\.maxAttempts/u],
      [{ reviewQueue: { maxAttempts: 11 } }, /reviewQueue\.maxAttempts/u],
      [{ reviewQueue: { baseDelayMs: -1 } }, /reviewQueue\.baseDelayMs/u],
      [{ timeouts: { review: 999 } }, /timeouts\.review/u],
      [{ timeouts: { review: 3_600_001 } }, /timeouts\.review/u],
    ] as const) {
      expect(() => Config(config as never)).toThrow(pattern)
    }
    expect(() => Config({ reviewQueue: { maxAttempts: null } } as never)).toThrow(
      /must not be null/u,
    )
    expect(() => Config({ timeouts: { review: null } } as never)).toThrow(/must not be null/u)
    const omitted = Config({})
    expect(omitted.reviewQueue.maxAttempts.get()).toBe(resolveReviewQueue({}).maxAttempts)
    expect(omitted.timeouts.review.get()).toBe(resolveReviewTimeoutSource({})())
  })
})

describe('standalone projection', () => {
  const packageDir = fileURLToPath(new URL('..', import.meta.url))
  const projected = volatilePaths(
    Config.toJSON() as unknown as { uid: number; refs: Record<string, unknown> },
  )

  function dependencyRoot(name: string): string {
    const require = createRequire(join(packageDir, 'package.json'))
    let directory = dirname(require.resolve(name))
    for (;;) {
      if (existsSync(join(directory, 'package.json'))) return directory
      const parent = dirname(directory)
      if (parent === directory) throw new Error(`no package root for ${name}`)
      directory = parent
    }
  }

  /** Load the built package with only its declared runtime dependencies. */
  async function loadInstalled(): Promise<typeof import('@dsh-setup/plugin-workflows')> {
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
    }
    const fixture = mkdtempSync(join(tmpdir(), 'workflows-install-'))
    try {
      cpSync(join(packageDir, 'lib'), join(fixture, 'lib'), { recursive: true })
      for (const dependency of Object.keys(manifest.dependencies ?? {})) {
        const target = join(fixture, 'node_modules', ...dependency.split('/'))
        mkdirSync(dirname(target), { recursive: true })
        symlinkSync(dependencyRoot(dependency), target, 'junction')
      }
      return (await import(
        pathToFileURL(join(fixture, 'lib', 'index.js')).href
      )) as typeof import('@dsh-setup/plugin-workflows')
    } finally {
      rmSync(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  }

  it('projects exactly the four live fields without the setup bundle', () => {
    expect(projected).toEqual([
      'reviewQueue.baseDelayMs',
      'reviewQueue.maxAttempts',
      'reviewQueue.maxDelayMs',
      'timeouts.review',
    ])
  })

  it('loads from an isolated production-dependency fixture with the same projection', async () => {
    const installed = await loadInstalled()
    expect(
      volatilePaths(
        installed.Config.toJSON() as unknown as { uid: number; refs: Record<string, unknown> },
      ),
    ).toEqual(projected)
    expect(installed.Config({}).reviewQueue.maxAttempts.get()).toBe(
      resolveReviewQueue({}).maxAttempts,
    )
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
