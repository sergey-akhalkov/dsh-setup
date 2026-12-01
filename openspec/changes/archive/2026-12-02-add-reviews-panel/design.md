# Design

## Context

The review seat lives in `conversation.session.header.actions` beside the engine's own
`conversation.session.header.actions` occupants. The engine's `SubagentCatalogAction` and
`JobListAction` are the house pattern: a `Button`/trigger with `min-height: 28px`, `font-size: 12px`,
`line-height: 18px`, a 14px activity slot (the `StateDot` ongoing spinner while work runs, a static
glyph otherwise), a compact 28px square under a 460px container query, and a
`MenuSurface` portaled to `document.body` with explicit viewport coordinates measured from the trigger
(the host header clips and masks its content, so the panel must leave that subtree; `react-dom` is a
browser-module-table external and is never bundled). The review seat currently uses its own 12px dot
and `Reviews · N` text with no button. The host's live review read is
`GET /api/workflows/reviews/live`, one shared poll for every mounted surface, and the scheduler
already owns review liveness and settlement.

## Decision 1 — copy the subagent/job control, not its data model

The trigger reuses the engine's exact geometry and state split: the `StateDot state="ongoing"`
spinner (14px) while any visible review is starting or running; the static
`IconChecklistOutlineRegular` otherwise; the count stays visible at the 460px container query while
the trigger sizes to its contents. The panel copies the jobs popover's scroll behavior and row/panel
tokens, but not its CSS anchor placement: it is a fixed-position surface with explicit top, left,
width, and max-height, clamped to the viewport and remeasured on resize and scroll. The client source
still uses the repository's `Button` primitive for every action, with the engine's class geometry
overriding its base sizing.

## Decision 2 — durable settlements, client-only dismissals

The live route only knows pending runs, so the host feed merges the in-memory settlements reported by
the scheduler (including every terminal ERROR written before admission) with the terminal records
under `.dsh/workflows/records/**`. The two sources are deduplicated by run id plus unit (the
executing review step, so a spec and an integration review in one run stay distinct), selected by
settlement time, and capped at 200. Each restored row keeps its original run start time from durable
run metadata, with settlement time as the fallback, so the panel's newest-first order survives a
restart. The durable record's `settledAt` is the actual publication time and `time`
stays the attempt start; older records fall back to the completion of their own
review step, resolved through the run's producing definition (which may differ
from the record's store, as change-intake writes the spec-review store), and only
then to `time`. The panel's `since` is
the run creation time recovered
from the bounded, workspace-contained run metadata, with the publication time as
the fallback. The durable store writes one latest record per unit (`<phase>.json` or
`tasks/<taskId>.json`), so it can restore only the latest surviving settlement of each unit; the
in-memory tail carries the current host session's recent settlements. A discarded or fenced run is
removed from the tail and the disk cache as soon as the discard is observed, so a cached or in-flight
scan started before the discard cannot serve its PASS. A run that already published a terminal ERROR
is the exception: fence cleanup keeps that record and its feed row observable while suppressing its
PASS, so a recorded failure survives a late fence. The disk scan reads the 1,000 most recently
modified record files of up to 10,000 scanned files (depth 6), stays inside the workspace via
`readWorkspaceFile`, and caches briefly so a 4-second poll does not re-read the tail; a malformed
record is skipped and never fails the scan. A restart therefore keeps the latest surviving review per
unit.

The client remembers a dismissal as a run id plus status signature in guarded local storage, writing
one storage entry per signature so two tabs dismissing different rows cannot overwrite each other;
reads merge every entry, keep the newest 200, and a cross-tab storage event applies the same set. The
settled signature is run id plus unit plus verdict, the live signature is run id plus unit plus
status, and a legacy unitless live key is ignored because its unit cannot be identified, so it cannot
hide another phase of the same run. Because the signature
includes the status, a live review dismissed while running reappears when it settles, and a settled
run that later settles with a different verdict reappears. "Clear finished" appends every visible
settled row's signature.

## Decision 3 — one feed, bounded data, route remains the trust boundary

