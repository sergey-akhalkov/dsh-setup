# Spec Delta

## Purpose

Gives the setup's plugin rows one in-app settings surface with live editing and a git-trackable export of the visible override layer.

## ADDED Requirements

### Requirement: Settings section for setup rows

The Harness SHALL present a `DSH setup` section in Settings that lists every active profile row whose id starts with `dsh-setup-` and whose configuration declares at least one editable field. The section MUST NOT list rows outside that id prefix.

#### Scenario: Editable setup rows are listed

- **WHEN** the profile has active `dsh-setup-*` rows that declare editable fields
- **THEN** the section lists each one by display name and row id, with a marker when the row has a user override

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

### Requirement: Whole-row reset

Resetting an editable row SHALL clear its entire user override in one revision-guarded write, and the row MUST show the inherited values afterwards. Reset MUST be unavailable while the row declares a configured secret, so a reset can never clear a stored secret.

#### Scenario: Reset restores inheritance

- **WHEN** the user resets a row that has overrides and no configured secret
- **THEN** the row's user override is cleared in one write and the form shows the shipped values again

#### Scenario: Secret blocks reset

- **WHEN** the row declares a configured secret
- **THEN** reset is disabled with a notice and no write is made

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

The page SHALL export the user overrides that the settings surface exposes for setup rows as one JSON document with `version` 1 and a `settings` object keyed by row id. Entries and keys MUST be sorted, formatting MUST be stable, and the document MUST contain no secret value, timestamp, host name, or unevaluated expression.

#### Scenario: Export contains only exposed setup overrides

- **WHEN** the user exports settings
- **THEN** the file contains one entry per setup row with an exposed override and no entry for any other row

#### Scenario: Expression-backed value is excluded

- **WHEN** an exposed override is an unevaluated expression rather than plain data
- **THEN** the file omits that field and the page reports how many fields were excluded

#### Scenario: Repeated export is identical

- **WHEN** the user exports twice without changing any setting
- **THEN** both files are byte-identical

#### Scenario: Nothing overridden

- **WHEN** the user exports with no setup override present
- **THEN** the file is valid with an empty `settings` object and the page states that no override exists

### Requirement: Validated import with per-row report

Import SHALL validate the whole document before writing, apply only the rows it names as one atomic revision-guarded write each, and report each row as applied, unchanged, missing, or rejected. A row absent from the document MUST stay untouched; an invalid document MUST cause no write; a rejected row MUST NOT block the others.

#### Scenario: Valid document applies

- **WHEN** the user imports a valid document whose rows exist in the profile
- **THEN** each changed row is written atomically and reported as applied, and each identical row is reported as unchanged

#### Scenario: Absent row is left untouched

- **WHEN** a configured row is absent from the imported document, including an empty document
- **THEN** that row's stored override is not changed and the import is reported as having nothing to apply for it

#### Scenario: Unsupported document is refused

- **WHEN** the document is not JSON, has no `settings` object, or declares a version other than 1
- **THEN** the page reports the specific refusal and writes nothing

#### Scenario: Missing row is skipped

- **WHEN** the document names a setup row that this profile does not have
- **THEN** that row is reported as missing and the other rows still apply

#### Scenario: Rejected row does not block others

- **WHEN** a row's section fails validation, carries an expression, or the write is refused
- **THEN** that row is reported as rejected with its classification and the remaining rows still apply

### Requirement: Secrets are never portable

The export MUST NOT contain a value for any schema-declared secret slot, and the import MUST NOT write a value into a secret slot or clear an object that contains one. The page SHALL show only whether a secret is configured.

#### Scenario: Export omits secrets

- **WHEN** a setup row declares a configured secret
- **THEN** the exported document contains no value for that field and the page shows the secret as configured

#### Scenario: Import cannot clear a secret through a container

- **WHEN** the imported document removes the last visible field of an object that also contains a configured secret
- **THEN** that row is rejected and the secret's stored value survives

### Requirement: File-only configuration is named

The section SHALL state which configuration stays in the profile layer and SHALL NOT render those fields as editable.

#### Scenario: File-only categories are named

- **WHEN** the user opens the section
- **THEN** it names the question timeout and its preset switch, the Hindsight server address and export timers, the goal-continuity checkpoint switches and watchdog timers, the workflow checkpoint mirror and verify commands and reviewers, the worktree sweep time, the MCP server fleet, and observability rows

### Requirement: Setup scope isolation

The page MUST read, export, and write only rows whose id starts with `dsh-setup-`. No other row's configuration may be listed, exported, or written by the page.

#### Scenario: Foreign rows are never written

- **WHEN** the user saves a form or imports a document
- **THEN** no row outside the `dsh-setup-` prefix is written, even when the document names one
