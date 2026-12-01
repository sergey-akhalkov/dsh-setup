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

/** What the durable store knows about one settled child. */
export type RetiredRootLookup =
  | { readonly status: 'root'; readonly root: string }
  | { readonly status: 'missing' }
  | { readonly status: 'unreadable' }

/** The root a settled child held, from the durable store. */
export async function retiredRootOf(workspace: string, child: string): Promise<RetiredRootLookup> {
  let text: string
  try {
    text = await readFile(entryPath(workspace, child), 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { status: 'missing' }
      : { status: 'unreadable' }
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return { status: 'unreadable' }
    const { root, child: stored } = parsed as { root?: unknown; child?: unknown }
    if (stored !== child || typeof root !== 'string' || root === '') {
      return { status: 'unreadable' }
    }
    return { status: 'root', root }
  } catch {
    return { status: 'unreadable' }
  }
}

/** Record that a child settled in a checkout; false means the record is missing. */
export async function rememberRetiredRoot(
  workspace: string,
  child: string,
  root: string,
): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const path = entryPath(workspace, child)
      await mkdir(join(workspace, DIR), { recursive: true })
      await writeFile(path, `${JSON.stringify({ child, root })}\n`, 'utf8')
      return true
    } catch {
      // Retry a transient write failure; the reservation stays until it lands.
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }
  return false
}
/** A resumed child holds its root again: its settled entry is stale. */
export async function forgetRetiredRoot(workspace: string, child: string): Promise<void> {
  await rm(entryPath(workspace, child), { force: true }).catch(() => undefined)
}
