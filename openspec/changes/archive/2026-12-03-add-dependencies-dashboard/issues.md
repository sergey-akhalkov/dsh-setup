# Issues and deferred work

Fixed in `98e927f`: the validator reads only active `$ToolVersion`/`$ApiVersion` assignments (a
commented old pin no longer masks drift; two active values fail), the pnpm and OpenSpec CLI rows must
read their source from the documented npm packages, and `=` is part of a documented command token.

Fixed in `b8a8f24`: the row disclosure uses the same `followUpsFor` filter as the plan, so an
expanded row with no target withholds every target-dependent step and cannot print an incomplete
install command. Fixed in `14ff9f7`: the documented-command token keeps the hyphen, so a
hyphenated sibling package does not pass as the documented one.

Deferred P1s from the review rounds:

- **Section 1 (validator).** Two installer-owned dependencies (`hindsight-api==$ApiVersion` and the
  `httpx2<2.17` constraint) are absent from the inventory; following the Schemastery patch
  instructions changes a shared range that other manifests also declare; the Hindsight package row
  omits the root devDependency pin; include-mode rejects a prerelease at a partial lower bound;
  the NOTICE and production row can report different bundled Codex versions; the installer pin
  mismatch diagnostic should name the `hindsight-embed` row.
- **Section 2 (Host).** An overlong fork update target is passed through and hides the whole
  dashboard client-side; the shared deadline can discard an observed release tag; a pending presence
  lookup disappears when the version check also times out; a PyPI release with no distribution
  becomes an install target; the presence test never releases its first probe after the deadline.
- **Section 3 (client).** Selecting both OpenSpec rows can produce conflicting pin edits; one
  overlong update target hides every healthy row in the client decoder; expanded rows show
  incomplete commands when the target is unavailable; the keyboard-only pass is unverified; a
  refresh can supersede the plan while confirmation is open; a failed draft write leaves its
  explanation behind the open modal; the CLI-only acceptance check passes without the CLI pin edit.
- **Section 4 (docs).** The refresh recipe tells contributors to pin range and presence rows
  (invalid); the Serena pre-warm command contains a literal `<pin>`.
- **Section 5 (contract).** The OpenSpec pair can select a version only one source confirms; the
  proposed refresh sequence can ship the previous inventory (`gen`, `build` order); the installer
  dependency coverage misses the daemon's compatibility constraint.
- **Section 6 (acceptance).** The unsupported-runtime walkthrough overrides the value it verifies;
  the live README names `dsh-engine` instead of the Python presence row as the fifth could-not-check
  result.
- **6.1 open.** `pnpm validate` is not green: `pnpm test` fails only in `plugin-workflows` (three
  load flakes that pass in isolation and the known `c9ef0834` review-host test), none related to
  this change.
