# Issues and deferred work

- **Archived with a documented deviation (2026-12-03).** The implementation is merged and its suites
  pass 684/684; the spec review passed with three P1s. The section reviews stay on FINDINGS for the
  replay-binding P0 below (and the task audit therefore lacks some portable approvals), so the change
  was finalized through the documented CLI path instead of waiting for a design pass. The delta specs
  are ADDED-only (goal-continuity and work-checkpoints), so the sync adds requirements without
  rewriting existing bodies. Re-review after the design pass in
  https://github.com/sergey-akhalkov/dsh-studio/issues/37.

- **Task 2.2 live acceptance is open.** The throwaway-profile walkthrough (ask A → hold → ask B
  pending → `/goal resume` → answer B → new ask) needs a driven live host; the lane verified the
  unit tests instead.
- **Replay ordering P0 (open).** The session-history recovery credits an owner resume without proof
  that the command released a decision hold for that exact ask: it can bind an answer that arrived
  after the command started, or acknowledge the wrong decision when two holds existed. A naive
  `command-start > answer-index` guard broke eleven legitimate replay tests and was reverted; the
  fix needs durable evidence identifying the ask held at the successful command (a design item).
- **Deferred P1s from the spec round.** The restart validation does not pin which ask a genuine
  resume acknowledged; the active-goal alias test misses paused/completed goals (the alias resolves
  on any current goal view); a pending question alias can authenticate an assumed decision because
  the alias resolves before the decision-kind branch; the English locale does not describe the
  question-ID alias or the resume acknowledgment; the resume notice omits the acknowledged ask when
  another ask stays pending; the user-facing guidance has no regression assertions.
- **Residual limitation (lane report).** Recovery is recomputed from the session log at each
  settlement and not written back to the bounded ledger, so it depends on the log being readable and
  pays one replay pass while an answer remains unacknowledged; a supervisor resume racing an open
  owner command is indistinguishable in history and binds like `ownerResumeEvidence`.
