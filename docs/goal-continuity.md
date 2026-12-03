# Goal continuity, user-decision review, and work checkpoints

`@dsh-studio/plugin-goal-continuity` keeps an active goal alive across recoverable harness stops,
adopts a goal for an eligible substantial root turn that has none, re-arms an idle goal from a
watchdog, reviews every model-proposed goal block and every goal-round user question with one
independent, bounded, read-only model call before either can end or hold the run, and requires one
structured work checkpoint before a substantial root turn closes and at each configured step interval.
The supervisor is deterministic except for that review call and one bounded compaction recovery; it
never starts a turn. The checkpoint gate steers but never starts, continues, or cancels a turn, and
never changes the goal.

A checkpoint's `outcome: done` is the only field that stops automatic continuation: it is correct
exactly when the whole objective is achieved. A pause with any planned work left (a review round, an
adoption, an archive, a release) is `continue` with a bottleneck and its next action, so the agent
never has to be restarted by hand. `done` on an unfinished objective is the one mistake that turns a
long campaign into repeated manual resumes.

## Blocker definition

A goal may be marked `blocked` only when the next step needs the user: an action only the user can
perform, or knowledge only the user has. A restart, a credential, a product decision, a publication,
or data only the user has are blockers. Difficulty, uncertainty, remaining work, a library,
sibling-repository, test, or testability change, and a permission the runtime already grants are not
blockers. A blocker names exactly one user-only action; a menu that also offers an authorized code
option is not a blocker. The always-on working contract carries the same rule.

## The user-decision review gate

The plugin registers one `tools/pre-execute` waterfall listener with two subjects: a proposed goal
block and a goal-round question. The `blockReview` section keeps its name, and its
`reviewQuestions` switch controls only the question subject.

### Block subject

It reviews a root agent's `update_goal` call only when all of these hold:

- the caller is a root agent with an active current goal;
- `action` is `blocked` and the call's `goal_id` and `revision` match the current goal;
- the open turn is not an explicit user block request;
- the call is a direct-human turn, or a goal-round call at or above the effective
  `blockedAfterConsecutiveRounds` threshold.

A goal-round call below the threshold is left to the goal tool's own rejection and consumes no
review budget. A direct user message that does not explicitly ask for the block is reviewed even
below the threshold, because the goal tool's direct-human authority would otherwise accept it
unreviewed. Only an explicit block request skips the review.

A `not-blocker` verdict denies the tool call with the reviewer's concrete next action and the
`GOAL_BLOCK_REVIEW_REJECTED` code; the goal stays active. A `blocker` verdict lets the call proceed
and injects a notice naming the exact user-only action that the closing message must carry.

### Question subject

With `blockReview.reviewQuestions: true` (the default) the same gate also reviews a root agent's
`ask_user_question` call when all of these hold:

- the caller is a root agent with an active current goal;
- the open turn is a goal round of that exact goal, so a direct user message is never reviewed;
- `blockReview.reviewQuestions` is true.

The subject is the call's JSON-normalized arguments, bounded and redacted like a block reason; the
reviewer judges the proposed question and its options without a typed question schema. A
`not-blocker` verdict denies the call with the reviewer's concrete next action and the
`GOAL_QUESTION_REVIEW_REJECTED` code; the goal stays active and the turn continues in place, so the
model takes that next step directly and records no assumed decision: the call was never dispatched,
so there is no pending ask for the checkpoint to authenticate. An assumption is recorded only after a
dispatched ask returns `pending` and the review classified its declared reversible default as
operational. A `blocker` verdict lets the question proceed to the user. An allowed operational
question carries the reviewer's `classification` (`kind: operational`, the declared default,
`reversible: true`); the review record and its cache key include the complete decision digest, and the
classification is persisted by ask call id under
`.dsh/goal-continuity/block-review/<goal-id>/questions/` for the checkpoint tool's write-time
authentication. A user-only classification carries no default, so its pending result can never become
an assumption. The gate never starts, continues, or cancels a turn and never blocks, pauses, resumes,
or completes the goal.

The same gate keeps the duplicate-ask guard: a goal-round question reserves a provisional decision at
pre-execute, keyed by the complete canonical decision fields plus the current bottleneck id. A
successful timed ask promotes it; a denial, cancellation, failure, or a restart without dispatch
evidence releases it. A second ask for the same decision is denied while the reservation or recorded
outcome is current, including a new goal round after a restart; a different decision is allowed.

