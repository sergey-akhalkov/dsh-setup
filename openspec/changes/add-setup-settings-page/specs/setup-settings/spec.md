# Spec Delta

## Purpose

Gives the setup's plugin rows one in-app settings surface with live editing and a git-trackable export of their visible values.

## ADDED Requirements

### Requirement: Settings section for setup rows

The Harness SHALL present a `DSH setup` section in Settings that lists every active profile row whose id starts with `dsh-setup-` and whose configuration declares at least one editable field. The section MUST NOT list rows outside that id prefix.

#### Scenario: Editable setup rows are listed

- **WHEN** the profile has active `dsh-setup-*` rows that declare editable fields
- **THEN** the section lists each one by display name and row id, with a marker when the field carries an explicit value in the profile

#### Scenario: Rows without editable fields are omitted

- **WHEN** a setup row declares no editable field
- **THEN** the section does not list it

#### Scenario: Foreign rows are omitted

- **WHEN** an active row outside the `dsh-setup-` prefix declares editable fields
- **THEN** the section does not list it

### Requirement: Live editing without reload

Saving a listed field SHALL apply the new value to the running plugin without reloading the page or restarting the process. The plugin's next operation that reads the field MUST observe the new value.

#### Scenario: Save applies to the next operation

- **WHEN** the user changes a listed field and saves
- **THEN** the form reports success, the page does not reload, and the plugin's next operation uses the new value

### Requirement: Value reset

Resetting a row SHALL write the inherited value of every editable field in one revision-guarded operation and the form MUST show the inherited values afterwards. The page MUST NOT claim that reset removes the row from the profile, because the profile layer stores whole row configs and an explicit value may remain recorded while equal to the default.

#### Scenario: Reset restores inherited values

- **WHEN** the user resets a row that has explicit values
- **THEN** one write sets the editable fields to their inherited values and the form shows those values

#### Scenario: Explicit default is labelled

- **WHEN** an editable field still carries an explicit value equal to its inherited value after reset
- **THEN** the page labels it as an explicit default rather than hiding that it remains recorded

### Requirement: Revision-guarded writes

Every write SHALL carry the configuration revision the page read. A refused write MUST NOT overwrite the stored value and MUST keep the user's draft visible; the page SHALL report a conflict when the revision advanced and a generic refusal otherwise.

#### Scenario: Concurrent change conflicts

- **WHEN** another writer changes the same row after the page read it
- **THEN** the write is refused, the message names a conflict, the draft stays in the form, and the stored value is unchanged

#### Scenario: Other refusal is reported without a cause

- **WHEN** the write is refused and the revision did not advance
- **THEN** the page reports the refusal without claiming a conflict and keeps the draft

#### Scenario: Read-only profile disables writes

- **WHEN** the profile reports that it does not accept writes
- **THEN** the form disables save and reset with a notice, and export remains available

### Requirement: Deterministic export

The page SHALL export the values that the settings surface exposes for setup rows as one JSON document with `version` 1 and a `settings` object keyed by row id. The document MUST contain only portable plain values: no secret, no unevaluated expression, no array or other shape the page cannot reproduce, no timestamp, and no host name; entries and keys MUST be sorted and formatting MUST be stable.

#### Scenario: Export contains only exposed portable values

- **WHEN** the user exports settings
- **THEN** the file contains one entry per setup row with an exposed value and no entry for any other row

#### Scenario: Non-portable value is excluded

- **WHEN** an exposed value is an unevaluated expression or an unsupported container
- **THEN** the file omits that value and the page reports how many values were excluded

#### Scenario: Repeated export is identical

- **WHEN** the user exports twice without changing any setting
- **THEN** both files are byte-identical

#### Scenario: Nothing overridden

- **WHEN** the user exports with no exposed value present
- **THEN** the file is valid with an empty `settings` object and the page states that no value exists

### Requirement: Apply-only import with per-row report

Import SHALL validate the whole document before writing, apply only values it names as one atomic revision-guarded write each, and NEVER remove or unset a stored value. A row or field absent from the document MUST stay untouched; re-importing an unchanged export MUST produce no write. An invalid document MUST cause no write; a rejected row MUST NOT block the others.

#### Scenario: Valid document applies

- **WHEN** the user imports a valid document whose rows exist in the profile
- **THEN** each changed row is written atomically and reported as applied, and each identical row is reported as unchanged

#### Scenario: Absent rows and fields are untouched

- **WHEN** a configured row or a stored field is absent from the imported document, including an empty document
- **THEN** its stored value is not changed

#### Scenario: Unknown path rejects the row

- **WHEN** a named row's section contains a path that is not an editable field of that row
- **THEN** the whole row is rejected before any diff and no value of it is written

#### Scenario: Unsupported document is refused

- **WHEN** the document is not JSON, has no `settings` object, or declares a version other than 1
- **THEN** the page reports the specific refusal and writes nothing

#### Scenario: Missing row is skipped

- **WHEN** the document names a setup row that this profile does not have
- **THEN** that row is reported as missing and the other rows still apply

#### Scenario: Rejected row does not block others

- **WHEN** a row's section fails validation, carries an expression or an unsupported shape, or the write is refused
- **THEN** that row is reported as rejected with its classification and the remaining rows still apply

#### Scenario: Unconfirmed write is reported

- **WHEN** a row's write raises instead of returning a result, including a lost response after the Host may have persisted it
- **THEN** that row is reported as unconfirmed, the page re-reads the row when possible, and the remaining rows still receive a report

### Requirement: Secrets are never portable

The export MUST NOT contain a value for any schema-declared secret slot, and the import MUST NOT write a value into a secret slot. The page SHALL show only whether a secret is configured.

#### Scenario: Export omits secrets

- **WHEN** a setup row declares a configured secret
- **THEN** the exported document contains no value for that field and the page shows the secret as configured

#### Scenario: Import refuses a secret path

- **WHEN** the imported document supplies a path that the row's schema declares secret
- **THEN** that row is rejected and no secret value is written

### Requirement: File-only configuration is named

The section SHALL state which configuration stays in the profile layer and SHALL NOT render those fields as editable.

#### Scenario: File-only categories are named

- **WHEN** the user opens the section
- **THEN** it names the question timeout and its preset switch, the Hindsight server address and export timers, the goal-continuity checkpoint enable, automation, and periodic switches, mirrored checkpoint thresholds, and watchdog timers, the workflow checkpoint mirror, verify commands and reviewers, the worktree sweep time, the MCP server fleet, and observability rows

### Requirement: Setup scope isolation

The page MUST read, export, and write only rows whose id starts with `dsh-setup-`. No other row's configuration may be listed, exported, or written by the page.

#### Scenario: Foreign rows are never written

- **WHEN** the user saves a form or imports a document
- **THEN** no row outside the `dsh-setup-` prefix is written, even when the document names one
