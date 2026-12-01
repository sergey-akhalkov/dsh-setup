# Design

## Context

The session-subagent catalog is owned by DeepSeek Harness: the host appends one
`subagent/catalog` entry per direct child, and the client renders one flat list with no grouping or
filter. A measured session held 107 direct children — 96 external review rows and 11 local
subagents — and the review rows are non-navigable leaves. The catalog cannot be changed from this
repository.

## Decision 1 — caller delivery on external reviews creates no catalog row

On DSH 0.2.2-rc.2 the subagent service reserves a child name only for parent delivery
(`SubagentManager.startExternal`), and `establishExternalCatalogChild` runs only when that
reservation exists. An external review started with `delivery: 'caller'` therefore produces **no**
catalog entry and no service settlement notice. The change is a delivery switch, not a new parent:

- The parent stays the working session, so the subagent tree root, the active-child pool,
  descendant draining on session teardown, local-provider cataloging, child name inheritance, and
  delegated policy are unchanged.
- Caller delivery applies only to external providers. In-process providers keep parent delivery and
  their local child entry; the switch is decided per start, not per session.
- A `reviewDisplay: 'quiet' | 'parent'` switch (default `parent`) keeps the old delivery path.
  Historical catalog rows recorded before the switch stay untouched.

Alternatives rejected:

- **A hidden desk parent**: caller delivery already suppresses the row, so the desk would add a
  second tree root, a separate admission pool, an undrained review tree at session teardown, and
  cross-provider route inheritance for no display benefit.
- **A catalog patch in DSH**: correct and behavior-free, but outside this repository and blocked by
  the single-slot catalog component.

## Decision 2 — the engine forwards one notice per published activation

With caller delivery the service sends no notice, so the runner forwards it. The notice unit is the
**published activation**, the same unit the service's parent delivery notifies:

- **Completed**: the review answer and closing text.
- **Fulfilled non-completed**: the actual stop reason, any supplied provider diagnostic, and any
  available partial reviewer text (the Codex provider returns collected output on `max-tokens`) —
  the same material the service notice keeps.
- **Rejected**: a generic error notice with stop reason `error`; the original rejection is rethrown
  unchanged and remains the workflow's failure classification. The **forwarded notice** carries no
  raw exception text. Existing gate diagnostics are out of scope: `review.ts` still records the
  rethrown message and the gate may steer its bounded text, unchanged by this change.

The message is built structurally — `{ id: randomUUID(), role: 'user', content, source: { kind:
'subagent-settled', form: 'notice', summary, stopReason, senderSessionId } }`, frozen with its
content. The type comes from the already imported Agent API (`Parameters<Agent['steer']>[0]`), so
the package declares no new dependency and no runtime DSH import.

A delivery failure is logged and never replaces the verdict or the provider rejection; a rejected
activation's original error still reaches the classifier.

### The effective-mode gate

Waking a session during its descendant drain is the unsafe case. The pinned runtime's
`SubagentManager.drainDescendants` marks the root in a private `closingRoots` set and disposes
published activations through a manager-owned controller; it does **not** abort the signal held by
the runner, exposes no drain state, and the idle parent stays registered. The service avoids waking
in that window with a private check the plugin cannot perform. Therefore:

- A capability probe first exercises the real forwarder: it must deliver a notice and wake an
  ordinary idle parent, then settle the same kind of activation during a real drain and observe
  whether a turn starts. The probe outcome is recorded per DSH version; the suite never fails
  merely because the drain case starts a turn.
- The gate is applied to the **effective delivery mode** of every activation, not just to the owner
  default: when the runtime lacks a proven drain-safe wake, even an explicit `reviewDisplay:
  'quiet'` resolves to parent delivery before the start.
- The evidence is **bound to the running host**: the plugin reads the installed version from the
  host's `profileContext` service (`installAnchor` → the adjacent `@deepseek-ai/dsh` manifest,
  whose package name and version are verified) and compares it with the probed version. It never
  reads the shell environment, which `dsh-shell-env` derives per command and which can be absent,
  stale, or inherited from another installation. An absent context, an unreadable or foreign
  manifest, a different version, or a failed probe at the matching version is unproven: an explicit
  `quiet` still resolves to parent delivery, and the owner default becomes `quiet` only for the
  probed version with a passing probe. A later supported host upgrade therefore needs a new probe.

## Decision 3 — the review header trigger counts the full feed

The Client half's `conversation.session.header.actions` entry (`order: 15`, between the subagent
count at 10 and background jobs at 20) already owns this slot: its `ReviewHeader` occupant renders the
`ReviewsControl` button that opens the review panel, and this change updates its count and ongoing
state rather than adding a second status occupant. The trigger reads the existing shared review feed
(`/api/workflows/reviews/live`, four-second poll) through `useReviewFeed`, the full feed the panel
consumes; `useLiveReviews` drops settled entries, so it cannot keep a retained settled row on screen.
The trigger shows `N reviews` (singular `1 review`): the open count (starting, running, waiting, and
due) when any exists, otherwise the retained settled count, and it renders nothing when no row is
visible. The 14px ongoing spinner appears only while a review is starting or running; a waiting-only,
due-only, or settled-only set shows the static glyph. Click, Enter, and ArrowDown still open the panel, and the panel's measured
placement, per-row dismissal, "Clear finished", focus trap, Escape and outside-pointer close, and
keyboard movement stay as they are; the accessible name and tooltip carry the count and the states
present, so a due or retained settled row can still be opened and dismissed through the trigger. The store's bounded read reserves the header's explicitly marked session in the next
batch and rotates the remaining places, so no subscriber is starved; the trigger never adds a second
poll and keeps its last state on failure.

## Configuration

The workflows row gains optional `reviewDisplay: 'quiet' | 'parent'` (default `parent`). The
effective mode is resolved per start: an unproven or differently versioned runtime resolves every
request, explicit or not, to parent delivery. `packages/setup/defaults.yml` sets the owner default
`quiet` only for the probed version; otherwise it stays `parent`. `pnpm gen` regenerates the setup
patch.

## Risk posture

- **Deployment and trust boundary**: the workflows host runs in-process on the owner's machine and
  delivers reviewer output only to the session that started the review. No remote or shared path
  is added.
- **Exposure**: the forwarded notice carries the closing or partial reviewer text, the stop reason,
  and a provider diagnostic only when supplied — the material task 1.7 names. A supplied structured
  result stays with the workflow result and is never added to the transcript notice. A rejected
  activation contributes a generic error notice; the gate's existing bounded diagnostics are
  unchanged. Reviewer output is untrusted text inside the session transcript.
- **Data loss**: none. Catalog rows are display-only; the change removes new rows, never rewrites
  or deletes historical ones. Review records, verdicts, and approvals keep their formats.
- **P1 defect budget**: the delivery switch and notice forwarding are the failure-prone paths; a
  wrong notice must not change a verdict, record, or gate outcome, and the switch restores the old
  path without data migration.

## Risks

- The drain probe may keep the effective mode `parent` on the pinned runtime; the quiet display then
  ships disabled until a DSH drain signal exists, and the catalog noise stays.
- Notice volume grows with retries, matching parent delivery; a burst is bounded by the scheduler's
  attempt cap.
- The version binding makes every supported host upgrade require a new probe; a stale probe simply
  keeps parent delivery, never an unsafe quiet.
- The docs still claim reviews appear in the delegating session's catalog; they must be updated
  with the switch and the owner default, or they will misdescribe the profile.
