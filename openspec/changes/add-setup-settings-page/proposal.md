# Proposal

## Why

The setup owns about thirty plugin rows with real configuration, but no single place answers "what
can I configure, what is it now, and what is the default". Values are split between the shipped
baseline (`packages/setup/defaults.yml`), the profile patch (`cordis.patch.yml`), and plugin code;
changing one means finding the right YAML layer and restarting the app. There is also no git-friendly
artifact for a personal set of preferences: the profile patch mixes overrides with install rows,
comments, and expressions.

The Harness already solves discovery and live apply for built-in plugins on its Settings page through
the settings seam and volatile configuration fields. The setup's own rows are absent from it.

## What Changes

- Add the bundle package `@dsh-setup/plugin-settings` whose client page registers a `DSH setup`
  section in Settings. The page lists every setup-owned row that exposes editable settings, renders a
  form generated from the Host's projected form schema, shows the current value and whether the field
  carries an explicit value in the profile, and offers a value reset.
- Convert the user-facing fields of three plugins to volatile configuration so an edit applies in the
  running plugin without a page reload or an app restart: worktree cleanup thresholds, two
  goal-continuity checkpoint limits, and workflow review retry limits. Each converted field gets a
  test proving the next operation observes the new value, including the final deletion decision.
- Reset restores the visible fields the Host reports as non-secret to their inherited values in one
  revision-guarded write and never touches a path the Host reports as secret. It does not claim to
  remove the row from the profile: the profile
  layer stores whole row configs, and the Host may drop explicit values recorded equal to the
  default, so the page describes the result as a value reset.
- Add deterministic export and import of the setup's visible user values as one JSON file
  (`{ "version": 1, "settings": { "<row id>": { ... } } }`). The file contains only portable plain
  values the settings surface exposes for `dsh-setup-*` rows: sorted, no secret slot the Host
  reports (see the accepted Host exceptions below), no unevaluated expressions, no timestamps, no
  arrays or other shapes the page cannot reproduce. Import **applies values only**: it never removes
  or unsets anything, so re-importing an export is a no-op and an omitted field keeps its current
  effective value except where the accepted Host exception below records that the Host's volatile
  rebuild drops an unnamed sibling. Import preserves effective values, not stored override records:
  when a write makes a row equal to its inherited config, the Host drops that row's explicit
  defaults, and their effective values are unchanged anyway. Each row is validated strictly against
  its form schema, written as one revision-guarded operation, and reported as applied, unchanged,
  missing, rejected, or unconfirmed. Before reporting a row unchanged, import re-reads its named
  values from the current snapshot and reports a conflict when another writer changed them while an
  earlier row's write was pending.
- **Accepted Host exceptions (owner decision 2026-11-29, issue #29)**: on DSH 0.2.2-rc.5 the Host
  settings projection drops an ancestor `role: secret` when it rebuilds a non-volatile parent around
  volatile children, so a child under a secret-declared parent can be displayed, exported, imported,
  or named by a reset as a non-secret field; and `SettingsForms.write` rebuilds every volatile object
  from the projected fields, so a write can drop an unnamed sibling property of a volatile object.
  The page keeps every secret role the Host preserves, refuses nothing it cannot preserve, and adds
  no client workaround it cannot enforce. Both exceptions are tracked in
  https://github.com/sergey-akhalkov/dsh-setup/issues/29 and are removed when a supported Host
  preserves ancestor secret roles and untouched sibling properties respectively.
- Keep configuration whose live change cannot be honored out of the forms, and name it on the page:
  the question-timeout preset switch and timeout (derived into preset rows at apply), Hindsight
  server address and export timers (a timer is created at apply), goal-continuity checkpoint
  enable/automation/periodic switches, mirrored checkpoint thresholds, and watchdog timers (all
  registration-bound or mirrored), the workflow checkpoint mirror, verify commands and reviewers, the
  worktree sweep time, the MCP server fleet, and observability rows.
- No new Host service and no new third-party dependency: the page uses the shipped settings stack; the
  three converted packages add the already-vendored `@deepseek-ai/schemastery` workspace dependency
  they need for volatile fields.

## Capabilities

### New Capabilities

- `setup-settings`: the in-app settings surface for setup-owned plugin rows — discovery of editable
  rows, schema-driven live editing with a value reset, and portable export/import of the visible
  values.

### Modified Capabilities

None. `portable-setup` keeps its installation, generation, and precedence requirements unchanged:
the page writes only the profile layer that already wins, and this change adds one row and one
package to the shipped composition without altering how the setup is installed or composed.

## Impact

- **New package**: `packages/plugin-settings` (`@dsh-setup/plugin-settings`), a bundle that inserts
  row `dsh-setup-settings` and mounts its client page; vendored through `pnpm gen`.
- **Changed packages**: `plugin-worktrees` (3 fields), `plugin-goal-continuity` (4 fields), and
  `plugin-workflows` (4 fields) become volatile where consumers read them per decision; each adds the
  `@deepseek-ai/schemastery` dependency where it is missing, and their consumers move to `.get()`.
- **Setup composition**: one new fragment row and one new dependency in the setup bundle; the
  lockfile is regenerated in the serial integration step.
- **Docs**: the setup, plugins, and composition pages gain the section, the value-reset semantics,
  the export file, and the file-only list.
- **No breaking change**: existing `defaults.yml` values remain the defaults; profiles without the
  settings stack never show the section; excluded rows keep working exactly as before; import never
  removes a value, so a partial document cannot erase configuration.
