# Design

## Context

The engine owns the lane-assignment gate. `evaluateOwnedLaneGate` reads the change plan, the turn's
newly checked tasks, the implementation-change evidence, the session-scoped lane decisions, and the
serial note, and returns either `allow` or a steer payload. The payload names each unassigned
non-serial lane with owned paths, a tagged worker call (`lane-tag: <change>#<n>`), and a per-lane
`workflows note` call, after a root-anchored commit command. The gate is called today only from
`ownedGateRefusal` inside `agent/turn-stopping`, for root turns, and it refuses the close.

The apply workflow reads the project's `operations.apply.guidance` entries into
`operationGuidance` at its third step, after the plan is read and before implementation. The
pre-step boundary (`agent/pre-step`) is the engine's existing mid-turn hook: it carries the agent,
turn, step, and abort signal, and it already awaits durable work. The goal-continuity checkpoint
demonstrates the same pattern: steer from the pre-step, keep the message non-waking, and remove it
from the inbox when the turn aborts.

See `proposal.md` — Why for the observed session.

## Goals / Non-Goals

**Goals:**

- Steer the lane gate at the first task tick of a root implementation turn, before the close.
- Reuse the existing gate, evidence, payload, and session-scoped assignments; no second gate.
- Deliver at most one early steer per turn and never block or hold the turn.
- Put the contract-first, interface-versus-implementation rule where apply reads it.

**Non-Goals:**

- Blocking edits or tool calls mid-turn; the close refusal remains the only enforcement.
- Changing the tagged-worker, worktree, or serial-note conventions.
- Splitting lanes automatically, or judging whether an owner's dependency claim is justified.
- Replacing the turn-close evaluation, its bound, or the parity report.

## Decisions

### D1 — Trigger on the first checked task, evaluated at the next pre-step

The tick, not the first implementation write, is the trigger. A tick makes the lane "current" in the
gate's evidence, so the lane the session is implementing is never reported back to it. The first
write of a lane that has not been ticked yet would make the gate demand a worker for the lead's own
lane. The engine already retains the turn's tick ids in its per-turn metrics, beyond the bounded
observation buffer, so the pre-step reads those retained ids instead of rescanning the buffer.

Alternatives: the first implementation write (false positive on the current lane), the turn close
(too late — the observed turn ran 112 steps), the periodic checkpoint (about 40 steps late), and
rescanning the observation buffer (a tick can be evicted before the next pre-step).

### D2 — Reuse the close gate, add one per-turn flag

Extract the lane decision and payload calculation of `ownedGateRefusal` into a helper that both the
close and the pre-step call. The helper keeps the parity certification guard, the session decisions,
and the exact steer payload. It MUST NOT prune lane decisions or delete the persisted note: the close
runs `pruneLaneDecisions` only after its progress check, because a note that decides a completed lane
is still evidence the progress gate reads in the same close. Moving that cleanup into the early path
would erase the note before the progress gate uses it. The only new state is `session -> turn`
marking that the early evaluation already ran for this turn; the close still evaluates every close,
so an ignored early steer is covered by the existing bounded close refusal.

Alternatives: a separate early gate (drifts from the close semantics and the parity report), a new
tool or rule (new surface and bureaucracy for one steer).

### D3 — Steer from `agent/pre-step`, abort-aware, once

The pre-step is the supported mid-turn injection point and carries `payload.signal`. The engine
steers with the same `workflows-gate` source and the same steer text as the close, then removes the
message from the inbox if the turn aborts before it is claimed. No turn is started or woken, and a
gate error fails open without failing the turn.

Alternatives: `tools/result` (a synchronous observer; steering there races the step that produced
the tick), a blocking pre-execute hook (traps the turn; the repo's gates are close-time refusals).

### D4 — The contract-first rule lives in `operations.apply.guidance`

The guidance is repo-local, advisory, and lands at the exact apply decision point; it is not a new
always-on section, and it does not compete with the 16 KiB `AGENTS.md` budget. It defines the rule
the gate cannot: needing another lane's interface (a type, wire shape, or fixture) is not a
dependency, needing its implementation is. The gate enforces fan-out; the guidance prevents a
conservative serial chain from being declared in the first place.

A contract is ready for dispatch only when the plan and the contract files are in the commit the
workers check out: the lane gate's worker call creates each sibling worktree from a commit, so a
type, wire shape, or fixture that exists only in the lead's working tree is invisible to the worker.
The guidance therefore commits the change directory and the contract files before it starts workers;
"freeze the contract" means "commit it", not "write it".

Alternatives: the working-principles contract (every turn, every repo), the vendored OpenSpec apply
skill (generated asset, overwritten by updates), a new gate condition (cannot judge intent).

### D5 — Fail open at every read

No steer when the plan is unreadable, the parity report is uncertified, no change is involved, the
turn has no tick, the turn is a subagent turn, or the evaluation throws. The pre-step records the
failure through the existing listener-error path, sends no steer, and continues exactly once (the
middleware calls `next()` exactly once on every path, including a rejected evaluation). The close
keeps its current behavior, including its per-turn bound.

## Risks / Trade-offs

- **A conservative serial chain still passes with one note** → the guidance defines interface versus
  implementation; the note is one visible line and the close gate still audits every lane.
- **A mid-turn steer interrupts the current step** → one message per turn, delivered at a step
  boundary, non-waking, and removed on abort; no turn is blocked.
- **Advisory guidance can be ignored** → the gate is the enforcement; the guidance is a cheap,
  scoped improvement, not the guarantee.
- **The spec keeps a legacy lane requirement beside the owned one** → the delta adds the early
  steer only to the owned capability; the parity report certifies the owned gate and the legacy
  requirement stays historical.
- **The pre-step hook adds work to every step** → the check is a buffer scan bounded by the existing
  observation buffer and runs once per turn after the first tick.

## Migration Plan

The engine change is additive: no config, record, or profile migration. `pnpm build` emits the new
`lib/**` and `pnpm gen` refreshes the vendored setup copy; the change ships inside
`@dsh-setup/plugin-workflows` with no composition change. Rollback is a revert of this change; the
close gate and its payload are unchanged.

## Open Questions

None.
