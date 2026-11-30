## Why

Every change-tree edit starts a review run for each due unit. A plan or docs edit moves the change
digest, so the same settled findings are re-derived on code that did not change: during this session
one plan edit spawned 27 live task reviews, and the integration review returned the same eight
findings repeatedly. Each run is a Codex subagent on the xhigh reviewer, so repeated automatic
reviews burn tokens and host slots without producing new information.

## What Changes

- Add `reviewAutostart` (default `false` in the shipped setup): when false, a filesystem change
  event MUST NOT start a review run. It updates the due state, the panel, and the close gate; the
  agent starts the review explicitly with the `workflows(action: "start", …)` call the gate already
  names.
- When autostart is true, coalesce each event batch into at most one run per due unit and skip a
  unit whose settled record still matches its unit digest (the existing suppression becomes the
  only automatic path).
- Keep explicit starts, the turn-close gate, the archive gate, and the queue unchanged.
- Document the setting and cover both modes: an event starts nothing when disabled, still reports
  the unit due, and an explicit start runs; when enabled, a burst of edits starts one review.

## Impact

- Affected specs: `workflows`
- Affected code: `packages/plugin-workflows/src/host/index.ts` (dispatch), `config.ts`,
  `review-status.ts`/gates if the due report changes; `packages/setup/defaults.yml` and the
  generated patch; `docs/workflows.md`
