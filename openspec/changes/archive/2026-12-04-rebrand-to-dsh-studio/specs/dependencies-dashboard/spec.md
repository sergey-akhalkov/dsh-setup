# Spec Delta

## MODIFIED Requirements

### Requirement: Offline installation and explicit checks

The bundle MUST install, mount, and render every state from its built-in inventory with no network
access. A check MUST run at most once per application run, a plain read SHALL share that run's result,
and an explicit refresh SHALL start exactly one new check. No check runs at installation, at session
start, or from the host at boot.

#### Scenario: Offline render

- **WHEN** the machine has no network access
- **THEN** rows using a registry report could not check, a range row keeps the state its local runtime gives while marking its release information unavailable, presence rows keep their local result, and the plan handoff stays described

#### Scenario: Fresh run

- **WHEN** the application starts and the dashboard module registers
- **THEN** exactly one check runs, further plain reads send no requests, an explicit refresh starts one new check, and the label says no check has run until the first completes

#### Scenario: Registered route

- **WHEN** the Host plugin applies in a Web host with the fetch registry
- **THEN** it contributes exactly the `GET /api/plugins/dsh-studio-dependencies/list` route, and both a plain read and an explicit refresh are served through that registered handler
