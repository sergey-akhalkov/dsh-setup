# Design

## Context

See `proposal.md` for motivation. The current implementation has two Codex paths: the visible
`codex_subagent` tool starts a native local child on the hidden `codex-cli` LLM route, while the
shipped workflow reviewer starts the external `codex-subagent` provider (with a second
`codex-subagent-write` instance). The workflows engine is already provider-agnostic: it resolves a
reviewer from the row's `reviewers` map, starts the registered provider with `agentOptions`, awaits
`activation.result`, parses one fenced JSON verdict from the returned text, and records
`target.provider` from the config. The review config validator already accepts
`agentOptions.provider`, and the built-in `spawn` provider already declares `agentOptions` support
(the fallback `flash` reviewer runs on it). The codex adapter currently emits the whole turn
transcript as one text block; the local result and settlement notice carry that transcript.

## Goals / Non-Goals

**Goals:**

- One Codex path: reviews and ad-hoc work both run a native local child on `spawn` with the internal
  `codex-cli` route; no external provider is registered.
- Review roles are durable per review unit: one native reviewer child per stable review key (whole
  phase, task, or section), started on the first round and continued on that unit's later rounds, so
  context and findings carry over. Different units keep their own children and stay parallel.
- Delete the external provider code, its review-thread store, target-option mapping, registrations,
  tests, docs and spec requirements.
- Keep the review verdict parseable and the settlement notice compact by making the model text the
  final answer.
- Keep the review engine's scheduling, queue, verdict and record rules; add only the role-child
  continuation seam.
- Leave the visible tool, status tool, discovery, login, and read-only sandbox behavior unchanged.

**Non-Goals:**

- No Codex write route, write flag, or worktree write story; the owner accepted the capability loss.
- No single task-reviewer shared across lanes: each review unit (whole phase, task, or section) has
  its own durable child, so lane reviews keep their own contexts and run in parallel.
- No redesign of review scheduling, queueing, or the generic thread-evidence plumbing.
- No profile migration tooling, no rewriting of historical reviews/approvals.
- No change to non-Codex reviewers' own children beyond the shared role seam.

## Decisions

### D1 — Reviews start on `spawn` with `agentOptions.provider: codex-cli`

Config-only change on the workflows side:

```yaml
reviewers:
  codex:
    provider: spawn
    agentOptions: { provider: codex-cli }
    model: gpt-6.2-astra
    reasoningEffort: xhigh
    fallback: flash
```

`spawn` is in-process, so `startReviewDisplay` resolves `parent`: the review child is cataloged as
`delegation:<rule>` and the native settlement notice is delivered. The review runner merges the
top-level model/effort into `agentOptions`, and the adapter maps them to `thread/start`.

Alternatives rejected: keeping the external provider (contradicts the requirement); dropping Codex
reviews (loses the shipped strong reviewer); a wrapper subagent provider (providers cannot start local
children — only the manager can); reusing one child Session per review unit for continuity (a large
engine feature, not needed for correctness).

### D2 — Adapter projection: transcript as reasoning, final answer as text

One DSH model request yields one app-server turn. The adapter emits the readable transcript
(assistant text, completed commands with output/exit code, file changes, reasoning) as a reasoning
block, then the selected final answer as the text block, then optional usage and the terminal finish.
The local child captures the last non-empty assistant message, which carries the transcript as a
reasoning block plus the answer as text; the review runner and the subagent settlement notice keep
only text blocks. Therefore the review runner's text and the notice are the answer only, while the
child row still renders the transcript (reasoning) and the answer.

This keeps the existing "exactly one fenced JSON verdict" rule (a reviewed file or diff containing
fences can no longer corrupt the parse) and keeps review notices small. A transcript-only failure
(missing final answer) still fails the turn.

Alternatives rejected: relaxing the verdict parser (weakens the trust rule for every reviewer); a
delimiter marker in the review prompt (still leaves the transcript in the notice); a second hidden
route only for reviews (larger config surface for one behavior); accepting transcript-sized notices
(token cost and noise on every review).

### D3 — Delete the write provider without replacement

Owner decision. `codex-subagent-write`, its worktree story and its docs are removed. The visible
child keeps the fixed read-only sandbox; no write route or flag is introduced.

### D4 — Durable reviewer child per review unit

