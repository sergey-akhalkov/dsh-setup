import { createHash } from 'node:crypto';
import { FINGERPRINT_MAX_INPUT_BYTES, readDiffReview, } from './diff.js';
import { commitsOutsideBase, DigestBudget, digestInside, mapLimit, readIndexLines, samePath, } from './git.js';
import { planRepository, planWorktree, } from './policy.js';
/**
 * The five Host routes behind the Worktrees panel. Every request carries a live
 * session id and, at most, a worktree path the Host matches against a freshly
 * read inventory; the Client never supplies a path that is used directly. A
 * delete re-applies every permanent protection before it looks at a
 * confirmation, and a confirmed unsafe delete is bound to the Host-computed
 * fingerprint of the exact content the owner was shown.
 */
/** The list route: the session workspace's worktree inventory and plan. */
export const WORKTREES_ROUTE = '/api/plugins/dsh-setup-worktrees/list';
/** The detail route: one worktree's commits outside the base and uncommitted files. */
export const WORKTREE_DETAIL_ROUTE = '/api/plugins/dsh-setup-worktrees/detail';
/** The reports route: the stored sweeps and the latest in-memory write failure. */
export const WORKTREE_REPORTS_ROUTE = '/api/plugins/dsh-setup-worktrees/reports';
/** The sweep route: `Sweep now`. */
export const WORKTREE_SWEEP_ROUTE = '/api/plugins/dsh-setup-worktrees/sweep';
/** The remove route: a safe delete or a fingerprint-bound confirmed delete. */
export const WORKTREE_REMOVE_ROUTE = '/api/plugins/dsh-setup-worktrees/remove';
/** The overview route: every workspace known to the Host. */
export const WORKTREE_OVERVIEW_ROUTE = '/api/plugins/dsh-setup-worktrees/overview';
/** The sizes route: measure (or rescan) one workspace's linked checkouts. */
export const WORKTREE_SIZES_ROUTE = '/api/plugins/dsh-setup-worktrees/sizes';
/** The diff route: the bounded read-only review of one worktree. */
export const WORKTREE_DIFF_ROUTE = '/api/plugins/dsh-setup-worktrees/diff';
function jsonResponse(status, body) {
    return Response.json(body, { status });
}
function errorResponse(status, message, extra = {}) {
    return jsonResponse(status, { error: message, ...extra });
}
function errorText(error) {
    return error instanceof Error ? error.message : String(error);
}
function iso(ms) {
    if (!Number.isFinite(ms) || ms <= 0)
        return null;
    return new Date(ms).toISOString();
}
function wireRow(row, size = null, confirmable = false) {
    return {
        path: row.path,
        branch: row.branch ?? null,
        head: row.head,
        primary: row.primary,
        status: row.status,
        reason: row.reason,
        permanent: row.permanent,
        safe: row.safe,
        eligible: row.eligible,
        detached: row.detached,
        created: iso(row.createdMs),
        lastActivity: iso(row.lastActivityMs),
        merged: row.merged,
        changedFiles: row.changedFiles,
        unmergedCommits: row.unmergedCommits,
        confirmable,
        size,
    };
}
function wireFile(file) {
    return { path: file.path, code: file.code, untracked: file.untracked };
}
/**
 * The displayed changed-file list. A verified differing flagged file is hidden
 * from Git status, so it is added after the ordinary entries; the refusal still
 * blocks its deletion.
 */
