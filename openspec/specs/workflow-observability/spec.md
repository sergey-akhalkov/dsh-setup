# workflow-observability Specification

## Purpose
Gives one read-only surface for the process: which triggers exist, what fired, which step is open, what evidence exists, and why a trigger did not fire, without changing how any turn runs.

## Requirements

### Requirement: Read-only workflow surface

The plugin SHALL contribute one `Workflows` view to the current conversation. The view SHALL present a workflow overview first and the session's runs second: the overview SHALL group the installed definitions by trigger kind and SHALL show the read-only trigger bindings, the session's firing counts, and each workflow's run counts; the view MUST NOT present the editor, the receipts, or any authoring control. When the right-sidebar services are available the plugin SHALL also contribute one `Workflow design` page that presents the workflow rail, the editor canvas, the building blocks, the inspector, and a secondary `Diagnostics` disclosure holding the trigger catalog and the receipts. The observability surface — the view, the workflow evaluation history, the session journal, the shadow trigger catalog, the run projection, the design page's diagnostic sections, and the read health and API — MUST NOT steer, inject context, block a tool, block a turn, or execute a workflow, and MUST write only under `.dsh/workflows/`. The same plugin MAY host the workflow engine: every engine steer, tool call, or turn refusal MUST originate from a stored definition step that is `own` (or a declared `defer` that only reads a legacy record), MUST be recorded in the run store, and MUST NOT be caused by a shadow trigger. Disabling the `dsh-studio-workflows` row removes the view, the design page, the recorder, and the engine together. The view MUST remain usable while the agent is running.

#### Scenario: A turn closes unchanged

- **WHEN** only shadow triggers are active, no owned definition has an open step for the turn, and a root turn runs and closes
- **THEN** no new steering, injection, tool decision, or turn refusal is attributable to the plugin

#### Scenario: The view is available during work

- **WHEN** the agent is running a turn in the session
- **THEN** the Workflows view opens and shows the overview and the runs already observed in that session

#### Scenario: Owned definition may refuse a close

- **WHEN** an active stored definition owns a `blockTurnClose` step for a root agent and its evidence is missing
- **THEN** the workflow engine may refuse the close, records the refusal in the run, and steers the open step

#### Scenario: Shadow trigger never acts

- **WHEN** a shadow trigger matches an event
- **THEN** no action, tool call, steer, or refusal follows, and the evaluation recorded beside that event says `would-fire`

#### Scenario: Runs lead the view

- **WHEN** the session has recorded runs and trigger evaluations
- **THEN** the workflow overview is rendered before the run list, and no editor, receipt, or authoring control appears in the session view

#### Scenario: Authoring lives on the design page

- **WHEN** the user wants to view or edit a definition, the trigger catalog, or the receipts
- **THEN** the workflow rail, the editor, and the `Diagnostics` disclosure are available on the `Workflow design` page and not in the session view

#### Scenario: Diagnostics is not the default surface

- **WHEN** the design page opens
- **THEN** the trigger catalog and the receipts are reachable from the `Diagnostics` disclosure and the default surface is the workbench

### Requirement: Shadow trigger catalog

The plugin SHALL declare triggers as data, each with an id, an event kind, a filter, and a mode (`shadow` or `active`). The observability shadow catalog SHALL support agent turn start, agent turn stop, tool result, subagent start, subagent end, and workspace file change. The engine's catalog SHALL contain those generic entries and SHALL merge the shadow entries contributed by installed plugins; a contributed entry SHALL name its plugin source. The workflow engine MAY additionally evaluate `turn.stopping`, `tool.pre-execute`, and `review.record`, and the optional intent trigger; the intent classifier is not a shadow event kind. A trigger with an unknown event kind, an empty id, or an invalid filter MUST fail the catalog or the contribution with a diagnostic naming the trigger, the source, and the field, and no partial catalog may be served. A duplicate trigger id MUST be refused naming both sources.

#### Scenario: Catalog loads

- **WHEN** the plugin loads with the shipped trigger definitions
- **THEN** the trigger catalog on the `Workflow design` page lists each generic and contributed trigger with its event kind, filter summary, source, and last evaluation time

