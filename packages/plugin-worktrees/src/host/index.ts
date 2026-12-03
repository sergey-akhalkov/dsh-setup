import { lstat } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { resolveConfig, type WorktreesConfig } from './config.js'
import {
  type GitRunner,
  listCheckouts,
  type RepositoryFacts,
  type RepositoryIdentity,
  readCandidateWorktree,
  readRepository,
  readStatusSnapshot,
  removeCheckout,
  resolveRepositoryIdentity,
} from './git.js'
import { overviewPayload, workspaceId } from './overview.js'
import { planRepository } from './policy.js'
import { ReportStore, reportStoreId } from './report.js'
import {
  createWorktreeRoutes,
  type FetchRoute,
  type ReportsPayload,
  rowConfirmable,
  type WireSize,
  type WorktreeRoutesHost,
  type WorktreeViews,
} from './routes.js'
import { type ScheduleClock, SweepSchedule } from './schedule.js'
import { measureWorkspace, SizeCache, type SizeMeasurement } from './sizes.js'
import { type SweepOutcome, type SweepTrigger, WorkspaceSweeper } from './sweep.js'

/**
 * Worktrees: a safe scheduled sweep over the workspace's linked Git worktrees
 * and the right-sidebar panel routes.
 *
 * A workspace becomes a sweep target when a live agent identifies it and stays
 * one for the Host lifetime. Targets are deduplicated by Git common directory,
 * so two session directories of one repository share one sweep, one schedule,
 * and one durable report root under the primary checkout.
 */

/** Cordis plugin name, equal to the package name. */
export const name = '@dsh-studio/plugin-worktrees'

/** The Host services the routes and the schedule need. */
const SERVICE_NAMES = ['connection', 'agents', 'workingDirectory'] as const

interface AgentLike {
  readonly status?: unknown
  readonly session: unknown
}

interface AgentsService {
  list(): readonly AgentLike[]
  get(id: string): AgentLike | undefined
}

interface WorkingDirectoryService {
  get(session: unknown): string
}

interface ConnectionService {
  readonly fetch: { register(route: FetchRoute): () => void }
}

interface HostServices {
  readonly agents: AgentsService
  readonly workingDirectory: WorkingDirectoryService
  readonly connection: ConnectionService
}

/** Probe every required service; `undefined` means this host registers nothing. */
function hostServices(ctx: Context): HostServices | undefined {
  const agents = ctx.get('agents') as AgentsService | undefined
  const workingDirectory = ctx.get('workingDirectory') as WorkingDirectoryService | undefined
  const connection = ctx.get('connection') as ConnectionService | undefined
  if (
    agents === undefined ||
    typeof agents.list !== 'function' ||
    typeof agents.get !== 'function' ||
    workingDirectory === undefined ||
    typeof workingDirectory.get !== 'function' ||
    connection === undefined ||
    typeof connection.fetch?.register !== 'function'
  ) {
    return undefined
  }
  return { agents, workingDirectory, connection }
}

const realClock: ScheduleClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  },
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Everything one Host wiring needs; tests inject fakes. */
export interface WorktreeHostOptions {
  readonly config: WorktreesConfig
  readonly now?: () => number
  /** The workspace of a live session, or undefined when the session is not live. */
  readonly workspaceOf: (sessionId: string) => string | undefined
  readonly readIdentity: (workspace: string) => Promise<RepositoryIdentity>
  readonly readRepository: (workspace: string) => Promise<RepositoryFacts>
  /** The repository's checkout paths; tests inject the fake repository's list. */
  readonly readCheckouts?: (primary: string) => Promise<readonly string[]>
  /** Agents executing a turn in the workspace right now. */
  readonly liveAgentCount: (workspace: string) => Promise<number>
  /**
   * The synchronous follow-up to {@link liveAgentCount}: unknown sessions count
   * as present, so it can run immediately before a removal without awaiting.
   */
  readonly liveAgentCountNow?: (workspace: string) => number
  readonly remove: (
    primary: string,
    path: string,
    force: boolean,
    signal?: AbortSignal,
  ) => Promise<void>
  /** Git seam for removals, so a test can record the exact arguments. */
  readonly runGit?: GitRunner
  /** Per-candidate deadline covering revalidation and removal. */
  readonly candidateTimeoutMs?: number
  /** Start one schedule per repository; tests turn this off. */
  /** Override the machine-local report root; tests use a throwaway directory. */
  readonly reportRoot?: string
  readonly startSchedules?: boolean
  readonly catchUpDelayMs?: number
  /** Retry a retained schedule whose identity re-read failed, for the Host lifetime. */
  readonly resumeRetryMs?: number
  /** Timer seam for the schedules; tests inject a fake clock. */
  readonly clock?: ScheduleClock
  /** Filesystem-identity seam; a test can force an unprovable repository identity. */
  readonly filesystemId?: (path: string) => Promise<string | undefined>
  readonly onError?: (error: unknown) => void
}