A review role is one stable review unit key (`review:<change>:whole:<phase>`,
`review:<change>:task:<id>`, or `review:<change>:section:<key>`) combined with the reviewer identity
and the owning root session. The engine persists one native child per unit in a workspace-local
scratch store (`.dsh/workflows/review-roles.json`: child id/name/cwd, owning root, reviewer
fingerprint, and the validated child-to-thread entry — no prompt text or credentials).

- First round: `startActivation` on `spawn` with the `codex-cli` route and the row's model/effort,
  **parent** delivery (DSH delivers the native notice; the engine observes the same settlement for the
  verdict, so exactly one notice arrives); await the activation result; persist the unit entry.
- Later rounds: deliver the new review prompt to the same child through the service continuation path
  (`sendMessage`), await that child's next settlement event (`subagent/end.lastAssistantMessage`), and
  parse the verdict from it. The snapshot checkout is a path derived from the unit key, so it is
  stable for the unit; the engine preserves the child's validated `codex-visible-threads` entry from
  the disposable checkout into the unit store before cleanup and restores it into the next checkout
  before continuation. The adapter then resumes the same Codex thread; a different unit stays
  separate because it has its own child and checkout.
- Ownership: a continuation must come from the same owning root session; another root session gets
  its own child for the unit (the store key includes the root). Cold resume reuses the durable child
  after a host restart.
- Reviewer binding: the stored fingerprint is the effective provider/model/effort; a changed
  fingerprint starts a fresh child, so the record always names the configuration that ran. A fallback
  reviewer is a distinct reviewer identity and therefore a distinct child.
- Missing/unreadable store or unusable child: recover the matching catalog child by its descriptor
  when it exists (a lost store entry must not collide with the durable catalog name), otherwise
  allocate an unused name and start fresh; a live continuation/protocol failure fails the round rather
  than silently starting over.
- Rounds of one unit serialize on its child; different units run in parallel, so the existing lane
  admission rules stand.

Alternatives rejected: one reviewer child per change and definition (task lanes would share one child
and serialize, contradicting the lane-parallel rule); a fresh child per round with thread-key reuse
only (context survives but the subagent row is not reused — the owner wants the review unit's role to
persist); the deleted external provider's per-unit thread store (the reason we are removing it).

Trade-off: this is the one review-engine seam in the change. It touches the runner's start/continue/
abort/teardown paths and adds a small store; tests must cover first-round start, later-round reuse,
thread preservation across cleanup, different-unit parallelism, reviewer changes, ownership, missing
state, and abort.

The generic provider thread-evidence plumbing (`threadId`/`threadReuse`, `.dsh/workflows/review-threads.json`)
stays: it is provider-agnostic and remains valid for any external provider a profile installs.

### D5 — Approval compatibility

`openspec/review-approval.json` keeps `["codex-subagent", "spawn"]`. New records name
`target.provider: "spawn"`; historical PASS files and hand-written `codex-subagent` approvals remain
accepted. No re-review and no rewrite of history.

### D6 — Deletion boundary and fork maintenance

Delete from `packages/plugin-codex-subagent/lib/**`: `CodexProvider`, target-option mapping, review
thread store, `reviewKeyFromPrompt`, the two provider registrations, and their tests. Keep discovery,
version validation, login/status, the app-server wire, subprocess lifecycle/teardown, the
`codex-cli` adapter, the visible thread store, the visible tool and the status tool. The README/NOTICE
and the rebase procedure are updated so a future upstream copy re-applies the removal; a package test
asserts that loading the plugin registers no subagent provider.

The fork remains a fork of the upstream app-server/lifecycle code; the adapter and tools are local
code. No new dependency is added.

### D7 — Failure behavior

A review whose configured provider is not registered fails the run with the target id, provider name
and remedy (existing workflows message), without failing plugin load. A missing `codex-cli` route or
CLI fails the child turn with the existing discovery/login diagnostics. No retry or fallback to the
external provider.

### D8 — Every shipped review is a visible subagent child

The `spec-review`, `task-review`, `integration-review` and the change-intake `spec-review` steps all
resolve their `codex` reviewer through the same row config, so rerouting `reviewers.codex` reroutes
them all: each execution is the unit child from D4 — a native local child on `spawn` with the
`codex-cli` route, cataloged in the Subagents list, openable with the transcript, stop-able, and
continuable. One child serves each review unit; a later round adds a turn to it, not a new row. The
review panel stays the engine's due/live/verdict state surface; it is not the executor. A hidden or
panel-only execution was rejected because the owner wants to read and stop live reviews as subagents.

