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
  question id, validates the answer from the session, and records the resolved call id.
- An explicit goal `resume` clears the `answered-decision` withholding for that ask and records one
  notice, so a resume is authoritative instead of being immediately overridden.
- Regression tests cover both: a checkpoint with the question id only, and a resume after an
  answered ask.

## Impact

- Affected specs: `work-checkpoints`, `goal-continuity`
- Affected code: `packages/plugin-goal-continuity/src/host/index.ts` (checkpoint decision
  validation, withholding, resume), its test suite and locale strings
- No behavior change for a decision that already names a real ask call id.
