# Live verification (task 3.4)

Environment: throwaway `DSH_HOME` (`.tmp/settings-live/home`, `dev` profile from the `web` template,
setup bundle linked from the lane worktree) with a temporary fixture bundle adding two
`dsh-setup-` rows — a number/default row and a secret row. Host on `127.0.0.1:3181` (3191 was not
listening), headless Edge over CDP. The Desktop and shared dev profiles were never used, and the host
and browser were stopped afterwards. Evidence (reports, screenshots, export dump) lives under
`.tmp/settings-live/`; this file records the observed results.

## Observed

1. Rows: the three converted rows plus the two fixtures; the file-only note renders all categories
   including `checkpoint.maxBlocks` with its workflows-retro owner, export timers, MCP fleet, and
   observability rows.
2. Writes without reload: `worktrees.staleDays` blur and the `goal-continuity` checkbox each saved
   inline (`Saved and applied to the running plugin.`) on the same page.
3. Conflict: a competing Host mutation produced the conflict line and the refreshed stored value
   while keeping the draft.
4. Reset + secret: `Reset values` restored inherited values; the configured secret record survived
   and was never named by the reset write.
5. Export → import no-op (first run, the saved file in this directory): export reported
   `applied: 0 · unchanged: 3` on re-import of the exact download retained as
   `exported-settings.json` (three rows: two fixtures and the Worktrees row), and the profile patch
   stayed byte-identical. A later fixture run exported four rows with two secrets excluded and
   re-imported as `unchanged: 4`; that download was not retained, so it is recorded here as a second
   observation and is not the file in this directory.
6. Misspelled field: rejected only its row (`refused`), the real value intact.
7. Sparse document: `unchanged: 1`; other rows untouched.
8. Equal-to-inherited import: applied with effective values preserved. This Host kept the unnamed
   explicit-default record instead of dropping it — allowed by the spec's "may", recorded as observed.
9. 560×800: single column (497px), last card fully visible, `elementFromPoint` at its bottom is the
   card itself, no sticky overlay, horizontal overflow 0.
10. 375×800 (below the compact breakpoint): single column (312px), Worktrees card top 251.97 /
    bottom 702.14 fully inside the viewport and the scroller at maximum scroll, `elementFromPoint` at
    the card bottom is the card, zero fixed/sticky overlapping elements, horizontal overflow 0.

## Open

- `pnpm test` still has one unrelated real failure in `plugin-workflows` (`review-host.test.ts`
  "supersedes a verdict-less interrupted round with one fresh reviewer", from `c9ef0834`) plus load
  flakes that pass in isolation; neither belongs to this change.
- A host-level regression test for the recovery retry (failed write for A reported by id, retry
  touching only A while a resumed B stays running) is recorded in `issues.md`.
