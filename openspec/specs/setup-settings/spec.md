# setup-settings Specification
## Purpose

Gives the setup's plugin rows one in-app settings surface with live editing and a git-trackable export of their visible values.

## Requirements

### Requirement: Settings section for setup rows

The Harness SHALL present a `DSH setup` section in Settings that lists every active profile row whose id starts with `dsh-studio-` and whose configuration the settings mirror exposes. Rows that declare at least one editable field appear under `Live settings`; every other exposed setup row appears under `Managed in the profile file`. The section MUST NOT list rows outside that id prefix.

#### Scenario: Editable setup rows are listed

- **WHEN** the profile has active `dsh-studio-*` rows that declare editable fields
- **THEN** the Live settings group lists each one by display name and row id, with an `Editable` status chip, a marker when a field carries an explicit value in the profile, and its fields as labeled controls

#### Scenario: Hidden schema root exposes no child

- **WHEN** a setup namespace's schema root is hidden while the user layer stores a child value
- **THEN** no child control is rendered, export omits the child and counts one exclusion, and an import naming that child is rejected while the namespace stays known for classification

#### Scenario: Rows without editable fields stay in the profile-file group

- **WHEN** a setup row declares no editable field, or every declared field is disabled by its schema
- **THEN** the section lists it under `Managed in the profile file` with a `Profile file` status chip and a one-line reason, and renders no field control for it, while a row whose declared field currently holds an expression stays in Live settings read-only
- **AND** a row that moves there while a lost reset acknowledgement is pending keeps that unconfirmed notice and its read-only Retry, which re-reads without mutating

#### Scenario: Foreign rows are omitted

- **WHEN** an active row outside the `dsh-studio-` prefix declares editable fields
- **THEN** the section does not list it

### Requirement: Page anatomy and visible states

The section SHALL present one page title row (`DSH setup`, a one-line description, and a ghost `Open configuration file` action), a toolbar with Export, Import, and the chosen filename, a search field with a result count, and one card per setup row. Editing a field writes its row immediately; the page has no sticky footer, Apply, Discard, staged batch, or whole-page save. It MUST reuse the shipped primitives, locale service, and `--dsw-*` tokens and MUST NOT introduce a new visual language.

#### Scenario: Visual contract

