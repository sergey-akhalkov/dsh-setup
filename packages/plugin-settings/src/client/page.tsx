/**
 * The `DSH setup` Settings section: one card per setup-owned row. Editing a
 * field writes that row immediately through the existing revision-fenced
 * mutation; there is no staged batch, Apply, or Discard. Import and export stay
 * explicit actions. Rows whose configuration cannot apply live stay under
 * `Managed in the profile file`, and the page never claims more than the Host
 * can do.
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

/** One locally typed value not yet written, with the revision the edit started from. */
export interface FieldEdit {
  readonly key: string
  readonly value: unknown
  /** The row revision read on the first local change; the write's fence. */
  readonly revision: number
}

/** One row's inline write or reset status. */
export interface RowNotice {
  readonly tone: 'saving' | 'success' | 'warning' | 'error'
  readonly text: string
  /** A failed write that can be retried with the same value and revision. */
  readonly retry?: FieldEdit
  /** The paths a lost reset named; Retry re-reads and verifies them, writing nothing. */
  readonly recoverReset?: readonly (readonly string[])[]
}

/** Props the renderer binds to the section: the section owner share plus this
 * plugin's injected services and the mirror hook. */
export interface SettingsPageProps {
  readonly t: Translate
  readonly configForms: ConfigFormsLike
  readonly useSettings: <T>(select: (snapshot: MirrorSnapshot) => T) => T
}

/** One uploaded import result with the parsed-file refusal, if any. */
type ImportState =
  | { readonly ok: true; readonly value: ImportOutcome }
  | { readonly ok: false; readonly text: string }

/** How a row's values are managed, shown as its status chip. */
type RowStatus = 'editable' | 'readonly' | 'file'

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

/** One field's explicit marker and inherited value, as one quiet line. */
function FieldMeta(props: { readonly t: Translate; readonly field: FieldModel }): ReactNode {
  const { t, field } = props
  return (
    <p className="dsh-setup-hint dsh-setup-inherited">
      {field.kind !== 'group' && field.explicit ? (
        <span className="dsh-setup-badge">
          {t(field.explicitDefault ? 'formExplicitDefault' : 'formExplicit')}
        </span>
      ) : null}
      <span>
        {t(
          field.inherited === undefined ? 'formInheritingNone' : 'formInheritedHint',
          field.inherited === undefined ? {} : { value: valueText(field.inherited) },
        )}
      </span>
    </p>
  )
}

