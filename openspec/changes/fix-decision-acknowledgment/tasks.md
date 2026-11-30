# Tasks

## 1. Decision alias resolution

- [ ] 1.1 In `packages/plugin-goal-continuity/src/host/index.ts`, when a checkpoint decision's `askCallId` does not name a dispatched ask call, resolve it to the latest ask in the session whose public question id equals the supplied value; validate the recorded answer exactly as for a call-id decision, store the resolved call id, and keep the existing refusal when no such ask exists or it is unanswered.
- [ ] 1.2 Add regression tests: a checkpoint with the question id only succeeds and records the resolved call id; an unknown id and a still-pending id are refused; a call-id decision is unchanged.

## 2. Resume releases the withholding

- [ ] 2.1 Make an explicit `update_goal` resume clear the answered-decision withholding for the matching goal and ask, record one notice naming the ask, and leave the goal armed; keep withholding while the ask is pending or the goal id differs.
- [ ] 2.2 Add regression tests for the answered-then-resumed case, the pending-ask case, and a stale goal id.

## 3. Surfaces and acceptance

- [ ] 3.1 Update the tool description and the locale strings for the new decision identifier and the resume notice.
- [ ] 3.2 Run the goal-continuity tests, then a live acceptance in a throwaway profile: answer a question, confirm the pause, run resume, and confirm the next round starts without a new stop.
