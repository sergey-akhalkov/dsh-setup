# Design

## Context

See [proposal.md](proposal.md) for the session evidence and the Tier 1 decision. The current code
already has the substrate: a timed question returns `pending` after 300 seconds, the question review
can classify an operational default, the checkpoint record carries `answered`/`assumed` decisions,
and the workflows `retro` verifier accepts an `assumed` decision authenticated at checkpoint write.
The stop comes from three transitions: a pending ask writes `pending-decision` and no round starts; a
`user_decision` plan without an authenticated decision withholds; and a terminal stop calls
`ctx.goals.block(continuity-stopped)`, which only a direct human `resume` clears. The assumption is
model-authored, so a model that says "no permission assumed" is enough to stop the goal.

This design keeps the existing records and adds one host-owned record plus four behavior changes. It
is written against the post-`add-autonomy-loop` spec text: that change supplies adoption, the
watchdog, the durable withholding, the `assumed` decision, and the duplicate guard. Apply this change
after it is archived, or reconcile the shared requirements at its archive.

Four properties the reviews forced into the design: **one eligibility rule** for review, continuation,
checkpoint merge, and the workflows verifier; **in-process trust** for the assumption, binding the
complete classification including `resource`; **no resume while an outstanding decision has no
authenticated outcome**, whatever its classification; and **write-time rejection** as the
authoritative enforcement point for an inadmissible resource, so the close verifier needs no new
policy input.

## Goals / Non-Goals

**Goals:**

- A pending question with an admissible reversible default never stops the goal; the host records the
  assumption and the work continues without a model step that could be forgotten.
- The question review and duplicate guard cover the agent-initiated turns where the session actually
  stopped, not only the rare goal round.
- A terminal stop is retried with a changed route before it blocks; a wall cannot end the goal on its
  first occurrence.
- The owner can see every assumption, and a late answer overrides it.

**Non-Goals:**

- No default for an irreversible, destructive, credential, publication, product, or user-performed
  physical action.
- No auto-answer: an assumption is a recorded assumption, never a fabricated user reply.
- No new tool, plugin, dependency, DSH core change, or second timer; the shipped 300-second question
  timeout is reused.
- No change to the loop-guard detection thresholds; `fix-loop-guard-progress-budget` owns those.
- A pre-goal ask stays unguarded until the first adoption; the replay records that limit instead of
  claiming coverage it cannot have.

## Decisions

### D1. One eligibility rule, carried by the review classification

The question review classifies an allowed operational question with `default`, `reversible: true`, and
a `resource`:

- `workspace` — a reversible means inside the agent's own workspace (tool, order, retry, test-only
  flag, helper);
- `granted` — a reversible restore-after change to a user-owned resource the dated standing grant
  covers (the stand mode fixture);
- a `user-only` classification has no default.

The single rule used by the review gate, the assumption writer, the checkpoint merge, and
continuation is: `resource: workspace` is admissible under either `assumptionPolicy`; `resource:
granted` is admissible only under `reversible` **and** with a covering grant; `user-only` is never
admissible. `assumptionPolicy: operational` (plugin default) therefore admits only workspace means;
the setup ships `reversible` to admit the grant-covered fixture. The two policies differ observably on
the identical question.

The review trust key SHALL include the complete classification, `resource` included: a cached or
persisted verdict is promoted only when it matches the in-process trusted result. Changing only
`resource` on disk must not turn a withheld `operational` fixture into an admissible one.

Before writing the assumption, the supervisor SHALL re-read the standing grant(s) and confirm the
same dated grant still covers the action. A grant withdrawn or changed during the 300-second wait
keeps the withholding: the original review digest captured the grant at review time and cannot prove
it still applies.

The review gate still allows the question under either policy: with `operational` the pending result
simply keeps the withholding, and with `reversible` it becomes an assumption. A grant-covered action
the agent may take itself should be `not-blocker` with that action as the next step, so the agent
proceeds without asking; `resource: granted` is for a question where the user's answer is genuinely
needed but the reversible default is safe to take.

### D2. The host records the assumption and keeps its own trust

