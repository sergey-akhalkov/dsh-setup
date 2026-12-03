# Accepted limitations (deferred)

- **Archived with a documented deviation (2026-12-03).** The task-review audit holds 18/18 portable
  approvals and the spec review passed; the integration review keeps returning the close-coverage
  classes (a live run under another rule or store, an older digest at admission/close, a skipped or
  late batch answer, a decision-bearing done record without a receipt digest). Those are the same
  classes filed as https://github.com/sergey-akhalkov/dsh-studio/issues/36 and consolidated in the
  `add-autonomy-loop` design-pass backlog; the change is finalized through the documented CLI path
  rather than waiting for a design pass. Re-review after the pass.

## Parked (2026-12-02)

- **Open P0 (filed: https://github.com/sergey-akhalkov/dsh-studio/issues/36): a live integration review at an older digest lets the turn close.** The close status and
  the final refusal accept run-ID liveness as coverage; the feed already compares the whole-scope
  digest (`liveReviewCovers`). The first fix (`8d28b8f`) binds both close paths to `scopeDigestFor`,
  but a whole-spec run stores only the ordinary digest and no `scopeDigest`, so an undefined binding
  is still read as coverage. The complete fix passes both digests through the same
  `liveReviewCovers` rule; the scoped-integration probe already refuses correctly. **Fixed in
  `1e0555d`**: both close paths compare the live run's ordinary and scoped digests (liveness only
  when the run carries neither), and the verifier also rejects a stale done record, an unamended
  final answer for a lead_action, and a partial batch answer.
- **Fixed P0 (`0b43dad`):** a custom turn-close integration review lost its due row and close refusal
  because completion retirement keyed on the phase instead of the built-in definition id.
- **Deferred P1s (sections 1, 3, 4, 5):** intent admission bypasses `reviewAutostart`; batch claims
  are registered after the first await; disabled-autostart tests count provider starts instead of
  persisted runs; the intake parking test parks a standalone review; the first-close test misses the
  fresh-lane refusal; section start is advertised beyond the explicit-start bound; stored selector
  keys are re-parsed as selectors; restored whole-scope rows keep their pre-restart digest;
  `readInvolvement` materializes a failed read as empty; cacheless recovery attributes completion to
  every involved session; malformed cached digests and covered ids reach the feed; dismissal keys
  include the observation time; a code-only edit restarts a settled lane; watcher and batch tests do
  not count persisted runs; the single-poll test starts before observing its due row.
- **Parked:** the change stays active with 18/18 tasks checked and its section records pending; the
  open P0 above needs the digest-coverage design before the section 3 review can pass.

Owner decision 2026-12-01: the classes below are outside the supported envelope declared in
`design.md` ("Supported envelope and review threshold"). They are accepted as known limitations for
this change and deferred; a review round must not re-open them. A new in-envelope P0 still blocks.

| Class | Examples | Status |
| --- | --- | --- |
| Repeated task text | Two checked tasks with identical text share one id | Deferred |
| Clock collisions | Re-checking a task at the same timestamp value | Deferred |
| Concurrent cold reads | Two panel GETs racing the first cache load | Deferred |
| Filesystem shapes | Junction/symlink inside `openspec/changes`, linked cache parent | Deferred |
| Oversized inputs | Plans above the 4 MiB read bound, 200+ task sections | Deferred |
| Thread-sequence races | Interleaved settlement tokens during provider retries | Deferred |
| Reviewer binding edges | A PASS from a provider outside the current binding | Deferred |
| Legacy selectors | Previously copied bare section selectors after upgrade | Deferred |

In-envelope safety fixes done in this change stay: the cache stays inside the workspace and is
published atomically, malformed rows are rejected, and the happy path is covered by the acceptance
scenario.
