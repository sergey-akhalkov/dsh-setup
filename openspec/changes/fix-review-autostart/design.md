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

## Review remediation (round 3)

The section 1 and section 2 task reviews settled on `FINDINGS` twice (14 → 16 and 10 → 11,
with repeated classes `state-persistence`, `stale-input` and `api-contract`). A repeated class
means the model, not one line, is wrong, so this section replaces the due-row model instead of
adding another guard per path.

1. **Due rows are derived, not cached.** A due row is one projection of one evaluation result:
   the close and the watcher replace a change's task-review due rows only from a completed
   `reviewUnits` result (an empty result replaces them with nothing). A failed evaluation keeps
   the previous rows and adds a bounded close diagnostic instead of refusing with nothing.
2. **Coverage is identity, never wall-clock.** A row carries its obligation identity: the
   covered checked-task ids for a task or section unit, the reviewed-inputs digest for a
   whole-scope unit. A settlement covers a due row only at that identity, so a backward clock
   cannot hide a due unit.
3. **One observation per obligation.** A row keeps its first observation time while its identity
   is unchanged, so a dismissal survives an unchanged close; expanded coverage is a new
   obligation. A row is attributed to every session that observed it and served to each of them.
4. **One bounded selector.** Every start command carries the section's record id — the same id
   the due row and the record path already use — and `workflows start` resolves it back to the
   section, keeping the section key in the run context so persisted keys, threads and records
   do not move. Commands never embed user-authored heading text, so redaction can neither
   truncate nor re-target a command.
5. **One bound per mode.** Automatic dispatch is sized by the fields it stores; every advertised
   command and every explicit start is sized with the explicit-start fields. The watcher, the
   close, the panel route and the explicit start call the same helper, so no mode offers a
   command another mode rejects. A section that fits automatic dispatch keeps one automatic run
   even when only its per-task starts fit the explicit bound.
6. **Scope and lifetime.** The skipped-unit marker includes the session; a batch claim is
   released when every dispatch of that batch has finished; a plan created after the watcher
   baseline counts every checked task as newly checked; outstanding due units are restored from
   persisted involvement before the first panel read after a restart.
7. **Admission and refusal details.** A start is admitted by the executor the run activates
   first, and the review guard applies when the workflow reaches its review step. A parked
   intake refusal names the spec-review start. An oversized section's per-task refusal carries
   that task's own settlement.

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
- The due row now depends on the obligation identity: when the inputs cannot be read the
  previous rows and a diagnostic stand in, so the panel can be stale but never silent.
- The selector is the section record id, so a numbered section keeps its identity when its
  heading text changes and a command never carries plan text. An unnumbered section's key is its
  normalized title, so renaming it replaces its due row and command.

## Supported envelope and review threshold

This change is reviewed against the happy path and acceptance scenario below; everything outside
this envelope is informational, not a blocking finding.

- One workspace and one host process per profile; session ids are single-tenant.
- Plans within the 4 MiB read bound, with unique task text per section.
- A monotonic wall clock, no duplicate task text, no filesystem junctions inside
  `openspec/changes`, and no concurrent cold panel reads.
- Happy path (acceptance task 4.1): an edit to `tasks.md` surfaces as a due unit on the next read;
  an explicit start produces exactly one run; `reviewAutostart: true` produces one coalesced
  automatic run per unit per batch; the close gate names the current unit's start command.

Accepted out-of-envelope classes are recorded in `issues.md` and must not be re-opened by a review
round. A new in-envelope P0 (happy path, acceptance scenario, data safety) still blocks.
