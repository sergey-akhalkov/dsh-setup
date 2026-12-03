/**
 * The one read-only Host route: `GET /api/plugins/dsh-studio-dependencies/list`.
 * The first plain read starts the once-per-run check and shares it; later plain
 * reads return the completed snapshot. `?refresh=1` starts exactly one new
 * check and returns its result. A failed check keeps the previous snapshot.
 */
import { runCheck } from './check.js';
import { INVENTORY } from './inventory.generated.js';
import { systemPresenceEnvironment } from './presence.js';
import { CheckBudget, sourceLink } from './sources.js';
import { validHttpsUrl, validTagText, validVersionText } from './version.js';
/** The route the Client registration starts and the page reads. */
export const DEPENDENCIES_ROUTE = '/api/plugins/dsh-studio-dependencies/list';
function fallbackRow(row) {
    return {
        id: row.id,
        state: 'could-not-check',
        current: row.pinned,
        target: null,
        latest: null,
        detail: 'The check did not complete; retry when its source is reachable.',
        releaseAvailable: false,
        releaseUrl: sourceLink(row) ?? null,
        presence: null,
    };
}
function safeLink(candidate, row) {
    if (candidate !== null && candidate !== undefined && validHttpsUrl(candidate))
        return candidate;
    return sourceLink(row) ?? null;
}
/**
 * The checked latest value inside the wire contract. An upstream value that is
 * too long or the wrong shape for the row becomes unavailable at the row rather
 * than rejecting the whole snapshot at the Client decoder.
 */
function safeLatest(candidate, shape) {
    if (candidate === null || candidate.length > 100)
        return null;
    if (shape === 'presence')
        return null;
    if (shape === 'commit')
        return validTagText(candidate) ? candidate : null;
    return validVersionText(candidate) ? candidate : null;
}
function wireRows(inventory, outcome) {
    const results = new Map((outcome?.rows ?? []).map((row) => [row.id, row]));
    return inventory.rows.map((row) => {
        const result = results.get(row.id) ?? fallbackRow(row);
        return {
            ...result,
            latest: safeLatest(result.latest, row.shape),
            releaseUrl: safeLink(result.releaseUrl, row),
            name: row.name,
            group: row.group,
            shape: row.shape,
            range: row.range ?? null,
            owner: row.owner,
            update: row.update,
            risk: row.risk,
        };
    });
}
/** Merge the bundled row detail into an evaluated outcome for the page and the acceptance test. */
export function buildWireRows(inventory, outcome) {
    return wireRows(inventory, outcome);
}
/**
 * Build the route and its once-per-run state.
 * @param options - injected inventory, fetcher, clock, and budget knobs.
 * @returns the route and its read/refresh operations.
 */
export function createDependenciesRoute(options = {}) {
    const inventory = options.inventory ?? INVENTORY;
    const now = options.now ?? (() => Date.now());
    const fetcher = options.fetcher ?? ((url, init) => fetch(url, init));
    const presence = options.presence ?? systemPresenceEnvironment();
    const evaluate = options.evaluate ?? runCheck;
    let latest;
    let successful;
    let inflight;
    let hasAttempt = false;
    let lastAttemptAt = null;
    let lastAttemptFailed = false;
    const runtimes = (dsh) => {
        const running = dsh !== undefined && validVersionText(dsh)
            ? dsh
            : options.runtimeVersion !== undefined
                ? options.runtimeVersion
                : undefined;
        return {
            ...(running === undefined ? {} : { dsh: running }),
            node: options.nodeVersion ?? process.versions.node,
        };
    };
    const start = (dsh) => {
        if (inflight !== undefined)
            return inflight;
        lastAttemptAt = new Date(now()).toISOString();
        const budget = new CheckBudget({
            fetcher,
            ...(options.inFlight === undefined ? {} : { inFlight: options.inFlight }),
            ...(options.perRequestMs === undefined ? {} : { perRequestMs: options.perRequestMs }),
            ...(options.totalMs === undefined ? {} : { totalMs: options.totalMs }),
            now,
        });
        const attempt = evaluate({
            inventory,
            budget,
            runtimes: runtimes(dsh),
            presence,
            now: () => new Date(now()),
        })
            .then((outcome) => {
            hasAttempt = true;
            latest = outcome;
            lastAttemptFailed = !outcome.complete;
            if (outcome.complete)
                successful = outcome;
            return outcome;
        })
            .catch((error) => {
            hasAttempt = true;
            lastAttemptFailed = true;
            throw error;
        })
            .finally(() => {
            inflight = undefined;
        });
        inflight = attempt;
        return attempt;
    };
    const payload = () => ({
        checkedAt: latest?.checkedAt ?? null,
        lastAttemptAt,
        lastAttemptFailed,
        degraded: latest?.degraded ?? true,
        rows: wireRows(inventory, latest),
        previous: successful !== undefined && successful !== latest
            ? { checkedAt: successful.checkedAt, rows: wireRows(inventory, successful) }
            : null,
    });
    const read = async (params = {}) => {
        // A failed first attempt is still the completed attempt: plain reads share
        // its payload, and only an explicit refresh retries it.
        if (hasAttempt && inflight === undefined)
            return payload();
        try {
            await (inflight ?? start(params.dsh));
        }
        catch {
            // The previous snapshot, when one exists, is the answer; a first failure
            // reports every row as could not check.
        }
        return payload();
    };
    // One evaluation per explicit refresh; a refresh arriving while another check
    // runs waits its turn instead of sharing that check's result.
    let refreshQueue = Promise.resolve();
    const refresh = (params = {}) => {
        const run = refreshQueue.then(async () => {
            if (inflight !== undefined) {
                try {
                    await inflight;
                }
                catch {
                    // This refresh still starts its own check.
                }
            }
            try {
                await start(params.dsh);
            }
            catch {
                // Keep the previous snapshot; the payload states the attempt failed.
            }
            return payload();
        });
        refreshQueue = run.then(() => undefined, () => undefined);
        return run;
    };
    const route = {
        path: DEPENDENCIES_ROUTE,
        methods: ['GET'],
        requestBody: 'buffered',
        async fetch(request) {
            if (request.method !== 'GET') {
                return Response.json({ error: 'Only GET is supported.' }, { status: 405 });
            }
            const url = new URL(request.url);
            const dsh = url.searchParams.get('dsh') ?? undefined;
            const params = dsh === undefined ? {} : { dsh };
            const result = url.searchParams.get('refresh') === '1' ? await refresh(params) : await read(params);
            return Response.json(result);
        },
    };
    return { route, read, refresh };
}
