import type { Context } from '@deepseek-ai/cordis'
import { resolveConfig, type WorktreesConfig } from './config.js'
import {
  type GitRunner,
  type RepositoryFacts,
  type RepositoryIdentity,
  readCandidateWorktree,
  readRepository,
  removeCheckout,
  resolveRepositoryIdentity,
} from './git.js'
import { ReportStore } from './report.js'
import {
  createWorktreeRoutes,
  type FetchRoute,
  type ReportsPayload,
  type WorktreeRoutesHost,
} from './routes.js'
import { type ScheduleClock, SweepSchedule } from './schedule.js'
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
export const name = '@dsh-setup/plugin-worktrees'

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
  /** Agents executing a turn in the workspace right now. */
  readonly liveAgentCount: (workspace: string) => Promise<number>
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
  readonly startSchedules?: boolean
  readonly catchUpDelayMs?: number
  /** Timer seam for the schedules; tests inject a fake clock. */
  readonly clock?: ScheduleClock
  readonly onError?: (error: unknown) => void
}

interface Target {
  readonly identity: RepositoryIdentity
  readonly workspace: string
  readonly reports: ReportStore
  readonly sweeper: WorkspaceSweeper
  schedule?: SweepSchedule
}

/** The concrete Host wiring: routes, targets, schedules, and their disposal. */
export interface WorktreeHost {
  readonly routes: WorktreeRoutesHost
  /** Make one workspace a sweep target (idempotent per Git common directory). */
  identify(workspace: string): Promise<void>
  dispose(): void
  targetCount(): number
  scheduleCount(): number
}

