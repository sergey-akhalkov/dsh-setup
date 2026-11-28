# Tasks

Work-level constraint: group 1 owns the shipped contract text and its two tests, group 2 owns the
contributor documentation and the documented narrow command, and group 3 owns the measurement script and
the three dominant suites. Group 4 is the serial repository gate: it owns `packages/setup/**` and depends
on every earlier group because the contract asset change regenerates the vendored bundle.

## 1. Contract text and its tests — `packages/plugin-working-principles/assets/working-principles/contract.md`, `packages/plugin-working-principles/test/prompt.test.ts`, `packages/plugin-working-principles/test/budget.test.ts`

- [ ] 1.1 Add the wait bound, the verification-cost rule, the configured-command precedence, and the gate lifetime to the working contract by replacing redundant wording, not by raising the budget: the measured file is 5 817 bytes against a derived ceiling near 6 000 bytes including the footer, and the four rules need roughly 330 bytes. Cut first; touch `BUDGET_TOKENS` only if a cut pass cannot fit them, and state the new cost in the commit message. Verify `pnpm exec vitest run packages/plugin-working-principles/test` passes and the budget assertion reports the measured size.
- [ ] 1.2 Assert each new rule in the assembled prompt from the rendering test, not from raw Markdown; verify every new assertion fails when its sentence is removed from `contract.md`.
- [ ] 1.3 Make the budget test measure the registered section with the largest provider value rather than the shortest rendering, and state the measured number in the assertion message; verify the test fails when the section grows past the limit at that value.

## 2. Contributor gate documentation — `AGENTS.md`, `docs/contributing.md`

- [ ] 2.1 State the split in both the first-commands section and the CI-gate section: a narrow check for the touched scope on an intermediate commit, one full `pnpm check` before a lane handoff on a revised worktree, and the real CI triggers (push to `main`, pull request, manual dispatch — a lane branch without a pull request gets no run); verify the two files say the same thing and `pnpm lint:fix` leaves them formatted.
- [ ] 2.2 Name the runtime reporter as the documented narrow check for a change touching `packages/plugin-worktrees/test/git.test.ts`, `packages/plugin-workflows/test/host-wiring.test.ts`, or `packages/plugin-goal-continuity/test/lane-gate.test.ts`; verify the commands reference names that command and `pnpm validate:repo` passes.
- [ ] 2.3 Record the measured baseline beside the commands reference — one review run, one fix handoff, and the three dominant suite runtimes — with the note that they come from one Windows session; verify `pnpm validate:repo` passes and no absolute machine path enters the tracked file.

## 3. Bounded verification — `scripts/`, `packages/plugin-worktrees/test/git.test.ts`, `packages/plugin-workflows/test/host-wiring.test.ts`, `packages/plugin-goal-continuity/test/lane-gate.test.ts`

- [ ] 3.1 Add the per-file runtime reporter as a script that runs one test directory and prints seconds per file, slowest first; verify it succeeds only when Vitest exited 0, the requested files were measured, and every file is under the configured budget, and verify a fast failing suite, an empty selection, and an over-budget passing suite each exit non-zero.
- [ ] 3.2 Measure `git.test.ts`, `host-wiring.test.ts`, and `lane-gate.test.ts` and record the baseline in the script's documentation; verify a second run reproduces each number within the documented tolerance.
- [ ] 3.3 Cut the dominating fixture cost in `git.test.ts` — repeated temporary repository and checkout creation — without dropping an assertion; verify the file's assertion set is unchanged and its runtime falls under the configured budget.
- [ ] 3.4 Cut the same cost in `host-wiring.test.ts` and `lane-gate.test.ts`; verify each file keeps its current pass/fail set and falls under the budget.
- [ ] 3.5 Give the per-file budget a documented configured default in the script and set it from the group-3 measurement; verify the documented value drives the exit status instead of a constant in the code.

## 4. Repository gate (serial, resource:setup-generation) — `packages/setup/**`, `pnpm-lock.yaml`

- [ ] 4.1 Run `pnpm build`, `pnpm gen`, `pnpm check`, `pnpm gen:check`, `git diff --exit-code`, and `pnpm validate:repo`; verify every command exits 0 and the regenerated vendored contract asset is committed.

### Workflow follow-up

- Run `pnpm reviews:check --change shorten-review-fix-cycle` and obtain a task-review `PASS` for every checked task before archiving.
- Archive the change, then release per `docs/releasing.md`; the owner's standing rule releases an archived change in the same turn.
- This change fixes no GitHub issue, so no `pnpm issues:close` step applies.
