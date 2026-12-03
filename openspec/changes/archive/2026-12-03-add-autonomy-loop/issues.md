# Issues and deferred work

Parked 2026-12-03 after the section review of the merged branch (`500ede39`). The change has 20/21
tasks (5.4 gate recorded beside the task) and section 1 PASSed, but the review of sections 2-5 found
seven reproducible P0s in the goal-continuity Stop/clear/decision semantics:

- **Restored-question review after Stop.** The restored-question review can start after the owner
  presses Stop: the review is queued before the Stop veto is applied, and the dispatch path does not
  re-check the marker before starting.
- **Stop lost on a loop-guard follow-up.** A guard-owned follow-up stopped during a read-only state
  window is not recognized as stopped on restart (`unreleasedStopInLog` only sees goal-sourced
  turns), so the goal re-arms and resumes automatically.
- **Checkpoint recreates a just-cleared goal.** Clear suppression is recorded in memory before the
  marker write; when the write fails, adoption checks ignore the suppression and a later checkpoint
  creates and arms a replacement goal.
- **Reopened session fabricates known-clear state.** Restoration is inferred from the session
  creation timestamp and the `agent/created` source is discarded, so reopening a session with
  `resume` can write `known-clear.json` and resume.
- **Instruction about independent work releases a decision.** The direct-input matcher can pair an
  unrelated action verb with a decision name and delete its withholding; a message that explicitly
  leaves the decision pending must preserve the hold.
- **Existing decision hold blocks a done checkpoint.** A done checkpoint arriving while a decision
  hold exists returns before processing done, so the durable reason stays `user_decision` and a
  later resolved continue can create a goal despite done.
- **Legacy extension journal bypasses the extension limit.** An uncharged identity-only extension
  journal is reused, raising the round cap even when the budget is exhausted.

Deferred P1s: consumed-record retains counters for completed goals; the status test does not exercise
the 40-entry cap; `design.md` names the wrong `status.json` path; the reviewer verdict still denies
the operational default the delta allows; an explicit `<decision>: <choice>` answer is not recognized;
two close scenarios disagree about a fresh checkpoint; the working-principles budget is 1575 tokens
against the spec's 1500; the replay supplies its own reset follow-up; the composition validator does
not assert the autonomy config values; the docs name the wrong recovery bound and an ineffective
remedy for a completed plan; the changed reviewer trust boundary has no declared risk posture.

Also recorded: the full gate stays red only on two pre-existing real-timer flakes in
`plugin-workflows/test/host-wiring.test.ts` owned by other in-flight changes; both pass in isolation,
none touches this change. 5.4 therefore stays unchecked.

## Design-pass backlog (2026-12-03)

Each review round returns 1-3 new P0s in adjacent paths of the same close/decision state machine, and
reactive patches have twice introduced a new P0 (restoreConsumed vs the counter write). The remaining
classes to settle in one pass:

- One close predicate: definition or shared store, phase, and ordinary/scoped digest for the live run
  and any sibling, used by the close status, the final refusal, admission and explicit starts.
- One decision predicate: a concrete choice (selection or custom text) required by planStop, adoption,
  userDecisionRecorded, the standalone hook, and the owned verifier; skipped items are recorded but
  never resolve; late replies carry their answered question IDs.
- Journal counters: validate the existing consumed record before reconciliation, persist the
  reconciled counters before replaying or deleting the journal, and treat a legacy identity-only
  journal as ambiguous rather than paid.
- Suppression replay: clear/Stop/pause suppression restored from the session log (including a
  goal-less clear), never released by a question reply, released only by a later direct message.
- Recovery policy: unavailable compaction blocks immediately per the delta (the shipped retry bound
  of 3 conflicts and needs the owner decision), Stop always wins, no-effect cannot strand a guard
  follow-up.
- Assumption rearm: a pending-decision hold survives re-review until a successful checkpoint binds
  the ask to its assumed option.
- Bounded ack ledger: evicted coverage reconstructed from trusted command+answer history (the
  ninth-ack eviction P0), plus the Decision 3 doc fix.
