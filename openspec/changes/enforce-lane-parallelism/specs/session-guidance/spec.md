# Spec Delta

## MODIFIED Requirements

### Requirement: Work checkpoint guidance

The always-on working contract SHALL state that a substantial pause and each step interval end with a
`work_checkpoint` call carrying the lane plan, the current bottleneck, and the action that removes it.
It SHALL state that at most one runnable lane is owned by the lead, every other independent lane starts
a tagged worker carrying exactly one `lane-tag: <change>#<n>` for a plan-bound lane or one
`checkpoint-lane: <checkpointId>/<laneId>` for an ad-hoc lane without a heading in its name or
description, a `mode: write` lane (including a new file) runs in its own worktree, a `mode: read` lane
may share the lead's root, and the last serial heading with a shared `resource:` is the plan tail. The clause MUST
stay in the existing section and within the 1500 estimated-token budget.

#### Scenario: Pause checkpoint

- **WHEN** the assembled contract is read before a substantial pause
- **THEN** it directs a checkpoint call with the lane plan, the verified work, the bottleneck, and
  its remedy

#### Scenario: Parallel lane

- **WHEN** the lane plan computes independent lanes
- **THEN** the contract directs one tagged worker per non-lead lane before closing and keeps
  integration in the main agent

#### Scenario: Serial reason

- **WHEN** the remaining work is serial because the stand, the build, or the commit is shared
- **THEN** the contract directs the plan's last serial heading to name the shared `resource:` entry,
  not a single owner or a prose reason

#### Scenario: Code lane worktree

- **WHEN** a non-lead lane is `mode: write` or creates a new file
- **THEN** the contract directs its worker to a worktree checkout outside the lead's tree, while a
  `mode: read` lane may share

#### Scenario: No second section

- **WHEN** the contract is assembled
- **THEN** the guidance is part of the existing working-principles section, not a second always-on
  section

#### Scenario: Budget preserved

- **WHEN** repository validation measures the working contract
- **THEN** the measured size stays within the documented 1500 estimated-token budget

### Requirement: Plan work streams

The always-on working contract SHALL state that a multi-file or multi-step task names its independent
lanes with owners and scopes in the plan before the first edit, and refreshes that plan at each work
checkpoint. It SHALL direct one tagged worker per independent non-lead lane, reserve at most one lane
for the lead, name a shared `resource:` tail when the stand, build, or commit serializes the end, and
use a worktree for every `mode: write` lane while a `mode: read` lane may share. A single localized fix
MUST NOT require this, and the clause MUST keep the contract within its documented 1500 estimated-token
budget.

#### Scenario: Independent streams in the plan

- **WHEN** a multi-file task has independent work streams
- **THEN** the contract directs the plan to name each lane, its owner, and its owned files, and to
  start one tagged worker per independent non-lead lane

#### Scenario: One lead lane

- **WHEN** the plan reserves the lead for integration
- **THEN** the contract limits the lead to one runnable lane and assigns the other lanes to workers

#### Scenario: Serial reason

- **WHEN** the planned work has no independent streams because a shared resource serializes it
- **THEN** the contract directs one shared `resource:` tail instead of a worker for that group

#### Scenario: Plan refreshed at a checkpoint

- **WHEN** the work reaches a substantial pause or a step interval
- **THEN** the contract directs the checkpoint to refresh the lane plan rather than restate it

#### Scenario: One-line fix

- **WHEN** the task is a single localized fix
- **THEN** the contract does not require a plan or work streams

#### Scenario: Budget preserved

- **WHEN** repository validation measures the working contract
- **THEN** the measured size stays within the documented 1500 estimated-token budget
