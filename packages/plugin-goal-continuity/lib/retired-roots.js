import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
/**
 * The verified checkout root each settled worker held. It survives a plugin
 * reload, so a cold resume cannot reopen a root another live writer now holds.
 */
const STORE = join('.dsh', 'workflows', 'retired-lane-roots.json');
function storePath(workspace) {
    return join(workspace, STORE);
}
async function readStore(workspace) {
    try {
        const parsed = JSON.parse(await readFile(storePath(workspace), 'utf8'));
        if (typeof parsed !== 'object' || parsed === null)
            return {};
        const roots = {};
        for (const [child, root] of Object.entries(parsed)) {
            if (typeof root === 'string' && root !== '')
                roots[child] = root;
        }
        return roots;
    }
    catch {
        return {};
    }
}
async function writeStore(workspace, roots) {
    const path = storePath(workspace);
    try {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, `${JSON.stringify(roots, null, 2)}\n`, 'utf8');
        return true;
    }
    catch {
        return false;
    }
}
/** The root a settled child held, from the durable store. */
export function retiredRootOf(workspace, child) {
    return readStore(workspace).then((roots) => roots[child]);
}
/** Record that a child settled in a checkout. */
export async function rememberRetiredRoot(workspace, child, root) {
    const roots = await readStore(workspace);
    if (roots[child] === root)
        return;
    await writeStore(workspace, { ...roots, [child]: root });
}
/** A resumed child holds its root again: its settled entry is stale. */
export async function forgetRetiredRoot(workspace, child) {
    const roots = await readStore(workspace);
    if (roots[child] === undefined)
        return;
    const { [child]: _removed, ...rest } = roots;
    await writeStore(workspace, rest);
}
