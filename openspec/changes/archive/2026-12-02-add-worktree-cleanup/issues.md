# Issues and deferred work

- **P0 fixes (`7b5dd08`).** The force-delete route binds its final removal to the authoritative final
  read: the permanent protections and the confirmation fingerprint are recomputed there, so a nested
  checkout, an unavailable base, or a changed staged blob discovered only by that read returns 409
  before removal. The report store also refuses a root or repository directory enclosed by any Git
  checkout on disk, closing the cross-repository placement the enrolled-checkout list could not see.
  The final fingerprint is followed by one bounded status read that must still match the fingerprinted
  path set, so a path created during the hash refuses the removal. The remaining boundary is
  contract-level: the confirmation covers the inventory at the last complete read, and a filesystem
  change after that read is out of contract. Worktrees suites pass 350/350. Regression tests for the
  final-read races and the two-repository report placement are owed.
- **Deferred P1s, section 1.** Clean CRLF files reported as modified (git line-ending conversion);
  inventory parsers accept an unterminated registration; last-activity lstat can follow a replacement
  link outside the checkout; inventory retains a base that disappeared during the read; a tag sharing
  the fallback branch name discards valid ancestry.
- **Accepted bounded guarantee (final).** The confirmation binds the inventory and content of the last complete candidate read; the final fingerprint recompute covers paths, head/branch/lock, staged blobs, containment and completeness. A path created between the inventory scan and the fingerprint (or between the last read and the syscall) is outside every bounded guarantee such a read can make; the refusal payload on that path lists the refreshed details. Section 3 keeps a FINDINGS record for this class.
- **Deferred P1s, section 3.** The 409 refusal payload is built from the pre-status inventory, so the file that invalidated the confirmation can be missing from it (it is listed in refreshed details on the next attempt); the client-side select-all and diff findings remain as recorded below.
- **Deferred P1s, section 2.** History omits the identity-unavailable diagnostic after enrollment when no earlier write failure exists; a failed machine-local write hides independently readable legacy reports; a sweep stopped by Host disposal records the ordinary clean-lane reason instead of the disposal reason.
- **Deferred P1s, section 5.** Both guides say a sweep can delete ignored files (the policy keeps a
  checkout containing one; only an acknowledged force delete removes it); `DETAIL.md` describes the
  report store as inside the primary checkout although it must resolve outside every checkout; the
  Windows installer run is recorded against an older setup tree and needs `pnpm validate:installer`
  on the reviewed revision.
- **Deferred P1s, section 7.** A newly enrolled nested checkout can leave cached ancestor sizes
  stale; a directory-inspection error can produce a complete size; one failed catalog enrollment
  hides healthy workspaces; the overview counts an over-budget checkout as confirmable; the overview
  accepts an explicit `path` parameter; the diff route accepts the primary checkout; a failed
  `numstat` read drops committed files; the inline confirmation repeats files beyond the response
  caps.
- **Deferred P1s, section 8.** Switching workspaces leaves the previous workspace actionable until
  the new responses arrive; the Unmerged-commits tab renders the working-tree empty state; Select
  all reselects a Host-refused row; retrying a batch resubmits removed worktrees; incomplete disk
  measurements appear as exact totals; opening History does not reload reports written in the
  background.
- **Deferred P1s, section 9.** The retained-workspace live case still had its session resolvable and
  does not prove the archived fallback; the bulk fixture used a row the preview cannot select; the
  small-diff fingerprint fixture also exceeded the display cap; the December live record omits the
  produced report filenames; the saved parity render shows the later force-delete state, not the
  initial preview.
- **Gate (9.5).** `build`, `gen:check`, `typecheck`, `lint`, `validate:repo` and
  `validate:composition` pass; `pnpm test` stays red only on the unrelated `plugin-workflows`
  `review-host` failure (`c9ef0834`) plus a load flake that passes in isolation, so 9.5 stays
  unchecked as recorded in `tasks.md`.
