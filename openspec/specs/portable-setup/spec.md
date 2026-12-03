# portable-setup Specification

## Purpose

Defines how a single installable bundle and one installer command reproduce a complete personal DeepSeek Harness setup on another machine or for another developer, without hand-editing profiles, without a routine of manual toggles, and without swallowing machine-local ownership.

## Requirements

### Requirement: Single-bundle installation

The repository SHALL publish one setup bundle that, when installed through the native DSH bundle mechanism, composes the full personal setup. Installing it MUST NOT require manual edits to the profile manifest or its patch file.

#### Scenario: Install from a configured market index

- **WHEN** a user installs the setup bundle from a market index in the Discover tab
- **THEN** DSH installs the bundle's dependency packages, selects the bundle, applies its patch, and the running profile contains the setup's rows.

#### Scenario: Install from a commit-pinned git specification

- **WHEN** a user installs the setup bundle by a commit-pinned git spec without any market index
- **THEN** DSH produces the same composed profile rows as the index installation.

#### Scenario: Install with the one-command installer

- **WHEN** a user runs the documented installer command on a new machine
- **THEN** the installer enables the documented shipped bundles, installs the setup bundle, and the composed profile contains the setup rows and owner defaults.

### Requirement: One-command installation

The repository SHALL ship a single installer command that reproduces the complete setup on a prepared machine: enable the documented shipped bundles through the profile's native bundle selection, install any registry bundles declared in `dsh.json` through the native plugin manager, install the setup bundle at a pinned release, verify the result, and restart DeepSeek Harness. The installation guide SHALL document that command as one PowerShell pipeline, and running it MUST NOT terminate the caller's session.

#### Scenario: Fresh machine

- **WHEN** a user runs the installer on a machine where DeepSeek Harness has been started once and quit
- **THEN** the profile selects every documented bundle and the setup bundle, the setup bundle is last in the selection, and the composed profile contains every plugin row and owner default.

#### Scenario: Running application

- **WHEN** the installer starts while DeepSeek Harness is running
- **THEN** it closes the application before writing the profile and starts it again after installation, unless the user passed the option that forbids stopping it.

#### Scenario: Missing profile

- **WHEN** the target profile does not exist
- **THEN** the installer stops with an instruction to start DeepSeek Harness once so that the profile is created.

#### Scenario: Documented one-line form

- **WHEN** a user runs the documented single-pipeline command in an ordinary PowerShell window with no options
- **THEN** the installer runs its default installation and returns to the same window, which stays open with the run's exit status

#### Scenario: Failed run keeps the session

- **WHEN** the documented single-pipeline command stops on a failed precondition
- **THEN** it reports the cause, leaves the caller's window usable, and reports a non-zero exit status to a non-interactive caller

#### Scenario: Checkout directory is not a source

- **WHEN** the documented single-pipeline command runs from a directory that happens to contain a repository checkout
- **THEN** it installs the resolved release rather than that checkout

### Requirement: Installer leaves user-owned state untouched

The installer MUST NOT modify the profile's own patch file or its non-bundle settings. It MUST keep a profile-manifest backup before changing anything and MUST be safe to rerun.

#### Scenario: Rerun

- **WHEN** the installer runs again on an already configured profile
- **THEN** the bundle selection and the profile patch are unchanged and no package is installed twice.

#### Scenario: Profile patch is user-owned

- **WHEN** the installer enables bundles and installs the setup
- **THEN** the profile's `cordis.patch.yml` is byte-identical to before the run.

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

### Requirement: Dependency-contained plugins

The setup bundle MUST declare as package dependencies every repository plugin package whose rows its patch mounts, so that one installation provides all plugin code. A configuration-only adapter row MAY mount a package that the Harness installation provides; that package MUST NOT be duplicated as a setup dependency. A read-only reviewer preset declaration row MAY mount the Harness-provided `@deepseek-ai/dsh-agent-preset` package and Harness-provided read-only tool plugins; those packages MUST NOT be duplicated as setup dependencies.

#### Scenario: Fresh profile

