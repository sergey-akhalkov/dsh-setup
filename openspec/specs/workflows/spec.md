# workflows Specification

## Purpose
Defines stored workflow definitions, event and optional intent triggers, durable obligation runs, step executors, evidence verification, and the gates that refuse a turn close or a creation/archive command while a required step is open.

## Requirements

### Requirement: Workflow definition

The plugin SHALL load workflow definitions from `.dsh/workflows/definitions/*.json`, the approved local overrides, the engine's own shipped definitions, and the definitions registered by installed plugins through the host registry service. A definition SHALL carry an id, name, version, trigger, an ordered step list, and settings; it MUST be data, not executable code. A plugin-contributed definition SHALL be read-only and SHALL name its contributing plugin as its source. The engine MUST NOT read a plugin's package files, scan package directories, or accept a config path list. An unknown field, a missing step id, a duplicate step, or an invalid edge SHALL fail load with the definition and field.

#### Scenario: Valid definition loads

- **WHEN** a definition has a known schema, unique step ids, and valid edges
- **THEN** it is listed and can be started

#### Scenario: Invalid definition is refused

- **WHEN** a definition has a duplicate step id or an unknown field
- **THEN** plugin load fails with the definition id and the field

#### Scenario: Shipped defaults are read-only

- **WHEN** the user has not created a local definition
- **THEN** the installed definitions (engine-shipped or plugin-contributed) are available and cannot be edited in place

#### Scenario: Contributed definition loads

- **WHEN** an installed plugin registers a valid definition while the registry service is available
- **THEN** the definition is listed with the plugin as its source and can start under the same rules as an engine-shipped definition

### Requirement: Workflow description

A workflow definition MAY carry an optional human-readable `description` of at most 500 characters. The description SHALL be definition data, SHALL pass the same closed-schema validation as every other field, and MUST NOT change the trigger, steps, or evidence. The editor SHALL let the user edit it, and the workflow list, the inspector, and the session workflow page SHALL show it; a definition without one SHALL show an explicit empty state rather than borrowed text.

#### Scenario: Description is shown

- **WHEN** a definition carries a description
- **THEN** the workflow list, the inspector, and the session workflow page show it, and the graph and runs are unchanged

#### Scenario: Description is optional

- **WHEN** a definition has no description
- **THEN** it loads and runs unchanged and the surfaces show the documented empty state

#### Scenario: Description is bounded and validated

- **WHEN** a description is longer than the bound or is not a string
- **THEN** the definition fails validation with the definition and the field

#### Scenario: Description is data only

- **WHEN** a description contains JSON, a command, or a path
- **THEN** it is stored and displayed as text and MUST NOT be executed or used as evidence

### Requirement: Deterministic triggers

A deterministic trigger SHALL match one of `turn.stopping`, `tool.pre-execute`, `tool.result`, `fs.change`, `subagent.end`, or `review.record`, with an optional workspace, session, tool, path, or subject filter. It SHALL be `shadow` or `active`; a shadow trigger records without creating a run. A matched active trigger SHALL create at most one run per dedupe key.

#### Scenario: Shadow trigger records only

- **WHEN** a shadow trigger matches a turn stop
- **THEN** the evaluation is recorded and no run is created

#### Scenario: Active trigger creates a run

- **WHEN** an active trigger matches an event with no existing run for its key
- **THEN** one run is created and its first step is requested

#### Scenario: Filter mismatch

- **WHEN** a file event is outside the trigger's path filter
- **THEN** the evaluation records `filter-mismatch` and no run starts

### Requirement: Intent trigger

An intent trigger MAY classify a user message with a model and create a run only when `allowIntent` is true. It MUST be labeled `intent`, MUST record the classifier, confidence, and reason, and MUST default to shadow. An active intent trigger MUST require a user-confirmed definition and MUST NOT be presented as a deterministic event.

#### Scenario: Intent is shadow by default

- **WHEN** an intent trigger matches a message and `allowIntent` is false
- **THEN** the evaluation records the classifier and confidence and no run starts

#### Scenario: Active intent needs opt-in

- **WHEN** a definition marks an intent trigger active without `allowIntent`
- **THEN** its runs are refused and the trigger stays shadow

#### Scenario: Classification is visible

- **WHEN** an intent evaluation is recorded
- **THEN** the Why-not entry names the classifier, confidence, and reason

### Requirement: Trigger evaluation and dedupe

Each observed event SHALL be evaluated against every trigger and SHALL record matched or not matched with one reason: `event-mismatch`, `filter-mismatch`, `not-applicable`, `dedupe`, `disabled`, `not-ready`, or `error`. A dedupe key SHALL include the trigger, session, and the event's turn or path/tool subject; a repeated key MUST NOT create a second run unless the definition sets `repeat: true`.

#### Scenario: Reason is recorded

- **WHEN** an event does not match a trigger's subject filter
- **THEN** the evaluation says `filter-mismatch` and names the rejected subject

#### Scenario: Non-applicable observation is suppressed

- **WHEN** a trigger's legacy applicability decision returns false
- **THEN** the evaluation records `not-applicable` and no run is created

#### Scenario: Duplicate is suppressed

- **WHEN** the same trigger and subject are observed twice in one turn
- **THEN** the second evaluation says `dedupe` and no second run starts

#### Scenario: Repeat is explicit

- **WHEN** a definition sets `repeat: true` and the same subject recurs
- **THEN** a new run is created and the previous run is not modified

### Requirement: Run lifecycle

A run SHALL be persisted atomically under `.dsh/workflows/runs/<runId>.json` with definition, trigger, session, workspace, status, steps, and evidence. Status SHALL be `running`, `blocked`, `completed`, `failed`, `cancelled`, or `interrupted`. On startup, a run left `running` or `blocked` by a previous process SHALL be marked `interrupted` and MUST NOT be auto-completed. When the session that owns a run ends (its agent is disposed), its `running` or `blocked` runs SHALL be marked `interrupted` with a bounded reason; that path MUST NOT complete a run and MUST NOT change its step states. An advancement that was in flight when the session ended MUST NOT persist a non-interrupted state for that run: the engine records the ended run identity and re-checks it before and after persisting, replacing a stale advance with the interrupted state.

#### Scenario: Run is durable

- **WHEN** a step settles
- **THEN** the run file is atomically replaced with the new state and remains readable after a restart

#### Scenario: Restart marks unfinished runs

- **WHEN** the plugin loads and finds a run left `running` by an earlier process
- **THEN** it is marked `interrupted` with a bounded reason and is not completed automatically

#### Scenario: Session end marks its runs interrupted

- **WHEN** the session owning a `running` or `blocked` run is disposed
- **THEN** the run is marked `interrupted` and stays resumable by id

#### Scenario: Cancellation is recorded

- **WHEN** the user cancels a run
- **THEN** its status becomes `cancelled` and the open step is recorded as cancelled

### Requirement: Run resume

An `interrupted`, `blocked`, or `failed` run SHALL be resumable by run id at its pending step. Resuming MUST NOT recreate a change directory, restart a resolved step, or start a second run; it SHALL re-evaluate only the pending step from durable state. A failed step SHALL be reopened with its failure evidence, reason, failure class, and attempt count cleared.

#### Scenario: Interrupted run resumes at its pending step

- **WHEN** an interrupted run is resumed by id
- **THEN** it continues at its pending step, its status returns to `running`, and no second run starts

#### Scenario: Failed run reopens its failed step

- **WHEN** a failed run is resumed by id
- **THEN** its failed step becomes open with no evidence or reason, its attempts reset, and the status returns to `running`

#### Scenario: Resume does not recreate a change

- **WHEN** an interrupted intake is resumed after `create-change`
- **THEN** the existing change directory is left in place and the pending `spec` step is re-evaluated

### Requirement: Step model and evidence

A step SHALL carry an id, a title, an executor, a prompt, a completion contract, and a next step or condition. The completion contract SHALL be `file`, `record`, `tool`, `check`, `human`, or `all`; an `all` contract SHALL be a non-empty recursive list satisfied only when every item passes, and its failure SHALL name the first failing item. A `declaration` MAY be used only for a step marked `nonCritical`. A critical step MUST NOT complete on a model claim.

#### Scenario: All contract requires every item

- **WHEN** an `all` contract has a present file and a missing record
- **THEN** the step stays open and the missing record is named

#### Scenario: All partial failure

- **WHEN** one item of an `all` contract fails and the others pass
- **THEN** the step is blocked with the first failing item

#### Scenario: Nested all requires every item

- **WHEN** an `all` contract contains a nested `all` whose check fails
- **THEN** the step stays open and the nested failing item is named

#### Scenario: File evidence completes a step

- **WHEN** the declared artifact exists and is non-empty
- **THEN** the step is marked done with the path as evidence

#### Scenario: Declaration on a critical step is refused

- **WHEN** the model says a critical step is done without matching evidence
- **THEN** the step stays open and the run records the refusal

#### Scenario: Non-critical declaration is allowed

- **WHEN** a step is marked `nonCritical` and the model declares completion
- **THEN** the step is marked done as `self-declared`

### Requirement: Whole-spec review evidence

A whole-spec review record SHALL be read from `.dsh/workflows/records/spec-review/<change>/spec.json`.
The legacy `.dsh/delegation/spec-review/<change>/spec.json` path and the `defer` ownership path are
removed with the delegation plugin, so no enabled legacy switch can select a legacy record. The
record MUST match `rule: spec-review`, the change name, `phase: spec`, `scope: whole`, and a digest
equal to the current change spec digest; only `PASS` completes the step, while an `ERROR` settles the
attempt, MUST NOT approve, and leaves the change due for the next round. A task-scoped record MUST
NOT satisfy a whole-spec step.

#### Scenario: Whole-spec record completes the review step

- **WHEN** `.dsh/workflows/records/spec-review/auth/spec.json` has rule `spec-review`, change `auth`, phase `spec`, scope `whole`, verdict `PASS`, and the current spec digest
- **THEN** the review step is marked done with the record path and digest

#### Scenario: ERROR allows an intermediate close

- **WHEN** the whole-spec record is `ERROR` and the next close starts a new review
- **THEN** the turn may close as a waiting close with the failure visible, no `PASS` exists, and the review continues on the same thread

#### Scenario: Legacy record is not consulted

- **WHEN** only `.dsh/delegation/spec-review/auth/spec.json` exists
- **THEN** the step reads no record and its ownership cannot select a legacy path

#### Scenario: Stale whole-spec record blocks

- **WHEN** the record's digest differs from the current change spec digest
- **THEN** the step is not done and the close steers a fresh whole-spec review

#### Scenario: Task-scoped record is not whole-spec evidence

- **WHEN** only a task-scoped `PASS` exists for the change
- **THEN** the whole-spec step remains open

### Requirement: Host-authenticated authorization

Approval and receipt files SHALL be authenticated: each SHALL carry an HMAC-SHA256 signature made with a host key held outside `.dsh` and never exposed through a tool or output. The loader and archive gate SHALL verify it and MUST refuse a forged, unsigned, or modified record, including after reload. Without the key, an arbitrary shell or `run_code` write MUST NOT fabricate a valid record; a same-user program that can read the key path is outside this threat model (design §11).

#### Scenario: Forged approval is refused

- **WHEN** the model writes a definition file and a matching `.dsh/workflows/approved.json` entry without a valid host signature and the plugin reloads
- **THEN** the definition is not loaded and no run starts

#### Scenario: Forged receipt is refused

- **WHEN** a model-written `.dsh/workflows/receipts/auth.json` has a matching name and digest but no valid host signature and the archive gate reloads
- **THEN** the receipt is refused and the archive remains blocked

#### Scenario: Alternate write path cannot authorize

- **WHEN** a model uses a shell or `run_code` path outside the file-write guard to write a definition and approval pair or a receipt without access to the host key
- **THEN** the missing host signature still refuses the pair or receipt

### Requirement: Main-agent obligation

For a `main` step, the engine SHALL steer the root agent with the step prompt, the exact evidence contract, and the workspace-relative path the verifier checks, and SHALL repeat the steer while the step is open, bounded by `maxBlocks`. It MUST NOT mark the step done from the model's text and MUST NOT start a child instead.

#### Scenario: Step is steered

- **WHEN** a run reaches a `main` step
- **THEN** the root agent receives the step prompt and the evidence contract

#### Scenario: Steer shows the checked path

- **WHEN** a main step's evidence is a draft file
- **THEN** the steer shows the same `.dsh/workflows/drafts/<name>/<artifact>.md` path the verifier checks

#### Scenario: Repetition is bounded

- **WHEN** the step stays open across `maxBlocks` closes
- **THEN** the gate allows the close with a visible violation and no further steer

#### Scenario: Text claim is not evidence

- **WHEN** the model writes that the step is complete without the required artifact
- **THEN** the step remains open

### Requirement: Subagent and tool executors

A `subagent` step SHALL start a registered provider with a prompt and a JSON result schema, record the child id and result, and fail the step on a non-completion or invalid result. A `tool` step SHALL call only a tool on the definition's allowlist, record the call id and outcome, and MUST NOT construct a shell command from model output.

#### Scenario: Child result satisfies the step

- **WHEN** a child completes with a schema-valid result
- **THEN** the step is marked done with the child id and result

#### Scenario: Invalid child result fails

- **WHEN** a child returns a result that does not match the schema
- **THEN** the step is marked failed with the validation error

#### Scenario: Tool is not allowlisted

- **WHEN** a definition names a tool outside its allowlist
- **THEN** the step is refused before dispatch and the run records the refusal

### Requirement: Branch and loop

A `branch` step SHALL evaluate a JSONLogic predicate over the run context and choose one declared next step. A `loop` step SHALL declare a max iteration count and a stop predicate; reaching the cap SHALL mark the loop `blocked` or `failed` according to the definition and MUST NOT spin.

#### Scenario: Branch chooses a path

- **WHEN** the predicate is true
- **THEN** the true next step is requested and the false step is skipped

#### Scenario: Loop stops on the predicate

- **WHEN** the stop predicate becomes true
- **THEN** the loop exits to its declared next step

#### Scenario: Loop cap is reached

- **WHEN** the iteration count reaches the declared maximum
- **THEN** the loop stops in the declared capped state

#### Scenario: Invalid predicate fails the run

- **WHEN** the predicate is not valid JSONLogic
- **THEN** the run becomes `failed` and the turn is not trapped by a spin

### Requirement: Human step

A `human` step SHALL ask the user through the user-questions service with a bounded prompt, wait for an answer, and record it. The step SHALL declare the accepted answer or answers; only a matching answer completes it, and a non-matching answer leaves the step open or blocked as declared. A timeout or cancellation SHALL leave the step open or cancel the run as declared; it MUST NOT be answered by the model.

#### Scenario: User answers

- **WHEN** the user gives the declared accepted answer
- **THEN** the step is marked done with the answer as evidence

#### Scenario: Rejected answer does not complete

- **WHEN** the user answers no or anything other than the accepted answer
- **THEN** the step remains open or blocked and the run does not complete

#### Scenario: Timeout

- **WHEN** the question times out and the step declares a timeout action
- **THEN** the step becomes blocked or the run is cancelled as declared

#### Scenario: Model cannot answer

- **WHEN** the model tries to complete a human step without a user answer
- **THEN** the step remains open

### Requirement: Turn-close gate

When a root turn stops and an active run has an open `blockTurnClose` step that is owned and not deferred, the engine SHALL steer and refuse the close up to `maxBlocks`. After the cap it SHALL allow the close once and record a visible `VIOLATION` that is not a pass. A run that has reached its owned `review` step MUST NOT be released by that budget: while a due review unit has no live review the engine SHALL record no pass and no `VIOLATION` and MUST keep the run open. Every close refusal that has no terminal outcome of its own SHALL be steered under one per-turn delivery bound of `maxBlocks` — a review refusal, a settled verdict, a failed dispatch, the parity-report refusal, and an engine-owned progress or lane refusal: while the bound is not reached the engine SHALL submit the refusal and hold the turn open; once it is reached the engine SHALL submit no further such refusal in that turn, MUST NOT hold the turn for the refusing obligation, and MUST continue evaluating every unrelated obligation (verification, checkpoint, completion, settled verdicts) under its own rules. The checkpoint and run-step obligations keep their own per-turn budget and their own visible `VIOLATION` close, so every close obligation is bounded and no state is held forever. Ending the turn after the bound MUST NOT release, settle, cancel, or close the review run; the next turn SHALL evaluate it again and submit its own bounded refusal. While every due unit has a live review the close SHALL be allowed as a waiting close with no `VIOLATION` and no message. A review run whose recorded change has been archived MUST NOT hold the close: its failed or blocked review is not a due unit. An unresolved run MUST be settled cancelled once instead of being advanced into a review, so it releases its slot without recording a failed attempt; a terminal run MUST stay unchanged. It MUST fail open on an internal error and MUST NOT evaluate a subagent turn.

A user stop SHALL win over the gate: when the turn's abort signal is set, the gate MUST NOT start a
review, persist an outcome, or submit a message, and a message it already submitted SHALL be removed
from the agent inbox when that signal aborts, so no queued gate message resumes a stopped turn.

#### Scenario: Close is refused

- **WHEN** a required owned step is open at the turn stop
- **THEN** the close is refused and the steer names the step and evidence

#### Scenario: Cap allows a marked close

- **WHEN** a non-review run reaches `maxBlocks` refusals
- **THEN** the turn closes once with a visible `VIOLATION` and is not reported as a pass

#### Scenario: Review close has no cap

- **WHEN** a due review unit has no live review at the turn stop
- **THEN** the close is never recorded as a pass or a `VIOLATION` regardless of prior refusals, the run stays open, and a round starts only for a unit whose current digest and coverage are not already settled

#### Scenario: Review refusals are bounded per turn

- **WHEN** the model attempts the close more than `maxBlocks` times in one turn while a due review unit has no live review, a review start keeps failing, a settled verdict stays due, or the review status is unavailable and the owned-review fallback refuses
- **THEN** every attempt leaves the run open, exactly `maxBlocks` review-refusal messages are submitted for that turn across every review-refusal steer site, no later attempt submits a review-refusal message, no `VIOLATION` is recorded for a review obligation, and the turn may end after the bound

#### Scenario: A failed review start stays retryable

- **WHEN** the review refusal bound is reached while the latest review start has failed
- **THEN** the next turn retries the start under a fresh bound, and the failed start still keeps the unit due and the run open

#### Scenario: An unavailable review status is never released

- **WHEN** the owned-review fallback refuses because the review status is unavailable and the bound is reached
- **THEN** the unit stays due, no `VIOLATION` is recorded, the turn may end, and the next turn refuses again under its own bound

#### Scenario: An unrelated obligation still holds the turn

- **WHEN** the review refusal bound is reached while a verification, checkpoint, or completion obligation is also open
- **THEN** the review submits no message but that other obligation is still evaluated and applies its own reference and hold rules

#### Scenario: An ended turn does not release the run

- **WHEN** a turn ends after the review refusal bound with the run still open
- **THEN** the run is unchanged, it is not settled, cancelled, or closed, and the next turn evaluates it again

#### Scenario: A new turn restores the review refusal delivery

- **WHEN** a later turn attempts its first close while a due review unit still has no live review
- **THEN** the refusal text is submitted once again and the close is refused

#### Scenario: An archived change's run does not hold the close

- **WHEN** an open review run's recorded change has been archived at the turn stop
- **THEN** the close is evaluated without that run and is not refused for it

#### Scenario: An archived review run is settled cancelled once

- **WHEN** a stored unresolved review run's recorded change is archived at the turn stop
- **THEN** no review round starts, the close is not refused for it, the run is cancelled with a reason, and a later close leaves it unchanged

#### Scenario: A date-prefixed entry is the dated layout

- **WHEN** a change's own name starts with a date and its entry in the archive collection carries no date prefix
- **THEN** the entry is read as the dated layout of its suffix, the original name is not treated as archived, and its review keeps refusing until the entry carries a date

#### Scenario: A terminal archived review run is unchanged

- **WHEN** the stored review run's recorded change is archived and the run is already terminal
- **THEN** the run is not rewritten and its stored file stays byte-identical

#### Scenario: Live review allows the waiting close

- **WHEN** every due review unit has a live review
- **THEN** the close is allowed with no message and no `VIOLATION`

#### Scenario: A stopped turn is never steered

- **WHEN** the turn's abort signal is set before the gate dispatches or submits anything
- **THEN** no review starts, no message is submitted, and the stopped turn is not resumed

#### Scenario: A submitted gate message does not survive a stop

- **WHEN** the gate submitted a steering message and the turn's abort signal aborts before the message is claimed
- **THEN** the message is removed from the inbox and no new turn starts from it

#### Scenario: Internal error fails open

- **WHEN** the gate throws while evaluating a run
- **THEN** the turn closes and the error is recorded in the run

#### Scenario: Subagent turn is exempt

- **WHEN** a subagent turn stops
- **THEN** the gate does not evaluate it

#### Scenario: An owned refusal is bounded per turn

- **WHEN** an engine-owned progress or lane gate refuses the close more than `maxBlocks` times in one turn while the state stays unchanged
- **THEN** exactly `maxBlocks` close-refusal messages are submitted for that turn across every shared-budget site, no later attempt submits one, the turn may end, and every obligation stays due

#### Scenario: A new turn starts a fresh budget

- **WHEN** a later turn changes implementation files again with no coverage
- **THEN** its first close refuses again under a fresh budget and its own bound

#### Scenario: An unchanging turn is not refused by the progress gate

- **WHEN** a later turn changes no implementation file
- **THEN** the progress gate does not refuse the close, while completion and the archive remain governed by the review obligations

#### Scenario: A checkpoint or run-step obligation keeps its own budget

- **WHEN** the shared delivery bound is reached while a checkpoint or a run-step obligation is open
- **THEN** that obligation still applies its own per-turn budget and may allow one close recorded as a visible `VIOLATION`

#### Scenario: The bound is shared across refusal sites

- **WHEN** a review refusal has spent the last unit of a turn's refusal budget
- **THEN** no engine-owned progress or lane refusal is steered in that turn, the turn may end, and nothing is released, settled, approved, or unblocked

### Requirement: Pre-execute intake gate

The engine SHALL allow `openspec new change <name>` without starting or resuming a run when an authenticated completed `change-intake` run or authenticated adoption receipt exists for the name, and when the owning run's `create-change` step issues the call. Otherwise it SHALL refuse the call and create or resume the intake run, naming its next step.

#### Scenario: Creation is refused

- **WHEN** the model calls `openspec new change auth` with no completed intake run
- **THEN** the call is refused, the intake run starts, and the model sees the next step

#### Scenario: Owned creation is allowed

- **WHEN** the intake run's `create-change` step calls the same command
- **THEN** the call is allowed and the run records the created change

#### Scenario: Completed intake allows creation

- **WHEN** the run for `auth` is completed and the model calls the command
- **THEN** the call is allowed and no second run starts

### Requirement: Resumable intake before adoption

Before an existing change directory is redirected to adoption, the engine SHALL resolve a resumable `change-intake` run for the same name in the same session and workspace and resume it at its pending step. Only when no resumable run exists SHALL an existing directory without an authenticated receipt be redirected to `/workflows adopt <name>`. Resuming MUST NOT recreate the directory or start a second run.

#### Scenario: Restart after create-change resumes at spec

- **WHEN** a restart finds `openspec/changes/auth/` created and the interrupted intake's pending step is `spec`
- **THEN** resume re-evaluates `spec` without calling `openspec new change`, recreating the directory, or starting adoption

#### Scenario: Existing change without a run redirects to adoption

- **WHEN** the model calls `openspec new change auth` while `openspec/changes/auth/` exists and no resumable intake exists
- **THEN** the call is refused, the message names `/workflows adopt auth`, and no intake run starts

### Requirement: Pre-execute archive gate

The engine SHALL refuse `openspec archive <change>` while a required review or spec-review step is open, no authenticated completed `change-intake` run or authenticated receipt exists, the current whole-spec `PASS` record is missing or stale, or the task list is complete and non-empty and the current `integration-review` `PASS` is missing or stale. A receipt MUST verify its host HMAC; a forged or unsigned receipt MUST NOT satisfy the gate. The refusal SHALL name the run, step, and missing evidence. It MUST allow the archive when the evidence is present and MUST NOT treat a text claim as evidence. When the parser cannot read a shell command as exactly one documented archive invocation or archive move, the engine SHALL refuse the call with the existing "could not be parsed safely" reason instead of allowing it when the command names an archive invocation or an archive move; a command that names no archive SHALL NOT be refused by this rule. The value of a `-m`/`--message` option of a `git commit` command or a `--body` option of a `gh pr create` command is prose data: the engine MUST NOT read an archive mention inside that value as an invocation or move, and SHALL NOT refuse a command whose only archive mention is such a value. The exemption is scoped to those verified pairs: an option value on another subcommand or executable, a global option before the subcommand, a git alias prefix, a command wrapper, or a positional argument a shell evaluates is not data. A single readable command whose executable is `openspec` and whose subcommand is a known non-archive action (for example `validate`, `status`, `show`, `list`, `instructions`, or `new`) is not an archive invocation and SHALL NOT be refused by this rule. Both exemptions cover literal data only: an executable position or archive subcommand, a command wrapper or substitution that evaluates text, a parenthesized or other evaluated subexpression, a command that places an option or another token before the subcommand, an unknown subcommand, a value the scan cannot delimit (unquoted, unterminated, escaped, or carrying a substitution), or any shell control keeps the existing textual rule. A quoted or commented mention outside these data positions is refused rather than interpreted.

#### Scenario: Archive is refused

- **WHEN** a required review step is open for the change
- **THEN** the archive is refused with the run, step, and missing evidence

#### Scenario: No intake run

- **WHEN** no completed `change-intake` run or authenticated receipt exists for the change
- **THEN** the archive is refused with the missing intake run and its next step

#### Scenario: Stale review blocks archive

- **WHEN** the whole-spec record's digest does not match the current change artifacts
- **THEN** the archive is refused with the stale record and the next review action

#### Scenario: Stale integration review blocks archive

- **WHEN** the task list is complete and non-empty and the integration record is missing or its worktree digest is stale
- **THEN** the archive is refused with the stale integration review and the next review action

#### Scenario: Adopted change archives

- **WHEN** a pre-existing change has a valid host-authenticated adoption receipt
- **THEN** the archive gate accepts the receipt and does not require a recreated directory

#### Scenario: Receipt survives pruning

- **WHEN** the run history is pruned after a successful intake and the current whole-spec `PASS` record exists
- **THEN** the valid authenticated receipt still lets the archive gate accept the completed intake

#### Scenario: Archive is allowed

