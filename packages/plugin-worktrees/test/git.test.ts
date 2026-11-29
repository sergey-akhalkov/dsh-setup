import { execFileSync } from 'node:child_process'
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  type CheckoutEntry,
  containedLeaf,
  contentDigest,
  DigestBudget,
  defaultGitRunner,
  digestInside,
  type FileIdentity,
  GitCommandError,
  type GitOptions,
  type GitRunner,
  isCanonicalInside,
  isInside,
  listCheckouts,
  matchPathIndex,
  parseWorktreeListZ,
  readBoundedMarker,
  readCandidateWorktree,
  readIndexLines,
  readNestedCheckouts,
  readRepository,
  readWorktree,
  removeCheckout,
  resolveRepositoryIdentity,
  sameFilesystemEntry,
  type WorktreeFacts,
} from '../src/host/git.ts'
import { planWorktree } from '../src/host/policy.ts'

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

const templates = new Map<string, string>()

/** One initialized repository per base branch, rebuilt only on first use. */
async function templateRepo(branch: string): Promise<string> {
  const cached = templates.get(branch)
  if (cached !== undefined) return cached
  const root = await mkdtemp(join(tmpdir(), 'worktrees-git-template-'))
  temporary.push(root)
  git(root, ['init', '-q', '-b', branch])
  git(root, ['config', 'user.email', 'test@example.invalid'])
  git(root, ['config', 'user.name', 'worktree test'])
  git(root, ['config', 'commit.gpgsign', 'false'])
  await writeFile(join(root, 'README.md'), '# fixture\n', 'utf8')
  await writeFile(join(root, '.gitignore'), '.dsh/\n', 'utf8')
  git(root, ['add', '.'])
  git(root, ['commit', '-qm', 'fixture'])
  templates.set(branch, root)
  return root
}

/** A fresh copy of the branch's fixture, so a case still gets its own repository. */
async function newRepo(branch = 'main'): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'worktrees-git-'))
  temporary.push(root)
  await cp(await templateRepo(branch), root, { recursive: true, preserveTimestamps: true })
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
    // A primary checkout has no worktree registration: its directory is the age.
    const directoryStats = await stat(root)
    if (directoryStats.birthtimeMs > 0) {
      expect(primary.createdComplete).toBe(true)
      expect(primary.createdMs).toBe(directoryStats.birthtimeMs)
    } else {
      expect(primary.createdComplete).toBe(false)
    }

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

  it('refuses a flagged regular file replaced by a leaf symlink before hashing', async ({
    skip,
  }) => {
    const root = await newRepo()
    const lane = await laneFor(root, 'flagged-symlink')
    await writeFile(join(lane, 'leaf.txt'), 'tracked\n', 'utf8')
    await writeFile(join(lane, 'clean.txt'), 'clean\n', 'utf8')
    git(lane, ['add', 'leaf.txt', 'clean.txt'])
    git(lane, ['commit', '-qm', 'leaf'])
    git(lane, ['update-index', '--assume-unchanged', 'leaf.txt', 'clean.txt'])
    const outside = await mkdtemp(join(tmpdir(), 'git-symlink-'))
    temporary.push(outside)
    await writeFile(join(outside, 'target.txt'), 'outside\n', 'utf8')
    await rm(join(lane, 'leaf.txt'))
    try {
      await symlink(join(outside, 'target.txt'), join(lane, 'leaf.txt'))
    } catch {
      skip()
      return
    }
    const facts = await laneFacts(lane)
    expect(facts.flaggedComplete).toBe(false)
    expect(facts.flaggedIssue).toContain('symlink')
    expect(facts.flagged).toContainEqual({ path: 'leaf.txt', tag: 'h', differs: true })
    expect(facts.flagged).toContainEqual({ path: 'clean.txt', tag: 'h', differs: false })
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

  it('detects an edited skip-worktree file', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'skip-worktree')
    await writeFile(join(lane, 'skipped.txt'), 'original\n', 'utf8')
    git(lane, ['add', 'skipped.txt'])
    git(lane, ['commit', '-qm', 'skip-worktree file'], {
      GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z',
    })
    git(lane, ['update-index', '--skip-worktree', 'skipped.txt'])
    await writeFile(join(lane, 'skipped.txt'), 'edited\n', 'utf8')
    expect(git(lane, ['status', '--porcelain'])).toBe('')
    const facts = await laneFacts(lane)
    expect(facts.statusComplete).toBe(true)
    expect(facts.changed).toEqual([])
    expect(facts.flaggedComplete).toBe(true)
    expect(facts.flagged).toContainEqual({ path: 'skipped.txt', tag: 'S', differs: true })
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
    expect(repository.primary.toLowerCase()).toBe((await canonicalFixturePath(root)).toLowerCase())
  })

  it('reports no base for a detached primary checkout without main', async () => {
    const root = await newRepo('trunk')
    git(root, ['checkout', '-q', '--detach', 'HEAD'])
    const repository = await readRepository(root)
    expect(repository.base).toBeUndefined()
    expect(repository.baseCommit).toBeUndefined()
  })

  it('resolves one common directory for the root, a nested workspace, and a linked checkout', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'common-dir')
    const nested = join(root, 'packages', 'nested')
    await mkdir(nested, { recursive: true })
    // An older Git can echo the unknown `--path-format` option and still exit
    // zero, so the reader must not trust that form.
    const legacy: GitRunner = async (args, cwd, options) =>
      args[0] === 'rev-parse' && args.includes('--path-format=absolute')
        ? {
            stdout: Buffer.from("error: unknown option `path-format=absolute'\n.git\n"),
            truncated: false,
            stderr: '',
          }
        : defaultGitRunner(args, cwd, options)
    const identities = await Promise.all(
      [root, nested, lane].map((workspace) =>
        resolveRepositoryIdentity(workspace, { run: legacy }),
      ),
    )
    const commonDirs = identities.map((identity) => identity.commonDir.toLowerCase())
    expect(new Set(commonDirs).size).toBe(1)
    expect(commonDirs[0]).toContain('.git')
    expect(identities.every((identity) => !identity.bare)).toBe(true)
  })

  it('refuses an unverifiable common directory instead of a lexical fallback', async () => {
    const root = await newRepo()
    // Only Git's newline is stripped; the trailing space is part of the path,
    // which does not exist, so the identity cannot be proven.
    const spaced = `${resolve(root, '.git')} `
    const spacedRunner: GitRunner = async (args, cwd, options) =>
      args[0] === 'rev-parse' && args.includes('--git-common-dir')
        ? { stdout: Buffer.from(`${spaced}\n`), truncated: false, stderr: '' }
        : defaultGitRunner(args, cwd, options)
    await expect(resolveRepositoryIdentity(root, { run: spacedRunner })).rejects.toThrow(
      'could not be resolved',
    )
  })

  it.skipIf(process.platform === 'win32')(
    'resolves a common directory whose name ends in a space',
    async () => {
      const seed = await newRepo()
      const name = seed.split(/[\\/]/u).pop() ?? 'repo'
      const bare = join(seed, '..', `${name}-bare.git `)
      temporary.push(bare)
      git(seed, ['clone', '-q', '--bare', seed, bare])
      const lane = join(seed, '..', `${name}-spaced-lane`)
      temporary.push(lane)
      git(bare, ['worktree', 'add', '-q', '-b', 'lane-spaced', lane])
      const bareIdentity = await resolveRepositoryIdentity(bare)
      const laneIdentity = await resolveRepositoryIdentity(lane)
      // The bare workspace returns `.`; the linked one returns the absolute
      // path. Both must keep the trailing space and agree.
      expect(laneIdentity.commonDir.endsWith(' ')).toBe(true)
      expect(bareIdentity.commonDir).toBe(laneIdentity.commonDir)
    },
  )

  it.skipIf(process.platform === 'win32')(
    'preserves a carriage return at the end of a common-directory name',
    async () => {
      const seed = await newRepo()
      const name = seed.split(/[\\/]/u).pop() ?? 'repo'
      const bare = join(seed, '..', `${name}-bare.git\r`)
      temporary.push(bare)
      git(seed, ['clone', '-q', '--bare', seed, bare])
      const lane = join(seed, '..', `${name}-cr-lane`)
      temporary.push(lane)
      git(bare, ['worktree', 'add', '-q', '-b', 'lane-cr', lane])
      const bareIdentity = await resolveRepositoryIdentity(bare)
      const laneIdentity = await resolveRepositoryIdentity(lane)
      // On POSIX the CR is path content, not part of Git's CRLF terminator.
      expect(laneIdentity.commonDir.endsWith('\r')).toBe(true)
      expect(bareIdentity.commonDir).toBe(laneIdentity.commonDir)
    },
  )
})

