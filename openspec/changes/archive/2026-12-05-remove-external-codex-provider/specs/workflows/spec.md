# Spec Delta — workflows

## ADDED Requirements

### Requirement: Shipped review execution is a subagent

With the shipped setup, every shipped review step (including the change-intake `spec-review`) SHALL
execute its `codex` reviewer as a native local subagent child on `spawn` with
`agentOptions.provider: codex-cli`. The execution SHALL be cataloged in the Subagents list with
status, transcript, usage when reported, and Stop, and the review panel MUST NOT be the execution
surface.

#### Scenario: Review child is a subagent

- **WHEN** a shipped review step starts with the shipped setup
- **THEN** the Subagents list carries a native child row with running/completed status and the row opens the transcript

#### Scenario: Intake review is a subagent

- **WHEN** the change-intake `spec-review` step starts on a change with the shipped setup
- **THEN** it runs the same native child path as a change spec review, not a panel-only execution

#### Scenario: Unit child is reused

- **WHEN** a later round of the same review unit starts
- **THEN** the engine continues that unit's child Session and the Subagents list gains a turn for it, not a new row

#### Scenario: One notice per round

- **WHEN** a role child round completes
- **THEN** exactly one native settlement notice reaches the parent and the engine parses the verdict from that same settlement

#### Scenario: Profile override keeps its provider

- **WHEN** a profile overrides `reviewers.codex` or the configured fallback reviewer runs
- **THEN** that reviewer's configured provider is used and the shipped-subagent rule does not apply

#### Scenario: Live review can be stopped from the child

- **WHEN** a live review's child row is stopped
- **THEN** the activation is interrupted and the review settles by the existing cancellation rules

#### Scenario: Panel stays the state surface

- **WHEN** an operator opens the review panel
- **THEN** it reports review due/live/verdict state while the execution remains the subagent child

## MODIFIED Requirements

### Requirement: Shipped strong reviewer defaults

The `reviewers.codex` entry SHALL select the shipped strong Codex model with `xhigh` reasoning effort
through the `spawn` provider with `agentOptions.provider: codex-cli`, and a review step naming `codex`
SHALL start a native local child with that route, model, and effort; a profile may override the entry
but the shipped default MUST NOT be the weaker model and MUST NOT name a removed external provider.

#### Scenario: Shipped reviewer defaults

- **WHEN** a review step names the `codex` reviewer with the shipped setup
- **THEN** the reviewer starts on `spawn` with the `codex-cli` route, the strong model, and `xhigh` effort

#### Scenario: Shipped review is a visible native child

- **WHEN** the shipped review starts
- **THEN** its subagent-list row is a cataloged native child with running/completed status, active-turn duration, and token usage when reported

#### Scenario: Profile override

- **WHEN** a profile overrides `reviewers.codex`
- **THEN** its provider, route, model, and effort replace the shipped values for that reviewer

### Requirement: Review unit thread continuity

The engine SHALL persist one durable native reviewer child per review unit — the stable review key for
one change and scope (a whole phase for spec/integration, a task id or section key for task reviews)
plus the reviewer identity and owning root session — and reuse it on later rounds of that same unit:
the first round starts the unit's child, a later round continues that same child and resumes its
`codex-cli` thread, and the child's catalog row gains a turn rather than a new row. Rounds for
different units keep their own children and may run in parallel; only rounds of one unit serialize on
its child. The role store SHALL live in workspace-local scratch (`.dsh/workflows/review-roles.json`)
with child id/name/cwd, owning root, reviewer fingerprint, and the validated child-to-thread entry
only — no prompt text or credentials. The engine SHALL preserve the unit's child-to-thread entry
across disposable snapshot cleanup and restore it into the next round's checkout before continuation.
A matching child whose reviewer fingerprint changed, whose owning root is another session, or whose
store entry is missing or unusable SHALL start a fresh child for this unit/root and replace or add the
entry; a missing entry MUST NOT collide with the durable catalog name, so recovery MUST reuse the
matching catalog child or allocate an unused name. A live continuation failure SHALL fail the round
rather than silently starting over. The local verdict record MAY name the role child and thread
evidence; the portable approval MUST NOT change.

#### Scenario: Same unit resumes the thread

- **WHEN** a unit is reviewed again after `FINDINGS` and its unit child is usable
- **THEN** the engine continues the same child, the prompt carries the unit key, and the provider resumes the prior thread

#### Scenario: Different unit starts a thread

- **WHEN** the review unit key differs
- **THEN** a different child and thread are used and no other unit's conversation is resumed

#### Scenario: Task round returns the fixes

- **WHEN** a task or section unit is re-reviewed
- **THEN** the prompt carries the complete prior-finding inventory and the diff from the reviewed tree

#### Scenario: Whole-scope round is full

- **WHEN** a whole-scope unit is re-reviewed
- **THEN** the prompt is a full review, not a focused diff round

#### Scenario: Missing entry starts a fresh thread

- **WHEN** a unit's role store entry is absent or unusable
- **THEN** a fresh child and thread start and the round does not claim the prior conversation

#### Scenario: Shipped reviewer starts a fresh thread

- **WHEN** the first shipped review round of a unit runs
- **THEN** it creates the unit child and its thread, and later rounds resume them

#### Scenario: Settled attempt names its thread

- **WHEN** a review attempt settles with role-child or thread evidence
- **THEN** the local record may name it and the portable approval is unchanged

#### Scenario: Thread entry is durable at settlement

- **WHEN** a review unit child is created or continued and the attempt settles
- **THEN** its store entry, including the validated child-to-thread mapping, is merged into `.dsh/workflows/review-roles.json` before the snapshot is discarded

#### Scenario: Second round reuses one child

- **WHEN** the same review unit reviews again in a later round
- **THEN** the child Session id is unchanged and no new subagent row is created

#### Scenario: Snapshot cleanup keeps the thread

- **WHEN** a round settles and its disposable checkout is removed
- **THEN** the next round for that unit restores the stored thread entry into its checkout and resumes the same Codex thread

#### Scenario: Reviewer change starts a fresh child

- **WHEN** the effective reviewer provider, model, or effort differs from the stored fingerprint
- **THEN** a fresh unit child starts and the record names the configuration that actually ran

#### Scenario: Different root session gets its own child

- **WHEN** another root session reviews the same unit
- **THEN** it starts or reuses a child under its own root and never continues another root's child