- **WHEN** the setup bundle is installed into a profile that declares none of the plugin packages
- **THEN** every plugin module referenced by the setup patch resolves and mounts.

#### Scenario: Missing dependency detection

- **WHEN** a plugin row is present in the setup patch but its repository package is absent from the setup bundle's dependencies
- **THEN** release validation fails before publication.

#### Scenario: Self-contained git installation

- **WHEN** the setup bundle is installed from its commit-pinned git spec
- **THEN** every declared plugin package's code arrives with that single installation, without a registry lookup or an additional install step.

#### Scenario: Harness-provided adapter target

- **WHEN** the setup patch contains a configuration-only adapter row that names a package shipped with the Harness
- **THEN** the setup manifest does not declare that package as a dependency, and the row resolves from the Harness installation without a second copy.

#### Scenario: Harness-provided preset declaration

- **WHEN** the setup patch contains a `preset-goal-reviewer` declaration that names `@deepseek-ai/dsh-agent-preset` and Harness-provided read-only tool plugins
- **THEN** the setup manifest does not declare those Harness packages as dependencies, the declaration mounts, and the goal-continuity gate applies the reviewer allowlist

### Requirement: Generated composition patch

The setup bundle's patch MUST be generated from per-plugin composition fragments. The committed patch MUST be reproducible from those fragments, and validation MUST fail when the committed patch differs from the generated result.

#### Scenario: Regeneration

- **WHEN** a plugin composition fragment changes
- **THEN** the generator updates the setup patch, and the validation workflow reports a non-reproducible patch until the committed file is regenerated.

### Requirement: Scoped patch entries

The setup patch SHALL insert only rows contributed by the setup and SHALL override shipped rows
only for explicit defaults. An explicit default MAY target a row the setup itself inserts, including
setting `disabled: true`; a configuration override MUST restate the complete configuration the target
row requires, while a disable override carries no configuration. The setup MUST NOT re-implement a
shipped bundle's rows or alter the profile's bundle selection list, and the profile's own patch MUST
remain the final authority over every setup override.

#### Scenario: Shipped bundle change

- **WHEN** the setup patch does not mention a shipped row
- **THEN** that row remains governed by the shipped bundle layer and its configuration is unchanged

#### Scenario: Setup row default

- **WHEN** an explicit default targets a row the setup inserts and sets its configuration or disables it
- **THEN** the generated setup patch applies the override to the row (a setup-row disable is part of its insert entry), and the composed profile shows it

#### Scenario: Profile override of a setup default

- **WHEN** the profile patch restates or re-enables a row the setup also configures
- **THEN** the profile value is effective and the setup default does not override it

#### Scenario: Bundle selection preserved

- **WHEN** the setup bundle is installed
- **THEN** the profile's `dsh.profile.bundles` list is unchanged except for the appended setup bundle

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

### Requirement: Experimental bundle prerequisites documented

The installation guide SHALL list every shipped optional bundle the setup expects and name the Plugins toggle that enables it. The setup bundle's patch MUST NOT duplicate shipped experimental rows. The one-command installer SHALL select exactly the documented bundle names, using the same profile selection the toggles update, and MUST NOT rewrite those bundles' rows.

#### Scenario: New machine guidance

- **WHEN** a user sets up a new machine by following the installation guide
- **THEN** the documented installer command or the listed toggles, index source, and install step produce the expected capability set.

#### Scenario: Manual and installer paths agree

- **WHEN** a user compares the bundles selected by the installer with the toggles the guide lists
- **THEN** both name the same bundles in the same configuration.

#### Scenario: Setup alone stays pure

- **WHEN** the setup bundle is installed without the installer
- **THEN** it adds no shipped bundle to the profile selection and duplicates no shipped row.

### Requirement: Prebuilt distribution

Packages installed from git SHALL include their built runtime files generated from the tagged source. No published package may require an install-time build script for normal installation.

#### Scenario: Git installation without build approval

- **WHEN** a user installs the setup bundle or a plugin package from a commit-pinned git spec
- **THEN** no build step requires approval and no `allowBuilds` entry is necessary.

#### Scenario: Reproducible published runtime

