# Spec Delta

## ADDED Requirements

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

## MODIFIED Requirements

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

## REMOVED Requirements

### Requirement: Live review header indicator

**Reason**: Superseded by the Review header item requirement above; the panel is now the header control.

### Requirement: Indicator read-only and shared

**Reason**: Superseded by the Review panel read-only and shared requirement above; the header item and the panel share one read, one active subscription, and the same read-failure state.