- **WHEN** the user opens the section with a successful settings read
- **THEN** the page shows the `DSH setup` title row with its one-line description and the ghost `Open configuration file` action, and a toolbar with Export and a labeled Import control over a hidden file input
- **AND** the `Open configuration file` action is enabled when the host exposes the action and disabled with a reason otherwise
- **AND** the search field shows its placeholder and a `Showing X of Y rows` count
- **AND** the content is one column at most 880px wide, and each live row is one card with a header (bold display name, monospace row id truncated with the full id as its title, an `Editable` or `Read-only` chip), one quiet hint line, and its fields as labeled controls in a grid capped at two columns and one column below 640px
- **AND** each field shows its inherited value as a muted inline hint, and an explicit profile value adds only an inline marker, with no nested fieldset border or full-width bordered sub-strip
- **AND** a card's footer is one compact line with a ghost `Reset values` action and its reset-note disclosure, with no extra border
- **AND** a field edit shows an inline row status: quiet saving, a saved message until the next edit, or a conflict/error sentence with Retry where the write failed
- **AND** every remaining setup row is a flat row under the collapsed `Managed in the profile file` section with a `Profile file` chip and its reason, and that section keeps its file-only category guidance on a successful empty read and whenever the search reaches it
- **AND** the `How import and export work` disclosure qualifies both accepted Host exceptions (issue #29)
- **AND** every control has an accessible name and a visible focus ring, and the row actions stay keyboard reachable

#### Scenario: No search match offers the next action

- **WHEN** the search text matches no live or profile-file row
- **THEN** the page shows `No setup rows match` with a Clear search action that restores the full list and its count

#### Scenario: Loading, error, and read-only states are visible

- **WHEN** the first read is loading, fails, or the profile is read-only
- **THEN** the page names the state in text, the failed read offers Retry, and a read-only profile keeps Export available while disabling every field, reset, and the import control, with a read-only line on each card

#### Scenario: Immediate write conflict refreshes the row

- **WHEN** a field write is refused because another writer advanced the row
- **THEN** the card shows the conflict sentence, the page refreshes the mirror, and the card shows the current values so the user can re-edit

### Requirement: Live editing without reload

Writing a listed field SHALL apply the new value to the running plugin without reloading the page or restarting the process. The plugin's next operation that reads the field MUST observe the new value. A committed edit SHALL issue exactly one revision-fenced mutation for its row.

#### Scenario: Save applies to the next operation

- **WHEN** the user changes a listed field and it commits (a checkbox or choice on change, a text or number field on blur)
- **THEN** that row is written once, the card shows its inline saved status, the page does not reload, and the plugin's next operation uses the new value

#### Scenario: Text is committed on blur

- **WHEN** the user types several characters into a text or number field
- **THEN** the value stays local while typing and exactly one row write is issued when the field loses focus, carrying the revision captured at the first local change so a concurrent writer causes a conflict instead of being overwritten

#### Scenario: Untouched field writes nothing

- **WHEN** a field receives focus and loses it without a change
- **THEN** no write is issued, an absent optional value stays absent, and the export has no entry for it

#### Scenario: Reverting before commit writes nothing

- **WHEN** the user returns a field to its current effective value before committing
- **THEN** no write is issued and the local edit is cleared

#### Scenario: A new edit clears the previous field status

- **WHEN** the user begins a new local edit, including returning a field to its stored value after a refused write
- **THEN** the previous field-write saved, refused, or unconfirmed notice and its Retry are cleared, and no mutation is issued for the superseded value

### Requirement: Value reset

Resetting a row SHALL submit one revision-guarded mutation immediately, with an unset operation for every editable path the Host reports as non-secret that carries an explicit value, and the Host MUST resolve each path against the current inherited configuration so the effective value becomes that inherited value, or absent when the inherited layer has none. Reset MUST NOT name a path the Host reports as secret and MUST NOT claim that it removes the row from the profile.

#### Scenario: Reset restores inherited values

- **WHEN** the user resets a row that has explicit values
- **THEN** one mutation unsets the editable paths the Host reports as non-secret and the form shows the current inherited values

#### Scenario: Changed inherited layer is adopted

- **WHEN** the inherited layer changes while an active override keeps the revision unchanged, and the user resets
- **THEN** the reset writes the new inherited value rather than the value the mirror held earlier

#### Scenario: Optional field resets to absence

- **WHEN** an explicit editable field has neither an inherited value nor a schema default, and the user resets
- **THEN** the field becomes absent

#### Scenario: Reset preserves a secret

- **WHEN** the row has a configured secret field the Host reports and the user resets the row
- **THEN** the reset unsets only the Host-reported non-secret paths and the secret's effective value is unchanged; an explicit secret record equal to the inherited value may be dropped with the stored row config, so a later inherited change follows

#### Scenario: Explicit default is labelled

- **WHEN** an editable field still carries an explicit value equal to its inherited value after reset
- **THEN** the page labels it as an explicit default rather than hiding that it remains recorded

#### Scenario: Reset applies immediately

- **WHEN** the user activates Reset values for a row
- **THEN** one mutation is written with the row's current revision, the card shows the reset status, and no page-level Apply is required

#### Scenario: Reset conflict refreshes the row

- **WHEN** another writer advanced the row before the reset
- **THEN** the reset is refused as a conflict, the page refreshes the mirror, and the card shows the current values

#### Scenario: Lost reset acknowledgement is recoverable

- **WHEN** a reset is written but its acknowledgement is lost
- **THEN** the card offers Retry, and Retry re-reads the row without issuing another mutation or claiming why the acknowledgement was lost
- **AND** Retry reports inherited values as in effect only when a successful fresh read contains the row and every path the reset named is still an editable scalar at its inherited value (or verified absent as required), while a failed read, a path that is no longer editable (an expression, a schema-disabled field, or a path the row no longer exposes), or the row moving to the profile-file group keeps the reset unconfirmed with its read-only Retry available

### Requirement: Revision-guarded writes

Every interactive save or reset SHALL carry the configuration revision the page read. A refused write MUST NOT overwrite the stored value; the page SHALL keep the attempted value visible with a Retry action when the write is refused or unconfirmed, report a conflict when the revision advanced and refresh the mirror, and report a generic refusal otherwise. The row's controls SHALL be disabled while its write is in flight.

#### Scenario: Absent string and choice controls

- **WHEN** an editable string or literal choice has no effective value
- **THEN** the string input is empty with the absence in a placeholder or hint, the choice shows an empty placeholder option, and choosing a literal prepares that value for its immediate write

#### Scenario: Concurrent change conflicts

- **WHEN** another writer changes the same row after the page read it
- **THEN** the write is refused, the card names a conflict, the page refreshes the mirror, and the stored value is unchanged

#### Scenario: Other refusal is retryable

- **WHEN** the write is refused and the revision did not advance
- **THEN** the card reports the refusal, keeps the attempted value visible, and offers Retry, which obeys the same read-only and importing guard as the field and is disabled while the profile rejects writes

#### Scenario: Submitted row stays fixed while pending

- **WHEN** an interactive write is in flight for a row
- **THEN** that row's controls are disabled until the write settles

#### Scenario: Lost response is reported as unconfirmed

- **WHEN** an interactive write raises after the Host may have persisted it
- **THEN** the card reports the write as unconfirmed with the held or re-read revision, keeps the attempted value visible, and offers Retry

#### Scenario: Read-only profile disables writes

- **WHEN** the profile reports that it does not accept writes
- **THEN** every field and reset is disabled with a read-only line on each card, the import control is disabled, and export remains available

### Requirement: Deterministic export

The page SHALL export the explicit portable values the mirror's `user` layer carries for setup rows as one JSON document with `version` 1 and a `settings` object keyed by row id. Entries and keys MUST be sorted, formatting MUST be stable, and a listed row with only inherited values produces no entry.

#### Scenario: Export contains only exposed portable values

- **WHEN** the user exports settings
- **THEN** the file contains one entry per setup row with an explicit exposed value from the mirror's user layer, only scalars, scalar literals including a non-string choice, and nested plain-object groups, and no secret, expression, array, container union, timestamp, or host name

#### Scenario: Inherited-only row produces no entry

- **WHEN** a listed row has only inherited values and no explicit user-layer values
- **THEN** the exported document contains no entry for that row

#### Scenario: Enum choice is portable

- **WHEN** an editable field is a scalar literal choice such as the worktree cleanup policy
- **THEN** its value is exported and can be applied to a profile holding another choice

#### Scenario: Non-portable value is excluded

- **WHEN** an exposed value is an unevaluated expression, an array, a container union, a schema-disabled field, a schema-hidden field with an explicit user value, or a configured secret at any depth, including on a known row hidden from the form list, and a row-root expression carries a configured secret
- **THEN** the file omits those values and the page reports how many values were excluded, including when the exported `settings` object is empty
- **AND** a hidden object root counts one exclusion only when its projected user layer truly holds a stored value, so an inherited-only hidden root counts zero

#### Scenario: Failed refresh keeps the last snapshot

- **WHEN** a later refresh fails after a successful read, including on a read-only profile
- **THEN** export still uses the held successful snapshot and the page states that the snapshot is stale, while an initial read failure cannot export

#### Scenario: Repeated export is identical

- **WHEN** the user exports twice without changing any setting
- **THEN** both files are byte-identical

#### Scenario: Nothing overridden

- **WHEN** the user exports with no exposed value present
- **THEN** the file is valid with an empty `settings` object and the page states that no value exists

### Requirement: Apply-only import with per-row report

Import SHALL validate the whole document before writing, apply only values it names as one atomic revision-guarded write each, and NEVER remove or unset a stored value. A field or row absent from the document MUST keep its effective value except for the accepted Host exception below, re-importing an unchanged export MUST produce no write, an invalid document MUST cause no write, and a rejected row MUST NOT block the others.

**Accepted Host exception (owner decision, issue #29):** on DSH 0.2.2-rc.5 `SettingsForms.write` rebuilds every volatile object from the projected fields, so a write can drop an unnamed sibling property of a volatile object. The page refuses nothing it cannot preserve and adds no client workaround it cannot enforce; the exception is removed when a supported Host preserves untouched sibling properties.

#### Scenario: Valid document applies

- **WHEN** the user imports a valid document whose rows exist in the profile
- **THEN** each changed row is written atomically and reported as applied, and each identical row is reported as unchanged

#### Scenario: Numerically equal value is unchanged

- **WHEN** the document supplies a number that compares equal to the current effective value under the planner's scalar equality, including `-0` over `0`
- **THEN** the row is reported unchanged and no mutation is issued

#### Scenario: Unchanged report is re-read before it is trusted

- **WHEN** another writer changes a row's named values, or removes the row from the current mirror, while an earlier row's import write is in flight
- **THEN** the import re-reads that row from the current mirror and reports a conflict instead of unchanged

#### Scenario: Unchanged report requires a fresh snapshot

- **WHEN** an earlier row's write loses its response and its refresh fails, so the mirror may be stale
- **THEN** a later unchanged row is reported as refused unless a successful fresh read can be established first

#### Scenario: Absent values keep their effective value

- **WHEN** a configured row or field is absent from the imported document, including an empty document
- **THEN** its effective value is unchanged for every path the Host preserves, except an unnamed sibling property of a volatile object that DSH 0.2.2-rc.5 may drop under issue #29, and the page refuses nothing it cannot preserve

### Requirement: Import preserves effective values

Import SHALL preserve effective values rather than stored override records: when applying the document makes a row equal to its inherited config, the Host may drop explicit defaults recorded equal to the default, their effective values MUST remain the inherited ones, and the row MUST be reported as applied.

#### Scenario: Equal-to-inherited write drops explicit records only

- **WHEN** applying the document makes a row equal to its inherited config while unnamed explicit defaults were recorded
- **THEN** the Host may drop those records, the effective values stay as inherited, and the row is reported as applied

#### Scenario: Unknown path rejects the row

- **WHEN** a named row's section contains a path that is not an editable field of that row
- **THEN** the whole row is rejected before any diff and no value of it is written

#### Scenario: Null value rejects the row

- **WHEN** a named field's supplied value is null, has a type outside the field's schema type and literals, or a number is outside the field's schema bounds or step
- **THEN** the whole row is rejected before validation normalizes the value and no field of it is written

#### Scenario: Row-root expression rejects the row

- **WHEN** a named row's value is an unevaluated expression, even when its marker key is also a declared field
- **THEN** the whole row is rejected before any child key is treated as a field and nothing is written

#### Scenario: Unsupported document is refused

- **WHEN** the document is not JSON, has no `settings` object, or declares a version other than 1
- **THEN** the page reports the specific refusal and writes nothing

#### Scenario: Missing row is skipped

- **WHEN** the document names a setup row that this profile does not have
- **THEN** that row is reported as missing and the other rows still apply

#### Scenario: Unlisted setup namespace is classified

- **WHEN** the document names an existing setup namespace that the page omits from the visible list, such as a root-secret or disabled-only row
- **THEN** the row is classified against its schema (rejected for a secret or non-editable path) instead of being reported missing

#### Scenario: Rejected row does not block others

- **WHEN** a row's section fails validation, carries an expression or an unsupported shape, or the write is refused
- **THEN** that row is reported as rejected with its classification and the remaining rows still apply

#### Scenario: Stale snapshot refuses import without a refresh

- **WHEN** the import starts from a stale snapshot and the mirror cannot complete a successful refresh
- **THEN** the page reports the refusal, writes nothing, and a stale snapshot remains exportable

#### Scenario: Refreshed read-only profile refuses import

- **WHEN** the snapshot used after reopening the mirror reports a read-only profile
- **THEN** the page refuses the import before planning and performs no mutation

#### Scenario: Profile turns read-only mid-import

- **WHEN** the profile becomes read-only while an import is still writing rows
- **THEN** completed rows keep their results, and every remaining row is rechecked and reported refused without a mutation

#### Scenario: Pending file read locks the selection

- **WHEN** a selected file's text is still being read
- **THEN** another file selection is disabled until the read, refresh, and apply stages finish

#### Scenario: Unreadable file replaces the previous report

- **WHEN** the selected file cannot be read
- **THEN** the page replaces the previous import report with the file-read refusal and performs no mutation

#### Scenario: Unconfirmed write is reported

- **WHEN** a row's write raises instead of returning a result, including a lost response after the Host may have persisted it
- **THEN** that row is reported as unconfirmed, the page re-reads the row when possible, and the remaining rows still receive a report

### Requirement: Secrets are never portable

The export MUST NOT contain a value for any secret slot the Host reports, and the import MUST NOT write a value into a secret slot the Host reports. The page SHALL show only whether a secret is configured and MUST treat every slot the Host reports as secret as read-only, non-portable, and not named by a reset.

**Accepted Host exception (owner decision, issue #29):** on DSH 0.2.2-rc.5 the Host settings projection drops an ancestor `role: secret` when it rebuilds a non-volatile parent around volatile children, so a child under a secret-declared parent can be displayed, exported, imported, or named by a reset as a non-secret field. The page adds no client workaround it cannot enforce; the exception is removed when a supported Host preserves ancestor secret roles.

#### Scenario: Export omits secrets

- **WHEN** a listed setup row declares any configured secret the Host reports, including inside an inherited container or array
- **THEN** the exported document contains no value for it and the page shows its configured presence (including for a secret nested inside a read-only container) while counting it as an excluded value

#### Scenario: Hidden root-secret row is listed read-only

- **WHEN** a setup row's whole configuration is a root-level secret slot the Host reports
- **THEN** the page lists it under `Managed in the profile file` with a `Profile file` chip and a never-shown reason, renders no control or secret-presence marker for it, while an imported child of that namespace is still rejected

#### Scenario: Import refuses a secret path

- **WHEN** the imported document supplies a path the Host reports as secret, including a child of a root-level secret slot
- **THEN** that row is rejected and no secret value is written

#### Scenario: Accepted ancestor-role exception

- **WHEN** the Host reports no secret role for a child whose schema declares a secret ancestor
- **THEN** the page treats the child as the non-secret field the Host projected and may display, export, import, or reset it, and the exception stays recorded under issue #29 until a supported Host preserves ancestor secret roles

### Requirement: File-only configuration is named

The section SHALL state which configuration stays in the profile layer and SHALL NOT render those fields as editable. The `Managed in the profile file` section SHALL be collapsible and collapsed until its summary or a matching search opens it.

#### Scenario: File-only categories are named

- **WHEN** the user opens the section
- **THEN** the `Managed in the profile file` group names the question timeout and its preset switch, the Hindsight server address and export timers, the goal-continuity checkpoint enable, automation, and periodic switches, the goal-continuity `checkpoint.maxBlocks` refusal cap (the workflows `retro` definition owns the shipped refusal budget because `checkpoint.automation` is false), the mirrored checkpoint thresholds, and the watchdog timers, the workflow checkpoint mirror, verify commands and reviewers, the worktree sweep time, the MCP server fleet, and observability rows

#### Scenario: A profile-file row states why it is not editable

- **WHEN** a known setup row has no editable field
- **THEN** its card states a one-line reason and carries the `Profile file` chip instead of a control

#### Scenario: Guidance remains without profile-file cards

- **WHEN** every exposed setup row has live fields so no profile-file row card exists, or the successful read exposes no setup row at all, or the search matches only profile-file cards
- **THEN** the `Managed in the profile file` section still renders with the file-only category guidance, including the worktree sweep-time explanation, and invents no row card

### Requirement: Setup scope isolation

The page MUST read, export, and write only rows whose id starts with `dsh-studio-`. No other row's configuration may be listed, exported, or written by the page.

#### Scenario: Foreign rows are never read or written

- **WHEN** the user saves a form or imports a document naming an id outside the `dsh-studio-` prefix
- **THEN** no foreign row controller is read or written: the id is classified from the profile snapshot alone, and no value is written