On a goal-scoped, agent-initiated timed ask result of `pending`, when D1 admits the default, the
supervisor writes
`.dsh/goal-continuity/<session>/assumptions/<askCallId>.json` with the ask call id, decision id,
question digest, bounded option labels, assumed option, policy basis, classification and review
digest, goal id and revision, and time. The record is bounded, redacted, atomic and untracked.

**Only a single-question ask is assumption-eligible.** A call carrying several questions writes no
record and waits as a batch: one reversible default must not release a sibling user-only question.

The file is audit and merge input, not authority. The supervisor keeps an in-process
`trustedAssumptions` map written together with the record, and **only that in-process evidence
releases dependent work**. It is keyed by the goal id and a decision digest (ask call, question,
declared default, complete classification including `resource`), not by the goal revision alone: an
ordinary resume or round increment preserves trust; a goal edit, pause, clear, completion, or a
direct message that changes the objective invalidates it. A forged or edited file leaves the
withholding in place, and a failed write leaves it in place too.

The durable counterpart is a **goal epoch** (goal id, objective digest, and a material-change counter)
carried by a checkpoint that contains an assumed decision: any objective edit, including a revert,
advances the counter, while an ordinary resume, round increment, or round-cap extension preserves the
epoch. An assumed decision with a stale epoch does not authorize a close; the close requires an
amended checkpoint. The ask and its review are bound to the same epoch, so an edit during the timed
wait keeps the withholding and requires a fresh review, and an edit-then-revert cannot restore the
old authorization. The verifier receives the current epoch through `checkpointOptions`; a goal-less
adoption checkpoint has no assumed decision and therefore no epoch.

**A model-supplied `assumed` decision is not an alternative path.** It requires the same trusted host
assumption as a merged one: a model that restates the declared default after a failed host write must
not release dependent work. An authenticated human answer remains admissible on its own.

After a restart the in-process trust is empty. The supervisor re-runs the question review **once for
the original ask** (not a new ask; the duplicate guard does not apply) to re-establish the
classification and the trust. This is a narrow exception to the cache-reuse rule: it is charged to
the existing per-goal review budget, and the cached file alone never restores trust. If the re-review
is unavailable or denies, the withholding stays. When the restart finds an **armed** goal with a
pending ask, with or without a durable assumption, the supervisor SHALL disarm the goal, write a
pending-decision withholding, re-review, and re-arm only after the review succeeds and the ordinary
continuation checks permit. The armed-restart branch must check the session's pending ask before
returning; a missing assumption file is not a reason to proceed. The fresh review applies only when
the original turn was agent-initiated: a direct-user ask stays withheld, consumes no review budget,
and never acquires an assumption. Writing the withholding alone does not stop an armed driver, so
the disarm comes first.

The agent continues on the default only when the host confirmed the assumption for that specific ask
(the notice says so). A direct-user turn, a turn with no active goal, a multi-question ask, and a
failed write produce no confirmation, so the contract directs independent work while the dependent
action waits.

### D3. A pending assumption settles the ask; an unassumable one holds only its lane

`unsettledAsk`, `evidenceStop`, and `planStop` accept an in-process authenticated assumption for the
pending ask and start no stop. The checkpoint merge in D7 makes the same fact visible to the
workflows verifier at the next close.

A pending ask whose default is not admissible keeps the withholding. The withholding stops the next
**goal round**, not the current turn: the current turn continues independent work, the checkpoint
marks the dependent lane `blocked` with its blocking id, and an independent lane stays `running`.
A worker already started for an independent lane continues; only a lead-owned lane that needs a new
turn waits. The notice names the dependent lane and the decision.

That turn still closes as a **withheld** close: the workflow refuses a green close while the
checkpoint names the unresolved `user_decision`, the turn ends after the gate's bounded refusals with
the visible UNCHECKED notice, and the independent work is preserved. The next goal round waits. This
is the documented withheld close, not a contradiction between "continue independent work" and "no
next round".

The continuation and withholding-release paths SHALL read the authenticated decisions **persisted by
the successful checkpoint record**, not only the model's original call arguments. The host merge and a
persisted late answer are invisible to a reader that parses `event.data.arguments`, which is the
current `checkpointDecisionAskIds`/`latestCheckpointPlan` path.

