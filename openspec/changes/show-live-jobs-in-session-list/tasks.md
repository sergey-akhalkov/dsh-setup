# Tasks

## 1. Live-job session mark

- [x] 1.1 Create `packages/plugin-live-jobs`: manifest, composition fragment, inert Host half, Client locale metadata, icon, and TypeScript project; add the root `tsconfig.json` reference.
- [x] 1.2 Add the Client half: a pure live-job count helper, the ongoing mark component in `sidebar.session.row.leading`, the roster watch scoped to the row, and the fail-open registration.
- [x] 1.3 Add tests for the count helper and for the Client registration, mark rendering, roster-watch release, and the missing-jobs-service path.
- [x] 1.4 Add the root README plugin row, run `pnpm gen`, and build the package.
- [ ] 1.5 Run the narrow checks and the shared-code gate: the new test file, Biome on the touched files, `pnpm gen:check`, `pnpm validate:repo`, and the full `pnpm check`.
  - Gate note (2026-12-04): the full `pnpm check` ran 5,751 tests; the plugin suite passed and 7 untouched suites failed on timeouts and temporary-file contention (goal-continuity, workflows host-wiring/journal/recovery/review-host, scripts dependencies/workflows-parity). The narrow checks, typecheck, `gen:check`, `validate:repo`, and Biome pass.
