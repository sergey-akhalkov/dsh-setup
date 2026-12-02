# Design

## Context

See `proposal.md` - Why. The current restart path is: recovery marks `running`/`blocked` runs
`interrupted`; a review start (the model tool, the close's due-unit dispatch, or the tasks.md watcher)
creates a new run; the review advance's restart cleanup settles the predecessor `cancelled`; the
snapshot is rebuilt and the unit's Codex thread entry is restored. The conversation continues; the run
does not.

Relevant surfaces: `resume.ts` (recovery, `pendingStep`, resume), `review-restart.ts` (restart
cleanup), `triggers.ts` (definition router), `index.ts` (tool start, close dispatch, watcher callback,
recovery reconciliation), `review-scheduler.ts` (admission/settlement), `review-snapshot.ts` (thread
preserve/restore), `review.ts` (unit key, records, publication), `projection.ts` (shared local-record
validator), `subagent-adapter.ts` (host runner result), and `docs/workflows.md` /
`docs/codex-subagent.md`.

## Goals / Non-Goals

**Goals:**

- Every review start path continues a resumable, verdict-less interrupted review run in place (same
  id, pending step, unit key, current selection) instead of creating a second run.
- Recovery classifies a published record correctly: PASS completes, a settling non-PASS blocks
  without approval, and a transport/start/discarded-input ERROR stays retryable.
- The fallback covers non-resumable runs, including a same-section predecessor with disjoint checked
  coverage, and a user stop wins over both resume and fallback.
- The unit's thread entry is durable at attempt settlement; the local record carries honest thread
  evidence (confirmed or explicitly inferred), including metadata forwarded from the host adapter.
- No change to the PASS contract, one-verdict-per-unit, no round cap, `maxBlocks`, the archive gate,
  the portable approval schema, or the public tool shape.

**Non-Goals:**

- Recovering the killed call's partial output, host-side replay without a turn, or a Codex-fork
  change beyond forwarding metadata the activation already exposes.
- Changing review identity/admission, snapshot determinism, or the retry/queue behavior.
- Fixing the progress-note digest.

## Decisions

### D1 - Resume at every review start path, under the run lock and the turn's abort signal

A shared resume-aware start helper is used by the model's `workflows start`, the close's due-unit
dispatch, and the watcher/trigger start. The watcher currently receives a synchronous `startRun`
outcome from the definition router; D6 makes that callback awaited so the resume's durable write
commits before the trigger outcome and its dedupe key are recorded. The turn's abort signal is carried
through the helper; after the lock and before any commit, dispatch, or trigger-key consumption it is
rechecked. A user stop exits **both** the resume and the fallback creation; a candidate that merely
moved (cancelled, settled, or another start won) falls back to the create path. The two cases are
distinct and tested separately.

A candidate must match, in this order, and is rechecked inside the per-run lifecycle lock:

1. `status === 'interrupted'`;
2. `session === caller session` (resume is session-scoped);
3. `definition.id === requested definition id` (distinct rules share one thread key but write
   different records);
4. the same stable review key captured in a top-level signed `reviewKey` field when the run started
   (not in the bounded context, whose truncation could drop it; a run without a captured key is
   compared only when its recorded definition version matches the loaded definition; a version
   change that makes the original key unverifiable is not resumable);
5. `pendingStep(candidate)` is the review step (an `open` review step alone can be a later step the
   workflow has not reached);
6. the review step carries no verdict record evidence, and the unit's authoritative record does not
   name this candidate as its publisher.

Condition 6 has two independent proofs, so the delta and the matcher cannot diverge: a published
record whose `runId` is the candidate proves the round is published even when the run file was never
updated, and a step that retains its own verdict is not verdict-less even when a successor replaced
the shared record. The same full predicate applies to the live-coverage rule for starts.

On a match, the start resumes under the run lock: re-read and re-check 1-6, refresh the review
selection from the current tasks plan under the lock and recheck the captured key (a changed key
falls back), rebind the run's review selection to that refreshed context (current `section`,
`sectionTitle`, `taskIds`, and `explicitReview` for the same unit key), preserve the run's unconsumed
explicit request when the start selection carries none (an automatic close), reopen the pending step,
set `running`, keep the generation/fence rollback, persist, and return `{ run, generation }` with the
post-resume generation. The resume also records the matched review step as the run's next step, so the
advance starts the reviewer directly instead of re-scanning definition order to an earlier open join.
A refreshed selection with no eligible unit is skipped by an automatic start and keeps the explicit
empty-section diagnostic. The refreshed ids are checked against live coverage before the resume
commits: a fully covering live run is returned, a live partial overlap is refused naming that run,
and the candidate stays interrupted; a stale original selection never authorizes the resume.
The close's dispatch list replaces its captured entry for that run with the returned generation
before advancing it; a fresh run has no captured entry and needs no replacement. Without this, the
close's stale-generation guard would skip the reviewer. After the admission lock is released, mark
the run in the admission window (`reviewStarting.set`) before `advanceRun`, exactly as the created
path does, so the gate sees a live review.

