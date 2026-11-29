import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { specDigest } from '../src/host/evidence.ts'
import { defaultGit, type GitRunner, ignoredForDigest } from '../src/host/git.ts'
import {
  changedInputPaths,
  createReviewSnapshot,
  discardReviewSnapshot,
  mergeReviewThread,
  readReviewThreadEntry,
  readReviewThreadSequence,
  reviewedInputs,
  reviewSnapshotName,
  signatureHash,
  startSnapshotLease,
  stopSnapshotLease,
  sweepReviewSnapshots,
  syncSnapshotLeaseSequence,
} from '../src/host/review-snapshot.ts'

const cleanups: Array<() => Promise<void>> = []
const SNAPSHOTS = join('.dsh', 'workflows', 'snapshots')
const SCRATCH = join('.dsh', 'workflows', 'scratch')

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function repository(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'workflows-snapshot-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'snapshot-test'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'snapshot@example.test'], { cwd: dir })
  return dir
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

function change(name: string, dir: string): { name: string; dir: string } {
  return { name, dir }
}

async function lifecycleFixture(runId: string): Promise<{
  dir: string
  snapshot: NonNullable<Awaited<ReturnType<typeof createReviewSnapshot>>>
}> {
  const dir = await repository()
  await writeFile(join(dir, '.gitignore'), '.dsh/\n')
  const changeDir = join(dir, 'openspec', 'changes', 'change-a')
  await mkdir(changeDir, { recursive: true })
  await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
  await writeFile(join(dir, 'a.txt'), 'a\n')
  const snapshot = await createReviewSnapshot(
    dir,
    change('change-a', changeDir),
    runId,
    defaultGit,
    new AbortController().signal,
  )
  if (snapshot === undefined) throw new Error('expected a review snapshot')
  return { dir, snapshot }
}

describe('git runner environment and stdin', () => {
  it('writes the payload to the child and closes stdin', async () => {
    const dir = await repository()
    const hash = (
      await defaultGit(['hash-object', '-w', '--stdin'], dir, undefined, undefined, 'payload\n')
    )
      .toString('utf8')
      .trim()
    expect(execFileSync('git', ['cat-file', '-p', hash], { cwd: dir }).toString('utf8')).toBe(
      'payload\n',
    )
  })

  it('closes stdin for an empty payload instead of waiting', async () => {
    const dir = await repository()
    const hash = (
      await defaultGit(['hash-object', '-w', '--stdin'], dir, undefined, undefined, Buffer.alloc(0))
    )
      .toString('utf8')
      .trim()
    expect(execFileSync('git', ['cat-file', '-p', hash], { cwd: dir }).toString('utf8')).toBe('')
  })

  it('merges the extra environment over the inherited one', async () => {
    const dir = await repository()
    const ident = (
      await defaultGit(['var', 'GIT_COMMITTER_IDENT'], dir, undefined, {
        GIT_COMMITTER_NAME: 'snapshot-env',
        GIT_COMMITTER_EMAIL: 'snapshot@example.test',
        GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
      })
    ).toString('utf8')
    expect(ident).toContain('snapshot-env')
    expect(ident).toContain('snapshot@example.test')
  })

  it('rejects when stdin delivery fails even if the child exits zero', async () => {
    const dir = await repository()
    const payload = 'x'.repeat(8 * 1024 * 1024)
    await expect(defaultGit(['version'], dir, undefined, undefined, payload)).rejects.toThrow(
      /stdin/,
    )
  })

  it('runs a command that ignores stdin', async () => {
    const dir = await repository()
    const inside = (await defaultGit(['rev-parse', '--is-inside-work-tree'], dir))
      .toString('utf8')
      .trim()
    expect(inside).toBe('true')
  })
})

describe('review snapshot', () => {
  it('captures the exact review input set and the frozen change directory', async () => {
    const dir = await repository()
    await writeFile(
      join(dir, '.gitignore'),
      'ignored.txt\ntracked-ignored.txt\nnew-ignored.txt\n.dsh/\n.tmp/\nbuild/\n',
    )
    await mkdir(join(dir, 'src'))
    await writeFile(join(dir, 'src', 'kept.txt'), 'v1\n')
    await writeFile(join(dir, 'flags.txt'), 'v1\n')
    await writeFile(join(dir, 'tracked-ignored.txt'), 'tracked\n')
    await writeFile(join(dir, 'new-ignored.txt'), 'staged\n')
    await writeFile(join(dir, 'ignored.txt'), 'ignored\n')
    git(dir, ['add', '.gitignore', 'src/kept.txt', 'flags.txt'])
    git(dir, ['add', '-f', 'tracked-ignored.txt'])
    git(dir, ['commit', '-qm', 'base'])

    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    await writeFile(join(changeDir, 'spec.md'), '# spec\n')
    git(dir, ['add', 'openspec'])
    git(dir, ['commit', '-qm', 'change'])
    await rm(join(changeDir, 'spec.md'))
    await writeFile(join(changeDir, 'design.md'), '# design\n')

    await mkdir(join(dir, '.dsh'), { recursive: true })
    await writeFile(join(dir, '.dsh', 'tracked.txt'), 'scratch\n')
    await mkdir(join(dir, '.tmp'), { recursive: true })
    await writeFile(join(dir, '.tmp', 'tracked.txt'), 'temp\n')
    git(dir, ['add', '-f', '.dsh/tracked.txt', '.tmp/tracked.txt'])
    git(dir, ['commit', '-qm', 'scratch'])

    // Staged after every commit, so it is in the index and absent from HEAD.
    git(dir, ['add', '-f', 'new-ignored.txt'])
    // Both fixtures really match an ignore rule, and the working tree is newer
    // than the index so the assertions prove the snapshot used the worktree.
    git(dir, ['check-ignore', '-q', '--no-index', 'tracked-ignored.txt'])
    git(dir, ['check-ignore', '-q', '--no-index', 'new-ignored.txt'])
    await writeFile(join(dir, 'tracked-ignored.txt'), 'tracked working\n')
    await writeFile(join(dir, 'new-ignored.txt'), 'staged working\n')

    git(dir, ['update-index', '--assume-unchanged', 'flags.txt'])
    await writeFile(join(dir, 'flags.txt'), 'working\n')
    await writeFile(join(dir, 'src', 'kept.txt'), 'v2\n')
    await writeFile(join(dir, 'src', 'new.txt'), 'new\n')
    await writeFile(join(dir, 'ignored.txt'), 'changed\n')
    const statusBefore = git(dir, ['status', '--porcelain', '-z'])

    const snapshot = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      'run-a',
      defaultGit,
      new AbortController().signal,
    )
    if (snapshot === undefined) throw new Error('expected a review snapshot')

    expect(await readFile(join(snapshot.worktree, 'src', 'kept.txt'), 'utf8')).toBe('v2\n')
    expect(await readFile(join(snapshot.worktree, 'src', 'new.txt'), 'utf8')).toBe('new\n')
    expect(await readFile(join(snapshot.worktree, 'flags.txt'), 'utf8')).toBe('working\n')
    expect(await readFile(join(snapshot.worktree, 'tracked-ignored.txt'), 'utf8')).toBe(
      'tracked working\n',
    )
    expect(await readFile(join(snapshot.worktree, 'new-ignored.txt'), 'utf8')).toBe(
      'staged working\n',
    )
    await expect(readFile(join(snapshot.worktree, 'ignored.txt'))).rejects.toThrow()
    await expect(readFile(join(snapshot.worktree, '.dsh', 'tracked.txt'))).rejects.toThrow()
    await expect(readFile(join(snapshot.worktree, '.tmp', 'tracked.txt'))).rejects.toThrow()
    expect(await readFile(join(snapshot.changeDir, 'design.md'), 'utf8')).toBe('# design\n')
    expect(await readFile(join(snapshot.changeDir, 'tasks.md'), 'utf8')).toContain('1.1')
    await expect(readFile(join(snapshot.changeDir, 'spec.md'))).rejects.toThrow()
    expect(git(dir, ['status', '--porcelain', '-z'])).toBe(statusBefore)
    expect(git(dir, ['ls-files', '-v', 'flags.txt']).startsWith('h')).toBe(true)

    await discardReviewSnapshot(dir, 'run-a', defaultGit)
    await expect(readFile(join(snapshot.worktree, 'src', 'kept.txt'))).rejects.toThrow()
  })

  it('excludes case-variant harness and scratch paths from reviewed inputs and digests', async () => {
    // The comparison is path-string based here: CI runs on a case-insensitive
    // filesystem, where `.DSH` and `.dsh` are one directory, so the strings are
    // the only way to pin the Windows behavior on every platform.
    expect(ignoredForDigest('.DSH/workflows/review-threads.json')).toBe(true)
    expect(ignoredForDigest('.TMP/scratch')).toBe(true)
    expect(ignoredForDigest('.tmp-workspace/checkout/a.ts')).toBe(true)
    expect(ignoredForDigest('src/kept.txt')).toBe(false)

    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    const before = await specDigest(changeDir)
    // Nested harness/scratch state under the change directory is not change
    // input, exactly as the frozen copy excludes it.
    await mkdir(join(changeDir, '.dsh'), { recursive: true })
    await writeFile(join(changeDir, '.dsh', 'threads.json'), '{"threads":[]}\n')
    await mkdir(join(changeDir, '.tmp'), { recursive: true })
    await writeFile(join(changeDir, '.tmp', 'scratch.txt'), 'scratch\n')
    await mkdir(join(changeDir, '.tmp-workspace'), { recursive: true })
    await writeFile(join(changeDir, '.tmp-workspace', 'copy.txt'), 'copy\n')
    expect(await specDigest(changeDir)).toBe(before)
  })

  it('snapshots an unborn repository without an index', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    await writeFile(join(dir, 'a.txt'), 'a\n')

    const snapshot = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      'run-b',
      defaultGit,
      new AbortController().signal,
    )
    if (snapshot === undefined) throw new Error('expected a review snapshot')
    expect(await readFile(join(snapshot.worktree, 'a.txt'), 'utf8')).toBe('a\n')
    expect(await readFile(join(snapshot.changeDir, 'tasks.md'), 'utf8')).toContain('1.1')
    await discardReviewSnapshot(dir, 'run-b', defaultGit)
  })

  it('ignores .dsh automatically through the local exclude', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), 'ignored.txt\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    const reasons: string[] = []
    const first = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      'run-c',
      defaultGit,
      new AbortController().signal,
      undefined,
      (value) => {
        reasons.push(value)
      },
    )
    if (first === undefined) throw new Error(`expected a snapshot: ${reasons.join(' ')}`)
    await discardReviewSnapshot(dir, 'run-c', defaultGit)
    const exclude = join(dir, '.git', 'info', 'exclude')
    const listed = async (): Promise<number> =>
      (await readFile(exclude, 'utf8')).split(/\r?\n/u).filter((line) => line.trim() === '.dsh/')
        .length
    expect(await listed()).toBe(1)
    // A second build reuses the single rule instead of appending it again.
    const second = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      'run-c',
      defaultGit,
      new AbortController().signal,
    )
    if (second === undefined) throw new Error('expected a second snapshot')
    expect(await listed()).toBe(1)
    await discardReviewSnapshot(dir, 'run-c', defaultGit)
  })

  it('falls back when the change directory is outside the repository', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const outside = await mkdtemp(join(tmpdir(), 'workflows-outside-'))
    cleanups.push(() => rm(outside, { recursive: true, force: true }))
    await writeFile(join(outside, 'tasks.md'), '- [x] 1.1 Task\n')
    let reason: string | undefined
    const snapshot = await createReviewSnapshot(
      dir,
      change('change-a', outside),
      'run-d',
      defaultGit,
      new AbortController().signal,
      undefined,
      (value) => {
        reason = value
      },
    )
    expect(snapshot).toBeUndefined()
    expect(reason).toContain('outside the repository')
  })

  it('reports a snapshot build failure once', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    let reason: string | undefined
    let calls = 0
    const failingGit: typeof defaultGit = async (args, cwd, signal, env, stdin) => {
      if (args[0] === 'write-tree') throw new Error('injected write-tree failure')
      return defaultGit(args, cwd, signal, env, stdin)
    }
    const snapshot = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      'run-e',
      failingGit,
      new AbortController().signal,
      undefined,
      (value) => {
        calls += 1
        reason = value
      },
    )
    expect(snapshot).toBeUndefined()
    expect(calls).toBe(1)
    expect(reason).toContain('could not be built')
  })

  it('resolves the repository through a linked checkout path', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    await writeFile(join(dir, 'a.txt'), 'a\n')
    const parent = await mkdtemp(join(tmpdir(), 'workflows-linked-'))
    cleanups.push(() => rm(parent, { recursive: true, force: true }))
    const linked = join(parent, 'repo')
    await symlink(dir, linked, process.platform === 'win32' ? 'junction' : 'dir')
    const snapshot = await createReviewSnapshot(
      linked,
      change('change-a', join(linked, 'openspec', 'changes', 'change-a')),
      'run-linked-path',
      defaultGit,
      new AbortController().signal,
    )
    if (snapshot === undefined) {
      throw new Error('expected a review snapshot through a linked path')
    }
    expect(await readFile(join(snapshot.worktree, 'a.txt'), 'utf8')).toBe('a\n')
    await discardReviewSnapshot(linked, 'run-linked-path', defaultGit)
  })

  it('falls back when the change directory links outside the repository', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const outside = await mkdtemp(join(tmpdir(), 'workflows-outside-link-'))
    cleanups.push(() => rm(outside, { recursive: true, force: true }))
    const outsideChange = join(outside, 'change-a')
    await mkdir(outsideChange, { recursive: true })
    await writeFile(join(outsideChange, 'tasks.md'), '- [x] 1.1 Task\n')
    await mkdir(join(dir, 'openspec', 'changes'), { recursive: true })
    const link = join(dir, 'openspec', 'changes', 'change-a')
    await symlink(outsideChange, link, process.platform === 'win32' ? 'junction' : 'dir')
    const snapshot = await createReviewSnapshot(
      dir,
      change('change-a', link),
      'run-link',
      defaultGit,
      new AbortController().signal,
    )
    expect(snapshot).toBeUndefined()
  })

  it('falls back while the index has unmerged entries', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await writeFile(join(dir, 'conflict.txt'), 'base\n')
    git(dir, ['add', '.gitignore', 'conflict.txt'])
    git(dir, ['commit', '-qm', 'base'])
    const base = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()
    git(dir, ['checkout', '-qb', 'side'])
    await writeFile(join(dir, 'conflict.txt'), 'side\n')
    git(dir, ['commit', '-qam', 'side'])
    git(dir, ['checkout', '-q', base])
    await writeFile(join(dir, 'conflict.txt'), 'main\n')
    git(dir, ['commit', '-qam', 'main'])
    try {
      git(dir, ['merge', 'side'])
    } catch {
      // Expected: the merge leaves unmerged index entries.
    }
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    const snapshot = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      'run-e',
      defaultGit,
      new AbortController().signal,
    )
    expect(snapshot).toBeUndefined()
  })
})

