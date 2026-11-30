import { describe, expect, it } from 'vitest'
import { decodeSnapshot } from '../../src/client/wire.ts'

const COMMIT = 'a'.repeat(40)

function validRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'library',
    name: 'Library',
    group: 'bundled',
    shape: 'release',
    state: 'update',
    current: '1.0.0',
    target: '1.1.0',
    latest: '1.1.0',
    detail: 'Update.',
    releaseAvailable: true,
    releaseUrl: 'https://example.test/release',
    presence: null,
    range: null,
    owner: { document: 'docs/library.md', field: 'version' },
    update: { class: 'edit', command: 'Edit to {target}', followUp: ['Then run the check.'] },
    risk: 'A risk.',
    ...overrides,
  }
}

function payload(rows: unknown[] = [validRow()]) {
  return {
    checkedAt: '2026-11-28T00:00:00.000Z',
    lastAttemptAt: '2026-11-28T00:00:00.000Z',
    lastAttemptFailed: false,
    degraded: false,
    rows,
  }
}

describe('list payload decoder', () => {
  it('accepts a well-formed payload', () => {
    const decoded = decodeSnapshot(payload())
    expect(decoded?.rows).toHaveLength(1)
    expect(decoded?.rows[0]?.id).toBe('library')
  })

  it('accepts slash- and plus-containing latest tags on commit rows', () => {
    for (const tag of ['release/november', 'v1.0.0+build.1']) {
      const decoded = decodeSnapshot(
        payload([
          validRow({
            shape: 'commit',
            state: 'decision',
            current: COMMIT,
            target: null,
            latest: tag,
          }),
        ]),
      )
      expect(decoded?.rows[0]?.latest).toBe(tag)
      expect(decoded?.rows[0]?.target).toBeNull()
    }
  })

  it('accepts a commit row whose latest value is a release tag', () => {
    const decoded = decodeSnapshot(
      payload([
        validRow({
          shape: 'commit',
          state: 'decision',
          current: COMMIT,
          target: null,
          latest: 'v2.0.0',
          tag: 'v2.0.0',
        }),
      ]),
    )
    expect(decoded?.rows[0]?.latest).toBe('v2.0.0')
  })

  it('rejects an unknown state or shape', () => {
    expect(decodeSnapshot(payload([validRow({ state: 'fine' })]))).toBeUndefined()
    expect(decodeSnapshot(payload([validRow({ shape: 'remote' })]))).toBeUndefined()
  })

  it('rejects a non-https release link', () => {
    expect(
      decodeSnapshot(payload([validRow({ releaseUrl: 'http://example.test' })])),
    ).toBeUndefined()
    expect(
      decodeSnapshot(payload([validRow({ releaseUrl: 'javascript:alert(1)' })])),
    ).toBeUndefined()
  })

  it('rejects a malformed version for the row shape', () => {
    expect(decodeSnapshot(payload([validRow({ current: 'latest' })]))).toBeUndefined()
    expect(decodeSnapshot(payload([validRow({ target: 'v1.1.0' })]))).toBeUndefined()
  })

  it('decodes the checked latest value separately from the target', () => {
    const decoded = decodeSnapshot(payload([validRow({ latest: '2.0.0' })]))
    expect(decoded?.rows[0]?.latest).toBe('2.0.0')
    expect(decoded?.rows[0]?.target).toBe('1.1.0')
    expect(decodeSnapshot(payload([validRow({ latest: null })]))?.rows[0]?.latest).toBeNull()
    // An older Host omits the field entirely; the page still renders its rows.
    expect(
      decodeSnapshot(payload([{ ...validRow(), latest: undefined }]))?.rows[0]?.latest,
    ).toBeNull()
    expect(decodeSnapshot(payload([validRow({ latest: 'latest' })]))).toBeUndefined()
  })

  it('accepts a release tag as the checked latest on a commit row', () => {
    const decoded = decodeSnapshot(
      payload([
        validRow({
          shape: 'commit',
          state: 'current',
          current: COMMIT,
          target: null,
          latest: 'v1.17.0',
        }),
      ]),
    )
    expect(decoded?.rows[0]?.latest).toBe('v1.17.0')
    expect(
      decodeSnapshot(payload([validRow({ shape: 'presence', current: null, latest: '1.0.0' })])),
    ).toBeUndefined()
  })

  it('rejects a malformed owner, update, or presence fact', () => {
    expect(decodeSnapshot(payload([validRow({ owner: { document: 1 } })]))).toBeUndefined()
    expect(decodeSnapshot(payload([validRow({ update: { class: 'run' } })]))).toBeUndefined()
    expect(decodeSnapshot(payload([validRow({ presence: { state: 'maybe' } })]))).toBeUndefined()
  })

  it('rejects a payload whose top-level facts are missing', () => {
    expect(decodeSnapshot({ rows: [] })).toBeUndefined()
    expect(decodeSnapshot(null)).toBeUndefined()
    expect(decodeSnapshot(payload([{ id: 'broken' }]))).toBeUndefined()
  })
})
