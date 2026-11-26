import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  type CheckoutEntry,
  defaultGitRunner,
  GitCommandError,
  type GitOptions,
  type GitRunner,
  isInside,
  listCheckouts,
  parseWorktreeListZ,
  readRepository,
  readWorktree,
  resolveRepositoryIdentity,
  type WorktreeFacts,
} from '../src/host/git.ts'

const temporary: string[] = []

afterAll(async () => {
  await Promise.all(
    temporary.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }),
  )
})

function git(cwd: string, args: readonly string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
  })
}

async function newRepo(branch = 'main'): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'worktrees-git-'))
  temporary.push(root)
  git(root, ['init', '-q', '-b', branch])
  git(root, ['config', 'user.email', 'test@example.invalid'])
  git(root, ['config', 'user.name', 'worktree test'])
  git(root, ['config', 'commit.gpgsign', 'false'])
  await writeFile(join(root, 'README.md'), '# fixture\n', 'utf8')
  await writeFile(join(root, '.gitignore'), '.dsh/\n', 'utf8')
  git(root, ['add', '.'])
  git(root, ['commit', '-qm', 'fixture'])
  return root
}

function factsOf(facts: readonly WorktreeFacts[], suffix: string): WorktreeFacts {
  const found = facts.find((entry) => entry.checkout.path.endsWith(suffix))
  if (found === undefined) throw new Error(`no worktree ends with ${suffix}`)
  return found
}

