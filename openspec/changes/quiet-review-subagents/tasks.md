# Tasks

One serial lane: the delivery switch, the forwarded notice, and the header indicator share the
review-start and live-review seams. The lane owns the review delivery files, the shared live-review
store, the client seat, the owner defaults, and the docs.

## 1. Quiet review display: delivery, forwarded notice, and header indicator (serial) — `packages/plugin-workflows/src/host/review.ts`, `packages/plugin-workflows/src/host/subagent-adapter.ts`, `packages/plugin-workflows/src/host/executors.ts`, `packages/plugin-workflows/src/host/index.ts`, `packages/plugin-workflows/src/client/index.tsx`, `packages/plugin-workflows/src/client/review-header.tsx`, `packages/plugin-workflows/src/client/review-store.ts`, `packages/plugin-workflows/src/client/locale.ts`, `packages/plugin-workflows/test/review-quiet.test.ts`, `packages/plugin-workflows/test/client.test.ts`, `packages/setup/defaults.yml`, `docs/workflows.md`, `docs/codex-subagent.md`, `packages/plugin-codex-subagent/README.md`, `packages/plugin-workflows/README.md`

### Phase A — prove the delivery facts and the drain behavior

- [x] 1.1 Start one external review with parent delivery and assert the `delegation:<rule>` catalog entry exists; start another with caller delivery under the working session and assert no entry is recorded, the service sends no notice, and the activation still returns its child id and result.
- [x] 1.2 Start an in-process review in quiet display through the workflows entry point and assert parent delivery, one service-authored settlement notice, zero engine-forwarded notices, and the local catalog entry — before and after a quiet external review has run.
- [x] 1.3 Capability probe over the real forwarder: first assert it delivers a notice and wakes an ordinary idle parent, then settle the same kind of activation during a real `drainDescendants` and record whether a turn starts. Record the probed DSH version and the outcome together; both are needed by the gate, and the drain result selects the effective mode without failing the suite by itself.
- [x] 1.4 If caller delivery ever catalogs an external child on the pinned runtime, stop and report that the design needs a different mechanism.

### Phase B — host: switch, effective gate, caller delivery, forwarded notice

- [x] 1.5 Add the `reviewDisplay: 'quiet' | 'parent'` switch (default `parent`) and resolve the **effective mode per start**: read the host's `profileContext` service, resolve the `installAnchor`'s adjacent `@deepseek-ai/dsh` manifest, and require the verified version to equal the probed version **and** the probe outcome to be passing. Do not read `process.env` for this decision. Every other case — absent context, unreadable or foreign manifest, different version, failed probe — resolves every request, including an explicit `quiet` from a profile patch, to parent delivery. Set the owner default `quiet` in `packages/setup/defaults.yml` only for the probed version with a passing probe.
- [x] 1.6 In the quiet effective mode, start external reviews with `delivery: 'caller'`; keep parent delivery for in-process providers and for `parent` display; keep the label, parent, cwd, model, effort, activation result, child id, stop reason, and thread evidence handling unchanged.
- [x] 1.7 Build the forwarded notice structurally with the message type from `Parameters<Agent['steer']>[0]`: one notice per published activation — verdict answer for completed; actual stop reason, any supplied diagnostic, and any available partial reviewer text for fulfilled non-completed; and a generic `error` notice for rejected whose forwarded notice carries no raw exception text. Keep the existing gate diagnostics and records unchanged, and rethrow the original rejection.
- [x] 1.8 Deliver only to a live, active session; skip a disposed one with a bounded log; a delivery failure is logged and never changes the record, verdict, or classification; for a rejected activation the original provider rejection still reaches the classifier.
- [x] 1.9 Test: quiet start has no catalog row and one verdict notice; parent display keeps the row and the service notice; an explicit `quiet` on an unproven version yields parent delivery, one service notice, one catalog row, and zero forwarded notices; a `max-tokens` result with partial text and a diagnostic keeps both; a bare rejection yields a generic error notice plus the unchanged original rejection; a published retry sends one notice per activation; a throwing delivery for a verdict and for a rejection leaves the record/verdict unchanged and propagates the original rejection; the version gate covers three distinct cases — probed version with a passing probe (caller delivery), probed version with a failed probe (parent), and a different version or unreadable identity (parent) — with an explicit `quiet` request in each; a stale `DSH_INSTALL_DIR` is ignored in every case, so a proven host still gets caller delivery and an unproven host gets parent.

### Phase C — client: live review header indicator

- [x] 1.10 Register one `conversation.session.header.actions` entry (`id: dsh-setup-workflows-reviews`, `order: 15`) and render the `role="status"` seat with the ongoing dot, `Reviews · N`, an accessible name naming the states and count, and a tooltip listing the live reviews; render nothing without live entries, reuse `useLiveReviews`, and keep the last state on a failed read.
- [x] 1.11 Make the store's active subscription explicit: the header marks its session (even when a sidebar row already subscribed it), the next bounded batch always includes it, and the remaining places rotate so no subscriber is starved; test at least three batches with the header mounting before and after 100 sidebar sessions, including removing the sidebar row's subscription for the header's session while the header stays mounted.
- [x] 1.12 Add locale keys and test: visible with live entries and the right count, absent without, visible state kept after a failed read, and the seat never starts a review or a poll of its own.

### Phase D — docs and verification

- [x] 1.13 Document the quiet display in `docs/workflows.md`: caller delivery removes new external catalog entries, the engine forwards one notice per published activation (verdict, partial non-completed, generic error), the `reviewDisplay` switch, the effective-mode gate and its version binding, the owner default, the drain gate, and that rows recorded before the switch stay.
- [x] 1.14 Correct `docs/codex-subagent.md` and the `plugin-codex-subagent` README, which still say rule-driven reviews appear in the delegating session's catalog; distinguish manual Codex runs, quiet reviews, parent-display reviews, and historical rows. Update the workflows README for the new seat and switch.
- [x] 1.15 Run `pnpm exec vitest run packages/plugin-workflows/test/review-quiet.test.ts packages/plugin-workflows/test/client.test.ts`, then `pnpm typecheck` and `pnpm lint`; run `pnpm gen` and commit the regenerated setup patch.
- [ ] 1.16 Run `pnpm build`, `pnpm gen`, `pnpm check`, `pnpm gen:check`, `pnpm validate:repo`, and `pnpm build && git diff --exit-code`; run `openspec validate quiet-review-subagents --strict` and start the spec and task reviews for every checked task before archiving.

### Workflow follow-up

- Run the spec-review and task-review gates before archiving; the archive gate requires the committed PASS records.


