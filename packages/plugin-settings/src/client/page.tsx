/**
 * The `DSH setup` Settings section: a searchable list of setup rows and one
 * schema-generated form per selected row.
 *
 * The page never claims more than the Host can do. It renders only the
 * volatile fields `dsh-settings` projects, names the configuration that stays
 * in the profile file, and describes reset as a value reset — the profile row
 * itself is not removed. Export writes only portable explicit values; import
 * applies values and never removes one.
 */

import { Button, Checkbox, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ReactNode } from 'react'
import { useState } from 'react'
import {
  type ConfigFormsLike,
  type ImportOutcome,
  importSettings,
  resetRow,
  saveRow,
  type WriteOutcome,
} from './actions.ts'
import type { Translate } from './locale.ts'
import {
  type FieldModel,
  getPath,
  hasPath,
  type MirrorSnapshot,
  matchesQuery,
  pathKey,
  resetPaths,
  type SecretView,
  type SettingsRow,
  type SettingsView,
  sameScalar,
  settingsView,
} from './model.ts'
import { EXPORT_FILENAME, exportDocument } from './portable.ts'

/** The profile-file-only categories the page names, in rendering order. */
export const FILE_ONLY_KEYS = [
  'fileOnlyQuestionTimeout',
  'fileOnlyHindsight',
  'fileOnlyGoalSwitches',
  'fileOnlyWatchdogs',
  'fileOnlyMirrored',
  'fileOnlyWorkflowMirror',
  'fileOnlySweepAt',
  'fileOnlyMcpServers',
  'fileOnlyObservability',
] as const

/** One transient message rendered beside a row's actions. */
export interface FormNotice {
  readonly tone: 'success' | 'warning' | 'error'
  readonly text: string
}

/** Props the renderer binds to the section: the section owner share plus this
 * plugin's injected services and the mirror hook. */
export interface SettingsPageProps {
  readonly t: Translate
  readonly configForms: ConfigFormsLike
  readonly useSettings: <T>(select: (snapshot: MirrorSnapshot) => T) => T
}

/** One staged draft with the revision the edit started from. */
interface RowDraft {
  readonly revision: number
  readonly values: Readonly<Record<string, unknown>>
}

/** One staged draft collection, keyed by row id. */
type DraftsByRow = Readonly<Record<string, RowDraft>>

/** One uploaded import result with the parsed-file refusal, if any. */
type ImportState =
  | { readonly ok: true; readonly value: ImportOutcome }
  | { readonly ok: false; readonly text: string }