#### Scenario: Invalid trigger is refused

- **WHEN** a trigger has an unknown event kind, an empty id, or an invalid filter
- **THEN** the catalog or the contribution is refused with a diagnostic naming the trigger, the source, and the field, and no partial catalog is served

#### Scenario: Active trigger creates a run

- **WHEN** an active trigger in an owned definition matches its event
- **THEN** the engine creates one run and the evaluation beside that event names the run

#### Scenario: Contributed trigger is listed

- **WHEN** a contributing plugin registers its shadow triggers while the registry service is available
- **THEN** the design page catalog lists those entries with the plugin source and the generic entries are unchanged

#### Scenario: Duplicate trigger is refused

- **WHEN** two sources register the same trigger id
- **THEN** the later contribution is refused naming both sources and no duplicate entry is served

### Requirement: Trigger evaluation reason

For every observed event the plugin SHALL evaluate each trigger and record `matched: true` or `matched: false` with one reason. A shadow evaluation MUST use the fixed vocabulary `would-fire` for a match and `event-mismatch`, `filter-mismatch`, `dedupe`, `disabled`, `not-ready`, or `error` for a non-match, and a matched shadow trigger MUST NOT execute an action. A workflow-engine evaluation MAY additionally record `run-created`, `run-suppressed`, and `not-applicable`; those outcomes describe an active trigger's run and never turn a shadow trigger into an action. The workflow page SHALL render every evaluation recorded for that definition (`definition:<id>`) with its event time, matched state, and reason, SHALL exclude evaluations recorded under other trigger ids, and MUST NOT duplicate an evaluation in a second table. Only an evaluation carrying a run id SHALL render a run link; a matched evaluation without a run (`would-fire`, `run-suppressed`) and `not-applicable` MUST render their recorded reason and detail without one.

#### Scenario: Matched shadow trigger records would-fire

- **WHEN** a shadow trigger matches an event
- **THEN** the evaluation says `would-fire` and no action, tool, or steer executes

#### Scenario: Filter mismatch is explained

- **WHEN** a file event for a path outside the OpenSpec change tree reaches the trigger
- **THEN** the evaluation says `filter-mismatch`, the journal names the rejected path, and the filter is shown with it

#### Scenario: Duplicate is explained

- **WHEN** the same file event is observed twice inside the debounce window
- **THEN** the second evaluation says `dedupe` and the journal adds no second row for it

#### Scenario: Active trigger records its run

- **WHEN** an active trigger in an owned definition matches an event
- **THEN** the evaluation records `run-created` and the run id, and the journal links that evaluation to the run

#### Scenario: Inapplicable trigger records not-applicable

- **WHEN** an applicability predicate rejects an active trigger for a session or turn
- **THEN** the evaluation records `not-applicable` and the engine creates no run

### Requirement: Session event journal

The plugin SHALL append one bounded record per observed event to `.dsh/workflows/events/<sessionId>.jsonl` with the time, session, turn, event kind, a short subject, and a redacted bounded payload. The journal MUST cap each record, rotate per session, and retain at most 30 days or 50 MB per workspace; pruning MUST happen on write without blocking the turn.

#### Scenario: An event is recorded

- **WHEN** a tool result settles in a session
- **THEN** one JSONL line carries the tool name, call id, success state, and a truncated payload summary

#### Scenario: Retention prunes old data

- **WHEN** the workspace journal exceeds the configured age or size limit
- **THEN** the oldest session files are removed before the new record is acknowledged

### Requirement: Read-only run projection

The plugin SHALL project work-checkpoint, delegation run, and portable review records as read-only runs, and SHALL read settled local review records only to attribute and enrich those runs, without rewriting, repairing, or re-running any record. A missing directory SHALL be an empty state, and a malformed record MUST appear as an error row naming the file.

#### Scenario: A checkpoint, a delegate run, and a review appear as runs

- **WHEN** the session wrote a checkpoint, started a delegation run, and received a task-review PASS record
- **THEN** the Runs section shows all three with their times, subjects, and evidence links

#### Scenario: A malformed record is visible

