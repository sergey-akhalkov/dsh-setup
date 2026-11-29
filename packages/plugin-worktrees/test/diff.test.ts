import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { decodeDiff } from '../src/client/panel.ts'
import {
  defaultGitRunner,
  type GitRunner,
  readRepository,
  removeCheckout,
  resolveRepositoryIdentity,
} from '../src/host/git.ts'
import { createWorktreeHost, type WorktreeHost } from '../src/host/index.ts'
import {
  createWorktreeRoutes,
  type DiffPayload,
  type FetchRoute,
  WORKTREE_DIFF_ROUTE,
} from '../src/host/routes.ts'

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

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

async function initRepo(root: string, branch = 'main'): Promise<void> {
  await mkdir(root, { recursive: true })
  git(root, ['init', '-q', '-b', branch])
  git(root, ['config', 'user.email', 'test@example.invalid'])
  git(root, ['config', 'user.name', 'diff test'])
  await writeFile(join(root, 'README.md'), '# fixture\n', 'utf8')
  await writeFile(join(root, '.gitignore'), '.dsh/\n', 'utf8')
  git(root, ['add', '.'])
  git(root, ['commit', '-qm', 'fixture'])
}

interface Fixture {
  readonly container: string
  readonly root: string
}

async function fixture(branch = 'main'): Promise<Fixture> {
  const container = await mkdtemp(join(tmpdir(), 'worktrees-diff-'))
  temporary.push(container)
  const root = join(container, 'repo')
  await initRepo(root, branch)
  return { container, root }
}

function hostFor(
  root: string,
  options: { liveAgents?: number; routeGit?: GitRunner } = {},
): WorktreeHost {
  return createWorktreeHost({
    config: { staleDays: 7, sweepAt: '04:00', autoRemove: 'managed', minIdleMinutes: 0 },
    workspaceOf: (sessionId) => (sessionId === 's1' ? root : undefined),
    readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
    readRepository: (workspace) => readRepository(workspace),
    liveAgentCount: async () => options.liveAgents ?? 0,
    liveAgentCountNow: () => options.liveAgents ?? 0,
    remove: (primary, path, force, signal) => removeCheckout(primary, path, force, {}, signal),
    ...(options.routeGit === undefined ? {} : { runGit: options.routeGit }),
    reportRoot: join(root, '..', basename(root) + '-reports'),
    startSchedules: false,
  })
}

async function diff(
  routes: readonly FetchRoute[],
  path: string,
): Promise<{ status: number; payload: DiffPayload }> {
  const route = routes.find((entry) => entry.path === WORKTREE_DIFF_ROUTE)
  if (route === undefined) throw new Error('no diff route')
  const response = await route.fetch(
    new Request(`http://host${WORKTREE_DIFF_ROUTE}?session=s1&path=${encodeURIComponent(path)}`),
  )
  return { status: response.status, payload: (await response.json()) as DiffPayload }
}

