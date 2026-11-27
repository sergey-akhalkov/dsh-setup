# Spec Delta

## ADDED Requirements

### Requirement: Project identity and row namespace

The repository SHALL carry the `dsh-studio` identity in every current namespace: the repository
and Pages URL, the `@dsh-studio/` scope with `@dsh-studio/setup`, the `dsh-studio-` row id prefix
for rows that currently use `dsh-setup-`, and the `dsh-studio:` prompt-section prefix. Installer
defaults SHALL name the same repository.

#### Scenario: Current packages

- **WHEN** the repository package manifests are inspected
- **THEN** every package declares a name under `@dsh-studio/`, and the setup bundle is `@dsh-studio/setup`

#### Scenario: Current rows and sections

- **WHEN** the composition fragments, the generated patches, and the guidance plugins are inspected
- **THEN** every current row id that uses the `dsh-setup-` prefix starts with `dsh-studio-`, the approved Harness-owned `preset-goal-reviewer` row keeps its id, and the four guidance prompt sections start with `dsh-studio:`

#### Scenario: Installer defaults

- **WHEN** the installer's index and repository defaults are inspected
- **THEN** both name the new repository

#### Scenario: No mixed identity

- **WHEN** a current package name, row id, or prompt section is inspected
- **THEN** it does not keep the old `dsh-setup` spelling

#### Scenario: Historical artifacts keep the old spelling

- **WHEN** archived changes, historical status notes, review records, links to preserved archive directories, and the retired adapter row allowance are inspected
- **THEN** they still use the `dsh-setup` spelling

### Requirement: First release under the new identity

The first release published under the `dsh-studio` identity MUST be `1.0.0`, tagged `v1.0.0`, and
the index at the documented Pages URL MUST list `@dsh-studio/setup` `1.0.0` with its commit pin.
Later releases MUST keep the existing `v<version>` tag rule and are not pinned to `1.0.0`.

#### Scenario: First release under the identity

- **WHEN** the first release under the `dsh-studio` identity is tagged and published
- **THEN** it is version `1.0.0`, the tag is `v1.0.0`, and the index lists `@dsh-studio/setup` `1.0.0` with its commit pin

#### Scenario: Later release under the identity

- **WHEN** a version after `1.0.0` is released under `dsh-studio`
- **THEN** it is tagged `v<version>` under the existing release rule and this requirement imposes no further version

### Requirement: Legacy setup migration

The installer SHALL detect a target profile that depends on or selects `@dsh-setup/setup` or a
standalone `@dsh-setup/plugin-*` bundle before writing anything, refuse the run, and name the
offending bundle, its removal, and the rerun command. It MUST NOT install the new setup beside a
legacy bundle, remove the dependency, or rewrite the profile patch. The refusal is the one-time
cross-scope migration; a profile that already selects `@dsh-studio/setup` reruns as the update
requirement describes.

#### Scenario: Legacy profile refused

- **WHEN** the target profile still depends on or selects `@dsh-setup/setup`
- **THEN** the installer stops before changing any file and names the legacy bundle and the removal-and-rerun action

#### Scenario: Standalone legacy plugin refused

- **WHEN** the target profile depends on or selects a standalone `@dsh-setup/plugin-*` bundle and no legacy setup bundle
- **THEN** the installer stops before changing any file, names that bundle and the replacement choice, and installs nothing

#### Scenario: Both setups never compose

- **WHEN** the installer refuses a legacy profile
- **THEN** the profile's bundle selection and patch are unchanged and `@dsh-studio/setup` is not installed

#### Scenario: Fresh profile unaffected

- **WHEN** the target profile has no legacy setup and no standalone legacy first-party plugin bundle
- **THEN** the installer proceeds with its normal install and verification

### Requirement: Legacy migration documentation

The installation documentation SHALL name the pre-migration snapshot, the removal steps for the
legacy setup and standalone plugin bundles, the replacement choice (the full new setup or the
matching `@dsh-studio/plugin-*` bundle, never both), the stale row-id retarget with its
verification, and the fact that a market or direct install bypasses the installer guard.

#### Scenario: Stale row overrides documented

- **WHEN** the installation documentation is read
- **THEN** it names the `dsh-setup-…` profile-patch row ids that stop applying, their `dsh-studio-…` spelling, and how to verify the retargeted override after installation

#### Scenario: Market install bypass documented

- **WHEN** the installation documentation is read
- **THEN** it states that a market or direct `dsh plugin add` installation bypasses the installer guard, so the legacy bundles must be removed first

### Requirement: Resolved setup source

Before writing to any profile, the installer SHALL verify that the source it resolved is the
`@dsh-studio/setup` package: the selected index entry names it, a local checkout declares it, and
an explicit `-SetupVersion` or release-tag fallback is at or above `1.0.0`. A legacy source MUST be
refused before any write, including in a dry run.

