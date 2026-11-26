import { resolveConfig } from './config.js';
import { readCandidateWorktree, readRepository, removeCheckout, resolveRepositoryIdentity, } from './git.js';
import { ReportStore } from './report.js';
import { createWorktreeRoutes, } from './routes.js';
import { SweepSchedule } from './schedule.js';
import { WorkspaceSweeper } from './sweep.js';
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
export const name = '@dsh-setup/plugin-worktrees';
/** The Host services the routes and the schedule need. */
const SERVICE_NAMES = ['connection', 'agents', 'workingDirectory'];
/** Probe every required service; `undefined` means this host registers nothing. */
function hostServices(ctx) {
    const agents = ctx.get('agents');
    const workingDirectory = ctx.get('workingDirectory');
    const connection = ctx.get('connection');
    if (agents === undefined ||
        typeof agents.list !== 'function' ||
        typeof agents.get !== 'function' ||
        workingDirectory === undefined ||
        typeof workingDirectory.get !== 'function' ||
        connection === undefined ||
        typeof connection.fetch?.register !== 'function') {
        return undefined;
    }
    return { agents, workingDirectory, connection };
}
const realClock = {
    now: () => Date.now(),
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimeout: (handle) => {
        clearTimeout(handle);
    },
};
function errorText(error) {
    return error instanceof Error ? error.message : String(error);
}
/** Build the routes and the per-repository targets over injected Host seams. */
export function createWorktreeHost(options) {
    const now = options.now ?? Date.now;
    const targets = new Map();
    const identities = new Map();
    const gitOptions = options.runGit === undefined ? {} : { run: options.runGit };
    let disposed = false;
    const identityFor = (workspace) => {
        // Cache only in-flight lookups: a session directory can be reused for a
        // different repository, so a completed identity is never authoritative.
        const cached = identities.get(workspace);
        if (cached !== undefined)
            return cached;
        const pending = options.readIdentity(workspace).finally(() => {
            identities.delete(workspace);
        });
        identities.set(workspace, pending);
        return pending;
    };
    const targetFor = async (workspace) => {
        const identity = await identityFor(workspace);
        if (disposed)
            throw new Error('the worktree host is disposed');
        const existing = targets.get(identity.commonDir);
        if (existing !== undefined)
            return existing;
        const reports = new ReportStore(identity.primary, identity.bare ? { noCheckout: true } : {});
        const primary = identity.primary;
        const sweeper = new WorkspaceSweeper({
            config: options.config,
            now,
            // A retained target always reads the canonical primary checkout, never
            // the session directory that first identified it.
            readRepository: async () => {
                const current = await options.readIdentity(primary);
                if (current.commonDir !== identity.commonDir) {
                    throw new Error('the primary checkout no longer resolves to this repository');
                }
                return options.readRepository(primary);
            },
            liveAgentCount: () => options.liveAgentCount(primary),
            refreshCandidate: async (path, signal) => {
                const refreshed = await readCandidateWorktree(primary, path, gitOptions, signal);
                // Only a confirmed absent registration is undefined; a failed or
                // foreign read is a Git failure the sweep reports with its message.
                if (refreshed === undefined)
                    return undefined;
                if (refreshed.identity.commonDir !== identity.commonDir) {
                    throw new Error('the checkout no longer resolves to this repository');
                }
                return {
                    primary: refreshed.identity.primary,
                    ...(refreshed.identity.base === undefined ? {} : { base: refreshed.identity.base }),
                    facts: refreshed.facts,
                };
            },
            remove: (pathPrimary, path, signal) => options.remove(pathPrimary, path, false, signal),
            writeReport: async (report) => {
                const written = await reports.write(report);
                if (!written) {
                    console.error(`[${name}] ${reports.failure?.message ?? 'the sweep report could not be written'}`);
                }
                return written;
            },
            candidateTimeoutMs: options.candidateTimeoutMs,
        });
        const target = { identity, workspace: primary, reports, sweeper };
        targets.set(identity.commonDir, target);
        return target;
    };
    /** Arm (or re-arm after a provider loss) the target's catch-up and daily timer. */
    const startSchedule = (target) => {
        if (disposed || options.startSchedules === false)
            return;
        if (target.schedule === undefined) {
            target.schedule = new SweepSchedule({
                sweepAt: options.config.sweepAt,
                clock: options.clock ?? realClock,
                run: (trigger) => (disposed ? Promise.resolve() : target.sweeper.sweep(trigger)),
                catchUpDelayMs: options.catchUpDelayMs,
                onError: options.onError,
            });
        }
        target.schedule.resume();
    };
    const routes = {
        config: options.config,
        now,
        workspaceOf: options.workspaceOf,
        readRepository: options.readRepository,
        readCandidate: (workspace, path) => readCandidateWorktree(workspace, path, gitOptions),
        liveAgentCount: options.liveAgentCount,
        sweep: async (workspace, trigger) => {
            // A request never makes the workspace a target: it uses the repository's
            // shared sweeper, and only live-agent discovery arms a schedule.
            const target = await targetFor(workspace);
            const outcome = await target.sweeper.sweep(trigger);
            // A manual sweep is not owned by the timer, so recompute its next time —
            // but only after it actually ran; a refused trigger changes nothing.
            if (trigger === 'manual' && outcome.status === 'ran')
                target.schedule?.rearm();
            return outcome;
        },
        reports: async (workspace) => {
            // Reading history never enrolls a workspace: a new target would start a
            // catch-up sweep for a repository no live agent has identified.
            const identity = await identityFor(workspace);
            const target = targets.get(identity.commonDir);
            if (target === undefined) {
                return {
                    reports: await new ReportStore(identity.primary, identity.bare ? { noCheckout: true } : {}).list(),
                };
            }
            const reports = await target.reports.list();
            return {
                reports,
                ...(target.reports.failure === undefined ? {} : { failure: target.reports.failure }),
            };
        },
        remove: options.remove,
    };
    return {
        routes,
        async identify(workspace) {
            if (disposed)
                return;
            startSchedule(await targetFor(workspace));
        },
        pause() {
            for (const target of targets.values())
                target.schedule?.pause();
        },
        async resume() {
            if (disposed)
                return;
            await Promise.all([...targets.values()].map(async (target) => {
                if (target.schedule === undefined)
                    return;
                let current;
                try {
                    current = await options.readIdentity(target.identity.primary);
                }
                catch {
                    // A failed re-read leaves the target paused; a later rebind retries.
                    return;
                }
                if (current.commonDir !== target.identity.commonDir) {
                    // The primary path now resolves to another repository: forget the
                    // retained target instead of resuming a sweep for the wrong repo.
                    if (targets.get(target.identity.commonDir) === target) {
                        target.schedule.dispose();
                        targets.delete(target.identity.commonDir);
                    }
                    return;
                }
                target.schedule.resume();
            }));
        },
        dispose() {
            disposed = true;
            for (const target of targets.values()) {
                target.schedule?.dispose();
                target.sweeper.dispose();
            }
            targets.clear();
            identities.clear();
        },
        targetCount() {
            return targets.size;
        },
        scheduleCount() {
            return [...targets.values()].filter((target) => target.schedule !== undefined).length;
        },
    };
}
/** A stable key for one agent across `agents.list()` calls. */
function sessionKey(agent) {
    const session = agent.session;
    if (typeof session === 'object' && session !== null) {
        const id = session.id;
        if (typeof id === 'string')
            return id;
    }
    return session;
}
/** The agent whose turn is running in `commonDir`, counted for the policy. */
async function countRunningAgents(services, workspace, commonDirOf) {
    const running = () => services.agents.list().filter((agent) => agent.status === 'running');
    const snapshot = running();
    if (snapshot.length === 0)
        return 0;
    const workspaceCommon = await commonDirOf(workspace).catch(() => undefined);
    // An unresolved identity must keep the checkout, never free it.
    if (workspaceCommon === undefined)
        return 1;
    let count = 0;
    const here = async (agent) => {
        let directory;
        try {
            directory = services.workingDirectory.get(agent.session);
        }
        catch {
            // A running agent whose directory cannot be read may be here: keep.
            return true;
        }
        const agentCommon = await commonDirOf(directory).catch(() => undefined);
        // A running agent whose repository cannot be resolved may be here.
        return agentCommon === undefined || agentCommon === workspaceCommon;
    };
    for (const agent of snapshot) {
        if (await here(agent))
            count += 1;
    }
    // The snapshot was taken before those lookups awaited. A turn that started
    // meanwhile must still keep the checkout, so revalidate the live set.
    const known = new Set(snapshot.map(sessionKey));
    for (const agent of running()) {
        if (known.has(sessionKey(agent)))
            continue;
        if (await here(agent))
            count += 1;
    }
    return count;
}
/** The workspace of a live session, or undefined when the session is not live. */
function sessionWorkspace(services, sessionId) {
    if (services === undefined)
        return undefined;
    const agent = services.agents.get(sessionId);
    if (agent === undefined)
        return undefined;
    try {
        return services.workingDirectory.get(agent.session);
    }
    catch {
        return undefined;
    }
}
/**
 * Register the Worktrees routes and schedule. The plain Web profile provides
 * `connection`, `agents`, and `workingDirectory` after this row mounts, so an
 * absent probe waits through cordis `inject` instead of silently registering
 * nothing. A host without those services registers nothing and stays inert.
 */
