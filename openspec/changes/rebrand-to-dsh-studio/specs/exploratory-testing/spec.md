# Spec Delta

## MODIFIED Requirements

### Requirement: Portability and safety

The method SHALL discover the project's stack, commands, test tooling, environments, oracles, and
review policy before running a session. It MUST NOT assume `dsh-studio` paths. It MUST NOT run
destructive actions against production data or the live Harness profile, and it MUST stop and ask
when a safe environment cannot be established.

#### Scenario: Other project

- **WHEN** the method runs in a project without `dsh-studio` paths
- **THEN** it discovers commands and oracles from that project's files and tools

#### Scenario: Unsafe environment

- **WHEN** a session would require production data or the live Harness profile
- **THEN** the method stops and asks for a safe environment

#### Scenario: Missing prerequisite

- **WHEN** the OpenSpec CLI is unavailable
- **THEN** the method reports the prerequisite and does not fabricate change artifacts
