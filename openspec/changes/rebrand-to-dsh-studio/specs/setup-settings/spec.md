# Spec Delta

## MODIFIED Requirements

### Requirement: Settings section for setup rows

The Harness SHALL present a `DSH studio` section in Settings that lists every active profile row whose id starts with `dsh-studio-` and whose configuration the settings mirror exposes. Rows that declare at least one editable field appear under `Live settings`; every other exposed setup row appears under `Managed in the profile file`. The section MUST NOT list rows outside that id prefix.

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

### Requirement: Setup scope isolation

The page MUST read, export, and write only rows whose id starts with `dsh-studio-`. No other row's configuration may be listed, exported, or written by the page.

#### Scenario: Foreign rows are never read or written

- **WHEN** the user saves a form or imports a document naming an id outside the `dsh-studio-` prefix
- **THEN** no foreign row controller is read or written: the id is classified from the profile snapshot alone, and no value is written