interface Target {
  /** The Host-issued opaque identifier derived from the Git common directory. */
  readonly id: string
  readonly identity: RepositoryIdentity
  /** The enrolled Git common directory's filesystem identity, when available. */
  readonly commonId?: string
  readonly workspace: string
  /** The checkout paths of the last successful inventory; size exclusions. */
  checkouts: readonly string[]
  readonly reports: ReportStore
  readonly sweeper: WorkspaceSweeper
  /** A live agent identified this repository, so it owns a schedule once possible. */
  discovered: boolean
  schedule?: SweepSchedule
}

/** The concrete Host wiring: routes, targets, schedules, and their disposal. */
export interface WorktreeHost {
  readonly routes: WorktreeRoutesHost & { readonly views: WorktreeViews }
  /** Make one workspace a sweep target and arm its schedule (idempotent per Git common directory). */
  identify(workspace: string): Promise<void>
  /** Register a known workspace for the overview without arming its sweep schedule. */
  enroll(workspace: string): Promise<void>
  /** Stop every timer for a lost provider; targets and catch-up progress stay. */
  pause(): void
  /** Verify each retained repository identity, then resume its schedule. */
  resume(): Promise<void>
  dispose(): void
  targetCount(): number
  scheduleCount(): number
}

/** Build the routes and the per-repository targets over injected Host seams. */
export function createWorktreeHost(options: WorktreeHostOptions): WorktreeHost {
  const now = options.now ?? Date.now
  const targets = new Map<string, Target>()
  const identities = new Map<string, Promise<RepositoryIdentity>>()
  const sizes = new SizeCache(now)
  const gitOptions = options.runGit === undefined ? {} : { run: options.runGit }
  const readCheckouts =
    options.readCheckouts ??
    (async (primary: string): Promise<readonly string[]> =>
      (await listCheckouts(primary)).map((checkout) => checkout.path))
  const wireSize = (measurement: SizeMeasurement): WireSize => ({
    bytes: measurement.bytes,
    measuredAt: new Date(measurement.measuredAt).toISOString(),
    partial: measurement.partial,
    ...(measurement.reason === undefined ? {} : { reason: measurement.reason }),
  })
  const filesystemId =
    options.filesystemId ??
    (async (path: string): Promise<string | undefined> => {
      try {
        const stats = await lstat(path, { bigint: true })
        return stats.ino === 0n ? undefined : `${String(stats.dev)}:${String(stats.ino)}`
      } catch {
        return undefined
      }
    })
  const targetById = (id: string): Target | undefined => {
    for (const target of targets.values()) if (target.id === id) return target
    return undefined
  }
  // Every checkout path the Host has read, across known repositories. A size
  // scan of one workspace excludes all of them, so a nested linked checkout of
  // another known repository is counted once by the workspace that owns it.
  const knownCheckouts = new Set<string>()
  const trackedRepository = async (workspace: string): Promise<RepositoryFacts> => {
    const facts = await options.readRepository(workspace)
    for (const worktree of facts.worktrees) knownCheckouts.add(worktree.checkout.path)
    return facts
  }
  /**
   * Rebuild the size-exclusion set from every retained target's current
   * inventory. A failed read keeps that repository's last known paths; the
   * caller evicts measurements when the set or a registration changed.
   */
  const refreshKnownCheckouts = async (): Promise<boolean> => {
    const next = new Set<string>()
    let changed = false
    for (const target of targets.values()) {
      try {
        const paths = await readCheckouts(target.identity.primary)
        if (target.checkouts.join('\u0000') !== paths.join('\u0000')) {
          target.checkouts = paths
          changed = true
        }
        for (const path of paths) next.add(path)
      } catch {
        for (const path of target.checkouts) next.add(path)
      }
    }
    if (next.size !== knownCheckouts.size || [...next].some((path) => !knownCheckouts.has(path))) {
      changed = true
    }
    knownCheckouts.clear()
    for (const path of next) knownCheckouts.add(path)
    return changed
  }
  // Provider availability: an identify that finishes after its provider left
  // stays retained, and only a later resume may arm its timer.
  let paused = false
  let disposed = false
  // Invalidates a resume that was overtaken by a pause or a newer resume.
  let generation = 0
  // Catalog enrolments started by `observe`; the overview waits for them so a
  // delayed identity lookup cannot omit a known workspace from the first read.
  const pendingEnrollments = new Set<Promise<unknown>>()

  /** A report store bound to the enrolled checkout and its Git common directory. */
  const storeFor = (
    identity: RepositoryIdentity,
    commonId: string | undefined,
    checkouts: readonly string[] = [],
  ): ReportStore =>
    new ReportStore(identity.primary, {
      ...(checkouts.length === 0 ? {} : { checkouts }),
      ...(options.reportRoot === undefined ? {} : { root: options.reportRoot }),
      ...(commonId === undefined
        ? { unavailable: true }
        : { repositoryId: reportStoreId(identity.commonDir, commonId) }),
      // The checkout boundaries can change after enrolment; every store access
      // re-reads them and refuses when that is not possible.
      refreshCheckouts: async () => readCheckouts(identity.primary),
      verify: async () => {
        const current = await options.readIdentity(identity.primary).catch(() => undefined)
        if (current === undefined) return false
        const currentId = await filesystemId(current.commonDir)
        // The common directory's filesystem identity, not only its pathname, is
        // part of the enrolled repository; an unverifiable ID refuses writes.
        return (
          current.commonDir === identity.commonDir &&
          current.bare === identity.bare &&
          (commonId === undefined || (currentId !== undefined && currentId === commonId))
        )
      },
    })

  const identityFor = (workspace: string): Promise<RepositoryIdentity> => {
    // Cache only in-flight lookups: a session directory can be reused for a
    // different repository, so a completed identity is never authoritative.
    const cached = identities.get(workspace)
    if (cached !== undefined) return cached
    const pending = options.readIdentity(workspace).finally(() => {
      identities.delete(workspace)
    })
    identities.set(workspace, pending)
    return pending
  }

  const targetFor = async (workspace: string): Promise<Target> => {
    const identity = await identityFor(workspace)
    if (disposed) throw new Error('the worktree host is disposed')
    const commonId = await filesystemId(identity.commonDir)
    let replaced = false
    let existing = targets.get(identity.commonDir)
    if (existing !== undefined) {
      // A fresh discovery may be the only way to enroll a replacement at the
      // same pathname; retire the old target instead of returning it.
      if (commonId === undefined || existing.commonId === undefined) {
        if (commonId === undefined) return existing
        replaced = true
      } else if (commonId === existing.commonId) {
        return existing
      } else {
        replaced = true
      }
      existing.schedule?.dispose()
      existing.sweeper.dispose()
      targets.delete(identity.commonDir)
      existing = undefined
      if (replaced) {
        // The path now holds another repository; cached sizes belong to the
        // predecessor and must not be published under the replacement's id.
        sizes.clear()
      }
    }
    const primary = identity.primary
    const checkouts = await readCheckouts(primary).catch(() => [])
    for (const path of checkouts) knownCheckouts.add(path)
    const reports = storeFor(identity, commonId, checkouts)
    const liveAgentsNow = options.liveAgentCountNow
    const sweeper = new WorkspaceSweeper({
      config: options.config,
      now,
      // A retained target always reads the canonical primary checkout, never
      // the session directory that first identified it.
      readRepository: async () => {
        const current = await options.readIdentity(primary)
        const currentId = await filesystemId(current.commonDir)
        if (
          current.commonDir !== identity.commonDir ||
          target.commonId === undefined ||
          currentId !== target.commonId
        ) {
          throw new Error('the primary checkout no longer resolves to this repository')
        }
        return trackedRepository(primary)
      },
      liveAgentCount: () => options.liveAgentCount(primary),
      ...(liveAgentsNow === undefined ? {} : { liveAgentCountNow: () => liveAgentsNow(primary) }),
      refreshCandidate: async (path, signal) => {
        const refreshed = await readCandidateWorktree(
          primary,
          path,
          gitOptions,
          signal,
          identity.commonDir,
          commonId,
        )
        // Only a confirmed absent registration is undefined; a failed or
        // foreign read is a Git failure the sweep reports with its message.
        if (refreshed === undefined) return undefined
        // A registration that changed during the read is kept with its reason.
        if (refreshed.changedReason !== undefined) {
          return {
            primary: refreshed.identity.primary,
            ...(refreshed.identity.base === undefined ? {} : { base: refreshed.identity.base }),
            facts: refreshed.facts,
            changedReason: refreshed.changedReason,
          }
        }
        if (refreshed.identity.commonDir !== identity.commonDir) {
          throw new Error('the checkout no longer resolves to this repository')
        }
        const refreshedId = await filesystemId(refreshed.identity.commonDir)
        if (
          target.commonId === undefined ||
          refreshedId === undefined ||
          refreshedId !== target.commonId
        ) {
          throw new Error('the repository identity changed during the focused read')
        }
        return {
          primary: refreshed.identity.primary,
          ...(refreshed.identity.base === undefined ? {} : { base: refreshed.identity.base }),
          facts: refreshed.facts,
        }
      },
      remove: (pathPrimary, path, signal) => options.remove(pathPrimary, path, false, signal),
      writeReport: async (report) => {
        const written = await reports.write(report)
        if (!written) {
          console.error(
            `[${name}] ${reports.failure?.message ?? 'the sweep report could not be written'}`,
          )
        }
        return written
      },
      candidateTimeoutMs: options.candidateTimeoutMs,
    })
    const raced = targets.get(identity.commonDir)
    if (raced !== undefined) {
      sweeper.dispose()
      return raced
    }
    const target: Target = {
      // The filesystem identity is part of every id: a replacement repository
      // at the same pathname must never inherit the predecessor's workspace id.
      id: workspaceId(
        commonId === undefined ? identity.commonDir : `${identity.commonDir}\0${commonId}`,
      ),
      identity,
      ...(commonId === undefined ? {} : { commonId }),
      workspace: primary,
      checkouts,
      reports,
      sweeper,
      discovered: false,
    }
    targets.set(identity.commonDir, target)
    return target
  }

  /** Arm (or re-arm after a provider loss) the target's catch-up and daily timer. */
  const startSchedule = (target: Target): void => {
    if (disposed || options.startSchedules === false) return
    if (target.schedule === undefined) {
      target.schedule = new SweepSchedule({
        sweepAt: options.config.sweepAt,
        clock: options.clock ?? realClock,
        run: (trigger) => (disposed ? Promise.resolve() : target.sweeper.sweep(trigger)),
        catchUpDelayMs: options.catchUpDelayMs,
        onError: options.onError,
      })
    }
    target.schedule.resume()
  }

  const views: WorktreeViews = {
    async workspaceById(id) {
      const target = targetById(id)
      if (target === undefined) return undefined
      const current = await options.readIdentity(target.identity.primary).catch(() => undefined)
      // A retained id is bound to the Git common directory it was enrolled
      // with: a path reused by another repository is refused before any
      // listing, review, sweep, or removal can target the replacement.
      if (current === undefined || current.commonDir !== target.identity.commonDir) return undefined
      const currentId = await filesystemId(current.commonDir)
      if (target.commonId === undefined || currentId !== target.commonId) return undefined
      return {
        workspace: target.identity.primary,
        commonDir: target.identity.commonDir,
        commonId: target.commonId,
      }
    },
    async overview(currentWorkspace) {
      // A delayed enrollment from the session catalog must land before the
      // enumeration; otherwise the first overview omits a known workspace.
      await Promise.all([...pendingEnrollments])
      // The current session's workspace is always part of the overview; an
      // unreadable retained workspace is left out instead of failing the list.
      const currentTarget =
        currentWorkspace === undefined ? undefined : await targetFor(currentWorkspace)
      const rows: Array<{
        id: string
        plan: ReturnType<typeof planRepository>
        sizeOf: (path: string) => SizeMeasurement | undefined
        isConfirmable: (row: ReturnType<typeof planRepository>['worktrees'][number]) => boolean
      }> = []
      for (const target of targets.values()) {
        try {
          const current = await options.readIdentity(target.identity.primary)
          const currentId = await filesystemId(current.commonDir)
          if (
            current.commonDir !== target.identity.commonDir ||
            target.commonId === undefined ||
            currentId !== target.commonId
          ) {
            continue
          }
          const facts = await trackedRepository(target.identity.primary)
          // The facts read is asynchronous too: a replacement present when it
          // started must not be published under the enrolled id.
          if (
            facts.commonDir !== target.identity.commonDir ||
            target.commonId === undefined ||
            facts.commonId !== target.commonId
          ) {
            continue
          }
          const plan = planRepository(
            facts,
            options.config,
            now(),
            await options.liveAgentCount(target.identity.primary),
          )
          rows.push({
            id: target.id,
            plan,
            sizeOf: (path) => sizes.get(path),
            isConfirmable: (row) =>
              rowConfirmable(
                row,
                facts.worktrees.find((entry) => entry.checkout.path === row.path),
                facts.baseCommit,
                plan.liveAgents,
              ),
          })
        } catch (error) {
          if (target === currentTarget) throw error
        }
      }
      return overviewPayload(rows, currentTarget?.id ?? null)
    },
    async measure(workspace, rescan, expectedCommonDir) {
      const target = await targetFor(workspace)
      if (expectedCommonDir !== undefined && target.identity.commonDir !== expectedCommonDir) {
        throw new Error('the workspace no longer resolves to its enrolled repository')
      }
      const facts = await trackedRepository(target.identity.primary)
      // Current registrations own the exclusions. A changed set invalidates the
      // earlier measurements because a parent scan may have skipped a subtree
      // that is now ordinary files, or counted a checkout that moved.
      if (await refreshKnownCheckouts()) sizes.clear()
      const measured = await measureWorkspace(
        facts.worktrees.map((entry) => ({ path: entry.checkout.path })),
        sizes,
        {
          now,
          ...(rescan ? { rescan: true } : {}),
          extraRoots: [...knownCheckouts],
        },
      )
      const result = new Map<string, WireSize>()
      for (const [path, measurement] of measured) result.set(path, wireSize(measurement))
      return result
    },
    cachedSizes(paths) {
      const result = new Map<string, WireSize>()
      for (const path of paths) {
        const measurement = sizes.get(path)
        if (measurement !== undefined) result.set(path, wireSize(measurement))
      }
      return result
    },
    retainedFailure(id) {
      return targetById(id)?.reports.failure
    },
  }

  // The extra synchronous count is available to a route that must recheck the
  // live set immediately before a confirmed removal.
  const routes: WorktreeRoutesHost & {
    readonly liveAgentCountNow?: (workspace: string) => number
    readonly views: WorktreeViews
  } = {
    config: options.config,
    now,
    workspaceOf: options.workspaceOf,
    readRepository: trackedRepository,
    readCandidate: (workspace, path, expectedCommonDir, expectedCommonId) =>
      readCandidateWorktree(
        workspace,
        path,
        gitOptions,
        undefined,
        expectedCommonDir,
        expectedCommonId,
      ),
    readStatus: (path) => readStatusSnapshot(path, gitOptions),
    liveAgentCount: options.liveAgentCount,
    ...(options.runGit === undefined ? {} : { git: gitOptions }),
    ...(options.liveAgentCountNow === undefined
      ? {}
      : { liveAgentCountNow: options.liveAgentCountNow }),
    views,
    sweep: async (
      workspace: string,
      trigger: SweepTrigger,
      expectedCommonDir?: string,
      expectedCommonId?: string,
    ): Promise<SweepOutcome> => {
      // A request never makes the workspace a target: it uses the repository's
      // shared sweeper, and only live-agent discovery arms a schedule.
      const target = await targetFor(workspace)
      if (
        target.commonId === undefined ||
        (expectedCommonDir !== undefined && target.identity.commonDir !== expectedCommonDir) ||
        (expectedCommonId !== undefined && target.commonId !== expectedCommonId)
      ) {
        throw new Error('the workspace no longer resolves to its enrolled repository')
      }
      const outcome = await target.sweeper.sweep(trigger)
      // A manual sweep is not owned by the timer, so recompute its next time —
      // but only after it actually ran; a refused trigger changes nothing.
      if (trigger === 'manual' && outcome.status === 'ran') target.schedule?.rearm()
      return outcome
    },
    reports: async (
      workspace: string,
      expectedCommonDir?: string,
      expectedCommonId?: string,
    ): Promise<ReportsPayload> => {
      // Reading history never enrolls a workspace: a new target would start a
      // catch-up sweep for a repository no live agent has identified.
      const identity = await identityFor(workspace)
      const commonId = await filesystemId(identity.commonDir)
      if (expectedCommonDir !== undefined && identity.commonDir !== expectedCommonDir) {
        throw new Error('the workspace no longer resolves to its enrolled repository')
      }
      const target = targets.get(identity.commonDir)
      if (
        target !== undefined &&
        (target.commonId === undefined ||
          commonId !== target.commonId ||
          (expectedCommonId !== undefined && target.commonId !== expectedCommonId))
      ) {
        return {
          reports: [],
          ...(target.reports.failure === undefined ? {} : { failure: target.reports.failure }),
        }
      }
      if (target === undefined && expectedCommonId !== undefined) {
        throw new Error('the workspace no longer resolves to its enrolled repository')
      }
      if (target === undefined) {
        const store = storeFor(identity, commonId)
        const reports = await store.list()
        return {
          reports,
          ...(store.failure === undefined ? {} : { failure: store.failure }),
        }
      }
      const reports = await target.reports.list()
      return {
        reports,
        ...(target.reports.failure === undefined ? {} : { failure: target.reports.failure }),
      }
    },
    remove: options.remove,
  }

  const trackEnrollment = <T>(task: Promise<T>): Promise<T> => {
    pendingEnrollments.add(task)
    void task.then(
      () => pendingEnrollments.delete(task),
      () => pendingEnrollments.delete(task),
    )
    return task
  }
  const identifyNow = async (workspace: string): Promise<void> => {
    if (disposed) return
    const target = await targetFor(workspace)
    target.discovered = true
    // A discovery that finishes after its provider left stays retained; only
    // a resume that verifies the retained identity may arm its timer.
    if (paused) return
    startSchedule(target)
  }
  const enrollNow = async (workspace: string): Promise<void> => {
    if (disposed) return
    // Known for the overview, but only a running turn may arm a schedule.
    await targetFor(workspace)
  }
  // A transient identity failure must not leave a retained target without a
  // timer for the rest of the Host lifetime: retry the verification on a fixed
  // interval, and every scheduled sweep also re-verifies the identity.
  const clock = options.clock ?? realClock
  const resumeRetryMs = options.resumeRetryMs ?? 60_000
  let resumeRetry: unknown
  const clearResumeRetry = (): void => {
    if (resumeRetry === undefined) return
    clock.clearTimeout(resumeRetry)
    resumeRetry = undefined
  }
  const resumeNow = async (): Promise<void> => {
    if (disposed) return
    const token = generation + 1
    generation = token
    const retained = [...targets.values()]
    const verified = new Set<Target>()
    let needsRetry = false
    await Promise.all(
      retained.map(async (target) => {
        let current: RepositoryIdentity
        try {
          current = await options.readIdentity(target.identity.primary)
          const currentId = await filesystemId(current.commonDir)
          if (current.commonDir !== target.identity.commonDir) {
            // The primary path now resolves to another repository: forget the
            // retained target instead of resuming a sweep for the wrong repo.
            if (targets.get(target.identity.commonDir) === target) {
              target.schedule?.dispose()
              targets.delete(target.identity.commonDir)
            }
            return
          }
          if (
            target.commonId === undefined ||
            currentId === undefined ||
            currentId !== target.commonId
          ) {
            needsRetry = true
            return
          }
        } catch {
          // A failed re-read leaves the target paused; the retry below verifies
          // it again without waiting for another provider event.
          needsRetry = true
          return
        }
        // A pause or a newer resume that landed during this lookup wins; it
        // must not be overturned by an older mismatch below.
        if (disposed || token !== generation) return
        verified.add(target)
      }),
    )
    // A pause or a newer resume that landed during the verification wins.
    if (disposed || token !== generation) return
    paused = false
    for (const target of targets.values()) {
      if (!target.discovered) continue
      // A retained target arms only after its identity verified; a target a
      // live agent discovered while paused is fresh evidence and may arm.
      if (retained.includes(target) && !verified.has(target)) continue
      startSchedule(target)
    }
    if (needsRetry && !paused) {
      if (resumeRetry === undefined) {
        resumeRetry = clock.setTimeout(() => {
          resumeRetry = undefined
          if (disposed || paused) return
          void resumeNow().catch((error: unknown) => options.onError?.(error))
        }, resumeRetryMs)
      }
    } else {
      clearResumeRetry()
    }
  }

  return {
    routes,
    identify(workspace) {
      return trackEnrollment(identifyNow(workspace))
    },
    enroll(workspace) {
      return trackEnrollment(enrollNow(workspace))
    },
    pause() {
      paused = true
      generation += 1
      clearResumeRetry()
      for (const target of targets.values()) target.schedule?.pause()
    },
    resume() {
      return resumeNow()
    },
    dispose() {
      disposed = true
      clearResumeRetry()
      for (const target of targets.values()) {
        target.schedule?.dispose()
        target.sweeper.dispose()
      }
      targets.clear()
      identities.clear()
    },
    targetCount() {
      return targets.size
    },
    scheduleCount() {
      return [...targets.values()].filter((target) => target.schedule !== undefined).length
    },
  }
}

