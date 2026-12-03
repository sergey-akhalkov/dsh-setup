# Proposal

## Why

The project is being rebranded from `dsh-setup` to `dsh-studio`, but the old name is persisted
in four places with different blast radii: the public repository and market URLs, the package
scope, the composition row ids, and the prompt section ids. A piecemeal rename would leave a
mixed identity and force more than one breaking reinstall, so the rename ships as one planned
major release with an explicit migration.

## What Changes

- **BREAKING** The GitHub repository, its Pages market URL, the documented installer URL, and
  every install example move from `sergey-akhalkov/dsh-setup` to
  `sergey-akhalkov/dsh-studio`. The old URLs are allowed to return 404.
- **BREAKING** The package scope moves from `@dsh-setup/*` to `@dsh-studio/*` for all 24
  packages (27 plugin bundles plus the setup bundle); the setup bundle becomes
  `@dsh-studio/setup`.
- **BREAKING** Every composition row id moves from `dsh-setup-*` to `dsh-studio-*`; the four
  guidance prompt sections move from `dsh-setup:*` to `dsh-studio:*`.
- Server-derived identifiers that embed the package name (skill providers, HTTP routes, client
  slot ids, command definition ids) follow the package rename.
- The installer detects a profile that still depends on or selects `@dsh-setup/setup` or a
  standalone `@dsh-setup/plugin-*` bundle, refuses before writing, and names the
  removal-and-rerun action. Legacy detection takes precedence whenever any legacy bundle remains,
  even in a profile that already selects `@dsh-studio/setup`; a refusal installs or removes
  nothing. It never installs the new setup beside a legacy bundle and never rewrites the profile
  patch. The refusal is the one-time cross-scope migration: once a profile selects
  `@dsh-studio/setup` and no legacy bundle remains, a rerun is the normal same-scope update. Before
  any target-profile write the installer resolves the source and verifies the `packages/setup`
  manifest at the resolved commit and subdirectory, refusing a legacy or version-mismatched
  manifest; an explicit `-SetupSpec` is verified as a directory, a Git commit, or a packed archive
  whose verified bytes are retained as one immutable file per content digest under the profile and
  installed from that retained copy. Only the verified form is installed.
- `pnpm dogfood` refuses a copied Desktop profile that still selects the legacy identity, names the
  legacy bundles, and points to the copy-only migration rehearsal instead of migrating the copy; it
  copies the retained archives the copied manifest references before composing, and a migrated
  profile's inert `dsh-setup-delegation-rules` entry is accepted as retired while a missing active
  row still fails.
- The migration substitutes only row ids and packages that have a current `@dsh-studio`
  counterpart: owners also replace the four copied observability `mounted.section` values, move a
  removed delegation-rules intent to the workflows reviewers and definitions, and keep the retired
  adapter row ids as documented no-ops controlled by the lazy-server list.
- The development command recognizes the retired standalone `@dsh-setup/plugin-delegation-rules`
  package as managed and stops before starting the host when the effective development profile
  carries a stale first-party row target that has a current counterpart, instead of silently
  dropping an owner's disabled row or mounting the retired review runtime; retired ids stay no-ops.
- The first release under the new identity is `2.0.0`, tagged `v2.0.0`, after the repository
  rename and the new Pages check; its GitHub Release body carries the generated notes plus the
  tracked `docs/release-notes/v2.0.0.md` migration note, and later releases keep the normal
  `v<version>` tag rule.
- Historical artifacts keep their old spelling: archived changes, historical status notes,
  review records, links to preserved archive directories, and the retired adapter row ids that
  old profile patches target.
- Persisted state keeps the legacy spelling where renaming it would lose data: the
  question-timeout settings file stays `.dsh-setup-question-timeout.json`, and the readers of
  existing GitHub comments accept the legacy `<!-- dsh-setup:change=… -->` and
  `<!-- dsh-setup:closed-by=… -->` markers alongside the new spelling.
- The checkout directory and the local runtime keep `~/.dsh-setup/workflows-host.key`, so existing
  workflow approvals, runs, and receipts stay verifiable; the installer backup directory is renamed.

## Capabilities

### New Capabilities

None. This change renames identity only and introduces no new behavior beyond the migration
guard.

### Modified Capabilities

