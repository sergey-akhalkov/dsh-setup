# Tasks

## 1. Native review path and adapter projection (lane 1, owns `packages/plugin-codex-subagent/lib/**`, `packages/plugin-codex-subagent/test/**`, `packages/plugin-codex-subagent/package.json`, `packages/plugin-codex-subagent/README.md`, `packages/plugin-codex-subagent/NOTICE`, `packages/plugin-codex-subagent/locale/**`)

- [x] 1.1 Project the `codex-cli` transcript as a reasoning block and the selected final answer as the text block; verify package stream tests assert the split, the workflows review runner's text and the live settlement notice contain the answer only, and a transcript with extra fenced blocks still yields one parseable verdict.
- [x] 1.2 Delete the external provider class, target-option mapping, review-thread store, review-key parsing, and both provider registrations from `packages/plugin-codex-subagent/lib/**`, keeping discovery/status/wire/adapter/tools; verify `apply` registers no subagent provider and the package discovery/status/adapter/tool tests pass.
- [x] 1.3 Update the package README, NOTICE, description and fork rebase procedure for the removed providers, and add a guard test that loading the plugin registers no `codex-subagent`/`codex-subagent-write` provider; verify `pnpm exec vitest run packages/plugin-codex-subagent/test` passes and no package doc claims an external provider.
- [x] 1.4 Port the authenticated and isolated signed-out cases from `test/live-acceptance.manual.ts` to the registered `codex-cli` adapter or native child, remove the external review-thread case (its replacement is the two-round unit harness), and verify the manual suite runs.

## 2. Shipped reviewer default, per-unit role reuse, and generated setup (lane 2, owns `packages/plugin-workflows/src/host/**`, `packages/plugin-workflows/test/**`, `packages/setup/**`, `scripts/validate-composition.ts`, `scripts/test/setup-release.test.ts`)

- [x] 2.1 Set `reviewers.codex` in `packages/setup/defaults.yml` to `spawn` with `agentOptions.provider: codex-cli` plus `gpt-6.2-astra`/`xhigh`/`fallback: flash`; run `pnpm gen`; verify the generated patch and vendored tree match and `pnpm gen:check` passes.
- [x] 2.2 Update `scripts/validate-composition.ts` and `scripts/test/setup-release.test.ts` for the new reviewer shape; verify both checks pass and no `codex-subagent` provider expectation remains.
- [x] 2.3 Add a workflows reviewer-resolution test for `spawn` plus `agentOptions.provider`; verify the reviewer and host-wiring suites pass.
- [x] 2.4 Add the per-unit role store and continuation seam: key by review unit, reviewer identity, and owning root; store child id/name/cwd, owning root, reviewer fingerprint, and the validated child-to-thread entry; start the first round with parent delivery, continue later rounds and await the next settlement, preserve/restore the adapter thread entry across snapshot cleanup, start a fresh child on a changed fingerprint/other root/missing state (recovering the catalog child or allocating an unused name), interrupt on abort, and cold-resume; verify tests cover reuse with cleanup, different-unit parallelism, reviewer change, ownership, missing state, and abort.
- [x] 2.5 Prove one unit's later round reuses the same child id and Codex thread with no new row, while different units keep separate children and run in parallel; verify the runner/scheduler tests assert both.

## 3. Documentation and acceptance harnesses (lane 3, owns `docs/**`, `README.md`, `packages/plugin-workflows/test/live-review.manual.ts`, `scripts/manual/**`)

- [x] 3.1 Rewrite `docs/codex-subagent.md` for the single native path (no external provider, no write path, visible reviews, per-unit reusable reviewer children); verify the rendered commands match the package behavior and no machine path or credential is committed.
- [x] 3.2 Update `docs/workflows.md`, `docs/review-approval.md`, `docs/contributing.md`, `docs/install.md`, `docs/plugins.md` and `README.md` for the single path, per-unit role reuse, and the profile-override migration; verify a grep of tracked non-archive docs finds no external Codex review executor, fresh-thread claim, or write-provider claim.
- [x] 3.3 Rewrite `packages/plugin-workflows/test/live-review.manual.ts` (and the manual vitest config if needed) to start reviews through the new default and assert the `spawn`/`codex-cli` child, the PASS record `target.provider: spawn`, the answer-only notice, two rounds of one unit reusing one child/thread across cleanup, and a different unit with its own child; verify `scripts/manual/accept-codex-route.mjs` still passes.

## 4. Integration verification (lane 4, integration-only checks across the owned paths)

- [x] 4.1 Run the narrow suites (`pnpm exec vitest run packages/plugin-codex-subagent/test`, the workflows reviewer/host-wiring/role suites), `pnpm typecheck` and `pnpm build`; verify all pass.
- [x] 4.2 Run `pnpm gen`, `pnpm gen:check`, `pnpm validate:repo` and `pnpm validate:composition`; verify zero drift and no stale provider expectation.
- [x] 4.3 Run the rewritten live review harness on the owner's Codex login and record the unit child route/provider, two rounds on one child id/thread across cleanup, a parallel unit on its own child, the PASS record with `target.provider: spawn`, and the compact notice; if login/network is unavailable, record the owner-gated deviation instead of claiming PASS.
- [ ] 4.4 Run `pnpm reviews:check --change remove-external-codex-provider` and `openspec validate remove-external-codex-provider --strict`; verify both pass before archive.

## Workflow follow-up

- Sync the delta specs into `openspec/specs/codex-subagent`, `openspec/specs/codex-model-provider` and `openspec/specs/workflows`, update the `codex-subagent` Purpose, and archive after every checked task has a task-review `PASS`.
- Update any machine-local profile override that still names `codex-subagent` or `codex-subagent-write` when the new build lands.