describe('worktree inventory', () => {
  it('reads the primary checkout, a merged worktree, a dirty worktree, a detached checkout, and a nested snapshot', async () => {
    const root = await newRepo()
    const merged = join(root, '..', `${root.split(/[\\/]/u).pop() ?? 'repo'}-merged`)
    temporary.push(merged)
    git(root, ['worktree', 'add', '-q', '-b', 'lane-merged', merged])
    await writeFile(join(merged, 'merged.txt'), 'merged\n', 'utf8')
    git(merged, ['add', '.'])
    git(merged, ['commit', '-qm', 'lane work'])
    git(root, ['merge', '-q', '--ff-only', 'lane-merged'])

    const dirty = join(root, '..', `${root.split(/[\\/]/u).pop() ?? 'repo'}-dirty`)
    temporary.push(dirty)
    git(root, ['worktree', 'add', '-q', '-b', 'lane-dirty', dirty])
    await writeFile(join(dirty, 'committed.txt'), 'committed\n', 'utf8')
    git(dirty, ['add', 'committed.txt'])
    git(dirty, ['commit', '-qm', 'lane dirty work'])
    await writeFile(join(dirty, 'README.md'), 'changed\n', 'utf8')
    await writeFile(join(dirty, 'untracked.txt'), 'untracked\n', 'utf8')

    const detached = join(root, '..', `${root.split(/[\\/]/u).pop() ?? 'repo'}-detached`)
    temporary.push(detached)
    git(root, ['worktree', 'add', '-q', '--detach', detached, 'HEAD'])

    const snapshotParent = join(merged, '.dsh', 'workflows', 'snapshots')
    await mkdir(snapshotParent, { recursive: true })
    const snapshot = join(snapshotParent, 's-1')
    temporary.push(snapshot)
    git(merged, ['worktree', 'add', '-q', '--detach', snapshot, 'HEAD'])

    const repository = await readRepository(merged)
    const primary = factsOf(repository.worktrees, root.split(/[\\/]/u).pop() ?? 'repo')
    expect(primary.checkout.detached).toBe(false)
    expect(primary.changed).toEqual([])
    expect(repository.base).toBe('main')
    expect(repository.worktrees.length).toBe(5)

    const lane = factsOf(repository.worktrees, 'merged')
    expect(lane.merged).toBe(true)
    expect(lane.statusComplete).toBe(true)
    expect(lane.changed).toEqual([])
    expect(lane.contains.some((path) => path.endsWith('s-1'))).toBe(true)

    const dirtyFacts = factsOf(repository.worktrees, 'dirty')
    expect(dirtyFacts.merged).toBe(false)
    expect(dirtyFacts.changed.some((file) => file.path === 'README.md')).toBe(true)
    expect(dirtyFacts.changed.some((file) => file.path === 'untracked.txt')).toBe(true)

    const detachedFacts = factsOf(repository.worktrees, 'detached')
    expect(detachedFacts.checkout.detached).toBe(true)
    expect(detachedFacts.merged).toBe(true)
  })

  it('sees an untracked file even when status.showUntrackedFiles is no', async () => {
    const root = await newRepo()
    const lane = join(root, '..', `${root.split(/[\\/]/u).pop() ?? 'repo'}-hidden`)
    temporary.push(lane)
    git(root, ['worktree', 'add', '-q', '-b', 'lane-hidden', lane])
    git(root, ['config', 'status.showUntrackedFiles', 'no'])
    await writeFile(join(lane, 'hidden.txt'), 'hidden\n', 'utf8')
    try {
      const repository = await readRepository(lane)
      const hidden = factsOf(repository.worktrees, 'hidden')
      expect(hidden.changed.map((file) => file.path)).toContain('hidden.txt')
    } finally {
      git(root, ['config', '--unset', 'status.showUntrackedFiles'])
    }
  })

  it('marks a bounded status read truncated instead of silently trimming it', async () => {
    const root = await newRepo()
    const lane = join(root, '..', `${root.split(/[\\/]/u).pop() ?? 'repo'}-cap`)
    temporary.push(lane)
    git(root, ['worktree', 'add', '-q', '-b', 'lane-cap', lane])
    for (let index = 0; index < 40; index += 1) {
      await writeFile(join(lane, `file-${String(index)}.txt`), `content ${String(index)}\n`, 'utf8')
    }
    const identity = await resolveRepositoryIdentity(lane)
    const checkouts = await listCheckouts(lane)
    const entry = checkouts.find((checkout) => checkout.path.endsWith('cap')) as CheckoutEntry
    const facts = await readWorktree(entry, identity, { statusMaxBytes: 64 })
    expect(facts.statusComplete).toBe(false)
    expect(facts.statusIssue).toBeTruthy()
  })

  it('treats a timed-out status read as incomplete', async () => {
    const root = await newRepo()
    const lane = join(root, '..', `${root.split(/[\\/]/u).pop() ?? 'repo'}-timeout`)
    temporary.push(lane)
    git(root, ['worktree', 'add', '-q', '-b', 'lane-timeout', lane])
    const identity = await resolveRepositoryIdentity(lane)
    const checkouts = await listCheckouts(lane)
    const entry = checkouts.find((checkout) => checkout.path.endsWith('timeout')) as CheckoutEntry
    const hanging: GitOptions = {
      timeoutMs: 5,
      run: (args, cwd, options) =>
        args[0] === 'status'
          ? new Promise((done) => {
              options?.signal?.addEventListener(
                'abort',
                () => done({ stdout: Buffer.alloc(0), truncated: false }),
                { once: true },
              )
            })
          : defaultGitRunner(args, cwd, options),
    }
    const facts = await readWorktree(entry, identity, hanging)
    expect(facts.statusComplete).toBe(false)
    expect(facts.statusIssue).toContain('timed out')
  })

  it('detects an edited assume-unchanged file', async () => {
    const root = await newRepo()
    const lane = join(root, '..', `${root.split(/[\\/]/u).pop() ?? 'repo'}-flag`)
    temporary.push(lane)
    git(root, ['worktree', 'add', '-q', '-b', 'lane-flag', lane])
    await writeFile(join(lane, 'flagged.txt'), 'original\n', 'utf8')
    git(lane, ['add', 'flagged.txt'])
    git(lane, ['commit', '-qm', 'flagged file'], {
      GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z',
    })
    git(lane, ['update-index', '--assume-unchanged', 'flagged.txt'])
    await writeFile(join(lane, 'flagged.txt'), 'edited\n', 'utf8')
    const repository = await readRepository(lane)
    const flagged = factsOf(repository.worktrees, 'flag')
    expect(flagged.statusComplete).toBe(true)
    expect(flagged.changed).toEqual([])
    expect(flagged.flaggedComplete).toBe(true)
    expect(flagged.flagged).toContainEqual({
      path: 'flagged.txt',
      tag: 'h',
      differs: true,
    })
    // The edit is newer than the 2020 commit, so activity must advance.
    expect(flagged.lastActivityMs).toBeGreaterThan(Date.parse('2021-01-01T00:00:00Z'))
  })
})

