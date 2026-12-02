# Spec Delta

## MODIFIED Requirements

### Requirement: Visible Codex subagent

The fork SHALL register a `codex_subagent` tool that starts a native local spawn child whose model
route is the internal `codex-cli` adapter and returns the child's name, so the run is cataloged as a
continuable local child. The child's answer MUST arrive as the native settlement notice; the tool
MUST NOT use the external `codex-subagent` provider for the visible run and MUST NOT call the OpenAI
API directly.

#### Scenario: Cataloged run

- **WHEN** an Agent calls `codex_subagent` with a task description, a prompt, and an optional child name
- **THEN** the tool starts a local child on the `spawn` provider with a complete `codex-cli` route
  (the documented default when the row leaves model/effort unset) and returns the child's name, and
  the Session's subagent list shows a continuable local entry with the task description and the child
  name

#### Scenario: Native status and metrics

- **WHEN** the visible child is running or settled
- **THEN** its catalog row is openable, shows running and completed/failed status, shows active-turn
  duration, and shows token usage when the Codex app-server reports it

#### Scenario: Notice delivery

- **WHEN** the visible child completes
- **THEN** the parent Agent receives the native settlement notice containing the child's final answer

#### Scenario: No follow-up

- **WHEN** a message targets the visible child
- **THEN** the native continuation path admits it and the `codex-cli` adapter runs another Codex turn
  on the persisted thread, or starts a fresh persistent thread when the stored thread is unusable

#### Scenario: Read-only

- **WHEN** the tool runs
- **THEN** it uses the read-only Codex sandbox; write work stays on the external `codex-subagent-write`
  provider in an isolated worktree

#### Scenario: Root picker unchanged

- **WHEN** an ordinary Session opens its model picker
- **THEN** Codex does not appear as a selectable model; the `codex-cli` route is internal to the
  visible child

#### Scenario: No calling agent

- **WHEN** the tool is invoked without a calling Agent
- **THEN** it fails with a clear error and starts no child
