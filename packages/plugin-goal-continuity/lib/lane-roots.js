import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
/**
 * The worktree-root reservation both installed lane guards share. It is a
 * workspace file so a workflows-only installation (no goal-continuity) and a
 * full installation see the same record; the format is duplicated in
 * `plugin-workflows` on purpose, because the two plugins never import each
 * other at runtime.
 *
 * shortcut: the read-modify-write is serialized per process only; a second
 * process racing the same root is not fenced, upgrade to a lockfile when two
 * hosts share one workspace.
 */
export const LANE_ROOTS_PATH = '.dsh/lane-roots.json';
const STALE_MS = 24 * 60 * 60 * 1000;
const queues = new Map();
function serialize(workspace, action) {
    const previous = queues.get(workspace) ?? Promise.resolve();
    const next = previous.then(action, action);
    queues.set(workspace, next.catch(() => undefined));
    return next;
}
async function readFileReservations(workspace) {
    let raw;
    try {
        raw = JSON.parse(await readFile(join(workspace, LANE_ROOTS_PATH), 'utf8'));
    }
    catch {
        return [];
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
        return [];
    const reservations = raw.reservations;
    if (!Array.isArray(reservations))
        return [];
    const now = Date.now();
    const valid = [];
    for (const entry of reservations) {
        if (typeof entry !== 'object' || entry === null)
            continue;
        const record = entry;
        if (typeof record.root !== 'string' || record.root === '')
            continue;
        if (typeof record.callId !== 'string' || record.callId === '')
            continue;
        if (typeof record.laneKey !== 'string' || typeof record.session !== 'string')
            continue;
        if (record.status !== 'pending' && record.status !== 'live')
            continue;
        const at = typeof record.at === 'number' ? record.at : 0;
        if (now - at > STALE_MS)
            continue;
        valid.push({
            root: record.root,
            callId: record.callId,
            laneKey: record.laneKey,
            session: record.session,
            status: record.status,
            ...(typeof record.child === 'string' ? { child: record.child } : {}),
            at,
        });
    }
    return valid;
}
async function writeReservations(workspace, reservations) {
    const path = join(workspace, LANE_ROOTS_PATH);
    const value = { version: 1, reservations };
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${String(process.pid)}.${String(Date.now())}.tmp`;
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await rename(temporary, path);
}
/**
 * Reserve one canonical root for one start call. The same call may reserve
 * again; a different pending or live call on that root is denied.
 */
export async function reserveLaneRoot(workspace, input) {
    return serialize(workspace, async () => {
        const reservations = await readFileReservations(workspace);
        const existing = reservations.find((entry) => entry.root === input.root && entry.callId !== input.callId);
        if (existing !== undefined) {
            return {
                ok: false,
                reason: `the worktree root is already reserved by lane "${existing.laneKey}" (${existing.status}); the first valid write start keeps the root`,
            };
        }
        const next = [
            ...reservations.filter((entry) => entry.callId !== input.callId),
            { ...input, status: 'pending', at: Date.now() },
        ];
        await writeReservations(workspace, next);
        return { ok: true };
    });
}
/** Bind the reserved root to the live child handle once the start is observed. */
export async function markLaneRootLive(workspace, callId, child) {
    await serialize(workspace, async () => {
        const reservations = await readFileReservations(workspace);
        const found = reservations.find((entry) => entry.callId === callId);
        if (found === undefined)
            return;
        await writeReservations(workspace, reservations.map((entry) => entry.callId === callId ? { ...entry, status: 'live', child } : entry));
    });
}
/** Release one call's reservation on failure or exit. */
export async function releaseLaneRoot(workspace, callId) {
    await serialize(workspace, async () => {
        const reservations = await readFileReservations(workspace);
        const next = reservations.filter((entry) => entry.callId !== callId);
        if (next.length !== reservations.length)
            await writeReservations(workspace, next);
    });
}
/** Release the reservation a live child held when it exits. */
export async function releaseLaneRootByChild(workspace, child) {
    await serialize(workspace, async () => {
        const reservations = await readFileReservations(workspace);
        const next = reservations.filter((entry) => entry.child !== child);
        if (next.length !== reservations.length)
            await writeReservations(workspace, next);
    });
}
