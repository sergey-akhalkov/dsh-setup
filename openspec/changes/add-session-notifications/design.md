# Design

## Context

See proposal.md for motivation and the delta spec for the required behavior.

The running GUI already computes the facts this feature needs. The client service `uiSession` exposes
`sessionStatus`: per session `running`, the highest-precedence `pendingInteraction` (its `key` changes
when a request is replaced), and `completionUnread`. The shipped sidebar renders its state dot from it,
and a plugin reaches it through `ctx.get('uiSession')`, a pattern the setup already uses in
`packages/plugin-dependencies/src/client/handoff.ts`.

Five verified facts shape the decisions:

- **The client catalog lists children.** `dsh-api-session-controller/src/client/sessions/service.ts`
  builds `list.byId` with projected child rows carrying `parentId` and `origin: 'subagent'`, so
  catalog membership is not a root test; lineage is.
- **Seeded forks are indistinguishable.** `src/commands.ts` creates a fork with `isSeeded: true`, and
  the client projection carries neither `isSeeded` nor a parent for it.
- **Titles are generated.** `dsh.json` selects `dsh-experimental-session-titles-bundle`, which composes
  a title from human prompts, so a title can repeat a path or a secret-like value.
- **The conversation can be hidden behind another panel.** `dsh-client-ui-layout` renders
  `activePanelId ?? 'conversation'` (`AppFrame.tsx`) and `DocumentTitle.tsx` rewrites
  `document.title` from the active panel and the selected session title, so retention alone does not
  mean the answer is on screen, and a title trace must survive a rewrite.
- **A goal can continue long after a turn ends.** The `goal-continuity` watchdog resumes an idle goal
  after `watchdogGraceSeconds` (60 in `packages/setup/defaults.yml`; `evaluateWatchdog` in
  `packages/plugin-goal-continuity/src/host/index.ts`).

Two slots are free and additive: `shell.overlay` (a list slot declared by the layout package) and
`settings.general.item` (one preference row on the General page). The client-only bundle shape is the
documented decoration template: an empty `apply()` Host half plus a `dsh.client` manifest entry.

## Goals / Non-Goals

**Goals:** one code path for both surfaces; silence when the owner sees the answer in the client that
would notify; a persistent signal for a blocked agent; no new dependency, Host service, or network.

**Non-Goals:** remote or phone delivery (Telegram bridge change); Electron main-process features
(window flash, taskbar badge, tray menu, restoring a hidden window); distinguishing a failed turn from
a successful one; distinguishing a seeded fork from a fresh session; coordinating several clients of
one origin.

## Risk posture

- **Trusted:** the Harness process, the profile, and the machine's OS notification centre. The plugin
  makes no network call, so nothing leaves the machine.
- **Exposure:** the operating-system notification uses the session title as its title — the same
  title the window already shows, so the owner recognizes the session — and the bundle's fixed short
  event text as its body. It MUST NOT add message text, tool output, a path, or a credential; a
  summary carries an integer count and no session title. The session identity travels in the
  activation handler only. A generated session title can repeat prompt content, the same exposure as
  the window title; any additional session text in an OS notification is P0.
- **Mis-delivery:** a notification naming a child session, surviving an interaction answered
  elsewhere, or appearing while the client shows the answer, is P1. A duplicate across two open
  clients is P1 by declared limitation.
- **Persistence:** three booleans in `localStorage`; no session text is stored.
- **Availability:** a missing or refused channel degrades to the others without an exception reaching
  the console.
- **Accepted P1 budget:** one sound suppressed inside a burst; a summary that opens no session; a
  finished signal for a goal resumed after the watchdog; a finished signal for a seeded fork; a
  duplicate signal while two clients are open; a Desktop window that stays in the tray after
  activation; an owner-dismissed operating-system notification while its approval is still pending,
  because the in-app notice and the title trace remain.

## Decisions

### D1. Client-side delivery, not a host-side notifier

A Host plugin could spawn a shell toast and would survive a closed tab, but it adds a process per
notification, a platform-specific script, and a failure mode the owner cannot see, and it renders no
in-application notice. The client delivers both surfaces with one module. Alternatives rejected:
`node-notifier` or PowerShell from the Host, patching the Electron shell (DSH-owned), changing the
shipped GUI.

