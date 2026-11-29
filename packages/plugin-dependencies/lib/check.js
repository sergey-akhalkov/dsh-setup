/**
 * One read-only update check: evaluate every inventory row by its own shape
 * inside the request budget. A failed source makes the row it decides
 * `could-not-check`; a state decided by a local fact stands and its unavailable
 * upstream information is reported separately.
 */
import { resolvePresence } from './presence.js';
import { compareCommits, githubReleases, newestTagCommit, nodeReleases, npmReleases, pypiReleases, RowBudget, releaseLink, sourceLink, } from './sources.js';
import { compareVersions, normalizeRange, parseVersion, rangePosition, satisfiesRange, } from './version.js';
function sameMajorWindow(pinned) {
    return {
        floor: { operator: '>=', version: pinned },
        ceiling: {
            operator: '<',
            version: { major: pinned.major + 1, minor: 0, patch: 0, prerelease: [] },
        },
    };
}
function newestFrom(releases) {
    let found;
    for (const release of releases) {
        const version = parseVersion(release.version);
        if (version === undefined)
            continue;
        if (found === undefined || compareVersions(version, found.version) > 0)
            found = { release, version };
    }
    return found;
}
function newestAdmissible(releases, range, includePrerelease) {
    if (range === undefined)
        return undefined;
    let found;
    for (const release of releases) {
        const version = parseVersion(release.version);
        if (version === undefined || !satisfiesRange(version, range, includePrerelease))
            continue;
        if (found === undefined || compareVersions(version, found.version) > 0)
            found = { release, version };
    }
    return found;
}
async function releasesFor(row, budget) {
    if (row.source.kind === 'npm')
        return npmReleases(budget, row.source.package);
    if (row.source.kind === 'pypi')
        return pypiReleases(budget, row.source.package);
    if (row.source.kind === 'github')
        return githubReleases(budget, row.source.repository);
    return nodeReleases(budget);
}
function failureRow(row, error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
        id: row.id,
        state: 'could-not-check',
        current: row.pinned,
        target: null,
        detail: `Could not check ${row.name}: ${message}. Retry when the source is reachable.`,
        releaseAvailable: false,
        releaseUrl: sourceLink(row) ?? null,
        presence: null,
    };
}
function presenceOf(row, environment) {
    if (row.presence === undefined)
        return null;
    try {
        return resolvePresence(row.presence.command, row.presence.locations, environment);
    }
    catch {
        return { state: 'could-not-check' };
    }
}
async function evaluateRelease(row, budget, presence) {
    if (row.pinned === null) {
        return {
            id: row.id,
            state: 'unpinned',
            current: null,
            target: null,
            detail: 'Nothing is pinned, so there is no target to compare; record a version first.',
            releaseAvailable: true,
            releaseUrl: sourceLink(row) ?? null,
            presence,
        };
    }
    const pinned = parseVersion(row.pinned);
    if (pinned === undefined)
        throw new Error(`pinned value ${row.pinned} is not a version`);
    const range = row.range === undefined || row.range === null
        ? sameMajorWindow(pinned)
        : normalizeRange(row.range);
    if (range === undefined)
        throw new Error(`declared range ${row.range ?? ''} is unsupported`);
    const rowBudget = new RowBudget(budget, 1);
    const releases = await releasesFor(row, rowBudget);
    const newest = newestFrom(releases);
    const admissible = newestAdmissible(releases, range, row.includePrerelease ?? false);
    const base = {
        id: row.id,
        current: row.pinned,
        releaseAvailable: true,
        releaseUrl: newest === undefined ? (sourceLink(row) ?? null) : releaseLink(row, newest.release),
        presence,
    };
    if (admissible !== undefined && compareVersions(admissible.version, pinned) > 0) {
        const outside = newest !== undefined && compareVersions(newest.version, admissible.version) > 0
            ? ` ${newest.release.version} is newer but outside the declared range and needs a decision.`
            : '';
        return {
            ...base,
            state: 'update',
            target: admissible.release.version,
            detail: `Update ${row.pinned} to ${admissible.release.version}.${outside}`,
        };
    }
    if (newest !== undefined && compareVersions(newest.version, pinned) > 0) {
        return {
            ...base,
            state: 'decision',
            target: newest.release.version,
            detail: `${newest.release.version} is newer and outside the declared range; widening or staying pinned is a decision.`,
        };
    }
    return {
        ...base,
        state: 'current',
        target: null,
        detail: newest === undefined
            ? 'No published release was found; the pinned value stays current.'
            : `The newest published release ${newest.release.version} is not newer than the pinned value.`,
    };
}
async function evaluateRange(row, budget, runtimes, presence) {
    const running = row.runtime === 'node' ? runtimes.node : runtimes.dsh;
    const range = row.range;
    if (running === undefined || range === undefined || range === null) {
        return {
            id: row.id,
            state: 'could-not-check',
            current: running ?? null,
            target: null,
            detail: `The running ${row.runtime ?? 'runtime'} version could not be read.`,
            releaseAvailable: false,
            releaseUrl: null,
            presence,
        };
    }
    const position = rangePosition(running, range, row.includePrerelease ?? false);
    if (position === 'invalid') {
        return {
            id: row.id,
            state: 'could-not-check',
            current: running,
            target: null,
            detail: 'The declared range or the running version is not a version this evaluator accepts.',
            releaseAvailable: false,
            releaseUrl: null,
            presence,
        };
    }
    let releaseAvailable = false;
    let releaseUrl = sourceLink(row) ?? null;
    let information = '';
    try {
        const releases = await releasesFor(row, new RowBudget(budget, 1));
        releaseAvailable = true;
        const normalized = normalizeRange(range);
        const inside = newestAdmissible(releases, normalized, row.includePrerelease ?? false);
        const newest = newestFrom(releases);
        if (inside !== undefined) {
            information =
                position === 'inside'
                    ? ` The newest release inside the window is ${inside.release.version} (information only).`
                    : ` The newest release inside the window is ${inside.release.version}.`;
            releaseUrl = releaseLink(row, inside.release);
            if (newest !== undefined && compareVersions(newest.version, inside.version) > 0) {
                information += ` ${newest.release.version} is outside the window.`;
            }
        }
        else if (newest !== undefined) {
            information = ` The newest release ${newest.release.version} is outside the window.`;
            releaseUrl = releaseLink(row, newest.release);
        }
    }
    catch {
        information = ' The release source is unavailable.';
    }
    if (position === 'inside') {
        return {
            id: row.id,
            state: 'current',
            current: running,
            target: null,
            detail: `Running ${running} is inside ${range}.${information}`,
            releaseAvailable,
            releaseUrl,
            presence,
        };
    }
    return {
        id: row.id,
        state: 'needs-attention',
        current: running,
        target: null,
        detail: `Running ${running} is outside ${range}; install a supported runtime.${information}`,
        releaseAvailable,
        releaseUrl,
        presence,
    };
}
async function evaluateFork(row, budget, presence) {
    if (row.pinned === null)
        throw new Error('a fork row needs a pin');
    const pinned = parseVersion(row.pinned);
    if (pinned === undefined)
        throw new Error(`fork pin ${row.pinned} is not a version`);
    const upstream = row.fork?.upstream;
    if (upstream === undefined)
        throw new Error('fork metadata is missing');
    const releases = await npmReleases(new RowBudget(budget, 1), upstream);
    const newest = newestFrom(releases);
    const base = {
        id: row.id,
        current: row.pinned,
        releaseAvailable: true,
        releaseUrl: newest === undefined ? (sourceLink(row) ?? null) : releaseLink(row, newest.release),
        presence,
    };
    if (newest !== undefined && compareVersions(newest.version, pinned) > 0) {
        return {
            ...base,
            state: 'update',
            target: newest.release.version,
            detail: `Rebase onto upstream ${newest.release.version}.`,
        };
    }
    return {
        ...base,
        state: 'current',
        target: null,
        detail: newest === undefined
            ? 'The upstream package has no published version; the fork stays at its declared version.'
            : compareVersions(newest.version, pinned) < 0
                ? `Upstream ${newest.release.version} is older; the fork is ahead.`
                : `Upstream ${newest.release.version} equals the fork version.`,
    };
}
async function evaluateCommit(row, budget, presence) {
    if (row.pinned === null)
        throw new Error('a commit row needs a pin');
    const repository = row.source.kind === 'github' ? row.source.repository : undefined;
    if (repository === undefined)
        throw new Error('a commit row needs a GitHub source');
    const rowBudget = new RowBudget(budget, 4);
    const releases = await githubReleases(rowBudget, repository);
    const newest = newestFrom(releases);
    if (newest === undefined)
        throw new Error('the repository publishes no release');
    const tagCommit = await newestTagCommit(rowBudget, repository, releases);
    const status = await compareCommits(rowBudget, repository, row.pinned, tagCommit.commit);
    const base = {
        id: row.id,
        current: row.pinned,
        releaseAvailable: true,
        releaseUrl: newest.release.link,
        tag: tagCommit.tag,
        presence,
    };
    if (status === 'ahead') {
        return {
            ...base,
            state: 'update',
            target: tagCommit.commit,
            detail: `Release ${tagCommit.tag} is a strict descendant of the pin; update to ${tagCommit.commit}.`,
        };
    }
    if (status === 'diverged') {
        return {
            ...base,
            state: 'decision',
            target: tagCommit.tag,
            detail: `The pin and release ${tagCommit.tag} have diverged; merging or rebasing is a decision.`,
        };
    }
    return {
        ...base,
        state: 'current',
        target: null,
        detail: status === 'identical'
            ? `The pin is release ${tagCommit.tag}.`
            : `The pin is a descendant of release ${tagCommit.tag}; the branch head alone is never an update.`,
    };
}
async function evaluatePresence(row, environment) {
    const spec = row.presence;
    if (spec === undefined)
        throw new Error('a presence row needs declared locations');
    const result = resolvePresence(spec.command, spec.locations, environment);
    if (result.state === 'installed') {
        return {
            id: row.id,
            state: 'installed',
            current: null,
            target: null,
            detail: `Installed at ${result.path ?? spec.command}.`,
            releaseAvailable: true,
            releaseUrl: sourceLink(row) ?? null,
            presence: null,
        };
    }
    if (result.state === 'could-not-check') {
        return {
            id: row.id,
            state: 'could-not-check',
            current: null,
            target: null,
            detail: 'A declared location could not be read, so absence is not proven. Retry the check.',
            releaseAvailable: false,
            releaseUrl: sourceLink(row) ?? null,
            presence: null,
        };
    }
    return {
        id: row.id,
        state: 'not-installed',
        current: null,
        target: null,
        detail: `Not found at any declared location; install ${spec.command} and retry.`,
        releaseAvailable: true,
        releaseUrl: sourceLink(row) ?? null,
        presence: null,
    };
}
async function evaluateRow(row, options) {
    const presence = row.shape === 'presence' ? null : presenceOf(row, options.presence);
    let evaluated;
    try {
        if (row.shape === 'presence')
            evaluated = await evaluatePresence(row, options.presence);
        else if (row.shape === 'range')
            evaluated = await evaluateRange(row, options.budget, options.runtimes, presence);
        else if (row.shape === 'fork')
            evaluated = await evaluateFork(row, options.budget, presence);
        else if (row.shape === 'commit')
            evaluated = await evaluateCommit(row, options.budget, presence);
        else
            evaluated = await evaluateRelease(row, options.budget, presence);
    }
    catch (error) {
        evaluated = failureRow(row, error);
        if (presence !== null)
            evaluated = { ...evaluated, presence };
    }
    return evaluated;
}
/** Race one source-decided row against the shared deadline; unresolved means could not check. */
function deadlineRow(row, promise, remaining) {
    if (remaining <= 0)
        return Promise.resolve(failureRow(row, new Error('the check deadline passed')));
    let timer;
    const deadline = new Promise((resolve) => {
        timer = setTimeout(() => {
            resolve(failureRow(row, new Error('the check deadline passed')));
        }, remaining);
    });
    return Promise.race([promise, deadline]).finally(() => {
        if (timer !== undefined)
            clearTimeout(timer);
    });
}
/**
 * Run one complete check. Every row resolves to exactly one state; the
 * operation itself only throws when the inventory is unreadable.
 */
export async function runCheck(options) {
    const now = options.now ?? (() => new Date());
    const rows = await Promise.all(options.inventory.rows.map(async (row) => {
        const evaluation = evaluateRow(row, options);
        if (row.shape === 'release' || row.shape === 'fork' || row.shape === 'commit') {
            return deadlineRow(row, evaluation, options.budget.remaining());
        }
        return evaluation;
    }));
    const sourceRows = rows.filter((row) => {
        const inventoryRow = options.inventory.rows.find((candidate) => candidate.id === row.id);
        return inventoryRow?.shape !== 'presence';
    });
    const degraded = sourceRows.length > 0 && sourceRows.every((row) => row.releaseAvailable === false);
    return { checkedAt: now().toISOString(), rows, degraded };
}
