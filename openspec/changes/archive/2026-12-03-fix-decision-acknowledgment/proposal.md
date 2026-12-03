## Why

A goal round pauses permanently after any answered `ask_user_question`. The goal-continuity
supervisor withholds continuation until an amended `work_checkpoint` records the answer, but
`work_checkpoint.decisions[].askCallId` must name the internal tool-call id of the ask
(`call_00_…`). The ask result returns only the answers, so the model cannot observe that id; it
passes the question id instead and the tool rejects the checkpoint (`does not name an
ask_user_question call`). The plugin itself writes the real id into
`.dsh/goal-continuity/state/<session>/withholding.json`, but no agent-visible path reads it back.
An explicit `resume` re-arms the goal without clearing the withholding, so the next round stops
again — the owner sees the goal "paused all the time".

## What Changes

- `work_checkpoint` resolves a decision by its public question `id` when the supplied `askCallId`
  is not a dispatched ask call: the plugin finds the latest ask in the session that asked that
  question id, validates the answer from the session, and records the resolved call id. The
  resolved call id is canonical for the stored decision, the withholding subject, the notice, and
  the standalone close's decision match.
- A successful explicit owner resume writes a replayable acknowledgment scoped to the goal id, the
  ask call id, and the observed-answer digest; continuation evidence honors it for that ask only, so
  the next settled round does not recreate the hold. Automatic supervisor resumes, stale or rejected
  resumes, a newer answer, a different ask, and a different goal do not release it.
- Existing `user_decision` holds are recognized by goal, subject, and the session's current answer,
  and every remaining wait is rechecked before the goal is armed.
- Regression tests cover the alias (including two asks with the same question id), the replayable
  acknowledgment, the automatic-resume refusal, and the pending-second-ask case.

## Impact

- Affected specs: `work-checkpoints`, `goal-continuity`
- Affected code: `packages/plugin-goal-continuity/src/host/index.ts` (checkpoint decision
  validation, withholding, resume), its test suite and locale strings
- No behavior change for a decision that already names a real ask call id.