### D4. Review scope is any agent-initiated turn of an active goal

The question review and the duplicate-decision guard drop the `turn.goalRound` test and apply when
the goal is active and the open turn was not opened by a direct user message. A direct human turn
stays unreviewed: a question the user invited is not a pause to review.

The session's 3.6 questions came from notification-driven turns, and the four repeated stand
questions came before the goal existed. The expanded scope covers the first class; the pre-goal
repeats are covered only after the first adoption, and an ask made before that opportunity stays
unguarded. The replay asserts that boundary rather than claiming the pre-goal ask is fixed.

The reviewer prompt distinguishes a reversible restore-after fixture on a grant-covered resource
(`operational`, `resource: granted`) from a physical action only the user can perform, an irreversible
environment change, a product decision, a credential, and a publication (`user-only`).

### D5. A terminal stop retries before it blocks

A `loop-guard:final`, `max-tokens`, agent error, or unrecognized hook keeps the existing one claimed
compaction and resume. When compaction is unavailable or the resume fails, the supervisor does not
block immediately:

1. it writes a `wall` record and a status line naming the cause and the next action from the latest
   checkpoint;
2. it increments a consecutive count **keyed by goal id**, not by revision or turn; revision and turn
   only deduplicate one attempt. The count persists across resumes and revisions, so three distinct
   resumed turns reach the bound;
3. it disarms the goal and resumes it once with a changed-route directive: "the previous attempt hit
   <cause>; do not restate it; execute <next>". The terminal-stop handler owns this resume; the
   watchdog is a fallback, and with `watchdogSeconds: 0` the handler still performs exactly one
   resume. A test starts the reconcile event and the watchdog tick together and asserts one resume;
4. an effective round (a successful write, worker start, or checkpoint) resets the count; a round
   that makes no progress increments it.

An **outstanding decision without an authenticated outcome** — regardless of its classification,
including a `granted` fixture under `operational` or a failed assumption write — vetoes every
recovery resume, exactly as it stops the next round. A `done` plan, a user Stop, a spent session
budget, and the hard round cap keep their own done withholding, marker, or block. Only retryable
infrastructure failures with no outstanding decision enter the ladder. A terminal round already in
the ladder is governed by the retry count: the ordinary two-round no-effect rule still applies to
rounds outside the ladder and does not veto the next retry.

An ordinary compaction error or an empty safe range enters the ladder. A busy compactor keeps the
claim and waits for idle. Agent disposal preserves the interrupted claim without a resume or an
increment. A user cancellation is a user Stop: it retains the Stop marker, releases the claim, and
skips the resume and the increment. An unverifiable open claim keeps its own block.

If the handler's own retry resume fails because the goal service rejects the mutation, the supervisor
releases the recovery claim and the retry reservation and writes a visible `continuity-stopped` block
with the reason. It does not wait for a settlement that cannot come; a persistent resume failure with
the watchdog disabled still ends in a visible final state.

At `recovery.maxContinuityStops` (0-10, default 3; 0 blocks as today) the supervisor stops retrying
and steers one wall-question requirement: the next round must ask 2-4 options with one recommended
reversible default (continue on a narrowed route, switch to a fresh worker route, stop and report).
The normal 300-second assumption applies. The wall state distinguishes `steered`, `dispatched`, and
`answered/assumed`: if the steered turn settles without a dispatched ask (agent error, review denial),
the supervisor blocks with `continuity-stopped`, names the failed steer, and does not reissue it. A
terminal stop that recurs after a **dispatched** wall question without progress is the last resort:
block with the options in the reason. A dispatched wall question that returns `pending` follows the
ordinary 300-second assumption; the next round takes the confirmed recommended route with no
duplicate ask, and that successful path is tested end to end.

### D6. Configuration and defaults

- `assumptionPolicy`: `operational` (plugin default) | `reversible` (setup default), fail-loud.
- `recovery.maxContinuityStops`: integer 0-10, default 3; 0 keeps today's immediate block and is the
  documented rollback value.
- `defaultOnPending` remains the master switch; when false, no assumption is recorded and the
  contract renders `timeout: -1`.