- **WHEN** every required step has verified evidence
- **THEN** the archive is allowed

#### Scenario: Text claim is refused

- **WHEN** the model claims the review passed without a PASS record
- **THEN** the archive remains refused

#### Scenario: Separator cannot hide an unparsed archive

- **WHEN** a shell command contains `openspec archive <change>` after a `;`, `&&`, `||`, newline, or `cd` compound command and the parser cannot read it as one documented invocation
- **THEN** the call is refused with the "could not be parsed safely" reason and the command does not run

#### Scenario: Quoted or compound archive move is refused

- **WHEN** a command moves a change into the archive with a quoted destination or another command after the destination, such as `git status; git mv openspec/changes/auth "openspec/changes/archive"` or `cd .; mv openspec/changes/auth openspec/changes/archive; pwd`
- **THEN** the call is refused with the "could not be parsed safely" reason and the move does not run

#### Scenario: A quoted or commented mention is refused

- **WHEN** a command contains an archive invocation or archive move only inside quoted text that is not a `-m`, `--message`, or `--body` value, or inside a comment
- **THEN** the call is refused with the "could not be parsed safely" reason rather than interpreted

#### Scenario: A commit message is data

- **WHEN** a `git commit` command's `-m`, `--message`, or `--body` value names `openspec` and `archive`, as in `git commit -m "openspec/changes/auth: the archive gate reads"`, and no executable position names an archive action
- **THEN** the archive gate does not refuse the call and the commit runs

#### Scenario: The documented archive form stays gated

- **WHEN** the model runs the documented `openspec archive <change>` form without the required evidence
- **THEN** the archive is still refused with the run, step, and missing evidence, exactly as before this change

#### Scenario: An evaluated message value is not data

- **WHEN** a `git commit -m` value contains a command substitution such as `$(openspec archive auth)`
- **THEN** the call is refused with the "could not be parsed safely" reason and the command does not run

#### Scenario: A wrapper's positional argument is not data

- **WHEN** a message option on a non-allowlisted wrapper, such as `bash -c 'eval "$1"' --message "openspec archive auth"`, passes the archive mention as a positional argument the wrapper evaluates
- **THEN** the value is not masked, the call is refused with the "could not be parsed safely" reason, and the command does not run

#### Scenario: A git alias is not a verified pair

- **WHEN** a `git` command begins with a `-c` alias prefix and an arbitrary subcommand, such as `git -c alias.review='!bash -c' review -m 'openspec archive auth'`
- **THEN** no mask is applied, the call is refused with the "could not be parsed safely" reason, and the alias does not run

#### Scenario: An escaped quote does not start a data mask

- **WHEN** a `git commit -m` value contains an escaped quote and a following command substitution, such as `git commit -m "a \" -m '$(openspec archive auth)' \" b"`
- **THEN** the uncertain quote boundary abandons the mask, the substitution stays scanned, and the call is refused with the "could not be parsed safely" reason

#### Scenario: A parenthesized subexpression is not a non-archive command

- **WHEN** a command places an archive invocation in a parenthesized subexpression of an allowed OpenSpec command, such as `openspec validate (openspec archive auth)`
- **THEN** the predicate rejects the command, the call is refused with the "could not be parsed safely" reason, and the subexpression does not run

#### Scenario: Prose data does not hide an executable archive

- **WHEN** a command contains a `git commit -m` value naming `openspec` and `archive` and, after a shell separator, places `openspec archive <change>` in the executable position
- **THEN** the message value is data, but the call is refused because the executable invocation is still gated, and the command does not run

#### Scenario: A readable non-archive OpenSpec command is allowed

- **WHEN** a change name contains the word `archive` and the model runs one readable command such as `openspec validate narrow-archive-scan-to-invocations --strict`, `openspec status --change <name>`, or `openspec instructions archive --change <name>`
- **THEN** the command is not an archive invocation and is allowed to run

#### Scenario: A non-archive OpenSpec exemption cannot hide an archive

- **WHEN** a command places `archive` in the OpenSpec subcommand position, such as `openspec "archive" auth`, or places an option or another command before it, such as `openspec --store team archive auth`, or adds a shell control
- **THEN** the call is refused with the "could not be parsed safely" reason, or, when one documented archive form is readable, by the archive evidence gate

#### Scenario: Benign compound command is not an archive

- **WHEN** a compound shell command names no archive invocation or archive move
- **THEN** the archive gate does not refuse it and the call proceeds

### Requirement: Completion receipt

An authenticated completed `change-intake` run and a successful adoption SHALL write a host-authenticated durable receipt at `.dsh/workflows/receipts/<name>.json` binding the change name and the verified spec digest. The receipt SHALL be written atomically, carry an HMAC signature, and MUST NOT be removed by run-history pruning while the change remains active. A receipt MUST NOT be issued from an unsigned or modified run. It MUST NOT be treated as a whole-spec review record.

#### Scenario: Completed intake writes a receipt

- **WHEN** a `change-intake` run completes for `auth`
- **THEN** `.dsh/workflows/receipts/auth.json` records the name, verified spec digest, and a valid host signature

#### Scenario: Receipt is not review evidence

- **WHEN** only a completion receipt exists and the whole-spec `PASS` record is missing
- **THEN** the archive gate still refuses and names the missing review

### Requirement: Adoption of existing changes

The `/workflows adopt <name>` command and the model-facing `workflows` tool action `adopt` SHALL verify the existing `proposal.md`, `design.md`, `tasks.md`, at least one `specs/*/spec.md` — or, when the change's `.openspec.yaml` sets `skip_specs: true`, the three artifacts plus that marker — and the current whole-spec `PASS` record, ask the user to confirm through the host user-questions service, and write a host-authenticated `.dsh/workflows/receipts/<name>.json` without calling `openspec new change`. A non-affirmative answer, a timeout, or an unavailable question service MUST NOT write the receipt. The model MAY request adoption, but it MUST NOT supply the confirmation answer; the receipt is written only after the host asks the user and the user answers yes. The change and its verified digest MUST be re-verified after the answer, and a change that moved MUST NOT write the receipt.

#### Scenario: Existing change is adopted

- **WHEN** the user runs `/workflows adopt auth` for a change with all artifacts and a current whole-spec `PASS` record and answers yes
- **THEN** the host-authenticated adoption receipt is written and the change directory is not recreated

#### Scenario: Model requests adoption with a user confirmation

- **WHEN** the model calls the `workflows` tool `adopt` for an existing adoptable change and the user answers yes in the host question
- **THEN** the host-authenticated adoption receipt is written, the change directory is not recreated, and the archive gate accepts the later archive

#### Scenario: Missing artifact blocks adoption

- **WHEN** one required artifact is missing
- **THEN** no receipt is written and the missing artifact is named

#### Scenario: Rejected confirmation writes nothing

- **WHEN** the user answers no to the adoption confirmation
- **THEN** no receipt is written and the archive gate stays refused

#### Scenario: Change that moves during the question is refused

- **WHEN** the change artifacts or the whole-spec `PASS` digest change while the adoption question is open
- **THEN** no receipt is written and the refusal names the changed verification

#### Scenario: Model cannot adopt

- **WHEN** the model requests adoption and the question service is unavailable, the question times out, or the user does not answer yes
- **THEN** no receipt is written and the tool returns the named reason

#### Scenario: Spec-less change is adopted

- **WHEN** the change has proposal.md, design.md, tasks.md, `skip_specs: true`, no spec file, and a current whole-spec `PASS`, and the user answers yes
- **THEN** the host-authenticated adoption receipt is written without requiring a spec file

#### Scenario: Spec-less change without the marker is refused

- **WHEN** the change has no spec file and no `skip_specs: true` marker
- **THEN** no receipt is written and the refusal names the missing spec or marker

### Requirement: Model interface

The `workflows` tool SHALL expose `list`, `start`, `resume`, `status`, `evidence`, `cancel`, and `adopt`. `start` SHALL require `allowModelStart` and user confirmation for `risk: high`. `list` SHALL name a definition whose `allowModelStart` is false as user-started and MUST NOT report it as a refused or failed model start. `resume` SHALL continue an `interrupted`, `blocked`, or `failed` run in the current session and workspace at its pending step without starting a new run. `cancel` SHALL be allowed for a run of the current session or for a run whose owning agent is not executing a turn (absent or idle); while the owning agent is executing a turn the call SHALL be refused. `status` SHALL name a review step's liveness (`live`, `waiting on <runId>`, or `orphaned`). `evidence` SHALL be accepted only when the host verifies it. `adopt` SHALL request adoption of one existing change and MUST write a receipt only after the host asks the user and the user answers yes. The tool MUST NOT accept a raw script or definition, install one, or write a receipt for any other action.

#### Scenario: List definitions

- **WHEN** the model calls `list`
- **THEN** it receives the definitions it may start, their trigger modes, and whether a start is model-allowed or user-started

#### Scenario: Allowed start

- **WHEN** the model starts a definition with `allowModelStart: true`
- **THEN** one run starts and the tool returns its id

#### Scenario: Refused start

- **WHEN** the model starts a definition without `allowModelStart`
- **THEN** the start is refused with the next action

#### Scenario: Interrupted run resumes

- **WHEN** the model calls `resume` with an interrupted run id in its session
- **THEN** the run continues at its pending step and no new run starts

#### Scenario: Failed run resumes

- **WHEN** the model calls `resume` with a failed run id in its session
- **THEN** the failed step is reopened and the run continues at it

#### Scenario: Dead-session run is cancellable

- **WHEN** the model calls `cancel` for a run whose owning agent is absent or idle
- **THEN** the run is cancelled and its open step is recorded as cancelled

#### Scenario: Live foreign run is not cancellable

- **WHEN** the model calls `cancel` or `resume` for a run whose owning agent is executing a turn in another session
- **THEN** the call is refused and the run is left unchanged

#### Scenario: Status reports review liveness

- **WHEN** the model calls `status` for a run with a review step
- **THEN** the line names the review step's liveness as `live`, `waiting on <runId>`, or `orphaned`

#### Scenario: Raw script is refused

- **WHEN** the model submits a script instead of a definition id
- **THEN** the tool rejects the call

#### Scenario: Adoption asks the user

- **WHEN** the model calls `adopt` for an existing adoptable change
- **THEN** the host asks the user to confirm and no receipt is written before a yes answer

### Requirement: User interface

The plugin SHALL register `/workflows` (names the Workflows tab as the session entry point and the `Workflow design` card as the editor entry point), `/workflows run <id>`, `/workflows resume <runId>`, `/workflows install <path>`, and `/workflows adopt <name>`. `run`/`resume` SHALL activate an `own` pending step by steering the root agent; a `defer` step MUST NOT steer. The session view SHALL present two segments in this order: a `Workflows` overview and the session's `Runs`. The overview SHALL group the installed definitions by their trigger kind and SHALL show each trigger's bound workflows, the session's firing counts summed across the bound definitions' own evaluations, and each workflow's run counts; selecting a workflow SHALL open its page. The runs segment SHALL list every run of the session. The session view MUST NOT present the editor, the receipts, or an authoring control. The design page SHALL present the workflow rail, the editor canvas, the building blocks, the inspector, and a secondary `Diagnostics` disclosure that holds the trigger catalog and the receipts; it MUST NOT open on a read-only definition list and MUST NOT duplicate the workflow list as a table. A display-only action MUST NOT execute a workflow.

#### Scenario: Command names the tab

- **WHEN** the user runs `/workflows`
- **THEN** the response identifies the Workflows tab as the session entry and the `Workflow design` card as the editor entry, and no client view opens from the command

#### Scenario: Resume command continues a run

- **WHEN** the user runs `/workflows resume <runId>` for an interrupted run and the pending step is `own`
- **THEN** the run continues at its pending step and no new run starts

#### Scenario: Deferred step is not steered

- **WHEN** the user runs `/workflows resume <runId>` for an interrupted run whose pending step is deferred to the legacy checkpoint gate
- **THEN** the command does not steer, the step awaits the legacy record, and only the legacy checkpoint gate steers

#### Scenario: Install command is user-started

- **WHEN** the user runs `/workflows install <path>`
- **THEN** the definition installation starts only after the user confirms

#### Scenario: Adoption command is user-started

- **WHEN** the user runs `/workflows adopt auth`
- **THEN** the adoption verification starts for `auth` and no change directory is created

#### Scenario: Run detail is visible

- **WHEN** the user opens a run
- **THEN** its detail page shows the step state, evidence, and failure class, and a back control returns to the run list

#### Scenario: Display does not execute

- **WHEN** the user clicks a workflow row, a run row, a step, or an evaluation
- **THEN** no workflow starts and no tool is called

#### Scenario: Editor entry is the guide card

- **WHEN** the user opens the right sidebar's guide page
- **THEN** a `Workflow design` card is listed there, and picking it opens the design page on the workbench: the selected workflow, or the first installed workflow when none is selected, or a blank canvas with the rail when none is installed

#### Scenario: Diagnostics is secondary

- **WHEN** the design page opens
- **THEN** the trigger catalog and the receipts are not on the default surface and are reachable from the `Diagnostics` disclosure

#### Scenario: Overview groups workflows by trigger

- **WHEN** the session view opens on the `Workflows` segment
- **THEN** the installed definitions are grouped under their trigger kinds and each group lists the workflows bound to that trigger

#### Scenario: Overview counts firings and outcomes

- **WHEN** the bound workflows' definitions have evaluated several events and the workflows have recorded runs
- **THEN** the overview shows the group's firing count as the sum of its workflows' matched/total evaluation counts and, for each workflow, its completed/total runs with separate failed and running counts

#### Scenario: Workflow page opens from the overview

- **WHEN** the user selects a workflow row
- **THEN** its page shows the definition's description, a read-only node canvas of its ordered steps with the selected run overlay, the ordered steps as a table fallback, its trigger binding, its runs, and its evaluation history, and a back control returns to the overview

#### Scenario: Runs segment lists every run

- **WHEN** the user selects the `Runs` segment
- **THEN** every run of the session is listed newest first

### Requirement: System prompt context

The engine SHALL add at most one bounded line per active run of the requesting session to the system prompt, naming the definition and the current step, and SHALL add no section when no run is active. It MUST NOT present a run of another session as this session's obligation; an assembly scope without a session keeps the workspace-scoped list. The line MUST NOT include a full prompt or definition.

#### Scenario: Active run is named

- **WHEN** one run is active
- **THEN** the system prompt carries one line with the definition and current step

#### Scenario: No run adds no section

- **WHEN** no run is active
- **THEN** the system prompt is byte-identical without the workflow section

#### Scenario: Line is bounded

- **WHEN** many runs are active
- **THEN** the section is capped and no full prompt is included

#### Scenario: Another session's run is not listed

- **WHEN** the assembly scope names a session and another session has an active run in the same workspace
- **THEN** the section lists only the requesting session's runs

### Requirement: Legacy gate composition

While an installed legacy plugin owns a behavior, a step that covers it SHALL declare `legacy` with the plugin and signal, set `ownership: defer`, read the legacy record as evidence, and MUST NOT steer or dispatch its executor. Ownership MAY be per definition or per step: a `defer` definition declares its source once and defers every step; a deferred step leaves the other steps in its definition `own`. The engine gate SHALL apply only to `own` steps.

#### Scenario: Deferred workflow reads the legacy record

- **WHEN** the legacy checkpoint gate is installed and the retro workflow is deferred
- **THEN** the workflow reads the checkpoint record and does not add a second steer

#### Scenario: Step-level defer

- **WHEN** a definition is `own` but its `verify` step is `defer` to the legacy verification gate
- **THEN** the workflow reads that gate's record and the legacy gate is the only steer for the verification

#### Scenario: Shipped intake composes with the strict review rule

- **WHEN** the shipped `change-intake` loads with the installed strict `spec-review` rule
- **THEN** it loads with its `spec-review` step owned, the engine dispatches the native review executor for it, and no legacy gate steers that review

#### Scenario: No double steer

- **WHEN** a deferred workflow step and a legacy gate cover the same obligation
- **THEN** only the legacy gate refuses the close

### Requirement: Ownership retirement

A `defer` definition or step SHALL be refused at load when its declared legacy source is not installed, naming `retire-legacy-gates`. A step marked `own` SHALL be refused at load while its declared legacy source for the same behavior is installed. Ownership MAY move from `defer` to `own` only in `retire-legacy-gates`.

#### Scenario: Defer needs the installed source

- **WHEN** a deferred definition or step names a legacy source that the profile does not install
- **THEN** load fails and names `retire-legacy-gates`

#### Scenario: Own requires retirement

- **WHEN** a step declares a legacy source and `ownership: own` while that source is installed
- **THEN** the engine refuses to load it and names the retirement change

### Requirement: Retro applicability

The `retro` trigger SHALL apply the workflow row's `checkpointApplicability` (`minToolCalls` default 4,
`requireWrite` default true) before creating a run; the operator MUST mirror the goal-continuity row.
A turn below `minToolCalls`, ending in a **pending** `ask_user_question`, or, when `requireWrite` is
set, with no writes or workers SHALL record `not-applicable` and create no run. A turn that is
otherwise substantial and whose final ask returned an **answer** is applicable: the answer still
needs its amended checkpoint, and the run refuses the close until it exists. A below-threshold turn,
or a turn with neither a successful write nor a worker start when `requireWrite` is true, with a final
answer creates no run and leaves the supervisor's withholding in charge. A retro run that later
evaluates non-applicable SHALL be completed and pruned.

#### Scenario: Short turn creates no retro run

- **WHEN** a turn stops below the configured `minToolCalls`, even with a final answer
- **THEN** the evaluation records `not-applicable` and no retro run is created

#### Scenario: Question-ending turn creates no retro run

- **WHEN** a turn's last tool is `ask_user_question` and it returned `pending`
- **THEN** no retro run is created

#### Scenario: Final answered ask is applicable

- **WHEN** a substantial turn's final ask returned an answer and no amended checkpoint records it
- **THEN** the retro run is created and refuses the close until the amendment

#### Scenario: Read-only turn creates no retro run

- **WHEN** `requireWrite` is set and the turn has no writes or workers, even with a final answer
- **THEN** no retro run is created

#### Scenario: Writes optional read-only final answer is applicable

- **WHEN** `requireWrite` is false, the turn meets the threshold, and the final ask returned an answer without an amended checkpoint
- **THEN** the retro run is created and refuses the close until the amendment

#### Scenario: Mirrored config applies

- **WHEN** the workflow row sets `checkpointApplicability.minToolCalls` to a value different from goal-continuity's default
- **THEN** retro applicability uses the workflow row's value and the docs state that the goal-continuity row must mirror it

#### Scenario: Repeated non-applicable turns consume no capacity

- **WHEN** repeated short, read-only, or pending-question-ending turns stop
- **THEN** no blocked retro runs accumulate and no run-capacity slot is consumed

#### Scenario: Non-applicable run is terminal

- **WHEN** an existing retro run later evaluates as non-applicable
- **THEN** it is marked `completed` with reason `not-applicable` and is prunable

### Requirement: Change-intake ordering

The `change-intake` run SHALL write drafts under `.dsh/workflows/drafts/<name>/`, complete `create-change` only from its owned call and the created `.openspec.yaml`, and run `openspec validate <name> --strict` only in `spec`, after `create-change`. It MUST NOT create the change directory before `create-change` and MUST NOT create a change outside its own creation step.

#### Scenario: Intake order is enforced

- **WHEN** a `change-intake` run starts
- **THEN** requirements precedes architecture, architecture precedes interface, and interface precedes create-change

#### Scenario: Create-change does not validate

- **WHEN** `create-change` completes
- **THEN** it does not run strict validation; the spec step runs it after the four artifacts exist

#### Scenario: Strict validation fails the spec step

- **WHEN** `openspec validate auth --strict` exits non-zero in the `spec` step
- **THEN** the step stays open and the exit code is reported

#### Scenario: Drafts stay out of the change

- **WHEN** the intake run has not reached `create-change`
- **THEN** its drafts live under `.dsh/workflows/drafts/<name>/` and no `openspec/changes/<name>/` directory exists

### Requirement: Deferred spec-review

The contributed `spec-review` step SHALL be owned and SHALL start the whole-spec review through the
review executor only when no current whole-spec PASS or ERROR record exists for the change. A matching
PASS SHALL complete the step; a matching ERROR SHALL allow an intermediate close with the failure
visible, MUST NOT approve, and SHALL let the next close start a new review.

#### Scenario: Deferred spec-review does not dispatch

- **WHEN** the intake reaches the `spec-review` step and a current whole-spec PASS record already exists
- **THEN** the engine settles the step from that record and starts no review

#### Scenario: Legacy gate supplies the review

- **WHEN** the review executor writes a current whole-spec PASS record for the change
- **THEN** the step completes from that record without a second review run

### Requirement: Definition activation

A local definition or override SHALL be activated only when its content hash matches a valid host-authenticated approval record. A modification after approval SHALL change the hash and refuse the definition until re-approved. The model MUST NOT create or activate a definition; it MAY propose a draft that a user confirms, and a model write directly to the definitions directory MUST NOT be active.

#### Scenario: Model cannot activate a definition

- **WHEN** the model submits a new definition through the tool
- **THEN** it is stored only as a draft and no run can start until a user confirms it

#### Scenario: Unapproved local definition is refused

- **WHEN** a definition file appears in the definitions directory without a valid authenticated approval
- **THEN** it is not loaded and the load reports the unapproved definition

#### Scenario: Approved override loads

- **WHEN** a local definition's content hash and HMAC signature match its approval
- **THEN** it overrides the installed definition and can be listed

#### Scenario: Modification after approval is refused

- **WHEN** an approved definition file is modified
- **THEN** its hash no longer matches or its signature is invalid and the loader refuses it

### Requirement: Definition installation

The `/workflows install <path>` command SHALL validate the definition, ask the user to confirm, copy it atomically into `.dsh/workflows/definitions/<id>.json`, and record its content hash and host HMAC signature in `.dsh/workflows/approved.json`. The pre-execute gate SHALL refuse a model-originated write to the definitions directory, the approval store, or the receipts directory; only the host install and receipt paths may write them. The model MUST NOT invoke installation.

#### Scenario: User installs a draft

- **WHEN** the user runs `/workflows install .dsh/workflows/drafts/mine.json` and confirms
- **THEN** the definition is copied into the definitions directory, its hash and signature are recorded, and it can be listed

#### Scenario: Model cannot install

- **WHEN** the model tries to install a definition or write an approval
- **THEN** the definition stays a draft and no run starts

#### Scenario: Direct model write is refused

- **WHEN** the model calls a file-write tool for a definition, `.dsh/workflows/approved.json`, or `.dsh/workflows/receipts/auth.json`
- **THEN** the write is refused and no definition, approval, or receipt becomes authoritative

### Requirement: Security and trust

Tool steps SHALL use an allowlist, paths SHALL stay inside the workspace, prompts and outputs SHALL be bounded and redacted, and no definition SHALL carry a credential. Approvals, receipts, and authoritative run state SHALL be authenticated with a host key held outside `.dsh`; the model MUST NOT forge them. The write guard SHALL cover the definitions, approvals, receipts, and runs directories. Adoption SHALL remain user-authorized: the model MAY request it through the `workflows` tool, but a valid adoption receipt SHALL be written only after the host asks the user and the user answers yes; the model MUST NOT forge a receipt or supply the confirmation answer.

#### Scenario: Path escape is refused

- **WHEN** a step's evidence or draft path resolves outside the workspace
- **THEN** the step is refused and the run records the reason

#### Scenario: Secret is refused

- **WHEN** a definition contains a credential-shaped value
- **THEN** load fails with the field and no secret is stored

#### Scenario: Model cannot forge an adoption receipt

- **WHEN** the model requests adoption without a host-mediated user yes or writes a receipt file directly
- **THEN** no valid adoption receipt exists and the archive gate stays refused

### Requirement: Configuration and off switch

The engine SHALL be configured by `enabled`, `maxBlocks`, `maxRuns`, `definitionsDir`,
`runRetentionDays`, `allowIntent`, `checkpointApplicability` (`minToolCalls` default 4,
`requireWrite` default true), `reviewers`, `reviewQueue`, and `timeouts.review` (default 600000),
validated fail-loud. `checkpointApplicability` MUST mirror the installed goal-continuity checkpoint
settings; docs state this. `enabled: false` SHALL stop new runs and steers while keeping existing
run records readable. A configuration error MUST fail plugin load with the field.

#### Scenario: Defaults apply

- **WHEN** the row omits the workflow config
- **THEN** the engine is enabled with the documented defaults, an empty `reviewers` map, and the default review queue

#### Scenario: Applicability defaults and override

- **WHEN** the row omits `checkpointApplicability`
- **THEN** `minToolCalls` is 4 and `requireWrite` is true; an explicit value replaces the default and an out-of-range value fails load with the field

#### Scenario: Invalid configuration

- **WHEN** `maxBlocks` is zero, `runRetentionDays` is negative, `reviewQueue.concurrency` is outside 1 to 10, or a reviewer sets `model` for a provider without `agentOptions` support
- **THEN** plugin load fails with the field and accepted range or capability

#### Scenario: Disabled engine

- **WHEN** `enabled` is false
- **THEN** no new run or steer starts and existing run records remain readable

### Requirement: Failure semantics and observability

A run that cannot verify its evidence SHALL become `blocked` or `failed`, never `completed`; every step transition and evidence check SHALL be in the run record and the Workflows view. A run terminally classified `not-applicable` is completed before evidence and is not a pass. The engine MUST NOT add a second event log; it uses the run records and the observability journal.

#### Scenario: Unverified step blocks

- **WHEN** a required evidence check fails
- **THEN** the step becomes blocked or failed and the run is not completed

#### Scenario: Transition is visible

- **WHEN** a step changes state
- **THEN** the run record and the Workflows view show the time, state, and evidence

#### Scenario: No second log

- **WHEN** the engine records a run
- **THEN** it writes under `.dsh/workflows/` and does not duplicate the session event log

### Requirement: Run authentication

An authoritative run file SHALL carry a host HMAC signature over its persisted state. The loader SHALL refuse an unsigned or modified run and MUST NOT trust its status, steps, or completion for resume, gate admission, or receipt issuance. A fabricated completed run MUST NOT authorize creation or archive and MUST NOT issue a receipt.

#### Scenario: Fabricated completed run is refused

- **WHEN** a model writes a completed intake run without a valid host signature and the gate reloads
- **THEN** the run is refused and creation or archive remains blocked

#### Scenario: Modified completed step is refused

- **WHEN** a completed step in an authenticated run is edited after signing
- **THEN** the run is refused and is not used for resume, admission, or a receipt

#### Scenario: Authenticated run resumes

