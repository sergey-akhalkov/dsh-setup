import type { Inventory, InventoryRow, PresenceLocationKind } from '../../src/host/inventory.ts'
import type { PresenceEnvironment } from '../../src/host/presence.ts'
import type { Fetcher } from '../../src/host/sources.ts'

/** Build a complete row from the fields a test cares about. */
export function row(
  overrides: Partial<InventoryRow> & Pick<InventoryRow, 'id' | 'shape'>,
): InventoryRow {
  return {
    name: overrides.id,
    group:
      overrides.shape === 'range'
        ? 'engine'
        : overrides.shape === 'presence'
          ? 'runtime'
          : 'bundled',
    pinned: null,
    source: { kind: 'npm', package: overrides.id },
    owner: { document: `docs/${overrides.id}.md` },
    update: { class: 'edit', command: `Edit ${overrides.id} to {target}`, followUp: [] },
    risk: 'fixture risk',
    ...overrides,
  } as InventoryRow
}

/** Wrap rows in the smallest valid inventory document. */
export function inventory(rows: readonly InventoryRow[]): Inventory {
  return {
    version: 1,
    prerequisiteCoverage: [],
    exclusions: { build: [], host: [] },
    rows,
  }
}

/** One recorded request. */
export interface Call {
  readonly url: string
  readonly init: RequestInit
}

/** A response map keyed by exact URL; a value may be a Response or a plain body. */
export type Responses = Readonly<
  Record<string, Response | unknown | (() => Response | Promise<Response>)>
>

/** A fetcher that serves the map, records every URL, and fails unknown URLs. */
export function fakeFetch(responses: Responses): { fetcher: Fetcher; calls: Call[] } {
  const calls: Call[] = []
  const fetcher: Fetcher = async (url, init) => {
    calls.push({ url, init })
    if (init.redirect !== 'manual') {
      throw new Error(`fetch ${url} did not use redirect: 'manual'`)
    }
    const entry = responses[url]
    if (entry === undefined) throw new Error(`unexpected fetch: ${url}`)
    if (typeof entry === 'function') return (entry as () => Response | Promise<Response>)()
    if (entry instanceof Response) return entry
    return Response.json(entry)
  }
  return { fetcher, calls }
}

/** A fetcher that fails every request with a network error. */
export function failingFetch(): { fetcher: Fetcher; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    fetcher: async (url, init) => {
      calls.push({ url, init })
      if (init.redirect !== 'manual') {
        throw new Error(`fetch ${url} did not use redirect: 'manual'`)
      }
      throw new Error('network unavailable')
    },
  }
}

/** A presence environment over a set of files and denied paths. */
export function presenceEnvironment(options: {
  files?: readonly string[]
  denied?: readonly string[]
  env?: Record<string, string | undefined>
  platform?: NodeJS.Platform
  home?: string
}): PresenceEnvironment {
  const files = new Set(options.files ?? [])
  const denied = new Set(options.denied ?? [])
  return {
    platform: options.platform ?? 'win32',
    env: { PATH: 'bin', PATHEXT: '.EXE;.CMD', ...options.env },
    home: options.home ?? 'home',
    async stat(path) {
      if (denied.has(path)) {
        const error = new Error('access denied') as NodeJS.ErrnoException
        error.code = 'EACCES'
        throw error
      }
      if (!files.has(path)) {
        const error = new Error('missing') as NodeJS.ErrnoException
        error.code = 'ENOENT'
        throw error
      }
      return { isFile: () => true }
    },
  }
}

/** A location list for a presence row. */
export function locations(...kinds: PresenceLocationKind[]): PresenceLocationKind[] {
  return kinds
}