- **WHEN** a review record is not valid JSON
- **THEN** the Runs section shows an error row naming the file and the parse failure

### Requirement: Run session attribution

Every projected run SHALL carry an attribution of `local`, `portable`, or `unattributed`, and only an attributed run MUST appear in the session timeline. A portable review record MUST be attributed only through a matching local record with the same change, task, and digest.

#### Scenario: Portable record is unattributed

- **WHEN** a portable review record has no local record with a matching session
- **THEN** it is labeled `unattributed` and is excluded from the session timeline

### Requirement: Checkpoint run attribution

A checkpoint run MUST be located by hashing the requesting session id with the producer's algorithm (`sha256`, first 16 hex characters) and MUST be attributed to that requesting session. The hashed directory name and the record's redacted `session` field MUST NOT be treated as the session id.

#### Scenario: Producer checkpoint appears in its session

- **WHEN** the producer wrote a checkpoint for the requesting session
- **THEN** the checkpoint appears in that session's timeline and run list, attributed to the requesting session

#### Scenario: Another session's hash is excluded

- **WHEN** the workspace has a checkpoint directory for a different session
- **THEN** the requesting session's timeline lists none of its records

### Requirement: Delegation run attribution

A delegation run MUST be attributed only by a `delegate` tool result that reports starting or queueing it, or by a settled review record whose `runId` equals the run id. A result that reports an already pending run MUST NOT establish or transfer ownership, and the run's `record` path MUST NOT attribute a run. A run with no starting observation and no `runId`-matching record SHALL be labeled `unattributed`.

#### Scenario: Pending run has no inferred data

- **WHEN** a delegation run is queued or running and no `runId`-matching record exists
- **THEN** it shows its run state and no target, verdict, or attempt step

#### Scenario: Duplicate response does not take ownership

- **WHEN** session B receives an already pending response naming a run that session A started
- **THEN** session B does not become the owner and the run stays attributed to session A

#### Scenario: Cross-session record reuse keeps attribution

- **WHEN** a run observed in session A has a record path that another session's run rewrote
- **THEN** the run stays attributed to session A and the other run's record contributes no step data

#### Scenario: Unobserved delegation run is unattributed

- **WHEN** a delegation run file has no observed starting `delegate` call and no matching `runId` record
- **THEN** it is labeled `unattributed` and is excluded from the session timeline

### Requirement: Session timeline and run detail

The view SHALL list the session's attributed runs newest first and MUST NOT list another session's runs. Selecting a run SHALL open a detail page showing the run's source or definition identity, trigger, start time, end time when terminal, status, each step's state and time, the decision summary, the evidence path or call id, and the record link; a back control SHALL return to the list and restore its scroll position. Selecting a workflow in the overview SHALL open a page showing the definition's description, version, risk, gate ownership, a read-only node canvas of its ordered steps with the selected run overlay, the ordered steps as a table fallback with executor and next step, its trigger binding with firing counts, its runs newest first, and its evaluation history; the evaluation history SHALL show only the evaluations recorded for that definition (`definition:<id>` entries) beside their events and SHALL exclude evaluations recorded under other trigger ids; only an evaluation carrying a run id SHALL link to the run; a back control SHALL return to the overview and restore its scroll position. The read-only canvas MUST NOT change the run, start a step, or execute a tool, and the table SHALL remain complete when the canvas cannot render. A `turn.stopping` observation is a stop attempt; a refused attempt SHALL be recorded and the turn continues. A refresh SHALL re-read the pages already loaded and resolve the open run by id; only a lookup that reports no matching run SHALL render that the run is no longer recorded. A refresh of the workflow page SHALL re-read the definition document, its runs, and its evaluation history.

#### Scenario: Workflow page renders the read-only canvas

- **WHEN** the user opens a workflow whose definition has several steps
- **THEN** the page renders the trigger and steps as connected nodes with the selected run overlay and the ordered steps as a table

#### Scenario: Read-only canvas changes nothing

- **WHEN** the user clicks a node in the workflow page's canvas
- **THEN** no step starts, no tool is called, and the run is unchanged

