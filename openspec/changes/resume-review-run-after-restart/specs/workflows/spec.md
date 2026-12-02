# Spec Delta

## ADDED Requirements

### Requirement: Load-time adoption of a stranded review

On the first eligible event after a host load, the host SHALL adopt each stranded review run that is
resumable, verdict-less, interrupted with the host-ended reason, and either an explicit round or an
automatic round while `reviewAutostart` is enabled. An eligible event is one from the run's owning
session that establishes a live turn and its cancellation state — a pre-step, a tool result while a
live turn is known, or the turn close — and an event that cannot establish the live turn leaves the
attempt available for the next one. Candidates are considered newest first, one unit gets one winner,
a rejected newer candidate does not consume the unit, and a stranded run whose change is archived is
settled cancelled once instead of adopted. It SHALL re-dispatch the run through the resume seam under
the run lock, keep its run id, recheck the selection and live coverage, and MUST NOT create a second
run for the unit.

#### Scenario: A reloaded host adopts the stranded round

- **WHEN** the host loads with an interrupted, verdict-less review run whose review step is pending
- **THEN** its first eligible event from the owning session re-dispatches that run once, and the gate sees a live review without a user start

#### Scenario: A tool result before any live turn leaves the attempt

- **WHEN** the first event after the load is a tool result and no pre-step has established the live owning turn
- **THEN** the adoption waits for the next eligible event instead of resuming on an unverified turn

#### Scenario: An archived change is settled, not adopted

- **WHEN** a stranded run's change is archived
- **THEN** the run is settled cancelled once with no reviewer activation

#### Scenario: Excluded interruptions start nothing

- **WHEN** the run was interrupted because its session ended, or it is an automatic round while `reviewAutostart` is disabled
- **THEN** the adoption starts zero reviewers

#### Scenario: Adoption refuses a fresh run

- **WHEN** the stranded run no longer matches the current selection or live coverage
- **THEN** the adoption attempt ends without creating a run, and the next start path decides

### Requirement: Adoption ownership and cancellation

Adoption SHALL be bound to the run's owning session and a live turn of the owning agent, and, while
that turn runs, its cancellation state. A watcher event carrying only an attributed session id SHALL
leave the attempt available, and another session's event MUST NOT consume it. A user stop during the
lock wait MUST prevent the resume write and the dispatch and leave the authenticated run
`interrupted`. The pass is bounded to one attempt per run per load.

#### Scenario: Another session cannot adopt the round

- **WHEN** session B emits the workspace's first event while the interrupted run belongs to session A
- **THEN** B consumes no attempt, and A's later adoption succeeds only while its run is still resumable

#### Scenario: A watcher event alone does not adopt

- **WHEN** a filesystem event carries only the owning session's attributed id while that session has no live turn
- **THEN** the attempt stays available until the owner's next live turn

#### Scenario: A run cancelled before load stays cancelled

- **WHEN** the run was cancelled by the user before the load
- **THEN** the adoption makes no resume write, starts no reviewer, and leaves the run `cancelled`

#### Scenario: A stop during the lock wait leaves the run interrupted

- **WHEN** the owning turn stops while adoption of an interrupted run waits for the run lock
- **THEN** the adoption makes no resume write, starts no reviewer, and leaves the authenticated run `interrupted`

### Requirement: Ordinary starts outrank adoption

An ordinary same-unit start SHALL keep precedence over deferred adoption: its fallback and cleanup
may cancel the interrupted predecessor, and adoption then proceeds only while the run is still
resumable.

#### Scenario: An ordinary start wins over adoption

- **WHEN** a same-unit start runs for the stranded unit before its owner's adoption event
- **THEN** that start (with its fallback and cleanup) decides the unit, and adoption cancels nothing of its own

### Requirement: Interrupted review run resume

A review start SHALL resume an interrupted run of the same session, definition, and stable review
key when its pending step is the review step, that step carries no verdict evidence, and the unit's
authoritative record does not name it as publisher, dispatching the review on that run and returning
its id. The resumed run SHALL keep its id, pending step, unit key, and selection.

