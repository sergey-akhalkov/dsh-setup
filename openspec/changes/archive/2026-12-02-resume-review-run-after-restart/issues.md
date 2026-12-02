# Issues and deferred work

- **Final integration P1s (deferred).** (a) A committed regression test for a stopped command during definition loading and for a deferred model start that finds an already-resumed run; both probes now show zero activations, the tests are not yet committed. (b) The vendored working-principles contract was stale after the source revert; pnpm gen refreshed it in c9e30a7.

- **Final start-binding fixes (`c8317a8`).** The pre-execute comparison uses the turn captured before
  the definitions await and the journal read, a pending model start returns a covering handle without
  dispatching, and the review-host/recovery test hosts supply the runtime's required execution
  signal. host-wiring 272/272, affected suites 118/118, review-host 38/39 (the one unrelated
  `c9ef0834` failure). The always-on working-principles contract stays within its byte budget; the
  review budget lives in the loaded skill, the reviewer prompt and the docs.

- **Start binding fixed (`1dd2002`).** A signal-less model or pre-execute start samples the live turn
  before the journal lookup and defers when it changed, and every unbound start defers regardless of
  the agent status; the fake host now mirrors the runtime's required execution signal. host-wiring
  272/272 and the affected suites 118/118.

- **Scheduled P1s from the final spec round.** (a) A run that recorded no rule/store is accepted only at the same definition version; a cross-version legacy run with only a captured key is not resumed (the spec now says so). (b) A store move across the record-before-run-file window leaves the run interrupted rather than reconciled at the original store; a manual resume recovers it. (c) An unbound signal-less start defers while the owner may be executing; an idle session keeps the previous external-edit start.)

- **Resolved and merged (39cc5296, 9a9bf3ab).** The review-owner seam now binds every signal-less start (model tool and pre-execute) to the journaled open turn before admission and defers when no turn exists, captures the session generation at entry in the cancellation guard through the resume write and reviewer dispatch, defers a watcher event whose turn cannot be bound (edit journaled, unit due, trigger key unconsumed), compares the recorded rule/store in the resume matcher, and keeps the startup-recovery retry limited to failed ids. The full host-wiring and the six affected suites pass on the merged tree.


- **Integration review.** It restarts on the current tree after the tool-entry turn-precedence fix;
  the task section review is the other open gate.

- **Tool-entry turn precedence (c8e78ed, fixed).** An explicit start reads the observed or journal-recovered turn before the metrics placeholder and treats a 0 turn as unknown, so a stop recorded for the real turn is visible during the run-lock wait.

- **Live reviews.** The spec review restarts on the current artifacts and the task section review
  runs on the recovered-turn fix; both close gates are covered while they run.

- **Remaining gate.** The task section review on the recovered-turn fix is the only open gate on the code side; the parked redesign items (watcher unknown-turn resume, resume rule/store matching, startup recovery loop) are the block to a PASS.

- **Recovered-turn store (53beba3, fixed).** The watcher keeps a journal-recovered turn in its own map: tool and command starts use it for the cancellation binding, while pre-step and adoption still treat the turn as unobserved, so the progress-gate fingerprint capture is preserved.

- **Live-map exclusion (4626f2d, fixed).** A journal-recovered watcher turn stays local to the event: writing it into the live map made the next root pre-step skip the implementation fingerprint and let a shell edit bypass the progress gate. The pre-step now also captures a baseline when the map has no entry for the turn.

- **Adoption-test gap (P1).** The adoption test seeds the journal with an empty turn cache and sends
  both tool results; a regression that moved the execution-signal check back inside the cache-miss
  branch would still pass it. Extend the test: deliver a watched edit that caches the journaled turn
  without starting a review, assert the run stays interrupted with zero activations, then send a
  live-signal result and assert one activation on the original run id.

- **Current state.** The integration review is live on the current tree; the task section review is
  the remaining gate. The three P0s below are the parked blockers, and the change is not archived
  until the review-owner redesign closes the watcher stop race.

- **Tool-result adoption signal (`a6a5ed9`, fixed).** A tool result now needs its own present,
  non-aborted execution signal before it may adopt, even when a watcher cached a journal-recovered
  turn in the live map; the no-signal and live-signal tests cover both branches.

- **Watcher/reload seam: parked for the review-owner redesign.** Two incremental deferral attempts
  (the journal-only dispatch deferral and the live-map turn recovery) were reverted (`a8b200df`,
  `a9b8aae4`): each fixed the reported stop race but broke a neighbouring path (dropping the watcher
  event and its due reconciliation, or losing cancellation for a signal-less start). The remaining P0
  is the watcher resume after a stop when only the journal identifies the turn; it needs the single
  review-owner module below (persist the rule, store, unit key and originating turn at start, and
  resolve recovery/adoption/cleanup from that record) rather than another per-path guard.

- **Gate-state summary.** The watcher-cancellation P0 is fixed (`a43cf88`); the task section review
  on that fix is the remaining close gate. Two further P0s stay parked with their own follow-up, and
  the change is not archived until both are fixed: (a) `resumeCandidateMatches` checks the unit key
  without comparing the signed rule and store, so a run created under another store can be resumed;
  (b) one rejected `writeRun` exits the startup `recoverRuns` loop, so later runs stay `running` and
  adoption cannot see them. The whole-spec and integration PASS records apply to the plan and code
  state they reviewed, not to a later tree.