- ~~restartHold lifecycle~~ FIXED in b48ee24: a separate counterHold (unreadable|unsaved) survives user events,
  retries the counter write (or re-reads) before every resume/extension/journal deletion, and a
  failed write appends a status line; the policy hold keeps its direct-message release. The
  unreadable-record repair stays conservative (no fault escalation) and writeStateRecord keeps its
  random temp staging (tests use a read-only consumed.json to inject the write failure).
- ~~Zero-charge reservations~~ FIXED in 6b3f8a1: a paid journal now decodes only from a positive
  kind-aware charge with regressions for zero resume and zero extension; the legacy extension
  fallback remains a separate decision.

Until the pass lands, the change stays parked with this backlog and the review findings above.

### Deferred reviewer verdict (section 3, 2026-12-03)

The section 3 review keeps settling FINDINGS at the same digest because the fixes live in the close
predicate listed above; the concrete repros are recorded here so the design pass can start from them:

- A completed lead_action/worker_start remedy lets the turn close before a later answered ask is
  amended (owned verifier and standalone hook both accept the earlier checkpoint).
- A decision-bearing done record with a matching call ID but no host receipt digest still
  authorizes the close; the digest comparison is skipped when the host supplies none.
- Replay releases an answer that arrived after the owner started /goal resume, although
  ownerResumeEvidence rejects that same command as the acknowledgment.

### Deferred reviewer verdict (section 4, 2026-12-03)

- A recovery retry deletes its paid reservation before the payment check, so unavailable or rejected
  compaction can issue a resume and persist two charges (or delete a paid final slot and block).
- A failed counter rollback after a refused resume permanently charges an unused slot: the journal
  is deleted before the rollback lands, so restart blocks the goal.
- ~~Transient read failure~~ FIXED in a865e5b: the safety readers distinguish missing from invalid,
  restoreConsumed/runRecovery/extendToCapacity/roundLimitClaimAllows/reconcile withhold with a named
  fault instead of substituting zeros; direct-input release of the write-hold remains a separate
  backlog item.
- ~~Paid legacy extension charged twice~~ FIXED in 14ce9df: an identity-only extension journal is treated
  as ambiguous and stops visibly (no reuse, no recharge, both records preserved); the refund path now
  keeps the journal when the refund write fails. The owner-resume guard-follow-up item is FIXED in
  de379d2: a successful owner `/goal resume` clears the restart-policy latch inside settleOwnerAck
  (after the stale-goal guard), while counterHold, suppression, pending asks, and the durable vetoes
  keep gating.

### Additional section-3 repros (2026-12-03)

- The bottleneck-age check reads checkpoint records from the current working directory instead of
  the session starting directory, so changing the directory disables the age requirement.
- A failed checkpoint amendment leaves the older done checkpoint authorizing the close.
- ~~Resolving one decision releases a second unanswered checkpoint decision~~ NOT REPRODUCIBLE
  (two audits + dynamic run): an answer never clears the durable hold (it is rewritten pending-decision ->
  user_decision), releaseForPlan clears only the named decisions and re-derives the stop, remainingWait
  keeps siblings held, and autonomy.test.ts:628 plus decision-ack.test.ts:469 pass.
- A round-limit restart resumes a goal whose persisted checkpoint says done.
- Earlier work counts toward threshold adoption of a later informational question.

### Latest round reproductions (2026-12-03, sections 2 and 4)

- Round-limit restart extends and resumes a goal while a question is still pending.
- A question reply during a guard follow-up lets Stop be overridden by the supervisor.
- A disabled restart hold set after retiring a committed claim is ignored by the first
  watchdog tick.
- ~~A failed goal block deletes the unverified recovery claim, so the next restart re-arms~~ FIXED in
  ce10f7f: terminate returns whether the block landed; claim removal happens only after a successful
  block in recoveryFailure, the restart-claim branches, recoveryVeto, roundLimitClaimAllows, the armed
  reconcile branch, retryOrBlock and the runRecovery paths (three red-first regressions).