#### Scenario: Same-key interrupted run resumes

- **WHEN** a review start targets a unit whose matching interrupted run belongs to the same session and definition, uses the same stable review key, has the review step as its pending step, that step carries no verdict evidence, and no authoritative record names that run
- **THEN** that run is resumed, its review is dispatched, and the start returns its existing run id with no second run

#### Scenario: Interrupted publisher after record replacement is not resumed

- **WHEN** an interrupted run's review step still carries its own verdict record and a successor has since replaced the shared unit record
- **THEN** the run is not resumed as verdict-less and the start creates a fresh run

#### Scenario: Resume writes no verdict

- **WHEN** an interrupted run is resumed
- **THEN** no `PASS`, `FINDINGS`, or `ERROR` record is written by the resume itself

#### Scenario: Same thread when the entry is valid

- **WHEN** the resumed run prepares its snapshot and a valid thread entry exists
- **THEN** the entry is restored into the rebuilt snapshot and the provider resumes the prior conversation

#### Scenario: Fresh thread when the entry is missing

- **WHEN** the resumed run prepares its snapshot and the thread entry is absent or unusable, or the provider rejects the resume
- **THEN** the provider starts a fresh thread, the run id is still the resumed run, and no prior conversation is claimed

### Requirement: Review resume selection

A resumed section or task run SHALL rebind its review selection to the start's current context under
the run lifecycle lock, including the current covered checked tasks refreshed from the current tasks
plan. A selection whose stable review key differs SHALL NOT be resumed. When the refreshed selection
has no eligible unit, an automatic start SHALL skip it; an explicit start keeps the empty-section
diagnostic.

#### Scenario: Added checked task is reviewed

- **WHEN** a task is checked after the interrupted run's last selection and the unit key is unchanged
- **THEN** the resumed run reviews the current covered set, including the added task

#### Scenario: Coverage changes while the lock waits

- **WHEN** a task is checked while the start waits for the run lifecycle lock
- **THEN** the refreshed selection includes it and the exact ids sent to review are the post-lock coverage, or the start falls back if the key changed

#### Scenario: Last checked task disappears while the lock waits

- **WHEN** the last checked task of the section is unchecked while the start waits for the lock
- **THEN** an automatic start skips the now-empty unit and continues with other due units, and an explicit start keeps the empty-section diagnostic; neither activates a reviewer for it

#### Scenario: Removed checked task is not reviewed

- **WHEN** a previously covered task is unchecked before the resume and another checked task remains
- **THEN** the resumed run's selection no longer includes it and the review dispatches on the current set

#### Scenario: Different unit key falls back

- **WHEN** the start's selection yields a different stable review key than the candidate's
- **THEN** the candidate is not resumed and the start creates a fresh run

### Requirement: Review resume live overlap

A resumed selection refreshed under the run lock SHALL be checked against live coverage before the
resume commits: a fully covering live run SHALL be returned, a live partial overlap SHALL be refused
naming that run, and the candidate SHALL stay interrupted. A stale original selection SHALL NOT
authorize the resume.

#### Scenario: Refreshed overlap is refused

- **WHEN** a live per-task review's task moves into the section while the start waits for the lock
- **THEN** the start refuses the resume, names that live run, and leaves the candidate interrupted

#### Scenario: Refreshed full coverage returns the winner

- **WHEN** the refreshed ids are fully covered by a live run
- **THEN** the start returns that run's id and commits no resume

### Requirement: Review resume step selection

The resumed run SHALL advance the review step selected by the matcher, not an earlier step that is
open in definition order. A persisted branch SHALL win over the definition-order first pending step.

#### Scenario: Branch-selected review advances

- **WHEN** a persisted branch selects the review step that follows an open join in definition order
- **THEN** the resume activates the reviewer once on the selected review step and does not stop at the join

### Requirement: Awaiting trigger review starts