- **WHEN** a validly signed interrupted run resumes
- **THEN** it continues at its pending step

### Requirement: Visual canvas

The plugin SHALL provide a Design page in the right sidebar, opened from the guide card, as a workbench with a left rail, a center node canvas, and an inspector. The left rail SHALL list the installed workflows and the building blocks (trigger kinds and step executors). The page SHALL open on the canvas of the selected workflow or, when none is selected, the first installed workflow, and SHALL show a blank canvas with the rail and a start affordance when none is installed. In a panel narrower than the shipped narrow-width threshold the page SHALL open in list mode, and the canvas SHALL remain reachable there. The canvas SHALL support pan, zoom, selection, and keyboard focus, and MUST NOT be the only way to inspect or edit a definition. At a pane width of at least 980 px the inspector SHALL render beside the canvas; between the narrow threshold and that width the inspector SHALL open as an overlay drawer. A step block SHALL be addable by choosing it or by dropping it on the canvas, and a dropped step SHALL keep the drop position.

#### Scenario: Canvas renders a definition

- **WHEN** the user opens a definition in the design page's canvas mode
- **THEN** its trigger and steps render as connected nodes

#### Scenario: Workbench opens on the canvas

- **WHEN** the design page opens and an installed workflow is selected or none is selected
- **THEN** the selected workflow, or the first installed workflow when none is selected, renders as connected nodes and the left rail lists the installed workflows and the building blocks

#### Scenario: Empty workbench

- **WHEN** the design page opens and no workflow is selected or installed
- **THEN** a blank canvas with the left rail and a start affordance renders, and the page does not fall back to a read-only definition table

#### Scenario: Palette adds a step

- **WHEN** the user chooses a step type from the building blocks
- **THEN** a new unconnected node appears and can be connected

#### Scenario: Dropped block keeps its position

- **WHEN** the user drops a step block on the canvas
- **THEN** a new unconnected node appears at the drop position and can be connected

#### Scenario: Trigger block sets the trigger

- **WHEN** the user chooses a trigger kind from the building blocks
- **THEN** the workflow trigger changes and no step is added

#### Scenario: Workflow rail replaces the canvas

- **WHEN** the user chooses another workflow from the left rail
- **THEN** the canvas shows that definition's trigger and steps without leaving the design page

#### Scenario: Canvas is not the only surface

- **WHEN** the user cannot use the canvas
- **THEN** the same definition is editable through the list and property forms

#### Scenario: Narrow panel opens the list

- **WHEN** the design page opens in a panel narrower than the shipped narrow-width threshold
- **THEN** the list surface renders first, and the canvas remains one control away

#### Scenario: Inspector follows the selection

- **WHEN** the user selects a node in the canvas at a pane width of at least 980 px
- **THEN** the node's fields render in the inspector beside the canvas without the page scrolling

#### Scenario: Inspector becomes a drawer

- **WHEN** the user selects a node in a pane between the narrow threshold and 980 px
- **THEN** the inspector opens as an overlay drawer and closes without changing the selected workflow

### Requirement: Definition editing

The editor SHALL create, edit, duplicate, rename, delete, and version-bump local definitions, and SHALL save only after schema validation passes and only through the host's shared install/approve function. A successful save MUST persist both the definition and its matching host-signed approval record; a failed definition or approval write MUST leave both unchanged. An engine-shipped or plugin-contributed definition MUST be read-only; editing one SHALL create a local copy.

#### Scenario: Save a valid definition

- **WHEN** the user saves a valid local definition
- **THEN** the host writes it, persists the matching host-signed approval, and the version is current; the definition loads after a restart

#### Scenario: Approval failure leaves no save

- **WHEN** the definition write succeeds but the approval write fails
- **THEN** neither the definition nor the approval changes and the save reports failure

#### Scenario: Draft install is authorized

- **WHEN** the user installs a model draft through a create-only save
- **THEN** it uses the same install/approve function and loads after a restart; a colliding id leaves both files unchanged

#### Scenario: Invalid definition is refused

- **WHEN** the graph has a dangling edge, a duplicate id, or an invalid field
- **THEN** the save is refused with the node and field

#### Scenario: Shipped definition is copied

- **WHEN** the user edits a shipped definition
- **THEN** a local copy is created and the shipped asset is unchanged

#### Scenario: Contributed definition is copied

- **WHEN** the user edits a plugin-contributed definition
- **THEN** a local copy is created, the contributed asset is unchanged, and the local copy shadows it by id

### Requirement: Revision preconditions

Every definition and layout write SHALL send `expectedRevision`. A create-only save SHALL send `null`, the destination MUST NOT exist, the host SHALL create it atomically, and a collision SHALL return 409 without writing. An update or delete SHALL send the SHA-256 revision returned by the read that loaded the resource, and a mismatch SHALL return 409 with the current revision. Definition and layout revisions SHALL be independent.

#### Scenario: Create-only save

- **WHEN** the user creates a blank definition, installs a draft, or makes a copy
- **THEN** the save sends `expectedRevision: null`, writes atomically when the id is free, and returns 409 without writing when the destination exists

#### Scenario: Colliding copy id

- **WHEN** the user copies a definition to an id that already exists
- **THEN** the host returns 409, no file is written, and the editor offers the next free id

#### Scenario: Update uses the loaded revision

- **WHEN** the editor saves a definition or layout it loaded
- **THEN** it sends the revision returned by that read, and a mismatch returns 409 with the current revision

#### Scenario: Create returns the next revision

- **WHEN** a create-only save succeeds
- **THEN** the response carries the new revision and the next save sends that revision instead of `null`

#### Scenario: First layout save

- **WHEN** a definition has no layout yet
- **THEN** the layout save sends `expectedRevision: null` and does not require the definition revision

#### Scenario: Independent revisions

- **WHEN** the user saves a layout and then saves the definition
- **THEN** each write sends only its own resource's revision and neither save requires the other revision

### Requirement: Templates

The editor SHALL list the installed templates — the plugin-contributed definitions and any engine-shipped definition — and create a local definition from one, including the `change-intake`, `task-review`, and `retro` shapes while they are installed. A template MUST be copied, not mutated, and a contributed template MUST keep its source label.

#### Scenario: Template list

- **WHEN** the user opens the template picker
- **THEN** the installed templates are listed with their step counts and sources

#### Scenario: Template copy

- **WHEN** the user creates a definition from a template
- **THEN** a local copy is created and the template remains unchanged

#### Scenario: Contributed template is labeled

- **WHEN** the template picker lists `change-intake`
- **THEN** it names the OpenSpec plugin as the source

#### Scenario: Contributor removed

- **WHEN** a contributing plugin is disabled
- **THEN** its template is absent and an existing local copy remains listed

### Requirement: Layout sidecar

The editor SHALL persist node positions in `.dsh/workflows/layout/<id>.json`, separate from the definition. The engine MUST ignore layout, and a missing layout SHALL use a deterministic auto-layout.

#### Scenario: Layout survives reload

- **WHEN** the user moves a node and saves the layout
- **THEN** reopening the definition uses the saved positions

#### Scenario: Runtime ignores layout

- **WHEN** the engine loads a definition with a layout sidecar
- **THEN** the run behavior is byte-identical to the same definition without the sidecar

#### Scenario: Missing layout is auto-laid out

- **WHEN** a definition has no layout
- **THEN** the canvas renders a deterministic layout and does not write a file until the user saves

### Requirement: Run overlay

The editor SHALL select the latest run for the current definition by default and let the user choose an earlier run, overlaying each node with its recorded state, structured evidence, failure class, and violations. A run step missing from the definition SHALL be marked orphan and MUST NOT be drawn as a new node. The overlay MUST NOT change the run, start a step, or execute a tool.

#### Scenario: Latest run for the definition

- **WHEN** a run exists for the definition
- **THEN** the latest matching run is selected and each step shows its recorded state and structured evidence

#### Scenario: Failure class and violation

- **WHEN** a run records a blocked step or a violation
- **THEN** the node shows the failure class and the violation

#### Scenario: Another run is selected

- **WHEN** the user chooses an earlier run
- **THEN** the overlay shows that run and the latest run is unchanged; only that definition's runs are offered

#### Scenario: Orphan step

- **WHEN** the run has a step the definition no longer has
- **THEN** the step is marked orphan and no node is invented

#### Scenario: Overlay is read-only

- **WHEN** the user clicks a node in the overlay
- **THEN** the property panel opens and no tool, step, or run is started

### Requirement: Run provenance and history

Every workflow run SHALL record the definition id, name, and version captured at run creation, the trigger that started it, and the per-step overlay fields it observed: evidence, failure class, and violations. The run API SHALL expose those fields, the recorded trigger, and a terminal time when the run has one, SHALL filter runs by definition id, SHALL order runs newest first on request, and SHALL resolve one attributed run by id within the requesting session. The terminal time SHALL be the latest settlement time of the run's recorded steps; it MUST NOT be derived from a field that changes after completion, such as the record's last-update time, and it SHALL be absent when no step settled. The displayed run title SHALL be composed from the recorded definition name and the recorded subject when one exists (the change name, the checkpoint turn, and the task for a task review), and MUST NOT substitute a fixed suffix for them. A completed run SHALL remain readable with its recorded name and version after the definition is deleted.

#### Scenario: Per-definition latest run

- **WHEN** the editor requests the latest run for a definition
- **THEN** the API returns the newest run whose definition id matches and no other definition's run

#### Scenario: Definition changed after the run starts

- **WHEN** the definition is renamed or version-bumped while a run exists
- **THEN** the run keeps the name and version it recorded at creation

#### Scenario: Deleted definition remains readable

- **WHEN** a definition is deleted after a run completed
- **THEN** the run detail still shows its recorded name, version, step evidence, failure classes, and violations

#### Scenario: Engine run carries its trigger and end time

- **WHEN** a run created by a stored definition is projected
- **THEN** the run exposes the trigger kind that started it and, once terminal, the latest settlement time of its recorded steps as its terminal time

#### Scenario: A completed run keeps its terminal time

- **WHEN** a completed retro run later records a turn block or a violation
- **THEN** its reported terminal time and duration do not change

#### Scenario: A terminal run without a settled step omits its terminal time

- **WHEN** a terminal run has no recorded step settlement time
- **THEN** the projection omits the terminal time and the view shows no duration for it

#### Scenario: Title names the definition and subject

- **WHEN** a retro run records the definition `retro`/`Work checkpoint` and a checkpoint path for turn 6
- **THEN** its title is composed from the recorded definition name and the parsed subject `turn 6`, and no fixed `intake` suffix replaces either

#### Scenario: Run lookup is session-scoped

- **WHEN** one session looks up a run id that belongs to another session
- **THEN** the lookup returns no run and no record from the other session is exposed

### Requirement: Accessibility

The editor SHALL support keyboard-only creation and connection, visible focus, accessible names, and a list-based fallback for every canvas operation. A drag-only interaction MUST have a non-drag equivalent.

#### Scenario: Keyboard adds a step

- **WHEN** the user adds a step from the palette with the keyboard
- **THEN** the node appears and can be connected without a pointer

#### Scenario: Focus is visible

- **WHEN** the user tabs through the canvas and property panel
- **THEN** the focused node or control has a visible focus indicator

#### Scenario: List fallback edits

- **WHEN** the user uses the list view
- **THEN** every step field and edge is editable without the canvas

### Requirement: Fallback and inertness

When the canvas cannot render or its container is unavailable, the design page SHALL render the list and detail editor and keep definitions editable through forms. A canvas render failure MUST NOT break the session view, the design page, or the host. When the right-sidebar services are unavailable the plugin MUST register only the session view and MUST NOT attempt to register the design page.

#### Scenario: Canvas fails to render

- **WHEN** the canvas render throws or the container is unavailable
- **THEN** the list editor renders and the definition remains editable

#### Scenario: Host is unaffected

- **WHEN** the canvas fails to render
- **THEN** the host, runs, and gates keep working and no error reaches the agent loop

#### Scenario: No right sidebar

- **WHEN** the client host exposes no right-sidebar service
- **THEN** the session view still registers and no design page is attempted

### Requirement: Editor trust boundary

The editor MUST NOT execute definition code, MUST use JSONLogic for conditions, MUST keep definitions and layout workspace-local, and MUST NOT write an active definition from a model draft without a user confirmation. The host SHALL validate every write.

#### Scenario: No code execution

- **WHEN** a definition contains a condition
- **THEN** it is stored and evaluated as JSONLogic, never executed as code

#### Scenario: Model draft needs confirmation

- **WHEN** a model-written draft is opened in the editor
- **THEN** installing it requires an explicit user save and a create-only write, and the shipped template is not overwritten

#### Scenario: Path is refused

- **WHEN** a write targets a path outside `.dsh/workflows/` or another workspace
- **THEN** the host refuses it and keeps the existing file unchanged

### Requirement: Retirement parity

A legacy gate behavior SHALL move to a workflow `own` definition only after a release-bound parity
report passes. The report SHALL be a tracked asset at `assets/parity/retire-legacy-gates.json`, replay
legacy scenarios in shadow, and include the covered template hashes. The replay SHALL run from a retained
executable baseline in the workflows test package that imports no deleted plugin code; a baseline change
MUST regenerate the report before `--check` passes again. `pnpm workflows:parity --check` MUST fail on a
missing, stale, or mismatched report or a missing baseline evaluator; a fresh installation SHALL load the
shipped report and `own` definitions. The `integration-review` is now a required review, so the legacy
soft integration scenario SHALL NOT be replayed and its parity entry SHALL be removed from the report;
the removal is a declared, documented difference and MUST NOT count as a parity mismatch. The remaining
scenarios, the report, and the template hashes SHALL be regenerated together. After the delegation plugin
is removed, a failing parity report is remedied by fixing the report, the retained baseline, or the
definition; no legacy switch is available to re-enable.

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

#### Scenario: Edited baseline is stale

- **WHEN** a retained baseline decision changes without regenerating the tracked report
- **THEN** `--check` fails and names the stale report instead of certifying the edited baseline

### Requirement: Owned checkpoint gate

When `retro` is `own`, the workflow SHALL request `work_checkpoint` at a substantial turn close, SHALL
verify the lane plan, the bottleneck remedy, and the age rule, and SHALL refuse the close until the
evidence is present. For a `user_decision` bottleneck the workflow SHALL accept an `answered`
decision or an `assumed` decision that the checkpoint tool authenticated at write time against the
session's ask and declared default, with `reversible: true` and `defaultOnPending` enabled; a pending
ask without an outcome MUST NOT satisfy the remedy. The age rule SHALL escape only on an answer or an
authenticated assumption, never on a pending question. The `work_checkpoint` tool and record MUST
remain available, and the legacy checkpoint automation MUST be off.

#### Scenario: Checkpoint is requested

- **WHEN** a substantial turn stops with `retro` in `own` mode
- **THEN** the workflow steers the checkpoint request and the turn does not close without a fresh record

#### Scenario: Remedy is verified

- **WHEN** a checkpoint names a bottleneck remedy
- **THEN** the workflow verifies the remedy evidence before the close

#### Scenario: Assumed decision is verified

- **WHEN** a checkpoint carries an `assumed` decision the tool authenticated with its ask call and declared default
- **THEN** the workflow passes the remedy and does not request a second question

#### Scenario: Answered decision is verified

- **WHEN** a checkpoint carries an `answered` decision with the actual answer form
- **THEN** the workflow accepts it and the age rule sees the outcome

#### Scenario: Pending answer does not pass

- **WHEN** a checkpoint names `user_decision` and a pending ask has no recorded outcome
- **THEN** the workflow refuses the close and names the missing outcome

#### Scenario: Pending ask as the last tool withholds

- **WHEN** the timed ask is the final tool result and no outcome checkpoint exists
- **THEN** the supervisor writes the pending-decision withholding and the turn closes as a withheld close; the workflow verifier is not required to steer a second question

#### Scenario: Stale record does not authorize

- **WHEN** the record file is an older revision that a failed overwrite left behind, or the file changed after write-time validation
- **THEN** the verifier reads the latest host-observed checkpoint call and its digest and does not accept the obsolete decision

#### Scenario: Aged bottleneck

- **WHEN** the same bottleneck survives the configured age
- **THEN** the workflow refuses the close until the owner, the blocking lane, or the user decision changes

#### Scenario: Tool remains

- **WHEN** the checkpoint automation is off
- **THEN** the `work_checkpoint` tool still writes its record and the workflow reads it as evidence

#### Scenario: Final pending ask with a trusted assumption is not withheld

- **WHEN** the timed ask is the final tool result and the supervisor holds a trusted assumption
- **THEN** the supervisor writes no pending-decision withholding and no retro run is created for that
  turn

#### Scenario: Final pending ask without an assumption withholds

- **WHEN** the timed ask is the final tool result and no outcome or trusted host assumption exists
- **THEN** the supervisor writes the pending-decision withholding and the turn closes as a withheld close

#### Scenario: Goal-less adoption checkpoint passes

- **WHEN** a continue checkpoint is written before any goal exists to enable adoption
- **THEN** it carries no assumed decision and no epoch, and the close verifies it normally

#### Scenario: Stale goal epoch refuses the close

- **WHEN** the checkpoint's recorded goal epoch no longer matches after a material goal change
- **THEN** the assumed decision does not pass and the close requires an amended checkpoint

#### Scenario: Merged assumption is verified at the next close

- **WHEN** the next applicable checkpoint carries the host-merged `assumed` decision
- **THEN** the workflow accepts the persisted write-time digest and passes the remedy

#### Scenario: Independent work does not satisfy the remedy

- **WHEN** the checkpoint names `user_decision`, records independent work, and has no answer or
  authenticated assumption
- **THEN** the close is refused and ends with the visible UNCHECKED notice; no next goal round starts

### Requirement: Focused re-review context

After a prior `FINDINGS` record for the same task or section at a different digest, and only while that record covered the same set of checked tasks, the next review prompt SHALL carry the prior findings and a bounded diff between the previously reviewed tree and the current one. When the prior reviewed tree is unavailable, the prompt SHALL carry the findings alone and name the missing input. A section whose covered task set changed SHALL be a full review. Whole-spec reviews are unchanged.

#### Scenario: Previous findings and diff are rendered

- **WHEN** a task or section review has a prior `FINDINGS` record at a different digest
- **THEN** the next prompt names every prior finding by its stable per-record id and includes the diff between the prior reviewed tree and the current tree, bounded with the changed-path list

#### Scenario: Unavailable tree falls back to findings-only

- **WHEN** the prior record has no reviewed tree or its object is no longer in the repository
- **THEN** the prompt carries the prior findings, states that the diff is unavailable, and starts the review

#### Scenario: Expanded section coverage is a full review

- **WHEN** a section review re-runs after a prior `FINDINGS` record that covered a different set of tasks
- **THEN** the review is a full review, because a newly covered task may have existed before the prior reviewed tree

#### Scenario: Whole-spec review is unchanged

- **WHEN** a whole-spec review re-runs after a prior whole-spec `FINDINGS`
- **THEN** its prompt receives no focused sections

### Requirement: Complete prior-finding inventory

A focused re-review prompt SHALL name every prior finding by its stable per-record id, severity, title, evidence, and fix; the prior-finding inventory MUST NOT be count- or byte-truncated. Only the diff is bounded. If the complete inventory cannot be rendered within the prompt's hard safety limit, the attempt SHALL settle as an `ERROR` naming the cause and MUST write no `PASS`.

#### Scenario: Every prior finding is named

- **WHEN** the prior `FINDINGS` record has N findings
- **THEN** the prompt names all N ids with their severity, title, evidence, and fix

#### Scenario: Overflow fails loud

- **WHEN** the complete prior-finding inventory exceeds the prompt's hard safety limit
- **THEN** the attempt settles as an `ERROR` naming the cause and writes no `PASS`

### Requirement: Previous-finding confirmation

On a focused re-review, the verdict SHALL confirm every prior finding by its stable per-record id as `closed` or `open`. `PASS` SHALL require every prior id `closed` with zero new findings. An `open` prior id SHALL be repeated by exactly one finding that names that id; a `closed` id MUST NOT be named by a finding. A missing, duplicate, or unknown confirmation SHALL fail the review as invalid output and MUST write no `PASS`.

#### Scenario: PASS closes every prior finding

- **WHEN** the verdict confirms each prior id `closed` and reports no new P0/P1
- **THEN** the review writes a `PASS` and its committed approval

#### Scenario: Open prior finding stays actionable

- **WHEN** one prior id is `open`
- **THEN** the verdict is `FINDINGS` and exactly one finding names that id with its severity, evidence, and fix

#### Scenario: Missing confirmation is invalid

- **WHEN** the verdict omits one prior id or names an unknown or duplicate id
- **THEN** the review settles as an `ERROR` with invalid output and writes no `PASS`

#### Scenario: Closed finding is not reported again

- **WHEN** the verdict marks a prior id `closed` and a finding still names that id
- **THEN** the verdict is invalid output

### Requirement: Owned task-review gate

When `task-review` is `own`, the workflow SHALL start the review through the review executor only when
no matching `PASS` record exists for the run's unit; a matching `PASS` SHALL settle the review step from
that record without starting a review. The unit SHALL be the lane unit of `Lane review unit` or a
per-task unit. It SHALL accept a matching `PASS` as intermediate turn-close evidence and SHALL refuse
the close while the unit's latest record is `FINDINGS`, `ERROR`, or missing; a `FINDINGS` or `ERROR`
record MUST leave the unit due and the next close SHALL advance or start the round on the same unit
key only when the record does not match the unit's current reviewed inputs; a matching terminal
verdict stays due with its explicit retry. Digest-based suppression SHALL apply only to settled
verdicts: an exhausted transport attempt that delivered no verdict remains eligible for a fresh
round at the same digest when automatic starts are enabled. Before advancing any nonterminal task-review run it SHALL compare the run's checked task id with
`openspec/changes/<change>/tasks.md` and cancel the run as `superseded` when the id is absent, regardless
of which step is pending, and MUST NOT start a second run for the same unit while a live-session run for
that unit is open. A failed review start SHALL remain retryable across closes and MUST NOT become
terminal or release the close. The completion-coverage and work-progress checks SHALL still refuse a
final tick without a portable `PASS`, and the archive gate SHALL still require a `PASS` for every
checked task. The workflow SHALL start every due unit of a change in one pass, in parallel.

When `reviewAutostart` is false, every automatic start above is skipped: the due unit stays due,
the panel reports it without a run, and the close steer names the explicit `workflows` start.

A plan created after the watcher baseline SHALL count every checked task as newly checked, and
outstanding due units SHALL be restored from persisted involvement and the active changes before
the first panel read after a restart. A start SHALL be admitted by the executor the run activates
first, with the review guard applied when the workflow reaches its review step. A parked intake
refusal SHALL name the spec-review start, and an oversized section's per-task refusal SHALL carry
that task's settlement.
#### Scenario: Review is started

- **WHEN** a unit has no current `PASS`, the workflow is `own`, no live run covers it, and its latest terminal record does not match its current reviewed inputs
- **THEN** the workflow starts the review through the review executor and records the run

#### Scenario: Matching record settles the start step

- **WHEN** a unit already has a matching `PASS` record
- **THEN** the review step settles from that record without starting a review and the run advances to its coverage step

#### Scenario: Section unit covers approved tasks

- **WHEN** a section contains an approved checked task and one missing task
- **THEN** the one lane run covers every checked task in the section, preserves a matching per-task approval byte-identically, and publishes only the missing or nonmatching approvals

#### Scenario: Single missing task keeps the task unit

- **WHEN** a section has exactly one checked task without a current `PASS`
- **THEN** the previous per-task selection is retired and that section's lane unit is selected

#### Scenario: All due units start together

- **WHEN** two or more sections are due at one close and `reviewAutostart` is true
- **THEN** the workflow starts every due lane unit in that pass and no lane waits for another

#### Scenario: Removed task is superseded

- **WHEN** a task-review run's checked task id is no longer present in `tasks.md`
- **THEN** the run is cancelled as superseded before the next advance, regardless of which step is pending, and names the missing task

#### Scenario: Restored task starts a fresh run

- **WHEN** a superseded run's task text is restored and checked again
- **THEN** the cancelled run is not resumed and a fresh task-review run starts for the restored task

#### Scenario: Duplicate run is suppressed

- **WHEN** a task-review run for the same change and unit is open in a live session
- **THEN** no second run starts for that unit

#### Scenario: Created plan is new work

- **WHEN** a plan is created after the watcher baseline with an already checked section
- **THEN** its due row appears before any close, and the section start is offered

#### Scenario: Restart serves the outstanding row

- **WHEN** the host restarts while an integration review is due but not started, and the first panel read follows
- **THEN** the row and its explicit start are served from persisted involvement

#### Scenario: Automatic admission treats a shrunk section as an overlap

- **WHEN** a task is unchecked while a live review covers the larger checked set and `reviewAutostart` is true
- **THEN** the automatic start reports the overlap, creates no second run, keeps the current section due, and offers its start after the live run settles

#### Scenario: Evidence step starts with autostart disabled

- **WHEN** a definition collects evidence before its review step and `reviewAutostart` is false
- **THEN** the evidence step starts and no reviewer starts until an explicit review start

#### Scenario: Intake names its spec review

- **WHEN** an intake run parks at its owned spec-review step with no verdict and no live reviewer
- **THEN** its refusal names the spec-review start, and executing that command advances the intake after its `PASS`

#### Scenario: Oversized task keeps its verdict

- **WHEN** an oversized section is refused per task and one covered task already settled `FINDINGS` at the current inputs
- **THEN** that task's refusal names the verdict, digest, record, and fresh-round action

#### Scenario: Dispatch failure is bounded

- **WHEN** a review start fails with a transient class and `reviewAutostart` is true
- **THEN** the attempt retries with bounded backoff up to `maxAttempts` and the unit stays due

#### Scenario: Exhausted dispatch is terminal

- **WHEN** the transport retries for one attempt are exhausted and `reviewAutostart` is true
- **THEN** an `ERROR` is recorded and the run may fail, but the unit stays due and the next close starts a new round at the same digest because no verdict was delivered; the obligation never becomes terminal. A matching terminal invalid-output `ERROR` keeps the explicit retry instead

#### Scenario: Failed step resumes

- **WHEN** a failed task-review run is resumed
- **THEN** its review step reopens and a later advance starts the review again

#### Scenario: FINDINGS is refused

- **WHEN** the review returns `FINDINGS`
- **THEN** the workflow refuses the close, names the next review action, and leaves the unit due

#### Scenario: ERROR closes an intermediate turn but does not approve

