# Spec Delta

## MODIFIED Requirements

### Requirement: Legacy gate composition

While an installed legacy plugin owns a behavior, a step that covers it SHALL declare `legacy` with the plugin and signal, set `ownership: defer`, read the legacy record as evidence, and MUST NOT steer or dispatch its executor. Ownership MAY be per definition or per step: a `defer` definition declares its source once and defers every step; a deferred step leaves the other steps in its definition `own`. The engine gate SHALL apply only to `own` steps.

#### Scenario: Deferred workflow reads the legacy record

- **WHEN** the legacy checkpoint gate is installed and the retro workflow is deferred
- **THEN** the workflow reads the checkpoint record and does not add a second steer

#### Scenario: Step-level defer

- **WHEN** a local definition is `own` but one of its steps declares `ownership: defer` to an installed and enabled legacy source
- **THEN** the workflow reads that source's record and the legacy gate is the only steer for the behavior

#### Scenario: Shipped intake composes with the strict review rule

- **WHEN** the shipped `change-intake` loads with the installed strict `spec-review` rule
- **THEN** it loads with its `spec-review` step owned, the engine dispatches the native review executor for it, and no legacy gate steers that review

#### Scenario: No double steer

- **WHEN** a deferred workflow step and a legacy gate cover the same obligation
- **THEN** only the legacy gate refuses the close

### Requirement: Owned verification

The `verify` definition SHALL be the only verification gate: after a code-writing turn, it SHALL require a foreground zero-exit result for the configured commands after the last write, and refuse the close until that result exists. The definition MUST NOT execute the command; the agent runs it. A profile that configures an empty `commands` list SHALL keep the definition inert: the step records `no-command` evidence and the turn close is allowed without a verification steer.

#### Scenario: Check is required

- **WHEN** a turn wrote code and the verify definition is active
- **THEN** the close is refused until the configured command exits zero after the last write

#### Scenario: Command is not executed by the gate

- **WHEN** the definition names a command
- **THEN** the definition does not execute it; the agent runs it and the workflow reads the result

#### Scenario: Legacy row is silent

- **WHEN** a profile still carries a `dsh-studio-verification-gate` or `dsh-setup-verification-gate` override
- **THEN** the override mounts no row, produces no steer, and `verify` is the only verification gate

#### Scenario: No configured command keeps it inert

- **WHEN** a profile configures `verify.commands` as an empty list and a turn writes code
- **THEN** the step records `no-command` evidence, the close is allowed, and no verification steer is added

### Requirement: Retirement parity

A legacy gate behavior SHALL move to a workflow `own` definition only after a release-bound parity
report passes. The report SHALL be a tracked asset at `assets/parity/retire-legacy-gates.json`, replay
legacy scenarios in shadow, and include the covered template hashes. The legacy side of each retained
case SHALL come from a retained executable baseline in the workflows test package that imports no
deleted plugin code, or, for a removed source, from the recorded case decisions in that baseline; the
workflow side SHALL still execute. The baseline fingerprint SHALL cover those decisions, so editing a
frozen decision and its matching workflow outcome SHALL still make the tracked report stale. A baseline
change MUST regenerate the report before `--check` passes again.
`pnpm workflows:parity --check` MUST fail on a missing, stale, or mismatched report or a missing
baseline evaluator; a fresh installation SHALL load the shipped report and `own` definitions. The
`integration-review` is now a required review, so the legacy soft integration scenario SHALL NOT be
replayed and its parity entry SHALL be removed from the report; the removal is a declared, documented
difference and MUST NOT count as a parity mismatch. The remaining scenarios, the report, and the
template hashes SHALL be regenerated together. After the delegation plugin is removed, a failing parity
report is remedied by fixing the report, the retained baseline, or the definition; no legacy switch is
available to re-enable.

#### Scenario: Parity passes

- **WHEN** every retained legacy scenario produces the same allow/refuse decision in the workflow shadow run
- **THEN** the workflow definition may be `own`

#### Scenario: Soft signal keeps its refusal sequence

- **WHEN** the legacy soft integration entry is compared after the integration review became required
- **THEN** the entry is retired as a declared difference, no soft refusal sequence is replayed, and `--check` passes with the regenerated report

#### Scenario: Exhausted soft run does not block archive

- **WHEN** an old run settled on the retired soft budget, every checked task has a `PASS`, and the intake receipt exists
- **THEN** the old settlement approves nothing, the archive still requires the current integration `PASS`, and the exhausted old run does not block the archive by itself

#### Scenario: Soft integration entry is retired

- **WHEN** the parity report is regenerated after the integration review became required
- **THEN** the legacy soft integration entry is absent, the removal is named as a declared difference, and `--check` passes

#### Scenario: Parity mismatch has no legacy fallback

- **WHEN** a retained scenario mismatches after the plugin is removed
- **THEN** `pnpm workflows:parity --check` fails and the remedy names the report, the retained baseline, or the definition, not a legacy switch

#### Scenario: Fresh installation

