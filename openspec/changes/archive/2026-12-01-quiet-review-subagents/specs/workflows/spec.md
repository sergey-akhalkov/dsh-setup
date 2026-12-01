# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
