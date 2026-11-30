# Tasks

## 1. Setting — `packages/plugin-workflows/src/host/config.ts`, `packages/setup/defaults.yml`

- [ ] 1.1 Add `reviewAutostart` (boolean, plugin default `true`, shipped owner default `false`) to the workflows config schema and to `packages/setup/defaults.yml`, then `pnpm gen` the setup patch and document the setting in `docs/workflows.md`.

## 2. Dispatch guard — `packages/plugin-workflows/src/host/index.ts`

- [ ] 2.1 In the change-event review dispatch, create no run when `reviewAutostart` is false; record the due unit for the status and gate, and journal one bounded `run-suppressed`/`disabled` notice naming the explicit start command.
- [ ] 2.2 When enabled, coalesce each debounced batch: at most one run per due unit, and skip a unit whose settled record matches its unit digest (reuse the existing suppression).
- [ ] 2.3 Tests: a change event with the setting false starts nothing but the audit still reports the unit missing and an explicit start runs; with it true a burst of edits starts one run per unit and skips a matching settled record.

## 3. Acceptance — release gate

- [ ] 3.1 On the dev profile, edit a change's tasks.md and confirm no review run starts while the panel and close gate report the due unit; start it explicitly and confirm one run. Then set `reviewAutostart: true` and confirm one coalesced run per unit.