#### Scenario: Canvas failure falls back to the table

- **WHEN** the workflow page's canvas cannot render
- **THEN** the ordered step table still renders and the rest of the page stays usable

#### Scenario: A refused stop attempt is recorded

- **WHEN** an existing gate refuses the stop attempt and the turn continues
- **THEN** the attempt appears in the workflow page's evaluation history and no close is reported

#### Scenario: A delegate and its review stay in order

- **WHEN** the session starts a delegate and later receives the review record
- **THEN** the review run is listed before the delegate run in the newest-first runs list and the review links to the record file

#### Scenario: Evidence is inspectable

- **WHEN** the user opens a projected run
- **THEN** the detail shows the evidence path or call id that satisfied the step, not only a label

#### Scenario: Run detail replaces the list

- **WHEN** the user selects a run and then uses the back control
- **THEN** the list returns at its previous scroll position and focus returns to the selected row

#### Scenario: Journal evaluation is inline

- **WHEN** an event carries a `run-created` evaluation for the selected definition and another event carries a `would-fire` evaluation for a shadow trigger of the same kind
- **THEN** the workflow page's evaluation history shows the definition's `run-created` evaluation beside its event and links it to its run, excludes the `would-fire` evaluation recorded under the other trigger id, and shows no evaluation twice

#### Scenario: Refresh keeps the open run

- **WHEN** a run arrives after a selection opened from a later page and the view refreshes
- **THEN** the pages already loaded are re-read, the selected run is resolved by id, and it stays selected even though it no longer falls inside the re-read page window

#### Scenario: Selected run is confirmed absent

- **WHEN** the run-id lookup reports no matching attributed run
- **THEN** the detail states that the run is no longer recorded and the back control returns to the list

#### Scenario: Workflow page lists its runs

- **WHEN** a workflow has several runs in the session
- **THEN** its page lists them newest first, opening one shows the run page, and the run page's back control returns to the workflow page

#### Scenario: Back restores the overview

- **WHEN** the user opens a workflow and then uses the back control
- **THEN** the overview returns at its previous scroll position and focus returns to the selected workflow row

#### Scenario: Overview shows an unbound trigger

- **WHEN** a trigger kind has no bound workflow in the session
- **THEN** the overview lists that kind and states that no workflow is bound to it

#### Scenario: Workflow page describes the architecture

- **WHEN** the user opens a workflow whose definition has several steps
- **THEN** the page renders the ordered steps with each step's executor and next step

### Requirement: Listener health

The plugin SHALL report, for the requesting session, listener count, last observed event time, journal writability, trigger count, and the last listener error. The view SHALL show those facts on one status line whose details are available on demand, and MUST distinguish "no event yet", "trigger did not match", and "listener is down" as separate states.

#### Scenario: Disabled listener is unhealthy

- **WHEN** the event listener is disabled or throws during registration
- **THEN** the status line reports `listener-down` with the error available, and no section claims the session is quiet

#### Scenario: Quiet session is not a failure

- **WHEN** the listener is healthy but no trigger-matched event has occurred
- **THEN** the status line reports `waiting` and the workflow page's evaluation history explains the non-matches

### Requirement: Workspace scoping and privacy

The plugin SHALL read only the requesting session's workspace and MUST NOT merge observed records from another workspace. The workflow engine MAY read its host key store at `<host home>/.dsh-setup/workflows-host.key` to verify approvals, runs, and receipts even though that file is outside the workspace; the key MUST NOT be copied into journals, run records, projections, or client responses. Journal and run payloads MUST be redacted, MUST NOT contain credentials, and MUST NOT include full file contents. The observability surface MUST NOT write tracked files.

#### Scenario: Two workspaces stay separate

- **WHEN** two sessions in different workspaces both have checkpoints
- **THEN** each session's view lists only its own workspace records

#### Scenario: Secret-shaped keys are redacted

- **WHEN** a tool payload contains a token, password, or authorization field
- **THEN** the journal stores a redaction marker instead of the value

#### Scenario: Host key is not exposed

- **WHEN** the engine verifies an approval, run, or receipt
- **THEN** the host key is read from its host-owned path and never appears in the journal, a run record, the projection, or an API response