Before the whole-scope suppression and `dispatchDueUnits`' settled-unit skip, the start helper checks
for an interrupted run with an unconsumed explicit review request for the unit; when the unit's
authoritative record is a matching PASS it settles from that record with zero provider activations,
and only an older FINDINGS or terminal ERROR resumes the run (one activation). A close with only the
older verdict starts nothing. This keeps an explicit retry from being hidden by its predecessor's
verdict without re-reviewing an already-approved unit.

A candidate cancelled, settled, or stopped between the list and the lock is not simply thrown to the
create path: the start rechecks live coverage, returns a fully covering live run's id, refuses a live
partial overlap with the existing message, and creates a fresh run only when no live run covers or
overlaps. A user stop exits both the resume and the create path (D6).

The watcher's duplicate-coverage shortcut is live-only: it must not treat an `interrupted` run with an
open review step as covering the unit (`isOpenRun` includes interrupted runs today); such a run goes
to the resume matcher. A stored `running`/`blocked` run with no live executor also does not cover.

Alternatives: resuming at recovery needs a live owning agent and starts model work without a turn
(rejected); resuming from the tool start only leaves the automatic close/watcher starts superseding
the predecessor (rejected); resuming any interrupted run re-reviews a published round or an earlier
pending step (rejected, D2).

### D2 - Recovery classifies the published record

`publishReviewOutcome` writes the local record before the scheduler persists the updated run. A crash
between the writes leaves a record naming the run and an open, evidence-less step. Recovery must class
the record by what it proves:

- a `PASS` the step contract accepts settles the review step and approves its covered unit; the run
  completes only when every remaining required step has independently settled (the intake's owner
  approval, task-review's completion coverage) — a recovered PASS MUST NOT complete the workflow by
  itself;
- a record that settles the unit without approval (`FINDINGS`, or a terminal `ERROR` such as
  `invalid-output`) settles the review step `blocked` with the record as its evidence and the run
  `blocked`, grants no approval, and starts no reviewer while the digest and coverage are unchanged;
- a record that proves no attempt outcome (a start, transport, or discarded-input `ERROR`, e.g. the
  intake's `provider-not-started`) MUST NOT settle the unit: it keeps the existing retry eligibility
  and the next close may retry at the same digest.

A recovered terminal `ERROR` stays `blocked` on later closes while its record remains current: the
ordinary close must not re-settle the same record to `failed` (the existing review-host transition is
updated with the crash-window test).

This applies to a review-gated run and to a gated flow's owned review step, but only when the owned
review step is the run's `pendingStep` and the record names the run. The intake's record publishes
under the intake run, so the gate check on `settings.gate === 'review'` must also admit such a run,
without walking or settling any other pending step (an intake interrupted at `requirements` keeps its
pending step and interrupted status even when the draft file exists).

A published round is then never resumed as verdict-less, and an automatic close cannot start a
reviewer at the unchanged digest. The record naming the run is only the run-id decision; the unit's
effect follows the recovery classes (PASS approves, a settling non-PASS holds without approval, a
retryable ERROR stays eligible). The unit stays due; a changed digest/coverage or an explicit fresh
round starts the next round.

### D3 - Fallback and cleanup cover the unit, not just coverage intersection

When no candidate matches, the start creates a fresh run and the existing restart cleanup settles the
predecessor `cancelled` with `RESTART_SUPERSEDE_REASON`, writing no record. A candidate that moved
follows D1's live-coverage recheck (return the winner, refuse a live partial overlap, create only
when no live run covers or overlaps). The cleanup matches only a predecessor of the same review store
and rule and compares its captured unit key; an uncaptured key is recomputed only when the recorded
definition version matches the loaded one, and the identity is rechecked under the run lock. The cleanup receives the stable unit key as well as the covered
task ids, so a same-section predecessor is settled even when its stored covered tasks and the fresh
selection are disjoint (a different session, or a replaced checked set). The trigger start for a definition with no unit selection cannot
compute a key, so it keeps the existing path; whole-scope triggers, the watcher's task/section
selections, the close's due-unit selections, and the pre-execute command start all know the unit and
use the resume-aware helper.

### D4 - Thread map at settlement

`review-snapshot.ts` owns the serialized merge into `.dsh/workflows/review-threads.json`. Export the
merge for one unit and a reader for the attempt's actual working directory: the snapshot checkout
when one exists, otherwise the live worktree the provider used. The scheduler calls the merge when an
attempt settles, before the snapshot is discarded; the discard-time merge remains the safety net. The
settlement hook takes the attempt's actual review directory and its sequence
(`preserveThreads(workspace, key, reviewCwd, sequence, settlement?)`), so a snapshot attempt and its
resumed live fallback cannot share one selection. `settlement` is a unique token allocated when the
provider attempt starts — not the run id or the queue attempt number, which a resumed run and a
restarted queue can repeat: replaying that attempt's settlement is a no-op, while a distinct attempt
that resumes the same provider thread still advances the sequence. The snapshot lease records the
durable sequence at
preparation; a pre-upgrade lease without one is the zero baseline. Cleanup merges a checkout's entry
only when no newer settlement advanced the durable sequence, so an older leftover cannot replace a
newer thread and a newer thread created just before a crash still survives. The request that ran is
used (after any re-preparation), not the original prepared inputs. An unreadable map leaves the
settlement baseline unknown: the live fallback still runs, and the scheduler skips its merge rather
than writing a false zero over a newer thread.

### D5 - Honest thread evidence, validated centrally and forwarded by the adapter

The local record MAY carry optional `threadId` and `threadReuse` (`resumed` | `created` | `inferred`).
The shared validator is `localRecordError` in `projection.ts` (imported by `review.ts` and
`evidence.ts`), so the fields are validated there, not in a single reader. Trusted attempt metadata is
recorded as confirmed even when the best-effort map write failed; `inferred`/omitted applies only when
no trusted metadata is supplied. The workflow runner result gains optional trusted thread metadata,
and `subagent-adapter.ts` forwards it from the activation when the runtime exposes it. The portable
approval is built from its fixed whitelist and stays byte-identical. Thread continuity is conditional: the resumed run keeps its id unconditionally, and
uses the prior thread only when a valid entry exists and the provider accepts it; otherwise the
provider starts a fresh thread and the record does not claim the old conversation.

### D6 - Awaited starts, abort signal, and live-only watcher coverage

The definition router's `startRun` callback becomes awaited; the caller awaits it before recording
`run-created`/`run-suppressed` and before consuming the dedupe key. The watcher's queued event is
bound to its originating turn's cancellation state, not only its session and turn: today
`watchChanges.onChange` omits the cancellation callback, so a stop during the wait would be invisible.
The helper rechecks the signal before committing the resume, starting the reviewer, or consuming the
key. A user stop exits both the resume and the fallback; a moved candidate only rechecks live coverage. The
resume's durable write persists every still-applicable trigger identity the run accepted (the
original scalar `dedupeKey` plus an optional `triggerKeys` list), so `seedTriggerIdentities` restores
all of them after another restart and a replay of any accepted event is suppressed. The same accepted
identity set is used on release: a cancelled or failed run removes the scalar key and every
`triggerKeys` entry (`forgetSettledTriggerKey` and the supersede branch), so a later event is eligible
in the same session without another restart.