describe('bare repository', () => {
  it('reports no checkout-backed primary for a linked worktree', async () => {
    const seed = await newRepo()
    const name = seed.split(/[\\/]/u).pop() ?? 'repo'
    const bare = join(seed, '..', `${name}-bare.git`)
    temporary.push(bare)
    git(seed, ['clone', '-q', '--bare', seed, bare])
    const lane = join(seed, '..', `${name}-bare-lane`)
    temporary.push(lane)
    git(bare, ['worktree', 'add', '-q', '-b', 'lane-bare', lane])
    const checkouts = await listCheckouts(lane)
    expect(checkouts[0]?.bare).toBe(true)
    const identity = await resolveRepositoryIdentity(lane)
    expect(identity.bare).toBe(true)
    // The primary is the bare Git directory, so it is not a report root.
    expect(identity.primary.toLowerCase()).toBe((await canonicalFixturePath(bare)).toLowerCase())
    expect(identity.commonDir.toLowerCase()).toBe((await canonicalFixturePath(bare)).toLowerCase())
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
    // The submodule checkout is classified as a gitlink, not another repository.
    expect(submodule.submoduleCheckouts).toEqual(['libs/sub'])
    expect(submodule.nestedCheckouts).toEqual([])
  })

  it('marks a nonempty gitlink directory without a .git marker as populated', async () => {
    const sub = await newRepo()
    const root = await newRepo()
    const sha = git(sub, ['rev-parse', 'HEAD']).trim()
    git(root, ['update-index', '--add', '--cacheinfo', `160000,${sha},libs/sub`])
    git(root, ['commit', '-qm', 'gitlink'])
    const lane = await laneFor(root, 'gitlink-dir')
    await mkdir(join(lane, 'libs', 'sub'), { recursive: true })
    await writeFile(join(lane, 'libs', 'sub', 'left-over.txt'), 'left over\n', 'utf8')
    const facts = await laneFacts(lane)
    expect(facts.statusComplete).toBe(true)
    expect(facts.submodulePopulated).toBe(true)
  })

  it('keeps a populated submodule whose gitlink was staged for removal', async () => {
    const sub = await newRepo()
    const root = await newRepo()
    git(root, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'libs/sub'])
    git(root, ['commit', '-qm', 'add submodule'])
    const lane = await laneFor(root, 'staged-submodule')
    git(lane, ['-c', 'protocol.file.allow=always', 'submodule', 'update', '-q', '--init'])
    git(lane, ['rm', '-q', '--cached', 'libs/sub'])
    await writeFile(join(lane, 'libs', 'sub', 'edited.txt'), 'edited\n', 'utf8')
    const facts = await laneFacts(lane)
    expect(facts.changed.some((file) => file.path === 'libs/sub')).toBe(true)
    // The index has no gitlink any more, so only HEAD reveals the checkout.
    expect(facts.submodulePopulated).toBe(true)
  })

  it('does not enumerate a gitlink through an escaping parent link', async ({ skip }) => {
    const outside = await newRepo()
    const root = await newRepo()
    const sha = git(outside, ['rev-parse', 'HEAD']).trim()
    git(root, ['update-index', '--add', '--cacheinfo', `160000,${sha},libs/sub`])
    git(root, ['commit', '-qm', 'gitlink'])
    const lane = await laneFor(root, 'gitlink-escape')
    try {
      await symlink(outside, join(lane, 'libs'), process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      skip()
      return
    }
    const facts = await laneFacts(lane)
    // The gitlink path resolves outside; its directory must not be listed.
    expect(facts.submodulePopulated).toBe(true)
    expect(facts.submoduleIssue).toContain('outside')
  })
})

