# dependencies-dashboard Specification

## Purpose
Gives the setup one place that names every third-party upstream it relies on, shows whether each one is
behind in a way the repository can accept, and hands an ordered update plan to the session instead of
mutating the machine or the repository itself.

## Requirements

### Requirement: Single dependency inventory

The system SHALL maintain one committed inventory listing every third-party upstream the setup relies
on, with the value the repository pins or a statement that nothing is pinned, the document that owns
that value, the upstream source, an optional compatibility range, an update class, and the command or
edit that refreshes it. A row SHALL declare one of the shapes: release, commit, fork, range, or
presence.

#### Scenario: Unpinned prerequisite

- **WHEN** a prerequisite is documented but carries no version
- **THEN** its row records that nothing is pinned and names the document that documents the command

#### Scenario: One row per upstream

- **WHEN** two records come from one upstream, such as the vendored OpenSpec assets and the documented OpenSpec CLI
- **THEN** both rows name that one upstream and neither restates a value the other row owns

### Requirement: Derived inventory completeness

Validation SHALL derive the required inventory from the repository rather than trust the list: every
provenance-lock upstream, git bundle specification, setup pin, engines entry, NOTICE fork, and production
dependency of a shipped package. It SHALL fail when a derived upstream has neither its own row nor
coverage by another row.

#### Scenario: Every derived upstream is covered

- **WHEN** validation runs offline
- **THEN** each derived upstream either has its own row or is listed in another row's coverage, and a derived upstream with neither fails the run

### Requirement: Prerequisite coverage and exclusions

The inventory SHALL declare a prerequisite coverage list, and validation SHALL fail when a covered
prerequisite has no row, when a covered prerequisite's document no longer names its command, or when an
excluded package is not build-time only. A package a shipped package depends on SHALL keep its production
row.

#### Scenario: Covered prerequisite removed

- **WHEN** a row listed in the inventory's prerequisite coverage is deleted
- **THEN** validation fails and names the missing prerequisite

#### Scenario: Documented prerequisite drift

- **WHEN** a covered prerequisite's declared document no longer names its command
- **THEN** validation fails and names that prerequisite

#### Scenario: Excluded packages are build-time only

- **WHEN** a package appears in the root devDependencies and in a shipped package's production dependencies
- **THEN** it keeps exactly one production row and is not treated as an excluded build dependency

#### Scenario: Excluded classes are named

- **WHEN** the inventory is inspected
- **THEN** the repository's build-time dependencies and host shell requirements are absent from the rows and each is named in the exclusion list with its reason
- **AND** Windows PowerShell 5.1+ is present as a named host exclusion, and validation fails when it is missing

#### Scenario: Prerequisite command tokens

- **WHEN** a covered prerequisite's document contains its command only inside a longer token
- **THEN** validation fails and names the document and the missing complete command

### Requirement: Pin agreement validation

Repository validation SHALL read every owning document and fail when a row's value disagrees with its
owning document, when a fork row disagrees with its NOTICE, or when the documented OpenSpec CLI command
no longer names the version of the vendored assets. It MUST run without network access and MUST name the
disagreeing row.

#### Scenario: Agreement

- **WHEN** validation runs offline and every row matches its owning document
- **THEN** validation passes without contacting any upstream

#### Scenario: Disagreement

- **WHEN** a row's value differs from the document that owns it, including an installer-owned or package-owned pin
- **THEN** validation fails and names the row, the owning document, and both values

#### Scenario: Fork drift

- **WHEN** a NOTICE declares an upstream version or a bundled runtime dependency that differs from its fork row
- **THEN** validation fails and names the fork row

#### Scenario: Installer API version drift

- **WHEN** only the installer's `$ApiVersion` differs from `$ToolVersion` and the inventory pin
- **THEN** validation fails and names `$ApiVersion`, `$ToolVersion`, and the installer-owned row

#### Scenario: Registry identity

- **WHEN** a row matched to a production dependency, an `@` defaults pin, a `==` or installer PyPI pin, or the installer's tool install claims another registry
- **THEN** validation fails and names the row, its registry, and the expected one

#### Scenario: Documented command drift

- **WHEN** the documented global install command for the OpenSpec CLI names a version other than the vendored assets' version
- **THEN** validation fails and names the command

### Requirement: Row shapes define their own comparison

