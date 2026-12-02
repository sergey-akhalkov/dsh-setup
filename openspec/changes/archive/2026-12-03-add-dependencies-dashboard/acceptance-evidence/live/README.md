# Live acceptance walkthrough (tasks 3.2 and 6.2)

Run on 2026-12-02 against the Web Host and the real Settings panel. Tasks 3.2 and 6.2 are
verification tasks; this file records what was observed. No task in `tasks.md` was ticked.

## Environment

- Installed DSH CLI `0.2.2-rc.5`; Web host on `127.0.0.1:3197` from a `web`-template profile
  (`deps`) in a throwaway `DSH_HOME` (`<acceptance>/home`), with the built
  `@dsh-setup/plugin-dependencies` linked from this lane worktree
  (`dsh plugin --profile deps add link:<checkout>/packages/plugin-dependencies`).
- Headless Edge over CDP; the Settings panel was opened through the shell's account menu.
- No session, workspace, or model credential was configured: the run verifies that the section
  renders with no session open and that the handoff stays disabled with its reason.
- Fault injection: a local CONNECT proxy on `127.0.0.1:3129` that refuses the declared source
  hosts after reading a JSON deny list. The host process reaches it through
  `NODE_OPTIONS=--use-env-proxy` and `HTTPS_PROXY`; every other CONNECT is tunnelled to its real
  target. A refused CONNECT is a network-layer failure for that source (the same failure a DNS or
  routing outage produces), so no machine DNS, firewall, hosts file, or proxy setting was changed.
  `fault-deny.json` is the final deny list and `fault-proxy.log` records every CONNECT and refusal.
- The shared dev profile, the Desktop profile, and the owner's running host were never used,
  reloaded, or written. Host, browser, and proxy were stopped after the walkthrough; the
  throwaway home is untracked under `.tmp/deps-live/`.

## Observed walkthrough

1. **Before the first check (3.2).** A fresh host was started with `api.github.com` refused after
   a 9 s delay, so the first check stayed in flight while Settings was opened (1.1 s after the
   panel appeared). The navigation label read `Dependencies · no check has run`; the General
   section rendered behind it. `no-check-label.png`.
2. **After the first check (3.2, 6.2 partial).** Once the delayed GitHub reads settled, the label
   read `Dependencies · 7 updates`, and the page rendered with no session open:
   - one purpose line; the last-check timestamp and a `Check now` action;
   - four decision groups with counts and no empty group: `UPDATES READY 7`, `UP TO DATE 6`,
     `NEEDS ATTENTION 5`, `COULD NOT CHECK 5`;
   - every row's state in words (`Update available`, `Current`, `Needs a decision`,
     `Not installed`, `Could not check`), the installed pin or running runtime, the plan target,
     `Latest` or `Latest unavailable`, machine presence on its own line
     (`Machine: installed at <path>`), and a quiet `Not selectable: …` reason;
   - the sticky footer carried `7 selected`, `No live session is open. Open a session, then hand
     the plan to it.`, `Select all eligible`, and the disabled primary
     `Review and hand off 7 updates`;
   - `The latest attempt did not complete…` and `Could not check 5 rows…` banners, with
     `degraded: false` in the payload.
   The five GitHub-backed version rows (`openspec-assets`, `ponytail-assets`,
   `answer-page-assets`, `huashu-design`, `dsh-engine`) reported could not check; healthy rows
   backed by other sources stayed current (`fflate`, `node`); presence rows kept their local
   result (`uv`, `nuphus-mcp`, `rtk` installed; `playwright`, `ffmpeg` not installed); and the
   engine row stayed current with `Latest unavailable` and `releaseAvailable: false`.
   `partial-failure-page.png`, `page-state-partial.json`.
3. **Unsupported runtime (6.2).** With GitHub still refused, the documented explicit refresh
   (`GET /api/plugins/dsh-setup-dependencies/list?refresh=1&dsh=0.3.0`) evaluated the engine row
   from the supplied running version. A following page load shares that snapshot (a plain read
   does not start a check), and the page showed `DeepSeek Harness / Running 0.3.0 /
   Latest unavailable / Not selectable: a runtime window is reported, not updated /
   Needs attention`. `unsupported-runtime-page.png`, `page-state-unsupported.json`.
4. **Explicit refresh starts exactly one new check (6.2).** Before the click the snapshot read
   `lastAttemptAt 2026-12-02T20:14:26.287Z` and `checkedAt 2026-12-02T20:14:27.653Z`; one click on
   the page's `Check now` produced one new attempt and one new completion
   (`lastAttemptAt 2026-12-02T20:14:51.836Z`, `checkedAt 2026-12-02T20:14:53.894Z`) and the engine
   row returned to current (`Running 0.2.2-rc.5 … The release source is unavailable.`). The label
   stayed at 7. The route serializes refreshes, so one action produced one attempt; connection
   counting in the proxy log was not used as the proof because the client reuses pooled TLS
   connections for repeated sources.
