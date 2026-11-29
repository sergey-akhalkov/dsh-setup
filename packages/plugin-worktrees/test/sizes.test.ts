import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  aggregateSizes,
  measureCheckout,
  measureWorkspace,
  SizeCache,
  type SizeMeasurement,
} from '../src/host/sizes.ts'

const temporary: string[] = []

afterAll(async () => {
  await Promise.all(
    temporary
      .splice(0)
      .map((directory) =>
        rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }).catch(
          () => undefined,
        ),
      ),
  )
})

async function container(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  temporary.push(directory)
  return directory
}

async function file(path: string, bytes: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, Buffer.alloc(bytes, 0x61))
}

describe('bounded size scan', () => {
  it('sums every regular file without following a link outside the checkout', async ({ skip }) => {
    const root = join(await container('worktrees-sizes-'), 'checkout')
    await file(join(root, 'a.txt'), 10)
    await file(join(root, 'nested', 'b.txt'), 20)
    const outside = join(root, '..', 'outside')
    await file(join(outside, 'big.txt'), 4096)
    try {
      await symlink(outside, join(root, 'linked'), 'dir')
    } catch {
      // Symlink creation needs a privilege this machine may not grant.
      skip()
      return
    }
    const measurement = await measureCheckout({ root })
    expect(measurement.partial).toBe(false)
    expect(measurement.bytes).toBe(30)
    expect(measurement.reason).toBeUndefined()
  })

  it('reports a stopped scan as partial with the reason, never zero', async () => {
    const root = join(await container('worktrees-sizes-'), 'checkout')
    for (let index = 0; index < 4; index += 1) {
      await file(join(root, `f-${String(index)}.txt`), 10)
    }
    const limited = await measureCheckout({ root, maxFiles: 2 })
    expect(limited.partial).toBe(true)
    expect(limited.bytes).toBeGreaterThan(0)
    expect(limited.reason).toContain('more than 2 files')

    let tick = 0
    const timed = await measureCheckout({
      root,
      maxElapsedMs: 500,
      now: () => {
        tick += 1000
        return tick
      },
    })
    expect(timed.partial).toBe(true)
    expect(timed.reason).toContain('took longer than')
  })

  it('stops a parent scan at another registered checkout root', async () => {
    const containerRoot = await container('worktrees-sizes-')
    const parent = join(containerRoot, 'parent')
    const child = join(parent, 'nested', 'child')
    await file(join(parent, 'parent.txt'), 100)
    await file(join(child, 'child.txt'), 700)
    const parentOnly = await measureCheckout({ root: parent, excludeRoots: [child] })
    expect(parentOnly.partial).toBe(false)
    expect(parentOnly.bytes).toBe(100)
  })
})

describe('size cache and workspace sums', () => {
  it('keeps the last value until a rescan replaces it', async () => {
    const root = join(await container('worktrees-sizes-'), 'checkout')
    await file(join(root, 'a.txt'), 10)
    const cache = new SizeCache(() => 1_000)
    const cached: SizeMeasurement = { bytes: 999, measuredAt: 900, partial: false }
    cache.set(root, cached)
    expect(cache.get(root)).toEqual(cached)

    const reused = await measureWorkspace([{ path: root }], cache)
    expect(reused.get(root)?.bytes).toBe(999)

    const rescanned = await measureWorkspace([{ path: root }], cache, { rescan: true })
    expect(rescanned.get(root)?.bytes).toBe(10)
    expect(cache.get(root)?.bytes).toBe(10)
  })

  it('sums linked checkouts once and excludes the primary from the total', async () => {
    const containerRoot = await container('worktrees-sizes-')
    const primary = join(containerRoot, 'primary')
    const lane = join(containerRoot, 'lane')
    await file(join(primary, 'primary.txt'), 100)
    await file(join(lane, 'lane.txt'), 250)
    // The lane is nested inside the primary's tree for this fixture so the
    // primary scan must stop at the registered lane root.
    const nestedLane = join(primary, 'checkouts', 'lane')
    await file(join(nestedLane, 'lane.txt'), 250)
    const cache = new SizeCache(() => 1_000)
    const measured = await measureWorkspace(
      [{ path: primary }, { path: lane }, { path: nestedLane }],
      cache,
      { rescan: true },
    )
    expect(measured.get(primary)?.bytes).toBe(100)
    expect(measured.get(nestedLane)?.bytes).toBe(250)
    const total = aggregateSizes([measured.get(lane), measured.get(nestedLane)])
    expect(total?.bytes).toBe(500)
    expect(total?.partial).toBe(false)
  })

  it('makes an aggregate partial when one measurement is partial', () => {
    const total = aggregateSizes([
      { bytes: 100, measuredAt: 1, partial: false },
      { bytes: 200, measuredAt: 2, partial: true, reason: 'permission denied' },
      undefined,
    ])
    expect(total?.bytes).toBe(300)
    expect(total?.partial).toBe(true)
    expect(total?.reason).toContain('permission denied')
    expect(total?.reason).toContain('not measured')
    expect(total?.measuredAt).toBe(2)
    // A checkout that was never measured leaves no timestamp to publish.
    expect(aggregateSizes([undefined])).toBeUndefined()
    // A failed attempt is a real attempt: its time and reason are preserved.
    const failedAttempt = aggregateSizes([
      { bytes: null, measuredAt: 4_321, partial: true, reason: 'permission denied' },
      undefined,
    ])
    expect(failedAttempt?.bytes).toBeNull()
    expect(failedAttempt?.measuredAt).toBe(4_321)
    expect(failedAttempt?.reason).toContain('permission denied')
  })
})