Every row's check SHALL use only its shape's source: the newest release for a release row, the newest
upstream release tag's ancestry for a commit row, the newest published upstream package version for a
fork row, the running version against the declared window for a range row, and the declared installation
locations for a presence row. A commit row MUST NOT compare against a branch head or order by commit
timestamps.

#### Scenario: Commit row ordered by ancestry

- **WHEN** a commit row's pinned commit is not the newest release tag's commit and that tag's commit is a strict descendant of the pin
- **THEN** the row reports an available update naming that tag

#### Scenario: Pinned commit is ahead

- **WHEN** the pinned commit is a descendant of the newest release tag's commit
- **THEN** the row does not report an update, and a changed branch head alone never reports one

#### Scenario: Commit histories diverge

- **WHEN** the pinned commit and the newest release tag's commit have diverged
- **THEN** the row reports that a decision is required, names that tag as the checked latest value, and reports no plan target

#### Scenario: Range row inside the window

- **WHEN** the running version satisfies the declared window
- **THEN** the row reports current, shows the newest release inside the window as information, and states a newer release outside the window as a note without offering it

#### Scenario: Range row outside the window

- **WHEN** the running version is below the window's floor or at or above its ceiling
- **THEN** the row reports needs attention with the action that installs a supported runtime, and it is not selectable

#### Scenario: Range row without its release source

- **WHEN** the running version is outside the window and the release source is unreachable
- **THEN** the row reports needs attention and marks its release information unavailable, never could not check

#### Scenario: Prerelease boundary

- **WHEN** a candidate version is a prerelease of the window's ceiling, such as `25.0.0-rc.1` against `>=24.18.0 <25`
- **THEN** it does not satisfy the window unless the row declares the include mode

#### Scenario: Presence precedence

- **WHEN** one declared location cannot be traversed and a later declared location resolves the command
- **THEN** the row reports the command as installed

#### Scenario: Installer directory ignores PATHEXT

- **WHEN** `PATHEXT` omits `.EXE` and the installer's user bin contains `hindsight-embed.exe`
- **THEN** the row reports installed from that explicit file name, while a PATH lookup still honours `PATHEXT`

#### Scenario: Presence unavailable

- **WHEN** no declared location resolves the command and at least one cannot be traversed
- **THEN** the row reports could not check rather than absence

#### Scenario: Presence absent

- **WHEN** every declared location is confirmed absent
- **THEN** the row reports not installed

#### Scenario: Presence found on a later check

- **WHEN** a command reported not installed is present at a declared location on the next check
- **THEN** the row reports installed, so the lookup result is the presence row's state

#### Scenario: Fork row

- **WHEN** the newest published upstream package version is strictly greater than the version the fork declares
- **THEN** the row reports an available update whose refresh is the fork's rebase procedure

#### Scenario: Fork upstream is not newer

- **WHEN** the newest published upstream package version equals or is older than the version the fork declares
- **THEN** the row reports current, states the difference when the fork is ahead, and is not selectable

### Requirement: Admissible update resolution

A release row's newest admissible version SHALL be the highest published release that satisfies its
declared range. A row that declares no range SHALL consider only releases in the same major series as
its pinned value.

#### Scenario: Highest admissible release

- **WHEN** several published releases satisfy the row's range
- **THEN** only the highest of them is considered as the update target

#### Scenario: No declared range

- **WHEN** a release row declares no range and upstream publishes a new major series
- **THEN** the newest release in the pinned major series is considered and the new major is not

### Requirement: Update state precedence

A release row SHALL report an available update when an admissible release is newer than its pinned
value, SHALL report that a decision is required when only a release outside its range is newer, and
SHALL report current otherwise. It MUST NOT report both an update and a required decision, and a newer
release outside the range SHALL be stated in the row's detail.

#### Scenario: Release inside the range only

- **WHEN** the newest published release satisfies the row's range and is newer than the pinned value
- **THEN** the row reports an available update to that release

#### Scenario: Release outside the range only

- **WHEN** every newer published release is outside the row's range
- **THEN** the row reports that a decision is required, names the newest such release as the checked latest value, and reports no plan target, so an unapproved major is never installable

#### Scenario: Both exist

- **WHEN** a release inside the range and a release outside it are both newer than the pinned value
- **THEN** the row reports an available update to the release inside the range, its detail names the outside release as requiring a decision, and the row stays selectable

### Requirement: Row states