- **WHEN** the review returns a retryable `ERROR` (its failure class is transient and no settled terminal record matches the unit's current reviewed inputs) and `reviewAutostart` is true
- **THEN** the unit stays unapproved, the next close starts another round, and the turn may close only as a waiting close once that round is live; when `reviewAutostart` is false, or the `ERROR` is terminal or matches a settled terminal record, the unit stays due with its explicit retry remedy

#### Scenario: PASS approves

- **WHEN** every checked task has a matching `PASS` record
- **THEN** the turn may close and the archive gate allows the archive

#### Scenario: Archive is gated

- **WHEN** a change has a checked task without a `PASS`
- **THEN** the archive gate refuses and names the run and the missing task

#### Scenario: Section with two missing tasks is one unit

- **WHEN** section 1 has two or more checked tasks without a matching `PASS` record
- **THEN** the workflow selects one lane unit for section 1 and starts no per-task review for its missing tasks

#### Scenario: Pending section run suppresses a duplicate

- **WHEN** a lane run for the change's section is running
- **THEN** the gate points at that run and starts no per-task or second lane run for its covered tasks

#### Scenario: Steer names the section

- **WHEN** the turn-close gate refuses for missing records in a section
- **THEN** the steer names the section key, the missing tasks, and the start action that covers them

#### Scenario: Review runtime remains

- **WHEN** no legacy task-review rule exists
- **THEN** the review executor, its queue, and its records still work

### Requirement: Owned completion coverage

When the session's tick completes the change's task list, the owned task-review gate SHALL require a portable PASS for every checked task in the change, including tasks this session did not attribute. A missing or `ERROR` record MUST keep completion and the archive blocked and the close unapproved, except that when every checked task still missing a portable `PASS` has a live review, the close SHALL be allowed as the silent waiting close with no steer and no `VIOLATION`, while completion and the archive remain blocked. Its refusal delivery SHALL obey the per-turn review delivery bound, after which the turn MAY end with completion still blocked. Only an intermediate turn that does not complete the list MAY close on `ERROR`.

#### Scenario: Final tick with an unapproved foreign task is refused

- **WHEN** the session's tick completes the task list, an earlier checked task from another session has no portable `PASS`, and that task's review is not live
- **THEN** the close stays unapproved and the steer names that task and its review call

#### Scenario: Final tick with an ERROR foreign task is refused

- **WHEN** the session's tick completes the task list and an earlier checked foreign task has only an `ERROR` record with no live review
- **THEN** the close stays unapproved because `ERROR` is not a portable `PASS`

#### Scenario: Final tick waits on a live review

- **WHEN** the session's tick completes the task list and every checked task still missing a portable `PASS` has a live review
- **THEN** the turn close is allowed as the silent waiting close with no steer and no `VIOLATION`, completion and the archive stay blocked, and the next round's `PASS` releases completion

#### Scenario: Completed list with PASS coverage closes

- **WHEN** the session's tick completes the task list and every checked task has a portable `PASS`
- **THEN** the turn close is allowed and the archive is ready

### Requirement: Owned verification

The `verify` definition SHALL reproduce the verification gate: after a code-writing turn,
it SHALL require a foreground zero-exit result for the configured commands after the last
write, and refuse the close until that result exists. The definition MUST NOT execute the
command; the agent runs it. In the migrated setup, the legacy `verification-gate` row MUST
be disabled and MUST NOT steer. A profile that configures an empty `commands` list SHALL keep
the definition inert: the step records `no-command` evidence and the turn close is allowed
without a verification steer.

#### Scenario: Check is required

- **WHEN** a turn wrote code and the verify definition is active
- **THEN** the close is refused until the configured command exits zero after the last write

#### Scenario: Command is not executed by the gate

- **WHEN** the definition names a command
- **THEN** the definition does not execute it; the agent runs it and the workflow reads the result

#### Scenario: Legacy row is silent

- **WHEN** the verification-gate row is disabled
- **THEN** it produces no steer and the workflow is the only gate

#### Scenario: No configured command keeps it inert

- **WHEN** a profile configures `verify.commands` as an empty list and a turn writes code
- **THEN** the step records `no-command` evidence, the close is allowed, and no verification
  steer is added

### Requirement: Profile settings parity

The `verify` definition's `commands` and `maxBlocks` SHALL be validated profile settings outside the parity-bound template hash. The report's settings matrix SHALL cover the accepted command shape and the positive-safe-integer cap range, including a case above 128, with parity cases for at least two command lists; any setting the contract accepts SHALL load with the shipped report. A change to the template still requires a new report.

#### Scenario: Two profiles load with different settings

- **WHEN** two profiles set different `verify.commands` and `maxBlocks` values
- **THEN** both load from the same shipped report, their settings are validated, and neither changes the template hash

#### Scenario: Legacy cap above 128 is preserved

- **WHEN** a profile sets `verify.maxBlocks` to 129
- **THEN** it loads, the settings matrix includes that case, and the turn-close gate uses 129 refusals

#### Scenario: Invalid setting is refused

- **WHEN** a profile sets an empty command, or a non-positive, fractional, or unsafe `maxBlocks`
- **THEN** plugin load fails with the field and the accepted positive-safe-integer shape

#### Scenario: Template change is refused

- **WHEN** the definition's trigger, steps, evidence shape, or gate ownership changes
- **THEN** the template hash no longer matches and the definition is refused until a new report is shipped

### Requirement: Retained gate retirement

This change SHALL retire the retained `spec-review`, work-progress, and lane gates with a workflow
replacement for every retained case, a passing release-bound parity entry, and the matching legacy
switch disabled in the same change. A future change that makes a legacy gate retained again MUST use
the same path: reproduce every case in a workflow, cover it in the parity report, and disable the
legacy switch in the same change.

#### Scenario: Later retirement is parity-gated

- **WHEN** a later change proposes to retire a retained gate
- **THEN** the workflow reproduces every retained case, the release-bound report covers it, and the legacy gate is disabled in the same change

### Requirement: Migration completion

The migration SHALL be complete: every retired gate has a passing parity entry, no retained legacy gate
remains, the `own` workflow is the only steer for that behavior, the legacy code and its tool and record
providers are deleted, and the setup defaults and docs name the workflow owner. Deleting the legacy code
is allowed only after the replacement has run in a live profile.

#### Scenario: Migration completes

- **WHEN** every retired parity entry passes and the replacement has run in a live profile
- **THEN** the setup defaults configure only the workflow engine, the docs name the workflow definitions, and no legacy gate or tool remains

#### Scenario: Replacement is proven

- **WHEN** the owner reads the Workflows view after a live run
- **THEN** the review, work-progress, lane, checkpoint, and verification obligations appear as workflow runs or engine gate cards with evidence

#### Scenario: Code is not deleted early

- **WHEN** the replacement has not completed a live profile run
- **THEN** the legacy code and tool providers remain available for rollback in the same change

### Requirement: Definition registry

The workflows plugin SHALL provide a host registry service that an installed plugin uses to contribute read-only definitions and shadow triggers. The engine SHALL validate every contribution with the closed definition and trigger schemas, refuse a duplicate definition or trigger id naming both sources, and expose the contributing plugin as the source. The engine MUST NOT discover contributions by reading plugin package files, scanning package directories, or accepting a profile path list.

#### Scenario: Valid contribution loads

- **WHEN** an installed plugin registers a valid definition and trigger while the registry service is available
- **THEN** the engine lists them, the definition can start, and the client shows the plugin as the source

#### Scenario: Duplicate id is refused

- **WHEN** two sources register the same definition id or trigger id
- **THEN** the later contribution is refused naming both sources and no duplicate is active

#### Scenario: Invalid contribution is refused

- **WHEN** a contribution has an unknown field, a duplicate step id, an invalid edge, or an invalid trigger filter
- **THEN** the contribution is refused with the definition or trigger and the field, and no part of it is registered

#### Scenario: No package scan

- **WHEN** the engine loads a workspace without a registry contribution
- **THEN** it does not discover a definition from a plugin package directory or a profile path list

### Requirement: Optional contribution

The contribution SHALL be optional on both sides. A feature plugin MUST remain functional and register nothing when the engine or registry service is absent; an engine without a contributor MUST load the remaining definitions and the generic trigger catalog unchanged. A contribution SHALL be removed when its plugin is disposed; its existing runs MUST remain readable.

#### Scenario: Plugin without the engine

- **WHEN** a feature plugin loads in a profile that does not install the workflows engine
- **THEN** it registers nothing and its own surfaces keep working without an error

#### Scenario: Engine without a contributor

- **WHEN** the engine loads a profile in which no installed plugin contributes definitions or triggers
- **THEN** the remaining definitions and the generic trigger catalog load unchanged

#### Scenario: Contribution is removed on dispose

- **WHEN** a contributing plugin is disposed
- **THEN** its definitions and triggers are no longer listed and the runs it recorded remain readable

### Requirement: Trigger captures

A deterministic trigger MAY declare one named `{name}` capture in a `match.command` template or in an `fs.change` `match.path` glob. The engine SHALL validate the placeholder, extract the captured value into the run context as `name`, and MUST NOT require a product-specific allowlist or path regex for trigger matching. A trigger without a capture SHALL behave as before.

#### Scenario: Command template captures the name

- **WHEN** a shell command matches a declared template such as `openspec new change {name}`
- **THEN** the run context carries the captured name and no engine command allowlist is consulted

#### Scenario: Path glob captures the name

- **WHEN** a file change matches a declared path such as `openspec/changes/{name}/**`
- **THEN** the run context carries the captured name and the engine does not use a product path regex

#### Scenario: Non-product template works

- **WHEN** a contributed definition declares `acme deploy {name}` as its command template
- **THEN** it matches and captures the name without an engine change

#### Scenario: Invalid capture is refused

- **WHEN** a template contains an empty, repeated, or unclosed capture
- **THEN** the definition fails validation with the definition and the field

### Requirement: Command normalization

Before a `match.command` template match the engine SHALL normalize the documented `rtk` and `pnpm exec` invocation prefixes, whitespace, and one symmetric quote pair around the captured name, and MUST reject a compound command. A normalized command that matches the template SHALL yield the unquoted, validated name; the gate behavior SHALL be unchanged for the supported invocation forms.

#### Scenario: Prefixed command captures the name

- **WHEN** the shell command is `rtk openspec new change auth` or `pnpm exec openspec new change auth` and the template is `openspec new change {name}`
- **THEN** the capture is `auth` and the intake gate applies as it does for the bare form

#### Scenario: Quoted name captures the name

- **WHEN** the matched command quotes the name such as `openspec new change "auth"`
- **THEN** the capture is the unquoted, validated `auth`

#### Scenario: Compound command does not match

- **WHEN** the command carries a shell control, substitution, or a second command
- **THEN** the template does not match and no run or gate decision is made for it

### Requirement: Gate declaration

The engine SHALL select a pre-execute gate from a definition's declared gate policy rather than from the definition id. A contributed or locally approved definition that declares the intake gate SHALL receive the intake gate, and the gate's running, resumable, and completed-run lookups SHALL use the selected definition id; a definition without the declaration MUST NOT receive it. The engine MUST NOT key a pre-execute gate on a definition id.

#### Scenario: Declared gate runs

- **WHEN** a contributed definition declares the intake gate and its trigger matches the create command
- **THEN** the intake gate runs with the captured name under the existing refusal and run rules

#### Scenario: No declaration means no gate

- **WHEN** a definition does not declare the intake gate
- **THEN** the intake gate does not run for it, even when its trigger matches the create command

#### Scenario: Gate survives an id change

- **WHEN** the definition is renamed or a local copy of it has another id
- **THEN** the declared intake gate still applies, and the running, resumable, and completed-run checks use the new id instead of a fixed id

#### Scenario: Repeated calls use the selected id

- **WHEN** a definition with another id has started an intake run and the create command is called again, resumed, or completed
- **THEN** the gate finds the run by the selected id and does not create a duplicate or redirect to adoption

### Requirement: Gate-preserving override

A local definition that shadows an installed definition MUST NOT remove or weaken a declared pre-execute gate. The engine SHALL refuse such an override with a reapproval remedy, and the installed definition SHALL remain the effective one. An override that preserves the gate SHALL load through the normal approval flow.

#### Scenario: Old intake override is refused

- **WHEN** a previously approved local override of the installed intake lacks the gate declaration and uses the retired `<name>` token
- **THEN** the engine refuses it with the reapproval remedy and the installed intake stays effective

#### Scenario: No silent bypass

- **WHEN** the refused override is present and the create command is called
- **THEN** the installed gate still refuses the command until a completed intake run exists

#### Scenario: Reapproved override loads

- **WHEN** the user saves a local copy from the installed template with the gate declaration and approves it
- **THEN** the override loads and the intake gate applies

#### Scenario: Non-shadowing local definition is unaffected

- **WHEN** a local definition does not shadow an installed gated definition
- **THEN** it loads without a gate declaration

### Requirement: Installed definitions

The engine SHALL ship the built-in process definitions: `task-review`, `spec-review`,
`integration-review`, `retro`, and `verify`. The three review definitions declare `own` and carry no
legacy source. `retro` and `verify` keep their surviving legacy source references (`goal-continuity`
`work_checkpoint` and `verification-gate`) and the per-signal ownership check that refuses them while
that source is enabled. `change-intake` SHALL be contributed by `@dsh-studio/plugin-openspec`. The
review definitions are the built-in process, not product-specific content: a new product-specific
definition MUST NOT be added without its own delta, and a contributed definition MUST run from the
generic schema and MUST NOT require a new id-specific engine behavior.

#### Scenario: Engine-shipped exceptions

- **WHEN** a fresh installation loads the engine definitions
- **THEN** `task-review`, `spec-review`, `integration-review`, `retro`, and `verify` load with their `own` ownership, and `retro` and `verify` keep their surviving legacy source references

#### Scenario: Contributed intake loads

- **WHEN** the OpenSpec plugin registers `change-intake` while the engine is available
- **THEN** it loads with the requirements, architecture, interface, create-change, spec, spec-review, and approval steps, and the spec-review step is owned by the review executor

#### Scenario: No new engine content

- **WHEN** a plugin contributes a definition
- **THEN** the engine lists and runs it without an engine release that names or hard-codes that definition id

### Requirement: User-clicked archive authorization

The workflows plugin SHALL provide `workflowsArchiveGate.authorizeAndCheck(workspace, change)`. It SHALL ensure the host key, verify the change artifacts — the three artifacts plus the `skip_specs` marker for a spec-less change — and the current whole-spec `PASS`, and write the host-signed adoption receipt. The click is the final authorization: it MUST NOT apply the agent path's run/approval/marker checks, run the archive, or accept a text claim; the agent path keeps the full gate.

#### Scenario: Verified click is authorized

- **WHEN** the click service runs for a change with all four artifacts and a current whole-spec `PASS` record
- **THEN** the host-signed adoption receipt is written and the service returns `ok`

#### Scenario: Spec-less click is authorized

- **WHEN** the click service runs for a change with proposal.md, design.md, tasks.md, `skip_specs: true`, and a current whole-spec `PASS` record
- **THEN** the host-signed adoption receipt is written and the service returns `ok`

#### Scenario: Missing PASS record is refused

- **WHEN** the current whole-spec `PASS` record is missing or stale
- **THEN** no archive is authorized, the service returns the missing or stale reason, and the change stays active

#### Scenario: Open run step does not block the click

- **WHEN** a related run has an open required step but the artifacts and whole-spec `PASS` are current
- **THEN** the click is authorized and the receipt is written

#### Scenario: Missing portable approvals do not block the click

- **WHEN** a checked task has no portable task-review PASS, whether the shipped rule is `own` or `defer`
- **THEN** the click is authorized and the receipt is written

#### Scenario: Malformed legacy marker does not block the click

- **WHEN** `openspec/review-approval.json` exists but cannot be read as a valid marker
- **THEN** the click is authorized; the marker only affects the agent command path

#### Scenario: Engine absent means no engine checks

- **WHEN** a profile does not install the workflows engine
- **THEN** no archive gate service exists, and the OpenSpec plugin's own complete-task check still applies

### Requirement: Review executor

A step MAY use the `review` executor with a `target`, an `instruction`, a `scope` (`whole` or
`task`), and an optional `phase`. The engine SHALL resolve the target from `reviewers`, run the
reviewer with the configured model and effort, render the unit key and the prepared digest into the
prompt, accept exactly one fenced JSON verdict that echoes the prepared digest, write the record, and
settle the step from a matching record. A task or section review SHALL read a frozen snapshot; a
whole-scope review SHALL read a frozen snapshot of its inputs. A malformed verdict, a digest mismatch,
a target failure, or a timeout SHALL write an `ERROR` record and publish no `PASS`. A reviewed-input
change SHALL discard a verdict only on the live fallback.

#### Scenario: Task review reads a frozen snapshot

- **WHEN** a task-scope review starts
- **THEN** it reads a frozen worktree snapshot taken at the start, so a later write neither enters nor invalidates its evidence

#### Scenario: Whole-scope review reads a frozen snapshot

- **WHEN** a whole-scope review starts
- **THEN** it reads a frozen snapshot of its worktree and change-artifact inputs, and a later write makes its record stale instead of discarding the verdict

#### Scenario: Task review settles from its record

- **WHEN** a task-scope review returns PASS for the prepared snapshot digest
- **THEN** the local record and the committed approval are written and the step is marked done with the record path

#### Scenario: Malformed verdict writes an error

- **WHEN** the reviewer returns prose, two fenced blocks, an invalid severity, or a digest that does not match
- **THEN** an `ERROR` record is written, no `PASS` exists, and the run names the failure and the next action

#### Scenario: Changed whole-scope inputs discard the verdict

- **WHEN** the snapshot is unavailable and a git-visible reviewed input changes while a whole-scope live-fallback review runs
- **THEN** the verdict is discarded, no `PASS` is published, and the error names the changed paths

#### Scenario: Disabled queue fails loud

- **WHEN** the row sets `reviewQueue.enabled` to false
- **THEN** the review step publishes one `config` `ERROR` explaining that reviews run only through the queue, starts no reviewer, and discards any prepared snapshot

### Requirement: Review condition

A trigger MAY declare a `condition`: a bounded JSONLogic predicate over the event, the change's
checked and unchecked tasks and lanes, the current whole-spec and task records with their digests,
the current spec and worktree digests, and the session's involvement. The engine SHALL evaluate it at
every turn close and MUST refuse a predicate that is not JSONLogic or names an unknown context field.
A false condition SHALL produce no run and no steer.

#### Scenario: Condition gates the run

- **WHEN** the trigger fires and its condition is false
- **THEN** no run starts and no steer is emitted

#### Scenario: Condition sees the records and digests

- **WHEN** a condition references `records.spec.pass` and `digests.spec`
- **THEN** it evaluates against the current whole-spec record and the current change artifact digest

#### Scenario: Involvement sources are bounded

- **WHEN** a condition reads `session.involved`
- **THEN** it is true for the session's own write/edit, change creation, persisted involvement, or a supported shell write (Set-Content, Add-Content, Out-File, New-Item, Copy-Item, Move-Item, Rename-Item, Remove-Item, cp, mv, rm, touch, tee, redirection, or pipeline; copy/move use their destination and rename its source path); a shell form outside that set does not establish involvement in Release A

#### Scenario: Invalid condition fails load

- **WHEN** a definition's `condition` is not JSONLogic or names an unknown context field
- **THEN** the definition is refused at load with the definition and field

#### Scenario: Prose does not gate condition evaluation

- **WHEN** a change's `tasks.md` contains a URL, a custom-scheme address, an inline-code slash, or an absolute path in task or lane-title prose
- **THEN** the context builds with that text unchanged, the condition evaluates normally, and no definition is suppressed

#### Scenario: Path inputs keep the guard

- **WHEN** `event.path`, `event.command`, or a lane's owned paths carry an absolute drive or POSIX path, a UNC path, or a traversal
- **THEN** the context build fails instead of passing that value into a predicate

#### Scenario: URLs are not filesystem paths

- **WHEN** a guarded value contains a non-`file:` URL, including query parameters such as `https://example.invalid/?a=1&next=/archive`, in a literal path field or as a quoted shell argument
- **THEN** it is not rejected as a filesystem path, while a `file:` URL, an ordinary absolute path, and an unquoted URL followed by a shell redirection into an absolute path (`https://example.invalid>/etc/private/token.txt`) still are

#### Scenario: A context build failure records an error

- **WHEN** the condition context cannot be built for an event
- **THEN** every condition-bearing definition records `error` with a bounded detail instead of `false`, the health record names the cause, and unconditional definitions still evaluate for that event

### Requirement: Reviewer configuration

The row SHALL accept `reviewers` as a map of reviewer ids to `provider`, optional `model`, optional
`reasoningEffort`, and optional provider-supported `agentOptions`. A review step SHALL name a
reviewer id and never a provider. A target whose provider is missing MUST be reported by the status
surface and by the run with the target id and provider name, and MUST NOT fail plugin load. Options
MUST be forwarded only to a provider that declares `agentOptions` support.

#### Scenario: Reviewer selection

- **WHEN** a review step names `reviewers.codex`
- **THEN** the engine starts the provider with the configured model and effort and records the reviewer id

#### Scenario: Missing provider is reported

- **WHEN** a configured reviewer names a provider that is not registered
- **THEN** the run fails with the target id, the provider name, and the next action, and composition still succeeds

#### Scenario: Unsupported option is refused

- **WHEN** a reviewer sets `model` and the provider does not declare `agentOptions` support
- **THEN** the run is refused before starting with the target, the provider, and the unsupported capability

### Requirement: Review record store

Review records SHALL live under `.dsh/workflows/records/<definition>/<change>/` as `<phase>.json` for
whole scope and `tasks/<taskId>.json` for task scope. A task-scope `PASS` SHALL also write
`openspec/changes/<change>/reviews/<taskId>.json` atomically and before the local record; a failed
write SHALL publish an `ERROR` and no `PASS`. The committed approval MUST keep its unchanged field
set and stay portable: no session id, run id, machine path, or error text.

#### Scenario: Local and committed records are written

- **WHEN** a task review returns PASS
- **THEN** the committed approval is written first and the local record second, and both carry the same digest and verdict

#### Scenario: Failed approval publication publishes nothing

- **WHEN** the committed approval cannot be written
- **THEN** the local record becomes `ERROR`, no `PASS` exists, and the run names the failed path

#### Scenario: Committed approval is portable

- **WHEN** a fresh clone runs the approval audit for a change with committed approvals and no `.dsh` state
- **THEN** every approval is readable and the audit result is unchanged

### Requirement: Owned work-progress gate

The work-progress gate SHALL be owned by the engine: a code-changing turn SHALL be refused unless it has a newly checked and reviewed task or a `note` action whose worktree digest matches the current worktree. A stale note MUST NOT authorize the close and MUST NOT count as a `PASS`. The note SHALL be written by the `note` action to `.dsh/workflows/notes/<change>.json` and SHALL be readable by any session. The `note` action MUST require the change and the task id and MUST record a bounded reason and a timestamp; it SHALL accept only `in-progress` or `blocked` and MUST reject an unknown task. A checked task SHALL be accepted: a fully checked plan whose remaining work is review has no unchecked task to name, and its matching worktree-digest note is the only available progress evidence; a checked task's note never claims a tick and the task still needs its task-review `PASS` to complete. The refusal SHALL offer only a remedy the plan state allows: it MUST NOT ask for a tick when no unchecked task exists, and its `note` remedy SHALL name the checked task by its 16-character id. The refusal SHALL report the observed state: a missing note MUST be reported as a missing note, the worktree digest SHALL be printed only for a note it is compared with, and an unreadable digest SHALL be named as unreadable. The refusal SHALL be steered under the turn-close delivery bound.

#### Scenario: Progress note fields and validation

- **WHEN** a `note` call names a task with status `in-progress` and a reason, whether that task is checked or unchecked
- **THEN** the note records the change, task id, status, reason, timestamp, and current digest
- **AND WHEN** the same call names an unknown task
- **THEN** the note is refused and nothing is written

#### Scenario: Checked task note satisfies an all-checked plan

- **WHEN** a code-changing turn occurs after every task is checked and a note names a checked task with a worktree digest matching the current worktree
- **THEN** the progress gate allows the close, and the ticked task still requires its own task-review `PASS`

#### Scenario: Unchecked task still needs a note

- **WHEN** a code-changing turn leaves its task unchecked and has no matching note
- **THEN** the gate steers to a note or a reviewed tick and the turn does not close for that gate

#### Scenario: Current note allows the close

- **WHEN** a code-changing turn carries a note whose worktree digest matches the current worktree
- **THEN** the gate allows the close and a stale note keeps refusing it

#### Scenario: Stale note is rejected

- **WHEN** the worktree digest changes after the note
- **THEN** the gate refuses the close and requires a fresh note or a reviewed tick

#### Scenario: An all-checked plan is steered to a note

- **WHEN** a code-changing turn has no unchecked task and no matching note
- **THEN** the refusal offers only the `note` remedy, names a checked task by its 16-character id, and does not ask for a tick

#### Scenario: A missing note is reported as missing

- **WHEN** no progress note exists for the change at the close
- **THEN** the refusal names the missing note and MUST NOT report the worktree digest as unavailable

#### Scenario: An unreadable digest is named

- **WHEN** a note exists and git cannot produce the current worktree digest
- **THEN** the refusal names the unreadable digest as the cause and offers the retry after the git state is fixed

### Requirement: Owned lane-assignment gate

The engine SHALL own the plan-level lane-assignment gate: a plan with at least one non-serial lane and
an unassigned lane with owned paths and an unchecked task SHALL require, per reported lane, a tagged
worker start naming the lane with its one plan tag, or a serial tail. The gate MUST NOT print a
`blockedBy` remedy it cannot observe; the checkpoint gate owns ordered overlap. The gate SHALL select at
most one current lead lane: a running lead-owned checkpoint lane with the same scope wins over the
turn's ticks, otherwise the most recent tick in the turn selects the one current lane; a progress note
naming the lane counts while its matching checkpoint lane is lead-owned. A ticked lane that is not
selected is still current work and requires its own tagged worker. It SHALL suppress a heading matched to a
running checkpoint lane with an unmet dependency or an explicit `blocked` state. A `serial` tail is
excluded only under the tail rule. The gate SHALL fail open on an unreadable `tasks.md`, a plan without level-2 headings, and a
lane without owned paths.

#### Scenario: Gate fires on an implementation turn

- **WHEN** a turn ticks a task or changes implementation files and leaves an unassigned non-serial lane with owned paths
- **THEN** the gate reports that lane with its owned paths and the exact worker or serial-tail call

#### Scenario: Lane is reported

- **WHEN** the turn ticks the last task of lane A and lane B is the only remaining unchecked lane
- **THEN** the gate reports lane B with its owned paths and the exact worker or serial-tail call

#### Scenario: Conflicting tick keeps the running lead lane current

- **WHEN** the turn ticks a task in lane B while lane A runs as the lead-owned checkpoint lane
- **THEN** lane A is the one current lane and lane B is still reported with its exact worker or serial-tail call

#### Scenario: Tagged worker assigns the lane

- **WHEN** a successful start carries exactly one `lane-tag: <change>#<n>` for that lane in its name or description, the worker is live, and the fingerprint matches
- **THEN** that lane is assigned for this session and is not reported again

#### Scenario: Owner rule is checkpoint-only

- **WHEN** the plan-level gate reads a lane heading with no owner field
- **THEN** it makes no ownership refusal and the checkpoint gate enforces the one-lead limit

#### Scenario: A lead lane before its first tick is current

- **WHEN** the lead edits its one lane and a running checkpoint lane with the same scope is lead-owned, but no task is ticked
- **THEN** the plan gate does not force a worker for that lane, while a second independent lane still requires one

#### Scenario: A worker-owned note does not make it current

- **WHEN** a progress note names a worker-owned lane while the lead lane is current
- **THEN** the worker-owned lane still requires its tagged worker

#### Scenario: A blocked checkpoint lane is not dispatched

- **WHEN** the current checkpoint lane matching a heading has an unmet `blockedBy`
- **THEN** the plan gate suppresses the worker call until the blocking lane completes

#### Scenario: One worker does not assign a sibling lane

- **WHEN** a tagged worker assigns lane A and lane B remains unassigned
- **THEN** the gate reports lane B with its own tagged worker call

#### Scenario: Serial note assigns the lane

- **WHEN** a `note` action with a serial reason names a `resource:` entry shared with another currently runnable lane
- **THEN** that lane is serial for this session and leaves the other resource-independent lanes gated

#### Scenario: Plain serial note does not assign

- **WHEN** a `note` action names a serial reason without a shared `resource:` entry
- **THEN** the gate does not treat the lane as serial

#### Scenario: Path overlap offers only an observable remedy

- **WHEN** two plan headings overlap in owned paths, including a recursive `src/**` scope covering `src/file.ts`
- **THEN** the gate asks to merge them into one heading; the checkpoint gate is the only place that offers `blockedBy`, a shared `resource:` does not resolve overlapping writes, and `src/**` vs `src2/file.ts` is disjoint

#### Scenario: Code lane checkout is named

- **WHEN** the gate reports a runnable `mode: write` lane
- **THEN** the call it prints carries a `cwd` that resolves to a distinct worktree root outside the lead's tree

### Requirement: Review contract surface

The Workflows surface SHALL render a review step's contract and each engine-owned gate as separate
card kinds. A review step's inspector SHALL show the instruction id and prompt summary, the scope and
phase, the digest scope, the verdict schema, the reuse policy, and the record path. An engine-owned
gate SHALL render as a read-only contract card with its trigger condition, evidence, record path, and
steer payload, and MUST NOT render as an editable definition node or in the definition rail.

#### Scenario: Review contract is visible

- **WHEN** the owner opens a review step
- **THEN** the inspector shows the prompt, the digest scope, the verdict schema, the reuse policy, and the record path

#### Scenario: Engine gate is a card, not a definition

- **WHEN** the owner opens the Workflows overview
- **THEN** each engine-owned gate appears as a read-only contract card and no gate appears in the definition rail

### Requirement: Review verdict contract

A review SHALL compute the scope digest, run the resolved reviewer with the bundled instruction and the
change, task, and digest context, accept one fenced JSON verdict echoing the digest, and write an atomic
record with the definition, scope, task id when task-scoped, digest, verdict, findings, reviewer
identity, time, and reviewing session. `PASS` MUST require zero P0/P1 findings; a matching
`PASS`/`FINDINGS`/`ERROR` record at the round's recorded digest MUST be reused instead of starting a
reviewer, and a stale whole-scope record MUST be ignored. Only an `ERROR` whose attempt produced
unusable output is terminal; a start, transport, or discarded-input failure carries no verdict and is
retried.

#### Scenario: Passing review

- **WHEN** the reviewer returns zero P0/P1 findings with the matching digest in the reviewing session
- **THEN** the engine writes a `PASS` record carrying the reviewing session and settles the step from it

#### Scenario: Findings

- **WHEN** the reviewer returns at least one P0 or P1 finding
- **THEN** the engine writes a `FINDINGS` record and reports every blocking finding with evidence and fix

#### Scenario: Malformed verdict

- **WHEN** the reviewer returns no single matching verdict, an invalid severity, or prose only
- **THEN** an `ERROR` record is written, no `PASS` exists, and the run names the failure and the next action

#### Scenario: Matching verdict is reused

- **WHEN** the unit's record already holds a `PASS`, `FINDINGS`, or terminal `ERROR` at the current digest
- **THEN** that verdict is reused and no second reviewer starts for the same snapshot

### Requirement: Task-scoped review

A task-scoped review SHALL be driven by a checked task, key the record by a stable hash of the
normalized task text, and review an immutable snapshot taken when the run starts, including the frozen
change artifacts. The record MUST remain a historical task snapshot: a write after the run starts and
later tasks MUST NOT invalidate it, and the optional integration review MUST use the current
whole-worktree digest. Fallback to the live worktree MUST keep the mutation guard.

#### Scenario: Checked task reviewed

- **WHEN** a checked task has no matching task-review record
- **THEN** the engine requires a task-scoped review of a snapshot of the task's completion and writes its PASS/ERROR/FINDINGS record

#### Scenario: Later task does not invalidate

- **WHEN** a later task changes the worktree after an earlier task pass
- **THEN** the earlier task record remains historical and the optional integration review covers the current whole worktree

#### Scenario: Write during a task review

- **WHEN** a reviewed file is edited while a task review runs
- **THEN** the run is not discarded, because it reviews a frozen snapshot taken at its start

### Requirement: Explicit task review selection

A task-scoped review call SHALL accept an explicit task id; when present, the engine MUST review that
checked task after validating that it is checked and matches the review definition, instead of
selecting the next checked task. Parallel runs for different tasks MUST NOT collapse onto one task.
When the task id is absent, next-checked-task selection applies. A gate-suggested review MUST name the
explicit task id of the session's checked task.

#### Scenario: Explicit task

- **WHEN** a review names a checked task for task-review
- **THEN** that task is reviewed even when another task is next

#### Scenario: Parallel task reviews

- **WHEN** two task-review runs name different checked tasks at the same time
- **THEN** both tasks are reviewed independently

#### Scenario: Unknown or unchecked task

- **WHEN** the named task is missing or unchecked
- **THEN** the call is rejected before a reviewer starts and names the allowed checked tasks

### Requirement: Asynchronous review runs

A review SHALL validate its definition, reviewer, and change (and an explicit unit when supplied),
admit the run through the review queue, and return a run id before the reviewer completes. The run MUST
start when the queue admits it, MUST continue in the background, MUST write the digest-bound
`PASS`/`FINDINGS`/`ERROR` record when it finishes, and MUST stay visible in the status surface.
Multiple runs MUST proceed concurrently without an engine concurrency cap.

#### Scenario: Review starts and returns

- **WHEN** a review is requested
- **THEN** the call returns a run id and record path after admission, and the turn can continue

#### Scenario: Concurrent reviews

- **WHEN** several reviews start for different units or changes
- **THEN** the runs proceed concurrently and each writes its own record

#### Scenario: Failed run

- **WHEN** a background review run fails after its retries
- **THEN** an `ERROR` record with the failure class is written and the status reports it

### Requirement: Pending review handling

A duplicate review request MUST be identified by the definition, change, task or phase, prepared
digest, and resolved reviewer. A second request with the same identity while pending MUST return the
existing run handle and MUST NOT start a duplicate; a changed digest or reviewer MUST be a distinct
run.

#### Scenario: Duplicate pending request

- **WHEN** a review is already pending for the same identity and is requested again
- **THEN** the existing run handle is returned and no second reviewer starts

#### Scenario: Changed digest is distinct

- **WHEN** a review request has the same definition and task but a different prepared digest
- **THEN** a new run is created and the old handle is not joined

#### Scenario: Late completion

- **WHEN** a run completes after the authoritative record was written
- **THEN** its result is reported as discarded and does not replace the record

### Requirement: Shared review conversation key

Distinct rules reviewing the same change or task SHALL share one conversation key and execute
serially: a second definition MUST wait for the first even when queue capacity remains. Distinct
definitions MUST queue as separate runs and write their own records, and a late completion MUST NOT
replace the authoritative record.

#### Scenario: Shared conversation key serializes

- **WHEN** two rules review the same task with queue capacity remaining
- **THEN** the second waits for the first and both keep their own records

#### Scenario: Changed digest is distinct

- **WHEN** a review request has the same definition and task but a different prepared digest
- **THEN** a new run is created and the old handle is not joined

#### Scenario: Late completion

- **WHEN** a run completes after the authoritative record was written
- **THEN** its result is reported as discarded and does not replace the record

### Requirement: Review queue admission

Every review run SHALL be admitted immediately; the engine MUST NOT enforce a concurrency limit, a
waiting-list cap, or an admission timeout. Identity is the definition, change, unit, prepared digest,
and reviewer: a repeat of a live identity SHALL return the existing run, and a changed digest or
reviewer SHALL be a distinct run. A failed start SHALL retry with bounded backoff and jitter up to
`maxAttempts`; no reviewer SHALL start twice for one identity.

#### Scenario: Capacity is available

- **WHEN** a review is admitted while the provider can start another reviewer
- **THEN** the reviewer starts immediately and the run reports `running`

#### Scenario: Capacity is exhausted

- **WHEN** a review is admitted while many other reviews run
- **THEN** the reviewer still starts immediately, with no waiting position, and the provider's own child limit is the only bound

#### Scenario: Admission timeout

- **WHEN** a review request is admitted
- **THEN** no admission timeout exists and no run waits for a slot; the retired `waitTimeoutMs` value has no effect

#### Scenario: Duplicate pending request

- **WHEN** a review is already pending for the same identity and is requested again
- **THEN** the existing run handle is returned and no second reviewer starts

#### Scenario: Changed digest is distinct

- **WHEN** a review request has the same definition and unit but a different prepared digest
- **THEN** a new run is created and the old handle is not joined

#### Scenario: Failed start retries

- **WHEN** a start fails with a transient class
- **THEN** the run retries with backoff, records the attempt and class, and starts no second reviewer for the identity

### Requirement: Review queue identity and dedupe

An admitted review SHALL be identified by definition, change, task id or phase, digest, provider, and
model. A same-identity request MUST join the existing run; a different digest or definition MUST be a
distinct run. Re-preparation SHALL replace the identity atomically: a free identity keeps the queue
position, an occupied one settles the re-preparing run as `discarded` without a reviewer, and a
discarded key head SHALL promote its next follower.

#### Scenario: Duplicate identity joins

- **WHEN** a second review request has the same identity as a queued or running run
- **THEN** the existing run handle is returned and no duplicate reviewer starts

#### Scenario: Re-preparation collides

- **WHEN** a queued run re-prepares to an identity that already exists
- **THEN** the re-preparing run settles as `discarded` without starting a reviewer and the incumbent remains authoritative

#### Scenario: Different rules stay separate

- **WHEN** two definitions review the same change and task
- **THEN** both runs are queued and each writes its own record

### Requirement: Review failure classification and retry

The queue SHALL classify a failed start or run as transient (`child-limit`, `provider-not-started`,
`timeout`) or permanent (`invalid-output`, `config`, `permission`, `reviewed-inputs-changed`). Transient
classes SHALL retry up to `maxAttempts` (default 3) with bounded exponential backoff and jitter, and a
queued run SHALL re-check its prepared inputs and re-prepare once before starting when they changed. A
permanent class MUST NOT retry.

#### Scenario: Child limit retries

- **WHEN** a start fails with the active-child-limit error
- **THEN** the run waits with backoff, retries, and records the attempt and class

#### Scenario: Queued inputs are re-checked

- **WHEN** a queued run's prepared inputs change before a slot frees
- **THEN** the queue re-prepares once before starting and records the new digest

#### Scenario: In-run input change is terminal

- **WHEN** a run reports that its reviewed inputs changed during the run
- **THEN** it settles as `ERROR` with `reviewed-inputs-changed`, no retry starts, and the gate asks to finish the writes and re-run

### Requirement: Review queue record integrity

A retry MUST NOT create two authoritative records for one identity. Only the settled attempt MAY publish
a verdict; an earlier attempt MUST NOT. A never-started queued run SHALL re-inspect the authoritative
record once start-eligible after its predecessor settles, and use that snapshot as its publication
baseline: a record at that baseline MUST NOT discard its completion, a later record MUST. A superseded
or late completion MUST NOT replace the authoritative record.

#### Scenario: Failed attempt writes no verdict

- **WHEN** an attempt fails with a transient class
- **THEN** no `PASS` or `FINDINGS` record is written for that attempt

#### Scenario: One authoritative record

- **WHEN** a retry succeeds after one or more failed attempts
- **THEN** exactly one record is written for the identity and it carries the settled verdict

#### Scenario: Late duplicate is discarded

- **WHEN** a duplicate run completes after the authoritative record exists
- **THEN** its result is reported as discarded and the record is unchanged

### Requirement: Review queue settlement

The settlement observer SHALL fire exactly once after the run leaves the queue and all retries have
settled, with the run id and terminal state. Queue wait and retry delay are not settlement. An admission
timeout, a permanent failure, and a cancelled run SHALL settle with a recorded terminal state, and the
observer MUST NOT change records, gates, concurrency, or reviewers.

#### Scenario: Queued run settles once

- **WHEN** an observer is supplied and a queued run reaches a terminal state
- **THEN** the observer is called once after the final attempt settles

#### Scenario: Admission timeout settles

- **WHEN** a run cannot be admitted within the timeout
- **THEN** the observer is called once with the timeout terminal state and no record is published as a PASS

#### Scenario: No observer

- **WHEN** no settlement observer is supplied
- **THEN** queueing, retries, records, gates, and status behave exactly as before

### Requirement: Review queue visibility

The status surface SHALL report the active review runs with their attempts and failure class. It MUST
NOT report a queue position or a waiting time, because reviews are admitted immediately. The run
record SHALL carry the same bounded fields. The values MUST be local, MUST NOT contain credentials or
machine paths, and MUST be available to the existing observability surface.

#### Scenario: Status shows the queue

- **WHEN** several reviews run at once
- **THEN** the status reports each active run and its attempt count, with no queue position or waiting time

#### Scenario: Record carries the attempt facts

- **WHEN** a review settles after a retry
- **THEN** its record reports the attempt count and the final failure class when it failed

### Requirement: Review queue configuration and off switch

The review queue SHALL be configured by `reviewQueue` with `enabled` (default true), `maxAttempts`
(default 3), `baseDelayMs`, and `maxDelayMs`. The retired `concurrency`, `maxQueued`, and
`waitTimeoutMs` fields SHALL be accepted but MUST have no effect. Invalid values MUST fail plugin load
with the field. The engine runs reviews only through the queue, so `enabled: false` SHALL fail the
review step with a `config` `ERROR` and start no reviewer.

#### Scenario: Defaults apply

- **WHEN** the row omits `reviewQueue`
- **THEN** the queue is enabled with the documented retry defaults

#### Scenario: Retired limits are ignored

- **WHEN** the row still sets `concurrency`, `maxQueued`, or `waitTimeoutMs`
- **THEN** the plugin loads and those values have no effect on admission or waiting

#### Scenario: Invalid configuration

- **WHEN** `maxAttempts` is zero or negative
- **THEN** plugin load fails with the field name and the accepted range

#### Scenario: Off switch fails loud

- **WHEN** `reviewQueue.enabled` is false
- **THEN** the review step publishes one `config` `ERROR`, starts no reviewer, and discards any prepared snapshot

### Requirement: Review queue failure isolation

An internal queue error MUST NOT trap the turn or lose the review. The queue SHALL record a bounded
`queue-internal-error`, start the reviewer directly once when a direct start is possible, and otherwise
return an `ERROR` with the next action. The review gate SHALL still evaluate the resulting record, and a
queue error MUST NOT be treated as a `PASS`.

#### Scenario: Internal error falls back

- **WHEN** the queue throws before admission and a direct start is available
- **THEN** the reviewer starts directly, the run records `queue-internal-error`, and the review proceeds

#### Scenario: Gate still evaluates

- **WHEN** a queue failure produces an `ERROR` record
- **THEN** the task and archive gates report the task as unapproved, exactly as for any other `ERROR`

### Requirement: Restart reconciliation

On load, a durable review run with a matching authoritative record SHALL be reconciled to the terminal
state for its verdict, and the record MUST NOT be invalidated by the run-file state or recovery.
Approval SHALL be evaluated only through the existing verdict, scope, digest, and reviewer checks: a
`PASS` approves only when those checks accept it; `FINDINGS` and `ERROR` are preserved but never approve
archive or push. A run with no matching record SHALL be marked interrupted, never a `PASS`. When that
run's review step is still pending and the run is resumable by the next start (same session, same
definition, same stable review key, review step as pending step, no authoritative record naming the
run), the start SHALL resume it in place; otherwise the next close that dispatches a fresh round for
the same unit SHALL settle the superseded run `cancelled` with a bounded reason naming the restart.
Recovery, resume, and the supersede write MUST NOT synthesize a review record. A record naming the run
as publisher proves the round is published even when the run file was never updated; such a run MUST
NOT be resumed as verdict-less. Recovery SHALL class the record by what it proves: a `PASS` the step
contract accepts settles the review step and approves its covered unit, and the run completes only
when every remaining required step has independently settled (the intake's owner approval,
task-review's completion coverage); a record that settles the unit without approval (`FINDINGS`, or a
terminal `ERROR` such as `invalid-output`) settles the review step `blocked` with the record as its
evidence and the run `blocked`, grants no approval, and starts no reviewer while the unit's digest
and coverage are unchanged; a record that proves no attempt outcome (a start, transport, or
discarded-input `ERROR`) MUST NOT settle the unit and keeps the existing retry eligibility. The
gated-flow branch applies only when the run's owned review step is its pending step and the record
names the run; it MUST NOT settle any other pending step.

