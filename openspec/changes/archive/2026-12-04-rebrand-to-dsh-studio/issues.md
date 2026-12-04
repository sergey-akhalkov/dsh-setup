# Issues and deferred work

Spec-review P1 findings to fold into the plan before implementation completes (2026-12-03, review PASS at digest 9dfc86b9):
- Add `setup-settings` and `dependencies-dashboard` delta specs: `setup-settings` still requires the old row prefix and `dependencies-dashboard` the old `/api/plugins/dsh-setup-dependencies/list` route, so a sync would leave both contracts incompatible with the implementation.
- Task 6.5 must reference the authoritative D10 keep-list (including the Telegram state file, goal-continuity authority paths, and the Settings CSS/DOM identifiers in source, tests, generated `lib/client.js`, and the vendored copy) instead of listing its own exceptions.
- The migration guide must include retargeting row keys inside a saved Settings export (`dsh-setup-settings.json`), because an export stores full row ids and an unmatched id imports nothing.
- The mixed-profile removal instructions must also identify already-selected `@dsh-studio/plugin-*` standalone bundles that must be removed before installing the full setup (never both).
- The installer tarball coverage must exercise one served archive URL and one registry metadata response, asserting the retained digest matches the served bytes.
- Rollback must document how to fetch the pinned legacy commit from the renamed repository (or preserve a local source) because the old Git URL may not resolve, and rehearse rollback on the throwaway copy.
- The design needs a short Risk posture section for the new installer inputs (trusted sources, staging/target boundaries, data-loss definition, accepted P1 budget).

Spec-review P1 follow-ups (second round, 2026-12-03, review PASS at digest 1174152b):
- Task 6.7/7.2 must keep the migration rehearsal and the Hindsight check away from the owner installation: use the dogfood installer flags `-NoHindsight` and `-NoDesktopShortcut`, and the isolated home plus controlled prerequisites from `scripts/validate-installer.ts`, because `Set-HindsightPaths` still defaults to `~/.hindsight` and a repair write would touch owner files while the throwaway profile hashes pass.
- `scripts/validate-installer.ts` `runGitCase` sets `STUB_INSTALLED_VERSION` to `0.0.0-stub` while passing a real checkout; with D6 version verification those success fixtures will fail. Read the version from the passed setup manifest and reserve the stale stub for the explicit mismatch case.
- Task 6.6 must not promise an HTTP 404 for the old installer URL: D9 allows the raw URL to redirect. State that the old identity is retired and may redirect or return 404, give the canonical new command, and describe the legacy-profile refusal path.

Decision (2026-12-03): the Settings UI label stays "DSH setup" in this change. The proposal, design and tasks never name it, and renaming it would also require a MODIFIED `Page anatomy and visible states` requirement; file a follow-up if the owner wants "DSH Studio".

## Task 6.5 post-sync identity scan (2026-12-04)

Tree: branch `lane-rebrand-scan1` at `9124eeb` (post-sync main). One command produced both the
baseline classification and the probe check:

```sh
git grep -n -I --untracked --no-exclude-standard -e 'dsh-setup' -- . \
  ':(exclude).dsh' ':(exclude)node_modules' ':(exclude,glob)packages/*/node_modules' \
  'packages/setup/node_modules' ':(exclude)market' ':(exclude)coverage' ':(exclude).vitest' \
  ':(exclude).serena' ':(exclude).huashu-design'
```

`@dsh-setup` matches are a subset of the `dsh-setup` pattern, so one pass covers both spellings; a
case-insensitive rerun matched the same 308 files. The scan reads every tracked file plus untracked
files, including `.tmp`, so the negative probe below is visible. `.dsh/` workspace state, installed
dependency trees, and local build outputs are excluded; the tracked
`packages/setup/node_modules` vendored tree is re-included after the dependency exclusion.

Result: **1337 matching lines in 308 files — 1312 covered by D10, 25 uncovered.** File counts per
bucket overlap where one file mixes covered and uncovered lines; 308 distinct files were matched.