Question and block reviews share the digest-bound cache, the per-goal `maxReviewsPerGoal` bound, the
`onReviewError`, `onUnavailable`, and `onExhausted` policies, and the reviewer preset and allowlist.
The digest includes the subject kind, so identical block and question text never share a verdict.
`blockReview.enabled: false` disables both subjects; `reviewQuestions: false` disables only the
question subject.

A residual limit remains: the stock `ask_user_question` row runs in `legacy` mode, so a genuinely
user-only question still holds the turn until the user answers. Switching that row to `timed` is an
owner-level profile decision outside this bundle; the gate removes the unjustified waits, not a
justified one.

## Shared read-only reviewer

The review gate uses a fresh-context child, started through `ctx.subagents.startActivation` with the
configured provider, model, reasoning effort, and the independent `goal-reviewer` preset. The
fragment declares that preset with `@deepseek-ai/dsh-agent-preset`: a persona, `read` only (no
`write`/`edit`), and `grep`/`glob`. The bundle applies the enforcement, not the preset list alone:
when the child is announced through `agent/created`, the plugin calls
`agent.ctx.tools.restrict({ allow: ['read', 'grep', 'glob'] })` on the child's own scope. That
allowlist is the only reader of the preset; there is no second preset row.

The preset is not a human choice, so the plugin keeps it out of the Web mode roster: it filters the
`agentPresets/list` Remote projection that the client's picker reads, while the registry keeps the
mounted preset for the child start path. Disabling the plugin row stops filtering and the
declaration becomes visible again.

That scope inherits the preset tools and the global tool layer, so the allowlist keeps the preset's
read tools and filters inherited globals such as `mcp_call`, `delegate`, the shell, and the goal
tools. A restriction in the preset's shared scope would see its own tools as current registrations
and throw; the child scope is the only correct place. A parent `danger-full-access` override cannot
re-add a mutation tool through the sandbox: the effective tool surface is the allowlist, so the
session sandbox is deliberately not the enforcement. A provider that cannot select the preset, a
missing provider or preset, a child that inherits the parent context, or a failed restriction makes
the review unavailable; an unavailable review follows `onUnavailable`.

The reviewer prompt ships as `assets/blocker-review.md` in the package, and the manifest lists it so
the setup vendors it with the plugin.

## Review evidence

One review receives a bounded, redacted bundle:

- the goal objective, rounds started, and round cap;
- the subject — the block reason or the proposed question — treated as a claim to verify, not
  evidence;
- the last three goal rounds' tool calls and results (bounded per call and per round);
- the recent direct user messages and the runtime permission policy from the session;
- the workspace `AGENTS.md` and the local grant ledger;
- the workspace path with a read-only instruction.

The reviewer prompt defaults to `not-blocker`, names the user-only definition and the non-blocker
examples, rejects a menu without a declared reversible default, distinguishes a test-only route from
a production behavior change, and requires exactly one fenced JSON verdict. Its question section
answers whether the agent can answer the question itself: scope-narrowing, partial acceptance,
deferring, and avoiding difficulty are `not-blocker`; the model's own `(Recommended)` label is not
evidence of necessity; a question that declares a reversible operational default is allowed with the
`operational` classification so its timed `pending` can become an authenticated assumption. `blocker`
requires `userAction` unless it carries an operational classification; `not-blocker` requires
`nextStep`; prose, several verdicts, missing fields, or unknown fields are a review error, never a
blocker. Machine paths and obvious credentials are redacted before the evidence leaves the process.

## Standing-grant ledger

A user grant is recorded durably with its date and scope in the workspace `AGENTS.md` or in
`.dsh/goal-continuity/grants.json` (machine-local, ignored by git). Both files are part of the review
evidence, so a permission block for a covered action is reviewed as `not-blocker` and denied. A grant
covers means only; it never authorizes a new product requirement, destroyed data, a credential, or a
publication unless it names it, and a foreign or stale grant does not apply.

## Review records, cache, and budget

Each review writes one atomic record under the workspace's local state:

```
.dsh/goal-continuity/block-review/<goal-id>/<digest>.json
```

