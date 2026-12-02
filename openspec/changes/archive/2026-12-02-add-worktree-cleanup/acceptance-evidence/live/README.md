# Live acceptance walkthrough (task 9.3)

Run on 2026-12-02 against the real Host and the real right-sidebar Worktrees panel.

## Environment

- Installed DSH CLI `0.2.2-rc.5`; Web host on `127.0.0.1:3181` from a `web`-template
  profile in a throwaway `DSH_HOME` (`<acceptance>/home`), with the built
  `@dsh-setup/plugin-worktrees` linked from this checkout.
- Isolated report root (`<acceptance>/reports`) through
  `DSH_SETUP_WORKTREE_REPORT_ROOT`, so no live report store was touched.
- Seeded fixture: `repo` (primary; merged+clean `lane-safe`, unmerged+dirty `lane-review`,
  staged-only `lane-staged`, 17 MiB binary `lane-big`, intermediate-junction `lane-link`,
  Git-locked `lane-locked`, `lane-parent` with a registered nested checkout, 20,100-file
  `lane-large`, dirty `lane-turn`, manual `wt-manual`), `other` (primary + merged lane), and
  `no-base` (detached primary without `main` + `lane-unknown`). All fixture paths are written
  as `<fixture>` in the record and redacted in the screenshots.
- `minIdleMinutes: 0` only in this throwaway profile so freshly seeded lanes are sweep-eligible.

## Observed walkthrough

- Sizes: `lane-big` 17,825,936 B; `lane-large` 20,161 B `partial: true` ("more than 20000 files;
  the scan is incomplete"); `lane-parent` 167 B and nested checkout 163 B measured separately;
  primary 43,792 B measured separately and excluded from the linked total. A rescan before cache
  expiry moved `measuredAt` forward; a plain `list` reused the cached values.
- Overview: three workspaces, current `repo` first, per-workspace totals from the linked sizes
  (repo 17,847,588 B = sum of its linked checkouts; `other` 147 B; `no-base` 145 B).
- Review: `lane-review` showed 1 unmerged commit and 2 working-tree files with a 64-char
  fingerprint; `lane-staged` showed a `staged:` diff; `lane-big` returned bounded output with the
  fingerprint-budget refusal; `lane-link` marked the junction target not reviewable and read no
  outside content; `no-base` returned `base: null`, `commitsComplete: false`, and an
  ancestry refusal with no force action; `wt-manual` carried the ignored-file warning.
- Force delete: a same-path edit after the review invalidated the fingerprint (409, checkout
  kept); the refreshed review's fingerprint removed the checkout and kept `lane-review`.
  A staged-only checkout was removed with its branch kept.
- Refusals: primary, Git-locked, containment (`lane-parent`), unknown-base, budget, and junction
  refusals all returned 409 with the checkout intact; an unconfirmed manual delete required a
  confirmation.
- Bulk partial: the manual `wt-manual` row was removed (200) and the protected `lane-parent`
  row was refused (409), with branches kept.
- Sweep: one manual sweep removed only `lane-safe` ("merged into the base branch and clean; the
  branch is kept"), kept the other 7 rows with reasons, and kept every branch; the report was
  written under `<acceptance>/reports/<repo-id>/`.
- History: the panel's History showed the sweep and `Sweep now`; the latest report named the
  removal and the kept rows.
- In use: a real turn was held open by a local Messages stub selected as the Stub Flash model.
  With `liveAgents: 1`, a direct remove and a confirmation issued before the turn started were
  both refused (409, "an agent is running a turn in this workspace"), a sweep removed nothing,
  and the review was refused. After `Stop generating`, the pre-turn fingerprint removed
  `lane-turn` and kept its branch.
- Retained workspace: the session was archived (DSH 0.2.2-rc.5 has no session-deletion API); the
  Host-issued workspace id still listed the workspace, `reports` and `Sweep now` succeeded on
  that id, and an unknown id was refused (400).

## Evidence

- `acceptance.json` `task93.liveRun` holds the before/after `git worktree list` values, branch
  inventories, sizes, overview, review, deletion, refusal, sweep, History, in-use, and retained
  workspace values. The earlier 2026-11-27 rc.5 record is kept under
  `task93PreviousLiveRecord`.
- `acceptance-evidence/live/`: `cleanup-panel.png`, `workspaces-overview.png`,
  `review-lane-review.png`, `history.png`, `in-use-locked.png`. Screenshots were captured from
  the real panel through headless Edge over CDP; fixture paths were redacted to `<fixture>`
  before capture.

## Gate

Run on the committed revision (`3fa5806c`) from a clean worktree.

| Step                                                                        | Exit | Result                                                                                 |
| --------------------------------------------------------------------------- | ---- | -------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                            | 0    | already up to date                                                                      |
| `pnpm build`                                                                | 0    | 27 workspace packages, 8 client bundles                                                 |
| `git diff --exit-code`                                                      | 0    | no generated drift                                                                      |
| `pnpm gen:check`                                                            | 0    | 844 generated files match, 27 plugins                                                   |
| `pnpm typecheck`                                                            | 0    | clean                                                                                   |
| `pnpm lint`                                                                 | 0    | 28 warnings, 74 infos, none in `plugin-worktrees`                                       |
| `pnpm test`                                                                 | 1    | 2 failed files, 263 passed (5470 tests passed, 16 skipped)                              |
| `pnpm validate:repo`                                                        | 0    | 1886 files, 27 packages, AGENTS.md 15,980/16,000 bytes                                  |
| `pnpm validate:composition`                                                 | 0    | setup bundle composes on DSH 0.2.2-rc.2                                                 |

The two failing test files are both in `packages/plugin-workflows`, outside this change:

- `test/review-host.test.ts` "supersedes a verdict-less interrupted round with one fresh
  reviewer" — the documented repo-wide failure from c9ef0834; it reproduces in isolation
  (1 failed, 0 passed).
- `test/host-wiring.test.ts` "keeps an interrupted run when a disposal races the tool resume" —
  a load flake: it passes in isolation (1 passed) under the full parallel run.