### Requirement: Inert without host services

When the conversation view, slot, locale, resources, or filesystem services are unavailable, the plugin MUST register nothing it cannot serve and MUST leave the rest of the host working. It MUST NOT throw into the host boot path.

#### Scenario: Missing client services

- **WHEN** the client host does not expose the conversation view or resources service
- **THEN** no Workflows tab is registered, no error reaches the user, and the existing views keep working

#### Scenario: Missing host recorder

- **WHEN** the host cannot resolve its required services
- **THEN** the plugin stays inert, logs one bounded diagnostic, and the agent loop is unaffected

### Requirement: Bounded client data

The client SHALL receive paginated event and run summaries, must request no whole session log, and MUST bound every rendered payload. The host MUST return a `next` cursor when more data exists and MUST reject an unbounded request.

#### Scenario: Long session is paged

- **WHEN** a session has more events than one page
- **THEN** the first response contains a bounded page and a `next` cursor, and the view loads the next page on demand

#### Scenario: Oversized payload is truncated

- **WHEN** an observed event payload exceeds the configured cap
- **THEN** the journal and the client summary carry a truncation marker and the original size, not the full payload

### Requirement: Session-row review indicator

While a session owns a review that is starting, running, or waiting on a live covering review, its
session-list row SHALL show a non-interactive review indicator in the leading status seat. The
indicator MUST end when the verdict settles, MUST NOT appear for an orphaned run with no executor,
and MUST NOT appear while the row already shows agent-turn activity.

#### Scenario: Review running

- **WHEN** a session's waiting close left a spec, task, or integration review starting or running
- **THEN** that session's row shows the review indicator while the rest of the session surface stays idle

#### Scenario: Waiting for a covering review

- **WHEN** the session's run waits on a live covering review owned by another session
- **THEN** the row shows the waiting form of the indicator with no spinner

#### Scenario: Verdict settles

- **WHEN** the live review writes its verdict and the next turn starts
- **THEN** the review indicator disappears and the shell's own turn activity takes over

#### Scenario: Orphaned run

- **WHEN** the session has an open review run with no executor
- **THEN** no review indicator is shown for that session

#### Scenario: No review

- **WHEN** the session has no live or waiting review
- **THEN** the row renders its normal status and no review indicator

### Requirement: Review liveness read surface

The plugin SHALL serve a read-only review-liveness surface with two request forms: one live
`session` reports every live, waiting, or recently settled review in that session's workspace, each
entry naming the owning session; a bounded `sessions` list reports only those sessions' entries. It
MUST resolve each session to its workspace, MUST NOT return workspace paths, full prompts, findings
text, or diffs, and MUST NOT steer, block a turn, or write review state. The response SHALL carry
`live` (starting, live, or waiting entries) and `settled` (at most 200 retained settlements per
workspace from the host tail and the durable `.dsh/workflows/records/**` files, selected by
settlement time, deduplicated by run id plus review unit; the durable files supply the latest surviving
record of each unit). A live entry MAY carry the installed definition title and a bounded
assignment preview of the running attempt; it MUST NOT carry the full prompt, prior findings, or
diff. A settled entry SHALL carry the verdict, finding count, and repeated finding classes and
counts, and MUST NOT carry `prompt`. Titles, labels, and the live preview SHALL be rendered through
workspace-aware, credential-aware redaction with separate length caps. Disk-derived `runId`,
`session`, and `definition` SHALL be validated against their producer formats before an entry is
returned, and a malformed record SHALL be skipped without hiding the remaining history. Every
terminal record — including an ERROR written before scheduler admission and a scheduler timeout,
teardown, or changed-input failure — SHALL be retained; a discarded or fenced run MUST NOT surface as
PASS, including from a cached or in-flight durable read. A unit present in `live` SHALL NOT also appear
in `settled`; another unit of the same run MAY appear.

#### Scenario: Live entries are reported

- **WHEN** a workspace has a review run that is starting or running
- **THEN** the surface reports its session, change, definition, title, unit, state, attempt, start time, and any bounded assignment preview

