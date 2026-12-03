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
3. Owner authority source. The acknowledgment is written only for an explicit owner
   `/goal resume` command that the host records from the owner source and that successfully
   transitions the intended goal. The `update_goal` `resume` tool is not an accepted alias;
   supervisor-driven `resumeWithRetry` calls and rejected or stale resumes produce no acknowledgment
   and no release notice.
4. Recognize existing pauses, not a new reason string. `WithholdingReason` stays as it is; an
   unamended-answer hold is recognized by its `user_decision` reason plus the recorded goal, the
   withholding subject (ask call id), and the session's current answer for that ask. Clearing it
   rechecks every remaining wait (other unamended answers and unresolved checkpoint bottlenecks)
   before arming the goal.
5. Do not change the ask tool's result shape here; that is a harness concern and the alias keeps
   this fix inside the plugin.

## Risk posture

- Deployment: one owner-controlled harness home; every goal and ask belongs to that owner.
- Trusted authority: only the documented owner `/goal resume` command with its explicit `resume`
  subcommand may release an answered-ask hold; the `update_goal resume` tool is not an accepted
  alias (a negative case), and automatic supervisor resumes and rejected/stale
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

## Review resolutions (2026-11-30)

1. Alias interval: an alias resolves only to an ask dispatched after the active goal's creation; with no active goal the alias is refused, matching the regression test's refusal.
2. Arming order: the remaining-wait check runs synchronously while appending the session event that observes the successful owner command, before the driver can admit a round; the acceptance drives the real `/goal resume` with a second pending ask and asserts the round count never increases.
3. Acknowledgment persistence: a successful owner resume persists the acknowledgment of the identified answered ask even when another wait withholds continuation; settling the other ask must not recreate the first hold.
4. Replay binding: the acknowledgment names the ask carried by the persisted hold and that ask's observed answer event; replay requires a successful owner resume of the same goal positioned after that event and covers only the held ask, never a later answer.
5. Subject match: clearing a `user_decision` hold requires the recorded goal, the withholding subject, and the current answer for that subject; an unrelated answered ask or a persisted bottleneck without an answer keeps the hold.
6. Ledger bound: coverage retires only when its ask can no longer become outstanding (goal ended or ask superseded); evicted coverage is reconstructed from trusted session evidence.
7. Owner entry: only the documented `/goal resume` command carries owner authority; evidence requires the owner source, the explicit `resume` subcommand, no admitted round while a wait remains, and a successful transition of the intended goal, and refuses otherwise. The `update_goal resume` tool is not an accepted alias in this change.

