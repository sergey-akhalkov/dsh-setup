# Spec Delta — workflows

## ADDED Requirements

### Requirement: Shipped review execution is a subagent

Every shipped review step SHALL execute its resolved reviewer as a native local subagent child on the
`spawn` provider with `agentOptions.provider: codex-cli`; the change-intake `spec-review` is included.
The execution SHALL be cataloged in the Subagents list with status, duration, usage when reported, an
openable transcript and Stop, and the review panel MUST NOT be the execution surface.

#### Scenario: Review child is a subagent

- **WHEN** any shipped review step starts
- **THEN** the Subagents list carries a native child row with running/completed status and the row opens the transcript

#### Scenario: Intake review is a subagent

- **WHEN** the change-intake `spec-review` step starts on a change
- **THEN** it runs the same native child path as a change spec review, not a panel-only execution

#### Scenario: Live review can be stopped from the child

- **WHEN** a live review's child row is stopped
- **THEN** the activation is disposed and the review settles by the existing cancellation rules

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

The review prompt SHALL name a stable unit key (`review:<change>:section:<key>`,
`review:<change>:task:<id>`, or `review:<change>:whole:<phase>`) and the unit's snapshot checkout SHALL
live at a path derived from that key, so a provider that reports a durable thread entry is resumed on
every round when the entry is valid. A task or section round after `FINDINGS` SHALL carry the prior
findings and diff into that thread; a whole-scope round SHALL be a full review in the same thread. The
local verdict record MAY name the thread id and reuse value when the provider supplies attempt-specific
evidence; a provider that supplies none — including the shipped native `codex-cli` reviewer — SHALL
start a fresh Codex thread on every round and its record MUST omit the thread fields. The unit's thread
entry SHALL be merged into the durable map when an attempt supplies one, not only when the snapshot is
discarded.

#### Scenario: Same unit resumes the thread

- **WHEN** a unit is reviewed again after `FINDINGS` and the provider reports a usable thread entry
- **THEN** the prompt carries the same unit key and the provider resumes the prior review thread

#### Scenario: Different unit starts a thread

- **WHEN** the unit key differs
- **THEN** the provider starts a new thread and never resumes another unit's conversation

#### Scenario: Task round returns the fixes

- **WHEN** a task or section unit is re-reviewed
- **THEN** the prompt carries the complete prior-finding inventory and the diff from the reviewed tree

#### Scenario: Whole-scope round is full

- **WHEN** a whole-scope unit is re-reviewed
- **THEN** the prompt is a full review, not a focused diff round

#### Scenario: Missing entry starts a fresh thread

- **WHEN** a unit's durable entry is absent or unusable
- **THEN** the provider starts a fresh thread and the record does not claim the prior conversation

#### Scenario: Shipped reviewer starts a fresh thread

- **WHEN** the shipped native `codex-cli` reviewer runs a later round of one unit
- **THEN** it starts a fresh Codex thread and the local record carries no thread id or reuse value

#### Scenario: Settled attempt names its thread

- **WHEN** a review attempt publishes a verdict with attempt-specific thread evidence
- **THEN** the local record names the thread id and reuse value, and the portable approval is unchanged

#### Scenario: Thread entry is durable at settlement

- **WHEN** a review attempt supplies thread evidence and settles
- **THEN** its unit's thread entry is merged into `.dsh/workflows/review-threads.json` before the snapshot is discarded
