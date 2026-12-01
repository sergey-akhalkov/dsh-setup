# Proposal

## Why

The session header's review seat is a read-only `Reviews · N` label with a 12px dot and no
interaction. The owner's counter-example is the engine's own `200 subagents` and background-job
items: a 28px text trigger with a 14px spinner that opens a dropdown of inspectable rows. The review
seat also disappears the moment a review settles, so the owner cannot see the verdict or clear the
finished work, and there is no way to inspect what a running reviewer was asked.

## What Changes

- Roll back the approvals a failed or fenced review publication wrote: approvals the attempt created are removed, replaced approvals are restored byte-for-byte, and the terminal ERROR record stays observable so a failed review cannot erase another reviewer's archive evidence.

- Replace the read-only `Reviews · N` seat; the panel stays read-only apart from one explicit action, Stop on a live review, which fences that session's run with an interactive `N reviews` item (singular
  `1 review`) matching the subagent/background-job trigger: the shell's 14px ongoing spinner only
  while a review starts or runs, a static review glyph otherwise, and the same 28px height, 12px
  typography, spacing, hover, and narrow-width collapse. The item shows the live and waiting count
  when any review is open, otherwise the retained settled count, and it renders nothing — no
  `0 reviews`, no space — when no visible review exists.
- Clicking the item opens an anchored popover (the background-jobs pattern) that lists reviews
  newest-first by start time. Each row is two lines — the unit or task under review, then the change
  and review type — with a status chip (`running` with the spinner, `waiting`, `PASS`, `FINDINGS`,
  `ERROR`), a chevron, and a per-row dismiss control. A row expands to the settled verdict summary
  (finding count and repeated finding classes) or, while running, the bounded assignment preview
  (monospace, scrollable, with a copy action). A waiting row shows a pending message without a copy
  action, and a settlement never carries the preview. "Clear finished" removes the retained settled
  rows. The panel has a focus trap, Escape and outside-pointer dismissal, `aria-expanded`/
  `aria-controls` (the first visible control on open), row keyboard movement, and reduced-motion
  handling; clearing or dismissing the last visible row closes the panel and moves focus to the
  nearest surviving header control.
- Keep settled reviews in the panel instead of dropping them on settlement: the host retains a
  bounded in-memory tail of recent settlements and merges it with the durable per-unit records into
  a 200-entry feed selected by settlement time, newest first. The durable store keeps one latest
  record per unit, so a restart restores that latest record, not every past run of the unit. The
  client remembers dismissals by run id plus status in guarded local storage, one entry per
  signature so concurrent tabs cannot overwrite each other's dismissal, capped at 200 and synced
  across mounted controls; a cleared review that settles again reappears. New reviews appear at the
  top.
- Extend the review feed minimally: each live entry may carry the installed definition title and a
  bounded, path/credential-redacted excerpt of the running attempt's rendered assignment; a new
  `settled` array carries verdict, finding count, repeated class/count pairs, settlement time, and
  title. Disk-derived run id, session, and definition are validated against their producer formats,
  and one malformed record never hides the valid history. The route stays the trust boundary and
  still exposes no workspace path, full prompt, findings text, or diff.
- No review start, scheduling, record, verdict, gate, or archive behavior changes. The panel is
  read-only apart from Stop, the one action that fences a live run owned by the requesting session,
  and it reuses the existing shared poll.

## Capabilities

### Modified Capabilities

- `workflow-observability`: the session-header review seat becomes an interactive, retained review
  panel, and the review-liveness read gains the settled tail plus the bounded running prompt and
  definition title.

## Impact

- `packages/plugin-workflows` host: the review attempt exposes its rendered prompt; the scheduler
  reports bounded settlement facts; the host retains the settled tail; the live route returns
  `{ live, settled }`.
- `packages/plugin-workflows` client: the shared store decodes the settled half, the header panel is
  rewritten on the engine's subagent/job control pattern, and the locale dictionary gains the panel
  copy.
- Tests, `docs/workflows.md`, the plugin metadata locale, and this OpenSpec change.
