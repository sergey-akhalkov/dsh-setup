# Tasks

The host implementation lives in one shared file,
`packages/plugin-goal-continuity/src/host/index.ts`, so the alias and the resume acknowledgment are
one serial lane; the tests and locale follow it.

## 1. Decision alias and replayable resume — `packages/plugin-goal-continuity/src/host/index.ts`

- [ ] 1.1 Resolve a decision's `askCallId` alias: when it is not a dispatched call id, match the latest ask whose public question id equals it within the active goal's lifetime (from the goal's creation), validate that call's recorded answer, and store the resolved call id. The alias is refused with no active goal or an unestablished creation boundary. Use the canonical call id in the stored decision, the withholding subject, the notice, and the standalone close's `userDecisionRecorded` comparison.
- [ ] 1.2 Write a bounded `.dsh` acknowledgment on a successful explicit owner `/goal resume` only, scoped to the goal id, the ask named by the persisted hold, and that ask's observed answer event; exclude supervisor `resumeWithRetry` calls, rejected resumes, and a different goal. Replay verifies the command against trusted session evidence and covers only the held ask, never a later answer. Persist the acknowledgment even when another wait withholds continuation, admit no new round while any wait remains, and reconstruct evicted coverage from trusted session evidence.
- [ ] 1.3 Recognize an existing `user_decision` hold by its goal, subject, and the session's current answer for that ask (no new withholding reason).
- [ ] 1.4 Tests: a call-id decision is unchanged; a question-id alias with its answer succeeds and records the call id; an unknown id and a still-pending id are refused; a replacement goal and a goal-less checkpoint refuse an alias; an unestablished creation boundary is refused. An answered hold is released by an explicit `/goal resume`; a pending ask, a second pending ask, an automatic resume, and a stale goal id are not; the second-pending-ask case persists the first acknowledgment, admits zero rounds, and does not recreate the hold when the second ask settles; with A held and B answered later, one genuine resume covers A only and B remains outstanding; a hold with an unrelated answered ask and no fresh plan survives; nine acknowledgments with an evicted ledger keep the oldest answer covered after settlement and restart; a fabricated or edited record releases nothing.

## 2. Surfaces and acceptance — `packages/plugin-goal-continuity/locale/en.json`, tests

- [ ] 2.1 Update the tool description and locale strings for the alias and the resume notice.
- [ ] 2.2 Run the goal-continuity tests, then a live acceptance in a throwaway profile: answer a question A and establish its `user_decision` hold; answer a second question B and keep it pending; run the documented `/goal resume` and assert A is acknowledged, the stored hold names A, the round count is unchanged, and the goal is disarmed; resolve B and assert A's hold does not return; then answer a new ask and confirm it withholds again.
