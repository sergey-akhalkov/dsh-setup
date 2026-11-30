# Design

## Context

The review seat lives in `conversation.session.header.actions` beside the engine's own
`conversation.session.header.actions` occupants. The engine's `SubagentCatalogAction` and
`JobListAction` are the house pattern: a `Button`/trigger with `min-height: 28px`, `font-size: 12px`,
`line-height: 18px`, a 14px activity slot (the `StateDot` ongoing spinner while work runs, a static
glyph otherwise), a compact 28px square under a 460px container query, and a
`MenuSurface` with explicit viewport coordinates measured from the trigger (the engine's copy uses
CSS anchors and a portal; the host header did not open that way, and the workflows client package has
no `react-dom` dependency, so this panel is an inline fixed-position surface placed by
`getBoundingClientRect` on open, resize, and scroll). The review seat currently uses its own 12px dot
and `Reviews · N` text with no button. The host's live review read is
`GET /api/workflows/reviews/live`, one shared poll for every mounted surface, and the scheduler
already owns review liveness and settlement.

## Decision 1 — copy the subagent/job control, not its data model

The trigger reuses the engine's exact geometry and state split: the `StateDot state="ongoing"`
spinner (14px) while any visible review is starting or running; the static
`IconChecklistOutlineRegular` otherwise; the count text hides under the same 460px container query
while the live spinner stays. The panel copies the jobs popover's scroll behavior and row/panel
tokens, but not its CSS anchor placement: it is a fixed-position surface with explicit top, left,
width, and max-height, clamped to the viewport and remeasured on resize and scroll. The client source
still uses the repository's `Button` primitive for every action, with the engine's class geometry
overriding its base sizing.

## Decision 2 — durable settlements, client-only dismissals

The live route only knows pending runs, so the host feed merges three sources: the in-memory
settlements reported by the scheduler (including every terminal ERROR written before admission), the
terminal records under `.dsh/workflows/records/**`, and the durable scan's bound of 200 entries.
Settlements are keyed by run id, ordered newest settlement first, and capped at 200; a discarded or
fenced run is never treated as a PASS. The disk scan is bounded (1,000 files, depth 6), stays inside
the workspace via `readWorkspaceFile`, and is cached briefly so a 4-second poll does not re-read the
tail. A restart therefore keeps the owner's review history. The client remembers a dismissal as a
run id plus status signature in guarded local storage
(`dsh-setup-workflows-reviews-dismissed`, at most 200 entries); writes merge the latest persisted
value and notify every mounted control, and a cross-tab storage event applies the same set. Because
the signature includes the status, a live review dismissed while running reappears when it settles; a
settled review that is dismissed stays hidden until a new settlement of that run id. "Clear finished"
appends every visible settled row's signature.

## Decision 3 — one feed, bounded data, route remains the trust boundary

The route response grows a `settled` array next to `live` and returns both for every request form.
The list form stays session-attributed; the workspace form includes another session's reviews. A
settled run that is still in `live` during the poll overlap is dropped from `settled`, so a review
never lists twice. Each live entry may carry `title` (the installed definition's display name) and
`prompt` (a bounded assignment preview built from change/scope/task/digest/attempt before the cap,
never the instruction body, prior findings, or diff). The scheduler keeps that preview per run id
only until settlement, clears it when a retry has no new preview, and releases it on settlement, so
settled entries never carry `prompt`. Titles, labels, and previews pass a workspace-aware,
credential-aware redaction (the exact workspace is replaced first so a path adjacent to punctuation
still matches, then the shared sanitizer redacts credentials and applies the length cap). The route
re-applies the redaction at its boundary. No workspace path, full prompt, findings text, or diff is
exposed.

## Decision 4 — a pure view model under a thin React shell

`review-panel-view.ts` owns the trigger wording (singular/plural), newest-first order, two-line row
text, verdict/prompt summary, dismissal signatures, persistence bounds, and the arrow/Tab index
maths. `review-header.tsx` owns only state, refs, the fixed-position surface, and handlers. This
keeps the component tests possible without a DOM renderer and matches the repository's existing
pure-view pattern.

## Risk posture

This is a local, single-user desktop/web status control in a developer tool. There is no
multi-tenant boundary, no credential handling, and no destructive operation: the panel starts
nothing, writes no review state, and its only persistence is a bounded dismissal list in the
browser's local storage for this origin. Data loss is limited to the dismissal list; review history is
re-read from durable records. The sensitive-data risk is bounded to the running reviewer preview and
the definition title, both redacted and bounded by the workspace-aware sanitizer review records use.
A failure in this chrome must not block the app: the panel renders from the existing poll, and an
absent or malformed feed reads as `0 reviews`. Inside that posture, a mistake that exposes a
workspace path or an unbounded prompt is still P0; a visual mismatch with the subagent/job control or
a lost dismissal is P1.

## Risks and rollback

- The fixed-position panel is measured from the trigger, not portaled. If an ancestor creates a
  fixed containing block (`transform`, `filter`, `contain`, `will-change`), the panel can be clipped;
  the measured placement keeps normal headers usable, and the approved path is a primitive portal or
  a real `react-dom` dependency if the host ever needs one.
- The durable scan is bounded (1,000 files, depth 6, 200 retained) and cached for five seconds. A
  workspace with more than 1,000 terminal records reports the most recent files' settlements, not a
  complete archive.
- Rollback is restoring the read-only seat and dropping the `settled` array; the route addition and
  the record scan are additive.

## Migration

No config or record format changes. The old `header.reviews` copy keys are removed with the old
seat; the new panel keys are additive. The pending `quiet-review-subagents` delta's `Live review
header indicator` requirement is superseded by this change's `Review header item`; when this change
is synced, that pending requirement should be dropped rather than carried into the main spec.
Existing live clients ignore the unknown `settled` array.
