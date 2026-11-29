# Proposal

## Why

The setup depends on fourteen third-party upstreams, pinned across ten documents: three provenance locks
(`openspec.lock.json`, `ponytail.lock.json`, `answer-page.lock.json`), `dsh.json` (the engine runtime and
range, the `huashu-design` commit), `package.json` (Node, pnpm), `packages/setup/defaults.yml` (the
Serena pin and the unpinned Nuphus command), `packages/plugin-codex-subagent/package.json` and its
`NOTICE` (the Codex CLI pin and the `subagent-codex` fork it is taken from), `install.ps1` (the Hindsight
tool version), and the prerequisite lists in `docs/install.md`. Nothing in the app answers "is anything
upstream newer", and knowing the answer today means knowing which of four registries to ask and which
document owns each value. Two of those upstreams appear in no list at all: the forked subagent provider
and the installer-owned Hindsight tool. That is how a hand list drifts, and it is why the inventory has
to be validated against the documents rather than trusted.

The gap is not only visibility. Checked on 2026-11-28, five release rows are behind upstream and three
of them are major jumps (OpenSpec 1.15.0 to 2.2.0, the OpenSpec CLI installed beside it, and
`serena-agent` 1.7.0 to 2.1.0). A naive "update everything" would break the skill set and the Serena
lazy entry on its first click. The OpenSpec assets and the CLI it documents are one upstream with two
records, and no check proves they agree. A dashboard is only worth building if its primary action cannot
do that.

The Harness already owns a settings seat a bundle can extend, and the sibling change
`add-setup-settings-page` uses it for configuration values. This change uses the same seat for a
different question, installation dependencies, and shares no data with it.

## What Changes

- Add the bundle package `@dsh-setup/plugin-dependencies` whose client page registers a `Dependencies`
  section in Settings (order 17, between `plugins` and `agent-presets`). The section's navigation label
  carries the count of rows with an admissible update, or says that no check has run. It is
  root-scoped: it needs no session and no workspace.
- Ship one authoritative machine-readable inventory, `packages/plugin-dependencies/dependencies.yml`,
  with one row per upstream, and give every row one of five shapes so its comparison is defined: a
  semver `release` with an optional compatibility range, a `commit` compared with the newest release
  tag, a `fork` compared with its upstream package version, a supported `range` compared with the
  running version, or a `presence` row for a command carrying no pin. Each row records the document that
  owns its value, the upstream source, the update class (`script`, `edit`, or `machine`), the exact
  command or edit, the follow-up steps, and a one-line risk note.
- Derive the inventory's completeness instead of claiming it. Validation requires a row for every
  provenance-lock upstream, every `installBundles.git` specification, every setup pin, every engines
  entry, every NOTICE fork, every installer-owned tool and daemon API pin, and every production
  dependency of a shipped package, and it fails when a documented OpenSpec CLI command drifts, when an
  installer-owned or package-owned pin disagrees (including a lone `$ApiVersion` change), or when a
  fork's NOTICE and its row disagree. Documented prerequisites are
  covered by an inventory-owned list: every entry needs a row, and every such row must name a document
  that still contains its command. Build-time dependencies and host shell requirements are excluded on
  purpose and named beside the inventory with their reason.
- Add one read-only Host route that resolves the newest value per row from its declared source (npm
  registry, PyPI, GitHub releases and release-tag commits, nodejs.org), inside a fixed request budget,
  once per application run and on request, keeping the last successful snapshot in memory. A source that
  fails makes its row `could not check`, never current.
- Render the page as decision-grouped rows with per-row state — `current`, `update`, `needs a decision`,
  `unpinned`, `not installed`, `could not check` — where the state describes the pinned value against
  upstream, the row states the installed or running value, the checked latest upstream value, and the
  plan target separately, machine presence is a separate fact for the versioned rows, and a presence row
  reports its own lookup result. Precedence is fixed: an admissible update outranks a
  decision notice, and any newer release outside the declared range is stated in the row's detail. A row
  expands to its owning document, refresh command, follow-up steps, release link, and risk. Selection is
  by checkbox and defaults to every selectable row reporting an update: release, commit, and fork rows
  qualify, while range and presence rows and every decision, unknown, unpinned, or not-installed row are
  never selected.
