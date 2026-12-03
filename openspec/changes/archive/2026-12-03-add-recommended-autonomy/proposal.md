# Proposal

## Why

Session `1950ab52` shows that the shipped 300-second timed question and the `assumed` decision path
do not produce autonomy in practice. The session ran 91 turns: 68 closed normally, 23 were ended by
`loop-guard`, and the goal was blocked 5 times, each requiring a manual `/goal resume`. It asked 7
questions, 4 of them the same decision; 5 returned `pending` at about 300 seconds, and the first
answer arrived about 9 hours later. Of 15 real user messages, 9 were the owner asking why work had
stopped, what the blocker was, and which option was recommended. The goal existed for only 3 of the
91 turns, so the goal-round-only question review and duplicate guard almost never ran. The model was
required to write the `assumed` decision itself and never did; the reviewer prompt also forbids an
`operational` classification for a physical choice, and the stand fixture is a physical action, so it
could not be assumed.

The owner's standing decision is Tier 1: after the timed wait, take the declared recommended default
when it is reversible, including a reversible restore-after fixture on a resource a standing grant
covers. The 300-second timer and the assumption machinery already exist; what is missing is that the
host, not the model, records the assumption, that a pending reversible question stops nothing, and
that a terminal stop does not end the goal.

## What Changes

