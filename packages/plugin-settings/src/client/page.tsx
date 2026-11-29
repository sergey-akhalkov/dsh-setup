/**
 * The `DSH setup` Settings section: every setup-owned row the settings mirror
 * exposes, grouped into rows with live fields and rows that stay in the
 * profile file. Lives rows render their schema-generated fields inline; the
 * page never claims more than the Host can do.
 *
 * Export writes only portable explicit values; import applies values and never
 * removes one. Reset is a value reset — the profile row itself is not removed.
 */

import { Button, Checkbox, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ReactNode } from 'react'
import { useRef, useState } from 'react'
import {
  type ConfigFormsLike,
  type ImportOutcome,
  type ImportRowResult,
  importSettings,
  resetRow,
  saveRow,
  type WriteOutcome,
} from './actions.ts'
import type { Translate } from './locale.ts'
import {
  type FieldModel,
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
  'fileOnlyCheckpointMaxBlocks',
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

/** How a row's values are managed, shown as its status chip. */
type RowStatus = 'editable' | 'readonly' | 'file'

/** One row's staged values with the facts the footer needs. */
interface StagedRow {
  readonly row: SettingsRow
  readonly values: Readonly<Record<string, unknown>>
  /** At least one staged path differs from the effective value. */
  readonly changed: boolean
  /** A changed number is not finite. */
  readonly invalid: boolean
}

/** One staged row an apply could not save, kept for the global status. */
interface FailedRow {
  readonly id: string
  readonly name: string
}

/** The import status labels, in report order. */
const IMPORT_LABEL: Readonly<Record<ImportRowResult['status'], string>> = {
  applied: 'importApplied',
  unchanged: 'importUnchanged',
  missing: 'importMissing',
  rejected: 'importRejected',
  unconfirmed: 'importUnconfirmed',
}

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
      <fieldset className="dsh-setup-fieldset" disabled={field.disabled}>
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
    !sameScalar(field, current) &&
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
          {selected === -1 ? (
            <option value="" disabled>
              {t('formChoiceNone')}
            </option>
          ) : null}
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
          value={
            typeof current === 'string' ? current : current === undefined ? '' : valueText(current)
          }
          placeholder={current === undefined ? t('formInheritingNone') : undefined}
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

/** The profile-file-only note: the categories that stay in the profile layer. */
export function FileOnlyNote(props: { readonly t: Translate }): ReactNode {
  return (
    <section className="dsh-setup-file-only">
      <p className="dsh-setup-hint">{props.t('fileOnlyIntro')}</p>
      <ul aria-label={props.t('fileOnlyTitle')}>
        {FILE_ONLY_KEYS.map((key) => (
          <li key={key}>{props.t(key)}</li>
        ))}
      </ul>
    </section>
  )
}

/** The collapsible profile-file section: its cards, then the category guidance. */
export function FileOnlyGroup(props: {
  readonly t: Translate
  readonly count?: number
  readonly open?: boolean
  readonly children?: ReactNode
}): ReactNode {
  return (
    <details className="dsh-setup-file-group" open={props.open}>
      <summary className="dsh-setup-file-summary">
        <span>{props.t('groupFile')}</span>
        {props.count === undefined || props.count === 0 ? null : (
          <span className="dsh-setup-count">{props.count}</span>
        )}
      </summary>
      <p className="dsh-setup-hint">{props.t('groupFileHint')}</p>
      {props.children}
      <FileOnlyNote t={props.t} />
    </details>
  )
}

/** The field a draft key points at, across rendered groups. */
function findField(fields: readonly FieldModel[], key: string): FieldModel | undefined {
  for (const field of fields) {
    if (pathKey(field.path) === key) return field
    const child = findField(field.children ?? [], key)
    if (child !== undefined) return child
  }
  return undefined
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

/** Compare one row's draft with its current effective values. */
function stagedRow(row: SettingsRow, draft: RowDraft | undefined): StagedRow | undefined {
  if (draft === undefined) return undefined
  let changed = false
  let invalid = false
  for (const field of row.model.editable) {
    const key = pathKey(field.path)
    if (!Object.hasOwn(draft.values, key)) continue
    const value = draft.values[key]
    // The same unchanged check gates validation, so a cleared optional number
    // that is already absent cannot block a sibling write.
    if (sameScalar(field, value)) continue
    changed = true
    if (field.kind === 'number' && !(typeof value === 'number' && Number.isFinite(value))) {
      invalid = true
    }
  }
  return { row, values: draft.values, changed, invalid }
}

/** Whether a listed row currently accepts editable values. */
function rowStatus(row: SettingsRow, writable: boolean): RowStatus {
  if (row.model.editable.length === 0) return 'readonly'
  return writable ? 'editable' : 'readonly'
}

/** The status chip text for one row. */
function statusLabel(t: Translate, status: RowStatus): string {
  if (status === 'editable') return t('statusEditable')
  if (status === 'readonly') return t('statusReadOnly')
  return t('statusFile')
}

/** Why a listed row is read-only; `undefined` when it is editable. */
function readOnlyReason(t: Translate, row: SettingsRow): string | undefined {
  if (row.model.editable.length > 0) return undefined
  if (row.model.expressions > 0) return t('rowReasonExpressions')
  return t('rowReasonUnsupported')
}

/** Why a known row stays in the profile file. */
function fileReason(t: Translate, row: SettingsRow): string {
  if (row.secrets.some((secret) => secret.path.length === 0)) return t('rowReasonSecret')
  if (row.model.expressions > 0) return t('rowReasonExpressions')
  return t('rowFileReason')
}

/** One row with live fields: header, status, fields, per-row reset. */
export function RowCard(props: {
  readonly t: Translate
  readonly row: SettingsRow
  readonly draft: Readonly<Record<string, unknown>>
  readonly dirty: boolean
  readonly notice?: FormNotice
  readonly busy: boolean
  readonly readOnly: boolean
  readonly onEdit: (key: string, value: unknown) => void
  readonly onReset: () => void
}): ReactNode {
  const { t, row, draft, busy, readOnly } = props
  const status = rowStatus(row, !readOnly)
  const controlsReadOnly = readOnly || busy
  const resettable = resetPaths(row).length > 0
  const hiddenSecrets = hiddenConfiguredSecrets(row)
  const reason = readOnlyReason(t, row)
  return (
    <article
      className="dsh-setup-card"
      data-status={status}
      data-dirty={props.dirty || undefined}
      aria-labelledby={`dsh-setup-row-${row.id}`}
    >
      <header className="dsh-setup-card-head">
        <div className="dsh-setup-card-title">
          <h4 id={`dsh-setup-row-${row.id}`}>{row.name}</h4>
          <code className="dsh-setup-row-id" title={row.id}>
            {row.id}
          </code>
        </div>
        <div className="dsh-setup-chips">
          <span className="dsh-setup-chip" data-status={status}>
            {statusLabel(t, status)}
          </span>
          {row.model.hasExplicit ? <span className="dsh-setup-chip">{t('explicit')}</span> : null}
          {props.dirty ? (
            <span className="dsh-setup-chip" data-tone="warn">
              {t('unsaved')}
            </span>
          ) : null}
        </div>
      </header>
      <p className="dsh-setup-hint">
        {readOnly ? t('readOnly') : status === 'editable' ? t('rowLiveDescription') : reason}
      </p>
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
      {row.model.fields.length === 0 ? null : (
        <div className="dsh-setup-fields">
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
        </div>
      )}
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
      <div className="dsh-setup-row-actions">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!resettable || busy || readOnly}
          title={resettable ? undefined : t('formResetNothing')}
          onClick={props.onReset}
        >
          {t('formReset')}
        </Button>
      </div>
      {props.notice === undefined ? null : (
        <p
          className={`dsh-setup-result dsh-setup-result-${props.notice.tone}`}
          role={props.notice.tone === 'success' ? 'status' : 'alert'}
        >
          {props.notice.text}
        </p>
      )}
      <details className="dsh-setup-help">
        <summary>{t('rowResetHelp')}</summary>
        <p className="dsh-setup-reset-note">{t('formResetNote')}</p>
        <p className="dsh-setup-reset-note">{t('formResetDefaultNote')}</p>
      </details>
    </article>
  )
}

/** One known row without live fields: name, id, status, and its reason. */
export function FileRowCard(props: {
  readonly t: Translate
  readonly row: SettingsRow
}): ReactNode {
  const { t, row } = props
  // A root secret stays marker-free; a configured secret nested inside a
  // read-only container is a presence marker only, never a value.
  const nestedSecrets = hiddenConfiguredSecrets(row).filter((secret) => secret.path.length > 0)
  return (
    <article
      className="dsh-setup-card dsh-setup-card-file"
      data-status="file"
      aria-labelledby={`dsh-setup-file-${row.id}`}
    >
      <header className="dsh-setup-card-head">
        <div className="dsh-setup-card-title">
          <h4 id={`dsh-setup-file-${row.id}`}>{row.name}</h4>
          <code className="dsh-setup-row-id" title={row.id}>
            {row.id}
          </code>
        </div>
        <div className="dsh-setup-chips">
          <span className="dsh-setup-chip" data-status="file">
            {t('statusFile')}
          </span>
          {row.model.hasExplicit ? <span className="dsh-setup-chip">{t('explicit')}</span> : null}
        </div>
      </header>
      <p className="dsh-setup-hint">{fileReason(t, row)}</p>
      {nestedSecrets.length === 0 ? null : (
        <div className="dsh-setup-readonly" data-kind="secret">
          <span className="dsh-setup-label">{t('formNestedSecrets')}</span>
          <ul>
            {nestedSecrets.map((secret) => (
              <li key={pathKey(secret.path)}>
                <code>{secret.path.join('.')}</code> {t('formSecretConfigured')}
              </li>
            ))}
          </ul>
          <p className="dsh-setup-hint">{t('formSecretHint')}</p>
        </div>
      )}
    </article>
  )
}

/** The import result: counts plus every row that needs attention. */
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
  const counts: Record<ImportRowResult['status'], number> = {
    applied: 0,
    unchanged: 0,
    missing: 0,
    rejected: 0,
    unconfirmed: 0,
  }
  for (const result of report.results) counts[result.status] += 1
  const attention = report.results.filter(
    (result) => result.status !== 'applied' && result.status !== 'unchanged',
  )
  return (
    <section className="dsh-setup-import-report" aria-label={props.t('importReport')}>
      <h3>{props.t('importReport')}</h3>
      <p className="dsh-setup-import-summary" role="status">
        {(Object.keys(IMPORT_LABEL) as ImportRowResult['status'][])
          .map((status) => `${props.t(IMPORT_LABEL[status])}: ${counts[status]}`)
          .join(' · ')}
      </p>
      {report.results.length === 0 ? (
        <p className="dsh-setup-hint">{props.t('importNoRows')}</p>
      ) : null}
      {attention.length === 0 ? (
        report.results.length === 0 ? null : (
          <p className="dsh-setup-hint">{props.t('importAllClean')}</p>
        )
      ) : (
        <ul className="dsh-setup-import-results">
          {attention.map((result) => (
            <li key={result.id} data-status={result.status}>
              <code>{result.id}</code>{' '}
              <span className="dsh-setup-chip" data-status={result.status}>
                {props.t(IMPORT_LABEL[result.status])}
              </span>
              {result.classification === undefined
                ? null
                : ` (${props.t(result.classification === 'conflict' ? 'importConflict' : 'importRefused')})`}
              {result.reason === undefined ? null : `: ${result.reason}`}
            </li>
          ))}
        </ul>
      )}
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
 * Render the `DSH setup` section: every setup row, grouped, with the primary
 * Apply action in a sticky footer.
 * @param props - the section copy, the settings services, and the mirror hook.
 * @returns the settings section element tree.
 */
export function SettingsPage(props: SettingsPageProps): ReactNode {
  const { t, configForms } = props
  const snapshot = props.useSettings((value) => value)
  const view: SettingsView = settingsView(snapshot)
  const [query, setQuery] = useState('')
  const [drafts, setDrafts] = useState<DraftsByRow>({})
  const [notices, setNotices] = useState<Readonly<Record<string, FormNotice>>>({})
  const [busy, setBusy] = useState(false)
  const [pendingRow, setPendingRow] = useState<string | undefined>(undefined)
  const [exportNotice, setExportNotice] = useState<string | undefined>(undefined)
  const [importState, setImportState] = useState<ImportState | undefined>(undefined)
  const [chosenFile, setChosenFile] = useState<string | undefined>(undefined)
  const [lastApplied, setLastApplied] = useState<string | undefined>(undefined)
  const [failed, setFailed] = useState<readonly FailedRow[]>([])
  const fileInput = useRef<HTMLInputElement | null>(null)

  const fileRows = view.knownRows.filter(
    (candidate) => !view.rows.some((live) => live.id === candidate.id),
  )
  const filteredLive = view.rows.filter((row) => matchesQuery(row, query))
  const filteredFile = fileRows.filter((row) => matchesQuery(row, query))
  const totalRows = view.rows.length + fileRows.length
  const shown = filteredLive.length + filteredFile.length
  const staged = view.rows
    .map((row) => stagedRow(row, drafts[row.id]))
    .filter((entry): entry is StagedRow => entry !== undefined)
  const active = staged.filter((entry) => entry.changed)
  const invalid = active.filter((entry) => entry.invalid)
  const dirtyCount = active.length
  const pendingName =
    pendingRow === undefined
      ? undefined
      : (view.rows.find((row) => row.id === pendingRow)?.name ?? pendingRow)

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
  /** Drop only the values this write submitted; newer edits stay staged. */
  const clearSubmitted = (id: string, submitted: Readonly<Record<string, unknown>>): void => {
    setDrafts((previous) => {
      const current = previous[id]
      if (current === undefined) return previous
      const remaining = { ...current.values }
      for (const [key, value] of Object.entries(submitted)) {
        if (Object.hasOwn(remaining, key) && Object.is(remaining[key], value)) delete remaining[key]
      }
      const next = { ...previous }
      if (Object.keys(remaining).length === 0) delete next[id]
      else next[id] = { ...current, values: remaining }
      return next
    })
  }

  /** Stage one field; returning to the effective value drops the staged path. */
  const edit = (row: SettingsRow, key: string, value: unknown): void => {
    const field = findField(row.model.fields, key)
    setDrafts((previous) => {
      const current = previous[row.id]
      const clearedAbsent =
        field !== undefined &&
        field.kind === 'number' &&
        value === undefined &&
        (field.value === undefined || field.value === null)
      if (field !== undefined && (clearedAbsent || sameScalar(field, value))) {
        // Reverting to the effective value is not a staged change; a stale
        // revision must not stay attached to the next edit.
        if (current === undefined) return previous
        const values = { ...current.values }
        delete values[key]
        const next = { ...previous }
        if (Object.keys(values).length === 0) delete next[row.id]
        else next[row.id] = { revision: current.revision, values }
        return next
      }
      // The first edit captures the revision it started from; a later mirror
      // update must not silently rebase the draft.
      const base = current ?? { revision: row.revision, values: {} }
      return {
        ...previous,
        [row.id]: {
          revision: base.revision,
          values: { ...base.values, [key]: value },
        },
      }
    })
  }

  /** Apply every changed row, one atomic revision-fenced write per row. */
  const applyAll = async (): Promise<void> => {
    if (busy || !view.writable || invalid.length > 0 || active.length === 0) return
    setBusy(true)
    setFailed([])
    let applied = 0
    let blocked = false
    const failures: FailedRow[] = []
    try {
      for (const entry of active) {
        // The profile can turn read-only while earlier rows are still writing.
        // Recheck before each mutation: completed rows keep their result, and
        // every later row keeps its draft with no write.
        if (blocked || !configForms.get(entry.row.id).getSnapshot().writable) {
          blocked = true
          setNotice(entry.row.id, { tone: 'error', text: t('applyReadOnly') })
          failures.push({ id: entry.row.id, name: entry.row.name })
          continue
        }
        setPendingRow(entry.row.id)
        const captured = {
          ...entry.row,
          revision: drafts[entry.row.id]?.revision ?? entry.row.revision,
        }
        const outcome = await saveRow(configForms, captured, entry.values)
        setNotice(entry.row.id, outcomeNotice(t, outcome, 'save'))
        if (outcome.kind === 'saved') {
          clearSubmitted(entry.row.id, entry.values)
          applied += 1
        } else if (outcome.kind !== 'noop') {
          // The row keeps its draft; the global status names it even when the
          // current search filter hides its card.
          failures.push({ id: entry.row.id, name: entry.row.name })
        }
      }
    } finally {
      setBusy(false)
      setPendingRow(undefined)
    }
    setFailed(failures)
    if (applied > 0) setLastApplied(t('statusApplied', { count: applied }))
  }

  const reset = async (target: SettingsRow): Promise<void> => {
    // A confirmed reset discards the row's unsaved drafts; the refreshed mirror
    // is the source of truth afterwards. Refused resets keep them.
    const revision = drafts[target.id]?.revision ?? target.revision
    setBusy(true)
    setPendingRow(target.id)
    try {
      const outcome = await resetRow(configForms, { ...target, revision })
      setNotice(target.id, outcomeNotice(t, outcome, 'reset'))
      if (outcome.kind === 'saved') {
        clearDrafts(target.id)
        // A successful reset is the row's resolution; drop its stale failure.
        setFailed((previous) => previous.filter((failure) => failure.id !== target.id))
      }
    } finally {
      setBusy(false)
      setPendingRow(undefined)
    }
  }

  const discardAll = (): void => {
    // A profile that turned read-only keeps every staged draft: Discard is a
    // write-adjacent action and the disabled button is only a visual guard.
    if (busy || !view.writable || staged.length === 0) return
    setDrafts({})
    setNotices({})
    setFailed([])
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

  let content: ReactNode
  if (view.error !== null && !view.canExport && view.status !== 'loading') {
    content = (
      <div className="dsh-setup-state" role="alert">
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
  } else if (view.status === 'loading' || (view.status === 'idle' && totalRows === 0)) {
    content = (
      <div className="dsh-setup-state" role="status">
        <p>{t('loading')}</p>
        <p className="dsh-setup-hint">{t('loadingHint')}</p>
      </div>
    )
  } else if (totalRows === 0) {
    content = (
      <>
        <div className="dsh-setup-state" role="status">
          <p>{t('listEmpty')}</p>
        </div>
        <FileOnlyGroup t={t} />
      </>
    )
  } else {
    content = (
      <>
        <div className="dsh-setup-search">
          <label htmlFor="dsh-setup-search">{t('searchLabel')}</label>
          <Input
            id="dsh-setup-search"
            type="search"
            value={query}
            placeholder={t('searchPlaceholder')}
            aria-describedby="dsh-setup-search-count"
            onChange={(event) => {
              setQuery(event.target.value)
            }}
          />
          <p className="dsh-setup-count" id="dsh-setup-search-count" role="status">
            {t('searchCount', { shown, total: totalRows })}
          </p>
        </div>
        {shown === 0 ? (
          <div className="dsh-setup-state" role="status">
            <p>{t('noMatch')}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setQuery('')
              }}
            >
              {t('clearSearch')}
            </Button>
          </div>
        ) : (
          <>
            {filteredLive.length === 0 ? null : (
              <section className="dsh-setup-group" aria-labelledby="dsh-setup-group-live">
                <div className="dsh-setup-group-head">
                  <h3 id="dsh-setup-group-live">{t('groupLive')}</h3>
                  <span className="dsh-setup-count">{filteredLive.length}</span>
                </div>
                {filteredLive.some((row) => rowStatus(row, view.writable) === 'editable') ? (
                  <p className="dsh-setup-hint">{t('groupLiveHint')}</p>
                ) : null}
                <div className="dsh-setup-cards">
                  {filteredLive.map((row) => {
                    const entry = staged.find((candidate) => candidate.row.id === row.id)
                    return (
                      <RowCard
                        key={row.id}
                        t={t}
                        row={row}
                        draft={drafts[row.id]?.values ?? {}}
                        dirty={entry?.changed === true}
                        {...(notices[row.id] === undefined ? {} : { notice: notices[row.id] })}
                        busy={busy}
                        readOnly={!view.writable}
                        onEdit={(key, value) => {
                          edit(row, key, value)
                        }}
                        onReset={() => {
                          void reset(row)
                        }}
                      />
                    )
                  })}
                </div>
              </section>
            )}
            {view.rows.length === 0 ? <p className="dsh-setup-hint">{t('listEmpty')}</p> : null}
            <FileOnlyGroup
              t={t}
              count={filteredFile.length}
              open={filteredFile.length > 0 && query.trim() !== '' ? true : undefined}
            >
              {filteredFile.length === 0 ? null : (
                <div className="dsh-setup-cards">
                  {filteredFile.map((row) => (
                    <FileRowCard key={row.id} t={t} row={row} />
                  ))}
                </div>
              )}
            </FileOnlyGroup>
          </>
        )}
      </>
    )
  }

  const hiddenFailures = failed.filter((failure) => {
    const row = view.rows.find((candidate) => candidate.id === failure.id)
    return row !== undefined && !matchesQuery(row, query)
  })
  const firstHiddenFailure = hiddenFailures[0]
  const statusText = busy
    ? pendingName === undefined
      ? t('statusApplying')
      : t('statusApplyingRow', { name: pendingName })
    : failed.length > 0
      ? t('statusApplyFailed', { names: failed.map((failure) => failure.name).join(', ') })
      : dirtyCount > 0
        ? t('statusUnsavedRows', {
            count: dirtyCount,
            names: active.map((entry) => entry.row.name).join(', '),
          })
        : (lastApplied ?? t('statusClean'))
  const footerStatus = busy
    ? t('footerBusy')
    : !view.writable
      ? t('footerReadOnly')
      : failed.length > 0
        ? t('statusApplyFailed', { names: failed.map((failure) => failure.name).join(', ') })
        : invalid.length > 0
          ? t('footerInvalid', { names: invalid.map((entry) => entry.row.name).join(', ') })
          : dirtyCount > 0
            ? t('footerReady', { count: dirtyCount })
            : (lastApplied ?? t('statusClean'))
  const applyDisabled = busy || !view.writable || dirtyCount === 0 || invalid.length > 0

  return (
    <div className="dsh-setup">
      <style>{PAGE_CSS}</style>
      <header className="dsh-setup-head">
        <h2>{t('title')}</h2>
        <p className="dsh-setup-purpose">{t('intro')}</p>
      </header>
      {view.writable ? null : (
        <p className="dsh-setup-banner" role="note">
          {t('readOnly')}
        </p>
      )}
      {view.stale ? (
        <p className="dsh-setup-banner" role="note">
          {t('exportStale')}
        </p>
      ) : null}
      <div className="dsh-setup-toolbar">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!view.canExport}
          onClick={exportAll}
        >
          {t('exportButton')}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!view.writable || busy}
          onClick={() => {
            fileInput.current?.click()
          }}
        >
          {t('importButton')}
        </Button>
        <input
          ref={fileInput}
          id="dsh-setup-import"
          className="dsh-setup-file-input"
          type="file"
          accept="application/json,.json"
          disabled={!view.writable || busy}
          onChange={(event) => {
            const file = event.target.files?.[0]
            // Clearing the value lets the same file be selected again and
            // fire a fresh change event for a required re-import.
            event.target.value = ''
            if (typeof file?.name === 'string' && file.name !== '') setChosenFile(file.name)
            void importFile(file)
          }}
        />
        <p className="dsh-setup-status" role="status">
          {statusText}
        </p>
        {firstHiddenFailure === undefined ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setQuery('')
            }}
          >
            {hiddenFailures.length === 1
              ? t('showFailedRow', { name: firstHiddenFailure.name })
              : t('showFailedRows', { count: hiddenFailures.length })}
          </Button>
        )}
      </div>
      {chosenFile === undefined ? null : (
        <p className="dsh-setup-chosen">{t('importChosen', { name: chosenFile })}</p>
      )}
      <details className="dsh-setup-help">
        <summary>{t('helpTitle')}</summary>
        <p>{t('helpExport')}</p>
        <p>{t('importHint')}</p>
      </details>
      {exportNotice === undefined ? null : (
        <p className="dsh-setup-result dsh-setup-result-success" role="status">
          {exportNotice}
        </p>
      )}
      {importState === undefined ? null : <ImportReport t={t} state={importState} />}
      {content}
      <div className="dsh-setup-footer-spacer" aria-hidden="true" />
      <footer className="dsh-setup-footer">
        <p className="dsh-setup-footer-status" role="status">
          {footerStatus}
        </p>
        <div className="dsh-setup-footer-actions">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy || !view.writable || staged.length === 0}
            onClick={discardAll}
          >
            {t('discardAll')}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={applyDisabled}
            onClick={() => {
              void applyAll()
            }}
          >
            {busy ? t('applying') : t('applyChanges')}
          </Button>
        </div>
      </footer>
    </div>
  )
}

