# Design

## Context

See `proposal.md` — Why. Two constraints shape the approach.

- The shipped contract is measured: `packages/plugin-working-principles/test/budget.test.ts` holds the
  ruleset section to a 6 000-byte limit, and `test/prompt.test.ts` asserts the assembled prompt. Any
  guidance added here is budgeted text, not free documentation.
- The repository's full gate is documentation, not a spec: `AGENTS.md` and `docs/contributing.md` name
  `pnpm check`; no capability requirement does. CI repeats the gate on every push, so a local full gate
  is a convenience, not the authority.

## Goals / Non-Goals

**Goals:**

- Make the cost of one verification round visible in the contract and the contributor guide.
- Keep verification depth identical: the same assertions run, just not on every commit.
- Make a per-file runtime regression visible instead of absorbed by a tool timeout.

**Non-Goals:**

- Changing review acceptance, finding severities, or the lane review unit.
- Changing CI. CI already runs the full gate per matrix entry.
- Adding an engine knob that caps `wait_agent`. The contract governs agent policy; a hard-coded engine
  limit would be one more constant nobody can tune.

## Decisions

### D1: Review acceptance is unchanged

The obvious fix — let a verification round `PASS` while new findings become tasks — was rejected on
evidence. In this session the gate ran 146 times over 37 units, returned 145 `FINDINGS` batches against 9
`PASS`, and 1 162 of 1 307 findings carried titles seen once: each round found real work nobody had done,
including P0 state-persistence and security defects. Re-running the open units during this analysis
produced further P0/P1 findings on four units. A gate that admits new findings as deferred tasks would
have stamped approvals on code that is not finished.

Alternative considered: severity gate (block on P0/P1 only). Rejected: the review already reports almost
exclusively P0/P1, so the gate would change nothing except the label.

### D2: Bound the wait in the contract, not the engine

The cost was agent policy: 133 `wait_agent` calls totalling 7 h 29 m, with 12 full 15-minute timeouts and
nothing arriving. The existing `Goal-round wait handling` requirement covers background jobs; nothing
covers a wait on another agent. A contract sentence rides the mechanism that already ships to every
session and costs no new code, which beats a new service limit for a policy problem.

### D3: Verification cost is a contract and contributor-guide concern

`pnpm check` is prescribed by `AGENTS.md` and `docs/contributing.md`, so the split (narrow per
intermediate commit, full per lane handoff) is edited in the same three places that state the command.
A spec requirement states the agent behavior; the docs state the command. Two homes, one rule, no new
mechanism.

### D4: Bound the dominating suites instead of raising the tool timeout

`packages/plugin-worktrees/test/git.test.ts` measured 978 s on a clean machine; five `pnpm check` runs in
one worker measured 304–1 215 s. Raising the executor timeout would hide the cost and still block a round
for the same wall-clock. The work is to measure per-file runtime, then cut the operations that dominate
(repeated `git worktree add` against temp repositories) without dropping assertions.

### D5: Measure before asserting

A small script records per-file runtime for the suites that dominate a round and prints the slowest files.
The budget is a configured default set from the first measurement, not a constant guessed here. The same
script makes the claim falsifiable on another machine.

## Risks / Trade-offs

- A narrow check can miss cross-package breakage → the full gate still runs once per lane, and CI runs it
  on every push. A missed break fails the lane, not the release.
- Contract text can exceed the 6 000-byte section budget → the budget test measures the largest provider
  value, and the added sentences replace redundant wording rather than extend it.
- Bounding a suite can weaken it → assertions stay; only the fixture cost changes, and the suite keeps its
  current pass/fail set.
- All measurements come from one Windows session → the script makes them repeatable, and the budget is a
  configured default rather than a constant baked into a test.
