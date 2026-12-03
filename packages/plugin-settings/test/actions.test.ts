import { describe, expect, it } from 'vitest'
import {
  type ConfigFormSnapshotLike,
  type ConfigFormsLike,
  importSettings,
  resetRow,
  saveRow,
} from '../src/client/actions.ts'
import { getPath, hasPath, pathKey } from '../src/client/model.ts'
import type { SettingsOp } from '../src/client/portable.ts'
import { BASE, settingsRow, settingsViewOf, VALUE } from './fixtures.ts'

interface FakeCall {
  readonly id: string
  readonly ops: readonly SettingsOp[]
  readonly revision?: number
}

interface FakeBehaviour {
  readonly revision?: number
  readonly afterRevision?: number
  /** Revision reported after a fresh read (`load` or an idle `ensure`). */
  readonly afterFreshRevision?: number
  readonly initialStatus?: 'idle' | 'ready'
  readonly mutate?: (call: FakeCall, index: number) => Promise<boolean> | boolean
  /** Per-row current writability, as each controller reports it. */
  readonly writable?: (id: string) => boolean
  /** The current mirror entries the unchanged re-read consults. */
  readonly namespaces?: () => readonly { readonly ns: string; readonly value: unknown }[]
  /** Current profile writability, as the describe snapshot reports it. */
  readonly profileWritable?: () => boolean
  /** A forced fresh read, as the installed mirror's `load` performs. */
  readonly load?: () => Promise<void>
  /** The read resolves but records this refresh failure, as the mirror does. */
  readonly afterLoadError?: string
  /** The installed mirror's `ensure`: a no-op once a snapshot is held. */
  readonly ensure?: () => Promise<void>
}

function fakeForms(behaviour: FakeBehaviour = {}): {
  forms: ConfigFormsLike
  calls: FakeCall[]
  reads: string[]
  ensured: number
  loaded: number
} {
  const calls: FakeCall[] = []
  const reads: string[] = []
  const state = {
    ensured: 0,
    loaded: 0,
    reloaded: false,
    viewed: (behaviour.initialStatus ?? 'ready') === 'ready',
    status: behaviour.initialStatus ?? ('ready' as 'idle' | 'ready'),
    error: null as string | null,
  }
  const snapshot = (writable: boolean): ConfigFormSnapshotLike => ({
    revision: state.reloaded
      ? (behaviour.afterFreshRevision ?? behaviour.afterRevision ?? behaviour.revision ?? 3)
      : (behaviour.afterRevision ?? behaviour.revision ?? 3),
    writable,
    // Keep a cached controller value in the fixture: the unchanged re-read must
    // consult the mirror, so a regression to this value is caught.
    value: { ...VALUE },
  })
  return {
    forms: {
      get(id: string) {
        reads.push(id)
        return {
          getSnapshot: () => snapshot(behaviour.writable?.(id) ?? true),
          async mutate(ops: readonly SettingsOp[], revision?: number): Promise<boolean> {
            const call = { id, ops, ...(revision === undefined ? {} : { revision }) }
            calls.push(call)
            return behaviour.mutate === undefined ? true : behaviour.mutate(call, calls.length - 1)
          },
        }
      },
      describe: () => ({
        getSnapshot: () => ({
          status: state.status,
          error: state.error,
          view: state.viewed
            ? {
                writable: behaviour.profileWritable?.() ?? true,
                hasDocument: true,
                namespaces: (
                  behaviour.namespaces?.() ?? [{ ns: 'dsh-studio-worktrees', value: undefined }]
                ).map((entry) => ({ ...entry, schema: {}, revision: 3 })),
              }
            : undefined,
        }),
        subscribe: () => () => undefined,
        ensure: async () => {
          state.ensured += 1
          // The installed mirror reads only from idle; a held snapshot returns.
          if (state.status === 'ready') return
          await behaviour.ensure?.()
          state.status = 'ready'
          state.viewed = true
          state.error = behaviour.afterLoadError ?? null
          state.reloaded = state.error === null
        },
        ...(behaviour.load === undefined
          ? {}
          : {
              load: async () => {
                state.loaded += 1
                await behaviour.load?.()
                state.status = 'ready'
                state.viewed = true
                state.error = behaviour.afterLoadError ?? null
                state.reloaded = state.error === null
              },
            }),
      }),
    },
    calls,
    reads,
    get ensured() {
      return state.ensured
    },
    get loaded() {
      return state.loaded
    },
  }
}

/** The inherited layer without the optional `name` field. */
function noName(): Record<string, unknown> {
  const { name: _omit, ...base } = BASE
  return base
}

