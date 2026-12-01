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