Every row SHALL report exactly one state from those its shape permits. A failed source or an incomplete
lookup SHALL produce could not check and MUST NOT produce current or unpinned, except where a local fact
decides the state: that state SHALL stand and its unavailable upstream information SHALL be reported
separately. Machine presence SHALL be reported separately from a release, commit, fork, or range row's
state, while a presence row's state IS the lookup result.

#### Scenario: Source failure

- **WHEN** a registry or release source cannot be reached
- **THEN** that row reports could not check and offers a retry

#### Scenario: Partial failure

- **WHEN** one source fails while others answer
- **THEN** the answered rows keep their states, including a current row staying current, and only the rows using the failed source report could not check

#### Scenario: Presence is separate

- **WHEN** a row's pinned value is current and its command is present on the machine
- **THEN** the row reports current and states the machine presence separately

### Requirement: Checked upstream value

The check SHALL report the newest upstream value it observed separately from the plan target, so a
row can state the installed pin or running runtime, the checked latest value, and the target a plan
would install. A release row's latest value SHALL be the newest published release even when it is
outside the declared range, a fork row's SHALL be the newest published upstream version, a commit
row's SHALL be the newest release tag, and a range row's SHALL be the newest published runtime
release. A presence row has no version values. The latest value MUST be null when the row's source
did not answer. Once a commit row's release list has answered, its newest release tag SHALL remain the
latest value even when the tag object or ancestry comparison fails afterwards, with the plan target
null. The Host MUST validate the latest value against the wire display contract before emitting it; an
over-long or unsupported upstream value SHALL become unavailable at that row instead of rejecting the
whole snapshot.

#### Scenario: Compatible patch and newer major

- **WHEN** a release row's newest admissible release is a compatible patch and a newer major exists outside its range
- **THEN** the row reports the patch as its plan target and the newer major as the checked latest value, and its detail states that the major requires a decision

#### Scenario: Fork ahead of upstream

- **WHEN** a fork's pinned version is newer than the newest published upstream version
- **THEN** the row reports current, states the older upstream value as the checked latest value, and offers no update or plan target

#### Scenario: Unavailable latest

- **WHEN** a source-backed versioned row's source does not answer
- **THEN** its checked latest value is null, the row states that the latest value is unavailable, and a locally decided range or presence state still stands

#### Scenario: Latest is separate from the target

- **WHEN** a row's checked latest value is newer than its plan target, or older than its installed pin
- **THEN** the page shows both values so the target and the newest upstream value cannot be confused

#### Scenario: Ancestry failure keeps the observed tag

- **WHEN** a commit row's release list answers but the tag object or ancestry comparison later fails
- **THEN** the row reports could not check with the observed tag as the checked latest value and no plan target

#### Scenario: Over-long latest value

- **WHEN** an upstream latest value is longer than the wire display contract allows
- **THEN** that row's latest value is unavailable, the row keeps its own state, and every healthy sibling row still decodes and renders

### Requirement: Settings section with a stated count

The page SHALL register as its own section in the application settings, independent of any session and
any workspace, and its navigation label SHALL carry the number of rows that had an available update at
the last completed check, stating that no check has completed when none has. The label MUST NOT present
the number as live.

#### Scenario: Count in the navigation

- **WHEN** the last completed check found rows with an available update
- **THEN** the section's navigation label carries that count

#### Scenario: Before the first check

- **WHEN** no check has completed in this application run
- **THEN** the label and the page state that no check has run and offer the check action

#### Scenario: No session required

- **WHEN** no session is open
- **THEN** the section is still reachable and renders its rows

#### Scenario: Row removed

- **WHEN** the bundle's row is disabled or the plugin is uninstalled
- **THEN** the section is absent from settings

### Requirement: Grouped list and default selection

The page SHALL group rows by the decision each row needs: updates ready, up to date, needs attention,
or could not check, in that fixed order, and SHALL skip a group with no rows. Rows SHALL be selectable
by checkbox, and the default selection SHALL be every selectable row reporting an available update.
Release, commit, and fork rows are selectable when their check reports an update; range and presence
rows, and any row reporting a required decision, could not check, unpinned, or not installed, MUST NOT
be selected by the default, by select-all, or by the announced count.

#### Scenario: Default selection

- **WHEN** the page opens with a release update, a commit update, and a fork update
- **THEN** all three are selected, the primary action names that count, and the plan contains one line for each

#### Scenario: Select all

