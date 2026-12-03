import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const setupDir = fileURLToPath(new URL('../../setup/', import.meta.url))

describe('telegram package exports', () => {
  it('resolves every public subpath through the vendored package name', () => {
    const require = createRequire(join(setupDir, 'package.json'))
    for (const [subpath, expected] of [
      ['@dsh-studio/plugin-telegram', 'lib/index.js'],
      ['@dsh-studio/plugin-telegram/cordis.patch.yml', 'cordis.patch.yml'],
      ['@dsh-studio/plugin-telegram/cordis.fragment.yml', 'cordis.fragment.yml'],
      ['@dsh-studio/plugin-telegram/locale/en.json', 'locale/en.json'],
      ['@dsh-studio/plugin-telegram/icon', 'icon.svg'],
    ] as const) {
      const resolved = require.resolve(subpath).replaceAll('\\', '/')
      expect(resolved).toContain(expected)
    }
  })
})