#### Scenario: Crash before publication

- **WHEN** a run file is left `running` and no authoritative record exists
- **THEN** the run is marked interrupted, no PASS is synthesized, and the next start resumes it when it is resumable

#### Scenario: Crash between record and run file

- **WHEN** a record names the interrupted run as its publisher but the run file was never updated
- **THEN** recovery classifies the record: a `PASS` settles the review step and approves its covered unit while the run completes only when its remaining steps settle, a settling non-`PASS` blocks the run without approval, and a transport, start, or discarded-input `ERROR` keeps the unit retryable

#### Scenario: Crash after publication

- **WHEN** a run file is left `running` and its authoritative record is a current PASS after a restart
- **THEN** the review step is reconciled done, the gate treats the covered unit as approved, and the run completes only when its remaining required steps settle

#### Scenario: PASS at the crash point approves

- **WHEN** the record written before the crash is a current `PASS` the step contract accepts
- **THEN** the review step settles and its covered unit is approved, while the run stays open until the owner approval or completion coverage settles

#### Scenario: Gated flow PASS awaits approval

- **WHEN** an intake's spec-review PASS is recovered and its owner-approval step is still pending
- **THEN** the review step settles, the run stays open at the approval step, and no approval is synthesized

#### Scenario: FINDINGS at the crash point blocks without approval

- **WHEN** the record written before the crash is `FINDINGS` the step contract does not accept
- **THEN** the run is settled `blocked` with the record, the unit stays due, and only a changed digest or an explicit fresh round starts a reviewer

#### Scenario: Transport error keeps retrying

- **WHEN** the record is a start, transport, or discarded-input `ERROR` that proves no attempt outcome
- **THEN** the unit keeps its existing retry eligibility, is not settled `blocked`, and the next close may retry at the same digest

#### Scenario: Gated flow recovers only its review step

- **WHEN** a gated flow run is interrupted before its owned review step, with no record naming it
- **THEN** the run keeps its pending step and interrupted status; recovery settles no earlier or later step

#### Scenario: Recovered terminal ERROR stays blocked

- **WHEN** the crash-window record is a terminal `ERROR` the step contract does not accept
- **THEN** the review step stays blocked with the evidence on the next unchanged close and after a second restart, with zero provider activations

#### Scenario: Interrupted review run resumes

- **WHEN** the next start targets the unit of a resumable interrupted run
- **THEN** the run is resumed in place with its existing id and pending step, and no supersede cancellation is written

#### Scenario: Interrupted review run is superseded

- **WHEN** the next close dispatches a fresh review round for the unit of a non-resumable interrupted run
- **THEN** the interrupted run is settled `cancelled` with the restart reason and the fresh run carries the review

#### Scenario: Recovery writes no record

- **WHEN** recovery marks a review run interrupted, the next start resumes it, or the next close supersedes it
- **THEN** no `PASS` or `ERROR` record is written by any of those writes

### Requirement: Stable review inputs

A review MUST review immutable inputs bound to its digest. Every scope SHALL use a detached worktree
snapshot taken when the run starts; the change-artifact digest MUST be computed from the snapshot's
frozen copy. When the snapshot cannot be built, the live fallback MUST track mutations and MUST NOT
publish a `PASS` when any reviewed input changed at any time during the run, including when the content
is later restored. A whole-scope `PASS` whose digest no longer matches the current live digest SHALL be
stale and MUST NOT complete its step.

#### Scenario: Inputs change during a review

- **WHEN** a reviewed input is edited while a snapshot review runs
- **THEN** the verdict is published for the snapshot, no input-change discard happens, and the record is stale against the current inputs

#### Scenario: Edit-read-restore

- **WHEN** a live reviewed file is edited, read by the reviewer, and restored to its original content before a live-fallback run completes
- **THEN** no `PASS` is published for that digest, because the reviewer did not review the digest's contents

#### Scenario: Frozen copy is the digest source

- **WHEN** a change artifact is edited while a task review runs
- **THEN** the run is not discarded and its digest still describes the frozen copy the reviewer read

### Requirement: Reviewed worktree input set

A whole-scope code review MUST take its reviewed worktree inputs from git in its snapshot: tracked
files plus untracked files that are not ignored. Only `.dsh/` and `.tmp/` stay excluded, the same two
the worktree digest skips; VCS-ignored paths MUST NOT be reviewed inputs, and every Git-visible path
the digest covers MUST also be in the snapshot, except the change's `reviews/` approval directory. A
task-scoped review MUST review exactly that set in its snapshot. The live fallback tracks the union
under the mutation guard, so later writes MUST NOT invalidate a snapshot review.

#### Scenario: Ignored build output changes during a review

- **WHEN** a build, test, or editor process writes under a VCS-ignored path while a review runs
- **THEN** the review publishes its verdict, because no reviewed input changed

#### Scenario: A tracked file disappears or appears

- **WHEN** a tracked file is deleted, or a new untracked non-ignored file is created, while a whole-scope review runs
- **THEN** the snapshot is unaffected and the published record is stale against the current worktree

#### Scenario: Task snapshot carries the same set

- **WHEN** a task review starts with a tracked change, a tracked file matching an ignore rule, an untracked non-ignored file, and ignored output in the worktree
- **THEN** the snapshot contains the tracked change, the tracked-but-ignored file, and the untracked file, not the ignored output

### Requirement: Reviewed change-artifact inputs

A whole-scope review whose digest includes the change-artifact digest MUST freeze the reviewed
change's artifacts in its snapshot, regardless of Git ignore rules, excluding the `reviews/` approval
directory. The live-worktree fallback MUST track the change artifacts including `.openspec.yaml`, so
the effective `skip_specs` declaration is a reviewed input: a marker change or an edit-read-restore
during the run MUST discard the verdict as `reviewed-inputs-changed` instead of publishing a `PASS`.
A task-scoped review MUST freeze the change directory in its snapshot and compute the digest from that
copy; the live fallback tracks the union including `.openspec.yaml`.

#### Scenario: Change artifact changes during a whole-spec review

- **WHEN** a change artifact is edited while a whole-spec review runs
- **THEN** the frozen review publishes, no input-change `ERROR` is written, and the record is stale against the edited artifacts

#### Scenario: Task approval does not invalidate the spec review

- **WHEN** a portable `reviews/<taskId>.json` record is written while a whole-spec review runs
- **THEN** the review publishes, because the approval directory is excluded from the reviewed inputs

#### Scenario: Fallback tracks the union

- **WHEN** the snapshot was unavailable and a change artifact is edited while the fallback task review runs
- **THEN** no `PASS` is published, because the fallback tracks the union of the Git-visible worktree and the change artifacts

#### Scenario: Marker changes during a live fallback spec review

- **WHEN** the snapshot was unavailable and `.openspec.yaml` changes its `skip_specs` declaration while a whole-spec fallback review runs
- **THEN** no `PASS` is published, the record is an `ERROR` with failure class `reviewed-inputs-changed`, and the error names `.openspec.yaml`

#### Scenario: Marker change-and-restore during a live fallback spec review

- **WHEN** the marker is changed and restored before a live fallback review settles
- **THEN** the changed `.openspec.yaml` stat still discards the verdict and no `PASS` is published

### Requirement: Reviewed-input change report

When a review is discarded because a reviewed input changed, the reported error MUST name how many
inputs changed, list their paths, state that a write inside the reviewed scope happened during the run,
and give the next action: finish the writes, then re-run the review.

#### Scenario: Discarded verdict explains the change

- **WHEN** a reviewed input changes during a run and the verdict is discarded
- **THEN** the error names the count and paths of the changed inputs and tells the caller to re-run after the writes finish

### Requirement: Task review snapshot

A task-scoped review SHALL review a detached worktree snapshot built from the repository root whose
temporary Git index holds exactly the review input set: tracked paths from the real index (including a
path staged with `git add -f`), plus untracked non-ignored files. The snapshot commit MUST be parented to
`HEAD` when one exists, and building it MUST NOT modify the real index or working tree. When it cannot be
produced, the review MUST fall back to the live worktree under the mutation guard.

#### Scenario: Tracked path matching an ignore rule

- **WHEN** a tracked file matches an ignore rule at the time of a task review
- **THEN** the snapshot contains that file, because tracked membership comes from the real index

#### Scenario: Real index untouched

- **WHEN** the worktree has staged and unstaged changes and a snapshot is built
- **THEN** the real index and working tree are unchanged and the snapshot contains the working-tree content

#### Scenario: Snapshot unavailable

