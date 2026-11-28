# Design

## Context

The review path has three pieces that matter here.

`renderReviewPrompt` (`packages/plugin-workflows/src/host/review.ts:839`) renders the bundled
instruction plus the rule, change, scope, task or section, digest, review key, and — for a focused
re-review — the complete prior inventory and the bounded diff. It already tells the reviewer that the
change artifacts are outside the tree diff and must be read in the snapshot
(`review.ts:891-896`), so `design.md` is reachable without a new input mechanism. There is no place
for project-specific severity calibration: the reviewer applies the fixed P0/P1 rubric in
`assets/reviews/review-task.md`.

The refusal that names a settled verdict has three shapes and one first-publish branch.
The whole-scope close refusal is `settledWholeScopeText` (`index.ts:1029`, used at `:1191`, `:1205`,
`:1216`, and `:6842`); `settledWholeScopeSuppression` (`index.ts:1048`) only writes a `run-suppressed`
journal detail and is not a refusal. The stored-round remedy is `review.ts:1604`. The task and section
refusal, `reviewUnitText` (`engine-gates.ts:413`), cannot see a class at all: `taskUnitSettlementOf`
(`index.ts:1096`) hands it a `ReviewUnitSettlement` (`parity.ts:779`) that carries only `verdict`,
`digest`, `recordPath`, and the terminal `ERROR`'s `failureClass`. Every one of these sites also needs
the class line for a *first* `FINDINGS` publish, which does not pass through the stored-round remedy:
`settleFromRecord` records `the review returned FINDINGS (N P0/P1); fix them and re-run the review`
(`review.ts:1409`), and a later advance that finds the same blocked step unchanged returns it as-is
(`review.ts:1606`). The stored class is not trusted text either: `projection.ts:404` accepts a record
whose `class` is missing or an arbitrary string, so the class line must normalize through
`normalizeFindingClass` (`review.ts:90`) before counting or rendering.

Three surfaces that also show review state are not refusal sites. `reviewUnitSummary`
(`engine-gates.ts:467`) is the compact `/workflows status` projection and its caller (`index.ts:7491`)
has no settlement resolver. `integrationArchiveRefusal` (`index.ts:5377`) is an
archive-authorization diagnostic. `reviewLivenessOf` (`index.ts:4339`) and the per-run `workflows`
status line (`tools.ts:328`) echo a persisted run or step reason, so they show the settlement text a
first publish already wrote — they add nothing and are explicitly allowed to echo it.

The records show the failure mode this design addresses: `add-worktree-cleanup` reached ten prior
findings with nine open and 12 new ones, and the refusal still said only "fix the findings".

## Goals / Non-Goals

**Goals:**

- Give review severity a project-owned reference without a new configuration field or prompt path.
- Keep every finding: the posture changes a finding's severity and the suggested next action, never
  whether it is reported.
- Make a concentrated class visible at the moment the model reads the refusal, so the next action can
  be a design decision instead of the next instance patch.
- Leave approval, settlement, `maxBlocks`, and the uncapped round count exactly as they are.

**Non-Goals:**

- No restart/resume work for reviews interrupted by a host restart (separate problem, separate
  change).
- No round cap, no deferral record that approves a unit, no automatic acceptance of any finding.
- No change to the review executor, the Codex provider, the review queue, the snapshot builder, or the
  reviewer model/effort.
- No new verdict field: the posture is plan text, and the class steer is rendered from the stored
  record.

## Decisions

### D1 — The posture is plan text in `design.md`, not configuration

A per-project configuration field would need a new key, a schema, a Client surface, and a gate that
reads it in every workspace. `design.md` is already part of the reviewed plan, already read by the
spec review, and already reachable by the task and integration reviews in the snapshot. One heading
with five lines is the smallest thing that can hold a threat model and a defect budget, and it lives
next to the decision it calibrates. The shipped instructions gain one bullet each:

- the section exists, and what it contains;
- a failure inside the declared posture is P0 as today;
- a real failure outside it is P1 with the same evidence and fix;
- absent section: the current conservative posture, unchanged;
- for the spec review: the section is expected on a change that adds or changes data-destructive,
  credential-handling, or external-boundary behavior, and its absence is a P1 `plan-shape` finding.

The instruction is the whole mechanism. No engine code reads the section.

### D2 — The class line is rendered from the settled record, one class threshold

The engine counts `findings[].class` on the settled record and takes every class with a count of at
least two, sorted by count, at most three lines. A single instantiation of this rule is enough: it
shows the concentration the model needs, and it fires on the rounds where the loop is actually
happening. No history file and no new record field — the record already holds the round's findings,
and a class that persists across rounds keeps firing because each new record carries it again.

The line is rendered by one shared formatter and included by every review close or settlement text
that names a settled verdict: `reviewUnitText` for a task or section refusal, `settledWholeScopeText`
for a whole-scope close, the stored-round remedy, and the first-publish branch. Three of them read the
record directly. For the task and section refusal, `taskUnitSettlementOf` computes the bounded summary
from the record it already read and carries it on `ReviewUnitSettlement`, so `reviewUnitText` stays a
pure text builder and no second record read is added. The first-publish branch (`review.ts:1409`)
renders the same line through the shared formatter, and the reuse branch (`review.ts:1606`) keeps the
blocked step unchanged, so a re-advance never rewrites it. Stored classes are normalized with
`normalizeFindingClass` before counting, which keeps the vocabulary fixed and the length bound real.
The compact status projection and the archive diagnostic keep their current text; a per-run status line
may show the persisted settlement reason, which is the first publish's own text, not a second
rendering. The remedy text stays the same otherwise, so no call path changes shape and no obligation is
weakened.

### D3 — The line offers two actions, not a verdict

The two offered next actions are a design-level change that removes the class and an owner decision
to accept or defer with a filed issue. The engine cannot tell which is right, and the change must not
let it: the line is advice next to a refusal, and the refusal still requires `PASS`. The owner's
decision, when taken, is recorded in the plan and the issue tracker as it is today — not in a review
record, which would be a gate change.

### D4 — Threshold and bounds

Two findings in one class is the smallest count that is clearly not a single incident. Three class
lines bound the refusal length; the rest are summarized as a count. Both constants live beside the
helper. If the loop persists on a class, the next lever is the design change this line asks for, not
a higher threshold.

## Risks / Trade-offs

- **The reviewer may still rate an exotic scenario P0.** The posture is guidance in the instruction,
  not a validator; the gate cannot detect a mis-rating. A confirmed out-of-posture failure rated P0
  is a reviewer error under this design, not an allowed alternative: the scenario still requires P1.
  Mitigation: the posture text is explicit about the threat model, and the finding keeps its evidence
  and fix either way, so a mis-rating changes the label, never whether the owner sees the defect.
- **A posture can hide a real defect.** A badly written threat model can declare a real failure out of
  scope, and the finding then arrives as P1. Mitigation: every finding keeps its evidence and fix, and
  deferral requires the owner's decision plus a filed issue.
- **The spec review now flags a missing posture on existing changes.** An in-flight change that adds a
  destructive behavior will need the section before its spec `PASS`. That is a deliberate one-time
  cost on exactly the changes the loop blocks; the task-review records of those changes are otherwise
  untouched.
- **Refusal length.** Three class lines add at most a few hundred characters to a refusal that is
  already bounded by `maxBlocks`. The classes are counted from stored data, so the refusal stays
  deterministic and testable.

## Migration

No migration. An existing change keeps its current severity treatment until someone adds the section.
An existing `PASS` record is untouched: the instruction and the refusal text are not part of any
digest.
