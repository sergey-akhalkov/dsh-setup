import { describe, expect, it } from 'vitest'
import {
  candidatesFor,
  type PresenceEnvironment,
  resolvePresence,
} from '../../src/host/presence.ts'
import { locations, presenceEnvironment } from './fixture.ts'

const HOME = 'home'

function withEnv(overrides: Record<string, string | undefined>): PresenceEnvironment {
  return presenceEnvironment({ home: HOME, env: overrides })
}

describe('presence lookup', () => {
  it('finds the command at a later location after an earlier denial', async () => {
    const environment = presenceEnvironment({
      home: HOME,
      denied: ['bin\\tool.exe'],
      files: [`${HOME}\\.local\\bin\\tool.exe`],
    })
    const result = await resolvePresence('tool', locations('path', 'home-bin'), environment)
    expect(result.state).toBe('installed')
    expect(result.path).toBe(`${HOME}\\.local\\bin\\tool.exe`)
  })

  it('reports could not check when nothing resolves and one location is denied', async () => {
    const environment = presenceEnvironment({
      home: HOME,
      denied: [`${HOME}\\.local\\bin\\tool.exe`],
    })
    expect((await resolvePresence('tool', locations('path', 'home-bin'), environment)).state).toBe(
      'could-not-check',
    )
  })

  it('reports not installed only when every location is confirmed absent', async () => {
    const environment = presenceEnvironment({ home: HOME })
    expect((await resolvePresence('tool', locations('path', 'home-bin'), environment)).state).toBe(
      'not-installed',
    )
  })

  it('treats ENOTDIR as absence, not denial', async () => {
    const environment: PresenceEnvironment = {
      platform: 'win32',
      env: { PATH: 'bin', PATHEXT: '.EXE' },
      home: HOME,
      async stat() {
        const error = new Error('not a directory') as NodeJS.ErrnoException
        error.code = 'ENOTDIR'
        throw error
      },
    }
    expect((await resolvePresence('tool', locations('path'), environment)).state).toBe(
      'not-installed',
    )
  })

  it('sees a command that appears on the next check', async () => {
    const environment = presenceEnvironment({ home: HOME })
    expect((await resolvePresence('tool', locations('path'), environment)).state).toBe(
      'not-installed',
    )
    const appeared = presenceEnvironment({ home: HOME, files: ['bin\\tool.exe'] })
    expect((await resolvePresence('tool', locations('path'), appeared)).state).toBe('installed')
  })

  it('resolves the uv tool bin and venv directories', async () => {
    const root = 'uv-tools'
    const bin = 'uv-bin'
    const environment = withEnv({ UV_TOOL_DIR: root, UV_TOOL_BIN_DIR: bin })
    expect(candidatesFor('hindsight-embed', 'uv-tool-venv', environment)).toContain(
      `${root}\\hindsight-embed\\Scripts\\hindsight-embed.exe`,
    )
    expect(candidatesFor('hindsight-embed', 'uv-tool-bin', environment)).toContain(
      `${bin}\\hindsight-embed.exe`,
    )
    const found = presenceEnvironment({
      home: HOME,
      env: { UV_TOOL_DIR: root, UV_TOOL_BIN_DIR: bin },
      files: [`${root}\\hindsight-embed\\Scripts\\hindsight-embed.exe`],
    })
    expect(
      (await resolvePresence('hindsight-embed', locations('uv-tool-bin', 'uv-tool-venv'), found))
        .state,
    ).toBe('installed')
  })

  it('uses the installer explicit names under the roaming AppData uv tool root', () => {
    const environment = withEnv({ APPDATA: 'roaming', LOCALAPPDATA: 'local' })
    expect(candidatesFor('hindsight-embed', 'uv-tool-venv', environment)).toEqual([
      'roaming\\uv\\tools\\hindsight-embed\\Scripts\\hindsight-embed.exe',
      'roaming\\uv\\tools\\hindsight-embed\\bin\\hindsight-embed',
    ])
    expect(candidatesFor('hindsight-embed', 'uv-tool-bin', environment)).toEqual([
      'home\\.local\\bin\\hindsight-embed.exe',
      'home\\.local\\bin\\hindsight-embed',
    ])
  })

  it('does not let a restricted PATHEXT hide an installer executable', async () => {
    const environment = withEnv({ PATH: 'bin', PATHEXT: '.CMD' })
    expect(candidatesFor('hindsight-embed', 'home-bin', environment)).toEqual([
      'home\\.local\\bin\\hindsight-embed.exe',
    ])
    expect(candidatesFor('hindsight-embed', 'uv-tool-bin', environment)).toContain(
      'home\\.local\\bin\\hindsight-embed.exe',
    )
    const found = presenceEnvironment({
      home: HOME,
      env: { PATH: 'bin', PATHEXT: '.CMD' },
      files: [`${HOME}\\.local\\bin\\hindsight-embed.exe`],
    })
    expect((await resolvePresence('hindsight-embed', locations('home-bin'), found)).state).toBe(
      'installed',
    )
    const pathOnly = presenceEnvironment({
      home: HOME,
      env: { PATH: 'bin', PATHEXT: '.CMD' },
      files: ['bin\\hindsight-embed.exe'],
    })
    expect((await resolvePresence('hindsight-embed', locations('path'), pathOnly)).state).toBe(
      'not-installed',
    )
  })

  it('uses XDG_BIN_HOME before the user-bin fallback for the uv tool bin', async () => {
    const environment = presenceEnvironment({
      home: HOME,
      env: { PATH: '', XDG_BIN_HOME: 'xdg-bin' },
      files: ['xdg-bin\\hindsight-embed.exe'],
    })
    expect(
      (await resolvePresence('hindsight-embed', locations('uv-tool-bin'), environment)).state,
    ).toBe('installed')
  })

  it('derives the uv bin directory from XDG_DATA_HOME', () => {
    const environment = withEnv({ PATH: '', XDG_DATA_HOME: 'data-home' })
    expect(candidatesFor('uv', 'uv-tool-bin', environment)).toEqual([
      'data-home\\..\\bin\\uv.exe',
      'data-home\\..\\bin\\uv',
    ])
  })

  it('finds a uv venv executable with PATH and home-bin empty', async () => {
    const environment = presenceEnvironment({
      home: HOME,
      env: { PATH: '', APPDATA: 'roaming' },
      files: ['roaming\\uv\\tools\\hindsight-embed\\Scripts\\hindsight-embed.exe'],
    })
    expect(
      (
        await resolvePresence(
          'hindsight-embed',
          locations('uv-tool-venv', 'uv-tool-bin', 'home-bin', 'path'),
          environment,
        )
      ).state,
    ).toBe('installed')
  })

  it('accepts only executable PATHEXT candidates on Windows PATH', async () => {
    const environment = withEnv({ PATH: 'bin', PATHEXT: '.EXE;.CMD' })
    expect(candidatesFor('tool', 'path', environment)).toEqual(['bin\\tool.exe', 'bin\\tool.cmd'])
    const extensionless = presenceEnvironment({ home: HOME, files: ['bin\\tool'] })
    expect((await resolvePresence('tool', locations('path'), extensionless)).state).toBe(
      'not-installed',
    )
    const linux = presenceEnvironment({
      platform: 'linux',
      home: '/home/fixture',
      env: { PATH: '/usr/bin' },
    })
    expect(candidatesFor('tool', 'path', linux)).toEqual(['/usr/bin/tool'])
  })
})
