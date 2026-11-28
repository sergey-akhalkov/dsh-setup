import { satisfies } from 'semver'
import { describe, expect, it } from 'vitest'
import {
  compareVersions,
  formatVersion,
  normalizeBound,
  normalizeRange,
  parseVersion,
  rangePosition,
  satisfiesRange,
  validHttpsUrl,
  validVersionText,
} from '../src/host/version.ts'

function at(text: string) {
  const version = parseVersion(text)
  if (version === undefined) throw new Error(`fixture version ${text} is invalid`)
  return version
}

describe('version parsing', () => {
  it('accepts x.y.z with an optional prerelease and refuses anything else', () => {
    for (const text of ['1.2.3', '0.2.2-rc.2', '5.3.2-beta.1']) {
      expect(validVersionText(text)).toBe(true)
      expect(formatVersion(at(text))).toBe(text)
    }
    for (const text of [
      '1.2',
      'v1.2.3',
      '1.2.3+build',
      '1.2.3-',
      '01.2.3',
      '1.2.3.4',
      ' latest ',
    ]) {
      expect(validVersionText(text)).toBe(false)
    }
  })

  it('orders prereleases by semver precedence', () => {
    const ordered = [
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0',
      '1.0.1',
      '1.1.0',
      '2.0.0',
    ]
    for (let index = 1; index < ordered.length; index += 1) {
      expect(
        compareVersions(at(ordered[index] ?? ''), at(ordered[index - 1] ?? '')),
      ).toBeGreaterThan(0)
    }
    expect(compareVersions(at('1.0.0'), at('1.0.0'))).toBe(0)
  })
})

describe('range normalization', () => {
  it('fills a major-only bound and a major.minor bound', () => {
    expect(formatVersion(normalizeBound('<25')?.version ?? at('0.0.0'))).toBe('25.0.0')
    expect(formatVersion(normalizeBound('>=24.18')?.version ?? at('0.0.0'))).toBe('24.18.0')
  })

  it('normalizes tilde and caret windows', () => {
    const tilde = normalizeRange('~3.18.5')
    expect(
      tilde &&
        `${tilde.floor.operator}${formatVersion(tilde.floor.version)} ${tilde.ceiling.operator}${formatVersion(tilde.ceiling.version)}`,
    ).toBe('>=3.18.5 <3.19.0')
    const caret = normalizeRange('^3.18.5')
    expect(
      caret &&
        `${caret.floor.operator}${formatVersion(caret.floor.version)} ${caret.ceiling.operator}${formatVersion(caret.ceiling.version)}`,
    ).toBe('>=3.18.5 <4.0.0')
  })

  it('normalizes the two-bound comparator form the documents use', () => {
    const engine = normalizeRange('>=0.2.2-rc.2 <0.3.0')
    expect(engine && formatVersion(engine.floor.version)).toBe('0.2.2-rc.2')
    expect(engine && formatVersion(engine.ceiling.version)).toBe('0.3.0')
    expect(normalizeRange('>=24.18 <25')).toBeDefined()
  })

  it('excludes the exact upper boundary', () => {
    expect(rangePosition('25.0.0', '>=24.18.0 <25')).toBe('at-or-above')
    expect(rangePosition('25.0.0-rc.1', '>=24.18.0 <25')).toBe('outside')
    expect(rangePosition('25.0.0-rc.1', '>=24.18.0 <25', true)).toBe('inside')
    expect(rangePosition('24.18.0', '>=24.18.0 <25')).toBe('inside')
  })

  it('refuses every other syntax', () => {
    for (const text of [
      '*',
      '1.x',
      '>=1.0.0 || >=2.0.0',
      '<=2.0.0',
      '>1.0.0 <2.0.0',
      '1.0.0 - 2.0.0',
      '~1.2',
      '^1',
      '=1.2.3',
    ]) {
      expect(normalizeRange(text)).toBeUndefined()
    }
  })
})

describe('prerelease gate', () => {
  const matrix: ReadonlyArray<{ version: string; range: string; includePrerelease?: boolean }> = [
    { version: '25.0.0-rc.1', range: '>=24.18.0 <25' },
    { version: '3.19.0-rc.1', range: '>=3.18.5 <3.19.0' },
    { version: '0.2.2-rc.5', range: '>=0.2.2-rc.2 <0.3.0' },
    { version: '0.3.0-rc.1', range: '>=0.2.2-rc.2 <0.3.0' },
    { version: '0.3.0-rc.1', range: '>=0.2.2-rc.2 <0.3.0', includePrerelease: true },
  ]

  it('agrees with node-semver over the boundary matrix', () => {
    for (const entry of matrix) {
      const range = normalizeRange(entry.range)
      if (range === undefined) throw new Error(`fixture range ${entry.range} is invalid`)
      const local = satisfiesRange(at(entry.version), range, entry.includePrerelease)
      const oracle = satisfies(entry.version, entry.range, {
        includePrerelease: entry.includePrerelease === true,
      })
      expect(local, `${entry.version} against ${entry.range}`).toBe(oracle)
    }
  })

  it('rejects a prerelease of a ceiling unless the include mode admits it', () => {
    const range = normalizeRange('>=24.18.0 <25')
    if (range === undefined) throw new Error('fixture range is invalid')
    expect(satisfiesRange(at('25.0.0-rc.1'), range)).toBe(false)
    expect(satisfiesRange(at('25.0.0-rc.1'), range, true)).toBe(true)
  })
})

describe('display validation', () => {
  it('accepts only https links without credentials', () => {
    expect(validHttpsUrl('https://github.com/sergey-akhalkov/dsh-setup')).toBe(true)
    for (const text of [
      'http://example.com',
      'javascript:alert(1)',
      'https://user:pass@example.com',
      'not a url',
      'ftp://example.com',
    ]) {
      expect(validHttpsUrl(text)).toBe(false)
    }
  })
})
