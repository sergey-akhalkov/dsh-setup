# Spec Delta

## ADDED Requirements

### Requirement: Review risk posture

A change MAY declare a `## Risk posture` section in `design.md` naming its deployment and threat
model, the failures that count as data loss or security exposure, and its P1 defect budget. Every
review instruction SHALL read it. A real failure inside the declared posture SHALL be P0. A real
failure outside it SHALL be P1 with the same evidence and fix. The posture MUST NOT omit a finding,
and an absent section SHALL keep the current conservative rubric.

#### Scenario: A real in-posture failure stays P0

- **WHEN** a change declares a risk posture that includes concurrent local modification of the
  managed files and the task's behavior loses one such modification
- **THEN** the review reports the failure as P0 with its evidence and fix

#### Scenario: A real out-of-posture failure is reported as P1

- **WHEN** a change declares a posture that excludes a hostile local process and the task's behavior
  fails only under that scenario
- **THEN** the review reports the failure as P1 with its same evidence and fix, and the finding is
  not dropped

#### Scenario: No posture keeps today's behavior

- **WHEN** the reviewed change has no `## Risk posture` section
- **THEN** the review applies the current conservative rubric and its verdict is unchanged by this
  requirement

### Requirement: Risk posture on a destructive change

A change that adds or changes a data-destructive, credential-handling, or external-boundary behavior
is expected to carry a `## Risk posture` section. The spec review SHALL report its absence as a P1
`plan-shape` finding.

#### Scenario: A destructive change without a posture

- **WHEN** a change adds or changes a data-destructive, credential-handling, or external-boundary
  behavior and its `design.md` carries no `## Risk posture` section
- **THEN** the spec review reports the absence as a P1 `plan-shape` finding

#### Scenario: A plan-only change needs no posture

- **WHEN** a change touches only documentation, wording, or non-destructive presentation behavior
- **THEN** the spec review raises no finding for the missing section

### Requirement: Concentrated finding class in the review refusal

When the settled record of a due review unit reports two or more findings of one `class`, every
review turn-close refusal and review-settlement message that names the verdict SHALL name each such
class with its count and the two intended next actions: a design change that removes the class, or an
owner decision to accept or defer it with a filed issue. At most three classes SHALL be named.

#### Scenario: A concentrated class is named

- **WHEN** the settled record of a due unit carries three `path-boundary` findings and two
  `missing-test` findings
- **THEN** the refusal names both classes with their counts and the two intended next actions

#### Scenario: Distinct classes add no line

- **WHEN** every class on the settled record has exactly one finding
- **THEN** the refusal is unchanged and names no class

#### Scenario: Four classes stay bounded

- **WHEN** the settled record carries two findings in each of four classes
- **THEN** the refusal names three classes and summarizes the remainder as a count

#### Scenario: An unknown stored class cannot spoof the line

- **WHEN** a stored record carries a missing `class` and an arbitrary `class` string, two findings
  in all
- **THEN** both render as `other`, the vocabulary stays fixed, and no stored text reaches the message

### Requirement: Class line ownership

The class line SHALL be produced only by the shared class-summary formatter. The compact
`/workflows status` projection and archive-authorization diagnostics MUST NOT add it. A persisted
settlement reason that carries the line MAY appear in per-run status, which echoes the reason rather
than adding the line.

#### Scenario: Compact status and archive keep their text

- **WHEN** the settled record carries two findings of one class and the compact `/workflows status`
  projection or the archive-authorization diagnostic renders the unit
- **THEN** neither message carries the class line

#### Scenario: Per-run status echoes without adding

- **WHEN** a concentrated first publish persists its blocked settlement reason and a later per-run
  `workflows` status action reports the orphaned run
- **THEN** the reported reason is the persisted settlement text, not a second rendering of the line

### Requirement: The class line never changes an obligation

The class line SHALL NOT approve, settle, or weaken any review obligation. Only a current `PASS`
ends the unit, the round count stays uncapped, and `maxBlocks` still bounds steering.

#### Scenario: A PASS adds no line

- **WHEN** the unit's settled record is a `PASS`
- **THEN** no class line is rendered and the unit is approved as today

#### Scenario: The line never approves

- **WHEN** a concentrated class is named in the refusal and the model does not reach a `PASS`
- **THEN** the unit stays due, the turn-close refusal still applies, and no record is approved
