## MODIFIED Requirements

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
that source is enabled. `change-intake` SHALL be contributed by `@dsh-setup/plugin-openspec`. The review
definitions are the built-in process, not product-specific content: a new product-specific definition
MUST NOT be added without its own delta, and a contributed definition MUST run from the generic schema
and MUST NOT require a new id-specific engine behavior.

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
