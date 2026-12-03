# Proposal

## Why

In session `1950ab52` the automation held local safeguards but not an autonomy loop. The goal was
created by the user only after 21 hours; the first turn closed after 2 h 47 min with no goal, and the
session then sat idle for 8 h 53 min. Four timed questions returned `pending` at 301-303 s, but the
same decision was asked four times and the answer arrived 8 h 53 min later. Eight turns ended through
`loop-guard`, the final stop blocked the goal twice, and continuing required a manual `/goal resume`.
A user had to ask "why did work stop?" three times. The 300-second timer is shipped and works; what is
missing is a mechanism that starts, continues, decides, and recovers without a human for every
non-physical stop.

## What Changes

- **Eligible goal adoption**: create a goal only for a root turn with no current goal, no user abort,
  no `done` checkpoint, and no current withholding, and only when the turn is substantial — at least
  `autoGoalMinToolCalls` calls **and** writes under two path groups **plus** a `continue` checkpoint
  or an open todo; a worker start alone does not qualify. A `continue`
  checkpoint adopts on its own. A completed one-line fix, an aborted turn, and a `done` checkpoint
  adopt nothing.
- **Watchdog and durable state**: a timer re-arms an active, idle goal after `watchdogSeconds` only
  when no user-stop marker and no withholding applies. A done plan, an unresolved decision, a pending
  ask with no outcome, a no-effect stop, a spent budget, or a user Stop writes withholding. The user
  Stop marker is cleared **only** by a later direct user message and rejects a stale checkpoint
  completion. Missing or unreadable state on restart withholds; the consumed resumes and extensions
  are persisted. `resumeAfterRestart` is `false` | `true` | `unattended`, shipped `unattended`.
- **Decision outcomes**: a goal-round question with a default carries a reversibility statement and
  marks the default option. The checkpoint records `decisions` with `kind: answered | assumed`, the
  `askCallId`, the declared default option, and a custom or multi-select answer where the user gave
  one. An `assumed` default must be the **declared default**, not another offered option, and is
  eligible only for a reversible operational choice with `defaultOnPending` enabled; the checkpoint
  tool authenticates the ask at write time. A question with no reversible default uses
  `timeout: -1` and blocks. A pending ask without an outcome is a withholding, and a duplicate ask
  for the same decision is denied at dispatch.
- **Recovery with one owner**: a `loop-guard` reset is owned by its automatic follow-up turn; the
  supervisor does not resume on a reset and clears the reset suppression when the follow-up settles
  with a resumable checkpoint. A `loop-guard` final, `max-tokens`, agent error, or exhausted transport
  compacts and resumes once; an initial resume refusal enters the retry ladder, and a refused retry
  blocks with `continuity-stopped`. Budget and round-cap exhaustion block and are not bypassed; the consumed
  resumes survive a restart. `recovery.enabled: false` restores the block.
- **Visible status**: every adoption, resume, recovery step, assumption, pending decision, and stop
  writes one bounded status line and one non-waking notice; the effective `defaultOnPending` is a
  system-prompt variable so the policy is visible before the agent asks.
- **Shipped verifier**: the workflows `retro` close reads the authenticated checkpoint decision record
  (the checkpoint tool verifies the ask and the declared default at write time) and applies the same
  age rule, because the shipped composition sets `checkpoint.automation: false`.
- **Explicitly not included**: a plugin that answers through `userQuestions.answer`; a recovery child
  or a backoff retry loop; a timed pending answer for a question with no default; a new lane gate
  (separate change `enforce-lane-parallelism`); a loop-guard behavior change; a desktop notification
  surface.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `goal-continuity`: eligible adoption, the idle watchdog, the durable marker and withholding, the
  restart table with missing-state withholding, compaction-only recovery, the reset follow-up
  handoff, decision outcomes in the continuation rule, and the user-visible status.
- `session-guidance`: the pending policy changes from "leave scope open" to "take the declared
  reversible operational default and record it"; a no-default question blocks; the goal-adoption
  guidance and its budget change in the same section.
- `work-checkpoints`: the checkpoint record carries authenticated `answered`/`assumed` decisions, the
  `askCallId`, the declared default, and custom/multi answers; a pending ask without an outcome does
  not satisfy the remedy; the age escapes only on an answer or an eligible assumption.
- `workflows`: the owned `retro` checkpoint verifier reads the authenticated decision record and the
  age rule while the legacy automation is off.

## Impact

- `packages/plugin-goal-continuity/src/host/**` (supervisor, adoption, watchdog, state, recovery,
  status, decisions) and its tests.
- `packages/plugin-workflows/src/host/**` (owned `retro` checkpoint verifier) and its tests.
- `packages/plugin-working-principles/assets/working-principles/contract.md`, its budget test, and
  `docs/autonomy.md`.
- `packages/plugin-goal-continuity/cordis.fragment.yml`, the generated patch, the setup defaults, and
  `scripts/validate-composition.ts`; `pnpm gen` and `pnpm build`.
- No DSH core change, no new dependency, and no new always-on section.
- No new auto-answer route: the assumption is recorded as an assumption and never as an answer.
