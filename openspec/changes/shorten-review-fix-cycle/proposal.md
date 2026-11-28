# Proposal

## Why

Session `session-8a2126ee` spent 23 h 08 min of wall clock on four open changes and finished none of them,
and the measurement says the review gate was not the reason: 146 review runs over 37 units returned 145
`FINDINGS` batches and 9 `PASS`, with 1 162 distinct finding titles and only 11 % repeats. Each round
found new P0/P1 work, so the code was not finished — relaxing review acceptance would have cost quality,
not time. The measured cost sat elsewhere.

- P50 of one review run was 1 m 55 s, but P50 of the fix handoff behind it (`send_message` to worker
  settlement) was **18 m 53 s**, P90 1 h 23 m, max 2 h 08 m.
- The lead agent spent **7 h 29 m inside 133 `wait_agent` calls**, 12 of them full 15-minute timeouts with
  nothing arriving (2 h 28 m of dead time), plus 1 h 18 m inside background-job waits.
- Three implementation workers spent **14 h 52 m in 2 717 shell calls**, 10 h of it in `vitest`; one test
  file (`packages/plugin-worktrees/test/git.test.ts`) measured **978 s** on a clean machine, and five
  `pnpm check` runs in a single worker measured 304–1 215 s each.
- Verification ran on every intermediate commit: a full gate after each small fix, which is why a fix
  round that should take minutes took tens of minutes.

The repository already specifies the review loop in detail and already states that a goal round must not
end only to wait for background work. What it does not specify is the **cost** of one verification round
and the **wait** on another agent; and its contributor guide still asks for the full repository gate on
every commit. This change closes the verification-cost gap and bounds the suites that make it expensive; the worker-wait policy stays deferred, because the accepted rule covers only a background job observed through `job_output(wait: true)`.

## What Changes

- The always-on contract SHALL state one new rule for verification cost: a narrow check per intermediate
  commit, one full gate per handoff on that handoff's revision, a longer check launched once and observed
  on the same handle, and a configured verification command taking precedence over that cadence.
- The contributor gate documentation SHALL state the same split, so the documented command and the
  contract agree.
- The suites that dominate a round SHALL be bounded and measured, so the narrow check stays cheap and a
  regression in per-file runtime is visible instead of being absorbed by a 10-minute timeout.
- **Correction**: the accepted `Goal-round wait handling` covers a background job observed through
  `job_output(wait: true)`; it sets no bound on `wait_agent`, so the measured waits are evidence for a
  deferred worker-wait policy, not a violated rule.
- **Not in this change**: no new contract text for the wait bound. The accepted rule covers a background job observed through `job_output(wait: true)`; it sets no bound on `wait_agent`, so the measured waits are evidence for a deferred policy, not a violated rule.
  requirement already prescribes `job_output(wait: true)` or independent work, and the session deviated
  from it — 133 waits and 12 full timeouts are an enforcement question, not a missing sentence, and the
  contract has no byte budget left for a restatement.
- **Not in this change**: review acceptance (`PASS` requires every prior finding closed and no new
  findings) stays exactly as specified — the evidence above rejects relaxing it. Also excluded: freezing
  the integration branch for a wave (the repeat-round correlation is not proven), queuing newly added
  changes instead of interleaving them, and the runtime defects seen in the session (a turn killed by
  invalid tool-call JSON, a restored session that could not auto-resume its goal, `unknown tool` after a
  catalog reload); the last three belong to the Harness runtime, not to this repository.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `session-guidance`: one new requirement, `Verification cost per round`, states the narrow-check/handoff
  split, the revision a gate covers, the single launch of a long check, and the precedence of a configured
  command.

## Impact

- `packages/plugin-working-principles/assets/working-principles/contract.md` and its byte budget.
- `packages/plugin-working-principles/test/prompt.test.ts` and `test/budget.test.ts`.
- `AGENTS.md` (first commands, CI gate) and `docs/contributing.md` (commands reference, CI gate).
- `packages/plugin-worktrees/test/git.test.ts`, `packages/plugin-workflows/test/host-wiring.test.ts`,
  `packages/plugin-goal-continuity/test/lane-gate.test.ts`, plus the script that measures per-file
  runtime.
- No API, dependency, or profile change.
