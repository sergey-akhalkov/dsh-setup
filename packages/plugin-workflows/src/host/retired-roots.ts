import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/**
 * The verified checkout root each settled worker held. It survives a plugin
 * reload, so a cold resume cannot reopen a root another live writer now holds.
 */
const STORE = join('.dsh', 'workflows', 'retired-lane-roots.json')

type Roots = Readonly<Record<string, string>>

function storePath(workspace: string): string {
  return join(workspace, STORE)
}

async function readStore(workspace: string): Promise<Roots> {
  try {
    const parsed: unknown = JSON.parse(await readFile(storePath(workspace), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return {}
    const roots: Record<string, string> = {}
    for (const [child, root] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof root === 'string' && root !== '') roots[child] = root
    }
    return roots
  } catch {
    return {}
  }
}

async function writeStore(workspace: string, roots: Roots): Promise<boolean> {
  const path = storePath(workspace)
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `${JSON.stringify(roots, null, 2)}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

/** The root a settled child held, from the durable store. */
export function retiredRootOf(workspace: string, child: string): Promise<string | undefined> {
  return readStore(workspace).then((roots) => roots[child])
}

/** Record that a child settled in a checkout. */
export async function rememberRetiredRoot(
  workspace: string,
  child: string,
  root: string,
): Promise<void> {
  const roots = await readStore(workspace)
  if (roots[child] === root) return
  await writeStore(workspace, { ...roots, [child]: root })
}

/** A resumed child holds its root again: its settled entry is stale. */
export async function forgetRetiredRoot(workspace: string, child: string): Promise<void> {
  const roots = await readStore(workspace)
  if (roots[child] === undefined) return
  const { [child]: _removed, ...rest } = roots
  await writeStore(workspace, rest)
}
