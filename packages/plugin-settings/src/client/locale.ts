/** The settings page's Client locale dictionary. */

/** The dictionary namespace this plugin owns. */
export const NS = 'dsh-studio-settings'

/** Translate one key of this page's dictionary. */
export type Translate = (key: string, params?: Record<string, unknown>) => string

/** Resolve a template's `{name}` placeholders. */
export function translate(
  dictionary: Readonly<Record<string, string>>,
  key: string,
  params?: Record<string, unknown>,
): string {
  const template = dictionary[key] ?? key
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  )
}

/** English copy; other locales fall back to it. */
export const EN: Readonly<Record<string, string>> = {
  nav: 'DSH setup',
  title: 'DSH setup',
  intro: 'Live settings for every setup row; changes apply as soon as you make them.',
  openConfigFile: 'Open configuration file',
  openConfigUnavailable: 'This host does not expose the profile file from this page.',
  readOnly:
    'This profile does not accept writes. Saving, resetting, and importing are disabled; export still works.',
  loading: 'Loading settings…',
  loadingHint: 'Reading the settings mirror.',
  retry: 'Retry',
  error: 'The settings could not be read: {message}',
  searchLabel: 'Search setup rows',
  searchPlaceholder: 'Search by name or row id',
  searchCount: 'Showing {shown} of {total} rows',
  clearSearch: 'Clear search',
  rowsLabel: 'Setup rows',
  listEmpty: 'No setup-owned row exposes a live setting in this profile.',
  noMatch: 'No setup rows match',
  explicit: 'Explicit value',
  explicitDefault: 'Explicit default (same as inherited)',
  rowLabel: 'Open settings for {name}',
  groupLive: 'Live settings',
  groupLiveHint: 'Changes apply to the running plugins without a reload.',
  groupFile: 'Managed in the profile file',
  groupFileHint:
    'Configuration in this section stays in the profile file: it is read during apply or by a timer.',
  statusEditable: 'Editable',
  statusReadOnly: 'Read-only',
  statusFile: 'Profile file',
  rowLiveDescription: 'These settings apply to the running plugin without a reload.',
  rowFileReason: 'No field applies live; edit this row in the profile patch.',
  rowReasonExpressions: 'Its fields hold unevaluated expressions; edit them in the profile file.',
  rowReasonUnsupported: 'Its fields cannot be edited here; edit them in the profile file.',
  rowReasonSecret: 'A root-level secret; its value is never shown.',
  unsaved: 'Unsaved',
  fileOnlyTitle: 'Configuration that stays in the profile file',
  fileOnlyIntro:
    'These fields are registration-bound, mirrored, or read by a timer, so a live edit would not describe the effective behavior. Edit them in the profile patch instead.',
  fileOnlyQuestionTimeout:
    'The question timeout and its preset switch: the timeout is derived into the preset rows during apply.',
  fileOnlyHindsight:
    'The Hindsight server address, server mode, autostart switch, and export timers: the export timer is created during apply, and the machine-local hindsight-export.json overrides them.',
  fileOnlyGoalSwitches:
    'The goal-continuity checkpoint enable, automation, and periodic switches: they install tools, guards, and listeners during apply.',
  fileOnlyCheckpointMaxBlocks:
    'The goal-continuity checkpoint.maxBlocks refusal cap: the shipped composition sets checkpoint.automation: false, so the active close is the workflows retro, whose settings.maxBlocks owns the refusal budget; a goal-continuity edit reaches no consumer.',
  fileOnlyWatchdogs:
    'The goal-continuity idle watchdog timers: the timer is created only when its initial value is positive.',
  fileOnlyMirrored:
    'The mirrored checkpoint thresholds: goal-continuity checkpoint.minToolCalls, requireWrite, stepInterval, bottleneckAge, enforceParallel, and the workflows checkpointApplicability copies must agree, so both sides stay file-only.',
  fileOnlyWorkflowMirror:
    'The workflow checkpoint mirror and the verify commands and reviewers: the engine caches these structural definitions.',
  fileOnlySweepAt: 'The worktree sweep time: changing it cannot re-arm the running daily timer.',
  fileOnlyMcpServers: 'The MCP server fleet: the lazy proxy resolves its servers when it starts.',
  fileOnlyObservability:
    'The observability rows and hypotheses: they are the shipped signal map, not user preference.',
  formExplicit: 'Explicit value in the profile',
  formExplicitDefault: 'Explicit default (same as inherited)',
  formInherited: 'Inherited: {value}',
  rowInheritedOnly: 'All values are inherited.',
  rowExplicitHint: '{count} value(s) overridden in this profile.',
  rowReadOnlyStatus: 'Read-only: this profile does not accept writes.',
  formInheritingNone: 'No inherited value',
  formInheritedHint: 'Inherited {value}',
  formRereading: 'Re-reading the row…',
  resetRecoveredDone: 'Inherited values are now in effect.',
  resetRecoveredPending: 'Overridden values are still in effect; the current row is shown.',
  resetRecoveredUnconfirmed:
    'The reset is still unconfirmed: the row could not be re-read. Retry re-reads it without writing.',
  formChoiceNone: 'Choose a value',
  formResetNote:
    'Reset restores the inherited values in one write and discards this row\u2019s unsaved drafts. If the result equals the inherited config, the Host may remove the stored profile config of the row, including explicit defaults the reset did not name; their effective values are unchanged. A secret field is never named, so its effective value is unchanged; an explicit secret record equal to the inherited value can be dropped with the rest of the stored row config.',
  formResetDefaultNote:
    'A field still recorded equal to its inherited value is shown as an explicit default.',
  rowResetHelp: 'What Reset values does',
  formDisabled: 'This field is disabled in its schema and cannot be edited.',
  formUnsupported: '{count} value(s) are read-only because their shape cannot be edited here.',
  formExpressions: '{count} unevaluated expression(s) are read-only and excluded from export.',
  formNestedSecrets: 'Configured secrets inside read-only values',
  formSecretConfigured: 'Configured',
  formSecretMissing: 'Not configured',
  formSecretHint: 'Secret values are never shown, edited, exported, or imported.',
  formReasonExpression: 'Unevaluated expression; edit it in the profile file.',
  formReasonArray: 'A list cannot be edited in this form.',
  formReasonMap: 'A map cannot be edited in this form.',
  formReasonObjectUnion: 'A union of object shapes cannot be edited in this form.',
  formReasonUnsupported: 'This schema shape cannot be edited in this form.',
  formReasonSecret: 'Secret values are never shown.',
  formInvalidNumber: 'Enter a finite number.',
  formSave: 'Save',
  formSaving: 'Saving…',
  formReset: 'Reset values',
  formResetting: 'Resetting…',
  formDiscard: 'Discard changes',
  formSaved: 'Saved and applied to the running plugin.',
  applyReadOnly:
    'The profile became read-only while applying; this row was not written and its draft is kept.',
  formNoChanges: 'No change to save.',
  formConflict:
    'Another writer changed this row. The stored value is unchanged and your draft is kept.',
  formRefused: 'The Host refused the write. The stored value is unchanged and your draft is kept.',
  formUnconfirmed:
    'The write may have been applied, but its response was lost. Re-read the row and check the values: {message}',
  formResetDone: 'Inherited values restored.',
  formResetConflict:
    'Another writer changed this row, so the reset was refused. Your draft is kept.',
  formResetRefused: 'The Host refused the reset. Your draft is kept.',
  formResetUnconfirmed:
    'The reset may have been applied, but its response was lost. Re-read the row: {message}',
  formObservedRevision: 'Re-read revision {revision}.',
  formLastObservedRevision: 'Last observed revision {revision}.',
  formResetNothing: 'No explicit editable value to reset.',
  exportButton: 'Export settings',
  exportStale:
    'The last successful settings read is shown; the latest refresh failed, so export uses that held snapshot.',
  exportEmpty: 'No value exists: the exported document has an empty settings object.',
  exportEmptyExcluded:
    'No portable value exists; {count} non-portable value(s), including configured secrets, were excluded.',
  exportDone: 'Exported the setup settings; {count} non-portable value(s) were excluded.',
  importButton: 'Import settings',
  helpTitle: 'How import and export work',
  helpExport:
    'Export writes only the portable explicit values of these rows. Secrets the Host reports, expressions, lists, maps, and disabled fields are excluded and counted. On DSH 0.2.2-rc.5 the Host can drop an ancestor secret role around volatile children, so a child under a secret parent may be exported (issue #29); every role the Host preserves stays excluded.',
  importHint:
    'Import applies only the values the file names and never emits an unset; a re-import of an export is a no-op. Each row is written atomically, and a rejected row does not block the others. On DSH 0.2.2-rc.5 the Host may drop an unnamed sibling property of a volatile object when it rebuilds the row (issue #29). Import preserves effective values, not stored override records: if the write makes a row equal to its inherited config, the Host may drop the stored explicit-default records, and their effective values are unchanged.',
  importChosen: 'Selected file: {name}',
  importInvalid: 'The file was not applied: {reason}',
  importMissingFile: 'Choose a JSON settings file first.',
  importUnreadable: 'The selected file could not be read; nothing was applied.',
  importStale: 'The settings snapshot is stale and could not be refreshed; nothing was applied.',
  importReadOnly: 'The profile became read-only; nothing was applied.',
  importReport: 'Import result',
  importNoRows: 'The file named no setup rows, so nothing was applied.',
  importAllClean: 'Every row named by the file applied or was unchanged.',
  importApplied: 'applied',
  importUnchanged: 'unchanged',
  importMissing: 'missing',
  importRejected: 'rejected',
  importUnconfirmed: 'unconfirmed',
  importConflict: 'conflict',
  importRefused: 'refused',
  applyChanges: 'Apply changes',
  applying: 'Applying…',
  discardAll: 'Discard',
  footerNoChanges: 'No unsaved changes to apply.',
  footerReady: '{count} row(s) ready to apply.',
  footerReadOnly: 'Read-only profile: Apply changes and Discard are disabled.',
  footerInvalid: 'Fix the invalid value in {names}.',
  footerBusy: 'Applying changes now.',
  statusClean: 'No unsaved changes.',
  statusUnsaved: '{count} row(s) with unsaved changes.',
  statusUnsavedRows: '{count} row(s) with unsaved changes: {names}.',
  statusApplying: 'Applying changes…',
  statusApplyingRow: 'Applying {name}…',
  statusApplied: 'Last applied: {count} row(s).',
  statusApplyFailed: 'Could not apply: {names}. Unsaved drafts are kept.',
  showFailedRow: 'Show {name}',
  showFailedRows: 'Show {count} rows',
}