The record names its `subject` (`block` or `question`) and carries the bounded, redacted subject
text. The digest covers the objective, the subject kind and text, and the evidence bundle. A matching
digest reuses the recorded verdict without another model call. The per-goal review bound
(`maxReviewsPerGoal`, default 3) is shared by both subjects and stops unbounded spend; differing
evidence does not reset it, only raising the bound does. A review that starts but then fails
(timeout, abort, invalid verdict) still consumes one unit of the bound; an unavailable target spends
no model call and consumes none. Every step that allows an unverified proposal (`onUnavailable`,
`onReviewError`, or `onExhausted` set to `allow`) writes a record marked `verified: false` and injects
a visible notice naming the policy. An `allow` policy is the only way an unverified block or
question can take effect.

## Continuation decisions

Automatic continuation is a decision, not a reflex. Before it resumes a goal, the supervisor reads
the session's latest successful `work_checkpoint` plan and requires three things.

- **A user Stop ends continuation.** A Stop, pause, or clear of a current goal writes a durable
  marker; only a later direct user message clears it, so a stale checkpoint completion cannot. The
  shipped `resumeAfterUserStop` default is `never`: a user abort suppresses automatic resumes until
  the next direct user message, and it disarms an armed goal so the driver cannot admit another
  round. `non-goal` stays available as an opt-in that submits a Stop on a non-goal turn to the
  evidence rules instead of stopping unconditionally.
- **Evidence decides.** A fresh plan (recorded in the settled turn or the turn before it, and after
  the most recent direct user message) with `outcome: done` stops continuation. A plan naming a
  `user_decision` bottleneck continues only when the checkpoint carries an authenticated `answered`
  decision or an eligible `assumed` decision for that bottleneck; otherwise it stops with the
  `user_decision` withholding. A timed ask that is still pending, or an answer without its amended
  checkpoint, withholds with `pending-decision` or `user_decision` and starts no round. The goal
  phase never changes, so a direct message or `/goal resume` continues the work.
- **Two no-effect rounds end continuation.** A goal round that made no successful write, no worker
  start, and no successful checkpoint is a no-effect round; every settled goal round counts whatever
  its end reason. The second one in a row stops continuation the same way. An effective round, a
  fresh resumable checkpoint, or a direct user message resets the count.
- **A loop-guard reset belongs to the guard's follow-up.** The supervisor resumes nothing, records
  one notice, and leaves the goal active and disarmed. A follow-up that settles with a resumable
  checkpoint releases the reset suppression and the ordinary rules resume; a done plan or a user Stop
  withholds; a follow-up with no checkpoint records one visible stop instead of leaving the goal
  disarmed without a settlement.
- **A terminal agent stop gets one recovery.** A `loop-guard` final stop, an unrecognized hook
  cancellation, `max-tokens`, an agent error, or an exhausted transport claims recovery for the goal
  revision and settled turn before one compaction. A done plan, an unresolved or pending decision, a
  user Stop, a spent session budget or round cap, an unavailable or failed compaction, or
  `recovery.enabled: false` blocks with `continuity-stopped` instead. A restart that finds an
  unverified open claim blocks visibly; a verified compacted claim resumes without a second charge.
- **A user abort outranks the evidence stop.** A user-aborted goal round already ends through the
  driver's durable pause, so the plugin never disarms it; the evidence and the count are still
  recorded and the stop applies from the next settled round.

With no fresh plan at all, the one resume names the decision instead of pushing: the notice requires
the next round to make a concrete step or record a `work_checkpoint` declaring `done` or a
`user_decision` bottleneck. The generic instruction to "continue the current objective" is gone,
because a notice that names no next action is what produced invented work.

### Adoption, restart, and the watchdog

A root turn with no goal is adopted only when it was not stopped, has no `done` or one-line outcome,
and records either a `continue` checkpoint or the substantial threshold: at least
`autoGoalMinToolCalls` calls (default 20), writes under two path groups, and an open todo. A worker
start alone never qualifies; `autoGoal: off` disables adoption entirely. The local known-clear record
is written on a fresh agent and on every create/adopt. The idle watchdog re-arms an active, disarmed
goal after `watchdogGraceSeconds` only when the known-clear state is present and no suppression,
marker, withholding, or recovery claim applies; it never starts a turn or calls the model. A missing
or unreadable state on restart withholds. `resumeAfterRestart` is `false`, `true`, or `unattended`
(the shipped default); origin does not change the decision, and `false` keeps the restored goal out
of the watchdog until a later direct user event. A resume or extension is reserved in the consumed
counter before the goal mutation, so a crash between the stores neither refunds nor double-charges.

## Work checkpoints

