# Tasks

## 1. Settings page package and portable file (lane 1, owns `packages/plugin-settings/**`, `tsconfig.json`, `pnpm-lock.yaml`)

- [ ] 1.1 Create `packages/plugin-settings` with the client-bearing package shape copied from `packages/plugin-openspec` (manifest, `cordis.fragment.yml` inserting row `dsh-setup-settings`, `tsconfig.json`, root `tsconfig.json` reference, `locale/en.json`, icon), and update `pnpm-lock.yaml`. Verify `pnpm install` links the package and `pnpm typecheck` resolves it.
- [ ] 1.2 Register the `DSH setup` section: `settings.section` with id `dsh-setup`, its `settings.section.icon` entry, and a guard that applies the plugin only when the settings client service exists. Verify a client-runtime test asserts the registration and that a runtime without the settings service registers nothing.
- [ ] 1.3 Implement the schema-to-field model: boolean, number with bounds, string, enum of literals, and one nested plain-object group, plus a read-only marker for arrays, maps, and object unions; carry the shipped default and the overridden flag from the namespace `user` section. Verify unit tests over fixture schemas cover every supported shape, an unsupported shape, a defaulted field, and an overridden field.
- [ ] 1.4 Implement the list and form: filtering to the `dsh-setup-` prefix, search by display name and id, save as one atomic `mutate` with the read revision (set ops for changed paths, unset for removed), per-field reset through `unset`, and a conflict that keeps the draft. Verify tests with a fake `configForms` cover save ops, reset, conflict, a read-only profile, and that no foreign row is read or written.
- [ ] 1.5 Implement export: build the version-1 document from the mirror, filter to setup rows, sort entries and keys, emit stable formatting, omit secret paths, and handle the no-override case. Verify unit tests assert content, ordering, byte-identical repeated export, secret omission, and the empty document.
- [ ] 1.6 Implement import: parse and shape-check the whole document, validate each row section against its schema, diff against the raw `user` section, write per row with the current revision, and classify every row as applied, unchanged, missing, or rejected. Verify tests cover a valid document, invalid JSON, a wrong version, a missing row, a rejected row that does not block others, an unchanged row, a secret path refusal, and a foreign row that is never written.
- [ ] 1.7 Render the page states: the file-only note naming MCP servers, observability rows, workflow commands and reviewers, Hindsight address and autostart, and the worktree sweep time; the unsupported-field note; and the empty and no-override notices. Verify a render test asserts each state. Document the page and the file format in `packages/plugin-settings/docs/DETAIL.md` and verify the documented field categories match the rendered note.

## 2. Volatile fields in the owning plugins (lane 2, owns `packages/plugin-question-timeout/**`, `packages/plugin-worktrees/src/host/**`, `packages/plugin-hindsight/**`, `packages/plugin-goal-continuity/src/host/**`, `packages/plugin-workflows/src/host/**` and their `test/**`)

- [ ] 2.1 Make `question-timeout.timeout` volatile and read it through `.get()` at ask time; keep `timed` ordinary. Verify a test changes the value at runtime and asserts the next timed ask uses it, while `timed` remains out of the projected form.
- [ ] 2.2 Make `worktrees.staleDays`, `minIdleMinutes`, and `autoRemove` volatile and read them per sweep decision; keep `sweepAt` ordinary. Verify a test changes each field and asserts the next plan reflects it, and that `sweepAt` is not projected.
- [ ] 2.3 Make the `hindsight.export` fields volatile and read them on every export tick; keep `serverMode`, `apiUrl`, and `autostart` ordinary. Verify a test changes `enabled` and `intervalMinutes` at runtime and asserts the next tick observes both, and that the server fields are not projected.
- [ ] 2.4 Make the listed `goal-continuity` fields volatile and read them at decision time. Verify a live-change test per converted group and one field-set test that pins the projected volatile set against the interface map.
- [ ] 2.5 Make the listed `workflows` fields volatile and read them at decision time. Verify a live-change test per converted group and one field-set test that pins the projected volatile set against the interface map.

## 3. Setup composition, repository docs, and integration gate (serial, owns `packages/setup/**`, `dsh.json`, `docs/**`, `README.md`)

- [ ] 3.1 Add `@dsh-setup/plugin-settings` to the setup bundle's dependencies and composition, run `pnpm build` then `pnpm gen`, and commit the regenerated setup manifest, patch, and vendored tree. Verify `pnpm gen:check` reports no drift and the generated patch inserts exactly one new row.
- [ ] 3.2 Document the section and the export file in `docs/plugins.md`, the composition note in `docs/setup-composition.md`, and the package row in `README.md`; state the file-only categories and the volatile-only limit. Verify `pnpm lint` passes on the edited Markdown and the documented row id matches the generated patch.
- [ ] 3.3 Run the full gate: `pnpm build && git diff --exit-code`, `pnpm gen:check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm validate:repo`, `pnpm validate:composition`. Verify every command exits zero and record the result in the change's review evidence.
- [ ] 3.4 Verify the behavior live in the Web dev host against a throwaway `DSH_HOME` or the dev profile, never the Desktop profile: the section lists the setup rows, a save applies without reload, reset restores the shipped default, export then import round-trips, and the file-only note is present. Record the observed values and the exported file in the change directory.

## Workflow follow-up

- Start task review for each lane once its tasks are checked, then the integration review, per the repository's review rules.
- Run `pnpm reviews:check --change add-setup-settings-page`, sync the `setup-settings` delta into the main specs, then archive the change.