- **One eligibility rule with a resource dimension**: the question review classifies an allowed
  operational default with `resource: workspace` (a reversible means inside the agent's workspace) or
  `resource: granted` (a reversible restore-after change to a user-owned resource a dated standing
  grant covers). `workspace` is admissible under either `assumptionPolicy`; `granted` only under
  `reversible` with a covering grant; `user-only` never takes a default. The same rule governs the
  review gate, the assumption writer, the checkpoint merge, and continuation, so
  `assumptionPolicy: operational | reversible` enforces different permissions. The setup ships
  `reversible`; a standalone plugin install keeps `operational`.
- **Host-recorded assumption with in-process trust**: when a single-question, goal-scoped,
  agent-initiated timed ask returns `pending`, the supervisor writes one bounded, redacted, untracked
  record with the ask call, the declared default, the classification, the policy basis, and the goal
  revision. Only the in-process trusted assumption releases dependent work; the file alone does not,
  and a model-supplied `assumed` entry needs the same trust. The trust key covers the complete
  classification including `resource`, survives an ordinary resume or round increment, and is
  invalidated by a material goal change. A failed write leaves the pending withholding. Before
  confirming, the supervisor re-reads the grant and keeps the withholding when it was withdrawn or
  changed, and compares the goal epoch (goal id, objective digest, and a material-change counter) it
  was reviewed under; an objective edit, including a revert, keeps the withholding. On an armed
  restart it disarms the goal before writing the withholding and
  re-arms only after the review. After a
  restart the gate runs one fresh review for the restored ask as a charged cache exception; if that
  review is unavailable, the withholding stays.
- **No pending stop**: a pending question covered by an authenticated assumption no longer writes
  `pending-decision`, no longer vetoes compaction recovery, and no longer withholds the
  `user_decision` bottleneck. An unassumable pending question holds the next goal round only; the
  current turn continues independent work, records the dependent lane as `blocked`, and closes as a
  withheld close with the visible UNCHECKED notice.
- **Checkpoint merge**: the `work_checkpoint` tool merges the trusted assumption into `decisions` as
  an `assumed` entry when the model supplied none, after the same rule and before the digest. A
  model-supplied `assumed` entry needs the same trust. The persisted record is the authority for the
  supervisor and the close gate, so a merged assumption or a late answer the model did not restate is
  still read. Write-time rejection is authoritative for an inadmissible resource, so no `granted`
  decision under `operational` is ever written and the close verifier needs no resource input. The
  record with an assumed decision carries the goal epoch (goal id, objective digest, and the
  material-change counter); any objective edit after the write, including a revert, makes the assumed
  decision stale, and the close refuses until an amended
  checkpoint (one verifier epoch comparison, fed through `checkpointOptions`). A goal-less adoption
  checkpoint has no assumed decision and no epoch.
- **Review scope**: the question review and the duplicate-decision guard run on any agent-initiated
  turn of an active goal, not only a goal round. The reviewer classifies a reversible grant-covered
  fixture as `operational` with `resource: granted`, and keeps a user-performed physical action, an
  irreversible environment change, a product decision, a credential, and a publication user-only. An
  ask made before the first adoption stays unguarded; the replay records that limit.
- **Bounded no-block ladder**: a terminal stop attempts the existing one compaction and resume; when
  compaction is unavailable or the resume fails, the supervisor retries with a changed-route directive
  up to `recovery.maxContinuityStops` (0-10, default 3; 0 = today's immediate block). The count is
  keyed by goal id and persists across resumes and revisions; the terminal-stop handler owns the
  single resume, with the watchdog as a fallback, and a failed retry resume releases the claim and
  blocks visibly. A `done` plan, an outstanding decision without an authenticated outcome (any
  classification), a user Stop, a spent budget, and the hard round cap are not retried. A terminal
  round already in the ladder is governed by the retry count, not the no-effect rule; an ordinary
  compaction error or empty range is retryable, while busy and disposal preserve the claim without
  incrementing the count and a user Stop releases it. At the bound
  it asks one question with 2-4 options and a recommended reversible default and continues on the
  assumption; a steered turn that never dispatches an ask, or a terminal stop that recurs after a
  dispatched question without progress, blocks once with the options in the reason. A dispatched wall
  question that returns `pending` resumes the next round on the recommended route.
- **Late answer supersedes**: an answer that arrives after an assumption is recorded as `answered` in
  the next checkpoint; a contradictory answer applies the selected choice as the next round's route,
  not a repeat of the already-restored action. An assumption is never presented as a human answer.
- **Visible**: every assumption writes one status line and one non-waking notice naming the question,
  the assumed option, the policy basis, and the fact that the question stays answerable.
- **Explicitly not included**: a new tool or plugin, a new dependency, a DSH core change, an
  auto-answer that fabricates a user reply, a default for an irreversible or destructive action, a
  change to the loop-guard detection thresholds (owned by `fix-loop-guard-progress-budget`), and a
  broad change to the workflows verifier implementation (it gains only the final-pending distinction
  and one goal-epoch comparison).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `goal-continuity`: the eligibility rule, the host assumption and trust, the continuation and
  recovery rules, the review scope, the duplicate guard, and the shipped defaults.
- `work-checkpoints`: a host assumption satisfies the `user_decision` remedy under the one rule, and
  the persisted record is the authority for the supervisor and the close gate.
- `session-guidance`: the always-on pending-question policy states the host confirmation condition,
  the resource dimension, and the never-default classes.
- `workflows`: the owned checkpoint gate distinguishes a final pending ask with a host assumption
  from one without it.

## Impact

- `packages/plugin-goal-continuity/src/host/index.ts` (assumption record and trust, review scope,
  continuation, recovery ladder, config) and its tests.
- `packages/plugin-goal-continuity/assets/blocker-review.md` (the resource classification).
- `packages/plugin-working-principles/assets/working-principles/contract.md`, its prompt
  registration and budget test; `docs/autonomy.md`, `docs/plugins.md`, the plugin README.
- `packages/plugin-workflows/src/host/parity.ts` and `packages/plugin-workflows/test/**` (the
  goal-epoch check and the final-pending case).
- `packages/setup/defaults.yml`, the generated patch, `scripts/validate-composition.ts`.
- No DSH core change, no new dependency, no new tool.
- Sequencing: this change builds on the unarchived `add-autonomy-loop` change. Apply it after that
  change is archived (or reconcile the shared requirements at its archive), so its delta specs are
  read against the post-`add-autonomy-loop` spec text. Do not archive both changes in one step.
