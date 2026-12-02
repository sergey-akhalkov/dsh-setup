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
