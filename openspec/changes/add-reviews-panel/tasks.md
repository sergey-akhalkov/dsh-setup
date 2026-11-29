# Tasks

One serial lane: the host feed, the client panel, the tests, and the docs share the review-status and
header-actions seams. The lane owns the review host read model, the scheduler prompt/settlement
facts, the client review store and header control, their tests, and the docs.

## 1. Review panel data and control (serial) — `packages/plugin-workflows/src/host/review.ts`, `packages/plugin-workflows/src/host/review-scheduler.ts`, `packages/plugin-workflows/src/host/review-status.ts`, `packages/plugin-workflows/src/host/api.ts`, `packages/plugin-workflows/src/host/index.ts`, `packages/plugin-workflows/src/client/review-store.ts`, `packages/plugin-workflows/src/client/review-mark.tsx`, `packages/plugin-workflows/src/client/review-header.tsx`, `packages/plugin-workflows/src/client/review-panel-view.ts`, `packages/plugin-workflows/src/client/review-mark-view.ts`, `packages/plugin-workflows/src/client/locale.ts`, `packages/plugin-workflows/test/**`, `docs/workflows.md`, `packages/plugin-workflows/locale/en.json`

- [x] 1.1 Expose the prepared review prompt from the attempt handle, keep it per live run id in the scheduler, and report it with the bounded settlement facts (`verdict`, `findings`, repeated `classes`, `attempt`, `settledAt`, `prompt`) through `onSettled`; test that the prompt is readable while the attempt runs and released with the settlement.
- [x] 1.2 Build one settled read-model entry from a run and its settlement facts (title, change, unit, bounded label, verdict, finding count, class/count pairs, timestamps); test a found record, a run with no change context, and a missing definition.
- [x] 1.3 Retain at most 20 settled entries per workspace in host memory, newest-first by run id, and return `{ live, settled }` from the live review route in both request forms; the list form stays session-attributed, the workspace form includes another session's rows, and a run still live is omitted from `settled`.
- [x] 1.4 Bound and redact the prompt on both halves at the host and route boundaries; test the 2000-character cap, a workspace path, and a credential-shaped value.
- [x] 1.5 Decode the route's settled half in the shared client store; keep `useLiveReviews` returning only open rows (sidebar mark/header spinner semantics) and add `useReviewFeed` for the panel; keep the last state on a failed read.
- [x] 1.6 Replace the read-only seat with the 28px `N reviews` trigger (singular `1 review`, 14px ongoing spinner while live, static glyph otherwise, narrow-width collapse) and the anchored `MenuSurface` panel: newest-first two-line rows, status chip, chevron, per-row dismiss, "Clear finished", empty state, expanded verdict summary or running prompt with copy, focus trap, Escape/outside-pointer close, `aria-expanded`/`aria-controls`, arrow/Home/End and Tab movement, reduced motion.
- [x] 1.7 Persist dismissals by run id plus status in guarded local storage (at most 200); an entry refetched with a different status reappears, and new entries stay on top.
- [x] 1.8 Add the panel copy to the English client dictionary and the plugin metadata description; remove the old `header.*` seat keys.
- [x] 1.9 Component, view-model, store, route, status, and scheduler tests cover the trigger text/spinner parity, open/close, newest-first order, the two lines, verdict rendering, the live prompt, dismiss/clear, a new review on top, and keyboard/Escape/outside pointer.
- [x] 1.10 Update `docs/workflows.md` with the interactive item, the retained settled tail, and the route's new fields.
- [ ] 1.11 Run the full `packages/plugin-workflows/test` suite, `pnpm typecheck`, `pnpm lint`, `pnpm gen`, `pnpm build`, and commit the generated output.

## 2. Verification and archive readiness

- [ ] 2.1 Start the task, spec, and integration reviews required before archiving the change.