The tool start, the close's due-unit dispatch, the watcher/trigger start, and the pre-execute command
start SHALL use the same resume decision. A trigger start SHALL await the locked resume or fresh-run
commit before recording its outcome and consuming its dedupe key.

#### Scenario: Close dispatches the existing run

- **WHEN** a close dispatches a due unit after a restart and a resumable interrupted run exists
- **THEN** it dispatches that run's id and starts no second run

#### Scenario: Watcher dispatches the existing run

- **WHEN** the tasks.md watcher resolves a unit whose interrupted run is resumable
- **THEN** the awaited start returns the existing run id before the trigger outcome is recorded

#### Scenario: Pre-execute command resumes the interrupted run

- **WHEN** a matching command triggers a whole-scope review after a restart and a resumable interrupted run exists
- **THEN** the pre-execute start returns the interrupted run's id and creates no second run

#### Scenario: Candidate moves while the trigger waits

- **WHEN** the candidate is cancelled or settled while the trigger waits for its run lock
- **THEN** the trigger start rechecks live coverage: a covering winner is returned, a live partial overlap is refused, and a fresh run is created and its outcome recorded once only when no live run covers or overlaps

#### Scenario: Resumed trigger survives a second restart

- **WHEN** a trigger resumes an existing run and the host restarts again before the next event
- **THEN** the trigger identity accepted by the resume is restored from the run and a replay of the same event is suppressed

### Requirement: Review start identity and cancellation binding

A resume SHALL compare the run's recorded review rule and store with the selected step before accepting
it, and MUST NOT resume a run whose recorded identity differs. A run that recorded no identity is
accepted only while its recorded definition version equals the selected version; a version change
without a recorded identity is unverifiable and does not resume. An attempt's existing publication
SHALL be reconciled at the selected store during startup and at the run's recorded store under the
resume lock, so a round published under an earlier store is never resumed as verdict-less; a store
move across the record-before-run-file window leaves the run interrupted for a manual resume (recorded
as scheduled work, not a silent verdict-less resume).

A review start SHALL bind the originating turn's cancellation before admission. A watcher event with
no live turn binding while the owning session may be executing a turn SHALL leave its review due with
the trigger key unconsumed, while the edit is still journaled and the due work reconciled. A
signal-less model or pre-execute start SHALL bind the journaled open turn; with no turn binding at all
it SHALL start no review while the owning session may be executing a turn, and an idle session keeps
its previous external-edit start behavior. A model start whose session was disposed and recreated while
it waited for admission MUST NOT write the run or dispatch the reviewer.

#### Scenario: Recorded rule or store mismatch falls back

- **WHEN** an interrupted run's recorded review rule or store differs from the selected step
- **THEN** the run is not resumed and the start creates a fresh run

#### Scenario: Publication under the original store blocks resume

- **WHEN** the attempt's publication was written under the store the run recorded and the selected step's store has moved
- **THEN** the run is not resumed as verdict-less

#### Scenario: Unbound watcher start stays due

- **WHEN** the tasks.md watcher observes a review change while the owning session may be executing a turn and neither a live turn nor a journaled open boundary exists
- **THEN** the edit is journaled, the due work is reconciled, the trigger key stays unconsumed, and no review starts until an owner event supplies cancellation

#### Scenario: Signal-less start binds the journaled turn

- **WHEN** a model or pre-execute review start has no execution signal and no cached turn but the journal names an open turn
- **THEN** the start binds that turn before admission and a user stop during the lock wait prevents the resume write and the reviewer

#### Scenario: A start with no turn binding starts nothing while the owner may be executing

- **WHEN** a review start has no execution signal, no cached turn, and no journaled open turn while the owning session may be executing a turn
- **THEN** it creates no run and leaves the review due

#### Scenario: An idle session keeps its external-edit start

- **WHEN** a review start has no turn binding and the owning session is idle
- **THEN** the previous external-edit start behavior applies and the review may start