The route response grows a `settled` array next to `live` and the existing `due` array and returns all
three for every request form; each due row keeps its explicit start command and its obligation
identity. The list form stays session-attributed; the workspace form includes another session's
reviews. A
settled run and unit that is still in `live` during the poll overlap is dropped from `settled`, so a
review never lists twice; another unit of the same run stays visible. Each live entry may carry `title` (the installed definition's display name) and
`prompt` (a bounded assignment preview built from change/scope/task/digest/attempt before the cap,
never the instruction body, prior findings, or diff). The scheduler keeps that preview per run id
only until settlement, clears it when a retry has no new preview, and releases it on settlement, so
settled entries never carry `prompt`. Titles, labels, and previews pass a workspace-aware,
credential-aware redaction (the exact workspace is replaced first so a path adjacent to punctuation
still matches, then the shared sanitizer redacts credentials and applies the length cap). The route
re-applies the redaction at its boundary. Disk-derived `runId`, `session`, and `definition` are
validated against their producer formats before a row is built; a record whose identity looks like a
path is skipped, and the route re-applies the check, so a malformed record cannot leak the workspace
path. A file that fails to decode is skipped without failing the scan. No workspace path, full
prompt, findings text, or diff is exposed.

## Decision 4 — a pure view model under a thin React shell

`review-panel-view.ts` owns the trigger wording (singular/plural), newest-first order, two-line row
text, verdict/prompt summary, dismissal signatures, persistence bounds, and the arrow/Tab index
maths. `review-header.tsx` owns only state, refs, the fixed-position surface, and handlers. This
keeps the component tests possible without a DOM renderer and matches the repository's existing
pure-view pattern.

## Risk posture

This is a local, single-user desktop/web status control in a developer tool. There is no
multi-tenant boundary and no credential handling. The panel starts nothing and writes no review
state except Stop: that action fences one live run, and only when the resolved session owns it in
the resolved workspace; it never starts, schedules, or archives a review. Its only persistence is a
bounded dismissal list in the browser's local storage for this origin. Data loss is limited to the dismissal list; review history is
re-read from durable records. The host's failed-publication rollback touches only the approvals
that attempt wrote: created approvals are removed, replaced approvals are restored byte-for-byte
under the record lock and only while the file still belongs to that attempt, so a failed or fenced
review cannot erase another reviewer's archive evidence. The sensitive-data risk is bounded to the running reviewer preview and
the definition title, both redacted and bounded by the workspace-aware sanitizer review records use.
A failure in this chrome must not block the app: the panel renders from the existing poll, and an
absent or malformed feed renders no seat. Inside that posture, a mistake that exposes a
workspace path or an unbounded prompt is still P0; a visual mismatch with the subagent/job control or
a lost dismissal is P1.

## Risks and rollback

- The fixed-position panel is portaled to the document body and measured from the trigger. The
  header's clipping and masking sit on the inline subtree, so the portal is what keeps the panel
  usable; focus, Escape, and outside-pointer dismissal use the panel ref and the trigger ref.
- The durable scan reads the 1,000 most recently modified of up to 10,000 scanned record files, depth
  6, and caches for five seconds. A workspace above the scanned bound reports the newest of what it
  scanned, not a complete archive; the store's one-file-per-unit shape also limits a restart to the
  latest settlement of each unit.
- Rollback is restoring the read-only seat and dropping the `settled` array; the route addition and
  the record scan are additive.

## Migration

No config or record format changes. The old `header.reviews` copy keys are removed with the old
seat; the new panel keys are additive. The accepted `Live review header indicator` and
`Indicator read-only and shared` requirements in the workflow-observability spec are
removed by this change's delta; the `Review header item` and `Review panel read-only and shared`
requirements replace them; when this change
is synced, drop those pending requirements only because the replacements carry the same due-inclusive
open count, settled fallback, visible compact-width count, single read, active subscription, and
read-failure state. Existing live clients ignore the unknown `settled` array.

## Rollback recovery across a plugin reload

The scheduler persists its held-rollback registry to the workspace-contained `.dsh/workflows/pending-restores.json` (bounded to 32 entries and 256 KiB) on every hold, reloads it on the first enqueue of that workspace, and resumes the retries under the workspace approval lock; entries leave the file after a confirmed restore or a verified successor. This stays process metadata, never part of the portable approval schema. Still process-local: the set of fenced run ids, so a fence recorded before a host restart cannot suppress a restore the replacement host performs.

## Review threshold and deferred hardening

This unit has passed its third review round. After this threshold only a new in-envelope P0 blocks archiving; remaining out-of-envelope approval-transaction hardening (a persistent fenced-run registry across host restarts, unwinding two pending replacements of one path, and recovery of a registry write interrupted by a reload) is deferred to the follow-up change captured in openspec/changes/add-reviews-panel/issues.md. The scenarios this change owns are the single failed publication: created approvals removed, replaced approvals restored byte-for-byte, a fenced producer's evidence suppressed, terminal ERROR preserved, and transient locks retried while the host lives.
