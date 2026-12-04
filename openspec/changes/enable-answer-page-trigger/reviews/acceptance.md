# Acceptance evidence — enable-answer-page-trigger

## Task 4.3 — dev-host live acceptance (2026-12-04)

- The always-on section is in the assembled prompt of the dev-host session: the "Answer pages" section
  appears in this session's system prompt (the "Default prompt" scenario observed live).
- A complex explanation with no page request rendered one page at
  `.tmp/answers/enable-answer-page-trigger.html` through the bundled CLI: `AM_NO_UPDATE_CHECK=1`,
  `AM_HOME` under `.tmp/answers/.am`, `-o` in the workspace, `--no-open`. The output was
  `4 panels · flow×1 · STE ✓ 0 warnings`; `present` supplies the card and the reply ends with the link.
- The simple-answer exclusions and the "stop answer pages" suspension are asserted by the registered
  section text in the provider and budget tests. `alwaysOn: false` registers no section (provider test).
- The live render boundary was observed: `~/.answer-me-with-html` is absent, no
  `answer-me-with-html*` directory exists in the system temporary folder, and the renderer state
  stays under `.tmp/answers/.am` beside the page.
- An explicit request for a page rendered the same draft to
  `.tmp/answers/enable-answer-page-trigger-requested.html` (4 panels, flow, STE 0 warnings), so the
  Requested page scenario has its own observation.
- The one-line fact, diff-only reply and "stop answer pages" turns were not observed in a real user
  session. The registered section text and the provider/budget tests assert those exclusions and the
  stop phrase; a live user turn remains the strongest additional evidence.
- A profile-level `alwaysOn: false` and a disabled row were not exercised live: changing the dev
  profile needs a host restart, which this session must not perform, and the DSH CLI is not available
  in this shell (`DSH_CLI` empty, no `dsh` on PATH) for a throwaway `DSH_HOME`. The provider test
  covers `alwaysOn: false` (the skill still registers) and the setup composition/validation covers
  the disabled row and the mounted section. The live desktop profile was not touched.

## Task 4.4 — final diff vs delta specs

| Requirement / scenario | Evidence |
| --- | --- |
| answer-pages: Always-on trigger section (default prompt, opt-out) | provider test + live prompt section; `alwaysOn: false` covered by the provider test |
| answer-pages: Section suspension and upstream boundary | budget test (stop phrase; the registered section omits `[answer-me-with-html always-on]`) |
| answer-pages: Requested page | explicit render above |
| answer-pages: Proactive page | the live unrequested render above |
| answer-pages: Simple answer stays text | registered section text and provider/budget assertions (no live user turn yet) |
| session-guidance: Bounded prompt cost (150) | budget test 592 B / 148 tokens; docs state the measured size |
| setup row mounts the section | defaults.yml + generated patch + validate:composition |
| AGENTS.md `.tmp/answers/` exception | validate:repo, 15,998/16,000 bytes |

Stale-term scan: the answer-page sections in `docs/plugins.md`, `docs/answer-pages.md`, `README.md`,
`packages/plugin-answer-page/locale/en.json` contain none of "No always-on mode", "pure code answers",
"no always-on section", "No per-step cost"; the remaining hits are other plugins' sections or
intentional negation assertions.

## Task 4.2 — full gate evidence

- The change's own suites are green: plugin-answer-page 13/13; validate:repo no problems;
  validate:composition and validate:installer; gen:check 844/844; typecheck, lint, build.
- The unmitigated full gate failed only in unrelated workflows/goal-continuity suites; the failures
  changed per run (run 1: 5; run 2: 3 different) and the isolated retry passed 286/287, with the one
  remaining failure the host-wiring disposal/resume race.
- The documented loaded-host mitigation `pnpm check --maxWorkers=1` (docs/releasing.md:36-37) passed
  with exit 0 after the workflows disposal/resume race fix (commit `50fc0ce`).
- The validators passed on the same tree: `validate:repo` (no problems; AGENTS.md 15,998/16,000),
  `validate:composition`, `validate:installer`, and `openspec validate --strict`.