#### Scenario: Disposed session invalidates a waiting start

- **WHEN** a model review start waits for admission while its session is disposed and recreated
- **THEN** the stale start writes no run and dispatches no reviewer

### Requirement: Unconsumed explicit review retry

An interrupted run with an unconsumed explicit review request SHALL be resumed for its unit even when
an older settled record occupies the unit path; the automatic close and trigger SHALL consult it
before suppressing the unit on the older verdict. A resume SHALL preserve that unconsumed request
when it rebinds coverage. A close with only the older verdict starts nothing.

#### Scenario: Explicit retry is resumed once

- **WHEN** an older settled record occupies the unit path and an interrupted run with an unconsumed explicit review request matches the unit
- **THEN** the first close resumes that run exactly once and starts no second run

#### Scenario: Automatic resume preserves the explicit request

- **WHEN** the close resumes an interrupted unconsumed explicit round against an older `FINDINGS` or terminal `ERROR` and rebinds its coverage without an explicit flag in the start selection
- **THEN** the provider activates once for that run and the following close does not repeat it

### Requirement: Matching PASS settles explicit retry

An unconsumed explicit retry SHALL settle from a matching PASS at the unit's digest and coverage
without activating a reviewer. Only an older `FINDINGS` or terminal `ERROR` resumes the retry with
one activation.

#### Scenario: Matching pass uses no reviewer

- **WHEN** an unconsumed explicit retry finds a matching PASS at the unit's digest and coverage
- **THEN** the unit settles from that PASS with zero provider activations

#### Scenario: Non-pass retry activates once

- **WHEN** an unconsumed explicit retry finds an older `FINDINGS` or terminal `ERROR`
- **THEN** the resumed run activates the provider once and publishes its verdict

#### Scenario: Older verdict alone starts nothing

- **WHEN** only the older settled verdict exists for the unit
- **THEN** the close starts no reviewer and the unit waits for a changed digest or an explicit fresh round

### Requirement: Review resume fallback

When no candidate is resumable, the review start SHALL create a fresh run as today. A run whose unit's
authoritative record names it as publisher MUST NOT be resumed; an explicit retry gets a fresh run id.
The restart cleanup SHALL settle a non-resumable predecessor `cancelled` with its bounded restart
reason and MUST NOT publish a record.

#### Scenario: Other session falls back

- **WHEN** the only matching interrupted run belongs to another session
- **THEN** the start creates a fresh run and the predecessor is not resumed

#### Scenario: Published round is not resumed

- **WHEN** the unit's authoritative record names the candidate as its publishing run, or the pending review step still carries its verdict evidence
- **THEN** the candidate is not resumed; the publication's effect follows the recovery classes: an accepted PASS approves its covered unit, a settling non-PASS holds it without approval, and a retryable ERROR allows another attempt at the same digest; an explicit fresh round gets a fresh run id

#### Scenario: Retryable error keeps the unit retryable

- **WHEN** the record naming the candidate is a start, transport, or discarded-input `ERROR`
- **THEN** the candidate is not resumed in place, but the unit keeps retry eligibility at the same digest and a new attempt may start

#### Scenario: Same-section predecessor is cleaned up

- **WHEN** a non-resumable predecessor uses the same stable section key but its stored covered tasks and the fresh selection are disjoint
- **THEN** the restart cleanup still settles that predecessor `cancelled` with the bounded reason and publishes no record

#### Scenario: Cancelled predecessor is not revived

- **WHEN** the candidate was cancelled or settled between the start's read and its run lock
- **THEN** the start rechecks live coverage: a fully covering live run's id is returned, a live partial overlap is refused, and a fresh run is created only when no live run covers or overlaps

#### Scenario: Fallback publishes no record

- **WHEN** the restart cleanup settles a non-resumable predecessor `cancelled`
- **THEN** the run carries the bounded restart reason and no review record is written

### Requirement: Review attempt thread evidence

