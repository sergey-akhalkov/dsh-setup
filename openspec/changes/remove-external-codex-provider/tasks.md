# Tasks

## 1. Native review path and adapter projection

- [ ] 1.1 Project the `codex-cli` transcript as a reasoning block and the selected final answer as the text block; verify package stream tests assert the split, the captured result and settlement notice contain the answer only, and a transcript with extra fenced blocks still yields one parseable verdict.
- [ ] 1.2 Delete the external provider class, target-option mapping, review-thread store, review-key parsing, and both provider registrations from `packages/plugin-codex-subagent/lib/**`, keeping discovery/status/wire/adapter/tools; verify `apply` registers no subagent provider and the package discovery/status/adapter/tool tests pass.
- [ ] 1.3 Update the package README, NOTICE, description and fork rebase procedure for the removed providers, and add a guard test that loading the plugin registers no `codex-subagent`/`codex-subagent-write` provider; verify `pnpm exec vitest run packages/plugin-codex-subagent/test` passes and no package doc claims an external provider.
- [ ] 1.4 Remove the provider/review-thread tests and the external-provider path from `test/live-acceptance.manual.ts`; verify the remaining manual adapter checks run and the removed coverage is named in the package README.

## 2. Shipped reviewer default and generated setup

- [ ] 2.1 Set `reviewers.codex` in `packages/setup/defaults.yml` to `spawn` with `agentOptions.provider: codex-cli` plus `gpt-6.2-astra`/`xhigh`/`fallback: flash`; run `pnpm gen`; verify the generated patch and vendored tree match and `pnpm gen:check` passes.
- [ ] 2.2 Update `scripts/validate-composition.ts` and `scripts/test/setup-release.test.ts` for the new reviewer shape; verify both checks pass and no `codex-subagent` provider expectation remains.
- [ ] 2.3 Add a workflows reviewer-resolution test for `spawn` plus `agentOptions.provider` and confirm `packages/plugin-workflows` source is otherwise unchanged; verify the reviewer and host-wiring suites pass.

## 3. Documentation and acceptance harnesses

- [ ] 3.1 Rewrite `docs/codex-subagent.md` for the single native path (no external provider, no write path, visible reviews, provider-dependent thread continuity); verify the rendered commands match the package behavior and no machine path or credential is committed.
- [ ] 3.2 Update `docs/workflows.md`, `docs/review-approval.md`, `docs/contributing.md`, `docs/install.md`, `docs/plugins.md` and `README.md` for the single path and the profile-override migration; verify a grep of tracked non-archive docs finds no external Codex review executor or write-provider claim.
- [ ] 3.3 Rewrite `packages/plugin-workflows/test/live-review.manual.ts` (and the manual vitest config if needed) to start a review through the new default and assert the `spawn`/`codex-cli` child, the PASS record `target.provider: spawn`, and the answer-only notice; verify `scripts/manual/accept-codex-route.mjs` still passes.

## 4. Integration verification

- [ ] 4.1 Run the narrow suites (`pnpm exec vitest run packages/plugin-codex-subagent/test`, the workflows reviewer/host-wiring suites), `pnpm typecheck` and `pnpm build`; verify all pass.
- [ ] 4.2 Run `pnpm gen`, `pnpm gen:check`, `pnpm validate:repo` and `pnpm validate:composition`; verify zero drift and no stale provider expectation.
- [ ] 4.3 Run the rewritten live review harness on the owner's Codex login and record the child route/provider, the PASS record with `target.provider: spawn`, and the compact notice; if login/network is unavailable, record the owner-gated deviation instead of claiming PASS.
- [ ] 4.4 Run `pnpm reviews:check --change remove-external-codex-provider` and `openspec validate remove-external-codex-provider --strict`; verify both pass before archive.

## Workflow follow-up

- Sync the delta specs into `openspec/specs/codex-subagent`, `openspec/specs/codex-model-provider` and `openspec/specs/workflows`, update the `codex-subagent` Purpose, and archive after every checked task has a task-review `PASS`.
- Update any machine-local profile override that still names `codex-subagent` or `codex-subagent-write` when the new build lands.
