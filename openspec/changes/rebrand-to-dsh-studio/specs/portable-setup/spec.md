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

The first release published under the `dsh-studio` identity MUST be `2.0.0`, tagged `v2.0.0`, and
the index at the documented Pages URL MUST list `@dsh-studio/setup` `2.0.0` with its commit pin.
Later releases MUST keep the existing `v<version>` tag rule and are not pinned to `2.0.0`.

#### Scenario: First release under the identity

- **WHEN** the first release under the `dsh-studio` identity is tagged and published
- **THEN** it is version `2.0.0`, the tag is `v2.0.0`, and the index lists `@dsh-studio/setup` `2.0.0` with its commit pin

#### Scenario: Later release under the identity

- **WHEN** a version after `2.0.0` is released under `dsh-studio`
- **THEN** it is tagged `v<version>` under the existing release rule and this requirement imposes no further version

### Requirement: Legacy setup migration

The installer SHALL detect a profile that depends on or selects `@dsh-setup/setup` or a standalone
`@dsh-setup/plugin-*` bundle before writing anything, refuse, and name the offending bundle, its
removal, and the rerun command. The refusal makes no installation or removal and leaves the
selection and patch unchanged; it does not rewrite the patch. A profile with no legacy bundle that
selects `@dsh-studio/setup` reruns as the update requirement describes.

#### Scenario: Legacy profile refused

- **WHEN** the target profile still depends on or selects `@dsh-setup/setup`
- **THEN** the installer stops before changing any file and names the legacy bundle and the removal-and-rerun action

#### Scenario: Standalone legacy plugin refused

- **WHEN** the target profile depends on or selects a standalone `@dsh-setup/plugin-*` bundle and no legacy setup bundle
- **THEN** the installer stops before changing any file, names that bundle and the replacement choice, and installs nothing

#### Scenario: Only one setup after refusal

- **WHEN** the installer refuses a legacy profile that does not yet select `@dsh-studio/setup`
- **THEN** the run installs nothing, and the selection and patch are unchanged, so no second setup is added

#### Scenario: Fresh profile unaffected

- **WHEN** the target profile has no legacy setup and no standalone legacy first-party plugin bundle
- **THEN** the installer proceeds with its normal install and verification

### Requirement: Legacy detection precedence

The migration detection MUST take precedence whenever any legacy dependency or selection remains,
even when the target profile also selects `@dsh-studio/setup`. A mixed profile MUST be treated as
legacy: the run refuses before writing and installs or removes nothing, so its pre-existing
packages, selection, and files remain as they were.

#### Scenario: Mixed profile refused

- **WHEN** the target profile selects both `@dsh-setup/setup` and `@dsh-studio/setup`, or a legacy plugin bundle beside the new setup
- **THEN** the installer stops before writing, performs no installation or removal, and leaves the pre-existing packages, selection, and patch unchanged

#### Scenario: Legacy wins over update

- **WHEN** a mixed profile also satisfies the update requirement's precondition
- **THEN** the migration requirement applies, no update is attempted, and the refusal names the legacy bundle and the removal-and-rerun action

### Requirement: Legacy migration documentation

The installation documentation SHALL name the pre-migration snapshot, the removal steps for the
legacy setup and standalone plugin bundles, and the replacement choice: the full new setup or the
matching `@dsh-studio/plugin-*` bundle, never both. It SHALL state that a market or direct install
bypasses the installer guard, so the legacy bundles are removed first, and that `pnpm dogfood`
refuses a legacy Desktop copy and points to the copy-only rehearsal.

#### Scenario: Market install bypass documented

- **WHEN** the installation documentation is read
- **THEN** it states that a market or direct `dsh plugin add` installation bypasses the installer guard, so the legacy bundles must be removed first

#### Scenario: Dogfood legacy copy documented

- **WHEN** the installation documentation is read
- **THEN** it states that the dogfood command refuses a copied legacy profile and points to the copy-only migration rehearsal

### Requirement: Counterpart-bound retargeting

Prefix substitution SHALL apply only to a package or row that has a current `@dsh-studio`
counterpart. The migration documentation SHALL name each `dsh-setup-…` row id to retarget, how to
verify its effective value, and the four `mounted.section` replacements (`dsh-setup:ponytail`,
`dsh-setup:working-principles`, `dsh-setup:rtk`, `dsh-setup:serena` to `dsh-studio:`) for an
observability override copied from the shipped map.

#### Scenario: Stale row overrides documented

- **WHEN** the installation documentation is read
- **THEN** it names the `dsh-setup-…` profile-patch row ids that stop applying, their `dsh-studio-…` spelling, and how to verify the retargeted override after installation

#### Scenario: Observability sections documented

