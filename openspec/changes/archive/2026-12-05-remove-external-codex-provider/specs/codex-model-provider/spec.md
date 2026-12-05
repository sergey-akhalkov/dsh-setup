# Spec Delta — codex-model-provider

## MODIFIED Requirements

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