A work checkpoint is one structured, machine-checkable decision recorded at a substantial pause and
at each configured step interval. It names whether the work is done, what is verified, the current
lane plan, the bottleneck and the remedy that removes it, and the next action. The remaining work is
derived from lanes that are not `done`, so a stale list cannot survive a closed task. The close gate
requires a fresh checkpoint before the turn closes, and it also refuses a close whose bottleneck
remedy was not executed or whose bottleneck survived `bottleneckAge` checkpoints; the checkpoint is
self-review, not an independent review, and the review gate remains the independent check for
blockers and user-only questions.

### Gate-only retirement switch

`checkpoint.automation: false` retires the enforcement without removing the checkpoint. The
`work_checkpoint` tool, its record, and the lane schema stay exactly as documented below; the close
gate, the parallel gate, the remedy gate, and the bottleneck-age gate stop steering. The owning path
is then the `retro` workflow definition (`own`), which requests the checkpoint at a substantial turn
close, reads the same record as evidence, and refuses the close until the plan, the remedy, and the
age rule pass. A `defer` `retro` definition beside `automation: false` is refused at load, so the two
owners cannot both leave the checkpoint unenforced. The default is `true`. Rollback is one config
flip: set `automation: true` and return the definition to `defer`; the records are never rewritten.

The periodic request follows `checkpoint.periodic` (`false` by default) independently of
`automation`, so the notice can run while every gate is retired. The shipped setup does exactly that:
`automation: false` with `periodic: true`, which leaves the `retro` definition as the close-gate owner
and keeps the mid-turn notice. With both switches false the plugin steers no request. Rollback for
the notice is `periodic: false`.

### Trigger

The plugin evaluates a root agent's turn close from the tool results it already observes. A
substantial pause requires one checkpoint when all of these hold:

- the turn has at least `minToolCalls` tool calls (default 4);
- when `requireWrite` is true (the default), at least one successful `edit`/`write` or worker start
  (one of `subagent`, `subagent_fork`, `spawn_teammate`, `workflow`, `delegate`) occurred;
- the last tool call of the turn is not a `pending` `ask_user_question`; a final **answered** ask still
  triggers, because the answer needs its amended checkpoint;
- the latest checkpoint is `stepInterval` steps old or older, unless a final answered ask is newer
  than it, which requires one amendment even within the interval.

No checkpoint is required for a subagent turn, an aborted turn, or a turn whose session state cannot
be read. A turn whose latest checkpoint is younger than `stepInterval` steps needs no new one; a
checkpoint 2 steps before the close satisfies it, and a stale checkpoint is refused with a fresh
request. The checkpoint record path is fixed by the turn, so a repeated call replaces the same
record.

### Mid-turn trigger

The plugin also evaluates the `agent/pre-step` boundary. It counts model steps in the current root
turn and steers the same bounded request when the turn reaches `stepInterval` steps (default 40)
since the turn start, the latest checkpoint, or the previous request. The mid-turn request requires a
successful `edit`/`write` or worker start unless `requireWrite` is false, and is skipped while the
last tool call is a `pending` `ask_user_question`. It never starts or wakes an idle agent; an ignored
request is repeated at the next interval, not at every step. It reads the turn's abort signal: a
stopped turn submits no request, and a request still queued in the agent's inbox is removed when the
turn aborts.

### Checkpoint request

The plugin steers one bounded checkpoint request at the turn-close boundary and when the step
interval is reached. It names the observed evidence: the tool-call count, up to five written paths,
the distinct first path components of those paths (at most three groups), the last shell command and
its exit state, the last failed tool, the worker starts, and the steps since the last successful
worker start; an interval request also names the step count and the interval. When no worker started
since the previous checkpoint or the turn start and at least two groups were written, it adds one
advisory sentence naming the first two groups: a worker for one "if they are independent", otherwise
keep the plan serial. The sentence claims no independence, requires no call, and is the first text
dropped when the bound is tight. It names each lane whose state did not change for
`laneStaleCheckpoints` checkpoints, with that count, and the age of the current bottleneck. It asks
for the lane plan with owners, scopes, and states, the bottleneck with its action and blocking lanes,
the remedy that removes it, and the next action. The request is attributed to the `goal-continuity`
source, is redacted (machine paths and obvious credentials), is capped at `maxMessageChars` (default
1200), and is delivered with `agent.steer`: it never starts an idle agent and never wakes one.

### The `work_checkpoint` tool and record

The Host registers one `work_checkpoint` tool with these fields:

