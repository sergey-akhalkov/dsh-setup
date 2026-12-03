# Issues and deferred work

- **Archived with a documented deviation (2026-12-03).** Tasks 4.1 and 4.2 stay open by design:
  4.1 is the integration-lane gate, which the batch release runs (`pnpm check` on the release
  candidate), and 4.2 required `add-autonomy-loop` to be archived first, while that change is parked
  on the design pass filed as issue 37. Archiving this change now would publish a delta spec whose
  rules depend on an unarchived change; instead the change is finalized through the documented CLI
  path with this deviation recorded, and the loop change's archiving note names this one. Re-run the
  gate at the release candidate and re-review after the design pass.