| D10 exception                                                                                         | Lines | Files |
| ----------------------------------------------------------------------------------------------------- | ----: | ----: |
| Archived changes (`openspec/changes/archive/**`)                                                      |   405 |   220 |
| Historical status notes (`docs/openspec-status.md`)                                                   |    29 |     1 |
| Review records                                                                                        |     0 |     0 |
| Recorded acceptance evidence (`docs/issue-triage-acceptance.md`, `docs/refactoring-method-acceptance.md`) | 8 | 2 |
| This change's own artifacts (`openspec/changes/rebrand-to-dsh-studio/**`)                             |   100 |     8 |
| Retired-row fixtures and the removed `dsh-setup-delegation-rules` id                                  |    58 |     7 |
| Preserved host-key path `~/.dsh-setup/workflows-host.key`                                             |     4 |     4 |
| Question-timeout settings filename `.dsh-setup-question-timeout.json`                                 |     6 |     5 |
| Other preserved persisted paths/keys                                                                  |    54 |    35 |
| Settings CSS/DOM prefix `dsh-setup-*`                                                                 |   512 |     4 |
| Legacy GitHub comment markers and their fixtures                                                      |     9 |     8 |
| Dev-loop legacy first-party names and fixtures                                                        |    58 |     2 |
| Installer legacy-detection, migration, and source-verification literals                               |    28 |     2 |
| Synced requirements named by D10                                                                      |    37 |     6 |
| Preserved archive links (`AGENTS.md`, `docs/contributing.md`)                                         |     2 |     2 |
| Time-bound Discover image and alt text (until task 6.11)                                              |     2 |     2 |
| Third-party vendored packages                                                                         |     0 |     0 |
| **Uncovered**                                                                                         |**25** |**11** |

Bucket notes:

- Archived changes hold 220 files, mostly per-change `design.md`, `proposal.md`, `tasks.md`, delta
  specs, and acceptance records; all are historical.
- Review records: no `reviews/*.json` under `openspec/changes` currently contains the old spelling.
- The 58 retired-row lines are the enumerated old-profile fixtures in `scripts/lib/dogfood.ts`,
  `scripts/test/dogfood.test.ts`, `scripts/validate-composition.ts`,
  `scripts/test/adapter-guidance.test.ts`, plus the migration/no-op instructions in `docs/install.md`,
  `docs/lazy-mcp.md`, and `docs/workflows.md`.
- The 512 Settings CSS/DOM lines are `page.tsx` (165), its test (21), generated `lib/client.js`
  (163), and the vendored `lib/client.js` (163); the generated and vendored copies are covered with
  their source per the keep-list follow-up recorded above. The functional `SETUP_PREFIX` is
  `dsh-studio-` and is not in this bucket.
- Other preserved persisted paths/keys: `.dsh-setup-telegram.json`,
  `~/.dsh-setup/worktree-reports/`, the goal-continuity session-roots and review-key paths,
  `dsh-setup-notifications`, `dsh-setup-workflows-reviews-dismissed`, the OpenSpec `root-segment`
  key, and `dsh-setup-settings.json`, across source, tests, docs, generated, and vendored copies.
- The 28 installer lines are `install.ps1` (3) and `scripts/validate-installer.ts` (25). The four
  `dsh-setup:` section names and the tracked `docs/release-notes/v2.0.0.md` note had no matches: see
  the residual limitations below.
- The 37 synced-requirement lines were checked against their nearest `### Requirement:` heading and
  all fall in a requirement D10 names: `portable-setup` 25 (`Project identity and row namespace`,
  `Legacy setup migration`, `Legacy detection precedence`, `Counterpart-bound retargeting`,
  `Retired identity ids`, `Update by rerunning the installer`, `Non-destructive owner-profile
  verification`, `Nuphus migration reconciliation`), `dev-loop` 7 (`Legacy row targets refused in the
  development profile`, `Retired first-party packages are managed`), `plugin-market` 2
  (`Update visibility`), `session-guidance` 1 (`Configurable question wait`),
  `workflow-observability` 1 (`Workspace scoping and privacy`, host-key bullet), and
  `worktree-cleanup` 1 (`Persistent sweep report`, persisted-path bullet). `Legacy migration
  documentation`, `Resolved setup source`, and `Explicit setup spec verification` currently contain
  no match.