- `outcome`: `done` or `continue`;
- `verified`: a list of verified facts (optional);
- `lanes`: the lane plan, required for `continue`: each lane has a unique `id`, an `owner`, at least
  one `scope` entry (a path, or a `resource:` entry for one shared resource), a `mode` of `read` or
  `write` (default `write`), a `state` of `running`, `blocked`, or `done`, and optional `blockedBy`
  lane ids. At most 8 lanes;
- `bottleneck`: the current bottleneck, required for `continue`: `id`, `owner`, `action` of
  `worker_start`, `lead_action`, or `user_decision`, the `blockingLanes` ids, and, for `lead_action`,
  the `targets` it edits. When `owner` is not `lead`, the tool refuses `lead_action` while a
  worker-start tool is visible and names `worker_start` and `user_decision` in the field diagnostic;
- `decisions`: optional authenticated outcomes. Each has a unique `id`, the dispatched `askCallId`,
  and `kind: answered` (with the selected option, custom text, or multi-selection) or `kind: assumed`
  (the declared default option, `reversible: true`); the tool authenticates an answer against the
  actual result or late reply and an assumption against a still-pending ask, its declared default, and
  the question review's operational classification. A duplicate id, a missing ask, a contradicted
  answer, another offered option, `reversible: false`, or a missing operational classification is
  rejected with a field diagnostic. The user-only classification still accepts an authenticated human
  answer;
- `next`: the next action (required).

A call and its record look like this (the record is written by the tool; the model only sends the
arguments):

```json
{
  "outcome": "continue",
  "verified": ["the parser test fails on the empty input"],
  "lanes": [
    { "id": "guard", "owner": "lead", "scope": ["src/parser.ts"], "state": "done" },
    {
      "id": "test",
      "owner": "lead",
      "scope": ["test/parser.test.ts"],
      "state": "running",
      "blockedBy": ["guard"]
    }
  ],
  "bottleneck": {
    "id": "test-missing",
    "owner": "lead",
    "action": "lead_action",
    "blockingLanes": ["test"],
    "targets": ["test/parser.test.ts"]
  },
  "next": "write the regression test"
}
```

```json
{
  "version": 2,
  "checkpoint": "checkpoint-3-1a2b3c4d",
  "callId": "call-abc123",
  "digest": "<64-hex decision digest>",
  "revision": 1,
  "turn": 3,
  "outcome": "continue",
  "verified": ["the parser test fails on the empty input"],
  "decisions": [],
  "lanes": [
    {
      "id": "guard",
      "owner": "lead",
      "scope": ["src/parser.ts"],
      "state": "done",
      "blockedBy": []
    },
    {
      "id": "test",
      "owner": "lead",
      "scope": ["test/parser.test.ts"],
      "state": "running",
      "blockedBy": ["guard"]
    }
  ],
  "laneAges": [{ "id": "guard", "checkpoints": 1 }, { "id": "test", "checkpoints": 1 }],
  "bottleneck": {
    "id": "test-missing",
    "owner": "lead",
    "action": "lead_action",
    "blockingLanes": ["test"],
    "targets": ["test/parser.test.ts"]
  },
  "bottleneckKey": "0318b47da62567c5",
  "bottleneckChanged": false,
  "derivedRemaining": ["test"],
  "parallelComputed": false,
  "bottleneckAge": 1,
  "next": "write the regression test",
  "time": "2026-10-31T12:00:00.000Z",
  "session": "session-83a9285d-c895-4235-a36b-5e302e02e035"
}
```

An unknown field, an unknown outcome, a missing next action, a continuation without a lane plan, a
duplicate lane id, an unknown `blockedBy`, an empty scope, more than 8 lanes, an unknown state, a
continuation without a bottleneck, a `lead_action` without a target, and a `lead_action` whose owner
is not `lead` while a worker-start tool is visible are rejected with a field diagnostic. The removed
fields `parallel`, `serialReason`, `remaining`, and `speedup` are rejected too, and each diagnostic
names the field that replaces it (`lanes` for the first three, `next` for `speedup`). Every successful
call writes one atomic local record:

```
.dsh/work-checkpoints/<hashed-session>/<turn>.json
```

