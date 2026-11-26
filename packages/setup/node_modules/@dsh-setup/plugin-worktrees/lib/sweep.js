import { planRepository, planWorktree, } from './policy.js';
const DEFAULT_CANDIDATE_TIMEOUT_MS = 60_000;
/** Convert one plan row to the report shape. */
export function reportRow(row, error) {
    return {
        path: row.path,
        ...(row.branch === undefined ? {} : { branch: row.branch }),
        status: row.status,
        reason: row.reason,
        ...(error === undefined ? {} : { error }),
    };
}
function errorText(error) {
    return error instanceof Error ? error.message : String(error);
}
async function planNow(deps, facts) {
    return planRepository(facts, deps.config, deps.now(), await deps.liveAgentCount());
}
/**
 * One workspace's sweep serialization and execution. Triggers that arrive while
 * a sweep runs are refused as "already running", never queued.
 */
export class WorkspaceSweeper {
    deps;
    running = false;
    constructor(deps) {
        this.deps = deps;
    }
    /** Whether a sweep currently owns this workspace. */
    get active() {
        return this.running;
    }
    /** Run one sweep, or report that one is already running. */
    async sweep(trigger) {
        if (this.running)
            return { status: 'already-running' };
        this.running = true;
        try {
            const report = await this.run(trigger);
            let reportError;
            try {
                const written = await this.deps.writeReport(report);
                if (!written)
                    reportError = 'the sweep report could not be written';
            }
            catch (error) {
                reportError = `the sweep report could not be written: ${errorText(error)}`;
            }
            return {
                status: 'ran',
                report,
                ...(reportError === undefined ? {} : { reportError }),
            };
        }
        finally {
            this.running = false;
        }
    }
    async run(trigger) {
        const at = new Date(this.deps.now()).toISOString();
        let plan;
        try {
            plan = await planNow(this.deps, await this.deps.readRepository());
        }
        catch (error) {
            return {
                at,
                trigger,
                removed: [],
                kept: [],
                failed: [],
                error: `the repository could not be read: ${errorText(error)}`,
            };
        }
        const removed = [];
        const kept = [];
        const failed = [];
        for (const row of plan.worktrees) {
            if (!row.eligible) {
                kept.push(reportRow(row));
                continue;
            }
            const controller = new AbortController();
            let timedOut = false;
            let timer;
            const deadline = new Promise((_, reject) => {
                timer = setTimeout(() => {
                    timedOut = true;
                    controller.abort(new Error('the candidate deadline expired'));
                    reject(new Error('the candidate deadline expired'));
                }, this.deps.candidateTimeoutMs ?? DEFAULT_CANDIDATE_TIMEOUT_MS);
            });
            const operation = this.removeCandidate(row, controller.signal);
            try {
                const outcome = await Promise.race([operation, deadline]);
                if (outcome.status === 'removed')
                    removed.push(reportRow(outcome.row));
                else
                    kept.push(reportRow(outcome.row));
            }
            catch (error) {
                // Retain this candidate's ownership until the cancelled removal has
                // actually settled, so the next removal never overlaps it.
                const settled = await operation.catch(() => undefined);
                if (settled?.status === 'removed')
                    removed.push(reportRow(settled.row));
                else if (settled !== undefined)
                    kept.push(reportRow(settled.row));
                else {
                    failed.push(reportRow(row, timedOut ? 'the removal timed out and was cancelled' : errorText(error)));
                }
            }
            finally {
                if (timer !== undefined)
                    clearTimeout(timer);
            }
        }
        return {
            at,
            trigger,
            base: plan.base ?? null,
            removed,
            kept,
            failed,
        };
    }
    /**
     * Revalidate one candidate alone and remove it. The abort signal is checked
     * after every await so an expired deadline cannot reach the removal.
     */
    async removeCandidate(row, signal) {
        const fresh = await this.deps.refreshCandidate(row.path, signal);
        if (fresh === undefined) {
            return {
                status: 'kept',
                row: { ...row, reason: 'the worktree is no longer registered' },
            };
        }
        const liveAgents = await this.deps.liveAgentCount();
        if (signal.aborted)
            throw new Error('the candidate deadline expired');
        const freshRow = planWorktree(fresh.facts, { primary: fresh.primary, ...(fresh.base === undefined ? {} : { base: fresh.base }) }, this.deps.config, this.deps.now(), liveAgents);
        if (!freshRow.eligible)
            return { status: 'kept', row: freshRow };
        if (signal.aborted)
            throw new Error('the candidate deadline expired');
        await this.deps.remove(fresh.primary, freshRow.path, signal);
        return { status: 'removed', row: freshRow };
    }
}