/** Build the routes and the per-repository targets over injected Host seams. */
export function createWorktreeHost(options: WorktreeHostOptions): WorktreeHost {
  const now = options.now ?? Date.now
  const targets = new Map<string, Target>()
  const identities = new Map<string, Promise<RepositoryIdentity>>()
  const gitOptions = options.runGit === undefined ? {} : { run: options.runGit }
  let disposed = false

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
    const existing = targets.get(identity.commonDir)
    if (existing !== undefined) return existing
    const reports = new ReportStore(identity.primary)
    const primary = identity.primary
    const sweeper = new WorkspaceSweeper({
      config: options.config,
      now,
      // A retained target always reads the canonical primary checkout, never
      // the session directory that first identified it.
      readRepository: async () => {
        const current = await options.readIdentity(primary)
        if (current.commonDir !== identity.commonDir) {
          throw new Error('the primary checkout no longer resolves to this repository')
        }
        return options.readRepository(primary)
      },
      liveAgentCount: () => options.liveAgentCount(primary),
      refreshCandidate: async (path, signal) => {
        try {
          const refreshed = await readCandidateWorktree(primary, path, gitOptions, signal)
          if (refreshed === undefined) return undefined
          if (refreshed.identity.commonDir !== identity.commonDir) return undefined
          return {
            primary: refreshed.identity.primary,
            ...(refreshed.identity.base === undefined ? {} : { base: refreshed.identity.base }),
            facts: refreshed.facts,
          }
        } catch {
          return undefined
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
    const target: Target = { identity, workspace: primary, reports, sweeper }
    targets.set(identity.commonDir, target)
    if (options.startSchedules !== false) {
      const schedule = new SweepSchedule({
        sweepAt: options.config.sweepAt,
        clock: options.clock ?? realClock,
        run: (trigger) => (disposed ? Promise.resolve() : sweeper.sweep(trigger)),
        catchUpDelayMs: options.catchUpDelayMs,
        onError: options.onError,
      })
      target.schedule = schedule
      schedule.start()
    }
    return target
  }

  const routes: WorktreeRoutesHost = {
    config: options.config,
    now,
    workspaceOf: options.workspaceOf,
    readRepository: options.readRepository,
    readCandidate: (workspace, path) => readCandidateWorktree(workspace, path, gitOptions),
    liveAgentCount: options.liveAgentCount,
    sweep: async (workspace: string, trigger: SweepTrigger): Promise<SweepOutcome> => {
      const target = await targetFor(workspace)
      const outcome = await target.sweeper.sweep(trigger)
      // A manual sweep is not owned by the timer, so recompute its next time —
      // but only after it actually ran; a refused trigger changes nothing.
      if (trigger === 'manual' && outcome.status === 'ran') target.schedule?.rearm()
      return outcome
    },
    reports: async (workspace: string): Promise<ReportsPayload> => {
      // Reading history never enrolls a workspace: a new target would start a
      // catch-up sweep for a repository no live agent has identified.
      const identity = await identityFor(workspace)
      const target = targets.get(identity.commonDir)
      if (target === undefined) return { reports: await new ReportStore(identity.primary).list() }
      const reports = await target.reports.list()
      return {
        reports,
        ...(target.reports.failure === undefined ? {} : { failure: target.reports.failure }),
      }
    },
    remove: options.remove,
  }

  return {
    routes,
    async identify(workspace) {
      if (disposed) return
      await targetFor(workspace)
    },
    dispose() {
      disposed = true
      for (const target of targets.values()) target.schedule?.dispose()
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

/** The agent whose turn is running in `commonDir`, counted for the policy. */
async function countRunningAgents(
  services: HostServices,
  workspace: string,
  commonDirOf: (directory: string) => Promise<string>,
): Promise<number> {
  const running = services.agents.list().filter((agent) => agent.status === 'running')
  if (running.length === 0) return 0
  const workspaceCommon = await commonDirOf(workspace).catch(() => undefined)
  // An unresolved identity must keep the checkout, never free it.
  if (workspaceCommon === undefined) return 1
  let count = 0
  for (const agent of running) {
    let directory: string
    try {
      directory = services.workingDirectory.get(agent.session)
    } catch {
      // A running agent whose directory cannot be read may be here: keep.
      count += 1
      continue
    }
    const agentCommon = await commonDirOf(directory).catch(() => undefined)
    // A running agent whose repository cannot be resolved may be here.
    if (agentCommon === undefined || agentCommon === workspaceCommon) count += 1
  }
  return count
}

/** Register the routes and the schedules once the Host services exist. */
function register(
  ctx: Context,
  services: HostServices,
  config: WorktreesConfig,
  discovered: Set<string>,
): void {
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

  const host = createWorktreeHost({
    config,
    workspaceOf: (sessionId) => {
      const agent = services.agents.get(sessionId)
      if (agent === undefined) return undefined
      try {
        return services.workingDirectory.get(agent.session)
      } catch {
        return undefined
      }
    },
    readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
    readRepository: (workspace) => readRepository(workspace),
    liveAgentCount: (workspace) => countRunningAgents(services, workspace, commonDirOf),
    remove: (primary, path, force, signal) => removeCheckout(primary, path, force, {}, signal),
    onError: (error) => {
      console.error(`[${name}] a sweep failed: ${errorText(error)}`)
    },
  })

  for (const route of createWorktreeRoutes(host.routes)) {
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => services.connection.fetch.register(route))
    } else {
      services.connection.fetch.register(route)
    }
  }

  const identify = (agent: AgentLike, force = false): void => {
    const session =
      typeof agent.session === 'object' && agent.session !== null
        ? (agent.session as { id?: unknown })
        : undefined
    const id = typeof session?.id === 'string' ? session.id : undefined
    const current = id === undefined ? agent : (services.agents.get(id) ?? agent)
    // A cataloged but idle session does not identify a sweep target; only an
    // agent executing a turn (or a turn step, which forces) does.
    if (!force && current.status !== 'running') return
    let directory: string
    try {
      directory = services.workingDirectory.get(current.session)
    } catch {
      return
    }
    discovered.add(directory)
    void host.identify(directory).catch((error: unknown) => {
      console.error(`[${name}] a workspace could not be read: ${errorText(error)}`)
    })
  }

  // A provider restart recreates the target registry; every workspace ever
  // identified by a live agent keeps its schedule for the Host lifetime.
  for (const directory of discovered) {
    void host.identify(directory).catch((error: unknown) => {
      console.error(`[${name}] a discovered workspace could not be restored: ${errorText(error)}`)
    })
  }
  for (const agent of services.agents.list()) {
    if (agent.status === 'running') identify(agent)
  }
  if (typeof ctx.on === 'function') {
    // `agent/created` and `agent/pre-step` are augmented by
    // @deepseek-ai/dsh-agent, which this package does not depend on; the event
    // names are cast for the isolated build.
    const listen = ctx.on.bind(ctx) as unknown as (
      event: string,
      listener: (payload: { readonly agent?: AgentLike }) => undefined,
    ) => void
    listen('agent/created', (payload) => {
      if (payload.agent !== undefined) identify(payload.agent)
      return undefined
    })
    // `agent/pre-step` is a serial hook: the agent loop reads the decision this
    // chain returns, so a listener that drops `next()` crashes the turn.
    const listenStep = ctx.on.bind(ctx) as unknown as (
      event: string,
      listener: (
        payload: { readonly agent?: AgentLike },
        next: () => unknown,
      ) => unknown,
    ) => void
    listenStep('agent/pre-step', (payload, next) => {
      if (payload.agent !== undefined) identify(payload.agent, true)
      return next()
    })
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => host.dispose())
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
  const discovered = new Set<string>()
  if (typeof ctx.inject !== 'function') {
    const services = hostServices(ctx)
    if (services !== undefined) register(ctx, services, config, discovered)
    return
  }
  // Registration goes through the dependency lifecycle even when the services
  // already exist, so a replaced provider gets the routes and schedules.
  ctx.inject([...SERVICE_NAMES], (serviceCtx) => {
    const services = hostServices(serviceCtx)
    if (services !== undefined) register(serviceCtx, services, config, discovered)
  })
}

// A `Config` export is Cordis's schema hook; the plugin must not declare one
// unless it is a Standard Schema, or mounting fails before `apply` runs.
export { DEFAULT_CONFIG, resolveConfig } from './config.js'