- Make the page's one primary action build an ordered update plan from the selected rows, grouped into
  repository work and machine work, carrying each row's documented follow-ups including the matching
  inventory pin edit before regeneration, show it in a confirmation dialog that states what will and
  will not happen, and write it as a single composer draft into the live session — adding to text the composer
  already holds instead of replacing it, and disabled with a stated reason when no session is live. The
  page itself never installs a package, never writes a pin, and never marks a row current: the change
  and the updates happen in the agent turn the user sends, under the existing change, review, and
  release flow.
- Report the pins of the installed bundle. A bundled row turns current only after a release carrying the
  new pin is installed and no newer admissible value exists; a runtime row is evaluated from the running
  runtime instead, so it needs no release. The page says so instead of optimistically clearing a row.
- Keep installation and normal runtime offline. The page renders from the bundled inventory with no
  network access, and its only requests come from its own check: at most one per application run,
  started by its client registration, or when the user asks.

## Capabilities

### New Capabilities

- `dependencies-dashboard`: the in-app view of the setup's third-party dependencies — a validated
  inventory whose shaped rows define their own comparisons, an update check that separates admissible
  updates from decisions and from unknown results, a grouped page with checkbox selection, and one
  confirmation step that hands an ordered update plan to the current session without discarding its
  content.

### Modified Capabilities

None. `packaged-skills` keeps its offline rule: this package ships no vendored prompt content, installs
and renders without network access, and requests upstream metadata only from its own check — one per
application run or on request — never at installation, session start, or prompt assembly.
`openspec-skills` keeps its requirement that the CLI is a documented prerequisite and is never
installed; the dashboard reports and copies a command, it never runs one.

## Impact

- **New package**: `packages/plugin-dependencies` (`@dsh-setup/plugin-dependencies`) with a Host module
  (one read-only Fetch route, its probes, and the source resolvers), a Client module (one
  `settings.section` registration and the page), an `icon.svg`, an `en` locale, and `dependencies.yml`.
- **Newly covered upstreams**: the `subagent-codex` fork, the two Hindsight pins (the npm package and the
  installer-owned `hindsight-embed` tool), the plugins' own production dependencies (`fflate`, the MCP
  client, `yaml`, `schemastery`), and the documented feature prerequisites (Python, Playwright, `ffmpeg`)
  become rows that no single document listed together before; `@openai/codex` gains a row beside them.
- **Setup composition**: one new fragment row `dsh-setup-dependencies`; the setup bundle and its
  vendored tree are regenerated with `pnpm gen`. The market index is produced by the release workflow
  and is not generated by this change.
- **New script**: `scripts/validate-dependencies.ts`, wired into `pnpm validate:repo`, with offline tests
  for agreement, a pin disagreement, a missing derived row, fork drift, and documented-command drift.
- **Docs**: `docs/plugins.md` gains the page section; `docs/install.md` replaces its repeat of the
  dependency list with a pointer to the inventory while keeping every per-tool prerequisite instruction
  and naming the installer as owner of the Hindsight tool pin; `docs/contributing.md` gains the
  per-shape refresh recipe and the range-review rule.
- **No new runtime dependency**: the package carries a small comparator for the one range shape it
  declares (`>=a <b`, design D6) with node-semver's prerelease rule, checked in tests against the
  repository's existing `semver` devDependency, including the prerelease boundaries; the checks use the
  platform `fetch` with an injected seam for tests.
- **No breaking change**: no vendored content, installer behavior, `enginesDsh` range, shipped bundle
  list, or existing setting changes; profiles without the row never see the section.
