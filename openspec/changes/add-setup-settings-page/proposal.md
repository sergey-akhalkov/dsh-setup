# Proposal

## Why

The setup owns about thirty plugin rows with real configuration, but no single place answers "what
can I configure, what is it now, and what is the default". Values are split between the shipped
baseline (`packages/setup/defaults.yml`), the profile patch (`cordis.patch.yml`), and plugin code;
changing one means finding the right YAML layer and restarting the app. There is also no git-friendly
artifact for a personal set of preferences: the profile patch mixes overrides with install rows,
comments, and expressions.

The Harness already solves the discovery and live-apply half for built-in plugins on its Settings
page (Settings -> Plugins -> Subagent and friends), through the settings seam and volatile
configuration fields. The setup's own rows are absent from that surface.

## What Changes

- Add the bundle package `@dsh-setup/plugin-settings` whose client page registers a `DSH setup`
  section in Settings. The page lists every setup-owned row that exposes editable settings, renders
  a form generated from that row's schema, shows the shipped default and whether the user overrode
  the value, and resets a field to the default.
- Convert the user-facing fields of five plugins to volatile configuration so an edit applies in the
  running plugin without a page reload or an app restart; each converted field gets a test proving
  the next operation observes the new value.
- Add deterministic export and import of the setup's user settings as one JSON file
  (`{ "version": 1, "settings": { "<row id>": { ... } } }`), containing only `dsh-setup-*` user
  overrides, sorted, with no secrets and no timestamps, so a git repository can track it. Import
  validates the whole file, writes per row through the revision-guarded settings write, and reports
  `applied`, `unchanged`, `missing`, and `rejected` rows.
- Keep structural configuration file-only and state that limit on the page: MCP server fleet,
  observability rows, workflow verify commands and reviewers, Hindsight server address and
  autostart, the question-timeout preset sync switch, and the worktree sweep time.
- No new Host service, no new dependency, no change to the persistence layer: the profile patch
  stays the live store and `defaults.yml` stays the shipped baseline.

## Capabilities

### New Capabilities

- `setup-settings`: the in-app settings surface for setup-owned plugin rows — discovery of editable
  rows, schema-driven live editing with reset to the shipped default, and portable export/import of
  the user's override layer.

### Modified Capabilities

None. `portable-setup` keeps its installation, generation, and precedence requirements unchanged:
the new page writes only the profile layer that already wins, and this change adds one row and one
package to the shipped composition without altering how the setup is installed or composed.

## Impact

- **New package**: `packages/plugin-settings` (`@dsh-setup/plugin-settings`), a bundle that inserts
  row `dsh-setup-settings` and mounts its client page; vendored through `pnpm gen`.
- **Changed packages**: `plugin-question-timeout`, `plugin-worktrees`, `plugin-hindsight`,
  `plugin-goal-continuity`, `plugin-workflows` — listed fields become volatile and their consumers
  read the references through `.get()`; tests cover live application.
- **Setup composition**: one new fragment row and one new dependency in the setup bundle.
- **Docs**: the plugins and setup-composition pages gain the settings section and the export file.
- **No breaking change**: existing `defaults.yml` values remain the defaults; profiles without the
  settings stack simply never show the section.