function detailFiles(facts) {
    const files = facts.changed.map(wireFile);
    const listed = new Set(files.map((file) => file.path));
    for (const file of facts.flagged) {
        if (file.differs && !listed.has(file.path)) {
            files.push({ path: file.path, code: 'M', untracked: false });
            listed.add(file.path);
        }
    }
    return files;
}
/** Plan one candidate against its own identity read. */
function planCandidate(facts, identity, host, liveAgents) {
    return planWorktree(facts, {
        primary: identity.primary,
        ...(identity.base === undefined ? {} : { base: identity.base }),
    }, host.config, host.now(), liveAgents);
}
/** A stable comparison of the bounded status inventory. */
function statusKey(changed) {
    return changed
        .map((file) => `${file.path}\u0000${file.code}`)
        .sort()
        .join('\u0001');
}
/** A changed candidate refusal that still names the refreshed inventory. */
async function changedCandidateResponse(candidate, host, liveAgents = 0) {
    const row = planCandidate(candidate.facts, candidate.identity, host, liveAgents);
    return errorResponse(409, candidate.changedReason ?? 'The checkout changed during verification.', {
        detail: await detailOf(row, candidate.facts, candidate.identity.baseCommit),
    });
}
/** Whether the Host can review and confirm a force delete for this row. */
function rowConfirmable(row, facts, baseCommit, liveAgents) {
    if (facts === undefined ||
        row.permanent ||
        row.safe ||
        row.status === 'unknown-base' ||
        baseCommit === undefined ||
        liveAgents > 0) {
        return false;
    }
    return confirmationRefusal(row, facts, baseCommit) === undefined;
}
function listPayload(plan, facts, config, cached) {
    const worktrees = new Map(facts.worktrees.map((entry) => [entry.checkout.path, entry]));
    return {
        repo: {
            primary: plan.primary,
            base: plan.base ?? null,
            scope: config.autoRemove,
            sweepAt: config.sweepAt,
            staleDays: config.staleDays,
            minIdleMinutes: config.minIdleMinutes,
            liveAgents: plan.liveAgents,
        },
        worktrees: plan.worktrees.map((row) => wireRow(row, cached.get(row.path) ?? null, rowConfirmable(row, worktrees.get(row.path), facts.baseCommit, plan.liveAgents))),
    };
}
async function planWorkspace(host, workspace, expectedCommonDir) {
    const facts = await host.readRepository(workspace);
    if (expectedCommonDir !== undefined && facts.commonDir !== expectedCommonDir) {
        throw new Error('the workspace no longer resolves to its enrolled repository');
    }
    return {
        facts,
        plan: planRepository(facts, host.config, host.now(), await host.liveAgentCount(workspace)),
    };
}
/**
 * The sha256 of the exact head, its branch ref or detached state, the full
 * commits outside the base branch, the content of every changed file (a symlink
 * by its target bytes), and the index entries (mode, blob id, stage) for those
 * paths. A new path, new working content, an index-only change, another commit,
 * a changed head, or a detach/rebranch changes it.
 */
export async function worktreeFingerprint(facts, baseCommit) {
    const commits = await commitsOutsideBase(facts.checkout.path, baseCommit, facts.checkout.head);
    if (!commits.complete) {
        throw new Error('the commits outside the base branch are too many to review');
    }
    const paths = [...facts.changed].map((file) => file.path).sort();
    if (paths.some((path) => path.endsWith('/'))) {
        throw new Error('an opaque directory is part of the worktree');
    }
    // One shared byte budget charged by the bytes actually read; bounded
    // concurrency keeps thousands of tiny changes from exhausting file handles,
    // and a file growing after its stat still counts against the same limit. The
    // containment check inside digestInside refuses an intermediate link before
    // the external file is opened.
    const budget = new DigestBudget(FINGERPRINT_MAX_INPUT_BYTES);
    const files = await mapLimit(paths, 4, async (path) => {
        const file = facts.changed.find((entry) => entry.path === path);
        return {
            path,
            code: file.code,
            digest: await digestInside(facts.checkout.path, path, budget),
        };
    });
    const indexLines = await readIndexLines(facts.checkout.path, paths);
    const canonical = JSON.stringify({
        path: facts.checkout.path,
        head: facts.checkout.head,
        branch: facts.checkout.branch ?? null,
        detached: facts.checkout.detached,
        commits: commits.commits,
        files,
        indexLines,
    });
    return {
        fingerprint: createHash('sha256').update(canonical).digest('hex'),
        commits: commits.commits,
        commitsComplete: true,
    };
}
/** Why a confirmation cannot be issued for an unsafe row, or undefined when it can. */
export function confirmationRefusal(row, facts, baseCommit) {
    if (row.permanent)
        return row.reason;
    if (row.status === 'unknown-base' || baseCommit === undefined) {
        return 'ancestry against the base branch is unavailable, so the deletion cannot be reviewed';
    }
    if (!facts.statusComplete)
        return facts.statusIssue ?? 'the status read is incomplete';
    if (!facts.activityComplete)
        return facts.activityIssue ?? 'the activity read is incomplete';
    if (!facts.unmergedComplete) {
        return 'the commits outside the base branch could not be fully listed';
    }
    if (!facts.flaggedComplete)
        return facts.flaggedIssue ?? 'the flagged-file state is incomplete';
    if (facts.flagged.some((file) => file.differs)) {
        return 'a flagged file differs from the index and its content cannot be verified';
    }
    if (facts.submodulePopulated) {
        return 'the checkout contains a populated submodule whose files cannot be inventoried';
    }
    return undefined;
}
/** Why a live turn blocks removal independently of the displayed status. */
function liveTurnRefusal(liveAgents) {
    return liveAgents > 0
        ? 'An agent is running a turn in this workspace; removal is refused until the turn ends'
        : undefined;
}
/**
 * The synchronous live-set check every direct removal requires. A Host without
 * the callback cannot prove no turn started during the candidate reads, so it
 * refuses instead of reusing an older count.
 */