- **WHEN** the user selects all rows
- **THEN** only rows whose shape allows selection and that report an update become selected

#### Scenario: Current release is not selectable

- **WHEN** a release row reports current
- **THEN** it cannot be selected by hand, by select-all, or by the announced count, because it has no target

#### Scenario: Decision row

- **WHEN** a release row reports that a decision is required
- **THEN** its checkbox is unavailable and the row states why it cannot be included

#### Scenario: Decision groups

- **WHEN** the check reports rows in more than one decision group
- **THEN** the page renders the non-empty group headings in the fixed order and states each group's row count
- **AND** no heading is rendered for a group with no rows

### Requirement: Visual contract

The page SHALL use the house control primitives and `--dsw-*` tokens, one visible purpose line, and
one filled primary action; it MUST NOT introduce a page-specific colour, radius, or control style.

#### Scenario: Row anatomy, group headers, and footer hierarchy

- **WHEN** the page renders rows with updates ready, up to date, needs attention, and could not check
- **THEN** each group heading names its decision and row count, and each row shows a checkbox only when the row is selectable, its name and monospace id on one line with truncation and a title, a right-aligned fixed-width status chip, the installed pin or running runtime, the plan target when it differs, and the checked latest value in monospace (or `Latest unavailable`), and any disabled reason as a quiet secondary line that is not part of the status chip
- **AND** the sticky footer states the selected count, places **Select all eligible** as a secondary action beside the single filled primary action, and states the reason when the primary action is disabled because no live session resolves or nothing is selected

### Requirement: Row detail and next action

A row SHALL expand to show the document that owns its value, the exact command or edit that refreshes
it, the follow-up steps that make the update effective (including the matching inventory pin edit
before any regeneration), the upstream release link, and its risk note. A release row that requires a
decision SHALL offer one secondary action that writes a composer draft asking for that newer release
to be assessed; it MUST NOT update anything.

#### Scenario: Expanded detail

- **WHEN** the user expands a row
- **THEN** it shows the owning document, the refresh command, the follow-up steps including the inventory pin edit, the release link, and the risk note

#### Scenario: Decision row next action

- **WHEN** the user asks to assess a release row that requires a decision
- **THEN** one composer draft naming that row and release appears in the current session and nothing is updated

### Requirement: One confirmation step and a plan handoff

The page's single primary action SHALL show one ordered plan for the selected rows, grouped into
repository work and machine work, and state which effects the plan will not cause. Confirming SHALL
write one composer draft into the current session without discarding text the composer already holds.
The page MUST NOT install a package, write a pin, restart the application, or mark any row current.

#### Scenario: Plan contents

- **WHEN** the user confirms the primary action with repository rows and machine rows selected
- **THEN** the plan lists each row's current and target value, its command or edit, and its documented follow-up steps, including the matching inventory pin edit before any regeneration, and states that nothing is installed yet and that a global install needs an application restart

#### Scenario: Inventory pin edit and the OpenSpec CLI pair

- **WHEN** the selected rows include the vendored OpenSpec assets row or only the OpenSpec CLI row
- **THEN** the plan names the matching inventory pin edit for both rows, the `prerequisiteCoverage` command, and the documented install command, even when the other row is not selected
- **AND** every inventory edit precedes the regeneration steps it makes valid

#### Scenario: Codex CLI bundled fork version

- **WHEN** the selected rows include the Codex CLI row
- **THEN** the plan names the `codex-fork` row's bundled `@openai/codex` version and its NOTICE edit before regeneration

#### Scenario: Occupied composer

- **WHEN** the target composer already holds text
- **THEN** the confirmation states that the plan will be added after that text, and confirming keeps the existing text intact

#### Scenario: No live session

- **WHEN** no live session resolves for the handoff
- **THEN** both draft actions are unavailable with the stated reason, the plan stays visible and selectable, and nothing is reported as handed off

#### Scenario: Session disappears

- **WHEN** the session that opened the confirmation is no longer live at write time
- **THEN** no draft is written, the plan stays visible, and the page states that a live session is required

#### Scenario: Cancel

- **WHEN** the user cancels the confirmation step
- **THEN** no draft is written and no row changes state

#### Scenario: Handed off

- **WHEN** the draft write succeeds
- **THEN** the page reports the plan as handed to the session and no row is marked current

### Requirement: Installed pins and re-evaluation