/** Styles are page-owned; every color, radius, and focus ring is a house token. */
export const PAGE_CSS = `
.dsh-setup { display: flex; flex-direction: column; gap: 12px; min-height: 100%; padding: 4px 0 0; color: var(--dsw-alias-label-primary, inherit); }
.dsh-setup-head h2 { margin: 0; font-size: 16px; }
.dsh-setup-purpose { margin: 4px 0 0; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; }
.dsh-setup-banner { margin: 0; padding: 8px 10px; border: 1px dashed var(--dsw-alias-state-warn-primary, #d97706); border-radius: var(--dsw-radius-sm, 8px); font-size: 12px; }
.dsh-setup-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.dsh-setup-status { margin: 0 0 0 auto; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; }
.dsh-setup-chosen { margin: -4px 0 0; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; overflow-wrap: anywhere; }
.dsh-setup-help { border: 1px solid var(--dsw-alias-border-l2, #d6dbe4); border-radius: var(--dsw-radius-sm, 8px); padding: 6px 10px; font-size: 12px; }
.dsh-setup-help summary { cursor: pointer; color: var(--dsw-alias-label-secondary, #8b93a1); font-weight: 500; }
.dsh-setup-help p { margin: 8px 0 0; color: var(--dsw-alias-label-secondary, #8b93a1); line-height: 1.5; }
.dsh-setup-search { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.dsh-setup-search label { font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-secondary, #8b93a1); }
.dsh-setup-search input { min-width: 220px; }
.dsh-setup-count { margin: 0; color: var(--dsw-alias-label-tertiary, #8b93a1); font-size: 12px; white-space: nowrap; }
.dsh-setup-state { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 12px 0; }
.dsh-setup-state p { margin: 0; }
.dsh-setup-empty { margin: 0; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; }
.dsh-setup-group { display: flex; flex-direction: column; gap: 8px; }
.dsh-setup-group-head { display: flex; align-items: baseline; gap: 8px; }
.dsh-setup-group-head h3 { margin: 0; font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--dsw-alias-label-secondary, #8b93a1); }
.dsh-setup-cards { display: flex; flex-direction: column; gap: 10px; }
.dsh-setup-card { border: 1px solid var(--dsw-alias-border-l2, #d6dbe4); border-radius: var(--dsw-radius-md, 10px); background: var(--dsw-alias-bg-layer-1, transparent); padding: 12px; }
.dsh-setup-card[data-dirty] { border-color: var(--dsw-alias-state-warn-primary, #d97706); }
.dsh-setup-card-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px 12px; }
.dsh-setup-card-title { min-width: 0; flex: 1 1 220px; }
.dsh-setup-card-title h4 { margin: 0; font-size: 14px; font-weight: 600; }
.dsh-setup-row-id { display: block; max-width: 100%; overflow: hidden; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; color: var(--dsw-alias-label-tertiary, #8b93a1); text-overflow: ellipsis; white-space: nowrap; }
.dsh-setup-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.dsh-setup-chip { display: inline-block; padding: 0 8px; border: 1px solid var(--dsw-alias-border-l3, #aab3c0); border-radius: 999px; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 11px; line-height: 18px; white-space: nowrap; }
.dsh-setup-chip[data-status="editable"] { border-color: var(--dsw-alias-state-success-primary, #15803d); color: var(--dsw-alias-state-success-primary, #15803d); }
.dsh-setup-chip[data-status="readonly"] { border-style: dashed; }
.dsh-setup-chip[data-status="file"] { border-style: dashed; }
.dsh-setup-chip[data-tone="warn"] { border-color: var(--dsw-alias-state-warn-primary, #d97706); color: var(--dsw-alias-state-warn-primary, #d97706); }
.dsh-setup-hint { margin: 4px 0 0; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; line-height: 1.45; }
.dsh-setup-notice { margin: 8px 0 0; padding: 4px 8px; border-left: 2px solid var(--dsw-alias-border-l3, #aab3c0); color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; }
.dsh-setup-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; margin-top: 12px; }
.dsh-setup-field, .dsh-setup-readonly { display: flex; min-width: 0; flex-direction: column; gap: 4px; }
.dsh-setup-fieldset { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 16px; margin: 0; padding: 8px 12px 12px; border: 1px solid var(--dsw-alias-border-l2, #d6dbe4); border-radius: var(--dsw-radius-sm, 8px); }
.dsh-setup-fieldset legend { grid-column: 1 / -1; padding: 0 4px; font-size: 12px; font-weight: 600; }
.dsh-setup-fieldset > .dsh-setup-hint { grid-column: 1 / -1; }
.dsh-setup-control { display: flex; min-width: 0; flex-direction: column; gap: 4px; }
.dsh-setup-control label, .dsh-setup-label { color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; font-weight: 500; }
.dsh-setup-control select { min-height: 28px; padding: 2px 8px; border: 1px solid var(--dsw-alias-border-l3, #aab3c0); border-radius: var(--dsw-radius-sm, 8px); background: transparent; color: var(--dsw-alias-label-primary, inherit); font: inherit; font-size: 13px; }
.dsh-setup-readonly-value { color: var(--dsw-alias-label-secondary, #8b93a1); font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; overflow-wrap: anywhere; }
.dsh-setup-readonly ul { margin: 4px 0 0; padding-left: 18px; font-size: 12px; }
.dsh-setup-badge { align-self: flex-start; padding: 0 6px; border: 1px solid var(--dsw-alias-border-l3, #aab3c0); border-radius: 999px; color: var(--dsw-alias-label-tertiary, #8b93a1); font-size: 11px; line-height: 18px; }
.dsh-setup-error { margin: 0; color: var(--dsw-alias-state-error-primary, #b91c1c); font-size: 12px; }
.dsh-setup-row-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.dsh-setup-result { margin: 8px 0 0; font-size: 12px; line-height: 1.45; }
.dsh-setup-result-success { color: var(--dsw-alias-state-success-primary, #15803d); }
.dsh-setup-result-warning { color: var(--dsw-alias-state-warn-primary, #d97706); }
.dsh-setup-result-error { color: var(--dsw-alias-state-error-primary, #b91c1c); }
.dsh-setup-reset-note { margin: 6px 0 0; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; line-height: 1.45; }
.dsh-setup-file-group { border: 1px solid var(--dsw-alias-border-l2, #d6dbe4); border-radius: var(--dsw-radius-md, 10px); padding: 8px 12px 12px; }
.dsh-setup-file-summary { display: flex; align-items: baseline; gap: 8px; cursor: pointer; font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--dsw-alias-label-secondary, #8b93a1); }
.dsh-setup-file-group .dsh-setup-cards { margin-top: 10px; }
.dsh-setup-file-group > .dsh-setup-hint { margin-top: 6px; }
.dsh-setup-file-only { margin-top: 10px; border-top: 1px solid var(--dsw-alias-border-l2, #d6dbe4); padding-top: 8px; }
.dsh-setup-file-only ul { margin: 6px 0 0; padding-left: 18px; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; line-height: 1.5; }
.dsh-setup-import-report { border: 1px solid var(--dsw-alias-border-l2, #d6dbe4); border-radius: var(--dsw-radius-md, 10px); padding: 10px 12px; }
.dsh-setup-import-report h3 { margin: 0 0 4px; font-size: 13px; }
.dsh-setup-import-summary { margin: 0; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; }
.dsh-setup-import-results { margin: 8px 0 0; padding-left: 18px; font-size: 12px; line-height: 1.5; }
.dsh-setup-import-results code { overflow-wrap: anywhere; }
.dsh-setup-file-input { display: none; }
.dsh-setup-footer-spacer { flex: none; height: 72px; }
.dsh-setup-footer { position: sticky; bottom: 0; z-index: 2; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; margin-top: auto; padding: 12px 0; border-top: 1px solid var(--dsw-alias-border-l2, #d6dbe4); background: var(--dsw-alias-bg-base, #0f172a); }
.dsh-setup-footer-status { flex: 1 1 240px; min-width: 0; margin: 0; overflow: hidden; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; line-height: 20px; text-overflow: ellipsis; white-space: nowrap; }
.dsh-setup-footer-actions { display: flex; flex: none; align-items: center; gap: 8px; margin-left: auto; }
.dsh-setup-footer-actions > button { height: 32px; min-height: 32px; padding: 0 12px; }
.dsh-setup :is(button, input, select, textarea, summary, a):focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #38bdf8)); outline-offset: 2px; }
@media (max-width: 640px) {
  .dsh-setup-fields, .dsh-setup-fieldset { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 560px) {
  .dsh-setup-toolbar { align-items: flex-start; flex-direction: column; }
  .dsh-setup-status { margin-left: 0; }
  .dsh-setup-footer { align-items: stretch; flex-direction: column; }
  .dsh-setup-footer-actions { justify-content: flex-end; margin-left: 0; }
  .dsh-setup-search input { min-width: 0; width: 100%; }
}
`