describe('nested checkouts', () => {
  it('reports an independent checkout nested under an ignored directory', async () => {
    const root = await newRepo()
    await writeFile(join(root, '.gitignore'), '.dsh/\nignored/\n', 'utf8')
    git(root, ['add', '.gitignore'])
    git(root, ['commit', '-qm', 'ignore nested checkout'])
    const lane = await laneFor(root, 'nested-ignored')
    const nested = join(lane, 'ignored', 'nested')
    await mkdir(nested, { recursive: true })
    git(nested, ['init', '-q'])
    await writeFile(join(nested, 'dirty.txt'), 'dirty\n', 'utf8')
    // The ignored child is invisible to the parent's ordinary status.
    expect(git(lane, ['status', '--porcelain'])).toBe('')
    const facts = await laneFacts(lane)
    expect(facts.nestedComplete).toBe(true)
    expect(facts.nestedCheckouts).toEqual(['ignored/nested'])
  })

  it('reports every independent nested checkout, not only the first', async () => {
    const root = await newRepo()
    await writeFile(join(root, '.gitignore'), '.dsh/\nignored/\n', 'utf8')
    git(root, ['add', '.gitignore'])
    git(root, ['commit', '-qm', 'ignore nested checkouts'])
    const lane = await laneFor(root, 'nested-many')
    for (const name of ['alpha', 'beta']) {
      const nested = join(lane, 'ignored', name)
      await mkdir(nested, { recursive: true })
      git(nested, ['init', '-q'])
    }
    const facts = await laneFacts(lane)
    expect(facts.nestedComplete).toBe(true)
    expect([...facts.nestedCheckouts].sort()).toEqual(['ignored/alpha', 'ignored/beta'])
    expect(facts.submoduleCheckouts).toEqual([])
  })

  it.skipIf(process.platform !== 'win32')(
    'detects a case-variant Git marker on Windows',
    async () => {
      const root = await newRepo()
      await writeFile(join(root, '.gitignore'), '.dsh/\nignored/\n', 'utf8')
      git(root, ['add', '.gitignore'])
      git(root, ['commit', '-qm', 'ignore nested checkout'])
      const lane = await laneFor(root, 'nested-case')
      const marker = join(lane, 'ignored', 'nested', '.GIT')
      await mkdir(marker, { recursive: true })
      await writeFile(join(marker, 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
      const facts = await laneFacts(lane)
      expect(facts.nestedComplete).toBe(true)
      expect(facts.nestedCheckouts).toEqual(['ignored/nested'])
    },
  )

  it('stops a wide directory at the scan budget', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'nested-wide')
    const wide = join(lane, 'wide')
    await mkdir(wide, { recursive: true })
    for (let start = 0; start < 2_100; start += 300) {
      const end = Math.min(start + 300, 2_100)
      await Promise.all(
        Array.from({ length: end - start }, (_, offset) =>
          mkdir(join(wide, `d${String(start + offset).padStart(4, '0')}`)),
        ),
      )
    }
    const facts = await laneFacts(lane)
    expect(facts.nestedComplete).toBe(false)
    expect(facts.nestedIssue).toContain('directories')
  })

  it('consumes a wide directory lazily and stops at the budget', async () => {
    const entries = Array.from({ length: 2_100 }, (_, index) => ({
      name: `d${String(index).padStart(4, '0')}`,
      isDirectory: () => true,
    }))
    let consumed = 0
    async function* stream() {
      for (const entry of entries) {
        consumed += 1
        yield entry
      }
    }
    const result = await readNestedCheckouts('virtual', async () => stream())
    expect(result.complete).toBe(false)
    expect(result.issue).toContain('directories')
    expect(consumed).toBeLessThan(entries.length)
  })

  it('stops a wide directory walk when cancellation arrives mid-directory', async () => {
    const controller = new AbortController()
    let consumed = 0
    async function* stream() {
      for (const name of ['a', 'b', 'c', 'd']) {
        consumed += 1
        if (consumed === 2) controller.abort()
        yield { name, isDirectory: () => true }
      }
    }
    const result = await readNestedCheckouts(
      'root',
      async () => stream(),
      async () => false,
      async () => false,
      controller.signal,
    )
    expect(result.complete).toBe(false)
    expect(result.issue).toContain('cancelled')
    expect(consumed).toBeLessThan(4)
  })

  it('records a Git marker that appears during enumeration', async () => {
    async function* entries(items: Array<{ name: string; isDirectory: () => boolean }>) {
      for (const item of items) yield item
    }
    const rootEntries = [{ name: 'child', isDirectory: () => true }]
    const childEntries = [{ name: '.git', isDirectory: () => true }]
    const openDirectory = async (path: string) => {
      if (path === 'root') return entries(rootEntries)
      if (path === join('root', 'child')) return entries(childEntries)
      throw new Error(`unexpected directory: ${path}`)
    }
    const result = await readNestedCheckouts('root', openDirectory, async () => false)
    expect(result.checkouts).toEqual(['child'])
    expect(result.complete).toBe(true)
  })

  it('records a case-variant marker resolved by the filesystem', async () => {
    async function* entries(items: Array<{ name: string; isDirectory: () => boolean }>) {
      for (const item of items) yield item
    }
    const rootEntries = [{ name: 'child', isDirectory: () => true }]
    const childEntries = [{ name: '.GIT', isDirectory: () => true }]
    const openDirectory = async (path: string) => {
      if (path === 'root') return entries(rootEntries)
      if (path === join('root', 'child')) return entries(childEntries)
      throw new Error(`unexpected directory: ${path}`)
    }
    let probes = 0
    const result = await readNestedCheckouts('root', openDirectory, async () => {
      probes += 1
      return probes > 1
    })
    expect(result.checkouts).toEqual(['child'])
    expect(result.complete).toBe(true)
  })

  it('compares file IDs above 2^53 without rounding', async () => {
    const identity = (ino: bigint): FileIdentity => ({
      dev: 1n,
      ino,
      isDirectory: () => true,
      isFile: () => false,
      isSymbolicLink: () => false,
    })
    const read = async (path: string): Promise<FileIdentity> =>
      identity(path === 'b' ? 9_007_199_254_740_993n : 9_007_199_254_740_992n)
    // The numeric Stats fields round these to the same Number.
    expect(Number(9_007_199_254_740_992n)).toBe(Number(9_007_199_254_740_993n))
    expect(await sameFilesystemEntry('a', 'b', read)).toBe(false)
    expect(await sameFilesystemEntry('a', 'a', read)).toBe(true)
  })

  it('traverses a .GIT directory when its filesystem identity is distinct', async () => {
    async function* entries(items: Array<{ name: string; isDirectory: () => boolean }>) {
      for (const item of items) yield item
    }
    const rootEntries = [
      { name: '.git', isDirectory: () => true },
      { name: '.GIT', isDirectory: () => true },
    ]
    const gitEntries = [{ name: 'nested', isDirectory: () => true }]
    const openDirectory = async (path: string) => {
      if (path === 'root') return entries(rootEntries)
      if (path === join('root', '.GIT')) return entries(gitEntries)
      if (path === join('root', '.git')) return entries([])
      throw new Error(`unexpected directory: ${path}`)
    }
    const readIdentity = async (path: string): Promise<FileIdentity> => ({
      dev: 1n,
      ino: path.endsWith('.GIT') ? 9_007_199_254_740_993n : 9_007_199_254_740_992n,
      isDirectory: () => true,
      isFile: () => false,
      isSymbolicLink: () => false,
    })
    const result = await readNestedCheckouts(
      'root',
      openDirectory,
      async (path) => path === join('root', '.GIT', 'nested'),
      // Production comparison, with distinct IDs whose Numbers would round equal.
      (left, right) => sameFilesystemEntry(left, right, readIdentity),
    )
    expect(result.complete).toBe(true)
    expect(result.checkouts).toEqual(['.GIT/nested'])
  })

  it.skipIf(process.platform === 'win32' || process.platform === 'darwin')(
    'traverses a distinct .GIT directory at the checkout root',
    async () => {
      const root = await newRepo()
      const lane = await laneFor(root, 'distinct-git-dir')
      const nested = join(lane, '.GIT', 'nested')
      await mkdir(nested, { recursive: true })
      git(nested, ['init', '-q'])
      const facts = await laneFacts(lane)
      expect(facts.nestedComplete).toBe(true)
      expect(facts.nestedCheckouts).toContain('.GIT/nested')
    },
  )
})

