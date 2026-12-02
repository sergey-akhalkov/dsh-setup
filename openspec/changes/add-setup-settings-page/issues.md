# Issues and deferred work

- **Gate state.** Spec review and all three task-review sections hold PASS records; the integration
  review is the only gate left before the archive. The remaining scheduled items below do not block.

- **Review state.** The spec review holds a PASS; section 1's task review holds a PASS with its
  portable approvals committed. Sections 2 and 3 still need their task reviews, and the integration
  review follows them.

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
