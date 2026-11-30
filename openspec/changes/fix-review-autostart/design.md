# Design

## Context

`startFsChangeWatcher` emits ordered change events. The engine maps each event to the installed
review definitions and starts a run for every due unit. Suppression compares the settled record's
digest with the unit's current digest, so a plan/docs edit that moves the digest re-runs a review
whose code did not change. The turn-close gate independently refuses a close until every due unit
has a live review or a current PASS and names the exact explicit start command.

## Decisions

1. Explicit by default in the shipped setup. `reviewAutostart` has a plugin default of `true` for a
   standalone profile and a shipped setup override of `false`. With `false`, neither a change event
   nor a turn close starts a reviewer; the due state is still refreshed, the review panel shows the
   unit without a run, and the close gate refuses and steers with the explicit command.
2. Autostart, when enabled, is bounded. Each debounced event batch (identified across all of its
   paths, not per path) starts at most one run per due unit, and a unit whose settled record still
   matches its unit digest is skipped. A batch never starts two runs for the same unit.
3. Explicit starts keep their identity. The `workflows` start call marks the run explicit exactly as
   today; the gate's remedy text is unchanged.
4. The setting is owner default config, restated in `packages/setup/defaults.yml` (a patch replaces
   the whole `config` object) and documented in `docs/workflows.md`.

## Risk posture

- Deployment: one owner-controlled profile; no secrets or destructive actions.
- In posture: an automatic run starting while the setting is off is P1; a coalesced batch starting
  more than one run per unit is P1; a disabled event hiding the due unit from the gate/panel is P0
  (the owner would lose the only signal that a review is needed).
- Out of posture: multi-owner profiles; concurrent engines in one workspace.

## Risks

- With autostart off, a forgotten explicit start leaves the change unapproved; the close gate and
  the panel are the reminders, and neither is silent.
- A profile that relied on automatic starts keeps them by setting `reviewAutostart: true`.
