# Design

## Context

The supervisor in `plugin-goal-continuity` acts only when a goal exists and only at a turn close: it
disarms, resumes, extends, blocks, and steers. The goal service can create a goal, and the driver
starts the next round for an armed goal; the supervisor never starts a turn. The work-checkpoint tool
records a plan and gates the close. The timed question returns `pending` at 300 s. `loop-guard` resets
a degenerate turn and starts an automatic follow-up turn; after its reset limit it stops the turn
finally. The shipped composition disables the legacy checkpoint automation and lets the `retro`
workflow own the close (`checkpoint.automation: false`), so the workflows verifier is the gate that
must understand a decision, not only the legacy goal-continuity gate.

Session `1950ab52` exercised every seam: no goal for 21 h, 8 h 53 min idle after turn 1, four
identical pending questions, eight loop-guard stops, two `blocked` goals, and a manual resume. See
`proposal.md` — Why.

## Goals / Non-Goals

**Goals:**

- Adopt a goal without the model remembering `create_goal`, and never adopt finished or stopped work.
- Turn every non-user, non-physical stop into a bounded, single-owner recovery.
- Make a 300-second pending question produce an eligible, recorded assumption or a withholding.
- Survive a restart with the same stop, decision, and budget state.
- Keep the 1,500-token always-on contract budget and add no new always-on section.

**Non-Goals:**

- Answering through `userQuestions.answer`; no fabricated human answer.
- Changing the stock timed-question tool or the 300-second default.
- A recovery child, a backoff retry loop, a lane gate, or a desktop notification surface.
- A `pending` answer for a question that has no default; that question uses `timeout: -1` and blocks.

## Decisions

### D1. Adoption is eligibility first, threshold second

The supervisor creates a goal only for an eligible turn: root agent, no current goal, no user abort,
no `done` checkpoint, no user-stop marker, and a versioned known-clear state. A **fresh** agent
created in-process initializes known-clear; a **restored** agent with missing state withholds. The
fallback requires at least `autoGoalMinToolCalls` calls (default 20), writes under at least two
distinct first path components, and a `continue` checkpoint or a `todo_write` with a pending item. A
worker start alone does not qualify, and a completed two-group turn with no open todo and no `continue`
checkpoint does not adopt. A `continue` checkpoint adopts on its own. A goal-less user Stop writes no
marker. A `done` checkpoint ends the loop and writes the withholding.

Alternatives rejected: "a write is enough" (adopts a completed one-line fix); "a worker start is
enough" (adopts a completed investigation); "a checkpoint is the only trigger" (a model that never
checkpoints stalls).

### D2. The watchdog re-arms only a known-clear, resumable goal

A timer every `watchdogSeconds` (default 30) reads each supervised root agent. It resumes only when
the goal is active and disarmed, the agent is idle, the last round is older than the grace period,
the state is known-clear, no suppression, marker, or withholding applies, and no recovery claim is
open. A `done` checkpoint, an unresolved or pending decision, a no-effect stop, a spent budget, a
fault, or a user Stop writes the withholding and blocks the timer. The timer never starts a turn,
calls the model, or resurrects a paused, blocked, or withheld goal.

### D3. Durable state: known-clear, marker, withholding, counters

