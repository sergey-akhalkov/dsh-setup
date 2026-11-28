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
  form generated from the Host's projected form schema, shows the value and whether the row has a
  user override, and offers whole-row reset.
- Convert the user-facing fields of three plugins to volatile configuration so an edit applies in the
  running plugin without a page reload or an app restart: worktree cleanup thresholds, goal-continuity
  checkpoint thresholds, and workflow review retry limits. Each converted field gets a test proving
  the next operation observes the new value.
- Reset a row by clearing its whole user section through the revision-guarded settings write, which
  restores inheritance; there is no per-field reset, because the profile layer stores whole row
  configs and a single-field unset writes the inherited value back instead of removing the override.
- Add deterministic export and import of the setup's visible user overrides as one JSON file
  (`{ "version": 1, "settings": { "<row id>": { ... } } }`). The file contains only what the settings
  surface exposes for `dsh-setup-*` rows: volatile fields, sorted, without secrets, timestamps, or
  unevaluated expressions. Import applies the rows present in the file, validates each against the
  form schema, writes only non-secret leaf paths, and reports `applied`, `unchanged`, `missing`, and
  `rejected`.
- Keep configuration whose live change cannot be honored out of the forms, and name it on the page:
  the question-timeout preset switch and timeout (derived into preset rows at apply), Hindsight
  server address and export timers (a timer is created at apply), goal-continuity checkpoint
  enable/automation switches and watchdog timers (registration and timer creation happen at apply),
  the workflow checkpoint mirror and verify commands and reviewers, the worktree sweep time, the MCP
  server fleet, and observability rows.
- No new Host service and no new third-party dependency: the page uses the shipped settings stack; the
  three converted packages add the already-vendored `@deepseek-ai/schemastery` workspace dependency
  they need for volatile fields.

## Capabilities

### New Capabilities

- `setup-settings`: the in-app settings surface for setup-owned plugin rows — discovery of editable
  rows, schema-driven live editing with whole-row reset, and portable export/import of the visible
  override layer.

### Modified Capabilities

None. `portable-setup` keeps its installation, generation, and precedence requirements unchanged:
the page writes only the profile layer that already wins, and this change adds one row and one
package to the shipped composition without altering how the setup is installed or composed.

## Impact

- **New package**: `packages/plugin-settings` (`@dsh-setup/plugin-settings`), a bundle that inserts
  row `dsh-setup-settings` and mounts its client page; vendored through `pnpm gen`.
- **Changed packages**: `plugin-worktrees` (3 fields), `plugin-goal-continuity` (10 fields), and
  `plugin-workflows` (4 fields) become volatile where consumers read them per decision; each adds the
  `@deepseek-ai/schemastery` dependency where it is missing, and their consumers move to `.get()`.
- **Setup composition**: one new fragment row and one new dependency in the setup bundle; the
  lockfile is regenerated in the serial integration step.
- **Docs**: the setup, plugins, and composition pages gain the section, the export file, and the
  file-only list.
- **No breaking change**: existing `defaults.yml` values remain the defaults; profiles without the
  settings stack never show the section; excluded rows keep working exactly as before.
