# Spec Delta

## MODIFIED Requirements

### Requirement: Update visibility

A newer release SHALL make previously installed setup or plugin bundles of the same package identity
report an available update, while older listed versions remain installable for users pinning a
specific release. The index SHALL list only the current `@dsh-studio` identity and MUST NOT list an
`@dsh-setup` package. A legacy 0.x installation SHALL NOT be reported as having an update to
`@dsh-studio/setup`: the new entry is a different package identity, and the installation guide names
the manual removal and reinstall migration.

#### Scenario: Newer version available

- **WHEN** the index lists a newer version of the installed `@dsh-studio` bundle
- **THEN** the market reports an update for that entry

#### Scenario: Older version pinned

- **WHEN** a user installs an older listed version of a `@dsh-studio` bundle
- **THEN** the entry's page offers that version and installation proceeds with its pinned commit

#### Scenario: Legacy identity is not an update

- **WHEN** a profile has `@dsh-setup/setup` installed and the index lists `@dsh-studio/setup`
- **THEN** the market reports no available update for the legacy bundle, the legacy package is not listed, and the installation guide names the removal-and-rerun migration

### Requirement: GitHub Release publication

A release tag `v<version>` that passes the release gate SHALL publish a GitHub Release for that tag
whose notes GitHub generates from repository history. For the first release under the
`dsh-studio` identity, the body SHALL also include the tracked
`docs/release-notes/v1.0.0.md` migration note. A tag whose validation or Pages deployment fails
MUST publish no Release, and a workflow rerun for a tag whose Release already exists MUST leave
that Release and its notes unchanged.

#### Scenario: Successful release

- **WHEN** validation and the Pages deployment succeed for tag `v<version>`
- **THEN** a GitHub Release for `v<version>` exists with generated notes

#### Scenario: First release includes the migration note

- **WHEN** tag `v1.0.0` passes validation and the Pages deployment
- **THEN** the Release body contains the generated notes and the tracked `docs/release-notes/v1.0.0.md` migration note

#### Scenario: Failed validation

- **WHEN** validation fails for a tagged commit
- **THEN** no GitHub Release is created for that tag

#### Scenario: Failed Pages deployment

- **WHEN** validation passes but the Pages deployment fails
- **THEN** no GitHub Release is created for that tag and the previously published index remains in place

#### Scenario: Rerun with an existing Release

- **WHEN** the release workflow runs again for a tag whose GitHub Release already exists
- **THEN** the run leaves that Release and its notes unchanged and does not fail on its existence

### Requirement: Discover route documentation

The installation guide SHALL show the Discover route for installing the setup market: enable the
Custom plugin markets bundle, open Discover, add the documented index URL, and select the
`dsh-studio` setup entry. It MUST include a screenshot of Discover with the `dsh-studio` market index
added, with descriptive alt text, and the tracked image and text MUST contain no machine path,
credential, or private session content. The same image file, `docs/images/discover-market.png`, and
the same descriptive alt text SHALL appear in `README.md` and the installation guide.

#### Scenario: Reader follows the guide

- **WHEN** a reader opens the installation guide's manual install section
- **THEN** the steps name the toggle, the tab, the index URL, and the `dsh-studio` setup entry, and a screenshot shows Discover with the `dsh-studio` market added

#### Scenario: Screenshot is accessible

- **WHEN** the screenshot is read as text or rendered without images
- **THEN** its alt text describes Discover with the `dsh-studio` index and setup entry, and the numbered steps still carry the full route

#### Scenario: No machine data in the tracked image

- **WHEN** the tracked repository is inspected
- **THEN** the screenshot shows no machine path, user name, credential, session title, or private content

#### Scenario: Renamed market shown

- **WHEN** the tracked image and both alt texts are inspected
- **THEN** the image shows the `dsh-studio` market title and setup card, and neither the image nor either alt text carries the previous identity's name

#### Scenario: Both descriptions agree

- **WHEN** the image or its alt text changes
- **THEN** `README.md` and the installation guide carry the same image file and the same alt text
