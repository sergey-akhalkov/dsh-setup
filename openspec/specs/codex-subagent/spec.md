# codex-subagent Specification

## Purpose
Defines the forked Codex integration: bundled or installed CLI discovery through `codexPath` or `PATH`, validation and status, the hidden internal `codex-cli` route, the visible read-only native subagent, app-server execution, and its license, security, and setup boundaries. The fork registers no external Codex subagent provider and no write path.

## Requirements

### Requirement: Forked provider base and license

The bundle SHALL vendor the MIT-licensed `@deepseek-ai/dsh-subagent-codex@0.2.1-rc.3` provider code
as the base of its retained app-server protocol, subprocess lifecycle, cancellation, and teardown
code, record the upstream source and license in a NOTICE/README, and document the local patch. It
MUST NOT depend on the official Codex provider package at runtime.

#### Scenario: Upstream base

- **WHEN** the fork package is inspected
- **THEN** it contains the retained upstream app-server code, its MIT notice, and the recorded upstream version

#### Scenario: Local patch record

- **WHEN** a maintainer compares the fork with upstream
- **THEN** the README names the bundled-binary resolution, the removal of the external provider instances, the internal `codex-cli` adapter, the visible child, and the rebase procedure

#### Scenario: No official dependency

- **WHEN** the profile does not install the official Codex provider
- **THEN** the fork still registers the hidden `codex-cli` route, the status tool, and the visible tool

### Requirement: Windows command handling

On Windows the Codex integration SHALL spawn a `.cmd`/`.bat` through `ComSpec` with fixed arguments
and an `.exe` directly, including the bundled binary. It MUST pass the turn prompt through the
app-server stdin rather than a shell. The resolved path and version MUST be available from
`codex_subagent_status`.

#### Scenario: CMD shim

- **WHEN** the resolved command is a `codex.cmd` npm shim
- **THEN** the integration starts it through `ComSpec` and the app-server protocol still works

#### Scenario: EXE

- **WHEN** the resolved source is `codex.exe`, including the bundled one
- **THEN** the integration spawns it directly with no shell wrapper

#### Scenario: Prompt transport

- **WHEN** a turn prompt is sent
- **THEN** it reaches the app-server through stdin and is not interpolated into a command line

### Requirement: Codex subagent status

`codex_subagent_status` SHALL report the resolved CLI path, its `codex --version`, the source
(`config`, `bundled`, or `PATH`), the installed bundled `@openai/codex` version, the Codex home, the
exact login command, and a paste-ready `codexPath` row snippet. It MUST make no direct write to the
profile or `~/.codex`.

#### Scenario: Status report

- **WHEN** `codex_subagent_status` is called
- **THEN** it reports the path, version, source, bundled version, login command, and the pinning snippet

#### Scenario: No profile write

- **WHEN** the status tool reports a detected path
- **THEN** the profile's `cordis.patch.yml` and `~/.codex` are unchanged

### Requirement: App-server execution

The adapter SHALL start the bundled (or selected) Codex with the official `app-server --stdio`
protocol adapter retained from upstream and MUST surface protocol startup failures, non-completed
runs, cancellation, and timeouts as explicit errors. The bundled `0.170.0` handshake and a completed
authenticated turn are required acceptance checks.

#### Scenario: Successful run

- **WHEN** the bundled Codex accepts the handshake and is signed in
- **THEN** the adapter completes the turn and returns the selected final answer

#### Scenario: Protocol mismatch

- **WHEN** the selected Codex rejects the handshake or a request
- **THEN** the adapter reports the protocol failure with the version

#### Scenario: Cancellation

- **WHEN** the turn is cancelled or the adapter times out
- **THEN** the app-server process is stopped and the run is reported as aborted

#### Scenario: Coexistence

- **WHEN** the official `codex` provider is also registered
- **THEN** the fork's integration registers no competing subagent provider and both can compose

### Requirement: Setup, removal, and documentation

The setup SHALL deliver the fork and install its `@openai/codex` dependency closure. Disable/removal
SHALL unregister the status tool, the visible tool, and the hidden `codex-cli` route without deleting
records or worktrees. The documentation and market card MUST name the bundled version and
`codexPath`/PATH overrides, the login step, the cost, and the MIT attribution, and MUST NOT claim an
external subagent provider or a Codex write path.

#### Scenario: Setup delivery

- **WHEN** the setup is generated and installed
- **THEN** it declares and vendors the fork, mounts `dsh-studio-codex-subagent` once, and installs the Codex dependency

#### Scenario: Removal

- **WHEN** the row is disabled or uninstalled
- **THEN** the status tool, the visible tool, and the hidden route disappear and Codex-targeted reviews report the provider as unavailable

#### Scenario: Documentation

- **WHEN** a user reads the documentation or market card
- **THEN** it names the bundled version, overrides, login, cost, and MIT notice, and states that user-configured `~/.codex` MCP servers run with their own approvals outside the Codex sandbox and outside the worktree-confinement guarantee

### Requirement: Maintenance and DSH support

The fork SHALL record its upstream version and rebase procedure, pin the bundled Codex version, and
a DSH support-version or Codex version change MUST include rebasing/updating the fork and re-running
its app-server acceptance. The copied code MUST stay isolated in this package so an upstream update
does not touch the generic rules engine, and the rebase procedure MUST re-apply the removal of the
external provider instances.