- **WHEN** the release process rebuilds the published packages from the tagged source
- **THEN** the rebuilt runtime files match the committed files, and a difference blocks the release.

#### Scenario: Build-script rejection

- **WHEN** a published package manifest declares a `prepare` or install-time build script
- **THEN** release validation fails.

### Requirement: Compatibility declaration and release gate

Every published package SHALL declare an `engines.dsh` range covering the supported DSH versions.
That range MUST be the installer's only version allowlist, and the repository MUST NOT maintain a
separate exact-version list. The installer SHALL accept every DSH version inside the range and MUST
reject every version outside it before changing anything, naming the range and the next action. A
release MUST be blocked unless the composed setup profile and the throwaway installer exercise pass
for the range's lower bound, the runtime, and the newest published DSH version satisfying the range.
When the registry cannot be queried during validation, the release MAY proceed against the range's
lower bound and the runtime, and the degraded matrix MUST be reported in the job log.

#### Scenario: Unsupported runtime

- **WHEN** a user installs a package on a DSH version outside its `engines.dsh` range
- **THEN** DSH refuses the installation and reports the unmet requirement

#### Scenario: Composition validation

- **WHEN** a release candidate is validated
- **THEN** the DSH CLI composes a temporary profile with the setup bundle installed and the check passes for the range floor, the runtime, and the newest published matching version when it can be resolved before publication, and the installer passes its throwaway-profile exercise on each of them

#### Scenario: Installer preflight

- **WHEN** the installer runs on a DSH version outside the range
- **THEN** it reports the range and changes nothing

#### Scenario: In-range prerelease accepted

- **WHEN** the installed DSH version satisfies `engines.dsh` but was never named in a version list
- **THEN** the installer reports the version and proceeds with the installation

#### Scenario: Below the floor rejected

- **WHEN** the installed DSH version sorts below the range's lower bound (for example `0.2.1-rc.2`)
- **THEN** the installer reports the range and changes nothing

#### Scenario: At or above the ceiling rejected

- **WHEN** the installed DSH version is the range's upper bound or newer (for example `0.3.0`)
- **THEN** the installer reports the range and changes nothing

#### Scenario: Release gate follows the range

- **WHEN** a newly published DSH version satisfies the range
- **THEN** the next release validation tests it without a version-list edit, and the release is blocked unless it passes

#### Scenario: Registry unavailable during validation

- **WHEN** the published-version lookup fails during release validation
- **THEN** validation runs against the range floor and the runtime, the job log names the skipped newest-version check, and publication is not blocked by the lookup alone

### Requirement: No secrets or machine data

The repository MUST NOT contain credentials, session data, machine-specific absolute paths, or copies of shared agent skills and instructions. Provenance-pinned third-party skill content shipped inside a plugin bundle is permitted: it arrives with the bundle, carries its upstream license, and is verified against a committed pin; user-owned skills and instructions under `~/.agents` and the workspace remain machine-local and are not shipped.

#### Scenario: Repository validation

- **WHEN** the validation workflow inspects repository content
- **THEN** it fails on credential files, session artifacts, or absolute machine paths in manifests and patches.

#### Scenario: Packaged third-party content

- **WHEN** the validation workflow inspects a vendored upstream skill and license that match their committed provenance record
- **THEN** it accepts them and does not treat them as user-owned machine data.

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

### Requirement: Administrator desktop shortcut

The installer SHALL create or repair the fixed `DeepSeek Harness (Administrator)` shortcut on the current user's Desktop by default when the installed Desktop app can be resolved. The shortcut SHALL start the installed Desktop app through a Windows UAC elevation prompt.

#### Scenario: Default install

- **WHEN** a user runs the installer without shortcut-suppression options and the Desktop app is installed
- **THEN** the administrator shortcut is created on the Desktop and the run reports its name

### Requirement: Administrator shortcut skip and rerun safety

`-DryRun` and `-NoDesktopShortcut` SHALL skip the shortcut. A missing Desktop app SHALL be a warning rather than a failed installation. Shortcut creation MUST be idempotent and MUST NOT change the profile, its patch, or the app installation; the installer's existing setup-update behavior is unchanged.

