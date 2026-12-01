# Issues and deferred work

- **Persistent fenced-run registry.** `fencedRuns` is process-local; a fence recorded before a host
  restart cannot suppress a restore the replacement host performs. Needs durable host-local metadata
  (same store as `pending-restores.json`).
- **Two pending replacements of one path.** `pendingRestores` keeps one operation per approval path;
  if failed publication B replaces failed publication A before A's retry, A's saved operation is
  overwritten. Needs an ordered stack unwound newest first under the approval lock.
- **Registry write interrupted by a reload.** `dispose()` clears timers without awaiting the last
  registry write; a reload between the first hold and its rename can lose that entry. Needs a
  handoff that drains the write queue before the replacement loads the workspace.
- **Immediate restore ignores the fenced producer.** The immediate rollback loop renames a saved
  approval back without consulting `producingRunId`; the deferred retry does check it but removes
  nothing when it matches. Needs the same ownership-checked removal in both paths.
- **Held record removals are dropped on reload.** `loadPendingRestores` accepts only portable
  approval paths, so a persisted record removal never replays; and a pending removal whose file
  another actor deleted retries forever on `ENOENT`. Needs canonical record shapes and ENOENT-as-done.
- **Deferred fence cleanup can delete a terminal ERROR.** A held record deletion carries no expected
  run id, digest, or verdict, so the retry unlinks a published ERROR instead of the fenced PASS.
  Needs the ownership tuple in the held entry and a verdict-aware retry.
- **A fence during rename can leave a new PASS.** When the approval rename commits and the unlink is
  rejected by a transient lock, the publication reports the path for rollback only when a prior
  approval existed; the created approval then survives as archive evidence. Needs the writer to report
  the committed-but-unclean path with its timestamp.
- **Two-session Stop regression.** No test yet proves that session A cannot fence session B's live run in one workspace; the ownership check runs in cancelReviewFor but a removal would pass the suite.
- **Stop versus a settling run.** A run that settles while Stop awaits durable history is still suppressed from both feed sources; the fence must report acceptance and gate the suppression on it.
- **ArrowDown on a hover-open panel.** ArrowDown requests an already-open state, so the focus effect never reruns; focus the first visible control directly.
- **Deferred removal digest.** A held record removal verifies the run id but not the digest of a successor record.
- **Collapsed-row verdict text.** A collapsed row exposes only an aria-hidden dot; PASS, FINDINGS, and ERROR read the same.
- **Individual dismissal at the cap.** Settled-signature priority can starve a newly clicked row; reserve its slot.
- **Prior findings for a PASS row.** The panel shows only the current count and classes; the live route
  deliberately omits findings text. Plan: extend the settled entry with a bounded history list
  (severity + title from earlier runs of the same change and unit, cap 10, redacted, no evidence),
  render it in the expanded row, and add a delta scenario.
- History status: the plan above is filed; implementation starts after the panel reviews settle. The
  render is a plain list of `P0/P1 title` lines under the expanded row, an explicit "no earlier
  findings" state, and a test that the payload never carries evidence text or workspace paths.