The session key is the SHA-256 prefix of the session id, matching the delegation session ledger; the
record carries the decision, a stable checkpoint id (`checkpoint-<turn>-<hash>`), the host tool
`callId`, a write-time `digest` over the checkpoint id, revision, the stored decisions, and — when
the age is nonzero — the persisted `bottleneckAge` and `bottleneckChanged` fields, a
session-wide `revision` that identifies the persisted checkpoint (the age gate and the `retro`
verifier trust only the revision and call the current write attempted), the turn, the time, and the
session. It also carries the authenticated `decisions`, the lane plan with each lane's consecutive
unchanged-checkpoint count (`laneAges`, used to name a stalled lane), the bottleneck plus a
`bottleneckKey` hashing its owner and blocking lane set (stable across the redaction that bounds the
displayed values), the `derivedRemaining` lane ids, the computed `parallelComputed` flag, and the
`bottleneckAge` of a `continue` checkpoint plus a `bottleneckChanged` flag recording whether a route
change reset it (record version 2). A version 1 record from an earlier release stays readable
and is never treated as a satisfied plan: its lanes and bottleneck are absent, so the age count
starts again. Each field is bounded and redacted, and the record is replaced rather than duplicated
when the same turn calls the tool again. The record is machine-local scratch under `.dsh/` and is
never a tracked file. The tool result is a short summary that starts with the decision digest and the
tool call id, followed by the checkpoint id, the workspace-relative record path, the lane count, the
derived remainder, the computed parallel flag, the bottleneck, and the decision count.

A write failure without authenticated decisions still counts as a successful checkpoint for the close
gate: the tool returns the decision with a bounded warning naming the record failure, and never claims
that a record exists. A write failure that carries an answered or assumed decision fails the tool
call instead: the decision stays unrecorded, the guard is not promoted, and a successful retry is
required before the checkpoint can satisfy the close.

### Close gate and the UNCHECKED cap

After a substantial pause the `agent/turn-stopping` listener refuses the close by steering the
checkpoint request; a successful checkpoint younger than `stepInterval` steps allows the close and an
older one is stale and refused with a fresh request. A fresh checkpoint is still not a pass: the gate
also refuses a close whose declared bottleneck remedy was not executed, and a close whose bottleneck
survived `bottleneckAge` checkpoints without a route change. The gate allows at most `maxBlocks`
refusals (default 3) per turn and then allows the close with a visible `UNCHECKED` notice that states
it is not a pass. The refusal budget is shared by the checkpoint, parallel, remedy, and age gates. An
internal state error fails open: the close is allowed and no verification or checkpoint is claimed. A
subagent turn is never evaluated. A user stop wins over the close gate: a stopped turn gets no
checkpoint request, and a request already submitted is removed from the agent inbox when the turn's
abort signal aborts, so it never resumes the stopped turn.

### Parallel-action gate and the serial form

When the checkpoint's lane plan computes parallel work and `enforceParallel` is true (the default),
the turn may close only after one of these:

- every runnable non-lead lane outside a valid shared-resource group carries its own live worker
  start: the start's name or description contains the lane tag (`lane-tag: <change>#<n>` for a
  plan-bound lane, `checkpoint-lane: <checkpointId>/<laneId>` for an ad-hoc lane), one assignment per
  lane (a cached `delegate` reuse does not count);
- an amendment that replaces the checkpoint with a plan whose remaining work is serial.

A live worker started before the close still satisfies its lane when its tag and fingerprint match;
a worker-start remedy recorded as the checkpoint's bottleneck is separate and needs a later start
whose serialized arguments contain the full checkpoint id.