describe('base resolution', () => {
  it('falls back to the primary checkout branch when main does not exist', async () => {
    const root = await newRepo('trunk')
    const repository = await readRepository(root)
    expect(repository.base).toBe('trunk')
    expect(repository.baseCommit).toBeTruthy()
  })

  it('resolves from a workspace nested below the repository root', async () => {
    const root = await newRepo()
    const nested = join(root, 'packages', 'nested')
    await mkdir(nested, { recursive: true })
    const repository = await readRepository(nested)
    expect(repository.base).toBe('main')
    expect(repository.primary.toLowerCase()).toBe(root.toLowerCase())
  })

  it('reports no base for a detached primary checkout without main', async () => {
    const root = await newRepo('trunk')
    git(root, ['checkout', '-q', '--detach', 'HEAD'])
    const repository = await readRepository(root)
    expect(repository.base).toBeUndefined()
    expect(repository.baseCommit).toBeUndefined()
  })
})

describe('populated submodule', () => {
  it('marks a checkout with a checked-out submodule as populated', async () => {
    const sub = await newRepo()
    const root = await newRepo()
    temporary.push(root)
    git(root, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'libs/sub'])
    git(root, ['commit', '-qm', 'add submodule'])
    const lane = join(root, '..', `${root.split(/[\\/]/u).pop() ?? 'repo'}-sub`)
    temporary.push(lane)
    git(root, ['worktree', 'add', '-q', '-b', 'lane-sub', lane])
    git(lane, [
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'update',
      '-q',
      '--init',
      '--recursive',
    ])
    const repository = await readRepository(lane)
    const submodule = factsOf(repository.worktrees, 'sub')
    expect(submodule.submodulePopulated).toBe(true)
  })
})

/** Read one lane checkout directly, with an injectable Git seam. */
async function laneFacts(lane: string, options: GitOptions = {}): Promise<WorktreeFacts> {
  const identity = await resolveRepositoryIdentity(lane)
  const checkouts = await listCheckouts(lane)
  const entry = checkouts.find(
    (checkout) => resolve(checkout.path).toLowerCase() === resolve(lane).toLowerCase(),
  )
  if (entry === undefined) throw new Error(`no checkout at ${lane}`)
  return readWorktree(entry, identity, options)
}

async function laneFor(root: string, name: string): Promise<string> {
  const lane = join(root, '..', `${root.split(/[\\/]/u).pop() ?? 'repo'}-${name}`)
  temporary.push(lane)
  git(root, ['worktree', 'add', '-q', '-b', `lane-${name}`, lane])
  return lane
}

describe('incomplete and opaque reads', () => {
  it('treats a failed index inspection as an opaque checkout', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'index-fail')
    const failing: GitRunner = (args, cwd, options) =>
      args[0] === 'ls-files'
        ? Promise.reject(new GitCommandError('fatal: index unreadable', 128))
        : defaultGitRunner(args, cwd, options)
    const facts = await laneFacts(lane, { run: failing })
    expect(facts.submodulePopulated).toBe(true)
    expect(facts.submoduleIssue).toContain('index')
  })

  it('marks an embedded repository as an incomplete status read', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'embedded')
    const embedded = join(lane, 'embedded')
    await mkdir(embedded, { recursive: true })
    git(embedded, ['init', '-q'])
    await writeFile(join(embedded, 'inner.txt'), 'inner\n', 'utf8')
    const facts = await laneFacts(lane)
    expect(facts.statusComplete).toBe(false)
    expect(facts.statusIssue).toContain('directory')
  })

  it('marks a status read that reaches the exact byte cap incomplete', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'cap-exact')
    await writeFile(join(lane, 'x'), '1', 'utf8')
    // `?? x` plus the NUL delimiter is exactly five bytes.
    const facts = await laneFacts(lane, { statusMaxBytes: 5 })
    expect(facts.statusComplete).toBe(false)
  })

  it('keeps a checkout whose commit time cannot be read', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'no-time')
    const hanging: GitRunner = (args, cwd, options) =>
      args[0] === 'log' && args.includes('--format=%ct')
        ? new Promise((_, reject) => {
            options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
              once: true,
            })
          })
        : defaultGitRunner(args, cwd, options)
    const facts = await laneFacts(lane, { run: hanging, timeoutMs: 20 })
    expect(facts.activityComplete).toBe(false)
    expect(facts.activityIssue).toContain('commit time')
  })

  it('marks a traversal warning as an incomplete status read', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'warning')
    const warning: GitRunner = (args, cwd, options) =>
      args[0] === 'status'
        ? Promise.resolve({
            stdout: Buffer.alloc(0),
            truncated: false,
            stderr: 'warning: could not open directory x: Permission denied',
          })
        : defaultGitRunner(args, cwd, options)
    const facts = await laneFacts(lane, { run: warning })
    expect(facts.statusComplete).toBe(false)
    expect(facts.statusIssue).toContain('warning')
  })

  it('parses a checkout path containing a newline', () => {
    const entries = parseWorktreeListZ(
      'worktree /tmp/a\nb\u0000HEAD abc\u0000branch refs/heads/main\u0000\u0000worktree /tmp/c\u0000HEAD def\u0000detached\u0000\u0000',
    )
    expect(entries.map((entry) => entry.path)).toEqual(['/tmp/a\nb', '/tmp/c'])
    expect(entries[1]?.detached).toBe(true)
  })

  it.skipIf(process.platform === 'win32')(
    'detects an executable-bit-only edit to a flagged file',
    async () => {
      const root = await newRepo()
      const lane = await laneFor(root, 'mode')
      await writeFile(join(lane, 'mode.txt'), 'same bytes\n', 'utf8')
      git(lane, ['add', 'mode.txt'])
      git(lane, ['commit', '-qm', 'mode file'])
      await chmod(join(lane, 'mode.txt'), 0o755)
      git(lane, ['update-index', '--assume-unchanged', 'mode.txt'])
      const facts = await laneFacts(lane)
      expect(facts.flagged).toContainEqual({ path: 'mode.txt', tag: 'h', differs: true })
    },
  )
})

