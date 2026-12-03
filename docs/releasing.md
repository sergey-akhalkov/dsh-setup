# Releasing

A push to `main` is not a release request: release only when the owner asks, and do not wait for CI
when the local checks pass. The release below is the whole procedure for that ask.

Each release publishes one artifact: the static plugin market directory (`index.json` plus icons)
that the Discover tab reads. GitHub Pages serves it from the tagged commit, and every listed version
is pinned to that commit. The release also publishes the one-command installer at
`https://raw.githubusercontent.com/sergey-akhalkov/dsh-studio/main/install.ps1`.

## Prerequisites

- The repository's **Settings → Pages** source is **GitHub Actions**.
- Repository Actions permissions allow the workflow to deploy Pages (`pages: write`, `id-token:
  write` are declared in the workflow).
- The `github-pages` environment's deployment branch and tag rules allow tags matching `v*`. Without
  that rule the deploy step is rejected before it starts.
- The release workflow tests the boundaries of the `enginesDsh` range at run time: the range floor,
  the runtime, and the newest published DSH version satisfying the range. `scripts/ci-versions.ts`
  resolves the matrix, so the workflow does not duplicate the range.

## One set, one version

All plugin packages and the setup bundle share one version, and the tag must be exactly
`v<version>`. The release workflow refuses a tag that does not match `packages/setup/package.json`,
so a stale version cannot be published under a new tag.

The installer resolves the newest version from the published index at run time, so it needs no
per-release edit. Its standalone copy of the engines range and bundle list is checked against
`dsh.json` by `pnpm validate:repo`; a release therefore cannot ship a stale installer.

## Procedure

A release covers a batch. Implement and verify every planned change first; release once at the
end, never once per change, so no time is spent waiting on a release that the next commit will
replace. Run the test gate in a quiet window (or single-worker) when the host is loaded: the
4-worker pool flakes on timing-sensitive suites and a red gate then costs more than the wait.

1. Start from a clean, up-to-date `main`.
2. Bump every package at once:

   ```sh
   pnpm release:prepare --version X.Y.Z
   ```

3. Build and validate, then confirm the working tree is clean after the build (CI enforces the same
   two checks). On a Windows machine with a Desktop profile, also dogfood the installer against a copy
   of that profile:

   ```sh
   pnpm build
   pnpm validate
   pnpm dogfood
   git diff --exit-code
   pnpm gen:check
   pnpm issues:close
   ```

   `pnpm issues:close` is the pre-tag dry run of the release closeout: it prints every still-open
   issue an archived change since the previous tag names with `Fixes #<n>`, and closes nothing.

4. Commit the version bump together with the regenerated `packages/setup` manifest and vendored
   copies.
5. Push the commit, tag it, and push the tag:

   ```sh
   git tag vX.Y.Z
   git push origin main vX.Y.Z
   ```

6. Read the release workflow result. Validation runs for the matrix resolved from the `enginesDsh`
   range, including the installer exercise, before the publish job starts. The publish job fetches
   the previously published index, merges the new version into it, generates the market directory,
   and deploys that directory. The deployment step is last: any earlier failure leaves the
   previously published index untouched. The `release` job then creates the GitHub Release for the
   tag, after the deployed index, with notes GitHub generates from repository history; the release
   job's only permission is `contents: write`, and a rerun for an existing Release leaves it
   unchanged. Only after both jobs succeeded the `close-issues` job closes every issue the release
   fixed, commenting the tag, the Release URL, and the archived change. A failed publication or a
   missing Release therefore closes nothing; if the closeout job itself fails, re-run that job — it
   posts no second comment and never moves the tag.
7. Verify the published index responds with a direct `200` over HTTPS, lists the setup bundle and
   the plugin bundles, and retains the previous versions:

   ```sh
   curl -sS -o index.json -w '%{http_code}\n' https://sergey-akhalkov.github.io/dsh-studio/index.json
   ```

   Then add the URL in Discover and confirm the entries and their source commits.

