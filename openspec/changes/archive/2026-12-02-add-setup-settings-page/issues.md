# Issues and deferred work

- **Archive checklist.** Task-review gate: PASS 14/14 (archive-ready). Remaining before the archive:
  (1) sync the delta into a new `openspec/specs/setup-settings/spec.md` (ADDED-only, 11 requirements
  / 61 scenarios — the archive step performs this); (2) re-settle the integration review on the final
  commit (the last PASS predates the choice-control and docs fixes); (3) task 3.3 stays unchecked:
  the full suite still has the unrelated `plugin-workflows` `review-host` failure from `c9ef0834`.
- **Deferred P1s.** (a) Import may report a field unchanged after another writer turned it
  read-only with the same effective value — revalidate the named paths against the current projection
  and reject without a write. (b) A removed row hides its pending reset notice and Retry — keep a
  page-level notice keyed by row id, re-read on Retry without writing, stay unconfirmed while the row
  is absent. (c) A host-level two-run recovery-retry test (failed write for A while a resumed B stays
  running) is still missing.

- **Spec-review P1s (open).** (a) Import can report a field as unchanged after another writer
  replaced it with an expression of the same effective value: revalidate each named path against the
  current projection before reporting unchanged, and reject the now-read-only path without a write.
  (b) Removing a row while its reset acknowledgement is unknown hides the pending notice and Retry:
  keep a page-level notice keyed by row id, re-read on Retry without writing, and leave the outcome
  unconfirmed while the row is absent.
- **Integration gate.** `build`, `gen:check`, forced `typecheck`, `lint`, `validate:repo` and
  `validate:composition` pass. `pnpm test` still has one unrelated real failure in
  `plugin-workflows` (`review-host.test.ts`, "supersedes a verdict-less interrupted round with one
  fresh reviewer", test from `c9ef0834`) owned by the parked `resume-review-run-after-restart` work;
  four other failures are load flakes that pass in isolation.
- **Live verification (3.4).** Completed on an isolated throwaway host; results are in
  `verification.md`. A host-level recovery-retry test (failed write for A, retry touching only A while
  a resumed B stays running) remains a P1 test gap.