- **WHEN** the installation documentation is read
- **THEN** it names the four `mounted.section` replacements and states that a copied observability map must use them or report `not mounted`

### Requirement: Retired identity ids

An id with no current counterpart MUST keep its old spelling in the migration instructions. The
documentation SHALL route the removed `dsh-setup-delegation-rules` intent to the workflows
`reviewers` map and shipped definitions, and SHALL state that the retired `dsh-setup-nuphus-mcp`
and `dsh-setup-serena` rows stay no-ops whose server control is the lazy-server list or a static
adapter row.

#### Scenario: Delegation-rules migration documented

- **WHEN** the installation documentation is read
- **THEN** it names the workflows `reviewers` map and definitions as the removed row's replacement and offers no renamed plugin package

#### Scenario: Retired adapter opt-out documented

- **WHEN** the installation documentation is read
- **THEN** it keeps the retired row ids and names the lazy-server list or a static adapter row as the server control

### Requirement: Resolved setup source

Before changing the target profile, the installer SHALL verify that the index entry names
`@dsh-studio/setup`, that an explicit version or tag fallback is at or above `2.0.0`, that the
package manifest at the resolved commit and subdirectory declares `@dsh-studio/setup` with the
resolved version, and that a local checkout's manifest does the same. Any mismatch MUST be refused
before a target-profile write, including in a dry run, and the same commit or directory is
installed.

#### Scenario: Explicit legacy version refused

- **WHEN** the installer is run with `-SetupVersion 0.62.2`
- **THEN** it stops before changing any file, names the new identity, and installs nothing

#### Scenario: Legacy-tag fallback refused

- **WHEN** the index offers no `@dsh-studio/setup` entry and every release tag predates `2.0.0`
- **THEN** the tag fallback is refused before any profile write and names the new identity

#### Scenario: Correctly named entry with a legacy manifest refused

- **WHEN** an index entry named `@dsh-studio/setup` points at a commit whose `packages/setup` manifest is a legacy package or a different version
- **THEN** the installer refuses before changing the target profile and installs nothing

#### Scenario: Fallback tag with a mismatched manifest refused

- **WHEN** the tag fallback resolves a tag whose `packages/setup` manifest is not `@dsh-studio/setup` at the resolved version
- **THEN** the installer refuses before changing the target profile and installs nothing

#### Scenario: Legacy local checkout refused

- **WHEN** a local setup source declares the legacy package name
- **THEN** the installer stops before changing any file

#### Scenario: New identity resolved

- **WHEN** the index, an explicit version, the tag fallback, or a local checkout resolves `@dsh-studio/setup` at or above `2.0.0` with a matching manifest
- **THEN** the install proceeds with its normal verification

#### Scenario: Verified source installed

- **WHEN** the manifest at the resolved commit and subdirectory matches
- **THEN** the installer installs that same commit and subdirectory, not a re-resolved alternative

#### Scenario: Dry run reports the same refusal

- **WHEN** the installer runs with its dry-run option and a legacy or mismatched source would be resolved
- **THEN** the run reports the refusal and changes no file

### Requirement: Explicit setup spec verification

An explicit `-SetupSpec` SHALL be verified outside the target profile before use: a directory's
manifest is read directly, and a Git spec is resolved and staged at its commit. The manifest MUST
declare `@dsh-studio/setup` at the resolved version; otherwise the run refuses before a
target-profile write. The verified directory or commit is installed.

#### Scenario: Legacy local override refused

- **WHEN** an already-migrated profile is given a legacy local checkout through `-SetupSpec`, in normal or dry-run mode
- **THEN** the installer stops before changing the target profile, names the new identity, and the profile's files are unchanged

#### Scenario: Git override pinned to its commit

- **WHEN** the explicit spec is a Git spec
- **THEN** the resolved commit is staged, its manifest verified, and that same commit installed

### Requirement: Packed source verification

A packed source — a local `.tgz`, an archive URL, or a registry spec resolved to its tarball —
SHALL be staged from its exact bytes and its manifest read from the archive. A legacy or
version-mismatched manifest MUST be refused before a target-profile write. The verified archive
SHALL be retained as an immutable content-addressed file under the profile and installed from that
retained copy; only the temporary staging location is removed.

#### Scenario: Packed archive override installed

- **WHEN** a packed archive's manifest declares `@dsh-studio/setup` at the resolved version
- **THEN** the exact archive is retained, installed from the retained copy, and the run verifies the installed package name and version

#### Scenario: Legacy packed archive refused

- **WHEN** a packed archive's manifest declares the legacy package or a mismatched version
- **THEN** the run refuses before changing the target profile

#### Scenario: Packed install survives staging cleanup

- **WHEN** the packed source is installed and the temporary staging location is removed
- **THEN** the profile records the retained content-addressed archive, and a reinstall from the saved manifest and lockfile in a clean fixture profile with a fresh empty package store resolves it