- Third-party vendored packages: `@deepseek-ai`, `@standard-schema`, `fflate`, and `yaml` under
  `packages/setup/node_modules` contain no match. All 14 vendored files that match are first-party
  `@dsh-studio/*` copies and are classified with their source exception.

### Uncovered matches (25 lines, 11 files)

Everything here falls outside the enumerated D10 list. Not fixed in this lane (report only).

**Stale current-identity text in package docs — 16 lines, 6 files.**

- Old scope in package README titles: `packages/plugin-goal-continuity/README.md:1`,
  `packages/plugin-notifications/README.md:1`, `packages/plugin-telegram/README.md:1`, and the
  generated copies `packages/setup/node_modules/@dsh-studio/plugin-notifications/README.md:1`,
  `packages/setup/node_modules/@dsh-studio/plugin-telegram/README.md:1`.
- Old row ids in README examples: `packages/plugin-notifications/README.md:3`
  (`dsh-setup-notifications`), `packages/plugin-telegram/README.md:38` (`dsh-setup-telegram`), and
  the generated copies at the same lines.
- `packages/plugin-settings/docs/DETAIL.md:3,4,158,245,256,257,258`: old package scope, the retired
  `dsh-setup-` row prefix (contradicts `SETUP_PREFIX = 'dsh-studio-'`), the old
  `github.com/sergey-akhalkov/dsh-setup` issue URL, `@dsh-setup/setup`, `@dsh-setup/plugin-settings`,
  and the `dsh-setup-settings` row id. The export filename on line 144 is covered.

**Legacy-marker fixture author login — 1 line, 1 file.**

- `packages/plugin-issue-triage/test/fixtures/gh-stub/scenarios/write-path/issues.json:23` uses
  `"login": "dsh-setup"`. The same fixture's legacy marker on line 24 is covered by the
  legacy-marker exception; the author login is not a marker.

**Retired-id guards outside the enumerated fixture files — 3 lines, 3 files.**

- `scripts/test/fresh-workspace.test.ts:103` and `scripts/test/setup-release.test.ts:43` assert that
  `dsh-setup-delegation-rules` is absent from generated output;
  `scripts/test/setup-vendored-import.test.ts:58` uses `dsh-setup-nuphus-mcp` as a mock loader id.
  None of these files is in D10's retired-row or delegation lists, though none emits the old identity
  to a profile.

**Old backup-directory name in installer tests — 5 lines, 1 file.**

- `scripts/validate-installer.ts:582,1588,1589,2075,2076` keep `.dsh-setup-backups` in cleanup and
  negative assertions that the packed/migration runs used the renamed `.dsh-studio-backups`
  directory. D10's installer bullet enumerates `@dsh-setup/setup`, `@dsh-setup/plugin-*`, and stale
  row-id examples, not the renamed backup directory.

### Negative probe

Created `.tmp/scan-probe.md` containing the old package name and a real pre-rename row id; the same
command reported:

```text
.tmp/scan-probe.md:2:old package: @dsh-setup/setup
.tmp/scan-probe.md:3:old row id: dsh-setup-observability
```

The probe run produced 1339 lines in 309 files (the two probe lines); after deleting the probe the
same command returned the baseline 1337 lines in 308 files. No exception or ignore rule swallows a
current old name.

### Checks