describe('bounded change review', { timeout: 240_000 }, () => {
  it('lists the commits outside the base branch, their files, stats, and unified diff', async () => {
    const { container, root } = await fixture()
    const lane = join(container, 'lane-commit')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-commit', lane])
    await writeFile(join(lane, 'feature.txt'), 'one\ntwo\n', 'utf8')
    git(lane, ['add', '.'])
    git(lane, ['commit', '-qm', 'Add feature'])
    const host = hostFor(root)
    try {
      const routes = createWorktreeRoutes(host.routes)
      const reviewed = await diff(routes, lane)
      expect(reviewed.status).toBe(200)
      // The Client decoder accepts the exact Host wire shape.
      expect(decodeDiff(reviewed.payload)).toEqual(reviewed.payload)
      expect(reviewed.payload.detached).toBe(false)
      expect(reviewed.payload.base).toBe('main')
      expect(reviewed.payload.commits).toHaveLength(1)
      expect(reviewed.payload.commits[0]?.subject).toBe('Add feature')
      expect(reviewed.payload.commitsComplete).toBe(true)
      const file = reviewed.payload.commitFiles.find((entry) => entry.path === 'feature.txt')
      expect(file?.code).toBe('A')
      expect(file?.binary).toBe(false)
      expect(file?.additions).toBe(2)
      expect(file?.diff).toContain('+one')
      expect(reviewed.payload.truncated).toBe(false)
      // The row and the issued confirmation agree in the same payload.
      expect(reviewed.payload.worktree.confirmable).toBe(
        reviewed.payload.confirmation !== undefined,
      )
    } finally {
      host.dispose()
    }
  })

  it('lists changed, staged-only, and untracked working-tree files with their diffs', async () => {
    const { container, root } = await fixture()
    const lane = join(container, 'lane-working')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-working', lane])
    await writeFile(join(lane, 'README.md'), 'edited\n', 'utf8')
    await writeFile(join(lane, 'untracked.txt'), 'new content\n', 'utf8')
    await writeFile(join(lane, 'staged.txt'), 'staged content\n', 'utf8')
    git(lane, ['add', 'staged.txt'])
    const host = hostFor(root)
    try {
      const routes = createWorktreeRoutes(host.routes)
      const reviewed = await diff(routes, lane)
      expect(reviewed.status).toBe(200)
      const edited = reviewed.payload.workingFiles.find((entry) => entry.path === 'README.md')
      expect(edited?.diff).toContain('+edited')
      expect(edited?.additions).toBe(1)
      const untracked = reviewed.payload.workingFiles.find(
        (entry) => entry.path === 'untracked.txt',
      )
      expect(untracked?.untracked).toBe(true)
      expect(untracked?.code).toBe('A')
      expect(untracked?.diff).toContain('+new content')
      const stagedOnly = reviewed.payload.workingFiles.find((entry) => entry.path === 'staged.txt')
      expect(stagedOnly?.diff).toContain('staged:')
      expect(stagedOnly?.diff).toContain('+staged content')
      expect(stagedOnly?.additions).toBe(1)
      // A working-tree review never creates a commit or a diff file.
      expect(git(lane, ['status', '--porcelain']).trim().split('\n').length).toBeGreaterThan(0)
      expect(git(lane, ['rev-list', '--count', 'HEAD']).trim()).toBe('1')
    } finally {
      host.dispose()
    }
  })

  it('marks a large review truncated instead of silently cutting it', async () => {
    const { container, root } = await fixture()
    const lane = join(container, 'lane-large')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-large', lane])
    await writeFile(join(lane, 'large.txt'), 'base\n', 'utf8')
    git(lane, ['add', '.'])
    git(lane, ['commit', '-qm', 'base file'])
    const body = Array.from({ length: 3_000 }, (_, index) => `line ${String(index)}`).join('\n')
    await writeFile(join(lane, 'large.txt'), `${body}\n`, 'utf8')
    const host = hostFor(root)
    try {
      const routes = createWorktreeRoutes(host.routes)
      const reviewed = await diff(routes, lane)
      expect(reviewed.status).toBe(200)
      expect(reviewed.payload.truncated).toBe(true)
      expect(reviewed.payload.truncatedReason).toContain('2000 diff lines')
      const large = reviewed.payload.workingFiles.find((entry) => entry.path === 'large.txt')
      expect(large?.truncated).toBe(true)
      expect(large?.diff.length).toBeGreaterThan(0)
    } finally {
      host.dispose()
    }
  })

  it('refuses a stale path that is not a linked worktree in the fresh inventory', async () => {
    const { container, root } = await fixture()
    git(root, ['worktree', 'add', '-q', '-b', 'lane-stale', join(container, 'lane-stale')])
    const host = hostFor(root)
    try {
      const routes = createWorktreeRoutes(host.routes)
      expect((await diff(routes, join(container, 'not-a-worktree'))).status).toBe(400)
      expect((await diff(routes, root)).payload.worktree.primary).toBe(true)
    } finally {
      host.dispose()
    }
  })

  it('shows a detached checkout with its commits and no branch', async () => {
    const { container, root } = await fixture()
    const detached = join(container, 'lane-detached')
    git(root, ['worktree', 'add', '-q', '--detach', detached, 'HEAD'])
    await writeFile(join(detached, 'detached.txt'), 'detached\n', 'utf8')
    git(detached, ['add', '.'])
    git(detached, ['commit', '-qm', 'Detached work'])
    const host = hostFor(root)
    try {
      const routes = createWorktreeRoutes(host.routes)
      const reviewed = await diff(routes, detached)
      expect(reviewed.status).toBe(200)
      expect(reviewed.payload.detached).toBe(true)
      expect(reviewed.payload.worktree.branch).toBeNull()
      expect(reviewed.payload.commits[0]?.subject).toBe('Detached work')
      // A detached loss is still confirmable; the client adds the warning.
      expect(reviewed.payload.confirmation).toBeDefined()
    } finally {
      host.dispose()
    }
  })

  it('writes neither the checkout nor its index while reviewing', async () => {
    const { container, root } = await fixture()
    const lane = join(container, 'lane-read-only')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-read-only', lane])
    await writeFile(join(lane, 'README.md'), 'changed\n', 'utf8')
    await writeFile(join(lane, 'notes.txt'), 'notes\n', 'utf8')
    // Capture the index before any other Git command can refresh its stat
    // cache; otherwise the comparison could miss a mutation.
    const indexBefore = await readFile(join(root, '.git', 'worktrees', 'lane-read-only', 'index'))
    const before = git(lane, ['status', '--porcelain=v1', '--untracked-files=all'])
    const host = hostFor(root)
    try {
      const routes = createWorktreeRoutes(host.routes)
      const reviewed = await diff(routes, lane)
      expect(reviewed.status).toBe(200)
      const indexAfter = await readFile(join(root, '.git', 'worktrees', 'lane-read-only', 'index'))
      expect(indexAfter.equals(indexBefore)).toBe(true)
      expect(git(lane, ['status', '--porcelain=v1', '--untracked-files=all'])).toBe(before)
    } finally {
      host.dispose()
    }
  })

  it('keeps the review readable without a fingerprint when the base is unknown', async () => {
    const { container, root } = await fixture('trunk')
    git(root, ['checkout', '-q', '--detach', 'HEAD'])
    const lane = join(container, 'lane-unknown')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-unknown', lane])
    await writeFile(join(lane, 'work.txt'), 'work\n', 'utf8')
    git(lane, ['add', '.'])
    git(lane, ['commit', '-qm', 'unbaseable work'])
    const host = hostFor(root)
    try {
      const routes = createWorktreeRoutes(host.routes)
      const reviewed = await diff(routes, lane)
      expect(reviewed.status).toBe(200)
      expect(reviewed.payload.base).toBeNull()
      expect(reviewed.payload.commitsComplete).toBe(false)
      expect(reviewed.payload.confirmation).toBeUndefined()
      expect(reviewed.payload.refusal).toContain('ancestry')
      expect(reviewed.payload.workingFiles).toBeDefined()
    } finally {
      host.dispose()
    }
  })

  it('makes force delete unavailable while an agent runs a turn', async () => {
    const { container, root } = await fixture()
    const lane = join(container, 'lane-in-use')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-in-use', lane])
    await writeFile(join(lane, 'README.md'), 'edited\n', 'utf8')
    const host = hostFor(root, { liveAgents: 1 })
    try {
      const routes = createWorktreeRoutes(host.routes)
      const reviewed = await diff(routes, lane)
      expect(reviewed.status).toBe(200)
      expect(reviewed.payload.confirmation).toBeUndefined()
      expect(reviewed.payload.refusal).toContain('removal is refused')
      expect(
        reviewed.payload.workingFiles.find((entry) => entry.path === 'README.md'),
      ).toBeDefined()
    } finally {
      host.dispose()
    }
  })

  it('issues no fingerprint when the changed content exceeds the input budget', async () => {
    const { container, root } = await fixture()
    const lane = join(container, 'lane-budget')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-budget', lane])
    // Small diff, huge untracked binary: the review stays readable, force does not.
    await writeFile(join(lane, 'huge.bin'), Buffer.alloc(17 * 1024 * 1024, 1))
    const host = hostFor(root)
    try {
      const routes = createWorktreeRoutes(host.routes)
      const reviewed = await diff(routes, lane)
      expect(reviewed.status).toBe(200)
      expect(reviewed.payload.confirmation).toBeUndefined()
      expect(reviewed.payload.refusal).toContain('fingerprint input budget')
      expect(reviewed.payload.workingFiles.some((entry) => entry.path === 'huge.bin')).toBe(true)
    } finally {
      host.dispose()
    }
  })

  it('reads no external file through an intermediate link', async ({ skip }) => {
    const { container, root } = await fixture()
    const lane = join(container, 'lane-link')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-link', lane])
    const outside = join(container, 'outside')
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'secret.txt'), 'secret\n', 'utf8')
    try {
      await symlink(outside, join(lane, 'linked'), 'dir')
    } catch {
      skip()
      return
    }
    const host = hostFor(root)
    try {
      const routes = createWorktreeRoutes(host.routes)
      const reviewed = await diff(routes, lane)
      expect(reviewed.status).toBe(200)
      const linked = reviewed.payload.workingFiles.find((entry) => entry.path === 'linked')
      expect(linked?.notReviewable).toContain('symlink or junction')
      expect(reviewed.payload.workingFiles.every((entry) => !entry.diff.includes('secret'))).toBe(
        true,
      )
    } finally {
      host.dispose()
    }
  })
  it('compares from the merge base for behind-only and diverged branches', async () => {
    const { container, root } = await fixture()
    const diverged = join(container, 'lane-diverged')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-diverged', diverged])
    await writeFile(join(diverged, 'lane-only.txt'), 'lane\n', 'utf8')
    git(diverged, ['add', 'lane-only.txt'])
    git(diverged, ['commit', '-qm', 'Lane work'])
    // The base advances after the lane's commit: the branches diverge.
    await writeFile(join(root, 'base-only.txt'), 'base\n', 'utf8')
    git(root, ['add', 'base-only.txt'])
    git(root, ['commit', '-qm', 'Base work'])
    const behind = join(container, 'lane-behind')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-behind', behind])
    const host = hostFor(root)
    try {
      const routes = createWorktreeRoutes(host.routes)
      const divergedReview = await diff(routes, diverged)
      expect(divergedReview.status).toBe(200)
      expect(divergedReview.payload.commits.map((entry) => entry.subject)).toEqual(['Lane work'])
      const paths = divergedReview.payload.commitFiles.map((entry) => entry.path)
      expect(paths).toContain('lane-only.txt')
      // A base-only file is not the reviewed branch's own change.
      expect(paths).not.toContain('base-only.txt')
      const behindReview = await diff(routes, behind)
      expect(behindReview.status).toBe(200)
      expect(behindReview.payload.commits).toEqual([])
      expect(behindReview.payload.commitFiles).toEqual([])
    } finally {
      host.dispose()
    }
  })

  it('withholds a confirmation when a hashed file changes during the index read', async () => {
    const { container, root } = await fixture()
    const lane = join(container, 'lane-fingerprint-race')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-fingerprint-race', lane])
    await writeFile(join(lane, 'README.md'), 'edited\n', 'utf8')
    const laneReal = await realpath(lane)
    let raced = false
    const racing: GitRunner = async (args, cwd, options) => {
      if (
        !raced &&
        (await realpath(cwd).catch(() => cwd)) === laneReal &&
        args.includes('ls-files') &&
        args.includes('-s') &&
        args.includes('README.md')
      ) {
        // README.md was already hashed in this pass; edit it before the index
        // read finishes so the change indicator must invalidate the result.
        raced = true
        await writeFile(join(lane, 'README.md'), 'edited during the fingerprint\n', 'utf8')
      }
      return defaultGitRunner(args, cwd, options)
    }
    const host = hostFor(root, { routeGit: racing })
    try {
      const reviewed = await diff(createWorktreeRoutes(host.routes), lane)
      expect(raced).toBe(true)
      expect(reviewed.status).toBe(200)
      expect(reviewed.payload.confirmation).toBeUndefined()
      expect(reviewed.payload.refusal).toContain('changed while its fingerprint')
    } finally {
      host.dispose()
    }
  })

  it('cuts UTF-8 at a character boundary within the transmitted byte cap', async () => {
    const { container, root } = await fixture()
    const lane = join(container, 'lane-utf8')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-utf8', lane])
    await writeFile(join(lane, 'wide.txt'), 'é'.repeat(200_000), 'utf8')
    const host = hostFor(root)
    try {
      const routes = createWorktreeRoutes(host.routes)
      const reviewed = await diff(routes, lane)
      expect(reviewed.status).toBe(200)
      expect(reviewed.payload.truncated).toBe(true)
      const total = reviewed.payload.workingFiles.reduce(
        (sum, entry) => sum + Buffer.byteLength(entry.diff),
        0,
      )
      expect(total).toBeLessThanOrEqual(256 * 1024)
      // A byte slice inside a character decodes to U+FFFD and grows the payload.
      expect(reviewed.payload.workingFiles.every((entry) => !entry.diff.includes('\uFFFD'))).toBe(
        true,
      )
    } finally {
      host.dispose()
    }
  })

  it('lists an orphan branch commit when no merge base exists', async () => {
    const { container, root } = await fixture()
    const lane = join(container, 'lane-orphan')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-orphan', lane])
    git(lane, ['checkout', '-q', '--orphan', 'orphan-work'])
    await writeFile(join(lane, 'orphan.txt'), 'orphan\n', 'utf8')
    git(lane, ['add', 'orphan.txt'])
    git(lane, ['commit', '-qm', 'Orphan work'])
    const host = hostFor(root)
    try {
      const routes = createWorktreeRoutes(host.routes)
      const reviewed = await diff(routes, lane)
      expect(reviewed.status).toBe(200)
      expect(reviewed.payload.commits).toHaveLength(1)
      expect(reviewed.payload.commits[0]?.subject).toBe('Orphan work')
      expect(reviewed.payload.commitsComplete).toBe(true)
      // Only the file comparison is unavailable, and it is named.
      expect(reviewed.payload.truncatedReason).toContain('merge base')
    } finally {
      host.dispose()
    }
  })

  it('treats pattern-shaped filenames literally in per-file patches', async () => {
    const { container, root } = await fixture()
    const lane = join(container, 'lane-literal')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-literal', lane])
    await writeFile(join(lane, 'file1.txt'), 'common\n', 'utf8')
    await writeFile(join(lane, 'file[1].txt'), 'common\n', 'utf8')
    git(lane, ['add', '.'])
    git(lane, ['commit', '-qm', 'pattern pair'])
    await writeFile(join(lane, 'file1.txt'), 'plain edit\n', 'utf8')
    await writeFile(join(lane, 'file[1].txt'), 'bracket edit\n', 'utf8')
    const host = hostFor(root)
    try {
      const routes = createWorktreeRoutes(host.routes)
      const reviewed = await diff(routes, lane)
      expect(reviewed.status).toBe(200)
      const plain = reviewed.payload.workingFiles.find((entry) => entry.path === 'file1.txt')
      const bracket = reviewed.payload.workingFiles.find((entry) => entry.path === 'file[1].txt')
      expect(plain?.diff).toContain('+plain edit')
      expect(plain?.diff).not.toContain('bracket edit')
      expect(bracket?.diff).toContain('+bracket edit')
      expect(bracket?.diff).not.toContain('plain edit')
    } finally {
      host.dispose()
    }
  })

  it('never runs a configured textconv driver while reviewing', { timeout: 120_000 }, async () => {
    const { container, root } = await fixture()
    const marker = join(container, 'textconv-invoked')
    const converter = join(container, 'textconv.cjs')
    await writeFile(
      converter,
      `require('node:fs').writeFileSync(process.env.WORKTREES_TEXTCONV_MARKER, 'invoked')\n`,
      'utf8',
    )
    git(root, ['config', 'diff.marker.textconv', `node "${converter}"`])
    await writeFile(join(root, '.gitattributes'), '*.dat diff=marker\n', 'utf8')
    await writeFile(join(root, 'data.dat'), 'one\n', 'utf8')
    git(root, ['add', '.gitattributes', 'data.dat'])
    git(root, ['commit', '-qm', 'textconv fixture'])
    const lane = join(container, 'lane-textconv')
    git(root, ['worktree', 'add', '-q', '-b', 'lane-textconv', lane])
    await writeFile(join(lane, 'data.dat'), 'two\n', 'utf8')
    const host = hostFor(root)
    const previous = process.env.WORKTREES_TEXTCONV_MARKER
    process.env.WORKTREES_TEXTCONV_MARKER = marker
    try {
      // Prove the converter is runnable through ordinary Git before the review
      // claims it was never started.
      git(lane, ['diff', 'data.dat'])
      expect(existsSync(marker)).toBe(true)
      await rm(marker, { force: true })
      const reviewed = await diff(createWorktreeRoutes(host.routes), lane)
      expect(reviewed.status).toBe(200)
      expect(existsSync(marker)).toBe(false)
    } finally {
      if (previous === undefined) delete process.env.WORKTREES_TEXTCONV_MARKER
      else process.env.WORKTREES_TEXTCONV_MARKER = previous
      host.dispose()
    }
  })
})