At most one runnable lane may be owned by `lead`, and every other independent runnable lane needs its
own tagged worker. A lane is runnable when its state is `running` and every lane in `blockedBy` is
`done`. A `mode: write` lane (the default, including one whose only output is a new file) needs its
own sibling Git worktree root, while a `mode: read` lane may share the lead root. Scope
overlap is compared by path component, case-insensitively and with `\` and `/` unified, so `src` and
`src2` are disjoint; dot segments resolve, so `src/./a.ts` and `src/a.ts` are the same path, and
`../..` still contains `src`. A relative scope is resolved against the workspace first, so `src` and
`/ws/src` are the same location. A `resource:` entry matches
exactly, so two lanes sharing `resource:live-stand` are serial by construction; a path-valued or
redacted resource value is not an identifier and never serializes. A shared named `resource:` group is
the only serial form; one lead lane is a limit, not a serial group, and every independent runnable
worker lane still needs its own live assignment. Overlapping writes are merged into one lane or
ordered with `blockedBy`, never dispatched as parallel work.

A failed worker start, an untagged worker start, and a start that matches neither a lane tag nor the
bottleneck's checkpoint id do not satisfy the gate. Each unsatisfied close steers with the checkpoint
id, shares the `maxBlocks` budget, and reaches the same `UNCHECKED` notice at the cap. The gate reports
nothing when no worker-start tool is registered, when `enforceParallel` is false, or when the
checkpoint outcome is `done`. The
measurement (parallel share, blocked-lane rate) shows whether the plan is being used or restated.

### Bottleneck remedy

A `continue` checkpoint names one bottleneck and the action that removes it. The close gate verifies
the action with a later tool call, never with prose:

- `worker_start`: a successful worker start after the checkpoint that the same classifier accepts
  and whose serialized arguments contain both the checkpoint id and the bottleneck id; a cached
  `delegate` reuse, `send_message`, and a start carrying only the checkpoint id are not evidence;
- `lead_action`: a successful `edit` or `write` whose `file_path` equals a declared target or lies
  beneath a declared directory target by path component, for a bottleneck whose owner is `lead`;
  `src2/file.ts` does not match `src`, both sides resolve against the workspace so a relative target
  matches its absolute form, a failed or pending call is not evidence, and a target mentioned only in
  written content or a shell command does not match;
- `user_decision`: an amended checkpoint with an authenticated `answered` decision or an eligible
  `assumed` decision for the bottleneck; a dispatched or pending question alone does not satisfy it.
  The independent question review still applies.

The owner rule binds the remedy to who can execute it. When the bottleneck owner is not `lead`, the
action must be `worker_start` or `user_decision`: the close gate accepts a worker start carrying both
ids or the authenticated decision, and refuses a lead write. When no worker-start tool is visible the
rule fails open and accepts a targeted `lead_action` edit or write, so a profile without workers is
never trapped; the close gate applies the same owner rule when it re-reads a checkpoint record.

No match refuses the close with a steer naming the checkpoint id, the bottleneck id and owner, its
action, its blocking lanes, and the missing evidence; for a worker-owned `lead_action` the steer names
`worker_start` and `user_decision` instead of the target. A command-only remedy is not verifiable: the
checkpoint must dispatch the work, edit the target, or ask the user. A `done` checkpoint has no
remedy obligation.

### Bottleneck age

The plugin reads the previous checkpoint record of the same session and counts consecutive
checkpoints whose bottleneck keeps the same owner and the same set of blocking lane ids while none of
those lanes changes state. At `bottleneckAge` (default 2) the close is refused with a steer that
requires a route change: a new owner, a changed blocking lane set, a blocking lane that moved on, or
an authenticated `answered` or eligible `assumed` user decision. Renaming the bottleneck id does not
reset the count; a new owner, a changed set, a lane state change, or the authenticated outcome does.
A pending question does not escape the age rule. A record from another session, a record without a
bottleneck object (a legacy v1 record), an unreadable record, and a failed checkpoint call do not
count.


### Goal rounds

A goal round ends through the same turn-close path, so the checkpoint is required before the round
closes and the next round sees the decision through the session log. The mid-turn trigger also runs
inside a goal round and never changes the goal. The checkpoint never changes the goal: it does not
block, pause, complete, or resume it, and the goal driver may continue after the turn closes. The
review gate is independent and still runs when the same turn proposes a block or asks a question. No
goal-round-specific checkpoint, brief, or record exists.

The injected request and the `work_checkpoint` tool call are attributable to the shipped
`goal-continuity` observability row through the source kind and a `work_checkpoint` tool match; no
separate log or storage surface is written.

## Configuration

```yaml
- id: dsh-studio-goal-continuity
  config:
    enabled: true
    resumeAfterRestart: unattended
    resumeAfterUserStop: never
    autoGoal: substantial
    autoGoalMinToolCalls: 20
    watchdogSeconds: 30
    watchdogGraceSeconds: 60
    defaultOnPending: true
    recovery:
      enabled: true
    maxSessionResumes: 20
    roundExtension: 1000
    maxRoundExtensions: 2
    hardMaxGoalRounds: 5000
    blockReview:
      enabled: true
      reviewQuestions: true
      provider: spawn
      model: deepseek-flash
      reasoningEffort: max
      reviewerPreset: goal-reviewer
      blockedAfterConsecutiveRounds: 3
      timeoutMs: 300000
      maxReviewsPerGoal: 3
      onReviewError: deny
      onUnavailable: allow
      onExhausted: deny
    checkpoint:
      enabled: true
      minToolCalls: 4
      requireWrite: true
      maxBlocks: 3
      enforceParallel: true
      maxMessageChars: 1200
      stepInterval: 40
      bottleneckAge: 2
      laneStaleCheckpoints: 2