- `portable-setup`: adds the project identity and row-namespace requirement, the resolved setup
  source requirement with manifest verification at the resolved commit, the explicit-spec
  verification for directories, Git specs, and packed archives, and the legacy installation
  migration requirement for the setup bundle and standalone legacy plugins; gives legacy detection
  precedence in a mixed profile; amends the update requirement to distinguish the cross-scope
  migration from same-scope updates; documents counterpart-bound retargeting, the four
  observability section replacements, and the retired ids; adds the dogfood legacy-copy refusal,
  retained-archive copying, and the orphaned delegation-row allowance to the owner-profile
  verification requirement; and renames the lazy MCP row in the defaults requirement.
- `setup-settings`: the section requirement and the scope-isolation requirement match rows by the
  `dsh-studio-` prefix while the page keeps its `DSH setup` label.
- `dependencies-dashboard`: the registered-route scenario names the renamed
  `/api/plugins/dsh-studio-dependencies/list` route.
- `plugin-market`: the update-visibility requirement covers only the new package identity, the
  Discover route documentation, its shared screenshot, and both alt texts move to the new market,
  and the first Release body carries the tracked migration note beside the generated notes.
- `dev-loop`: the development command treats the retired delegation plugin as managed and refuses a
  stale first-party row target that has a current counterpart before starting the host, while
  keeping the existing reconciliation and mirror behavior.
- `refactoring`: the portability requirement no longer assumes `dsh-setup` paths.
- `exploratory-testing`: the portability requirement no longer assumes `dsh-setup` paths.
- `codex-subagent`: the setup delivery scenario names the renamed row id.
- `hindsight-memory`: the opt-out and export requirements name the renamed row id.
- `lazy-mcp`: the shipped lazy MCP requirement names the renamed row id.
- `observability`: the guidance readiness scenario names the renamed prompt section.
- `openspec-apply-picker`: the bundle integration requirement names the renamed package.
- `openspec-panel`: the bundle integration requirement names the renamed package.
- `session-guidance`: the independent-packs and RTK-boundary requirements name the renamed
  package scope, and the configurable question wait requirement preserves the watched settings
  filename across the identity change.
- `workflow-observability`: the read-only surface requirement names the renamed row id.
- `workflows`: the installed-definitions requirement names the renamed OpenSpec package.

## Impact

- 28 package manifests (27 plugin bundles plus the setup bundle), 27 composition fragments,
  `packages/setup/defaults.yml`, and the generator constants in `scripts/lib`.
- `install.ps1` defaults, examples, setup marker, installed-package path, a new legacy setup and
  legacy plugin detection guard with precedence in a mixed profile, source verification of the
  manifest at the resolved commit/subdirectory and of explicit directory, Git, or packed-archive
  sources, and a durable content-addressed cache for a verified packed archive;
  `setup-hindsight.ps1` URLs; `scripts/dogfood.ts` legacy-copy refusal and retired delegation-row
  allowance; `.github/workflows/release.yml` and the tracked `docs/release-notes/v2.0.0.md`
  migration note for the first Release body.
- `dsh.json` repository; README and the install, release, contributing, plugin, setup-composition,
  autonomy, worktrees detail, session-safety, Hindsight, Serena, Ponytail, RTK, principles,
  verification-gate, answer-page, Rust, and OpenSpec documentation; the Discover screenshot
  `docs/images/discover-market.png` and its alt text in README and the install guide; the
  issue-triage marker documentation.
- Repository tests and validators for generation, fragments, market, installer identity and
  migration (including a mixed profile, a mislabeled index entry, a mismatched fallback tag, an
  explicit legacy spec on an already-migrated profile, packed-archive overrides with a fresh
  fixture store, and two same-version builds), composition, dogfood legacy refusal, retained-archive
  copying and the orphaned delegation entry, dev-loop reconciliation, retired-package mirroring and
  stale row targets, GitHub comment markers, question-timeout settings, plugin wiring, the release
  workflow's v2.0.0 note path, and the shared screenshot.
- Installed profiles: one reinstall after removing the legacy setup or standalone legacy plugin
  bundles; stale overrides are retargeted only where a current counterpart exists, copied
  observability maps also replace the four `mounted.section` values, and the retired adapter and
  delegation-rules ids keep their old spelling; the question-timeout settings file and existing
  GitHub comment markers stay valid.
- Machine-local state: the checkout directory and the workflow host-key path are kept, so the
  Hindsight bank id and existing workflow runs, approvals, and receipts stay valid; the
  question-timeout settings file keeps its name, and legacy GitHub comment markers stay
  recognized.
