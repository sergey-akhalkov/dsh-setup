/**
 * Presence lookup over declared installation locations. Absence needs
 * evidence: only `ENOENT`/`ENOTDIR` confirms a location absent, any other stat
 * error makes the lookup indeterminate, and a confirmed executable at any later
 * location wins over an earlier denial. No process is spawned.
 */

import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import type { PresenceLocationKind } from './inventory.js'

/** One presence outcome. */
export interface PresenceResult {
  readonly state: 'installed' | 'not-installed' | 'could-not-check'
  /** The resolved executable path when installed. */
  readonly path?: string
}

/** The environment and guarded stat the lookup consults. */
export interface PresenceEnvironment {
  readonly platform: NodeJS.Platform
  readonly env: Readonly<Record<string, string | undefined>>
  readonly home: string
  /** Resolves a file stat, or rejects with the filesystem error. */
  readonly stat: (path: string) => Promise<{ isFile(): boolean }>
}

/** The real machine environment. */
export function systemPresenceEnvironment(): PresenceEnvironment {
  return {
    platform: process.platform,
    env: process.env,
    home: homedir(),
    // Async stat runs the guarded lookup off the Host event loop; the check
    // deadline bounds a lookup that never answers.
    stat: (path) => stat(path),
  }
}

function isWindows(platform: NodeJS.Platform): boolean {
  return platform === 'win32'
}

function separator(platform: NodeJS.Platform): string {
  return isWindows(platform) ? '\\' : '/'
}

function joinPath(platform: NodeJS.Platform, ...parts: readonly string[]): string {
  const sep = separator(platform)
  return parts.filter((part) => part !== '').join(sep)
}

/**
 * Executable names for a Windows PATH lookup. PATH is the only location that
 * honours PATHEXT; the installer's own directories are probed by their explicit
 * file name below, so a restricted PATHEXT cannot hide hindsight-embed.exe.
 */
function pathNames(command: string, environment: PresenceEnvironment): string[] {
  if (!isWindows(environment.platform)) return [command]
  const extensions = (environment.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter((extension) => extension !== '')
    .map((extension) => extension.toLowerCase())
  const lower = command.toLowerCase()
  if (extensions.some((extension) => lower.endsWith(extension))) return [command]
  return extensions.map((extension) => `${command}${extension}`)
}

/**
 * The installer's explicit Windows file names for its own directories:
 * `~/.local/bin` and the uv tool bin hold an `.exe`, while the uv venv also
 * carries an extensionless script under `bin`. On other platforms the bare
 * command is the executable name everywhere.
 */
function installerNames(command: string, withBare: boolean): string[] {
  if (command.toLowerCase().endsWith('.exe')) return [command]
  return withBare ? [`${command}.exe`, command] : [`${command}.exe`]
}

function pathDirectories(environment: PresenceEnvironment): string[] {
  const value = environment.env.PATH ?? ''
  const delimiter = isWindows(environment.platform) ? ';' : ':'
  return value
    .split(delimiter)
    .map((directory) => directory.trim())
    .filter((directory) => directory !== '')
}

function uvToolBin(environment: PresenceEnvironment): string {
  const configured = environment.env.UV_TOOL_BIN_DIR
  if (configured !== undefined && configured !== '') return configured
  const xdgBin = environment.env.XDG_BIN_HOME
  if (xdgBin !== undefined && xdgBin !== '') return xdgBin
  const xdgData = environment.env.XDG_DATA_HOME
  if (xdgData !== undefined && xdgData !== '') {
    return joinPath(environment.platform, xdgData, '..', 'bin')
  }
  // uv's default executable directory is the user bin on every platform.
  return joinPath(environment.platform, environment.home, '.local', 'bin')
}

function uvToolRoot(environment: PresenceEnvironment): string {
  const configured = environment.env.UV_TOOL_DIR
  if (configured !== undefined && configured !== '') return configured
  if (isWindows(environment.platform)) {
    const appData = environment.env.APPDATA
    return appData === undefined || appData === ''
      ? joinPath(environment.platform, environment.home, 'uv', 'tools')
      : joinPath(environment.platform, appData, 'uv', 'tools')
  }
  return joinPath(environment.platform, environment.home, '.local', 'share', 'uv', 'tools')
}

/** Candidate executable paths for one declared location, in precedence order. */
export function candidatesFor(
  command: string,
  location: PresenceLocationKind,
  environment: PresenceEnvironment,
): string[] {
  if (location === 'path') {
    return pathDirectories(environment).flatMap((directory) =>
      pathNames(command, environment).map((name) =>
        joinPath(environment.platform, directory, name),
      ),
    )
  }
  if (location === 'home-bin') {
    const bin = joinPath(environment.platform, environment.home, '.local', 'bin')
    const names = isWindows(environment.platform) ? installerNames(command, false) : [command]
    return names.map((name) => joinPath(environment.platform, bin, name))
  }
  if (location === 'uv-tool-bin') {
    const bin = uvToolBin(environment)
    const names = isWindows(environment.platform) ? installerNames(command, true) : [command]
    return names.map((name) => joinPath(environment.platform, bin, name))
  }
  const root = uvToolRoot(environment)
  if (!isWindows(environment.platform)) {
    return [joinPath(environment.platform, root, command, 'bin', command)]
  }
  // The installer probes an executable under Scripts and an extensionless
  // script under bin; keep those explicit candidates scoped to this location.
  return [
    ...installerNames(command, false).map((name) =>
      joinPath(environment.platform, root, command, 'Scripts', name),
    ),
    joinPath(environment.platform, root, command, 'bin', command),
  ]
}

/**
 * Resolve one command against every declared location.
 * @param command - plain executable name.
 * @param locations - declared locations, each expanded to candidates.
 * @param environment - injected platform, environment, home, and guarded stat.
 * @returns the installed path, a confirmed absence, or could not check.
 */
export async function resolvePresence(
  command: string,
  locations: readonly PresenceLocationKind[],
  environment: PresenceEnvironment,
  deadline?: () => number,
): Promise<PresenceResult> {
  let denied = false
  for (const location of locations) {
    for (const candidate of candidatesFor(command, location, environment)) {
      if (deadline !== undefined && deadline() <= 0) return { state: 'could-not-check' }
      try {
        if ((await environment.stat(candidate)).isFile())
          return { state: 'installed', path: candidate }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ENOTDIR') continue
        denied = true
      }
    }
  }
  if (deadline !== undefined && deadline() <= 0) return { state: 'could-not-check' }
  return denied ? { state: 'could-not-check' } : { state: 'not-installed' }
}
