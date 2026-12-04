# Tasks

Single serial chain: the plugin text and tests are the input for the rebuilt `lib/**`, the generated
setup tree, and the docs; the lead owns every group and no independent lane exists.

## 1. Trigger section, policy, and plugin tests (owns `packages/plugin-answer-page/src/host/index.ts`, `packages/plugin-answer-page/test/**`, `packages/plugin-answer-page/package.json`, `pnpm-lock.yaml`)

- [x] 1.1 Add `@deepseek-ai/dsh-system-prompt` `0.2.2-rc.2` to the package `devDependencies` (the same
      version the RTK and Serena plugins use), update the package description to name the trigger
      section, run `pnpm install`, and verify the lockfile changes only by that existing prompt-package
      entry.
- [x] 1.2 In `src/host/index.ts`, set `inject = ['skills', 'systemPrompt']`; add the
      `dsh-studio:answer-page` name, order 140, and literal section text from `design.md`; add
      `BundleConfig { alwaysOn?: boolean }`; register the section in `apply` unless `alwaysOn === false`;
      keep `registerAnswerPage` skill-only. Verify the section object shape (`name`, `order`,
      `interpolate: false`) through the provider test.
- [x] 1.3 Update the catalog description and the adapter policy phrase per `design.md` (drop "No
      always-on mode"; use "a code-change reply that is only a diff"), and update the provider test to
      assert the new description, the default section, the `alwaysOn: false` behavior, and the adapter
      phrases; remove the "No always-on mode" and "pure code answer" pins. Verify the provider test
      passes.
- [x] 1.4 Add `test/budget.test.ts`: render the registered section and verify it is at most 150
      estimated tokens (600 bytes), contains the trigger terms, `present`, the page link, the exclusions,
      and "stop answer pages". Verify the budget test passes and fails if the text grows past the budget.
- [x] 1.5 Run `pnpm build` and
      `pnpm exec vitest run packages/plugin-answer-page/test/skill-provider.test.ts packages/plugin-answer-page/test/budget.test.ts`;
      verify both suites pass.

## 2. Documentation and market metadata (owns `docs/plugins.md`, `docs/answer-pages.md`, `README.md`, `packages/plugin-answer-page/locale/en.json`)

- [x] 2.1 Update the Answer pages section of `docs/plugins.md`: one skill plus one short always-on
      section, the `alwaysOn` switch, and the 150 estimated-token budget; remove the "ships no
      always-on section"/"no configuration" claims only from that section. Verify no stale claim
      remains there and the surrounding plugin descriptions are untouched.
- [x] 2.2 Update `docs/answer-pages.md`: "What the plugin ships" (two contributions), "When a page is
      produced" (section trigger, exclusions, suspension), "Where the page goes" (`.tmp/answers/`),
      "Install, remove, and override" (`alwaysOn: false` versus disabling the row), and "Limits" (the
      budget). Verify every relative link resolves and the file's `No per-step cost`/on-demand-only
      wording is gone.
- [x] 2.3 Update the `@dsh-studio/plugin-answer-page` row in `README.md` and
      `packages/plugin-answer-page/locale/en.json`: the proactive trigger section, the new exclusion,
      and the budget, keeping the upstream attribution. Verify the JSON parses with `node -e` and the
      attribution fields (project, author, version, license, source link) are intact.
- [x] 2.4 Run `pnpm exec biome check --write` on the touched Markdown/JSON files and `pnpm lint`;
      verify no stale "No always-on mode", "pure code answers", "no always-on section", or "No
      per-step cost" remains in the answer-page sections.

## 3. Setup metadata and generated artifacts (owns `packages/setup/defaults.yml`, `packages/setup/cordis.patch.yml`, `packages/setup/node_modules/@dsh-studio/plugin-answer-page/**`, `packages/plugin-answer-page/lib/**`)

- [x] 3.1 Add `mounted.section: "dsh-studio:answer-page"` to the `answer-page` row of
      `packages/setup/defaults.yml` and update its trigger text; verify the row stays a single
      `kind: guidance` row with no config object.
- [x] 3.2 Run `pnpm build` and `pnpm gen`; commit the rebuilt `packages/plugin-answer-page/lib/**` and
      the regenerated setup patch and vendored package; verify `pnpm build && git diff --exit-code` and
      `pnpm gen:check` both exit 0.
- [x] 3.3 Inspect the generated vendored `lib/index.js` and `locale/en.json` for the section text and
      the new description, and the setup patch row for the section mount; verify the package's tracked
      file list and the setup tree have no drift.

## 4. AGENTS.md and integration verification (owns `AGENTS.md`, the gate, and the acceptance record)

- [ ] 4.1 Add the `.tmp/answers/` exception to the owner-file bullet in `AGENTS.md` and trim the same
      bullet; verify `pnpm validate:repo` reports `AGENTS.md` at or below 16,000 bytes and
      `pnpm exec vitest run scripts/test/instruction-budget.test.ts` passes.
- [ ] 4.2 Run the full gate after the edits: `pnpm check`, `pnpm validate:repo`,
      `pnpm validate:composition`, `pnpm validate:installer`, and
      `openspec validate enable-answer-page-trigger --strict`; all exit 0. `pnpm check` does not run
      `gen:check`, which task 3.2 covers.
- [ ] 4.3 Run the local live acceptance in a throwaway `DSH_HOME` or the dev host (never the live
      desktop profile): ask an unrequested complex explanation and confirm one page under
      `.tmp/answers/`, the `present` card, and a short reply link with no home/temp writes; ask a
      one-line fact and a pure diff and confirm no page; set `alwaysOn: false` and confirm no section
      while the skill still loads on request; disable the row and confirm neither; say "stop answer
      pages" and confirm the agent stops rendering. Record the observations in the change's acceptance
      notes.
- [ ] 4.4 Review the final diff against the delta specs: every requirement and scenario has a matching
      test or an acceptance observation, and no stale policy claim remains in the touched files.

## Workflow follow-up

- Run `pnpm reviews:check --change enable-answer-page-trigger` after implementation; every checked task
  needs a committed task-review `PASS` before archiving, and `pnpm reviews:check --all` runs before a
  release.
- Archive after the review gate and sync the `answer-pages` and `session-guidance` deltas into the main
  specs.
- Release through the normal flow and update the installed profile; the owner requests the release.
- The intake's spec review and owner approval happen before implementation starts.