describe('snapshot lifecycle', () => {
  it('freezes the change-artifact digest with the copy', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    await writeFile(join(changeDir, 'proposal.md'), '# proposal\n')
    const snapshot = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      'run-spec',
      defaultGit,
      new AbortController().signal,
      async () => {
        // The edit lands after the live directory was copied and before the
        // digest is computed; the digest must describe the frozen copy.
        await writeFile(join(changeDir, 'proposal.md'), '# edited between copy and hash\n')
      },
    )
    if (snapshot === undefined) throw new Error('expected a review snapshot')
    expect(snapshot.specDigest).toBe(await specDigest(snapshot.changeDir))
    expect(await specDigest(changeDir)).not.toBe(snapshot.specDigest)
    await discardReviewSnapshot(dir, 'run-spec', defaultGit)
  })

  it('writes a lease and removes it with the checkout', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-lease')
    const name = reviewSnapshotName('run-lease')
    expect(snapshot.worktree).toBe(join(dir, SNAPSHOTS, name))
    const lease = `${snapshot.worktree}.lease`
    const scratch = join(dir, SCRATCH, `${name}.index`)
    const value = JSON.parse(await readFile(lease, 'utf8')) as { expiresAt: number }
    expect(value.expiresAt).toBeGreaterThan(Date.now())
    await expect(readFile(scratch)).resolves.toBeDefined()
    await discardReviewSnapshot(dir, 'run-lease', defaultGit)
    await expect(readFile(lease)).rejects.toThrow()
    await expect(readFile(scratch)).rejects.toThrow()
    await expect(readFile(join(snapshot.worktree, 'a.txt'))).rejects.toThrow()
  })

  it('keeps one stable path per unit key and rebuilds a leftover checkout', async () => {
    // A unit key contains separators and spaces; the path must stay one safe
    // segment and the same across rounds so the provider can resume its thread.
    const key = 'review:change-a:section:1 Engine setup'
    const name = reviewSnapshotName(key)
    expect(name).toMatch(/^[a-z0-9-]+$/u)
    expect(name).not.toContain('..')
    expect(name.length).toBeLessThanOrEqual(64)
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    await writeFile(join(dir, 'a.txt'), 'a\n')
    const first = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      key,
      defaultGit,
      new AbortController().signal,
    )
    if (first === undefined) throw new Error('expected a review snapshot')
    expect(first.worktree).toBe(join(dir, SNAPSHOTS, name))
    // The next round rebuilds the same path over the leftover, not a new one.
    const second = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      key,
      defaultGit,
      new AbortController().signal,
    )
    if (second === undefined) throw new Error('expected the rebuilt snapshot')
    expect(second.worktree).toBe(first.worktree)
    expect(await readFile(join(second.worktree, 'a.txt'), 'utf8')).toBe('a\n')
    await discardReviewSnapshot(dir, key, defaultGit)
    await expect(readFile(join(second.worktree, 'a.txt'))).rejects.toThrow()
    expect(reviewSnapshotName('review:change-a:section:2')).not.toBe(name)
  })

  it('never deletes a checkout a newer owner prepared', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await writeFile(join(dir, 'a.txt'), 'a\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    const signal = new AbortController().signal
    const key = 'review:change-a:task:t1'
    const first = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      key,
      defaultGit,
      signal,
      undefined,
      undefined,
      'run-owner-1',
    )
    if (first === undefined) throw new Error('expected a snapshot')
    // A successor rebuilds the same stable path and owns the fresh lease.
    const second = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      key,
      defaultGit,
      signal,
      undefined,
      undefined,
      'run-owner-2',
    )
    if (second === undefined) throw new Error('expected the rebuilt snapshot')
    // The predecessor's delayed cleanup must not delete the successor's
    // checkout: its lease names a different owner.
    await discardReviewSnapshot(dir, key, defaultGit, undefined, 'run-owner-1')
    expect(await readFile(join(second.worktree, 'a.txt'), 'utf8')).toBe('a\n')
    await discardReviewSnapshot(dir, key, defaultGit, undefined, 'run-owner-2')
    await expect(readFile(join(second.worktree, 'a.txt'))).rejects.toThrow()
  })

  it('serializes a delayed cleanup and a successor rebuild of one stable unit path', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await writeFile(join(dir, 'a.txt'), 'a\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    const signal = new AbortController().signal
    const key = 'review:change-a:task:t1'
    const first = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      key,
      defaultGit,
      signal,
      undefined,
      undefined,
      'run-owner-1',
    )
    if (first === undefined) throw new Error('expected a snapshot')
    // The predecessor's cleanup passes its lease guard and then stalls inside
    // the removal. Its deletions run after a concurrent rebuild of the same
    // path would have finished, which is exactly what must not delete it.
    let paused = (): void => undefined
    const pausedGate = new Promise<void>((resolve) => {
      paused = resolve
    })
    let release = (): void => undefined
    const releaseGate = new Promise<void>((resolve) => {
      release = resolve
    })
    let pausedOnce = false
    const removeHook = async (path: string): Promise<void> => {
      if (!pausedOnce) {
        pausedOnce = true
        paused()
        await releaseGate
        await new Promise((resolve) => setTimeout(resolve, 1_000))
      }
      await rm(path, { recursive: true, force: true })
    }
    const discarding = discardReviewSnapshot(dir, key, defaultGit, removeHook, 'run-owner-1')
    await pausedGate
    const rebuilding = createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      key,
      defaultGit,
      signal,
      undefined,
      undefined,
      'run-owner-2',
    )
    release()
    const rebuilt = await rebuilding
    await discarding
    const name = reviewSnapshotName(key)
    if (rebuilt === undefined) throw new Error('expected the rebuilt snapshot')
    expect(rebuilt.worktree).toBe(first.worktree)
    expect(await readFile(join(rebuilt.worktree, 'a.txt'), 'utf8')).toBe('a\n')
    const lease = JSON.parse(await readFile(join(dir, SNAPSHOTS, `${name}.lease`), 'utf8')) as {
      owner?: string
    }
    expect(lease.owner).toBe('run-owner-2')
    await discardReviewSnapshot(dir, key, defaultGit)
  })

  it('restores the durable unit thread into a rebuilt snapshot', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await writeFile(join(dir, 'a.txt'), 'a\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    const key = 'review:change-a:task:aaaaaaaaaaaaaaaa'
    const durable = join(dir, '.dsh', 'workflows', 'review-threads.json')
    await mkdir(join(dir, '.dsh', 'workflows'), { recursive: true })
    await writeFile(
      durable,
      JSON.stringify({
        version: 1,
        threads: [{ key, threadId: 'thread-restored', cwd: '/old', sandbox: 'read-only' }],
      }),
    )
    const snapshot = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      key,
      defaultGit,
      new AbortController().signal,
    )
    if (snapshot === undefined) throw new Error('expected a snapshot')
    expect(await readReviewThreadEntry(snapshot.worktree, key)).toMatchObject({
      threadId: 'thread-restored',
    })
  })

  it('merges one unit thread idempotently and tolerates a missing or corrupt map', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-merge')
    const key = 'run-merge'
    const delegation = join(snapshot.worktree, '.dsh', 'delegation')
    await mkdir(delegation, { recursive: true })
    await writeFile(
      join(delegation, 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key, threadId: 'thread-1', cwd: snapshot.worktree, sandbox: 'read-only' }],
      }),
    )
    const durable = join(dir, '.dsh', 'workflows', 'review-threads.json')
    await mergeReviewThread(dir, key, snapshot.worktree, 0, 'settlement-a')
    const first = JSON.parse(await readFile(durable, 'utf8')) as {
      threads: Array<{ key: string; threadId: string; sequence?: number }>
    }
    const firstEntry = first.threads.find((entry) => entry.key === key)
    expect(firstEntry?.threadId).toBe('thread-1')
    // Replaying the same settlement must not move the entry or its sequence:
    // a recovery decision depends on the sequence staying put.
    await mergeReviewThread(dir, key, snapshot.worktree, 0, 'settlement-a')
    const replay = JSON.parse(await readFile(durable, 'utf8')) as {
      threads: Array<{ key: string; threadId: string; sequence?: number }>
    }
    expect(replay.threads.find((entry) => entry.key === key)).toEqual(firstEntry)
    expect(replay.threads.filter((entry) => entry.key === key)).toHaveLength(1)
    expect(await readReviewThreadSequence(dir, key)).toBe(firstEntry?.sequence)
    // A corrupt map is best effort: the merge writes a fresh valid map.
    await writeFile(durable, '{not json', 'utf8')
    await mergeReviewThread(dir, key, snapshot.worktree, 0, 'settlement-b')
    const recovered = JSON.parse(await readFile(durable, 'utf8')) as {
      threads: Array<{ key: string; threadId: string }>
    }
    expect(recovered.threads.find((entry) => entry.key === key)?.threadId).toBe('thread-1')
    // A missing map is a no-op for a checkout without the entry and a write
    // when it has one.
    await rm(durable, { force: true })
    await mergeReviewThread(dir, key, snapshot.worktree, 0, 'settlement-c')
    expect(
      JSON.parse(await readFile(durable, 'utf8')) as { threads: { key: string }[] },
    ).toMatchObject({ threads: [{ key }] })
  })

  it('advances the sequence for a distinct settlement that resumes the same thread', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-same-thread')
    const key = 'run-same-thread'
    const liveA = join(dir, 'live-a')
    await mkdir(join(liveA, '.dsh', 'delegation'), { recursive: true })
    const writeLiveThread = (live: string): Promise<void> =>
      writeFile(
        join(live, '.dsh', 'delegation', 'codex-review-threads.json'),
        JSON.stringify({
          version: 1,
          threads: [{ key, threadId: 'thread-X', cwd: live, sandbox: 'read-only' }],
        }),
      )
    await writeLiveThread(liveA)
    await mergeReviewThread(dir, key, liveA, 0, 'settle-a')
    // The stale checkout's lease is at the same sequence as the durable entry.
    await syncSnapshotLeaseSequence(dir, key, 1, snapshot.worktree)
    const delegation = join(snapshot.worktree, '.dsh', 'delegation')
    await mkdir(delegation, { recursive: true })
    await writeFile(
      join(delegation, 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key, threadId: 'thread-Y', cwd: snapshot.worktree, sandbox: 'read-only' }],
      }),
    )
    // A later live fallback resumes the durable thread X and settles as a
    // distinct attempt; the sequence must advance so cleanup keeps X.
    const liveB = join(dir, 'live-b')
    await mkdir(join(liveB, '.dsh', 'delegation'), { recursive: true })
    await writeLiveThread(liveB)
    await mergeReviewThread(dir, key, liveB, 1, 'settle-b')
    // A stale replay of A must not restore its older thread or move the
    // sequence past B's settlement.
    await mergeReviewThread(dir, key, liveA, 0, 'settle-a')
    await discardReviewSnapshot(dir, key, defaultGit)
    const durable = JSON.parse(
      await readFile(join(dir, '.dsh', 'workflows', 'review-threads.json'), 'utf8'),
    ) as { threads: Array<{ key: string; threadId: string; sequence?: number }> }
    const entry = durable.threads.find((candidate) => candidate.key === key)
    expect(entry?.threadId).toBe('thread-X')
    expect(entry?.sequence).toBe(2)
    // A tokenless settlement is idempotent for the same thread and preparation
    // sequence; only the first call advances.
    await mergeReviewThread(dir, key, liveB, 2)
    const tokenless = await readReviewThreadSequence(dir, key)
    await mergeReviewThread(dir, key, liveB, 2)
    expect(await readReviewThreadSequence(dir, key)).toBe(tokenless)
  })

  it('preserves a nonblank provider handle verbatim', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-padded-handle')
    const key = 'run-padded-handle'
    const delegation = join(snapshot.worktree, '.dsh', 'delegation')
    await mkdir(delegation, { recursive: true })
    await writeFile(
      join(delegation, 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key, threadId: ' thread-7 ', cwd: snapshot.worktree, sandbox: 'read-only' }],
      }),
    )
    await mergeReviewThread(dir, key, snapshot.worktree, 0, 'settle-padded')
    const durable = JSON.parse(
      await readFile(join(dir, '.dsh', 'workflows', 'review-threads.json'), 'utf8'),
    ) as { threads: Array<{ key: string; threadId: string }> }
    expect(durable.threads.find((entry) => entry.key === key)?.threadId).toBe(' thread-7 ')
  })

  it('does not let a leftover checkout replace a newer settlement thread', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-stale')
    const key = 'run-stale'
    const delegation = join(snapshot.worktree, '.dsh', 'delegation')
    await mkdir(delegation, { recursive: true })
    const writeCheckoutThread = (threadId: string): Promise<void> =>
      writeFile(
        join(delegation, 'codex-review-threads.json'),
        JSON.stringify({
          version: 1,
          threads: [{ key, threadId, cwd: snapshot.worktree, sandbox: 'read-only' }],
        }),
      )
    await writeCheckoutThread('thread-old')
    await mergeReviewThread(dir, key, snapshot.worktree, 0)
    // A newer settlement from another attempt (the live fallback) owns the
    // unit now; it must not advance this leftover checkout's lease baseline.
    const live = join(dir, 'live')
    await mkdir(join(live, '.dsh', 'delegation'), { recursive: true })
    await writeFile(
      join(live, '.dsh', 'delegation', 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key, threadId: 'thread-new', cwd: live, sandbox: 'read-only' }],
      }),
    )
    await mergeReviewThread(dir, key, live, 1)
    const lease = JSON.parse(await readFile(`${snapshot.worktree}.lease`, 'utf8')) as {
      sequence?: number
    }
    expect(lease.sequence).toBe(1)
    // The leftover checkout's newer-looking thread must not replace it when
    // that checkout is discarded.
    await writeCheckoutThread('thread-newer')
    await discardReviewSnapshot(dir, key, defaultGit)
    const durable = JSON.parse(
      await readFile(join(dir, '.dsh', 'workflows', 'review-threads.json'), 'utf8'),
    ) as { threads: Array<{ key: string; threadId: string }> }
    expect(durable.threads.find((entry) => entry.key === key)?.threadId).toBe('thread-new')
  })

  it('keeps a thread created after the last settlement when the host crashes', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-crash')
    const key = 'run-crash'
    const delegation = join(snapshot.worktree, '.dsh', 'delegation')
    await mkdir(delegation, { recursive: true })
    await writeFile(
      join(delegation, 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [
          { key, threadId: 'thread-crashed', cwd: snapshot.worktree, sandbox: 'read-only' },
        ],
      }),
    )
    // No settlement ran: cleanup must preserve the checkout's newer thread.
    await discardReviewSnapshot(dir, key, defaultGit)
    const durable = JSON.parse(
      await readFile(join(dir, '.dsh', 'workflows', 'review-threads.json'), 'utf8'),
    ) as { threads: Array<{ key: string; threadId: string }> }
    expect(durable.threads.find((entry) => entry.key === key)?.threadId).toBe('thread-crashed')
  })

  it('advances the lease baseline so a retry thread survives a crash before its settlement', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-retry')
    const key = 'run-retry'
    const delegation = join(snapshot.worktree, '.dsh', 'delegation')
    await mkdir(delegation, { recursive: true })
    const checkoutThread = (threadId: string): Promise<void> =>
      writeFile(
        join(delegation, 'codex-review-threads.json'),
        JSON.stringify({
          version: 1,
          threads: [{ key, threadId, cwd: snapshot.worktree, sandbox: 'read-only' }],
        }),
      )
    await checkoutThread('thread-attempt-1')
    await mergeReviewThread(dir, key, snapshot.worktree, 0)
    // The first attempt's settlement advanced the durable sequence; the reused
    // checkout's lease must carry that baseline into the retry.
    const lease = JSON.parse(await readFile(`${snapshot.worktree}.lease`, 'utf8')) as {
      sequence?: number
    }
    expect(lease.sequence).toBe(1)
    // The retry creates a different thread and the host crashes before settling.
    await checkoutThread('thread-attempt-2')
    await discardReviewSnapshot(dir, key, defaultGit)
    const durable = JSON.parse(
      await readFile(join(dir, '.dsh', 'workflows', 'review-threads.json'), 'utf8'),
    ) as { threads: Array<{ key: string; threadId: string }> }
    expect(durable.threads.find((entry) => entry.key === key)?.threadId).toBe('thread-attempt-2')
  })

  it('treats a legacy lease without a sequence as the zero baseline', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-legacy')
    const key = 'run-legacy'
    const delegation = join(snapshot.worktree, '.dsh', 'delegation')
    await mkdir(delegation, { recursive: true })
    const checkoutThread = (threadId: string): Promise<void> =>
      writeFile(
        join(delegation, 'codex-review-threads.json'),
        JSON.stringify({
          version: 1,
          threads: [{ key, threadId, cwd: snapshot.worktree, sandbox: 'read-only' }],
        }),
      )
    await checkoutThread('thread-new')
    await mergeReviewThread(dir, key, snapshot.worktree, 0)
    // A lease written before sequencing carries no sequence field.
    const leasePath = `${snapshot.worktree}.lease`
    const lease = JSON.parse(await readFile(leasePath, 'utf8')) as Record<string, unknown>
    delete lease.sequence
    await writeFile(leasePath, `${JSON.stringify(lease)}\n`, 'utf8')
    await checkoutThread('thread-old')
    await discardReviewSnapshot(dir, key, defaultGit)
    const durable = JSON.parse(
      await readFile(join(dir, '.dsh', 'workflows', 'review-threads.json'), 'utf8'),
    ) as { threads: Array<{ key: string; threadId: string }> }
    expect(durable.threads.find((entry) => entry.key === key)?.threadId).toBe('thread-new')
  })

  it('restores only the selected unit thread into the checkout', async () => {
    const { dir } = await lifecycleFixture('run-restore')
    const durable = join(dir, '.dsh', 'workflows', 'review-threads.json')
    await writeFile(
      durable,
      JSON.stringify({
        version: 1,
        threads: [
          { key: 'run-restore-2', threadId: 'thread-a', sequence: 1 },
          { key: 'other-unit', threadId: 'thread-b', sequence: 1 },
        ],
      }),
      'utf8',
    )
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    const snapshot = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      'run-restore-2',
      defaultGit,
      new AbortController().signal,
    )
    if (snapshot === undefined) throw new Error('expected a review snapshot')
    const map = JSON.parse(
      await readFile(
        join(snapshot.worktree, '.dsh', 'delegation', 'codex-review-threads.json'),
        'utf8',
      ),
    ) as { threads: Array<{ key: string; threadId: string }> }
    expect(map.threads).toEqual([{ key: 'run-restore-2', threadId: 'thread-a', sequence: 1 }])
    expect(map.threads.some((entry) => entry.threadId === 'thread-b')).toBe(false)
  })

  it('defers cleanup when the lease sequence cannot be read, then merges after recovery', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-lease-unreadable')
    const key = 'run-lease-unreadable'
    const live = join(dir, 'live-x')
    await mkdir(join(live, '.dsh', 'delegation'), { recursive: true })
    await writeFile(
      join(live, '.dsh', 'delegation', 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key, threadId: 'thread-X', cwd: live, sandbox: 'read-only' }],
      }),
    )
    await mergeReviewThread(dir, key, live, 0, 'settle-x')
    await syncSnapshotLeaseSequence(dir, key, 1, snapshot.worktree)
    const delegation = join(snapshot.worktree, '.dsh', 'delegation')
    await mkdir(delegation, { recursive: true })
    await writeFile(
      join(delegation, 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key, threadId: 'thread-Y', cwd: snapshot.worktree, sandbox: 'read-only' }],
      }),
    )
    const leasePath = `${snapshot.worktree}.lease`
    await rm(leasePath, { force: true })
    await mkdir(leasePath, { recursive: true })
    await discardReviewSnapshot(dir, key, defaultGit)
    // The unreadable baseline defers removal instead of erasing Y.
    expect(await readdir(snapshot.worktree).catch(() => undefined)).toBeDefined()
    await rm(leasePath, { recursive: true, force: true })
    await writeFile(
      leasePath,
      JSON.stringify({
        key,
        owner: 'run-lease-unreadable',
        sequence: 1,
        expiresAt: Date.now() + 3_600_000,
        worktree: snapshot.worktree,
      }),
      'utf8',
    )
    await discardReviewSnapshot(dir, key, defaultGit)
    expect(await readdir(snapshot.worktree).catch(() => undefined)).toBeUndefined()
    const durable = JSON.parse(
      await readFile(join(dir, '.dsh', 'workflows', 'review-threads.json'), 'utf8'),
    ) as { threads: Array<{ key: string; threadId: string; sequence?: number }> }
    expect(durable.threads.find((entry) => entry.key === key)).toMatchObject({
      threadId: 'thread-Y',
      sequence: 2,
    })
  })

  it('defers a rebuild when the leftover lease cannot be read', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-rebuild-deferred')
    const leasePath = `${snapshot.worktree}.lease`
    await rm(leasePath, { force: true })
    // A lease path that is itself a directory cannot be parsed; its checkout
    // may carry an unmerged thread, so the rebuild must wait like cleanup does.
    await mkdir(leasePath, { recursive: true })
    const reasons: string[] = []
    const rebuilt = await createReviewSnapshot(
      dir,
      change('change-a', join(dir, 'openspec', 'changes', 'change-a')),
      'run-rebuild-deferred',
      defaultGit,
      new AbortController().signal,
      undefined,
      (reason) => {
        reasons.push(reason)
      },
    )
    expect(rebuilt).toBeUndefined()
    expect(reasons.join(' ')).toContain('rebuild was deferred')
    expect(await readdir(snapshot.worktree).catch(() => undefined)).toBeDefined()
  })

  it('defers a rebuild when the leftover checkout cannot preserve its thread', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-rebuild-merge-fault')
    const key = 'run-rebuild-merge-fault'
    const delegation = join(snapshot.worktree, '.dsh', 'delegation')
    await mkdir(delegation, { recursive: true })
    await writeFile(
      join(delegation, 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key, threadId: 'thread-Y', cwd: snapshot.worktree, sandbox: 'read-only' }],
      }),
      'utf8',
    )
    // The durable map read fails transiently: cleanup cannot prove the
    // checkout's thread was preserved, so the rebuild must defer and leave the
    // only recoverable copy in place.
    const durable = join(dir, '.dsh', 'workflows', 'review-threads.json')
    await rm(durable, { force: true })
    await mkdir(durable, { recursive: true })
    const reasons: string[] = []
    const rebuilt = await createReviewSnapshot(
      dir,
      change('change-a', join(dir, 'openspec', 'changes', 'change-a')),
      key,
      defaultGit,
      new AbortController().signal,
      undefined,
      (reason) => {
        reasons.push(reason)
      },
    )
    expect(rebuilt).toBeUndefined()
    expect(reasons.join(' ')).toContain('rebuild was deferred')
    expect(await readdir(snapshot.worktree).catch(() => undefined)).toBeDefined()
    const checkout = JSON.parse(
      await readFile(join(delegation, 'codex-review-threads.json'), 'utf8'),
    ) as { threads: Array<{ threadId: string }> }
    expect(checkout.threads[0]?.threadId).toBe('thread-Y')
  })

  it('defers preparation when the durable map cannot be read instead of writing zero', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    await writeFile(join(dir, 'a.txt'), 'a\n')
    const durable = join(dir, '.dsh', 'workflows', 'review-threads.json')
    await mkdir(durable, { recursive: true })
    const reasons: string[] = []
    const snapshot = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      'run-baseline-unreadable',
      defaultGit,
      new AbortController().signal,
      undefined,
      (reason) => {
        reasons.push(reason)
      },
    )
    expect(snapshot).toBeUndefined()
    expect(reasons.join(' ')).toContain('durable review-thread map could not be read')
    // No unproven baseline was written: no lease was created for this unit.
    await expect(
      readFile(`${join(dir, SNAPSHOTS, 'run-baseline-unreadable')}.lease`),
    ).rejects.toThrow()
  })

  it('keeps a checkout whose lease cannot prove the requested owner', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-owner-unproven')
    const leasePath = `${snapshot.worktree}.lease`
    const lease = JSON.parse(await readFile(leasePath, 'utf8')) as Record<string, unknown>
    // A malformed owner cannot prove this checkout belongs to the predecessor.
    await writeFile(leasePath, `${JSON.stringify({ ...lease, owner: 7, sequence: 0 })}\n`, 'utf8')
    await discardReviewSnapshot(dir, 'run-owner-unproven', defaultGit, undefined, 'run-predecessor')
    expect(await readdir(snapshot.worktree).catch(() => undefined)).toBeDefined()
    // The successor's own cleanup still removes it once the lease is valid.
    await writeFile(
      leasePath,
      `${JSON.stringify({ ...lease, owner: 'run-successor', sequence: 0 })}\n`,
      'utf8',
    )
    await discardReviewSnapshot(dir, 'run-owner-unproven', defaultGit, undefined, 'run-successor')
    expect(await readdir(snapshot.worktree).catch(() => undefined)).toBeUndefined()
  })

  it('stops renewing a settled lease when cleanup defers on an unreadable lease', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-lease-deferred-renewal')
    const key = 'run-lease-deferred-renewal'
    const leasePath = `${snapshot.worktree}.lease`
    await stopSnapshotLease(dir, key)
    await rm(leasePath, { force: true })
    // Hold a live renewal, then make the lease unreadable.
    await startSnapshotLease(dir, key, 20, 'run-lease-deferred-renewal')
    await rm(leasePath, { force: true })
    await mkdir(leasePath, { recursive: true })
    await discardReviewSnapshot(dir, key, defaultGit, undefined, 'run-lease-deferred-renewal')
    expect(await readdir(snapshot.worktree).catch(() => undefined)).toBeDefined()
    // The deferred cleanup must not keep the settled run's lease renewing; a
    // later sweep can then reclaim the checkout.
    await rm(leasePath, { recursive: true, force: true })
    await new Promise((resolve) => setTimeout(resolve, 80))
    await expect(readFile(leasePath)).rejects.toThrow()
  })

  it('skips a linked change entry so another unit thread map never enters the checkout', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    await writeFile(join(dir, 'a.txt'), 'a\n')
    // A junction inside the change would otherwise copy another unit's provider
    // map under an ordinary artifact name.
    const outside = join(dir, 'outside', 'leak')
    await mkdir(join(outside, '.dsh', 'delegation'), { recursive: true })
    await writeFile(
      join(outside, '.dsh', 'delegation', 'codex-review-threads.json'),
      JSON.stringify({ version: 1, threads: [{ key: 'other-unit', threadId: 'thread-other' }] }),
      'utf8',
    )
    await symlink(
      outside,
      join(changeDir, 'artifacts'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    const snapshot = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      'run-junction-copy',
      defaultGit,
      new AbortController().signal,
    )
    if (snapshot === undefined) throw new Error('expected a snapshot')
    await expect(readFile(join(snapshot.changeDir, 'tasks.md'), 'utf8')).resolves.toContain('1.1')
    await expect(readdir(join(snapshot.changeDir, 'artifacts'))).rejects.toThrow()
    const copied = await readdir(snapshot.worktree, { recursive: true })
    expect(copied.some((path) => path.includes('codex-review-threads.json'))).toBe(false)
  })

  it('freezes a change workspace that sits under a scratch-named ancestor', async () => {
    const dir = await mkdtemp(join(tmpdir(), '.tmp-workspace-snapshot-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
    execFileSync('git', ['init', '-q'], { cwd: dir })
    execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: dir })
    execFileSync('git', ['config', 'user.name', 'snapshot-test'], { cwd: dir })
    execFileSync('git', ['config', 'user.email', 'snapshot@example.test'], { cwd: dir })
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await writeFile(join(dir, 'a.txt'), 'a\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(join(changeDir, '.dsh'), { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    await writeFile(join(changeDir, '.dsh', 'leak.json'), '{}')
    const snapshot = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      'run-scratch-ancestor',
      defaultGit,
      new AbortController().signal,
    )
    if (snapshot === undefined) throw new Error('expected a snapshot under a scratch-named parent')
    await expect(readFile(join(snapshot.changeDir, 'tasks.md'), 'utf8')).resolves.toContain('1.1')
    // Only the change-relative harness state is excluded, not the workspace.
    await expect(readFile(join(snapshot.changeDir, '.dsh', 'leak.json'))).rejects.toThrow()
  })

  it('a pre-upgrade lease cannot overwrite a newer live settlement', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-preupgrade')
    const key = 'run-preupgrade'
    // A checkout prepared by a host that predates settlement sequencing.
    const leasePath = `${snapshot.worktree}.lease`
    const lease = JSON.parse(await readFile(leasePath, 'utf8')) as Record<string, unknown>
    delete lease.sequence
    await writeFile(leasePath, `${JSON.stringify(lease)}\n`, 'utf8')
    // A resumed live attempt settles a newer thread from outside the checkout.
    const live = join(dir, 'live-preupgrade')
    await mkdir(join(live, '.dsh', 'delegation'), { recursive: true })
    await writeFile(
      join(live, '.dsh', 'delegation', 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key, threadId: 'thread-live', cwd: live, sandbox: 'read-only' }],
      }),
    )
    await mergeReviewThread(dir, key, live, 0)
    // The pre-upgrade checkout's cleanup must treat its missing sequence as the
    // zero baseline and leave the newer live thread alone.
    const delegation = join(snapshot.worktree, '.dsh', 'delegation')
    await mkdir(delegation, { recursive: true })
    await writeFile(
      join(delegation, 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [{ key, threadId: 'thread-old', cwd: snapshot.worktree, sandbox: 'read-only' }],
      }),
    )
    await discardReviewSnapshot(dir, key, defaultGit)
    const durable = JSON.parse(
      await readFile(join(dir, '.dsh', 'workflows', 'review-threads.json'), 'utf8'),
    ) as { threads: Array<{ key: string; threadId: string }> }
    expect(durable.threads.find((entry) => entry.key === key)?.threadId).toBe('thread-live')
  })

  it('sweeps a lease-less checkout without overwriting another lane thread', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await writeFile(join(dir, 'a.txt'), 'a\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    const keyA = 'review:change-a:section:1'
    const keyB = 'review:change-a:section:2'
    const first = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      keyA,
      defaultGit,
      new AbortController().signal,
    )
    if (first === undefined) throw new Error('expected a snapshot')
    // The stale leftover carries an obsolete copy of another lane's thread.
    const delegation = join(first.worktree, '.dsh', 'delegation')
    await mkdir(delegation, { recursive: true })
    await writeFile(
      join(delegation, 'codex-review-threads.json'),
      JSON.stringify({
        version: 1,
        threads: [
          { key: keyB, threadId: 'thread-b-stale', cwd: first.worktree, sandbox: 'read-only' },
        ],
      }),
    )
    // The durable map already holds a newer thread for that lane.
    const durable = join(dir, '.dsh', 'workflows', 'review-threads.json')
    await mkdir(join(dir, '.dsh', 'workflows'), { recursive: true })
    await writeFile(
      durable,
      JSON.stringify({ version: 1, threads: [{ key: keyB, threadId: 'thread-b-new' }] }),
    )
    // A lease-less leftover has no known owner, so the sweep must not merge any
    // thread entry into the durable map.
    await stopSnapshotLease(dir, keyA)
    await rm(`${first.worktree}.lease`, { force: true })
    await sweepReviewSnapshots(dir, defaultGit, Date.now() + 24 * 60 * 60_000)
    const map = JSON.parse(await readFile(durable, 'utf8')) as {
      threads: Array<{ key: string; threadId: string }>
    }
    expect(new Map(map.threads.map((entry) => [entry.key, entry.threadId])).get(keyB)).toBe(
      'thread-b-new',
    )
    await expect(readFile(join(first.worktree, 'a.txt'))).rejects.toThrow()
  })

  it('keeps both lanes when two unit cleanups settle at once and never overwrites a newer thread', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    await writeFile(join(dir, 'a.txt'), 'a\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    const signal = new AbortController().signal
    const keyA = 'review:change-a:section:1'
    const keyB = 'review:change-a:section:2'
    const first = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      keyA,
      defaultGit,
      signal,
    )
    const second = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      keyB,
      defaultGit,
      signal,
    )
    if (first === undefined || second === undefined) throw new Error('expected two snapshots')
    const threads = (worktree: string, entries: Array<{ key: string; threadId: string }>) => {
      const delegation = join(worktree, '.dsh', 'delegation')
      return mkdir(delegation, { recursive: true }).then(() =>
        writeFile(
          join(delegation, 'codex-review-threads.json'),
          JSON.stringify({
            version: 1,
            threads: entries.map((entry) => ({ ...entry, cwd: worktree, sandbox: 'read-only' })),
          }),
        ),
      )
    }
    // A's checkout still carries B's older entry; B has already been replaced
    // in the durable map. A's cleanup must not bring the stale B thread back.
    await threads(first.worktree, [
      { key: keyA, threadId: 'thread-a-1' },
      { key: keyB, threadId: 'thread-b-stale' },
    ])
    await threads(second.worktree, [{ key: keyB, threadId: 'thread-b-1' }])
    const durable = join(dir, '.dsh', 'workflows', 'review-threads.json')
    await mkdir(join(dir, '.dsh', 'workflows'), { recursive: true })
    await writeFile(
      durable,
      JSON.stringify({
        version: 1,
        threads: [{ key: keyB, threadId: 'thread-b-new', sequence: 2 }],
      }),
    )
    await Promise.all([
      discardReviewSnapshot(dir, keyA, defaultGit),
      discardReviewSnapshot(dir, keyB, defaultGit),
    ])
    const map = JSON.parse(await readFile(durable, 'utf8')) as {
      threads: Array<{ key: string; threadId: string }>
    }
    const byKey = new Map(map.threads.map((entry) => [entry.key, entry.threadId]))
    expect(byKey.get(keyA)).toBe('thread-a-1')
    // The newer settlement owns B; neither leftover checkout may replace it.
    expect(byKey.get(keyB)).toBe('thread-b-new')
  })

  it('keeps a valid lease past the review timeout and sweeps it once expired', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-long')
    const base = Date.now()
    await writeFile(
      `${snapshot.worktree}.lease`,
      JSON.stringify({ runId: 'run-long', expiresAt: base + 2 * 60 * 60_000 }),
    )
    await utimes(
      snapshot.worktree,
      new Date(base - 2 * 60 * 60_000),
      new Date(base - 2 * 60 * 60_000),
    )
    await sweepReviewSnapshots(dir, defaultGit, base + 60 * 60_000)
    expect(await readFile(join(snapshot.worktree, 'a.txt'), 'utf8')).toBe('a\n')
    await sweepReviewSnapshots(dir, defaultGit, base + 3 * 60 * 60_000)
    await expect(readFile(join(snapshot.worktree, 'a.txt'))).rejects.toThrow()
  })

  it('sweeps a lease-less leftover only after the grace period', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const snapshots = join(dir, SNAPSHOTS)
    await mkdir(join(snapshots, 'run-leftover'), { recursive: true })
    const now = Date.now()
    await sweepReviewSnapshots(dir, defaultGit, now + 60_000)
    expect(await readdir(snapshots)).toContain('run-leftover')
    await sweepReviewSnapshots(dir, defaultGit, now + 11 * 60_000)
    expect(await readdir(snapshots)).not.toContain('run-leftover')
  })

  it('sweeps a leftover whose lease expired after a failed settle removal', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const snapshots = join(dir, SNAPSHOTS)
    const leftover = join(snapshots, 'run-stale')
    await mkdir(leftover, { recursive: true })
    await writeFile(
      `${leftover}.lease`,
      JSON.stringify({ runId: 'run-stale', expiresAt: Date.now() - 1_000 }),
    )
    await sweepReviewSnapshots(dir, defaultGit, Date.now())
    expect(await readdir(snapshots)).not.toContain('run-stale')
  })

  it('renews a lease and stops without recreating it', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const name = reviewSnapshotName('run-renew')
    const lease = join(dir, SNAPSHOTS, `${name}.lease`)
    await startSnapshotLease(dir, 'run-renew', 10)
    await rm(lease, { force: true })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(JSON.parse(await readFile(lease, 'utf8'))).toMatchObject({ runId: name })
    await stopSnapshotLease(dir, 'run-renew')
    await rm(lease, { force: true })
    await new Promise((resolve) => setTimeout(resolve, 40))
    await expect(readFile(lease)).rejects.toThrow()
  })

  it('keeps a valid lease whose checkout does not exist yet', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const snapshots = join(dir, SNAPSHOTS)
    await mkdir(snapshots, { recursive: true })
    const now = Date.now()
    await writeFile(
      join(snapshots, 'run-live.lease'),
      JSON.stringify({ runId: 'run-live', expiresAt: now + 60_000 }),
    )
    await writeFile(
      join(snapshots, 'run-dead.lease'),
      JSON.stringify({ runId: 'run-dead', expiresAt: now - 1_000 }),
    )
    await sweepReviewSnapshots(dir, defaultGit, now)
    expect(await readdir(snapshots)).toContain('run-live.lease')
    expect(await readdir(snapshots)).not.toContain('run-dead.lease')
  })

  it('sweeps an orphaned scratch index and keeps one whose lease is valid', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const snapshots = join(dir, SNAPSHOTS)
    const scratch = join(dir, SCRATCH)
    await mkdir(snapshots, { recursive: true })
    await mkdir(scratch, { recursive: true })
    const now = Date.now()
    const orphan = join(scratch, 'run-orphan.index')
    const live = join(scratch, 'run-live.index')
    await writeFile(orphan, 'x')
    await writeFile(live, 'x')
    const old = new Date(now - 60 * 60_000)
    await utimes(orphan, old, old)
    await utimes(live, old, old)
    await writeFile(
      join(snapshots, 'run-live.lease'),
      JSON.stringify({ runId: 'run-live', expiresAt: now + 60_000 }),
    )
    await sweepReviewSnapshots(dir, defaultGit, now)
    expect(await readdir(scratch)).toContain('run-live.index')
    expect(await readdir(scratch)).not.toContain('run-orphan.index')
  })

  it('keeps working when the sweep itself fails', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const snapshots = join(dir, SNAPSHOTS)
    await mkdir(join(snapshots, 'run-broken'), { recursive: true })
    await writeFile(
      join(snapshots, 'run-broken.lease'),
      JSON.stringify({ runId: 'run-broken', expiresAt: Date.now() - 1_000 }),
    )
    const failing: GitRunner = async () => {
      throw new Error('git is unavailable')
    }
    await expect(sweepReviewSnapshots(dir, failing, Date.now())).resolves.toBeUndefined()
    expect(await readdir(snapshots)).not.toContain('run-broken')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    const snapshot = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      'run-after-failure',
      defaultGit,
      new AbortController().signal,
    )
    expect(snapshot).toBeDefined()
    await discardReviewSnapshot(dir, 'run-after-failure', defaultGit)
  })

  it('sweeps an abandoned lease temporary file', async () => {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const snapshots = join(dir, SNAPSHOTS)
    await mkdir(snapshots, { recursive: true })
    const now = Date.now()
    const temp = join(snapshots, 'run-temp.lease.abcdef12.tmp')
    await writeFile(temp, '{}')
    const old = new Date(now - 60 * 60_000)
    await utimes(temp, old, old)
    await sweepReviewSnapshots(dir, defaultGit, now)
    expect(await readdir(snapshots)).not.toContain('run-temp.lease.abcdef12.tmp')
  })

  it('retries a failed snapshot removal on a later sweep', async () => {
    const { dir, snapshot } = await lifecycleFixture('run-locked')
    const name = reviewSnapshotName('run-locked')
    const failingGit: GitRunner = async (args, cwd, signal) => {
      if (args[0] === 'worktree' && args[1] === 'remove') throw new Error('git removal failed')
      return defaultGit(args, cwd, signal)
    }
    let injected = false
    const failingRemove = async (path: string): Promise<void> => {
      if (!injected && path === snapshot.worktree) {
        injected = true
        throw new Error('locked')
      }
      await rm(path, { recursive: true, force: true })
    }
    await discardReviewSnapshot(dir, 'run-locked', failingGit, failingRemove)
    expect(injected).toBe(true)
    expect(await readdir(join(dir, SNAPSHOTS))).toContain(name)
    await sweepReviewSnapshots(dir, defaultGit, Date.now() + 11 * 60_000)
    await expect(readFile(join(snapshot.worktree, 'a.txt'))).rejects.toThrow()
  })
})

