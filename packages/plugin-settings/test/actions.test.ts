import { describe, expect, it } from 'vitest'
import {
  type ConfigFormSnapshotLike,
  type ConfigFormsLike,
  importSettings,
  resetRow,
  saveRow,
} from '../src/client/actions.ts'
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
  readonly mutate?: (call: FakeCall, index: number) => Promise<boolean> | boolean
}

function fakeForms(behaviour: FakeBehaviour = {}): {
  forms: ConfigFormsLike
  calls: FakeCall[]
  reads: string[]
} {
  const calls: FakeCall[] = []
  const reads: string[] = []
  const snapshot = (): ConfigFormSnapshotLike => ({
    revision: behaviour.afterRevision ?? behaviour.revision ?? 3,
    writable: true,
  })
  const form = {
    getSnapshot: snapshot,
    async mutate(ops: readonly SettingsOp[], revision?: number): Promise<boolean> {
      const call = { id: '', ops, ...(revision === undefined ? {} : { revision }) }
      calls.push(call)
      return behaviour.mutate === undefined ? true : behaviour.mutate(call, calls.length - 1)
    },
  }
  return {
    forms: {
      get(id: string) {
        reads.push(id)
        return { ...form, mutate: (ops, revision) => form.mutate(ops, revision) }
      },
      describe: () => ({
        getSnapshot: () => ({ status: 'ready', error: null }),
        subscribe: () => () => undefined,
        ensure: async () => undefined,
      }),
    },
    calls,
    reads,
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
      'group.limit': 9,
      name: 'dsh',
    })
    expect(outcome).toEqual({ kind: 'saved' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.revision).toBe(3)
    expect(calls[0]?.ops).toEqual([
      { op: 'set', path: ['count'], value: 7 },
      { op: 'set', path: ['group', 'limit'], value: 9 },
    ])
    expect(reads).toEqual(['dsh-setup-worktrees'])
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
    })
    await expect(
      resetRow(forms, settingsRow({ user: { count: 7 }, value: { ...VALUE, count: 7 } })),
    ).resolves.toMatchObject({ kind: 'unconfirmed', message: 'connection lost' })
  })

  it('never reads or writes a row outside the page scope', async () => {
    const { forms, reads } = fakeForms()
    const setup = settingsRow()
    const foreign = { ...settingsRow({ ns: 'agent-default-model' }), id: 'agent-default-model' }
    settingsViewOf([setup, foreign])
    await saveRow(forms, setup, { count: 7 })
    expect(reads).toEqual(['dsh-setup-worktrees'])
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
      doc({ 'dsh-setup-worktrees': { count: 7, mode: 'all' } }),
    )
    expect(outcome).toEqual({
      ok: true,
      results: [{ id: 'dsh-setup-worktrees', status: 'applied' }],
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.ops).toEqual([
      { op: 'set', path: ['count'], value: 7 },
      { op: 'set', path: ['mode'], value: 'all' },
    ])
  })

  it('writes nothing for an unchanged re-import of an export', async () => {
    const { forms, calls } = fakeForms()
    const row = settingsRow({ user: { count: 7 }, value: { ...VALUE, count: 7 } })
    const exported = JSON.stringify({
      version: 1,
      settings: { 'dsh-setup-worktrees': { count: 7 } },
    })
    const outcome = await importSettings(forms, [row], exported)
    expect(outcome).toEqual({
      ok: true,
      results: [{ id: 'dsh-setup-worktrees', status: 'unchanged' }],
    })
    expect(calls).toEqual([])
  })

  it('reports a missing row and keeps applying the rest', async () => {
    const { forms, calls } = fakeForms()
    const outcome = await importSettings(
      forms,
      [settingsRow()],
      doc({ 'dsh-setup-missing': { count: 1 }, 'dsh-setup-worktrees': { count: 7 } }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results.map((result) => [result.id, result.status])).toEqual([
      ['dsh-setup-missing', 'missing'],
      ['dsh-setup-worktrees', 'applied'],
    ])
    expect(calls).toHaveLength(1)
  })

  it('rejects one invalid row without blocking another', async () => {
    const { forms, calls } = fakeForms()
    const outcome = await importSettings(
      forms,
      [settingsRow()],
      doc({ 'dsh-setup-worktrees': { count: 7 }, 'dsh-setup-other': { unknown: 1 } }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results).toEqual([
      { id: 'dsh-setup-other', status: 'missing' },
      { id: 'dsh-setup-worktrees', status: 'applied' },
    ])
    expect(calls).toHaveLength(1)

    const rejected = fakeForms()
    const mixed = await importSettings(
      rejected.forms,
      [settingsRow()],
      doc({ 'dsh-setup-worktrees': { unknown: 1 } }),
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
      doc({ 'dsh-setup-worktrees': { count: 7 } }),
    )
    if (!outcome.ok) throw new Error('unexpected refusal')
    expect(outcome.results[0]).toMatchObject({ status: 'unconfirmed' })
    expect(outcome.results[0]?.reason).toContain('timeout')
  })

  it('reports a conflict when the revision advanced during the import write', async () => {
    const { forms } = fakeForms({ mutate: () => false, revision: 3, afterRevision: 5 })
    const outcome = await importSettings(
      forms,
      [settingsRow()],
      doc({ 'dsh-setup-worktrees': { count: 7 } }),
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
      doc({ 'dsh-setup-worktrees': { count: 3, mode: 'off' } }),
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