- A failed claim or withholding read is treated as absent, letting recovery extend and resume.
- ~~Restart for a cleared goal sends the replacement goal to recoveryFailure~~ FIXED in 117877f9:
  claims for cleared/replaced goals are retired at the clear/create handlers, the restart reconcile, the
  armed branch, restartAllowsResume, and before recoveryFailure; same-id mismatches still fail loudly.

Latest section-2 round: the same seventeen findings at digest d2a26af7, byte-identical tree; the fixes stay inside the consolidated design pass above.

Post-alignment note: the delta retry scenarios now match the published policy (retry ladder, then a refused retry blocks). The remaining code-level findings in sections 2 and 4 stay in the design-pass backlog.

Round-close note: the two latest section rounds reproduce the same P0 set; the change stays parked for the design pass, and the deltas are aligned with the published retry policy.

Status note: while this change waits for the design pass, the campaign finalized nine other changes and continued add-telegram-assistant-stream section 13; the parked backlog stays authoritative.

Close note: the autonomy spec round is restarted on the current tree; the parked backlog is unchanged.

Lane handoff: section 5 (composition/integration) is delegated to a tagged worker in its own worktree so the parked change keeps a reviewable record.

Plan-alignment note: task 4.3, design D6, and the proposal now name the retry distinction the published spec requires; the plan artifacts and the delta agree.

Progress note: the Telegram section-13 work advanced (13.5-13.7 committed); this change keeps its live section rounds while awaiting the design pass.

Close note: the spec round is restarted on the current tree; the backlog and lane evidence are unchanged.

Lane note: a second tagged section-5 lane runs the gate on the current tree; its evidence supplements the clean-tree run already recorded.

Round note: the parent rate-limit requirement and the assistant-stream plan now agree on ordered parts; the parked backlog is unchanged.

Close note: the section-2 round is live on the current tree; the backlog and issue 37 stay the single source of truth.

Campaign state: nine changes are finalized in this batch; this change owns the remaining state-machine work, and the Telegram section-13 lane continues independently per the one-change-at-a-time rule of the goal.

Checkpoint remedy: this note is the lead-action write for the current checkpoint; the parked backlog and
the live section rounds above are current.

Campaign update: eleven changes are finalized, including the Telegram bridge and assistant-stream pair; this change remains the single owner of the close/decision state-machine backlog.

Campaign update: twelve changes are finalized, including the session-notifications bundle; the remaining unarchived work is this design pass, two drafts, and the rebrand.
Close note: the design pass is the next substantive step; the backlog above is the exact input for it.

Campaign update: thirteen changes are finalized, ending with the per-instance Telegram bridge, owner echo, and /new creation; the remaining unarchived work is this design pass and the rebrand draft.
Close note: the design pass starts from the backlog above; no new findings were added by the last rounds.

Armed-restart hardening (36f4a7a6): a claim-less armed restored goal now consults its goal-scoped fault withholding and known-clear before continuing, and a compacted claim requires the same revision/turn identity as the disarmed path (six red-first regressions, 718/718). Armed-restart residual fixes: that branch now rejects any unreadable safety record before trusting one and blocks on a goal-scoped done, user_decision, or pending-decision hold, while a hold for a cleared or replaced goal stays inert (three red-first regressions, 721/721).

Owner decision (2026-12-03): the remaining restart/replay state-persistence class (19 findings from the section-2 and section-4 task-reviews; digests 8145b8b1, ad8e73cc, 0fff0d6, bb4e1498, 57f100c8) is deferred to issue #40 and the change finalizes with this documented deviation. The class needs a single restart table derived from the session log, not further point fixes. Shipped in the change: the per-instance binding with migration, the owner echo with its durable watermark, `/new` with returned-identity recovery, per-goal decision keys, paid-journal retirement, failed-block claim retention, the armed-restart durable gates, the owner-resume policy release, and the sibling-decision identity match; 729/729 package tests, typecheck, build, gen:check, and the three validators are green on the final tree.