#### Scenario: Intentional skip

- **WHEN** the installer runs with `-DryRun` or `-NoDesktopShortcut`
- **THEN** no shortcut is created and the run reports that the step was skipped

#### Scenario: Missing Desktop app

- **WHEN** the installer cannot resolve an installed Desktop app
- **THEN** it warns about the skipped shortcut, completes the profile installation, and does not fail

#### Scenario: Rerun

- **WHEN** the installer runs again with the same Desktop app
- **THEN** the shortcut is created or repaired without duplicating files, and the installer's normal setup update behavior is unchanged

#### Scenario: Repository validation

- **WHEN** the installer exercise or dogfood runs in the repository
- **THEN** it passes `-NoDesktopShortcut` and creates no shortcut on the runner or owner Desktop

### Requirement: Nuphus migration reconciliation

The setup MUST NOT read or rewrite the profile patch. The migration documentation SHALL state the required reconciliation for a profile that still targets the removed static Nuphus or Serena adapter row, or carries a static row of its own. A lazy call while a static adapter is active MUST fail with the lazy-mcp one-home error and start no process.

#### Scenario: Explicit static enable on upgrade

- **WHEN** an existing profile patch still sets `disabled: false` on the removed `dsh-setup-nuphus-mcp` row and the setup's lazy row configures `nuphus-mcp`
- **THEN** the composed profile carries only the lazy entry, the profile patch is not rewritten, and the documentation names the stale override to remove

#### Scenario: Prior opt-out on upgrade

- **WHEN** an existing profile patch disables the removed `dsh-setup-nuphus-mcp` row and the setup's lazy row configures `nuphus-mcp`
- **THEN** the composed profile still carries the lazy entry, and the documentation states that emptying the lazy `servers` list is required to keep Nuphus off

#### Scenario: Default profile has one path

- **WHEN** the profile patch carries no Nuphus or Serena override
- **THEN** only the lazy path is configured: the lazy row lists `nuphus-mcp` and `serena` and no static adapter row is mounted

### Requirement: Exact-pinned third-party runtime dependencies

A repository plugin package MAY declare an exact-pinned third-party runtime dependency. The setup manifest SHALL hoist it as a regular dependency, the profile installation SHALL fetch that exact version from the registry, and the repository MUST NOT vendor the package when it is self-contained. The dependency MUST be documented and MUST NOT duplicate a Harness-provided package.

#### Scenario: Fresh profile install

- **WHEN** the setup bundle is installed into a profile that does not yet contain the third-party package
- **THEN** the profile installation fetches the exact pinned version, the plugin row resolves, and no separate manual installation step is required

#### Scenario: No vendored copy

- **WHEN** the generated setup tree and manifest are inspected
- **THEN** the third-party package is absent from the vendored tree and present in the manifest at the exact pinned version

#### Scenario: Version drift

- **WHEN** repository validation finds a version range, a latest tag, or a version different from the recorded exact pin
- **THEN** validation fails

#### Scenario: Harness-provided package

- **WHEN** a configuration-only row mounts a package that the Harness installation provides
- **THEN** the setup does not declare that package as a dependency, exactly as the existing dependency-containment rule requires

### Requirement: Read-only reviewer preset

The setup patch SHALL include a `preset-goal-reviewer` declaration from the goal-continuity fragment. The declaration SHALL expose only read-only tools and no write-capable tool. The goal-continuity gate SHALL apply the reviewer-scoped allowlist through the reviewer child's own scope; inherited global mutation tools MUST be filtered. The preset SHALL NOT rely on the session sandbox. A profile MAY override it; the gate treats a missing or non-read-only preset as unavailable.

#### Scenario: Fresh installation

- **WHEN** the setup is installed into a profile with no preset override
- **THEN** the composed profile contains `preset-goal-reviewer`, the preset exposes only read-only tools, and the gate applies the reviewer allowlist to the child

#### Scenario: Inherited global tools

