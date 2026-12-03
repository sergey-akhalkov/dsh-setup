# Issues and deferred work

Spec-review P1 findings to fold into the plan before implementation completes (2026-12-03, review PASS at digest 9dfc86b9):
- Add `setup-settings` and `dependencies-dashboard` delta specs: `setup-settings` still requires the old row prefix and `dependencies-dashboard` the old `/api/plugins/dsh-setup-dependencies/list` route, so a sync would leave both contracts incompatible with the implementation.
- Task 6.5 must reference the authoritative D10 keep-list (including the Telegram state file, goal-continuity authority paths, and the Settings CSS/DOM identifiers in source, tests, generated `lib/client.js`, and the vendored copy) instead of listing its own exceptions.
- The migration guide must include retargeting row keys inside a saved Settings export (`dsh-setup-settings.json`), because an export stores full row ids and an unmatched id imports nothing.
- The mixed-profile removal instructions must also identify already-selected `@dsh-studio/plugin-*` standalone bundles that must be removed before installing the full setup (never both).
- The installer tarball coverage must exercise one served archive URL and one registry metadata response, asserting the retained digest matches the served bytes.
- Rollback must document how to fetch the pinned legacy commit from the renamed repository (or preserve a local source) because the old Git URL may not resolve, and rehearse rollback on the throwaway copy.
- The design needs a short Risk posture section for the new installer inputs (trusted sources, staging/target boundaries, data-loss definition, accepted P1 budget).
