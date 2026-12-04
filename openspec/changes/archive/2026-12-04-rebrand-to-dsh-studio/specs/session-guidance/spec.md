# Spec Delta

## MODIFIED Requirements

### Requirement: Independent domain packs

A domain skill bundle MUST be usable on its own: composing or loading it SHALL NOT require another
`@dsh-studio` bundle, a shared runtime module, or a row contributed by a sibling bundle.

#### Scenario: Standalone install

- **WHEN** a user installs only a domain bundle
- **THEN** its skills list and load, and its own checks pass

#### Scenario: Absent sibling

- **WHEN** the guidance bundle is not installed
- **THEN** a domain bundle still composes and its rows mount

### Requirement: RTK guidance boundary

The RTK bundle MUST change agent guidance only: it MUST NOT patch the shell service, rewrite tool arguments, filter or replace tool results, or register a post-execute hook. It MUST remain installable without any sibling `@dsh-studio` bundle, and its always-on rule MUST name a plain-language phrase that suspends only that rule for the rest of the session.

#### Scenario: No interception

- **WHEN** the RTK bundle is active
- **THEN** it registers only a system-prompt section and a skill provider, with no shell patch, tool hook, result filter, or child process

#### Scenario: Standalone install

- **WHEN** only the RTK bundle is installed
- **THEN** its skill lists and loads and its own checks pass, without requiring any other `@dsh-studio` bundle

#### Scenario: Suspension

- **WHEN** the user asks to stop rtk routing for the rest of the session
- **THEN** the agent stops applying only that rule, the other always-on guidance remains in force, and the section names no command the Harness does not provide

### Requirement: Configurable question wait

The setup SHALL ship a Host bundle that makes the question foreground wait configurable through a
watched profile settings file: `timed` (default on) and `timeout` in seconds (default 300). The
watched file SHALL keep the name `.dsh-setup-question-timeout.json` after the identity change, so an
installation upgraded from the legacy identity keeps the owner's values and the records that
authorize rewriting derived presets; the filename is persisted-state compatibility, not a package
identity. On activation and on every save of that file it SHALL derive the `tool-ask-user` row from
the installed declaration, never from its own persisted row, and SHALL leave a preset with a
different profile override untouched. A saved value SHALL apply to the next session without a
restart.

#### Scenario: Fresh installation

- **WHEN** the setup is installed in a profile and no configuration overrides the bundle
- **THEN** every preset declaration that ships a `tool-ask-user` row composes the timed tool with a 300-second wait, and the watched settings file carries `timed: true`

#### Scenario: Changed wait

- **WHEN** the owner changes `timeout` or sets `timed: false` in the watched settings file
- **THEN** the bundle re-commits the derived row and the next session uses the new value, without a Harness restart

#### Scenario: Timed off

- **WHEN** `timed` is false
- **THEN** the shipped row is restored and a new session blocks on the question as before

#### Scenario: Upgrade keeps the watched file

- **WHEN** a legacy 1.x profile with a custom `timeout` and already-managed preset records is upgraded to the new setup
- **THEN** the same settings file is read, no default file is created, and an already-managed preset override is still recognized as owned

#### Scenario: Later edit still applies

- **WHEN** the owner changes the timeout after the upgrade
- **THEN** the derived row re-commits and the next session uses the new value without a Harness restart