describe('creation time', () => {
  it('uses the registration time for a lane added into an existing directory', async (ctx) => {
    const root = await newRepo()
    const lane = join(root, '..', `${root.split(/[\\/]/u).pop() ?? 'repo'}-existing-dir`)
    temporary.push(lane)
    await mkdir(lane)
    git(root, ['worktree', 'add', '-q', '-b', 'lane-existing-dir', lane])
    await writeFile(join(lane, 'old.txt'), 'old\n', 'utf8')
    git(lane, ['add', 'old.txt'])
    git(lane, ['commit', '-qm', 'old work'], {
      GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z',
    })
    const adminRoot = join(root, '.git', 'worktrees')
    const [id] = await readdir(adminRoot)
    if (id === undefined) throw new Error('the worktree registration is missing')
    const adminDir = join(adminRoot, id)
    const adminStats = await stat(adminDir)
    const expected =
      adminStats.birthtimeMs > 0
        ? adminStats.birthtimeMs
        : (await stat(join(adminDir, 'gitdir'))).birthtimeMs
    if (expected === 0) {
      ctx.skip('the filesystem records no birth time')
      return
    }
    const facts = await laneFacts(lane)
    expect(facts.createdComplete).toBe(true)
    // The pre-existing destination directory's birth time is not the age.
    expect(facts.createdMs).toBe(expected)
    expect(facts.createdMs).toBeGreaterThan(Date.parse('2021-01-01T00:00:00Z'))
  })

  it.skipIf(process.platform !== 'win32')(
    'accepts a case-variant worktree registration directory',
    async (ctx) => {
      const root = await newRepo()
      const lane = await laneFor(root, 'case-registration')
      const adminRoot = join(root, '.git', 'worktrees')
      const moved = join(root, '.git', 'worktrees-moved')
      try {
        await rename(adminRoot, moved)
        await rename(moved, join(root, '.git', 'WorkTrees'))
      } catch {
        ctx.skip('the volume does not allow a case-only rename')
        return
      }
      const [id] = await readdir(join(root, '.git', 'WorkTrees'))
      if (id === undefined) {
        ctx.skip('the worktree registration is missing')
        return
      }
      try {
        // The linked checkout's gitfile still spells the parent in lowercase;
        // a case-sensitive directory would fail before the reader is tested.
        await realpath(join(root, '.git', 'worktrees', id))
      } catch {
        ctx.skip('the lowercase registration path does not resolve on this volume')
        return
      }
      const facts = await laneFacts(lane)
      expect(facts.createdComplete).toBe(true)
      expect(facts.createdIssue).toBeUndefined()
    },
  )

  it.skipIf(process.platform !== 'win32')(
    'refuses a worktree registration junction outside the common directory',
    async (ctx) => {
      const root = await newRepo()
      const lane = await laneFor(root, 'registration-junction')
      const identity = await resolveRepositoryIdentity(root)
      const checkouts = await listCheckouts(root)
      const entry = await checkoutAt(checkouts, lane)
      if (entry === undefined) {
        ctx.skip('the worktree registration is missing')
        return
      }
      const outside = join(root, '..', `${root.split(/[\\/]/u).pop() ?? 'repo'}-admin`)
      temporary.push(outside)
      await mkdir(outside, { recursive: true })
      const adminRoot = join(root, '.git', 'worktrees')
      try {
        await rename(adminRoot, join(outside, 'worktrees'))
        await symlink(join(outside, 'worktrees'), adminRoot, 'junction')
      } catch {
        ctx.skip('the volume does not allow a junction')
        return
      }
      const facts = await readWorktree(entry, identity)
      expect(facts.createdComplete).toBe(false)
      expect(facts.createdIssue).toContain('outside')
    },
  )

  it('reports an unproven creation time when the registration cannot be read', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'creation-unknown')
    await rm(join(lane, '.git'))
    await writeFile(
      join(lane, '.git'),
      `gitdir: ${join(root, '.git', 'worktrees', 'missing')}\n`,
      'utf8',
    )
    const identity = await resolveRepositoryIdentity(root)
    const checkouts = await listCheckouts(root)
    const entry = await checkoutAt(checkouts, lane)
    if (entry === undefined) throw new Error(`no checkout at ${lane}`)
    const facts = await readWorktree(entry, identity)
    expect(facts.createdComplete).toBe(false)
    expect(facts.createdIssue).toBeTruthy()
    // The directory birth time remains the display fallback; zero is valid on a
    // filesystem that records no birth time.
    const laneStats = await stat(lane)
    expect(facts.createdMs).toBe(laneStats.birthtimeMs)
  })

  it('does not load an oversized registration marker', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'oversized-marker')
    await rm(join(lane, '.git'))
    await writeFile(join(lane, '.git'), `gitdir: ${'x'.repeat(2 * 1024 * 1024)}`, 'utf8')
    const identity = await resolveRepositoryIdentity(root)
    const checkouts = await listCheckouts(root)
    const entry = await checkoutAt(checkouts, lane)
    if (entry === undefined) throw new Error(`no checkout at ${lane}`)
    const facts = await readWorktree(entry, identity)
    expect(facts.createdComplete).toBe(false)
    expect(facts.createdIssue).toContain('1 MiB')
  })

  it('reads a gitfile through a short first read and rejects overflow', async () => {
    const chunks = [Buffer.from('gitdir: /x'), Buffer.from('yz')]
    let index = 0
    const short = {
      read: async (buffer: Buffer, offset: number, length: number) => {
        const chunk = chunks[index++] ?? Buffer.alloc(0)
        const take = chunk.subarray(0, length)
        take.copy(buffer, offset)
        return { bytesRead: take.length, buffer }
      },
    }
    expect(
      await readBoundedMarker(short as unknown as Parameters<typeof readBoundedMarker>[0]),
    ).toBe('gitdir: /xyz')
    expect(index).toBeGreaterThan(1)

    const oversized = Buffer.alloc(1024 * 1024 + 1, 0x61)
    const overflow = {
      read: async (buffer: Buffer, offset: number, length: number) => {
        const take = oversized.subarray(0, length)
        take.copy(buffer, offset)
        return { bytesRead: take.length, buffer }
      },
    }
    expect(
      await readBoundedMarker(overflow as unknown as Parameters<typeof readBoundedMarker>[0]),
    ).toBeUndefined()
  })

  it.skipIf(process.platform === 'win32')(
    'reads a gitfile path containing an embedded newline',
    async () => {
      const container = await newRepo()
      const root = join(container, 'repo\nname')
      await mkdir(root)
      git(root, ['init', '-q'])
      git(root, ['config', 'user.email', 'test@example.com'])
      git(root, ['config', 'user.name', 'test'])
      await writeFile(join(root, 'seed.txt'), 'seed\n', 'utf8')
      git(root, ['add', 'seed.txt'])
      git(root, ['commit', '-qm', 'seed'])
      const name = root.split(/[\\/]/u).pop() ?? 'repo'
      const lane = join(root, '..', `${name}-lane`)
      temporary.push(lane)
      git(root, ['worktree', 'add', '-q', '-b', 'lane-newline-path', lane])
      const identity = await resolveRepositoryIdentity(root)
      const checkouts = await listCheckouts(root)
      const entry = await checkoutAt(checkouts, lane)
      if (entry === undefined) throw new Error(`no checkout at ${lane}`)
      const facts = await readWorktree(entry, identity)
      // The admin path contains the root's newline; the full gitfile is parsed.
      const [id] = await readdir(join(root, '.git', 'worktrees'))
      if (id === undefined) throw new Error('the worktree registration is missing')
      const adminDir = join(root, '.git', 'worktrees', id)
      const adminBirth = (await stat(adminDir)).birthtimeMs
      const gitdirBirth = (await stat(join(adminDir, 'gitdir'))).birthtimeMs
      if (adminBirth === 0 && gitdirBirth === 0) {
        // The path parsed correctly; only the timestamp is unavailable.
        expect(facts.createdComplete).toBe(false)
        expect(facts.createdIssue).toContain('not available')
      } else {
        expect(facts.createdComplete).toBe(true)
      }
    },
  )

  it.skipIf(process.platform === 'win32')('reads a CRLF-terminated gitfile on POSIX', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'crlf-gitfile')
    const marker = join(lane, '.git')
    const original = await readFile(marker, 'utf8')
    const admin = original.replace(/^gitdir: /u, '').replace(/\r?\n$/u, '')
    await writeFile(marker, `gitdir: ${admin}\r\n`, 'utf8')
    const adminPath = resolve(lane, admin)
    const identity = await resolveRepositoryIdentity(root)
    const checkouts = await listCheckouts(root)
    const entry = await checkoutAt(checkouts, lane)
    if (entry === undefined) throw new Error(`no checkout at ${lane}`)
    const facts = await readWorktree(entry, identity)
    const adminBirth = (await stat(adminPath)).birthtimeMs
    const gitdirBirth = (await stat(join(adminPath, 'gitdir'))).birthtimeMs
    if (adminBirth === 0 && gitdirBirth === 0) {
      expect(facts.createdComplete).toBe(false)
      expect(facts.createdIssue).toContain('not available')
    } else {
      expect(facts.createdComplete).toBe(true)
    }
  })
})

/** Read one lane checkout directly, with an injectable Git seam. */
async function laneFacts(lane: string, options: GitOptions = {}): Promise<WorktreeFacts> {
  const identity = await resolveRepositoryIdentity(lane)
  const checkouts = await listCheckouts(lane)
  const entry = await checkoutAt(checkouts, lane)
  if (entry === undefined) throw new Error(`no checkout at ${lane}`)
  return readWorktree(entry, identity, options)
}

async function laneFor(root: string, name: string): Promise<string> {
  const lane = join(root, '..', `${root.split(/[\\/]/u).pop() ?? 'repo'}-${name}`)
  temporary.push(lane)
  git(root, ['worktree', 'add', '-q', '-b', `lane-${name}`, lane])
  return lane
}

/**
 * Canonical path for fixture comparisons: on Windows a temp path can be
 * reported in its short 8.3 form while Git and realpath return the long form.
 * A removed fixture path keeps its canonical ancestry with the missing tail.
 */
async function canonicalFixturePath(path: string): Promise<string> {
  let current = resolve(path)
  const missing: string[] = []
  for (;;) {
    try {
      const real = await realpath(current)
      return missing.length === 0 ? real : join(real, ...missing.reverse())
    } catch {
      const parent = dirname(current)
      if (parent === current) return resolve(path)
      missing.push(basename(current))
      current = parent
    }
  }
}

