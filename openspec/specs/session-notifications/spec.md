# session-notifications Specification

## Purpose
Defines when a running DSH GUI gets the owner's attention: which session events raise a signal, which
channels deliver it on the Web GUI and the Desktop app, when it stays silent, and how it degrades when
a channel is unavailable. It closes the gap between "the state dot changed" and "the owner, who is in
another application, learns about it".

## Requirements

### Requirement: Finished-turn signal

The system SHALL raise one finished signal for a root session's stop after a quiet debounce. Every
observed restart SHALL invalidate a pending signal, and the next stop SHALL get its own full window; a
stop superseded by a restart MUST NOT signal. A resumption after the debounce MAY signal, because the
goal watchdog continues a goal after a longer idle period.

#### Scenario: Turn finishes while another application is in front

- **WHEN** a root session stops running and the client is not focused on it
- **THEN** one finished signal is delivered for that session

#### Scenario: Restart inside the window

- **WHEN** a session stops, restarts inside the debounce window, and stops again
- **THEN** exactly one signal is delivered, after the second stop's full window, and the superseded
  stop never signals

### Requirement: Pending-interaction signal

The system SHALL raise a waiting signal when a session gains a pending interaction — approval,
question, or plan review — without the finished debounce, identified by the session and the
interaction key. A replacement interaction in the same session SHALL keep one actionable notice. The
notice SHALL close when its interaction is answered or gone from a fresh snapshot.

#### Scenario: Approval appears while the owner is away

- **WHEN** a session acquires a pending approval and the client is not focused on it
- **THEN** a waiting signal is delivered and stays until the approval is answered

#### Scenario: One interaction replaces another

- **WHEN** a snapshot replaces approval A with question B without an empty snapshot between
- **THEN** one notice for B stays actionable and the page title counts the session once

#### Scenario: Interaction answered elsewhere

- **WHEN** a pending interaction of a signalled session disappears in a fresh snapshot because it was
  answered through another client or another tab
- **THEN** the waiting notification closes, its title contribution disappears, and no new signal is
  raised

### Requirement: Suppression while the owner is looking

The client SHALL stay silent when it has focus, its main panel shows the conversation, and it retains
the affected session. When the client has focus but shows another session, or shows a panel other
than the conversation, only channels inside the application window MAY be used.

A window whose document reports `visibilityState === 'hidden'` SHALL count as unfocused even when the
platform still reports focus.

#### Scenario: Answer visible on screen

- **WHEN** a noticed turn finishes in the session a focused client retains while its conversation
  panel is showing
- **THEN** no channel delivers a signal

#### Scenario: Settings panel is open

- **WHEN** a session finishes while the focused client retains it but displays the Settings panel
- **THEN** an in-application notice and the sound are used, and no operating-system notification is
  raised

### Requirement: One delivery path per event

The system SHALL deliver each signal through exactly one visible path: the operating-system
notification when the window is unfocused or hidden, the in-application notice when it is focused,
and the in-application notice when the operating-system channel cannot deliver. A signal observed
twice SHALL produce one notification, identified by its tag.

#### Scenario: Unfocused window

- **WHEN** a completed or waiting signal fires while the window is unfocused
- **THEN** exactly one operating-system notification is posted and no in-application notice is added

#### Scenario: Hidden window

- **WHEN** a signal fires while `document.visibilityState` is `hidden`, even if the platform reports
  focus
- **THEN** exactly one operating-system notification is posted and no in-application notice is added

#### Scenario: Focused window

- **WHEN** a signal fires while the window is focused and the session is not visible
- **THEN** exactly one in-application notice is added and no operating-system notification is raised

#### Scenario: Permission denied

- **WHEN** a signal fires while the window is unfocused and the browser permission is denied or the
  Notification interface is absent
- **THEN** the in-application notice carries the signal and no operating-system notification is raised

#### Scenario: Duplicate observation

- **WHEN** the same queued signal is observed again before it is answered
- **THEN** no second notification is posted, and the existing one stays

### Requirement: Multiple clients of one origin

The system SHALL NOT coordinate between clients of the same origin. Each open client SHALL decide and
deliver independently, so more than one client open at once MAY deliver the same signal. The system
MUST NOT claim origin-wide single delivery, and the documentation SHALL state the limit and recommend
one open client.

#### Scenario: Two tabs open

- **WHEN** two tabs of one origin observe the same session finish
- **THEN** each may deliver its own signal and neither is required to suppress for the other

### Requirement: Notification channels

The system SHALL provide four channels, each with one job: an in-application notice, a sound, an
operating-system notification, and a page-title trace. A waiting signal SHALL persist in the notice
when the window is focused, and in the title trace in every case, until answered; the notification
adapter SHALL request persistence where supported, and an owner-dismissed notification MUST NOT clear
the pending state. When the interaction is answered or disappears from a fresh snapshot, the
in-application notice and the tagged operating-system notification SHALL close. A finished signal MAY
expire.