/** A stable key for one agent across `agents.list()` calls. */
function sessionKey(agent: AgentLike): unknown {
  const session = agent.session
  if (typeof session === 'object' && session !== null) {
    const id = (session as { id?: unknown }).id
    if (typeof id === 'string') return id
  }
  return session
}

/**
 * Live-agent counting for one Host. `resolve` learns each running session's
 * repository membership; `now` re-reads the running set synchronously and
 * counts every session not proven elsewhere, so a turn that starts during a
 * lookup (or immediately after it) still keeps the checkout.
 */
function createLiveAgentCounter(
  services: () => HostServices | undefined,
  commonDirOf: (directory: string) => Promise<string>,
): {
  resolve: (workspace: string) => Promise<number>
  now: (workspace: string) => number
} {
  let generation = 0
  let membership:
    | {
        readonly workspace: string
        readonly provider: HostServices
        readonly generation: number
        readonly elsewhere: ReadonlyMap<unknown, string>
      }
    | undefined
  const running = (bound: HostServices): AgentLike[] =>
    bound.agents.list().filter((agent) => agent.status === 'running')
  const current = (workspace: string, bound: HostServices): typeof membership =>
    membership !== undefined &&
    membership.workspace === workspace &&
    membership.provider === bound &&
    membership.generation === generation
      ? membership
      : undefined
  const now = (workspace: string): number => {
    const bound = services()
    if (bound === undefined) return 1
    const cached = current(workspace, bound)
    const elsewhere = cached?.elsewhere
    let count = 0
    for (const agent of running(bound)) {
      // A cached clearance is valid only for the session directory and the
      // provider generation it observed. A replacement provider mapping the
      // session back to this workspace makes the session potentially present.
      const observed = elsewhere?.get(sessionKey(agent))
      if (observed !== undefined) {
        let currentDirectory: string | undefined
        try {
          currentDirectory = bound.workingDirectory.get(agent.session)
        } catch {
          currentDirectory = undefined
        }
        if (currentDirectory === observed) continue
      }
      count += 1
    }
    return count
  }
  const resolve = async (workspace: string): Promise<number> => {
    const bound = services()
    if (bound === undefined) return 1
    // A failed or superseded lookup must not reuse or publish a clearance.
    const token = generation + 1
    generation = token
    membership = undefined
    const publish = (elsewhere: ReadonlyMap<unknown, string>): void => {
      if (services() !== bound || token !== generation) return
      membership = { workspace, provider: bound, generation: token, elsewhere }
    }
    const snapshot = running(bound)
    if (snapshot.length === 0) {
      publish(new Map())
      return 0
    }
    const workspaceCommon = await commonDirOf(workspace).catch(() => undefined)
    // An unresolved workspace identity must keep the checkout, never free it.
    if (workspaceCommon === undefined) return 1
    const elsewhere = new Map<unknown, string>()
    for (const agent of snapshot) {
      let directory: string
      try {
        directory = bound.workingDirectory.get(agent.session)
      } catch {
        // An unreadable directory is unresolved, so `now` keeps the checkout.
        continue
      }
      const agentCommon = await commonDirOf(directory).catch(() => undefined)
      // Only a repository that resolved elsewhere proves the session is away.
      if (agentCommon !== undefined && agentCommon !== workspaceCommon) {
        elsewhere.set(sessionKey(agent), directory)
      }
    }
    publish(elsewhere)
    // Synchronous final check after every await: a turn that started during
    // the membership lookups is not in the snapshot and therefore counts.
    return now(workspace)
  }
  return { resolve, now }
}

