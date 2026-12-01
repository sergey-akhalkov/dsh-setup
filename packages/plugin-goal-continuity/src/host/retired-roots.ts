import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * The verified checkout root each settled worker held. One file per child, so two
 * simultaneous exits never overwrite each other, and the record survives a
 * plugin reload.
 */
const DIR = join('.dsh', 'workflows', 'retired-lane-roots')

function entryPath(workspace: string, child: string): string {
  const digest = createHash('sha256').update(child).digest('hex').slice(0, 32)
  return join(workspace, DIR, `${digest}.json`)
}

/** The root a settled child held, from the durable store. */
export async function retiredRootOf(workspace: string, child: string): Promise<string | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(entryPath(workspace, child), 'utf8'))
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const { root, child: stored } = parsed as { root?: unknown; child?: unknown }
    return stored === child && typeof root === 'string' && root !== '' ? root : undefined
  } catch {
    return undefined
  }
}

/** Record that a child settled in a checkout. */
export async function rememberRetiredRoot(
  workspace: string,
  child: string,
  root: string,
): Promise<void> {
  try {
    const path = entryPath(workspace, child)
    await mkdir(join(workspace, DIR), { recursive: true })
    await writeFile(path, `${JSON.stringify({ child, root })}\n`, 'utf8')
  } catch {
    // A failed write only weakens the reload guard; the session keeps running.
  }
}

/** A resumed child holds its root again: its settled entry is stale. */
export async function forgetRetiredRoot(workspace: string, child: string): Promise<void> {
  await rm(entryPath(workspace, child), { force: true }).catch(() => undefined)
}