describe('size retention and boundaries', () => {
  it('keeps the last complete value when a rescan fails', async () => {
    const root = join(await container('worktrees-sizes-'), 'checkout')
    await file(join(root, 'a.txt'), 123)
    const cache = new SizeCache(() => 1_000)
    const first = await measureWorkspace([{ path: root }], cache, {
      now: () => 1_000,
      rescan: true,
    })
    expect(first.get(root)?.bytes).toBe(123)
    await rm(root, { recursive: true, force: true })
    const rescanned = await measureWorkspace([{ path: root }], cache, {
      now: () => 2_000,
      rescan: true,
    })
    expect(rescanned.get(root)?.bytes).toBe(123)
    expect(rescanned.get(root)?.partial).toBe(true)
    expect(rescanned.get(root)?.reason).toContain('root')
    expect(cache.raw(root)?.bytes).toBeNull()
  })

  it('reports an unknown byte count when a scan stops before any file', async () => {
    const root = join(await container('worktrees-sizes-'), 'checkout')
    await file(join(root, 'a.txt'), 10)
    const measurement = await measureCheckout({ root, maxElapsedMs: 0 })
    expect(measurement.partial).toBe(true)
    expect(measurement.bytes).toBeNull()
    expect(measurement.reason).toContain('took longer than')
  })

  it('refuses a checkout whose ancestors resolve through a link', async ({ skip }) => {
    const containerRoot = await container('worktrees-sizes-')
    const real = join(containerRoot, 'real')
    await file(join(real, 'checkout', 'a.txt'), 10)
    const linked = join(containerRoot, 'linked')
    try {
      await symlink(real, linked, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      skip()
      return
    }
    const measurement = await measureCheckout({ root: join(linked, 'checkout') })
    expect(measurement.bytes).toBeNull()
    expect(measurement.partial).toBe(true)
    expect(measurement.reason).toContain('above it')
  })

  it('clears every cached measurement for a replaced repository', () => {
    const cache = new SizeCache(() => 1_000)
    cache.set('/repo/checkout', { bytes: 10, measuredAt: 1_000, partial: false })
    cache.clear()
    expect(cache.get('/repo/checkout')).toBeUndefined()
  })

  it('reports an unknown byte count when a checkout root is missing', async () => {
    const root = join(await container('worktrees-sizes-'), 'missing')
    const measurement = await measureCheckout({ root })
    expect(measurement.bytes).toBeNull()
    expect(measurement.partial).toBe(true)
    expect(measurement.reason).toBeDefined()
  })

  it('refuses a checkout root that resolves through a link', async ({ skip }) => {
    const containerRoot = await container('worktrees-sizes-')
    const real = join(containerRoot, 'real')
    await file(join(real, 'a.txt'), 10)
    const linked = join(containerRoot, 'linked')
    try {
      await symlink(real, linked, 'dir')
    } catch {
      skip()
      return
    }
    const measurement = await measureCheckout({ root: linked })
    expect(measurement.bytes).toBeNull()
    expect(measurement.partial).toBe(true)
    expect(measurement.reason).toContain('link')
  })

  it('excludes a nested checkout owned by another known workspace', async () => {
    const containerRoot = await container('worktrees-sizes-')
    const parent = join(containerRoot, 'parent')
    const other = join(parent, 'nested', 'child')
    await file(join(parent, 'parent.txt'), 100)
    await file(join(other, 'child.txt'), 700)
    const cache = new SizeCache(() => 1_000)
    const measured = await measureWorkspace([{ path: parent }], cache, {
      now: () => 1_000,
      rescan: true,
      extraRoots: [other],
    })
    expect(measured.get(parent)?.bytes).toBe(100)
    expect(measured.get(parent)?.partial).toBe(false)
  })
})
