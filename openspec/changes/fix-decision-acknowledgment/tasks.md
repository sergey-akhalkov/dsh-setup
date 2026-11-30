# Tasks

The implementation lives in one shared file, `packages/plugin-goal-continuity/src/host/index.ts`,
so the two code sections are one serial lane; the tests and locale follow it.

## 1. Decision alias resolution — `packages/plugin-goal-continuity/src/host/index.ts`

- [ ] 1.1 Resolve a decision's `askCallId` alias: when it is not a dispatched call id, match the latest ask in the session whose public question id equals it, validate that call's recorded answer, and store the resolved call id. Use the canonical call id in the stored decision, the withholding subject, the notice, and the standalone close's `userDecisionRecorded` comparison.
- [ ] 1.2 Tests: a call-id decision is unchanged; a question-id alias with its answer succeeds and records the call id; an unknown id and a still-pending id are refused; two asks share a question id, the alias is refused while the newer one is pending, and only the newer answer is accepted.

## 2. Replayable resume acknowledgment — `packages/plugin-goal-continuity/src/host/index.ts`

- [ ] 2.1 Write a bounded `.dsh` acknowledgment on a successful explicit owner `update_goal resume` only, scoped to the goal id, ask call id, and answer digest; exclude supervisor `resumeWithRetry` calls, rejected resumes, and a different goal. Make continuation evidence honor a matching acknowledgment for that ask only, and recheck every remaining wait (other unamended answers and unresolved checkpoint bottlenecks) before arming.
- [ ] 2.2 Recognize an existing `user_decision` hold by its goal, subject, and the session's current answer for that ask (no new withholding reason). Tests: an answered hold is released; a pending ask, a second pending ask, an automatic resume, and a stale goal id are not; the resumed round settles without re-holding.

## 3. Surfaces and acceptance — `packages/plugin-goal-continuity/locale/en.json`, tests

- [ ] 3.1 Update the tool description and locale strings for the alias and the resume notice.
- [ ] 3.2 Run the goal-continuity tests, then a live acceptance in a throwaway profile: answer a question, confirm the pause, run the documented `/goal resume`, confirm the next round starts and its close does not re-hold, then answer a new ask and confirm it withholds again.
