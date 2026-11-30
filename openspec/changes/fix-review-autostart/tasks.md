# Tasks

## 1. Setting and dispatch — `packages/plugin-workflows/src/host/index.ts` (one lane: the schema and the dispatch share this file), `packages/setup/defaults.yml`

- [x] 1.1 Add `reviewAutostart` (boolean) to the workflows config schema and the dispatch: plugin default `true`, shipped setup default `false` (restate it in `packages/setup/defaults.yml`, `pnpm gen` the setup patch). Document both defaults in `docs/workflows.md`.
- [x] 1.2 Suppress every automatic review start when the setting is false: both the change-event dispatch and the turn-close `dispatchDueUnits` path. The guard applies only when activating a review — a verify or checkpoint run with no review step is unaffected — and it covers a pending review step on an already-existing run (an intake parked at its review executor MUST NOT launch a reviewer). A start suppressed only by the setting is carried into the bounded close refusal as uncovered, so a first-time due lane with no run or verdict still receives its explicit start command with the correct selector. Keep due-unit evaluation, the review panel row, the audit, and the close gate's bounded steering. An explicit `workflows` start is unchanged.
- [x] 1.3 Give the watcher-to-dispatch boundary a batch identity (a scan/sequence id on the event) so unit deduplication spans every path of one debounced batch; reset it after the batch. When enabled, at most one run per due unit per batch, skipping a unit whose settled record matches its digest.
- [x] 1.4 Tests: a change event and a real turn close with the setting false start no run for task, spec, and integration reviews while each due unit is still reported and the explicit start runs; a disabled close still starts an eligible verify or retro run; a parked intake at its spec-review executor launches zero provider children and advances after an explicit spec review supplies the PASS; the first close of a lane with no run or verdict still refuses with its section selector; two distinct path events in one batch select one run; a matching settled record starts none; a later batch starts one; the omitted-field behavior is tested for the standalone plugin default and the shipped setup override.

## 2. Due-unit representation — `packages/plugin-workflows/src/host/review-status.ts`, `src/client/review-store.ts`

- [x] 2.1 Expose a due review unit that has no run (no run id, no verdict) in the status feed and render it in the review panel as "due, not started" with the explicit start command; a newly due unit before any run exists MUST be visible, and it transitions to a live row after an explicit start.
- [x] 2.2 Tests: a newly due integration review with no run appears in the feed and the panel; after the explicit start it becomes a live row; a retained earlier PASS whose reviewed inputs changed no longer hides the newly due row, which still shows its explicit start command.

## 3. Acceptance — release gate

- [ ] 3.1 On the dev profile, edit a change's tasks.md and confirm no review run starts (change event and close) while the panel and close gate report the due unit; start it explicitly and confirm one run. Then set `reviewAutostart: true` and confirm one coalesced run per unit per batch.