describe('reviewed input signature', () => {
  async function signatureFixture(): Promise<{ dir: string; changeDir: string }> {
    const dir = await repository()
    await writeFile(join(dir, '.gitignore'), '.dsh/\n')
    const changeDir = join(dir, 'openspec', 'changes', 'change-a')
    await mkdir(changeDir, { recursive: true })
    await writeFile(join(changeDir, 'tasks.md'), '- [x] 1.1 Task\n')
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src', 'engine.ts'), 'export const value = 1\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-qm', 'base'])
    return { dir, changeDir }
  }

  it('tracks the complete reviewed input set and excludes engine output', async () => {
    const { dir, changeDir } = await signatureFixture()
    await mkdir(join(changeDir, 'reviews'), { recursive: true })
    await writeFile(join(changeDir, 'reviews', '0123456789abcdef.json'), '{}\n')
    await mkdir(join(dir, '.dsh', 'workflows'), { recursive: true })
    await writeFile(join(dir, '.dsh', 'workflows', 'scratch.json'), '{}\n')
    // A nested session's thread map is tracked source-tree state, not review
    // input, and the change copy must not carry it either.
    const nestedMap = join(dir, 'src', '.dsh', 'delegation', 'codex-review-threads.json')
    await mkdir(join(dir, 'src', '.dsh', 'delegation'), { recursive: true })
    await writeFile(nestedMap, '{"version":1,"threads":[]}\n')
    git(dir, ['add', '-f', 'src/.dsh/delegation/codex-review-threads.json'])
    git(dir, ['commit', '-qm', 'nested map'])
    await mkdir(join(changeDir, '.dsh', 'delegation'), { recursive: true })
    await writeFile(join(changeDir, '.dsh', 'delegation', 'map.json'), '{}\n')
    const before = await reviewedInputs(dir, changeDir, defaultGit)
    const paths = [...before.entries.keys()].map((path) => path.replaceAll('\\', '/'))
    expect(paths.some((path) => path.endsWith('/src/engine.ts'))).toBe(true)
    expect(paths.some((path) => path.endsWith('/openspec/changes/change-a/tasks.md'))).toBe(true)
    expect(paths.some((path) => path.includes('/reviews/'))).toBe(false)
    expect(paths.some((path) => path.includes('/.dsh/'))).toBe(false)
    await writeFile(nestedMap, '{"version":1,"threads":[{"key":"other","threadId":"thread-x"}]}\n')
    const after = await reviewedInputs(dir, changeDir, defaultGit)
    expect(changedInputPaths(before, after)).toEqual([])
    const snapshot = await createReviewSnapshot(
      dir,
      change('change-a', changeDir),
      'run-nested-map',
      defaultGit,
      new AbortController().signal,
    )
    if (snapshot === undefined) throw new Error('expected a review snapshot')
    expect(await readdir(join(snapshot.changeDir, '.dsh')).catch(() => undefined)).toBeUndefined()
  })

  it('rejects an edit-read-restore that a content digest hides', async () => {
    const { dir, changeDir } = await signatureFixture()
    const before = await reviewedInputs(dir, changeDir, defaultGit)
    const beforeHash = signatureHash(before)
    const engine = join(dir, 'src', 'engine.ts')
    await writeFile(engine, 'export const value = 2\n')
    await new Promise((resolve) => setTimeout(resolve, 10))
    await writeFile(engine, 'export const value = 1\n')
    const after = await reviewedInputs(dir, changeDir, defaultGit)
    expect(changedInputPaths(before, after)).toContain('src/engine.ts')
    expect(signatureHash(after)).not.toBe(beforeHash)
    // A later unchanged re-check compares equal to its own capture.
    expect(signatureHash(await reviewedInputs(dir, changeDir, defaultGit))).toBe(
      signatureHash(after),
    )
  })
})