#### Scenario: Owner dismisses the operating-system notification

- **WHEN** the owner dismisses a waiting notification while the interaction is still pending
- **THEN** the title trace and the pending state remain, and answering the interaction clears them

#### Scenario: Signal expires

- **WHEN** a finished notice has been shown for its display duration and the session stays unviewed
- **THEN** the notice disappears, the title trace keeps naming that session, and the session state is
  unchanged

### Requirement: Finished-signal precedence

A finished signal SHALL leave a page-title trace until viewed, SHALL raise the operating-system
notification when the window is unfocused or hidden and that channel can deliver, SHALL use the
in-application notice when the window is focused or that channel cannot deliver, and SHALL play the
sound only when enabled and unlocked and either the operating-system channel did not deliver or the
turn ran longer than a short threshold. A turn already running when the client first observed it SHALL
count as long.

#### Scenario: Short turn with the operating-system channel available

- **WHEN** a five-second turn finishes unfocused, the permission is granted, and the window is hidden
- **THEN** the operating-system notification and the title trace carry it and no sound is played

#### Scenario: Short turn without operating-system permission

- **WHEN** a five-second turn finishes unfocused, the permission is unset, and audio is unlocked
- **THEN** the in-application notice, the sound, and the title trace carry it

#### Scenario: Turn started before the page loaded

- **WHEN** the client first observes a session that is already running, and it stops two seconds later
- **THEN** the turn counts as long and the sound may be played

### Requirement: A signal is never invisible

A signal SHALL leave a page-title trace and SHALL reach a cue channel when one is enabled and can
deliver. The trace SHALL survive a host rewrite of the document title: after a rewrite it SHALL be
reapplied while it remains, and clearing it SHALL preserve the host's latest title.

#### Scenario: Audio locked and permission unset

- **WHEN** a turn finishes unfocused before any user gesture and the operating-system permission is
  unset
- **THEN** the title trace carries the finished session and no channel throws

#### Scenario: Host rewrites the title

- **WHEN** the host rewrites the document title while an unseen finished session remains
- **THEN** the trace is reapplied, and viewing the session removes it and keeps the host's latest title

### Requirement: Trace lifetimes

Viewing a session SHALL clear its unseen finished trace and MUST NOT clear a waiting trace. A waiting
trace SHALL persist until its interaction is answered or gone from a fresh snapshot.

#### Scenario: Approval opened but not answered

- **WHEN** the owner opens a session with a pending approval and does not answer it
- **THEN** the waiting trace and its notice remain

#### Scenario: Approval answered after viewing

- **WHEN** the owner answers that approval
- **THEN** the waiting trace and its notice clear and no new signal is raised

### Requirement: Operating-system notification content

The operating-system notification SHALL use the session title as its title, so the owner can tell
which session needs attention, and the bundle's fixed short event text as its body. The body MUST NOT
add message text, tool output, a path, or a credential, and no session content beyond the title the
GUI already shows SHALL be included. An integer count of settled sessions SHALL be the only variable a
summary may add, and a summary SHALL name no single session. The session identity SHALL travel only in
the activation handler.

#### Scenario: Waiting interaction from a named session

- **WHEN** an approval waits in a session titled "Fix the parser" while the window is unfocused
- **THEN** the operating-system notification title is "Fix the parser" and its body names the approval

#### Scenario: Summary of three sessions

- **WHEN** three sessions finish within the coalescing window
- **THEN** the operating-system notification reports the count of three and names no single session

#### Scenario: Event text carries no session content

- **WHEN** a session whose message contains a path or a secret-like value finishes unfocused
- **THEN** the operating-system notification body stays the fixed event text and no message text, tool
  output, path, or credential is added

### Requirement: Burst coalescing

The system SHALL combine finished signals that occur within a short window into one summary. Waiting
signals MUST NOT be combined. The burst SHALL play one sound when at least one member qualifies for
the sound channel and the rate limit permits it, and otherwise no sound.

#### Scenario: Several short sessions finish together

- **WHEN** three five-second turns finish within the window with the operating-system channel granted
- **THEN** one summary is delivered and no sound is played

#### Scenario: Burst with one long turn

- **WHEN** a burst contains a turn longer than the threshold
- **THEN** one summary is delivered and one sound is played

#### Scenario: Mixed burst

- **WHEN** one session finishes and two approvals arrive within the same window
- **THEN** one finished summary and two separate waiting notices are shown, and one sound is played

### Requirement: Delivery-time recheck

A session observed as viewed SHALL be removed from a queued burst immediately, in addition to the
final check. Before a coalesced burst is delivered, the system SHALL recheck the master switch and the
visible conversation, drop sessions now viewed, recompute the count, and deliver nothing when the
batch is empty.

#### Scenario: Session viewed before the burst fires

- **WHEN** a session finishes and the owner opens it before the coalescing window closes
- **THEN** the burst omits that session, and it delivers nothing when that session was the only member