#### Scenario: Settled entries are retained

- **WHEN** a review settles
- **THEN** the surface reports it in `settled` with its verdict, finding count, repeated finding classes, and settlement time until it ages out of the 200-entry tail

#### Scenario: A terminal ERROR before admission is retained

- **WHEN** the reviewer target is unavailable, the service is missing, or the queue is disabled
- **THEN** the recorded ERROR appears exactly once in `settled` for both request forms

#### Scenario: History survives a restart

- **WHEN** the host has no in-memory settlement for an old review
- **THEN** the latest surviving durable record per unit still appears in `settled`, ordered by settlement time

#### Scenario: A malformed record does not hide history

- **WHEN** one durable record is malformed beside a valid settlement
- **THEN** the valid row is still returned and the malformed file is skipped

#### Scenario: A disk-derived identity is validated

- **WHEN** a durable record carries a path-shaped `runId`, `session`, or `definition`
- **THEN** its row is omitted and the serialized response contains no workspace path

#### Scenario: A discarded run is hidden from a cached scan

- **WHEN** a durable scan caches a PASS and the run is then fenced or discarded
- **THEN** a read before the cache expires omits that settled row

#### Scenario: A prompt preview is live-only

- **WHEN** a review settles and the same run remains in the feed
- **THEN** the live entry MAY carry the preview and the settled entry never carries `prompt`

#### Scenario: Workspace form includes another session's run

- **WHEN** the requesting session is idle and another live session in the same workspace runs the review
- **THEN** the single-session form reports that review and names the owning session

#### Scenario: Session list form is session-attributed

- **WHEN** the request names only session A and the review is owned by session B
- **THEN** the response omits B's entry, so a sidebar row and the panel show only their own session's reviews

#### Scenario: Closed sessions are skipped

- **WHEN** a requested session id is not live in the host
- **THEN** the response omits it instead of failing the read

#### Scenario: Empty result

- **WHEN** the requested scope has no live, waiting, or retained settled review
- **THEN** both arrays are empty

#### Scenario: Ambiguous request

- **WHEN** a request carries neither form, both forms, or more than 100 session ids
- **THEN** the surface refuses the call with a bounded reason

#### Scenario: Read-only

- **WHEN** a caller uses any method other than a read
- **THEN** the surface refuses the call and no review state or turn is changed

#### Scenario: Prompt boundary

- **WHEN** a rendered prompt contains a workspace path or a credential-shaped value
- **THEN** the response carries the redacted, bounded form and no workspace path

### Requirement: Review surfaces are inert without the engine

When the workflows engine is not installed, the plugin SHALL register no session-row indicator and
no review-liveness surface, and the surfaces that do not depend on the engine SHALL keep working.

#### Scenario: Engine absent

- **WHEN** the workflows plugin is not installed in the profile
- **THEN** the session list and the rest of the observability view register nothing new and report no error

### Requirement: Review header item

The plugin SHALL render one header item showing `N reviews` (singular `1 review`) with a spinner
only while a review starts or runs, the static glyph otherwise, and the count visible at every width.
It SHALL render nothing when no visible review exists. `N` SHALL be the open count (starting,
running, waiting, due) when any exists, otherwise the retained settled count. Its accessible name
and tooltip SHALL carry the count and states. The closed trigger SHALL open on click, Enter, or
ArrowDown.

#### Scenario: Reviews render as the engine counters do

- **WHEN** the session has two reviews, one running and one waiting
- **THEN** the header shows `2 reviews` with the 14px ongoing spinner and the same geometry as the subagent and background-job items, and the accessible name names the running and waiting counts

#### Scenario: Finished reviews keep the seat

- **WHEN** no review is open (starting, running, waiting, or due) and one retained settled review is visible
- **THEN** the header shows `1 review` without a spinner, and the accessible name names the settled count

#### Scenario: Due work keeps its count at compact width

- **WHEN** two due units and one retained settled review are visible in a 450px header
- **THEN** the header shows `2 reviews` with the static glyph and a visible count, and the accessible name names the due and settled counts

#### Scenario: No visible review hides the seat

