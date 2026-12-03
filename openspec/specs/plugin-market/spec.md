# plugin-market Specification

## Purpose

Defines the generated static catalog that makes the setup bundle and individual plugin bundles discoverable and installable through DSH's native plugin market, with immutable version pinning and host compatibility.

## Requirements

### Requirement: Format-1 index generation

The release process SHALL generate a JSON plugin market index conforming to format 1, containing one entry for the setup bundle and one entry for each published plugin bundle, with a localized market title and per-plugin display metadata.

#### Scenario: Release generation

- **WHEN** a release tag is created
- **THEN** the generator emits an index whose entries describe the setup bundle and every published plugin bundle.

#### Scenario: Invalid document rejection

- **WHEN** generated content violates a format-1 rule, such as a missing required field or an undeclared metadata reference
- **THEN** publication is blocked and the offending JSON path is reported.

### Requirement: Immutable version pinning

Every listed version MUST reference an immutable source: a 40-hex-digit git commit SHA plus the package directory path inside the repository. The listed version MUST equal the package manifest version, and the listed publish time MUST be the source commit time.

#### Scenario: Version entry

- **WHEN** the index lists version `X.Y.Z` of a package
- **THEN** the entry's commit resolves to the tagged source, the path resolves to that package directory, and the version matches the package manifest.

#### Scenario: Non-immutable source rejection

- **WHEN** a generated version lacks a commit SHA or package path
- **THEN** the generator fails instead of publishing a mutable reference.

### Requirement: Version accumulation

A release SHALL preserve every installable version of a package that the previously published index lists, in addition to the version being released. Regeneration MUST read the previous published document instead of dropping older versions, and MUST fail rather than publish when that document cannot be read or fails validation.

#### Scenario: Second release

- **WHEN** a newer release is published
- **THEN** the index lists the new version and the previous versions, each with its original commit, publish time, and engine range.

#### Scenario: Unreadable previous index

- **WHEN** the previously published document cannot be read or fails format validation
- **THEN** publication stops and the previously deployed index remains in place.

### Requirement: Compatibility annotation

Every listed version MUST copy the package manifest's `engines.dsh` range unchanged. A version whose range is missing, blank, or invalid MUST NOT be listed.

#### Scenario: Compatible version

- **WHEN** the running DSH version satisfies a listed version's `engines.dsh`
- **THEN** the market reports the version as installable.

#### Scenario: Incompatible version

- **WHEN** the running DSH version does not satisfy a listed version's `engines.dsh`
- **THEN** the market reports the version as incompatible and offers no install action for it.

### Requirement: Install-target mapping

Each listed version MUST map to the pnpm install specification that DSH uses for git sources: `git+<repository-url>#<commit>` followed by `&path:/<package-path>` when the package is not at the repository root.

#### Scenario: Discover install

- **WHEN** a user installs a listed version from Discover
- **THEN** the install uses the generated git specification and the installed package version equals the listed version.

### Requirement: Display metadata and icons

Each plugin entry SHALL provide a localized title and description with an English fallback, and an icon that is either a relative file published beside the index or an inline image within the format's size limit.

#### Scenario: Missing optional metadata

- **WHEN** a plugin declares no title in the index
- **THEN** the market displays the package name, and discovery still succeeds.

#### Scenario: Relative icon resolution

- **WHEN** an entry references `icons/<name>.svg`
- **THEN** the browser resolves it beside the index URL and the card renders the icon.

### Requirement: Static hosting constraints

The index and its icons SHALL be served from a public HTTPS origin at a stable URL, as a direct 200 response without redirects, and the URL SHALL be documented in the repository.

#### Scenario: Add index source

- **WHEN** a user adds the documented index URL in the Discover tab
- **THEN** DSH reads the index successfully and lists its plugins.

#### Scenario: Redirect or insecure source

- **WHEN** the documented URL redirects or uses plain HTTP
- **THEN** DSH refuses to read it and reports the configured source as failed.

### Requirement: Publication gate

Index publication MUST occur only after the validation and composition checks succeed for the release commit. A failed release MUST leave the previously published index in place.

#### Scenario: Failed validation

- **WHEN** validation fails for a release candidate
- **THEN** no new index is deployed and the previously published index remains readable.

#### Scenario: Successful release

- **WHEN** validation succeeds for a tagged commit
- **THEN** the generated index and icons are deployed as one atomic publication.

### Requirement: Update visibility

A newer release SHALL make previously installed setup or plugin bundles of the same package identity
report an available update, while older listed versions remain installable for users pinning a
specific release. The index SHALL list only the current `@dsh-studio` identity and MUST NOT list an
`@dsh-setup` package. A legacy 1.x installation SHALL NOT be reported as having an update to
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
`docs/release-notes/v2.0.0.md` migration note. A tag whose validation or Pages deployment fails
MUST publish no Release, and a workflow rerun for a tag whose Release already exists MUST leave
that Release and its notes unchanged.

#### Scenario: Successful release

- **WHEN** validation and the Pages deployment succeed for tag `v<version>`
- **THEN** a GitHub Release for `v<version>` exists with generated notes

#### Scenario: First release includes the migration note

- **WHEN** tag `v2.0.0` passes validation and the Pages deployment
- **THEN** the Release body contains the generated notes and the tracked `docs/release-notes/v2.0.0.md` migration note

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
