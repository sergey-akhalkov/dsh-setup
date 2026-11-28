# Design

## Context

See `proposal.md` for motivation. These facts were verified in the running installation and in this
repository, and they shape the design:

- `dsh-settings` projects the settings surface through `volatileForm` and `projectForm`: the form
  schema, `value`, and `user` contain **only** volatile subtrees; ordinary configuration is dropped
  before it reaches the client.
- `plainSchema` strips the volatile marker and secret defaults; `redactSecrets` removes secret values
  from `value`, `base`, and `user`, leaving presence markers.
- An unevaluated `!!js` expression in `user` is kept whole (`{ __jsExpr: "…" }`) rather than resolved.
- A single-path `unset` writes the inherited value back instead of deleting the key; the config
  editor removes the row's profile config only when the whole row equals its inherited value.
- The settings controller exposes `replace(ns, section, expectedRevision)`, which replaces a row's
  stored user section wholesale.
- The client `configForms.mutate` returns a boolean; it does not carry the Host's structured refusal.
- Hindsight creates its export timer during `apply` from the initial `intervalMinutes`, and returns
  early when export is disabled; goal continuity creates its watchdog timer during `apply` only when
  the initial `watchdogSeconds` is positive; checkpoint tools, lane guards, and the close listener
  are installed during `apply` from `checkpoint.enabled` and `automation`; the workflows host caches
  definitions after the legacy ownership decision.
- `hindsight-export.json` on the machine takes precedence over every export field for the profile.
- The accepted workflows spec requires `checkpointApplicability` to mirror the goal-continuity
  checkpoint settings.
- `plugin-worktrees` uses a Standard Schema and does not depend on `@deepseek-ai/schemastery`; the
  other converted packages also lack it, while the setup bundle vendors it transitively.

## Goals / Non-Goals

**Goals:**

- One page, generated from the projected form schema, so any row that later declares a volatile
  field appears without new UI code.
- Live application tied to the schema declaration, not to a custom transport.
- A portable, deterministic file that is safe to commit and safe to re-import.
- Reuse the shipped shell, mirror, revision guard, validation, and persistence.

**Non-Goals:**

- Editing ordinary (non-volatile) configuration from the page.
- Live re-arming of timers, preset derivation, or gate registration in this change.
- Per-field reset.
- Secrets, credentials, or per-browser preferences.
- A Host service, wire endpoint, or storage addition.

## Decisions

### One package with a generated page

`@dsh-setup/plugin-settings` inserts row `dsh-setup-settings` and mounts a client half that
registers `settings.section` (id `dsh-setup`, order after `agent-presets`) and renders a list plus
one form per namespace from the projected schema.

Alternatives: per-plugin pages like the four official ones (three digit-sized packages and
hand-written forms that would need one package per row), a raw JSON text area (no discovery, labels,
validation, or reset), and a custom Host Remote (duplicates the settings seam and its revision
guard). Rejected because each either multiplies the work or loses the live requirement.

The list is filtered by the `dsh-setup-` id prefix and pinned by a test; a generated manifest was
considered and rejected because the repository already enforces the prefix globally.

### Volatile is the live contract, and only where a consumer reads it per operation

A listed field is declared `.volatile()` and every consumer reads `.get()` at use time. Converted:

| Row | Fields |
|---|---|
| `dsh-setup-worktrees` | `staleDays`, `minIdleMinutes`, `autoRemove` |
| `dsh-setup-goal-continuity` | `defaultOnPending`, `checkpoint.minToolCalls`, `requireWrite`, `maxBlocks`, `enforceParallel`, `maxMessageChars`, `stepInterval`, `bottleneckAge`, `laneStaleCheckpoints`, `periodic` |
| `dsh-setup-workflows` | `reviewQueue.maxAttempts`, `baseDelayMs`, `maxDelayMs`, `timeouts.review` |

Excluded, each with the reason the page states:

- `dsh-setup-question-timeout` (`timeout`, `timed`): the timeout is derived into preset rows during
  `apply` and on a watched-file save; the ask reads that file, so a row edit reaches no consumer.
- `dsh-setup-hindsight` (`export.*`, `serverMode`, `apiUrl`, `autostart`): the export timer is
  created during `apply`; enabling, disabling, or changing the period live does nothing. The
  machine-local `hindsight-export.json` also overrides these fields, so a successful save would not
  describe the effective behavior.
- `dsh-setup-goal-continuity` (`checkpoint.enabled`, `checkpoint.automation`,
  `watchdogSeconds`, `watchdogGraceSeconds`): the first two install tools, guards, and the close
  listener during `apply`; the watchdog timer is created only when its initial value is positive.
- `dsh-setup-workflows` (`checkpointApplicability.*`, `verify.commands`, `reviewers`): the accepted
  workflows spec requires the mirror to match goal continuity, so exposing both rows independently
  would let a save break the operator contract; the other two are structural.