- **WHEN** the session has no starting, running, waiting, or due review and no retained settled row
- **THEN** the header renders no review item and occupies no space

### Requirement: Review panel placement

Clicking the header item SHALL toggle a fixed-position popover rendered through a document-body portal
and placed from the trigger's measured rectangle on open, resize, and scroll. Placement SHALL use
explicit clamped top, left, width, and max-height values and MUST NOT rely on CSS `anchor()` or
`position-anchor`.

#### Scenario: The panel is placed without CSS anchors

- **WHEN** the item opens at any header width
- **THEN** the panel is a child of the document body and receives explicit clamped top, left, width, and max-height values measured from the trigger, updated on resize and scroll, staying inside the viewport

### Requirement: Live review route response shape

The live review route SHALL return `{ live, due, settled }` for every successful request form, and each array SHALL be present even when empty.

#### Scenario: An empty feed keeps all three arrays

- **WHEN** no review is live, due, or settled for the requested sessions
- **THEN** the response carries three empty arrays and omits no key

### Requirement: Review panel rows

The popover SHALL list the visible reviews newest-first by run start time, including due units. Each
row SHALL name the unit or task under review on its first line, falling back to the review type when
that label is absent, and the change plus the review type on a second muted line, plus a status chip
for running, waiting, due, `PASS`, `FINDINGS`, or `ERROR`. Expanding a settled row SHALL show the
verdict summary, finding count, and repeated finding classes.

#### Scenario: A settled review shows its verdict

- **WHEN** the owner expands a settled `FINDINGS` row with two findings
- **THEN** the expanded region shows the verdict summary with two findings and the repeated finding classes

#### Scenario: A due row keeps its start command

- **WHEN** the session has one unstarted due review
- **THEN** the panel lists it with its explicit start action, and the header counts it as open work

#### Scenario: Two phases of one run stay distinct

- **WHEN** one workflow run settles a spec review and an integration review, and the host restarts
- **THEN** both rows survive the restart, each ordered by its own run start time, and dismissing one does not hide the other

### Requirement: Review preview window

Expanding a running row SHALL show its bounded assignment preview in monospace with a copy action.
The preview SHALL be built from change, scope, task or section, digest, and attempt before the length
cap, excluding the bundled instruction body, prior findings, and diffs. A waiting row has no attempt of
its own and SHALL show a pending message without copy; it MUST NOT show the covering run's preview.
The preview SHALL be present on live entries only and released when the review settles.

#### Scenario: A running review expands to its prompt

- **WHEN** the owner expands a running review row that has a rendered prompt
- **THEN** the expanded region shows the bounded preview in monospace and a copy action

#### Scenario: A waiting row has no prompt

- **WHEN** the owner expands a waiting review row covered by another run
- **THEN** the row shows the pending message and no copy action, and never the covering run's preview

#### Scenario: Two tasks show distinct previews

- **WHEN** two task reviews of the same change share the bundled instruction prefix
- **THEN** their previews name their own task ids and text and differ before the cap

### Requirement: Review panel history

The panel SHALL retain recent settlements from the host's live tail and the durable records under
`.dsh/workflows/records/**`, selected by settlement time, deduplicated by run id plus review unit, and
bounded to 200.
The durable store keeps one latest record per unit, so a restart restores the latest surviving
settlement of each unit. A discarded or fenced run MUST NOT surface as PASS.

#### Scenario: Rows are grouped by state

- **WHEN** the panel lists live, due, and settled reviews together
- **THEN** rows are grouped live, then due, then finished, and each group keeps newest-first order

#### Scenario: Opening moves focus into the panel

- **WHEN** the owner opens the panel with Enter, ArrowDown, or a click
- **THEN** the first visible enabled control takes focus; a hover-open that only reveals the panel leaves focus on the page

#### Scenario: The panel's one write action

- **WHEN** the owner activates Stop on a live row
- **THEN** the host fences that run through the session-scoped POST /api/workflows/reviews/cancel; every other panel action is read-only

#### Scenario: Finished reviews stay until cleared

- **WHEN** a review settles while the panel is closed and the owner reopens it
- **THEN** the settled review is still a row until the owner dismisses it or clears the finished tail