/** Show one value in a hint line. */
function valueText(value: unknown): string {
  if (value === undefined) return '—'
  if (typeof value === 'string') return value
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

/** Map a failed write to the row's visible notice. */
export function outcomeNotice(
  t: Translate,
  outcome: WriteOutcome,
  verb: 'save' | 'reset',
): FormNotice | undefined {
  const reset = verb === 'reset'
  switch (outcome.kind) {
    case 'saved':
      return { tone: 'success', text: t(reset ? 'formResetDone' : 'formSaved') }
    case 'noop':
      return { tone: 'warning', text: t(reset ? 'formResetNothing' : 'formNoChanges') }
    case 'conflict':
      return { tone: 'error', text: t(reset ? 'formResetConflict' : 'formConflict') }
    case 'refused':
      return {
        tone: 'error',
        text:
          outcome.message === undefined
            ? t(reset ? 'formResetRefused' : 'formRefused')
            : `${t(reset ? 'formResetRefused' : 'formRefused')} (${outcome.message})`,
      }
    case 'unconfirmed': {
      const observed =
        outcome.revision === undefined
          ? ''
          : ` ${t(
              outcome.observed === 'fresh' ? 'formObservedRevision' : 'formLastObservedRevision',
              {
                revision: outcome.revision,
              },
            )}`
      return {
        tone: 'warning',
        text: `${t(reset ? 'formResetUnconfirmed' : 'formUnconfirmed', { message: outcome.message })}${observed}`,
      }
    }
  }
}

/** One read-only reason line. */
function reasonText(t: Translate, field: FieldModel): string {
  switch (field.reason) {
    case 'expression':
      return t('formReasonExpression')
    case 'array':
      return t('formReasonArray')
    case 'map':
      return t('formReasonMap')
    case 'object-union':
      return t('formReasonObjectUnion')
    case 'secret':
      return t('formReasonSecret')
    default:
      return t('formReasonUnsupported')
  }
}

/** One field's explicit marker and inherited hint. */
function FieldMeta(props: { readonly t: Translate; readonly field: FieldModel }): ReactNode {
  const { t, field } = props
  return (
    <>
      {field.kind !== 'group' && field.explicit ? (
        <span className="dsh-setup-badge">
          {t(field.explicitDefault ? 'formExplicitDefault' : 'formExplicit')}
        </span>
      ) : null}
      <p className="dsh-setup-hint">
        {field.description === undefined ? null : `${field.description} · `}
        {t(
          field.inherited === undefined ? 'formInheritingNone' : 'formInherited',
          field.inherited === undefined ? {} : { value: valueText(field.inherited) },
        )}
      </p>
    </>
  )
}

/** One field control; groups recurse and read-only shapes report their reason. */
export function FieldControl(props: {
  readonly t: Translate
  readonly rowId: string
  readonly field: FieldModel
  readonly draft: Readonly<Record<string, unknown>>
  readonly readOnly: boolean
  readonly onEdit: (key: string, value: unknown) => void
}): ReactNode {
  const { t, rowId, field, draft, readOnly, onEdit } = props
  const id = `dsh-setup-${rowId}-${pathKey(field.path)}`
  const key = pathKey(field.path)
  const fieldReadOnly = readOnly || field.disabled
  if (field.kind === 'group') {
    return (
      <fieldset className="dsh-setup-group" disabled={field.disabled}>
        <legend>{field.label}</legend>
        {field.description === undefined ? null : (
          <p className="dsh-setup-hint">{field.description}</p>
        )}
        {field.disabled ? <p className="dsh-setup-hint">{t('formDisabled')}</p> : null}
        {(field.children ?? []).map((child) => (
          <FieldControl
            key={pathKey(child.path)}
            t={t}
            rowId={rowId}
            field={child}
            draft={draft}
            readOnly={readOnly}
            onEdit={onEdit}
          />
        ))}
      </fieldset>
    )
  }
  if (field.kind === 'expression' || field.kind === 'unsupported') {
    return (
      <div className="dsh-setup-readonly" data-kind={field.kind}>
        <span className="dsh-setup-label">{field.label}</span>
        <span className="dsh-setup-readonly-value">
          {field.secret
            ? field.secretConfigured
              ? t('formSecretConfigured')
              : t('formSecretMissing')
            : valueText(field.value)}
        </span>
        <p className="dsh-setup-hint">{reasonText(t, field)}</p>
        {field.secret ? <p className="dsh-setup-hint">{t('formSecretHint')}</p> : null}
        <FieldMeta t={t} field={field} />
      </div>
    )
  }
  const hasDraft = Object.hasOwn(draft, key)
  const current = hasDraft ? draft[key] : field.value
  const invalid =
    field.kind === 'number' &&
    hasDraft &&
    !(typeof current === 'number' && Number.isFinite(current))
  let control: ReactNode
  if (field.kind === 'boolean') {
    control = (
      <Checkbox
        checked={current === true}
        disabled={fieldReadOnly}
        label={field.label}
        onChange={(next) => {
          onEdit(key, next)
        }}
      />
    )
  } else if (field.kind === 'choice') {
    const choices = field.choices ?? []
    const selected = choices.findIndex((choice) => choice === current)
    control = (
      <span className="dsh-setup-control">
        <label htmlFor={id}>{field.label}</label>
        <select
          id={id}
          value={selected === -1 ? '' : String(selected)}
          disabled={fieldReadOnly}
          onChange={(event) => {
            const choice = choices[Number(event.target.value)]
            if (choice !== undefined) onEdit(key, choice)
          }}
        >
          {choices.map((choice, index) => (
            <option key={`${typeof choice}:${String(choice)}`} value={String(index)}>
              {String(choice)}
            </option>
          ))}
        </select>
      </span>
    )
  } else if (field.kind === 'number') {
    control = (
      <span className="dsh-setup-control">
        <label htmlFor={id}>{field.label}</label>
        <Input
          id={id}
          type="number"
          value={current === undefined ? '' : String(current)}
          min={field.min}
          max={field.max}
          step={field.step}
          disabled={fieldReadOnly}
          aria-invalid={invalid ? 'true' : undefined}
          onChange={(event) => {
            const text = event.target.value.trim()
            onEdit(key, text === '' ? undefined : Number(text))
          }}
        />
        {invalid ? (
          <p className="dsh-setup-error" role="alert">
            {t('formInvalidNumber')}
          </p>
        ) : null}
      </span>
    )
  } else {
    control = (
      <span className="dsh-setup-control">
        <label htmlFor={id}>{field.label}</label>
        <Input
          id={id}
          type="text"
          value={typeof current === 'string' ? current : valueText(current)}
          disabled={fieldReadOnly}
          onChange={(event) => {
            onEdit(key, event.target.value)
          }}
        />
      </span>
    )
  }
  return (
    <div className="dsh-setup-field">
      {control}
      {field.disabled ? <p className="dsh-setup-hint">{t('formDisabled')}</p> : null}
      <FieldMeta t={t} field={field} />
    </div>
  )
}

/** The profile-file-only note. */
export function FileOnlyNote(props: { readonly t: Translate }): ReactNode {
  return (
    <section className="dsh-setup-file-only" aria-labelledby="dsh-setup-file-only-title">
      <h3 id="dsh-setup-file-only-title">{props.t('fileOnlyTitle')}</h3>
      <p className="dsh-setup-hint">{props.t('fileOnlyIntro')}</p>
      <ul>
        {FILE_ONLY_KEYS.map((key) => (
          <li key={key}>{props.t(key)}</li>
        ))}
      </ul>
    </section>
  )
}

/** Configured secret paths inside read-only containers that no control renders. */
function hiddenConfiguredSecrets(row: SettingsRow): readonly SecretView[] {
  const rendered = new Set<string>()
  const collect = (fields: readonly FieldModel[]): void => {
    for (const field of fields) {
      if (field.secret) rendered.add(pathKey(field.path))
      else collect(field.children ?? [])
    }
  }
  collect(row.model.fields)
  return row.secrets.filter((secret) => secret.set && !rendered.has(pathKey(secret.path)))
}

/** One row's generated form, its value-reset semantics, and its actions. */
export function RowForm(props: {
  readonly t: Translate
  readonly row: SettingsRow
  readonly draft: Readonly<Record<string, unknown>>
  readonly notice?: FormNotice
  readonly busy: boolean
  readonly readOnly: boolean
  /** A write for this row is in flight; its controls must not change. */
  readonly editingDisabled?: boolean
  readonly onEdit: (key: string, value: unknown) => void
  readonly onDiscard: () => void
  readonly onSave: () => void
  readonly onReset: () => void
}): ReactNode {
  const { t, row, draft, notice, busy, readOnly } = props
  const controlsReadOnly = readOnly || props.editingDisabled === true
  let dirty = false
  let invalid = false
  for (const field of row.model.editable) {
    const key = pathKey(field.path)
    if (!Object.hasOwn(draft, key)) continue
    const value = draft[key]
    if (field.kind === 'number' && !(typeof value === 'number' && Number.isFinite(value))) {
      invalid = true
      continue
    }
    if (!sameScalar(field, value)) dirty = true
  }
  const resettable = resetPaths(row).length > 0
  const hiddenSecrets = hiddenConfiguredSecrets(row)
  return (
    <section className="dsh-setup-form" aria-labelledby={`dsh-setup-row-${row.id}`}>
      <header>
        <h2 id={`dsh-setup-row-${row.id}`}>{row.name}</h2>
        <p className="dsh-setup-hint">
          <code>{row.id}</code>
        </p>
      </header>
      {readOnly ? (
        <p className="dsh-setup-notice" role="note">
          {t('readOnly')}
        </p>
      ) : null}
      {row.model.expressions > 0 ? (
        <p className="dsh-setup-notice" role="note">
          {t('formExpressions', { count: row.model.expressions })}
        </p>
      ) : null}
      {row.model.unsupported > 0 ? (
        <p className="dsh-setup-notice" role="note">
          {t('formUnsupported', { count: row.model.unsupported })}
        </p>
      ) : null}
      {row.model.fields.map((field) => (
        <FieldControl
          key={pathKey(field.path)}
          t={t}
          rowId={row.id}
          field={field}
          draft={draft}
          readOnly={controlsReadOnly}
          onEdit={props.onEdit}
        />
      ))}
      {hiddenSecrets.length === 0 ? null : (
        <div className="dsh-setup-readonly" data-kind="secret">
          <span className="dsh-setup-label">{t('formNestedSecrets')}</span>
          <ul>
            {hiddenSecrets.map((secret) => (
              <li key={pathKey(secret.path)}>
                <code>{secret.path.join('.')}</code> {t('formSecretConfigured')}
              </li>
            ))}
          </ul>
          <p className="dsh-setup-hint">{t('formSecretHint')}</p>
        </div>
      )}
      <p className="dsh-setup-reset-note">{t('formResetNote')}</p>
      <p className="dsh-setup-reset-note">{t('formResetDefaultNote')}</p>
      <div className="dsh-setup-actions">
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={!dirty || invalid || busy || readOnly}
          onClick={props.onSave}
        >
          {busy ? t('formSaving') : t('formSave')}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!resettable || busy || readOnly}
          onClick={props.onReset}
        >
          {busy ? t('formResetting') : t('formReset')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!dirty || busy}
          onClick={props.onDiscard}
        >
          {t('formDiscard')}
        </Button>
      </div>
      {notice === undefined ? null : (
        <p
          className={`dsh-setup-result dsh-setup-result-${notice.tone}`}
          role={notice.tone === 'success' ? 'status' : 'alert'}
        >
          {notice.text}
        </p>
      )}
    </section>
  )
}