The local review record MAY carry `threadId` and a `threadReuse` value of `resumed`, `created`, or
`inferred`. `resumed` and `created` SHALL be written only from attempt-specific provider evidence; a
best-effort map comparison SHALL be recorded as `inferred` or omitted. A later cleanup of an unused
checkout SHALL NOT replace a unit entry saved from a newer attempt. The portable approval schema MUST
NOT change.

#### Scenario: Confirmed thread evidence

- **WHEN** the provider reports the attempt's thread id and reuse value
- **THEN** the local record carries them as confirmed and the portable approval is unchanged

#### Scenario: Inferred from the map

- **WHEN** only the durable map is available and its entry is unchanged or absent
- **THEN** the record marks the value `inferred` or omits it and never claims `resumed`

#### Scenario: Failed map write never becomes a claim

- **WHEN** a resume is rejected, a new thread is used, and the map write fails
- **THEN** the record uses the trusted metadata when the activation supplies it (for example `created`), and marks `inferred` or omits the fields only when no trusted metadata exists; it never claims the old thread as resumed

#### Scenario: Thread entry survives settlement

- **WHEN** a review attempt settles and its settlement baseline is known
- **THEN** its unit's thread entry is merged into the durable map before the snapshot is discarded

#### Scenario: Live fallback merges its entry

- **WHEN** snapshot creation fails, the settlement baseline is known, and the live review publishes
- **THEN** the unit entry from the attempt's actual working directory is merged into the durable map

#### Scenario: Unknown baseline keeps the verdict and the map

- **WHEN** the durable review-thread map cannot be read during preparation and the live review publishes
- **THEN** the verdict is published with an unknown settlement baseline and the existing durable entry is not overwritten

### Requirement: Review thread cleanup ordering

The snapshot lease SHALL record the unit's durable settlement sequence when the checkout is prepared.
Cleanup SHALL merge a checkout's thread entry only when no newer settlement has advanced the durable
sequence; a newer checkout thread SHALL survive, and an older one SHALL NOT replace it. The merge
SHALL use the attempt's actual review directory.

#### Scenario: Stale checkout cannot overwrite

- **WHEN** a resumed run's live attempt saves thread X and a leftover checkout still holds thread Y
- **THEN** cleanup of that unused checkout does not replace X in the durable map

#### Scenario: Newer checkout survives a crash

- **WHEN** the provider creates a new thread after the last durable settlement and the host crashes before saving it
- **THEN** cleanup of that checkout merges the newer thread instead of discarding it

### Requirement: Review thread metadata forwarding

The workflow runner SHALL forward attempt-specific thread metadata (id and reuse) from the host
adapter when the activation exposes it; a runtime that exposes neither field keeps the record's
inferred-or-omitted behavior. Trusted metadata is recorded as confirmed even when the best-effort
map write failed. The portable approval MUST NOT change.

#### Scenario: Host adapter forwards confirmed metadata

- **WHEN** an activation exposes the attempt's thread id and reuse value
- **THEN** the workflow runner result carries them and the local record records them as confirmed

#### Scenario: Runtime without metadata stays inferred

- **WHEN** the activation exposes neither field
- **THEN** the record marks the value `inferred` or omits it and the portable approval is unchanged

### Requirement: Trigger identity retention

A trigger-driven resume SHALL retain every still-applicable trigger identity accepted by the run,
including the run's original scalar dedupe key, under the existing dedupe retention rules; a later
restart SHALL restore all of them so a replay of any accepted event is suppressed. Seeding and release
SHALL use the same accepted identity set; a cancelled or failed run SHALL release every accepted
identity.

#### Scenario: Both identities survive a restart

- **WHEN** event A created the run and event B resumed it, and the host restarts again
- **THEN** a replay of A and a replay of B are both suppressed

#### Scenario: Older scalar key is retained

- **WHEN** the run had an original dedupe key and a resume adds a new trigger identity
- **THEN** both are restored after the restart

#### Scenario: Cancellation releases every identity