- **WHEN** the repository root, the ignored `.dsh/` scratch directory, or the snapshot commit cannot be used, or the repository has unmerged index entries
- **THEN** the task review reviews the live worktree under the mutation guard instead

### Requirement: Snapshot exclusions

Before the source tree is written, `.dsh/`, `.tmp/`, and the change directory MUST be excluded from the
review input set, so a committed version of any of them cannot enter the snapshot. The change directory
is supplied by the frozen copy.

#### Scenario: Ignored scratch excluded

- **WHEN** the worktree contains ignored files such as `.dsh/`, `node_modules/`, or build output, or an unignored `.tmp/`
- **THEN** the snapshot does not contain those paths

#### Scenario: Committed scratch files excluded

- **WHEN** `.dsh/` or `.tmp/` paths are tracked in the repository
- **THEN** those paths are absent from the input set and from the snapshot

### Requirement: Frozen change artifacts

The change directory MUST be removed from the source tree and copied from the live workspace into the
snapshot after checkout, onto a destination that does not exist in the checkout. That copy MUST be the
source of the task lookup and of the change-artifact digest, so the record describes exactly the
artifacts the reviewer reads. An artifact that matches an ignore rule MUST still be present. When the
change directory lies outside the repository root, the snapshot MUST NOT be used.

#### Scenario: Artifact digest from the frozen copy

- **WHEN** a live artifact is edited after the copy is made and before the digest is computed
- **THEN** the digest describes the captured version, which is what the reviewer reads

#### Scenario: Task lookup in the frozen copy

- **WHEN** the reviewed task is not checked in the frozen `tasks.md`
- **THEN** the run fails with a message naming the change and the task instead of reviewing an inconsistent state

#### Scenario: Change directory outside the repository

- **WHEN** the change directory does not lie inside the repository root
- **THEN** no snapshot is used and the live review runs

### Requirement: Snapshot cleanup on settle

A task review's snapshot worktree, lease, and temporary index MUST be removed when the run settles on
every path, including PASS, FINDINGS, ERROR, timeout, a discarded verdict, and reusing an existing
record. A failed removal MUST NOT change the verdict or record, and the expired lease lets a later sweep
retry it.

#### Scenario: Settle removes the checkout

- **WHEN** a task review publishes a verdict
- **THEN** its snapshot directory, lease, and temporary index are gone

#### Scenario: Reused record removes the checkout

- **WHEN** an existing matching record makes the review return without starting a reviewer
- **THEN** the snapshot and lease created for that attempt are removed

#### Scenario: Removal failure does not change the record

- **WHEN** removing a snapshot fails, for example because a file is locked on Windows
- **THEN** the verdict and record are unchanged, the lease expires, and a later sweep retries the removal

### Requirement: Stale snapshot sweep

A per-workspace sweep MUST run before a snapshot, throttled in time. It MUST remove a snapshot whose
lease has expired, and a snapshot with no lease older than a grace period, and MUST prune stale worktree
metadata. It MUST NOT remove a snapshot with a valid lease, MUST be best-effort, and MUST NOT run a
repository-wide `gc` or `prune`.

#### Scenario: Crash leftover swept

- **WHEN** a snapshot's lease has expired, for example after a crashed or failed Host
- **THEN** a later throttled sweep in that workspace removes it and prunes its stale worktree metadata

#### Scenario: Long review preserved

- **WHEN** a review runs longer than the default timeout and its lease is valid
- **THEN** the sweep leaves its snapshot in place, because ownership is the lease and not a timeout

#### Scenario: No repository-wide prune

- **WHEN** snapshots are cleaned up
- **THEN** the engine runs no `git gc` or `git prune`, because unreachable snapshot objects are content-addressed and collected by the repository's own garbage collection

### Requirement: Review fallback visibility

When a review of any scope cannot use its frozen snapshot and falls back to the live worktree, the
engine SHALL record a bounded reason on the run while it runs and after it settles, alongside any
verdict or error. When the cause is the missing Git ignore rule for the `.dsh/` scratch directory, the
reason MUST name that cause and the next action.

#### Scenario: Snapshot skipped because `.dsh` is not ignored

- **WHEN** a review cannot build its snapshot because `.dsh/` is not Git-ignored
- **THEN** the run detail says the review is on the live worktree and names the missing `.dsh/` ignore rule and its fix, both while the run is live and after it settles

#### Scenario: Snapshot skipped for another reason

- **WHEN** a review cannot build its snapshot because the repository or change path cannot be resolved, the change lies outside the repository, or the index has unmerged entries
- **THEN** the run detail names that cause in a bounded form and still reports the live-worktree review, including after settlement

### Requirement: Section-scoped review

A task review MAY name a section selector: the `tasks.md` level-2 heading number (`1`, `1.x`) or its
normalized title. One run SHALL review all checked tasks in that section in one frozen worktree snapshot
with one prompt and one verdict; unchecked tasks MUST be excluded and never covered. The section selector
and an explicit task id are mutually exclusive.

#### Scenario: Section review covers checked tasks

- **WHEN** a review names section `1` and it has several checked tasks
- **THEN** one run reviews all of them against one snapshot and writes one section verdict

#### Scenario: Unchecked tasks are not covered

- **WHEN** a section contains an unchecked task
- **THEN** the review excludes it and the task remains unapproved and unrecorded

#### Scenario: Task and section are exclusive

- **WHEN** a task-review call names both a task id and a section
- **THEN** the call is rejected before a reviewer starts and names the accepted selectors

### Requirement: Section run identity

The section run identity SHALL include the definition, change, section key, the sorted checked task ids
and texts, the frozen change-artifact digest, and the snapshot content tree; unchanged content MUST
reuse a FINDINGS record. Checking or unchecking a task, or changing a covered task's text, MUST change
the digest and require a new section or task review.

#### Scenario: Unchanged section reuses FINDINGS

- **WHEN** the same section is delegated again with unchanged content and a FINDINGS record exists
- **THEN** that record is reused without another paid run

#### Scenario: Newly checked task needs a new review

- **WHEN** a task is checked after the section PASS
- **THEN** the section digest changes and the task is covered only by a new section or task review

#### Scenario: Changed task text needs a new review

- **WHEN** a covered task's normalized text changes after the section PASS
- **THEN** the digest changes and the task is covered only by a new review

### Requirement: Section gate and status behavior

A section `PASS` SHALL satisfy the turn-stopping and archive checks exactly like a per-task review. While
a section run is queued or running, the gate MUST suggest waiting for its record instead of starting
per-task runs, and the status and review audit MUST count the covered tasks from their portable records.
Section runs MUST respect the review queue identity, dedupe, retry, and settlement rules.

#### Scenario: Gate accepts the covered task

- **WHEN** a section PASS wrote the task's portable approval
- **THEN** the turn gate accepts that checked task and the archive gate reports it approved

#### Scenario: Status reports coverage

- **WHEN** status or the review audit runs after a section PASS
- **THEN** the PASS count includes the covered tasks and the missing list names none of them

### Requirement: Section approval publication

A section `PASS` SHALL publish the existing per-task portable `reviews/<taskId>.json` PASS for every
covered checked task whose current record does not satisfy the approval checks, with the same rule,
verdict, target, time, and digests. A record that satisfies the current approval checks MUST stay
byte-identical; a nonmatching record SHALL be replaced only by the publication transaction, and
unchecked tasks MUST NOT receive a record.

#### Scenario: Missing approvals are published

- **WHEN** a section review returns PASS and its checked tasks have no portable PASS
- **THEN** each covered task gets its per-task portable PASS with the section evidence

#### Scenario: Matching approval is preserved

- **WHEN** a covered task already has a PASS that satisfies the current approval checks
- **THEN** that record stays byte-identical and the section publishes only the remaining records

#### Scenario: Unchecked task is not approved

- **WHEN** a covered unchecked task has no record
- **THEN** the section publishes no record for it

### Requirement: Section publication transaction

A section publication SHALL write all covered records under the existing publication lock, creating
temporaries before any rename. On failure it MUST restore every replaced or removed destination
byte-identically and remove only destinations it created; no approval survives. Overlapping section and
per-task runs MUST serialize: the later discards when an authoritative PASS exists and MUST NOT
overwrite it; a superseded section identity discards the whole publication.

#### Scenario: Partial replacement is rolled back

- **WHEN** a publication fails after replacing one destination that already had a record
- **THEN** the original record is restored byte-identically and no new approval survives

#### Scenario: Section run wins the race

- **WHEN** the section run publishes before an overlapping per-task review
- **THEN** the per-task review discards because an authoritative PASS exists

### Requirement: Section failure visibility

A settled section `ERROR` SHALL be visible to each covered checked task's turn-gate evaluation as an
`ERROR` record with the section's failure class preserved, so an eligible section `ERROR` MAY close the
turn like a task `ERROR`. It MUST publish no new approval: existing valid approvals remain, and the
archive gate reports as missing only covered tasks that lack a valid prior approval.

#### Scenario: Section ERROR closes the turn

- **WHEN** a section review settles ERROR with an eligible failure class
- **THEN** the turn may close with the error visible and no new task approval is granted

#### Scenario: Mixed coverage after ERROR

- **WHEN** one covered task had a valid approval before the section ERROR and another did not
- **THEN** the archive gate keeps the first approved and reports only the second as missing

### Requirement: Session change involvement

The engine SHALL record per DSH session which active OpenSpec changes that session created or modified
under `.dsh/workflows/sessions`, and MUST NOT attribute a change from observation or a workspace diff
alone. Attribution MUST come from write evidence — a successful write or creation tool call targeting
the change during the turn — a successful change-creation command, or an explicit note or review call,
and the state MUST persist across turns and restarts as local scratch.

#### Scenario: No attribution on observation

- **WHEN** a new session opens an active change with checked tasks and no session attribution
- **THEN** it records no involvement and the gate does not steer that change

#### Scenario: Write evidence attributes a change

- **WHEN** a session successfully writes a file under an active change directory during a turn
- **THEN** the next gate records the change as that session's work

#### Scenario: Persistence

- **WHEN** the engine restarts and the same session id resumes
- **THEN** the recorded involvement is reused

### Requirement: Per-write task attribution

A successful `tasks.md` write SHALL attribute only the checkbox transitions caused by that write,
captured from the successful write's canonical before/after contents. It MUST set `specChanged` when
that write's checkbox-normalized before/after contents differ (a substantive task-plan edit or a newly
supplied `tasks.md`); a checkbox-only edit MUST NOT set `specChanged`. The whole-change artifact digest
MUST NOT be used to decide whether a `tasks.md` write was substantive.

#### Scenario: Concurrent task writers

- **WHEN** two sessions check different tasks in the same change during overlapping turns
- **THEN** each session attributes only the task it checked and each gate requires only that task

#### Scenario: Checkbox-only edit

- **WHEN** the only write is changing a task from unchecked to checked
- **THEN** the task is attributed but the change is not marked spec-changed

#### Scenario: Unobservable task write

- **WHEN** a shell write changes `tasks.md` and the engine cannot capture the before/after checkbox state
- **THEN** the change is attributed but no task id is attributed, and an explicit note or a task-review supplies task-level attribution

### Requirement: Session-scoped review triggers

The gated automatic triggers for a change SHALL evaluate only in a session that created or modified that
change. The whole-spec trigger applies only when the session created the change or changed its spec
artifacts; task scope only to tasks the session checked; progress and lane triggers only to an involved
change; the integration trigger only when the session's work completed the list. When the session's tick
completes the list, every checked task MUST have an approved PASS.

#### Scenario: Foreign session not steered

- **WHEN** a session that did not create or modify a change closes a turn while the change has checked tasks without review records
- **THEN** its gate does not steer a review for that change

#### Scenario: Own checked task is gated

- **WHEN** a session checks a task in a change it did not create and the task list is not complete
- **THEN** its gate requires a review for that task and not for checked tasks from other sessions

#### Scenario: Completion requires all checked tasks

- **WHEN** a session's checked task makes the task list fully checked and another checked task has no PASS record
- **THEN** the completing session's gate requires approval for that task too

### Requirement: Cross-session review evidence

Notes and explicit review runs SHALL remain available in any session. An explicit note or review call
MUST attribute that change to the calling session, and a review record MUST name the reviewing session.
A progress note MUST be written for a readable task even when another active change has no readable
`tasks.md`.

#### Scenario: Review from any session

- **WHEN** a session runs a review for a change it did not create or modify
- **THEN** the run starts, the record names the reviewing session, and the change is attributed to that session

#### Scenario: Unreadable foreign change does not block a note

- **WHEN** a note targets a task in a readable change while another active change has no readable tasks.md
- **THEN** the note is written for the readable task and the unreadable change is skipped

### Requirement: Review finding classification

Every review finding SHALL carry a class from the fixed vocabulary `spec-ambiguity`, `missing-test`,
`path-boundary`, `state-persistence`, `stale-input`, `api-contract`, `plan-shape`, `docs-drift`,
`security`, and `other`. The bundled review instructions SHALL request it, and the verdict parser SHALL
store a valid class, normalize an absent or unknown class to `other`, and MUST NOT reject a verdict for
a malformed class.

#### Scenario: Class is stored

- **WHEN** a review returns a finding with class `path-boundary`
- **THEN** the local review record carries that class with the finding

#### Scenario: Unknown class is normalized

- **WHEN** a finding names a class outside the vocabulary
- **THEN** the record stores `other` and the verdict is still accepted

### Requirement: Task lanes and the serial tail

The engine SHALL read lanes from `tasks.md`: a lane MUST be the numbered tasks under the nearest
preceding level-2 heading, a task before the first heading MUST belong to an untitled lane, and a
lane's owned paths MUST be the backticked path-like segments of its heading; `mode:` and `resource:`
entries are metadata, not owned paths. A `serial` heading is the plan tail
only when it is the last level-2 heading and names a `resource:` entry; it is excluded while any
earlier non-serial lane still has unchecked tasks, including one whose child exited unfinished. The
tail's exclusion is positional and independent of a resource note: an earlier lane that drops the
resource but remains unfinished still holds the tail. Once every predecessor is complete, the
unchecked tail is eligible and the session's tick makes it current. A resource-based note on a middle
lane is revalidated against its current peers and is a separate rule. A `serial` heading in the middle
or without a resource remains gated.

#### Scenario: Serial tail excluded

- **WHEN** the last heading names `serial` and a `resource:` entry, and an earlier non-serial lane still has unchecked tasks
- **THEN** the trigger reports nothing for the tail

#### Scenario: Tail becomes eligible

- **WHEN** every earlier non-serial lane is complete and the tail still has unchecked tasks
- **THEN** the unchecked tail is eligible and is current once the session ticks it

#### Scenario: Bare serial heading is gated

- **WHEN** two independent writable lanes in the middle contain `serial` but name no shared `resource:` entry
- **THEN** both remain gated and a worker is required

#### Scenario: Change without lane headings

- **WHEN** the change's `tasks.md` has no level-2 headings
- **THEN** the trigger reports nothing

### Requirement: Lane-assignment fan-out gate

For a change attributed to the current session with at least one non-serial lane in the plan, the gate
SHALL report unassigned non-serial lanes with unchecked tasks that are not current, assigned, serial,
or complete. A lane is satisfied by a tagged worker start for that lane or by a matching serial
resource tail. A change with exactly one non-serial lane SHALL report it, and the gate MUST fail open
on an unreadable plan.

#### Scenario: Unassigned lane on an implementation turn

- **WHEN** a turn that ticked a task or changed implementation files leaves a non-serial lane with unchecked tasks unassigned and outside the current lanes
- **THEN** the gate reports the lane with the exact calls

#### Scenario: Completing one lane leaves another

- **WHEN** the turn ticks the last task of lane A and lane B is the only remaining unchecked lane
- **THEN** the gate reports lane B

#### Scenario: A single non-serial lane is reported

- **WHEN** the plan has exactly one non-serial lane and it is unassigned with an unchecked task
- **THEN** the gate reports that lane instead of reporting nothing

#### Scenario: Another session owns the work

- **WHEN** a different session completed, assigned, or serialized a lane
- **THEN** that evidence does not settle this session's gate

### Requirement: Lane assignment state

The engine SHALL keep a session-scoped assignment for each lane: `assigned` after a start with a live
handle, the exact tag, the matching fingerprint, and a distinct root for a `mode: write` lane; `serial`
after a matching serial resource tail; and current for the turn's most recent tick, a lead-owned
checkpoint lane with the same scope, or a progress note naming a lead-owned lane; at most one lead lane
is current under the owned lane-assignment gate. A serial assignment SHALL be
revalidated against current peers. A write start for an exited worker, a renamed heading, a
subdirectory, or a reused write root MUST NOT assign; two read lanes may share the lead root. The
first valid write start retains its root; a later or concurrent write start on that root is reported.
The lane key and fingerprint are captured before dispatch and carried with the start-call identity, so
a heading renamed while the call is pending leaves the replacement unassigned.

#### Scenario: Tagged worker assigns one lane

- **WHEN** a successful start contains one exact plan tag for a lane, the worker is live, and the fingerprint matches
- **THEN** only that lane becomes assigned

#### Scenario: Serial note is revalidated

- **WHEN** a middle-lane serial note named `resource:stand` and the only peer naming the stand completes or drops it while the noted lane remains unchecked
- **THEN** the note no longer serializes that middle lane and the gate reports it

#### Scenario: Subdirectory cwd does not assign

- **WHEN** a write lane's tagged start uses a `cwd` that is a subdirectory of the lead's tree
- **THEN** the lane stays unassigned and the gate reports it

#### Scenario: Shared sibling cwd does not assign

- **WHEN** lane A is assigned a write root and a later write start for lane B reuses that root
- **THEN** lane B is not assigned, lane A keeps its assignment, and lane B is reported

#### Scenario: Two read lanes share the lead root

- **WHEN** two read lanes are both tagged and started on the lead's root
- **THEN** both remain assigned and neither is reported for the shared root

#### Scenario: Concurrent root collision

- **WHEN** two starts for two lanes race for one root
- **THEN** the first recorded start keeps its lane and the second lane is reported

#### Scenario: Exited worker does not stay assigned

- **WHEN** the child that carried the tag has exited before the close
- **THEN** the lane is unassigned and reported

#### Scenario: Two tags assign nothing

- **WHEN** a start's name or description carries two tags
- **THEN** no lane becomes assigned

#### Scenario: Untagged worker does not count

- **WHEN** a successful worker starts without the lane tag
- **THEN** no lane becomes assigned and the gate still reports unassigned lanes

#### Scenario: Renamed lane

- **WHEN** a lane title changes and the fingerprint differs, even at the same position
- **THEN** the old assignment is ignored and the renamed lane is unassigned

#### Scenario: Read lane shares the root

- **WHEN** a lane declares `mode: read`
- **THEN** its worker may use the lead's root

#### Scenario: New-file lane is write

- **WHEN** a heading owns only a new file path, including a root-level filename such as `CHANGELOG.md`, and names no mode
- **THEN** it is write-scoped and its worker needs a distinct root

### Requirement: Lane-assignment steer payload

The gate MUST steer with each unassigned lane's title, owned paths, one ready worker call carrying
`lane-tag: <change>#<n>` in its name or description, a distinct worktree `cwd` for a write lane, and,
only when another runnable lane names the same resource, a per-lane note call for a serial decision;
a lone independent lane gets its worker call alone. The calls follow a root-anchored checkpoint
commit. For a write lane the worker call MUST require its own sibling worktree and branch; a read
lane uses the lead's root and requires no checkout. The call MUST forbid ticking `tasks.md`, and the
payload MUST NOT contain a machine path.

#### Scenario: Only unassigned lanes are listed

- **WHEN** the gate steers while some lanes are already assigned, serial, current, or complete
- **THEN** the payload lists only the unassigned lanes

#### Scenario: Checkpoint precedes workers

- **WHEN** the gate renders the payload
- **THEN** a commit command appears before the worker calls

#### Scenario: Ignored change directory

- **WHEN** the change directory matches a Git ignore rule
- **THEN** the checkpoint command force-adds that directory before committing

#### Scenario: Worktree cwd is printed

- **WHEN** the gate renders a worker call for a `mode: write` lane
- **THEN** the call carries a `cwd` outside the lead's tree

#### Scenario: Exact tag is printed

- **WHEN** the gate renders a worker call
- **THEN** its name or description carries exactly one plan tag for that lane

### Requirement: Lane-assignment fail-open

The lane-assignment gate MUST fail open. An unreadable `tasks.md`, a change without level-2 headings, an
unassigned lane without owned paths, and a turn with no implementation change or tick MUST NOT report
the rule. A lane that disappears or becomes complete MUST NOT keep its assignment.

#### Scenario: No lane headings

- **WHEN** the change's `tasks.md` has no level-2 headings
- **THEN** the gate reports nothing

#### Scenario: Read-only turn

- **WHEN** a turn neither ticked a task nor changed implementation files
- **THEN** the gate reports nothing

### Requirement: Worker-assigned checkpoint lanes

When a task lane is assigned to a tagged worker, a `continue` checkpoint lane covering that work MUST
name an owner other than `lead`, and a bottleneck whose targets fall inside that lane MUST use
`worker_start` or `user_decision`. A start recorded before the checkpoint SHALL satisfy the lane's
per-lane evidence while the worker is live and the lane key matches; it MUST NOT satisfy the accepted
`worker_start` remedy, which requires a later start carrying the checkpoint and bottleneck ids, so a
checkpoint that relies on the earlier start uses a later `worker_start` carrying both ids or an
applicable `user_decision`; `lead_action` is allowed only for a distinct lead-owned bottleneck whose
targets are outside the worker lane. The gate SHALL steer when the checkpoint lane is missing or
`lead`-owned, or when such a target uses `lead_action`. An unreadable checkpoint or lane plan fails
open.

#### Scenario: Worker lane is bound

- **WHEN** a task lane was assigned to a tagged worker and the matching checkpoint lane is owned by a worker
- **THEN** the checkpoint lane passes and the bottleneck owner rule applies to its owner

#### Scenario: Missing assigned lane is refused

- **WHEN** a task lane was assigned to a tagged worker and no checkpoint lane covers it
- **THEN** the turn close is refused and the steer names the missing lane

#### Scenario: Lead action inside a worker lane is refused

- **WHEN** a `continue` bottleneck target falls inside a worker-assigned lane and the action is `lead_action`
- **THEN** the turn close is refused and the steer names `worker_start` or `user_decision`

#### Scenario: Earlier start satisfies the lane assignment

- **WHEN** the tagged worker started before the checkpoint, is still live, and the lane key and fingerprint match
- **THEN** the checkpoint close accepts it as the lane's assignment and does not demand a second worker for the lane

#### Scenario: Earlier start does not satisfy a worker remedy

- **WHEN** the checkpoint names a `worker_start` bottleneck on the lane assigned by an earlier live start
- **THEN** the accepted remedy still requires a start after the checkpoint carrying both ids, and the steer names only that start

#### Scenario: Key mismatch does not satisfy

- **WHEN** the checkpoint lane id differs from the worker's exact plan tag
- **THEN** the start does not satisfy the close and the steer names the key

### Requirement: Plan lane shape in whole-spec review

The bundled whole-spec review instruction SHALL check the plan's work lanes before implementation. It
MUST report a P1 finding when `tasks.md` has more than one level-2 task group and no heading names owned
paths, or when the stated single-lane reason is the review or archive process instead of a work
constraint. The finding MUST name the groups or the reason to change.

#### Scenario: Several groups without owned paths

- **WHEN** a change's `tasks.md` has two or more level-2 task groups and no heading contains a backticked owned path
- **THEN** the whole-spec review reports a P1 finding that names the groups and asks for owned paths or one work-constraint single-lane reason

#### Scenario: Process used as the single-lane reason

- **WHEN** the only stated single-lane reason is the task-review or archive process
- **THEN** the whole-spec review reports a P1 finding and names the work-level reason it needs

### Requirement: Review overlap in the apply loop

The documented apply loop SHALL start a lane review when any task of the lane is checked and SHALL
start every due lane in parallel. It SHALL allow work on another lane while a review runs on a frozen
snapshot; when the run falls back to live worktree inputs, a write invalidates the verdict, so the
guidance MUST require restoring snapshot support or deferring writes until settlement without a
blocking sleep. The waiting close SHALL end the turn for the verdict; the record MUST be collected before the turn
reaches final completion and before archive, so a waiting close is the one intermediate close allowed
while a review is live.

#### Scenario: Parallel lanes proceed

- **WHEN** several lanes have checked tasks without a current `PASS`
- **THEN** the guidance starts every lane review together and permits work on a lane whose review is not running

#### Scenario: Next task proceeds during a snapshot review

- **WHEN** the run reports a frozen snapshot and another lane does not depend on its verdict
- **THEN** the apply guidance permits implementing that lane while the review runs

#### Scenario: Live-worktree fallback

- **WHEN** the run falls back to the live worktree because a review snapshot cannot be built
- **THEN** the apply guidance requires restoring snapshot support and re-running or deferring writes until the run settles, and does not prescribe a blocking sleep

#### Scenario: Guidance ships with the surviving skills

- **WHEN** the apply, propose, or update skill loads the shipped task-lane guidance
- **THEN** the guidance carries the lane-parallel review-at-tick and snapshot/fallback paragraphs and names the `workflows` `note` action for a serial decision, not the removed `task_progress` tool

### Requirement: Review trust boundaries

The engine SHALL validate review definition ids, change names, task ids, worktree paths, and git
arguments before effects, MUST use fixed-argument git commands, and MUST keep records and notes free of
credentials, secrets, and machine paths. Reviewer output MUST be treated as untrusted data.

#### Scenario: Invalid rule or change

- **WHEN** a definition id or change name contains a separator, traversal, or unknown directory
- **THEN** the tool rejects it before reading or writing

#### Scenario: Fixed git arguments

- **WHEN** the implementation digest or file list is computed
- **THEN** git runs with fixed arguments and no shell interpolation of model input

#### Scenario: No secrets in records

- **WHEN** a review record is written
- **THEN** it contains no credentials, tokens, machine-specific absolute paths, or private keys

### Requirement: Cataloged external review runs

A review activation on an external provider in quiet display SHALL use caller delivery, so the subagent service reserves no child name and creates no external child entry for it; rows recorded before the change MUST stay. The child MUST accept no follow-up input, and the delegating Session MUST receive the settlement notice with the review answer through the engine's forwarded notice. Under the `reviewDisplay: 'parent'` switch the activation SHALL keep parent delivery and its catalog entry.

#### Scenario: External review entry

- **WHEN** an external review starts and the engine runs the default quiet display
- **THEN** the delegating Session's subagent list gains no entry for it, while a start under the `parent` display still adds the `delegation:<rule>` entry as before

#### Scenario: External review notice

