# Design

## Context

`ask_user_question` is a tool call; its result carries the answers only. The harness knows the
call id (`call_00_…`), and the goal-continuity plugin records it when the ask is dispatched. The
work-checkpoint tool, however, validates `decisions[].askCallId` against the session's
`ask_user_question` calls. A model cannot produce that identifier, so the only identifier it can
carry — the question id it passed to `ask_user_question` — is rejected.

Goal continuation withholds on the recorded evidence: an answered ask whose outcome is not in an
amended checkpoint. The plugin's own `withholding.json` contains the real call id as `subject`, but
that file is an internal state record, not an agent surface. `update_goal` resume re-arms the goal
but deliberately does not fabricate an authenticated decision, so the next close withholds again.

## Decisions

1. Resolve by question id at the checkpoint boundary. When `askCallId` does not name a dispatched
   call, the plugin looks up the latest ask in the session whose question id equals the supplied
   value, reads the recorded answer from that call, and validates it exactly as it validates a
   call-id decision. An unknown or unanswered question id remains a refusal with the current text.
   The resolved call id is canonical everywhere: the stored decision, the withholding subject, the
   notice, and the standalone-close `userDecisionRecorded` comparison all use it, never the raw
   alias.
2. Make an explicit resume replayable, not a one-shot file edit. A successful explicit owner resume
   writes a small `resume-acknowledgment` record scoped to the goal id, the ask call id, and the
   digest of the observed answer. Continuation evidence treats a matching acknowledgment as
   coverage for that ask only — not as a checkpoint decision — so the next settled round does not
   recreate the hold. A newer answer, a different ask, a different goal, or a supervisor-generated
   resume never matches.
3. Owner authority source. The acknowledgment is written only for an explicit `update_goal`
   `resume` call that the host records as an owner action; supervisor-driven `resumeWithRetry`
   calls and rejected or stale resumes produce no acknowledgment and no release notice.
4. Recognize existing pauses, not a new reason string. `WithholdingReason` stays as it is; an
   unamended-answer hold is recognized by its `user_decision` reason plus the recorded goal, the
   withholding subject (ask call id), and the session's current answer for that ask. Clearing it
   rechecks every remaining wait (other unamended answers and unresolved checkpoint bottlenecks)
   before arming the goal.
5. Do not change the ask tool's result shape here; that is a harness concern and the alias keeps
   this fix inside the plugin.

## Risk posture

- Deployment: one owner-controlled harness home; every goal and ask belongs to that owner.
- Trusted authority: only an explicit owner `update_goal resume` call (the documented `/goal
  resume`) may release an answered-ask hold; automatic supervisor resumes and rejected/stale
  resumes are excluded.
- In posture: an answered hold released for the wrong ask or a pending ask is P0; an acknowledgment
  written for a supervisor resume is P0; a release that hides a still-pending second ask is P0;
  missed notice text or a stale alias in the close is P1. The answer digest and goal/ask scoping
  keep the blast radius to one recorded decision.
- Outside posture: multi-owner or multi-tenant homes are not supported; no credential or
  destructive action is involved.

## Risks

- An ask with the same question id repeated in a session: the resolver takes the latest dispatched
  ask, and an alias is refused while that newer ask is pending; only its answer is accepted.
- A resume that arrives while an answer is still streaming clears nothing; the ask stays pending.
- The acknowledgment must be replayable after a restart, so it lives with the goal state and is
  bounded and redacted like the other state records.