Trade-off: a closed browser tab is silent; the Telegram bridge owns that gap.

### D2. Four channels, one job each

| Channel | Job | Permission |
| --- | --- | --- |
| in-application notice in `shell.overlay` | window focused, session not visible; fallback into the window when the system channel cannot deliver | none |
| synthesized two-tone sound | bring the eyes back | user-gesture unlock |
| `Notification`, title = session title, body = fixed event text | window unfocused or hidden | browser prompt, Desktop granted |
| page-title trace | persistent count of waiting and unseen finished sessions | none |

The sidebar dot already covers "in the app, looking at the list", so nothing is added there.

### D3. Edges, invalidation, keyed reconciliation

- finished: `running` true to false for a root session. Every observed restart invalidates the pending
  signal, and the next stop starts a new full window. A first snapshot already showing a non-running
  session produces no edge; a first snapshot showing a running session starts a clock, and if the stop
  arrives later the turn counts as long (D4).
- waiting: keyed by `(sessionId, interaction.key)`. A present key with no notice opens one; a snapshot
  that replaces approval A with question B closes A and opens B; a key whose notice is no longer
  present closes it. This is how an answer given in another tab clears the notice.
- the 60 s goal watchdog is out of reach of the 2 s window, so a later resumption may signal; the
  spec bounds the guarantee the same way.

Source fallback: `uiSession` when present; otherwise a `sessions.list` observer still delivers
finished signals (`running` is on the catalog row), while the waiting trigger degrades to nothing.

### D4. Channel precedence

One matrix, so the spec's scenarios and the implementation cannot disagree:

1. root sessions by lineage (`parentId === undefined` and `origin !== 'subagent'`); a seeded fork is
   treated as root (D7);
2. every signal leaves a page-title trace: an unseen finished trace is cleared by viewing its session,
   while a waiting trace survives viewing and clears only when its interaction is answered or gone;
3. the client stays silent when it is focused, its active main panel is the conversation, and it
   retains the session;
4. a focused client showing another session or another panel: notice and sound, no OS notification;
5. an unfocused or hidden window: the OS notification when it can deliver and no in-app notice, so a
   signal never appears twice; when the OS channel cannot deliver, the in-app notice takes that path.
   The sound plays only when enabled and unlocked and either the OS channel did not deliver or the
   turn exceeded 15 s (an unobserved start counts as long);
6. no visible notice and no sound delivery: the title trace alone carries the signal;
7. finished signals coalesce within 5 s into one summary; waiting signals never coalesce; the burst
   plays one sound when at least one member qualifies (waiting always qualifies; finished qualifies
   under rule 5) and the 5 s rate limit permits it, otherwise none;
8. a queued finish is removed the moment its session is observed viewed, so opening and leaving again
   before the burst cannot resurrect it; before a coalesced burst is emitted, the master switch and
   the visible conversation are rechecked, sessions now viewed are dropped, the count is recomputed,
   and an empty batch emits nothing. The same recheck runs before any queued signal, so a decision
   made at enqueue time cannot surface after the owner opened the answer or disabled notifications.

### D5. Consent, audio, and activation

`Notification.permission` is read at delivery time; `default` skips the OS channel and the control in
the notice and the settings row requests it from a gesture; `denied` disables only that channel. Audio
is unlocked by the first user gesture anywhere in the page; before that the sound channel is skipped,
and the notice, title, and OS channels carry the signal.

Activation calls `window.focus()` first. When a session name is present it then calls
`uiWorkspace.openSession(sessionId)` only if that safe service exists, with the id captured in the
handler and never rendered; without the service it only fronts the window. On the Desktop, the native
window is owned by the main process and a hidden window is restored by the tray, not by the page, so
activation guarantees selection and not restoration; a summary changes nothing while the window is
hidden. The documentation states it.

A notification carries a tag derived from its signal identity (session plus interaction key, or a
finished session, or a summary timestamp). Showing a replacement for an existing tag closes the
previous notification first, and the engine emits each waiting key once, so a duplicate observation
posts nothing new. Answering the interaction or observing it gone calls the adapter's dismiss for its
tag, which closes that notification. A waiting notification is created with `requireInteraction` where
the platform supports it, but the owner can always dismiss a notification. Dismissal clears neither
the pending state, the title trace, nor an existing in-app notice; only answering the interaction or
observing it gone clears them.