function foldFixturePath(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

/** Compare two fixture paths in canonical form (short 8.3 vs long temp path). */
async function sameFixturePath(left: string, right: string): Promise<boolean> {
  return (
    foldFixturePath(await canonicalFixturePath(left)) ===
    foldFixturePath(await canonicalFixturePath(right))
  )
}

/** The registered checkout for a fixture path, compared in canonical form. */
async function checkoutAt(
  checkouts: readonly CheckoutEntry[],
  path: string,
): Promise<CheckoutEntry | undefined> {
  const wanted = foldFixturePath(await canonicalFixturePath(path))
  for (const checkout of checkouts) {
    if (foldFixturePath(await canonicalFixturePath(checkout.path)) === wanted) return checkout
  }
  return undefined
}

/** The repository row for a fixture path, compared in canonical form. */
async function rowAt(
  repository: Awaited<ReturnType<typeof readRepository>>,
  path: string,
): Promise<WorktreeFacts | undefined> {
  const wanted = foldFixturePath(await canonicalFixturePath(path))
  for (const row of repository.worktrees) {
    if (foldFixturePath(await canonicalFixturePath(row.checkout.path)) === wanted) return row
  }
  return undefined
}

describe('incomplete and opaque reads', () => {
  it('revalidates an assume-unchanged file after the containment walk', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'flagged-walk')
    await writeFile(join(lane, 'hidden.txt'), 'committed\n', 'utf8')
    git(lane, ['add', 'hidden.txt'])
    git(lane, ['commit', '-qm', 'hidden file'])
    git(lane, ['update-index', '--assume-unchanged', 'hidden.txt'])
    let edited = false
    const runner: GitRunner = async (args, cwd, options) => {
      // The index listing belongs to the submodule/containment phase, which
      // runs after the first flagged read and before the status read.
      if (
        !edited &&
        (await sameFixturePath(cwd, lane)) &&
        args[0] === 'ls-files' &&
        args.includes('-s') &&
        args.includes('-z')
      ) {
        edited = true
        await writeFile(join(lane, 'hidden.txt'), 'edited during the walk\n', 'utf8')
      }
      return defaultGitRunner(args, cwd, options)
    }
    const facts = await laneFacts(lane, { run: runner })
    expect(edited).toBe(true)
    expect(facts.flaggedComplete).toBe(true)
    expect(facts.flagged).toContainEqual({ path: 'hidden.txt', tag: 'h', differs: true })
  })

  it('detects a file that becomes flagged and edited during the walk', {
    timeout: 120_000,
  }, async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'flagged-late')
    await writeFile(join(lane, 'late.txt'), 'committed\n', 'utf8')
    git(lane, ['add', 'late.txt'])
    git(lane, ['commit', '-qm', 'late flagged file'])
    let changed = false
    const runner: GitRunner = async (args, cwd, options) => {
      if (
        !changed &&
        (await sameFixturePath(cwd, lane)) &&
        args[0] === 'ls-files' &&
        args.includes('-s') &&
        args.includes('-z')
      ) {
        changed = true
        git(lane, ['update-index', '--assume-unchanged', 'late.txt'])
        await writeFile(join(lane, 'late.txt'), 'edited after becoming flagged\n', 'utf8')
      }
      return defaultGitRunner(args, cwd, options)
    }
    const facts = await laneFacts(lane, { run: runner })
    expect(changed).toBe(true)
    expect(facts.changed).toEqual([])
    expect(facts.flaggedComplete).toBe(true)
    expect(facts.flagged).toContainEqual({ path: 'late.txt', tag: 'h', differs: true })
  })

  it('finds a nested checkout created during the final flagged-file hash', {
    timeout: 120_000,
  }, async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'flag-hash-nested')
    await writeFile(join(lane, 'flagged.txt'), 'committed\n', 'utf8')
    git(lane, ['add', 'flagged.txt'])
    git(lane, ['commit', '-qm', 'flagged file'])
    git(lane, ['update-index', '--assume-unchanged', 'flagged.txt'])
    await writeFile(join(lane, 'flagged.txt'), 'edited\n', 'utf8')
    let listings = 0
    let created = false
    const runner: GitRunner = async (args, cwd, options) => {
      // The settled flagged read is the fourth `ls-files -v`; it hashes after
      // the earlier containment and ignored scans, so a checkout created now
      // can only be found by the post-hash re-scan.
      if ((await sameFixturePath(cwd, lane)) && args[0] === 'ls-files' && args.includes('-v')) {
        listings += 1
        if (listings === 4 && !created) {
          created = true
          const nested = join(lane, '.dsh', 'nested')
          await mkdir(nested, { recursive: true })
          git(nested, ['init', '-q'])
          await writeFile(join(lane, '.dsh', 'late-ignored.txt'), 'owner\n', 'utf8')
        }
      }
      return defaultGitRunner(args, cwd, options)
    }
    const facts = await laneFacts(lane, { run: runner })
    expect(created).toBe(true)
    expect(facts.nestedComplete).toBe(true)
    expect(facts.nestedCheckouts).toContain('.dsh/nested')
    // The ignored inventory is re-read after the same hash, so the new
    // repository's files are named as owner data rather than missed.
    expect(facts.ignoredComplete).toBe(true)
    expect(facts.ignored).toContain('.dsh/late-ignored.txt')
  })

  it('does not expire a healthy read before its configured deadline', {
    timeout: 120_000,
  }, async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'slow-healthy')
    let delayed = false
    const slow: GitRunner = async (args, cwd, options) => {
      if (!delayed && (await sameFixturePath(cwd, lane))) {
        delayed = true
        await new Promise((resolve) => setTimeout(resolve, 2_400))
      }
      return defaultGitRunner(args, cwd, options)
    }
    const repository = await readRepository(root, {
      run: slow,
      worktreeTimeoutMs: 60_000,
      timeoutMs: 20_000,
    })
    const row = await rowAt(repository, lane)
    expect(row?.statusComplete).toBe(true)
  })

  it('does not overlap an expired worktree read with the next slot', {
    timeout: 60_000,
  }, async () => {
    const root = await newRepo()
    const lanes = [
      await laneFor(root, 'timeout-a'),
      await laneFor(root, 'timeout-b'),
      await laneFor(root, 'timeout-c'),
    ]
    const calls = new Map<string, number>()
    const laneReals = await Promise.all(lanes.map(canonicalFixturePath))
    let active = 0
    let peak = 0
    const slow: GitRunner = async (args, cwd, options) => {
      const cwdReal = foldFixturePath(await canonicalFixturePath(cwd))
      if (!laneReals.some((lane) => foldFixturePath(lane) === cwdReal)) {
        return defaultGitRunner(args, cwd, options)
      }
      const key = cwdReal
      calls.set(key, (calls.get(key) ?? 0) + 1)
      active += 1
      peak = Math.max(peak, active)
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 30)
          const onAbort = (): void => {
            clearTimeout(timer)
            // Delayed shutdown: the command stays active after its abort.
            setTimeout(() => reject(new Error('aborted')), 50)
          }
          if (options?.signal?.aborted === true) onAbort()
          else options?.signal?.addEventListener('abort', onAbort, { once: true })
        })
        return await defaultGitRunner(args, cwd, options)
      } finally {
        active -= 1
      }
    }
    const repository = await readRepository(root, {
      run: slow,
      worktreeConcurrency: 1,
      worktreeTimeoutMs: 5,
      timeoutMs: 20_000,
    })
    // Every lane expired after its first command; the slot was retained until
    // that read stopped, so no lane issued a further Git command.
    for (const lane of laneReals) expect(calls.get(foldFixturePath(lane))).toBe(1)
    expect(peak).toBe(1)
    expect(active).toBe(0)
    for (const lane of lanes) {
      const row = await rowAt(repository, lane)
      expect(row?.statusComplete).toBe(false)
    }
  })

  it('keeps a regular ignored file named .dsh', async () => {
    const root = await newRepo()
    await writeFile(join(root, '.gitignore'), '.dsh/\n.dsh\n', 'utf8')
    git(root, ['add', '.gitignore'])
    git(root, ['commit', '-qm', 'ignore .dsh file'])
    const lane = await laneFor(root, 'dsh-file')
    await writeFile(join(lane, '.dsh'), 'user file\n', 'utf8')
    const facts = await laneFacts(lane)
    expect(facts.ignoredComplete).toBe(true)
    expect(facts.ignored).toContain('.dsh')
  })

  it('marks an ignored-file listing with a traversal diagnostic incomplete', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'ignored-diagnostic')
    const runner: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'ls-files' && args.includes('--ignored')) {
        return { stdout: Buffer.alloc(0), truncated: false, stderr: 'warning: traversal' }
      }
      return defaultGitRunner(args, cwd, options)
    }
    const facts = await laneFacts(lane, { run: runner })
    expect(facts.ignoredComplete).toBe(false)
    expect(facts.ignoredIssue).toContain('diagnostic')
  })

  it('marks an unterminated ignored-file list incomplete', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'ignored-unterminated')
    const runner: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'ls-files' && args.includes('--ignored')) {
        return { stdout: Buffer.from('.dsh/record'), truncated: false }
      }
      return defaultGitRunner(args, cwd, options)
    }
    const facts = await laneFacts(lane, { run: runner })
    expect(facts.ignoredComplete).toBe(false)
    expect(facts.ignoredIssue).toContain('mid-record')
  })

  it('marks a dirty file incomplete when its flag is cleared across status', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'flag-cleared')
    await writeFile(join(lane, 'dirty.txt'), 'committed\n', 'utf8')
    git(lane, ['add', 'dirty.txt'])
    git(lane, ['commit', '-qm', 'dirty file'])
    git(lane, ['update-index', '--assume-unchanged', 'dirty.txt'])
    await writeFile(join(lane, 'dirty.txt'), 'edited\n', 'utf8')
    let cleared = false
    const runner: GitRunner = async (args, cwd, options) => {
      if (!cleared && (await sameFixturePath(cwd, lane)) && args[0] === 'status') {
        // Capture status while the flag still hides the edit, then clear the
        // flag: a reader that trusts the captured result misses the change.
        const captured = await defaultGitRunner(args, cwd, options)
        cleared = true
        git(lane, ['update-index', '--no-assume-unchanged', 'dirty.txt'])
        return captured
      }
      return defaultGitRunner(args, cwd, options)
    }
    const facts = await laneFacts(lane, { run: runner })
    expect(cleared).toBe(true)
    expect(facts.changed).toEqual([])
    expect(facts.flaggedComplete).toBe(false)
    expect(facts.flaggedIssue).toContain('membership changed')
  })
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

  it('treats a changed dangling symlink as recent activity', async (ctx) => {
    const root = await newRepo()
    const lane = await laneFor(root, 'dangling-symlink')
    await writeFile(join(lane, 'old.txt'), 'old\n', 'utf8')
    git(lane, ['add', 'old.txt'])
    git(lane, ['commit', '-qm', 'old work'], {
      GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z',
    })
    try {
      await symlink('missing-old-target', join(lane, 'dangling-link'))
    } catch {
      ctx.skip('the platform cannot create symlinks')
      return
    }
    const facts = await laneFacts(lane)
    expect(facts.changed.map((file) => file.path)).toContain('dangling-link')
    expect(facts.activityComplete).toBe(true)
    // The link's own mtime is now; the dangling target has none.
    expect(facts.lastActivityMs).toBeGreaterThan(Date.parse('2021-01-01T00:00:00Z'))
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

  it('rejects undecodable bytes on the porcelain fallback path', async () => {
    const root = await newRepo()
    const fallback: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args.includes('-z')) {
        throw new GitCommandError('fatal: unknown switch `z`', 129)
      }
      if (args[0] === 'worktree') {
        return {
          stdout: Buffer.concat([
            Buffer.from('worktree /tmp/'),
            Buffer.from([0xff]),
            Buffer.from('\u0000HEAD abc\u0000branch refs/heads/main\u0000\u0000'),
          ]),
          truncated: false,
          stderr: '',
        }
      }
      return defaultGitRunner(args, cwd, options)
    }
    // The decoded string would carry U+FFFD and compare equal to itself; only
    // the original bytes can show that the path is unrecoverable.
    await expect(listCheckouts(root, { run: fallback })).rejects.toThrow('UTF-8')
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

  it('does not fold case for canonical containment', () => {
    const base = resolve('work', 'repo')
    expect(isCanonicalInside(base, resolve('work', 'repo', '.dsh'))).toBe(true)
    // A case-sensitive volume can hold `repo` and `Repo` as distinct siblings.
    expect(isCanonicalInside(base, resolve('work', 'Repo', '.dsh'))).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'keeps a trailing backslash in a POSIX filename',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'worktrees-backslash-'))
      temporary.push(root)
      const name = 'tail\\'
      await writeFile(join(root, name), 'one\n', 'utf8')
      const leaf = await containedLeaf(root, name)
      expect(leaf?.path).toBe(join(await realpath(root), name))
      const first = await digestInside(root, name, new DigestBudget(1024))
      await writeFile(join(root, name), 'two\n', 'utf8')
      const second = await digestInside(root, name, new DigestBudget(1024))
      expect(first).not.toBe('deleted')
      expect(second).not.toBe(first)
    },
  )

  it('confirms a missing leaf under a deleted tracked directory', async () => {
    const root = await newRepo()
    await writeFile(join(root, 'tracked.txt'), 'tracked\n', 'utf8')
    await mkdir(join(root, 'dir'), { recursive: true })
    await writeFile(join(root, 'dir', 'file.txt'), 'file\n', 'utf8')
    git(root, ['add', '.'])
    git(root, ['commit', '-qm', 'tracked directory'])
    await rm(join(root, 'dir'), { recursive: true, force: true })
    const leaf = await containedLeaf(root, 'dir/file.txt')
    expect(leaf).toBeDefined()
    expect(await digestInside(root, 'dir/file.txt', new DigestBudget(1024))).toBe('deleted')
  })
})