- Structural or restart-bound rows: `mcp-lazy.servers`, `observability.rows`/`hypotheses`,
  `worktrees.sweepAt` (timer re-arm).

No change-notification subscription is needed for the converted fields: every one is read per
operation (per sweep plan, per close, per ask answer, per review attempt), so the new value is
observed next time without an event. Live timer re-arm is a named follow-up change.

### Reset is one whole-row write

Per-field reset is impossible to represent honestly: the profile layer stores whole row configs, and
a single-path unset writes the inherited value back, leaving the field in `user` — still marked,
still exported, and still immune to a future change of the shipped default. A per-field reset would
also be a lie in the UI.

Reset uses the settings controller's `replace(ns, {}, revision)`: one revision-guarded write that
removes the row's entire user section, restoring inheritance. It is disabled while the row declares a
configured secret, because replacing the section would clear that secret. The page reads the revision
from the mirror and reports a conflict when it advanced.

### Export is the visible layer, deterministic

The file is `{ "version": 1, "settings": { "<row id>": <visible user section> } }`, entries and keys
sorted, two-space indent, trailing newline, no timestamp, host name, or secret. It covers only what
the settings surface exposes — the volatile subtrees of setup rows — because the Host projects
ordinary fields out before the client sees them. A field whose `user` value is an unevaluated
expression object is omitted and counted as excluded; it is never silently copied as data. JSON
rather than YAML: native to the client, already the wire shape, and diffable.

### Import is a patch, restricted to safe leaves

The document is a patch: rows present are applied, rows absent stay untouched, and an empty document
is a no-op. The whole document is parsed and shape-checked first; each row section is validated
against its form schema; the page computes the difference against the current `user` and submits one
atomic `configForms.mutate` per row with the revision read. Operations target only leaf paths that
the form schema exposes and that are not secret and have no secret ancestor; a removal that would
clear an object holding a secret is refused as `secret`. An expression in the document refuses the
row. Classification, given that `mutate` returns a boolean: on refusal, re-read the mirror — an
advanced revision is `conflict`, otherwise `refused`; unchanged rows are `unchanged`, unknown rows
are `missing`.

### Dependencies and scope

The three converted packages declare `@deepseek-ai/schemastery` (the workspace package the setup
already vendors) in their manifests; the lockfile is regenerated once in the serial integration
step so no two lanes own it. The page itself adds no dependency: it rehydrates schemas through
`ctx.settingsSchema` and writes through `configForms`.

### Migration

An existing setup installation updates the setup bundle; it must not also select the individual
`@dsh-setup/plugin-settings` bundle, because both mount the same row (the documented one-home rule).
Individual selection is only for a profile composed from individual bundles. Rollback is disabling
the `dsh-setup-settings` row or downgrading the set; settings already written live in the profile
patch and stay valid. The export file is versioned; a future format bump must keep reading version 1.

## Risk posture

- **Trust model**: the exported document is owner-authored but must be treated as untrusted input.
  Import is the trust boundary: a crafted or stale document can change destructive behavior.
- **Destructive and external effects**: imported values change worktree cleanup (`staleDays`,
  `autoRemove` → deletions), review retry budgets, and goal-continuity checkpoint thresholds (which
  can block turns). The change adds no network, publication, credential, or production effect; the
  Hindsight timers and Git push paths are out of the editable set.
- **Secrets**: never exported or imported; reset is disabled on a row with a configured secret; the
  import refuses any operation that could clear a secret-bearing object.
- **Defect budget**: P0 in posture. A converted field that keeps a cached value after a live change
  is P0 (silent state divergence); a wrong import that deletes a worktree is P0; any other defect is
  P1 and outside this change's posture.

## Risks / Trade-offs

- **A converted field silently stops updating** if a consumer cached it → each conversion lands with
  a test that changes the field at runtime and asserts the next operation observes it.
- **The editable field set drifts** when a schema field is renamed → one test per converted plugin
  pins its projected field set against the design table.
- **An import damages live configuration** → whole-document validation, leaf-only writes, no row
  creation, and a per-row report that never blocks the remaining rows.
- **Another writer changes the row between read and write** → revision on every write; the page
  reports a conflict and keeps the draft.
- **The page shows less than the user expects** → the section names the file-only categories and the
  export states that it covers only exposed fields.
- **Expression-backed values are not portable** → excluded on export and refused on import, with a
  counted notice instead of silent data loss.
- **The client bundle grows** → one page and a small field generator; no dependency is added there.

## Testing Strategy

- Unit: form-field mapping from a projected schema (primitives, enum, nested group, unsupported
  shape, expression value), export ordering/determinism/filtering, import validation and
  classification including secret-ancestor and expression refusals, reset request shape.
- Integration: fake `configForms` plus a fake settings controller; assert section registration,
  revision-guarded save, whole-row reset via `replace`, and that no non-setup row is read or written.
- Per plugin: a live-read test for every converted field, and a standalone-package test that each
  converted package loads without the setup bundle and projects its volatile form.
