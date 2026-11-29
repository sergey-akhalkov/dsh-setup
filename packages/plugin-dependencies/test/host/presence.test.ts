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
  it('finds the command at a later location after an earlier denial', () => {
    const environment = presenceEnvironment({
      home: HOME,
      denied: ['bin\\tool'],
      files: [`${HOME}\\.local\\bin\\tool.exe`],
    })
    const result = resolvePresence('tool', locations('path', 'home-bin'), environment)
    expect(result.state).toBe('installed')
    expect(result.path).toBe(`${HOME}\\.local\\bin\\tool.exe`)
  })

  it('reports could not check when nothing resolves and one location is denied', () => {
    const environment = presenceEnvironment({
      home: HOME,
      denied: [`${HOME}\\.local\\bin\\tool`],
    })
    expect(resolvePresence('tool', locations('path', 'home-bin'), environment).state).toBe(
      'could-not-check',
    )
  })

  it('reports not installed only when every location is confirmed absent', () => {
    const environment = presenceEnvironment({ home: HOME })
    expect(resolvePresence('tool', locations('path', 'home-bin'), environment).state).toBe(
      'not-installed',
    )
  })

  it('treats ENOTDIR as absence, not denial', () => {
    const environment: PresenceEnvironment = {
      platform: 'win32',
      env: { PATH: 'bin', PATHEXT: '.EXE' },
      home: HOME,
      stat() {
        const error = new Error('not a directory') as NodeJS.ErrnoException
        error.code = 'ENOTDIR'
        throw error
      },
    }
    expect(resolvePresence('tool', locations('path'), environment).state).toBe('not-installed')
  })

  it('sees a command that appears on the next check', () => {
    const environment = presenceEnvironment({ home: HOME })
    expect(resolvePresence('tool', locations('path'), environment).state).toBe('not-installed')
    const appeared = presenceEnvironment({ home: HOME, files: ['bin\\tool.exe'] })
    expect(resolvePresence('tool', locations('path'), appeared).state).toBe('installed')
  })

  it('resolves the uv tool bin and venv directories', () => {
    const root = 'uv-tools'
    const bin = 'uv-bin'
    const environment = withEnv({ UV_TOOL_DIR: root, UV_TOOL_BIN: bin })
    expect(candidatesFor('hindsight-embed', 'uv-tool-venv', environment)).toContain(
      `${root}\\hindsight-embed\\Scripts\\hindsight-embed.exe`,
    )
    expect(candidatesFor('hindsight-embed', 'uv-tool-bin', environment)).toContain(
      `${bin}\\hindsight-embed.exe`,
    )
    const found = presenceEnvironment({
      home: HOME,
      env: { UV_TOOL_DIR: root, UV_TOOL_BIN: bin },
      files: [`${root}\\hindsight-embed\\Scripts\\hindsight-embed.exe`],
    })
    expect(
      resolvePresence('hindsight-embed', locations('uv-tool-bin', 'uv-tool-venv'), found).state,
    ).toBe('installed')
  })

  it('adds PATHEXT variants on Windows and not elsewhere', () => {
    const windows = withEnv({ PATH: 'bin', PATHEXT: '.EXE;.CMD' })
    expect(candidatesFor('tool', 'path', windows)).toEqual([
      'bin\\tool',
      'bin\\tool.exe',
      'bin\\tool.cmd',
    ])
    const linux = presenceEnvironment({
      platform: 'linux',
      home: '/home/fixture',
      env: { PATH: '/usr/bin' },
    })
    expect(candidatesFor('tool', 'path', linux)).toEqual(['/usr/bin/tool'])
  })
})