- The setup's `defaults.yml` ships `reversible`; a standalone plugin install keeps `operational`.
  A profile may override either field; the composition validator asserts the shipped values.
- The rendered `{{goal_default_on_pending}}` value names both settings: `enabled (operational)`,
  `enabled (reversible)`, or `disabled`, so the contract never describes a policy the profile lacks.

### D7. Merge, write-time enforcement, visibility, and supersession

The `work_checkpoint` tool merges the authenticated host assumption into `decisions` as an `assumed`
entry when the model supplied none, after the same D1 rule, before the digest; the model's own entry
wins only when it is backed by the same trusted host assumption. The persisted record is the
authority for the supervisor and the close gate.

Write-time rejection is the authoritative enforcement point for an inadmissible resource: the
checkpoint tool refuses the `assumed` entry with the diagnostic, so no record with a `granted`
decision under `operational` is ever written. The close verifier verifies the written, authenticated
record and needs no resource-policy input; its "inadmissible resource" case is the failed write, not
a new close-time check.

A checkpoint containing an assumed decision carries the goal epoch (goal id, objective digest, and
the material-change counter); any objective edit after the write, including a revert, makes the
decision stale, and the close refuses until an amended checkpoint. The workflows verifier receives the
current epoch through `checkpointOptions` and compares it; the resource policy stays write-time.

Every assumption appends one status line and one non-waking notice naming the question id, the
assumed option, the policy basis, and that the question stays answerable. A late answer records an
`answered` decision in the next checkpoint and sets `supersededBy` in the assumption record. When it
contradicts the assumed option, the next round applies the answer as a **new route/action**, not a
repeat of the already-restored fixture, and the checkpoint records the correction; the test asserts
the next round's route or state, not only the persisted answer. The assumption record is never
presented as a human answer.

## Risks / Trade-offs

- **A wrong reversible default runs without the owner** → it is limited to a declared default, an
  admissible resource, and (for `granted`) a covering grant; the record and notice make it visible; a
  late answer corrects the next route.
- **A forged assumption file** → only the in-process trusted record releases work; a file alone
  leaves the withholding; the trust key includes the complete classification, so a changed `resource`
  does not authorize the fixture; a restart re-reviews before trusting.
- **A model restates the default after a failed host write** → the model-supplied `assumed` entry
  needs the same trusted host assumption; a human answer stays the only independent path.
- **A restart loses the review trust** → the one re-review restores it as a charged cache exception;
  if it is unavailable, the withholding stays.
- **A batched ask mixes a reversible and a user-only question** → no record is written; the batch
  waits, so partial coverage cannot release the sibling.
- **A grant is stale or over-broad** → the reviewer reads the dated grant and the resource; a grant
  that does not name the resource or scope does not authorize `resource: granted`.
- **The retry ladder masks a real failure** → the count is bounded, keyed by goal, and reset only by
  an effective round; an outstanding decision, done plan, user Stop, spent budget, or round cap is
  not retried; a failed retry resume ends in a visible block.
- **A wall question never dispatches** → the failed steer blocks once and is not reissued.
- **An unassumable decision stops only its lane** → the current turn and already-started workers
  continue; the close is withheld with the visible UNCHECKED notice; a lead-owned lane that needs a
  new round waits, and the notice names it.
- **Two changes touch the same requirements** → apply after `add-autonomy-loop`; do not archive both
  in one step.
- **Token budget** → the contract clause is rewritten within the existing 1500-token budget; the
  budget test enforces it.

## Migration Plan

1. Land the config, the assumption record and trust, the review-scope change, the continuation and
   recovery changes, and their tests as one serial host lane.
2. Update the reviewer prompt, the contract, the prompt rendering, and the docs; run the budget test.
3. Update the setup defaults; in the serial integration lane run `pnpm build`, then `pnpm gen`,
   assert the composition, and run the generation and composition drift checks after groups 1-3
   merge.
4. Rollback: `assumptionPolicy: operational`, `defaultOnPending: false`, or
   `recovery.maxContinuityStops: 0` (supported and tested: no retry, block as today); the previous
   package version restores the old behavior. Existing sessions keep their composition; a new session
   picks up the change.

## Open Questions

None.
