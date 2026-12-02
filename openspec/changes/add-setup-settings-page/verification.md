# Live verification (task 3.4)

Environment: throwaway `DSH_HOME` in `%TEMP%` (profile `dev`, linked from the lane worktree's
`packages/setup`), host on `127.0.0.1:3191`, headless Edge over CDP. The shared 3080 dev host was
never accessed or reloaded; the live `~/.dsh` was never used. A temporary bundle
`@dsh-setup/fixture-settings` added two setup-prefixed fixture rows (one with a profile-patch secret,
one with an explicit default), then was removed from disk afterwards.

Observed:

1. Rows: `Showing 5 of 5 rows` — the three converted rows plus the two fixtures; values read from the
   mirrored config.
2. Save without reload: `worktrees.staleDays` 7→8 on blur showed `Saved and applied to the running
   plugin.`, explicit marker, same page.
3. Conflict: another writer set the same field; the blur write was refused with the conflict line and
   the refreshed stored value kept.
4. Reset + secret: `Reset values` restored inherited values; the configured secret survived in the
   profile patch.
5. Export → import no-op: export reported `0 non-portable value(s) excluded`; re-import reported
   `applied: 0 · unchanged: 3` and wrote nothing. Exported document:
   `{"version":1,"settings":{"dsh-setup-fixture":{"mode":"a","note":"custom-note"},"dsh-setup-fixture-plain":{"mode":"a","note":"custom-note"},"dsh-setup-worktrees":{"autoRemove":"managed","minIdleMinutes":15,"staleDays":8}}}`
   (the worktree siblings appear because the accepted DSH 0.2.2-rc.5 volatile-object rebuild
   materializes them on write — issue #29).
6. Misspelled field: `"staleDayz"` rejected only that row (`not an editable, portable field`);
   the real value stayed 8.
7. Sparse document: naming only `reviewQueue.maxAttempts` reported unchanged; other rows untouched.
8. Equal-to-inherited import: applying the inherited value removed the fixture's profile entry
   (unnamed explicit default dropped) and the page showed `All values are inherited.`
9. File-only note: all categories render, including `checkpoint.maxBlocks` with its workflows-retro
   owner, export timers, MCP fleet, and observability rows.
10. 560 px: fixture fields stack in one column; the last card is fully visible, normal viewport
    scroll, no sticky bar.

Export text note: the exported file ended `}\n` after the client-bundle fix
(`JSON.stringify(document, null, 2) + '\n'`); the previous template literal left four spaces after
the trailing newline via the bundle's line prefix.
