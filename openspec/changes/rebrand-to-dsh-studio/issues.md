# Issues and deferred work

Spec-review P1 findings to fold into the plan before implementation completes (2026-12-03, review PASS at digest 9dfc86b9):
- Add `setup-settings` and `dependencies-dashboard` delta specs: `setup-settings` still requires the old row prefix and `dependencies-dashboard` the old `/api/plugins/dsh-setup-dependencies/list` route, so a sync would leave both contracts incompatible with the implementation.
- Task 6.5 must reference the authoritative D10 keep-list (including the Telegram state file, goal-continuity authority paths, and the Settings CSS/DOM identifiers in source, tests, generated `lib/client.js`, and the vendored copy) instead of listing its own exceptions.
- The migration guide must include retargeting row keys inside a saved Settings export (`dsh-setup-settings.json`), because an export stores full row ids and an unmatched id imports nothing.
- The mixed-profile removal instructions must also identify already-selected `@dsh-studio/plugin-*` standalone bundles that must be removed before installing the full setup (never both).
- The installer tarball coverage must exercise one served archive URL and one registry metadata response, asserting the retained digest matches the served bytes.
- Rollback must document how to fetch the pinned legacy commit from the renamed repository (or preserve a local source) because the old Git URL may not resolve, and rehearse rollback on the throwaway copy.
- The design needs a short Risk posture section for the new installer inputs (trusted sources, staging/target boundaries, data-loss definition, accepted P1 budget).

Spec-review P1 follow-ups (second round, 2026-12-03, review PASS at digest 1174152b):
- Task 6.7/7.2 must keep the migration rehearsal and the Hindsight check away from the owner installation: use the dogfood installer flags `-NoHindsight` and `-NoDesktopShortcut`, and the isolated home plus controlled prerequisites from `scripts/validate-installer.ts`, because `Set-HindsightPaths` still defaults to `~/.hindsight` and a repair write would touch owner files while the throwaway profile hashes pass.
- `scripts/validate-installer.ts` `runGitCase` sets `STUB_INSTALLED_VERSION` to `0.0.0-stub` while passing a real checkout; with D6 version verification those success fixtures will fail. Read the version from the passed setup manifest and reserve the stale stub for the explicit mismatch case.
- Task 6.6 must not promise an HTTP 404 for the old installer URL: D9 allows the raw URL to redirect. State that the old identity is retired and may redirect or return 404, give the canonical new command, and describe the legacy-profile refusal path.

Decision (2026-12-03): the Settings UI label stays "DSH setup" in this change. The proposal, design and tasks never name it, and renaming it would also require a MODIFIED `Page anatomy and visible states` requirement; file a follow-up if the owner wants "DSH Studio".