/** One field control; groups recurse and read-only shapes report their reason. */
export function FieldControl(props: {
  readonly t: Translate
  readonly rowId: string
  readonly field: FieldModel
  readonly draft: Readonly<Record<string, unknown>>
  readonly readOnly: boolean
  readonly onStage: (key: string, value: unknown) => void
  readonly onCommit: (key: string, value: unknown) => void
}): ReactNode {
  const { t, rowId, field, draft, readOnly, onStage, onCommit } = props
  const id = `dsh-setup-${rowId}-${pathKey(field.path)}`
  const key = pathKey(field.path)
  const fieldReadOnly = readOnly || field.disabled
  if (field.kind === 'group') {
    return (
      // biome-ignore lint/a11y/useSemanticElements: the card is one box; a nested fieldset would add a second border, so the group is a labelled div.
      <div className="dsh-setup-field-group" role="group" aria-label={field.label}>
        <span className="dsh-setup-group-label" title={field.description}>
          {field.label}
        </span>
        {field.disabled ? <p className="dsh-setup-hint">{t('formDisabled')}</p> : null}
        {(field.children ?? []).map((child) => (
          <FieldControl
            key={pathKey(child.path)}
            t={t}
            rowId={rowId}
            field={child}
            draft={draft}
            readOnly={readOnly || field.disabled}
            onStage={onStage}
            onCommit={onCommit}
          />
        ))}
      </div>
    )
  }
  if (field.kind === 'expression' || field.kind === 'unsupported') {
    return (
      <div className="dsh-setup-readonly" data-kind={field.kind}>
        <span className="dsh-setup-label" title={field.description}>
          {field.label}
        </span>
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
        {...(field.description === undefined ? {} : { title: field.description })}
        onChange={(next) => {
          onCommit(key, next)
        }}
      />
    )
  } else if (field.kind === 'choice') {
    const choices = field.choices ?? []
    const selected = typeof current === 'string' ? choices.indexOf(current) : -1
    control = (
      <span className="dsh-setup-control">
        <label htmlFor={id} title={field.description}>
          {field.label}
        </label>
        <select
          id={id}
          value={selected === -1 ? '' : String(selected)}
          disabled={fieldReadOnly}
          onChange={(event) => {
            const choice = choices[Number(event.target.value)]
            if (choice !== undefined) onCommit(key, choice)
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
        <label htmlFor={id} title={field.description}>
          {field.label}
        </label>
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
            onStage(key, text === '' ? undefined : Number(text))
          }}
          onBlur={(event) => {
            // Tabbing through an untouched field must not write the displayed
            // empty string: only a field with a local edit commits.
            if (!Object.hasOwn(draft, key)) return
            const text = event.target.value.trim()
            onCommit(key, text === '' ? undefined : Number(text))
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
        <label htmlFor={id} title={field.description}>
          {field.label}
        </label>
        <Input
          id={id}
          type="text"
          value={
            typeof current === 'string' ? current : current === undefined ? '' : valueText(current)
          }
          placeholder={current === undefined ? t('formInheritingNone') : undefined}
          disabled={fieldReadOnly}
          onChange={(event) => {
            onStage(key, event.target.value)
          }}
          onBlur={(event) => {
            // A blur without a change must not turn an absent value into ''.
            if (!Object.hasOwn(draft, key)) return
            onCommit(key, event.target.value)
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

/** The collapsible profile-file section: its rows, then the category guidance. */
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

/** The field an edit key points at, across rendered groups. */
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

/** Why a known row stays in the profile file. */
function fileReason(t: Translate, row: SettingsRow): string {
  if (row.secrets.some((secret) => secret.path.length === 0)) return t('rowReasonSecret')
  if (row.model.expressions > 0) return t('rowReasonExpressions')
  return t('rowFileReason')
}

/** The one quiet hint line under a live row's header. */
function rowHint(t: Translate, row: SettingsRow, writable: boolean): string {
  if (!writable) return t('rowReadOnlyStatus')
  const counts: string[] = []
  if (row.model.expressions > 0) counts.push(t('formExpressions', { count: row.model.expressions }))
  if (row.model.unsupported > 0) counts.push(t('formUnsupported', { count: row.model.unsupported }))
  if (counts.length > 0) return counts.join(' ')
  const explicit = row.model.editable.filter((field) => field.explicit).length
  return explicit > 0 ? t('rowExplicitHint', { count: explicit }) : t('rowInheritedOnly')
}

/** One row's inline notice with its Retry action, live or profile-file card. */
function NoticeLine(props: {
  readonly t: Translate
  readonly notice?: RowNotice
  readonly retryDisabled?: boolean
  readonly onRetry: () => void
}): ReactNode {
  const { t, notice } = props
  if (notice === undefined) return null
  return (
    <p
      className={`dsh-setup-row-status dsh-setup-row-status-${notice.tone}`}
      role={notice.tone === 'error' ? 'alert' : 'status'}
    >
      <span>{notice.text}</span>
      {notice.retry === undefined && notice.recoverReset === undefined ? null : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.retryDisabled === true}
          onClick={props.onRetry}
        >
          {t('retry')}
        </Button>
      )}
    </p>
  )
}

/** One row with live fields: header, hint, fields, inline status, reset footer. */
export function RowCard(props: {
  readonly t: Translate
  readonly row: SettingsRow
  readonly draft: Readonly<Record<string, unknown>>
  readonly notice?: RowNotice
  readonly saving: boolean
  readonly readOnly: boolean
  readonly importing: boolean
  readonly onStage: (key: string, value: unknown) => void
  readonly onCommit: (key: string, value: unknown) => void
  readonly onReset: () => void
  readonly onRetry: () => void
}): ReactNode {
  const { t, row, draft, notice, saving, readOnly, importing } = props
  const status = rowStatus(row, !readOnly)
  const controlsReadOnly = readOnly || importing || saving
  const resettable = resetPaths(row).length > 0
  const hiddenSecrets = hiddenConfiguredSecrets(row)
  return (
    <article
      className="dsh-setup-card"
      data-status={status}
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
        </div>
      </header>
      <p className="dsh-setup-hint dsh-setup-card-hint">{rowHint(t, row, !readOnly)}</p>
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
              onStage={props.onStage}
              onCommit={props.onCommit}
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
      <NoticeLine
        t={t}
        {...(notice === undefined ? {} : { notice })}
        retryDisabled={notice?.retry !== undefined && controlsReadOnly}
        onRetry={props.onRetry}
      />
      <div className="dsh-setup-card-footer">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!resettable || controlsReadOnly}
          title={resettable ? undefined : t('formResetNothing')}
          onClick={props.onReset}
        >
          {t('formReset')}
        </Button>
        <details className="dsh-setup-row-help">
          <summary>{t('rowResetHelp')}</summary>
          <p>{t('formResetNote')}</p>
          <p>{t('formResetDefaultNote')}</p>
        </details>
      </div>
    </article>
  )
}

/** One known row without live fields: flat row with its reason and secrets. */
export function FileRowCard(props: {
  readonly t: Translate
  readonly row: SettingsRow
  readonly notice?: RowNotice
  readonly onRetry: () => void
}): ReactNode {
  const { t, row } = props
  // A Host-marked root secret suppresses every marker: the whole row is
  // secret. Otherwise a file-only card renders the configured non-root paths
  // directly from the Host markers; it renders no controls, so nothing can have
  // "already shown" a marker.
  const rootSecret = row.secrets.some((secret) => secret.path.length === 0)
  const seen = new Set<string>()
  const nestedSecrets = rootSecret
    ? []
    : row.secrets.filter((secret) => {
        if (!secret.set || secret.path.length === 0) return false
        const key = pathKey(secret.path)
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
  return (
    <article
      className="dsh-setup-file-row"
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
        </div>
      </header>
      <p className="dsh-setup-hint">{fileReason(t, row)}</p>
      <NoticeLine
        t={t}
        {...(props.notice === undefined ? {} : { notice: props.notice })}
        onRetry={props.onRetry}
      />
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
 * Render the `DSH setup` section: one card per setup row, immediate writes.
 * @param props - the section copy, the settings services, and the mirror hook.
 * @returns the settings section element tree.
 */
export function SettingsPage(props: SettingsPageProps): ReactNode {
  const { t, configForms } = props
  const snapshot = props.useSettings((value) => value)
  const view: SettingsView = settingsView(snapshot)
  const [query, setQuery] = useState('')
  const [edits, setEdits] = useState<Readonly<Record<string, FieldEdit>>>({})
  const [notices, setNotices] = useState<Readonly<Record<string, RowNotice>>>({})
  const [importing, setImporting] = useState(false)
  const [exportNotice, setExportNotice] = useState<string | undefined>(undefined)
  const [importState, setImportState] = useState<ImportState | undefined>(undefined)
  const [chosenFile, setChosenFile] = useState<string | undefined>(undefined)
  const fileInput = useRef<HTMLInputElement | null>(null)
  const openConfig = (
    configForms as ConfigFormsLike & {
      openConfigurationFile?: () => void | Promise<void>
    }
  ).openConfigurationFile

  const fileRows = view.knownRows.filter(
    (candidate) => !view.rows.some((live) => live.id === candidate.id),
  )
  const filteredLive = view.rows.filter((row) => matchesQuery(row, query))
  const filteredFile = fileRows.filter((row) => matchesQuery(row, query))
  const totalRows = view.rows.length + fileRows.length
  const shown = filteredLive.length + filteredFile.length

  const setNotice = (id: string, notice: RowNotice | undefined): void => {
    setNotices((previous) => {
      const next = { ...previous }
      if (notice === undefined) delete next[id]
      else next[id] = notice
      return next
    })
  }
  const setEdit = (id: string, edit: FieldEdit | undefined): void => {
    setEdits((previous) => {
      const next = { ...previous }
      if (edit === undefined) delete next[id]
      else next[id] = edit
      return next
    })
  }
  /** Drop the previous field-write notice once a new local edit starts. */
  const clearEditNotice = (id: string): void => {
    const notice = notices[id]
    if (notice !== undefined && notice.recoverReset === undefined) setNotice(id, undefined)
  }
  const stage = (row: SettingsRow, key: string, value: unknown): void => {
    clearEditNotice(row.id)
    // The first local change captures the revision the edit started from; a
    // mirror advance while typing must not silently rebase the write.
    const existing = edits[row.id]
    const revision = existing?.key === key ? existing.revision : row.revision
    setEdit(row.id, { key, value, revision })
  }
  /** Re-read the mirror after a conflict so the card shows the current values. */
  const refresh = async (): Promise<void> => {
    const describe = configForms.describe()
    try {
      if (typeof describe.load === 'function') await describe.load.call(describe)
      else await describe.ensure()
    } catch {
      // The mirror hook reports the failed refresh; the conflict notice stays.
    }
  }

  /** Write one field as one revision-fenced row mutation. */
  const writeField = async (row: SettingsRow, edit: FieldEdit): Promise<void> => {
    setEdit(row.id, edit)
    setNotice(row.id, { tone: 'saving', text: t('formSaving') })
    // The edit's captured revision, not the one the current render happens to
    // show, is the fence: a concurrent write since the first keystroke must
    // produce a conflict instead of being overwritten.
    const captured = { ...row, revision: edit.revision }
    const outcome = await saveRow(configForms, captured, { [edit.key]: edit.value })
    if (outcome.kind === 'saved' || outcome.kind === 'noop') {
      setEdit(row.id, undefined)
      setNotice(row.id, {
        tone: 'success',
        text: t(outcome.kind === 'saved' ? 'formSaved' : 'formNoChanges'),
      })
      return
    }
    if (outcome.kind === 'conflict') {
      setEdit(row.id, undefined)
      setNotice(row.id, { tone: 'error', text: t('formConflict') })
      void refresh()
      return
    }
    const notice = outcomeNotice(t, outcome, 'save')
    setNotice(row.id, {
      tone: notice?.tone ?? 'error',
      text: notice?.text ?? t('formRefused'),
      retry: edit,
    })
  }

  /** Commit one field: stage it and write immediately (text on blur). */
  const commit = (row: SettingsRow, key: string, value: unknown): void => {
    const field = findField(row.model.fields, key)
    if (field === undefined) return
    if (
      field.kind === 'number' &&
      value !== undefined &&
      !(typeof value === 'number' && Number.isFinite(value))
    ) {
      return
    }
    if (sameScalar(field, value)) {
      setEdit(row.id, undefined)
      clearEditNotice(row.id)
      return
    }
    if (!view.writable || importing) return
    const existing = edits[row.id]
    const revision = existing?.key === key ? existing.revision : row.revision
    void writeField(row, { key, value, revision })
  }

  /**
   * A reset whose acknowledgement was lost may already be in effect. Re-read
   * the row and verify the paths the reset named; never issue another mutation
   * or claim why the acknowledgement was lost.
   */
  const recoverReset = async (
    row: SettingsRow,
    paths: readonly (readonly string[])[],
  ): Promise<void> => {
    setNotice(row.id, { tone: 'saving', text: t('formRereading') })
    const describe = configForms.describe()
    const load = describe.load
    let read = false
    if (typeof load === 'function') {
      try {
        await load.call(describe)
        read = true
      } catch {
        read = false
      }
    }
    // Only a completed read with no mirror error and this row present can report
    // state: a failed refresh keeps the reset unconfirmed, with Retry available.
    const snapshot = describe.getSnapshot()
    const fresh =
      read && snapshot.error === null && snapshot.view !== undefined
        ? settingsView(snapshot).knownRows.find((candidate) => candidate.id === row.id)
        : undefined
    const fields =
      fresh === undefined
        ? undefined
        : paths.map((path) => findField(fresh.model.fields, pathKey(path)))
    const remainsEditable = (field: FieldModel | undefined): field is FieldModel =>
      field !== undefined &&
      !field.disabled &&
      (field.kind === 'boolean' ||
        field.kind === 'number' ||
        field.kind === 'string' ||
        field.kind === 'choice')
    const inherited =
      fields?.every((field) => remainsEditable(field) && sameScalar(field, field.inherited)) ===
      true
    // Every target still editable but at least one not at its inherited value is
    // a definite override; anything less leaves the reset unconfirmed.
    const overridden = fields?.every(remainsEditable) === true
    setNotice(row.id, {
      tone: inherited ? 'success' : 'warning',
      text: t(
        inherited
          ? 'resetRecoveredDone'
          : overridden
            ? 'resetRecoveredPending'
            : 'resetRecoveredUnconfirmed',
      ),
      ...(inherited ? {} : { recoverReset: paths }),
    })
  }

  /** Retry a failed write, or recover a reset whose acknowledgement was lost. */
  const retry = (row: SettingsRow): void => {
    const notice = notices[row.id]
    if (notice?.recoverReset !== undefined) {
      void recoverReset(row, notice.recoverReset)
      return
    }
    if (notice?.retry === undefined) return
    if (!view.writable || importing) return
    void writeField(row, notice.retry)
  }

  /** Reset one row immediately to its inherited values. */
  const reset = async (row: SettingsRow): Promise<void> => {
    if (!view.writable || importing) return
    setNotice(row.id, { tone: 'saving', text: t('formResetting') })
    const outcome = await resetRow(configForms, row)
    if (outcome.kind === 'saved' || outcome.kind === 'noop') {
      setEdit(row.id, undefined)
      setNotice(row.id, {
        tone: 'success',
        text: t(outcome.kind === 'saved' ? 'formResetDone' : 'formResetNothing'),
      })
      return
    }
    if (outcome.kind === 'conflict') {
      setEdit(row.id, undefined)
      setNotice(row.id, { tone: 'error', text: t('formResetConflict') })
      void refresh()
      return
    }
    const notice = outcomeNotice(t, outcome, 'reset')
    setNotice(row.id, {
      tone: notice?.tone ?? 'error',
      text: notice?.text ?? t('formResetRefused'),
      ...(outcome.kind === 'unconfirmed' ? { recoverReset: resetPaths(row) } : {}),
    })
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
    setImporting(true)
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
    } finally {
      setImporting(false)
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
                <div className="dsh-setup-cards">
                  {filteredLive.map((row) => {
                    const edit = edits[row.id]
                    const notice = notices[row.id]
                    return (
                      <RowCard
                        key={row.id}
                        t={t}
                        row={row}
                        draft={edit === undefined ? {} : { [edit.key]: edit.value }}
                        {...(notice === undefined ? {} : { notice })}
                        saving={notice?.tone === 'saving'}
                        readOnly={!view.writable}
                        importing={importing}
                        onStage={(key, value) => {
                          stage(row, key, value)
                        }}
                        onCommit={(key, value) => {
                          commit(row, key, value)
                        }}
                        onReset={() => {
                          void reset(row)
                        }}
                        onRetry={() => {
                          retry(row)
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
                <div className="dsh-setup-file-list">
                  {filteredFile.map((row) => {
                    const notice = notices[row.id]
                    return (
                      <FileRowCard
                        key={row.id}
                        t={t}
                        row={row}
                        {...(notice?.recoverReset === undefined ? {} : { notice })}
                        onRetry={() => {
                          retry(row)
                        }}
                      />
                    )
                  })}
                </div>
              )}
            </FileOnlyGroup>
          </>
        )}
      </>
    )
  }

  return (
    <div className="dsh-setup">
      <style>{PAGE_CSS}</style>
      <header className="dsh-setup-head">
        <div className="dsh-setup-heading">
          <h2>{t('title')}</h2>
          <p className="dsh-setup-purpose">{t('intro')}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={openConfig === undefined}
          title={openConfig === undefined ? t('openConfigUnavailable') : undefined}
          onClick={() => {
            void openConfig?.()
          }}
        >
          {t('openConfigFile')}
        </Button>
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
          disabled={!view.writable || importing}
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
          disabled={!view.writable || importing}
          onChange={(event) => {
            const file = event.target.files?.[0]
            // Clearing the value lets the same file be selected again and
            // fire a fresh change event for a required re-import.
            event.target.value = ''
            if (typeof file?.name === 'string' && file.name !== '') setChosenFile(file.name)
            void importFile(file)
          }}
        />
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
    </div>
  )
}

/** Styles are page-owned; every color, radius, and focus ring is a house token. */
export const PAGE_CSS = `
.dsh-setup { display: flex; flex-direction: column; gap: 16px; width: 100%; max-width: 880px; margin: 0 auto; padding: 4px 0 16px; color: var(--dsw-alias-label-primary, inherit); }
.dsh-setup-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.dsh-setup-heading { min-width: 0; }
.dsh-setup-head h2 { margin: 0; font-size: 18px; }
.dsh-setup-purpose { margin: 4px 0 0; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 13px; line-height: 1.4; }
.dsh-setup-banner { margin: 0; padding: 8px 10px; border: 1px dashed var(--dsw-alias-state-warn-primary, #d97706); border-radius: var(--dsw-radius-sm, 8px); font-size: 12px; }
.dsh-setup-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.dsh-setup-chosen { margin: -4px 0 0; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; overflow-wrap: anywhere; }
.dsh-setup-help { color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; }
.dsh-setup-help summary { cursor: pointer; font-weight: 500; }
.dsh-setup-help p { margin: 6px 0 0; line-height: 1.5; }
.dsh-setup-search { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.dsh-setup-search label { font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-secondary, #8b93a1); }
.dsh-setup-search input { min-width: 220px; }
.dsh-setup-count { margin: 0; color: var(--dsw-alias-label-tertiary, #8b93a1); font-size: 12px; white-space: nowrap; }
.dsh-setup-state { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 12px 0; }
.dsh-setup-state p { margin: 0; }
.dsh-setup-group { display: flex; flex-direction: column; gap: 12px; }
.dsh-setup-group-head { display: flex; align-items: baseline; gap: 8px; }
.dsh-setup-group-head h3 { margin: 0; font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--dsw-alias-label-secondary, #8b93a1); }
.dsh-setup-cards { display: flex; flex-direction: column; gap: 16px; }
.dsh-setup-card { border: 1px solid var(--dsw-alias-border-l2, #d6dbe4); border-radius: var(--dsw-radius-md, 10px); background: var(--dsw-alias-bg-layer-1, transparent); padding: 16px; }
.dsh-setup-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.dsh-setup-card-title { min-width: 0; }
.dsh-setup-card-title h4 { margin: 0; font-size: 14px; font-weight: 600; }
.dsh-setup-row-id { display: block; max-width: 100%; overflow: hidden; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; color: var(--dsw-alias-label-tertiary, #8b93a1); text-overflow: ellipsis; white-space: nowrap; }
.dsh-setup-chips { display: flex; flex: none; flex-wrap: wrap; gap: 6px; }
.dsh-setup-chip { display: inline-block; padding: 0 8px; border: 1px solid var(--dsw-alias-border-l3, #aab3c0); border-radius: 999px; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 11px; line-height: 18px; white-space: nowrap; }
.dsh-setup-chip[data-status="editable"] { border-color: var(--dsw-alias-state-success-primary, #15803d); color: var(--dsw-alias-state-success-primary, #15803d); }
.dsh-setup-chip[data-status="readonly"], .dsh-setup-chip[data-status="file"] { border-style: dashed; }
.dsh-setup-hint { margin: 4px 0 0; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; line-height: 1.45; }
.dsh-setup-card-hint { margin-top: 6px; }
.dsh-setup-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; margin-top: 12px; }
.dsh-setup-field, .dsh-setup-readonly { display: flex; min-width: 0; flex-direction: column; gap: 4px; }
.dsh-setup-field-group { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; }
.dsh-setup-field-group .dsh-setup-group-label { grid-column: 1 / -1; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; font-weight: 600; }
.dsh-setup-field-group > .dsh-setup-hint { grid-column: 1 / -1; }
.dsh-setup-control { display: flex; min-width: 0; flex-direction: column; gap: 4px; }
.dsh-setup-control label, .dsh-setup-label { color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; font-weight: 500; }
.dsh-setup-control select { min-height: 32px; height: 32px; padding: 2px 8px; border: 1px solid var(--dsw-alias-border-l3, #aab3c0); border-radius: var(--dsw-radius-md, 8px); background: transparent; color: var(--dsw-alias-label-primary, inherit); font: inherit; font-size: 13px; }
.dsh-setup-inherited { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.dsh-setup-readonly-value { color: var(--dsw-alias-label-secondary, #8b93a1); font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; overflow-wrap: anywhere; }
.dsh-setup-readonly ul { margin: 4px 0 0; padding-left: 18px; font-size: 12px; }
.dsh-setup-badge { display: inline-block; padding: 0 6px; border: 1px solid var(--dsw-alias-border-l3, #aab3c0); border-radius: 999px; color: var(--dsw-alias-label-tertiary, #8b93a1); font-size: 11px; line-height: 18px; }
.dsh-setup-error { margin: 0; color: var(--dsw-alias-state-error-primary, #b91c1c); font-size: 12px; }
.dsh-setup-row-status { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 10px 0 0; font-size: 12px; line-height: 1.45; }
.dsh-setup-row-status-saving { color: var(--dsw-alias-label-secondary, #8b93a1); }
.dsh-setup-row-status-success { color: var(--dsw-alias-state-success-primary, #15803d); }
.dsh-setup-row-status-warning { color: var(--dsw-alias-state-warn-primary, #d97706); }
.dsh-setup-row-status-error { color: var(--dsw-alias-state-error-primary, #b91c1c); }
.dsh-setup-card-footer { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px 16px; margin-top: 12px; }
.dsh-setup-row-help { color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; }
.dsh-setup-row-help summary { cursor: pointer; }
.dsh-setup-row-help p { margin: 6px 0 0; line-height: 1.45; }
.dsh-setup-result { margin: 0; font-size: 12px; line-height: 1.45; }
.dsh-setup-result-success { color: var(--dsw-alias-state-success-primary, #15803d); }
.dsh-setup-result-error { color: var(--dsw-alias-state-error-primary, #b91c1c); }
.dsh-setup-file-group { border: 1px solid var(--dsw-alias-border-l2, #d6dbe4); border-radius: var(--dsw-radius-md, 10px); padding: 10px 16px 14px; }
.dsh-setup-file-summary { display: flex; align-items: baseline; gap: 8px; cursor: pointer; font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--dsw-alias-label-secondary, #8b93a1); }
.dsh-setup-file-list { margin-top: 6px; }
.dsh-setup-file-row { padding: 10px 0; }
.dsh-setup-file-row + .dsh-setup-file-row { border-top: 1px solid var(--dsw-alias-border-l2, #d6dbe4); }
.dsh-setup-file-group > .dsh-setup-hint { margin-top: 6px; }
.dsh-setup-file-only { margin-top: 10px; border-top: 1px solid var(--dsw-alias-border-l2, #d6dbe4); padding-top: 8px; }
.dsh-setup-file-only ul { margin: 6px 0 0; padding-left: 18px; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; line-height: 1.5; }
.dsh-setup-import-report { border: 1px solid var(--dsw-alias-border-l2, #d6dbe4); border-radius: var(--dsw-radius-md, 10px); padding: 10px 12px; }
.dsh-setup-import-report h3 { margin: 0 0 4px; font-size: 13px; }
.dsh-setup-import-summary { margin: 0; color: var(--dsw-alias-label-secondary, #8b93a1); font-size: 12px; }
.dsh-setup-import-results { margin: 8px 0 0; padding-left: 18px; font-size: 12px; line-height: 1.5; }
.dsh-setup-import-results code { overflow-wrap: anywhere; }
.dsh-setup-file-input { display: none; }
.dsh-setup button { height: 32px; min-height: 32px; }
.dsh-setup :is(button, input, select, textarea, summary, a):focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #38bdf8)); outline-offset: 2px; }
@media (max-width: 640px) {
  .dsh-setup-fields, .dsh-setup-field-group { grid-template-columns: minmax(0, 1fr); }
  .dsh-setup-head { align-items: stretch; flex-direction: column; }
  .dsh-setup-search input { min-width: 0; width: 100%; }
  .dsh-setup-card { padding: 12px; }
}
`
