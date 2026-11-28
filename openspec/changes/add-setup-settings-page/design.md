# Design

## Context

See `proposal.md` for motivation. These facts were verified in the running installation and in this
repository, and they shape the design:

- `dsh-settings` projects the settings surface through `volatileForm` and `projectForm`: the form
  schema, `value`, and `user` contain only volatile subtrees; ordinary configuration is dropped before
  the client sees it. The client therefore cannot see ordinary overrides or prove their absence.
- `plainSchema` strips the volatile marker and secret defaults; `redactSecrets` removes secret values
  from `value`, `base`, and `user`, leaving presence markers.
- An unevaluated `!!js` expression in `user` is kept whole (`{ __jsExpr: "…" }`) rather than resolved.
- A single-path `unset` writes the inherited value back instead of deleting the key. The config editor
  removes a row's profile config only when the whole row equals its inherited value.
- `SettingsForms.replace` resets the projected volatile fields and merges the ordinary config back;
  the settings controller exposes `replace(ns, section, expectedRevision)`.
- The client `configForms.mutate` returns a boolean on refusal and may reject on transport failure; it
  carries no structured refusal, and a lost response may follow a persisted write.
- Schemastery object schemas accept extra keys, so schema validation alone does not reject a
  misspelled field.
- Hindsight creates its export timer during `apply`; the machine-local `hindsight-export.json`
  overrides those fields. Goal continuity creates its watchdog timer during `apply`, installs
  checkpoint tools, guards, and the close listener from `checkpoint.enabled` and `automation`, and
  returns before registering the step observer when both `automation` and `periodic` are false;
  `evaluateStep` does not read `periodic`. The workflows host caches definitions after the legacy
  ownership decision.
- The accepted workflows spec requires `checkpointApplicability` to mirror the goal-continuity
  checkpoint settings, so the two rows' thresholds are one operator contract.
- The worktree sweep makes a second policy decision in `removeCandidate`, immediately before removal.
- `plugin-worktrees` uses a Standard Schema and does not depend on `@deepseek-ai/schemastery`; the
  other converted packages also lack it, while the setup bundle vendors it transitively.

## Goals / Non-Goals

**Goals:**

- One page, generated from the projected form schema, so any row that later declares a volatile
  field appears without new UI code.
- Live application tied to the schema declaration, not to a custom transport.
- A portable, deterministic file that is safe to commit and safe to re-import, with an import that
  can never erase a value it does not carry.
- Reuse the shipped shell, mirror, revision guard, validation, and persistence.

**Non-Goals:**

- Editing ordinary (non-volatile) configuration from the page.
- Removing a row's profile config or arbitrary ordinary overrides from the page.
- Live re-arming of timers, preset derivation, or gate registration in this change.
- Secrets, credentials, or per-browser preferences.
- A Host service, wire endpoint, or storage addition.

## Decisions

### One package with a generated page

`@dsh-setup/plugin-settings` inserts row `dsh-setup-settings` and mounts a client half that
registers `settings.section` (id `dsh-setup`, order after `agent-presets`) and renders a list plus one
form per namespace from the projected schema.

Alternatives: per-plugin pages like the four official ones (one package and one form per row), a raw
JSON text area (no discovery, labels, validation, or reset), and a custom Host Remote (duplicates the
settings seam and its revision guard). Rejected because each either multiplies the work or loses the
live requirement.

The list is filtered by the `dsh-setup-` id prefix and pinned by a test.

### Volatile only where a consumer reads the field per operation

A listed field is declared `.volatile()` and every consumer reads `.get()` at use time. Converted:

| Row | Fields |
|---|---|
| `dsh-setup-worktrees` | `staleDays`, `minIdleMinutes`, `autoRemove` |
| `dsh-setup-goal-continuity` | `defaultOnPending`, `checkpoint.maxBlocks`, `checkpoint.maxMessageChars`, `checkpoint.laneStaleCheckpoints` |
| `dsh-setup-workflows` | `reviewQueue.maxAttempts`, `baseDelayMs`, `maxDelayMs`, `timeouts.review` |

Excluded, each with the reason the page states:

- `dsh-setup-question-timeout` (`timeout`, `timed`): the timeout is derived into preset rows during
  `apply` and on a watched-file save; the ask reads that file, so a row edit reaches no consumer.
- `dsh-setup-hindsight` (`export.*`, `serverMode`, `apiUrl`, `autostart`): the export timer is created
  during `apply`, and the machine-local `hindsight-export.json` overrides these fields, so a
  successful save would not describe the effective behavior.
- `dsh-setup-goal-continuity` (`checkpoint.enabled`, `automation`, `periodic`, watchdog fields): the
  first two install tools, guards, and the close listener during `apply`; `periodic` gates the step
  observer's registration and is not read per step; the watchdog timer is created only when its
  initial value is positive.
- Mirrored checkpoint thresholds (`goal-continuity.checkpoint.minToolCalls`, `requireWrite`,
  `stepInterval`, `bottleneckAge`, `enforceParallel`, and the workflows `checkpointApplicability.*`
  copies): the accepted workflows spec requires the two rows to agree, and independent edits would
  break that invariant, so both sides stay file-only.