- **WHEN** the external review completes in quiet display
- **THEN** the delegating Session receives the settlement notice with the review answer, while the verdict parser, the record, and every gate behave as before

#### Scenario: Historical rows stay

- **WHEN** the display switches to quiet
- **THEN** catalog entries recorded before the switch remain in the session's subagent list and are not rewritten or removed

### Requirement: Provider-specific delivery and catalog behavior

An external review activation SHALL use caller delivery in quiet display, which suppresses both the catalog entry and the service's own settlement notice, and the engine SHALL deliver the notice itself. In parent display the activation MUST use parent delivery. In-process providers keep the service's existing behavior: their local children are always cataloged, and continuable children accept follow-up, independent of the engine's delivery choice.

#### Scenario: Local provider unchanged

- **WHEN** a review target uses an in-process provider
- **THEN** the service catalogs the local child exactly as before (a continuable child accepts follow-up), and the engine's delivery choice only decides whether its settlement notice is delivered

#### Scenario: Caller display suppresses the service notice

- **WHEN** an external review starts in quiet display
- **THEN** the activation uses caller delivery, the service sends no settlement notice, and the engine delivers one notice to the delegating session

#### Scenario: Local review after a quiet external one

- **WHEN** an in-process review starts after an external review already ran in quiet display
- **THEN** the local child is still cataloged under the delegating session and the external review leaves no catalog entry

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

### Requirement: Surviving legacy ownership

Legacy ownership SHALL be resolved per declared signal, not per provider. An `own` definition or step
MUST be refused while its matching legacy signal is enabled; a `defer` definition or step MUST be refused
unless that signal is enabled. The surviving sources are the checkpoint signal (`retro` to
`goal-continuity` `work_checkpoint`, following `checkpoint.automation`) and verification (`verify` to the
`verification-gate` row, following its row configuration and command).

#### Scenario: Defer with the checkpoint switch off is refused

- **WHEN** `retro` is `defer` and `checkpoint.automation` is false
- **THEN** the definition is refused and neither owner is silently left enforcing the checkpoint

#### Scenario: Defer with the verification row disabled is refused

- **WHEN** a `verify` definition is `defer` and the verification-gate row is disabled
- **THEN** the definition is refused and neither owner is silently left enforcing verification

#### Scenario: Defer with an inert verification row is refused

- **WHEN** a `verify` definition is `defer` and the verification-gate row is active but has no configured command
- **THEN** the definition is refused because the row would not steer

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

- **WHEN** the owner re-enables the surviving legacy signal and flips the definition back to `defer`
- **THEN** the legacy signal steers again and the workflow adds no second steer

### Requirement: Lane review unit

A checked task without a current `PASS` SHALL belong to exactly one review unit: the checked tasks of
its `tasks.md` level-2 section when that section resolves, or a per-task unit when it does not. A
section unit SHALL cover every checked task of the section, including tasks that already have a
`PASS`. `FINDINGS` and `ERROR` records MUST NOT satisfy a unit; only a current `PASS` does. An
unreadable plan keeps the per-task unit.

#### Scenario: One missing task is one lane unit

- **WHEN** a checked task has no current `PASS` and its level-2 section resolves
- **THEN** the section is one review unit covering every checked task of the section, and its start uses the section selector

#### Scenario: Task outside a section is per-task

- **WHEN** a checked task has no current `PASS` and belongs to no resolvable level-2 section
- **THEN** the unit is that single task and its start uses the task selector

#### Scenario: FINDINGS is not coverage

- **WHEN** a checked task's latest record is `FINDINGS` or `ERROR`
- **THEN** the unit remains due and only a current `PASS` clears it

#### Scenario: Unreadable plan keeps per-task units

- **WHEN** the change's `tasks.md` cannot be read
- **THEN** the review units stay per-task instead of failing the gate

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

### Requirement: Parallel review admission

Every distinct review SHALL be admitted immediately: the engine MUST NOT impose a concurrency limit,
a waiting list, or an admission timeout on review runs, and a review start MUST NOT be refused
because the generic open-run limit is reached. When `reviewAutostart` is true, every eligible due unit
that no current matching verdict covers SHALL start in the same pass, and one debounced change batch
SHALL start at most one run per due unit, skipping a unit whose settled record still matches its unit
digest. When `reviewAutostart` is false, neither a change event nor a turn close SHALL start a review run: the
engine still evaluates the due units, the review panel reports a due unit that has no run, and the
close gate keeps its bounded steering naming the explicit `workflows` start call. Only reviews that
share one unit's provider thread SHALL serialize. A due row SHALL carry its obligation identity — the
covered checked-task ids for a task or section unit and the reviewed-inputs digest for a whole-scope
unit — and a live or settled review SHALL cover it only at that identity, never by observation
timestamps. A due unit SHALL be attributed to every session that observed it. A failed evaluation
SHALL keep the previously reported due rows and name a bounded close diagnostic; a successful
evaluation SHALL replace them, including when its result is empty. A start command SHALL carry a
bounded section selector that the explicit start resolves, and every advertised command SHALL fit the
explicit-start bound while automatic dispatch SHALL be sized by the fields it stores. A provider
active-child limit SHALL defer an attempt as a transient failure, not as an engine queue.

#### Scenario: All due lanes start together

- **WHEN** several lanes and a whole-scope review are due at one close and `reviewAutostart` is true
- **THEN** every unit starts its review in that pass and no unit waits for another

#### Scenario: No queue position

- **WHEN** more reviews are admitted than ever ran at once
- **THEN** each one starts immediately and the status reports no queue position or waiting time

#### Scenario: Same unit serializes

- **WHEN** two reviews would share one unit's provider thread
- **THEN** the second waits for the first because the thread is shared, not because of an engine cap

#### Scenario: Provider child limit retries

- **WHEN** the provider reports its own active-child limit
- **THEN** the attempt is classified transient, retried with backoff, and no engine queue is created

#### Scenario: Disabled autostart starts nothing

- **WHEN** a change event or a turn close makes a review unit due and `reviewAutostart` is false
- **THEN** no review run starts, the due unit is reported without a run, and the close steer names
  the explicit start call

#### Scenario: Enabled batch coalesces

- **WHEN** `reviewAutostart` is true and two changed paths in one debounced batch select the same unit
- **THEN** one review run starts for that unit, and a later batch where it is due again may start another

#### Scenario: Enabled close starts only eligible units

- **WHEN** `reviewAutostart` is true and one close has a fresh due unit and a unit with a matching settled `FINDINGS` or terminal `ERROR`
- **THEN** the fresh unit starts exactly one round, the settled unit stays due with its explicit start, and no second reviewer starts for it

#### Scenario: Failed evaluation keeps the obligation

- **WHEN** the lane evaluation fails after the plan was read
- **THEN** the previously reported due rows stay, the close refusal names a bounded diagnostic for them, and no row is dropped without a PASS

#### Scenario: Recovery retries a failed read

- **WHEN** the involvement record or the task plan cannot be read on the first poll after a restart
- **THEN** recovery stays pending, the rows already evaluated are kept, and a later poll retries without a close or an edit

#### Scenario: Older settlement never hides a due unit

- **WHEN** a retained `PASS` was recorded at an older reviewed-inputs digest or an older covered set and a due unit is observed at the current identity, including after a backward clock adjustment
- **THEN** the due row stays visible with its explicit start and the older record does not cover it

#### Scenario: Two sessions see one due unit

- **WHEN** two sessions observe the same outstanding due unit and neither has started it
- **THEN** each session's feed still reports the unit and its explicit start

#### Scenario: Advertised command resolves

- **WHEN** a due unit's section heading is long or carries text a redaction would rewrite, and the advertised command is executed as returned
- **THEN** it starts exactly that section and the response carries no user-authored heading text

#### Scenario: One bound per mode

- **WHEN** a section fits automatic dispatch but its advertised explicit command would exceed the context bound
- **THEN** automatic dispatch still starts one section run, and the panel offers only the per-task starts that fit

### Requirement: Waiting close for a live review

While every due review unit has a live review run, the turn close SHALL be allowed as a waiting close and MUST NOT submit any steering, follow-up, or injected message to the agent: the turn ends so the asynchronous verdict can start the next one. The close MUST record no `VIOLATION`. Only a current `PASS` SHALL end a unit's obligation; `FINDINGS`, `ERROR`, and a failed start leave it due. A due unit whose current digest and covered task set carry a settled `FINDINGS` or terminal `ERROR` SHALL keep the close unapproved and name the verdict and the explicit fresh-round action; its refusal is steered under the per-turn review delivery bound, and after that bound the turn MAY end while the unit stays due. A run that only has a pending review step with no executor MUST NOT make the waiting close. The close MUST NOT be approved by a refusal budget while a unit is due and no review is live.

#### Scenario: Waiting close is allowed

- **WHEN** every due unit has a live review and no other obligation is open
- **THEN** the close is allowed with no message to the agent and no `VIOLATION` is recorded

#### Scenario: Waiting close does not reopen the turn

- **WHEN** the gate allows the waiting close while several review runs are live
- **THEN** no step starts after it, and only the verdict delivery or a later user turn begins new work

#### Scenario: No PASS means no approval

- **WHEN** the turn closes as a waiting close
- **THEN** no unit is approved and the next close still requires a current `PASS`

#### Scenario: FINDINGS starts the next round

- **WHEN** a review settles `FINDINGS` at the unit's current digest
- **THEN** the unit stays due, the close stays unapproved and the refusal names the findings and the explicit start action, and the next round for the unit starts when the reviewed digest or its coverage moves, or when a fresh round is explicitly requested; no reviewer starts for the unchanged digest

#### Scenario: ERROR is not a pass

- **WHEN** a review settles `ERROR` at the unit's current digest
- **THEN** the unit stays due and unapproved, the close stays unapproved, and no round restarts until the reviewed digest changes or a fresh round is explicitly started

### Requirement: Whole-scope review snapshot

A `spec-review` and `integration-review` SHALL review a frozen snapshot of their inputs. A spec review
SHALL bind only the change artifacts it read, with `tasks.md` checkbox state normalized, and MUST NOT
bind the worktree; an integration review SHALL bind the worktree digest captured at snapshot time.
Work outside the reviewed scope MUST NOT discard the verdict or invalidate the record; only a changed
reviewed plan SHALL require a new round in the same thread.

#### Scenario: Write during a whole-spec review

- **WHEN** the agent edits a reviewed change artifact while a whole-spec review runs
- **THEN** the review publishes its verdict for the snapshot, writes no input-change `ERROR`, and its record is stale against the edited artifacts

#### Scenario: Parallel worktree work does not invalidate the spec review

- **WHEN** another worktree path is written during or after a whole-spec review
- **THEN** the verdict is published and the spec `PASS` stays current, with no input-change `ERROR` and no new round

#### Scenario: Stale record needs a new round

- **WHEN** the reviewed plan artifacts change after a whole-spec `PASS`
- **THEN** the step stays open, the unit is due, and the next close starts a round on the same thread

#### Scenario: Task ticks do not invalidate

- **WHEN** tasks are ticked after a whole-spec `PASS`
- **THEN** the normalized artifact digest is unchanged and the `PASS` stays current for the archive

#### Scenario: Integration review uses the snapshot

- **WHEN** an integration review starts after the task list is complete
- **THEN** it reads the frozen worktree snapshot and its digest binds the worktree digest captured at snapshot time

### Requirement: Required integration review

`integration-review` SHALL be a required review: it MUST NOT be `nonCritical`, MUST NOT settle
`completed-soft`, and MUST iterate until a current `PASS` like the other reviews. The agent archive
path SHALL refuse while its current `PASS` is missing or stale when the plan is complete and
non-empty. The user-clicked archive remains the explicit human override.

#### Scenario: Integration FINDINGS loops

- **WHEN** the integration review returns `FINDINGS`
- **THEN** the change stays incomplete and the next round re-asks the same integration thread

#### Scenario: Archive requires integration PASS

- **WHEN** the task list is complete and non-empty and the current integration `PASS` is missing or stale
- **THEN** the agent's `openspec archive` call is refused and names the missing integration review

#### Scenario: User click overrides

- **WHEN** the user clicks archive while the integration record is stale
- **THEN** the click service still authorizes the archive as the explicit human override

### Requirement: Inactive change is not involved

A change is involved only while an active change exists under `openspec/changes/`. When a session's
persisted involvement names a change that is archived or deleted, the engine MUST NOT treat that
change as involved: the turn close MUST start no conditional definition for it. The persisted record
MAY stay on disk, MUST be ignored, and MUST NOT require manual cleanup.

#### Scenario: Archived change is ignored at the close

- **WHEN** a session's persisted involvement names a change that has been archived and the turn stops
- **THEN** the close starts no whole-spec or integration review for that change and records no review obligation for it

#### Scenario: Missing change is ignored

- **WHEN** the stored involvement names a change that does not exist under `openspec/changes/`
- **THEN** the close treats the session as uninvolved in it

#### Scenario: No manual cleanup

- **WHEN** an archived change's name is still in the involvement record
- **THEN** the engine ignores it without any edit to `.dsh`, and an active change named by the same record still evaluates normally

### Requirement: Late review publication is discarded

A committed approval MUST be written only while its change is an active change under
`openspec/changes/`. A verdict that lands after the change left the active tree MUST be discarded: the
engine MUST NOT write the approval and MUST NOT create the change directory or any missing ancestor,
and the attempt is recorded as an error rather than a PASS.

#### Scenario: A late PASS does not recreate the archived change

- **WHEN** a reviewer publishes PASS after its change was archived
- **THEN** no approval file is written and `openspec/changes/<change>/` is not recreated

#### Scenario: An active change keeps publishing

- **WHEN** the change is active under `openspec/changes/`
- **THEN** the committed approval is written as before

### Requirement: Bundled review autonomy

The bundled review instructions SHALL tell the reviewer to decide and deliver the verdict itself:
it MUST NOT ask the user, propose a plan, or wait for confirmation, and it MUST finish with the
single JSON verdict block. Incomplete input SHALL be reported only as a P0/P1 finding under the
rubric; otherwise the reviewer returns `PASS`.

#### Scenario: Ambiguity still returns a verdict

- **WHEN** a review runs with a bundled instruction and a detail of the reviewed input is unclear
- **THEN** the reviewer makes the smallest reasonable assumption from the repository and the named
  artifacts and returns the single JSON verdict instead of asking or stopping

### Requirement: Finding records in whole-spec review

The bundled whole-spec review instruction SHALL include every `findings/**/*.md` file under the change directory in its review scope when present, in addition to `proposal.md`, `design.md`, delta specs, and `tasks.md`. The review MUST assess each finding record's evidence and proposed classification, not only the proposal and design.

#### Scenario: Outcome change with finding records

- **WHEN** the change contains a `findings/F-001.md` record
- **THEN** the review scope includes it and the review reports on its evidence and proposed classification

#### Scenario: Change without finding records

- **WHEN** the change has no findings directory
- **THEN** the existing whole-spec review scope is unchanged

### Requirement: Spec-less marker freshness

The change artifact digest SHALL include the effective `skip_specs` declaration. Archive authorization and adoption SHALL recheck that the change has either a spec file or `skip_specs: true` after the whole-spec record check. Adding, changing, or removing the marker MUST make an existing whole-spec record stale and MUST refuse archive or adoption until a new PASS exists.

#### Scenario: Marker removed after PASS

- **WHEN** a spec-less change has a current whole-spec PASS and its `skip_specs` marker is removed
- **THEN** the record is stale, archive is refused, and the refusal names the missing spec or marker

#### Scenario: Marker changes during adoption confirmation

- **WHEN** the marker changes or is removed while the adoption confirmation is open
- **THEN** no receipt is written and the re-verification refusal names the marker

#### Scenario: Spec-bearing change unchanged

- **WHEN** a change has a spec file
- **THEN** its digest and archive or adoption behavior are unchanged

### Requirement: Review run liveness

A review run is live only while the host review executor holds it (admitted, starting, or
retrying) or its admission is in flight from the current advance; its persisted `running` or
`blocked` status is not liveness. A pending run with no executor that waits behind a live
covering review is `waiting on <runId>`; one with no covering live review is `orphaned`.
`workflows status` SHALL name the review step's liveness.

#### Scenario: Live executor is reported

- **WHEN** the review scheduler holds a run's review attempt
- **THEN** `workflows status` reports the review step as `live` with the attempt count, and a start that the run fully covers reuses it

#### Scenario: Waiting run is not live

- **WHEN** a run's review executor returned early because a live review already covers its unit
- **THEN** `workflows status` reports `waiting on <coveringRunId>` and the waiting run is not itself live coverage

#### Scenario: Whole-scope and equal-coverage waiters are reported

- **WHEN** a whole-scope run waits behind a live review of the same change and phase, or a task or section run waits behind a live run with equal coverage
- **THEN** `workflows status` reports `waiting on <runId>` for that predecessor and the waiting run is not itself live coverage

#### Scenario: Orphaned run is reported

- **WHEN** a run is `interrupted` (or `blocked`) with a pending review step and no executor holds it
- **THEN** `workflows status` reports `orphaned` with the run's bounded reason, and no review record is synthesized

#### Scenario: Foreign live review still covers

- **WHEN** the live covering review belongs to another session
- **THEN** it counts as live coverage for the unit and the close treats the unit as waiting, not due

### Requirement: Live review coverage for starts

A `workflows start` for a review SHALL reuse a fully covering run only when that run is live, and
SHALL refuse a partial overlap only when an overlapping run is live; the refusal MUST name the live
run. An `interrupted` run of the same session, definition, and stable review key whose pending step is
the review step, whose review step carries no verdict evidence, and whose unit record does not name it
SHALL be resumed by the start instead of starting a fresh run, and the start SHALL return that run's
id. A stored `running` or `blocked` run with no live executor, or a non-resumable `interrupted` run,
MUST NOT refuse a start, and the start SHALL create a fresh run.

#### Scenario: Stale run does not refuse a start

- **WHEN** a review start overlaps only a stored `running` or `blocked` run with no live executor, or a non-resumable `interrupted` run
- **THEN** a fresh run starts instead of the `overlaps ... does not cover it completely` refusal

#### Scenario: Live partial overlap still refuses

- **WHEN** a section start overlaps a live review that covers only part of the section
- **THEN** the start is refused and the message names the live covering run

#### Scenario: Fully covered start reuses the live run

- **WHEN** a review start's coverage is fully covered by a live run
- **THEN** the existing run handle is returned and no second reviewer starts

#### Scenario: Interrupted same-key run is resumed

- **WHEN** a review start matches a resumable interrupted run of the same session, definition, stable review key, and with no verdict evidence on its pending review step
- **THEN** that run is resumed and its review dispatched instead of a fresh run

#### Scenario: Competing start returns the winner

- **WHEN** two starts race and the requested candidate moves before one takes the run lock, while the winner now holds live coverage for the unit
- **THEN** both callers receive the winner's run id, one run is persisted, and one provider activation starts; only no live covering or overlapping run creates a fresh one

#### Scenario: Interrupted other-session run starts fresh

- **WHEN** the only matching interrupted run belongs to another session
- **THEN** the start creates a fresh run

### Requirement: Duplicate review admission settlement

When the review scheduler rejects an admission because another live run already covers the
same unit (`duplicate` with a different run id), the rejected workflow run SHALL settle
`cancelled` with a reason naming the covering run, and MUST NOT stay `blocked` with an open
step. A run whose executor returns early because a live covering review exists is a waiter, not
a duplicate: it SHALL stay open and be re-advanced at the next close. A duplicate settlement
MUST NOT write a review record.

#### Scenario: Duplicate settles cancelled

- **WHEN** the scheduler returns a duplicate admission with another run id
- **THEN** the rejected run becomes `cancelled` and its reason names the covering run

#### Scenario: Waiter stays open

- **WHEN** the executor waits on a live covering review
- **THEN** the waiting run stays `blocked` with its review step open and is re-advanced at the next close

#### Scenario: Duplicate writes no record

- **WHEN** a duplicate admission is settled
- **THEN** no `PASS` or `ERROR` record is written for the rejected run

### Requirement: Review round settlement

A review verdict SHALL settle its unit at the digest it reviewed: the publishing run records the
verdict on its review step, and the engine MUST NOT start another reviewer for that unit while the
unit's reviewed digest and covered checked-task set still match the verdict's. A matching digest
`PASS` MUST NOT be re-reviewed. A settled verdict is not liveness.

#### Scenario: A lane verdict is historical

- **WHEN** a later write changes the worktree after a task or section verdict was published
- **THEN** the verdict still settles the unit at the digest its publishing run recorded, and only a changed covered checked-task set, a changed task text, or an explicit fresh round makes the unit due again

#### Scenario: Verdict settles its unit

- **WHEN** a review returns `FINDINGS` for the unit's current digest
- **THEN** the run records the verdict with its record path and digest, and no reviewer starts for that unit while the digest and the covered task set are unchanged

#### Scenario: Matching PASS is not re-reviewed

- **WHEN** the unit's current digest and coverage carry a `PASS` record that the step's contract accepts
- **THEN** the step settles from that record and no reviewer starts

#### Scenario: Section PASS reuses its covered approvals

- **WHEN** a section `PASS` record covers the unit's checked tasks and every covered task's committed portable approval matches
- **THEN** the step settles from the record without a new reviewer, and the check never requires an approval keyed by the section record id

#### Scenario: A settled verdict covers every session

- **WHEN** the settled verdict was published by another session's run
- **THEN** it settles the unit in the same way and no session starts a second reviewer for it

#### Scenario: A fallback record settles its run

- **WHEN** snapshot creation failed and the run published a `FINDINGS` or `PASS` record at its fallback digest
- **THEN** the next close settles the step from that record and starts no reviewer while the recorded digest and coverage are unchanged

#### Scenario: A later write keeps a task PASS historical

- **WHEN** a later task changes the worktree after an earlier task's `PASS`
- **THEN** the earlier `PASS` stays accepted as historical coverage, starts no round on its own, and the optional integration review covers the current worktree

### Requirement: Review round restart eligibility

A fresh review round SHALL be eligible only when a whole-scope unit's live reviewed digest differs
from the settled verdict's digest, the unit's covered checked-task set or task text changed, or a
`workflows start` explicitly requests that unit. A historical task or section `PASS` MUST NOT become
due because a later write changed the worktree. An attempt that ended without a verdict — interrupted
by a host restart, cancelled, or a failed start — MUST NOT count as a settled round. The next start
for that unit SHALL resume the interrupted verdict-less run when it is resumable; otherwise the next
close starts one fresh round and supersedes the predecessor. A published round is never resumed as
verdict-less, even when the crash left the run file unstamped.

When `reviewAutostart` is false, eligibility still follows the digest and coverage above, but the
engine starts no round automatically: the due unit is reported with its explicit start command.
#### Scenario: Changed whole-scope digest starts one round

- **WHEN** a whole-scope unit's reviewed worktree or change artifacts change after a settled verdict and `reviewAutostart` is true
- **THEN** the next close starts exactly one round for the unit at the new digest

#### Scenario: Changed coverage starts one round

- **WHEN** a checked task is added to a section unit after its settled verdict without changing the change-artifact digest and `reviewAutostart` is true
- **THEN** the unit is reviewed again because its covered task set changed

#### Scenario: Explicit start begins a fresh round

- **WHEN** a user or the model calls `workflows start` for a unit settled on `FINDINGS` or a terminal `ERROR`
- **THEN** one round starts for that unit and no automatic path is required; a unit settled on a matching `PASS` still reuses that record instead of re-reviewing it

#### Scenario: An explicit start settles after its verdict

- **WHEN** an explicit `workflows start` publishes its verdict and the turn closes again without another explicit request
- **THEN** the normal settlement applies: no reviewer starts, and a non-`PASS` verdict refuses the close with its diagnostic

#### Scenario: Verdict-less attempt is not settled

- **WHEN** a review run was interrupted, cancelled, or failed to start before any verdict and `reviewAutostart` is true
- **THEN** its unit stays eligible; the next start resumes it when resumable, otherwise the next close starts one fresh round and supersedes the predecessor; when `reviewAutostart` is false the unit stays due and the close names its explicit start

#### Scenario: Verdict-less run resumes in place

- **WHEN** the next start targets the unit of a resumable interrupted verdict-less run
- **THEN** the run continues at its pending review step with the same id; it uses the prior thread when a valid entry exists and the provider accepts it, otherwise a fresh thread

#### Scenario: Published round is not resumed

- **WHEN** an interrupted run's unit record names it as the publisher and its step still carries that verdict
- **THEN** the candidate is not resumed; the recovery classes apply (a PASS approves its unit, a settling non-PASS holds it without approval, a retryable ERROR stays eligible), and a changed digest or an explicit fresh round starts a new round

### Requirement: Settled verdict surfacing

A `FINDINGS` or terminal `ERROR` settled at the unit's current digest SHALL keep the unit due and the
close unapproved. The refusal MUST name the verdict, the reviewed digest, the record, and the
explicit fresh-round action, and the close MUST NOT start a reviewer for it. Its delivery SHALL obey
the per-turn review delivery bound: after the bound the turn MAY end while the unit stays due. A run
that only has a pending review step with no executor MUST NOT make the waiting close.

#### Scenario: FINDINGS surfaces with the next action

- **WHEN** the close evaluates a unit settled on `FINDINGS` at its current digest
- **THEN** the close stays unapproved, the text names the verdict, digest, and record, and it offers fixing the findings or starting a fresh round explicitly

#### Scenario: ERROR surfaces with its failure class

- **WHEN** the close evaluates a unit settled on a terminal `ERROR` at its current digest
- **THEN** the close stays unapproved and the text names the failure class and the explicit fresh-round action

#### Scenario: A blocked run is not live coverage

- **WHEN** a review run's review step is pending and no executor holds it and it waits on no live covering review
- **THEN** the close does not treat that run as a live review and does not become a silent waiting close because of it

#### Scenario: A foreign verdict refuses the close without a local run

- **WHEN** another session published the settled non-`PASS` verdict and this session's close owns no review run for the unit
- **THEN** the close stays unapproved with the verdict, digest, record, and explicit action, and no reviewer starts

#### Scenario: A settled verdict starts no reviewer

- **WHEN** the close evaluated a unit settled at its current digest
- **THEN** no reviewer child starts for that unit until the digest or coverage changes or a fresh round is explicitly requested

### Requirement: Early lane-assignment steer