- **WHEN** a fresh installation loads the shipped report and `own` definitions
- **THEN** the shipped parity report, the settings matrix, and the matching `own` definitions are present, their template hashes match, and all load successfully

#### Scenario: Parity fails

- **WHEN** a retained scenario differs, the report is missing, a template hash changed, or a gate status is not `pass`
- **THEN** `pnpm workflows:parity --check` fails with the scenario or the expected and actual hash and the owned definition is refused

#### Scenario: Report is release-bound

- **WHEN** a definition template changes after the report was generated
- **THEN** `--check` fails with the definition id and the expected and actual template hash, and the release is blocked

#### Scenario: Missing report at runtime

- **WHEN** an installed profile has no readable or matching report
- **THEN** the loader refuses the `own` definition with the report path, the expected and actual hash, and the `pnpm workflows:parity` remedy

#### Scenario: Baseline outlives the runtime

- **WHEN** the delegation plugin is absent and every retained scenario still matches the retained executable baseline
- **THEN** `pnpm workflows:parity --check` passes and the `own` definitions load

#### Scenario: Verification cases outlive the runtime

- **WHEN** the verification plugin is absent and its cases keep the recorded legacy decisions in the retained baseline
- **THEN** the workflow side still executes, `pnpm workflows:parity --check` passes, and the `verify` definition loads

#### Scenario: Edited baseline is stale

- **WHEN** a retained baseline decision changes without regenerating the tracked report
- **THEN** `--check` fails and names the stale report instead of certifying the edited baseline

### Requirement: Installed definitions

The engine SHALL ship the built-in process definitions: `task-review`, `spec-review`,
`integration-review`, `retro`, and `verify`. The three review definitions and `verify` declare `own` and
carry no legacy source. `retro` keeps its surviving `goal-continuity` `work_checkpoint` source reference
and the per-signal ownership check that refuses it while that source is enabled. When an approved local
copy of a shipped definition is refused by the ownership or parity rules, the engine SHALL keep the
shipped definition effective and SHALL report the refusal and the reapproval remedy. `change-intake`
SHALL be contributed by `@dsh-studio/plugin-openspec`. The review definitions are the built-in process,
not product-specific content: a new product-specific definition MUST NOT be added without its own
delta, and a contributed definition MUST run from the generic schema and MUST NOT require a new
id-specific engine behavior.

#### Scenario: Engine-shipped exceptions

- **WHEN** a fresh installation loads the engine definitions
- **THEN** `task-review`, `spec-review`, `integration-review`, `retro`, and `verify` load with their `own` ownership, the review definitions and `verify` carry no legacy source, and `retro` keeps its surviving `goal-continuity` source reference

#### Scenario: Refused local override keeps the shipped gate

- **WHEN** an approved local `verify` copy from the pre-removal setup fails the ownership or parity rules after the upgrade
- **THEN** the shipped `verify` definition remains effective, a configured command still blocks an unchecked close, and the refusal names the reapproval remedy

#### Scenario: Contributed intake loads

- **WHEN** the OpenSpec plugin registers `change-intake` while the engine is available
- **THEN** it loads with the requirements, architecture, interface, create-change, spec, spec-review, and approval steps, and the spec-review step is owned by the review executor

#### Scenario: No new engine content

- **WHEN** a plugin contributes a definition
- **THEN** the engine lists and runs it without an engine release that names or hard-codes that definition id

## ADDED Requirements

### Requirement: Surviving checkpoint ownership

Legacy ownership SHALL be resolved per declared signal, not per provider. An `own` definition or step
MUST be refused while its matching legacy signal is enabled; a `defer` definition or step MUST be refused
unless that signal is enabled. The surviving source is the checkpoint signal: `retro` to `goal-continuity`
`work_checkpoint`, following `checkpoint.automation`.

#### Scenario: Defer with the checkpoint switch off is refused

- **WHEN** `retro` is `defer` and `checkpoint.automation` is false
- **THEN** the definition is refused and neither owner is silently left enforcing the checkpoint

#### Scenario: Enabled defer loads

- **WHEN** the definition is `defer` and its matching legacy signal is enabled
- **THEN** the definition loads and reads the legacy record without adding a second steer

#### Scenario: Installed but inert source does not block own

- **WHEN** the definition is `own` and the matching legacy source is installed but its signal is disabled
- **THEN** the definition loads and the disabled source does not steer

#### Scenario: Split state is refused

- **WHEN** the definition is `own` while the matching legacy signal is still enabled
- **THEN** the definition is refused with the split-state diagnostic and the setting that MUST be turned off

#### Scenario: Rollback

- **WHEN** the owner re-enables `checkpoint.automation` and flips `retro` back to `defer`
- **THEN** the checkpoint signal steers again and the workflow adds no second steer

## REMOVED Requirements

### Requirement: Surviving legacy ownership

**Reason**: The verification legacy source is removed; only the checkpoint source survives.

**Migration**: Use `retro` with the `goal-continuity` `work_checkpoint` signal; there is no verification legacy source or row to enable.
