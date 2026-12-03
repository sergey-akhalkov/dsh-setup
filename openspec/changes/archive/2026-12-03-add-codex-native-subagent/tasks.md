# Tasks

Work-level single lane: the visible tool, the adapter, and the thread store share the handwritten
fork file `packages/plugin-codex-subagent/lib/index.js`, and the setup's vendored copy is generated
from it. No parallel lanes are planned.

## 1. Contract probes and fixtures — packages/plugin-codex-subagent/test/**

- [x] 1.1 Probe the pinned `codex app-server` for turn usage fields and record the exact mapping in a
  test fixture; verify by rerunning the probe and matching the fixture fields.
- [x] 1.2 Probe the hidden exact route with the host-level acceptance (a real spawn child on the real
  DSH host, not the mocked manual harness). The hidden route is a hard gate: if the child cannot start
  from the unlisted `codex-cli` route, stop the change and return to the proposal/spec; do not add a
  public model entry. Verify the acceptance starts the native child and records the route result.
- [x] 1.3 Add adapter contract fixtures for the `codex-cli` provider id, empty public catalog, exact
  model resolution, default `codex-default` sentinel, and zero-retry policy; verify with the package's
  narrow test command.

## 2. Codex LLM adapter and app-server runner — packages/plugin-codex-subagent/lib/index.js

- [x] 2.1 Implement the `codex-cli` adapter registration, provider metadata, empty model catalog,
  exact model resolution, default sentinel, and zero-retry policy. Add `llm` to the plugin `inject`
  and an `llm.registerAdapter` stub to the package test context; verify the adapter unit tests pass.
- [x] 2.2 Implement CLI discovery, `--version` validation, app-server spawn, initialize/initialized,
  persistent thread start/resume, and turn start; verify against the fake app-server tests, including
  that `thread/start` and `thread/resume` carry the fixed read-only sandbox and the fixed approval
  parameters.
- [x] 2.3 Implement the notification projection for assistant messages, command executions, file
  changes, and available reasoning into one text stream with the existing final-answer selection
  (latest final, else latest partial, else latest unphased; a blank selected answer fails the turn).
  Verify a golden transcript test covers commands, a file change, the final answer, and a blank-final
  failure, plus a stream-level assertion that the adapter emits only text, usage, and finish chunks and
  no `tool-call-delta` or tool block for a command/file item.
- [x] 2.4 Implement usage mapping and terminal finish mapping for completed, max-tokens, interrupted,
  failed, and protocol/process failure; verify fixtures cover every mapping and omit usage when
  absent.
- [x] 2.5 Implement abort handling, app-server disposal, and no-orphan settlement; verify a test that
  aborts mid-turn sees the interrupt/disposal and no live child process.

## 3. Visible native child — packages/plugin-codex-subagent/lib/index.js, packages/plugin-codex-subagent/test/**

- [x] 3.1 Change `codex_subagent` to start a `provider: 'spawn'` child and pass `agentOptions` with
  `provider: 'codex-cli'`, the row model or the documented `codex-default` sentinel, and
  `reasoningEffort` only when the row configures it, plus `delivery: 'parent'` and the parent
  label/name/cwd. The route change clears the parent's DSH effort. Verify the tool test asserts the
  full activation spec (the spawn backend plus the Codex LLM route) for both the shipped default row
  (no model/effort) and a configured row.
- [x] 3.2 Update the tool description and locale copy to name the native child, the Codex model route,
  the default route behavior, the read-only sandbox, and the text transcript. Remove the stale
  `delegate` patch-rule wording and name the external `codex-subagent-write` provider and an isolated
  worktree for write work. Verify the documented text matches the tool schema test.
- [x] 3.3 Verify the external `codex-subagent`/`codex-subagent-write` providers and the status tool
  are unchanged; run their existing tests and the external review-path assertions.

## 4. Lifecycle, thread store, and follow-ups — packages/plugin-codex-subagent/lib/index.js, packages/plugin-codex-subagent/test/**

- [x] 4.1 Implement the child-keyed thread store with atomic writes, missing/malformed handling, and
  stale-entry replacement; verify tests cover missing, malformed, mismatched, and valid entries.
- [x] 4.2 Implement follow-up and cold-resume behavior: resume a matching thread; start a fresh
  persistent thread for a missing or mismatched stored entry; fail the turn on a live resume or
  protocol failure; never resume another child's thread. Verify tests cover all three paths.
- [x] 4.3 Verify a failed turn starts no second Codex turn and surfaces the child failure; run the
  zero-retry test and assert exactly one spawn.
- [x] 4.4 Verify two visible children get separate app-server processes and thread entries, and that
  disposing one child does not disturb the other; run the concurrency test.