describe('interactive writes', () => {
  it('saves changed leaves as one revision-fenced set mutation', async () => {
    const { forms, calls, reads } = fakeForms()
    const outcome = await saveRow(forms, settingsRow(), {
      count: 7,
      [pathKey(['group', 'limit'])]: 9,
      name: 'dsh',
    })
    expect(outcome).toEqual({ kind: 'saved' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.revision).toBe(3)
    expect(calls[0]?.ops).toEqual([
      { op: 'set', path: ['count'], value: 7 },
      { op: 'set', path: ['group', 'limit'], value: 9 },
    ])
    expect(reads).toEqual(['dsh-studio-worktrees'])
  })

  it('keeps a literal dotted key distinct from a nested group path', async () => {
    const schema = {
      uid: 1_300,
      refs: {
        '1300': { type: 'object', meta: {}, dict: { 'group.limit': 1301, group: 1302 } },
        '1301': { type: 'number', meta: { default: 1, min: 0, max: 10 } },
        '1302': { type: 'object', meta: { default: {} }, dict: { limit: 1303 } },
        '1303': { type: 'number', meta: { default: 2, min: 0, max: 10 } },
      },
    }
    const row = settingsRow({
      schema,
      value: { 'group.limit': 1, group: { limit: 2 } },
      base: { 'group.limit': 1, group: { limit: 2 } },
      secrets: [],
    })
    const { forms, calls } = fakeForms()
    await saveRow(forms, row, { [pathKey(['group', 'limit'])]: 5 })
    expect(calls[0]?.ops).toEqual([{ op: 'set', path: ['group', 'limit'], value: 5 }])
  })

  it('saves nothing when the draft equals the effective value', async () => {
    const { forms, calls } = fakeForms()
    await expect(saveRow(forms, settingsRow(), { count: 3 })).resolves.toEqual({ kind: 'noop' })
    expect(calls).toEqual([])
  })

  it('resets with one mutation of unset operations and never names a secret', async () => {
    const { forms, calls } = fakeForms()
    const row = settingsRow({
      user: { count: 7, group: { limit: 9 }, list: ['a'], token: 'configured' },
      value: { ...VALUE, count: 7, group: { limit: 9, note: 'n' } },
    })
    await expect(resetRow(forms, row)).resolves.toEqual({ kind: 'saved' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.ops).toEqual([
      { op: 'unset', path: ['count'] },
      { op: 'unset', path: ['group', 'limit'] },
    ])
    expect(JSON.stringify(calls[0]?.ops)).not.toContain('token')
  })

  it('resets an optional explicit field to absence', async () => {
    const { forms, calls } = fakeForms()
    const row = settingsRow({
      user: { name: 'other' },
      value: { ...VALUE, name: 'other' },
      base: noName(),
    })
    await resetRow(forms, row)
    expect(calls[0]?.ops).toEqual([{ op: 'unset', path: ['name'] }])
  })

  it('adopts a changed base through the Host instead of writing a stale value', async () => {
    const { forms, calls } = fakeForms()
    const row = settingsRow({
      user: { count: 7 },
      value: { ...VALUE, count: 7 },
      // The inherited layer moved while the override kept the revision.
      base: { ...VALUE, count: 5 },
    })
    await resetRow(forms, row)
    expect(calls[0]?.ops).toEqual([{ op: 'unset', path: ['count'] }])
    expect(JSON.stringify(calls[0]?.ops)).not.toContain('"value":5')
  })

  it('classifies a vetoed write as a refusal and keeps the draft', async () => {
    const { forms } = fakeForms({ mutate: () => false, revision: 3, afterRevision: 3 })
    const outcome = await saveRow(forms, settingsRow(), { count: 7 })
    expect(outcome).toEqual({ kind: 'refused' })
  })

  it('classifies a vetoed write with an advanced revision as a conflict', async () => {
    const { forms } = fakeForms({ mutate: () => false, revision: 3, afterRevision: 4 })
    const outcome = await saveRow(forms, settingsRow(), { count: 7 })
    expect(outcome).toEqual({ kind: 'conflict', revision: 4 })
  })

  it('reports an unconfirmed save and reset when the write raises', async () => {
    const { forms } = fakeForms({
      mutate: () => {
        throw new Error('connection lost')
      },
      revision: 3,
      afterRevision: 4,
    })
    await expect(saveRow(forms, settingsRow(), { count: 7 })).resolves.toEqual({
      kind: 'unconfirmed',
      message: 'connection lost',
      revision: 4,
      observed: 'cached',
    })
    await expect(
      resetRow(forms, settingsRow({ user: { count: 7 }, value: { ...VALUE, count: 7 } })),
    ).resolves.toMatchObject({ kind: 'unconfirmed', message: 'connection lost' })
  })

  it('marks a held mirror revision as last observed after a lost response', async () => {
    const fake = fakeForms({
      revision: 3,
      mutate: () => {
        throw new Error('connection lost')
      },
    })
    const outcome = await saveRow(fake.forms, settingsRow(), { count: 7 })
    expect(outcome).toEqual({
      kind: 'unconfirmed',
      message: 'connection lost',
      revision: 3,
      observed: 'cached',
    })
    // A held mirror makes ensure a no-op, so it is not called as a fake refresh.
    expect(fake.ensured).toBe(0)
  })

  it('uses a supported fresh read after a lost response', async () => {
    const fake = fakeForms({
      revision: 3,
      afterFreshRevision: 4,
      mutate: () => {
        throw new Error('connection lost')
      },
      load: async () => undefined,
    })
    await expect(saveRow(fake.forms, settingsRow(), { count: 7 })).resolves.toEqual({
      kind: 'unconfirmed',
      message: 'connection lost',
      revision: 4,
      observed: 'fresh',
    })
    expect(fake.loaded).toBe(1)
  })

  it('reads from idle through ensure when no load is exposed', async () => {
    const fake = fakeForms({
      revision: 3,
      afterFreshRevision: 4,
      initialStatus: 'idle',
      mutate: () => {
        throw new Error('connection lost')
      },
    })
    await expect(saveRow(fake.forms, settingsRow(), { count: 7 })).resolves.toMatchObject({
      kind: 'unconfirmed',
      revision: 4,
      observed: 'fresh',
    })
    expect(fake.ensured).toBe(1)
  })

  it('does not label a resolved refresh failure as fresh', async () => {
    const fake = fakeForms({
      revision: 3,
      afterFreshRevision: 4,
      mutate: () => {
        throw new Error('lost')
      },
      load: async () => undefined,
      afterLoadError: 'refresh failed',
    })
    await expect(saveRow(fake.forms, settingsRow(), { count: 7 })).resolves.toEqual({
      kind: 'unconfirmed',
      message: 'lost',
      revision: 3,
      observed: 'cached',
    })
    expect(fake.loaded).toBe(1)
    expect(
      fake.forms
        .describe()
        .getSnapshot()
        .view?.namespaces.map((namespace) => namespace.ns),
    ).toEqual(['dsh-studio-worktrees'])
  })

  it('keeps the last observed revision when the fresh read fails', async () => {
    const fake = fakeForms({
      revision: 3,
      mutate: () => {
        throw new Error('lost')
      },
      load: async () => {
        throw new Error('reload failed')
      },
    })
    await expect(saveRow(fake.forms, settingsRow(), { count: 7 })).resolves.toEqual({
      kind: 'unconfirmed',
      message: 'lost',
      revision: 3,
      observed: 'cached',
    })
    expect(fake.loaded).toBe(1)
  })

  it('never reads or writes a row outside the page scope', async () => {
    const { forms, reads } = fakeForms()
    const setup = settingsRow()
    const foreign = { ...settingsRow({ ns: 'agent-default-model' }), id: 'agent-default-model' }
    settingsViewOf([setup, foreign])
    await saveRow(forms, setup, { count: 7 })
    expect(reads).toEqual(['dsh-studio-worktrees'])
  })
})

describe('apply-only import', () => {
  const doc = (settings: Record<string, Record<string, unknown>>): string =>
    JSON.stringify({ version: 1, settings })

  it('applies changed rows atomically and reports identical rows unchanged', async () => {
    const { forms, calls } = fakeForms()
    const outcome = await importSettings(
      forms,
      [settingsRow()],
      doc({ 'dsh-studio-worktrees': { count: 7, mode: 'all' } }),
    )
    expect(outcome).toEqual({
      ok: true,
      results: [{ id: 'dsh-studio-worktrees', status: 'applied' }],
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.ops).toEqual([
      { op: 'set', path: ['count'], value: 7 },
      { op: 'set', path: ['mode'], value: 'all' },
    ])
  })

  it('writes nothing for an unchanged re-import of an export', async () => {
    const { forms, calls } = fakeForms({
      namespaces: () => [{ ns: 'dsh-studio-worktrees', value: { ...VALUE, count: 7 } }],
    })
    const row = settingsRow({ user: { count: 7 }, value: { ...VALUE, count: 7 } })
    const exported = JSON.stringify({
      version: 1,
      settings: { 'dsh-studio-worktrees': { count: 7 } },
    })
    const outcome = await importSettings(forms, [row], exported)
    expect(outcome).toEqual({
      ok: true,
      results: [{ id: 'dsh-studio-worktrees', status: 'unchanged' }],
    })
    expect(calls).toEqual([])
  })

  it('re-reads an unchanged row and reports a conflict when it changed during an earlier write', async () => {
    let later = { ...VALUE, count: 3 }
    let releaseFirst: ((accepted: boolean) => void) | undefined
    const fake = fakeForms({
      namespaces: () => [
        { ns: 'dsh-studio-a', value: { ...VALUE } },
        { ns: 'dsh-studio-b', value: later },
      ],
      mutate: (call) => {
        if (call.id === 'dsh-studio-a') {
          return new Promise<boolean>((resolve) => {
            releaseFirst = resolve
          })
        }
        return true
      },
    })
    const rows = [settingsRow({ ns: 'dsh-studio-a' }), settingsRow({ ns: 'dsh-studio-b' })]
    const pending = importSettings(
      fake.forms,
      rows,
      doc({
        'dsh-studio-a': { count: 7 },
        'dsh-studio-b': { count: 3 },
      }),
    )
    // The a write is in flight when the unchanged b row changes underneath.
    later = { ...VALUE, count: 9 }
    releaseFirst?.(true)
    const outcome = await pending
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results).toEqual([
      { id: 'dsh-studio-a', status: 'applied' },
      {
        id: 'dsh-studio-b',
        status: 'rejected',
        classification: 'conflict',
        reason: 'the row changed after the page read it',
      },
    ])
    expect(fake.calls.map((call) => call.id)).toEqual(['dsh-studio-a'])
  })

  it('reports a conflict when an unchanged row leaves the mirror during an earlier write', async () => {
    let removed = false
    let releaseFirst: ((accepted: boolean) => void) | undefined
    const fake = fakeForms({
      namespaces: () =>
        removed
          ? [{ ns: 'dsh-studio-a', value: { ...VALUE } }]
          : [
              { ns: 'dsh-studio-a', value: { ...VALUE } },
              { ns: 'dsh-studio-b', value: { ...VALUE } },
            ],
      mutate: (call) => {
        if (call.id === 'dsh-studio-a') {
          return new Promise<boolean>((resolve) => {
            releaseFirst = resolve
          })
        }
        return true
      },
    })
    const rows = [settingsRow({ ns: 'dsh-studio-a' }), settingsRow({ ns: 'dsh-studio-b' })]
    const pending = importSettings(
      fake.forms,
      rows,
      doc({
        'dsh-studio-a': { count: 7 },
        'dsh-studio-b': { count: 3 },
      }),
    )
    // Row b is removed while the a write is in flight.
    removed = true
    releaseFirst?.(true)
    const outcome = await pending
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results).toEqual([
      { id: 'dsh-studio-a', status: 'applied' },
      {
        id: 'dsh-studio-b',
        status: 'rejected',
        classification: 'conflict',
        reason: 'the row changed after the page read it',
      },
    ])
    expect(fake.calls.map((call) => call.id)).toEqual(['dsh-studio-a'])
  })

  it('treats -0 and 0 as the same unchanged value with no mutation', async () => {
    const fake = fakeForms({
      namespaces: () => [{ ns: 'dsh-studio-worktrees', value: { ...VALUE, count: 0 } }],
    })
    const row = settingsRow({ user: { count: 0 }, value: { ...VALUE, count: 0 } })
    const outcome = await importSettings(
      fake.forms,
      [row],
      '{"version":1,"settings":{"dsh-studio-worktrees":{"count":-0}}}',
    )
    expect(outcome).toEqual({
      ok: true,
      results: [{ id: 'dsh-studio-worktrees', status: 'unchanged' }],
    })
    expect(fake.calls).toEqual([])
  })

  it('rechecks writability before each row and keeps completed results', async () => {
    const { forms, calls } = fakeForms({ writable: (id) => id !== 'dsh-studio-workflows' })
    const outcome = await importSettings(
      forms,
      [settingsRow(), settingsRow({ ns: 'dsh-studio-workflows' })],
      doc({
        'dsh-studio-worktrees': { count: 7 },
        'dsh-studio-workflows': { count: 7 },
      }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results).toEqual(
      expect.arrayContaining([
        { id: 'dsh-studio-worktrees', status: 'applied' },
        {
          id: 'dsh-studio-workflows',
          status: 'rejected',
          classification: 'refused',
          reason: 'the profile is read-only',
        },
      ]),
    )
    expect(outcome.results).toHaveLength(2)
    expect(calls.map((call) => call.id)).toEqual(['dsh-studio-worktrees'])
  })

  it('refuses unchanged and changed rows once a write turns the profile read-only', async () => {
    let readOnly = false
    const fake = fakeForms({
      writable: () => !readOnly,
      mutate: () => {
        readOnly = true
        return true
      },
    })
    const rows = [
      settingsRow({ ns: 'dsh-studio-a', user: { count: 3 }, value: { ...VALUE, count: 3 } }),
      settingsRow({ ns: 'dsh-studio-b', user: { count: 7 }, value: { ...VALUE, count: 7 } }),
      settingsRow({ ns: 'dsh-studio-c', user: { count: 7 }, value: { ...VALUE, count: 7 } }),
    ]
    const outcome = await importSettings(
      fake.forms,
      rows,
      doc({
        'dsh-studio-a': { count: 7 },
        'dsh-studio-b': { count: 7 },
        'dsh-studio-c': { count: 9 },
      }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results).toEqual(
      expect.arrayContaining([
        { id: 'dsh-studio-a', status: 'applied' },
        {
          id: 'dsh-studio-b',
          status: 'rejected',
          classification: 'refused',
          reason: 'the profile is read-only',
        },
        {
          id: 'dsh-studio-c',
          status: 'rejected',
          classification: 'refused',
          reason: 'the profile is read-only',
        },
      ]),
    )
    expect(outcome.results).toHaveLength(3)
    expect(fake.calls.map((call) => call.id)).toEqual(['dsh-studio-a'])
  })

  it('reports a foreign id without reading its controller', async () => {
    const fake = fakeForms()
    const outcome = await importSettings(
      fake.forms,
      [settingsRow()],
      doc({
        'agent-default-model': { model: 'foreign' },
        'dsh-studio-worktrees': { count: 7 },
      }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results).toEqual(
      expect.arrayContaining([
        { id: 'agent-default-model', status: 'missing' },
        { id: 'dsh-studio-worktrees', status: 'applied' },
      ]),
    )
    expect(fake.reads).not.toContain('agent-default-model')
    expect(fake.reads).toContain('dsh-studio-worktrees')
  })

  it('refuses a foreign id after the profile turns read-only during the first write', async () => {
    let readOnly = false
    const fake = fakeForms({
      writable: () => !readOnly,
      profileWritable: () => !readOnly,
      mutate: () => {
        readOnly = true
        return true
      },
    })
    const outcome = await importSettings(
      fake.forms,
      [
        settingsRow({
          ns: 'dsh-studio-a',
          user: { count: 3 },
          value: { ...VALUE, count: 3 },
        }),
      ],
      doc({ 'dsh-studio-a': { count: 7 }, 'zz-foreign': { model: 'foreign' } }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results).toEqual(
      expect.arrayContaining([
        { id: 'dsh-studio-a', status: 'applied' },
        {
          id: 'zz-foreign',
          status: 'rejected',
          classification: 'refused',
          reason: 'the profile is read-only',
        },
      ]),
    )
    expect(fake.reads).not.toContain('zz-foreign')
    expect(fake.calls.map((call) => call.id)).toEqual(['dsh-studio-a'])
  })

  it('refuses the next row when the profile turns read-only while a write is pending', async () => {
    let readOnly = false
    let release: ((accepted: boolean) => void) | undefined
    const fake = fakeForms({
      writable: () => !readOnly,
      mutate: () => {
        readOnly = true
        return new Promise<boolean>((resolve) => {
          release = resolve
        })
      },
    })
    const pending = importSettings(
      fake.forms,
      [
        settingsRow({ ns: 'dsh-studio-a', user: { count: 3 }, value: { ...VALUE, count: 3 } }),
        settingsRow({ ns: 'dsh-studio-b', user: { count: 3 }, value: { ...VALUE, count: 3 } }),
      ],
      doc({ 'dsh-studio-a': { count: 7 }, 'dsh-studio-b': { count: 9 } }),
    )
    for (let index = 0; index < 10 && release === undefined; index += 1) await Promise.resolve()
    release?.(true)
    const outcome = await pending
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results).toEqual(
      expect.arrayContaining([
        { id: 'dsh-studio-a', status: 'applied' },
        {
          id: 'dsh-studio-b',
          status: 'rejected',
          classification: 'refused',
          reason: 'the profile is read-only',
        },
      ]),
    )
    expect(fake.calls.map((call) => call.id)).toEqual(['dsh-studio-a'])
  })

  it('reports a missing row and keeps applying the rest', async () => {
    const { forms, calls } = fakeForms()
    const outcome = await importSettings(
      forms,
      [settingsRow()],
      doc({ 'dsh-studio-missing': { count: 1 }, 'dsh-studio-worktrees': { count: 7 } }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results.map((result) => [result.id, result.status])).toEqual([
      ['dsh-studio-missing', 'missing'],
      ['dsh-studio-worktrees', 'applied'],
    ])
    expect(calls).toHaveLength(1)
  })

  it('rejects one invalid row without blocking another', async () => {
    const { forms, calls } = fakeForms()
    const outcome = await importSettings(
      forms,
      [settingsRow()],
      doc({ 'dsh-studio-worktrees': { count: 7 }, 'dsh-studio-other': { unknown: 1 } }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results).toEqual([
      { id: 'dsh-studio-other', status: 'missing' },
      { id: 'dsh-studio-worktrees', status: 'applied' },
    ])
    expect(calls).toHaveLength(1)

    const rejected = fakeForms()
    const mixed = await importSettings(
      rejected.forms,
      [settingsRow()],
      doc({ 'dsh-studio-worktrees': { unknown: 1 } }),
    )
    if (!mixed.ok) throw new Error('unexpected refusal')
    expect(mixed.results[0]).toMatchObject({ status: 'rejected', classification: 'refused' })
    expect(rejected.calls).toEqual([])
  })

  it('refuses the whole document before any write', async () => {
    const { forms, calls } = fakeForms()
    await expect(importSettings(forms, [settingsRow()], '{')).resolves.toEqual({
      ok: false,
      reason: 'The file is not valid JSON.',
    })
    await expect(
      importSettings(forms, [settingsRow()], '{"version":2,"settings":{}}'),
    ).resolves.toEqual({
      ok: false,
      reason: 'The document version must be 1.',
    })
    expect(calls).toEqual([])
  })

  it('reports an unconfirmed imported write', async () => {
    const { forms } = fakeForms({
      mutate: () => {
        throw new Error('timeout')
      },
    })
    const outcome = await importSettings(
      forms,
      [settingsRow()],
      doc({ 'dsh-studio-worktrees': { count: 7 } }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results[0]).toMatchObject({ status: 'unconfirmed' })
    expect(outcome.results[0]?.reason).toContain('timeout')
  })

  it('refuses an unchanged row when a lost write leaves the snapshot stale', async () => {
    let failed = false
    // Row b changed in the profile while the refresh failed; the only readable
    // value is the stale mirror, so the import must refuse, not report unchanged.
    const held = { ...VALUE, count: 3 }
    const forms: ConfigFormsLike = {
      get: (id) => ({
        getSnapshot: () => ({ revision: 3, writable: true }),
        async mutate() {
          if (id === 'dsh-studio-a') throw new Error('timeout')
          return true
        },
      }),
      describe: () => ({
        getSnapshot: () => ({
          status: 'ready',
          error: failed ? 'refresh failed' : null,
          view: {
            writable: true,
            hasDocument: true,
            namespaces: [
              { ns: 'dsh-studio-a', schema: {}, value: undefined, revision: 3 },
              { ns: 'dsh-studio-b', schema: {}, value: held, revision: 3 },
            ],
          },
        }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
        load: async () => {
          failed = true
        },
      }),
    }
    const outcome = await importSettings(
      forms,
      [settingsRow({ ns: 'dsh-studio-a' }), settingsRow({ ns: 'dsh-studio-b' })],
      doc({ 'dsh-studio-a': { count: 7 }, 'dsh-studio-b': { count: 3 } }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results[0]).toMatchObject({ id: 'dsh-studio-a', status: 'unconfirmed' })
    expect(outcome.results[1]).toEqual({
      id: 'dsh-studio-b',
      status: 'rejected',
      classification: 'refused',
      reason: 'the settings snapshot is stale and could not be refreshed',
    })
  })

  it('refuses an unchanged row when the mirror turns stale before its check', async () => {
    let stale = false
    let loads = 0
    const calls: string[] = []
    // Row b moved from 3 to 9 while the mirror became stale; the refused a
    // write does not refresh it, so b must be refused rather than unchanged.
    const held = { ...VALUE, count: 3 }
    const forms: ConfigFormsLike = {
      get: (id) => ({
        getSnapshot: () => ({ revision: 3, writable: true, value: { ...VALUE, count: 9 } }),
        async mutate() {
          calls.push(id)
          stale = true
          return false
        },
      }),
      describe: () => ({
        getSnapshot: () => ({
          status: 'ready',
          error: stale ? 'refresh failed' : null,
          view: {
            writable: true,
            hasDocument: true,
            namespaces: [
              { ns: 'dsh-studio-a', schema: {}, value: undefined, revision: 3 },
              { ns: 'dsh-studio-b', schema: {}, value: held, revision: 3 },
            ],
          },
        }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
        load: async () => {
          loads += 1
        },
      }),
    }
    const outcome = await importSettings(
      forms,
      [settingsRow({ ns: 'dsh-studio-a' }), settingsRow({ ns: 'dsh-studio-b' })],
      doc({ 'dsh-studio-a': { count: 7 }, 'dsh-studio-b': { count: 3 } }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(loads).toBe(1)
    expect(calls).toEqual(['dsh-studio-a'])
    expect(outcome.results[0]).toEqual({
      id: 'dsh-studio-a',
      status: 'rejected',
      classification: 'refused',
    })
    expect(outcome.results[1]).toEqual({
      id: 'dsh-studio-b',
      status: 'rejected',
      classification: 'refused',
      reason: 'the settings snapshot is stale and could not be refreshed',
    })
  })

  it('refuses an unchanged row when the recovery refresh reports read-only', async () => {
    let loads = 0
    let refreshed = false
    let failedOnce = false
    const calls: string[] = []
    const forms: ConfigFormsLike = {
      get: (id) => ({
        getSnapshot: () => ({ revision: 3, writable: true }),
        async mutate() {
          calls.push(id)
          if (id === 'dsh-studio-a') throw new Error('timeout')
          return true
        },
      }),
      describe: () => ({
        getSnapshot: () => ({
          status: 'ready',
          error: refreshed ? null : failedOnce ? 'refresh failed' : null,
          view: {
            writable: !refreshed,
            hasDocument: true,
            namespaces: [
              { ns: 'dsh-studio-a', schema: {}, value: { ...VALUE }, revision: 3 },
              { ns: 'dsh-studio-b', schema: {}, value: { ...VALUE }, revision: 3 },
            ],
          },
        }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
        load: async () => {
          loads += 1
          if (loads === 1) {
            failedOnce = true
            throw new Error('offline')
          }
          refreshed = true
        },
      }),
    }
    const outcome = await importSettings(
      forms,
      [settingsRow({ ns: 'dsh-studio-a' }), settingsRow({ ns: 'dsh-studio-b' })],
      doc({ 'dsh-studio-a': { count: 7 }, 'dsh-studio-b': { count: 3 } }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(loads).toBe(2)
    expect(calls).toEqual(['dsh-studio-a'])
    expect(outcome.results[0]).toMatchObject({ id: 'dsh-studio-a', status: 'unconfirmed' })
    // The recovered snapshot reports a read-only profile: the matching values
    // must not turn into an unchanged report.
    expect(outcome.results[1]).toEqual({
      id: 'dsh-studio-b',
      status: 'rejected',
      classification: 'refused',
      reason: 'the profile is read-only',
    })
  })

  it('rejects a non-integral step value before any mutation', async () => {
    const { forms, calls } = fakeForms()
    const outcome = await importSettings(
      forms,
      [settingsRow()],
      doc({ 'dsh-studio-worktrees': { count: 1.5 } }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results[0]).toMatchObject({
      status: 'rejected',
      classification: 'refused',
      reason: expect.stringContaining('multiple of 1'),
    })
    expect(calls).toEqual([])
  })

  it('reports a conflict when the revision advanced during the import write', async () => {
    const { forms } = fakeForms({ mutate: () => false, revision: 3, afterRevision: 5 })
    const outcome = await importSettings(
      forms,
      [settingsRow()],
      doc({ 'dsh-studio-worktrees': { count: 7 } }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results[0]).toMatchObject({ status: 'rejected', classification: 'conflict' })
  })

  it('applies an enum choice and an inherited-value write', async () => {
    const { forms, calls } = fakeForms()
    const explicit = settingsRow({ user: { count: 7 }, value: { ...VALUE, count: 7 } })
    const outcome = await importSettings(
      forms,
      [explicit],
      doc({ 'dsh-studio-worktrees': { count: 3, mode: 'off' } }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results[0]?.status).toBe('applied')
    expect(calls[0]?.ops).toEqual([
      { op: 'set', path: ['count'], value: 3 },
      { op: 'set', path: ['mode'], value: 'off' },
    ])
    expect(JSON.stringify(calls[0]?.ops)).not.toContain('unset')
  })
})

/** Deep merge the inherited layer under the stored user layer. */
function merge(
  base: Record<string, unknown>,
  user: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(user)) {
    const inherited = merged[key]
    merged[key] =
      typeof inherited === 'object' &&
      inherited !== null &&
      typeof value === 'object' &&
      value !== null &&
      !Array.isArray(value)
        ? merge(inherited as Record<string, unknown>, value as Record<string, unknown>)
        : value
  }
  return merged
}

function setAt(target: Record<string, unknown>, path: readonly string[], value: unknown): void {
  let node = target
  for (const key of path.slice(0, -1)) {
    const child: unknown = node[key]
    if (typeof child !== 'object' || child === null) node[key] = {}
    node = node[key] as Record<string, unknown>
  }
  node[path[path.length - 1] as string] = value
}

function removeAt(target: Record<string, unknown>, path: readonly string[]): void {
  let node: Record<string, unknown> | undefined = target
  for (const key of path.slice(0, -1)) {
    const child: unknown = node?.[key]
    node =
      typeof child === 'object' && child !== null ? (child as Record<string, unknown>) : undefined
  }
  if (node !== undefined) delete node[path[path.length - 1] as string]
}

/** A stateful settings controller that applies ops and drops an equal row config. */
function statefulForms(base: Record<string, unknown>, initial: Record<string, unknown>) {
  let user = structuredClone(initial)
  let revision = 3
  const effective = (): Record<string, unknown> => merge(base, user)
  const forms: ConfigFormsLike = {
    get: () => ({
      getSnapshot: (): ConfigFormSnapshotLike => ({ revision, writable: true }),
      async mutate(ops, expected): Promise<boolean> {
        if (expected !== undefined && expected !== revision) return false
        for (const op of ops) {
          if (op.op === 'set') {
            setAt(user, op.path, op.value)
          } else {
            // The Host writes the current inherited value back when one exists;
            // only a path with no inherited value becomes absent.
            const inherited = getPath(base, op.path)
            if (inherited === undefined) removeAt(user, op.path)
            else setAt(user, op.path, inherited)
          }
        }
        // The config editor deletes a row's profile config when the result
        // equals its inherited config, dropping unnamed explicit defaults.
        if (JSON.stringify(effective()) === JSON.stringify(base)) user = {}
        revision += 1
        return true
      },
    }),
    describe: () => ({
      getSnapshot: () => ({ status: 'ready', error: null }),
      subscribe: () => () => undefined,
      ensure: async () => undefined,
    }),
  }
  return { forms, effective, stored: () => user }
}

describe('stateful writes', () => {
  it('reset writes the newer inherited base and preserves the stored secret', async () => {
    // The page read base 5; the Host has already moved to base 8.
    const { forms, effective, stored } = statefulForms(
      { ...BASE, count: 8 },
      { count: 7, token: 'configured' },
    )
    const row = settingsRow({
      user: { count: 7, token: 'configured' },
      value: { ...VALUE, count: 7 },
      base: { ...BASE, count: 5 },
      secrets: [{ path: ['token'], set: true }],
    })
    await expect(resetRow(forms, row)).resolves.toEqual({ kind: 'saved' })
    expect(stored()).toEqual({ count: 8, token: 'configured' })
    expect(effective().count).toBe(8)
  })

  it('drops an equal explicit secret record when reset makes the row equal to its base', async () => {
    // The Host editor's cleanup model: a stored row equal to its inherited
    // config is dropped whole, including an explicit secret record.
    const base = { ...BASE, count: 3, token: 'inherited-secret' }
    const { forms, effective, stored } = statefulForms(base, {
      count: 7,
      token: 'inherited-secret',
    })
    const row = settingsRow({
      user: { count: 7, token: 'inherited-secret' },
      value: { ...VALUE, count: 7 },
      base,
      secrets: [{ path: ['token'], set: true }],
    })
    await expect(resetRow(forms, row)).resolves.toEqual({ kind: 'saved' })
    expect(stored()).toEqual({})
    expect(effective().count).toBe(3)
    // The effective secret is unchanged now, but has no stored override left.
    expect(getPath(effective(), ['token'])).toBe('inherited-secret')
  })

  it('resets a field with no inherited value or schema default to absence', async () => {
    const schema = {
      uid: 1_200,
      refs: {
        '1200': { type: 'object', meta: {}, dict: { note: 1213 } },
        '1213': { type: 'string', meta: {} },
      },
    }
    const { forms, effective, stored } = statefulForms({}, { note: 'other' })
    const row = settingsRow({
      schema,
      user: { note: 'other' },
      value: { note: 'other' },
      base: {},
      secrets: [],
    })
    await expect(resetRow(forms, row)).resolves.toEqual({ kind: 'saved' })
    expect(stored()).toEqual({})
    expect(hasPath(effective(), ['note'])).toBe(false)
  })

  it('applies an equal-to-inherited import and drops the unnamed explicit default', async () => {
    const base = { count: 3, flag: true }
    const { forms, effective, stored } = statefulForms(base, { count: 7, flag: true })
    const row = settingsRow({
      schema: {
        uid: 900,
        refs: {
          '900': { type: 'object', meta: {}, dict: { count: 12, flag: 11 } },
          '12': { type: 'number', meta: { default: 3, min: 0, max: 10 } },
          '11': { type: 'boolean', meta: { default: true } },
        },
      },
      user: { count: 7, flag: true },
      value: { count: 7, flag: true },
      base,
      secrets: [],
    })
    const outcome = await importSettings(
      forms,
      [row],
      JSON.stringify({ version: 1, settings: { 'dsh-studio-worktrees': { count: 3 } } }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results[0]?.status).toBe('applied')
    expect(stored()).toEqual({})
    expect(effective()).toEqual({ count: 3, flag: true })
    expect(getPath(effective(), ['flag'])).toBe(true)
  })
})