- `pnpm validate` — **FAIL (exit 1)** at the test stage, unrelated to this scan. Typecheck, lint, and
  build passed; `vitest` ran 268 files / 5720 tests: 5702 passed, 16 skipped, 2 failed. Both failures
  are `Error: the host did not settle in time` in
  `packages/plugin-workflows/test/host-wiring.test.ts` (`configured maxRuns > starts a review at the
  run limit and still suppresses a non-review run`) and
  `packages/plugin-workflows/test/review-host.test.ts` (`native review host admission > keeps a
  nonCritical review required past the old soft budget and publishes the late FINDINGS verdict`).
  Because the test stage failed, the later chained validators inside `pnpm validate`
  (`gen:check`, `validate:repo`, `validate:composition`, `validate:installer`) did not run.
- Isolated rerun of the two failures (`vitest run` on their files with `-t "run limit|nonCritical
  review"`): 1 failed, 4 passed, 309 skipped; the `host-wiring` test timed out again, the
  `review-host` test passed. Both are timing-sensitive workflow tests outside the rebrand scope.
- `pnpm gen:check` — PASS (`844 generated files match (27 plugin(s))`).
- `git diff --exit-code` — clean (exit 0) after the build.
- Post-gate scan — 1337 lines in 308 files.

### Residual limitations

- `docs/install.md` carries no migration section and `docs/release-notes/v2.0.0.md` does not exist on
  this tree (tasks 5.3 and 6.6 are not present), so the four `dsh-setup:` section-name exception and
  the release-note exception matched zero lines. Task 6.5 must be rerun after those artifacts land.
- `git grep -I` skips binary content. The Discover PNG was checked separately with a binary-aware
  `git grep` and contains no matching bytes; only its alt text in `README.md` and `docs/install.md`
  matched.
- The scan covers tracked files, untracked files, and `.tmp`; it excludes `.dsh/` (workspace-local
  Harness state that records the command), installed dependency trees except the tracked vendored
  tree, `market/`, `coverage/`, `.vitest/`, `.serena/`, and `.huashu-design/`.
- This report itself adds matching lines under `openspec/changes/rebrand-to-dsh-studio/issues.md`; a
  rescan of the committed tree counts them under the change-artifacts exception.
- The uncovered README and `DETAIL.md` fixes will change the vendored tree through `pnpm gen`; the
  five installer backup-name lines and the three retired-id guards are test-only and matter only for
  the strict D10 reading.

Section-2 re-review P1 follow-ups (review PASS at digest 4aa1f812, 2026-12-04; non-blocking):
- `--refresh` should check the seed the recreated profile will use before initialization (it currently checks the existing dev patch, which the refresh discards); task 2.6 also wants a reused-profile test that puts the stale opt-out only in the dev patch and keeps Desktop clean, so the test cannot pass by checking Desktop alone.
- The legacy-marker acceptance record should replay the packaged write-back instructions and verify the stub can record a successful comment when the marker is absent, then confirm the two-comment state when the legacy marker is present; the current test-local replay defines its own marker rule and its comment command should quote the marker and check the exit status.

Accepted at archive (integration review PASS, 2026-12-04): the final validation and the copy-only Desktop rehearsal remain owner-side evidence - task 6.7 and the owner steps 6.8-6.11 stay open. Residual limitations recorded from the review: the Git endpoint test uses a static dumb-HTTP fixture rather than smart HTTP; the dogfood packed-copy test proves resolution with an empty store, not a live `dsh --dump-config` baseline; the release workflow append is pinned by test order/shape, not a live `gh` run; and the post-install installed-name case check has no dedicated fixture (the pre-write manifest/index/registry fixtures cover it).

6.5 refresh on the frozen tree (2026-12-04, commit ff1cd7e): the same command now reports 1294 matching lines in 303 files (the earlier 1337/308 record predated the migration guide and release note; the delta is the D10-exempt migration text in docs/install.md and docs/release-notes/v2.0.0.md). The four `dsh-setup-delegation-rules` references in `scripts/validate-composition.ts` (current-row keep assertions and the retired-row fixture) are part of the retired-id allowance, and design D10 now names that validator explicitly. The `.tmp` probe containing `@dsh-setup/setup` and `dsh-setup-observability` was reported by the same command and removed, restoring the frozen baseline.