- **WHEN** event A created the run, event B resumed it, and the run is then cancelled
- **THEN** B is eligible again in the same session without another restart

### Requirement: Stable review key capture

The stable review key used by the resume matcher SHALL be the key captured on the run when it
started; a run without a captured key is resumable only when its recorded definition version matches
the loaded definition. A version change that makes the original key unverifiable SHALL fall back to
a fresh run.

#### Scenario: Captured key prevents cross-unit resume

- **WHEN** a new definition version keeps the same ids and step id but changes the whole-review phase
- **THEN** the matcher uses the run's captured key and does not resume it for the new unit

#### Scenario: Unverifiable key falls back

- **WHEN** the run has no captured key and its recorded definition version differs from the loaded one
- **THEN** it is not resumed and the start creates a fresh run

## MODIFIED Requirements

### Requirement: Restart reconciliation

On load, a durable review run with a matching authoritative record SHALL be reconciled to the terminal
state for its verdict, and the record MUST NOT be invalidated by the run-file state or recovery.
Approval SHALL be evaluated only through the existing verdict, scope, digest, and reviewer checks: a
`PASS` approves only when those checks accept it; `FINDINGS` and `ERROR` are preserved but never approve
archive or push. A run with no matching record SHALL be marked interrupted, never a `PASS`. When that
run's review step is still pending and the run is resumable by the next start (same session, same
definition, same stable review key, review step as pending step, no authoritative record naming the
run), the start SHALL resume it in place; otherwise the next close that dispatches a fresh round for
the same unit SHALL settle the superseded run `cancelled` with a bounded reason naming the restart.
Recovery, resume, and the supersede write MUST NOT synthesize a review record. A record naming the run
as publisher proves the round is published even when the run file was never updated; such a run MUST
NOT be resumed as verdict-less. Recovery SHALL class the record by what it proves: a `PASS` the step
contract accepts settles the review step and approves its covered unit, and the run completes only
when every remaining required step has independently settled (the intake's owner approval,
task-review's completion coverage); a record that settles the unit without approval (`FINDINGS`, or a
terminal `ERROR` such as `invalid-output`) settles the review step `blocked` with the record as its
evidence and the run `blocked`, grants no approval, and starts no reviewer while the unit's digest
and coverage are unchanged; a record that proves no attempt outcome (a start, transport, or
discarded-input `ERROR`) MUST NOT settle the unit and keeps the existing retry eligibility. The
gated-flow branch applies only when the run's owned review step is its pending step and the record
names the run; it MUST NOT settle any other pending step.

#### Scenario: Crash before publication

- **WHEN** a run file is left `running` and no authoritative record exists
- **THEN** the run is marked interrupted, no PASS is synthesized, and the next start resumes it when it is resumable

#### Scenario: Crash between record and run file

- **WHEN** a record names the interrupted run as its publisher but the run file was never updated
- **THEN** recovery classifies the record: a `PASS` settles the review step and approves its covered unit while the run completes only when its remaining steps settle, a settling non-`PASS` blocks the run without approval, and a transport, start, or discarded-input `ERROR` keeps the unit retryable

#### Scenario: Crash after publication

- **WHEN** a run file is left `running` and its authoritative record is a current PASS after a restart
- **THEN** the review step is reconciled done, the gate treats the covered unit as approved, and the run completes only when its remaining required steps settle

#### Scenario: PASS at the crash point approves

- **WHEN** the record written before the crash is a current `PASS` the step contract accepts
- **THEN** the review step settles and its covered unit is approved, while the run stays open until the owner approval or completion coverage settles

#### Scenario: Gated flow PASS awaits approval

- **WHEN** an intake's spec-review PASS is recovered and its owner-approval step is still pending
- **THEN** the review step settles, the run stays open at the approval step, and no approval is synthesized

#### Scenario: FINDINGS at the crash point blocks without approval

- **WHEN** the record written before the crash is `FINDINGS` the step contract does not accept
- **THEN** the run is settled `blocked` with the record, the unit stays due, and only a changed digest or an explicit fresh round starts a reviewer