The engine SHALL evaluate the owned lane-assignment gate at the first task tick of a root implementation turn that a successful `write`/`edit` observation attributes to the turn and the host retains beyond its bounded buffer, before the turn close, and SHALL steer at most once for that turn. A task checked only through a shell command retains no such tick, so it is not this trigger and the close gate keeps its existing evidence. The turn-close evaluation SHALL remain unchanged. The early evaluation SHALL reuse the close gate's evidence, payload, and session assignments but MUST NOT prune lane decisions or the persisted note, SHALL NOT run for a subagent turn, and SHALL NOT hold or block the turn.

#### Scenario: Early steer before the close

- **WHEN** the owned lane-assignment gate refuses at a root turn's first checked task
- **THEN** the engine steers with that gate's payload at the next pre-step, before the close, and the turn continues running

#### Scenario: One early steer per turn

- **WHEN** the early steer has already been sent for a turn
- **THEN** later ticks in the same turn send no second early steer, and the close gate still evaluates

#### Scenario: Retained tick survives observation eviction

- **WHEN** the turn's tick is older than the bounded observation buffer by the time the next pre-step runs
- **THEN** the retained tick still triggers the early evaluation, and a steer is sent only if the owned gate still refuses

#### Scenario: Early evaluation preserves close evidence

- **WHEN** the early evaluation runs while a current note covers a completed lane
- **THEN** the early evaluation does not prune the lane decision or delete the note, and the close-time progress gate still allows the turn

#### Scenario: Mixed ownership stays silent

- **WHEN** the unassigned lanes include one without owned paths
- **THEN** the owned gate fails open, no early steer is sent, and the turn continues

#### Scenario: No tick, no early steer

- **WHEN** a turn changes implementation files but checks no task
- **THEN** the early steer is not sent, and the close gate keeps its existing evidence

#### Scenario: A shell-only tick stays silent

- **WHEN** a root turn checks a task only through a shell command, so the turn retains no `write`/`edit` tick
- **THEN** no early steer is sent, and the close gate keeps its existing evidence

#### Scenario: Subagent turn is silent

- **WHEN** a subagent turn checks a task or changes implementation files
- **THEN** no early steer is sent

#### Scenario: A stopped turn sends nothing

- **WHEN** the turn aborts before the steered message is claimed
- **THEN** the engine removes the message from the inbox and sends no further early steer for that turn

#### Scenario: Fail open on an unreadable plan

- **WHEN** the plan is unreadable, the parity report is uncertified, or the evaluation throws
- **THEN** no early steer is sent and the turn continues

#### Scenario: A rejected evaluation continues the turn

- **WHEN** the early evaluation rejects
- **THEN** the listener records the error, sends no steer, and the pre-step continues exactly once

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

### Requirement: Forwarded review settlement notice

When the engine used caller delivery, it SHALL deliver exactly one settlement notice per published review activation: the review answer for a completed activation; the actual stop reason, any supplied diagnostic, and any available partial reviewer text for a fulfilled non-completed one; and a generic error notice with stop reason `error` for a rejected one. The summary SHALL name the rule, change, and unit.

#### Scenario: Verdict notice wakes an idle session

- **WHEN** a quiet-display review settles with a verdict while the delegating session is idle
- **THEN** one settlement notice carrying the answer is delivered and the session starts its next turn

#### Scenario: Non-completed result keeps its text and reason

- **WHEN** a published activation settles non-completed with partial reviewer text and a supplied diagnostic
- **THEN** one error notice names the review and carries the partial text, the actual stop reason, and the diagnostic

#### Scenario: Rejected activation gets a generic error notice

- **WHEN** a published activation's result rejects with a bare value or an ordinary error
- **THEN** one generic error notice with stop reason `error` is delivered, that notice carries no raw exception text, and the original rejection is rethrown unchanged

#### Scenario: Retried attempt notifies per activation

- **WHEN** a published attempt fails and the scheduler retries the run, and the retry completes
- **THEN** the session receives one notice for the failed activation and one for the successful one, matching what parent delivery would have delivered for each activation

### Requirement: Notice failure is contained

A forwarded-notice delivery failure MUST be logged and MUST NOT change the review's record, verdict, or failure classification, and for a rejected activation the original rejection SHALL still propagate to the classifier.

#### Scenario: Verdict delivery throws

- **WHEN** delivering a verdict notice throws
- **THEN** the failure is logged, the review's verdict and record are unchanged, and the review step settles normally

#### Scenario: Error delivery throws

- **WHEN** delivering an error notice for a rejected activation throws
- **THEN** the failure is logged and the original provider rejection, not the delivery failure, reaches the workflow classifier

### Requirement: Quiet display is gated on teardown safety

The forwarder SHALL deliver only to a live, active session and MUST NOT start a turn during a descendant drain. The gate SHALL apply to every configuration: when the runtime lacks a proven drain-safe wake, an explicit `reviewDisplay: 'quiet'` SHALL resolve to parent delivery before the activation starts.

#### Scenario: Drain probe starts no turn

- **WHEN** a review settles during a descendant drain while the parent stays registered and its activation signal is not aborted
- **THEN** no new turn starts and the notice is delivered without a wake or is dropped

#### Scenario: Explicit quiet falls back

- **WHEN** a profile patch sets `reviewDisplay: 'quiet'` on a runtime without a proven drain-safe wake
- **THEN** the activation uses parent delivery, the service sends the notice, one catalog row appears, and the engine forwards none

### Requirement: Probe evidence is bound to the running host

The plugin SHALL bind the probe evidence to the running host's profile context: it SHALL read `installAnchor` from the host's `profileContext` service and resolve the adjacent DSH manifest. An absent context, an unreadable or foreign manifest, or a different version MUST resolve to parent delivery, and the shell environment MUST NOT decide this.

#### Scenario: Host identity comes from the profile context

- **WHEN** the host's `profileContext` identifies a proven version while a stale `DSH_INSTALL_DIR` names another version
- **THEN** the environment is ignored and the effective mode follows the host: an external review with a resolved quiet request uses caller delivery, and an explicit `parent` request or an in-process provider keeps parent delivery

#### Scenario: Unreadable identity stays parent

- **WHEN** the profile context is absent or its adjacent manifest is unreadable or names another package
- **THEN** an explicit `quiet` resolves to parent delivery and the service owns the notice

### Requirement: Quiet needs the probed version and a passing probe

The owner default SHALL become `quiet` only when the host version equals the probed version and the probe outcome is passing. A matching version with a failed probe MUST keep parent delivery.

#### Scenario: Probed version with a passing probe enables quiet

- **WHEN** the profile context reports the probed version, the probe passed, the target is an external provider, and a quiet request resolves
- **THEN** the effective mode is quiet and the activation uses caller delivery

#### Scenario: Explicit parent stays parent on a proven host

- **WHEN** a profile patch sets `reviewDisplay: 'parent'` on the probed version with a passing probe
- **THEN** the activation uses parent delivery, the service sends the notice, and one `delegation:<rule>` catalog row appears

#### Scenario: Matching version with a failed probe stays parent

- **WHEN** the profile context reports the probed version but the probe outcome failed
- **THEN** an explicit `quiet` resolves to parent delivery and the service owns the notice

#### Scenario: A later host upgrade needs a new probe

- **WHEN** the same plugin build runs on a newer supported host whose version was never probed
- **THEN** quiet stays disabled until a probe for that version passes

### Requirement: Load-time adoption of a stranded review

On the first eligible event after a host load, the host SHALL adopt each stranded review run that is
resumable, verdict-less, interrupted with the host-ended reason, and either an explicit round or an
automatic round while `reviewAutostart` is enabled. An eligible event is one from the run's owning
session that establishes a live turn and its cancellation state — a pre-step, a tool result while a
live turn is known, or the turn close — and an event that cannot establish the live turn leaves the
attempt available for the next one. Candidates are considered newest first, one unit gets one winner,
a rejected newer candidate does not consume the unit, and a stranded run whose change is archived is
settled cancelled once instead of adopted. It SHALL re-dispatch the run through the resume seam under
the run lock, keep its run id, recheck the selection and live coverage, and MUST NOT create a second
run for the unit.

#### Scenario: A reloaded host adopts the stranded round

- **WHEN** the host loads with an interrupted, verdict-less review run whose review step is pending
- **THEN** its first eligible event from the owning session re-dispatches that run once, and the gate sees a live review without a user start

#### Scenario: A tool result before any live turn leaves the attempt

- **WHEN** the first event after the load is a tool result and no pre-step has established the live owning turn
- **THEN** the adoption waits for the next eligible event instead of resuming on an unverified turn

#### Scenario: An archived change is settled, not adopted

- **WHEN** a stranded run's change is archived
- **THEN** the run is settled cancelled once with no reviewer activation

#### Scenario: Excluded interruptions start nothing

- **WHEN** the run was interrupted because its session ended, or it is an automatic round while `reviewAutostart` is disabled
- **THEN** the adoption starts zero reviewers

#### Scenario: Adoption refuses a fresh run

- **WHEN** the stranded run no longer matches the current selection or live coverage
- **THEN** the adoption attempt ends without creating a run, and the next start path decides

### Requirement: Adoption ownership and cancellation

Adoption SHALL be bound to the run's owning session and a live turn of the owning agent, and, while
that turn runs, its cancellation state. A watcher event carrying only an attributed session id SHALL
leave the attempt available, and another session's event MUST NOT consume it. A user stop during the
lock wait MUST prevent the resume write and the dispatch and leave the authenticated run
`interrupted`. The pass is bounded to one attempt per run per load.

#### Scenario: Another session cannot adopt the round

- **WHEN** session B emits the workspace's first event while the interrupted run belongs to session A
- **THEN** B consumes no attempt, and A's later adoption succeeds only while its run is still resumable

#### Scenario: A watcher event alone does not adopt

- **WHEN** a filesystem event carries only the owning session's attributed id while that session has no live turn
- **THEN** the attempt stays available until the owner's next live turn

#### Scenario: A run cancelled before load stays cancelled

- **WHEN** the run was cancelled by the user before the load
- **THEN** the adoption makes no resume write, starts no reviewer, and leaves the run `cancelled`

#### Scenario: A stop during the lock wait leaves the run interrupted

- **WHEN** the owning turn stops while adoption of an interrupted run waits for the run lock
- **THEN** the adoption makes no resume write, starts no reviewer, and leaves the authenticated run `interrupted`

### Requirement: Ordinary starts outrank adoption

An ordinary same-unit start SHALL keep precedence over deferred adoption: its fallback and cleanup
may cancel the interrupted predecessor, and adoption then proceeds only while the run is still
resumable.

#### Scenario: An ordinary start wins over adoption

- **WHEN** a same-unit start runs for the stranded unit before its owner's adoption event
- **THEN** that start (with its fallback and cleanup) decides the unit, and adoption cancels nothing of its own

### Requirement: Interrupted review run resume

A review start SHALL resume an interrupted run of the same session, definition, and stable review
key when its pending step is the review step, that step carries no verdict evidence, and the unit's
authoritative record does not name it as publisher, dispatching the review on that run and returning
its id. The resumed run SHALL keep its id, pending step, unit key, and selection.

#### Scenario: Same-key interrupted run resumes

- **WHEN** a review start targets a unit whose matching interrupted run belongs to the same session and definition, uses the same stable review key, has the review step as its pending step, that step carries no verdict evidence, and no authoritative record names that run
- **THEN** that run is resumed, its review is dispatched, and the start returns its existing run id with no second run

#### Scenario: Interrupted publisher after record replacement is not resumed

- **WHEN** an interrupted run's review step still carries its own verdict record and a successor has since replaced the shared unit record
- **THEN** the run is not resumed as verdict-less and the start creates a fresh run

#### Scenario: Resume writes no verdict

- **WHEN** an interrupted run is resumed
- **THEN** no `PASS`, `FINDINGS`, or `ERROR` record is written by the resume itself

#### Scenario: Same thread when the entry is valid

- **WHEN** the resumed run prepares its snapshot and a valid thread entry exists
- **THEN** the entry is restored into the rebuilt snapshot and the provider resumes the prior conversation

#### Scenario: Fresh thread when the entry is missing

- **WHEN** the resumed run prepares its snapshot and the thread entry is absent or unusable, or the provider rejects the resume
- **THEN** the provider starts a fresh thread, the run id is still the resumed run, and no prior conversation is claimed

### Requirement: Review resume selection

A resumed section or task run SHALL rebind its review selection to the start's current context under
the run lifecycle lock, including the current covered checked tasks refreshed from the current tasks
plan. A selection whose stable review key differs SHALL NOT be resumed. When the refreshed selection
has no eligible unit, an automatic start SHALL skip it; an explicit start keeps the empty-section
diagnostic.

#### Scenario: Added checked task is reviewed

- **WHEN** a task is checked after the interrupted run's last selection and the unit key is unchanged
- **THEN** the resumed run reviews the current covered set, including the added task

#### Scenario: Coverage changes while the lock waits

- **WHEN** a task is checked while the start waits for the run lifecycle lock
- **THEN** the refreshed selection includes it and the exact ids sent to review are the post-lock coverage, or the start falls back if the key changed

#### Scenario: Last checked task disappears while the lock waits

- **WHEN** the last checked task of the section is unchecked while the start waits for the lock
- **THEN** an automatic start skips the now-empty unit and continues with other due units, and an explicit start keeps the empty-section diagnostic; neither activates a reviewer for it

#### Scenario: Removed checked task is not reviewed

- **WHEN** a previously covered task is unchecked before the resume and another checked task remains
- **THEN** the resumed run's selection no longer includes it and the review dispatches on the current set

#### Scenario: Different unit key falls back

- **WHEN** the start's selection yields a different stable review key than the candidate's
- **THEN** the candidate is not resumed and the start creates a fresh run

### Requirement: Review resume live overlap

A resumed selection refreshed under the run lock SHALL be checked against live coverage before the
resume commits: a fully covering live run SHALL be returned, a live partial overlap SHALL be refused
naming that run, and the candidate SHALL stay interrupted. A stale original selection SHALL NOT
authorize the resume.

#### Scenario: Refreshed overlap is refused

- **WHEN** a live per-task review's task moves into the section while the start waits for the lock
- **THEN** the start refuses the resume, names that live run, and leaves the candidate interrupted

#### Scenario: Refreshed full coverage returns the winner

- **WHEN** the refreshed ids are fully covered by a live run
- **THEN** the start returns that run's id and commits no resume

### Requirement: Review resume step selection

The resumed run SHALL advance the review step selected by the matcher, not an earlier step that is
open in definition order. A persisted branch SHALL win over the definition-order first pending step.

#### Scenario: Branch-selected review advances

- **WHEN** a persisted branch selects the review step that follows an open join in definition order
- **THEN** the resume activates the reviewer once on the selected review step and does not stop at the join

### Requirement: Awaiting trigger review starts

The tool start, the close's due-unit dispatch, the watcher/trigger start, and the pre-execute command
start SHALL use the same resume decision. A trigger start SHALL await the locked resume or fresh-run
commit before recording its outcome and consuming its dedupe key.

#### Scenario: Close dispatches the existing run

- **WHEN** a close dispatches a due unit after a restart and a resumable interrupted run exists
- **THEN** it dispatches that run's id and starts no second run

#### Scenario: Watcher dispatches the existing run

- **WHEN** the tasks.md watcher resolves a unit whose interrupted run is resumable
- **THEN** the awaited start returns the existing run id before the trigger outcome is recorded

#### Scenario: Pre-execute command resumes the interrupted run

- **WHEN** a matching command triggers a whole-scope review after a restart and a resumable interrupted run exists
- **THEN** the pre-execute start returns the interrupted run's id and creates no second run

#### Scenario: Candidate moves while the trigger waits

- **WHEN** the candidate is cancelled or settled while the trigger waits for its run lock
- **THEN** the trigger start rechecks live coverage: a covering winner is returned, a live partial overlap is refused, and a fresh run is created and its outcome recorded once only when no live run covers or overlaps

#### Scenario: Resumed trigger survives a second restart

- **WHEN** a trigger resumes an existing run and the host restarts again before the next event
- **THEN** the trigger identity accepted by the resume is restored from the run and a replay of the same event is suppressed

### Requirement: Review start identity and cancellation binding

A resume SHALL compare the run's recorded review rule and store with the selected step before accepting
it, and MUST NOT resume a run whose recorded identity differs. A run that recorded no identity is
accepted only while its recorded definition version equals the selected version; a version change
without a recorded identity is unverifiable and does not resume. An attempt's existing publication
SHALL be reconciled at the selected store during startup and at the run's recorded store under the
resume lock, so a round published under an earlier store is never resumed as verdict-less; a store
move across the record-before-run-file window leaves the run interrupted for a manual resume (recorded
as scheduled work, not a silent verdict-less resume).

A review start SHALL bind the originating turn's cancellation before admission. A watcher event with
no live turn binding while the owning session may be executing a turn SHALL leave its review due with
the trigger key unconsumed, while the edit is still journaled and the due work reconciled. A
signal-less model or pre-execute start SHALL bind the journaled open turn; with no turn binding at all
it SHALL start no review while the owning session may be executing a turn, and an idle session keeps
its previous external-edit start behavior. A model start whose session was disposed and recreated while
it waited for admission MUST NOT write the run or dispatch the reviewer.

#### Scenario: Recorded rule or store mismatch falls back

- **WHEN** an interrupted run's recorded review rule or store differs from the selected step
- **THEN** the run is not resumed and the start creates a fresh run

#### Scenario: Publication under the original store blocks resume

- **WHEN** the attempt's publication was written under the store the run recorded and the selected step's store has moved
- **THEN** the run is not resumed as verdict-less

#### Scenario: Unbound watcher start stays due

- **WHEN** the tasks.md watcher observes a review change while the owning session may be executing a turn and neither a live turn nor a journaled open boundary exists
- **THEN** the edit is journaled, the due work is reconciled, the trigger key stays unconsumed, and no review starts until an owner event supplies cancellation

#### Scenario: Signal-less start binds the journaled turn

- **WHEN** a model or pre-execute review start has no execution signal and no cached turn but the journal names an open turn
- **THEN** the start binds that turn before admission and a user stop during the lock wait prevents the resume write and the reviewer

#### Scenario: A start with no turn binding starts nothing while the owner may be executing

- **WHEN** a review start has no execution signal, no cached turn, and no journaled open turn while the owning session may be executing a turn
- **THEN** it creates no run and leaves the review due

#### Scenario: An idle session keeps its external-edit start

- **WHEN** a review start has no turn binding and the owning session is idle
- **THEN** the previous external-edit start behavior applies and the review may start

#### Scenario: Disposed session invalidates a waiting start

- **WHEN** a model review start waits for admission while its session is disposed and recreated
- **THEN** the stale start writes no run and dispatches no reviewer

### Requirement: Unconsumed explicit review retry

An interrupted run with an unconsumed explicit review request SHALL be resumed for its unit even when
an older settled record occupies the unit path; the automatic close and trigger SHALL consult it
before suppressing the unit on the older verdict. A resume SHALL preserve that unconsumed request
when it rebinds coverage. A close with only the older verdict starts nothing.

#### Scenario: Explicit retry is resumed once

- **WHEN** an older settled record occupies the unit path and an interrupted run with an unconsumed explicit review request matches the unit
- **THEN** the first close resumes that run exactly once and starts no second run

#### Scenario: Automatic resume preserves the explicit request

- **WHEN** the close resumes an interrupted unconsumed explicit round against an older `FINDINGS` or terminal `ERROR` and rebinds its coverage without an explicit flag in the start selection
- **THEN** the provider activates once for that run and the following close does not repeat it

### Requirement: Matching PASS settles explicit retry

An unconsumed explicit retry SHALL settle from a matching PASS at the unit's digest and coverage
without activating a reviewer. Only an older `FINDINGS` or terminal `ERROR` resumes the retry with
one activation.

#### Scenario: Matching pass uses no reviewer

- **WHEN** an unconsumed explicit retry finds a matching PASS at the unit's digest and coverage
- **THEN** the unit settles from that PASS with zero provider activations

#### Scenario: Non-pass retry activates once

- **WHEN** an unconsumed explicit retry finds an older `FINDINGS` or terminal `ERROR`
- **THEN** the resumed run activates the provider once and publishes its verdict

#### Scenario: Older verdict alone starts nothing

- **WHEN** only the older settled verdict exists for the unit
- **THEN** the close starts no reviewer and the unit waits for a changed digest or an explicit fresh round

### Requirement: Review resume fallback

When no candidate is resumable, the review start SHALL create a fresh run as today. A run whose unit's
authoritative record names it as publisher MUST NOT be resumed; an explicit retry gets a fresh run id.
The restart cleanup SHALL settle a non-resumable predecessor `cancelled` with its bounded restart
reason and MUST NOT publish a record.

#### Scenario: Other session falls back

- **WHEN** the only matching interrupted run belongs to another session
- **THEN** the start creates a fresh run and the predecessor is not resumed

#### Scenario: Published round is not resumed

- **WHEN** the unit's authoritative record names the candidate as its publishing run, or the pending review step still carries its verdict evidence
- **THEN** the candidate is not resumed; the publication's effect follows the recovery classes: an accepted PASS approves its covered unit, a settling non-PASS holds it without approval, and a retryable ERROR allows another attempt at the same digest; an explicit fresh round gets a fresh run id

#### Scenario: Retryable error keeps the unit retryable

- **WHEN** the record naming the candidate is a start, transport, or discarded-input `ERROR`
- **THEN** the candidate is not resumed in place, but the unit keeps retry eligibility at the same digest and a new attempt may start

#### Scenario: Same-section predecessor is cleaned up

- **WHEN** a non-resumable predecessor uses the same stable section key but its stored covered tasks and the fresh selection are disjoint
- **THEN** the restart cleanup still settles that predecessor `cancelled` with the bounded reason and publishes no record

#### Scenario: Cancelled predecessor is not revived

- **WHEN** the candidate was cancelled or settled between the start's read and its run lock
- **THEN** the start rechecks live coverage: a fully covering live run's id is returned, a live partial overlap is refused, and a fresh run is created only when no live run covers or overlaps

#### Scenario: Fallback publishes no record

- **WHEN** the restart cleanup settles a non-resumable predecessor `cancelled`
- **THEN** the run carries the bounded restart reason and no review record is written

### Requirement: Review attempt thread evidence

The local review record MAY carry `threadId` and a `threadReuse` value of `resumed`, `created`, or
`inferred`. `resumed` and `created` SHALL be written only from attempt-specific provider evidence; a
best-effort map comparison SHALL be recorded as `inferred` or omitted. A later cleanup of an unused
checkout SHALL NOT replace a unit entry saved from a newer attempt. The portable approval schema MUST
NOT change.

#### Scenario: Confirmed thread evidence

- **WHEN** the provider reports the attempt's thread id and reuse value
- **THEN** the local record carries them as confirmed and the portable approval is unchanged

#### Scenario: Inferred from the map

- **WHEN** only the durable map is available and its entry is unchanged or absent
- **THEN** the record marks the value `inferred` or omits it and never claims `resumed`

#### Scenario: Failed map write never becomes a claim

- **WHEN** a resume is rejected, a new thread is used, and the map write fails
- **THEN** the record uses the trusted metadata when the activation supplies it (for example `created`), and marks `inferred` or omits the fields only when no trusted metadata exists; it never claims the old thread as resumed

#### Scenario: Thread entry survives settlement

- **WHEN** a review attempt settles and its settlement baseline is known
- **THEN** its unit's thread entry is merged into the durable map before the snapshot is discarded

#### Scenario: Live fallback merges its entry

- **WHEN** snapshot creation fails, the settlement baseline is known, and the live review publishes
- **THEN** the unit entry from the attempt's actual working directory is merged into the durable map

#### Scenario: Unknown baseline keeps the verdict and the map

- **WHEN** the durable review-thread map cannot be read during preparation and the live review publishes
- **THEN** the verdict is published with an unknown settlement baseline and the existing durable entry is not overwritten

### Requirement: Review thread cleanup ordering

The snapshot lease SHALL record the unit's durable settlement sequence when the checkout is prepared.
Cleanup SHALL merge a checkout's thread entry only when no newer settlement has advanced the durable
sequence; a newer checkout thread SHALL survive, and an older one SHALL NOT replace it. The merge
SHALL use the attempt's actual review directory.

#### Scenario: Stale checkout cannot overwrite

- **WHEN** a resumed run's live attempt saves thread X and a leftover checkout still holds thread Y
- **THEN** cleanup of that unused checkout does not replace X in the durable map

#### Scenario: Newer checkout survives a crash

- **WHEN** the provider creates a new thread after the last durable settlement and the host crashes before saving it
- **THEN** cleanup of that checkout merges the newer thread instead of discarding it

### Requirement: Review thread metadata forwarding

The workflow runner SHALL forward attempt-specific thread metadata (id and reuse) from the host
adapter when the activation exposes it; a runtime that exposes neither field keeps the record's
inferred-or-omitted behavior. Trusted metadata is recorded as confirmed even when the best-effort
map write failed. The portable approval MUST NOT change.

#### Scenario: Host adapter forwards confirmed metadata

- **WHEN** an activation exposes the attempt's thread id and reuse value
- **THEN** the workflow runner result carries them and the local record records them as confirmed

#### Scenario: Runtime without metadata stays inferred

- **WHEN** the activation exposes neither field
- **THEN** the record marks the value `inferred` or omits it and the portable approval is unchanged

### Requirement: Trigger identity retention

A trigger-driven resume SHALL retain every still-applicable trigger identity accepted by the run,
including the run's original scalar dedupe key, under the existing dedupe retention rules; a later
restart SHALL restore all of them so a replay of any accepted event is suppressed. Seeding and release
SHALL use the same accepted identity set; a cancelled or failed run SHALL release every accepted
identity.

#### Scenario: Both identities survive a restart

- **WHEN** event A created the run and event B resumed it, and the host restarts again
- **THEN** a replay of A and a replay of B are both suppressed

#### Scenario: Older scalar key is retained

- **WHEN** the run had an original dedupe key and a resume adds a new trigger identity
- **THEN** both are restored after the restart

#### Scenario: Cancellation releases every identity

- **WHEN** event A created the run, event B resumed it, and the run is then cancelled
- **THEN** B is eligible again in the same session without another restart

### Requirement: Stable review key capture

The stable review key used by the resume matcher SHALL be the key captured on the run when it
started; a run without a captured key is resumable only when its recorded definition version matches
the loaded definition. A version change that makes the original key unverifiable SHALL fall back to
a fresh run.

#### Scenario: Captured key prevents cross-unit resume

- **WHEN** a new definition version keeps the same ids and step id but changes the whole-review phase
- **THEN** the matcher uses the run's captured key and does not resume it for the new unit

#### Scenario: Unverifiable key falls back

- **WHEN** the run has no captured key and its recorded definition version differs from the loaded one
- **THEN** it is not resumed and the start creates a fresh run