describe('inherited Git environment', () => {
  it('ignores inherited repository-selection overrides', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'environment')
    const other = await newRepo()
    await writeFile(join(lane, 'lane-only.txt'), 'lane\n', 'utf8')
    const overrides = {
      GIT_DIR: join(other, '.git'),
      GIT_WORK_TREE: other,
      GIT_INDEX_FILE: join(other, '.git', 'index'),
    }
    const saved = Object.entries(overrides).map(([key, value]) => {
      const previous = process.env[key]
      process.env[key] = value
      return [key, previous] as const
    })
    try {
      const identity = await resolveRepositoryIdentity(lane)
      expect(identity.primary.toLowerCase()).toBe((await canonicalFixturePath(root)).toLowerCase())
      const repository = await readRepository(lane)
      const facts = factsOf(repository.worktrees, 'environment')
      expect(facts.changed.map((file) => file.path)).toContain('lane-only.txt')
    } finally {
      for (const [key, previous] of saved) {
        if (previous === undefined) delete process.env[key]
        else process.env[key] = previous
      }
    }
  })

  it("preserves Git's discovery ceiling", async () => {
    const root = await newRepo()
    const ceiling = join(root, 'packages')
    const workspace = join(ceiling, 'nested')
    await mkdir(workspace, { recursive: true })
    const previous = process.env.GIT_CEILING_DIRECTORIES
    process.env.GIT_CEILING_DIRECTORIES = ceiling
    try {
      // Discovery must stop at the ceiling instead of escaping to the repo.
      await expect(resolveRepositoryIdentity(workspace)).rejects.toThrow('not a git repository')
    } finally {
      if (previous === undefined) delete process.env.GIT_CEILING_DIRECTORIES
      else process.env.GIT_CEILING_DIRECTORIES = previous
    }
  })
})

const candidateConfig = { staleDays: 30, minIdleMinutes: 0, autoRemove: 'all' } as const

/** The removal decision for one candidate, with no live agents. */
function candidateRow(candidate: {
  identity: { primary: string; base?: string }
  facts: WorktreeFacts
}) {
  return planWorktree(
    candidate.facts,
    {
      primary: candidate.identity.primary,
      ...(candidate.identity.base === undefined ? {} : { base: candidate.identity.base }),
    },
    candidateConfig,
    Date.now(),
    0,
  )
}

describe('registration matching', () => {
  it('matches an exact registration instead of the first case-folded one', () => {
    const candidates = ['/repo/Lane', '/repo/lane']
    expect(matchPathIndex(candidates, '/repo/lane')).toBe(1)
    expect(matchPathIndex(candidates, '/repo/Lane')).toBe(0)
  })

  it.skipIf(process.platform !== 'win32')(
    'folds case only for a unique match and refuses an ambiguous one',
    () => {
      const drive = String.fromCharCode(67)
      expect(matchPathIndex([`${drive}:/Repo/Lane`], `${drive.toLowerCase()}:/repo/lane`)).toBe(0)
      expect(
        matchPathIndex(
          [`${drive}:/Repo/Lane`, `${drive}:/Repo/LANE`],
          `${drive.toLowerCase()}:/repo/lane`,
        ),
      ).toBe(-1)
    },
  )
})