#### Scenario: Transport error keeps retrying

- **WHEN** the record is a start, transport, or discarded-input `ERROR` that proves no attempt outcome
- **THEN** the unit keeps its existing retry eligibility, is not settled `blocked`, and the next close may retry at the same digest

#### Scenario: Gated flow recovers only its review step

- **WHEN** a gated flow run is interrupted before its owned review step, with no record naming it
- **THEN** the run keeps its pending step and interrupted status; recovery settles no earlier or later step

#### Scenario: Recovered terminal ERROR stays blocked

- **WHEN** the crash-window record is a terminal `ERROR` the step contract does not accept
- **THEN** the review step stays blocked with the evidence on the next unchanged close and after a second restart, with zero provider activations

#### Scenario: Interrupted review run resumes

- **WHEN** the next start targets the unit of a resumable interrupted run
- **THEN** the run is resumed in place with its existing id and pending step, and no supersede cancellation is written

#### Scenario: Interrupted review run is superseded

- **WHEN** the next close dispatches a fresh review round for the unit of a non-resumable interrupted run
- **THEN** the interrupted run is settled `cancelled` with the restart reason and the fresh run carries the review

#### Scenario: Recovery writes no record

- **WHEN** recovery marks a review run interrupted, the next start resumes it, or the next close supersedes it
- **THEN** no `PASS` or `ERROR` record is written by any of those writes

### Requirement: Live review coverage for starts

A `workflows start` for a review SHALL reuse a fully covering run only when that run is live, and
SHALL refuse a partial overlap only when an overlapping run is live; the refusal MUST name the live
run. An `interrupted` run of the same session, definition, and stable review key whose pending step is
the review step, whose review step carries no verdict evidence, and whose unit record does not name it
SHALL be resumed by the start instead of starting a fresh run, and the start SHALL return that run's
id. A stored `running` or `blocked` run with no live executor, or a non-resumable `interrupted` run,
MUST NOT refuse a start, and the start SHALL create a fresh run.

#### Scenario: Stale run does not refuse a start

- **WHEN** a review start overlaps only a stored `running` or `blocked` run with no live executor, or a non-resumable `interrupted` run
- **THEN** a fresh run starts instead of the `overlaps ... does not cover it completely` refusal

#### Scenario: Live partial overlap still refuses

- **WHEN** a section start overlaps a live review that covers only part of the section
- **THEN** the start is refused and the message names the live covering run

#### Scenario: Fully covered start reuses the live run

- **WHEN** a review start's coverage is fully covered by a live run
- **THEN** the existing run handle is returned and no second reviewer starts

#### Scenario: Interrupted same-key run is resumed

- **WHEN** a review start matches a resumable interrupted run of the same session, definition, stable review key, and with no verdict evidence on its pending review step
- **THEN** that run is resumed and its review dispatched instead of a fresh run

#### Scenario: Competing start returns the winner

- **WHEN** two starts race and the requested candidate moves before one takes the run lock, while the winner now holds live coverage for the unit
- **THEN** both callers receive the winner's run id, one run is persisted, and one provider activation starts; only no live covering or overlapping run creates a fresh one

#### Scenario: Interrupted other-session run starts fresh

- **WHEN** the only matching interrupted run belongs to another session
- **THEN** the start creates a fresh run

### Requirement: Review round restart eligibility

A fresh review round SHALL be eligible only when a whole-scope unit's live reviewed digest differs
from the settled verdict's digest, the unit's covered checked-task set or task text changed, or a
`workflows start` explicitly requests that unit. A historical task or section `PASS` MUST NOT become
due because a later write changed the worktree. An attempt that ended without a verdict — interrupted
by a host restart, cancelled, or a failed start — MUST NOT count as a settled round. The next start
for that unit SHALL resume the interrupted verdict-less run when it is resumable; otherwise the next
close starts one fresh round and supersedes the predecessor. A published round is never resumed as
verdict-less, even when the crash left the run file unstamped.

