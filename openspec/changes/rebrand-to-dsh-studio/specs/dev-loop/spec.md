# Spec Delta

## ADDED Requirements

### Requirement: Legacy row targets refused in the development profile

The development command SHALL inspect the effective development patch before it writes the patch
or starts the host: its own `cordis.patch.yml`, otherwise the Desktop patch it would seed from. A
`dsh-setup-*` row id with a current `dsh-studio-*` counterpart MUST stop the command before the
host or watcher starts, naming each stale id and its retarget. The command MUST NOT rewrite the
Desktop patch or remove user entries; a retired id with no counterpart stays a no-op.

#### Scenario: Empty profile seeded from a legacy Desktop

- **WHEN** the development profile's patch is empty and the Desktop patch it would be seeded from contains a `dsh-setup-hindsight` entry that disables Hindsight
- **THEN** the command stops before writing the patch or starting the host, names the stale id and the `dsh-studio-hindsight` retarget, and leaves the Desktop files unchanged

#### Scenario: Reused profile with a stale opt-out

- **WHEN** a reused development profile's own patch carries a first-party `dsh-setup-*` row id with a current counterpart, including a disabled Hindsight entry
- **THEN** the command stops with the same retarget instruction and preserves the profile's other user entries

#### Scenario: Retired id does not block

- **WHEN** the effective patch carries only a retired id such as `dsh-setup-nuphus-mcp`, which has no current counterpart
- **THEN** the command proceeds, because that entry is a documented no-op

#### Scenario: Clean profile unchanged

- **WHEN** the effective patch carries no stale first-party row id
- **THEN** the command keeps the existing reconcile, mirror, and page-written-settings behavior

### Requirement: Retired first-party packages are managed

The development command SHALL treat the retired standalone `@dsh-setup/plugin-delegation-rules`
package as managed: reconciling a reused development profile removes its dependency and selection,
and the read-only Desktop mirror omits it. Unrelated user bundles and dependencies MUST be
preserved, and the retired plugin's review runtime MUST NOT be mounted.

#### Scenario: Reused dev profile with the retired plugin

- **WHEN** a reused development profile selects or depends on `@dsh-setup/plugin-delegation-rules`
- **THEN** the command removes it, keeps the unrelated user bundles, and links the requested development selection

#### Scenario: Legacy Desktop with the retired plugin

- **WHEN** the Desktop mirror contains `@dsh-setup/plugin-delegation-rules` and unrelated user bundles
- **THEN** the mirrored selection omits the retired plugin and keeps the unrelated bundles
