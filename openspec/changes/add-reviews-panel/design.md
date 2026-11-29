# Design

## Context

The review seat lives in `conversation.session.header.actions` beside the engine's own
`conversation.session.header.actions` occupants. The engine's `SubagentCatalogAction` and
`JobListAction` are the house pattern: a `Button`/trigger with `min-height: 28px`, `font-size: 12px`,
`line-height: 18px`, a 14px activity slot (the `StateDot` ongoing spinner while work runs, a static
glyph otherwise), a compact 28px square under a 460px container query, and a
`MenuSurface` fixed-positioned against the trigger's CSS anchor (the engine portals its copy, but
the workflows client package has no `react-dom` dependency, so this panel stays an inline
fixed-position surface). The review seat currently uses its own 12px dot and `Reviews · N` text
with no button. The host's live review read is
`GET /api/workflows/reviews/live`, one shared poll for every mounted surface, and the scheduler
already owns review liveness and settlement.

## Decision 1 — copy the subagent/job control, not its data model

The trigger reuses the engine's exact geometry and state split: the `StateDot state="ongoing"`
spinner (14px) while any visible review is starting or running; the static
`IconChecklistOutlineRegular` otherwise; the count text hides under the same 460px container query
while the glyph stays. The panel copies the jobs popover's fixed placement, position-try fallbacks,
scroll behavior, and row/panel tokens. The client source still uses the repository's `Button`
primitive for every action, with the engine's class geometry overriding its base sizing.

## Decision 2 — retain settlements in host memory, dismissals in client storage

The live route only knows pending runs. Reporting settled reviews from a disk scan would read the
record directories on every poll and could expose archived changes. Instead the scheduler's existing
`onSettled` hook carries bounded facts (verdict, finding count, repeated classes, attempt, settlement
time, the attempt's prompt) to the host, which keeps at most 20 settled entries per workspace in
memory, newest-first keyed by run id. This adds no writes and no second poll. A restart loses the
retained tail; the panel is a live-status surface, not the record archive, and the record remains on
disk. The client remembers a dismissal as a run id plus status signature in guarded local storage
(`dsh-setup-workflows-reviews-dismissed`, at most 200 entries). Because the signature includes the
status, a live review dismissed while running reappears when it settles; a settled review that is
dismissed stays hidden until a new settlement of that run id. "Clear finished" appends every visible
settled row's signature.

## Decision 3 — one feed, bounded data, route remains the trust boundary

The route response grows a `settled` array next to `live` and returns both for every request form.
The list form stays session-attributed; the workspace form includes another session's reviews. A
settled run that is still in `live` during the poll overlap is dropped from `settled`, so a review
never lists twice. Each live entry may carry `title` (the installed definition's display name) and
`prompt` (the prepared attempt's rendered text). The scheduler keeps the prepared prompt per run id
until settlement; both live and settled output pass `sanitizeReviewText`, which redacts paths,
credentials, and secret-shaped values and bounds the text to 2000 characters. The route re-applies
label and prompt redaction at its boundary. No workspace path, full prompt, findings text, or diff is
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
browser's local storage for this origin. Data loss is limited to the in-memory settled tail on a
host restart, which already happens to the live entries and does not touch review records. The
sensitive-data risk is bounded to the running reviewer prompt, which is already the reviewer's input
and is redacted and bounded by the same sanitizer review records use. A failure in this chrome must
not block the app: the panel renders from the existing poll, and an absent or malformed feed reads
as `0 reviews`. Inside that posture, a mistake that exposes a workspace path or an unbounded prompt
is still P0; a visual mismatch with the subagent/job control or a lost dismissal is P1.

## Risks and rollback

- The panel's `position-try` anchor CSS needs a current Chromium; the jobs pattern already relies on
  it in the same header, and the fallback keeps the panel inside a 12px inset.
- Retaining settlements in memory is per host process. If the owner needs a durable history, the
  next step is a bounded read of recent review records, not a larger in-memory list.
- Rollback is deleting the `setOpen`/panel branch and restoring the read-only seat; the route's
  `settled` array is additive and can stay for other consumers.

## Migration

No config or record format changes. The old `header.reviews` copy keys are removed with the old
seat; the new panel keys are additive. The pending `quiet-review-subagents` delta's `Live review
header indicator` requirement is superseded by this change's `Review header item`; when this change
is synced, that pending requirement should be dropped rather than carried into the main spec.
Existing live clients ignore the unknown `settled` array.