### D7 - Load-time adoption supersedes the deferred re-dispatch

D1 assumed the next start path (the model, the close, or the watcher) supplies the resume trigger.
A dev-host rebuild reloads the plugin while a review is live: the executor child dies, the run
becomes `interrupted` with the host-ended reason, and the gate drops until some later start path
fires — often only after the owner notices. The host therefore adopts the stranded run itself: the
first event after a load scans the workspace's interrupted review runs once and re-dispatches each
eligible one through the same resume seam under the run lock (same run id, selection rebound, live
coverage rechecked). The adoption pins the scanned run as its target: that run's own unconsumed
explicit request, or its automatic round with autostart on, decides admission, and a target that
moved ends the attempt without creating a fresh run. The owning turn's cancellation signal is
captured at the first pre-step, so a stop before any close is rechecked after the lock and before
the resume write and dispatch.

Eligibility is exactly: resumable, verdict-less, `interrupted` with the host-ended reason, and either
an explicit round or an automatic round while `reviewAutostart` is enabled. `markSessionRunsInterrupted`
writes `interrupted` for a session end too, and the shipped profile disables autostart, so both
exclusions are required; a session-ended run and an automatic round with autostart off start nothing.

The attempt is bound to the run's owning session and, while the owning turn runs, its cancellation
state. An adoption event must be tied to a live turn of the owning agent: a watcher event that only
carries an attributed session id leaves the attempt available. An ordinary same-unit start keeps
precedence over deferred adoption — its fallback and cleanup (D3) may cancel the interrupted
predecessor, and adoption then finds no resumable run. Another session's event never consumes the
attempt: the run stays eligible until its owner's agent is available. The owning turn's cancellation
is rechecked after the run lock and before the resume write and dispatch, so a stop that lands during
the wait starts no reviewer and leaves the authenticated run `interrupted`. The pass is
bounded to one attempt per run per load; the queue's retry and backoff still govern further attempts,
and a run whose selection no longer matches ends the attempt without creating a fresh one.