- **WHEN** `mcp_call`, `delegate`, `edit`, `write`, and `pwsh` are mounted globally in the profile
- **THEN** the gate's child-scope allowlist exposes none of them

#### Scenario: Mutation attempt is denied

- **WHEN** the reviewer running under the preset attempts a mutation route
- **THEN** the tool is unknown or denied

#### Scenario: Sandbox independence

- **WHEN** the parent session has an explicit `danger-full-access` override
- **THEN** the reviewer's effective tool surface is still the read-only allowlist, because the allowlist and not the sandbox is the enforcement

#### Scenario: Profile override

- **WHEN** the profile patch overrides or disables `preset-goal-reviewer`
- **THEN** the profile declaration wins and the gate uses it only while its effective tool surface is read-only, otherwise treats the review as unavailable

#### Scenario: Single setup bundle

- **WHEN** the setup bundle is installed without a separate preset bundle
- **THEN** the preset declaration is present and the composed profile selects it through the goal-continuity gate

### Requirement: Installer Hindsight phase

The one-command installer SHALL run the local Hindsight provisioning phase after the profile installation and verification, using the documented Hindsight options. It MUST NOT ask for the DeepSeek key or the export location before the profile phase has been installed and verified. The run summary SHALL report the phase as installed, skipped, or failed.

#### Scenario: Fresh machine with prerequisites

- **WHEN** a user runs the documented one-liner on a machine with `uv` and an available DeepSeek key
- **THEN** the profile phase installs and verifies first, the Hindsight phase then provisions the pinned runtime at `http://127.0.0.1:8888`, and the summary reports both phases

#### Scenario: Prompt order

- **WHEN** the Hindsight phase needs the DeepSeek key or the export directory and remote
- **THEN** the installer asks only after the profile installation and verification have reported success

#### Scenario: Dry run

- **WHEN** the installer runs with its dry-run option
- **THEN** it reports the planned Hindsight action and changes no Hindsight file, daemon, logon task, or export configuration

#### Scenario: Explicit opt-out

- **WHEN** the installer runs with `-NoHindsight`
- **THEN** it installs and verifies the profile and reports the Hindsight phase as intentionally skipped

### Requirement: Hindsight readiness skip

The installer SHALL skip the Hindsight phase only when the runtime matches the pinned configuration and answers healthy: the default profile and API version are current, a key resolves without prompting, the pinned tool and the coding-agent and TLS files exist, and `/health` reports a healthy connected database. A skipped phase MUST NOT write Hindsight state, prompt, verify the key, or run a retain/recall round-trip.

#### Scenario: Already configured

- **WHEN** a user reruns the documented one-liner on a machine whose Hindsight runtime is configured, pinned, and healthy
- **THEN** the installer updates the profile as usual, reports Hindsight as already configured, asks no Hindsight question, and makes no Hindsight change

#### Scenario: Optional components absent

- **WHEN** the logon task or the export configuration file is absent but every readiness fact matches
- **THEN** the phase is still skipped because those are user choices or optional components

#### Scenario: Stale or unhealthy runtime

- **WHEN** the profile records another pinned version, the installed tool version differs, or the daemon is not healthy with a connected database
- **THEN** the phase runs and updates or repairs the runtime

#### Scenario: Forced repair

- **WHEN** the installer runs with `-RepairHindsight`
- **THEN** the phase runs even when every readiness fact matches

### Requirement: Hindsight phase failure isolation

The profile installation SHALL remain the run's contract. When `uv`, an available key, or an interactive prompt is missing, the installer SHALL warn, skip the Hindsight phase, leave the profile installed, exit successfully, and name the next action. A failure after the Hindsight phase starts attempting SHALL exit non-zero, state that the profile phase succeeded, and MUST NOT roll back or re-verify the profile.

#### Scenario: Missing uv

- **WHEN** the Hindsight phase needs `uv` and the command is not available
- **THEN** the installer warns, skips the phase, exits successfully with the profile installed, and prints the documented `uv` install command

#### Scenario: Missing key without an interactive prompt

- **WHEN** no key source is available and the session is not interactive
- **THEN** the installer warns, skips the phase, exits successfully, and never writes a placeholder secret

