# Proposal

## Why

Review is the slowest part of delivery, and it does not converge on race-prone or data-destructive
code. In this repository's own records, `add-worktree-cleanup` took 52 `task-review` runs and 11
records for 79 findings (28 P0) over nine `FINDINGS` rounds while 29 of 30 tasks were already done;
`enforce-lane-parallelism` took 15 runs with no completed round and 25 findings for 16/16 done tasks
(records: `.dsh/workflows/runs`, `.dsh/workflows/records`, 2026-11-26..28). Rounds do not decay: 10
prior findings (9 open) produced 12 new ones, 16 (4 open) produced 15, 9 (4 open) produced 9. Half of
all findings fall in four classes — `api-contract`, `stale-input`, `state-persistence`,
`path-boundary` — so the loop chases instances of a class the design keeps producing, and the only
exit is a `PASS` that the class prevents.

Two gaps cause it, and both are cheap to close. First, the reviewer has no risk posture: the rubric
makes any "loses data" scenario a P0 with no view of the project's deployment or threat model, so an
exotic race in a single-user local tool outranks the change's actual value. Second, nothing names the
repeat: the refusal says "fix the findings", so the model patches the next instance instead of
addressing the class or asking the owner to accept it.

## What Changes

- **Risk posture in the reviewed plan.** A change MAY declare `## Risk posture` in `design.md`: the
  deployment and threat model, what counts as data loss or security exposure here, and the P1 defect
  budget the change intends to fix. The three review instructions read it. A real failure inside the
  declared posture stays P0; a real failure outside it becomes P1 with the same evidence and fix —
  reported, never dropped. An absent section keeps today's conservative behavior, so adoption is
  opt-in and no existing `PASS` is disturbed. A change that adds or changes a data-destructive,
  credential-handling, or external-boundary behavior is expected to carry it, and a spec review
  reports its absence as a P1 `plan-shape` finding.
- **Concentrated-class steer.** When the settled record of a due review unit reports two or more
  findings of one `class`, every review turn-close refusal and review-settlement message that already
  names the verdict also names that class, its count, and the two intended next actions: a design
  change that removes the class, or an explicit owner decision to accept or defer it with a filed
  issue — not another instance fix. The line is bounded to three classes; status projections and
  archive diagnostics keep their current text.
- **No gate change.** Only a current `PASS` still ends a unit, the round count stays uncapped, and the
  steering budget stays `maxBlocks`. The change reduces how often a round finds a *new* instance; it
  never approves work a reviewer rejects.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflows`: the review rules gain the risk-posture input and the concentrated-class refusal line.

## Impact

- Review assets: `packages/plugin-workflows/assets/reviews/{review-task,review-spec,review-integration}.md`
  (vendored copies regenerate with `pnpm gen`).
- Engine: the five refusal sites in `src/host/engine-gates.ts`, `src/host/index.ts`, and
  `src/host/review.ts` (including the first-publish `FINDINGS` branch), the settlement carrier in
  `src/host/parity.ts`, one pure class-count helper that normalizes stored classes, and their tests.
- User-facing: `docs/workflows.md` and the review bullet in `AGENTS.md` §5.
- No change to approval semantics, the archive gate, the review executor, the Codex provider, or
  `maxBlocks`.