/** The list of setup rows. */
export function SettingsList(props: {
  readonly t: Translate
  readonly rows: readonly SettingsRow[]
  readonly selected?: string
  readonly onSelect: (id: string) => void
}): ReactNode {
  return (
    <ul className="dsh-setup-list" aria-label={props.t('rowsLabel')}>
      {props.rows.map((row) => (
        <li key={row.id}>
          <button
            type="button"
            className="dsh-setup-row"
            aria-current={row.id === props.selected ? 'true' : undefined}
            aria-label={props.t('rowLabel', { name: row.name })}
            onClick={() => {
              props.onSelect(row.id)
            }}
          >
            <span className="dsh-setup-row-name">{row.name}</span>
            {row.model.hasExplicit ? (
              <span className="dsh-setup-badge">{props.t('explicit')}</span>
            ) : null}
            <code className="dsh-setup-row-id">{row.id}</code>
          </button>
        </li>
      ))}
    </ul>
  )
}

/** The import report, one line per named row. */
export function ImportReport(props: {
  readonly t: Translate
  readonly state: ImportState
}): ReactNode {
  if (!props.state.ok) {
    return (
      <p className="dsh-setup-result dsh-setup-result-error" role="alert">
        {props.t('importInvalid', { reason: props.state.text })}
      </p>
    )
  }
  const report = props.state.value
  if (!report.ok) {
    return (
      <p className="dsh-setup-result dsh-setup-result-error" role="alert">
        {props.t('importInvalid', { reason: report.reason })}
      </p>
    )
  }
  const label: Record<string, string> = {
    applied: 'importApplied',
    unchanged: 'importUnchanged',
    missing: 'importMissing',
    rejected: 'importRejected',
    unconfirmed: 'importUnconfirmed',
  }
  return (
    <section className="dsh-setup-import-report" aria-label={props.t('importReport')}>
      <h3>{props.t('importReport')}</h3>
      <ul>
        {report.results.map((result) => (
          <li key={result.id} data-status={result.status}>
            <code>{result.id}</code> {props.t(label[result.status] ?? 'importRejected')}
            {result.classification === undefined
              ? null
              : ` (${props.t(result.classification === 'conflict' ? 'importConflict' : 'importRefused')})`}
            {result.reason === undefined ? null : `: ${result.reason}`}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** One hidden download of the deterministic export. */
function download(text: string): void {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = EXPORT_FILENAME
  anchor.click()
  URL.revokeObjectURL(url)
}

/**
 * Render the `DSH setup` section: rows, the selected form, export, and import.
 * @param props - the section copy, the settings services, and the mirror hook.
 * @returns the settings section element tree.
 */
export function SettingsPage(props: SettingsPageProps): ReactNode {
  const { t, configForms } = props
  const snapshot = props.useSettings((value) => value)
  const view: SettingsView = settingsView(snapshot)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | undefined>(undefined)
  const [drafts, setDrafts] = useState<DraftsByRow>({})
  const [notices, setNotices] = useState<Readonly<Record<string, FormNotice>>>({})
  const [busy, setBusy] = useState(false)
  const [pendingRow, setPendingRow] = useState<string | undefined>(undefined)
  const [exportNotice, setExportNotice] = useState<string | undefined>(undefined)
  const [importState, setImportState] = useState<ImportState | undefined>(undefined)

  const rows = view.rows.filter((row) => matchesQuery(row, query))
  const row = rows.find((candidate) => candidate.id === selected)

  const setNotice = (id: string, notice: FormNotice | undefined): void => {
    setNotices((previous) => {
      const next = { ...previous }
      if (notice === undefined) delete next[id]
      else next[id] = notice
      return next
    })
  }
  const clearDrafts = (id: string): void => {
    setDrafts((previous) => {
      const next = { ...previous }
      delete next[id]
      return next
    })
  }
  /**
   * Attribute a revision increment to Reset only when the reset paths actually
   * reached their inherited values; otherwise an external writer may own the
   * new revision, so the retained draft keeps its original fence.
   */
  const confirmedResetRevision = (
    target: SettingsRow,
    previous: number,
    paths: readonly (readonly string[])[],
  ): number | undefined => {
    // If every reset path already held its inherited value, Reset could have
    // succeeded without advancing the revision; a boolean ack cannot tell who
    // moved it, so the retained draft keeps its original fence.
    const couldBeNoop = paths.every((path) =>
      Object.is(getPath(target.user, path), getPath(target.base, path)),
    )
    if (paths.length === 0 || couldBeNoop) return undefined
    const snapshot = configForms.get(target.id).getSnapshot()
    if (snapshot.revision !== previous + 1) return undefined
    if (snapshot.user === undefined && snapshot.base === undefined) return undefined
    const applied = paths.every((path) => {
      // The Host may drop the stored override; absence still means the field
      // now resolves to its inherited value.
      const effective = hasPath(snapshot.user, path)
        ? getPath(snapshot.user, path)
        : getPath(snapshot.base, path)
      return Object.is(effective, getPath(snapshot.base, path))
    })
    return applied ? snapshot.revision : undefined
  }
  /**
   * Drop only the values this write submitted; newer edits stay staged. A
   * retained sibling draft keeps its original fence unless the reset revision
   * is attributable, so an ambiguous increment leads to a reconciling conflict.
   */
  const clearSubmitted = (
    id: string,
    submitted: Readonly<Record<string, unknown>>,
    confirmed?: number,
  ): void => {
    setDrafts((previous) => {
      const current = previous[id]
      if (current === undefined) return previous
      const remaining = { ...current.values }
      for (const [key, value] of Object.entries(submitted)) {
        if (Object.hasOwn(remaining, key) && Object.is(remaining[key], value)) delete remaining[key]
      }
      const next = { ...previous }
      if (Object.keys(remaining).length === 0) delete next[id]
      else next[id] = { revision: confirmed ?? current.revision, values: remaining }
      return next
    })
  }

  const save = async (target: SettingsRow): Promise<void> => {
    const draft = drafts[target.id]
    const submitted = draft?.values ?? {}
    setBusy(true)
    setPendingRow(target.id)
    try {
      const captured = { ...target, revision: draft?.revision ?? target.revision }
      const outcome = await saveRow(configForms, captured, submitted)
      setNotice(target.id, outcomeNotice(t, outcome, 'save'))
      if (outcome.kind === 'saved') {
        clearSubmitted(target.id, submitted)
      }
    } finally {
      setBusy(false)
      setPendingRow(undefined)
    }
  }

  const reset = async (target: SettingsRow): Promise<void> => {
    // Reset clears the reset-path drafts present when it starts; every sibling
    // draft stays and is rebound only to an attributable reset revision.
    const paths = resetPaths(target)
    const draft = drafts[target.id]
    const submitted: Record<string, unknown> = {}
    if (draft !== undefined) {
      for (const path of paths) {
        const key = pathKey(path)
        if (Object.hasOwn(draft.values, key)) submitted[key] = draft.values[key]
      }
    }
    // Reset must not use a newer mirrored row while a draft predates that write.
    const revision = draft?.revision ?? target.revision
    setBusy(true)
    setPendingRow(target.id)
    try {
      const outcome = await resetRow(configForms, { ...target, revision })
      setNotice(target.id, outcomeNotice(t, outcome, 'reset'))
      if (outcome.kind === 'saved') {
        clearSubmitted(target.id, submitted, confirmedResetRevision(target, revision, paths))
      }
    } finally {
      setBusy(false)
      setPendingRow(undefined)
    }
  }

  const exportAll = (): void => {
    if (!view.canExport) return
    const result = exportDocument(view)
    setExportNotice(
      result.empty
        ? result.excluded === 0
          ? t('exportEmpty')
          : t('exportEmptyExcluded', { count: result.excluded })
        : t('exportDone', { count: result.excluded }),
    )
    download(result.text)
  }

  const importFile = async (file: File | undefined): Promise<void> => {
    if (file === undefined) {
      setImportState({ ok: false, text: t('importMissingFile') })
      return
    }
    setBusy(true)
    try {
      let text: string
      try {
        text = await file.text()
      } catch {
        setImportState({ ok: false, text: t('importUnreadable') })
        return
      }
      // The preview may have aged while the file was read. Always import from
      // the mirror's current snapshot, never the one captured at selection.
      const describe = configForms.describe()
      let snapshot = describe.getSnapshot()
      if (snapshot.view !== undefined && !snapshot.view.writable) {
        setImportState({ ok: false, text: t('importReadOnly') })
        return
      }
      if (snapshot.view === undefined) {
        setImportState({ ok: false, text: t('importStale') })
        return
      }
      if (snapshot.error !== null) {
        // Writing revisions from a stale snapshot can overwrite a newer row;
        // require a successful fresh read before applying the file.
        const load = describe.load
        let refreshed = false
        if (typeof load === 'function') {
          try {
            await load.call(describe)
          } catch {
            refreshed = false
          }
          snapshot = describe.getSnapshot()
          refreshed = snapshot.error === null && snapshot.view !== undefined
        }
        if (!refreshed) {
          setImportState({ ok: false, text: t('importStale') })
          return
        }
      }
      if (snapshot.view === undefined) {
        setImportState({ ok: false, text: t('importStale') })
        return
      }
      if (!snapshot.view.writable) {
        setImportState({ ok: false, text: t('importReadOnly') })
        return
      }
      const outcome = await importSettings(configForms, settingsView(snapshot).knownRows, text)
      setImportState({ ok: true, value: outcome })
      // Import applies only the values it names; a draft is an unsubmitted edit
      // and stays visible for every row, applied or not.
    } finally {
      setBusy(false)
    }
  }

  let body: ReactNode
  if (view.error !== null && !view.canExport && view.status !== 'loading') {
    body = (
      <div className="dsh-setup-result dsh-setup-result-error" role="alert">
        <p>{t('error', { message: view.error })}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void configForms.describe().ensure()
          }}
        >
          {t('retry')}
        </Button>
      </div>
    )
  } else if (view.status === 'loading' || (view.status === 'idle' && view.rows.length === 0)) {
    body = (
      <p className="dsh-setup-state" role="status">
        {t('loading')}
      </p>
    )
  } else if (view.rows.length === 0) {
    body = <p className="dsh-setup-state">{t('listEmpty')}</p>
  } else {
    body = (
      <>
        <div className="dsh-setup-search">
          <label htmlFor="dsh-setup-search">{t('searchLabel')}</label>
          <Input
            id="dsh-setup-search"
            type="search"
            value={query}
            placeholder={t('searchPlaceholder')}
            onChange={(event) => {
              setQuery(event.target.value)
            }}
          />
        </div>
        {rows.length === 0 ? (
          <p className="dsh-setup-state">{t('noMatch')}</p>
        ) : (
          <SettingsList
            t={t}
            rows={rows}
            {...(row === undefined ? {} : { selected: row.id })}
            onSelect={setSelected}
          />
        )}
        {row === undefined ? null : (
          <RowForm
            t={t}
            row={row}
            draft={drafts[row.id]?.values ?? {}}
            {...(notices[row.id] === undefined ? {} : { notice: notices[row.id] })}
            busy={busy}
            readOnly={!view.writable}
            editingDisabled={pendingRow === row.id}
            onEdit={(key, value) => {
              setDrafts((previous) => {
                // The first edit captures the revision it started from; a later
                // mirror update must not silently rebase the draft.
                const current = previous[row.id] ?? { revision: row.revision, values: {} }
                return {
                  ...previous,
                  [row.id]: {
                    revision: current.revision,
                    values: { ...current.values, [key]: value },
                  },
                }
              })
            }}
            onDiscard={() => {
              clearDrafts(row.id)
              setNotice(row.id, undefined)
            }}
            onSave={() => {
              void save(row)
            }}
            onReset={() => {
              void reset(row)
            }}
          />
        )}
      </>
    )
  }

  return (
    <div className="dsh-setup-section">
      <h2>{t('title')}</h2>
      <p className="dsh-setup-intro">{t('intro')}</p>
      {view.writable ? null : (
        <p className="dsh-setup-notice" role="note">
          {t('readOnly')}
        </p>
      )}
      <div className="dsh-setup-page-actions">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!view.canExport}
          onClick={exportAll}
        >
          {t('exportButton')}
        </Button>
        <span className="dsh-setup-control">
          <label htmlFor="dsh-setup-import">{t('importButton')}</label>
          <input
            id="dsh-setup-import"
            type="file"
            accept="application/json,.json"
            disabled={!view.writable || busy}
            onChange={(event) => {
              const file = event.target.files?.[0]
              // Clearing the value lets the same file be selected again and
              // fire a fresh change event for a required re-import.
              event.target.value = ''
              void importFile(file)
            }}
          />
        </span>
      </div>
      {view.stale ? (
        <p className="dsh-setup-notice" role="note">
          {t('exportStale')}
        </p>
      ) : null}
      <p className="dsh-setup-hint">{t('importHint')}</p>
      {exportNotice === undefined ? null : (
        <p className="dsh-setup-result dsh-setup-result-success" role="status">
          {exportNotice}
        </p>
      )}
      {importState === undefined ? null : <ImportReport t={t} state={importState} />}
      {body}
      <FileOnlyNote t={t} />
    </div>
  )
}