#### Scenario: Provisioning failure after starting

- **WHEN** the phase fails after it starts attempting, for example on a rejected key, an invalid export location, or a foreign listener
- **THEN** the run exits non-zero, reports that the profile phase succeeded, restarts DeepSeek Harness, and leaves the profile in its installed state

### Requirement: Hindsight-only mode and entry point

The installer SHALL provide a Hindsight-only mode that runs the Hindsight phase without reading, writing, or restarting a DSH profile and without requiring the DSH CLI. The root `setup-hindsight.ps1` SHALL be a thin entry point that runs the installer's Hindsight-only mode, using a local sibling installer when present and the published installer otherwise, and MUST NOT duplicate provisioning logic.

#### Scenario: Restore path

- **WHEN** `restore-hindsight.ps1` invokes its sibling `setup-hindsight.ps1` with `-SkipVerify`
- **THEN** the installer's Hindsight-only mode runs, starts the daemon, and touches no DSH profile

#### Scenario: Documented legacy URL

- **WHEN** a user runs `irm .../setup-hindsight.ps1 | iex`
- **THEN** the entry point downloads the published installer and runs its Hindsight-only mode without duplicating the provisioning code

#### Scenario: Machine without a DSH profile

- **WHEN** the Hindsight-only mode runs on a machine with no DSH profile or CLI
- **THEN** it provisions the runtime and reports success without asking for a profile

#### Scenario: Option forwarding

- **WHEN** the entry point receives the documented Hindsight options
- **THEN** it forwards them unchanged to the Hindsight-only mode

### Requirement: Shipped reasoning effort default

The setup owner defaults SHALL set the default agent row's reasoning effort to `max`, so every installation starts with the main session at maximum effort. The profile patch SHALL continue to take precedence over the shipped default.

#### Scenario: Fresh profile default

- **WHEN** the setup is installed into a profile whose own patch does not set the default agent row
- **THEN** the composed profile's default agent row uses `reasoningEffort: max`

#### Scenario: Local override

- **WHEN** the profile patch sets a different reasoning effort on the default agent row
- **THEN** the profile value is effective and the setup layer is unchanged

### Requirement: Pinned third-party bundle installation

The one-command installer SHALL install every bundle declared in `dsh.json` under `installBundles.git`
from its pnpm spec and SHALL select it in `dsh.profile.bundles` before the setup bundle, so the setup
defaults retain precedence. Each declaration MUST be a git spec whose reference is a 40-hex commit,
and the standalone installer MUST carry the same specs; repository validation MUST reject a mismatch
between them and a spec that is not exactly `<source>:<path>#<40-hex commit>`. The selection name MUST
be the package name the profile recorded for that exact spec, which MAY differ from the repository
name and MAY be scoped, so a declaration cannot select a package that does not exist. A failed fetch
MUST warn and leave the rest of the installation complete, and a rerun MUST retry it. The bundle MUST
NOT be vendored into the repository, duplicated as a setup row, or published to the setup's market
index.

#### Scenario: Fresh installation

- **WHEN** the installer runs against a profile that does not have the declared bundle
- **THEN** it installs the package from the pinned spec, selects the package name the profile recorded
  ahead of the setup bundle, and the composed profile contains every row that package's patch declares

#### Scenario: Package name differs from the repository name

- **WHEN** the installed package's name is not the spec's repository name, or is scoped
- **THEN** the installer selects the recorded package name and the verification passes

#### Scenario: Failed fetch

- **WHEN** the pinned spec cannot be fetched
- **THEN** the installer warns, installs the shipped bundles and the setup bundle as usual, and the
  verification does not report the absent bundle as a problem

#### Scenario: Stale pin

- **WHEN** the profile has the bundle installed at a different spec than the declared one
- **THEN** the installer installs the declared spec again instead of skipping the bundle

#### Scenario: Divergent declaration

- **WHEN** `dsh.json` and `install.ps1` disagree about a spec, or a spec is not exactly
  `<source>:<path>#<40-hex commit>`
- **THEN** repository validation fails and names the offending spec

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
