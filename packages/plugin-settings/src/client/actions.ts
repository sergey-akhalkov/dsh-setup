/**
 * The page's writes: one revision-fenced mutation per save, reset, or imported
 * row. Every write carries the revision the page read, and a refusal keeps the
 * draft while reporting whether the revision advanced, a conflict, or the
 * outcome is unconfirmed because the request raised.
 */

import {
  getPath,
  type MirrorSnapshot,
  pathKey,
  resetPaths,
  type SettingsRow,
  sameScalar,
} from './model.ts'
import { type ImportPlan, parseExportDocument, planImport, type SettingsOp } from './portable.ts'

/** One field-form snapshot as the shared `configForms` service serves it. */
export interface ConfigFormSnapshotLike {
  readonly revision?: number
  readonly writable: boolean
  readonly value?: unknown
  readonly base?: unknown
  readonly user?: unknown
}

/** One entry's shared configuration form. */
export interface ConfigFormLike {
  getSnapshot(): ConfigFormSnapshotLike
  mutate(ops: readonly SettingsOp[], expectedRevision?: number): Promise<boolean>
}

/** The settings-domain services the page needs. */
export interface ConfigFormsLike {
  get(entryId: string): ConfigFormLike
  describe(): {
    getSnapshot(): MirrorSnapshot
    subscribe(listener: () => void): () => void
    ensure(): Promise<void>
    /** Present on the installed mirror; forces a fresh describe read. */
    load?(): Promise<void>
  }
}

/** Staged field values keyed by {@link pathKey}. */
export type Drafts = Readonly<Record<string, unknown>>

/** The outcome of one interactive write. */
export type WriteOutcome =
  | { readonly kind: 'saved' }
  | { readonly kind: 'noop' }
  | { readonly kind: 'conflict'; readonly revision?: number }
  | { readonly kind: 'refused'; readonly message?: string }
  | {
      readonly kind: 'unconfirmed'
      readonly message: string
      readonly revision?: number
      /** The revision came from a fresh read (`fresh`) or the held mirror. */
      readonly observed?: 'fresh' | 'cached'
    }

/** One row's import report. */
export interface ImportRowResult {
  readonly id: string
  readonly status: 'applied' | 'unchanged' | 'missing' | 'rejected' | 'unconfirmed'
  readonly reason?: string
  readonly classification?: 'conflict' | 'refused'
}

/** The whole import report, or the document refusal that wrote nothing. */
export type ImportOutcome =
  | { readonly ok: true; readonly results: readonly ImportRowResult[] }
  | { readonly ok: false; readonly reason: string }

/** One revision-fenced mutation with its refusal classification. */
async function write(
  forms: ConfigFormsLike,
  row: SettingsRow,
  ops: readonly SettingsOp[],
): Promise<WriteOutcome> {
  const form = forms.get(row.id)
  try {
    const accepted = await form.mutate(ops, row.revision)
    if (accepted) return { kind: 'saved' }
  } catch (error) {
    // The request may have persisted before its response was lost. The installed
    // mirror's `ensure` only reads from idle, so ask for a fresh read when the
    // mirror exposes one; otherwise its revision stays the last observed value.
    let observed: number | undefined
    let observedFrom: 'fresh' | 'cached' = 'cached'
    try {
      const describe = forms.describe()
      const refresh = describe.load
      if (typeof refresh === 'function') {
        await refresh.call(describe)
      } else if (describe.getSnapshot().status !== 'ready') {
        await describe.ensure()
      } else {
        // A held mirror's ensure is a no-op; there is no fresh read to claim.
        throw new Error('no fresh read available')
      }
      // The installed mirror resolves a failed refresh with the old view and an
      // error, so a resolved read is only fresh when it succeeded and carries
      // the target row.
      const settled = describe.getSnapshot()
      const containsRow =
        settled.view?.namespaces.some((namespace) => namespace.ns === row.id) === true
      if (settled.error === null && containsRow) observedFrom = 'fresh'
      observed = forms.get(row.id).getSnapshot().revision
    } catch {
      observed = form.getSnapshot().revision
    }
    return {
      kind: 'unconfirmed',
      message: error instanceof Error ? error.message : String(error),
      ...(observed === undefined ? {} : { revision: observed }),
      observed: observedFrom,
    }
  }
  const revision = form.getSnapshot().revision
  if (revision !== undefined && revision > row.revision) return { kind: 'conflict', revision }
  return { kind: 'refused' }
}

/**
 * Save the changed editable leaves as one atomic mutation.
 * @param forms - the settings-domain services.
 * @param row - the row as the page read it.
 * @param drafts - the staged values, keyed by field path.
 * @returns the write outcome; a failure keeps the caller's draft.
 */
export async function saveRow(
  forms: ConfigFormsLike,
  row: SettingsRow,
  drafts: Drafts,
): Promise<WriteOutcome> {
  const ops: SettingsOp[] = []
  for (const field of row.model.editable) {
    const key = pathKey(field.path)
    if (!Object.hasOwn(drafts, key)) continue
    const value = drafts[key]
    // An unchanged value is not a write, so it is not validated as one.
    if (sameScalar(field, value)) continue
    if (field.kind === 'number' && !(typeof value === 'number' && Number.isFinite(value))) {
      return { kind: 'refused', message: 'a number field holds no finite number' }
    }
    ops.push({ op: 'set', path: [...field.path], value })
  }
  if (ops.length === 0) return { kind: 'noop' }
  return write(forms, row, ops)
}

/**
 * Reset one row with a single mutation: `unset` for every editable, non-secret
 * path that carries an explicit value. The Host resolves each path against the
 * current inherited config, so a base change masked by an active override is
 * adopted instead of rewritten from a stale mirror.
 * @param forms - the settings-domain services.
 * @param row - the row as the page read it.
 * @returns the write outcome.
 */