export function apply(ctx, rawConfig) {
    const config = resolveConfig(rawConfig ?? {});
    let services;
    const commonDirs = new Map();
    const commonDirOf = (directory) => {
        // In-flight only: a reused directory can point at another repository.
        const cached = commonDirs.get(directory);
        if (cached !== undefined)
            return cached;
        const pending = resolveRepositoryIdentity(directory)
            .then((identity) => identity.commonDir)
            .finally(() => commonDirs.delete(directory));
        commonDirs.set(directory, pending);
        return pending;
    };
    // One Host per plugin fiber: a replaced service provider pauses and rebinds
    // the retained targets instead of restoring them from session directories.
    const host = createWorktreeHost({
        config,
        workspaceOf: (sessionId) => sessionWorkspace(services, sessionId),
        readIdentity: (workspace) => resolveRepositoryIdentity(workspace),
        readRepository: (workspace) => readRepository(workspace),
        liveAgentCount: (workspace) => services === undefined
            ? Promise.resolve(1)
            : countRunningAgents(services, workspace, commonDirOf),
        remove: (primary, path, force, signal) => removeCheckout(primary, path, force, {}, signal),
        onError: (error) => {
            console.error(`[${name}] a sweep failed: ${errorText(error)}`);
        },
    });
    if (typeof ctx.effect === 'function')
        ctx.effect(() => () => host.dispose());
    const identify = (agent, force = false) => {
        const bound = services;
        if (bound === undefined)
            return;
        const session = typeof agent.session === 'object' && agent.session !== null
            ? agent.session
            : undefined;
        const id = typeof session?.id === 'string' ? session.id : undefined;
        const current = id === undefined ? agent : (bound.agents.get(id) ?? agent);
        // A cataloged but idle session does not identify a sweep target; only an
        // agent executing a turn (or a turn step, which forces) does.
        if (!force && current.status !== 'running')
            return;
        let directory;
        try {
            directory = bound.workingDirectory.get(current.session);
        }
        catch {
            return;
        }
        void host.identify(directory).catch((error) => {
            console.error(`[${name}] a workspace could not be read: ${errorText(error)}`);
        });
    };
    const register = (serviceCtx) => {
        const bound = services;
        if (bound === undefined)
            return;
        for (const route of createWorktreeRoutes(host.routes)) {
            if (typeof serviceCtx.effect === 'function') {
                serviceCtx.effect(() => bound.connection.fetch.register(route));
            }
            else {
                bound.connection.fetch.register(route);
            }
        }
        if (typeof serviceCtx.effect === 'function') {
            // Losing the provider stops the timers but keeps the targets; a
            // replacement re-verifies each identity before resuming its schedule.
            serviceCtx.effect(() => () => {
                if (services === bound)
                    host.pause();
            });
        }
        void host.resume().catch((error) => {
            console.error(`[${name}] a retained workspace could not be verified: ${errorText(error)}`);
        });
        for (const agent of bound.agents.list()) {
            if (agent.status === 'running')
                identify(agent);
        }
        if (typeof serviceCtx.on === 'function') {
            // `agent/created` and `agent/pre-step` are augmented by
            // @deepseek-ai/dsh-agent, which this package does not depend on; the event
            // names are cast for the isolated build.
            const listen = serviceCtx.on.bind(serviceCtx);
            listen('agent/created', (payload) => {
                if (payload.agent !== undefined)
                    identify(payload.agent);
                return undefined;
            });
            // `agent/pre-step` is a serial hook: the agent loop reads the decision this
            // chain returns, so a listener that drops `next()` crashes the turn.
            const listenStep = serviceCtx.on.bind(serviceCtx);
            listenStep('agent/pre-step', (payload, next) => {
                if (payload.agent !== undefined)
                    identify(payload.agent, true);
                return next();
            });
        }
    };
    if (typeof ctx.inject !== 'function') {
        const bound = hostServices(ctx);
        if (bound !== undefined) {
            services = bound;
            register(ctx);
        }
        return;
    }
    // Registration goes through the dependency lifecycle even when the services
    // already exist, so a replaced provider gets the routes back.
    ctx.inject([...SERVICE_NAMES], (serviceCtx) => {
        const bound = hostServices(serviceCtx);
        if (bound === undefined)
            return;
        services = bound;
        register(serviceCtx);
    });
}
// A `Config` export is Cordis's schema hook, so it is a Standard Schema.
export { Config, DEFAULT_CONFIG, resolveConfig } from './config.js';
