# Verification evidence

Recorded for the serial integration step of `add-setup-settings-page`.

## Gate results

Run from the implementation worktree, in this order:

| Command                              | Result                                                              |
| ------------------------------------ | ------------------------------------------------------------------- |
| `pnpm build`                         | exit 0; 24 packages, 6 client bundles                               |
| `git diff --exit-code` after build    | clean                                                               |
| `pnpm gen`                           | exit 0; 757 generated files for 24 plugins                          |
| `pnpm gen:check`                     | `757 generated files match (24 plugins)`                            |
| `git diff --exit-code` after gen      | clean                                                               |
| `pnpm typecheck`                     | no errors                                                           |
| `pnpm lint`                          | exit 0 (existing warnings/infos only)                               |
| `pnpm validate:repo`                 | 1614 files, 24 plugins, AGENTS.md 15980 bytes, no problems          |
| `openspec validate ... --strict`     | `Change 'add-setup-settings-page' is valid`                         |
| `pnpm validate:composition`          | exit 0; setup bundle composes on DSH 0.2.2-rc.2                     |
| `pnpm validate:installer`            | exit 0; `install.ps1` enables the setup on DSH 0.2.2-rc.2           |

Per the lane instructions the serial full `pnpm check`/`pnpm test` is deferred to the lead under
concurrent review load. Targeted suites covering every changed package pass:

```text
packages/plugin-settings/test          (5 files, 70 tests)
plugin-worktrees live-config, policy, schedule
plugin-goal-continuity live-config, config, package
plugin-workflows live-config, volatile-set, review-config, review-queue, review-scheduler
=> 207 passed, 0 failed
```

Pre-existing/unrelated failures observed while running broader files on this host (all verified as
not caused by this change):

- `plugin-goal-continuity/test/checkpoint.test.ts` — "writes the documented record example" expects
  `lanes` without `idDigest`; `storedLanes` in the source at `HEAD` always writes it. The test was
  already inconsistent on the branch base.
- `plugin-workflows/test/review.test.ts` — one git-backed integration test hit
  `git update-index failed: The operation was aborted` under review load (the known timeout flake
  class).
- `plugin-worktrees/test/host-index.test.ts` — the two live-agent revalidation tests exceed the 40 s
  per-test budget under concurrent load; both pass with a 120 s timeout (70 s and 193 s observed).

## Live verification (Web dev host, throwaway DSH_HOME)

Composition: `packages/setup` linked into a fresh `dev` profile under a throwaway `DSH_HOME`
(`%TEMP%`), host served on 127.0.0.1:3181, driven through headless Chrome via CDP. The Desktop
profile and the live Harness home were not used.

Observed on the built page:

1. **Section and rows.** The Settings dialog shows the `DSH setup` nav entry. The section lists
   exactly `Goal continuity (dsh-setup-goal-continuity)`, `Workflows (dsh-setup-workflows)`, and
   `Worktrees (dsh-setup-worktrees)`. No other row appears.
2. **File-only note.** The note renders all nine categories (question timeout, Hindsight, goal
   switches, watchdogs, mirrored thresholds, workflow mirror/verify/reviewers, sweep time, MCP
   fleet, observability).
3. **Save without reload.** `worktrees.staleDays` changed from the inherited `7` to `8` and saved:
   the form reported `Saved and applied to the running plugin.`, and after switching to General and
   back to the section the input still read `8` (Host value, no page reload).
   `workflows.reviewQueue.maxAttempts` changed `3` → `4` and saved the same way.
4. **Explicit markers.** After saving, the changed field shows `Explicit value in the profile`; the
   untouched fields show `Explicit default (same as inherited)`.
5. **Value reset.** `Reset values` on Worktrees reported `Inherited values restored.` and
   `staleDays` returned to the inherited `7`. The unset operation named only the visible editable
   path (`staleDays`); no secret slot exists in any of the three listed rows, so the secret-survival
   behavior is covered by the unit test with a configured secret slot (no live row declares one).
6. **Export.** Exported file saved as `exported-settings.json` in this change directory. It contains
   only explicit values, sorted rows/keys, version 1:

   ```json
   {
     "version": 1,
     "settings": {
       "dsh-setup-workflows": {
         "reviewQueue": { "baseDelayMs": 5000, "maxAttempts": 4, "maxDelayMs": 60000 },
         "timeouts": { "review": 1800000 }
       },
       "dsh-setup-worktrees": {
         "autoRemove": "managed",
         "minIdleMinutes": 15,
         "staleDays": 9
       }
     }
   }
   ```

   The page reported `0 non-portable value(s) were excluded`.
7. **Export → import no-op.** Applying the exported file reported both rows `unchanged`; no write
   occurred.
8. **Misspelled field.** Changing `"staleDays"` to `"staleDayz"` and importing rejected only that
   row: `dsh-setup-worktrees rejected (refused): "staleDayz" is not an editable, portable field of
   dsh-setup-worktrees`; the real `staleDays` stayed `9`.
9. **Sparse document.** Importing a document containing only the Workflows row reported only
   `dsh-setup-workflows unchanged`; Worktrees kept its configured `9`.

The page was loaded through the composed setup bundle (the new `dsh-setup-settings` row is in the
generated patch), so the verification also proves the package is vendored and mounted by the setup.

## Residual limits

- The listed rows declare no secret slot, so the live run cannot demonstrate a configured secret
  surviving reset; the fake-secret unit test does (`reset` emits only non-secret `unset` paths).
- Import/export live scenarios were driven through the real UI; the Nuphus MCP browser refused the
  loopback dev host (SSRF guard), so a headless Chrome CDP session was used instead.