The packaging gate (build, generation, drift) must run after this lane's source changes: the plugin
loads `lib/index.js`, and the vendored setup copy ships the same build, so the earlier lane-3 gate
cannot verify adoption. This supersedes the part of D1 that left re-dispatch to a start path; the
start-path resume and its fallback are unchanged.

## Risks / Trade-offs

- A published PASS or FINDINGS misclassified → the class-based recovery and the split crash tests.
- A retryable transport ERROR suppressed by the blocked recovery → only settling verdicts take the
  blocked path; a `provider-not-started` ERROR keeps retrying.
- An intake interrupted before review advanced → the gated-flow branch acts only on the pending review
  step and its matching publication.
- Stale close generation after a resume → the helper returns `{ run, generation }`; the close replaces
  its captured entry; a same-close test asserts the provider starts before the close returns.
- Watcher suppresses the candidate → live-only coverage; interrupted runs go to the matcher.
- A user stop during the trigger wait starts a review → bind queued watcher events to the turn's
  cancellation; recheck before commit/dispatch/key; test zero starts.
- Same-section predecessor with disjoint coverage → cleanup matches the unit key; test with a foreign
  session and entirely replaced checked tasks.
- Thread metadata dropped by the adapter → the adapter forwards it; a fake activation test covers the
  host path, and the inferred/omitted fallback covers runtimes without it.
- Generated output drift → `pnpm build` and `pnpm gen` in the serial tail; `pnpm gen:check` and
  `pnpm validate:repo` in the gate.

## Risk posture

- **Deployment model**: one local, single-user DSH host per workspace. The review provider is an
  activation spawned by the same OS user as the host; the change adds no remote, multi-tenant, or
  cross-user boundary. The `threadId` is a provider conversation handle, not a credential.
- **Trusted activation fields**: the host trusts exactly two provider result fields — a nonblank
  string `threadId` and a `threadReuse` of `resumed` or `created`. Every other activation field is
  ignored. The shared `localRecordError` validator re-checks the persisted values; a blank, malformed,
  or non-string value is omitted, never inferred as `resumed`. A missing or unusable entry starts a
  fresh thread.
- **Thread loss vs. disclosure**: losing a thread (missing map, provider rejects the resume, corrupt
  store) is a continuity cost only: the run id, pending step, verdict contract, approval, and archive
  gate are unchanged. When the activation supplies no trusted metadata, the record omits the fields or
  marks them `inferred`; when the provider reports a new thread, the confirmed id and `created` are
  recorded even if the best-effort map write fails. Thread disclosure means a `threadId` appearing
  outside three authorized local locations — the local record, `.dsh/workflows/review-threads.json`,
  and the provider's local `.dsh/delegation/codex-review-threads.json` map for the selected unit — or
  a thread attributed to a different unit. A review checkout receives only the selected unit's entry;
  the durable map is never copied whole into it.
- **Severity budget**: in-posture defects (P0) are a wrong-unit/verdict-less resume, a lost run or
  record, a cancellation or restart safety breach, or confirmed-evidence misattribution. Outside
  posture is P1: cosmetic thread ordering/labeling, an unobservable map-write delay, or a stale
  non-authoritative entry that never publishes. The P1 budget is zero for thread disclosure and for
  a confirmed field accepted without provider evidence; at most one open P1 is acceptable for an
  unobservable ordering or cosmetic defect, and any new in-envelope P0 blocks the archive.
- **Review threshold**: after the unit's third review round, only a new in-envelope P0 blocks.
  Every remaining P1 is deferred to `issues.md` with its evidence — the lock-wait race tests and the
  throwaway-`DSH_HOME` acceptance are recorded there.

## Round-7 resolution

The last review rounds settled the remaining seam rules. Turn liveness for adoption is proven only by
turn-boundary journal records (`agent/pre-step` and `agent/turn-stopping`); an observational record
such as a filesystem change, or a journaled turn after its close, never authorizes adoption, and a
tool result without a live execution signal leaves the attempt pending for the next owner event. The
restart cleanup cancels a predecessor recorded under the same or another definition version when its recorded rule and store match the fresh round (an unverifiable identity is preserved), takes the
originating turn's cancellation into its lock wait, keeps the prior interrupted state and the run's
accepted trigger identities when the guarded commit is rejected or a stop races the rename, and
releases those identities only after a confirmed cancellation. A failed settlement keeps the session
adoption-eligible for the next owner event. These are the final semantics the code and tests bind.

## Migration Plan

Additive and backward compatible: no config or data migration. Ship with the code commit, the rebuilt
`lib/**`, and the regenerated vendored setup copy. Rollback is a revert; the fallback path in the same
commit restores today's fresh-run + supersede behavior.

## Open Questions

- Whether a future runtime exposes the provider's `threadReuse`; the adapter path and the
  inferred-or-omitted fallback cover both cases.