### Requirement: Immutable archive retention

Each verified packed archive SHALL be retained as one immutable file keyed by its content digest.
Two archives that declare the same package name and version but differ in bytes MUST each keep
their own retained file, so every saved lockfile can reinstall from the archive it recorded.

#### Scenario: Two builds of one version

- **WHEN** two packed archives declare `@dsh-studio/setup` at the same version with different bytes
- **THEN** both retained files remain, and each saved manifest and lockfile reinstalls from its own archive in a clean fixture profile with a fresh empty package store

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

### Requirement: Non-destructive owner-profile verification

The repository SHALL provide a dogfood command that verifies the installer against a copy of the current machine's Desktop profile. The command MUST NOT write that profile, stop or restart the running Harness, or disturb any Harness home outside the throwaway copy. The installer MUST refuse to close the Harness whose process tree hosts the calling shell. The command's owner-row preservation check SHALL treat `dsh-setup-nuphus-mcp`, `dsh-setup-serena`, and the removed `dsh-setup-delegation-rules` as explicitly retired rows that may disappear from the composed copy, while every other owner-patched row MUST keep its effective config. When the copied profile still depends on or selects the legacy setup or a standalone `@dsh-setup/plugin-*` bundle, the command MUST stop before composing or installing, name the legacy bundles, and direct the user to the copy-only migration rehearsal; it MUST NOT remove the legacy bundle, edit the copied patch, or migrate the profile. Before composing the copy, the command SHALL copy every retained archive the copied manifest references to the same relative path in the throwaway profile.

#### Scenario: Dogfood on the owner's machine

- **WHEN** a developer runs the documented dogfood command from a shell hosted by the running Harness and the copied profile depends on or selects no legacy bundle
- **THEN** the installer runs against a throwaway copy of the profile, the composed copy shows the setup rows and defaults effective, every owner-patched row except the retired rows (the retired adapters and the removed delegation row) keeps its effective config, the retired rows may be absent, and the live profile's files are byte-identical afterwards

#### Scenario: Live install from a hosted shell

- **WHEN** the installer is asked to target the `desktop` profile from a shell hosted by the running Harness
- **THEN** it stops before changing anything and points to the external-PowerShell and dogfood alternatives

#### Scenario: Retired adapter row override

- **WHEN** the owner's profile patch still targets `dsh-setup-nuphus-mcp` or `dsh-setup-serena` and the installed composition omits that row
- **THEN** the dogfood preservation check reports the intended retirement, does not fail for the missing retired row, and still fails when an active owner-patched row disappears

#### Scenario: Migrated profile keeps the orphaned delegation row

- **WHEN** the migrated owner profile's patch retains the inert `dsh-setup-delegation-rules` entry and an active owner-patched row is missing from the composed copy
- **THEN** the run accepts the orphaned entry as intended retirement and still fails for the missing active row

#### Scenario: Both retired overrides accepted

- **WHEN** the migrated owner profile's patch retains a retired adapter override and the orphaned `dsh-setup-delegation-rules` entry while every active owner-patched row keeps its effective config
- **THEN** the run accepts both retired overrides and reports no failure for either

#### Scenario: Packed installation copied

- **WHEN** the migrated owner profile records a profile-local retained archive and the dogfood copy is composed with a fresh package store
- **THEN** the archive exists at the same relative path in the throwaway profile and the baseline composition resolves it

#### Scenario: Legacy owner profile refused

- **WHEN** the copied Desktop profile still depends on or selects the legacy setup or a standalone `@dsh-setup/plugin-*` bundle
- **THEN** the command stops before composing or installing, names the legacy bundles, points to the copy-only migration rehearsal, and leaves the copied and live profile files unchanged

### Requirement: Update by rerunning the installer

Rerunning the documented install command on an installation that already selects `@dsh-studio/setup`
SHALL update it to the newest released setup version of the same package identity. The installer MUST
verify that the installed version is the version it resolved, and MUST fail the run when they
differ. A rerun on a profile that still depends on or selects any legacy `@dsh-setup` bundle is the
one-time cross-scope migration, not an update: legacy detection takes precedence even when the
profile also selects `@dsh-studio/setup`, and the installer MUST refuse it as the legacy migration
requirement defines, installing or removing nothing during the run.

#### Scenario: Newer release available

- **WHEN** a newer release of `@dsh-studio/setup` is published and the user reruns the documented command on a profile that selects `@dsh-studio/setup`
- **THEN** the newer setup version is installed, the existing bundle selection keeps its order with the setup bundle last, and the run reports the installed version

#### Scenario: Refused 1.x rerun

- **WHEN** the user reruns the documented command on a 1.x profile that still selects `@dsh-setup/setup`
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
