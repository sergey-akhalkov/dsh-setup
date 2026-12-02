# Issues and deferred work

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
