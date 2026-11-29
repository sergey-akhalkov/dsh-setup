# Proposal

## Why

The session header's review seat is a read-only `Reviews · N` label with a 12px dot and no
interaction. The owner's counter-example is the engine's own `200 subagents` and background-job
items: a 28px text trigger with a 14px spinner that opens a dropdown of inspectable rows. The review
seat also disappears the moment a review settles, so the owner cannot see the verdict or clear the
finished work, and there is no way to inspect what a running reviewer was asked.

## What Changes

- Replace the read-only `Reviews · N` seat with an interactive `N reviews` item (singular
  `1 review`) matching the subagent/background-job trigger: the shell's 14px ongoing spinner while
  a review starts or runs, a static review glyph otherwise, and the same 28px height, 12px
  typography, spacing, hover, and narrow-width collapse. The item is always present; `0 reviews`
  opens an empty panel.
- Clicking the item opens an anchored popover (the background-jobs pattern) that lists reviews
  newest-first. Each row is two lines — the review title and the change/spec under review — with a
  status chip (`running` with the spinner, `waiting`, `PASS`, `FINDINGS`, `ERROR`), a chevron, and a
  per-row dismiss control. A row expands to the settled verdict summary (finding count and repeated
  finding classes) or, while running or waiting, the bounded input prompt (monospace, scrollable,
  with a copy action). "Clear finished" removes the retained settled rows. The panel has a focus
  trap, Escape and outside-pointer dismissal, `aria-expanded`/`aria-controls`, row keyboard
  movement, and reduced-motion handling.
- Keep settled reviews in the panel instead of dropping them on settlement: the host retains a
  bounded newest-first tail (20 per workspace) of recent settlements in memory, and the client
  remembers dismissals by run id plus status in guarded local storage, so a cleared review that
  settles again reappears. New reviews appear at the top.
- Extend the review feed minimally: each live entry may carry the installed definition title and a
  bounded, path/credential-redacted excerpt of the running attempt's rendered prompt; a new
  `settled` array carries verdict, finding count, repeated class/count pairs, settlement time, and
  title. The route stays the trust boundary and still exposes no workspace path, full prompt,
  findings text, or diff.
- No review start, scheduling, record, verdict, gate, or archive behavior changes. The panel is
  read-only and reuses the existing shared poll.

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