A user Stop, pause, or clear of a current goal writes a local marker with the goal id, revision, and
the last session sequence. The `non-goal` opt-in relaxes the marker only for a Stop of a non-goal
turn; a goal-round Stop, an explicit pause, and an explicit clear always write it. The marker is
cleared **only** by a later direct user message; a checkpoint or recovery completion MUST NOT clear it
(the session sequence rejects a stale completion). The marker also blocks both adoption paths,
including after the goal was cleared. A failed marker write SHALL invalidate the clear record or write
a fault; when the state directory itself is read-only, the restart SHALL check the last durable
Stop evidence in the session log before rearming. A second local record carries a versioned
`known-clear` state and the withholding (`done`, `user_decision`, `pending-decision`, `no-effect`,
`budget`, `fault`). A new goal or an adopted goal initializes `known-clear`; a missing or unreadable
state on restart withholds. The withholding is released per reason and identity: a budget increase
releases only `budget`; a pending decision only its answer or authenticated assumption; `done` only a
new goal; `no-effect` only a new plan; a user Stop only a later direct message. A `user_decision`
withholding created without a dispatched ask is released only by direct input that answers, withdraws,
or supersedes that identified decision; a status inquiry or a mere mention preserves the withholding,
and unrelated pending decisions stay. A resume checkpoint releases only `no-effect` or
`fault`, never `done` or a pending decision. Consumed resumes and
extensions are reserved durably **before** the goal mutation, and a crash between the reservation and
the mutation does not refund or double-charge. A restart with `resumeAfterRestart: false` keeps the
restored goal ineligible for the watchdog until a qualifying later user event.

### D4. A decision is answered or assumed; no default means no timed wait

Every goal-round question that offers a default carries a reversibility statement and marks the
default option (the first `(Recommended)` label). The checkpoint records
`decisions: [{ id, askCallId, kind: answered | assumed, option?, answer?, selected?, reversible?, at }]`:

- `answered` — the human answer; carries the selected option, the custom `answer`, or the
  multi-selection as returned.
- `assumed` — the default taken on `pending`; requires the `askCallId` of a successful timed ask, the
  **declared default option**, `reversible: true`, and `defaultOnPending: true`. Only a reversible
  **operational** choice qualifies; scope, product, a new feature, publication, a credential,
  physical intervention, and a destructive action never do.

The checkpoint tool authenticates **both** kinds at write time against the session's events: an
`answered` decision must match the actual result or late reply, and an `assumed` decision must match a
still-pending ask and the declared default. The agent SHALL obtain a successful authenticated
`assumed` checkpoint before acting on the default; while the question remains pending, only
independent work proceeds, and an inconclusive review leaves the default unauthenticated. The
question review is amended for this model: an
operational question with a declared reversible default is allowed and its classification recorded;
a user-only question is allowed; only a question the agent can take itself with no default is denied.
The review record and its cache key use the complete decision digest; when the reviewer cannot inspect
the fields needed to classify the default, assumption eligibility is withheld. The operational check
applies to `assumed` only, so an authenticated human answer to a user-only question is accepted. The tool returns a write-time digest of the persisted record; the verifier binds
the decision to the latest host-observed checkpoint call id and that digest, checks for a newer reply
to the `askCallId` before accepting an assumption, and never lets a failed overwrite or a file changed
after validation authorize the close. A pending ask with no outcome is a `pending-decision`
withholding; the supervisor starts no round. A question without a reversible default uses
`timeout: -1` and blocks.

### D5. The duplicate guard reserves at dispatch and releases on failure

A `tools/pre-execute` gate records a **provisional** reservation when a goal-round question is
dispatched, keyed by the normalized question subject plus the current bottleneck id. The reservation
becomes an answerable pending decision only after the tool result is a successful timed ask; on
denial, cancellation, or execution failure it is released so a legitimate retry is allowed. A
review-denied operational question records no assumption and names the next action the agent can take
itself. A second ask for the same subject is denied while the reservation or outcome is current,
including a new goal round or a restart. A different subject is a different decision. The key is a
digest of the complete canonical decision-bearing fields taken before display truncation. On restart,
a provisional reservation without durable dispatch evidence is released; one with answerable-question
or reply evidence is retained. A direct turn with no current decision is not gated.

### D6. One owner per next turn; terminal evidence vetoes recovery

A `loop-guard` reset already starts an automatic follow-up turn. The follow-up owns the reset
recovery; the supervisor does not resume on a reset and does not start a second turn. When the
follow-up settles with a resumable checkpoint and no user Stop, the supervisor clears the reset
suppression and the ordinary reconciliation resumes; a done plan or user Stop withholds. A follow-up
that closes below the checkpoint threshold with no fresh checkpoint SHALL either resume under a
bounded continuation notice or record a visible stop naming the next action; it MUST NOT leave the
goal disarmed with no settlement. A
`recovery.enabled: false` setting blocks only the causes owned by compaction recovery (final,
`max-tokens`, agent error, transport); a reset still hands off to the guard's follow-up.

