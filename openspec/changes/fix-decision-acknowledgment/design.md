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
2. Keep the recorded call id canonical. The stored decision, the withholding subject, and the
   notice use the resolved call id; the question id is only an input alias.
3. Make an explicit resume authoritative. `update_goal resume` clears the
   `answered-decision` withholding for the named ask (when the goal id matches and the answer is
   still current) and records one notice. A resume cannot fabricate a decision: it only releases
   the withholding, so the next checkpoint/close still validates any new ask.
4. Do not change the ask tool's result shape here; that is a harness concern and the alias keeps
   this fix inside the plugin.

## Risks

- An ask with the same question id repeated in a session: resolving to the latest dispatched ask is
  the intended semantic, and an older answered ask is not retried.
- A resume that arrives while an answer is still streaming: the resume clears only a recorded
  answer; a pending ask keeps withholding as today.
