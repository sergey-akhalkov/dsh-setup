# Proposal

## Why

`@dsh-studio/plugin-verification-gate` is installed, vendored into the setup bundle, and disabled
in the shipped defaults. Its turn-close behavior already belongs to the workflows `verify`
definition. The package remains only as the archived `retire-legacy-gates` one-release rollback and
as the legacy replay source for the release-bound parity report. That follow-up is now due: the
live package has no owner and adds a disabled row, a status service, a vendored copy, tests, and
documentation to maintain.

## What Changes

- Remove `packages/plugin-verification-gate/**`, its project reference, its setup dependency, its
  vendored setup copy, its disabled row, its observability signal row, and its live tests and docs.
- Remove the `verify` definition's `legacy` block and the workflows engine's
  `verificationGateStatus` read, so the legacy verification signal is no longer a rollback source.
- Keep the shipped `verify` definition effective when an approved local override from the old setup
  fails the ownership or parity rules; the refusal names the reapproval remedy.
- Keep the verification cases in the release-bound parity report as frozen decisions in the retained
  executable baseline, so the report digest covers them. The workflow side still executes; the
  report no longer imports the removed plugin.
- Regenerate the setup tree and the parity report, update the workflow spec, and add one migration
  note: a setup profile with a leftover `dsh-studio-verification-gate` or
  `dsh-setup-verification-gate` override is ignored; a profile that selected the standalone bundle
  removes that bundle selection and dependency; verification is configured with `verify.commands` /
  `verify.maxBlocks` on the `dsh-studio-workflows` row; rollback is a version downgrade.
- **BREAKING**: a profile that enabled the legacy row loses that configuration. It must move to the
  workflows `verify` settings or downgrade to a release that still ships the plugin.

The OpenSpec archive, the historical sections of `docs/openspec-status.md`, committed review
records, and git history are not rewritten.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `workflows`: remove the surviving verification legacy source from the installed definitions and
  the per-signal ownership rules; the `verify` definition becomes a plain `own` definition with no
  legacy metadata, and the step-level defer story names only the surviving checkpoint source.

## Impact

- Removed package and references: `packages/plugin-verification-gate/**`, `tsconfig.json`,
  `pnpm-lock.yaml`, `packages/setup/package.json`, `packages/setup/cordis.patch.yml`,
  `packages/setup/node_modules/**`.
- Workflows: `assets/definitions/verify.json`, the parity fixtures and tracked report, the
  ownership and switch diagnostics, the engine's legacy signal state, the load path's fallback for a
  refused local override, the retained parity baseline, and the affected tests. The upgrade test
  covers both old local `verify` override forms.
- Setup defaults and observability: the disabled verification row and the `verification-gate`
  signal row.
- Docs: `README.md`, `docs/install.md`, `docs/plugins.md`, `docs/workflows.md`, `AGENTS.md`, and
  the deleted `docs/verification-gate.md`.
- No new dependency, tool, setting, or rollback switch.