A final/error stop enters the ladder: claim recovery for the goal revision and settled turn **before**
starting compaction; every resume path (driver, watchdog, reconciliation) honors the claim. Compact
and resume once. Before the resume, re-read the latest plan: a `done` plan, an unresolved decision, a
pending decision, or a user Stop vetoes the resume even when the terminal policy owns the notice. If
compaction is unavailable and no veto applies, the session budget or hard cap is spent, or recovery
is disabled, block with `continuity-stopped` and a visible reason; an initial resume refusal enters
the retry ladder, and a refused retry blocks. The ladder does not bypass the cap. A
user Stop wins and releases the claim. A restart that finds an open claim SHALL settle it against the
goal revision and turn; when the compaction cannot be verified, it blocks visibly instead of
resuming.

### D7. Status and policy visibility

Every adoption, resume, recovery step, assumption, pending decision, and stop writes one line to
`.dsh/goal-continuity/<session>/status.json` and one bounded non-waking notice. The effective
`defaultOnPending` is rendered into the working-principles prompt and is false when the question
review or checkpoint tool is unavailable or disabled, so the prompt never directs an assumption the
installed profile cannot authenticate. `registerContract` in
`packages/plugin-working-principles/src/host/index.ts` must receive the effective policy through a
prompt variable (or a second section with a documented budget), including when goal-continuity is
absent; the literal `interpolate: false` path is changed for this variable and the assembled prompt is
tested for both switch values.

### D8. Configuration resolves fail-loud

`autoGoal` (`checkpoint` | `substantial` | `off`, default `substantial`), `autoGoalMinToolCalls`
(default 20), `watchdogSeconds` (default 30), `watchdogGraceSeconds` (default 60), `defaultOnPending`
(default true), `recovery.enabled` (default true), and the existing `maxSessionResumes`.
`resumeAfterRestart` is `false` | `true` | `unattended`; missing state counts as present. The shipped
default is `unattended`; origin does not affect the decision. `scripts/validate-composition.ts` must
assert the new effective defaults.

## Risks / Trade-offs

- **Adoption after a completed fix** → the threshold requires two written groups or a checkpoint; a
  worker-only investigation and a one-file fix stay normal answers.
- **Restart revives finished work** → the versioned known-clear state, withholding, and marker are
  written before the settle; missing state withholds; the marker clears only on a direct message.
- **A wrong assumed default** → only the declared default of an eligible reversible operational
  choice, authenticated at write, with the policy on; a late answer supersedes it.
- **A pending ask with no outcome** → a withholding; the next round does not start.
- **A checkpoint file is stale** → the verifier reads the latest host-observed call and digest, not
  the file alone.
- **Recovery races the watchdog** → the recovery claim precedes compaction and every resume path
  honors it.
- **A crash mid-charge** → the durable reservation precedes the mutation; restart reconciles.
- **Loop-guard reset races the ladder** → the reset follow-up owns the turn; the ladder handles only
  final/error stops; disabled recovery does not disable the follow-up.

## Migration Plan

1. Land the supervisor, adoption, watchdog, state, decisions, recovery, and status tests with the
   config defaults; update the workflows `retro` verifier and its test.
2. Update the contract, the working-principles prompt registration, `docs/autonomy.md`, and
   `scripts/validate-composition.ts`; run the budget test, `pnpm validate:composition`, and
   `pnpm validate:repo`.
3. Rollout: new sessions compose the new row; existing sessions keep their composition. A legacy
   prompt-only worker start lacks the new tag evidence and expires; it is not replayed as a valid
   assignment. Rollback is the previous package version; `autoGoal: off`, `defaultOnPending: false`,
   and `recovery.enabled: false` are profile opt-outs.

## Open Questions

None.