describe('malformed bounded reads', () => {
  it('treats a status record without a path as incomplete', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'malformed-status')
    const runner: GitRunner = async (args, cwd, options) =>
      args[0] === 'status'
        ? { stdout: Buffer.from('MM \u0000'), truncated: false, stderr: '' }
        : defaultGitRunner(args, cwd, options)
    const facts = await laneFacts(lane, { run: runner })
    expect(facts.statusComplete).toBe(false)
    expect(facts.statusIssue).toContain('malformed')
  })

  it('treats a flagged-file record cut off after its tag as incomplete', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'malformed-flag')
    const runner: GitRunner = async (args, cwd, options) =>
      args[0] === 'ls-files' && args.includes('-v')
        ? { stdout: Buffer.from('h'), truncated: false, stderr: '' }
        : defaultGitRunner(args, cwd, options)
    const facts = await laneFacts(lane, { run: runner })
    expect(facts.flaggedComplete).toBe(false)
    expect(facts.flaggedIssue).toContain('mid-record')
  })

  it('rejects a worktree registration cut off inside its lock field', async () => {
    const root = await newRepo()
    const truncated: GitRunner = async (args, cwd, options) =>
      args[0] === 'worktree' && args.includes('-z')
        ? {
            stdout: Buffer.from(
              'worktree /x\u0000HEAD abc\u0000branch refs/heads/main\u0000locked reas',
            ),
            truncated: false,
            stderr: '',
          }
        : defaultGitRunner(args, cwd, options)
    await expect(listCheckouts(root, { run: truncated })).rejects.toThrow('terminator')
  })

  it('requires a resolvable common directory for the repository identity', async () => {
    const root = await newRepo()
    const missing = join(root, '..', `missing-common-${String(Date.now())}`)
    const broken: GitRunner = async (args, cwd, options) =>
      args[0] === 'rev-parse' && args.includes('--git-common-dir')
        ? { stdout: Buffer.from(`${missing}\n`), truncated: false, stderr: '' }
        : defaultGitRunner(args, cwd, options)
    await expect(resolveRepositoryIdentity(root, { run: broken })).rejects.toThrow(
      'could not be resolved',
    )
  })

  it('keeps a flagged regular file unverified when the object format is unknown', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'object-format')
    await writeFile(join(lane, 'flagged.txt'), 'committed\n', 'utf8')
    git(lane, ['add', 'flagged.txt'])
    git(lane, ['commit', '-qm', 'flagged'])
    git(lane, ['update-index', '--assume-unchanged', 'flagged.txt'])
    const broken: GitRunner = async (args, cwd, options) =>
      args[0] === 'rev-parse' && args.includes('--show-object-format')
        ? Promise.reject(new GitCommandError('fatal: object format unavailable', 128))
        : defaultGitRunner(args, cwd, options)
    const facts = await laneFacts(lane, { run: broken })
    expect(facts.flaggedComplete).toBe(false)
    expect(facts.flaggedIssue).toContain('object format')
  })

  it('preserves a confirmed difference when a later flagged file is unreadable', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'flagged-mixed')
    await writeFile(join(lane, 'a.txt'), 'committed\n', 'utf8')
    await writeFile(join(lane, 'b.txt'), 'committed\n', 'utf8')
    git(lane, ['add', 'a.txt', 'b.txt'])
    git(lane, ['commit', '-qm', 'flagged pair'])
    git(lane, ['update-index', '--assume-unchanged', 'a.txt', 'b.txt'])
    await writeFile(join(lane, 'a.txt'), 'edited\n', 'utf8')
    await rm(join(lane, 'b.txt'))
    const facts = await laneFacts(lane)
    expect(facts.flaggedComplete).toBe(false)
    expect(facts.flagged).toContainEqual({ path: 'a.txt', tag: 'h', differs: true })
    expect(facts.flagged).toContainEqual({ path: 'b.txt', tag: 'h', differs: false })
  })

  it('reads checkouts at zero concurrency instead of skipping them', async () => {
    const root = await newRepo()
    await laneFor(root, 'zero-a')
    await laneFor(root, 'zero-b')
    const repository = await readRepository(root, { worktreeConcurrency: 0 })
    expect(repository.worktrees.length).toBe(3)
    expect(repository.worktrees.every((row) => row.statusComplete)).toBe(true)
  })

  it('settles a direct read when the runner ignores its abort', { timeout: 20_000 }, async () => {
    const root = await newRepo()
    await laneFor(root, 'never-settles')
    const identity = await resolveRepositoryIdentity(root)
    const checkouts = await listCheckouts(root)
    const entry = checkouts.find((checkout) =>
      checkout.path.toLowerCase().endsWith('never-settles'),
    )
    if (entry === undefined) throw new Error('no checkout')
    const hanging: GitRunner = (args, cwd, options) =>
      args[0] === 'status' ? new Promise(() => undefined) : defaultGitRunner(args, cwd, options)
    const started = Date.now()
    const facts = await readWorktree(entry, identity, { run: hanging, timeoutMs: 10 })
    expect(facts.statusComplete).toBe(false)
    expect(facts.statusIssue).toContain('timed out')
    expect(Date.now() - started).toBeLessThan(10_000)
    const controller = new AbortController()
    const aborting = readWorktree(
      entry,
      identity,
      { run: hanging, timeoutMs: 10 },
      controller.signal,
    )
    setTimeout(() => controller.abort(), 10)
    const aborted = await aborting
    expect(aborted.statusComplete).toBe(false)
  })

  it('drains healthy checkouts after one stalled worker retires', {
    timeout: 60_000,
  }, async () => {
    const root = await newRepo()
    const stalled = await laneFor(root, 'stalled-worker')
    const healthy = await laneFor(root, 'healthy-worker')
    const hangFor = foldFixturePath(await canonicalFixturePath(stalled))
    const hanging: GitRunner = async (args, cwd, options) =>
      foldFixturePath(await canonicalFixturePath(cwd)) === hangFor
        ? new Promise(() => undefined)
        : defaultGitRunner(args, cwd, options)
    const repository = await readRepository(root, {
      run: hanging,
      worktreeConcurrency: 2,
      worktreeTimeoutMs: 5_000,
      timeoutMs: 20_000,
    })
    const stalledRow = await rowAt(repository, stalled)
    const healthyRow = await rowAt(repository, healthy)
    expect(stalledRow?.statusComplete).toBe(false)
    expect(healthyRow?.statusComplete).toBe(true)
  })

  it('drops ancestry when the base moves during the inventory read', {
    timeout: 120_000,
  }, async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'base-moves')
    await writeFile(join(lane, 'lane.txt'), 'lane\n', 'utf8')
    git(lane, ['add', 'lane.txt'])
    git(lane, ['commit', '-qm', 'lane work'])
    git(root, ['merge', '-q', '--ff-only', 'lane-base-moves'])
    const earlier = git(root, ['rev-parse', 'HEAD^']).trim()
    let moved = false
    const moving: GitRunner = async (args, cwd, options) => {
      if (!moved && args[0] === 'status' && (await sameFixturePath(cwd, lane))) {
        moved = true
        git(root, ['update-ref', 'refs/heads/main', earlier])
      }
      return defaultGitRunner(args, cwd, options)
    }
    const repository = await readRepository(root, { run: moving })
    expect(moved).toBe(true)
    const row = await rowAt(repository, lane)
    expect(row?.merged).toBeUndefined()
  })

  it('refuses a candidate bound to an unknown repository identity', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'identity-bound')
    const identity = await resolveRepositoryIdentity(root)
    const wrong = await readCandidateWorktree(root, lane, {}, undefined, identity.commonDir, '0:0')
    expect(wrong).toBeUndefined()
    const right = await readCandidateWorktree(
      root,
      lane,
      {},
      undefined,
      identity.commonDir,
      identity.commonId,
    )
    expect(right).toBeDefined()
  })

  it('reports a flagged edit made during the final registration reads', {
    timeout: 120_000,
  }, async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'flagged-final-read')
    await writeFile(join(lane, 'flagged.txt'), 'committed\n', 'utf8')
    git(lane, ['add', 'flagged.txt'])
    git(lane, ['commit', '-qm', 'flagged file'])
    git(lane, ['update-index', '--assume-unchanged', 'flagged.txt'])
    let lists = 0
    let edited = false
    const runner: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args.includes('-z')) {
        lists += 1
        // The fourth list is the final registration read, after the full
        // verification and before the final flagged snapshot.
        if (lists === 4 && !edited) {
          edited = true
          await writeFile(join(lane, 'flagged.txt'), 'edited during the final read\n', 'utf8')
        }
      }
      return defaultGitRunner(args, cwd, options)
    }
    const candidate = await readCandidateWorktree(root, lane, { run: runner })
    if (candidate === undefined) throw new Error('the candidate was not re-read')
    expect(edited).toBe(true)
    expect(candidate.changedReason).toContain('flagged file changed')
  })
})