/** The workspace of a live session, or undefined when the session is not live. */
function sessionWorkspace(
  services: HostServices | undefined,
  sessionId: string,
): string | undefined {
  if (services === undefined) return undefined
  const agent = services.agents.get(sessionId)
  if (agent === undefined) return undefined
  try {
    return services.workingDirectory.get(agent.session)
  } catch {
    return undefined
  }
}

/**
 * Register the Worktrees routes and schedule. The plain Web profile provides
 * `connection`, `agents`, and `workingDirectory` after this row mounts, so an
 * absent probe waits through cordis `inject` instead of silently registering
 * nothing. A host without those services registers nothing and stays inert.
 */
export function apply(ctx: Context, rawConfig?: unknown): void {
  const config = resolveConfig(rawConfig ?? {})
  let services: HostServices | undefined
  const commonDirs = new Map<string, Promise<string>>()
  const commonDirOf = (directory: string): Promise<string> => {
    // In-flight only: a reused directory can point at another repository.
    const cached = commonDirs.get(directory)
    if (cached !== undefined) return cached
    const pending = resolveRepositoryIdentity(directory)
      .then((identity) => identity.commonDir)
      .finally(() => commonDirs.delete(directory))
    commonDirs.set(directory, pending)
    return pending
  }

  // One Host per plugin fiber: a replaced service provider pauses and rebinds
  // the retained targets instead of restoring them from session directories.
  const liveAgents = createLiveAgentCounter(() => services, commonDirOf)
  const host = createWorktreeHost({
    config,
    workspaceOf: (sessionId) => sessionWorkspace(services, sessionId),
    readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
    readRepository: (workspace) => readRepository(workspace),
    liveAgentCount: (workspace) => liveAgents.resolve(workspace),
    liveAgentCountNow: (workspace) => liveAgents.now(workspace),
    ...(process.env.DSH_SETUP_WORKTREE_REPORT_ROOT === undefined
      ? {}
      : { reportRoot: process.env.DSH_SETUP_WORKTREE_REPORT_ROOT }),
    remove: (primary, path, force, signal) => removeCheckout(primary, path, force, {}, signal),
    onError: (error) => {
      console.error(`[${name}] a sweep failed: ${errorText(error)}`)
    },
  })

  if (typeof ctx.effect === 'function') ctx.effect(() => () => host.dispose())

  const observe = (agent: AgentLike, force = false): void => {
    const bound = services
    if (bound === undefined) return
    const session =
      typeof agent.session === 'object' && agent.session !== null
        ? (agent.session as { id?: unknown })
        : undefined
    const id = typeof session?.id === 'string' ? session.id : undefined
    const current = id === undefined ? agent : (bound.agents.get(id) ?? agent)
    let directory: string
    try {
      directory = bound.workingDirectory.get(current.session)
    } catch {
      return
    }
    // Every cataloged session is a known workspace for the overview, but only
    // an agent executing a turn (or a forced pre-step) arms a sweep schedule.
    const running = force || current.status === 'running'
    void (running ? host.identify(directory) : host.enroll(directory)).catch((error: unknown) => {
      console.error(`[${name}] a workspace could not be read: ${errorText(error)}`)
    })
  }
  const identify = (agent: AgentLike, force = false): void => observe(agent, force)

  const register = (serviceCtx: Context): void => {
    const bound = services
    if (bound === undefined) return
    for (const route of createWorktreeRoutes(host.routes)) {
      if (typeof serviceCtx.effect === 'function') {
        serviceCtx.effect(() => bound.connection.fetch.register(route))
      } else {
        bound.connection.fetch.register(route)
      }
    }
    if (typeof serviceCtx.effect === 'function') {
      // Losing the provider stops the timers, drops the services reference, and
      // keeps the targets; a replacement re-verifies each identity first.
      serviceCtx.effect(() => () => {
        if (services !== bound) return
        services = undefined
        host.pause()
      })
    }
    void host.resume().catch((error: unknown) => {
      console.error(`[${name}] a retained workspace could not be verified: ${errorText(error)}`)
    })
    for (const agent of bound.agents.list()) {
      // All cataloged sessions become overview rows; a running turn also arms
      // the schedule through identify.
      identify(agent)
    }
    if (typeof serviceCtx.on === 'function') {
      // `agent/created` and `agent/pre-step` are augmented by
      // @deepseek-ai/dsh-agent, which this package does not depend on; the event
      // names are cast for the isolated build.
      const listen = serviceCtx.on.bind(serviceCtx) as unknown as (
        event: string,
        listener: (payload: { readonly agent?: AgentLike }) => undefined,
      ) => void
      listen('agent/created', (payload) => {
        if (payload.agent !== undefined) identify(payload.agent)
        return undefined
      })
      // `agent/pre-step` is a serial hook: the agent loop reads the decision this
      // chain returns, so a listener that drops `next()` crashes the turn.
      const listenStep = serviceCtx.on.bind(serviceCtx) as unknown as (
        event: string,
        listener: (payload: { readonly agent?: AgentLike }, next: () => unknown) => unknown,
      ) => void
      listenStep('agent/pre-step', (payload, next) => {
        if (payload.agent !== undefined) identify(payload.agent, true)
        return next()
      })
    }
  }

  if (typeof ctx.inject !== 'function') {
    const bound = hostServices(ctx)
    if (bound !== undefined) {
      services = bound
      register(ctx)
    }
    return
  }
  // Registration goes through the dependency lifecycle even when the services
  // already exist, so a replaced provider gets the routes back.
  ctx.inject([...SERVICE_NAMES], (serviceCtx) => {
    const bound = hostServices(serviceCtx)
    if (bound === undefined) return
    services = bound
    register(serviceCtx)
  })
}

// A `Config` export is Cordis's schema hook, so it is a Standard Schema.
export { Config, DEFAULT_CONFIG, resolveConfig } from './config.js'