#### Scenario: A failed publication rolls back its approvals

- **WHEN** a task or section publication fails or is fenced after writing one portable approval
- **THEN** an approval it created is removed, a replaced approval regains its exact previous bytes unless its producer was fenced (then the failed attempt's approval is removed instead; a fence recorded before a host restart does not replay), the terminal ERROR record stays observable even when a fence follows it, a successor's newer approval is never overwritten (an unreadable destination is left untouched), and a transient cleanup failure is retried rather than dropped

#### Scenario: A late settlement is retained

- **WHEN** a review starts before more than 200 later-started reviews and settles after them
- **THEN** its settlement is retained, because the retained tail is selected by settlement time

#### Scenario: History survives a host restart

- **WHEN** the host restarts and the session reopens its panel
- **THEN** the latest surviving terminal record of each unit appears in the retained tail

#### Scenario: Two runs of one unit restart to the latest

- **WHEN** one unit settles `FINDINGS` and then `PASS`, and the host restarts
- **THEN** the retained tail carries the `PASS` settlement only, because the store keeps one record per unit

### Requirement: Review panel dismissals

The owner's dismissals SHALL be remembered in the browser, merged with the latest value, capped at
200, and synced across controls; `Clear finished` SHALL hide every settled row; a per-row dismiss
hides that review. Dismissals SHALL key a live row by run id, review unit, and status across attempts,
and a settled row by run id, review unit, and verdict; a due row by its obligation identity. One
dismissal MUST NOT overwrite another tab's. New reviews appear first.

#### Scenario: A cleared row reappears only on a status change

- **WHEN** the owner dismisses a running review and that same review later settles
- **THEN** the row reappears in its settled form, while a dismissed settled row stays hidden across polls

#### Scenario: A retry keeps the live dismissal

- **WHEN** the owner dismisses a running review and the same run retries with a new attempt but the same status
- **THEN** the row stays hidden until its status changes

#### Scenario: A due row dismissal names one obligation

- **WHEN** the owner dismisses one due row while another due unit is visible
- **THEN** only that obligation is hidden, and the other due row keeps its start command

#### Scenario: Two tabs dismiss different rows

- **WHEN** two tabs dismiss different rows before either reloads
- **THEN** both rows stay dismissed after a reload

### Requirement: Review panel accessibility

The panel MUST support keyboard operation, a focus trap, Escape and outside-pointer dismissal,
`aria-expanded`/`aria-controls`, and reduced motion. Opening SHALL focus the first visible enabled
control, and Tab/Shift+Tab SHALL cycle only visible enabled controls. Clearing or dismissing the last
visible row SHALL close the panel and move focus to the nearest surviving session-header control.

#### Scenario: Escape closes the panel

- **WHEN** the open panel has focus and the owner presses Escape
- **THEN** the panel closes and focus returns to the header item

#### Scenario: Clearing the last row returns to a surviving control

- **WHEN** the owner clears or dismisses the panel's last visible row
- **THEN** the panel closes and focus moves to the nearest surviving control in the session header

#### Scenario: Keyboard navigation moves between rows

- **WHEN** the open panel has focus and the owner presses ArrowDown, ArrowUp, Home, or End
- **THEN** focus moves to the next, previous, first, or last row button

### Requirement: Review panel read-only and shared

The panel MUST NOT steer, block a turn, or start a review, and MUST reuse the existing live review
read instead of adding a second polling loop. It SHALL keep the settled entries the host retains and
its own dismissed signatures; a failed read MUST keep the last state. The header SHALL identify its
session as the active subscription; the bounded read SHALL reserve that session's place in the next
batch and rotate the remaining places, so no subscribed session is starved.

#### Scenario: Active session is never starved

- **WHEN** the header session subscribes after at least one hundred other sessions, or is already subscribed through a sidebar row
- **THEN** its review feed is read in the next batch, and later batches rotate the remaining sessions so none is starved

#### Scenario: Read failure keeps the last state

- **WHEN** the review feed read fails
- **THEN** the panel keeps the entries it last received instead of disappearing
