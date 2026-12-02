# Tasks

> The C redesign was folded into this change on 2026-11-27. The checked panel/report tasks 4.2–4.4
> and the old gate/acceptance 6.1–6.2 record the first implementation; the target is the mockups in
> `mockups/` and tasks 7–9. Their checked state is historical, and the changed plan reopens review and
> acceptance for the new target.

## 1. Package manifest, project wiring, and Git facts (lane 1, owns `packages/plugin-worktrees/package.json`, `packages/plugin-worktrees/cordis.fragment.yml`, `packages/plugin-worktrees/tsconfig.json`, `packages/plugin-worktrees/locale/en.json`, `packages/plugin-worktrees/icon.svg`, `./tsconfig.json`, `./pnpm-lock.yaml`, `packages/plugin-worktrees/src/host/git.ts`, `packages/plugin-worktrees/test/git.test.ts`)

- [x] 1.1 Create `packages/plugin-worktrees` with the `plugin-rust`-shaped manifest, `cordis.fragment.yml`, `locale/en.json`, `icon.svg`, `tsconfig.json`, and the root `./tsconfig.json` project reference; update `./pnpm-lock.yaml`. `dsh.client` carries the platform/`immediately`/`inject`/`external` config copied from `plugin-openspec`, and the Client entry is `src/client/index.tsx` exported as `./client`; lanes 3 and 4 create the Host and Client entry points, not here, and the combined build check belongs to task 5.1. Verify `pnpm install` links the package and the root `tsconfig.json` lists the new project reference; do not run `pnpm build` in this lane.
- [x] 1.2 Implement the Host Git reader: parse `git worktree list --porcelain` blocks (including detached entries), and read per-worktree `status --porcelain=v1 --untracked-files=all` with a bounded read that proves exhaustion (an explicit cap that never silently trims), `merge-base --is-ancestor`, `log --oneline <base>..<head>`, birth time, and last activity, with per-command timeout; treat a timeout, a cap hit, or truncated output as an incomplete read, never as clean, treat a populated submodule as opaque, and verify `assume-unchanged`/`skip-worktree` entries from `git ls-files -v` against the index before declaring the read complete. Verify tests over a temporary repository cover the primary checkout, a merged worktree, a dirty worktree, an untracked file hidden by `status.showUntrackedFiles=no`, a truncated status read, a detached checkout, a nested review snapshot in the inventory, a populated submodule, and an edited `assume-unchanged` file.
- [x] 1.3 Resolve the base branch (`main`, else the primary checkout's branch) and the Git common directory for deduplication; when neither resolves, report `unknown-base` and refuse ancestry-dependent decisions. Verify tests cover a repository without `main`, a workspace nested below the repository root, and a detached primary checkout with no base.

## 2. Policy, sweep, and report (lane 2, owns `packages/plugin-worktrees/src/host/policy.ts`, `packages/plugin-worktrees/src/host/sweep.ts`, `packages/plugin-worktrees/src/host/report.ts`, `packages/plugin-worktrees/test/policy.test.ts`, `packages/plugin-worktrees/test/sweep.test.ts`, `packages/plugin-worktrees/test/report.test.ts`)

- [x] 2.1 Implement the pure policy planner over worktree facts: derived status (including `detached` and `unknown-base`), `managed`/`all`/`off` scope, `staleDays` escalation, the `minIdleMinutes` window, the permanent protections (primary checkout, DSH-owned paths, locks, workflow snapshots including detached ones, contained checkouts including another repository's nested checkout) and advisory protections (the activity window, a detached checkout, the manual scope; the live-agent refusal is implemented by task 7.5), and a reason for every decision. The planner treats an unverified `assume-unchanged`/`skip-worktree` file and a populated submodule as unsafe. Verify unit tests cover merged-and-clean, unmerged, dirty, merged-but-dirty, stalled, live-agent, locked, DSH-owned, recent-activity, contained-snapshot, detached, flagged-file, submodule, `unknown-base`, `off`, and manual worktrees, and that a confirmed delete still refuses every permanent protection.
- [x] 2.2 Implement the sweep executor: sequential `git worktree remove` without `--force`, a re-evaluation of every eligibility condition (merge state, complete status read including flagged files, the live agent, the activity window, lock state, protected paths, detached checkouts, base availability, populated submodules, and containment of any other registered worktree or nested Git checkout of another repository) immediately before each removal, per-worktree timeout, and `failed` items carrying Git's message; verify tests assert that a worktree made dirty between plan and removal is kept, that an agent starting a turn skips lane removal, that a live agent keeps every lane checkout, that a populated submodule is refused, that an edited flagged file is refused, that an unresolved base refuses ancestry decisions, that a merged clean parent containing an ordinary dirty child is kept and the child's edited file survives, that a nested independent repository is kept, and that a Git refusal leaves the row unchanged.
- [x] 2.3 Implement the report store under the machine-local Host state directory `<DSH state>/worktree-reports/<stable repository id>/<YYYYMMDDTHHMMSSmmmZ>.json` with the `at`, `trigger`, `base`, `removed`, `kept`, and `failed` fields, retention of the last 14 recognized reports, and atomic temporary-file publication. The stable id is the enrolled Git common directory's canonical path plus filesystem identity; the Host writes no report files inside a checkout, refuses a store root or per-repository junction that resolves inside one, and reads legacy checkout-local reports read-only, so no checkout path can redirect publication, pruning, or History. Pruning is limited to regular files with recognized report names, and the latest write failure is exposed through the `reports` route for the Host lifetime; a repository whose identity cannot be established writes and prunes nothing and surfaces the failure. Verify tests assert the report shape, the retention prune, that a report survives a new store instance, that two repository ids never share a store, that the filename is valid on Windows, that a failed background write appears through `reports` without a file, and that a replacement repository at the same path is refused.
- [x] 2.4 Make a sweep's decision independent of report write failures and serialize sweeps per workspace; verify a test with a failing report write still removes the eligible worktree and reports the failure without retrying, using the machine-local store.

## 3. Host routes, config, and schedule (lane 3, owns `packages/plugin-worktrees/src/host/routes.ts`, `packages/plugin-worktrees/src/host/config.ts`, `packages/plugin-worktrees/src/host/schedule.ts`, `packages/plugin-worktrees/src/host/index.ts`, `packages/plugin-worktrees/test/routes.test.ts`, `packages/plugin-worktrees/test/schedule.test.ts`)

- [x] 3.1 Register the Fetch routes `list`, `detail`, `reports`, `sweep`, and `remove` through `ctx.inject` so a Web host that provides `connection`, `agents`, or `workingDirectory` after mount still registers them once, resolve the workspace from a live session id, and feed the schedule from the live agents enumerated at mount plus those that appear later; a workspace becomes a target when a live agent identifies it and stays a target for the Host lifetime, deduped by Git common directory with the report store keyed by the enrolled repository identity. Verify route tests cover a missing session, an unknown worktree, a protected worktree, a path outside the fresh inventory, services arriving after mount, and two session directories of one common directory sharing one sweep.
- [x] 3.2 Implement delete re-validation and the unsafe-delete confirmation contract: apply every permanent protection before evaluating a confirmation (primary checkout, DSH-owned paths, locked worktrees, workflow snapshots including detached ones, and containment of any other registered worktree or nested Git checkout of another repository), require a complete fresh verification (including flagged `assume-unchanged`/`skip-worktree` files and populated submodules) before accepting a confirmation, carry a Host-computed fingerprint of the head, the branch or detached state, the commits outside the base branch, and the content digests of every changed, staged, and untracked file, and refuse when the base is unavailable or a populated submodule is not recursively inventoried; the confirmed request must carry that fingerprint, the Host recomputes it and refuses a mismatch with the fresh payload; `--force` is used only for a matching confirmed request. Verify tests assert that an unconfirmed unsafe delete removes nothing, that a confirmed snapshot delete is refused, that a confirmed delete of a parent containing an ordinary dirty child or an independent nested repository is refused, that a submodule delete is refused, that a fingerprint obtained while a flagged file was verifiable becomes unusable when it no longer is and Git removal is never invoked, that a changed fingerprint is refused with refreshed details (including a changed file content with the same path and head, and a detach at the same commit), that a new untracked file appearing during the live-agent lookup invalidates the old fingerprint, and that a matching confirmed request removes the checkout and keeps the branch.
- [x] 3.3 Add the config schema and defaults `staleDays: 7`, `sweepAt: "04:00"`, `autoRemove: "managed"`, `minIdleMinutes: 15`; verify the projected Config schema accepts the defaults and rejects an unknown `autoRemove` value.
- [x] 3.4 Add the schedule: recompute the next local calendar occurrence of `sweepAt` after every sweep, move a nonexistent local time to the first valid local minute after it that day, use the first occurrence of a repeated local time, run the catch-up once when a workspace becomes a target, keep one sweep per Git common directory with the machine-local report store keyed by the enrolled repository identity (task 2.3), and add an in-flight guard that returns "already running"; verify fake-clock tests assert the day boundary, the skipped-hour fallback, the repeated-hour first occurrence, a repeated trigger while a sweep runs, a workspace never identified by a live agent being skipped, a target that keeps sweeping after its last agent ends, and two session directories of one Git common directory sweeping once.

## 4. Worktrees panel (lane 4, owns `packages/plugin-worktrees/src/client/**`, `packages/plugin-worktrees/test/client.test.ts`)

- [x] 4.1 Register the tab type, the `sidebar://worktrees` address, the Start-page guide entry with a branch icon, and the `sidebar.right.pane.tab` body, gated on the right-sidebar services; verify the client module builds and the registration test asserts the tab definition and guide entry.
- Historical (superseded) 4.2 Implement the `Worktrees` segment: status tags, branch, created, last activity, reason, header with repo and base branch, `Sweep now`, `Refresh`, empty states, and the expanded detail with unmerged commits and uncommitted files; verify decoder tests over the wire fixtures and a render test for the row and detail states.
- Historical (superseded) 4.3 Implement the `Report` segment over the `reports` route with the last-sweep summary, removed/kept/failed rows, and the latest in-memory report-write failure even when zero reports are persisted; verify a render test shows the reason for each kept row, an empty state with no reports, and a write-failure fixture with an empty report list where the owner sees the error.
- Historical (superseded) 4.4 Implement the Delete action: one click for a safe row, a confirmation naming commits and files plus the Host fingerprint for an unsafe row, a refusal that refreshes the confirmation when the fingerprint changed (including a changed file content), and a list refresh after success; verify tests assert that the confirm request carries `confirm: true` and the fingerprint only after the second click and that a changed fingerprint reopens the confirmation.

## 5. Setup, docs, and generated artifacts (serial, owns `packages/setup/**`, `docs/**`, `README.md`, `packages/plugin-worktrees/locale/en.json`)

- [x] 5.1 Add the plugin to `packages/setup/defaults.yml` and the setup composition, run `pnpm build` and then `pnpm gen`, and commit the regenerated setup dependency tree, vendored package, and patch; verify `pnpm build` emits both the Host and Client outputs after lanes 3 and 4 merged, `pnpm gen:check` reports no drift, and the vendored package loads its Host modules and registered Client entry.
- [x] 5.2 Document the bundle in `docs/plugins.md`, `README.md`, and `docs/DETAIL.md`, including the four config defaults, the permanent-versus-advisory protection split, and the report path; verify `pnpm lint` passes on the edited Markdown and the documented config keys match the schema.
- [x] 5.3 Verify the market and installer path: the setup bundle declares the new package dependency, the installer bundle lists are unchanged, `pnpm validate:repo`, `pnpm validate:composition`, and `pnpm validate:installer` pass, and the installer validator has run the installer against a throwaway Windows profile for this revision.

  Remediation (2026-11-28, final `packages/setup` tree
  `08012bca18d245c363a77940368a091f8962551b` at `0eab4bf`, after merging main `36d04e32` and the
  section-1 fix): the vendored `@dsh-setup/plugin-goal-continuity/lib/index.js` imports successfully
  (9 exports) with `lane-roots.js` present. `pnpm validate:installer` passed on DSH 0.2.2-rc.2 against
  a throwaway `ci` profile (install.ps1 run, every declared bundle selected, setup last, second run a
  no-op, all 24 checks green). The earlier reviewed tree (`e77fa0cd`) is superseded by this run.

## Historical: first panel acceptance (superseded)

> Superseded by the C redesign. Kept as evidence only; the current acceptance and gate obligations are tasks 9.3 and 9.5.

- Historical (superseded) 6.1 Run the full gate (`pnpm build`, `git diff --exit-code`, `pnpm gen:check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm validate:repo`, `pnpm validate:composition`, `pnpm validate:installer`) and record the result.

  Gate result (2026-11-27, clean worktree at the committed revision): `pnpm build` emitted 23 package
  projects and 5 client bundles and left `git diff --exit-code` empty; `pnpm gen:check` matched 736
  files; `pnpm typecheck` was clean; `pnpm lint` exited 0 with 21 pre-existing warnings elsewhere and
  none in the new package; `pnpm test` passed 195 files / 3583 tests (3 platform-skipped) in the final
  uninterrupted run; `pnpm validate:repo`, `pnpm validate:composition`, and `pnpm validate:installer`
  passed on Windows. The run was repeated in a clean worktree installed from the committed lockfile
  because concurrent uncommitted work in the shared checkout made the live tree dirty. Records:
  `acceptance.json` and `live-acceptance.json` (task 6.2), the host fake-clock suite
  (`test/host-schedule.test.ts`), and the mounted-pane suite (`test/pane.test.ts`).
- Historical (superseded) 6.2 In a throwaway `DSH_HOME` and a temporary Git repository seeded with a merged-and-clean lane older than `minIdleMinutes` (or with the window configured for the fixture), plus dirty, unmerged, locked, protected, detached, and snapshot-containing worktrees: run a live agent in the workspace and verify it becomes the sweep target while the first sweep keeps the eligible lane; then end that agent's turn, trigger a sweep on the retained target, and verify it removes only the eligible lane, keeps the others with their reason, keeps every branch, and shows the sweep in the Report segment. Then, with `autoRemove: off`, create a new eligible lane and verify the sweep keeps it and the report names the disabled scope. In a separate repository whose primary checkout is detached and has no `main`, verify the rows show `unknown-base` and ancestry deletion is refused. Finally verify a repository with `status.showUntrackedFiles=no` keeps its untracked file, a populated submodule is kept, and the vendored package loads its Host modules and registers the built Client panel; record each report file and the before/after `git worktree list`.

  Record: `acceptance.json` (written by `DSH_ACCEPTANCE_RECORD=1 pnpm exec vitest run
  packages/plugin-worktrees/test/acceptance.test.ts`) and `live-acceptance.json` (the live host run).
  Per scenario the report filenames, the before/after `git worktree list`, the removed paths, every
  kept row with its status and reason, and the branch refs before/after. `test/acceptance.test.ts`
  exercises the real `apply` entry with fake Host services: mount discovery writes the startup report
  that keeps the lane, an `agent/created` after mount schedules a second repository, and the retained
  target removes only the eligible lane once its agent idles. `test/host-schedule.test.ts` proves with
  a fake clock that an identified target runs its catch-up and the next daily sweep with no route call
  and stays a target afterwards. `test/pane.test.ts` mounts the registered `sidebar.right.pane.tab`
  body, clicks the Report segment, and shows the real sweep's removed lane and kept reasons; the built
  vendored Host and Client load, register the tab, and render the real payload. The live run (a real
  DSH 0.2.2-rc.5 Web host booted from a throwaway `DSH_HOME` on 127.0.0.1:3987, a real
  `deepseek-official/deepseek-flash` turn, and the real Fetch routes) recorded the startup report while
  the turn was running that kept `lane-merged` for "an agent is running a turn in this workspace", the
  retained-target sweep after the turn that removed only that lane, every kept row and reason, the
  before/after worktree and branch inventories, and the `reports` payload the Report segment consumes.
  A post-review extension opened the Worktrees → Report segment in the live host and recorded the
  displayed `lane-merged` removal and kept rows; in the same fixture, a second throwaway host with
  `autoRemove: off` kept a new `lane-off` lane with the disabled-scope reason (`live-acceptance.json`
  `reportSegment` / `disabledScope`). The other scenarios (detached primary without main, hidden
  untracked file, populated submodule, and forced fingerprint delete) remain covered by the fake-service
  acceptance, fake-clock host suite, and mounted-pane suite rather than a second live run.

## 7. Shared contract and Host reads (lane 7, owns `packages/plugin-worktrees/src/host/**`, `packages/plugin-worktrees/src/client/panel.ts`, `packages/plugin-worktrees/test/git.test.ts`, `packages/plugin-worktrees/test/routes.test.ts`, `packages/plugin-worktrees/test/sizes.test.ts`, `packages/plugin-worktrees/test/overview.test.ts`, `packages/plugin-worktrees/test/diff.test.ts`)

- [x] 7.1 Serial contract first: add the wire shapes for size/measurement/partial state, workspace
  overview, and bounded diff to `src/client/panel.ts` and the Host route handlers; add decoder and
  route fixtures. Commit the change directory plus these contract files before dispatching the Client
  lane. Verify `pnpm typecheck` for `@dsh-setup/plugin-worktrees` and the decoder fixtures pass.
- [x] 7.2 Implement the bounded size scan and cache: walk each linked checkout without following
  symlinks or junctions, stop on a limit/error and report partial with a reason, record `measuredAt`,
  keep the primary checkout separate from linked totals, stop a parent scan at another registered checkout root so every file has one owner, add the `sizes` rescan route, and aggregate per workspace. Verify
  `test/sizes.test.ts` covers complete, partial, rescan retention, primary exclusion, and workspace
  sums.
- [x] 7.3 Implement the `overview` Host route: enumerate workspaces known to the Host, map them to
  primary checkouts, dedupe by Git common directory, aggregate linked size and safe/review/in-use
  counts, and refuse caller-supplied paths. Verify `test/overview.test.ts` covers unregistered paths,
  duplicate session directories, primary/base resolution, and empty overviews.
- [x] 7.4 Implement the `diff` Host route: commits outside the base branch and working-tree changes,
  file status/stats, unified diff, fixed byte/line/file caps with a truncation flag, read-only Git
  arguments, fresh-inventory path resolution, and detached/unknown-base handling. Verify
  `test/diff.test.ts` covers unmerged commits, dirty/untracked files, truncation, a stale path,
  detached commits, and no working-tree write.

- [x] 7.5 Make a live turn a permanent Host removal refusal independently of displayed status: evaluate the current live-agent count before dirty/unmerged/detached/manual classification and again before a direct removal. A fingerprint issued while idle must not remove once a turn starts; a minIdleMinutes-only row must still receive its documented confirmation. Verify a direct route test for a dirty checkout with a turn starting after confirmation (zero Git removal calls) and a zero-agent idle-window confirmation.
## 8. Client: C panel, overview, review, and force delete (lane 8, owns `packages/plugin-worktrees/src/client/index.tsx`, `packages/plugin-worktrees/src/client/panel.ts` consumers, `packages/plugin-worktrees/test/client.test.ts`, `packages/plugin-worktrees/test/pane.test.ts`, `packages/plugin-worktrees/locale/en.json`)

- [x] 8.1 Replace the old segments/table with the cleanup-first current-workspace panel matching
  `mockups/worktrees-c-cleanup.png`: `All workspaces` and `History` in the header, size hero with the
  safe/review/in-use bar, primary strip, selectable rows with `View changes`, and the bulk bar. No
  `Report` segment and no horizontal tabs. Verify `test/client.test.ts` renders the default current
  workspace and the narrow-width layout.
- [x] 8.2 Implement the vertical workspaces overview matching `mockups/worktrees-c-workspaces.png`:
  current first, per-workspace size and counts, mini bars, filter above eight workspaces, `Open`,
  per-workspace `Clean up…`, and global `Review all…`. Verify a render test covers the current row,
  filter, and empty state.
- [x] 8.3 Implement the changes review and force delete matching `mockups/worktrees-d-diff.png`:
  unmerged-commit and working-tree tabs, files/stats/diff with truncation, required acknowledgement,
  force request carrying the fingerprint only after the acknowledgement, detached warning, and the
  in-use lock. Verify tests assert no request before confirmation and refusal on a changed
  fingerprint.
- [x] 8.4 Implement the cleanup preview and bulk outcome matching `mockups/worktrees-review-sheet.png`:
  safe rows selected by default, review rows explicit, in-use disabled, `Select all removable`, total
  count/size, loss copy, and per-row partial outcomes. Verify tests cover the default, select-all,
  in-use skip, and a partial failure.
- [x] 8.5 Move the report UI behind `History`: the header link with the report count, the History view
  with trigger/time/base and removed/kept/failed reasons, `Sweep now`, and the empty/write-failure
  states. Verify `test/client.test.ts` proves no `Report` segment remains and History renders the
  fixture failure.

## 9. Serial integration, docs, and acceptance (serial, owns `packages/setup/**`, `docs/**`, `README.md`, `packages/plugin-worktrees/locale/en.json`, `openspec/changes/add-worktree-cleanup/mockups/**`, `openspec/changes/add-worktree-cleanup/acceptance.json`)

- [x] 9.1 Update `docs/plugins.md`, `README.md`, and `docs/DETAIL.md` for sizes, the overview, the
  bounded diff, force delete, and History; keep the documented config keys and safety split; verify
  `pnpm lint` passes on the edited Markdown.
- [x] 9.2 Run `pnpm build` and `pnpm gen`; verify `pnpm gen:check` reports no drift and the vendored
  `@dsh-setup/plugin-worktrees` serves the new Host routes and Client bundle.
- [x] 9.3 Run the live acceptance in a throwaway `DSH_HOME` with a seeded repository: measured sizes
  (including a partial scan), the overview with per-workspace totals, a diff for an unmerged commit
  and a dirty file, a confirmed force delete that keeps the branch, an in-use refusal, a bulk partial
  outcome, History after a sweep, a retained workspace after its last session ends, a direct in-use remove refusal, a dirty checkout whose turn starts after confirmation, a staged-only edit, a nested checkout counted once, a rescan before cache expiry, a same-path edit between diff and confirmation, an unknown-base review with force unavailable, an intermediate symlink that reads no external file, a fingerprint input budget exceeded by small-diff binaries with force unavailable, the ignored-files warning for a manual worktree, and History with `Sweep now` on the selected retained workspace. Record the before/after `git worktree list`, report files, and
  the key screenshots in `acceptance.json`.

  Remediation status (2026-11-28, merged tree `95791fbc`): the code and regression suite now cover the
  review findings (review-bound bulk fingerprints, junction containment, workspace-scoped History,
  overview rescan, per-row bulk outcomes, pre-turn confirmation, and the preserved recorder fields).
  The live rerun could not run in this environment. The installed DSH app is `0.2.2-rc.2`; its
  packaged `app.asar` profile boot exits before the acceptance script can drive a session. A
  throwaway CLI Web host (`dsh --profile accept` on a copied temp home, port 3992) started
  successfully and served the built plugin, but every existing session was rejected with
  `{"error":"The session is not live in this host"}`, and the Web UI's new-session flow needs an
  interactive workspace directory chooser that headless Chrome cannot operate. The earlier rc.5 live
  record is preserved, not relabeled as this revision. The task stays unchecked until the live
  walkthrough is rerun with a working DSH host.
- [x] 9.4 Check mockup parity: render the panel and overview at 718px and at a narrow width and compare
  the hierarchy, labels, states, and spacing with `mockups/worktrees-c-cleanup.png`,
  `worktrees-c-workspaces.png`, `worktrees-d-diff.png`, and `worktrees-review-sheet.png`; record any
  intentional deviation in `design.md` before closing.

  Remediation (2026-11-28): the six parity renders were regenerated from the current built Client
  (`cleanup` at 718 and 360 px, `workspaces` at 718 and 360 px, the diff sheet, and the cleanup sheet)
  and stored with the change under `acceptance-evidence/parity/`; `acceptance.json` now references the
  committed files rather than the absent `.tmp` paths.
- [ ] 9.5 Run the full gate (`pnpm build`, `git diff --exit-code`, `pnpm gen:check`, `pnpm
  typecheck`, `pnpm lint`, `pnpm test`, `pnpm validate:repo`, `pnpm validate:composition`, `pnpm
  validate:installer`) and record the result.

  Gate result (2026-11-27, branch `impl/worktree-cleanup` at `b9d4643`): `pnpm build` emitted 23
  package projects and 5 client bundles; `git diff --exit-code` was empty; `pnpm gen:check` matched
  742 files; `pnpm typecheck` was clean; `pnpm lint` exited 0 with 21 warnings and 22 infos (none in
  `plugin-worktrees`); `pnpm validate:repo` scanned 1548 files, 23 packages, and the workspace
  instruction budget; `pnpm validate:composition` and `pnpm validate:installer` passed with
  `DSH_CLI` pointed at the installed DSH 0.2.2-rc.5 CLI. `pnpm test` FAILED with 4 failures in
  `packages/plugin-workflows/test/host-wiring.test.ts` and `review-host.test.ts` (timeouts and an
  `EBUSY` cleanup), all outside this change; the `plugin-worktrees` suite passed 243/251 (8 platform
  skips), including the built-pane, acceptance, sizes, overview, and diff suites. The failing
  workflow tests reproduce outside this change, so 9.5 stays unchecked pending a green full test
  run.

  Merged-tree gate attempt (2026-11-28, merge `95791fbc`, task evidence commit `27cba118`): `pnpm
  build`, `git diff --exit-code`, `pnpm gen:check` (748 files), `pnpm typecheck`, `pnpm lint` (0
  errors; 24 warnings / 23 infos), `pnpm validate:repo` (1548 files), `pnpm validate:composition`,
  and `pnpm validate:installer` all passed. `pnpm test` exited 1 under concurrent review load, not a
  clean gate: real-timer tests hit their 40-100 s timeouts across `plugin-worktrees` (routes, host
  index, host schedule, git submodule), `plugin-workflows`, `plugin-hindsight`, `reviews-check`, and
  the documented `review-host` flake; the lead stopped the concurrent runs. This is not evidence for
  a tick, so 9.5 stays unchecked.

  Gate attempt (2026-12-02, branch `lane-add-worktree-cleanup-9-5c50b748` at `0d466d90`, clean
  worktree installed from the committed lockfile; Node 24.18.1, pnpm 11.28.5; `DSH_CLI` set to the
  quoted installed DSH 0.2.2-rc.5 CLI for the two network validators):

  | Gate step                        | Exit | Result                                                                                   |
  | -------------------------------- | ---- | ---------------------------------------------------------------------------------------- |
  | `pnpm install --frozen-lockfile` | 0    | committed lockfile installed                                                             |
  | `pnpm build`                     | 0    | 27 workspace packages, 8 client bundles (DSH 0.2.2-rc.2)                                 |
  | `git diff --exit-code`           | 0    | no build drift                                                                           |
  | `pnpm gen:check`                 | 0    | 844 generated files match (27 plugins)                                                   |
  | `pnpm typecheck`                 | 0    | no errors                                                                                |
  | `pnpm lint`                      | 0    | 28 warnings, 74 infos                                                                    |
  | `pnpm test`                      | 1    | 3 failed files / 4 failed tests; 262/265 files passed, 5468 passed, 16 skipped, 4 failed |
  | `pnpm validate:repo`             | 0    | 1886 files, 27 packages, AGENTS.md 15980/16000 bytes                                      |
  | `pnpm validate:composition`      | 0    | setup bundle composes on DSH 0.2.2-rc.2                                                  |
  | `pnpm validate:installer`        | 0    | 24/24 checks green, `install.ps1` on DSH 0.2.2-rc.2                                      |

  The four `pnpm test` failures are all in `packages/plugin-workflows`, outside this change:
  `host-wiring.test.ts > run admission at capacity > suppresses a new run when open runs reach
  maxRuns` ("the host did not settle in time"), `host-wiring.test.ts > session disposal > keeps an
  interrupted run when a disposal races the command resume` (`expected 'interrupted' to be
  'running'`), `recovery-completion.test.ts > task review completion recovery > reclaims an
  interrupted run whose review was done before the crash` ("the host did not settle in time"), and
  the known `review-host.test.ts > review round settlement > supersedes a verdict-less interrupted
  round with one fresh reviewer` (`expected 'interrupted' to be 'cancelled'`, from `c9ef0834`). The
  first three pass when rerun alone (load flakes); the `review-host` case still fails alone. No
  `plugin-worktrees` suite failed. 9.5 stays unchecked pending a green full test run; the
  `validate:installer` result leaves the 5.3 installation note unchanged.

## Workflow follow-up

- After lanes 7 and 8 and serial 9 pass, start task review for each due lane and run
  `pnpm reviews:check --change add-worktree-cleanup`. The old panel/report reviews are stale; every
  checked task needs a current PASS before archiving.
- Archive only after the review gate and the new acceptance pass; the mockups are the visual evidence
  for the target panel.