describe('boundary and opaque-content guards', () => {
  it('keeps an inactive but populated submodule opaque', async () => {
    const sub = await newRepo()
    const root = await newRepo()
    git(root, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'libs/sub'])
    git(root, ['commit', '-qm', 'submodule'])
    const lane = await laneFor(root, 'inactive-sub')
    git(lane, ['-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init'])
    git(lane, ['config', 'submodule.libs/sub.active', 'false'])
    const facts = await laneFacts(lane)
    expect(facts.submodulePopulated).toBe(true)
  })

  it('rejects a fatal main lookup instead of selecting another base', async () => {
    const root = await newRepo('trunk')
    const failing: GitRunner = (args, cwd, options) =>
      args[0] === 'rev-parse' && args.includes('refs/heads/main^{commit}')
        ? Promise.reject(new GitCommandError('fatal: not a git repository', 128))
        : defaultGitRunner(args, cwd, options)
    await expect(resolveRepositoryIdentity(root, { run: failing })).rejects.toThrow('fatal')
  })

  it('rejects a truncated worktree inventory', async () => {
    const root = await newRepo()
    const truncated: GitRunner = async (args, cwd, options) =>
      args[0] === 'worktree'
        ? {
            stdout: Buffer.from(
              'worktree /x\u0000HEAD abc\u0000branch refs/heads/main\u0000\u0000',
            ),
            truncated: true,
            stderr: '',
          }
        : defaultGitRunner(args, cwd, options)
    await expect(listCheckouts(root, { run: truncated })).rejects.toThrow('truncated')
  })

  it('ignores an unchanged flagged file when computing activity', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'flag-old')
    await writeFile(join(lane, 'f.txt'), 'same\n', 'utf8')
    git(lane, ['add', 'f.txt'])
    git(lane, ['commit', '-qm', 'flagged'], {
      GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z',
    })
    git(lane, ['update-index', '--assume-unchanged', 'f.txt'])
    await utimes(join(lane, 'f.txt'), new Date(), new Date())
    const facts = await laneFacts(lane)
    expect(facts.flagged).toContainEqual({ path: 'f.txt', tag: 'h', differs: false })
    expect(facts.lastActivityMs).toBeLessThan(Date.parse('2021-01-01T00:00:00Z'))
  })

  it('treats a filesystem root as a containment prefix', () => {
    // `resolve('/')` is the current drive root on Windows and `/` elsewhere;
    // both must accept a child directly below the root.
    expect(isInside('/', '/.dsh/worktrees')).toBe(true)
  })
})
