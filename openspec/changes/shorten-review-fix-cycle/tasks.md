# Tasks

Work-level constraint: group 1 owns the shipped contract text and its two tests, group 2 owns the
contributor documentation, and group 3 owns the measurement script and the three dominant suites. Group 4
is the serial repository gate: it depends on every earlier group because the asset change regenerates the
setup bundle.

## 1. Contract text and its tests — `packages/plugin-working-principles/assets/working-principles/contract.md`, `packages/plugin-working-principles/test/prompt.test.ts`, `packages/plugin-working-principles/test/budget.test.ts`

- [ ] 1.1 Add the wait bound and the verification-cost rule to the working contract, replacing redundant wording so the registered section stays at or under its 6 000-byte limit; verify `pnpm exec vitest run packages/plugin-working-principles/test` passes and the budget assertion reports the measured size.
- [ ] 1.2 Assert both rules in the assembled prompt from the rendering test, not from raw Markdown; verify each new assertion fails when its sentence is removed from `contract.md`.
- [ ] 1.3 Make the budget test measure the registered section with the largest provider value rather than the shortest rendering, and state the measured number in the assertion message; verify the test fails when the section grows past the limit at that value.

## 2. Contributor gate documentation — `AGENTS.md`, `docs/contributing.md`

- [ ] 2.1 State the split in both the first-commands section and the CI-gate section: a narrow check for the touched scope on an intermediate commit, one full `pnpm check` before a lane is handed to review, and CI as the repetition; verify the two files say the same thing and `pnpm lint:fix` leaves them formatted.
- [ ] 2.2 Record the measured baseline beside the commands reference — one review run, one fix handoff, and the three dominant suite runtimes — with the note that they come from one Windows session; verify `pnpm validate:repo` passes and no absolute machine path enters the tracked file.

## 3. Bounded verification — `scripts/`, `packages/plugin-worktrees/test/git.test.ts`, `packages/plugin-workflows/test/host-wiring.test.ts`, `packages/plugin-goal-continuity/test/lane-gate.test.ts`

- [ ] 3.1 Add the per-file runtime reporter as a script that runs one test directory and prints seconds per file, slowest first; verify it reports the files of a named directory and exits non-zero only above the configured budget.
- [ ] 3.2 Measure `git.test.ts`, `host-wiring.test.ts`, and `lane-gate.test.ts` and record the baseline in the script's documentation; verify a second run reproduces each number within the documented tolerance.
- [ ] 3.3 Cut the dominating fixture cost in `git.test.ts` — repeated temporary repository and checkout creation — without dropping an assertion; verify the file's assertion set is unchanged and its runtime falls under the configured budget.
- [ ] 3.4 Cut the same cost in `host-wiring.test.ts` and `lane-gate.test.ts`; verify each file keeps its current pass/fail set and falls under the budget.
- [ ] 3.5 Give the per-file budget a documented configured default in the script and set it from the group-3 measurement; verify the documented value drives the exit status instead of a constant in the code.

## 4. Repository gate (serial) — `packages/setup/**`, `pnpm-lock.yaml`

- [ ] 4.1 Run `pnpm build`, `pnpm gen`, `pnpm check`, `pnpm gen:check`, `git diff --exit-code`, and `pnpm validate:repo`; verify every command exits 0 and the regenerated vendored contract asset is committed.

## Workflow follow-up

- Run `pnpm reviews:check --change shorten-review-fix-cycle` and obtain a task-review `PASS` for every checked task before archiving.
- Archive the change, then release per `docs/releasing.md`; the owner's standing rule releases an archived change in the same turn.
- This change fixes no GitHub issue, so no `pnpm issues:close` step applies.
