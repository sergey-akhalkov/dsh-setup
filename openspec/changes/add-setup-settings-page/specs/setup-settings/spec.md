# Spec Delta

## Purpose

Gives the setup's plugin rows one in-app settings surface with live editing and a git-trackable export of the user's override layer.

## ADDED Requirements

### Requirement: Settings section for setup rows

The Harness SHALL present a `DSH setup` section in Settings that lists every active profile row whose id starts with `dsh-setup-` and whose configuration declares at least one editable field. The section MUST NOT list rows outside that id prefix.

#### Scenario: Editable setup rows are listed

- **WHEN** the profile has active `dsh-setup-*` rows that declare editable fields
- **THEN** the section lists each one by display name and row id, with a marker when the user overrode a field

#### Scenario: Rows without editable fields are omitted

- **WHEN** a setup row declares no editable field
- **THEN** the section does not list it

#### Scenario: Foreign rows are omitted

- **WHEN** an active row outside the `dsh-setup-` prefix declares editable fields
- **THEN** the section does not list it

### Requirement: Live editing without reload

Saving a listed field SHALL apply the new value to the running plugin without reloading the page or restarting the process. The plugin's next operation MUST observe the new value.

#### Scenario: Save applies to the next operation

- **WHEN** the user changes a listed field and saves
- **THEN** the form reports success, the page does not reload, and the plugin's next operation uses the new value

#### Scenario: Reset restores the shipped default

- **WHEN** the user resets an overridden field
- **THEN** the override is removed from the profile and the form shows the value from the shipped setup defaults

### Requirement: Revision-guarded writes

Every form write SHALL carry the configuration revision the form read. A concurrent change MUST be refused as a conflict, MUST NOT be overwritten silently, and MUST leave the user's draft visible.

#### Scenario: Concurrent change conflicts

- **WHEN** another writer changes the same row after the form read it
- **THEN** the save is refused with a conflict message, the draft stays in the form, and the stored value is unchanged

#### Scenario: Read-only profile disables writes

- **WHEN** the profile reports that it does not accept writes
- **THEN** the form disables save and reset with a notice, and export remains available

### Requirement: Deterministic export

The page SHALL export the user's overrides of setup rows as one JSON document with `version` 1 and a `settings` object keyed by row id. Entries and keys MUST be sorted, formatting MUST be stable, and the document MUST contain no timestamp, host name, or secret value.

#### Scenario: Export contains only setup overrides

- **WHEN** the user exports settings
- **THEN** the file contains one entry per setup row that has a user override and no entry for any other row

#### Scenario: Repeated export is identical

- **WHEN** the user exports twice without changing any setting
- **THEN** both files are byte-identical

#### Scenario: Nothing overridden

- **WHEN** the user exports with no setup override present
- **THEN** the file is valid with an empty `settings` object and the page states that no override exists

### Requirement: Validated import with per-row report

Import SHALL validate the whole document before writing, apply each known row as one atomic revision-guarded write, and report each row as applied, unchanged, missing, or rejected. An invalid document MUST cause no write, and a rejected row MUST NOT block the others.

#### Scenario: Valid document applies

- **WHEN** the user imports a valid document whose rows exist in the profile
- **THEN** each changed row is written atomically and reported as applied, and each identical row is reported as unchanged

#### Scenario: Unsupported document is refused

- **WHEN** the document is not JSON, has no `settings` object, or declares a version other than 1
- **THEN** the page reports the specific refusal and writes nothing

#### Scenario: Missing row is skipped

- **WHEN** the document names a setup row that this profile does not have
- **THEN** that row is reported as missing, nothing is created, and the other rows still apply

#### Scenario: Rejected row does not block others

- **WHEN** a row's section fails schema validation or the write is refused
- **THEN** that row is reported as rejected with its reason and the remaining rows still apply

### Requirement: Secrets are never portable

The export MUST NOT contain a value for any schema-declared secret slot, and the import MUST NOT write a value into one. The page SHALL show only whether a secret is configured.

#### Scenario: Export omits secrets

- **WHEN** a setup row declares a secret field that is configured
- **THEN** the exported document contains no value for that field and the page shows the secret as configured

#### Scenario: Import refuses a secret path

- **WHEN** the imported document sets a path that the row's schema declares secret
- **THEN** that row is rejected and no secret value is written

### Requirement: File-only configuration is named

The section SHALL state which structural configuration stays in the profile patch and SHALL NOT render those fields as editable.

#### Scenario: Structural categories are named

- **WHEN** the user opens the section
- **THEN** it names the MCP server fleet, observability rows, workflow verify commands and reviewers, Hindsight server address and autostart, and the worktree sweep time as file-only, and none of them appears as an editable field

### Requirement: Setup scope isolation

The page MUST read, export, and write only rows whose id starts with `dsh-setup-`. No other row's configuration may be listed, exported, or written by the page.

#### Scenario: Foreign rows are never written

- **WHEN** the user saves a form or imports a document
- **THEN** no row outside the `dsh-setup-` prefix is written, even when the document names one