### D6. Preferences in the page, defaults on

`localStorage` key `dsh-setup-notifications` stores `{ enabled, sound, system }`, all default true, so
a new machine works before Settings is visited. A malformed value resets; a failed write keeps the
in-memory value for the session. Acquisition itself is guarded: a `SecurityError` from the storage
getter or a `null` store falls back to the three in-memory defaults, so a client with blocked storage
still delivers and still applies a change for the current page. Preferences are per origin, not per
profile; moving them to a Host config would add a schema, a Host half, and setup-settings wiring for
three booleans.

### D7. Declared limits

- **Several clients:** each client decides and delivers independently; duplicates are possible and
  the spec says so. Origin-wide coordination was considered and dropped: presence heartbeats,
  election, leases, and handover produced more failure modes than the duplicate they prevent, for a
  case the owner avoids by keeping one client open.
- **Seeded fork:** the projection carries no lineage for it, so it is treated as a root session.
- **Tray restoration:** outside the renderer; activating a session notification selects the session
  for when the window returns, and activating a summary changes nothing while the window is hidden.
- **`uiSession` drift:** `engines.dsh` pins the range, a shape test locks the snapshot, and the
  `sessions.list` fallback keeps finished signals.

## Risks / Trade-offs

- [Duplicates with two open clients] → declared and documented; one client is recommended.
- [Seeded fork notifies] → named; a test pins the behavior.
- [Goal resumed after the 60 s watchdog] → the guarantee is bounded to the debounce.
- [`uiSession` drift] → pinned range, shape test, tested fallback.
- [Audio blocked before the first gesture] → title and OS channels deliver; the sound joins after the
  first gesture.
- [Host rewrites the title] → the trace is reapplied; viewing clears it and keeps the host's latest
  title.
- [A generated session title repeats prompt text on the OS] → the title is the one the GUI already
  shows; no message text, tool output, path, or credential is added by the plugin.
- [Windows Focus Assist suppresses toasts] → no mitigation; sound and title still fire.
- [Double cue from the OS sound plus the plugin sound] → the notification is created with
  `silent: true`.

## Migration Plan

- Adding the row needs no migration; an existing profile picks it up with the next install or update.
- Rollback is disabling row `dsh-setup-notifications`; the stored preference key stays inert.
- No stored data and no session-format change, so a downgrade loses nothing.

## Verification

- Pure unit tests: both edges, no edge on page load, restart-then-stop invalidation with only the
  second stop signalling after its own window, keyed replacement A to B with one notice and one title
  count, an answer clearing a notice, the lineage predicate with a projected child row, a seeded fork
  treated as root, the precedence matrix including the panel condition, the unknown-start rule, the
  15 s rule in both OS states, the title-only fallback, the burst sound eligibility for an all-short
  burst and a burst with one long turn, the mixed burst, the rate limit, the delivery-time recheck
  after a session is viewed and after the master switch is disabled, a queued finish dropped by a
  brief view that leaves again, and the two trace lifetimes.
- Client tests: an unfocused or hidden window posting one OS notification with the session title and
  the fixed event body and no in-app notice, a focused window adding one in-app notice and no OS
  notification, a denied or missing permission falling back to the in-app notice, a duplicate
  observation posting one notification, the click calling `window.focus()` and selecting the session
  only through an available safe service, the summary click fronting only, the summary count with no
  session title, the title trace surviving a host rewrite, clearing an unseen finish on view while an
  unanswered approval keeps counting and clears when answered, answering closing the tagged
  notification, Escape on a finished notice and on a waiting notice, an owner-dismissed notification
  leaving the pending state and the title trace intact, the audio unlock path, the storage acquisition
  throwing with the in-memory defaults still delivering, and granted, denied, and missing
  `Notification` interfaces.
- Manual acceptance in a throwaway Harness home with a fresh browser profile whose unset permission
  is verified: first run before permission, after granting, unfocused window, five-second turn with
  permission unset, clearing a dismissed notification's remaining cue, a session whose title contains
  a path, the Settings panel open while a retained session finishes, an approval answered in a second
  tab, the OS click opening the session, and the summary click opening nothing. Desktop cases are the
  owner's.