function currentLiveRefusal(host, workspace) {
    if (host.liveAgentCountNow === undefined) {
        return 'The Host cannot establish a current live-agent count, so removal is refused';
    }
    return liveTurnRefusal(host.liveAgentCountNow(workspace));
}
async function confirmationOf(row, facts, baseCommit) {
    const fingerprint = await worktreeFingerprint(facts, baseCommit);
    return {
        fingerprint: fingerprint.fingerprint,
        reason: row.reason,
        commits: facts.unmerged,
        commitsComplete: facts.merged === undefined ? false : facts.unmergedComplete,
        files: facts.changed.map(wireFile),
        filesComplete: facts.statusComplete,
    };
}
/** Build a confirmation, or the reason none can be issued (budget, boundary, base). */
async function confirmationAttempt(row, facts, baseCommit) {
    if (row.safe)
        return {};
    const refusal = confirmationRefusal(row, facts, baseCommit);
    if (refusal !== undefined)
        return { refusal };
    if (baseCommit === undefined) {
        return {
            refusal: 'ancestry against the base branch is unavailable, so the deletion cannot be reviewed',
        };
    }
    try {
        return { confirmation: await confirmationOf(row, facts, baseCommit) };
    }
    catch (error) {
        return { refusal: errorText(error) };
    }
}
async function detailOf(row, facts, baseCommit, size = null, liveRefusal) {
    const payload = {
        worktree: wireRow(row, size),
        commits: facts.unmerged,
        // Without ancestry no commit list is meaningful, so it is not "empty".
        commitsComplete: facts.merged === undefined ? false : facts.unmergedComplete,
        files: detailFiles(facts),
        filesComplete: facts.statusComplete,
    };
    // A live turn is a permanent refusal independent of the displayed status, so
    // a dirty, unmerged, detached, or manual row cannot be confirmed while it runs.
    if (liveRefusal !== undefined)
        return { ...payload, refusal: liveRefusal };
    if (row.safe)
        return payload;
    const attempt = await confirmationAttempt(row, facts, baseCommit);
    if (attempt.confirmation !== undefined) {
        return { ...payload, confirmation: attempt.confirmation };
    }
    return { ...payload, ...(attempt.refusal === undefined ? {} : { refusal: attempt.refusal }) };
}
function wireDiffFile(file) {
    return {
        path: file.path,
        code: file.code,
        untracked: file.untracked,
        additions: file.additions,
        deletions: file.deletions,
        binary: file.binary,
        diff: file.diff,
        truncated: file.truncated,
        ...(file.notReviewable === undefined ? {} : { notReviewable: file.notReviewable }),
    };
}
function queryTarget(request) {
    const params = new URL(request.url).searchParams;
    const session = params.get('session');
    const workspace = params.get('workspace');
    return {
        ...(session === null ? {} : { session }),
        ...(workspace === null ? {} : { workspace }),
    };
}
function bodyTarget(body) {
    const session = typeof body?.session === 'string' ? body.session : undefined;
    const workspace = typeof body?.workspace === 'string' ? body.workspace : undefined;
    return {
        ...(session === undefined ? {} : { session }),
        ...(workspace === undefined ? {} : { workspace }),
    };
}
async function bodyOf(request) {
    try {
        const parsed = await request.json();
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
            ? parsed
            : undefined;
    }
    catch {
        return undefined;
    }
}
async function workspaceFor(host, target) {
    if (target.workspace !== undefined) {
        const found = await host.views?.workspaceById(target.workspace);
        if (found === undefined) {
            return { response: errorResponse(400, 'That workspace is not known in this host.') };
        }
        return { workspace: found.workspace, commonDir: found.commonDir, commonId: found.commonId };
    }
    if (target.session === undefined || target.session === '') {
        return { response: errorResponse(400, 'A session id or workspace id is required.') };
    }
    const workspace = host.workspaceOf(target.session);
    if (workspace === undefined) {
        return { response: errorResponse(400, 'The session is not live in this host.') };
    }
    return { workspace };
}
/** Build the five Fetch routes over one Host wiring. */
export function createWorktreeRoutes(host) {
    return [
        {
            path: WORKTREES_ROUTE,
            methods: ['GET'],
            requestBody: 'buffered',
            async fetch(request) {
                const resolved = await workspaceFor(host, queryTarget(request));
                if ('response' in resolved)
                    return resolved.response;
                try {
                    const { plan, facts } = await planWorkspace(host, resolved.workspace, resolved.commonDir);
                    const cached = host.views?.cachedSizes(plan.worktrees.map((row) => row.path)) ?? new Map();
                    return jsonResponse(200, listPayload(plan, facts, host.config, cached));
                }
                catch (error) {
                    return errorResponse(500, errorText(error));
                }
            },
        },
        {
            path: WORKTREE_DETAIL_ROUTE,
            methods: ['GET'],
            requestBody: 'buffered',
            async fetch(request) {
                const resolved = await workspaceFor(host, queryTarget(request));
                if ('response' in resolved)
                    return resolved.response;
                const wanted = new URL(request.url).searchParams.get('path') ?? '';
                if (wanted === '')
                    return errorResponse(400, 'A worktree path is required.');
                try {
                    const { facts, plan } = await planWorkspace(host, resolved.workspace, resolved.commonDir);
                    const row = plan.worktrees.find((entry) => samePath(entry.path, wanted));
                    const worktree = row === undefined
                        ? undefined
                        : facts.worktrees.find((entry) => samePath(entry.checkout.path, row.path));
                    if (row === undefined || worktree === undefined) {
                        return errorResponse(400, 'That path is not a linked worktree in this workspace.');
                    }
                    const size = host.views?.cachedSizes([row.path]).get(row.path) ?? null;
                    return jsonResponse(200, await detailOf(row, worktree, facts.baseCommit, size, liveTurnRefusal(plan.liveAgents)));
                }
                catch (error) {
                    return errorResponse(500, errorText(error));
                }
            },
        },
        {
            path: WORKTREE_REPORTS_ROUTE,
            methods: ['GET'],
            requestBody: 'buffered',
            async fetch(request) {
                const resolved = await workspaceFor(host, queryTarget(request));
                if ('response' in resolved)
                    return resolved.response;
                try {
                    return jsonResponse(200, await host.reports(resolved.workspace, resolved.commonDir, resolved.commonId));
                }
                catch (error) {
                    return errorResponse(500, errorText(error));
                }
            },
        },
        {
            path: WORKTREE_SWEEP_ROUTE,
            methods: ['POST'],
            requestBody: 'buffered',
            async fetch(request) {
                const body = await bodyOf(request);
                const resolved = await workspaceFor(host, bodyTarget(body));
                if ('response' in resolved)
                    return resolved.response;
                try {
                    const outcome = await host.sweep(resolved.workspace, 'manual', resolved.commonDir, resolved.commonId);
                    if (outcome.status === 'already-running') {
                        return errorResponse(409, 'A sweep is already running for this workspace.');
                    }
                    return jsonResponse(200, {
                        report: outcome.report,
                        ...(outcome.reportError === undefined ? {} : { reportError: outcome.reportError }),
                    });
                }
                catch (error) {
                    return errorResponse(500, errorText(error));
                }
            },
        },
        {
            path: WORKTREE_REMOVE_ROUTE,
            methods: ['POST'],
            requestBody: 'buffered',
            async fetch(request) {
                const body = await bodyOf(request);
                const wanted = typeof body?.path === 'string' ? body.path : '';
                const confirm = body?.confirm === true;
                const fingerprint = typeof body?.fingerprint === 'string' ? body.fingerprint : '';
                if (wanted === '')
                    return errorResponse(400, 'A worktree path is required.');
                const resolved = await workspaceFor(host, bodyTarget(body));
                if ('response' in resolved)
                    return resolved.response;
                const workspace = resolved.workspace;
                try {
                    const { plan } = await planWorkspace(host, workspace, resolved.commonDir);
                    const planned = plan.worktrees.find((entry) => samePath(entry.path, wanted));
                    if (planned === undefined) {
                        return errorResponse(400, 'That path is not a linked worktree in this workspace.');
                    }
                    if (planned.permanent)
                        return errorResponse(409, planned.reason);
                    // A live turn is a permanent refusal independent of the displayed
                    // status, so evaluate the current synchronous count before the dirty,
                    // unmerged, detached, or manual classification below.
                    const initialLiveRefusal = currentLiveRefusal(host, workspace);
                    if (initialLiveRefusal !== undefined)
                        return errorResponse(409, initialLiveRefusal);
                    const liveAgents = await host.liveAgentCount(workspace);
                    const fresh = await host.readCandidate(workspace, planned.path, resolved.commonDir);
                    if (fresh === undefined) {
                        return errorResponse(409, 'That worktree is no longer registered.');
                    }
                    if (fresh.changedReason !== undefined) {
                        return changedCandidateResponse(fresh, host, liveAgents);
                    }
                    const row = planCandidate(fresh.facts, fresh.identity, host, liveAgents);
                    const worktree = fresh.facts;
                    if (row.permanent)
                        return errorResponse(409, row.reason);
                    if (row.safe) {
                        if (confirm) {
                            return errorResponse(409, 'The worktree changed after the confirmation; review the refreshed details.', {
                                detail: await detailOf(row, worktree, fresh.identity.baseCommit),
                            });
                        }
                        // No state read before this asynchronous lookup may authorize the
                        // removal: re-read the candidate, then take the synchronous live
                        // count without another await.
                        const current = await host.readCandidate(workspace, planned.path, resolved.commonDir);
                        if (current === undefined) {
                            return errorResponse(409, 'That worktree is no longer registered.');
                        }
                        if (current.changedReason !== undefined) {
                            return changedCandidateResponse(current, host, 0);
                        }
                        const currentAgents = host.liveAgentCountNow?.(workspace);
                        if (currentAgents === undefined) {
                            return errorResponse(409, 'The Host cannot establish a current live-agent count, so removal is refused');
                        }
                        const currentLiveRefusal = liveTurnRefusal(currentAgents);
                        if (currentLiveRefusal !== undefined)
                            return errorResponse(409, currentLiveRefusal);
                        const currentRow = planCandidate(current.facts, current.identity, host, currentAgents);
                        if (currentRow.permanent)
                            return errorResponse(409, currentRow.reason);
                        if (!currentRow.safe) {
                            const attempt = await confirmationAttempt(currentRow, current.facts, current.identity.baseCommit);
                            return errorResponse(409, attempt.refusal ??
                                'This worktree is not safely removable; a confirmation is required.', {
                                ...(attempt.confirmation === undefined
                                    ? {}
                                    : { confirmation: attempt.confirmation }),
                                detail: await detailOf(currentRow, current.facts, current.identity.baseCommit, null, currentLiveRefusal),
                            });
                        }
                        try {
                            await host.remove(current.identity.primary, currentRow.path, false);
                        }
                        catch (error) {
                            return errorResponse(409, errorText(error));
                        }
                        return jsonResponse(200, {
                            ok: true,
                            path: currentRow.path,
                            forced: false,
                        });
                    }
                    const firstAttempt = await confirmationAttempt(row, worktree, fresh.identity.baseCommit);
                    if (firstAttempt.refusal !== undefined) {
                        return errorResponse(409, firstAttempt.refusal, {
                            detail: await detailOf(row, worktree, fresh.identity.baseCommit),
                        });
                    }
                    const confirmation = firstAttempt.confirmation;
                    if (confirmation === undefined) {
                        return errorResponse(409, 'ancestry against the base branch is unavailable, so the deletion cannot be reviewed');
                    }
                    if (!confirm) {
                        return errorResponse(409, 'This worktree is not safely removable; a confirmation is required.', { confirmation });
                    }
                    if (fingerprint === '' || fingerprint !== confirmation.fingerprint) {
                        return errorResponse(409, 'The worktree changed after the confirmation; review the refreshed details.', { confirmation });
                    }
                    const latest = await host.readCandidate(workspace, planned.path, resolved.commonDir);
                    if (latest === undefined) {
                        return errorResponse(409, 'That worktree is no longer registered.');
                    }
                    if (latest.changedReason !== undefined) {
                        return changedCandidateResponse(latest, host);
                    }
                    const latestAgents = host.liveAgentCountNow?.(workspace);
                    if (latestAgents === undefined) {
                        return errorResponse(409, 'The Host cannot establish a current live-agent count, so removal is refused');
                    }
                    const latestLiveRefusal = liveTurnRefusal(latestAgents);
                    if (latestLiveRefusal !== undefined)
                        return errorResponse(409, latestLiveRefusal);
                    const latestRow = planCandidate(latest.facts, latest.identity, host, latestAgents);
                    const latestAttempt = await confirmationAttempt(latestRow, latest.facts, latest.identity.baseCommit);
                    if (latest.identity.base !== fresh.identity.base ||
                        latest.identity.baseCommit !== fresh.identity.baseCommit ||
                        latestAttempt.confirmation?.fingerprint !== confirmation.fingerprint) {
                        return errorResponse(409, 'The worktree changed after the confirmation; review the refreshed details.', {
                            ...(latestAttempt.confirmation === undefined
                                ? {}
                                : { confirmation: latestAttempt.confirmation }),
                            detail: await detailOf(latestRow, latest.facts, latest.identity.baseCommit, null, latestLiveRefusal),
                        });
                    }
                    const final = await host.readCandidate(workspace, planned.path, resolved.commonDir);
                    if (final === undefined) {
                        return errorResponse(409, 'That worktree is no longer registered.');
                    }
                    if (final.changedReason !== undefined) {
                        return changedCandidateResponse(final, host);
                    }
                    const finalAgents = host.liveAgentCountNow?.(workspace);
                    if (finalAgents === undefined) {
                        return errorResponse(409, 'The Host cannot establish a current live-agent count, so removal is refused');
                    }
                    const finalLiveRefusal = liveTurnRefusal(finalAgents);
                    if (finalLiveRefusal !== undefined)
                        return errorResponse(409, finalLiveRefusal);
                    const finalRow = planCandidate(final.facts, final.identity, host, finalAgents);
                    // The submitted fingerprint is bound to every input the owner saw:
                    // head, branch/detached state, commits, working contents, and index
                    // entries. Recomputing it on the final verified read catches a detach,
                    // a same-path edit, or a staged-blob change that the path/status
                    // comparison cannot see.
                    const finalAttempt = await confirmationAttempt(finalRow, final.facts, final.identity.baseCommit);
                    // Hashing is the last long read. Re-read the candidate after it so a
                    // same-path edit made during the hash is judged against the submitted
                    // fingerprint; the status-only check below then covers a new path.
                    const recheck = await host.readCandidate(workspace, planned.path, resolved.commonDir);
                    if (recheck === undefined) {
                        return errorResponse(409, 'That worktree is no longer registered.');
                    }
                    if (recheck.changedReason !== undefined) {
                        return changedCandidateResponse(recheck, host);
                    }
                    const recheckRow = planCandidate(recheck.facts, recheck.identity, host, 0);
                    const recheckAttempt = await confirmationAttempt(recheckRow, recheck.facts, recheck.identity.baseCommit);
                    if (recheckAttempt.confirmation === undefined ||
                        recheckAttempt.confirmation.fingerprint !== fingerprint ||
                        recheck.identity.base !== final.identity.base ||
                        recheck.identity.baseCommit !== final.identity.baseCommit) {
                        return errorResponse(409, 'The worktree changed after the confirmation; review the refreshed details.', {
                            ...(recheckAttempt.confirmation === undefined
                                ? {}
                                : { confirmation: recheckAttempt.confirmation }),
                            detail: await detailOf(planCandidate(recheck.facts, recheck.identity, host, 0), recheck.facts, recheck.identity.baseCommit),
                        });
                    }
                    // Hashing is the last long read. A bounded status recheck after it
                    // catches a file created while the fingerprint was computed; the
                    // final live-agent sample then happens after every await.
                    if (host.readStatus !== undefined) {
                        const afterHash = await host.readStatus(final.facts.checkout.path);
                        if (!afterHash.complete ||
                            statusKey(afterHash.changed) !== statusKey(recheck.facts.changed)) {
                            const refreshed = await host.readCandidate(workspace, planned.path, resolved.commonDir);
                            return errorResponse(409, 'The worktree changed after the confirmation; review the refreshed details.', {
                                ...(refreshed === undefined
                                    ? {}
                                    : {
                                        detail: await detailOf(planCandidate(refreshed.facts, refreshed.identity, host, 0), refreshed.facts, refreshed.identity.baseCommit),
                                    }),
                            });
                        }
                    }
                    // A same-path edit during the status read is invisible to status;
                    // re-read the contents once more and bind the removal to that result.
                    const afterStatusAttempt = await confirmationAttempt(recheckRow, recheck.facts, recheck.identity.baseCommit);
                    if (afterStatusAttempt.confirmation === undefined ||
                        afterStatusAttempt.confirmation.fingerprint !== fingerprint) {
                        return errorResponse(409, 'The worktree changed after the confirmation; review the refreshed details.', {
                            ...(afterStatusAttempt.confirmation === undefined
                                ? {}
                                : { confirmation: afterStatusAttempt.confirmation }),
                            detail: await detailOf(recheckRow, recheck.facts, recheck.identity.baseCommit),
                        });
                    }
                    const afterHashAgents = host.liveAgentCountNow?.(workspace);
                    if (afterHashAgents === undefined) {
                        return errorResponse(409, 'The Host cannot establish a current live-agent count, so removal is refused');
                    }
                    const afterHashRefusal = liveTurnRefusal(afterHashAgents);
                    if (afterHashRefusal !== undefined)
                        return errorResponse(409, afterHashRefusal);
                    if (final.identity.base !== fresh.identity.base ||
                        final.identity.baseCommit !== fresh.identity.baseCommit ||
                        finalAttempt.confirmation === undefined ||
                        finalAttempt.confirmation.fingerprint !== fingerprint) {
                        return errorResponse(409, 'The worktree changed after the confirmation; review the refreshed details.', {
                            ...(finalAttempt.confirmation === undefined
                                ? {}
                                : { confirmation: finalAttempt.confirmation }),
                            detail: await detailOf(finalRow, final.facts, final.identity.baseCommit, null, finalLiveRefusal),
                        });
                    }
                    await host.remove(fresh.identity.primary, row.path, true);
                    return jsonResponse(200, {
                        ok: true,
                        path: row.path,
                        forced: true,
                    });
                }
                catch (error) {
                    return errorResponse(409, errorText(error));
                }
            },
        },
        {
            path: WORKTREE_OVERVIEW_ROUTE,
            methods: ['GET'],
            requestBody: 'buffered',
            async fetch(request) {
                if (host.views === undefined) {
                    return errorResponse(501, 'The workspace overview is not available in this host.');
                }
                const target = queryTarget(request);
                let currentWorkspace;
                if (target.workspace !== undefined) {
                    const found = await host.views.workspaceById(target.workspace);
                    if (found === undefined) {
                        return errorResponse(400, 'That workspace is not known in this host.');
                    }
                    currentWorkspace = found.workspace;
                }
                else if (target.session !== undefined && target.session !== '') {
                    currentWorkspace = host.workspaceOf(target.session);
                    if (currentWorkspace === undefined) {
                        return errorResponse(400, 'The session is not live in this host.');
                    }
                }
                try {
                    return jsonResponse(200, await host.views.overview(currentWorkspace));
                }
                catch (error) {
                    return errorResponse(500, errorText(error));
                }
            },
        },
        {
            path: WORKTREE_SIZES_ROUTE,
            methods: ['POST'],
            requestBody: 'buffered',
            async fetch(request) {
                const body = await bodyOf(request);
                const resolved = await workspaceFor(host, bodyTarget(body));
                if ('response' in resolved)
                    return resolved.response;
                if (host.views === undefined) {
                    return errorResponse(501, 'Size measurement is not available in this host.');
                }
                try {
                    const measured = await host.views.measure(resolved.workspace, body?.rescan === true, resolved.commonDir);
                    const sizes = [...measured]
                        .map(([path, size]) => ({ path, size }))
                        .sort((left, right) => left.path.localeCompare(right.path));
                    return jsonResponse(200, { sizes });
                }
                catch (error) {
                    return errorResponse(500, errorText(error));
                }
            },
        },
        {
            path: WORKTREE_DIFF_ROUTE,
            methods: ['GET'],
            requestBody: 'buffered',
            async fetch(request) {
                const resolved = await workspaceFor(host, queryTarget(request));
                if ('response' in resolved)
                    return resolved.response;
                const wanted = new URL(request.url).searchParams.get('path') ?? '';
                if (wanted === '')
                    return errorResponse(400, 'A worktree path is required.');
                try {
                    const { facts, plan } = await planWorkspace(host, resolved.workspace, resolved.commonDir);
                    const row = plan.worktrees.find((entry) => samePath(entry.path, wanted));
                    const worktree = row === undefined
                        ? undefined
                        : facts.worktrees.find((entry) => samePath(entry.checkout.path, row.path));
                    if (row === undefined || worktree === undefined) {
                        return errorResponse(400, 'That path is not a linked worktree in this workspace.');
                    }
                    const liveRefusal = liveTurnRefusal(plan.liveAgents);
                    // The review and the confirmation must describe the same content.
                    // Fingerprint before and after rendering: a change during the read
                    // invalidates the pair, so the owner never sees old bytes under a new
                    // fingerprint.
                    const fingerprintable = liveRefusal === undefined && !row.safe;
                    const before = fingerprintable
                        ? await confirmationAttempt(row, worktree, facts.baseCommit)
                        : {};
                    const review = await readDiffReview(worktree, facts.baseCommit, host.git ?? {});
                    const after = fingerprintable
                        ? await confirmationAttempt(row, worktree, facts.baseCommit)
                        : {};
                    let confirmation;
                    let refusal = liveRefusal;
                    if (refusal === undefined && fingerprintable) {
                        if (before.refusal !== undefined) {
                            refusal = before.refusal;
                        }
                        else if (after.refusal !== undefined) {
                            refusal = after.refusal;
                        }
                        else if (before.confirmation !== undefined &&
                            after.confirmation !== undefined &&
                            before.confirmation.fingerprint === after.confirmation.fingerprint) {
                            confirmation = after.confirmation;
                        }
                        else {
                            refusal = 'the changes moved while the review was rendered; review again';
                        }
                    }
                    const size = host.views?.cachedSizes([row.path]).get(row.path) ?? null;
                    const payload = {
                        worktree: wireRow(row, size),
                        base: facts.base ?? null,
                        detached: row.detached,
                        commits: review.commits,
                        commitsComplete: review.commitsComplete,
                        commitFiles: review.commitFiles.map(wireDiffFile),
                        workingFiles: review.workingFiles.map(wireDiffFile),
                        truncated: review.truncated,
                        ...(review.truncatedReason === undefined
                            ? {}
                            : { truncatedReason: review.truncatedReason }),
                        ...(confirmation === undefined ? {} : { confirmation }),
                        ...(refusal === undefined ? {} : { refusal }),
                    };
                    return jsonResponse(200, payload);
                }
                catch (error) {
                    return errorResponse(500, errorText(error));
                }
            },
        },
    ];
}