#### Scenario: Changed whole-scope digest starts one round

- **WHEN** a whole-scope unit's reviewed worktree or change artifacts change after a settled verdict
- **THEN** the next close starts exactly one round for the unit at the new digest

#### Scenario: Changed coverage starts one round

- **WHEN** a checked task is added to a section unit after its settled verdict without changing the change-artifact digest
- **THEN** the unit is reviewed again because its covered task set changed

#### Scenario: Explicit start begins a fresh round

- **WHEN** a user or the model calls `workflows start` for a unit settled on `FINDINGS` or a terminal `ERROR`
- **THEN** one round starts for that unit and no automatic path is required; a unit settled on a matching `PASS` still reuses that record instead of re-reviewing it

#### Scenario: An explicit start settles after its verdict

- **WHEN** an explicit `workflows start` publishes its verdict and the turn closes again without another explicit request
- **THEN** the normal settlement applies: no reviewer starts, and a non-`PASS` verdict refuses the close with its diagnostic

#### Scenario: Verdict-less attempt is not settled

- **WHEN** a review run was interrupted, cancelled, or failed to start before any verdict and no record names it
- **THEN** its unit stays eligible; the next start resumes it when resumable, otherwise the next close starts one fresh round and supersedes the predecessor

#### Scenario: Verdict-less run resumes in place

- **WHEN** the next start targets the unit of a resumable interrupted verdict-less run
- **THEN** the run continues at its pending review step with the same id; it uses the prior thread when a valid entry exists and the provider accepts it, otherwise a fresh thread

#### Scenario: Published round is not resumed

- **WHEN** an interrupted run's unit record names it as the publisher and its step still carries that verdict
- **THEN** the candidate is not resumed; the recovery classes apply (a PASS approves its unit, a settling non-PASS holds it without approval, a retryable ERROR stays eligible), and a changed digest or an explicit fresh round starts a new round

### Requirement: Review unit thread continuity

The review prompt SHALL name a stable unit key (`review:<change>:section:<key>`,
`review:<change>:task:<id>`, or `review:<change>:whole:<phase>`) and the unit's snapshot checkout
SHALL live at a path derived from that key, so the same provider thread is resumed on every round when
the entry is valid. A task or section round after `FINDINGS` SHALL carry the prior findings and diff
into that thread; a whole-scope round SHALL be a full review in the same thread. The local verdict
record MAY name the thread id and reuse value; a missing or unusable entry starts a fresh thread. The
unit's thread entry SHALL be merged into the durable map when the attempt settles, not only when the
snapshot is discarded.

#### Scenario: Same unit resumes the thread

- **WHEN** a unit is reviewed again after `FINDINGS`
- **THEN** the prompt carries the same unit key and the provider resumes the prior review thread

#### Scenario: Different unit starts a thread

- **WHEN** the unit key differs
- **THEN** the provider starts a new thread and never resumes another unit's conversation

#### Scenario: Task round returns the fixes

- **WHEN** a task or section unit is re-reviewed
- **THEN** the prompt carries the complete prior-finding inventory and the diff from the reviewed tree

#### Scenario: Whole-scope round is full

- **WHEN** a whole-scope unit is re-reviewed
- **THEN** the prompt is a full review in the same thread, not a focused diff round

#### Scenario: Missing entry starts a fresh thread

- **WHEN** a unit's durable entry is absent or unusable
- **THEN** the provider starts a fresh thread and the record does not claim the prior conversation

#### Scenario: Settled attempt names its thread

- **WHEN** a review attempt publishes a verdict with attempt-specific thread evidence
- **THEN** the local record names the thread id and reuse value, and the portable approval is unchanged

#### Scenario: Thread entry is durable at settlement

- **WHEN** a review attempt settles
- **THEN** its unit's thread entry is merged into `.dsh/workflows/review-threads.json` before the snapshot is discarded