- Structural or restart-bound rows: `workflows.verify.commands`, `workflows.reviewers`,
  `mcp-lazy.servers`, `observability.rows`/`hypotheses`, `worktrees.sweepAt` (timer re-arm).

No change-notification subscription is needed for the converted fields: each is read per operation
(per sweep decision including the final removal check, per close, per ask answer, per review attempt).
Live timer re-arm is a named follow-up change.

### Reset is a value reset

The page cannot promise to clear a row's profile config: the client cannot see ordinary overrides,
and the profile layer stores whole row configs. Promising "reset removes the override" would be false
whenever an ordinary field is also overridden.

Reset calls `settings.replace(ns, {}, revision)`: the Host resets the projected volatile fields to
their inherited values and merges the ordinary config back. The page therefore labels the result as a
value reset, shows the inherited values, and marks a field that is still recorded as an explicit
default. Clearing the profile row entirely stays a file-level operation and is out of scope.

### Export is the visible portable layer

The file is `{ "version": 1, "settings": { "<row id>": <portable visible values> } }`, entries and
keys sorted, two-space indent, trailing newline, no timestamp, host name, or secret. It covers only
what the settings surface exposes — the volatile subtrees of setup rows. Values that cannot be
reproduced are excluded and counted: unevaluated expressions, arrays, maps, and object unions. A
nested plain-object group is exported because its scalar leaves are portable. JSON rather than YAML:
native to the client, already the wire shape, and diffable.

### Import applies values and never removes them

The document is a set of values to apply, not a full state: rows absent from it stay untouched, and so
does every stored value the document does not name. This makes a re-import of an export a no-op,
erases no expression the export had to omit, and makes a misspelled field harmless after strict
validation rejects the row.

Steps: parse and shape-check the whole document (`version` exactly 1, a `settings` object); for each
named row, reject the row if any supplied path is not an editable, non-secret, portable field of that
row (strict key check, because Schemastery accepts extra keys); validate each value against the field
schema; compute the set ops for values that differ from the current effective value; submit one atomic
`configForms.mutate` with the revision read. No `unset` is ever emitted.

Classification: a mutation returning true is `applied`; no differing value is `unchanged`; an unknown
row is `missing`; a validation, shape, or write refusal is `rejected` (a conflict when the revision
advanced, otherwise `refused`); a rejected promise is `unconfirmed` — the page re-reads the row and
keeps the uncertainty rather than reporting a failure that may not have happened. Every other row
still receives a report.

### Dependencies, migration, and rollback

The three converted packages declare `@deepseek-ai/schemastery` in their manifests; the lockfile is
regenerated once in the serial integration step so no two lanes own it. The page adds no dependency.

An existing setup installation updates the setup bundle and must not also select the individual
`@dsh-setup/plugin-settings` bundle, because both mount the same row. Rollback is disabling the row or
downgrading the set; written values stay valid. The export file is versioned; a future bump must keep
reading version 1.

## Risk posture

- **Trust model**: the exported document is owner-authored but treated as untrusted input. Import is
  the trust boundary; it can only change values the page exposes, never structural configuration.
- **Destructive and external effects**: imported values still change worktree cleanup (`staleDays`,
  `autoRemove` → deletions), review retry budgets, and checkpoint limits that can block turns. The
  change adds no network, publication, credential, or production effect; Hindsight timers and Git
  push paths are out of the editable set.
- **Secrets**: never exported or imported; the import refuses a secret path; reset writes only
  projected non-secret fields and the Host merges ordinary config back, so a secret cannot be cleared.
- **Defect budget**: P0 in posture. A converted field that keeps a cached value after a live change is
  P0; an import that removes or alters a value it does not name is P0; any other defect is P1 and
  outside this change's posture.

## Risks / Trade-offs

- **A converted field silently stops updating** if a consumer cached it → each conversion lands with a
  test that changes the field at runtime and asserts the next operation observes it, including the
  worktree removal re-check that runs after the candidate refresh.
- **The editable field set drifts** when a schema field is renamed → one test per converted plugin
  pins its projected field set against the design table.
- **An import changes destructive behavior** → whole-document validation, strict per-row keys, no
  removals, and a per-row report that never blocks the remaining rows.
- **Another writer changes the row between read and write** → revision on every write; a conflict is
  reported and the draft kept.
- **The page shows less than the user expects** → the section names the file-only categories and the
  export states that it covers only exposed values.
- **An explicit value equal to the default does not follow a future default change** → the page labels
  it and the docs state the limit.
- **The client bundle grows** → one page and a small field generator; no dependency is added there.

## Testing Strategy

- Unit: form-field mapping from a projected schema (primitives, enum, nested group, unsupported shape,
  expression value); export ordering, determinism, and portability filtering with its count; import
  strict-key rejection, value validation, set-only diff, classifications including `unconfirmed`, and
  an export-then-import no-op including a row whose export omitted an expression.
- Integration: fake `configForms` plus a fake settings controller; assert section registration,
  revision-guarded save, value reset via `replace`, sparse re-import producing `unchanged` and no
  write, and that no non-setup row is read or written.
- Per plugin: a live-read test for every converted field, a worktree test that changes `autoRemove` to
  `off` during an in-flight candidate refresh and asserts the final check keeps the checkout, and a
  standalone-package test that each converted package loads without the setup bundle and projects its
  volatile form.