#### Scenario: DSH bump

- **WHEN** the repository's supported DSH version changes
- **THEN** the fork is rebased and its acceptance re-run before release

#### Scenario: Codex bump

- **WHEN** the pinned `@openai/codex` version changes
- **THEN** the lockfile, status, docs, and acceptance are updated together

#### Scenario: Isolation

- **WHEN** the fork is updated
- **THEN** only the fork package's vendored code changes, not the generic engine

### Requirement: Bundled Codex binary

The fork SHALL declare the current latest stable `@openai/codex` npm release (`0.170.0`) as a
runtime dependency, so a profile install fetches the platform binary. It MUST NOT commit a Codex
binary or a platform-specific executable to the repository, and the status MUST report the bundled
path and version.

#### Scenario: Dependency install

- **WHEN** the fork is installed with its dependencies in a profile
- **THEN** the platform `@openai/codex` binary is present in the profile's dependency tree

#### Scenario: No committed binary

- **WHEN** the repository is inspected
- **THEN** no Codex `.exe` or other platform binary is tracked

#### Scenario: Version update

- **WHEN** the pinned `@openai/codex` version changes
- **THEN** the lockfile and the status-reported version change together

### Requirement: Bundled Codex discovery

The Codex integration SHALL resolve Codex from `codexPath`, then the pinned `@openai/codex` platform
package, then `PATH`, validating with `--version`. `PATH` is tried only when `codexPath` is omitted
and no bundled binary is discovered; a discovered executable whose `--version` fails is a terminal
startup error. It MUST report the path and source when none resolves.

#### Scenario: Explicit path

- **WHEN** `codexPath` is set to an existing executable
- **THEN** that executable wins and its source is `config`

#### Scenario: Bundled binary

- **WHEN** `codexPath` is omitted and the pinned package is installed
- **THEN** the integration uses the bundled platform binary and records the source as `bundled`

#### Scenario: PATH fallback

- **WHEN** `codexPath` is omitted, no bundled binary is discovered, and `codex` is on PATH
- **THEN** the integration uses the PATH command and records the source as `PATH`

#### Scenario: Missing CLI

- **WHEN** no source resolves
- **THEN** the run fails with the `codexPath` config key and the status-tool next action

#### Scenario: Invalid CLI

- **WHEN** the selected `codexPath` or discovered bundled executable does not exist or `--version` fails
- **THEN** the integration reports the path and command failure instead of falling back to `PATH` or starting an app-server

### Requirement: Codex login

The user SHALL authenticate the bundled Codex once, and the integration MUST use that login without
embedding, copying, or prompting for credentials. The status tool and documentation SHALL give the
exact login command and the `~/.codex` path.

#### Scenario: Logged in

- **WHEN** `~/.codex` contains a valid ChatGPT login
- **THEN** a Codex turn completes without a 401

#### Scenario: Not logged in

- **WHEN** the app-server returns an authentication failure
- **THEN** the run reports the login next action and writes no credentials

### Requirement: Security and bundled Codex

The fork SHALL install the pinned Codex npm package but MUST NOT sign in, copy auth, or write
credentials. It MUST spawn with fixed arguments, keep credentials out of records and logs, and
document that the user's Codex sandbox and config govern the turn.

#### Scenario: No sign-in automation

- **WHEN** the package is installed
- **THEN** it contains no sign-in automation and no auth file

#### Scenario: Fixed spawn arguments

- **WHEN** the integration starts the CLI
- **THEN** the argument list is fixed and the prompt travels through stdin

#### Scenario: No secret leakage

- **WHEN** a record or log is written
- **THEN** it contains no credentials or tokens

### Requirement: Visible Codex subagent

The fork SHALL register a `codex_subagent` tool that starts a native local spawn child whose model
route is the internal `codex-cli` adapter and returns the child's name, so the run is cataloged as a
continuable local child. The child's answer MUST arrive as the native settlement notice, and the tool
MUST NOT call the OpenAI API directly.

#### Scenario: Cataloged run

- **WHEN** an Agent calls `codex_subagent` with a task description, a prompt, and an optional child name
- **THEN** the tool starts a local child on the `spawn` provider with a complete `codex-cli` route (the documented default when the row leaves model/effort unset) and returns the child's name, and the Session's subagent list shows a continuable local entry with the task description and the child name

#### Scenario: Native status and metrics

- **WHEN** the visible child is running or settled
- **THEN** its catalog row is openable, shows running and completed/failed status, shows active-turn duration, and shows token usage when the Codex app-server reports it

#### Scenario: Notice delivery

- **WHEN** the visible child completes
- **THEN** the parent Agent receives the native settlement notice containing the child's final answer

#### Scenario: No follow-up

- **WHEN** a message targets the visible child
- **THEN** the native continuation path admits it and the `codex-cli` adapter runs another Codex turn on the persisted thread, or starts a fresh persistent thread when the stored thread is unusable

#### Scenario: Read-only

- **WHEN** the tool runs
- **THEN** it uses the read-only Codex sandbox; the integration registers no write route, so no Codex turn edits files

#### Scenario: Root picker unchanged

- **WHEN** an ordinary Session opens its model picker
- **THEN** Codex does not appear as a selectable model; the `codex-cli` route is internal to the visible child

#### Scenario: No calling agent

- **WHEN** the tool is invoked without a calling Agent
- **THEN** it fails with a clear error and starts no child