#### Scenario: Session opened and left again

- **WHEN** a session finishes, the owner opens it, and the owner switches to another session before
  the burst fires
- **THEN** the burst still omits the opened session

#### Scenario: Notifications disabled before the burst fires

- **WHEN** the owner turns the master switch off before a queued burst is delivered
- **THEN** the burst delivers nothing

### Requirement: Opening the signalled session

Activating a notice or a notification SHALL call the page's `window.focus()` so the window comes to
the front when the platform lets the page do so. When the activation names one session and a safe
session-opening service is available, it SHALL select that session and open no other; without that
service it SHALL only front the window. Activating a multi-session summary SHALL open no session. On
the Desktop, a window hidden in the tray is restored by the tray, not by the page, so activation SHALL
only change what the window shows when it returns.

#### Scenario: Click on a waiting notification in the browser

- **WHEN** the owner activates the operating-system notification of a waiting session
- **THEN** the window comes to the front and that session becomes the retained session

#### Scenario: Click on a notification while the Desktop window is in the tray

- **WHEN** the owner activates the notification while the native window is hidden
- **THEN** the session is selected and the window is restored only by the tray

#### Scenario: Click on a burst summary in the browser

- **WHEN** the owner activates the summary notification of three settled sessions
- **THEN** the window comes to the front and no session is opened

#### Scenario: Click on a burst summary while the Desktop window is in the tray

- **WHEN** the owner activates a summary while the native window is hidden
- **THEN** the window stays hidden, no session is opened, and the current selection is unchanged

### Requirement: Preferences and defaults

The system SHALL offer one preference row in Settings → General with a master switch, a sound switch,
and an operating-system switch, and the three SHALL default to enabled so a new machine delivers
signals without visiting Settings. A disabled master switch SHALL suppress every channel. Preferences
SHALL persist across a reload of the same origin.

#### Scenario: Fresh installation

- **WHEN** the plugin loads for the first time on a machine with no stored preferences
- **THEN** all three switches are enabled

#### Scenario: Notifications disabled

- **WHEN** the owner turns the master switch off and a turn finishes
- **THEN** no channel delivers a signal

### Requirement: Storage unavailability

The system SHALL guard acquisition of its preference store. When access throws or returns no store, it
SHALL use the three in-memory defaults and SHALL keep delivery and preference changes working for the
current page.

#### Scenario: Preference store access throws

- **WHEN** acquiring the preference store throws during startup
- **THEN** the three defaults apply, delivery works, and a preference change applies for the current
  page

### Requirement: Permission and degradation

When the browser has not granted notification permission, the system SHALL keep the notice, sound,
and title channels and SHALL offer one control that requests the permission. A denied permission SHALL
disable only the operating-system channel. The sound channel SHALL be released by the first user
gesture and SHALL stay silent until then. A surface without the Notification interface or without
audio support SHALL drop only the affected channel.

#### Scenario: Permission not yet asked

- **WHEN** a signal needs the operating-system channel and the browser permission is unset
- **THEN** the in-application notice, the sound, and the title deliver, and one actionable control
  requests the permission

#### Scenario: Notification interface unavailable

- **WHEN** the page runs without the Notification interface
- **THEN** the in-application notice, sound, and title channels still deliver and no error is surfaced
  to the owner

### Requirement: Dismissal

A finished notice SHALL be dismissible and SHALL stay dismissed. A waiting notice SHALL NOT be
dismissible while its interaction is pending, so an unanswered request cannot lose its only cue.

#### Scenario: Escape on a finished notice

- **WHEN** the owner presses Escape while a finished notice is shown
- **THEN** the notice closes and does not return for that signal

#### Scenario: Escape on a waiting notice

- **WHEN** the owner presses Escape while a waiting notice is shown
- **THEN** the notice stays until its interaction is answered or gone

### Requirement: Root sessions only

The system SHALL signal sessions the client catalog identifies as roots: a session with a parent, or
with a subagent origin, is not a root and MUST NOT signal. A seeded fork carries no lineage in the
catalog and SHALL be treated as a root session; the system does not claim to distinguish it from a
fresh session.

#### Scenario: Subagent row present in the catalog

- **WHEN** a subagent child listed in the client catalog settles while its parent continues running
- **THEN** no attention signal is raised for that child

#### Scenario: Seeded fork settles

- **WHEN** a seeded fork with no parent and no subagent origin settles
- **THEN** it is treated as a root session and may raise a finished signal

### Requirement: Surface parity

The browser Web GUI and the Desktop app SHALL signal the same events with the same channels. The two
surfaces MUST differ only in channel availability and permission state, never in which session events
raise a signal.

#### Scenario: Desktop window hidden in the tray

- **WHEN** a turn finishes while the Desktop window is hidden in the tray and the renderer is alive
- **THEN** the operating-system notification and the sound are delivered exactly as for an unfocused
  browser window
