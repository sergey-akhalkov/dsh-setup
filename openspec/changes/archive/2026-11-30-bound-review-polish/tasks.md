# Tasks

Work-level constraint: lane 1 owns the three review instructions and the asset assertions that pin
them; lane 2 owns the refusal path from the stored record through `ReviewUnitSettlement` to the
refusal builders and the first-publish branch. The two lanes touch disjoint files and integrate in
either order. Docs and the integration gate are the serial tail and run only after both lanes land.

## 1. Risk posture instruction — `packages/plugin-workflows/assets/reviews/review-task.md`, `packages/plugin-workflows/assets/reviews/review-spec.md`, `packages/plugin-workflows/assets/reviews/review-integration.md`, `packages/plugin-workflows/test/assets.test.ts`

- [x] 1.1 Add the risk-posture bullet to all three review instructions: the section lives in the change's `design.md`; a real failure inside the declared posture is P0; a real failure outside it is P1 with the same evidence and fix and is never omitted; an absent section keeps the current conservative posture.
- [x] 1.2 Add the spec-review-only rule: a change that adds or changes a data-destructive, credential-handling, or external-boundary behavior without a `## Risk posture` section is a P1 `plan-shape` finding; a plan-only change raises no such finding.
- [x] 1.3 Extend `assets.test.ts` so that removing the calibration from `review-task.md` or `review-integration.md` fails: assert, for each of the three shipped instructions, the `design.md` input, both severity outcomes, evidence retention, and the absent-section fallback; keep the destructive-change sentence spec-review-only.
- [x] 1.4 Run `pnpm gen` and verify the vendored copies under `packages/setup/node_modules/@dsh-setup/plugin-workflows/assets/reviews/` match the sources byte for byte.

## 2. Concentrated-class refusal line — `packages/plugin-workflows/src/host/review.ts`, `packages/plugin-workflows/src/host/parity.ts`, `packages/plugin-workflows/src/host/index.ts`, `packages/plugin-workflows/src/host/engine-gates.ts`, `packages/plugin-workflows/test/gates.test.ts`, `packages/plugin-workflows/test/owned-gates.test.ts`, `packages/plugin-workflows/test/review.test.ts`, `packages/plugin-workflows/test/host-wiring.test.ts`

- [x] 2.1 Add one pure helper that counts `findings[].class` on a settled record — each value running through `normalizeFindingClass` first — and returns the classes with at least two findings, ordered by count and bounded to three with a summarized remainder; verify it with a record of mixed classes, a single-instance round, an empty findings list, and a record whose stored class is missing or unknown (`other`).
- [x] 2.2 Carry the class summary on `ReviewUnitSettlement` (`parity.ts`), compute it in `taskUnitSettlementOf` from the record it already reads (`index.ts:1096`), and render the line through the shared formatter in `reviewUnitText` (`engine-gates.ts:413`); leave `reviewUnitSummary` (`engine-gates.ts:467`) unchanged, and verify a task refusal and a section refusal each carry the classes and the two intended next actions.
- [x] 2.3 Render the same line in the whole-scope close refusal `settledWholeScopeText` (`index.ts:1029`, delivered at `:1191`, `:1205`, `:1216`, and `:6842`) and in the stored-round remedy in `review.ts`; leave the journal-only `settledWholeScopeSuppression` (`index.ts:1048`) unchanged, extend the existing whole-scope FINDINGS test in `host-wiring.test.ts` (around `:3633`) to assert the delivered close message, and include the first-publish `FINDINGS` branch of `settleFromRecord` (`review.ts:1409`) so a concentrated first round is named before any stored-round reuse.
- [x] 2.4 Verify the line changes no obligation: a `PASS` record renders no class line, a concentrated class still refuses the close, and the round count and `maxBlocks` are unchanged; cover these in the gate tests.
- [x] 2.5 Verify the refusal stays bounded and the excluded surfaces stay unchanged: four classes with two or more findings render three named classes and one summarized count, an unknown stored class cannot put arbitrary text or length into the message, the compact `/workflows status` text is byte-identical to today, `integrationArchiveRefusal` (`index.ts:5377`) carries no class line, and a per-run `workflows` status action after a concentrated first publish shows the persisted settlement reason rather than a second rendering.


## 3. Docs and integration gate (serial) — `docs/workflows.md`, `AGENTS.md` — `resource:repo-gate`

- [x] 3.1 Document the `## Risk posture` section, its five expected contents, the P0/P1 calibration, the absent-section behavior, and the refusal with the two intended next actions; verify every documented path exists.
- [x] 3.2 Add one bullet to the review paragraph in `AGENTS.md` §5 naming both rules, and keep the file inside its byte budget.
- [x] 3.3 Run `pnpm lint:fix` for the changed Markdown and confirm no generated file was hand-edited.
- [x] 3.4 Run `pnpm build`, `pnpm gen`, `pnpm check`, `pnpm validate:repo`, and `pnpm gen:check`; verify the workflows tests pass and the built `lib/**` plus the vendored asset copies are committed with no drift.
- [x] 3.5 Run `openspec validate bound-review-polish --strict`; verify it exits zero with the delta spec present.

### Workflow follow-up

- Run the task-review and spec-review gates for every checked task before archiving; the archive gate requires the committed PASS records.
- Archive the change after the review requirements are satisfied.
