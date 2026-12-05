# codex-model-provider Specification

## Purpose
Provides an internal DSH LLM route backed by the Codex CLI app-server, so a native local subagent
can run Codex while DSH keeps its native status, metrics, and conversation surface.

## Requirements

### Requirement: Hidden exact model route

The adapter SHALL register the `codex-cli` provider with no public model catalog entry and SHALL
resolve the exact provider/model route selected for the visible child, including the documented
default sentinel when the row leaves the model unset. The root Session model picker and `/model`
SHALL NOT show Codex.

#### Scenario: Child route resolves

- **WHEN** the visible child starts with the `codex-cli` provider and a Codex model id
- **THEN** the adapter resolves that exact route even though it advertises no public model

#### Scenario: Default row route

- **WHEN** the row leaves `model` and `reasoningEffort` unset
- **THEN** the child uses the documented `codex-default` sentinel and does not inherit the parent's
  DSH reasoning effort

#### Scenario: Root picker is unchanged

- **WHEN** an ordinary Session loads its model directory
- **THEN** no Codex provider or model entry is offered

### Requirement: Codex CLI execution and authentication

The adapter SHALL run the pinned `codex app-server --stdio` through the user's existing Codex login,
with the fixed read-only sandbox and no direct OpenAI API call. It MUST NOT copy credentials or
require an API key.

#### Scenario: Existing login is used

- **WHEN** the adapter runs a turn
- **THEN** the Codex CLI uses the configured `~/.codex` authentication and no API key or copied token
  is read by the adapter

#### Scenario: Read-only sandbox

- **WHEN** the visible child runs
- **THEN** Codex executes with its read-only sandbox and the adapter adds no workspace-write route

### Requirement: Assistant stream projection

The adapter SHALL project Codex assistant messages, command executions, file changes, and reasoning
into one readable reasoning stream for the child and SHALL emit the selected final answer as the text
block. It MUST NOT emit tool-call chunks. The final answer MUST be the latest final answer when one
was observed, otherwise the latest partial answer, otherwise the latest unphased answer; a blank
selected answer MUST fail the turn.

#### Scenario: Visible work is readable

- **WHEN** Codex runs commands or changes files
- **THEN** the child transcript shows them as reasoning and ends with the final answer as the text block

#### Scenario: Result is the answer only

- **WHEN** a Codex turn completes
- **THEN** the review runner's text and the settlement notice carry the selected final answer only, while the child's last assistant message keeps the transcript as a reasoning block

#### Scenario: No tool-call chunks

- **WHEN** the adapter streams a turn
- **THEN** it emits reasoning, text, and optional usage chunks only, so DSH does not execute Codex actions as DSH tools

#### Scenario: Blank selected answer

- **WHEN** the selected final, partial, or unphased answer is blank
- **THEN** the turn fails instead of returning an empty answer

### Requirement: Usage and native metrics

The adapter SHALL emit DSH token usage when the app-server reports it. It MUST NOT invent token
counts. The child's running/completed status and duration come from the native Agent/Session and
remain available when usage is absent.

#### Scenario: Usage is reported

- **WHEN** the app-server reports token usage for the turn
- **THEN** the child's token usage projection and catalog row show the reported counts

#### Scenario: Usage is absent

- **WHEN** the app-server reports no usable usage
- **THEN** the child still shows native status and duration, and the transcript is unchanged

### Requirement: One turn per request, no retry duplication

The adapter SHALL map one DSH model request to at most one Codex turn and SHALL disable automatic
adapter retries. A failed turn MUST surface as the child's failed turn.

#### Scenario: Failed turn is not retried

- **WHEN** the Codex turn fails
- **THEN** the child turn reports the failure and no second Codex turn starts for the same request

### Requirement: Cancellation and disposal

The adapter SHALL treat the model request's abort signal as authoritative: it MUST interrupt or
dispose the active app-server and MUST leave no child process after the stream settles.

#### Scenario: Stop aborts the turn

- **WHEN** the child's Stop or cancellation aborts the model request
- **THEN** the adapter interrupts the Codex turn, disposes the process, and finishes the stream as
  aborted

### Requirement: Thread persistence and cold resume

The adapter SHALL persist the visible child's Codex thread reference keyed by that child's Session and
SHALL resume it for a later request when the model, effort, the child's effective working directory,
and sandbox match. A missing or mismatched stored entry MUST start a fresh persistent thread and MUST
NOT resume another child's thread. A live resume or protocol failure MUST fail the turn.

#### Scenario: Follow-up resumes

- **WHEN** a follow-up request targets the same visible child and the stored thread is usable
- **THEN** the adapter resumes that thread and runs the new turn

#### Scenario: Missing thread starts fresh

- **WHEN** the stored thread is missing or mismatched
- **THEN** the adapter starts a new persistent thread for that child and records its id

#### Scenario: Live resume fails

- **WHEN** the stored thread exists but a live resume or protocol step fails
- **THEN** the turn fails with a safe diagnostic and does not silently start a fresh thread

### Requirement: Failure diagnostics and no silent fallback

The adapter SHALL fail a turn with a safe diagnostic when the CLI is missing, authentication fails,
the model or effort is invalid, the protocol or process fails, or a live thread resume fails. It MUST
NOT silently fall back to the external provider or another Codex version.

#### Scenario: Not logged in

- **WHEN** the app-server returns an authentication failure
- **THEN** the child turn fails with the existing login remedy and no external fallback starts

#### Scenario: Protocol failure

- **WHEN** the app-server protocol or process fails
- **THEN** the child turn fails with a safe diagnostic, the process is disposed, and no retry starts

### Requirement: Sensitive data and no credential logs

The adapter and its thread store MUST NOT write credentials, API keys, tokens, or prompt text. The
durable child transcript MAY contain command output or file content, and the documentation MUST name
that sensitivity.

#### Scenario: Thread store has no secrets

- **WHEN** the adapter persists a thread reference
- **THEN** the record contains only the thread id, cwd, sandbox, model, effort, and timestamp

#### Scenario: Transcript sensitivity is documented

- **WHEN** the operator reads the Codex plugin documentation
- **THEN** it states that the visible child's durable transcript can contain sensitive command or file
  content and that no credential is added by the adapter