- **Watcher turn recovery (fixed).** A reload clears the in-memory turn map, so the watcher now
  recovers the open turn boundary from the durable journal before queueing a change event. The
  queued start carries that turn's stop state, and an idle external edit still triggers its review as
  before (no open boundary means no cancellation). Covered by the full host-wiring suite.

- **Gate state after the identity upgrade.** The whole-spec and integration reviews hold PASS records
  on the current plan and code; the task section review is the remaining gate. The only open P0 is the
  watcher cancellation after a reload (bound the queued review start to its originating turn, or keep
  the unit due with its key unconsumed); it is the last blocker before the section review can pass.

- **Identity storage upgrade (`37011a1`).** The review rule and store are signed top-level run fields,
  outside the bounded context whose truncation could drop them; cleanup reads them with a fallback to
  the earlier context format. Covered by the cross-version, changed-rule and prior-format tests.

- **Close-gate state.** The task-review step is live; the whole-spec review step was interrupted and
  needs a live start before the change can close (the gate has no refusal budget). The change is
  unarchived until the three P0s above are fixed in a follow-up pass.

- **Round-10/11 review findings (open, parked).** Remaining P0s: (a) a watcher queued after a reload
  has no cancellation — the naive deferral regressed the watcher-path tests, so the fix must record
  the event, keep its trigger key, and gate only the review dispatch on a live turn; (b) the resume
  matcher accepts a run whose signed rule/store differ from the selected step — compare the captured
  values at resume and reconcile an existing publication against the run's original store; (c) one
  failed startup write stops recovery for the remaining runs — continue the loop, retain the failed
  ids for retry, and keep adoption eligible until they recover. P1: watcher edits before the first
  owner turn must still journal and evaluate due work. Fixed in this round: the cross-version cleanup
  compares the recorded rule/store (with a display-name-bump test), and the tool-result test covers
  both the no-signal and the live-signal case.
- **Recommended follow-up design.** Replace the heuristics with one review-owner module: a review run
  records its rule, store, and signed unit key at start; recovery, adoption, and cleanup resolve the
  owned unit from that record (never from the loaded definition's first review step); the watcher
  start and every cleanup carry the originating turn's cancellation through the lock; and a fresh
  review cannot dispatch until its predecessor's cancellation commits. That removes the version
  guesses and the per-path guards this unit accumulated.
- **Round-9 review findings (open, parked).** Two P0s remain: (a) a watcher queued after a reload has
  no cancellation state, so a stop during the run-lock wait can still persist a resumed run and its
  trigger key — bind the watcher start to the originating live turn or leave the review due until an
  owner event supplies cancellation; (b) a display-name-only definition version bump strands a
  superseded explicit review (the same-version cleanup guard is too broad) — record the rule and
  store in the run context at review start and compare them across versions, preserving only an
  unverifiable identity. The due-cache load and the paged journal turn lookup from the same round are
  fixed. Reload tests for the cancelled and session-ended run states are still missing.
- **Round-8 review findings (open, parked).** The unit is parked after eight review rounds; the last
  round found three open items: (a) recovery and adoption resolve the *first* review step of a
  definition, so a workflow with two review steps can strand the second one — resolve the owned
  review from the run's pending step and persist its signed unit key; (b) a failed predecessor
  cancellation lets the fresh review proceed — propagate the cleanup write failure and retry before
  dispatch; (c) the journal turn lookup reads only the first 10,000 records — read the newest
  boundary across all pages. Each has a concrete fix and needs a dedicated pass with the lock-seam
  tests below.
- **Resolved in `b574d8e`.** The two spec-review P1s — a failed cancellation releasing trigger keys,
  and a historical turn authorizing adoption — are fixed and covered: the key release is gated on a
  confirmed publication, and a tool result without a live execution signal leaves the attempt pending
  until the next live owner event. The review threshold keeps only a new in-envelope P0 blocking.

- **Parked after six review rounds.** The start/resume/cleanup seam has taken six rounds; every new
  round found another in-envelope P0 (cross-rule and moved-task cleanup, adoption ownership and
  ordering, stop safety, unreadable publications, archived changes). The last fixes are committed;
  the change stays unarchived until the next review round confirms them. The unit's review-threshold
  envelope (design.md) keeps only a new in-envelope P0 blocking.
- **Lock-wait race tests.** Two review findings ask for race tests that need a controllable
  per-run lock seam the fake host does not expose: hold the interrupted candidate's run lock, move
  a checked task with a live per-task review into its section, and assert the refusal names the live
  run with the candidate still interrupted; and hold the adoption run lock until the owner stops,
  then assert zero resume writes and activations. The behavior is implemented (coverage is refreshed
  under the lock, and cancellation is rechecked after the lock and before the write and dispatch) and
  covered indirectly by the pre-step stop test and the coverage-refresh test.
- **Watcher replay across a restart.** A test that drives the registered watcher callback through a
  resume into a second host load, replays both accepted trigger identities with zero starts, then
  cancels and verifies the second identity becomes eligible without a reload. The watcher harness
  builds one host per test and exposes no second-load seed path; persistence is covered by the
  trigger tests and the queue's release tests.
- **Live host-restart acceptance (task 3.9).** A throwaway `DSH_HOME` run that starts a task review
  on a fake change, kills the live reviewer, restarts the host, and records the original and resumed
  run ids, the thread entry, the activation count, the published verdict, and the predecessor state.
  The automated restart simulation (`host-wiring`: stranded run, owner's first live event, adoption
  and dispatch) covers the same seam; the throwaway-profile script is deferred because booting and
  killing the packaged host from this session would touch the live profile and no scripted
  acceptance harness exists for it.