export async function resetRow(forms: ConfigFormsLike, row: SettingsRow): Promise<WriteOutcome> {
  const paths = resetPaths(row)
  if (paths.length === 0) return { kind: 'noop' }
  return write(
    forms,
    row,
    paths.map((path) => ({ op: 'unset', path: [...path] })),
  )
}

/**
 * Whether every named value still matches the row's current mirror entry. An
 * unchanged plan comes from a read that can age while another row's write is
 * in flight, so the check uses the same settled snapshot as the writability and
 * presence checks, and a row that left the mirror is a conflict rather than
 * unchanged.
 */
function namedValuesMatch(snapshot: MirrorSnapshot, plan: ImportPlan): boolean {
  if (plan.row === undefined) return false
  const current = snapshot.view?.namespaces.find((namespace) => namespace.ns === plan.row?.id)
  if (current === undefined) return false
  // The same scalar equality as planning: -0 equals 0, so a numerically
  // unchanged value is not reported as a conflict.
  return (plan.named ?? []).every(({ path, value }) => getPath(current.value, path) === value)
}

/**
 * Validate and apply an imported document. Every named row gets one atomic
 * mutation of `set` operations only; a rejected row never blocks the rest, and
 * no row or value the document does not name is touched.
 * @param forms - the settings-domain services.
 * @param rows - the listed setup rows read at import time.
 * @param text - the selected file's text.
 * @returns the per-row report, or the whole-document refusal.
 */
export async function importSettings(
  forms: ConfigFormsLike,
  rows: readonly SettingsRow[],
  text: string,
): Promise<ImportOutcome> {
  const parsed = parseExportDocument(text)
  if (!parsed.ok) return parsed
  const results: ImportRowResult[] = []
  // The caller's snapshot was fresh at the start of the import. A write whose
  // response was lost can leave the mirror stale when its own refresh failed,
  // so an unchanged report needs a successful fresh read before it is trusted.
  let fresh = true
  const freshSnapshot = async (): Promise<MirrorSnapshot | undefined> => {
    if (!fresh) {
      const describe = forms.describe()
      const load = describe.load
      if (typeof load !== 'function') return undefined
      try {
        await load.call(describe)
      } catch {
        return undefined
      }
      const settled = describe.getSnapshot()
      if (settled.error !== null || settled.view === undefined) return undefined
      fresh = true
    }
    return forms.describe().getSnapshot()
  }
  for (const plan of planImport(rows, parsed.document)) {
    // The profile can turn read-only while earlier rows were still writing.
    // Every remaining row is refused, even one that would be unchanged. A
    // foreign id is checked from the profile snapshot, never its controller.
    const writable =
      plan.row === undefined
        ? forms.describe().getSnapshot().view?.writable === true
        : forms.get(plan.row.id).getSnapshot().writable
    if (!writable) {
      results.push({
        id: plan.id,
        status: 'rejected',
        classification: 'refused',
        reason: 'the profile is read-only',
      })
      continue
    }
    if (plan.status === 'missing') {
      results.push({ id: plan.id, status: 'missing' })
      continue
    }
    if (plan.status === 'rejected') {
      results.push({
        id: plan.id,
        status: 'rejected',
        classification: 'refused',
        ...(plan.reason === undefined ? {} : { reason: plan.reason }),
      })
      continue
    }
    if (plan.status === 'unchanged' || plan.row === undefined) {
      // The plan was computed before earlier rows wrote. A lost response with a
      // failed refresh leaves the mirror stale, so require a successful fresh
      // read; then use that same snapshot for writability, row presence, and
      // named values before claiming the row is unchanged.
      const settled = await freshSnapshot()
      if (settled === undefined || settled.view === undefined) {
        results.push({
          id: plan.id,
          status: 'rejected',
          classification: 'refused',
          reason: 'the settings snapshot is stale and could not be refreshed',
        })
        continue
      }
      if (!settled.view.writable) {
        results.push({
          id: plan.id,
          status: 'rejected',
          classification: 'refused',
          reason: 'the profile is read-only',
        })
        continue
      }
      // Re-read this row's named values before claiming it is unchanged; a
      // diverged value or a row that left the mirror is a conflict.
      if (!namedValuesMatch(settled, plan)) {
        results.push({
          id: plan.id,
          status: 'rejected',
          classification: 'conflict',
          reason: 'the row changed after the page read it',
        })
        continue
      }
      results.push({ id: plan.id, status: 'unchanged' })
      continue
    }
    const outcome = await write(forms, plan.row, plan.ops)
    if (outcome.kind === 'unconfirmed') fresh = outcome.observed === 'fresh'
    if (outcome.kind === 'saved') results.push({ id: plan.id, status: 'applied' })
    else if (outcome.kind === 'conflict') {
      results.push({
        id: plan.id,
        status: 'rejected',
        classification: 'conflict',
        reason: 'the row changed after the page read it',
      })
    } else if (outcome.kind === 'unconfirmed') {
      const revision =
        outcome.revision === undefined
          ? ''
          : outcome.observed === 'fresh'
            ? ` (re-read revision ${String(outcome.revision)})`
            : ` (last observed revision ${String(outcome.revision)})`
      results.push({
        id: plan.id,
        status: 'unconfirmed',
        reason: `${outcome.message}${revision}`,
      })
    } else if (outcome.kind === 'refused') {
      results.push({
        id: plan.id,
        status: 'rejected',
        classification: 'refused',
        ...(outcome.message === undefined ? {} : { reason: outcome.message }),
      })
    } else {
      results.push({ id: plan.id, status: 'unchanged' })
    }
  }
  return { ok: true, results }
}