5. **All sources fail (6.2).** With `api.github.com`, `registry.npmjs.org`, `pypi.org`, and
   `nodejs.org` all refused, one `Check now` produced `degraded: true`, `lastAttemptFailed: true`,
   and every one of the 15 version rows (release, commit, and fork) reported `could-not-check`.
   The two range rows kept their local decision with `The release source is unavailable.` (engine
   and Node, both current here), and the presence rows kept their local results (`uv`,
   `nuphus-mcp`, `rtk` installed; `python` could not check because one declared location was
   unreadable; `playwright`, `ffmpeg` not installed). The page showed
   `Every source could not be reached. The affected rows are unknown; retry the check.` with a
   `Retry check` action, and the footer returned to `0 selected` /
   `Review and hand off 0 updates`. `all-sources-failure-page.png`, `page-state-degraded.json`.

## Evidence

- `no-check-label.png` — navigation label before the first check.
- `partial-failure-page.png` — page after the partial check (label and first groups).
- `page-state-partial.json` — header, label, banners, every group and row, and the footer text
  captured from the live DOM (machine paths replaced with `<path>`).
- `unsupported-runtime-page.png` — the engine row rendered as needs attention with its release
  information unavailable.
- `page-state-unsupported.json` — the same page state as data.
- `all-sources-failure-page.png` — degraded banner, retry action, and group counts.
- `page-state-degraded.json` — the all-sources-failure page state as data.
- `fault-deny.json`, `fault-proxy.log` — the injected failures and every refused CONNECT.

## Gate (task 6.1)

`pnpm validate` was run once on the clean lane revision (branch
`lane-add-dependencies-dashboard`) after the formatter fix above. It exited 1 at `pnpm check`
because `pnpm test` failed; it therefore did not reach the later validators, which were run
individually afterwards. `pnpm validate` runs `pnpm check` (typecheck, lint, build, test),
`gen:check`, `validate:repo`, `validate:composition`, and `validate:installer`.

| Step                      | Result                                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------------------ |
| `pnpm typecheck`          | 0 — clean                                                                                              |
| `pnpm lint`               | 0 — 28 warnings, 74 infos, none in `plugin-dependencies`                                              |
| `pnpm build`              | 0 — 27 workspace packages, 8 client bundles, no generated drift                                       |
| `pnpm gen:check`          | 0 — 844 generated files match                                                                          |
| `pnpm test`               | 1 — 4 failed files, 6 failed tests of 5,493 (5,471 passed, 16 skipped), 815.75 s                        |
| `pnpm validate:repo`      | 0 — 1,886 files scanned, 27 plugin packages, `AGENTS.md` 15,980/16,000 bytes, no problems             |
| `pnpm validate:composition` | 0 — setup bundle composes on DSH 0.2.2-rc.2                                                          |
| `pnpm validate:installer` | 0 — `install.ps1` enables the setup on DSH 0.2.2-rc.2                                                  |

All six failing tests are in `packages/plugin-workflows`, outside this change. Isolated reruns:

| Test                                                                                  | Full suite             | Isolated rerun                                                       |
| ------------------------------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------- |
| `journal.test.ts` "publishes workspace health on boot and on every event"              | timed out after 20 s   | first file run timed out; single-test run and a second file run passed (31/31, 3.64 s) |
| `recovery-completion.test.ts` "does not reuse a stored blocked step for a discarded-input ERROR" | timed out after 62 s | file passed (23/23)                                                  |
| `host-wiring.test.ts` "suppresses a new run when open runs reach maxRuns"              | timed out after 24 s   | `-t` run passed                                                      |
| `host-wiring.test.ts` "starts a review at the run limit and still suppresses a non-review run" | timed out after 33 s | `-t` run passed                                                    |
| `review-host.test.ts` "reopens the covered section tasks on a section FINDINGS"        | timed out after 71 s   | `-t` run passed                                                      |
| `review-host.test.ts` "supersedes a verdict-less interrupted round with one fresh reviewer" | assertion failed  | still fails in isolation (`expected 'interrupted' to be 'cancelled'`); this is the known repo-wide failure recorded in `docs/openspec-status.md` |

The lane's own suites are green: `packages/plugin-dependencies/test` (all 12 files) and the
touched root `scripts/test/dependencies.test.ts` pass in the full run. The gate is red only on the
pre-existing `packages/plugin-workflows` failures above.

The lane also fixed a pre-existing formatter failure in `docs/openspec-status.md` (stray control
characters from `bdf3f0af` that made `pnpm lint` exit 1 on the clean revision, hitting the same file
the formatter had already flagged). That is the only change outside the dependency package and its
evidence; it is a byte-for-byte replacement of the corrupted letters (`add`, `build`,
`validate:repo`, `validate:composition`, `fix`) and leaves the prose unchanged.