Each report SHALL describe the pins of the bundle that is running. Installing a release SHALL change the
pinned value only, and the row SHALL then be evaluated by its shape's own rules. Confirming the primary
action SHALL change no state either: after a completed check the displayed state is that check's result.

#### Scenario: Handoff alone preserves state

- **WHEN** the plan is handed off and no further check has completed since
- **THEN** the rows keep their previous states and the page states that the release has to be installed first

#### Scenario: A later check decides

- **WHEN** a check completes after the handoff and one of its sources fails
- **THEN** that row reports could not check, the other rows report that check's result, and the previous snapshot stays available with its timestamp

#### Scenario: Installed but still behind

- **WHEN** a release carrying a newer pin is installed while a newer admissible release exists
- **THEN** the row reports an available update to that release

#### Scenario: Installed with only a newer outside-range release

- **WHEN** a release carrying a newer pin is installed and the only newer release is outside the row's range
- **THEN** the row reports that a decision is required, exactly as the precedence rule yields

### Requirement: Release and runtime currency

A bundled pin SHALL become current only through an installed release, and the page SHALL say so. A range
row SHALL be evaluated from the running runtime on every check and MUST NOT require a release to become
current.

#### Scenario: Runtime moved back inside its window

- **WHEN** a range row's unsupported runtime is replaced by one inside the window and the bundle version is unchanged
- **THEN** the next check reports the row as current without any installation of a new bundle

#### Scenario: Supported runtime below a newer in-window release

- **WHEN** a range row's running version is inside the window and a newer release inside the window exists
- **THEN** the row still reports current and shows that release as information only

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

### Requirement: Bounded check requests

Each check MUST send at most one request per release, fork, or range row and at most four per commit
row, at most four requests in flight, ten seconds per request, and twenty seconds in total. Every
request MUST refuse redirects. A row unresolved at the deadline SHALL report could not check, and a
failed later check MUST keep the previous successful snapshot.

#### Scenario: Annotated tag within the cap

- **WHEN** a commit row's newest release tag is annotated
- **THEN** the row completes with the release read, the tag ref, the tag object, and the ancestry comparison, and reports no more than four requests

#### Scenario: Incomplete comparison

- **WHEN** a commit row cannot complete its ancestry comparison within its allowance after its release list answered
- **THEN** the row reports could not check with the observed tag as its checked latest value, a required decision is reported only for a confirmed divergence, and the plan target is null

#### Scenario: Stalled presence lookup

- **WHEN** a versioned row's presence lookup stalls while its source answers within the deadline
- **THEN** the row keeps its completed version state, reports only the unresolved presence as could not check, and the check does not wait for the lookup past the deadline
- **AND** the lookup starts no further filesystem probe while the first probe is pending

#### Scenario: Budget exhaustion

- **WHEN** a check reaches its request or time budget
- **THEN** the unresolved rows report could not check, the answered rows keep their states, and the snapshot keeps its timestamp

#### Scenario: Redirect refused

- **WHEN** a request answers with a redirect
- **THEN** the redirect target is never contacted, a row whose state depends on that request reports could not check, and a row whose state comes from a local fact keeps that state while marking its upstream information unavailable

#### Scenario: Snapshot retention

- **WHEN** a later check fails after an earlier check succeeded
- **THEN** the earlier snapshot stays available with its timestamp

#### Scenario: Presence makes a check incomplete

- **WHEN** a later check's version sources answer but a presence lookup becomes indeterminate after an earlier complete check
- **THEN** the fresh rows report the new presence result, the latest attempt is marked failed, and the earlier successful rows and timestamp stay available as the previous snapshot

### Requirement: Keyboard access and stated conditions

Each row SHALL state its condition in words in addition to any colour or icon, and the page SHALL be
operable from the keyboard: every row disclosure, every checkbox, the primary action, the confirmation
step, and the retry action MUST be reachable and activatable in order, with a visible focus ring. The
empty, loading, degraded, and handed-off states MUST each state the next action.

#### Scenario: Condition in words

- **WHEN** a row reports a state
- **THEN** the state is readable as text without relying on colour

#### Scenario: Keyboard operation

- **WHEN** the user navigates with the keyboard alone
- **THEN** they can select rows, expand a row, confirm the plan, and close the confirmation step with Escape without writing, and focus returns to the primary action

#### Scenario: Degraded state next action

- **WHEN** every source fails
- **THEN** the page states that the affected rows are unknown and offers a retry
