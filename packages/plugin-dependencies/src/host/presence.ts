/**
 * Presence lookup over declared installation locations. Absence needs
 * evidence: only `ENOENT`/`ENOTDIR` confirms a location absent, any other stat
 * error makes the lookup indeterminate, and a confirmed executable at any later
 * location wins over an earlier denial. No process is spawned.
 */

import { statSync } from 'node:fs'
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
  /** Throws the filesystem error on absence or denial. */
  readonly stat: (path: string) => { isFile(): boolean }
}

/** The real machine environment. */
export function systemPresenceEnvironment(): PresenceEnvironment {
  return {
    platform: process.platform,
    env: process.env,
    home: homedir(),
    stat: (path) => statSync(path),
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

/** Executable file names for one command, including PATHEXT variants on Windows. */
function executableNames(command: string, environment: PresenceEnvironment): string[] {
  if (!isWindows(environment.platform)) return [command]
  const extensions = (environment.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter((extension) => extension !== '')
    .map((extension) => extension.toLowerCase())
  const lower = command.toLowerCase()
  if (extensions.some((extension) => lower.endsWith(extension))) return [command]
  return ['', ...extensions].map((extension) => `${command}${extension}`)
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
  const configured = environment.env.UV_TOOL_BIN
  if (configured !== undefined && configured !== '') return configured
  if (isWindows(environment.platform)) {
    const appData = environment.env.APPDATA
    return appData === undefined || appData === ''
      ? joinPath(environment.platform, environment.home, 'uv', 'bin')
      : joinPath(environment.platform, appData, 'uv', 'bin')
  }
  return joinPath(environment.platform, environment.home, '.local', 'bin')
}

function uvToolRoot(environment: PresenceEnvironment): string {
  const configured = environment.env.UV_TOOL_DIR
  if (configured !== undefined && configured !== '') return configured
  if (isWindows(environment.platform)) {
    const localAppData = environment.env.LOCALAPPDATA
    return localAppData === undefined || localAppData === ''
      ? joinPath(environment.platform, environment.home, 'uv', 'tools')
      : joinPath(environment.platform, localAppData, 'uv', 'tools')
  }
  return joinPath(environment.platform, environment.home, '.local', 'share', 'uv', 'tools')
}

/** Candidate executable paths for one declared location, in precedence order. */
export function candidatesFor(
  command: string,
  location: PresenceLocationKind,
  environment: PresenceEnvironment,
): string[] {
  const names = executableNames(command, environment)
  if (location === 'path') {
    return pathDirectories(environment).flatMap((directory) =>
      names.map((name) => joinPath(environment.platform, directory, name)),
    )
  }
  if (location === 'home-bin') {
    const bin = joinPath(environment.platform, environment.home, '.local', 'bin')
    return names.map((name) => joinPath(environment.platform, bin, name))
  }
  if (location === 'uv-tool-bin') {
    const bin = uvToolBin(environment)
    return names.map((name) => joinPath(environment.platform, bin, name))
  }
  const root = uvToolRoot(environment)
  const venvNames = isWindows(environment.platform)
    ? names.flatMap((name) => [
        joinPath(environment.platform, root, command, 'Scripts', name),
        joinPath(environment.platform, root, command, 'bin', name),
      ])
    : [joinPath(environment.platform, root, command, 'bin', command)]
  return venvNames
}

/**
 * Resolve one command against every declared location.
 * @param command - plain executable name.
 * @param locations - declared locations, each expanded to candidates.
 * @param environment - injected platform, environment, home, and guarded stat.
 * @returns the installed path, a confirmed absence, or could not check.
 */
export function resolvePresence(
  command: string,
  locations: readonly PresenceLocationKind[],
  environment: PresenceEnvironment,
): PresenceResult {
  let denied = false
  for (const location of locations) {
    for (const candidate of candidatesFor(command, location, environment)) {
      try {
        if (environment.stat(candidate).isFile()) return { state: 'installed', path: candidate }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'ENOTDIR') continue
        denied = true
      }
    }
  }
  return denied ? { state: 'could-not-check' } : { state: 'not-installed' }
}