#### Scenario: Explicit legacy version refused

- **WHEN** the installer is run with `-SetupVersion 0.62.2`
- **THEN** it stops before changing any file, names the new identity, and installs nothing

#### Scenario: Legacy-tag fallback refused

- **WHEN** the index offers no `@dsh-studio/setup` entry and every release tag predates `1.0.0`
- **THEN** the tag fallback is refused before any profile write and names the new identity

#### Scenario: Legacy local checkout refused

- **WHEN** a local setup source declares the legacy package name
- **THEN** the installer stops before changing any file

#### Scenario: New identity resolved

- **WHEN** the index, an explicit version, the tag fallback, or a local checkout resolves `@dsh-studio/setup` at or above `1.0.0`
- **THEN** the install proceeds with its normal verification

#### Scenario: Dry run reports the same refusal

- **WHEN** the installer runs with its dry-run option and a legacy source would be resolved
- **THEN** the run reports the refusal and changes no file

### Requirement: Explicit setup spec verification

An explicit `-SetupSpec` SHALL remain the documented user-chosen source. Before reporting success,
the run MUST verify that the installed package name is `@dsh-studio/setup` and that the installed
version equals the resolved version.

#### Scenario: Explicit spec verified after install

- **WHEN** the run uses an explicit `-SetupSpec`
- **THEN** the installed package name and version are verified before the run reports success

## MODIFIED Requirements

### Requirement: Portable defaults and local precedence

The setup patch SHALL carry owner defaults: default model and reasoning effort, theme, UI preferences, agent preset selection, the observability signal map that attributes the shipped plugins' tools and injected message source kinds to their owning plugin, and the shipped lazy MCP configuration (the `dsh-studio-mcp-lazy` row configured with `nuphus-mcp` and `serena`; no static `@deepseek-ai/dsh-mcp-client` row for either server). It MUST NOT modify the profile's own patch file, and the profile patch MUST continue to take precedence over the setup layer.

#### Scenario: Fresh profile defaults

- **WHEN** the setup is installed into a profile whose own patch is empty
- **THEN** the setup's model, theme, UI, and preset defaults are effective without further configuration

#### Scenario: Nuphus lazy default

- **WHEN** the setup is installed with no MCP override in the profile patch
- **THEN** the composed profile lists `nuphus-mcp` and `serena` in the lazy row and mounts no static adapter row for either server

#### Scenario: Local override

- **WHEN** the profile patch already sets a value that the setup also sets
- **THEN** the profile value is effective and the profile patch file is not modified by installation

#### Scenario: Restore the static Nuphus adapter

- **WHEN** the profile patch adds a static `@deepseek-ai/dsh-mcp-client` row for `nuphus-mcp` and removes the lazy Nuphus entry
- **THEN** the static adapter is effective and the lazy row starts no process; the setup does not ship that static row

#### Scenario: Observability attribution default

- **WHEN** the setup is installed with no observability override in the profile patch
- **THEN** the composed observability row carries the shipped signal map, and the Observability view attributes a mapped tool to its plugin row

### Requirement: Update by rerunning the installer

Rerunning the documented install command on an installation that already selects `@dsh-studio/setup`
SHALL update it to the newest released setup version of the same package identity. The installer MUST
verify that the installed version is the version it resolved, and MUST fail the run when they
differ. A rerun on a profile that still selects the legacy `@dsh-setup/setup` identity is the
one-time cross-scope migration, not an update: the installer MUST refuse it as the legacy migration
requirement defines and MUST NOT install `@dsh-studio/setup` beside it.

#### Scenario: Newer release available

- **WHEN** a newer release of `@dsh-studio/setup` is published and the user reruns the documented command on a profile that selects `@dsh-studio/setup`
- **THEN** the newer setup version is installed, the existing bundle selection keeps its order with the setup bundle last, and the run reports the installed version

#### Scenario: Refused 0.x rerun

- **WHEN** the user reruns the documented command on a 0.x profile that still selects `@dsh-setup/setup`
- **THEN** the run is refused as the legacy migration before changing any file, reports that removal and rerun are required, and does not treat the legacy profile as an update target

#### Scenario: Already current

- **WHEN** the resolved version is already installed
- **THEN** the run changes no bundle selection and reports the installed version matching the resolved one

#### Scenario: Version mismatch after installation

- **WHEN** the installed setup version differs from the version the run resolved
- **THEN** the run fails the verification and names both versions

#### Scenario: Unresolvable release

- **WHEN** neither the market index nor the release tags can be read
- **THEN** the run fails before changing the profile and names the override options for pinning a version or a package spec