```

- `autoGoal: substantial` (default) adopts an eligible turn; `checkpoint` adopts only on a `continue`
  checkpoint; `off` disables adoption while still supervising a user-created goal.
  `autoGoalMinToolCalls` (default 20) is the substantial threshold, always with writes under two path
  groups and a `continue` checkpoint or an open todo; a worker start alone never qualifies.
- `watchdogSeconds` (default 30; 0 disables the timer) and `watchdogGraceSeconds` (default 60) bound
  the idle re-arm. The timer re-arms only a known-clear, active, disarmed goal with no suppression,
  marker, withholding, or recovery claim.
- `defaultOnPending` (default true) allows an authenticated assumption for a reversible operational
  question. The effective policy rendered into the prompt is false when the row, the question review,
  the checkpoint tool, or the reviewer service is unavailable.
- `recovery.enabled` (default true) allows the one claimed compaction resume for a terminal agent
  stop. `false` blocks with `continuity-stopped` and leaves a loop-guard reset to its follow-up.
- `resumeAfterRestart` is `false` (never), `true`, or `unattended` (the shipped default). `false`
  keeps a restored goal disarmed and out of the watchdog until a later direct user event; missing or
  unreadable local state withholds for every value.
- `checkpoint.enabled: false` disables only the checkpoint tool, the trigger, and the close and
  parallel gates; continuity supervision and the review gate still run.
- `resumeAfterUserStop: never` (default) ends automatic continuation on any user Stop;
  `resumeAfterUserStop: non-goal` re-arms after a Stop on a turn that is not a goal round, still
  subject to the continuation evidence.
- `checkpoint.minToolCalls` raises or lowers the pause threshold; `checkpoint.requireWrite: false`
  also checkpoints a read-only turn.
- `checkpoint.stepInterval` (default 40, integer 1–1000) sets the mid-turn request interval and the
  freshness window a checkpoint must fall within at the close.
- `checkpoint.maxBlocks: 0` closes immediately with the `UNCHECKED` notice; `maxBlocks` is the shared
  refusal budget for the checkpoint, parallel, remedy, and age gates.
- `checkpoint.enforceParallel: false` keeps the checkpoint but drops the computed parallel-worker
  requirement; the remedy and age gates still apply.
- `checkpoint.bottleneckAge` (default 2, integer 1–1000) is the number of consecutive checkpoints a
  bottleneck may name the same owner and blocking lanes before the close requires a route change.
- `checkpoint.laneStaleCheckpoints` (default 2, integer 1–1000) is the number of checkpoints a lane
  state may stay unchanged before the request names that lane.
- `checkpoint.periodic` (default `false`) steers the bounded request at `stepInterval` while
  `automation` stays `false`; it enables no close, parallel, remedy, or age gate. The shipped setup
  sets `automation: false` and `periodic: true`.
- `speedReview` is deprecated: a profile may still carry the object, the plugin loads, reports one
  warning, and runs no speed review. Remove the section.
- `blockReview.enabled: false` disables both review subjects; continuity supervision and the work
  checkpoint still run.
- `blockReview.reviewQuestions: false` disables only the question subject while block review stays
  on; a goal-round question then reaches the user unreviewed.
- `blockedAfterConsecutiveRounds` is the block gate's view of the goal tool's setting in the
  selected preset/row. Keep the two values equal: a lower gate value spends a review the goal tool
  would reject, and a higher one skips a review the goal tool would accept.
- Review defaults: `onReviewError: deny` (a failed review leaves the goal active),
  `onUnavailable: allow` (a configuration problem must not trap the session), `onExhausted: deny`
  (the default preserves the goal).
- Unknown, mistyped, or out-of-range fields in either section fail plugin load with a field
  diagnostic.
- Disabling the plugin row, or setting `enabled: false`, removes continuity supervision, both review
  subjects, and the work checkpoint; the `preset-goal-reviewer` declaration remains installed but is
  only selected by the review gate.

The reviewer's selector is `provider` + the shared `reviewerPreset`; the setup ships the preset row
and the fragment generator allows it as the approved Harness-provided declaration without duplicating
its packages as setup dependencies. A profile may override or disable the preset; the review gate
treats a missing, non-read-only, or unrestrictable preset as unavailable.