Consequence: the Subagents list holds one durable reviewer child per review unit, and the panel and
that child show two views of the same unit: state vs. execution.

### D9 — Verification and rollout

Order: adapter projection and package deletion with unit tests, then build, then setup defaults and
`pnpm gen`, then validators, then the rewritten manual review acceptance against the owner's Codex
login. Acceptance proves two rounds of one unit continue one child id and its Codex thread across
snapshot cleanup (no new row), a different unit runs in parallel with its own child, and a missing
unit child starts fresh. The change's own spec review then exercises the new default. The review
records produced by the change name provider `spawn`, proving the path.

## Risks / Trade-offs

- [Role reuse is the one new review-engine seam] → contain it in the runner (start once, continue,
  await settlement, interrupt) with a small per-unit store; test reuse, thread preservation across
  cleanup, different-unit parallelism, reviewer changes, ownership, missing state, abort and cold
  resume before landing.
- [The adapter's thread reference lives in the disposable review checkout] → preserve the validated
  child-to-thread entry into the unit store before cleanup and restore it into the next checkout;
  test two rounds with normal cleanup between them.
- [A role child accumulates its own rounds' context] → intended: one unit keeps its history; a
  different unit has its own child, so lanes do not blend and keep the lane-parallel rule.
- [A missing or corrupt role store starts a fresh child] → accepted; recover a matching catalog child
  or allocate an unused name, so the durable catalog name cannot block the replacement; losing the
  store costs continuity, not records or approvals.
- [Transcript-in-reasoning changes the visible child rendering] → accepted; the transcript stays
  readable, and the final answer becomes a normal message.
- [A profile override naming the removed provider fails] → explicit run-time error naming the target,
  provider and remedy; docs/install carries a migration note.
- [The live review needs Codex login/network] → acceptance is owner-gated when unavailable, with the
  deviation recorded; no PASS is claimed without evidence.
- [Fork rebase could reintroduce the provider code] → README/NOTICE procedure and the "no subagent
  provider registered" guard test.
- [Hidden-route coupling in setup config] → documented; workflows still loads when the route/provider
  is missing, and the review fails with a clear diagnostic.
- [Cancelling a live review can quarantine the unit's review-queue slot until its teardown confirms]
  → let a started round settle instead of cancelling it mid-flight during acceptance; a slot whose
  teardown never confirms needs a host restart, which is outside an agent session.

## Migration Plan

1. Land the adapter projection and the external-provider deletion with package tests.
2. Switch the setup reviewer default, regenerate the patch/vendored tree, update composition
   assertions.
3. Rewrite docs/readme/manual harnesses and sync the delta specs into the main specs.
4. Verify: narrow suites, typecheck/build, generation and composition validators, a real review
   through the new default, then the normal review/approval/archive flow.
5. Rollback is a version downgrade: the previous build restores the external providers and defaults.
   Review-unit and review-thread stores are local scratch; no data or approvals are migrated or
   deleted. After the upgrade the first round of each unit starts a fresh child; later rounds reuse
   it.

## Risk posture

- Deployment: a DSH profile installs the setup bundle; this change edits code, defaults, docs and
  specs, and deletes provider code. No production data service is involved.
- Threat model: the review child runs Codex in the fixed read-only sandbox with non-interactive
  approvals; DSH tools are not forwarded. The new failure surface is the projection/parse boundary
  (fenced transcript), the profile-override path (removed provider names), and the role-child seam
  (continuation). The role store holds child ids, names, cwd, and timestamps only; the seam adds no
  egress and no credential.
- Failures counting as data loss or security exposure: publishing a verdict whose text is not the
  reviewer's answer; leaking credentials into records/logs; letting a Codex turn edit files; changing
  approval validity. The design addresses each: answer-only text, no credential writes, no write
  route, unchanged marker/history.
- P1 budget: hardening findings are acceptable as P1 with evidence and a fix; no known data-loss or
  security exposure remains by design.

## Open Questions

None; the owner resolved the one scope decision (delete Codex write capability).