- [x] 4.5 Add the `llm`, `sessions`, and `workingDirectory` injects and the `@deepseek-ai/dsh-session`
  plus `@deepseek-ai/dsh-working-directory` peer/dev dependencies; resolve the child's effective
  working directory with `ctx.workingDirectory.get(childSession)` for thread start/resume and the
  store match. Verify a real spawn child with a non-default cwd asserts the Codex `thread/start` cwd,
  and a missing/unusable cwd fails before spawn.

## 5. Documentation, fork record, and acceptance — docs/codex-subagent.md, packages/plugin-codex-subagent/README.md, packages/plugin-codex-subagent/NOTICE

- [x] 5.1 Update the package README and NOTICE local-change record for the adapter, the visible tool,
  the thread store, the `sessions` and `workingDirectory` dependencies, and the rebase procedure;
  remove any stale `delegate` patch-rule wording and name the external `codex-subagent-write`
  provider with an isolated worktree for write work. Verify the documented commands and the fork
  record are accurate and `pnpm validate:repo` passes.
- [x] 5.2 Update `docs/codex-subagent.md` with the native visible child, the complete/default route,
  the text transcript, the root-picker boundary, the Codex-owned permissions, the ignored DSH
  prompt/tools, the conditional usage, and the external review/write paths. Remove any stale
  `delegate` patch-rule wording and name the external `codex-subagent-write` provider with an
  isolated worktree for write work. Verify the doc is accurate and `pnpm validate:repo` passes.
- [ ] 5.3 Add a host-level acceptance (throwaway `DSH_HOME` with a fake change, or the dev host) that
  starts a real spawn child and observes the native catalog row, running/completed status, duration,
  Stop, and cold resume. Keep the manual Codex harness for the adapter-level turn, usage,
  authentication, and abort; document both acceptance paths. Verify the host acceptance records the
  native observations and the manual harness records the adapter observations.

## 6. Integration and acceptance — packages/setup/node_modules/@dsh-setup/plugin-codex-subagent/**, repo gates

- [x] 6.1 Run the package's narrow test suite and the external review-path tests; verify every test
  passes.
- [ ] 6.2 Run the manual live acceptance against the bundled Codex with the owner's login; verify the
  child starts, the transcript renders the final answer, the parent notice arrives, Stop disposes the
  process, a read-only write attempt is refused, and a follow-up resumes or starts a thread as
  designed.
- [ ] 6.3 Run the host-level acceptance from a throwaway `DSH_HOME` with a fake change; verify the
  native catalog row, running/completed status, duration, Stop, and cold resume on the real subagent
  service.
- [x] 6.4 Regenerate the setup's vendored copy and run `pnpm gen:check`, `pnpm validate:repo`, and
  `pnpm validate`; verify the generated/vendored diff matches and the validators pass.
- [ ] 6.5 Run the full `pnpm check`; verify typecheck, lint, build, and tests pass.
- [ ] 6.6 Check the root Session model picker and `/model` for the absence of Codex; verify the
  visible child remains openable with native status, duration, and token usage when reported.
- [x] 6.7 Scan the thread store, logs, and changed tracked files for credentials or API keys; verify
  none are present and the child transcript sensitivity is documented.

## Workflow follow-up

- Sync the `codex-subagent` and `codex-model-provider` deltas into `openspec/specs/` after the
  implementation lands.
- Run `pnpm reviews:check --change add-codex-native-subagent` before archiving; every checked task
  needs a current task-review PASS.
- Archive the change after the spec review, task reviews, and the owner's approval are current.

## Evidence (2026-12-03)

- Package suite: `pnpm exec vitest run packages/plugin-codex-subagent/test` 80/80; workflows acceptance 2/2.
- Typecheck, build, biome on touched files: green.
- Vendored copy regenerated with `pnpm gen`; `gen:check` 844 match; `validate:repo`, `validate:composition`, `validate:installer` green.
- Usage mapping pinned from the bundled codex 0.170.0 schema: `thread/tokenUsage/updated` with disjoint DSH fields (uncached input = input - cached - cache-write).
- Thread store record carries sessionId, threadId, cwd, sandbox, model, effort, timestamp; no credentials, prompts, or tokens.
- Remaining owner-gated acceptance: 1.2/5.3/6.2/6.3/6.6 (live host and Codex login) and 6.5 (full check; documented load flakes).

- Host gate 1.2 PASS (2026-12-03, DSH 0.2.2-rc.5, Codex 0.170.0, throwaway DSH_HOME): child ssistant/message source {provider: codex-cli, model: codex-default}, completed turn, usage reported, thread store written, catalog row continuable; harness scripts/manual/accept-codex-route.mjs, report .tmp/accept-codex-route/host-acceptance-report.json. Stop/cold-resume UI observations for 5.3/6.3 remain open.