8. Confirm the released installer still installs the new version: run a downloaded copy of
   `install.ps1` (no checkout beside it) against a throwaway profile once fresh and once over the
   previous release, then check the installed setup version and the new plugin rows. For `v2.0.0` the
   previous release is a legacy profile, which the installer refuses by design: verify a fresh install
   plus the documented legacy refusal and migration instead, and keep the ordinary update check for
   later same-scope releases. This is the
   verification run for the installer, not a per-release edit: the script resolves the newest version
   at run time, so only a `dsh.json` change, an installer behavior/option change, or a new
   shipped/registry bundle requires editing it.

## Backfilling the tag that predates the Release job

The `release` job publishes future tags only. The latest tag created before the job landed has no
Release, so a maintainer creates that one once from an authenticated checkout on the merged `main`:

```sh
gh release create vX.Y.Z --generate-notes --verify-tag --latest=false
```

`--verify-tag` refuses a tag that does not exist, so the command can never create one. A newly
published Release would otherwise become Latest; `--latest=false` keeps the newest version as Latest,
and an earlier backfill that took the badge is corrected with `gh release edit v<newest> --latest`.
Older tags stay unreleased: the Release names the version a reader is considering installing, and a
changelog for every historical commit is history nobody needs to review.

## Refreshing the vendored Ponytail prompt

`packages/plugin-ponytail` vendors the upstream prompt (skill, rules file, license) from one pinned
Ponytail release. Refreshing it is a deliberate step before a normal release, never a runtime fetch:

1. Run the update script for the upstream version:

   ```sh
   pnpm ponytail:update --version X.Y.Z
   ```

   It resolves the `vX.Y.Z` tag to a commit (the GitHub tag API, falling back to the npm release
   `gitHead` when an unauthenticated GitHub lookup is rate-limited), downloads the three files from
   that commit, validates their shape and line endings, and rewrites
   `packages/plugin-ponytail/assets/ponytail/` plus `ponytail.lock.json`. A failed fetch or validation
   leaves the previous pin untouched, and running the same version again is byte-identical.

2. Review the diff of all three vendored files and the lock together. The lock's SHA-256 values must
   change exactly with the files.

3. Regenerate, rebuild, and validate before starting the release procedure above:

   ```sh
   pnpm gen
   pnpm build
   pnpm check
   ```

   The refresh belongs in the release commit, so a newer upstream prompt ships as a new set version.
   `pnpm gen:check` keeps the setup bundle's vendored copy in step, and the provenance test fails if
   the assets and the lock disagree.

## Version accumulation

The index is regenerated from the tagged commit, so the previously deployed document is the only
record of older releases. The publish job downloads it with `scripts/fetch-previous-index.ts` and
passes it to `scripts/generate-market.ts --previous`. The generator keeps every earlier version of
each currently published package — preserving its commit, publish time, and engine range — and adds
the version being released. A missing previous document is the expected first release; an unreadable
or invalid one fails the job so the previous deployment stays in place.

## Rollback

The Pages artifact of an earlier successful run still names its own tag. Re-run that release run
from the Actions history to redeploy its artifact; do not move or reuse a tag for a different commit.

## When DSH changes

1. Update `dsh.json`: `runtime`, `enginesDsh`, and the `installBundles` lists when the shipped
   optional bundles change.
2. Update `install.ps1`'s standalone `$DshEngineRange`, `$ShippedBundles`, and `$RegistryBundles`
   values to match; `pnpm validate:repo` fails while they differ from `dsh.json`.
3. Update the `engines.dsh` range in every plugin manifest; both must stay identical (repository
   validation enforces it).
4. Fix any composition drift the validation reports, then release a new set version.

The validate and release workflows derive their DSH matrix from the `enginesDsh` range at run time,
so a DSH update inside the range needs no workflow, `dsh.json`, or `install.ps1` edit.

Never patch an already-published tag to follow a DSH update: publish a new version. If a user pinned
an older set, DSH refuses it on an incompatible runtime by design.
