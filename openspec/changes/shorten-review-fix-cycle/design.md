# Design

## Context

See `proposal.md` — Why. Two constraints shape the approach.

- The shipped contract is measured: `packages/plugin-working-principles/test/budget.test.ts` holds the
  ruleset section to a 6 300-byte limit, and `test/prompt.test.ts` asserts the assembled prompt. Any
  guidance added here is budgeted text, not free documentation.
- The repository's full gate is documentation, not a spec: `AGENTS.md` and `docs/contributing.md` name
  `pnpm check`; no capability requirement does. `.github/workflows/validate.yml` runs on a push to `main`,
  on a pull request, and on manual dispatch — a lane branch without a pull request gets no run — so the
  local handoff gate is the authority for that lane, not CI.
- Two shipped mechanisms bound the new rules. The accepted `Owned verification` requirement takes a
  foreground zero-exit result after the last code write, so configured verification wins over the default
  cadence. `Review unit thread continuity` sends the same lane back through review after a `FINDINGS`,
  so the full-gate result needs a revision it covers.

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

### D2: The wait bound stays out of the contract

The measured cost was agent policy — 133 `wait_agent` calls totalling 7 h 29 m, with 12 full 15-minute
timeouts and nothing arriving — but the accepted `Goal-round wait handling` requirement already prescribes
`job_output(wait: true)` or independent work, and a timeout is explicitly not a blocker. That requirement governs a pending background job; it sets no bound on `wait_agent`, so the measured waits show a policy gap rather than a violated rule. The contract has an approved 6 300-byte ceiling, so no rule has to be removed.

Alternative considered: a new contract sentence plus a cut pass on unrelated behavior. Rejected: it would
trade a real rule for a duplicate of an existing one.

### D3: Verification cost is a contract and contributor-guide concern

`pnpm check` is prescribed by `AGENTS.md` and `docs/contributing.md`, so the split (narrow per
intermediate commit, full for a shared-code handoff, narrow for a plugin-only handoff) is edited in the
same three places that state the command.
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
script makes the claim falsifiable on another machine. It succeeds only when Vitest exited 0 *and* every
requested file was measured under budget: a fast failing suite and an empty selection are not cheap
rounds, they are missing evidence.

### D6: One contract clause carries cost, precedence, and revision

A profile that requires a foreground command after a code write would otherwise be unsatisfiable by the
new cadence: `Owned verification` accepts only a foreground zero-exit result, so a successful background
run of `pnpm check` proves nothing there. The contract therefore carries one clause — narrow per commit,
one full gate for a shared-code handoff or the narrow check for a plugin-only handoff on its revision,
one launch of a long check, configured command outranks — and its added bytes stay inside the
6 300-byte ceiling; the final registered section at its largest policy rendering measures 6 300 bytes
(1 575 estimated tokens), at the 6 300-byte cap the ceiling and just under the 1 575-token budget. A
configured command that the executor moves to the background keeps the gate unmet: the agent observes
that job and retries once in the foreground with enough timeout, or reports the gate unmet. The
revision clause is what stops the repeated full gates without weakening the evidence.

## Risks / Trade-offs

- A narrow check can miss cross-package breakage → the full gate still runs once per shared-code
  handoff, and CI runs it on a pull request or a `main` push. A lane branch without a pull request
  relies on the local handoff gate, which task 2.1 states.
- Contract text can exceed the 6 300-byte section budget → the budget test measures the largest provider
  value, and the added rule is an addition inside the approved ceiling.
- Bounding a suite can weaken it → assertions stay; only the fixture cost changes, and the suite keeps its
  current pass/fail set.
- All measurements come from one Windows session → the script makes them repeatable, and the budget is a
  configured default rather than a constant baked into a test.
## Probe identity limit (second spec review)

A suite whose filename contains a literal POSIX backslash cannot be measured under its own name:
Vitest's discovery rewrites that filename, and a renamed copy would report a verdict for a different path
(its basename and adjacent snapshots differ). The reporter therefore refuses such a selector with
exit code 2 and a clear error instead of certifying it; the overlay config lives in the run's private
scratch directory and is created exclusively, so cleanup cannot remove a file the run did not create.