describe('candidate revalidation', { timeout: 240_000 }, () => {
  it('does not report a candidate eligible when the base moves during the read', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'base-move')
    await writeFile(join(lane, 'lane.txt'), 'lane\n', 'utf8')
    git(lane, ['add', 'lane.txt'])
    git(lane, ['commit', '-qm', 'lane work'], {
      GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z',
    })
    git(root, ['merge', '-q', '--no-ff', '-m', 'merge lane', 'lane-base-move'], {
      GIT_AUTHOR_DATE: '2020-01-02T00:00:00Z',
      GIT_COMMITTER_DATE: '2020-01-02T00:00:00Z',
    })
    const earlierBase = git(root, ['rev-parse', 'HEAD^1']).trim()
    let lists = 0
    const moving: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args.includes('-z')) {
        lists += 1
        // The third list is the final inventory, after the facts read.
        if (lists === 3) git(root, ['update-ref', 'refs/heads/main', earlierBase])
      }
      return defaultGitRunner(args, cwd, options)
    }
    const candidate = await readCandidateWorktree(root, lane, { run: moving })
    if (candidate === undefined) throw new Error('the candidate was not re-read')
    // The returned identity is the final verified base; the ancestry was
    // dropped because both base commits changed during the read.
    expect(candidate.identity.baseCommit).toBe(earlierBase)
    expect(candidate.facts.merged).toBeUndefined()
    expect(candidateRow(candidate).eligible).toBe(false)
  })

  it('does not report a candidate eligible when a lock appears during the read', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'lock-late')
    let lists = 0
    const locking: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args.includes('-z')) {
        lists += 1
        if (lists === 3) git(root, ['worktree', 'lock', lane])
      }
      return defaultGitRunner(args, cwd, options)
    }
    const candidate = await readCandidateWorktree(root, lane, { run: locking })
    if (candidate === undefined) throw new Error('the candidate was not re-read')
    expect(candidate.facts.checkout.locked).toBeDefined()
    const row = candidateRow(candidate)
    expect(row.permanent).toBe(true)
    expect(row.eligible).toBe(false)
  })

  it('does not report a candidate eligible when a child checkout appears in the final inventory', {
    timeout: 120_000,
  }, async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'child-late')
    let lists = 0
    const nesting: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args.includes('-z')) {
        lists += 1
        if (lists === 3) {
          git(root, ['worktree', 'add', '-q', '--detach', join(lane, 'child'), 'HEAD'])
        }
      }
      return defaultGitRunner(args, cwd, options)
    }
    const candidate = await readCandidateWorktree(root, lane, { run: nesting })
    if (candidate === undefined) throw new Error('the candidate was not re-read')
    expect(candidate.facts.contains.some((path) => path.endsWith('child'))).toBe(true)
    expect(candidateRow(candidate).permanent).toBe(true)
  })

  it('does not report a candidate eligible when the primary detaches during the read', async () => {
    const root = await newRepo('develop')
    const lane = await laneFor(root, 'primary-detach')
    let lists = 0
    const detaching: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args.includes('-z')) {
        lists += 1
        // The final inventory sees a detached primary; no branch selects a base.
        if (lists === 3) git(root, ['checkout', '-q', '--detach', 'HEAD'])
      }
      return defaultGitRunner(args, cwd, options)
    }
    const candidate = await readCandidateWorktree(root, lane, { run: detaching })
    if (candidate === undefined) throw new Error('the candidate was not re-read')
    expect(candidate.changedReason).toBeUndefined()
    expect(candidate.facts.merged).toBeUndefined()
    expect(candidateRow(candidate).eligible).toBe(false)
  })

  it('returns a changed registration with a reason instead of dropping it', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'refresh-race')
    let lists = 0
    const committing: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'worktree' && args.includes('-z')) {
        lists += 1
        // A commit during the facts read changes the candidate's HEAD.
        if (lists === 3) {
          await writeFile(join(lane, 'late.txt'), 'late\n', 'utf8')
          git(lane, ['add', 'late.txt'])
          git(lane, ['commit', '-qm', 'late work'])
        }
      }
      return defaultGitRunner(args, cwd, options)
    }
    const candidate = await readCandidateWorktree(root, lane, { run: committing })
    if (candidate === undefined) throw new Error('the candidate was reported as absent')
    expect(candidate.changedReason).toContain('HEAD')
    expect(candidate.facts.checkout.head).toBe(git(lane, ['rev-parse', 'HEAD']).trim())
    expect(candidate.facts.merged).toBeUndefined()
    expect(candidateRow(candidate).eligible).toBe(false)
  })
})

describe('cancelled removals', () => {
  it('waits for the cancelled Git process to exit', async () => {
    const root = await newRepo()
    const lane = await laneFor(root, 'slow-removal')
    let released = false
    const slow: GitRunner = (_args, _cwd, options) =>
      new Promise((done) => {
        options?.signal?.addEventListener(
          'abort',
          () => {
            setTimeout(() => {
              released = true
              done({ stdout: Buffer.alloc(0), truncated: false })
            }, 50)
          },
          { once: true },
        )
      })
    await expect(removeCheckout(root, lane, true, { run: slow, timeoutMs: 20 })).rejects.toThrow(
      'exceeded',
    )
    // The timeout error must not surface before the Git process is gone.
    expect(released).toBe(true)
  })
})

describe('fingerprint inputs', () => {
  it.skipIf(process.platform === 'win32')(
    'reads a colon-prefixed index path literally',
    async () => {
      const root = await newRepo()
      await writeFile(join(root, ':README.md'), 'colon\n', 'utf8')
      git(root, ['add', '.'])
      git(root, ['commit', '-qm', 'colon path'])
      const lines = await readIndexLines(root, [':README.md'])
      expect(lines.some((line) => line.endsWith('\t:README.md'))).toBe(true)
      expect(lines.some((line) => line.endsWith('\tREADME.md'))).toBe(false)
    },
  )

  it.skipIf(process.platform === 'win32')(
    'hashes distinct invalid-byte symlink targets differently',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'worktrees-digest-'))
      temporary.push(root)
      await symlink(Buffer.from([0x61, 0xff]), join(root, 'first'))
      await symlink(Buffer.from([0x61, 0xfe]), join(root, 'second'))
      expect(await contentDigest(join(root, 'first'))).not.toBe(
        await contentDigest(join(root, 'second')),
      )
    },
  )

  it('reads index entries in bounded batches', async () => {
    const root = await newRepo()
    // 400 long names exceed the Windows process command line in one call.
    const paths = Array.from(
      { length: 400 },
      (_, index) => `${'a'.repeat(80)}-${String(index).padStart(3, '0')}.txt`,
    )
    const sizes: number[] = []
    const recording: GitRunner = async (args, cwd, options) => {
      const separator = args.indexOf('--')
      sizes.push(args.slice(separator + 1).reduce((sum, value) => sum + value.length + 1, 0))
      return defaultGitRunner(args, cwd, options)
    }
    const lines = await readIndexLines(root, paths, { run: recording })
    expect(lines).toEqual([])
    expect(sizes.length).toBeGreaterThan(1)
    expect(Math.max(...sizes)).toBeLessThanOrEqual(12_000)
  })
})
